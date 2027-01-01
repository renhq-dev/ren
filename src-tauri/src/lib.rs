#![deny(unsafe_code)]

mod capability;
#[cfg(target_os = "macos")]
mod host_install;
#[cfg(target_os = "macos")]
mod idle;
#[cfg(any(target_os = "ios", test))]
#[allow(unsafe_code)]
mod ios;
#[cfg(any(target_os = "ios", test))]
#[allow(unsafe_code)]
mod keyboard;
#[cfg(any(target_os = "macos", test))]
mod macos;
mod native;
mod navigation;
#[cfg(any(target_os = "ios", test))]
mod network;
#[cfg(target_os = "macos")]
mod primary_host;
mod probe;
mod recovery;
#[cfg(target_os = "macos")]
mod runtime;
#[cfg(any(target_os = "ios", test))]
#[allow(unsafe_code)]
mod trackpad;
#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod vibrancy;
#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod webcontent;

#[cfg(target_os = "macos")]
use std::sync::Arc;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use navigation::Navigation;
use recovery::{TerminateRecoveryGuard, is_trusted_recovery_commit};
use tauri::utils::config::WindowConfig;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, Runtime, Url, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

const PLATFORM: &str = if cfg!(target_os = "ios") {
    "ios"
} else {
    "macos"
};

#[cfg(target_os = "macos")]
pub(crate) const SHELL_BG_RGB: (f64, f64, f64) = (14.0 / 255.0, 17.0 / 255.0, 22.0 / 255.0);

#[cfg(any(target_os = "ios", test))]
pub(crate) const LAUNCH_BG_RGB: (f64, f64, f64) = (0.0, 0.0, 0.0);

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

    pub(crate) fn clear(&self) {
        let mut track = lock_unpoisoned(&self.0);
        track.committed = None;
        track.loading = None;
    }

    pub(crate) fn committed(&self) -> Option<Url> {
        lock_unpoisoned(&self.0).committed.clone()
    }

    #[cfg(any(target_os = "ios", target_os = "macos", test))]
    pub(crate) fn snapshot(&self) -> (Option<Url>, Option<Url>) {
        let track = lock_unpoisoned(&self.0);
        (track.committed.clone(), track.loading.clone())
    }
}

pub(crate) fn home_url(config: &tauri::Config) -> Url {
    match &config.build.dev_url {
        Some(url) if tauri::is_dev() => url.clone(),
        #[expect(
            clippy::expect_used,
            reason = "tauri://localhost is a compile-time constant valid URL"
        )]
        _ => Url::parse("tauri://localhost").expect("valid app url"),
    }
}

pub(crate) fn lock_unpoisoned<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Default)]
pub(crate) struct ServerPin(pub(crate) Mutex<Option<Url>>);

