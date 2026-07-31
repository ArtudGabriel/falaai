// Enforces the layer boundaries declared in CLAUDE.md.
//
// A documented rule that nothing checks is a rule that decays. This is the
// executable equivalent of the global `check:boundaries` gate — the project has
// no NestJS modules, but it has the same problem: the pure core must stay pure,
// or every test starts needing Electron booted.
//
// Exit code 1 on any violation, so it can gate a pre-commit hook.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const SRC = join(APP, 'src')

const LAYERS = [/\.\.\/data\//, /\.\.\/platform\//, /\.\.\/main\//, /\.\.\/renderer\//, /\.\.\/shared\//]
const NODE_BUILTINS = [/^node:/, /^fs$/, /^path$/, /^child_process$/, /^os$/]

/**
 * `typeOnly: 'allowed'` means a statement-level `import type` may cross the
 * boundary. That is safe because `verbatimModuleSyntax` is on: TypeScript erases
 * those statements entirely, so nothing is required at runtime. A plain `import`
 * of the same module WOULD be emitted, and is still a violation.
 */
const RULES = [
  {
    layer: 'core',
    forbidden: [/^electron$/, ...NODE_BUILTINS, /\.\.\/data\//, /\.\.\/platform\//, /\.\.\/main\//, /\.\.\/renderer\//],
    typeOnly: 'forbidden',
    reason:
      'core/ is pure logic: no Electron, no filesystem, no processes, no other layer. '
      + 'It is what lets the whole core be tested without booting Electron.'
  },
  {
    layer: 'data',
    forbidden: [/^electron$/, /\.\.\/main\//, /\.\.\/renderer\//, /\.\.\/shared\//],
    typeOnly: 'forbidden',
    reason: 'data/ is persistence. It may use node builtins, but must not reach into Electron or the UI.'
  },
  {
    layer: 'shared',
    forbidden: [/^electron$/, ...NODE_BUILTINS, ...LAYERS],
    typeOnly: 'allowed',
    reason:
      'shared/ is imported by BOTH processes, so at runtime it must be data only — no Electron, '
      + 'no node builtins, no layer. Type-only imports are fine: verbatimModuleSyntax erases them.'
  },
  {
    layer: 'renderer',
    forbidden: [/^electron$/, /\.\.\/data\//, /\.\.\/main\//, /better-sqlite3/, /^node:/],
    typeOnly: 'allowed',
    reason:
      'renderer/ talks to the main process only through the IPC bridge — never to the database '
      + 'directly. It may import types from the contract, which carry no runtime code.'
  }
]

/** Statement-level `import type` / `export type`, which TypeScript erases. */
const TYPE_ONLY_RE = /^\s*(?:import|export)\s+type\s/

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else if (/\.(ts|tsx|mts|js|jsx|mjs)$/.test(name)) out.push(full)
  }
  return out
}

/**
 * Returns `{ spec, typeOnly }` for every module specifier in the file.
 *
 * Statements are matched one at a time (not with a greedy multi-line pattern) so
 * that the `import type` prefix belongs to the statement it was actually written
 * on — a greedy match would attribute one statement's prefix to the next one's
 * specifier and silently wave a real violation through.
 */
function specifiersOf(source) {
  const found = []
  const statement = /(?:^|\n)([ \t]*(?:import|export)\b[\s\S]*?from\s*['"]([^'"]+)['"])/g
  let match
  while ((match = statement.exec(source)) !== null) {
    found.push({ spec: match[2], typeOnly: TYPE_ONLY_RE.test(match[1]) })
  }
  const require = /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g
  while ((match = require.exec(source)) !== null) {
    found.push({ spec: match[1], typeOnly: false })
  }
  return found
}

let violations = 0
for (const rule of RULES) {
  const root = join(SRC, rule.layer)
  let files
  try {
    files = walk(root)
  } catch {
    continue // layer not created yet
  }

  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    for (const { spec, typeOnly } of specifiersOf(source)) {
      if (typeOnly && rule.typeOnly === 'allowed') continue
      if (!rule.forbidden.some((pattern) => pattern.test(spec))) continue

      violations++
      console.error(`\n  ${relative(APP, file).split(sep).join('/')}`)
      console.error(`    imports "${spec}"${typeOnly ? ' (type-only)' : ''} — forbidden in ${rule.layer}/`)
      console.error(`    ${rule.reason}`)
    }
  }
}

if (violations > 0) {
  console.error(`\n${violations} boundary violation(s).\n`)
  process.exit(1)
}
console.log('boundaries ok')
