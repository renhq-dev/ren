#![forbid(unsafe_code)]

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use base64::{Engine, engine::general_purpose::STANDARD};
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

use crate::probe::{self, SetupError};

pub const ENABLED: bool = cfg!(all(
    target_arch = "aarch64",
    any(debug_assertions, feature = "managed-host")
));
const RELEASES: &str = "https://github.com/renhq-dev/ren/releases/download";
const SHIM: &[u8] = b"#!/bin/sh\nexec \"$HOME/Library/Application Support/dev.renhq.ren/runtimes/current/ren\" \"$@\"\n";

pub fn failure(error: impl std::fmt::Display) -> SetupError {
    SetupError::new("host_install_failed", error.to_string())
}

fn read(file: &Path) -> Result<Value, SetupError> {
    serde_json::from_slice(&fs::read(file).map_err(failure)?).map_err(failure)
}

fn write(file: &Path, contents: &[u8], replace: bool, mode: u32) -> Result<(), SetupError> {
    let parent = file.parent().ok_or_else(|| failure("Missing directory"))?;
    fs::create_dir_all(parent).map_err(failure)?;
    let mut temp = NamedTempFile::new_in(parent).map_err(failure)?;
    temp.write_all(contents).map_err(failure)?;
    temp.as_file()
        .set_permissions(fs::Permissions::from_mode(mode))
        .map_err(failure)?;
    temp.as_file().sync_all().map_err(failure)?;
    if replace {
        temp.persist(file)
    } else {
        temp.persist_noclobber(file)
    }
    .map_err(failure)?;
    Ok(())
}

fn decode(text: &str) -> Result<String, SetupError> {
    String::from_utf8(STANDARD.decode(text.trim()).map_err(failure)?).map_err(failure)
}

fn verify(bytes: &[u8], signature: &str, key: &str) -> Result<(), SetupError> {
    let key = PublicKey::decode(&decode(key)?).map_err(failure)?;
    let sig = Signature::decode(&decode(signature)?).map_err(failure)?;
    key.verify(bytes, &sig, false).map_err(failure)
}

fn version(raw: &str) -> Result<Version, SetupError> {
    let parsed = Version::parse(raw).map_err(failure)?;
    if !parsed.pre.is_empty() || !parsed.build.is_empty() {
        return Err(failure("Expected a stable release"));
    }
    Ok(parsed)
}

async fn get(client: &reqwest::Client, url: &str) -> Result<Vec<u8>, SetupError> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(failure)?
        .error_for_status()
        .map_err(failure)?;
    Ok(response.bytes().await.map_err(failure)?.to_vec())
}

async fn latest(client: &reqwest::Client) -> Result<Version, SetupError> {
    let bytes = get(
        client,
        "https://api.github.com/repos/renhq-dev/ren/releases",
    )
    .await?;
    let releases: Vec<Value> = serde_json::from_slice(&bytes).map_err(failure)?;
    releases
        .iter()
        .filter(|release| {
            release["draft"] == false
                && release["prerelease"] == false
                && release["assets"]
                    .as_array()
                    .is_some_and(|assets| assets.iter().any(|a| a["name"] == "host-latest.json"))
        })
        .filter_map(|r| version(r["tag_name"].as_str()?.strip_prefix('v')?).ok())
        .max()
        .ok_or_else(|| failure("No signed host release available"))
}

fn checked_hash(bytes: &[u8], expected: &str) -> Result<(), SetupError> {
    if hex::encode(Sha256::digest(bytes)) != expected {
        return Err(failure("Host SHA256 mismatch"));
    }
    Ok(())
}

pub struct Host {
    pub state: PathBuf,
    pub dir: PathBuf,
    shim: PathBuf,
}