impl ServerPin {
    fn set<R: Runtime>(&self, app: &AppHandle<R>, url: Url) -> Result<(), probe::SetupError> {
        capability::grant_server(app, &url).map_err(|detail| {
            probe::SetupError::with_params("pin_failed", detail.clone(), [("detail", detail)])
        })?;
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
) -> Result<(), probe::SetupError> {
    #[cfg(target_os = "macos")]
    let remote = primary_host::remote(&url).map_err(|message| {
        if Url::parse(&url).is_ok_and(|server| server.scheme() == "http") {
            probe::SetupError::new("https_required", message)
        } else {
            probe::SetupError::new("invalid_address", message)
        }
    })?;
    let server = probe::probe(&url, Duration::from_secs(8)).await?;
    pin.set(&app, server)?;
    #[cfg(target_os = "macos")]
    {
        let file = primary_host::preference(&app).map_err(primary_host::failure)?;
        primary_host::save(&file, Some(&remote)).map_err(primary_host::failure)?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
#[tauri::command]
async fn local_server<R: Runtime>(
    app: AppHandle<R>,
    use_local: Option<bool>,
    runtime: tauri::State<'_, Arc<runtime::Runtime>>,
    pin: tauri::State<'_, ServerPin>,
) -> Result<String, probe::SetupError> {
    let file = primary_host::preference(&app).map_err(primary_host::failure)?;
    attach_host(
        &app,
        &file,
        use_local.unwrap_or(false),
        runtime.inner(),
        &pin,
    )
    .await
}

#[cfg(target_os = "macos")]
async fn attach_host<R: Runtime>(
    app: &AppHandle<R>,
    file: &std::path::Path,
    use_local: bool,
    runtime: &Arc<runtime::Runtime>,
    pin: &ServerPin,
) -> Result<String, probe::SetupError> {
    if !use_local && let Some(remote) = primary_host::read(file).map_err(primary_host::failure)? {
        let server = probe::probe(remote.as_str(), Duration::from_secs(8))
            .await
            .map_err(|mut err| {
                err.params.get_or_insert_default().insert(
                    "primaryHost".into(),
                    remote.host_str().unwrap_or_default().into(),
                );
                err
            })?;
        pin.set(app, server)
            .map_err(|err| primary_host::failure(err.message))?;
        return Ok(remote.origin().ascii_serialization());
    }
    let runtime = runtime.clone();
    let server = tauri::async_runtime::spawn_blocking(move || runtime.ensure())
        .await
        .map_err(|err| {
            let detail = err.to_string();
            probe::SetupError::with_params("internal", detail.clone(), [("detail", detail)])
        })??;
    let address = server.as_str().trim_end_matches('/').to_string();
    pin.set(app, server)?;
    if use_local {
        primary_host::save(file, None).map_err(primary_host::failure)?;
    }
    Ok(address)
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
async fn local_server() -> Result<String, probe::SetupError> {
    Err(probe::SetupError::new(
        "local_server_unsupported",
        "ren only attaches to ren server on macOS.",
    ))
}

#[tauri::command]
async fn manage_local_host<R: Runtime>(
    app: AppHandle<R>,
    action: String,
    progress: tauri::ipc::Channel<String>,
) -> Result<(), probe::SetupError> {
    #[cfg(target_os = "macos")]
    {
        if action == "settings" {
            return app
                .run_on_main_thread(runtime::open_login_items)
                .map_err(host_install::failure);
        }
        let host = app.state::<Arc<runtime::Runtime>>().inner().clone();
        tauri::async_runtime::spawn_blocking(move || {
            host.manage(&action, |phase| {
                let _ = progress.send(phase.to_string());
            })
        })
        .await
        .map_err(host_install::failure)?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, action, progress);
        Err(probe::SetupError::new(
            "local_server_unsupported",
            "Only available on macOS.",
        ))
    }
}

#[cfg(target_os = "macos")]
fn startup_server<R: Runtime>(app: &AppHandle<R>, file: &std::path::Path) -> Option<Url> {
    let (address, budget) = match primary_host::read(file).ok()? {
        Some(remote) => (remote.to_string(), Duration::from_millis(400)),
        None => (
            app.state::<Arc<runtime::Runtime>>().local_url(),
            Duration::from_millis(150),
        ),
    };
    let server = tauri::async_runtime::block_on(async {
        tokio::time::timeout(budget, probe::probe(&address, budget)).await
    })
    .ok()?
    .ok()?;
    app.state::<ServerPin>().set(app, server.clone()).ok()?;
    Some(server)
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
    #[cfg(target_os = "macos")] fullscreen_sync: &macos::FullscreenSync,
) {
    #[cfg(not(target_os = "macos"))]
    let _ = window;
    let url = payload.url();
    match payload.event() {
        PageLoadEvent::Started => handle.state::<CommittedPage>().set_loading(url.clone()),
        PageLoadEvent::Finished => handle.state::<CommittedPage>().set_committed(url.clone()),
    }
    let pinned = lock_unpoisoned(&handle.state::<ServerPin>().0).clone();
    if is_trusted_recovery_commit(
        url,
        pinned.as_ref(),
        &home_url(handle.config()),
        tauri::is_dev(),
    ) {
        handle.state::<TerminateRecoveryGuard>().clear_pending();
    }
    #[cfg(target_os = "macos")]
    if matches!(payload.event(), PageLoadEvent::Finished) {
        macos::on_page_load_finished(window, fullscreen_sync);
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
            .ok_or_else(|| {
                std::io::Error::new(std::io::ErrorKind::NotFound, "main window config")
            })?,
    );
    #[cfg(target_os = "macos")]
    let config = if !tauri::is_dev()
        && let Ok(file) = primary_host::preference(app.handle())
        && let Some(server) = startup_server(app.handle(), &file)
    {
        WindowConfig {
            url: tauri::WebviewUrl::External(server),
            ..config
        }
    } else {
        config
    };
    let home = home_url(app.config());
    let locale = navigation::preferred_bundle_locale();
    #[cfg(target_os = "macos")]
    let fullscreen_sync = Arc::new(macos::FullscreenSync::new());
    let builder = WebviewWindowBuilder::from_config(app.handle(), &config)?
        .initialization_script(navigation::shell_script(
            PLATFORM,
            &app.package_info().version.to_string(),
            &home,
            native::SHELL_COMMANDS,
            locale.as_deref(),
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
    let builder = macos::configure_window_builder(builder);
    #[cfg(target_os = "ios")]
    let builder = ios::configure_window_builder(builder);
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
        app,
        &window,
        #[cfg(target_os = "macos")]
        fullscreen_sync,
    )
}

fn attach_window_handlers(
    app: &tauri::App,
    window: &tauri::WebviewWindow,
    #[cfg(target_os = "macos")] fullscreen_sync: Arc<macos::FullscreenSync>,
) -> tauri::Result<()> {
    #[cfg(desktop)]
    window.run_on_main_thread({
        let window = window.clone();
        move || {
            #[cfg(target_os = "macos")]
            macos::install_vibrancy(&window);
            let _ = window.show();
            let _ = window.set_focus();
        }
    })?;
    #[cfg(target_os = "ios")]
    ios::attach_window_handlers(app, window)?;
    #[cfg(target_os = "macos")]
    macos::attach_window_handlers(app, window, fullscreen_sync);
    Ok(())
}

#[cfg(desktop)]
fn window_state() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri_plugin_window_state::StateFlags;
    tauri_plugin_window_state::Builder::new()
        .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
        .build()
}

#[cfg(desktop)]
fn check_for_updates(app: &AppHandle) {
    if tauri::is_dev() || native::is_update_check_disabled() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut ticker = tokio::time::interval(native::BACKGROUND_POLL_INTERVAL);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            ticker.tick().await;
            let status = native::run_native_update_check(&app, false).await;
            if matches!(status, native::updater::NativeUpdateStatus::Ready { .. }) {
                break;
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "macos")]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--managed-host")) {
        if host_install::launch().is_err() {
            std::process::exit(1)
        }
        return;
    }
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
            recovery::handle_web_content_process_terminate(webview);
        });
    #[cfg(target_os = "macos")]
    let builder = builder.manage(Arc::new(runtime::Runtime::new(runtime::Paths::standard())));
    let built = builder
        .invoke_handler(tauri::generate_handler![
            probe_server,
            local_server,
            manage_local_host,
            native::host_settings,
            native::switch_primary_host,
            native::pick_directory,
            native::clipboard_read,
            native::clipboard_write,
            native::focus_composer,
            native::haptic_tap,
            native::media::save_media,
            native::updater::native_update_status,
            native::updater::check_native_update,
            native::updater::install_native_update,
            native::updater::relaunch_app
        ])
        .setup(|app| {
            create_main_window(app)?;
            #[cfg(desktop)]
            check_for_updates(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!());
    #[expect(
        clippy::expect_used,
        reason = "fatal startup failure building Tauri application"
    )]
    let app = built.expect("error while building ren");
    #[cfg(target_os = "ios")]
    let mut network_wake = ios::install_network_wake(&app);
    app.run(move |_handle, event| {
        #[cfg(target_os = "ios")]
        if matches!(event, tauri::RunEvent::Exit) {
            network_wake.disarm();
        }
        #[cfg(not(target_os = "ios"))]
        let _ = event;
    });
}

