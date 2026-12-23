// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * G-279-3 regression guard: at 320px the Settings → Sicurezza "Disable
 * two-factor authentication" dialog must not scroll horizontally in the longest
 * locales (ru, es, de).
 *
 * Diagnosis (.planning/debug/mfa-disable-dialog-320-overflow.md): the
 * destructive footer Button label (`settings.mfa.disable.action`) inherited
 * `whitespace-nowrap` from the shared Button base and widened the
 * DialogContent auto grid track past its 270px content box (scrollWidth
 * 331-388 vs clientWidth 318 in it/es/fr/de/pt/ru). The layout-local fix adds
 * `h-auto min-h-9 min-w-0 whitespace-normal break-words text-center` to that
 * button, so the label wraps inside the viewport while DialogFooter keeps its
 * `flex flex-col-reverse gap-2` stacking.
 *
 * The MFA status and disable endpoints are route-stubbed in the browser: no DB
 * row is seeded or mutated and no TOTP/recovery secret is ever created, logged
 * or asserted.
 */

import { test, expect } from "./fixtures";
import { FRONTEND_ORIGIN } from "./lib/endpoints";
import { UI_LANGUAGE_COOKIE, UI_LANGUAGE_COOKIE_MAX_AGE } from "./lib/language";

const LOCALES = [
  { locale: "ru", disableLabel: "Отключить двухфакторную аутентификацию" },
  { locale: "es", disableLabel: "Desactivar la autenticación de dos factores" },
  { locale: "de", disableLabel: "Zwei-Faktor-Authentifizierung deaktivieren" },
] as const;

const ACTIVE_STATUS = {
  enabled: true,
  enabledAt: "2026-12-20T10:00:00.000Z",
  pendingEnrollment: false,
  recoveryCodesRemaining: 7,
  lockedUntil: null,
};

const INVALID_CODE_ENVELOPE = {
  error: { code: "invalid_code", message: "invalid_code", requestId: "e2e" },
};

for (const { locale, disableLabel } of LOCALES) {
  test(`Disable dialog at 320px in ${locale} wraps its destructive label without horizontal overflow`, async ({
    adminPage: page,
  }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    await page.context().addCookies([
      {
        name: UI_LANGUAGE_COOKIE,
        value: locale,
        domain: "localhost",
        path: "/",
        sameSite: "Lax",
        expires: Math.floor(Date.now() / 1000) + UI_LANGUAGE_COOKIE_MAX_AGE,
      },
    ]);

    await page.route("**/api/auth/mfa/status", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(ACTIVE_STATUS),
      }),
    );
    await page.route("**/api/auth/mfa/disable", (route) =>
      route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify(INVALID_CODE_ENVELOPE),
      }),
    );

    await page.goto(`${FRONTEND_ORIGIN}/settings/sicurezza`);
    await expect(page.locator("html")).toHaveAttribute("lang", locale);

    const trigger = page.getByRole("button", { name: disableLabel });
    await expect(trigger).toBeVisible({ timeout: 15000 });
    await trigger.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible({ timeout: 10000 });

    const dialogMetrics = await dialog.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(dialogMetrics.scrollWidth).toBeLessThanOrEqual(dialogMetrics.clientWidth);

    const documentMetrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(documentMetrics.scrollWidth).toBeLessThanOrEqual(documentMetrics.clientWidth);

    const confirm = dialog.getByRole("button", { name: disableLabel });
    await expect(confirm).toBeVisible();

    const confirmStyle = await confirm.evaluate((el) => {
      const computed = getComputedStyle(el);
      return {
        whiteSpace: computed.whiteSpace,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      };
    });
    expect(confirmStyle.whiteSpace).toBe("normal");
    expect(confirmStyle.scrollWidth).toBeLessThanOrEqual(confirmStyle.clientWidth);

    const confirmBox = await confirm.boundingBox();
    expect(confirmBox).not.toBeNull();
    if (confirmBox === null) return;
    expect(confirmBox.x).toBeGreaterThanOrEqual(0);
    expect(confirmBox.x + confirmBox.width).toBeLessThanOrEqual(320);
    expect(confirmBox.height).toBeGreaterThan(36);

    const footerStyle = await confirm.evaluate((el) => {
      const parent = el.parentElement;
      if (parent === null) return null;
      const computed = getComputedStyle(parent);
      return {
        display: computed.display,
        flexDirection: computed.flexDirection,
        rowGap: computed.rowGap,
      };
    });
    expect(footerStyle).not.toBeNull();
    if (footerStyle === null) return;
    expect(footerStyle.display).toBe("flex");
    expect(footerStyle.flexDirection).toBe("column-reverse");
    expect(footerStyle.rowGap).toBe("8px");

    const cancel = confirm.locator("xpath=preceding-sibling::button");
    await expect(cancel).toBeVisible();

    await dialog.locator("#mfa-disable-password").fill("e2e-password");
    await dialog.locator("#mfa-disable-code").fill("123456");
    await confirm.click();

    const alert = dialog.getByRole("alert");
    await expect(alert).toBeVisible({ timeout: 10000 });

    const alertMetrics = await alert.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(alertMetrics.scrollWidth).toBeLessThanOrEqual(alertMetrics.clientWidth);

    const dialogBox = await dialog.boundingBox();
    const alertBox = await alert.boundingBox();
    expect(dialogBox).not.toBeNull();
    expect(alertBox).not.toBeNull();
    if (dialogBox === null || alertBox === null) return;
    expect(alertBox.x).toBeGreaterThanOrEqual(0);
    expect(alertBox.x + alertBox.width).toBeLessThanOrEqual(320);
    expect(alertBox.x).toBeGreaterThanOrEqual(dialogBox.x);
    expect(alertBox.x + alertBox.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width);
    expect(alertBox.y).toBeGreaterThanOrEqual(dialogBox.y);
    expect(alertBox.y + alertBox.height).toBeLessThanOrEqual(dialogBox.y + dialogBox.height);

    const afterMetrics = await dialog.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(afterMetrics.scrollWidth).toBeLessThanOrEqual(afterMetrics.clientWidth);

    const documentAfter = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(documentAfter.scrollWidth).toBeLessThanOrEqual(documentAfter.clientWidth);
  });
}
