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
    deferred_generation: Option<u64>,
    next_generation: u64,
}

#[derive(Default)]
pub(crate) struct TerminateRecoveryGuard {
    inner: Mutex<TerminateRecoveryInner>,
}

impl TerminateRecoveryGuard {
    pub(crate) fn mark_pending(&self) {
        lock_unpoisoned(&self.inner).pending = true;
    }

    pub(crate) fn clear_pending(&self) {
        let mut inner = lock_unpoisoned(&self.inner);
        inner.pending = false;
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
}
