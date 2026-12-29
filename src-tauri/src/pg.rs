// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Private PostgreSQL 19 lifecycle (TAURI-01/02/03, D-01, D-02, D-05, D-06, D-08).
//!
//! The desktop never adopts a system cluster (D-02). On Linux it runs the
//! bundled jammy PGDG binaries out of the staged layout
//! `usr/lib/postgresql/19/bin` + `usr/share/postgresql/19` (Pitfall 4),
//! with `LD_LIBRARY_PATH` pointing at the staged Fedora-missing sonames
//! (Pitfall 3); TCP loopback + `scram-sha-256` feeds Prisma through
//! `DATABASE_URL` and the local Unix socket with `trust` is used by
//! `pg_isready`, `psql` and the HNSW probe, so no admin tool ever receives the
//! password (research OQ6).
//!
//! Windows has no Unix socket: it uses the EDB layout
//! `bin`/`share`/`lib` under the runtime root, binds `127.0.0.1` only, uses
//! `scram-sha-256` for local and host connections with the builtin locale
//! provider, and passes `PGPASSWORD` through the child environment (D-06).

use std::ffi::{OsStr, OsString};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::platform::{self, TargetOs};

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

    pub fn bin_dir_for(&self, os: TargetOs) -> PathBuf {
        match os {
            TargetOs::Linux => self.root.join("usr/lib/postgresql/19/bin"),
            TargetOs::Windows => self.root.join("bin"),
            TargetOs::MacOs => self.root.join("bin"),
        }
    }

    pub fn share_dir_for(&self, os: TargetOs) -> PathBuf {
        match os {
            TargetOs::Linux => self.root.join("usr/share/postgresql/19"),
            TargetOs::Windows => self.root.join("share"),
            TargetOs::MacOs => self.root.join("share/postgresql"),
        }
    }

    /// Staged Ubuntu jammy sonames Fedora 45 lacks (Pitfall 3); the Windows
    /// layout keeps the bundled DLLs in `lib` under the runtime root.
    pub fn lib_dir_for(&self, os: TargetOs) -> PathBuf {
        match os {
            TargetOs::Linux => self.root.join("usr/lib/x86_64-linux-gnu"),
            TargetOs::Windows => self.root.join("lib"),
            TargetOs::MacOs => self.root.join("lib"),
        }
    }

    pub fn bin_dir(&self) -> PathBuf {
        self.bin_dir_for(TargetOs::current())
    }

    pub fn share_dir(&self) -> PathBuf {
        self.share_dir_for(TargetOs::current())
    }

    pub fn lib_dir(&self) -> PathBuf {
        self.lib_dir_for(TargetOs::current())
    }

    /// Resolve a PostgreSQL executable for `os` (`.exe` on Windows).
    pub fn exe_for(&self, os: TargetOs, name: &str) -> PathBuf {
        self.bin_dir_for(os)
            .join(platform::exe_name_for(os, name))
    }

    pub fn initdb(&self) -> PathBuf {
        self.exe_for(TargetOs::current(), "initdb")
    }

    pub fn pg_ctl(&self) -> PathBuf {
        self.exe_for(TargetOs::current(), "pg_ctl")
    }

    pub fn pg_isready(&self) -> PathBuf {
        self.exe_for(TargetOs::current(), "pg_isready")
    }

    pub fn postgres(&self) -> PathBuf {
        self.exe_for(TargetOs::current(), "postgres")
    }

    pub fn psql(&self) -> PathBuf {
        self.exe_for(TargetOs::current(), "psql")
    }

    /// Every PG child is built through [`pg_command`] so it inherits the
    /// bundled library path (Linux) or the staged `bin` directory on `PATH`
    /// (Windows).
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
    /// The escalation ladder ran out: the cluster survived a fast stop, an
    /// immediate stop and SIGKILL. Stopping is best-effort, but the caller must
    /// record a loud error rather than leave an orphan silently (TAURI-03).
    StillRunning { pgdata: PathBuf },
    /// The cluster's `pg_hba.conf` grants `trust` authentication; Windows
    /// must use `scram-sha-256` for every connection (D-06, T-284-07).
    InsecureAuth { pg_hba: PathBuf, line: String },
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
                 This build will not migrate it. Run the one-time dump/restore migration in \
                 docs/MIGRATION_SAFETY.md (\"PostgreSQL Major Upgrade\") before upgrading.",
                pgdata.display(),
                found,
                expected
            ),
            PgError::StillRunning { pgdata } => write!(
                f,
                "PostgreSQL at {} survived a fast stop, an immediate stop and SIGKILL. \
                 The postmaster is still alive; kill it manually (see logs/postgres.log) \
                 before starting Simmetric Chat again.",
                pgdata.display()
            ),
            PgError::InsecureAuth { pg_hba, line } => write!(
                f,
                "Refusing to start PostgreSQL: {} grants trust authentication ({line}). \
                 Windows clusters must use scram-sha-256 for both local and host connections.",
                pg_hba.display()
            ),
        }
    }
}

/// Which rung of the stop ladder finally made the cluster exit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopOutcome {
    /// `pg_ctl stop -m fast -w -t 30` succeeded.
    Fast,
    /// `pg_ctl stop -m immediate -w -t 30` succeeded.
    Immediate,
    /// Both `pg_ctl` modes failed; SIGKILL to the postmaster PID succeeded.
    Killed,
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

/// `initdb` arguments for a private cluster on `target`.
///
/// The superuser password arrives through a `0600 --pwfile` (never argv, never
/// a log), so no `postgres --single` step is needed and the password never
/// reaches `pg_hba.conf`. Linux keeps the Unix-socket `trust` local line;
/// Windows has no Unix socket, so both local and host use `scram-sha-256` and
/// the builtin locale provider avoids glibc-only locale names (D-06, Pitfall 1).
pub fn initdb_args_for(
    target: TargetOs,
    pgdata: &Path,
    user: &str,
    share_dir: &Path,
    pwfile: &Path,
) -> Vec<OsString> {
    let auth_local = match target {
        TargetOs::Linux | TargetOs::MacOs => "--auth-local=trust",
        TargetOs::Windows => "--auth-local=scram-sha-256",
    };
    let mut args = vec![
        os("-D"),
        os(pgdata),
        os("-U"),
        os(user),
        os(auth_local),
        os("--auth-host=scram-sha-256"),
        os(format!("--pwfile={}", pwfile.display())),
        os("--encoding=UTF8"),
    ];
    match target {
        TargetOs::Linux => args.push(os("--locale=C.UTF-8")),
        TargetOs::Windows | TargetOs::MacOs => {
            args.push(os("--locale-provider=builtin"));
            args.push(os("--builtin-locale=C.UTF-8"));
        }
    }
    args.push(os("--no-instructions"));
    args.push(os("-L"));
    args.push(os(share_dir));
    args
}

