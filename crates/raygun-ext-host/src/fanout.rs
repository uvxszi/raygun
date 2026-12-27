//! Asking many sources at once. There may be dozens of them and many fail, so they're asked a
//! few at a time, the healthy ones first, each within its time, and their answers come as they
//! arrive. A source that keeps failing goes last and sits out a while (its last failure is the
//! answer meanwhile).

use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use futures_util::stream::{self, Stream, StreamExt};
use raygun_model::ProviderInfo;
use tokio::sync::oneshot;
// Tokio's clock, so tests can move it.
use tokio::time::Instant;

use crate::CallError;
use raygun_net::IssueKind;

/// Failures in a row before a source sits out.
const REST_AFTER: u32 = 3;
/// A browser check doesn't go away by asking again: the source sits out after this many.
const REST_AFTER_CHECK: u32 = 2;
/// The first rest; each failure after it doubles the rest, up to `LONGEST_REST`.
const FIRST_REST: Duration = Duration::from_secs(60);
const LONGEST_REST: Duration = Duration::from_secs(15 * 60);
/// A source this slow (smoothed) is asked after the quick ones.
const SLOW: Duration = Duration::from_secs(4);
/// Longest a call holds its place among the calls running at once: a source slower than this
/// goes on without one, so sources that hang can't hold up the rest for their whole timeout.
pub const HOLD: Duration = Duration::from_secs(2);
/// Where a source stands, from what its calls did lately: the good first, then the slow, then
/// the failing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Standing {
    Good,
    Slow,
    Failing,
}

#[derive(Debug, Clone, Default)]
struct Record {
    stats: raygun_model::SourceCallStats,
    /// Failures in a row (timeouts included).
    failures: u32,
    /// Until when the source isn't asked, after failing again and again.
    resting_until: Option<Instant>,
    last_error: Option<CallError>,
    /// Smoothed time to answer, in ms.
    latency_ms: Option<f64>,
}

/// What every source's calls did lately (this run only), shared by everything that asks them.
#[derive(Debug, Default)]
pub struct Health {
    records: Mutex<HashMap<String, Record>>,
}

impl Health {
    fn records(&self) -> std::sync::MutexGuard<'_, HashMap<String, Record>> {
        self.records.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Count completed calls separately from ranking. A fan-out may also record its deadline
    /// for scheduling purposes. That must not be counted as a second user-visible failure.
    pub(crate) fn observe(
        &self,
        provider: &str,
        outcome: Result<(), &CallError>,
        elapsed: Duration,
    ) {
        let kind = match outcome {
            Ok(()) => None,
            Err(CallError::Timeout { .. }) => Some(IssueKind::Timeout.as_str()),
            Err(CallError::Failed(issue)) if issue.kind != IssueKind::OfflineMode => {
                Some(issue.kind.as_str())
            }
            Err(CallError::Exhausted { .. }) => Some(IssueKind::ExtensionFailed.as_str()),
            Err(CallError::Said { .. }) => Some("source"),
            _ => return,
        };
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as f64;
        let mut records = self.records();
        let stats = &mut records.entry(provider.to_owned()).or_default().stats;
        if stats.provider_id.is_empty() {
            stats.provider_id = provider.to_owned();
        }
        stats.calls = stats.calls.saturating_add(1);
        stats.response_ms = u32::try_from(elapsed.as_millis()).unwrap_or(u32::MAX);
        if let Some(kind) = kind {
            stats.failures = stats.failures.saturating_add(1);
            stats.last_failure_at = Some(now);
            stats.failure_kind = Some(kind.to_owned());
        } else {
            stats.last_success_at = Some(now);
        }
    }

    pub fn diagnostics(&self, extension: &str) -> Vec<raygun_model::SourceCallStats> {
        let mut items: Vec<_> = self
            .records()
            .iter()
            .filter(|(id, record)| {
                record.stats.calls > 0
                    && id
                        .split_once('/')
                        .is_some_and(|(owner, _)| owner == extension)
            })
            .map(|(_, record)| record.stats.clone())
            .collect();
        items.sort_by(|a, b| a.provider_id.cmp(&b.provider_id));
        items
    }

