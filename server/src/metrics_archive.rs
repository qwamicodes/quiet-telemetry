//! Retained history as a source for the metrics backfill (P4.3): archived
//! hours past the local store, read the way history search reads them.

use crate::history::search::{Cache, Planned};
use crate::history::History;
use crate::metrics::Archive;
use crate::search::{SearchPage, SearchQuery};
use crate::settings::HOUR_MS;
use std::sync::Arc;

pub struct HistoryArchive {
    history: Arc<History>,
    cache: Arc<Cache>,
}

impl HistoryArchive {
    pub fn new(history: Arc<History>, cache: Arc<Cache>) -> Self {
        HistoryArchive { history, cache }
    }
}

/// The archived hours in `[since, until]` with the destination to read each
/// from (the active one when an hour is in several), like history search.
fn planned(history: &History, since: i64, until: i64, now: i64) -> anyhow::Result<Vec<Planned>> {
    // Every hour up to `until` counts as past the local store here: the
    // backfill only asks for hours older than what it read locally.
    let first_local = until.div_euclid(HOUR_MS) + 1;
    Ok(history
        .coverage(since, until, Some(first_local), now)?
        .map(|(_, planned)| planned)
        .unwrap_or_default())
}

#[async_trait::async_trait]
impl Archive for HistoryArchive {
    async fn hours(&self, oldest: i64, before: i64, now: i64) -> anyhow::Result<Vec<i64>> {
        let history = self.history.clone();
        let mut hours: Vec<i64> =
            tokio::task::spawn_blocking(move || planned(&history, oldest, before - 1, now))
                .await??
                .into_iter()
                .map(|p| p.hour * HOUR_MS)
                .filter(|h| *h < before)
                .collect();
        hours.sort_unstable_by(|a, b| b.cmp(a));
        hours.dedup();
        Ok(hours)
    }

    async fn page(&self, hour: i64, q: &SearchQuery) -> anyhow::Result<SearchPage> {
        let now = chrono::Utc::now().timestamp_millis();
        let history = self.history.clone();
        let plan =
            tokio::task::spawn_blocking(move || planned(&history, hour, hour + HOUR_MS - 1, now))
                .await??
                .into_iter()
                .find(|p| p.hour * HOUR_MS == hour)
                .ok_or_else(|| anyhow::anyhow!("hour {hour} is no longer in retained history"))?;
        let (path, _) = self
            .cache
            .segment(&self.history, &plan.destination, &plan.rec)
            .await?;
        let q = q.clone();
        tokio::task::spawn_blocking(move || crate::store::search_segment(&path, plan.hour, &q))
            .await?
    }
}
