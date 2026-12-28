// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Desktop OAuth fixed-loopback relay and system-browser opener (Phase 270,
//! CONN-06, D-14/D-15).
//!
//! On the desktop build `SERVER_URL` is the ephemeral Nitro origin, so it can
//! never be registered at an IdP. The shell owns a FIXED loopback listener on
//! `127.0.0.1:17421` at `/api/mcp-connections/oauth/callback`, relays the
//! callback query unchanged to the ephemeral API sidecar, and rewrites the
//! sidecar's relative `Location` onto the current Nitro origin. Provider
//! consent opens in the system browser (`xdg-open` via an argument array, never
//! a shell string, never the Tauri webview).
//!
//! Fail-closed posture (T-270-11/T-270-12): only GET on the exact callback
//! path is forwarded, `Location` is rewritten only for single-leading-slash
//! relative targets, any upstream failure redirects to the Nitro error landing
//! page, and query strings/codes are never logged.

use std::ffi::{OsStr, OsString};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use tauri::Manager;

use crate::platform::TargetOs;

/// Fixed loopback port owned by the Tauri shell (D-14).
pub const OAUTH_LOOPBACK_PORT: u16 = 17421;

/// Exact callback path forwarded to the API sidecar.
pub const OAUTH_CALLBACK_PATH: &str = "/api/mcp-connections/oauth/callback";

/// Fixed desktop redirect URI passed to the server sidecar via
/// `MCP_OAUTH_REDIRECT_URI`.
pub fn callback_redirect_uri() -> String {
    format!("http://127.0.0.1:{OAUTH_LOOPBACK_PORT}{OAUTH_CALLBACK_PATH}")
}

/// Readiness flag exposed through `oauth_loopback_ready` (default false so an
/// unbindable port surfaces as "loopback unavailable", never a dead button).
#[derive(Default)]
pub struct OAuthLoopbackState {
    ready: AtomicBool,
}

impl OAuthLoopbackState {
    pub fn is_ready(&self) -> bool {
        self.ready.load(Ordering::SeqCst)
    }

    pub fn set_ready(&self, ready: bool) {
        self.ready.store(ready, Ordering::SeqCst);
    }
}

/// True only for an absolute http/https URL carrying a host. Rejects file:,
/// javascript:, relative paths, whitespace/control characters, a raw `"` and
/// malformed strings.
///
/// A literal `"` must be rejected: the `url` crate accepts it and only
/// percent-encodes it on serialization, so the raw string would break out of
/// the quoted `start "" "<url>"` tail on Windows (CR-01).
pub fn validate_browser_url(url: &str) -> bool {
    validated_browser_url(url).is_some()
}

/// Validate `url` and return its canonical percent-encoded serialization.
///
/// The canonical form comes from the parsed `Url` (so a raw `"` can never
/// survive); callers that build an OS command line must use this value, not
/// the original string. `None` means the URL is not an allowed http(s) URL.
pub fn validated_browser_url(url: &str) -> Option<String> {
    if url.is_empty() {
        return None;
    }
    if url
        .bytes()
        .any(|b| b.is_ascii_control() || b.is_ascii_whitespace() || b == b'"')
    {
        return None;
    }
    let parsed = tauri::Url::parse(url).ok()?;
    let ok = matches!(parsed.scheme(), "http" | "https")
        && parsed.host_str().map(|host| !host.is_empty()).unwrap_or(false);
    if !ok {
        return None;
    }
    Some(parsed.as_str().to_string())
}

/// Windows `CREATE_NO_WINDOW` creation flag (0x0800_0000).
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// cmd.exe pseudo-variables that always exist (case-insensitive), so a
/// hex-looking name between two `%` signs is still expanded even though each
/// `%XX` slice would pass as a percent escape on its own (WR-02).
const CMD_PSEUDO_VARIABLES: &[&str] = &[
    "CD",
    "CMDCMDLINE",
    "CMDEXTVERSION",
    "DATE",
    "ERRORLEVEL",
    "RANDOM",
    "TIME",
];

