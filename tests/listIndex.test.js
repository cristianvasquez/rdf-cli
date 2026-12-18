import assert from 'node:assert/strict'
import test from 'node:test'
import rdf from 'rdf-ext'
import { listIndex, LIST_INDEX_GRAPH, LIST_NS } from '../src/transforms/listIndex.js'

const ex = (s) => rdf.namedNode(`http://example.org/${s}`)
const b = (s) => rdf.blankNode(s)
const FIRST = rdf.namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#first')
const REST = rdf.namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#rest')
const NIL = rdf.namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#nil')

/** Cells c0..c(n-1) with items, ending at `end` (rdf:nil by default). */
function list (prefix, items, end = NIL) {
  return items.flatMap((item, i) => [
    rdf.quad(b(`${prefix}${i}`), FIRST, item),
    rdf.quad(b(`${prefix}${i}`), REST, i === items.length - 1 ? end : b(`${prefix}${i + 1}`)),
  ])
}

/** The index as "cell head index" rows and "head length" rows, sorted. */
function rows (quads) {
  const by = new Map()
  for (const q of quads) {
    assert.equal(q.graph.value, LIST_INDEX_GRAPH, 'every index quad is in the index graph')
    const key = q.subject.value
    if (!by.has(key)) by.set(key, {})
    by.get(key)[q.predicate.value.slice(LIST_NS.length)] = q.object.value
  }
  return [...by].map(([s, v]) => [s, v.head, v.index, v.length].filter(Boolean).join(' ')).sort()
}

test('a well-formed list gives head, index from 0 and length', () => {
  const quads = [rdf.quad(ex('s'), ex('p'), b('a0')), ...list('a', [ex('x'), ex('y'), ex('z')])]
  assert.deepEqual(rows(listIndex(quads)), ['a0 a0 0 3', 'a1 a0 1', 'a2 a0 2'])
})

test('a repeated item has one index per cell', () => {
  assert.deepEqual(rows(listIndex(list('a', [ex('x'), ex('y'), ex('x')]))), ['a0 a0 0 3', 'a1 a0 1', 'a2 a0 2'])
})

test('a list in a list item is indexed on its own', () => {
  const quads = [...list('a', [b('i0'), ex('y')]), ...list('i', [ex('x')])]
  assert.deepEqual(rows(listIndex(quads)), ['a0 a0 0 2', 'a1 a0 1', 'i0 i0 0 1'])
})

test('a list without its end, a cyclic list and a shared tail get no index', () => {
  const open = list('o', [ex('x'), ex('y')], b('missing'))
  const cyclic = [...list('c', [ex('x'), ex('y')], b('c0'))]
  const shared = [...list('s', [ex('x'), ex('y')]), rdf.quad(b('t0'), FIRST, ex('w')), rdf.quad(b('t0'), REST, b('s1'))]
  assert.deepEqual(listIndex([...open, ...cyclic, ...shared]), [])
})

test('a cell with two rdf:first gives no index for its list', () => {
  const quads = [...list('a', [ex('x'), ex('y')]), rdf.quad(b('a1'), FIRST, ex('z'))]
  assert.deepEqual(listIndex(quads), [])
})

test('an IRI cell is indexed like a blank node cell', () => {
  const quads = [rdf.quad(ex('l'), FIRST, ex('x')), rdf.quad(ex('l'), REST, NIL)]
  assert.deepEqual(rows(listIndex(quads)), ['http://example.org/l http://example.org/l 0 1'])
})
