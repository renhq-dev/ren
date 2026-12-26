#![forbid(unsafe_code)]

use tauri::Url;

pub const APP_NATIVE_API: u32 = 1;
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, PartialEq, Eq)]
pub enum Navigation {
    Allow,
    Home,
    Open(Url),
    Deny,
}

fn origin(url: &Url) -> Option<(&str, &str, Option<u16>)> {
    Some((url.scheme(), url.host_str()?, url.port_or_known_default()))
}

pub fn same_origin(a: &Url, b: &Url) -> bool {
    matches!((origin(a), origin(b)), (Some(left), Some(right)) if left == right)
}

pub fn external(url: &Url) -> Option<Url> {
    let target = match url.scheme() {
        "http" | "https" => url.clone(),
        "x-safari-http" | "x-safari-https" => {
            Url::parse(url.as_str().strip_prefix("x-safari-")?).ok()?
        }
        _ => return None,
    };
    matches!(target.scheme(), "http" | "https").then_some(target)
}

pub fn decide(pinned: Option<&Url>, target: &Url, home: &Url) -> Navigation {
    match target.scheme() {
        "x-safari-http" | "x-safari-https" => {
            external(target).map_or(Navigation::Deny, Navigation::Open)
        }
        "about" | "blob" | "data" => Navigation::Allow,
        _ if same_origin(target, home) => Navigation::Home,
        "http" | "https" if pinned.is_some_and(|server| same_origin(server, target)) => {
            Navigation::Allow
        }
        _ => Navigation::Deny,
    }
}

pub fn blocks_setup(page: Option<&Url>, target: &Url, home: &Url) -> bool {
    matches!(target.scheme(), "http" | "https") && page.is_none_or(|page| same_origin(page, home))
}

pub fn normalize_bundle_locale(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 || trimmed.eq_ignore_ascii_case("base") {
        return None;
    }
    let mut segments = trimmed.split(['-', '_']);
    let language = segments.next()?;
    if !(2..=3).contains(&language.len()) || !language.bytes().all(|b| b.is_ascii_alphabetic()) {
        return None;
    }
    for subtag in segments {
        if !(1..=8).contains(&subtag.len()) || !subtag.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return None;
        }
    }
    Some(trimmed.to_string())
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub fn preferred_bundle_locale() -> Option<String> {
    let bundle = objc2_foundation::NSBundle::mainBundle();
    let preferred = bundle.preferredLocalizations();
    preferred
        .iter()
        .find_map(|entry| normalize_bundle_locale(&entry.to_string()))
}

#[cfg(not(any(target_os = "macos", target_os = "ios")))]
pub fn preferred_bundle_locale() -> Option<String> {
    None
}

fn js_string(value: &str) -> String {
    serde_json::Value::from(value)
        .to_string()
        .replace('<', "\\u003c")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029")
}

pub fn shell_script(platform: &str, home: &Url, commands: &[&str], locale: Option<&str>) -> String {
    let home = home.as_str().trim_end_matches('/');
    let encoded_commands = commands
        .iter()
        .map(|command| js_string(command))
        .collect::<Vec<_>>()
        .join(",");
    let locale_value = locale.map_or_else(|| "null".to_string(), js_string);
    format!(
        "Object.defineProperty(window,\"__REN_SHELL__\",{{value:Object.freeze({{platform:{},home:{},nativeApi:{},appVersion:{},commands:Object.freeze([{}]),locale:{}}})}});",
        js_string(platform),
        js_string(home),
        APP_NATIVE_API,
        js_string(APP_VERSION),
        encoded_commands,
        locale_value
    )
}

#[cfg(target_os = "macos")]
pub fn fullscreen_script(fullscreen: bool) -> &'static str {
    if fullscreen {
        "document.documentElement.dataset.fullscreen=\"true\";"
    } else {
        "delete document.documentElement.dataset.fullscreen;"
    }
}

#[cfg(target_os = "macos")]
pub fn vibrancy_script(vibrant: bool) -> &'static str {
    if vibrant {
        "document.documentElement.dataset.vibrancy=\"true\";"
    } else {
        "delete document.documentElement.dataset.vibrancy;"
    }
}

#[cfg(any(target_os = "macos", test))]
pub fn vibrancy_seed_script(vibrant: bool) -> Option<&'static str> {
    vibrant.then_some(
    "(function(){var d=document;function m(){var r=d.documentElement;if(!r)return false;r.dataset.vibrancy=\"true\";return true}if(!m())new MutationObserver(function(_,o){if(m())o.disconnect()}).observe(d,{childList:true})})();",
  )
}

