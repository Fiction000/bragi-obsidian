import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
const notices = ['diff', 'yaml', 'zod']
  .map((name) => name + '\n' + readFileSync('node_modules/' + name + '/LICENSE', 'utf8'))
  .join('\n')
await build({
  entryPoints: ['src/main.ts'],
  outfile: 'main.js',
  platform: 'node',
  format: 'cjs',
  target: 'es2022',
  bundle: true,
  external: ['obsidian'],
  sourcemap: false,
  treeShaking: true,
  footer: { js: '/* Third-party licenses\n' + notices + '*/' },
})
