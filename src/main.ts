import {
  Component,
  FileSystemAdapter,
  ItemView,
  MarkdownView,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  type WorkspaceLeaf,
} from 'obsidian'
import { isDeepStrictEqual } from 'node:util'
import { summarizeError } from './core/ledger.ts'
import { registerField } from './core/register.ts'
import { hunks, suggestion, type Hunk } from './diff.ts'
import { clients, defaults, locations, snippet, type Locations, type Settings } from './paths.ts'
import { newEntry } from './records.ts'
import { button, pair, registerOptions, renderSidebar } from './sidebar.ts'
import { baseline, Ledger, list, mark } from './storage.ts'
import { vaultFiles } from './vault.ts'

const viewType = 'bragi-ledger'
const settingsKey = 'bragi.preferences.v1'
function today() {
  const now = new Date()
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}
function notify(error: unknown) {
  new Notice(summarizeError(error))
}

export default class Bragi extends Plugin {
  settings: Settings = { ...defaults }
  base = ''
  stopped = false
  busy = false
  modal?: Review
  composing = false
  async onload() {
    const adapter = this.app.vault.adapter
    if (!(adapter instanceof FileSystemAdapter)) throw Error('Bragi needs a desktop vault.')
    this.base = adapter.getBasePath()
    this.stopped = false
    const stored: unknown = this.app.loadLocalStorage(settingsKey)
    this.settings =
      stored && typeof stored === 'object' && !Array.isArray(stored)
        ? { ...defaults, ...stored }
        : { ...defaults }
    const observers = new Map<Document, Component>()
    const trackComposition = (doc: Document) => {
      if (observers.has(doc)) return
      const observer = this.addChild(new Component())
      observers.set(doc, observer)
      observer.registerDomEvent(doc, 'compositionstart', () => {
        this.composing = true
      })
      observer.registerDomEvent(doc, 'compositionend', () => {
        this.composing = false
      })
    }
    trackComposition(document)
    this.app.workspace.iterateAllLeaves((leaf) => trackComposition(leaf.getContainer().doc))
    this.registerEvent(this.app.workspace.on('window-open', (win) => trackComposition(win.doc)))
    this.registerEvent(
      this.app.workspace.on('window-close', (win) => {
        const observer = observers.get(win.doc)
        if (observer) this.removeChild(observer)
        observers.delete(win.doc)
        this.composing = false
      }),
    )
    this.registerView(viewType, (leaf) => new LedgerView(leaf, this))
    this.addSettingTab(new Preferences(this))
    this.addCommand({
      id: 'open-ledger',
      name: 'Open writing ledger',
      callback: () => this.openLedger().catch(notify),
    })
    this.addRibbonIcon('book-open-check', 'Open writing ledger', () => this.openLedger().catch(notify))
    this.addCommand({
      id: 'mark-baseline',
      name: 'Mark current note as AI baseline',
      editorCallback: (editor, ctx) => {
        if (!ctx.file) return
        const note = ctx.file.path,
          text = editor.getValue()
        void this.run(async () => {
          await mark(this.base, note, text)
          new Notice('Baseline saved in .bragi/snapshots. Mark this note again to replace it.')
        })
      },
    })
    this.addCommand({
      id: 'review-edits',
      name: 'Review edits since baseline',
      editorCallback: () => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView)
        if (view?.file) void this.run(() => this.compare(view))
      },
    })
  }
  onunload() {
    this.stopped = true
    this.modal?.close()
    this.views().forEach((view) => view.clear())
  }
  views() {
    return this.app.workspace
      .getLeavesOfType(viewType)
      .map((leaf) => leaf.view)
      .filter((v): v is LedgerView => v instanceof LedgerView)
  }
  async openLedger() {
    const workspace = this.app.workspace
    let leaf = workspace.getLeavesOfType(viewType)[0]
    if (!leaf) {
      const right = workspace.getRightLeaf(false)
      if (!right) throw Error('Open a sidebar and try again.')
      leaf = right
      await leaf.setViewState({ type: viewType, active: true })
    }
    await workspace.revealLeaf(leaf)
    if (leaf.view instanceof LedgerView) await leaf.view.refresh()
  }
  async run(action: () => Promise<void>) {
    if (this.busy || this.stopped) return
    if (this.composing) {
      new Notice('Finish typing before you continue.')
      return
    }
    this.busy = true
    try {
      await action()
    } catch (error) {
      notify(error)
    } finally {
      this.busy = false
    }
  }
  async write(target: Locations, operation: (ledger: Ledger) => Promise<void>) {
    if (this.settings.readOnly || this.stopped) throw Error('The ledger is read-only.')
    if (!isDeepStrictEqual(target, await locations(this.base, this.settings)))
      throw Error('The ledger location changed. Review the record again.')
    try {
      await operation(new Ledger(target, vaultFiles(this.app, this.base)))
    } finally {
      this.views().forEach((view) => void view.refresh())
    }
  }
  async compare(view: MarkdownView) {
    const file = view.file
    if (!file) return
    const note = file.path,
      edited = view.editor.getValue()
    const original = await baseline(this.base, note)
    if (original === null) throw Error('Mark this note as an AI baseline before editing it.')
    const changes = hunks(original, edited)
    if (!changes.length) {
      new Notice('No changes since the baseline.')
      return
    }
    const target = await locations(this.base, this.settings)
    const verify = () => {
      if (
        this.stopped ||
        this.composing ||
        file.path !== note ||
        this.app.vault.getFileByPath(note) !== file ||
        view.file !== file ||
        view.editor.getValue() !== edited ||
        this.app.workspace.getActiveViewOfType(MarkdownView) !== view
      )
        throw Error('The note changed. Review your edits again.')
    }
    verify()
    this.modal?.close()
    this.modal = new Review(this, changes, target, verify)
    this.modal.open()
  }
}

