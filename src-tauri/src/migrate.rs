// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! First-boot migrations through the shipped Prisma CLI (TAURI-03).
//!
//! Mirrors `docker/entrypoint-server.sh`: `prisma migrate deploy` then the
//! compiled seed, with the DSN masked in diagnostics. The Prisma client is
//! generated at build time, never at runtime (Pitfall 9), and only the shipped
//! CLI is invoked — never an unpinned package runner (Pitfall 10). Prisma 7
//! ships one `schema-engine-*` binary; its host tag differs between builds
//! (`debian` on ubuntu:22.04, `rhel` on Fedora), so the resolver globs the
//! stable staged directory instead of hardcoding a tag.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Failure while locating the Prisma toolchain.
#[derive(Debug)]
pub enum MigrateError {
    Io(io::Error),
    /// Two or more `schema-engine-*` files make the choice ambiguous; failing
    /// loudly beats migrating with the wrong engine.
    AmbiguousSchemaEngine { dir: PathBuf, matches: Vec<PathBuf> },
}

impl std::fmt::Display for MigrateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            MigrateError::Io(err) => write!(f, "Prisma migration I/O error: {err}"),
            MigrateError::AmbiguousSchemaEngine { dir, matches } => {
                write!(
                    f,
                    "Found {} schema-engine binaries in {}: ",
                    matches.len(),
                    dir.display()
                )?;
                for (i, m) in matches.iter().enumerate() {
                    if i > 0 {
                        write!(f, ", ")?;
                    }
                    write!(f, "{}", m.display())?;
                }
                write!(
                    f,
                    ". Keep exactly one schema-engine-* in that directory so the migration \
                     engine is unambiguous."
                )
            }
        }
    }
}

impl std::error::Error for MigrateError {}

impl From<io::Error> for MigrateError {
    fn from(err: io::Error) -> Self {
        MigrateError::Io(err)
    }
}

/// `<runtime_server>/node_modules/prisma/build/index.js` — the shipped CLI.
pub fn prisma_cli(runtime_server: &Path) -> PathBuf {
    runtime_server
        .join("node_modules")
        .join("prisma")
        .join("build")
        .join("index.js")
}

/// Resolve the staged schema engine.
///
/// * absent directory or zero matches → `Ok(None)` (the CLI resolves its own)
/// * exactly one `schema-engine-*` → `Ok(Some(path))`
/// * two or more → `Err(AmbiguousSchemaEngine)`
pub fn schema_engine(runtime_server: &Path) -> Result<Option<PathBuf>, MigrateError> {
    let dir = runtime_server.join("prisma-engine");
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(MigrateError::Io(err)),
    };

    let mut matches = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        if name.to_string_lossy().starts_with("schema-engine-") {
            matches.push(entry.path());
        }
    }
    matches.sort();

    match matches.len() {
        0 => Ok(None),
        1 => Ok(matches.pop()),
        _ => Err(MigrateError::AmbiguousSchemaEngine { dir, matches }),
    }
}

/// `<runtime_server>/dist/prisma/seed.js` — compiled by the 265-01 staging step.
pub fn seed_script(runtime_server: &Path) -> PathBuf {
    runtime_server.join("dist").join("prisma").join("seed.js")
}

/// Build the compiled-seed command, or `None` when no seed was shipped.
///
/// Mirrors `docker/entrypoint-server.sh`: the seed runs only after a successful
/// `migrate deploy`, and its failure is tolerated by the caller. `NODE_ENV`
/// stays `production` so the seed's development-only admin/demo accounts are
/// skipped and the `/setup` wizard owns admin creation (D-05). The one-time
/// bootstrap password lands O_EXCL inside `SIM_BOOTSTRAP_DIR`.
pub fn seed_command(
    node: &Path,
    runtime_server: &Path,
    database_url: &str,
    bootstrap_dir: &Path,
) -> Option<Command> {
    let seed = seed_script(runtime_server);
    if !seed.is_file() {
        return None;
    }
    let mut cmd = Command::new(node);
    cmd.arg(&seed)
        .current_dir(runtime_server)
        .env("NODE_ENV", "production")
        .env("DATABASE_URL", database_url)
        .env("SIM_BOOTSTRAP_DIR", bootstrap_dir);
    Some(cmd)
}

/// Coordinates only: `host:port db=<db> user=<user>` and never the password,
/// matching the Docker entrypoint's masked-DSN diagnostic.
pub fn mask_dsn(dsn: &str) -> String {
    let Some((scheme, rest)) = dsn.split_once("://") else {
        return "unparsed".to_string();
    };
    let Some((userinfo, hostpart)) = rest.rsplit_once('@') else {
        return "unparsed".to_string();
    };
    let user = userinfo.split(':').next().unwrap_or("");
    let (host_port, path_and_query) = hostpart.split_once('/').unwrap_or((hostpart, ""));
    let db = path_and_query.split('?').next().unwrap_or("");
    format!("{scheme}://{host_port} db={db} user={user}")
}

