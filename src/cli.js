import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineCommand, runMain, showUsage } from 'citty'
import { commands } from './commands/index.js'
import { externalCommands, externalPurpose, findExternal, resolveInvocation, runExternal } from './external.js'

const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'))

// The one error handler of the CLI: an error of a command is one line on
// stderr, "error: <command>: <message>", and exit 1. No stack trace.
export function report (name, error) {
  const message = error?.message ?? String(error)
  const text = message.startsWith(`${name}: `) ? message : `${name}: ${message}`
  process.stderr.write(`error: ${text}\n`)
  process.exit(1)
}

let active = 'rdf'

function guarded (name, cmd) {
  return {
    ...cmd,
    async run (context) {
      active = name
      try {
        return await cmd.run(context)
      } catch (error) {
        report(name, error)
      }
    },
  }
}

const main = defineCommand({
  meta: {
    name: 'rdf',
    version: pkg.version,
    description:
      'RDF CLI with `read` as the default source, N-Quads between transforms, and sink-selected output formats.',
  },
  subCommands: Object.fromEntries(Object.entries(commands).map(([name, cmd]) => [name, guarded(name, cmd)])),
})

export const command = main

// The root help also lists the external commands (rdf-<name> on PATH), each with
// the purpose from its own --help. A command without a working --help is left out
// and only counted; it stays runnable.
async function usage (cmd, parent) {
  await showUsage(cmd, parent)
  if (parent || cmd !== main) return
  const names = externalCommands(commands)
  const purposes = await Promise.all(names.map((name) => externalPurpose(findExternal(name))))
  const listed = names.map((name, i) => [name, purposes[i]]).filter(([, purpose]) => purpose)
  const hidden = names.length - listed.length
  const note = hidden ? `${hidden} other rdf-* on PATH not listed: no working --help.\n` : ''
  if (listed.length === 0) {
    if (note) console.log(note)
    return
  }
  const width = Math.max(...listed.map(([name]) => name.length))
  const lines = listed.map(([name, purpose]) => `  ${name.padStart(width)}    ${purpose}`)
  console.log(`EXTERNAL COMMANDS (rdf <name> runs rdf-<name> from PATH)\n\n${lines.join('\n')}\n\n${note}`)
}

export function run () {
  // A downstream command that exits early closes the pipe. That is not an
  // error of this process: stop quietly, as Unix tools do.
  process.stdout.on('error', (error) => {
    if (error.code === 'EPIPE') process.exit(0)
    throw error
  })
  // A stream error that no promise of the command awaits (e.g. a parse error
  // inside a pipe) goes to the same handler.
  process.on('uncaughtException', (error) => report(active, error))
  const invocation = resolveInvocation(process.argv.slice(2), commands)
  if (invocation.kind === 'external') runExternal(invocation.file, invocation.args)
  runMain(main, { showUsage: usage })
}
