// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Desktop boot sequence (TAURI-02/TAURI-03, D-01/02/04/06/07/08).
//!
//! 1. data dirs → 2. keyring secrets → 3. ephemeral ports → 4. PG major guard →
//! 5. `initdb` on first run → 6. start PostgreSQL + trust-socket readiness →
//! 7. `prisma migrate deploy` → 8. seed → 9. seed the model cache →
//! 10. spawn collector/server/Nitro → 11. per-process readiness nonce →
//! 12. write `runtime.json` (0600) → 13. open the window on the Nitro gateway.
//!
//! Every failure is surfaced in the splash with actionable text; the main
//! window is never shown before the nonce handshake succeeds. Shutdown
//! terminates the Node children in `nitro → collector → server` order and
//! stops PostgreSQL last.

mod migrate;
mod oauth_loopback;
mod paths;
mod pg;
mod platform;
mod ports;
mod readiness;
mod secrets;
mod session;
mod sidecars;
mod splash;

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::{
    AppHandle, Manager, RunEvent, UserAttentionType, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

/// PostgreSQL handle retained for the ordered shutdown.
struct PgProcess {
    layout: pg::PgLayout,
    pgdata: PathBuf,
}

/// Boot-time state shared with the `RunEvent::ExitRequested` handler.
struct BootState {
    data_root: PathBuf,
    children: Mutex<Vec<(&'static str, Child)>>,
    pg: Mutex<Option<PgProcess>>,
    /// Windows Job Object handle owning every child (D-07); a no-op on Unix.
    job: Mutex<Option<sidecars::JobHandle>>,
    shutting_down: AtomicBool,
}

impl BootState {
    fn new(data_root: PathBuf) -> Self {
        Self {
            data_root,
            children: Mutex::new(Vec::new()),
            pg: Mutex::new(None),
            job: Mutex::new(None),
            shutting_down: AtomicBool::new(false),
        }
    }

    fn shutdown(&self) {
        // Take the Job Object handle (Windows) for the graceful break rung and
        // the emergency terminate; the job is never killed while sidecars or
        // PostgreSQL are still being stopped in order (D-07, CR-01). On Unix
        // this is a no-op.
        let job = self.job.lock().ok().and_then(|mut slot| slot.take());
        if let Ok(mut children) = self.children.lock() {
            for name in sidecars::SHUTDOWN_ORDER {
                if let Some(index) = children.iter().position(|(child_name, _)| *child_name == name)
                {
                    let (_, mut child) = children.remove(index);
                    let exited = sidecars::terminate_with_job(
                        &mut child,
                        Duration::from_secs(10),
                        job.as_ref(),
                    );
                    log_line(
                        &self.data_root,
                        &format!(
                            "[shutdown] {name} {}",
                            if exited { "stopped" } else { "killed" }
                        ),
                    );
                }
            }
            for (name, mut child) in children.drain(..) {
                let _ = child.kill();
                let _ = child.wait();
                log_line(&self.data_root, &format!("[shutdown] {name} force-killed"));
            }
        }

        if let Ok(mut slot) = self.pg.lock() {
            if let Some(state) = slot.take() {
                stop_postgres(&state, &self.data_root);
            }
        }

        // Emergency rung only after PostgreSQL stopped (D-07): terminate any
        // process still in the job, then close the handle. A crash or early
        // exit still kills the remaining tree via KILL_ON_JOB_CLOSE.
        if let Some(job) = job {
            job.terminate_job();
            job.close();
        }
    }
}

/// Stop PostgreSQL last, after the Node children. `pg::stop_pg` escalates
/// `-m fast` → `-m immediate` → SIGKILL and returns an error only when the
/// postmaster survives all three (TAURI-03).
fn stop_postgres(state: &PgProcess, root: &Path) {
    match pg::stop_pg(&state.layout, &state.pgdata) {
        Ok(pg::StopOutcome::Fast) => log_line(root, "[shutdown] PostgreSQL stopped"),
        Ok(pg::StopOutcome::Immediate) => {
            log_line(root, "[shutdown] PostgreSQL stopped (immediate)")
        }
        Ok(pg::StopOutcome::Killed) => {
            log_line(root, "[shutdown] PostgreSQL stopped (killed postmaster)")
        }
        Err(err) => log_line(
            root,
            &format!("[shutdown] PostgreSQL could not be stopped: {err}"),
        ),
    }
}

/// Write end of the self-pipe read by the SIGTERM/SIGINT handler thread.
#[cfg(unix)]
static SIGNAL_WRITE_FD: AtomicI32 = AtomicI32::new(-1);

/// Async-signal-safe handler: record the signal in the self-pipe.
#[cfg(unix)]
extern "C" fn on_terminate_signal(_signal: libc::c_int) {
    let fd = SIGNAL_WRITE_FD.load(Ordering::SeqCst);
    if fd >= 0 {
        let byte = [1u8];
        unsafe {
            libc::write(fd, byte.as_ptr() as *const libc::c_void, byte.len());
        }
    }
}

/// Turn SIGTERM/SIGINT into the same ordered shutdown as closing the window
/// (TAURI-03). Without this, an OS logout or `kill` terminates the Tauri
/// process and leaves the sidecars and PostgreSQL orphaned, because the GTK
/// event loop never sees a window-close event.
#[cfg(unix)]
fn install_signal_shutdown(app: AppHandle) {
    use std::io::Read;
    use std::os::unix::io::FromRawFd;

    let mut fds = [0 as libc::c_int; 2];
    if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
        eprintln!("[simmetric-chat] could not create the shutdown self-pipe");
        return;
    }
    SIGNAL_WRITE_FD.store(fds[1], Ordering::SeqCst);
    unsafe {
        libc::signal(libc::SIGTERM, on_terminate_signal as *const () as libc::sighandler_t);
        libc::signal(libc::SIGINT, on_terminate_signal as *const () as libc::sighandler_t);
    }
    std::thread::spawn(move || {
        let mut file = unsafe { std::fs::File::from_raw_fd(fds[0]) };
        let mut byte = [0u8; 1];
        if file.read_exact(&mut byte).is_ok() {
            // `exit` emits RunEvent::ExitRequested, which runs BootState::shutdown.
            app.exit(0);
        }
    });
}

fn log_line(root: &Path, line: &str) {
    let path = paths::log_path(root, "desktop.log");
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(&path) {
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_secs())
            .unwrap_or(0);
        let _ = writeln!(file, "[{timestamp}] {line}");
    }
    eprintln!("[simmetric-chat] {line}");
}

