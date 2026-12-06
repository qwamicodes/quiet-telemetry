//! `GET /api/sources/:name/field-stats?window=1h`: the Fields tab (v0.2
//! board 04.1). Every field the source's lines carried in the window: its
//! type, how many lines carry it, how many values it takes, an example, and
//! what quiet uses it for.
//!
//! Read from the newest [`MAX_LINES`] stored lines in the window; the line
//! count comes from the metrics totals, so it covers the whole window.

use crate::api::AppState;
use crate::metrics_api::{window, WindowParams};
use crate::search::{Order, SearchQuery, MAX_PAGE};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use ts_rs::TS;

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/sources/:name/field-stats", get(field_stats))
}

/// Lines read per request (five store pages).
pub const MAX_LINES: usize = 5 * MAX_PAGE;
/// Rows shown before "Show N more fields" is the page's call; this caps the list.
const MAX_FIELDS: usize = 300;
/// A number field with more values than this is shown as min · p50 · max.
const FEW_NUMBERS: usize = 30;
/// A text field with this many values or fewer lists them.
const FEW_TEXTS: usize = 6;

/// What quiet does with a field (the "Used for" column).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum UseKind {
    /// Feeds a chart or a grouping.
    Metric,
    /// Links lines into a flow.
    Join,
    /// Only searchable.
    Search,
    /// One key, several types.
    Conflict,
}

#[derive(Debug, Clone, Serialize, TS)]
pub struct FieldUse {
    pub kind: UseKind,
    /// "metric · latency", "join key", "search only", "mixed types".
    pub label: String,
}

#[derive(Debug, Clone, Serialize, TS)]
pub struct FieldStat {
    /// Dot path (`request.route`).
    pub key: String,
    /// `string`, `int`, `number`, `bool`, `array`; mixed reads `num / str`.
    pub kind: String,
    pub mixed: bool,
    /// Written by the logger or a quiet-logging phase (`request_id`,
    /// `error.name`), not a business breadcrumb (`order.total`).
    pub contract: bool,
    /// An `error.*` field (its coverage bar is drawn in err).
    pub error: bool,
    /// Share of the lines read that carry it, 0–1.
    pub coverage: f64,
    /// Values it takes. `None` for a number with too many to count usefully;
    /// a field unique on every line read counts the lines carrying it in the window.
    #[ts(type = "number | null")]
    pub distinct: Option<u64>,
    /// `200 · 201 · 404`, `min 4 · p50 41 · max 3,412`, or the newest value.
    pub example: String,
    pub used_for: FieldUse,
}

#[derive(Debug, Clone, Serialize, TS)]
pub struct SourceFieldStats {
    pub from: i64,
    pub to: i64,
    /// Lines in the whole window (from the metrics totals).
    #[ts(type = "number")]
    pub lines: u64,
    /// Lines read for the stats (newest first).
    #[ts(type = "number")]
    pub read: u64,
    /// Most common first.
    pub fields: Vec<FieldStat>,
}

/// Top-level scalar keys the logger and quiet-logging phases write.
const CONTRACT_KEYS: &[&str] = &[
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
    "region",
    "pid",
    "flow",
    "request_id",
    "trace_id",
    "span_id",
    "correlation_id",
    "job_id",
    "parent_job_id",
    "method",
    "path",
    "url",
    "route",
    "status",
    "status_code",
    "duration_ms",
    "sample_reason",
    "sample_rate",
    "attempt",
    "final",
    "queue",
    "queue_wait_ms",
    "scheduled_at",
    "schedule",
    "ip",
    "user_agent",
];
/// Objects the logger or a phase owns (see `lint.rs` `NOT_BREADCRUMBS`).
const CONTRACT_OBJECTS: &[&str] = &[
    "request", "response", "error", "err", "retry", "headers", "http", "service", "trace", "span",
    "host", "log", "process", "queue",
];

fn contract(key: &str) -> bool {
    if CONTRACT_KEYS.contains(&key) {
        return true;
    }
    let head = key.split('.').next().unwrap_or(key);
    key.contains('.') && CONTRACT_OBJECTS.contains(&head)
}

