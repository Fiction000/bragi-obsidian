import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { guard, missing, type Locations } from './paths.ts'
import { readRecord, decisionFor, identity, resolveText, type Action, type Entry } from './records.ts'
import { summarizeError } from './core/ledger.ts'

export type Files = {
  create: (file: string, text: string) => Promise<void>
  replace: (file: string, previous: string, text: string) => Promise<void>
  check?: (file: string) => void
}
async function read(file: string, vault?: string) {
  await guard(file, vault)
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(file))
}
function unchanged(actual: string, previous: string) {
  if (actual !== previous) throw Error('The file changed. Refresh the ledger and review it again.')
}
export function diskFiles(vault?: string): Files {
  const disk: Files = {
    async create(file, text) {
      await guard(file, vault)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, text, { flag: 'wx', mode: 0o600 })
    },
    async replace(file, previous, text) {
      const temp = file + '.' + randomUUID() + '.tmp'
      await disk.create(temp, text)
      try {
        unchanged(await read(file, vault), previous)
        await rename(temp, file)
      } finally {
        await unlink(temp).catch((e) => {
          if (!missing(e)) throw e
        })
      }
    },
  }
  return disk
}
export const disk = diskFiles()

export function snapshotFile(vault: string, note: string) {
  return path.join(vault, '.bragi', 'snapshots', createHash('sha256').update(note).digest('hex') + '.json')
}
function snapshotValue(raw: string, note: string) {
  const saved = JSON.parse(raw)
  if (saved.path !== note || typeof saved.text !== 'string')
    throw Error('This baseline does not match the note.')
  return saved.text as string
}
export async function baseline(vault: string, note: string) {
  try {
    return snapshotValue(await read(snapshotFile(vault, note), vault), note)
  } catch (e) {
    if (missing(e)) return null
    throw e
  }
}
export async function mark(vault: string, note: string, text: string) {
  const file = snapshotFile(vault, note)
  const disk = diskFiles(vault)
  const next = JSON.stringify({ path: note, text })
  let previous: string
  try {
    previous = await read(file, vault)
  } catch (e) {
    if (missing(e)) return disk.create(file, next)
    throw e
  }
  snapshotValue(previous, note)
  await disk.replace(file, previous, next)
}

export type Listing = { entries: Entry[]; warnings: string[] }
function folders(loc: Locations) {
  return { P: loc.proposals, D: loc.ledger, E: path.join(loc.ledger, 'examples') }
}
function fileFor(loc: Locations, item: Entry) {
  const id = item.meta.id
  return path.join(folders(loc)[id[0] as 'P' | 'D' | 'E'], id + '.md')
}
export async function list(loc: Locations): Promise<Listing> {
  const entries: Entry[] = [],
    warnings: string[] = []
  for (const [prefix, dir] of Object.entries(folders(loc))) {
    await guard(dir, loc.vault)
    let names: string[]
    try {
      names = await readdir(dir)
    } catch (e) {
      if (missing(e)) continue
      throw e
    }
    for (const name of names.sort().reverse()) {
      if (!name.startsWith(prefix + '-') || !name.endsWith('.md')) continue
      try {
        const item = readRecord(await read(path.join(dir, name), loc.vault), name)
        if (item.unknown.length) warnings.push(name + ' has additional properties. Bragi may skip it.')
        entries.push(item)
      } catch (error) {
        warnings.push(name + ' — ' + summarizeError(error))
      }
    }
  }
  return { entries, warnings }
}

export class Ledger {
  readonly loc: Locations
  readonly files: Files
  constructor(loc: Locations, files: Files = diskFiles(loc.vault)) {
    this.loc = loc
    this.files = files
  }
  async save(item: Entry, accept = false, verify = () => {}) {
    const { entries } = await list(this.loc)
    const key = identity(item)
    const duplicate = entries.find((other) => identity(other) === key)
    if (duplicate) throw Error('Already recorded as ' + duplicate.meta.id + '. Review it in the ledger.')
    verify()
    await this.files.create(fileFor(this.loc, item), item.raw)
    if (accept && 'proposed_at' in item.meta) await this.review(item, 'Accept', item.meta.proposed_at)
  }
  async review(item: Entry, action: Action, date: string) {
    const file = fileFor(this.loc, item)
    this.files.check?.(file)
    unchanged(await read(file, this.loc.vault), item.raw)
    if (action === 'Retract') {
      return this.files.replace(file, item.raw, resolveText(item, 'retired', date))
    }
    const decision = decisionFor(item, this.loc.author, date)
    const { entries } = await list(this.loc)
    const matches = entries.filter(
      (other) => other.meta.id.startsWith('D-') && identity(other) === identity(item),
    )
    const prior = matches[0]
    if (prior) {
      const expected = decisionFor(item, this.loc.author, prior.meta.id.slice(2, 12))
      if (
        action !== 'Accept' ||
        matches.length !== 1 ||
        !isDeepStrictEqual(prior.meta, expected.meta) ||
        !('body' in prior) ||
        !('body' in expected) ||
        prior.body !== expected.body
      )
        throw Error(
          'A matching rule already exists. Check ' + prior.meta.id + ' before resolving this candidate.',
        )
    }
    if (action === 'Reject') return this.files.replace(file, item.raw, resolveText(item, 'rejected', date))
    const next = resolveText(item, 'adopted', date, (prior ?? decision).meta.id)
    if (!prior) {
      this.files.check?.(file)
      unchanged(await read(file, this.loc.vault), item.raw)
      await this.files.create(fileFor(this.loc, decision), decision.raw)
    }
    try {
      await this.files.replace(file, item.raw, next)
    } catch {
      throw Error(
        'The rule is active, but the candidate was not updated. Refresh and accept again to finish linking it.',
      )
    }
  }
}
