// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

interface DlpPattern {
  id: string;
  name: string;
  regex: string;
  builtin: boolean;
  enabled: boolean;
}

const seedDlpPatterns: DlpPattern[] = [
  {
    id: "email",
    name: "Email",
    regex:
      "/(?<![\\p{L}\\p{N}_])[\\p{L}\\p{N}._%+-]+@[\\p{L}\\p{N}.-]+\\.[\\p{L}]{2,}(?![\\p{L}\\p{N}_])/gu",
    builtin: true,
    enabled: true,
  },
  {
    id: "credit_card",
    name: "Credit Card",
    regex: "/(?<![\\p{L}\\p{N}_])(?:\\p{N}[ -]*?){13,16}(?![\\p{L}\\p{N}_])/gu",
    builtin: true,
    enabled: true,
  },
  {
    id: "api_key",
    name: "API Key",
    regex: "/\\b(sk-[a-zA-Z0-9]{32,})\\b/gu",
    builtin: true,
    enabled: true,
  },
  { id: "ssn", name: "SSN", regex: "/\\b\\d{3}-\\d{2}-\\d{4}\\b/gu", builtin: true, enabled: true },
  {
    id: "aws_key",
    name: "AWS Key",
    regex: "/\\b(AKIA[0-9A-Z]{16})\\b/gu",
    builtin: true,
    enabled: true,
  },
  {
    id: "private_key",
    name: "Private Key",
    regex:
      "/-----BEGIN (RSA|EC|DSA|OPENSSH) PRIVATE KEY-----[\\s\\S]*?-----END (RSA|EC|DSA|OPENSSH) PRIVATE KEY-----/gu",
    builtin: true,
    enabled: true,
  },
  {
    id: "it_vat_iva",
    name: "Partita IVA (IT)",
    regex: "/\\b(?:P\\.\\s?IVA\\.?|Partita\\s+IVA)[:\\s]*(?:IT)?\\s?([0-9]{11})\\b/gu",
    builtin: true,
    enabled: true,
  },
  {
    id: "it_codice_fiscale",
    name: "Codice Fiscale (IT)",
    regex: "/\\b[A-Z]{6}\\d{2}[A-Z]\\d{2}[A-Z]\\d{3}[A-Z]\\b/gu",
    builtin: true,
    enabled: true,
  },
  {
    id: "iban",
    name: "IBAN",
    regex: "/\\b[A-Z]{2}\\d{2}(?:[A-Z0-9]{11,30}|(?: [A-Z0-9]{4}){2,7}(?: [A-Z0-9]{1,4})?)\\b/gu",
    builtin: true,
    enabled: true,
  },
  {
    id: "eu_phone",
    name: "Phone (IT/EU) — high false positives",
    regex: "/\\b(?:\\+39|39)?[\\s.-]?\\d{3}[\\s.-]?\\d{3,4}[\\s.-]?\\d{4}\\b/gu",
    builtin: true,
    enabled: false,
  },
];

/** Parses a "/body/flags" literal and tests it against sample text. Returns null if invalid. */
export const testPattern = (literal: string, sample: string): string[] | null => {
  const m = /^\/([\s\S]+)\/([a-z]*)$/.exec(literal.trim());
  try {
    const flags = m ? (m[2]?.includes("g") ? m[2] : `${m[2] ?? ""}g`) : "g";
    const re = new RegExp(m ? (m[1] ?? "") : literal, flags);
    return Array.from(sample.matchAll(re), (x) => x[0]);
  } catch {
    return null;
  }
};

const dlpHistory = [
  {
    date: "21/10/2026 13:04",
    user: "widget-service",
    chat: "839487e0…",
    action: "Output",
    types: "email",
    text: "m***@example.com",
  },
  {
    date: "20/10/2026 19:53",
    user: "widget-service",
    chat: "c198e0ea…",
    action: "Output",
    types: "iban",
    text: "IT60 X054 **** ****",
  },
  {
    date: "15/10/2026 22:34",
    user: "widget-service",
    chat: "56b28e0d…",
    action: "Output",
    types: "it_codice_fiscale",
    text: "RSS***********Z",
  },
];

const synth = [3.0, 2.9, 3.0, 3.0, 2.0, 2.0, 1.6, 1.6];
const ocr = [91.1, 139.8, 141.6, 141.9, 160.3, 168.4, 136.2, 183.7, 174.4, 174.2, 184.6, 176.2];
const ocrTimes = [
  "13:50",
  "13:48",
  "13:47",
  "13:46",
  "13:44",
  "13:43",
  "13:42",
  "13:40",
  "13:39",
  "13:37",
  "13:36",
  "13:34",
];
const privacyLog = [
  ...synth.map((kb, i) => ({
    date: `02/11/2026 ${i < 6 ? "13:52" : "13:51"}`,
    user: "Sistema",
    origin: "synthesis",
    direction: "online" as const,
    kb,
  })),
  ...ocr.map((kb, i) => ({
    date: `02/11/2026 ${ocrTimes[i] ?? ""}`,
    user: "Sistema",
    origin: "ocr",
    direction: "locale" as const,
    kb,
  })),
];

const sectorTemplates = [
  {
    icon: "🏥",
    name: "Clinical Trial",
    slug: "medical",
    prompt: "You are a clinical research assistant operating within a strictly scoped medical…",
  },
  {
    icon: "💡",
    name: "General Purpose",
    slug: "general",
    prompt: "You are a grounded AI assistant that answers questions EXCLUSIVELY based on info…",
  },
  {
    icon: "⚖️",
    name: "I miei casi legali",
    slug: "casi-legali-personali",
    prompt: "You are a legal research assistant operating within a strictly scoped document c…",
  },
  {
    icon: "⚖️",
    name: "Legal Case",
    slug: "legal",
    prompt: "You are a legal research assistant operating within a strictly scoped document c…",
  },
];

const modelSpend = [
  { model: "qwen2.5vl:3b", tokens: 758830, original: 718.357, charged: 862.0284 },
  { model: "glm-5.3-flash:cloud", tokens: 663615, original: 0.121, charged: 0.1361 },
  { model: "deepseek-v4.1-flash:cloud", tokens: 11095, original: 0.0039, charged: 0.0047 },
];

const userSpend = [
  { user: "widget-service", charged: 0, profit: 0 },
  { user: "user", charged: 0.06, profit: 0 },
  { user: "yykk", charged: 0, profit: 0 },
  { user: "hotelprova", charged: 0, profit: 0 },
  { user: "admin", charged: 862.11, profit: 143.68 },
];

const workspaceSpend = [
  { user: "admin", workspace: "#archive:", charged: 862.0284, original: 718.357 },
  { user: "admin", workspace: "Elegregio", charged: 0.0838, original: 0.0732 },
  { user: "user", workspace: "Elegregio", charged: 0.0555, original: 0.0506 },
];

/** Applies a percentage markup plus a flat per-request fee. */
export const applyMarkup = (price: number, percent: number, flat: number, requests = 0): number =>
  price * (1 + percent / 100) + flat * requests;

/** European number with fixed decimals, e.g. 718,357. */
export const num = (n: number, digits = 2): string =>
  n.toLocaleString("it-IT", { minimumFractionDigits: digits, maximumFractionDigits: digits });
