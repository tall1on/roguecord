use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};
use tauri::{Manager, Url, WebviewWindow};

fn trusted(label: &str, url: &Url) -> bool {
    if label != crate::MAIN_WINDOW_LABEL || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let origin = (url.scheme(), url.host_str(), url.port());
    if cfg!(all(debug_assertions, not(feature = "custom-protocol"))) {
        origin == ("http", Some("localhost"), Some(1420))
    } else if cfg!(windows) {
        origin == ("http", Some("tauri.localhost"), None)
    } else {
        origin == ("tauri", Some("localhost"), None)
    }
}

fn directory(window: &WebviewWindow) -> Result<PathBuf, String> {
    // Tauri rejects remote IPC callers; also check the top-level document.
    if !window.url().is_ok_and(|url| trusted(window.label(), &url)) {
        return Err("Identity vault access denied".into());
    }
    let home = window.path().home_dir().map_err(|e| e.to_string())?;
    let dir = home.join(".roguecord");
    prepare(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

#[tauri::command]
pub fn read_identity_vault(window: WebviewWindow) -> Result<Option<String>, String> {
    read(&directory(&window)?).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn write_identity_vault(
    window: WebviewWindow,
    contents: String,
    expected: Option<String>,
) -> Result<(), String> {
    write(&directory(&window)?, &contents, expected.as_deref()).map_err(|e| e.to_string())
}

/// Only for an import the user confirmed: sets an unreadable vault aside and stores `contents`.
#[tauri::command]
pub fn replace_identity_vault(window: WebviewWindow, contents: String) -> Result<(), String> {
    replace_unreadable(&directory(&window)?, &contents).map_err(|e| e.to_string())
}

fn metadata(path: &Path) -> io::Result<Option<fs::Metadata>> {
    let info = match path.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        result => result?,
    };
    #[cfg(windows)]
    let linked = std::os::windows::fs::MetadataExt::file_attributes(&info) & 0x400 != 0; // reparse point
    #[cfg(not(windows))]
    let linked = info.is_symlink();
    if linked {
        return Err(io::Error::other("Refusing linked identity vault path"));
    }
    Ok(Some(info))
}

fn prepare(dir: &Path) -> io::Result<()> {
    let builder = &mut fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(builder, 0o700);
    if let Err(e) = builder.create(dir) {
        if e.kind() != io::ErrorKind::AlreadyExists {
            return Err(e);
        }
    }
    if !metadata(dir)?.is_some_and(|info| info.is_dir()) {
        return Err(io::Error::other("Invalid identity vault directory"));
    }
    #[cfg(unix)]
    fs::set_permissions(dir, std::os::unix::fs::PermissionsExt::from_mode(0o700))?;
    Ok(())
}

fn read(dir: &Path) -> io::Result<Option<String>> {
    let path = dir.join("identity.json");
    let Some(info) = metadata(&path)? else {
        return Ok(None);
    };
    if !info.is_file() {
        return Err(io::Error::other("Invalid identity vault file"));
    }
    let bytes = fs::read(path)?;
    #[cfg(windows)]
    let bytes = dpapi(serde_json::from_slice(&bytes)?, false)?;
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| io::Error::other("Invalid identity vault encoding"))
}

fn lock(dir: &Path) -> io::Result<fs::File> {
    // Lock a stable sibling: the vault inode changes on each replacement.
    let path = dir.join("identity.lock");
    if metadata(&path)?.is_some_and(|info| !info.is_file()) {
        return Err(io::Error::other("Invalid identity vault lock"));
    }
    let mut options = fs::OpenOptions::new();
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let lock = options
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)?;
    lock.lock()?;
    Ok(lock)
}

fn write(dir: &Path, contents: &str, expected: Option<&str>) -> io::Result<()> {
    let _lock = lock(dir)?;
    if read(dir)?.as_deref() != expected {
        return Err(io::Error::other("Identity vault conflict"));
    }
    store(dir, contents)
}

fn replace_unreadable(dir: &Path, contents: &str) -> io::Result<()> {
    let _lock = lock(dir)?;
    let path = dir.join("identity.json");
    if read(dir).is_ok() || !metadata(&path)?.is_some_and(|info| info.is_file()) {
        return Err(io::Error::other("Identity vault conflict"));
    }
    // Keep the old file: Windows may be able to decrypt it again later.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let backup = dir.join(format!("identity.json.corrupt-{}", now.as_nanos()));
    fs::rename(&path, &backup)?;
    store(dir, contents).inspect_err(|_| {
        let _ = fs::rename(&backup, &path);
    })
}

