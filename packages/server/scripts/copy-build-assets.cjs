/**
 * Cross-platform build asset copy (Windows portability, Phase 284).
 *
 * The `build` script used to chain `mkdir -p` / `cp src/.../* dest/`, which
 * cmd.exe cannot run (`The syntax of the command is incorrect.`) — it broke
 * `pnpm build` on windows-latest. This script keeps the same two copies with
 * plain node:fs so the build works on Linux, macOS and Windows alike:
 *   - src/templates/*.json -> dist/templates/   (template seeder)
 *   - src/__tests__/fixtures/dlp-eval/* -> dist/__tests__/fixtures/dlp-eval/
 */
const fs = require('node:fs');
const path = require('node:path');

const SERVER_DIR = path.resolve(__dirname, '..');

const COPIES = [
  { from: 'src/templates', to: 'dist/templates', jsonOnly: true },
  { from: 'src/__tests__/fixtures/dlp-eval', to: 'dist/__tests__/fixtures/dlp-eval', jsonOnly: false },
];

let copied = 0;
for (const { from, to, jsonOnly } of COPIES) {
  const srcDir = path.join(SERVER_DIR, from);
  const destDir = path.join(SERVER_DIR, to);
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (jsonOnly && !entry.name.endsWith('.json')) continue;
    fs.copyFileSync(path.join(srcDir, entry.name), path.join(destDir, entry.name));
    copied += 1;
  }
}

console.log(`copy-build-assets: copied ${copied} file(s) into dist/`);
