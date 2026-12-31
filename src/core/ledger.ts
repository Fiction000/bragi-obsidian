// Adapted from Bragi core c8c9f45 (MIT). See LICENSE.
import path from 'node:path'
import { parse, stringify } from 'yaml'
import { z } from './zod.ts'
import { registerField } from './register.ts'

export const SCOPES = ['draft', 'medium', 'global'] as const
export const KINDS = ['fact', 'phrasing', 'structure', 'fact-policy', 'tag-policy'] as const
export const LAYERS = ['voice', 'style', 'audience'] as const
export type Layer = (typeof LAYERS)[number]
export const AUDIENCE_EVIDENCE_STATUSES = ['observed', 'inferred'] as const
export type AudienceEvidenceStatus = (typeof AUDIENCE_EVIDENCE_STATUSES)[number]
export const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD')
export const ID = /^D-\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]{0,80}$/

const NON_OBSERVED_AUDIENCE_SOURCES = new Set([
  'unknown',
  'none',
  'n/a',
  'na',
  'null',
  'undefined',
  'inferred',
  'inference',
  'hypothesis',
  'guess',
  'assumption',
  'speculation',
  'self',
  'edit',
  'edits',
  'review',
  'distill',
  'draft',
  '推測',
  '仮説',
  '想定',
  '未観測',
  '不明',
  'なし',
  '直し',
  '推敲',
])
const EDIT_OR_REVIEW_PAIR_IDS = /^[ER]\d+(?:\s*,\s*[ER]\d+)*$/i
const DRAFT_EDIT_ANCHOR = /^drafts\/.*#[ER]\d+/i

/** Deterministic layer resolution: explicit `layer` wins; legacy entries without `layer` map phrasing -> voice, others -> style. */
export function resolveDecisionLayer(meta: { layer?: Layer | null; kind: (typeof KINDS)[number] }): Layer {
  if (meta.layer && (LAYERS as readonly string[]).includes(meta.layer)) return meta.layer
  return meta.kind === 'phrasing' ? 'voice' : 'style'
}

/**
 * Guard: an `observed` audience rule must cite a concrete external reader-observation source,
 * never a placeholder, guess/inference label, bare edit/review pair ID (E00/R00), or draft-diff anchor.
 */
export function isValidObservedAudienceSource(source: string | null | undefined): boolean {
  if (typeof source !== 'string') return false
  const trimmed = source.normalize('NFKC').trim()
  if (trimmed.length < 2) return false
  if (NON_OBSERVED_AUDIENCE_SOURCES.has(trimmed.toLowerCase())) return false
  if (EDIT_OR_REVIEW_PAIR_IDS.test(trimmed)) return false
  if (DRAFT_EDIT_ANCHOR.test(trimmed)) return false
  return true
}

/** Guard: `observed` audience status requires both a valid observation source and a YYYY-MM-DD observation date. */
export function isValidObservedAudienceEvidence(
  source: string | null | undefined,
  date: string | null | undefined,
): boolean {
  return (
    isValidObservedAudienceSource(source) && typeof date === 'string' && DATE.safeParse(date.trim()).success
  )
}

/** Defense-in-depth epistemic status: never treats an audience entry as `observed` without valid source + date. */
export function effectiveAudienceStatus(meta: {
  evidence_status?: AudienceEvidenceStatus | null
  evidence_source?: string | null
  evidence_date?: string | null
}): AudienceEvidenceStatus {
  if (
    meta.evidence_status === 'observed' &&
    isValidObservedAudienceEvidence(meta.evidence_source, meta.evidence_date)
  ) {
    return 'observed'
  }
  return 'inferred'
}

export const checkSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }).strict(),
  z.object({ type: z.literal('regex'), pattern: z.string().min(1), message: z.string().optional() }).strict(),
])

export const decisionMetaSchema = z
  .object({
    id: z.string().regex(ID, 'id is D-YYYY-MM-DD-<slug>'),
    scope: z.enum(SCOPES),
    register: registerField,
    medium: z.string().min(1).nullable().default(null),
    draft: z.string().min(1).nullable().default(null),
    kind: z.enum(KINDS),
    layer: z.enum(LAYERS).optional(),
    evidence_status: z.enum(AUDIENCE_EVIDENCE_STATUSES).optional(),
    evidence_source: z.string().min(1).optional(),
    evidence_date: DATE.optional(),
    status: z.enum(['active', 'retired']),
    decided_by: z.string().min(1),
    decided_at: DATE,
    source: z.string().min(1),
    check: checkSchema.default({ type: 'none' }),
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
      ctx.addIssue({ code: 'custom', path: ['retired_at'], message: 'a retired decision needs retired_at' })
    if (d.layer === 'audience') {
      if (!d.evidence_status) {
        ctx.addIssue({
          code: 'custom',
          path: ['evidence_status'],
          message: 'layer=audience needs evidence_status (observed or inferred)',
        })
      } else if (d.evidence_status === 'observed') {
        if (!d.evidence_source || !isValidObservedAudienceSource(d.evidence_source)) {
          ctx.addIssue({
            code: 'custom',
            path: ['evidence_source'],
            message:
              'observed audience decision needs a concrete observation evidence_source (cannot promote inferred or draft-edit-only evidence)',
          })
        }
        if (!d.evidence_date) {
          ctx.addIssue({
            code: 'custom',
            path: ['evidence_date'],
            message: 'observed audience decision needs evidence_date (YYYY-MM-DD)',
          })
        }
      }
    } else {
      if (d.evidence_status !== undefined)
        ctx.addIssue({
          code: 'custom',
          path: ['evidence_status'],
          message: 'evidence_status only goes with layer=audience',
        })
      if (d.evidence_source !== undefined)
        ctx.addIssue({
          code: 'custom',
          path: ['evidence_source'],
          message: 'evidence_source only goes with layer=audience',
        })
      if (d.evidence_date !== undefined)
        ctx.addIssue({
          code: 'custom',
          path: ['evidence_date'],
          message: 'evidence_date only goes with layer=audience',
        })
    }
  })

