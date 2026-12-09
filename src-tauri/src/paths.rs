// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Data-directory layout (D-07).
//!
//! Everything the desktop owns lives under a single user-scoped root derived
//! from `dirs::data_dir()` (`$XDG_DATA_HOME`, or `~/.local/share` on Linux) —
//! never from the Tauri identifier, so the path is stable across identifier
//! changes and backup-friendly.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

/// Directory name under the platform data directory.
pub const APP_DIR_NAME: &str = "simmetric-chat";

/// Failure to resolve a user data directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PathError {
    DataDirUnavailable,
    ResourceDirUnavailable,
}

impl std::fmt::Display for PathError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PathError::DataDirUnavailable => write!(
                f,
                "Could not resolve a user data directory for Simmetric Chat. \
                 Set HOME (and optionally XDG_DATA_HOME) to a writable location."
            ),
            PathError::ResourceDirUnavailable => write!(
                f,
                "Could not resolve the bundled resource directory. The installer \
                 is incomplete: reinstall Simmetric Chat from its .deb or AppImage."
            ),
        }
    }
}

impl std::error::Error for PathError {}

/// `~/.local/share/simmetric-chat` (D-07), independent of the Tauri identifier.
///
/// `dirs::data_dir()` resolves `$XDG_DATA_HOME` or `$HOME/.local/share` on
/// Linux. The documented `$HOME/.local/share` fallback keeps the same location
/// when `dirs` cannot answer but HOME is present.
pub fn data_root() -> Result<PathBuf, PathError> {
    if let Some(base) = dirs::data_dir() {
        return Ok(base.join(APP_DIR_NAME));
    }
    if let Some(home) = dirs::home_dir() {
        return Ok(home.join(".local").join("share").join(APP_DIR_NAME));
    }
    Err(PathError::DataDirUnavailable)
}

/// Resolve a bundled resource root: Tauri's `resource_dir()` in a package,
/// falling back to the executable's directory for AppImage layouts where the
/// resolved directory does not exist. Pure inputs, so the fallback is testable
/// without a running Tauri app (A4).
pub fn resource_root_from(
    resource_dir: Option<&Path>,
    exe_dir: Option<&Path>,
) -> Result<PathBuf, PathError> {
    resource_dir
        .or(exe_dir)
        .map(Path::to_path_buf)
        .ok_or(PathError::ResourceDirUnavailable)
}

/// Resolve a resource path relative to the installed runtime tree.
pub fn resource_rel_from(
    resource_dir: Option<&Path>,
    exe_dir: Option<&Path>,
    relative: &str,
) -> Result<PathBuf, PathError> {
    Ok(resource_root_from(resource_dir, exe_dir)?.join(relative))
}

/// `<resource dir>` as produced by the bundler (the spaced `productName` makes
/// the spelling host-dependent, so never hard-code it here).
pub fn resource_root(app: &AppHandle) -> Result<PathBuf, PathError> {
    let resource_dir = app.path().resource_dir().ok();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    resource_root_from(resource_dir.as_deref(), exe_dir.as_deref())
}

/// `<resource dir>/<relative>` — the single resolution point every bundled
/// runtime path (pg, server, collector, frontend, models, tessdata) uses.
pub fn resource_rel(app: &AppHandle, relative: &str) -> Result<PathBuf, PathError> {
    Ok(resource_root(app)?.join(relative))
}

/// The writable trees the shell creates at boot.
#[derive(Debug, Clone)]
pub struct DataDirs {
    pub root: PathBuf,
    pub pgdata: PathBuf,
    pub storage: PathBuf,
    pub plugins: PathBuf,
    pub logs: PathBuf,
    /// Writable HuggingFace model cache seeded from the bundled `runtime/models`
    /// so the first RAG ingest works with egress blocked (Pitfall 11).
    pub models: PathBuf,
}

impl DataDirs {
    fn under(root: &Path) -> Self {
        Self {
            root: root.to_path_buf(),
            pgdata: root.join("pgdata"),
            storage: root.join("storage"),
            plugins: root.join("plugins"),
            logs: root.join("logs"),
            models: root.join("models"),
        }
    }
}

