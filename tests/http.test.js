import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test, { after, before } from 'node:test'
import { Store } from 'oxigraph'
import { endpointConstruct, endpointSelect, fetchIri, fetchIris } from '../src/sources/http.js'

const CLI = fileURLToPath(new URL('../bin/rdf.js', import.meta.url))

const DOC = `@prefix ex: <http://example.org/> .
<#me> ex:knows [ ex:name "Bob" ] .
`

const store = new Store()
store.load(`
<http://example.org/alice> <http://example.org/name> "Alice" .
<http://example.org/bob> <http://example.org/name> "Bob" .
`, { format: 'nt' })

const HEAD_LAST_ROWS = 2000
let resetDone
let badFirstClosed

let server
let base

async function sparql (request, response) {
  let query = new URL(request.url, base).searchParams.get('query')
  if (!query) {
    let body = ''
    for await (const chunk of request) body += chunk
    query = new URLSearchParams(body).get('query')
  }
  if (/^\s*SELECT/i.test(query)) {
    response.writeHead(200, { 'content-type': 'application/sparql-results+json' })
    response.end(store.query(query, { results_format: 'json' }))
  } else if (request.headers.accept?.startsWith('application/n-quads')) {
    response.writeHead(200, { 'content-type': 'application/n-quads' })
    response.end(store.query(query, { results_format: 'nq' }))
  } else {
    response.writeHead(200, { 'content-type': 'text/turtle' })
    response.end(store.query(query, { results_format: 'nt' }))
  }
}

before(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url, base).pathname
    if (path === '/doc') {
      response.writeHead(200, { 'content-type': 'text/turtle; charset=utf-8' })
      response.end(DOC)
    } else if (path === '/moved') {
      response.writeHead(302, { location: '/doc' })
      response.end()
    } else if (path === '/graphs') {
      response.writeHead(200, { 'content-type': 'application/n-quads' })
      response.end('<http://example.org/a> <http://example.org/p> "x" <http://example.org/g> .\n')
    } else if (path === '/plain') {
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end('hello')
    } else if (path === '/headers') {
      response.writeHead(200, { 'content-type': 'text/turtle' })
      response.end(`<http://example.org/r> <http://example.org/accept> ${JSON.stringify(request.headers.accept ?? '')} ;
  <http://example.org/prefer> ${JSON.stringify(request.headers.prefer ?? '')} .\n`)
    } else if (path === '/auth') {
      response.writeHead(request.headers.authorization === 'Bearer t' ? 200 : 401, { 'content-type': 'text/turtle' })
      response.end(DOC)
    } else if (path === '/sparql-quads') {
      response.writeHead(200, { 'content-type': 'application/n-quads' })
      response.end('<http://example.org/a> <http://example.org/p> "x" <http://example.org/g> .\n')
    } else if (path === '/sparql-head-last') {
      // Valid SPARQL JSON with "results" before "head", in many chunks, so
      // the parser buffers fill before it reaches head.vars.
      response.writeHead(200, { 'content-type': 'application/sparql-results+json' })
      response.write('{"results":{"bindings":[')
      for (let i = 0; i < HEAD_LAST_ROWS; i++) {
        response.write(`${i ? ',' : ''}{"n":{"type":"literal","value":"${i}"}}`)
      }
      response.end(']},"head":{"vars":["n","unbound"]}}')
    } else if (path === '/sparql-no-head') {
      response.writeHead(200, { 'content-type': 'application/sparql-results+json' })
      response.end('{"results":{"bindings":[{"n":{"type":"literal","value":"0"}}]}}')
    } else if (path === '/sparql-reset') {
      response.writeHead(200, { 'content-type': 'application/sparql-results+json' })
      response.write('{"head":{"vars":["n"]},"results":{"bindings":[{"n":{"type":"literal","value":"0"}}')
      setTimeout(() => {
        response.socket.destroy()
        resetDone()
      }, 50)
    } else if (path === '/sparql-bad-first') {
      // Head last, an invalid first binding, then rows until the client closes.
      response.writeHead(200, { 'content-type': 'application/sparql-results+json' })
      response.write('{"results":{"bindings":[{"n":{"type":"triple","value":{}}}')
      let i = 0
      const timer = setInterval(() => {
        if (++i > 500) {
          clearInterval(timer)
          response.end(']},"head":{"vars":["n"]}}')
          badFirstClosed('wrote to the end')
        } else response.write(`,{"n":{"type":"literal","value":"${i}"}}`)
      }, 5)
      response.on('close', () => {
        clearInterval(timer)
        if (i <= 500) badFirstClosed('closed before the end')
      })
    } else if (path === '/sparql-error-after-head') {
      // One write: the parser emits 'variables', then a syntax error.
      response.writeHead(200, { 'content-type': 'application/sparql-results+json' })
      response.end('{"head":{"vars":["n"]},"results":x}')
    } else if (path === '/sparql-undeclared') {
      response.writeHead(200, { 'content-type': 'application/sparql-results+json' })
      response.end('{"head":{"vars":["n"]},"results":{"bindings":[{"n":{"type":"literal","value":"0"}},{"x":{"type":"literal","value":"1"}}]}}')
    } else if (path === '/sparql') {
      sparql(request, response)
    } else {
      response.writeHead(404)
      response.end()
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})

