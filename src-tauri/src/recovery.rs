#![forbid(unsafe_code)]

use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{Manager, Runtime, Url};

use crate::{CommittedPage, ServerPin, home_url, lock_unpoisoned, native, navigation};

pub(crate) const TERMINATE_COOLDOWN: Duration = Duration::from_secs(5);
const TERMINATE_BURST_WINDOW: Duration = Duration::from_secs(60);
const TERMINATE_BURST_LIMIT: usize = 3;
const TERMINATE_DEFER_SLACK: Duration = Duration::from_millis(20);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RecoveryPermit {
    Now,
    Defer { delay: Duration, generation: u64 },
    Deny,
}

#[derive(Default)]
struct TerminateRecoveryInner {
    recent: Vec<Instant>,
    pending: bool,
    #[cfg(target_os = "macos")]
    recycle_target: Option<Url>,
    deferred_generation: Option<u64>,
    next_generation: u64,
}

#[derive(Default)]
pub(crate) struct TerminateRecoveryGuard {
    inner: Mutex<TerminateRecoveryInner>,
}

impl TerminateRecoveryGuard {
    #[cfg(target_os = "macos")]
    pub(crate) fn prepare_recycle(&self, page: Url) {
        lock_unpoisoned(&self.inner).recycle_target = Some(page);
    }

    pub(crate) fn mark_pending(&self) {
        lock_unpoisoned(&self.inner).pending = true;
    }

    pub(crate) fn clear_pending(&self) {
        let mut inner = lock_unpoisoned(&self.inner);
        inner.pending = false;
        #[cfg(target_os = "macos")]
        {
            inner.recycle_target = None;
        }
        inner.deferred_generation = None;
    }

    pub(crate) fn has_pending(&self) -> bool {
        lock_unpoisoned(&self.inner).pending
    }

    pub(crate) fn request_at(&self, now: Instant) -> RecoveryPermit {
        let mut inner = lock_unpoisoned(&self.inner);
        inner
            .recent
            .retain(|ts| now.saturating_duration_since(*ts) < TERMINATE_BURST_WINDOW);
        if !inner.pending {
            inner.deferred_generation = None;
            return RecoveryPermit::Deny;
        }
        if inner.recent.len() >= TERMINATE_BURST_LIMIT {
            inner.deferred_generation = None;
            return RecoveryPermit::Deny;
        }
        if let Some(&last) = inner.recent.last() {
            let elapsed = now.saturating_duration_since(last);
            if elapsed < TERMINATE_COOLDOWN {
                if inner.deferred_generation.is_some() {
                    return RecoveryPermit::Deny;
                }
                inner.next_generation = inner.next_generation.wrapping_add(1);
                let generation = inner.next_generation;
                inner.deferred_generation = Some(generation);
                return RecoveryPermit::Defer {
                    delay: TERMINATE_COOLDOWN.saturating_sub(elapsed),
                    generation,
                };
            }
        }
        inner.recent.push(now);
        inner.deferred_generation = None;
        RecoveryPermit::Now
    }

    pub(crate) fn take_deferred(&self, generation: u64) -> bool {
        let mut inner = lock_unpoisoned(&self.inner);
        if !inner.pending || inner.deferred_generation != Some(generation) {
            return false;
        }
        inner.deferred_generation = None;
        true
    }
}

pub(crate) fn is_trusted_recovery_commit(
    url: &Url,
    pinned: Option<&Url>,
    home: &Url,
    dev: bool,
) -> bool {
    url.as_str() != "about:blank"
        && (native::caller_allowed(url, pinned, home, dev) || navigation::same_origin(url, home))
}

#[derive(Debug, PartialEq, Eq)]
enum TerminateAction {
    Reload,
    Navigate(Url),
    Ignore,
}

fn terminate_recovery_action(
    page: Option<&Url>,
    pinned: Option<&Url>,
    home: &Url,
    dev: bool,
) -> TerminateAction {
    match page {
        Some(url) if native::caller_allowed(url, pinned, home, dev) => TerminateAction::Reload,
        Some(url) if navigation::same_origin(url, home) => TerminateAction::Navigate(url.clone()),
        None => pinned.map_or_else(
            || TerminateAction::Navigate(home.clone()),
            |server| TerminateAction::Navigate(server.clone()),
        ),
        Some(url) if url.as_str() == "about:blank" => pinned.map_or_else(
            || TerminateAction::Navigate(home.clone()),
            |server| TerminateAction::Navigate(server.clone()),
        ),
        Some(_) => TerminateAction::Ignore,
    }
}

