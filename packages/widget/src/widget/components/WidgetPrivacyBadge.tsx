// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "preact/hooks";
import { t } from "../i18n";
import type { WidgetMessage } from "../hooks/useWidgetChat";

/**
 * Phase 222 (PRIVIND-01/03, D-10 — WIDGET VISITORS BOOLEAN ONLY): the
 * per-message Online/Air-gapped badge + the verdict card. The card shows ONLY
 * the boolean verdict copy — NO fetch (the widget tier cannot reach the
 * scoped JWT routes anyway) and NEVER the payload (hard-never: P5/P6
 * contract). Absent verdict → nothing (old persisted conversations).
 */
export function WidgetPrivacyBadge({ msg }: { msg: WidgetMessage }) {
  const [open, setOpen] = useState(false);

  if (!msg.privacy || typeof msg.privacy.online !== "boolean") return null;
  const online = msg.privacy.online as boolean;

  return (
    <div
      className="flex"
      style={{ justifyContent: msg.role === "user" ? "flex-end" : "flex-start" }}
    >
      <div className="max-w-[85%]">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          title={t("chatPrivacy.verdictNoDetails")}
          data-testid="widget-privacy-badge"
          className="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] leading-none transition-opacity hover:opacity-80"
          style={
            online
              ? { borderColor: "rgba(34,197,94,0.35)", background: "rgba(34,197,94,0.10)", color: "#15803d" }
              : { borderColor: "rgba(0,0,0,0.10)", background: "rgba(0,0,0,0.03)", color: "#6b7280" }
          }
          aria-expanded={open}
        >
          {online ? "🌐" : "🛡"}
          <span>{online ? t("chatPrivacy.verdictOnline") : t("chatPrivacy.verdictLocal")}</span>
        </button>
        {open && (
          <div
            className="px-2 py-1 mt-1 text-[10px] text-[#6b7280]"
            style={{ background: "rgba(0,0,0,0.03)", borderRadius: 8 }}
            data-testid="widget-privacy-verdict"
          >
            <p>{online ? t("chatPrivacy.verdictOnline") : t("chatPrivacy.verdictLocal")}</p>
            <p>{t("chatPrivacy.verdictNoDetails")}</p>
          </div>
        )}
      </div>
    </div>
  );
}

