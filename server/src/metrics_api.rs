//! `GET /api/sources/:name/metrics` and `/routes`: the Overview's cards and
//! routes table (board 01), read from the per-minute totals (`metrics.rs`).

use crate::api::AppState;
use crate::metrics::Window;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/sources/:name/metrics", get(metrics))
        .route("/api/sources/:name/routes", get(routes_table))
}

/// `window=1h|6h|24h|7d` (default 1h), or an exact `from`/`to` (unix ms) after a zoom.
#[derive(Debug, Deserialize)]
pub struct WindowParams {
    pub window: Option<String>,
    pub from: Option<i64>,
    pub to: Option<i64>,
}

const HOUR: i64 = 3_600_000;

fn window(p: &WindowParams) -> Result<Window, &'static str> {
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

        let (st, _) = call(&app, "/api/sources/api/metrics?window=2h").await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        let (st, _) = call(&app, "/api/sources/api/metrics?from=10&to=5").await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
    }
}
