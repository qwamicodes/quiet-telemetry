//! The live side: the source registry and one broadcast channel per source.
//!
//! The [`Pipeline`](crate::pipeline::Pipeline) publishes here after the line
//! is stored; UI streams call [`Source::subscribe`]. Lines themselves live in
//! the [`Store`](crate::store::Store), not here.

use crate::grouping::GroupKind;
use crate::normalize::LogLine;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};
use tokio::sync::broadcast;
use ts_rs::TS;

pub type Line = Arc<LogLine>;

/// Per-source fan-out buffer. A client that falls further behind gets a `gap` frame.
const FANOUT: usize = 8192;

/// Which receiver a source's lines arrive through (the sources list shows it).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    /// The local Docker socket.
    Docker,
    /// Plain NDJSON / text over HTTP (`curl`, `quiet pipe`).
    Http,
    /// Vector's `http` sink.
    Vector,
    /// Fluent Bit's `http` output.
    Fluentbit,
    /// OTLP/HTTP logs or traces.
    Otlp,
}

impl SourceKind {
    /// Stable name, as stored on disk.
    pub fn as_str(self) -> &'static str {
        match self {
            SourceKind::Docker => "docker",
            SourceKind::Http => "http",
            SourceKind::Vector => "vector",
            SourceKind::Fluentbit => "fluentbit",
            SourceKind::Otlp => "otlp",
        }
    }

    /// Inverse of [`SourceKind::as_str`]; anything unknown reads as `http`.
    pub fn parse(s: &str) -> SourceKind {
        match s {
            "docker" => SourceKind::Docker,
            "vector" => SourceKind::Vector,
            "fluentbit" => SourceKind::Fluentbit,
            "otlp" => SourceKind::Otlp,
            _ => SourceKind::Http,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, TS)]
pub struct SourceMeta {
    /// Containers feeding this source (docker only).
    pub containers: Vec<String>,
    /// Labels of the first container seen (docker only); groups are read
    /// from them (see `grouping.rs`).
    #[serde(skip)]
    #[ts(skip)]
    pub labels: HashMap<String, String>,
    /// Friendly label parts (docker only): the service or container name,
    /// and the Compose project / Swarm stack added when two sources would
    /// show the same label. See [`Hub::list`].
    #[serde(skip)]
    #[ts(skip)]
    pub label_base: Option<String>,
    #[serde(skip)]
    #[ts(skip)]
    pub label_context: Option<String>,
    /// The label worked out by [`Hub::list`]; `/api/sources` shows it as the
    /// display name unless the source has its own.
    #[serde(skip)]
    #[ts(skip)]
    pub label: Option<String>,
    /// Its group under the current Settings → Source grouping (`null` when
    /// grouping is off). Filled in by [`Source::info`].
    pub group: Option<String>,
    pub group_kind: Option<GroupKind>,
    /// The custom group (Sources → Move to group) it was moved into, when
    /// `group_kind` is `manual`. Set by `/api/sources`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub group_id: Option<String>,
    /// Where it sits without a custom group (what "Automatic" puts it back
    /// to); sent only when it was moved into a custom group.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub auto_group: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub auto_group_kind: Option<GroupKind>,
    pub lines: u64,
    pub last_ts: Option<i64>,
    /// Arrival of the newest v0.1.0 / v0.1.1 record (see `format.rs`).
    #[serde(skip)]
    #[ts(skip)]
    pub last_old_format: Option<i64>,
    #[serde(skip)]
    #[ts(skip)]
    pub last_new_format: Option<i64>,
    /// The id key its newest line with an id showed on the row
    /// (`request_id`, `job_id`); ⌘K source rows show it (03.9, 08.1).
    /// Since the server started.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "string")]
    pub id_key: Option<String>,
}

pub struct Source {
    pub name: String,
    /// The receiver of its first line. A source opened in the UI before any
    /// line arrived is a placeholder (`http`) until its first line says otherwise.
    kind: Mutex<SourceKind>,
    meta: Mutex<SourceMeta>,
    tx: broadcast::Sender<Line>,
}

