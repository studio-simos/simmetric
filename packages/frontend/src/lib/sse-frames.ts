// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Minimal `text/event-stream` frame parser for the few endpoints that stream
 * their own SSE (the Ollama model pull). The chat transport keeps using
 * `@microsoft/fetch-event-source`; this module exists because a raw `fetch`
 * reader must tolerate partial chunks and must never throw on garbage.
 */

export interface SseFrame {
  event: string;
  data: string;
}

/** Parses one complete block (the text between two blank lines). */
function parseBlock(block: string): SseFrame | null {
  let event = "message";
  const dataLines: string[] = [];

  for (const line of block.split(/\r?\n/)) {
    // Blank lines separate blocks; a leading colon is a comment/keep-alive.
    if (line.length === 0 || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    // A field name with no colon carries an empty value (SSE spec).
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    // Exactly one optional leading space belongs to the framing, not the data.
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "event") {
      const name = value.trim();
      event = name.length > 0 ? name : "message";
    } else if (field === "data") {
      dataLines.push(value);
    }
    // Unknown fields and `id`/`retry` are ignored: this reader has no use for them.
  }

  if (dataLines.length === 0) return null;
  return { event, data: dataLines.join("\n") };
}

/**
 * Splits the buffered text into complete frames. Whatever follows the last
 * blank line is incomplete and comes back as `rest`, ready for the next chunk.
 */
export function drainSseFrames(buffer: string): { frames: SseFrame[]; rest: string } {
  const blocks = buffer.split(/\r?\n\r?\n/);
  const rest = blocks.pop() ?? "";
  const frames: SseFrame[] = [];
  for (const block of blocks) {
    const frame = parseBlock(block);
    if (frame) frames.push(frame);
  }
  return { frames, rest };
}
