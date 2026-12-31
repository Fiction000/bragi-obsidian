import test from 'node:test'
import assert from 'node:assert/strict'

test('schema initialization and parsing never probe dynamic code generation', async () => {
  const original = globalThis.Function
  let attempts = 0
  function block() {
    attempts++
    throw new Error('Blocked by CSP')
  }
  globalThis.Function = new Proxy(original, { construct: block, apply: block })
  try {
    const { newEntry } = await import('../src/records.ts')
    newEntry(
      { author: 'Writer', medium: 'Journal', date: '2027-01-01', why: '', register: undefined },
      'Prefer verbs.',
    )
    assert.equal(attempts, 0)
  } finally {
    globalThis.Function = original
  }
})
