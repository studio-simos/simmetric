// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Ephemeral loopback port allocation (D-08).
//!
//! Binding `127.0.0.1:0`, reading the assigned port and dropping the listener
//! leaves a short race window in which another local user could bind the same
//! port before the child does. `readiness.rs` closes that window: the window is
//! never shown until each child answers its health endpoint with the
//! per-process `SIM_INSTANCE_NONCE` we generated (Pitfall 12).

use std::io;
use std::net::TcpListener;

/// Return an ephemeral port currently free on `127.0.0.1`.
pub fn pick_loopback_port() -> io::Result<u16> {
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let port = listener.local_addr()?.port();
    drop(listener);
    Ok(port)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_a_non_zero_port() {
        let port = pick_loopback_port().expect("bind ephemeral port");
        assert_ne!(port, 0);
    }

    #[test]
    fn calls_are_independent() {
        let first = pick_loopback_port().expect("first port");
        let second = pick_loopback_port().expect("second port");
        assert_ne!(first, 0);
        assert_ne!(second, 0);
        // The kernel may reuse a port immediately after it is released, so do
        // not assert inequality; assert both allocations are usable loopback
        // ports (the readiness nonce, not uniqueness, is the real guard).
        assert!(first > 1024);
        assert!(second > 1024);
    }
}
