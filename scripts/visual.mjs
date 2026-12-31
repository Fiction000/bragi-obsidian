import { chromium } from 'playwright-core'
import { build } from 'esbuild'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
const output = process.env.VISUAL_OUTPUT || 'visual-output'
await mkdir(output, { recursive: true })
const bundle = await build({
  entryPoints: ['src/sidebar.ts'],
  format: 'iife',
  globalName: 'Sidebar',
  bundle: true,
  platform: 'browser',
  write: false,
})
const browser = await chromium.launch()
const metrics = []
const host = process.env.APP_CSS
  ? await readFile(process.env.APP_CSS, 'utf8')
  : `
body{font-family:system-ui; margin:0; --font-interface:system-ui; --interactive-accent:#6546cb; --interactive-accent-hover:#775ad8; --text-on-accent:white; --background-modifier-hover:#8271a324;}
.theme-light{--text-normal:#24222a;--text-muted:#625d6d;--text-accent:#6746aa;--background-primary:#fff;--background-modifier-border:#dedce4}
.theme-dark{--text-normal:#edebf2;--text-muted:#aeaaba;--text-accent:#ba9eff;--background-primary:#202024;--background-modifier-border:#45444c}
select{background:var(--background-primary); color:var(--text-normal); border:1px solid var(--background-modifier-border);border-radius:6px}
`
try {
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 480, height: 980 }, reducedMotion: 'reduce' })
    await page.route('**/*', (route) => route.abort())
    await page.addStyleTag({
      content:
        host +
        '\nbutton:not(.clickable-icon){box-shadow: 0 5px 5px red; padding: 24px; background: red;} body{margin:0;} .view-content{width:100%;height:100vh;box-sizing:border-box}',
    })
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    await page.evaluate((theme) => {
      Object.assign(HTMLElement.prototype, {
        createEl(tag, options = {}) {
          const node = document.createElement(tag)
          node.className = options.cls || ''
          node.textContent = options.text ?? ''
          if (options.value !== undefined) node.value = options.value
          for (const [key, value] of Object.entries(options.attr || {})) node.setAttribute(key, value)
          this.append(node)
          return node
        },
        createDiv(options) {
          return this.createEl('div', options)
        },
        addClass(name) {
          this.classList.add(name)
        },
        empty() {
          this.replaceChildren()
        },
      })
      document.body.className = 'theme-' + theme + ' is-desktop'
      const root = document.body.createDiv({ cls: 'view-content' })
      const base = { medium: 'Journal', register: 'r2-builder', source: 'Edit', kind: 'phrasing' }
      const entries = [
        {
          meta: {
            ...base,
            id: 'P-2027-01-01-verbs',
            status: 'pending',
            proposed_at: '2027-01-01',
            proposed_by: 'Writer',
          },
          body: 'Start with the action. Keep the person who made the change in the sentence.',
        },
        {
          meta: {
            ...base,
            id: 'D-2026-12-30-title',
            status: 'active',
            decided_at: '2026-12-30',
            decided_by: 'Writer',
            register: null,
          },
          body: 'Use sentence case for section titles.',
        },
        {
          meta: {
            ...base,
            id: 'E-2026-12-29-check',
            status: 'active',
            decided_at: '2026-12-29',
            decided_by: 'Writer',
          },
          before: '変更後の画面の確認を行った。',
          after: '変更後の画面を確認した。',
        },
      ]
      Sidebar.renderSidebar(
        root,
        { entries, warnings: [] },
        { status: '', medium: '', register: '' },
        {
          refresh() {},
          review(item, action) {
            window.lastAction = action
          },
          readOnly: false,
        },
      )
    }, theme)
    const accept = page.getByRole('button', { name: 'Accept', exact: true })
    assert.equal(await accept.evaluate((el) => getComputedStyle(el).paddingLeft), '24px')
    await page.addStyleTag({ path: 'styles.css' })
    for (const width of [240, 320, 480])
      for (const zoom of [1, 1.5]) {
        await page.setViewportSize({ width: Math.round(width * zoom), height: Math.round(1040 * zoom) })
        await page.evaluate((zoom) => (document.body.style.zoom = zoom), zoom)
        await accept.hover()
        await page.keyboard.press('Tab')
        await accept.focus()
        const info = await accept.evaluate((el) => {
          const style = getComputedStyle(el),
            a = el.getBoundingClientRect(),
            b = el.nextElementSibling.getBoundingClientRect()
          const overflow = Array.from(document.querySelectorAll('.bragi-ledger, .bragi-ledger *'))
            .filter(
              (n) =>
                n.clientWidth &&
                n.scrollWidth > n.clientWidth + 1 &&
                !['OPTION', 'SELECT'].includes(n.tagName),
            )
            .map((n) => n.className)
          const disabled = (el.disabled = true)
          const opacity = getComputedStyle(el).opacity
          el.disabled = false
          return {
            padding: style.paddingLeft,
            shadow: style.boxShadow,
            background: style.backgroundColor,
            overflow,
            overlap: a.right > b.left && a.bottom > b.top,
            disabled,
            opacity,
          }
        })
        metrics.push({ theme, width, zoom, ...info })
        assert.equal(info.padding, '12px')
        assert.equal(info.shadow, 'none')
        assert.notEqual(info.background, 'rgb(255, 0, 0)')
        assert.deepEqual(info.overflow, [])
        assert.equal(info.overlap, false)
        assert.ok(Number(info.opacity) < 1)
        await page.mouse.move(0, 0)
        await page.screenshot({ path: output + '/' + theme + '-' + width + '-' + zoom + '.png' })
      }
    await accept.click()
    assert.equal(await page.evaluate(() => window.lastAction), 'Accept')
    await page.getByLabel('Status').selectOption('active')
    assert.equal(await page.locator('article').count(), 2)
    await page.getByLabel('Register').selectOption('r6-official')
    assert.equal(await page.locator('article').count(), 1)
    await page.close()
  }
  console.log('Chromium', browser.version(), metrics.length, 'layouts passed')
  await writeFile(output + '/geometry.json', JSON.stringify(metrics, null, 2))
} finally {
  await browser.close()
}
