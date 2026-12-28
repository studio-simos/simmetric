// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Data-directory layout (D-05, D-07).
//!
//! Everything the desktop owns lives under a single user-scoped root derived
//! from `dirs::data_dir()` — `%APPDATA%\simmetric-chat` on Windows,
//! `$XDG_DATA_HOME` or `~/.local/share/simmetric-chat` on Linux — never from
//! the Tauri identifier, so the path is stable across identifier changes and
//! backup-friendly.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::platform::TargetOs;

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
                "Could not resolve a writable user data directory for Simmetric Chat. \
                 Ensure the current user has a writable profile directory and try again."
            ),
            PathError::ResourceDirUnavailable => write!(
                f,
                "Could not resolve the bundled resource directory. The installation \
                 is incomplete: reinstall Simmetric Chat."
            ),
        }
    }
}

impl std::error::Error for PathError {}

/// Resolve the data root from injected platform inputs (D-05).
///
/// `data_dir` is `dirs::data_dir()` (Windows `%APPDATA%`, Linux
/// `$XDG_DATA_HOME` or `~/.local/share`). When it is absent, Linux falls back
/// to `$HOME/.local/share/simmetric-chat` and Windows to
/// `%APPDATA%\simmetric-chat`; with no usable input the directory cannot be
/// resolved. Every input is explicit so both OS branches are testable on any
/// runner.
pub fn data_root_for(
    os: TargetOs,
    data_dir: Option<&Path>,
    home: Option<&Path>,
    appdata: Option<&Path>,
) -> Result<PathBuf, PathError> {
    if let Some(base) = data_dir {
        return Ok(base.join(APP_DIR_NAME));
    }
    match os {
        TargetOs::Linux => home
            .map(|dir| dir.join(".local").join("share").join(APP_DIR_NAME))
            .ok_or(PathError::DataDirUnavailable),
        TargetOs::Windows => appdata
            .map(|dir| dir.join(APP_DIR_NAME))
            .ok_or(PathError::DataDirUnavailable),
        TargetOs::MacOs => home
            .map(|dir| {
                dir.join("Library")
                    .join("Application Support")
                    .join(APP_DIR_NAME)
            })
            .ok_or(PathError::DataDirUnavailable),
    }
}

/// The per-user data root, independent of the Tauri identifier.
///
/// `dirs::data_dir()` resolves `%APPDATA%\simmetric-chat` on Windows and
/// `$XDG_DATA_HOME` or `$HOME/.local/share/simmetric-chat` on Linux. The
/// documented fallbacks keep the same locations when `dirs` cannot answer but
/// the platform profile variables are present.
pub fn data_root() -> Result<PathBuf, PathError> {
    let data_dir = dirs::data_dir();
    let home = dirs::home_dir();
    let appdata = std::env::var_os("APPDATA").map(PathBuf::from);
    data_root_for(
        TargetOs::current(),
        data_dir.as_deref(),
        home.as_deref(),
        appdata.as_deref(),
    )
}

/// Strip a Windows verbatim (`\\?\`) prefix from a path string. The MSVC CRT
/// and PostgreSQL's own path handling reject verbatim paths (`initdb -L
/// \\?\...` fails on the installed bundle), and Tauri's resource dir /
/// `current_exe()` produce them on Windows. UNC verbatim
/// (`\\?\UNC\server\share`) becomes `\\server\share`.
pub fn strip_verbatim_prefix(path: &str) -> Option<String> {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        Some(format!(r"\\{rest}"))
    } else {
        path.strip_prefix(r"\\?\").map(str::to_owned)
    }
}

/// Simplify a path for child processes: Windows only, strips the `\\?\`
/// prefix; a no-op on Unix and on paths without the prefix.
pub fn simplify_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(text) = path.to_str() {
            if let Some(simplified) = strip_verbatim_prefix(text) {
                return PathBuf::from(simplified);
            }
        }
    }
    path
}

