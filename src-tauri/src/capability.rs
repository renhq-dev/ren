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

    fn collect_rs_files(dir: &Path, root: &Path, out: &mut Vec<(String, String)>) {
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
                out.push((rel, source));
            }
        }
    }

    fn crate_rs_sources() -> Vec<(String, String)> {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        collect_rs_files(&root, &root, &mut files);
        files
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    enum Token {
        Ident(String),
        Punct(char),
        Other,
    }

    fn skip_comment(bytes: &[u8], i: usize) -> Option<usize> {
        let len = bytes.len();
        if i + 1 >= len || bytes[i] != b'/' {
            return None;
        }
        if bytes[i + 1] == b'/' {
            let mut cursor = i + 2;
            while cursor < len && bytes[cursor] != b'\n' {
                cursor += 1;
            }
            return Some(cursor);
        }
        if bytes[i + 1] == b'*' {
            let mut cursor = i + 2;
            let mut depth = 1usize;
            while cursor + 1 < len && depth > 0 {
                if bytes[cursor] == b'/' && bytes[cursor + 1] == b'*' {
                    depth += 1;
                    cursor += 2;
                } else if bytes[cursor] == b'*' && bytes[cursor + 1] == b'/' {
                    depth -= 1;
                    cursor += 2;
                } else {
                    cursor += 1;
                }
            }
            return Some(cursor);
        }
        None
    }

    fn skip_quoted(bytes: &[u8], start: usize, quote: u8) -> usize {
        let len = bytes.len();
        let mut i = start;
        while i < len {
            if bytes[i] == b'\\' {
                i += 2;
            } else if bytes[i] == quote {
                return i + 1;
            } else {
                i += 1;
            }
        }
        len
    }

    fn skip_lifetime_or_char(source: &str, start: usize) -> usize {
        let bytes = source.as_bytes();
        let len = bytes.len();
        let i = start + 1;
        if i >= len {
            return len;
        }
        if bytes[i] == b'\\' {
            return skip_quoted(bytes, i, b'\'');
        }
        let rest = &source[i..];
        let mut chars = rest.chars();
        let Some(first) = chars.next() else {
            return len;
        };
        let after_first = i + first.len_utf8();
        if bytes.get(after_first) == Some(&b'\'') {
            return after_first + 1;
        }
        let mut cursor = if rest.starts_with("r#") { i + 2 } else { i };
        for ch in source[cursor..].chars() {
            if ch == '_' || ch.is_ascii_alphanumeric() || (!ch.is_ascii() && !ch.is_whitespace()) {
                cursor += ch.len_utf8();
            } else {
                break;
            }
        }
        cursor
    }

    fn tokenize_rust(source: &str) -> Vec<Token> {
        let bytes = source.as_bytes();
        let len = bytes.len();
        let mut i = 0;
        let mut tokens = Vec::new();

        while i < len {
            let b = bytes[i];
            if b.is_ascii_whitespace() {
                i += 1;
            } else if let Some(next) = skip_comment(bytes, i) {
                i = next;
            } else if let Some(next) = skip_raw_string(bytes, i) {
                tokens.push(Token::Other);
                i = next;
            } else if b == b'"' || ((b == b'b' || b == b'c') && bytes.get(i + 1) == Some(&b'"')) {
                let start = if b == b'"' { i + 1 } else { i + 2 };
                tokens.push(Token::Other);
                i = skip_quoted(bytes, start, b'"');
            } else if b == b'b' && bytes.get(i + 1) == Some(&b'\'') {
                tokens.push(Token::Other);
                i = skip_quoted(bytes, i + 2, b'\'');
            } else if b == b'\'' {
                tokens.push(Token::Other);
                i = skip_lifetime_or_char(source, i);
            } else if b == b'r'
                && bytes.get(i + 1) == Some(&b'#')
                && bytes
                    .get(i + 2)
                    .is_some_and(|c| c.is_ascii_alphabetic() || *c == b'_')
            {
                let start = i + 2;
                i = start;
                while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                    i += 1;
                }
                tokens.push(Token::Ident(source[start..i].to_string()));
            } else if b.is_ascii_alphabetic() || b == b'_' {
                let start = i;
                i += 1;
                while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                    i += 1;
                }
                tokens.push(Token::Ident(source[start..i].to_string()));
            } else if b.is_ascii_digit() {
                while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                    i += 1;
                }
                tokens.push(Token::Other);
            } else if b.is_ascii_punctuation() {
                tokens.push(Token::Punct(b as char));
                i += 1;
            } else {
                i += 1;
            }
        }
        tokens
    }

    fn skip_raw_string(bytes: &[u8], start: usize) -> Option<usize> {
        let len = bytes.len();
        let mut i = start;
        if bytes[i] == b'b' || bytes[i] == b'c' {
            i += 1;
        }
        if i >= len || bytes[i] != b'r' {
            return None;
        }
        i += 1;
        let mut hashes = 0usize;
        while i < len && bytes[i] == b'#' {
            hashes += 1;
            i += 1;
        }
        if i >= len || bytes[i] != b'"' {
            return None;
        }
        i += 1;
        while i < len {
            if bytes[i] == b'"' {
                let mut matched = 0usize;
                let mut k = i + 1;
                while matched < hashes && k < len && bytes[k] == b'#' {
                    matched += 1;
                    k += 1;
                }
                if matched == hashes {
                    return Some(k);
                }
            }
            i += 1;
        }
        Some(len)
    }

    fn matching_delim(tokens: &[Token], open_idx: usize, open: char, close: char) -> Option<usize> {
        if tokens.get(open_idx) != Some(&Token::Punct(open)) {
            return None;
        }
        let mut depth = 0usize;
        for (idx, token) in tokens.iter().enumerate().skip(open_idx) {
            if *token == Token::Punct(open) {
                depth += 1;
            } else if *token == Token::Punct(close) {
                depth -= 1;
                if depth == 0 {
                    return Some(idx);
                }
            }
        }
        None
    }

    fn is_cfg_test_predicate(tokens: &[Token]) -> bool {
        let tokens = tokens.strip_suffix(&[Token::Punct(',')]).unwrap_or(tokens);
        if tokens == [Token::Ident("test".into())] {
            return true;
        }
        if tokens.get(1) == Some(&Token::Punct('('))
            && matching_delim(tokens, 1, '(', ')') == Some(tokens.len() - 1)
        {
            let parts: Vec<&[Token]> = split_top_level_commas(&tokens[2..tokens.len() - 1])
                .into_iter()
                .filter(|part| !part.is_empty())
                .collect();
            if tokens.first() == Some(&Token::Ident("all".into())) {
                return parts.into_iter().any(is_cfg_test_predicate);
            }
            if tokens.first() == Some(&Token::Ident("any".into())) {
                return !parts.is_empty() && parts.into_iter().all(is_cfg_test_predicate);
            }
        }
        false
    }

    fn is_cfg_test_attr(attr_tokens: &[Token]) -> bool {
        attr_tokens.first() == Some(&Token::Ident("cfg".into()))
            && attr_tokens.get(1) == Some(&Token::Punct('('))
            && matching_delim(attr_tokens, 1, '(', ')') == Some(attr_tokens.len() - 1)
            && is_cfg_test_predicate(&attr_tokens[2..attr_tokens.len() - 1])
    }

    enum ItemHeader {
        Complete(usize),
        Body {
            cursor: usize,
            needs_semicolon: bool,
        },
    }

    fn parse_cfg_test_item_header(tokens: &[Token], start: usize) -> Option<ItemHeader> {
        let mut cursor = start;
        while tokens.get(cursor) == Some(&Token::Punct('#'))
            && tokens.get(cursor + 1) == Some(&Token::Punct('['))
        {
            cursor = matching_delim(tokens, cursor + 1, '[', ']')? + 1;
        }
        let mut saw_extern = false;
        while cursor < tokens.len() {
            match tokens.get(cursor) {
                Some(Token::Ident(kw)) if kw == "pub" => {
                    cursor += 1;
                    if tokens.get(cursor) == Some(&Token::Punct('(')) {
                        cursor = matching_delim(tokens, cursor, '(', ')')? + 1;
                    }
                }
                Some(Token::Ident(kw)) if matches!(kw.as_str(), "default" | "async" | "unsafe") => {
                    cursor += 1;
                }
                Some(Token::Ident(kw))
                    if kw == "const"
                        && matches!(
                            tokens.get(cursor + 1),
                            Some(Token::Ident(next)) if next == "fn" || next == "unsafe"
                        ) =>
                {
                    cursor += 1;
                }
                Some(Token::Ident(kw)) if kw == "extern" => {
                    saw_extern = true;
                    cursor += 1;
                    if tokens.get(cursor) == Some(&Token::Other) {
                        cursor += 1;
                    }
                }
                _ => break,
            }
        }
        match tokens.get(cursor) {
            Some(Token::Punct('{')) if saw_extern => Some(ItemHeader::Complete(
                matching_delim(tokens, cursor, '{', '}')? + 1,
            )),
            Some(Token::Ident(kw)) if saw_extern && kw == "crate" => Some(ItemHeader::Body {
                cursor: cursor + 1,
                needs_semicolon: true,
            }),
            Some(Token::Ident(kw))
                if matches!(
                    kw.as_str(),
                    "fn" | "mod" | "struct" | "enum" | "union" | "trait" | "impl"
                ) =>
            {
                Some(ItemHeader::Body {
                    cursor: cursor + 1,
                    needs_semicolon: false,
                })
            }
            Some(Token::Ident(kw))
                if matches!(kw.as_str(), "const" | "static" | "type" | "use")
                    && tokens.get(cursor + 1) != Some(&Token::Punct(':')) =>
            {
                Some(ItemHeader::Body {
                    cursor: cursor + 1,
                    needs_semicolon: true,
                })
            }
            Some(Token::Ident(kw))
                if kw == "macro_rules" && tokens.get(cursor + 1) == Some(&Token::Punct('!')) =>
            {
                Some(ItemHeader::Body {
                    cursor: cursor + 2,
                    needs_semicolon: false,
                })
            }
            _ => None,
        }
    }

    fn skip_cfg_test_item(tokens: &[Token], start: usize) -> Option<usize> {
        let (mut cursor, needs_semicolon) = match parse_cfg_test_item_header(tokens, start)? {
            ItemHeader::Complete(end) => return Some(end),
            ItemHeader::Body {
                cursor,
                needs_semicolon,
            } => (cursor, needs_semicolon),
        };
        let header_end = cursor;
        let mut angle = 0usize;
        while cursor < tokens.len() {
            match &tokens[cursor] {
                Token::Punct('(') => {
                    cursor = matching_delim(tokens, cursor, '(', ')')? + 1;
                }
                Token::Punct('[') => {
                    cursor = matching_delim(tokens, cursor, '[', ']')? + 1;
                }
                Token::Punct('{') => {
                    let close = matching_delim(tokens, cursor, '{', '}')?;
                    cursor = close + 1;
                    if angle == 0 && !needs_semicolon {
                        return Some(cursor);
                    }
                }
                Token::Punct(';') => {
                    return Some(cursor + 1);
                }
                Token::Punct('}' | ')' | ']') => {
                    return None;
                }
                Token::Punct('<') => {
                    angle += 1;
                    cursor += 1;
                }
                Token::Punct('>') => {
                    let is_arrow = cursor > header_end
                        && matches!(tokens.get(cursor - 1), Some(Token::Punct('-' | '=')));
                    if !is_arrow {
                        angle = angle.saturating_sub(1);
                    }
                    cursor += 1;
                }
                _ => {
                    cursor += 1;
                }
            }
        }
        None
    }

    fn strip_cfg_test_modules(tokens: &[Token]) -> (Vec<Token>, bool) {
        let mut out = Vec::with_capacity(tokens.len());
        let mut has_unstripped_cfg_test = false;
        let mut i = 0;
        while i < tokens.len() {
            if tokens[i] == Token::Punct('#') {
                if tokens.get(i + 1) == Some(&Token::Punct('['))
                    && let Some(close) = matching_delim(tokens, i + 1, '[', ']')
                    && is_cfg_test_attr(&tokens[i + 2..close])
                {
                    if let Some(after_item) = skip_cfg_test_item(tokens, close + 1) {
                        i = after_item;
                        continue;
                    }
                    has_unstripped_cfg_test = true;
                } else if tokens.get(i + 1) == Some(&Token::Punct('!'))
                    && tokens.get(i + 2) == Some(&Token::Punct('['))
                    && let Some(close) = matching_delim(tokens, i + 2, '[', ']')
                    && is_cfg_test_attr(&tokens[i + 3..close])
                {
                    has_unstripped_cfg_test = true;
                }
            }
            out.push(tokens[i].clone());
            i += 1;
        }
        (out, has_unstripped_cfg_test)
    }

    fn parse_command_attr(attr_tokens: &[Token]) -> Option<bool> {
        let rest = if attr_tokens.first() == Some(&Token::Ident("tauri".into()))
            && attr_tokens.get(1) == Some(&Token::Punct(':'))
            && attr_tokens.get(2) == Some(&Token::Punct(':'))
            && attr_tokens.get(3) == Some(&Token::Ident("command".into()))
        {
            &attr_tokens[4..]
        } else if attr_tokens.first() == Some(&Token::Ident("command".into())) {
            &attr_tokens[1..]
        } else {
            return None;
        };
        if rest.is_empty() {
            return Some(false);
        }
        let has_rename = rest
            .windows(2)
            .any(|pair| pair[0] == Token::Ident("rename".into()) && pair[1] == Token::Punct('='));
        Some(has_rename)
    }

    fn split_top_level_commas(tokens: &[Token]) -> Vec<&[Token]> {
        let mut parts = Vec::new();
        let mut start = 0;
        let mut angle = 0usize;
        let mut paren = 0usize;
        let mut bracket = 0usize;
        for (idx, token) in tokens.iter().enumerate() {
            match token {
                Token::Punct('<') => angle += 1,
                Token::Punct('>') => angle = angle.saturating_sub(1),
                Token::Punct('(') => paren += 1,
                Token::Punct(')') => paren = paren.saturating_sub(1),
                Token::Punct('[') => bracket += 1,
                Token::Punct(']') => bracket = bracket.saturating_sub(1),
                Token::Punct(',') if angle == 0 && paren == 0 && bracket == 0 => {
                    parts.push(&tokens[start..idx]);
                    start = idx + 1;
                }
                _ => {}
            }
        }
        if start < tokens.len() {
            parts.push(&tokens[start..]);
        }
        parts
    }

    fn extract_webview_param(params: &[Token]) -> Option<String> {
        for param in split_top_level_commas(params) {
            let Some(colon) = param.iter().position(|token| *token == Token::Punct(':')) else {
                continue;
            };
            let pat = &param[..colon];
            let ty = &param[colon + 1..];
            let Some(Token::Ident(name)) = pat.last() else {
                continue;
            };
            let is_webview = ty.iter().enumerate().any(|(idx, token)| {
                *token == Token::Ident("Webview".into())
                    && (idx == 0
                        || ty.get(idx - 1) == Some(&Token::Punct(':'))
                        || ty.get(idx - 1) == Some(&Token::Punct('&')))
            });
            if is_webview {
                return Some(name.clone());
            }
        }
        None
    }

    fn first_statement(body: &[Token]) -> Option<&[Token]> {
        let mut paren = 0usize;
        let mut bracket = 0usize;
        let mut brace = 0usize;
        for (idx, token) in body.iter().enumerate() {
            match token {
                Token::Punct('(') => paren += 1,
                Token::Punct(')') => paren = paren.saturating_sub(1),
                Token::Punct('[') => bracket += 1,
                Token::Punct(']') => bracket = bracket.saturating_sub(1),
                Token::Punct('{') => brace += 1,
                Token::Punct('}') => brace = brace.saturating_sub(1),
                Token::Punct(';') if paren == 0 && bracket == 0 && brace == 0 => {
                    return Some(&body[..idx]);
                }
                _ => {}
            }
        }
        None
    }

    fn strip_auth_path_prefix<'a>(tokens: &'a [Token], fn_name: &str) -> Option<&'a [Token]> {
        let allowed_prefixes: &[&[&str]] = &[
            &[],
            &["auth"],
            &["self", "auth"],
            &["super", "auth"],
            &["crate", "native", "auth"],
        ];
        for prefix in allowed_prefixes {
            let mut idx = 0;
            let mut ok = true;
            for &seg in *prefix {
                if tokens.get(idx) == Some(&Token::Ident(seg.into()))
                    && tokens.get(idx + 1) == Some(&Token::Punct(':'))
                    && tokens.get(idx + 2) == Some(&Token::Punct(':'))
                {
                    idx += 3;
                } else {
                    ok = false;
                    break;
                }
            }
            if ok && tokens.get(idx) == Some(&Token::Ident(fn_name.into())) {
                return Some(&tokens[idx + 1..]);
            }
        }
        None
    }

    fn matches_webview_call_with_try(tail: &[Token], webview_param: &str) -> bool {
        tail == [
            Token::Punct('('),
            Token::Punct('&'),
            Token::Ident(webview_param.into()),
            Token::Punct(')'),
            Token::Punct('?'),
        ]
    }

    fn statement_enforces_server_pin(stmt: &[Token], webview_param: &str) -> bool {
        if let Some(tail) = strip_auth_path_prefix(stmt, "authorize")
            && matches_webview_call_with_try(tail, webview_param)
        {
            return true;
        }
        if stmt.first() == Some(&Token::Ident("let".into())) {
            let mut cursor = 1;
            if stmt.get(cursor) == Some(&Token::Ident("mut".into())) {
                cursor += 1;
            }
            if matches!(stmt.get(cursor), Some(Token::Ident(_)))
                && stmt.get(cursor + 1) == Some(&Token::Punct('='))
                && let Some(tail) = strip_auth_path_prefix(&stmt[cursor + 2..], "authorized_page")
                && matches_webview_call_with_try(tail, webview_param)
            {
                return true;
            }
        }
        false
    }

    struct CommandDef {
        file: String,
        name: String,
        webview_param: Option<String>,
        body: Vec<Token>,
    }

    struct ParsedCrateAuth {
        commands: BTreeMap<String, Vec<CommandDef>>,
        authorize_defs: Vec<(String, Vec<Token>)>,
        authorized_page_defs: Vec<(String, Vec<Token>)>,
        errors: Vec<String>,
    }

    fn parse_command_after_attr(
        file: &str,
        tokens: &[Token],
        after_attr: usize,
        errors: &mut Vec<String>,
    ) -> Option<CommandDef> {
        let mut cursor = after_attr;
        while tokens.get(cursor) == Some(&Token::Punct('#'))
            && tokens.get(cursor + 1) == Some(&Token::Punct('['))
        {
            let next_close = matching_delim(tokens, cursor + 1, '[', ']')?;
            cursor = next_close + 1;
        }
        while cursor < tokens.len() {
            match tokens.get(cursor) {
                Some(Token::Ident(kw))
                    if matches!(kw.as_str(), "pub" | "async" | "unsafe" | "const") =>
                {
                    cursor += 1;
                    if kw == "pub"
                        && tokens.get(cursor) == Some(&Token::Punct('('))
                        && let Some(close) = matching_delim(tokens, cursor, '(', ')')
                    {
                        cursor = close + 1;
                    }
                }
                _ => break,
            }
        }
        if tokens.get(cursor) != Some(&Token::Ident("fn".into())) {
            errors.push(format!("{file}: expected fn after #[tauri::command]"));
            return None;
        }
        let Some(Token::Ident(cmd_name)) = tokens.get(cursor + 1).cloned() else {
            errors.push(format!("{file}: missing command function name"));
            return None;
        };
        cursor += 2;
        if tokens.get(cursor) == Some(&Token::Punct('<')) {
            let Some(close) = matching_delim(tokens, cursor, '<', '>') else {
                errors.push(format!("{file}: unclosed generics on {cmd_name}"));
                return None;
            };
            cursor = close + 1;
        }
        let Some(params_close) = matching_delim(tokens, cursor, '(', ')') else {
            errors.push(format!("{file}: missing parameter list on {cmd_name}"));
            return None;
        };
        let webview_param = extract_webview_param(&tokens[cursor + 1..params_close]);
        cursor = params_close + 1;
        while cursor < tokens.len() && tokens[cursor] != Token::Punct('{') {
            cursor += 1;
        }
        let Some(body_close) = matching_delim(tokens, cursor, '{', '}') else {
            errors.push(format!("{file}: missing body on {cmd_name}"));
            return None;
        };
        Some(CommandDef {
            file: file.to_string(),
            name: cmd_name,
            webview_param,
            body: tokens[cursor + 1..body_close].to_vec(),
        })
    }

    fn scan_crate_auth(files: &[(String, String)]) -> ParsedCrateAuth {
        let mut parsed = ParsedCrateAuth {
            commands: BTreeMap::new(),
            authorize_defs: Vec::new(),
            authorized_page_defs: Vec::new(),
            errors: Vec::new(),
        };
        for (file, source) in files {
            let (tokens, has_unstripped_cfg_test) = strip_cfg_test_modules(&tokenize_rust(source));
            if has_unstripped_cfg_test {
                parsed.errors.push(format!(
                    "{file}: test-only #[cfg(...)] is only supported on items"
                ));
            }
            let mut i = 0;
            while i < tokens.len() {
                if tokens[i] == Token::Ident("as".into())
                    && matches!(
                        tokens.get(i + 1),
                        Some(Token::Ident(alias))
                            if alias == "authorize" || alias == "authorized_page"
                    )
                {
                    parsed
                        .errors
                        .push(format!("{file}: forbidden alias for auth helper"));
                }
                if tokens[i] == Token::Ident("fn".into())
                    && let Some(Token::Ident(fn_name)) = tokens.get(i + 1)
                    && (fn_name == "authorize" || fn_name == "authorized_page")
                    && let Some(body_open) = tokens[i + 2..]
                        .iter()
                        .position(|t| *t == Token::Punct('{'))
                        .map(|rel| i + 2 + rel)
                    && let Some(body_close) = matching_delim(&tokens, body_open, '{', '}')
                {
                    let body = tokens[body_open + 1..body_close].to_vec();
                    if fn_name == "authorize" {
                        parsed.authorize_defs.push((file.clone(), body));
                    } else {
                        parsed.authorized_page_defs.push((file.clone(), body));
                    }
                }
                if tokens[i] == Token::Punct('#')
                    && tokens.get(i + 1) == Some(&Token::Punct('['))
                    && let Some(attr_close) = matching_delim(&tokens, i + 1, '[', ']')
                    && let Some(has_rename) = parse_command_attr(&tokens[i + 2..attr_close])
                {
                    if has_rename {
                        parsed.errors.push(format!(
                            "{file}: renamed tauri::command requires updating ACL sync parsing"
                        ));
                    }
                    if let Some(def) =
                        parse_command_after_attr(file, &tokens, attr_close + 1, &mut parsed.errors)
                    {
                        parsed
                            .commands
                            .entry(def.name.clone())
                            .or_default()
                            .push(def);
                    }
                    i = attr_close + 1;
                    continue;
                }
                i += 1;
            }
        }
        parsed
    }

    fn verify_server_command_auth(
        files: &[(String, String)],
        server_permissions: &[&str],
    ) -> Result<(), Vec<String>> {
        let mut parsed = scan_crate_auth(files);

        if parsed.authorize_defs.len() == 1 {
            if !parsed.authorize_defs[0]
                .1
                .contains(&Token::Ident("authorized_page".into()))
            {
                parsed.errors.push(format!(
                    "{}: fn authorize must delegate to authorized_page",
                    parsed.authorize_defs[0].0
                ));
            }
        } else {
            parsed.errors.push(format!(
                "expected exactly one production fn authorize definition, found {}",
                parsed.authorize_defs.len()
            ));
        }

        if parsed.authorized_page_defs.len() == 1 {
            let (file, body) = &parsed.authorized_page_defs[0];
            if !body.contains(&Token::Ident("caller_allowed".into()))
                || !body.contains(&Token::Ident("ServerPin".into()))
            {
                parsed.errors.push(format!(
                    "{file}: fn authorized_page must check ServerPin via caller_allowed"
                ));
            }
        } else {
            parsed.errors.push(format!(
                "expected exactly one production fn authorized_page definition, found {}",
                parsed.authorized_page_defs.len()
            ));
        }

        for &permission in server_permissions {
            let Some(kebab) = permission.strip_prefix("allow-") else {
                continue;
            };
            let cmd = kebab.replace('-', "_");
            let Some(defs) = parsed.commands.get(&cmd) else {
                parsed.errors.push(format!(
                    "SERVER_PERMISSIONS grants {permission} but no #[tauri::command] fn {cmd} was found"
                ));
                continue;
            };
            for def in defs {
                let Some(param) = def.webview_param.as_deref() else {
                    parsed.errors.push(format!(
                        "{}: command {} must accept a Webview parameter to enforce ServerPin",
                        def.file, def.name
                    ));
                    continue;
                };
                let Some(stmt) = first_statement(&def.body) else {
                    parsed.errors.push(format!(
                        "{}: command {} has no first statement calling authorize/authorized_page",
                        def.file, def.name
                    ));
                    continue;
                };
                if !statement_enforces_server_pin(stmt, param) {
                    parsed.errors.push(format!(
                        "{}: command {} must call authorize(&{param})?; or let page = authorized_page(&{param})?; as its first statement",
                        def.file, def.name
                    ));
                }
            }
        }

        if parsed.errors.is_empty() {
            Ok(())
        } else {
            Err(parsed.errors)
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

    #[test]
    fn every_server_permission_command_enforces_server_pin_as_its_first_statement() {
        let sources = crate_rs_sources();
        assert_eq!(
            verify_server_command_auth(&sources, SERVER_PERMISSIONS),
            Ok(())
        );
    }

    fn synthetic_auth_rs() -> (String, String) {
        (
            "native/auth.rs".to_string(),
            r#"
            pub(crate) fn authorized_page<R: Runtime>(webview: &Webview<R>) -> Result<Url, String> {
                let pinned = webview.state::<ServerPin>();
                if caller_allowed(&page, pinned, &home, false) { Ok(page) } else { Err("no".into()) }
            }
            pub(crate) fn authorize<R: Runtime>(webview: &Webview<R>) -> Result<(), String> {
                authorized_page(webview).map(|_| ())
            }
            "#
            .to_string(),
        )
    }

    const BYPASS_CASES: &[(&str, &str)] = &[
        (
            "missing authorize",
            "#[tauri::command] pub async fn secret_op<R: Runtime>(webview: Webview<R>) -> Result<(), String> { Ok(()) }",
        ),
        (
            "commented authorize",
            "#[tauri::command] pub async fn secret_op<R: Runtime>(webview: Webview<R>) -> Result<(), String> {\n// authorize(&webview)?;\nOk(())\n}",
        ),
        (
            "string literal authorize",
            r#"#[tauri::command] pub async fn secret_op<R: Runtime>(webview: Webview<R>) -> Result<(), String> { let _ = "authorize(&webview)?;"; Ok(()) }"#,
        ),
        (
            "ignored Result without ?",
            "#[tauri::command] pub async fn secret_op<R: Runtime>(webview: Webview<R>) -> Result<(), String> { let _ = authorize(&webview); Ok(()) }",
        ),
        (
            "side effect before authorize",
            "#[tauri::command] pub async fn secret_op<R: Runtime>(webview: Webview<R>) -> Result<(), String> { do_something(); authorize(&webview)?; Ok(()) }",
        ),
        (
            "conditional authorize",
            "#[tauri::command] pub async fn secret_op<R: Runtime>(webview: Webview<R>) -> Result<(), String> { if true { authorize(&webview)?; } Ok(()) }",
        ),
        (
            "hoisted shadowing fn authorize",
            "#[tauri::command] pub async fn secret_op<R: Runtime>(webview: Webview<R>) -> Result<(), String> { authorize(&webview)?; fn authorize<R: Runtime>(_: &Webview<R>) -> Result<(), String> { Ok(()) } Ok(()) }",
        ),
        (
            "second cfg arm missing authorize",
            "#[tauri::command] #[cfg(desktop)] pub async fn secret_op<R: Runtime>(webview: Webview<R>) -> Result<(), String> { authorize(&webview)?; Ok(()) }\n#[tauri::command] #[cfg(mobile)] pub async fn secret_op<R: Runtime>(webview: Webview<R>) -> Result<(), String> { Ok(()) }",
        ),
        (
            "missing webview parameter",
            "#[tauri::command] pub async fn secret_op() -> Result<(), String> { authorize(&webview)?; Ok(()) }",
        ),
    ];

    #[test]
    fn server_permission_auth_contract_rejects_unguarded_or_bypassed_commands() {
        let auth_rs = synthetic_auth_rs();
        for (label, snippet) in BYPASS_CASES {
            let files = vec![
                auth_rs.clone(),
                ("native.rs".to_string(), (*snippet).to_string()),
            ];
            assert!(
                verify_server_command_auth(&files, &["allow-secret-op"]).is_err(),
                "verifier must reject: {label}"
            );
        }

        let valid = vec![
            auth_rs,
            (
                "native.rs".to_string(),
                "#[tauri::command] pub async fn secret_op<R: Runtime>(webview: Webview<R>) -> Result<(), String> { let page = auth::authorized_page(&webview)?; let _ = page; Ok(()) }"
                    .to_string(),
            ),
        ];
        assert_eq!(
            verify_server_command_auth(&valid, &["allow-secret-op"]),
            Ok(())
        );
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

    const FORBID_UNSAFE_LEAF_MODULES: &[&str] = &[
        "capability.rs",
        "macos.rs",
        "main.rs",
        "native/auth.rs",
        "native/updater.rs",
        "navigation.rs",
        "probe.rs",
        "recovery.rs",
    ];

    fn attr_overrides_unsafe_lint(attr_tokens: &[Token]) -> bool {
        let mut i = 0;
        while i < attr_tokens.len() {
            if matches!(
                attr_tokens.get(i),
                Some(Token::Ident(name)) if name == "allow" || name == "expect"
            ) && attr_tokens.get(i + 1) == Some(&Token::Punct('('))
                && let Some(close) = matching_delim(attr_tokens, i + 1, '(', ')')
            {
                let args = &attr_tokens[i + 2..close];
                if args.iter().any(|token| {
                    matches!(
                        token,
                        Token::Ident(lint)
                            if lint == "unsafe_code" || lint == "unsafe_op_in_unsafe_fn"
                    )
                }) {
                    return true;
                }
            }
            i += 1;
        }
        false
    }

    fn has_forbidden_unsafe_attr(tokens: &[Token]) -> bool {
        let mut i = 0;
        while i < tokens.len() {
            if tokens[i] == Token::Punct('#') {
                let bracket_idx = if tokens.get(i + 1) == Some(&Token::Punct('[')) {
                    Some(i + 1)
                } else if tokens.get(i + 1) == Some(&Token::Punct('!'))
                    && tokens.get(i + 2) == Some(&Token::Punct('['))
                {
                    Some(i + 2)
                } else {
                    None
                };
                if let Some(open) = bracket_idx
                    && let Some(close) = matching_delim(tokens, open, '[', ']')
                    && attr_overrides_unsafe_lint(&tokens[open + 1..close])
                {
                    return true;
                }
            }
            i += 1;
        }
        false
    }

    fn has_module_forbid_unsafe_code(tokens: &[Token]) -> bool {
        let mut i = 0;
        while tokens.get(i) == Some(&Token::Punct('#'))
            && tokens.get(i + 1) == Some(&Token::Punct('!'))
            && tokens.get(i + 2) == Some(&Token::Punct('['))
            && let Some(close) = matching_delim(tokens, i + 2, '[', ']')
        {
            if tokens[i + 3..close]
                == [
                    Token::Ident("forbid".into()),
                    Token::Punct('('),
                    Token::Ident("unsafe_code".into()),
                    Token::Punct(')'),
                ]
            {
                return true;
            }
            i = close + 1;
        }
        false
    }

    fn verify_unsafe_confinement(
        files: &[(String, String)],
        allowlist: &[&str],
    ) -> Result<(), Vec<String>> {
        let allowed = unique_set(allowlist, "UNSAFE_FFI_ALLOWLIST");
        let mut observed_unsafe = BTreeSet::new();
        let mut errors = Vec::new();

        for (file, source) in files {
            let (tokens, has_unstripped_cfg_test) = strip_cfg_test_modules(&tokenize_rust(source));
            if has_unstripped_cfg_test {
                errors.push(format!(
                    "{file}: test-only #[cfg(...)] is only supported on items"
                ));
            }
            if has_forbidden_unsafe_attr(&tokens) {
                errors.push(format!(
                    "{file}: forbidden unsafe lint override in production code"
                ));
            }
            if tokens.contains(&Token::Ident("unsafe".into())) {
                observed_unsafe.insert(file.clone());
                if !allowed.contains(file.as_str()) {
                    errors.push(format!(
                        "{file}: production unsafe is forbidden outside the FFI allowlist"
                    ));
                }
            }
        }

        for entry in &allowed {
            if !observed_unsafe.contains(entry.as_str()) {
                errors.push(format!(
                    "{entry}: stale FFI allowlist entry contains no production unsafe"
                ));
            }
        }

        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors)
        }
    }

    #[test]
    fn production_unsafe_is_confined_to_the_ffi_allowlist_and_leaf_modules_forbid_it() {
        let sources = crate_rs_sources();
        assert_eq!(
            verify_unsafe_confinement(&sources, UNSAFE_FFI_ALLOWLIST),
            Ok(())
        );
        let by_file: BTreeMap<&str, &str> = sources
            .iter()
            .map(|(file, src)| (file.as_str(), src.as_str()))
            .collect();
        for &leaf in FORBID_UNSAFE_LEAF_MODULES {
            let source = by_file.get(leaf).expect("leaf module present in src/");
            let (tokens, has_unstripped_cfg_test) = strip_cfg_test_modules(&tokenize_rust(source));
            assert!(!has_unstripped_cfg_test, "{leaf} has unstripped cfg(test)");
            assert!(
                has_module_forbid_unsafe_code(&tokens),
                "{leaf} must declare #![forbid(unsafe_code)]"
            );
        }
    }

    #[test]
    fn unsafe_confinement_contract_rejects_injected_unsafe_and_lint_overrides() {
        let valid = vec![
            (
                "ffi.rs".to_string(),
                "pub fn call() { unsafe { let _ = 1; } }".to_string(),
            ),
            (
                "pure.rs".to_string(),
                concat!(
                    "#![forbid(unsafe_code)]\n",
                    "pub fn safe() -> &'static str { \"unsafe\" }\n",
                    "#[cfg(test)] mod tests { fn t() { unsafe {} } }\n",
                )
                .to_string(),
            ),
        ];
        assert_eq!(verify_unsafe_confinement(&valid, &["ffi.rs"]), Ok(()));

        for (label, sneaky_source) in [
            ("plain unsafe", "pub fn sneak() { unsafe { let _ = 1; } }"),
            (
                "non-ASCII lifetime before unsafe",
                "pub fn sneak<'名前>(x: &'名前 str) { unsafe { let _ = x; } }",
            ),
            (
                "Other_ID_Start lifetime before unsafe",
                "pub fn prod<'℘>(v: &'℘ u8) -> &'℘ u8 { unsafe { &*std::ptr::from_ref(v) } }",
            ),
            (
                "cfg(test) struct field before production unsafe",
                "pub struct Options { #[cfg(test)] pub debug: bool } pub fn prod() { unsafe {} }",
            ),
            (
                "cfg(test) parameter before production unsafe",
                "pub fn prod(#[cfg(test)] debug: bool) { unsafe {} }",
            ),
            (
                "cfg(test) if statement before production unsafe",
                "pub fn prod() { #[cfg(test)] if true { let _ = 1; } unsafe {} }",
            ),
            (
                "cfg(test) macro_rules before production unsafe",
                "#[cfg(test)] macro_rules! m { () => {}; } pub fn prod() { unsafe {} }",
            ),
            (
                "cfg(any(target_os, test)) unsafe",
                "#[cfg(any(target_os = \"ios\", test))] pub fn sneak() { unsafe {} }",
            ),
        ] {
            let injected_unsafe = vec![
                (
                    "ffi.rs".to_string(),
                    "pub fn call() { unsafe { let _ = 1; } }".to_string(),
                ),
                ("lib.rs".to_string(), sneaky_source.to_string()),
            ];
            let err = verify_unsafe_confinement(&injected_unsafe, &["ffi.rs"]).unwrap_err();
            assert!(
                err.iter().any(|msg| msg.contains("lib.rs")),
                "expected rejection for {label}: {err:?}"
            );
        }

        for snippet in [
            "#[allow(unsafe_code)] pub fn call() { unsafe {} }",
            "#![allow(unsafe_code)] pub fn call() { unsafe {} }",
            "#[allow(unsafe_op_in_unsafe_fn)] pub fn call() { unsafe {} }",
            "#[expect(unsafe_code)] pub fn call() { unsafe {} }",
            "#[expect(unsafe_op_in_unsafe_fn)] pub fn call() { unsafe {} }",
            "#[allow(dead_code, unsafe_code)] pub fn call() { unsafe {} }",
            "#[cfg_attr(target_os = \"ios\", allow(unsafe_code))] pub fn call() { unsafe {} }",
        ] {
            let files = vec![("ffi.rs".to_string(), snippet.to_string())];
            let err = verify_unsafe_confinement(&files, &["ffi.rs"]).unwrap_err();
            assert!(
                err.iter().any(|msg| msg.contains("forbidden unsafe lint")),
                "must reject lint override {snippet:?}, got {err:?}"
            );
        }
    }

    #[test]
    fn server_permission_auth_contract_rejects_non_item_cfg_test_bypasses() {
        let auth_with_cfg_field = vec![
            synthetic_auth_rs(),
            (
                "native.rs".to_string(),
                concat!(
                    "#[tauri::command] #[cfg(desktop)] pub async fn secret_op<R: Runtime>(webview: Webview<R>) -> Result<(), String> { authorize(&webview)?; Ok(()) }\n",
                    "pub struct Options { #[cfg(test)] pub debug: bool }\n",
                    "#[tauri::command] #[cfg(mobile)] pub async fn secret_op<R: Runtime>(webview: Webview<R>) -> Result<(), String> { Ok(()) }\n",
                )
                .to_string(),
            ),
        ];
        assert!(verify_server_command_auth(&auth_with_cfg_field, &["allow-secret-op"]).is_err());

        let auth_with_cfg_if = vec![
            synthetic_auth_rs(),
            (
                "native.rs".to_string(),
                "#[tauri::command] pub async fn secret_op<R: Runtime>(webview: Webview<R>) -> Result<(), String> { #[cfg(test)] if true { let _ = 1; } update_state(); authorize(&webview)?; Ok(()) }"
                    .to_string(),
            ),
        ];
        assert!(verify_server_command_auth(&auth_with_cfg_if, &["allow-secret-op"]).is_err());

        let auth_with_cfg_authorize_stmt = vec![
            (
                "native/auth.rs".to_string(),
                r#"
                pub(crate) fn authorized_page<R: Runtime>(webview: &Webview<R>) -> Result<Url, String> {
                    let pinned = webview.state::<ServerPin>();
                    if caller_allowed(&page, pinned, &home, false) { Ok(page) } else { Err("no".into()) }
                }
                pub(crate) fn authorize<R: Runtime>(webview: &Webview<R>) -> Result<(), String> {
                    #[cfg(test)]
                    authorized_page(webview)?;
                    Ok(())
                }
                "#
                .to_string(),
            ),
            (
                "native.rs".to_string(),
                "#[tauri::command] pub async fn secret_op<R: Runtime>(webview: Webview<R>) -> Result<(), String> { authorize(&webview)?; Ok(()) }"
                    .to_string(),
            ),
        ];
        assert!(
            verify_server_command_auth(&auth_with_cfg_authorize_stmt, &["allow-secret-op"])
                .is_err()
        );
    }

    #[test]
    fn unsafe_confinement_contract_rejects_stale_entries_and_nested_forbid() {
        let cfg_test_unsafe_block = vec![(
            "ffi.rs".to_string(),
            "pub fn f(p: *const u8) { #[cfg(test)] unsafe { std::ptr::read_volatile(p); } }"
                .to_string(),
        )];
        assert!(verify_unsafe_confinement(&cfg_test_unsafe_block, &["ffi.rs"]).is_err());

        let inner_cfg_test_file = vec![(
            "ffi.rs".to_string(),
            "#![cfg(test)] pub fn call() { unsafe {} }".to_string(),
        )];
        assert!(verify_unsafe_confinement(&inner_cfg_test_file, &["ffi.rs"]).is_err());

        for (label, stale_source) in [
            (
                "cfg(test) mod only",
                "pub fn clean() { let _ = \"unsafe\"; } #[cfg(test)] mod tests { fn t() { unsafe {} } }",
            ),
            (
                "standalone cfg(test) fn",
                "pub fn clean() {} #[cfg(test)] fn helper() { unsafe {} }",
            ),
            (
                "cfg(test) const fn",
                "pub fn clean() {} #[cfg(test)] pub const fn helper() { unsafe {} }",
            ),
            (
                "cfg(test) pub mod",
                "pub fn clean() {} #[cfg(test)] pub mod tests { fn t() { unsafe {} } }",
            ),
            (
                "cfg(all(test, target_os)) fn",
                "pub fn clean() {} #[cfg(all(test, target_os = \"macos\"))] fn helper() { unsafe {} }",
            ),
            (
                "cfg(test,) trailing comma",
                "pub fn clean() {} #[cfg(test,)] fn helper() { unsafe {} }",
            ),
            (
                "cfg(any(test)) fn",
                "pub fn clean() {} #[cfg(any(test))] fn helper() { unsafe {} }",
            ),
            (
                "cfg(test) fn returning const generic brace",
                "pub fn clean() {} #[cfg(test)] fn helper() -> Buf<{ 1 + 1 }> { unsafe {} }",
            ),
        ] {
            let stale_entry = vec![("ffi.rs".to_string(), stale_source.to_string())];
            let err = verify_unsafe_confinement(&stale_entry, &["ffi.rs"]).unwrap_err();
            assert!(
                err.iter().any(|msg| msg.contains("stale")),
                "expected rejection for {label}: {err:?}"
            );
        }

        assert!(has_module_forbid_unsafe_code(&tokenize_rust(
            "#![forbid(unsafe_code)]\npub fn ok() {}"
        )));
        assert!(!has_module_forbid_unsafe_code(&tokenize_rust(
            "mod inner { #![forbid(unsafe_code)] }\npub fn ok() {}"
        )));
    }
}