/// `initdb` arguments for the host OS.
pub fn initdb_args(
    pgdata: &Path,
    user: &str,
    share_dir: &Path,
    pwfile: &Path,
) -> Vec<OsString> {
    initdb_args_for(TargetOs::current(), pgdata, user, share_dir, pwfile)
}

/// Maximum length of a Unix socket path on macOS: `sun_path` is 104 bytes
/// including the terminating NUL (Linux is slightly larger, so macOS is the
/// conservative bound for both).
pub const UNIX_SOCKET_PATH_MAX_BYTES: usize = 103;

/// Maximum socket-directory length for `port`: PostgreSQL appends
/// `/.s.PGSQL.<port>` to the directory, and the resulting path must fit
/// [`UNIX_SOCKET_PATH_MAX_BYTES`].
pub fn max_socket_dir_len(port: u16) -> usize {
    let socket_file = format!("/.s.PGSQL.{port}");
    UNIX_SOCKET_PATH_MAX_BYTES.saturating_sub(socket_file.len())
}

/// Fail closed before `pg_ctl start` when the socket directory leaves no room
/// for PostgreSQL's `/.s.PGSQL.<port>` socket file.
pub fn check_socket_dir_len(port: u16, socket_dir: &Path) -> Result<(), String> {
    let max = max_socket_dir_len(port);
    let actual = socket_dir.to_string_lossy().len();
    if actual > max {
        return Err(format!(
            "the PostgreSQL Unix socket directory path is too long ({actual} > {max} bytes for \
             port {port}): {}. Use a shorter data directory path (for example under /tmp).",
            socket_dir.display()
        ));
    }
    Ok(())
}

/// `pg_ctl start` arguments for `target`: loopback TCP only.
///
/// Linux adds a private Unix socket directory; Windows has no Unix sockets, so
/// its `-o` string carries only `listen_addresses=127.0.0.1` and the port (D-06).
pub fn start_args_for(
    target: TargetOs,
    pgdata: &Path,
    port: u16,
    socket_dir: &Path,
) -> Vec<OsString> {
    let options = match target {
        TargetOs::Linux | TargetOs::MacOs => format!(
            "-c listen_addresses=127.0.0.1 -p {port} -c unix_socket_directories={}",
            pg_ctl_quote(&socket_dir.to_string_lossy())
        ),
        TargetOs::Windows => format!("-c listen_addresses=127.0.0.1 -p {port}"),
    };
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

/// `pg_ctl start` arguments for the host OS.
pub fn start_args(pgdata: &Path, port: u16, socket_dir: &Path) -> Vec<OsString> {
    start_args_for(TargetOs::current(), pgdata, port, socket_dir)
}

/// `pg_ctl stop` arguments with an explicit shutdown mode, waiting up to 30 s.
fn stop_mode_args(pgdata: &Path, mode: &str) -> Vec<OsString> {
    vec![
        os("-D"),
        os(pgdata),
        os("-m"),
        os(mode),
        os("-w"),
        os("-t"),
        os("30"),
        os("stop"),
    ]
}

/// `pg_ctl stop` arguments (fast, wait up to 30 s): the first rung.
pub fn stop_args(pgdata: &Path) -> Vec<OsString> {
    stop_mode_args(pgdata, "fast")
}

/// `pg_ctl stop -m immediate` arguments (wait up to 30 s): the second rung.
pub fn immediate_stop_args(pgdata: &Path) -> Vec<OsString> {
    stop_mode_args(pgdata, "immediate")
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
    library_path_for(layout, TargetOs::current())
}

/// `LD_LIBRARY_PATH` for a child targeting `target`: the staged lib directory
/// of that OS prepended to any inherited value. `pg_command_for(Linux, ...)`
/// must resolve the LINUX lib dir even when the host is macOS/Windows.
pub fn library_path_for(layout: &PgLayout, target: TargetOs) -> OsString {
    library_path_from(
        &layout.lib_dir_for(target),
        std::env::var_os("LD_LIBRARY_PATH").as_deref(),
    )
}

/// Pure `LD_LIBRARY_PATH` composition: prepend `lib_dir` to the inherited value
/// without `join_paths`' per-entry validation. An inherited multi-entry value
/// like `/usr/lib:/opt/lib` must be preserved, not silently dropped (WR-09).
pub fn library_path_from(lib_dir: &Path, inherited: Option<&OsStr>) -> OsString {
    search_path_env_value(TargetOs::Linux, lib_dir, inherited)
}

/// Join a directory with an inherited search-path value for `target`.
///
/// Windows separates `PATH` entries with `;`; Linux separates the library path
/// composition with `:`. An absent or empty inherited value collapses to `dir`.
pub fn search_path_env_value(
    target: TargetOs,
    dir: &Path,
    inherited: Option<&OsStr>,
) -> OsString {
    let separator = match target {
        TargetOs::Windows => ";",
        TargetOs::Linux | TargetOs::MacOs => ":",
    };
    match inherited {
        Some(existing) if !existing.is_empty() => {
            let mut out = dir.as_os_str().to_os_string();
            out.push(separator);
            out.push(existing);
            out
        }
        _ => dir.as_os_str().to_os_string(),
    }
}

/// Build a PostgreSQL child command for `target`.
///
/// Linux prepends the staged soname directory through `LD_LIBRARY_PATH`
/// (composition unchanged); Windows prepends the staged `bin` directory to
/// `PATH` so the bundled DLLs resolve, and never sets `LD_LIBRARY_PATH` (D-06).
pub fn pg_command_for(
    target: TargetOs,
    layout: &PgLayout,
    exe: &Path,
    args: &[OsString],
) -> Command {
    let mut cmd = Command::new(exe);
    cmd.args(args);
    match target {
        TargetOs::Linux => {
            cmd.env("LD_LIBRARY_PATH", library_path_for(layout, TargetOs::Linux));
        }
        TargetOs::Windows => {
            let inherited = std::env::var_os("PATH");
            cmd.env(
                "PATH",
                search_path_env_value(target, &layout.bin_dir_for(target), inherited.as_deref()),
            );
        }
        // macOS resolves the staged dylibs through the EDB rpath
        // (`@loader_path/../lib`); dyld ignores LD_LIBRARY_PATH.
        TargetOs::MacOs => {}
    }
    cmd
}

/// Build a PostgreSQL child command for the host OS.
pub fn pg_command(layout: &PgLayout, exe: &Path, args: &[OsString]) -> Command {
    pg_command_for(TargetOs::current(), layout, exe, args)
}

/// How `start_pg` wires `pg_ctl`'s stdout/stderr relative to `-l <log_file>`.
///
/// Linux lets our handles and `pg_ctl` append to the same log file. Windows
/// must leave `pg_ctl` detached (T-284 smoke): `pg_ctl` launches the postmaster
/// through `CMD.EXE` with a `>> log_file` redirection, and any concurrent write
/// handle on that file fails the redirection with ERROR_SHARING_VIOLATION.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PgCtlLogStdio {
    /// Open the log here and pass it as `pg_ctl`'s stdout/stderr.
    AppendToLog,
    /// Do not open the log here; `-l` alone owns the file.
    Detached,
}

