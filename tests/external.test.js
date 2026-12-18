import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import test from 'node:test'
import { purposeOf } from '../src/external.js'

// External commands: `rdf <name>` runs rdf-<name> from PATH.
const BIN = new URL('../bin/rdf.js', import.meta.url).pathname
const dir = mkdtempSync(join(tmpdir(), 'rdf-external-'))
const script = (name, body) => {
  const file = join(dir, name)
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
}
script('rdf-echo', 'printf "args:%s\\n" "$*"; cat; exit 3')
script('rdf-read', 'echo shadow; exit 9')
writeFileSync(join(dir, 'rdf-noexec'), '#!/bin/sh\n')
script('rdf-good', 'printf "usage: good < in > out\\n\\nTurns quads into tea. More text.\\n"')
script('rdf-slow', 'sleep 10 & sleep 10')

const env = { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` }
const rdf = (args, input = '') => spawnSync(process.execPath, [BIN, ...args], { env, input, encoding: 'utf8' })

test('external command gets the arguments, stdin, and gives its exit code', () => {
  const result = rdf(['echo', '--flag', 'x'], 'from stdin\n')
  assert.equal(result.stdout, 'args:--flag x\nfrom stdin\n')
  assert.equal(result.status, 3)
})

test('a built-in verb wins over rdf-<verb> on PATH', () => {
  const result = rdf(['read', '--format', 'nquads'], '<urn:a> <urn:b> <urn:c> .\n')
  assert.equal(result.status, 0)
  assert.equal(result.stdout, '<urn:a> <urn:b> <urn:c> .\n')
})

test('an unknown name with no rdf-<name> on PATH is an error', () => {
  const result = rdf(['noexec'])
  assert.equal(result.status, 1)
  assert.match(result.stderr + result.stdout, /Unknown command/)
})

test('rdf --help lists the external commands, not shadowed or non-executable ones', () => {
  const out = rdf(['--help']).stdout
  assert.match(out, /EXTERNAL COMMANDS/)
  const ext = out.slice(out.indexOf('EXTERNAL COMMANDS'))
  assert.match(ext, /good {4}Turns quads/)
  assert.doesNotMatch(ext, /^ +(read|noexec) {4}/m)
})

test('purposeOf takes the first sentence of the first line that is not usage', () => {
  assert.equal(purposeOf('usage: x < a\n\n  Does one thing. Then more.\nNext line.\n'), 'Does one thing.')
  assert.equal(purposeOf('\x1b[90mLaunch it (v1.0.0).\x1b[39m\n\nUSAGE x'), 'Launch it (v1.0.0).')
  assert.equal(purposeOf('No period here'), 'No period here')
  assert.equal(purposeOf('usage: only\n\n'), null)
  assert.equal(purposeOf(''), null)
})

test('rdf --help shows the purpose of an external command, and leaves out one without a working --help', () => {
  const start = Date.now()
  const out = rdf(['--help']).stdout
  assert.ok(Date.now() - start < 6000, 'rdf --help waited for rdf-slow')
  assert.match(out, /good {4}Turns quads into tea\.\n/)
  // rdf-echo exits 3 and rdf-slow times out: both are only counted.
  assert.doesNotMatch(out, /^ +(echo|slow) {4}/m)
  assert.match(out, /\d+ other rdf-\* on PATH not listed: no working --help\./)
})

test('an external command left out of the help still runs', () => {
  assert.match(rdf(['echo', 'x']).stdout, /args:x/)
})