    pub fn standing(&self, provider: &str) -> Standing {
        match self.records().get(provider) {
            Some(record) if record.failures > 0 => Standing::Failing,
            Some(record)
                if record
                    .latency_ms
                    .is_some_and(|ms| ms > SLOW.as_millis() as f64) =>
            {
                Standing::Slow
            }
            _ => Standing::Good,
        }
    }

    /// `providers` with the good first, then the slow, then the failing, each group in its order.
    pub fn order(&self, mut providers: Vec<ProviderInfo>) -> Vec<ProviderInfo> {
        providers.sort_by_cached_key(|provider| self.standing(&provider.id));
        providers
    }

    /// While a source sits out: its last failure, to answer with instead of asking it.
    pub fn resting(&self, provider: &str) -> Option<CallError> {
        let records = self.records();
        let record = records.get(provider)?;
        let until = record.resting_until?;
        (Instant::now() < until).then(|| CallError::Resting {
            last: Box::new(record.last_error.clone().unwrap_or(CallError::Cancelled)),
            failures: record.failures,
        })
    }

    /// Notes how a call went. Calls that didn't reach the source (missing calls, stopped ones,
    /// skipped ones) say nothing about it; one still going (`StillWorking`) says only that the
    /// source is slow, as its own outcome is noted when it comes.
    pub fn record(&self, provider: &str, outcome: Result<(), &CallError>, elapsed: Duration) {
        // Offline Mode says nothing about a source: none was asked (a request it refused makes
        // the call's failure its own kind, whatever the script made of it).
        if let Err(CallError::Failed(issue)) = outcome
            && issue.kind == IssueKind::OfflineMode
        {
            return;
        }
        if let Err(CallError::StillWorking { .. }) = outcome {
            let mut records = self.records();
            let record = records.entry(provider.to_owned()).or_default();
            let ms = elapsed.as_secs_f64() * 1000.0;
            record.latency_ms = Some(record.latency_ms.map_or(ms, |old| old * 0.7 + ms * 0.3));
            return;
        }
        let counts = match outcome {
            Ok(()) => true,
            Err(error) => matches!(
                error,
                CallError::Timeout { .. }
                    | CallError::Failed(_)
                    | CallError::Said { .. }
                    | CallError::Exhausted { .. }
            ),
        };
        if !counts {
            return;
        }
        let mut records = self.records();
        let record = records.entry(provider.to_owned()).or_default();
        let ms = elapsed.as_secs_f64() * 1000.0;
        record.latency_ms = Some(record.latency_ms.map_or(ms, |old| old * 0.7 + ms * 0.3));
        match outcome {
            Ok(()) => {
                record.failures = 0;
                record.resting_until = None;
                record.last_error = None;
            }
            Err(error) => {
                record.failures += 1;
                record.last_error = Some(error.clone());
                let threshold = match rest_kind(error) {
                    Some(IssueKind::BotCheck) => Some(REST_AFTER_CHECK),
                    Some(_) => Some(REST_AFTER),
                    None => None,
                };
                if let Some(threshold) = threshold
                    && record.failures >= threshold
                {
                    let doublings = (record.failures - threshold).min(8);
                    let rest = (FIRST_REST * 2u32.pow(doublings)).min(LONGEST_REST);
                    record.resting_until = Some(Instant::now() + rest);
                }
            }
        }
    }

    /// Forgets a source's record (it was changed or reinstalled).
    pub fn forget(&self, provider: &str) {
        self.records().remove(provider);
    }
}

/// The kind of failure that makes a source sit out: the site's (a timeout, a refusal, a browser
/// check, limits, server trouble), and a script that runs out of memory or time (each try costs
/// this device as much again, and every search would wait for it). The extension's other
/// mistakes don't (they may only concern some asks), and neither does this device being offline
/// (every source would sit out after the connection came back).
fn rest_kind(error: &CallError) -> Option<IssueKind> {
    let kind = match error {
        CallError::Timeout { .. } => IssueKind::Timeout,
        CallError::Exhausted { .. } => return Some(IssueKind::ExtensionFailed),
        CallError::Failed(issue) => issue.kind,
        _ => return None,
    };
    matches!(
        kind,
        IssueKind::Timeout
            | IssueKind::Refused
            | IssueKind::RateLimited
            | IssueKind::ServerError
            | IssueKind::BotCheck
    )
    .then_some(kind)
}

