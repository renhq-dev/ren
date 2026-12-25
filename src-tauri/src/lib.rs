mod capability;
#[cfg(any(target_os = "ios", test))]
mod keyboard;
mod native;
mod navigation;
#[cfg(any(target_os = "ios", test))]
mod network;
mod probe;
#[cfg(target_os = "macos")]
mod runtime;
#[cfg(any(target_os = "ios", test))]
mod trackpad;
#[cfg(target_os = "macos")]
mod vibrancy;

#[cfg(any(target_os = "macos", test))]
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use navigation::Navigation;
use tauri::utils::config::WindowConfig;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, Runtime, Url, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

const PLATFORM: &str = if cfg!(target_os = "ios") {
    "ios"
} else {
    "macos"
};

#[cfg(any(target_os = "macos", target_os = "ios", test))]
pub(crate) const SHELL_BG_RGB: (f64, f64, f64) = (13.0 / 255.0, 17.0 / 255.0, 22.0 / 255.0);

#[cfg(any(target_os = "macos", test))]
struct FullscreenSync {
    known: AtomicBool,
    fullscreen: AtomicBool,
}

#[cfg(any(target_os = "macos", test))]
impl FullscreenSync {
    fn new() -> Self {
        Self {
            known: AtomicBool::new(false),
            fullscreen: AtomicBool::new(false),
        }
    }

    fn should_sync(&self, next: bool, force: bool) -> bool {
        let was_known = self.known.swap(true, Ordering::AcqRel);
        let prev = self.fullscreen.swap(next, Ordering::AcqRel);
        force || !was_known || prev != next
    }
}

#[cfg(any(target_os = "ios", test))]
const FOREGROUND_WAKE_DEDUP: Duration = Duration::from_millis(500);

#[cfg(any(target_os = "ios", test))]
#[derive(Default)]
struct ForegroundWakeInner {
    last_wake: Option<Instant>,
    in_flight: bool,
}

#[cfg(any(target_os = "ios", test))]
#[derive(Default)]
struct ForegroundWakeGate {
    inner: Mutex<ForegroundWakeInner>,
}

#[cfg(any(target_os = "ios", test))]
impl ForegroundWakeGate {
    fn try_wake_at(&self, now: Instant, dispatch: impl FnOnce() -> bool) -> bool {
        {
            let mut inner = lock_unpoisoned(&self.inner);
            if inner.in_flight
                || inner
                    .last_wake
                    .is_some_and(|prev| now.saturating_duration_since(prev) < FOREGROUND_WAKE_DEDUP)
            {
                return false;
            }
            inner.in_flight = true;
        }
        let dispatched = dispatch();
        let mut inner = lock_unpoisoned(&self.inner);
        inner.in_flight = false;
        if dispatched {
            inner.last_wake = Some(now);
        }
        dispatched
    }
}

#[derive(Default)]
struct PageTrack {
    committed: Option<Url>,
    loading: Option<Url>,
}

#[derive(Default)]
pub(crate) struct CommittedPage(Mutex<PageTrack>);

impl CommittedPage {
    pub(crate) fn set_loading(&self, url: Url) {
        lock_unpoisoned(&self.0).loading = Some(url);
    }

    pub(crate) fn set_committed(&self, url: Url) {
        let mut track = lock_unpoisoned(&self.0);
        track.committed = Some(url);
        track.loading = None;
    }

    #[cfg(any(target_os = "macos", target_os = "ios", test))]
    pub(crate) fn clear(&self) {
        let mut track = lock_unpoisoned(&self.0);
        track.committed = None;
        track.loading = None;
    }

    pub(crate) fn committed(&self) -> Option<Url> {
        lock_unpoisoned(&self.0).committed.clone()
    }

    #[cfg(any(target_os = "ios", test))]
    pub(crate) fn snapshot(&self) -> (Option<Url>, Option<Url>) {
        let track = lock_unpoisoned(&self.0);
        (track.committed.clone(), track.loading.clone())
    }
}

