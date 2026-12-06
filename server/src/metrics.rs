//! Metrics from logs (v0.2): per-minute totals per source and per route,
//! counted from the lines the pipeline stores.
//!
//! - **What counts.** Every line adds to its source's `lines`. A *request* is a
//!   line with an HTTP `status_code` (or the v0.1.0 `status`) and no `job_id`;
//!   it adds to `reqs`, to its weight, to 4xx / 5xx, and to the latency
//!   sketch when it carries `duration_ms`.
//! - **Weighting.** A line kept by tail sampling counts as `1 ÷ sample_rate`
//!   (a 10% line stands for 10). A `sample_reason: "sampled"` line without a
//!   usable rate counts as 1 and is tallied in `unweighted`, so the card can
//!   say its numbers are lines kept, not requests served (board 01.6).
//! - **Routes.** `METHOD request.route` (or `route`). A request without a
//!   route counts in the source total and in the `(no route)` row; quiet never
//!   guesses a route from a raw path.
//! - **Latency.** A log-bucket sketch (±2%), so p50 / p95 / p99 merge across
//!   any window.
//! - **Deploys.** Lines per `version` (or `commit_sha`, …) per minute,
//!   apart per `env`. A deploy is the minute a new version first carries
//!   most of the busiest env's lines and keeps that for [`DEPLOY_HOLD`]
//!   minutes, so a canary, a stray old pod or staging lines don't count.
//!
//! The current minutes stay in memory and are written to `quiet.db`
//! (`metric_minutes`) every few seconds and at shutdown; minutes older than
//! [`KEEP_MS`] are dropped. After an upgrade, [`backfill`] counts the lines
//! already stored, newest hour first, and records how far it has got
//! (board 01.4, "filling in after upgrade").

use crate::hub::Line;
use crate::normalize::IdKey;
use crate::search::{field_at, Order, SearchQuery};
use crate::settings::{Settings, HOUR_MS};
use crate::store::Store;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio_util::sync::CancellationToken;
use ts_rs::TS;

pub const MINUTE_MS: i64 = 60_000;
/// How long per-minute totals are kept: past the 7d window, so it always fills.
pub const KEEP_MS: i64 = 8 * 24 * HOUR_MS;
/// The route row for requests that carry no route field.
pub const NO_ROUTE: &str = "(no route)";
/// The total row of a source (every line, every route).
const TOTAL: &str = "";

const STATUS_KEYS: &[&str] = &["status_code", "status", "statusCode", "http.status_code"];
const ROUTE_KEYS: &[&str] = &["request.route", "route"];
const METHOD_KEYS: &[&str] = &["method", "request.method", "http.method"];
const VERSION_KEYS: &[&str] = &["version", "commit_sha", "service.version", "git_sha"];
const ENV_KEYS: &[&str] = &["env", "environment", "deployment.environment"];
/// Minutes of data a new majority version must hold before it is a deploy.
pub const DEPLOY_HOLD: usize = 3;

// ---- latency sketch -----------------------------------------------------------------

/// Bucket growth: each bucket is 4% wider than the last, so any value read
/// back from a bucket is within ±2% of what was recorded.
const GAMMA: f64 = 1.04;

/// Durations (ms) in log buckets with weights. Bucket 0 holds everything up
/// to 1ms; bucket `i` holds `(GAMMA^(i-1), GAMMA^i]`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Sketch(BTreeMap<u16, f64>);

impl Sketch {
    fn index(ms: f64) -> u16 {
        if ms <= 1.0 {
            return 0;
        }
        (ms.ln() / GAMMA.ln()).ceil().clamp(1.0, u16::MAX as f64) as u16
    }

    /// A value standing for bucket `i`: the middle of its range.
    fn value(i: u16) -> f64 {
        if i == 0 {
            return 1.0;
        }
        2.0 * GAMMA.powi(i as i32) / (GAMMA + 1.0)
    }

    pub fn add(&mut self, ms: f64, weight: f64) {
        if ms.is_finite() && ms >= 0.0 && weight > 0.0 {
            *self.0.entry(Self::index(ms)).or_default() += weight;
        }
    }

    pub fn merge(&mut self, o: &Sketch) {
        for (i, w) in &o.0 {
            *self.0.entry(*i).or_default() += w;
        }
    }

    /// The `q` quantile (0 to 1), weighted. `None` with nothing recorded.
    pub fn quantile(&self, q: f64) -> Option<f64> {
        let total: f64 = self.0.values().sum();
        if total <= 0.0 {
            return None;
        }
        let rank = q.clamp(0.0, 1.0) * total;
        let mut seen = 0.0;
        for (i, w) in &self.0 {
            seen += w;
            if seen >= rank {
                return Some(Self::value(*i));
            }
        }
        self.0.keys().last().map(|i| Self::value(*i))
    }

    /// Little-endian `(u16 bucket, f32 weight)` pairs.
    fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.0.len() * 6);
        for (i, w) in &self.0 {
            out.extend_from_slice(&i.to_le_bytes());
            out.extend_from_slice(&(*w as f32).to_le_bytes());
        }
        out
    }

    fn from_bytes(b: &[u8]) -> Self {
        let mut m = BTreeMap::new();
        for c in b.as_chunks::<6>().0 {
            let i = u16::from_le_bytes([c[0], c[1]]);
            let w = f32::from_le_bytes([c[2], c[3], c[4], c[5]]) as f64;
            *m.entry(i).or_default() += w;
        }
        Sketch(m)
    }
}

// ---- one minute ---------------------------------------------------------------------

/// One minute of one source (route `""`) or one route.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Acc {
    /// Every line (total row only).
    pub lines: u64,
    /// Request lines as written.
    pub reqs: u64,
    /// Requests weighted by `1 ÷ sample_rate`.
    pub weighted: f64,
    /// Weighted 5xx and 4xx.
    pub w5: f64,
    pub w4: f64,
    /// Sampled request lines with no usable `sample_rate` (counted as 1).
    pub unweighted: u64,
    /// Request lines carrying `duration_ms`.
    pub timed: u64,
    pub sketch: Sketch,
}

impl Acc {
    fn merge(&mut self, o: &Acc) {
        self.lines += o.lines;
        self.reqs += o.reqs;
        self.weighted += o.weighted;
        self.w5 += o.w5;
        self.w4 += o.w4;
        self.unweighted += o.unweighted;
        self.timed += o.timed;
        self.sketch.merge(&o.sketch);
    }
}

/// What a line says, for the totals.
#[derive(Debug, Clone, PartialEq)]
struct Obs {
    minute: i64,
    request: Option<Req>,
    /// `env \t field \t version`: which field carried it, for finding its first line.
    version: Option<String>,
    job: Option<JobAttempt>,
}

/// One job attempt (skill phase 10): how it ended, and its timings.
#[derive(Debug, Clone, PartialEq)]
struct JobAttempt {
    /// `name \t queue`: the job's `flow` (or `job` / `job_name`) and its queue.
    key: String,
    outcome: Outcome,
    wait: Option<f64>,
    run: Option<f64>,
    weight: f64,
}

/// How an attempt ended. A job fails once: on its final attempt.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Outcome {
    Completed,
    /// Failed, and the queue will try again.
    Retried,
    /// Failed for good (`final: true`, or an error with no retry).
    Failed,
}

#[derive(Debug, Clone, PartialEq)]
struct Req {
    route: String,
    status: u16,
    duration: Option<f64>,
    weight: f64,
    unweighted: bool,
}

fn get<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    keys.iter()
        .find_map(|k| field_at(v, k).filter(|x| !x.is_null()))
}

