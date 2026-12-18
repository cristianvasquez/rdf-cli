import { defineCommand } from 'citty'
import { readFromPaths } from '../sources/paths.js'
import { writeQuads } from '../sinks/quads.js'
import { readLines } from '../utils.js'
import { fail, formatArg, graphFromArg, inputFormat } from './shared.js'

export default defineCommand({
  io: { stdin: 'PathLines', stdout: 'NQuads' },
  meta: {
    name: 'from-paths',
    description:
      'Parse the files named on stdin, one path per line, into N-Quads. ' +
      'Each file is its own blank-node scope.',
  },
  args: {
    'graph-from': graphFromArg,
    format: formatArg,
  },
  async run ({ args }) {
    const graphFrom = args['graph-from']
    const format = inputFormat(args.format)
    if (graphFrom && graphFrom !== 'path') fail('--graph-from only supports "path"')

    let failed = false
    await writeQuads(
      readFromPaths(readLines(process.stdin), {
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
