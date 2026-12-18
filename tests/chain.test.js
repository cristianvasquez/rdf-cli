// chainConstructs: the sequential CONSTRUCT pipeline (spec/manifest.hs).
// Step n+1 sees only the output of step n, so what crosses a step boundary is
// exactly what was CONSTRUCTed.
import assert from 'node:assert/strict'
import test from 'node:test'
import { Readable } from 'node:stream'
import rdf from 'rdf-ext'
import { chainConstructs } from '../src/transforms/sparql.js'

const ns = (s) => rdf.namedNode(`http://example.org/${s}`)
const RDF_FIRST = rdf.namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#first')
const RDF_REST = rdf.namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#rest')
const RDF_NIL = rdf.namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#nil')

async function collect (stream) {
  const quads = []
  for await (const q of stream) quads.push(q)
  return quads
}

test('chainConstructs runs its steps in order, each over the last output', async () => {
  const input = [rdf.quad(ns('a'), ns('one'), ns('b'))]
  const out = await collect(await chainConstructs([
    'CONSTRUCT { ?s <http://example.org/two> ?o } WHERE { ?s <http://example.org/one> ?o }',
    'CONSTRUCT { ?s <http://example.org/three> ?o } WHERE { ?s <http://example.org/two> ?o }',
  ], Readable.from(input, { objectMode: true })))

  assert.equal(out.length, 1)
  assert.ok(out[0].predicate.equals(ns('three')), 'the second step consumed the first step output')
})

test('a chain step sees ONLY the previous output, never the original input', async () => {
  // The first step drops `one` by not re-emitting it. If the steps shared a
  // feed, the second step would still find it.
  const input = [rdf.quad(ns('a'), ns('one'), ns('b'))]
  const out = await collect(await chainConstructs([
    'CONSTRUCT { ?s <http://example.org/two> ?o } WHERE { ?s <http://example.org/one> ?o }',
    'CONSTRUCT { ?s <http://example.org/kept> ?o } WHERE { ?s <http://example.org/one> ?o }',
  ], Readable.from(input, { objectMode: true })))

  assert.deepEqual(out, [], 'the original input is gone once a step declines to re-emit it')
})

test('a chain step keeps what it re-emits, which is how a derivation is used', async () => {
  const input = [rdf.quad(ns('a'), ns('one'), ns('b'))]
  const out = await collect(await chainConstructs([
    `CONSTRUCT { ?s ?p ?o . ?s <http://example.org/derived> "yes" }
     WHERE { ?s ?p ?o }`,
    `CONSTRUCT { ?s <http://example.org/used> ?d }
     WHERE { ?s <http://example.org/one> ?o . ?s <http://example.org/derived> ?d }`,
  ], Readable.from(input, { objectMode: true })))

  assert.equal(out.length, 1)
  assert.ok(out[0].predicate.equals(ns('used')))
  assert.equal(out[0].object.value, 'yes', 'step 2 joined the original data against step 1 derivation')
})

test('an empty chain is the identity', async () => {
  const input = [rdf.quad(ns('a'), ns('one'), ns('b'))]
  const out = await collect(await chainConstructs([], Readable.from(input, { objectMode: true })))
  assert.equal(out.length, 1)
  assert.ok(out[0].predicate.equals(ns('one')))
})

test('with listIndex, every chain step reads the index of its own input', async () => {
  const cell = (i) => rdf.namedNode(`urn:old:${i}`)
  const input = [
    rdf.quad(ns('s'), ns('items'), cell(0)),
    rdf.quad(cell(0), RDF_FIRST, ns('x')),
    rdf.quad(cell(0), RDF_REST, cell(1)),
    rdf.quad(cell(1), RDF_FIRST, ns('y')),
    rdf.quad(cell(1), RDF_REST, RDF_NIL),
  ]
  const out = await collect(await chainConstructs([
    // Step 1 renames the cells. Step 2 reads the index of the renamed cells,
    // and its ?s ?p ?o does not see the index graph.
    `CONSTRUCT { ?s2 ?p ?o2 } WHERE {
       ?s ?p ?o
       BIND(IRI(REPLACE(STR(?s), "^urn:old:", "urn:new:")) AS ?s2)
       BIND(IF(isIRI(?o), IRI(REPLACE(STR(?o), "^urn:old:", "urn:new:")), ?o) AS ?o2) }`,
    `CONSTRUCT { ?s ?p ?o . ?item <http://example.org/at> ?at }
     WHERE { { ?s ?p ?o } UNION {
       GRAPH <urn:rdf-cli:list#index> { ?cell <urn:rdf-cli:list#index> ?i }
       ?cell <http://www.w3.org/1999/02/22-rdf-syntax-ns#first> ?item
       BIND(CONCAT(STR(?cell), " ", STR(?i)) AS ?at) } }`,
  ], Readable.from(input, { objectMode: true }), { listIndex: true }))

  const at = out.filter((q) => q.predicate.equals(ns('at')))
    .map((q) => `${q.subject.value} ${q.object.value}`).sort()
  assert.deepEqual(at, ['http://example.org/x urn:new:0 0', 'http://example.org/y urn:new:1 1'])
  assert.equal(out.length, input.length + 2, 'the index quads are not emitted')
})

test('without listIndex, a chain step has no index graph', async () => {
  const input = [rdf.quad(rdf.blankNode('l0'), RDF_FIRST, ns('x')), rdf.quad(rdf.blankNode('l0'), RDF_REST, RDF_NIL)]
  const out = await collect(await chainConstructs([
    'CONSTRUCT { ?c <http://example.org/at> ?i } WHERE { GRAPH ?g { ?c ?p ?i } }',
  ], Readable.from(input, { objectMode: true })))
  assert.deepEqual(out, [])
})
