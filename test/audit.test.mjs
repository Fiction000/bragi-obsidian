import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { build } from 'esbuild'
const read = (file) => readFileSync(file, 'utf8')
const manifest = JSON.parse(read('manifest.json'))
test('desktop manifest, release version and minimum app version agree', () => {
  assert.equal(manifest.id, 'bragi')
  assert.equal(manifest.name, 'Bragi')
  assert.equal(manifest.isDesktopOnly, true)
  assert.equal(manifest.version, '0.1.0')
  assert.equal(manifest.version, JSON.parse(read('package.json')).version)
  assert.match(manifest.minAppVersion, /^\d+\.\d+\.\d+$/)
  assert.equal(JSON.parse(read('versions.json'))[manifest.version], manifest.minAppVersion)
  assert.ok(manifest.author && manifest.description.length <= 250 && manifest.description.endsWith('.'))
  for (const file of ['styles.css', 'README.md', 'LICENSE']) assert.ok(existsSync(file))
})
test('source and generated plugin avoid unsafe markup, telemetry and unscoped resets', async () => {
  const result = await build({
    entryPoints: ['src/main.ts'],
    platform: 'node',
    bundle: true,
    format: 'cjs',
    external: ['obsidian'],
    write: false,
  })
  const forbidden = [
    'inner' + 'HTML',
    'outer' + 'HTML',
    'insertAdjacent' + 'HTML',
    'detach' + 'LeavesOfType',
    'eval' + '(',
  ]
  const files = [result.outputFiles[0].text, ...(existsSync('main.js') ? [read('main.js')] : [])]
  for (const data of files) for (const api of forbidden) assert.equal(data.includes(api), false, api)
  for (const file of readdirSync('src', { recursive: true }).filter((f) => f.endsWith('.ts'))) {
    const source = read('src/' + file)
    assert.doesNotMatch(source, /\b(?:requestUrl|fetch|XMLHttpRequest|WebSocket|setInterval|child_process)\b/)
  }
  assert.doesNotMatch(read('styles.css'), /:where\(/)
})
test('project files contain no home paths, personal handles, keys or tokens', () => {
  const checks = [
    new RegExp('/' + '(?:Users|home)/[^/]+/', 'i'),
    /\b[A-Za-z]:\\+Users\\+/i,
    /\b(?:[a-z]{2,12}[-_]){1,3}[A-Za-z0-9_-]{30,}\b/,
    /-{5}BEGIN [A-Z ]*KEY-{5}/,
    /(?:^|[\s(])@[a-z0-9_]{3,}\b/im,
  ]
  for (const file of [
    ...readdirSync('.').filter((f) => /\.(json|mjs|md|css)$/.test(f)),
    ...['src', 'scripts', 'test'].flatMap((dir) =>
      readdirSync(dir, { recursive: true })
        .filter((f) => /\.(ts|mjs|json)$/.test(f))
        .map((f) => dir + '/' + f),
    ),
  ]) {
    const content = read(file)
    for (const pattern of checks)
      assert.doesNotMatch(content.replaceAll(/@(keyframes|media)\b/g, ''), pattern, file)
  }
})
