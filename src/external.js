// External commands, as in git: `rdf <name> args` runs `rdf-<name>` from PATH when
// <name> is not a built-in verb. See resolveInvocation in spec/manifest.hs.
import { spawn, spawnSync } from 'node:child_process'
import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import { constants as osConstants } from 'node:os'
import { delimiter, join } from 'node:path'

const PREFIX = 'rdf-'
const NAME = /^[a-z0-9][a-z0-9._-]*$/i

const pathDirs = (env) => (env.PATH ?? '').split(delimiter).filter(Boolean)

function isExecutable (file) {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

export function findExternal (name, env = process.env) {
  if (!NAME.test(name)) return null
  for (const dir of pathDirs(env)) {
    const file = join(dir, PREFIX + name)
    if (isExecutable(file)) return file
  }
  return null
}

export function resolveInvocation (argv, builtins, env = process.env) {
  const [name, ...args] = argv
  if (!name || name in builtins) return { kind: 'builtin', argv }
  const file = findExternal(name, env)
  return file ? { kind: 'external', file, args } : { kind: 'builtin', argv }
}

export function externalCommands (builtins = {}, env = process.env) {
  const names = new Set()
  for (const dir of pathDirs(env)) {
    let entries
    try {
      entries = readdirSync(dir)
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.startsWith(PREFIX)) continue
      const name = entry.slice(PREFIX.length)
      if (NAME.test(name) && !(name in builtins) && isExecutable(join(dir, entry))) names.add(name)
    }
  }
  return [...names].sort()
}

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g // eslint-disable-line no-control-regex
const USAGE = /^usage\b/i

// The first sentence of the first non-empty line that is not a usage line.
export function purposeOf (help) {
  const line = String(help).replace(ANSI, '').split('\n').map((l) => l.trim())
    .find((l) => l && !USAGE.test(l))
  if (!line) return null
  return line.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? line
}

// Runs `<file> --help` with stdin closed; null on failure, non-zero exit, or timeout.
// The child runs in its own process group, so a timeout also kills its children.
export function externalPurpose (file, { timeout = 2000, env = process.env } = {}) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(file, ['--help'], {
        stdio: ['ignore', 'pipe', 'ignore'],
        detached: true,
        env: { ...env, NO_COLOR: '1' },
      })
    } catch {
      resolve(null)
      return
    }
    let out = ''
    const done = (value) => {
      clearTimeout(timer)
      child.stdout.destroy()
      resolve(value)
    }
    const timer = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL') } catch {}
      done(null)
    }, timeout)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { out += chunk })
    child.on('error', () => done(null))
    child.on('exit', (code) => {
      // stdout can still hold data after exit: wait for its end, bounded by the timer.
      if (code !== 0) return done(null)
      if (child.stdout.readableEnded) return done(purposeOf(out))
      child.stdout.on('end', () => done(purposeOf(out)))
    })
    child.unref()
  })
}

export function runExternal (file, args) {
  const result = spawnSync(file, args, { stdio: 'inherit' })
  if (result.error) {
    process.stderr.write(`error: rdf: ${file}: ${result.error.message}\n`)
    process.exit(1)
  }
  if (result.signal) process.exit(128 + (osConstants.signals[result.signal] ?? 0))
  process.exit(result.status ?? 1)
}
