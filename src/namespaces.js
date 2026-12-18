// The vocabulary namespaces of the Node code, each defined once. The factory is
// rdf-ext, the data factory of the rest of the code; where a string is needed,
// use the `.value` of a term.
import namespace from '@rdfjs/namespace'
import factory from 'rdf-ext'

const ns = (base) => namespace(base, { factory })

export const rdf = ns('http://www.w3.org/1999/02/22-rdf-syntax-ns#')
export const rdfs = ns('http://www.w3.org/2000/01/rdf-schema#')
export const xsd = ns('http://www.w3.org/2001/XMLSchema#')
export const prov = ns('http://www.w3.org/ns/prov#')
export const oa = ns('http://www.w3.org/ns/oa#')
export const cliProv = ns('urn:rdf-cli:prov#')