fn number(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

fn text(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn observe(l: &Line) -> Obs {
    let minute = l.ts.div_euclid(MINUTE_MS) * MINUTE_MS;
    let Some(f) = l.fields.as_ref() else {
        return Obs {
            minute,
            request: None,
            version: None,
            job: None,
        };
    };
    let env = get(f, ENV_KEYS).and_then(text).unwrap_or_default();
    let version = VERSION_KEYS.iter().find_map(|k| {
        field_at(f, k)
            .and_then(text)
            .map(|v| format!("{env}\t{k}\t{v}"))
    });
    let job = l.ids.iter().any(|i| i.key == IdKey::JobId);
    let status = get(f, STATUS_KEYS)
        .and_then(number)
        .filter(|s| (100.0..600.0).contains(s))
        .map(|s| s as u16);
    let request = match status {
        Some(status) if !job => {
            let route = match get(f, ROUTE_KEYS).and_then(text) {
                Some(r) => {
                    let method = get(f, METHOD_KEYS)
                        .and_then(text)
                        .map(|m| m.to_ascii_uppercase())
                        .unwrap_or_default();
                    format!("{method} {r}").trim().to_string()
                }
                None => NO_ROUTE.to_string(),
            };
            let rate = get(f, &["sample_rate"])
                .and_then(number)
                .filter(|r| *r > 0.0 && *r <= 1.0);
            let sampled = get(f, &["sample_reason"]).and_then(Value::as_str) == Some("sampled");
            Some(Req {
                route,
                status,
                duration: get(f, &["duration_ms"]).and_then(number),
                weight: rate.map_or(1.0, |r| 1.0 / r),
                unweighted: sampled && rate.is_none(),
            })
        }
        _ => None,
    };
    let rate = get(f, &["sample_rate"])
        .and_then(number)
        .filter(|r| *r > 0.0 && *r <= 1.0);
    let attempt = get(f, &["attempt"]).and_then(number);
    let run = get(f, &["duration_ms"]).and_then(number);
    let job = (job && (attempt.is_some() || run.is_some()) && status.is_none()).then(|| {
        let name = get(f, &["flow", "job", "job_name"])
            .and_then(text)
            .unwrap_or_else(|| "job".into());
        let queue = get(f, &["queue", "queue.name"])
            .and_then(text)
            .unwrap_or_default();
        let failed = get(f, &["error"]).is_some();
        let outcome = if !failed {
            Outcome::Completed
        } else if get(f, &["final"]).and_then(Value::as_bool) == Some(true) {
            Outcome::Failed
        } else if get(f, &["retry"]).is_some() {
            Outcome::Retried
        } else {
            Outcome::Failed
        };
        JobAttempt {
            key: format!("{name}\t{queue}"),
            outcome,
            wait: get(f, &["queue_wait_ms"]).and_then(number),
            run,
            weight: rate.map_or(1.0, |r| 1.0 / r),
        }
    });
    Obs {
        minute,
        request,
        version,
        job,
    }
}

type Key = (String, String, i64);

/// Lines per (source, minute, `env \t field \t version`).
type VersionMap = HashMap<(String, i64, String), u64>;

/// One minute of one job (`name \t queue`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct JobAcc {
    pub attempts: u64,
    pub completed: f64,
    pub retried: f64,
    pub failed: f64,
    pub wait: Sketch,
    pub run: Sketch,
}

impl JobAcc {
    fn merge(&mut self, o: &JobAcc) {
        self.attempts += o.attempts;
        self.completed += o.completed;
        self.retried += o.retried;
        self.failed += o.failed;
        self.wait.merge(&o.wait);
        self.run.merge(&o.run);
    }
}

/// Totals beside the request rows: versions (deploys) and job attempts.
#[derive(Debug, Default)]
struct Versions {
    versions: VersionMap,
    jobs: HashMap<(String, String, i64), JobAcc>,
    errors: errors::ErrorTally,
}

impl Versions {
    fn is_empty(&self) -> bool {
        self.versions.is_empty() && self.jobs.is_empty() && self.errors.is_empty()
    }
}

/// Add lines to `acc` (source total and route rows), and their versions and
/// job attempts to `side`.
fn tally(lines: &[Line], acc: &mut HashMap<Key, Acc>, side: &mut Versions) {
    for l in lines {
        let o = observe(l);
        if let Some(v) = o.version {
            *side
                .versions
                .entry((l.source.clone(), o.minute, v))
                .or_default() += 1;
        }
        if let Some(j) = &o.job {
            let e = side
                .jobs
                .entry((l.source.clone(), j.key.clone(), o.minute))
                .or_default();
            e.attempts += 1;
            match j.outcome {
                Outcome::Completed => e.completed += j.weight,
                Outcome::Retried => e.retried += j.weight,
                Outcome::Failed => e.failed += j.weight,
            }
            if let Some(w) = j.wait {
                e.wait.add(w, j.weight);
            }
            if let Some(r) = j.run {
                e.run.add(r, j.weight);
            }
        }
        let retried = o
            .job
            .as_ref()
            .is_some_and(|j| j.outcome == Outcome::Retried);
        let req = o.request.as_ref().map(|r| (r.route.as_str(), r.status));
        if let Some(e) = errors::observe(l, req, retried) {
            side.errors.add(l, e, o.minute);
        }
        let total = acc
            .entry((l.source.clone(), TOTAL.to_string(), o.minute))
            .or_default();
        total.lines += 1;
        let Some(r) = o.request else { continue };
        let mut one = Acc {
            reqs: 1,
            weighted: r.weight,
            w5: if r.status >= 500 { r.weight } else { 0.0 },
            w4: if (400..500).contains(&r.status) {
                r.weight
            } else {
                0.0
            },
            unweighted: r.unweighted as u64,
            timed: r.duration.is_some() as u64,
            ..Default::default()
        };
        if let Some(d) = r.duration {
            one.sketch.add(d, r.weight);
        }
        total.merge(&one);
        acc.entry((l.source.clone(), r.route, o.minute))
            .or_default()
            .merge(&one);
    }
}

// ---- the store ----------------------------------------------------------------------

/// Where the backfill stands. Lines received before `live_since` are counted
/// by the backfill; everything after, as it arrives.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Progress {
    pub live_since: i64,
    /// Everything from here to `live_since` has been counted.
    pub backfilled_to: i64,
    /// The local store is counted (back to the start of its retention window).
    pub done: bool,
    /// Retained history is counted too (or there is none).
    pub archive_done: bool,
    /// How far back the backfill is heading, once the archive is known
    /// (the oldest archived hour it will read); the banner's "of N hours".
    pub floor: Option<i64>,
}

impl Progress {
    /// Nothing stored before metrics went live is left to count.
    pub fn complete(&self) -> bool {
        self.done && self.archive_done
    }
}

/// Bumped whenever what a line adds to the totals changes; older totals are
/// recounted from the stored lines (2: jobs and per-minute versions; 3:
/// error groups; 4: error groups leave out 4xx).
const COUNTING_VERSION: i64 = 4;

/// How far back the backfill reaches: the longest window the Overview shows.
pub const DEEPEST_MS: i64 = 7 * 24 * HOUR_MS;

/// Retained history the backfill can read: archived hours past the local store.
#[async_trait::async_trait]
pub trait Archive: Send + Sync {
    /// Starts (unix ms) of archived hours before `before` and not before
    /// `oldest`'s hour, newest first.
    async fn hours(&self, oldest: i64, before: i64, now: i64) -> anyhow::Result<Vec<i64>>;
    /// One page of an archived hour's lines (the hour that starts at `hour`).
    async fn page(&self, hour: i64, q: &SearchQuery) -> anyhow::Result<crate::search::SearchPage>;
}

