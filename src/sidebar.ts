import { REGISTERS, registerKey, appliesToRegister } from './core/register.ts'
import { normalizeMediumKey, type MediumAliases } from './core/medium.ts'
import type { Listing } from './storage.ts'
import type { Entry, Action } from './records.ts'

export const registerOptions = Object.fromEntries(
  REGISTERS.map((id) => [id, id.slice(0, 2).toUpperCase() + ' · ' + id[3].toUpperCase() + id.slice(4)]),
)
export type Filters = { status: string; medium: string; register: string }
const statuses = {
  pending: 'Candidate',
  active: 'Active',
  retired: 'Retracted',
  rejected: 'Rejected',
  adopted: 'Accepted',
}
export function filterEntries(entries: Entry[], filter: Filters, aliases?: MediumAliases) {
  return entries.filter(
    ({ meta }) =>
      (!filter.status || filter.status === meta.status) &&
      (!filter.medium || normalizeMediumKey(meta.medium ?? '', aliases) === filter.medium) &&
      (filter.register === '*'
        ? !registerKey(meta.register)
        : appliesToRegister(meta.register, filter.register)),
  )
}
export function button(parent: HTMLElement, text: string, run: () => void, primary = false) {
  const el = parent.createEl('button', {
    text,
    cls: primary ? 'bragi-action bragi-primary' : 'bragi-action',
    attr: { type: 'button' },
  })
  el.onclick = run
  return el
}
export function pair(parent: HTMLElement, before: string, after: string) {
  for (const [label, text] of [
    ['Before', before],
    ['After', after],
  ]) {
    const section = parent.createDiv({ cls: 'bragi-passage' })
    section.createDiv({ cls: 'bragi-label', text: label })
    section.createDiv({ cls: 'bragi-copy', text: text === '\n' ? '(Blank line)' : text || '(Empty)' })
  }
}
export function renderSidebar(
  root: HTMLElement,
  listing: Listing,
  filters: Filters,
  callbacks: {
    refresh: () => void
    review: (item: Entry, action: Action) => void
    readOnly: boolean
    aliases?: MediumAliases
  },
) {
  root.empty()
  root.addClass('bragi-ledger')
  const head = root.createDiv({ cls: 'bragi-head' })
  head.createDiv({ cls: 'bragi-title', text: 'Writing ledger' })
  button(head, 'Refresh', callbacks.refresh)
  if (callbacks.readOnly) root.createDiv({ cls: 'bragi-note', text: 'Read-only mode is on.' })
  for (const text of listing.warnings) root.createDiv({ cls: 'bragi-warning', text })
  const controls = root.createDiv({ cls: 'bragi-filters' })
  const content = root.createDiv({ cls: 'bragi-entries' })
  function dropdown(key: keyof Filters, label: string, values: Record<string, string>) {
    const select = controls.createEl('select', { cls: 'dropdown', attr: { 'aria-label': label } })
    for (const [value, text] of Object.entries(values)) select.createEl('option', { text }).value = value
    if (!Object.hasOwn(values, filters[key])) filters[key] = ''
    select.value = filters[key]
    select.onchange = () => {
      filters[key] = select.value
      draw()
    }
  }
  dropdown('status', 'Status', { '': 'All statuses', ...statuses })
  const media = new Map<string, string>()
  for (const { meta } of listing.entries)
    if (meta.medium) media.set(normalizeMediumKey(meta.medium, callbacks.aliases), meta.medium)
  dropdown('medium', 'Medium', { '': 'All media', ...Object.fromEntries(media) })
  dropdown('register', 'Register', { '': 'All registers', '*': 'Unrestricted', ...registerOptions })
  function draw() {
    content.empty()
    const rows = filterEntries(listing.entries, filters, callbacks.aliases)
    if (!rows.length) {
      content.createDiv({
        cls: 'bragi-note',
        text: listing.entries.length
          ? 'No matches. Try a different filter.'
          : 'No records yet. Mark a note as an AI baseline, edit it, then review the changes.',
      })
      return
    }
    for (const state of Object.keys(statuses) as (keyof typeof statuses)[]) {
      const group = rows.filter((item) => item.meta.status === state)
      if (!group.length) continue
      content.createDiv({ cls: 'bragi-group', text: statuses[state] + ' · ' + group.length })
      for (const item of group) {
        const { meta } = item
        const card = content.createEl('article', { cls: 'bragi-entry' })
        const scope = meta.medium ?? (meta.draft ? 'Draft · ' + meta.draft : 'All media')
        const registers = registerKey(meta.register)
          .split(',')
          .filter(Boolean)
          .map((id) => registerOptions[id])
        const type = 'before' in item ? 'Golden example' : state === 'pending' ? 'Proposed rule' : 'Rule'
        card.createDiv({
          cls: 'bragi-label',
          text: type + ' · ' + scope + ' · ' + (registers.join(', ') || 'Unrestricted'),
        })
        if ('before' in item) {
          pair(card, item.before, item.after)
          if (item.why) card.createDiv({ cls: 'bragi-note', text: item.why })
        } else card.createDiv({ cls: 'bragi-copy', text: item.body })
        const details = card.createEl('details')
        details.createEl('summary', {
          text: ('proposed_at' in meta ? meta.proposed_at : meta.decided_at) + ' · Details',
        })
        details.createDiv({
          cls: 'bragi-note',
          text: [
            meta.id,
            meta.source,
            'kind' in meta ? meta.kind : '',
            'proposed_by' in meta ? meta.proposed_by : meta.decided_by,
          ]
            .filter(Boolean)
            .join('\n'),
        })
        if (callbacks.readOnly || !['pending', 'active'].includes(state)) continue
        const actions = card.createDiv({ cls: 'bragi-actions' })
        function act(action: Action) {
          button(actions, action, () => callbacks.review(item, action), action === 'Accept')
        }
        if (state === 'pending') {
          act('Accept')
          act('Reject')
        } else act('Retract')
      }
    }
  }
  draw()
}
