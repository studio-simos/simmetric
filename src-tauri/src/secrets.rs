// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! OS-keyring secrets (D-02, research OQ5/OQ6, Pitfall 13).
//!
//! The desktop mirrors `docker/provision-encryption-key.sh`'s precedence —
//! operator value wins, persisted value next, generate once — but stores the
//! result in the platform keyring (Secret Service on Linux via keyring 4's
//! `v1` feature) instead of a plaintext file. If the keyring is unavailable the
//! shell fails closed with an actionable message; there is no plaintext
//! fallback in the shipped code.

use rand::rngs::OsRng;
use rand::TryRngCore;

/// Keyring service name.
pub const KEYRING_SERVICE: &str = "simmetric-chat";

/// Failure while loading or creating a secret.
#[derive(Debug)]
pub enum SecretError {
    /// The platform credential store could not be reached (Secret Service
    /// absent or locked). The shell fails closed; it never falls back to a
    /// plaintext file.
    KeyringUnavailable {
        /// The keyring service the shell owns (`KEYRING_SERVICE`).
        service: &'static str,
        /// The underlying DBus/keyring failure, for the boot log.
        detail: String,
    },
    /// The OS random source failed while generating a new secret.
    Random(String),
}

/// Where the boot error is recorded, named in the fail-closed message so the
/// user has somewhere actionable to look.
fn boot_log_hint() -> String {
    match crate::paths::data_root() {
        Ok(root) => crate::paths::log_path(&root, "desktop.log")
            .display()
            .to_string(),
        Err(_) => "~/.local/share/simmetric-chat/logs/desktop.log".to_string(),
    }
}

impl std::fmt::Display for SecretError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SecretError::KeyringUnavailable { service, detail } => write!(
                f,
                "System keyring unavailable for service '{service}': {detail}. \
                 Start the Secret Service (GNOME Keyring or KWallet) and retry; \
                 Simmetric Chat never falls back to a plaintext file. \
                 Boot log: {}",
                boot_log_hint()
            ),
            SecretError::Random(message) => {
                write!(f, "Could not generate a secret: {message}")
            }
        }
    }
}

impl std::error::Error for SecretError {}

/// The secrets the shell owns. `Debug` prints presence only, never the value.
pub struct SecretBundle {
    pub jwt_secret: String,
    pub collector_secret: String,
    pub encryption_key: String,
    pub api_key_hmac_secret: String,
    /// Used only to build `DATABASE_URL`; the admin tools use the trust socket.
    pub pg_password: String,
}

fn presence(value: &str) -> &'static str {
    if value.is_empty() {
        "unset"
    } else {
        "set"
    }
}

impl std::fmt::Debug for SecretBundle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SecretBundle")
            .field("jwt_secret", &presence(&self.jwt_secret))
            .field("collector_secret", &presence(&self.collector_secret))
            .field("encryption_key", &presence(&self.encryption_key))
            .field("api_key_hmac_secret", &presence(&self.api_key_hmac_secret))
            .field("pg_password", &presence(&self.pg_password))
            .finish()
    }
}

/// Get a keyring entry, mapping an unavailable store to a fail-closed error.
fn entry(account: &str) -> Result<keyring::Entry, SecretError> {
    keyring::Entry::new(KEYRING_SERVICE, account).map_err(|err| {
        SecretError::KeyringUnavailable {
            service: KEYRING_SERVICE,
            detail: format!("could not open entry '{KEYRING_SERVICE}'/'{account}': {err}"),
        }
    })
}

