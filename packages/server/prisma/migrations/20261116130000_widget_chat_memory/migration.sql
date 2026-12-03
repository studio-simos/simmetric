-- quick 261116-prz: configurable chat-memory window for the embedded widget.
--
-- Additive-only: exactly two ALTER TABLE "widgets" ADD COLUMN clauses in one
-- statement. No data rewrite, no row/table removal, no truncation.
--
-- Every pre-existing row therefore reads mode 'days' with a NULL count, and the
-- config payload resolves that pair to days/1 (a 24h window) exactly like an
-- unconfigured widget. The window is CLIENT-side: the iframe stops restoring
-- (and forgets the chatId) but the server keeps its chat rows — this migration
-- never deletes conversation data.

ALTER TABLE "widgets"
  ADD COLUMN "chatMemoryMode" TEXT NOT NULL DEFAULT 'days',
  ADD COLUMN "chatMemoryValue" INTEGER;
