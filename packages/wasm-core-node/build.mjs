// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Build the native napi addon and stage it where the server loader expects it:
 *   packages/wasm-core-node/native/rrf.node
 *
 * Deliberately NOT a bundler-driven build (no @napi-rs/cli): the project's Rust
 * gate already pins a toolchain, and the artifact is a plain cdylib that Node
 * loads by path. Failures are fatal — there is no TS fallback (Q6=b).
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const NATIVE_DIR = join(HERE, "native");
const DEST = join(NATIVE_DIR, "rrf.node");

// Cargo's lib name for a package without an explicit [lib] name: the package
// name with `-` replaced by `_`. Keep in sync with Cargo.toml.
const LIB_NAME = "simmetric_wasm_core_node";

function fail(message) {
  console.error(`\n✗ wasm-core-node build failed: ${message}`);
  process.exit(1);
}

/**
 * Optional cross-compilation target, e.g. `x86_64-unknown-linux-musl` for the
 * Alpine Docker builder. Accepted as `TARGET=... node build.mjs`,
 * `node build.mjs --target <triple>` or `node build.mjs --target=<triple>`.
 * Omitted = host target (CI, dev and the rust:alpine builder image).
 */
function resolveTarget(argv, envVars) {
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--target") {
      if (!args[i + 1]) fail("--target requires a Rust target triple");
      return args[i + 1];
    }
    if (args[i].startsWith("--target=")) return args[i].slice("--target=".length);
  }
  return envVars.TARGET?.trim() || undefined;
}

/**
 * The toolchain's own target triple, read from `rustc -vV` (`host:` line).
 * `process.platform` is "linux" for both glibc and musl hosts, but the linker
 * flag below must only be applied on musl, so the real triple is required.
 */
function detectHostTriple(buildEnv) {
  const probe = spawnSync("rustc", ["-vV"], { env: buildEnv, encoding: "utf8" });
  if (probe.error) {
    fail(
      `could not run rustc to detect the host target ` +
        `(is the Rust toolchain installed?): ${probe.error.message}`,
    );
  }
  if (probe.status !== 0) {
    fail(`rustc -vV exited with status ${String(probe.status)}: ${(probe.stderr ?? "").trim()}`);
  }
  const match = /^host:\s*(\S+)\s*$/m.exec(probe.stdout);
  if (!match) fail("rustc -vV did not report a `host:` triple");
  return match[1];
}

function artifactName(target) {
  // A cross target's artifact follows THAT triple's naming, not the host's.
  // Host builds map `process.platform` ("win32" → .dll, "darwin" → .dylib,
  // anything else → .so); cross triples are matched by their OS component so
  // `process.platform` never leaks into a cross build's name.
  const isWindows = target
    ? target.includes("windows")
    : process.platform === "win32";
  const isDarwin = target
    ? target.includes("darwin") || target.includes("apple")
    : process.platform === "darwin";
  if (isWindows) return `${LIB_NAME}.dll`;
  if (isDarwin) return `lib${LIB_NAME}.dylib`;
  return `lib${LIB_NAME}.so`;
}

function artifactPath(target) {
  // A cross target's artifact lives under target/<triple>/release.
  const release = target
    ? join(HERE, "target", target, "release")
    : join(HERE, "target", "release");
  return join(release, artifactName(target));
}

// `cargo` is commonly installed under ~/.cargo/bin (rustup default) or
// $CARGO_HOME/bin (the Docker builder sets CARGO_HOME=/usr/local/cargo), and
// neither is on PATH in every CI/Docker shell that invokes pnpm. Prepend both.
const cargoBins = [
  process.env.CARGO_HOME ? join(process.env.CARGO_HOME, "bin") : undefined,
  join(homedir(), ".cargo", "bin"),
].filter(Boolean);
const env = {
  ...process.env,
  PATH: `${cargoBins.join(delimiter)}${delimiter}${process.env.PATH ?? ""}`,
};

const target = resolveTarget(process.argv, process.env);

// The effective target decides whether musl's default static CRT applies. A
// musl target (cross target or musl host, e.g. rust:1.99-alpine) defaults to
// `crt-static`, and cargo refuses to emit a cdylib under it ("cannot produce
// cdylib ... as the target ... does not support these crate types"). Disabling
// the static CRT lets the napi addon link as a shared object. Append to any
// caller-provided RUSTFLAGS rather than clobbering them.
const CRT_STATIC_OFF = "-C target-feature=-crt-static";
const effectiveTarget = target ?? detectHostTriple(env);
if (effectiveTarget.includes("musl") && !(env.RUSTFLAGS ?? "").includes(CRT_STATIC_OFF)) {
  env.RUSTFLAGS = env.RUSTFLAGS ? `${env.RUSTFLAGS} ${CRT_STATIC_OFF}` : CRT_STATIC_OFF;
  console.log(`  musl target ${effectiveTarget}: RUSTFLAGS="${env.RUSTFLAGS}"`);
}

const cargoArgs = ["build", "--release"];
if (target) cargoArgs.push("--target", target);

const result = spawnSync("cargo", cargoArgs, {
  cwd: HERE,
  env,
  stdio: "inherit",
});

if (result.error) {
  fail(`could not execute cargo (is the Rust toolchain installed?): ${result.error.message}`);
}
if (result.status !== 0) {
  fail(`cargo ${cargoArgs.join(" ")} exited with status ${String(result.status)}`);
}

const artifact = artifactPath(target);
if (!existsSync(artifact)) {
  fail(`expected cargo artifact not found at ${artifact}`);
}

mkdirSync(NATIVE_DIR, { recursive: true });
copyFileSync(artifact, DEST);

const size = statSync(DEST).size;
if (size === 0) {
  fail(`copied addon is empty: ${DEST}`);
}

console.log(
  `✓ native RRF addon built${target ? ` for ${target}` : ""}: ${DEST} (${size} bytes)`,
);
