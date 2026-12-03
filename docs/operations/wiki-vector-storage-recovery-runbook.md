# Wiki vector-store recovery runbook (embedding-dimension drift)

Operator runbook for recovering a LanceDB vector store whose tables were built with a
different embedding dimension than the model the deployment now uses.

Symptom:

```text
Failed to execute query stream: GenericFailure, Invalid input,
No vector column found to match with the query vector dimension: 384
```

Archive/wiki RAG returns zero results, and every wiki write fails once the dimension
guard is deployed (on older builds the write is silently zero-padded by LanceDB).

Cause: `wiki_pages.vector` and the per-workspace `ws_*.lance` tables are
`FixedSizeList[768]`, left over from a 768-dim model, while the deployment now runs
`Xenova/all-MiniLM-L6-v2` (384). `wiki_pages` is **shared by every archive**, and the
archive RAG path is vector-only (it has no FTS counterpart), so a failing vector leg
means literally zero results.

Scope: a Coolify deployment using `docker/docker-compose.coolify.yml`. Coolify owns
container names, and Compose prefixes named volumes with the project, so discover both
before starting.

> **Destructive.** The moved tables are discarded and rebuilt at the current dimension.
> Back up first (step 1). Do not move `global.lance` — it is already at 384.

## 0. Discover names and paths

```bash
docker ps --format '{{.Names}}\t{{.Label "com.docker.compose.service"}}' | grep -E 'collector|server'
docker volume ls | grep -E 'collector-storage|server-storage'
```

```bash
COLLECTOR=<collector container name from the first command>
VOL=<project>_collector-storage   # from the second command
```

Paths in the Coolify compose:

- the collector mounts `collector-storage` at `/app/storage` with `STORAGE_PATH=/app/storage`,
  so LanceDB is `/app/storage/vectors/lancedb` (this is the volume to rebuild);
- the server mounts `server-storage` at `/app/storage`; the wiki markdown read by
  `/reindex` lives at `/app/storage/archives/<Archive.slug>/wiki/{entities,concepts,decisions}/`;
- the collector sees `server-storage` read-only at `/app/server-storage` and keeps the
  embedding cache on `xenova-cache` at `/app/.cache/xenova`.

Confirm the current model and backend:

- `system_config.EMBEDDING_MODEL` = `Xenova/all-MiniLM-L6-v2` (384 dims);
- collector env defaults: `EMBEDDING_MODEL=Xenova/all-MiniLM-L6-v2`,
  `VECTOR_DB_PROVIDER=lancedb`, `HF_ALLOW_REMOTE_MODELS=true`.

## 1. Back up the vector store (risk: needs free disk, low)

```bash
docker run --rm \
  -v "${VOL}:/data:ro" \
  -v "$PWD:/backup" \
  alpine:3.20 \
  tar czf "/backup/lancedb-$(date -u +%Y%m%dT%H%M%SZ).tgz" -C /data vectors/lancedb
```

Copy the archive off the host. This is the rollback source.

## 2. Stop the collector (risk: RAG search and indexing unavailable until step 4)

Coolify UI: stop the `collector` resource. CLI equivalent:

```bash
docker stop "$COLLECTOR"
```

Do not stop `server`, `postgres`, or `frontend`; the application keeps working with
degraded RAG.

## 3. Move the drifted tables aside (risk: destructive; irreversible without step 1)

```bash
docker run --rm -v "${VOL}:/data" alpine:3.20 sh -c '
  set -eu
  cd /data/vectors/lancedb
  ts=$(date -u +%Y%m%dT%H%M%SZ)
  dest=/data/vectors/_drifted-$ts
  mkdir -p "$dest"
  mv wiki_pages.lance "$dest"/ 2>/dev/null || true
  for t in ws_*.lance; do [ -e "$t" ] && mv "$t" "$dest"/; done
  echo "moved to $dest"
  ls -la "$dest"
'
```