pub(crate) fn recover_terminated_webview_at<R: Runtime>(
    webview: &tauri::Webview<R>,
    now: Instant,
    schedule_deferred: impl FnOnce(Duration, u64),
) -> bool {
    let page = webview.url().ok();
    let pinned = lock_unpoisoned(&webview.state::<ServerPin>().0).clone();
    let home = home_url(webview.config());
    let action = terminate_recovery_action(page.as_ref(), pinned.as_ref(), &home, tauri::is_dev());
    let guard = webview.state::<TerminateRecoveryGuard>();
    if matches!(action, TerminateAction::Ignore) {
        guard.clear_pending();
        return false;
    }
    #[cfg(target_os = "macos")]
    let action = match lock_unpoisoned(&guard.inner).recycle_target.as_ref() {
        Some(target)
            if native::caller_allowed(target, pinned.as_ref(), &home, false)
                && page
                    .as_ref()
                    .is_none_or(|url| url.as_str() == "about:blank" || url == target) =>
        {
            TerminateAction::Navigate(target.clone())
        }
        _ => action,
    };
    match guard.request_at(now) {
        RecoveryPermit::Now => match action {
            TerminateAction::Reload => webview.reload().is_ok(),
            TerminateAction::Navigate(target) => webview.navigate(target).is_ok(),
            TerminateAction::Ignore => false,
        },
        RecoveryPermit::Defer { delay, generation } => {
            schedule_deferred(delay, generation);
            false
        }
        RecoveryPermit::Deny => false,
    }
}

pub(crate) fn schedule_deferred_recovery(
    webview: &tauri::Webview,
    delay: Duration,
    generation: u64,
) {
    let webview = webview.clone();
    tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(delay + TERMINATE_DEFER_SLACK);
        if webview
            .state::<TerminateRecoveryGuard>()
            .take_deferred(generation)
        {
            let _ = recover_terminated_webview(&webview);
        }
    });
}

pub(crate) fn recover_terminated_webview(webview: &tauri::Webview) -> bool {
    recover_terminated_webview_at(webview, Instant::now(), |delay, generation| {
        schedule_deferred_recovery(webview, delay, generation);
    })
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub(crate) fn handle_web_content_process_terminate(webview: &tauri::Webview) {
    if webview.label() != "main" {
        return;
    }
    webview.state::<CommittedPage>().clear();
    webview.state::<TerminateRecoveryGuard>().mark_pending();
    let webview = webview.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = recover_terminated_webview(&webview);
    });
}

#[cfg(test)]
mod tests {
    use super::{
        RecoveryPermit, TERMINATE_BURST_WINDOW, TERMINATE_COOLDOWN, TerminateAction,
        TerminateRecoveryGuard, is_trusted_recovery_commit, terminate_recovery_action,
    };
    use std::time::{Duration, Instant};
    use tauri::Url;

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    #[test]
    fn terminate_recovery_enforces_server_pin_and_recovers_blank_or_lost_urls() {
        let home = url("tauri://localhost");
        let setup_home = url("tauri://localhost/?setup");
        let dev_home = url("http://127.0.0.1:5174/");
        let server = url("https://mac.tail1234.ts.net:5173");
        let thread = url("https://mac.tail1234.ts.net:5173/?thread=abc");
        let foreign = url("https://evil.example/phish");
        let blank = url("about:blank");

        assert_eq!(
            terminate_recovery_action(Some(&thread), Some(&server), &home, false),
            TerminateAction::Reload
        );
        assert_eq!(
            terminate_recovery_action(Some(&dev_home), None, &dev_home, true),
            TerminateAction::Reload
        );
        assert_eq!(
            terminate_recovery_action(Some(&home), None, &home, false),
            TerminateAction::Navigate(home.clone())
        );
        assert_eq!(
            terminate_recovery_action(Some(&setup_home), None, &home, false),
            TerminateAction::Navigate(setup_home)
        );
        assert_eq!(
            terminate_recovery_action(None, Some(&server), &home, false),
            TerminateAction::Navigate(server.clone())
        );
        assert_eq!(
            terminate_recovery_action(Some(&blank), Some(&server), &home, false),
            TerminateAction::Navigate(server.clone())
        );
        assert_eq!(
            terminate_recovery_action(None, None, &home, false),
            TerminateAction::Navigate(home.clone())
        );
        assert_eq!(
            terminate_recovery_action(Some(&blank), None, &home, false),
            TerminateAction::Navigate(home.clone())
        );
        assert_eq!(
            terminate_recovery_action(Some(&foreign), Some(&server), &home, false),
            TerminateAction::Ignore
        );
        assert_eq!(
            terminate_recovery_action(Some(&thread), None, &home, false),
            TerminateAction::Ignore
        );
    }