/// True when `url` contains anything `cmd.exe` could expand as a percent
/// token:
/// - a `%` that is not followed by exactly two ASCII hex digits; or
/// - a `%XY%` sequence whose two-character name is a cmd pseudo-variable or a
///   variable present in the environment (cmd scans `%` to the next `%`, so
///   `%CD%20` expands `%CD%` leaving `20`; CR-02, WR-02).
///
/// Plain percent-encoded escapes (`%20`, `%2F`, `%2F%3A`) are not references.
/// This rejects not only `%PATH%` but also cmd variable modifiers
/// (`%CMDCMDLINE:~0,1%`, `%PATH:~0,2%`) and variable names outside
/// `[A-Za-z0-9_]` (`%ProgramFiles(x86)%`), all of which cmd.exe expands even
/// inside quotes (D-08).
pub fn url_has_cmd_env_reference(url: &str) -> bool {
    let bytes = url.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex_len = index + 3 <= bytes.len()
                && bytes[index + 1].is_ascii_hexdigit()
                && bytes[index + 2].is_ascii_hexdigit();
            if !hex_len {
                return true;
            }
            if index + 3 < bytes.len() && bytes[index + 3] == b'%' {
                let name = &url[index + 1..index + 3];
                let is_pseudo = CMD_PSEUDO_VARIABLES
                    .iter()
                    .any(|candidate| candidate.eq_ignore_ascii_case(name));
                if is_pseudo || std::env::var_os(name).is_some() {
                    return true;
                }
            }
            index += 3;
            continue;
        }
        index += 1;
    }
    false
}

/// Resolve the Windows command interpreter path from `ComSpec` /
/// `%SystemRoot%\System32\cmd.exe`, falling back to the canonical location.
/// Never a bare `cmd` resolved through the process search order (which includes
/// the current directory). Pure so the resolution is testable on any host.
pub fn windows_cmd_program(comspec: Option<&OsStr>, system_root: Option<&OsStr>) -> OsString {
    if let Some(comspec) = comspec {
        if !comspec.is_empty() {
            return comspec.to_os_string();
        }
    }
    if let Some(root) = system_root {
        let text = root.to_string_lossy();
        if !text.is_empty() {
            let trimmed = text.trim_end_matches(['\\', '/']);
            return OsString::from(format!("{trimmed}\\System32\\cmd.exe"));
        }
    }
    OsString::from(r"C:\Windows\System32\cmd.exe")
}

/// A pure browser invocation plan for `os`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrowserInvocation {
    pub program: String,
    pub args: Vec<String>,
    /// Windows verbatim command tail (`start "" "<url>"`) passed as one raw
    /// argument so cmd.exe parses the quoting itself instead of receiving
    /// MSVC-escaped arguments (`\"` is not an escape for cmd.exe).
    pub raw_args: Vec<String>,
    /// Windows creation flags (`CREATE_NO_WINDOW`); `None` on Linux.
    pub creation_flags: Option<u32>,
}

/// Build the per-OS browser invocation.
///
/// Linux keeps `xdg-open <url>`. Windows uses `cmd.exe /d /s /c start "" "<url>"`
/// with a verbatim command tail; cmd expands `%` tokens even inside quotes, so
/// a URL containing any non-`%XX` percent token is rejected before the command
/// is constructed (D-08, CR-02).
pub fn browser_invocation_for(os: TargetOs, url: &str) -> Result<BrowserInvocation, String> {
    browser_invocation_with_program(os, url, None)
}

fn browser_invocation_with_program(
    os: TargetOs,
    url: &str,
    cmd_program: Option<&OsStr>,
) -> Result<BrowserInvocation, String> {
    match os {
        TargetOs::Linux => Ok(BrowserInvocation {
            program: "xdg-open".to_string(),
            args: vec![url.to_string()],
            raw_args: Vec::new(),
            creation_flags: None,
        }),
        TargetOs::MacOs => Ok(BrowserInvocation {
            program: "/usr/bin/open".to_string(),
            args: vec![url.to_string()],
            raw_args: Vec::new(),
            creation_flags: None,
        }),
        TargetOs::Windows => {
            if url.contains('"') {
                return Err(
                    "browser command rejected: URL contains a quote character".to_string(),
                );
            }
            if url_has_cmd_env_reference(url) {
                return Err(
                    "browser command rejected: URL contains a cmd percent-expansion token"
                        .to_string(),
                );
            }
            let program = cmd_program
                .map(|program| program.to_string_lossy().to_string())
                .unwrap_or_else(|| {
                    windows_cmd_program(None, None)
                        .to_string_lossy()
                        .to_string()
                });
            Ok(BrowserInvocation {
                program,
                args: vec!["/d".to_string(), "/s".to_string(), "/c".to_string()],
                raw_args: vec![format!("start \"\" \"{url}\"")],
                creation_flags: Some(CREATE_NO_WINDOW),
            })
        }
    }
}