#[cfg(any(target_os = "macos", target_os = "ios", test))]
const TERMINATE_COOLDOWN: Duration = Duration::from_secs(5);
#[cfg(any(target_os = "macos", target_os = "ios", test))]
const TERMINATE_BURST_WINDOW: Duration = Duration::from_secs(60);
#[cfg(any(target_os = "macos", target_os = "ios", test))]
const TERMINATE_BURST_LIMIT: usize = 3;
#[cfg(any(target_os = "macos", target_os = "ios"))]
const TERMINATE_DEFER_SLACK: Duration = Duration::from_millis(20);

#[cfg(any(target_os = "macos", target_os = "ios", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RecoveryPermit {
    Now,
    Defer { delay: Duration, generation: u64 },
    Deny,
}

#[cfg(any(target_os = "macos", target_os = "ios", test))]
#[derive(Default)]
struct TerminateRecoveryInner {
    recent: Vec<Instant>,
    pending: bool,
    deferred_generation: Option<u64>,
    next_generation: u64,
}

#[cfg(any(target_os = "macos", target_os = "ios", test))]
#[derive(Default)]
struct TerminateRecoveryGuard {
    inner: Mutex<TerminateRecoveryInner>,
}

#[cfg(any(target_os = "macos", target_os = "ios", test))]
impl TerminateRecoveryGuard {
    fn mark_pending(&self) {
        lock_unpoisoned(&self.inner).pending = true;
    }

    fn clear_pending(&self) {
        let mut inner = lock_unpoisoned(&self.inner);
        inner.pending = false;
        inner.deferred_generation = None;
    }

    fn has_pending(&self) -> bool {
        lock_unpoisoned(&self.inner).pending
    }

    fn request_at(&self, now: Instant) -> RecoveryPermit {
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

    fn take_deferred(&self, generation: u64) -> bool {
        let mut inner = lock_unpoisoned(&self.inner);
        if !inner.pending || inner.deferred_generation != Some(generation) {
            return false;
        }
        inner.deferred_generation = None;
        true
    }
}

#[cfg(any(target_os = "macos", target_os = "ios", test))]
fn is_trusted_recovery_commit(url: &Url, pinned: Option<&Url>, home: &Url, dev: bool) -> bool {
    url.as_str() != "about:blank"
        && (native::caller_allowed(url, pinned, home, dev) || navigation::same_origin(url, home))
}

#[cfg(any(target_os = "macos", target_os = "ios", test))]
#[derive(Debug, PartialEq, Eq)]
enum TerminateAction {
    Reload,
    Navigate(Url),
    Ignore,
}

#[cfg(any(target_os = "macos", target_os = "ios", test))]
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

#[cfg(any(target_os = "macos", target_os = "ios", test))]
fn recover_terminated_webview_at<R: Runtime>(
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

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn schedule_deferred_recovery(webview: &tauri::Webview, delay: Duration, generation: u64) {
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

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn recover_terminated_webview(webview: &tauri::Webview) -> bool {
    recover_terminated_webview_at(webview, Instant::now(), |delay, generation| {
        schedule_deferred_recovery(webview, delay, generation);
    })
}

#[cfg(any(target_os = "ios", test))]
fn dispatch_ios_wake_at<R: Runtime>(
    app: &AppHandle<R>,
    reason: navigation::NativeWakeReason,
    now: Instant,
    schedule_deferred: impl FnOnce(&tauri::Webview<R>, Duration, u64),
) -> bool {
    if app.state::<TerminateRecoveryGuard>().has_pending() {
        return app.get_webview_window("main").is_some_and(|window| {
            let webview = window.as_ref();
            recover_terminated_webview_at(webview, now, |delay, generation| {
                schedule_deferred(webview, delay, generation);
            })
        });
    }
    native::notify_native_wake(app, reason)
}

#[cfg(target_os = "ios")]
fn dispatch_ios_wake(app: &AppHandle, reason: navigation::NativeWakeReason) -> bool {
    dispatch_ios_wake_at(app, reason, Instant::now(), schedule_deferred_recovery)
}

fn home_url(config: &tauri::Config) -> Url {
    match &config.build.dev_url {
        Some(url) if tauri::is_dev() => url.clone(),
        _ => Url::parse("tauri://localhost").expect("valid app url"),
    }
}

pub(crate) fn lock_unpoisoned<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Default)]
struct ServerPin(Mutex<Option<Url>>);

impl ServerPin {
    fn set<R: Runtime>(&self, app: &AppHandle<R>, server: &str) -> Result<(), String> {
        let url = Url::parse(server).map_err(|_| format!("{server} isn't a valid address."))?;
        capability::grant_server(app, &url)?;
        *lock_unpoisoned(&self.0) = Some(url);
        Ok(())
    }
}

fn open_outside(app: &AppHandle, url: Url) {
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    });
}