/// `pg_ctl` stdio mode for `target`.
pub fn log_stdio_for(target: TargetOs) -> PgCtlLogStdio {
    match target {
        TargetOs::Linux | TargetOs::MacOs => PgCtlLogStdio::AppendToLog,
        TargetOs::Windows => PgCtlLogStdio::Detached,
    }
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
    // Windows binds TCP loopback only (D-06): there is no Unix socket
    // directory to create and `start_args_for` omits unix_socket_directories.
    if matches!(TargetOs::current(), TargetOs::Linux | TargetOs::MacOs) {
        check_socket_dir_len(port, socket_dir)
            .map_err(|message| io::Error::new(io::ErrorKind::InvalidInput, message))?;
        fs::create_dir_all(socket_dir)?;
    }
    if let Some(parent) = log_file.parent() {
        fs::create_dir_all(parent)?;
    }

    let mut args = start_args(pgdata, port, socket_dir);
    // Put `-l <log>` before the trailing `start` verb so the server log has a
    // stable location.
    if let Some(verb) = args.pop() {
        args.push(os("-l"));
        args.push(os(log_file));
        args.push(verb);
    }
    let mut cmd = pg_command(layout, &layout.pg_ctl(), &args);
    match log_stdio_for(TargetOs::current()) {
        PgCtlLogStdio::AppendToLog => {
            // Linux: send pg_ctl's own diagnostics to the same log file.
            let log = fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(log_file)?;
            cmd.stdout(Stdio::from(log.try_clone()?));
            cmd.stderr(Stdio::from(log));
        }
        PgCtlLogStdio::Detached => {
            // Windows: pg_ctl launches the postmaster through CMD.EXE with a
            // `>> log_file` redirection. Any write handle this process holds on
            // the log — open here or inherited as pg_ctl's stdio — makes that
            // redirection fail with ERROR_SHARING_VIOLATION ("The process
            // cannot access the file because it is being used by another
            // process"), so pg_ctl must be the only opener: do not create the
            // file here and send pg_ctl's own diagnostics to NUL.
            cmd.stdout(Stdio::null());
            cmd.stderr(Stdio::null());
        }
    }
    cmd.spawn()
}

/// Connection host for `target`: the private Unix socket directory on Linux,
/// loopback TCP on Windows (D-06).
pub fn connection_host_for(target: TargetOs, socket_dir: &Path) -> OsString {
    match target {
        TargetOs::Linux | TargetOs::MacOs => socket_dir.as_os_str().to_os_string(),
        TargetOs::Windows => OsString::from("127.0.0.1"),
    }
}

/// `pg_isready` arguments for server readiness on `target`.
///
/// The probe targets the `postgres` maintenance database, which `initdb`
/// always creates. Probing the application database would fail on a fresh
/// cluster (it is created afterwards by [`ensure_database`]) even though the
/// server is healthy.
pub fn readiness_args_for(target: TargetOs, socket_dir: &Path, port: u16) -> Vec<OsString> {
    vec![
        os("-h"),
        connection_host_for(target, socket_dir),
        os("-p"),
        os(port.to_string()),
        os("-U"),
        os(PG_SUPERUSER),
        os("-d"),
        os("postgres"),
    ]
}

/// `pg_isready` arguments for the host OS.
pub fn readiness_args(socket_dir: &Path, port: u16) -> Vec<OsString> {
    readiness_args_for(TargetOs::current(), socket_dir, port)
}

