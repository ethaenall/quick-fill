// Previous versions wrote a per-profile record and staging file under this
// user's Local AppData. Delete only those files, without reading their contents.
use crate::{Result, auth};
use std::{collections::BTreeSet, fs, io::ErrorKind, path::Path};

const ERROR: &str = "legacy-cleanup-failed";

fn metadata(path: &Path) -> Result<Option<fs::Metadata>> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(ERROR),
    };
    if meta.is_symlink() {
        return Err(ERROR);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            // FILE_ATTRIBUTE_REPARSE_POINT
            return Err(ERROR);
        }
    }
    Ok(Some(meta))
}

pub fn purge() -> Result<()> {
    let local = std::env::var_os("LOCALAPPDATA").ok_or(ERROR)?;
    purge_in(Path::new(&local))
}

fn purge_in(local: &Path) -> Result<()> {
    if !local.is_absolute() {
        return Err(ERROR);
    }
    let app = local.join("QuickFill");
    let dir = app.join("Connections");
    for path in [&app, &dir] {
        match metadata(path)? {
            Some(meta) if meta.is_dir() => (),
            None => return Ok(()),
            _ => return Err(ERROR),
        }
    }
    let mut profiles = BTreeSet::new();
    for entry in fs::read_dir(&dir).map_err(|_| ERROR)? {
        let path = entry.map_err(|_| ERROR)?.path();
        if let Some(id) = path.file_stem().and_then(|s| s.to_str())
            && auth::guid(id)
            && matches!(
                path.extension().and_then(|s| s.to_str()),
                Some("bin" | "tmp" | "lock")
            )
        {
            profiles.insert(id.to_owned());
        }
    }
    for id in profiles {
        let base = dir.join(id);
        let lock = base.with_extension("lock");
        // An older helper holds this lock even during an unfinished sign-in.
        // Leave the empty lock file in place so two helpers cannot lock different inodes.
        if metadata(&lock)?.is_some_and(|meta| !meta.is_file()) {
            return Err(ERROR);
        }
        let guard = fs::File::options()
            .write(true)
            .create(true)
            .truncate(false)
            .open(lock)
            .map_err(|_| ERROR)?;
        guard.try_lock().map_err(|_| "legacy-connection-busy")?;
        for ext in ["bin", "tmp"] {
            let file = base.with_extension(ext);
            match metadata(&file)? {
                Some(meta) if meta.is_file() => fs::remove_file(file).map_err(|_| ERROR)?,
                None => (),
                _ => return Err(ERROR),
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migration_respects_active_hosts_and_unrelated_files() {
        let root = std::env::temp_dir().join(format!("qf-migration-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        purge_in(&root).unwrap();
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        let dir = root.join("QuickFill/Connections");
        fs::create_dir_all(&dir).unwrap();
        let profile = dir.join("619343c3-427a-42ab-a3c7-1d92bf8e6e27");
        let record = profile.with_extension("bin");
        let staging = profile.with_extension("tmp");
        let other = dir.join("63790bf1-870b-42f9-b080-02f10b82d959.bin");
        for path in [&record, &staging, &other, &dir.join("unrelated.bin")] {
            fs::write(path, b"synthetic legacy fixture").unwrap();
        }
        let old_host = fs::File::create(profile.with_extension("lock")).unwrap();
        old_host.try_lock().unwrap();
        assert_eq!(purge_in(&root), Err("legacy-connection-busy"));
        assert!(record.exists());
        drop(old_host);
        purge_in(&root).unwrap();
        purge_in(&root).unwrap();
        assert!(!record.exists() && !staging.exists() && !other.exists());
        assert!(dir.join("unrelated.bin").is_file());
        fs::create_dir(&record).unwrap();
        assert_eq!(purge_in(&root), Err(ERROR));
        fs::remove_dir_all(&root).unwrap();
    }
}
