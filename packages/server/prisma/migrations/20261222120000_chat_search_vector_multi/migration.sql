-- Phase 276 (SEARCH-01, D-01, 2026-12-22) — ADDITIVE: nullable multi-config
-- tsvector on chat messages (english||italian||german||french||spanish||russian||simple).
-- Populated by the write helper (chatSearchService.indexChatMessageVector) and
-- the startup backfill; legacy rows stay NULL until the backfill runs.
ALTER TABLE "chat_messages" ADD COLUMN "searchVectorMulti" tsvector;
CREATE INDEX "chat_messages_searchVectorMulti_idx" ON "chat_messages" USING GIN ("searchVectorMulti");
