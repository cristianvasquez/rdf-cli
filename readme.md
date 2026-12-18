# rdf-cli

`rdf` provides RDF commands that compose over Unix pipes. Install from a checkout with `pnpm install` and `pnpm link --global`, or run `node bin/rdf.js`.

## Commands

Nodes are stream kinds. Edges are commands.

<!-- generated:diagram -->
```mermaid
flowchart TD
  RDF([RDF bytes]) -- read --> NQ([N-Quads])
  PL([path lines]) -- from-paths --> NQ
  IL([IRI lines]) -- fetch --> NQ
  NIL([nothing]) -- endpoint-select --> B([JSONL bindings])
  NIL -- endpoint-construct --> NQ
  NQ -- "filter · map · construct<br/>skolem · canonicalize · dispatch" --> NQ
  NQ -- select --> B
  NQ -- ask --> T([text])
  NQ -- pretty --> RDF
  B -- table --> RD([results document])
```
<!-- /generated:diagram -->

<!-- generated:table -->
| command | in → out | purpose |
| --- | --- | --- |
| `read` | RDF bytes → N-Quads | Parse RDF files or stdin into N-Quads. |
| `from-paths` | path lines → N-Quads | Parse the files named on stdin, one path per line, into N-Quads. |
| `fetch` | IRI lines → N-Quads | Dereference IRIs into N-Quads. |
| `endpoint-select` | nothing → JSONL bindings | Run a remote SPARQL SELECT and emit SPARQL JSON results as a head line followed by binding lines. |
| `endpoint-construct` | nothing → N-Quads | Run a SPARQL CONSTRUCT or DESCRIBE on a remote endpoint and emit its triples, graphless. |
| `filter` | N-Quads → N-Quads | Keep the quads where a SPARQL expression is true. |
| `map` | N-Quads → N-Quads | Rewrite the quads that match --where with SPARQL expressions. |
| `select` | N-Quads → JSONL bindings | Run a SPARQL SELECT and emit SPARQL JSON results as a head line followed by binding lines. |
| `construct` | N-Quads → N-Quads | Run a SPARQL CONSTRUCT and emit its triples, graphless. |
| `ask` | N-Quads → text | Run a SPARQL ASK and print true or false; exit 1 on false. |
| `skolem` | N-Quads → N-Quads | Replace blank nodes with generated IRIs, one IRI per blank node in the run. |
| `canonicalize` | N-Quads → N-Quads | Emit the RDFC-1.0 canonical form. |
| `dispatch` | N-Quads → N-Quads | Write each named graph under ROOT to a file; pass the other quads on. |
| `pretty` | N-Quads → RDF bytes | Render as TriG (default), Turtle, N-Quads, or N-Triples; any other format is an error. |
| `table` | JSONL bindings → results document | Serialize SPARQL results as CSV, TSV, or JSON. |
<!-- /generated:table -->

Run `rdf <command> --help` to show the arguments. [`spec/manifest.hs`](spec/manifest.hs) defines the contract: types, laws, and library API.

### External commands

When `<name>` is not a built-in command above, `rdf <name> args` runs the executable `rdf-<name>` from `PATH`, like git. Standard input, standard output, and standard error pass through, and `rdf` returns the exit code of `rdf-<name>`. A built-in command wins over an `rdf-<name>` with the same name. `rdf --help` lists each `rdf-<name>` on `PATH` with the first sentence of its `--help` output (2 s timeout).

## Rules

- RDF data between commands is N-Quads. `select` and `endpoint-select` emit JSON Lines: first `{"head":{"vars":[...]}}` in SELECT projection order, then one SPARQL JSON binding object per line. Unbound keys are absent, not `null`. `table` uses `head.vars` for column order and outputs CSV, TSV, or JSON.
- Graphless quads stay graphless. Only `map -g` and `read --graph-from path` add graphs. `map -g default` removes graphs.
- Each input file keeps its own blank-node scope. Labels do not change between commands.
- In `filter` and `map`, an expression sees one quad: `?s ?p ?o ?g`. In the default graph, `?g` is unbound.
- Errors go to standard error with exit code 1. No failure is silent.
- Input formats are `trig`, `turtle`/`ttl`, `nquads`/`nq`, `ntriples`/`nt`, `jsonld`/`json`, `rdfxml`/`xml`, and `n3`, detected from the file extension or `--format`.
- A server can advertise a SPARQL endpoint with `void:sparqlEndpoint` (`http://rdfs.org/ns/void#sparqlEndpoint`) in a `Link` header or resource description.

## Recipes

The smoke test runs each block from a copy of the repository.

```sh
# Add a graph to graphless quads; remove all graphs
rdf read examples/data/*.ttl | rdf map --where '!bound(?g)' -g '<urn:batch>' | rdf pretty
rdf read examples/data/two-graphs.trig | rdf map -g default | rdf pretty --format turtle
```

```sh
# Keep English literals and all non-literals
rdf read examples/data/*.ttl | rdf filter 'coalesce(langMatches(lang(?o), "en"), true)'
```

```sh
# Change a namespace
rdf read examples/data/*.ttl \
  | rdf map --where 'strstarts(str(?s), "http://example.org/")' \
            -s 'iri(replace(str(?s), "^http://example.org/", "https://example.com/"))'
```

```sh
# Query to CSV; test a condition with the exit code
rdf read examples/data/*.ttl | rdf select 'SELECT ?s ?name WHERE { ?s <http://xmlns.com/foaf/0.1/name> ?name }' | rdf table
rdf read examples/data/*.ttl | rdf ask 'ASK { ?s a <http://xmlns.com/foaf/0.1/Person> }'
```

```sh
# Compare two files, independent of blank-node labels, order, and syntax
diff <(rdf read examples/data/two-graphs.trig | rdf canonicalize) \
     <(rdf read examples/data/two-graphs.nq | rdf canonicalize)
```

```sh
# One graph per file, rename the graphs, write each graph to its own file
rdf read --graph-from path 'examples/data/*.ttl' \
  | rdf map -g 'iri(replace(str(?g), "^file://./examples/data/", "file://./out/"))' \
  | rdf dispatch file://./out/ --destination out
```

## Library

```js
import { sources, transforms } from 'rdf-cli'   // also: sinks, pipeline

const store = await transforms.materialize(sources.readFromGlob(['./data/**/*.ttl']))
const { vars, rows } = transforms.select(store, 'SELECT ?s ?o WHERE { ?s ?p ?o }')
console.log(vars) // ['s', 'o'], including when there are no rows
for await (const row of rows) console.log(row.s.value)
```

`pipeline` composes operations and records provenance as PROV-O. See [`spec/manifest.hs`](spec/manifest.hs) for signatures.

## License

[MIT](LICENSE)