/// Resolve the host Windows command interpreter for spawning. On non-Windows
/// hosts the pure canonical path is returned so tests stay deterministic.
fn resolved_cmd_program() -> OsString {
    #[cfg(windows)]
    {
        let comspec = std::env::var_os("ComSpec");
        let system_root = std::env::var_os("SystemRoot");
        windows_cmd_program(comspec.as_deref(), system_root.as_deref())
    }
    #[cfg(not(windows))]
    {
        windows_cmd_program(None, None)
    }
}

/// Build the browser `Command` for `os` with null stdio.
pub fn browser_command_for(os: TargetOs, url: &str) -> Result<Command, String> {
    let cmd_program = if os == TargetOs::Windows {
        Some(resolved_cmd_program())
    } else {
        None
    };
    let invocation = browser_invocation_with_program(os, url, cmd_program.as_deref())?;
    let mut cmd = Command::new(&invocation.program);
    cmd.args(&invocation.args);
    for raw in &invocation.raw_args {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.raw_arg(raw);
        }
        #[cfg(not(windows))]
        {
            // Non-Windows builds have no `raw_arg`; keep the token observable
            // for the pure tests while the Windows target uses `raw_arg` above.
            cmd.arg(raw);
        }
    }
    #[cfg(windows)]
    if let Some(flags) = invocation.creation_flags {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(flags);
    }
    #[cfg(not(windows))]
    let _ = invocation.creation_flags;
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    Ok(cmd)
}

/// Rewrite the sidecar's relative redirect onto the current Nitro origin.
/// Only a single-leading-slash relative path is accepted; absolute URLs,
/// scheme-relative targets (`//...`), non-leading-slash values and control or
/// backslash characters fail closed to the Nitro error landing page.
pub fn rewrite_location(location: &str, nitro_origin: &str) -> String {
    let fail_closed = format!("{nitro_origin}/mcp-connections?oauth=error");
    if !location.starts_with('/') || location.starts_with("//") {
        return fail_closed;
    }
    if location
        .bytes()
        .any(|b| b.is_ascii_control() || b == b'\\')
    {
        return fail_closed;
    }
    format!("{nitro_origin}{location}")
}

/// Parse the request line of a raw HTTP head. Only GET with a single-leading-
/// slash origin-form target is accepted; non-GET methods, absolute-form and
/// scheme-relative targets, and malformed request lines return `None`.
pub fn parse_request_target(head: &str) -> Option<String> {
    let first_line = head.lines().next()?;
    let mut parts = first_line.split_whitespace();
    let method = parts.next()?;
    let target = parts.next()?;
    match parts.next() {
        Some(version) if version.starts_with("HTTP/") => {}
        Some(_) => return None,
        None => {}
    }
    if parts.next().is_some() {
        return None;
    }
    if method != "GET" {
        return None;
    }
    if !target.starts_with('/') || target.starts_with("//") {
        return None;
    }
    if target
        .bytes()
        .any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
    {
        return None;
    }
    Some(target.to_string())
}

/// Accept exactly `OAUTH_CALLBACK_PATH` optionally followed by `?query` and
/// return the absolute URL on the ephemeral API origin; anything else fails
/// closed (`None`).
pub fn callback_request_target(api_origin: &str, raw_target: &str) -> Option<String> {
    if raw_target
        .bytes()
        .any(|b| b.is_ascii_control() || b.is_ascii_whitespace() || b == b'#')
    {
        return None;
    }
    let is_callback = raw_target == OAUTH_CALLBACK_PATH
        || (raw_target.starts_with(OAUTH_CALLBACK_PATH)
            && raw_target.as_bytes().get(OAUTH_CALLBACK_PATH.len()) == Some(&b'?'));
    if !is_callback {
        return None;
    }
    Some(format!("{api_origin}{raw_target}"))
}

fn origin_authority(origin: &str) -> Option<String> {
    let rest = origin.strip_prefix("http://")?;
    let authority = rest.split('/').next().unwrap_or(rest);
    if authority.is_empty()
        || authority
            .bytes()
            .any(|b| b.is_ascii_control() || b.is_ascii_whitespace() || b == b'@')
    {
        return None;
    }
    Some(authority.to_string())
}

