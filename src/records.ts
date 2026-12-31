import { parseDocument, isScalar, stringify } from 'yaml'
import { ZodError } from './core/zod.ts'
import { createHash } from 'node:crypto'
import { parseDecision, serializeDecision, type Decision } from './core/ledger.ts'
import {
  parseProposal,
  serializeProposal,
  toDecisionMeta,
  dedupeKey,
  type Proposal,
} from './core/proposals.ts'
import { parseExample, serializeExample, exampleKey, type Example } from './core/examples.ts'
import { registerField, type RegisterField } from './core/register.ts'

export type Entry = (Proposal | Decision | Example) & { raw: string; unknown: string[] }
export type Action = 'Accept' | 'Reject' | 'Retract'
export type Edit = { before: string; after: string }
export type Scope = { medium: string; register: RegisterField; author: string; date: string; why: string }

function header(raw: string) {
  const match = /^---(\r?\n)([\s\S]*?)(\r?\n)---(?:\r?\n|$)/.exec(raw)
  if (!match) throw Error('Missing Markdown properties.')
  const doc = parseDocument(match[2])
  if (doc.errors.length) throw Error('Invalid YAML.')
  return { doc, start: 3 + match[1].length, eol: match[1], body: raw.slice(match[0].length) }
}

export function readRecord(raw: string, file: string): Entry {
  const parse = file.startsWith('P-') ? parseProposal : file.startsWith('E-') ? parseExample : parseDecision
  try {
    return { ...parse(raw, file), raw, unknown: [] }
  } catch (error) {
    // Validate the known fields separately, without ever rewriting the original document.
    if (!(error instanceof ZodError)) throw error
    // Examples validate the properties directly. Rules and proposals wrap them in meta.
    const unknown = error.issues.flatMap((issue) => {
      const topLevel =
        parse === parseExample ? issue.path.length === 0 : issue.path.length === 1 && issue.path[0] === 'meta'
      return issue.code === 'unrecognized_keys' && topLevel ? issue.keys : []
    })
    if (!unknown.length) throw error
    const { doc, body } = header(raw)
    const values = doc.toJS()
    for (const key of unknown) delete values[key]
    const known = '---\n' + stringify(values) + '---\n' + body
    return { ...parse(known, file), raw, unknown }
  }
}

export function resolveText(
  entry: Entry,
  status: 'rejected' | 'adopted' | 'retired',
  date: string,
  decision?: string,
) {
  const { raw, meta, file } = entry
  const { doc, start, eol } = header(raw)
  const node = doc.get('status', true)
  if (
    meta.status !== (status === 'retired' ? 'active' : 'pending') ||
    !isScalar(node) ||
    !node.range ||
    node.value !== meta.status
  )
    throw Error('This record has already changed. Refresh the ledger.')
  if (doc.has('resolved_at') || doc.has('retired_at') || doc.has('adopted_as'))
    throw Error('This record already has a resolution. Check its properties.')
  const from = start + node.range[0],
    to = start + node.range[1]
  const lineEnd = raw.indexOf('\n', to)
  const value = raw.slice(from, to)
  if (!/^(["']?)(active|pending)\1$/.test(value) || lineEnd < 0)
    throw Error('Use a plain status value before reviewing this record.')
  const extra =
    status === 'retired'
      ? 'retired_at: ' + date
      : 'resolved_at: ' + date + (decision ? eol + 'adopted_as: ' + decision : '')
  const next =
    raw.slice(0, from) +
    value.replace(meta.status, status) +
    raw.slice(to, lineEnd + 1) +
    extra +
    eol +
    raw.slice(lineEnd + 1)
  const result = readRecord(next, file)
  if (result.meta.status !== status) throw Error('Could not update the status.')
  return next
}

export function decisionFor(item: Entry, author: string, date: string) {
  if (!('proposed_at' in item.meta) || !('body' in item) || item.meta.status !== 'pending')
    throw Error('Select a pending candidate.')
  const meta = toDecisionMeta(item.meta, author, date)
  return readRecord(serializeDecision({ ...meta, body: item.body }), meta.id + '.md')
}

export function identity(item: Entry) {
  return 'before' in item
    ? exampleKey({ ...item.meta, before: item.before, after: item.after })
    : dedupeKey({ ...item.meta, body: item.body })
}
export function newEntry(scope: Scope, input: string | Edit) {
  const medium = scope.medium.trim(),
    author = scope.author.trim(),
    date = scope.date
  if (!medium || !author) throw Error('Enter a medium and an author.')
  const register = registerField.parse(scope.register)
  const common = { scope: 'medium' as const, medium, draft: null, register, source: 'Obsidian edit' }
  const why = scope.why.trim()
  const body = typeof input === 'string' ? input.trim() : ''
  const slug = createHash('sha256')
    .update(JSON.stringify([medium, register, input, why]))
    .digest('hex')
    .slice(0, 16)
  if (typeof input === 'string') {
    if (!body) throw Error('Enter a rule to save.')
    const id = 'P-' + date + '-' + slug
    const raw = serializeProposal(
      {
        ...common,
        id,
        status: 'pending',
        kind: 'phrasing',
        layer: 'voice',
        proposed_at: date,
        proposed_by: author,
        check: { type: 'none' },
      },
      body + (why ? '\n\n### Why\n\n' + why : ''),
    )
    return readRecord(raw, id + '.md')
  }
  const id = 'E-' + date + '-' + slug
  const raw = serializeExample({
    ...common,
    id,
    status: 'active',
    decided_at: date,
    decided_by: author,
    ...input,
    why,
  })
  return readRecord(raw, id + '.md')
}
