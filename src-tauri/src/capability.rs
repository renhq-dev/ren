#![forbid(unsafe_code)]

use std::collections::HashSet;
use std::sync::Mutex;

use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, Manager, Runtime, Url};

pub const SERVER_PERMISSIONS: &[&str] = &[
    "core:window:allow-start-dragging",
    "core:window:allow-internal-toggle-maximize",
    "allow-pick-directory",
    "allow-clipboard-read",
    "allow-clipboard-write",
    "allow-haptic-tap",
    "allow-save-media",
    "allow-native-update-status",
    "allow-check-native-update",
    "allow-relaunch-app",
];

#[derive(Default)]
pub struct ServerGrants(Mutex<HashSet<String>>);

pub fn origin_pattern(server: &Url) -> Option<String> {
    if !matches!(server.scheme(), "http" | "https") {
        return None;
    }
    let host = server.host_str()?;
    if host == "[::1]" {
        let origin = server.origin().ascii_serialization();
        return Some(origin.replacen("[::1]", r"[\:\:1]", 1));
    }
    if host.is_empty()
        || !host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
    {
        return None;
    }
    Some(server.origin().ascii_serialization())
}

pub fn server_capability(index: usize, pattern: String) -> CapabilityBuilder {
    SERVER_PERMISSIONS.iter().fold(
        CapabilityBuilder::new(format!("server-{index}"))
            .window("main")
            .local(false)
            .remote(pattern),
        |capability, permission| capability.permission(*permission),
    )
}

