<!-- generated-by: gsd-doc-writer -->
# @simmetric-chat/frontend

Interfaccia web **SSR** di Simmetric Chat — React 19, TanStack Start/Router/Query,
Vite 8 (rolldown), Tailwind CSS 4 e componenti in stile shadcn/ui (Radix). È il
pannello interno e di amministrazione: chat con streaming SSE, RAG con citazioni,
ricerca web, knowledge base, DLP, privacy ledger, analytics, widget, MCP, PWA
installabile e impostazioni.

Fa parte del monorepo [Simmetric Chat](../../README.md). Il pacchetto è **privato**
(`"private": true`): non viene pubblicato su npm e si esegue solo dal workspace.

## Stack

| Ambito | Tecnologia |
|---|---|
| UI | React `19.3.1`, React Compiler (plugin Babel) |
| Routing / SSR | TanStack Start `1.168.61`, TanStack Router `1.170.46`, TanStack Query `5` |
| Build | Vite `8.4.4` con rolldown, Nitro (`node-server`) per il bundle di produzione |
| Stili | Tailwind CSS `4` + `@tailwindcss/vite`, lightningcss, primitive Radix |
| Stato | Zustand (`persist`) per gli store client, React Context per lo stato UI |
| i18n | i18next + react-i18next |
| Contratti | `@simmetric-chat/shared` consumato **dal sorgente**, non dal build |

`@simmetric-chat/shared` è risolto via alias Vite/tsconfig su `../shared/src/…`,
quindi una modifica a `packages/shared` non richiede un rebuild per il frontend.

## Prerequisiti

- **Node.js** `>= 26.0.0` (campo `engines` della root `package.json`).
- **pnpm** `12.30.1` (campo `packageManager` della root; `corepack enable` se manca).
- Il backend `packages/server` raggiungibile su `http://localhost:3000`.
- Per l'anteprima della sezione Embed, il widget service su `http://localhost:3211`.
- Rust + `wasm-pack 0.15.1` per ricostruire il core WASM (`pnpm wasm:build`) —
  necessario anche su un clone pulito prima dei test del package (vedi Test).

## Sviluppo

Installa le dipendenze dalla root del monorepo:

```bash
pnpm install
```

### Core WASM in sviluppo

`packages/wasm-core/pkg/` e `packages/frontend/public/wasm/` sono in
`.gitignore`. Lo script `dev` esegue `node scripts/copy-wasm.mjs --if-present`
prima di `vite dev`: su un clone pulito senza build WASM il server parte
comunque, la copia viene saltata con un warning e le schermate DLP e
normalizzatori mostrano lo stato localizzato `wasm.loadError` (il server resta
autoritativo). Per la scansione client reale compila il core una volta e
riavvia il dev server:

```bash
pnpm wasm:build
pnpm --filter @simmetric-chat/frontend dev
```

La copia manuale del binario, se serve, è
`node packages/frontend/scripts/copy-wasm.mjs`.

Lo script `build` del package **non** compila il core: esegue solo
`node scripts/copy-wasm.mjs`, poi `vite build` e le guardie finali. Via turbo è
l'edge `@simmetric-chat/wasm-core#build` dichiarato in
`packages/frontend/turbo.json` a produrre il `.wasm` prima di `frontend#build`;
in produzione il binario lo compila lo stage dedicato di
`docker/Dockerfile.frontend` (Stage 0). Poiché il frontend non è una dipendenza
workspace di `wasm-core`, un `pnpm --filter @simmetric-chat/frontend build`
lanciato fuori da turbo richiede `pnpm wasm:build` eseguito prima. Senza il
binario in `public/wasm/`, le schermate che usano
DLP e normalizzatori mostrano lo stato localizzato `wasm.loadError` (il server
resta comunque autoritativo).

### Avvio

```bash
# backend (terminale separato)
pnpm --filter @simmetric-chat/server dev

# frontend
pnpm --filter @simmetric-chat/frontend dev
```

Il dev server ascolta su **http://localhost:5173** con `strictPort`: se la porta
è occupata Vite fallisce invece di ripiegare su un'altra, perché Playwright e la
preflight del listener dipendono da quel contratto. Senza token vieni
reindirizzato a `/login`; dopo il login la shell mostra l'utente reale. Il token
è salvato in `localStorage` con la chiave `token`.

Servizi locali: frontend `:5173` · server `:3000` · collector `:3210` · widget
`:3211`.

### Collegamento al backend

