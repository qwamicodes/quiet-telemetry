//! One path for every line, whichever receiver it came from:
//! normalize → store → broadcast.

use crate::hub::{Hub, Line, SourceKind};
use crate::metrics::Metrics;
use crate::normalize::normalize;
use crate::settings::Settings;
use crate::store::Store;
use crate::system::{DropReason, SystemState};
use std::sync::Arc;
use tokio::sync::Mutex;

/// A line as a receiver saw it, before any parsing.
#[derive(Debug, Clone)]
pub struct RawLine {
    pub text: String,
    pub source: String,
    /// Timestamp the collector attached (Docker's `timestamps=1`), unix ms.
    pub collector_ts: Option<i64>,
    /// Arrival at quiet, unix ms.
    pub received: i64,
}

impl RawLine {
    pub fn new(text: impl Into<String>, source: impl Into<String>, received: i64) -> Self {
        RawLine {
            text: text.into(),
            source: source.into(),
            collector_ts: None,
            received,
        }
    }
}

pub struct Pipeline {
    store: Arc<dyn Store>,
    hub: Arc<Hub>,
    /// Live instance settings (paused sources, retention, id policy).
    settings: Arc<Settings>,
    /// Counters the system status reads: rejected requests, paused drops, store errors.
    system: Arc<SystemState>,
    /// Next line id. Held across store + broadcast so ids reach subscribers in
    /// order; the stream dedupes its backlog against live lines by id.
    next_id: Mutex<u64>,
    /// Per-minute totals (metrics from logs), counted from every stored batch.
    metrics: Arc<Metrics>,
}

impl Pipeline {
    /// With in-memory settings (tests).
    #[cfg(test)]
    pub fn new(store: Arc<dyn Store>, hub: Arc<Hub>) -> Arc<Self> {
        Self::with_settings(store, hub, Arc::new(Settings::memory()))
    }

    #[cfg(test)]
    pub fn with_settings(
        store: Arc<dyn Store>,
        hub: Arc<Hub>,
        settings: Arc<Settings>,
    ) -> Arc<Self> {
        let now = chrono::Utc::now().timestamp_millis();
        Self::with_metrics(store, hub, settings, Arc::new(Metrics::memory(now)))
    }

    pub fn with_metrics(
        store: Arc<dyn Store>,
        hub: Arc<Hub>,
        settings: Arc<Settings>,
        metrics: Arc<Metrics>,
    ) -> Arc<Self> {
        Arc::new(Pipeline {
            store,
            hub,
            settings,
            system: Arc::new(SystemState::default()),
            next_id: Mutex::new(1),
            metrics,
        })
    }

    pub fn metrics(&self) -> &Arc<Metrics> {
        &self.metrics
    }

    pub fn settings(&self) -> &Arc<Settings> {
        &self.settings
    }

    pub fn system(&self) -> &Arc<SystemState> {
        &self.system
    }

    /// Carry on after a restart: ids continue past the last stored one and
    /// stored sources are listed (with their counts) before they log again.
    pub async fn restore(&self) -> anyhow::Result<()> {
        let r = self.store.restore().await?;
        *self.next_id.lock().await = r.last_id + 1;
        for s in r.sources {
            let src = self.hub.ensure_source(&s.name, s.kind);
            src.update_meta(|m| {
                m.lines = s.lines;
                m.last_ts = s.last_ts;
            });
        }
        Ok(())
    }

    pub fn hub(&self) -> &Arc<Hub> {
        &self.hub
    }

    pub fn store(&self) -> &Arc<dyn Store> {
        &self.store
    }

