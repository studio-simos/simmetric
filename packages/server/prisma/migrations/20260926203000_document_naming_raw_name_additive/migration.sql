-- Phase 211 (DOCS-01, D-02): raw client-supplied source name staged beside
-- the sanitized originalName (which remains the PATH consumer —
-- uploadDraftService.ts:116 OCR-copy restore + disk filename). Draft commit
-- prefers originalNameRaw ?? originalName via deriveDocumentName.
-- Nullable, no default — legacy rows (null) fall back to the staged
-- sanitized name byte-identically; URL-sentinel drafts keep it null.
ALTER TABLE "upload_drafts" ADD COLUMN "originalNameRaw" TEXT;