pub struct Metrics {
    db: Mutex<Connection>,
    /// The backfill in this process: for the 01.4 banner's line count and estimate.
    backfill_run: Mutex<Option<BackfillRun>>,
    pending: Mutex<HashMap<Key, Acc>>,
    pending_versions: Mutex<Versions>,
    progress: Mutex<Progress>,
    last_prune: Mutex<i64>,
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS metric_minutes (
  source TEXT NOT NULL, route TEXT NOT NULL, minute INTEGER NOT NULL,
  lines INTEGER NOT NULL, reqs INTEGER NOT NULL, weighted REAL NOT NULL,
  w5 REAL NOT NULL, w4 REAL NOT NULL, unweighted INTEGER NOT NULL,
  timed INTEGER NOT NULL, sketch BLOB NOT NULL,
  PRIMARY KEY (source, route, minute)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS metric_minutes_by_time ON metric_minutes (minute);
DROP TABLE IF EXISTS metric_deploys;
CREATE TABLE IF NOT EXISTS metric_versions (
  source TEXT NOT NULL, minute INTEGER NOT NULL, version TEXT NOT NULL,
  lines INTEGER NOT NULL,
  PRIMARY KEY (source, minute, version)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS metric_jobs (
  source TEXT NOT NULL, job TEXT NOT NULL, minute INTEGER NOT NULL,
  attempts INTEGER NOT NULL, completed REAL NOT NULL, retried REAL NOT NULL,
  failed REAL NOT NULL, wait BLOB NOT NULL, run BLOB NOT NULL,
  PRIMARY KEY (source, job, minute)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS metric_meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
";

impl Metrics {
    /// Open (or create) the tables in `quiet.db`.
    pub fn open(path: &Path, now: i64) -> anyhow::Result<Self> {
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.busy_timeout(Duration::from_secs(5))?;
        Self::with_conn(conn, now)
    }

    /// In memory (tests).
    #[cfg(test)]
    pub fn memory(now: i64) -> Self {
        Self::with_conn(Connection::open_in_memory().expect("sqlite in memory"), now)
            .expect("metrics schema")
    }

    fn with_conn(conn: Connection, now: i64) -> anyhow::Result<Self> {
        conn.execute_batch(SCHEMA)?;
        conn.execute_batch(errors::SCHEMA)?;
        // What is counted changed (jobs, per-minute versions): start over and
        // let the backfill recount every stored line the new way, so requests,
        // deploys and jobs agree and nothing is counted twice.
        let schema: Option<i64> = conn
            .query_row("SELECT v FROM metric_meta WHERE k = 'schema'", [], |r| {
                r.get(0)
            })
            .optional()?;
        if schema != Some(COUNTING_VERSION) {
            conn.execute_batch(
                "DELETE FROM metric_minutes; DELETE FROM metric_versions; DELETE FROM metric_jobs;
                 DELETE FROM metric_meta;",
            )?;
            conn.execute_batch(errors::RESET)?;
            conn.execute(
                "INSERT INTO metric_meta (k, v) VALUES ('schema', ?1)",
                [COUNTING_VERSION],
            )?;
        }
        let meta = |k: &str| -> rusqlite::Result<Option<i64>> {
            conn.query_row("SELECT v FROM metric_meta WHERE k = ?1", [k], |r| r.get(0))
                .optional()
        };
        // The first start with metrics: from now on lines are counted live,
        // and everything stored before is left to the backfill.
        let live_since = match meta("live_since")? {
            Some(v) => v,
            None => {
                let start = now.div_euclid(MINUTE_MS) * MINUTE_MS;
                conn.execute(
                    "INSERT INTO metric_meta (k, v) VALUES ('live_since', ?1), ('backfilled_to', ?1), ('backfill_done', 0), ('archive_done', 0)",
                    [start],
                )?;
                start
            }
        };
        let progress = Progress {
            live_since,
            backfilled_to: meta("backfilled_to")?.unwrap_or(live_since),
            done: meta("backfill_done")?.unwrap_or(0) != 0,
            // Installs from before retained history was counted read it now.
            archive_done: meta("archive_done")?.unwrap_or(0) != 0,
            floor: None,
        };
        Ok(Metrics {
            db: Mutex::new(conn),
            backfill_run: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            pending_versions: Mutex::new(Versions::default()),
            progress: Mutex::new(progress),
            last_prune: Mutex::new(0),
        })
    }

    pub fn progress(&self) -> Progress {
        *self.progress.lock().unwrap()
    }

    /// Count lines as they are stored (the pipeline calls this after append).
    pub fn record(&self, lines: &[Line]) {
        let mut acc = self.pending.lock().unwrap();
        let mut versions = self.pending_versions.lock().unwrap();
        tally(lines, &mut acc, &mut versions);
    }

    /// Write the minutes counted so far; prune what is past [`KEEP_MS`].
    pub fn flush(&self, now: i64) -> anyhow::Result<()> {
        // The db lock is held while pending is taken, so a read sees each
        // minute once: in the table or still pending, never both.
        let mut db = self.db.lock().unwrap();
        let acc = std::mem::take(&mut *self.pending.lock().unwrap());
        let versions = std::mem::take(&mut *self.pending_versions.lock().unwrap());
        write(&mut db, &acc, &versions)?;
        let mut last = self.last_prune.lock().unwrap();
        if now - *last > 10 * MINUTE_MS {
            db.execute(
                "DELETE FROM metric_minutes WHERE minute < ?1",
                [now - KEEP_MS],
            )?;
            db.execute(
                "DELETE FROM metric_versions WHERE minute < ?1",
                [now - KEEP_MS],
            )?;
            db.execute("DELETE FROM metric_jobs WHERE minute < ?1", [now - KEEP_MS])?;
            errors::prune(&db, now)?;
            *last = now;
        }
        Ok(())
    }

    /// Add totals counted elsewhere (the backfill) straight to the table.
    fn merge_counted(
        &self,
        acc: &HashMap<Key, Acc>,
        versions: &Versions,
        backfilled_to: i64,
        done: bool,
        archive_done: bool,
    ) -> anyhow::Result<()> {
        let mut db = self.db.lock().unwrap();
        write(&mut db, acc, versions)?;
        for (k, v) in [
            ("backfilled_to", backfilled_to),
            ("backfill_done", done as i64),
            ("archive_done", archive_done as i64),
        ] {
            db.execute(
                "INSERT INTO metric_meta (k, v) VALUES (?1, ?2) ON CONFLICT (k) DO UPDATE SET v = excluded.v",
                params![k, v],
            )?;
        }
        let mut p = self.progress.lock().unwrap();
        p.backfilled_to = backfilled_to;
        p.done = done;
        p.archive_done = archive_done;
        Ok(())
    }

    fn set_floor(&self, floor: i64) {
        let mut p = self.progress.lock().unwrap();
        p.floor = Some(p.floor.map_or(floor, |f| f.min(floor)));
    }

    fn counted_backfill(&self, lines: u64) {
        let now = chrono::Utc::now().timestamp_millis();
        let from = self.progress().backfilled_to;
        let mut run = self.backfill_run.lock().unwrap();
        run.get_or_insert(BackfillRun {
            started: now,
            from,
            lines: 0,
        })
        .lines += lines;
    }

    /// Lines `source` wrote in the window (the Fields tab's count).
    pub fn lines_in(&self, source: &str, w: Window) -> anyhow::Result<u64> {
        let db = self.db.lock().unwrap();
        let stored: i64 = db.query_row(
            "SELECT coalesce(sum(lines), 0) FROM metric_minutes
             WHERE source = ?1 AND route = '' AND minute >= ?2 AND minute < ?3",
            params![source, w.from, w.to],
            |r| r.get(0),
        )?;
        let pending: u64 = self
            .pending
            .lock()
            .unwrap()
            .iter()
            .filter(|((s, r, m), _)| s == source && r.is_empty() && *m >= w.from && *m < w.to)
            .map(|(_, a)| a.lines)
            .sum();
        Ok(stored as u64 + pending)
    }

    /// How far the backfill has got, for the 01.4 banner. `None` once done.
    pub fn backfill_status(&self, retention_ms: i64, now: i64) -> Option<BackfillStatus> {
        let p = self.progress();
        if p.complete() {
            return None;
        }
        // Back to the oldest archived hour once known, else the local window.
        let floor = p.floor.unwrap_or(p.live_since - retention_ms);
        let hours = |ms: i64| (ms.max(0) as f64 / HOUR_MS as f64).floor() as u32;
        let hours_total = hours(p.live_since - floor + HOUR_MS - 1).max(1);
        let hours_done = hours(p.live_since - p.backfilled_to).min(hours_total);
        let run = *self.backfill_run.lock().unwrap();
        // At this run's pace so far: time per hour counted × hours left.
        let eta_ms = run.and_then(|r| {
            let counted = r.from - p.backfilled_to;
            (counted > 0).then(|| {
                let left = (p.backfilled_to - floor).max(0);
                ((now - r.started).max(0) as f64 * left as f64 / counted as f64) as i64
            })
        });
        Some(BackfillStatus {
            hours_done,
            hours_total,
            lines: run.map_or(0, |r| r.lines),
            eta_ms,
        })
    }

    /// Minutes of `source` in `[from, to)`: every route, or only `route`.
    fn minutes(
        &self,
        source: &str,
        route: Option<&str>,
        from: i64,
        to: i64,
    ) -> anyhow::Result<Vec<(String, i64, Acc)>> {
        let db = self.db.lock().unwrap();
        let mut out = Vec::new();
        {
            let sql =
                "SELECT route, minute, lines, reqs, weighted, w5, w4, unweighted, timed, sketch
                       FROM metric_minutes WHERE source = ?1 AND minute >= ?2 AND minute < ?3
                       AND (?4 IS NULL OR route = ?4)";
            let mut st = db.prepare_cached(sql)?;
            let rows = st.query_map(params![source, from, to, route], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    Acc {
                        lines: r.get::<_, i64>(2)? as u64,
                        reqs: r.get::<_, i64>(3)? as u64,
                        weighted: r.get(4)?,
                        w5: r.get(5)?,
                        w4: r.get(6)?,
                        unweighted: r.get::<_, i64>(7)? as u64,
                        timed: r.get::<_, i64>(8)? as u64,
                        sketch: Sketch::from_bytes(&r.get::<_, Vec<u8>>(9)?),
                    },
                ))
            })?;
            for row in rows {
                out.push(row?);
            }
        }
        let pending = self.pending.lock().unwrap();
        for ((s, r, m), a) in pending.iter() {
            if s == source && *m >= from && *m < to && route.is_none_or(|x| x == r) {
                out.push((r.clone(), *m, a.clone()));
            }
        }
        Ok(out)
    }

    /// Deploys of `source` that land in `[from, to)`: the minute a new
    /// version first carries most of the busiest env's lines and keeps it
    /// for [`DEPLOY_HOLD`] minutes of data. An hour before `from` is read so
    /// the first version in the window is known.
    pub fn deploys(&self, source: &str, from: i64, to: i64) -> anyhow::Result<Vec<Deploy>> {
        let mut rows: VersionMap = HashMap::new();
        {
            let db = self.db.lock().unwrap();
            let mut st = db.prepare_cached(
                "SELECT minute, version, lines FROM metric_versions
                 WHERE source = ?1 AND minute >= ?2 AND minute < ?3",
            )?;
            for row in st.query_map(params![source, from - HOUR_MS, to], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })? {
                let (m, v, n) = row?;
                *rows.entry((source.to_string(), m, v)).or_default() += n as u64;
            }
        }
        for ((s, m, v), n) in self.pending_versions.lock().unwrap().versions.iter() {
            if s == source && *m >= from - HOUR_MS && *m < to {
                *rows.entry((s.clone(), *m, v.clone())).or_default() += n;
            }
        }
        Ok(detect_deploys(&rows)
            .into_iter()
            .filter(|d| d.at >= from && d.at < to)
            .collect())
    }
}