#[tauri::command]
async fn probe_server<R: Runtime>(
    app: AppHandle<R>,
    url: String,
    pin: tauri::State<'_, ServerPin>,
) -> Result<(), String> {
    probe::probe(&url, Duration::from_secs(8)).await?;
    pin.set(&app, &url)
}

#[cfg(target_os = "macos")]
#[tauri::command]
async fn local_server(
    app: AppHandle,
    runtime: tauri::State<'_, Arc<runtime::Runtime>>,
    pin: tauri::State<'_, ServerPin>,
) -> Result<String, String> {
    let runtime = runtime.inner().clone();
    let server = tauri::async_runtime::spawn_blocking(move || runtime.ensure())
        .await
        .map_err(|err| err.to_string())??;
    pin.set(&app, &server)?;
    Ok(server)
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
async fn local_server() -> Result<String, String> {
    Err("ren only attaches to a local server on macOS.".into())
}

fn main_window_config(window: WindowConfig) -> WindowConfig {
    if cfg!(target_os = "macos") {
        WindowConfig {
            background_color: None,
            ..window
        }
    } else {
        window
    }
}

fn handle_page_load(
    handle: &AppHandle,
    window: &tauri::WebviewWindow,
    payload: &tauri::webview::PageLoadPayload<'_>,
    #[cfg(target_os = "macos")] fullscreen_sync: &FullscreenSync,
) {
    #[cfg(not(target_os = "macos"))]
    let _ = window;
    match payload.event() {
        PageLoadEvent::Started => {
            let url = payload.url();
            handle.state::<CommittedPage>().set_loading(url.clone());
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            {
                let pinned = lock_unpoisoned(&handle.state::<ServerPin>().0).clone();
                if is_trusted_recovery_commit(
                    url,
                    pinned.as_ref(),
                    &home_url(handle.config()),
                    tauri::is_dev(),
                ) {
                    handle.state::<TerminateRecoveryGuard>().clear_pending();
                }
            }
        }
        PageLoadEvent::Finished => {
            let url = payload.url();
            handle.state::<CommittedPage>().set_committed(url.clone());
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            {
                let pinned = lock_unpoisoned(&handle.state::<ServerPin>().0).clone();
                if is_trusted_recovery_commit(
                    url,
                    pinned.as_ref(),
                    &home_url(handle.config()),
                    tauri::is_dev(),
                ) {
                    handle.state::<TerminateRecoveryGuard>().clear_pending();
                }
            }
            #[cfg(target_os = "macos")]
            sync_fullscreen(window, fullscreen_sync, true);
            #[cfg(target_os = "macos")]
            sync_window_active(window);
            #[cfg(target_os = "macos")]
            vibrancy::sync(window);
        }
    }
}

fn create_main_window(app: &tauri::App) -> tauri::Result<()> {
    let config = main_window_config(
        app.config()
            .app
            .windows
            .iter()
            .find(|window| window.label == "main")
            .cloned()
            .expect("main window config"),
    );
    let home = home_url(app.config());
    #[cfg(target_os = "macos")]
    let fullscreen_sync = Arc::new(FullscreenSync::new());
    let builder = WebviewWindowBuilder::from_config(app.handle(), &config)?
        .initialization_script(navigation::shell_script(
            PLATFORM,
            &home,
            native::SHELL_COMMANDS,
        ))
        .on_page_load({
            let handle = app.handle().clone();
            #[cfg(target_os = "macos")]
            let fullscreen_sync = fullscreen_sync.clone();
            move |window, payload| {
                handle_page_load(
                    &handle,
                    &window,
                    &payload,
                    #[cfg(target_os = "macos")]
                    &fullscreen_sync,
                );
            }
        })
        .on_navigation({
            let handle = app.handle().clone();
            move |url| {
                let pin = handle.state::<ServerPin>();
                let mut pinned = lock_unpoisoned(&pin.0);
                match navigation::decide(pinned.as_ref(), url, &home) {
                    Navigation::Allow => true,
                    Navigation::Home => {
                        *pinned = None;
                        true
                    }
                    Navigation::Open(target) => {
                        open_outside(&handle, target);
                        false
                    }
                    Navigation::Deny => {
                        let committed = handle.state::<CommittedPage>().committed();
                        if navigation::blocks_setup(committed.as_ref(), url, &home) {
                            *pinned = None;
                            let _ = handle.emit_to("main", "navigation-blocked", url.as_str());
                        }
                        false
                    }
                }
            }
        });
    #[cfg(desktop)]
    let builder = builder.visible(false);
    #[cfg(target_os = "macos")]
    let builder = builder.transparent(true).effects(vibrancy::effects());
    #[cfg(target_os = "macos")]
    let builder = match vibrancy::seed_script() {
        Some(script) => builder.initialization_script(script),
        None => builder,
    };
    #[cfg(target_os = "ios")]
    let builder = builder.with_input_accessory_view_builder(|_| None);
    #[cfg(desktop)]
    let builder = builder.on_download(|_, _| true).on_new_window({
        let handle = app.handle().clone();
        move |url, _| {
            if let Some(target) = navigation::external(&url) {
                open_outside(&handle, target);
            }
            tauri::webview::NewWindowResponse::Deny
        }
    });
    let window = builder.build()?;
    attach_window_handlers(
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        app,
        &window,
        #[cfg(target_os = "macos")]
        fullscreen_sync,
    )
}

fn attach_window_handlers(
    #[cfg(any(target_os = "macos", target_os = "ios"))] app: &tauri::App,
    window: &tauri::WebviewWindow,
    #[cfg(target_os = "macos")] fullscreen_sync: Arc<FullscreenSync>,
) -> tauri::Result<()> {
    #[cfg(desktop)]
    window.run_on_main_thread({
        let window = window.clone();
        move || {
            #[cfg(target_os = "macos")]
            vibrancy::install(&window, window.is_fullscreen().unwrap_or(false));
            let _ = window.show();
            let _ = window.set_focus();
        }
    })?;
    #[cfg(target_os = "ios")]
    window.with_webview(prepare_webview)?;
    #[cfg(target_os = "ios")]
    window.with_webview(keyboard::observe)?;
    #[cfg(target_os = "ios")]
    window.with_webview(trackpad::observe)?;
    #[cfg(target_os = "ios")]
    window.on_window_event({
        let handle = app.handle().clone();
        let gate = Arc::new(ForegroundWakeGate::default());
        move |event| {
            if matches!(
                event,
                tauri::WindowEvent::Resumed | tauri::WindowEvent::Focused(true)
            ) {
                let handle = handle.clone();
                let gate = gate.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    gate.try_wake_at(Instant::now(), || {
                        dispatch_ios_wake(&handle, navigation::NativeWakeReason::Foreground)
                    });
                });
            }
        }
    });
    #[cfg(target_os = "macos")]
    if let Some(mtm) = objc2::MainThreadMarker::new() {
        app.manage(vibrancy::observe(window.clone(), mtm));
    }
    #[cfg(target_os = "macos")]
    window.on_window_event({
        let window = window.clone();
        move |event| match event {
            tauri::WindowEvent::Resized(_) => sync_fullscreen(&window, &fullscreen_sync, false),
            tauri::WindowEvent::Focused(active) => {
                let _ = window.eval(navigation::window_active_script(*active));
                if *active {
                    let app = window.app_handle();
                    if app.state::<TerminateRecoveryGuard>().has_pending()
                        && let Some(main) = app.get_webview_window("main")
                    {
                        tauri::async_runtime::spawn_blocking(move || {
                            let _ = recover_terminated_webview(main.as_ref());
                        });
                    }
                    trigger_background_update_check(app);
                }
            }
            _ => {}
        }
    });
    #[cfg(not(any(desktop, target_os = "ios")))]
    let _ = window;
    Ok(())
}

