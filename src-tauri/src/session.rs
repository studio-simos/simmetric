// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Origin-independent admin session vault (G-265-1, TAURI-03/TAURI-04).
//!
//! The main window loads a fresh `http://127.0.0.1:<ephemeral-port>` origin on
//! every launch (D-08), so a token held in origin-scoped `localStorage` cannot
//! survive a restart. The durable copy lives in the OS keyring (`secrets`),
//! reached only through these three commands and only from the window whose URL
//! is this launch's own loopback origin.
//!
//! Every command re-checks the invoking window's URL against scheme `http`,
//! host `127.0.0.1` and the port recorded for this launch before touching the
//! keyring, and every rejection is the same generic string so a hostile page
//! learns nothing about the guard. The value is never written to a file or a
//! log line.

use std::sync::Mutex;

use tauri::Manager;

use crate::secrets;

/// Generic rejection returned on every origin mismatch. It deliberately does
/// not distinguish "no port recorded yet" from "wrong host/port".
const ORIGIN_REJECTED: &str = "session command rejected: origin is not the app window";

/// Generic rejection returned when a write does not carry a JWT-shaped value.
const TOKEN_REJECTED: &str = "session command rejected: value is not a session token";

/// The Nitro port of this launch. It is recorded right before the main window
/// is created and read by every session command.
#[derive(Default)]
pub struct SessionOrigin(Mutex<Option<u16>>);

impl SessionOrigin {
    /// Record the Nitro port the main window will load.
    pub fn set_expected_port(&self, port: u16) {
        if let Ok(mut slot) = self.0.lock() {
            *slot = Some(port);
        }
    }

    /// The port recorded for this launch, or `None` before the window exists.
    pub fn expected_port(&self) -> Option<u16> {
        self.0.lock().ok().and_then(|slot| *slot)
    }
}

/// True only for the app's own loopback origin: scheme `http`, host
/// `127.0.0.1` and exactly `port`.
pub fn origin_matches(url: &tauri::Url, port: u16) -> bool {
    url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port() == Some(port)
}

/// Reject anything that is not a JWT-shaped bearer token before it is written:
/// exactly three non-empty dot-separated segments of base64url characters, at
/// most 8 KiB. The claims are not parsed here.
pub fn valid_session_token(token: &str) -> bool {
    if token.is_empty() || token.len() > 8192 {
        return false;
    }
    let mut segments = token.split('.');
    let (Some(header), Some(payload), Some(signature), None) = (
        segments.next(),
        segments.next(),
        segments.next(),
        segments.next(),
    ) else {
        return false;
    };
    [header, payload, signature].into_iter().all(|segment| {
        !segment.is_empty()
            && segment
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    })
}

/// Reject the call unless the invoking window is this launch's app window.
pub(crate) fn ensure_app_origin(app: &tauri::AppHandle, window: &tauri::WebviewWindow) -> Result<(), String> {
    let Some(port) = app.state::<SessionOrigin>().expected_port() else {
        return Err(ORIGIN_REJECTED.to_string());
    };
    let url = window.url().map_err(|_| ORIGIN_REJECTED.to_string())?;
    if origin_matches(&url, port) {
        Ok(())
    } else {
        Err(ORIGIN_REJECTED.to_string())
    }
}

/// Return the persisted session token, or `None` when none is stored.
#[tauri::command]
pub async fn load_session_token(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Option<String>, String> {
    ensure_app_origin(&app, &window)?;
    secrets::load_session_token().map_err(|err| err.to_string())
}

/// Persist a JWT-shaped session token in the OS keyring.
#[tauri::command]
pub async fn save_session_token(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    token: String,
) -> Result<(), String> {
    ensure_app_origin(&app, &window)?;
    if !valid_session_token(&token) {
        return Err(TOKEN_REJECTED.to_string());
    }
    secrets::save_session_token(&token).map_err(|err| err.to_string())
}

/// Delete the persisted session token. Clearing an absent token is success.
#[tauri::command]
pub async fn clear_session_token(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    ensure_app_origin(&app, &window)?;
    secrets::clear_session_token().map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(input: &str) -> tauri::Url {
        input.parse().expect("test URL must parse")
    }

    #[test]
    fn origin_matches_the_exact_loopback_port() {
        assert!(origin_matches(&url("http://127.0.0.1:41234/"), 41234));
        // The fragment and path are irrelevant to the origin check.
        assert!(origin_matches(
            &url("http://127.0.0.1:41234/#sim-nonce=abc"),
            41234
        ));
    }

    #[test]
    fn origin_rejects_a_different_port() {
        assert!(!origin_matches(&url("http://127.0.0.1:41235/"), 41234));
    }

    #[test]
    fn origin_rejects_a_different_host() {
        assert!(!origin_matches(&url("http://localhost:41234/"), 41234));
        assert!(!origin_matches(&url("http://127.0.0.2:41234/"), 41234));
    }

    #[test]
    fn origin_rejects_https() {
        assert!(!origin_matches(&url("https://127.0.0.1:41234/"), 41234));
    }

    #[test]
    fn token_accepts_a_three_segment_base64url_value() {
        assert!(valid_session_token(
            "eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOiJhIn0.c2lnbmF0dXJl"
        ));
    }

    #[test]
    fn token_rejects_every_malformed_shape() {
        assert!(!valid_session_token(""), "empty");
        assert!(!valid_session_token("header.payload"), "two segments");
        assert!(!valid_session_token("a.b.c.d"), "four segments");
        assert!(!valid_session_token("a.b."), "empty signature segment");
        assert!(!valid_session_token(".b.c"), "empty header segment");
        assert!(!valid_session_token("a b.c.d"), "space in a segment");
        assert!(!valid_session_token("a=.b.c"), "padding is not base64url");
        assert!(
            !valid_session_token(&("a".repeat(8193) + ".b.c")),
            "over 8192 bytes"
        );
    }

    #[test]
    fn session_origin_records_the_port_for_this_launch() {
        let origin = SessionOrigin::default();
        assert_eq!(origin.expected_port(), None);
        origin.set_expected_port(51234);
        assert_eq!(origin.expected_port(), Some(51234));
    }
}
