import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, writeFile, mkdir, readdir, realpath, rm, symlink } from 'node:fs/promises'
import { baseline, mark, snapshotFile, disk, Ledger, list } from '../src/storage.ts'
import { locations, defaults } from '../src/paths.ts'
import { newEntry } from '../src/records.ts'
const scope = { author: 'Editor', register: 'r2-builder', why: 'Clarity', medium: 'Blog', date: '2027-01-01' }
async function setup(t) {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'bragi-test-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const vault = path.join(base, 'vault')
  await mkdir(vault)
  const loc = await locations(vault, defaults)
  const ledger = new Ledger(loc)
  const proposal = newEntry(scope, 'Prefer verbs.')
  return { base, vault, loc, ledger, proposal }
}
test('empty reads create no folders or snapshots', async (t) => {
  const { vault, loc } = await setup(t)
  assert.equal(await baseline(vault, 'Note.md'), null)
  assert.deepEqual(await list(loc), { entries: [], warnings: [] })
  assert.deepEqual(await readdir(vault), [])
})
test('baselines retain the editor buffer per path, never changing the note', async (t) => {
  const { vault } = await setup(t)
  await writeFile(path.join(vault, 'A.md'), 'disk')
  await mark(vault, 'A.md', 'draft\r\n😀')
  await mark(vault, 'Other/A.md', 'second')
  assert.equal(await baseline(vault, 'A.md'), 'draft\r\n😀')
  await mark(vault, 'A.md', '')
  assert.equal(await baseline(vault, 'A.md'), '')
  assert.equal(await baseline(vault, 'Other/A.md'), 'second')
  assert.equal(await readFile(path.join(vault, 'A.md'), 'utf8'), 'disk')
})
test('corrupt baseline stays untouched', async (t) => {
  const { vault } = await setup(t)
  await mark(vault, 'A.md', 'draft')
  const file = snapshotFile(vault, 'A.md')
  await writeFile(file, '{}')
  await assert.rejects(mark(vault, 'A.md', 'new'), /does not match/)
  assert.equal(await readFile(file, 'utf8'), '{}')
})
test('accept creates a dated decision and links the candidate, retract keeps history', async (t) => {
  const { ledger, loc, proposal } = await setup(t)
  await ledger.save(proposal)
  await ledger.review(proposal, 'Accept', '2027-01-02')
  const {
    entries: [p, d],
    warnings,
  } = await list(loc)
  assert.deepEqual(warnings, [])
  assert.equal(p.meta.adopted_as, d.meta.id)
  assert.equal(p.meta.resolved_at, '2027-01-02')
  assert.equal(d.meta.id, 'D-2027-01-02-' + proposal.meta.id.slice(13))
  assert.equal(d.meta.decided_by, 'Writer')
  assert.equal(d.meta.status, 'active')
  assert.equal(d.body, 'Prefer verbs.\n\n### Why\n\nClarity')
  assert.equal(d.meta.register, 'r2-builder')
  await ledger.review(d, 'Retract', '2027-01-03')
  assert.equal(
    (await list(loc)).entries[1].raw,
    d.raw.replace('status: active', 'status: retired\nretired_at: 2027-01-03'),
  )
  await assert.rejects(ledger.review(proposal, 'Accept', scope.date), /changed/)
})
test('reject only resolves P, preserves user fields and prevents re-proposal', async (t) => {
  const { ledger, loc, proposal } = await setup(t)
  await ledger.save(proposal)
  const file = path.join(loc.proposals, proposal.file)
  const raw = proposal.raw.replace('status: pending', 'status: pending\nx-extra: [a, b]')
  await writeFile(file, raw)
  await assert.rejects(ledger.review(proposal, 'Accept', scope.date), /changed/)
  const {
    entries: [p],
  } = await list(loc)
  await ledger.review(p, 'Reject', scope.date)
  assert.equal(
    await readFile(file, 'utf8'),
    raw.replace('status: pending', 'status: rejected\nresolved_at: ' + scope.date),
  )
  await assert.rejects(readdir(loc.ledger), { code: 'ENOENT' })
  await assert.rejects(ledger.save(proposal), /Already recorded/)
})
test('duplicate adoption retry repairs P after a failed second write across dates', async (t) => {
  const { loc, ledger, proposal } = await setup(t)
  await ledger.save(proposal)
  const broken = new Ledger(loc, {
    ...disk,
    replace: async () => {
      throw Error('failed')
    },
  })
  await assert.rejects(broken.review(proposal, 'Accept', scope.date), /rule is active/)
  await assert.rejects(ledger.review(proposal, 'Reject', scope.date), /matching rule/)
  await ledger.review(proposal, 'Accept', '2027-01-02')
  const { entries } = await list(loc)
  assert.equal(entries.length, 2)
  assert.equal(entries[0].meta.adopted_as, entries[1].meta.id)
})
test('external absolute ledger writes valid examples and retracts in place', async (t) => {
  const { base, vault } = await setup(t)
  const loc = await locations(vault, { ...defaults, ledger: path.join(base, 'outside', 'rules') })
  const ledger = new Ledger(loc)
  const example = newEntry(scope, { before: 'A', after: 'B' })
  await ledger.save(example)
  assert.equal(await readFile(path.join(loc.ledger, 'examples', example.file), 'utf8'), example.raw)
  await ledger.review(example, 'Retract', '2027-01-02')
  assert.equal((await list(loc)).entries[0].meta.status, 'retired')
  assert.deepEqual(await readdir(vault), [])
})
test('new records use exclusive creation and stale writes fail', async (t) => {
  const { loc, ledger, proposal } = await setup(t)
  const results = await Promise.allSettled([ledger.save(proposal), ledger.save(proposal)])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const file = path.join(loc.proposals, proposal.file)
  await assert.rejects(disk.replace(file, 'old', 'bad'), /changed/)
  assert.equal(await readFile(file, 'utf8'), proposal.raw)
})
test('malformed records are isolated', async (t) => {
  const { loc, ledger, proposal } = await setup(t)
  await ledger.save(proposal, true)
  await writeFile(path.join(loc.ledger, 'D-bad.md'), '---\ninvalid')
  const { entries, warnings } = await list(loc)
  assert.equal(entries.length, 2)
  assert.match(warnings[0], /D-bad.md/)
})
test('rejects traversal, overlapping paths, linked ancestors and files', async (t) => {
  const { loc, base, vault, ledger, proposal } = await setup(t)
  for (const value of ['../other', 'x/../y', 'proposals', '.', '']) {
    await assert.rejects(locations(vault, { ...defaults, ledger: value }))
  }
  await symlink(base, path.join(vault, 'link'), 'dir')
  await assert.rejects(locations(vault, { ...defaults, ledger: 'link/rules' }), /symbolic/)
  await ledger.save(proposal)
  await symlink(path.join(loc.proposals, proposal.file), path.join(loc.proposals, 'P-link.md'))
  assert.match((await list(loc)).warnings[0], /symbolic/)
})
test('explicit config uses vault, ledger precedence, author, proposals and aliases', async (t) => {
  const { base, vault } = await setup(t)
  const data = {
    vault,
    ledger: 'rules',
    ledgerDir: 'fallback',
    proposals: 'queue',
    author: 'Editor',
    mediumAliases: { blog: ['Journal'] },
  }
  const config = path.join(base, 'bragi.config.json')
  await writeFile(config, JSON.stringify(data))
  const loc = await locations(vault, { ...defaults, ledger: config })
  assert.equal(loc.ledger, path.join(vault, 'rules'))
  assert.equal(loc.proposals, path.join(vault, 'queue'))
  assert.equal(loc.author, 'Editor')
  assert.equal(loc.aliases.get('journal'), 'blog')
  await writeFile(
    config,
    JSON.stringify({ ...data, mediumAliases: { blog: ['Journal'], other: ['journal'] } }),
  )
  await assert.rejects(locations(vault, { ...defaults, ledger: config }), /ambiguous/)
})
test('stale review guard stops creation', async (t) => {
  const { ledger, proposal, vault } = await setup(t)
  await assert.rejects(
    ledger.save(proposal, true, () => {
      throw Error('stale')
    }),
    /stale/,
  )
  assert.deepEqual(await readdir(vault), [])
})

