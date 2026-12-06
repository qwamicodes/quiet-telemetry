//! Error groups (v0.2 page 03): error lines grouped by fingerprint.
//!
//! - **What is an error line.** A line at level `error` / `fatal`, a
//!   request answered with a 5xx, or a line with an `error` and no level.
//!   A request answered with a 4xx is the client's mistake and stays out,
//!   even at level `error` (the Overview counts 4xx on its own). A job attempt the queue will retry is left
//!   out: a job fails once, on its final attempt (page 02).
//! - **Fingerprint.** `error.name` + `error.message` with ids and numbers
//!   stripped + the first app stack frame (03.1). Without a stack, the
//!   line's `flow` stands in for the frame (03.3). A 5xx with no error
//!   object is grouped by route and status (03.4); an error-level line with
//!   neither, by its message and flow.
//! - **Muting** hides a group from Open and from the tab's count, nothing
//!   else: its lines still count toward the error rate and show in the
//!   stream. A muted group comes back when its rate doubles, or when it
//!   shows up on a new version (03.2).
//!
//! Per group quiet keeps events per (minute, route, status), when it was
//! first and last seen, and its newest [`SAMPLES`] lines, which give the
//! panel its evidence, common field and latest line.

use super::{get, number, text, Metrics, Window, KEEP_MS, MINUTE_MS, NO_ROUTE, VERSION_KEYS};
use crate::hub::Line;
use crate::normalize::Level;
use crate::search::field_at;
use rusqlite::{params, OptionalExtension, Transaction};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use ts_rs::TS;

/// Lines kept per group for the panel.
pub const SAMPLES: usize = 50;
/// Bars in a table row ("24h" column) and in the panel.
const ROW_BARS: i64 = 24;
const PANEL_BARS: i64 = 48;

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS error_minutes (
  source TEXT NOT NULL, fp TEXT NOT NULL, minute INTEGER NOT NULL,
  route TEXT NOT NULL, status INTEGER NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY (source, fp, minute, route, status)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS error_minutes_by_source ON error_minutes (source, minute);
CREATE TABLE IF NOT EXISTS error_groups (
  source TEXT NOT NULL, fp TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
  sub TEXT NOT NULL, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
  PRIMARY KEY (source, fp)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS error_samples (
  source TEXT NOT NULL, fp TEXT NOT NULL, ts INTEGER NOT NULL, line_id INTEGER NOT NULL,
  flow_id TEXT, fields TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS error_samples_by_group ON error_samples (source, fp, ts);
CREATE TABLE IF NOT EXISTS error_mutes (
  source TEXT NOT NULL, fp TEXT NOT NULL, muted_at INTEGER NOT NULL, muted_by TEXT NOT NULL,
  note TEXT, rate REAL NOT NULL, version TEXT,
  PRIMARY KEY (source, fp)) WITHOUT ROWID;
";

/// What the counts are cleared of when counting changes (mutes stay).
pub const RESET: &str =
    "DELETE FROM error_minutes; DELETE FROM error_groups; DELETE FROM error_samples;";

/// How a group was keyed, which decides its subtitle and evidence.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ErrorKind {
    /// Name + message + first app stack frame (03.1).
    Stack,
    /// Name + message + flow: the line has an error but no stack (03.3).
    NoStack,
    /// Route + status: a 5xx with no error object (03.4).
    Status,
    /// Message + flow: an error-level line with no error object and no 5xx.
    Message,
}

impl ErrorKind {
    fn as_str(self) -> &'static str {
        match self {
            ErrorKind::Stack => "stack",
            ErrorKind::NoStack => "no_stack",
            ErrorKind::Status => "status",
            ErrorKind::Message => "message",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "stack" => ErrorKind::Stack,
            "status" => ErrorKind::Status,
            "message" => ErrorKind::Message,
            _ => ErrorKind::NoStack,
        }
    }
}

/// One error line, as it adds to a group.
#[derive(Debug, Clone, PartialEq)]
pub struct ErrObs {
    pub fp: String,
    pub kind: ErrorKind,
    pub title: String,
    pub sub: String,
    /// The request's route, else the line's flow, else "".
    pub route: String,
    /// The HTTP status, 0 when there is none.
    pub status: u16,
}

#[derive(Debug, Clone)]
pub struct Seen {
    kind: ErrorKind,
    title: String,
    sub: String,
    first: i64,
    last: i64,
}

#[derive(Debug, Clone)]
pub struct Sample {
    ts: i64,
    line_id: u64,
    flow_id: Option<String>,
    fields: String,
}

/// Error lines counted since the last write.
#[derive(Debug, Default)]
pub struct ErrorTally {
    minutes: HashMap<(String, String, i64, String, u16), u64>,
    groups: HashMap<(String, String), Seen>,
    samples: HashMap<(String, String), Vec<Sample>>,
}

impl ErrorTally {
    pub fn is_empty(&self) -> bool {
        self.minutes.is_empty()
    }

    pub fn add(&mut self, l: &Line, o: ErrObs, minute: i64) {
        let key = (l.source.clone(), o.fp.clone());
        *self
            .minutes
            .entry((key.0.clone(), key.1.clone(), minute, o.route, o.status))
            .or_default() += 1;
        let seen = self.groups.entry(key.clone()).or_insert_with(|| Seen {
            kind: o.kind,
            title: o.title.clone(),
            sub: o.sub.clone(),
            first: l.ts,
            last: l.ts,
        });
        seen.first = seen.first.min(l.ts);
        if l.ts >= seen.last {
            seen.last = l.ts;
            seen.title = o.title;
            seen.sub = o.sub;
        }
        let samples = self.samples.entry(key).or_default();
        samples.push(Sample {
            ts: l.ts,
            line_id: l.id,
            flow_id: l.display_id.as_ref().map(|d| d.value.clone()),
            fields: l
                .fields
                .as_ref()
                .map(Value::to_string)
                .unwrap_or_else(|| "{}".into()),
        });
        if samples.len() > SAMPLES * 2 {
            samples.sort_by_key(|s| std::cmp::Reverse(s.ts));
            samples.truncate(SAMPLES);
        }
    }
}

// ---- fingerprints -------------------------------------------------------------------

/// FNV-1a, so a fingerprint stays the same across builds.
fn fnv(s: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

fn fingerprint(parts: &[&str]) -> String {
    format!("fp_{:06x}", fnv(&parts.join("\u{1f}")) & 0xff_ffff)
}

/// A message with its ids and numbers stripped: `connect 10.0.2.14:6379`
/// → `connect #.#.#.#:#`, `req_8f2a7d91` → `<id>`.
pub fn normalize(msg: &str) -> String {
    let mut out = String::with_capacity(msg.len());
    let mut word = String::new();
    let flush = |word: &mut String, out: &mut String| {
        if word.is_empty() {
            return;
        }
        let digits = word.chars().any(|c| c.is_ascii_digit());
        let letters = word.chars().any(|c| c.is_ascii_alphabetic());
        // `3000ms`, `10s`: a number with a unit. Anything else mixing
        // letters and digits at length 6+ is an id.
        let unit = word.trim_end_matches(|c: char| c.is_ascii_alphabetic());
        let is_measure = !unit.is_empty()
            && word.len() - unit.len() <= 3
            && unit.chars().all(|c| c.is_ascii_digit());
        if digits && letters && word.len() >= 6 && !is_measure {
            out.push_str("<id>");
        } else if digits {
            let mut in_num = false;
            for c in word.chars() {
                if c.is_ascii_digit() {
                    if !in_num {
                        out.push('#');
                    }
                    in_num = true;
                } else {
                    in_num = false;
                    out.push(c);
                }
            }
        } else {
            out.push_str(word);
        }
        word.clear();
    };
    for c in msg.chars() {
        if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
            word.push(c);
        } else {
            flush(&mut word, &mut out);
            out.push(c);
        }
    }
    flush(&mut word, &mut out);
    out
}

/// One `at …` line of a stack: what ran, and where.
struct Frame<'a> {
    func: &'a str,
    loc: &'a str,
}

