import { test, expect, mockCollector } from "./fixtures";
import { FRONTEND_ORIGIN } from "./lib/endpoints";

/**
 * Phase 243 — the UI contract tracer (CONTEXT D-12).
 *
 * This is the 35th spec and stays in the suite permanently: it is the proof
 * that the surfaces the wave-4/5 rewrites will rely on actually work on the
 * new DOM. It is deliberately NOT a translation of any legacy spec.
 *
 * Two separate `test()` blocks on purpose. Playwright gives each test a fresh
 * browser context, so the English seed in the first test cannot leak into the
 * Italian-default assertion in the second.
 *
 * Everything here is asserted through the same role/label/placeholder contract
 * the rewrites use (243-RESEARCH.md §3.4):
 *  - login: `getByLabel("Username" / "Password")`, submit "Sign in";
 *  - composer: English placeholder `Send a message...` (the language seed
 *    reaching the client is itself part of the contract) and the role-named
 *    "Send message" / "Stop generating" buttons;
 *  - assistant text: `Hello world!` from `mockCollector`'s default tokens;
 *  - teardown: Stop gone, Send back, zero in-flight `chat/stream` requests.
 *
 * The `done` event is load-bearing, not decoration: without it the client
 * never clears the streaming state, the Stop button never disappears and the
 * in-flight poll never settles — so an empty or truncated stream cannot be a
 * green run. No token, cookie or connection string is ever printed.
 */
test.describe("UI contract tracer", () => {
  test("login, send, SSE done, clean teardown", async ({ page }) => {
    // Seed BOTH audited keys before first paint. The English first paint comes
    // from the harness cookie (`use.storageState` in playwright.config.ts,
    // Phase 256 D-04); the `simmetric-language` localStorage seed stays the
    // client cache, and `lastWorkspaceId` lets `resolveWorkspaceId` settle on
    // the seeded workspace so the composer is usable.
    await page.addInitScript(() => {
      localStorage.setItem("simmetric-language", "en");
      localStorage.setItem("lastWorkspaceId", "9a334821-b880-411b-affc-805664e7fd66");
    });

    // Request accounting for the teardown assertion. A fulfilled `route` still
    // emits `requestfinished`, so a completed SSE body decrements this back to
    // zero; a stream left open never does.
    let inFlight = 0;
    const isChatStream = (url: string): boolean => url.includes("/chat/stream");
    page.on("request", (request) => {
      if (isChatStream(request.url())) inFlight += 1;
    });
    page.on("requestfinished", (request) => {
      if (isChatStream(request.url())) inFlight -= 1;
    });
    page.on("requestfailed", (request) => {
      if (isChatStream(request.url())) inFlight -= 1;
    });

    // A real form login: no token injection, no synthesized route. The English
    // labels are the seeded language, so a wrong seed fails here first.
    await page.goto(`${FRONTEND_ORIGIN}/login`);
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password").fill("admin123");
    await page.getByRole("button", { name: "Sign in" }).click();

    // 20 s absorbs a cold preview boot. The composer placeholder is
    // locale-sensitive on purpose: it proves the English seed after hydration.
    const composer = page.getByPlaceholder("Send a message...");
    await expect(composer).toBeVisible({ timeout: 20_000 });

    // Register the SSE mock BEFORE the send (the new composer sends on user
    // action, so this ordering is what matters). Default pattern + default
    // token/citations/done body — no invented fixture.
    await mockCollector(page);
    await composer.fill("tracer probe");
    await page.getByRole("button", { name: "Send message" }).click();

    // A token arrived and was joined into the assistant turn.
    await expect(page.getByText("Hello world!")).toBeVisible({ timeout: 15_000 });

    // Teardown: `done` closed the stream (Stop gone, Send back) and nothing is
    // still in flight.
    await expect(page.getByRole("button", { name: "Stop generating" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible();
    await expect.poll(() => inFlight, { timeout: 10_000 }).toBe(0);
  });

  test("default UI language is Italian", async ({ page, context }) => {
    // Phase 256 (D-04): the harness now supplies an `en` cookie globally, so
    // this context starts by clearing it. Deliberately NO storage seed: a
    // browser with no preference must land on the Italian default, which the
    // SSR paints as `<html lang="it">` and the client keeps after hydration.
    await context.clearCookies();
    await page.goto(`${FRONTEND_ORIGIN}/login`);
    await expect(page.getByRole("button", { name: "Accedi" })).toBeVisible({ timeout: 20_000 });
    expect(await page.evaluate(() => document.documentElement.lang)).toBe("it");
  });
});
