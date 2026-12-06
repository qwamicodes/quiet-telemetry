use super::*;
use crate::hub::SourceKind;
use crate::normalize::normalize;
use crate::store::MemoryStore;

const T0: i64 = 1_765_000_000_000 / HOUR_MS * HOUR_MS; // an hour boundary

fn line(source: &str, json: &str, received: i64) -> Line {
    Arc::new(normalize(json, source, None, received))
}

fn req(ts: i64, route: &str, status: u16, ms: u64) -> String {
    format!(
        r#"{{"time":{ts},"method":"get","request":{{"route":"{route}"}},"status_code":{status},"duration_ms":{ms}}}"#
    )
}

#[test]
fn sketch_reads_back_within_two_percent() {
    let mut s = Sketch::default();
    for ms in 1..=1000 {
        s.add(ms as f64, 1.0);
    }
    for (q, want) in [(0.5, 500.0), (0.95, 950.0), (0.99, 990.0)] {
        let got = s.quantile(q).unwrap();
        assert!((got - want).abs() / want < 0.03, "q{q}: {got} vs {want}");
    }
    assert_eq!(Sketch::from_bytes(&s.to_bytes()), s);
    assert_eq!(Sketch::default().quantile(0.5), None);
    // Sub-millisecond durations land in the first bucket.
    let mut tiny = Sketch::default();
    tiny.add(0.2, 1.0);
    assert_eq!(tiny.quantile(0.5), Some(1.0));
}

