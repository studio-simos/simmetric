# LDAP Authentication (Enterprise)

LDAP/Active Directory authentication lets users sign in with their corporate directory credentials. It ships as an **enterprise-tier feature**: the LDAP login route, connection pool, and role sync live in the private `@simmetric-chat/enterprise` plugin (see [`docs/ENTERPRISE_PLUGIN.md`](ENTERPRISE_PLUGIN.md) for the delivery model). A community build serves local-auth fallback for the same endpoint when the LDAP provider is staged in the DB or configured env-only with fallback enabled, but LDAP itself validates credentials against the directory only when the enterprise plugin is installed.

This guide is operator-focused: how to connect Simmetric Chat to Active Directory, OpenLDAP, or FreeIPA, how to map directory groups to application roles, and how to verify the wiring — no code dumps.

---

## 1. How it works (operator view)

- Authentication is **direct-bind only**: Simmetric Chat binds to the directory as a service account, searches for the user, then binds **as the user** with the entered password. The directory is the single source of truth for the password — there is **no password-hash sync mode** (it is deliberately not implemented).
- On first successful login the user is provisioned locally (JIT): a local account shell, membership in the default organization, a personal workspace, and roles derived from the **group→role mapping** below.
- Group→role sync runs at login and, when the admin enables it, on a schedule (opt-in, off by default; default interval 60 minutes, validated minimum 5 and maximum 1440 — see §6c). Grants created by LDAP carry `assignedVia: "ldap"`; **only those rows are ever revoked** by a later sync — roles an admin granted manually (`assignedVia: "manual"`) survive every sync.
- **Fallback**: if the directory is unreachable or the service bind fails, and the admin left **Fall back to local auth** enabled (`ldapFallbackToLocal`, default on; the `LDAP_FALLBACK_TO_LOCAL` env key overrides the DB row), the same login request is served by the platform's local authentication — an LDAP outage never takes local login down. Fallback works both for a provider staged in the DB (an `SsoConfig` row with `provider: "ldap"`) and for an **env-only** deployment (no `SsoConfig` row, any `LDAP_*` key set — see §2); a staged SAML/OIDC row stays authoritative even when `LDAP_*` keys are present. With fallback disabled, an outage returns the uniform 401 and local auth never runs. A local account with no MFA enrollment signs in with its local password on this path. An **MFA-enrolled** local user — and a not-yet-enrolled user covered by the admin 2FA policy (`MFA_POLICY`) — cannot complete sign-in here, because the LDAP sign-in client has no way to render a core TOTP challenge or the enrollment step. Core TOTP and the global admin policy are enforced on the composite LDAP path exactly as on the local login: a core challenge or enrollment requirement maps to a typed `403 { "error": "...", "code": "mfa_sso_deferred" }`, an active lockout to `403 { "code": "mfa_locked", "retryAfterSeconds" }`, and an unavailable security check to `503 { "code": "mfa_unavailable" }` — each audited server-side as `ldap.login.mfa_blocked` with the typed code. No session token, plugin asset cookie or challenge body is returned, and SSO/LDAP cannot complete the core TOTP challenge (recovery codes are accepted only on the native login challenge). These MFA arms are the one case where the body differs from both the local-failure body and the enterprise LDAP path's uniform `401 { error: "Invalid credentials" }`. Apart from those MFA arms, the response body is identical whether LDAP or local auth served the request (no path disclosure).
- **Single provider**: SSO is a singleton — configuring LDAP while SAML/OIDC is enabled (or vice versa) is rejected. One provider at a time.

## 2. Enable path

Two equivalent paths (env overrides DB per-field; both feed the same resolver):

- **Admin panel (recommended)**: *Admin → Settings → SSO* — select the **LDAP** provider, fill the connection fields, paste the custom CA PEM if your certificates are not publicly trusted, optionally add group→role mapping rows, then **Save**. Use the **Test connection** button (§6b) before and after saving.
- **Environment**: set any of the `LDAP_*` variables in the root `.env` (see [`docs/CONFIGURATION.md`](CONFIGURATION.md) — the LDAP section lists all 10 keys). Setting any `LDAP_*` key marks the env layer active and it overrides the DB row per-field. Restart the server after changing env.