after(() => server.close())

async function collect (source) {
  const items = []
  for await (const item of source) items.push(item)
  return items
}

// --- fetchIri ---

test('fetchIri parses by Content-Type and resolves relative IRIs against the URL', async () => {
  const quads = await collect(await fetchIri(`${base}/doc`))
  assert.equal(quads.length, 2)
  assert.ok(quads.some((q) => q.subject.value === `${base}/doc#me`))
  assert.ok(quads.every((q) => q.graph.termType === 'DefaultGraph'))
})

test('fetchIri follows redirects: base is the final URL, graph is the requested IRI', async () => {
  const quads = await collect(await fetchIri(`${base}/moved`, {}, 'iri'))
  assert.ok(quads.some((q) => q.subject.value === `${base}/doc#me`))
  assert.ok(quads.every((q) => q.graph.value === `${base}/moved`))
})

test('fetchIri keeps named graphs of the response with graphFrom iri', async () => {
  const quads = await collect(await fetchIri(`${base}/graphs`, {}, 'iri'))
  assert.equal(quads[0].graph.value, 'http://example.org/g')
})

test('fetchIri throws on an HTTP error', async () => {
  await assert.rejects(fetchIri(`${base}/missing`), /HTTP 404/)
})

test('fetchIri throws on a media type without a parser', async () => {
  await assert.rejects(fetchIri(`${base}/plain`), /no parser for media type text\/plain/)
})

const headerValue = (quads, name) => quads.find((q) => q.predicate.value === `http://example.org/${name}`).object.value

test('fetchIri prefers the descriptions of the members of a container by default', async () => {
  const quads = await collect(await fetchIri(`${base}/headers`))
  assert.equal(headerValue(quads, 'prefer'), 'return=representation; include="http://www.w3.org/ns/oa#PreferContainedDescriptions"')
  assert.match(headerValue(quads, 'accept'), /application\/n-quads/)
})

test('fetchIri: a given header replaces the default of the same name, in any case', async () => {
  const quads = await collect(await fetchIri(`${base}/headers`, {
    headers: { Prefer: 'return=minimal', ACCEPT: 'text/turtle' },
  }))
  assert.equal(headerValue(quads, 'prefer'), 'return=minimal')
  assert.equal(headerValue(quads, 'accept'), 'text/turtle')
})

test('fetchIri sends the given headers', async () => {
  await assert.rejects(fetchIri(`${base}/auth`), /HTTP 401/)
  const quads = await collect(await fetchIri(`${base}/auth`, { headers: { authorization: 'Bearer t' } }))
  assert.equal(quads.length, 2)
})

// --- fetchIris ---

test('fetchIris gives each response its own blank-node scope', async () => {
  const quads = await collect(fetchIris([`${base}/doc`, `${base}/doc`]))
  const blanks = new Set(quads.filter((q) => q.object.termType === 'BlankNode').map((q) => q.object.value))
  assert.equal(blanks.size, 2)
})