/// See [`Metrics::deploys`]. `rows` are one source's versions.
fn detect_deploys(rows: &VersionMap) -> Vec<Deploy> {
    // The busiest env: staging lines in the same source never make a deploy.
    let mut per_env: HashMap<&str, u64> = HashMap::new();
    for ((_, _, v), n) in rows {
        *per_env
            .entry(v.split('\t').next().unwrap_or(""))
            .or_default() += n;
    }
    let Some(env) = per_env
        .into_iter()
        .max_by(|a, b| a.1.cmp(&b.1).then(b.0.cmp(a.0)))
        .map(|(e, _)| e.to_string())
    else {
        return Vec::new();
    };
    // Each minute's majority version.
    let mut by_minute: BTreeMap<i64, HashMap<&str, u64>> = BTreeMap::new();
    for ((_, m, v), n) in rows {
        if v.split('\t').next() == Some(env.as_str()) {
            *by_minute
                .entry(*m)
                .or_default()
                .entry(v.as_str())
                .or_default() += n;
        }
    }
    let majority: Vec<(i64, &str)> = by_minute
        .iter()
        .map(|(m, vs)| {
            let top = vs
                .iter()
                .max_by(|a, b| a.1.cmp(b.1).then(b.0.cmp(a.0)))
                .map(|(v, _)| *v)
                .unwrap_or("");
            (*m, top)
        })
        .collect();
    let mut out = Vec::new();
    let Some(&(_, first)) = majority.first() else {
        return out;
    };
    let mut current = first;
    let mut i = 1;
    while i < majority.len() {
        let (m, v) = majority[i];
        let holds = v != current
            && majority.len() >= i + DEPLOY_HOLD
            && majority[i..i + DEPLOY_HOLD].iter().all(|(_, x)| *x == v);
        if holds {
            let part = |k: &str| k.splitn(3, '\t').nth(2).unwrap_or(k).to_string();
            let field = v.split('\t').nth(1).unwrap_or("version").to_string();
            out.push(Deploy {
                at: m,
                version: part(v),
                previous: part(current),
                field,
            });
            current = v;
            i += DEPLOY_HOLD;
        } else {
            i += 1;
        }
    }
    out
}

fn write(db: &mut Connection, acc: &HashMap<Key, Acc>, versions: &Versions) -> anyhow::Result<()> {
    if acc.is_empty() && versions.is_empty() {
        return Ok(());
    }
    let tx = db.transaction()?;
    {
        let mut jread = tx.prepare_cached(
            "SELECT attempts, completed, retried, failed, wait, run FROM metric_jobs
             WHERE source = ?1 AND job = ?2 AND minute = ?3",
        )?;
        let mut jput = tx.prepare_cached(
            "INSERT OR REPLACE INTO metric_jobs
             (source, job, minute, attempts, completed, retried, failed, wait, run)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        )?;
        for ((s, j, m), a) in &versions.jobs {
            let mut a = a.clone();
            let old = jread
                .query_row(params![s, j, m], |x| {
                    Ok(JobAcc {
                        attempts: x.get::<_, i64>(0)? as u64,
                        completed: x.get(1)?,
                        retried: x.get(2)?,
                        failed: x.get(3)?,
                        wait: Sketch::from_bytes(&x.get::<_, Vec<u8>>(4)?),
                        run: Sketch::from_bytes(&x.get::<_, Vec<u8>>(5)?),
                    })
                })
                .optional()?;
            if let Some(old) = old {
                a.merge(&old);
            }
            jput.execute(params![
                s,
                j,
                m,
                a.attempts as i64,
                a.completed,
                a.retried,
                a.failed,
                a.wait.to_bytes(),
                a.run.to_bytes()
            ])?;
        }
        let mut read = tx.prepare_cached(
            "SELECT lines, reqs, weighted, w5, w4, unweighted, timed, sketch FROM metric_minutes
             WHERE source = ?1 AND route = ?2 AND minute = ?3",
        )?;
        let mut put = tx.prepare_cached(
            "INSERT OR REPLACE INTO metric_minutes
             (source, route, minute, lines, reqs, weighted, w5, w4, unweighted, timed, sketch)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        )?;
        for ((s, r, m), a) in acc {
            let mut a = a.clone();
            let old = read
                .query_row(params![s, r, m], |x| {
                    Ok(Acc {
                        lines: x.get::<_, i64>(0)? as u64,
                        reqs: x.get::<_, i64>(1)? as u64,
                        weighted: x.get(2)?,
                        w5: x.get(3)?,
                        w4: x.get(4)?,
                        unweighted: x.get::<_, i64>(5)? as u64,
                        timed: x.get::<_, i64>(6)? as u64,
                        sketch: Sketch::from_bytes(&x.get::<_, Vec<u8>>(7)?),
                    })
                })
                .optional()?;
            if let Some(old) = old {
                a.merge(&old);
            }
            put.execute(params![
                s,
                r,
                m,
                a.lines as i64,
                a.reqs as i64,
                a.weighted,
                a.w5,
                a.w4,
                a.unweighted as i64,
                a.timed as i64,
                a.sketch.to_bytes()
            ])?;
        }
        let mut ver = tx.prepare_cached(
            "INSERT INTO metric_versions (source, minute, version, lines) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (source, minute, version) DO UPDATE SET lines = lines + excluded.lines",
        )?;
        for ((s, m, v), n) in &versions.versions {
            ver.execute(params![s, m, v, *n as i64])?;
        }
    }
    errors::write(&tx, &versions.errors)?;
    tx.commit()?;
    Ok(())
}

