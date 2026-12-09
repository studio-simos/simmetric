// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Private PostgreSQL 19 lifecycle (TAURI-01/02/03, D-01, D-02, D-08).
//!
//! The desktop never adopts a system cluster (D-02). It runs the bundled jammy
//! PGDG binaries out of the staged layout
//! `usr/lib/postgresql/19/bin` + `usr/share/postgresql/19` (Pitfall 4),
//! with `LD_LIBRARY_PATH` pointing at the staged Fedora-missing sonames
//! (Pitfall 3). TCP loopback + `scram-sha-256` feeds Prisma through
//! `DATABASE_URL`; the local Unix socket with `trust` is used by `pg_isready`,
//! `psql` and the HNSW probe, so no admin tool ever receives the password
//! (research OQ6).

use std::ffi::{OsStr, OsString};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

/// PostgreSQL major shipped by the bundle.
pub const PG_MAJOR: &str = "19";
/// Superuser created by `initdb -U`.
pub const PG_SUPERUSER: &str = "simmetricchat";
/// Database the server connects to.
pub const PG_DATABASE: &str = "simmetricchat";

/// Location of the staged PostgreSQL tree inside `runtime/pg`.
#[derive(Debug, Clone)]
pub struct PgLayout {
    root: PathBuf,
}

impl PgLayout {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn bin_dir(&self) -> PathBuf {
        self.root.join("usr/lib/postgresql/19/bin")
    }

    pub fn share_dir(&self) -> PathBuf {
        self.root.join("usr/share/postgresql/19")
    }

    /// Staged Ubuntu jammy sonames Fedora 45 lacks (Pitfall 3).
    pub fn lib_dir(&self) -> PathBuf {
        self.root.join("usr/lib/x86_64-linux-gnu")
    }

    pub fn initdb(&self) -> PathBuf {
        self.bin_dir().join("initdb")
    }

    pub fn pg_ctl(&self) -> PathBuf {
        self.bin_dir().join("pg_ctl")
    }

    pub fn pg_isready(&self) -> PathBuf {
        self.bin_dir().join("pg_isready")
    }

    pub fn postgres(&self) -> PathBuf {
        self.bin_dir().join("postgres")
    }

    pub fn psql(&self) -> PathBuf {
        self.bin_dir().join("psql")
    }

    /// Every PG child is built through [`pg_command`] so it inherits the
    /// bundled library path.
    pub fn command(&self, exe: &Path, args: &[OsString]) -> Command {
        pg_command(self, exe, args)
    }
}

/// Failure while guarding or starting the bundled cluster.
#[derive(Debug)]
pub enum PgError {
    Io(io::Error),
    /// A data directory created by another major must never be migrated
    /// silently (D-02, TAURI-03).
    Mismatch {
        pgdata: PathBuf,
        found: String,
        expected: &'static str,
    },
}

impl std::fmt::Display for PgError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PgError::Io(err) => write!(f, "PostgreSQL I/O error: {err}"),
            PgError::Mismatch {
                pgdata,
                found,
                expected,
            } => write!(
                f,
                "{} is a PostgreSQL {} data directory, but this build ships PostgreSQL {}. \
                 Run the one-time dump/restore migration in docs/MIGRATION_SAFETY.md \
                 (\"PostgreSQL Major Upgrade\") before upgrading.",
                pgdata.display(),
                found,
                expected
            ),
        }
    }
}

impl std::error::Error for PgError {}

impl From<io::Error> for PgError {
    fn from(err: io::Error) -> Self {
        PgError::Io(err)
    }
}

fn os(value: impl AsRef<OsStr>) -> OsString {
    value.as_ref().to_owned()
}

