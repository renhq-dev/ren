mod capability;
#[cfg(any(target_os = "ios", test))]
mod keyboard;
mod native;
mod navigation;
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
use std::time::Duration;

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
    let page: Arc<Mutex<Option<Url>>> = Arc::new(Mutex::new(None));
    #[cfg(target_os = "macos")]
    let fullscreen_sync = Arc::new(FullscreenSync::new());
    let builder = WebviewWindowBuilder::from_config(app.handle(), &config)?
        .initialization_script(navigation::shell_script(
            PLATFORM,
            &home,
            native::SHELL_COMMANDS,
        ))
        .on_page_load({
            let page = page.clone();
            #[cfg(target_os = "macos")]
            let fullscreen_sync = fullscreen_sync.clone();
            move |window, payload| {
                #[cfg(not(target_os = "macos"))]
                let _ = &window;
                if payload.event() == PageLoadEvent::Finished {
                    *lock_unpoisoned(&page) = Some(payload.url().clone());
                    #[cfg(target_os = "macos")]
                    sync_fullscreen(&window, &fullscreen_sync, true);
                    #[cfg(target_os = "macos")]
                    sync_window_active(&window);
                    #[cfg(target_os = "macos")]
                    vibrancy::sync(&window);
                }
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
                        if navigation::blocks_setup(lock_unpoisoned(&page).as_ref(), url, &home) {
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
        #[cfg(target_os = "macos")]
        app,
        &window,
        #[cfg(target_os = "macos")]
        fullscreen_sync,
    )
}

fn attach_window_handlers(
    #[cfg(target_os = "macos")] app: &tauri::App,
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
                    trigger_background_update_check(window.app_handle());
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
        .manage(capability::ServerGrants::default())
        .manage(native::NativeUpdateState::default());
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(window_state())
        .plugin(tauri_plugin_dialog::init());
    #[cfg(target_os = "ios")]
    let builder = builder.plugin(tauri_plugin_haptics::init());
    #[cfg(target_os = "macos")]
    let builder = builder.manage(Arc::new(runtime::Runtime::new(runtime::Paths::standard())));
    builder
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
        .run(tauri::generate_context!())
        .expect("error while running ren");
}

#[cfg(test)]
mod tests {
    use super::{FullscreenSync, chrome_bg_rgb, main_window_config};
    use tauri::utils::config::{Color, WindowConfig};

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
}
