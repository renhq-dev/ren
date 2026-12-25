use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{Manager, Runtime, Url, Webview};
use tauri_plugin_clipboard_manager::ClipboardExt;

use crate::ServerPin;
use crate::navigation::same_origin;

pub const DENIED: &str = "This page can't use ren's native features.";
pub const NO_UPDATE_READY: &str = "No app update is ready to install.";

#[cfg(any(desktop, test))]
pub const BACKGROUND_UPDATE_TTL: Duration = Duration::from_hours(4);
#[cfg(any(desktop, test))]
pub const BACKGROUND_ERROR_RETRY_TTL: Duration = Duration::from_mins(15);
#[cfg(desktop)]
pub const BACKGROUND_POLL_INTERVAL: Duration = Duration::from_mins(30);

#[cfg(any(desktop, test))]
pub const NATIVE_UPDATE_EVENT_SCRIPT: &str = "window.dispatchEvent(new Event('ren-native-update'))";

#[cfg(any(desktop, test))]
pub fn is_update_check_disabled_value(value: Option<&str>) -> bool {
    value.is_some_and(|raw| matches!(raw.trim().to_ascii_lowercase().as_str(), "1" | "true"))
}

#[cfg(desktop)]
pub fn is_update_check_disabled() -> bool {
    is_update_check_disabled_value(std::env::var("REN_NO_UPDATE_CHECK").ok().as_deref())
}

#[cfg(desktop)]
pub const SHELL_COMMANDS: &[&str] = &[
    "pick_directory",
    "clipboard_read",
    "clipboard_write",
    "save_media",
    "native_update_status",
    "check_native_update",
    "relaunch_app",
];
#[cfg(mobile)]
pub const SHELL_COMMANDS: &[&str] = &[
    "clipboard_read",
    "clipboard_write",
    "haptic_tap",
    "save_media",
];

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum NativeUpdateStatus {
    #[default]
    Idle,
    Checking,
    Installing {
        version: String,
    },
    Ready {
        version: String,
    },
    Error {
        message: String,
    },
}

#[cfg(any(desktop, test))]
#[derive(Default)]
struct UpdateInner {
    status: NativeUpdateStatus,
    in_flight: bool,
    last_checked_at: Option<SystemTime>,
    waiters: Vec<tauri::async_runtime::Sender<NativeUpdateStatus>>,
}

#[derive(Default)]
pub struct NativeUpdateState {
    #[cfg(any(desktop, test))]
    inner: std::sync::Mutex<UpdateInner>,
}

#[cfg(any(desktop, test))]
struct InFlightGuard<'a> {
    state: &'a NativeUpdateState,
    finished: bool,
}

#[cfg(any(desktop, test))]
impl Drop for InFlightGuard<'_> {
    fn drop(&mut self) {
        if !self.finished {
            let mut inner = crate::lock_unpoisoned(&self.state.inner);
            inner.in_flight = false;
            if matches!(
                inner.status,
                NativeUpdateStatus::Checking | NativeUpdateStatus::Installing { .. }
            ) {
                inner.status = NativeUpdateStatus::Idle;
            }
            let status = inner.status.clone();
            let waiters = std::mem::take(&mut inner.waiters);
            drop(inner);
            for waiter in waiters {
                let _ = waiter.try_send(status.clone());
            }
        }
    }
}

#[cfg(any(desktop, test))]
impl NativeUpdateState {
    pub fn snapshot(&self) -> NativeUpdateStatus {
        crate::lock_unpoisoned(&self.inner).status.clone()
    }

    pub fn is_ready(&self) -> bool {
        matches!(
            crate::lock_unpoisoned(&self.inner).status,
            NativeUpdateStatus::Ready { .. }
        )
    }

    fn is_due_inner(inner: &UpdateInner, now: SystemTime) -> bool {
        if inner.in_flight || matches!(inner.status, NativeUpdateStatus::Ready { .. }) {
            return false;
        }
        let Some(checked_at) = inner.last_checked_at else {
            return true;
        };
        let ttl = if matches!(inner.status, NativeUpdateStatus::Error { .. }) {
            BACKGROUND_ERROR_RETRY_TTL
        } else {
            BACKGROUND_UPDATE_TTL
        };
        match now.duration_since(checked_at) {
            Ok(elapsed) => elapsed >= ttl,
            Err(_) => true,
        }
    }

    pub fn is_background_check_due_at(&self, now: SystemTime) -> bool {
        let inner = crate::lock_unpoisoned(&self.inner);
        Self::is_due_inner(&inner, now)
    }

    #[cfg(desktop)]
    pub fn is_background_check_due(&self) -> bool {
        self.is_background_check_due_at(SystemTime::now())
    }

    fn set_installing(&self, version: String) {
        crate::lock_unpoisoned(&self.inner).status = NativeUpdateStatus::Installing { version };
    }

    fn finish_at(&self, status: NativeUpdateStatus, now: SystemTime) -> NativeUpdateStatus {
        let mut inner = crate::lock_unpoisoned(&self.inner);
        inner.status = status.clone();
        inner.in_flight = false;
        inner.last_checked_at = Some(now);
        let waiters = std::mem::take(&mut inner.waiters);
        drop(inner);
        for waiter in waiters {
            let _ = waiter.try_send(status.clone());
        }
        status
    }

    async fn run_serialized_at<F, Fut, C>(
        &self,
        force: bool,
        now: C,
        job: F,
    ) -> (NativeUpdateStatus, bool)
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = NativeUpdateStatus>,
        C: Fn() -> SystemTime,
    {
        let receiver = {
            let mut inner = crate::lock_unpoisoned(&self.inner);
            if matches!(inner.status, NativeUpdateStatus::Ready { .. }) {
                return (inner.status.clone(), false);
            }
            if inner.in_flight {
                if !force {
                    return (inner.status.clone(), false);
                }
                let (tx, rx) = tauri::async_runtime::channel(1);
                inner.waiters.push(tx);
                Some(rx)
            } else if !force && !Self::is_due_inner(&inner, now()) {
                return (inner.status.clone(), false);
            } else {
                inner.in_flight = true;
                inner.status = NativeUpdateStatus::Checking;
                None
            }
        };
        if let Some(mut rx) = receiver {
            let status = rx.recv().await.unwrap_or_else(|| self.snapshot());
            return (status, false);
        }
        let mut guard = InFlightGuard {
            state: self,
            finished: false,
        };
        let status = job().await;
        guard.finished = true;
        (self.finish_at(status, now()), true)
    }

    #[cfg(test)]
    async fn run_serialized<F, Fut>(&self, job: F) -> (NativeUpdateStatus, bool)
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = NativeUpdateStatus>,
    {
        self.run_serialized_at(true, SystemTime::now, job).await
    }

    #[cfg(test)]
    fn set_for_test(&self, status: NativeUpdateStatus) {
        crate::lock_unpoisoned(&self.inner).status = status;
    }

    #[cfg(test)]
    fn waiter_count(&self) -> usize {
        crate::lock_unpoisoned(&self.inner).waiters.len()
    }
}