/// Quote a value for PostgreSQL's `pg_ctl -o` option string.
///
/// `pg_ctl -o` hands its argument to the postmaster, which re-splits it with
/// `pg_split_opts`. A path containing whitespace would otherwise become extra
/// postmaster arguments (option injection), so quote it and escape `\` and `"`.
fn pg_ctl_quote(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for ch in value.chars() {
        match ch {
            '\\' | '"' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out.push('"');
    out
}

/// Read `<pgdata>/PG_VERSION`, returning `None` for a not-yet-initialised dir.
pub fn read_data_major(pgdata: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(pgdata.join("PG_VERSION")) {
        Ok(contents) => Ok(Some(contents.trim().to_string())),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err),
    }
}

/// Fail closed before any `initdb`/`pg_ctl` when `PG_VERSION` names another
/// major. An absent file is fine: `initdb` will create it.
pub fn check_major(pgdata: &Path) -> Result<(), PgError> {
    match read_data_major(pgdata)? {
        None => Ok(()),
        Some(found) if found == PG_MAJOR => Ok(()),
        Some(found) => Err(PgError::Mismatch {
            pgdata: pgdata.to_path_buf(),
            found,
            expected: PG_MAJOR,
        }),
    }
}

/// `initdb` arguments for a private cluster.
///
/// The superuser password arrives through a `0600 --pwfile` (never argv, never
/// a log), so no `postgres --single` step is needed and the password never
/// reaches `pg_hba.conf`.
pub fn initdb_args(
    pgdata: &Path,
    user: &str,
    share_dir: &Path,
    pwfile: &Path,
) -> Vec<OsString> {
    vec![
        os("-D"),
        os(pgdata),
        os("-U"),
        os(user),
        os("--auth-local=trust"),
        os("--auth-host=scram-sha-256"),
        os(format!("--pwfile={}", pwfile.display())),
        os("--encoding=UTF8"),
        os("--locale=C.UTF-8"),
        os("--no-instructions"),
        os("-L"),
        os(share_dir),
    ]
}

/// `pg_ctl start` arguments: loopback TCP plus a private Unix socket.
pub fn start_args(pgdata: &Path, port: u16, socket_dir: &Path) -> Vec<OsString> {
    let options = format!(
        "-c listen_addresses=127.0.0.1 -p {port} -c unix_socket_directories={}",
        pg_ctl_quote(&socket_dir.to_string_lossy())
    );
    vec![
        os("-D"),
        os(pgdata),
        os("-o"),
        os(options),
        os("-w"),
        os("-t"),
        os("60"),
        os("start"),
    ]
}

/// `pg_ctl stop` arguments (fast, wait up to 30 s).
pub fn stop_args(pgdata: &Path) -> Vec<OsString> {
    vec![
        os("-D"),
        os(pgdata),
        os("-m"),
        os("fast"),
        os("-w"),
        os("-t"),
        os("30"),
        os("stop"),
    ]
}

/// The only place the DSN is built (research OQ6).
///
/// `postgresql://simmetricchat:<encoded password>@127.0.0.1:<port>/simmetricchat?schema=public&sslmode=disable`
pub fn database_url(port: u16, password: &str) -> String {
    format!(
        "postgresql://{}:{}@127.0.0.1:{}/{}?schema=public&sslmode=disable",
        PG_SUPERUSER,
        percent_encode(password),
        port,
        PG_DATABASE
    )
}

fn percent_encode(value: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                out.push(byte as char)
            }
            _ => {
                out.push('%');
                out.push(HEX[(byte >> 4) as usize] as char);
                out.push(HEX[(byte & 0x0f) as usize] as char);
            }
        }
    }
    out
}

/// `LD_LIBRARY_PATH` for any child that loads a bundled binary: the staged
/// `usr/lib/x86_64-linux-gnu` prepended to any inherited value. Used by the
/// PG tools and by the Prisma schema engine (linked against OpenSSL 3, which
/// Fedora 45 no longer ships).
pub fn library_path(layout: &PgLayout) -> OsString {
    let lib_dir = layout.lib_dir();
    match std::env::var_os("LD_LIBRARY_PATH") {
        Some(existing) if !existing.is_empty() => std::env::join_paths([
            lib_dir.as_os_str(),
            existing.as_os_str(),
        ])
        .unwrap_or_else(|_| lib_dir.clone().into_os_string()),
        _ => lib_dir.into_os_string(),
    }
}

/// Build a PostgreSQL child command, always with `LD_LIBRARY_PATH` pointing at
/// the staged `usr/lib/x86_64-linux-gnu` (prepended to any inherited value).
pub fn pg_command(layout: &PgLayout, exe: &Path, args: &[OsString]) -> Command {
    let mut cmd = Command::new(exe);
    cmd.args(args);
    cmd.env("LD_LIBRARY_PATH", library_path(layout));
    cmd
}

/// Spawn `pg_ctl ... start`. The returned child is the `pg_ctl` wrapper; wait
/// for it to exit before polling [`wait_ready`].
pub fn start_pg(
    layout: &PgLayout,
    pgdata: &Path,
    port: u16,
    socket_dir: &Path,
    log_file: &Path,
) -> io::Result<Child> {
    fs::create_dir_all(socket_dir)?;
    if let Some(parent) = log_file.parent() {
        fs::create_dir_all(parent)?;
    }
    let log = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_file)?;

    let mut args = start_args(pgdata, port, socket_dir);
    // Put `-l <log>` before the trailing `start` verb so the server log has a
    // stable location, then send pg_ctl's own diagnostics there too.
    if let Some(verb) = args.pop() {
        args.push(os("-l"));
        args.push(os(log_file));
        args.push(verb);
    }
    let mut cmd = pg_command(layout, &layout.pg_ctl(), &args);
    cmd.stdout(Stdio::from(log.try_clone()?));
    cmd.stderr(Stdio::from(log));
    cmd.spawn()
}

