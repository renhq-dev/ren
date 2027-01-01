#![forbid(unsafe_code)]

use std::fs;
use std::io::Write;
use std::path::Path;

use tauri::{Manager, Runtime, Url};
use tempfile::NamedTempFile;

use crate::probe::SetupError;

pub fn remote(raw: &str) -> Result<Url, String> {
    let invalid = "Choose a secure ren server address.";
    let url = Url::parse(raw).map_err(|_| invalid)?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || crate::capability::origin_pattern(&url).is_none()
    {
        return Err(invalid.into());
    }
    Ok(url)
}

pub fn preference<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|dir| dir.join("primary-host"))
        .map_err(|error| error.to_string())
}

pub fn read(file: &Path) -> Result<Option<Url>, String> {
    match fs::read_to_string(file) {
        Ok(raw) => remote(raw.trim()).map(Some),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.to_string()),
    }
}

pub fn save(file: &Path, url: Option<&Url>) -> Result<(), String> {
    let Some(server) = url else {
        return match fs::remove_file(file) {
            Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(err.to_string()),
            _ => Ok(()),
        };
    };
    let parent = file.parent().ok_or("Missing directory")?;
    fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    let mut temp = NamedTempFile::new_in(parent).map_err(|err| err.to_string())?;
    temp.write_all(server.as_str().as_bytes())
        .map_err(|err| err.to_string())?;
    temp.as_file().sync_all().map_err(|err| err.to_string())?;
    temp.persist(file).map_err(|err| err.to_string())?;
    Ok(())
}

pub fn failure(message: String) -> SetupError {
    SetupError::new("primary_host_failed", message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembers_only_the_selected_origin_until_returning_to_this_mac() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("config/primary-host");
        save(&file, None).unwrap();
        assert_eq!(read(&file), Ok(None));
        let host = remote("https://mac.test:5173").unwrap();
        save(&file, Some(&host)).unwrap();
        assert_eq!(read(&file), Ok(Some(host)));
        let sibling = file.with_extension("tmp");
        fs::write(&sibling, "unrelated").unwrap();
        let next = remote("https://other.test").unwrap();
        save(&file, Some(&next)).unwrap();
        assert_eq!(read(&file), Ok(Some(next)));
        assert_eq!(fs::read_to_string(sibling).unwrap(), "unrelated");
        save(&file, None).unwrap();
        assert_eq!(read(&file), Ok(None));
    }

    #[test]
    fn failed_replacement_cleans_up_the_temporary_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("primary-host");
        fs::create_dir(&file).unwrap();
        let host = remote("https://mac.test").unwrap();
        assert!(save(&file, Some(&host)).is_err());
        assert!(file.is_dir());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn rejects_non_edge_addresses_and_extra_url_components() {
        for address in [
            "http://localhost:5173",
            "wss://host.test/ws",
            "https://user@host.test",
            "https://host.test/path",
            "https://host.test?token=private",
            "https://host.test/#fragment",
        ] {
            assert!(remote(address).is_err(), "{address}");
        }
    }
}
