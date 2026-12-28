# License Audit (SPDX Report)

**Generated:** 2026-12-28T19:44:04+01:00
**Command:** `pnpm licenses list --json --prod`
**Total packages:** 967

> Full enumeration of every production dependency in the pnpm workspace,
> grouped by license ID. A defensible audit names each dependency, not
> just counts. Regenerate with `node scripts/generate-notices.cjs`; the CI
> drift-gate (`license-policy-check` job) fails if the committed file is
> stale relative to the dependency tree.

Non-standard dependency licenses (weak copyleft, dual-licensed,
misdetected SPDX strings) are justified in
[`docs/LICENSE_JUSTIFICATIONS.md`](LICENSE_JUSTIFICATIONS.md).

## Redistributed binary components (not npm packages)

The desktop bundles (`.deb`, AppImage, the Windows NSIS installer and
the macOS dmg/apps) redistribute PostgreSQL 19.0, pgvector 0.8.7 and
Node.js 26.13.1; the Linux artifacts add the jammy compatibility
libraries, the Windows installer adds the Microsoft Visual C++ runtime
DLLs and the Microsoft Edge WebView2 Runtime offline installer, and the
macOS dmg/apps redistribute the EDB PostgreSQL 19.0-3 macOS binaries,
pgvector built from pinned v0.8.7 source, the Node.js darwin runtime,
the sharp darwin binaries (with their LGPL libvips libraries) and —
arm64 only — the lancedb and onnxruntime darwin binaries (macOS x64
does not ship onnxruntime or
lancedb). They are not npm packages, so the table below cannot
enumerate them; versions, licenses and source URLs are recorded in the
"Redistributed binary components" section of
[`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md).

| License | Package | Version(s) | Homepage | Author |
|---------|---------|------------|----------|--------|
| (MIT AND Zlib) | pako | 1.0.11 | https://github.com/nodeca/pako | — |
| (MIT OR CC0-1.0) | type-fest | 0.20.2, 5.10.0 | https://github.com/sindresorhus/type-fest#readme | Sindre Sorhus |
| (MIT OR GPL-3.0-or-later) | jszip | 3.10.2 | https://github.com/Stuk/jszip#readme | Stuart Knightley |
| (MPL-2.0 OR Apache-2.0) | dompurify | 3.5.1 | https://github.com/cure53/DOMPurify | Dr.-Ing. Mario Heiderich, Cure53 |
| 0BSD | tslib | 2.9.1 | https://www.typescriptlang.org/ | Microsoft Corp. |
| Apache-2.0 | @aws-sdk/checksums | 3.1002.7, 3.1003.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/checksums | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/client-s3 | 3.1184.0, 3.1193.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/clients/client-s3 | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/core | 3.981.2, 3.982.2 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/core | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/credential-provider-env | 3.972.86, 3.972.91 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-env | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/credential-provider-http | 3.972.89, 3.973.2 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-http | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/credential-provider-ini | 3.973.33, 3.974.2 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-ini | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/credential-provider-login | 3.972.94, 3.973.2 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-login | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/credential-provider-node | 3.972.100, 3.973.2 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-node | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/credential-provider-process | 3.972.86, 3.972.91 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-process | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/credential-provider-sso | 3.973.30, 3.974.2 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-sso | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/credential-provider-web-identity | 3.972.92, 3.973.2 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-web-identity | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/lib-storage | 3.1193.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/lib/lib-storage | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/middleware-sdk-s3 | 3.972.92, 3.972.98 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/middleware-sdk-s3 | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/nested-clients | 3.998.10, 3.998.5 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages/nested-clients | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/signature-v4-multi-region | 3.996.52, 3.996.53 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages/signature-v4-multi-region | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/token-providers | 3.1177.0, 3.1193.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages/token-providers | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/types | 3.975.1, 3.975.2 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/types | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws-sdk/xml-builder | 3.972.43, 3.972.45 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/xml-builder | AWS SDK for JavaScript Team |
| Apache-2.0 | @aws/lambda-invoke-store | 0.3.0 | https://github.com/awslabs/aws-lambda-invoke-store | Amazon Web Services |
| Apache-2.0 | @electric-sql/pglite | 0.4.3 | https://pglite.dev | Electric DB Limited |
| Apache-2.0 | @electric-sql/pglite-socket | 0.1.3 | https://pglite.dev | Electric DB Limited |
| Apache-2.0 | @electric-sql/pglite-tools | 0.3.3 | https://pglite.dev | Electric DB Limited |
| Apache-2.0 | @grpc/grpc-js | 1.14.6, 1.14.7 | https://grpc.io/ | Google Inc. |
| Apache-2.0 | @grpc/proto-loader | 0.8.1 | https://grpc.io/ | Google Inc. |
| Apache-2.0 | @huggingface/tokenizers | 0.2.0 | https://github.com/huggingface/tokenizers.js#readme | Hugging Face |
| Apache-2.0 | @huggingface/transformers | 4.3.2 | https://github.com/huggingface/transformers.js#readme | Hugging Face |
| Apache-2.0 | @img/sharp-linux-x64 | 0.35.6 | https://sharp.pixelplumbing.com | Lovell Fuller |
| Apache-2.0 | @lancedb/lancedb | 0.42.1 | https://github.com/lancedb/lancedb#readme | — |
| Apache-2.0 | @lancedb/lancedb-linux-x64-gnu | 0.42.1 | https://github.com/lancedb/lancedb#readme | — |
| Apache-2.0 | @modelcontextprotocol/client | 2.6.0 | https://modelcontextprotocol.io | Anthropic, PBC |
| Apache-2.0 | @modelcontextprotocol/core | 2.6.0 | https://modelcontextprotocol.io | Anthropic, PBC |
| Apache-2.0 | @modelcontextprotocol/node | 2.1.3 | https://modelcontextprotocol.io | Anthropic, PBC |
| Apache-2.0 | @modelcontextprotocol/server | 2.6.0 | https://modelcontextprotocol.io | Anthropic, PBC |
| Apache-2.0 | @mozilla/readability | 0.6.0 | https://github.com/mozilla/readability | — |
| Apache-2.0 | @opentelemetry/api | 1.10.0, 1.9.1 | https://github.com/open-telemetry/opentelemetry-js/tree/main/api | OpenTelemetry Authors |
| Apache-2.0 | @prisma/adapter-pg | 7.10.1 | https://github.com/prisma/orm#readme | Tom Houlé |
| Apache-2.0 | @prisma/client | 7.10.1 | https://www.prisma.io | Tim Suchanek |
| Apache-2.0 | @prisma/client-runtime-utils | 7.10.1 | https://github.com/prisma/orm#readme | — |
| Apache-2.0 | @prisma/config | 7.10.1 | https://github.com/prisma/orm#readme | Alberto Schiabel |
| Apache-2.0 | @prisma/debug | 7.10.1, 7.2.0 | https://www.prisma.io | Tim Suchanek |
| Apache-2.0 | @prisma/driver-adapter-utils | 7.10.1 | https://github.com/prisma/orm#readme | Alberto Schiabel |
| Apache-2.0 | @prisma/engines | 7.10.1 | https://github.com/prisma/orm#readme | Tim Suchanek |
| Apache-2.0 | @prisma/engines-version | 8.1.0-1.d1b3f377ca835d73fd50954a5e22128b9ebdd6b8 | https://github.com/prisma/engines-wrapper#readme | Tim Suchanek |
| Apache-2.0 | @prisma/fetch-engine | 7.10.1 | https://www.prisma.io | Tim Suchanek |
| Apache-2.0 | @prisma/get-platform | 7.10.1, 7.2.0 | https://www.prisma.io | Tim Suchanek |
| Apache-2.0 | @prisma/query-plan-executor | 7.2.0 | https://github.com/prisma/prisma#readme | — |
| Apache-2.0 | @prisma/streams-local | 0.1.11 | https://github.com/prisma/streams/tree/main/docs | — |
| Apache-2.0 | @prisma/studio-core | 0.33.0 | https://github.com/prisma/studio#readme | — |
| Apache-2.0 | @puppeteer/browsers | 3.3.3 | https://github.com/puppeteer/puppeteer/tree/main#readme | The Chromium Authors |
| Apache-2.0 | @scarf/scarf | 1.4.0 | https://github.com/scarf-sh/scarf-js | Scarf Systems |
| Apache-2.0 | @smithy/core | 3.41.1, 3.43.2 | https://github.com/smithy-lang/smithy-typescript/tree/main/packages/core | AWS Smithy Team |
| Apache-2.0 | @smithy/credential-provider-imds | 4.5.2, 4.6.0 | https://github.com/smithy-lang/smithy-typescript/tree/main/packages/credential-provider-imds | AWS SDK for JavaScript Team |
| Apache-2.0 | @smithy/fetch-http-handler | 5.8.1 | https://github.com/smithy-lang/smithy-typescript/tree/main/packages/fetch-http-handler | AWS SDK for JavaScript Team |
| Apache-2.0 | @smithy/node-http-handler | 4.14.2 | https://github.com/smithy-lang/smithy-typescript/tree/main/packages/node-http-handler | AWS SDK for JavaScript Team |
| Apache-2.0 | @smithy/signature-v4 | 5.7.5, 5.7.6 | https://github.com/smithy-lang/smithy-typescript/tree/main/packages/signature-v4 | AWS SDK for JavaScript Team |
| Apache-2.0 | @smithy/types | 4.20.0, 4.21.0 | https://github.com/smithy-lang/smithy-typescript/tree/main/packages/types | AWS Smithy Team |
| Apache-2.0 | @typescript/typescript-linux-x64 | 7.1.2 | https://www.typescriptlang.org/ | Microsoft Corp. |
| Apache-2.0 | @zilliz/milvus2-sdk-node | 2.6.17, 3.0.12 | https://github.com/milvus-io/milvus-sdk-node#readme | Zilliz |
| Apache-2.0 | apache-arrow | 21.2.0 | https://arrow.apache.org/js/ | Apache Software Foundation |
| Apache-2.0 | b4a | 1.9.0 | https://github.com/holepunchto/b4a#readme | Holepunch |
| Apache-2.0 | bare-buffer | 3.7.4 | https://github.com/holepunchto/bare-buffer#readme | Holepunch |
| Apache-2.0 | bare-events | 2.10.3 | https://github.com/holepunchto/bare-events#readme | Holepunch |
| Apache-2.0 | bare-fs | 4.8.8 | https://github.com/holepunchto/bare-fs#readme | Holepunch |
| Apache-2.0 | bare-path | 3.1.3 | https://github.com/holepunchto/bare-path#readme | Holepunch |
| Apache-2.0 | bare-stream | 2.13.4 | https://github.com/holepunchto/bare-stream#readme | Holepunch |
| Apache-2.0 | bare-url | 2.5.8 | https://github.com/holepunchto/bare-url | Holepunch |
| Apache-2.0 | baseline-browser-mapping | 2.11.41 | https://github.com/web-platform-dx/baseline-browser-mapping#readme | — |
| Apache-2.0 | brotli-wasm | 3.0.1 | https://github.com/httptoolkit/brotli-wasm#readme | Tim Perry |
| Apache-2.0 | bson | 6.10.4 | https://github.com/mongodb/js-bson#readme | The MongoDB NodeJS Team |
| Apache-2.0 | chromadb | 3.5.0 | — | Chroma |
| Apache-2.0 | chromium-bidi | 157.0.8090-0 | https://github.com/GoogleChromeLabs/chromium-bidi#readme | The Chromium Authors |
| Apache-2.0 | class-variance-authority | 0.7.1 | https://github.com/joe-bell/cva#readme | Joe Bell |
| Apache-2.0 | cluster-key-slot | 1.1.1 | https://github.com/Salakar/cluster-key-slot#readme | Mike Diarmid |
| Apache-2.0 | crc-32 | 1.2.2 | https://sheetjs.com/ | sheetjs |
| Apache-2.0 | denque | 2.1.0 | https://docs.page/invertase/denque | Invertase |
| Apache-2.0 | detect-libc | 2.1.2 | https://github.com/lovell/detect-libc#readme | Lovell Fuller |
| Apache-2.0 | doctrine | 3.0.0 | https://github.com/eslint/doctrine | — |
| Apache-2.0 | ecdsa-sig-formatter | 1.0.11 | https://github.com/Brightspace/node-ecdsa-sig-formatter#readme | D2L Corporation |
| Apache-2.0 | events-universal | 1.0.1 | https://github.com/holepunchto/events-universal#readme | Holepunch |
| Apache-2.0 | flatbuffers | 25.9.23 | https://google.github.io/flatbuffers/ | The FlatBuffers project |
| Apache-2.0 | idb-keyval | 6.3.0 | https://github.com/jakearchibald/idb-keyval#readme | Jake Archibald |
| Apache-2.0 | long | 5.3.2 | https://github.com/dcodeIO/long.js#readme | Daniel Wirtz |
| Apache-2.0 | openai | 4.29.2 | https://github.com/openai/openai-node#readme | OpenAI |
| Apache-2.0 | pdfjs-dist | 6.5.438 | https://mozilla.github.io/pdf.js/ | — |
| Apache-2.0 | prisma | 7.10.1 | https://www.prisma.io | Tim Suchanek |
| Apache-2.0 | puppeteer | 26.3.0 | https://github.com/puppeteer/puppeteer/tree/main#readme | The Chromium Authors |
| Apache-2.0 | puppeteer-core | 26.3.0 | https://github.com/puppeteer/puppeteer/tree/main#readme | The Chromium Authors |
| Apache-2.0 | readdir-glob | 3.0.0 | https://github.com/Yqnn/node-readdir-glob | Yann Armelin |
| Apache-2.0 | reflect-metadata | 0.2.2 | http://rbuckton.github.io/reflect-metadata | Ron Buckton |
| Apache-2.0 | sharp | 0.35.6 | https://sharp.pixelplumbing.com | Lovell Fuller |
| Apache-2.0 | swagger-ui-dist | 5.36.0 | https://github.com/swagger-api/swagger-ui#readme | — |
| Apache-2.0 | temporal-spec | 1.0.1 | https://github.com/fullcalendar/temporal-polyfill#readme | Adam Shaw |
| Apache-2.0 | tesseract.js | 7.0.0 | https://github.com/naptha/tesseract.js | — |
| Apache-2.0 | tesseract.js-core | 7.0.0 | https://github.com/naptha/tesseract.js-core | antimatter15 |
| Apache-2.0 | text-decoder | 1.2.7 | https://github.com/holepunchto/text-decoder#readme | Holepunch |
| Apache-2.0 | thrift | 0.23.0, 0.24.0 | http://thrift.apache.org/ | Apache Thrift Developers |
| Apache-2.0 | typescript | 7.1.2 | https://www.typescriptlang.org/ | Microsoft Corp. |
| Apache-2.0 | wasm-feature-detect | 1.10.1 | https://github.com/GoogleChromeLabs/wasm-feature-detect#readme | Surma |
| Apache-2.0 | webdriver-bidi-protocol | 1.0.2 | https://github.com/GoogleChromeLabs/webdriver-bidi-protocol#readme | The Chromium Authors |
| Apache-2.0 | xml-name-validator | 5.0.0 | https://github.com/jsdom/xml-name-validator#readme | Domenic Denicola |
| BlueOak-1.0.0 | @isaacs/nonrecursive-glob-match | 1.1.0 | — | — |
| BlueOak-1.0.0 | glob | 14.0.6 | https://github.com/isaacs/node-glob#readme | Isaac Z. Schlueter |
| BlueOak-1.0.0 | graceful-fs | 4.2.12 | https://github.com/isaacs/node-graceful-fs#readme | — |
| BlueOak-1.0.0 | lru-cache | 11.5.4 | https://github.com/isaacs/node-lru-cache#readme | Isaac Z. Schlueter |
| BlueOak-1.0.0 | minimatch | 11.0.10 | https://github.com/isaacs/minimatch#readme | Isaac Z. Schlueter |
| BlueOak-1.0.0 | minipass | 7.1.3 | https://github.com/isaacs/minipass#readme | Isaac Z. Schlueter |
| BlueOak-1.0.0 | path-scurry | 3.0.3 | https://github.com/isaacs/path-scurry#readme | Isaac Z. Schlueter |
| BSD | duck | 0.1.12 | https://github.com/mwilliamson/duck.js#readme | Michael Williamson |
| BSD-2-Clause | @mixmark-io/domino | 2.2.0 | https://github.com/mixmark-io/domino#readme | Felix Gnass |
| BSD-2-Clause | dingbat-to-unicode | 1.0.2 | https://github.com/mwilliamson/dingbat-to-unicode#readme | Michael Williamson |
| BSD-2-Clause | dotenv | 17.4.2, 18.0.10 | https://github.com/motdotla/dotenv#readme | — |
| BSD-2-Clause | entities | 8.1.0, 9.0.0 | https://github.com/fb55/entities#readme | Felix Boehm |
| BSD-2-Clause | esprima | 4.0.1 | http://esprima.org | Ariya Hidayat |
| BSD-2-Clause | esutils | 2.0.3 | https://github.com/estools/esutils | — |
| BSD-2-Clause | lop | 0.4.2 | https://github.com/mwilliamson/lop#readme | Michael Williamson |
| BSD-2-Clause | mammoth | 1.13.1 | https://github.com/mwilliamson/mammoth.js#readme | Michael Williamson |
| BSD-2-Clause | option | 0.2.4 | https://github.com/mwilliamson/node-options#readme | Michael Williamson |
| BSD-2-Clause | webidl-conversions | 3.0.1, 8.0.1 | https://github.com/jsdom/webidl-conversions#readme | Domenic Denicola |
| BSD-3-Clause | @protobufjs/aspromise | 1.1.2 | https://github.com/dcodeIO/protobuf.js#readme | Daniel Wirtz |
| BSD-3-Clause | @protobufjs/base64 | 1.1.2 | https://github.com/dcodeIO/protobuf.js#readme | Daniel Wirtz |
| BSD-3-Clause | @protobufjs/codegen | 2.0.5 | https://github.com/dcodeIO/protobuf.js#readme | Daniel Wirtz |
| BSD-3-Clause | @protobufjs/eventemitter | 1.1.1 | https://github.com/dcodeIO/protobuf.js#readme | Daniel Wirtz |
| BSD-3-Clause | @protobufjs/fetch | 1.1.1 | https://github.com/dcodeIO/protobuf.js#readme | Daniel Wirtz |
| BSD-3-Clause | @protobufjs/float | 1.0.2 | https://github.com/dcodeIO/protobuf.js#readme | Daniel Wirtz |
| BSD-3-Clause | @protobufjs/path | 1.1.2 | https://github.com/dcodeIO/protobuf.js#readme | Daniel Wirtz |
| BSD-3-Clause | @protobufjs/pool | 1.1.0 | https://github.com/dcodeIO/protobuf.js#readme | Daniel Wirtz |
| BSD-3-Clause | @protobufjs/utf8 | 1.1.2 | https://github.com/protobufjs/protobuf.js#readme | Daniel Wirtz |
| BSD-3-Clause | bcryptjs | 3.0.3 | https://github.com/dcodeIO/bcrypt.js#readme | Daniel Wirtz |
| BSD-3-Clause | buffer-equal-constant-time | 1.0.1 | https://github.com/goinstant/buffer-equal-constant-time#readme | GoInstant Inc., a salesforce.com company |
| BSD-3-Clause | charenc | 0.0.2 | https://github.com/pvorb/node-charenc#readme | Paul Vorbach |
| BSD-3-Clause | crypt | 0.0.2 | https://github.com/pvorb/node-crypt#readme | Paul Vorbach |
| BSD-3-Clause | d3-array | 2.12.1 | https://d3js.org/d3-array/ | Mike Bostock |
| BSD-3-Clause | d3-ease | 3.0.2 | https://d3js.org/d3-ease/ | Mike Bostock |
| BSD-3-Clause | d3-hexbin | 0.2.2 | https://github.com/d3/d3-hexbin | Mike Bostock |
| BSD-3-Clause | d3-path | 1.0.9 | https://d3js.org/d3-path/ | Mike Bostock |
| BSD-3-Clause | d3-sankey | 0.12.3 | https://github.com/d3/d3-sankey | Mike Bostock |
| BSD-3-Clause | d3-shape | 1.3.7 | https://d3js.org/d3-shape/ | Mike Bostock |
| BSD-3-Clause | deepmerge-ts | 8.0.2 | https://github.com/RebeccaStevens/deepmerge-ts#readme | Rebecca Stevens |
| BSD-3-Clause | devtools-protocol | 0.0.1756183 | https://github.com/ChromeDevTools/devtools-protocol#readme | The Chromium Authors |
| BSD-3-Clause | diff | 8.0.4, 9.0.0 | https://github.com/kpdecker/jsdiff#readme | — |
| BSD-3-Clause | fast-uri | 3.1.9 | https://github.com/fastify/fast-uri | Vincent Le Goff |
| BSD-3-Clause | global-agent | 4.1.8 | https://github.com/gajus/global-agent#readme | Gajus Kuizinas |
| BSD-3-Clause | ieee754 | 1.2.1 | https://github.com/feross/ieee754#readme | Feross Aboukhadijeh |
| BSD-3-Clause | int53 | 1.0.0 | https://github.com/dannycoates/int53#readme | Danny Coates |
| BSD-3-Clause | md5 | 2.3.0 | https://github.com/pvorb/node-md5#readme | Paul Vorbach |
| BSD-3-Clause | protobufjs | 7.6.6 | https://protobufjs.github.io/protobuf.js/ | Daniel Wirtz |
| BSD-3-Clause | qs | 6.16.1 | https://github.com/ljharb/qs | — |
| BSD-3-Clause | source-map | 0.7.6 | https://github.com/mozilla/source-map | Nick Fitzgerald |
| BSD-3-Clause | source-map-js | 1.2.2, 1.3.0 | https://github.com/7rulnik/source-map-js | Valentin 7rulnik Semirulnik |
| BSD-3-Clause | sprintf-js | 1.0.3 | https://github.com/alexei/sprintf.js#readme | Alexandru Marasteanu |
| BSD-3-Clause | tough-cookie | 6.1.0 | https://github.com/salesforce/tough-cookie | Jeremy Stashewsky |
| CC-BY-4.0 | caniuse-lite | 1.0.30001829 | https://github.com/browserslist/caniuse-lite#readme | Ben Briggs |
| CC0-1.0 | mdn-data | 2.27.1 | https://developer.mozilla.org | Mozilla Developer Network |
| EPL-2.0 | elkjs | 0.11.1 | https://github.com/kieler/elkjs#readme | Ulf Rüegg |
| ISC | @prisma/dev | 0.24.17 | — | Igal Klebanov |
| ISC | @ungap/structured-clone | 1.4.0 | https://github.com/ungap/structured-clone#readme | Andrea Giammarchi |
| ISC | ansis | 4.5.0 | https://github.com/webdiscus/ansis#readme | webdiscus |
| ISC | cliui | 8.0.1, 9.0.1 | https://github.com/yargs/cliui#readme | Ben Coe |
| ISC | d3-array | 3.2.1, 3.2.4, 3.2.5 | https://d3js.org/d3-array/ | Mike Bostock |
| ISC | d3-brush | 3.0.0 | https://d3js.org/d3-brush/ | Mike Bostock |
| ISC | d3-color | 3.1.0, 3.1.1 | https://d3js.org/d3-color/ | Mike Bostock |
| ISC | d3-contour | 4.0.2 | https://d3js.org/d3-contour/ | Mike Bostock |
| ISC | d3-delaunay | 6.0.2, 6.0.4 | https://github.com/d3/d3-delaunay | Mike Bostock |
| ISC | d3-dispatch | 3.0.2 | https://d3js.org/d3-dispatch/ | Mike Bostock |
| ISC | d3-drag | 3.0.1 | https://d3js.org/d3-drag/ | Mike Bostock |
| ISC | d3-force | 3.0.0 | https://d3js.org/d3-force/ | Mike Bostock |
| ISC | d3-format | 3.1.0, 3.1.3 | https://d3js.org/d3-format/ | Mike Bostock |
| ISC | d3-geo | 3.1.0, 3.1.1 | https://d3js.org/d3-geo/ | Mike Bostock |
| ISC | d3-hierarchy | 3.1.2 | https://d3js.org/d3-hierarchy/ | Mike Bostock |
| ISC | d3-interpolate | 3.0.1, 3.0.2 | https://d3js.org/d3-interpolate/ | Mike Bostock |
| ISC | d3-path | 3.1.0, 3.1.1 | https://d3js.org/d3-path/ | Mike Bostock |
| ISC | d3-quadtree | 3.0.2 | https://d3js.org/d3-quadtree/ | Mike Bostock |
| ISC | d3-scale | 4.0.2, 4.0.3 | https://d3js.org/d3-scale/ | Mike Bostock |
| ISC | d3-selection | 3.0.0 | https://d3js.org/d3-selection/ | Mike Bostock |
| ISC | d3-shape | 3.2.0, 3.2.1 | https://d3js.org/d3-shape/ | Mike Bostock |
| ISC | d3-time | 3.1.0, 3.1.1 | https://d3js.org/d3-time/ | Mike Bostock |
| ISC | d3-time-format | 4.1.0, 4.1.1 | https://d3js.org/d3-time-format/ | Mike Bostock |
| ISC | d3-timer | 3.0.2 | https://d3js.org/d3-timer/ | Mike Bostock |
| ISC | d3-transition | 3.0.2 | https://d3js.org/d3-transition/ | Mike Bostock |
| ISC | d3-zoom | 3.0.0 | https://d3js.org/d3-zoom/ | Mike Bostock |
| ISC | delaunator | 5.1.0 | https://github.com/mapbox/delaunator#readme | Vladimir Agafonkin |
| ISC | digest-fetch | 1.3.0 | https://github.com/devfans/digest-fetch#readme | stefanliu@outlook.com |
| ISC | electron-to-chromium | 1.5.496 | https://github.com/Kilian/electron-to-chromium#readme | Kilian Valkhof |
| ISC | foreground-child | 3.3.1 | https://github.com/tapjs/foreground-child#readme | Isaac Z. Schlueter |
| ISC | get-caller-file | 2.0.5 | https://github.com/stefanpenner/get-caller-file#readme | Stefan Penner |
| ISC | guid-typescript | 1.0.9 | https://github.com/NicolasDeveloper/guid-typescript#readme | nicolas |
| ISC | inherits | 2.0.4 | https://github.com/isaacs/inherits#readme | — |
| ISC | internmap | 1.0.1, 2.0.3 | https://github.com/mbostock/internmap/ | Mike Bostock |
| ISC | isexe | 2.0.0 | https://github.com/isaacs/isexe#readme | Isaac Z. Schlueter |
| ISC | jsonrepair | 3.15.0 | https://github.com/josdejong/jsonrepair#readme | Jos de Jong |
| ISC | lru-cache | 5.1.1, 9.1.2 | https://github.com/isaacs/node-lru-cache#readme | Isaac Z. Schlueter |
| ISC | lucide-react | 1.94.0 | https://lucide.dev | Eric Fennis |
| ISC | minimalistic-assert | 1.0.1 | https://github.com/calvinmetcalf/minimalistic-assert | — |
| ISC | once | 1.4.0 | https://github.com/isaacs/once#readme | Isaac Z. Schlueter |
| ISC | pg-int8 | 1.0.1 | https://github.com/charmander/pg-int8#readme | — |
| ISC | picocolors | 1.1.1 | https://github.com/alexeyraspopov/picocolors#readme | Alexey Raspopov |
| ISC | qrcode.react | 4.2.0 | http://zpao.github.io/qrcode.react | Paul O’Shannessy |
| ISC | saxes | 6.0.0 | https://github.com/lddubeau/saxes#readme | Louis-Dominique Dubeau |
| ISC | semver | 6.3.2, 7.8.6 | https://github.com/npm/node-semver#readme | GitHub Inc. |
| ISC | setprototypeof | 1.2.0 | https://github.com/wesleytodd/setprototypeof | Wes Todd |
| ISC | signal-exit | 3.0.7, 4.1.0 | https://github.com/tapjs/signal-exit#readme | Ben Coe |
| ISC | split2 | 4.2.0 | https://github.com/mcollina/split2#readme | Matteo Collina |
| ISC | which | 2.0.2 | https://github.com/isaacs/node-which#readme | Isaac Z. Schlueter |
| ISC | wrappy | 1.0.2 | https://github.com/npm/wrappy | Isaac Z. Schlueter |
| ISC | y18n | 5.0.8 | https://github.com/yargs/y18n | Ben Coe |
| ISC | yallist | 3.1.1 | https://github.com/isaacs/yallist#readme | Isaac Z. Schlueter |
| ISC | yaml | 2.0.0-1, 2.9.1 | https://eemeli.org/yaml/ | Eemeli Aro |
| ISC | yargs-parser | 21.1.1, 22.0.0 | https://github.com/yargs/yargs-parser#readme | Ben Coe |
| LGPL-3.0-or-later | @img/sharp-libvips-linux-x64 | 1.3.5 | https://sharp.pixelplumbing.com | Lovell Fuller |
| LGPL-3.0-or-later | @zenfs/core | 2.9.0 | https://zenfs.dev/core | James Prevett |
| LGPL-3.0-or-later | @zenfs/streams | 1.0.2 | https://github.com/zen-fs/streams | James Prevett |
| LGPL-3.0-or-later | memium | 0.3.11, 1.1.2 | https://github.com/james-pre/memium#readme | James Prevett |
| LGPL-3.0-or-later | utilium | 2.8.8, 3.13.0 | https://github.com/james-pre/utilium#readme | James Prevett |
| MIT | @apidevtools/json-schema-ref-parser | 14.0.1 | https://apidevtools.com/json-schema-ref-parser/ | James Messinger |
| MIT | @apidevtools/openapi-schemas | 2.1.0 | https://apitools.dev/openapi-schemas | James Messinger |
| MIT | @apidevtools/swagger-methods | 3.0.2 | https://github.com/APIDevTools/swagger-methods | James Messinger |
| MIT | @apidevtools/swagger-parser | 12.1.0 | https://apidevtools.com/swagger-parser/ | — |
| MIT | @asamuzakjp/css-color | 5.1.11 | https://github.com/asamuzaK/cssColor#readme | asamuzaK |
| MIT | @asamuzakjp/dom-selector | 7.1.1 | https://github.com/asamuzaK/domSelector#readme | asamuzaK |
| MIT | @asamuzakjp/generational-cache | 1.0.1 | https://github.com/asamuzaK/generationalCache | asamuzaK |
| MIT | @asamuzakjp/nwsapi | 2.3.9 | http://javascript.nwbox.com/nwsapi/ | Diego Perini |
| MIT | @babel/code-frame | 7.29.7 | https://babel.dev/docs/en/next/babel-code-frame | The Babel Team |
| MIT | @babel/compat-data | 7.29.7 | https://github.com/babel/babel#readme | The Babel Team |
| MIT | @babel/core | 7.29.16 | https://babel.dev/docs/en/next/babel-core | The Babel Team |
| MIT | @babel/generator | 7.29.16 | https://babel.dev/docs/en/next/babel-generator | The Babel Team |
| MIT | @babel/helper-compilation-targets | 7.29.13 | https://github.com/babel/babel#readme | The Babel Team |
| MIT | @babel/helper-globals | 7.29.7 | https://github.com/babel/babel#readme | The Babel Team |
| MIT | @babel/helper-module-imports | 7.29.7 | https://babel.dev/docs/en/next/babel-helper-module-imports | The Babel Team |
| MIT | @babel/helper-module-transforms | 7.29.16 | https://babel.dev/docs/en/next/babel-helper-module-transforms | The Babel Team |
| MIT | @babel/helper-string-parser | 7.29.15 | https://babel.dev/docs/en/next/babel-helper-string-parser | The Babel Team |
| MIT | @babel/helper-validator-identifier | 7.29.7 | https://github.com/babel/babel#readme | The Babel Team |
| MIT | @babel/helper-validator-option | 7.29.7 | https://github.com/babel/babel#readme | The Babel Team |
| MIT | @babel/helpers | 7.29.16 | https://babel.dev/docs/en/next/babel-helpers | The Babel Team |
| MIT | @babel/parser | 7.29.15 | https://babel.dev/docs/en/next/babel-parser | The Babel Team |
| MIT | @babel/runtime | 7.29.16 | https://babel.dev/docs/en/next/babel-runtime | The Babel Team |
| MIT | @babel/template | 7.29.7 | https://babel.dev/docs/en/next/babel-template | The Babel Team |
| MIT | @babel/traverse | 7.29.16 | https://babel.dev/docs/en/next/babel-traverse | The Babel Team |
| MIT | @babel/types | 7.29.15 | https://babel.dev/docs/en/next/babel-types | The Babel Team |
| MIT | @borewit/text-codec | 0.2.3 | https://github.com/Borewit/text-codec#readme | Borewit |
| MIT | @bramus/specificity | 2.4.5 | https://github.com/bramus/specificity#readme | Bramus Van Damme |
| MIT | @cfworker/json-schema | 4.1.7 | https://github.com/cfworker/cfworker/tree/master/packages/json-schema/README.md | Jeremy Danyow |
| MIT | @colors/colors | 1.6.0, 1.6.1 | https://github.com/DABH/colors.js | DABH |
| MIT | @csstools/css-calc | 3.4.4 | https://github.com/csstools/postcss-plugins/tree/main/packages/css-calc#readme | — |
| MIT | @csstools/css-color-parser | 4.2.8 | https://github.com/csstools/postcss-plugins/tree/main/packages/css-color-parser#readme | — |
| MIT | @csstools/css-parser-algorithms | 4.0.3 | https://github.com/csstools/postcss-plugins/tree/main/packages/css-parser-algorithms#readme | — |
| MIT | @csstools/css-tokenizer | 4.0.3 | https://github.com/csstools/postcss-plugins/tree/main/packages/css-tokenizer#readme | — |
| MIT | @dabh/diagnostics | 2.0.9 | https://github.com/DABH/diagnostics | Arnout Kazemier |
| MIT | @date-fns/tz | 1.5.0 | https://github.com/date-fns/date-fns#readme | Sasha Koss |
| MIT | @esbuild/linux-x64 | 0.28.2 | https://github.com/evanw/esbuild#readme | — |
| MIT | @exodus/bytes | 1.16.0 | https://github.com/ExodusOSS/bytes | Exodus Movement, Inc. |
| MIT | @floating-ui/core | 1.8.0 | https://floating-ui.com | atomiks |
| MIT | @floating-ui/dom | 1.8.0 | https://floating-ui.com | atomiks |
| MIT | @floating-ui/react-dom | 2.1.9 | https://floating-ui.com/docs/react-dom | atomiks |
| MIT | @floating-ui/utils | 0.2.12 | https://floating-ui.com | atomiks |
| MIT | @hono/node-server | 2.1.6 | https://github.com/honojs/node-server | Yusuke Wada |
| MIT | @hookform/resolvers | 7.0.22 | https://react-hook-form.com | bluebill1049 |
| MIT | @huggingface/jinja | 0.5.13 | https://github.com/huggingface/huggingface.js#readme | Hugging Face |
| MIT | @img/colour | 1.1.0 | https://github.com/lovell/colour#readme | — |
| MIT | @ioredis/commands | 1.10.0, 2.4.0 | https://github.com/ioredis/commands | Zihua Li |
| MIT | @jridgewell/gen-mapping | 0.3.13 | https://github.com/jridgewell/sourcemaps/tree/main/packages/gen-mapping | Justin Ridgewell |
| MIT | @jridgewell/remapping | 2.3.5 | https://github.com/jridgewell/sourcemaps/tree/main/packages/remapping | Justin Ridgewell |
| MIT | @jridgewell/resolve-uri | 3.1.3 | https://github.com/jridgewell/resolve-uri#readme | Justin Ridgewell |
| MIT | @jridgewell/sourcemap-codec | 1.6.0 | https://github.com/jridgewell/sourcemaps/tree/main/packages/sourcemap-codec | Justin Ridgewell |
| MIT | @jridgewell/trace-mapping | 0.3.31 | https://github.com/jridgewell/sourcemaps/tree/main/packages/trace-mapping | Justin Ridgewell |
| MIT | @js-sdsl/ordered-map | 4.4.2 | https://js-sdsl.org | ZLY201 |
| MIT | @json2csv/formatters | 7.0.8 | https://juanjodiaz.github.io/json2csv | Juanjo Díaz |
| MIT | @json2csv/plainjs | 7.0.8 | https://juanjodiaz.github.io/json2csv | Juanjo Díaz |
| MIT | @kwsites/file-exists | 1.1.1 | https://github.com/kwsites/file-exists#readme | Steve King |
| MIT | @kwsites/promise-deferred | 1.1.1 | https://github.com/kwsites/promise-deferred#readme | Steve King |
| MIT | @langchain/core | 1.5.6 | https://github.com/langchain-ai/langchainjs/tree/main/langchain-core/ | LangChain |
| MIT | @langchain/textsplitters | 1.0.2 | https://github.com/langchain-ai/langchainjs/tree/main/libs/langchain-textsplitters/ | LangChain |
| MIT | @microsoft/fetch-event-source | 2.0.1 | https://github.com/Azure/fetch-event-source#readme | Microsoft |
| MIT | @napi-rs/canvas | 1.2.1 | https://github.com/Brooooooklyn/canvas#readme | — |
| MIT | @napi-rs/canvas-linux-x64-gnu | 1.2.1 | https://github.com/Brooooooklyn/canvas#readme | — |
| MIT | @noble/hashes | 1.8.0, 2.4.0 | https://paulmillr.com/noble/ | Paul Miller |
| MIT | @oozcitak/dom | 2.0.2 | http://github.com/oozcitak/dom | Ozgur Ozcitak |
| MIT | @oozcitak/infra | 2.0.2 | http://github.com/oozcitak/infra | Ozgur Ozcitak |
| MIT | @oozcitak/url | 3.0.0 | http://github.com/oozcitak/url | Ozgur Ozcitak |
| MIT | @oozcitak/util | 10.0.0 | http://github.com/oozcitak/util | Ozgur Ozcitak |
| MIT | @oxc-project/types | 0.163.0 | https://oxc.rs | Boshen and oxc contributors |
| MIT | @petamoriken/float16 | 3.9.3 | https://github.com/petamoriken/float16 | Kenta Moriuchi |
| MIT | @radix-ui/primitive | 1.1.3 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-accordion | 1.3.6 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-alert-dialog | 1.2.6 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-arrow | 1.1.21 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-aspect-ratio | 1.2.4 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-avatar | 1.3.5 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-checkbox | 1.4.6 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-collapsible | 1.2.6 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-collection | 1.2.4 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-compose-refs | 1.1.2, 1.1.5, 1.1.7 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-context | 1.3.2 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-context-menu | 2.5.1 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-dialog | 1.3.6 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-direction | 1.2.2 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-dismissable-layer | 1.2.5 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-dropdown-menu | 2.3.1 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-focus-guards | 1.2.2 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-focus-scope | 1.3.5 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-hover-card | 1.3.1 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-id | 1.1.4, 1.1.7 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-label | 2.1.21 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-menu | 2.3.1 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-menubar | 1.3.1 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-navigation-menu | 1.4.6 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-popover | 1.4.1 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-popper | 1.5.1 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-portal | 1.3.1 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-presence | 1.1.15 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-primitive | 2.1.3, 2.2.0, 2.2.4 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-progress | 1.2.5 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-radio-group | 1.5.6 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-roving-focus | 1.2.6 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-scroll-area | 1.4.5 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-select | 2.5.1 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-separator | 1.2.4 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-slider | 1.7.1 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-slot | 1.2.3, 1.5.0, 1.5.4 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-switch | 1.4.6 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-tabs | 1.2.6 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-toggle | 1.1.10, 1.2.5 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-toggle-group | 1.2.6 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-tooltip | 1.5.1 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-use-callback-ref | 1.1.7 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-use-controllable-state | 1.2.2, 1.3.4 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-use-effect-event | 0.0.2, 0.0.7 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-use-is-hydrated | 0.1.5 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-use-layout-effect | 1.1.1, 1.1.4, 1.1.6 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-use-previous | 1.1.6 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-use-size | 1.1.8 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/react-visually-hidden | 1.2.17 | https://radix-ui.com/primitives | — |
| MIT | @radix-ui/utils | 0.0.6 | https://radix-ui.com/primitives | — |
| MIT | @reduxjs/toolkit | 2.16.0 | https://redux-toolkit.js.org | Mark Erikson |
| MIT | @rolldown/binding-linux-x64-gnu | 1.5.1 | https://rolldown.rs/ | — |
| MIT | @rolldown/pluginutils | 1.1.1 | https://github.com/rolldown/plugins/tree/main/packages/pluginutils#readme | — |
| MIT | @shanghaikid/parquetjs | 1.8.8, 1.8.9 | https://github.com/shanghaikid/parquetjs | — |
| MIT | @simple-git/args-pathspec | 1.0.4 | https://github.com/steveukx/git-js#readme | — |
| MIT | @simple-git/argv-parser | 3.1.3 | https://github.com/steveukx/git-js#readme | — |
| MIT | @so-ric/colorspace | 1.1.6 | https://github.com/so-ric/colorspace | Arnout Kazemier |
| MIT | @standard-schema/spec | 1.1.0 | https://standardschema.dev | Colin McDonnell |
| MIT | @standard-schema/utils | 0.3.0 | https://github.com/standard-schema/standard-schema#readme | Fabian Hiller |
| MIT | @streamparser/json | 0.0.23 | https://github.com/juanjoDiaz/jsonparse2#readme | Juanjo Diaz |
| MIT | @tailwindcss/node | 4.3.5 | https://tailwindcss.com | — |
| MIT | @tailwindcss/oxide | 4.3.5 | https://github.com/tailwindlabs/tailwindcss#readme | — |
| MIT | @tailwindcss/oxide-linux-x64-gnu | 4.3.5 | https://github.com/tailwindlabs/tailwindcss#readme | — |
| MIT | @tailwindcss/oxide-wasm32-wasi | 4.3.5 | https://github.com/tailwindlabs/tailwindcss#readme | — |
| MIT | @tailwindcss/vite | 4.3.5 | https://tailwindcss.com | — |
| MIT | @tanstack/charts | 1.5.1 | https://github.com/TanStack/charts#readme | — |
| MIT | @tanstack/history | 1.162.5 | https://tanstack.com/router | Tanner Linsley |
| MIT | @tanstack/query-core | 5.108.8 | https://tanstack.com/query | tannerlinsley |
| MIT | @tanstack/react-query | 5.108.8 | https://tanstack.com/query | tannerlinsley |
| MIT | @tanstack/react-router | 1.170.46 | https://tanstack.com/router | Tanner Linsley |
| MIT | @tanstack/react-start | 1.168.61 | https://tanstack.com/start | Tanner Linsley |
| MIT | @tanstack/react-start-client | 1.168.40 | https://tanstack.com/start | Tanner Linsley |
| MIT | @tanstack/react-start-rsc | 0.1.60 | https://tanstack.com/start | Tanner Linsley |
| MIT | @tanstack/react-start-server | 1.167.47 | https://tanstack.com/start | Tanner Linsley |
| MIT | @tanstack/react-store | 0.11.4 | https://tanstack.com/store | Tanner Linsley |
| MIT | @tanstack/router-core | 1.171.35, 1.171.39 | https://tanstack.com/router | Tanner Linsley |
| MIT | @tanstack/router-generator | 1.167.41, 1.167.46 | https://tanstack.com/router | Tanner Linsley |
| MIT | @tanstack/router-plugin | 1.168.48 | https://tanstack.com/router | Tanner Linsley |
| MIT | @tanstack/router-utils | 1.162.3, 1.162.4 | https://tanstack.com/router | Tanner Linsley |
| MIT | @tanstack/start-client-core | 1.170.35 | https://tanstack.com/start | Tanner Linsley |
| MIT | @tanstack/start-fn-stubs | 1.162.0 | https://tanstack.com/start | Tanner Linsley |
| MIT | @tanstack/start-plugin-core | 1.171.50 | https://tanstack.com/start | Tanner Linsley |
| MIT | @tanstack/start-server-core | 1.169.40 | https://tanstack.com/start | Tanner Linsley |
| MIT | @tanstack/start-storage-context | 1.167.37 | https://tanstack.com/start | Tanner Linsley |
| MIT | @tanstack/store | 0.11.3 | https://tanstack.com/store | Tanner Linsley |
| MIT | @tanstack/virtual-file-routes | 1.162.0 | https://tanstack.com/router | Tanner Linsley |
| MIT | @tavily/core | 1.1.0 | https://tavily.com | Tavily |
| MIT | @tokenizer/inflate | 0.6.1 | https://github.com/Borewit/tokenizer-inflate#readme | Borewit |
| MIT | @tokenizer/token | 0.3.0 | https://github.com/Borewit/tokenizer-token#readme | Borewit |
| MIT | @types/d3-array | 3.0.3, 3.2.2 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-array | — |
| MIT | @types/d3-color | 3.1.0, 3.1.3 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-color | — |
| MIT | @types/d3-delaunay | 6.0.1 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-delaunay | — |
| MIT | @types/d3-ease | 3.0.2 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-ease | — |
| MIT | @types/d3-force | 3.0.10 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-force | — |
| MIT | @types/d3-format | 3.0.1 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-format | — |
| MIT | @types/d3-geo | 3.1.0, 3.1.1 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-geo | — |
| MIT | @types/d3-hierarchy | 3.1.7 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-hierarchy | — |
| MIT | @types/d3-interpolate | 3.0.1, 3.0.4 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-interpolate | — |
| MIT | @types/d3-path | 1.0.11, 3.1.1 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-path | — |
| MIT | @types/d3-sankey | 0.12.5 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-sankey | — |
| MIT | @types/d3-scale | 4.0.2, 4.0.9 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-scale | — |
| MIT | @types/d3-shape | 1.3.12, 3.1.7, 3.2.0 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-shape | — |
| MIT | @types/d3-time | 3.0.0, 3.0.4 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-time | — |
| MIT | @types/d3-time-format | 2.1.0 | https://github.com/DefinitelyTyped/DefinitelyTyped#readme | — |
| MIT | @types/d3-timer | 3.0.2 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-timer | — |
| MIT | @types/debug | 4.1.13 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/debug | — |
| MIT | @types/estree | 1.0.11 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/estree | — |
| MIT | @types/estree-jsx | 1.0.5 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/estree-jsx | — |
| MIT | @types/geojson | 7946.0.16 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/geojson | — |
| MIT | @types/hast | 3.0.5 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/hast | — |
| MIT | @types/json-schema | 7.0.15 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/json-schema | — |
| MIT | @types/lodash | 4.17.28 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/lodash | — |
| MIT | @types/mdast | 4.0.4 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/mdast | — |
| MIT | @types/ms | 2.1.0 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/ms | — |
| MIT | @types/node | 18.19.130, 24.19.4, 25.9.12, 26.6.12 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/node | — |
| MIT | @types/node-fetch | 2.6.13 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/node-fetch | — |
| MIT | @types/node-int64 | 0.4.32 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/node-int64 | — |
| MIT | @types/pg | 8.23.1 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/pg | — |
| MIT | @types/prismjs | 1.26.6 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/prismjs | — |
| MIT | @types/q | 1.5.8 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/q | — |
| MIT | @types/react | 19.3.4 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/react | — |
| MIT | @types/react-dom | 19.3.0 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/react-dom | — |
| MIT | @types/thrift | 0.10.17 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/thrift | — |
| MIT | @types/triple-beam | 1.3.5 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/triple-beam | — |
| MIT | @types/trusted-types | 2.0.7 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/trusted-types | — |
| MIT | @types/unist | 2.0.11, 3.0.3 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/unist | — |
| MIT | @types/use-sync-external-store | 0.0.6 | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/use-sync-external-store | — |
| MIT | @visx/curve | 4.0.1-alpha.0 | https://github.com/airbnb/visx#readme | @hshoff |
| MIT | @visx/event | 4.0.1-alpha.0 | https://github.com/airbnb/visx#readme | @hshoff |
| MIT | @visx/grid | 4.0.1-alpha.0 | https://github.com/airbnb/visx#readme | @hshoff |
| MIT | @visx/group | 4.0.1-alpha.0 | https://github.com/airbnb/visx#readme | @hshoff |
| MIT | @visx/point | 4.0.1-alpha.0 | https://github.com/airbnb/visx#readme | @hshoff |
| MIT | @visx/responsive | 4.0.1-alpha.0 | https://github.com/airbnb/visx#readme | @hshoff |
| MIT | @visx/scale | 4.0.1-alpha.0 | https://github.com/airbnb/visx#readme | — |
| MIT | @visx/shape | 4.0.1-alpha.0 | https://github.com/airbnb/visx#readme | @hshoff |
| MIT | @xmldom/xmldom | 0.8.15, 0.9.12 | https://github.com/xmldom/xmldom | — |
| MIT | @xterm/xterm | 5.5.0 | https://github.com/xtermjs/xterm.js#readme | — |
| MIT | @zenfs/core | 2.3.8 | https://zenfs.dev/core | James Prevett |
| MIT | abort-controller | 3.0.0 | https://github.com/mysticatea/abort-controller#readme | Toru Nagashima |
| MIT | accepts | 2.0.0 | https://github.com/jshttp/accepts#readme | — |
| MIT | adm-zip | 0.6.1 | https://github.com/cthackers/adm-zip | Nasca Iacob |
| MIT | agent-base | 6.0.2, 7.1.4 | https://github.com/TooTallNate/node-agent-base#readme | Nathan Rajlich |
| MIT | agentkeepalive | 4.6.0 | https://github.com/node-modules/agentkeepalive#readme | fengmk2 |
| MIT | ajv | 8.20.0 | https://ajv.js.org | Evgeny Poberezkin |
| MIT | ajv-draft-04 | 1.0.0 | https://github.com/ajv-validator/ajv-draft-04#readme | Evgeny Poberezkin |
| MIT | ansi-regex | 5.0.1, 6.6.0 | https://github.com/chalk/ansi-regex#readme | Sindre Sorhus |
| MIT | ansi-styles | 4.3.0, 6.2.3 | https://github.com/chalk/ansi-styles#readme | Sindre Sorhus |
| MIT | append-field | 1.0.0 | https://github.com/LinusU/node-append-field#readme | Linus Unnebäck |
| MIT | archiver | 8.0.0 | https://github.com/archiverjs/node-archiver | Chris Talkington |
| MIT | argparse | 1.0.10 | https://github.com/nodeca/argparse#readme | — |
| MIT | asn1.js | 5.4.1 | https://github.com/indutny/asn1.js | Fedor Indutny |
| MIT | async | 3.2.6 | https://caolan.github.io/async/ | Caolan McMahon |
| MIT | async-limiter | 1.0.1 | https://github.com/strml/async-limiter#readme | Samuel Reed |
| MIT | asynckit | 0.4.0 | https://github.com/alexindigo/asynckit#readme | Alex Indigo |
| MIT | aws-ssl-profiles | 1.1.2 | https://github.com/mysqljs/aws-ssl-profiles#readme | https://github.com/wellwelwel |
| MIT | axios | 1.22.0 | https://axios-http.com | Matt Zabriskie |
| MIT | babel-dead-code-elimination | 1.0.12 | https://github.com/pcattori/babel-dead-code-elimination#readme | pcattori |
| MIT | bail | 2.0.2 | https://github.com/wooorm/bail#readme | Titus Wormer |
| MIT | balanced-match | 4.0.4 | https://github.com/juliangruber/balanced-match#readme | — |
| MIT | base-64 | 0.1.0 | http://mths.be/base64 | Mathias Bynens |
| MIT | base64-js | 1.5.1 | https://github.com/beatgammit/base64-js | T. Jameson Little |
| MIT | better-result | 2.10.0 | https://better-result.dev | Dillon Mulroy |
| MIT | bidi-js | 1.1.0 | https://github.com/lojjic/bidi-js#readme | Jason Johnston |
| MIT | bmp-js | 0.1.0 | https://github.com/shaozilee/bmp-js#readme | shaozilee |
| MIT | bn.js | 4.12.5 | https://github.com/indutny/bn.js | Fedor Indutny |
| MIT | body-parser | 2.4.0 | https://github.com/expressjs/body-parser#readme | — |
| MIT | bowser | 2.15.1 | https://github.com/bowser-js/bowser | Dustin Diaz |
| MIT | brace-expansion | 5.1.2 | https://github.com/juliangruber/brace-expansion#readme | — |
| MIT | browser-or-node | 1.3.0 | https://github.com/flexdinesh/browser-or-node#readme | Dineshkumar Pandiyan |
| MIT | browserslist | 4.29.6 | https://github.com/browserslist/browserslist#readme | Andrey Sitnik |
| MIT | buffer | 5.6.0, 6.0.3 | https://github.com/feross/buffer | Feross Aboukhadijeh |
| MIT | buffer-crc32 | 1.0.0 | https://github.com/brianloveswords/buffer-crc32 | Brian J. Brennan |
| MIT | busboy | 1.6.0 | https://github.com/mscdex/busboy#readme | Brian White |
| MIT | bytes | 3.1.2 | https://github.com/visionmedia/bytes.js#readme | TJ Holowaychuk |
| MIT | c12 | 3.3.4 | https://github.com/unjs/c12#readme | — |
| MIT | call-bind-apply-helpers | 1.0.2 | https://github.com/ljharb/call-bind-apply-helpers#readme | Jordan Harband |
| MIT | call-bound | 1.0.4 | https://github.com/ljharb/call-bound#readme | Jordan Harband |
| MIT | call-me-maybe | 1.0.2 | https://github.com/limulus/call-me-maybe#readme | Eric McCarthy |
| MIT | ccount | 2.0.1 | https://github.com/wooorm/ccount#readme | Titus Wormer |
| MIT | character-entities | 2.0.2 | https://github.com/wooorm/character-entities#readme | Titus Wormer |
| MIT | character-entities-html4 | 2.1.0 | https://github.com/wooorm/character-entities-html4#readme | Titus Wormer |
| MIT | character-entities-legacy | 3.0.0 | https://github.com/wooorm/character-entities-legacy#readme | Titus Wormer |
| MIT | character-reference-invalid | 2.0.1 | https://github.com/wooorm/character-reference-invalid#readme | Titus Wormer |
| MIT | chokidar | 5.0.0 | https://github.com/paulmillr/chokidar | Paul Miller |
| MIT | chromadb-js-bindings-linux-x64-gnu | 1.3.4 | https://github.com/chroma-core/chroma#readme | — |
| MIT | classnames | 2.5.1 | https://github.com/JedWatson/classnames#readme | Jed Watson |
| MIT | clsx | 2.1.1 | https://github.com/lukeed/clsx#readme | Luke Edwards |
| MIT | cmdk | 1.1.1 | https://github.com/pacocoursey/cmdk#readme | Paco |
| MIT | color | 5.0.3 | https://github.com/Qix-/color#readme | — |
| MIT | color-convert | 2.0.1, 3.1.3 | https://github.com/Qix-/color-convert#readme | Josh Junon |
| MIT | color-name | 1.1.4, 2.1.1 | https://github.com/colorjs/color-name | Dmitry Iv |
| MIT | color-string | 2.1.4 | https://github.com/Qix-/color-string#readme | Josh Junon |
| MIT | combined-stream | 1.0.8 | https://github.com/felixge/node-combined-stream | Felix Geisendörfer |
| MIT | comma-separated-tokens | 2.0.3 | https://github.com/wooorm/comma-separated-tokens#readme | Titus Wormer |
| MIT | commander | 6.2.0 | https://github.com/tj/commander.js#readme | TJ Holowaychuk |
| MIT | compress-commons | 7.0.1 | https://github.com/archiverjs/node-compress-commons | Chris Talkington |
| MIT | confbox | 0.2.4, 0.3.2 | https://github.com/unjs/confbox#readme | — |
| MIT | content-disposition | 2.0.1 | https://github.com/jshttp/content-disposition#readme | Douglas Christopher Wilson |
| MIT | content-type | 2.1.0 | https://github.com/jshttp/content-type#readme | Douglas Christopher Wilson |
| MIT | convert-source-map | 2.0.0 | https://github.com/thlorenz/convert-source-map | Thorsten Lorenz |
| MIT | cookie | 0.7.2 | https://github.com/jshttp/cookie#readme | Roman Shtylman |
| MIT | cookie-es | 3.1.1 | https://github.com/unjs/cookie-es#readme | — |
| MIT | cookie-parser | 1.4.7 | https://github.com/expressjs/cookie-parser#readme | TJ Holowaychuk |
| MIT | cookie-signature | 1.0.6, 1.2.2 | https://github.com/visionmedia/node-cookie-signature#readme | TJ Holowaychuk |
| MIT | core-util-is | 1.0.3 | https://github.com/isaacs/core-util-is#readme | Isaac Z. Schlueter |
| MIT | cors | 2.8.6 | https://github.com/expressjs/cors#readme | Troy Goode |
| MIT | crc32-stream | 7.0.1 | https://github.com/archiverjs/node-crc32-stream | Chris Talkington |
| MIT | cron-parser | 5.10.7 | https://github.com/harrisiirak/cron-parser#readme | Harri Siirak |
| MIT | cross-spawn | 7.1.1 | https://github.com/moxystudio/node-cross-spawn | André Cruz |
| MIT | crossws | 0.4.17 | https://crossws.h3.dev | — |
| MIT | css-tree | 3.2.1 | https://github.com/csstree/csstree#readme | Roman Dvornov |
| MIT | csstype | 3.2.4 | https://github.com/frenic/csstype#readme | Fredrik Nicol |
| MIT | data-urls | 7.0.0 | https://github.com/jsdom/data-urls#readme | Domenic Denicola |
| MIT | date-fns | 4.4.0 | https://github.com/date-fns/date-fns#readme | — |
| MIT | dayjs | 1.11.23 | https://day.js.org | iamkun |
| MIT | debug | 4.4.3 | https://github.com/debug-js/debug#readme | Josh Junon |
| MIT | decimal.js | 10.6.0 | https://github.com/MikeMcl/decimal.js#readme | Michael Mclaughlin |
| MIT | decimal.js-light | 2.5.1 | https://github.com/MikeMcl/decimal.js-light#readme | Michael Mclaughlin |
| MIT | decode-named-character-reference | 1.3.0 | https://github.com/wooorm/decode-named-character-reference#readme | Titus Wormer |
| MIT | define-data-property | 1.1.4 | https://github.com/ljharb/define-data-property#readme | Jordan Harband |
| MIT | define-properties | 1.2.1 | https://github.com/ljharb/define-properties#readme | Jordan Harband |
| MIT | defu | 6.1.7 | https://github.com/unjs/defu#readme | — |
| MIT | delayed-stream | 1.0.0 | https://github.com/felixge/node-delayed-stream | Felix Geisendörfer |
| MIT | depd | 2.0.0 | https://github.com/dougwilson/nodejs-depd#readme | Douglas Christopher Wilson |
| MIT | dequal | 2.0.3 | https://github.com/lukeed/dequal#readme | Luke Edwards |
| MIT | destr | 2.0.5 | https://github.com/unjs/destr#readme | — |
| MIT | detect-node-es | 1.1.0 | https://github.com/thekashey/detect-node | Ilya Kantor |
| MIT | devlop | 1.1.0 | https://github.com/wooorm/devlop#readme | Titus Wormer |
| MIT | dunder-proto | 1.0.1 | https://github.com/es-shims/dunder-proto#readme | Jordan Harband |
| MIT | ee-first | 1.1.1 | https://github.com/jonathanong/ee-first#readme | Jonathan Ong |
| MIT | effect | 3.22.1 | https://effect.website | — |
| MIT | embla-carousel | 8.6.0 | https://www.embla-carousel.com | David Jerleke |
| MIT | embla-carousel-react | 8.6.0 | https://www.embla-carousel.com | David Jerleke |
| MIT | embla-carousel-reactive-utils | 8.6.0 | https://www.embla-carousel.com | David Jerleke |
| MIT | emoji-regex | 10.6.0, 8.0.0 | https://mths.be/emoji-regex | Mathias Bynens |
| MIT | empathic | 2.0.0 | https://github.com/lukeed/empathic#readme | Luke Edwards |
| MIT | enabled | 2.0.0 | https://github.com/3rd-Eden/enabled#readme | Arnout Kazemier |
| MIT | encodeurl | 2.0.3 | https://github.com/pillarjs/encodeurl#readme | — |
| MIT | enhanced-resolve | 5.27.1 | https://github.com/webpack/enhanced-resolve#readme | Tobias Koppers @sokra |
| MIT | env-paths | 3.0.0 | https://github.com/sindresorhus/env-paths#readme | Sindre Sorhus |
| MIT | es-define-property | 1.0.1 | https://github.com/ljharb/es-define-property#readme | Jordan Harband |
| MIT | es-errors | 1.3.0 | https://github.com/ljharb/es-errors#readme | Jordan Harband |
| MIT | es-object-atoms | 1.1.2 | https://github.com/ljharb/es-object-atoms#readme | Jordan Harband |
| MIT | es-set-tostringtag | 2.1.0 | https://github.com/es-shims/es-set-tostringtag#readme | Jordan Harband |
| MIT | es-toolkit | 1.53.2 | https://es-toolkit.dev | — |
| MIT | esbuild | 0.28.2 | https://github.com/evanw/esbuild#readme | — |
| MIT | escalade | 3.2.0 | https://github.com/lukeed/escalade#readme | Luke Edwards |
| MIT | escape-html | 1.0.3 | https://github.com/component/escape-html#readme | — |
| MIT | escape-string-regexp | 4.0.0, 5.0.0 | https://github.com/sindresorhus/escape-string-regexp#readme | Sindre Sorhus |
| MIT | estree-util-is-identifier-name | 3.0.0 | https://github.com/syntax-tree/estree-util-is-identifier-name#readme | Titus Wormer |
| MIT | etag | 1.8.1 | https://github.com/jshttp/etag#readme | — |
| MIT | event-target-shim | 5.0.1 | https://github.com/mysticatea/event-target-shim | Toru Nagashima |
| MIT | eventemitter3 | 4.0.7, 5.0.4 | https://github.com/primus/eventemitter3#readme | Arnout Kazemier |
| MIT | events | 3.3.0 | https://github.com/Gozala/events#readme | Irakli Gozalishvili |
| MIT | eventsource | 3.0.7 | https://github.com/EventSource/eventsource#readme | Espen Hovlandsdal |
| MIT | eventsource-parser | 3.1.1 | https://github.com/rexxars/eventsource-parser#readme | Espen Hovlandsdal |
| MIT | express | 5.3.0 | https://expressjs.com/ | TJ Holowaychuk |
| MIT | express-rate-limit | 8.7.6 | https://github.com/express-rate-limit/express-rate-limit | Nathan Friedly |
| MIT | exsolve | 1.2.0 | https://github.com/unjs/exsolve#readme | — |
| MIT | extend | 3.0.2 | https://github.com/justmoon/node-extend#readme | Stefan Thomas |
| MIT | extend-shallow | 2.0.1 | https://github.com/jonschlinkert/extend-shallow | Jon Schlinkert |
| MIT | fast-check | 3.23.2 | https://fast-check.dev/ | Nicolas DUBIEN |
| MIT | fast-decode-uri-component | 1.0.1 | https://github.com/delvedor/fast-decode-uri-component#readme | Tomas Della Vedova - @delvedor |
| MIT | fast-deep-equal | 3.1.3 | https://github.com/epoberezkin/fast-deep-equal#readme | Evgeny Poberezkin |
| MIT | fast-fifo | 1.3.2 | https://github.com/mafintosh/fast-fifo | Mathias Buus |
| MIT | fast-querystring | 1.1.2 | https://github.com/anonrig/fast-querystring#readme | Yagiz Nizipli |
| MIT | fdir | 6.5.0 | https://github.com/thecodrr/fdir#readme | thecodrr |
| MIT | fecha | 4.2.3 | https://github.com/taylorhakes/fecha | Taylor Hakes |
| MIT | fetchdts | 0.1.7 | https://github.com/unjs/fetchdts#readme | Daniel Roe |
| MIT | fflate | 0.8.3, 0.8.4 | https://101arrowz.github.io/fflate | Arjun Barrett |
| MIT | file-type | 22.3.0 | https://github.com/sindresorhus/file-type#readme | Sindre Sorhus |
| MIT | finalhandler | 2.1.1 | https://github.com/pillarjs/finalhandler#readme | Douglas Christopher Wilson |
| MIT | find-my-way | 9.7.0 | https://github.com/delvedor/find-my-way#readme | Tomas Della Vedova - @delvedor |
| MIT | fn.name | 1.1.0 | https://github.com/3rd-Eden/fn.name | Arnout Kazemier |
| MIT | follow-redirects | 1.16.3 | https://github.com/follow-redirects/follow-redirects | Ruben Verborgh |
| MIT | form-data | 4.0.6 | https://github.com/form-data/form-data#readme | Felix Geisendörfer |
| MIT | form-data-encoder | 1.7.2 | https://github.com/octet-stream/form-data-encoder#readme | Nick K. |
| MIT | formdata-node | 4.4.1 | https://github.com/octet-stream/form-data#readme | Nick K. |
| MIT | forwarded | 0.2.0 | https://github.com/jshttp/forwarded#readme | — |
| MIT | fresh | 2.0.0 | https://github.com/jshttp/fresh#readme | TJ Holowaychuk |
| MIT | function-bind | 1.1.2 | https://github.com/Raynos/function-bind | Raynos |
| MIT | generate-function | 2.3.1 | https://github.com/mafintosh/generate-function | Mathias Buus |
| MIT | generic-pool | 3.9.0 | https://github.com/coopernurse/node-pool#readme | James Cooper |
| MIT | gensync | 1.0.0-beta.2 | https://github.com/loganfsmyth/gensync | Logan Smyth |
| MIT | get-east-asian-width | 1.7.0 | https://github.com/sindresorhus/get-east-asian-width#readme | Sindre Sorhus |
| MIT | get-intrinsic | 1.3.0 | https://github.com/ljharb/get-intrinsic#readme | Jordan Harband |
| MIT | get-nonce | 1.0.1 | https://github.com/theKashey/get-nonce | Anton Korzunov |
| MIT | get-port-please | 3.2.0 | https://github.com/unjs/get-port-please#readme | — |
| MIT | get-proto | 1.0.1 | https://github.com/ljharb/get-proto#readme | Jordan Harband |
| MIT | giget | 3.3.1 | https://github.com/unjs/giget#readme | — |
| MIT | globalthis | 1.0.4 | https://github.com/ljharb/System.global#readme | Jordan Harband |
| MIT | gopd | 1.2.0 | https://github.com/ljharb/gopd#readme | Jordan Harband |
| MIT | grammex | 3.1.13 | https://github.com/fabiospampinato/grammex#readme | — |
| MIT | graphmatch | 1.1.1 | https://github.com/fabiospampinato/graphmatch#readme | — |
| MIT | graphology | 0.26.0 | https://github.com/graphology/graphology#readme | — |
| MIT | graphology-communities-louvain | 2.0.2 | https://github.com/graphology/graphology#readme | — |
| MIT | graphology-indices | 0.17.1 | https://github.com/graphology/graphology#readme | Guillaume Plique |
| MIT | graphology-types | 0.24.8 | https://github.com/graphology/graphology#readme | — |
| MIT | graphology-utils | 2.5.2 | https://github.com/graphology/graphology#readme | — |
| MIT | gray-matter | 4.0.3 | https://github.com/jonschlinkert/gray-matter | Jon Schlinkert |
| MIT | h3 | 2.0.1-rc.20 | https://h3.dev | — |
| MIT | has-flag | 4.0.0 | https://github.com/sindresorhus/has-flag#readme | Sindre Sorhus |
| MIT | has-property-descriptors | 1.0.2 | https://github.com/inspect-js/has-property-descriptors#readme | Jordan Harband |
| MIT | has-symbols | 1.1.0 | https://github.com/ljharb/has-symbols#readme | Jordan Harband |
| MIT | has-tostringtag | 1.0.2 | https://github.com/inspect-js/has-tostringtag#readme | Jordan Harband |
| MIT | hasown | 2.0.4 | https://github.com/inspect-js/hasOwn#readme | Jordan Harband |
| MIT | hast-util-to-jsx-runtime | 2.3.7 | https://github.com/syntax-tree/hast-util-to-jsx-runtime#readme | Titus Wormer |
| MIT | hast-util-whitespace | 3.0.0 | https://github.com/syntax-tree/hast-util-whitespace#readme | Titus Wormer |
| MIT | helmet | 9.0.0 | https://helmet.js.org/ | Adam Baldwin |
| MIT | hono | 4.13.16 | https://hono.dev | Yusuke Wada |
| MIT | html-encoding-sniffer | 6.0.0 | https://github.com/jsdom/html-encoding-sniffer#readme | Domenic Denicola |
| MIT | html-parse-stringify | 4.0.1 | https://github.com/i18next/html-parse-stringify | Henrik Joreteg |
| MIT | html-url-attributes | 3.0.1 | https://github.com/rehypejs/rehype-minify/tree/main#readme | Titus Wormer |
| MIT | http_ece | 1.2.0 | https://github.com/martinthomson/encrypted-content-encoding | Martin Thomson |
| MIT | http-errors | 2.0.1 | https://github.com/jshttp/http-errors#readme | Jonathan Ong |
| MIT | https-proxy-agent | 5.0.1, 7.0.6 | https://github.com/TooTallNate/node-https-proxy-agent#readme | Nathan Rajlich |
| MIT | humanize-ms | 1.2.1 | https://github.com/node-modules/humanize-ms#readme | dead-horse |
| MIT | i18next | 26.7.2 | https://www.i18next.com | Jan Mühlemann |
| MIT | iconv-lite | 0.7.3 | https://github.com/pillarjs/iconv-lite | Alexander Shtuchkin |
| MIT | immediate | 3.0.6 | https://github.com/calvinmetcalf/immediate#readme | — |
| MIT | immer | 11.2.14 | https://github.com/immerjs/immer#readme | Michel Weststrate |
| MIT | inline-style-parser | 0.2.9 | https://github.com/remarkablemark/inline-style-parser#readme | — |
| MIT | input-otp | 1.5.0 | https://input-otp.rodz.dev/ | Guilherme Rodz |
| MIT | ioredis | 5.11.1, 6.2.0 | https://github.com/luin/ioredis#readme | Zihua Li |
| MIT | ip-address | 10.7.4 | https://github.com/beaugunderson/ip-address#readme | Beau Gunderson |
| MIT | ipaddr.js | 1.9.1 | https://github.com/whitequark/ipaddr.js#readme | whitequark |
| MIT | is-alphabetical | 2.0.1 | https://github.com/wooorm/is-alphabetical#readme | Titus Wormer |
| MIT | is-alphanumerical | 2.0.1 | https://github.com/wooorm/is-alphanumerical#readme | Titus Wormer |
| MIT | is-buffer | 1.1.6 | https://github.com/feross/is-buffer#readme | Feross Aboukhadijeh |
| MIT | is-decimal | 2.0.1 | https://github.com/wooorm/is-decimal#readme | Titus Wormer |
| MIT | is-extendable | 0.1.1 | https://github.com/jonschlinkert/is-extendable | Jon Schlinkert |
| MIT | is-fullwidth-code-point | 3.0.0 | https://github.com/sindresorhus/is-fullwidth-code-point#readme | Sindre Sorhus |
| MIT | is-hexadecimal | 2.0.1 | https://github.com/wooorm/is-hexadecimal#readme | Titus Wormer |
| MIT | is-plain-obj | 4.1.0 | https://github.com/sindresorhus/is-plain-obj#readme | Sindre Sorhus |
| MIT | is-potential-custom-element-name | 1.0.1 | https://github.com/mathiasbynens/is-potential-custom-element-name | Mathias Bynens |
| MIT | is-promise | 4.0.0 | https://github.com/then/is-promise#readme | ForbesLindesay |
| MIT | is-property | 1.0.2 | https://github.com/mikolalysenko/is-property#readme | Mikola Lysenko |
| MIT | is-stream | 2.0.1, 4.0.1 | https://github.com/sindresorhus/is-stream#readme | Sindre Sorhus |
| MIT | is-url | 1.2.4 | https://github.com/segmentio/is-url#readme | — |
| MIT | isarray | 1.0.0 | https://github.com/juliangruber/isarray | Julian Gruber |
| MIT | isomorphic-ws | 4.0.1 | https://github.com/heineiuo/isomorphic-ws#readme | @heineiuo |
| MIT | jiti | 2.7.0 | https://github.com/unjs/jiti#readme | — |
| MIT | jose | 6.2.19 | https://github.com/panva/jose | Filip Skokan |
| MIT | js-tiktoken | 1.0.21 | https://github.com/dqbd/tiktoken#readme | — |
| MIT | js-tokens | 4.0.0 | https://github.com/lydell/js-tokens#readme | Simon Lydell |
| MIT | js-yaml | 3.15.2, 4.3.2 | https://github.com/nodeca/js-yaml#readme | Vladimir Zapparov |
| MIT | jsdom | 29.1.1 | https://github.com/jsdom/jsdom#readme | — |
| MIT | jsesc | 3.1.0 | https://mths.be/jsesc | Mathias Bynens |
| MIT | json-schema-traverse | 1.0.0 | https://github.com/epoberezkin/json-schema-traverse#readme | Evgeny Poberezkin |
| MIT | json-with-bigint | 3.5.12 | https://github.com/Ivan-Korolenko/json-with-bigint#readme | Ivan Korolenko |
| MIT | json5 | 2.2.3 | http://json5.org/ | Aseem Kishore |
| MIT | jsonwebtoken | 9.0.3 | https://github.com/auth0/node-jsonwebtoken#readme | auth0 |
| MIT | jwa | 2.0.1 | https://github.com/brianloveswords/node-jwa#readme | Brian J. Brennan |
| MIT | jws | 4.0.1 | https://github.com/brianloveswords/node-jws#readme | Brian J Brennan |
| MIT | kerium | 1.5.0 | https://github.com/james-pre/kerium#readme | James Prevett |
| MIT | kind-of | 6.0.3 | https://github.com/jonschlinkert/kind-of | Jon Schlinkert |
| MIT | kuler | 2.0.0 | https://github.com/3rd-Eden/kuler | Arnout Kazemier |
| MIT | langsmith | 0.14.2 | https://github.com/langchain-ai/langsmith-javascript#readme | LangChain |
| MIT | lazystream | 1.0.1 | https://github.com/jpommerening/node-lazystream | Jonas Pommerening |
| MIT | lie | 3.3.0 | https://github.com/calvinmetcalf/lie#readme | — |
| MIT | lilconfig | 3.1.5 | https://github.com/antonk52/lilconfig#readme | antonk52 |
| MIT | linkify-it | 6.1.2 | https://github.com/markdown-it/linkify-it#readme | — |
| MIT | lodash | 4.18.1 | https://lodash.com/ | John-David Dalton |
| MIT | lodash.camelcase | 4.3.0 | https://lodash.com/ | John-David Dalton |
| MIT | lodash.includes | 4.3.0 | https://lodash.com/ | John-David Dalton |
| MIT | lodash.isboolean | 3.0.3 | https://lodash.com/ | John-David Dalton |
| MIT | lodash.isinteger | 4.0.4 | https://lodash.com/ | John-David Dalton |
| MIT | lodash.isnumber | 3.0.3 | https://lodash.com/ | John-David Dalton |
| MIT | lodash.isplainobject | 4.0.6 | https://lodash.com/ | John-David Dalton |
| MIT | lodash.isstring | 4.0.1 | https://lodash.com/ | John-David Dalton |
| MIT | lodash.mergewith | 4.6.2 | https://lodash.com/ | John-David Dalton |
| MIT | lodash.once | 4.1.1 | https://lodash.com/ | John-David Dalton |
| MIT | logform | 2.7.0 | https://github.com/winstonjs/logform#readme | Charlie Robbins |
| MIT | longest-streak | 3.1.0 | https://github.com/wooorm/longest-streak#readme | Titus Wormer |
| MIT | lru.min | 1.1.5 | https://github.com/wellwelwel/lru.min#readme | https://github.com/wellwelwel |
| MIT | luxon | 3.7.2 | https://github.com/moment/luxon#readme | Isaac Cambron |
| MIT | magic-string | 0.30.21, 1.4.5 | https://github.com/Rich-Harris/magic-string#readme | Rich Harris |
| MIT | markdown-it | 15.1.0 | https://github.com/markdown-it/markdown-it#readme | — |
| MIT | markdown-table | 3.1.0 | https://github.com/wooorm/markdown-table#readme | Titus Wormer |
| MIT | matcher | 4.0.0 | https://github.com/sindresorhus/matcher#readme | Sindre Sorhus |
| MIT | math-intrinsics | 1.1.0 | https://github.com/es-shims/math-intrinsics#readme | Jordan Harband |
| MIT | mdast-util-find-and-replace | 3.0.5 | https://github.com/syntax-tree/mdast-util-find-and-replace#readme | Titus Wormer |
| MIT | mdast-util-from-markdown | 2.1.0 | https://github.com/syntax-tree/mdast-util-from-markdown#readme | Titus Wormer |
| MIT | mdast-util-gfm | 3.1.0 | https://github.com/syntax-tree/mdast-util-gfm#readme | Titus Wormer |
| MIT | mdast-util-gfm-autolink-literal | 2.1.2 | https://github.com/syntax-tree/mdast-util-gfm-autolink-literal#readme | Titus Wormer |
| MIT | mdast-util-gfm-footnote | 2.1.0 | https://github.com/syntax-tree/mdast-util-gfm-footnote#readme | Titus Wormer |
| MIT | mdast-util-gfm-strikethrough | 2.0.1 | https://github.com/syntax-tree/mdast-util-gfm-strikethrough#readme | Titus Wormer |
| MIT | mdast-util-gfm-table | 2.0.1 | https://github.com/syntax-tree/mdast-util-gfm-table#readme | Titus Wormer |
| MIT | mdast-util-gfm-task-list-item | 2.0.1 | https://github.com/syntax-tree/mdast-util-gfm-task-list-item#readme | Titus Wormer |
| MIT | mdast-util-mdx-expression | 2.0.1 | https://github.com/syntax-tree/mdast-util-mdx-expression#readme | Titus Wormer |
| MIT | mdast-util-mdx-jsx | 3.2.2 | https://github.com/syntax-tree/mdast-util-mdx-jsx#readme | Titus Wormer |
| MIT | mdast-util-mdxjs-esm | 2.0.1 | https://github.com/syntax-tree/mdast-util-mdxjs-esm#readme | Titus Wormer |
| MIT | mdast-util-phrasing | 4.1.0 | https://github.com/syntax-tree/mdast-util-phrasing#readme | Victor Felder |
| MIT | mdast-util-to-hast | 13.2.2 | https://github.com/syntax-tree/mdast-util-to-hast#readme | Titus Wormer |
| MIT | mdast-util-to-markdown | 2.2.5 | https://github.com/syntax-tree/mdast-util-to-markdown#readme | Titus Wormer |
| MIT | mdast-util-to-string | 4.0.0 | https://github.com/syntax-tree/mdast-util-to-string#readme | Titus Wormer |
| MIT | mdurl | 2.1.0 | https://github.com/markdown-it/mdurl#readme | — |
| MIT | media-typer | 0.3.0, 1.1.1 | https://github.com/jshttp/media-typer#readme | Douglas Christopher Wilson |
| MIT | merge-descriptors | 2.0.0 | https://github.com/sindresorhus/merge-descriptors#readme | — |
| MIT | micromark | 4.0.3 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-core-commonmark | 2.0.4 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-extension-gfm | 3.0.0 | https://github.com/micromark/micromark-extension-gfm#readme | Titus Wormer |
| MIT | micromark-extension-gfm-autolink-literal | 2.1.0 | https://github.com/micromark/micromark-extension-gfm-autolink-literal#readme | Titus Wormer |
| MIT | micromark-extension-gfm-footnote | 2.1.0 | https://github.com/micromark/micromark-extension-gfm-footnote#readme | Titus Wormer |
| MIT | micromark-extension-gfm-strikethrough | 2.1.0 | https://github.com/micromark/micromark-extension-gfm-strikethrough#readme | Titus Wormer |
| MIT | micromark-extension-gfm-table | 2.1.2 | https://github.com/micromark/micromark-extension-gfm-table#readme | Titus Wormer |
| MIT | micromark-extension-gfm-tagfilter | 2.0.0 | https://github.com/micromark/micromark-extension-gfm-tagfilter#readme | Titus Wormer |
| MIT | micromark-extension-gfm-task-list-item | 2.1.0 | https://github.com/micromark/micromark-extension-gfm-task-list-item#readme | Titus Wormer |
| MIT | micromark-factory-destination | 2.0.1 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-factory-label | 2.0.1 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-factory-space | 2.1.0 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-factory-title | 2.0.1 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-factory-whitespace | 2.0.1 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-util-character | 2.1.1 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-util-chunked | 2.0.1 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-util-classify-character | 2.0.1 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-util-combine-extensions | 2.0.1 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-util-decode-numeric-character-reference | 2.0.2 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-util-decode-string | 2.0.1 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-util-edit-map | 1.0.0 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-util-encode | 2.0.1 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-util-html-tag-name | 2.0.1 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-util-normalize-identifier | 2.0.1 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-util-resolve-all | 2.0.1 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-util-sanitize-uri | 2.0.1 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-util-subtokenize | 2.1.0 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-util-symbol | 2.0.1 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | micromark-util-types | 2.0.3 | https://github.com/micromark/micromark/tree/main#readme | Titus Wormer |
| MIT | mime-db | 1.52.0, 1.54.0 | https://github.com/jshttp/mime-db#readme | — |
| MIT | mime-types | 2.1.35, 3.0.2 | https://github.com/jshttp/mime-types#readme | — |
| MIT | minimist | 1.2.8 | https://github.com/minimistjs/minimist | James Halliday |
| MIT | mitt | 3.0.1 | https://github.com/developit/mitt | — |
| MIT | mnemonist | 0.39.8 | https://github.com/yomguithereal/mnemonist#readme | Guillaume Plique |
| MIT | modern-tar | 0.8.7 | https://github.com/ayuhito/modern-tar | Ayuhito |
| MIT | ms | 2.1.3 | https://github.com/vercel/ms#readme | — |
| MIT | multer | 2.5.0 | https://github.com/expressjs/multer#readme | — |
| MIT | mustache | 4.2.0 | https://github.com/janl/mustache.js | mustache.js Authors |
| MIT | mysql2 | 3.25.0 | https://sidorares.github.io/node-mysql2/docs | Andrey Sidorov |
| MIT | nanoid | 3.3.20 | https://github.com/ai/nanoid#readme | Andrey Sitnik |
| MIT | negotiator | 1.1.0 | https://github.com/jshttp/negotiator#readme | — |
| MIT | node-abort-controller | 3.1.1 | https://github.com/southpolesteve/node-abort-controller#readme | Steve Faulkner |
| MIT | node-domexception | 1.0.0 | https://github.com/jimmywarting/node-domexception#readme | Jimmy Wärting |
| MIT | node-ensure | 0.0.0 | https://github.com/bauerca/node-ensure | Carl A. Bauer |
| MIT | node-fetch | 2.7.0 | https://github.com/bitinn/node-fetch | David Frank |
| MIT | node-int64 | 0.4.0 | https://github.com/broofa/node-int64#readme | Robert Kieffer |
| MIT | node-releases | 2.0.67 | https://github.com/chicoxyzzy/node-releases#readme | Sergey Rubanov |
| MIT | non-error | 0.1.0 | https://github.com/sindresorhus/non-error#readme | Sindre Sorhus |
| MIT | normalize-path | 3.0.0 | https://github.com/jonschlinkert/normalize-path | Jon Schlinkert |
| MIT | object-assign | 4.1.1 | https://github.com/sindresorhus/object-assign#readme | Sindre Sorhus |
| MIT | object-inspect | 1.14.0 | https://github.com/inspect-js/object-inspect | James Halliday |
| MIT | object-keys | 1.1.1 | https://github.com/ljharb/object-keys#readme | Jordan Harband |
| MIT | obliterator | 2.0.5 | https://github.com/yomguithereal/obliterator#readme | Guillaume Plique |
| MIT | officeparser | 8.9.0 | https://officeparser.harshankur.com | Harsh Ankur |
| MIT | ohash | 2.0.12 | https://github.com/unjs/ohash#readme | — |
| MIT | ollama | 0.6.4 | https://github.com/ollama/ollama-js | Saul Boyd |
| MIT | on-finished | 2.4.2 | https://github.com/jshttp/on-finished#readme | — |
| MIT | one-time | 1.0.0 | https://github.com/3rd-Eden/one-time#readme | Arnout Kazemier |
| MIT | onnxruntime-common | 1.30.0, 1.31.0-dev.20260911-2a43ec07e | https://github.com/Microsoft/onnxruntime#readme | fs-eire |
| MIT | onnxruntime-node | 1.30.0 | https://github.com/Microsoft/onnxruntime#readme | fs-eire |
| MIT | onnxruntime-web | 1.31.0-dev.20260914-8d85527a0 | https://github.com/Microsoft/onnxruntime#readme | fs-eire |
| MIT | openapi-types | 13.1.1 | https://github.com/kogosoftwarellc/open-api/tree/master/packages/openapi-types#readme | Joseph Spencer |
| MIT | opencollective-postinstall | 2.0.3 | https://github.com/opencollective/opencollective-postinstall#readme | Xavier Damman |
| MIT | otpauth | 9.6.0 | https://github.com/hectorm/otpauth | Héctor Molinero Fernández |
| MIT | p-finally | 1.0.0 | https://github.com/sindresorhus/p-finally#readme | Sindre Sorhus |
| MIT | p-queue | 6.6.2 | https://github.com/sindresorhus/p-queue#readme | — |
| MIT | p-timeout | 3.2.0 | https://github.com/sindresorhus/p-timeout#readme | Sindre Sorhus |
| MIT | pandemonium | 2.4.1 | https://github.com/yomguithereal/pandemonium#readme | Guillaume Plique |
| MIT | parse-entities | 4.0.2 | https://github.com/wooorm/parse-entities#readme | Titus Wormer |
| MIT | parse5 | 8.1.1 | https://parse5.js.org | Ivan Nikulin |
| MIT | parseurl | 1.3.3 | https://github.com/pillarjs/parseurl#readme | — |
| MIT | path-key | 3.1.1 | https://github.com/sindresorhus/path-key#readme | Sindre Sorhus |
| MIT | path-to-regexp | 8.4.2 | https://github.com/pillarjs/path-to-regexp#readme | — |
| MIT | pathe | 2.0.3 | https://github.com/unjs/pathe#readme | — |
| MIT | pdf-parse | 1.1.4 | https://github.com/mehmet-kozan/pdf-parse | Mehmet Kozan |
| MIT | perfect-debounce | 2.1.0 | https://github.com/unjs/perfect-debounce#readme | — |
| MIT | pg | 8.23.1 | https://github.com/brianc/node-postgres | Brian Carlson |
| MIT | pg-boss | 12.43.0 | https://pgboss.io | timgit |
| MIT | pg-cloudflare | 1.4.1 | https://github.com/brianc/node-postgres#readme | — |
| MIT | pg-connection-string | 2.14.1 | https://github.com/brianc/node-postgres/tree/master/packages/pg-connection-string | Blaine Bublitz |
| MIT | pg-pool | 3.14.0 | https://github.com/brianc/node-postgres/tree/master/packages/pg-pool#readme | Brian M. Carlson |
| MIT | pg-protocol | 1.16.1 | https://github.com/brianc/node-postgres#readme | — |
| MIT | pg-types | 2.2.0 | https://github.com/brianc/node-pg-types | Brian M. Carlson |
| MIT | pgpass | 1.0.5 | https://github.com/hoegaarden/pgpass#readme | Hannes Hörl |
| MIT | pgvector | 0.3.1 | https://github.com/pgvector/pgvector-node | Andrew Kane |
| MIT | picomatch | 4.0.7 | https://github.com/micromatch/picomatch | Jon Schlinkert |
| MIT | pkce-challenge | 5.0.2 | https://github.com/crouchcd/pkce-challenge#readme | crouchcd |
| MIT | pkg-types | 2.4.0 | https://github.com/unjs/pkg-types#readme | — |
| MIT | platform | 1.3.6 | https://github.com/bestiejs/platform.js#readme | Benjamin Tan |
| MIT | postcss | 8.5.35 | https://postcss.org/ | Andrey Sitnik |
| MIT | postgres-array | 2.0.0, 3.0.4 | https://github.com/bendrucker/postgres-array#readme | Ben Drucker |
| MIT | postgres-bytea | 1.0.1 | https://github.com/bendrucker/postgres-bytea#readme | Ben Drucker |
| MIT | postgres-date | 1.0.7 | https://github.com/bendrucker/postgres-date#readme | Ben Drucker |
| MIT | postgres-interval | 1.2.0 | https://github.com/bendrucker/postgres-interval#readme | Ben Drucker |
| MIT | preact | 10.29.8 | https://preactjs.com | — |
| MIT | prettier | 3.10.1 | https://prettier.io | James Long |
| MIT | prism-react-renderer | 2.4.1 | https://github.com/FormidableLabs/prism-react-renderer#readme | — |
| MIT | process | 0.11.10 | https://github.com/shtylman/node-process#readme | Roman Shtylman |
| MIT | process-nextick-args | 2.0.1 | https://github.com/calvinmetcalf/process-nextick-args | — |
| MIT | proper-lockfile | 4.1.2 | https://github.com/moxystudio/node-proper-lockfile | André Cruz |
| MIT | property-information | 7.2.0 | https://github.com/wooorm/property-information#readme | Titus Wormer |
| MIT | proxy-addr | 2.0.8 | https://github.com/jshttp/proxy-addr#readme | Douglas Christopher Wilson |
| MIT | punycode | 2.3.1 | https://mths.be/punycode | Mathias Bynens |
| MIT | punycode.js | 2.3.1 | https://mths.be/punycode | Mathias Bynens |
| MIT | pure-rand | 6.1.0 | https://github.com/dubzzz/pure-rand#readme | Nicolas DUBIEN |
| MIT | q | 1.5.1 | https://github.com/kriskowal/q | Kris Kowal |
| MIT | range-parser | 1.3.0 | https://github.com/jshttp/range-parser#readme | TJ Holowaychuk |
| MIT | rate-limit-redis | 6.0.2 | https://github.com/express-rate-limit/rate-limit-redis | Wyatt Johnson |
| MIT | raw-body | 3.0.2 | https://github.com/stream-utils/raw-body#readme | Jonathan Ong |
| MIT | rc9 | 3.1.0 | https://github.com/unjs/rc9#readme | — |
| MIT | react | 19.3.1 | https://react.dev/ | — |
| MIT | react-day-picker | 10.0.3 | https://daypicker.dev | Giampaolo Bellavite |
| MIT | react-dom | 19.3.1 | https://react.dev/ | — |
| MIT | react-hook-form | 7.93.0 | https://react-hook-form.com | Beier |
| MIT | react-i18next | 17.1.13 | https://github.com/i18next/react-i18next | Jan Mühlemann |
| MIT | react-is | 19.3.1 | https://react.dev/ | — |
| MIT | react-markdown | 10.1.0 | https://github.com/remarkjs/react-markdown#readme | Espen Hovlandsdal |
| MIT | react-redux | 9.3.1 | https://github.com/reduxjs/react-redux | Dan Abramov |
| MIT | react-remove-scroll | 2.7.2 | https://github.com/theKashey/react-remove-scroll#readme | Anton Korzunov |
| MIT | react-remove-scroll-bar | 2.3.8 | https://github.com/theKashey/react-remove-scroll-bar#readme | Anton Korzunov |
| MIT | react-resizable-panels | 4.27.5 | https://react-resizable-panels.vercel.app/ | Brian Vaughn |
| MIT | react-style-singleton | 2.2.3 | https://github.com/theKashey/react-style-singleton#readme | Anton Korzunov |
| MIT | read-excel-file | 9.3.29 | https://gitlab.com/catamphetamine/read-excel-file#readme | catamphetamine |
| MIT | readable-stream | 2.3.8, 3.6.2, 4.8.0 | https://github.com/nodejs/readable-stream | — |
| MIT | readdirp | 5.1.1 | https://github.com/paulmillr/readdirp | Thorsten Lorenz |
| MIT | recharts | 3.11.3 | https://github.com/recharts/recharts | recharts group |
| MIT | redis-errors | 1.2.0 | https://github.com/NodeRedis/redis-errors#readme | Ruben Bridgewater |
| MIT | redis-parser | 3.0.0 | https://github.com/NodeRedis/node-redis-parser#readme | Ruben Bridgewater |
| MIT | redlock | 5.0.0-beta.2 | https://github.com/mike-marcacci/node-redlock#readme | Mike Marcacci |
| MIT | redux | 5.0.1 | http://redux.js.org | — |
| MIT | redux-thunk | 3.1.0 | https://github.com/reduxjs/redux-thunk | Dan Abramov |
| MIT | regenerator-runtime | 0.13.11 | https://github.com/facebook/regenerator/tree/main#readme | Ben Newman |
| MIT | remark-gfm | 4.0.1 | https://github.com/remarkjs/remark-gfm#readme | Titus Wormer |
| MIT | remark-parse | 11.0.0 | https://remark.js.org | Titus Wormer |
| MIT | remark-rehype | 11.1.2 | https://github.com/remarkjs/remark-rehype#readme | Titus Wormer |
| MIT | remark-stringify | 11.0.0 | https://remark.js.org | Titus Wormer |
| MIT | remeda | 2.33.4 | https://remedajs.com/ | Łukasz Sentkiewicz |
| MIT | require-directory | 2.1.1 | https://github.com/troygoode/node-require-directory/ | Troy Goode |
| MIT | require-from-string | 2.0.2 | https://github.com/floatdrop/require-from-string#readme | Vsevolod Strukchinsky |
| MIT | reselect | 5.2.0 | https://github.com/reduxjs/reselect#readme | — |
| MIT | ret | 0.5.1 | https://github.com/fent/ret.js#readme | fent |
| MIT | retry | 0.12.0 | https://github.com/tim-kos/node-retry | Tim Koschützki |
| MIT | rolldown | 1.5.1 | https://rolldown.rs/ | — |
| MIT | rou3 | 0.8.1 | https://github.com/h3js/rou3#readme | — |
| MIT | router | 2.3.0 | https://github.com/pillarjs/router#readme | Douglas Christopher Wilson |
| MIT | rrule-temporal | 2.3.2 | https://ggaabe.github.io/rrule-temporal/ | ggaabe |
| MIT | safe-buffer | 5.1.2, 5.2.1 | https://github.com/feross/safe-buffer | Feross Aboukhadijeh |
| MIT | safe-regex2 | 5.1.2 | https://github.com/fastify/safe-regex2 | James Halliday |
| MIT | safe-stable-stringify | 2.5.0 | https://github.com/BridgeAR/safe-stable-stringify#readme | Ruben Bridgewater |
| MIT | safer-buffer | 2.1.2 | https://github.com/ChALkeR/safer-buffer#readme | Nikita Skovoroda |
| MIT | saxen | 12.1.0 | https://github.com/nikku/saxen#readme | Nico Rehwaldt |
| MIT | scheduler | 0.28.0 | https://react.dev/ | — |
| MIT | section-matter | 1.0.0 | https://github.com/jonschlinkert/section-matter | Jon Schlinkert |
| MIT | send | 1.2.1 | https://github.com/pillarjs/send#readme | TJ Holowaychuk |
| MIT | serialize-error | 13.1.0, 8.1.0 | https://github.com/sindresorhus/serialize-error#readme | Sindre Sorhus |
| MIT | seroval | 1.8.3 | https://seroval.vercel.app | Alexis Munsayac |
| MIT | seroval-plugins | 1.8.0 | https://seroval.vercel.app/docs/using-plugins | Alexis Munsayac |
| MIT | serve-static | 2.2.1 | https://github.com/expressjs/serve-static#readme | Douglas Christopher Wilson |
| MIT | setimmediate | 1.0.5 | https://github.com/YuzuJS/setImmediate#readme | YuzuJS |
| MIT | shebang-command | 2.0.0 | https://github.com/kevva/shebang-command#readme | Kevin Mårtensson |
| MIT | shebang-regex | 3.0.0 | https://github.com/sindresorhus/shebang-regex#readme | Sindre Sorhus |
| MIT | side-channel | 1.1.1 | https://github.com/ljharb/side-channel#readme | Jordan Harband |
| MIT | side-channel-list | 1.0.1 | https://github.com/ljharb/side-channel-list#readme | Jordan Harband |
| MIT | side-channel-map | 1.0.1 | https://github.com/ljharb/side-channel-map#readme | Jordan Harband |
| MIT | side-channel-weakmap | 1.0.2 | https://github.com/ljharb/side-channel-weakmap#readme | Jordan Harband |
| MIT | simple-git | 4.3.0 | https://github.com/steveukx/git-js#readme | Steve King |
| MIT | snappyjs | 0.7.0 | https://github.com/zhipeng-jia/snappyjs#readme | Zhipeng Jia |
| MIT | sonner | 2.0.8 | https://sonner.emilkowal.ski/ | Emil Kowalski |
| MIT | space-separated-tokens | 2.0.2 | https://github.com/wooorm/space-separated-tokens#readme | Titus Wormer |
| MIT | sql-escaper | 1.10.2 | https://github.com/mysqljs/sql-escaper#readme | https://github.com/mysqljs |
| MIT | srvx | 0.11.22, 1.0.8 | https://srvx.h3.dev | — |
| MIT | stack-trace | 0.0.10 | https://github.com/felixge/node-stack-trace | Felix Geisendörfer |
| MIT | standard-as-callback | 2.1.0 | https://github.com/luin/asCallback#readme | luin |
| MIT | statuses | 2.0.2 | https://github.com/jshttp/statuses#readme | — |
| MIT | std-env | 3.10.0 | https://github.com/unjs/std-env#readme | — |
| MIT | stdnum | 1.17.5 | https://github.com/koblas/stdnum-js#readme | David Koblas |
| MIT | stream-browserify | 3.0.0 | https://github.com/browserify/stream-browserify | James Halliday |
| MIT | streamsearch | 1.1.0 | https://github.com/mscdex/streamsearch#readme | Brian White |
| MIT | streamx | 2.28.1 | https://github.com/mafintosh/streamx | Mathias Buus |
| MIT | string_decoder | 1.1.1, 1.4.0 | https://github.com/nodejs/string_decoder | — |
| MIT | string-width | 4.2.3, 7.2.0, 8.3.0 | https://github.com/sindresorhus/string-width#readme | Sindre Sorhus |
| MIT | stringify-entities | 4.0.5 | https://github.com/wooorm/stringify-entities#readme | Titus Wormer |
| MIT | strip-ansi | 6.0.1, 7.2.0 | https://github.com/chalk/strip-ansi#readme | Sindre Sorhus |
| MIT | strip-bom-string | 1.0.0 | https://github.com/jonschlinkert/strip-bom-string | Jon Schlinkert |
| MIT | strtok3 | 10.8.0 | https://github.com/Borewit/strtok3#readme | Borewit |
| MIT | style-to-object | 2.0.2 | https://github.com/remarkablemark/style-to-object#readme | Mark |
| MIT | supports-color | 8.1.1 | https://github.com/chalk/supports-color#readme | Sindre Sorhus |
| MIT | swagger-jsdoc | 6.3.0 | https://github.com/Surnet/swagger-jsdoc | https://github.com/Surnet/swagger-jsdoc/graphs/contributors |
| MIT | swagger-ui-express | 5.0.1 | https://github.com/scottie1984/swagger-ui-express | Stephen Scott |
| MIT | symbol-tree | 3.2.4 | https://github.com/jsdom/js-symbol-tree#symbol-tree | Joris van der Wel |
| MIT | tagged-tag | 1.0.0 | https://github.com/sindresorhus/tagged-tag#readme | Sindre Sorhus |
| MIT | tailwind-merge | 3.7.3 | https://github.com/dcastil/tailwind-merge | Dany Castillo |
| MIT | tailwindcss | 4.3.5 | https://tailwindcss.com | — |
| MIT | tapable | 2.3.4 | https://github.com/webpack/tapable | Tobias Koppers @sokra |
| MIT | tar-stream | 3.3.0 | https://github.com/mafintosh/tar-stream | Mathias Buus |
| MIT | teex | 1.0.1 | https://github.com/mafintosh/teex | Mathias Buus |
| MIT | text-hex | 1.0.0 | https://github.com/3rd-Eden/text-hex | Arnout Kazemier |
| MIT | tiny-invariant | 1.3.3 | https://github.com/alexreardon/tiny-invariant#readme | Alex Reardon |
| MIT | tinyglobby | 0.2.17 | https://superchupu.dev/tinyglobby | Superchupu |
| MIT | tldts | 7.6.4 | https://github.com/remusao/tldts#readme | Rémi Berson |
| MIT | tldts-core | 7.6.4 | https://github.com/remusao/tldts#readme | Rémi Berson |
| MIT | toidentifier | 1.0.1 | https://github.com/component/toidentifier#readme | Douglas Christopher Wilson |
| MIT | token-types | 6.2.0 | https://github.com/Borewit/token-types#readme | Borewit |
| MIT | tr46 | 0.0.3, 6.0.0 | https://github.com/Sebmaster/tr46.js#readme | Sebastian Mayr |
| MIT | trim-lines | 3.0.1 | https://github.com/wooorm/trim-lines#readme | Titus Wormer |
| MIT | triple-beam | 1.4.1 | https://github.com/winstonjs/triple-beam#readme | Charlie Robbins |
| MIT | trough | 2.2.0 | https://github.com/wooorm/trough#readme | Titus Wormer |
| MIT | tsx | 4.23.16 | https://tsx.hirok.io | Hiroki Osame |
| MIT | turndown | 7.2.5 | https://github.com/mixmark-io/turndown#readme | Dom Christie |
| MIT | tw-animate-css | 1.5.0 | https://github.com/Wombosvideo/tw-animate-css#readme | Luca Bosin |
| MIT | type-is | 1.6.18, 2.1.0 | https://github.com/jshttp/type-is#readme | — |
| MIT | typed-query-selector | 2.12.4 | https://github.com/g-plane/typed-query-selector#readme | Pig Fang |
| MIT | uc.micro | 3.0.0 | https://github.com/markdown-it/uc.micro#readme | — |
| MIT | ufo | 1.6.4 | https://github.com/unjs/ufo#readme | — |
| MIT | uint8array-extras | 1.6.0 | https://github.com/sindresorhus/uint8array-extras#readme | Sindre Sorhus |
| MIT | underscore | 1.13.8 | https://underscorejs.org | Jeremy Ashkenas |
| MIT | undici | 7.30.2 | https://undici.nodejs.org | — |
| MIT | undici-types | 5.26.5, 7.24.6, 8.9.0 | https://undici.nodejs.org | — |
| MIT | unified | 11.0.5 | https://unifiedjs.com | Titus Wormer |
| MIT | unist-util-is | 6.0.1 | https://github.com/syntax-tree/unist-util-is#readme | Titus Wormer |
| MIT | unist-util-position | 5.0.0 | https://github.com/syntax-tree/unist-util-position#readme | Titus Wormer |
| MIT | unist-util-stringify-position | 4.0.0 | https://github.com/syntax-tree/unist-util-stringify-position#readme | Titus Wormer |
| MIT | unist-util-visit | 5.2.0 | https://github.com/syntax-tree/unist-util-visit#readme | Titus Wormer |
| MIT | unist-util-visit-parents | 6.1.0 | https://github.com/syntax-tree/unist-util-visit-parents#readme | Titus Wormer |
| MIT | unpipe | 1.0.0 | https://github.com/stream-utils/unpipe#readme | Douglas Christopher Wilson |
| MIT | unplugin | 3.7.0 | https://unplugin.unjs.io | — |
| MIT | unzipper-esm | 0.13.3 | https://github.com/catamphetamine/node-unzipper#readme | Ziggy Jonsson |
| MIT | update-browserslist-db | 1.4.0 | https://github.com/browserslist/update-db#readme | Andrey Sitnik |
| MIT | use-callback-ref | 1.3.3 | — | theKashey |
| MIT | use-sidecar | 1.1.3 | https://github.com/theKashey/use-sidecar | theKashey |
| MIT | use-sync-external-store | 1.7.0 | https://github.com/react/react#readme | — |
| MIT | util-deprecate | 1.0.2 | https://github.com/TooTallNate/util-deprecate | Nathan Rajlich |
| MIT | uuid | 13.0.2, 14.0.3 | https://github.com/uuidjs/uuid#readme | — |
| MIT | valibot | 1.4.2 | https://valibot.dev | Fabian Hiller |
| MIT | varint | 6.0.0 | https://github.com/chrisdickinson/varint#readme | Chris Dickinson |
| MIT | vary | 1.1.2 | https://github.com/jshttp/vary#readme | Douglas Christopher Wilson |
| MIT | vaul | 1.1.2 | https://vaul.emilkowal.ski/ | Emil Kowalski |
| MIT | vfile | 6.0.3 | https://github.com/vfile/vfile#readme | Titus Wormer |
| MIT | vfile-message | 4.0.4 | https://github.com/vfile/vfile-message#readme | Titus Wormer |
| MIT | vite | 8.4.4 | https://vite.dev | Evan You |
| MIT | vitefu | 1.1.4 | https://github.com/svitejs/vitefu#readme | — |
| MIT | w3c-xmlserializer | 5.0.0 | https://github.com/jsdom/w3c-xmlserializer#readme | — |
| MIT | web-streams-polyfill | 3.3.3, 4.0.0-beta.3 | https://github.com/MattiasBuelens/web-streams-polyfill#readme | Mattias Buelens |
| MIT | webpack-virtual-modules | 0.6.2 | https://github.com/sysgears/webpack-virtual-modules#readme | SysGears INC |
| MIT | whatwg-fetch | 3.6.20 | https://github.com/github/fetch#readme | — |
| MIT | whatwg-mimetype | 5.0.0 | https://github.com/jsdom/whatwg-mimetype#readme | Domenic Denicola |
| MIT | whatwg-url | 16.0.1, 5.0.0 | https://github.com/jsdom/whatwg-url#readme | Sebastian Mayr |
| MIT | winston | 3.19.0 | https://github.com/winstonjs/winston#readme | Charlie Robbins |
| MIT | winston-transport | 4.9.0 | https://github.com/winstonjs/winston-transport#readme | Charlie Robbins |
| MIT | worker-f | 0.1.25 | https://gitlab.com/catamphetamine/worker-f#readme | catamphetamine |
| MIT | wrap-ansi | 7.0.0, 9.0.2 | https://github.com/chalk/wrap-ansi#readme | Sindre Sorhus |
| MIT | ws | 5.2.8, 8.23.1, 8.23.3 | https://github.com/websockets/ws | Einar Otto Stangvik |
| MIT | xmlbuilder | 10.1.1 | http://github.com/oozcitak/xmlbuilder-js | Ozgur Ozcitak |
| MIT | xmlbuilder2 | 4.0.3 | https://github.com/oozcitak/xmlbuilder2 | Ozgur Ozcitak |
| MIT | xmlchars | 2.2.0 | https://github.com/lddubeau/xmlchars#readme | Louis-Dominique Dubeau |
| MIT | xtend | 4.0.2 | https://github.com/Raynos/xtend | Raynos |
| MIT | xxhash-wasm | 1.1.0 | https://github.com/jungomi/xxhash-wasm#readme | Michael Jungo |
| MIT | yargs | 17.7.3, 18.2.0 | https://yargs.js.org/ | — |
| MIT | youtube-transcript-plus | 2.0.5 | https://github.com/ericmmartin/youtube-transcript-plus | ericmmartin |
| MIT | zeptomatch | 2.1.0 | https://github.com/fabiospampinato/zeptomatch#readme | — |
| MIT | zip-stream | 7.0.5 | https://github.com/archiverjs/node-zip-stream | Chris Talkington |
| MIT | zlibjs | 0.3.1 | https://github.com/imaya/zlib.js | Yuta Imaya |
| MIT | zod | 4.6.7 | https://zod.dev | Colin McDonnell |
| MIT | zustand | 5.1.0 | https://github.com/pmndrs/zustand | Paul Henschel |
| MIT | zwitch | 2.0.4 | https://github.com/wooorm/zwitch#readme | Titus Wormer |
| MIT and ISC | @visx/vendor | 4.0.0-alpha.0 | https://github.com/airbnb/visx#readme | @williaster |
| MIT AND ISC AND BSD-3-Clause | victory-vendor | 38.1.1 | https://commerce.nearform.com/open-source/victory | Formidable |
| MIT-0 | @csstools/color-helpers | 6.1.3 | https://github.com/csstools/postcss-plugins/tree/main/packages/color-helpers#readme | — |
| MIT-0 | @csstools/css-syntax-patches-for-csstree | 1.1.17 | https://github.com/csstools/postcss-plugins/tree/main/packages/css-syntax-patches-for-csstree#readme | — |
| MIT-0 | nodemailer | 10.6.7 | https://nodemailer.com/ | Andris Reinman |
| MPL-2.0 | lightningcss | 1.33.0 | https://github.com/parcel-bundler/lightningcss#readme | — |
| MPL-2.0 | lightningcss-linux-x64-gnu | 1.33.0 | https://github.com/parcel-bundler/lightningcss#readme | — |
| MPL-2.0 | web-push | 3.6.7 | https://github.com/web-push-libs/web-push#readme | Marco Castelluccio |
| OFL-1.1 | @fontsource-variable/geist | 5.3.1 | https://fontsource.org/fonts/geist | Google Inc. |
| OFL-1.1 | @fontsource-variable/geist-mono | 5.3.1 | https://fontsource.org/fonts/geist-mono | Google Inc. |
| OFL-1.1 | @fontsource-variable/inter | 5.3.2 | https://fontsource.org/fonts/inter | Google Inc. |
| PSF-2.0 | argparse | 3.0.4 | https://github.com/nodeca/argparse#readme | — |
| Python-2.0 | argparse | 2.0.1 | https://github.com/nodeca/argparse#readme | — |
| Unlicense | isbot | 5.2.5 | https://isbot.js.org | — |
| Unlicense | postgres | 3.4.7 | https://github.com/porsager/postgres | Rasmus Porsager |
| Unlicense | robust-predicates | 3.0.3 | https://github.com/mourner/robust-predicates#readme | Vladimir Agafonkin |

## Footnote: `Unknown` licenses

`pnpm licenses list` reports `Unknown` for packages whose license is
detected from a shipped file (LICENSE or README) rather than the `package.json` field. The
actual licenses (detected by `license-checker-rseidelsohn`) are:

| Package | Actual license |
|---------|-----------------|
| flatbuffers | Apache-2.0 (detected as "Custom: LICENSE.txt" by license-checker-rseidelsohn) |