fn used_for(key: &str, mixed: bool) -> FieldUse {
    let (kind, label) = if mixed {
        (UseKind::Conflict, "mixed types")
    } else {
        match key {
            "request_id" | "trace_id" | "job_id" | "correlation_id" | "parent_job_id" => {
                (UseKind::Join, "join key")
            }
            "request.route" | "route" | "method" | "request.method" | "http.method" => {
                (UseKind::Metric, "metric · group")
            }
            "status_code" | "status" | "statusCode" | "http.status_code" => {
                (UseKind::Metric, "metric · errors")
            }
            "duration_ms" => (UseKind::Metric, "metric · latency"),
            "queue_wait_ms" => (UseKind::Metric, "metric · queue wait"),
            "version" | "commit_sha" | "service.version" | "git_sha" => {
                (UseKind::Metric, "deploy marker")
            }
            "sample_reason" | "sample_rate" => (UseKind::Metric, "metric · weight"),
            "flow" | "error.name" | "error.message" | "error.type" | "error.stack" => {
                (UseKind::Metric, "error groups")
            }
            "attempt" | "final" | "queue" | "queue.name" => (UseKind::Metric, "jobs"),
            k if k.starts_with("retry.") => (UseKind::Metric, "jobs"),
            _ => (UseKind::Search, "search only"),
        }
    };
    FieldUse {
        kind,
        label: label.into(),
    }
}

/// One value's type, as the column names it.
fn kind_of(v: &Value) -> Option<&'static str> {
    Some(match v {
        Value::Null => return None,
        Value::Bool(_) => "bool",
        Value::Number(n) if n.is_i64() || n.is_u64() => "int",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    })
}

fn short(kind: &str) -> &str {
    match kind {
        "string" => "str",
        "int" | "number" => "num",
        other => other,
    }
}

/// Leaves three levels deep, like the field card; arrays stay whole.
fn leaves<'a>(v: &'a Value, prefix: &str, depth: usize, out: &mut Vec<(String, &'a Value)>) {
    let Some(obj) = v.as_object() else { return };
    for (k, x) in obj {
        let key = if prefix.is_empty() {
            k.clone()
        } else {
            format!("{prefix}.{k}")
        };
        match x {
            Value::Object(_) if depth < 2 => leaves(x, &key, depth + 1, out),
            Value::Object(_) => {}
            _ => out.push((key, x)),
        }
    }
}

fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// `3,412`, `41`, `0.25`.
fn fmt_num(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e15 {
        let s = format!("{}", n.abs() as u64);
        let mut out = String::new();
        for (i, c) in s.chars().enumerate() {
            if i > 0 && (s.len() - i) % 3 == 0 {
                out.push(',');
            }
            out.push(c);
        }
        if n < 0.0 {
            format!("-{out}")
        } else {
            out
        }
    } else {
        format!("{n:.2}")
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_string()
    }
}

fn cut(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(n - 1).collect::<String>())
    }
}

#[derive(Default)]
struct Acc {
    n: u64,
    first: usize,
    kinds: HashMap<&'static str, u64>,
    /// Value text → (count, first seen at line index, the line's route).
    values: HashMap<String, (u64, usize)>,
    numbers: Vec<f64>,
    /// Per kind: the newest value and the routes it came from.
    newest: HashMap<&'static str, String>,
    routes: HashMap<&'static str, HashMap<String, u64>>,
}

fn route_of(f: &Value) -> Option<String> {
    let route = crate::search::field_at(f, "request.route")
        .or_else(|| crate::search::field_at(f, "route"))
        .or_else(|| crate::search::field_at(f, "path"))
        .and_then(Value::as_str)?;
    let method = crate::search::field_at(f, "method")
        .and_then(Value::as_str)
        .map(|m| m.to_ascii_uppercase());
    Some(match method {
        Some(m) => format!("{m} {route}"),
        None => route.to_string(),
    })
}

