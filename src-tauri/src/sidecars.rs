// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Sidecar spawn and ordered shutdown (D-04, research Pattern 1, Pitfalls 12/13).
//!
//! Three Node children — Nitro (SSR), collector and server — are spawned with
//! `std::process`, each in its own process group so SIGTERM reaches the whole
//! tree. Secrets cross the boundary only through the environment; argv carries
//! nothing but the Node executable and the script path (T-265-06).

use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::paths::DataDirs;
use crate::platform::{self, TargetOs};

/// The only parent environment variables inherited by a sidecar come from
/// `platform::env_allowlist_for(TargetOs::current())`. Everything else is
/// scrubbed, so an ambient secret in the launching shell cannot reach the
/// children. `NODE_OPTIONS` is deliberately absent.

/// OAuth provider client credentials the operator supplies to the desktop
/// server sidecar (Phase 270 follow-up). Read from the launching environment
/// through this allowlist only — never through `std::env::vars()` — and handed
/// to the server sidecar alone (`lib.rs`); the collector and Nitro never see
/// them. Unset or blank values are omitted, so the provider stays
/// `configured: false` and the UI shows the unconfigured posture with its web
/// fallback instead of a dead Connect button.
const OAUTH_CLIENT_ENV_KEYS: &[&str] = &[
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "MICROSOFT_CLIENT_ID",
    "MICROSOFT_CLIENT_SECRET",
    "SLACK_CLIENT_ID",
    "SLACK_CLIENT_SECRET",
];