fn frames(stack: &str) -> impl Iterator<Item = Frame<'_>> {
    stack.lines().filter_map(|l| {
        let l = l.trim().strip_prefix("at ")?;
        Some(match l.rfind(" (") {
            Some(i) if l.ends_with(')') => Frame {
                func: &l[..i],
                loc: &l[i + 2..l.len() - 1],
            },
            _ => Frame { func: "", loc: l },
        })
    })
}

fn is_app(loc: &str) -> bool {
    !(loc.contains("node_modules")
        || loc.starts_with("node:")
        || loc.starts_with("internal/")
        || loc.contains("<anonymous>")
        || loc == "native")
}

/// `file:///app/src/reports/build.ts:118:31` → `src/reports/build.ts:118`.
fn short_loc(loc: &str) -> String {
    let loc = loc.strip_prefix("file://").unwrap_or(loc);
    // Drop the column, keep the line.
    let mut parts: Vec<&str> = loc.rsplitn(3, ':').collect();
    parts.reverse();
    let (path, line) = match parts.as_slice() {
        [p, l, c] if l.parse::<u32>().is_ok() && c.parse::<u32>().is_ok() => (*p, Some(*l)),
        [p, l] if l.parse::<u32>().is_ok() => (*p, Some(*l)),
        _ => (loc, None),
    };
    let path = match path.find("/src/") {
        Some(i) => &path[i + 1..],
        None => {
            let segs: Vec<&str> = path.rsplit('/').take(2).collect();
            return segs.into_iter().rev().collect::<Vec<_>>().join("/")
                + &line.map(|l| format!(":{l}")).unwrap_or_default();
        }
    };
    match line {
        Some(l) => format!("{path}:{l}"),
        None => path.to_string(),
    }
}

/// Where a stack with no app frame comes from: the package (`ioredis`) or
/// the node module (`node:net`).
fn origin(loc: &str) -> String {
    if let Some(i) = loc.rfind("node_modules/") {
        let rest = &loc[i + "node_modules/".len()..];
        let mut segs = rest.split('/');
        let first = segs.next().unwrap_or_default();
        return if first.starts_with('@') {
            format!("{first}/{}", segs.next().unwrap_or_default())
        } else {
            first.to_string()
        };
    }
    if let Some(m) = loc.strip_prefix("node:") {
        return format!("node:{}", m.split(['/', ':']).next().unwrap_or(m));
    }
    short_loc(loc)
}

