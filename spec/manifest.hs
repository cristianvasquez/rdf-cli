{-# LANGUAGE DataKinds              #-}
{-# LANGUAGE DuplicateRecordFields  #-}
{-# LANGUAGE GADTs                  #-}
{-# LANGUAGE KindSignatures         #-}
{-# LANGUAGE RankNTypes             #-}
{-# LANGUAGE TypeFamilies           #-}

-- | Type-level manifest of rdf-cli.
--
-- This is a /signature-level/ spec, not compiled code. It mirrors @src/@ so the
-- whole system can be reviewed through Haskell's types. The readme's command
-- diagram and table are generated from the 'Cmd' algebra (scripts/docs.js).
--
-- Conventions used to map the JavaScript onto types:
--
--   * @IO a@            — touches the filesystem, stdin, or stdout.
--   * @Either Error a@  — the JS implementation @throw@s on this path.
--   * @Maybe a@         — the JS returns @null@ / @undefined@ on this path.
--   * @IO a@ that "never returns" — the JS calls @process.exit@ (noted inline).
--     Only CLI code (src/cli.js, src/commands, src/external.js) exits; library
--     code throws.
--   * @Stream a@        — an async, single-pass sequence (a Node @Readable@ in object
--                         mode, or an async generator). Produced lazily, consumed once.
--
-- Graph policy, in one line: a 'Quad' always carries a graph term; 'DefaultGraph'
-- means "graphless", and nothing turns graphless into named implicitly.
--
-- Sections, top-down:
--
--   1. Commands       the CLI verbs as a typed stream algebra ('Cmd'), and how they compose
--   2. Sources        read, from-paths, fetch, endpoint-select, endpoint-construct
--   3. Transforms     filter, map, select, construct, ask, skolem, canonicalize, dispatch
--   4. Sinks          pretty, table
--   5. Library        the 'Op' layer with provenance; the public surface
--   6. Foundations    RDF core, stream carriers, formats, utils (vocabulary used above)
--   7. Compile-only stubs

module RdfCli.Manifest where

import Control.Arrow (Kleisli)
import Control.Category (Category)
import Control.Monad.Trans.State (StateT)
import Data.Kind (Type)

--------------------------------------------------------------------------------
-- 1. Commands: the CLI as a typed stream algebra
--
-- Each verb is indexed by the stream kind it consumes and the kind it produces.
-- Composition typechecks only when adjacent wire kinds agree — that is the whole
-- point of the "N-Quads between transforms" rule.
--------------------------------------------------------------------------------

-- | The closed set of stream kinds the CLI tags each command with (the @io@
-- metadata in every command module, surfaced by @scripts/manifest.js@).
data StreamKind
  = RDF                 -- ^ serialized RDF /bytes/, any supported media type (read's stdin).
  | NQuads              -- ^ the normalized dataset stream on the wire.
  | JSONLinesBindings   -- ^ SELECT output: first {"head":{"vars":[...]}} in projection order,
                        --   then one SPARQL 1.1 JSON binding per line: terms have type uri|literal|bnode,
                        --   value, optional xml:lang/datatype/its:dir; a triple term has type triple and a
                        --   value of subject, predicate, object (SPARQL 1.2); unbound keys are absent.
                        --   The head is present even with zero solutions.
  | ResultsDocument     -- ^ serialized SPARQL results document (CSV, TSV, JSON).
  | Text                -- ^ a sink's human/text output.
  | PathLines           -- ^ one file path per line (from-paths' stdin).
  | IriLines            -- ^ one IRI per line (fetch's stdin, when it has no IRI args).
  | Nil                 -- ^ stdin is not read: the command is a pipeline origin.


-- Slim rule: a verb exists only when no other verb expresses it. Removed:
--   graph-assign <iri>  = map --where '!bound(?g)' -g '<iri>'
--   graph-drop          = map -g default
-- Not covered by a per-quad expression, so kept: skolem (one IRI per blank
-- node across the run), from-paths (a different input kind).
data Cmd (i :: StreamKind) (o :: StreamKind) where
  Read         :: Cmd 'RDF        'NQuads             -- ^ or file args → NQuads (bytes-in variant). @--format@ forces the format.
  FromPaths    :: Cmd 'PathLines  'NQuads             -- ^ @--format@ as 'Read'.
  Fetch        :: Cmd 'IriLines   'NQuads             -- ^ or IRI args; 'fetchIris'; exit 1 when any IRI failed.
  EndpointSelect    :: Iri -> Query -> Cmd 'Nil 'JSONLinesBindings  -- ^ 'endpointSelect'.
  EndpointConstruct :: Iri -> Query -> Cmd 'Nil 'NQuads             -- ^ 'endpointConstruct'.
  Filter       :: Expr -> Cmd 'NQuads 'NQuads         -- ^ 'filterQuads'.
  Map          :: Expr -> Rewrite -> Cmd 'NQuads 'NQuads  -- ^ 'mapQuads'; exit 1 on any 'MapError'.
  Select       :: Query -> Cmd 'NQuads 'JSONLinesBindings
  Construct    :: Query -> Cmd 'NQuads 'NQuads
  Ask          :: Query -> Cmd 'NQuads 'Text          -- ^ prints true|false; exit 1 on false.
  Skolem       :: Cmd 'NQuads 'NQuads
  Canonicalize :: Cmd 'NQuads 'NQuads                 -- ^ 'canonicalize'.
  Dispatch     :: Iri -> Cmd 'NQuads 'NQuads          -- ^ 'dispatch'; file writes are a side effect.
  Pretty       :: Cmd 'NQuads 'RDF                    -- ^ emits re-readable serialized RDF; unknown format ⇒ exit 1.
  Table        :: Cmd 'JSONLinesBindings 'ResultsDocument

-- Error handler (src/cli.js 'report'): an error of a command, also a stream
-- error that nothing awaits, is one line "error: <command>: <message>" on
-- stderr, and exit 1. No stack trace.
reportError :: String {- command -} -> Error -> IO ()  -- ^ never returns.

-- Law (Table/JSON): table -f json emits a valid SPARQL JSON results document
-- with the same vars and bindings as the wire.
-- Law (Pretty/Read): a section–retraction pair UP TO blank-node relabeling —
-- read ∘ pretty yields an isomorphic dataset, not an equal one (parsers mint
-- fresh bnode labels; equality holds for skolemized data). The converse never
-- holds: pretty ∘ read normalizes formatting.

-- | Denotation of wire kinds: what carries each kind in-process. (The object
-- mapping of the 'foldPipeline' functor.)
type family Carrier (k :: StreamKind) :: Type where
  Carrier 'RDF               = Stream Byte
  Carrier 'NQuads            = QuadStream
  Carrier 'JSONLinesBindings = Results
  Carrier 'ResultsDocument   = Stream Byte
  Carrier 'PathLines         = PathStream
  Carrier 'IriLines          = IriStream
  Carrier 'Text              = Stream Line
  Carrier 'Nil               = ()

-- | A pipeline is a path of commands whose wire kinds line up end to end —
-- the free category over the 'Cmd' quiver. Associativity and identity of
-- '(>>>)' hold by the free construction; no law comments needed.
data Pipeline (i :: StreamKind) (o :: StreamKind) where
  Done :: Pipeline i i                              -- ^ identity.
  (:>) :: Cmd i m -> Pipeline m o -> Pipeline i o
infixr 5 :>

-- | Append whole pipelines: reusable fragments (a standard ingest prefix, a
-- standard output suffix) compose instead of being re-spelled.
(>>>) :: Pipeline i m -> Pipeline m o -> Pipeline i o

-- | The interpreter is the free category's universal property: give each
-- 'Cmd' a meaning in ANY target category k and the pipeline's meaning
-- follows. k = Kleisli IO runs it; k = Kleisli OpM (the 'Op' arrow below)
-- records provenance while running — making "the Cmd algebra is the CLI
-- projection of the library layer" a functor rather than a comment.
foldPipeline
  :: Category k
  => (forall a b. Cmd a b -> k (Carrier a) (Carrier b))
  -> Pipeline i o -> k (Carrier i) (Carrier o)

-- Well-typed:   Read :> Select q :> Table :> Done    :: Pipeline 'RDF 'Text
-- Ill-typed:    Read :> Table :> Done   -- NQuads ≠ JSONLinesBindings, rejected.

-- | External commands, as in git: @rdf <name> args@ runs the executable
-- @rdf-<name>@ from PATH when <name> is not a 'Cmd' verb. stdin, stdout and
-- stderr pass through; the exit code is the exit code of the external command.
-- An external command is outside the 'Cmd' algebra: rdf-cli does not know its
-- wire kinds, so a 'Pipeline' cannot check it. The external command states its
-- kinds in its own @--help@.
--
-- Plugin rule: a plugin is ONE atomic operation in two forms.
--   CLI form: the executable @rdf-<verb>@; @rdf <verb>@ runs it (an external command).
--   API form: an 'Op' named <verb>, exported from @rdf-<verb>/pipeline@,
--             which composes with the other ops by the pipe of this library (section 5); the plain
--             functions are exported from @rdf-<verb>@.
-- A plugin states its own wire kinds in its own manifest. Examples: rdf-validate
-- (SHACL validation) and rdf-claim (claimers). A plugin verb must not also be a
-- 'Cmd' verb, because the built-in wins.
data Invocation
  = Builtin [String]             -- ^ a 'Cmd' verb (or none, or an unknown name): citty runs it.
  | External FilePath [String]   -- ^ the @rdf-<name>@ executable and its arguments.

-- | A 'Cmd' verb wins over an external command of the same name. A name that is
-- not a verb and has no @rdf-<name>@ on PATH stays 'Builtin': citty reports it.
resolveInvocation :: [String] -> IO Invocation

-- | The names of the @rdf-*@ executables on PATH, sorted. @rdf --help@ lists them.
externalCommands :: IO [String]

-- | The purpose of an external command, for the root @rdf --help@ only: run
-- @rdf-<name> --help@ (stdin closed, 2 s timeout) and take 'purposeOf' its
-- stdout. 'Nothing' when the run fails, times out, exits non-zero, or
-- 'purposeOf' gives 'Nothing'; the help then leaves that command out and
-- only counts it. It stays runnable: 'resolveInvocation' does not use this.
externalPurpose :: FilePath -> IO (Maybe String)

-- | The first sentence of the first non-empty line that is not a @usage:@ line
-- (ANSI colors removed).
purposeOf :: String -> Maybe String

-- | Never returns: the process exits with the code of the external command.
runExternal :: FilePath -> [String] -> IO ()

--------------------------------------------------------------------------------
-- 2. Sources  (src/sources)
--------------------------------------------------------------------------------

data GraphFrom = Path       -- ^ the only accepted @--graph-from@ value.

data ReadOpts = ReadOpts
  { graphFrom :: Maybe GraphFrom                 -- ^ Just Path ⇒ default graph := file:// IRI.
  , format    :: Maybe MimeType                  -- ^ @--format@: forces the format of every input;
                                                 --   Nothing ⇒ 'guessMimeType' per file.
  , onError   :: Maybe (FilePath -> Error -> IO ())
  }

type Pattern = String

-- | Parse one file into quads. @throw@s when the format cannot be resolved.
streamFileQuads :: FilePath -> Maybe MimeType -> Either Error QuadStream

-- | Parse each path independently; per-file failures go to 'onError', the rest continue.
--
-- Law (blank-node scope): each file is its own blank-node scope, for every
-- format. Equal labels in two files denote two different nodes on the wire.
readFromPaths :: PathStream -> ReadOpts -> QuadStream
-- | Expand globs, then 'readFromPaths'.
readFromGlob  :: [Pattern] -> ReadOpts -> QuadStream

-- | Read RDF bytes from stdin. With a hint, stream directly; without, buffer and
-- 'detectFormat'. Left when the format cannot be detected.
-- Stdin is one blank-node scope: labels pass unchanged, so the N-Quads wire
-- keeps them stable from stage to stage.
readFromStdin :: Maybe MimeType -> IO (Either Error QuadStream)

-- Remote sources  (src/sources/http.js). HTTP is a transport, not a format:
-- 'fetchIri' is 'streamFileQuads' with an IRI as the location; the endpoint
-- sources are 'select' and 'construct' evaluated by a remote engine
-- (SPARQL 1.1 Protocol). JS: @rdfjs/fetch and fetch-sparql-endpoint.

-- | Shared by every remote source.
data HttpOpts = HttpOpts
  { headers   :: [(String, String)]  -- ^ auth, user agent, extra headers.
  , timeoutMs :: Maybe Int
  }

-- | The only accepted @fetch --graph-from@ value.
data FetchGraphFrom
  = Requested   -- ^ default graph := the requested IRI, not the final URL after redirects.

-- | Dereference one IRI with content negotiation; the parser comes from the
-- response Content-Type, with the same formats as 'read'. The request has
-- Prefer: return=representation; include="oa:PreferContainedDescriptions"
-- (W3C Web Annotation Protocol), so a container that reads it gives the
-- descriptions of its members, not only their IRIs. A header in 'HttpOpts'
-- replaces the default of the same name (case-insensitive). HTTP error or
-- unknown media type ⇒ Left. The response may carry named graphs (TriG,
-- N-Quads), so the output is NOT 'Graphless'.
--
-- Law (blank-node scope): each response is its own blank-node scope, like one file.
fetchIri :: Iri -> HttpOpts -> Maybe FetchGraphFrom -> IO (Either Error QuadStream)

data FetchOpts = FetchOpts
  { fetchGraphFrom :: Maybe FetchGraphFrom
  , fetchHttp      :: HttpOpts
  , fetchOnError   :: Maybe (Iri -> Error -> IO ())
  }

-- | 'fetchIri' per IRI, in input order; per-IRI failures go to 'fetchOnError',
-- the rest continue. The twin of 'readFromPaths'.
fetchIris :: IriStream -> FetchOpts -> QuadStream

-- | SELECT on a remote endpoint; rows stream as they are parsed (SPARQL JSON
-- or XML results). A query that is not a SELECT ⇒ Left, and no request is sent.
endpointSelect :: Iri {- endpoint -} -> Query -> HttpOpts -> IO (Either Error Results)

-- | CONSTRUCT or DESCRIBE on a remote endpoint. The protocol returns triples,
-- so the output is graphless by type, as for local 'construct'. Any other
-- query form ⇒ Left, and no request is sent. To name the output graph, pipe
-- @rdf map -g '<iri>'@. The request prefers quad formats (N-Quads, TriG);
-- a quad in a named graph ⇒ Left.
--
-- Not supported: GRAPH in the CONSTRUCT template (Jena's "CONSTRUCT quads").
-- It is not in SPARQL 1.1 or 1.2; revisit when the spec adds it.
--
-- Law (blank-node scope): each response is its own blank-node scope.
endpointConstruct :: Iri {- endpoint -} -> Query -> HttpOpts -> IO (Either Error (Graphless QuadStream))

--------------------------------------------------------------------------------
-- 3. Transforms  (src/transforms) — dataset → dataset unless noted
--------------------------------------------------------------------------------

type Pipe a b = Stream a -> Stream b
type QuadPipe = Pipe Quad Quad
type Query = String

-- | Evidence that every graph term inside @a@ is 'DefaultGraph'. Introduced by
-- 'dropGraph' (force graphlessness — an explicit policy change) and by ops whose
-- output is graphless by type ('construct', 'endpointConstruct'). Constructor
-- private by convention. On the CLI, @map -g default@
-- is 'dropGraph' and forgets the evidence at the process boundary
-- ('fromGraphless'): the N-Quads wire carries no types.
newtype Graphless a = Graphless a

-- Law (split idempotent): dropGraph ∘ fromGraphless = id on 'Graphless', and
-- dropGraph is idempotent on the wire — dropping twice is dropping once.
fromGraphless :: Graphless a -> a

dropGraph   :: QuadStream -> Graphless QuadStream -- ^ every graph term → DefaultGraph.
skolemize   :: Iri -> QuadPipe      -- ^ blank nodes → generated IRIs, consistent within one run.

-- Per-quad transforms. An 'Expr' sees ONE quad: ?s ?p ?o ?g are bound to its
-- terms, ?g is unbound for the default graph. No joins — anything that needs
-- more than one quad is 'construct'. They stream; nothing is materialized.
type Expr = String   -- ^ a SPARQL 1.1 expression over ?s ?p ?o ?g. EXISTS and NOT EXISTS
                     --   take a graph pattern, which is a join: they are rejected (Left).

-- | Keep the quads where the expression is true. An expression error counts
-- as false (SPARQL FILTER semantics).
--
-- Law (fusion): filterQuads p ∘ filterQuads q = filterQuads (q && p).
filterQuads :: Expr -> QuadPipe

-- | What 'mapQuads' writes into a matching quad. Nothing = keep the term.
data Rewrite = Rewrite
  { rewriteS :: Maybe Expr
  , rewriteP :: Maybe Expr
  , rewriteO :: Maybe Expr
  , rewriteG :: Maybe GraphRewrite
  }
data GraphRewrite
  = ToGraph Expr    -- ^ @-g '<expr>'@
  | ToDefault       -- ^ @-g default@: the graph term becomes DefaultGraph.

data MapError = MapError Quad Error
  -- ^ a rewrite expression failed, or gave a term invalid for its position
  -- (e.g. a literal as subject).

-- | Rewrite one quad. The match expression (@--where@, default @true@) errs
-- as false, like 'filterQuads'; a non-matching quad is 'Right' unchanged.
mapQuad :: Expr -> Rewrite -> Quad -> Either MapError Quad

-- | 'mapQuad' over the stream. On 'Left' the INPUT quad passes unchanged and
-- the error goes to 'onMapError'; the CLI writes it to stderr and exits 1.
-- A failure is never silent: the caller (a human or an agent) must see it.
-- In the library, no 'onMapError' means the first error fails the stream.
--
-- Covers the removed graph verbs:
--   graph-assign iri = mapQuads "!bound(?g)" (Rewrite Nothing Nothing Nothing (Just (ToGraph "<iri>")))
--   graph-drop       = mapQuads "true"       (Rewrite Nothing Nothing Nothing (Just ToDefault))
mapQuads :: Expr -> Rewrite -> (MapError -> IO ()) {- onMapError -} -> QuadPipe

-- SPARQL: materialization is its own step, so one Store feeds many query ops
-- instead of each op re-draining the source. Store-level ops are pure over the
-- store (oxigraph queries run synchronously). Each query op checks the query
-- form first ('queryForm'; DESCRIBE counts as CONSTRUCT): Left on another form,
-- and Left on a syntax error of the engine.
materialize :: QuadStream -> IO Store           -- ^ drains the stream into a store.
select      :: Store -> Query -> Either Error Results -- ^ leaves RDF space.
construct   :: Store -> Query -> Either Error QuadStream -- ^ output graphless (engine can't emit graphs).
ask         :: Store -> Query -> Either Error Bool

data QueryForm = SelectForm | ConstructForm | AskForm
-- | The form from the prologue (BASE, PREFIX, VERSION, comments skipped).
-- Nothing when the text does not start like a query.
queryForm :: Query -> Maybe QueryForm

data Construct = ConstructQuery Query

-- | One derivation: run the CONSTRUCT over the input dataset; the output is
-- only what the template emits.
runConstruct :: Construct -> Dataset -> IO Dataset

-- | Sequential CONSTRUCT pipeline: the Kleisli-composition monoid — order
-- significant, step n+1 sees only step n's output, so a step that wants to
-- keep something re-emits it.
--
-- The CLI covers this by piping @rdf construct@ ('Construct' via ':>'); the
-- library implements it too, because in-process there is no pipe. The plugin
-- rdf-claim uses it for the queries of one view.
--
-- With 'chainListIndex' set, each step's store also holds the 'listIndex' of that
-- step's input, in the named graph 'listIndexGraph'. Default-graph patterns
-- do not see it and a step emits only what it CONSTRUCTs, so the index never
-- crosses a step boundary: each step reads an index of its own input, also
-- after a step renamed list cells.
-- chainConstructs cs d (ChainOpts False) = foldr (\c k -> runConstruct c >=> k) pure cs d
data ChainOpts = ChainOpts
  { chainListIndex :: Bool   -- ^ default False.
  }

chainConstructs :: [Construct] -> Dataset -> ChainOpts -> IO Dataset

-- | Positions of RDF list cells, so a query reads a position instead of
-- counting it with @rdf:rest*@ (cost quadratic in the list length, paid again
-- at each site that needs it). One linear pass over the dataset. For each
-- well-formed list, in 'listIndexGraph':
--
-- > ?cell list:head ?head ; list:index ?i .   # i from 0; the head is its own cell 0
-- > ?head list:length ?n .
--
-- A list is well-formed when its head is no object of rdf:rest, each cell has
-- exactly one rdf:first and one rdf:rest, the walk ends at rdf:nil, and no
-- cell is reached twice (no cycle, no tail shared with another list). Other
-- lists get no index triples: a position that is not unique is not stated.
listIndex      :: Dataset -> Dataset
listIndexGraph :: Iri   -- ^ urn:rdf-cli:list#index; terms in urn:rdf-cli:list#.

type Text = String

-- | RDFC-1.0 canonical form: canonical blank-node labels, sorted N-Quads.
-- Materializes the whole stream.
--
-- Laws: canonicalize ∘ canonicalize = canonicalize; isomorphic inputs give
-- equal outputs.
canonicalize :: QuadStream -> IO QuadStream

-- | Write each named graph whose IRI starts with the root to a file: the path
-- is the IRI relative to the root, under the destination directory; the
-- format comes from the file extension. Graph terms are dropped in the file.
-- Written quads leave the stream; all other quads pass on.
--
-- Errors (per graph, reported, the rest continue, exit 1): unknown extension;
-- file exists and 'overwrite' is False; path empty or with a '..' segment.
-- A graph that is not written stays in the stream: no quad is lost.
--
-- Law (round trip, up to blank-node relabeling): for files under the
-- destination, @dispatch root@ writes back what @read --graph-from path@ read,
-- when root is the file:// IRI of the destination.
data DispatchOpts = DispatchOpts
  { destination :: FilePath   -- ^ default ".".
  , overwrite   :: Bool       -- ^ default False.
  }
dispatch :: Iri -> DispatchOpts -> QuadStream -> IO QuadStream

--------------------------------------------------------------------------------
-- 4. Sinks  (src/sinks) — terminal effects: bytes/text to stdout
--------------------------------------------------------------------------------

data TableFormat = CSV | TSV | JSON -- ^ W3C SPARQL 1.1 results formats.

toReadable      :: Stream a -> Stream a          -- ^ idempotent coercion to a Readable.
writeQuads      :: QuadStream -> MimeType -> IO ()          -- ^ default MimeType = nquads.

loadPrefixes    :: Maybe FilePath -> IO Prefixes           -- ^ discovers .prefixes.json / prefixes.json.
triplify        :: Dataset -> Prefixes -> IO Text -- ^ pretty TriG, falling back to Turtle when graphless.
-- ^ Law: parse (triplify d) is isomorphic to d. One blank-node numbering for all
--   graphs; a blank node used in more than one graph, inside a triple term, or in a
--   cycle is written with its label; each subject's triples are written once.
datasetToString :: Dataset -> MimeType -> Prefixes -> IO Text
-- | Default format = trig. nquads/ntriples delegate to 'writeQuads' (ntriples drops graphs).
-- Any other format is an error; there is no fallback to trig.
writePretty     :: QuadStream -> MimeType -> Prefixes -> Either Error (IO ())

bindingToJSONL  :: Row -> Text
writeBindings   :: Results -> IO ()

writeTable      :: Results -> TableFormat -> IO () -- ^ header = vars; zero rows = header only.
                                                  -- JSON emits a complete results document.

type Prefixes = [(Prefix, Iri)]
type Prefix   = String

--------------------------------------------------------------------------------
-- 5. Library: operations & provenance  (proposed — the composable, lineage-tracking layer)
--
-- The 'Cmd' algebra above is the user-facing CLI projection (one verb per
-- process). The library composes in a single process, and every component
-- collapses to ONE arrow: 'Op', a Kleisli arrow over State-in-IO — the
-- lineage is readable (any op inspects prior results) and appendable (each
-- op records one result). Provenance is a library concern only; it never
-- crosses a Unix pipe, so nothing here is serialized between processes.
--
-- JS traceability (src/pipeline/core.js): JS cannot carry these types, so it
-- carries them at runtime as a tagged value sum ('quads' | 'store' | ...).
-- Each expectValue call in the JS is the runtime projection of an 'Op' type
-- annotation here, and core.js's pipe is '(>>>)' on 'Op'. A composition this
-- spec rejects as a type error is exactly one the JS rejects at runtime with
-- a TypeError — the same property 'Cmd' has on the wire, inside the library.
--------------------------------------------------------------------------------

type OpId    = String
type Lineage = [OpResult]

-- | Lineage readable (get) and appendable (modify): State over a growing
-- lineage, in IO.
type OpM = StateT Lineage IO

-- | THE one component shape. Sources, transforms, sinks, and guards are all
-- 'Op'; composing a Store-consumer after a Text-producer is unwritable.
type Op a b = Kleisli OpM a b

-- | One record appended per operation. 'inputs' records lineage by id, so even a
-- linear run captures DAG-shaped provenance that can be reconstructed as a graph.
data OpResult = OpResult
  { opId   :: OpId
  , kind   :: OpKind
  , inputs :: [OpId]       -- ^ the prior results this op consumed.
  , meta   :: Meta
  }

data OpKind
  = ReadOp
  | MaterializeOp
  | SelectOp
  | ConstructOp
  | FilterOp
  | MapOp
  | SkolemOp

-- | Measured facts kept in lineage. Data-dependent fields are only filled by ops that
-- actually materialize ('materialize'); streaming ops leave them Nothing —
-- the stream is still unconsumed when the envelope is passed on.
data Meta = Meta
  { startedAt  :: Timestamp
  , durationMs :: Int
  , quadsIn    :: Maybe Int
  , quadsOut   :: Maybe Int
  , droppedIn  :: Maybe Int     -- ^ quads oxigraph refused (the materialize warning).
  }
type Timestamp = String

-- | The one lifting combinator: run the core function over the input, append
-- one 'OpResult' (fresh id, kind, lineage, measured 'Meta'). The core
-- functions above are unchanged; the lift only adds provenance.
record :: OpKind -> (a -> IO (b, Meta)) -> Op a b

-- Representative typed ops, each 'record' over its core function. Their JS
-- twins live in src/pipeline/operations.js with the matching expectValue tag.
readOp        :: [Pattern] -> Op () QuadStream
materializeOp :: Op QuadStream Store
selectOp      :: Query -> Op Store Results
constructOp   :: Query -> Op Store QuadStream

-- | A guard is an ordinary 'Op' that reads the lineage and may abort with
-- 'Abort'. rdf-cli has no guard of its own; the plugin rdf-validate has one
-- (it aborts when the latest validation did not conform).
data Abort = Abort OpId String   -- ^ thrown in IO: which op aborted, and why.

-- | Render lineage to PROV-O RDF on demand (opt-in):
--   OpResult -> prov:Activity  (prov:startedAtTime, durationMs/counts as typed literals)
--   inputs   -> prov:used / prov:wasDerivedFrom
-- A monoid homomorphism (Lineage, ++) → (Dataset, ∪): rendering history
-- incrementally as you go equals rendering it all at the end.
provenanceToDataset :: Lineage -> Dataset

--------------------------------------------------------------------------------
-- 5. Library: public surface  (src/index.js)
--
--   import { sources, transforms, sinks, pipeline } from 'rdf-cli'
--
-- Only these four namespaces are exported; command modules stay internal.
-- 'pipeline' is the 'Op' layer above; the others are its building blocks.
--------------------------------------------------------------------------------

--------------------------------------------------------------------------------
-- 6. Foundations
--
-- The vocabulary the sections above use: the RDF data model, stream carriers,
-- format resolution and small utils. Read on demand.
--------------------------------------------------------------------------------

--------------------------------------------------------------------------------
-- RDF core (the RDF/JS data model, as provided by rdf-ext)
--------------------------------------------------------------------------------

type Iri      = String
type Lexical  = String
type LangTag  = String
type Datatype = Iri

data Term
  = NamedNode    Iri
  | BlankNode    String
  | Literal      Lexical (Maybe LangTag) (Maybe Direction) Datatype
  | DefaultGraph                            -- ^ the "no graph" graph term

type Direction = String   -- ^ RDF 1.2 base direction: "ltr" | "rtl"; datatype rdf:dirLangString.

-- | Positional roles are not enforced at the type level here, but the intent is:
-- subject ∈ {NamedNode, BlankNode}, predicate ∈ {NamedNode},
-- object ∈ {NamedNode, BlankNode, Literal}, graph ∈ {NamedNode, BlankNode, DefaultGraph}.
-- RDF/JS represents all positions with the same 'Term' shape; this manifest keeps
-- that shape rather than introducing separate graph/subject/object term wrappers.
-- A literal with a direction keeps it in every conversion (src/terms.js).
-- Language-tagged literals follow RDF/JS: their datatype is rdf:langString; literals
-- without a language tag carry their explicit datatype.
data Quad = Quad
  { subject   :: Term
  , predicate :: Term
  , object    :: Term
  , graph     :: Term
  }

data Dataset     -- ^ @rdf.dataset()@: an in-memory, de-duplicated set of quads.
data Store       -- ^ oxigraph in-memory triplestore (opaque; the SPARQL engine).

-- Terms  (src/terms.js) — the one module of term conversions. Each keeps the
-- direction of a literal.
type ResultTerm = Text   -- ^ one SPARQL JSON results term (uri|bnode|literal|triple).
termInstance :: Term -> Either Error Term        -- ^ any RDF/JS term (oxigraph, n3) → rdf-ext.
decodeTerm   :: ResultTerm -> Either Error Term  -- ^ SPARQL JSON → rdf-ext.
encodeTerm   :: Term -> Either Error ResultTerm  -- ^ rdf-ext → SPARQL JSON.

type Error = String
-- Error policy: this manifest mirrors the current JS surfaces instead of
-- normalizing them away. 'Either Error a' marks explicit throw-like paths,
-- callback fields mark recoverable per-item errors, and noted @process.exit@
-- paths are terminal CLI effects. A future JS cleanup may collapse these into
-- one ExceptT-style layer; the current contract stays precise about reality.

--------------------------------------------------------------------------------
-- Stream carriers (what actually flows over a Unix pipe)
--------------------------------------------------------------------------------

data Stream a    -- ^ async, single-pass sequence.

type QuadStream     = Stream Quad       -- ^ the "dataset stream"; wire encoding = N-Quads.
data Results = Results
  { vars :: [Var]                       -- ^ SELECT projection, including for zero solutions.
  , rows :: Stream Row                  -- ^ Bound RDF terms only; unbound keys are absent.
  }
type PathStream     = Stream FilePath   -- ^ one path per line.
type IriStream      = Stream Iri        -- ^ one IRI per line.
type Row            = [(Var, Term)]     -- ^ one SELECT solution.
type Var            = String
type Line           = String
type Byte           = Int

-- | Logical stream shapes, borrowed as vocabulary from stream types. These are
-- not the CLI wire kinds ('StreamKind', section 1): they describe richer structure inside one
-- dataset-producing operation.
data StreamShape a
  = One a
  | Empty
  | Seq (StreamShape a) (StreamShape a)  -- ^ @s · t@: first @s@, then @t@.
  | Par (StreamShape a) (StreamShape a)  -- ^ @s ‖ t@: independent logical channels.
  | Many (StreamShape a)                 -- ^ @s*@.

--------------------------------------------------------------------------------
-- Formats  (src/formats.js)
--------------------------------------------------------------------------------

type MimeType = String
type Token    = String   -- ^ a user-facing format token, e.g. "ttl", "nq", "trig".
type Sample   = String   -- ^ leading bytes of an input, decoded as text.

nquads, ntriples, turtle, trig :: MimeType

-- | Token (case-insensitive) → MIME type; unknown tokens pass through unchanged.
resolveFormat :: Maybe Token -> Maybe MimeType
-- | By file extension.
guessMimeType :: FilePath -> Maybe MimeType
-- | Content sniffing over the first ~500 bytes (Turtle/JSON-LD/RDF-XML/TriG/N-Quads/N-Triples).
detectFormat  :: Sample -> Maybe MimeType

--------------------------------------------------------------------------------
-- Utils  (src/utils.js)
--------------------------------------------------------------------------------

collectDataset :: QuadStream -> IO Dataset
readLines      :: Stream Byte -> Stream Line     -- ^ trimmed, non-empty lines.

--------------------------------------------------------------------------------
-- 7. Compile-only stubs
--
-- The manifest is signature-level, but keeping it as a valid Haskell module lets
-- lint catch drift. These bindings are deliberately collected here so the algebra
-- above reads as declarations, not implementation.
--------------------------------------------------------------------------------

manifestOnly :: a
manifestOnly = error "signature-level manifest only"

nquads = manifestOnly
ntriples = manifestOnly
turtle = manifestOnly
trig = manifestOnly

resolveFormat = manifestOnly
guessMimeType = manifestOnly
detectFormat = manifestOnly

streamFileQuads = manifestOnly
readFromPaths = manifestOnly
readFromGlob = manifestOnly
readFromStdin = manifestOnly
fetchIri = manifestOnly
fetchIris = manifestOnly
endpointSelect = manifestOnly
endpointConstruct = manifestOnly

fromGraphless = manifestOnly
dropGraph = manifestOnly
skolemize = manifestOnly
filterQuads = manifestOnly
mapQuad = manifestOnly
mapQuads = manifestOnly
canonicalize = manifestOnly
dispatch = manifestOnly
materialize = manifestOnly
select = manifestOnly
construct = manifestOnly
ask = manifestOnly
queryForm = manifestOnly
termInstance = manifestOnly
decodeTerm = manifestOnly
encodeTerm = manifestOnly
reportError = manifestOnly

runConstruct = manifestOnly
chainConstructs = manifestOnly
listIndex = manifestOnly
listIndexGraph = manifestOnly

toReadable = manifestOnly
writeQuads = manifestOnly
loadPrefixes = manifestOnly
triplify = manifestOnly
datasetToString = manifestOnly
writePretty = manifestOnly
bindingToJSONL = manifestOnly
writeBindings = manifestOnly
writeTable = manifestOnly

collectDataset = manifestOnly
readLines = manifestOnly

(>>>) = manifestOnly
resolveInvocation = manifestOnly
externalCommands = manifestOnly
externalPurpose = manifestOnly
purposeOf = manifestOnly
runExternal = manifestOnly
foldPipeline _ _ = manifestOnly   -- eta-expanded: the rank-2 argument must be bound.
record = manifestOnly
readOp = manifestOnly
materializeOp = manifestOnly
selectOp = manifestOnly
constructOp = manifestOnly
provenanceToDataset = manifestOnly