fn read_head(stream: &mut TcpStream, limit: usize) -> Option<String> {
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                let remaining = limit.saturating_sub(buffer.len());
                if remaining == 0 {
                    break;
                }
                let take = count.min(remaining);
                buffer.extend_from_slice(&chunk[..take]);
                if buffer.windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
            }
            Err(_) => return None,
        }
    }
    if buffer.is_empty() {
        return None;
    }
    Some(String::from_utf8_lossy(&buffer).into_owned())
}

fn extract_location(response_head: &str) -> Option<String> {
    let mut lines = response_head.lines();
    let _status_line = lines.next()?;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("location") {
                let trimmed = value.trim();
                if trimmed.is_empty() {
                    return None;
                }
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn send_response(stream: &mut TcpStream, status: &str, location: Option<&str>) {
    let mut response = format!(
        "HTTP/1.1 {status}\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n"
    );
    if let Some(location) = location {
        response.push_str(&format!("Location: {location}\r\n"));
    }
    response.push_str("\r\n");
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn relay(stream: &mut TcpStream, api_origin: &str, nitro_origin: &str) {
    let Some(head) = read_head(stream, 8192) else {
        send_response(stream, "400 Bad Request", None);
        return;
    };
    let Some(raw_target) = parse_request_target(&head) else {
        send_response(stream, "400 Bad Request", None);
        return;
    };
    if callback_request_target(api_origin, &raw_target).is_none() {
        send_response(stream, "404 Not Found", None);
        return;
    }

    let error_location = format!("{nitro_origin}/mcp-connections?oauth=error");
    let Some(authority) = origin_authority(api_origin) else {
        send_response(stream, "302 Found", Some(&error_location));
        return;
    };
    let Ok(mut upstream) = TcpStream::connect(authority) else {
        send_response(stream, "302 Found", Some(&error_location));
        return;
    };
    let _ = upstream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = upstream.set_write_timeout(Some(Duration::from_secs(5)));
    let request = format!(
        "GET {raw_target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"
    );
    if upstream.write_all(request.as_bytes()).is_err() || upstream.flush().is_err() {
        send_response(stream, "302 Found", Some(&error_location));
        return;
    }
    let Some(upstream_head) = read_head(&mut upstream, 16384) else {
        send_response(stream, "302 Found", Some(&error_location));
        return;
    };
    let Some(location) = extract_location(&upstream_head) else {
        send_response(stream, "302 Found", Some(&error_location));
        return;
    };
    let rewritten = rewrite_location(&location, nitro_origin);
    send_response(stream, "302 Found", Some(&rewritten));
}

fn log_warning(message: &str) {
    if let Ok(root) = crate::paths::data_root() {
        crate::log_line(&root, message);
    } else {
        eprintln!("[simmetric-chat] {message}");
    }
}

/// Bind the fixed loopback listener and relay callbacks to the API sidecar.
/// A bind failure logs a warning and leaves the readiness flag false.
pub fn start(app: tauri::AppHandle, api_origin: String, nitro_origin: String) {
    let listener = match TcpListener::bind(("127.0.0.1", OAUTH_LOOPBACK_PORT)) {
        Ok(listener) => listener,
        Err(err) => {
            log_warning(&format!(
                "[oauth] fixed loopback 127.0.0.1:{OAUTH_LOOPBACK_PORT} unavailable: {err}"
            ));
            return;
        }
    };
    app.state::<OAuthLoopbackState>().set_ready(true);
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else {
                continue;
            };
            let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
            let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
            relay(&mut stream, &api_origin, &nitro_origin);
        }
    });
}

/// Report whether the fixed loopback listener is bound for this launch.
#[tauri::command]
pub fn oauth_loopback_ready(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, OAuthLoopbackState>,
) -> Result<bool, String> {
    crate::session::ensure_app_origin(&app, &window)?;
    Ok(state.is_ready())
}

