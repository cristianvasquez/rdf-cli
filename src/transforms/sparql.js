import { Store } from 'oxigraph'
import { Readable } from 'node:stream'
import rdf from 'rdf-ext'
import { decodeTerm, termInstance } from '../terms.js'
import { listIndex as indexLists } from './listIndex.js'

const MATERIALIZE_STATS = Symbol('rdf-cli.materialize.stats')

export function getMaterializeStats (store) {
  return store?.[MATERIALIZE_STATS] ?? {
    quadsIn: store?.size ?? 0,
    quadsOut: store?.size ?? 0,
    droppedIn: 0,
  }
}

// Drain a quad stream into an oxigraph store. This is the single materialization
// point: one store can then feed many query ops instead of each op re-draining.
export async function materialize (source) {
  const store = new Store()
  let quadsIn = 0
  let dropped = 0
  for await (const quad of source) {
    quadsIn++
    try {
      store.add(quad)
    } catch {
      dropped++
    }
  }
  if (dropped > 0) process.stderr.write(`warning: dropped ${dropped} quads\n`)
  Object.defineProperty(store, MATERIALIZE_STATS, {
    value: { quadsIn, quadsOut: store.size, droppedIn: dropped },
  })
  return store
}

// Copy a store back into an rdf-ext dataset (e.g. for a consumer that needs a
// dataset rather than a SPARQL store, such as the plugin rdf-validate). Terms
// are re-instantiated as rdf-ext terms.
export function storeToDataset (store) {
  const dataset = rdf.dataset()
  for (const quad of store.match()) {
    dataset.add(
      rdf.quad(
        termInstance(quad.subject),
        termInstance(quad.predicate),
        termInstance(quad.object),
        termInstance(quad.graph),
      ),
    )
  }
  return dataset
}

function * constructQuads (triples) {
  for (const triple of triples) {
    yield rdf.quad(
      termInstance(triple.subject),
      termInstance(triple.predicate),
      termInstance(triple.object),
      rdf.defaultGraph(),
    )
  }
}

function * selectBindings (bindings) {
  for (const binding of bindings) {
    yield Object.fromEntries(Object.entries(binding).map(([key, term]) => [key, decodeTerm(term)]))
  }
}

// The query form from the prologue: SELECT, CONSTRUCT (also DESCRIBE) or ASK.
// null when the text does not start like a query; the engine then reports the
// syntax error.
export function queryForm (query) {
  let rest = query
  for (;;) {
    rest = rest.replace(/^(?:\s+|#[^\n]*)+/, '')
    const decl = rest.match(/^(?:BASE\s*<[^>]*>|PREFIX\s+[^\s:]*:\s*<[^>]*>|VERSION\s+(?:"[^"]*"|'[^']*'))/i)
    if (!decl) break
    rest = rest.slice(decl[0].length)
  }
  const form = rest.match(/^(SELECT|CONSTRUCT|DESCRIBE|ASK)\b/i)?.[1].toUpperCase()
  return form === 'DESCRIBE' ? 'CONSTRUCT' : form ?? null
}

function checkForm (query, expected) {
  const form = queryForm(query)
  if (form && form !== expected) throw new Error(`expected ${expected === 'ASK' ? 'an' : 'a'} ${expected} query, got ${form}`)
}

// SPARQL CONSTRUCT over a materialized store. Output is graphless.
export function construct (store, query) {
  checkForm(query, 'CONSTRUCT')
  // Run the query now, so that a query error throws here, not in the stream.
  return Readable.from(constructQuads(store.query(query)), { objectMode: true })
}

// Use the engine's result head, including for SELECT * and zero solutions.
export function select (store, query) {
  checkForm(query, 'SELECT')
  const result = JSON.parse(store.query(query, { results_format: 'application/sparql-results+json' }))
  return { vars: result.head.vars, rows: selectBindings(result.results.bindings) }
}

// SPARQL ASK over a materialized store.
export function ask (store, query) {
  checkForm(query, 'ASK')
  const result = store.query(query)
  if (typeof result !== 'boolean') throw new Error('expected an ASK query')
  return result
}

// Sequential CONSTRUCT pipeline (spec/manifest.hs: 'chainConstructs') — the
// Kleisli-composition monoid. Order is
// significant and step n+1 sees ONLY step n's output, so a step that wants to
// keep something has to re-emit it. That is the whole boundary: what one step
// hands the next is exactly what it CONSTRUCTs, nothing implicit.
//
// The spec declared this unimplemented because the CLI already covers it by
// piping `rdf construct`. In-process there is no pipe, so the library needs
// it: it is what lets one derivation be computed once and then USED, instead
// of being repeated at every site that needs it.
//
// Each step gets a fresh store because a step's output replaces its input; an
// empty chain is the identity.
//
// Precondition: graphless input. Every step's WHERE runs against the default
// graph and `construct` emits graphless, so a named-graph quad would be
// dropped at the first step. A caller that has named data pipes `dropGraph`
// first. (The plugin rdf-claim gives each view a graphless working set.)
//
// With `listIndex`, each step's store also holds the list index of that
// step's input (listIndex.js), in its own named graph. A step emits only what
// it CONSTRUCTs, so the index never crosses a step boundary; each step reads
// an index of its own input, also after a step renamed list cells.
export async function chainConstructs (queries, quads, { listIndex = false } = {}) {
  let current = quads
  for (const query of queries) {
    const store = await materializeStep(current, { listIndex })
    current = construct(store, query)
  }
  return current
}

// One store for one query: the input, plus its list index on request.
async function materializeStep (quads, { listIndex = false } = {}) {
  if (!listIndex) return materialize(quads)
  const input = []
  for await (const quad of quads) input.push(quad)
  const store = await materialize(input)
  for (const quad of indexLists(input)) store.add(quad)
  return store
}
