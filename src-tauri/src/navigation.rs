#![forbid(unsafe_code)]

use tauri::Url;

pub const APP_NATIVE_API: u32 = 1;
#[cfg(test)]
const APP_VERSION: &str = "1.2.3";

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

pub fn shell_script(
    platform: &str,
    app_version: &str,
    home: &Url,
    commands: &[&str],
    locale: Option<&str>,
) -> String {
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
        js_string(app_version),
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
                APP_VERSION,
                &url("tauri://localhost"),
                &["clipboard_read", "haptic_tap"],
                Some("ja")
            ),
            format!(
                "Object.defineProperty(window,\"__REN_SHELL__\",{{value:Object.freeze({{platform:\"ios\",home:\"tauri://localhost\",nativeApi:1,appVersion:\"{APP_VERSION}\",commands:Object.freeze([\"clipboard_read\",\"haptic_tap\"]),locale:\"ja\"}})}});"
            )
        );
        assert_eq!(
            shell_script(
                "macos",
                APP_VERSION,
                &url("http://127.0.0.1:5174/"),
                &[],
                None
            ),
            format!(
                "Object.defineProperty(window,\"__REN_SHELL__\",{{value:Object.freeze({{platform:\"macos\",home:\"http://127.0.0.1:5174\",nativeApi:1,appVersion:\"{APP_VERSION}\",commands:Object.freeze([]),locale:null}})}});"
            )
        );
    }

    #[test]
    fn shell_payload_matches_the_web_contract() {
        let bridge: serde_json::Value = serde_json::from_str(include_str!("bridge.json")).unwrap();
        let script = shell_script(
            crate::PLATFORM,
            APP_VERSION,
            &url("tauri://localhost"),
            &[],
            None,
        );
        assert!(script.starts_with(&format!(
            "Object.defineProperty(window,{},",
            bridge["global"]
        )));
        let payload = parse_shell_script_json(&script);
        let fields: std::collections::BTreeSet<_> = payload.as_object().unwrap().keys().collect();
        let expected: std::collections::BTreeSet<String> =
            serde_json::from_value(bridge["fields"].clone()).unwrap();
        assert_eq!(fields, expected.iter().collect());
        assert_eq!(payload["nativeApi"], bridge["nativeApi"]);
        assert_eq!(bridge["nativeApi"], APP_NATIVE_API);
        let [ios, macos]: [String; 2] =
            serde_json::from_value(bridge["platforms"].clone()).unwrap();
        let file = syn::parse_file(include_str!("lib.rs")).unwrap();
        let platform = file
            .items
            .iter()
            .find_map(|item| match item {
                syn::Item::Const(c) if c.ident == "PLATFORM" => Some(&c.expr),
                _ => None,
            })
            .unwrap();
        assert_eq!(
            **platform,
            syn::parse_quote!(if cfg!(target_os = "ios") { #ios } else { #macos })
        );
        let assignment = format!("dataset.vibrancy={}", bridge["vibrancy"]);
        assert!(vibrancy_seed_script(true).unwrap().contains(&assignment));
        #[cfg(target_os = "macos")]
        assert!(vibrancy_script(true).contains(&assignment));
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

        let shell = shell_script(
            evil,
            APP_VERSION,
            &url("tauri://localhost"),
            &[evil],
            Some(evil),
        );
        assert!(!shell.contains("</script>"));
        assert!(!shell.contains(['\n', '\r', '\0', '\u{2028}', '\u{2029}']));
        let parsed = parse_shell_script_json(&shell);
        assert_eq!(parsed["platform"], evil);
        assert_eq!(parsed["commands"], serde_json::json!([evil]));
        assert_eq!(parsed["locale"], evil);
    }

    fn fuzz_nav_url(rng: &mut crate::tests::FuzzRng) -> Url {
        const SPECIAL: &[&str] = &[
            "about:blank",
            "about:srcdoc",
            "data:text/html,<h1>hi</h1>",
            "javascript:alert(1)",
            "file:///etc/hosts",
            "blob:https://mac.tail1234.ts.net/uuid",
            "tauri://localhost/",
            "tauri://localhost/?setup",
            "tauri://other/",
            "x-safari-https:/",
            "x-safari-http:javascript:alert(1)",
            "vscode://file/tmp/x",
            "ftp://127.0.0.1:5173/",
        ];
        const SCHEMES: &[&str] = &["http", "https", "x-safari-http", "x-safari-https", "tauri"];
        const HOSTS: &[&str] = &[
            "127.0.0.1",
            "[::1]",
            "localhost",
            "mac.tail1234.ts.net",
            "evil.example",
            "mac.tail1234.ts.net.evil.example",
            "other",
        ];
        const PORTS: &[&str] = &["", ":80", ":443", ":5173", ":5174", ":8080"];
        const PATHS: &[&str] = &["/", "/?setup", "/?thread=abc", "/local-image?path=/a.png"];
        if rng.next_usize(3) == 0 {
            return url(rng.choose(SPECIAL));
        }
        let scheme = rng.choose(SCHEMES);
        let host = rng.choose(HOSTS);
        let port = rng.choose(PORTS);
        let path = rng.choose(PATHS);
        let raw = format!("{scheme}://{host}{port}{path}");
        Url::parse(&raw).unwrap_or_else(|_| url("about:blank"))
    }

    fn fuzz_adversarial_text(rng: &mut crate::tests::FuzzRng) -> String {
        const PIECES: &[&str] = &[
            "\"",
            "'",
            "\\",
            "</script>",
            "<script>",
            "\n",
            "\r",
            "\0",
            "\t",
            "\u{2028}",
            "\u{2029}",
            "});alert(1);//",
            "en",
            "zh-Hans",
            "pt_BR",
            "Base",
            "en/../../etc",
            "日本語",
            "😀",
            "-",
            "_",
            " ",
        ];
        let count = rng.next_usize(10);
        let mut out = String::new();
        for _ in 0..count {
            out.push_str(rng.choose(PIECES));
        }
        out
    }

    fn parse_shell_script_json(script: &str) -> serde_json::Value {
        let inner = script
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
        serde_json::from_str(&format!("{{{json_like}}}")).expect("valid shell JSON payload")
    }

    #[test]
    fn fuzz_navigation_origins_and_decisions() {
        let homes = [url("tauri://localhost"), url("http://127.0.0.1:5174")];
        let servers = [
            url("http://127.0.0.1:5173"),
            url("https://mac.tail1234.ts.net:5173"),
            url("http://[::1]:5173"),
            url("https://mac.tail1234.ts.net"),
        ];
        let mut rng = crate::tests::FuzzRng::new(0x4e61_7669_675f_0001);
        let (mut allow_n, mut home_n, mut open_n, mut deny_n) = (0usize, 0usize, 0usize, 0usize);

        for _ in 0..500 {
            let home = rng.choose(&homes);
            let pinned = if rng.next_bool() {
                Some(rng.choose(&servers))
            } else {
                None
            };
            let target = fuzz_nav_url(&mut rng);
            let other = fuzz_nav_url(&mut rng);

            assert_eq!(same_origin(&target, &other), same_origin(&other, &target));
            if same_origin(&target, &other) {
                assert!(target.host_str().is_some());
                assert_eq!(target.scheme(), other.scheme());
                assert_eq!(target.host_str(), other.host_str());
                assert_eq!(
                    target.port_or_known_default(),
                    other.port_or_known_default()
                );
            }

            if let Some(ext) = external(&target) {
                assert!(matches!(ext.scheme(), "http" | "https"));
                assert!(ext.host_str().is_some());
            }

            match decide(pinned, &target, home) {
                Navigation::Allow => {
                    allow_n += 1;
                    let safe_inline = matches!(target.scheme(), "about" | "blob" | "data");
                    let matches_pin = matches!(target.scheme(), "http" | "https")
                        && pinned.is_some_and(|server| same_origin(server, &target));
                    assert!(safe_inline || matches_pin, "{pinned:?} -> {target}");
                }
                Navigation::Home => {
                    home_n += 1;
                    assert!(same_origin(&target, home));
                }
                Navigation::Open(opened) => {
                    open_n += 1;
                    assert!(matches!(
                        target.scheme(),
                        "x-safari-http" | "x-safari-https"
                    ));
                    assert!(matches!(opened.scheme(), "http" | "https"));
                }
                Navigation::Deny => {
                    deny_n += 1;
                    if let Some(server) = pinned
                        && matches!(target.scheme(), "http" | "https")
                        && !same_origin(&target, home)
                    {
                        assert!(!same_origin(server, &target));
                    }
                }
            }

            let page = if rng.next_bool() { Some(&other) } else { None };
            if blocks_setup(page, &target, home) {
                assert!(matches!(target.scheme(), "http" | "https"));
                assert!(page.is_none_or(|p| same_origin(p, home)));
            }
        }

        assert!(allow_n > 0 && home_n > 0 && open_n > 0 && deny_n > 0);
    }

    #[test]
    fn fuzz_locale_and_script_escaping() {
        let homes = [url("tauri://localhost"), url("http://127.0.0.1:5174/")];
        let mut rng = crate::tests::FuzzRng::new(0x4e61_7669_675f_0002);
        let mut valid_locales = 0usize;

        for _ in 0..350 {
            let platform = fuzz_adversarial_text(&mut rng);
            let cmd_a = fuzz_adversarial_text(&mut rng);
            let cmd_b = fuzz_adversarial_text(&mut rng);
            let raw_locale = fuzz_adversarial_text(&mut rng);
            let expected_origin = fuzz_adversarial_text(&mut rng);

            if let Some(normalized) = normalize_bundle_locale(&raw_locale) {
                valid_locales += 1;
                assert!(!normalized.is_empty() && normalized.len() <= 64);
                assert!(!normalized.eq_ignore_ascii_case("base"));
                assert!(
                    normalized
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                );
            }

            let home = rng.choose(&homes);
            let locale = if rng.next_bool() {
                Some(raw_locale.as_str())
            } else {
                None
            };
            let cmds = [cmd_a.as_str(), cmd_b.as_str()];
            let script = shell_script(&platform, APP_VERSION, home, &cmds, locale);
            assert!(!script.contains("</script>"));
            assert!(!script.contains(['\n', '\r', '\0', '\u{2028}', '\u{2029}']));
            let parsed = parse_shell_script_json(&script);
            assert_eq!(parsed["platform"], platform);
            assert_eq!(parsed["home"], home.as_str().trim_end_matches('/'));
            assert_eq!(parsed["nativeApi"], APP_NATIVE_API);
            assert_eq!(parsed["appVersion"], APP_VERSION);
            assert_eq!(parsed["commands"], serde_json::json!(cmds));
            assert_eq!(
                parsed["locale"],
                locale.map_or(serde_json::Value::Null, serde_json::Value::from)
            );

            let reason = if rng.next_bool() {
                NativeWakeReason::Foreground
            } else {
                NativeWakeReason::Network
            };
            let reason_str = match reason {
                NativeWakeReason::Foreground => "foreground",
                NativeWakeReason::Network => "network",
            };
            let wake = native_wake_script(reason, &expected_origin);
            assert!(!wake.contains("</script>"));
            assert!(!wake.contains(['\n', '\r', '\0', '\u{2028}', '\u{2029}']));
            let suffix = format!(
                "){{window.dispatchEvent(new CustomEvent('ren-native-wake',{{detail:{{reason:'{reason_str}'}}}}));}}"
            );
            let encoded = wake
                .strip_prefix("if(window.location.origin===")
                .and_then(|rest| rest.strip_suffix(&suffix))
                .expect("native wake wrapper");
            let decoded: String = serde_json::from_str(encoded).expect("valid JSON origin");
            assert_eq!(decoded, expected_origin);
        }

        assert!(valid_locales > 0);
    }
}
