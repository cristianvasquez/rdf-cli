import { defineCommand } from 'citty'
import { endpointSelect } from '../sources/http.js'
import { writeBindings } from '../sinks/bindings.js'
import { httpArgs, httpOpts, queryArgs, readQuery } from './shared.js'

export default defineCommand({
  io: { stdin: 'Nil', stdout: 'JSONLinesBindings' },
  meta: {
    name: 'endpoint-select',
    description:
      'Run a remote SPARQL SELECT and emit SPARQL JSON results as a head line followed by binding lines. ' +
      'Stdin is not read. ' +
      'A server can advertise the endpoint of a resource with void:sparqlEndpoint (http://rdfs.org/ns/void#sparqlEndpoint) ' +
      'in a Link header or in the resource description. ' +
      'Example: rdf endpoint-select https://example.org/sparql \'SELECT ?s ?p ?o WHERE { ?s ?p ?o } LIMIT 3\'.',
  },
  args: {
    endpoint: { type: 'positional', description: 'SPARQL endpoint URL', required: true },
    ...queryArgs('SELECT'),
    ...httpArgs,
  },
  async run ({ args, rawArgs, cmd }) {
    const query = await readQuery(args)
    const http = httpOpts(args, rawArgs, cmd.args)
    await writeBindings(await endpointSelect(args.endpoint, query, http))
  },
})
