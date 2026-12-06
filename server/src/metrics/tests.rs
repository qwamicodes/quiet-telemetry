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
    assert_eq!(
        o.version.as_deref(),
        Some("\tversion\t1.8.3"),
        "no env, the version field"
    );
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

/// One line a second for `secs` seconds from `t`, at `version` (and `env`).
fn traffic(t: i64, secs: i64, version: &str, env: &str, status: u16) -> Vec<Line> {
    (0..secs)
        .map(|i| {
            let ts = t + i * 1_000;
            line(
                "api",
                &format!(
                    r#"{{"time":{ts},"env":"{env}","version":"{version}","method":"GET","route":"/a","status_code":{status},"duration_ms":40}}"#
                ),
                ts,
            )
        })
        .collect()
}

#[test]
fn a_deploy_is_when_a_new_version_takes_most_lines_and_keeps_them() {
    let m = Metrics::memory(T0);
    let min = |n: i64| T0 + n * MINUTE_MS;
    // 1.8.2 for 10 minutes, then 1.8.3 for 10.
    for i in 0..10 {
        m.record(&traffic(min(i), 60, "1.8.2", "production", 200));
    }
    for i in 10..20 {
        m.record(&traffic(min(i), 60, "1.8.3", "production", 200));
    }
    // A canary: a few 1.9.0 lines a minute, never most of them.
    for i in 0..20 {
        m.record(&traffic(min(i), 5, "1.9.0", "production", 200));
    }
    // Staging sends its own versions into the same source, fewer lines.
    for i in 0..20 {
        m.record(&traffic(
            min(i),
            20,
            &format!("2.0.0-rc.{i}"),
            "staging",
            200,
        ));
    }
    m.flush(T0).unwrap();
    let d = m.deploys("api", T0, min(20)).unwrap();
    assert_eq!(
        d,
        vec![Deploy {
            at: min(10),
            version: "1.8.3".into(),
            previous: "1.8.2".into(),
            field: "version".into()
        }]
    );
}

#[test]
fn flapping_between_two_versions_is_not_a_deploy_but_a_rollback_is() {
    let m = Metrics::memory(T0);
    let min = |n: i64| T0 + n * MINUTE_MS;
    // Two instances on different versions take turns being the majority.
    for i in 0..10 {
        let v = if i % 2 == 0 { "a" } else { "b" };
        m.record(&traffic(min(i), 60, v, "", 200));
    }
    assert!(m.deploys("api", T0, min(10)).unwrap().is_empty());
    // Then b for good, then back to a for good: two deploys.
    for i in 10..15 {
        m.record(&traffic(min(i), 60, "b", "", 200));
    }
    for i in 15..20 {
        m.record(&traffic(min(i), 60, "a", "", 200));
    }
    let d: Vec<_> = m
        .deploys("api", T0, min(20))
        .unwrap()
        .into_iter()
        .map(|d| (d.at, d.previous, d.version))
        .collect();
    assert_eq!(
        d.last().unwrap(),
        &(min(15), "b".to_string(), "a".to_string())
    );
}

