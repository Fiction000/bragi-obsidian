import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { Ledger, list } from '../src/storage.ts'
import { newEntry } from '../src/records.ts'
import { defaults, locations, snippet } from '../src/paths.ts'
import { filterEntries } from '../src/sidebar.ts'

if (!process.argv[2]) throw Error('Pass the path to a Bragi checkout with dependencies installed.')
const repo = await realpath(process.argv[2])
const require = createRequire(path.join(repo, 'apps/mcp/package.json'))
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')
const core = (name) => import(pathToFileURL(path.join(repo, 'packages/core/src', name + '.ts')).href)
const proposals = await core('proposals'),
  decisions = await core('ledger'),
  examples = await core('examples'),
  registers = await core('register'),
  media = await core('medium')
const vault = await realpath(await mkdtemp(path.join(tmpdir(), 'writing-interop-')))
const client = new Client({ name: 'compatibility-test', version: '0.1.0' })
try {
  const config = path.join(vault, 'bragi.config.json')
  await writeFile(
    config,
    JSON.stringify({
      vault,
      ledgerDir: 'rules',
      proposals: 'queue',
      author: 'Writer',
      mediumAliases: { blog: ['Diary'] },
    }),
  )
  const loc = await locations(vault, { ...defaults, ledger: config })
  const ledger = new Ledger(loc)
  const scope = {
    author: 'Writer',
    medium: 'blog',
    register: 'r2-builder',
    date: '2027-01-01',
    why: 'Use the simpler verb.',
  }
  const p = newEntry(scope, 'Use concrete verbs.')
  await ledger.save(p, true)
  const e = newEntry(scope, { before: '確認を行った。', after: '確認した。' })
  await ledger.save(e)
  const unrestricted = { ...scope, register: undefined }
  await ledger.save(newEntry(unrestricted, 'Keep titles short.'), true)
  await ledger.save(newEntry(unrestricted, { before: 'The long title', after: 'Short title' }))
  const { entries, warnings } = await list(loc)
  assert.equal(entries.length, 6)
  const shared = entries.filter((entry) => entry.meta.register === undefined)
  assert.deepEqual(shared.map((entry) => entry.meta.id[0]).sort(), ['D', 'E', 'P'])
  for (const entry of shared) assert.doesNotMatch(entry.raw, /^register:/m)
  assert.deepEqual(warnings, [])
  for (const entry of entries) {
    const parser = { P: proposals.parseProposal, D: decisions.parseDecision, E: examples.parseExample }[
      entry.meta.id[0]
    ]
    assert.deepEqual(parser(entry.raw, entry.file).meta, entry.meta)
  }
  const other = await proposals.proposeDecision(
    loc.proposals,
    loc.ledger,
    {
      slug: 'official',
      proposed_by: 'Writer',
      source: 'Example',
      scope: 'medium',
      medium: 'blog',
      kind: 'phrasing',
      register: ['r1-reflection', 'r6-official'],
      body: 'Use a date.',
    },
    scope.date,
  )
  const candidate = (await list(loc)).entries.find((row) => row.meta.id === other.proposal.meta.id)
  await ledger.review(candidate, 'Reject', scope.date)
  assert.equal(
    (await proposals.loadProposals(loc.proposals)).proposals.find((row) => row.meta.id === candidate.meta.id)
      .meta.status,
    'rejected',
  )
  console.log('Core parsed P/D/E. Plugin resolved a core proposal.')
  const { env } = JSON.parse(snippet('Cursor', loc)).mcpServers.bragi
  const isolated = { ...env, HOME: vault, PATH: process.env.PATH, NODE_DISABLE_COMPILE_CACHE: '1' }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(repo, 'apps/mcp/src/server.ts')],
    env: isolated,
    cwd: vault,
  })
  await client.connect(transport)
  const tools = await client.listTools()
  assert.ok(tools.tools.find((tool) => tool.name === 'get_context').inputSchema.properties.register)
  for (const register of ['r2-builder', 'r6-official']) {
    const medium = 'Ｄｉａｒｙ'
    const cli = execFileSync(
      process.execPath,
      [path.join(repo, 'packages/core/src/bragi.ts'), 'context', '--medium', medium, '--register', register],
      { env: isolated, cwd: vault, encoding: 'utf8' },
    )
    const response = await client.callTool({ name: 'get_context', arguments: { medium, register } })
    assert.ok(!response.isError)
    assert.equal(response.content[0].text.trim(), cli.trim())
    for (const text of ['Use concrete verbs.', '確認した。'])
      assert.equal(cli.includes(text), register === 'r2-builder')
    for (const text of ['Keep titles short.', 'Short title']) assert.ok(cli.includes(text))
    assert.ok(!cli.includes('Use a date.'))
    console.log(register, 'CLI and MCP agree, expected rule and example selection')
  }
  const ids = registers.REGISTERS
  const values = [...ids, null, undefined, '', [], ids.slice(0, 3), ids.slice(2, 5)]
  const names = ['Ｄｉａｒｙ', 'Blog', 'other', ' DIARY ', 'blog']
  let seed = 17
  function pick(options) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return options[seed % options.length]
  }
  for (let i = 0; i < 10000; i++) {
    const register = pick([...ids, '']),
      medium = pick(names),
      value = pick(values),
      stored = pick(names)
    const record = {
      meta: { medium: stored, register: value, status: pick(['pending', 'active', 'retired']) },
    }
    const expected =
      record.meta.status === 'active' &&
      media.sameMedium(stored, medium, loc.aliases) &&
      registers.appliesToRegister(value, register)
    const filtered = filterEntries(
      [record],
      { status: 'active', medium: media.normalizeMediumKey(medium, loc.aliases), register },
      loc.aliases,
    )
    assert.equal(filtered.length, Number(expected))
  }
  console.log('10,000 seeded medium/register/status checks matched')
} finally {
  await client.close()
  await rm(vault, { recursive: true, force: true })
}
