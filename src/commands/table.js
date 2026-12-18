import { defineCommand } from 'citty'
import { readResults, writeTable } from '../sinks/table.js'
import { fail } from './shared.js'

export default defineCommand({
  io: { stdin: 'JSONLinesBindings', stdout: 'ResultsDocument' },
  meta: {
    name: 'table',
    description: 'Serialize SPARQL results as CSV, TSV, or JSON.',
  },
  args: {
    format: {
      type: 'string',
      alias: 'f',
      description: 'Output format: csv (default), tsv, or json (SPARQL 1.1 results)',
      default: 'csv',
    },
  },
  async run ({ args }) {
    const format = (args.format || 'csv').toLowerCase()
    if (!['csv', 'tsv', 'json'].includes(format)) fail(`unsupported table format: ${args.format}`)
    try {
      await writeTable(await readResults(process.stdin), { format })
    } catch (error) {
      fail(error.message === 'no input'
        ? 'table: no input. The command before it gave no results (see its error above).'
        : `table: ${error.message}`)
    }
  },
})