pub fn grant_server<R: Runtime>(app: &AppHandle<R>, server: &Url) -> Result<(), String> {
    let Some(pattern) = origin_pattern(server) else {
        return Ok(());
    };
    let grants = app.state::<ServerGrants>();
    let mut granted = crate::lock_unpoisoned(&grants.0);
    if granted.contains(&pattern) {
        return Ok(());
    }
    app.add_capability(server_capability(granted.len(), pattern.clone()))
        .map_err(|err| err.to_string())?;
    granted.insert(pattern);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{BTreeMap, BTreeSet};
    use std::path::{Path, PathBuf};
    use tauri::ipc::RuntimeCapability;
    use tauri::utils::acl::capability::{CapabilityFile, PermissionEntry};
    use tauri::utils::url::UrlPattern;

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    fn matcher(server: &str) -> UrlPattern {
        origin_pattern(&url(server)).unwrap().parse().unwrap()
    }

    #[test]
    fn the_pattern_is_the_pinned_origin() {
        assert_eq!(
            origin_pattern(&url("http://127.0.0.1:5173")).as_deref(),
            Some("http://127.0.0.1:5173")
        );
        assert_eq!(
            origin_pattern(&url("http://127.0.0.1:5173/x/?setup")).as_deref(),
            Some("http://127.0.0.1:5173")
        );
        assert_eq!(
            origin_pattern(&url("http://[::1]:5173")).as_deref(),
            Some(r"http://[\:\:1]:5173")
        );
        assert_eq!(
            origin_pattern(&url("http://[0:0:0:0:0:0:0:1]:5173/x/?setup")).as_deref(),
            Some(r"http://[\:\:1]:5173")
        );
        assert_eq!(
            origin_pattern(&url("https://[::1]:443")).as_deref(),
            Some(r"https://[\:\:1]")
        );
        assert_eq!(
            origin_pattern(&url("https://mac.tail1234.ts.net:5173/")).as_deref(),
            Some("https://mac.tail1234.ts.net:5173")
        );
        assert_eq!(
            origin_pattern(&url("https://mac.tail1234.ts.net:443")).as_deref(),
            Some("https://mac.tail1234.ts.net")
        );
    }

    #[test]
    fn the_pattern_matches_every_page_of_the_pinned_server() {
        let local = matcher("http://127.0.0.1:5173");
        assert!(local.test(&url("http://127.0.0.1:5173/")));
        assert!(local.test(&url("http://127.0.0.1:5173/?thread=abc")));
        assert!(local.test(&url("http://127.0.0.1:5173/local-visual?path=/x.html#top")));

        let ipv6_local = matcher("http://[::1]:5173");
        assert!(ipv6_local.test(&url("http://[::1]:5173/")));
        assert!(ipv6_local.test(&url("http://[::1]:5173/?thread=abc")));
        assert!(ipv6_local.test(&url(
            "http://[0:0:0:0:0:0:0:1]:5173/local-image?path=/a.png"
        )));

        let tailnet = matcher("https://mac.tail1234.ts.net");
        assert!(tailnet.test(&url("https://mac.tail1234.ts.net/?thread=abc")));
    }

    #[test]
    fn the_pattern_matches_no_other_origin() {
        let local = matcher("http://127.0.0.1:5173");
        for other in [
            "http://127.0.0.1:5174/",
            "http://127.0.0.1:51730/",
            "http://127.0.0.1/",
            "https://127.0.0.1:5173/",
            "http://127.0.0.10:5173/",
            "http://localhost:5173/",
            "http://[::1]:5173/",
            "tauri://localhost/",
        ] {
            assert!(!local.test(&url(other)), "{other}");
        }

        let ipv6_local = matcher("http://[::1]:5173");
        for other in [
            "http://[::1]:5174/",
            "http://[::1]/",
            "https://[::1]:5173/",
            "http://[::2]:5173/",
            "http://[fe80::1]:5173/",
            "http://[2001:db8::1]:5173/",
            "http://127.0.0.1:5173/",
            "http://localhost:5173/",
            "tauri://localhost/",
        ] {
            assert!(!ipv6_local.test(&url(other)), "{other}");
        }

        let tailnet = matcher("https://mac.tail1234.ts.net:5173");
        for other in [
            "https://mac.tail1234.ts.net/",
            "https://evil.mac.tail1234.ts.net:5173/",
            "https://mac.tail1234.ts.net.evil.example:5173/",
            "http://mac.tail1234.ts.net:5173/",
        ] {
            assert!(!tailnet.test(&url(other)), "{other}");
        }
    }

    #[test]
    fn only_web_servers_with_plain_hosts_or_ipv6_loopback_get_a_pattern() {
        assert_eq!(origin_pattern(&url("tauri://localhost")), None);
        assert_eq!(origin_pattern(&url("file:///tmp/x.html")), None);
        assert_eq!(origin_pattern(&url("https://[::2]:5173")), None);
        assert_eq!(origin_pattern(&url("http://[fe80::1]:5173")), None);
        assert_eq!(origin_pattern(&url("https://[2001:db8::1]:5173")), None);
        assert_eq!(origin_pattern(&url("http://[::ffff:127.0.0.1]:5173")), None);
        assert_eq!(origin_pattern(&url("data:text/html,x")), None);
    }

    #[test]
    fn the_capability_grants_window_chrome_to_the_main_window_on_that_origin_only() {
        let capability = match server_capability(2, "http://127.0.0.1:5173".into()).build() {
            CapabilityFile::Capability(capability) => Some(capability),
            _ => None,
        }
        .expect("expected one capability");
        assert_eq!(capability.identifier, "server-2");
        assert!(!capability.local);
        assert_eq!(capability.windows, vec!["main".to_string()]);
        assert_eq!(
            capability.remote.map(|remote| remote.urls),
            Some(vec!["http://127.0.0.1:5173".to_string()])
        );
        let permissions: Vec<String> = capability
            .permissions
            .iter()
            .map(|entry| match entry {
                PermissionEntry::PermissionRef(id) => id.get().to_string(),
                PermissionEntry::ExtendedPermission { identifier, .. } => {
                    identifier.get().to_string()
                }
            })
            .collect();
        assert_eq!(permissions, SERVER_PERMISSIONS);
    }

    fn command_permission(command: &str) -> String {
        format!("allow-{}", command.replace('_', "-"))
    }

    fn parse_string_array(body: &str) -> Vec<String> {
        let items: Vec<String> = body
            .split(',')
            .map(str::trim)
            .filter(|entry| !entry.is_empty())
            .map(|entry| {
                let value = entry
                    .strip_prefix('"')
                    .and_then(|rest| rest.strip_suffix('"'))
                    .expect("quoted string literal in command list");
                assert!(
                    !value.contains('"'),
                    "unexpected quote inside literal: {entry}"
                );
                value.to_string()
            })
            .collect();
        assert!(!items.is_empty(), "command list must not be empty");
        items
    }

    fn extract_const_str_slice(source: &str, attr: Option<&str>, const_decl: &str) -> Vec<String> {
        let mut matches = Vec::new();
        let mut offset = 0;
        while let Some(pos) = source[offset..].find(const_decl) {
            let start = offset + pos;
            let attr_matches =
                attr.is_none_or(|expected| source[..start].trim_end().ends_with(expected));
            if attr_matches {
                let rest = &source[start + const_decl.len()..];
                let end = rest.find(']').expect("closing bracket for slice");
                matches.push(parse_string_array(&rest[..end]));
            }
            offset = start + const_decl.len();
        }
        assert_eq!(matches.len(), 1, "expected one {attr:?} {const_decl}");
        matches.into_iter().next().unwrap()
    }

    fn extract_generate_handler(source: &str) -> Vec<String> {
        let marker = "tauri::generate_handler![";
        let mut matches = Vec::new();
        let mut offset = 0;
        while let Some(pos) = source[offset..].find(marker) {
            let start = offset + pos + marker.len();
            let rest = &source[start..];
            let end = rest
                .find(']')
                .expect("closing bracket for generate_handler");
            let commands: Vec<String> = rest[..end]
                .split(',')
                .map(str::trim)
                .filter(|entry| !entry.is_empty())
                .map(|entry| {
                    let segments: Vec<&str> = entry.split("::").collect();
                    assert!(
                        segments.iter().all(|segment| {
                            !segment.is_empty()
                                && segment
                                    .chars()
                                    .all(|c| c.is_ascii_alphanumeric() || c == '_')
                        }),
                        "unexpected command path {entry} in generate_handler!"
                    );
                    assert!(
                        segments.len() == 1 || segments[0] == "native",
                        "command {entry} must live in lib.rs or native::* for ACL verification"
                    );
                    (*segments.last().unwrap()).to_string()
                })
                .collect();
            assert!(!commands.is_empty(), "generate_handler must not be empty");
            matches.push(commands);
            offset = start + end;
        }
        assert_eq!(matches.len(), 1, "expected one generate_handler in lib.rs");
        matches.into_iter().next().unwrap()
    }

    fn unique_set<S: AsRef<str>>(items: &[S], label: &str) -> BTreeSet<String> {
        let set: BTreeSet<String> = items.iter().map(|item| item.as_ref().to_string()).collect();
        assert_eq!(set.len(), items.len(), "duplicate entry in {label}");
        set
    }

    fn collect_rs_files(dir: &Path, root: &Path, out: &mut BTreeMap<String, String>) {
        let mut entries: Vec<PathBuf> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .collect();
        entries.sort();
        for path in entries {
            if path.is_dir() {
                collect_rs_files(&path, root, out);
            } else if path.extension().is_some_and(|ext| ext == "rs") {
                let rel = path
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                let source = std::fs::read_to_string(&path).unwrap();
                out.insert(rel, source);
            }
        }
    }

    #[test]
    fn command_acl_lists_stay_in_sync_across_all_five_sources() {
        let build_commands = extract_const_str_slice(
            include_str!("../build.rs"),
            None,
            "const COMMANDS: &[&str] = &[",
        );
        let build_set = unique_set(&build_commands, "build.rs COMMANDS");

        let lib_source = include_str!("lib.rs");
        let native_source = include_str!("native.rs");

        let handler_commands = extract_generate_handler(lib_source);
        let handler_set = unique_set(&handler_commands, "lib.rs generate_handler!");
        assert_eq!(build_set, handler_set);

        let default_capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let default_permissions: Vec<&str> = default_capability["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| entry.as_str().unwrap())
            .collect();
        let _ = unique_set(&default_permissions, "capabilities/default.json");

        let default_allow: Vec<&str> = default_permissions
            .iter()
            .copied()
            .filter(|permission| permission.starts_with("allow-"))
            .collect();
        let default_allow_set = unique_set(&default_allow, "default.json allow-*");
        let expected_default_allow: BTreeSet<String> = build_commands
            .iter()
            .map(|command| command_permission(command))
            .collect();
        assert_eq!(default_allow_set, expected_default_allow);

        let default_window: BTreeSet<String> = default_permissions
            .iter()
            .copied()
            .filter(|permission| permission.starts_with("core:window:"))
            .map(ToString::to_string)
            .collect();

        let _ = unique_set(SERVER_PERMISSIONS, "capability.rs SERVER_PERMISSIONS");
        assert!(build_set.contains("probe_server"));
        assert!(build_set.contains("local_server"));
        assert!(!SERVER_PERMISSIONS.contains(&"allow-probe-server"));
        assert!(!SERVER_PERMISSIONS.contains(&"allow-local-server"));

        let mut server_allow = BTreeSet::new();
        let mut server_window = BTreeSet::new();
        let mut server_other = Vec::new();
        for &permission in SERVER_PERMISSIONS {
            if permission.starts_with("allow-") {
                server_allow.insert(permission.to_string());
            } else if permission.starts_with("core:window:") {
                server_window.insert(permission.to_string());
            } else {
                server_other.push(permission);
            }
        }
        assert_eq!(
            server_other,
            Vec::<&str>::new(),
            "unexpected permissions in SERVER_PERMISSIONS"
        );
        assert!(!default_window.is_empty());
        assert_eq!(server_window, default_window);
        let expected_server_allow: BTreeSet<String> = build_commands
            .iter()
            .filter(|command| !matches!(command.as_str(), "probe_server" | "local_server"))
            .map(|command| command_permission(command))
            .collect();
        assert_eq!(server_allow, expected_server_allow);

        let desktop_shell = extract_const_str_slice(
            native_source,
            Some("#[cfg(desktop)]"),
            "pub const SHELL_COMMANDS: &[&str] = &[",
        );
        let mobile_shell = extract_const_str_slice(
            native_source,
            Some("#[cfg(mobile)]"),
            "pub const SHELL_COMMANDS: &[&str] = &[",
        );
        let desktop_set = unique_set(&desktop_shell, "native.rs desktop SHELL_COMMANDS");
        let mobile_set = unique_set(&mobile_shell, "native.rs mobile SHELL_COMMANDS");

        #[cfg(desktop)]
        assert_eq!(desktop_shell, crate::native::SHELL_COMMANDS);
        #[cfg(mobile)]
        assert_eq!(mobile_shell, crate::native::SHELL_COMMANDS);

        for command in desktop_set.union(&mobile_set) {
            assert!(
                build_set.contains(command),
                "SHELL_COMMANDS entry {command} missing from build.rs COMMANDS"
            );
            let permission = command_permission(command);
            assert!(
                server_allow.contains(&permission),
                "SHELL_COMMANDS entry {command} missing from SERVER_PERMISSIONS"
            );
        }
    }

    const UNSAFE_FFI_ALLOWLIST: &[&str] = &[
        "ios.rs",
        "keyboard.rs",
        "native/media.rs",
        "network.rs",
        "runtime.rs",
        "trackpad.rs",
        "vibrancy.rs",
    ];

    const PARENT_MODULES: &[&str] = &["lib.rs", "native.rs"];

    fn prod_source(source: &str) -> &str {
        source.split("\n#[cfg(test)]").next().unwrap_or(source)
    }

    fn has_prod_unsafe_keyword(source: &str) -> bool {
        prod_source(source)
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
            .any(|word| word == "unsafe")
    }

    fn strip_comments_and_strings(source: &str) -> String {
        let bytes = source.as_bytes();
        let is_id = |ch: u8| ch.is_ascii_alphanumeric() || ch == b'_';
        let (mut out, mut i) = (String::with_capacity(source.len()), 0);
        while i < bytes.len() {
            let raw = (i == 0 || !is_id(bytes[i - 1]))
                && (bytes[i] == b'r'
                    || matches!(bytes[i], b'b' | b'c') && bytes.get(i + 1) == Some(&b'r'));
            if raw {
                let start = i + 1 + usize::from(bytes[i] != b'r');
                let hashes = bytes[start..].iter().take_while(|&&ch| ch == b'#').count();
                if bytes.get(start + hashes) == Some(&b'"') {
                    let end = format!("\"{}", "#".repeat(hashes));
                    out.push_str("\"\"");
                    i = source[start + hashes + 1..]
                        .find(&end)
                        .map_or(bytes.len(), |off| start + hashes + 1 + off + end.len());
                    continue;
                }
            }
            if bytes[i] == b'\'' {
                if bytes.get(i + 1) == Some(&b'\\')
                    && let Some(off) = source.get(i + 3..).and_then(|rest| rest.find('\''))
                    && !source[i + 3..i + 3 + off].contains('\n')
                {
                    out.push_str("''");
                    i += 4 + off;
                    continue;
                }
                if let Some(ch) = source[i + 1..].chars().next()
                    && bytes.get(i + 1 + ch.len_utf8()) == Some(&b'\'')
                {
                    out.push_str("''");
                    i += 2 + ch.len_utf8();
                    continue;
                }
            }
            if bytes[i] == b'"' {
                out.push_str("\"\"");
                i += 1;
                while i < bytes.len() && bytes[i] != b'"' {
                    i += 1 + usize::from(bytes[i] == b'\\' && i + 1 < bytes.len());
                }
                i = (i + 1).min(bytes.len());
            } else if bytes[i..].starts_with(b"//") {
                i += source[i..].find('\n').unwrap_or(bytes.len() - i);
            } else if bytes[i..].starts_with(b"/*") {
                let (mut pos, mut depth) = (i + 2, 1usize);
                while pos < bytes.len() && depth > 0 {
                    let open = bytes[pos..].starts_with(b"/*");
                    let close = bytes[pos..].starts_with(b"*/");
                    depth = depth + usize::from(open) - usize::from(close);
                    pos += 1 + usize::from(open || close);
                }
                out.push(' ');
                i = pos;
            } else {
                let ch = source[i..].chars().next().unwrap();
                out.push(ch);
                i += ch.len_utf8();
            }
        }
        out
    }

    fn skip_balanced(bytes: &[u8], start: usize, open: u8, close: u8) -> Option<usize> {
        let mut depth = 0usize;
        for (offset, &b) in bytes.get(start..)?.iter().enumerate() {
            depth = if b == open {
                depth + 1
            } else if b == close {
                depth.checked_sub(1)?
            } else {
                depth
            };
            if depth == 0 && b == close {
                return Some(start + offset + 1);
            }
        }
        None
    }

    fn skip_cfg_test_item(bytes: &[u8], mut i: usize) -> Result<usize, String> {
        while i < bytes.len() {
            match bytes[i] {
                b'(' => i = skip_balanced(bytes, i, b'(', b')').ok_or("unterminated (")?,
                b'[' => i = skip_balanced(bytes, i, b'[', b']').ok_or("unterminated [")?,
                b'{' => {
                    return skip_balanced(bytes, i, b'{', b'}')
                        .ok_or_else(|| "unterminated cfg(test)".into());
                }
                b';' | b',' => return Ok(i + 1),
                b'}' | b')' | b']' => return Ok(i),
                _ => i += 1,
            }
        }
        Ok(i)
    }

    fn verify_server_commands_authorize_first(
        sources: &BTreeMap<String, String>,
        permissions: &[&str],
    ) -> Result<(), String> {
        let is_id = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
        let mut by_cmd: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
        for (file, source) in sources {
            let cleaned = strip_comments_and_strings(source);
            let bytes = cleaned.as_bytes();
            let skip_ws = |p: usize| p + cleaned[p..].len() - cleaned[p..].trim_start().len();
            let skip_attrs = |mut p: usize| -> Result<usize, String> {
                while {
                    p = skip_ws(p);
                    bytes[p..].starts_with(b"#[")
                } {
                    p = skip_balanced(bytes, p + 1, b'[', b']').ok_or("unterminated attribute")?;
                }
                Ok(p)
            };
            let mut i = 0;
            while let Some(rel) = cleaned[i..].find("#[") {
                i += rel;
                let end =
                    skip_balanced(bytes, i + 1, b'[', b']').ok_or("unterminated attribute")?;
                let attr: String = cleaned[i + 2..end - 1].split_whitespace().collect();
                i = end;
                if attr == "cfg(test)" {
                    i = skip_cfg_test_item(bytes, skip_attrs(i)?)?;
                    continue;
                }
                if attr != "tauri::command" && !attr.starts_with("tauri::command(") {
                    continue;
                }
                i = skip_attrs(i)?;
                let fn_pos = (i..bytes.len().saturating_sub(2))
                    .find(|&p| {
                        (p == 0 || !is_id(bytes[p - 1]))
                            && bytes[p..].starts_with(b"fn")
                            && bytes[p + 2].is_ascii_whitespace()
                    })
                    .ok_or("missing fn after #[tauri::command]")?;
                let ns = skip_ws(fn_pos + 2);
                let nl = cleaned[ns..].bytes().take_while(|&b| is_id(b)).count();
                if nl == 0 {
                    return Err("empty fn name after #[tauri::command]".into());
                }
                let cmd = cleaned[ns..ns + nl].to_string();
                i = skip_ws(ns + nl);
                if bytes.get(i) == Some(&b'<') {
                    i = skip_balanced(bytes, i, b'<', b'>')
                        .ok_or(format!("bad generics: {cmd}"))?;
                }
                let lp = i + cleaned[i..].find('(').ok_or(format!("no params: {cmd}"))?;
                i = skip_balanced(bytes, lp, b'(', b')').ok_or(format!("bad params: {cmd}"))?;
                let s = skip_ws(i + cleaned[i..].find('{').ok_or(format!("no body: {cmd}"))? + 1);
                let e = cleaned[s..]
                    .find([';', '{', '}'])
                    .map_or(bytes.len(), |d| s + d + usize::from(bytes[s + d] == b';'));
                by_cmd
                    .entry(cmd)
                    .or_default()
                    .push((file.clone(), cleaned[s..e].trim().to_string()));
                i = e;
            }
        }
        for kebab in permissions.iter().filter_map(|p| p.strip_prefix("allow-")) {
            let cmd = kebab.replace('-', "_");
            for (file, stmt) in by_cmd.get(&cmd).ok_or(format!("missing fn {cmd}"))? {
                let compact: String = stmt.split_whitespace().collect();
                let norm = stmt.split_whitespace().collect::<Vec<_>>().join(" ");
                let auth_page = norm
                    .strip_prefix("let ")
                    .and_then(|r| r.strip_prefix("mut ").unwrap_or(r).split_once('='))
                    .is_some_and(|(lhs, rhs)| {
                        let l = lhs.trim();
                        !l.is_empty()
                            && l.bytes().all(is_id)
                            && rhs.split_whitespace().collect::<String>()
                                == "authorized_page(&webview)?;"
                    });
                if !matches!(
                    compact.as_str(),
                    "authorize(&webview)?;" | "authorized_page(&webview)?;"
                ) && !auth_page
                {
                    return Err(format!("{file}: {cmd} pre-auth statement {stmt:?}"));
                }
            }
        }
        Ok(())
    }

    #[test]
    fn every_server_permission_command_authorizes_before_any_side_effect() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut sources = BTreeMap::new();
        collect_rs_files(&root, &root, &mut sources);
        verify_server_commands_authorize_first(&sources, SERVER_PERMISSIONS).unwrap();

        let check = |src: &str, perms: &[&str]| {
            verify_server_commands_authorize_first(
                &BTreeMap::from([("n.rs".into(), src.into())]),
                perms,
            )
        };
        check("#[tauri::command]\n#[cfg(desktop)]\npub async fn multi_cmd<R: Runtime>(\n    webview: Webview<R>,\n) -> Result<(), String>\nwhere R: Runtime\n{ // { ;\n    // comment\n    authorize(&webview)?;\n    Ok(())\n}\n#[tauri::command(rename_all = \"snake_case\")]\npub async fn page_cmd<R: Runtime>(webview: Webview<R>) -> Result<(), String> {\n    /* note */ let page =\n        authorized_page(&webview)?;\n    Ok(())\n}\n#[tauri::command]\npub async fn bare_page<R: Runtime>(webview: Webview<R>) -> Result<(), String> {\n    authorized_page(&webview)?;\n    Ok(())\n}", &["allow-multi-cmd", "allow-page-cmd", "allow-bare-page"]).unwrap();
        for body in [
            "#[tauri::command]\npub async fn leak<R: Runtime>(\n    webview: Webview<R>,\n) -> Result<(), String> {\n    side_effect();\n    authorize(&webview)?;\n}",
            "#[tauri::command]\npub async fn leak<R: Runtime>(webview: Webview<R>) -> Result<(), String> { side_effect(); authorize(&webview)?; }",
            "#[tauri::command]\npub async fn leak<R: Runtime>(webview: Webview<R>) -> Result<(), String> {\n    let x = side_effect(); let p = authorized_page(&webview)?;\n}",
            "#[tauri::command]\npub async fn leak<R: Runtime>(webview: Webview<R>) -> Result<(), String> { Ok(()) }",
            "#[cfg(desktop)]\n#[tauri::command]\npub async fn leak<R: Runtime>(webview: Webview<R>) -> Result<(), String> { authorize(&webview)?; Ok(()) }\nconst Q: &str = r#\"\"\"#;\n#[cfg(mobile)]\n#[tauri::command]\npub async fn leak<R: Runtime>(webview: Webview<R>) -> Result<(), String> { trace!(); authorize(&webview)?; Ok(()) }",
            "#[cfg(desktop)]\n#[tauri::command]\npub async fn leak<R: Runtime>(webview: Webview<R>) -> Result<(), String> { authorize(&webview)?; Ok(()) }\n#[cfg(test)]\nfn helper() {}\n#[cfg(mobile)]\n#[tauri::command]\npub async fn leak<R: Runtime>(webview: Webview<R>) -> Result<(), String> { trace!(); authorize(&webview)?; Ok(()) }",
            "#[cfg(desktop)]\n#[tauri::command]\npub async fn leak<R: Runtime>(webview: Webview<R>) -> Result<(), String> { authorize(&webview)?; Ok(()) }\nstruct S { #[cfg(test)] f: u32 }\n#[cfg(mobile)]\n#[tauri::command]\npub async fn leak<R: Runtime>(webview: Webview<R>) -> Result<(), String> { trace!(); authorize(&webview)?; Ok(()) }",
            "#[cfg(desktop)]\n#[tauri::command]\npub async fn leak<R: Runtime>(webview: Webview<R>) -> Result<(), String> { authorize(&webview)?; Ok(()) }\nenum E { #[cfg(test)] V(u32, u32), A }\n#[cfg(mobile)]\n#[tauri::command]\npub async fn leak<R: Runtime>(webview: Webview<R>) -> Result<(), String> { trace!(); authorize(&webview)?; Ok(()) }",
        ] {
            assert!(check(body, &["allow-leak"]).unwrap_err().contains("leak"));
        }
    }

    #[test]
    fn non_ffi_modules_enforce_unsafe_code_forbid_and_crate_denies_unsafe() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut sources = BTreeMap::new();
        collect_rs_files(&root, &root, &mut sources);

        let allowlist = unique_set(UNSAFE_FFI_ALLOWLIST, "UNSAFE_FFI_ALLOWLIST");
        let parents = unique_set(PARENT_MODULES, "PARENT_MODULES");
        assert!(allowlist.is_disjoint(&parents));

        for file in allowlist.union(&parents) {
            assert!(
                sources.contains_key(file),
                "{file} listed in unsafe confinement policy but missing from src/"
            );
        }

        let lib_src = &sources["lib.rs"];
        assert_eq!(
            lib_src.lines().next(),
            Some("#![deny(unsafe_code)]"),
            "lib.rs must start with #![deny(unsafe_code)]"
        );
        let lib_lines: Vec<&str> = lib_src.lines().collect();
        for (idx, line) in lib_lines.iter().enumerate().skip(1) {
            if line.contains("unsafe_code") {
                assert_eq!(
                    line.trim(),
                    "#[allow(unsafe_code)]",
                    "unexpected unsafe_code directive in lib.rs line {}",
                    idx + 1
                );
                let next_mod = lib_lines
                    .get(idx + 1)
                    .and_then(|next| next.trim().strip_prefix("mod "))
                    .and_then(|rest| rest.strip_suffix(';'))
                    .expect("lib.rs #[allow(unsafe_code)] must precede an allowlisted mod");
                assert!(
                    allowlist.contains(&format!("{next_mod}.rs")),
                    "lib.rs #[allow(unsafe_code)] targets non-allowlisted module {next_mod}"
                );
            }
        }

        assert!(
            !sources["native.rs"].contains("unsafe_code"),
            "native.rs must inherit crate-level deny(unsafe_code) without overrides"
        );

        assert!(!has_prod_unsafe_keyword(
            "#[allow(unsafe_code)]\npub fn safe() {}"
        ));
        assert!(has_prod_unsafe_keyword(
            "pub fn ffi() { unsafe { let _ = 1; } }"
        ));

        for (file, source) in &sources {
            if allowlist.contains(file) {
                assert!(
                    has_prod_unsafe_keyword(source),
                    "{file} is in UNSAFE_FFI_ALLOWLIST but contains no production unsafe"
                );
            } else if !parents.contains(file) {
                assert_eq!(
                    source.lines().next(),
                    Some("#![forbid(unsafe_code)]"),
                    "{file} must start with #![forbid(unsafe_code)]"
                );
            }
        }
    }
}
