//! `GET /api/sources/:name/metrics` and `/routes`: the Overview's cards and
//! routes table (board 01), read from the per-minute totals (`metrics.rs`);
//! `/jobs` (page 02) and `/errors` with group muting (page 03).

use crate::api::AppState;
use crate::auth::Viewer;
use crate::metrics::{Window, IMPACT_SPAN_MS, MINUTE_MS};
use crate::search::{field_at, Order, SearchQuery};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Extension, Json, Router};
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/sources/:name/metrics", get(metrics))
        .route("/api/sources/:name/routes", get(routes_table))
        .route("/api/sources/:name/deploy-impact", get(deploy_impact))
        .route("/api/sources/:name/jobs", get(jobs))
        .route("/api/sources/:name/errors", get(errors))
        .route("/api/sources/:name/errors/:fp", get(error_group))
        .route(
            "/api/sources/:name/errors/:fp/mute",
            axum::routing::post(mute_group).delete(unmute_group),
        )
}

/// `window=1h|6h|24h|7d` (default 1h), or an exact `from`/`to` (unix ms) after a zoom.
#[derive(Debug, Deserialize)]
pub struct WindowParams {
    pub window: Option<String>,
    pub from: Option<i64>,
    pub to: Option<i64>,
}

const HOUR: i64 = 3_600_000;

pub fn window(p: &WindowParams) -> Result<Window, &'static str> {
    let now = chrono::Utc::now().timestamp_millis();
    if let (Some(from), Some(to)) = (p.from, p.to) {
        if to <= from || to - from > 8 * 24 * HOUR {
            return Err("from must be before to, at most 8 days apart");
        }
        return Ok(Window::between(from, to));
    }
    let span = match p.window.as_deref().unwrap_or("1h") {
        "1h" => HOUR,
        "6h" => 6 * HOUR,
        "24h" => 24 * HOUR,
        "7d" => 7 * 24 * HOUR,
        _ => return Err("window is one of 1h, 6h, 24h, 7d"),
    };
    Ok(Window::last(span, now))
}

fn bad(msg: &str) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response()
}

fn failed(e: anyhow::Error) -> Response {
    tracing::error!(error = %e, "metrics read failed");
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(json!({ "error": "metrics unavailable" })),
    )
        .into_response()
}

async fn metrics(
    State(s): State<AppState>,
    Path(name): Path<String>,
    Query(p): Query<WindowParams>,
) -> Response {
    let w = match window(&p) {
        Ok(w) => w,
        Err(msg) => return bad(msg),
    };
    let m = s.pipeline.metrics().clone();
    let retention = s.retention_ms();
    match tokio::task::spawn_blocking(move || m.source_metrics(&name, w, retention)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => failed(e),
        Err(e) => failed(e.into()),
    }
}

async fn routes_table(
    State(s): State<AppState>,
    Path(name): Path<String>,
    Query(p): Query<WindowParams>,
) -> Response {
    let w = match window(&p) {
        Ok(w) => w,
        Err(msg) => return bad(msg),
    };
    let m = s.pipeline.metrics().clone();
    match tokio::task::spawn_blocking(move || m.source_routes(&name, w)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => failed(e),
        Err(e) => failed(e.into()),
    }
}

/// The newest deploy in the window that changed 5xx or p95 (board 01.2), with
/// its first line and first 5xx found in the stored lines.
async fn deploy_impact(
    State(s): State<AppState>,
    Path(name): Path<String>,
    Query(p): Query<WindowParams>,
) -> Response {
    let w = match window(&p) {
        Ok(w) => w,
        Err(msg) => return bad(msg),
    };
    let m = s.pipeline.metrics().clone();
    let source = name.clone();
    let mut impact = match tokio::task::spawn_blocking(move || m.deploy_impact(&source, w)).await {
        Ok(Ok(Some(v))) => v,
        Ok(Ok(None)) => return Json(serde_json::Value::Null).into_response(),
        Ok(Err(e)) => return failed(e),
        Err(e) => return failed(e.into()),
    };
    let store = s.pipeline.store();
    let _ = store.flush().await;
    let first = |q: String, since: i64, until: i64| {
        let name = name.clone();
        async move {
            let mut sq = SearchQuery::default().parse_q(&q);
            sq.sources = vec![name];
            sq.since = Some(since);
            sq.until = Some(until);
            sq.order = Order::Oldest;
            sq.limit = 1;
            store
                .search(&sq)
                .await
                .ok()
                .and_then(|pg| pg.lines.first().map(|l| l.ts))
        }
    };
    let d = &impact.deploy;
    impact.first_line_at = first(
        format!("{}:\"{}\"", d.field, d.version.replace('"', "")),
        d.at,
        d.at + MINUTE_MS - 1,
    )
    .await;
    if impact.errors {
        let from = impact.first_line_at.unwrap_or(d.at);
        impact.first_error_at =
            first("status_code:>=500".into(), from, d.at + IMPACT_SPAN_MS).await;
    }
    Json(impact).into_response()
}

