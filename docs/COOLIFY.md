# Simmetric Chat su Coolify (4.3.x) — con plugin Enterprise + SaaS

Questo runbook accompagna `docker/docker-compose.coolify.yml` + `docker/nginx.coolify.conf`.
Il compose automatizza build, rete interna, volumi, healthcheck, mount dei plugin **Enterprise e SaaS** e i secret obbligatori (`:?`).
Le operazioni **manuali** (fuori dal alcance di un compose) sono raccolte qui passo passo.

> **Aggiornamento 2026-10-07 (quick 261007-fsa):** il compose ora monta ANCHE il plugin **SaaS**
> (`/opt/simmetric-saas` + `NODE_PATH` quadruplo). La licenza **Enterprise** può essere incollata
> DALLA UI (nessun env richiesto — INSTLIC, re-armed al boot). Il boot **SaaS zero-config è
> VALIDO** (free-tier: nessuna superficie paid montata — mai partial).

---

## Cosa fa il compose da solo (nessuna azione richiesta)

| Automazione | Come |
|---|---|
| Build di 4 immagini (server, frontend, collector, widget) + `searxng` derivata | `build.context: ..` — Coolify esegue compose con `--project-directory` impostato alla **directory del compose** (`…/<uuid>/docker`), quindi `.` risolverebbe lì e `dockerfile: docker/Dockerfile.*` diventerebbe un path `docker/docker/…` inesistente; `..` è il clone root, da cui i Dockerfile copiano. `searxng` costruisce `docker/Dockerfile.searxng` (base pinnata `searxng/searxng:2026.12.29-66aa12c6f` + `docker/searxng/{settings.yml,limiter.toml}` copiati dentro): niente bind mount dei file di config, che su Coolify verrebbe auto-creato come **directory** e manderebbe SearXNG in crash-loop (`"/etc/searxng/settings.yml" is a directory`) |
| Montaggio plugin Enterprise in `/simmetric-enterprise:ro` | `/opt/simmetric-enterprise` hardcoded (il clone Coolify non ha sibling; Coolify rifiuta `${...}` nei volumi) |
| Montaggio plugin SaaS in `/simmetric-saas:ro` | `/opt/simmetric-saas` hardcoded — dir assente/vuota = `[saas] Community build — no SaaS package found (...) no-op` a log info = boot libero valido |
| Risoluzione dipendenze plugin (`passport`, `node-saml`, … / SAAS billing) | `NODE_PATH` QUADRUPLO: `/app/packages/server/node_modules:/simmetric-enterprise/node_modules:/simmetric-saas/node_modules:/simmetric-web-studio/node_modules` |
| Migrations + seed al boot | `docker/entrypoint-server.sh` (`prisma migrate deploy` + `db seed` — la chain applica TUTTE le migrazioni: core 74 + quelle del plugin, PG con `vector` richiesto: `pgvector/pgvector:0.8.7-pg19` ✓ (il volume `pgdata` è montato su `/var/lib/postgresql`; un volume PG16 esistente richiede il [runbook Compose/Coolify](./MIGRATION_SAFETY.md#postgresql-major-upgrade-compose-and-coolify))) |
| Provisioning `ENCRYPTION_KEY` + `API_KEY_HMAC_SECRET` | entrypoint → file nel volume `server-storage` (NON interpolare mai queste due — trappola documentata in `docker/docker-compose.coolify.yml:30-33` e, per `ENCRYPTION_KEY`, in `docker/docker-compose.yml:133-136`) |
| Reverse proxy interno (SPA + `/api` + `/widget` + SSE) | nginx HTTP-only (`nginx.coolify.conf`) — il proxy Coolify termina il TLS davanti |
| Secret obbligatori rifiutati se vuoti | sintassi `:?` — Coolify pre-compila e blocca il deploy se mancano |
| Rete interna + nomi servizio (`postgres`, `redis`, `ollama`, …) | compose senza `container_name` per i servizi applicativi (Coolify li possiede; unica eccezione: `searxng` con `container_name: simmetric-chat-searxng`, riga 495) |

---

## Cosa resta manuale — passo passo

### 0. SE IL SERVER BOOTTA IN CRASH-LOOP SU P1000/P1013 (runbook dell'incidente 2026-10-07/08)

Sintomi: `Restarting (1)` nel log del container server + `P1000 Authentication failed` / `P1013 invalid port number` dal migrate. La causa canonica: **il DSN del server non corrisponde alla password del DB**. Tre casi in ordine:

1. **La vera password del pg = l'env DEL CONTAINER** (solo alla PRIMA inizializzazione del volume):
   ```bash
   docker inspect <postgres-container> --format '{{range .Config.Env}}{{println .}}{{end}}' | grep POSTGRES
   ```
2. **Il DSN porta un'altra password** (per esempio il DSN-literal `simmetricchat:simmetricchat` = uno delle injection automatico di Coolify o un residuo nelle variabili SERVER-level/Project-shared — NON nell'elenco-variabili della risorsa):
   ```bash
   docker inspect <server-container> --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -E "DATABASE_URL|POSTGRES"
   grep -rn DATABASE_URL /data/coolify/applications/<uuid>/ 2>/dev/null | grep -v node_modules
   ```
3. **Chiudere in uno dei due modi**:
   - ALLINEA il DB al DSN (nessun redeploy necessario — il crash-restart si cura dal prossimo cycle):
     ```bash
     docker exec -u postgres <postgres-container> psql -U simmetricchat -c "ALTER USER simmetricchat WITH PASSWORD '<LA-PASSWORD-DEL-DSN>';"
     ```
   - ALLINEA il DSN al DB: a livello RISORSA (vince sul merge Coolify) aggiungi
     `DATABASE_URL=postgresql://simmetricchat:<POSTGRES_PASSWORD-che-ha-detto-inspect>@postgres:5432/simmetricchat`
     (la password alfanumerica di Coolify = URL-safe; i car speciali = URL-encode SOLO nel DSN) + Redeploy.

L'entrypoint ora logga le coordinate senza password:
`[entrypoint-server] DSN (masked) → <host:port> db=<db> user=<user>` — usa quelle righe per il confronto.

### 0-bis. ENOTDIR sul frontend nginx-mount (incidente 2026-10-09) — RISOLTO BAKED-IN-IMAGE

Sintomi: `error mounting "…/docker/nginx.coolify.conf" to rootfs at "/etc/nginx/conf.d/default.conf": not a directory`. Causa: un deploy precedente ha auto-creato la sorgente del bind **come directory** (la copia del file nel workspace è mancata) e i redeploy riusano la corruzione. **Fix strutturale (in-repo):** il compose-coolify NON ha più il mount: il frontend **cucina** la variante http-only nell'immagine via `ARG NGINX_CONF_FILE` (la COPY parametrica) — nessuna copia-sorgente = nessuna corruzione possibile. Una-ripulita: `rm -rf` del path-fantasma (se ancora lì) + **Redeploy col force-rebuild** (l'immagine cambia).

### A. Preparare i plugin (una volta, dalla macchina coi repo privati)

**A-Enterprise** (contratto: `require.resolve("@simmetric-chat/enterprise")` — rotto=exit-1, assente=no-op):

1. Refresh dello snapshot `file:` (trappola documentata in `docs/ENTERPRISE_PLUGIN.md` § "Boot error: Cannot find module './env.schema'"):
   ```bash
   cd simmetric-enterprise && pnpm install && pnpm build
   ```
2. Verifica anti-crash-loop prima di copiare:
   ```bash
   node -e "require('./node_modules/@simmetric-chat/shared/dist/schemas/index.js')" && echo OK
   ```
3. Copia l'**intero albero** (dist + node_modules) sul server Coolify:
   ```bash
   rsync -a --delete simmetric-enterprise/ utente@server-coolify:/opt/simmetric-enterprise/
   ```
   > Serve il repo intero, NON solo `dist/`: le dipendenze del plugin non sono nell'immagine server (`docker/docker-compose.yml:69-73`).

**A-SaaS** (contratto: `require.resolve("@simmetric-chat/saas")`, apiVersion **2**, stesso fail-loud D-09):

1. Build:
   ```bash
   cd simmetric-saas && pnpm install && pnpm build
   ```
2. Copia l'intero albero (dist + node_modules — stessa ragione dell'Enterprise):
   ```bash
   rsync -a --delete simmetric-saas/ utente@server-coolify:/opt/simmetric-saas/
   ```
