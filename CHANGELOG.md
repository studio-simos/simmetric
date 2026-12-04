# Changelog

All notable changes to Simmetric Chat are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html)
for release tags (`vMAJOR.MINOR.PATCH`).

> **Beta status:** the project is in pre-1.0 beta. Version numbering was
> rebased from the 1.x line back to the 0.x series (2026-08-30) — the 1.x tags
> were development milestones, never published releases. The 0.x line
> continues from where v0.20 left off; versioning discipline (version:check
> + changelog:check + version:bump at every milestone) is unchanged and applies
> to beta releases too.

> **Operator-facing upgrade notes** live in `docs/API_KEY_MIGRATION.md`,
> `docs/ENCRYPTION_KEY_ROTATION.md`, `docs/MIGRATION_SAFETY.md`, and
> `docs/SCALING.md`. This changelog is the chronological summary; those docs
> are the action-required detail.

---

## [v0.33.2] — 2026-11-12

### Fixed
- **L'immagine `simmetric-chat-frontend` torna a costruire: il binario WASM nasce dentro il build**. Il job `docker-images` falliva in `pnpm --filter frontend build` con «no .wasm found in packages/wasm-core/pkg — run `pnpm --filter @simmetric-chat/wasm-core wasm:build` first». `copy-wasm.mjs` è un gate hard per scelta di progetto (il loader non ha fallback, Q6=b), ma il cascade `@simmetric-chat/wasm-core#build` vive in `packages/frontend/turbo.json` mentre il Dockerfile costruisce con `pnpm --filter`, non con turbo: nessuno stage produceva l'artefatto. Un stage dedicato lo costruisce in immagine e il builder lo copia esattamente dove `copy-wasm.mjs` lo cerca; `.dockerignore` continua a escludere `**/wasm-core/pkg`, così un artefatto dell'host non può mascherare un build rotto. Verifica: `docker build -f docker/Dockerfile.frontend` verde in locale (artefatto da 1,5 MB in `.output/public/wasm/`) e Release run 43222338122 verde su tutti e sette i job.

## [Unreleased]

## [v0.36.4] — 2026-12-04

### Changed
- **Documentazione generata e verificata contro il codice (9 doc canonici + 7 README di pacchetto).** Fact-check delle affermazioni su 68 documenti esistenti (4453 claim; 30 corretti in 16 file), con `pnpm check:docs` verde. Sistemati anche due commenti sorgente stale (`chatMessageReaperJob.ts`: la scrittura non invalida la cache Redis da 300 s; `routes/settings.ts`: path reale `GET /api/system/settings/vector-db-config`). Nessun cambiamento funzionale.

## [v0.36.3] — 2026-12-03

### Security
- **Il seed del provider LLM nel wizard setup non può più essere dirottato su un target interno (SSRF).** La riga `Provider` creata in `POST /api/system/initialize` nasceva con il `baseUrl` fornito dal wizard e il refresh dei modelli eseguiva subito una richiesta in uscita senza passare dal guard SSRF. Ora l'URL viene validato con `assertSafeProbeUrl` e la stessa policy del probe: loopback solo per l'host di `OLLAMA_BASE_URL` o per il default `localhost:11434`, RFC1918 solo per l'host configurato con `LLM_PROBE_ALLOW_PRIVATE=true`; un URL rifiutato salta il seed e lascia intatto il setup.
- **`POST /api/system/probe-llm` non è più un oracolo sul loopback del server.** Il braccio Ollama apriva `allowLoopback` per qualsiasi URL fornito dal wizard, quindi `http://127.0.0.1:<porta>` poteva rivelare se quella porta parla Ollama. La policy è ora unica e condivisa (`utils/ollamaGuardPolicy.ts`) fra probe e seed: loopback solo per l'endpoint configurato o per il default `localhost:11434`.

### Fixed
- **Il primo heartbeat del gateway Discord non è più flaky.** Il jitter è `interval × Math.random()`, uniforme in `[0, interval)`: il test che asseriva «nessun heartbeat entro 100 ms» falliva su circa lo 0,24% delle estrazioni e ha fatto cadere `test-airgap` in CI. Il test ora fissa `Math.random` a 0.5 e `afterEach` ripristina gli spy.

## [v0.36.2] — 2026-12-03

### Added
- **Il wizard setup crea subito la riga `Provider` del provider LLM scelto.** Fino a ora la scelta finiva solo nella `systemConfig` (`LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_BASE_URL` / `OLLAMA_BASE_URL`), invisibile in Impostazioni → Provider, che elenca le righe `Provider`. In `POST /api/system/initialize`, subito dopo il commit, il server crea (se non esiste già per tipo + base URL) la riga con l'URL del wizard o il default dell'API, cifra l'API key con lo stesso `encryptionService` dei provider normali e la marca `isDefault`; il refresh dei modelli resta best-effort, un suo fallimento non annulla il setup. La mappatura è isolata in `services/setupProviderSeed.ts` con test unit.

### Fixed
- **Il test di connessione del wizard setup può raggiungere un Ollama self-hosted sulla rete Docker.** In una topologia compose (Coolify, `docker/docker-compose.coolify.yml`) l'hostname `ollama` risolve su un IP RFC1918 e il guard SSRF di `POST /api/system/probe-llm` lo rifiutava; `http://localhost:11434`, d'altra parte, è il container server stesso. La nuova env opt-in `LLM_PROBE_ALLOW_PRIVATE` (default `false`, stesso pattern di `MCP_PROBE_ALLOW_PRIVATE`) consente al solo braccio Ollama del probe di raggiungere target privati, e **solo quando l'host richiesto coincide con quello di `OLLAMA_BASE_URL`** (il sibling compose); un target privato arbitrario fornito dal wizard resta rifiutato. Link-local, IPv6 ULA e cloud-metadata restano bloccati sempre, e le chiamate runtime al provider non passano dal guard. Documentata in `.env.example`, `docs/CONFIGURATION.md` e nel compose Coolify.

## [v0.36.1] — 2026-12-03

### Fixed
- **La snapshot pubblica torna costruibile su Docker: i `link:` ai repo privati non finiscono più nel tree pubblicato.** Il build della snapshot falliva con `ENOENT` su `packages/server/node_modules/@simmetric-chat/saas`: i manifest pubblicati conservavano i `link:` verso i sibling privati (`@simmetric-chat/enterprise` alla root, `@simmetric-chat/saas` nel server), che nel container non esistono. `prepare-public-release.cjs` ora rimuove entrambi da `dependencies` (root e server), dagli override di `pnpm-workspace.yaml` e dal `pnpm-lock.yaml`, con un gate di uscita che fallisce se un `link:` privato sopravvive; il peer optional `@simmetric-chat/enterprise` resta dichiarato (seam del plugin). Self-test dedicato in `scripts/prepare-public-release.test.cjs`.
- **Il gate `repo-boundary` copre anche il self-test della sanitizzazione.** Il file cita per costruzione i pacchetti privati che rimuove; l'allowlist lo nomina con la motivazione.

### Changed
- **`sync-public-release.cjs` è fail-closed.** Gli argomenti sconosciuti — incluso `--help`, che in precedenza veniva ignorato ed eseguiva l'intera pubblicazione — ora escono con codice 2; `--help` stampa l'uso; il push richiede `--confirm-publish` esplicito. Senza il flag lo script si ferma dopo l'assemblaggio e i gate.

### Security
- **`glob` 14.0.6** (GHSA-qxr8-q827-836c, Dependabot alert 22) per le tre copie forzate dagli override (`glob@10.5.0`, `glob@13.0.6`, `glob@11.1.0`); `THIRD_PARTY_NOTICES.md` e `docs/LICENSE_AUDIT.md` rigenerati (969 pacchetti). Il diff del lockfile tocca solo `glob`.

## [v0.36.0] — 2026-12-02

### Added
- **Il deploy Community su Coolify diventa un template di servizio one-click con sei servizi, immagini prebuilt pinnate e zero configurazione oltre al dominio (fase 999.10, piani 999.10-01/02/03/04/05)**. `templates/compose/simmetric-chat.yaml` sostituisce il percorso manuale per la build Community: `frontend`, `server`, `collector`, `widget`, `postgres` e `redis` con tag `0.36.0`, magic variable `SERVICE_*` per segreti e URL (inclusa `SERVICE_PASSWORD_REDIS`, che protegge Redis nel comando e negli URL dei consumatori), volumi named e healthcheck Compose; il collector resta air-gap-safe (nessun download di modelli a runtime, cache `xenova-cache` da pre-seminare o opt-in esplicito) e non monta il volume dei segreti del server. Il gate `scripts/coolify-template-check.cjs` valida struttura e render con `docker compose config` e il self-test Docker-free `scripts/coolify-template-check.test.cjs` prova il fallimento su ogni pattern vietato; un passo esplicito del job CI `compose-config` esegue il render reale. La release pubblica la variante proxy-aware `simmetric-chat-frontend-coolify` (`NGINX_CONF_FILE=nginx.coolify.conf`), così il cookie di sessione resta `Secure` dietro Traefik. In assenza di un modello usabile la chat mostra un banner non bloccante con CTA alle impostazioni del provider, senza bloccare il resto dell'app. Il runbook `docs/COOLIFY_TEMPLATE.md` copre il primo avvio dal wizard `/setup`, gli invarianti di sicurezza (nessuna credenziale di default, registrazione chiusa) e la checklist UAT AC-6. Zero dipendenze nuove, zero migrazioni Prisma.

## [v0.35.0] — 2026-11-30

### Added
- **Il cap dell'immagine di profilo diventa una regola d'istanza, scritta da un'unica rotta admin e servita senza riavvio (fase 259, piano 259-03, 2026-11-29)**. `AVATAR_MAX_SIZE_KB` risolve DB > ENV > default 512 KB tramite `getSetting`; la rotta dedicata `PUT /api/system/settings/avatar-cap` accetta un corpo intero `{ maxSizeKb: number | null }` (`null` = reset che scrive il sentinella vuoto, mai una `DELETE`), applica il clamp lato server nell'intervallo `[64, 5120]` KB prima di persistere e invalida la cache globale di configurazione dopo ogni scrittura, così il limite successivo si applica senza riavvio. Una scrittura `organizationId` (nel corpo o in query) è un `400` esplicito; il `PUT /api/system/settings` generico rifiuta la chiave già a livello di schema e `updateSettings` la rifiuta di nuovo per qualunque chiamante che aggiri la rotta (difesa in profondità). L'eco `200 { maxSizeKb, maxAvatarBytes }` riporta il valore memorizzato e il cap effettivo in byte. Zero migrazioni Prisma, zero dipendenze nuove.

- **I provider personalizzati parlano lo stesso protocollo di OpenAI, Anthropic o Gemini e costruiscono l'URL con un unico helper (fase 258, 2026-11-28)**. Il contratto condiviso introduce il tipo `generic` con `endpointType` obbligatorio (`openai`/`anthropic`/`gemini`), accettato da `POST /api/providers` e persistito in una nuova colonna `providers.endpointType` nullable, aggiunta da una migrazione additive-only senza backfill. `buildProviderUrl(baseUrl, endpointType, path)` applica una sola regola: se il base URL termina in un segmento di versione appende solo l'endpoint, altrimenti aggiunge la versione default del protocollo poi l'endpoint, lasciando intatti i prefissi non-version (`/api/paas/v4`, `/inference/openai/v1`); la discovery OpenAI ora passa da lì, quindi `<root>/v1` produce un solo `/v1/models`. La fase completa porta anche la Prova dry-run `POST /api/providers/probe` e il preset `uncensuredai`; qui entrano la colonna, il contratto e l'helper. Zero dipendenze nuove.

- **Il prerequisito Cloudflare del widget diventa eseguibile invece che solo documentato (fase 260, 2026-11-26)**. `scripts/cf-web-analytics.cjs` porta le due metà del prerequisito WIDGET-02: `pnpm check:widget-beacon --url <documento>` verifica il documento **deployato** senza credenziali — fallisce (exit 1) su qualunque `<script>` di terza parte (nominando il beacon `static.cloudflareinsights.com`), su uno `script-src` allargato oltre l'origine della richiesta più `'unsafe-inline'` e su un documento privo di CSP, mentre un documento irraggiungibile o non-2xx è exit 2, perché un controllo che non può guardare non è un verde; `pnpm cf-analytics:off --host <hostname>` risolve il sito Web Analytics dell'account e lo disattiva via API pubblica (`PUT /accounts/{account_id}/rum/site_info/{site_id}` con `enabled: false`), è idempotente (sito già spento o con `auto_install: false` è un no-op) e rifiuta un match ambiguo, leggendo il token solo da `CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID` e senza stamparlo mai. Il self-test `scripts/cf-web-analytics.test.cjs` pinna i quattro casi di fallimento, il fail-closed, la risoluzione per host, l'unicità della PUT e l'assenza del token nell'output. Nello stesso giro: il job `test-e2e` di `ci.yml` costruisce `packages/widget/dist-widget/` (`build:widget`) — senza quel passo gli arm del widget fallivano per un motivo d'artefatto, misurato sulla coppia a origine opaca 2 failed — e il prerequisito entra in `docs/TESTING.md`/`docs/DEVELOPMENT.md`. Verifica: `node scripts/cf-web-analytics.test.cjs`, `pnpm check:scripts` (28/28), `pnpm check:docs`, `pnpm knip` e la coppia E2E `opaque-origin iframe arm` verde nei profili `licensed` (201/200) e `community` (503/401).

### Changed
- **Il catalogo dei provider dichiara fatti verificati e datati, e la riga di verifica è visibile nella card (fase 257, piano 257-01, 2026-11-28)**. Ogni preset della costante condivisa espone ora `supported` e una `verification` con data ISO, fonte di prima parte e metodo — `probe` solo quando una chiamata di discovery è davvero riuscita con una chiave esistente, `doc` per la citazione della documentazione vendor. La `GET /api/provider-presets` unisce questi metadati per slug alle righe del DB e calcola `stale` con la soglia nominata `PROVIDER_VERIFICATION_MAX_AGE_DAYS = 90` in un modulo server puro, così il client non duplica la soglia; uno slug uscito dalla costante sparisce dalla lista e dal dettaglio senza alcun `DELETE` sul DB. La card mostra la riga sempre: «Verificato il {data}», «Ultima verifica: {data}» oltre i 90 giorni, «Nessuna verifica registrata» quando il campo manca. Il normalizzatore lato client scarta una data malformata (mai una data inventata), riduce la fonte a http/https prima dell'`href` e tratta `supported` assente come `false`. Zero migrazioni Prisma, zero dipendenze nuove.
- **Il catalogo scende a diciassette preset con valori di prima parte, e i quattro slug senza sostituto corretto restano solo come righe orfane (fase 257, piano 257-02, 2026-11-28)**. `deepseek`, `kimi-moonshot`, `nvidia-nim`, `openai-codex`, `qwen-apikey`, `xai-apikey`, `zai-glm`, `nous-portal`, `minimax`, `minimax-china`, `gemini` e `xiaomi-mimo` portano i valori verificati il 2026-11-27 sulle rispettive pagine vendor; `gemini` dichiara finalmente `authMethod: "x-api-key"`, `xiaomi-mimo` è un preset `type: "openai"` su `https://api.xiaomimimo.com/v1`, `minimax` e `minimax-china` hanno basi distinte e `zai-glm` resta sul documentato `/api/paas/v4` con `glm-5.3`. OpenCode è un unico preset (`opencode`, base `https://opencode.ai/inference/openai/v1`, default `deepseek-v4.1-flash`) e la description dichiara le due limitazioni: il free tier funziona solo dentro il client OpenCode e le famiglie Responses/Messages/native Gemini non sono coperte. `opencode-go`, `opencode-zen`, `qwen-oauth` e `xai-grok-oauth` escono dalla costante e spariscono dalla GET, mentre le righe `provider_presets` restano e la pulizia è manuale (SQL in `docs/PROVIDER_CATALOG.md`); `openai-codex`, `nous-portal` e `copilot-acp` restano visibili con `supported: false`, `github-copilot` resta un riferimento manuale verificato. Il probe è attribuito solo alle due letture keyless del catalogo modelli (`opencode`, `nvidia-nim`), rilette verdi il 2026-11-28; l'enumerazione esplicita delle credenziali ha trovato il DB irraggiungibile e nessuna variabile provider presente, quindi ogni preset non-keyless resta `doc` e l'esito per preset è registrato in `257-PROBE-RESULTS.md` (solo nomi di riga o di variabile, mai valori). Il nuovo `docs/PROVIDER_CATALOG.md` rende ispezionabile la tabella delle verifiche, la policy degli orfani, la regola `isInstalled` per nome e il fix manuale dei provider OpenCode installati dai vecchi preset. Verifica: build di shared, test `providerPresets` (13 verdi), i gate node della corrispondenza tipo→endpoint su ogni `probe`, `pnpm check:docs` e `pnpm changelog:check`.

### Fixed
- **Il dialog dei provider non riscrive più un tipo sconosciuto quando cambia solo il nome, e il percorso di riparazione `xiaomi` a 0 modelli resta aperto (quick 261129-prj, 2026-11-29)**. L'update invia `type`/`endpointType` solo quando il selettore del tipo è stato davvero usato: il default `openai` con cui viene mostrato un provider `UNKNOWN` è una riparazione di visualizzazione, non una decisione, quindi un salvataggio del solo nome lascia intatto il tipo memorizzato; una modifica del solo protocollo di un provider `generic` viaggia comunque come `endpointType`. Il caso reale della riga `xiaomi-mimo` installata prima del cambio di tipo è coperto da un test di regressione (0 modelli → `type: "openai"`, `endpointType: null`) e da una procedura di riparazione in `docs/PROVIDER_CATALOG.md`; il gate dei nomi a 409 e il nome del preset restano invariati per scelta. Nello stesso giro la lista modelli della Prova è deduplicata prima di diventare chiavi React (conteggio e righe coincidono), `Provider.endpointType` è tipizzato `EndpointType | null` nel contratto condiviso, `messageFor` è condiviso dal pannello e tre chiavi provider morte sono rimosse dalle otto locale. Verifica: `provider-dialog.test.tsx`, `custom-provider-dialog.test.tsx`, `provider-preset-catalog.test.tsx`, `i18n:check` (2894 chiavi × 8), build di shared, `pnpm typecheck`, `pnpm lint`, `pnpm knip` e `pnpm check:docs` verdi.
- **I form di accesso si riprendono da un errore transitorio, mentre l'header resta protetto dal loop di fetch; e `SSR_API_ORIGIN` è dichiarato nell'immagine (fase 256 WR-01/WR-02, 2026-11-29)**. `useAuthConfig` accetta ora un oggetto di opzioni: `retryOnMount` torna a `true` per default, così login e registrazione riprovano quando un nuovo consumatore monta su una query fallita, mentre l'`header` (PageActions) passa `false` e mantiene la protezione contro il loop che la fase aveva misurato (4608 fetch in 500 ms). `SSR_API_ORIGIN` entra nel `Dockerfile.frontend` con `http://127.0.0.1:3000` — il default corretto per l'immagine all-in-one — e i due compose continuano a sovrascriverlo con lo stack separato; in produzione un valore assente produce un warning una sola volta invece di un fail-open silenzioso. Verifica: test di montaggio/rimontaggio per entrambe le posture in `use-auth-lifecycle.test.tsx`, nuovo `ssr-api-origin.test.ts`, suite frontend 2943 verdi.
- **Le date di verifica impossibili non passano più, e i link «Fonte» e il motivo del blocco sono raggiungibili da tastiera (fase 257 WR-01/WR-03/WR-04/WR-05, 2026-11-29)**. `Date.parse` arrotonda un giorno fuori calendario (`2026-02-30` → 2 marzo), quindi la sola forma ISO lasciava passare una data falsa: il normalizzatore client ora valida con round-trip dei componenti e scarta anche il 29 febbraio di un anno non bisestile, mentre il 29 febbraio reale sopravvive. Ogni link «Fonte» porta `aria-label` «Fonte — <preset>», così diciassette link non condividono più lo stesso nome accessibile (il testo visibile resta prefisso, WCAG 2.5.3). Il motivo per cui un preset non supportato non è installabile vive in un nodo `sr-only` collegato con `aria-describedby`, non più solo in un `title` su uno span non focalizzabile. Nello stesso giro lo SQL di riparazione di `docs/PROVIDER_CATALOG.md` usa le colonne reali quotate (`"baseUrl"`, `"lastError"`, `"lastSyncAt"`) e i due commenti ormai falsi sulla guardia nativa e sul tag `@public` sono corretti. Verifica: casi nuovi nei test del normalizzatore e del catalogo, suite frontend 2938 verdi, `pnpm check:docs` verde.
- **La sonda di connessione risponde con token che il dialog traduce, e il campo «tipo di endpoint» ha una copy propria in tutte e otto le lingue (fase 258 WR-03/WR-04, 2026-11-29)**. `probeDiscovery` restituiva una stringa inglese redatta («Probe failed: could not reach the server») che il dialog localizzato rendeva alla lettera, trasformando un 401 in «server irraggiungibile». Ora il wire porta un token (`auth`/`timeout`/`network`) e il client lo mappa sulla copy localizzata; un valore sconosciuto o legacy ricade su un messaggio generico, mai sul testo grezzo. Il percorso di errore del campo *tipo di endpoint* mancante usava `settings.llm.providerRequired` («Scegli un tipo di provider fra quelli ammessi»): una chiave dedicata `settings.providers.dialog.endpointTypeRequired` nelle 8 locale descrive il campo vero. Verifica: casi nuovi in `providerService.test.ts` e `custom-provider-dialog.test.tsx`, `i18n:check` (2897 chiavi × 8 locale, 0 mancanti), suite frontend 2936 verdi e server 6876 verdi.
- **`endpointType` vive solo sui provider generici, e cambiarlo con dei modelli presenti passa dal gate 409 (fase 258 WR-01/WR-02, 2026-11-29)**. La create memorizzava `endpointType` anche su un tipo concreto: un successivo `PUT {type:"generic"}` ereditava il protocollo stantio. Ora il servizio scrive il protocollo solo per `type: "generic"` e la rotta normalizza a `null` un `endpointType` inviato su un provider concreto. Il gate dei modelli guardava solo il cambio di `type`, mentre anche il cambio di `endpointType` ri-deriva l'handler: ora rifiuta con 409 entrambi i cambi finché esistono righe modello. Verifica: 3 casi nuovi in `providers.test.ts` e `providerService.test.ts`, suite server 6874 verdi.
- **La pianificazione in modalità plan parla anche il protocollo nativo Gemini, invece di degradare in silenzio all'esecuzione diretta (fase 258 WR-05, 2026-11-29)**. `planRunner.callLLM` non aveva il braccio `gemini`: un provider nativo Gemini — o un provider `generic` con `endpointType: "gemini"`, configurazione che la fase 258 rende raggiungibile — finiva nel default e falliva entrambi i tentativi di piano. Il braccio ora riusa gli stessi helper del percorso non-streaming (`services/geminiRequest.ts`: corpo `systemInstruction` + estrazione multi-parte), costruisce l'URL con l'unica regola `buildProviderUrl` e autentica con `x-goog-api-key`. Gli helper escono da `providerService` in un modulo leggero, ri-esportati per compatibilità, così il planner non trascina il grafo del provider service. Verifica: nuovo caso in `planRunnerUrl.test.ts` (URL `/v1beta/models/<model>:generateContent`, header corretto, piano parsato), suite server 6871 verdi.
- **Un provider creato senza un tenant risolto non finisce più nell'organizzazione `0000…`, e cancellarne uno inesistente risponde 404 invece di 500 (2026-11-29)**. La rotta `POST /api/providers` si fidava di `req.organizationId!` (il `!` è solo TypeScript): se il campo era assente — la ri-entrata e il bypass collector/MCP del `tenantContextMiddleware` non lo popolavano — Prisma applicava il default di schema e la riga diventava invisibile a ogni lettura scoped (`PUT` 404, `DELETE` 500). Ora la ri-entrata copia l'organizzazione dallo store ALS (mai il sentinella `BYPASS`, mai sopra un valore già presente) e la rotta rifiuta con il 404 di tenant un'organizzazione mancante prima della scrittura. Il servizio di cancellazione espone `ProviderNotFoundError` con il codice `P2025` e la rotta mappa anche il proprio contratto di not-found, così un id inesistente non esce più come 500. Test: `providers.test.ts` e `providerService.test.ts` (182 verdi sui file toccati, suite server 6870 verdi).

## [v0.34.0] — 2026-11-24

### Added
- **La credenziale statica di un server MCP diventa un segreto write-only cifrato e il modulo di connessione la maschera (quick 261117-stu, 2026-11-17)**. `POST`/`PUT /api/mcp-connections` e l'installazione dal marketplace accettano un `credential` opzionale non vuoto solo con `authType: "static"`; il valore viene cifrato in `credentialsEncrypted` e nessuna risposta lo restituisce — l'unico campo derivato è `hasCredential: boolean`. Il modulo mostra un selettore di autenticazione (nessuna / chiave API statica), un campo password mai precompilato con l'indicatore «già configurata» in modifica, e una riga avanzata per nome header e prefisso del valore. Una voce di catalogo può dichiarare `authType: "static"` con `authHeaderName`/`authValuePrefix`: installarla senza credenziale è un 400 esplicito e il valore fornito viene cifrato copiando la forma sulla connessione. `resolveConnectionHeaders` decifra e inietta la credenziale sotto l'header configurato (la credenziale vince su un header omonimo), fallisce chiuso su un blob illeggibile e non registra mai il segreto; cambiare `authType` lontano da static azzera il blob nello stesso update, con eventi di audit `mcp.credential_set` / `mcp.credential_cleared` privi del valore. La migration è additiva (quattro colonne con default) e `docs/MIGRATION_AUDIT.md` è rigenerato. Verifica: suite shared `mcp-connection-schema`, `mcpClient`, `mcpRoutes`, `marketplace`, form e install dialog frontend, `pnpm audit:migrations`, typecheck/lint e `i18n:check` verdi.
- **Il probe MCP può raggiungere server self-hosted su loopback o LAN solo con un opt-in esplicito dell'operatore, mentre ULA, link-local e cloud-metadata restano sempre bloccati (quick 261117-stu, 2026-11-17)**. `MCP_PROBE_ALLOW_PRIVATE` (default `false`, transform booleano esplicito) viene letto solo dentro `createPinnedMcpProbeTarget`: quando è `true` le due rotte di probe — `POST /api/mcp-connections/:connectionId/test` e `POST /api/mcp-marketplace/:entryId/test` — passano `allowLoopback` e `allowPrivate`, senza alcun effetto su install o connessioni live. Il blocco IPv6 `fc00::/7` torna incondizionato come già dichiarato dal contratto di `assertSafeProbeUrl`, e link-local e host di metadata restano rifiutati in ogni configurazione. `.env.example` e `docs/MCP_MARKETPLACE.md` documentano l'ambito ristretto e il trade-off. Verifica: `mcpProbe`, `ssrfGuard` e `envExampleParity` verdi (conteggio schema 129 → 130), `pnpm check:docs` verde.
- **Il dettaglio del marketplace espone il probe pre-installazione con il pulsante «Prova» (quick 261117-s7p, 2026-11-17)**. L'amministratore verifica una voce del catalogo senza installarla: il pulsante resta disabilitato e mostra «Verifica in corso…» mentre il probe gira, un toast riporta «N strumenti disponibili» in caso di successo o il messaggio del server in caso di errore, e la pagina rilegge la voce così il badge di salute riflette la misurazione. Le voci OAuth restano rifiutate dal server con la loro spiegazione. Verifica: `marketplace-detail-page.test.tsx` (6 casi: ramo Installa/Disinstalla, URL con workspace, probe riuscito/fallito/in corso), typecheck e lint frontend, `i18n:check` verdi.
- **La fusione RRF della ricerca ibrida diventa matematica Rust condivisa fra browser (WASM) e server (addon nativo napi), con un unico corpus di parità (piano wasm RRF step D, 2026-11-12)**. `packages/wasm-core/src/rrf.rs` implementa `fuse` e `fuse_workspaces` con la semantica pinnata dalle suite: l'indice dell'array è il rank e ogni gamba contribuisce `1/(k+rank+1)` (`RRF_K=60`), ogni entry è creata una sola volta dalla prima occorrenza (i duplicati accumulano solo score e flag `source`), l'ordinamento è score DESC / documentId ASC / chunkIndex ASC con sort **stabile** sui pareggi completi, la dimensione del corpus ha la guardia `|| 1` (`NaN` → 1) e `chunkIndex` deriva dal suffisso del chunkId con la semantica `parseInt` di JS. Lo stesso core è compilato due volte: dalle funzioni wasm-bindgen `rrfFuse`/`rrfFuseWorkspaces` in `lib.rs` (nessun consumatore UI: serve al gate di parità nel browser) e dal nuovo crate privato `packages/wasm-core-node` (napi/napi-derive, licenza MIT in allowlist) che produce `native/rrf.node`. `hybridSearchService.ts` chiama ora `rrfNative.fuse`/`rrfNative.fuseWorkspaces` rispettivamente in `hybridSearch` e `multiWorkspaceSearch`; si è spostato solo il calcolo del ranking — assemblaggio dei campi, flag `source`, `slice(limit)` e arricchimento dei metadati restano in TS, e i metadati non attraversano mai il confine Rust (solo stringhe, numeri e `Option<String>`). Nessun fallback TS (Q6=b): il loader `rrfNative.ts` lancia all'import con il comando di build se `native/rrf.node` manca o non espone le due funzioni, quindi un deploy non può degradare in silenzio. Il corpus unico `packages/wasm-core/fixtures/rrf-corpus.json` (14 voci `rrfFuse` + 10 `rrfFuseWorkspaces`) è eseguito da `rrf-parity.test.ts` (TS vs WASM) e `rrfNativeParity.test.ts` (TS vs nativo) con uguaglianza profonda, ordine delle chiavi e assenza delle chiavi opzionali incluse; `rrf-tests.rs` lo rispecchia in `cargo test`. L'artefatto è platform-specific: `build.mjs` gestisce `.so`/`.dylib`/`.dll`, `TARGET` e l'host musl (`-C target-feature=-crt-static`), turbo costruisce prima di server build/test/dev, e `docker/Dockerfile.server` compila l'addon in uno stage digest-pinned `rust:1.99-alpine` (il cui triple host è già `<arch>-unknown-linux-musl`) copiando solo `native/rrf.node` nell'immagine runtime. `docs/WASM.md` documenta la sezione «RRF fusion (WASM step D)». Verifica: `pnpm check:docs`, `pnpm changelog:check` (16 voci in `[Unreleased]`), `pnpm lint` (0 errori, soli warning di debito preesistenti), `pnpm typecheck`, `pnpm test` (401 suite, 5860 test passati, 3 saltati, 15 todo), `NETWORK_EGRESS_BLOCKED=1 pnpm test --force` (0 cache hit), `pnpm knip --exclude duplicates --no-tag-hints`, `node scripts/cargo-license-check.cjs` (43 crate), `cargo test --manifest-path packages/wasm-core/Cargo.toml` (99 test), `pnpm --filter server test rrfNativeParity` (25/25), `pnpm --filter frontend test rrf-parity dlp-parity normalizers-parity` (212 passati, 3 saltati) e `pnpm --filter frontend build` tutti verdi.
- **Gate di parità in CI per i normalizzatori WASM e sezione dedicata in docs/WASM.md (piano wasm step B Task 4, 2026-11-12)**. Dodici normalizzatori strutturali dei percorsi hot (chat list, vista streaming, sezione token della console, pannelli DLP) sono ora serviti dal crate `packages/wasm-core` (`normalizers.rs`, struct `Normalizers` sullo stesso loader same-origin) con semantica no-fallback: in caso di caricamento WASM fallito i consumatori mostrano lo stato errore `wasm.loadError` esistente, senza fallback TS a runtime. La parità TS-vs-WASM è presidiata da `normalizers-parity.test.ts` sul corpus fisso `packages/wasm-core/fixtures/normalizers-corpus.json` (voci per null/chiavi mancanti, tipi errati, stringhe numeriche, Unicode, array-vs-oggetti; assert di uguaglianza profonde inclusivo dell'ordine delle chiavi), eseguito nel job `test-unit` di `ci.yml` subito dopo il gate DLP (`pnpm --filter frontend test normalizers-parity`, stesso toolchain Rust + wasm-pack 0.15.1 pinnato) e nella job `test-airgap` sotto `NETWORK_EGRESS_BLOCKED=1` come parte della suite frontend completa. Il confine JSON è manuale (`json_value.rs` su `js-sys` + `indexmap` — niente serde_json, le cui dipendenze transitive non rientrano nell'allowlist licenze del gate cargo). I tre formattatori `Intl` di `analytics-format.ts` restano in TS. Il tripwire anti-bloat resta sotto il cap 9337 (misurato 9099, la nuova suite aggiunge 3 conteggi). Verifica: `pnpm --filter frontend test normalizers-parity` (136 passate, 3 saltate), `pnpm check:docs`, `pnpm changelog:check`, lint, typecheck, suite unit completa e run air-gap verdi.
- **CI parity gate per il pipeline WASM: corpus fisso TS-vs-WASM + controllo licenze cargo (piano wasm Task 4, 2026-11-11)**. Un corpus fisso di 50 stringhe (`packages/wasm-core/fixtures/corpus.json` — veri positivi per pattern, near-miss IBAN/email/codice fiscale, casi Unicode con offset UTF-16, stringa vuota e lunga) viene scansionato sia dal riferimento TS (`scanContent` di `packages/server/src/services/dlpFilter.ts`, importato direttamente nella vitest `dlp-parity.test.ts`) sia dal motore WASM compilato, asserendo array `matches` identici (type/index/length/matchedText) e `redactedText` identico; il gate gira nel job `test-unit` dopo `pnpm wasm:build` (toolchain Rust via `dtolnay/rust-toolchain` + target `wasm32-unknown-unknown`, wasm-pack 0.15.1 pinnato, cache `Swatinem/rust-cache`, `cargo test` incluso) e la job `test-airgap` ora costruisce il pkg con `NETWORK_EGRESS_BLOCKED=1` per provare che la suite gira con gli artifact wasm presenti senza egress. `scripts/cargo-license-check.cjs` (con self-test in `scripts/cargo-license-check.test.cjs`, eseguito da `pnpm check:scripts`) legge `cargo metadata` di `packages/wasm-core` e impone la stessa allowlist a 8 licenze del gate npm, con l'eccezione documentata Unicode-3.0 per `unicode-ident` (record in stile COPY_VERDICTS nell'header); è cablato nel job `license-policy-check`. Verifica: `pnpm wasm:build && pnpm --filter frontend test dlp-parity` (51/51 verdi), `cargo test` (35/35), `node scripts/cargo-license-check.cjs` exit 0, typecheck/lint frontend verdi, parity verde anche con `NETWORK_EGRESS_BLOCKED=1`.
- **I chat connector tornano una feature community sotto AGPL-3.0-or-later (fase 247, 2026-11-11)**. Gli adapter di piattaforma Telegram, Discord (REST + Gateway WS), Slack e WhatsApp Cloud API rientrano in `packages/server/src/services/connectors/` insieme ai test v0.25, e la `initConnectors()` esplicita li registra nel registry fail-closed all'avvio (nessun side-effect all'import); il reconciler del Gateway Discord riconnette gli abilitati e sfratta i disabilitati ogni 10 secondi, con chiusura in `shutdownSequence` prima di `prisma.$disconnect()`. Il fake-kit E2E torna in community dentro `routes/e2eHelpers.ts` (le quattro spec `connectors-*` non si auto-skippano più per licenza e rientrano nella pubblicazione), il flag `connectors_enabled` sparisce dal contratto condiviso (16 → 15) — le licenze già emesse continuano a funzionare perché i flag JWT sconosciuti sono ignorati — e la sezione Impostazioni → Connettori mostra una notice community statica nelle otto locale, con la UI admin dedicata rimandata a una fase frontend. I due seam `PluginContext.registerChatConnectorAdapter` / `handleChatConnectorInbound` restano nel contratto come estensione per plugin di terze parti, senza consumatori in-tree. Verifica: `pnpm check:full`, `pnpm audit:migrations` (nessuna migration) e `node scripts/license-artifacts.test.cjs` verdi; cap del test-count ricalibrato sulla misura del job.
- **La Console torna nella chat come overlay ancorato all'header: tre sezioni, nessun polling e nessuno stato persistito (fase 246, 2026-11-08)**. Un pulsante `PanelRight` apre il pannello accanto ai controlli di lingua/tema e alla comparazione modelli, sopra la colonna dei messaggi e senza reflow: si chiude con un click fuori, con `Esc` o con un secondo click sul pulsante, e non ricorda nulla fra un caricamento e l'altro. Le sezioni sono **Token** (IN/OUT/TOT di oggi, totale della conversazione e dettaglio ordinale per risposta), **Privacy** (click-through dal badge di un messaggio, payload mascherato dal server) e **Skill & MCP** (riferimento statico delle cinque skill built-in e connessioni in scope); il pannello legge i dati solo all'apertura, non invoca nulla e non cambia il modello. Zero, payload illeggibile ed errore HTTP restano tre fatti distinti. Verifica: `pnpm --filter @simmetric-chat/frontend i18n:check`, `pnpm changelog:check` e le suite della Console (`chat-view-console`, `chat-console`, `use-chat-tokens`) verdi.
- **La barra del compositore della chat riporta la dettatura, gli allegati di conoscenza e la palette delle skill, e il client torna a emettere `skillCall` (fase 245, 2026-11-08)**. La dettatura usa l'API Speech del browser senza alcuna dipendenza nuova e non è continua: una frase per attivazione, inserita al cursore senza scartare il testo già scritto, con il pulsante assente — non disabilitato — dove il browser non la espone. Gli allegati di conoscenza diventano chip rimovibili sopra il campo, con un massimo di cinque selezioni allineato al limite del body di richiesta, e viaggiano come `attachedArchiveIds`: sono contesto della domanda, mai testo dell'utente. La palette `/` elenca solo le skill invocabili (custom ∪ accessible, abilitate) senza il gruppo dei builtin e si ferma a dieci righe; selezionare una riga inserisce `/slug ` nel campo e non invia. L'invocazione digitata `/slug argomenti` produce ora un `skillCall` strutturato accanto al messaggio, che resta esattamente il testo scritto; un'invocazione con parametri obbligatori mancanti non viene inviata e mostra un avviso inline, mentre uno slug sconosciuto passa come messaggio normale. Verifica: `pnpm --filter @simmetric-chat/frontend i18n:check`, `skill-args.test.ts`, `skill-invocation-transport.test.tsx` e `chat-model-selection.test.tsx` verdi.

