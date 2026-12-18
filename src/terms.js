import rdf from 'rdf-ext'

// One place for term conversions: any RDF/JS term (oxigraph, n3) → rdf-ext,
// and rdf-ext ↔ SPARQL JSON results (SPARQL 1.2: "its:dir", "triple").
// A literal keeps its base direction in every conversion.

function literal (value, language, direction, datatype) {
  if (direction) return rdf.literal(value, { language, direction })
  return rdf.literal(value, language || datatype)
}

// Any RDF/JS term → rdf-ext term. Triple terms are converted recursively.
export function termInstance (term) {
  switch (term.termType) {
    case 'NamedNode': return rdf.namedNode(term.value)
    case 'BlankNode': return rdf.blankNode(term.value)
    case 'Literal': return literal(term.value, term.language, term.direction, term.datatype && rdf.namedNode(term.datatype.value))
    case 'DefaultGraph': return rdf.defaultGraph()
    case 'Variable': return rdf.variable(term.value)
    case 'Quad': return rdf.quad(termInstance(term.subject), termInstance(term.predicate), termInstance(term.object), termInstance(term.graph))
    default: throw new Error(`unsupported term type: ${term.termType}`)
  }
}

// SPARQL JSON result term → rdf-ext term.
export function decodeTerm (term) {
  if (term.type === 'uri') return rdf.namedNode(term.value)
  if (term.type === 'bnode') return rdf.blankNode(term.value)
  if (term.type === 'literal' || term.type === 'typed-literal') {
    return literal(term.value, term['xml:lang'], term['its:dir'], term.datatype && rdf.namedNode(term.datatype))
  }
  if (term.type === 'triple' && term.value) {
    return rdf.quad(decodeTerm(term.value.subject), decodeTerm(term.value.predicate), decodeTerm(term.value.object))
  }
  throw new Error(`unsupported SPARQL result term type: ${term.type}`)
}

// RDF/JS term → SPARQL JSON result term.
export function encodeTerm (term) {
  if (term.termType === 'NamedNode') return { type: 'uri', value: term.value }
  if (term.termType === 'BlankNode') return { type: 'bnode', value: term.value }
  if (term.termType === 'Literal') {
    const result = { type: 'literal', value: term.value }
    if (term.language) {
      result['xml:lang'] = term.language
      if (term.direction) result['its:dir'] = term.direction
    } else if (term.datatype) result.datatype = term.datatype.value
    return result
  }
  if (term.termType === 'Quad') {
    return { type: 'triple', value: { subject: encodeTerm(term.subject), predicate: encodeTerm(term.predicate), object: encodeTerm(term.object) } }
  }
  throw new Error(`unsupported SPARQL result term: ${term.termType}`)
}
