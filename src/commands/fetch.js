import { defineCommand } from 'citty'
import { fetchIris } from '../sources/http.js'
import { writeQuads } from '../sinks/quads.js'
import { readLines } from '../utils.js'
import { fail, httpArgs, httpOpts } from './shared.js'

export default defineCommand({
  io: { stdin: 'IriLines', stdout: 'NQuads' },
  meta: {
    name: 'fetch',
    description:
      'Dereference IRIs into N-Quads. ' +
      'With IRI arguments, each argument is fetched. ' +
      'With no arguments, the IRIs are read from stdin, one per line. ' +
      'The request prefers the descriptions of the members of a container (Prefer: oa:PreferContainedDescriptions). ' +
      'The parser comes from the response Content-Type. ' +
      'Each response is its own blank-node scope.',
  },
  args: {
    'graph-from': {
      type: 'string',
      description: 'Assign graph identity to graphless responses: iri (the requested IRI)',
    },
    ...httpArgs,
  },
  async run ({ args, rawArgs, cmd }) {
    const iris = args._ || []
    const graphFrom = args['graph-from']
    if (graphFrom && graphFrom !== 'iri') fail('--graph-from only supports "iri"')

    let failed = false
    await writeQuads(
      fetchIris(iris.length > 0 ? iris : readLines(process.stdin), {
        graphFrom,
        http: httpOpts(args, rawArgs, cmd.args),
        onError: (iri, error) => {
          failed = true
          process.stderr.write(`error: ${iri}: ${error.message}\n`)
        },
      }),
    )

    if (failed) process.exitCode = 1
  },
})