fn write_private_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("could not create {}: {err}", parent.display()))?;
    }
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(path)
        .map_err(|err| format!("could not open {}: {err}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    file.write_all(bytes)
        .map_err(|err| format!("could not write {}: {err}", path.display()))
}

fn open_log(root: &Path, name: &str) -> Result<fs::File, String> {
    let path = paths::log_path(root, name);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("could not create {}: {err}", parent.display()))?;
    }
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|err| format!("could not open {}: {err}", path.display()))
}

fn node_executable() -> Result<PathBuf, String> {
    let exe = std::env::current_exe()
        .map_err(|err| format!("could not locate the application executable: {err}"))?;
    // current_exe() carries the Windows `\\?\` verbatim prefix; simplify so
    // child processes (Node, Prisma CLI) never receive it.
    let exe = paths::simplify_path(exe);
    let dir = exe
        .parent()
        .ok_or_else(|| "the application executable has no parent directory".to_string())?;
    let node = dir.join(platform::exe_name("simmetric-node"));
    if node.is_file() {
        Ok(node)
    } else {
        Err(format!(
            "bundled Node runtime not found at {}. The installer is incomplete.",
            node.display()
        ))
    }
}

fn generate_nonce() -> Result<String, String> {
    use rand::rngs::OsRng;
    use rand::TryRngCore;

    let mut bytes = [0u8; 16];
    OsRng
        .try_fill_bytes(&mut bytes)
        .map_err(|err| format!("could not generate a readiness nonce: {err}"))?;
    let mut out = String::with_capacity(32);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    Ok(out)
}