/// The stats for lines read newest first; `window_lines` counts the whole window.
pub fn stats(lines: &[crate::hub::Line], window_lines: u64) -> Vec<FieldStat> {
    let mut by: HashMap<String, Acc> = HashMap::new();
    let mut json = 0u64;
    for (i, l) in lines.iter().enumerate() {
        let Some(f) = l.fields.as_ref().filter(|f| f.is_object()) else {
            continue;
        };
        json += 1;
        let route = route_of(f);
        let mut all = Vec::new();
        leaves(f, "", 0, &mut all);
        for (key, v) in all {
            let Some(kind) = kind_of(v) else { continue };
            let a = by.entry(key).or_insert_with(|| Acc {
                first: i,
                ..Default::default()
            });
            a.n += 1;
            *a.kinds.entry(kind).or_default() += 1;
            let t = text(v);
            a.newest.entry(kind).or_insert_with(|| t.clone());
            if let Some(r) = &route {
                *a.routes
                    .entry(kind)
                    .or_default()
                    .entry(r.clone())
                    .or_default() += 1;
            }
            if let Some(x) = v.as_f64() {
                a.numbers.push(x);
            }
            a.values.entry(t).or_insert((0, i)).0 += 1;
        }
    }
    let jn = json.max(1) as f64;
    let mut out: Vec<(usize, FieldStat)> = by
        .into_iter()
        .map(|(key, mut a)| {
            let mut kinds: Vec<(&str, u64)> = a.kinds.iter().map(|(k, n)| (*k, *n)).collect();
            kinds.sort_by(|x, y| y.1.cmp(&x.1).then(x.0.cmp(y.0)));
            // An int that is sometimes a float is still one number.
            let numeric = kinds.iter().all(|(k, _)| *k == "int" || *k == "number");
            let mixed = !numeric && kinds.len() > 1;
            let kind = if mixed {
                let mut names: Vec<&str> = kinds.iter().map(|(k, _)| short(k)).collect();
                names.dedup();
                names.join(" / ")
            } else if numeric && kinds.len() > 1 {
                "number".into()
            } else {
                kinds[0].0.to_string()
            };
            let distinct = a.values.len();
            let unique = distinct as u64 == a.n && a.n > 1;
            let coverage = a.n as f64 / jn;
            let mut top: Vec<(&String, &(u64, usize))> = a.values.iter().collect();
            top.sort_by(|x, y| y.1 .0.cmp(&x.1 .0).then(x.1 .1.cmp(&y.1 .1)));
            let (distinct, example) = if mixed {
                let (major, minor) = (kinds[0].0, kinds[1].0);
                let share = kinds[1].1 as f64 / a.n as f64;
                let minor_value = a.newest.get(minor).cloned().unwrap_or_default();
                let quoted = if minor == "string" {
                    format!("\"{}\"", cut(&minor_value, 24))
                } else {
                    cut(&minor_value, 24)
                };
                let from = a.routes.get(minor).and_then(|r| {
                    r.iter()
                        .max_by(|x, y| x.1.cmp(y.1).then(y.0.cmp(x.0)))
                        .map(|r| format!(" from {}", r.0))
                });
                (
                    None,
                    format!(
                        "{} · {quoted} on {}%{}",
                        cut(a.newest.get(major).map_or("", String::as_str), 24),
                        ((share * 100.0).round() as u64).max(1),
                        from.unwrap_or_default()
                    ),
                )
            } else if numeric && distinct > FEW_NUMBERS {
                a.numbers.sort_by(f64::total_cmp);
                let q = |p: f64| a.numbers[((a.numbers.len() - 1) as f64 * p).round() as usize];
                (
                    None,
                    format!(
                        "min {} · p50 {} · max {}",
                        fmt_num(q(0.0)),
                        fmt_num(q(0.5)),
                        fmt_num(q(1.0))
                    ),
                )
            } else if (numeric && distinct <= FEW_NUMBERS) || (!numeric && distinct <= FEW_TEXTS) {
                let mut shown: Vec<&String> = top.iter().take(4).map(|t| t.0).collect();
                if numeric {
                    shown.sort_by(|x, y| {
                        x.parse::<f64>()
                            .unwrap_or(0.0)
                            .total_cmp(&y.parse::<f64>().unwrap_or(0.0))
                    });
                }
                (
                    Some(distinct as u64),
                    shown
                        .iter()
                        .map(|s| cut(s, 32))
                        .collect::<Vec<_>>()
                        .join(" · "),
                )
            } else {
                // Many values: the newest one.
                let newest = top.iter().min_by_key(|t| t.1 .1).map(|t| t.0.clone());
                let d = if unique {
                    // Unique on every line read: one per line in the window.
                    (coverage * window_lines.max(a.n) as f64).round() as u64
                } else {
                    distinct as u64
                };
                (Some(d), cut(&newest.unwrap_or_default(), 48))
            };
            (
                a.first,
                FieldStat {
                    contract: contract(&key),
                    error: key.starts_with("error.") || key.starts_with("err."),
                    used_for: used_for(&key, mixed),
                    key,
                    kind,
                    mixed,
                    coverage,
                    distinct,
                    example,
                },
            )
        })
        .collect();
    // Fields quiet uses first (join keys, metrics, deploys, error groups),
    // then search-only ones; each most common first, contract before custom,
    // then by name.
    let used = |f: &FieldStat| matches!(f.used_for.kind, UseKind::Metric | UseKind::Join);
    out.sort_by(|(_, a), (_, b)| {
        used(b)
            .cmp(&used(a))
            .then(b.coverage.total_cmp(&a.coverage))
            .then(b.contract.cmp(&a.contract))
            .then(a.key.cmp(&b.key))
    });
    out.truncate(MAX_FIELDS);
    out.into_iter().map(|(_, f)| f).collect()
}

