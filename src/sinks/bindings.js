import { encodeTerm } from '../terms.js'

export function bindingToJSONL (row) {
  return `${JSON.stringify(Object.fromEntries(Object.entries(row).filter(([, value]) => value != null).
    map(([key, value]) => [key, encodeTerm(value)])))}\n`
}

export async function writeBindings ({ vars, rows }, { out = process.stdout } = {}) {
  out.write(`${JSON.stringify({ head: { vars } })}\n`)
  for await (const row of rows) {
    out.write(bindingToJSONL(row))
  }
}
