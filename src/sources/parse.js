import { createRequire } from 'node:module'
import formats from '@rdfjs/formats'
import { Lexer } from 'n3'
import rdf from 'rdf-ext'

const N3_TYPES = new Set(['text/turtle', 'application/trig', 'application/n-triples', 'application/n-quads', 'text/n3'])

// n3 reads "@prefix" and "@base" after a literal as a language tag, also
// after whitespace: 'VERSION "1.2"' followed by '@prefix' fails. The Turtle
// grammar reserves them as keywords. The lexer is the parser's default one
// (no format option: not line mode, not N3), with these two words excluded
// from language tags. The lexer regex has two forms: n3 2.7.12 anchors it
// (/^@(...)/i, called with exec on the remaining input); n3 2.13.12 makes it
// sticky (/@(...)/iy, called at a position). The override is derived from the
// installed regex and copies its flags: an anchored literal without the y flag
// matches only at position 0 in 2.13.12 and drops every tag.
const N3_VERSION = createRequire(import.meta.url)('n3/package.json').version
const KEYWORDS = '(?!(?:prefix|base)(?![a-z0-9-]))'

export function lexer () {
  const l = new Lexer({ lineMode: false, n3: false })
  const { source, flags } = l._langcode
  if (source.split('@(').length !== 2) {
    throw new Error(`n3 ${N3_VERSION}: unexpected language tag regex ${l._langcode}`)
  }
  l._langcode = new RegExp(source.replace('@(', `@${KEYWORDS}(`), flags)
  return l
}

// Parse RDF bytes into quads. Blank-node labels are kept as written: N3 would
// otherwise prefix them (b0_, b1_, ...) at every parse, so labels grow by one
// prefix per pipe stage. Scoping between files is readFromPaths' job.
// Anonymous blank nodes ([ ], lists) get n3-<n> labels, one counter per parse.
// The default factory gives b<n>, the same as an explicit _:b<n> in the same
// input, and the two nodes would merge. An explicit _:n3-<n> label still
// collides with an anonymous node.
export function parseQuads (mimeType, input, { baseIRI } = {}) {
  let count = 0
  const factory = Object.create(rdf)
  factory.blankNode = (name) => rdf.blankNode(name ?? `n3-${count++}`)
  const options = { blankNodePrefix: '', factory, baseIRI }
  if (N3_TYPES.has(mimeType)) options.lexer = lexer()
  return formats.parsers.import(mimeType, input, options)
}
