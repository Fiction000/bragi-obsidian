import { diffArrays } from 'diff'
import type { Edit } from './records.ts'

export type Hunk = Edit & { oldLine: number; newLine: number; manual?: boolean }
function lines(value: string) {
  const normalized = value.replace(/\r\n?/g, '\n')
  return normalized === '' ? [] : normalized.split('\n')
}
// Keep properties and fenced blocks in the diff but never suggest a writing rule from them.
function protectedLines(source: string[]) {
  const protectedSet = new Set<number>()
  let yaml = source[0] === '---',
    fence = ''
  for (const [i, line] of source.entries()) {
    if (yaml) {
      protectedSet.add(i + 1)
      if (i > 0 && /^(?:---|\.\.\.)\s*$/.test(line)) yaml = false
      continue
    }
    if (fence) {
      protectedSet.add(i + 1)
      const end = line.trim()
      if (end.startsWith(fence) && [...end].every((c) => c === fence[0])) fence = ''
    } else {
      const match = /^ {0,3}(`{3,}|~{3,})/.exec(line)
      if (match) {
        fence = match[1]
        protectedSet.add(i + 1)
      }
    }
  }
  return protectedSet
}
export function hunks(before: string, after: string): Hunk[] {
  const old = lines(before),
    currentLines = lines(after)
  const parts = diffArrays(old, currentLines, { maxEditLength: 2000, timeout: 400 })
  if (!parts) throw Error('Too many changes to compare. Mark a shorter note as the baseline.')
  const oldProtected = protectedLines(old),
    newProtected = protectedLines(currentLines)
  let oldLine = 1,
    newLine = 1
  const result: Hunk[] = []
  let current: Hunk | undefined
  for (const part of parts) {
    if (part.added || part.removed) {
      if (!current) {
        current = { oldLine, newLine, before: '', after: '' }
        result.push(current)
      }
      const protectedSet = part.added ? newProtected : oldProtected
      const start = part.added ? newLine : oldLine
      if (part.value.some((_, i) => protectedSet.has(start + i))) current.manual = true
      current[part.added ? 'after' : 'before'] = part.value.join('\n') || '\n'
    } else current = undefined
    if (!part.added) oldLine += part.count
    if (!part.removed) newLine += part.count
  }
  return result
}
export function suggestion(edit: Edit & { manual?: boolean }) {
  if (edit.manual) return ''
  if (
    !edit.before.trim() ||
    !edit.after.trim() ||
    [edit.before, edit.after].some((s) => s.length > 140 || /[\n`]|^\s*(?:>|!|---|#)/.test(s))
  )
    return ''
  return 'Use “' + edit.after + '” instead of “' + edit.before + '”.'
}