test('fetchIris reports a failed IRI and continues', async () => {
  const errors = []
  const quads = await collect(fetchIris([`${base}/missing`, `${base}/doc`], {
    onError: (iri, error) => errors.push([iri, error.message]),
  }))
  assert.equal(quads.length, 2)
  assert.deepEqual(errors, [[`${base}/missing`, 'HTTP 404 Not Found']])
})

// --- endpointSelect / endpointConstruct ---

test('endpointSelect streams rows of terms', async () => {
  const bindings = await endpointSelect(`${base}/sparql`,
    'SELECT ?name WHERE { ?s <http://example.org/name> ?name } ORDER BY ?name')
  assert.deepEqual(bindings.vars, ['name'])
  const rows = await collect(bindings.rows)
  assert.deepEqual(rows.map((r) => r.name.value), ['Alice', 'Bob'])
  assert.equal(rows[0].name.termType, 'Literal')
})

test('endpointSelect reads head.vars that come after the results', { timeout: 10000 }, async () => {
  const bindings = await endpointSelect(`${base}/sparql-head-last`, 'SELECT ?n ?unbound WHERE { ?s ?p ?n }')
  assert.deepEqual(bindings.vars, ['n', 'unbound'])
  const rows = await collect(bindings.rows)
  assert.equal(rows.length, HEAD_LAST_ROWS)
  assert.deepEqual([rows[0].n.value, rows.at(-1).n.value], ['0', String(HEAD_LAST_ROWS - 1)])
})

test('endpointSelect rejects rows that bind variables not in head.vars, for any key order', async () => {
  const noHead = await endpointSelect(`${base}/sparql-no-head`, 'SELECT ?n WHERE { ?s ?p ?n }')
  assert.deepEqual(noHead.vars, [])
  await assert.rejects(collect(noHead.rows), /binds \?n, which is not in head\.vars/)
  const headFirst = await endpointSelect(`${base}/sparql-undeclared`, 'SELECT ?n WHERE { ?s ?p ?n }')
  await assert.rejects(collect(headFirst.rows), /binds \?x, which is not in head\.vars/)
})

test('endpointSelect gives a stream error to the reader, also when it occurs before reading starts', async () => {
  const reset = new Promise((resolve) => { resetDone = resolve })
  const bindings = await endpointSelect(`${base}/sparql-reset`, 'SELECT ?n WHERE { ?s ?p ?n }')
  await reset
  await new Promise((resolve) => setTimeout(resolve, 100))   // let the client see the reset
  await assert.rejects(collect(bindings.rows), /terminated/)
})

test('endpointSelect gives a parse error in the same write as head.vars to the reader', async () => {
  const bindings = await endpointSelect(`${base}/sparql-error-after-head`, 'SELECT ?n WHERE { ?s ?p ?n }')
  assert.deepEqual(bindings.vars, ['n'])
  await assert.rejects(collect(bindings.rows), /Unexpected "x"/)
})

test('endpointSelect stops reading the response on an error before head.vars', { timeout: 10000 }, async () => {
  const closed = new Promise((resolve) => { badFirstClosed = resolve })
  await assert.rejects(endpointSelect(`${base}/sparql-bad-first`, 'SELECT ?n WHERE { ?s ?p ?n }'))
  assert.equal(await closed, 'closed before the end')
})

test('endpointSelect rejects a non-SELECT query before any request', async () => {
  await assert.rejects(endpointSelect('http://127.0.0.1:1/never', 'ASK { ?s ?p ?o }'), /expected a SELECT query, got ASK/)
})

test('endpointConstruct yields graphless triples', async () => {
  const quads = await collect(endpointConstruct(`${base}/sparql`,
    'CONSTRUCT { ?s <http://example.org/label> ?n } WHERE { ?s <http://example.org/name> ?n }'))
  assert.equal(quads.length, 2)
  assert.ok(quads.every((q) => q.graph.termType === 'DefaultGraph'))
})

