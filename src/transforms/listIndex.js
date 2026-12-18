// Positions of RDF list cells (spec/manifest.hs: 'listIndex'). A query that
// needs the position of a cell counts it with `rdf:rest*` otherwise: cost
// quadratic in the list length, paid again at each site in each query. This
// is one linear pass, and the result is a separate named graph, so a
// default-graph pattern never sees it.
import rdf from 'rdf-ext'
import { rdf as rdfNs, xsd } from '../namespaces.js'

export const LIST_NS = 'urn:rdf-cli:list#'
export const LIST_INDEX_GRAPH = `${LIST_NS}index`

const RDF_FIRST = rdfNs.first.value
const RDF_REST = rdfNs.rest.value
const RDF_NIL = rdfNs.nil.value
const XSD_INTEGER = xsd.integer.value

const termKey = (term) => `${term.termType}:${term.value}`

// For each well-formed list, in LIST_INDEX_GRAPH:
//   ?cell list:head ?head ; list:index ?i .   (i from 0; the head is cell 0)
//   ?head list:length ?n .
// Well-formed: the head is no object of rdf:rest, each cell has exactly one
// rdf:first and one rdf:rest, the walk ends at rdf:nil, and no cell is
// reached twice (no cycle, no tail shared with another list). Any other list
// gets no triples: a position that is not unique is not stated.
export function listIndex (quads, factory = rdf) {
  const firsts = new Map()
  const rests = new Map()
  const restTargets = new Map()
  const count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1)
  for (const quad of quads) {
    if (quad.predicate.value === RDF_FIRST) count(firsts, termKey(quad.subject))
    else if (quad.predicate.value === RDF_REST) {
      const key = termKey(quad.subject)
      if (!rests.has(key)) rests.set(key, [])
      rests.get(key).push(quad)
      count(restTargets, termKey(quad.object))
    }
  }

  const graph = factory.namedNode(LIST_INDEX_GRAPH)
  const head = factory.namedNode(`${LIST_NS}head`)
  const index = factory.namedNode(`${LIST_NS}index`)
  const length = factory.namedNode(`${LIST_NS}length`)
  const integer = (n) => factory.literal(String(n), factory.namedNode(XSD_INTEGER))

  const out = []
  for (const [key, [first]] of rests) {
    if (restTargets.has(key)) continue
    const listHead = first.subject
    const cells = []
    const seen = new Set()
    let cell = listHead
    let wellFormed = true
    while (!(cell.termType === 'NamedNode' && cell.value === RDF_NIL)) {
      const cellKey = termKey(cell)
      const cellRests = rests.get(cellKey)
      if (seen.has(cellKey) || cell.termType === 'Literal' || firsts.get(cellKey) !== 1 ||
        cellRests?.length !== 1 || (cells.length > 0 && restTargets.get(cellKey) !== 1)) {
        wellFormed = false
        break
      }
      seen.add(cellKey)
      cells.push(cell)
      cell = cellRests[0].object
    }
    if (!wellFormed) continue
    cells.forEach((c, i) => {
      out.push(factory.quad(c, head, listHead, graph))
      out.push(factory.quad(c, index, integer(i), graph))
    })
    out.push(factory.quad(listHead, length, integer(cells.length), graph))
  }
  return out
}