/// Poll `pg_isready` over the trust Unix socket (Linux) or loopback TCP
/// (Windows) every 250 ms.
pub fn wait_ready(
    layout: &PgLayout,
    socket_dir: &Path,
    port: u16,
    timeout: Duration,
) -> io::Result<()> {
    let target = TargetOs::current();
    let start = Instant::now();
    let mut last = String::new();
    while start.elapsed() < timeout {
        let args = readiness_args_for(target, socket_dir, port);
        match pg_command_for(target, layout, &layout.pg_isready(), &args).output() {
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
    let host = connection_host_for(target, socket_dir);
    Err(io::Error::new(
        io::ErrorKind::TimedOut,
        format!(
            "PostgreSQL did not become ready on {} port {} within {}s. \
             Last pg_isready result: {}",
            host.to_string_lossy(),
            port,
            timeout.as_secs(),
            if last.is_empty() { "no output" } else { &last }
        ),
    ))
}

/// `psql` connection arguments for `target`, with `extra` appended after the
/// database selection.
pub fn psql_connection_args_for(
    target: TargetOs,
    socket_dir: &Path,
    port: u16,
    extra: &[OsString],
) -> Vec<OsString> {
    let mut args = vec![
        os("-h"),
        connection_host_for(target, socket_dir),
        os("-p"),
        os(port.to_string()),
        os("-U"),
        os(PG_SUPERUSER),
        os("-d"),
        os("postgres"),
    ];
    args.extend_from_slice(extra);
    args
}

/// Build a `psql` child for `target`.
///
/// On Windows the superuser password travels through `PGPASSWORD` in the
/// process environment, never argv (D-06, T-284-10).
pub fn psql_command_for(
    target: TargetOs,
    layout: &PgLayout,
    socket_dir: &Path,
    port: u16,
    extra: &[OsString],
    password: &str,
) -> Command {
    let args = psql_connection_args_for(target, socket_dir, port, extra);
    let exe = layout.exe_for(target, "psql");
    let mut cmd = pg_command_for(target, layout, &exe, &args);
    if target == TargetOs::Windows {
        cmd.env("PGPASSWORD", password);
    }
    cmd
}

/// Create the application database if `initdb` did not.
///
/// `initdb` creates `postgres`, `template0` and `template1` only; the DSN
/// targets `simmetricchat`, so the first boot must create it (the Docker
/// entrypoint does the same with `createdb`). Linux runs over the trust Unix
/// socket; Windows connects to loopback TCP and receives the superuser password
/// through `PGPASSWORD` in the environment (D-06).
pub fn ensure_database(
    layout: &PgLayout,
    socket_dir: &Path,
    port: u16,
    password: &str,
) -> io::Result<()> {
    let target = TargetOs::current();
    let check_extra = vec![
        os("-tAc"),
        os(format!(
            "SELECT 1 FROM pg_database WHERE datname = '{PG_DATABASE}'"
        )),
    ];
    let out = psql_command_for(
        target,
        layout,
        socket_dir,
        port,
        &check_extra,
        password,
    )
    .output()?;
    if !out.status.success() {
        return Err(io::Error::other(format!(
            "psql could not query pg_database: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    if String::from_utf8_lossy(&out.stdout).trim() == "1" {
        return Ok(());
    }

    let create_extra = vec![
        os("-v"),
        os("ON_ERROR_STOP=1"),
        os("-c"),
        os(format!("CREATE DATABASE {PG_DATABASE}")),
    ];
    let out = psql_command_for(
        target,
        layout,
        socket_dir,
        port,
        &create_extra,
        password,
    )
    .output()?;
    if !out.status.success() {
        return Err(io::Error::other(format!(
            "could not create the {PG_DATABASE} database: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(())
}

/* ───────────────────────────── stop escalation ───────────────────────── */

/// Read the postmaster PID from `<pgdata>/postmaster.pid` (its first line).
///
/// Returns `None` when the file is absent, malformed, or names a non-positive
/// PID — for example when a failed `pg_ctl` already removed it. A negative PID
/// must never reach `libc::kill`, where `-1` signals every process the user
/// can reach (WR-01). The caller then cannot SIGKILL and must report the
/// surviving process instead.
pub fn postmaster_pid(pgdata: &Path) -> Option<i32> {
    fs::read_to_string(pgdata.join("postmaster.pid"))
        .ok()
        .and_then(|raw| raw.lines().next()?.trim().parse::<i32>().ok())
        .filter(|pid| *pid > 0)
}

#[cfg(unix)]
fn process_alive(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    // Signal 0 performs the permission/existence check without delivering a
    // signal. EPERM means the process exists but belongs to another user.
    unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

/// True when a process name is exactly `postgres` after trimming trailing NUL
/// bytes and whitespace. Pure so the macOS `libc::proc_name` comparison is
/// testable on any host.
fn is_postgres_process_name(name: &str) -> bool {
    name.trim_end_matches(|ch: char| ch == '\0' || ch.is_whitespace()) == "postgres"
}

/// True when `pid` is a live Postgres process on Unix without macOS.
///
/// PID reuse means a stale `postmaster.pid` can name an unrelated same-user
/// process; only SIGKILL a PID whose `/proc/<pid>/comm` is `postgres`
/// (WR-01, parity with the Windows image-name check). An unreadable `/proc`
/// fails closed.
#[cfg(all(unix, not(target_os = "macos")))]
fn process_is_postgres(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    match fs::read_to_string(format!("/proc/{pid}/comm")) {
        Ok(comm) => is_postgres_process_name(&comm),
        Err(_) => false,
    }
}

/// True when `pid` is a live Postgres process on macOS.
///
/// macOS has no `/proc`; `libc::proc_name` reads the BSD process name (truncated
/// to 31 bytes, which `postgres` fits). Any read failure fails closed so
/// `terminate_started_postmaster` never SIGKILLs an unidentified PID.
#[cfg(target_os = "macos")]
fn process_is_postgres(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    let mut buffer = [0u8; 64];
    let len = unsafe {
        libc::proc_name(
            pid as libc::pid_t,
            buffer.as_mut_ptr() as *mut libc::c_void,
            buffer.len() as u32,
        )
    };
    if len <= 0 {
        return false;
    }
    let end = (len as usize).min(buffer.len());
    is_postgres_process_name(&String::from_utf8_lossy(&buffer[..end]))
}

#[cfg(windows)]
fn process_alive(pid: i32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    if pid <= 0 {
        return false;
    }
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid as u32) };
    if handle.is_null() {
        // A failed OpenProcess (exited process or access denied) is not alive.
        return false;
    }
    let mut code: u32 = 0;
    let ok = unsafe { GetExitCodeProcess(handle, &mut code) };
    unsafe {
        CloseHandle(handle);
    }
    ok != 0 && code == STILL_ACTIVE as u32
}

/// True when `pid` is still a live `postgres.exe` process.
///
/// Windows reuses PIDs, so a stale `postmaster.pid` after a hard-killed cluster
/// can name an unrelated process; never `TerminateProcess` it (CR-01).
#[cfg(windows)]
fn process_is_postgres(pid: i32) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    if pid <= 0 {
        return false;
    }
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid as u32) };
    if handle.is_null() {
        return false;
    }
    let mut buffer = [0u16; 260];
    let mut size = buffer.len() as u32;
    let ok = unsafe {
        QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, buffer.as_mut_ptr(), &mut size)
    };
    unsafe {
        CloseHandle(handle);
    }
    if ok == 0 || size == 0 {
        return false;
    }
    let path = String::from_utf16_lossy(&buffer[..size as usize]);
    let name = path.rsplit(['\\', '/']).next().unwrap_or(&path);
    name.eq_ignore_ascii_case("postgres.exe")
}

/// Terminate `pid`: SIGKILL on Unix, `TerminateProcess` on Windows (D-06).
#[cfg(unix)]
fn kill_process(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) == 0 }
}

#[cfg(windows)]
fn kill_process(pid: i32) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, TerminateProcess, PROCESS_TERMINATE,
    };
    if pid <= 0 {
        return false;
    }
    let handle = unsafe { OpenProcess(PROCESS_TERMINATE, 0, pid as u32) };
    if handle.is_null() {
        return false;
    }
    let ok = unsafe { TerminateProcess(handle, 1) };
    unsafe {
        CloseHandle(handle);
    }
    ok != 0
}

/// Best-effort cleanup after a `pg_ctl start` failure: if a postmaster was
/// already spawned for `pgdata` (for example before the Job Object assignment
/// failed, WR-02), terminate it so it cannot outlive the shell. On every OS
/// the recorded PID must be positive and still belong to Postgres
/// (`postgres.exe` on Windows, `postgres` in `/proc/<pid>/comm` on Unix) so a
/// stale or recycled PID is never killed (CR-01, WR-01). Returns `true` when
/// a live postmaster was terminated.
pub fn terminate_started_postmaster(pgdata: &Path) -> bool {
    let Some(pid) = postmaster_pid(pgdata) else {
        return false;
    };
    if !process_alive(pid) || !process_is_postgres(pid) {
        return false;
    }
    let _ = kill_process(pid);
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if !process_alive(pid) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    false
}

/* ───────────────────────────── auth guard ────────────────────────────── */

/// Return the first `pg_hba.conf` rule line granting `trust` authentication.
///
/// Comments (whole-line and trailing) are ignored; matching is on the
/// whitespace-delimited token so `trust` cannot hide inside a rule.
pub fn pg_hba_trust_line(contents: &str) -> Option<&str> {
    contents.lines().find(|line| {
        let rule = line.split('#').next().unwrap_or("").trim();
        if rule.is_empty() {
            return false;
        }
        rule.split_whitespace()
            .any(|token| token.eq_ignore_ascii_case("trust"))
    })
}

