// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * attachmentNotice tests — the attached-file-before-ingest gap-close.
 *
 * The chat handlers inject this notice when a message's attachedDocumentId
 * resolves a document with ZERO chunks (ingest in flight / failed / cancelled
 * at ask time). Pins: the still-processing arm (the exact reported symptom —
 * "summarize the attached file" answered with the canned no-workspace-results
 * sentence), the failed/cancelled arms, the progress suffix, and the
 * anti-rule-3 instruction that forbids the no-results sentence.
 */
import { buildAttachmentNoticeChunk } from "../utils/attachmentNotice";

describe("buildAttachmentNoticeChunk", () => {
  it("processing arm: names the document, says still-processing, suggests retry", () => {
    const notice = buildAttachmentNoticeChunk({
      name: "report.pdf",
      status: "processing",
      progress: 40,
    });
    expect(notice).toContain('"report.pdf"');
    expect(notice).toContain("status: processing, 40% done");
    expect(notice).toContain("still being processed");
    expect(notice).toContain("rag_search cannot retrieve it");
  });

  it("pending arm omits a stuck-looking 0% suffix", () => {
    const notice = buildAttachmentNoticeChunk({
      name: "report.pdf",
      status: "pending",
      progress: 0,
    });
    expect(notice).toContain("status: pending)");
    expect(notice).not.toContain("% done");
    expect(notice).toContain("still being processed");
  });

  it("failed arm: re-upload guidance, not retry", () => {
    const notice = buildAttachmentNoticeChunk({
      name: "doc.docx",
      status: "failed",
      progress: null,
    });
    expect(notice).toContain("processing failed");
    expect(notice).toContain("re-uploading it");
    expect(notice).not.toContain("still being processed");
  });

  it("cancelled arm: cancelled wording, re-upload guidance", () => {
    const notice = buildAttachmentNoticeChunk({
      name: "doc.md",
      status: "cancelled",
      progress: null,
    });
    expect(notice).toContain("was cancelled");
    expect(notice).toContain("re-uploading it");
  });

  it("anti-rule-3 instruction forbids the canned no-results sentence", () => {
    // The reported symptom: the model relayed the canned
    // "no information found in the workspace documents" sentence for an
    // attachment question. The notice must explicitly supersede it.
    const notice = buildAttachmentNoticeChunk({
      name: "any.pdf",
      status: "processing",
      progress: null,
    });
    expect(notice).toContain("Do NOT answer with the predefined no-results sentence");
    expect(notice).toContain("NOT an empty-knowledge-base situation");
  });
});