impl Source {
    pub fn subscribe(&self) -> broadcast::Receiver<Line> {
        self.tx.subscribe()
    }

    pub fn meta(&self) -> SourceMeta {
        self.meta.lock().unwrap().clone()
    }

    pub fn update_meta(&self, f: impl FnOnce(&mut SourceMeta)) {
        f(&mut self.meta.lock().unwrap());
    }

    pub fn kind(&self) -> SourceKind {
        *self.kind.lock().unwrap()
    }

    pub fn info(&self) -> SourceInfo {
        let kind = self.kind();
        let mut meta = self.meta();
        let g = crate::grouping::current().group_of(kind, &meta.labels);
        meta.group = g.as_ref().map(|(name, _)| name.clone());
        meta.group_kind = g.map(|(_, k)| k);
        let format = crate::format::tag(
            meta.last_old_format,
            meta.last_new_format,
            chrono::Utc::now().timestamp_millis(),
        );
        SourceInfo {
            name: self.name.clone(),
            kind,
            format,
            meta,
            display_name: None,
            hidden: false,
            paused: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, TS)]
pub struct SourceInfo {
    pub name: String,
    pub kind: SourceKind,
    /// The logging contract its recent records follow: `v0.1.0` while an
    /// old-format record arrived in the last 24 h (board 00.3).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub format: Option<crate::format::LogFormat>,
    #[serde(flatten)]
    pub meta: SourceMeta,
    /// From its settings: shown instead of `name` (stored lines keep `name`).
    pub display_name: Option<String>,
    /// Left out of the sidebar (still stored and searchable).
    pub hidden: bool,
    /// Ingest paused: new lines are dropped.
    pub paused: bool,
}

impl SourceInfo {
    /// Whether the source list shows it (d-docker-opt-in). Docker: while a
    /// followed container is attached; stopped, removed and not opted-in
    /// containers don't show, stored lines or not (search still finds them).
    /// Anything pushed (HTTP, OTLP, pipe): while it has stored lines.
    pub fn listed(&self) -> bool {
        match self.kind {
            SourceKind::Docker => !self.meta.containers.is_empty(),
            _ => self.meta.lines > 0,
        }
    }
}

#[derive(Default)]
pub struct Hub {
    sources: RwLock<HashMap<String, Arc<Source>>>,
}

impl Hub {
    pub fn new() -> Arc<Hub> {
        Arc::new(Hub::default())
    }

    pub fn source(&self, name: &str) -> Option<Arc<Source>> {
        self.sources.read().unwrap().get(name).cloned()
    }

    pub fn ensure_source(&self, name: &str, kind: SourceKind) -> Arc<Source> {
        if let Some(s) = self.source(name) {
            return s;
        }
        let mut map = self.sources.write().unwrap();
        map.entry(name.to_string())
            .or_insert_with(|| {
                let (tx, _) = broadcast::channel(FANOUT);
                Arc::new(Source {
                    name: name.to_string(),
                    kind: Mutex::new(kind),
                    meta: Mutex::new(SourceMeta::default()),
                    tx,
                })
            })
            .clone()
    }

    /// Line counts as the store has them now, after retention dropped
    /// hours. Sources the store doesn't report are left alone.
    pub fn refresh_lines(&self, stored: &[(String, u64)]) {
        for (name, lines) in stored {
            if let Some(s) = self.source(name) {
                s.update_meta(|m| m.lines = *lines);
            }
        }
    }

    /// `(name, kind, container labels)` of every source, for the grouping preview.
    pub fn labels(&self) -> Vec<(String, SourceKind, HashMap<String, String>)> {
        self.sources
            .read()
            .unwrap()
            .values()
            .map(|s| {
                (
                    s.name.clone(),
                    s.kind(),
                    s.meta.lock().unwrap().labels.clone(),
                )
            })
            .collect()
    }