/**
 * A note-taking vault may put its own metadata on every note and refuse to let it be removed, so a ledger file carries it too.
 * These keys are accepted and ignored (never written back, never part of a decision). The decision's own keys stay strict:
 * any other unknown key is still an error.
 */
export const VAULT_KEYS = [
  'tags',
  'created',
  'updated',
  'agent_generated',
  'aliases',
  'owner',
  'sources',
  'project',
] as const
const STRINGS = z.union([z.string(), z.array(z.string())])
export const vaultMetaSchema = z.object({
  tags: STRINGS.nullable().optional(),
  created: z.union([z.string(), z.date()]).optional(),
  updated: z.union([z.string(), z.date()]).optional(),
  agent_generated: z.boolean().optional(),
  aliases: STRINGS.nullable().optional(),
  owner: z.string().optional(),
  sources: STRINGS.nullable().optional(),
  project: z.string().optional(),
})

export const decisionSchema = z.object({
  meta: decisionMetaSchema,
  body: z.string().min(1, 'the decision text is empty'),
})
export type Decision = z.output<typeof decisionSchema> & { file: string }
export type DecisionInput = z.input<typeof decisionMetaSchema> & { body: string }

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/

export function parseDecision(text: string, file: string): Decision {
  const m = FRONTMATTER.exec(text)
  if (!m) throw new Error('frontmatter (--- ... ---) not found')
  const raw: unknown = parse(m[1])
  let meta = raw
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const vault: Record<string, unknown> = {}
    const rest: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(raw))
      ((VAULT_KEYS as readonly string[]).includes(k) ? vault : rest)[k] = v
    vaultMetaSchema.parse(vault)
    meta = rest
  }
  const parsed = decisionSchema.parse({ meta, body: m[2].trim() })
  if (path.basename(file) !== `${parsed.meta.id}.md`)
    throw new Error(`file name must be ${parsed.meta.id}.md`)
  return { ...parsed, file }
}

/** Field order is fixed so a new file reads the same as the ones in the design note. */
export function serializeDecision(input: DecisionInput): string {
  const { body: _body, ...fields } = input
  const meta = decisionMetaSchema.parse(fields)
  const ordered = {
    id: meta.id,
    scope: meta.scope,
    medium: meta.medium,
    draft: meta.draft,
    kind: meta.kind,
    register: meta.register,
    ...(meta.layer ? { layer: meta.layer } : {}),
    ...(meta.evidence_status ? { evidence_status: meta.evidence_status } : {}),
    ...(meta.evidence_source ? { evidence_source: meta.evidence_source } : {}),
    ...(meta.evidence_date ? { evidence_date: meta.evidence_date } : {}),
    status: meta.status,
    decided_by: meta.decided_by,
    decided_at: meta.decided_at,
    source: meta.source,
    check: meta.check,
    ...(meta.retired_at ? { retired_at: meta.retired_at } : {}),
  }
  const body = z.string().trim().min(1, 'the decision text is empty').parse(input.body)
  return `---\n${stringify(ordered, { lineWidth: 0 }).trimEnd()}\n---\n\n${body}\n`
}

/** One line that says why a file was refused: for a zod error, `key: reason` per issue (unknown keys are named). */
export function summarizeError(e: unknown): string {
  const issues = (e as { issues?: { path: PropertyKey[]; message: string; code: string; keys?: string[] }[] })
    .issues
  const text =
    Array.isArray(issues) && issues.length > 0
      ? [...issues]
          .sort((a, b) => Number(b.code === 'unrecognized_keys') - Number(a.code === 'unrecognized_keys'))
          .map((i) => {
            const where = i.path
              .filter((k) => k !== 'meta')
              .map(String)
              .join('.')
            let what = i.message
            if (i.code === 'unrecognized_keys' && i.keys) what = `unknown key ${i.keys.join(', ')}`
            else if (i.code === 'invalid_value') what = 'invalid value'
            else if (/received undefined/.test(what)) what = 'required'
            return where ? `${where}: ${what}` : what
          })
          .join('; ')
      : String((e as Error).message)
  return text.split('\n')[0].slice(0, 200)
}
