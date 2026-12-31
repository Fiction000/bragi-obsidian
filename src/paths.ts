import path from 'node:path'
import { lstat, readFile } from 'node:fs/promises'
import { z } from './core/zod.ts'
import { buildMediumAliases, type MediumAliases } from './core/medium.ts'

export type Locations = {
  vault: string
  ledger: string
  proposals: string
  author: string
  config?: string
  aliases?: MediumAliases
}
export const defaults = {
  ledger: 'ledger',
  medium: 'Journal',
  register: 'r2-builder',
  author: 'Writer',
  readOnly: false,
}
export type Settings = typeof defaults

export function inside(base: string, target: string) {
  const rel = path.relative(base, target)
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
}
export function resolvePath(base: string, input: string) {
  if (
    !input.trim() ||
    input.split(/[\\/]/).includes('..') ||
    /[\x00-\x1f]/.test(input) ||
    /^[a-z]:[^\\/]/i.test(input)
  )
    throw Error('Enter a folder without parent references.')
  const result = path.resolve(base, input)
  if (result === path.parse(result).root || (!path.isAbsolute(input) && !inside(base, result)))
    throw Error('Choose a dedicated folder.')
  return result
}
export function missing(e: unknown) {
  return (e as NodeJS.ErrnoException)?.code === 'ENOENT'
}
export async function guard(target: string, vault?: string) {
  // Only the open vault is trusted. External paths still require a full walk.
  const root = vault && inside(vault, target) ? vault : path.parse(target).root
  let current = root
  for (const part of path.relative(root, target).split(path.sep)) {
    current = path.join(current, part)
    try {
      const info = await lstat(current)
      if (info.isSymbolicLink()) throw Error('Choose a path without symbolic links.')
      if (!info.isDirectory() && (!info.isFile() || current !== target))
        throw Error('Expected a regular file or folder.')
    } catch (e) {
      if (missing(e)) return
      throw e
    }
  }
}
const configSchema = z.object({
  vault: z.string().min(1).optional(),
  layout: z.string().optional(),
  ledger: z.string().optional(),
  ledgerDir: z.string().optional(),
  proposals: z.string().optional(),
  author: z.string().min(1).optional(),
  mediumAliases: z.record(z.string(), z.array(z.string())).optional(),
})
export async function locations(vault: string, settings: Settings): Promise<Locations> {
  const target = resolvePath(vault, settings.ledger.trim())
  let ledger = target,
    proposals = path.join(path.dirname(target), 'proposals'),
    author = settings.author.trim()
  let config: string | undefined, aliases: MediumAliases | undefined
  if (path.basename(target) === 'bragi.config.json') {
    config = target
    await guard(config, vault)
    const data = configSchema.parse(JSON.parse(await readFile(config, 'utf8')))
    if (data.vault && !path.isAbsolute(data.vault))
      throw Error('Use an absolute vault path in the configuration.')
    const base = data.vault ?? vault
    const prefix = data.layout === 'plain' ? '.bragi/' : ''
    ledger = resolvePath(base, data.ledger ?? data.ledgerDir ?? prefix + 'ledger')
    if (data.ledgerDir && !inside(base, resolvePath(base, data.ledgerDir)))
      throw Error('The configured ledgerDir must stay inside its vault.')
    proposals = resolvePath(
      base,
      data.proposals ?? (data.vault ? prefix + 'proposals' : path.join(path.dirname(ledger), 'proposals')),
    )
    author = data.author ?? author
    aliases = buildMediumAliases(data.mediumAliases ?? {}) ?? undefined
    if (!aliases) throw Error('A medium alias is empty or ambiguous. Check the configuration.')
  }
  if (!author.trim()) throw Error('Enter an author name.')
  if (
    inside(ledger, proposals) ||
    inside(proposals, ledger) ||
    inside(ledger, vault) ||
    inside(proposals, vault)
  )
    throw Error('Choose separate ledger and proposal folders outside the vault root or below it.')
  await Promise.all([guard(ledger, vault), guard(proposals, vault)])
  return { vault, ledger, proposals, author, config, aliases }
}
export const clients = ['Claude Code', 'Claude Desktop', 'Cursor', 'Codex', 'Antigravity'] as const
export function snippet(client: (typeof clients)[number], loc: Locations) {
  const args = ['--yes', '--package=bragi-cms', 'bragi-mcp']
  const env = {
    BRAGI_LEDGER: loc.ledger,
    BRAGI_PROPOSALS: loc.proposals,
    ...(loc.config ? { BRAGI_CONFIG: loc.config } : {}),
  }
  if (client === 'Codex')
    return [
      '[mcp_servers.bragi]',
      'command = "npx"',
      'args = ' + JSON.stringify(args),
      '',
      '[mcp_servers.bragi.env]',
      ...Object.entries(env).map(([key, value]) => key + ' = ' + JSON.stringify(value)),
    ].join('\n')
  return JSON.stringify({ mcpServers: { bragi: { command: 'npx', args, env } } }, null, 2)
}