Keep `global.lance` and `__manifest` in place. The moved directory stays on the same
volume as the rollback source until you delete it deliberately.

## 4. Start the collector (risk: low)

Coolify UI: start or redeploy the `collector` resource. CLI:

```bash
docker start "$COLLECTOR"
```

Expected log: `[vector-store] LanceDB connected at /app/storage/vectors/lancedb`.
Tables are created on the first `addDocuments`. With the one-shot warning, a
`wiki_pages` miss before the first wiki write is logged once at warn, then at debug.

## 5. Repopulate `archive_pages` from the wiki markdown (only if it is empty)

Prerequisite: the `.md` files are on the `server-storage` volume at
`/app/storage/archives/<Archive.slug>/wiki/{entities,concepts,decisions}/*.md`.
`wiki/graph-wiki/`, the wiki root, and other directories are **not** read by this
endpoint, and `_index.md` is skipped.

```bash
curl -X POST "$SERVER_URL/api/archives/<archiveId>/reindex" \
  -H "Authorization: Bearer $JWT"
```

- Permission: `archive:write` (the archive must be visible to the caller).
- Synchronous: returns `{ "message": "Reindex complete", "reindexed": N, "errors": M }`.
- Upserts pages and updates the Postgres FTS columns. It does **not** create vectors and
  does **not** delete rows whose file disappeared.

## 6. Index the wiki vectors (risk: CPU/latency; re-embeds every page)

```bash
curl -X POST "$SERVER_URL/api/archives/<archiveId>/index" \
  -H "Authorization: Bearer $JWT"
```

- Permission: `archive:write`.
- Returns `{"message":"Indexing started"}` immediately; the work runs in the background.
- Per-page failures are only logged. The `[wiki-embedding] Failed to index page` line
  is emitted by the **server** process, not the collector — watch the server container's
  logs for it (discovered the same way as the collector in step 0). The collector logs
  the dimension-guard error as `[ingest] wiki-pages failed`.
- Alternative: `PUT /api/archives/<id>` with `{"autoIndex": true}` and let the hourly
  `consistency_archive` job heal the archive (it now also detects “marked indexed but no
  vectors in the store”).

## 7. Re-embed documents (required: the `ws_*` tables were moved)

Admin only:

```bash
curl -X POST "$SERVER_URL/api/system/reembed-documents" \
  -H "Authorization: Bearer $ADMIN_JWT" \
  -H 'Content-Type: application/json' \
  -d '{}'
```

This re-reads `document_chunks` and rewrites the per-workspace tables. It is heavy; run
it after the wiki work.

## Verification

1. `POST /api/ingest/query` with `workspaceId: "archive:<id>"` returns 200 and results,
   not `No vector column found ...`.
2. Collector logs contain no `different embedding dimension` and no per-query
   `Table "wiki_pages" not found` storm.
3. `archive_pages` has rows and a wiki search returns them.

## Rollback

1. Stop the collector.
2. Move the contents of `/data/vectors/_drifted-<ts>/` back into `/data/vectors/lancedb/`.
3. Start the collector.
4. If the volume is damaged, restore `lancedb-<ts>.tgz` with the same one-off `alpine`
   container (`tar xzf` into `/data`).

## Known caveats

- **Cold Xenova cache**: on a fresh `xenova-cache` volume the first embed can answer 503
  (`checkEmbeddingModelAvailability`) even though `HF_ALLOW_REMOTE_MODELS=true` allows an
  on-demand download. Warm the cache with one query, or bake the model into the image.
- **Shared table**: `wiki_pages` serves every archive; after the rebuild every archive
  needs step 6.
- **Orphans**: the pre-incident `wiki_pages` rows belonged to an archive id no longer in
  `archives`; do not try to preserve them.
- **Deploy order**: deploy the collector build that includes the dimension guard
  *before* the rebuild, so a mismatched write fails loudly instead of being silently
  zero-padded.