/// `pg_isready` arguments for server readiness.
///
/// The probe targets the `postgres` maintenance database, which `initdb`
/// always creates. Probing the application database would fail on a fresh
/// cluster (it is created afterwards by [`ensure_database`]) even though the
/// server is healthy.
pub fn readiness_args(socket_dir: &Path, port: u16) -> Vec<OsString> {
    vec![
        os("-h"),
        os(socket_dir),
        os("-p"),
        os(port.to_string()),
        os("-U"),
        os(PG_SUPERUSER),
        os("-d"),
        os("postgres"),
    ]
}

/// Poll `pg_isready` over the trust Unix socket every 250 ms.
pub fn wait_ready(
    layout: &PgLayout,
    socket_dir: &Path,
    port: u16,
    timeout: Duration,
) -> io::Result<()> {
    let start = Instant::now();
    let mut last = String::new();
    while start.elapsed() < timeout {
        let args = readiness_args(socket_dir, port);
        match pg_command(layout, &layout.pg_isready(), &args).output() {
            Ok(out) if out.status.success() => return Ok(()),
            Ok(out) => {
                last = String::from_utf8_lossy(&out.stderr).trim().to_string();
                if last.is_empty() {
                    last = String::from_utf8_lossy(&out.stdout).trim().to_string();
                }
            }
            Err(err) => last = err.to_string(),
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    Err(io::Error::new(
        io::ErrorKind::TimedOut,
        format!(
            "PostgreSQL did not become ready on socket {} port {} within {}s. \
             Last pg_isready result: {}",
            socket_dir.display(),
            port,
            timeout.as_secs(),
            if last.is_empty() { "no output" } else { &last }
        ),
    ))
}

/// Create the application database if `initdb` did not.
///
/// `initdb` creates `postgres`, `template0` and `template1` only; the DSN
/// targets `simmetricchat`, so the first boot must create it (the Docker
/// entrypoint does the same with `createdb`). Runs over the trust Unix socket,
/// never with a password.
pub fn ensure_database(layout: &PgLayout, socket_dir: &Path, port: u16) -> io::Result<()> {
    let check = vec![
        os("-h"),
        os(socket_dir),
        os("-p"),
        os(port.to_string()),
        os("-U"),
        os(PG_SUPERUSER),
        os("-d"),
        os("postgres"),
        os("-tAc"),
        os(format!(
            "SELECT 1 FROM pg_database WHERE datname = '{PG_DATABASE}'"
        )),
    ];
    let out = pg_command(layout, &layout.psql(), &check).output()?;
    if !out.status.success() {
        return Err(io::Error::other(format!(
            "psql could not query pg_database: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    if String::from_utf8_lossy(&out.stdout).trim() == "1" {
        return Ok(());
    }

    let create = vec![
        os("-h"),
        os(socket_dir),
        os("-p"),
        os(port.to_string()),
        os("-U"),
        os(PG_SUPERUSER),
        os("-d"),
        os("postgres"),
        os("-v"),
        os("ON_ERROR_STOP=1"),
        os("-c"),
        os(format!("CREATE DATABASE {PG_DATABASE}")),
    ];
    let out = pg_command(layout, &layout.psql(), &create).output()?;
    if !out.status.success() {
        return Err(io::Error::other(format!(
            "could not create the {PG_DATABASE} database: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout() -> PgLayout {
        PgLayout::new("/opt/simmetric/runtime/pg")
    }

    fn args_strings(args: &[OsString]) -> Vec<String> {
        args.iter()
            .map(|a| a.to_string_lossy().to_string())
            .collect()
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "simmetric-chat-pg-{name}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn check_major_accepts_19_and_an_absent_file() {
        let dir = temp_dir("major-ok");
        assert!(check_major(&dir).is_ok(), "absent PG_VERSION is fine");
        fs::write(dir.join("PG_VERSION"), "19\n").unwrap();
        assert!(check_major(&dir).is_ok());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_major_rejects_18_with_an_actionable_message() {
        let dir = temp_dir("major-bad");
        fs::write(dir.join("PG_VERSION"), "18\n").unwrap();
        let err = check_major(&dir).expect_err("18 must be rejected");
        let message = err.to_string();
        assert!(message.contains("18"), "message names found major: {message}");
        assert!(message.contains("19"), "message names expected major: {message}");
        assert!(
            message.contains("MIGRATION_SAFETY"),
            "message points at the runbook: {message}"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn initdb_args_keep_share_and_pwfile_and_never_the_password() {
        let args = initdb_args(
            Path::new("/data/pgdata"),
            PG_SUPERUSER,
            Path::new("/runtime/usr/share/postgresql/19"),
            Path::new("/data/.pg-init-pw"),
        );
        let joined = args_strings(&args).join(" ");
        assert!(joined.contains("-L /runtime/usr/share/postgresql/19"));
        assert!(joined.contains("--pwfile=/data/.pg-init-pw"));
        assert!(joined.contains("--auth-local=trust"));
        assert!(joined.contains("--auth-host=scram-sha-256"));
        assert!(!joined.contains("hunter2"), "no password in argv");
    }

    #[test]
    fn readiness_probes_the_postgres_database_not_the_app_database() {
        // A fresh cluster has no `simmetricchat` database yet; probing it makes
        // pg_isready fail on a healthy server (observed on the AppImage).
        let joined =
            args_strings(&readiness_args(Path::new("/data/pgdata/sock"), 55432)).join(" ");
        assert!(joined.contains("-d postgres"), "{joined}");
        // The role is also named simmetricchat; assert the -d pair, not the name.
        assert!(!joined.contains("-d simmetricchat"), "{joined}");
        assert!(joined.contains("-h /data/pgdata/sock"), "{joined}");
        assert!(joined.contains("-p 55432"), "{joined}");
    }

    #[test]
    fn start_args_bind_only_loopback() {
        let args = start_args(Path::new("/data/pgdata"), 55432, Path::new("/data/pgdata/sock"));
        let joined = args_strings(&args).join(" ");
        assert!(joined.contains("listen_addresses=127.0.0.1"));
        assert!(joined.contains("-p 55432"));
        assert!(
            joined.contains("unix_socket_directories=\"/data/pgdata/sock\""),
            "socket dir is quoted: {joined}"
        );
        assert!(!joined.contains("0.0.0.0"));
    }

    #[test]
    fn start_args_quote_a_socket_dir_with_spaces_or_quotes() {
        let args = start_args(
            Path::new("/data/pgdata"),
            55432,
            Path::new("/home/a b/pa\"th\\sock"),
        );
        let joined = args_strings(&args).join(" ");
        // The whole path stays one postmaster argument: quotes escaped.
        assert!(
            joined.contains("unix_socket_directories=\"/home/a b/pa\\\"th\\\\sock\""),
            "quoted and escaped: {joined}"
        );
    }

    #[test]
    fn stop_args_are_fast_and_bounded() {
        let args = args_strings(&stop_args(Path::new("/data/pgdata")));
        assert_eq!(args.last().map(String::as_str), Some("stop"));
        assert!(args.contains(&"fast".to_string()));
        assert!(args.contains(&"30".to_string()));
    }

    #[test]
    fn database_url_percent_encodes_the_password() {
        let url = database_url(5433, "a@b/c");
        assert!(url.starts_with("postgresql://simmetricchat:"));
        assert!(url.contains("a%40b%2Fc"), "password is encoded: {url}");
        assert!(!url.contains("a@b/c"), "raw password never appears: {url}");
        assert!(url.contains("@127.0.0.1:5433/simmetricchat"));
        assert!(url.contains("schema=public"));
        assert!(url.contains("sslmode=disable"));
    }

    #[test]
    fn pg_command_sets_ld_library_path_for_every_binary() {
        let layout = layout();
        let expected = layout.lib_dir().to_string_lossy().to_string();
        for exe in [
            layout.initdb(),
            layout.pg_ctl(),
            layout.pg_isready(),
            layout.postgres(),
            layout.psql(),
        ] {
            let cmd = pg_command(&layout, &exe, &[]);
            let mut found = false;
            for (key, value) in cmd.get_envs() {
                if key == "LD_LIBRARY_PATH" {
                    let value = value.expect("LD_LIBRARY_PATH has a value");
                    assert!(
                        value.to_string_lossy().starts_with(&expected),
                        "{} starts with the staged lib dir",
                        value.to_string_lossy()
                    );
                    found = true;
                }
            }
            assert!(found, "LD_LIBRARY_PATH set for {}", exe.display());
        }
    }
}
