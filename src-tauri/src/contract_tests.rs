#![forbid(unsafe_code)]
#![cfg(test)]

use proc_macro2::{TokenStream, TokenTree};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use syn::ext::IdentExt;
use syn::punctuated::Punctuated;
use syn::visit::{self, Visit};
use syn::{Attribute, Expr, Meta, Path as SynPath, Stmt, Token, UseTree, parse_quote};

use crate::capability::SERVER_PERMISSIONS;

fn command_permission(command: &str) -> String {
    format!("allow-{}", command.replace('_', "-"))
}

fn has_cfg_ident(attrs: &[Attribute], target: &str) -> bool {
    attrs.iter().any(|attr| {
        attr.path().is_ident("cfg")
            && attr
                .parse_args::<syn::Ident>()
                .is_ok_and(|id| id.unraw() == target)
    })
}

fn extract_string_array_expr(expr: &Expr) -> Vec<String> {
    let array_expr = match expr {
        Expr::Reference(reference) => &*reference.expr,
        other => other,
    };
    let array = match array_expr {
        Expr::Array(array) => Some(array),
        _ => None,
    }
    .expect("expected string slice array literal");
    let items: Vec<String> = array
        .elems
        .iter()
        .map(|elem| {
            match elem {
                Expr::Lit(lit) => match &lit.lit {
                    syn::Lit::Str(s) => Some(s.value()),
                    _ => None,
                },
                _ => None,
            }
            .expect("expected string literal in command list")
        })
        .collect();
    assert!(!items.is_empty(), "command list must not be empty");
    items
}

fn extract_const_str_slice(source: &str, cfg_ident: Option<&str>, const_name: &str) -> Vec<String> {
    struct ConstSliceFinder<'a> {
        cfg_ident: Option<&'a str>,
        const_name: &'a str,
        matches: Vec<Vec<String>>,
    }

    impl<'ast> Visit<'ast> for ConstSliceFinder<'_> {
        fn visit_item_mod(&mut self, node: &'ast syn::ItemMod) {
            if !test_only(&node.attrs) {
                visit::visit_item_mod(self, node);
            }
        }

        fn visit_item_const(&mut self, node: &'ast syn::ItemConst) {
            if test_only(&node.attrs) {
                return;
            }
            if node.ident.unraw() == self.const_name
                && self
                    .cfg_ident
                    .is_none_or(|expected| has_cfg_ident(&node.attrs, expected))
            {
                self.matches.push(extract_string_array_expr(&node.expr));
            }
        }
    }

    let file = syn::parse_file(source).expect("valid Rust source");
    let mut finder = ConstSliceFinder {
        cfg_ident,
        const_name,
        matches: Vec::new(),
    };
    finder.visit_file(&file);
    assert_eq!(
        finder.matches.len(),
        1,
        "expected one {cfg_ident:?} const {const_name}"
    );
    finder.matches.into_iter().next().unwrap()
}