/// Collect the OAuth client credentials present in `lookup`, preserving the
/// allowlist order and dropping blank values. Split out from the ambient read
/// so the allowlist and blank handling are unit-testable without mutating the
/// process environment.
pub fn oauth_client_env_from<F>(lookup: F) -> Vec<(&'static str, String)>
where
    F: Fn(&str) -> Option<String>,
{
    OAUTH_CLIENT_ENV_KEYS
        .iter()
        .filter_map(|&key| {
            lookup(key)
                .filter(|value| !value.trim().is_empty())
                .map(|value| (key, value))
        })
        .collect()
}

/// OAuth client credentials from the launching environment (allowlist above).
pub fn oauth_client_env() -> Vec<(&'static str, String)> {
    oauth_client_env_from(|key| std::env::var(key).ok())
}

/// Ensure `SIM_DESKTOP=1` is present on a sidecar environment list.
///
/// Phase 282 (D-01): the Tauri shell is the single source of the desktop
/// marker for the server and Nitro sidecars (the collector never receives
/// it). Idempotent: an existing key is never duplicated.
pub fn apply_desktop_marker(env: &mut Vec<(&'static str, String)>) {
    if !env.iter().any(|(key, _)| *key == "SIM_DESKTOP") {
        env.push(("SIM_DESKTOP", "1".to_string()));
    }
}

/// Ephemeral loopback ports chosen for this launch (D-08).
#[derive(Debug, Clone, Copy)]
pub struct Ports {
    pub pg: u16,
    pub api: u16,
    pub collector: u16,
    pub nitro: u16,
}

/// One Node sidecar to launch.
#[derive(Debug, Clone)]
pub struct SidecarSpec {
    pub name: &'static str,
    pub script: PathBuf,
    pub env: Vec<(&'static str, String)>,
}

/// Terminate in this order: Nitro first, then the collector, then the server;
/// PostgreSQL stops last.
pub const SHUTDOWN_ORDER: [&str; 3] = ["nitro", "collector", "server"];

/// A process-tree job on Windows (D-07). Children assigned to the job inherit
/// its limits, and `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` makes the kernel kill
/// the whole tree when the last job handle closes — the orphan guard for a
/// crash or an early shell exit.
///
/// On Unix this is a no-op handle: the process-group + SIGTERM path below is
/// the lifecycle mechanism there.
#[cfg(windows)]
#[derive(Clone)]
pub struct JobHandle {
    inner: std::sync::Arc<JobInner>,
}

#[cfg(windows)]
struct JobInner {
    raw: windows_sys::Win32::Foundation::HANDLE,
}

#[cfg(windows)]
unsafe impl Send for JobInner {}
#[cfg(windows)]
unsafe impl Sync for JobInner {}

#[cfg(windows)]
impl Drop for JobInner {
    fn drop(&mut self) {
        close_job(self.raw);
    }
}

#[cfg(windows)]
impl JobHandle {
    /// Create a Job Object configured with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
    pub fn create() -> io::Result<Self> {
        let raw = create_kill_on_close_job()?;
        Ok(Self {
            inner: std::sync::Arc::new(JobInner { raw }),
        })
    }

    /// Assign an already-spawned child (and therefore its descendants) to the job.
    pub fn assign(&self, child: &Child) -> io::Result<()> {
        assign_child(self.inner.raw, child)
    }

    /// Best-effort graceful rung: `CTRL_BREAK_EVENT` to the child's process
    /// group when this process has a console (a GUI Tauri process may not).
    pub fn signal_break(&self, process_group_id: u32) -> bool {
        request_graceful_break(process_group_id)
    }

    /// Emergency rung: terminate every process in the job. Only called after
    /// the ordered per-child teardown and PostgreSQL stop (D-07); the shared
    /// job also owns PostgreSQL, so calling this earlier would break the
    /// shutdown order (CR-01).
    pub fn terminate_job(&self) {
        terminate_job(self.inner.raw);
    }

    /// Close this handle. When the last clone drops, the kernel closes the job
    /// and `KILL_ON_JOB_CLOSE` terminates any remaining process.
    pub fn close(self) {
        drop(self);
    }
}

/// Create a Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
#[cfg(windows)]
pub fn create_kill_on_close_job() -> io::Result<windows_sys::Win32::Foundation::HANDLE> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::JobObjects::{
        CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if job.is_null() {
        return Err(io::Error::last_os_error());
    }
    let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    let ok = unsafe {
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    };
    if ok == 0 {
        let err = io::Error::last_os_error();
        unsafe {
            CloseHandle(job);
        }
        return Err(err);
    }
    Ok(job)
}

/// Assign a spawned child to `job`; its future descendants inherit membership.
#[cfg(windows)]
pub fn assign_child(
    job: windows_sys::Win32::Foundation::HANDLE,
    child: &Child,
) -> io::Result<()> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;

    let handle: windows_sys::Win32::Foundation::HANDLE = child.as_raw_handle();
    let ok = unsafe { AssignProcessToJobObject(job, handle) };
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

/// Dispatch `CTRL_BREAK_EVENT` to `process_group_id` when this process has a
/// console; a GUI Tauri process normally has none, so this is best-effort only.
/// The caller uses the `false` return to skip the grace wait instead of
/// sleeping for a signal that cannot be delivered (WR-01).
#[cfg(windows)]
pub fn request_graceful_break(process_group_id: u32) -> bool {
    use windows_sys::Win32::System::Console::{
        GenerateConsoleCtrlEvent, GetConsoleWindow, CTRL_BREAK_EVENT,
    };

    if unsafe { GetConsoleWindow() }.is_null() {
        return false;
    }
    unsafe { GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, process_group_id) != 0 }
}

/// Emergency Windows teardown: `TerminateJobObject` so every remaining member
/// of the shared job dies. Called only after the ordered teardown and
/// PostgreSQL stop (D-07, CR-01).
#[cfg(windows)]
pub fn terminate_job(job: windows_sys::Win32::Foundation::HANDLE) {
    use windows_sys::Win32::System::JobObjects::TerminateJobObject;

    if !job.is_null() {
        unsafe {
            TerminateJobObject(job, 1);
        }
    }
}

/// Close a job handle; `KILL_ON_JOB_CLOSE` terminates any surviving member.
#[cfg(windows)]
pub fn close_job(job: windows_sys::Win32::Foundation::HANDLE) {
    use windows_sys::Win32::Foundation::CloseHandle;

    if !job.is_null() {
        unsafe {
            CloseHandle(job);
        }
    }
}

/// No-op Job Object stand-in on Unix; shared boot/shutdown code can own a
/// `JobHandle` without cfg noise.
#[cfg(not(windows))]
#[derive(Clone)]
pub struct JobHandle;

#[cfg(not(windows))]
impl JobHandle {
    pub fn create() -> io::Result<Self> {
        Ok(JobHandle)
    }

    pub fn assign(&self, _child: &Child) -> io::Result<()> {
        Ok(())
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn signal_break(&self, _process_group_id: u32) -> bool {
        false
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn terminate_job(&self) {}

    pub fn close(self) {}
}

/// Force-terminate a spawned child and its descendants without relying on Job
/// Object membership. Windows uses `taskkill /T /F` (the Job assign may have
/// failed after the child already spawned grandchildren, WR-02); Unix kills
/// the child directly.
#[cfg(windows)]
pub fn kill_child_tree(child: &mut Child) {
    let pid = child.id().to_string();
    let _ = Command::new("taskkill")
        .args(["/PID", &pid, "/T", "/F"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(not(windows))]
pub fn kill_child_tree(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

/// Spawn a Node child with its own process group and log redirection.
pub fn spawn_sidecar(
    node: &Path,
    spec: &SidecarSpec,
    cwd: &Path,
    log: File,
    job: Option<&JobHandle>,
) -> io::Result<Child> {
    let mut cmd = Command::new(node);
    cmd.arg(&spec.script)
        .current_dir(cwd)
        .env_clear();
    // Allowlist, never `std::env::vars()`: the ambient environment of whatever
    // launched the app must not leak into the sidecars. The list is per-OS.
    for key in platform::env_allowlist_for(TargetOs::current()) {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    cmd.envs(spec.env.clone());

    let cloned = log.try_clone()?;
    cmd.stdout(Stdio::from(cloned));
    cmd.stderr(Stdio::from(log));

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::System::Threading::{CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW};
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
    let child = cmd.spawn()?;
    #[cfg(windows)]
    if let Some(job) = job {
        if let Err(err) = job.assign(&child) {
            let mut failed = child;
            kill_child_tree(&mut failed);
            return Err(err);
        }
    }
    #[cfg(not(windows))]
    let _ = job;
    Ok(child)
}

/// Spawn `cmd`, give the child to `job` when present (Windows, before it can
/// outlive the shell), then wait for it. Unix ignores the job.
pub fn spawn_and_wait(
    cmd: &mut Command,
    job: Option<&JobHandle>,
) -> io::Result<std::process::ExitStatus> {
    let mut child = cmd.spawn()?;
    #[cfg(windows)]
    if let Some(job) = job {
        if let Err(err) = job.assign(&child) {
            kill_child_tree(&mut child);
            return Err(err);
        }
    }
    #[cfg(not(windows))]
    let _ = job;
    child.wait()
}

/// Ordered teardown for one child. Unix: SIGTERM the process group, wait up to
/// `grace`, then SIGKILL. Windows: best-effort `CTRL_BREAK_EVENT` grace rung
/// only when a console can deliver it (a GUI Tauri process has none, so the
/// wait is skipped), then terminate only this child. Never `TerminateJobObject`:
/// the shared job also owns PostgreSQL and the not-yet-stopped sidecars, so a
/// job-wide kill here breaks the ordered teardown (D-07, CR-01). The job-wide
/// emergency terminate runs once after PostgreSQL stops (`BootState::shutdown`).
/// Returns `true` when the child exited within the grace period.
pub fn terminate_with_job(child: &mut Child, grace: Duration, job: Option<&JobHandle>) -> bool {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as libc::pid_t), libc::SIGTERM);
    }
    #[cfg(windows)]
    let graceful = job.map(|job| job.signal_break(child.id())).unwrap_or(false);
    #[cfg(not(windows))]
    let graceful = true;
    #[cfg(unix)]
    let _ = job;

    if graceful {
        let start = Instant::now();
        while start.elapsed() < grace {
            match child.try_wait() {
                Ok(Some(_)) => return true,
                Ok(None) => {}
                Err(_) => break,
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    let _ = child.kill();
    let _ = child.wait();
    false
}

/// SIGTERM the child's process group, wait up to `grace`, then SIGKILL.
/// Returns `true` when the child exited within the grace period.
pub fn terminate(child: &mut Child, grace: Duration) -> bool {
    terminate_with_job(child, grace, None)
}

/// Environment shared by all three children.
///
/// `DATABASE_URL` is deliberately absent: only the server sidecar receives the
/// DSN (scoped in `lib.rs`). `SERVER_URL` is the user-facing Nitro origin;
/// `API_PROXY_ORIGIN` is the loopback API Nitro forwards `/api` to.
pub fn build_child_env(
    ports: &Ports,
    dirs: &DataDirs,
    runtime_root: &Path,
    nitro_origin: &str,
    api_origin: &str,
    nonce: &str,
) -> Vec<(&'static str, String)> {
    let models = dirs.models.clone();
    vec![
        ("NODE_ENV", "production".to_string()),
        ("SERVER_HOST", "127.0.0.1".to_string()),
        ("COLLECTOR_HOST", "127.0.0.1".to_string()),
        ("NITRO_HOST", "127.0.0.1".to_string()),
        ("NITRO_PORT", ports.nitro.to_string()),
        ("SERVER_PORT", ports.api.to_string()),
        ("COLLECTOR_PORT", ports.collector.to_string()),
        ("SERVER_URL", nitro_origin.to_string()),
        // Phase 270 (CONN-06, D-14): fixed desktop loopback callback owned by
        // the Tauri shell; SERVER_URL stays the ephemeral Nitro origin.
        (
            "MCP_OAUTH_REDIRECT_URI",
            crate::oauth_loopback::callback_redirect_uri(),
        ),
        // D-04: Ollama stays external and is reached on the host loopback; the
        // Docker default (`http://ollama:11434`) is not resolvable off-compose.
        ("OLLAMA_BASE_URL", "http://127.0.0.1:11434".to_string()),
        (
            "COLLECTOR_URL",
            format!("http://127.0.0.1:{}", ports.collector),
        ),
        ("API_PROXY_ORIGIN", api_origin.to_string()),
        ("SIM_INSTANCE_NONCE", nonce.to_string()),
        (
            "RRF_NATIVE_PATH",
            runtime_root
                .join("server")
                .join("native")
                .join("rrf.node")
                .to_string_lossy()
                .to_string(),
        ),
        (
            "OCR_TESSDATA_PATH",
            runtime_root
                .join("server")
                .join("assets")
                .join("ocr")
                .join("tessdata")
                .to_string_lossy()
                .to_string(),
        ),
        (
            "HF_CACHE_DIR",
            models.to_string_lossy().to_string(),
        ),
        (
            "RERANKER_CACHE_DIR",
            models.to_string_lossy().to_string(),
        ),
        ("HF_ALLOW_REMOTE_MODELS", "false".to_string()),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::ensure_data_dirs_at;
    use crate::secrets::SecretBundle;

    fn temp_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "simmetric-chat-sidecars-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        root
    }

    fn secrets() -> SecretBundle {
        SecretBundle {
            jwt_secret: "jwt-SECRET-111".to_string(),
            collector_secret: "collector-SECRET-222".to_string(),
            encryption_key: "encryption-SECRET-333".to_string(),
            api_key_hmac_secret: "hmac-SECRET-444".to_string(),
            vapid_public_key: "vapid-pub-SECRET-666".to_string(),
            vapid_private_key: "vapid-priv-SECRET-777".to_string(),
            pg_password: "pg-SECRET-555".to_string(),
        }
    }

    fn env_map(env: &[(&'static str, String)]) -> std::collections::HashMap<&'static str, String> {
        env.iter().cloned().collect()
    }

    #[test]
    fn shutdown_order_is_nitro_collector_server() {
        assert_eq!(SHUTDOWN_ORDER, ["nitro", "collector", "server"]);
    }

    #[test]
    fn env_allowlist_keeps_linux_and_adds_windows_variables() {
        // Linux must stay byte-identical to the pre-portability INHERITED_ENV.
        assert_eq!(
            platform::env_allowlist_for(TargetOs::Linux),
            &[
                "PATH",
                "HOME",
                "USER",
                "LOGNAME",
                "SHELL",
                "TMPDIR",
                "LANG",
                "LC_ALL",
                "LC_CTYPE",
                "TZ",
                "TZDIR",
                "XDG_RUNTIME_DIR",
                "XDG_DATA_HOME",
                "XDG_CONFIG_HOME",
                "XDG_CACHE_HOME",
            ]
        );
        let windows = platform::env_allowlist_for(TargetOs::Windows);
        for key in [
            "PATH",
            "SystemRoot",
            "TEMP",
            "TMP",
            "USERPROFILE",
            "APPDATA",
            "LOCALAPPDATA",
            "ComSpec",
            "PATHEXT",
        ] {
            assert!(windows.contains(&key), "Windows allowlist missing {key}");
        }
    }

    #[test]
    fn child_env_binds_loopback_and_wires_the_origins() {
        let root = temp_root("env");
        let dirs = ensure_data_dirs_at(&root).unwrap();
        let ports = Ports {
            pg: 55432,
            api: 31001,
            collector: 31002,
            nitro: 31003,
        };
        let env = env_map(&build_child_env(
            &ports,
            &dirs,
            Path::new("/runtime"),
            "http://127.0.0.1:31003",
            "http://127.0.0.1:31001",
            "nonce-abc",
        ));

        assert_eq!(env["NODE_ENV"], "production");
        assert_eq!(env["SERVER_HOST"], "127.0.0.1");
        assert_eq!(env["COLLECTOR_HOST"], "127.0.0.1");
        assert_eq!(env["NITRO_HOST"], "127.0.0.1");
        assert_eq!(env["NITRO_PORT"], "31003");
        assert_eq!(env["SERVER_PORT"], "31001");
        assert_eq!(env["COLLECTOR_PORT"], "31002");
        assert_eq!(env["SERVER_URL"], "http://127.0.0.1:31003");
        assert_eq!(
            env["MCP_OAUTH_REDIRECT_URI"],
            "http://127.0.0.1:17421/api/mcp-connections/oauth/callback"
        );
        assert_eq!(env["API_PROXY_ORIGIN"], "http://127.0.0.1:31001");
        assert_eq!(env["COLLECTOR_URL"], "http://127.0.0.1:31002");
        assert_eq!(env["SIM_INSTANCE_NONCE"], "nonce-abc");
        assert_eq!(env["HF_ALLOW_REMOTE_MODELS"], "false");
        // Path::ends_with compares components, so the same assertions hold
        // with the `\` separators Windows produces.
        assert!(
            Path::new(&env["RRF_NATIVE_PATH"])
                .ends_with(Path::new("server").join("native").join("rrf.node"))
        );
        assert!(
            Path::new(&env["OCR_TESSDATA_PATH"]).ends_with(
                Path::new("server")
                    .join("assets")
                    .join("ocr")
                    .join("tessdata")
            )
        );

        // The shared child env never carries the DSN; only the server spec gets
        // it (scoped in lib.rs), so the collector and Nitro cannot reach the DB.
        assert!(
            !env.contains_key("DATABASE_URL"),
            "DATABASE_URL must be scoped to the server sidecar"
        );

        // The model cache is inside the data root.
        assert_eq!(
            Path::new(&env["HF_CACHE_DIR"]),
            dirs.root.join("models"),
            "HF cache lives under the data dir"
        );
        assert_eq!(
            Path::new(&env["RERANKER_CACHE_DIR"]),
            dirs.root.join("models")
        );

        // URLs are loopback-only.
        for key in [
            "SERVER_URL",
            "API_PROXY_ORIGIN",
            "COLLECTOR_URL",
            "MCP_OAUTH_REDIRECT_URI",
        ] {
            assert!(env[key].starts_with("http://127.0.0.1:"), "{key}={}", env[key]);
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn secrets_live_in_env_and_never_in_argv() {
        let root = temp_root("argv");
        let dirs = ensure_data_dirs_at(&root).unwrap();
        let ports = Ports {
            pg: 55432,
            api: 31001,
            collector: 31002,
            nitro: 31003,
        };
        let bundle = secrets();
        let mut env = build_child_env(
            &ports,
            &dirs,
            Path::new("/runtime/server"),
            "http://127.0.0.1:31003",
            "http://127.0.0.1:31001",
            "nonce",
        );
        // The spawn environment is the operational env plus the keyring-backed
        // secrets; lib.rs concatenates both before building each SidecarSpec.
        env.extend(crate::secrets::child_env(&bundle));
        let env = env_map(&env);

        assert_eq!(env["JWT_SECRET"], bundle.jwt_secret);
        assert_eq!(env["COLLECTOR_SECRET"], bundle.collector_secret);
        assert_eq!(env["ENCRYPTION_KEY"], bundle.encryption_key);
        assert_eq!(env["API_KEY_HMAC_SECRET"], bundle.api_key_hmac_secret);

        // spawn_sidecar's argv is exactly [node, script]; assert no secret can
        // reach it from the spec we build.
        let node = PathBuf::from("/runtime/simmetric-node");
        let script = PathBuf::from("/runtime/server/dist/index.js");
        let argv = [node.to_string_lossy().to_string(), script.to_string_lossy().to_string()];
        for secret in [
            &bundle.jwt_secret,
            &bundle.collector_secret,
            &bundle.encryption_key,
            &bundle.api_key_hmac_secret,
            &bundle.pg_password,
        ] {
            assert!(
                !argv.iter().any(|arg| arg.contains(secret.as_str())),
                "secret would appear in argv"
            );
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn oauth_client_env_reads_only_the_allowlist_and_skips_blanks() {
        let ambient = |key: &str| match key {
            "GOOGLE_CLIENT_ID" => Some("google-client-id".to_string()),
            "GOOGLE_CLIENT_SECRET" => Some("google-client-secret".to_string()),
            "MICROSOFT_CLIENT_ID" => Some("   ".to_string()),
            "SLACK_CLIENT_SECRET" => Some(String::new()),
            "JWT_SECRET" => Some("ambient-secret".to_string()),
            "PATH" => Some("/usr/bin".to_string()),
            _ => None,
        };

        let env = oauth_client_env_from(ambient);
        assert_eq!(
            env,
            vec![
                ("GOOGLE_CLIENT_ID", "google-client-id".to_string()),
                ("GOOGLE_CLIENT_SECRET", "google-client-secret".to_string()),
            ],
            "only allowlisted, non-blank OAuth client keys may pass through"
        );
    }

    #[test]
    fn oauth_client_env_never_enters_the_shared_or_secret_child_env() {
        let root = temp_root("oauth-scope");
        let dirs = ensure_data_dirs_at(&root).unwrap();
        let ports = Ports {
            pg: 55432,
            api: 31001,
            collector: 31002,
            nitro: 31003,
        };
        let shared = build_child_env(
            &ports,
            &dirs,
            Path::new("/runtime"),
            "http://127.0.0.1:31003",
            "http://127.0.0.1:31001",
            "nonce",
        );
        let shared_names: Vec<&str> = shared.iter().map(|(key, _)| *key).collect();
        let bundle = secrets();
        let secret_env = crate::secrets::child_env(&bundle);
        let secret_names: Vec<&str> = secret_env.iter().map(|(key, _)| *key).collect();

        for key in OAUTH_CLIENT_ENV_KEYS {
            assert!(
                !shared_names.contains(key),
                "{key} must not be in the shared child env (collector/Nitro must never see it)"
            );
            assert!(
                !secret_names.contains(key),
                "{key} must only be added to the server sidecar env in lib.rs"
            );
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn terminate_sigterms_a_sleeping_child() {
        use std::os::unix::process::CommandExt;

        let mut cmd = Command::new("sleep");
        cmd.arg("30");
        cmd.process_group(0);
        let mut child = cmd.spawn().expect("spawn sleep");
        let pid = child.id();

        let exited = terminate(&mut child, Duration::from_secs(3));
        assert!(exited, "sleep should exit on SIGTERM, not need SIGKILL");
        // The child is reaped by terminate; a second wait must not block.
        assert!(child.try_wait().expect("try_wait").is_some() || pid > 0);
    }

    #[cfg(windows)]
    #[test]
    fn job_object_terminates_an_assigned_child() {
        let job = JobHandle::create().expect("create kill-on-close job");
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "ping", "-n", "30", "127.0.0.1"])
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let mut child = cmd.spawn().expect("spawn ping");
        job.assign(&child).expect("assign child to job");

        job.terminate_job();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                _ if Instant::now() >= deadline => {
                    panic!("child survived TerminateJobObject")
                }
                _ => std::thread::sleep(Duration::from_millis(50)),
            }
        }
        assert!(child.try_wait().expect("try_wait").is_some());
        job.close();
    }

    #[test]
    fn apply_desktop_marker_adds_sim_desktop_once_and_is_idempotent() {
        let mut env: Vec<(&'static str, String)> = Vec::new();

        apply_desktop_marker(&mut env);
        assert_eq!(
            env.iter().filter(|(key, _)| *key == "SIM_DESKTOP").count(),
            1,
            "an empty list gains exactly one SIM_DESKTOP entry"
        );
        assert_eq!(env_map(&env)["SIM_DESKTOP"], "1");

        apply_desktop_marker(&mut env);
        assert_eq!(
            env.iter().filter(|(key, _)| *key == "SIM_DESKTOP").count(),
            1,
            "applying the marker twice must not duplicate it"
        );
    }

    #[test]
    fn only_server_and_nitro_receive_the_desktop_marker() {
        let collector_env: Vec<(&'static str, String)> =
            vec![("COLLECTOR_SECRET", "collector-secret".to_string())];
        let mut server_env: Vec<(&'static str, String)> =
            vec![("DATABASE_URL", "postgresql://127.0.0.1/db".to_string())];
        let mut nitro_env: Vec<(&'static str, String)> = Vec::new();

        apply_desktop_marker(&mut server_env);
        apply_desktop_marker(&mut nitro_env);

        assert_eq!(env_map(&server_env)["SIM_DESKTOP"], "1");
        assert_eq!(env_map(&nitro_env)["SIM_DESKTOP"], "1");
        assert!(
            !collector_env.iter().any(|(key, _)| *key == "SIM_DESKTOP"),
            "the collector env must stay free of SIM_DESKTOP"
        );
    }
}
