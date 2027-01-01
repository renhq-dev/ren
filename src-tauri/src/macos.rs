#![forbid(unsafe_code)]

#[cfg(target_os = "macos")]
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(target_os = "macos")]
use tauri::{AppHandle, Manager, WebviewWindow, WebviewWindowBuilder};

#[cfg(target_os = "macos")]
use crate::{idle, native, navigation, recovery, vibrancy};

pub(crate) struct FullscreenSync {
    known: AtomicBool,
    fullscreen: AtomicBool,
}

impl FullscreenSync {
    pub(crate) fn new() -> Self {
        Self {
            known: AtomicBool::new(false),
            fullscreen: AtomicBool::new(false),
        }
    }

    pub(crate) fn should_sync(&self, next: bool, force: bool) -> bool {
        let was_known = self.known.swap(true, Ordering::AcqRel);
        let prev = self.fullscreen.swap(next, Ordering::AcqRel);
        force || !was_known || prev != next
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn configure_window_builder(
    builder: WebviewWindowBuilder<'_, tauri::Wry, AppHandle>,
) -> WebviewWindowBuilder<'_, tauri::Wry, AppHandle> {
    let builder = builder
        .transparent(true)
        .effects(vibrancy::effects())
        .initialization_script(include_str!("idle.js"));
    match vibrancy::seed_script() {
        Some(script) => builder.initialization_script(script),
        None => builder,
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn install_vibrancy(window: &WebviewWindow) {
    vibrancy::install(window, window.is_fullscreen().unwrap_or(false));
}

#[cfg(target_os = "macos")]
pub(crate) fn on_page_load_finished(window: &WebviewWindow, fullscreen_sync: &FullscreenSync) {
    sync_fullscreen(window, fullscreen_sync, true, false);
    sync_window_active(window);
    vibrancy::sync(window);
}

#[cfg(target_os = "macos")]
pub(crate) fn attach_window_handlers(
    app: &tauri::App,
    window: &WebviewWindow,
    fullscreen_sync: Arc<FullscreenSync>,
) {
    if let Some(mtm) = objc2::MainThreadMarker::new() {
        app.manage(vibrancy::observe(window.clone(), mtm));
    }
    idle::install(app);
    window.on_window_event({
        let window = window.clone();
        move |event| match event {
            tauri::WindowEvent::Resized(_) => {
                sync_fullscreen(&window, &fullscreen_sync, false, true);
            }
            tauri::WindowEvent::Focused(active) => {
                idle::focus(&window, *active);
                let _ = window.eval(navigation::window_active_script(*active));
                if *active {
                    let app = window.app_handle();
                    if app
                        .state::<recovery::TerminateRecoveryGuard>()
                        .has_pending()
                        && let Some(main) = app.get_webview_window("main")
                    {
                        tauri::async_runtime::spawn_blocking(move || {
                            let _ = recovery::recover_terminated_webview(main.as_ref());
                        });
                    }
                    trigger_background_update_check(app);
                }
            }
            _ => {}
        }
    });
}

#[cfg(target_os = "macos")]
fn sync_fullscreen(window: &WebviewWindow, state: &FullscreenSync, force: bool, sync_wash: bool) {
    if let Ok(fullscreen) = window.is_fullscreen()
        && state.should_sync(fullscreen, force)
    {
        if sync_wash {
            vibrancy::sync_wash(window, fullscreen);
        }
        let _ = window.eval(navigation::fullscreen_script(fullscreen));
    }
}

#[cfg(target_os = "macos")]
fn sync_window_active(window: &WebviewWindow) {
    if let Ok(active) = window.is_focused() {
        let _ = window.eval(navigation::window_active_script(active));
    }
}

#[cfg(target_os = "macos")]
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
        let _ = native::run_native_update_check(&app, false).await;
    });
}

#[cfg(test)]
mod tests {
    use super::FullscreenSync;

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
    fn fuzz_fullscreen_sync() {
        let mut rng = crate::tests::FuzzRng::new(0x4d61_6346_756c_0001);
        let sync = FullscreenSync::new();
        let mut model: Option<bool> = None;
        for _ in 0..400 {
            let next = rng.next_bool();
            let force = rng.next_bool();
            let expected = force || model != Some(next);
            assert_eq!(sync.should_sync(next, force), expected);
            model = Some(next);
        }
    }
}