test('vault under a linked parent supports snapshots, config and ledger changes but rejects links below it', async (t) => {
  const { base, proposal } = await setup(t)
  const parent = path.join(base, 'mounted')
  await symlink(base, parent, 'dir')
  const vault = path.join(parent, 'vault')
  await writeFile(path.join(vault, 'bragi.config.json'), JSON.stringify({ vault, ledgerDir: 'rules' }))
  const loc = await locations(vault, { ...defaults, ledger: 'bragi.config.json' })
  await mark(vault, 'A.md', 'old')
  await mark(vault, 'A.md', 'new')
  assert.equal(await baseline(vault, 'A.md'), 'new')
  const ledger = new Ledger(loc)
  await ledger.save(proposal, true)
  const { entries } = await list(loc)
  assert.equal(entries[1].meta.status, 'active')
  await ledger.review(entries[1], 'Retract', scope.date)
  assert.equal((await list(loc)).entries[1].meta.status, 'retired')
  await symlink(base, path.join(vault, 'link'), 'dir')
  await assert.rejects(locations(vault, { ...defaults, ledger: 'link/rules' }), /symbolic/)
  await symlink(base, path.join(loc.ledger, 'examples'), 'dir')
  await assert.rejects(list(loc), /symbolic/)
  await assert.rejects(locations(vault, { ...defaults, ledger: path.join(parent, 'external') }), /symbolic/)
})