#[cfg(any(target_os = "ios", test))]
pub fn wake_target_origin(
    live_page: &Url,
    committed: Option<&Url>,
    loading: Option<&Url>,
    pinned: Option<&Url>,
    home: &Url,
    dev: bool,
) -> Option<String> {
    if !caller_allowed(live_page, pinned, home, dev) {
        return None;
    }
    let committed = committed?;
    if !caller_allowed(committed, pinned, home, dev) || !same_origin(committed, live_page) {
        return None;
    }
    if loading.is_some_and(|pending| !same_origin(pending, committed)) {
        return None;
    }
    Some(committed.origin().ascii_serialization())
}

#[cfg(any(desktop, test))]
pub fn notify_native_update<R: Runtime>(app: &tauri::AppHandle<R>) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    let Ok(page) = window.url() else {
        return false;
    };
    let pinned = crate::lock_unpoisoned(&app.state::<ServerPin>().0).clone();
    let home = crate::home_url(app.config());
    if !caller_allowed(&page, pinned.as_ref(), &home, tauri::is_dev()) {
        return false;
    }
    window.eval(NATIVE_UPDATE_EVENT_SCRIPT).is_ok()
}

#[cfg(any(target_os = "ios", test))]
pub fn notify_native_wake<R: Runtime>(
    app: &tauri::AppHandle<R>,
    reason: crate::navigation::NativeWakeReason,
) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    let Ok(page) = window.url() else {
        return false;
    };
    let (committed, loading) = app.state::<crate::CommittedPage>().snapshot();
    let pinned = crate::lock_unpoisoned(&app.state::<ServerPin>().0).clone();
    let home = crate::home_url(app.config());
    let Some(origin) = wake_target_origin(
        &page,
        committed.as_ref(),
        loading.as_ref(),
        pinned.as_ref(),
        &home,
        tauri::is_dev(),
    ) else {
        return false;
    };
    let script = crate::navigation::native_wake_script(reason, &origin);
    window.eval(&script).is_ok()
}

#[cfg(desktop)]
async fn execute_native_update_check<R: Runtime>(
    app: &tauri::AppHandle<R>,
    bypass_ttl: bool,
    honor_disable: bool,
) -> NativeUpdateStatus {
    use tauri_plugin_updater::UpdaterExt;
    if tauri::is_dev() || (honor_disable && is_update_check_disabled()) {
        return NativeUpdateStatus::Idle;
    }
    let state = app.state::<NativeUpdateState>();
    let (status, completed_leader) = state
        .run_serialized_at(bypass_ttl, SystemTime::now, || async {
            notify_native_update(app);
            let updater = match app.updater() {
                Ok(updater) => updater,
                Err(err) => {
                    return NativeUpdateStatus::Error {
                        message: err.to_string(),
                    };
                }
            };
            let update = match updater.check().await {
                Ok(Some(update)) => update,
                Ok(None) => return NativeUpdateStatus::Idle,
                Err(err) => {
                    return NativeUpdateStatus::Error {
                        message: err.to_string(),
                    };
                }
            };
            let version = update.version.clone();
            state.set_installing(version.clone());
            notify_native_update(app);
            match update.download_and_install(|_, _| {}, || {}).await {
                Ok(()) => NativeUpdateStatus::Ready { version },
                Err(err) => NativeUpdateStatus::Error {
                    message: err.to_string(),
                },
            }
        })
        .await;
    if completed_leader {
        notify_native_update(app);
    }
    status
}

#[cfg(desktop)]
pub async fn run_native_update_check<R: Runtime>(
    app: &tauri::AppHandle<R>,
    automatic: bool,
) -> NativeUpdateStatus {
    execute_native_update_check(app, true, automatic).await
}

#[cfg(desktop)]
pub async fn run_background_native_update_check<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> NativeUpdateStatus {
    execute_native_update_check(app, false, true).await
}

#[tauri::command]
pub async fn native_update_status<R: Runtime>(
    webview: Webview<R>,
    state: tauri::State<'_, NativeUpdateState>,
) -> Result<NativeUpdateStatus, String> {
    authorize(&webview)?;
    #[cfg(desktop)]
    {
        Ok(state.snapshot())
    }
    #[cfg(mobile)]
    {
        let _ = state;
        Ok(NativeUpdateStatus::Idle)
    }
}

#[tauri::command]
pub async fn check_native_update<R: Runtime>(
    webview: Webview<R>,
    automatic: Option<bool>,
) -> Result<NativeUpdateStatus, String> {
    authorize(&webview)?;
    #[cfg(desktop)]
    {
        Ok(run_native_update_check(webview.app_handle(), automatic.unwrap_or(false)).await)
    }
    #[cfg(mobile)]
    {
        let _ = automatic;
        Err("Native app updates are only available in ren for Mac.".into())
    }
}

#[tauri::command]
pub async fn relaunch_app<R: Runtime>(
    webview: Webview<R>,
    state: tauri::State<'_, NativeUpdateState>,
) -> Result<(), String> {
    authorize(&webview)?;
    #[cfg(desktop)]
    {
        if !state.is_ready() {
            return Err(NO_UPDATE_READY.into());
        }
        webview.app_handle().restart();
    }
    #[cfg(mobile)]
    {
        let _ = state;
        Err(NO_UPDATE_READY.into())
    }
}

pub fn caller_allowed(page: &Url, pinned: Option<&Url>, home: &Url, dev: bool) -> bool {
    let pinned = pinned.is_some_and(|server| {
        matches!(page.scheme(), "http" | "https") && same_origin(server, page)
    });
    pinned || (dev && same_origin(home, page))
}

fn authorized_page<R: Runtime>(webview: &Webview<R>) -> Result<Url, String> {
    let page = webview.url().map_err(|err| err.to_string())?;
    let pinned = crate::lock_unpoisoned(&webview.state::<ServerPin>().0).clone();
    let home = crate::home_url(webview.config());
    if caller_allowed(&page, pinned.as_ref(), &home, tauri::is_dev()) {
        Ok(page)
    } else {
        Err(DENIED.into())
    }
}

fn authorize<R: Runtime>(webview: &Webview<R>) -> Result<(), String> {
    authorized_page(webview).map(|_| ())
}

#[tauri::command]
pub async fn pick_directory<R: Runtime>(webview: Webview<R>) -> Result<Option<String>, String> {
    authorize(&webview)?;
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;
        let dialog = webview.dialog().file().set_parent(&webview.window());
        let picked = tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_folder())
            .await
            .map_err(|err| err.to_string())?;
        let Some(picked) = picked else {
            return Ok(None);
        };
        let path = picked.into_path().map_err(|err| err.to_string())?;
        Ok(Some(path.to_string_lossy().into_owned()))
    }
    #[cfg(mobile)]
    Err("Folders can only be picked in ren for Mac.".into())
}

#[tauri::command]
pub async fn clipboard_read<R: Runtime>(webview: Webview<R>) -> Result<String, String> {
    authorize(&webview)?;
    Ok(webview.clipboard().read_text().unwrap_or_default())
}