La UI parla con il server via REST su `/api` e SSE per la chat. In sviluppo
Vite fa da proxy (`src/lib/dev-proxy.ts`):

| Prefisso | Destinazione |
|---|---|
| `^/widget/` | widget service (`:3211`) |
| `^/api/(sessions\|config\|chat\|lead)(/\|$)` | widget service (`:3211`) |
| `/api`, `/avatars`, `/branding`, `/webstudio` | API server (`:3000`) |

Le prime due regole del widget precedono il generico `/api`; le regex tengono
`/widgets` (la superficie admin della SPA) sull'origine dell'app. Il proxy
riprova le richieste idempotenti per assorbire la race di avvio del backend.

Override disponibili:

- `VITE_BACKEND_TARGET` (default `http://localhost:3000`).
- `VITE_WIDGET_TARGET` (default `http://localhost:3211`). Con lo stack Docker,
  nginx serve il widget in HTTPS con certificato self-signed:
  `VITE_WIDGET_TARGET=https://localhost`. La verifica TLS viene disattivata solo
  per un target **loopback** con certificato self-signed.

## Core WASM (DLP e normalizzatori)

Il core Rust è compilato in WASM per il browser e, per la parte RRF condivisa,
anche in un addon nativo (`packages/wasm-core-node`) consumato dal server. Nel
frontend:

- `src/lib/wasm-loader.ts` importa il glue wasm-bindgen tramite l'alias
  `@wasm-core` e scarica `simmetric_wasm_core_bg.wasm` **same-origin** da
  `/wasm/…` (base-aware via `import.meta.env.BASE_URL`). Se il server risponde
  con `application/wasm` prova `WebAssembly.compileStreaming` (con ripiego
  sulla compilazione manuale dei byte); altrimenti compila direttamente i byte
  dopo aver verificato il magic wasm, e rifiuta una risposta HTML o non-OK.
  Non lancia mai: ogni errore (rete, status non-OK, MIME errato, compilazione)
  restituisce il tipo `{ ok: false, error: "wasm-load-failed" }`.
- `src/lib/wasm-normalizers.ts` espone `getWasmNormalizers()`, un'unica promessa
  condivisa e tipizzata sugli **11 normalizzatori strutturali + `chatTimestamp`**
  (`normalizeChatList`, `normalizeChatMessage`, `normalizeChatMessages`,
  `normalizeChatTokens`, `normalizeMetadata`, `normalizeTodayTokens`,
  `chatTimestamp`, `normalizeDlpPattern`, `normalizeDlpPatterns`,
  `normalizeDlpPatternEnvelope`, `normalizeDlpEvalResult`,
  `normalizeDlpBackfill`). Il risultato — successo o fallimento — resta sticky
  per la sessione della pagina: un errore costa un solo fetch e un reload
  completo ritenta; non esiste un reset. I tre formatter analytics basati su `Intl`
  (`formatTokens`, `formatRate`, `formatAnalyticsDate`) restano in TypeScript.
- **Nessun fallback TS** per il caricamento WASM: per progettazione il gate DLP
  lato server resta autoritativo e l'interfaccia mostra la chiave i18n
  `wasm.loadError`, presente in tutte le 8 locale.
- `scripts/copy-wasm.mjs` copia **solo** i file `*.wasm` da
  `packages/wasm-core/pkg/` a `public/wasm/` e fallisce la build se il binario
  manca, evitando di spedire un bundle con scansione client silenziosamente
  rotta.
- Le suite di parità `src/lib/__tests__/{dlp,normalizers,rrf}-parity.test.ts`
  confrontano l'output TS di riferimento con il binding WASM. La suite RRF
  mocka `services/rrfNative` (e le altre dipendenze server) per restare
  Postgres-free e indipendente dall'addon nativo.

## Comandi

Tutti i comandi si eseguono dalla root con `pnpm --filter @simmetric-chat/frontend`.

