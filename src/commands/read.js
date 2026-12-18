import { defineCommand } from 'citty'
import { readFromGlob } from '../sources/paths.js'
import { writeQuads } from '../sinks/quads.js'
import { readFromStdin } from '../sources/stdin.js'
import { fail, formatArg, graphFromArg, inputFormat } from './shared.js'

export default defineCommand({
  io: { stdin: 'RDF', stdout: 'NQuads' },
  meta: {
    name: 'read',
    description:
      'Parse RDF files or stdin into N-Quads. ' +
      'With path arguments, each path or glob is expanded and parsed. ' +
      'With no arguments, serialized RDF is read from stdin and auto-detected. ' +
      'Each file is its own blank-node scope.',
  },
  args: {
    'graph-from': graphFromArg,
    format: formatArg,
  },
  async run ({ args }) {
    const patterns = args._ || []
    const graphFrom = args['graph-from']
    const format = inputFormat(args.format)
    if (graphFrom && graphFrom !== 'path') fail('--graph-from only supports "path"')

    if (patterns.length === 0) {
      if (graphFrom) fail('--graph-from path is only supported for file inputs')
      await writeQuads(await readFromStdin(format))
      return
    }

    let failed = false
    await writeQuads(
      readFromGlob(patterns, {
        graphFrom,
        format,
        onError: (file, error) => {
          failed = true
          process.stderr.write(`error: ${file}: ${error}\n`)
        },
      }),
    )

    if (failed) process.exitCode = 1
  },
})