test('endpointConstruct asks for N-Quads first', async () => {
  let accept
  const probe = createServer((request, response) => {
    accept = request.headers.accept
    response.writeHead(200, { 'content-type': 'application/n-quads' })
    response.end('<http://example.org/a> <http://example.org/p> "x" .\n')
  })
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const quads = await collect(endpointConstruct(`http://127.0.0.1:${probe.address().port}/`, 'CONSTRUCT WHERE { ?s ?p ?o }'))
  probe.close()
  assert.equal(quads.length, 1)
  assert.match(accept, /^application\/n-quads, application\/trig, /)
})

test('endpointConstruct rejects a quad in a named graph', async () => {
  await assert.rejects(collect(endpointConstruct(`${base}/sparql-quads`, 'CONSTRUCT WHERE { ?s ?p ?o }')),
    /endpoint returned a quad in graph http:\/\/example.org\/g/)
})

test('endpointConstruct accepts DESCRIBE', async () => {
  const quads = await collect(endpointConstruct(`${base}/sparql`, 'DESCRIBE <http://example.org/alice>'))
  assert.equal(quads.length, 1)
})

test('endpointConstruct rejects a SELECT query', async () => {
  await assert.rejects(collect(endpointConstruct(`${base}/sparql`, 'SELECT * { ?s ?p ?o }')),
    /expected a CONSTRUCT query, got SELECT/)
})

// --- CLI ---

const run = (args, input) => new Promise((resolve) => {
  const child = execFile('node', [CLI, ...args], (error, stdout, stderr) =>
    resolve({ code: error ? error.code : 0, stdout, stderr }))
  child.stdin.end(input ?? '')
})

test('rdf fetch reads IRIs from stdin and exits 1 when one fails', async () => {
  const { code, stdout, stderr } = await run(['fetch', '--graph-from', 'iri'], `${base}/doc\n${base}/missing\n`)
  assert.equal(code, 1)
  assert.equal(stdout.trim().split('\n').length, 2)
  assert.ok(stdout.includes(`<${base}/doc>`))
  assert.match(stderr, /missing: HTTP 404/)
})

test('rdf fetch fetches IRI arguments and does not read stdin', async () => {
  const { code, stdout, stderr } = await run(['fetch', '--graph-from', 'iri', `${base}/doc`, `${base}/missing`], `${base}/plain\n`)
  assert.equal(code, 1)
  assert.equal(stdout.trim().split('\n').length, 2)
  assert.ok(stdout.includes(`<${base}/doc>`))
  assert.match(stderr, /missing: HTTP 404/)
  assert.doesNotMatch(stderr, /plain/)
})

test('rdf fetch with IRI arguments sends --header', async () => {
  const { code, stderr } = await run(['fetch', '-H', 'Authorization: Bearer t', '--header=X-A: a', `${base}/auth`])
  assert.equal(code, 0, stderr)
})

test('rdf fetch sends --header', async () => {
  const { code } = await run(['fetch', '-H', 'Authorization: Bearer t'], `${base}/auth\n`)
  assert.equal(code, 0)
})

for (const command of ['fetch', 'endpoint-select', 'endpoint-construct']) {
  test(`rdf ${command} preserves repeated headers`, async () => {
    let headers
    const receiver = createServer((request, response) => {
      headers = request.headers
      if (command === 'endpoint-select') {
        response.writeHead(200, { 'content-type': 'application/sparql-results+json' })
        response.end('{"head":{"vars":[]},"results":{"bindings":[]}}')
      } else {
        response.writeHead(200, { 'content-type': 'text/turtle' })
        response.end(DOC)
      }
    })
    await promisify(receiver.listen.bind(receiver))(0, '127.0.0.1')
    try {
      const endpoint = `http://127.0.0.1:${receiver.address().port}/`
      const args = [command, '-H', 'Authorization: Bearer t',
        '--header=X-First: one', '-HX-Second: two']
      if (command !== 'fetch') {
        args.push(endpoint, command === 'endpoint-select'
          ? 'SELECT * WHERE { ?s ?p ?o }' : 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }')
      }
      const { code, stderr } = await run(args, command === 'fetch' ? `${endpoint}\n` : '')
      assert.equal(code, 0, stderr)
      assert.equal(headers.authorization, 'Bearer t')
      assert.equal(headers['x-first'], 'one')
      assert.equal(headers['x-second'], 'two')
    } finally {
      await promisify(receiver.close.bind(receiver))()
    }
  })
}