    #[test]
    fn terminate_recovery_guard_coalesces_deferred_retries_and_breaks_crash_loops() {
        let guard = TerminateRecoveryGuard::default();
        let t0 = Instant::now();
        assert!(!guard.has_pending());
        assert_eq!(guard.request_at(t0), RecoveryPermit::Deny);

        guard.mark_pending();
        assert!(guard.has_pending());
        assert_eq!(guard.request_at(t0), RecoveryPermit::Now);
        assert!(guard.has_pending());

        assert_eq!(
            guard.request_at(t0 + Duration::from_secs(2)),
            RecoveryPermit::Defer {
                delay: Duration::from_secs(3),
                generation: 1,
            }
        );
        assert_eq!(
            guard.request_at(t0 + Duration::from_secs(3)),
            RecoveryPermit::Deny
        );
        assert!(guard.take_deferred(1));
        assert!(!guard.take_deferred(1));

        assert_eq!(
            guard.request_at(t0 + TERMINATE_COOLDOWN),
            RecoveryPermit::Now
        );
        assert_eq!(
            guard.request_at(t0 + TERMINATE_COOLDOWN * 2),
            RecoveryPermit::Now
        );
        assert_eq!(
            guard.request_at(t0 + TERMINATE_COOLDOWN * 2 + Duration::from_secs(1)),
            RecoveryPermit::Deny
        );
        assert_eq!(
            guard.request_at(t0 + TERMINATE_COOLDOWN * 3),
            RecoveryPermit::Deny
        );
        assert_eq!(
            guard.request_at(t0 + TERMINATE_BURST_WINDOW),
            RecoveryPermit::Now
        );

        assert_eq!(
            guard.request_at(t0 + TERMINATE_BURST_WINDOW * 2),
            RecoveryPermit::Now
        );
        assert_eq!(
            guard.request_at(t0 + TERMINATE_BURST_WINDOW * 2 + Duration::from_secs(1)),
            RecoveryPermit::Defer {
                delay: Duration::from_secs(4),
                generation: 2,
            }
        );
        guard.clear_pending();
        assert!(!guard.has_pending());
        assert!(!guard.take_deferred(2));

        guard.mark_pending();
        assert_eq!(
            guard.request_at(t0 + TERMINATE_BURST_WINDOW * 3),
            RecoveryPermit::Now
        );
        assert_eq!(
            guard.request_at(t0 + TERMINATE_BURST_WINDOW * 3 + Duration::from_secs(1)),
            RecoveryPermit::Defer {
                delay: Duration::from_secs(4),
                generation: 3,
            }
        );
        assert_eq!(
            guard.request_at(t0 + TERMINATE_BURST_WINDOW * 3 + TERMINATE_COOLDOWN),
            RecoveryPermit::Now
        );
        assert!(!guard.take_deferred(3));
    }

    #[test]
    fn trusted_recovery_commit_clears_only_on_authorized_non_blank_documents() {
        let home = url("tauri://localhost/");
        let server = url("https://mac.tail1234.ts.net:5173/");
        let foreign = url("https://evil.example/");
        let blank = url("about:blank");

        assert!(is_trusted_recovery_commit(
            &server,
            Some(&server),
            &home,
            false
        ));
        assert!(is_trusted_recovery_commit(&home, None, &home, false));
        assert!(!is_trusted_recovery_commit(
            &blank,
            Some(&server),
            &home,
            false
        ));
        assert!(!is_trusted_recovery_commit(
            &foreign,
            Some(&server),
            &home,
            false
        ));
        assert!(!is_trusted_recovery_commit(&server, None, &home, false));
    }

