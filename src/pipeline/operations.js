import { Readable } from 'node:stream'
import {
  materialize as toStore,
  select as sparqlSelect,
  construct as sparqlConstruct,
  filterQuads,
  mapQuads,
  skolemize,
} from '../transforms/index.js'
import { getMaterializeStats } from '../transforms/sparql.js'
import { readFromGlob, readFromStdin } from '../sources/index.js'
import { toReadable } from '../sinks/index.js'
import { Value, expectValue, operation } from './core.js'

const asReadable = (value, op) => toReadable(expectValue(value, 'quads', op).stream)
const asStore = (value, op) => expectValue(value, 'store', op).store

// Each op's spec type (manifest.hs) is noted inline; the expectValue tag in
// the body is that type's runtime projection.

// --- Sources: Op () QuadStream ---
export const readPaths = (patterns, opts = {}) =>
  operation('read', () => ({
    value: Value.quads(Readable.from(readFromGlob(patterns, opts), { objectMode: true })),
  }))

export const readStdin = operation('read', async () => ({
  value: Value.quads(await readFromStdin()),
}))

// --- Materialization + SPARQL ---
// materialize: Op QuadStream Store; select: Op Store Results;
// construct: Op Store QuadStream
export const materialize = operation('materialize', async (env) => {
  const store = await toStore(asReadable(env.value, 'materialize'))
  return { value: Value.store(store), meta: getMaterializeStats(store) }
})

export const select = (query) =>
  operation('select', (env) => ({
    value: Value.bindings(sparqlSelect(asStore(env.value, 'select'), query)),
  }))

export const construct = (query) =>
  operation('construct', (env) => ({
    value: Value.quads(sparqlConstruct(asStore(env.value, 'construct'), query)),
  }))

// --- Streaming per-quad transforms: Op QuadStream QuadStream ---
export const filter = (expr) =>
  operation('filter', (env) => ({
    value: Value.quads(asReadable(env.value, 'filter').pipe(filterQuads(expr))),
  }))

// Without onMapError, a failed rewrite fails the stream: never silent.
export const map = (where, rewrite, onMapError) =>
  operation('map', (env) => ({
    value: Value.quads(asReadable(env.value, 'map').pipe(mapQuads(where, rewrite, onMapError))),
  }))

export const skolem = (baseIri) =>
  operation('skolem', (env) => ({
    value: Value.quads(asReadable(env.value, 'skolem').pipe(skolemize(baseIri))),
  }))
