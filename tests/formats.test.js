import assert from 'node:assert/strict'
import test from 'node:test'
import { detectFormat, guessMimeType } from '../src/formats.js'

test('guessMimeType: the extensions of the readme', () => {
  const cases = {
    'a.ttl': 'text/turtle',
    'a.turtle': 'text/turtle',
    'a.trig': 'application/trig',
    'a.nq': 'application/n-quads',
    'a.nt': 'application/n-triples',
    'a.n3': 'text/n3',
    'a.jsonld': 'application/ld+json',
    'a.json': 'application/ld+json',
    'a.rdf': 'application/rdf+xml',
    'a.xml': 'application/rdf+xml',
    'a.owl': 'application/rdf+xml',
  }
  for (const [path, mimeType] of Object.entries(cases)) assert.equal(guessMimeType(path), mimeType, path)
  assert.equal(guessMimeType('a.txt'), null)
})

test('detectFormat: content of each format', () => {
  assert.equal(detectFormat('@prefix ex: <http://e/> .'), 'text/turtle')
  assert.equal(detectFormat('{"@id": "urn:a"}'), 'application/ld+json')
  assert.equal(detectFormat('<?xml version="1.0"?><rdf:RDF/>'), 'application/rdf+xml')
  assert.equal(detectFormat('<urn:g> { <urn:a> <urn:b> <urn:c> . }'), 'application/trig')
  assert.equal(detectFormat('<urn:a> <urn:b> <urn:c> <urn:g> .'), 'application/n-quads')
  assert.equal(detectFormat('<urn:a> <urn:b> "x"@en--ltr .'), 'application/n-triples')
  assert.equal(detectFormat('???'), null)
})
