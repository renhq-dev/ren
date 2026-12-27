use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(any(target_os = "ios", test))]
use std::time::Duration;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use serde::Serialize;
#[cfg(desktop)]
use tauri::Manager;
use tauri::{Runtime, Url, Webview};

use crate::native::auth::authorized_page;
use crate::navigation::same_origin;
use crate::probe::no_redirect_client;

pub const MAX_INLINE_MEDIA_BYTES: usize = 32 * 1024 * 1024;
pub const FALLBACK_MEDIA_NAME: &str = "ren-media";
const MAX_MEDIA_NAME_BYTES: usize = 200;
const MAX_EXTENSION_BYTES: usize = 16;
pub(crate) const NOT_SAME_ORIGIN: &str = "Only media from this server can be saved.";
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
    &text[..text.floor_char_boundary(max)]
}

pub fn media_file_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| if c == ':' { '-' } else { c })
        .collect();
    let name = cleaned.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if name.is_empty() {
        return FALLBACK_MEDIA_NAME.into();
    }
    if name.len() <= MAX_MEDIA_NAME_BYTES {
        return name.into();
    }
    let truncated = match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() && extension.len() <= MAX_EXTENSION_BYTES => {
            let stem = truncate_to(stem, MAX_MEDIA_NAME_BYTES - extension.len() - 1)
                .trim_end_matches(|c: char| c == '.' || c.is_whitespace());
            if stem.is_empty() {
                String::new()
            } else {
                format!("{stem}.{extension}")
            }
        }
        _ => truncate_to(name, MAX_MEDIA_NAME_BYTES)
            .trim_end_matches(|c: char| c == '.' || c.is_whitespace())
            .into(),
    };
    if truncated.is_empty() {
        FALLBACK_MEDIA_NAME.into()
    } else {
        truncated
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
    dest.file_name()?;
    Some(parent.join(format!(".ren-{}.part", unique_token())))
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
    if status == reqwest::StatusCode::PARTIAL_CONTENT {
        return Err(DOWNLOAD_FAILED.into());
    }
    let mut empty = true;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| DOWNLOAD_FAILED.to_string())?
    {
        empty &= chunk.is_empty();
        file.write_all(&chunk)
            .map_err(|_| WRITE_FAILED.to_string())?;
    }
    if empty {
        return Err("This file is empty.".into());
    }
    Ok(())
}

struct PartialFile<'a>(Option<&'a Path>);

impl Drop for PartialFile<'_> {
    fn drop(&mut self) {
        if let Some(path) = self.0 {
            let _ = std::fs::remove_file(path);
        }
    }
}

pub async fn write_media(source: MediaSource, dest: &Path) -> Result<(), String> {
    let partial = partial_path(dest).ok_or_else(|| WRITE_FAILED.to_string())?;
    let mut file = std::fs::File::create_new(&partial).map_err(|_| WRITE_FAILED.to_string())?;
    let mut cleanup = PartialFile(Some(&partial));
    match source {
        MediaSource::Remote(url) => {
            download_media(no_redirect_client()?, url, &mut file).await?;
        }
        MediaSource::Inline(bytes) => file
            .write_all(&bytes)
            .map_err(|_| WRITE_FAILED.to_string())?,
    }
    file.sync_all().map_err(|_| WRITE_FAILED.to_string())?;
    std::fs::rename(&partial, dest).map_err(|_| WRITE_FAILED.to_string())?;
    cleanup.0 = None;
    Ok(())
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
    static PRUNE: std::sync::Once = std::sync::Once::new();
    PRUNE.call_once(|| prune_share_dir(root, Duration::from_hours(1)));
    let dir = root.join(unique_token());
    std::fs::create_dir_all(&dir).map_err(|_| WRITE_FAILED.to_string())?;
    Ok(dir)
}

#[cfg(any(target_os = "ios", test))]
struct MediaShare {
    dir: PathBuf,
    sender: tokio::sync::mpsc::Sender<Result<bool, String>>,
}

#[cfg(any(target_os = "ios", test))]
impl Drop for MediaShare {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[cfg(any(target_os = "ios", test))]
async fn share_media(
    root: &Path,
    source: MediaSource,
    name: &str,
    present: impl FnOnce(PathBuf, MediaShare) -> Result<(), String>,
) -> Result<SaveOutcome, String> {
    let (sender, mut receiver) = tokio::sync::mpsc::channel(1);
    let share = MediaShare {
        dir: share_dir(root)?,
        sender,
    };
    let dest = share.dir.join(name);
    write_media(source, &dest).await?;
    present(dest, share)?;
    let saved = receiver
        .recv()
        .await
        .ok_or_else(|| "Couldn't open the share sheet.".to_string())??;
    Ok(SaveOutcome { saved })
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
        share_media(
            &std::env::temp_dir().join("ren-save-media"),
            source,
            &name,
            |dest, share| {
                webview
                    .with_webview(move |platform| {
                        let _ = share_sheet::present(&platform, &dest, share);
                    })
                    .map_err(|err| err.to_string())
            },
        )
        .await
    }
}