/// How a fan-out runs.
#[derive(Debug, Clone, Copy)]
pub struct Plan {
    /// Calls running at once.
    pub concurrency: usize,
    /// Longest one source may take.
    pub timeout: Duration,
    /// Answer for sources sitting out (failing again and again) with their last failure.
    pub skip_resting: bool,
}

/// One source's answer to a fan-out.
#[derive(Debug)]
pub struct Asked<T> {
    /// The source's place in the fan-out's order (good sources first).
    pub order: usize,
    pub provider: ProviderInfo,
    pub answer: Result<T, CallError>,
}

/// Asks every one of `providers` with `ask`, `plan.concurrency` at a time, the good first and
/// the failing last; sources sitting out answer at once. A call slower than [`HOLD`] lets the
/// next one start. Answers come as they arrive (each in `plan.timeout`), and every call is
/// noted in `health`. Dropping the stream stops the calls still running.
pub fn fan_out<'a, T, F, Fut>(
    health: &'a Health,
    providers: Vec<ProviderInfo>,
    plan: Plan,
    ask: F,
) -> impl Stream<Item = Asked<T>> + 'a
where
    T: 'a,
    F: Fn(ProviderInfo) -> Fut + 'a,
    Fut: Future<Output = Result<T, CallError>> + 'a,
{
    let mut resting = Vec::new();
    let mut asking = Vec::new();
    for (order, provider) in health.order(providers).into_iter().enumerate() {
        match plan
            .skip_resting
            .then(|| health.resting(&provider.id))
            .flatten()
        {
            Some(error) => resting.push(Asked {
                order,
                provider,
                answer: Err(error),
            }),
            None => asking.push((order, provider)),
        }
    }
    let count = asking.len().max(1);
    // Places are handed out first come, first served: in the order above.
    let places = Arc::new(tokio::sync::Semaphore::new(plan.concurrency.max(1)));
    let ask = Arc::new(ask);
    let asks = stream::iter(asking)
        .map(move |(order, provider)| {
            let (places, ask) = (places.clone(), ask.clone());
            async move {
                let mut place = places.acquire_owned().await.ok();
                let started = Instant::now();
                let mut call =
                    std::pin::pin!(tokio::time::timeout(plan.timeout, ask(provider.clone())));
                let answer = tokio::select! {
                    answer = &mut call => answer,
                    () = tokio::time::sleep(HOLD) => {
                        place.take();
                        call.await
                    }
                };
                drop(place);
                let answer = answer.unwrap_or_else(|_| {
                    Err(CallError::Timeout {
                        name: provider.name.clone(),
                        after: plan.timeout,
                    })
                });
                health.record(&provider.id, answer.as_ref().map(|_| ()), started.elapsed());
                Asked {
                    order,
                    provider,
                    answer,
                }
            }
        })
        .buffer_unordered(count);
    stream::iter(resting).chain(asks)
}

/// Every answer of a fan-out, in its order.
pub async fn collect<T>(answers: impl Stream<Item = Asked<T>>) -> Vec<Asked<T>> {
    let mut all: Vec<Asked<T>> = answers.collect().await;
    all.sort_by_key(|asked| asked.order);
    all
}

/// Turns for calls, a few at a time. Those waiting go by standing (good sources first), then in
/// the order they came, so a failing source never holds up a good one.
#[derive(Debug)]
pub struct Turns {
    slots: usize,
    state: Mutex<TurnState>,
}

#[derive(Debug, Default)]
struct TurnState {
    running: usize,
    next: u64,
    waiting: BTreeMap<(Standing, u64), oneshot::Sender<()>>,
}

/// A call's turn; the next one waiting goes when it's dropped.
#[derive(Debug)]
pub struct Turn(Arc<Turns>);

impl Turns {
    pub fn new(slots: usize) -> Arc<Self> {
        Arc::new(Self {
            slots: slots.max(1),
            state: Mutex::new(TurnState::default()),
        })
    }

