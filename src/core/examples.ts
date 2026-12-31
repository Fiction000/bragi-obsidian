// Adapted from Bragi core c8c9f45 (MIT). See LICENSE.
import path from 'node:path'
import { parse, stringify } from 'yaml'
import { z } from './zod.ts'
import { DATE, ID as DECISION_ID, SCOPES, VAULT_KEYS, vaultMetaSchema } from './ledger.ts'
import { registerField, registerKey, type RegisterField } from './register.ts'
export const EXAMPLE_ID = /^E-\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]{0,80}$/
export const exampleMetaSchema = z
  .object({
    id: z.string().regex(EXAMPLE_ID, 'id is E-YYYY-MM-DD-<slug>'),
    scope: z.enum(SCOPES),
    register: registerField,
    medium: z.string().min(1).nullable().default(null),
    draft: z.string().min(1).nullable().default(null),
    status: z.enum(['active', 'retired']),
    decided_by: z.string().min(1),
    decided_at: DATE,
    source: z.string().min(1),
    source_title: z.string().min(1).nullable().default(null),
    linked_decision: z
      .string()
      .regex(DECISION_ID, 'linked_decision is a D-YYYY-MM-DD-<slug> id')
      .nullable()
      .default(null),
    retired_at: DATE.optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (d.scope === 'medium' && !d.medium)
      ctx.addIssue({ code: 'custom', path: ['medium'], message: 'scope=medium needs medium' })
    if (d.scope === 'draft' && !d.draft)
      ctx.addIssue({ code: 'custom', path: ['draft'], message: 'scope=draft needs draft (the run slug)' })
    if (d.scope !== 'medium' && d.medium)
      ctx.addIssue({ code: 'custom', path: ['medium'], message: 'medium only goes with scope=medium' })
    if (d.scope !== 'draft' && d.draft)
      ctx.addIssue({ code: 'custom', path: ['draft'], message: 'draft only goes with scope=draft' })
    if (d.status === 'retired' && !d.retired_at)
      ctx.addIssue({ code: 'custom', path: ['retired_at'], message: 'a retired example needs retired_at' })
    if (d.status === 'active' && d.retired_at)
      ctx.addIssue({ code: 'custom', path: ['retired_at'], message: 'an active example has no retired_at' })
  })

export type ExampleMeta = z.output<typeof exampleMetaSchema>
/** before "" is a passage the writer added; after "" is one they cut. */
export type Example = { meta: ExampleMeta; before: string; after: string; why: string | null; file: string }
export type ExampleInput = z.input<typeof exampleMetaSchema> & {
  before: string
  after: string
  why?: string | null
}

/** Line endings unified, blank lines around the text dropped. A leading full-width space (a paragraph indent) stays. */
const text = (s: string) =>
  s
    .replace(/\r\n?/g, '\n')
    .replace(/^(?:[ \t]*\n)+/, '')
    .replace(/\s+$/, '')

const pairSchema = z
  .object({
    before: z.string().transform(text),
    after: z.string().transform(text),
    why: z
      .string()
      .nullable()
      .optional()
      .transform((w) => (w ? text(w) || null : null)),
  })
  .refine((p) => p.before !== '' || p.after !== '', { message: 'before and after are both empty' })
  .refine((p) => p.before !== p.after, { message: 'before and after are the same' })

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/

/** A fence longer than any run of backticks in the text, so no line of the text can close it (and Obsidian renders it the same). */
function fenced(body: string): string {
  const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((r) => r.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return body ? `${fence}\n${body}\n${fence}` : `${fence}\n${fence}`
}

/** Before and After are fenced so headings, blank lines and code in them read back exactly; Why is last, so it needs no fence. */
function serializeBody(p: { before: string; after: string; why: string | null }): string {
  return `### Before\n\n${fenced(p.before)}\n\n### After\n\n${fenced(p.after)}\n${p.why ? `\n### Why\n\n${p.why}\n` : ''}`
}

function parseBody(body: string): { before: string; after: string; why: string | null } {
  const lines = body.replace(/\r\n?/g, '\n').split('\n')
  let i = 0
  const skipBlank = () => {
    while (i < lines.length && lines[i].trim() === '') i++
  }
  const section = (name: string) => {
    skipBlank()
    if (lines[i]?.trim() !== `### ${name}`) throw new Error(`"### ${name}" not found`)
    i++
    skipBlank()
    const fence = lines[i]
    if (!fence || !/^`{3,}$/.test(fence)) throw new Error(`the ${name} text is not in a \`\`\` block`)
    const end = lines.indexOf(fence, i + 1)
    if (end < 0) throw new Error(`the ${name} block is not closed`)
    const content = lines.slice(i + 1, end).join('\n')
    i = end + 1
    return content
  }
  const before = section('Before')
  const after = section('After')
  skipBlank()
  let why: string | null = null
  if (i < lines.length) {
    if (lines[i].trim() !== '### Why')
      throw new Error(`unexpected text after the After block: ${lines[i].slice(0, 40)}`)
    why = text(lines.slice(i + 1).join('\n')) || null
  }
  return { before, after, why }
}

export function parseExample(raw: string, file: string): Example {
  const m = FRONTMATTER.exec(raw)
  if (!m) throw new Error('frontmatter (--- ... ---) not found')
  const yaml: unknown = parse(m[1])
  let meta = yaml
  if (yaml && typeof yaml === 'object' && !Array.isArray(yaml)) {
    const vault: Record<string, unknown> = {}
    const rest: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(yaml))
      ((VAULT_KEYS as readonly string[]).includes(k) ? vault : rest)[k] = v
    vaultMetaSchema.parse(vault)
    meta = rest
  }
  const parsedMeta = exampleMetaSchema.parse(meta)
  const pair = pairSchema.parse(parseBody(m[2]))
  if (path.basename(file) !== `${parsedMeta.id}.md`) throw new Error(`file name must be ${parsedMeta.id}.md`)
  return { meta: parsedMeta, ...pair, file }
}

/** Field order is fixed so every file reads the same. */
export function serializeExample(input: ExampleInput): string {
  const { before, after, why, ...fields } = input
  const m = exampleMetaSchema.parse(fields)
  const pair = pairSchema.parse({ before, after, why })
  const ordered = {
    id: m.id,
    scope: m.scope,
    medium: m.medium,
    draft: m.draft,
    status: m.status,
    decided_by: m.decided_by,
    decided_at: m.decided_at,
    register: m.register,
    source: m.source,
    source_title: m.source_title,
    linked_decision: m.linked_decision,
    ...(m.retired_at ? { retired_at: m.retired_at } : {}),
  }
  return `---\n${stringify(ordered, { lineWidth: 0 }).trimEnd()}\n---\n\n${serializeBody(pair)}`
}

const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim()
/** Two examples are the same when scope, target and both texts (width and spacing ignored) agree. */
export const exampleKey = (e: {
  scope: string
  register?: RegisterField
  medium?: string | null
  draft?: string | null
  before: string
  after: string
}) =>
  JSON.stringify([
    e.scope,
    e.medium ?? null,
    e.draft ?? null,
    norm(e.before),
    norm(e.after),
    ...(e.register?.length ? [registerKey(e.register)] : []),
  ])