    #[test]
    fn fuzz_terminate_recovery_guard_state_machine() {
        let mut rng = crate::tests::FuzzRng::new(0x5265_636f_7665_0001);
        let (mut now_permits, mut defer_permits, mut deny_permits, mut taken_deferred) =
            (0usize, 0usize, 0usize, 0usize);

        for _ in 0..25 {
            let guard = TerminateRecoveryGuard::default();
            let mut now = Instant::now();
            let mut pending = false;
            let mut recent: Vec<Instant> = Vec::new();
            let mut deferred_gen: Option<u64> = None;
            let mut highest_gen = 0u64;

            for _ in 0..50 {
                now += Duration::from_millis(u64::from(rng.next_u8()) * 120);
                match rng.next_usize(6) {
                    0 => {
                        guard.mark_pending();
                        pending = true;
                        assert!(guard.has_pending());
                    }
                    1 => {
                        guard.clear_pending();
                        guard.clear_pending();
                        pending = false;
                        assert!(!guard.has_pending());
                        if let Some(old) = deferred_gen.take() {
                            assert!(!guard.take_deferred(old));
                        }
                    }
                    2..=4 => {
                        recent.retain(|ts| {
                            now.saturating_duration_since(*ts) < TERMINATE_BURST_WINDOW
                        });
                        let permit = guard.request_at(now);
                        if !pending || recent.len() >= super::TERMINATE_BURST_LIMIT {
                            assert_eq!(permit, RecoveryPermit::Deny);
                            deferred_gen = None;
                            deny_permits += 1;
                        } else if let Some(&last) = recent.last()
                            && now.saturating_duration_since(last) < TERMINATE_COOLDOWN
                        {
                            let elapsed = now.saturating_duration_since(last);
                            if deferred_gen.is_some() {
                                assert_eq!(permit, RecoveryPermit::Deny);
                                deny_permits += 1;
                            } else {
                                assert!(
                                    matches!(permit, RecoveryPermit::Defer { .. }),
                                    "expected Defer, got {permit:?}"
                                );
                                if let RecoveryPermit::Defer { delay, generation } = permit {
                                    assert_eq!(delay, TERMINATE_COOLDOWN.saturating_sub(elapsed));
                                    assert!(delay > Duration::ZERO && delay <= TERMINATE_COOLDOWN);
                                    assert!(generation > highest_gen);
                                    highest_gen = generation;
                                    deferred_gen = Some(generation);
                                    defer_permits += 1;
                                }
                            }
                        } else {
                            assert_eq!(permit, RecoveryPermit::Now);
                            if let Some(old) = deferred_gen.take() {
                                assert!(!guard.take_deferred(old));
                            }
                            recent.push(now);
                            now_permits += 1;
                        }
                    }
                    _ => {
                        let target = if rng.next_bool() {
                            deferred_gen.unwrap_or(highest_gen.saturating_add(1))
                        } else {
                            highest_gen.saturating_sub(1)
                        };
                        let ok = guard.take_deferred(target);
                        if pending && deferred_gen == Some(target) {
                            assert!(ok);
                            assert!(!guard.take_deferred(target));
                            deferred_gen = None;
                            taken_deferred += 1;
                        } else {
                            assert!(!ok);
                        }
                    }
                }
            }
        }

        assert!(now_permits > 0 && defer_permits > 0 && deny_permits > 0 && taken_deferred > 0);
    }

    #[test]
    fn fuzz_terminate_recovery_action_and_commit() {
        let mut rng = crate::tests::FuzzRng::new(0x5265_636f_7665_0002);
        let urls = [
            "http://127.0.0.1:5173/",
            "http://127.0.0.1:5173/thread/1",
            "http://[::1]:5173/",
            "https://evil.example/",
            "about:blank",
            "about:blank#hash",
            "about:srcdoc",
            "tauri://localhost/",
            "data:text/html,hi",
        ];
        for _ in 0..400 {
            let page = if rng.next_usize(5) == 0 {
                None
            } else {
                Some(url(rng.choose(&urls)))
            };
            let pinned = if rng.next_usize(4) == 0 {
                None
            } else {
                Some(url(rng.choose(&urls)))
            };
            let home = url(rng.choose(&urls));
            let dev = rng.next_bool();
            let action = terminate_recovery_action(page.as_ref(), pinned.as_ref(), &home, dev);
            match action {
                TerminateAction::Reload => {
                    let p = page.as_ref().expect("Reload requires current page");
                    assert!(crate::native::caller_allowed(
                        p,
                        pinned.as_ref(),
                        &home,
                        dev
                    ));
                }
                TerminateAction::Navigate(target) => {
                    assert!(
                        pinned.as_ref().is_some_and(|pin| pin == &target)
                            || target == home
                            || page.as_ref().is_some_and(
                                |p| p == &target && crate::navigation::same_origin(p, &home)
                            )
                    );
                }
                TerminateAction::Ignore => {}
            }
            if let Some(ref p) = page {
                let trusted = is_trusted_recovery_commit(p, pinned.as_ref(), &home, dev);
                if p.as_str() == "about:blank"
                    || (!crate::native::caller_allowed(p, pinned.as_ref(), &home, dev)
                        && !crate::navigation::same_origin(p, &home))
                {
                    assert!(!trusted);
                }
            }
        }
    }
}