    /// Normalize, store and fan out a batch. Returns the stored lines.
    pub async fn ingest(
        &self,
        kind: SourceKind,
        raws: impl IntoIterator<Item = RawLine>,
    ) -> anyhow::Result<Vec<Line>> {
        // Paused sources (Sources → Settings → Pause ingest) are dropped and
        // counted before any parsing.
        let mut paused: Vec<(String, u64)> = Vec::new();
        let raws: Vec<RawLine> = raws
            .into_iter()
            .filter(|r| {
                if !self.settings.paused(&r.source) {
                    return true;
                }
                match paused.iter_mut().find(|(s, _)| *s == r.source) {
                    Some((_, n)) => *n += 1,
                    None => paused.push((r.source.clone(), 1)),
                }
                false
            })
            .collect();
        for (source, n) in paused {
            self.system.paused_drop(&source, n);
        }
        // Parse outside the lock; it is the expensive part.
        // Settings → General: cut lines over the size cap (flagged
        // `truncated:<original bytes>`), and drop plain text when "Keep
        // non-JSON lines" is off. A cut JSON line no longer parses; it is kept
        // as raw text either way, since it was JSON when it was written.
        let (max_bytes, keep_non_json) = self.settings.ingest_rules();
        // Sources → Rejected → Dropped records (06.6): what was cut or
        // dropped, counted per minute; the payloads themselves are not kept.
        let now = chrono::Utc::now().timestamp_millis();
        let sys = &self.system;
        let mut lines: Vec<_> = raws
            .into_iter()
            .filter_map(|r| {
                let len = r.text.len();
                if len > max_bytes {
                    let mut cut = max_bytes;
                    while !r.text.is_char_boundary(cut) {
                        cut -= 1;
                    }
                    let mut l = normalize(&r.text[..cut], &r.source, r.collector_ts, r.received);
                    l.flags.push(format!("truncated:{len}"));
                    sys.dropped(now, &r.source, DropReason::SizeLimit, true, len as u64);
                    return Some(l);
                }
                let l = normalize(&r.text, &r.source, r.collector_ts, r.received);
                if l.flags.iter().any(|f| f == "parse_limit") {
                    sys.dropped(
                        now,
                        &r.source,
                        DropReason::ParseLimit,
                        keep_non_json,
                        len as u64,
                    );
                } else if l.flags.iter().any(|f| f.starts_with("duplicate_key:")) {
                    sys.dropped(now, &r.source, DropReason::DuplicateKey, true, len as u64);
                }
                if !keep_non_json && l.fields.is_none() {
                    if !l.flags.iter().any(|f| f == "parse_limit") {
                        sys.dropped(now, &r.source, DropReason::TextPolicy, false, len as u64);
                    }
                    return None;
                }
                Some(l)
            })
            .collect();
        if lines.is_empty() {
            return Ok(Vec::new());
        }
        // Redaction before storage: nothing below (raw retention, the index,
        // subscribers, exports) ever sees a credential. One rule set per
        // source per batch.
        let mut redactors: Vec<(String, crate::redact::Redactor)> = Vec::new();
        for l in lines.iter_mut() {
            let i = match redactors.iter().position(|(s, _)| *s == l.source) {
                Some(i) => i,
                None => {
                    redactors.push((l.source.clone(), self.settings.redactor(&l.source)));
                    redactors.len() - 1
                }
            };
            redactors[i].1.line(l);
        }
        let mut next = self.next_id.lock().await;
        let lines: Vec<Line> = lines
            .drain(..)
            .map(|mut l| {
                l.id = *next;
                *next += 1;
                Arc::new(l)
            })
            .collect();
        if let Err(e) = self.store.append(kind, &lines).await {
            self.system.store_error(&e);
            return Err(e);
        }
        // Counted once stored, so a line is in the totals only if it is kept.
        self.metrics.record(&lines);
        for line in &lines {
            self.hub.broadcast(line, kind);
        }
        Ok(lines)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::MemoryStore;

    #[tokio::test]
    async fn ids_are_monotonic_and_lines_reach_store_and_subscribers() {
        let hub = Hub::new();
        let p = Pipeline::new(Arc::new(MemoryStore::new(3)), hub.clone());
        let mut rx = hub.ensure_source("api", SourceKind::Http).subscribe();
        for i in 0..5 {
            p.ingest(
                SourceKind::Http,
                [RawLine::new(format!("line {i}"), "api", i)],
            )
            .await
            .unwrap();
        }
        let tail = p.store().tail("api", 10).await.unwrap();
        assert_eq!(tail.iter().map(|l| l.id).collect::<Vec<_>>(), vec![3, 4, 5]);
        assert_eq!(hub.source("api").unwrap().meta().lines, 5);
        assert_eq!(rx.recv().await.unwrap().id, 1);
    }

    #[tokio::test]
    async fn credentials_never_reach_the_store_or_subscribers() {
        let hub = Hub::new();
        let p = Pipeline::new(Arc::new(MemoryStore::new(10)), hub.clone());
        let mut rx = hub.ensure_source("api", SourceKind::Http).subscribe();
        let raw = r#"{"flow":"login","request":{"headers":{"authorization":"BEARER"}},"password":"hunter2","user":{"email":"kofi@example.com"}}"#;
        let raw = crate::redact::fixtures::fill(raw);
        p.ingest(SourceKind::Http, [RawLine::new(raw, "api", 1)])
            .await
            .unwrap();
        let stored = p.store().tail("api", 1).await.unwrap();
        let live = rx.recv().await.unwrap();
        for l in [&stored[0], &live] {
            assert!(!l.raw.contains("hunter2") && !l.raw.contains(&"q".repeat(16)));
            let f = l.fields.as_ref().unwrap();
            assert_eq!(f["password"], crate::redact::REDACTED);
            // Email stays visible unless the source hides it.
            assert_eq!(f["user"]["email"], "kofi@example.com");
        }
    }

    #[tokio::test]
    async fn long_lines_are_cut_and_plain_text_can_be_dropped() {
        let p = Pipeline::new(Arc::new(MemoryStore::new(10)), Hub::new());
        let g = crate::settings::GeneralSettings {
            max_line_bytes: 1024,
            keep_non_json: false,
            ..Default::default()
        };
        p.settings().put_general(g, None).unwrap();
        let long = format!("{{\"msg\":\"{}\"}}", "é".repeat(800));
        let got = p
            .ingest(
                SourceKind::Http,
                [
                    RawLine::new(long.clone(), "api", 1),
                    RawLine::new("plain text", "api", 1),
                    RawLine::new("{\"msg\":\"ok\"}", "api", 1),
                ],
            )
            .await
            .unwrap();
        assert_eq!(got.len(), 2, "plain text dropped, the cut line kept");
        assert!(got[0].raw.len() <= 1024);
        assert_eq!(got[0].flags, vec![format!("truncated:{}", long.len())]);
        assert_eq!(got[1].msg, "ok");

        // Dropped records (06.6): counted with reason and size, no payload.
        p.ingest(
            SourceKind::Http,
            [RawLine::new(r#"{"ts":1,"ts":2,"msg":"dup"}"#, "api", 1)],
        )
        .await
        .unwrap();
        let drops = p.system().drops(Some("api"), 10);
        let by = |r: DropReason| drops.iter().find(|d| d.reason == r).cloned().unwrap();
        let size = by(DropReason::SizeLimit);
        assert!(size.stored && size.count == 1 && size.bytes == long.len() as u64);
        let text = by(DropReason::TextPolicy);
        assert!(!text.stored && text.count == 1 && text.bytes == 10);
        assert!(by(DropReason::DuplicateKey).stored);
        assert_eq!(p.system().dropped_since(0, Some("api")), 3);
        assert_eq!(p.system().dropped_since(0, Some("other")), 0);
    }

    #[tokio::test]
    async fn paused_sources_are_dropped_and_counted() {
        let p = Pipeline::new(Arc::new(MemoryStore::new(10)), Hub::new());
        p.settings()
            .put_source(
                "noisy",
                crate::settings::SourceSettings {
                    paused: true,
                    ..Default::default()
                },
                None,
            )
            .unwrap();
        let got = p
            .ingest(
                SourceKind::Http,
                [
                    RawLine::new("a", "noisy", 1),
                    RawLine::new("b", "api", 1),
                    RawLine::new("c", "noisy", 1),
                ],
            )
            .await
            .unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].source, "api");
        assert!(p.store().tail("noisy", 10).await.unwrap().is_empty());
        assert_eq!(p.system().paused_dropped("noisy"), 2);
    }
}
