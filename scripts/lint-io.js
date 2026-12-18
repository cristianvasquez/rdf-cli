#!/usr/bin/env node
// Lint: the command io:{} annotations must match the Cmd algebra in spec/manifest.hs.
// The Haskell spec is the source of truth for command input/output stream kinds; the
// io:{} fields (which feed `dev-kit cli-manifest`) must stay in sync with it. This scans the
// regular `Name :: Cmd 'In 'Out` constructors — it does not parse arbitrary Haskell.
import { commands } from '../src/commands/index.js'
import { parseCmdAlgebra } from './cmd-algebra.js'

const haskellEntries = parseCmdAlgebra()
const haskell = Object.fromEntries(haskellEntries.map((e) => [e.name, { stdin: e.stdin, stdout: e.stdout }]))
const js = Object.fromEntries(Object.entries(commands).map(([name, cmd]) => [name, cmd.io ?? null]))

const warnings = []
if (haskellEntries.length !== Object.keys(js).length) {
  warnings.push(
    `command count differs: ${haskellEntries.length} in spec/manifest.hs, ` +
    `${Object.keys(js).length} in src/commands`,
  )
}

const names = [...new Set([...Object.keys(haskell), ...Object.keys(js)])].sort()
const problems = []

for (const name of names) {
  const h = haskell[name]
  const j = js[name]
  if (!h) { problems.push(`${name}: has io:{} but is absent from the Haskell Cmd algebra`); continue }
  if (!j) { problems.push(`${name}: in the Haskell Cmd algebra but has no command`); continue }
  if (!j.stdin || !j.stdout) { problems.push(`${name}: command is missing its io:{} annotation`); continue }
  const diffs = []
  if (h.stdin !== j.stdin) diffs.push(`stdin: haskell='${h.stdin}' io='${j.stdin}'`)
  if (h.stdout !== j.stdout) diffs.push(`stdout: haskell='${h.stdout}' io='${j.stdout}'`)
  if (diffs.length) problems.push(`${name}: ${diffs.join('; ')}`)
}

for (const w of warnings) console.error(`warn   ${w}`)

if (problems.length === 0) {
  for (const name of names) {
    console.log(`ok    ${name.padEnd(14)} ${haskell[name].stdin} -> ${haskell[name].stdout}`)
  }
  const suffix = warnings.length ? `, ${warnings.length} warning(s)` : ''
  console.log(`\nio:{} is in sync with spec/manifest.hs (${names.length} commands${suffix})`)
} else {
  for (const p of problems) console.error(`drift  ${p}`)
  console.error(`\n${problems.length} mismatch(es) between io:{} and the Cmd algebra in spec/manifest.hs`)
  process.exit(1)
}
