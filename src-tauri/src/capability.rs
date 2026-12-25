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
            "tauri://localhost/",
        ] {
            assert!(!local.test(&url(other)), "{other}");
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
    fn only_web_servers_with_plain_hosts_get_a_pattern() {
        assert_eq!(origin_pattern(&url("tauri://localhost")), None);
        assert_eq!(origin_pattern(&url("file:///tmp/x.html")), None);
        assert_eq!(origin_pattern(&url("https://[::1]:5173")), None);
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
                .map(|entry| match entry.split_once("::") {
                    None => entry.to_string(),
                    Some(("native", name)) if !name.contains("::") => name.to_string(),
                    Some(_) => {
                        assert!(
                            !entry.contains("::"),
                            "command {entry} must live in lib.rs or native.rs for ACL verification"
                        );
                        entry.to_string()
                    }
                })
                .collect();
            assert!(!commands.is_empty(), "generate_handler must not be empty");
            matches.push(commands);
            offset = start + end;
        }
        assert_eq!(matches.len(), 1, "expected one generate_handler in lib.rs");
        matches.into_iter().next().unwrap()
    }

    fn assert_no_command_renames(source: &str, file: &str) {
        let marker = "#[tauri::command(";
        let mut offset = 0;
        while let Some(pos) = source[offset..].find(marker) {
            let start = offset + pos + marker.len();
            let rest = &source[start..];
            let end = rest
                .find(")]")
                .expect("closing delimiter for tauri::command");
            for arg in rest[..end].split(',') {
                let key = arg.split('=').next().unwrap().trim();
                assert_ne!(
                    key, "rename",
                    "renamed tauri::command in {file} requires updating ACL sync parsing"
                );
            }
            offset = start + end + 2;
        }
    }

    fn unique_set<S: AsRef<str>>(items: &[S], label: &str) -> std::collections::BTreeSet<String> {
        let set: std::collections::BTreeSet<String> =
            items.iter().map(|item| item.as_ref().to_string()).collect();
        assert_eq!(set.len(), items.len(), "duplicate entry in {label}");
        set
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
        assert_no_command_renames(lib_source, "lib.rs");
        assert_no_command_renames(native_source, "native.rs");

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
        let expected_default_allow: std::collections::BTreeSet<String> = build_commands
            .iter()
            .map(|command| command_permission(command))
            .collect();
        assert_eq!(default_allow_set, expected_default_allow);

        let default_window: std::collections::BTreeSet<String> = default_permissions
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

        let mut server_allow = std::collections::BTreeSet::new();
        let mut server_window = std::collections::BTreeSet::new();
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
        let expected_server_allow: std::collections::BTreeSet<String> = build_commands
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
}