#[cfg(target_os = "macos")]
pub fn window_active_script(active: bool) -> &'static str {
    if active {
        "document.documentElement.dataset.nativeWindowActive=\"true\";document.documentElement.dataset.windowActive=\"true\";"
    } else {
        "document.documentElement.dataset.nativeWindowActive=\"true\";document.documentElement.dataset.windowActive=\"false\";"
    }
}

#[cfg(any(target_os = "ios", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NativeWakeReason {
    Foreground,
    Network,
}

#[cfg(any(target_os = "ios", test))]
pub fn native_wake_script(reason: NativeWakeReason, expected_origin: &str) -> String {
    let reason = match reason {
        NativeWakeReason::Foreground => "foreground",
        NativeWakeReason::Network => "network",
    };
    format!(
        "if(window.location.origin==={}){{window.dispatchEvent(new CustomEvent('ren-native-wake',{{detail:{{reason:'{reason}'}}}}));}}",
        js_string(expected_origin)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    #[test]
    fn the_bootstrap_page_opens_only_the_pinned_server() {
        let home = url("tauri://localhost");
        let server = url("https://mac.tail1234.ts.net:5173");
        assert_eq!(
            decide(None, &url("https://mac.tail1234.ts.net:5173/"), &home),
            Navigation::Deny
        );
        assert_eq!(
            decide(None, &url("http://127.0.0.1:5173/"), &home),
            Navigation::Deny
        );
        assert_eq!(
            decide(
                Some(&server),
                &url("https://mac.tail1234.ts.net:5173/"),
                &home
            ),
            Navigation::Allow
        );
        assert_eq!(
            decide(
                Some(&server),
                &url("http://mac.tail1234.ts.net:5173/"),
                &home
            ),
            Navigation::Deny
        );
    }

    #[test]
    fn a_redirect_during_the_first_load_stays_blocked() {
        let home = url("tauri://localhost");
        let server = url("https://mac.tail1234.ts.net:5173");
        assert_eq!(
            decide(Some(&server), &url("https://evil.example/login"), &home),
            Navigation::Deny
        );
        assert_eq!(
            decide(
                Some(&server),
                &url("https://mac.tail1234.ts.net:443/"),
                &home
            ),
            Navigation::Deny
        );
        assert_eq!(
            decide(
                Some(&url("http://127.0.0.1:5173")),
                &url("http://127.0.0.1:5174/"),
                &home
            ),
            Navigation::Deny
        );
    }

    #[test]
    fn a_server_page_stays_on_its_origin_or_returns_home() {
        let home = url("tauri://localhost");
        let server = url("https://mac.tail1234.ts.net:5173");
        assert_eq!(
            decide(
                Some(&server),
                &url("https://mac.tail1234.ts.net:5173/?thread=abc"),
                &home
            ),
            Navigation::Allow
        );
        assert_eq!(
            decide(
                Some(&server),
                &url("https://mac.tail1234.ts.net:5173/local-visual?path=/x.html&token=abcdef12"),
                &home
            ),
            Navigation::Allow
        );
        assert_eq!(
            decide(Some(&server), &url("tauri://localhost/?setup"), &home),
            Navigation::Home
        );
        assert_eq!(
            decide(None, &url("tauri://localhost/"), &home),
            Navigation::Home
        );
        assert_eq!(
            decide(
                Some(&server),
                &url("https://github.com/renhq-dev/ren"),
                &home
            ),
            Navigation::Deny
        );
    }

    #[test]
    fn safari_links_open_outside_the_app() {
        let home = url("tauri://localhost");
        let server = url("http://127.0.0.1:5173");
        assert_eq!(
            decide(
                Some(&server),
                &url("x-safari-https://github.com/renhq-dev/ren/pull/1"),
                &home
            ),
            Navigation::Open(url("https://github.com/renhq-dev/ren/pull/1"))
        );
        assert_eq!(
            decide(None, &url("x-safari-https://github.com/"), &home),
            Navigation::Open(url("https://github.com/"))
        );
        assert_eq!(
            decide(Some(&server), &url("x-safari-https:/"), &home),
            Navigation::Deny
        );
    }

    #[test]
    fn other_schemes_never_leave_the_app() {
        let home = url("tauri://localhost");
        let server = url("http://127.0.0.1:5173");
        assert_eq!(
            decide(
                Some(&server),
                &url("file:///Applications/Calculator.app"),
                &home
            ),
            Navigation::Deny
        );
        assert_eq!(
            decide(Some(&server), &url("vscode://file/tmp/x"), &home),
            Navigation::Deny
        );
        assert_eq!(
            decide(Some(&server), &url("tauri://other/"), &home),
            Navigation::Deny
        );
        assert_eq!(
            decide(Some(&server), &url("about:blank"), &home),
            Navigation::Allow
        );
        assert_eq!(
            decide(Some(&server), &url("about:srcdoc"), &home),
            Navigation::Allow
        );
    }

    #[test]
    fn a_dev_home_is_an_ordinary_origin() {
        let home = url("http://127.0.0.1:5174");
        assert_eq!(
            decide(None, &url("http://127.0.0.1:5174/?thread=a"), &home),
            Navigation::Home
        );
        assert_eq!(
            decide(None, &url("http://127.0.0.1:5173/"), &home),
            Navigation::Deny
        );
        assert_eq!(
            decide(
                Some(&url("http://127.0.0.1:5173")),
                &url("http://127.0.0.1:5173/"),
                &home
            ),
            Navigation::Allow
        );
    }

    #[test]
    fn a_blocked_server_load_sends_setup_back_to_the_form() {
        let home = url("tauri://localhost");
        let evil = url("https://evil.example/");
        assert!(blocks_setup(None, &evil, &home));
        assert!(blocks_setup(
            Some(&url("tauri://localhost/?setup")),
            &evil,
            &home
        ));
        assert!(!blocks_setup(
            Some(&url("https://mac.tail1234.ts.net:5173/")),
            &evil,
            &home
        ));
        assert!(!blocks_setup(Some(&home), &url("file:///etc/hosts"), &home));
    }

    #[test]
    fn new_windows_open_only_web_links() {
        assert_eq!(
            external(&url("https://github.com/")),
            Some(url("https://github.com/"))
        );
        assert_eq!(
            external(&url("http://127.0.0.1:5173/local-image?path=/tmp/a.png")),
            Some(url("http://127.0.0.1:5173/local-image?path=/tmp/a.png"))
        );
        assert_eq!(
            external(&url("x-safari-https://example.com/a")),
            Some(url("https://example.com/a"))
        );
        assert_eq!(external(&url("file:///etc/hosts")), None);
        assert_eq!(external(&url("mailto:a@b.c")), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_fullscreen_script_marks_and_clears_the_root() {
        assert_eq!(
            fullscreen_script(true),
            "document.documentElement.dataset.fullscreen=\"true\";"
        );
        assert_eq!(
            fullscreen_script(false),
            "delete document.documentElement.dataset.fullscreen;"
        );
    }

    #[test]
    fn the_vibrancy_seed_marks_the_root_from_the_first_frame_only_when_vibrant() {
        assert_eq!(vibrancy_seed_script(false), None);
        let seed = vibrancy_seed_script(true).unwrap();
        assert!(seed.contains("r.dataset.vibrancy=\"true\""));
        assert!(seed.contains("new MutationObserver"));
        assert!(!seed.contains("delete"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_vibrancy_script_marks_and_clears_the_root() {
        assert_eq!(
            vibrancy_script(true),
            "document.documentElement.dataset.vibrancy=\"true\";"
        );
        assert_eq!(
            vibrancy_script(false),
            "delete document.documentElement.dataset.vibrancy;"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_window_active_script_claims_the_root_and_marks_its_state() {
        assert_eq!(
            window_active_script(true),
            "document.documentElement.dataset.nativeWindowActive=\"true\";document.documentElement.dataset.windowActive=\"true\";"
        );
        assert_eq!(
            window_active_script(false),
            "document.documentElement.dataset.nativeWindowActive=\"true\";document.documentElement.dataset.windowActive=\"false\";"
        );
    }

    #[test]
    fn the_shell_script_names_platform_home_native_api_version_commands_and_locale() {
        assert_eq!(
            shell_script(
                "ios",
                &url("tauri://localhost"),
                &["clipboard_read", "haptic_tap"],
                Some("ja")
            ),
            format!(
                "Object.defineProperty(window,\"__REN_SHELL__\",{{value:Object.freeze({{platform:\"ios\",home:\"tauri://localhost\",nativeApi:1,appVersion:\"{APP_VERSION}\",commands:Object.freeze([\"clipboard_read\",\"haptic_tap\"]),locale:\"ja\"}})}});"
            )
        );
        assert_eq!(
            shell_script("macos", &url("http://127.0.0.1:5174/"), &[], None),
            format!(
                "Object.defineProperty(window,\"__REN_SHELL__\",{{value:Object.freeze({{platform:\"macos\",home:\"http://127.0.0.1:5174\",nativeApi:1,appVersion:\"{APP_VERSION}\",commands:Object.freeze([]),locale:null}})}});"
            )
        );
    }

    #[test]
    fn normalize_bundle_locale_filters_base_and_invalid_tags() {
        assert_eq!(normalize_bundle_locale("en"), Some("en".into()));
        assert_eq!(normalize_bundle_locale(" zh-Hans "), Some("zh-Hans".into()));
        assert_eq!(normalize_bundle_locale("pt_BR"), Some("pt_BR".into()));
        assert_eq!(normalize_bundle_locale("Base"), None);
        assert_eq!(normalize_bundle_locale("base"), None);
        assert_eq!(normalize_bundle_locale(""), None);
        assert_eq!(normalize_bundle_locale("en/../../etc"), None);
        assert_eq!(normalize_bundle_locale("system"), None);
    }

    #[test]
    fn native_wake_script_dispatches_the_expected_event_and_reason() {
        assert_eq!(
            native_wake_script(
                NativeWakeReason::Foreground,
                "https://mac.tail1234.ts.net:5173"
            ),
            "if(window.location.origin===\"https://mac.tail1234.ts.net:5173\"){window.dispatchEvent(new CustomEvent('ren-native-wake',{detail:{reason:'foreground'}}));}"
        );
        assert_eq!(
            native_wake_script(NativeWakeReason::Network, "http://127.0.0.1:5173"),
            "if(window.location.origin===\"http://127.0.0.1:5173\"){window.dispatchEvent(new CustomEvent('ren-native-wake',{detail:{reason:'network'}}));}"
        );
    }

    #[test]
    fn same_origin_rejects_opaque_hostless_urls_and_scripts_escape_breakout_sequences() {
        for (a, b) in [
            ("file:///etc/hosts", "file:///tmp/x"),
            ("data:text/html,a", "data:text/html,b"),
            ("javascript:alert(1)", "javascript:void(0)"),
            ("about:blank", "about:blank"),
        ] {
            assert!(!same_origin(&url(a), &url(b)), "{a} vs {b}");
        }
        assert!(same_origin(
            &url("https://mac.tail1234.ts.net:443/"),
            &url("https://MAC.TAIL1234.TS.NET/")
        ));
        assert!(same_origin(
            &url("http://[::1]:5173/"),
            &url("http://[0:0:0:0:0:0:0:1]:5173/a")
        ));
        assert_eq!(
            decide(
                Some(&url("http://127.0.0.1:5173")),
                &url("x-safari-http:javascript:alert(1)"),
                &url("tauri://localhost"),
            ),
            Navigation::Deny
        );

        let exact_64 = format!("en-{}", "a".repeat(61).replace("aaaaaaaa", "aaaaaaa-"));
        assert_eq!(exact_64.len(), 64);
        assert_eq!(normalize_bundle_locale(&exact_64), Some(exact_64.clone()));
        let len_65 = format!("{exact_64}a");
        assert_eq!(len_65.len(), 65);
        assert_eq!(normalize_bundle_locale(&len_65), None);
        assert_eq!(normalize_bundle_locale("e"), None);
        assert_eq!(normalize_bundle_locale("engl"), None);
        assert_eq!(normalize_bundle_locale("en-123456789"), None);
        assert_eq!(normalize_bundle_locale("en--US"), None);

        let evil = "\"'\\</script><script>\n\r\0\u{2028}\u{2029}});alert(1);//日本語😀";
        let wake = native_wake_script(NativeWakeReason::Foreground, evil);
        assert!(!wake.contains("</script>"));
        assert!(!wake.contains(['\n', '\r', '\0', '\u{2028}', '\u{2029}']));
        let encoded_origin = wake
            .strip_prefix("if(window.location.origin===")
            .and_then(|rest| {
                rest.strip_suffix(
                    "){window.dispatchEvent(new CustomEvent('ren-native-wake',{detail:{reason:'foreground'}}));}",
                )
            })
            .expect("native wake wrapper");
        let decoded_origin: String = serde_json::from_str(encoded_origin).unwrap();
        assert_eq!(decoded_origin, evil);

        let shell = shell_script(evil, &url("tauri://localhost"), &[evil], Some(evil));
        assert!(!shell.contains("</script>"));
        assert!(!shell.contains(['\n', '\r', '\0', '\u{2028}', '\u{2029}']));
        let inner = shell
            .strip_prefix("Object.defineProperty(window,\"__REN_SHELL__\",{value:Object.freeze({")
            .and_then(|rest| rest.strip_suffix("})});"))
            .expect("shell script wrapper");
        let json_like = inner
            .replacen("platform:", "\"platform\":", 1)
            .replacen(",home:", ",\"home\":", 1)
            .replacen(",nativeApi:", ",\"nativeApi\":", 1)
            .replacen(",appVersion:", ",\"appVersion\":", 1)
            .replacen(",commands:Object.freeze(", ",\"commands\":", 1)
            .replacen("),locale:", ",\"locale\":", 1);
        let parsed: serde_json::Value = serde_json::from_str(&format!("{{{json_like}}}")).unwrap();
        assert_eq!(parsed["platform"], evil);
        assert_eq!(parsed["commands"], serde_json::json!([evil]));
        assert_eq!(parsed["locale"], evil);
    }
}
