import { defineConfig } from "@playwright/test";
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
// The explicit `.ts` extension is required by Node's ESM resolver when the
// type-stripping probe loads this config directly; Playwright's esbuild loader
// accepts it too.
import {
  FRONTEND_HOST,
  FRONTEND_ORIGIN,
  FRONTEND_PORT,
  SERVER_HOST,
  SERVER_ORIGIN,
  SERVER_PORT,
  WIDGET_HOST,
  WIDGET_PORT,
} from "./e2e/lib/endpoints.ts";
import { englishStorageState } from "./e2e/lib/language.ts";

if (!process.env.DATABASE_URL) {
  const envPath = resolve(process.cwd(), ".env");
  if (existsSync(envPath)) {
    const content = readFileSync(envPath, "utf-8");
    const match = content.match(/^DATABASE_URL=(.+)$/m);
    if (match) process.env.DATABASE_URL = match[1].trim().replace(/^["']|["']$/g, "");
  }
}

// DB host+db rewrite (debug 2026-09-30, full-battery-triage-v028.md) — applied
// ONCE at config load so BOTH the webServer AND the globalSetup fixture seeder
// inherit the SAME corrected URL:
//  (1) `host.docker.internal` is the CONTAINER-routable name and does not
//      resolve from the Linux host — the host-side boot fails loud at seed
//      otherwise (loopback reaches the same PG, published on :5432).
//  (2) the E2E mutations land in the dedicated `simmetricchat_e2e` database
//      (fresh, migrate-deploy'ed) - the owner's `simmetricchat` dev DB is
//      never mutated by an E2E run. No-op for CI (its own throwaway env).
// NOTE: the anchored replace targets the PATH segment only - the first naive
// .replace("/simmetricchat", ...) hit the USERNAME fragment after `postgresql://`
// and produced an invalid user/db pair (the auth-not-valid error class).
// API keys: the root dev .env predates the v1.4 SCALE-03 fail-loud boot
// (no API_KEY_HMAC_SECRET) — the CI-class throwaway (32 zero bytes, the SAME
// value class ci.yml's E2E job and packages/server/.env.test carry) satisfies
// the fail-loud for host-side E2E boots without touching the owner's .env.
process.env.API_KEY_HMAC_SECRET = process.env.API_KEY_HMAC_SECRET ?? "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

if ((process.env.DATABASE_URL ?? "").includes("host.docker.internal")) {
  process.env.DATABASE_URL = process.env.DATABASE_URL!.replace(
    "host.docker.internal",
    "127.0.0.1",
  ).replace(/\/simmetricchat(?=\?|$)/, "/simmetricchat_e2e");
}

// ---------------------------------------------------------------------------
// Licence profile (Phase 243 verification, 2026-11-07).
//
// `E2E_PROFILE=community` replays ci.yml's `test-e2e` licence posture on the
// owner's host: CI sets `LICENSE_KEY: ci-test-license` — a non-JWT literal that
// makes `initLicense` fall back to Community — so the licence-gated arms
// (widget-embed, plugin-real-ui, the chat-connector OAuth suites) self-skip
// with their written reason instead of running. It is a LICENCE profile, not a
// plugin-set profile: the request-level arms that carry no licence gate
// (mcp-connector-tools, mcp-oauth-flow, gmail-marketplace-oauth,
// marketplace-lifecycle Steps 1-4) still run here, exactly as they do in CI.
// Left unset, the run is the `licensed` profile: the server keeps the
// Enterprise JWT from the root `.env`, which is what proves those arms.
//
// The literal is duplicated from ci.yml ON PURPOSE — "the profile is what CI
// sees"; a different value would exercise a different boot path. Playwright
// merges `process.env` into every webServer, and the root `.env` loader never
// overwrites an existing key (packages/shared/src/config/loadEnv.ts: "process.env
// (never overwritten) > root .env"), so this single assignment is what the
// server, the widget service and globalSetup all read.
// ---------------------------------------------------------------------------
const E2E_PROFILE_RAW = process.env.E2E_PROFILE?.trim();
// Fail loud on a typo: silently mapping `E2E_PROFILE=commmunity` to `licensed`
// would run the enterprise arms while the operator believes they mirrored CI,
// and the run would still be green — the most expensive way to be wrong about
// which posture was proven. Unset (or empty) keeps the historical default.
if (E2E_PROFILE_RAW && E2E_PROFILE_RAW !== "community" && E2E_PROFILE_RAW !== "licensed") {
  throw new Error(
    `[e2e] unknown E2E_PROFILE="${E2E_PROFILE_RAW}" — expected "licensed" (default) or "community".`,
  );
}
const E2E_PROFILE: "licensed" | "community" =
  E2E_PROFILE_RAW === "community" ? "community" : "licensed";
const E2E_COMMUNITY_LICENSE_KEY = "ci-test-license";
if (E2E_PROFILE === "community") {
  process.env.LICENSE_KEY = E2E_COMMUNITY_LICENSE_KEY;
  console.warn(
    "[e2e] profile=community — LICENSE_KEY pinned to the CI literal; " +
      "enterprise-gated arms self-skip (mirrors ci.yml test-e2e).",
  );
}

// ---------------------------------------------------------------------------
// Stale-listener preflight (quick retro 2026-10-26).
//
// The local dev stack runs the SAME ports inside Docker containers
// (`simmetric-chat-server`, `-frontend`, `-widget` — see `e2e/lib/endpoints.ts`
// for the ports). Those images do NOT contain the sibling plugin packages and
// do NOT carry the build under test, so reusing them yields a GREEN run against
// code the checkout never produced — and, for the plugin-UI E2E, a documented
// SKIP that looks like health instead of a false negative.
//
// `reuseExistingServer` is therefore FALSE for every webServer: Playwright
// fails loud on an occupied port. This preflight only turns that failure into
// an actionable one. CI has no containers, so this is a no-op there.
const LOCAL_STACK_PORTS: ReadonlyArray<
  readonly [port: number, host: string, container: string]
> = [
  [SERVER_PORT, SERVER_HOST, "simmetric-chat-server"],
  [FRONTEND_PORT, FRONTEND_HOST, "simmetric-chat-frontend"],
  [WIDGET_PORT, WIDGET_HOST, "simmetric-chat-widget"],
];

/**
 * True when ANY listener owns the port.
 *
 * `lsof` alone is not enough: a Docker-published socket belongs to
 * `docker-proxy`, which an unprivileged `lsof` may not resolve — on the dev
 * host it returned nothing while `ss` showed the listener. Try both, treat a
 * missing tool as "unknown" and fall through.
 */
function portIsBusy(port: number): boolean {
  // `ss` first, unfiltered: the `sport = :PORT` filter is version-dependent and
  // silently returned nothing on this host. The listening table is small.
  try {
    const table = execFileSync("ss", ["-ltnH"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    });
    if (new RegExp(`:${port}(?!\\d)`).test(table)) return true;
  } catch {
    // ss absent — fall through
  }
  try {
    const out = execFileSync("lsof", ["-ti", `:${port}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    });
    if (out.trim() !== "") return true;
  } catch {
    // lsof absent or no match
  }
  return false;
}

if (!process.env.CI) {
  const busy: string[] = [];
  for (const [port, host, container] of LOCAL_STACK_PORTS) {
    if (portIsBusy(port)) busy.push(`${host} (${container})`);
  }
  if (busy.length > 0) {
    console.warn(
      `[e2e] port(s) already in use: ${busy.join(", ")}.\n` +
        `[e2e] The E2E run never reuses an existing server (stale build / missing plugins).\n` +
        `[e2e] Stop the containers first: docker stop ${busy
          .map((entry) => entry.split("(")[1].replace(")", ""))
          .join(" ")}`,
    );
  }
}

export default defineConfig({
  testDir: "./e2e",
  // Phase 243 Task 3: keep the human-readable list output AND write the
  // machine JSON report the spec-coverage gate reads. `test-results/` is
  // gitignored, so the report never enters the tree.
  reporter: [
    ["list"],
    ["json", { outputFile: "test-results/e2e-report.json" }],
  ],
  // Load-contention margin (2026-10-24): the suite was green on a quiet runner
  // but six specs (agency-hierarchy ×3, plugin-manager, synthesis-run,
  // unified-upload) exhausted their retries on a busy CI box as 30 s
  // timeouts — nothing in their assertions was wrong. Same doctrine as the
  // jest testTimeout raises in packages/server and packages/frontend.
  timeout: 60000,
  // retries 2: the rename + synthesis-PENDING specs are historically flaky
  // under degraded CI (Ollama unreachable → slower page loads); they appear
  // as "flaky" (pass-on-retry) in green runs and hard-fail when the single
  // retry also hits the budget. Two retries absorb the variance (Phase 181).
  retries: 2,
  globalSetup: "./e2e/globalSetup.ts",
  use: {
    baseURL: FRONTEND_ORIGIN,
    // Phase 256 (D-04): the SSR paints the language read from this cookie, so
    // the suite's English expectation is supplied before the first request.
    // 23 specs still seed `localStorage`; that stays the client cache, but it
    // is no longer the channel the first paint reads. Isolated contexts created
    // with `browser.newContext()` do NOT inherit this — pass
    // `englishStorageState()` explicitly there.
    storageState: englishStorageState(),
  },
  webServer: [
    {
      command: "pnpm --filter server exec tsx src/index.ts",
      port: SERVER_PORT,
      // Never reuse: a container or a prior `pnpm dev` on :3000 serves a build
      // (and a plugin set) the checkout did not produce. See the preflight above.
      reuseExistingServer: false,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 120000,
      // Phase 169 E2E testability unblock (D-02 from 169-01): signal the server
      // to skip authRateLimiter for the E2E run. See rateLimit.ts isE2ERun.
      // Phase 195 (MCPO-01 D-16): point the OAUTH_GOOGLE_* registry overrides
      // at the in-spec fake IdP/token endpoint (fixed port — the same
      // constant e2e/mcp-oauth-flow.spec.ts spawns its fake server on). The
      // spec skips with a documented reason when a stale server without
      // these overrides is reused (never phones home to real IdP hosts).
      // Phase 196 (MCPO-04 D-11): the connector full-mock arm — the same
      // env object also carries GDRIVE_API_BASE_URL / GRAPH_API_BASE_URL /
      // COLLECTOR_URL / OLLAMA_BASE_URL (+ the microsoft OAUTH_* /
      // MICROSOFT_CLIENT_* twins) pointing at the in-spec fakes spawned by
      // e2e/mcp-connector-tools.spec.ts (fixed ports 45913/45914/45915).
      // The probe in that spec gates every connector fetch on the same
      // override-pickup proof (stale server ⇒ skip with reason, never
      // phone home).
      env: {
        E2E_RUN: "1",
        // Licence profile: present only for `E2E_PROFILE=community` so the
        // value is visible at the spawn site, not just inherited via
        // process.env. The licensed profile adds nothing — the root .env's
        // Enterprise JWT flows through untouched.
        ...(E2E_PROFILE === "community" ? { LICENSE_KEY: E2E_COMMUNITY_LICENSE_KEY } : {}),
        // DB host rewrite + dedicated E2E database (debug 2026-09-30,
        // full-battery-triage-v028.md): (1) the root .env points DATABASE_URL
        // at `host.docker.internal` — the container-routable name, UNRESOLVABLE
        // from the host on Linux, so the host-side webServer boots fail-LOUD at
        // seed; playwright-provided env WINS over dotenv (existing process env
        // is never overridden by loadRootEnv). (2) The E2E writes (globalSetup
        // seeds admin/workspace/API-key, specs mutate rows) land in their OWN
        // database `simmetricchat_e2e` (created + migrate-deploy'ed inside the
        // live dev PG) — the owner's dev `simmetricchat` DB is NEVER mutated.
        // Falls back to the unchanged URL when the invoking shell overrides
        // DATABASE_URL (CI runs its own throwaway env). (3) Root .env lacks
        // API_KEY_HMAC_SECRET (dev .env predates the v1.4 SCALE-03 fail-loud
        // boot): the CI-class throwaway (32 zero bytes — same value class as
        // ci.yml's E2E job) satisfies the fail-loud without touching .env.
        DATABASE_URL: (process.env.DATABASE_URL ?? "").includes("host.docker.internal")
          ? process.env.DATABASE_URL!.replace("host.docker.internal", "127.0.0.1").replace(/\/simmetricchat(?=\?|$)/, "/simmetricchat_e2e")
          : (process.env.DATABASE_URL ?? ""),
        API_KEY_HMAC_SECRET: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        OAUTH_GOOGLE_AUTH_URL: "http://127.0.0.1:45912/authorize",
        OAUTH_GOOGLE_TOKEN_URL: "http://127.0.0.1:45912/token",
        // Phase 196: microsoft rides the SAME fake IdP endpoint (the spec's
        // microsoft connection arm asserts the authorizeUrl shape the same
        // way; the fake token endpoint echoes scopes — full-URL form).
        OAUTH_MICROSOFT_AUTH_URL: "http://127.0.0.1:45912/authorize",
        OAUTH_MICROSOFT_TOKEN_URL: "http://127.0.0.1:45912/token",
        // D-06: the start route 400-gates without client creds — arbitrary
        // E2E-only values (never real secrets; the fake token endpoint does
        // not validate them).
        GOOGLE_CLIENT_ID: "test-google-id",
        GOOGLE_CLIENT_SECRET: "test-google-secret",
        MICROSOFT_CLIENT_ID: "test-ms-id",
        MICROSOFT_CLIENT_SECRET: "test-ms-secret",
        // Phase 196 connector fakes (fixed ports — the same constants
        // e2e/mcp-connector-tools.spec.ts listens on).
        GDRIVE_API_BASE_URL: "http://127.0.0.1:45913",
        GRAPH_API_BASE_URL: "http://127.0.0.1:45914",
        // Phase 197 (MCPO-05): the fake Gmail API listener (fixed port — the
        // same constant e2e/gmail-marketplace-oauth.spec.ts listens on).
        // The probe in that spec gates every gmail fetch on the same
        // override-pickup proof (stale server ⇒ skip with reason, never
        // phone home).
        GMAIL_API_BASE_URL: "http://127.0.0.1:45916",
        // The collector is NOT in the webServer trio — point the ingest
        // bridge at the in-spec fake Graph+collector listener (every other
        // E2E spec already tolerates collector absence; fire-and-forget
        // dispatches fail fast exactly as they do against an absent :3210).
        COLLECTOR_URL: "http://127.0.0.1:45914",
        // The fake ollama daemon (scripted NDJSON /api/chat) — the agent
        // loop runs REAL while the LLM seam stays in-process full-mock.
        OLLAMA_BASE_URL: "http://127.0.0.1:45915",
        LLM_PROVIDER: "ollama",
      },
    },
    {
      // The frontend readiness probe is the REAL URL, not a socket accept:
      // Playwright deprecates `port` and waits for the URL to answer (2xx/3xx
      // or 4xx below 404). `preview.port: 5173` + `strictPort: true` are the
      // package contract in packages/frontend/vite.config.ts — never
      // duplicated here. 120 s absorbs a cold `vite preview` on CI.
      command: "pnpm --filter frontend exec vite preview",
      url: FRONTEND_ORIGIN,
      // Never reuse: the frontend container serves the image's build, not the
      // one this checkout just produced (and it lacks the plugin runtime).
      reuseExistingServer: false,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 120000,
      // Phase 256: the SSR policy fetch origin, made explicit for the E2E run
      // (the production wiring lives in compose/docs, plan 256-05).
      env: { SSR_API_ORIGIN: SERVER_ORIGIN },
    },
    {
      // Same rationale as the server: `tsx watch` stalls on the CI runner, so
      // run the widget service once under plain `tsx`.
      command: "pnpm --filter widget exec tsx src/index.ts",
      port: WIDGET_PORT,
      // Never reuse: the widget container would outlive the checkout's build.
      reuseExistingServer: false,
      timeout: 60000,
    },
  ],
});