// ---- background jobs ----------------------------------------------------------------

/// Flush every few seconds (and once more at shutdown) and run the backfill.
pub async fn run(
    metrics: Arc<Metrics>,
    store: Arc<dyn Store>,
    archive: Option<Arc<dyn Archive>>,
    settings: Arc<Settings>,
    shutdown: CancellationToken,
) {
    let filler = tokio::spawn(backfill(
        metrics.clone(),
        store,
        archive,
        settings,
        shutdown.clone(),
    ));
    let mut tick = tokio::time::interval(Duration::from_secs(5));
    loop {
        tokio::select! {
            _ = tick.tick() => {}
            _ = shutdown.cancelled() => break,
        }
        let m = metrics.clone();
        let now = chrono::Utc::now().timestamp_millis();
        match tokio::task::spawn_blocking(move || m.flush(now)).await {
            Ok(Err(e)) => tracing::warn!(error = %e, "metrics flush failed"),
            Err(e) => tracing::warn!(error = %e, "metrics flush panicked"),
            Ok(Ok(())) => {}
        }
    }
    filler.abort();
    let now = chrono::Utc::now().timestamp_millis();
    if let Err(e) = tokio::task::spawn_blocking(move || metrics.flush(now))
        .await
        .map_err(anyhow::Error::from)
        .and_then(|r| r)
    {
        tracing::warn!(error = %e, "metrics flush at shutdown failed");
    }
}

/// Count the lines stored before metrics were counted live, newest hour
/// first: the local store back to the start of its retention window, then
/// retained history back to [`DEEPEST_MS`].
pub async fn backfill(
    metrics: Arc<Metrics>,
    store: Arc<dyn Store>,
    archive: Option<Arc<dyn Archive>>,
    settings: Arc<Settings>,
    shutdown: CancellationToken,
) {
    loop {
        if shutdown.is_cancelled() {
            return;
        }
        let p = metrics.progress();
        let step = if !p.done {
            backfill_hour(&metrics, store.as_ref(), settings.retention_ms()).await
        } else {
            let now = chrono::Utc::now().timestamp_millis();
            backfill_archive_hour(&metrics, archive.as_deref(), now).await
        };
        match step {
            Ok(_) if metrics.progress().complete() => return,
            Ok(_) => tokio::task::yield_now().await,
            Err(e) => {
                tracing::warn!(error = %e, "metrics backfill paused; retrying in a minute");
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(60)) => {}
                    _ = shutdown.cancelled() => return,
                }
            }
        }
    }
}

/// Count one hour (the newest not yet counted). `false` once there is nothing left.
pub async fn backfill_hour(
    metrics: &Metrics,
    store: &dyn Store,
    retention_ms: i64,
) -> anyhow::Result<bool> {
    let p = metrics.progress();
    if p.done {
        return Ok(false);
    }
    let floor = p.live_since - retention_ms;
    if p.backfilled_to <= floor {
        metrics.merge_counted(
            &HashMap::new(),
            &Versions::default(),
            p.backfilled_to,
            true,
            p.archive_done,
        )?;
        return Ok(false);
    }
    let hour = ((p.backfilled_to - 1).div_euclid(HOUR_MS) * HOUR_MS).max(floor);
    let mut acc = HashMap::new();
    let mut versions = Versions::default();
    let mut cursor = None;
    loop {
        let page = store
            .search(&SearchQuery {
                since: Some(hour),
                until: Some(p.backfilled_to - 1),
                order: Order::Oldest,
                limit: crate::search::MAX_PAGE,
                cursor,
                ..Default::default()
            })
            .await?;
        // Lines received since metrics went live are already counted.
        let old: Vec<Line> = page
            .lines
            .into_iter()
            .filter(|l| l.received < p.live_since)
            .collect();
        tally(&old, &mut acc, &mut versions);
        metrics.counted_backfill(old.len() as u64);
        match page.next_cursor {
            Some(c) => cursor = Some(c),
            None => break,
        }
        tokio::task::yield_now().await;
    }
    metrics.merge_counted(&acc, &versions, hour, hour <= floor, p.archive_done)?;
    Ok(hour > floor)
}

/// Count one archived hour past the local store (the newest not yet
/// counted). `false` once there is nothing left, or no retained history.
pub async fn backfill_archive_hour(
    metrics: &Metrics,
    archive: Option<&dyn Archive>,
    now: i64,
) -> anyhow::Result<bool> {
    let p = metrics.progress();
    if p.archive_done {
        return Ok(false);
    }
    let deepest = p.live_since - DEEPEST_MS;
    let finish = || {
        metrics.merge_counted(
            &HashMap::new(),
            &Versions::default(),
            p.backfilled_to,
            p.done,
            true,
        )
    };
    let Some(archive) = archive else {
        finish()?;
        return Ok(false);
    };
    let hours = archive.hours(deepest, p.backfilled_to, now).await?;
    let (Some(&hour), Some(&oldest)) = (hours.first(), hours.last()) else {
        finish()?;
        return Ok(false);
    };
    metrics.set_floor(oldest.max(deepest));
    let since = hour.max(deepest);
    // An hour the local count stopped inside: only the part before it.
    let until = (hour + HOUR_MS).min(p.backfilled_to) - 1;
    let mut acc = HashMap::new();
    let mut versions = Versions::default();
    let mut cursor = None;
    loop {
        let page = archive
            .page(
                hour,
                &SearchQuery {
                    since: Some(since),
                    until: Some(until),
                    order: Order::Oldest,
                    limit: crate::search::MAX_PAGE,
                    cursor,
                    ..Default::default()
                },
            )
            .await?;
        let old: Vec<Line> = page
            .lines
            .into_iter()
            .filter(|l| l.received < p.live_since)
            .collect();
        tally(&old, &mut acc, &mut versions);
        metrics.counted_backfill(old.len() as u64);
        match page.next_cursor {
            Some(c) => cursor = Some(c),
            None => break,
        }
        tokio::task::yield_now().await;
    }
    let last = hours.len() == 1 || since <= deepest;
    metrics.merge_counted(&acc, &versions, since, p.done, last)?;
    Ok(!last)
}