    fn state(&self) -> std::sync::MutexGuard<'_, TurnState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Waits for a turn; `standing` says how soon.
    pub async fn wait(self: &Arc<Self>, standing: Standing) -> Turn {
        let (key, receiver) = {
            let mut state = self.state();
            if state.running < self.slots {
                state.running += 1;
                return Turn(self.clone());
            }
            let (sender, receiver) = oneshot::channel();
            let key = (standing, state.next);
            state.next += 1;
            state.waiting.insert(key, sender);
            (key, receiver)
        };
        let mut waiting = Waiting {
            turns: self.clone(),
            key,
            receiver: Some(receiver),
        };
        if let Some(receiver) = waiting.receiver.as_mut() {
            // The sender only goes away by handing over a turn.
            let _ = receiver.await;
        }
        waiting.receiver = None;
        Turn(self.clone())
    }

    /// Gives a finished turn to the best one waiting, or frees it.
    fn pass(&self) {
        let mut state = self.state();
        while let Some((_, sender)) = state.waiting.pop_first() {
            if sender.send(()).is_ok() {
                return;
            }
        }
        state.running = state.running.saturating_sub(1);
    }

    /// Calls running now, and calls waiting.
    pub fn load(&self) -> (usize, usize) {
        let state = self.state();
        (state.running, state.waiting.len())
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        self.0.pass();
    }
}

/// A wait for a turn; given up (the call was stopped), it leaves the line, or passes the turn on
/// if one was handed to it meanwhile.
struct Waiting {
    turns: Arc<Turns>,
    key: (Standing, u64),
    receiver: Option<oneshot::Receiver<()>>,
}