impl Host {
    pub fn standard() -> Result<Self, SetupError> {
        let home = PathBuf::from(
            std::env::var_os("HOME").ok_or_else(|| failure("Missing home directory"))?,
        );
        let state = std::env::var_os("REN_STATE_DIR")
            .filter(|s| !s.is_empty())
            .map_or_else(
                || {
                    std::env::var_os("XDG_STATE_HOME")
                        .filter(|s| !s.is_empty())
                        .map_or_else(|| home.join(".local/state"), PathBuf::from)
                        .join("ren")
                },
                PathBuf::from,
            );
        let dir = home.join("Library/Application Support/dev.renhq.ren/runtimes");
        if !state.is_absolute() || dir.starts_with(&state) || state.starts_with(&dir) {
            return Err(failure("Invalid state directory"));
        }
        Ok(Self {
            state,
            dir,
            shim: home.join(".local/bin/ren"),
        })
    }

    pub fn owner(&self) -> Result<Value, SetupError> {
        let file = self.state.join("owner.json");
        if !file.try_exists().map_err(failure)? {
            return Ok(Value::Null);
        }
        let record = read(&file)?;
        if record["kind"] == "managed"
            && record["root"] != json!(self.dir.canonicalize().map_err(failure)?)
        {
            return Err(failure("Another managed installation owns this state"));
        }
        if !matches!(
            record["kind"].as_str(),
            Some("managed" | "checkout" | "npm")
        ) {
            return Err(failure("Unrecognized installation owner"));
        }
        Ok(record)
    }

    pub fn has_tools(&self) -> bool {
        fs::read(&self.shim).is_ok_and(|contents| contents == SHIM)
    }

    pub fn install_tools(&self) -> Result<(), SetupError> {
        if self.owner()?["kind"] != "managed" || !self.dir.join("current/ren").is_file() {
            return Err(failure("Managed host unavailable"));
        }
        if self.has_tools() {
            return Ok(());
        }
        if self.shim.symlink_metadata().is_ok() {
            return Err(SetupError::new("host_cli_conflict", "~/.local/bin/ren"));
        }
        write(&self.shim, SHIM, false, 0o755)
    }