#[cfg(target_os = "macos")]
fn sync_fullscreen(window: &tauri::WebviewWindow, state: &FullscreenSync, force: bool) {
    if let Ok(fullscreen) = window.is_fullscreen()
        && state.should_sync(fullscreen, force)
    {
        vibrancy::sync_wash(window, fullscreen);
        let _ = window.eval(navigation::fullscreen_script(fullscreen));
    }
}

#[cfg(target_os = "macos")]
fn sync_window_active(window: &tauri::WebviewWindow) {
    if let Ok(active) = window.is_focused() {
        let _ = window.eval(navigation::window_active_script(active));
    }
}

#[cfg(any(target_os = "ios", test))]
fn chrome_bg_rgb(is_pad: bool) -> (f64, f64, f64) {
    if is_pad {
        SHELL_BG_RGB
    } else {
        (21.0 / 255.0, 26.0 / 255.0, 32.0 / 255.0)
    }
}

#[cfg(target_os = "ios")]
fn prepare_webview(webview: tauri::webview::PlatformWebview) {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObjectProtocol};
    use objc2::{MainThreadMarker, msg_send, sel};
    use objc2_ui_kit::{
        UIColor, UIDevice, UIScrollView, UIScrollViewContentInsetAdjustmentBehavior,
        UIUserInterfaceIdiom, UIView,
    };
    let Some(view) = (unsafe { webview.inner().cast::<UIView>().as_ref() }) else {
        return;
    };
    let is_pad = MainThreadMarker::new().is_some_and(|mtm| {
        UIDevice::currentDevice(mtm).userInterfaceIdiom() == UIUserInterfaceIdiom::Pad
    });
    let (red, green, blue) = chrome_bg_rgb(is_pad);
    let bg = UIColor::colorWithRed_green_blue_alpha(red, green, blue, 1.0);
    if let Some(window) = view.window() {
        window.setBackgroundColor(Some(&bg));
    }
    if view.respondsToSelector(sel!(setUnderPageBackgroundColor:)) {
        let _: () = unsafe { msg_send![view, setUnderPageBackgroundColor: &*bg] };
    }
    let scroll_view: Retained<UIScrollView> = unsafe { msg_send![view, scrollView] };
    scroll_view
        .setContentInsetAdjustmentBehavior(UIScrollViewContentInsetAdjustmentBehavior::Never);
    let top: Option<Retained<AnyObject>> = if scroll_view.respondsToSelector(sel!(topEdgeEffect)) {
        unsafe { msg_send![&*scroll_view, topEdgeEffect] }
    } else {
        None
    };
    let bottom: Option<Retained<AnyObject>> =
        if scroll_view.respondsToSelector(sel!(bottomEdgeEffect)) {
            unsafe { msg_send![&*scroll_view, bottomEdgeEffect] }
        } else {
            None
        };
    for effect in [top, bottom].into_iter().flatten() {
        let hideable: bool = unsafe { msg_send![&*effect, respondsToSelector: sel!(setHidden:)] };
        if hideable {
            let _: () = unsafe { msg_send![&*effect, setHidden: true] };
        }
    }
}