class LedgerView extends ItemView {
  plugin: Bragi
  generation = 0
  filters = { status: '', medium: '', register: '' }
  constructor(leaf: WorkspaceLeaf, plugin: Bragi) {
    super(leaf)
    this.plugin = plugin
    this.icon = 'book-open-check'
  }
  getViewType() {
    return viewType
  }
  getDisplayText() {
    return 'Bragi'
  }
  async onOpen() {
    await this.refresh()
  }
  clear() {
    this.generation++
    this.contentEl.empty()
    this.contentEl.removeClass('bragi-ledger')
  }
  async onClose() {
    this.clear()
  }
  async refresh() {
    const id = ++this.generation
    const plugin = this.plugin
    if (plugin.stopped) return
    try {
      const loc = await locations(plugin.base, plugin.settings)
      const listing = await list(loc)
      if (id !== this.generation || plugin.stopped) return
      renderSidebar(this.contentEl, listing, this.filters, {
        readOnly: plugin.settings.readOnly,
        aliases: loc.aliases,
        refresh: () => void this.refresh(),
        review: (item, action) =>
          void plugin.run(async () => {
            await plugin.write(loc, (ledger) => ledger.review(item, action, today()))
            new Notice(
              action === 'Accept'
                ? 'Rule accepted.'
                : action === 'Reject'
                  ? 'Candidate rejected.'
                  : 'Record retracted.',
            )
          }),
      })
    } catch (error) {
      if (id !== this.generation || plugin.stopped) return
      this.contentEl.empty()
      this.contentEl.addClass('bragi-ledger')
      this.contentEl.createDiv({ cls: 'bragi-warning', text: summarizeError(error) })
      button(this.contentEl, 'Try again', () => void this.refresh())
    }
  }
}

class Review extends Modal {
  plugin: Bragi
  changes: Hunk[]
  target: Locations
  verify: () => void
  constructor(plugin: Bragi, changes: Hunk[], target: Locations, verify: () => void) {
    super(plugin.app)
    this.plugin = plugin
    this.changes = changes
    this.target = target
    this.verify = verify
  }
  onOpen() {
    this.setTitle('Review edits')
    const root = this.contentEl
    root.addClass('bragi-review')
    const field = (text: string) => {
      const label = root.createEl('label', { cls: 'bragi-field' })
      label.createEl('span', { text })
      return label
    }
    const select = field('Change').createEl('select', { cls: 'dropdown' })
    this.changes.forEach((change, i) =>
      select.createEl('option', {
        value: String(i),
        text: i + 1 + ' of ' + this.changes.length + ' · Line ' + change.oldLine + ' → ' + change.newLine,
      }),
    )
    const preview = root.createDiv()
    const draw = () => {
      preview.empty()
      const h = this.changes[select.selectedIndex]
      pair(preview, h.before, h.after)
    }
    draw()
    if (this.plugin.settings.readOnly) {
      select.onchange = draw
      root.createEl('p', {
        text: 'Read-only mode is on. You can compare edits without saving them to the ledger.',
      })
      return
    }
    const medium = field('Medium').createEl('input', { type: 'text', value: this.plugin.settings.medium })
    const register = field('Register').createEl('select', { cls: 'dropdown' })
    for (const [value, text] of Object.entries({ ...registerOptions, '': 'Unrestricted' }))
      register.createEl('option', { text }).value = value
    register.value = this.plugin.settings.register
    const rule = field('Rule').createEl('textarea')
    const why = field('Reason (optional)').createEl('textarea')
    const drafts = this.changes.map((change) => ({ rule: suggestion(change), why: '' }))
    let index = 0
    rule.value = drafts[index].rule
    select.onchange = () => {
      drafts[index] = { rule: rule.value, why: why.value }
      index = select.selectedIndex
      draw()
      rule.value = drafts[index].rule
      why.value = drafts[index].why
    }
    root.createEl('p', {
      cls: 'bragi-label',
      text: 'Accept saves an active rule. A golden example saves only this change and its reason.',
    })
    root.createDiv({ cls: 'bragi-label', text: 'Ledger · ' + this.target.ledger })
    const actions = root.createDiv({ cls: 'bragi-actions' })
    const save = (mode: 'active' | 'pending' | 'example') =>
      void this.plugin.run(async () => {
        const scope = {
          author: this.target.author,
          date: today(),
          medium: medium.value,
          register: registerField.parse(register.value || undefined),
          why: why.value,
        }
        const { before, after } = this.changes[index]
        if (mode === 'example' && before.trimEnd() === after.trimEnd())
          throw Error('Choose a change with different text on each side. Bragi ignores trailing whitespace.')
        const item = newEntry(scope, mode === 'example' ? { before, after } : rule.value)
        await this.plugin.write(this.target, (ledger) =>
          ledger.save(item, mode === 'active', () => {
            this.verify()
            if (this.plugin.modal !== this) throw Error('Review closed.')
          }),
        )
        this.close()
        new Notice(
          mode === 'example'
            ? 'Golden example saved.'
            : mode === 'pending'
              ? 'Candidate saved.'
              : 'Rule accepted.',
        )
      })
    button(actions, 'Accept rule', () => save('active'), true)
    button(actions, 'Save candidate', () => save('pending'))
    button(actions, 'Save golden example', () => save('example'))
    button(actions, 'Cancel', () => this.close())
  }
  onClose() {
    this.contentEl.empty()
    if (this.plugin.modal === this) this.plugin.modal = undefined
  }
}