/// Fail closed when a cluster's `pg_hba.conf` contains a `trust` rule (D-06).
///
/// Called after `initdb` on Windows, where every connection must use
/// `scram-sha-256`; an absent or unreadable file is an error.
pub fn check_pg_hba_no_trust(pgdata: &Path) -> Result<(), PgError> {
    let pg_hba = pgdata.join("pg_hba.conf");
    let contents = fs::read_to_string(&pg_hba)?;
    if let Some(line) = pg_hba_trust_line(&contents) {
        return Err(PgError::InsecureAuth {
            pg_hba,
            line: line.trim().to_string(),
        });
    }
    Ok(())
}

/// Run the stop ladder, returning the first rung that made PostgreSQL exit.
///
/// Each closure must return `true` only when the cluster is confirmed gone, so
/// the order (fast → immediate → SIGKILL) is data, not control flow, and can be
/// pinned by a unit test without a live server (TAURI-03).
pub fn escalate_stop<F, I, K>(mut fast: F, mut immediate: I, mut kill: K) -> Option<StopOutcome>
where
    F: FnMut() -> bool,
    I: FnMut() -> bool,
    K: FnMut() -> bool,
{
    if fast() {
        return Some(StopOutcome::Fast);
    }
    if immediate() {
        return Some(StopOutcome::Immediate);
    }
    if kill() {
        return Some(StopOutcome::Killed);
    }
    None
}