/// The Jobs tab: figures, jobs per minute, the jobs table, and a failure
/// spike named by the job and error most of its final failures share.
async fn jobs(
    State(s): State<AppState>,
    Path(name): Path<String>,
    Query(p): Query<WindowParams>,
) -> Response {
    let w = match window(&p) {
        Ok(w) => w,
        Err(msg) => return bad(msg),
    };
    let m = s.pipeline.metrics().clone();
    let source = name.clone();
    let mut out = match tokio::task::spawn_blocking(move || m.source_jobs(&source, w)).await {
        Ok(Ok(v)) => v,
        Ok(Err(e)) => return failed(e),
        Err(e) => return failed(e.into()),
    };
    if let Some(spike) = out.spike.as_mut() {
        // Lines just received are searchable once flushed.
        let _ = s.pipeline.store().flush().await;
        let mut q = SearchQuery::default().parse_q("final:true");
        q.sources = vec![name];
        q.since = Some(spike.from);
        q.until = Some(spike.to - 1);
        q.limit = crate::search::MAX_PAGE;
        if let Ok(page) = s.pipeline.store().search(&q).await {
            let mut jobs: HashMap<String, usize> = HashMap::new();
            let mut errors: HashMap<String, usize> = HashMap::new();
            for l in &page.lines {
                let Some(f) = l.fields.as_ref() else { continue };
                let pick = |keys: &[&str]| {
                    keys.iter()
                        .find_map(|k| field_at(f, k).and_then(|v| v.as_str()).map(str::to_string))
                };
                if let Some(j) = pick(&["flow", "job", "job_name"]) {
                    *jobs.entry(j).or_default() += 1;
                }
                if let Some(e) = pick(&["error.code", "error.name"]) {
                    *errors.entry(e).or_default() += 1;
                }
            }
            let most = |m: HashMap<String, usize>| {
                m.into_iter()
                    .max_by(|a, b| a.1.cmp(&b.1).then(b.0.cmp(&a.0)))
                    .map(|(k, _)| k)
            };
            spike.job = most(jobs);
            spike.error = most(errors);
        }
    }
    Json(out).into_response()
}

/// The Errors tab (page 03): groups in the window, open and muted.
async fn errors(
    State(s): State<AppState>,
    Path(name): Path<String>,
    Query(p): Query<WindowParams>,
) -> Response {
    let w = match window(&p) {
        Ok(w) => w,
        Err(msg) => return bad(msg),
    };
    let m = s.pipeline.metrics().clone();
    let now = chrono::Utc::now().timestamp_millis();
    match tokio::task::spawn_blocking(move || m.source_errors(&name, w, now)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => failed(e),
        Err(e) => failed(e.into()),
    }
}

/// One group's panel: histogram, evidence, affected routes, latest line.
async fn error_group(
    State(s): State<AppState>,
    Path((name, fp)): Path<(String, String)>,
    Query(p): Query<WindowParams>,
) -> Response {
    let w = match window(&p) {
        Ok(w) => w,
        Err(msg) => return bad(msg),
    };
    let m = s.pipeline.metrics().clone();
    let now = chrono::Utc::now().timestamp_millis();
    match tokio::task::spawn_blocking(move || m.error_group(&name, &fp, w, now)).await {
        Ok(Ok(Some(v))) => Json(v).into_response(),
        Ok(Ok(None)) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "no such error group in this window" })),
        )
            .into_response(),
        Ok(Err(e)) => failed(e),
        Err(e) => failed(e.into()),
    }
}

#[derive(Debug, Default, Deserialize)]
struct MuteBody {
    note: Option<String>,
}

/// Mute a group (03.2): hidden from Open until its rate doubles or it shows
/// up on a new version. Its lines still count and still show in the stream.
async fn mute_group(
    State(s): State<AppState>,
    Extension(v): Extension<Viewer>,
    Path((name, fp)): Path<(String, String)>,
    body: Option<Json<MuteBody>>,
) -> Response {
    let note = body
        .and_then(|b| b.0.note)
        .map(|n| n.chars().take(280).collect::<String>());
    let m = s.pipeline.metrics().clone();
    let now = chrono::Utc::now().timestamp_millis();
    let by = v.user.name.clone();
    match tokio::task::spawn_blocking(move || m.mute_group(&name, &fp, &by, note.as_deref(), now))
        .await
    {
        Ok(Ok(true)) => StatusCode::NO_CONTENT.into_response(),
        Ok(Ok(false)) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "no such error group" })),
        )
            .into_response(),
        Ok(Err(e)) => failed(e),
        Err(e) => failed(e.into()),
    }
}

