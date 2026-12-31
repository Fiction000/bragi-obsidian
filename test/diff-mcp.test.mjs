import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse } from 'smol-toml'
import { hunks, suggestion } from '../src/diff.ts'
import { clients, snippet } from '../src/paths.ts'
test('Japanese, emoji, English and multiline edits keep independent hunk coordinates', () => {
  assert.deepEqual(hunks('共通\r\n旧文。\r\n😀\r\nNext\r\nold', '共通\n新文。\nNext\nnew\nend'), [
    { oldLine: 2, newLine: 2, before: '旧文。\n😀', after: '新文。' },
    { oldLine: 5, newLine: 4, before: 'old', after: 'new\nend' },
  ])
})
test('equivalent line endings, insertion and deletion', () => {
  assert.deepEqual(hunks('A\r\nB', 'A\nB'), [])
  assert.deepEqual(hunks('', 'A'), [{ oldLine: 1, newLine: 1, before: '', after: 'A' }])
  assert.deepEqual(hunks('A', ''), [{ oldLine: 1, newLine: 1, before: 'A', after: '' }])
})
test('preserve indents, repeated context and blank lines', () => {
  assert.equal(hunks('a\na\na', 'a\n　a\na')[0].after, '　a')
  assert.equal(hunks('a\n\nb', 'a\n\nx\n\ny\nb')[0].after, 'x\n\ny')
})
test('only a short single replacement gets a draft rule', () => {
  assert.match(suggestion({ before: 'test', after: 'try' }), /try/)
  for (const before of ['', '> quote', 'line\nline', '```'])
    assert.equal(suggestion({ before, after: 'new' }), '')
})
test('MCP settings offer all five clients', () => {
  assert.deepEqual([...clients].sort(), ['Antigravity', 'Claude Code', 'Claude Desktop', 'Codex', 'Cursor'])
})
for (const client of clients)
  test(client + ' parseable MCP configuration for quoted and Windows paths', () => {
    const loc = {
      ledger: 'C:\\Writing folder\\台帳',
      proposals: '/path/to/"queue"',
      config: '/path/to/bragi.config.json',
    }
    const result = snippet(client, loc)
    const server = client === 'Codex' ? parse(result).mcp_servers.bragi : JSON.parse(result).mcpServers.bragi
    assert.equal([server.command, ...server.args].join(' '), 'npx --yes --package=bragi-cms bragi-mcp')
    assert.deepEqual(
      { ...server.env },
      { BRAGI_LEDGER: loc.ledger, BRAGI_PROPOSALS: loc.proposals, BRAGI_CONFIG: loc.config },
    )
  })
test('property and code edits stay visible without triggering suggestions', () => {
  for (const wrapper of [
    (s) => '---\ntitle: ' + s + '\n---\nText',
    (s) => '~~~\n' + s + '\n~~~',
    (s) => '```ts\n' + s + '\n```',
  ]) {
    const [change] = hunks(wrapper('old'), wrapper('new'))
    assert.match(change.after, /new/)
    assert.equal(suggestion(change), '')
  }
})
test('a newly inserted blank line is distinct from absent text', () => {
  const [change] = hunks('a\nb', 'a\n\nb')
  assert.notEqual(change.before, change.after)
})