3. **Senza questo mount il boot resta VALIDO**: il loader loggherà `[saas] Community build — no SaaS package found (no-op)` e montera solo il free-tier. Assenza ≠ errore (MODULE_NOT_FOUND = no-op); install PRESENTE ma rotto = exit-1 fail-loud (mai degradazione silenziosa di un plugin pagato).
4. Config del piano SaaS (Stripe live, SMTP inviti, minting licenze tenanza): vedi il runbook dedicato del plugin — `simmetric-saas/docs/runbook-deploy.md` (capitoli in ordine di dipendenza HARD; il compose qui copre solo il trasporto). Riepilogo variabili nel § C-2.

### B. Creare la risorsa in Coolify

1. **Projects → (scegli/crea progetto) → + New Resource**
2. Scegli **Docker Compose** (from Git repository) — repo privato `simmetric-chat` (deploy key o access token)
3. In **Docker Compose Location**: `/docker/docker-compose.coolify.yml`
4. Lascia **Base Directory** `/` (il compose usa `context: ..`, che con `--project-directory` sulla directory del compose punta al clone root — corretto)

### C. Variabili d'ambiente (Environment Variables della risorsa)

Coolify mostra come obbligatorie tutte le `:?`. Genera i secret con `openssl rand -base64 32` — **ECCEZIONE: `POSTGRES_PASSWORD` = `openssl rand -hex 32`** (la password DB viene INTERPOLATA nel `DATABASE_URL` dal compose: base64 contiene `/` `+` `=` che rompono il DSN — Prisma `P1013 invalid port number`; se preferisci una password con caratteri speciali passala già URL-encoded o via la var intera `DATABASE_URL`, usata verbatim se presente):