fn run_initdb(
    layout: &pg::PgLayout,
    dirs: &paths::DataDirs,
    pwfile: &Path,
    root: &Path,
    job: Option<&sidecars::JobHandle>,
) -> Result<(), String> {
    let log = open_log(root, "initdb.log")?;
    let args = pg::initdb_args(
        &dirs.pgdata,
        pg::PG_SUPERUSER,
        &layout.share_dir(),
        pwfile,
    );
    let mut cmd = pg::pg_command(layout, &layout.initdb(), &args);
    cmd.stdout(Stdio::from(
        log.try_clone()
            .map_err(|err| format!("could not clone the initdb log: {err}"))?,
    ));
    cmd.stderr(Stdio::from(log));
    let status = sidecars::spawn_and_wait(&mut cmd, job)
        .map_err(|err| format!("could not run initdb: {err}"))?;
    if !status.success() {
        return Err(format!(
            "initdb failed (see {}). The bundled PostgreSQL layout at {} may be incomplete.",
            paths::log_path(root, "initdb.log").display(),
            layout.root().display()
        ));
    }
    // Windows has no Unix socket trust line: refuse a cluster that grants
    // password-less trust authentication (D-06, T-284-07).
    #[cfg(windows)]
    {
        pg::check_pg_hba_no_trust(&dirs.pgdata).map_err(|err| err.to_string())?;
    }
    Ok(())
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let dest = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &dest)?;
        } else {
            fs::copy(entry.path(), &dest)?;
        }
    }
    Ok(())
}

/// Seed `<data>/models` from the bundled cache once (Pitfall 11). A non-empty
/// target — including the copied manifest — makes the next boot a no-op.
fn seed_models(bundled: &Path, target: &Path) -> Result<(), String> {
    if !bundled.is_dir() {
        return Ok(());
    }
    let already_seeded = fs::read_dir(target)
        .map(|mut entries| entries.next().is_some())
        .unwrap_or(false);
    if already_seeded {
        return Ok(());
    }
    copy_dir(bundled, target).map_err(|err| {
        format!(
            "could not seed the model cache from {}: {err}",
            bundled.display()
        )
    })
}