/// Stop the private cluster: `-m fast` → `-m immediate` → SIGKILL the postmaster.
///
/// Returns an error only when the process survives all three rungs, so the
/// caller can log a loud, actionable failure instead of pretending the orphan
/// is gone (TAURI-03).
pub fn stop_pg(layout: &PgLayout, pgdata: &Path) -> Result<StopOutcome, PgError> {
    let run = |args: &[OsString]| -> bool {
        layout
            .command(&layout.pg_ctl(), args)
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    };
    let kill = || -> bool {
        let Some(pid) = postmaster_pid(pgdata) else {
            // Windows: a hard-killed or already-stopped cluster may leave no
            // postmaster.pid; both pg_ctl rungs already failed, so a missing
            // PID file means "not running" rather than an orphan (CR-01).
            // Linux keeps the original strict behavior.
            #[cfg(windows)]
            {
                return true;
            }
            #[cfg(not(windows))]
            {
                return false;
            }
        };
        if !process_alive(pid) {
            return true;
        }
        // Never kill a reused PID that is not the Postgres image.
        if !process_is_postgres(pid) {
            return true;
        }
        let _ = kill_process(pid);
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if !process_alive(pid) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        false
    };

    match escalate_stop(|| run(&stop_args(pgdata)), || run(&immediate_stop_args(pgdata)), kill) {
        Some(outcome) => Ok(outcome),
        None => Err(PgError::StillRunning {
            pgdata: pgdata.to_path_buf(),
        }),
    }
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

    #[cfg(unix)]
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

    #[cfg(unix)]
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
    fn socket_dir_length_guard_reserves_room_for_the_socket_file() {
        assert_eq!(max_socket_dir_len(65535), 88);
        assert_eq!(max_socket_dir_len(5432), 89);
        assert_eq!(max_socket_dir_len(65535), UNIX_SOCKET_PATH_MAX_BYTES - "/.s.PGSQL.65535".len());

        let max = max_socket_dir_len(54321);
        let at_limit = format!("/{}", "a".repeat(max - 1));
        assert_eq!(at_limit.len(), max);
        assert!(
            check_socket_dir_len(54321, Path::new(&at_limit)).is_ok(),
            "a directory at the exact limit must be accepted"
        );

        let too_long = format!("/{}", "a".repeat(max));
        let err = check_socket_dir_len(54321, Path::new(&too_long))
            .expect_err("a directory that leaves no room for /.s.PGSQL.<port> must be rejected");
        assert!(err.contains("too long"), "{err}");
        assert!(err.contains("socket"), "{err}");
        assert!(err.contains(&too_long), "{err}");
    }

    #[cfg(unix)]
    #[test]
    fn start_pg_rejects_a_socket_dir_longer_than_sun_path_allows() {
        let layout = layout();
        let long = std::env::temp_dir().join(format!(
            "simmetric-chat-pg-long-{}-{}",
            std::process::id(),
            "a".repeat(120)
        ));
        let err = start_pg(
            &layout,
            Path::new("/data/pgdata"),
            54321,
            &long,
            Path::new("/tmp/simmetric-chat-pg.log"),
        )
        .expect_err("overlong socket dir must fail closed before spawning pg_ctl");
        assert!(err.to_string().contains("too long"), "{err}");
        assert!(
            !long.exists(),
            "the guard must run before creating the socket directory"
        );
    }

    #[cfg(unix)]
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

    #[cfg(unix)]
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
    fn immediate_stop_args_are_immediate_and_bounded() {
        let args = args_strings(&immediate_stop_args(Path::new("/data/pgdata")));
        assert_eq!(args.last().map(String::as_str), Some("stop"));
        assert!(args.contains(&"immediate".to_string()));
        assert!(args.contains(&"30".to_string()));
    }

    #[test]
    fn escalate_stop_short_circuits_fast_then_immediate_then_kill() {
        use std::cell::RefCell;
        let calls = RefCell::new(Vec::<&'static str>::new());
        let record = |label: &'static str| calls.borrow_mut().push(label);
        let taken = || calls.borrow().clone();

        let outcome = escalate_stop(
            || {
                record("fast");
                true
            },
            || {
                record("immediate");
                true
            },
            || {
                record("kill");
                true
            },
        );
        assert_eq!(outcome, Some(StopOutcome::Fast));
        assert_eq!(taken(), vec!["fast"], "a successful fast stop stops the ladder");

        calls.borrow_mut().clear();
        let outcome = escalate_stop(
            || {
                record("fast");
                false
            },
            || {
                record("immediate");
                true
            },
            || {
                record("kill");
                true
            },
        );
        assert_eq!(outcome, Some(StopOutcome::Immediate));
        assert_eq!(taken(), vec!["fast", "immediate"]);

        calls.borrow_mut().clear();
        let outcome = escalate_stop(
            || {
                record("fast");
                false
            },
            || {
                record("immediate");
                false
            },
            || {
                record("kill");
                true
            },
        );
        assert_eq!(outcome, Some(StopOutcome::Killed));
        assert_eq!(taken(), vec!["fast", "immediate", "kill"]);

        calls.borrow_mut().clear();
        let outcome = escalate_stop(
            || {
                record("fast");
                false
            },
            || {
                record("immediate");
                false
            },
            || {
                record("kill");
                false
            },
        );
        assert_eq!(outcome, None, "an error is returned only when all three rungs fail");
        assert_eq!(taken(), vec!["fast", "immediate", "kill"]);
    }

    #[test]
    fn postmaster_pid_reads_the_first_line_and_rejects_absent_or_garbage() {
        let dir = temp_dir("postmaster-pid");
        assert_eq!(postmaster_pid(&dir), None, "absent postmaster.pid is not a pid");

        fs::write(dir.join("postmaster.pid"), "4242\n/data/pgdata\n1700000000\n").unwrap();
        assert_eq!(postmaster_pid(&dir), Some(4242));

        fs::write(dir.join("postmaster.pid"), "not-a-pid\n").unwrap();
        assert_eq!(postmaster_pid(&dir), None, "a malformed first line is not a pid");
        // WR-01: a non-positive PID must never reach libc::kill (-1 signals everyone).
        fs::write(dir.join("postmaster.pid"), "-1\n").unwrap();
        assert_eq!(postmaster_pid(&dir), None, "a negative PID is not a postmaster");
        fs::write(dir.join("postmaster.pid"), "0\n").unwrap();
        assert_eq!(postmaster_pid(&dir), None, "PID 0 is not a postmaster");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn non_positive_pids_are_never_signalled_and_identity_is_checked() {
        assert!(!process_alive(0));
        assert!(!process_alive(-1));
        assert!(!kill_process(0));
        assert!(!kill_process(-1));
        // The test process itself is not Postgres: the identity guard refuses it.
        let me = std::process::id() as i32;
        assert!(process_alive(me));
        assert!(!process_is_postgres(me));
    }

    #[test]
    fn terminate_started_postmaster_ignores_absent_or_dead_pid() {
        let dir = temp_dir("terminate-postmaster");
        assert!(!terminate_started_postmaster(&dir));
        fs::write(dir.join("postmaster.pid"), "2147483647\n").unwrap();
        assert!(!terminate_started_postmaster(&dir));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn still_running_error_names_the_data_dir_and_the_escalation() {
        let err = PgError::StillRunning {
            pgdata: PathBuf::from("/data/pgdata"),
        };
        let message = err.to_string();
        assert!(message.contains("/data/pgdata"), "names the data dir: {message}");
        assert!(message.contains("immediate"), "names the escalation: {message}");
        assert!(message.contains("SIGKILL"), "names the final rung: {message}");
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

    // Linux-host behaviour: pg_command() resolves the host OS and only Linux
    // sets LD_LIBRARY_PATH (macOS relies on the EDB rpath — see
    // pg_command_for_macos_sets_no_library_env).
    #[cfg(target_os = "linux")]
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

    #[test]
    fn pg_layout_resolves_per_os_with_linux_values_unchanged() {
        let layout = layout();
        assert_eq!(
            layout.bin_dir_for(TargetOs::Linux),
            layout.root().join("usr/lib/postgresql/19/bin")
        );
        assert_eq!(
            layout.share_dir_for(TargetOs::Linux),
            layout.root().join("usr/share/postgresql/19")
        );
        assert_eq!(
            layout.lib_dir_for(TargetOs::Linux),
            layout.root().join("usr/lib/x86_64-linux-gnu")
        );
        assert_eq!(
            layout.bin_dir_for(TargetOs::Windows),
            layout.root().join("bin")
        );
        assert_eq!(
            layout.share_dir_for(TargetOs::Windows),
            layout.root().join("share")
        );
        assert_eq!(
            layout.lib_dir_for(TargetOs::Windows),
            layout.root().join("lib")
        );
        assert_eq!(
            layout.bin_dir_for(TargetOs::MacOs),
            layout.root().join("bin")
        );
        assert_eq!(
            layout.share_dir_for(TargetOs::MacOs),
            layout.root().join("share/postgresql")
        );
        assert_eq!(
            layout.lib_dir_for(TargetOs::MacOs),
            layout.root().join("lib")
        );
        assert_eq!(
            layout.exe_for(TargetOs::MacOs, "postgres"),
            layout.root().join("bin").join("postgres")
        );
        assert_eq!(
            layout.exe_for(TargetOs::Linux, "postgres"),
            layout.root().join("usr/lib/postgresql/19/bin/postgres")
        );
        assert_eq!(
            layout.exe_for(TargetOs::Windows, "postgres"),
            layout.root().join("bin").join("postgres.exe")
        );
        for name in ["initdb", "pg_ctl", "pg_isready", "postgres", "psql"] {
            let resolved = layout.exe_for(TargetOs::Windows, name);
            assert!(
                resolved.ends_with(format!("{name}.exe")),
                "{} ends with .exe",
                resolved.display()
            );
            assert_eq!(layout.exe_for(TargetOs::MacOs, name), layout.bin_dir_for(TargetOs::MacOs).join(name));
        }
    }

    #[test]
    fn initdb_args_for_macos_uses_trust_local_and_builtin_locale() {
        let args = initdb_args_for(
            TargetOs::MacOs,
            Path::new("/data/pgdata"),
            PG_SUPERUSER,
            Path::new("/runtime/share/postgresql"),
            Path::new("/data/.pg-init-pw"),
        );
        let strings = args_strings(&args);
        let joined = strings.join(" ");
        assert!(joined.contains("--auth-local=trust"), "{joined}");
        assert!(!joined.contains("--auth-local=scram-sha-256"), "{joined}");
        assert!(joined.contains("--auth-host=scram-sha-256"), "{joined}");
        assert!(joined.contains("--locale-provider=builtin"), "{joined}");
        assert!(joined.contains("--builtin-locale=C.UTF-8"), "{joined}");
        assert!(
            !strings.iter().any(|arg| arg == "--locale=C.UTF-8"),
            "macOS 14 lacks libc C.UTF-8; builtin locale only: {joined}"
        );
        assert!(joined.contains("--encoding=UTF8"), "{joined}");
        assert!(joined.contains("--pwfile=/data/.pg-init-pw"), "{joined}");
        assert!(joined.contains("-L /runtime/share/postgresql"), "{joined}");
        assert!(joined.contains("--no-instructions"), "{joined}");
    }

    #[test]
    fn start_args_for_macos_includes_unix_socket_directories() {
        let args = start_args_for(
            TargetOs::MacOs,
            Path::new("/data/pgdata"),
            55432,
            Path::new("/data/pgdata/sock"),
        );
        let strings = args_strings(&args);
        let joined = strings.join(" ");
        assert!(joined.contains("listen_addresses=127.0.0.1"), "{joined}");
        assert!(joined.contains("-p 55432"), "{joined}");
        assert!(
            joined.contains("unix_socket_directories=\"/data/pgdata/sock\""),
            "socket dir is quoted: {joined}"
        );
        assert!(!joined.contains("0.0.0.0"), "{joined}");
        assert_eq!(strings.last().map(String::as_str), Some("start"));
    }

    #[test]
    fn pg_command_for_macos_sets_no_library_env() {
        let layout = layout();
        let exe = layout.exe_for(TargetOs::MacOs, "postgres");
        let cmd = pg_command_for(TargetOs::MacOs, &layout, &exe, &[]);
        let mut env_count = 0;
        for (key, _) in cmd.get_envs() {
            assert_ne!(key, "LD_LIBRARY_PATH", "macOS relies on the EDB rpath");
            assert_ne!(key, "DYLD_LIBRARY_PATH", "macOS relies on the EDB rpath");
            env_count += 1;
        }
        assert_eq!(env_count, 0, "macOS sets no child environment overrides");
    }

    #[test]
    fn connection_host_for_macos_is_the_socket_directory() {
        let socket = Path::new("/data/pgdata/sock");
        assert_eq!(
            connection_host_for(TargetOs::MacOs, socket),
            socket.as_os_str().to_os_string()
        );
        let readiness = args_strings(&readiness_args_for(TargetOs::MacOs, socket, 55432));
        assert_eq!(readiness[0], "-h");
        assert_eq!(readiness[1], "/data/pgdata/sock");
        assert!(!readiness.iter().any(|arg| arg == "127.0.0.1"));
    }

    #[test]
    fn psql_command_for_macos_uses_the_socket_and_never_sets_pgpassword() {
        let layout = layout();
        let cmd = psql_command_for(
            TargetOs::MacOs,
            &layout,
            Path::new("/data/pgdata/sock"),
            55432,
            &[],
            "pg-SECRET-123",
        );
        let args: Vec<String> = cmd
            .get_args()
            .map(|arg| arg.to_string_lossy().to_string())
            .collect();
        assert_eq!(args[0], "-h");
        assert_eq!(args[1], "/data/pgdata/sock");
        for (key, _) in cmd.get_envs() {
            assert_ne!(key, "PGPASSWORD");
        }
    }

    #[test]
    fn initdb_args_for_windows_uses_scram_builtin_locale_and_no_trust() {
        let args = initdb_args_for(
            TargetOs::Windows,
            Path::new("/data/pgdata"),
            PG_SUPERUSER,
            Path::new("/runtime/share"),
            Path::new("/data/.pg-init-pw"),
        );
        let strings = args_strings(&args);
        let joined = strings.join(" ");
        assert!(joined.contains("--locale-provider=builtin"), "{joined}");
        assert!(joined.contains("--builtin-locale=C.UTF-8"), "{joined}");
        assert!(joined.contains("--auth-host=scram-sha-256"), "{joined}");
        assert!(joined.contains("--auth-local=scram-sha-256"), "{joined}");
        assert!(!joined.contains("trust"), "{joined}");
        assert!(
            !strings.iter().any(|arg| arg == "--locale=C.UTF-8"),
            "no libc locale name on Windows: {joined}"
        );
        assert!(joined.contains("--encoding=UTF8"), "{joined}");
        assert!(joined.contains("--pwfile=/data/.pg-init-pw"), "{joined}");
        assert!(joined.contains("-L /runtime/share"), "{joined}");
    }

    #[test]
    fn log_stdio_detaches_pg_ctl_on_windows_so_cmd_can_open_the_log_alone() {
        assert_eq!(
            log_stdio_for(TargetOs::Windows),
            PgCtlLogStdio::Detached,
            "Windows CMD.EXE `>> log` needs sole write access"
        );
        assert_eq!(
            log_stdio_for(TargetOs::Linux),
            PgCtlLogStdio::AppendToLog,
            "Linux keeps pg_ctl diagnostics in the shared log"
        );
        assert_eq!(
            log_stdio_for(TargetOs::MacOs),
            PgCtlLogStdio::AppendToLog,
            "macOS keeps pg_ctl diagnostics in the shared log like Linux"
        );
    }

    #[test]
    fn start_args_for_windows_binds_loopback_without_unix_socket_directories() {
        let args = start_args_for(
            TargetOs::Windows,
            Path::new("/data/pgdata"),
            55432,
            Path::new("/data/pgdata/sock"),
        );
        let strings = args_strings(&args);
        let joined = strings.join(" ");
        assert!(joined.contains("listen_addresses=127.0.0.1"), "{joined}");
        assert!(joined.contains("-p 55432"), "{joined}");
        assert!(!joined.contains("unix_socket_directories"), "{joined}");
        assert!(!joined.contains("0.0.0.0"), "{joined}");
        assert_eq!(strings.last().map(String::as_str), Some("start"));
    }

    #[test]
    fn readiness_args_for_windows_targets_loopback_tcp() {
        let args = args_strings(&readiness_args_for(
            TargetOs::Windows,
            Path::new("/data/pgdata/sock"),
            55432,
        ));
        assert_eq!(args[0], "-h");
        assert_eq!(args[1], "127.0.0.1");
        assert!(args.contains(&"55432".to_string()));
        assert!(!args.iter().any(|arg| arg.contains("/data/pgdata/sock")));
    }

    #[test]
    fn pg_command_for_windows_sets_path_and_never_ld_library_path() {
        let layout = layout();
        let exe = layout.exe_for(TargetOs::Windows, "postgres");
        assert!(exe.ends_with("postgres.exe"));
        let cmd = pg_command_for(TargetOs::Windows, &layout, &exe, &[]);
        let mut path_value = None;
        for (key, value) in cmd.get_envs() {
            assert_ne!(key, "LD_LIBRARY_PATH", "Windows sets PATH, not LD_LIBRARY_PATH");
            if key == "PATH" {
                path_value = value.map(|v| v.to_os_string());
            }
        }
        let path_value = path_value.expect("PATH is set for Windows children");
        let prefix = layout
            .bin_dir_for(TargetOs::Windows)
            .to_string_lossy()
            .to_string();
        let value = path_value.to_string_lossy();
        assert!(value.starts_with(&prefix), "{value} starts with {prefix}");
        assert!(
            value == prefix || value.starts_with(&format!("{prefix};")),
            "staged bin dir is followed by the platform separator: {value}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn pg_command_for_linux_sets_ld_library_path_and_leaves_path_inherited() {
        let layout = layout();
        let cmd = pg_command_for(TargetOs::Linux, &layout, &layout.postgres(), &[]);
        let expected = layout
            .lib_dir_for(TargetOs::Linux)
            .to_string_lossy()
            .to_string();
        let mut found = false;
        for (key, value) in cmd.get_envs() {
            assert_ne!(key, "PATH", "Linux inherits PATH");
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
        assert!(found, "LD_LIBRARY_PATH set for Linux children");
    }

    #[test]
    fn library_path_preserves_multi_entry_inherited_ld_library_path() {
        let lib = Path::new("/runtime/pg/usr/lib/x86_64-linux-gnu");
        assert_eq!(
            library_path_from(lib, Some(OsStr::new("/usr/lib:/opt/lib"))),
            OsString::from("/runtime/pg/usr/lib/x86_64-linux-gnu:/usr/lib:/opt/lib")
        );
        assert_eq!(
            library_path_from(lib, None),
            OsString::from("/runtime/pg/usr/lib/x86_64-linux-gnu")
        );
        assert_eq!(
            library_path_from(lib, Some(OsStr::new(""))),
            OsString::from("/runtime/pg/usr/lib/x86_64-linux-gnu")
        );
    }

    #[test]
    fn search_path_env_value_separates_with_the_platform_separator() {
        let win = search_path_env_value(
            TargetOs::Windows,
            Path::new("/runtime/bin"),
            Some(OsStr::new("C:\\Windows\\System32")),
        );
        assert_eq!(win.to_string_lossy(), "/runtime/bin;C:\\Windows\\System32");
        let linux = search_path_env_value(
            TargetOs::Linux,
            Path::new("/runtime/lib"),
            Some(OsStr::new("/usr/lib")),
        );
        assert_eq!(linux.to_string_lossy(), "/runtime/lib:/usr/lib");
        assert_eq!(
            search_path_env_value(TargetOs::Windows, Path::new("/runtime/bin"), None),
            OsString::from("/runtime/bin")
        );
        assert_eq!(
            search_path_env_value(
                TargetOs::Windows,
                Path::new("/runtime/bin"),
                Some(OsStr::new(""))
            ),
            OsString::from("/runtime/bin")
        );
    }

    #[test]
    fn psql_command_for_windows_uses_loopback_and_pgpassword_env_only() {
        let layout = layout();
        let extra = vec![os("-tAc"), os("SELECT 1")];
        let cmd = psql_command_for(
            TargetOs::Windows,
            &layout,
            Path::new("/data/pgdata/sock"),
            55432,
            &extra,
            "pg-SECRET-123",
        );
        let args: Vec<String> = cmd
            .get_args()
            .map(|arg| arg.to_string_lossy().to_string())
            .collect();
        assert_eq!(args[0], "-h");
        assert_eq!(args[1], "127.0.0.1");
        assert!(args.contains(&"55432".to_string()));
        assert!(args.contains(&"-tAc".to_string()));
        assert!(args.iter().all(|arg| !arg.contains("pg-SECRET-123")));
        assert!(!args.iter().any(|arg| arg.contains("/data/pgdata/sock")));
        let mut env_value = None;
        for (key, value) in cmd.get_envs() {
            if key == "PGPASSWORD" {
                env_value = value.map(|v| v.to_os_string());
            }
        }
        assert_eq!(env_value, Some(OsString::from("pg-SECRET-123")));
    }

    #[cfg(unix)]
    #[test]
    fn psql_command_for_linux_uses_the_socket_and_never_sets_pgpassword() {
        let layout = layout();
        let cmd = psql_command_for(
            TargetOs::Linux,
            &layout,
            Path::new("/data/pgdata/sock"),
            55432,
            &[],
            "pg-SECRET-123",
        );
        let args: Vec<String> = cmd
            .get_args()
            .map(|arg| arg.to_string_lossy().to_string())
            .collect();
        assert_eq!(args[0], "-h");
        assert_eq!(args[1], "/data/pgdata/sock");
        for (key, _) in cmd.get_envs() {
            assert_ne!(key, "PGPASSWORD");
        }
    }

    #[test]
    fn pg_hba_trust_check_rejects_a_trust_line_and_accepts_scram_lines() {
        let dir = temp_dir("pg-hba");
        fs::write(
            dir.join("pg_hba.conf"),
            "# local all all trust is only a comment\nhost all all 127.0.0.1/32 scram-sha-256\nlocal all all scram-sha-256\n",
        )
        .unwrap();
        assert!(check_pg_hba_no_trust(&dir).is_ok());

        fs::write(
            dir.join("pg_hba.conf"),
            "host all all 127.0.0.1/32 scram-sha-256\nhost all all 0.0.0.0/0 trust\n",
        )
        .unwrap();
        let err = check_pg_hba_no_trust(&dir).expect_err("trust must fail closed");
        let message = err.to_string();
        assert!(message.contains("pg_hba.conf"), "{message}");
        assert!(message.contains("trust"), "{message}");
        assert!(message.contains("0.0.0.0/0 trust"), "{message}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pg_hba_trust_line_ignores_comments_and_matches_case_insensitively() {
        assert_eq!(pg_hba_trust_line("# trust\n"), None);
        assert_eq!(
            pg_hba_trust_line("host all all 127.0.0.1/32 scram-sha-256 # trust\n"),
            None
        );
        assert_eq!(pg_hba_trust_line("  \n"), None);
        assert!(pg_hba_trust_line("local all all TRUST\n").is_some());
        assert!(pg_hba_trust_line("host all all 127.0.0.1/32 trust # local dev\n").is_some());
    }

    #[test]
    fn is_postgres_process_name_matches_only_postgres() {
        assert!(is_postgres_process_name("postgres"));
        assert!(is_postgres_process_name("postgres\0\0\0"));
        assert!(is_postgres_process_name("postgres\n"));
        assert!(is_postgres_process_name("postgres "));
        assert!(!is_postgres_process_name("postgresql"));
        assert!(!is_postgres_process_name("postgre"));
        assert!(!is_postgres_process_name("postgres.exe"));
        assert!(!is_postgres_process_name("not-postgres"));
        assert!(!is_postgres_process_name(""));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn process_is_postgres_rejects_the_test_binary_on_macos() {
        let me = std::process::id() as i32;
        assert!(process_alive(me));
        assert!(!process_is_postgres(me), "the test binary is not postgres");
    }

    #[cfg(unix)]
    #[test]
    fn process_alive_reports_the_current_process() {
        assert!(process_alive(std::process::id() as i32));
    }

    #[cfg(windows)]
    #[test]
    fn process_alive_sees_the_current_process_and_a_spawned_child() {
        assert!(process_alive(std::process::id() as i32));
        let mut child = Command::new("cmd")
            .args(["/C", "ping", "-n", "30", "127.0.0.1"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn ping");
        let pid = child.id() as i32;
        assert!(process_alive(pid), "a running child is alive");
        let _ = child.kill();
        let _ = child.wait();
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && process_alive(pid) {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(!process_alive(pid), "a reaped child is not alive");
    }
}
