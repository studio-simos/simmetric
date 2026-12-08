// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Native splash window (D-06).
//!
//! A small local page (`frontendDist = splash-dist`) reports boot progress and
//! turns into an actionable error surface. It renders before PostgreSQL, the
//! server and Nitro exist, so it is a documented i18n exemption: no locale
//! catalog is reachable and no `t()` call is possible.

use tauri::{AppHandle, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Open the 420×280 undecorated splash.
pub fn open_splash(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    WebviewWindowBuilder::new(app, "splash", WebviewUrl::App("index.html".into()))
        .title("Simmetric Chat")
        .inner_size(420.0, 280.0)
        .resizable(false)
        .decorations(false)
        .center()
        .visible(true)
        .build()
}

/// JSON-escape a string without interpolating raw text into `eval`.
fn json_literal(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string())
}

/// Mark a boot step as active/done in the splash.
pub fn set_step(window: &WebviewWindow, step: &str) -> tauri::Result<()> {
    window.eval(format!("window.__setStep({})", json_literal(step)))
}

/// Show an actionable error instead of a blank window.
pub fn show_error(window: &WebviewWindow, message: &str) -> tauri::Result<()> {
    window.eval(format!("window.__setError({})", json_literal(message)))
}
