// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import "@testing-library/jest-dom/vitest";

// Node-environment tests (`@vitest-environment node`) have no window.
if (typeof window !== "undefined") {
  Object.defineProperty(window, "scrollTo", {
    writable: true,
    value: () => {},
  });

  // jsdom has no layout: Radix Select calls scrollIntoView on the chosen item
  // and throws without it. Declaring it once keeps every Radix dropdown
  // testable instead of each suite patching it again.
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    writable: true,
    value: () => {},
  });

  // jsdom lacks hit-testing: input-otp probes elementFromPoint on a timer to
  // place its password-manager badge, and throws without it.
  Object.defineProperty(document, "elementFromPoint", {
    writable: true,
    value: () => null,
  });

  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => {},
    }),
  });
}