#[cfg(test)]
mod contract_tests;

#[cfg(test)]
mod tests {
    use super::{LAUNCH_BG_RGB, main_window_config};
    use tauri::utils::config::{Color, WindowConfig};

    pub(crate) struct FuzzRng(u64);

    impl FuzzRng {
        pub(crate) const fn new(seed: u64) -> Self {
            Self(if seed == 0 {
                0x9e37_79b9_7f4a_7c15
            } else {
                seed
            })
        }

        pub(crate) fn next_u64(&mut self) -> u64 {
            let mut x = self.0;
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            self.0 = x;
            x
        }

        pub(crate) fn next_u8(&mut self) -> u8 {
            self.next_u64().to_le_bytes()[0]
        }

        pub(crate) fn next_usize(&mut self, bound: usize) -> usize {
            assert!(bound > 0);
            let bound = u64::try_from(bound).unwrap();
            usize::try_from(self.next_u64() % bound).unwrap()
        }

        pub(crate) fn next_bool(&mut self) -> bool {
            self.next_u64() & 1 == 1
        }

        pub(crate) fn choose<'a, T>(&mut self, items: &'a [T]) -> &'a T {
            &items[self.next_usize(items.len())]
        }

        pub(crate) fn next_bytes(&mut self, max_len: usize) -> Vec<u8> {
            let len = self.next_usize(max_len + 1);
            let mut out = Vec::with_capacity(len);
            for _ in 0..len {
                out.push(self.next_u8());
            }
            out
        }
    }

    #[test]
    fn only_macos_drops_the_configured_window_background() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let window: WindowConfig =
            serde_json::from_value(config["app"]["windows"][0].clone()).unwrap();
        assert_eq!(window.background_color, Some(Color(0, 0, 0, 255)));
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
    fn ios_launch_background_is_pure_black() {
        assert_eq!(LAUNCH_BG_RGB, (0.0, 0.0, 0.0));
    }
}
