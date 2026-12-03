// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * `[[slug]]` and `[[slug|label]]` are the wiki's internal links. A known slug
 * becomes a link to its page; an unknown one keeps its original text but is
 * still marked, so the view can explain that the page does not exist yet
 * instead of leaving the reader with bare markup.
 */
const WIKILINK = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;

export const WIKILINK_HREF_PREFIX = "#wikilink-";
export const WIKILINK_MISSING_PREFIX = "#wikilink-missing-";

export function linkifyWikilinks(
  content: string,
  knownSlugs: ReadonlySet<string>,
  hrefFor: (slug: string) => string,
): string {
  return content.replace(WIKILINK, (match, rawSlug: string, rawLabel: string | undefined) => {
    const slug = rawSlug.trim();
    const inner = rawLabel === undefined ? slug : `${rawSlug}|${rawLabel}`;
    if (!knownSlugs.has(slug)) {
      // Brackets escaped so the rendered text is exactly `[[slug]]`, not the
      // markdown parser's reading of a nested bracket pair.
      const display = `\\[\\[${inner.trim()}\\]\\]`;
      return `[${display}](${WIKILINK_MISSING_PREFIX}${slug})`;
    }
    const label = (rawLabel ?? slug).trim() || slug;
    return `[${label}](${hrefFor(slug)})`;
  });
}