**C-1 — Obbligatorie (il deploy rifiuta senza):**

| Variabile | Valore |
|---|---|
| `JWT_SECRET` | `openssl rand -base64 32` |
| `COLLECTOR_SECRET` | `openssl rand -base64 32` |
| `WIDGET_API_KEY` | `openssl rand -base64 32` (stessa var per server e widget — match garantito) |
| `POSTGRES_PASSWORD` | **`openssl rand -hex 32` (URL-safe — ved. nota sopra)** |
| `APP_URL` | l'origine pubblica, es. `https://chat.example.com` |
| `ALLOWED_ORIGINS` | stessa origine, es. `https://chat.example.com` |

**C-2 — Licenza Enterprise (DUE vie equivalenti):**

| Via | Cosa |
|---|---|
| **Env** | `LICENSE_KEY` = il JWT RS256 (v. `docs/ENTERPRISE_PLUGIN.md` § License JWT shape) — **vuoto = Community** |
| **Paste dalla UI (INSTLIC, Phase 221)** | lascia l'env VUOTO; dopo il primo boot: Admin → License → incolla la chiave → salvata in `SystemConfig[INSTANCE_LICENSE]` e **re-armed a ogni boot** — sopravvive ai restart senza alcuna variabile |

Consigliate: `LLM_MODEL` (default `gemma4:latest`), `EMBEDDING_MODEL`, `ALLOW_REGISTRATION`, `SEED_BOOTSTRAP_ADMIN`.

**C-3 — SaaS (TUTTE opzionali; assenti = free-tier boot VALIDO):**

