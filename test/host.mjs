// Minimal desktop API surface for command wiring tests.
export class FileSystemAdapter {
  constructor(root) {
    this.root = root
  }
  getBasePath() {
    return this.root
  }
}
export const normalizePath = (p) => p
export class Component {
  registerDomEvent() {}
}
export class MarkdownView {}
export class ItemView {}
export class PluginSettingTab {}
export class Plugin {
  commands = new Map()
  addChild(component) {
    return component
  }
  registerView() {}
  registerEvent() {}
  addCommand(command) {
    this.commands.set(command.id, command)
  }
  addSettingTab() {}
  addRibbonIcon() {}
}
export const notices = []
export class Notice {
  constructor(message) {
    notices.push(message)
  }
}
class Element {
  value = ''
  children = []
  selectedIndex = 0
  createEl(tag, options = {}) {
    const child = Object.assign(new Element(), { tag }, options)
    this.children.push(child)
    return child
  }
  createDiv(options) {
    return this.createEl('div', options)
  }
  addClass() {}
  empty() {
    this.children = []
  }
  all() {
    return [this, ...this.children.flatMap((child) => child.all())]
  }
}
export class Modal {
  contentEl = new Element()
  setTitle() {}
  open() {
    this.onOpen()
  }
  close() {
    this.onClose()
  }
}
