// @ts-nocheck
/**
 * Tests for the frontend build-path scrubber in
 * scripts/tauri/prepare-desktop.cjs.
 *
 * The desktop bundle gate refuses build-machine paths. TanStack Start's server
 * manifest embeds each route's absolute source path in `filePath`, which the
 * runtime never reads (`getStartManifest` keeps only preloads/scripts/css), so
 * staging rewrites the checkout prefix away instead of shipping it.
 */

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { scrubFrontendBuildPaths, REPO_ROOT } = require('./tauri/prepare-desktop.cjs')

function withTempManifest(contents, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-desktop-test-'))
  const server = path.join(root, 'server')
  fs.mkdirSync(server, { recursive: true })
  if (contents !== null) {
    fs.writeFileSync(path.join(server, '_tanstack-start-manifest_v-test.mjs'), contents)
  }
  try {
    fn(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

// 1. The absolute checkout prefix is removed and the manifest stays valid JS.
withTempManifest(
  `var tsrStartManifest = () => ({ routes: { __root__: { filePath: "${REPO_ROOT}/packages/frontend/src/routes/__root.tsx" } } });\nexport { tsrStartManifest };\n`,
  (root) => {
    const manifest = path.join(root, 'server', '_tanstack-start-manifest_v-test.mjs')
    assert.strictEqual(scrubFrontendBuildPaths(root), 1)
    const after = fs.readFileSync(manifest, 'utf8')
    assert.ok(!after.includes(REPO_ROOT), 'checkout prefix must be gone')
    assert.ok(
      after.includes('"packages/frontend/src/routes/__root.tsx"'),
      'the route path must stay, relative',
    )
    assert.ok(after.includes('export { tsrStartManifest }'), 'the module must stay intact')
  },
)

// 2. A manifest without an absolute path is left byte-identical.
withTempManifest('var m = { filePath: "packages/frontend/src/routes/index.tsx" };\n', (root) => {
  const manifest = path.join(root, 'server', '_tanstack-start-manifest_v-test.mjs')
  const before = fs.readFileSync(manifest, 'utf8')
  assert.strictEqual(scrubFrontendBuildPaths(root), 0)
  assert.strictEqual(fs.readFileSync(manifest, 'utf8'), before)
})

// 3. No frontend tree: a no-op, never a throw.
const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-desktop-test-'))
try {
  assert.strictEqual(scrubFrontendBuildPaths(empty), 0)
} finally {
  fs.rmSync(empty, { recursive: true, force: true })
}

console.log('✓ prepare-desktop frontend build-path scrubber')
