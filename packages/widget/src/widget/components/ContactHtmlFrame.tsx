// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { JSX } from "preact";
import { t } from "../i18n";

interface ContactHtmlFrameProps {
  html: string;
}

/**
 * ContactHtmlFrame — Phase 212 (WIDGET-05, D-05): the visitor-facing render
 * of the sanitized HTML booking surface.
 *
 * The iframe contract is EXACT and seam-pinned:
 * `sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"`
 * — deliberately NO allow-same-origin: origin isolation from the host page is
 * the client-side half of WIDGET-05 (T-212-10: a future "fix" that adds the
 * grant trips the seam pin). srcdoc carries the payload html byte-verbatim —
 * the widget NEVER re-sanitizes or mutates it (the server lane owns
 * sanitation; the sandbox is isolation, not sanitation). `loading="lazy"` so
 * third-party embeds do not block panel paint.
 *
 * Absent/empty contactHtml renders NOTHING — no empty frame (UI-SPEC covered
 * item 6).
 */
export default function ContactHtmlFrame({ html }: ContactHtmlFrameProps) {
  if (!html) return null;

  return (
    <iframe
      className="mx-3 mb-2 rounded-lg border border-[#d1d5db] bg-white"
      style={{ width: "calc(100% - 24px)", height: "320px", border: "1px solid #d1d5db" }}
      sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
      srcdoc={html}
      title={t("contact.htmlTitle")}
      loading="lazy"
    />
  );
}

// NOTE (SEC-04 mirror): this component intentionally renders NO
// dangerouslySetInnerHTML — the iframe srcdoc IS the isolation lane.