### Changed
- **La fase delle coorti di upgrade si chiude con una sola run completa e i rischi residui pubblicati (fase 253, piano 253-08, 2026-11-23)**. Quattro coorti e il toolchain hanno mosso l'albero in commit separati: Tier 1 runtime (MCP 2.4.0 accoppiato, AWS SDK pinnato a 3.1175.0, `dompurify` 3.5.0, `dotenv` 18, Milvus del collector 3.0.10), Tier 2 frontend (`vite` 8.3.8 con `rolldown` sulla linea 1.2.x), Tier 3 build/test (eslint 10.15.0, `typescript-eslint` 8.73.0, turbo 2.11.13, knip 6.48.0, `@playwright/test` 1.65.1, `vitest` 5.1.1, `@testing-library/jest-dom` 8), Tier 4 dev-only (`http-proxy-middleware` 4.2.2, Tauri escluso) e pnpm 12.23.0. `pnpm outdated -r` scende da 68 a 18 righe-pacchetto, l'albero di produzione resta a 973 pacchetti e `pnpm audit --prod` passa da un high a **zero**. Il high di produzione su `effect` è chiuso dall'override di stesso major (`effect@3.20.0: 3.22.1`), l'advisory `picomatch` è **ritirato upstream** e resta solo il high dev-only `zod` accettato; il pin globale `prisma@7.10.0` dell'immagine Docker è documentato come seconda superficie dell'advisory `effect`, fuori perimetro. Prova d'insieme: `pnpm test` verde (shared 982, server 6717 + 3 saltati, frontend 2786 + 3 saltati, collector 256, widget 512), integration server su Postgres reale (con l'unico rosso preesistente `wikiGraphStage`, riprodotto a HEAD prima delle coorti e registrato in `deferred-items.md`), integration collector eseguita su pgvector (4 test verdi; le suite Chroma e Milvus si auto-saltano per assenza dei server), le quattro suite unit sotto `NETWORK_EGRESS_BLOCKED=1` verdi con i gate grep air-gap, e il conteggio community fermo a 10271 sotto il cap 10568. Le run E2E licenziata e community vengono **eseguite** e restano **rosse** per cause preesistenti e fuori perimetro — la CSP della fase 252 blocca tre fetch cross-origin in-page e la topologia dei plugin sibling su questo host produce 402 da piano Free e un manifest più ampio delle attese — con l'esito e la diagnosi registrati nel ledger di fase, non dichiarati verdi. Verifica: `pnpm test`, `pnpm --filter @simmetric-chat/server test:integration`, `env -u DATABASE_URL pnpm --filter @simmetric-chat/collector test:integration`, `pnpm test:e2e` / `pnpm test:e2e:community`, `node scripts/e2e-spec-coverage.cjs`, `pnpm check`, `node scripts/generate-notices.cjs` + `git diff --exit-code`, `node scripts/license-policy-check.cjs`, `pnpm audit --prod` e `pnpm changelog:check`.
- **Il toolchain pnpm si sposta a 12.23.0 in un commit separato e finale, e i due gate che lo consumano restano verdi (fase 253, piano 253-07, 2026-11-23)**. `packageManager` passa da `pnpm@12.21.0` a `pnpm@12.23.0`. Nel lockfile cambia solo la sezione `packageManagerDependencies`, con il riallineamento delle sue voci `@pnpm/exe.*` (12.21.0 → 12.23.0, più la nuova platform `linux-loong64`): `lockfileVersion` resta `'9.0'` e nessun campo `variant:` compare — la rimozione delle platform variants è l'unica breaking change della 12.23.0 che tocchi questo lockfile, mentre il rifiuto dei subdep locali dei pacchetti registry non scatta perché i `link:` del repo vivono nei manifest workspace. Nessun manifest di package cambia, nessuna dipendenza applicativa si muove, `minimumReleaseAge` e `minimumReleaseAgeExclude` restano invariati e nessun flag per-run li aggira. Prova dei gate che CI e immagini usano davvero: una copia dell'albero priva di `.git`, `node_modules` e file dotenv supera `pnpm install --frozen-lockfile` con 12.23.0 senza modificare il lockfile (la copia temporanea è rimossa subito dopo); `pnpm check` è verde alla stessa versione; `docker build -f docker/Dockerfile.server` completa con `corepack enable` e i due stage di install riportano `pnpm v12.23.0`. La versione di pnpm non entra nell'albero di produzione: la rigenerazione di `node scripts/generate-notices.cjs` lascia `THIRD_PARTY_NOTICES.md` byte-identico e in `docs/LICENSE_AUDIT.md` cambia solo la riga `Generated:` (973 pacchetti), quindi nessun artefatto legale è committato. I documenti che dichiarano la versione pinnata — README, CONTRIBUTING, AGENTS, i tre README dei package e `docs/{GETTING_STARTED,TESTING,ARCHITECTURE,DEVELOPMENT}.md` — sono allineati a 12.23.0. Verifica: `pnpm check` con pnpm 12.23.0, `pnpm install --frozen-lockfile` su copia priva di segreti, `docker build -f docker/Dockerfile.server -t simmetric-chat-server:253 .`, `node scripts/generate-notices.cjs` senza delta di contenuto, `pnpm check:docs`.
- **La coorte Tier 4 dev-only si sposta in un solo commit e resta fuori dal perimetro congelato (fase 253, piano 253-06, 2026-11-23)**. Sul server, nei dev, `http-proxy-middleware` **4.2.2** (pin esatto: pubblicato 199,0 h prima della misura, licenza MIT, OSV pulito). `@tauri-apps/cli` resta **escluso e fermo** a `^2.12.4` nelle devDependencies root: `src-tauri` è congelato by design (`src-tauri/FROZEN.md`, guardia `scripts/tauri-frozen.cjs`) e il pacchetto non fa parte della coorte, benché `pnpm outdated` proponga 2.12.6. Il bump `pnpm` non è in questo commit: `packageManager` resta `pnpm@12.21.0` ed è il commit separato finale (piano 253-07, D-04). Poiché il bump è dev-only l'albero di produzione non cambia: resta a 973 pacchetti, `node scripts/generate-notices.cjs` è idempotente e non produce diff — `THIRD_PARTY_NOTICES.md` e `docs/LICENSE_AUDIT.md` sono byte-identici e non vengono committati — e `pnpm audit --prod` resta a zero high (`effect` chiuso dal piano 253-02). `pnpm outdated -r` scende da 20 a 19 righe-pacchetto, con il solo `http-proxy-middleware` rimosso e nessuna riga aggiunta; `pnpm-workspace.yaml` è invariato (`minimumReleaseAgeExclude` non allargata, nessun `pnpm audit fix` né `pnpm update -r`). Verifica: `pnpm install`, `pnpm db:generate`, `pnpm check`, `pnpm --filter @simmetric-chat/server test` (437 suite, 6717 passati, 3 saltati), `node scripts/generate-notices.cjs` con `git diff --exit-code` vuoto, `node scripts/license-policy-check.cjs` e `pnpm audit --prod`.
- **La coorte Tier 3 build/test si sposta in un solo commit, installa il browser della nuova revisione e non regredisce alcun gate (fase 253, piano 253-05, 2026-11-23)**. Sul root: `eslint` 10.15.0, `typescript-eslint` 8.73.0, `knip` 6.48.0 (manifest `^6.47.0`; il resolver caret sceglie 6.48.0, sopra la finestra di 24 h), `turbo` 2.11.13 e `@playwright/test` 1.65.1; sul frontend, nei dev: `eslint` 10.15.0, `typescript-eslint` 8.73.0, `jsdom` 31.0.1, `vitest` 5.1.1 e `@testing-library/jest-dom` **8.0.0** (major 7→8, assorbito qui per D-10); sul server, nei dev: `supertest` 7.3.2 e `commander` 15.1.0; sul collector, nei dev: `commander` 15.1.0. `@testing-library/jest-dom` 8 richiede solo `vitest >= 5 < 6`: il 5.1.1 soddisfa il peer e il setup resta `import "@testing-library/jest-dom/vitest"`. Restano **esclusi e fermi** `@tauri-apps/cli` 2.12.4 (`src-tauri` congelato), `http-proxy-middleware` 4.2.1 (Tier 4, commit successivo), il `jsdom` 29.1.1 del server (parser di produzione, hold Tier 5) e `packageManager` `pnpm@12.21.0` (bump in un commit separato). Playwright 1.65.1 porta la revisione `chromium-headless-shell` v1255: il browser è installato, nessuna run E2E in coorte (la suite completa è il gate di fine fase). `pnpm outdated -r` scende da 30 a 20 righe-pacchetto (dev 15 → 5), l'albero di produzione resta a 973 pacchetti (`THIRD_PARTY_NOTICES.md` byte-identico, `docs/LICENSE_AUDIT.md` cambia solo il timestamp) e `pnpm audit --prod` resta a zero high. Verifica: `pnpm check` (eslint 10.15.0, typescript-eslint 8.73.0, turbo 2.11.13, knip 6.48.0; allowlist `knip.json` invariata), suite frontend (301 file, 2786 test passati, 3 saltati), server (437 suite, 6717 passati, 3 saltati) e collector (23 suite, 256 passati), `npx playwright install chromium` (la variante `--with-deps` richiede sudo e non ha TTY su questo host: il browser v1255 è installato, le dipendenze di sistema sono quelle già presenti; la CI usa `--with-deps`), `node scripts/generate-notices.cjs` idempotente dopo il commit, `node scripts/license-policy-check.cjs` e `pnpm audit --prod`.
- **La coorte Tier 2 framework/frontend si sposta in un solo commit con il bundler accoppiato, e il frontend costruisce e fa SSR senza regressioni (fase 253, piano 253-04, 2026-11-23)**. Sul frontend: `@tanstack/react-query` 5.108.2, `@tanstack/charts` 1.5.0 (pin esatto), `react-hook-form` 7.92.0, `@hookform/resolvers` 7.0.8, `react-resizable-panels` 4.24.1, `zustand` 5.1.0, `lucide-react` 1.77.0, `tailwind-merge` 3.7.1 e `recharts` 3.11.0; nei dev: `@vitejs/plugin-react` 6.3.0, `@babel/core` 8.1.3, `@rolldown/plugin-babel` 0.3.1, `eslint-plugin-react-refresh` 0.5.8 e `@tanstack/devtools-vite` 0.8.7; sul widget, nei dev: `postcss` 8.5.33 e `autoprefixer` 10.7.0. Il bundler è accoppiato: `vite` 8.3.8 **esatto** nel frontend (caret `^8.3.8` nel widget) dichiara `rolldown: ~1.2.18`, quindi il manifest dichiara `rolldown` `~1.2.18` e il lockfile resta sulla linea 1.2.x (risolta 1.2.19) — mai 1.3.x, anche se `pnpm outdated` lo propone come latest. Restano tenuti e fermi `i18next` 26.7.2, `react-i18next` 17.1.13 e il trio TanStack (`@tanstack/react-start` 1.168.61, `@tanstack/react-router` 1.170.46, `@tanstack/router-plugin` 1.168.48), `minimumReleaseAgeExclude` non è allargata e nessun target è preso da «latest». `pnpm outdated -r` scende da 46 a 30 righe-pacchetto, l'albero di produzione resta a 973 pacchetti e `pnpm audit --prod` resta a zero high. Verifica: `pnpm check`, suite frontend (301 file, 2786 test passati, 3 saltati), `pnpm --filter @simmetric-chat/frontend build`, `smoke:build`, `node scripts/check-router-dedup.mjs`, `pnpm --filter @simmetric-chat/frontend airgap:check`, `node scripts/generate-notices.cjs` (idempotente), `node scripts/license-policy-check.cjs` e `pnpm audit --prod`.
- **La coorte Tier 1 runtime si sposta in un solo commit e il runtime non regredisce (fase 253, piano 253-03, 2026-11-23)**. Sul server: `axios` 1.21.1, `dompurify` 3.5.0 (minor sensibile — security release con cambi di comportamento, con i tre call site su config esplicite), `express-rate-limit` 8.7.5, `pg-boss` 12.39.0, `ws` 8.23.0 (exact), `simple-git` 4.1.0, `puppeteer` 25.18.1, `stdnum` 1.17.4, `pdfjs-dist` 6.5.438, `nodemailer` 10.6.1 (exact), `@aws-sdk/client-s3` e `@aws-sdk/lib-storage` 3.1175.0 (pin exact di una versione invecchiata: il treno notturno rende «latest» inutilizzabile), `dotenv` 18.0.10 (major 17→18, superficie solo CLI Prisma), `@modelcontextprotocol/client` e `@modelcontextprotocol/server` 2.4.0 (exact, bump accoppiato: `@modelcontextprotocol/core` si deduplica su una sola 2.4.0 e il peer `^2.4.0` di `@modelcontextprotocol/node` 2.1.2 è finalmente soddisfatto) e `@tavily/core` 1.1.0 (major 0.x→1); sul collector `@langchain/core` 1.5.0, `@zilliz/milvus2-sdk-node` 3.0.10 (air-gap: `telemetry: { enabled: false }` invariato), `read-excel-file` 9.3.20, `youtube-transcript-plus` 2.0.5 e `axios` 1.21.1; sul widget `axios` 1.21.1, `dompurify` 3.5.0 ed `express-rate-limit` 8.7.5; sul root `dotenv` 18.0.10. Restano fermi i Tier 5 (`undici` 7.30.2, famiglia Prisma 7.10.1, `jsdom` 29.1.1, Milvus del server 2.6.17) e `minimumReleaseAgeExclude` non è allargata. `pnpm outdated -r` scende da 68 a 47 righe-pacchetto, l'albero di produzione resta a 973 pacchetti e `pnpm audit --prod` resta a zero high. Verifica: `pnpm check`, suite server (437 suite, 6717 test), collector (23 suite, 256 test) e widget (33 suite, 512 test), suite MCP (170), sanitizer/export (42), collector sotto `NETWORK_EGRESS_BLOCKED=1` (256), `milvusProvider` + `hfLocalEmbedding.airgap` (27), arm S3/MinIO eseguito (60), `node scripts/generate-notices.cjs` byte-stabile, `node scripts/license-policy-check.cjs` e `pnpm audit --prod` verdi.
- **In Impostazioni → Provider ogni riga della lista dei modelli espone due caselle, OCR ed Embedding, che persistono `isOcr` / `isEmbedding` con il solo campo cambiato (quick 261108-m1j, 2026-11-08)**. Le caselle riflettono il valore memorizzato e scrivono attraverso l'endpoint di aggiornamento del modello già esistente, inviando esclusivamente il flag toccato; quando nessuno dei due flag è attivo la riga mostra il badge «Linguaggio», derivato a ogni render e mai memorizzato. Senza `provider:write`, o mentre una scrittura sulla riga è in corso, le caselle restano visibili ma disabilitate. Un rifiuto del server — il 400 «not found on the Ollama server» e il 504 di verifica della disponibilità sono i casi realistici — riporta la casella allo stato precedente e mostra il messaggio del server: un revert silenzioso sarebbe indistinguibile da un controllo rotto. I vecchi badge di sola lettura Embedding/OCR spariscono, così la riga non dichiara due volte lo stesso fatto. Verifica: `pnpm --filter @simmetric-chat/frontend i18n:check`, `provider-models.test.tsx`, typecheck e lint verdi.
- **Rimossa la chiave `contact.custom` dalle otto locale del widget, e corretto il report che segnalava chiavi vive come inutilizzate (2026-11-08)**. La chiave non era letta da nessun componente: la scheda contatti costruisce l'etichetta del link personalizzato dal testo fornito dall'operatore (`contactConfig.customLabel`, con fallback sull'URL), non da una stringa tradotta. Il report inverso di `packages/widget/scripts/i18n-check.cjs` ne segnalava due, però: oltre a questa, anche `chat.openLabel`, che è viva (`ChatFab.tsx` la usa in un ternario insieme a `chat.closeLabel`, più i test). La causa era il riconoscitore: cercava `t(` seguito immediatamente da una stringa, quindi non vedeva le chiavi passate come argomento condizionale. Ora scorre l'intero argomento della chiamata (parentesi bilanciate) e conta ogni letterale con un punto; la scelta è dichiarata nel commento — meglio contare qualcosa in più che suggerire di cancellare una chiave renderizzata. Verifica: `i18n-check` del widget verde su otto locale e report inverso a 0.
- **I pulsanti delle schede provider e delle righe modello mostrano solo l'azione, non più il nome dell'entità (quick 261108-lke, 2026-11-08)**. In Impostazioni → Provider le etichette visibili diventano «Imposta predefinito», «Aggiorna», «Modifica», «Elimina» sulla scheda del provider e «Imposta predefinito», «Rinomina», «Elimina» sulle righe dei modelli; il nome del provider/modello resta nell'`aria-label`, che continua a identificare la riga per le tecnologie assistive, e il valore di `setDefault` ora inizia con la stessa azione visibile (WCAG 2.5.3 Label in Name). I titoli dei dialoghi di conferma mantengono il nome dell'entità. L'elenco dei modelli usa una griglia condivisa a tre colonne (nome | badge | azioni) via `subgrid`, così le colonne si allineano fra le righe, e la scheda provider adotta un unico token di spaziatura a 3 unità. Verifica: `pnpm --filter @simmetric-chat/frontend i18n:check`, `provider-models.test.tsx`, `providers-panel.test.tsx`, typecheck e lint verdi.

### Fixed
- **Il pool dei parser del collector torna lintabile: i due timer di `acquireSlot` e `runParseInWorker` sono dichiarati `const` al punto di assegnazione (fase 253, Step 0, 2026-11-23)**. `pnpm check` era rosso su `main` per due `prefer-const` residui in `packages/collector/src/services/parserWorkerPool.ts` (righe 112 e 176): il timer era dichiarato `let` e assegnato una sola volta. La dichiarazione ora è `const timer = setTimeout(...)` subito dopo la closure che la legge — la closure lo legge solo quando viene invocata, quindi non c'è TDZ a runtime — senza alcun cambio di comportamento: `done`, `settled` e `slotReleased` restano `let` perché riassegnati. Il fix è isolato in un commit neutro rispetto alle coorti di upgrade, così un rosso successivo è attribuibile alla coorte che lo introduce. Verifica: `npx eslint packages/collector/src/services/parserWorkerPool.ts` (0 errori), `pnpm --filter @simmetric-chat/collector test -- parseWorker` (9/9), `pnpm check` verde.
- **La lettura di dettaglio del marketplace restituisce `isInstalled` limitato al workspace attivo, quindi una voce già installata mostra «Disinstalla» invece di «Installa» (quick 261117-s7p, 2026-11-17)**. Il server calcola il flag con la stessa query della lista (`source="marketplace"` nella workspace indicata) e la richiesta di dettaglio porta il `workspaceId` sia nell'URL sia nella chiave di cache, così un cambio di workspace rifà la lettura. `workspaceId` è validato da uno schema Zod condiviso e autorizzato prima della query (owner, WorkspaceAccess o ProjectAccess; gli amministratori passano): una workspace non leggibile risponde 403 esplicito, non un `isInstalled: false` silenzioso. Verifica: `marketplace.test.ts` (installata/non installata/senza workspace, 403 e 400 su entrambe le letture) e `marketplace-detail-page.test.tsx` verdi.
- **Sette endpoint curati del catalogo usano ora i loro URL `/mcp` correnti e `streamable-http` (quick 261117-s7p, 2026-11-17)**. Cloudflare Workers, Cloudflare Observability, Cloudflare Docs, Linear, Sentry, DeepWiki e Semgrep erano rimasti sui vecchi path `/sse`; Notion resta l'unica voce `sse` e il catalogo resta a 15 voci. I database esistenti ricevono la correzione al successivo `prisma db seed`, che l'entrypoint Docker esegue a ogni avvio; su host di sviluppo serve un `pnpm db:seed` esplicito. Verifica: `seedCatalog.test.ts` (pin dei sette tratti id/url/transport, 15 voci) verde.
- **Le modifiche a pattern DLP e origin dei widget raggiungono ogni replica senza aspettare il TTL (quick 261117-go2, 2026-11-17)**. `packages/server/src/services/cacheInvalidationBus.ts` introduce l'unico bus di invalidazione cross-istanza: chi scrive pulisce prima la propria cache e pubblica sul canale Redis `cache:invalidate` un payload che contiene solo il nome del topic, mai dati — un peer che lo riceve scarta la cache e il successivo scan o richiesta rilegge da Postgres, quindi le cache non possono divergere sul contenuto, solo sul momento dell'ultima lettura. I pattern DLP (`dlpPatternService`) e l'unione degli origin dei widget (`widgetOriginAllowlistService`) sono i primi due consumatori: un pattern appena aggiunto è applicato e un origin rimosso non è più permesso su tutte le repliche immediatamente, mentre senza `REDIS_URL` il comportamento resta identico a oggi (la pulizia locale è l'intero meccanismo) e i TTL invariati di 5 minuti e 60 secondi restano il fallback per un messaggio perso. L'handler registrato sul bus è il clearer privato, non l'invalidatore esportato: un messaggio ricevuto non può quindi ripubblicare e innescare un loop fra le repliche. Pricing, catalogo OCR e cache di configurazione del widget restano limitati dal TTL e sono documentati, con la tabella di freschezza per cache, in `docs/SCALING.md` (che ora elenca nove consumatori Redis). Verifica: le suite del bus e dei due servizi, `dlpFilter`/`dlpScanAsync`/route DLP/widget/cors, typecheck, lint, `pnpm check:docs` e `pnpm changelog:check` verdi.
- **Il self-heal della tabella code pg-boss gira ora prima dello start, e lo stato della coda è visibile in `/api/health` (2026-11-17)**. Il servizio dichiarava «run once per boot BEFORE any pg-boss work» ma `index.ts` lo invocava dopo `startJobQueue()`: `boss.start()` esegue il bootstrap delle proprie code contro quella tabella, quindi sulla corruzione per cui il servizio esiste partiva su un indice rotto, falliva, e il latch di avvio — che non ritenta — lasciava la coda spenta; la riparazione atterrava poi su un processo che non poteva usarla fino al riavvio. Ora l'ordine è quello dichiarato e `bootOrder.test.ts` lo pinna. Il latch resta com'è, ed è corretto: il percorso di boot arriva a `startJobQueue()` solo dopo il guard di connessione Prisma (che esce con `process.exit(1)`), quindi un fallimento lì è una causa persistente — schema corrotto, privilegi mancanti — dove un retry ripeterebbe lo stesso errore; i guasti a caldo li copre il pool di pg-boss. Ciò che mancava era la visibilità: `GET /api/health` espone ora `checks.queue = { ok, state }` con `state` in `started` / `not-started` / `failed`, e `failed` degrada il payload con una voce `details` che nomina il riavvio come rimedio (`not-started` non è un fallimento: è lo stato di un processo che non ha eseguito il boot, come i test). Lo status HTTP resta 200, così l'healthcheck del container (`wget --spider`) non trasforma un guasto della coda in un restart loop. `docs/SCALING.md` §3 e §7.2 sono riscritti sui tre casi reali. Verifica: `bootOrder.test.ts` (103 test), `health.test.ts` (4 casi), `jobQueue.test.ts` (3 casi su `getJobQueueState`), suite server completa verde (408 suite, 6139 test passati), typecheck e lint senza errori, `pnpm check:docs` e `pnpm changelog:check` verdi.
- **La lista `allowedOrigins` di un widget ora è applicata davvero da capo a fondo (quick 261117-fqz, 2026-11-17)**. Prima il controllo esisteva solo sul mount interno e il browser non lo raggiungeva mai: il percorso è browser → servizio widget → API interna, e il servizio widget non inviava alcun origin, quindi chiunque conoscesse l'id del widget (pubblico nel markup di embed) poteva creare una sessione e chattare. Ora l'origin del visitatore si ricava dal `Referer` impostato dal browser sulla richiesta del documento iframe, viene normalizzato e iniettato come `embedOrigin` nel blocco del widget; il client lo riecheggia come `X-Widget-Origin` sulla creazione della sessione, sullo stream chat e sull'invio del lead; il servizio widget lo inoltra a ogni chiamata interna e il server lo confronta con la riga del widget in `widgetTenantContext`, rispondendo 403 prima che esista una sessione (una richiesta iframe negata risponde 403 con corpo vuoto). `null`, un valore vuoto e la lista vuota `[]` restano senza restrizioni; per un widget con lista configurata, invece, le route che creano una sessione o servono dati del tenant **negano** ora un origin non determinabile — referrer soppresso, `Origin: null` opaco, chiamata diretta server-to-server — e negano anche su un blob malformato (JSON illeggibile, non-array o nessuna voce utilizzabile) finché un admin non lo corregge, invece di allargare silenziosamente l'accesso. Il documento iframe continua a essere servito in quegli stessi casi, così un referrer soppresso costa la conversazione, non la pagina. Il controllo ferma gli embed non autorizzati che usano il loader distribuito e rivaluta la lista a ogni creazione di sessione, ma non è un confine di autenticazione contro uno script che parla direttamente col servizio widget: quello script può falsificare il `Referer` inviato al loader (una prova d'origine firmata HMAC non aggiungerebbe nulla, perché il ticket sarebbe emesso dallo stesso GET del loader non autenticato). Le anteprime admin richiedono il documento con `referrerPolicy="no-referrer"`, così restano utilizzabili senza inventare un bypass. Verifica: suite server e widget (allow, deny, cannot-decide, malformed e casing su entrambi i lati), typecheck e lint, `pnpm changelog:check` e `pnpm check:docs` verdi.
- **Ogni controllo ha un nome accessibile distinto per riga (IN-04, 2026-11-08)**. Il pulsante che apre e chiude i modelli e i pulsanti Salva/Annulla della rinomina ripetevano lo stesso testo su schede e righe diverse ("Mostra i modelli (1)" esisteva su ogni provider con un modello; "Salva" su ogni riga in modifica), quindi lettori di schermo e comandi vocali non potevano distinguerli. Il nome accessibile ora si costruisce dal testo **già reso** più il nome dell'entità (provider o modello): essendo il visibile un prefisso dell'accessibile per costruzione, la regola WCAG 2.5.3 vale in tutte le lingue senza nuove chiavi di traduzione. Verifica: `providers-panel.test.tsx` e `provider-models.test.tsx` (36/36) cercano ora i controlli per nome completo, quindi una regressione fa fallire la query.
- **`postgresql-client` è installato nello stage runtime di `docker/Dockerfile.server`, così il backup funziona dentro l'immagine (quick 261108-mho, 2026-11-08)**. Prima `pg_dump` esisteva solo su un host di sviluppo: il backup lanciato dal container falliva. Il pacchetto è nel runtime stage (non solo nel builder), quindi il binario è presente nell'immagine spedita. Verifica: build di `docker/Dockerfile.server` e `pg_dump --version` che risponde dentro il container avviato.
- **La rimozione del blocco `permissions:` da `pnpm-workspace.yaml` sblocca la build di ogni immagine (quick 261108-mho, 2026-11-08)**. pnpm 12 rifiutava quel blocco e faceva fallire l'installazione nella build Docker; il commento di guardia nel file documenta perché deve restare fuori. Verifica: `pnpm install --frozen-lockfile` e i job di build delle immagini verdi.
- **`BackupLog.fileSize` passa da INTEGER a BIGINT con la migration additiva `20261108080000_backup_log_file_size_bigint`, così i backup oltre 2 GiB non falliscono più (quick 261108-mho, 2026-11-08)**. La conversione è lossless e additiva, registrata nel record di audit delle migration. Queste tre correzioni infrastrutturali (runtime `postgresql-client`, blocco `permissions:` di pnpm, larghezza di `fileSize`) sono fuori dallo scope sorvegliato da `changelog:check` (`packages/*/src/**`): sono annotate qui perché sono visibili all'operatore, non perché il gate le richieda. Verifica: `pnpm audit:migrations` (additiva) e un backup di prova oltre la soglia dei 2 GiB.
- **Il logout revoca davvero il token lato server, e dichiara l'esito invece di fingere un successo (quick 261108-i61, 2026-11-08)**. La parte di *enforcement* (`isTokenRevoked` in `authMiddleware` e nei due call site diretti di `verifyToken`) era già armata, ma nessuno scriveva mai una revoca: `revokeToken` era rimasto un "reviewed-keep" della Phase 180 non route-wired, quindi in una topologia Docker con `REDIS_URL` un token già sloggato restava valido contro l'API fino alla sua `exp`. Ora `POST /api/auth/logout` ri-verifica lo stesso Bearer token del chiamante, scrive il **suo** `jti` con il TTL **residuo** (`exp - now`, non il default di 86400s) e risponde onestamente: `200 { revoked: true }` quando la scrittura è atterrata, `200 { revoked: false, reason }` con `redis-unavailable` / `redis-error` / `no-jti` altrimenti, e `401` solo per una richiesta non autenticata. Il `jti` arriva esclusivamente dal token verificato, mai dal body. Sul client `useLogout` chiama la rotta **prima** di cancellare lo stato locale, la corre contro un timeout di 3000 ms e azzera sempre token e query cache (successo, errore di rete, 401, 5xx o richiesta che non risponde mai), così il logout non può essere bloccato dalla rete. Limite dichiarato in docs: la revoca ha effetto **solo** dove Redis è configurato; senza Redis il token resta valido fino alla `exp` e la risposta lo dice. Verifica: `tokenRevocation.test.ts` + `auth.test.ts` (56/56, con le gambe redis-presente/assente/errore/no-jti e la TTL residua pinnata), `use-auth.test.tsx` (6/6, con ordine di chiamata, rifiuto e timeout), typecheck server e frontend verdi.
- **La valuta segue la lingua dell'interfaccia, non la locale della macchina (fix CI, 2026-11-07)**. `formatCurrencyAmount` usava `Intl.NumberFormat(undefined, …)`, cioè la locale di default del runtime: su un runner en-US una UI italiana rendeva `€12.50` invece di `12,50`, e i tre test di `quota-panel.test.tsx` fallivano solo in CI. L'helper accetta ora una `locale` opzionale e i due chiamanti UI (`quota-panel.tsx`, `chat-cost-badge.tsx`) passano `i18n.language`, così gli importi seguono la lingua letta dall'utente. Verifica: suite frontend completa verde anche con `LANG=en_US.UTF-8`, `tsc --noEmit` verde e `quota-panel`/`currency` 13/13.
- **Il frontend importa il parser del manifesto plugin dal subpath sorgente, non dal barrel CJS (fase 243)**. `packages/frontend/src/lib/plugin-manifest.ts` usava un value-import da `@simmetric-chat/shared`; il guard del barrel (fase 240 D-04a/D-08) lo segnala come violazione del grafo client. Il valore ora arriva da `@simmetric-chat/shared/schemas/plugin.schema`, mentre i tipi restano import-only dal barrel. Verifica: `pnpm --filter @simmetric-chat/shared test -- loadEnv` (21/21) e `pnpm --filter @simmetric-chat/frontend typecheck` verdi.

### Security
- **Il nuovo high di produzione su `effect` è chiuso da un override di stesso major e l'audit di produzione torna a zero high (fase 253, piano 253-02, 2026-11-23)**. `GHSA-7589-6fvf-x4pw` (ReDoS in `Schema.TemplateLiteral`, `effect <=3.22.0`, fixed `3.22.1`) entrava dai path di produzione `prisma → @prisma/config → effect` e `@prisma/client → prisma → @prisma/config → effect`, perché `@prisma/config@7.10.1` pinna `effect` esattamente a `3.20.0`. In `pnpm-workspace.yaml` la chiave `effect@3.20.0: 3.22.1` risolve quella copia alla versione corretta — stessa major e stessa forma di dipendenze (`fast-check ^3.23.1`, `@standard-schema/spec ^1.0.0`) — senza toccare `minimumReleaseAge`, le sue esclusioni, gli altri override o i `link:` dei plugin. Il lockfile riallinea una sola risoluzione (`lockfileVersion: '9.0'` invariato); i due artefatti legali restano a 973 pacchetti di produzione con il solo numero di versione aggiornato. Lo stesso commit dichiara in `packages/frontend` la devDependency `@testing-library/dom` `^10.4.2` — peer non opzionale di `@testing-library/react` 16.3.3 e `@testing-library/jest-dom` 8.0.0, che con `autoInstallPeers: false` va dichiarato dall'importer: senza, la ri-risoluzione del lockfile faceva fallire tutti i 301 file di test frontend. Resta una devDependency, quindi l'albero di produzione non cambia. Verifica: `pnpm audit --prod --json` (1 high → 0) · `pnpm why effect` (una sola 3.22.1 sotto `@prisma/config`) · `pnpm db:generate` · `pnpm --filter @simmetric-chat/server test:integration` (migrate deploy e seed con l'override: 213 test verdi; l'unico rosso è il test `wikiGraphStage` preesistente su `searchVectorMulti`, non correlato e documentato in `deferred-items.md`) · `node scripts/license-policy-check.cjs` e `node scripts/generate-notices.cjs` senza drift.
- **Le sonde MCP risolvono il DNS una sola volta e si connettono solo all'IP validato: un record che cambia fra validazione e connessione non può più dirottare la richiesta (quick 261117-smc, 2026-11-17)**. `createPinnedMcpProbeTarget` (`services/mcpProbe.ts`) sostituisce il vecchio `assertSafeMcpProbeTarget`, che validava l'URL e poi ne scartava l'esito: `testMCPServerConnection` riceveva il nome originale e i due trasporti lo risolvevano di nuovo, quindi un resolver poteva rispondere con un indirizzo pubblico durante il controllo e con uno privato al connect (TOCTOU di DNS rebinding). Ora la validazione passa una volta da `assertSafeProbeUrl` e il suo IP pinnato alimenta `createPinnedLookup` (`utils/ssrfGuard.ts`), un `lookup` per l'Agent `undici` che ignora l'hostname ricevuto e non consulta mai `node:dns`: la seconda risposta non esiste. La richiesta conserva l'URL originale, quindi Host, SNI e verifica del certificato restano sul nome reale e il controllo di origine dell'endpoint SSE continua a funzionare; cambia solo la risoluzione dei nomi. Il fetch pinnato forza `redirect: "error"` **dopo** lo spread dell'init del chiamante, così né il wrapper `same-origin` dell'SDK né un trasporto possono riabilitare il seguito: qualunque 3xx fallisce chiuso prima che un secondo host venga contattato. Ogni sonda crea il proprio Agent e lo distrugge in `finally` (successo, errore e il ramo dei 10 secondi, dove `destroy()` aborta la richiesta ancora in volo); un errore di chiusura viene solo loggato e non può sostituire una risposta già inviata. Entrambe le route (`POST /api/mcp-connections/:connectionId/test` e `POST /api/mcp-marketplace/:entryId/test`) passano lo stesso fetch come quarto argomento di `testMCPServerConnection`, il quale lo inoltra a `connectWithFallback` e a `buildTransport` — il percorso live (`connectMCPServer`) e la policy `allowLoopback`/`allowPrivate` restano invariati. Nello stesso giro, `urlFetcher` usa lo stesso helper: il suo `lookup` a tre argomenti produceva `Invalid IP address: undefined` su Node 24+, quindi l'ingestion da URL falliva chiusa; nessuna dipendenza, schema o migration cambia. Verifica: `mcpProbe.test.ts` (22 casi: risoluzione unica con risposta privata accodata e mai consultata, URL originale e `redirect: "error"`, redirect che rigetta, `destroy` chiamato, IPv6 non bracketato, ramo legacy), `mcpClient.test.ts` (40), `mcpRoutes.test.ts` + `marketplace.test.ts` (122, inclusi il quarto argomento pinnato e la chiusura), `urlFetcher.test.ts`, typecheck e lint del server, `pnpm check:docs` e `pnpm changelog:check` verdi.
- **Le due sonde MCP condividono lo stesso guard SSRF, e le letture del catalogo autorizzano il workspace prima di rivelarne lo stato di installazione (quick 261117-s7p, 2026-11-17)**. `assertSafeMcpProbeTarget` (`services/mcpProbe.ts`) valida l'URL prima di ogni connessione in uscita sia per `POST /api/mcp-marketplace/:entryId/test` sia per il preesistente `POST /api/mcp-connections/:connectionId/test`: protocolli non http(s), loopback, RFC1918, link-local, ULA IPv6 e host di cloud-metadata sono rifiutati con un 400 generico, senza chiamata in uscita e senza riecheggiare l'indirizzo risolto (che resta nel log del server). `lastHealthError` è leggibile da ogni utente autenticato tramite le due letture del catalogo, quindi la sonda vi persiste un motivo generico e lascia il dettaglio del trasporto nei soli log; ogni probe registra inoltre un evento di audit `mcp_catalog.probe`. Infine il `workspaceId` delle letture viene validato e autorizzato (vedi la voce in Fixed). Verifica: `mcpProbe.test.ts` (loopback/RFC1918/metadata/protocollo e redazione), i casi 400/403 in `marketplace.test.ts` e `mcpRoutes.test.ts`, suite server completa (410 suite, 6202 test) verde.
- **L'export PDF non può più iniettare markup tramite i titoli delle pagine, né uccidere il processo o lasciare un browser orfano (2026-11-17)**. Il titolo e lo slug di una pagina wiki venivano concatenati nell'HTML **dopo** DOMPurify — che vede solo il corpo — quindi una pagina intitolata `<img src=x onerror=…>` iniettava markup vivo nel documento che Chromium renderizza, cioè nell'unico punto in cui il servizio esegue un browser senza sandbox. Ora entrambi passano da un escape per testo e attributo. Il corpo della pagina viene inoltre sanificato con un profilo che vieta `<style>` e l'attributo `style` — markdown-it gira con `html: true` e la allowlist di default di DOMPurify li conserva, quindi una pagina poteva ridisegnare o nascondere l'intero documento esportato — e il documento generato porta una CSP `default-src 'none'` come difesa in profondità dietro l'intercettazione. Nello stesso punto: ogni `continue()`/`abort()` viene atteso con un `.catch`, perché un rifiuto tardivo (richiesta già risolta, pagina chiusa) sarebbe un unhandled rejection e, con la policy di default di Node, abbatterebbe il processo; e il ciclo di vita del browser vive in un `try/finally`, così un errore in `setContent` o in `pdf` non lascia un Chromium orfano a ogni export fallito. Il `baseUrl` dei provider guadagna intanto un vincolo di schema: solo `http`/`https`, perché `z.string().url()` da solo accetta anche `ftp:`, `file:` e `javascript:` mentre il servizio provider passa quell'URL a un client HTTP in uscita; l'host resta invece fidato per scelta (air-gap). Verifica: `archiveExportService.test.ts` (12 casi, inclusi titolo ostile, profilo del sanitizer, CSP e chiusura del browser sul fallimento), `providerSchema.test.ts` (5 casi), suite server e shared complete verdi, typecheck e lint senza errori.
- **L'ingestion da URL e l'export PDF degli archivi non possono più uscire dalla rete: il fetch passa dal guard SSRF a IP pinnato e Chromium non carica più alcuna sotto-risorsa esterna (quick 261117-h1p, 2026-11-17)**. `fetchUrlToMarkdown` conserva il vincolo HTTPS-only e valida l'URL una sola volta con `assertSafeProbeUrl({ allowLoopback: false })` prima del ciclo di retry: un rifiuto è definitivo e il client riceve un unico messaggio generico, perché il motivo grezzo — intervallo bloccato, host di metadata, IP risolto o errore DNS — finirebbe in `OcrJob.error` e verrebbe restituito dalle route dei job. La richiesta continua a puntare all'URL originale e connette all'IP validato tramite un `https.Agent` il cui `lookup` lo restituisce: Host, SNI e verifica del certificato restano sul nome reale, quindi il pinning non degrada il TLS né lascia a un record DNS con TTL 0 la possibilità di cambiare destinazione; timeout 30 s, cap 10 MB, `maxRedirects: 0` e 2 retry sono invariati, e `proxy: false` chiude la via di fuga di un proxy d'ambiente. L'export PDF abilita l'intercettazione delle richieste prima di `setContent` e lascia proseguire solo `data:` e `about:`, abortendo ogni altro schema: un `<img src>` di una pagina wiki non può più far scaricare al server un URL interno, le immagini esterne spariscono dal PDF mentre il testo continua a essere reso. Il `baseUrl` dei provider resta invece fidato perché admin-only (`provider:write`) e legittimamente puntato a un model server di LAN in un deployment air-gap; è ora documentato sul campo dello schema e in `docs/CONFIGURATION.md`. Verifica: le suite di ingestion, guida SSRF ed export sono verdi, typecheck e lint del server, `pnpm changelog:check` e `pnpm check:docs` verdi.

### Breaking changes — operator action required
- **Le due rotte MCP legacy in ingresso spariscono e `POST /api/mcp/mcp` resta l'unico trasporto: i client MCP devono puntare a quella rotta (fase 250, 2026-11-20)**. `GET /api/mcp/sse` e `POST /api/mcp/message` non esistono più — rispondono 404 sul router reale — e con loro spariscono il `sseSessions` tenuto in memoria del processo, l'affinità di sessione che quel trasporto richiedeva al load balancer e la dipendenza `@modelcontextprotocol/server-legacy` che le serviva (rimossa dal manifest e dal lockfile, con le sue versioni private `@modelcontextprotocol/core@2.4.0` e `content-type@1.0.5`). Il trasporto in ingresso è ora il solo `POST /api/mcp/mcp`, Streamable HTTP stateless: nessun handshake `initialize`, nessun `Mcp-Session-Id`, nessuno stato di sessione lato server, risposte JSON, e va indirizzato con `Accept: application/json, text/event-stream`. L'azione operativa è aggiornare la configurazione dei client MCP (IDE e agent) che puntavano alle rotte rimosse; l'autenticazione resta invariata (`MCP_API_KEY` Bearer, oppure fallback solo-loopback con warning di boot quando è assente), nome e semantica della chiave non cambiano. Verifica: `node scripts/generate-notices.cjs` eseguito due volte con checksum identico e `docs/LICENSE_AUDIT.md` rigenerato a 973 pacchetti, `pnpm changelog:check` e `pnpm check:docs` verdi.

## [v0.32.0] — 2026-11-07

### Added
- **Il seam `ctx.registerSkill` espone il registry delle skill builtin del core a un plugin v3, e il prefisso `webstudio-` è riservato (fase 18, D-277, 2026-11-06)**. `WebStudioPluginContext` guadagna `registerSkill(skill)` con i tipi strutturali `PluginSkillParams` / `PluginSkillResult` / `PluginSkillDefinition` (shared non importa i tipi del server); `buildWebStudioPluginContext` inoltra la definizione al registry module-level che `resolveSkillsForChat` legge, rifiutando **prima** di toccarlo ogni nome che non inizi con `webstudio-`. `getSkillsForWorkspace` accoda le skill riservate non già abilitate, così una guida `webstudio-*` è visibile a ogni workspace senza modificare `enabledSkills`, che resta il gate per i builtin community. `RESERVED_SLUG_PREFIXES = ["webstudio-"]` è la costante shared unica e `createSkillSchema` la applica alla creazione dei custom skill, così uno slug `webstudio-animation` non può shadoware il builtin; `RESERVED_SLUGS` resta a dodici valori. Verifica: build di shared, `tsc --noEmit` del server, `pluginSkillsSeam.test.ts` (5 casi), `webstudioLoader.test.ts` (parità del ctx con i due membri v3) e `skillSchemas.test.ts` verdi.

### Changed
- **Il frontend nativo `TanStack Start + Nitro` chiude il milestone v0.32: albero sostituito, contratto condiviso, confine plugin, runtime SSR di produzione e chiusura E2E/docs/Tauri (fasi 238-243)**. La 238 porta `packages/frontend` nel monorepo come `@simmetric-chat/frontend`; la 240 rende `@simmetric-chat/shared` l'unico import cross-package, con alias sorgente presidiato sul grafo client; la 241 consegna il confine plugin TB-11 (catch-all, registry del manifesto, superfici chunked); la 242 spedisce il runtime SSR Nitro `node-server` dietro nginx non-root con `/healthz`, manifest PWA generato, base `/` e tombstone `/sw.js`; la 243 riporta le spec Playwright sul nuovo DOM con gli origin condivisi, la chiave `simmetric-language` e il tracer come guardia del contratto, riscrive i docs sulla topologia realmente spedita, congela Tauri fail-loud e chiude la versione **0.32.0**. Verifica: gate del repo verdi (lint, typecheck, knip, i18n, changelog, `check:docs`, boundary/tier, migration-safety, license-policy, air-gap), suite unit/componenti e le spec E2E verdi in CI Community, e smoke di build/SSR che provano l'artefatto servito.
- **Il frontend `@simmetric-chat/frontend` non è più saltato dai gate del repo: i dieci gate della fase 239 valgono e passano su di esso (fase 239)**. ESLint carica una config flat locale senza Prettier (nessun `eslint-plugin-prettier`), `typecheck` è uno script del package (`tsc --noEmit`) e un task turbo, quindi `pnpm typecheck` orchestra davvero il frontend invece di saltarlo in silenzio; il gate i18n è plural-aware (chiavi base dopo lo strip dei suffissi, categorie `Intl.PluralRules`, uso letterale e dinamico) con self-test negativo `--self-test`; lo sweep SPDX `AGPL-3.0-or-later` copre i sorgenti `src/**` con l'unica esenzione `routeTree.gen.ts`, è idempotente e registra lo SHA in `.git-blame-ignore-revs`; il confine tier è classificato per-file con motivazione scritta e un manifest `pending-move.json` consumabile dalla fase 241 (mai un'allowlist a tappeto, zero entry stale); knip usa le entry reali del nuovo albero e dichiara le dipendenze ui-only una per nome; il tripwire anti-bloat conta il nuovo percorso dei test con una ricalibrazione datata, e il numero vive **solo** in `.github/workflows/ci.yml`, mai ripetuto nei doc; gli artefatti di licenza sono rigenerati dopo le nuove dipendenze e i font Geist/Geist Mono sono self-hosted con un gate air-gap in due punti (suite del package e step CI). Verifica: `pnpm lint`, `pnpm typecheck`, `pnpm knip`, `pnpm i18n:check`, `pnpm changelog:check` e `pnpm version:check` verdi, header idempotenti, gate tier e repo a zero violazioni, suite air-gap verde.
- **`packages/frontend` è ora il package di prima classe `@simmetric-chat/frontend` (fase 238)**: il repository git annidato, `bun.lock`/`bunfig.toml` e i residui Prettier sono archiviati/rimossi, il manifest porta identità, versione e licenza coerenti con la root, e il monorepo ha un solo lockfile. Nello stesso commit di sostituzione arrivano le tre superfici di lifecycle dell'autenticazione (`/setup`, `/register`, `/reset-password`), `window.__APP_VERSION__` esposto dal client, la configurazione Nitro-per-preview con proxy API/widget registrato prima di Nitro, il gate anti-duplicazione di `@tanstack/react-router` (`scripts/check-router-dedup.mjs`, eseguito in CI) e la policy `minimumReleaseAge: 1440` con esclusioni motivate. Verifica: typecheck, build e l'intera batteria vitest del frontend verdi, più i controlli self di licenza e versione.

