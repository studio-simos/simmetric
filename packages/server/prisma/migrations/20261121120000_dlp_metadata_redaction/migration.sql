-- Phase 252 (SEC-05 / D-05): one-way redaction of the historical DLP plaintext.
--
-- DATA CHANGE ONLY — this is not a schema change. Additive-only per the audit
-- gate: the file contains UPDATE statements with a JSON guard and nothing else.
-- No DROP, TRUNCATE or DELETE of any kind.
--
-- ONE-WAY AND IRREVERSIBLE: the `text` elements written by the pre-252 sinks are
-- destroyed in place. They are not copied anywhere, not hashed, and cannot be
-- reconstructed afterwards (D-04: a truncated hash of a low-entropy value is
-- dictionary-reversible and would be a false guarantee).
--
-- Target shape (D-04), matching what plan 252-01 now writes:
--   chat_messages.metadata.dlpMatches = [{ "type": <type>, "count": <n> }]
--   event_logs.metadata.matchCounts   = [{ "type": <type>, "count": <n> }]
-- and event_logs.metadata loses `matches` while keeping `matchTypes` and
-- `source` untouched.
--
-- Owner consent: D-05 requires an explicit owner authorization before this
-- one-way rewrite. The repo's consent mechanism is the environment variable
-- PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION, exported for the command that
-- runs `prisma migrate deploy`. The value is never logged or persisted.
--
-- Idempotence: the batch selector requires at least one element that still
-- carries the ORIGINAL `text` field. After the first run no such element
-- exists, so a second execution is a no-op and never collapses the aggregated
-- counts to 1. The presence of the key alone is NOT the guard: after the
-- first run the key still exists, in its new aggregated form.
--
-- Malformed rows: both metadata columns are TEXT, not jsonb. A regex pre-filter
-- (`metadata ~ '^\s*\{'`) rejects obviously non-JSON values, and the SQL/JSON
-- `IS JSON OBJECT` predicate (PostgreSQL 16) validates the cast before it is
-- attempted — so a single malformed row can never abort the migration
-- transaction (research Pitfall 9).

-- chat_messages: dlpMatches [{type, text}] -> dlpMatches [{type, count}]
-- High-volume table — bounded LIMIT 500 DO block, re-runnable on crash-resume
-- (idiom copied from 20260904140000_m3_org_backfill).
DO $$
DECLARE
  batch INTEGER;
BEGIN
  LOOP
    UPDATE "chat_messages" AS cm
    SET "metadata" = jsonb_set(
      cm."metadata"::jsonb,
      '{dlpMatches}',
      agg."v",
      true
    )::text
    FROM (
      SELECT per."id",
             jsonb_agg(
               jsonb_build_object('type', per."type", 'count', per."n")
               ORDER BY per."type"
             ) AS "v"
      FROM (
        SELECT cm2."id" AS "id", e->>'type' AS "type", count(*) AS "n"
        FROM "chat_messages" AS cm2
        -- The cast is CASE-guarded so a malformed row can never abort the
        -- transaction: the LATERAL may be evaluated before the id filter below,
        -- and `IS JSON OBJECT` is a non-throwing predicate. Invalid rows yield
        -- an empty array (no rows), never a 22P02.
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE
            WHEN (cm2."metadata") IS JSON OBJECT
              AND jsonb_typeof(((cm2."metadata")::jsonb)->'dlpMatches') = 'array'
            THEN ((cm2."metadata")::jsonb)->'dlpMatches'
            ELSE '[]'::jsonb
          END
        ) AS e
        WHERE cm2."id" IN (
          SELECT "id" FROM "chat_messages"
          WHERE "metadata" ~ '^\s*\{'
            AND "metadata" IS JSON OBJECT
            AND jsonb_typeof(("metadata"::jsonb)->'dlpMatches') = 'array'
            AND EXISTS (
              SELECT 1
              FROM jsonb_array_elements(
                ("metadata"::jsonb)->'dlpMatches'
              ) AS el
              WHERE el ? 'text'
            )
          LIMIT 500
        )
        GROUP BY cm2."id", e->>'type'
      ) AS per
      GROUP BY per."id"
    ) AS agg
    WHERE cm."id" = agg."id";

    GET DIAGNOSTICS batch = ROW_COUNT;
    EXIT WHEN batch = 0;
  END LOOP;
END
$$;

-- event_logs: matches [{type, text}] -> matchCounts [{type, count}], `matches`
-- removed, `matchTypes` and `source` preserved. Same batched, guarded,
-- idempotent shape as above.
DO $$
DECLARE
  batch INTEGER;
BEGIN
  LOOP
    UPDATE "event_logs" AS el
    SET "metadata" = jsonb_set(
      (el."metadata"::jsonb - 'matches'),
      '{matchCounts}',
      agg."v",
      true
    )::text
    FROM (
      SELECT per."id",
             jsonb_agg(
               jsonb_build_object('type', per."type", 'count', per."n")
               ORDER BY per."type"
             ) AS "v"
      FROM (
        SELECT el2."id" AS "id", m->>'type' AS "type", count(*) AS "n"
        FROM "event_logs" AS el2
        -- Same CASE guard as the chat_messages block: the LATERAL may run
        -- before the id filter, so the cast must never throw on a bad row.
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE
            WHEN (el2."metadata") IS JSON OBJECT
              AND jsonb_typeof(((el2."metadata")::jsonb)->'matches') = 'array'
            THEN ((el2."metadata")::jsonb)->'matches'
            ELSE '[]'::jsonb
          END
        ) AS m
        WHERE el2."id" IN (
          SELECT "id" FROM "event_logs"
          WHERE "metadata" ~ '^\s*\{'
            AND "metadata" IS JSON OBJECT
            AND jsonb_typeof(("metadata"::jsonb)->'matches') = 'array'
            AND EXISTS (
              SELECT 1
              FROM jsonb_array_elements(
                ("metadata"::jsonb)->'matches'
              ) AS el
              WHERE el ? 'text'
            )
          LIMIT 500
        )
        GROUP BY el2."id", m->>'type'
      ) AS per
      GROUP BY per."id"
    ) AS agg
    WHERE el."id" = agg."id";

    GET DIAGNOSTICS batch = ROW_COUNT;
    EXIT WHEN batch = 0;
  END LOOP;
END
$$;
