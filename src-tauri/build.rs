// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

fn main() {
    // G-265-1: declaring the session commands in the app manifest generates
    // `allow-load-session-token`, `allow-save-session-token` and
    // `allow-clear-session-token`, which the `desktop-session` capability
    // grants to the remote loopback window. A capability naming a permission
    // this manifest does not generate fails the build.
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "load_session_token",
                "save_session_token",
                "clear_session_token",
                "oauth_loopback_ready",
                "open_system_browser",
            ]),
        ),
    )
    .expect("failed to run tauri-build");
}