#[tauri::command]
pub async fn clipboard_write<R: Runtime>(webview: Webview<R>, text: String) -> Result<(), String> {
    authorize(&webview)?;
    webview
        .clipboard()
        .write_text(text)
        .map_err(|err| err.to_string())
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HapticStyle {
    Light,
    Medium,
    Selection,
}

#[tauri::command]
pub async fn haptic_tap<R: Runtime>(webview: Webview<R>, style: HapticStyle) -> Result<(), String> {
    authorize(&webview)?;
    #[cfg(target_os = "ios")]
    {
        use tauri_plugin_haptics::{HapticsExt, ImpactFeedbackStyle};
        let haptics = webview.haptics();
        let tapped = match style {
            HapticStyle::Light => haptics.impact_feedback(ImpactFeedbackStyle::Light),
            HapticStyle::Medium => haptics.impact_feedback(ImpactFeedbackStyle::Medium),
            HapticStyle::Selection => haptics.selection_feedback(),
        };
        tapped.map_err(|err| err.to_string())?;
    }
    #[cfg(not(target_os = "ios"))]
    let _ = style;
    Ok(())
}

pub const MAX_INLINE_MEDIA_BYTES: usize = 32 * 1024 * 1024;
pub const FALLBACK_MEDIA_NAME: &str = "ren-media";
const MAX_MEDIA_NAME_BYTES: usize = 200;
const MAX_EXTENSION_BYTES: usize = 16;
const NOT_SAME_ORIGIN: &str = "Only media from this server can be saved.";
const DOWNLOAD_FAILED: &str = "Couldn't download the file.";
const WRITE_FAILED: &str = "Couldn't write the file.";

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
pub struct SaveOutcome {
    pub saved: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum MediaSource {
    Remote(Url),
    Inline(Vec<u8>),
}

fn truncate_to(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

pub fn media_file_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| if c == ':' { '-' } else { c })
        .collect();
    let name = cleaned
        .trim()
        .trim_start_matches('.')
        .trim_end_matches(['.', ' '])
        .trim();
    if name.is_empty() {
        return FALLBACK_MEDIA_NAME.into();
    }
    if name.len() <= MAX_MEDIA_NAME_BYTES {
        return name.into();
    }
    match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() && extension.len() <= MAX_EXTENSION_BYTES => {
            let stem = truncate_to(stem, MAX_MEDIA_NAME_BYTES - extension.len() - 1)
                .trim_end_matches(['.', ' ']);
            format!("{stem}.{extension}")
        }
        _ => truncate_to(name, MAX_MEDIA_NAME_BYTES)
            .trim_end_matches(['.', ' '])
            .into(),
    }
}

pub fn resolve_media_url(origin: &Url, raw: &str) -> Result<Url, String> {
    let mut target = origin
        .join(raw.trim())
        .map_err(|_| NOT_SAME_ORIGIN.to_string())?;
    let plain = target.username().is_empty() && target.password().is_none();
    if !matches!(target.scheme(), "http" | "https") || !same_origin(origin, &target) || !plain {
        return Err(NOT_SAME_ORIGIN.into());
    }
    target.set_fragment(None);
    Ok(target)
}

pub fn decode_inline_media(data: &str) -> Result<Vec<u8>, String> {
    let too_large = || "This file is too large to save.".to_string();
    let data = data.trim();
    if data.len() > MAX_INLINE_MEDIA_BYTES.div_ceil(3) * 4 {
        return Err(too_large());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|_| "This file couldn't be read.".to_string())?;
    if bytes.len() > MAX_INLINE_MEDIA_BYTES {
        return Err(too_large());
    }
    if bytes.is_empty() {
        return Err("This file is empty.".into());
    }
    Ok(bytes)
}

pub fn media_source(
    origin: &Url,
    url: Option<&str>,
    data: Option<&str>,
) -> Result<MediaSource, String> {
    match (url, data) {
        (Some(raw), None) => resolve_media_url(origin, raw).map(MediaSource::Remote),
        (None, Some(data)) => decode_inline_media(data).map(MediaSource::Inline),
        _ => Err("Send either a url or the file's data.".into()),
    }
}

fn unique_token() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_nanos());
    format!(
        "{}-{nanos:x}-{}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    )
}

pub fn partial_path(dest: &Path) -> Option<PathBuf> {
    let parent = dest.parent()?;
    let name = dest.file_name()?.to_string_lossy();
    Some(parent.join(format!(".{name}.{}.part", unique_token())))
}

pub fn media_client() -> Result<reqwest::Client, String> {
    crate::probe::install_crypto();
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|err| err.to_string())
}

pub async fn download_media(
    client: &reqwest::Client,
    url: Url,
    file: &mut std::fs::File,
) -> Result<(), String> {
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|_| DOWNLOAD_FAILED.to_string())?;
    let status = response.status();
    if status.is_redirection() {
        return Err(NOT_SAME_ORIGIN.into());
    }
    if !status.is_success() {
        return Err(format!("The server answered {}.", status.as_u16()));
    }
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| DOWNLOAD_FAILED.to_string())?
    {
        file.write_all(&chunk)
            .map_err(|_| WRITE_FAILED.to_string())?;
    }
    Ok(())
}

pub async fn write_media(source: MediaSource, dest: &Path) -> Result<(), String> {
    let partial = partial_path(dest).ok_or_else(|| WRITE_FAILED.to_string())?;
    let written = async {
        let mut file = std::fs::File::create(&partial).map_err(|_| WRITE_FAILED.to_string())?;
        match source {
            MediaSource::Remote(url) => download_media(&media_client()?, url, &mut file).await?,
            MediaSource::Inline(bytes) => file
                .write_all(&bytes)
                .map_err(|_| WRITE_FAILED.to_string())?,
        }
        file.sync_all().map_err(|_| WRITE_FAILED.to_string())?;
        std::fs::rename(&partial, dest).map_err(|_| WRITE_FAILED.to_string())
    }
    .await;
    if written.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    written
}

#[cfg(any(target_os = "ios", test))]
pub fn prune_share_dir(root: &Path, max_age: Duration) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let stale = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .is_ok_and(|modified| now.duration_since(modified).is_ok_and(|age| age > max_age));
        if stale {
            let path = entry.path();
            let _ = if path.is_dir() {
                std::fs::remove_dir_all(&path)
            } else {
                std::fs::remove_file(&path)
            };
        }
    }
}

#[cfg(any(target_os = "ios", test))]
pub fn share_dir(root: &Path) -> Result<PathBuf, String> {
    prune_share_dir(root, Duration::from_hours(1));
    let dir = root.join(unique_token());
    std::fs::create_dir_all(&dir).map_err(|_| WRITE_FAILED.to_string())?;
    Ok(dir)
}

#[tauri::command]
pub async fn save_media<R: Runtime>(
    webview: Webview<R>,
    url: Option<String>,
    data_base64: Option<String>,
    filename: String,
) -> Result<SaveOutcome, String> {
    let page = authorized_page(&webview)?;
    let name = media_file_name(&filename);
    let source = media_source(&page, url.as_deref(), data_base64.as_deref())?;
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;
        let mut dialog = webview
            .dialog()
            .file()
            .set_parent(&webview.window())
            .set_file_name(&name);
        if let Ok(downloads) = webview.path().download_dir() {
            dialog = dialog.set_directory(downloads);
        }
        let picked = tauri::async_runtime::spawn_blocking(move || dialog.blocking_save_file())
            .await
            .map_err(|err| err.to_string())?;
        let Some(picked) = picked else {
            return Ok(SaveOutcome { saved: false });
        };
        let dest = picked.into_path().map_err(|err| err.to_string())?;
        write_media(source, &dest).await?;
        Ok(SaveOutcome { saved: true })
    }
    #[cfg(target_os = "ios")]
    {
        let dir = share_dir(&std::env::temp_dir().join("ren-save-media"))?;
        let dest = dir.join(&name);
        if let Err(err) = write_media(source, &dest).await {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(err);
        }
        let (sender, receiver) = std::sync::mpsc::sync_channel::<Result<bool, String>>(1);
        webview
            .with_webview(move |platform| share_sheet::present(platform, &dest, sender))
            .map_err(|err| err.to_string())?;
        let saved = tauri::async_runtime::spawn_blocking(move || receiver.recv())
            .await
            .map_err(|err| err.to_string())?
            .map_err(|_| "Couldn't open the share sheet.".to_string())??;
        Ok(SaveOutcome { saved })
    }
    #[cfg(all(mobile, not(target_os = "ios")))]
    {
        let _ = (name, source);
        Err("Saving media isn't available here.".into())
    }
}