    pub async fn stage(
        &self,
        target: Option<&str>,
        progress: &impl Fn(&str),
    ) -> Result<String, SetupError> {
        progress("checking");
        probe::install_crypto();
        let client = probe::with_network_timeouts(reqwest::Client::builder())
            .https_only(true)
            .timeout(Duration::from_secs(300))
            .user_agent("ren-mac")
            .build()
            .map_err(failure)?;
        let release = latest(&client).await?;
        if let Some(installed) = target
            && version(installed)? > release
        {
            return Err(failure("The managed release is older than your npm host."));
        }
        let ver = release.to_string();
        let base = format!("{RELEASES}/v{ver}");
        let manifest = format!("{base}/host-latest.json");
        let bytes = get(&client, &manifest).await?;
        let signature = get(&client, &format!("{manifest}.sig")).await?;
        let config: Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).map_err(failure)?;
        let key = config["plugins"]["updater"]["pubkey"]
            .as_str()
            .ok_or_else(|| failure("No signing key"))?;
        verify(
            &bytes,
            std::str::from_utf8(&signature).map_err(failure)?,
            key,
        )?;
        let signed: Value = serde_json::from_slice(&bytes).map_err(failure)?;
        let artifact = &signed["platforms"]["darwin-arm64"];
        let url = format!("{base}/ren-host-{ver}-darwin-arm64.tar.gz");
        if signed["version"] != ver || artifact["url"] != url {
            return Err(failure("Host release mismatch"));
        }
        let hash = artifact["sha256"]
            .as_str()
            .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or_else(|| failure("Missing host digest"))?;
        let dest = self.dir.join(&ver);
        if dest.exists() {
            if fs::read_to_string(dest.join(".sha256")).map_err(failure)? != hash {
                return Err(failure("A different runtime already exists"));
            }
            validate(&dest, &ver)?;
            return Ok(ver);
        }
        progress("downloading");
        let archive = get(&client, &url).await?;
        progress("verifying");
        checked_hash(&archive, hash)?;
        fs::create_dir_all(&self.dir).map_err(failure)?;
        let temp = tempfile::tempdir_in(&self.dir).map_err(failure)?;
        tar::Archive::new(flate2::read::GzDecoder::new(archive.as_slice()))
            .unpack(temp.path())
            .map_err(failure)?;
        validate(temp.path(), &ver)?;
        fs::write(temp.path().join(".sha256"), hash).map_err(failure)?;
        fs::rename(temp.path(), dest).map_err(failure)?;
        Ok(ver)
    }

    pub fn claim(&self, ver: &str, previous: &Value) -> Result<(), SetupError> {
        if self.owner()? != *previous || !(previous.is_null() || previous["kind"] == "npm") {
            return Err(failure("Installation owner changed"));
        }
        let temp = tempfile::tempdir_in(&self.dir).map_err(failure)?;
        let link = temp.path().join("current");
        symlink(ver, &link).map_err(failure)?;
        fs::rename(link, self.dir.join("current")).map_err(failure)?;
        let owner = json!({"kind":"managed","version":ver,"root":self.dir.canonicalize().map_err(failure)?});
        write(
            &self.state.join("owner.json"),
            owner.to_string().as_bytes(),
            !previous.is_null(),
            0o600,
        )
    }

    fn restore(&self, owner: &Value) -> Result<(), SetupError> {
        write(
            &self.state.join("owner.json"),
            owner.to_string().as_bytes(),
            true,
            0o600,
        )
    }

    pub fn reader_versions(&self) -> Result<BTreeMap<String, u64>, SetupError> {
        #[derive(serde::Deserialize)]
        struct Reader {
            module: String,
            min_reader_version: u64,
        }
        let db = self.state.join("daemon/ren.db");
        if !db.try_exists().map_err(failure)? {
            return Ok(BTreeMap::new());
        }
        let result = Command::new("/usr/bin/sqlite3")
            .args([
                "-init",
                "/dev/null",
                "-readonly",
                "-cmd",
                ".timeout 5000",
                "-json",
            ])
            .arg(db)
            .arg("SELECT module, min_reader_version FROM schema_versions")
            .output()
            .map_err(failure)?;
        if !result.status.success() {
            return Err(failure(
                "Cannot verify SQLite compatibility. Keep the current host version.",
            ));
        }
        let rows: Vec<Reader> = serde_json::from_slice(&result.stdout).map_err(failure)?;
        Ok(rows
            .into_iter()
            .map(|r| (r.module, r.min_reader_version))
            .collect())
    }

    pub fn rollback(
        &self,
        owner: &Value,
        previous: &BTreeMap<String, u64>,
    ) -> Result<(), SetupError> {
        let current = self.reader_versions()?;
        if previous
            .iter()
            .any(|(module, version)| current.get(module).is_none_or(|now| now > version))
        {
            return Err(failure(
                "SQLite requires the new host. Repair the managed runtime or restore a compatible backup before restarting.",
            ));
        }
        self.restore(owner)
    }

    pub fn stop_daemon(&self, root: &Path) -> Result<(), SetupError> {
        let status: Value =
            serde_json::from_slice(&self.daemon(root, &["status", "--json"])?).map_err(failure)?;
        match status["localDaemon"].as_str() {
            Some("stopped") => Ok(()),
            Some("running") => self.daemon(root, &["stop", "--keep-terminals"]).map(|_| ()),
            _ => Err(failure("Cannot safely stop the current daemon")),
        }
    }

    fn daemon(&self, root: &Path, args: &[&str]) -> Result<Vec<u8>, SetupError> {
        let result = Command::new(root.join("libexec/node"))
            .arg(root.join("bin/ren.mjs"))
            .arg("daemon")
            .args(args)
            .arg("--home")
            .arg(self.state.join("daemon"))
            .env("REN_STATE_DIR", &self.state)
            .env_remove("REN_DAEMON_HOST")
            .output()
            .map_err(failure)?;
        if !result.status.success() {
            return Err(failure(String::from_utf8_lossy(&result.stderr)));
        }
        Ok(result.stdout)
    }

    pub fn check_daemon(&self, root: &Path) -> Result<(), SetupError> {
        let internal = root.join("node_modules/@renhq/daemon/node_modules/@ren");
        let build = fs::read_to_string(internal.join("server/dist/.ren-build")).map_err(failure)?;
        let status: Value =
            serde_json::from_slice(&self.daemon(root, &["status", "--json"])?).map_err(failure)?;
        if status["localDaemon"] != "running"
            || status["daemonVersion"] != read(&internal.join("cli/package.json"))?["version"]
            || status["renBuild"]
                != build
                    .lines()
                    .next()
                    .ok_or_else(|| failure("Missing daemon stamp"))?
        {
            return Err(failure("Daemon version or build mismatch"));
        }
        Ok(())
    }
}