/// Build the `migrate deploy` command.
///
/// `DATABASE_URL` travels only in the environment (never argv), and
/// `PRISMA_SCHEMA_ENGINE_BINARY` is set only when [`schema_engine`] found
/// exactly one binary.
pub fn migrate_command(
    node: &Path,
    runtime_server: &Path,
    database_url: &str,
) -> Result<Command, MigrateError> {
    let mut cmd = Command::new(node);
    cmd.arg(prisma_cli(runtime_server))
        .arg("migrate")
        .arg("deploy")
        .current_dir(runtime_server)
        .env("DATABASE_URL", database_url);

    if let Some(engine) = schema_engine(runtime_server)? {
        cmd.env("PRISMA_SCHEMA_ENGINE_BINARY", engine);
    }
    Ok(cmd)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_runtime(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "simmetric-chat-migrate-{name}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_engine(runtime_server: &Path, name: &str) {
        let dir = runtime_server.join("prisma-engine");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(name), b"engine").unwrap();
    }

    fn env_value(cmd: &Command, key: &str) -> Option<String> {
        cmd.get_envs()
            .find(|(k, _)| k.to_string_lossy() == key)
            .and_then(|(_, v)| v.map(|v| v.to_string_lossy().to_string()))
    }

    #[test]
    fn one_engine_is_returned_with_its_full_path() {
        let runtime = temp_runtime("one");
        write_engine(&runtime, "schema-engine-debian-openssl-3.0.x");

        let found = schema_engine(&runtime).expect("resolve").expect("one match");
        assert_eq!(
            found,
            runtime
                .join("prisma-engine")
                .join("schema-engine-debian-openssl-3.0.x")
        );
        let _ = fs::remove_dir_all(&runtime);
    }

    #[test]
    fn absent_or_empty_directory_yields_none_and_no_engine_override() {
        let runtime = temp_runtime("none");
        assert!(schema_engine(&runtime).expect("absent dir").is_none());

        fs::create_dir_all(runtime.join("prisma-engine")).unwrap();
        assert!(schema_engine(&runtime).expect("empty dir").is_none());

        let cmd = migrate_command(
            Path::new("simmetric-node"),
            &runtime,
            "postgresql://simmetricchat:secret@127.0.0.1:55432/simmetricchat",
        )
        .expect("migrate command");
        assert!(
            env_value(&cmd, "PRISMA_SCHEMA_ENGINE_BINARY").is_none(),
            "no override when there is no single engine"
        );
        let _ = fs::remove_dir_all(&runtime);
    }

    #[test]
    fn two_engines_are_an_ambiguous_error_naming_the_directory() {
        let runtime = temp_runtime("two");
        write_engine(&runtime, "schema-engine-debian-openssl-3.0.x");
        write_engine(&runtime, "schema-engine-rhel-openssl-3.0.x");

        let err = schema_engine(&runtime).expect_err("two matches are ambiguous");
        let message = err.to_string();
        let dir = runtime.join("prisma-engine").to_string_lossy().to_string();
        assert!(message.contains(&dir), "message names the directory: {message}");
        assert!(message.contains("debian"), "message names the matches: {message}");
        assert!(message.contains("rhel"), "message names the matches: {message}");
        let _ = fs::remove_dir_all(&runtime);
    }

    #[test]
    fn migrate_command_runs_the_shipped_cli_with_the_dsn_only_in_env() {
        let runtime = temp_runtime("cmd");
        write_engine(&runtime, "schema-engine-debian-openssl-3.0.x");
        let dsn = "postgresql://simmetricchat:hunter2@127.0.0.1:55432/simmetricchat";

        let cmd = migrate_command(Path::new("simmetric-node"), &runtime, dsn)
            .expect("migrate command");

        let argv: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().to_string())
            .collect();
        let expected_cli = prisma_cli(&runtime).to_string_lossy().to_string();
        assert!(
            argv.iter().any(|a| a.as_str() == expected_cli.as_str()),
            "runs the shipped CLI: {argv:?}"
        );
        assert!(argv.iter().any(|a| a == "migrate"));
        assert!(argv.iter().any(|a| a == "deploy"));
        assert!(
            !argv.iter().any(|a| a.contains("hunter2")),
            "the secret never reaches argv"
        );
        assert_eq!(env_value(&cmd, "DATABASE_URL").as_deref(), Some(dsn));
        let expected_engine = runtime
            .join("prisma-engine")
            .join("schema-engine-debian-openssl-3.0.x")
            .to_string_lossy()
            .to_string();
        assert_eq!(
            env_value(&cmd, "PRISMA_SCHEMA_ENGINE_BINARY").as_deref(),
            Some(expected_engine.as_str())
        );

        let _ = fs::remove_dir_all(&runtime);
    }

    #[test]
    fn mask_dsn_prints_coordinates_without_the_password() {
        let masked = mask_dsn("postgresql://simmetricchat:hunter2@127.0.0.1:55432/simmetricchat?schema=public");
        assert!(!masked.contains("hunter2"), "password never printed: {masked}");
        assert!(masked.contains("127.0.0.1:55432"));
        assert!(masked.contains("db=simmetricchat"));
        assert!(masked.contains("user=simmetricchat"));
    }

    #[test]
    fn seed_script_is_the_compiled_prisma_seed() {
        let root = Path::new("runtime-server");
        assert_eq!(
            seed_script(root),
            root.join("dist").join("prisma").join("seed.js")
        );
    }

    #[test]
    fn seed_command_runs_the_compiled_seed_in_production_mode_when_present() {
        let runtime = temp_runtime("seed");
        assert!(
            seed_command(
                Path::new("simmetric-node"),
                &runtime,
                "postgresql://simmetricchat:secret@127.0.0.1:55432/simmetricchat",
                &runtime.join("bootstrap"),
            )
            .is_none(),
            "no seed.js means no seed command"
        );

        let seed_dir = runtime.join("dist").join("prisma");
        fs::create_dir_all(&seed_dir).unwrap();
        fs::write(seed_dir.join("seed.js"), b"// seed").unwrap();

        let dsn = "postgresql://simmetricchat:hunter2@127.0.0.1:55432/simmetricchat";
        let bootstrap = runtime.join("bootstrap");
        let cmd = seed_command(
            Path::new("simmetric-node"),
            &runtime,
            dsn,
            &bootstrap,
        )
        .expect("seed command");

        let argv: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().to_string())
            .collect();
        let expected_seed = seed_script(&runtime).to_string_lossy().to_string();
        assert!(
            argv.iter().any(|a| a.as_str() == expected_seed.as_str()),
            "runs the compiled seed: {argv:?}"
        );
        assert!(
            !argv.iter().any(|a| a.contains("hunter2")),
            "the secret never reaches argv"
        );
        assert_eq!(env_value(&cmd, "NODE_ENV").as_deref(), Some("production"));
        let bootstrap_str = bootstrap.to_string_lossy().to_string();
        assert_eq!(
            env_value(&cmd, "SIM_BOOTSTRAP_DIR").as_deref(),
            Some(bootstrap_str.as_str())
        );
        assert_eq!(env_value(&cmd, "DATABASE_URL").as_deref(), Some(dsn));
        let _ = fs::remove_dir_all(&runtime);
    }

    #[test]
    fn schema_engine_finds_the_windows_engine_binary() {
        let runtime = temp_runtime("windows");
        write_engine(&runtime, "schema-engine-windows.exe");

        let found = schema_engine(&runtime).expect("resolve").expect("one match");
        assert!(
            found.ends_with("schema-engine-windows.exe"),
            "resolved path ends with the Windows engine name: {}",
            found.display()
        );
        assert_eq!(
            found,
            runtime
                .join("prisma-engine")
                .join("schema-engine-windows.exe")
        );
        let _ = fs::remove_dir_all(&runtime);
    }

    #[test]
    fn schema_engine_finds_the_darwin_arm64_engine_binary() {
        let runtime = temp_runtime("darwin-arm64");
        write_engine(&runtime, "schema-engine-darwin-arm64");

        let found = schema_engine(&runtime).expect("resolve").expect("one match");
        assert!(
            found.ends_with("schema-engine-darwin-arm64"),
            "resolved path ends with the darwin arm64 engine name: {}",
            found.display()
        );
        assert_eq!(
            found,
            runtime
                .join("prisma-engine")
                .join("schema-engine-darwin-arm64")
        );
        let _ = fs::remove_dir_all(&runtime);
    }

    #[test]
    fn schema_engine_finds_the_darwin_x64_engine_binary() {
        let runtime = temp_runtime("darwin-x64");
        write_engine(&runtime, "schema-engine-darwin");

        let found = schema_engine(&runtime).expect("resolve").expect("one match");
        assert!(
            found.ends_with("schema-engine-darwin"),
            "resolved path ends with the darwin x64 engine name: {}",
            found.display()
        );
        assert_eq!(
            found,
            runtime
                .join("prisma-engine")
                .join("schema-engine-darwin")
        );
        let _ = fs::remove_dir_all(&runtime);
    }
}