| Comando | Cosa fa |
|---|---|
| `dev` | `copy-wasm --if-present` → `vite dev` su `:5173` (`strictPort`) |
| `build` | `copy-wasm` → `vite build` → guardie `check-plugin-runtime`, `check-community-bundle` e `check-pwa-artifacts` |
| `build:dev` | `copy-wasm` → `vite build --mode development` |
| `preview` | `vite preview` (serve l'output SSR di produzione) |
| `start` | `node .output/server/index.mjs` |
| `lint` | `oxlint .` |
| `typecheck` | `tsc --noEmit` |
| `test` | `vitest run` |
| `test:watch` | `vitest` |
| `i18n:check` | self-test + parità delle locale, plurali e chiavi `t("…")` |
| `airgap:check` | verifica dei vincoli air-gap |
| `smoke:build` | smoke test del bundle |
| `smoke:ssr-language` | smoke test della lingua SSR al primo render (richiede una build in `.output/`) |

Il build di produzione scrive in **`.output/`**: `.output/server/index.mjs` più
l'albero statico in `.output/public/` (incluso quanto copiato da `public/`).
Nitro usa il preset `node-server` e non gira in `vite dev`.

Build destinata a un deployment sotto un prefisso (per esempio `/next`):

```bash
VITE_BASE_PATH=/next pnpm --filter @simmetric-chat/frontend build
```

`VITE_BASE_PATH` (default `/`) imposta `base` di Vite e il basepath del router
(`routerBasepath` in `src/lib/base-path.ts`); le URL emesse passano da
`withBase()`. In Docker `docker/Dockerfile.frontend` accetta l'argomento di
build `VITE_BASE_PATH` e, a runtime, lo esporta come `APP_BASE_PATH`:
`docker/nginx-boot.sh` normalizza lo slash finale e rende la location
`${APP_BASE_PATH}sw.js` con il relativo `Service-Worker-Allowed`. Le altre
location nginx restano ancorate alla radice (`/assets/`, `/api/`, `/avatars/`,
`/branding/`, `/webstudio`) e le chiamate API restano su `/api` (`API_BASE` in
`src/lib/api.ts`).
<!-- VERIFY: la mappatura del prefisso pubblico e le location per un deployment sub-path dietro un reverse proxy esterno non sono descritte nel repository; vanno fornite dall'installazione. -->
Per l'offerta di sorgente AGPL §13, un'installazione
modificata deve impostare `VITE_SOURCE_CODE_URL` al proprio Corresponding
Source.

## Test

Il frontend è l'unico package sulla suite **vitest**.
`vitest.config.ts` usa `environment: "jsdom"`, `globals: true`,
`src/test/setup.ts` (matcher jest-dom e shim jsdom per Radix) e include
`src/**/*.{test,spec}.{ts,tsx}`; i test sono co-locati nel sorgente.

I test importano il glue `@wasm-core` e le suite di parità leggono
`packages/wasm-core/pkg/`: su un clone pulito esegui una volta `pnpm wasm:build`
(il `pnpm test` da root lo fa già tramite l'edge
`@simmetric-chat/wasm-core#build` di `packages/frontend/turbo.json`).

```bash
pnpm --filter @simmetric-chat/frontend test
pnpm --filter @simmetric-chat/frontend test:watch
pnpm --filter @simmetric-chat/frontend typecheck
pnpm --filter @simmetric-chat/frontend lint
```

Oltre alle suite di parità WASM, i test coprono reducer, trasporto SSE, cache,
rigenerazione e i18n. `tsconfig.json` è severo (`exactOptionalPropertyTypes`,
`noUncheckedIndexedAccess`, `noPropertyAccessFromIndexSignature`): un errore di
tipo non è un warning.

## Verifiche manuali

### Chat realtime

Con il backend su `:3000`:

1. accedi e apri una chat esistente (o invia il primo messaggio da `/`);
2. invia un messaggio: i token compaiono in streaming, lo stato del server appare
   sopra il composer e il piano, se presente, sopra la risposta;
3. durante lo streaming il pulsante di invio diventa "stop" e interrompe la
   generazione;
4. su una risposta conclusa, "Rigenera" elimina l'ultima risposta e la richiede
   di nuovo;
5. ricarica la pagina: la cronologia è quella persistita dal server, senza
   messaggi duplicati.

### Superfici del messaggio

Apri una chat con risposte già presenti e controlla:

1. sotto una risposta con fonti, il pulsante "Fonti (n)" espande documento,
   pagina, score e snippet;
2. nella riga azioni compaiono il costo (solo se il server lo ha valorizzato) e
   il badge Online/Air-gapped;
3. una risposta con match DLP mostra l'avviso ambra con il conteggio;
4. i messaggi senza metadata non mostrano nessuna superficie, anche dopo un
   reload.

### Conoscenza

Con il backend su `:3000`:

1. apri `/uploads` (card "Caricamenti" nella pagina `/strumenti`, se la sezione
   `uploads` è abilitata) e carica un file;
2. segui la coda: progresso di caricamento, poi `In attesa → In elaborazione →
   Pronto` nella pagina `/documents`;
3. elimina un documento dalla tabella e conferma la rimozione;
4. senza la sezione `uploads` o `documents` nelle `menuSections`, le rotte
   corrispondenti reindirizzano a `/` tramite `KnowledgeGate`; le card
   "Documenti" e "Caricamenti" di `/strumenti` non dichiarano un `menuSection`,
   quindi restano visibili (la sidebar non le elenca comunque).

### Allegati in chat

Con il backend su `:3000`:

1. in una chat, clicca la graffetta e scegli un file: la chip mostra il progresso
   e poi l'elaborazione;
2. finché l'ingestion non è completata il pulsante di invio resta disabilitato;
3. invia: la bolla utente mostra il documento allegato e la risposta può usarlo
   come fonte;
4. l'allegato resta sul messaggio successivo finché non lo rimuovi con la X;
5. ricarica la pagina: la chip ricompare e l'allegato è ancora attivo; "Rigenera"
   rimanda lo stesso documento.

## i18n

- Ogni stringa visibile vive in `src/i18n/locales/{it,en,es,fr,de,pt,ru,zh}.json`
  con chiavi piatte puntate; `{{...}}` è interpolazione.
- Parità **stretta** su tutte le 8 locale: una nuova chiave deve esistere in ogni
  file. `pnpm --filter @simmetric-chat/frontend i18n:check` verifica chiavi base,
  plurali (derivati da `Intl.PluralRules`) e che ogni `t("…")` letterale risolva.
- Il fallback dei bundle è `en`; il ripiego finale della lingua UI è `it`. Per le
  richieste HTML, `src/server.ts` risolve la lingua effettiva **prima del
  render**: override valido e abilitato nel cookie `simmetric-language`, default
  dell'istanza, prima lingua abilitata, infine `it`. Il fetch della policy usa
  `SSR_API_ORIGIN` (default `http://127.0.0.1:3000`) ed è fail-open.
- Lato server, `src/routes/__root.tsx` renderizza ogni richiesta con un clone
  i18next dedicato; il client si inizializza da `<html lang>`, evitando
  divergenze di idratazione. La selezione esplicita persiste sia nella chiave
  localStorage `simmetric-language` sia nel cookie omonimo; una preferenza
  preesistente solo in localStorage viene copiata nel cookie all'avvio e vale
  dalla richiesta successiva.
- Le locale incluse sono definite in più punti che vanno tenuti allineati:
  `packages/shared/src/constants/uiLanguages.ts` (`UI_LANGUAGE_CODES`, la tupla
  canonica ordinata delle 8 locale), `src/i18n/resources.ts` (i bundle
  effettivamente importati, tipizzati con `satisfies Record<UiLanguageCode, …>`)
  e la lista `LOCALES` hardcoded in `scripts/i18n-check.mjs`. Aggiungere una
  lingua richiede di aggiornare tutti e tre (più l'endonimo nel menu).

## Convenzioni

- Niente `localStorage` a import-time: l'app è renderizzata sul server e gli
  store Zustand `persist` si reidratano dopo il mount.
- Un modulo client che importa `server/**` o `server-only` fa fallire la build
  (`importProtection.behavior: "error"`). Usa `*.server.ts` o
  `@tanstack/react-start/server-only`.
- `src/routeTree.gen.ts` è generato dal plugin TanStack Router a ogni build:
  non modificarlo a mano (oxlint lo ignora).
- Ogni file `.ts`/`.tsx` creato a mano sotto `src/**` inizia con l'header SPDX
  AGPL-3.0-or-later; crea i file e lancia `node scripts/add-headers.cjs` dalla
  root. Lo script salta di proposito `src/routeTree.gen.ts` (generato) e le
  primitive shadcn/ui vendorizzate in `src/components/ui/` (tranne
  `form-field.tsx`) e `src/lib/utils.ts`, che mantengono l'header MIT upstream.
- La configurazione di oxlint vive alla root del repository
  (`.oxlintrc.json`); niente Prettier/Biome. Alcune rule sono `warn`
  intenzionalmente: non "sistemarle" come drive-by.

## Contributing e licenza

Le linee guida complete sono in [CONTRIBUTING.md](../../CONTRIBUTING.md). Il
progetto è distribuito sotto **AGPL-3.0-or-later**: vedi [LICENSE](../../LICENSE)
e [NOTICE](../../NOTICE) alla root del repository.