fn validate(root: &Path, ver: &str) -> Result<(), SetupError> {
    let package = read(&root.join("package.json"))?;
    if package["hostPlatform"] != "darwin-arm64"
        || package["version"] != ver
        || read(&root.join("dist/manifest.json"))?["appVersion"] != ver
        || ![
            "libexec/node",
            "bin/ren.mjs",
            "ren",
            "node_modules/@renhq/daemon/bin/ren-daemon.mjs",
        ]
        .iter()
        .all(|name| root.join(name).is_file())
    {
        return Err(failure("Incomplete macOS host runtime"));
    }
    Ok(())
}

pub fn launch() -> Result<(), SetupError> {
    let host = Host::standard()?;
    if host.owner()?["kind"] != "managed" {
        return Ok(());
    }
    let root = host.dir.join("current").canonicalize().map_err(failure)?;
    if root.parent() != Some(host.dir.canonicalize().map_err(failure)?.as_path()) {
        return Err(failure("Invalid runtime pointer"));
    }
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(host.state.join("ren-app.log"))
        .map_err(failure)?;
    let mut cmd = Command::new(root.join("libexec/node"));
    cmd.arg(root.join("bin/ren.mjs"))
        .arg("up")
        .env("REN_SERVER_MODE", "service")
        .env("REN_STATE_DIR", &host.state)
        .stdout(log.try_clone().map_err(failure)?)
        .stderr(log);
    let legacy = host.state.join("npm-service.plist");
    if legacy.is_file() {
        let plist = plist::Value::from_file(legacy).map_err(failure)?;
        if let Some(vars) = plist
            .as_dictionary()
            .and_then(|p| p.get("EnvironmentVariables"))
            .and_then(plist::Value::as_dictionary)
        {
            for name in ["PORT", "HOST", "REN_ALLOWED_HOSTS", "REN_NO_UPDATE_CHECK"] {
                if let Some(value) = vars.get(name).and_then(plist::Value::as_string) {
                    cmd.env(name, value);
                }
            }
        }
    }
    Err(failure(cmd.exec()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(home: &Path) -> Host {
        let host = Host {
            state: home.join("state"),
            dir: home.join("Library/Application Support/dev.renhq.ren/runtimes"),
            shim: home.join(".local/bin/ren"),
        };
        fs::create_dir_all(&host.dir).unwrap();
        host
    }

    #[test]
    fn accepts_tauri_signatures_and_rejects_changed_metadata_and_archives() {
        let key = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDgwNTk0NTI1NDgwMkQ4NUEKUldSYTJBSklKVVZaZ01Lak05aVRzN2grYS9CTnpmWVNSMzNlZXVIMFg3aG9vR2hxYk1pWC81dEYK";
        let sig = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSYTJBSklKVVZaZ0RNeDNRSS9DUVYyQkV6dGZZSEl0ZWUvak1uTFF0eVpkdWRpdjg5L3pacUxsM1g2eC9GbjhObC9yZ3B6VFhyZnVwMTBtM3IvbmJGejBEMU5za1FOZFFrPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4NzgzNzg5CWZpbGU6c2FtcGxlCnIveDF6eitISHFFQlZoOVNmWU5DVWtxRjJTSkpZK2NPV3ozWFFGbkxKS20vRithRjVxUmRNaXdzRFNqZlpBNDhLYXloQmJhRktWdjlzQXFoRnJPZ0FRPT0K";
        assert!(verify(b"test\n", sig, key).is_ok());
        assert!(verify(b"test", sig, key).is_err());
        assert!(verify(b"test\n", "", key).is_err());
        let hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(checked_hash(b"abc", hash).is_ok());
        assert!(checked_hash(b"abcd", hash).is_err());
        assert!(version("0.1.0/../current").is_err());
    }

    #[test]
    fn the_shim_follows_current_and_preserves_arguments_without_exporting_node() {
        let home = tempfile::tempdir().unwrap();
        let host = fixture(home.path());
        for ver in ["1.0.0", "2.0.0"] {
            write(
                &host.dir.join(ver).join("ren"),
                b"#!/bin/sh\nprintf '%s|%s|%s' \"$1\" \"$2\" \"$PATH\"\n",
                false,
                0o755,
            )
            .unwrap();
        }
        host.claim("1.0.0", &Value::Null).unwrap();
        assert_eq!(host.owner().unwrap()["kind"], "managed");
        host.install_tools().unwrap();
        host.install_tools().unwrap();
        fs::remove_file(host.dir.join("current")).unwrap();
        symlink("2.0.0", host.dir.join("current")).unwrap();
        fs::remove_dir_all(host.dir.join("1.0.0")).unwrap();
        let output = Command::new(&host.shim)
            .env_clear()
            .env("HOME", home.path())
            .env("PATH", "/bin:/usr/bin")
            .args(["run", "one argument"])
            .output()
            .unwrap();
        assert_eq!(output.stdout, b"run|one argument|/bin:/usr/bin");
        fs::write(&host.shim, "existing").unwrap();
        assert_eq!(host.install_tools().unwrap_err().code, "host_cli_conflict");
        assert_eq!(fs::read_to_string(&host.shim).unwrap(), "existing");
    }

    #[test]
    fn preserves_existing_owners_and_restores_the_previous_npm_record() {
        let home = tempfile::tempdir().unwrap();
        let host = fixture(home.path());
        let checkout = json!({"kind":"checkout","root":home.path()});
        host.restore(&checkout).unwrap();
        assert!(host.claim("1.0.0", &checkout).is_err());
        assert!(host.install_tools().is_err());
        let npm = json!({"kind":"npm","root":home.path(),"version":"1.0.0"});
        host.restore(&npm).unwrap();
        assert!(host.claim("1.0.0", &Value::Null).is_err());
        assert_eq!(host.owner().unwrap(), npm);
        host.claim("1.0.0", &npm).unwrap();
        assert_eq!(host.owner().unwrap()["kind"], "managed");
        host.rollback(&npm, &BTreeMap::new()).unwrap();
        assert_eq!(host.owner().unwrap(), npm);
    }
    #[test]
    fn refuses_to_restore_npm_after_a_breaking_migration() {
        let home = tempfile::tempdir().unwrap();
        let host = fixture(home.path());
        let npm = json!({"kind":"npm","root":home.path()});
        host.restore(&npm).unwrap();
        fs::create_dir_all(host.state.join("daemon")).unwrap();
        let sql = |query: &str| {
            assert!(
                Command::new("/usr/bin/sqlite3")
                    .args(["-init", "/dev/null"])
                    .arg(host.state.join("daemon/ren.db"))
                    .arg(query)
                    .status()
                    .unwrap()
                    .success()
            );
        };
        sql(
            "CREATE TABLE schema_versions(module TEXT, min_reader_version INTEGER); INSERT INTO schema_versions VALUES ('agents',1);",
        );
        let previous = host.reader_versions().unwrap();
        host.claim("1.0.0", &npm).unwrap();
        sql("UPDATE schema_versions SET min_reader_version=2;");
        assert!(host.rollback(&npm, &previous).is_err());
        assert_eq!(host.owner().unwrap()["kind"], "managed");
    }
}
