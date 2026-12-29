// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

fn main() {
    napi_build::setup();
    // macOS ld records the output path in LC_ID_DYLIB when no install name is
    // given; the runner checkout (/Users/runner/work/...) must never ship
    // inside native/rrf.node, so pin a stable @rpath install name.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-cdylib-link-arg=-Wl,-install_name,@rpath/rrf.node");
    }
}