impl Drop for Waiting {
    fn drop(&mut self) {
        let Some(mut receiver) = self.receiver.take() else {
            return;
        };
        let left = self.turns.state().waiting.remove(&self.key).is_some();
        if !left && receiver.try_recv().is_ok() {
            self.turns.pass();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use raygun_net::Issue;

    fn provider(index: usize) -> ProviderInfo {
        ProviderInfo {
            adult: false,
            id: format!("dev.test.p{index}/p"),
            extension_id: format!("dev.test.p{index}"),
            kind: "music.metadata".into(),
            name: format!("P{index}"),
            search_pill: None,
        }
    }

    fn failure(kind: IssueKind) -> CallError {
        CallError::Failed(Issue::new(kind, "P", "x"))
    }

    #[test]
    fn activity_tracks_each_provider_without_changing_its_standing() {
        let health = Health::default();
        let id = "dev.station/directory";
        health.observe(id, Ok(()), Duration::from_millis(71));
        let success = health.diagnostics("dev.station")[0].last_success_at;
        assert!(success.is_some());
        health.observe(
            id,
            Err(&failure(IssueKind::Timeout)),
            Duration::from_millis(1200),
        );
        health.observe(id, Err(&CallError::Cancelled), Duration::ZERO);
        health.observe(id, Err(&failure(IssueKind::OfflineMode)), Duration::ZERO);
        health.observe("dev.station.more/song", Ok(()), Duration::ZERO);
        let stats = health.diagnostics("dev.station");
        assert_eq!(stats.len(), 1);
        let calls = &stats[0];
        assert_eq!(calls.provider_id, id);
        assert_eq!(
            (calls.calls, calls.failures, calls.response_ms),
            (2, 1, 1200)
        );
        assert_eq!(calls.last_success_at, success);
        assert!(calls.last_failure_at.is_some());
        assert_eq!(calls.failure_kind.as_deref(), Some("timeout"));
        assert_eq!(health.standing(id), Standing::Good);
        assert!(health.diagnostics("dev").is_empty());
    }

    /// How a fake source behaves.
    #[derive(Debug, Clone, Copy)]
    enum Behaviour {
        Fast,
        Slow,
        Failing,
        Hanging,
    }

    fn behaviour(index: usize) -> Behaviour {
        match index % 4 {
            0 => Behaviour::Fast,
            1 => Behaviour::Slow,
            2 => Behaviour::Failing,
            _ => Behaviour::Hanging,
        }
    }

    async fn answer(index: usize) -> Result<usize, CallError> {
        match behaviour(index) {
            Behaviour::Fast => {
                tokio::time::sleep(Duration::from_millis(50)).await;
                Ok(index)
            }
            Behaviour::Slow => {
                tokio::time::sleep(Duration::from_secs(3)).await;
                Ok(index)
            }
            Behaviour::Failing => {
                tokio::time::sleep(Duration::from_millis(20)).await;
                Err(failure(IssueKind::ServerError))
            }
            Behaviour::Hanging => std::future::pending().await,
        }
    }

    fn index_of(provider: &ProviderInfo) -> usize {
        provider.extension_id["dev.test.p".len()..].parse().unwrap()
    }

    fn plan() -> Plan {
        Plan {
            concurrency: 8,
            timeout: Duration::from_secs(10),
            skip_resting: true,
        }
    }

    /// Counts a call as running until it ends or is dropped.
    struct Counted(Arc<std::sync::atomic::AtomicUsize>);

    impl Drop for Counted {
        fn drop(&mut self) {
            self.0.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn forty_sources_answer_within_one_timeout_a_few_at_a_time() {
        let health = Health::default();
        let providers: Vec<_> = (0..40).map(provider).collect();
        let running = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        // How many run at once before the slow ones give up their places.
        let sampler = {
            let running = running.clone();
            tokio::spawn(async move {
                tokio::time::sleep(HOLD / 2).await;
                running.load(std::sync::atomic::Ordering::SeqCst)
            })
        };
        let started = tokio::time::Instant::now();
        let answers = collect(fan_out(&health, providers, plan(), |provider| {
            let running = running.clone();
            async move {
                running.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let _counted = Counted(running);
                answer(index_of(&provider)).await
            }
        }))
        .await;
        assert_eq!(answers.len(), 40);
        assert!(sampler.await.unwrap() <= 8);
        let timeouts = answers
            .iter()
            .filter(|asked| matches!(asked.answer, Err(CallError::Timeout { .. })))
            .count();
        let answered = answers.iter().filter(|asked| asked.answer.is_ok()).count();
        assert_eq!((answered, timeouts), (20, 10));
        // Ten hanging sources, eight places, slow calls giving theirs up: about one timeout.
        let elapsed = started.elapsed();
        assert!(elapsed <= plan().timeout + HOLD * 3, "{elapsed:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn failing_sources_go_last_then_sit_out() {
        let health = Health::default();
        let providers: Vec<_> = (0..36).map(provider).collect();
        for _ in 0..REST_AFTER {
            collect(fan_out(&health, providers.clone(), plan(), |provider| {
                answer(index_of(&provider))
            }))
            .await;
        }
        let order: Vec<Standing> = health
            .order(providers.clone())
            .iter()
            .map(|provider| health.standing(&provider.id))
            .collect();
        let mut sorted = order.clone();
        sorted.sort();
        assert_eq!(order, sorted, "good, then slow, then failing");
        assert_eq!(health.standing(&provider(0).id), Standing::Good);
        assert_eq!(health.standing(&provider(2).id), Standing::Failing);
        assert_eq!(health.standing(&provider(3).id), Standing::Failing);

        // Now the failing and hanging ones sit out: they answer at once with their last issue.
        let asked = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let started = tokio::time::Instant::now();
        let answers = collect(fan_out(&health, providers.clone(), plan(), |provider| {
            asked.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            answer(index_of(&provider))
        }))
        .await;
        assert_eq!(asked.load(std::sync::atomic::Ordering::SeqCst), 18);
        // No timeouts to wait out: the slow ones' three seconds, twice at most.
        assert!(
            started.elapsed() < Duration::from_secs(7),
            "{:?}",
            started.elapsed()
        );
        let resting = answers
            .iter()
            .filter(|asked| matches!(&asked.answer, Err(CallError::Resting { .. })))
            .count();
        assert_eq!(resting, 18);
        let timeout = answers
            .iter()
            .find(|asked| index_of(&asked.provider) == 3)
            .unwrap();
        assert!(
            timeout
                .answer
                .as_ref()
                .unwrap_err()
                .to_string()
                .starts_with("P3 didn't answer in time"),
            "{:?}",
            timeout.answer
        );

        // After the rest, they're asked again; one that works is back.
        tokio::time::advance(FIRST_REST + Duration::from_secs(1)).await;
        assert!(health.resting(&provider(2).id).is_none());
        health.record(&provider(2).id, Ok(()), Duration::from_millis(10));
        assert_eq!(health.standing(&provider(2).id), Standing::Good);
    }

    #[tokio::test(start_paused = true)]
    async fn extension_mistakes_and_missing_calls_never_rest_a_source() {
        let health = Health::default();
        let id = provider(1).id;
        for _ in 0..5 {
            health.record(&id, Err(&failure(IssueKind::SiteChanged)), Duration::ZERO);
        }
        assert_eq!(health.standing(&id), Standing::Failing);
        assert!(health.resting(&id).is_none());
        let missing = CallError::MissingMethod {
            name: "P".into(),
            provider: id.clone(),
            method: "x".into(),
        };
        let other = provider(2).id;
        for _ in 0..5 {
            health.record(&other, Err(&missing), Duration::ZERO);
            health.record(&other, Err(&CallError::Cancelled), Duration::ZERO);
        }
        assert_eq!(health.standing(&other), Standing::Good);
        // A browser check rests a source sooner.
        let checked = provider(3).id;
        for _ in 0..REST_AFTER_CHECK {
            health.record(&checked, Err(&failure(IssueKind::BotCheck)), Duration::ZERO);
        }
        assert!(health.resting(&checked).is_some());
        // Being offline rests nobody: every source would sit out once the connection is back.
        let offline = provider(4).id;
        for _ in 0..5 {
            health.record(&offline, Err(&failure(IssueKind::Dns)), Duration::ZERO);
            health.record(&offline, Err(&failure(IssueKind::Offline)), Duration::ZERO);
        }
        assert!(health.resting(&offline).is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn sources_that_keep_running_out_of_memory_or_time_sit_out() {
        let health = Health::default();
        let exhausted = |what| CallError::Exhausted {
            name: "P".into(),
            what,
            detail: "InternalError: out of memory".into(),
        };
        for what in [crate::Exhaustion::Memory, crate::Exhaustion::Time] {
            let id = format!("dev.test.{what:?}/p");
            for _ in 0..REST_AFTER - 1 {
                health.record(&id, Err(&exhausted(what)), Duration::from_secs(2));
            }
            assert!(health.resting(&id).is_none(), "not after one bad call");
            health.record(&id, Err(&exhausted(what)), Duration::from_secs(2));
            let resting = health.resting(&id).expect("sits out");
            assert!(
                resting.to_string().starts_with("P "),
                "its own failure answers meanwhile: {resting}"
            );
            assert_eq!(resting.kind(), Some(IssueKind::ExtensionFailed));
        }
    }

    #[tokio::test(start_paused = true)]
    async fn turns_go_to_good_sources_first_and_survive_stopped_waits() {
        let turns = Turns::new(2);
        let first = turns.wait(Standing::Good).await;
        let second = turns.wait(Standing::Good).await;
        assert_eq!(turns.load(), (2, 0));
        let order = Arc::new(Mutex::new(Vec::new()));
        let waiter = |standing: Standing, label: &'static str| {
            let (turns, order) = (turns.clone(), order.clone());
            tokio::spawn(async move {
                let _turn = turns.wait(standing).await;
                order.lock().unwrap().push(label);
                tokio::time::sleep(Duration::from_millis(10)).await;
            })
        };
        let failing = waiter(Standing::Failing, "failing");
        tokio::task::yield_now().await;
        let good = waiter(Standing::Good, "good");
        tokio::task::yield_now().await;
        // A wait that's stopped leaves the line.
        let stopped = {
            let turns = turns.clone();
            tokio::spawn(async move {
                let _turn = turns.wait(Standing::Good).await;
                unreachable!("stopped before its turn");
            })
        };
        tokio::task::yield_now().await;
        stopped.abort();
        let _ = stopped.await;
        assert_eq!(turns.load(), (2, 2));
        // One turn frees up: the good source gets it though it came second.
        drop(first);
        good.await.unwrap();
        drop(second);
        failing.await.unwrap();
        assert_eq!(*order.lock().unwrap(), ["good", "failing"]);
        assert_eq!(turns.load(), (0, 0));
    }
}