test('rdf endpoint-select emits JSON Lines', async () => {
  const { code, stdout } = await run(['endpoint-select', `${base}/sparql`,
    'SELECT ?name WHERE { ?s <http://example.org/name> ?name } ORDER BY ?name'])
  assert.equal(code, 0)
  assert.deepEqual(stdout.trim().split('\n').map((l) => JSON.parse(l)), [{ head: { vars: ['name'] } }, { name: { type: 'literal', value: 'Alice', datatype: 'http://www.w3.org/2001/XMLSchema#string' } }, { name: { type: 'literal', value: 'Bob', datatype: 'http://www.w3.org/2001/XMLSchema#string' } }])
})

for (const format of ['csv', 'tsv', 'json']) {
  for (const scenario of [
    {
      name: 'all unbound',
      query: 'SELECT ?name ?missing ?s WHERE { ?s <http://example.org/name> ?name OPTIONAL { ?s <urn:none> ?missing } } ORDER BY ?name',
      cells: [['name', 'missing', 's'], ['Alice', '', 'http://example.org/alice'], ['Bob', '', 'http://example.org/bob']],
    },
    {
      name: 'zero rows', query: 'SELECT ?s WHERE { ?s <urn:none> ?o }', cells: [['s']],
    },
    {
      name: 'some unbound',
      query: 'SELECT ?name ?missing ?s WHERE { ?s <http://example.org/name> ?name OPTIONAL { ?s <http://example.org/name> "Bob" BIND("bound" AS ?missing) } } ORDER BY ?name',
      cells: [['name', 'missing', 's'], ['Alice', '', 'http://example.org/alice'], ['Bob', 'bound', 'http://example.org/bob']],
    },
    {
      name: 'SELECT *', query: 'SELECT * WHERE { ?s ?p ?o } ORDER BY ?s',
      cells: [['o', 'p', 's'], ['Alice', 'http://example.org/name', 'http://example.org/alice'], ['Bob', 'http://example.org/name', 'http://example.org/bob']],
    },
  ]) {
    test(`rdf endpoint-select -> table ${format}: ${scenario.name}`, async () => {
      const result = await run(['endpoint-select', `${base}/sparql`, scenario.query])
      assert.equal(result.code, 0, result.stderr)
      const records = result.stdout.trim().split('\n').map((line) => JSON.parse(line))
      assert.deepEqual(records[0], { head: { vars: scenario.cells[0] } })
      if (scenario.name === 'all unbound') assert.ok(records.slice(1).every((row) => !('missing' in row)))
      if (scenario.name === 'some unbound') assert.ok(!('missing' in records[1]))
      const table = await run(['table', '-f', format], result.stdout)
      assert.equal(table.code, 0, table.stderr)
      if (format === 'json') {
        assert.deepEqual(JSON.parse(table.stdout), { head: records[0].head, results: { bindings: records.slice(1) } })
      } else {
        const cells = scenario.cells.map((row, index) => row.map((cell) => {
          if (format === 'csv') return cell
          if (index === 0) return `?${cell}`
          if (!cell) return ''
          return cell.startsWith('http:') ? `<${cell}>` : JSON.stringify(cell)
        }))
        assert.equal(table.stdout, cells.map((row) => row.join(format === 'csv' ? ',' : '\t') + '\n').join(''))
      }
    })
  }
}

test('rdf endpoint-construct emits N-Quads; a wrong query form exits 1', async () => {
  const ok = await run(['endpoint-construct', `${base}/sparql`, 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }'])
  assert.equal(ok.code, 0)
  assert.equal(ok.stdout.trim().split('\n').length, 2)
  const bad = await run(['endpoint-construct', `${base}/sparql`, 'SELECT * { ?s ?p ?o }'])
  assert.equal(bad.code, 1)
  assert.match(bad.stderr, /expected a CONSTRUCT query/)
})