// ---- reads --------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
struct BackfillRun {
    started: i64,
    /// Where the backfill stood when this run started.
    from: i64,
    lines: u64,
}

/// The backfill while it runs (board 01.4): "10 of 24 hours · 412k lines · about 3 min left".
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
pub struct BackfillStatus {
    pub hours_done: u32,
    pub hours_total: u32,
    /// Lines counted by the backfill since quiet started.
    pub lines: u64,
    /// Time left at the pace so far, ms; `null` until an hour is counted.
    pub eta_ms: Option<i64>,
}

/// The window a metrics read covers.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Window {
    pub from: i64,
    pub to: i64,
}

impl Window {
    /// The last `span` ms up to the end of the current minute.
    pub fn last(span: i64, now: i64) -> Self {
        let to = (now.div_euclid(MINUTE_MS) + 1) * MINUTE_MS;
        Window {
            from: to - span,
            to,
        }
    }

    /// An exact range (a zoom), widened to whole minutes.
    pub fn between(from: i64, to: i64) -> Self {
        let from = from.div_euclid(MINUTE_MS) * MINUTE_MS;
        let to = ((to + MINUTE_MS - 1).div_euclid(MINUTE_MS) * MINUTE_MS).max(from + MINUTE_MS);
        Window { from, to }
    }

    fn span(&self) -> i64 {
        self.to - self.from
    }

    fn minutes(&self) -> f64 {
        self.span() as f64 / MINUTE_MS as f64
    }

    /// Whole-minute steps, about `n` of them.
    fn step(&self, n: i64) -> i64 {
        let per = (self.span() / n.max(1)).max(MINUTE_MS);
        per.div_euclid(MINUTE_MS) * MINUTE_MS
    }
}

/// One step of the three charts.
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
pub struct MetricStep {
    /// Step start, unix ms.
    pub t: i64,
    /// Requests per minute, weighted.
    pub rpm: f64,
    /// Share of requests that were 5xx / 4xx (0 to 1); `null` with no requests.
    pub err5: Option<f64>,
    pub err4: Option<f64>,
    /// Latency percentiles, ms; `null` with no `duration_ms`.
    pub p50: Option<f64>,
    pub p95: Option<f64>,
    pub p99: Option<f64>,
    /// Request lines as written in the step, and those sampled without `sample_rate`
    /// (so the page can tell when a source started sending it).
    pub request_lines: u64,
    pub unweighted: u64,
}

/// The window's headline numbers.
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
pub struct MetricSummary {
    /// Requests per minute over the window, weighted.
    pub rpm: f64,
    /// The same over the window before (`null` before anything was counted).
    pub prev_rpm: Option<f64>,
    pub err5: Option<f64>,
    pub err4: Option<f64>,
    pub p50: Option<f64>,
    pub p95: Option<f64>,
    pub p99: Option<f64>,
    /// Requests, weighted.
    pub requests: f64,
    /// Request lines as written, and every line of the source.
    pub request_lines: u64,
    pub lines: u64,
    /// Request lines with `duration_ms`.
    pub timed: u64,
    /// Sampled request lines without `sample_rate`, counted as 1.
    pub unweighted: u64,
}

/// A deploy inside the window: the minute `version` took over from `previous`.
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
pub struct Deploy {
    /// First seen, unix ms.
    pub at: i64,
    pub version: String,
    pub previous: String,
    /// The field that carries it (`version`, `commit_sha`, …).
    pub field: String,
}

/// `GET /api/sources/:name/metrics`: the Overview's three cards.
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
pub struct SourceMetrics {
    pub from: i64,
    pub to: i64,
    pub step_ms: i64,
    pub steps: Vec<MetricStep>,
    pub summary: MetricSummary,
    pub deploys: Vec<Deploy>,
    /// While the backfill runs: minutes before this are not counted yet
    /// (the card hatches them). `null` once everything stored is counted.
    pub counted_from: Option<i64>,
    /// The backfill's progress while it runs; `null` once done.
    pub backfill: Option<BackfillStatus>,
}

/// One row of the routes table.
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
pub struct RouteMetrics {
    /// `GET`, or empty when lines carry no method.
    pub method: String,
    pub route: String,
    /// The `(no route)` row: requests without a route field.
    pub no_route: bool,
    pub rpm: f64,
    pub err5: Option<f64>,
    pub err4: Option<f64>,
    pub p50: Option<f64>,
    pub p95: Option<f64>,
    /// Requests per step (24 steps over the window, one per minute in a shorter zoom), weighted.
    pub trend: Vec<f64>,
}

/// `GET /api/sources/:name/routes`: the routes table, busiest first.
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
pub struct SourceRoutes {
    pub from: i64,
    pub to: i64,
    pub routes: Vec<RouteMetrics>,
}

fn rate(part: f64, whole: f64) -> Option<f64> {
    (whole > 0.0).then(|| part / whole)
}

const STEPS: i64 = 60;
const TREND_STEPS: i64 = 24;

impl Metrics {
    pub fn source_metrics(
        &self,
        source: &str,
        w: Window,
        retention_ms: i64,
    ) -> anyhow::Result<SourceMetrics> {
        let step = w.step(STEPS);
        let n = ((w.span() + step - 1) / step) as usize;
        let rows = self.minutes(source, Some(TOTAL), w.from, w.to)?;
        let mut steps = vec![Acc::default(); n];
        let mut all = Acc::default();
        for (_, m, a) in &rows {
            let i = ((m - w.from) / step) as usize;
            if let Some(s) = steps.get_mut(i) {
                s.merge(a);
            }
            all.merge(a);
        }
        let step_min = step as f64 / MINUTE_MS as f64;
        let steps = steps
            .iter()
            .enumerate()
            .map(|(i, a)| MetricStep {
                t: w.from + i as i64 * step,
                rpm: a.weighted / step_min,
                err5: rate(a.w5, a.weighted),
                err4: rate(a.w4, a.weighted),
                p50: a.sketch.quantile(0.5),
                p95: a.sketch.quantile(0.95),
                p99: a.sketch.quantile(0.99),
                request_lines: a.reqs,
                unweighted: a.unweighted,
            })
            .collect();
        let prev = Window {
            from: w.from - w.span(),
            to: w.from,
        };
        let p = self.progress();
        let prev_rows = self.minutes(source, Some(TOTAL), prev.from, prev.to)?;
        let counted_since = if p.complete() {
            i64::MIN
        } else {
            p.backfilled_to
        };
        let prev_rpm = (prev.from >= counted_since || !prev_rows.is_empty())
            .then(|| prev_rows.iter().map(|(_, _, a)| a.weighted).sum::<f64>() / prev.minutes());
        let deploys = self.deploys(source, w.from, w.to)?;
        Ok(SourceMetrics {
            from: w.from,
            to: w.to,
            step_ms: step,
            steps,
            summary: MetricSummary {
                rpm: all.weighted / w.minutes(),
                prev_rpm,
                err5: rate(all.w5, all.weighted),
                err4: rate(all.w4, all.weighted),
                p50: all.sketch.quantile(0.5),
                p95: all.sketch.quantile(0.95),
                p99: all.sketch.quantile(0.99),
                requests: all.weighted,
                request_lines: all.reqs,
                lines: all.lines,
                timed: all.timed,
                unweighted: all.unweighted,
            },
            deploys,
            counted_from: (!p.complete() && p.backfilled_to > w.from).then_some(p.backfilled_to),
            backfill: self.backfill_status(retention_ms, chrono::Utc::now().timestamp_millis()),
        })
    }