/// Create every data directory with mode `0700` on Unix.
pub fn ensure_data_dirs() -> io::Result<DataDirs> {
    let root =
        data_root().map_err(|err| io::Error::new(io::ErrorKind::NotFound, err.to_string()))?;
    ensure_data_dirs_at(&root)
}

/// Same as [`ensure_data_dirs`] for an explicit root (unit-testable, and used
/// when the caller already resolved the path).
pub fn ensure_data_dirs_at(root: &Path) -> io::Result<DataDirs> {
    let dirs = DataDirs::under(root);
    for dir in [
        &dirs.root,
        &dirs.pgdata,
        &dirs.storage,
        &dirs.plugins,
        &dirs.logs,
        &dirs.models,
    ] {
        fs::create_dir_all(dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            // Re-assert on existing directories too: a previous build or a
            // user-created directory must not stay world-readable.
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
        }
    }
    Ok(dirs)
}

/// `<root>/runtime.json` — ports and pids only, never a secret (mode 0600).
pub fn runtime_manifest_path(root: &Path) -> PathBuf {
    root.join("runtime.json")
}

/// `<root>/logs/<name>`.
pub fn log_path(root: &Path, name: &str) -> PathBuf {
    root.join("logs").join(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "simmetric-chat-paths-{name}-{}",
            std::process::id()
        ))
    }

    #[test]
    fn ensure_data_dirs_creates_the_five_subdirectories() {
        let root = temp_root("dirs");
        let _ = fs::remove_dir_all(&root);
        let dirs = ensure_data_dirs_at(&root).expect("create dirs");

        for dir in [
            &dirs.root,
            &dirs.pgdata,
            &dirs.storage,
            &dirs.plugins,
            &dirs.logs,
            &dirs.models,
        ] {
            assert!(dir.is_dir(), "missing {}", dir.display());
        }
        assert_eq!(dirs.pgdata, root.join("pgdata"));
        assert_eq!(dirs.models, root.join("models"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&dirs.pgdata).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o700, "pgdata mode must be 0700");
            let mode = fs::metadata(&dirs.logs).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o700, "logs mode must be 0700");
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resource_root_prefers_the_bundle_and_falls_back_to_the_executable() {
        let resource = Path::new("/usr/lib/Simmetric Chat");
        let exe = Path::new("/opt/Simmetric Chat/usr/bin");
        assert_eq!(
            resource_root_from(Some(resource), Some(exe)).unwrap(),
            PathBuf::from("/usr/lib/Simmetric Chat")
        );
        assert_eq!(
            resource_root_from(None, Some(exe)).unwrap(),
            PathBuf::from("/opt/Simmetric Chat/usr/bin")
        );
        assert_eq!(
            resource_root_from(None, None),
            Err(PathError::ResourceDirUnavailable)
        );
    }

    #[test]
    fn resource_rel_joins_pg_server_and_tessdata_under_the_discovered_root() {
        let resource = Path::new("/usr/lib/Simmetric Chat");
        assert_eq!(
            resource_rel_from(Some(resource), None, "pg").unwrap(),
            PathBuf::from("/usr/lib/Simmetric Chat/pg")
        );
        assert_eq!(
            resource_rel_from(Some(resource), None, "server/assets/ocr/tessdata").unwrap(),
            PathBuf::from("/usr/lib/Simmetric Chat/server/assets/ocr/tessdata")
        );
        // The AppImage fallback keeps the same join contract.
        let exe = Path::new("/tmp/.mount_Simmet/usr/bin");
        assert_eq!(
            resource_rel_from(None, Some(exe), "models").unwrap(),
            PathBuf::from("/tmp/.mount_Simmet/usr/bin/models")
        );
    }

    #[test]
    fn runtime_manifest_and_log_paths_live_under_root() {
        let root = Path::new("/tmp/simmetric-chat-example");
        assert_eq!(
            runtime_manifest_path(root),
            PathBuf::from("/tmp/simmetric-chat-example/runtime.json")
        );
        assert_eq!(
            log_path(root, "desktop.log"),
            PathBuf::from("/tmp/simmetric-chat-example/logs/desktop.log")
        );
    }
}