### Connection fields reference

The table below pairs each admin-panel connection field with its environment key, default, and operator notes — the same 10 keys documented in [`docs/CONFIGURATION.md`](CONFIGURATION.md) (names and defaults match byte-for-byte). All keys are optional: when unset, the admin SSO panel (DB path) remains the source of truth.

| Env key | Admin-panel field | Default | Notes |
|---------|-------------------|---------|-------|
| `LDAP_URL` | Directory URL | — | `ldap://host:389` (with **Use STARTTLS**) or `ldaps://host:636`. Setting any `LDAP_*` key marks the env layer active — it overrides the DB `SsoConfig` row per-field. |
| `LDAP_BIND_DN` | Bind DN | — | Service-account bind DN — a dedicated read/service user, **not** a personal user account. |
| `LDAP_BIND_PASSWORD` | Bind password | — | Plaintext env secret (empty string = unset). The env path has no at-rest encryption — file secrecy is the operator's responsibility; preferred carrier over DB ciphertext. |
| `LDAP_SEARCH_BASE` | Base DN (users) | — | User search base DN, e.g. `dc=example,dc=com`. |
| `LDAP_SEARCH_FILTER` | User filter | `(uid={{username}})` | Every `{{username}}` occurrence is substituted at login with the RFC-4515-escaped entered username; multiple placeholders are supported and no count is validated. AD default: `(sAMAccountName={{username}})`. |
| `LDAP_GROUP_SEARCH_BASE` | Group base DN | — | Group search base DN, e.g. `ou=groups,dc=example,dc=com`. |
| `LDAP_GROUP_SEARCH_FILTER` | Group filter | `(member={{dn}})` | `{{dn}}` = the user's DN. AD nested groups need the transitive filter `(member:1.2.840.113556.1.4.1941:={{dn}})`. |
| `LDAP_USE_TLS` | Use STARTTLS | follows the URL scheme: `true` for `ldap://`, `false` for `ldaps://` | STARTTLS upgrade on `ldap://` URLs. The two TLS modes are mutually exclusive: with an `ldaps://` URL the connection is already TLS, so an unset value resolves to `false` and is accepted; only an explicit `true` (env var or the stored DB field) alongside an `ldaps://` URL is rejected by the config validator with an `LdapConfigError` (see §3). Disabled by `false` / `0` / `no` / `off` / empty. |
| `LDAP_ACCEPT_CERT` | Custom CA PEM | — | CA certificate PEM for certificate-validated TLS (concatenate blocks for chains). Strict validation by default — there is no TLS-bypass switch. |
| `LDAP_FALLBACK_TO_LOCAL` | Fall back to local auth | `true` | Break-glass: serve the login via local auth when the directory is unreachable or the service bind fails. Disabled by `false` / `0` / `no` / `off` / empty. |

