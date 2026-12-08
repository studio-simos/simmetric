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
    /// absent or locked). Fail closed; never fall back to a file.
    KeyringUnavailable(String),
    /// The OS random source failed while generating a new secret.
    Random(String),
}

impl std::fmt::Display for SecretError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SecretError::KeyringUnavailable(message) => write!(
                f,
                "System keyring unavailable: {message}. Start the Secret Service \
                 (GNOME Keyring or KWallet) and retry; Simmetric Chat does not \
                 fall back to a plaintext file."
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
        SecretError::KeyringUnavailable(format!(
            "could not open entry '{KEYRING_SERVICE}'/'{account}': {err}"
        ))
    })
}

fn generate_secret() -> Result<String, SecretError> {
    let mut bytes = [0u8; 32];
    OsRng
        .try_fill_bytes(&mut bytes)
        .map_err(|err| SecretError::Random(err.to_string()))?;
    let mut out = String::with_capacity(64);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    Ok(out)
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
                SecretError::KeyringUnavailable(format!(
                    "could not persist '{KEYRING_SERVICE}'/'{account}': {err}"
                ))
            })?;
            Ok(value)
        }
        Err(err) => Err(SecretError::KeyringUnavailable(format!(
            "could not read '{KEYRING_SERVICE}'/'{account}': {err}"
        ))),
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
}
