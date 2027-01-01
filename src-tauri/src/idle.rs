#![forbid(unsafe_code)]

use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{Manager, Url, WebviewWindow};
use tokio::sync::{mpsc, oneshot};

use crate::webcontent::WebContent;
use crate::{
    CommittedPage, ServerPin, TerminateRecoveryGuard, home_url, lock_unpoisoned, native, probe,
};

const IDLE: Duration = Duration::from_mins(15);
const COOLDOWN: Duration = Duration::from_mins(60);
const TIMEOUT: Duration = Duration::from_secs(5);
const HIGH_WATER: u64 = 180 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Focused(Option<Instant>),
    Waiting(Instant),
    Checking(Instant),
}

impl Phase {
    fn focus(&mut self, active: bool, now: Instant) {
        match (*self, active) {
            (Self::Focused(deadline), false) => {
                *self = Self::Waiting(deadline.unwrap_or(now).max(now + IDLE));
            }
            (Self::Waiting(due), true) => *self = Self::Focused(Some(due)),
            (Self::Checking(_), true) => *self = Self::Focused(None),
            _ => {}
        }
    }

    fn begin(&mut self, now: Instant) -> bool {
        if matches!(*self, Self::Waiting(due) if now >= due)
            || matches!(*self, Self::Checking(start) if now >= start + TIMEOUT)
        {
            *self = Self::Checking(now);
            return true;
        }
        false
    }

    fn finish(&mut self, start: Instant, now: Instant, ready: bool) -> bool {
        if *self != Self::Checking(start) {
            return false;
        }
        let recycle = ready && now < start + TIMEOUT;
        *self = Self::Waiting(now + if recycle { COOLDOWN } else { IDLE });
        recycle
    }
}

fn pinned_page(page: &Url, committed: &Url, pin: &Url, home: &Url) -> bool {
    [page, committed].iter().all(|url| {
        native::caller_allowed(url, Some(pin), home, false)
            && !url.query_pairs().any(|(key, _)| key == "setup")
    })
}

#[derive(PartialEq, Eq)]
struct Candidate {
    page: Url,
    pid: i32,
}

fn candidate<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    sample: Option<(i32, u64)>,
) -> Option<Candidate> {
    let (pid, bytes) = sample?;
    if bytes < HIGH_WATER || window.state::<TerminateRecoveryGuard>().has_pending() {
        return None;
    }
    let (committed, loading) = window.state::<CommittedPage>().snapshot();
    if loading.is_some() {
        return None;
    }
    let page = window.url().ok()?;
    let pin = lock_unpoisoned(&window.state::<ServerPin>().0).clone()?;
    if !pinned_page(&page, &committed?, &pin, &home_url(window.config())) {
        return None;
    }
    Some(Candidate { page, pid })
}

type Recycler = Mutex<Phase>;

pub(crate) fn focus(window: &WebviewWindow, active: bool) {
    lock_unpoisoned(&window.state::<Recycler>()).focus(active, Instant::now());
}

async fn check(window: &WebviewWindow, start: Instant) -> Option<Candidate> {
    let (tx, rx) = oneshot::channel();
    let main = window.clone();
    window
        .with_webview(move |platform| {
            let sample = WebContent::new(&platform).and_then(|view| view.idle_footprint());
            let _ = tx.send(candidate(&main, sample));
        })
        .ok()?;
    let target = rx.await.ok()??;
    probe::probe(target.page.as_str(), TIMEOUT).await.ok()?;
    if *lock_unpoisoned(&window.state::<Recycler>()) != Phase::Checking(start) {
        return None;
    }
    let (tx, mut rx) = mpsc::channel(1);
    window
        .eval_with_callback("window.__renIdleReady() === true", move |value| {
            let _ = tx.try_send(value);
        })
        .ok()?;
    (rx.recv().await? == "true").then_some(target)
}

async fn tick(window: WebviewWindow) {
    let start = Instant::now();
    if !lock_unpoisoned(&window.state::<Recycler>()).begin(start) {
        return;
    }
    let target = tokio::time::timeout(TIMEOUT, check(&window, start))
        .await
        .ok()
        .flatten();
    let Some(target) = target else {
        lock_unpoisoned(&window.state::<Recycler>()).finish(start, Instant::now(), false);
        return;
    };
    let main = window.clone();
    let _ = window.with_webview(move |platform| {
        let Some(view) = WebContent::new(&platform) else {
            return;
        };
        let ready = candidate(&main, view.idle_footprint()).as_ref() == Some(&target);
        if lock_unpoisoned(&main.state::<Recycler>()).finish(start, Instant::now(), ready) {
            main.state::<TerminateRecoveryGuard>()
                .prepare_recycle(target.page);
            view.reset();
        }
    });
}