const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 (no line breaks), the shape `openssl rand -base64 32`
/// emits. `ENCRYPTION_KEY` must decode to exactly 32 bytes
/// (`packages/server/src/services/encryptionService.ts`), so every generated
/// secret is base64 rather than hex.
fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(BASE64_ALPHABET[((triple >> 18) & 0x3f) as usize] as char);
        out.push(BASE64_ALPHABET[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(BASE64_ALPHABET[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(BASE64_ALPHABET[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn generate_secret() -> Result<String, SecretError> {
    let mut bytes = [0u8; 32];
    OsRng
        .try_fill_bytes(&mut bytes)
        .map_err(|err| SecretError::Random(err.to_string()))?;
    Ok(base64_encode(&bytes))
}

/// Return the stored secret for `account`, or generate and persist a new
/// 32-byte secret on first use.
pub fn load_or_create(account: &str) -> Result<String, SecretError> {
    let entry = entry(account)?;
    match entry.get_password() {
        Ok(value) => Ok(value),
        Err(keyring::Error::NoEntry) => {
            let value = generate_secret()?;
            entry.set_password(&value).map_err(|err| {
                SecretError::KeyringUnavailable {
                    service: KEYRING_SERVICE,
                    detail: format!("could not persist '{KEYRING_SERVICE}'/'{account}': {err}"),
                }
            })?;
            Ok(value)
        }
        Err(err) => Err(SecretError::KeyringUnavailable {
            service: KEYRING_SERVICE,
            detail: format!("could not read '{KEYRING_SERVICE}'/'{account}': {err}"),
        }),
    }
}

/// Load (or create on first run) every secret the desktop needs.
pub fn load_bundle() -> Result<SecretBundle, SecretError> {
    Ok(SecretBundle {
        jwt_secret: load_or_create("jwt_secret")?,
        collector_secret: load_or_create("collector_secret")?,
        encryption_key: load_or_create("encryption_key")?,
        api_key_hmac_secret: load_or_create("api_key_hmac_secret")?,
        pg_password: load_or_create("pg_password")?,
    })
}

/// Secrets passed to child processes ONLY through the environment (T-265-06).
/// `pg_password` is deliberately absent: it is used only to build
/// `DATABASE_URL`.
pub fn child_env(bundle: &SecretBundle) -> Vec<(&'static str, String)> {
    vec![
        ("JWT_SECRET", bundle.jwt_secret.clone()),
        ("COLLECTOR_SECRET", bundle.collector_secret.clone()),
        ("ENCRYPTION_KEY", bundle.encryption_key.clone()),
        ("API_KEY_HMAC_SECRET", bundle.api_key_hmac_secret.clone()),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bundle() -> SecretBundle {
        SecretBundle {
            jwt_secret: "jwt-value-111".to_string(),
            collector_secret: "collector-value-222".to_string(),
            encryption_key: "encryption-value-333".to_string(),
            api_key_hmac_secret: "hmac-value-444".to_string(),
            pg_password: "pg-value-555".to_string(),
        }
    }

    #[test]
    fn child_env_maps_the_four_child_secrets() {
        let env = child_env(&bundle());
        let names: Vec<&str> = env.iter().map(|(name, _)| *name).collect();
        assert_eq!(
            names,
            vec![
                "JWT_SECRET",
                "COLLECTOR_SECRET",
                "ENCRYPTION_KEY",
                "API_KEY_HMAC_SECRET",
            ]
        );
        assert_eq!(env[0].1, "jwt-value-111");
        assert!(
            !names.contains(&"PGPASSWORD"),
            "pg_password must never be exported to children"
        );
    }

    #[test]
    fn debug_prints_presence_never_values() {
        let rendered = format!("{:?}", bundle());
        assert!(rendered.contains("jwt_secret: \"set\""));
        for value in [
            "jwt-value-111",
            "collector-value-222",
            "encryption-value-333",
            "hmac-value-444",
            "pg-value-555",
        ] {
            assert!(!rendered.contains(value), "Debug leaked {value}: {rendered}");
        }
    }

    #[test]
    fn generated_secret_is_base64_of_exactly_32_bytes() {
        // ENCRYPTION_KEY must decode to 32 raw bytes: hex (64 chars) would be
        // rejected by encryptionService.ts. 32 bytes -> 43 base64 chars + '='.
        let secret = generate_secret().expect("generate");
        assert_eq!(secret.len(), 44, "32 bytes base64 is 44 chars: {secret}");
        assert!(secret.ends_with('='), "one pad char: {secret}");
        let non_padding = secret.chars().rev().skip_while(|c| *c == '=').count();
        assert_eq!(non_padding * 6 / 8, 32, "decodes to 32 bytes: {secret}");
        assert!(
            secret
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '/' || c == '='),
            "valid base64 alphabet: {secret}"
        );
    }

    #[test]
    fn keyring_error_names_the_service_secret_service_and_log_path() {
        let err = SecretError::KeyringUnavailable {
            service: KEYRING_SERVICE,
            detail: "DBus session bus is not reachable".to_string(),
        };
        let message = err.to_string();
        assert!(
            message.contains("Secret Service"),
            "names the Secret Service requirement: {message}"
        );
        assert!(
            message.contains(KEYRING_SERVICE),
            "names the service: {message}"
        );
        assert!(
            message.contains("desktop.log"),
            "names the boot log to inspect: {message}"
        );
        assert!(
            message.contains("plaintext"),
            "states there is no plaintext fallback: {message}"
        );
    }
}