fn boot(
    app: &AppHandle,
    splash: &WebviewWindow,
    state: &BootState,
    dirs: &paths::DataDirs,
) -> Result<(), String> {
    let root = &dirs.root;

    // ── Windows Job Object ──────────────────────────────────────────────
    // Created before the first child so PostgreSQL tools and the Node sidecars
    // all inherit/job-join and closing the shell cannot orphan them (D-07).
    // On Unix this is a no-op handle.
    let job = sidecars::JobHandle::create()
        .map_err(|err| format!("could not create the process job object: {err}"))?;
    if let Ok(mut slot) = state.job.lock() {
        *slot = Some(job.clone());
    }
    let job = Some(job);

    // ── Runtime payload and secrets ─────────────────────────────────────
    splash::set_step(splash, "postgres").ok();
    let runtime_root = paths::resource_root(app).map_err(|err| err.to_string())?;
    let layout = pg::PgLayout::new(
        paths::resource_rel(app, "pg").map_err(|err| err.to_string())?,
    );
    let server_dir = paths::resource_rel(app, "server").map_err(|err| err.to_string())?;
    let collector_dir = paths::resource_rel(app, "collector").map_err(|err| err.to_string())?;
    let frontend_dir = paths::resource_rel(app, "frontend").map_err(|err| err.to_string())?;
    let models_dir = paths::resource_rel(app, "models").map_err(|err| err.to_string())?;

    let node = node_executable()?;
    let bundle = secrets::load_bundle(&node, &server_dir).map_err(|err| err.to_string())?;

    let ports = sidecars::Ports {
        pg: ports::pick_loopback_port()
            .map_err(|err| format!("could not allocate the PostgreSQL port: {err}"))?,
        api: ports::pick_loopback_port()
            .map_err(|err| format!("could not allocate the API port: {err}"))?,
        collector: ports::pick_loopback_port()
            .map_err(|err| format!("could not allocate the collector port: {err}"))?,
        nitro: ports::pick_loopback_port()
            .map_err(|err| format!("could not allocate the web port: {err}"))?,
    };
    let nonce = generate_nonce()?;
    // The readiness nonce is echoed by the health endpoints; it must NOT be the
    // credential that authorizes /api/system/initialize. A separate per-launch
    // setup token travels only in the window URL fragment (never to any HTTP
    // server the shell polls) and authorizes the one bootstrap call. Boundary:
    // this defends against different-UID and network callers; a same-UID
    // process can already read /proc and ptrace this app and is outside the
    // local-security boundary by construction.
    let setup_token = generate_nonce()?;
    let socket_dir = dirs.pgdata.join("sock");
    // Fail closed before initdb when the Unix socket path cannot fit the
    // platform's `sun_path` limit (104 bytes on macOS, including the NUL; 103
    // usable). PostgreSQL appends `/.s.PGSQL.<port>` to the directory.
    if matches!(
        platform::TargetOs::current(),
        platform::TargetOs::Linux | platform::TargetOs::MacOs
    ) {
        pg::check_socket_dir_len(ports.pg, &socket_dir)?;
    }
    let database_url = pg::database_url(ports.pg, &bundle.pg_password);

    // ── PostgreSQL: guard, initdb, start, readiness, database ───────────
    pg::check_major(&dirs.pgdata).map_err(|err| err.to_string())?;

    if pg::read_data_major(&dirs.pgdata)
        .map_err(|err| format!("could not read PG_VERSION: {err}"))?
        .is_none()
    {
        let pwfile = root.join(".pg-init-pw");
        write_private_file(&pwfile, bundle.pg_password.as_bytes())?;
        // Delete the password file on success and on error alike.
        let initdb_result = run_initdb(&layout, dirs, &pwfile, root, job.as_ref());
        let _ = fs::remove_file(&pwfile);
        initdb_result?;
    }
    fs::create_dir_all(&socket_dir)
        .map_err(|err| format!("could not create {}: {err}", socket_dir.display()))?;

    let pg_log = paths::log_path(root, "postgres.log");
    let mut pgctl = pg::start_pg(&layout, &dirs.pgdata, ports.pg, &socket_dir, &pg_log)
        .map_err(|err| format!("could not start PostgreSQL: {err}"))?;
    // Assign the pg_ctl wrapper to the job so the postmaster it spawns inherits
    // job membership (D-07). On Unix this is a no-op.
    if let Some(job) = job.as_ref() {
        if let Err(err) = job.assign(&pgctl) {
            // pg_ctl may already have spawned the postmaster before the job
            // assignment failed; kill the wrapper's tree and any started
            // postmaster so it cannot escape the shell (WR-02).
            sidecars::kill_child_tree(&mut pgctl);
            pg::terminate_started_postmaster(&dirs.pgdata);
            return Err(format!(
                "could not assign pg_ctl to the process job object: {err}"
            ));
        }
    }
    let status = pgctl
        .wait()
        .map_err(|err| format!("pg_ctl did not exit cleanly: {err}"))?;
    if !status.success() {
        // A failed pg_ctl start can still leave a postmaster behind.
        pg::terminate_started_postmaster(&dirs.pgdata);
        return Err(format!(
            "pg_ctl start failed (see {}). The bundled PostgreSQL layout at {} may be incomplete.",
            pg_log.display(),
            layout.root().display()
        ));
    }
    // Retain the handle before readiness so a failure still stops the cluster.
    if let Ok(mut slot) = state.pg.lock() {
        *slot = Some(PgProcess {
            layout: layout.clone(),
            pgdata: dirs.pgdata.clone(),
        });
    }
    pg::wait_ready(&layout, &socket_dir, ports.pg, Duration::from_secs(60))
        .map_err(|err| format!("{err}. See {}", pg_log.display()))?;
    pg::ensure_database(&layout, &socket_dir, ports.pg, &bundle.pg_password)
        .map_err(|err| format!("could not create the application database: {err}"))?;

    // ── Migrations and seed ──────────────────────────────────────────────
    splash::set_step(splash, "migrations").ok();
    log_line(
        root,
        &format!("[boot] DSN (masked) -> {}", migrate::mask_dsn(&database_url)),
    );
    let prisma_cli = migrate::prisma_cli(&server_dir);
    if !prisma_cli.is_file() {
        return Err(format!(
            "the shipped Prisma CLI is missing at {}. Run scripts/tauri/prepare-desktop.cjs \
             before packaging.",
            prisma_cli.display()
        ));
    }
    let migrate_log = open_log(root, "migrate.log")?;
    let mut migrate_cmd = migrate::migrate_command(&node, &server_dir, &database_url)
        .map_err(|err| err.to_string())?;
    // The Prisma schema engine is linked against OpenSSL 3; Fedora 45 ships
    // OpenSSL 4, so the bundled libssl3/libcrypto3 must be on its search path.
    // Windows resolves its DLLs through the inherited environment (D-06);
    // macOS relies on the EDB rpath and its self-contained Prisma engine, so
    // no library-path override is set there (D-04).
    #[cfg(all(unix, not(target_os = "macos")))]
    migrate_cmd.env("LD_LIBRARY_PATH", pg::library_path(&layout));
    migrate_cmd.stdout(Stdio::from(
        migrate_log
            .try_clone()
            .map_err(|err| format!("could not clone the migrate log: {err}"))?,
    ));
    migrate_cmd.stderr(Stdio::from(migrate_log));
    let status = sidecars::spawn_and_wait(&mut migrate_cmd, job.as_ref())
        .map_err(|err| format!("could not run prisma migrate deploy: {err}"))?;
    if !status.success() {
        return Err(format!(
            "prisma migrate deploy failed (see {}).",
            paths::log_path(root, "migrate.log").display()
        ));
    }

    // The seed runs only after a successful `migrate deploy`; a seed failure is
    // a warning, matching the Docker entrypoint (TAURI-03).
    if let Some(mut seed_cmd) =
        migrate::seed_command(&node, &server_dir, &database_url, &dirs.root.join("bootstrap"))
    {
        #[cfg(all(unix, not(target_os = "macos")))]
        seed_cmd.env("LD_LIBRARY_PATH", pg::library_path(&layout));
        let seed_log = open_log(root, "seed.log")?;
        seed_cmd.stdout(Stdio::from(
            seed_log
                .try_clone()
                .map_err(|err| format!("could not clone the seed log: {err}"))?,
        ));
        seed_cmd.stderr(Stdio::from(seed_log));
        match sidecars::spawn_and_wait(&mut seed_cmd, job.as_ref()) {
            Ok(status) if status.success() => {}
            _ => log_line(root, "[boot] WARNING: seed failed, continuing boot"),
        }
    }

    seed_models(&models_dir, &dirs.models)?;

    // ── Three Node sidecars ──────────────────────────────────────────────
    splash::set_step(splash, "services").ok();
    let nitro_origin = format!("http://127.0.0.1:{}", ports.nitro);
    let api_origin = format!("http://127.0.0.1:{}", ports.api);
    // Phase 270 (CONN-06, D-14): fixed loopback listener owned by the shell;
    // readiness stays false when 127.0.0.1:17421 cannot be bound.
    oauth_loopback::start(app.clone(), api_origin.clone(), nitro_origin.clone());
    let mut child_env = sidecars::build_child_env(
        &ports,
        dirs,
        &runtime_root,
        &nitro_origin,
        &api_origin,
        &nonce,
    );
    // Secrets are scoped to the sidecar that reads them (security review):
    //   server    — JWT/ENCRYPTION/API_KEY_HMAC/COLLECTOR + DSN + setup token
    //               + the operator's OAuth provider client credentials
    //               + SIM_DESKTOP (Phase 282 D-01: the shell is the single
    //               source of the desktop marker for deployment detection)
    //   collector — COLLECTOR_SECRET only (validates X-Collector-Secret)
    //   nitro     — SIM_DESKTOP only (marks the desktop document so its CSP can
    //               grant the IPC transport; consumed by the frontend CSP arm)
    let mut collector_env = child_env.clone();
    collector_env.push(("COLLECTOR_SECRET", bundle.collector_secret.clone()));

    let mut server_env = child_env.clone();
    server_env.extend(secrets::child_env(&bundle));
    server_env.push(("DATABASE_URL", database_url.clone()));
    server_env.push(("SIM_SETUP_TOKEN", setup_token.clone()));
    // Phase 270 follow-up (CONN-06): the desktop packaged layout has no root
    // `.env` (loadRootEnv is a no-op without the workspace marker), so the
    // server sidecar receives the allowlisted OAuth provider client keys from
    // the launching environment (sidecars.rs). Unset keys are simply absent:
    // the provider stays `configured: false` and the UI shows the
    // unconfigured posture with the web fallback.
    server_env.extend(sidecars::oauth_client_env());
    sidecars::apply_desktop_marker(&mut server_env);

    let mut nitro_env = child_env.clone();
    sidecars::apply_desktop_marker(&mut nitro_env);

    let specs = [
        sidecars::SidecarSpec {
            name: "collector",
            script: collector_dir.join("dist").join("index.js"),
            env: collector_env,
        },
        sidecars::SidecarSpec {
            name: "server",
            script: server_dir.join("dist").join("index.js"),
            env: server_env,
        },
        sidecars::SidecarSpec {
            name: "nitro",
            script: frontend_dir
                .join(".output")
                .join("server")
                .join("index.mjs"),
            env: nitro_env,
        },
    ];
    for spec in &specs {
        if !spec.script.is_file() {
            return Err(format!(
                "the {} script is missing at {}. The runtime payload was not staged.",
                spec.name,
                spec.script.display()
            ));
        }
        let log = open_log(root, &format!("{}.log", spec.name))?;
        let child = sidecars::spawn_sidecar(&node, spec, root, log, job.as_ref())
            .map_err(|err| format!("could not start {}: {err}", spec.name))?;
        if let Ok(mut children) = state.children.lock() {
            children.push((spec.name, child));
        }
    }

    // ── Per-process readiness handshake ──────────────────────────────────
    for (service, port, path) in [
        ("nitro", ports.nitro, "/healthz"),
        ("server", ports.api, "/healthz"),
        ("collector", ports.collector, "/api/health"),
    ] {
        readiness::wait_for_nonce(service, port, path, &nonce, Duration::from_secs(90))
            .map_err(|err| err.to_string())?;
    }

    // ── Runtime manifest (ports and pids only, mode 0600) ────────────────
    let pids: Vec<u32> = state
        .children
        .lock()
        .map(|children| children.iter().map(|(_, child)| child.id()).collect())
        .unwrap_or_default();
    let manifest = serde_json::json!({
        "pgPort": ports.pg,
        "apiPort": ports.api,
        "collectorPort": ports.collector,
        "nitroPort": ports.nitro,
        "pgdata": dirs.pgdata.display().to_string(),
        // Empty on Windows (TCP loopback only, no Unix socket dir); Linux keeps
        // the socket directory value unchanged (D-06).
        "pgSocketDir": platform::pg_socket_dir_manifest_for(
            platform::TargetOs::current(),
            &socket_dir,
        ),
        "nonce": nonce,
        "pids": pids,
    });
    let bytes = serde_json::to_vec_pretty(&manifest)
        .map_err(|err| format!("could not serialize runtime.json: {err}"))?;
    write_private_file(&paths::runtime_manifest_path(root), &bytes)?;

    // ── Window on the Nitro gateway ──────────────────────────────────────
    splash::set_step(splash, "window").ok();
    // The session commands accept exactly this launch's loopback origin, so
    // record the Nitro port before the window exists (G-265-1).
    app.state::<session::SessionOrigin>()
        .set_expected_port(ports.nitro);
    // The per-launch nonce rides in the URL fragment: it is never sent to the
    // HTTP server by the browser, is invisible to other local processes, and
    // the /setup page reads it to authorize the one mutating bootstrap call.
    let window_url = format!("http://127.0.0.1:{}/#sim-nonce={setup_token}", ports.nitro);
    let url = window_url
        .parse::<tauri::Url>()
        .map_err(|err| format!("invalid window URL: {err}"))?;
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
        .title("Simmetric Chat")
        .inner_size(1200.0, 800.0)
        .visible(false)
        .build()
        .map_err(|err| format!("could not create the main window: {err}"))?;
    window
        .show()
        .map_err(|err| format!("could not show the main window: {err}"))?;
    let _ = window.set_focus();
    let _ = splash.close();
    log_line(root, "[boot] Simmetric Chat is ready");
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // TAURI-03/D-09: register single-instance FIRST. Plugins run in the
        // order they are added, and the callback must win the process race
        // before any boot work can begin. A second launch unminimizes and
        // raises the running window (or the splash while the first instance is
        // still booting) and exits; it never reaches the PG/migrate/spawn
        // sequence, so two PostgreSQL clusters can never share one data tree.
        //
        // G-265-2: on X11 show + unminimize + set_focus raises the window. On
        // Wayland/GNOME the compositor applies focus-stealing prevention and
        // may still refuse the raise, so the critical attention request is the
        // strongest effect the shell can guarantee there. Never force a raise
        // with a temporary top-most window: the flicker is not worth the hack
        // and Wayland ignores the hint.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app
                .get_webview_window("main")
                .or_else(|| app.get_webview_window("splash"))
            {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
                let _ = window.request_user_attention(Some(UserAttentionType::Critical));
            }
        }))
        // G-265-1: the keyring-backed session vault, reachable from the main
        // window only through the generated capability.
        .invoke_handler(tauri::generate_handler![
            session::load_session_token,
            session::save_session_token,
            session::clear_session_token,
            oauth_loopback::oauth_loopback_ready,
            oauth_loopback::open_system_browser
        ])
        .setup(|app| {
            let splash = splash::open_splash(app.handle())?;
            #[cfg(unix)]
            install_signal_shutdown(app.handle().clone());

            let root = match paths::data_root() {
                Ok(root) => root,
                Err(err) => {
                    let _ = splash::show_error(&splash, &err.to_string());
                    return Ok(());
                }
            };
            let dirs = match paths::ensure_data_dirs_at(&root) {
                Ok(dirs) => dirs,
                Err(err) => {
                    let _ = splash::show_error(
                        &splash,
                        &format!("Could not create {}: {err}", root.display()),
                    );
                    return Ok(());
                }
            };

            app.manage(BootState::new(dirs.root.clone()));
            app.manage(session::SessionOrigin::default());
            app.manage(oauth_loopback::OAuthLoopbackState::default());
            let handle = app.handle().clone();
            {
                let state = app.state::<BootState>();
                if let Err(message) = boot(&handle, &splash, &state, &dirs) {
                    log_line(&dirs.root, &format!("[boot] ERROR: {message}"));
                    let _ = splash::show_error(&splash, &message);
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let RunEvent::ExitRequested { api, .. } = event {
                let Some(state) = app.try_state::<BootState>() else {
                    return;
                };
                // The second ExitRequested comes from our own app.exit(0):
                // let it through instead of preventing it again.
                if state.shutting_down.swap(true, Ordering::SeqCst) {
                    return;
                }
                api.prevent_exit();
                state.shutdown();
                app.exit(0);
            }
        });
}