Tre famiglie INDIPENDENTI — mai mescolarle (le due paid are all-or-nothing: un set parziale NON bootta nulla e fallisce con `SaaSEnvError` che nomina la prima var mancante):

1. **Paid Stripe** (5 var, all-or-nothing, selettore `SAAS_BILLING_PROVIDER=stripe`): `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `SAAS_STRIPE_PRICE_ID_PRO`, `SAAS_STRIPE_PRICE_ID_TEAM`, `SAAS_STRIPE_PRICE_ID_ENTERPRISE` (dashboard Stripe → note gli id prezzo); la webhook DEVE esistere puntando a `https://<dominio>/api/saas/webhooks/stripe` (il plugin non crea webhook mai — dashboard-first). Le vecchie variabili `SAAS_LS_*` (LemonSqueezy) sono ritirate: la loro presenza blocca il boot con `SaaSEnvError`
2. **Invitation SMTP** (famiglia `SAAS_SMTP_HOST/PORT/USER/PASS/FROM` — all-or-nothing, two-tier implicit/explicit TLS — per gli inviti signup delle organizzazioni)
3. **Tenant-license minting** (`SAAS_TENANT_LICENSE_KEY_ID` + `SAAS_TENANT_LICENSE_PRIVATE_KEY` — le licenze emesse alle tenanze; minting via `simmetric-license-tool`)

⚠️ In Coolify metti questi valori nelle **Environment Variables** della risorsa — NON nel `.env` del clone (il clone viene sovrascritto a ogni deploy).

**C-4 — Variabili che NON devi reinserire su una nuova istanza (comportamento atteso, non un bug).**
Coolify mostra come "obbligatorie" le variabili con `${VAR:?}` nel compose, ma un sottoinsieme di variabili **non è più rilevanti** nel deploy Coolify e la loro assenza è deliberata:

| Variabile | Perché manca sulla nuova istanza |
|---|---|
| `CLOUDFLARE_DNS_API_TOKEN` | Non esiste più nel repo: il DNS dei sottodomini `preview-*.simmetric.chat` è gestito da Traefik/Cloudflare in automatico (wildcard cert consumato dallo store Traefik, vedi label `traefik.http.routers.webstudio-preview-https.*` nel compose); nessuna API token è richiesta |
| `SERVICE_URL_FRONTEND`, `SERVICE_FQDN_FRONTEND` | Sono ereditate della vecchia Victory/Coolify-v1: nel compose attuale il dominio vive sul servizio `frontend` (sezione Domains) e `SERVER_URL=${APP_URL:?}`; non esistono più come chiavi compose. Imposta `APP_URL` all'**apex pubblico** (https in produzione), **mai un host `www.`**: il boot in produzione lo rifiuta perché dirotterebbe redirect OAuth, link di reset password, webhook Telegram e l'origin pubblico dell'embed. `www.simmetric.chat` è solo l'host di link-tracking delle email Resend, non l'URL dell'app. Collector e widget tengono l'URL interno `http://server:3000` (chiamate server-to-server). |
| `WEBSTUDIO_PREVIEW_HTTP_PORT` | Deliberatamente ASSENTE nella topologia compose: i sottodomini `preview-*` sono instradati dalle label Traefik montate sul servizio `server` (`traefik.http.routers.webstudio-preview-https.*`), direttamente verso la porta `41400` di quel container (`traefik.http.services.webstudio-preview.loadbalancer.server.port=41400`); il nginx del frontend non partecipa (un solo `server` block su :8080, nessun handling preview). La porta HTTP interna non serve |