#[cfg(desktop)]
fn window_state() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri_plugin_window_state::StateFlags;
    tauri_plugin_window_state::Builder::new()
        .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
        .build()
}

#[cfg(desktop)]
fn trigger_background_update_check(app: &AppHandle) {
    if tauri::is_dev() || native::is_update_check_disabled() {
        return;
    }
    if !app
        .state::<native::NativeUpdateState>()
        .is_background_check_due()
    {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = native::run_background_native_update_check(&app).await;
    });
}

#[cfg(desktop)]
fn check_for_updates(app: &AppHandle) {
    if tauri::is_dev() || native::is_update_check_disabled() {
        return;
    }
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("ren-update-poll".into())
        .spawn(move || {
            loop {
                trigger_background_update_check(&app);
                std::thread::sleep(native::BACKGROUND_POLL_INTERVAL);
            }
        });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(ServerPin::default())
        .manage(CommittedPage::default())
        .manage(capability::ServerGrants::default())
        .manage(native::NativeUpdateState::default());
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(window_state())
        .plugin(tauri_plugin_dialog::init());
    #[cfg(target_os = "ios")]
    let builder = builder.plugin(tauri_plugin_haptics::init());
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let builder = builder
        .manage(TerminateRecoveryGuard::default())
        .on_web_content_process_terminate(|webview| {
            if webview.label() != "main" {
                return;
            }
            webview.state::<CommittedPage>().clear();
            webview.state::<TerminateRecoveryGuard>().mark_pending();
            let webview = webview.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let _ = recover_terminated_webview(&webview);
            });
        });
    #[cfg(target_os = "macos")]
    let builder = builder.manage(Arc::new(runtime::Runtime::new(runtime::Paths::standard())));
    let app = builder
        .invoke_handler(tauri::generate_handler![
            probe_server,
            local_server,
            native::pick_directory,
            native::clipboard_read,
            native::clipboard_write,
            native::haptic_tap,
            native::save_media,
            native::native_update_status,
            native::check_native_update,
            native::relaunch_app
        ])
        .setup(|app| {
            create_main_window(app)?;
            #[cfg(desktop)]
            check_for_updates(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building ren");
    #[cfg(target_os = "ios")]
    let mut wake_target = Some(Arc::new(app.handle().clone()));
    #[cfg(target_os = "ios")]
    if let Some(target) = wake_target.as_ref() {
        let weak_app = Arc::downgrade(target);
        if let Some(monitor) = network::observe(move || {
            if let Some(handle) = weak_app.upgrade() {
                let _ = dispatch_ios_wake(&handle, navigation::NativeWakeReason::Network);
            }
        }) {
            app.manage(monitor);
        }
    }
    app.run(move |_handle, event| {
        #[cfg(target_os = "ios")]
        if matches!(event, tauri::RunEvent::Exit) {
            let _ = wake_target.take();
        }
        #[cfg(not(target_os = "ios"))]
        let _ = event;
    });
}

#[cfg(test)]
mod tests {
    use super::{
        FOREGROUND_WAKE_DEDUP, ForegroundWakeGate, FullscreenSync, RecoveryPermit,
        TERMINATE_BURST_WINDOW, TERMINATE_COOLDOWN, TerminateAction, TerminateRecoveryGuard,
        chrome_bg_rgb, is_trusted_recovery_commit, main_window_config, terminate_recovery_action,
    };
    use std::time::{Duration, Instant};
    use tauri::Url;
    use tauri::utils::config::{Color, WindowConfig};

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    #[test]
    fn fullscreen_sync_only_fires_on_first_sample_transitions_or_forced_resync() {
        let sync = FullscreenSync::new();
        assert!(sync.should_sync(false, false));
        assert!(!sync.should_sync(false, false));
        assert!(sync.should_sync(true, false));
        assert!(!sync.should_sync(true, false));
        assert!(sync.should_sync(true, true));
        assert!(sync.should_sync(false, false));
    }

    #[test]
    fn only_macos_drops_the_configured_window_background() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let window: WindowConfig =
            serde_json::from_value(config["app"]["windows"][0].clone()).unwrap();
        assert_eq!(window.background_color, Some(Color(21, 26, 32, 255)));
        let expected = if cfg!(target_os = "macos") {
            None
        } else {
            window.background_color
        };
        assert_eq!(main_window_config(window).background_color, expected);
    }

    #[test]
    fn main_window_hands_os_file_drags_to_the_web_view() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let windows: Vec<WindowConfig> =
            serde_json::from_value(config["app"]["windows"].clone()).unwrap();
        let main = windows
            .into_iter()
            .find(|window| window.label == "main")
            .unwrap();
        assert!(!main_window_config(main).drag_drop_enabled);
    }

    #[test]
    fn ipad_chrome_matches_the_shell_background() {
        assert_eq!(
            chrome_bg_rgb(true),
            (13.0 / 255.0, 17.0 / 255.0, 22.0 / 255.0)
        );
    }

    #[test]
    fn iphone_chrome_matches_the_canvas_background() {
        assert_eq!(
            chrome_bg_rgb(false),
            (21.0 / 255.0, 26.0 / 255.0, 32.0 / 255.0)
        );
    }

    #[test]
    fn foreground_wake_gate_deduplicates_back_to_back_events_and_ignores_denied_dispatches() {
        let gate = ForegroundWakeGate::default();
        let t0 = Instant::now();
        assert!(!gate.try_wake_at(t0, || false));
        assert!(gate.try_wake_at(t0 + Duration::from_millis(50), || true));
        assert!(!gate.try_wake_at(t0 + Duration::from_millis(200), || true));
        assert!(!gate.try_wake_at(
            t0 + Duration::from_millis(50)
                + FOREGROUND_WAKE_DEDUP.saturating_sub(Duration::from_millis(1)),
            || true
        ));
        assert!(gate.try_wake_at(
            t0 + Duration::from_millis(50) + FOREGROUND_WAKE_DEDUP,
            || true
        ));
        assert!(!gate.try_wake_at(
            t0 + Duration::from_millis(50) + FOREGROUND_WAKE_DEDUP * 2,
            || {
                assert!(!gate.try_wake_at(
                    t0 + Duration::from_millis(50) + FOREGROUND_WAKE_DEDUP * 2,
                    || true
                ));
                false
            }
        ));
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
    fn ios_wake_defers_pending_recovery_during_cooldown_and_resumes_normal_wakes_after_commit() {
        use super::{CommittedPage, ServerPin, dispatch_ios_wake_at, navigation::NativeWakeReason};
        use tauri::test::mock_builder;
        use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

        let app = mock_builder()
            .manage(ServerPin::default())
            .manage(CommittedPage::default())
            .manage(TerminateRecoveryGuard::default())
            .build(tauri::generate_context!(test = true))
            .unwrap();
        let server = url("https://mac.tail1234.ts.net:5173/");
        *app.state::<ServerPin>().0.lock().unwrap() = Some(server.clone());
        let main =
            WebviewWindowBuilder::new(&app, "main", WebviewUrl::External(url("about:blank")))
                .build()
                .unwrap();

        let t0 = Instant::now();
        app.state::<TerminateRecoveryGuard>().mark_pending();
        assert_eq!(
            app.state::<TerminateRecoveryGuard>().request_at(t0),
            RecoveryPermit::Now
        );

        let mut scheduled = None;
        assert!(!dispatch_ios_wake_at(
            app.handle(),
            NativeWakeReason::Network,
            t0 + Duration::from_secs(2),
            |_, delay, generation| {
                scheduled = Some((delay, generation));
            }
        ));
        let (delay, generation) = scheduled.unwrap();
        assert_eq!(delay, Duration::from_secs(3));
        assert_eq!(main.url().unwrap(), url("about:blank"));

        assert!(
            app.state::<TerminateRecoveryGuard>()
                .take_deferred(generation)
        );
        assert!(dispatch_ios_wake_at(
            app.handle(),
            NativeWakeReason::Network,
            t0 + TERMINATE_COOLDOWN,
            |_, _, _| {}
        ));
        assert_eq!(main.url().unwrap(), server);

        app.state::<TerminateRecoveryGuard>().clear_pending();
        app.state::<CommittedPage>().set_loading(server.clone());
        assert!(!dispatch_ios_wake_at(
            app.handle(),
            NativeWakeReason::Foreground,
            t0 + TERMINATE_COOLDOWN + Duration::from_secs(1),
            |_, _, _| {}
        ));

        app.state::<CommittedPage>().set_committed(server);
        assert!(dispatch_ios_wake_at(
            app.handle(),
            NativeWakeReason::Foreground,
            t0 + TERMINATE_COOLDOWN + Duration::from_secs(2),
            |_, _, _| {}
        ));
    }
}