Certificate trust — the **Custom CA PEM** field (`LDAP_ACCEPT_CERT`) — is where LDAPS/STARTTLS certificate handling lives; the per-IdP CA sources are documented in §3.1-3.3 (AD: export from `certsrv`; OpenLDAP: `/etc/ssl/certs/` or the CA's `ca.crt`; FreeIPA: `/etc/ipa/ca.crt`). Certificates are always strictly validated; install the CA chain, never disable validation.

## 3. Per-IdP connection guides

> **STARTTLS vs LDAPS:** the two TLS modes are mutually exclusive. With an `ldaps://` URL the connection is TLS from the first byte, so **Use STARTTLS** must not be enabled: leave `LDAP_USE_TLS` unset — the default follows the URL scheme and resolves to `false` for `ldaps://` — or set it to `false` explicitly. Only an explicit `true` alongside an `ldaps://` URL is rejected by the config validator. STARTTLS applies only to `ldap://` URLs, upgrading the plaintext connection before the bind (see §3.1).

### 3.1 Active Directory

**Connection**

- URL: `ldaps://dc01.example.com:636` (recommended) or `ldap://dc01.example.com:389` with **Use STARTTLS** enabled.
- Port `636` = LDAPS (TLS from the first byte). Port `389` + STARTTLS upgrades the plaintext connection before binding. The two are mutually exclusive and the STARTTLS default follows the scheme, so with an `ldaps://` URL you can leave **Use STARTTLS** unset (it resolves to off) or set it off — only an explicit `true` alongside `ldaps://` is rejected by the config validator.
- Bind DN (service account): `cn=simmetric-reader,ou=services,dc=example,dc=com` — a dedicated read-only account, **not** a personal user account.

**Certificate trust (LDAPS + STARTTLS)**

- Certificates are strictly validated. If your DC uses an internal CA, obtain the CA certificate chain (e.g. export from `certsrv` or `certutil -dc ca` / the enterprise CA web enrolment page) and paste the PEM into the **Custom CA PEM** field (env: `LDAP_ACCEPT_CERT`). Multiple CAs are supported: concatenate the PEM blocks.
- Do **not** work around TLS failures by disabling validation — the deployment forbids it and the code never exposes such a switch. Install the CA certificate instead.
- For `ldap://` + STARTTLS the same CA trust applies; AD refuses LDAP binds without signing/sealing in many configurations, so prefer LDAPS.

**Search filter**

- Default user filter: `(sAMAccountName={{username}})`
- `{{username}}` is substituted at login time with the RFC-4515-escaped entered username. All occurrences are replaced (a multi-placeholder filter such as `(|(uid={{username}})(mail={{username}}))` works); no placeholder count is validated.
- Base DN example: `dc=example,dc=com`

**Group membership — the AD variance (read this before mapping roles)**

AD populates the user entry's **`memberOf`** attribute with the user's **direct** group memberships only:

- Members of a group through **nesting** (group-in-group) do **not** appear in `memberOf` on the user entry. If your role mapping targets a parent group, nested members silently miss the mapped role.
- To reach nested membership, AD supports the **transitive filter** on the **group side**: `(member:1.2.840.113556.1.4.1941:={{dn}})` (the LDAP_MATCHING_RULE_IN_CHAIN OID). Set the group search filter to that string if you rely on nested groups.
- Verify with **Test connection** — the `groupsFound` row only reports whether the group search **call succeeded**. It is `true` whenever the search ran, even when it matched zero groups; `false` means the group base is unset or the search threw, and it is also `false` whenever an earlier stage never reached the group search — LDAP unconfigured or config resolution failed, the service bind failed, or the user search threw (in which case the rest of the checklist is false too, except that `reachable`/`bindOk` stay `true` after a thrown user search). The match count (`groupCount`) is returned but not rendered by the panel, so a wrong-but-valid group filter — for example a non-transitive `member={{dn}}` on AD — shows a green `groupsFound` row while mapping nothing. Confirm nested membership directly with `ldapsearch` rather than relying on this row.

### 3.2 OpenLDAP

**Connection**

- URL: `ldaps://ldap.example.com:636` or `ldap://ldap.example.com:389` + **Use STARTTLS** enabled. Mutual exclusivity as above.
- Service bind DN: `cn=simmetric-reader,ou=services,dc=example,dc=com`.

**Certificate trust**

- Export your CA certificate (`/etc/ssl/certs/` or your CA's `ca.crt`), paste the PEM into **Custom CA PEM**. `cn=config` servers may also require `olcTLSCACertificateFile` server-side; that is directory administration, outside this app's scope — the app only needs the CA chain to validate the presented certificate.

**Search filter**

- User filter default: `(uid={{username}})`
- Base DN example: `ou=people,dc=example,dc=com`

**Groups**

- OpenLDAP exposes membership on the **group entry** via the `member` attribute (the user entry does not carry `memberOf` by default). The default group filter `(member={{dn}})` — where `{{dn}}` is the user's DN — matches this layout and normally works unchanged.
- If your groups use `memberUid` (RFC 2307 `posixGroup`), set the group base to your `ou=groups` tree and use a group filter of `(memberUid={{dn}})` **only if your directory stores full DNs there** — note the group search substitutes **`{{dn}}` only** (`{{username}}` is substituted in the user filter, not in the group filter). For `posixGroup`, prefer a filter on the group's `memberUid` matching the probe user's uid as returned by your user filter.
- OpenLDAP ACLs may restrict reading `member` for anonymous/service binds. Make sure the service account can read the group entries; otherwise the group search succeeds with zero matches, which the Test connection panel does not surface — `groupsFound` still reads `true` and its `groupCount` of 0 is not rendered. Verify membership directly with `ldapsearch` using the service credentials.

### 3.3 FreeIPA

**Connection**

- URL: `ldaps://ipa.example.com:636` or `ldap://ipa.example.com:389` + **Use STARTTLS**. FreeIPA enforces TLS for binds in most deployments — prefer LDAPS.
- Service bind DN: `uid=simmetric-reader,cn=sysaccounts,cn=etc,dc=example,dc=com` (a **system account**, not a staged user).

**Certificate trust**

- FreeIPA ships its own CA (`/etc/ipa/ca.crt` on the IPA server). Paste that PEM into **Custom CA PEM**. Regenerate/re-trust after IPA CA renewal.

**Search filter**

- User filter default: `(uid={{username}})`
- Base DN example: `cn=users,cn=accounts,dc=example,dc=com`

**Groups**

- Like OpenLDAP, membership lives on the **group side**: the default group filter `(member={{dn}})` with group base `cn=groups,cn=accounts,dc=example,dc=com` works out of the box.
- `memberOf` is present on user entries too (FreeIPA manages it), so both directions resolve; the group-side search is the shipped default.

## 4. Group→role mapping walkthrough

1. **Admin → Settings → SSO → LDAP → Mappings**: each row is a directory group DN → application role pair. Add rows for every group that should carry a role.
2. Copy group DNs exactly (case and spacing matter — the DN is matched as stored by the directory). The Test connection diagnostics render only boolean rows and never print raw directory strings, so read the group DNs straight from the directory (for example with `ldapsearch`) before pasting.
3. **Admin-role warning**: mapping a directory group to the built-in **admin** role grants full administration to everyone in that group at their next login. Grant/revoke counts — including an `adminGrants` count — are recorded in the `ldap.login.success` audit metadata after each login sync. Scheduled and manual sync runs emit a dedicated counts-only `ldap.sync.run` audit event (trigger, status, processed/granted/revoked/failed/skipped), and the last-admin guard emits `ldap.sync.last_admin_kept` when it skips a revocation (§6c), so mass-grant/mass-revoke events stay visible in the audit trail without directory strings or secrets.
4. **Provenance semantics**: grants made by sync are tagged `assignedVia: "ldap"`. A later sync (at each LDAP login, or on a scheduled/manual run when enabled — §6c) adds new mapped roles and revokes **only** rows tagged `ldap` whose group no longer maps for that user. **Manually granted roles are never removed by sync** — if a mapped role was granted manually, the grant survives even after the group mapping changes (the grant exists either way). The mapped group is the source of truth for `ldap` grants: a grant tagged `assignedVia: "ldap"` that an admin removed by hand is re-added by the next sync while its group still maps; `manual` and `sso` grants are never touched.
5. Mapping edits take effect at the user's **next LDAP login** or at the next scheduled sync run when the admin enabled it (§6c). The scheduled sync is opt-in and polling-only — push remains SCIM-only (see §6c).

## 5. Docker / air-gap reachability

The server runs in a container; the directory controller usually does not.

- **Host-native DC**: from the container, `localhost`/`127.0.0.1` is the container itself. Use `host.docker.internal` as the hostname (`ldap://host.docker.internal:389`). The repository's compose files do not define this alias: on plain Docker add `--add-host=host.docker.internal:host-gateway`, and in your own compose service add the equivalent `extra_hosts` entry (`host.docker.internal:host-gateway`).
- **Remote DC**: use the DC's IP or DNS name directly. Ensure the firewall allows the container host → DC on port 636 (LDAPS) or 389+STARTTLS.
- **Idle connection reaping**: a reaper runs in production. The enterprise plugin keeps a small pool of pre-bound service connections (§6) and registers an `ldap-pool-reaper` scheduler that health-checks idle clients every 60 s, re-binding or rebuilding ones that report unbound; the pool is torn down on server shutdown. The check only covers clients the client library reports as unbound — a socket a NAT/firewall device kills silently may still look bound until an operation on it fails, so the first service-path use after a long idle period can still pay a failure/rebuild. If your network kills idle connections aggressively, keep its idle timeout generous.
- **Air-gap**: everything is local. No phone-home, no telemetry — the plugin validates the license JWT locally (see [`docs/ENTERPRISE_PLUGIN.md`](ENTERPRISE_PLUGIN.md)).

## 6. Pool tuning notes

The connection pool exists for the **service path** (user search + group fetch). User password binds always use a fresh short-lived connection per login — one connection, one authenticated identity — and are never pooled.

- **Pool size**: fixed at **4** pre-bound service connections (module constant). Raising it is not configurable in v0.25; scale guidance: 4 covers hundreds of logins/minute — the user bind (the per-login cost) is outside the pool.
- **Timeouts**: 5 s connect timeout and 5 s per-operation timeout are set explicitly. A hanging operation fails fast and classifies as *unreachable*, which feeds the fallback arm (§1) instead of stalling the login.
- **Retry**: transient socket errors on the service path retry **once**. The user's credential bind is **never retried** (retries would trip AD's `badPwdCount` lockout on flaky networks).
- **Reaper**: `LdapConnectionPool.startReaper()` runs a 60 s interval that health-check binds idle clients and rebuilds ones that fail; the pool starts it from `start()`, and the plugin wires it to an `ldap-pool-reaper` scheduler whose stop clears the interval, plus a shutdown hook that destroys the pool. The check skips clients the library still reports as bound, so a silently killed idle socket may not be rebuilt until its next use — the first service-path operation after a long idle period can still pay the re-bind cost.
- **When to worry**: sustained `unreachable` stages in the audit log with the directory demonstrably up usually mean a firewall idle-kill (§5) or DNS flakiness, not pool exhaustion.

## 6b. Self-verification path (test connection)

1. Open **Admin → Settings → SSO → LDAP** and press **Test connection**. The request sends no form values — it evaluates the configuration saved on the server — so **Save** first if you changed any connection field.
2. The panel renders a 4-row diagnostics checklist — booleans only, never raw directory strings:
   - **reachable** — the service account could connect and bind.
   - **bindOk** — the service bind itself succeeded.
   - **userFound** — the probe username (default `administrator`) resolved against the user filter.
   - **groupsFound** — whether the group search call succeeded. It is `true` even when zero groups matched; `false` when the group base is unset or the search threw, and also when an earlier stage never reached the group search (LDAP unconfigured or config resolution failed, bind failure, or a thrown user search). The actual match count (`groupCount`) is returned but deliberately not rendered, so a green row does not prove the filter matched anything.
3. Reading the rows: `reachable: false` → network/TLS/CA problem (check §5 and the CA PEM); `bindOk: false` → wrong service DN/password; `userFound: false` → wrong base DN or filter (check the escaping of your filter — never paste unescaped special characters); `groupsFound: false` → the group base is unset or the group search threw, or an earlier stage never reached the group search (LDAP unconfigured or config resolution failed, bind failure, or a thrown user search) — not a filter miss. A wrong-but-valid group filter (AD nested membership without the transitive filter, or a `member` hidden by an ACL) reports `groupsFound: true` with zero matches, which this panel does not show; confirm it with `ldapsearch` and check the per-IdP notes in §3.
4. Stage codes from real logins (e.g. `unreachable`, `bindFailure`, `userNotFound`) are written **server-side only** — to the audit trail and the server log — never to the browser. On the server, look for `ldap.login.failed` entries with their `stage` metadata to diagnose a rejected login.

## 6c. Scheduled group sync and v1 limitations

- **Opt-in scheduled group sync (LDAP-F01, delivered)**: group→role sync runs **only when the admin opts in** in *Admin → Settings → SSO → LDAP* — it is **off by default** (`ldapGroupSyncEnabled = false`). The interval defaults to **60 minutes** and is validated server-side to a **minimum of 5** and a **maximum of 1440** minutes. Each due tick (and each manual run) polls mapped groups with **RFC 2696 pagination** for LDAP-linked users, under a **distributed run lease** (PostgreSQL advisory lock — one run at a time across replicas, shared with run-now) plus a **per-user lock shared with login sync** so the scheduled and login paths cannot apply roles concurrently for the same user. A run reads the `ldapDn` recorded at login and, for legacy links or a moved/renamed entry, falls back to an escaped user-filter search that self-heals `ldapDn`; users with `disabledAt` set are **skipped** without any directory query or write and their grants stay untouched (there is no separate soft-delete column — hard-deleted users have no IdP link). An unresolved DN or a missing directory entry is treated as a **failed user read**: that user is skipped with **no revocations**, counted in `failed`, and the account is **never auto-disabled**; a per-user fetch or paging failure skips only that user and the run continues, ending `"partial"` when `failed > 0`. The mapped group stays the source of truth for `ldap` grants (a hand-removed `assignedVia: "ldap"` grant is re-added by the next run; `manual` and `sso` grants are never touched). The **last-admin guard** skips only the single revocation that would leave zero active admins — an active admin is any non-disabled user holding the admin role through any `assignedVia` — auditing `ldap.sync.last_admin_kept`, and the rest of the run proceeds. The guard applies to **scheduled and manual runs only**: the login-time sync keeps its pre-existing unguarded contract (a login sync whose admin-group mapping was removed still revokes that user's `assignedVia: "ldap"` admin grant), and the guard's active-admin count is a best-effort check that concurrent logins can race. Auth-cache invalidation runs on grant/revoke deltas only (with Redis absent the auth cache reads the DB directly; an invalidation failure is bounded by the cache's 300 s TTL). Each run persists its status and processed/granted/revoked/failed/skipped counts on `SsoConfig` and emits a counts-only `ldap.sync.run` audit event; *Admin → Settings → SSO → LDAP* shows the last run and offers **Run sync now** (`POST /api/sso/ldap/sync/run` answers `202` when the run starts in the background, `409` when a run is already in progress, or `400` when LDAP group sync is not configured — provider disabled/switched or group search base unset, in which case no run or last-run state is recorded; `GET /api/sso/ldap/sync/status` is read-only). **Push remains SCIM-only**: there is no persistent search/syncrepl and no LDAP push — the schedule polls. To **disable** the sync, open *Admin → Settings → SSO → LDAP*, turn off **Run scheduled LDAP group sync** and press **Save** (or switch the provider away from LDAP); the change takes effect on the next scheduler tick without a restart. Live directory round-trips remain a manual operator verification; mocked-`ldapts` unit tests cover the contracts.
- **No referral chasing**: if your directory returns continuation referrals for out-of-scope subtrees, the search does not chase them. Keep base DNs tight; a referral is treated as a miss. Documented as a v1 limitation — not a configurable behavior.
- **No multi-provider coexistence**: exactly one SSO provider is active at a time (singleton). Enabling LDAP while SAML/OIDC is enabled (or vice versa) is rejected at save time.
- **No password-hash sync**: direct bind is the only authentication mode (§1).

## Related docs

- [`docs/CONFIGURATION.md`](CONFIGURATION.md) — the `LDAP_*` environment variables (all 10 keys, precedence, secret posture).
- [`docs/ENTERPRISE_PLUGIN.md`](ENTERPRISE_PLUGIN.md) — enterprise delivery model and air-gap install.
- [`docs/DEPLOYMENT.md`](DEPLOYMENT.md) — Docker deployment and `host.docker.internal` reachability.