### Fixed
- **Un documento fallito senza chunk non disabilita più la gamba vettoriale dell'intero workspace (audit funzionale server, 2026-11-05)**. Il guard query-time di `hybridSearch` confrontava il modello configurato con `embeddingModel` di **ogni** documento non cancellato, inclusi gli ingest falliti: una riga `status=failed` senza alcun `document_chunks` conserva il modello di default dell'upload e non ha mai prodotto vettori, ma bastava da sola a far scattare `[hybrid] embedding model mismatch … vector leg skipped` e a degradare la ricerca a solo FTS per tutto il workspace, in modo permanente. Il set dei modelli memorizzati ora si costruisce solo sui documenti con almeno un chunk (`chunks: { some: {} }`): il criterio è la presenza di chunk, non lo `status`, perché un ingest fallito che ha comunque scritto chunk può aver scritto anche vettori e deve continuare a contare. Verifica: regressione in `hybridSearch.test.ts` sul filtro della query (RED sul codice pre-fix, GREEN dopo), suite server completa 387/387 e typecheck verdi; sullo stack live il workspace interessato torna a restituire risultati `source: "both"` (vettori + FTS) e la pagina wiki dell'archivio live è stata reindicizzata (33 vettori, query 200 con risultato pertinente).
- **Il catalogo dei tier di costo non configurato non manda più in 500 le rotte quota (audit funzionale server, 2026-11-05)**. `QUOTA_COST_TIERS` ha come **default** la stringa vuota, che lo schema condiviso `quotaTierCatalogSchema` accetta come sentinel "nessun catalogo"; `getCostTierCatalog()` però eseguiva `JSON.parse("")` senza short-circuit, quindi `GET /api/quota/tiers` e il ramo tier di `PUT /api/quota/:userId` rispondevano 500 (`Unexpected end of JSON input`) su **ogni** install che non avesse mai configurato il catalogo. Il servizio ora ritorna `{}` **prima** del parse quando il valore è vuoto o whitespace-only, lasciando invariata la semantica fail-open D-08 del resto della funzione; il catalogo configurato continua a essere validato dallo schema come prima. Verifica: regressione in `quotaRoutes.test.ts` (catalogo unset → 200 `{tiers: []}`), RED sul codice pre-fix e GREEN dopo, più suite server completa e verifica live sullo stack docker (`GET /api/quota/tiers` → 200).
- **Un body JSON malformato risponde 400 `invalid_json`, non più 500 `internal_error` (audit funzionale server, 2026-11-05)**. Il catch-all degli errori in `mountCatchAlls` non aveva un ramo per gli errori client di body-parser: un body troncato (es. `POST /api/auth/login` con `{"username":`) cadeva nel ramo 500, loggava "Unhandled error" con stack e presentava un errore del chiamante come guasto del server. Ora `entity.parse.failed` mappa sul 400 canonico `{ error: { code: "invalid_json", message: "Invalid JSON body" } }` e `entity.too.large` sul 413 `payload_too_large`, senza esporre messaggi interni; nessun'altra classe di errore cambia comportamento. Verifica: nuova suite `malformedJsonBody.test.ts` (RED pre-fix, GREEN post-fix) e risposta 400 confermata anche sullo stack live.

## [v0.31.2] — 2026-10-31

### Added
- **Slot di navigazione plugin `admin.nav`: la pagina di proprietà del plugin può avere una voce di menu senza che il core torni a conoscere l'SSO (follow-up TB-11 passo 6, quick 261026-shg, 2026-10-26)**. `FRONTEND_SLOTS` guadagna il membro **additivo** `admin.nav`, accodato **dopo** `chat.message.below` così i sei membri preesistenti mantengono la loro posizione e né `API_VERSION` (**resta 2**) né alcuna lista `acceptedApiVersions` si muove; `FrontendSlotProps["admin.nav"]` è `Record<string, never>` perché la voce è **solo navigazione** — `PluginFrontendEntry` non monta mai il chunk di uno slot nav, quindi non c'è nulla da passargli. La regola `superRefine` del `routePath` diventa un'unica condizione per i **due** slot che portano una rotta (`app.route` e `admin.nav`): il percorso è **obbligatorio e root-relative**, e il messaggio nomina lo slot effettivo (`slot "admin.nav" requires a root-relative routePath`) — react-router lo consuma come path, mai come origin. Nessuna chiave i18n nuova (l'etichetta arriva dalle `labels` del plugin), nessun server change: `pluginLoaderCore` deriva i suoi slot noti da `FRONTEND_SLOTS`, quindi basta il rebuild di `shared`, e un core vecchio scarta solo la voce nav conservando la `app.route` indipendente. Verifica: shared build + `pluginFrontendSchema` con l'ordine dei sette slot, il record vuoto delle props, il rifiuto del `routePath` assente/relativo e la lettura leniente che conserva la voce `admin.nav` accanto alle altre.
- **La voce di menu del plugin arriva nel rail e nell'overlay senza una chiave i18n core (quick 261026-shg, 2026-10-26)**. `useFrontendModules` espone la partizione **`adminNav`** — solo le voci sullo slot letterale `admin.nav`, ordinate con lo stesso `bySlot` (`order` crescente, tie-break su `id`) — e senza manifest restituisce la **stessa** lista congelata vuota delle altre partizioni, quindi un build Community non disegna alcuna riga plugin e non tenta alcun import. `buildNavGroups` monta quelle voci nel gruppo **`system`**, **tra `eventLog` e `settings`**: id namespaced `plugin:<entry.id>` (mai collisione con un id core), etichetta risolta da **`resolvePluginLabel`**, icona da **`PLUGIN_ICONS`** (fallback `Puzzle` per un id sconosciuto), keywords `labels.en` → etichetta risolta, `path` = `routePath`; **nessun flag `locked`**, perché il server ha già filtrato la voce per `permission`/`feature` e il client non deve ri-autorizzare. I due simboli sono ora esportati da `PluginFrontendEntry` (unica fonte, nessuna mappa o catena duplicata). `NavEntry.labelKey` diventa **opzionale** e si aggiunge `label` risolta: entrambe le superfici rendono `entry.label ?? t(entry.labelKey ?? "")`, così una voce plugin **non passa mai da `t()`**, e nell'overlay `navValue` riceve l'etichetta già risolta (le azioni della palette continuano a risolvere la propria chiave). `App` passa `adminNav` a entrambe le superfici e `i18n` alla sidebar. **Zero chiavi i18n core** e **zero conoscenza SSO** nel core: nessuna stringa, nessuna route, nessun ramo dedicato — l'ottava locale vive nelle `labels` del plugin. Verifica: frontend `PluginFrontendModules` (parità vuota + partizione ordinata senza leakage) · `AppSidebarNav` (etichetta `SSO` resa e click su `/sso`) · `AppNavOverlay` (rail + pane, click su `/sso`) · suite frontend completa · typecheck · lint · knip · `i18n:check` · `changelog:check` · gate tier repo e albero assemblato.
- **Due slot plugin con props tipizzate: un'unità può ora vivere dentro il form del widget e sotto un messaggio di chat (passo 1 del trasloco TB-11 / pannelli SaaS, quick 261026-q86, 2026-10-26)**. `FRONTEND_SLOTS` guadagna i due membri **additivi** `widget.form.section` e `chat.message.below`, e `FrontendSlotProps` diventa il contratto per-slot: i quattro slot preesistenti restano su `Record<string, never>` (quindi le voci esistenti compilano e renderizzano byte-identiche, senza props), mentre i due nuovi nominano `FrontendWidgetFormSectionProps` (`{ widgetId, enabled? }` — identità del widget ed editabilità del form) e `FrontendChatMessageProps` (`{ cost: FrontendChatCost | null }`). Il payload chat porta **anche `billedCost`** accanto a `totalCost` e `currency`, perché senza di esso un pannello mostrerebbe il prezzo di lista invece dell'addebitato quando il markup SaaS ha congelato un importo diverso; un importo o una valuta `null` restano `null` (N/A, mai uno zero inventato), e `ChatMessage` normalizza `msg.metadata?.cost` — i cui campi sono opzionali — proprio in quella forma prima di passarla. `PluginFrontendEntry` diventa generico su `slot` e riceve `slotProps`: le props vivono **al render**, mai nel `componentCache` che è chiavato per `moduleUrl` e condiviso, quindi due voci sullo stesso chunk non possono ereditare l'una le props dell'altra; `useFrontendModules` espone `widgetFormSections` e `chatMessageSections` come gruppi tipizzati sulla slot letterale, e senza manifest entrambi sono la **stessa** lista congelata vuota, così il build Community non monta nulla e non tenta alcun import. I pannelli core `WidgetCostSection` e `ChatCostBadge` **restano montati in questa fase**: la loro rimozione è il passo 4. `API_VERSION` resta **2**, nessuna lista `acceptedApiVersions` si muove, nessuna chiave i18n nuova (l'etichetta la fornisce il plugin), nessuna dipendenza/schema/migrazione/permesso nuovo e nessun server change — il filtro del manifest lato server deriva i suoi slot noti dalla `FRONTEND_SLOTS` condivisa, quindi basta il rebuild di `shared`. Verifica: shared build + `pluginFrontendSchema` 20/20 · frontend `PluginFrontendModules` con la parità del percorso vuoto, il partizionamento dei due nuovi gruppi e i quattro casi sulle props (widget identity, cost slice, voce legacy senza props, props distinte su un solo componente cachato) · typecheck · lint · `changelog:check`.
- **Runtime ESM dei plugin servito dall'host (TB-05 parte host, quick 261026-pbe, 2026-10-26)**. Il frontend espone ora **quattro moduli ESM stabili e same-origin** che un build di plugin può puntare al posto di `react`, `react/jsx-runtime`, `react-dom` e `react-dom/client`: `/plugin-runtime/react.js` (l'intera superficie nominata di React più il binding default con il namespace e la costante `RUNTIME_VERSION` nella forma `react@MAJOR.MINOR.PATCH`), `/plugin-runtime/jsx-runtime.js` (`jsx`, `jsxs`, `Fragment`), `/plugin-runtime/react-dom.js` (`createPortal`, `flushSync`) e `/plugin-runtime/react-dom-client.js` (`createRoot`, `hydrateRoot`). La proprietà che conta è l'**unica copia di React**: i quattro sorgenti sono **entry point aggiuntivi della stessa build** che produce `index.html`, non una seconda build, quindi Rolldown issa React nell'unico chunk condiviso che l'applicazione già importa; il registry dei moduli del browser deduplica per URL same-origin identico, così un chunk di plugin caricato con `import()` nativo riceve l'istanza dell'host — un secondo bundle React produrrebbe `Invalid hook call` e un reconciler divergente. Un build library-mode separato, due copie, `window` globals e un import map sono rigettati con il fallimento concreto nella nota di design privata. In **dev** la stessa parità è un middleware di `configureServer` registrato prima del transform di Vite: `/plugin-runtime/<name>.js` viene riscritto in `/src/plugin-runtime/<name>.ts` (query string preservata) e ogni altro URL resta intatto, quindi plugin e app condividono lo stesso dep React ottimizzato; per `vite build` il middleware non esiste. Il **versioning** è esplicito e a costo zero: path stabili e non hashati perché un plugin li hardcoda, `RUNTIME_VERSION` come pin leggibile a macchina, il build del plugin dichiara la major di React compilata e un mismatch viene rigettato nel task plugin-side con la regola esistente di degrado ad assenza; le facade stanno **fuori da `/assets/`**, così la regola nginx `public, immutable` di un anno non le congela e rivalidano come `index.html`. La parità **Community** è costruttiva: l'app non importa il runtime da nessuna parte, quindi `index.html`, il grafo dell'entry, la preload list e la rail/route table restano identici — la build guadagna solo quattro file di output. Nessuna nuova dipendenza, nessun cambio a schema/migrazioni/permessi, `API_VERSION` resta **2**, `acceptedApiVersions` non si muove, nessun CDN e nessun origin esterno. Verifica: shared build · frontend typecheck · `vite build` con i quattro artefatti · import ESM sotto Node con la superficie attesa e `RUNTIME_VERSION` `react@19.2.8` · **un solo** sourcemap React core in `dist/assets` e `plugin-runtime/react.js` che punta a quel chunk · lint · knip · gate tier (932 file, nessuna entry aggiunta).
- **Seam di invalidazione dei cache di plugin (TB-03 parte 2a): una modifica del pricing non resta più invisibile fino a cinque minuti (2026-10-26)**. `PluginContext` guadagna il membro **opzionale e additivo** `registerBilledMarkupInvalidator(fn: () => void)`: un plugin registra una callback a zero argomenti che il core invoca **dopo un PUT admin andato a buon fine**, accanto all'invalidazione che il servizio compie già da sé. Il registry nuovo (`billedMarkupInvalidatorRegistry.ts`) è un **`Set` di identità di funzione**, non uno slot: più loader possono possedere un cache proprio, una registrazione last-wins ne perderebbe silenziosamente una, e il teardown di un loader cancella **esattamente** la funzione che ha registrato — la `delete` per identità È la guardia di ownership, quindi un loader spento non può rimuovere la registrazione di uno più recente e un doppio shutdown è un no-op. A insieme **vuoto** l'invalidatore ritorna **subito**: zero chiamate e zero righe di log, che è ciò che rende la parità Community una proprietà costruttiva — risposta, status (compreso il 402 dietro il gate di licenza) ed effetti collaterali del PUT restano byte-identici. Con almeno una callback registrata il cache core viene svuotato come sempre **e** il cache del plugin (oggi TTL 5 minuti) vede la nuova configurazione al primo stamp successivo; una callback che **lancia** viene contenuta una per una con **un solo warn** (solo il messaggio, mai valori di config, principal, path o stack) mentre le altre continuano, quindi il PUT resta 200 con la riga salvata. La chiamata sta rigorosamente **dopo** il salvataggio: 400 zod, 402 di licenza e 403 non-admin non invocano mai una callback registrata. `API_VERSION` resta **2**, nessun `acceptedApiVersions` si muove, nessuna dipendenza/schema/migrazione/permesso nuovo e **nessuna** entry di allowlist aggiunta al gate di tier (il file nuovo è pulito sia per path sia per token). Verifica: shared build · registry 9/9 + loader 5/5 + `saasPricingRoutes` 13/13 (le sette arm esistenti invariate, più parità Community, fan-out con rilettura del cache core, throw contenuto e 400/402/403) + `billedCostStamperLoader` 6/6 e `saasMarkup` 15/15 (nessuna regressione nello slot TB-02) · typecheck · lint (0 errori) · knip · `changelog:check` · gate tier (932 file, 98 allowlist) · gate repo (1744 file) · 15/15 self-test degli script.
- **Slot IoC del billing stamp (TB-02): il core smette di possedere il punto di chiamata del markup e lo delega a un plugin, senza perdere un centesimo nel frattempo (2026-10-26)**. `PluginContext` guadagna il membro **opzionale e additivo** `registerBilledCostStamper(fn)` con la sua interfaccia `BilledCostStamper`, la cui firma è deliberatamente **strutturale** (`cost: { toString(): string } | null` → `{ billedCost?: … }`, sincrona o asincrona) perché `shared` non può importare `@prisma/client` (regola zero-dipendenze): l'implementazione privata tipizza il proprio stamper sul proprio `Decimal` e il seam del core fa da ponte al confine. I **sei** punti di scrittura del ledger — i due finalizer dell'orchestrator (run normale e streaming) e i quattro settle di `costQuotaService` — non importano più il motore del markup: risolvono `resolveBilledCostStamper()` **per run/scrittura**, mai un riferimento catturato al load, così una registrazione o un teardown valgono dal run successivo. A slot **vuoto** il resolver restituisce **la funzione `stampBilledOnUsageData` stessa** (identità pinnata da un test), quindi la parità è per costruzione: in Community `billedCost` resta assente, nessuna lettura di `saasMarkupConfig` parte e nessuna riga di log viene emessa; su un'installazione **licenziata senza plugin** il fallback timbra esattamente gli stessi `Decimal` di prima (0,02125 a 50% + 0,01 su 0,0075 — il valore già pinnato in `saasMarkup.test.ts`). Con uno stamper **registrato** il suo valore è quello che finisce sia sulla riga del ledger sia su `cost.billedCost` del risultato (anche nel payload streaming), e il config core non viene nemmeno consultato; uno stamper che **lancia** (o risolve `nullish`) viene contenuto nel resolver con **un solo warn** — solo il messaggio d'errore, mai l'importo, il principal o uno stack — e degrada al fallback core, quindi il `finally` non presidiato dei finalizer non salta mai il blocco di settle. Il teardown del loader azzera lo slot **solo se lo possiede ancora** (`getBilledCostStamper() === registries.billedCostStamper`), così un loader spento non può cancellare la registrazione di uno più recente né lasciare una closure stantia; il campo `billedCostStamper` di `PluginRegistries` è **opzionale**, quindi i literal parziali dei test esistenti restano validi. `API_VERSION` resta **2**, `acceptedApiVersions` non si muove, nessuna dipendenza/schema/migrazione/permesso nuovo. Il gate di tier si **stringe**: le due entry di allowlist di `orchestrator.ts` e `costQuotaService.ts` spariscono (quei file non portano più alcun token `saas`) e ne entra **una sola**, con motivazione, per `billedCostStamperRegistry.ts` (la slot che possiede il fallback fino a TB-03). Verifica: shared build · registry 9/9 + loader 6/6 + `orchestrator.billedCost` 7/7 (le due arm licenziate-oggi invariate, più precedenza e fail-open a livello di run) + `costQuotaService` 32/32 + `pluginFrontendRegistry`/`bootOrder`/`saasLoader`/`enterpriseLoader` verdi (**194/194**) · typecheck · lint (0 errori) · knip · `changelog:check` · gate tier (931 file, 98 allowlist) · gate repo (1740 file) · 15/15 self-test degli script.
- **Seam di consegna UI plugin (TB-05): un plugin può dichiarare pannelli, rotte e toolbar senza codice nel tree AGPL (2026-10-26)**. `PluginContext` guadagna due membri **opzionali e additivi** — `registerFrontendModule(entry)` (registra un'unità UI nel registry del loader proprietario e restituisce un disposer; id duplicato nello stesso plugin sostituisce, tra plugin vince il primo con un warn; ordine `order` crescente con tie-break su `id`) e `mountPluginAssets(prefix, dir)` (solo `/api/plugin-assets/<namespace>`, directory esistente) — quindi `acceptedApiVersions` resta `[3]` e `API_VERSION` resta `2`: un plugin che non li usa compila e carica invariato. La risposta modules esistente guadagna un blocco `frontend` **opzionale** (`seamVersion: 1`, `assetsBase`, `modules`) filtrato **per richiesta lato server** per permesso e feature, assente quando nulla sopravvive o nessun plugin ha registrato UI: la risposta Community resta byte-identica (nessuna chiave, nessuna rotta, nessuna richiesta in più). Gli asset sono same-origin e autenticati da un cookie firmato HttpOnly con path `/api/plugin-assets` emesso insieme alla risposta manifest autenticata (il Bearer resta fallback; mai token in query string); la rotta rifiuta traversal `..`/percent-encoded e NUL con 404, serve solo dentro la directory registrata e usa solo header privati (`private, max-age=300`, `nosniff`). Il frontend consuma l'unico fetch esistente, inserisce le sezioni dopo `slotParent` (o in coda), importa ogni modulo lazy una volta con error boundary (import rifiutato → voce rimossa), risolve l'etichetta con chiave i18n → `labels[locale]` → `labels.en` → id, e non introduce nuove stringhe core. Verifica: shared build + pluginFrontendSchema 16/16 · server pluginFrontendRegistry 11/11 + pluginFrontendManifest/pluginAssetRoute 12/12 + pluginAuthBoundary/interactionMatrix + enterpriseModulesGuard/pluginPublicRoutesRegression verdi · frontend PluginFrontendModules 11/11 + EnterpriseModules verde · typecheck/knip/i18n/changelog e gate tier/repo verdi. La consegna è ora provata **end-to-end**: un plugin finto iniettato nel boot reale via preload `tsx -r` serve il manifest filtrato con le due voci, il cookie firmato e il chunk (200 con il solo cookie, 401 senza credenziale), un plugin che monta la rotta modules ma non registra UI mantiene il corpo originale esatto senza chiave `frontend` né rotta asset, e un boot senza plugin non espone né l'una né l'altra; in Chromium (preview Vite proxata sul server iniettato) la rail elenca l'etichetta dichiarata, il modulo importato viene eseguito sia sulla pagina di gruppo sia su quella di sezione e la rotta `app.route` renderizza lo stesso chunk same-origin, mentre il build senza plugin ha esattamente una voce di menu in meno, non nomina il plugin e reindirizza la sua rotta senza eseguire il modulo. Il difetto di render trovato in pianificazione — `subShow(id)` risolve sul payload server `settingsSubSections`, che non può contenere un id di plugin, quindi la sezione veniva scartata da menu, pagina di gruppo e pagina di sezione — è chiuso dal flag `pluginOwned` (impostato SOLO da `makePluginSection`, mai dai descrittori core) perché il manifest è già filtrato per chiamante lato server e il client non deve ri-autorizzare: il gate dei permessi resta il server. Tre test componente (rail, gruppo, sezione) falliscono senza il bypass e restano verdi con esso, e la suite SettingsPage esistente continua a pinnare che una sezione core negata resta invisibile.
- **Web Studio ha un gate di tier esplicito, non più solo la presenza del package (2026-10-26)**. Il fragment Web Studio resta su `main` per decisione documentata, ma finora l'unica cosa che ne impediva il caricamento in Community era il `MODULE_NOT_FOUND` del loader: il tier era implicito e non revisionabile. Ora `FEATURE_FLAGS` ha **16** voci con `web_studio_enabled` (Community `false`, Enterprise `true`; le licenze emesse senza il flag ereditano il default di tier attraverso l'overlay `tierFeatures`, come `saas_pricing_markup` e `max_users`). `loadWebStudioPlugin()` legge il flag con l'helper canonico `isFeatureEnabled` — cioè la licenza verificata in cache, mai `process.env` — **prima** di toccare il resolver: a flag spento logga un messaggio informativo di tier (distinto dal no-op «Community build — no …» del loader condiviso) e ritorna, senza resolve, load, register né `process.exit(1)`. A flag acceso la macchina condivisa è byte-identica: no-op Community su `MODULE_NOT_FOUND`, fail-loud su install rotto / `apiVersion` diversa da 3 / register che lancia, e la rotta di upgrade resta nel bundle del loader proprietario. La lettura non può lanciare al boot perché `initLicense()` precede il loader (pinnato da `bootOrder.test.ts`). Contestualmente `docs/REPO_BOUNDARIES.md` colma le due righe che mancavano (SaaS pricing markup e superficie Web Studio) e registra la decisione by-design, con il conteggio delle righe allineato alla tabella viva. Verifica: shared build + featureFlags 6/6 · webstudioLoader 10/10 + bootOrder 98/98 · tier-boundary gate verde.