#[cfg(target_os = "ios")]
#[allow(unsafe_code)]
mod share_sheet {
    use std::path::Path;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::Bool;
    use objc2::{MainThreadMarker, MainThreadOnly, Message};
    use objc2_core_foundation::{CGPoint, CGRect, CGSize};
    use objc2_foundation::{NSArray, NSError, NSString, NSURL};
    use objc2_ui_kit::{
        UIActivityType, UIActivityViewController, UIPopoverArrowDirection, UIView, UIViewController,
    };

    pub(super) fn present(
        webview: &tauri::webview::PlatformWebview,
        file: &Path,
        share: super::MediaShare,
    ) -> Option<()> {
        let mtm = MainThreadMarker::new()?;
        let view = unsafe { webview.inner().cast::<UIView>().as_ref() }?;
        let root = unsafe {
            webview
                .view_controller()
                .cast::<UIViewController>()
                .as_ref()
        }?;
        let mut host: Retained<UIViewController> = root.retain();
        while let Some(next) = host.presentedViewController() {
            if next.isBeingDismissed() {
                break;
            }
            host = next;
        }
        let path = NSString::from_str(file.to_str()?);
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
                let _ = share.sender.try_send(outcome);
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
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native::test_support::url;
    use std::sync::Arc;
    use std::sync::atomic::AtomicUsize;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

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
        let ipv6_loopback = url("http://[::1]:5173/?thread=a");
        assert_eq!(
            resolve_media_url(&ipv6_loopback, "/local-image?path=%2Ftmp%2Fa.png")
                .unwrap()
                .as_str(),
            "http://[::1]:5173/local-image?path=%2Ftmp%2Fa.png"
        );
        assert_eq!(
            resolve_media_url(&ipv6_loopback, "http://[::2]:5173/a.png"),
            Err(NOT_SAME_ORIGIN.into())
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

    struct TestServer {
        origin: String,
        hits: Arc<AtomicUsize>,
        worker: tauri::async_runtime::JoinHandle<()>,
    }

    impl Drop for TestServer {
        fn drop(&mut self) {
            self.worker.abort();
            if let Err(tauri::Error::JoinError(err)) =
                tauri::async_runtime::block_on(&mut self.worker)
                && err.is_panic()
                && !std::thread::panicking()
            {
                std::panic::resume_unwind(err.into_panic());
            }
        }
    }

    fn serve_once(response: impl Into<String>) -> TestServer {
        let response = response.into();
        let listener =
            tauri::async_runtime::block_on(tokio::net::TcpListener::bind("127.0.0.1:0")).unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let hits = Arc::new(AtomicUsize::new(0));
        let counted = hits.clone();
        let worker = tauri::async_runtime::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            counted.fetch_add(1, Ordering::SeqCst);
            let mut request = [0; 2048];
            let mut len = 0;
            while !request[..len].ends_with(b"\r\n\r\n") {
                let read = stream.read(&mut request[len..]).await.unwrap();
                assert_ne!(read, 0, "incomplete request headers");
                len += read;
            }
            stream.write_all(response.as_bytes()).await.unwrap();
        });
        TestServer {
            origin,
            hits,
            worker,
        }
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

    fn save_remote(server: &TestServer, path: &str, dest: &Path) -> Result<(), String> {
        let target = resolve_media_url(&url(&server.origin), path)?;
        tauri::async_runtime::block_on(async {
            tokio::time::timeout(
                Duration::from_secs(5),
                write_media(MediaSource::Remote(target), dest),
            )
            .await
            .expect("media download timed out")
        })
    }

    #[test]
    fn streams_same_origin_media_to_the_chosen_file() {
        let server = serve_once(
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
        let elsewhere =
            serve_once("HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\nsecret");
        let server = serve_once(format!(
            "HTTP/1.1 302 Found\r\nLocation: {}/x\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            elsewhere.origin
        ));
        let dir = temp_dir("redirect");
        let dest = dir.join("a.png");
        assert_eq!(
            save_remote(&server, "/local-image?path=%2Fa.png", &dest),
            Err(NOT_SAME_ORIGIN.into())
        );
        assert_eq!(elsewhere.hits.load(Ordering::SeqCst), 0);
        assert_eq!(entries(&dir), Vec::<String>::new());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_failed_download_leaves_nothing_behind() {
        let server =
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
        let server = serve_once(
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
    fn incomplete_success_responses_never_replace_the_destination() {
        let dir = temp_dir("incomplete");
        let dest = dir.join("clip.mp4");
        std::fs::write(&dest, b"original").unwrap();
        for response in [
            "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-2/9\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc",
        ] {
            let server = serve_once(response);
            assert!(save_remote(&server, "/clip.mp4", &dest).is_err());
            assert_eq!(std::fs::read(&dest).unwrap(), b"original");
            assert_eq!(entries(&dir), ["clip.mp4"]);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn cancelling_a_pending_save_removes_only_its_partial_file() {
        let dir = temp_dir("cancel");
        let dest = dir.join("clip.mp4");
        std::fs::write(&dest, b"original").unwrap();
        tauri::async_runtime::block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let target = url(&format!(
                "http://{}/clip.mp4",
                listener.local_addr().unwrap()
            ));
            let mut save = Box::pin(write_media(MediaSource::Remote(target), &dest));
            std::future::poll_fn(|cx| {
                assert!(save.as_mut().poll(cx).is_pending());
                std::task::Poll::Ready(())
            })
            .await;
            assert_eq!(entries(&dir).len(), 2);
        });
        assert_eq!(entries(&dir), ["clip.mp4"]);
        assert_eq!(std::fs::read(&dest).unwrap(), b"original");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_long_user_chosen_name_leaves_room_for_staging() {
        let dir = temp_dir("long");
        let dest = dir.join(format!("{}.png", "a".repeat(250)));
        std::fs::write(&dest, b"original").unwrap();
        tauri::async_runtime::block_on(write_media(MediaSource::Inline(b"new".to_vec()), &dest))
            .unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"new");
        assert_eq!(entries(&dir).len(), 1);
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
    fn share_staging_lasts_until_the_sheet_releases_it() {
        let root = temp_dir("sheet");
        let source = || MediaSource::Inline(b"photo".to_vec());
        let mut sheet = None;
        let outcome =
            tauri::async_runtime::block_on(share_media(&root, source(), "a.png", |path, share| {
                assert_eq!(std::fs::read(path).unwrap(), b"photo");
                share.sender.try_send(Ok(false)).unwrap();
                sheet = Some(share);
                Ok(())
            }));
        assert_eq!(outcome, Ok(SaveOutcome { saved: false }));
        let active = &sheet.as_ref().unwrap().dir;
        std::fs::File::open(active)
            .unwrap()
            .set_modified(UNIX_EPOCH)
            .unwrap();
        for result in [Ok(()), Err("unavailable".to_string())] {
            let outcome =
                tauri::async_runtime::block_on(share_media(&root, source(), "b.png", |_, _| {
                    result
                }));
            assert!(outcome.is_err());
            assert_eq!(entries(&root).len(), 1);
            assert!(active.join("a.png").is_file());
        }
        drop(sheet);
        assert_eq!(entries(&root), Vec::<String>::new());
        std::fs::remove_dir_all(root).unwrap();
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
    fn media_file_name_handles_mixed_dots_whitespace_and_truncation_without_empty_or_dotfiles() {
        assert_eq!(media_file_name(". ..foo"), "foo");
        assert_eq!(media_file_name("foo.\u{3000}."), "foo");
        assert_eq!(
            media_file_name(&format!(". {}a.png", ".".repeat(199))),
            "a.png"
        );
        assert_eq!(
            media_file_name(&format!(". {}{}", ".".repeat(200), "a".repeat(20))),
            "a".repeat(20)
        );
        assert_eq!(media_file_name(&format!("a{}b", ".".repeat(200))), "a.b");

        let long_ext = format!("{}.toolongextensionname", "a".repeat(250));
        let long_emoji = format!("{}.png", "😀".repeat(80));
        for raw in [
            long_ext.as_str(),
            long_emoji.as_str(),
            "../..\\a:b\0\r\n\x7f.png",
            "\u{00a0}..clip..\u{3000}",
        ] {
            let name = media_file_name(raw);
            assert!(
                !name.is_empty() && name.len() <= MAX_MEDIA_NAME_BYTES,
                "{raw:?}"
            );
            assert!(!name.starts_with('.') && !name.ends_with('.'), "{name:?}");
            assert!(
                !name.starts_with(char::is_whitespace) && !name.ends_with(char::is_whitespace),
                "{name:?}"
            );
            assert!(!name.contains(['/', '\\', ':']), "{name:?}");
            assert!(!name.chars().any(char::is_control), "{name:?}");
            let components: Vec<_> = Path::new(&name).components().collect();
            assert_eq!(components.len(), 1, "{name:?}");
            assert!(
                matches!(components[0], std::path::Component::Normal(_)),
                "{name:?}"
            );
        }
    }

    #[test]
    fn resolve_media_url_and_partial_path_enforce_origin_and_path_boundaries() {
        let tauri_origin = url("tauri://localhost/");
        assert_eq!(
            resolve_media_url(&tauri_origin, "/local-image?path=/a.png"),
            Err(NOT_SAME_ORIGIN.into())
        );
        assert_eq!(
            resolve_media_url(
                &url("https://mac.tail1234.ts.net/"),
                "https://user@mac.tail1234.ts.net/a.png"
            ),
            Err(NOT_SAME_ORIGIN.into())
        );
        assert!(decode_inline_media("data:image/png;base64,AA==").is_err());

        for invalid_dest in ["", "/", ".", "..", "/tmp/.."] {
            assert_eq!(
                partial_path(Path::new(invalid_dest)),
                None,
                "{invalid_dest}"
            );
        }
        for valid_dest in ["a.png", "/tmp/a.png", "/tmp/スクリーンショット.png"] {
            let dest = Path::new(valid_dest);
            let part = partial_path(dest).unwrap();
            assert_eq!(part.parent(), dest.parent());
            assert_ne!(part.as_path(), dest);
            let name = part.file_name().unwrap().to_string_lossy();
            assert!(name.starts_with('.') && name.ends_with(".part"), "{name}");
        }
    }

    #[test]
    fn fuzz_media_file_name_invariants() {
        const PIECES: &[&str] = &[
            "../",
            "..\\",
            "/",
            "\\",
            "\0",
            "\n",
            "\r",
            "\x7f",
            ":",
            ".",
            "..",
            " ",
            "\u{3000}",
            "\u{00a0}",
            "é",
            "日",
            "😀",
            ".png",
            ".webm",
            ".toolongextensionname",
            "clip",
        ];
        let long_ascii = "a".repeat(80);
        let long_dots = ".".repeat(80);
        let long_utf8 = "é".repeat(60);
        let mut rng = crate::tests::FuzzRng::new(0x4d65_6469_615f_0001);

        for _ in 0..500 {
            let count = rng.next_usize(12);
            let mut raw = String::new();
            for _ in 0..count {
                match rng.next_usize(10) {
                    0 => raw.push_str(&long_ascii),
                    1 => raw.push_str(&long_dots),
                    2 => raw.push_str(&long_utf8),
                    3 => {
                        let bytes = rng.next_bytes(8);
                        raw.push_str(&String::from_utf8_lossy(&bytes));
                    }
                    _ => raw.push_str(rng.choose(PIECES)),
                }
            }

            let name = media_file_name(&raw);
            assert!(!name.is_empty(), "empty output for {raw:?}");
            assert!(
                name.len() <= MAX_MEDIA_NAME_BYTES,
                "name len {} > cap for {raw:?}",
                name.len()
            );
            assert!(name != "." && name != "..", "traversal name for {raw:?}");
            assert!(
                !name.starts_with('.') && !name.ends_with('.'),
                "edge dot in {name:?} for {raw:?}"
            );
            assert!(
                !name.starts_with(char::is_whitespace) && !name.ends_with(char::is_whitespace),
                "edge whitespace in {name:?} for {raw:?}"
            );
            assert!(
                !name.contains(['/', '\\', ':']),
                "forbidden separator in {name:?} for {raw:?}"
            );
            assert!(
                !name.chars().any(char::is_control),
                "control char in {name:?} for {raw:?}"
            );
            let components: Vec<_> = Path::new(&name).components().collect();
            assert_eq!(
                components.len(),
                1,
                "multi-component path {name:?} for {raw:?}"
            );
            assert!(
                matches!(components[0], std::path::Component::Normal(_)),
                "non-normal path component in {name:?} for {raw:?}"
            );
        }
    }

    const FUZZ_URL_INPUTS: &[&str] = &[
        "/local-image?path=%2Ftmp%2Fa.png#frag",
        "api/media.png",
        "http://127.0.0.1:5173/a.png",
        "http://127.0.0.1:5174/a.png",
        "https://127.0.0.1:5173/a.png",
        "http://user:pass@127.0.0.1:5173/a.png",
        "https://user@mac.tail1234.ts.net/a.png",
        "//evil.example/a.png",
        "https://evil.example/a.png",
        "https://mac.tail1234.ts.net/a.png#top",
        "https://mac.tail1234.ts.net.evil.example/a.png",
        "http://[::1]:5173/a.png",
        "http://[::2]:5173/a.png",
        "javascript:alert(1)",
        "data:image/png;base64,AA==",
        "blob:http://127.0.0.1:5173/1234",
        "file:///etc/hosts",
        "  /relative/file.mp4  ",
    ];

    const FUZZ_PATH_INPUTS: &[&str] = &[
        "",
        "/",
        ".",
        "..",
        "/tmp/..",
        "/tmp/.",
        "a.png",
        "/tmp/a.png",
        "/tmp/nested/clip.mp4",
        "../escape/file.webm",
        "/tmp/スクリーンショット.png",
    ];

    fn check_fuzz_partial_path(rng: &mut crate::tests::FuzzRng) {
        let dest_str = if rng.next_usize(3) == 0 {
            let name = media_file_name(&String::from_utf8_lossy(&rng.next_bytes(24)));
            format!("/tmp/{name}")
        } else {
            (*rng.choose(FUZZ_PATH_INPUTS)).to_string()
        };
        let dest = Path::new(&dest_str);
        if let Some(part) = partial_path(dest) {
            assert_eq!(part.parent(), dest.parent());
            assert_ne!(part.as_path(), dest);
            let part_name = part.file_name().unwrap().to_string_lossy();
            assert!(part_name.starts_with('.') && part_name.ends_with(".part"));
        }
    }

    #[test]
    fn fuzz_media_url_inline_source_and_partial_path() {
        let origins = [
            url("http://127.0.0.1:5173/?thread=a"),
            url("https://mac.tail1234.ts.net/"),
            url("http://[::1]:5173/?thread=b"),
            url("tauri://localhost/"),
        ];
        let mut rng = crate::tests::FuzzRng::new(0x4d65_6469_615f_0002);
        let (mut ok_urls, mut err_urls, mut ok_inline, mut err_inline) =
            (0usize, 0usize, 0usize, 0usize);

        for _ in 0..400 {
            let origin = rng.choose(&origins);
            let raw_url = if rng.next_usize(4) == 0 {
                String::from_utf8_lossy(&rng.next_bytes(48)).into_owned()
            } else {
                (*rng.choose(FUZZ_URL_INPUTS)).to_string()
            };

            let url_result = resolve_media_url(origin, &raw_url);
            match &url_result {
                Ok(resolved) => {
                    ok_urls += 1;
                    assert!(matches!(resolved.scheme(), "http" | "https"));
                    assert!(same_origin(origin, resolved));
                    assert!(resolved.username().is_empty() && resolved.password().is_none());
                    assert!(resolved.fragment().is_none());
                }
                Err(_) => err_urls += 1,
            }

            let raw_data = match rng.next_usize(4) {
                0 => {
                    let payload = rng.next_bytes(64);
                    format!(
                        " {} ",
                        base64::engine::general_purpose::STANDARD.encode(payload)
                    )
                }
                1 => format!(
                    "data:image/png;base64,{}",
                    base64::engine::general_purpose::STANDARD.encode(rng.next_bytes(16))
                ),
                2 => String::from_utf8_lossy(&rng.next_bytes(64)).into_owned(),
                _ => String::new(),
            };

            let inline_result = decode_inline_media(&raw_data);
            match &inline_result {
                Ok(bytes) => {
                    ok_inline += 1;
                    assert!(!bytes.is_empty() && bytes.len() <= MAX_INLINE_MEDIA_BYTES);
                    assert_eq!(
                        base64::engine::general_purpose::STANDARD.decode(raw_data.trim()),
                        Ok(bytes.clone())
                    );
                }
                Err(_) => err_inline += 1,
            }

            assert!(media_source(origin, None, None).is_err());
            assert!(media_source(origin, Some(&raw_url), Some(&raw_data)).is_err());
            assert_eq!(
                media_source(origin, Some(&raw_url), None),
                url_result.map(MediaSource::Remote)
            );
            assert_eq!(
                media_source(origin, None, Some(&raw_data)),
                inline_result.map(MediaSource::Inline)
            );
            check_fuzz_partial_path(&mut rng);
        }

        assert!(ok_urls > 0 && err_urls > 0 && ok_inline > 0 && err_inline > 0);
    }
}