fn extract_generate_handler(source: &str) -> Vec<String> {
    struct HandlerFinder {
        matches: Vec<Vec<String>>,
    }

    impl<'ast> Visit<'ast> for HandlerFinder {
        fn visit_item_mod(&mut self, node: &'ast syn::ItemMod) {
            if !test_only(&node.attrs) {
                visit::visit_item_mod(self, node);
            }
        }

        fn visit_item_fn(&mut self, node: &'ast syn::ItemFn) {
            if !test_only(&node.attrs) {
                visit::visit_item_fn(self, node);
            }
        }

        fn visit_macro(&mut self, mac: &'ast syn::Macro) {
            let segments = &mac.path.segments;
            let is_handler = segments.len() == 2
                && segments[0].ident.unraw() == "tauri"
                && segments[1].ident.unraw() == "generate_handler";
            if !is_handler {
                return;
            }
            let parsed: Punctuated<SynPath, Token![,]> = mac
                .parse_body_with(Punctuated::parse_terminated)
                .expect("comma-separated command paths in generate_handler!");
            let commands: Vec<String> = parsed
                .iter()
                .map(|path| {
                    let segs: Vec<String> = path
                        .segments
                        .iter()
                        .map(|seg| seg.ident.unraw().to_string())
                        .collect();
                    assert!(
                        segs.len() == 1 || segs[0] == "native",
                        "command {} must live in lib.rs or native::* for ACL verification",
                        segs.join("::")
                    );
                    segs.last().unwrap().clone()
                })
                .collect();
            assert!(!commands.is_empty(), "generate_handler must not be empty");
            self.matches.push(commands);
        }
    }

    let file = syn::parse_file(source).expect("valid Rust source");
    let mut finder = HandlerFinder {
        matches: Vec::new(),
    };
    finder.visit_file(&file);
    assert_eq!(
        finder.matches.len(),
        1,
        "expected one generate_handler in lib.rs"
    );
    finder.matches.into_iter().next().unwrap()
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
    let build_commands = extract_const_str_slice(include_str!("../build.rs"), None, "COMMANDS");
    let build_set = unique_set(&build_commands, "build.rs COMMANDS");

    let lib_source = include_str!("lib.rs");
    let native_source = include_str!("native.rs");

    let handler_commands = extract_generate_handler(lib_source);
    let handler_set = unique_set(&handler_commands, "lib.rs generate_handler!");
    assert_eq!(build_set, handler_set);

    let desktop_shell = extract_const_str_slice(native_source, Some("desktop"), "SHELL_COMMANDS");
    let mobile_shell = extract_const_str_slice(native_source, Some("mobile"), "SHELL_COMMANDS");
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

fn token_stream_has_unsafe(tokens: TokenStream) -> bool {
    tokens.into_iter().any(|token| match token {
        TokenTree::Ident(id) => id.unraw() == "unsafe",
        TokenTree::Group(group) => token_stream_has_unsafe(group.stream()),
        _ => false,
    })
}

fn has_prod_unsafe(source: &str) -> bool {
    #[derive(Default)]
    struct ProdUnsafeFinder {
        found: bool,
    }

    impl<'ast> Visit<'ast> for ProdUnsafeFinder {
        fn visit_item_mod(&mut self, node: &'ast syn::ItemMod) {
            if !test_only(&node.attrs) {
                visit::visit_item_mod(self, node);
            }
        }

        fn visit_item_fn(&mut self, node: &'ast syn::ItemFn) {
            if test_only(&node.attrs) {
                return;
            }
            self.found |= node.sig.unsafety.is_some();
            visit::visit_item_fn(self, node);
        }

        fn visit_impl_item_fn(&mut self, node: &'ast syn::ImplItemFn) {
            if test_only(&node.attrs) {
                return;
            }
            self.found |= node.sig.unsafety.is_some();
            visit::visit_impl_item_fn(self, node);
        }

        fn visit_trait_item_fn(&mut self, node: &'ast syn::TraitItemFn) {
            if test_only(&node.attrs) {
                return;
            }
            self.found |= node.sig.unsafety.is_some();
            visit::visit_trait_item_fn(self, node);
        }

        fn visit_item_trait(&mut self, node: &'ast syn::ItemTrait) {
            if test_only(&node.attrs) {
                return;
            }
            self.found |= node.unsafety.is_some();
            visit::visit_item_trait(self, node);
        }

        fn visit_item_impl(&mut self, node: &'ast syn::ItemImpl) {
            if test_only(&node.attrs) {
                return;
            }
            self.found |= node.unsafety.is_some();
            visit::visit_item_impl(self, node);
        }

        fn visit_item_foreign_mod(&mut self, node: &'ast syn::ItemForeignMod) {
            if test_only(&node.attrs) {
                return;
            }
            self.found |= node.unsafety.is_some() || !node.items.is_empty();
            visit::visit_item_foreign_mod(self, node);
        }

        fn visit_item_macro(&mut self, node: &'ast syn::ItemMacro) {
            if test_only(&node.attrs) {
                return;
            }
            self.found |= token_stream_has_unsafe(node.mac.tokens.clone());
            visit::visit_item_macro(self, node);
        }

        fn visit_expr_unsafe(&mut self, node: &'ast syn::ExprUnsafe) {
            self.found = true;
            visit::visit_expr_unsafe(self, node);
        }

        fn visit_type_bare_fn(&mut self, node: &'ast syn::TypeBareFn) {
            self.found |= node.unsafety.is_some();
            visit::visit_type_bare_fn(self, node);
        }

        fn visit_attribute(&mut self, attr: &'ast Attribute) {
            if attr.path().is_ident("unsafe") {
                self.found = true;
            }
            visit::visit_attribute(self, attr);
        }

        fn visit_macro(&mut self, mac: &'ast syn::Macro) {
            self.found |= token_stream_has_unsafe(mac.tokens.clone());
            visit::visit_macro(self, mac);
        }
    }

    let file = syn::parse_file(source).expect("valid Rust source");
    let mut finder = ProdUnsafeFinder::default();
    finder.visit_file(&file);
    finder.found
}

fn test_only(attrs: &[Attribute]) -> bool {
    attrs.iter().any(|attr| {
        attr.path().is_ident("cfg") && attr.parse_args::<syn::Ident>().is_ok_and(|id| id == "test")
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

    assert!(!has_prod_unsafe("#[allow(unsafe_code)]\npub fn safe() {}"));
    assert!(!has_prod_unsafe(
        "pub fn msg() -> &'static str { \"unsafe\" }"
    ));
    assert!(!has_prod_unsafe(
        "#[cfg(test)]\nmod tests { fn t() { unsafe { let _ = 1; } } }\npub fn safe() {}"
    ));
    assert!(has_prod_unsafe("pub fn ffi() { unsafe { let _ = 1; } }"));
    assert!(has_prod_unsafe(
        "#[cfg(test)]\nfn test_only() {}\npub fn after_test() { unsafe { let _ = 1; } }"
    ));
    assert!(has_prod_unsafe("unsafe extern \"C\" { fn ffi_sym(); }"));

    for (file, source) in &sources {
        if allowlist.contains(file) {
            assert!(
                has_prod_unsafe(source),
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