    pub fn source_routes(&self, source: &str, w: Window) -> anyhow::Result<SourceRoutes> {
        // One bar per minute in a short zoom, never more than 24.
        let bars = (w.span() / MINUTE_MS).clamp(1, TREND_STEPS);
        let step = w.span() / bars;
        let mut by: HashMap<String, (Acc, Vec<f64>)> = HashMap::new();
        for (r, m, a) in self.minutes(source, None, w.from, w.to)? {
            if r == TOTAL {
                continue;
            }
            let e = by
                .entry(r)
                .or_insert_with(|| (Acc::default(), vec![0.0; bars as usize]));
            e.0.merge(&a);
            let i = (((m - w.from) / step) as usize).min(bars as usize - 1);
            e.1[i] += a.weighted;
        }
        let mut routes: Vec<RouteMetrics> = by
            .into_iter()
            .map(|(key, (a, trend))| {
                let no_route = key == NO_ROUTE;
                let (method, route) = match key.split_once(' ') {
                    Some((m, r)) if !no_route && m.chars().all(|c| c.is_ascii_uppercase()) => {
                        (m.to_string(), r.to_string())
                    }
                    _ => (String::new(), key),
                };
                RouteMetrics {
                    method,
                    route,
                    no_route,
                    rpm: a.weighted / w.minutes(),
                    err5: rate(a.w5, a.weighted),
                    err4: rate(a.w4, a.weighted),
                    p50: a.sketch.quantile(0.5),
                    p95: a.sketch.quantile(0.95),
                    trend,
                }
            })
            .collect();
        // Busiest first; the (no route) row last.
        routes.sort_by(|a, b| {
            a.no_route
                .cmp(&b.no_route)
                .then(b.rpm.total_cmp(&a.rpm))
                .then(a.route.cmp(&b.route))
        });
        Ok(SourceRoutes {
            from: w.from,
            to: w.to,
            routes,
        })
    }
}

// ---- jobs (board 02) -----------------------------------------------------------------

/// One step of "jobs per minute": attempts by how they ended, weighted.
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
pub struct JobStep {
    pub t: i64,
    pub completed: f64,
    pub retried: f64,
    pub failed: f64,
}

/// The four figures (02.1).
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
pub struct JobSummary {
    /// Jobs completed per minute, and in the window.
    pub per_min: f64,
    pub completed: f64,
    /// Jobs that failed for good (once each, on the final attempt).
    pub failed: f64,
    /// failed ÷ (completed + failed); `null` with no finished jobs.
    pub fail_rate: Option<f64>,
    /// Attempts that failed and will be retried, and per hour.
    pub retried: f64,
    pub retries_per_hour: f64,
    /// The job with the most retries and its share of them.
    pub top_retry_job: Option<String>,
    pub top_retry_share: Option<f64>,
    /// Queue wait, ms; `null` without `queue_wait_ms`.
    pub wait_p50: Option<f64>,
    pub wait_p95: Option<f64>,
    /// Attempts as written.
    pub attempts: u64,
}

/// One job in the jobs table.
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
pub struct JobRow {
    pub name: String,
    pub queue: String,
    /// Completed per hour over the window.
    pub done_per_hour: f64,
    pub failed: f64,
    pub fail_rate: Option<f64>,
    pub retries: f64,
    pub wait_p95: Option<f64>,
    pub run_p95: Option<f64>,
}

/// A run of steps with far more failures than usual: the band on the chart
/// and the caption under it. `job` and `error` are filled from stored lines.
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
pub struct JobSpike {
    pub from: i64,
    pub to: i64,
    pub failures: f64,
    /// Steps (indexes into `steps`), first and last, for the band.
    pub first_step: u32,
    pub last_step: u32,
    pub job: Option<String>,
    pub error: Option<String>,
}

/// `GET /api/sources/:name/jobs`: the Jobs tab (02.1) and the jobs card (02.2).
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
pub struct SourceJobs {
    pub from: i64,
    pub to: i64,
    pub step_ms: i64,
    pub steps: Vec<JobStep>,
    pub summary: JobSummary,
    /// Most failures first.
    pub jobs: Vec<JobRow>,
    pub spike: Option<JobSpike>,
}

impl Metrics {
    /// Job minutes of `source` in `[from, to)`: (`name \t queue`, minute, totals).
    fn job_minutes(
        &self,
        source: &str,
        from: i64,
        to: i64,
    ) -> anyhow::Result<Vec<(String, i64, JobAcc)>> {
        let db = self.db.lock().unwrap();
        let mut out = Vec::new();
        {
            let mut st = db.prepare_cached(
                "SELECT job, minute, attempts, completed, retried, failed, wait, run FROM metric_jobs
                 WHERE source = ?1 AND minute >= ?2 AND minute < ?3",
            )?;
            for row in st.query_map(params![source, from, to], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    JobAcc {
                        attempts: r.get::<_, i64>(2)? as u64,
                        completed: r.get(3)?,
                        retried: r.get(4)?,
                        failed: r.get(5)?,
                        wait: Sketch::from_bytes(&r.get::<_, Vec<u8>>(6)?),
                        run: Sketch::from_bytes(&r.get::<_, Vec<u8>>(7)?),
                    },
                ))
            })? {
                out.push(row?);
            }
        }
        for ((s, j, m), a) in self.pending_versions.lock().unwrap().jobs.iter() {
            if s == source && *m >= from && *m < to {
                out.push((j.clone(), *m, a.clone()));
            }
        }
        Ok(out)
    }

    pub fn source_jobs(&self, source: &str, w: Window) -> anyhow::Result<SourceJobs> {
        let step = w.step(STEPS);
        let n = ((w.span() + step - 1) / step) as usize;
        let rows = self.job_minutes(source, w.from, w.to)?;
        let mut steps = vec![JobAcc::default(); n];
        let mut all = JobAcc::default();
        let mut per_job: BTreeMap<String, JobAcc> = BTreeMap::new();
        for (j, m, a) in &rows {
            if let Some(st) = steps.get_mut(((m - w.from) / step) as usize) {
                st.merge(a);
            }
            all.merge(a);
            per_job.entry(j.clone()).or_default().merge(a);
        }
        let hours = w.span() as f64 / HOUR_MS as f64;
        let finished = |a: &JobAcc| rate(a.failed, a.completed + a.failed);
        let top = per_job
            .iter()
            .filter(|(_, a)| a.retried > 0.0)
            .max_by(|a, b| a.1.retried.total_cmp(&b.1.retried));
        let mut jobs: Vec<JobRow> = per_job
            .iter()
            .map(|(k, a)| {
                let (name, queue) = k.split_once('\t').unwrap_or((k, ""));
                JobRow {
                    name: name.to_string(),
                    queue: queue.to_string(),
                    done_per_hour: a.completed / hours,
                    failed: a.failed,
                    fail_rate: finished(a),
                    retries: a.retried,
                    wait_p95: a.wait.quantile(0.95),
                    run_p95: a.run.quantile(0.95),
                }
            })
            .collect();
        jobs.sort_by(|a, b| {
            b.failed
                .total_cmp(&a.failed)
                .then(b.done_per_hour.total_cmp(&a.done_per_hour))
                .then(a.name.cmp(&b.name))
        });
        let spike = spike(&steps).map(|(i, j)| {
            let band = Window {
                from: w.from + i as i64 * step,
                to: w.from + (j as i64 + 1) * step,
            };
            JobSpike {
                from: band.from,
                to: band.to,
                failures: steps[i..=j].iter().map(|s| s.failed).sum(),
                first_step: i as u32,
                last_step: j as u32,
                job: None,
                error: None,
            }
        });
        Ok(SourceJobs {
            from: w.from,
            to: w.to,
            step_ms: step,
            steps: steps
                .iter()
                .enumerate()
                .map(|(i, a)| JobStep {
                    t: w.from + i as i64 * step,
                    completed: a.completed,
                    retried: a.retried,
                    failed: a.failed,
                })
                .collect(),
            summary: JobSummary {
                per_min: all.completed / w.minutes(),
                completed: all.completed,
                failed: all.failed,
                fail_rate: finished(&all),
                retried: all.retried,
                retries_per_hour: all.retried / hours,
                top_retry_job: top.map(|(k, _)| k.split('\t').next().unwrap_or(k).to_string()),
                top_retry_share: top.and_then(|(_, a)| rate(a.retried, all.retried)),
                wait_p50: all.wait.quantile(0.5),
                wait_p95: all.wait.quantile(0.95),
                attempts: all.attempts,
            },
            jobs,
            spike,
        })
    }
}