| `WEBSTUDIO_PREVIEW_PROXY_PORT` | Era cablata a mano nella vecchia istanza; ora è il default in-code del plugin (`41400`) e matcha la label Traefik — non serve impostarla |
| `NGINX_MAX_UPLOAD_SIZE` | Derivata: il compose la calcola da `MAX_UPLOAD_SIZE_MB` (`NGINX_MAX_UPLOAD_SIZE=${MAX_UPLOAD_SIZE_MB:-100}m`, lijn 86) e `docker/nginx-boot.sh` la deriva a sua volta da `MAX_UPLOAD_SIZE_MB` se non è impostata — impostare solo `MAX_UPLOAD_SIZE_MB` basta |
| `MAX_UPLOAD_SIZE_MB` | Ha default `100` nel compose (`:-100`) e nello schema Zod del server — mancante = 100 MB, non un buco |
| `WEBSTUDIO_PREVIEW_BIND` | Default `0.0.0.0` nel compose (riga 288) proprio perché Traefik gira in un altro container e non può raggiungere `127.0.0.1` del server |
| `WEBSTUDIO_PREVIEW_PORT_RANGE`, `WEBSTUDIO_MAX_CONCURRENT_PREVIEWS`, `WEBSTUDIO_PREVIEW_IDLE_TTL_MS`, `WEBSTUDIO_CHAT_LOCALE` | Default in-code (`41000-41999`, `4`, `1800000`, `it`) e passate nel compose con `:-`; impostale solo per sovrascrivere i default |
| `WEBSTUDIO_ROOT_DIR` | Default `/app/webstudio` (named volume, riga 266) — il jail root del plugin |
| `WEBSTUDIO_PREVIEW_TOKEN_SECRET` | **Unica eccezione: va SEMPRE reinserita** (`openssl rand -base64 32`, ≥32 char) se monti il plugin Web Studio — con il plugin attivo e la var vuota il boot fallisce fail-loud namando la chiave. Senza plugin resta vuota di proposito |
| `WEBSTUDIO_LICENSE_KEY` | Vuota = quota community (2 progetti per org); impostala solo con licenza `self` |

In sintesi: su una nuova istanza Coolify inserisci solo le **C-1/C-2/C-3** sopra; tutto il resto o ha default corretti o è volutamente assente. L'unica da rigenerare sempre è `WEBSTUDIO_PREVIEW_TOKEN_SECRET` (e solo se usi Web Studio).

### D. Dominio pubblico

1. Nella risorsa → servizio **frontend** → **Domains**
2. Aggiungi il dominio (es. `chat.example.com`), **porta 8080**
3. Coolify registra il label Traefik e termina il TLS; nginx interno risponde su :8080 e instrada API/widget
4. (SaaS paid) la webhook `https://chat.example.com/api/saas/webhooks/stripe` raggiunge il server TRAMITE il frontend nginx già instradato (`/api` → server) — nessuna seconda dominio necessaria

### E. Deploy + verifica

1. **Deploy** — la prima build dura (4 immagini; con la caching per-pack del quick 261007-fsa i rebuild toccano solo il pack modificato; assicurati ≥4-6 GB RAM liberi sul server)
2. Verifiche base:
   ```bash
   curl https://chat.example.com/api/health
   # atteso: {"status":"ok","checks":{"database":true,...}}
   ```
3. **Enterprise**:
   - se hai usato la via ENV: Admin → License deve mostrare **Enterprise**
   - se hai usato la paste-slot: fai il passo dopo il primo boot (Admin → License → incolla → salva → i flag si ri-armano al boot successivo)
   - manifest enterprise:
     ```bash
     curl -H "Authorization: Bearer <admin-jwt>" https://chat.example.com/api/enterprise/modules
     # atteso: 200 + manifest: modules ["sso","audit","backup","white-label","dlp"] + auditWriterActive
     # (nessun modulo connector-adapters: rimosso in Phase 247, gli adapter sono di nuovo codice community)
     ```
4. **SaaS**:
   - boot log del server (Coolify → Logs → server): NON deve comparire `[saas] Community build — no SaaS package found` se avevi montato /opt/simmetric-saas
   - superficie webhook raggiungibile:
     ```bash
     curl -i https://chat.example.com/api/saas/webhooks/stripe -X POST -d '{}'
     # free-tier (zero-config, nessuna pipeline billing): 503 {"error":"Webhook processing is not configured"}
     # (SaaSEnvError nasce solo da un set paid parziale in config/env.ts, mai da questo endpoint)
     # paid: firma/secret errato → 401/400 esplicito (mai silent)
     ```
   - signup pubblico (`/api/saas/auth`) + admin SaaS in UI (piani/tenant) se il paid set è attivo
