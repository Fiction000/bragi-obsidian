# Bragi for Obsidian

Compare a draft with your edits. Keep a useful change as a before-and-after example, or turn it into a rule for future drafts. This desktop plugin is free, works offline and needs no account.

## First edit

1. Open a Markdown note before revising it. Run **Bragi: Mark current note as AI baseline**. This saves the current editor text, including unsaved changes.
2. Edit the note. Run **Bragi: Review edits since baseline** and choose a change. Check the medium and register. Adjust the suggested wording or write a rule.
3. **Save candidate** queues a rule. **Accept rule** activates it immediately. **Save golden example** saves only the selected before and after text and optional reason. Cancel writes nothing.
4. Open **Bragi: Open writing ledger** or use the book icon. Accept or reject candidates, retract active rules and examples, or filter records. Refresh after changes in another app.

## Storage and privacy

The default folders are `ledger/`, `ledger/examples/` and `proposals/` under the vault. In plugin settings, enter a vault-relative or absolute ledger folder. Its sibling `proposals/` holds candidates. For other layouts, enter the path to a trusted `bragi.config.json` with an absolute vault location. The plugin reads ledger, ledgerDir, proposals, layout, author and mediumAliases. Check the paths before using a shared configuration. Applying settings stores preferences locally on this device. The plugin can read and write the selected external folders. The vault may have a symlinked parent. Links below the vault root, links on external paths and parent traversal are unsupported.

Each marked note has one plaintext JSON snapshot under `.bragi/snapshots/`, named by a hash of its vault-relative path. Marking it again replaces that snapshot. After renaming or moving a note, mark it again. Baselines can contain private drafts and may be synced or backed up. Removing the plugin leaves snapshots, preferences and ledger files in place. To discard baselines, remove the corresponding JSON files yourself. The plugin never edits the source note.

The plugin sends no telemetry, runs no AI service and installs nothing. The optional MCP buttons only copy text containing absolute paths. Keep those paths out of shared repositories. Connecting an external client can give it access to the configured content. The client may contact a model provider and require an account or payment. When the client starts, npx can download and run the package from the npm registry without prompting.

## Sharing a ledger

Use **bragi-cms >= 0.2.6** with register support and Node.js 22.18 or newer for MCP. Check availability before connecting. Published 0.2.5 can skip records with a register. Enable **Read-only ledger** when browsing a ledger shared with an older installation. The plugin does not detect the external version.

Choose **Copy configuration** for Claude Code, Claude Desktop, Cursor, Codex or Antigravity. Merge the Bragi entry into the client's MCP settings and restart the client. The snippets run `npx --yes --package=bragi-cms bragi-mcp` with the selected ledger and proposal paths. Codex uses TOML. The other clients use JSON. Supply a medium and a register when requesting context. Omitting the register can include all registers.

The sidebar shows stored records. Selecting a medium filters by that field, including configured aliases. A selected register also includes unrestricted records. This is a review list, not a preview of the ranked context. Candidate files use pending, adopted and rejected. Decisions and golden examples use active and retired. Retraction preserves the file. Unknown top-level properties stay in the original file, but strict Bragi readers may skip such files. A newly accepted decision contains only supported fields.

Review one candidate in one application at a time. The plugin checks for changed text before saving. Acceptance creates a decision and then links its candidate. If linking fails, refresh and accept the unchanged candidate again to finish the link. External editors can still race these writes. Close an open ledger note before reviewing it.

## Build and test

Use Node.js 22.18 or newer. Run `npm ci --ignore-scripts`, `npm run build` and `npm test`. For a local desktop trial, place main.js, manifest.json and styles.css together in a bragi folder under the vault's community plugins directory. Enable Bragi in Obsidian.

For sidebar checks, install Chromium with `npx playwright-core install chromium` and run `npm run visual`. Optionally set APP_CSS to a local Obsidian stylesheet. The harness uses a small DOM shim, renders the shipped sidebar and saves screenshots and geometry in visual-output. It does not launch Obsidian.

To compare against an installed Bragi source checkout, run `node scripts/interop.mjs /path/to/bragi`. This uses temporary synthetic files and checks both the CLI and stdio MCP server. The pure schema and serialization modules under src/core are adapted from Bragi revision c8c9f45 (MIT). See LICENSE. The bundle includes the third-party notices for yaml, zod and diff.
