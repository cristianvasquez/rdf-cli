import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { Store } from 'oxigraph'
import { ask, construct, queryForm, select } from '../src/transforms/sparql.js'

const BIN = new URL('../bin/rdf.js', import.meta.url).pathname
const SRC = new URL('../src/', import.meta.url).pathname
const LINE = '<urn:a> <urn:b> <urn:c> .\n'

function rdfCli (args, input = '') {
  return spawnSync(process.execPath, [BIN, ...args], { input, encoding: 'utf8' })
}

// One error line, "error: <command>: <message>", exit 1, nothing on stdout.
const cases = [
  ['select with an ASK query', ['select', 'ASK {}'], '', /^error: select: expected a SELECT query, got ASK\n$/],
  ['construct with a SELECT query', ['construct', 'SELECT * {?s ?p ?o}'], '', /^error: construct: expected a CONSTRUCT query, got SELECT\n$/],
  ['ask with a SELECT query', ['ask', 'SELECT * {?s ?p ?o}'], '', /^error: ask: expected an ASK query, got SELECT\n$/],
  ['select with a bad query', ['select', 'SELECT * {'], LINE, /^error: select: /],
  ['construct with a bad query', ['construct', 'CONSTRUCT {'], LINE, /^error: construct: /],
  ['select with a missing --query-file', ['select', '--query-file', '/nonexistent/q.rq'], LINE, /^error: select: ENOENT/],
  ['select on bad N-Quads', ['select', 'SELECT * {?s ?p ?o}'], 'bad\n', /^error: select: Unexpected "bad"/],
  ['construct on bad N-Quads', ['construct', 'CONSTRUCT WHERE {?s ?p ?o}'], 'bad\n', /^error: construct: Unexpected "bad"/],
  ['filter on bad N-Quads', ['filter', 'true'], 'bad\n', /^error: filter: Unexpected "bad"/],
  ['map on bad N-Quads', ['map', '-g', 'default'], 'bad\n', /^error: map: Unexpected "bad"/],
  ['read on stdin of unknown format', ['read'], '???\n', /^error: read: cannot detect stdin format; use --format\n$/],
]
for (const [name, args, input, stderr] of cases) {
  test(`cli error: ${name}`, () => {
    const result = rdfCli(args, input)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, stderr)
    assert.equal(result.stderr.trimEnd().split('\n').filter((l) => l.startsWith('    at ')).length, 0, result.stderr)
    assert.ok(result.stderr.startsWith('error: '), result.stderr)
  })
}

test('queryForm reads the form after the prologue', () => {
  assert.equal(queryForm('SELECT * {}'), 'SELECT')
  assert.equal(queryForm('# c\nPREFIX ex: <http://e/#x>\nBASE <http://b/>\nconstruct where {}'), 'CONSTRUCT')
  assert.equal(queryForm('DESCRIBE <urn:a>'), 'CONSTRUCT')
  assert.equal(queryForm('VERSION "1.2" ASK {}'), 'ASK')
  assert.equal(queryForm('SELEC'), null)
})

test('library select, construct and ask throw on another query form', () => {
  const store = new Store()
  assert.throws(() => select(store, 'ASK {}'), /expected a SELECT query, got ASK/)
  assert.throws(() => construct(store, 'SELECT * {?s ?p ?o}'), /expected a CONSTRUCT query, got SELECT/)
  assert.throws(() => construct(store, 'CONSTRUCT {'), /error at/)
  assert.throws(() => ask(store, 'CONSTRUCT WHERE {?s ?p ?o}'), /expected an ASK query, got CONSTRUCT/)
})

test('library code does not call process.exit', () => {
  const offenders = []
  for (const dir of ['sources', 'sinks', 'transforms', 'serializers', 'pipeline', 'browser']) {
    for (const file of readdirSync(join(SRC, dir))) {
      if (/process\.exit\(/.test(readFileSync(join(SRC, dir, file), 'utf8'))) offenders.push(`${dir}/${file}`)
    }
  }
  for (const file of ['formats.js', 'terms.js', 'utils.js', 'index.js']) {
    if (/process\.exit\(/.test(readFileSync(join(SRC, file), 'utf8'))) offenders.push(file)
  }
  assert.deepEqual(offenders, [])
})