    /// Every source, by name, each with its friendly [`SourceMeta::label`]:
    /// the service name, or `<service> · <project>` when another source
    /// shows the same service (two `api`s in different Compose projects).
    pub fn list(&self) -> Vec<SourceInfo> {
        let mut v: Vec<_> = self
            .sources
            .read()
            .unwrap()
            .values()
            .map(|s| s.info())
            .collect();
        v.sort_by(|a, b| a.name.cmp(&b.name));
        label_sources(&mut v);
        v
    }

    /// Count the line on its source and fan it out. No subscribers is fine.
    pub fn broadcast(&self, line: &Line, kind: SourceKind) {
        let source = self.ensure_source(&line.source, kind);
        source.update_meta(|m| {
            if m.lines == 0 {
                *source.kind.lock().unwrap() = kind;
            }
            m.lines += 1;
            m.last_ts = Some(m.last_ts.map_or(line.ts, |t| t.max(line.ts)));
            match crate::format::classify(line.fields.as_ref()) {
                Some(crate::format::LogFormat::V010) => {
                    m.last_old_format = m.last_old_format.max(Some(line.received))
                }
                Some(crate::format::LogFormat::V011) => {
                    m.last_new_format = m.last_new_format.max(Some(line.received))
                }
                None => {}
            }
            if let Some(id) = &line.display_id {
                let key = id.key.as_str();
                if m.id_key.as_deref() != Some(key) {
                    m.id_key = Some(key.to_string());
                }
            }
        });
        let _ = source.tx.send(line.clone());
    }
}

/// Fill [`SourceMeta::label`]: `base`, unless another source shows the
/// same, then `base · context`. A label that would just repeat the name is
/// left out.
pub fn label_sources(sources: &mut [SourceInfo]) {
    let mut seen: HashMap<String, usize> = HashMap::new();
    for s in sources.iter() {
        if let Some(b) = &s.meta.label_base {
            *seen.entry(b.clone()).or_default() += 1;
        }
    }
    // Names shown outright by sources without a label (OTLP `api`, a stored
    // source from before) count as taken too.
    for s in sources.iter().filter(|s| s.meta.label_base.is_none()) {
        if let Some(n) = seen.get_mut(&s.name) {
            *n += 1;
        }
    }
    for s in sources.iter_mut() {
        let Some(base) = s.meta.label_base.clone() else {
            continue;
        };
        let label = match (
            &s.meta.label_context,
            seen.get(&base).copied().unwrap_or(0) > 1,
        ) {
            (Some(ctx), true) => format!("{base} · {ctx}"),
            _ => base,
        };
        s.meta.label = (label != s.name).then_some(label);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::normalize::normalize;

    #[test]
    fn only_live_sources_are_listed() {
        let hub = Hub::new();
        let listed = |name: &str| {
            hub.list()
                .into_iter()
                .find(|s| s.name == name)
                .unwrap()
                .listed()
        };
        // Docker: only while a followed container is attached, stored lines or not.
        hub.ensure_source("shop.redis", SourceKind::Docker)
            .update_meta(|m| m.lines = 40);
        assert!(!listed("shop.redis"));
        hub.ensure_source("shop.api", SourceKind::Docker)
            .update_meta(|m| m.containers.push("shop-api-1".into()));
        assert!(listed("shop.api"));
        // Pushed sources: only while they have stored lines.
        hub.ensure_source("probe", SourceKind::Http);
        assert!(!listed("probe"));
        hub.refresh_lines(&[("probe".into(), 3)]);
        assert!(listed("probe"));
        hub.refresh_lines(&[("probe".into(), 0)]);
        assert!(!listed("probe"));
    }

    #[test]
    fn a_source_remembers_the_id_key_its_rows_show() {
        let hub = Hub::new();
        let send = |raw: &str| {
            hub.broadcast(
                &Arc::new(normalize(raw, "worker", None, 1)),
                SourceKind::Http,
            )
        };
        send(r#"{"msg":"boot"}"#);
        assert_eq!(hub.source("worker").unwrap().meta().id_key, None);
        send(r#"{"job_id":"payout-88-1300","queue":"payouts"}"#);
        send("plain text keeps the key");
        assert_eq!(
            hub.source("worker").unwrap().meta().id_key.as_deref(),
            Some("job_id")
        );
    }

    #[test]
    fn labels_are_disambiguated_only_when_they_collide() {
        let hub = Hub::new();
        let docker = |name: &str, base: &str, ctx: Option<&str>| {
            hub.ensure_source(name, SourceKind::Docker)
                .update_meta(|m| {
                    m.label_base = Some(base.into());
                    m.label_context = ctx.map(String::from);
                });
        };
        docker("rch-prod.api", "api", Some("rch-prod"));
        docker("rch-staging.api", "api", Some("rch-staging"));
        docker("affine.db", "db", Some("affine"));
        docker("dokploy-postgres", "dokploy-postgres", None);
        docker("shop_web.2", "web #2", Some("shop"));
        hub.ensure_source("redis", SourceKind::Docker); // old merged source
        docker("outline.redis", "redis", Some("outline"));
        let label = |n: &str| {
            hub.list()
                .into_iter()
                .find(|s| s.name == n)
                .unwrap()
                .meta
                .label
        };
        assert_eq!(label("rch-prod.api").as_deref(), Some("api · rch-prod"));
        assert_eq!(
            label("rch-staging.api").as_deref(),
            Some("api · rch-staging")
        );
        assert_eq!(label("affine.db").as_deref(), Some("db"));
        assert_eq!(label("dokploy-postgres"), None, "same as the name");
        assert_eq!(label("shop_web.2").as_deref(), Some("web #2"));
        // An unlabelled source called `redis` still shows as `redis`, so
        // the new one says which project it is.
        assert_eq!(label("outline.redis").as_deref(), Some("redis · outline"));
        assert_eq!(label("redis"), None);
    }

    #[test]
    fn info_groups_from_container_labels() {
        let hub = Hub::new();
        hub.ensure_source("api", SourceKind::Docker)
            .update_meta(|m| {
                m.labels
                    .insert(crate::grouping::COMPOSE_PROJECT.into(), "shop".into());
            });
        hub.ensure_source("redis", SourceKind::Docker);
        hub.ensure_source("payments", SourceKind::Otlp);
        let by = |n: &str| {
            let i = hub.source(n).unwrap().info();
            (i.meta.group.unwrap(), i.meta.group_kind.unwrap())
        };
        assert_eq!(by("api"), ("shop".into(), GroupKind::Compose));
        assert_eq!(by("redis"), ("Standalone".into(), GroupKind::Standalone));
        assert_eq!(by("payments"), ("Ingest".into(), GroupKind::Ingest));
    }

    #[tokio::test]
    async fn subscribers_get_new_lines_and_meta_counts() {
        let hub = Hub::new();
        let s = hub.ensure_source("api", SourceKind::Http);
        let mut rx = s.subscribe();
        let line = Arc::new(normalize("hello", "api", None, 7));
        hub.broadcast(&line, SourceKind::Http);
        assert_eq!(rx.recv().await.unwrap().msg, "hello");
        assert_eq!(s.meta().lines, 1);
        assert_eq!(s.meta().last_ts, Some(7));
    }

    #[test]
    fn placeholder_source_takes_the_kind_of_its_first_line() {
        let hub = Hub::new();
        let s = hub.ensure_source("edge", SourceKind::Http);
        let line = Arc::new(normalize("x", "edge", None, 1));
        hub.broadcast(&line, SourceKind::Vector);
        hub.broadcast(&line, SourceKind::Otlp);
        assert_eq!(s.kind(), SourceKind::Vector);
        for k in ["docker", "http", "vector", "fluentbit", "otlp"] {
            assert_eq!(SourceKind::parse(k).as_str(), k);
        }
    }
}
