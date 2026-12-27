//! Prevent late responses replacing a newer successful feed refresh. A newer request that
//! failed or was cancelled need not suppress useful results from an earlier one.
use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};
use tokio::sync::{Mutex as AsyncMutex, MutexGuard};

type Last = Option<(u64, String)>;

#[derive(Default)]
struct State {
    sequence: u64,
    feeds: HashMap<String, Weak<AsyncMutex<Last>>>,
}

#[derive(Default)]
pub(super) struct Refreshes(Mutex<State>);

pub(super) struct Revision {
    pub(super) number: u64,
    last: Arc<AsyncMutex<Last>>,
}

impl Refreshes {
    pub(super) fn begin(&self, feed: &str) -> Revision {
        let mut state = self.0.lock().unwrap_or_else(|p| p.into_inner());
        state.sequence += 1;
        state
            .feeds
            .retain(|_, refreshed| refreshed.strong_count() > 0);
        let last = state
            .feeds
            .get(feed)
            .and_then(Weak::upgrade)
            .unwrap_or_else(|| {
                let last = Arc::new(AsyncMutex::new(None));
                state.feeds.insert(feed.to_owned(), Arc::downgrade(&last));
                last
            });
        Revision {
            number: state.sequence,
            last,
        }
    }
}

impl Revision {
    pub(super) async fn commit(&self) -> Result<MutexGuard<'_, Last>, String> {
        let last = self.last.lock().await;
        if let Some((number, id)) = last.as_ref()
            && *number > self.number
        {
            return Err(id.clone());
        }
        Ok(last)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn only_a_success_for_the_same_feed_supersedes_a_slow_response() {
        let feeds = Refreshes::default();
        let slow = feeds.begin("news");
        let other = feeds.begin("book");
        let fast = feeds.begin("news");
        *fast.commit().await.unwrap() = Some((fast.number, "news-id".into()));
        drop(fast);
        assert_eq!(slow.commit().await.unwrap_err(), "news-id");
        assert!(other.commit().await.is_ok());
        let retry = feeds.begin("news");
        assert!(retry.commit().await.is_ok());
        let earlier = feeds.begin("show");
        drop(feeds.begin("show"));
        assert!(earlier.commit().await.is_ok());
    }
}
