import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { FileSystemAdapter, MarkdownView, notices } from './host.mjs'
import { list } from '../src/storage.ts'
import { defaults, locations } from '../src/paths.ts'
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === 'obsidian') return { shortCircuit: true, url: new URL('./host.mjs', import.meta.url).href }
    return next(name, context)
  },
})
const Bragi = existsSync('main.js')
  ? (await import('../main.js')).default.default
  : (await import('../src/main.ts')).default
hooks.deregister()
async function setup(t, stored = null) {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'bragi-host-')))
  const plugin = new Bragi()
  const file = { path: 'Draft.md' }
  const view = new MarkdownView()
  let value = 'Old text'
  view.file = file
  view.editor = { getValue: () => value }
  const calls = []
  const vault = {
    adapter: new FileSystemAdapter(base),
    getFileByPath: (name) =>
      name === file.path ? file : existsSync(path.join(base, name)) ? { path: name } : null,
    getFolderByPath: (name) => existsSync(path.join(base, name)),
    async createFolder(name) {
      await mkdir(path.join(base, name), { recursive: true })
    },
    async create(name, text) {
      calls.push('create')
      await writeFile(path.join(base, name), text, { flag: 'wx' })
    },
    async process(note, fn) {
      calls.push('process')
      const pathName = path.join(base, note.path)
      await writeFile(pathName, fn(await readFile(pathName, 'utf8')))
    },
  }
  const workspace = {
    getActiveViewOfType: () => view,
    getLeavesOfType: () => [],
    on() {},
    iterateAllLeaves() {},
  }
  plugin.app = { vault, workspace, loadLocalStorage: () => stored }
  globalThis.document = {}
  await plugin.onload()
  t.after(async () => {
    plugin.onunload()
    delete globalThis.document
    await rm(base, { recursive: true, force: true })
  })
  const finish = async () => {
    for (let i = 0; i < 500 && plugin.busy; i++) await delay(5)
    assert.equal(plugin.busy, false)
  }
  const run = async (id) => {
    plugin.commands.get(id).editorCallback(view.editor, view)
    await finish()
  }
  const click = async (label) => {
    plugin.modal.contentEl
      .all()
      .find((node) => node.text === label)
      .onclick()
    await finish()
  }
  const loc = await locations(base, defaults)
  return {
    plugin,
    run,
    click,
    calls,
    edit: (text) => {
      value = text
    },
    read: () => list(loc),
  }
}
test('commands use the live buffer and the vault API for acceptance and examples', async (t) => {
  const host = await setup(t)
  await host.run('mark-baseline')
  host.edit('New text')
  await host.run('review-edits')
  await host.click('Accept rule')
  assert.deepEqual(host.calls, ['create', 'create', 'process'])
  await host.run('review-edits')
  await host.click('Save golden example')
  const { entries } = await host.read()
  assert.equal(entries.length, 3)
  assert.equal(entries[2].before, 'Old text')
  assert.equal(entries[2].after, 'New text')
  assert.equal(entries[1].meta.register, 'r2-builder')
})
test('stale modal, missing baseline, identical text and read-only mode cannot write', async (t) => {
  const host = await setup(t)
  await host.run('review-edits')
  assert.match(notices.at(-1), /Mark this note/)
  await host.run('mark-baseline')
  await host.run('review-edits')
  assert.match(notices.at(-1), /No changes/)
  host.edit('New text')
  await host.run('review-edits')
  host.edit('Another change')
  await host.click('Accept rule')
  assert.match(notices.at(-1), /note changed/)
  host.plugin.settings.readOnly = true
  await host.run('review-edits')
  assert.equal(host.plugin.modal.contentEl.all().filter((node) => node.tag === 'button').length, 0)
  host.plugin.onunload()
  assert.equal(host.plugin.modal, undefined)
  assert.deepEqual(host.calls, [])
})

test('Unrestricted omits the register property from new proposals, decisions and examples', async (t) => {
  const host = await setup(t)
  await host.run('mark-baseline')
  host.edit('New text')
  for (const action of ['Accept rule', 'Save golden example']) {
    await host.run('review-edits')
    const select = host.plugin.modal.contentEl
      .all()
      .find((node) => node.tag === 'select' && node.children.some((option) => option.text === 'Unrestricted'))
    select.value = ''
    await host.click(action)
  }
  const { entries } = await host.read()
  assert.equal(entries.length, 3)
  for (const row of entries) {
    assert.doesNotMatch(row.raw, /^register:/m)
    assert.equal(row.meta.register, undefined)
  }
})
test('malformed local preferences fall back to defaults', async (t) => {
  for (const stored of ['broken', ['bad'], false, 42]) {
    const { plugin } = await setup(t, stored)
    assert.deepEqual(plugin.settings, defaults)
  }
})

test('Claude Desktop and Codex reuse one manual copy field when clipboard access fails', async (t) => {
  const { plugin } = await setup(t)
  const { tab } = plugin
  tab.display()
  const nodes = () => tab.containerEl.all()
  const copy = async (client) =>
    nodes()
      .find((node) => node.client === client)
      .onclick()
  const areas = () => nodes().filter((node) => node.tag === 'textarea')
  await copy('Cursor')
  assert.equal(areas().length, 1)
  const first = areas()[0]
  await copy('Codex')
  assert.equal(areas().length, 1)
  assert.equal(areas()[0], first)
  assert.match(first.value, /mcp_servers\.bragi/)
  await copy('Claude Desktop')
  assert.equal(areas().length, 1)
  assert.deepEqual(JSON.parse(first.value).mcpServers.bragi.args, [
    '--yes',
    '--package=bragi-cms',
    'bragi-mcp',
  ])
})