#[test]
fn deploy_impact_compares_twenty_minutes_either_side() {
    let m = Metrics::memory(T0);
    let min = |n: i64| T0 + n * MINUTE_MS;
    // 20 clean minutes on 1, then 20 on 2 where /a fails a fifth of the time.
    for i in 0..20 {
        m.record(&traffic(min(i), 30, "1", "", 200));
    }
    for i in 20..40 {
        m.record(&traffic(min(i), 24, "2", "", 200));
        m.record(&traffic(min(i) + 30_000, 6, "2", "", 503));
    }
    let w = Window::between(T0, min(40));
    let imp = m.deploy_impact("api", w).unwrap().expect("an impact");
    assert_eq!((imp.deploy.at, imp.deploy.version.as_str()), (min(20), "2"));
    assert!(imp.errors);
    assert_eq!(imp.err5_before, Some(0.0));
    assert_eq!(imp.err5_after, Some(0.2));
    assert_eq!(imp.routes.len(), 1);
    assert_eq!(imp.routes[0].change, RouteChange::NewErrors);
    assert_eq!(
        (imp.routes[0].method.as_str(), imp.routes[0].route.as_str()),
        ("GET", "/a")
    );

    // A deploy that changed nothing is not an impact.
    let quiet = Metrics::memory(T0);
    for i in 0..20 {
        quiet.record(&traffic(min(i), 30, "1", "", 200));
    }
    for i in 20..40 {
        quiet.record(&traffic(min(i), 30, "2", "", 200));
    }
    assert_eq!(quiet.deploys("api", T0, min(40)).unwrap().len(), 1);
    assert!(quiet.deploy_impact("api", w).unwrap().is_none());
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
    // No retained history: the archive phase ends at once.
    assert!(!backfill_archive_hour(&m, None, live).await.unwrap());
    assert!(m.backfill_status(24 * HOUR_MS, live).is_none());
    let r = m.source_metrics("api", w, 24 * HOUR_MS).unwrap();
    assert_eq!(r.summary.request_lines, 120 + 1);
    assert_eq!(r.counted_from, None);
    assert!(m.progress().complete());
    assert!(!backfill_hour(&m, &store, 24 * HOUR_MS).await.unwrap());
}

/// Archived hours as plain lines, for the archive phase.
struct FakeArchive(Vec<Line>);

#[async_trait::async_trait]
impl Archive for FakeArchive {
    async fn hours(&self, oldest: i64, before: i64, _now: i64) -> anyhow::Result<Vec<i64>> {
        let mut h: Vec<i64> = self
            .0
            .iter()
            .map(|l| l.ts.div_euclid(HOUR_MS) * HOUR_MS)
            .filter(|h| *h < before && *h >= oldest.div_euclid(HOUR_MS) * HOUR_MS)
            .collect();
        h.sort_unstable_by(|a, b| b.cmp(a));
        h.dedup();
        Ok(h)
    }
    async fn page(&self, hour: i64, q: &SearchQuery) -> anyhow::Result<crate::search::SearchPage> {
        let lines = self
            .0
            .iter()
            .filter(|l| l.ts >= hour && l.ts < hour + HOUR_MS)
            .filter(|l| q.since.is_none_or(|s| l.ts >= s) && q.until.is_none_or(|u| l.ts <= u))
            .cloned()
            .collect();
        Ok(crate::search::SearchPage {
            lines,
            ..Default::default()
        })
    }
}

#[tokio::test]
async fn backfill_reads_retained_history_past_the_local_store() {
    let live = T0 + 30 * HOUR_MS;
    let retention = 24 * HOUR_MS;
    let local_floor = live - retention; // T0 + 6h
                                        // Local store: the last 24h before metrics went live (one line per hour).
    let store = MemoryStore::new(10_000);
    let local: Vec<Line> = (0..24)
        .map(|i| {
            line(
                "api",
                &req(local_floor + i * HOUR_MS, "/a", 200, 5),
                local_floor + i * HOUR_MS,
            )
        })
        .collect();
    store.append(SourceKind::Http, &local).await.unwrap();
    // Archived: two lines an hour for the 6 hours before it, one more inside
    // the first local hour (already counted locally), and one received after
    // metrics went live (already counted live).
    let mut archived: Vec<Line> = (0..6)
        .flat_map(|i| {
            let ts = T0 + i * HOUR_MS;
            [
                line("api", &req(ts, "/old", 500, 9), ts),
                line("api", &req(ts + 1_000, "/old", 200, 9), ts),
            ]
        })
        .collect();
    archived.push(line(
        "api",
        &req(local_floor + 5_000, "/dup", 200, 9),
        local_floor,
    ));
    archived.push(line("api", &req(T0 + 1_000, "/late", 200, 9), live + 1));
    let archive = FakeArchive(archived);

    let m = Metrics::memory(live);
    while backfill_hour(&m, &store, retention).await.unwrap() {}
    assert!(m.progress().done && !m.progress().archive_done);
    let w = Window::between(T0, live);
    assert_eq!(
        m.source_metrics("api", w, retention).unwrap().counted_from,
        Some(local_floor)
    );

    // The first archived hour also tells the banner how far back it goes.
    assert!(backfill_archive_hour(&m, Some(&archive), live)
        .await
        .unwrap());
    let b = m.backfill_status(retention, live).unwrap();
    assert_eq!(b.hours_total, 30);
    assert_eq!(b.hours_done, 25);
    while backfill_archive_hour(&m, Some(&archive), live)
        .await
        .unwrap()
    {}

    let r = m.source_metrics("api", w, retention).unwrap();
    assert!(m.progress().complete());
    assert_eq!(r.counted_from, None);
    // 24 local + 12 archived; the /dup and /late lines were already counted.
    assert_eq!(r.summary.request_lines, 36);
    assert_eq!(r.summary.err5, Some(6.0 / 36.0));
    let routes = m.source_routes("api", w).unwrap().routes;
    assert!(routes
        .iter()
        .all(|x| x.route != "/dup" && x.route != "/late"));
}