async fn unmute_group(
    State(s): State<AppState>,
    Path((name, fp)): Path<(String, String)>,
) -> Response {
    let m = s.pipeline.metrics().clone();
    match tokio::task::spawn_blocking(move || m.unmute_group(&name, &fp)).await {
        Ok(Ok(_)) => StatusCode::NO_CONTENT.into_response(),
        Ok(Err(e)) => failed(e),
        Err(e) => failed(e.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hub::{Hub, SourceKind};
    use crate::pipeline::{Pipeline, RawLine};
    use crate::store::MemoryStore;
    use axum::body::Body;
    use axum::http::Request;
    use std::sync::{Arc, Mutex};
    use tower::ServiceExt;

    async fn call(app: &axum::Router, uri: &str) -> (StatusCode, serde_json::Value) {
        let res = app
            .clone()
            .oneshot(Request::get(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = res.status();
        let body = axum::body::to_bytes(res.into_body(), usize::MAX)
            .await
            .unwrap();
        (status, serde_json::from_slice(&body).unwrap_or_default())
    }

    #[tokio::test]
    async fn deploy_impact_finds_the_deploy_line_and_the_first_5xx() {
        let p = Pipeline::new(Arc::new(MemoryStore::new(100_000)), Hub::new());
        let now = chrono::Utc::now().timestamp_millis();
        let start = (now - 40 * MINUTE_MS).div_euclid(MINUTE_MS) * MINUTE_MS;
        let line = |ts: i64, v: &str, status: u16| {
            RawLine::new(
                format!(
                    r#"{{"time":{ts},"version":"{v}","method":"GET","route":"/a","status_code":{status},"duration_ms":30}}"#
                ),
                "api",
                ts,
            )
        };
        let mut raws = Vec::new();
        for m in 0..40 {
            let t = start + m * MINUTE_MS;
            // The new version's first line lands 7s into minute 20.
            let v = if m < 20 { "old" } else { "new" };
            let off = if m == 20 { 7_000 } else { 0 };
            for i in 0..30 {
                // From the deploy on, every fifth line fails (the first 40s after it).
                let status = if m >= 20 && i % 5 == 4 { 503 } else { 200 };
                raws.push(line(t + off + i * 1_500, v, status));
            }
        }
        p.ingest(SourceKind::Http, raws).await.unwrap();
        let state = AppState::new(
            p,
            Arc::new(Mutex::new(crate::receiver::DockerStatus::Disabled)),
        )
        .auth_off();
        let app = crate::api::router(state);
        let (st, v) = call(&app, "/api/sources/api/deploy-impact?window=1h").await;
        assert_eq!(st, StatusCode::OK);
        let at = start + 20 * MINUTE_MS;
        assert_eq!(v["deploy"]["at"], at);
        assert_eq!(v["deploy"]["previous"], "old");
        assert_eq!(v["first_line_at"], at + 7_000);
        assert_eq!(v["first_error_at"], at + 7_000 + 4 * 1_500);
        assert_eq!(v["routes"][0]["change"], "new_errors");
    }

    #[tokio::test]
    async fn jobs_name_their_spike_from_the_stored_lines() {
        let p = Pipeline::new(Arc::new(MemoryStore::new(100_000)), Hub::new());
        let now = chrono::Utc::now().timestamp_millis();
        let start = (now - 50 * MINUTE_MS).div_euclid(MINUTE_MS) * MINUTE_MS;
        let mut raws = Vec::new();
        for m in 0..50 {
            let t = start + m * MINUTE_MS;
            raws.push(RawLine::new(
                format!(r#"{{"time":{t},"flow":"send_push","queue":"q","job_id":"ok{m}","attempt":1,"duration_ms":5}}"#),
                "worker",
                t,
            ));
            if (30..34).contains(&m) {
                for k in 0..8 {
                    let ts = t + 1_000 + k;
                    raws.push(RawLine::new(
                        format!(
                            r#"{{"time":{ts},"flow":"notify_job","queue":"q","job_id":"f{m}{k}","attempt":3,"duration_ms":5,"final":true,"error":{{"code":"provider_502"}}}}"#
                        ),
                        "worker",
                        ts,
                    ));
                }
            }
        }
        p.ingest(SourceKind::Http, raws).await.unwrap();
        let state = AppState::new(
            p,
            Arc::new(Mutex::new(crate::receiver::DockerStatus::Disabled)),
        )
        .auth_off();
        let app = crate::api::router(state);
        let (st, v) = call(&app, "/api/sources/worker/jobs?window=1h").await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["summary"]["failed"], 32.0);
        assert_eq!(v["spike"]["failures"], 32.0);
        assert_eq!(v["spike"]["job"], "notify_job");
        assert_eq!(v["spike"]["error"], "provider_502");
        assert_eq!(v["jobs"][0]["name"], "notify_job");
    }

    async fn send(app: &axum::Router, method: &str, uri: &str) -> StatusCode {
        app.clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(uri)
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"note":"flaky clients"}"#))
                    .unwrap(),
            )
            .await
            .unwrap()
            .status()
    }

    #[tokio::test]
    async fn error_groups_list_open_a_panel_and_mute() {
        let p = Pipeline::new(Arc::new(MemoryStore::new(1000)), Hub::new());
        let now = chrono::Utc::now().timestamp_millis();
        let raws: Vec<RawLine> = (0..3)
            .map(|i| {
                RawLine::new(
                    format!(
                        r#"{{"time":{},"level":"error","flow":"create_payment","request_id":"req_{i}","error":{{"name":"ProviderError","code":"PROVIDER_UNAVAILABLE","message":"paystack: upstream 503"}}}}"#,
                        now - i
                    ),
                    "api",
                    now - i,
                )
            })
            .collect();
        p.ingest(SourceKind::Http, raws).await.unwrap();
        let state = AppState::new(
            p,
            Arc::new(Mutex::new(crate::receiver::DockerStatus::Disabled)),
        )
        .auth_off();
        let app = crate::api::router(state);
        let (st, v) = call(&app, "/api/sources/api/errors?window=1h").await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["open"][0]["events"], 3);
        assert_eq!(v["open"][0]["kind"], "no_stack");
        let fp = v["open"][0]["fp"].as_str().unwrap().to_string();

        let (st, d) = call(&app, &format!("/api/sources/api/errors/{fp}?window=1h")).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(
            d["fields"][0],
            serde_json::json!(["error.code", "PROVIDER_UNAVAILABLE"])
        );
        assert_eq!(d["latest"]["flow_id"], "req_0");
        let (st, _) = call(&app, "/api/sources/api/errors/fp_nope?window=1h").await;
        assert_eq!(st, StatusCode::NOT_FOUND);

        let mute = format!("/api/sources/api/errors/{fp}/mute");
        assert_eq!(send(&app, "POST", &mute).await, StatusCode::NO_CONTENT);
        let (_, v) = call(&app, "/api/sources/api/errors?window=1h").await;
        assert_eq!(v["open"].as_array().unwrap().len(), 0);
        assert_eq!(v["muted"][0]["mute"]["note"], "flaky clients");
        assert_eq!(send(&app, "DELETE", &mute).await, StatusCode::NO_CONTENT);
        let (_, v) = call(&app, "/api/sources/api/errors?window=1h").await;
        assert_eq!(v["open"].as_array().unwrap().len(), 1);
        assert_eq!(
            send(&app, "POST", "/api/sources/api/errors/fp_nope/mute").await,
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn serves_cards_and_routes_for_a_source() {
        let p = Pipeline::new(Arc::new(MemoryStore::new(1000)), Hub::new());
        let now = chrono::Utc::now().timestamp_millis();
        let line = |status: u16, ms: u64| {
            RawLine::new(
                format!(
                    r#"{{"time":{now},"method":"GET","request":{{"route":"/api/v1/orders"}},"status_code":{status},"duration_ms":{ms}}}"#
                ),
                "api",
                now,
            )
        };
        p.ingest(
            SourceKind::Http,
            [line(200, 40), line(200, 60), line(503, 900)],
        )
        .await
        .unwrap();
        let state = AppState::new(
            p,
            Arc::new(Mutex::new(crate::receiver::DockerStatus::Disabled)),
        )
        .auth_off();
        let app = crate::api::router(state);

        let (st, m) = call(&app, "/api/sources/api/metrics?window=1h").await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(m["summary"]["request_lines"], 3);
        let err5 = m["summary"]["err5"].as_f64().unwrap();
        assert!((err5 - 1.0 / 3.0).abs() < 1e-9, "{err5}");
        assert_eq!(m["steps"].as_array().unwrap().len(), 60);

        let (st, r) = call(&app, "/api/sources/api/routes?window=1h").await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(r["routes"][0]["method"], "GET");
        assert_eq!(r["routes"][0]["route"], "/api/v1/orders");
        assert_eq!(r["routes"][0]["trend"].as_array().unwrap().len(), 24);

        // One deploy and nothing changed: no impact.
        let (st, v) = call(&app, "/api/sources/api/deploy-impact?window=1h").await;
        assert_eq!(st, StatusCode::OK);
        assert!(v.is_null());

        let (st, _) = call(&app, "/api/sources/api/metrics?window=2h").await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        let (st, _) = call(&app, "/api/sources/api/metrics?from=10&to=5").await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
    }
}
