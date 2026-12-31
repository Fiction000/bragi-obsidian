import { MarkdownView, normalizePath, type App } from 'obsidian'
import path from 'node:path'
import { guard, inside } from './paths.ts'
import { diskFiles, type Files } from './storage.ts'

export function vaultFiles(app: App, base: string): Files {
  const { vault } = app
  const disk = diskFiles(base)
  function relative(file: string) {
    if (!inside(base, file)) return null
    const name = normalizePath(path.relative(base, file).split(path.sep).join('/'))
    if (name.split('/').some((part) => part.startsWith('.'))) return null
    return name
  }
  function check(file: string) {
    const name = relative(file)
    if (!name) return
    for (const leaf of app.workspace.getLeavesOfType('markdown')) {
      if (leaf.view instanceof MarkdownView && leaf.view.file?.path === name)
        throw Error('Close the ledger note in the editor before changing its status.')
    }
  }
  return {
    check,
    async create(file, text) {
      const name = relative(file)
      if (!name) return disk.create(file, text)
      await guard(file, base)
      const folder = path.posix.dirname(name)
      if (!vault.getFolderByPath(folder)) await vault.createFolder(folder)
      await vault.create(name, text)
    },
    async replace(file, previous, text) {
      const name = relative(file)
      if (!name) return disk.replace(file, previous, text)
      await guard(file, base)
      check(file)
      const note = vault.getFileByPath(name)
      if (!note) throw Error('The record moved. Refresh the ledger.')
      await vault.process(note, (raw) => {
        if (raw !== previous) throw Error('The record changed. Refresh the ledger.')
        return text
      })
    },
  }
}