#[tokio::test]
async fn archive_phase_stops_at_seven_days() {
    let live = T0 + 10 * 24 * HOUR_MS;
    let ts = |days: i64| live - days * 24 * HOUR_MS - 2 * HOUR_MS;
    // One line 6 days back (counted), one 9 days back (past the deepest window).
    let archive = FakeArchive(vec![
        line("api", &req(ts(6), "/a", 200, 5), ts(6)),
        line("api", &req(ts(9), "/a", 200, 5), ts(9)),
    ]);
    let m = Metrics::memory(live);
    let store = MemoryStore::new(10);
    while backfill_hour(&m, &store, 24 * HOUR_MS).await.unwrap() {}
    while backfill_archive_hour(&m, Some(&archive), live)
        .await
        .unwrap()
    {}
    assert!(m.progress().complete());
    let all = Window::between(live - 10 * 24 * HOUR_MS, live);
    assert_eq!(
        m.source_metrics("api", all, 24 * HOUR_MS)
            .unwrap()
            .summary
            .request_lines,
        1
    );
}

#[test]
fn totals_from_an_older_way_of_counting_are_recounted() {
    let dir = std::env::temp_dir().join(format!("quiet-metrics-{:08x}", rand::random::<u32>()));
    std::fs::create_dir_all(&dir).unwrap();
    let db = dir.join("quiet.db");
    {
        let m = Metrics::open(&db, T0).unwrap();
        m.record(&[line("api", &req(T0, "/a", 200, 5), T0)]);
        m.flush(T0).unwrap();
        // As if written before jobs were counted: no schema mark, backfill done.
        let c = Connection::open(&db).unwrap();
        c.execute("DELETE FROM metric_meta WHERE k = 'schema'", [])
            .unwrap();
        c.execute(
            "UPDATE metric_meta SET v = 1 WHERE k IN ('backfill_done', 'archive_done')",
            [],
        )
        .unwrap();
    }
    let later = T0 + 2 * HOUR_MS;
    let m = Metrics::open(&db, later).unwrap();
    let p = m.progress();
    assert_eq!(
        (p.live_since, p.backfilled_to, p.done, p.archive_done),
        (later, later, false, false)
    );
    let all = Window::between(T0 - HOUR_MS, later);
    assert_eq!(
        m.source_metrics("api", all, 24 * HOUR_MS)
            .unwrap()
            .summary
            .lines,
        0,
        "cleared, to recount"
    );
    std::fs::remove_dir_all(&dir).ok();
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

/// A job attempt line: `outcome` is "ok", "retry" or "final".
fn job(ts: i64, name: &str, outcome: &str, wait: u64, run: u64, rate: Option<f64>) -> Line {
    let end = match outcome {
        "retry" => r#","error":{"code":"provider_502"},"retry":{"retries_left":2}"#,
        "final" => r#","error":{"code":"provider_502"},"final":true"#,
        "bare" => r#","error":{"code":"boom"}"#,
        _ => "",
    };
    let sampled = rate.map_or(String::new(), |r| {
        format!(r#","sample_reason":"sampled","sample_rate":{r}"#)
    });
    line(
        "worker",
        &format!(
            r#"{{"time":{ts},"flow":"{name}","queue":"notifications","job_id":"j{ts}","attempt":1,"queue_wait_ms":{wait},"duration_ms":{run}{end}{sampled}}}"#
        ),
        ts,
    )
}

#[test]
fn job_attempts_count_by_how_they_ended() {
    let m = Metrics::memory(T0);
    m.record(&[
        job(T0, "notify_job", "ok", 100, 50, Some(0.5)), // stands for 2
        job(T0 + 1_000, "notify_job", "retry", 9_000, 50, None),
        job(T0 + 2_000, "notify_job", "final", 9_000, 50, None),
        job(T0 + 3_000, "send_push", "bare", 300, 70, None), // no retry, no final: failed
        job(T0 + 4_000, "send_push", "ok", 300, 70, None),
    ]);
    let j = m
        .source_jobs("worker", Window::between(T0, T0 + HOUR_MS))
        .unwrap();
    let s = &j.summary;
    assert_eq!(
        (s.completed, s.retried, s.failed, s.attempts),
        (3.0, 1.0, 2.0, 5)
    );
    assert_eq!(s.fail_rate, Some(2.0 / 5.0));
    assert_eq!(s.top_retry_job.as_deref(), Some("notify_job"));
    assert_eq!(s.top_retry_share, Some(1.0));
    // Failures first: both have 1; notify_job completed more.
    let names: Vec<_> = j
        .jobs
        .iter()
        .map(|r| (r.name.as_str(), r.queue.as_str(), r.failed))
        .collect();
    assert_eq!(
        names,
        vec![
            ("notify_job", "notifications", 1.0),
            ("send_push", "notifications", 1.0)
        ]
    );
    assert!(j.jobs[0].wait_p95.unwrap() > 8_000.0);
    assert_eq!(j.steps.len(), 60);
    assert_eq!(
        (j.steps[0].completed, j.steps[0].retried, j.steps[0].failed),
        (3.0, 1.0, 2.0)
    );
    // Requests are not jobs, and jobs are not requests.
    assert_eq!(
        m.source_metrics("worker", Window::between(T0, T0 + HOUR_MS), HOUR_MS)
            .unwrap()
            .summary
            .request_lines,
        0
    );
}

#[test]
fn a_failure_spike_is_the_run_far_above_the_usual() {
    let m = Metrics::memory(T0);
    let mut ls = Vec::new();
    for i in 0..60 {
        let t = T0 + i * MINUTE_MS;
        ls.push(job(t, "notify_job", "ok", 10, 10, None));
        // One failure a minute, then 10 a minute for minutes 40..=44.
        let fails = if (40..45).contains(&i) { 10 } else { i % 2 };
        for k in 0..fails {
            ls.push(job(
                t + 1_000 + k * 100,
                "notify_job",
                "final",
                10,
                10,
                None,
            ));
        }
    }
    m.record(&ls);
    let j = m
        .source_jobs("worker", Window::between(T0, T0 + HOUR_MS))
        .unwrap();
    let s = j.spike.expect("a spike");
    assert_eq!((s.first_step, s.last_step), (40, 44));
    assert_eq!(s.failures, 50.0);
    assert_eq!((s.from, s.to), (T0 + 40 * MINUTE_MS, T0 + 45 * MINUTE_MS));
    // A steady trickle is not a spike.
    let calm = Metrics::memory(T0);
    calm.record(
        &(0..60)
            .map(|i| job(T0 + i * MINUTE_MS, "a", "final", 1, 1, None))
            .collect::<Vec<_>>(),
    );
    assert!(calm
        .source_jobs("worker", Window::between(T0, T0 + HOUR_MS))
        .unwrap()
        .spike
        .is_none());
}
