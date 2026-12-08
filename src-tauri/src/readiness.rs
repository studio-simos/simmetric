// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Readiness handshake (Pitfall 12, D-06).
//!
//! A port won with `bind(0)` can be stolen by another local user before the
//! child binds it. The shell therefore refuses to show the window until each
//! child answers its health endpoint with the per-process `SIM_INSTANCE_NONCE`
//! it generated. A mismatch or a closed port is a typed, actionable error.

use std::io::{self, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

/// Failure while proving a child is the one we spawned.
#[derive(Debug)]
pub enum ReadinessError {
    /// The service never answered with the expected nonce before the deadline.
    Timeout {
        service: String,
        port: u16,
        path: String,
        last: String,
    },
}

impl std::fmt::Display for ReadinessError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ReadinessError::Timeout {
                service,
                port,
                path,
                last,
            } => write!(
                f,
                "{service} did not answer GET {path} on 127.0.0.1:{port} with the expected \
                 instance nonce (last result: {last}). Another local process may own the \
                 port; quit and retry."
            ),
        }
    }
}

impl std::error::Error for ReadinessError {}

impl From<io::Error> for ReadinessError {
    fn from(err: io::Error) -> Self {
        ReadinessError::Timeout {
            service: "service".to_string(),
            port: 0,
            path: String::new(),
            last: err.to_string(),
        }
    }
}

/// Hard cap on the readiness response body: these are small JSON envelopes,
/// never an arbitrarily large answer from a hostile port owner.
const MAX_RESPONSE_BYTES: u64 = 8 * 1024;

/// One HTTP request against a loopback child; `Ok(true)` when the status line
/// is 2xx and the body carries `"instanceNonce":"<nonce>"`. Every read shares
/// the caller's absolute `deadline`; the response is truncated at
/// [`MAX_RESPONSE_BYTES`].
fn probe(port: u16, path: &str, nonce: &str, deadline: Instant) -> io::Result<bool> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "readiness deadline exceeded",
        ));
    }
    let addr = ("127.0.0.1", port)
        .to_socket_addrs()?
        .next()
        .ok_or_else(|| io::Error::new(io::ErrorKind::AddrNotAvailable, "no loopback address"))?;
    let mut stream = TcpStream::connect_timeout(&addr, remaining.min(Duration::from_millis(500)))?;
    let io_budget = deadline
        .saturating_duration_since(Instant::now())
        .min(Duration::from_millis(1000));
    stream.set_read_timeout(Some(io_budget))?;
    stream.set_write_timeout(Some(io_budget))?;

    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes())?;
    stream.flush()?;

    let mut response = String::new();
    stream
        .take(MAX_RESPONSE_BYTES)
        .read_to_string(&mut response)?;
    let status_ok = response
        .lines()
        .next()
        .map(|line| line.starts_with("HTTP/1.1 2") || line.starts_with("HTTP/1.0 2"))
        .unwrap_or(false);
    if !status_ok {
        return Ok(false);
    }
    let expected = format!("\"instanceNonce\":\"{nonce}\"");
    Ok(response.contains(&expected))
}

/// Poll `GET <path>` on `127.0.0.1:<port>` until the body echoes `nonce`.
pub fn wait_for_nonce(
    service: &str,
    port: u16,
    path: &str,
    nonce: &str,
    timeout: Duration,
) -> Result<(), ReadinessError> {
    let start = Instant::now();
    let deadline = start + timeout;
    let mut last = String::from("no response");
    while Instant::now() < deadline {
        match probe(port, path, nonce, deadline) {
            Ok(true) => return Ok(()),
            Ok(false) => last = "nonce mismatch".to_string(),
            Err(err) => last = err.to_string(),
        }
        let pause = deadline
            .saturating_duration_since(Instant::now())
            .min(Duration::from_millis(200));
        if pause.is_zero() {
            break;
        }
        std::thread::sleep(pause);
    }
    Err(ReadinessError::Timeout {
        service: service.to_string(),
        port,
        path: path.to_string(),
        last,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    /// Serve one HTTP request with a fixed JSON body, then exit.
    fn one_shot_server(body: &'static str) -> (u16, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind fixture");
        let port = listener.local_addr().unwrap().port();
        let handle = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                let response = format!(
                    "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\
                     content-length: {}\r\nconnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(response.as_bytes());
            }
        });
        (port, handle)
    }

    #[test]
    fn returns_ok_when_the_nonce_matches() {
        let (port, handle) = one_shot_server(r#"{"status":"ok","instanceNonce":"abc123"}"#);
        let result = wait_for_nonce(
            "server",
            port,
            "/healthz",
            "abc123",
            Duration::from_secs(3),
        );
        handle.join().ok();
        assert!(result.is_ok(), "{result:?}");
    }

    #[test]
    fn a_mismatched_nonce_is_a_typed_error_naming_the_service_and_port() {
        let (port, handle) = one_shot_server(r#"{"status":"ok","instanceNonce":"other"}"#);
        let err = wait_for_nonce(
            "collector",
            port,
            "/api/health",
            "abc123",
            Duration::from_millis(700),
        )
        .expect_err("nonce mismatch must fail");
        handle.join().ok();
        let message = err.to_string();
        assert!(message.contains("collector"), "{message}");
        assert!(message.contains(&port.to_string()), "{message}");
        assert!(message.contains("/api/health"), "{message}");
    }

    #[test]
    fn a_closed_port_is_a_typed_error() {
        // Allocate then release a port so nothing is listening on it.
        let port = crate::ports::pick_loopback_port().expect("free port");
        let err = wait_for_nonce(
            "nitro",
            port,
            "/healthz",
            "abc123",
            Duration::from_millis(400),
        )
        .expect_err("closed port must fail");
        match err {
            ReadinessError::Timeout { service, port: p, .. } => {
                assert_eq!(service, "nitro");
                assert_eq!(p, port);
            }
        }
    }
}
