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

const { scrubFrontendBuildPaths, stripBuildRootPrefixes, flattenRevisionDirs, REPO_ROOT } = require('./tauri/prepare-desktop.cjs')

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

// 3b. Both separator representations of the checkout root are stripped
// (a Windows runner has a backslash REPO_ROOT while Vite emits forward slashes).
assert.strictEqual(
  stripBuildRootPrefixes('C:/a/packages/frontend/src/routes/x.tsx', 'C:\\a'),
  'packages/frontend/src/routes/x.tsx',
)
assert.strictEqual(
  stripBuildRootPrefixes('C:\\a\\packages\\frontend\\src\\routes\\x.tsx', 'C:\\a'),
  'packages\\frontend\\src\\routes\\x.tsx',
)
assert.strictEqual(stripBuildRootPrefixes('/repo/packages/x.ts', '/repo'), 'packages/x.ts')

// 4. A revision-pinned download is flattened to the layout the runtime loads.
const modelRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-desktop-test-'))
try {
  const model = path.join(modelRoot, 'Xenova', 'all-MiniLM-L6-v2')
  const rev = '751bff37182d3f1213fa05d7196b954e230abad9'
  fs.mkdirSync(path.join(model, rev, 'onnx'), { recursive: true })
  fs.writeFileSync(path.join(model, rev, 'config.json'), '{"a":1}\n')
  fs.writeFileSync(path.join(model, rev, 'onnx', 'model_quantized.onnx'), 'onnx\n')
  // transformers.js also leaves a default-layout config.json beside the pinned
  // directory; the bytes are the same and the flatten replaces it.
  fs.writeFileSync(path.join(model, 'config.json'), '{"a":1}\n')
  assert.strictEqual(flattenRevisionDirs(model), 2)
  assert.ok(!fs.existsSync(path.join(model, rev)), 'the revision directory is gone')
  assert.strictEqual(
    fs.readFileSync(path.join(model, 'onnx', 'model_quantized.onnx'), 'utf8'),
    'onnx\n',
  )
  assert.strictEqual(fs.readFileSync(path.join(model, 'config.json'), 'utf8'), '{"a":1}\n')
} finally {
  fs.rmSync(modelRoot, { recursive: true, force: true })
}

console.log('✓ prepare-desktop frontend build-path scrubber and model-cache flattening')
