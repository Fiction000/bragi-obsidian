import test from 'node:test'
import assert from 'node:assert/strict'
import * as records from '../src/records.ts'
const file = 'P-2027-01-01-plain.md'
const raw = `---
id: P-2027-01-01-plain
proposed_by: Writer
proposed_at: 2027-01-01
status: "pending"  # leave this
scope: medium
medium: Journal
register: [r2-builder, r5-essay]
kind: phrasing
source: Edit
custom:
  status: pending
  punctuation: 'x: y'
tags: [writing]
---

Use a verb.
status: pending
`.replaceAll('\n', '\r\n')
test('preserves unknown YAML, quotes, comments, body and CRLF on rejection', () => {
  const item = records.readRecord(raw, file)
  assert.equal(item.raw, raw)
  assert.deepEqual(item.meta.register, ['r2-builder', 'r5-essay'])
  assert.equal(item.meta.medium, 'Journal')
  assert.equal(
    records.resolveText(item, 'rejected', '2027-01-02'),
    raw.replace('"pending"  # leave this', '"rejected"  # leave this\r\nresolved_at: 2027-01-02'),
  )
})
import { REGISTERS } from '../src/core/register.ts'
import { parseExample } from '../src/core/examples.ts'
import { parseDecision } from '../src/core/ledger.ts'
import { parseProposal } from '../src/core/proposals.ts'
import { filterEntries } from '../src/sidebar.ts'
const scope = { author: 'Writer', medium: 'Journal', date: '2027-01-01', register: 'r2-builder', why: '理由' }
for (const register of [...REGISTERS, undefined, null, '', [], ['r6-official', 'r1-reflection']]) {
  test('proposal and decision round-trip register ' + JSON.stringify(register), () => {
    const p = records.newEntry({ ...scope, register }, 'Shorter sentences.')
    assert.deepEqual(parseProposal(p.raw, p.file).meta.register, register)
    const d = records.decisionFor(p, 'Writer', scope.date)
    assert.deepEqual(parseDecision(d.raw, d.file).meta.register, register)
  })
}
test('strict register and identity checks', () => {
  assert.throws(() => records.newEntry({ ...scope, register: 'r2' }, 'Shorten.'))
  assert.throws(() => records.readRecord(raw, 'P-2027-01-01-other.md'))
  assert.throws(() => records.readRecord(raw.replace('scope: medium', 'scope: global'), file))
  assert.throws(() =>
    records.readRecord(
      raw.replace('kind: phrasing', 'kind: phrasing\r\nlayer: audience\r\nevidence_status: observed'),
      file,
    ),
  )
})
test('golden example fences preserve headings, blank lines, indentation and backticks', () => {
  const edit = { before: '　例\n\n```\n### After\n```', after: '例\n`````' }
  const e = records.newEntry(scope, edit)
  const parsed = parseExample(e.raw, e.file)
  assert.equal(parsed.before, edit.before)
  assert.equal(parsed.after, edit.after)
  assert.equal(parsed.why, '理由')
  assert.match(e.raw, /``````/)
})
test('insertions and deletions are valid, empty and identical pairs are not', () => {
  for (const [before, after] of [
    ['', 'new'],
    ['cut', ''],
  ])
    assert.equal(records.newEntry(scope, { before, after }).after, after)
  for (const [before, after] of [
    ['', ''],
    ['x', 'x '],
  ])
    assert.throws(() => records.newEntry(scope, { before, after }))
})
test('register filter includes unrestricted records and respects arrays and medium aliases', () => {
  const a = records.readRecord(raw, file)
  const b = records.newEntry({ ...scope, register: null }, 'Rule')
  const c = records.newEntry({ ...scope, medium: 'Other' }, 'Other')
  const filters = { medium: 'blog', register: 'r5-essay', status: 'pending' }
  const aliases = new Map([['journal', 'blog']])
  assert.deepEqual(filterEntries([a, b, c], filters, aliases), [a, b])
  for (const register of ['*', 'r6-official'])
    assert.deepEqual(filterEntries([a, b, c], { ...filters, register }, aliases), [b])
  assert.deepEqual(filterEntries([a, b, c], { ...filters, status: 'active' }, aliases), [])
})
test('identities normalize whitespace and register order but retain scope', () => {
  const key = (register, input) => records.identity(records.newEntry({ ...scope, register }, input))
  const ids = REGISTERS.slice(0, 2)
  for (const input of ['Rule', { before: 'A', after: 'B' }]) {
    assert.equal(key(ids, input), key([...ids].reverse(), input))
    assert.notEqual(key(ids, input), key(ids[0], input))
  }
})

import { mkdtemp, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { defaults, locations } from '../src/paths.ts'
import { Ledger, list } from '../src/storage.ts'

const example = records.newEntry(scope, { before: 'Before', after: 'After' })
const withProperties = example.raw
  .replace(
    'status: active',
    'cssclasses: [sample]\ncustom_prop:\n  status: active\n  label: "a: b"\nstatus: active # keep',
  )
  .replaceAll('\n', '\r\n')

test('golden example reads unknown top-level properties without weakening known fields', () => {
  const item = records.readRecord(withProperties, example.file)
  assert.deepEqual(item.unknown, ['cssclasses', 'custom_prop'])
  assert.deepEqual(item.meta, example.meta)
  assert.equal(item.raw, withProperties)
  assert.throws(() => records.readRecord(withProperties.replace('r2-builder', 'bad-register'), example.file))
  assert.throws(() =>
    records.readRecord(
      raw.replace('kind: phrasing', 'kind: phrasing\ncheck: { type: none, extra: 1 }'),
      file,
    ),
  )
})

test('golden example stays listed and retires without rewriting Obsidian properties or CRLF', async (t) => {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'bragi-example-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const loc = await locations(base, defaults)
  const ledger = new Ledger(loc)
  await ledger.save(example)
  const target = path.join(loc.ledger, 'examples', example.file)
  await writeFile(target, withProperties)
  const { entries, warnings } = await list(loc)
  assert.equal(entries.length, 1)
  assert.match(warnings[0], /additional properties/)
  await ledger.review(entries[0], 'Retract', '2027-01-02')
  const expected = withProperties.replace(
    'status: active # keep',
    'status: retired # keep\r\nretired_at: 2027-01-02',
  )
  assert.equal(await readFile(target, 'utf8'), expected)
  assert.equal((await list(loc)).entries[0].meta.status, 'retired')
})
