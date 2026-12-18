import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { Readable } from 'node:stream'
import { Lexer } from 'n3'
import { lexer, parseQuads } from '../src/sources/parse.js'
import { readFromGlob, readFromPaths, streamFileQuads } from '../src/sources/paths.js'

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url))

async function collect (source) {
  const quads = []
  for await (const quad of source) quads.push(quad)
  return quads
}

// --- streamFileQuads ---

test('streamFileQuads parses a Turtle file into quads', async () => {
  const quads = await collect(streamFileQuads(`${FIXTURES}/person-valid.ttl`))
  assert.equal(quads.length, 3)
  assert.ok(quads.some((q) => q.subject.value === 'http://example.org/alice'))
})

test('streamFileQuads throws synchronously for unknown file extension', () => {
  assert.throws(
    () => streamFileQuads(`${FIXTURES}/data.unknownext`),
    /unknown format/,
  )
})

// --- readFromGlob ---

test('readFromGlob yields quads from a single file', async () => {
  const quads = await collect(readFromGlob([`${FIXTURES}/person-valid.ttl`]))
  assert.ok(quads.length > 0)
  assert.ok(quads.some((q) => q.subject.value === 'http://example.org/alice'))
})

test('readFromGlob merges quads from multiple files', async () => {
  const quads = await collect(
    readFromGlob([`${FIXTURES}/person-valid.ttl`, `${FIXTURES}/person-invalid.ttl`]),
  )
  assert.ok(quads.length > 3)
})

test('readFromGlob assigns file path as named graph when graphFrom=path', async () => {
  const quads = await collect(
    readFromGlob([`${FIXTURES}/person-valid.ttl`], { graphFrom: 'path' }),
  )
  assert.ok(quads.length > 0)
  assert.ok(quads.every((q) => q.graph.termType === 'NamedNode'))
  assert.ok(quads.some((q) => q.graph.value.includes('person-valid.ttl')))
})

test('readFromGlob leaves existing named graphs untouched when graphFrom=path', async () => {
  const quads = await collect(
    readFromGlob([`${FIXTURES}/person-valid.ttl`], { graphFrom: 'path' }),
  )
  const graphValues = [...new Set(quads.map((q) => q.graph.value))]
  assert.equal(graphValues.length, 1)
  assert.ok(graphValues[0].includes('person-valid.ttl'))
})

test('readFromGlob yields nothing for an unmatched glob', async () => {
  const quads = await collect(readFromGlob([`${FIXTURES}/*.noquads`]))
  assert.equal(quads.length, 0)
})

test('readFromGlob calls onError for a file that fails to parse', async () => {
  const errors = []
  const quads = await collect(
    readFromGlob(
      [`${FIXTURES}/person-valid.ttl`, `${FIXTURES}/../../examples/data/with-errors/alice-cat.md`],
      {
        onError: (file, err) => errors.push({ file, err }),
      },
    ),
  )
  assert.equal(quads.length, 3)
  assert.equal(errors.length, 1)
  assert.match(String(errors[0].err), /unknown format/)
})

test('readFromPaths yields quads from stdin-supplied file paths', async () => {
  const quads = await collect(
    readFromPaths([`${FIXTURES}/person-valid.ttl`, `${FIXTURES}/person-invalid.ttl`]),
  )
  assert.ok(quads.length > 3)
})

// --- blank-node scope ---

test('readFromPaths gives each file its own blank-node scope, for every format', async () => {
  const { mkdtemp, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(`${tmpdir()}/rdf-cli-`)
  await writeFile(`${dir}/a.ttl`, '_:a <http://ex/p> "1" .\n')
  await writeFile(`${dir}/b.jsonld`, '{"@id":"_:a","http://ex/p":"2"}')
  await writeFile(`${dir}/c.jsonld`, '{"@id":"_:a","http://ex/p":"3"}')
  const quads = await collect(readFromPaths([`${dir}/a.ttl`, `${dir}/b.jsonld`, `${dir}/c.jsonld`]))
  const labels = new Set(quads.map((q) => q.subject.value))
  assert.equal(labels.size, 3)
})

test('readFromPaths applies a forced format to every file', async () => {
  const { mkdtemp, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(`${tmpdir()}/rdf-cli-`)
  await writeFile(`${dir}/data.txt`, '<http://ex/s> <http://ex/p> <http://ex/o> .\n')
  const quads = await collect(readFromPaths([`${dir}/data.txt`], { format: 'text/turtle' }))
  assert.equal(quads.length, 1)
})

// --- parseQuads: language tags ---

test('parseQuads keeps language tags and reads @prefix after a literal as a keyword', async () => {
  const input = [
    '<http://e/a> <http://e/p> "x"@en .',
    '<http://e/a> <http://e/p> "y"@en-GB .',
    '<http://e/a> <http://e/v> "1.2" .',
    '@prefix ex: <http://e/> .',
    'ex:b ex:p ex:c .',
    '',
  ].join('\n')
  const quads = await collect(parseQuads('text/turtle', Readable.from([input])))
  assert.deepEqual(
    quads.map((q) => [q.subject.value, q.predicate.value, q.object.value, q.object.language ?? '']),
    [
      ['http://e/a', 'http://e/p', 'x', 'en'],
      ['http://e/a', 'http://e/p', 'y', 'en-GB'],
      ['http://e/a', 'http://e/v', '1.2', ''],
      ['http://e/b', 'http://e/p', 'http://e/c', ''],
    ],
  )
})

test('lexer override has the same flags as the n3 lexer regex', () => {
  const own = new Lexer({ lineMode: false, n3: false })._langcode
  assert.equal(lexer()._langcode.flags, own.flags)
})