fn error_title(name: &str, message: &str, code: Option<&str>) -> String {
    let message = if message.is_empty() {
        code.unwrap_or_default()
    } else {
        message
    };
    if name.is_empty() || name == "Error" {
        if message.is_empty() {
            "Error".into()
        } else {
            message.to_string()
        }
    } else if message.is_empty() {
        name.to_string()
    } else {
        format!("{name}: {message}")
    }
}

fn stack_of(f: &Value, err: Option<&Value>) -> Option<String> {
    err.and_then(|e| e.get("stack"))
        .or_else(|| field_at(f, "stack"))
        .and_then(Value::as_str)
        .filter(|s| s.contains("at "))
        .map(str::to_string)
}

/// The group a line belongs to, when it is an error line. `request` is its
/// (route, status) when it is a request; `retried` when it is a job attempt
/// the queue will run again.
pub fn observe(l: &Line, request: Option<(&str, u16)>, retried: bool) -> Option<ErrObs> {
    let f = l.fields.as_ref()?;
    let status = request.map_or(0, |r| r.1);
    let err = get(f, &["error", "err", "exception"]);
    // An error-level line, a 5xx, or an error with no level at all (a
    // handled error is written at warn and stays out).
    let error_line = match l.level {
        Some(Level::Error | Level::Fatal) => true,
        None => err.is_some(),
        _ => false,
    };
    // A 4xx is the client's mistake: the Overview counts it, the groups don't.
    let client = (400..500).contains(&status);
    if retried || client || !(error_line || status >= 500) {
        return None;
    }
    let flow = get(f, &["flow", "job", "job_name"]).and_then(text);
    let route = match request {
        Some((r, _)) => r.to_string(),
        None => flow.clone().unwrap_or_default(),
    };
    let parsed = err.map(|e| match e {
        Value::Object(_) => (
            get(e, &["name", "type"]).and_then(text).unwrap_or_default(),
            get(e, &["message", "msg"])
                .and_then(text)
                .unwrap_or_default(),
            get(e, &["code"]).and_then(text),
        ),
        other => (String::new(), text(other).unwrap_or_default(), None),
    });
    let flow_txt = flow.as_deref().unwrap_or_default();
    let obs = match parsed {
        Some((name, message, code)) => {
            let title = error_title(&name, &message, code.as_deref());
            let norm = normalize(&message);
            match stack_of(f, err) {
                Some(stack) => {
                    let all: Vec<Frame> = frames(&stack).collect();
                    let app = all.iter().find(|fr| is_app(fr.loc));
                    let (key, sub) = match (app, all.first()) {
                        (Some(fr), _) => {
                            let path = short_loc(fr.loc);
                            let file = path.rsplit_once(':').map_or(path.as_str(), |p| p.0);
                            (format!("{}@{file}", fr.func), path.clone())
                        }
                        (None, Some(fr)) => {
                            let o = origin(fr.loc);
                            (o.clone(), o)
                        }
                        (None, None) => (String::new(), "no app frame".into()),
                    };
                    ErrObs {
                        fp: fingerprint(&["stack", &name, &norm, &key]),
                        kind: ErrorKind::Stack,
                        title,
                        sub,
                        route,
                        status,
                    }
                }
                None => ErrObs {
                    fp: fingerprint(&["no_stack", &name, &norm, flow_txt]),
                    kind: ErrorKind::NoStack,
                    title,
                    sub: match &flow {
                        Some(fl) => format!("no stack · {fl}"),
                        None => "no stack".into(),
                    },
                    route,
                    status,
                },
            }
        }
        None if status >= 500 => {
            let (r, _) = request?;
            let reason = reason(status);
            ErrObs {
                fp: fingerprint(&["status", r, &status.to_string()]),
                kind: ErrorKind::Status,
                title: if r == NO_ROUTE {
                    format!("{status} {reason} with no route")
                } else {
                    format!("{status} {reason} on {r}").replace("  ", " ")
                },
                sub: "no error on the line · grouped by route and status".into(),
                route,
                status,
            }
        }
        None => {
            let msg = l.msg.trim();
            ErrObs {
                fp: fingerprint(&["message", &normalize(msg), flow_txt]),
                kind: ErrorKind::Message,
                title: if msg.is_empty() {
                    "error line".into()
                } else {
                    msg.to_string()
                },
                sub: match &flow {
                    Some(fl) => format!("no error object · {fl}"),
                    None => "no error object".into(),
                },
                route,
                status,
            }
        }
    };
    Some(obs)
}

fn reason(status: u16) -> &'static str {
    match status {
        500 => "Internal Server Error",
        501 => "Not Implemented",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        _ => "",
    }
}

// ---- writing ------------------------------------------------------------------------

