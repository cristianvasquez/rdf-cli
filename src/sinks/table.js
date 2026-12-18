import { xsd } from '../namespaces.js'
import { decodeTerm } from '../terms.js'
import { readLines } from '../utils.js'
import { bindingToJSONL } from './bindings.js'

function csvEscape (value) {
  return /[,"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

// Decode the wire at the command boundary; the sink consumes Results.
export async function readResults (stream) {
  const lines = readLines(stream)[Symbol.asyncIterator]()
  const first = await lines.next()
  if (first.done) throw new Error('no input')
  let head
  try { head = JSON.parse(first.value).head } catch { head = null }
  if (!Array.isArray(head?.vars) || !head.vars.every((v) => typeof v === 'string')) {
    throw new Error('expected a head record with vars on the first line')
  }
  async function * rows () {
    let n = 1
    for await (const line of { [Symbol.asyncIterator]: () => lines }) {
      n++
      let row
      try { row = JSON.parse(line) } catch { throw new Error(`line ${n}: not a JSON object`) }
      yield Object.fromEntries(Object.entries(row).map(([key, term]) => [key, decodeTerm(term)]))
    }
  }
  return { vars: head.vars, rows: rows() }
}

function iri (value) {
  return `<${value.replace(/[<>"{}|^`\\\u0000-\u0020]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}>`
}

function tsvTerm (term) {
  if (term.termType === 'NamedNode') return iri(term.value)
  if (term.termType === 'BlankNode') return `_:${term.value}`
  if (term.termType === 'Quad') return `<<( ${tsvTerm(term.subject)} ${tsvTerm(term.predicate)} ${tsvTerm(term.object)} )>>`
  const lexical = JSON.stringify(term.value)
  if (term.language) return `${lexical}@${term.language}${term.direction ? `--${term.direction}` : ''}`
  if (term.datatype.value !== xsd.string.value) return `${lexical}^^${iri(term.datatype.value)}`
  return lexical
}

export async function writeTable ({ vars, rows }, { format = 'csv', out = process.stdout } = {}) {
  if (!['csv', 'tsv', 'json'].includes(format)) throw new Error(`unsupported table format: ${format}`)
  if (format === 'json') {
    out.write(`${JSON.stringify({ head: { vars } }).slice(0, -1)},"results":{"bindings":[`)
    let separator = ''
    for await (const row of rows) {
      out.write(separator + bindingToJSONL(row).trimEnd())
      separator = ','
    }
    out.write(']}}\n')
    return
  }
  const delimiter = format === 'csv' ? ',' : '\t'
  out.write(`${vars.map((v) => format === 'csv' ? csvEscape(v) : `?${v}`).join(delimiter)}\n`)
  for await (const row of rows) {
    const cells = vars.map((v) => {
      const term = Object.hasOwn(row, v) ? row[v] : null
      if (!term) return ''
      if (format === 'tsv') return tsvTerm(term)
      if (term.termType === 'Quad') return csvEscape(tsvTerm(term))
      return csvEscape(term.termType === 'BlankNode' ? `_:${term.value}` : term.value)
    })
    out.write(`${cells.join(delimiter)}\n`)
  }
}