### Changed
- **Il menu utente aperto dal nome/avatar in fondo alla sidebar è UNA sola colonna a ogni larghezza (quick 261030-i96, 2026-10-30)**. `UserMenuDialog` perde il ramo `isMobile` con il drawer Sheet e la fila a due pannelli del desktop: resta un unico `div` con `role="menu"` e nome accessibile `topbar.userMenu`, che scorre dall'alto in basso account (avatar/iniziali, nome, username, badge ruolo) → filetto → Lingua → Tema → Impostazioni → filetto → footer licenza/versione → Esci. Lingua e Tema diventano righe disclosure: il click apre la lista **direttamente sotto la propria riga**, resa come `div` fratello con `role="group"` e `aria-label` perché un `button` non può contenere contenuto di blocco; `aria-expanded` si ribalta sulla riga, `aria-controls` punta all'id stabile della lista e la freccia ruota di 90°. Lo stato è un solo `openSection` (`"language" | "theme" | null`), quindi aprire una sezione chiude l'altra e il menu non cresce senza limite. La finestra si restringe da 560 a 400 px — il secondo pannello non esiste più — e la colonna scorre internamente con `max-h-[min(80vh,640px)]`, così la lista delle otto lingue non spinge «Esci» fuori schermo. I comportamenti restano quelli di prima: `i18n.changeLanguage`, `setTheme`, `goSettings()` (chiude e naviga su `/settings`), `signOut()` (chiude e chiama `onLogout`), il reset della sezione all'apertura, `APP_VERSION` e il footer licenza/versione; `user-dropdown.openMenu`, `user-dropdown.closeMenu` e `common.back` non sono più referenziate ma restano nelle otto locale, perché il verificatore richiede solo che le chiavi usate esistano in `en`. **Nessuna chiave i18n aggiunta, rimossa o rinominata e nessuna dipendenza nuova**: solo CSS e classi già esistenti. Verifica: `UserMenuDialog` 8/8 (ordine a colonna singola, espansione inline con marcatore attivo, selezione lingua, espansione e applicazione tema, esclusività dell'accordion, navigazione impostazioni, sign out, footer licenza/versione) · typecheck · lint · `i18n:check` · `knip` · `changelog:check` · `check:docs`.
- **Sul mobile un click o un tap sull'area di destra chiude la sidebar espansa (quick 261030-fast, 2026-10-30)**. `App` monta un catcher (`<button>` con `absolute inset-0 z-30 bg-black/20`) sopra il contenuto principale **solo** quando `useIsMobile()` è vero e `sidebarOpen` è attivo: click o tap chiamano `setSidebarOpen(false)`. Lo scrim vive DENTRO il contenitore del contenuto — che ora è `relative` — quindi non copre mai la sidebar (a sinistra, `relative z-10`) e non intercetta i suoi pulsanti; il desktop è intatto perché `isMobile` è falso sopra i 768 px. L'`aria-label` riusa `nav.closeMenu`, già presente nelle otto locale e finora non referenziata: **nessuna chiave i18n nuova** e parità stretta invariata. Verifica: `AppSidebar` + `AppNavOverlay` 33/33 · typecheck · lint.
- **I selettori progetto/workspace del dialogo di navigazione stanno su una sola riga (follow-up quick 261030-hoc, 2026-10-30)**. Il contenitore dei due `SidebarDropdown` non è più una colonna (`flex flex-col`) ma `grid grid-cols-1 sm:grid-cols-2`: sopra i 640 px progetto e workspace sono affiancati, sotto tornano a impilarsi. Ogni `SidebarDropdown` disegna già il proprio `border-b border-input/60`, quindi la griglia stira le due celle alla stessa altezza e i due bordi formano un'unica hairline sopra la lista; il componente condiviso con la sidebar non è stato toccato. Nessuna chiave i18n, nessuna modifica al corpo mobile (`commandBody`) né alla larghezza del dialog. Verifica: `AppNavOverlay` 22/22 · typecheck · lint.
- **Il dialogo di navigazione è UNA sola area a tutta larghezza, con le voci che scorrono in colonne (quick 261030-hoc, 2026-10-30)**. `AppNavOverlay` — la superficie che si apre dal Menu del footer della sidebar e da Cmd/Ctrl+/ — perde il pannello di destra che duplicava il gruppo attivo: restano i due selettori progetto/workspace impilati a tutta larghezza, il filetto divisorio `mx-2 h-px bg-border` e **una sola** `CommandList` (`max-h-[min(45vh,440px)]!`, perché la primitiva porta `max-h-72`). Ogni gruppo conserva il proprio `heading`: cmdk lo rende come riga a tutta larghezza **prima** del proprio `div[cmdk-group-items]`, e lì dentro un semplice wrapper `grid grid-cols-2 gap-0.5 lg:grid-cols-3` fa scorrere le voci in **2 colonne** sotto i 1024 px e **3** da lì in su — anche per il gruppo delle azioni primarie. Le voci restano `CommandItem` (role option) con `min-w-0` e label `truncate`, quindi il filtro nativo type-to-filter continua a nascondere le singole voci e il grid è solo layout; `value`, `onSelect`, `onMouseEnter`/`onFocus` (preload del chunk) e l'evidenziazione del path attivo, le icone e i `LockBadge` sono invariati. Spariscono `paneGroup`/`defaultPane`/`activeGroup`, l'import di `ChevronRight` e l'intero pane (righe `<button>` comprese), mentre il body mobile del foglio inferiore (`commandBody`) è **byte-identico**: stessa lista a una colonna, stessi gruppi, stessi selettori force-mounted. La larghezza del `CommandDialog` resta 880 px (è il grid a giustificarla), `command.tsx` non è toccato, **nessuna chiave i18n** è aggiunta e le otto locale restano a parità. Verifica: suite frontend completa (`AppNavOverlay` riscritta: occorrenze singole per voce, un heading per gruppo, il wrapper di grid sull'items container, lock esattamente 3) · typecheck · lint · `i18n:check` · `knip` · `changelog:check` · `check:docs`.
- **Il pulsante Menu in fondo alla sidebar apre il dialogo di navigazione, non più un menu inline (quick 261030-h6s, 2026-10-30)**. Il controllo subito sopra il blocco utente — a ogni breakpoint — chiama ora `onOpenMenu`, che `App` collega a `setNavOverlayOpen(true)`: si apre **la stessa** superficie di Cmd/Ctrl+/ (`AppNavOverlay`), quindi la navigazione ha un'unica sorgente di contenuto e un unico dialogo. `AppSidebarProps` perde la terna `onMenuOpenChange`/`menuOpen`/`nav` e guadagna l'**azione a senso unico** `onOpenMenu`: il pulsante non ha più stato aperto/chiuso, rende sempre l'icona `Menu` (mai `X`), usa `nav.openMenu` per `aria-label` e `title` e `nav.menu` come etichetta visibile, e non emette più `aria-expanded`. Spariscono con essa la regione inline `{menuOpen && nav}`, l'effetto R-7 che forzava l'espansione della rail e la pulizia del menu nel toggle di collapse dell'header: premere Menu con la rail a 60 px apre l'overlay **senza** mutare `sidebarOpen`, che resta governato solo dal toggle dell'header. `components/sidebar/AppSidebarNav.tsx` e la sua suite **non esistono più** — erano importati solo da `App.tsx` e dal test stesso, e il gate dead-code del repo chiede la cancellazione, non una voce di allowlist; `navModel`, `SidebarDropdown` e `AppNavOverlay` restano intatti. `App.tsx` non tiene più `sidebarMenuOpen`, i tre callback del menu inline, il binding `i18n` ormai inutilizzato né l'import del componente, mentre `effectiveMenuSections`, `sidebarProjects`, `sidebarWorkspaces`, `workspaceSelectDisabled` e `pluginAdminNav` restano vivi perché li consuma l'overlay. Nessuna chiave i18n aggiunta né rimossa: `nav.closeMenu` resta nelle otto locale anche se non è più referenziata, perché `i18n-usage-check.cjs` verifica solo l'esistenza delle chiavi usate nel codice (rimuoverla da otto file sarebbe churn senza effetto per l'utente). Verifica: suite frontend completa con i quattro file di test aggiornati a `onOpenMenu` e le quattro arm del pulsante (click singolo, etichetta `nav.openMenu`/`nav.menu`, rail icon-only senza espansione, nessun force-expand al mount) · typecheck · lint · `i18n:check` · `knip` (prova che la coppia cancellata non lascia orfani) · `changelog:check` · `check:docs`.
- **Il core AGPL perde anche la pagina SSO: `/sso` non è più una route core, quindi il pannello del plugin non è più ombreggiato (TB-11 passo 6, quick 261026-s7b, 2026-10-26)**. `SsoSettingsPanel.tsx` e la sua suite **non esistono più**, insieme al `lazy()` di modulo, al blocco `<Route path="/sso">` con il suo doppio gate (`isAdmin` + `enterpriseInstalled && tier === "enterprise"`), alla voce `sso` di `buildNavGroups` e al ramo `/sso` della breadcrumb mobile. Il livello client scende ai soli due hook che servono alla pagina di login — `useSsoStatus` e `useLdapLogin` — mentre `useSsoConfig`, `useSaveSsoConfig`, `useScimBearerToken`, `useTestScim`, `useTestLdapConnection`, `useLdapMap`, `usePutLdapMap` e i loro tipi se ne vanno con il pannello; `queryKeys.sso` conserva il solo `status`. **Conseguenza in Community**: la pagina non esiste, `/sso` cade sul catch-all già presente (`<Route path="*" element={<Navigate to="/" />} />`) e **nessun `UpgradePrompt` sopravvive** per quel percorso. **Con il plugin installato** vince la sua unica entry `app.route` `/sso` (path concreto sopra il catch-all, nessuna route core a precederla), filtrata lato server da `admin:settings` e `sso_enabled` — **nessun file del repo sibling è stato toccato**. Il pannello dichiara oggi solo `app.route` e nessuna voce di rail, quindi per un admin enterprise la pagina è raggiungibile via URL: registrare una voce di rail di proprietà del plugin è un **follow-up nominato del repo sibling**, fuori da questo passaggio. Le otto locale perdono le cinque famiglie orfane (l'intero `sso.*` a 33 foglie, `breadcrumb.sso`, `sidebar.sso`, l'intero `settings.sso.ldap`, `upgrade.featureLabels.sso_enabled`) con parità stretta preservata, e `settings.sso.ldap` esce dalla lista `--namespaces=` di `i18n:check`; le braccia SSO/LDAP della pagina di login, le rotte server `/api/sso/*` del plugin e la route `/logs` con il suo `UpgradePrompt` restano intatte. Il gate di tier si **stringe**: l'entry stale del pannello cancellato sparisce e la motivazione di `App.tsx` nomina solo l'arm `audit_log_immutable` superstite. I tipi condivisi `SsoConfigResponse`/`SaveSsoConfigInput` restano nel contratto (li importa `services/ssoService.ts` del plugin) e vengono solo taggati `@enterpriseConsumed` per knip — **nessuna modifica di contratto**. `docs/REPO_BOUNDARIES.md` chiude la riga TB-11 come completa. Nessun permesso/schema/migrazione/dipendenza nuovo e **nessun** `git push`. Verifica: `db:generate` · shared build · `i18n:check` sulle 8 locale · suite frontend completa · typecheck · lint · knip · `changelog:check` · gate repo · gate tier + self-test (zero entry stale) · `pluginFrontendManifest` del server (i due filtri del manifest).
- **Il core AGPL perde il pannello di pricing SaaS: il tier si decide sul gate reale, non sulla vicinanza a SaaS (TB-11 passo 4, quick 261026-rgt, 2026-10-26)**. `SaasPricingPanel.tsx` e la sua suite **non esistono più**: era l'unica delle tre superfici di costo davvero licenziata (`useFeature("saas_pricing_markup")` + `UpgradePrompt`), quindi l'unico vero confine di tier, e ora la fornisce l'unità `saas-pricing-markup` del plugin — che dichiara già `labels` per tutte e otto le locale, così la voce del rail resta tradotta senza la chiave core. Il registry scende a **39 sezioni** e la voce sparisce da `SECTION_ORDER`; con lei se ne vanno le chiavi rimaste orfane in tutte e otto le locale (l'intero oggetto `saasPricing.*`, le sette `settings.quotaRollup.*` e `settings.subSections.saasPricing`) e `settings.quotaRollup` esce dalla lista `--namespaces=` di `i18n:check`. **Restano in core `WidgetCostPanel`/`WidgetCostSection` e `ChatCostBadge`**: non hanno alcun gate (admin per il primo, ogni messaggio assistant per il secondo) e mostrano costi reali del ledger, quindi rimuoverli sarebbe stato togliere funzionalità AGPL; restano anche i due mount additivi `widget.form.section` / `chat.message.below` del passo 1, che servono alle unità dormienti del plugin. La voce plugin che nomina ancora `saasPricing` come `slotParent` non si perde: `mergePluginSections` la accoda in fondo all'advanced quando il parent non esiste, e un test core pinna quel ripiego. `docs/REPO_BOUNDARIES.md` chiude la riga TB-04. Nessuna dipendenza/schema/migrazione/permesso nuovo, zero chiavi i18n aggiunte e **nessun** `git push`. Verifica: `settingsMenuParity` (39 sezioni) · `apiPathDoublePrefix` (due call site) · `PluginFrontendModules` (ripiego sul parent sparito) · `i18n:check` verde sulle 8 locale · gate tier (937 file, 93 allowlist, nessuna entry stale) · typecheck · lint · knip.
- **La superficie di pricing SaaS è del plugin, e il core ne tiene solo il fallback: una licenza senza plugin riceve un 501 esplicito invece di un 404 muto (TB-04 parte 2, 2026-10-26)**. Il router core `routes/saasPricing.ts`, il servizio `services/saasMarkupService.ts` e il seam `services/billedMarkupInvalidatorRegistry.ts` **non esistono più**: con la parte 1 già consegnata nel repo sibling, il mount del plugin sullo stesso prefisso `/api/system/saas-pricing` (stessi path, stessi payload) è ora quello che risponde, perché `createApp()` non registra più nulla lì. Il fallback vive **dentro `mountCatchAlls`**, che la sequenza di boot chiama **dopo ogni loader**: un plugin che monta al prefisso si registra prima e lo **ombreggia** — l'ordine di registrazione È l'intero meccanismo, e un test lo prova registrando una rotta sentinella prima di `mountCatchAlls` e verificando che vinca (200 col proprio body). Senza plugin il prefisso risponde comunque: in **Community** il 402 è **byte-identico** a prima, perché il fallback riusa lo stesso middleware `requireFeature` e la stessa catena storica `auth → tenant → requireFeature("saas_pricing_markup") → requireAdmin` (il test asserisce l'intero corpo a tre chiavi con `toEqual`, quindi qualunque deriva di testo, feature o tier fallisce); con la feature **licenziata ma senza plugin** ogni metodo e ogni sotto-path ricevono **HTTP 501** `{ error: "SaaS pricing is provided by the plugin", feature: "saas_pricing_markup", code: "plugin_required" }`, e solo dopo che auth, tenant, licenza e admin hanno tutti passato. La conseguenza **voluta** è dichiarata: un deployment licenziato senza plugin **perde la superficie admin del pricing**; Community e licenziato-con-plugin sono invariati, e il pannello frontend `SaasPricingPanel` continua a chiamare gli stessi path mostrando la sua copia generica di caricamento fallito quando la licenza è attiva e il plugin manca (nessuna modifica frontend qui). Il contratto si **ritira in modo coerente**: il membro `PluginContext.registerBilledMarkupInvalidator` esce dallo schema condiviso e con lui il forward del loader, il campo su `PluginRegistries`, i quattro bundle di default e il drain di teardown; il membro era **opzionale** e il plugin SaaS presidia la chiamata di registrazione, quindi **nessuna build di plugin si rompe** — la pulizia di una riga nel sibling resta un **follow-up nominato fuori da questo repo** (altrimenti il plugin continua a loggare la sua riga "seam unavailable" a ogni boot). Il gate di tier si **stringe** di due entry, quelle dei due file cancellati: 95 allowlist su 932 file, nessun'altra entry né pattern toccata, e il self-test resta verde (stale-entry compreso). `API_VERSION` resta **2**, nessun `acceptedApiVersions` si muove, nessuna dipendenza/schema/migrazione/permesso nuovo e **nessun** `git push`. Verifica: shared build · `saasPricingSurfaceStub` 4/4 (parità 402 su GET/PUT/summary, 501 sui tre più un sotto-path ignoto, ombreggiatura plugin) · suite del contratto plugin **201/201 su 9 suite unit** (`e2eHelpersGate`, `enterpriseLoader`, `saasLoader`, `webstudioLoader`, `managedLoader`, `bootOrder`, `billedCostStamperRegistry`, `billedCostStamperLoader`, `pluginRoutes`) · typecheck · lint (0 errori) · knip · `changelog:check` · gate tier + self-test · gate repo (1738 file).
- **Il timbro del costo addebitato è ora del plugin, e il core smette di possederne la formula (TB-03 parte 3): una licenza senza plugin non timbra più `billedCost` — è la modifica di comportamento deliberata della catena (2026-10-26)**. `stampBilledOnUsageData` esce da `saasMarkupService.ts` e lo slot `billing-stamp` non ha più un fallback core: a slot vuoto `resolveBilledCostStamper()` restituisce un unico **no-op a livello di modulo** che risolve `{}`, quindi i sei siti di scrittura del ledger e il risultato del run portano **nessun** `billedCost` (la riga ha esattamente la forma Community: nessuna lettura di `saasMarkupConfig`, nessuna riga di log). La conseguenza voluta è che un deployment **licenziato senza plugin** smette di timbrare, perché la formula ora arriva dal plugin; **Community è invariata** (il flag è spento e non ha mai timbrato) e **licenziato-con-plugin è invariata** (il valore registrato vince sia sulla riga sia su `cost.billedCost`, anche nel payload streaming, e il config core non viene nemmeno consultato). Uno stamper che **lancia** o risolve `undefined`/`null` resta contenuto con **un solo warn** — solo il messaggio d'errore, mai l'importo o uno stack — e ora degrada a **nessun timbro** invece che a una formula core, mentre il `finally` non presidiato del finalizer scrive comunque la riga. Restano in core, perché la rotta admin li usa ancora, la CRUD di configurazione (`getSaasMarkupConfig`, `updateSaasMarkupConfig`, `invalidateMarkupCache`), la formula pura `applyBilledMarkup` e l'aggregato `summarizeSaasPricing` (spostamento in TB-04). Il gate di tier si **stringe** ancora: l'entry di allowlist di `billedCostStamperRegistry.ts` sparisce (il file non importa più il servizio di markup e non porta alcun token di tier) mentre `saasMarkupService.ts` resta allowlistato per path con una motivazione riscritta — config + matematica pura + summary, non un motore di timbro. `API_VERSION` resta **2**, nessun `acceptedApiVersions` si muove, nessuna dipendenza/schema/migrazione/permesso nuovo. Verifica: shared build · 7 suite mirate **85/85** (`saasMarkup` 12, `billedCostStamperRegistry` 9, `billedCostStamperLoader` 6, `orchestrator.billedCost` 7, `costQuotaService` 32, `saasPricingRoutes` 13, `costRoutes` 6) · server typecheck · lint (0 errori) · knip · `changelog:check` · gate tier (933 file, 97 allowlist) · gate repo (1744 file) · 15/15 self-test degli script.

### Security
- **La superficie di produzione passa da 2 critical e 28 high a zero critical e zero high (quick 261031-rvn, 2026-10-31)**. Le otto famiglie di bump già scritte a mano nei manifest — `zod` ^4.6.7, `multer` ^2.5.0, `dompurify` ^3.4.17, `markdown-it` ^14.3.3, `vite` ^8.3.5, `sharp` ^0.35.5, `undici` ^7.30.1, `ollama` ^0.6.4 (con il server riallineato al collector) — non erano mai state installate: `pnpm-lock.yaml` non era stato rigenerato, quindi l'albero in uso conteneva ancora le versioni vulnerabili e il manifest raccontava una storia che il lockfile non confermava. Il primo passo è stato `pnpm install` con verifica `--frozen-lockfile`, poi la remediation transitiva che le bump dirette non raggiungevano: `express` ^5.3.0 (chiude il critical `proxy-addr` 1241210) con `body-parser` forzato a 2.4.0 (1243074), Prisma 7.10.1 (`deepmerge-ts` 8.x, 1145093; `mysql2` 3.22+, 1153173), `puppeteer` 25.16.0 (`chromium-bidi` su zod 4, 1243066), `@huggingface/transformers` 4.3.2 (`onnxruntime-node` 1.30 → `adm-zip` 0.6.1, 1123686/1239030/1240032/1240034/1240066), `@modelcontextprotocol/node` 2.1.2 (`hono` 4.13.11, 1240640/1242595; `@hono/node-server` 2.1.3, 1243661), `pdfjs-dist` 6.3.289 (1138116), `follow-redirects` 1.16.2 (1242604/1242605/1244003), `fast-uri` 3.1.9 (1239943/1239946), `source-map-js` 1.2.2 (1241209), `brace-expansion` 5.0.12 e 2.1.7 (1240107/1240111), `ip-address` 10.7.4 (1240097/1240098/1242883) e `qs` 6.16.1 (1243687); ogni `override` in `pnpm-workspace.yaml` è ancorato alla **versione esatta richiesta dal parent** e porta il commento dell'advisory, perché una chiave che non combacia non matcha nulla e lascia in silenzio la copia vulnerabile. `sharp` è passato da override scoped a **globale** `0.35.5`: tre advisory distinte (1124066, 1193725, 1241331) impongono quel pavimento a ogni copia, comprese quelle annidate in `@lancedb/lancedb`. Chiude la tornata anche la sweep routine sotto policy (stesso major: patch ovunque, minor solo su dipendenze di produzione e `@types/*`, nessun major, nessun `--latest` senza nome), che ha portato fra le altre `react`/`react-dom` 19.3.1, `radix-ui` 1.8.1, `axios` 1.21.0, `i18next` 26.5.12, `@aws-sdk` 3.1161.0 e `mammoth` 1.13.0. Restano due moderate sole, `glob` e `minimatch` sotto `swagger-jsdoc`/`archiver`, dove la correzione richiede rispettivamente i major 14 e 11. **`pdf-parse` resta deliberatamente su ^1.1.1** (1.1.4 installato, nessuna advisory): la 2.x è una riscrittura breaking class-based (`new PDFParse(...).getText()` al posto della `pdf(buffer)` richiamabile che il collector dichiara e usa), quindi il bump costringerebbe a riscrivere `parser.ts`, la dichiarazione ambient e tre mock senza alcun beneficio di sicurezza. Verifica: `pnpm audit --prod` (2 critical / 28 high → 0 / 0) · `pnpm install --frozen-lockfile` · server 385 suite / 5481 test · collector 20 suite / 213 test · widget 28 suite / 444 test · `pnpm check` · `pnpm build` · `build:widget` · `pnpm test` · `license-policy-check.cjs` · notices rigenerate dopo l'ultimo commit che tocca il lockfile.
- **Le tre rotte di lettura del collector non sono più anonime: `X-Collector-Secret` vale su tutto il router tranne `/health` (quick 261027-kfn, 2026-10-27)**. `POST /api/ingest/query`, `GET /api/ingest/chunks/:documentId` e `POST /api/ingest/rerank` accettavano richieste senza credenziale mentre ogni rotta mutante la esigeva: chiunque fosse sulla stessa rete Docker poteva leggere i vettori di qualunque `workspaceId` nominasse, pur ricevendo un 401 al primo tentativo di scrittura. Il segreto ora presidia tutte e tre (confronto costante `secretEquals` invariato, nessun `===`), e il 401 arriva **prima** di qualsiasi embedding, caricamento del modello o chiamata al vector store. `GET /api/health` resta deliberatamente aperto: una liveness probe con credenziale romperebbe le probe dell'orchestratore e qualsiasi `healthcheck` Compose, e la risposta non espone altro che lo stato. Tutti i sette call site del server inviano l'header (quattro aggiunti — `services/hybridSearchService.ts`, `services/rerankService.ts`, `agent/mcpServer.ts`, `routes/system.ts` — e tre che già lo facevano) insieme ai due script di manutenzione `inspect-rag.ts` e `inspect-embeddings.ts`; i percorsi best-effort restano fail-open, quindi un segreto ruotato da un solo lato degrada il rerank all'ordine RRF e il richiamo della memoria al system message intatto, senza throw, ed entrambe le arm sono pinnate dai test. Nessuna dipendenza, variabile d'ambiente o schema nuovo. Verifica: `pnpm --filter collector test` (36 test sulle due suite toccate) · `pnpm --filter collector typecheck` · `pnpm --filter server test` su `rerankCandidates` e `memoryRetrieval` · `pnpm --filter server typecheck` · `pnpm check:docs` · `pnpm changelog:check`.
- **Tre advisory moderate di `nodemailer` chiuse: l'`addressparser` consegnava a destinatari che l'header non nomina (2026-10-25)**. `nodemailer@10.0.10` era dentro tutte e tre le range `>= 3.0.0, < 10.1.4` (severità **medium**, tutte sul parser degli indirizzi): una **comment annidato** che finisce presto e rilascia il resto del commento come destinatario (`GHSA-8c8m-p3m8-cjg8`); un **`;` dentro una quoted string o un commento** che chiude in anticipo il gruppo di indirizzi e trasforma il testo di visualizzazione in un destinatario (`GHSA-m943-m63m-w62w`); un **`>` dentro la local part quotata** che chiude in anticipo l'angle-addr e consegna a un dominio che l'header non nomina (`GHSA-85x2-q946-cp5h`). Sono rilevanti perché il server compone gli header dei messaggi che invia, quindi il parsing di un indirizzo ostile è raggiungibile dalla superficie di invio mail. `pnpm audit --prod` riportava tutti e tre prima del bump e **nessuno** dopo (`nodemailer@10.1.4`, licenza MIT-0 invariata, già in allowlist). Il bump è del solo manifest sul ramo Dependabot, quindi `pnpm-lock.yaml` è stato rigenerato con pnpm (`--lockfile-only`, diff limitato alle entry importer/packages/snapshots di nodemailer) insieme a `THIRD_PARTY_NOTICES.md` e `docs/LICENSE_AUDIT.md`, così manifest, lockfile e disclosure restano in sincrono nello stesso commit. Verifica: `pnpm install --frozen-lockfile` · audit nodemailer 3 → 0 · license policy PASS · mailService 8/8 · server typecheck.

### Fixed
- **La voce «Web Studio» del menu apre l'IDE invece di rimbalzare sulla home (2026-10-31)**. `AppNavOverlay` ignorava il flag `external` già dichiarato su `NavEntry` (`components/sidebar/navModel.tsx`): ogni voce passava da React Router con `navigate(path)`, quindi `/webstudio` — che non è una route SPA ma il mount Express che serve lo shell dell'IDE con il proprio bundle e il proprio stream SSE — veniva spinto lato client, non trovava alcuna route e cadeva sul catch-all `<Route path="*" element={<Navigate to="/" />} />`, atterrando sulla home. Ora `navigateTo(path, external)` fa una navigazione di documento (`utils/navigation.ts`, cioè `window.location.href`) per le voci esterne e mantiene il push del router per le route SPA, così il session token same-origin resta disponibile all'IDE che lo legge da `localStorage["token"]`. Il ramo dev/e2e chiude lo stesso buco alla fonte: `vite.config.ts` proxa `/webstudio` verso il backend in **entrambi** i blocchi `server.proxy` e `preview.proxy`, come già fa il `location /webstudio` di nginx in produzione — senza, `pnpm dev` e `vite preview` rispondevano con l'index della SPA e riproducevano identico il rimbalzo. Nessuna chiave i18n aggiunta o rimossa e nessuna dipendenza nuova. Verifica: `AppNavOverlay` 26/26 (il click su Web Studio chiama la navigazione a pagina intera e **mai** push; le voci SPA restano sul router, incluso il caso negativo) · `vite build` · typecheck · lint · prova reale in Chromium (login → Menu → Web Studio): URL finale `/webstudio/`, titolo `Web Studio` e shell dell'IDE, mentre il bundle pre-fix del container atterra su `/`; `curl` diretto su nginx e attraverso il preview proxy restituisce la shell IDE.
- **Una tabella vettoriale costruita con un'altra dimensione di embedding ora fallisce con un messaggio azionabile invece di restituire risultati vuoti o di corrompere l'indice in silenzio (2026-10-30)**. La tabella condivisa `wiki_pages` era stata creata quando il deployment incorporava a 768 dimensioni e non è mai stata ricostruita dopo il passaggio a `Xenova/all-MiniLM-L6-v2` (384): ogni ricerca moriva con il messaggio grezzo di LanceDB «No vector column found to match with the query vector dimension: 384», e — verificato con una sonda su `@lancedb/lancedb@0.31.0` — una scrittura a dimensione diversa **non** viene rifiutata: il vettore viene riempito di zeri fino alla larghezza della colonna e `add()` risolve, quindi l'indice si sarebbe corrotto in silenzio mentre ogni scrittura riportava successo. `LanceDBProvider` legge ora la larghezza della colonna `vector` dallo schema (`FixedSizeList.listSize`): su `search` traduce l'errore di dimensione in «vector index was built with a different embedding dimension; reindex required after embedding-model change (expected 768, observed 384)»; su `addDocuments` confronta la dimensione dei record con quella della tabella **prima** di scrivere e fallisce con lo stesso messaggio, invece di lasciare che LanceDB li azzeri; se lo schema non è leggibile mantiene l'errore originale, senza inventare una dimensione attesa.
- **Il warning «Table "wiki_pages" not found» non si ripete più a ogni ricerca: una tabella che non esiste ancora è una condizione ordinaria, non un guasto (2026-10-30)**. Il messaggio veniva emesso a ogni `search`/`delete`/`getByDocumentId` contro una tabella mai scritta — è `ensureTable` a crearla al primo `addDocuments` — e la raffica di righe identiche seppelliva i guasti veri nei log del collector. `LanceDBProvider` ricorda ora per tabella di aver già segnalato l'assenza: la **prima** riga resta un `warn` con l'avviso che la tabella nasce alla prima scrittura, le successive scendono a `debug`, e il flag si riarma appena la tabella viene osservata esistente (`createTable` o `openTable` riuscita), così una tabella cancellata in seguito torna a farsi sentire. Un errore di apertura **non** dovuto all'assenza (permessi, dataset corrotto) continua a emettere il `warn` a ogni chiamata.
- **Il ciclo orario della wiki non si fida più solo della contabilità del DB: se una pagina risulta indicizzata ma i suoi vettori non ci sono più, ora è drift e viene reindicizzata (2026-10-30)**. `runWikiConsistencyCheck` confrontava solo `vectorContentHash` e `vectorProvider`: una pagina poteva restare «indicizzata» per sempre con zero chunk nel vector store (volume ricreato, tabella svuotata o ricostruita a un'altra dimensione) e il guaritore riportava 0 drift senza mai ricreare nulla — lo stesso meccanismo della sessione del 2026-08-10. Per le pagine che la contabilità considera pulite e con corpo non vuoto, il check interroga ora l'endpoint **già esistente** `GET /api/ingest/chunks/:documentId` (quello che usa già il reindex da vector DB) con il pseudo-workspace `archive:<id>`: zero chunk significa drift (il risultato espone `vectorsPresent: false` e il ciclo aggrega un warn per archivio). Collector irraggiungibile ⇒ stato **sconosciuto**: si ricade sul verdetto di sola contabilità (nessuna tempesta di reindicizzazioni), con un unico warn aggregato per ciclo. Nessun nuovo canale cross-service: il server continua a non leggere LanceDB.
- **Sul mobile le righe delle impostazioni non spingono più i controlli fuori dallo schermo (quick 261030-io8, 2026-10-30)**. Sotto i 768 px una riga che accoppia un'etichetta e un controllo (Button, Checkbox, Switch, Select, Input) andava a capo solo quando il contenuto lo imponeva: con `justify-between` il gruppo di controlli restava sulla stessa riga dell'etichetta e, se non ci stava, usciva dal viewport. Ora la regola è **una sola**, scoped e senza `!important`: `flex-wrap: wrap` più `row-gap: 0.5rem` (lo stesso passo di `gap-2`) sulle righe `.flex.justify-between` dentro `[data-settings-root]` — l'attributo aggiunto all'unico `div` che avvolge header, rail/dettaglio desktop, pagina di gruppo, ogni pagina di sezione e il blocco di dettaglio mobile — e sui loro figli diretti `.flex`/`.inline-flex`, così anche un cluster di più pulsanti va a capo al proprio interno invece di traboccare come un blocco unico. Un secondo braccio `body:has([data-settings-root]) [data-slot="dialog-content"]` copre i dialog Radix, che vengono portallati fuori dal sottoalbero della pagina: si attiva **solo** mentre la pagina impostazioni è montata. Il breakpoint è `max-width: 767px` per coincidere con `useIsMobile` (`innerWidth < 768`), così la fascia 640–767 px che usa ancora il layout mobile è coperta. Le righe che ci stanno sono **visivamente invariate** (entrambe le dichiarazioni sono inerte finché non c'è overflow) e il desktop è intatto: la regola vive dentro la media query e non può corrispondere fuori da quello scope. **Nessuna chiave i18n, nessuna locale e nessuna dipendenza toccata.** Verifica: `SettingsPage` 23/23 (il root mobile porta `data-settings-root`; il blocco 767 px del vero `src/index.css` lega la riga a `flex-wrap: wrap` con il braccio diretto e quello dei dialog, letti da disco perché jest mappa i CSS) · `pnpm --filter @simmetric-chat/frontend typecheck` · `lint` · `knip` · `i18n:check` · `changelog:check` · `check:docs`. Prova manuale rimandata allo stack vivo: a ~375 px e ~700 px i controlli scendono sotto l'etichetta, a ≥768 px nulla si muove.
- **`generate-apikey` torna a creare chiavi: scriveva ancora bcrypt in una colonna rimossa e costruiva un client Prisma che la 7.10.0 rifiuta (quick 261027-k1a, 2026-10-27)**. Lo script era rimasto indietro di un'intera generazione di schema, con due blocchi indipendenti: calcolava `bcrypt.hash(rawKey, 12)` e lo scriveva in `hashedKey` — una colonna che il modello `ApiKey` non ha più (servono `prefix` e `key_hash`, entrambi `@unique`) — e istanziava `new PrismaClient()` senza opzioni, che su Prisma 7 fallisce già in costruzione («A driver adapter is required»), quindi `pnpm --filter server generate-apikey` non poteva creare una chiave per nessuno dei due motivi. Ora il digest arriva da un helper CommonJS zero-dipendenze (`scripts/lib/apiKeyDigest.js`) che usa esattamente `Buffer.from(secret, "base64")` e SHA-256 hex come `hmacSha256()` di `apiKeyService`, e un test importa **entrambe** le implementazioni e confronta i digest: la deriva che è sopravvissuta a un'intera generazione di schema non può ripetersi in silenzio. La riga scritta contiene `prefix` (primi 8 caratteri del testo in chiaro, non il prefisso derivato dal digest che usa il seeder) e `key_hash` a 64 hex, mai `hashedKey`; un `API_KEY_HMAC_SECRET` assente o che non decodifica a 32 byte fa fallire il percorso di creazione con l'istruzione `openssl rand -base64 32` **prima** di qualsiasi query, senza righe segnaposto. Il client usa `@prisma/adapter-pg` con la connection string (pool posseduto, chiuso da `$disconnect()`, come il singleton dell'app), quindi il comando termina invece di restare appeso; `--list`/`--revoke` restano invariati e non selezionano alcun digest. Lo stesso factory ripara `scripts/fix-ollama-baseurl.js`. La documentazione smette di chiamare il CLI legacy e tiene distinta la chiave runtime del widget (`WIDGET_API_KEY` + `seedWidgetApiKey()`) dalle chiavi generiche user-scoped (`docs/CONFIGURATION.md`, `packages/server/README.md`, `packages/widget/README.md`, `packages/widget/AGENTS.md`, `scripts/istruzioni-widget-apikey.txt`). Verifica: `generateWidgetApiKey` 15/15 (parità digest, contratto del segreto, forma della riga creata, fail-fast, list/revoke) · server typecheck · `check:docs` · `changelog:check`.
- **Il chatId del widget sopravvive a un reload: la mappa delle chiavi dello storage handshake ne elencava cinque su sei, e `chat` spariva in entrambe le direzioni (quick 261027-jsr, 2026-10-27)**. L'iframe scriveva già `{ token, chatId }` sotto la chiave logica `chat` (caso SSE `chat` in `useWidgetChat.ts`) e già validava la coppia al restore, ma `storageKey()` in `src/routes/loader.ts` mappava solo `session`, `messages`, `consent`, `leadSubmitted` e `contactBannerDismissed`: una chiave non elencata ritorna `null` ed è saltata **da entrambi** i call site, quindi la scrittura non raggiungeva mai la pagina parent e la lettura al reload non la vedeva — ogni ricarica abbandonava in silenzio la riga di conversazione assegnata dal server. Ora `chatKey()` costruisce `sc-widget-<widgetId>-chat` e la entry `chat` entra nella mappa. La coppia è trattata come un'unica credenziale: al restore il chatId è adottato **solo** se il token registrato coincide con quello della sessione ripristinata, altrimenti viene scartato **e cancellato** dal parent (D-03), perché su un browser condiviso/kiosk non deve riprendere la conversazione di un altro visitatore — il chat UUID resta comunque meno sensibile del JWT di sessione e del transcript che il 261020-jaf ha reso durevoli per scelta. `createVisitorSession` è l'unico percorso di creazione (fallback al mount **e** rotazione su 401) e ora cancella il record `chat` persistito: una sessione nuova o ruotata non può ereditare un chatId stantio, mentre il `chatId` della conversazione in corso resta in stato e la retry lo ri-arma col token fresco. Il ramo `simmetric:storage-set` interpreta un valore `null` come forma di **delete** e cancella la chiave da **entrambi** gli store (`localStorage` e il fallback `sessionStorage`) — una copia di fallback farebbe risorgere il chatId al reload successivo (D-04). Il commento della mappa ora dichiara la garanzia reale: una chiave logica assente è scartata in silenzio da lettura e scrittura, quindi ogni chiave dell'iframe va elencata lì (D-05). Il nuovo `storageKeyRoundTrip.test.ts` scopre l'inventario **dalle sorgenti dell'iframe** (`postStorageToLoader`, `requestStorageFromLoader`, `readStoredValue`/`writeStoredValue`), pretende l'uguaglianza con le sei chiavi attese (nessuna estrazione vacua) e fa il round-trip di ognuna attraverso la `storageKey()` realmente servita, oltre a pinnare i tre seam dell'hook: delete sulla creazione, purge della coppia non corrispondente, e `rotateAndRetry` che non azzera il chatId in volo (D-06). Documentazione allineata in `packages/widget/README.md`, `packages/widget/AGENTS.md` e `docs/WIDGET.md`. Verifica: `pnpm --filter widget test` su `storageKeyRoundTrip` + `loader` (83 test) e sulle quattro suite di seam `chatPanel.seam`/`chatIdReuse`/`useWidgetChat.dedup`/`widgetPrivacyContract` (77 test) · widget typecheck · `build:widget` (bundle IIFE ancora `app.js` + `favicon.svg`) · `pnpm check:docs` · `pnpm changelog:check`.
- **`<html lang>` segue finalmente la lingua attiva (TB-11 passo 4, quick 261026-rgt, 2026-10-26)**. Nessun punto del repo scriveva `document.documentElement.lang`: l'attributo restava quello di `index.html` qualunque fosse la locale risolta, quindi screen reader, correttori e sillabazione lavoravano sulla lingua sbagliata — e il secondo gradino della catena lingua dei chunk plugin non aveva nulla da leggere. `src/i18n/index.ts` ha ora un helper locale `syncDocumentLang`, guardato per un'evaluation non-browser, chiamato **all'init** con `resolvedLanguage ?? language` (una lingua salvata sconosciuta o disabilitata atterra sul fallback `en`, non sul valore grezzo) e dentro il listener `languageChanged` esistente, accanto al persist su localStorage. Verifica: `i18nDocumentLang` 3/3 (init da localStorage, `changeLanguage`, fallback) · `settingsMenuParity` · typecheck · lint · `changelog:check`.
- **Le due rotte di ingest leggono l'orologio una volta sola (2026-10-25)**. `POST /ingest` e `POST /ingest/youtube` ricavavano la coppia `documentCreatedAt` (stringa ISO) / `documentCreatedAtMs` (il mirror epoch-ms che l'indicizzazione vettoriale usa nel range DSL) da **due letture dell'orologio indipendenti** (`new Date().toISOString()` e `Date.now()`). Quando le due chiamate cadono a cavallo di un millisecondo i due campi descrivono istanti diversi: la suite di ingest lo coglieva come mismatch di 1 ms (`Expected …084, Received …085`, run 40126418522), quindi un flake intermittente che faceva fallire la CI senza alcun difetto reale. Ora entrambe le rotte leggono l'orologio **una volta** (`documentCreatedNow`) e derivano da quell'unico istante l'ISO e il suo epoch-ms, così la coppia non può più descrivere due momenti differenti. Verifica: collector typecheck · suite ingest 23/23.

## [v0.31.1] — 2026-10-25

### Security
- **Quattro advisory Dependabot chiuse, e due di esse erano nel percorso dei file caricati (2026-10-25)**. Il push ha fatto emergere ciò che lo stato locale non poteva dire: `@modelcontextprotocol/server-legacy` (medium, accettava token emessi per un altro servizio) → **^2.4.0**; `simple-git` (critical, la guardia sulle operazioni non bloccava la configurazione dei trailer) → **^4.0.2**. Su `simple-git` la suite non bastava — gli archivi la **mockano** quasi ovunque — quindi la verifica è uno smoke contro la v4 reale con la sequenza dell'app (`init` → `addConfig` → `add` → `commit` → `log({n:1})` → `raw(["reset","--hard","HEAD"])`): verde, e i breaking change di v4 (export di default, opzioni abbreviate, filtraggio delle env vars) non toccano il nostro uso. I due `xlsx` (high, ReDoS e prototype pollution, **nel collector che legge upload non fidati**) non avevano alcuna versione corretta su npm — SheetJS pubblica solo sul proprio CDN dalla 0.18.5 — quindi la libreria è stata **sostituita** con `read-excel-file` (MIT, solo-lettura, albero npm pulito): il tarball dal CDN avrebbe chiuso le advisory rompendo l'installazione air-gap, che è una feature del prodotto. La prima scelta era `exceljs`, scartata perché trascina `unzipper → binary → buffers@0.1.1`, un pacchetto del 2011 senza campo licenza che il license gate — correttamente — rifiuta. Il parser xlsx **non aveva alcun test**, mentre legge input non fidati: ora ne ha tre (fixture binaria di due fogli con rich text, hyperlink e formula; un file corrotto deve rifiutare). `THIRD_PARTY_NOTICES.md` e `docs/LICENSE_AUDIT.md` rigenerati (785 pacchetti, erano 789). Verifica: typecheck 6/6 · collector 20 suite / 199 · server 371 / 5371 · license policy PASS su 5 package · knip 0.

### Changed
- **Il cap anti-bloat della suite ricalibrato, e un artefatto generato da 13 MB uscito dal repo (2026-10-25)**. Il gate `Test-count guard` era rosso: **7.413** test contati col comando esatto della CI contro un cap di 7.070, cioè +407 sul baseline 7.006 del 2026-09-28, crescita portante delle feature v0.31 e non padding. Nuovo cap **7.636 = ceil(7413 × 1.03)**, con la riga di calibrazione datata dentro `ci.yml` (misura, scomposizione server 6.011 + frontend 1.402, motivazione) e i quattro documenti che citavano il vecchio numero allineati. Contestualmente: rimosso `packages/server/src/generated/prisma` — **13 MB, 21 file tracciati, zero riferimenti**, una copia committata di un client che il generatore scrive ormai in `node_modules` e che `.gitignore` elencava già dalla regola; e aggiunto `coverage/` al `.gitignore`, che non lo copriva (**879** file di report non tracciati che un `git add -A` avrebbe trascinato dentro).

- **Il blocco del widget ha finalmente un proprietario (2026-10-25)**. Il blocco che il loader incastra nell'HTML servito e che il client rilegge dal DOM esisteva in **tre forme a tre seam** — la riga grezza server→loader, il blocco risolto loader→browser, e l'interfaccia normalizzata del client — e nessuna era posseduta: `widgetConfigResponseSchema` era parsata **solo dal proprio test** (`widget-schema.test.ts`), il blocco loader→browser non aveva schema e veniva difeso da ~130 righe di guardie `typeof`, e `types/index.ts` dichiarava `autoOpenUrlPatterns: string[] | null` mentre schema, route e parser trattavano tutti una stringa JSON. Ora `packages/shared/src/schemas/widgetBlock.schema.ts` possiede il blocco risolto (`widgetBlockSchema`, `parseWidgetBlock`, `toWidgetClientPosition`) e i tre consumatori lo attraversano: il **loader** annota il proprio letterale `: WidgetBlock`, la **route** `internalWidget` annota il payload `: WidgetConfigResponseInput`, il **client** valida con `parseWidgetBlock` e mappa la posizione in un solo posto nominato. Lo schema è deliberatamente **permissivo** — ogni campo ha default e `.catch`, così un blocco emesso da un loader vecchio continua a renderizzare su siti di terzi invece di far comparire il widget di default, e il tri-stato di `suggestedQuestions` (assente/null = non configurato, `[]` = disabilitato) è preservato. Le annotazioni hanno fatto emergere sei discrepanze che nessuno vedeva: la route non emette `locale` mentre lo schema lo pretendeva (risolto col tipo di *input* per i produttori), `suggestedQuestions` è un record localizzato e non `string[]`, `workspaceId` era derivato nullable prima di una guardia che già risponde 404, `localizedTexts` era `unknown` dietro l'index signature, `exitIntentEnabled`/`exitIntentCooldownMs` sono nullable nel DB ma lo schema li diceva solo opzionali, e l'interfaccia della riga dichiarava una ventina di colonne lasciando `unknown` tutte le altre. Verifica: typecheck 6/6 · shared 29 suite / 896 · server 371 / 5371 · widget 27 / 434 · frontend 186 / 1640 · lint 0 error · knip 0 · repo-boundary 0.
- **La pagina Impostazioni: quaranta sezioni dietro una sola lista (2026-10-25, ondate 1-2)**. `SettingsPage.tsx` (1298 righe) teneva la stessa informazione in **quattro tabelle** — l'unione dei 40 id, il record delle etichette, lo `switch` del menu e quello del render — più 38 `<SubSection>` scritti a mano: una sezione nuova costava sei modifiche, e la duplicazione aveva già derivato (l'ordine del profilo era `personalInfo → languages → customInstructions` nella rail e `→ customInstructions → languages` nella pagina; `llmEmbedding` montava `SettingsOcr` anche se l'OCR ha la sua voce `ocrEngine`). Ora c'è un registry (`components/settings/sections.tsx`) con una voce per sezione — `id`, `labelKey`, `render`, più i flag `selfService`/`standalone`/`visibleWhen` — e **l'ordine dell'array È l'ordine**, condiviso da rail e pagina. Due fatti restano fuori di proposito: **il tab** si legge da `SETTINGS_SUBSECTION_PARENT` (lo consuma anche il server in `visibilityService`, quindi è il proprietario unico — è così che `providerKeys` era derivato su "profile" mentre la UI lo mostrava in "llm": corretto in shared) e **permessi/visibilità** restano in `shared`. Il wrapper `SubSection` e i due resolver sono usciti dalla pagina in `components/settings/settingsSubSection.tsx`, così nessuna sezione dipende più dal hub per il proprio wrapper. Il gate `settingsMenuParity` non parsa più il testo sorgente: asserisce sul registry (40 id unici, tab derivato, ordine per tab, ogni `labelKey` esistente in `en`, i due soli `standalone`), e il pin di `SettingsHtmlSnippets` è diventato un'asserzione sull'entry. Due difetti chiusi di conseguenza: `appearance` mancava dalla mappa dei parent (aggiunta) e la label di `notifications` era il letterale italiano "Notifiche Push" invece della chiave i18n. Drive-by: `MarketplaceDetail` navigava a `/settings?tab=mcpConnections`, un deep link che la Phase 233 ha eliminato (ora `/settings/advanced`). Verifica: typecheck 6/6 · frontend 186 suite / 1640 test · server 371 suite / 5371 test · i18n ×8 · knip 0 · repo-boundary 0. **Ondata 2**: il descrittore è ora **co-locato** col corpo che rende — ogni `Settings*.tsx` esporta il proprio `settingsSections`, e `sections.tsx` resta solo l'ORDINE più il tipo; le sei sezioni senza un singolo componente proprietario (le tre composizioni `llmEmbedding`/`ocrEngine`/`dlp`, i due corpi enterprise-gated `connectors`/`backups`, e `agencyUsers` col suo `visibleWhen`) stanno in `components/settings/composedSections.tsx`. Effetto collaterale: 18 componenti che solo il proprio descrittore usa hanno perso l'`export` (knip lo dimostrava), e i mock di `SettingsPage.test.tsx` espongono il descrittore accanto allo stub — un mock che omette il descrittore faceva sparire la sezione dal registry.

### Fixed
- **La documentazione verificata claim-per-claim contro il codice: 4.543 affermazioni, 214 false (2026-10-25)**. Sweep completo su 56 documenti (9 canonici + 5 README di pacchetto + 47 hand-written) con verifica avversariale e correzione chirurgica. Non refusi: **comportamenti documentati all'opposto del codice**, nei punti che un operatore usa davvero. Lo snippet di embed in `WIDGET.md` (`/widget/loader.js?widgetId=…`) **non avviava il widget** — il loader legge `data-widget-id` dal contenitore e richiede `data-target` sullo script; il runbook SSO dichiarava «SLO non supportato» (è implementato) e «restart obbligatorio dopo il PUT» (c'è il re-init in-process); `LDAP.md` spiegava `groupsFound` come «ho trovato gruppi» quando significa «la ricerca è riuscita», quindi un filtro sbagliato resta verde con `groupCount: 0` non renderizzato, e descriveva come attivo un pool-reaper che non viene mai avviato in produzione; `WORKSPACE_ACCESS.md` negava a un `editor` la cancellazione del workspace che l'API gli consente; `SCALING`/`SERVICES`/`PRIVACY_LEDGER` mandavano i poller OCR e sintesi «al collector» mentre girano in-process; `LICENSE_EE.md` aveva quattro nomi di flag su cinque inventati e un array JWT `modules` che non esiste; la procedura di rotazione della chiave di licenza ignorava il **key ring a due chiavi** e quella della chiave di cifratura ignorava che `SMTP_PASS` è cifrato al write seam; `API_KEY_MIGRATION`/`MIGRATION_SAFETY` istruivano a eseguire una migrazione che non esiste più (schiacciata nella baseline additiva, che è schema-only e non contiene il backfill). Eliminato il nome fantasma `usersTokensLedger`, citato in tre documenti e presente in nessun sorgente. **Tre correzioni fuori dal perimetro documentale**, tutte trovate dal controllo: il messaggio d'errore di `docker-compose.coolify.yml` suggeriva `openssl rand -base64 32` per `POSTGRES_PASSWORD` mentre lo stesso file impone hex perché `/+=` rompe la `DATABASE_URL` (Prisma P1013); `packages/frontend/index.html` dichiarava il charset con un markup malformato (`<meta"UTF-8" />`); `widgetAccessService.ts` conteneva **tre byte NUL** in altrettanti commenti, che rendevano il file «binario» a `file`/`grep`/`diff` — e `grep -r` salta i file binari, quindi i gate grep di sicurezza potevano ignorarlo. Infine `WINDOWS #36` riportata a `open`: un commit di bookkeeping l'aveva marcata `fixed` contraddicendo la sua stessa nota e la regola esplicita della fase 235 («MAI flippare senza la run owner fresh-stack»), e nessuna run era mai stata incollata. Verifica: typecheck 6/6 · lint 0 error · knip 0 · scansione segreti nessun match.
- **La famiglia dei breach ha un solo insieme chiuso, e ora lo impone il compilatore (2026-10-25)**. `quotaBreachPayloadSchema` ammetteva `tokens|storage|cost|users` mentre il tetto dei widget emetteva `quota: "widgets"`: il contratto condiviso rifiutava un payload che il server produce legittimamente (nessun call site di produzione lo parsa, quindi nessun crash — un contratto che mente resta però una trappola per il prossimo che lo userà). Chiuso su tre fronti: **(a)** `QUOTA_BREACH_KINDS` come unico insieme e `quotaBreach()` come costruttore benedetto, con i sette siti di emissione migrati (quattro `QuotaError`, due `AgencyError`, il verdetto di `assertWidgetCreateQuota`) e i tre carrier tipizzati sulla famiglia; **(b)** il `payload` di `QuotaError` e `AgencyError` è ora `{ error } & Partial<QuotaBreachPayload>`, quindi un kind fuori dall'insieme non compila più — è il pin che sostituisce il test che avrebbe dovuto leggere i sorgenti; **(c)** il sottotipo cost si restringe a `quota: z.literal("cost")`, ora che il capostipite porta anche i ceiling. Il typecheck ha scoperto due bugie ulteriori: il breach dei token emetteva `limitTokens`/`usedTokens` e il breach cost `limitCents: null`, nessuno dei due dichiarato dallo schema → gli advisory vivono nel capostipite e sono `nullish`. Sul client i due rami SSE di `useChatStreaming` riconoscono la famiglia con `isQuotaBreachPayload` (predicato derivato dallo schema, non una seconda lista) al posto della trascrizione letterale che ometteva `cost`; il kind cost ha la sua copy (`chat.quotaCostReached`, ×8 locale) e ogni kind futuro senza ramo ricade sul messaggio del server. Due mock che costruivano `QuotaError` senza il campo `quota` sono ora fedeli alla famiglia che dicevano di simulare. Verifica: typecheck 6/6 · shared 889 · server 5371 (371 suite) · frontend 1637 (186 suite) · i18n ×8 in parità · knip exit 0.
- **E2E: l'harness torna environment-independent e i seam EE si auto-skippano (2026-10-24, `/ci-fix`)**. Con `test-e2e` di nuovo in esecuzione sono emersi 22 fallimenti in 4 classi. **(1) Risoluzione modello**: `resolveProviderConfigStrict()` rifiuta ogni modello senza una riga `ProviderModel` (`MODEL_NOT_AVAILABLE`), ma le spec pinnavano coordinate che esistevano solo nel DB live dell'owner (`workspace-access` → provider `f0e5783e-…` + `deepseek-v4.1-flash:cloud`; MCP/gmail → `deepseek-v4-flash:cloud`; il default della colonna `Chat.model` è `qwen2.5:3b`) → su un DB CI fresco ogni turno chat era 500. `e2e/globalSetup.ts` semina ora un provider E2E deterministico (`isDefault`, baseUrl HARDCODED al fake ollama in-spec `127.0.0.1:45915` — leggere `OLLAMA_BASE_URL` prendeva il `.env` dell'owner e la riga seminata batteva il fake, spedendo la richiesta al daemon reale). **(2) Seam EE**: il commit `d74e9c01b` (quick 260930-l4q) ha spostato gli adapter connector e il gateway Discord nel plugin enterprise privato; su Community il client gateway non viene mai armato e `gateway-inject` risponde 404 "Connector not found or disabled" — le suite connector (discord/slack/telegram) ora si auto-skippano via il nuovo `e2e/lib/licenseGate.ts` sul flag `connectors_enabled`, la stessa dottrina già usata da `widget-ownership`/`marketplace-lifecycle`. Verifica locale con l'ambiente identico alla CI: 26 test connector skippati con exit 0; la spec MCP completa passa 7/7.
- **Suite frontend stabile sotto carico: il mock mentiva e i timeout erano tarati per il laptop (2026-10-24, `/ci-fix`)**. Con `test-unit` finalmente in esecuzione, la suite frontend è emersa con 2 suite rosse: **(a)** `ChatPanel.newChat.test.tsx` crashava con `TypeError: list.custom is not iterable` — il mock di `apiGet` cadeva su `[]` per ogni URL non-`agent-config`, quindi `useSkills` (che il test non mocka) risolveva un ARRAY dove il contratto `GET /api/skills` è `{custom, accessible, builtin?}`; in locale la corsa lo nascondeva, su CI la query atterrava prima delle asserzioni — il mock ora rispetta la forma dell'endpoint; **(b)** due test di `WidgetForm.test.tsx` superavano i 5000 ms di default sotto contesa (in locale girano in ~1 s, ma le due sole suite impiegano 29 s su questo host) → `testTimeout: 15000` nella config jest frontend, con lo stesso margine 30× e la stessa motivazione già documentati per il server. Verifica: frontend 186/186 suite · 1637 test verdi.
- **I job a valle tornano eseguibili: 4 guasti latenti emersi dal primo run verde di `lint-and-typecheck` (2026-10-24, `/ci-fix`)**. Sbloccato knip, la PR ha finalmente eseguito i job fermi da 7 settimane e ne sono usciti quattro guasti indipendenti, tutti pre-esistenti: **(1) `test-unit` — service container MinIO morto**: la purge MinIO ha raggiunto anche `quay.io` (`quay.io/minio/minio` e `docker.io/minio/minio` rispondono `unauthorized` per ogni tag — verificato con `docker manifest inspect` su 4 candidati), quindi il pull del service falliva prima di ogni test; pinnato `milvusdb/minio:RELEASE.2024-12-18T13-15-44Z`, l'unico pullabile e già la copy usata dal filone milvus, con `command: server /data` + `mc ready local` (l'idioma verificato live sul servizio app-minio del compose); il passo che crea il bucket di conformance usava un **secondo** contenitore `quay.io/minio/mc:latest` — morto per la stessa purge (`unauthorized` al pull, run 40092913385) — ora usa l'`mc` che vive DENTRO l'immagine server, in un'unica invocazione (`--rm` + `MC_CONFIG_DIR=/tmp/.mc` rendono l'alias effimero, e l'immagine porta un config baked-in con alias `local` che faceva sembrare funzionante la vecchia forma a due comandi). **(2) `test-airgap` — un test dipendeva dall'env del runner**: `connectors.test.ts` pinna `X-Collector-Secret: test-collector-secret-for-unit-tests` (il default di `.env.test`), ma la job esporta `COLLECTOR_SECRET=ci-test-collector-secret` e `setupEnv` conserva il valore ambientale (`?? default`) → verde in locale, rosso solo lì; il segreto è ora pinnato nel `getEnv` mock della suite (stesso idioma di `MAX_UPLOAD_SIZE_MB`). **(3) `compose-config` — il template Coolify non era un YAML valido**: la voce `DATABASE_URL` conteneva `URL-SAFE: base64` e un secondo `:` dentro `${POSTGRES_PASSWORD:?…}` — due punti + spazio in uno scalar non quotato fanno leggere la voce come MAPPA (`environment.[9]: unexpected type map[string]interface {}`), e il `:` nel messaggio rompe anche l'interpolazione (`invalid interpolation format`); riga quotata + messaggio ripulito, con la motivazione URL-SAFE spostata nel commento. **(4) `repo-boundary-check` — 3 violazioni in `docs/COOLIFY.md`**: il runbook di deploy nomina per contratto i due package plugin e il license tool → aggiunto ad `ALLOWLIST_FILES` con motivazione (dottrina regola 5), come il gate stesso prescrive. Verifica locale: `repo-boundary-check` 0 violazioni su 1719 file · entrambi i compose `config -q` exit 0 · `connectors.test.ts` 100/100 con `NETWORK_EGRESS_BLOCKED=1` e gli env esatti della job · typecheck/lint verdi.
- **CI torna verde: il gate `knip` a zero dopo 7 settimane di rosso (2026-10-24, `/ci-fix`)**. Il job `lint-and-typecheck` falliva allo step *Dead-code gate (knip)* dal 2026-09-09 (ultimo run verde `118f9d2b2`, **72 run consecutivi rossi**) e faceva **skippare tutti i job a valle** (`test-unit`, `build`, `test-e2e`, `security`…), quindi la CI non verificava più nulla. Il commento in `ci.yml` dichiara il gate come *"only blocks NEW dead code"*: con la baseline derivata, ogni feature ha continuato ad aggiungere superfici senza consumatore. Sweep completo: **10 file morti rimossi** (`CredibilityBadge`, `OcrPromptPreview`, `QuickCreateWorkspace`, `SynthesisBadge`, il barrel `queries/index.ts`, `useOcrDefaults`, `useOcrPreferences`, `useQuota`, `schemas/entity.schema.ts`, `ui/resizable.tsx`) + il **`jest.config.cjs` root orfano** (da quando `test:all` è `turbo run test` e `jest` non è più una dipendenza root, il file non era eseguibile da nessuno); **45 export + 55 type** non consumati rimossi (`knip --fix`, con i test-only convertiti in dichiarazioni locali); **4 dipendenze** eliminate (`@xenova/transformers`, `ws`, `@types/ws`, `react-resizable-panels` — quest'ultima col suo unico consumer `ui/resizable.tsx`). Effetto collaterale positivo: via `@xenova/transformers` spariscono dal grafo `onnxruntime-web@1.14.0`, `onnx-proto` e `flatbuffers@1.12` (le superfici dell'invariante di sicurezza `onnxruntime-node`). **Falsi positivi documentati invece che ignorati in blocco**: `@fontsource-variable/inter` è consumato via `url()` CSS (knip non segue il CSS) → `ignoreDependencies` con motivazione; i 3 simboli `eventLog` (`EVENT_LOG_SORT_KEYS`/`_DIRECTIONS`, `eventLogQuerySchema` + tipi) sono consumati SOLO dal repo enterprise privato → tag `@enterpriseConsumed` (verificato contro tutti e 3 i sibling: `simmetric-enterprise`, `simmetric-saas`, `simmetric-console`); i 12 tag `@latentByDesign`/`@enterpriseConsumed` stantii (consumatori atterrati) rimossi. `THIRD_PARTY_NOTICES.md` + `docs/LICENSE_AUDIT.md` rigenerati (789 pacchetti). Verifica: `knip` exit 0 · typecheck 6/6 · lint 0 error · batteria completa 5/5 · changelog/version/notices gate.