class Preferences extends PluginSettingTab {
  owner: Bragi
  constructor(plugin: Bragi) {
    super(plugin.app, plugin)
    this.owner = plugin
  }
  display() {
    const root = this.containerEl
    root.empty()
    root.addClass('bragi-settings')
    const plugin = this.owner
    const draft = { ...plugin.settings }
    const text = (key: 'ledger' | 'medium' | 'author', label: string, desc: string) =>
      new Setting(root)
        .setName(label)
        .setDesc(desc)
        .addText((input) =>
          input.setValue(draft[key]).onChange((value) => {
            draft[key] = value
          }),
        )
    text(
      'ledger',
      'Ledger path',
      'Use a vault folder, an absolute folder or a trusted bragi.config.json. Candidates use the sibling proposals folder unless configured.',
    )
    text('author', 'Author', 'Recorded on new entries unless the configuration sets an author.')
    text('medium', 'Default medium', 'You can change the medium for each edit.')
    new Setting(root).setName('Default register').addDropdown((input) =>
      input
        .addOptions({ ...registerOptions, '': 'Unrestricted' })
        .setValue(draft.register)
        .onChange((value) => {
          draft.register = value
        }),
    )
    new Setting(root)
      .setName('Read-only ledger')
      .setDesc('Turn this on for a ledger shared with an older Bragi version.')
      .addToggle((input) =>
        input.setValue(draft.readOnly).onChange((value) => {
          draft.readOnly = value
        }),
      )
    const preview = root.createDiv()
    new Setting(root).addButton((b) =>
      b
        .setButtonText('Apply settings')
        .setCta()
        .onClick(async () => {
          try {
            const loc = await locations(plugin.base, draft)
            registerField.parse(draft.register)
            if (!draft.medium.trim()) throw Error('Enter a default medium.')
            plugin.app.saveLocalStorage(settingsKey, draft)
            plugin.settings = { ...draft }
            preview.setText('Ledger · ' + loc.ledger + ' — Candidates · ' + loc.proposals)
            plugin.views().forEach((view) => void view.refresh())
            new Notice('Settings saved on this device.')
          } catch (e) {
            notify(e)
          }
        }),
    )
    new Setting(root).setName('MCP setup').setHeading()
    root.createEl('p', {
      text: 'Register support requires bragi-cms >= 0.2.6 and Node.js 22.18 or later. Check the installed version before connecting. Copy uses applied paths. Paste the entry into your client’s configuration and restart it.',
    })
    root.createEl('code', { text: 'npx --yes --package=bragi-cms bragi-mcp' })
    let fallback: HTMLTextAreaElement | undefined
    for (const client of clients) {
      new Setting(root).setName(client).addButton((b) =>
        b.setButtonText('Copy configuration').onClick(async () => {
          try {
            const data = snippet(client, await locations(plugin.base, plugin.settings))
            try {
              await navigator.clipboard.writeText(data)
              new Notice(client + ' configuration copied.')
            } catch {
              fallback ??= root.createEl('textarea', { attr: { 'aria-label': 'Configuration to copy' } })
              fallback.value = data
              fallback.readOnly = true
              fallback.focus()
              fallback.select()
              new Notice('Clipboard unavailable. Copy the selected text.')
            }
          } catch (e) {
            notify(e)
          }
        }),
      )
    }
  }
}