#[test]
fn reads_requests_routes_weights_and_versions() {
    let o = observe(&line("api", &req(T0, "/orders/:id", 503, 12), T0));
    let r = o.request.unwrap();
    assert_eq!(
        (r.route.as_str(), r.status, r.duration),
        ("GET /orders/:id", 503, Some(12.0))
    );
    assert_eq!((r.weight, r.unweighted), (1.0, false));

    // A 10% sampled line stands for 10; sampled without a rate counts as 1, flagged.
    let o = observe(&line(
        "api",
        &format!(
            r#"{{"time":{T0},"status_code":"200","route":"/a","sample_reason":"sampled","sample_rate":0.1}}"#
        ),
        T0,
    ));
    assert_eq!(o.request.as_ref().unwrap().weight, 10.0);
    let o = observe(&line(
        "api",
        &format!(r#"{{"time":{T0},"status_code":200,"route":"/a","sample_reason":"sampled"}}"#),
        T0,
    ));
    let r = o.request.unwrap();
    assert_eq!((r.weight, r.unweighted), (1.0, true));

    // No route field: counted under (no route), never guessed from the path.
    let o = observe(&line(
        "api",
        &format!(r#"{{"time":{T0},"status_code":200,"path":"/a?x=1"}}"#),
        T0,
    ));
    assert_eq!(o.request.unwrap().route, NO_ROUTE);

    // Jobs and plain text are not requests; a version is read either way.
    let o = observe(&line(
        "worker",
        &format!(r#"{{"time":{T0},"job_id":"j1","status":500,"version":"1.8.3"}}"#),
        T0,
    ));
    assert!(o.request.is_none());
    assert_eq!(o.version.as_deref(), Some("1.8.3"));
    assert!(observe(&line("api", "plain text", T0)).request.is_none());
}

#[test]
fn counts_weighted_rates_latency_and_coverage() {
    let m = Metrics::memory(T0);
    let mut lines = vec![
        line("api", &req(T0 + 1_000, "/a", 200, 40), T0),
        line("api", &req(T0 + 2_000, "/a", 200, 60), T0),
        line("api", &req(T0 + 3_000, "/a", 404, 10), T0),
        line("api", &req(T0 + 4_000, "/b", 502, 900), T0),
        line(
            "api",
            &format!(
                r#"{{"time":{},"status_code":200,"route":"/b","sample_reason":"sampled","sample_rate":0.25}}"#,
                T0 + 5_000
            ),
            T0,
        ),
        line("api", "a plain line", T0),
    ];
    m.record(&lines[..3]);
    m.flush(T0).unwrap();
    // A second batch into the same minute merges with what was flushed.
    m.record(&lines.split_off(3));
    let w = Window::between(T0, T0 + HOUR_MS);
    let s = m.source_metrics("api", w, 24 * HOUR_MS).unwrap().summary;
    assert_eq!((s.request_lines, s.lines, s.timed), (5, 6, 4));
    assert_eq!(s.requests, 8.0); // 4 × 1 + one line kept at 25%
    assert_eq!(s.err5, Some(1.0 / 8.0));
    assert_eq!(s.err4, Some(1.0 / 8.0));
    assert!((s.rpm - 8.0 / 60.0).abs() < 1e-9);
    let p50 = s.p50.unwrap();
    assert!((38.0..62.0).contains(&p50), "{p50}");
    m.flush(T0).unwrap();
    assert_eq!(
        m.source_metrics("api", w, 24 * HOUR_MS)
            .unwrap()
            .summary
            .requests,
        8.0
    );
    assert_eq!(
        m.source_metrics("other", w, 24 * HOUR_MS)
            .unwrap()
            .summary
            .lines,
        0
    );
}

#[test]
fn steps_cover_the_window_in_whole_minutes() {
    let m = Metrics::memory(T0);
    m.record(&[line("api", &req(T0 + 30 * MINUTE_MS, "/a", 500, 5), T0)]);
    let r = m
        .source_metrics("api", Window::between(T0, T0 + HOUR_MS), 24 * HOUR_MS)
        .unwrap();
    assert_eq!((r.step_ms, r.steps.len()), (MINUTE_MS, 60));
    assert_eq!(r.steps[30].err5, Some(1.0));
    assert_eq!((r.steps[30].request_lines, r.steps[30].unweighted), (1, 0));
    assert_eq!(r.steps[29].err5, None);
    let week = Window::last(7 * 24 * HOUR_MS, T0);
    assert_eq!(week.step(STEPS), 168 * MINUTE_MS);
}

#[test]
fn every_version_after_the_first_is_a_deploy() {
    let m = Metrics::memory(T0);
    let v = |ts: i64, v: &str| line("api", &format!(r#"{{"time":{ts},"version":"{v}"}}"#), T0);
    m.record(&[
        v(T0 + 1_000, "1.8.2"),
        v(T0 + 20 * MINUTE_MS, "1.8.3"),
        v(T0 + 2_000, "1.8.2"),
    ]);
    m.flush(T0).unwrap();
    // A late line can only move a first sighting earlier.
    m.record(&[
        v(T0 + 10 * MINUTE_MS, "1.8.3"),
        v(T0 + 50 * MINUTE_MS, "1.8.2"),
    ]);
    let d = m
        .source_metrics("api", Window::between(T0, T0 + HOUR_MS), 24 * HOUR_MS)
        .unwrap()
        .deploys;
    assert_eq!(
        d,
        vec![Deploy {
            at: T0 + 10 * MINUTE_MS,
            version: "1.8.3".into()
        }]
    );
}

#[test]
fn routes_busiest_first_with_no_route_last() {
    let m = Metrics::memory(T0);
    let mut ls = vec![line(
        "api",
        &format!(r#"{{"time":{},"status_code":200}}"#, T0 + 1_000),
        T0,
    )];
    for i in 0..3 {
        ls.push(line("api", &req(T0 + i * 1_000, "/busy", 200, 5), T0));
    }
    ls.push(line("api", &req(T0 + 59 * MINUTE_MS, "/quiet", 500, 5), T0));
    m.record(&ls);
    let r = m
        .source_routes("api", Window::between(T0, T0 + HOUR_MS))
        .unwrap()
        .routes;
    let names: Vec<_> = r
        .iter()
        .map(|x| (x.method.as_str(), x.route.as_str(), x.no_route))
        .collect();
    assert_eq!(
        names,
        vec![
            ("GET", "/busy", false),
            ("GET", "/quiet", false),
            ("", NO_ROUTE, true)
        ]
    );
    assert_eq!(r[0].trend.len(), 24);
    assert_eq!(r[0].trend[0], 3.0);
    assert_eq!(r[1].trend[23], 1.0);
    assert_eq!(r[1].err5, Some(1.0));
    // A 12-minute zoom: one bar per minute, all of them used.
    let z = m
        .source_routes("api", Window::between(T0, T0 + 12 * MINUTE_MS))
        .unwrap()
        .routes;
    assert_eq!(z[0].trend.len(), 12);
    assert_eq!(z[0].trend[0], 3.0);
}

#[tokio::test]
async fn backfill_counts_stored_lines_once_newest_hour_first() {
    let store = MemoryStore::new(10_000);
    let live = T0 + 3 * HOUR_MS;
    // Stored before metrics went live: two hours back, one line each minute.
    let old: Vec<Line> = (0..120)
        .map(|i| {
            line(
                "api",
                &req(T0 + HOUR_MS + i * MINUTE_MS, "/a", 200, 5),
                T0 + HOUR_MS + i * MINUTE_MS,
            )
        })
        .collect();
    store.append(SourceKind::Http, &old).await.unwrap();
    // Received after: counted live, so the backfill must skip it.
    let fresh = line("api", &req(live - 30 * MINUTE_MS, "/a", 200, 5), live + 1);
    store
        .append(SourceKind::Http, std::slice::from_ref(&fresh))
        .await
        .unwrap();

    let m = Metrics::memory(live);
    m.record(std::slice::from_ref(&fresh));
    let w = Window::between(T0, live);
    assert_eq!(
        m.source_metrics("api", w, 24 * HOUR_MS)
            .unwrap()
            .counted_from,
        Some(live)
    );

    assert!(backfill_hour(&m, &store, 24 * HOUR_MS).await.unwrap());
    let p = m.progress();
    assert_eq!((p.backfilled_to, p.done), (live - HOUR_MS, false));
    let r = m.source_metrics("api", w, 24 * HOUR_MS).unwrap();
    assert_eq!(r.counted_from, Some(live - HOUR_MS));
    assert_eq!(r.summary.request_lines, 60 + 1);

    let b = m.backfill_status(24 * HOUR_MS, live).unwrap();
    assert_eq!((b.hours_done, b.hours_total, b.lines), (1, 24, 60));
    while backfill_hour(&m, &store, 24 * HOUR_MS).await.unwrap() {}
    assert!(m.backfill_status(24 * HOUR_MS, live).is_none());
    let r = m.source_metrics("api", w, 24 * HOUR_MS).unwrap();
    assert_eq!(r.summary.request_lines, 120 + 1);
    assert_eq!(r.counted_from, None);
    assert!(m.progress().done);
    assert!(!backfill_hour(&m, &store, 24 * HOUR_MS).await.unwrap());
}

#[test]
fn progress_survives_a_restart_and_old_minutes_are_pruned() {
    let dir = std::env::temp_dir().join(format!("quiet-metrics-{:08x}", rand::random::<u32>()));
    std::fs::create_dir_all(&dir).unwrap();
    let db = dir.join("quiet.db");
    {
        let m = Metrics::open(&db, T0).unwrap();
        m.record(&[line("api", &req(T0 - KEEP_MS - HOUR_MS, "/a", 200, 5), T0)]);
        m.record(&[line("api", &req(T0, "/a", 200, 5), T0)]);
        m.flush(T0).unwrap();
    }
    let m = Metrics::open(&db, T0 + 5 * HOUR_MS).unwrap();
    assert_eq!(m.progress().live_since, T0, "the first start is kept");
    let all = Window::between(T0 - 2 * KEEP_MS, T0 + HOUR_MS);
    assert_eq!(
        m.source_metrics("api", all, 24 * HOUR_MS)
            .unwrap()
            .summary
            .request_lines,
        1
    );
    std::fs::remove_dir_all(&dir).ok();
}