5. Se i log mostrano `[enterprise] Community build — no enterprise package found`: il mount non risolve — controlla che l'rsync sia completo (passo A3)
6. Se crash-loop con `Cannot find module './env.schema'`: snapshot `file:` stallo — ripeti il passo A-1
7. Se crash-loop all'avvio con `[saas]` o `[enterprise]` + exit-1: install PRESENTE ma rotta (apiVersion sbagliata per il saas / dist incompleta) — fail-loud BY DESIGN: ripara il tree, mai silenziare

### F. Facoltativo

- **Modello Ollama**: il pull NON è automatizzato —
  ```bash
  docker exec <container-ollama-di-coolify> ollama pull gemma4:latest
  ```
- **Ollama Cloud login**: decommenta il mount `docker.sock` nel blocco `server` e allinea `OLLAMA_CONTAINER_NAME` al nome reale (`docker ps | grep ollama`) — accesso root-equivalente, vedi il commento hardening nel blocco `server` di `docker/docker-compose.yml` (mount `docker.sock`)
- **Vector DB**: `lancedb` default (nessun servizio vettoriale in-pile consumato); **Milvus** disponibile col profile opt-in `--profile milvus` (milvus+etcd+minio dedicati — NOTA risorse: la collection è LOADED in memory, +2-4GB; vedi `docs/SCALING.md` § Milvus). Qdrant resta parte del default profile ma idle con `VECTOR_DB_PROVIDER=lancedb` — fermalo in Coolify per risparmiare risorse
- **Revert Enterprise → Community**: rimuovi `LICENSE_KEY` (o la licenza incollata via UI) + ricrea il container server — `docker restart` NON rilegge l'env (`docker compose up -d --force-recreate server`); vedi la sezione dedicata in `docs/Come_abilitare_enteprise_Coolify.md` (percorso di downgrade progettato: `clearLimitOverrides` + 402 sulle feature gate + dati enterprise dormienti e mai cancellati)

---

## Perché queste scelte (riferimenti incrociati)

- **Plugin mai nell'immagine**: contratto IP/air-gap — `docs/DEPLOYMENT.md` § "Enterprise plugin is never in images"; il SaaS segue lo stesso contratto (loader `saasLoader.ts`, apiVersion 2, boot order D-10 pinned da `bootOrder.test.ts`)
- **Mount repo intero**: le dep dei plugin risolvono da `/simmetric-enterprise/node_modules` + `/simmetric-saas/node_modules`, `express`/`shared` da quelle del server (`NODE_PATH` QUADRUPLO) — un mount dist-only rompe il boot
- **nginx HTTP-only**: la conf stock ha UN server block con DUE listener — `8080` (HTTP in chiaro, porta applicativa del container) e `8443` (TLS) — che servono la STESSA applicazione; il vecchio redirect 80→443 è stato rimosso perché rimanderebbe a una porta su cui nulla è in ascolto nel container. Il proxy Coolify termina il TLS davanti e raggiunge l'app via HTTP
- **`ENCRYPTION_KEY`/`API_KEY_HMAC_SECRET` non interpolate**: compose risolverebbe una var assente a stringa vuota, sovrascrivendo il provisioning del volume (bug già incontrato col placeholder API_KEY_HMAC)
- **`ALLOWED_ORIGINS`/`APP_URL` esplicite**: i default Zod coprono solo `localhost` (CORS SEC-01)
- **SaaS zero-config = valido**: il free-tier boot è un contratto (mai silent-partial) — il compose NON forza variabili SaaS; il paid set è all-or-nothing per progettazione (`SaaSEnvError` tipizzato)