async fn field_stats(
    State(s): State<AppState>,
    Path(name): Path<String>,
    Query(p): Query<WindowParams>,
) -> Response {
    let w = match window(&p) {
        Ok(w) => w,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response()
        }
    };
    let store = s.pipeline.store();
    let _ = store.flush().await;
    let mut lines = Vec::new();
    let mut cursor = None;
    while lines.len() < MAX_LINES {
        let page = match store
            .search(&SearchQuery {
                sources: vec![name.clone()],
                since: Some(w.from),
                until: Some(w.to),
                order: Order::Newest,
                limit: MAX_PAGE,
                cursor,
                ..Default::default()
            })
            .await
        {
            Ok(p) => p,
            Err(e) => {
                tracing::error!(error = %e, "field stats read failed");
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(json!({ "error": "fields unavailable" })),
                )
                    .into_response();
            }
        };
        let done = page.next_cursor.is_none() || page.lines.is_empty();
        lines.extend(page.lines);
        if done {
            break;
        }
        cursor = page.next_cursor;
    }
    let m = s.pipeline.metrics().clone();
    let source = name.clone();
    let counted = tokio::task::spawn_blocking(move || m.lines_in(&source, w))
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or(0);
    let read = lines.len() as u64;
    let fields = tokio::task::spawn_blocking(move || stats(&lines, counted.max(read)))
        .await
        .unwrap_or_default();
    Json(SourceFieldStats {
        from: w.from,
        to: w.to,
        lines: counted.max(read),
        read,
        fields,
    })
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::normalize::normalize;
    use std::sync::Arc;

    fn line(json: &str) -> crate::hub::Line {
        Arc::new(normalize(json, "api", None, 1))
    }

    fn get<'a>(f: &'a [FieldStat], key: &str) -> &'a FieldStat {
        f.iter()
            .find(|x| x.key == key)
            .unwrap_or_else(|| panic!("no {key}"))
    }

    #[test]
    fn fields_get_a_type_coverage_values_and_a_use() {
        let mut lines = Vec::new();
        for i in 0..40u64 {
            let status = [200, 200, 201, 404, 502][i as usize % 5];
            let total = if i % 10 == 0 {
                "\"129.50\"".to_string()
            } else {
                "129.5".to_string()
            };
            let plan = if i < 25 {
                format!(
                    r#","user":{{"plan":"{}"}}"#,
                    ["free", "pro", "team"][i as usize % 3]
                )
            } else {
                String::new()
            };
            lines.push(line(&format!(
                r#"{{"request_id":"req_{i}","method":"POST","request":{{"route":"/orders"}},"status_code":{status},"duration_ms":{},"order":{{"total":{total}}}{plan}}}"#,
                i * 10 + 4
            )));
        }
        let f = stats(&lines, 41_580);
        let id = get(&f, "request_id");
        assert_eq!(
            (id.kind.as_str(), id.coverage, id.contract),
            ("string", 1.0, true)
        );
        // Unique on every line read: one per line in the window.
        assert_eq!(id.distinct, Some(41_580));
        assert_eq!(id.example, "req_0");
        assert_eq!(id.used_for.label, "join key");
        assert_eq!(id.used_for.kind, UseKind::Join);

        let st = get(&f, "status_code");
        assert_eq!((st.kind.as_str(), st.distinct), ("int", Some(4)));
        assert_eq!(st.example, "200 · 201 · 404 · 502");
        assert_eq!(st.used_for.label, "metric · errors");

        let d = get(&f, "duration_ms");
        assert_eq!(d.distinct, None);
        assert_eq!(d.example, "min 4 · p50 204 · max 394");
        assert_eq!(d.used_for.label, "metric · latency");

        let r = get(&f, "request.route");
        assert_eq!(
            (r.example.as_str(), r.used_for.label.as_str()),
            ("/orders", "metric · group")
        );

        let plan = get(&f, "user.plan");
        assert!(!plan.contract);
        assert_eq!(plan.coverage, 25.0 / 40.0);
        assert_eq!(
            (plan.distinct, plan.used_for.kind),
            (Some(3), UseKind::Search)
        );

        let total = get(&f, "order.total");
        assert!(total.mixed);
        assert_eq!(total.kind, "num / str");
        assert_eq!(total.example, "129.5 · \"129.50\" on 10% from POST /orders");
        assert_eq!(total.used_for.kind, UseKind::Conflict);

        // Used fields first, most common first; then search-only ones.
        assert_eq!(f[0].key, "duration_ms");
        assert!(
            f.iter().position(|x| x.key == "user.plan")
                > f.iter().position(|x| x.key == "status_code")
        );
        assert!(
            f.iter().position(|x| x.key == "user.plan")
                > f.iter().position(|x| x.key == "order.total")
        );
    }

    #[test]
    fn numbers_read_with_thousands() {
        assert_eq!(fmt_num(3412.0), "3,412");
        assert_eq!(fmt_num(41.0), "41");
        assert_eq!(fmt_num(0.25), "0.25");
        assert_eq!(fmt_num(1_234_567.0), "1,234,567");
    }
}