/// The run of steps with the most failures, when they stand far above the
/// usual level (3× the median step, at least 5 a step, 15 in all), so a quiet
/// worker's odd failure is not a spike. Inclusive indexes.
fn spike(steps: &[JobAcc]) -> Option<(usize, usize)> {
    let mut sorted: Vec<f64> = steps.iter().map(|s| s.failed).collect();
    sorted.sort_by(f64::total_cmp);
    let median = sorted.get(sorted.len() / 2).copied().unwrap_or(0.0);
    let bar = (median * 3.0).max(5.0);
    let mut best: Option<(usize, usize, f64)> = None;
    let mut i = 0;
    while i < steps.len() {
        if steps[i].failed > bar {
            let mut j = i;
            let mut sum = 0.0;
            // Allow a single quieter step inside a spike.
            while j < steps.len()
                && (steps[j].failed > bar || (j + 1 < steps.len() && steps[j + 1].failed > bar))
            {
                sum += steps[j].failed;
                j += 1;
            }
            let end = j - 1;
            if best.is_none_or(|b| sum > b.2) {
                best = Some((i, end, sum));
            }
            i = j;
        } else {
            i += 1;
        }
    }
    best.filter(|b| b.2 >= 15.0).map(|(a, b, _)| (a, b))
}

// ---- deploy impact (board 01.2) ----------------------------------------------------

/// How long either side of a deploy is compared.
pub const IMPACT_SPAN_MS: i64 = 20 * MINUTE_MS;

/// What changed on a route across a deploy.
#[derive(Debug, Clone, Copy, Serialize, TS, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum RouteChange {
    /// No 5xx before, some after.
    NewErrors,
    /// More 5xx than before.
    MoreErrors,
    /// p95 well up.
    Slower,
    NoChange,
}

/// One route, the 20 minutes before vs after a deploy.
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
pub struct RouteImpact {
    pub method: String,
    pub route: String,
    pub no_route: bool,
    pub err5_before: Option<f64>,
    pub err5_after: Option<f64>,
    pub p95_before: Option<f64>,
    pub p95_after: Option<f64>,
    pub change: RouteChange,
}

/// `GET /api/sources/:name/deploy-impact`: the newest deploy in the window
/// that was followed by more 5xx or a slower p95, compared 20 minutes either
/// side (board 01.2). `null` when no deploy in the window changed anything.
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
pub struct DeployImpact {
    pub deploy: Deploy,
    pub err5_before: Option<f64>,
    pub err5_after: Option<f64>,
    pub p95_before: Option<f64>,
    pub p95_after: Option<f64>,
    /// 5xx went up (else only latency did).
    pub errors: bool,
    /// The deploy's first line on the new version, and the first 5xx after
    /// it, unix ms (from the stored lines; `null` when not found).
    pub first_line_at: Option<i64>,
    pub first_error_at: Option<i64>,
    /// Routes, most changed first.
    pub routes: Vec<RouteImpact>,
}

/// Enough requests on a side to compare.
const IMPACT_MIN_REQUESTS: f64 = 20.0;
const ROUTE_MIN_REQUESTS: f64 = 5.0;

fn more_errors(before: Option<f64>, after: Option<f64>) -> bool {
    let (b, a) = (before.unwrap_or(0.0), after.unwrap_or(0.0));
    a >= b + 0.01 && a >= 2.0 * b
}

fn slower(before: Option<f64>, after: Option<f64>) -> bool {
    match (before, after) {
        (Some(b), Some(a)) => a >= (1.5 * b).max(b + 100.0),
        _ => false,
    }
}

impl Metrics {
    pub fn deploy_impact(&self, source: &str, w: Window) -> anyhow::Result<Option<DeployImpact>> {
        let mut deploys = self.deploys(source, w.from, w.to)?;
        deploys.reverse();
        for d in deploys {
            let before = Window {
                from: d.at - IMPACT_SPAN_MS,
                to: d.at,
            };
            let after = Window {
                from: d.at,
                to: d.at + IMPACT_SPAN_MS,
            };
            let side = |win: Window| -> anyhow::Result<(Acc, HashMap<String, Acc>)> {
                let mut total = Acc::default();
                let mut routes: HashMap<String, Acc> = HashMap::new();
                for (r, _, a) in self.minutes(source, None, win.from, win.to)? {
                    if r == TOTAL {
                        total.merge(&a);
                    } else {
                        routes.entry(r).or_default().merge(&a);
                    }
                }
                Ok((total, routes))
            };
            let (tb, rb) = side(before)?;
            let (ta, ra) = side(after)?;
            if tb.weighted < IMPACT_MIN_REQUESTS || ta.weighted < IMPACT_MIN_REQUESTS {
                continue;
            }
            let (e5b, e5a) = (rate(tb.w5, tb.weighted), rate(ta.w5, ta.weighted));
            let (p95b, p95a) = (tb.sketch.quantile(0.95), ta.sketch.quantile(0.95));
            let errors = more_errors(e5b, e5a);
            if !errors && !slower(p95b, p95a) {
                continue;
            }
            let mut keys: Vec<&String> = rb.keys().chain(ra.keys()).collect();
            keys.sort();
            keys.dedup();
            let mut routes: Vec<RouteImpact> = keys
                .into_iter()
                .filter_map(|key| {
                    let (b, a) = (rb.get(key), ra.get(key));
                    let enough =
                        |x: Option<&Acc>| x.is_some_and(|x| x.weighted >= ROUTE_MIN_REQUESTS);
                    if !enough(a) && !enough(b) {
                        return None;
                    }
                    let e = |x: Option<&Acc>| x.and_then(|x| rate(x.w5, x.weighted));
                    let p = |x: Option<&Acc>| x.and_then(|x| x.sketch.quantile(0.95));
                    let (eb, ea, pb, pa) = (e(b), e(a), p(b), p(a));
                    let change = if enough(a) && more_errors(eb, ea) {
                        if eb.unwrap_or(0.0) == 0.0 {
                            RouteChange::NewErrors
                        } else {
                            RouteChange::MoreErrors
                        }
                    } else if enough(a) && enough(b) && slower(pb, pa) {
                        RouteChange::Slower
                    } else {
                        RouteChange::NoChange
                    };
                    let no_route = key == NO_ROUTE;
                    let (method, route) = match key.split_once(' ') {
                        Some((m, r)) if !no_route && m.chars().all(|c| c.is_ascii_uppercase()) => {
                            (m.to_string(), r.to_string())
                        }
                        _ => (String::new(), key.clone()),
                    };
                    Some(RouteImpact {
                        method,
                        route,
                        no_route,
                        err5_before: eb,
                        err5_after: ea,
                        p95_before: pb,
                        p95_after: pa,
                        change,
                    })
                })
                .collect();
            routes.sort_by(|x, y| {
                x.change
                    .cmp(&y.change)
                    .then(
                        y.err5_after
                            .unwrap_or(0.0)
                            .total_cmp(&x.err5_after.unwrap_or(0.0)),
                    )
                    .then(x.route.cmp(&y.route))
            });
            return Ok(Some(DeployImpact {
                deploy: d,
                err5_before: e5b,
                err5_after: e5a,
                p95_before: p95b,
                p95_after: p95a,
                errors,
                first_line_at: None,
                first_error_at: None,
                routes,
            }));
        }
        Ok(None)
    }
}

pub mod errors;

#[cfg(test)]
mod tests;
