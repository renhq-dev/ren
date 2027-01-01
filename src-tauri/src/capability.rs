#![forbid(unsafe_code)]

use std::collections::HashSet;
use std::sync::Mutex;

use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, Manager, Runtime, Url};

pub const SERVER_PERMISSIONS: &[&str] = &[
    "core:window:allow-start-dragging",
    "core:window:allow-internal-toggle-maximize",
    "allow-host-settings",
    "allow-switch-primary-host",
    "allow-pick-directory",
    "allow-clipboard-read",
    "allow-clipboard-write",
    "allow-focus-composer",
    "allow-haptic-tap",
    "allow-save-media",
    "allow-native-update-status",
    "allow-check-native-update",
    "allow-install-native-update",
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
    let pattern = origin_pattern(server).ok_or_else(|| {
        "Use a server hostname or IP address supported by ren's native features.".to_string()
    })?;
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
    use proc_macro2::{TokenStream, TokenTree};
    use std::collections::{BTreeMap, BTreeSet};
    use std::path::{Path, PathBuf};
    use syn::ext::IdentExt;
    use syn::visit::{self, Visit};
    use syn::{Attribute, Meta, Stmt, UseTree, parse_quote};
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
        let bridge: serde_json::Value = serde_json::from_str(include_str!("bridge.json")).unwrap();
        assert_eq!(bridge["desktop"], serde_json::json!(desktop_shell));
        assert_eq!(bridge["mobile"], serde_json::json!(mobile_shell));

        let desktop_set = unique_set(&desktop_shell, "native.rs desktop SHELL_COMMANDS");
        let mobile_set = unique_set(&mobile_shell, "native.rs mobile SHELL_COMMANDS");

        #[cfg(desktop)]
        assert_eq!(desktop_shell, crate::native::SHELL_COMMANDS);
        #[cfg(mobile)]
        assert_eq!(mobile_shell, crate::native::SHELL_COMMANDS);

        let advertised: BTreeSet<_> = desktop_set.union(&mobile_set).cloned().collect();
        let local_commands = ["probe_server", "local_server", "manage_local_host"];
        assert_eq!(bridge["local"], serde_json::json!(local_commands));
        let local = unique_set(&local_commands, "local commands");
        assert!(advertised.is_disjoint(&local));
        assert_eq!(build_set, &advertised | &local);

        let default_capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let defaults: Vec<String> =
            serde_json::from_value(default_capability["permissions"].clone()).unwrap();
        let bundled = unique_set(&defaults, "capabilities/default.json");
        let server = unique_set(SERVER_PERMISSIONS, "capability.rs SERVER_PERMISSIONS");
        let windows: BTreeSet<_> = bundled
            .iter()
            .filter(|p| p.starts_with("core:window:"))
            .cloned()
            .collect();
        assert!(!windows.is_empty());
        let permissions = |names: &BTreeSet<String>| -> BTreeSet<String> {
            names
                .iter()
                .map(|command| command_permission(command))
                .collect()
        };
        assert_eq!(server, &windows | &permissions(&advertised));
        let mut expected = &windows | &permissions(&build_set);
        expected.insert("core:default".to_string());
        assert_eq!(bundled, expected);
    }

    const UNSAFE_FFI_ALLOWLIST: &[&str] = &[
        "ios.rs",
        "keyboard.rs",
        "native/media.rs",
        "network.rs",
        "runtime.rs",
        "trackpad.rs",
        "vibrancy.rs",
        "webcontent.rs",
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

    fn test_only(attrs: &[Attribute]) -> bool {
        attrs.iter().any(|attr| {
            attr.path().is_ident("cfg")
                && attr.parse_args::<syn::Ident>().is_ok_and(|id| id == "test")
        })
    }

    fn command_attr(attr: &Attribute) -> bool {
        let segments = &attr.path().segments;
        segments.len() == 2
            && segments[0].ident.unraw() == "tauri"
            && segments[1].ident.unraw() == "command"
    }

    fn supported_command(attr: &Attribute) -> bool {
        if !command_attr(attr) || !matches!(attr.style, syn::AttrStyle::Outer) {
            return false;
        }
        match &attr.meta {
            Meta::Path(_) => true,
            Meta::List(list) if matches!(list.delimiter, syn::MacroDelimiter::Paren(_)) => !list
                .tokens
                .clone()
                .into_iter()
                .any(|token| matches!(token, TokenTree::Ident(id) if id.unraw() == "rename")),
            _ => false,
        }
    }

    fn imports_command(tree: &UseTree) -> bool {
        match tree {
            UseTree::Group(group) => group.items.iter().any(imports_command),
            UseTree::Glob(_) => true,
            UseTree::Name(name) => name.ident.unraw() == "command" || name.ident == "self",
            UseTree::Rename(rename) => rename.ident.unraw() == "command" || rename.ident == "self",
            UseTree::Path(path) => path.ident.unraw() == "command",
        }
    }

    fn contains_command(tokens: TokenStream) -> bool {
        use TokenTree::{Group, Ident, Punct};
        let tokens: Vec<_> = tokens.into_iter().collect();
        tokens.windows(4).any(|window| {
            matches!(window, [Ident(ns), Punct(a), Punct(b), Ident(name)]
                if ns.unraw() == "tauri" && a.as_char() == ':' && b.as_char() == ':'
                    && name.unraw() == "command")
        }) || tokens
            .iter()
            .any(|token| matches!(token, Group(g) if contains_command(g.stream())))
    }

    #[derive(Default)]
    struct NativeSource<'ast> {
        functions: Vec<&'ast syn::ItemFn>,
        unsupported: bool,
        events: BTreeSet<String>,
        dataset: BTreeSet<String>,
    }

    impl NativeSource<'_> {
        fn record_string(&mut self, literal: &syn::Lit) {
            match literal {
                syn::Lit::Str(s) => self.record_literal(&s.value()),
                syn::Lit::ByteStr(s) => self.record_literal(&String::from_utf8_lossy(&s.value())),
                syn::Lit::CStr(s) => self.record_literal(&s.value().to_string_lossy()),
                _ => {}
            }
        }

        fn record_literal(&mut self, value: &str) {
            for token in value.split(['\'', '"', '`']) {
                if token.starts_with("ren-native-")
                    && !token.starts_with("ren-native-test-")
                    && !token.contains(char::is_whitespace)
                {
                    self.events.insert(token.to_owned());
                }
            }
            for rest in value.split("dataset").skip(1) {
                let prop: String = rest
                    .trim_start()
                    .strip_prefix('.')
                    .expect("use dataset.property")
                    .trim_start()
                    .chars()
                    .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                    .collect();
                assert!(!prop.is_empty(), "unsupported dataset access: {value}");
                self.dataset.insert(prop);
            }
        }

        fn macro_literals(&mut self, tokens: TokenStream) {
            for token in tokens {
                match token {
                    TokenTree::Group(group) => self.macro_literals(group.stream()),
                    TokenTree::Literal(lit) => {
                        if let Ok(literal) = syn::parse_str::<syn::Lit>(&lit.to_string()) {
                            self.record_string(&literal);
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    #[test]
    fn production_bridge_tokens_match_the_web_contract() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut sources = BTreeMap::new();
        collect_rs_files(&root, &root, &mut sources);
        let mut events = BTreeSet::new();
        let mut dataset = BTreeSet::new();
        for source in sources.values() {
            let file = syn::parse_file(source).unwrap();
            let mut commands = NativeSource::default();
            commands.visit_file(&file);
            events.extend(commands.events);
            dataset.extend(commands.dataset);
        }
        let bridge: serde_json::Value = serde_json::from_str(include_str!("bridge.json")).unwrap();
        assert_eq!(bridge["rustEvents"], serde_json::json!(events));
        assert_eq!(bridge["dataset"], serde_json::json!(dataset));
    }

    #[test]
    fn bridge_tokens_include_macros_and_exclude_tests() {
        let file = syn::parse_file(
            r##"
            #[cfg(test)] mod tests { const NAME: &str = "ren-native-ignored"; }
            fn emit() { format!(r#"Event('ren-native-extra'); root.dataset.extra = {}"#, 1); }
            const EVENT: &str = "ren-native-other";
        "##,
        )
        .unwrap();
        let mut commands = NativeSource::default();
        commands.visit_file(&file);
        assert_eq!(
            commands.events,
            BTreeSet::from(["ren-native-extra".into(), "ren-native-other".into()])
        );
        assert_eq!(commands.dataset, BTreeSet::from(["extra".into()]));
    }

    macro_rules! visit_unless_test {
        ($($method:ident: $node:ident),* $(,)?) => {
            $(fn $method(&mut self, node: &'ast syn::$node) {
                if !test_only(&node.attrs) {
                    visit::$method(self, node);
                }
            })*
        };
    }

    impl<'ast> Visit<'ast> for NativeSource<'ast> {
        visit_unless_test! {
            visit_file: File,
            visit_item_const: ItemConst,
            visit_item_enum: ItemEnum,
            visit_item_foreign_mod: ItemForeignMod,
            visit_item_impl: ItemImpl,
            visit_item_macro: ItemMacro,
            visit_item_mod: ItemMod,
            visit_item_static: ItemStatic,
            visit_item_struct: ItemStruct,
            visit_item_trait: ItemTrait,
            visit_item_trait_alias: ItemTraitAlias,
            visit_item_type: ItemType,
            visit_item_union: ItemUnion,
            visit_item_use: ItemUse,
            visit_impl_item_const: ImplItemConst,
            visit_impl_item_fn: ImplItemFn,
            visit_impl_item_macro: ImplItemMacro,
            visit_impl_item_type: ImplItemType,
            visit_trait_item_const: TraitItemConst,
            visit_trait_item_fn: TraitItemFn,
            visit_trait_item_macro: TraitItemMacro,
            visit_trait_item_type: TraitItemType,
            visit_foreign_item_fn: ForeignItemFn,
            visit_foreign_item_macro: ForeignItemMacro,
            visit_foreign_item_static: ForeignItemStatic,
            visit_foreign_item_type: ForeignItemType,
            visit_field: Field,
            visit_variant: Variant,
        }

        fn visit_item_extern_crate(&mut self, item: &'ast syn::ItemExternCrate) {
            if !test_only(&item.attrs) {
                self.unsupported |= item.ident.unraw() == "tauri";
                visit::visit_item_extern_crate(self, item);
            }
        }

        fn visit_use_tree(&mut self, tree: &'ast UseTree) {
            self.unsupported |= match tree {
                UseTree::Path(path) => path.ident.unraw() == "tauri" && imports_command(&path.tree),
                UseTree::Name(name) => name.ident.unraw() == "tauri",
                UseTree::Rename(rename) => rename.ident.unraw() == "tauri",
                _ => false,
            };
            visit::visit_use_tree(self, tree);
        }

        fn visit_item_fn(&mut self, function: &'ast syn::ItemFn) {
            if test_only(&function.attrs) {
                return;
            }
            for attr in &function.attrs {
                if supported_command(attr) {
                    self.functions.push(function);
                    visit::visit_attribute(self, attr);
                } else {
                    self.visit_attribute(attr);
                }
            }
            self.visit_visibility(&function.vis);
            self.visit_signature(&function.sig);
            self.visit_block(&function.block);
        }

        fn visit_attribute(&mut self, attr: &'ast Attribute) {
            self.unsupported |= command_attr(attr);
            visit::visit_attribute(self, attr);
        }

        fn visit_lit(&mut self, literal: &'ast syn::Lit) {
            self.record_string(literal);
        }

        fn visit_token_stream(&mut self, tokens: &'ast TokenStream) {
            self.unsupported |= contains_command(tokens.clone());
            self.macro_literals(tokens.clone());
        }
    }

    fn authorizes_first(stmt: &Stmt) -> bool {
        if let Stmt::Local(local) = stmt
            && let syn::Pat::Ident(binding) = &local.pat
        {
            let name = &binding.ident;
            let mutable = &binding.mutability;
            return *stmt == parse_quote!(let #mutable #name = authorized_page(&webview)?;);
        }
        *stmt == parse_quote!(authorize(&webview)?;)
            || *stmt == parse_quote!(authorized_page(&webview)?;)
    }

    fn verify_server_commands_authorize_first(
        sources: &BTreeMap<String, String>,
        permissions: &[&str],
    ) -> Result<(), String> {
        let required: BTreeSet<_> = permissions
            .iter()
            .filter_map(|p| p.strip_prefix("allow-"))
            .map(|name| name.replace('-', "_"))
            .collect();
        let mut found = BTreeSet::new();
        for (file, source) in sources {
            let ast = syn::parse_file(source).map_err(|err| format!("{file}: {err}"))?;
            let mut commands = NativeSource::default();
            commands.visit_file(&ast);
            if commands.unsupported {
                return Err(format!(
                    "{file}: unsupported tauri::command attribute or import"
                ));
            }
            for function in commands.functions {
                let name = function.sig.ident.unraw().to_string();
                if required.contains(&name) {
                    if !function.block.stmts.first().is_some_and(authorizes_first) {
                        return Err(format!("{file}: {name} must authorize first"));
                    }
                    found.insert(name);
                } else if !matches!(
                    name.as_str(),
                    "probe_server" | "local_server" | "manage_local_host"
                ) {
                    return Err(format!("{file}: unregistered command {name}"));
                }
            }
        }
        if let Some(name) = required.difference(&found).next() {
            return Err(format!("missing fn {name}"));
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

        let valid = "#[tauri::command] fn leak() { let mut p = authorized_page(&webview)?; }";
        check(
            r##"
                #[cfg(test)] mod tests { #[tauri::command] fn leak() {} }
                #[tauri::command] #[cfg(test)] fn leak() {}
                struct S { #[cfg(test)] f: ty!(#[tauri::command]) }
                enum E { #[cfg(test)] V(ty!(#[tauri::command])), A }
                log!("#[tauri::command]");
                mod nested { #[tauri::command] fn leak() { let mut p = authorized_page(&webview)?; } }
            "##,
            &["allow-leak"],
        )
        .unwrap();
        assert!(check(&format!("#[cfg(test)] {valid}"), &["allow-leak"]).is_err());
        assert!(check(&format!("{valid} fn broken( {{"), &["allow-leak"]).is_err());
        for unsupported in [
            "#[tauri::command] fn unregistered() {}",
            "wrap!({ #[tauri::command] fn leak() {} });",
            "#[cfg_attr(mobile, tauri::command)] fn leak() {}",
            "#[tauri::command] struct Unexpected;",
            r#"#[tauri::command(rename = "leak")] fn other() {}"#,
            "use tauri::command; #[command] fn leak() {}",
            "use tauri::{Runtime, command as cmd}; #[cmd] fn leak() {}",
            "use tauri::*; #[command] fn leak() {}",
            "use tauri as t; #[t::command] fn leak() {}",
            "use tauri::{self as t}; #[t::command] fn leak() {}",
            "use tauri; #[self::tauri::command] fn leak() {}",
            "#[macro_use] extern crate tauri; #[command] fn leak() {}",
            "extern crate tauri as t; #[t::command] fn leak() {}",
        ] {
            let source =
                format!("#[cfg(desktop)] {valid} #[cfg(mobile)] mod mobile {{ {unsupported} }}");
            assert!(check(&source, &["allow-leak"]).is_err(), "{unsupported}");
        }
        for stmt in [
            "#[cfg(desktop)] authorize(&webview)?;",
            "authorize(&mut webview)?;",
            "authorize(&webview)?",
            "let p = authorize(&webview)?;",
            "let ref p = authorized_page(&webview)?;",
        ] {
            let source = format!("#[tauri::command] fn leak() {{ {stmt} }}");
            assert!(check(&source, &["allow-leak"]).is_err(), "{stmt}");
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

    #[test]
    fn fuzz_origin_pattern_and_server_capability() {
        let mut rng = crate::tests::FuzzRng::new(0x4361_7061_6269_0001);
        let schemes = ["http", "https", "tauri", "file", "javascript", "ws"];
        let hosts = [
            "127.0.0.1",
            "localhost",
            "[::1]",
            "[::ffff:127.0.0.1]",
            "[fe80::1]",
            "ren.tailnet.ts.net",
            "xn--bcher-kva.example",
            "a*b.example",
            "a(b).example",
            "192.168.1.10",
        ];
        let ports = ["", ":80", ":443", ":5173", ":65535"];
        let paths = ["", "/", "/thread/1?x=2#h", "/api/daemon"];
        let mut accepted = 0usize;
        let mut rejected = 0usize;

        for _ in 0..400 {
            let userinfo = if rng.next_usize(6) == 0 {
                "user:pass@"
            } else {
                ""
            };
            let raw = format!(
                "{}://{}{}{}{}",
                rng.choose(&schemes),
                userinfo,
                rng.choose(&hosts),
                rng.choose(&ports),
                rng.choose(&paths)
            );
            let Ok(url) = Url::parse(&raw) else {
                continue;
            };
            match origin_pattern(&url) {
                Some(pattern) => {
                    accepted += 1;
                    let compiled: UrlPattern = pattern
                        .parse()
                        .expect("origin_pattern output must parse as UrlPattern");
                    let same_page = url.join("/some/path?q=1").unwrap();
                    assert!(
                        compiled.test(&same_page),
                        "pattern {pattern} must match same-origin {same_page}"
                    );
                    let foreign = Url::parse("https://evil.example:9999/").unwrap();
                    assert!(
                        !compiled.test(&foreign),
                        "pattern {pattern} must not match cross-origin {foreign}"
                    );
                    let _ = server_capability(0, pattern);
                }
                None => {
                    rejected += 1;
                }
            }
        }
        assert!(accepted > 0 && rejected > 0);
    }
}