/// Resolve a bundled resource root: Tauri's `resource_dir()` in a package,
/// falling back to the executable's directory for AppImage layouts. The
/// resolved path is passed through [`simplify_path`] so Windows verbatim
/// prefixes never reach bundled tools (A4).
pub fn resource_root_from(
    resource_dir: Option<&Path>,
    exe_dir: Option<&Path>,
) -> Result<PathBuf, PathError> {
    resource_dir
        .or(exe_dir)
        .map(|path| simplify_path(path.to_path_buf()))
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
        // Windows relies on the per-user profile ACL for the data tree (D-05):
        // no POSIX mode call exists on that platform.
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
    fn strip_verbatim_prefix_handles_drive_and_unc_paths() {
        assert_eq!(
            strip_verbatim_prefix(r"\\?\C:\Users\runneradmin\AppData\Local\Simmetric Chat\pg"),
            Some(r"C:\Users\runneradmin\AppData\Local\Simmetric Chat\pg".to_string())
        );
        assert_eq!(
            strip_verbatim_prefix(r"\\?\UNC\server\share\pg"),
            Some(r"\\server\share\pg".to_string())
        );
        assert_eq!(strip_verbatim_prefix(r"C:\Users\runneradmin\pg"), None);
        assert_eq!(strip_verbatim_prefix("/opt/Simmetric Chat/pg"), None);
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
        let resource = Path::new("bundle").join("Simmetric Chat");
        let exe = Path::new("opt")
            .join("Simmetric Chat")
            .join("usr")
            .join("bin");
        let from_bundle = resource_root_from(Some(&resource), Some(&exe)).unwrap();
        assert_eq!(from_bundle, resource);
        assert!(from_bundle.ends_with(Path::new("Simmetric Chat")));
        let from_exe = resource_root_from(None, Some(&exe)).unwrap();
        assert_eq!(from_exe, exe);
        assert!(from_exe.ends_with(Path::new("usr").join("bin")));
        assert_eq!(
            resource_root_from(None, None),
            Err(PathError::ResourceDirUnavailable)
        );
    }

    #[test]
    fn resource_rel_joins_pg_server_and_tessdata_under_the_discovered_root() {
        let resource = Path::new("bundle").join("Simmetric Chat");
        let pg = resource_rel_from(Some(&resource), None, "pg").unwrap();
        assert_eq!(pg, resource.join("pg"));
        assert!(pg.ends_with("Simmetric Chat/pg"));
        let tessdata =
            resource_rel_from(Some(&resource), None, "server/assets/ocr/tessdata").unwrap();
        assert!(tessdata.ends_with("server/assets/ocr/tessdata"));
        // The executable fallback keeps the same join contract.
        let exe = Path::new("tmp")
            .join(".mount_Simmet")
            .join("usr")
            .join("bin");
        let models = resource_rel_from(None, Some(&exe), "models").unwrap();
        assert_eq!(models, exe.join("models"));
        assert!(models.ends_with("usr/bin/models"));
    }

    #[test]
    fn runtime_manifest_and_log_paths_live_under_root() {
        let root = Path::new("simmetric-chat-example");
        let manifest = runtime_manifest_path(root);
        assert_eq!(manifest, root.join("runtime.json"));
        assert!(manifest.ends_with("runtime.json"));
        let log = log_path(root, "desktop.log");
        assert_eq!(log, root.join("logs").join("desktop.log"));
        assert!(log.ends_with(Path::new("logs").join("desktop.log")));
    }

    #[test]
    fn data_root_for_prefers_data_dir_on_every_os() {
        let base = Path::new("base");
        let data_dir = base.join("data");
        let home = base.join("home");
        let appdata = base.join("appdata");
        for os in [TargetOs::Linux, TargetOs::Windows, TargetOs::MacOs] {
            let root = data_root_for(os, Some(&data_dir), Some(&home), Some(&appdata)).unwrap();
            assert_eq!(root, data_dir.join(APP_DIR_NAME));
            assert!(root.ends_with(APP_DIR_NAME));
        }
    }

    #[test]
    fn data_root_for_falls_back_per_os_and_errors_when_no_input_is_available() {
        let base = Path::new("base");
        let home = base.join("home");
        let appdata = base.join("appdata");

        let linux = data_root_for(TargetOs::Linux, None, Some(&home), Some(&appdata)).unwrap();
        assert_eq!(
            linux,
            home.join(".local").join("share").join(APP_DIR_NAME)
        );
        assert!(linux.ends_with(Path::new(".local").join("share").join(APP_DIR_NAME)));

        let windows = data_root_for(TargetOs::Windows, None, Some(&home), Some(&appdata)).unwrap();
        assert_eq!(windows, appdata.join(APP_DIR_NAME));
        assert!(windows.ends_with(APP_DIR_NAME));

        let macos = data_root_for(TargetOs::MacOs, None, Some(&home), Some(&appdata)).unwrap();
        assert_eq!(
            macos,
            home.join("Library")
                .join("Application Support")
                .join(APP_DIR_NAME)
        );
        assert!(macos.ends_with(
            Path::new("Library")
                .join("Application Support")
                .join(APP_DIR_NAME)
        ));

        // Each OS only uses its own fallback input.
        assert_eq!(
            data_root_for(TargetOs::Windows, None, Some(&home), None),
            Err(PathError::DataDirUnavailable)
        );
        assert_eq!(
            data_root_for(TargetOs::Linux, None, None, Some(&appdata)),
            Err(PathError::DataDirUnavailable)
        );
        assert_eq!(
            data_root_for(TargetOs::MacOs, None, None, Some(&appdata)),
            Err(PathError::DataDirUnavailable)
        );
        for os in [TargetOs::Linux, TargetOs::Windows, TargetOs::MacOs] {
            assert_eq!(
                data_root_for(os, None, None, None),
                Err(PathError::DataDirUnavailable)
            );
        }
    }

    #[test]
    fn path_error_messages_are_os_neutral_and_actionable() {
        for message in [
            PathError::DataDirUnavailable.to_string(),
            PathError::ResourceDirUnavailable.to_string(),
        ] {
            for forbidden in [".deb", "AppImage", "XDG_DATA_HOME", "HOME"] {
                assert!(
                    !message.contains(forbidden),
                    "OS-specific token {forbidden} leaked in: {message}"
                );
            }
        }
        let data = PathError::DataDirUnavailable.to_string();
        assert!(data.contains("profile directory"), "actionable: {data}");
        let resource = PathError::ResourceDirUnavailable.to_string();
        assert!(resource.contains("reinstall"), "actionable: {resource}");
    }

    #[cfg(windows)]
    #[test]
    fn ensure_data_dirs_at_creates_the_tree_without_posix_modes() {
        let root = temp_root("windows-acl");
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
        let _ = fs::remove_dir_all(&root);
    }
}
