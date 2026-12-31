// Adapted from Bragi core c8c9f45 (MIT). See LICENSE.
import path from 'node:path'
import { parse, stringify } from 'yaml'
import { z } from './zod.ts'
import {
  AUDIENCE_EVIDENCE_STATUSES,
  DATE,
  KINDS,
  LAYERS,
  SCOPES,
  VAULT_KEYS,
  checkSchema,
  decisionMetaSchema,
  vaultMetaSchema,
  type AudienceEvidenceStatus,
  type Layer,
} from './ledger.ts'
import { registerField, registerKey, type RegisterField } from './register.ts'
export const PROPOSAL_STATUSES = ['pending', 'adopted', 'rejected'] as const
export const PROPOSAL_ID = /^P-\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]{0,80}$/
const PREFIX = /^P-\d{4}-\d{2}-\d{2}-/
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/

const common = {
  scope: z.enum(SCOPES),
  register: registerField,
  medium: z.string().min(1).nullable().default(null),
  draft: z.string().min(1).nullable().default(null),
  kind: z.enum(KINDS),
  layer: z.enum(LAYERS).optional(),
  evidence_status: z.enum(AUDIENCE_EVIDENCE_STATUSES).optional(),
  evidence_source: z.string().min(1).optional(),
  evidence_date: DATE.optional(),
  source: z.string().min(1),
  check: checkSchema.default({ type: 'none' }),
}

export const proposalMetaSchema = z
  .object({
    id: z.string().regex(PROPOSAL_ID, 'id is P-YYYY-MM-DD-<slug>'),
    proposed_by: z.string().min(1),
    proposed_at: DATE,
    status: z.enum(PROPOSAL_STATUSES),
    ...common,
    resolved_at: DATE.optional(),
    adopted_as: z.string().optional(),
  })
  .strict()
  .superRefine((p, ctx) => {
    if (p.status !== 'pending' && !p.resolved_at)
      ctx.addIssue({
        code: 'custom',
        path: ['resolved_at'],
        message: 'an adopted or rejected proposal needs resolved_at',
      })
    if (p.status === 'adopted' && !p.adopted_as)
      ctx.addIssue({
        code: 'custom',
        path: ['adopted_as'],
        message: 'an adopted proposal needs adopted_as (the decision id)',
      })
    if (p.status !== 'adopted' && p.adopted_as)
      ctx.addIssue({
        code: 'custom',
        path: ['adopted_as'],
        message: 'adopted_as only goes with status=adopted',
      })
    // The ledger's own rules (scope vs medium/draft, id shape) decide whether this could become a decision.
    const r = decisionMetaSchema.safeParse(toDecisionMeta(p, p.proposed_by, p.proposed_at))
    if (!r.success)
      for (const i of r.error.issues)
        if (i.path[0] !== 'id') ctx.addIssue({ code: 'custom', path: i.path, message: i.message })
  })

export type ProposalMeta = z.output<typeof proposalMetaSchema>
export type Proposal = { meta: ProposalMeta; body: string; file: string }
export type ProposalInput = {
  /** Lower-case words and hyphens: the file is P-<date>-<slug>.md and the decision D-<decided date>-<slug>. */
  slug: string
  proposed_by: string
  scope?: (typeof SCOPES)[number]
  register?: z.input<typeof registerField>
  medium?: string | null
  draft?: string | null
  kind: (typeof KINDS)[number]
  layer?: Layer
  evidence_status?: AudienceEvidenceStatus
  evidence_source?: string
  evidence_date?: string
  source: string
  check?: z.input<typeof checkSchema>
  body: string
}

const decisionSlug = (id: string) => id.replace(PREFIX, '')

/** The decision this proposal would become, as the ledger's schema sees it. */
export function toDecisionMeta(
  p: Pick<
    ProposalMeta,
    | 'id'
    | 'scope'
    | 'medium'
    | 'draft'
    | 'register'
    | 'kind'
    | 'layer'
    | 'evidence_status'
    | 'evidence_source'
    | 'evidence_date'
    | 'source'
    | 'check'
  >,
  decidedBy: string,
  at: string,
) {
  return {
    id: `D-${at}-${decisionSlug(p.id)}`,
    scope: p.scope,
    medium: p.medium,
    register: p.register,
    draft: p.draft,
    kind: p.kind,
    ...(p.layer !== undefined ? { layer: p.layer } : {}),
    ...(p.evidence_status !== undefined ? { evidence_status: p.evidence_status } : {}),
    ...(p.evidence_source !== undefined ? { evidence_source: p.evidence_source } : {}),
    ...(p.evidence_date !== undefined ? { evidence_date: p.evidence_date } : {}),
    status: 'active' as const,
    decided_by: decidedBy,
    decided_at: at,
    source: p.source,
    check: p.check,
  }
}

const bodySchema = z.string().trim().min(1, 'the decision text is empty')

export function serializeProposal(meta: ProposalMeta, body: string): string {
  const m = proposalMetaSchema.parse(meta)
  const ordered = {
    id: m.id,
    proposed_by: m.proposed_by,
    proposed_at: m.proposed_at,
    status: m.status,
    scope: m.scope,
    medium: m.medium,
    register: m.register,
    draft: m.draft,
    kind: m.kind,
    ...(m.layer ? { layer: m.layer } : {}),
    ...(m.evidence_status ? { evidence_status: m.evidence_status } : {}),
    ...(m.evidence_source ? { evidence_source: m.evidence_source } : {}),
    ...(m.evidence_date ? { evidence_date: m.evidence_date } : {}),
    source: m.source,
    check: m.check,
    ...(m.resolved_at ? { resolved_at: m.resolved_at } : {}),
    ...(m.adopted_as ? { adopted_as: m.adopted_as } : {}),
  }
  return `---\n${stringify(ordered, { lineWidth: 0 }).trimEnd()}\n---\n\n${bodySchema.parse(body)}\n`
}

export function parseProposal(text: string, file: string): Proposal {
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
  const parsed = z.object({ meta: proposalMetaSchema, body: bodySchema }).parse({ meta, body: m[2].trim() })
  if (path.basename(file) !== `${parsed.meta.id}.md`)
    throw new Error(`file name must be ${parsed.meta.id}.md`)
  return { ...parsed, file }
}

/** Two proposals are the same when scope, target, kind and the wording (width, case-folded spaces ignored) agree. */
export function dedupeKey(p: {
  scope: string
  register?: RegisterField
  medium: string | null
  draft: string | null
  kind: string
  body: string
}): string {
  return JSON.stringify([
    p.scope,
    p.medium,
    p.draft,
    registerKey(p.register),
    p.kind,
    p.body.normalize('NFKC').replace(/\s+/g, ' ').trim(),
  ])
}
