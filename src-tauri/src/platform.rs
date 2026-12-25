// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Platform abstraction (D-01).
//!
//! Pure per-OS helpers that can be exercised on any runner: production code
//! picks `TargetOs::current()` behind `cfg`, while unit tests pass both
//! variants explicitly.

use std::path::Path;

/// The operating systems the desktop shell builds for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetOs {
    Linux,
    Windows,
}

impl TargetOs {
    /// The operating system this binary was built for.
    pub fn current() -> Self {
        #[cfg(windows)]
        {
            TargetOs::Windows
        }
        #[cfg(not(windows))]
        {
            TargetOs::Linux
        }
    }
}

/// Append the executable suffix for `os`: `.exe` on Windows, unchanged on Linux.
pub fn exe_name_for(os: TargetOs, name: &str) -> String {
    match os {
        TargetOs::Windows => {
            if name.ends_with(".exe") {
                name.to_string()
            } else {
                format!("{name}.exe")
            }
        }
        TargetOs::Linux => name.to_string(),
    }
}

/// Append the host OS executable suffix to `name`.
pub fn exe_name(name: &str) -> String {
    exe_name_for(TargetOs::current(), name)
}

/// Environment variables a sidecar may inherit on Linux (D-05).
///
/// This is the original `sidecars.rs` allowlist verbatim (T-265-06): anything
/// not listed is scrubbed before the child starts.
const LINUX_ENV_ALLOWLIST: &[&str] = &[
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TZ",
    "TZDIR",
    "XDG_RUNTIME_DIR",
    "XDG_DATA_HOME",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
];

/// Environment variables a sidecar may inherit on Windows (D-05).
///
/// Windows keeps the system/profile variables Node and the bundled
/// PostgreSQL need; `XDG_*` is Unix-only and deliberately absent.
const WINDOWS_ENV_ALLOWLIST: &[&str] = &[
    "PATH",
    "SystemRoot",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "ComSpec",
    "PATHEXT",
    "OS",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
];

/// Return the sidecar environment allowlist for `os`.
///
/// Production callers pass `TargetOs::current()`; tests pass both variants.
pub fn env_allowlist_for(os: TargetOs) -> &'static [&'static str] {
    match os {
        TargetOs::Linux => LINUX_ENV_ALLOWLIST,
        TargetOs::Windows => WINDOWS_ENV_ALLOWLIST,
    }
}

/// Value for the `pgSocketDir` runtime-manifest key for `os`.
///
/// Linux records the private Unix socket directory; Windows binds PostgreSQL
/// on TCP loopback only and has no Unix socket directory, so the key is kept
/// with an empty string (D-06).
pub fn pg_socket_dir_manifest_for(os: TargetOs, socket_dir: &Path) -> String {
    match os {
        TargetOs::Linux => socket_dir.display().to_string(),
        TargetOs::Windows => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_allowlist_for_linux_keeps_the_existing_fifteen_variables() {
        assert_eq!(
            env_allowlist_for(TargetOs::Linux),
            &[
                "PATH",
                "HOME",
                "USER",
                "LOGNAME",
                "SHELL",
                "TMPDIR",
                "LANG",
                "LC_ALL",
                "LC_CTYPE",
                "TZ",
                "TZDIR",
                "XDG_RUNTIME_DIR",
                "XDG_DATA_HOME",
                "XDG_CONFIG_HOME",
                "XDG_CACHE_HOME",
            ]
        );
        assert!(env_allowlist_for(TargetOs::Linux).contains(&"HOME"));
        assert!(env_allowlist_for(TargetOs::Linux).contains(&"TMPDIR"));
        assert!(!env_allowlist_for(TargetOs::Linux).contains(&"SystemRoot"));
    }

    #[test]
    fn env_allowlist_for_windows_adds_system_and_profile_variables() {
        let windows = env_allowlist_for(TargetOs::Windows);
        for key in [
            "PATH",
            "SystemRoot",
            "TEMP",
            "TMP",
            "USERPROFILE",
            "APPDATA",
            "LOCALAPPDATA",
            "ComSpec",
            "PATHEXT",
        ] {
            assert!(windows.contains(&key), "Windows allowlist missing {key}");
        }
        assert!(!windows.contains(&"XDG_RUNTIME_DIR"));
    }

    #[test]
    fn exe_name_for_appends_the_windows_suffix() {
        assert_eq!(
            exe_name_for(TargetOs::Windows, "simmetric-node"),
            "simmetric-node.exe"
        );
        assert_eq!(exe_name_for(TargetOs::Windows, "postgres"), "postgres.exe");
        assert_eq!(exe_name_for(TargetOs::Windows, "initdb"), "initdb.exe");
    }

    #[test]
    fn exe_name_for_leaves_linux_names_unchanged() {
        assert_eq!(
            exe_name_for(TargetOs::Linux, "simmetric-node"),
            "simmetric-node"
        );
        assert_eq!(exe_name_for(TargetOs::Linux, "postgres"), "postgres");
        assert_eq!(exe_name_for(TargetOs::Linux, "initdb"), "initdb");
    }

    #[test]
    fn exe_name_uses_the_current_target_os() {
        let expected = match TargetOs::current() {
            TargetOs::Windows => "simmetric-node.exe",
            TargetOs::Linux => "simmetric-node",
        };
        assert_eq!(exe_name("simmetric-node"), expected);
    }

    #[test]
    fn pg_socket_dir_is_empty_on_windows_and_the_socket_dir_on_linux() {
        let socket = Path::new("/data/pg/sock");
        assert_eq!(
            pg_socket_dir_manifest_for(TargetOs::Linux, socket),
            socket.display().to_string()
        );
        assert_eq!(pg_socket_dir_manifest_for(TargetOs::Windows, socket), "");
    }
}
