// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Platform abstraction (D-01).
//!
//! Pure per-OS helpers that can be exercised on any runner: production code
//! picks `TargetOs::current()` behind `cfg`, while unit tests pass both
//! variants explicitly.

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

#[cfg(test)]
mod tests {
    use super::*;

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
}