#[cfg(target_os = "ios")]
mod share_sheet {
    use std::path::Path;
    use std::sync::mpsc::SyncSender;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::Bool;
    use objc2::{MainThreadMarker, MainThreadOnly, Message};
    use objc2_core_foundation::{CGPoint, CGRect, CGSize};
    use objc2_foundation::{NSArray, NSError, NSString, NSURL};
    use objc2_ui_kit::{
        UIActivityType, UIActivityViewController, UIPopoverArrowDirection, UIView, UIViewController,
    };

    const UNAVAILABLE: &str = "Couldn't open the share sheet.";

    pub fn present(
        webview: tauri::webview::PlatformWebview,
        file: &Path,
        done: SyncSender<Result<bool, String>>,
    ) {
        if let Err(err) = try_present(&webview, file, &done) {
            let _ = done.try_send(Err(err.into()));
        }
    }

    fn try_present(
        webview: &tauri::webview::PlatformWebview,
        file: &Path,
        done: &SyncSender<Result<bool, String>>,
    ) -> Result<(), &'static str> {
        let mtm = MainThreadMarker::new().ok_or(UNAVAILABLE)?;
        let view = unsafe { webview.inner().cast::<UIView>().as_ref() }.ok_or(UNAVAILABLE)?;
        let root = unsafe {
            webview
                .view_controller()
                .cast::<UIViewController>()
                .as_ref()
        }
        .ok_or(UNAVAILABLE)?;
        let mut host: Retained<UIViewController> = root.retain();
        while let Some(next) = host.presentedViewController() {
            if next.isBeingDismissed() {
                break;
            }
            host = next;
        }
        let path = NSString::from_str(file.to_str().ok_or(UNAVAILABLE)?);
        let url = NSURL::fileURLWithPath(&path);
        let items: Retained<NSArray> =
            unsafe { Retained::cast_unchecked(NSArray::from_retained_slice(&[url])) };
        let sheet = unsafe {
            UIActivityViewController::initWithActivityItems_applicationActivities(
                UIActivityViewController::alloc(mtm),
                &items,
                None,
            )
        };
        let sender = done.clone();
        let finished = RcBlock::new(
            move |_activity: *mut UIActivityType,
                  completed: Bool,
                  _items: *mut NSArray,
                  error: *mut NSError| {
                let outcome = match (completed.as_bool(), unsafe { error.as_ref() }) {
                    (true, _) => Ok(true),
                    (false, Some(error)) => Err(error.localizedDescription().to_string()),
                    (false, None) => Ok(false),
                };
                let _ = sender.try_send(outcome);
            },
        );
        unsafe { sheet.setCompletionWithItemsHandler(RcBlock::as_ptr(&finished)) };
        if let Some(popover) = sheet.popoverPresentationController() {
            let bounds = view.bounds();
            popover.setSourceView(Some(view));
            popover.setSourceRect(CGRect::new(
                CGPoint::new(bounds.size.width / 2.0, bounds.size.height / 2.0),
                CGSize::new(0.0, 0.0),
            ));
            popover.setPermittedArrowDirections(UIPopoverArrowDirection::empty());
        }
        host.presentViewController_animated_completion(&sheet, true, None);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capability;
    use serde_json::{Value, json};
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder};
    use tauri::webview::InvokeRequest;
    use tauri::{App, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    #[test]
    fn only_the_pinned_server_reaches_native_commands() {
        let home = url("tauri://localhost");
        let server = url("http://127.0.0.1:5173");
        assert!(caller_allowed(
            &url("http://127.0.0.1:5173/?thread=a"),
            Some(&server),
            &home,
            false
        ));
        assert!(!caller_allowed(
            &url("http://127.0.0.1:5174/"),
            Some(&server),
            &home,
            false
        ));
        assert!(!caller_allowed(
            &url("https://127.0.0.1:5173/"),
            Some(&server),
            &home,
            false
        ));
        assert!(!caller_allowed(
            &url("http://127.0.0.1:5173/"),
            None,
            &home,
            false
        ));
        assert!(!caller_allowed(
            &url("tauri://localhost/"),
            Some(&server),
            &home,
            false
        ));
        assert!(!caller_allowed(
            &url("tauri://localhost/"),
            None,
            &home,
            false
        ));
    }

    #[test]
    fn the_shell_offers_only_commands_its_server_may_call() {
        for command in SHELL_COMMANDS {
            let permission = format!("allow-{}", command.replace('_', "-"));
            assert!(
                capability::SERVER_PERMISSIONS.contains(&permission.as_str()),
                "{permission}"
            );
        }
    }

    #[test]
    fn a_previous_server_loses_native_commands_after_a_switch() {
        let home = url("tauri://localhost");
        let old = url("https://old.tail1234.ts.net");
        let new = url("https://mac.tail1234.ts.net");
        assert!(caller_allowed(
            &url("https://old.tail1234.ts.net/"),
            Some(&old),
            &home,
            false
        ));
        assert!(!caller_allowed(
            &url("https://old.tail1234.ts.net/"),
            Some(&new),
            &home,
            false
        ));
        assert!(caller_allowed(
            &url("https://mac.tail1234.ts.net/"),
            Some(&new),
            &home,
            false
        ));
    }

    #[test]
    fn the_dev_home_reaches_native_commands_only_in_dev() {
        let home = url("http://127.0.0.1:5174");
        assert!(caller_allowed(
            &url("http://127.0.0.1:5174/?thread=a"),
            None,
            &home,
            true
        ));
        assert!(!caller_allowed(
            &url("http://127.0.0.1:5174/?thread=a"),
            None,
            &home,
            false
        ));
        assert!(!caller_allowed(
            &url("http://127.0.0.1:5173/"),
            None,
            &home,
            true
        ));
    }

    fn app() -> App<MockRuntime> {
        mock_builder()
            .manage(ServerPin::default())
            .manage(crate::CommittedPage::default())
            .manage(capability::ServerGrants::default())
            .manage(NativeUpdateState::default())
            .invoke_handler(tauri::generate_handler![
                haptic_tap,
                save_media,
                native_update_status,
                check_native_update,
                relaunch_app,
                crate::probe_server
            ])
            .build(tauri::generate_context!(test = true))
            .unwrap()
    }

    fn window(app: &App<MockRuntime>, page: &str) -> WebviewWindow<MockRuntime> {
        WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url(page)))
            .build()
            .unwrap()
    }

    fn invoke_json(
        window: &WebviewWindow<MockRuntime>,
        cmd: &str,
        body: Value,
    ) -> Result<Value, String> {
        let page = window.url().unwrap();
        get_ipc_response(
            window,
            InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: page,
                body: InvokeBody::Json(body),
                headers: tauri::http::HeaderMap::default(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
        .map(|response| response.deserialize::<Value>().unwrap())
        .map_err(|err| err.to_string())
    }

    fn invoke(window: &WebviewWindow<MockRuntime>, cmd: &str, body: Value) -> Result<(), String> {
        invoke_json(window, cmd, body).map(|_| ())
    }

    fn pin(app: &App<MockRuntime>, server: &str) {
        let server = url(server);
        capability::grant_server(app.handle(), &server).unwrap();
        *app.state::<ServerPin>().0.lock().unwrap() = Some(server);
    }

    fn tap() -> Value {
        json!({ "style": "light" })
    }

    #[test]
    fn a_remote_page_needs_its_server_capability() {
        let app = app();
        let main = window(&app, "http://127.0.0.1:5173/");
        let refused = invoke(&main, "haptic_tap", tap()).unwrap_err();
        assert!(refused.contains("not allowed"), "{refused}");
        pin(&app, "http://127.0.0.1:5173");
        assert_eq!(invoke(&main, "haptic_tap", tap()), Ok(()));
    }

    #[test]
    fn a_previously_pinned_server_keeps_its_capability_but_not_native_commands() {
        let app = app();
        let main = window(&app, "http://127.0.0.1:5173/");
        pin(&app, "http://127.0.0.1:5173");
        pin(&app, "https://mac.tail1234.ts.net");
        assert_eq!(
            invoke(&main, "haptic_tap", tap()),
            Err(format!("{DENIED:?}"))
        );
        main.navigate(url("https://mac.tail1234.ts.net/?thread=a"))
            .unwrap();
        assert_eq!(invoke(&main, "haptic_tap", tap()), Ok(()));
    }

    #[test]
    fn a_server_page_never_reaches_the_launch_commands() {
        let app = app();
        let main = window(&app, "http://127.0.0.1:5173/");
        pin(&app, "http://127.0.0.1:5173");
        let refused = invoke(
            &main,
            "probe_server",
            json!({ "url": "http://127.0.0.1:1" }),
        )
        .unwrap_err();
        assert!(refused.contains("not allowed"), "{refused}");
    }

    #[test]
    fn the_launch_page_still_reaches_its_commands() {
        let app = app();
        let main = window(&app, "tauri://localhost/");
        let failed = invoke(&main, "probe_server", json!({ "url": "not an address" })).unwrap_err();
        assert!(!failed.contains("not allowed"), "{failed}");
        assert_eq!(
            invoke(&main, "haptic_tap", tap()),
            Err(format!("{DENIED:?}"))
        );
    }
    fn save(url: &str) -> Value {
        json!({ "url": url, "filename": "clip.mp4" })
    }

    #[test]
    fn save_media_is_gated_like_every_native_command() {
        let app = app();
        let main = window(&app, "http://127.0.0.1:5173/");
        let refused =
            invoke(&main, "save_media", save("/local-video?path=/tmp/a.mp4")).unwrap_err();
        assert!(refused.contains("not allowed"), "{refused}");
        pin(&app, "http://127.0.0.1:5173");
        pin(&app, "https://mac.tail1234.ts.net");
        assert_eq!(
            invoke(&main, "save_media", save("/local-video?path=/tmp/a.mp4")),
            Err(format!("{DENIED:?}"))
        );
    }

    #[test]
    fn save_media_refuses_other_origins_before_asking_where_to_save() {
        let app = app();
        let main = window(&app, "http://127.0.0.1:5173/");
        pin(&app, "http://127.0.0.1:5173");
        for target in [
            "http://127.0.0.1:5174/x.png",
            "https://127.0.0.1:5173/x.png",
            "//evil.example/x.png",
            "file:///etc/hosts",
        ] {
            assert_eq!(
                invoke(&main, "save_media", save(target)),
                Err(format!("{NOT_SAME_ORIGIN:?}")),
                "{target}"
            );
        }
        let both = json!({ "url": "/x.png", "dataBase64": "AA==", "filename": "x.png" });
        assert!(
            invoke(&main, "save_media", both)
                .unwrap_err()
                .contains("either")
        );
        let huge = "A".repeat(MAX_INLINE_MEDIA_BYTES.div_ceil(3) * 4 + 4);
        let oversized = invoke(
            &main,
            "save_media",
            json!({ "dataBase64": huge, "filename": "x.png" }),
        )
        .unwrap_err();
        assert!(oversized.contains("too large"), "{oversized}");
    }

    #[test]
    fn media_names_keep_only_a_clean_basename() {
        assert_eq!(media_file_name("clip.mp4"), "clip.mp4");
        assert_eq!(media_file_name("/Users/me/Movies/clip.mp4"), "clip.mp4");
        assert_eq!(media_file_name("..\\..\\Windows\\evil.png"), "evil.png");
        assert_eq!(media_file_name("../../etc/passwd"), "passwd");
        assert_eq!(media_file_name("a\u{0}b\nc\u{7f}.png"), "abc.png");
        assert_eq!(media_file_name("  shot: 1.png  "), "shot- 1.png");
        assert_eq!(media_file_name(".hidden.png"), "hidden.png");
        assert_eq!(media_file_name("trailing.png. . "), "trailing.png");
        assert_eq!(
            media_file_name("スクリーンショット.png"),
            "スクリーンショット.png"
        );
        for empty in ["", "   ", ".", "..", "/", "dir/", "\u{0}", "..."] {
            assert_eq!(media_file_name(empty), FALLBACK_MEDIA_NAME, "{empty:?}");
        }
    }

    #[test]
    fn long_media_names_keep_their_extension_within_the_limit() {
        let long = format!("{}.webm", "a".repeat(400));
        let name = media_file_name(&long);
        assert!(name.len() <= MAX_MEDIA_NAME_BYTES);
        assert!(name.ends_with("a.webm"));
        let wide = format!("{}.png", "é".repeat(300));
        let name = media_file_name(&wide);
        assert!(name.len() <= MAX_MEDIA_NAME_BYTES && name.strip_suffix(".png").is_some());
        let bare = "b".repeat(400);
        assert_eq!(media_file_name(&bare).len(), MAX_MEDIA_NAME_BYTES);
    }

    #[test]
    fn media_urls_resolve_only_on_the_page_origin() {
        let page = url("http://127.0.0.1:5173/?thread=a");
        assert_eq!(
            resolve_media_url(&page, "/local-image?path=%2Ftmp%2Fa.png#top")
                .unwrap()
                .as_str(),
            "http://127.0.0.1:5173/local-image?path=%2Ftmp%2Fa.png"
        );
        assert_eq!(
            resolve_media_url(&page, "http://127.0.0.1:5173/api/x")
                .unwrap()
                .as_str(),
            "http://127.0.0.1:5173/api/x"
        );
        for other in [
            "http://127.0.0.1:5174/a.png",
            "https://127.0.0.1:5173/a.png",
            "http://localhost:5173/a.png",
            "//evil.example/a.png",
            "http://evil.example/a.png",
            "http://user:pass@127.0.0.1:5173/a.png",
            "blob:http://127.0.0.1:5173/0b1c",
            "data:image/png;base64,AA==",
            "file:///etc/hosts",
            "javascript:alert(1)",
        ] {
            assert_eq!(
                resolve_media_url(&page, other),
                Err(NOT_SAME_ORIGIN.into()),
                "{other}"
            );
        }
        let tailnet = url("https://mac.tail1234.ts.net/");
        assert!(resolve_media_url(&tailnet, "/local-video?path=%2Fa.mp4").is_ok());
        assert!(
            resolve_media_url(&tailnet, "https://mac.tail1234.ts.net.evil.example/a.mp4").is_err()
        );
    }

    #[test]
    fn inline_media_is_decoded_within_its_cap() {
        assert_eq!(decode_inline_media("aGVsbG8="), Ok(b"hello".to_vec()));
        assert_eq!(decode_inline_media(" aGVsbG8=\n"), Ok(b"hello".to_vec()));
        assert!(
            decode_inline_media("not base64!")
                .unwrap_err()
                .contains("couldn't be read")
        );
        assert!(decode_inline_media("").unwrap_err().contains("empty"));
        let cap = MAX_INLINE_MEDIA_BYTES.div_ceil(3) * 4;
        assert!(
            decode_inline_media(&"A".repeat(cap + 4))
                .unwrap_err()
                .contains("too large")
        );
        assert!(
            decode_inline_media(&"A".repeat(cap))
                .unwrap_err()
                .contains("too large")
        );
        let largest =
            base64::engine::general_purpose::STANDARD.encode(vec![7u8; MAX_INLINE_MEDIA_BYTES]);
        assert_eq!(largest.len(), cap);
        assert_eq!(
            decode_inline_media(&largest).map(|bytes| bytes.len()),
            Ok(MAX_INLINE_MEDIA_BYTES)
        );
    }

    #[test]
    fn a_save_takes_exactly_one_source() {
        let page = url("http://127.0.0.1:5173/");
        assert_eq!(
            media_source(&page, None, Some("aGk=")),
            Ok(MediaSource::Inline(b"hi".to_vec()))
        );
        assert_eq!(
            media_source(&page, Some("/a.png"), None),
            Ok(MediaSource::Remote(url("http://127.0.0.1:5173/a.png")))
        );
        assert!(media_source(&page, None, None).is_err());
        assert!(media_source(&page, Some("/a.png"), Some("aGk=")).is_err());
    }

    fn serve_once(
        response: &'static str,
    ) -> (String, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
        use std::io::Read;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = hits.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else {
                    return;
                };
                counted.fetch_add(1, Ordering::SeqCst);
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let _ = stream.write_all(response.as_bytes());
            }
        });
        (format!("http://{addr}"), hits)
    }

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ren-native-test-{label}-{}", unique_token()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    fn save_remote(server: &str, path: &str, dest: &Path) -> Result<(), String> {
        let target = resolve_media_url(&url(server), path)?;
        tauri::async_runtime::block_on(write_media(MediaSource::Remote(target), dest))
    }

    #[test]
    fn streams_same_origin_media_to_the_chosen_file() {
        let (server, _) = serve_once(
            "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: 11\r\nConnection: close\r\n\r\nhello video",
        );
        let dir = temp_dir("stream");
        let dest = dir.join("clip.mp4");
        assert_eq!(
            save_remote(&server, "/local-video?path=%2Fa.mp4", &dest),
            Ok(())
        );
        assert_eq!(std::fs::read(&dest).unwrap(), b"hello video");
        assert_eq!(entries(&dir), vec!["clip.mp4".to_string()]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn never_follows_a_redirect() {
        let (elsewhere, followed) =
            serve_once("HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\nsecret");
        let redirect: &'static str = Box::leak(
      format!("HTTP/1.1 302 Found\r\nLocation: {elsewhere}/x\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").into_boxed_str(),
    );
        let (server, _) = serve_once(redirect);
        let dir = temp_dir("redirect");
        let dest = dir.join("a.png");
        assert_eq!(
            save_remote(&server, "/local-image?path=%2Fa.png", &dest),
            Err(NOT_SAME_ORIGIN.into())
        );
        assert_eq!(followed.load(Ordering::SeqCst), 0);
        assert_eq!(entries(&dir), Vec::<String>::new());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_failed_download_leaves_nothing_behind() {
        let (server, _) =
            serve_once("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        let dir = temp_dir("missing");
        let dest = dir.join("a.png");
        std::fs::write(&dest, b"kept").unwrap();
        assert_eq!(
            save_remote(&server, "/local-image?path=%2Fa.png", &dest),
            Err("The server answered 404.".into())
        );
        assert_eq!(std::fs::read(&dest).unwrap(), b"kept");
        assert_eq!(entries(&dir), vec!["a.png".to_string()]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_cut_off_download_leaves_nothing_behind() {
        let (server, _) = serve_once(
            "HTTP/1.1 200 OK\r\nContent-Length: 1000\r\nConnection: close\r\n\r\npartial",
        );
        let dir = temp_dir("cut");
        let dest = dir.join("a.mp4");
        assert_eq!(
            save_remote(&server, "/local-video?path=%2Fa.mp4", &dest),
            Err(DOWNLOAD_FAILED.into())
        );
        assert_eq!(entries(&dir), Vec::<String>::new());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn inline_media_replaces_the_chosen_file_atomically() {
        let dir = temp_dir("inline");
        let dest = dir.join("a.png");
        std::fs::write(&dest, b"old").unwrap();
        assert_eq!(
            tauri::async_runtime::block_on(write_media(
                MediaSource::Inline(b"new".to_vec()),
                &dest
            )),
            Ok(())
        );
        assert_eq!(std::fs::read(&dest).unwrap(), b"new");
        assert_eq!(entries(&dir), vec!["a.png".to_string()]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn each_share_gets_its_own_folder_and_old_ones_are_pruned() {
        let root = temp_dir("share");
        let first = share_dir(&root).unwrap();
        let second = share_dir(&root).unwrap();
        assert_ne!(first, second);
        std::fs::write(first.join("a.png"), b"a").unwrap();
        assert_eq!(entries(&root).len(), 2);
        prune_share_dir(&root, Duration::from_secs(3600));
        assert_eq!(entries(&root).len(), 2);
        std::thread::sleep(Duration::from_millis(20));
        prune_share_dir(&root, Duration::from_millis(1));
        assert_eq!(entries(&root), Vec::<String>::new());
        prune_share_dir(&root.join("missing"), Duration::ZERO);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn updater_commands_enforce_caller_allowed_and_reject_unpinned_or_mismatched_origins() {
        for cmd in [
            "native_update_status",
            "check_native_update",
            "relaunch_app",
        ] {
            let remote = app();
            let main = window(&remote, "http://127.0.0.1:5173/");
            let refused = invoke(&main, cmd, json!({})).unwrap_err();
            assert!(refused.contains("not allowed"), "{cmd}: {refused}");
            pin(&remote, "http://127.0.0.1:5173");
            pin(&remote, "https://mac.tail1234.ts.net");
            assert_eq!(
                invoke(&main, cmd, json!({})),
                Err(format!("{DENIED:?}")),
                "{cmd}"
            );
            let launch = app();
            let launch_main = window(&launch, "tauri://localhost/");
            assert_eq!(
                invoke(&launch_main, cmd, json!({})),
                Err(format!("{DENIED:?}")),
                "{cmd}"
            );
        }
    }

    #[test]
    fn relaunch_app_rejects_relaunch_when_no_update_is_ready() {
        let app = app();
        let main = window(&app, "http://127.0.0.1:5173/");
        pin(&app, "http://127.0.0.1:5173");
        for status in [
            NativeUpdateStatus::Idle,
            NativeUpdateStatus::Checking,
            NativeUpdateStatus::Installing {
                version: "0.29.0".into(),
            },
            NativeUpdateStatus::Error {
                message: "offline".into(),
            },
        ] {
            app.state::<NativeUpdateState>().set_for_test(status);
            assert_eq!(
                invoke(&main, "relaunch_app", json!({})),
                Err(format!("{NO_UPDATE_READY:?}"))
            );
        }
    }

    #[test]
    fn native_update_status_and_dev_check_return_serialized_status() {
        let app = app();
        let main = window(&app, "http://127.0.0.1:5173/");
        pin(&app, "http://127.0.0.1:5173");
        assert_eq!(
            invoke_json(&main, "native_update_status", json!({})),
            Ok(json!({ "status": "idle" }))
        );
        assert_eq!(
            invoke_json(&main, "check_native_update", json!({})),
            Ok(json!({ "status": "idle" }))
        );
        assert_eq!(
            invoke_json(&main, "check_native_update", json!({ "automatic": true })),
            Ok(json!({ "status": "idle" }))
        );
        app.state::<NativeUpdateState>()
            .set_for_test(NativeUpdateStatus::Ready {
                version: "0.29.0".into(),
            });
        assert_eq!(
            invoke_json(&main, "native_update_status", json!({})),
            Ok(json!({ "status": "ready", "version": "0.29.0" }))
        );
    }

    #[test]
    fn notify_native_update_checks_caller_allowed_before_notifying() {
        let app = app();
        assert!(!notify_native_update(app.handle()));
        let main = window(&app, "http://127.0.0.1:5173/");
        assert!(!notify_native_update(app.handle()));
        pin(&app, "https://mac.tail1234.ts.net");
        assert!(!notify_native_update(app.handle()));
        pin(&app, "http://127.0.0.1:5173");
        assert!(notify_native_update(app.handle()));
        main.navigate(url("tauri://localhost/")).unwrap();
        assert!(!notify_native_update(app.handle()));
    }

    #[test]
    fn notify_native_wake_checks_caller_allowed_and_committed_document_before_notifying() {
        use crate::navigation::NativeWakeReason;

        let app = app();
        assert!(!notify_native_wake(
            app.handle(),
            NativeWakeReason::Foreground
        ));
        let main = window(&app, "http://127.0.0.1:5173/");
        assert!(!notify_native_wake(app.handle(), NativeWakeReason::Network));

        pin(&app, "http://127.0.0.1:5173");
        app.state::<crate::CommittedPage>()
            .set_committed(url("tauri://localhost/"));
        app.state::<crate::CommittedPage>()
            .set_loading(url("http://127.0.0.1:5173/"));
        assert!(!notify_native_wake(
            app.handle(),
            NativeWakeReason::Foreground
        ));
        assert!(!notify_native_wake(app.handle(), NativeWakeReason::Network));

        app.state::<crate::CommittedPage>()
            .set_committed(url("http://127.0.0.1:5173/"));
        assert!(notify_native_wake(
            app.handle(),
            NativeWakeReason::Foreground
        ));
        assert!(notify_native_wake(app.handle(), NativeWakeReason::Network));

        app.state::<crate::CommittedPage>()
            .set_loading(url("tauri://localhost/?setup"));
        assert!(!notify_native_wake(app.handle(), NativeWakeReason::Network));

        app.state::<crate::CommittedPage>()
            .set_committed(url("http://127.0.0.1:5173/?thread=abc"));
        pin(&app, "https://mac.tail1234.ts.net");
        assert!(!notify_native_wake(
            app.handle(),
            NativeWakeReason::Foreground
        ));

        pin(&app, "http://127.0.0.1:5173");
        main.navigate(url("tauri://localhost/")).unwrap();
        assert!(!notify_native_wake(app.handle(), NativeWakeReason::Network));
    }

    #[test]
    fn wake_target_origin_blocks_provisional_cross_origin_and_normalizes_default_ports() {
        let home = url("tauri://localhost");
        let server = url("https://mac.tail1234.ts.net:443");
        let live = url("https://mac.tail1234.ts.net/?thread=1");
        let committed_home = url("tauri://localhost/");

        assert_eq!(
            wake_target_origin(
                &live,
                Some(&committed_home),
                Some(&live),
                Some(&server),
                &home,
                false
            ),
            None
        );
        assert_eq!(
            wake_target_origin(&live, None, Some(&live), Some(&server), &home, false),
            None
        );
        assert_eq!(
            wake_target_origin(&live, Some(&live), None, Some(&server), &home, false),
            Some("https://mac.tail1234.ts.net".into())
        );
        assert_eq!(
            wake_target_origin(
                &live,
                Some(&live),
                Some(&committed_home),
                Some(&server),
                &home,
                false
            ),
            None
        );
    }

    #[test]
    fn serialized_update_checks_join_in_flight_work_and_keep_ready_state() {
        use std::sync::Arc;
        use std::sync::atomic::AtomicUsize;

        let state = Arc::new(NativeUpdateState::default());
        let runs = Arc::new(AtomicUsize::new(0));
        let (gate_tx, mut gate_rx) = tauri::async_runtime::channel::<()>(1);
        let (started_tx, mut started_rx) = tauri::async_runtime::channel::<()>(1);

        let (first, second, third) = tauri::async_runtime::block_on(async {
            let s1 = state.clone();
            let r1 = runs.clone();
            let task1 = tauri::async_runtime::spawn(async move {
                s1.run_serialized(|| async {
                    r1.fetch_add(1, Ordering::SeqCst);
                    let _ = started_tx.send(()).await;
                    let _ = gate_rx.recv().await;
                    s1.set_installing("0.29.0".into());
                    NativeUpdateStatus::Ready {
                        version: "0.29.0".into(),
                    }
                })
                .await
            });

            started_rx.recv().await;
            assert_eq!(state.snapshot(), NativeUpdateStatus::Checking);

            let s2 = state.clone();
            let r2 = runs.clone();
            let task2 = tauri::async_runtime::spawn(async move {
                s2.run_serialized(|| async {
                    r2.fetch_add(1, Ordering::SeqCst);
                    NativeUpdateStatus::Idle
                })
                .await
            });

            for _ in 0..200 {
                if state.waiter_count() == 1 {
                    break;
                }
                let _ = tauri::async_runtime::spawn_blocking(|| {
                    std::thread::sleep(Duration::from_millis(2));
                })
                .await;
            }
            assert_eq!(state.waiter_count(), 1);

            let _ = gate_tx.send(()).await;
            let first = task1.await.unwrap();
            let second = task2.await.unwrap();
            assert_eq!(state.waiter_count(), 0);
            let third = state
                .run_serialized(|| async {
                    runs.fetch_add(1, Ordering::SeqCst);
                    NativeUpdateStatus::Idle
                })
                .await;
            (first, second, third)
        });

        assert_eq!(runs.load(Ordering::SeqCst), 1);
        let ready = NativeUpdateStatus::Ready {
            version: "0.29.0".into(),
        };
        assert_eq!(first, (ready.clone(), true));
        assert_eq!(second, (ready.clone(), false));
        assert_eq!(third, (ready.clone(), false));
        assert_eq!(state.snapshot(), ready);
    }

    #[test]
    fn failed_or_cancelled_update_check_wakes_waiters_and_can_be_retried() {
        use std::sync::Arc;

        let state = Arc::new(NativeUpdateState::default());
        let err_outcome = tauri::async_runtime::block_on(state.run_serialized(|| async {
            NativeUpdateStatus::Error {
                message: "offline".into(),
            }
        }));
        assert_eq!(
            err_outcome,
            (
                NativeUpdateStatus::Error {
                    message: "offline".into()
                },
                true
            )
        );

        let (started_tx, mut started_rx) = tauri::async_runtime::channel::<()>(1);
        let (_hold_tx, mut hold_rx) = tauri::async_runtime::channel::<()>(1);
        let (waiter_outcome, retry_outcome) = tauri::async_runtime::block_on(async {
            let s1 = state.clone();
            let leader = tauri::async_runtime::spawn(async move {
                s1.run_serialized(|| async {
                    s1.set_installing("0.29.0".into());
                    let _ = started_tx.send(()).await;
                    let _ = hold_rx.recv().await;
                    NativeUpdateStatus::Ready {
                        version: "0.29.0".into(),
                    }
                })
                .await
            });

            started_rx.recv().await;
            assert_eq!(
                state.snapshot(),
                NativeUpdateStatus::Installing {
                    version: "0.29.0".into()
                }
            );

            let s2 = state.clone();
            let waiter = tauri::async_runtime::spawn(async move {
                s2.run_serialized(|| async { NativeUpdateStatus::Idle })
                    .await
            });

            for _ in 0..200 {
                if state.waiter_count() == 1 {
                    break;
                }
                let _ = tauri::async_runtime::spawn_blocking(|| {
                    std::thread::sleep(Duration::from_millis(2));
                })
                .await;
            }
            assert_eq!(state.waiter_count(), 1);

            leader.abort();
            let _ = leader.await;
            let waiter_outcome = waiter.await.unwrap();
            assert_eq!(state.snapshot(), NativeUpdateStatus::Idle);
            assert_eq!(state.waiter_count(), 0);

            let retry_outcome = state
                .run_serialized(|| async {
                    NativeUpdateStatus::Ready {
                        version: "0.29.0".into(),
                    }
                })
                .await;
            (waiter_outcome, retry_outcome)
        });

        assert_eq!(waiter_outcome, (NativeUpdateStatus::Idle, false));
        assert_eq!(
            retry_outcome,
            (
                NativeUpdateStatus::Ready {
                    version: "0.29.0".into()
                },
                true
            )
        );
    }

    #[test]
    fn background_update_checks_honor_ttl_error_retry_and_manual_force() {
        use std::sync::atomic::AtomicUsize;

        let state = NativeUpdateState::default();
        let runs = AtomicUsize::new(0);
        let t0 = UNIX_EPOCH + Duration::from_hours(500_000);
        let clock = std::sync::Mutex::new(t0);
        let now = || *clock.lock().unwrap();

        assert!(state.is_background_check_due_at(t0));
        let first = tauri::async_runtime::block_on(state.run_serialized_at(false, now, || async {
            runs.fetch_add(1, Ordering::SeqCst);
            NativeUpdateStatus::Idle
        }));
        assert_eq!(first, (NativeUpdateStatus::Idle, true));
        assert_eq!(runs.load(Ordering::SeqCst), 1);
        assert!(
            !state.is_background_check_due_at(t0 + BACKGROUND_UPDATE_TTL - Duration::from_secs(1))
        );

        *clock.lock().unwrap() = t0 + BACKGROUND_UPDATE_TTL - Duration::from_secs(1);
        let skipped =
            tauri::async_runtime::block_on(state.run_serialized_at(false, now, || async {
                runs.fetch_add(1, Ordering::SeqCst);
                NativeUpdateStatus::Idle
            }));
        assert_eq!(skipped, (NativeUpdateStatus::Idle, false));
        assert_eq!(runs.load(Ordering::SeqCst), 1);

        let forced = tauri::async_runtime::block_on(state.run_serialized_at(true, now, || async {
            runs.fetch_add(1, Ordering::SeqCst);
            NativeUpdateStatus::Error {
                message: "offline".into(),
            }
        }));
        assert_eq!(
            forced,
            (
                NativeUpdateStatus::Error {
                    message: "offline".into()
                },
                true
            )
        );
        assert_eq!(runs.load(Ordering::SeqCst), 2);

        let err_at = now();
        assert!(!state.is_background_check_due_at(
            err_at + BACKGROUND_ERROR_RETRY_TTL - Duration::from_secs(1)
        ));
        assert!(state.is_background_check_due_at(err_at + BACKGROUND_ERROR_RETRY_TTL));

        *clock.lock().unwrap() = err_at + BACKGROUND_ERROR_RETRY_TTL;
        let retried =
            tauri::async_runtime::block_on(state.run_serialized_at(false, now, || async {
                runs.fetch_add(1, Ordering::SeqCst);
                NativeUpdateStatus::Idle
            }));
        assert_eq!(retried, (NativeUpdateStatus::Idle, true));
        assert_eq!(runs.load(Ordering::SeqCst), 3);

        let idle_at = now();
        assert!(state.is_background_check_due_at(idle_at + BACKGROUND_UPDATE_TTL));
        assert!(state.is_background_check_due_at(idle_at - Duration::from_secs(60)));

        *clock.lock().unwrap() = idle_at + BACKGROUND_UPDATE_TTL;
        let ready = tauri::async_runtime::block_on(state.run_serialized_at(false, now, || async {
            runs.fetch_add(1, Ordering::SeqCst);
            NativeUpdateStatus::Ready {
                version: "0.3.0".into(),
            }
        }));
        assert_eq!(
            ready,
            (
                NativeUpdateStatus::Ready {
                    version: "0.3.0".into()
                },
                true
            )
        );
        assert!(!state.is_background_check_due_at(idle_at + BACKGROUND_UPDATE_TTL * 10));

        assert!(is_update_check_disabled_value(Some("1")));
        assert!(is_update_check_disabled_value(Some(" TRUE ")));
        assert!(!is_update_check_disabled_value(Some("0")));
        assert!(!is_update_check_disabled_value(None));
    }

    #[test]
    fn in_flight_guard_recovers_from_a_poisoned_mutex_while_unwinding() {
        let state = std::sync::Arc::new(NativeUpdateState::default());
        let (tx, mut rx) = tauri::async_runtime::channel(1);
        let poisoned = state.clone();
        let _ = std::thread::spawn(move || {
            let mut inner = crate::lock_unpoisoned(&poisoned.inner);
            inner.in_flight = true;
            inner.status = NativeUpdateStatus::Checking;
            inner.waiters.push(tx);
            std::panic::resume_unwind(Box::new("poison"));
        })
        .join();
        assert!(state.inner.is_poisoned());
        let unwinding = state.clone();
        let result = std::thread::spawn(move || {
            let _guard = InFlightGuard {
                state: &unwinding,
                finished: false,
            };
            std::panic::resume_unwind(Box::new("unwind with guard"));
        })
        .join();
        assert!(result.is_err());
        assert_eq!(state.snapshot(), NativeUpdateStatus::Idle);
        assert_eq!(state.waiter_count(), 0);
        assert_eq!(
            tauri::async_runtime::block_on(rx.recv()),
            Some(NativeUpdateStatus::Idle)
        );
    }
}