fn store(dir: &Path, contents: &str) -> io::Result<()> {
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    #[cfg(windows)]
    serde_json::to_writer(&mut temp, &dpapi(contents.as_bytes().to_vec(), true)?)?;
    #[cfg(not(windows))]
    temp.write_all(contents.as_bytes())?;
    temp.flush()?;
    temp.as_file().sync_all()?;
    temp.persist(dir.join("identity.json"))?;
    #[cfg(unix)]
    fs::File::open(dir)?.sync_all()?;
    Ok(())
}

#[cfg(windows)]
fn dpapi(mut data: Vec<u8>, protect: bool) -> io::Result<Vec<u8>> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: data
            .len()
            .try_into()
            .map_err(|_| io::Error::other("Identity vault too large"))?,
        pbData: data.as_mut_ptr(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // DPAPI borrows the input for the call and returns a LocalAlloc buffer.
    unsafe {
        let success = if protect {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if success == 0 {
            return Err(io::Error::last_os_error());
        }
        let bytes = if output.cbData == 0 {
            Vec::new()
        } else {
            std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec()
        };
        LocalFree(output.pbData.cast());
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_main_app_origin() {
        let app = if cfg!(all(debug_assertions, not(feature = "custom-protocol"))) {
            "http://localhost:1420/"
        } else if cfg!(windows) {
            "http://tauri.localhost/"
        } else {
            "tauri://localhost/"
        };
        let url = Url::parse(app).unwrap();
        assert!(trusted("main", &url));
        assert!(!trusted("other", &url));
        for remote in [
            "https://guild.example/",
            "http://tauri.localhost.example/",
            "http://localhost:1421/",
        ] {
            assert!(!trusted("main", &Url::parse(remote).unwrap()));
        }
    }

    #[test]
    fn exact_compare_and_swap() -> io::Result<()> {
        let home = tempfile::tempdir()?;
        let dir = &home.path().join(".roguecord");
        prepare(dir)?;
        assert_eq!(read(dir)?, None);
        assert!(write(dir, "bad", Some("")).is_err());
        let original = "{\"key\":\"secret\"}\r\n";
        write(dir, original, None)?;
        assert!(write(dir, "bad", None).is_err());
        assert!(write(dir, "bad", Some(original.trim())).is_err());
        assert_eq!(read(dir)?.as_deref(), Some(original));
        #[cfg(windows)]
        assert!(!fs::read_to_string(dir.join("identity.json"))?.contains("secret"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(dir.metadata()?.permissions().mode() & 0o777, 0o700);
            assert_eq!(
                dir.join("identity.json").metadata()?.permissions().mode() & 0o777,
                0o600
            );
        }
        write(dir, "", Some(original))?;
        assert_eq!(read(dir)?.as_deref(), Some(""));
        Ok(())
    }

    #[test]
    fn competing_writers_have_one_winner() -> io::Result<()> {
        let temp = tempfile::tempdir()?;
        let dir = temp.path();
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            let attempt = |value| {
                barrier.wait();
                write(dir, value, None)
            };
            let a = scope.spawn(move || attempt("a"));
            let b = attempt("b");
            let a = a.join().unwrap();
            assert_ne!(a.is_ok(), b.is_ok());
            assert_eq!(
                read(dir).unwrap().unwrap(),
                if a.is_ok() { "a" } else { "b" }
            );
        });
        Ok(())
    }

    #[test]
    fn unreadable_is_not_missing() -> io::Result<()> {
        let temp = tempfile::tempdir()?;
        let file = temp.path().join("identity.json");
        fs::write(&file, [0xff])?;
        assert!(read(temp.path()).is_err());
        assert!(write(temp.path(), "new", None).is_err());
        assert_eq!(fs::read(file)?, [0xff]);
        Ok(())
    }

    #[test]
    fn replaces_only_unreadable_vaults() -> io::Result<()> {
        let temp = tempfile::tempdir()?;
        let dir = temp.path();
        assert!(replace_unreadable(dir, "new").is_err());
        fs::write(dir.join("identity.json"), [0xff])?;
        replace_unreadable(dir, "new")?;
        assert_eq!(read(dir)?.as_deref(), Some("new"));
        assert!(replace_unreadable(dir, "other").is_err());
        let backups: Vec<_> = fs::read_dir(dir)?
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_string_lossy().contains(".corrupt-"))
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(fs::read(backups[0].path())?, [0xff]);
        Ok(())
    }
}