/// Open a validated provider consent URL in the system browser. Only the app
/// window may call it, only http/https URLs with a host are accepted, and the
/// per-OS builder (D-08) supplies the opener: `xdg-open` on Linux and
/// `%ComSpec% /d /s /c start "" "<url>"` with a verbatim command tail on
/// Windows (CR-02).
#[tauri::command]
pub fn open_system_browser(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    url: String,
) -> Result<(), String> {
    crate::session::ensure_app_origin(&app, &window)?;
    let Some(canonical) = validated_browser_url(&url) else {
        return Err("browser command rejected: URL is not an allowed http(s) address".to_string());
    };
    browser_command_for(TargetOs::current(), &canonical)?
        .spawn()
        .map(|_| ())
        .map_err(|_| "could not open the system browser".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn callback_redirect_uri_is_the_fixed_loopback() {
        assert_eq!(OAUTH_LOOPBACK_PORT, 17421);
        assert_eq!(OAUTH_CALLBACK_PATH, "/api/mcp-connections/oauth/callback");
        assert_eq!(
            callback_redirect_uri(),
            "http://127.0.0.1:17421/api/mcp-connections/oauth/callback"
        );
    }

    #[test]
    fn loopback_state_defaults_to_not_ready() {
        let state = OAuthLoopbackState::default();
        assert!(!state.is_ready());
        state.set_ready(true);
        assert!(state.is_ready());
        state.set_ready(false);
        assert!(!state.is_ready());
    }

    #[test]
    fn validate_browser_url_accepts_http_and_https_with_host() {
        assert!(validate_browser_url(
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=y"
        ));
        assert!(validate_browser_url(
            "http://127.0.0.1:17421/api/mcp-connections/oauth/callback"
        ));
    }

    #[test]
    fn validate_browser_url_rejects_unsafe_or_malformed_urls() {
        assert!(!validate_browser_url("file:///etc/passwd"));
        assert!(!validate_browser_url("javascript:alert(1)"));
        assert!(!validate_browser_url("/mcp-connections?oauth=authorized"));
        assert!(!validate_browser_url("not a url"));
        assert!(!validate_browser_url(""));
        assert!(!validate_browser_url("https://"));
        assert!(!validate_browser_url("https://evil example.com/path"));
        // CR-01: a raw quote would close the `start "" "<url>"` tail.
        assert!(!validate_browser_url("https://example.com/\"&calc&\""));
        assert!(!validate_browser_url("https://example.com/?q=a\"b"));
    }

    #[test]
    fn validated_browser_url_returns_the_canonical_serialization() {
        assert_eq!(
            validated_browser_url("HTTPS://Example.COM/").as_deref(),
            Some("https://example.com/")
        );
        assert!(validated_browser_url("https://example.com/\"&calc&\"").is_none());
    }

    #[test]
    fn rewrite_location_rewrites_only_single_leading_slash_paths() {
        let nitro = "http://127.0.0.1:41000";
        assert_eq!(
            rewrite_location("/mcp-connections?oauth=authorized", nitro),
            "http://127.0.0.1:41000/mcp-connections?oauth=authorized"
        );
        let error = "http://127.0.0.1:41000/mcp-connections?oauth=error";
        assert_eq!(rewrite_location("https://evil.example/steal", nitro), error);
        assert_eq!(rewrite_location("//evil.example/steal", nitro), error);
        assert_eq!(
            rewrite_location("mcp-connections?oauth=authorized", nitro),
            error
        );
        assert_eq!(rewrite_location("", nitro), error);
        assert_eq!(rewrite_location("/\\evil.example", nitro), error);
    }

    #[test]
    fn parse_request_target_accepts_only_get_origin_form() {
        assert_eq!(
            parse_request_target(
                "GET /api/mcp-connections/oauth/callback?code=abc&state=xyz HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"
            )
            .as_deref(),
            Some("/api/mcp-connections/oauth/callback?code=abc&state=xyz")
        );
        assert_eq!(
            parse_request_target("POST /api/mcp-connections/oauth/callback HTTP/1.1\r\n\r\n"),
            None
        );
        assert_eq!(
            parse_request_target(
                "GET http://evil.example/api/mcp-connections/oauth/callback HTTP/1.1\r\n\r\n"
            ),
            None
        );
        assert_eq!(
            parse_request_target("GET //evil.example/x HTTP/1.1\r\n\r\n"),
            None
        );
        assert_eq!(parse_request_target("garbage"), None);
    }

    #[test]
    fn callback_request_target_matches_exact_callback_path_only() {
        let api = "http://127.0.0.1:31001";
        assert_eq!(
            callback_request_target(api, "/api/mcp-connections/oauth/callback?code=a&state=b")
                .as_deref(),
            Some("http://127.0.0.1:31001/api/mcp-connections/oauth/callback?code=a&state=b")
        );
        assert_eq!(
            callback_request_target(api, "/api/mcp-connections/oauth/callback").as_deref(),
            Some("http://127.0.0.1:31001/api/mcp-connections/oauth/callback")
        );
        assert_eq!(
            callback_request_target(api, "/api/mcp-connections/oauth/callback/extra"),
            None
        );
        assert_eq!(
            callback_request_target(api, "/api/mcp-connections/oauth/callbackevil"),
            None
        );
        assert_eq!(
            callback_request_target(api, "/api/mcp-connections/oauth/other?code=a"),
            None
        );
        assert_eq!(
            callback_request_target(
                api,
                "http://127.0.0.1:31001/api/mcp-connections/oauth/callback"
            ),
            None
        );
    }

    #[test]
    fn url_has_cmd_env_reference_matches_variables_but_not_percent_escapes() {
        for token in [
            "https://example.com/?q=%PATH%",
            "https://example.com/%SystemRoot%/x",
            "https://example.com/%_FOO1%",
            // cmd.exe variable modifiers and non-identifier names (CR-02).
            "https://example.com/?a=%CMDCMDLINE:~0,1%",
            "https://example.com/?a=%PATH:~0,2%",
            "https://example.com/?a=%ProgramFiles(x86)%",
            "https://example.com/?a=100%",
            "https://example.com/?a=%2F%PATH%",
            // WR-02: cmd pairs `%` to the next `%`, so `%CD%20` expands `%CD%`.
            "https://example.com/?q=%CD%20",
            "https://example.com/?q=%CD%41",
            "https://example.com/?q=%cd%2F",
        ] {
            assert!(url_has_cmd_env_reference(token), "must reject {token}");
        }
        for safe in [
            "https://example.com/a%20b?x=%2F",
            "https://example.com/?q=100%25",
            "https://example.com/a%20b?x=%2F%3A",
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=y",
        ] {
            assert!(!url_has_cmd_env_reference(safe), "must accept {safe}");
        }
    }

    #[test]
    fn windows_cmd_program_prefers_comspec_then_system_root() {
        assert_eq!(
            windows_cmd_program(
                Some(OsStr::new(r"D:\custom\cmd.exe")),
                Some(OsStr::new(r"C:\Windows")),
            ),
            OsString::from(r"D:\custom\cmd.exe")
        );
        assert_eq!(
            windows_cmd_program(None, Some(OsStr::new(r"C:\Windows"))),
            OsString::from(r"C:\Windows\System32\cmd.exe")
        );
        assert_eq!(
            windows_cmd_program(Some(OsStr::new("")), Some(OsStr::new(""))),
            OsString::from(r"C:\Windows\System32\cmd.exe")
        );
        assert_eq!(
            windows_cmd_program(None, None),
            OsString::from(r"C:\Windows\System32\cmd.exe")
        );
    }

    #[test]
    fn browser_invocation_for_linux_keeps_xdg_open_with_the_url_argument() {
        let url = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=y%20z";
        let invocation = browser_invocation_for(TargetOs::Linux, url).expect("linux invocation");
        assert_eq!(invocation.program, "xdg-open");
        assert_eq!(invocation.args, vec![url.to_string()]);
        assert!(invocation.raw_args.is_empty());
        assert_eq!(invocation.creation_flags, None);
    }

    #[test]
    fn browser_invocation_for_macos_uses_absolute_open_with_the_url_as_one_argv_element() {
        let url = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=y%20z";
        let invocation = browser_invocation_with_program(TargetOs::MacOs, url, None)
            .expect("macos invocation");
        assert_eq!(invocation.program, "/usr/bin/open");
        assert_eq!(invocation.args, vec![url.to_string()]);
        assert!(invocation.raw_args.is_empty(), "no cmd tail on macOS");
        assert_eq!(invocation.creation_flags, None);

        let cmd = browser_command_for(TargetOs::MacOs, url).expect("macos command");
        assert_eq!(cmd.get_program(), "/usr/bin/open");
        let args: Vec<String> = cmd
            .get_args()
            .map(|arg| arg.to_string_lossy().to_string())
            .collect();
        assert_eq!(args, vec![url.to_string()]);
    }

    #[test]
    fn browser_command_for_macos_keeps_ampersands_in_one_argv_element() {
        let url = "https://example.com/oauth?client_id=x&state=y&scope=a%20b";
        assert!(validate_browser_url(url));
        let cmd = browser_command_for(TargetOs::MacOs, url).expect("macos command");
        let args: Vec<String> = cmd
            .get_args()
            .map(|arg| arg.to_string_lossy().to_string())
            .collect();
        assert_eq!(args, vec![url.to_string()]);
        assert_eq!(args.len(), 1, "the query string stays one argv element");
    }

    #[test]
    fn browser_validation_on_macos_rejects_disallowed_schemes() {
        for url in ["file:///etc/passwd", "javascript:alert(1)", "ftp://example.com/x"] {
            assert!(!validate_browser_url(url), "rejected on every OS: {url}");
            assert!(validated_browser_url(url).is_none(), "no canonical form: {url}");
        }
        assert!(browser_command_for(TargetOs::MacOs, "https://example.com/?a=1&b=2").is_ok());
    }

    #[test]
    fn browser_invocation_for_windows_uses_cmd_d_s_c_verbatim_start_and_no_window() {
        let url = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=y%20z";
        let invocation =
            browser_invocation_for(TargetOs::Windows, url).expect("windows invocation");
        assert_eq!(invocation.program, r"C:\Windows\System32\cmd.exe");
        assert_eq!(invocation.args, vec!["/d", "/s", "/c"]);
        assert_eq!(invocation.raw_args, vec![format!("start \"\" \"{url}\"")]);
        assert_eq!(invocation.creation_flags, Some(CREATE_NO_WINDOW));
        assert_eq!(CREATE_NO_WINDOW, 0x0800_0000);
    }

    #[test]
    fn browser_invocation_for_windows_rejects_cmd_env_references_and_modifiers() {
        for url in [
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=%PATH%",
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=%CMDCMDLINE:~0,1%",
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=%ProgramFiles(x86)%",
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=%PATH:~0,2%",
        ] {
            let err = browser_invocation_for(TargetOs::Windows, url).expect_err("must reject");
            assert!(err.contains("rejected"), "{err}");
            assert!(browser_command_for(TargetOs::Windows, url).is_err());
        }
    }

    #[test]
    fn browser_invocation_for_windows_rejects_quotes_and_expanded_hex_pairs() {
        for url in [
            "https://example.com/\"&calc&\"",
            "https://example.com/?q=%CD%20",
            "https://example.com/?q=%CD%41",
            "https://example.com/?q=%RANDOM%2F",
        ] {
            let err = browser_invocation_for(TargetOs::Windows, url).expect_err("must reject");
            assert!(err.contains("rejected"), "{err}");
        }
    }

    #[test]
    fn browser_command_for_builds_the_per_os_program_and_arguments() {
        let url = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=y%20z";

        let linux = browser_command_for(TargetOs::Linux, url).expect("linux command");
        assert_eq!(linux.get_program(), "xdg-open");
        let linux_args: Vec<String> = linux
            .get_args()
            .map(|arg| arg.to_string_lossy().to_string())
            .collect();
        assert_eq!(linux_args, vec![url.to_string()]);

        let windows = browser_command_for(TargetOs::Windows, url).expect("windows command");
        // Compare against the same host resolution the command uses: on
        // Windows the runner's ComSpec casing differs (system32 vs System32),
        // so the canonical fallback literal is not a stable expectation.
        assert_eq!(
            windows.get_program(),
            resolved_cmd_program().to_string_lossy().as_ref()
        );
        let windows_args: Vec<String> = windows
            .get_args()
            .map(|arg| arg.to_string_lossy().to_string())
            .collect();
        let tail = format!("start \"\" \"{url}\"");
        assert_eq!(
            windows_args.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["/d", "/s", "/c", tail.as_str()]
        );
    }

    #[test]
    fn validate_browser_url_still_rejects_controls_after_the_builder_split() {
        assert!(!validate_browser_url("https://example.com/\u{0001}"));
        assert!(!validate_browser_url("https://example.com/a b"));
        assert!(!validate_browser_url("ftp://example.com/file"));
        assert!(browser_command_for(TargetOs::Linux, "https://example.com/?a=1&b=2").is_ok());
        assert!(browser_command_for(TargetOs::Windows, "https://example.com/?a=1&b=2").is_ok());
    }
}
