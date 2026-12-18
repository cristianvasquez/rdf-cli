import { defineCommand } from 'citty'
import { endpointConstruct } from '../sources/http.js'
import { writeQuads } from '../sinks/quads.js'
import { httpArgs, httpOpts, queryArgs, readQuery } from './shared.js'

export default defineCommand({
  io: { stdin: 'Nil', stdout: 'NQuads' },
  meta: {
    name: 'endpoint-construct',
    description:
      'Run a SPARQL CONSTRUCT or DESCRIBE on a remote endpoint and emit its triples, graphless. ' +
      'Stdin is not read. To assign a named graph to the output, pipe through map -g. ' +
      'A server can advertise the endpoint of a resource with void:sparqlEndpoint (http://rdfs.org/ns/void#sparqlEndpoint) ' +
      'in a Link header or in the resource description. ' +
      'Example: rdf endpoint-construct https://example.org/sparql \'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o } LIMIT 10\'.',
  },
  args: {
    endpoint: { type: 'positional', description: 'SPARQL endpoint URL', required: true },
    ...queryArgs('CONSTRUCT or DESCRIBE'),
    ...httpArgs,
  },
  async run ({ args, rawArgs, cmd }) {
    const query = await readQuery(args)
    const http = httpOpts(args, rawArgs, cmd.args)
    await writeQuads(endpointConstruct(args.endpoint, query, http))
  },
})
