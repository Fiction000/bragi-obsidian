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
export class PluginSettingTab {
  containerEl = new Element()
}
export class Setting {
  constructor(root) {
    this.root = root
  }
  setName(name) {
    this.name = name
    return this
  }
  setDesc() {
    return this
  }
  setHeading() {
    return this
  }
  addText() {}
  addDropdown() {}
  addToggle() {}
  addButton(configure) {
    const button = this.root.createEl('button', { client: this.name })
    configure({
      setButtonText(text) {
        button.text = text
        return this
      },
      setCta() {
        return this
      },
      onClick(callback) {
        button.onclick = callback
      },
    })
  }
}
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
  addSettingTab(tab) {
    this.tab = tab
  }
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
  focus() {}
  select() {}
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