pub fn write(tx: &Transaction, t: &ErrorTally) -> anyhow::Result<()> {
    if t.is_empty() {
        return Ok(());
    }
    {
        let mut put = tx.prepare_cached(
            "INSERT INTO error_minutes (source, fp, minute, route, status, n) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT (source, fp, minute, route, status) DO UPDATE SET n = n + excluded.n",
        )?;
        for ((s, fp, m, r, st), n) in &t.minutes {
            put.execute(params![s, fp, m, r, st, *n as i64])?;
        }
        let mut group = tx.prepare_cached(
            "INSERT INTO error_groups (source, fp, kind, title, sub, first_seen, last_seen)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT (source, fp) DO UPDATE SET
               first_seen = min(first_seen, excluded.first_seen),
               title = CASE WHEN excluded.last_seen >= last_seen THEN excluded.title ELSE title END,
               sub = CASE WHEN excluded.last_seen >= last_seen THEN excluded.sub ELSE sub END,
               last_seen = max(last_seen, excluded.last_seen)",
        )?;
        for ((s, fp), g) in &t.groups {
            group.execute(params![
                s,
                fp,
                g.kind.as_str(),
                g.title,
                g.sub,
                g.first,
                g.last
            ])?;
        }
        let mut sample = tx.prepare_cached(
            "INSERT INTO error_samples (source, fp, ts, line_id, flow_id, fields) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        )?;
        let mut trim = tx.prepare_cached(
            "DELETE FROM error_samples WHERE source = ?1 AND fp = ?2 AND rowid NOT IN
               (SELECT rowid FROM error_samples WHERE source = ?1 AND fp = ?2 ORDER BY ts DESC LIMIT ?3)",
        )?;
        for ((s, fp), list) in &t.samples {
            let mut list: Vec<&Sample> = list.iter().collect();
            list.sort_by_key(|x| std::cmp::Reverse(x.ts));
            for x in list.into_iter().take(SAMPLES) {
                sample.execute(params![s, fp, x.ts, x.line_id as i64, x.flow_id, x.fields])?;
            }
            trim.execute(params![s, fp, SAMPLES as i64])?;
        }
    }
    Ok(())
}

pub fn prune(db: &rusqlite::Connection, now: i64) -> anyhow::Result<()> {
    let old = now - KEEP_MS;
    db.execute("DELETE FROM error_minutes WHERE minute < ?1", [old])?;
    db.execute("DELETE FROM error_samples WHERE ts < ?1", [old])?;
    db.execute(
        "DELETE FROM error_groups WHERE last_seen < ?1 AND NOT EXISTS
           (SELECT 1 FROM error_mutes m WHERE m.source = error_groups.source AND m.fp = error_groups.fp)",
        [old],
    )?;
    Ok(())
}

// ---- reading ------------------------------------------------------------------------

/// Who muted a group, when, and why.
#[derive(Debug, Clone, Serialize, TS)]
pub struct GroupMute {
    pub at: i64,
    pub by: String,
    pub note: Option<String>,
    /// Events per row bar that would bring it back (2× its rate when muted).
    pub reopen_per_bar: f64,
}

/// One row of the groups table.
#[derive(Debug, Clone, Serialize, TS)]
pub struct ErrorGroupRow {
    pub fp: String,
    pub kind: ErrorKind,
    pub title: String,
    /// The first app frame, `no stack · create_payment`, …
    pub sub: String,
    #[ts(type = "number")]
    pub events: u64,
    /// Events per bar over the window ([`ROW_BARS`] bars).
    #[ts(type = "number[]")]
    pub histogram: Vec<u64>,
    /// First and last seen, ever (within what quiet keeps).
    pub first_seen: i64,
    pub last_seen: i64,
    /// Routes (or flows) it hit in the window.
    pub routes: u32,
    /// Its most common status in the window.
    pub status: Option<u16>,
    pub mute: Option<GroupMute>,
}

/// The Errors tab: groups in the window, open and muted.
#[derive(Debug, Clone, Serialize, TS)]
pub struct SourceErrors {
    pub from: i64,
    pub to: i64,
    /// Most events first.
    pub open: Vec<ErrorGroupRow>,
    pub muted: Vec<ErrorGroupRow>,
    #[ts(type = "number")]
    pub open_events: u64,
    #[ts(type = "number")]
    pub muted_events: u64,
    /// Request lines in the window, for "13,860 request lines came in" (03.5).
    #[ts(type = "number")]
    pub request_lines: u64,
    /// The newest open error before the window, when there is none in it.
    pub last_error: Option<LastError>,
    /// Open groups in the last 24h, for "Show last 24h · 5 groups".
    pub groups_24h: u32,
}

#[derive(Debug, Clone, Serialize, TS)]
pub struct LastError {
    pub title: String,
    pub at: i64,
}

/// A route (or flow) the group hit.
#[derive(Debug, Clone, Serialize, TS)]
pub struct AffectedRoute {
    pub route: String,
    #[ts(type = "number")]
    pub events: u64,
    pub status: Option<u16>,
}

/// A field = value most of the group's lines share.
#[derive(Debug, Clone, Serialize, TS)]
pub struct CommonField {
    pub key: String,
    pub value: String,
    pub count: u32,
    /// Lines looked at: every event when there are few, else the newest [`SAMPLES`].
    pub of: u32,
}

#[derive(Debug, Clone, Serialize, TS)]
pub struct LatestError {
    pub at: i64,
    /// The line's flow id (`req_8f2a7d`), when it has one.
    pub flow_id: Option<String>,
    #[ts(type = "number")]
    pub line_id: u64,
    pub duration_ms: Option<f64>,
    pub version: Option<String>,
    /// For "Filter stream": the error message as written.
    pub message: Option<String>,
}

/// The panel beside the table.
#[derive(Debug, Clone, Serialize, TS)]
pub struct ErrorGroupDetail {
    pub group: ErrorGroupRow,
    /// Events per bar over the window ([`PANEL_BARS`] bars).
    #[ts(type = "number[]")]
    pub histogram: Vec<u64>,
    /// The newest line's stack: its first line and top three frames.
    pub frames: Option<String>,
    /// What the line says, when there is no stack: `error.code`, `error.details`, …
    pub fields: Vec<(String, String)>,
    /// Most events first.
    pub affected: Vec<AffectedRoute>,
    pub common: Option<CommonField>,
    pub latest: Option<LatestError>,
    /// Events per panel bar that would bring a muted group back.
    pub reopen_per_bar: Option<f64>,
}

/// (fp, minute, route, status, events).
type ErrMinute = (String, i64, String, u16, u64);
/// (ts, line id, flow id, fields).
type StoredSample = (i64, u64, Option<String>, Value);

struct Group {
    fp: String,
    kind: ErrorKind,
    title: String,
    sub: String,
    first: i64,
    last: i64,
}

struct MuteRow {
    at: i64,
    by: String,
    note: Option<String>,
    rate: f64,
    version: Option<String>,
}

/// Keys that every line carries, or that are the error itself: never a
/// group's "common field".
const NOT_COMMON: &[&str] = &[
    "timestamp",
    "time",
    "ts",
    "@timestamp",
    "level",
    "msg",
    "message",
    "service",
    "env",
    "environment",
    "version",
    "commit_sha",
    "host",
    "hostname",
    "pid",
    "region",
    "flow",
    "request_id",
    "trace_id",
    "span_id",
    "job_id",
    "correlation_id",
    "method",
    "path",
    "status_code",
    "status",
    "duration_ms",
    "sample_reason",
    "sample_rate",
    "attempt",
    "final",
    "retry",
    "queue",
    "queue_wait_ms",
    "request.route",
    "request.ip",
    "request.method",
    "request.path",
    "url",
];
const NOT_COMMON_UNDER: &[&str] = &[
    "error.",
    "response.",
    "request.headers.",
    "headers.",
    "service.",
];

fn leaves(v: &Value, prefix: &str, out: &mut Vec<(String, String)>) {
    match v {
        Value::Object(m) => {
            for (k, x) in m {
                let key = if prefix.is_empty() {
                    k.clone()
                } else {
                    format!("{prefix}.{k}")
                };
                leaves(x, &key, out);
            }
        }
        Value::String(s) if !s.is_empty() && s.len() <= 80 && s != "[REDACTED]" => {
            out.push((prefix.to_string(), s.clone()))
        }
        Value::Number(n) => out.push((prefix.to_string(), n.to_string())),
        Value::Bool(b) => out.push((prefix.to_string(), b.to_string())),
        _ => {}
    }
}

fn common_field(samples: &[Value], events: u64) -> Option<CommonField> {
    let mut counts: HashMap<(String, String), u32> = HashMap::new();
    for f in samples {
        let mut all = Vec::new();
        leaves(f, "", &mut all);
        all.sort();
        all.dedup();
        for (k, v) in all {
            if NOT_COMMON.contains(&k.as_str()) || NOT_COMMON_UNDER.iter().any(|p| k.starts_with(p))
            {
                continue;
            }
            *counts.entry((k, v)).or_default() += 1;
        }
    }
    let of = samples.len() as u32;
    let ((key, value), count) = counts
        .into_iter()
        .filter(|(_, n)| *n >= 2 && *n as f64 >= of as f64 * 0.5)
        .max_by(|a, b| a.1.cmp(&b.1).then(b.0 .0.len().cmp(&a.0 .0.len())))?;
    // With every event sampled, say "31 of 41"; else out of the lines read.
    let of = if events <= SAMPLES as u64 {
        events as u32
    } else {
        of
    };
    Some(CommonField {
        key,
        value,
        count: count.min(of),
        of,
    })
}

/// `provider: paystack · reason: upstream_unavailable`.
fn inline(v: &Value) -> String {
    match v {
        Value::Object(m) => m
            .iter()
            .map(|(k, x)| format!("{k}: {}", inline(x)))
            .collect::<Vec<_>>()
            .join(" · "),
        Value::Array(a) => a.iter().map(inline).collect::<Vec<_>>().join(", "),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn evidence(kind: ErrorKind, f: &Value) -> (Option<String>, Vec<(String, String)>) {
    let err = get(f, &["error", "err", "exception"]);
    if kind == ErrorKind::Stack {
        if let Some(stack) = stack_of(f, err) {
            let mut lines = stack.lines();
            let head = lines.next().unwrap_or_default().trim().to_string();
            let top: Vec<String> = lines
                .filter(|l| l.trim().starts_with("at "))
                .take(3)
                .map(|l| format!("  {}", l.trim()))
                .collect();
            return (
                Some(
                    std::iter::once(head)
                        .chain(top)
                        .collect::<Vec<_>>()
                        .join("\n"),
                ),
                vec![],
            );
        }
    }
    let mut rows = Vec::new();
    let flow = get(f, &["flow", "job", "job_name"]).and_then(text);
    match kind {
        ErrorKind::Status => {
            for k in ["status_code", "request.route"] {
                if let Some(v) = field_at(f, k).and_then(text) {
                    rows.push((k.to_string(), v));
                }
            }
            if let Some(fl) = flow {
                rows.push(("flow".into(), fl));
            }
            rows.push(("error".into(), "— not on the line".into()));
        }
        _ => {
            if let Some(Value::Object(e)) = err {
                for k in ["code", "details", "cause"] {
                    if let Some(v) = e.get(k).filter(|v| !v.is_null()) {
                        let shown = match (k, v) {
                            ("cause", Value::Object(c)) => {
                                let name = c.get("name").and_then(text).unwrap_or_default();
                                let msg = c.get("message").and_then(text).unwrap_or_default();
                                error_title(&name, &msg, c.get("code").and_then(Value::as_str))
                            }
                            _ => inline(v),
                        };
                        rows.push((format!("error.{k}"), shown));
                    }
                }
            }
            if let Some(fl) = flow {
                rows.push(("flow".into(), fl));
            }
        }
    }
    (None, rows)
}

impl Metrics {
    fn groups(&self, source: &str) -> anyhow::Result<Vec<Group>> {
        let db = self.db.lock().unwrap();
        let mut st = db.prepare_cached(
            "SELECT fp, kind, title, sub, first_seen, last_seen FROM error_groups WHERE source = ?1",
        )?;
        let rows = st
            .query_map([source], |r| {
                Ok(Group {
                    fp: r.get(0)?,
                    kind: ErrorKind::parse(&r.get::<_, String>(1)?),
                    title: r.get(2)?,
                    sub: r.get(3)?,
                    first: r.get(4)?,
                    last: r.get(5)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// (fp, minute, route, status, n) of `source` in `[from, to)`.
    fn error_minutes(
        &self,
        source: &str,
        fp: Option<&str>,
        from: i64,
        to: i64,
    ) -> anyhow::Result<Vec<ErrMinute>> {
        let db = self.db.lock().unwrap();
        let mut st = db.prepare_cached(
            "SELECT fp, minute, route, status, n FROM error_minutes
             WHERE source = ?1 AND minute >= ?2 AND minute < ?3 AND (?4 IS NULL OR fp = ?4)",
        )?;
        let rows = st
            .query_map(params![source, from, to, fp], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get::<_, i64>(3)? as u16,
                    r.get::<_, i64>(4)? as u64,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    fn mutes(&self, source: &str) -> anyhow::Result<HashMap<String, MuteRow>> {
        let db = self.db.lock().unwrap();
        let mut st = db.prepare_cached(
            "SELECT fp, muted_at, muted_by, note, rate, version FROM error_mutes WHERE source = ?1",
        )?;
        let rows = st
            .query_map([source], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    MuteRow {
                        at: r.get(1)?,
                        by: r.get(2)?,
                        note: r.get(3)?,
                        rate: r.get(4)?,
                        version: r.get(5)?,
                    },
                ))
            })?
            .collect::<Result<HashMap<_, _>, _>>()?;
        Ok(rows)
    }

    fn samples(&self, source: &str, fp: &str) -> anyhow::Result<Vec<StoredSample>> {
        let db = self.db.lock().unwrap();
        let mut st = db.prepare_cached(
            "SELECT ts, line_id, flow_id, fields FROM error_samples
             WHERE source = ?1 AND fp = ?2 ORDER BY ts DESC LIMIT ?3",
        )?;
        let rows = st
            .query_map(params![source, fp, SAMPLES as i64], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)? as u64,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows
            .into_iter()
            .map(|(ts, id, flow, f)| {
                (
                    ts,
                    id,
                    flow,
                    serde_json::from_str(&f).unwrap_or(Value::Null),
                )
            })
            .collect())
    }

    fn latest_version(&self, source: &str, fp: &str) -> anyhow::Result<Option<(i64, String)>> {
        let db = self.db.lock().unwrap();
        let row: Option<(i64, String)> = db
            .query_row(
                "SELECT ts, fields FROM error_samples WHERE source = ?1 AND fp = ?2 ORDER BY ts DESC LIMIT 1",
                params![source, fp],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        Ok(row.and_then(|(ts, f)| {
            let v: Value = serde_json::from_str(&f).ok()?;
            Some((ts, get(&v, VERSION_KEYS).and_then(text)?))
        }))
    }

    /// Mute a group: hidden from Open until its rate doubles (against the
    /// 24h before now) or it shows up on a new version.
    pub fn mute_group(
        &self,
        source: &str,
        fp: &str,
        by: &str,
        note: Option<&str>,
        now: i64,
    ) -> anyhow::Result<bool> {
        self.flush(now)?;
        if !self.groups(source)?.iter().any(|g| g.fp == fp) {
            return Ok(false);
        }
        let day =
            self.error_minutes(source, Some(fp), now - 24 * 60 * MINUTE_MS, now + MINUTE_MS)?;
        let rate = day.iter().map(|r| r.4).sum::<u64>() as f64 / (24.0 * 60.0);
        let version = self.latest_version(source, fp)?.map(|v| v.1);
        let db = self.db.lock().unwrap();
        db.execute(
            "INSERT OR REPLACE INTO error_mutes (source, fp, muted_at, muted_by, note, rate, version)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![source, fp, now, by, note.filter(|n| !n.trim().is_empty()), rate, version],
        )?;
        Ok(true)
    }

    pub fn unmute_group(&self, source: &str, fp: &str) -> anyhow::Result<bool> {
        let db = self.db.lock().unwrap();
        Ok(db.execute(
            "DELETE FROM error_mutes WHERE source = ?1 AND fp = ?2",
            params![source, fp],
        )? > 0)
    }

    /// Bring back muted groups whose last hour runs at twice their rate when
    /// muted (and at least 3 events), or that showed up on a new version.
    fn reopen(&self, source: &str, now: i64) -> anyhow::Result<HashMap<String, MuteRow>> {
        let mut mutes = self.mutes(source)?;
        let hour = self.error_minutes(source, None, now - 60 * MINUTE_MS, now + MINUTE_MS)?;
        let mut back = Vec::new();
        for (fp, m) in &mutes {
            // Only whole minutes after the mute, at most the last hour.
            let since = (m.at.div_euclid(MINUTE_MS) + 1) * MINUTE_MS;
            let start = since.max(now - 60 * MINUTE_MS);
            let n: u64 = hour
                .iter()
                .filter(|r| &r.0 == fp && r.1 >= start)
                .map(|r| r.4)
                .sum();
            let span = ((now - start) as f64 / MINUTE_MS as f64).max(1.0);
            let doubled = n >= 3 && n as f64 / span > 2.0 * m.rate;
            let new_version = match (&m.version, self.latest_version(source, fp)?) {
                (Some(was), Some((ts, now_v))) => ts > m.at && &now_v != was,
                _ => false,
            };
            if doubled || new_version {
                back.push(fp.clone());
            }
        }
        for fp in back {
            self.unmute_group(source, &fp)?;
            mutes.remove(&fp);
        }
        Ok(mutes)
    }

    fn rows(
        &self,
        source: &str,
        w: Window,
        mutes: &HashMap<String, MuteRow>,
    ) -> anyhow::Result<Vec<ErrorGroupRow>> {
        let step = (w.span() / ROW_BARS).max(1);
        let minutes = self.error_minutes(source, None, w.from, w.to)?;
        struct Agg {
            events: u64,
            bars: Vec<u64>,
            routes: BTreeMap<String, u64>,
            statuses: BTreeMap<u16, u64>,
        }
        let mut per: HashMap<String, Agg> = HashMap::new();
        for (fp, m, r, st, n) in minutes {
            let a = per.entry(fp).or_insert_with(|| Agg {
                events: 0,
                bars: vec![0; ROW_BARS as usize],
                routes: BTreeMap::new(),
                statuses: BTreeMap::new(),
            });
            a.events += n;
            if let Some(b) = a.bars.get_mut(((m - w.from) / step) as usize) {
                *b += n;
            }
            *a.routes.entry(r).or_default() += n;
            if st > 0 {
                *a.statuses.entry(st).or_default() += n;
            }
        }
        let mut out: Vec<ErrorGroupRow> = self
            .groups(source)?
            .into_iter()
            .filter_map(|g| {
                let a = per.remove(&g.fp)?;
                let mute = mutes.get(&g.fp).map(|m| GroupMute {
                    at: m.at,
                    by: m.by.clone(),
                    note: m.note.clone(),
                    reopen_per_bar: 2.0 * m.rate * step as f64 / MINUTE_MS as f64,
                });
                Some(ErrorGroupRow {
                    fp: g.fp,
                    kind: g.kind,
                    title: g.title,
                    sub: g.sub,
                    events: a.events,
                    histogram: a.bars,
                    first_seen: g.first,
                    last_seen: g.last,
                    routes: a.routes.keys().filter(|r| !r.is_empty()).count() as u32,
                    status: a.statuses.iter().max_by_key(|s| s.1).map(|s| *s.0),
                    mute,
                })
            })
            .collect();
        out.sort_by(|a, b| b.events.cmp(&a.events).then(b.last_seen.cmp(&a.last_seen)));
        Ok(out)
    }

    pub fn source_errors(&self, source: &str, w: Window, now: i64) -> anyhow::Result<SourceErrors> {
        self.flush(now)?;
        let mutes = self.reopen(source, now)?;
        let rows = self.rows(source, w, &mutes)?;
        let (muted, open): (Vec<_>, Vec<_>) = rows.into_iter().partition(|r| r.mute.is_some());
        let request_lines = {
            let db = self.db.lock().unwrap();
            db.query_row(
                "SELECT coalesce(sum(reqs), 0) FROM metric_minutes WHERE source = ?1 AND route = '' AND minute >= ?2 AND minute < ?3",
                params![source, w.from, w.to],
                |r| r.get::<_, i64>(0),
            )? as u64
        };
        let last_error = if open.is_empty() {
            self.groups(source)?
                .into_iter()
                .filter(|g| !mutes.contains_key(&g.fp) && g.last < w.from)
                .max_by_key(|g| g.last)
                .map(|g| LastError {
                    title: g.title,
                    at: g.last,
                })
        } else {
            None
        };
        let day = Window::last(24 * 60 * MINUTE_MS, now);
        let groups_24h = if w.span() == day.span() && w.to == day.to {
            open.len() as u32
        } else {
            let mut fps: Vec<String> = self
                .error_minutes(source, None, day.from, day.to)?
                .into_iter()
                .map(|r| r.0)
                .filter(|fp| !mutes.contains_key(fp))
                .collect();
            fps.sort();
            fps.dedup();
            fps.len() as u32
        };
        Ok(SourceErrors {
            from: w.from,
            to: w.to,
            open_events: open.iter().map(|r| r.events).sum(),
            muted_events: muted.iter().map(|r| r.events).sum(),
            open,
            muted,
            request_lines,
            last_error,
            groups_24h,
        })
    }

    pub fn error_group(
        &self,
        source: &str,
        fp: &str,
        w: Window,
        now: i64,
    ) -> anyhow::Result<Option<ErrorGroupDetail>> {
        self.flush(now)?;
        let mutes = self.reopen(source, now)?;
        let Some(group) = self
            .rows(source, w, &mutes)?
            .into_iter()
            .find(|r| r.fp == fp)
        else {
            return Ok(None);
        };
        let step = (w.span() / PANEL_BARS).max(1);
        let mut histogram = vec![0u64; PANEL_BARS as usize];
        let mut routes: BTreeMap<String, (u64, BTreeMap<u16, u64>)> = BTreeMap::new();
        for (_, m, r, st, n) in self.error_minutes(source, Some(fp), w.from, w.to)? {
            if let Some(b) = histogram.get_mut(((m - w.from) / step) as usize) {
                *b += n;
            }
            let e = routes.entry(r).or_default();
            e.0 += n;
            if st > 0 {
                *e.1.entry(st).or_default() += n;
            }
        }
        let mut affected: Vec<AffectedRoute> = routes
            .into_iter()
            .filter(|(r, _)| !r.is_empty())
            .map(|(route, (events, st))| AffectedRoute {
                route,
                events,
                status: st.iter().max_by_key(|s| s.1).map(|s| *s.0),
            })
            .collect();
        affected.sort_by(|a, b| b.events.cmp(&a.events).then(a.route.cmp(&b.route)));
        let samples = self.samples(source, fp)?;
        let fields: Vec<Value> = samples.iter().map(|s| s.3.clone()).collect();
        let common = common_field(&fields, group.events);
        let (frames, rows) = samples
            .first()
            .map(|s| evidence(group.kind, &s.3))
            .unwrap_or_default();
        let latest = samples.first().map(|(ts, id, flow, f)| LatestError {
            at: *ts,
            flow_id: flow.clone(),
            line_id: *id,
            duration_ms: get(f, &["duration_ms"]).and_then(number),
            version: get(f, VERSION_KEYS).and_then(text),
            message: get(f, &["error"])
                .and_then(|e| e.get("message").and_then(text).or_else(|| text(e))),
        });
        let reopen_per_bar = mutes
            .get(fp)
            .map(|m| 2.0 * m.rate * step as f64 / MINUTE_MS as f64);
        Ok(Some(ErrorGroupDetail {
            group,
            histogram,
            frames,
            fields: rows,
            affected,
            common,
            latest,
            reopen_per_bar,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_lose_their_ids_and_numbers() {
        assert_eq!(
            normalize("connect ETIMEDOUT 10.0.2.14:6379"),
            "connect ETIMEDOUT #.#.#.#:#"
        );
        assert_eq!(
            normalize("order req_8f2a7d91 not found"),
            "order <id> not found"
        );
        assert_eq!(normalize("timed out after 3000ms"), "timed out after #ms");
        assert_eq!(
            normalize("Cannot read properties of undefined (reading 'id')"),
            "Cannot read properties of undefined (reading 'id')"
        );
    }

    #[test]
    fn stack_locations_are_shortened() {
        assert_eq!(
            short_loc("/app/src/reports/build.ts:118:31"),
            "src/reports/build.ts:118"
        );
        assert_eq!(short_loc("file:///srv/api/src/a.ts:3:1"), "src/a.ts:3");
        assert_eq!(
            origin("/app/node_modules/ioredis/built/redis.js:10:2"),
            "ioredis"
        );
        assert_eq!(
            origin("/app/node_modules/@prisma/client/x.js:1:1"),
            "@prisma/client"
        );
        assert_eq!(origin("node:net:1495:16"), "node:net");
    }
}
