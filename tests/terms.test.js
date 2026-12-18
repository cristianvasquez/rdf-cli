import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { Store } from 'oxigraph'
import rdf from 'rdf-ext'
import { decodeTerm, encodeTerm, termInstance } from '../src/terms.js'
import { construct, select } from '../src/transforms/sparql.js'
import { filterQuads, mapQuads } from '../src/transforms/quadExpr.js'
import { Readable } from 'node:stream'

const BIN = new URL('../bin/rdf.js', import.meta.url).pathname
const LINE = '<urn:a> <urn:b> "x"@en--ltr .\n'

function rdfCli (args, input = '') {
  return spawnSync(process.execPath, [BIN, ...args], { input, encoding: 'utf8' })
}

async function collect (stream) {
  const quads = []
  for await (const quad of stream) quads.push(quad)
  return quads
}

function directional () {
  return rdf.literal('x', { language: 'en', direction: 'ltr' })
}

test('termInstance keeps the direction of an oxigraph literal', () => {
  const store = new Store()
  store.load(LINE, { format: 'application/n-quads' })
  const [quad] = store.match()
  const term = termInstance(quad.object)
  assert.equal(term.language, 'en')
  assert.equal(term.direction, 'ltr')
  assert.ok(term.equals(directional()))
})

test('encodeTerm and decodeTerm keep the direction', () => {
  const json = encodeTerm(directional())
  assert.deepEqual(json, { type: 'literal', value: 'x', 'xml:lang': 'en', 'its:dir': 'ltr' })
  assert.ok(decodeTerm(json).equals(directional()))
  const triple = rdf.quad(rdf.namedNode('urn:a'), rdf.namedNode('urn:b'), directional())
  assert.ok(decodeTerm(encodeTerm(triple)).object.equals(directional()))
})

test('library construct, select, filter and map keep the direction', async () => {
  const store = new Store()
  store.load(LINE, { format: 'application/n-quads' })
  const [constructed] = await collect(construct(store, 'CONSTRUCT WHERE { ?s ?p ?o }'))
  assert.equal(constructed.object.direction, 'ltr')
  const [row] = await collect(select(store, 'SELECT ?o { ?s ?p ?o }').rows)
  assert.equal(row.o.direction, 'ltr')
  const input = () => Readable.from([rdf.quad(rdf.namedNode('urn:a'), rdf.namedNode('urn:b'), directional())])
  const [filtered] = await collect(input().pipe(filterQuads('true')))
  assert.equal(filtered.object.direction, 'ltr')
  const [mapped] = await collect(input().pipe(mapQuads('true', { graph: '<urn:g>' })))
  assert.equal(mapped.object.direction, 'ltr')
})

for (const [name, args] of [
  ['construct', ['construct', 'CONSTRUCT WHERE {?s ?p ?o}']],
  ['filter', ['filter', 'true']],
  ['map', ['map', '-g', '<urn:g>']],
]) {
  test(`rdf ${name} keeps "x"@en--ltr`, () => {
    const result = rdfCli(args, LINE)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /"x"@en--ltr/)
  })
}

test('rdf select | rdf table -f tsv keeps the direction', () => {
  const bindings = rdfCli(['select', 'SELECT ?o {?s ?p ?o}'], LINE)
  assert.match(bindings.stdout, /"its:dir":"ltr"/)
  const table = rdfCli(['table', '-f', 'tsv'], bindings.stdout)
  assert.equal(table.stdout, '?o\n"x"@en--ltr\n')
})