pub(crate) fn install(app: &tauri::App) {
    app.manage(Mutex::new(Phase::Focused(None)));
    let handle = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(IDLE).await;
            let Some(window) = handle.get_webview_window("main") else {
                break;
            };
            tick(window).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native::test_support::{app, pin, url, window};

    #[test]
    fn only_continuous_blur_can_start_a_check() {
        let mut phase = Phase::Focused(None);
        let now = Instant::now();
        assert!(!phase.begin(now));
        phase.focus(false, now);
        phase.focus(true, now + IDLE / 2);
        phase.focus(false, now + IDLE);
        phase.focus(false, now + IDLE + IDLE / 2);
        let due = now + IDLE * 2;
        assert!(!phase.begin(due.checked_sub(Duration::from_millis(1)).unwrap()));
        assert!(phase.begin(due));
        assert!(!phase.begin(due + TIMEOUT / 2));
    }

    #[test]
    fn refocus_discards_even_a_successful_in_flight_answer() {
        let now = Instant::now();
        let mut phase = Phase::Waiting(now);
        assert!(phase.begin(now));
        phase.focus(true, now);
        assert!(!phase.finish(now, now, true));
        phase.focus(false, now);
        assert!(!phase.finish(now, now, true));
        assert!(!phase.begin(now + IDLE / 2));
        assert!(phase.begin(now + IDLE));
    }

    #[test]
    fn missing_late_and_negative_answers_never_recycle_or_consume_a_new_check() {
        let now = Instant::now();
        let mut phase = Phase::Waiting(now);
        assert!(phase.begin(now));
        let second = now + IDLE;
        assert!(phase.begin(second));
        assert!(!phase.finish(now, second, true));
        assert!(!phase.finish(second, second + TIMEOUT, true));
        let third = second + TIMEOUT + IDLE;
        assert!(phase.begin(third));
        assert!(!phase.finish(third, third, false));
        assert!(!phase.finish(third, third, true));
        assert!(phase.begin(third + IDLE));
    }

    #[test]
    fn cooldown_starts_at_reset_and_survives_focus_changes() {
        let now = Instant::now();
        let mut phase = Phase::Waiting(now);
        assert!(phase.begin(now));
        let reset = now + TIMEOUT / 2;
        assert!(phase.finish(now, reset, true));
        assert!(!phase.finish(now, reset, true));
        assert!(!phase.begin(reset + IDLE));
        phase.focus(true, reset + IDLE);
        phase.focus(false, reset + IDLE * 2);
        assert!(!phase.begin(now + COOLDOWN));
        assert!(phase.begin(reset + COOLDOWN));
    }

    #[test]
    fn only_a_stable_pinned_server_can_replace_the_measured_process() {
        let app = app();
        app.manage(TerminateRecoveryGuard::default());
        let root = "http://127.0.0.1:5173/";
        let live = "http://127.0.0.1:5173/?thread=abc#tail";
        let main = window(&app, live);
        let track = app.state::<CommittedPage>();
        let sample = Some((42, HIGH_WATER));
        let current = || candidate(&main, sample);
        track.set_committed(url(root));
        assert!(current().is_none());
        pin(&app, root);
        let target = current().unwrap();
        assert_eq!(target.page, url(live));
        assert!(candidate(&main, None).is_none());
        assert!(candidate(&main, Some((42, HIGH_WATER - 1))).is_none());
        assert!(candidate(&main, Some((43, HIGH_WATER))) != Some(target));

        let guard = app.state::<TerminateRecoveryGuard>();
        guard.mark_pending();
        assert!(current().is_none());
        guard.clear_pending();
        track.set_loading(url(live));
        assert!(current().is_none());
        track.clear();
        assert!(current().is_none());
        for denied in [
            "tauri://localhost/",
            "about:blank",
            "http://127.0.0.1:5173/?setup",
            "http://127.0.0.1:5174/",
            "https://other.test/",
        ] {
            track.set_committed(url(denied));
            assert!(current().is_none());
            track.set_committed(url(root));
            main.navigate(url(denied)).unwrap();
            assert!(current().is_none());
            main.navigate(url(live)).unwrap();
        }
        pin(&app, "https://other.test/");
        assert!(current().is_none());
    }

    #[test]
    fn recovery_restores_history_url_only_while_still_pinned() {
        let app = app();
        app.manage(TerminateRecoveryGuard::default());
        let main = window(&app, "about:blank");
        let page = url("http://127.0.0.1:5173/?thread=a%2Fb#tail");
        let guard = app.state::<TerminateRecoveryGuard>();
        let now = Instant::now();
        let recover = |time| {
            guard.mark_pending();
            assert!(crate::recovery::recover_terminated_webview_at(
                main.as_ref(),
                time,
                |_, _| unreachable!()
            ));
            guard.clear_pending();
        };

        pin(&app, "http://127.0.0.1:5173/");
        guard.prepare_recycle(page.clone());
        recover(now);
        assert_eq!(main.url().unwrap(), page);

        main.navigate(url("about:blank")).unwrap();
        recover(now + IDLE);
        assert_eq!(main.url().unwrap(), url("http://127.0.0.1:5173/"));

        main.navigate(url("about:blank")).unwrap();
        guard.prepare_recycle(page);
        pin(&app, "https://other.test/");
        recover(now + IDLE * 2);
        assert_eq!(main.url().unwrap(), url("https://other.test/"));
    }
}