## [v0.31.0] — 2026-10-17

### Changed
- **La skin è COMPLETA: la palette cmdk estesa + l'sweep ring/border + l'AA su primary (Phase 234 — SKIN-02/03/04, v0.31)**. **La palette cmdk** (l'overlay nav): le AZIONI PRIMARIE per-superficie entrano in un gruppo "Azioni" sopra le voci — `paletteActions.tsx` (il registry D-01: Nuova chat → `/`, Crea workspace → `/create-workspace` (l'arm già usato dal selector), Scegli modello → l'evento ESISTENTE `open-palette` (il gate workspace dentro App invariato), Confronto modelli → l'evento ESISTENTE `toggle-comparison`) con il **contratto 226 VERBATIM**: `buildPaletteActions` filtra con la STESSA `menuSections`+`isAdmin` delle voci nav — zero logica parallela, zero capability (i pins Wave-0: la voce senza la sua sezione non si vede; gli event-seams fire/chiudono; la revoca della sezione = la scomparsa). **Lo sweep ring/border (D-02)**: i 15 siti palette-color × 12 file → i token bare semantici (`border-warning`/`border-success`/`border-destructive`/`border-primary` + il focus-ring `ring-ring` uniformi; le COUPLED text/bg pairs di ogni sito toccato) — **SOLO il colore, width/position/style intatti**; l'HUE-info esiste ora: `--info-text` (oklch 0.54/0.78 light/dark, la R-1 construction) + `--color-info` in `@theme inline` → border-info/bg-info/text-info; il pin statico `sweepTokenGate` (zero palette-class nei 12 file + le token-existence). **L'AA su primary light (D-03, THEME-EXTEND)**: misurato PRIMA con gli helper WCAG esistenti (primary/fg-on-primary **3.82 FAIL**, card 3.93) → il minimo pass **`--primary` light 0.62→0.57 oklch** (bg 4.69 · fg-on-primary 4.69 · card 4.82) → l'onda ALIAS-level: `--ring`/`--brand` = `var(--primary)` (il canone tracked automaticamente) — la **LADDER chart-1 resta la scala prodotto FISSA** (non-alias, byte-invariata), dark (0.75) + hacker (neon) BYTE-INVARIATI; i pins ChatThemes 36/36 (7 nuovi: le coppie light ≥4.5 + gli alias + gli invariants). Batterie: **frontend 185 suites, 1618 test verdi** (la base 183 + paletteActions + sweepTokenGate) · widget/server/shared/collector INTATTI · tsc · lint · knip delta-0 (i 3 @latentByDesign = il baseline, nessuna voce nuova) · i18n ×8 (`palette.*` + il namespace-gate) · license/changelog PASS.
- **Settings = ROUTED PAGES (Phase 233 — SKIN-01, v0.31)**. La dialog full-viewport (R-5) andata in pensione: Settings naviga COME PAGINE a URL pieno (`/settings` + `/settings/:tab` — lo stesso pattern routed di Widgets/Archives) con master-detail in-pagina; le voci (nav-overlay/dashboard/user-menu) NAVIGANO; **i non-Permesso = la redirect alla PRIMA tab granted** (D-03: la STESSA registry/visibleTabs del menu — zero doppia permesso-logica). D-02 HARD-CUT owner: i legacy deep-link `?tab=` muoiono (mapLegacyTab + LEGACY_TAB_MAP + localStorage-desktop RIMOSSI — la URL = lo stato); D-04: la SettingsSlide mobile INTATTA (zero-movimento pin); D-06 AFFINITÀ: le voci per-tab riordinate a blocchi (advanced: integrazioni→infra→chiavi→spesa→dlp→manutenzione; security: accessi→leve→comunicazioni) + la **providerKeys SPOSTATA nel tab LLM** (la funzione-vero — lattice/anchors/show intatti); D-07 OWNER PILLAR (invisibilità totale del deny: menu/Page/Section/deep-link — null-render verificato + il pin anti-regressione: il deep-link negato = redirect-first-granted + zero contenuto). Batterie: frontend 183/183 (1584) + le lattice/parity senza asserzioni-edit + knip delta-0 + i18n/license/changelog PASS.
- **Cost visibility COMPLETA su tutte le superfici (Phase 232 — COST-01/02, v0.31)**. I token per-conversazione del pannello derivano ora dalla **LEDGER** (la colonna `chatId` del quick 261015-p1d — 1 riga per 1 run = 1 messaggio, la shape risposta INVARIATA; NESSUN fallback metadata — l'onestà 203: i messaggi senza riga = assenza, mai inventati) e "Spese di oggi" mostra **tutto il consumo del workspace del giorno** (il filtro per-user rimosso — decision owner: chat+widget+connector+OCR/ingest). **La catena widget→chat atterra in schema**: il "colpevole nascosto" smascherato dalla fase — `WidgetSession` non aveva NESSUN legame alle sue chat → `Chat.widgetSessionId` (nullable FK SetNull + indice) STAMPATA nel core condiviso in entrambe le arms (l'header X-Widget-Session-Id = l'ID sessione; create+continuazione, idempotente; il percorso JWT byte-identico) + il backfill DETERMINISTICO dello storico (il pattern-titolo `[nome-day-ora]` di 20261014-wtc + le widget_event.query twin con Δt-fuso-coerente IN JAVASCRIPT — la lezione NTZ; l'ambiguo = SKIP, nessuna indovina). **Le superfici operatore** (D-01/D-04=B): un SOLO summarizer pure (`widgetCostService` — per-valuta originale sempre presente + Addebitato `billed??original`, somma Decimali al confine 6dp del ledger, righe N/A reportate come null) esposto via `GET /api/widgets/cost` + `GET /api/connectors/:id/cost` (connector:view — le SESSIONI del connector leggano già il chatId da 198) con lo scoping di visibilità del 214 (il widget estraneo → payload vuota, mai enumerante); il FE: il tab **"Spese" ADMIN-ONLY** nella pagina widget (l'idioma credits + il clamp deep-link + la forma a range 7/30/90) + lo strip silenzioso nella card del connector + le hooks chiave. **Il chip costo = ZERO codice nuovo**: ChatCostBadge (261015-ojr) rende già in ogni bolla in-app — widget/connector-chat comprese per i membri; il VISITATORE resta senza importi (P5). Migrazione 42/42 additive + audit doc; batterie: server 3× verde stabile (5344/5361) · frontend 183/183 (1583) · widget 27/27 (417) · knip delta-0 · i18n ×8 (14 chiavi) · licenza/changelog PASS.
- **La ledger ottiene la dimensione CHAT — l'endpoint per-chat dei costi funziona DAVVERO (261015-p1d, quick)**. Completato il contratto che `chatCost.ts` già assumeva: `WorkspaceTokenUsage.chatId String?` (nullable, additivo — `20261015160301_add_chat_id_to_workspace_token_usage`, client rigenerato + pnpm patch re-run, `audit:migrations` 41/41 additive) + indice `[chatId, createdAt]` (la query-shape dell'endpoint). I 2 seam orchestrator stampano il chatId a scrittura-ledger (runAgent + streaming twins — il valore è già in scope); i settle chat-less di costQuotaService (OCR/embed/ingest) restano NULL per natura (quel consumo non appartiene a nessuna conversazione) e le righe pre-migration restano NULL (mai backfill euristico — D-4; pre-pilot). RISULTATO: `GET /:workspaces/:w/chats/:c/cost` torna **200** con totals per-valuta originali/**fatturati** + breakdown per-riga (il campo `billedCost` che useCost già tipizza) — PRIMA la query su colonna inesistente moriva in PrismaClientValidationError → 500 a runtime MENTRE la suite mock-based restava verde (bug latente colto e documentato nel quick 261015-ojr, A/B-provato); il pin della WHERE è ora nella suite, il row-level chatId pinnato nella suite billedCost, e la query per-chat è PROVATA contro il DB reale (container postgres su — la postura canonica della battery resta DB-down, i containers fermati post-verifica). Zero-code sulla route/z hook/panel: la riga "Spese conversazione" del token panel si riattiva sola.
- **Il costo del turno è indicato nelle chat — l'importo ADDEBITATO all'utente che crea il messaggio (261015-ojr, quick)**. Ogni risposta assistant nell'app porta un chip discreto nell'header (accanto al badge privacy) con il costo del turno: l'importo effettivamente applicato all'utente del run — il `billedCost` stampato freeze-at-sale dal markup SaaS (261015-gou) o, senza markup, l'originale congelato (le righe senza stamp si addebitano all'originale, stessa regola dei totals di chatCost); pricing N/A → nessun chip (mai "free", semantica 203). Un SEAM solo (D-2): l'orchestrator attende `stampBilledOnUsageData` UNA volta nel finally e il medesimo valore congelato alimenta la riga ledger E `result.cost.billedCost` (number|null, additivo, doneReason convention) — i 4 arm chat.ts (metadata assistant + done non-streaming/streaming) propagano senza modifiche, quindi ledger e chip sono per costruzione lo STESSO numero; messaggi storici mostrano l'originale dai metadata 203 (zero migration, zero backfill — D-4). Frontend: `ChatCostBadge` (tooltip nativo con originale/addebitato quando il markup li differenzia, convenzione CostLine; formato sub-cent a 6 decimali speculare alle colonne Decimal(18,6) — `utils/currency.ts`), metadata.cost tipato, doppie spread `cost` nel done-handler deduplicate, i18n ×8 (3 chiavi). Batterie: server jest (batteria completa + suite dedicata orchestrator.billedCost — 3 test: markup attivo result==ledger, flag-off original-only, N/A null) + frontend 10 suite chat (67) + typecheck/lint/knip(delta-0)/i18n ×8/changelog/license.
- **server jest torna VERDE — 31 fallimenti "ambientali" risolti alla RADICE (20261015-jest-triage, debug)**. I 31 test falliti STABILI su 10 suite (la "baseline ambientale" del quick 261015) erano 3 cause reali, non ambiente. **(1) mock Ollama incompleti — 4 suite, 13 test**: la wrapper privacy-ledger Phase 221 (ollamaClient.ts:168-170) binda `client.generate/embed` — i mock `Ollama: jest.fn(() => ({ chat }))` o `({ list })` crashano dentro getOllamaClient ("reading 'bind'") e la suite muore catturata come "Ollama error" dal try di streamOllama da quando la wrapper è atterrata; mock ora completi (chat/generate/embed/list per istanza). **(2) test stale post-feature + operator-env leakage — 18 test**: filtersRoute pinna PERMISSION_NAMES 45 (la 46° grant privacy:ledger:read di Phase 221 era fuori dal pin), widgetCrud pinna il cap systemPrompt 4000 (raised a 16000 dal quick 261014-ut1), ssrfProbeGrepGate linea drift 562→574 (storia già nel test), ollamaVisionClient ora attesta il 3° argomento ledgerCtx; l'ENV DELL'OPERATORE filtrava nelle suite non-isolate — il `.env` di questa macchina (MAX_UPLOAD_SIZE_MB=200) rendeva il cap CONNECTOR_INGEST_MAX_BYTES=200MB (fixture 101MB passava il cap e moriva al fetch con "fetch failed") e auth-config serviva 209715200 invece del default atteso: override mirato passthrough `MAX_UPLOAD_SIZE_MB: 100` nei mock getEnv di connectors/forgotPassword (il contratto di TEST pinna al default). **(3) flake di carico — timeout + pending-run mock-consumption**: i test orchestration (streaming/agent loops) passano standalone in <0.5s ma un worker carico spinge oltre i 5000ms di DEFAULT di jest — il kill NON ferma il run pendente che poi consuma le mockOnce dei test SUCCESSIVI (cascata "queue exhausted"/"usage undefined"): `testTimeout: 15000` globale in packages/server/jest.config.js (margine 30×; le suite integration mantengono i timeout espliciti) + jest-cache .map stale della forwardToCollectorCleanup (parse-fail at load, interrupt SIGABRT già documentato) — pulizia. VERIFICA: 3 run consecutivi completi 368/368 suite · 5331 test · ZERO falliti (mai verde prima); le altre batterie invariate (shared 879 · frontend 181 · widget 417 · collector 196).
- **SaaS pricing markup + dashboard spese/guadagni (20261015-gou, quick)**. L'admin può applicare sui prezzi dei modelli per i propri clienti una **percentuale aggiuntiva** (0–1000%) e/o una **tariffa fissa per richiesta** (0–999999, applicata nella valuta della singola riga di consumo): il piano vive in `saas_markup_config` (singleton) e lo stamp avviene alla SCRITTURA del ledger — freeze-at-sale (D-2: le modifiche valgono prospetticamente, le righe non mai derivazioni retroattive) — su TUTTI i 6 seam di creazione `WorkspaceTokenUsage` (orchestrator streaming/runAgent + costQuotaService OCR/embed×2/ingest, armi SC-4 incluse D-5); il PREZZO ORIGINALE resta intatto nelle colonne 203 (D-3: la nuova colonna nullable `billedCost` porta l'importo addebitato al cliente; guadagno = billed − original; muri/budget invariati D-4). La FEATURE è LICENSE-GATED (D-1, nuovo flag `saas_pricing_markup`: community false → 402 frozen + UpgradePrompt arm + zero stamp; enterprise true, licenze senza il flag ereditano il tier default via overlay — il license-tool non toccato D-8): realizzata nel console admin (Impostazioni → Avanzate → "Prezzi SaaS") NON nel community-tier surface, come chiesto. API: `GET/PUT /api/system/saas-pricing` + `GET /api/system/saas-pricing/summary?days=7|30|90` (requireFeature+requireAdmin, mount su prefisso pieno — un mount su /api/system 402-empoisonava le route sibling, bug colto dalla batteria dlpBackfill); i per-chat/today cost endpoints final-mente MONTATI su `/api/workspaces` con `billedByCurrency` (la dashboard CLIENTE: le righe spese in TokenStatsDetail — costo originale sempre visibile + "addebitato" quando il markup lo rende diverso). UI admin: `SaasPricingPanel` (form markup + card per-valuta originale/fatturato/guadagno + tabella per-modello, sempre la colonna originale) + registri SETTINGS_SUBSECTION (parent/permissions/modify "advanced") + parity menu/pagina. Batterie: server jest +1 suite (15+7 test verdi, baseline 10-suite-fail PRE-ESISTENTE invariata), shared 879/879 (guard 14→15), frontend 181/181 + i18n ×8 (26 chiavi), typecheck/lint/knip(delta-0 CurrencySummary un-export)/turbo build 6/6 verdi.
- **Widget: l'icona del welcome screen non si "schiaccia" più sui pannelli bassi (20261015-icon-squash)**. Riprodotto in headless: su pannelli a bassa altezza (anteprima admin ~430px, telefoni, o il prompt PII all'apertura che occupa spazio) la colonna del WelcomeScreen era `h-full` con contenuto che traboccava — il flex-col di default comprimeva i figli e l'avatar circolare collassava a **0px di altezza** (geometry dump: `welcomeIcon [48,0]`). Fix a due viti: root `min-h-full` (cresce per contenere il contenuto — l'area messaggi scorre invece di tagliare; centing invariato quando c'è spazio) + `shrink-0` sul cerchio avatar `w-12 h-12` (esente dalla compressione flex in ogni layout). Verifica geometrica post-fix: `welcomeIcon [48,48]` su 400×430 / 420×500 / 900×900; desktop byte-invariato (stessa posizione/dimensione). Pin seam aggiornati: +1 pin in `welcomeScreen.seam.test.ts` (min-h-full + shrink-0, forma collassata vietata) e classe canone avatar aggiornata in `widgetEmbedLayout.seam.test.ts`; bundle IIFE `dist-widget/app.js` ricostruito.
- **Widget: il consenso PII compare all'APERTURA del pannello (20261015-pii-open)**. Il `PIIWarningPrompt` non aspetta più il primo focus del campo di input: un effetto d'apertura lo mostra appena il restore del consenso salvato (handshake postMessage `sc-widget-{id}-consent`) si risolve SENZA consenso — il visitatore vede l'avviso ("Your conversation may be processed by AI. Do not share personal information.") col pulsante "I understand" subito, senza dover cliccare prima nella casella. Il gate resta invariato: finché non si accetta l'invio (textarea + chip benvenuto via `handleSend`) è bloccato e l'input segnala il prompt; dopo l'accettazione si scrive/invia come prima e il consenso resta sticky per la sessione (chi ha già accettato non vede né il prompt né un flash — il flag `consentRestored` attende il risultato del restore prima di mostrare il prompt; i reveal su focus/send restano come fallback pre-restore). Bundle IIFE `dist-widget/app.js` ricostruito; e2e widget-embed/dlp aggiornate (rimosso il reveal via `dispatchEvent("focus")` — il pulsante è ora visibile a pannello aperto) +1 seam pin in `chatPanel.seam.test.ts`.

## [v0.30.0] — 2026-10-12

### Added
- **Motion battery v0.30 — MOT-01/MOT-02 (Phase 230)**. La tabella per-superficie `230-MOTION-BATTERY.md` (audit: implemented-226/227/229 + added-230 + invarianze con evidence — il sito è LA fonte; nulla inventato dove il sito è statico: doc-table rows, dialog/dock non-scroller). **Fill reale**: `components/motion.tsx` = PORT verbatim deMotionSection-Stagger (staggerChildren 0.08/item 0.5s y20 bezier(0.22,1,0.36,1)/once -80px, Variants tipati, reduced→0 timing-only D-14-02) applicato alle CARD-GRID scrollanti (Archives + Widgets ×2); widget Welcome chips = stagger CSS puro (scRevealItem + delay calc(--sc-i×80ms)); jsdom IntersectionObserver stub per whileInView. **Review presentation-only**: i consumer framer (3: empty-state mounts/MotionConfig/motion-port) portano SOLO timing costanti — nessuno stato applicativo nel motion (grep/knip-proven); widget = zero framer. Battery 1561/1580 + widget 377/377 + build smoke; e2e runtime (scroll/once/reduced browser) = UAT owner operator-gated (Windows #28).
- **Widget Preact al canone del sito nei vincoli iframe (Phase 229, WID-01)**. **Token default site-derived**: @theme/--root del widget forkati sui valori del sito al pin `65314746519c` (card/muted/border/primary/destructive oklch — scala indigo primary-50..900 rimossa, zero consumers) con **NEW --widget-border/-destructive/-warn/-cursor** site-derived e `--widget-primary` default = sito; **la OVERRIDE CHAIN del cliente INTATTA** (`useWidgetConfig` setProperty inline — le override del cliente VINCONO sempre sui default, seam pin). **Font Inter vendored nell'IIFE**: `@fontsource-variable/inter` (OFL, license gate PASS + notices rigenerati) + `@font-face` latin/latin-ext + vite `assetsInlineLimit` (woff2 inline data-URI — cross-origin fetch impossibili in iframe opaque/air-gap) + body font-family. **Superfici skin token**: Fab/Panel/Header/Area/Bubble/Input/Welcome/Error/RateLimit/Fallback/PII/Lead/Contact — shadow-lift idiom, bg-card/bg-muted/borders token, banner destructive/warn var-driven: **23 hex rimediati**; **INVARIANZE**: ProductMark (fill favicon-matched #FDFAF4 + brand fidelity #4c6ef5→#973C00 stale-indigo fix) e boolean privacy badge (hard-never) ZERO diff; 7 seam skin-pins aggiornati (strength invariata). **Motion CSS puro** (FND-04: niente framer nel bundle IIFE): FAB scFabIn 0.25s ease-out + panel/banner entrances tw-animate `animate-in duration-200` (uso reale del wiring 225 D-10; rimossa la DEAD keyframe `panelOpen` mai definita) + `prefers-reduced-motion` 0.01ms forma sito. **Flussi INVARIATI**: loader/session/redis/rate-limit/PII, due-step embed/CORS, storage postMessage handshake, helmet posture — diff-quiet provato. Gates: widget build (tsc) + **build:widget smoke** (IIFE single-file self-contained, font inline) + suites 377/377 + i18n ×8 + knip delta 0 + changelog; e2e widget-embed operator-gated (Windows #28 + enterprise JWT → UAT owner).
- **Superfici secondarie restyling v0.30 — form/tabelle/prose/empty-states come pagine del sito (Phase 228, UIF-03)**. Primitive form ×**7** al verbatim del sito al pin `65314746519c` (input h-9/rounded-md/px-3/ring-1 · textarea min-h-[60px] · label peer-disabled:opacity-70 · checkbox rounded-sm border-primary/checked:bg-primary · select h-9/rounded-md · switch h-5 w-9 border-2/ring-1 · radio ring-1) — **a11y arms app KEPT** come THEME-EXTEND documentato (aria-invalid/dark/disabled/hit-area/size-variants — assenti nel sito); il MOLTIPLICATORE: ogni form dell'app segue con il tocco delle 7 primitive. **ui/table** = idiom doc-table (thead band bg-muted/foreground/w600 + padder py .6rem/px .75rem) → 12+ consumer ereditano (EventLogPanel già via base = INVARIANZA scan-first). **Prose markdown**: blocco `.md-prose` = fork verbatim del `@utility prose-doc` del sito (h1/h2/h3 font-display tracking, a-primary/underline-offset-3, code/pre/blockquote/thead values) adottato su DocumentViewerPage/ArchivePageFullView/WikiPageModal/OcrPreviewModal/SynthesisDiffView — `utils/markdown.ts`/hljs barrel **BYTE-UNTOUCHED** (FND-05 skin-only), `.chat-ai-body` 227 ZERO diff. **Empty states** idiom sito (DocumentsPage titolo foreground; widget-archive/html-snippets già canone = invarianze) + **24 headings** h2/h3/h4 delle sezioni Settings*/admin con `font-heading tracking-tight` (card-Title idiom §CVA) — menu master/lattice/parity ZERO diff (contratto 226). Gates: typecheck 6/6 + lint + knip delta 0 + i18n ×8 (zero stringhe) + changelog + battery 179/179 + WCAG-AA re-run (muted 5.84/7.45/7.62 + thead bands — nessuna degradazione skin) + e2e operator-gated (Windows #28 → UAT owner).
- **Chat skin v0.30 — le superfici chat SPA come pagine del sito (Phase 227, UIF-02)**. Empty state = hero del sito (ChatEmptyState/ChatWordmark): hero-badge outline `border-primary/30 bg-primary/5` + Sparkles (carries la READY string esistente — zero chiavi i18n nuove), board 2×2 = hero-visual card `rounded-2xl border bg-card shadow-lift`, quick-cards idioma card (`rounded-xl` + shadow); mount motion §Motion VERBATIM via **framer-motion — il PRIMO consumo reale della SPA** (App root `MotionConfig reducedMotion="user"`, FND-04; entry knip D-12 rimossa nello stesso piano — prescrizione commento REMOVE-on-consumer). Message shells: user bubble `rounded-2xl` + ai-shell `rounded-xl` + `shadow-soft` §CVA (border var-driven INVARIATI — R-1 contrastes 5.30/7.64/14.49); entrance messaggi già a site-timing (150/200ms + arm reduced-motion) — zero doppie animazioni; remediation canone: hacker cyan e model-dot `#00d4ff` → token `@theme` `var(--color-hacker-neon-cyan)` (byte-parità), legacy alias chat (text-muted/text/surface-hover UNDEFINED) → classi token canoniche (stadio-2). Composer: dock `rounded-t-2xl` su `chat-input-panel` (glass idiom 4.3.1 + focus glow INVARIATI; send/stop/more già CVA-shaped — pipeline byte-parità); cursore streaming `.chat-cursor` CSS puro INVARIATO (4.7.1: il cursore = l'unico motion dello streaming). Citazioni: entry `rounded-lg` + glow numero da `var(--chat-citation-glow)` var-driven; `.chat-citation-count` hacker hex → var (stesso valore). RightPanel restyle-in-place: SectionTitle/header → `font-heading` tracking-tight site card-title idiom, StatCell → card `rounded-lg border-border bg-card shadow-soft`, entrance tw-animate `slide-in-from-right-4 fade-in duration-200` — click-through non-blocking CONTRACT INTATTO (suite privacy verdi). Toaster (sonner già in uso): `toastOptions.classNames` del sito VERBATIM (bg-background/text-foreground/border-border/shadow-lg + description/actionButton/cancelButton) con THEME-EXTEND documentato (mapping hacker→dark, icone lucide custom, radius var); hook classNames morto rimosso (zero refs repo-wide). Badge chat (model/privacy) e menus = §CVA verbatim — badge server-truth/Online-Air-gapped INVARIATI. Gates: typecheck/lint/knip(i18n:check ×8 (zero stringhe toccate)/changelog/battery frontend 179 suites (1580 total = baseline) TUTTI VERDI; knip delta-vs-baseline = 0; WCAG accents re-run su light/dark/hacker = i valori perimeter L438 non degradati (5.30/7.64/14.49 to-the-hundredth, script transient 225-method); e2e chat-flow/chat-edit-regenerate/upload-chat-rag OPERATOR-GATED (Windows #28 famiglia: stack host down post-restart — selettori testid/role INTATTI per costruzione, zero edit alle spec).
- **Shell & navigazione restyling v0.30 — rail/cmdk/user-dialog/settings come pagine interne del sito (Phase 226, UIF-01)**. Rail (AppSidebar): appName in `font-heading` Space Grotesk tracking-tight (pattern sito card-Title), skin token-only (sidebar-map 225 — zero hex, zero branch per-tema, w-64/w-15 e invarianti R-7 INVARIATE); ChatSidebar rows già a canone. Cmdk overlay (AppNavOverlay): desktop CommandDialog override `rounded-2xl! ring-0 border-input shadow-lift duration-200` (entrance/exit = il `data-open:animate-in` idiom del base dialog — zero double-anim) + mobile sheet arm `rounded-t-2xl shadow-lift`; **navModel/RBAC diff-vuoto** (filtro ESATTO invariato, contratto). User dialog: desktop + mobile <768 Sheet arms a canone overlay (zero vaul — respinto dall'audit 224). Settings master-detail: panel headings `font-heading` + menu `ui/settings-menu.tsx` inviato per INVARIANZA (selettori di contratto `.settings-menu-item`/`data-active`/`?tab=` intatti — pinned da settings-menu.test + hacker-invariants; active = color-mix oklab primary-tint GIÀ canone). Motion: il mandato §Motion segue l'EVIDENZA del sito — la shell = static + tw-animate (come la navbar del sito); primo consumo framer reale atterra con le superfici che il sito anima davvero (227 empty-state) — esenzione knip D-12 resta documentata (zero consumo, zero placeholder). Selettori E2E di navigazione intatti (Playwright operator-gated: stack host down post-restart — WINDOWS #28 famiglia).
- **Fondamenta restyling v0.30 — token/font/temi del sito atterrano sul frontend (Phase 225, FND-01..06)**. I 26 token semantici condivisi (`:root`/`.dark` di `packages/frontend/src/index.css`) portano i valori oklch **VERBATIM del sito** al pin audit `65314746519c` (UI_AUDIT §Token) — swap value-only, classi/consumatori intatti (stadio-1 non-breaking); alias legacy (`--text`/`--text-muted`/`--text-subtle`/`--surface`/`--surface-alt`) diventano `var()` sui canonici (sweep finale = 231); brand family NEW-canonical (`--brand*`/`--gradient-brand`/`--gradient-hero`/`--shadow-soft`/`--shadow-lift` con mapping `@theme inline`), Font vendored self-hosted: **Inter** (sans) / **Space Grotesk** (display + heading, pattern sito) / **JetBrains Mono variable** via `@fontsource-variable` importati in `main.tsx` (rimossi geist/source-serif-4/JBM static). Tema hacker re-derivato dalla tonalità dark del sito con famiglia neon **PRESERVED** (tutti ≥4.5:1 re-proven sulla nuova base); derivazioni meccaniche documentate in head-comment (`derivazioni v0.30`): chat superfici → token map, chart ladder oklch hue 45 (L .62–.95 × C .20–.04), sidebar → card/foreground/muted/primary, status re-tuned solo dove il gate esigeva (error-text/warning-border light). Gate **WCAG-AA deterministico** sui pairs critici × light/dark/hacker: 40/40 PASS (37 automatici + 3 exemption site-parity §Decision — primary 3.82:1 parità vince). Adozioni through i gate: **framer-motion ^12.43.0** (SPA-only, esenzione knip documentata — l'uso è 226-230), **lucide-react 1.45.0**, **tailwind-merge ^3.7.0**, **tw-animate-css ^1.4.0** nel widget (+ wiring CSS `src/widget/index.css`, l'USO è 229); notices rigenerati (792 deps) con license-policy/self-check verdi; `AGENTS.md` §Theme & CSS riscritto al nuovo canone (claim stale primary-50..900 rimosso). Nessuna stringa i18n toccata; widget src intatto (font/motion widget = 229).
- **Upload wall runtime-configurabile — `MAX_UPLOAD_SIZE_MB` (env)**. Il cap hardcoded 100 MB (multer D-04/D-02, `express.json` D-09, cap Zod `createUploadDraftSchema`, `CONNECTOR_INGEST_MAX_BYTES`, nginx `client_max_body_size` e il client wall frontend) diventa UNA chiave env (default `100`, range 1–2048 — ENV-only infra key, mai DB/UI, restart re-seeded) che muove TUTTE le mule simultaneousamente: server multer (documents + upload drafts + plugin .zip), collector multer (ingest), limite corpo `express.json`, cap Zod condiviso (sync alla shared `uploadSizePolicy` via `setUploadSizeLimit` dentro `getEnv()`), pre-dispatch wall dei connector, nginx (compose deriva `NGINX_MAX_UPLOAD_SIZE=${MAX_UPLOAD_SIZE_MB:-100}m` per il nuovo template envsubst `docker/templates/*.template` — l'immagine nginx la applica a runtime, niente rebuild) e il frontend, che legge il valore LIVE dal payload bootstrap `GET /api/auth/auth-config` (`maxUploadBytes`, fallback storico 100 MB pre-fetch). Copy i18n con placeholder `{{limit}}` (5 chiavi × 8 locale, parità verificata). Convenzione consumo documentata in `config/env.ts` (fallback `?? DEFAULT_UPLOAD_SIZE_MB` da shared — irraggiungibile in prod grazie al default Zod, tollerante alle 154 mock parziali di env; multer 2.4 valida i limits a costruzione). Sentinelle parity 120→121 (server) / 16→17 (collector) + `.env.example` + `docs/CONFIGURATION.md` + `docs/API.md` + `docs/PLUGINS.md` aggiornati.
- **Milvus provider + servizi docker + docs (Phase 223, VDB-01..04)**. Milvus è selezionabile come **4° provider del vector DB**: enum `VECTOR_DB_PROVIDERS` widened additivo (default `lancedb` invariato), runtime config via Impostazioni (URL/token su `VECTOR_DB_URL`/`VECTOR_DB_API_KEY`, alias env `MILVUS_URL`), **test connessione esplicito** via `POST /api/system/settings/vector-db-test` (requireAdmin, test-before-save) + braccio milvus nel wizard probe — errore reale e chiaro quando non raggiungibile (mai fail-silent, mai token in messaggi/log). `MilvusProvider` nel collector con il contratto Qdrant-parity (collezioni per-workspace, PK = chunk-id logico, upsert idempotente, filtri che solo stretti con braccio workspaceId MANDATORY, `consistency_level: Strong` per read-after-write, load collection on-demand, delete-by-expression idempotente sulla collection mancante) — SDK `@zilliz/milvus2-sdk-node` **^2.6.17** ↔ Milvus 2.6 LTS, gRPC pure-JS, telemetria SDK assente/disabled sul client (postura air-gap, pin unit). Servizi **milvus+etcd+minio DEDICATI** nei compose (`docker/docker-compose.yml` + `infra`) come profilo opt-in `--profile milvus` con healthcheck ufficiali (curl healthz 9091 / etcdctl / mc ready local), tag pinnati (v2.6.22 / etcd v3.5.25 / minio RELEASE.2024-12-18T13-15-44Z), volumi dedicati (mai il MinIO dell'app); `.env.example` documentato. Batteria: unit SDK-mock (telemetry/trace pins, parity matrice) + integration twin skip-guarded (`MILVUS_AVAILABLE=true`) + envExampleParity (16/120 keys) + docs operatore (CONFIGURATION/SCALING/API.md).
- **Indicatore Online/Air-gapped + pannello click-through (Phase 222, PRIVIND-01..03)**. Ogni messaggio (utente e assistant) mostra il badge **Online**/Air-gapped derivato server-truth dall'aggregato `privacy` del done event (contratto 221); i messaggi senza il dato (vecchi/pre-done) non mostrano nulla di inventato; l'aggregato viene anche persistito additivamente nel metadata della riga user (reload-simmetrico). Il click apre il **pannello della richiesta** nel RightPanel: righe `privacy_ledger` di quella richiesta (chat/by-document/by-OCR-job/by-run di sintesi) via i NUOVI endpoint SCOPED (`GET /api/workspaces/:wid/chats/:cid/privacy-ledger`, `GET /api/documents/:did/privacy-ledger`, `GET /api/ocr-jobs/:jid/privacy-ledger`, `GET /api/synthesis-runs/:rid/privacy-ledger`) con le guardie d'accesso IDENTICHE della surface sottostante (404 non-oracle) — il permesso admin `privacy:ledger:read` resta del solo pannello admin. Apertura/chiusura durante lo streaming NON blocca né incolla il token flow (e2e dedicato). Le superfici non-chat (draft upload, card OCR + preview, run di sintesi) espongono l'esito registrato (chip + inline detail); le righe di sintesi ora dichiarano `pipeline:"synthesis"`. Widget visitatori: **BOOLEAN ONLY** — badge con verdetto e card-only copy, MAI il payload (hard-never P5 esteso). +1 suite server scoped (11 test) + synthesis-tag pins (2) + widget contract (7) + e2e.
- **Privacy Ledger — log online/locale delle richieste LLM (Phase 221, PRIVLOG-01..04)**. Ogni chiamata verso un LLM/provider esterno — chat (ReAct/streaming, JWT + widget), titoli/tag automatici, sintesi, OCR vision, DLP NER, classificazione topic, plan runner, embeddings cloud (via collector receipt) — produce UNA riga `privacy_ledger` con la distinzione **online** (dati spediti a un endpoint remoto — i modelli ollama `:cloud` ⇒ online ANCHE se il daemon è locale: il daemon fa relay del payload) vs **locale** (metadati solo: pipeline/provider/modello/bytes). Le voci online registrano il payload trasmesso in forma **canonica DLP-mascherata** ([REDACTED]) con cap 64KB — il ledger non è mai un secondo canale di dati sensibili, indipendente dallo switch DLP_ENABLED. Wrapper a livello client (method-wrapper in `getOllamaClient` + dispatch `streamLLM`/`callNonStreamingLLM` per gli arm non-ollama) — copertura per-default di ogni consumatore. Pannello admin (Impostazioni → Avanzate → Log privacy) su endpoint proprio `GET /api/privacy-ledger` con filtri direzione/origine/chat/utente + paginazione; permesso append-only **`privacy:ledger:read`** (46°); retention cron pg-boss oraria (`PRIVACY_LEDGER_RETENTION_DAYS`, default 30, 0=mai); scrittura fire-and-forget (mai blocco dello stream). +7 suite server (21+ test), +8 arm UI (empty/loading/error/populated/long-text/overflow).
- MCP OAuth configured-providers visibility signal (2026-10-07 quick
  20261007-mcp-oauth-providers — closes the UX half of pending todo
  `quick-mcp-oauth-start-400-auth-cascade`). `GET /api/mcp-connections/oauth/providers`
  (mcp:oauth:manage) returns `providers: [{ id, configured }]` for the three
  registry keys — boolean surface ONLY, no client IDs/redirect URIs/secret
  material (T-200-13 posture, connectors Phase-200 precedent). The MCP
  settings surface pre-gates Connect/Reauthorize: `configured=false` renders
  a disabled "Client OAuth non configurato sul server (env)" hint instead of
  a live button that would 400 (`.env`: GOOGLE_CLIENT_* were commented),
  while an unavailable signal keeps the button live (fail-open; the server
  400 arm stays the backstop). +1 key × 8 locales, +3 route pins, +3 UI arms.
  The 401-cascade half of the todo is closed as not-reproducible (stateless
  HS256 sessions, the 400 never navigates; the return-link handler toasts +
  refetches, no auth decision) with the resolved file documenting the
  diagnosis in `.planning/todos/completed/`.
- OCR and wiki-archive embeds enter the usage LEDGER with real-or-fallback
  pricing (2026-10-06 quick 20261006-ocr-pricing, FT-2). The vision OCR
  pipeline now captures the usage SPLIT (ollama's prompt_eval_count = the
  image+prompt side — before: only the completion-side eval_count was
  counted) and settles the run through the LEDGER: one WorkspaceTokenUsage
  row either priced (the 203/209 per-user pricing for the vision model) or
  SC-4 fallback-priced (never free — a settled estimate with no priced row
  would otherwise EVAPORATE at the next balance reconcile, self-refunding
  the walls); the token wall true-ups EXACTLY on the prompt+completion sum.
  Same treatment for the wiki/archive-page embeds: the collector's wiki-page
  response now carries the usage (per-call capture, additive) and the server
  settles through the archive-namespaced ledger row — local embeds stay
  never-row ($0 real). CPU tesseract runs settle 0 with no row.
- The draft legs' ingest wall (2026-10-06 quick 20261006-draft-leg-holds,
  FT-1 — the quick-7-track's remaining metering follow-up). The draft
  assign/retry commit doors NOW reserve the DUAL ingest wall (€ + tokens) on
  the DRAFT OWNER's budget (draft.uploadedBy — owner-fair metering: a
  collaborator assigning the attachment stages the spend on the uploader's
  credit, the same principal the OCR KB leg uses); breach = the 409 quota
  family BEFORE any leg dispatch (partial-free). dispatchRagLeg attaches BOTH
  holds to the document it mints — the collector callback settles them with
  the QT-4 machinery (zero new settle plumbing); the retry re-reserves (the
  failed attempts refund through the callbacks/reaper).
- The TOKEN-COUNT wall is live (2026-10-06 quick 20261006-token-wall, QT-4).
  The legacy token quota (207/216-retired fields) came back as an ACTIVE
  counter-cap beside the € budget — no migration: the kind-extension idiom
  (unit-per-kind: the balance/hold rows of kind "tokens" carry TOKEN counts
  in the integer columns; the reset ledger already sweeps kind "tokens")
  applies. Resolution: tokenQuotaUnlimited → per-user override
  (tokenQuotaLimit, admin-only keys) → the QUOTA_TOKEN_DEFAULT preset → unset
  (fail-open). `reserveUsageHold` = ONE transaction carrying BOTH walls (a
  turn starts only if the € AND the token-count pass; breach → 409
  quota:"cost" / 409 quota:"tokens" + limit/used advisories); the settle is
  kind-aware — the token hold TRUE-UPS EXACTLY from the run's real
  prompt/completion counts (both-ways refund window per 216). Covered:
  every turn entry point (chat/widget/connector), the document upload +
  edit re-ingest, the manual archive-reindex embed, the OCR vision jobs
  (exact from the reported totalTokens). The quota read/dialog expose the
  tokens block (additive-optional). +19 pins; all batteries green.
- Named-plan tier catalog for the per-user credit (2026-10-06 quick
  20261006-quota-tiers, QT-3). The cost quota now resolves THROUGH a named
  plan: the admin authors the catalog in the quota presets (JSON setting
  `QUOTA_COST_TIERS`, shared-schema validated, 1..50 tiers), assigns a plan
  per user (admin-only, like the raw € override — the two are mutually
  exclusive on the wire with a single-body tier→custom switch), and the
  resolution chain reads override > TIER > preset (a broken catalog or an
  unknown tier falls through to the preset — fail-open, D-08). The quota
  read/dialog carry the assigned tier (`cost.tier`, `source: "tier"`); the
  dialog renders the native tier selector (the € arm disables while a plan
  is selected); `users.costQuotaTier` = the additive migration
  `20261006171237_add_user_cost_quota_tier` (migration audit all-additive).
  +17 pins across shared/s/routes/UI; +7 i18n keys × 8 locales.
- The ingest-hold now covers the un-metered embed channels (2026-10-06 quick
  20261006-ingest-hold-channels, QT-2). Manual archive reindex (archive:write)
  meters each page's cloud-embed cost on the acting user's hold-and-settle
  budget (reserve pre-dispatch per page, estimate-grade settle, refund on
  failure) and the loop HALTS on breach — no paid embeds past the plan;
  the hourly consistency healer stays un-metered (owner-neutral system
  maintenance). OCR jobs meter their VISION token spend the same way
  (estimate = fallback rates × conservative 2000 input tokens/page, hold id
  persisted in the job result JSON — no migration): a breach flips the job
  FAILED with the quota message; complete settles estimate-grade; fail and
  cancel refund. No-charge by design (annotated): the parse-only archive-page
  dispatch and the admin DLP masked-reembed. Registered follow-up: the
  chat-attachment draft RAG leg needs a hold-job keying (schema work, own
  task). +10 pins; server battery 358/358 (5188) runInBand.
- Plan-at-birth for sponsored sub-users (2026-10-06 quick 20261006-plan-at-birth, QT-1).
  A BOUNDED sponsor (its own cost plan set, unlimited flag false) births each
  sub-user with the SAME costQuotaLimitCents — every user keeps an own
  balance, the lattice invariant is "sub plan ≤ sponsor plan" (mirror of the
  quick-7 born-in-surface), never infinity delegation. Unlimited/plan-less
  sponsors birth the bare default (the resolve chain governs at read time —
  system preset or unset until the admin assigns the plan; never a fabricated
  limit); admin-side creation stays bare (D-12). The plan CHANGE stays
  admin-only. +3 pins (agencyRoutes 19/19).
- Attachment notice for the attached-file-before-ingest race (quick from the
  storage gap-close session — the implementation file of the already-committed
  test + consumers). When a chat message's attachedDocumentId resolves a
  document with ZERO chunks at ask time, the handlers inject an honest
  "attachment not ready" notice chunk instead of a silent empty ragContext:
  the model used to answer the canned "no information found in the workspace
  documents" sentence — a FALSE empty-KB report when only the fresh
  attachment was not indexed yet. Still-processing/failed/cancelled arms +
  collector-fed progress suffix + the anti-rule-3 instruction.
- deriveDocumentName arm 4b — the fileName fallback inside the content chain
  (quick 261006-s8v). A file ingest whose content yields NO structured name
  (no extractedTitle/H1/sentence, no llmTitle) still shows the file that
  generated it (toSingleLine + placeholder rejection + 255 cap preserving the
  extension); it loses ONLY to the structured arms, and the kind+date
  terminal now fires strictly when NO usable fileName exists either. Applies
  to the archive-import and OCR-import seam arms.
- Read-only quota band mode for `QuotaUsageCell` (2026-10-06 quick
  quota-band-readonly — the colquota task's declared out-of-scope executed).
  `onManage` is now OPTIONAL: absent renders the same bands as INERT spans
  (same band classes, same unset tooltip, same text, same
  `data-testid="quota-cell"` wrapper) with no Manage affordance — fetch and
  error arms byte-identical in both modes. The users-table READ arm now
  shows LIVE quota bands to the Phase 213 read-only audience (agencies,
  `agency:users:manage`) without the dialog click-through: its save always
  carries admin-only fields (guaranteed 403) and sponsor quota management
  stays the Team tab storage-only editor (920b subset rule). +2 real-battery
  arms (inert-band identity, unset tooltip on both spans) + `data-manageable`
  pin flip. Frontend 174/174 (1514).
- Sponsor-scoped model/provider enablement for sub-users (2026-10-06 quick 7,
  CLOUD-02 extension). The models and providers a sponsored sub-user can VIEW
  and USE are now decided by its parent (sponsor), not only by an admin:
  - The enablement route family (PUT `:userId/cloud-model-mode`, PUT/DELETE/GET
    `:userId/model-access`) moved from admin-only to
    `agency:users:manage` + sponsor-scope (admin OR the target's ACTIVE
    sponsor; self-service refused — a sub-user never widens its own surface;
    cross-scope/nonexistent target → 404 scoped-miss, never a leaky 403;
    the permission is non-delegable, D-03 — reads and writes share ONE trust
    model). Audit events now carry `actorIsAdmin`.
  - Picker visibility: in custom mode a provider with ZERO visible models
    (no local + no allowlisted) is hidden entirely — the sponsor's enablement
    governs provider rows, not just model rows. Mode "all" users keep the
    byte-identical surface; local models are never filtered (D-02). Usage is
    still gated by the orchestrator (`isModelEnabledForUser`).
  - Sponsor UI: the agency Team tab gains per-row "Cloud Models" action
    reusing the admin `UserCloudModelsEditor` (existing i18n keys — no new
    locale strings).
  - quick-7 FOLLOW-UP (2026-10-06, stesso quick — eseguito su richiesta): the
    sponsor's enablement WRITES are now server-side surface-ceilinged ⊆ its
    own visible surface (`actorModelSurfaceOrAdminNull`: grant of a key
    outside the sponsor's allowlist → 403 BEFORE the provider probe — no
    exists-enumeration of foreign surfaces; mode "all" on a sub-user → 403
    for a custom-mode sponsor; revocations and mode "custom" never blocked;
    admins terminal — no ceiling, own mode irrelevant). Sub-users are BORN
    inside the surface: `createSubUser` inherits the sponsor's
    `cloudModelMode` (custom+empty for bounded sponsors — never the default
    'all' bypassing its own limits from birth; admin-side keeps the default,
    D-12). Quota idiom ("Sub-user storage quota cannot exceed your own
    limit") + D-09 submit-time invariant; residual: NO cascade clamp on a
    later sponsor-mode change (same submit-time property of the D-09
    permission lattice). Admin reachability quirk fixed: the Models action
    renders in the READ arm too (SettingsUsers actions cell, admin-gated —
    agencies keep the Team tab entry; Phase 213 read-only pins intact).
    Also fixed: quotaRoutes TS2532 (920b89ea5 left the typecheck gate red)
    as a separate attributed commit.
- Widget ownership model (2026-10-05 "wown", quick 261005-scn). Widgets now
  have **owners** (their creator) and **users** (per-widget grants):
  - `widget_users` join (additive migration) + `users.widgetQuotaLimit`
    per-owner ceiling; NULL/fail-closed 0 — untouched installs see zero
    behavior change (the `maxSponsoredUsers` Phase-206 lattice idiom).
  - Widget CRUD re-armed for non-admin OWNERS: `POST /api/widgets` rides the
    new `widget:manage` permission + the admin-assigned ceiling
    (breach → 409 `{ error, quota: "widgets" }`); the install-level license
    gates (`widget_enabled` / `max_widgets`) ride unchanged. GET list/detail,
    PUT settings + workspace bindings reach creator | widget-user | admin
    (foreign ids stay non-enumerating 404); DELETE stays creator | admin.
  - New admin section in the widget area (`/widgets?tab=quotas`, Quota
    tab): per-user rows — user | owned | max-widgets — with assign / clear
    (null) writes, paged search, audit-logged (`user.widget_quota.updated`).
  - New per-widget "Utenti" tab (WidgetDetail, edit mode): the OWNER selects
    the widget's users (replace-set PUT, grant directory probe
    `/widgets/owner-user-search` — identity-pick surface, no emails); granted
    users get the read-only arm.
  - Tests: 30-pin server matrix (widgetOwnership.test.ts), frontend arms
    (WidgetUsersTab/WidgetQuotasTab), e2e journey (widget-ownership.spec.ts).

### Fixed
- **pgpass stack-up jest worker crash at a live Postgres (Phase 235 — HARD-01, v0.31)**: with the DB
  reachable, the three toolCalls suites (openai/anthropic/ollama — plus llmStreaming) died with
  `ERR_UNHANDLED_ERROR` because their env-mock replaced `getEnv()` WHOLESALE without `DATABASE_URL` →
  `utils/prisma createAdapter()` built a passwordless pool → pg consulted pgpass at SASL → after the
  jest teardown the sandboxed require returned undefined → `pgPass is not a function` → unhandled
  Client `error` → worker death (zero test results). Root-fix: the env-mocks move to the
  connectors-canon requireActual-partial (deterministic literal overrides preserved byte-faithfully)
  WITH the `DATABASE_URL` param, plus `jest.mock("../utils/prisma")` via `createMockPrisma` — unit
  tests never open real pools again, per the AGENTS canon. Declared belt: `src/__mocks__/pgpass.js`
  no-op stub (plain CJS — pg is untransformed and calls the module itself, pgpass's real
  `module.exports = function` surface) mapped for `^pgpass$` in the server jest config; any residual
  consult degrades to a clean DB-down connection failure instead of a crash. Static regression gate:
  `pgpassStackUpGate.test.ts` (stub surface pg-native, mapper entry, DATABASE_URL in every gated
  env-mock block, self-test). Proven A/B bifase (`postgres:16` up/down): the full turbo battery
  (6/6 tasks, 371/371 server suites, 5348 tests) is green in BOTH postures. Companion:
  `docs/E2E_TELEGRAM_FRESH_STACK_RUNBOOK.md` (operator-ready runbook for the WINDOWS #36 evidence
  tier — the run itself stays owner-gated, never auto-flipped).
- Coolify DATABASE_URL interpolation P1013 crash-loop (deploy incident 2026-10-07): the compose
  interpolated POSTGRES_PASSWORD straight into the DSN and the runbook taught `openssl rand
  -base64 32` — base64's `/ + =` characters are URL-hostile and Prisma died with `P1013: invalid
  port number` BEFORE migrate, per-restart (crash-loop; the entrypoint's provisioning/client-generate
  are fine with the v0.29 boot-tool bake). Fix: the coolify compose accepts a full `DATABASE_URL`
  passthrough (verbatim when set) and documents the URL-SAFE password rule (`openssl rand -hex 32`);
  COOLIFY.md/DEPLOYMENT.md updated. Deploy-side remedy: set a hex value in the Coolify env UI and
  sync the running pg (ALTER USER, or a fresh volume if the DB is disposable) — the pg image ignores
  POSTGRES_PASSWORD on an already-initialized volume.
- Postura "Test connection" Milvus (UAT F6-A, owner decision 2026-10-07): l'SSRF guard acquisisce
  `allowPrivate` (RFC1918 10/8 + 172.16/12 + 192.168/16 e ULA fc::/7 — SOLO con opt-in esplicito;
  loopback/link-local/cloud-metadata restano sotto le proprie chiavi) e `probeMilvusConnection`
  esponel le due posture MAI miste: l'arm WIZARD probe-vector (finestra non-autenticata) resta STRICT
  T-223-01 (allowLoopback:false, niente allowPrivate — default dell'helper), il test SETTINGS
  (requireAdmin + test-before-save, mail-test idioma) opta IN (`allowLoopback:true + allowPrivate:true`)
  così le topologie local compose/bridge/LAN — lo scenario self-hosted documentato — possono
  verificare la connessione (falso-negativo sistemico prima: il guard bloccava OGNI endpoint locale;
  precedente allowLoopback:true = l'arm Ollama). Pin: ssrfGuard.test ×4 armi F6-A + vectorDbProbe
  (default strict vs settings loose, args 3-ari del route pin) + docs SCALING/API aggiornate.
  Verificato LIVE: `http://127.0.0.1:19530` (Milvus compose) → `{ok:true}` dal settings test.
- MilvusProvider: i difetti scoperti DAL twin live durante l'UAT (2026-10-07, `/gsd-verify-work 223`). Lo
  unit suite era verde con mock che codificavano la shape SBAGLIATA dello status SDK: search/query
  (SearchResults/QueryResults) NIDIANO lo status (`{status:{error_code,reason},...}`) mentre il provider
  leggeva `error_code` top-level → OGNI search riuscita veniva scartata come "failed: undefined" e le
  mutazioni (upsert/delete su MutationResult) non verificavano proprio lo status (gRPC risolve senza
  throw → fallimenti server-side silenziosi). Fix: `statusOf`/`statusSuccess` (normalizza nested+flat),
  check fail-loud su upsert/delete (braccio not-exist idempotente), `hasCollectionSafe` pre-arm per
  search/getByDocumentId (l'SDK search su collection mancante THREW raw TypeError su describeCollection
  nullo), PK `id` esplicito negli `output_fields` di search (l'SDK omette il PK con output_fields
  espliciti — la query lo include). Twin live su Milvus v2.6.22: 6/6 verde + 44/44 unit re-run +
  allowlist `transformIgnorePatterns` per uuid@13 (ESM-only via SDK→parquetjs→thrift, double-boundary
  pnpm) che rendeva il twin ineseguibile (mai runnato live nella fase: solo skip-arm). D-03
  ("l'integration twin lo prova su container reale") era l'unica difesa contro l'intera classe.
- Rientro i18n ×8 per le chiavi Milvus (UAT F1 di phase 223): il commit del provider (96dc5bbcf) aveva
  committato SOLO `en` — i 7 mirror locale (it/ru/de/es/fr/zh/pt) erano rimasti non-committed (verificato:
  worktree a HEAD = 7×10 chiavi `settings.vectordb.*` mancanti, fallback en). Commit dei mirror +
  `settings.vectordb` aggiunta ai namespaces di `i18n:check` (packages/frontend/package.json) — il gruppo
  ora è CI-enforced per drift futuro. (2026-10-07 `/gsd-verify-work 223`)
- MCP connection hard-delete 500 on PINNED connections (2026-10-07 quick
  20261007-mcp-pin-fk — closes pending todo `quick-mcp-delete-500`). The
  `ChatMCPPin.connection` FK is `onDelete: NoAction` and NEITHER delete path
  cleared the pins first: the generic DELETE route (and the marketplace
  uninstall) tripped P2003 (FK violation) on every pinned connection —
  surfaced as a blind 500 and the card stayed (mutation invalidation sat
  behind the error). The initial todo hypothesis (oauth cleanup cascade) was
  wrong: the revoke+wipe is best-effort fail-open by contract. Runtime fix
  (no migration): `chatMCPPin.deleteMany({ where: { connectionId } })` BEFORE
  the row delete in BOTH `routes/mcp.ts` Route 5 and `mcpUninstallService`
  — pins die WITH the connection (chats keep messages, lose only the pin
  rows of the removed tool source). +2 order-pinned server arms; the old
  "D-12 pins survive" test claim (which conflicted with the FK itself) is
  replaced by the cleanup pin.
- DLP audit history: the matched-text viewer on REQUEST-phase occurrences
  (2026-10-07 quick 20261007-dlp-history-shape — closes the v0.28 todo
  `quick-dlp-show-detected-text`). The dlpPlugin inlet/outlet wrote the raw
  scan shape (`{type, index, length, matchedText}`) into `dlp.input_match`
  and non-streaming `dlp.output_match` audit rows while DlpAuditPanel
  rendered only `match.text` — clicking "Mostra testo rilevato" on a blocked
  request occurrence showed an empty code box. The plugin now logs the
  UNIFORM `{type, text}` shape (the same shape the streaming-route
  `dlp.output_match`, the done-payload `dlp_matches` and the assistant
  `metadata.dlpMatches` already carry) and the panel falls back to
  `matchedText` for the immutable legacy rows; match items carrying no value
  under either key route to the type-only arm (never an empty snippet, never
  the silent no-details fallback). +2 server shape pins (inlet + outlet) and
  +2 panel pins (legacy-`matchedText` reveal, textless-item arm).
- Session-lock chain-tail re-arm fix — the connectors' `withSessionLock` and
  the MCP `withConnectionLock` now arm the NEW gate BEFORE awaiting the prior
  tail, and the finally deletes only an entry still holding the finisher's
  own gate (Broken Windows #36/#37, the 198 D-09 root cause). The old
  await-then-set order left a hole between the head's release+delete and the
  waiters' re-arms: with N piled-up burst bodies every waiter resumed from
  the same released gate and re-armed in FIFO microtask order — bodies ran
  CONCURRENTLY (4-body probe: peak concurrency 3) and the per-session D-10
  fresh-count trip was skipped (~2/3 of the telegram burst E2E runs). The
  minimal repair keeps the contract byte-compatible (same ordering, same
  error-doesn't-poison semantics, no new deps) and closes the concurrency
  hole deterministically; the gates' leak probe pins the self-heal. Pins:
  messageRouter.test withSessionLock (peak 1 + strict start/end alternation,
  4 overlapping same-key bodies) + mcpClient.test (same pin + map self-heal).
  The telegram burst E2E re-run on a fresh operator stack stays tracked on
  the still-open WINDOWS #36 row (the E2E-sprint residual batch).
- Uploads-list retries guarded against the running-leg double-dispatch
  (2026-10-06 quick 20261006-retry-inflight-guard). The user's ask's audit
  (per-file per-leg retry on failed AND non-failed items = present by
  design, D-01; the bulk retry strictly sequential — for-of awaits per
  file) found the ONE gap: a retry on an ALREADY-RUNNING leg was ungated
  both server-side (two collectors racing one source file: double holds,
  duplicated vectors) and in the UI (the buttons active during the run).
  Per-leg gate: the requested leg with a non-terminal derived status → 409
  {leg: "rag"|"kb"}; the other legs of the same body stay retryable (the
  mixed granularity); the gate precedes the MIME arms; the list's retry
  buttons disable while THEIR leg runs. +5 pins (uploads 121/121,
  PendingDocsPanel 24/24).
- OCR job preview: image|text correspondence broken across jobs (user
  report "il documento e il testo estratto non corrispondono" — the archive
  Lavori tab's preview shows the document on the left and the extracted
  text on the right). WITHIN one job the side-by-side is correct by
  construction (both panes bind to the SAME pageResults entry; the page
  image endpoint resolves that entry's imagePath; repair re-OCRs the
  stored PNG). ACROSS jobs the raw page files were FLAT and shared:
  raw_sources/page-NNNN.png|.md + concatenated.md keyed per-ARCHIVE only —
  a later job (another document of the same archive) overwrote an earlier
  job's page files, so the earlier job's preview rendered ANOTHER
  document's image beside its own (correct) text; the repair flow could
  re-OCR a foreign PNG and write that wrong text into the job's page
  result. Fix (forward-scoped, legacy paths stay readable): the OCR
  pipeline writes page files + the concatenated summary under the job's
  OWN dir (raw_sources/<jobId>/) — PDF loop, image branch, finalize and
  the repair rewrite — and the repair reads the STORED relative imagePath
  verbatim (basename-rebuild only for pre-fileorg entries); the orphan
  cleanup scans job-scoped dirs too (rm-recursive when the job row is
  gone). URL ingestion unaffected (content-hash-unique names). Pin: the
  image route serves REAL job-scoped bytes (ocr.test.ts).
- UserQuotaDialog reopen-hydration fix (user-reported: the unlimited/exempt
  switches and the recurring-reset anchor "don't survive" a reopen —
  SettingsUsers unmounts the dialog per open, and the open-effect hydrates
  arms): the effect re-loaded ONLY the token arm — the cost/storage
  unlimited switches reset to false and any re-save (the write is a
  FULL-BODY) silently CLEARED the stored cost/storage settings, and
  `resetAnchorDate: null` rode every blank re-save clearing the
  recurring-reset anchor. Now the read exposes the stored anchor (additive
  optional `resetAnchorDate` on QuotaUsage; `buildQuotaRead` emits it) and
  the dialog hydrates EVERY arm — switches (`source === "unlimited"`), the
  stored per-user overrides (€/GB; preset/tier sources stay blank per the
  "blank = inherit" copy) and the anchor (yyyy-mm-dd) — a reopen + save is
  IDEMPOTENT. Adjacent closed in the same dialog: the € arm was validated
  with the INTEGER token parser (parseLimit) with the token error copy —
  a stored 45.5€ override (which the new preselect surfaces) was
  client-rejected as "not a whole number of tokens"; the € arm rides its
  DECIMAL parser now (`parseEur` + `invalidCostEur` in the 8 locales), and
  the token-wall preselect honors its own comment (override-absent →
  blank — a preset-governed read no longer pins the resolved preset as a
  per-user override on re-save). Tests: quota routes anchor-read pin;
  quotaTiersUI reopen-hydration arms (flags + override + anchor preselect,
  idempotent re-save, decimal-€ round-trip, no preset pinning).
- Community widget freeze closed (server-side license gap over the 260826-ikk
  read-only list): the widgets router is now STRICTLY read-only on Community
  tier. `PUT /api/widgets/:id`, `DELETE /api/widgets/:id`, `PUT
  /:id/workspaces`, `PUT /:id/users` and `PUT /quotas` are license-gated
  (`requireFeature("widget_enabled")` → 402; `POST /` and the
  `/api/internal/widget` serving surface were already gated) — widgets
  created under an Enterprise license that then expired remain a historical
  READ-ONLY LIST (every GET stays open) with no management path; reactive
  revocation (SC-1) closes the writes the instant the license expires, no
  restart needed. The inline `widget_credits_editing` gate keeps covering
  license payloads where `widget_enabled=true` but credits editing is off.
  UI mirror: `/widgets/:id` and `/widgets/new` deep links bounce to the
  read-only list once the license info is LOADED with `widget_enabled` off
  (the gate reads `useLicenseInfo`, not `useFeature` — no redirect flash for
  an Enterprise hard-reload while the query is in flight).
  Tests: widgetCrud Community-freeze matrix (6 arms), the three
  migration/cache-bust widget suites flip the flag ON, WidgetDetailPage
  deep-link freeze (4 arms).
### Added
- Per-role visibility/modify lattice descends to EVERY settings sub-section
  (2026-10-06 quick "subsection-visibility-lattice" — owner request: "visible /
  not-visible and modifiable / not-modifiable per ALL sub-sections"). The
  219 tab-level lattice (rows visible + canModify on the 6 canonical keys,
  deny-wins, subtract-only modify) now covers the 36 SETTINGS_SUBSECTION keys
  (34 <SubSection> mounts + the team/appearance voices):
  - SHARED: `SETTINGS_SUBSECTION_PERMISSIONS` (the per-sub permission-OR
    fallback mirroring verbatim the hard-coded show={has(...)} gates it
    replaces — zero behavior change without rows) +
    `SETTINGS_SUBSECTION_PARENT` (the 34→tab grouping) +
    `SETTINGS_SUBSECTION_MODIFY_DOMAIN` (the readOnly mount's argument
    verbatim — llmEmbedding sits on the llm tab but its write-gate is the
    ADVANCED resolution; no-domain subs = self-service always-modifiable
    when shown) + `SETTINGS_SUBSECTION_KEYS`.
  - RESOLVER: resolveRoleSections (the role editor view: row wins,
    default=true, per-sub modify = row ∩ the DOMAIN's write-fallback,
    parentTab tagged per entry; unknown keys stay inert, the canonical loop
    iterates) + resolveUserSections (the enforcement: three-layer subs —
    row-true REVEALS, row-false hides, no-row = the permission fallback; the
    parent tab gating (a hidden tab hides all its subs); deny-wins
    per-sub modify (the SHARED sectionVisibilities ledger) ∩ the domain's
    modify truth + the admin bypass; the fail-closed identity miss covers
    the new arrays) → the response widens additively with
    settingsSubSections + settingsSubSectionModify (GET /me/menu-sections
    rides it free).
  - ROUTES: PUT /api/roles/:roleId/visibility rejects unknown section keys
    with 400 { unknownKeys } (a typo'd key would land silent-inert — the
    resolvers iterate the canonical lists only).
  - FRONTEND: the ONE seam (useSettingsSubsectionResolver — subShow +
    subModify) resolves everything: the 34 SubSection mounts (show= the
    resolved; readOnly= the resolved modify where the mount carried
    readOnly — the no-readOnly self-service arm unchanged), the settings
    menu voices (menu/page PARITY — including the stale users-voice fix:
    it was admin:users-only while the mount carried the agency arm), the
    SectionPage deep-link arm (a hidden sub-section renders nothing), and
    the SettingsRoles visibility editor: the 36 sub-rows GROUPED under
    their parent tab (indented, same toggles, the override badge) — the
    save rides the existing all-rows contract.
  - TEST ISOLATION fixes found by the battery: useArchives.test +
    EventLogPanel.test leaked `global.fetch` into the worker (never
    restored) — the ChatPanel.newChat suite broke only when jest's
    size-heuristic reordering put those files before it (two consecutive
    full batteries stable after the save/restore idiom).
  - No migration (the section_keys table accepted free 1-100 keys — the
    unknown-key rows stay inert); no i18n keys (the editor reuses the
    section keys + the existing labels). Full batteries: frontend 174/174
    (1514) ×2 consecutive; server 356/356 (5175); shared 28/28 (867);
    types + eslint + the changelog/version checks green.
- PDF magic-byte sniff in the collector parser — text-like files (.txt/.md/
  .csv) whose first 1024 bytes carry the PDF header are re-routed to parsePdf
  (AI-ACT.txt incident, 2026-10-01): a PDF saved as .txt used to be read as
  raw UTF-8 — the FlateDecode body degraded to U+FFFD garbage while only the
  uncompressed PDF internals survived, and the vector index ended up with
  3321 metadata/structure chunks and ZERO extractable text. False positives
  degrade gracefully (the PDF parse failure falls back to the text parser,
  never a failed ingest); parsed.metadata.routedAsPdf surfaces the reroute.
- Widget credits editing is ADMIN-ONLY end-to-end (quick 261006-scn) —
  WOWN-01's owner-grant PUT would have written the credits field through the
  Phase-212 lead-access sub-gate (a field the owner UI never renders):
  server CREATE/PUT now 403 for non-admin credits writes (fail-loud before
  the 402 license arm; a credits:null PUT is an un-edit, not a write), the
  credits tab/panel render for admins only and the deep-link clamps to
  settings. + WIDGET-03 desync: shouldShowContactOptions counts a WARNING-only
  blob as configured (schema/predicate parity).
- The users-table READ arm no longer renders a duplicated Created date under
  the Quota column (2026-10-06 quick colquota-doppia-created). The read-only
  arm rendered its `createdAt` cell twice (colQuota + colCreated position) —
  the QuotaUsageCell existed only in the edit arm, so every non-editing view
  was misaligned with its headers (invisible to the pins: no test exercised
  the read-arm columns). The colQuota cell now mirrors the edit arm for
  ADMINS (quota cell + Manage dialog) and renders a muted dash for the
  Phase 213 read-only audience (agencies — the dialog's payload always
  carries admin-only fields, guaranteed 403 on save; sponsor quota
  management stays in the Team tab editor, storage-only subset rule).
  +2 locale-agnostic pins (admin: 2 quota-cells, Created ×1 per row;
  agency: 0 quota-cells, 2 dashes). Frontend 174/174 (1512).
- Storage quota GAPS closed — the per-user GB cap became REAL end-to-end
  (2026-10-06 quick "users-badge storage gap-close", GAP-1+GAP-2 owner-confirmed).
  The audit found the D-13 machinery sound (resolve chain per-user > install
  preset > unlimited; drafts-uploader byte accounting; in-tx race guard on the
  staging path; the 409 family + bands) but DE-FANGED:
  - GAP-1 — the DIRECT upload seam (`POST /api/documents/upload`: chat-attach
    + direct uploads) consulted ONLY the SaaS enforcer and created NO draft
    row: quota-limited users bypassed the cap by attaching in chat, and the
    bytes fell to the org bucket (uncounted per-user forever). Fix: the route
    now runs the pre-check fail-early (before the cost hold — a breach never
    opens a hold) AND the IN-TX re-check inside the create transaction
    (T-207-07 race-guard parity: parallel direct uploads cannot double-spend
    the same remaining bytes), and CREATES the durable attribution draft
    (parseStatus done + ragJobId=doc + horizon expiry — reaper-invisible,
    pending-list-invisible, D-13 chain wired for the document's lifetime).
  - The accounting DROPPED every document after the stage retention
    (QUOTA_STORAGE_GB_DEFAULT-era `upload_draft_retention_days`, 30d default):
    the done drafts kept the stage expiry and the D-13 filter (`expiresAt > now`)
    evicted them from the user's usage — the cap was a rolling ~30-day window.
    Fix: `STORAGE_ATTRIBUTION_HORIZON_DAYS` (quotaService, 100y) + the
    done-persist branch (uploadDraftService) renews `expiresAt` — durable
    attribution for staging uploads too; abandoned/failed drafts still reaped
    (their bytes honestly leave the gauge).
  - GAP-2 — the agency can now set the STORAGE quota of its OWN sponsored
    sub-users: `PUT /api/quota/:userId` gains the SPONSOR arm
    (requirePermission "agency:users:manage" keeps the admin bypass; the 219
    team section-modify gate applies in-handler on the non-admin arm) with
    the SUBSET RULE (validateGrantSet philosophy): the sub's cap never
    exceeds the SPONSOR's own effective limit, unlimited only for an
    unlimited sponsor (no infinity delegation), clearing (→ preset) rejected
    for a bounded sponsor (the admin's lever), cost/token/anchor fields
    admin-only (key-presence enforced, fields named on 403); foreign ids →
    the non-enumerating 404. Schema: `updateQuotaInputSchema` fields relaxed
    to OPTIONAL (storage-only payloads legal; the refine requires at least
    one quota field) + the route write arms are KEY-PRESENCE-aware (the
    admin dialog always sends the full body — byte-identical; a
    storage-only save never clears the cost columns implicitly).
  - UI: the agency team panel (SettingsAgencyUsers) gains a per-row storage
    quota editor (used/limit line, GB input, unlimited checkbox disabled for
    a bounded sponsor, self-limit hint via GET /api/quota/me); i18n ×8.
  - The user-delete ownership transfer now ALSO moves the drafts' uploadedBy
    (the transferred artifacts keep their storage COST attributed to the
    inheriting admin — otherwise the cascade dropped them into the org
    bucket).
  Tests: shared quotaSchema +2 (storage-only accepted / all-blank rejected);
  quotaRoutes +4 sponsor pins (admin-only-fields 403 / foreign 404 /
  own-sub 200 storage-only write / exceeding + bounded-sponsor 403s) and the
  admin 200 write pin updated to the presence-aware arms;
  documentIdor +50 (attachment-status IDOR suite);
  uploads.test done-persist pins carry the horizon;
  mockPrisma: uploadDraft safe defaults (findMany [] + aggregate sum-null),
  the transfer arms + $transaction executes interactive/arrays forms
  (suites with specific $transaction pins override). Full batteries: frontend
  174/174 (1509), server 356 suites / 5161 tests (the naming-suite failures
  belong to the PARALLEL quick 261006-s8v naming WIP — unowned here) · tsc ×3
  · i18n parity ×8 · changelog + version checks green.
- The system service account no longer pollutes the user-management surfaces
  (2026-10-06 quick "widget-service badge"). `widget-service` (the seed's
  api-key seam identity — ZERO roles, no interactive login) showed as a plain
  "user"-badged row in the users list: the getPrimaryRole fallback (`roles[0]?.name
  || "user"`) LIED about the role, and interactive grant pickers offered the
  seam identity for workspace access. Two-layer fix: `GET /api/auth/users`
  EXCLUDES the seeded account (single where literal — the Phase 213 D-10
  scope arm NOT-split: never two where keys, a duplicate key would silently
  overwrite the scoped arm = a visibility leak); the display policy only —
  the row/data stay untouched (the widget path resolves the account via
  apiKeyMiddleware, never this endpoint). The roleless-badge arm is now
  honest regardless: rows with zero roles render the muted italic
  `settings.users.noRole` badge (8 locales) instead of the fabricated "user".
  Pin updates: usersVisibilityRoutes admin/agency/self arg pins now carry the
  merged where; SettingsUsers +1 row-scoped pin (within()). Frontend 174/174
  (1509); server 356/356; changelog + version checks green.
- Users management badge drift + role-permission audit (2026-10-06 quick
  "user-role-badge-drift"). The `user` user displayed the ADMIN badge: the live
  install's `user` role carried 3 `admin:*` permission links OUTSIDE its
  `DEFAULT_USER_ROLE` set (19 vs 16 — manual drift, unattributable: the Roles
  CRUD permission-replace was the only role mutation with NO event-log row).
  With `admin:settings` in the effective set, `isAdmin()` (the T-206-02
  landmine: keyed on admin:settings) graded EVERY user of that role as admin —
  every future registration would have been an admin. Data fix executed on the
  live DB (the 3 links deleted → role = 16, byte-identical to the constant;
  post-fix audit: admin 45 / user 16 / Utente Cloud 10 / Web Agency 20 — all ≡
  DEFAULT_ROLES). Guard: `PUT /api/roles/:roleId` now emits the
  `role.permissions.updated` audit event (actor + count + the granted
  `adminPermissionNames[]` — drift attribution for exactly this class of
  accidental grant); 2 pins in roles.test.ts (audit call shape + the
  admin:*-names metadata contract). User inventory verified: 4/4 users =
  the frontend list; nothing to delete. NOTE for the running docker stack: the
  DB fix is LIVE (data-side); the audit-log guard needs a server-image rebuild
  (`docker compose build server`).
- User management can DELETE users now, with an AlertDialog confirmation
  (2026-10-06 "users-delete"). The user-management panel had NO delete arm:
  the API existed (`DELETE /api/users/:id`, admin-only, self-delete 400,
  personal-chain cleanup WR-02) but was unreachable from the UI and — worse —
  hard-failed (FK restrict 500) for any NON-pristine target: whoever authored
  projects/archives/archive-pages/widgets/html-snippets/chat-connectors/OCR-
  import-synthesis-wikiedit jobs/backup destinations got `prisma.user.delete`
  blocked by the restrict FKs (exactly the e2e agency test users that needed
  cleanup). Two-layer fix:
  - Server (`routes/users.ts`): the delete route now runs an OWNERSHIP-TRANSFER
    phase — the acting admin INHERITS authorship of every non-personal work
    artifact (11 `updateMany` arms; personal projects remain delete-only per
    D-08; roles/accesses/keys/quotas/sponsorships cascade; event_logs keeps
    its SET-NULL actor). A `user.deleted` audit event rides the event log
    (user + transferredTo). MIGRATION_SAFETY.md contract honored: never wipe,
    transfer + audit. New `usersDelete.test.ts` (3 pins: self-400 /
    transfer-arms-200+audit / P2025-404) + the WR-02 order suite updated with
    the transfer delegates (order-relative pins unchanged).
  - Frontend (`SettingsUsers.tsx`): an "Elimina" destructive action per row
    (admin-only column, HIDDEN on the current admin's own row) opening the
    standard AlertDialog confirmation (WorkspaceRow D-01 idiom) whose body
    states the username, the transfer semantics and the irreversible cleanup;
    confirm → `apiDelete` → row dropped + success toast; failure → error
    toast and the row stays. Full i18n (8 locales): deleteButton /
    deleteTitle / deleteBody ({{username}}) / deleteConfirm / deleteSuccess /
    deleteFailed. `SettingsUsers.test.tsx` +4 pins (confirm flow + row drop ±
    cancel-no-call ± me.id self-guard ± failure-keeps-row).
- The "Web Agency" role is now SEEDED (Phase 206 seed contract fix, 2026-10-06
  "agency-seed"). Audit request: verify web-agency users can manage their
  sub-users autonomously and can only delegate permissions ⊆ their own
  effective set. Verdict: the lattice was COMPLETE and heavily pinned —
  `/api/agency` CRUD rides `requirePermission("agency:users:manage")`
  (deliberately NOT requireAdmin — autonomy by design), `validateGrantSet`
  enforces grants ⊆ (sponsor effective ∖ DELEGATION_DENYLIST) with a
  non-enumerating 403, `GET /api/agency/delegatable-permissions` is the
  server-derived picker source (client never computes the lattice), and the
  escalation matrix (subset ok / admin:* denied even-if-possessed /
  agency:users:manage denied even-if-possessed / non-possessed denied /
  foreign sub-user 404 / ceiling fail-closed / D-03 no third level
  / section-modify gate) is pinned in agencyLattice+agencyRoutes
  (35 tests green). THE GAP: `seed_rbac()` created only `admin` + `user` —
  a fresh install had NO "Web Agency" role to assign (and no "Utente Cloud"
  landing role), violating the DEFAULT_ROLES constants' contract line
  ("These are seeded on first boot via prisma/seed.ts") and making the whole
  delegation machinery unreachable out of the box (manual role build via the
  Roles CRUD was required). seed.ts now creates both roles idempotently
  (ON CONFLICT DO NOTHING) + links their permission sets (mirrored inline per
  the KEEP-IN-SYNC discipline, index-checked against PERMISSION_NAMES) —
  `seedMenuSections` then picks up their DEFAULT_ROLE_MENU_SECTIONS entries
  for free (the keys already existed; the sections were skipped with a
  warning while the roles were absent). Existing installs re-run the seed
  harmlessly (idempotent); roles/links backfill without touching
  user_role assignments.
- Sharing a workspace defaults the role to **editor**, not viewer (2026-10-05
  "viewer-default"). The reported symptom — "as a granted user I cannot create
  new chats or write in existing chats of the granted workspace" — traced (via
  a new 4-pin integration probe, `granteeChatWriteAccess.test.ts`) to the grant
  ROLE, not the gates: with `WORKSPACE_ROLE_ENFORCEMENT=true` an editor
  WorkspaceAccess row passes GET /chats (200) AND POST /chat (200) server-side;
  a VIEWER row passes the read arm and is graded 403 on the write arm BY DESIGN,
  and a revoker-no-row grantee gets the non-enumerating 404 (SC-4). BOTH grant
  surfaces (the owner share dialog `WorkspaceAccessDialog` and the Settings
  panel `SettingsWorkspaceAccess`) preselected **viewer** for the single AND
  bulk role selects — an admin who granted without switching the dropdown
  produced read-only grants. The UI default also contradicted the schema-layer
  intent: the Phase 189 D-12 migration comment pins legacy-row backfill to
  editor ("NOT the spec's viewer suggestion"). Both surfaces now default to
  editor (single + bulk); the role WIRING pins (a test that explicitly picks
  viewer then asserts viewer flows through) are untouched. Note: users granted
  BEFORE this fix keep their persisted role — re-grant (upsert role) re-grades.
- "Summarize the attached file" no longer lies with the canned no-results
  sentence (attached-file-before-ingest gap-close, 2026-10-05). Attaching a
  file in chat uploads it through the ASYNC ingest pipeline; the message asks
  a beat later, the document still has ZERO chunks, so the per-route
  `attachedDocumentId` resolution (both chat arms in chat.ts) injected
  NOTHING: the agent fell back to `rag_search`, the fresh document was not in
  the vector store yet, and buildSystemPrompt's rule 3 answered with the canned
  "Non ho trovato informazioni su questo argomento nei documenti del workspace.
  Verifica che i file pertinenti siano stati caricati e indicizzati." — a false
  claim (the workspace may be full; only the fresh attachment is not ready).
  Both resolution sites now detect the zero-chunk arm and inject a truthful
  notice instead (`buildAttachmentNoticeChunk(new utils/attachmentNotice.ts)`):
  the orchestrator's non-empty-ragContext arm strips `rag_search`, so the
  model answers from the notice — "still processing, try again in a few
  moments" (pending/processing) or "processing failed/cancelled, re-upload"
  — and the notice explicitly forbids the canned no-results sentence. Status-
  and progress-aware (0-100 collector progress surfaces only when > 0);
  DLP rag-context scan rides the notice unchanged. 5 unit pins on the helper
  (pending/processing/failed/cancelled arms + anti-rule-3 instruction).
  Frontend follow-up — the attachment-chip **ingest waiter**: the chip polls
  the new `GET /api/documents/:id/attachment-status` endpoint (metadata IDOR
  tri-check, `{ name, status, progress }` projection, no chunks) every 1.5s,
  shows a spinner + `%` progress while ingesting, HOLDS the send gate (`canSend`
  + Enter path via `attachmentPending`) until "completed", and drops the
  attachment with a toast on `failed`/`cancelled` (404 → silent drop;
  transient network errors keep polling — a server hiccup must not nuke a
  healthy ingest). The gate is client-side politeness: the server notice
  stays the honest backstop for stale tabs. 4 endpoint pins in
  documentIdor.test.ts (access-user projection + D-04 admin arms);
  2 ChatInputArea pins (pending disables send + progress chip; completed
  re-enables).
- Settings → "Accesso ai workspace" grant rows show the user's name again
  (Q6-fast settings parity, 2026-10-05). The workspace-access dialog fixed this
  exact defect (username → id fallback chain) but the Settings panel kept the
  PRE-Q6 chain `user ? displayName(user) : userId` — and the D-15 wire never
  sends an embedded `user` object (T-189-11), so every expanded panel row fell
  back to the raw UUID. The panel now mirrors the dialog chain (embedded user
  legacy shape → `grant.username` → id) and its suite pins the real wire shape:
  the static mock dropped the never-sent `user` field, a new test asserts the
  username renders and the UUID never does (+1 test).
- Shared-workspace entry point: the Workspaces page rows now OPEN (2026-10-05
  "open-row"). A workspace-level grantee (viewer/editor WITHOUT project access)
  could never reach the granted workspace in the chat UI: the sidebar selectors
  are project-first — the project dropdown rides `GET /api/projects` (lists only
  creator-owned / ProjectAccess projects, no workspace-grant arm) and the
  workspace dropdown is `disabled` until a project is selected, filtered by
  `projectId === selectedProjectId` — while the Workspaces page listed the
  shared workspace (the `GET /api/workspaces` OR-filter includes the grant arm
  `accessGrants.some(userId)`) but its rows were manage-only, with no way to
  enter. `WorkspaceRow` gains an "Open" action (first in the actions column,
  rendered for EVERY listed row — list membership implies at least viewer per
  the server OR-filter; the client gate is UX-only, chat routes re-gate
  server-side per request) that mounts the workspace through ChatContext
  (`setWorkspaceId(id)` + navigate("/") — persists `lastWorkspaceId`, so the
  boot restore re-enters the context on reload without the selectors). A
  mirror effect in App keeps the sidebar dropdowns coherent when the active
  workspace changes outside the selectors — ONLY when the parent project is in
  the user's project list; the chat surface is driven by `currentWorkspaceId`
  alone. The sidebar selectors gain a static **"Shared with me"** entry
  (sentinel `__shared__` in the PROJECT dropdown, rendered only when the share
  set is non-empty): with a selected project the workspace list scopes to that
  project as before; picking the sentinel (or an empty selection at boot) has
  the workspace dropdown list the project-invisible set (all OR-filter-
  reachable workspaces whose parent project is missing from `GET /api/projects`)
  — the workspace-only grantee's share list, previously unreachable because the
  control required a project first AND Radix Select cannot clear a concrete
  project id once picked (one-way dead-end; the named entry is the
  always-clickable path back). The placeholder is content-driven via the shared
  `workspaceSelectPlaceholderKey` helper in `sidebar/navModel.tsx` (stale
  empty sentinel from a revoked share degrades to the generic wording instead
  of an enabled-empty shared scope; `workspaceSelectDisabled` gates the
  `AppNavOverlay` mounts — the inline `AppSidebarNav` renders on host items
  alone). i18n keys `workspace.open` + `sidebar.selectSharedWorkspace` +
  `sidebar.sharedProjects` added to all 8 locales — parity green. New pins:
  viewer rows show Open and never delete/edit, absent `onOpen` renders no
  control, the page-level ride-along pin asserts the `lastWorkspaceId`
  localStorage write via the real ChatProvider (WorkspacesPage), the shared
  arm renders from host items without a project and hides when empty
  (AppSidebarNav), sentinel selection shows the shared placeholder while a
  stale sentinel degrades, and the overlay gating matrix pins
  enabled/disabled per arm + placeholder on desktop and mobile (AppNavOverlay).
- Workspace "Accesso" dialog (the sidebar top button) no longer overflows
  its own border (2026-10-05). Every full-width block escaped past the
  rounded dialog border: ui-kit `DialogContent` is `grid` with NO explicit
  `grid-template-columns`, so children sat on ONE implicit `auto` track that
  grows to the largest item's min-content contribution — a grant row whose
  name is an unbreakable 36-char UUID username contributed 503–549px against
  the 488px content box (`sm:max-w-[520px]`), widening the track and
  STRETCHING every full-width item (title, selects row, checkbox list,
  grant `<li>`s) past the border. Two-layered fix: the ui-kit base now pins
  one explicit zero-min column (`grid-cols-[minmax(0,1fr)]` — the whole
  Dialog family shrinks items to the capped content box instead of pushing
  the track out, app-wide) and the dialog site adds `break-words` to the
  interpolated title + `flex-wrap` to the grant/bulk rows and each grant
  `<li>` (nowrap ui Buttons wrap to their own line under ~360px viewports).
  Playwright-verified: zero overflow 380→1280px (grant names truncate with
  ellipsis as designed, nothing crosses the border); new
  `WorkspaceAccessDialog.test.tsx` pins both layers — 174 suites / 1487
  frontend tests green (+1 suite, +4 tests).
- "Accesso" grant rows show the user's NAME again (Q6 fast follow-up,
  2026-10-05). The D-15 server response carries `{userId, username}` but NOT
  an embedded user object (dropped with T-189-11 to stop leaking
  emails/roles metadata), while the dialog rendered the name ONLY from that
  dead optional `user` field — every assigned-user row fell back to the raw
  UUID id. Grant rows now resolve embedded user (legacy shape) →
  `username` → id; `WorkspaceAccessGrant` gains the `username` the wire
  actually sends. New pin: username rendered / id never leaked / legacy
  username-null rows keep the id fallback (+1 test).
- Settings deep link restored (2026-10-05). A full page load of
  `/settings` (bookmark, sidebar entry, legacy nav items) had stopped
  opening the settings dialog since the R-5 "settings as dialog" revision:
  at first commit the auth queries were still in flight (`user = null`) and
  the close-on-logout effect — declared after the opener in the same
  component — re-closed it in the same batch (open-then-cancel), and the
  post-load pathname was already normalized so nothing re-opened. Soft
  navigation (user menu) was unaffected. The opener now trips only on a
  LOADED session and the normalize preserves the query string, so `?tab=`
  deep links survive the dialog mount; `?tab=` bookmarks also ENTER the
  target section now (the same arm a rail click gives: the group page opens
  and the voice marks `data-active`). `e2e/settings-left-menu-nav.spec.ts`
  is green again.
- Also verified not-a-bug: `POST/DELETE /api/system/settings/branding/icon`
  are the ENTERPRISE plugin's routes (`simmetric-enterprise/brandingRoutes`,
  Phase 145, `mountProtected` + `adminLicense("white_label")`) — the
  community build answers 404 and the UI degrades with the documented
  upgrade toast by design (D-12 grep guard `whiteLabelExtractionGuard`); EE
  battery 37 suites / 737 tests green, community guard green.
- Settings panel no longer logs out non-admin users who open it. The
  settings router was gated end-to-end with `requireAdmin` (the
  `admin:settings` permission) while the per-role settings **visibility**
  lattice (`SETTINGS_TAB_PERMISSIONS` / `RoleSectionVisibility`) still
  rendered sections — Profile, Appearance, LLM Providers, Advanced — to
  ordinary users. Opening the panel (or a section) made `SettingsPage`'s
  shell fetch `GET /api/system/settings`, receive **403**, and the page
  conflated 403 with 401: it showed "Session expired. Please log in
  again.", then wiped the token and redirected to /login 3 seconds later —
  destroying an entirely valid session on a mere permission gap.
  Two-part fix (2026-10-04 "settings-panel logout"):
  - Server: `GET /api/system/settings` is now **permission-aware**. Admins
    (`admin:settings` holders) keep the full console payload byte-identical
    to before; every other authenticated user receives only the
    `NON_ADMIN_SETTINGS_READ_KEYS` subset (shared) — the non-sensitive keys
    consumed by non-admin-reachable surfaces (BRANDING_* for the
    Appearance tab / app header, `ALLOW_NON_ADMIN_UPLOAD` for the uploads
    page) — each entry `readOnly: true` (anti-mismatch rule: never render a
    form the server would 403). Secrets (`SMTP_PASS`, `LLM_API_KEY`,
    `JWT_SECRET`, `DATABASE_URL`, `VECTOR_DB_API_KEY`, ...) can never reach
    a non-admin response. The org-scoped view (`?organizationId=`) and all
    write routes (`PUT /`, `POST /mail-test`) stay admin-only
    (fail-closed).
  - Frontend: only a **401** (authentication failure) destroys the session
    — in `SettingsPage`'s 3-second redirect arm and in `App.tsx`'s
    `useMe` error arm. A **403** now renders a distinct "You don't have
    permission to view these settings." banner (`settings.errorNoPermission`,
    all 8 locales) and the session survives.
- Collector ingestion: files uploaded with a text-like extension (`.txt`
  `.md` `.csv`) but carrying PDF magic bytes are no longer indexed as raw
  UTF-8 (2026-10-01 AI-ACT.txt incident). Reading a renames-PDF as text
  fed the vector index only with uncompressed PDF internals (Info
  dictionary, XMP metadata, object dictionaries, structure elements) —
  3321 chunks, zero of normative text — while the body inside
  FlateDecode-compressed streams degraded to U+FFFD garbage. `parseFile`
  now sniffs the `%PDF-` header (first 1024 bytes, ISO 32000-leading-junk
  window) on text-declared files and routes to the PDF parser; the chunk
  metadata gains a `routedAsPdf` stamp and a false-positive sniff (a text
  file merely mentioning "%PDF-" early) falls back to the text parser
  instead of failing the ingest.

## [v0.28.1] — 2026-10-02

### Added
- Connectors: existing connectors can now be EDITED from the admin UI
  (Q1-quick) — the pre-existing `PUT /api/connectors/:id` arm is finally
  surfaced: the card overflow menu gains **Edit** (first item), opening a
  pre-filled dialog for the mutable surface (name, knowledge-archive binding,
  welcome/fallback messages, fallback locale, rate limit + daily session
  limit — empty clears to null, `0` = the router's UNLIMITED sentinel).
  `isEnabled` stays on the card Switch, Telegram `pollMode` on the webhook
  buttons, and platform/botToken/workspace remain immutable by schema. The
  PUT arm also gains the `chat_connector.updated` audit event (parity with
  the DELETE arm, D-21).
- **Phase 221 (INSTLIC)** — the instance-license paste slot (no-.env
  enterprise upgrade): a new admin surface `GET/PUT/DELETE
  /api/license/instance` (requireAdmin + tenant middleware; per-route
  stacking keeps GET /info and /diagnose untouched) plus the Settings →
  Security → **License** panel. The paste verifies an unclaimed
  ENTERPRISE-tier RS256 JWT probe-first (a rejected key never persists:
  closed-enum `{ error, reason }` — invalid / expired / plugin_bound /
  community_tier), stores ONLY AES-256-GCM ciphertext in SystemConfig (key
  `INSTANCE_LICENSE` — the SMTP_PASS write-seam discipline), invalidates the
  D-07 Redis config cache, and applies to the RUNNING instance via the SAME
  resolver the boot step runs (setCachedLicense — the loader-injected limit
  overrides survive; boolean flags go live immediately; clearing the paste
  reverts to the next-boot state with boot parity). Precedence, boot and
  runtime identical: slot → verified plugin row → ENV `LICENSE_KEY` →
  Community. Bulk `PUT /api/system/settings` rejects the key (the
  chat-retention dedicated-write-route doctrine) and the settings listing
  never exposes the ciphertext.
- **Phase 219 (SETP-01/02)** — per-role *view + modify* flags for every
  Settings section: additive `RoleSectionVisibility.canModify` (subtracts from
  the `SETTINGS_SECTION_MODIFY_PERMISSIONS` fallback — never grants,
  `admin:settings` terminal), `settingsModify` in `GET /api/roles/me/menu-sections`,
  server gate on section mutations returning `403 { error, section }`
  (`/api/providers` mutations → `llm`; `POST /api/agency/users` → `team`),
  read-only client rendering of viewable-but-not-modifiable sections, and a
  **Modify** column in the role visibility editor (`PUT /api/roles/:id/visibility`
  accepts `canModify` per entry — leave-as-is when absent).

### Fixed
- Sidebar delete-confirmation dialogs no longer overflow (Q5-quick): the
  chat/folder delete confirms were `w-80` boxes whose ui-kit Button is
  `whitespace-nowrap shrink-0` BY DESIGN — the long localized folder-action
  labels ("Mantieni N chat…" / "Elimina N chat permanentemente") escaped the
  box horizontally, and long interpolated folder names overflowed the
  title. The boxes are now `w-[22rem] max-w-[calc(100vw_-_2rem)]` (wider +
  viewport-capped), the button rows `flex-wrap`, the two long action labels
  override the nowrap (`whitespace-normal text-left`), and interpolated
  titles/texts carry `break-words`. The chat-delete dialog's three missing
  i18n keys (`sidebar.deleteChat` / `.deleteChatConfirm` / `.deleteChatButton`)
  shipped in all 8 locales — the Italian UI no longer shows the English
  inline fallbacks there.
  Q5 follow-up: the first cap never compiled — `calc(100vw-2rem)` inside an
  arbitrary value is INVALID CSS (Tailwind requires the underscore idiom
  `calc(100vw_-_2rem)` for spaces around operators) and the rule was
  silently never emitted, leaving the 352px box uncapped on narrow viewports.
  The corrected utility ships in the built CSS (`max-width:calc(100vw - 2rem)`
  verified in the dist bundle).
- Model resolution: chat turns no longer land on the hardcoded `qwen2.5:3b`
  default when no explicit pin exists (Q4-quick — the four-chats incident's
  root cause: fresh chats served a small local model instead of the
  workspace default, taking 34-98s per turn). Two fixes:
  (1) the `Chat.model` and `WorkspaceAgentConfig.model` schema defaults
  changed from `"qwen2.5:3b"` to the `""` sentinel (additive migration —
  `ALTER COLUMN … SET DEFAULT`, existing rows untouched): the falsy chain
  (`model || chat.model || undefined`, orchestrator:388/1059) now falls
  through to the workspace agent-config chain exactly like the existing
  `"default"` sibling sentinel; (2) the per-workspace localStorage model
  preference is now EXPLICIT-ONLY — palette picks write `explicit: true`,
  the reseed auto-re-persist is gone (a chain-resolved default is not a user
  choice and must not become sticky), and legacy marker-less values are
  cleaned up once and never used as candidates. A stale pref (e.g.
  `qwen2.5:3b`, still valid-but-slow in the registry) can no longer shadow
  the workspace default on every new chat.
- Chat: "one message opens N chats" — the client adopted the server chatId
  only on the SSE `done` event (up to ~90s later on tool-heavy turns), so a
  user retry inside that window re-sent chatId-less and the server created a
  NEW chat per retry, while the in-flight turn completed in background as an
  orphan row (Q3-quick). The stream route now emits an additive `chat` event
  carrying the chatId at turn START (before any token); the client adopts it
  immediately (guarded + idempotent — a send that already carries a chatId
  never re-adopts) and refreshes the sidebar at once. Retries now land in
  the SAME chat. Byte-identical for pre-Q3 clients (unknown SSE events are
  ignored).
- Memory recall: a (user, workspace) pair with ZERO stored memories now
  skips the entire pre-LLM recall hook (Q2-quick) — one indexed Postgres
  count (`@@index([userId, workspaceId])`) gates the hook before any work:
  no query embedding, no collector round-trip, and no more per-turn
  `[vector-store] Table "ws_user_memory_…" not found` warn from a LanceDB
  table that legitimately doesn't exist until the FIRST memory write
  (vectorStore's `ensureTable` creates on first ingest; the search arm fails
  open to []). A DB hiccup in the count fails OPEN to the pre-gate recall
  (the hook's best-effort contract — never block chat).
- shared: the `FEATURE_FLAGS` regression guard was left behind by the
  connectors EE-move (quick 260930-l4q) — pin bumped 12 → 13 for
  `connectors_enabled`.

### Fixed
- Backup/restore: a dry-run or restore failing with "Unable to decrypt
  (no key in chain matched)" (destination credentials written under a
  previous `ENCRYPTION_KEY`) now returns a guided error naming the cause,
  the recovery levers (`LEGACY_PREVIOUS_ENCRYPTION_KEYS` / previous
  `ENCRYPTION_KEY`, then restart), the number of keys tried, and the
  `docs/ENCRYPTION_KEY_ROTATION.md` runbook — which gained a Docker
  "Backup restore dry-run fails" recovery section. Only the key-chain
  length is disclosed, never key material.

- **Phase 220 (SPLIT-01/02)** — repo-split coherence: `docs/REPO_BOUNDARIES.md`
  (4-repo module→repo audit matrix with the 7-criteria classification doctrine
  and by-design exceptions) + the **repo boundary gate**:
  `scripts/repo-boundary-check.cjs` (allowlist-enforced grep gate — the core
  must not reference the private plugin packages outside the two loader seams
  and documented contract sites) + self-test `scripts/repo-boundary-check.test.cjs`
  + CI job `repo-boundary-check` wired into `build.needs`

## [v0.28] — 2026-09-30 — Visibilità Multi-Utente & Quota a Costo

Milestone v0.28 (tags per .planning/MILESTONES.md) — phases 213–218,
21 requirements: the multi-user visibility lattice + the cost-based quota
engine. (The closing phases 219–220 are documented in [v0.28.1] above.)

### Added
- The `visibilityScopeService` primitive (VIS-07): a user's visible set = self ∪
  own sub-users for non-admins, whole-org for the admin (terminal) — exposed
  through the PluginContext IoC seam and adopted by the users list and detail
  routes, with foreign ids denied 404 non-enumerating.
- Event log per-user scoping (VIS-01..03): the new `eventlog:read` permission
  (43rd, Web Agency default, boot-additive seeding) opens the events surface and
  its Security-tab sub-sections to agencies via OR-gates (admin view
  byte-identical): events filtered by the generating user (server-fed
  generato-da picker + /visible-users autocomplete), whitelist-driven sortable
  columns (server-side ordering, never input interpolation), foreign-event and
  foreign-user reads denied 404 non-enumerating; EventLogPanel's sort/export and
  export-inherited filter params ride the server contract.
- Analytics scoping (VIS-04/05): `analytics:read` (44th permission) replaces the
  requireAdmin monolith on `/api/system/analytics` — every query on the five
  dashboard endpoints (findMany AND raw groupBy aggregates) AND-merges the
  explicit visibleSet arm; widget analytics follows the same scoping keyed on
  widget OWNERSHIP (createdBy ∈ visibleSet) through a single visibleWidgetIds
  projection; a reusable SC-3 grep-gate locks every analytics aggregate behind
  its visibleSet marker in CI.
- Documents, wiki, archives, workspaces, chats, projects, uploads and drafts
  join the lattice (VIS-06): all list/create/grant surfaces widen with a
  creator-in-visibleSet OR-arm (admin arms byte-invariant), every inline
  tri-check replica follows suit, and all foreign-resource denials flip from
  403 to the surfaces' own 404 non-enumerating shapes; archives gain their
  first per-user scope (list/detail through a service visibleUserIds param,
  mutations gated before the write) and the last un-scoped archive sub-routers
  (pages, export, import, search, index, graph, config, schema-templates)
  ride the lattice, with foreign-archive reads soft-emptying instead of
  leaking; the 214 grep-gate extends over the whole call-site set as the CI
  mechanical net (~90 per-role matrix cases pin the contracts through the real
  auth chain).
- Quota engine v2 — the per-user limit is COST (€), not tokens (COST-01..05):
  the hold-and-settle primitive (reserve/settle/void/reconcile over
  WorkspaceTokenUsage) charges real € per turn/ingestion = tokens × the
  per-model pricing (203/209), integer-cent math (no float), the €-limit
  resolution chain (per-user override → workspace/org → SC-4 fallback-priced
  estimate + warn-once); a breached limit gates the next turn AND the next
  ingestion atomically (409 quota {cost|tokens} + limit/used advisories BEFORE
  any spend — partial-free), with consumption/limit visible to the user and a
  rollup for the agency; manual admin reset + automatic 30-day reset from the
  configured start date (semantics 207).
- Air-gapped Tesseract OCR (OCR-01..03): the Tesseract engine lands beside
  Ollama-VLM in the 205 pipeline as the DEFAULT selection; language data ships
  bundled locally (zero CDN — the `NETWORK_EGRESS_BLOCKED` gate runs green;
  Apache-2.0 allowlisted); the engine is admin-selectable (tesseract default,
  ollama opt-in for quality).
- LM Studio provider (PROV-01/02): the optional `lmstudio/llmster-preview`
  compose profile (beside Ollama) + a "LM Studio" provider preset in the
  registry (OpenAI-compatible `:1234/v1`, JIT model listing); the container is
  documented as a CPU-only preview (GPU via the host-native llmster).
- Phases 219–220 closed the milestone inside this window; their detailed
  entries (per-role Settings *view + modify* flags — SETP-01/02 — and the
  repo-split coherence boundary gate — SPLIT-01/02) are in the [v0.28.1]
  section above.

## [v0.27] — 2026-09-28 — SaaS Cloud Users & Web-Agency Hierarchy

Milestone v0.27 (phases 206–212, 28 requirements).

### Added
- The "Web Agency" role (AGENCY-01..04, Phase 206): agency users manage their
  own sub-user pool end-to-end — create, disable, password reset, per-user
  quotas and cloud-model enablement — with zero admin touchpoints, every
  surface scoped server-side to their sponsorship (foreign ids = 404
  non-enumerating); the permission-subset lattice guarantees a sponsor can
  grant a sub-user only permissions ≤ its own (admin stays terminal); per-user
  ceilings cap how many sub-users (and nested sub-users) each account may
  create, enforced at every creation site.
- The "Utente Cloud" role (CLOUD-01/02, Phase 206): a cloud-usable surface set
  (widget + knowledge/RAG) with admin-configurable per-permission enables, and
  model access limited to exactly the cloud models the admin shares.
- Per-user quotas (CLOUD-03/04/06, Phase 207): token quota resolved from the
  plan basis + per-user overrides, and a presettable storage-GB limit per user
  (modifiable per user and sub-user); both enforced across chat generation AND
  ingestion with a clear terminal error, and resettable manually by admins and
  automatically every 30 days from a start date.
- Self-registration (CLOUD-05, Phase 208): open-or-closed policy per org with a
  least-privilege default role; register commits user + role + membership in
  one transaction.
- Password reset via email (AUTH-01/02, Phase 208): POST /api/auth/forgot-password
  answers a non-enumerating uniform response while the service mints a
  single-use token (256-bit random, only the sha256 hash stored, ~1h expiry,
  latest-wins invalidation of pending tokens, atomic consume-on-read — two
  concurrent clicks cannot both succeed) and delivers the link
  (/reset-password?token=…) by SMTP or, when SMTP is unconfigured, by the
  operator WARN-log carrier (air-gap recovery); POST /api/auth/reset-password
  consumes the token and sets the new password with no auto-login and the
  token scrubbed from the URL; both endpoints sit behind per-IP and per-account
  rate limits and uniform invalid-link verdicts (timing-equalized). The
  surface is admin-toggleable (`AUTH_RESET_VIA_EMAIL` in Settings → Security —
  Mail & Registration) and, when off, is ABSENT server-side (404, not 403 — no
  account-state leak) with the login-page link hidden (public
  GET /api/auth/auth-config bootstrap, fail-closed); the pre-existing admin
  reset (`/admin-reset-password`) and the forced first-login change are the
  unchanged companion methods.
- Per-user model API keys & costs (COSTS-01..03, Phase 209): users store their
  own provider API keys (AES-256-GCM at rest, never readable cross-user),
  configure per-user model pricing that takes priority over provider/org-level
  pricing, and authorized users can copy one user's cost configuration to
  another (pricing cache invalidated, historical snapshots immutable).
- Per-user file organization (FILEORG-01/02, Phase 210): every generated file
  (uploads, drafts, avatars ×3 sizes, OCR persistent copies, exports) lands in
  the per-user layout `{org}/users/{username}-{code6}/{purpose}/…` minted
  through a single central key builder every write seam shares; cleanup
  consumers (reaper, DELETE, terminal-status callbacks, retry/assign probes)
  inherit the new classification; legacy path bytes untouched (new writes
  only); per-user storage usage measured and surfaced.
- Meaningful document names (DOCS-01/02, Phase 211): all Document mint arms
  converge on the `deriveDocumentName` seam — direct uploads exact-name, draft
  commits raw-name, and a content-derived chain (extracted title → first H1 →
  abbreviation-safe first sentence → caller title → truncation →
  kind+timestamp) with OCR/archive-import/YouTube arms — eliminating the
  generic "OCR import" / "Untitled" / "YouTube: <id>" literals; names also
  ride collector citation metadata.
- Widget commercial UX (WIDGET-01..06, Phase 212): widget leads (and their
  export) visible only to users with access to the corresponding widget; the
  credits section visible/hidden server-side by license tier + user
  permissions (the settings control gated too); the message-limit notice is a
  compact block placed BEFORE the contact choices; final responses can carry a
  configurable custom warning text (e.g. "telefono non disponibile 22-7") and
  admin-authored sanitized HTML (booking widgets) — allowed HTML tags
  sanitized server-side, rendered in a client-side sandbox; a new admin area
  hosts the reusable org-scoped HTML snippets for widget editors.
- Settings section visibility (VIS-01, Phase 206): each Settings section is
  visible to users holding at least one of its permissions (OR semantics), and
  admins can flip every section visible/hidden per role (DB-driven,
  server-enforced, default = previous behavior).

## [v0.26] — 2026-09-24 — MCP OAuth, Connectors, Plugin Manager & Cost Control

Milestone v0.26 (phases 195–205, 11 phases, 29 requirements, 49 plans,
372 commits).

### Added
- MCP OAuth 2.0 (MCPO-01..05, Phases 195–197): per-connection
  authorization-code flow on `MCPConnection` (additive `authType`; token JSON
  blob AES-256-GCM at rest, automatic refresh riding the existing
  health-check/reaper/mutex infrastructure); the MCP settings UI gains OAuth
  status + reauthorize/revoke; the marketplace declares OAuth-capable entries
  for Google Workspace and Microsoft 365 with their Drive/Docs and Graph tool
  sets; the Gmail connector ships its search/read tools + collector ingest
  bridge (read-only v1 — draft/send deferred per spec).
- External chat connectors (ECCO-01..07, Phases 198–200): the
  ChatConnector/Session/Message schema models external channels; Telegram
  (webhook + polling adapters), Discord (raw `ws` gateway client —
  identify/heartbeat/resume, boot-init + reconnect backoff, REST sendMessage,
  no `discord.js` dependency), Slack (Events API webhook with `X-Slack-Signature`
  HMAC-SHA256 + anti-replay and `url_verification`, optional "Add to Slack"
  OAuth install riding the MCP registry, static-token fallback) and WhatsApp
  Cloud API (GET verify + `X-Hub-Signature-256`, inbound-reply-only inside the
  24h window) all relay external messages through the WIDGET SEAM — connector
  chats inherit the embed's masking/audit/logging guarantees with no direct
  LLM path. The admin "Connettori" page lists platform cards (create wizard:
  platform → token → validate → workspace → archive → texts, polling/webhook
  toggle, test-message, enable/disable) and connector conversations are visible
  in the admin list with platform badges; operator docs (docs/CONNECTORS.md)
  include the air-gap matrix (Telegram/Discord OK, Slack/WhatsApp
  cloud-dependent) and proxy overrides.
- Plugin manager (PLGM-01..05, Phase 202): admins upload a plugin ZIP →
  atomic install into the managed registry (`storage/plugins/<slug>/`;
  six-step install + mutex/replace-swap, dual-source resolver
  `native`|`managed` with native winning); enable/disable/uninstall with
  managed plugins fail-soft (status=failed + lastError, boot continues) versus
  fail-loud natives; per-plugin license JWT paste (RS256 verified,
  AES-256-GCM at rest) with the platform tier overriding the env fallback
  (`licenseMode=none` third-party plugins need none); one-click server restart
  (POST /api/plugins/restart → 202 + graceful shutdown, supervisor restarts);
  admin-only `plugins:manage` with the UI i18n'd ×8 and an E2E journey.
- Model cost control (MCC-01..03, Phase 203): the admin sets per-provider +
  model pricing (input/output cost per token) in a `ModelPricing` admin UI;
  every `workspaceTokenUsage.create` now settles a REAL € cost (integer-cent
  math, a named fail-open seam when no pricing row exists) and
  GET /api/workspaces/:id/chats/:chatId/cost exposes the live per-chat cost;
  the chat UI shows the running per-iteration cost and dashboard analytics
  aggregate it for admins.
- Reliable OCR pipeline (OCR-01..05, Phase 205): Modelfile `num_ctx` tuning,
  image preprocessing + a standardized prompt, and a regression suite for the
  VLM pipeline.
- Tech-debt closure (Phases 201/204): the DLP-05 enable-arm server gate,
  FEAT-01 document text edit + re-index, the WINDOWS ledger disposition, CI
  test-count guard recalibration and the stale test-suite realignment.

## [v0.25] — 2026-09-21 — DLP, Skills & Workspace Security

Milestone v0.25 (phases 187–194, 8 phases, 25 requirements).

### Added
- DLP document PII pipeline (Phase 192): server-side PII scan-and-mask on
  documents — regex + stdnum checksum validators (CF/PIVA/IBAN with omocodia
  decode) + LLM-NER extraction into document-wide numbered placeholder maps,
  AES-256-GCM-encrypted originals, masked chunk rewrite + timeout-exempt
  masked reembed (first one-shot pg-boss consumers; upload-path enqueue); the
  streaming pipeline recomposes masked placeholders exactly-once at stream end
  (dlp:unmask permission + workspace toggle gated, citation-scoped, widget
  hard-never) with masked-canonical persistence; document text views are
  masked-by-default across widget/MCP/citations/exports (18-row read-path
  matrix pinning the inheritance), admins get a repeatable detection-quality
  eval (Italian-PII corpus + eval endpoints) and the eval gate hard-blocks the
  workspace DLP enable arm (DLP-01).
- Workspace security & isolation (Phases 189): the single graded resolver
  `resolveWorkspaceRole()` (admin → implicit owner → row owner → row role →
  ProjectAccess-implied editor → null) replaces the binary access model —
  additive role/provenance columns, operable grant/revoke/list/bulk endpoints,
  a documented kill-switch (`WORKSPACE_ROLE_ENFORCEMENT`) and the graded
  middlewares mounted byte-identically in shadow mode until the evidence-gated
  flip; lazy personal workspaces (idempotent creation service, the two-state
  onboarding wizard, the admin per-workspace access panel and the role+
  bulk-extended share dialog); the workspace-access E2E spec green in BOTH
  flag modes with the operator doc.
- Custom skills (Phase 190): DB-backed skills invocable as /slug
  (positional + key=value with quoted values + defaultParams fill) via the
  SkillsPalette; parameters are DLP-masked BEFORE template compilation,
  compiled prompts injected as spotlighted USER-level data (never the system
  prompt) through both chat handlers and ReAct loops; per-org max_skills cap,
  no-LLM test-preview, scope arbitration riding the graded resolver, plus the
  operator doc docs/CUSTOM_SKILLS.md and a real-browser Playwright battery.
- Per-chat archive-knowledge attachment (Phase 191): chats can pin knowledge
  archives (`attachedArchiveIds`, widget structurally stripped) — org-scoped
  silent-filter resolution, rag_search retrieval union with archive
  provenance, composer picker + persisting chips, i18n ×8.
- Wiki schema layer (Phase 187) + widget workspace archive (Phase 188): the
  schema layer over wiki archives; three read-only admin endpoints (grouped /
  flat / stats) + the Widgets "Archivio workspace" tab (grouped-by-project,
  filters, CSV export, attribution row) over the WidgetWorkspace join;
  shouldShowLinks white-labeling rides the existing chain with the ProductMark
  fallback + iframe favicon.
- Enterprise LDAP (Phase 193): bounded connection pool, direct-bind login with
  the defer-then-serve fallback-to-local contract (uniform 401s, no path
  disclosure, provider signal on /sso/status), strict-TLS grep gate + first
  enterprise CI workflows, admin structured diagnostics + transactional
  group→role map CRUD, JIT provisioning into personal workspaces via the new
  PluginContext seams; the community LoginPage form retargets to
  /api/auth/ldap/login and the SSO settings panel gains the LDAP tab.
- Non-regression gate (Phase 194): six cross-feature interaction pairs pinned
  behaviorally (DLP×RAG, DLP×skills, isolation×skills, isolation×DLP,
  LDAP×workspace, widget×DLP), the deferred E2E specs ran first-class (DLP
  5/5, widget-embed 6/6, custom-skills 6/6) and the milestone battery closed
  with zero regressions vs the D-03 baseline.

Release-identity note: the package version read `0.25.0` continuously from
the 2026-09-09 bump until the 2026-10-02 bump; the four milestone releases
shipped as tags (`v0.25`, `v0.26`, untagged `v0.27`, `v0.28`) while the
interim section below and [v0.28.1] carry the version-bump identities. This
section (backfilled from .planning/MILESTONES.md at its tag) covers the gap.

## [v0.25.0] — 2026-09-09

### Added
- **Retroactive addendum — milestone v0.24 "SaaS Foundation"** (shipped the
  same day; its core phase work 182–186 missed the section at the time):
  the multi-tenant data model (Organization + OrganizationMember, organizationId
  across 26 entities, additive M1–M5 migration chain with in-migration
  default-org seeding and the composite SystemConfig unique swap); the
  per-tenant config cascade (`getSetting(key, orgId?)` = tenant > global >
  ENV > default, membership-set Redis invalidation, org-scoped admin API); the
  StorageProvider strategy (provider-first storage keys, LocalFS
  byte-identical default, S3Provider proven against MinIO 18/18 including a
  100MB multipart, drafts/avatars/branding riding the provider end-to-end);
  the TenantContext runtime isolation (ALS carrier + scoped Prisma `$extends`,
  51-router sweep, cross-tenant access = 404 never 403, per-org license
  counters); and PluginContext v2 + the SaaS loader seam (fail-loud on a
  broken install, community = graceful MODULE_NOT_FOUND).
- UI: complete shell revision (R-2 → R-5). The chat empty state shows an
  elegant monochrome wordmark (the glitch cyan/magenta animation is now
  confined to the hacker theme); the sidebar becomes a minimal Claude-style
  rail (new chat + chat list + footer menu) with the full navigation living
  in a keyboard-friendly cmdk overlay (Cmd/Ctrl+/) that keeps the exact RBAC
  filtering; the user menu moved from the top bar into a dedicated dialog
  (account, language, theme, settings, sign out) with a left drawer on
  mobile; Settings opens as a large master-detail dialog (left menu + full-
  area detail with rail toggle and breadcrumb) instead of a routed page —
  the main area is now the chat alone on every page. Themes (light "Pearl",
  dark, hacker, system) received a coherence pass with WCAG-AA contrast
  fixes for muted text and chat accents, `prefers-reduced-motion` guards for
  all overlays, and white-label-aware branding on the wordmark.
- Docker: optional searXNG metasearch service added to the compose stack
  (pure infrastructure — nothing depends on it yet; pinned release tag,
  wget-based healthcheck, settings auto-provisioned by the image entrypoint).
- Docker: the private `@simmetric-chat/saas` plugin now mounts into the
  compose server like the enterprise plugin (whole-sibling-repo bind mount;
  the saasLoader no-ops on `MODULE_NOT_FOUND` in community mode).

### Fixed
- Seed: a boot crash during user seeding could wipe user roles and lock out
  the admin; seeds now self-heal — the idempotent grant re-applies the admin
  role to the surviving `admin` user on every boot (ledgered in STATE.md
  deferred items).
- Tenancy: `POST /api/auth/register` now commits user creation, default-role
  grant, and default-org membership in a single transaction, and every
  seed/boot path re-runs the idempotent membership helper on its "user already
  exists" branch — a mid-boot/mid-request crash can no longer leave a
  membership-less user (Phase 182 review WR-01); tombstone-resurrect now
  applies the caller's `roleInOrg` so removal downgrades privileges (WR-02).
- Enterprise builds: the Settings → Advanced → Backup section (and the `/sso`
 and `/logs` routes) no longer stay locked behind the "requires Enterprise"
 card after an in-app login or SSO sign-in. The enterprise-modules manifest
 query (`GET /api/enterprise/modules`) is now auth-gated and session-reactive:
 previously it was fetched once, unauthenticated, at app boot and cached for
 the whole session (`retry: false` + `staleTime: Infinity`), so on the login
 screen it 401'd and Enterprise features stayed hidden until a full page
 reload WITH the stored token. The hook now subscribes to `useMe()` and
 refetches the manifest when a session appears (password login, SSO `?token=`
 handoff), and never probes the endpoint without a session at all.
- Docker: the production secret provisioning helper
 (`docker/provision-encryption-key.sh`) no longer crash-loops the server when
 the root `.env` is deployed with an unfilled `.env.example` template
 placeholder (`<sostituire-con-valore-generato>`) as the
 `API_KEY_HMAC_SECRET`/`ENCRYPTION_KEY` value — a placeholder is now
 recognized as "unset" (loud warning) and provisioning falls through to the
 restore/generate paths. Any other non-empty invalid value still fails loud
 at the boot gate.
- Security: the E2E helper router (`/api/__tests__`, unauthenticated
 start/stop echo MCP server) is no longer mounted when the server runs with
 `NODE_ENV=production` — production boots now 404 there, enforcing the
 router's own documented dev/test-only contract (no unauthenticated
 process-spawn endpoint in production).
- Security: the archive import collector-secret callback check
 (`PUT /api/archives/import/:jobId/callback`) now compares the
 `X-Collector-Secret` header in constant time (`crypto.timingSafeEqual` with
 a length guard), matching the timing-safe discipline already used by the
 documents status callback and the collector's own secret gate — closing the
 last plaintext secret comparison on the server.
- Auth: `POST /api/auth/login` now validates its body at the route level with
 the shared `loginSchema` (`safeParse`) — an invalid or empty body returns
 `400 { error, details }` consistent with every other auth route, instead of
 a `401` carrying a raw Zod message. Valid-but-wrong credentials still
 return `401 "Invalid credentials"`.
- Auth: `login` now runs a dummy `bcrypt.compare` against a fixed throwaway
 hash when the user is not found, so response timing no longer distinguishes
 existing from non-existing usernames (enumeration hardening). Both paths
 still return the same `401 "Invalid credentials"`.
- Auth: `POST /api/auth/admin-reset-password` now validates its body with the
 new shared `adminResetPasswordSchema` (`userId` UUID + `newPassword`
 8-128 chars, `safeParse` → `400 { error, details }`) — the last auth route
 moves off ad-hoc destructured body validation.
- Auth: the closed-registration branch of `POST /api/auth/register` no
 longer duplicates auth logic inline — it uses the statically imported
 `verifyToken` / `isTokenRevoked` / `isAdmin` / `getCachedUserWithRoles`
 (no dynamic `await import`, no dead header re-check, cached user lookup)
 while preserving every response shape and the revocation-before-lookup
 order.
- Security: the widget cache-bust endpoint (`POST /api/config/:widgetId/cache-bust`)
  now compares the `X-Api-Key` header in constant time
  (`crypto.timingSafeEqual` with a length guard) and fails closed if the
  expected key is unset, instead of the previous plaintext compare with a
  fail-open `expected &&` shape — the widget's key check now matches the
  timing-safe discipline used by the server and collector secret gates.
- Release pipeline: all five Docker images are now built **amd64-only**. The
 QEMU-emulated `linux/arm64` builds hung up to ~5h (widget first, then the
 all-in-one pgvector source compile) and exhausted the runner disk on a
 private repo's paid minutes; `setup-qemu` is removed, every matrix entry
 publishes `linux/amd64`, and the build matrix is un-serialized to
 `max-parallel: 2`. arm64 users can self-build locally (the Dockerfiles are
 cross-build-safe) or attach a self-hosted arm64 runner — see
 `docs/DEPLOYMENT.md`'s arm64 note.

### Changed
- Tooling: a dead-code gate now runs in CI (knip) and fails on unused files,
 dependencies, or exports outside the documented allowlists; a repo-wide
 sweep removed ~3,400 lines of dead code, the widget API key generation now
 lives behind the standard admin flow, and both i18n scripts report
 defined-but-never-used translation keys as a non-blocking cleanup hint.
- Widgets: per-widget response model pin — each widget's admin configuration
 can now select the LLM provider + model that serves that widget's chat
 responses (`responseProviderId`/`responseModel`, additive migration
 `add_widget_response_model`). The pin is resolved server-side from the
 widget DB row on every chat request (never client-supplied — the widget
 proxy and visitor UI are untouched), takes priority over the workspace
 default, and unset widgets keep the existing workspace/global resolution
 chain. Widget chats now record the model that actually serves them.

## [v0.22.0] — 2026-08-30

### Added
- RAG: metadata filtering for `rag_search` — the agent can now scope retrieval
 to document types (`documentTypes`: pdf/md/txt/csv/docx/xlsx) and ingest
 dates (`dateFrom`/`dateTo`, ISO; a date-only upper bound includes the whole
 day), fixing the "2023 docs for 2025 questions" failure mode. Filters thread
 through hybrid search into both retrieval legs: the vector leg reaches the
 collector as true pre-filters on stamped ingest metadata (pgvector JSONB
 predicates + Qdrant payload must-clauses; LanceDB and Chroma ignore the new
 keys with a logged warn), and the FTS leg gains parameterized SQL predicates
 on the documents table. A server-side post-retrieval backstop against the
 authoritative documents table guarantees filtered correctness on every
 provider. Documents ingested from now on are always filterable; legacy
 vectors (pre-stamping) are excluded while a filter is active and regain
 filterability via admin re-embed — no schema change, no re-embedding of
 existing documents, and behavior without filters is unchanged.
- DLP: four new built-in patterns for common European (esp. Italian)
 identifiers, seeded idempotently by a data-only migration and mirrored into
 the DB-down fallback set — `it_vat_iva` (Partita IVA; label-anchored, so a
 bare 11-digit number never matches), `it_codice_fiscale` (16-char codice
 fiscale; uppercase-only, prose words like "foschi" can never match), `iban`
 (country prefix + length ≥ 15; compact and space-grouped forms,
 linear-time/ReDoS-safe), and `eu_phone` (phone IT/EU; seeded DISABLED for
 admin review since any structured phone regex flags order/reference digit
 runs). Built-ins are now 10 in total; existing deployments get the new rows
 on `migrate deploy` with `ON CONFLICT DO NOTHING` replay safety.
- Chat: admins can now reveal or re-hide the DLP-redacted matched texts across
 the whole conversation at once, via a new "Show DLP texts" / "Hide DLP texts"
 item in the chat input's more-actions (+) menu (Eye/EyeOff icon, shown only
 to admins since only they can expand a DLP notice). The preference is
 session-scoped, defaults to hidden, and applies to every notice including
 newly arrived messages; the per-notice eye button still works for manual
 per-message overrides between global toggles.
- DLP pattern configuration: the six DLP patterns are now database-backed
 (`dlp_patterns` table, seeded idempotently by the migration so existing
 deployments get the built-ins) instead of hardcoded. Admins manage them in
 Settings → Advanced → DLP Patterns: enable/disable any pattern by row,
 rename built-ins (their regex is frozen — modify attempts return 400),
 and add up to 50 custom patterns (snake_case name, regex source with
 compile validation at save, flags, replacement) with a live test preview
 showing matched segments and the redacted text. Scans that can load the
 DB set — the filter plugin inlet/outlet and the end-of-response final
 flush — use the configured patterns through a 5-minute TTL cache with
 per-pattern compiled-regex caching, falling back to the built-in set when
 the database is unreachable; the token-by-token streaming flush keeps the
 built-in patterns (documented v1 limitation). The whole panel is localized
 in all 8 locales.
- DLP role bypass: a new `DLP_BYPASS_ROLES` system setting (JSON array of
 role names, default `[]`) lets admins exempt selected roles from ALL DLP
 scanning and redaction — the filter plugin inlet/outlet and the streaming
 progressive-flush core (including the RAG-context scan and thinking
 redaction, for both JWT chat and the widget service account) all honor
 the same gate. Every bypassed run fires one fire-and-forget `dlp.bypassed`
 audit event recording WHO bypassed (the intersected role names) and the
 origin surface — never the scanned content. Admin UI: a roles multi-select
 with an exposure warning in Settings → Advanced → DLP, and a "Bypassed"
 action label in the DLP Match History panel, localized in all 8 locales.
- DLP audit source tagging and filtering: every `dlp.*` event log carries
 `source: "chat" | "widget"` in its metadata — the shared SSE stream core
 derives the tag from the widget `X-Widget-Id` header so widget
 conversations are redacted the same as chat ones but now distinguishable
 in the DLP Match History panel (Settings → Advanced). The panel gains
 client-side filters for source (All/Chat/Widget), chat ID and user.
- Admin settings UI for the upload-draft reaper: a new section in
 Settings → Maintenance exposes the enabled toggle
 (`upload_draft_reaper_enabled`) and the cadence cron expression
 (`upload_draft_reaper_cron`) via `PUT /api/system/settings`, with a
 client-side five-field cron shape pre-check (the server keeps its
 warn-and-fallback behavior for invalid values), localized success/error
 toasts, and descriptions in all 8 locales. `.env.example` documents the
 reaper keys as env-var overrides (`upload_draft_reaper_enabled`,
 `upload_draft_reaper_cron`, `upload_draft_retention_days`).

- Config: the environment configuration is now defined once in a shared Zod
 schema (`@simmetric-chat/shared`), the effective precedence is documented and
 test-pinned as **DB > ENV > default** (settings UI edits win immediately; 8-case
 matrix), and keys that would be ignored because an env var overrides them are
 shown with an `envOverridden` badge in the settings UI.
- Config: the repository-root `.env` is now the single runtime config for the
 server, collector and widget — a new zero-dependency loader (`loadRootEnv()`)
 merges it under per-package `.env` overrides (legacy), with a once-per-boot
 deprecation warning listing affected key names (never values); Docker and Tauri
 aligned (compose `env_file` points at the root file, no image bakes secrets).
- Config: all three package `.env.example` files are regenerated from their Zod
 schemas (83/15/6 keys, grouped, defaults synced) with Jest tripwires that fail
 when a future schema key goes undocumented; raw `process.env` reads kept outside
 the schema (HF/openai-quirks, encryption/HMAC keys, LOG_LEVEL, test gates) are
 pinned by 44 behavioral guard probes.
- UX: deleting a workspace now asks a standard confirm dialog (was an inline
 mini-confirm), workspaces support multi-select bulk delete with a confirmation
 dialog and a results toast counting skipped rows (no-permission rows are skipped,
 never a silent failure), the OCR preview side-by-side keeps the extracted text
 bound to the same page slice as the image pane, and the synthesis run detail
 shows the approve button disabled with the explicit reason on runs that cannot
 be approved yet.
- UX: workspace selection checkboxes and bulk delete are localized in all 8
 languages.
### Changed
- The upload-draft reaper is fully configurable via system settings: an
 enabled/disabled toggle (`upload_draft_reaper_enabled`, default "true") and
 a cadence override (`upload_draft_reaper_cron`, default daily 03:00 UTC),
 both managed through `PUT /api/system/settings`. Invalid cron values log a
 warning and fall back to the default cadence instead of failing boot;
 default behavior is unchanged.

### Fixed
- Fixed a Docker production boot crash-loop where server start died with a
 unique-constraint failure on `api_keys.prefix`: the widget API key seeder
 now derives the display prefix from the HMAC digest and tolerates prefix
 collisions (re-check by key hash, warn instead of crash), and API key
 generation retries with a fresh key on a prefix collision (max 3 attempts).
- Chat citations now reflect the sources an answer actually grounds on
 instead of everything the search tools retrieved: after citation
 deduplication, a grounding filter caps citations per document at the top-2
 by relevance score and drops chunk citations whose text shares no
 meaningful lexical overlap with the final answer (conservative gate —
 wiki/archive pages, web/memory results, citations without chunk text, and
 very short answers are always kept). "No further info" replies no longer
 show "Fonti (5)" of one document at ~1.5% relevance; the "No supporting
 evidence" disclaimer is likewise judged on the filtered set (both the
 streaming and non-streaming paths). Citation pipeline only — no UI, i18n,
 or schema change.
- Docker: ollama service healthcheck replaced the `curl` probe (the
 `ollama/ollama` image ships no curl/wget/node — the container reported
 "unhealthy" forever) with an `ollama ls` probe; qdrant healthcheck replaced
 the `wget` probe (image ships no wget/busybox) with a bash `/dev/tcp`
 socket check — both services now report `healthy`. The single-container
 `docker/entrypoint.sh` now sources `provision-encryption-key.sh` (parity
 with the split image): production standalone boots auto-provision
 `ENCRYPTION_KEY` + `API_KEY_HMAC_SECRET` instead of failing the gate. All five Dockerfiles lint clean under hadolint (documented
 unpinned-deps policy + placeholder-ENV waivers).
- DLP audit chronology events no longer show "no match details" when the
 matched content arrived in an early stream chunk: the streaming
 `dlp.output_match` event now derives its match types AND matched-text list
 from the matches accumulated across the whole run (all progressive flushes
 plus the final tail scan) instead of the last chunk scan alone — historical
 rows could store an empty `matchTypes` array while the row still showed a
 match-type badge. Matched text is stored per the DLP filter-plugin
 precedent (`dlp.input_match` / non-streaming `dlp.output_match` already
 carry it); the audit panel is admin-only and Enterprise-gated. The audit
 panel's expanded view now renders the detected type list with a
 "type-only" hint for events that record match types without matches
 (localized in all 8 languages), keeping the "no details" fallback only for
 truly empty metadata.
- Uploaded files remain available for retry: collector terminal status
 callbacks no longer delete staged draft files from
 `storage/uploads/drafts/` (any sibling document's callback could erase the
 file every retry depends on), and `/retry`/`/assign` self-heal by
 restoring the staged file from the persistent OCR copy
 (`storage/ocr-sources/`) when present instead of failing with
 "no longer exists on disk".
- Deleting a failed stale upload draft no longer returns blocked (409) —
 `DELETE /api/uploads/:id` now treats terminal (completed or failed) leg
 states as deletable and only rejects drafts with a genuinely in-flight
 (non-terminal enabled) leg, and the frontend bulk delete uses the same
 in-flight predicate as the filter chips so what the UI offers to delete is
 exactly what the server accepts.
- RAG/KB retry of an upload whose staged draft file is missing now returns a
 clear re-upload error (400) instead of a false success toast, failed
 collector legs no longer delete the draft's staged file from
 `storage/uploads/drafts/` (future retries stay possible — the 24h reaper
 and the DELETE route remain the only draft-file deleters), and retry
 toasts now reflect the per-leg outcome: a rejected leg on HTTP 200 shows
 a localized error toast and bulk retry tallies it as failed.
- Docker production deployments auto-provision a persistent `ENCRYPTION_KEY`
 (server-storage volume, `/app/storage/.encryption-key`) instead of
 crash-looping on the hard default. The server entrypoint
 generates the key once before any Prisma step, restores it on every
 restart/rebuild, prefers an operator-supplied value, and fails loud on a
 corrupt persisted key. `.env.example` and `docs/DEPLOYMENT.md` updated to
 mark the variable Required-in-production. See
 `docs/ENCRYPTION_KEY_ROTATION.md` for the Docker notes.
- KB OCR pages no longer fail when the Ollama vision stream is closed by the
 model engine without the final `done` marker after complete transcription
 (observed with the glm-ocr custom engine): `ocrPage` now salvages the
 accumulated non-empty output as the page result with a `truncated` flag
 and a warning log, instead of discarding a real transcription behind
 "Did not receive done or success response in stream." A done-less stream
 with no content still fails the page.
- OCR job summaries are truthful about page health: pages that end with a
 `[FAILED:` marker are counted and stored as `failedPages` in the job
 result JSON, and completion logs emit a
 `[ocr] Job completed with failed pages` warning, so a COMPLETED job with
 some failed pages is no longer indistinguishable from a clean success
 (zero tokens + floor quality score alone were ambiguous).
- Documented + fixed failure mode for Enterprise deployments: when
 `@simmetric-chat/shared` gains NEW source files, an out-of-date enterprise
 `file:` dependency snapshot can crash the server at boot with
 "Cannot find module './env.schema'" — pnpm snapshots the `file:` package
 into `node_modules/.pnpm` and files created after the last `pnpm install`
 never reach that snapshot (hardlinks only update already-existing files),
 so the snapshot's `schemas/index.js` requires a module that does not exist
 on the enterprise side, and the loader's fail-loud policy turns the plugin
 registration failure into a boot crash loop. The fix ships as
 documentation: the enterprise repo's rebuild runbook now covers the
 reinstall-not-rebuild distinction (refresh the snapshot with
 `pnpm install`, then `pnpm build`), and the air-gap install runbook in
 `docs/ENTERPRISE_PLUGIN.md` gains the matching troubleshooting subsection
 (symptom, cause, fix, sanity check) so operators without the private repo
 still find the remedy.

## [v0.21.0] — 2026-08-28 — Debt Sweep & Release Hygiene (was: v1.5.0)

### Added
- `docs/LICENSE_DECISION.md` — license-model analysis for the dual distribution
 (community + enterprise). **Decision: AGPL-3.0 (community) + proprietary
 commercial (enterprise).**
- `LICENSE` replaced Apache-2.0 → GNU AGPL-3.0 (community repo).
- `LICENSE_EE.md` — proprietary commercial license for the enterprise plugin
 (`@simmetric-chat/enterprise`).
- `NOTICE` — dual-license explanation at repo root.
- `CLA.md` — Contributor License Agreement (v1.0) — copyright + patent grant,
 dual-license-aware. Required for all external contributions.
- AGPL-3.0 copyright headers added to all 981 source files across 5 packages
 (`.ts`/`.tsx`). Applied via `scripts/add-headers.cjs` (idempotent).
- `docs/ENTERPRISE_LICENSE_TERMS.md` — operator-facing commercial/SLA terms for
 enterprise customers.
- `.github/workflows/release.yml` — GitHub Release + GHCR image publish on tag
 push.
- `CHANGELOG.md` (this file) — Keep-a-Changelog format, seeded from milestone
 history.
- `.planning/milestones/v1.5-debt-sweep-ROADMAP.md` — debt-evaluation milestone
 scope (E2E carry-forward, debug sessions, quick-task triage, version-stamp
 sync discipline).

### Changed
- `package.json` version bumped `0.17.0` → `1.4.0` (synced with the latest git
 tag `v1.4`). Per-package versions remain at `0.22.0`/`0.23.0` (private
 packages, not published to any registry).
- `package.json` + all `packages/*/package.json` `license` field set to
 `AGPL-3.0-or-later`.
- `README.md` license badge updated Apache-2.0 → AGPL-3.0; license section
 updated to describe the dual-license model; Contributing section added with
 CLA requirement.
- `CONTRIBUTING.md` updated with CLA signing instructions.

---

## [v0.20.1] — 2026-08-27 — Horizontal Scale (Redis Layer Completion) (was: v1.4)

**Goal:** Close the 4 SCALE deferred items (CSW-19 + SCALE-02/03/04) and prove
horizontal scaling with a real multi-instance integration test — enabling
safe multi-instance server deployment behind a load balancer.

**Shipped:** 7 phases (161–167), 13 plans, 29 tasks. All 22/22 requirements
satisfied. Git tag: `v1.4`.

### Added
- **SCALE-01 (CSW-19):** 3 remaining schedulers lock-wrapped →
 then all 8 migrated to pg-boss cron jobs; `setInterval` +
 `isRunning` + `withDistributedLock` removed from all 8 migrated schedulers.
- **SCALE-02:** `scryptSync` ENCRYPTION_KEY fallback removed in production —
 fail-loud boot (`logger.error` + `process.exit(1)`) + defense-in-depth
 service throw; dev/test preserves scrypt; rotation runbook updated.
- **SCALE-03:** bcrypt-loop API-key verification → keyed-HMAC O(1)
 `findUnique({key_hash})` digest lookup; breaking `DROP COLUMN hashedKey` +
 `ADD COLUMN key_hash` migration; `API_KEY_HMAC_SECRET` env var; operator
 migration runbook `docs/API_KEY_MIGRATION.md`.
- **SCALE-04:** 8 `setInterval` schedulers migrated to **pg-boss**
 (Postgres-backed job queue, air-gap friendly); 2 latency-sensitive 10s
 pollers (OCR + synthesis) stay as `setInterval`; pg-boss singleton
 (`jobQueue.ts`) with graceful degradation.
- **SSE fan-out verification:** cross-instance deferral closed — 4
 mock-based cross-instance tests proving the Redis pub/sub SSE relay
 (A publishes → B relays, origin-skip, teardown, degradation).
- **Operator docs:** `docs/SCALING.md` (377 lines) — multi-instance deployment
 topology, REDIS_URL requirement, pg-boss Postgres dependency, SCALE-02/03
 cross-references, 10s pollers, graceful degradation.

### Breaking changes — operator action required
- **`ENCRYPTION_KEY`** must be set in production `.env` (base64, 32 bytes) or
 the server refuses to boot. See `docs/ENCRYPTION_KEY_ROTATION.md`.
- **API keys** switched from bcrypt (`apiKeyHash`) → HMAC-SHA256 (`key_hash`).
 Operators must re-issue widget/collector API keys. See
 `docs/API_KEY_MIGRATION.md`.

### Infrastructure
- New dependency: `pg-boss` v12.28.0 (server). New env var:
 `API_KEY_HMAC_SECRET`. Boot order changed — pg-boss init is now the 8th
 async init step with a shutdown teardown.

---

## [v0.20.0] — 2026-08-26 — Concerns Sweep (was: v1.3)

**Goal:** Sweep the 2026-08-26 CONCERNS.md audit — fix all easy wins directly,
tackle the medium-effort items in focused phases, and evaluate (defer or
document) the blocking/large-effort points.

**Shipped:** 7 phases (154–160), 14 plans. Brownfield hardening milestone;
no new user-facing features.

### Added
- docs gitignore fix, chat.ts file map, lint rule flips.
- code hardening easy wins (apiKeyMiddleware take:10 cap, etc.).
- frontend lint debt reduction (3 plans, warn→error flips).
- ENCRYPTION_KEY production boot warning (CSW-11) + batched
 title+tags+followUps generation.
- module splits (provider parser extraction, capability
 registries).
- test coverage (chatImportService, chatExportService,
 apiKeyService, 5 remaining services; collector + widget wired into root
 jest config).
- evaluate & document (.env license JWT entitlements, license
 signing key rotation runbook, stale AGENTS.md claim fix).

---

## [v0.19.1] — 2026-08-25 — Refinements (was: v1.2)

**Goal:** Branding, AI disclaimer, TypeScript reimplementation of the wiki
graph algorithm, RAG search fixes, MCP hardening, Setup Wizard first-run.

**Shipped:** 6 phases (149–153 + 153.1).

### Added
- **BRAND-01/02:** SVG S-monogram favicon, reusable Monogram component,
 muted localized AI disclaimer below every assistant message (7 locales).
- **MCP-01/02/03:** MCP hardening — per-session SSE transport Map,
 MCP_API_KEY Bearer auth gate, list_workspaces IDOR closed,
 getMCPToolsForWorkspace wired into resolveSkillsForChat.
- **RAG-01/02/03:** FTS locale fix (multi-locale tokenisation for
 it/ru/de/es/fr/zh), deduplication of fallback results rag_search↔wiki_query,
 LLM affordance prompt for rag_search vs wiki_query.
- **WIKI-01:** TypeScript reimplementation of the Graphify wiki algorithm
 (community detection + wiki markdown generation, Apache-2.0 clean
 reimplementation, ~280 LOC Python → TS).
- **WIZ-01/02:** Setup Wizard first-run UI (multi-step: admin account +
 provider config + vector DB, consume /api/system/initialize);
 SEED_BOOTSTRAP_ADMIN disabled when the wizard is active.
- .1: v1.2 tech debt cleanup (React Compiler warn→error flip).

---

## [v0.19.0] — 2026-08-19 — Enterprise Plugin Architecture (was: v1.1)

**Goal:** Refactor the licensing model from "runtime feature flags in the
public source" to a "separate private enterprise plugin": enterprise features
(SSO, audit log, white-label, backup) live in a private package delivered
only to paying customers; the community repo contains no enterprise feature
code. Commodity features become always-ON in community.

**Shipped:** 9 phases (140–148), 19 plans, 26 tasks.

### Added
- **EPA-01:** `PluginContext`/`EnterprisePlugin` types in shared; loader seam
 `loadEnterprisePlugin(app)` / `shutdownEnterprisePlugin()` with two-step
 `require.resolve`→`require` (MODULE_NOT_FOUND = community no-op, other
 errors = `process.exit(1)` fail-loud).
- **EPA-02:** 9 commodity flags removed from `FEATURE_FLAGS` (20→10):
 web_search, webhooks, push_notifications, memory, lead_export,
 widget_analytics, auto_title, synthesis_rate_limit. Commodity routes
 always-ON.
- **EPA-03:** SSO (SAML + OIDC + SCIM 2.0) extracted to enterprise plugin.
- **EPA-04:** Audit log (immutable `event_log` table + INSERT-only DB role)
 extracted to enterprise plugin.
- **EPA-05:** White-label branding (config-key validator IoC hook) extracted
 to enterprise plugin.
- **EPA-06:** Backup (~1400 LOC: backupService, provider registry, Bree
 scheduler, restore, routes, UI) extracted to enterprise plugin.
- **EPA-07:** `overrideFeatureLimit` resolver with reactive revocation;
 `GET /api/enterprise/modules` manifest; `React.lazy` conditional loading
 of 4 enterprise panels.
- **EPA-08/09/10:** `priority_support` removed; `custom_agents` = numeric
 limit (community 3, enterprise Infinity); `licensePayloadSchema`
 byte-identical (RS256).
- **EPA-12:** docs/env alignment (`docs/ENTERPRISE_PLUGIN.md`, docker-compose
 volume mount, `.env.example` split), air-gap CI profile (grep gate on
 license service for HTTP primitives).

---

## [v0.18.0] — 2026-08-12 — Public Release candidate (simmetric-chat) (was: v1.0)

**Goal:** Prepare and publish the project as a clean public repo, renamed to
**simmetric-chat**, without secrets/personal data/local paths, with dependency
license verification, enterprise keygen tool (separate, not published), and
complete documentation.

**Shipped:** 8 phases (132–139), 12 plans, 16 tasks. Public repo published,
rename complete, license audit, enterprise keygen (HS256 → migrated to RS256
post-v1.0), canonical docs, CI GitHub Actions, fresh repo.

---

## [v0.20] — 2026-08-11 — Widget UX, i18n & Reliability

**Shipped:** 7 phases (125–131), 32 plans, 75 tasks, 16/16 requirements
satisfied.

### Added
- **WID-ADMIN:** Widget create/edit tabbed subpage (`/widgets/:id` +
 `/widgets/new`), live preview pane, dirty-guard, leads tab.
- **WID-I18N:** JSON-block transport (kills `%20` bug), visitor→widget-default→en
 fallback chain, 7-locale chrome + content localization, locale threading
 widget→proxy→server→orchestrator.
- **WID-QUEST:** Tri-state suggested questions (Default/None/Custom), 7 locale
 groups, line-clamp overflow fix.
- **WID-CREDITS:** Footer credits + AI badge, white-label gated removal,
 real-embed popup relay verified.
- **WID-BUGS:** 44px input buttons, host-FAB round-trip, SVG-only icon
 contract, contact banner, wiki loop, lead persistence, RAG-degraded i18n.

---

## [v0.19] — 2026-08-08 — Diagnostics & Debt

**Shipped:** 5 phases (120–124). License diagnostics (boot logs, admin-only
diagnose endpoint, `pnpm license:check` script), test debt (ESM drift,
LoginPage QueryClientProvider, fixture shape spec), tech debt evaluation
(Redis scale layer spike — deferred to v1.4).

---

## [v0.18] — 2026-08-04 — Stabilization

**Shipped:** 4 phases (116–119).

---

## [v0.17] — 2026-08-02 — Enterprise & Polish

**Shipped:** 8 phases (108–115).

---

Earlier milestones (v0.1–v0.16) are documented in `.planning/PROJECT.md`
(Milestone History section). The full phase-level history lives in
`.planning/MILESTONES.md`.