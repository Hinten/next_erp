/**
 * The layout rules of `lib/amazon`, asserted as raw source text, because
 * breaking any of them fails nothing else:
 *
 *  - Next-free: step 3's functions bundle will import this tree. Only
 *    `core/respond.ts` may import `next/*`, and nothing may reach for the app's
 *    `@/` alias (the admin singleton lives there: `db` is a PARAMETER here);
 *  - no `process.env` read — the environment is a parameter too (`env.ts`);
 *  - the test doubles and fixtures are imported by tests only;
 *  - the routes never import the park (`core/estacionamento.ts`): a refusal at
 *    connect time is a verdict on a consent, never on a stored credential;
 *  - only the context loader reads through the conta cache: the connect flow
 *    must see a delete at once (its re-read decides the credential undo);
 *  - the name of the Admin SDK's TRANSACTION call (the multi-document
 *    read-and-write) appears in NO file of this app, tests and fakes included:
 *    this app opens ZERO transactions (the OAuth seam's redeem and the shared
 *    cliente resolver's are already inventoried in `packages/data`), and
 *    `firestore-transaction-inventory.test.js` greps raw text — a mention, even
 *    in a comment, would demand an inventory class for a site that does not
 *    exist. The word is assembled below so this file does not contain it;
 *  - (step 5, PR 5-d) the app's ONE multi-document atomic write is the order
 *    import's `WriteBatch` (`pedidos/escritaPedido.ts`, each write under its own
 *    precondition): exactly one production module names `.batch(`, and exactly
 *    one names a `getOrder` call (`pedidos/lerPedidoAmazon.ts`), across `lib/`,
 *    `app/`, `functions/src` and `scripts/`;
 *  - (step 2b) the logger stays LIGHT: the transitive relative-import closure of
 *    `core/log.ts`, `core/redacao.ts`, `core/formatoDaRef.ts`, `core/idConta.ts`
 *    and `core/valvulas.ts` never reaches the Admin SDK, the admin data layer,
 *    Next or the app alias; the redactor imports only `zod` and
 *    `@delfrance/core/{wire,documents}`, and the two format modules nothing;
 *  - (step 2b) the observer seam: outside `core/log.ts`, every observer handed to
 *    the package is exactly `criarObservadorAmazon(…)` as imported from the
 *    logger — the whole value, under its own name, never shadowed — at exactly
 *    five sites (step 14's write engine `core/escrita.ts` one of them, and since
 *    W5 the grantless exchange in `core/contexto.ts`), and no
 *    file names the raw event type: it carries the raw query, the credential
 *    ref and the full response text, and only the logger redacts them;
 *  - (step 14, PR 14-b) the package's write-client constructor is named by ONE
 *    production file, the write engine `core/escrita.ts`, across the WHOLE app
 *    (all of `lib/`, `app/`, `functions/`, `scripts/` and `proxy.ts`); `nfe/`
 *    reads no process environment; and `node:crypto` (the NF-e digest's) stays
 *    out of the logger's import closure;
 *  - (step 14, PR 14-c) D11 by construction on the NF-e trigger, which runs on
 *    EVERY `nfev4` write of the project: its closure with its composition root
 *    (type edges walked) is pinned file by file and checked against its OWN
 *    forbidden list — no context, conta read, credential, park, valve, env
 *    reader, write engine, intake, other root, NF-e task module or `pedidos/`
 *    module but the digest, and the SP-API package as TYPES only. It supersedes
 *    14-b's LIGHT check of `nfe/tarefaNfe.ts`, `nfe/motivosNfe.ts` and
 *    `nfe/pedidoNfe.ts`, which sit in that closure. The task-SDK helpers live in
 *    `core/filaTarefas.ts`, the one production importer of the Cloud Tasks SDK
 *    under `lib/amazon`, and every `getFunctions(` root of the app (FIVE since
 *    step 12a, PR 12-c) is pinned to the queue(s) it binds; and each of
 *    the two Delivery calls
 *    (`getInvoiceStatus`, `submitInvoice`) has exactly ONE caller module,
 *    `nfe/entregaAmazon.ts`, across `lib/`, `app/`, `functions/src` and
 *    `scripts/` (tests exempt by construction: they name the helpers to drive
 *    a recording client or an injected fetch);
 *  - (step 2b) no `.message` inside a logger call (any `.info|warn|error(`, or
 *    any non-call line writer), no `console.` anywhere, no `catch` in the
 *    logger or the redactor (they are total by construction), and only the
 *    logger writes a `trechoCorpo` campo;
 *  - (step 2b) the generated leaf inventory keeps its `.prettierignore` and
 *    `.gitattributes` lines, so a regeneration diffs leaf by leaf;
 *  - (step 2b-b) the capture sanitizer (`sanitizacao/**`, `fixtures/**`,
 *    `scripts/sanitizar.ts`) cannot reach a network, a process, a token or
 *    Firestore: its transitive import closure — the allow-listed
 *    `@delfrance/core/*` subpaths walked too, not trusted — holds no network or
 *    process module, no package client, no Admin SDK or admin data layer, none of
 *    the credential modules, and no text that names `fetch` at all, loads code
 *    dynamically, fetches a builtin at run time or reaches a global by a computed
 *    name; every external module it imports is on a short allow-list; and the
 *    committed corpus keeps its `.prettierignore` and `.gitattributes` lines;
 *  - (step 3, PR 3-d) the nested functions codebase (`functions/src`) is the
 *    first production surface outside `lib/` and `app/`, so the `.message`,
 *    seller-id, `trechoCorpo`, `testing/` and conta-cache scans read it too; and
 *    there the app keeps ONE logger: no `firebase-functions` logger import, no
 *    `console.`, and every line written through `LOGGER_STDOUT_AMAZON`;
 *  - (step 5, PR 5-e) the importer SEAM (`notificacoes/destinos.ts`) is imported
 *    only by the functions codebase's two roots; the App Hosting bundle's
 *    closure (the routes, the receiver, its producer and root; the `@/` alias
 *    and type edges walked) never reaches the seam or the importer, and no app
 *    file of it imports the ViaCEP module (packages stay external: the module
 *    itself still loads there, inert, through the `@delfrance/schemas` barrel);
 *    and exactly one production file of the app names that module
 *    (`functions/src/depsLeitura.ts`);
 *  - (step 20) D11 by construction on the conta trigger, which runs on EVERY
 *    conta write of every channel: its transitive import closure (type edges
 *    walked too, so it fails closed) is pinned file by file, reaches no context,
 *    conta read, credential, park, valve, env reader, intake or queue module, and
 *    imports the SP-API package as TYPES only (read off the TypeScript AST);
 *  - (step 15, PR 15-b) `agendamento/` is Next-free, reads no process
 *    environment and never imports the `@/` alias; the write engine has exactly
 *    TWO callers, one per write flow (`nfe/processarNfe.ts`,
 *    `agendamento/executarAgendamento.ts`; three since step 12, PR 12-e1:
 *    `estoque/processarEstoque.ts`); the Restricted Data Token mint and
 *    the Easy Ship bulk are named in production code by ONE module,
 *    `agendamento/easyShipAmazon.ts`, across `lib/`, `app/`, `functions/src` and
 *    `scripts/` (the redactor, the logger's local literal and the sanitizer's
 *    bulk-path rows aside); and the observer seam's engine site stays ONE,
 *    inside its one client builder;
 *  - (step 15, PR 15-c) the scheduling queue has its OWN composition root
 *    (`functions/src/agendadorAgendamento.ts`, the fourth `getFunctions(`
 *    caller); no production file under `agendamento/` makes a Firestore WRITE
 *    call (the task's avisos go through `avisos/avisos.ts`); and neither the NF-e
 *    trigger's D11 closure nor the App Hosting union walk (every entry but the
 *    label route, below) reaches `agendamento/` or that root;
 *  - (step 15, PR 15-d) the label route `POST /api/marketplace/amazon/etiqueta`
 *    is the ONE App Hosting entry allowed to reach the write engine. It gets its
 *    OWN walk and its OWN forbidden list ({@link PROIBIDOS_NA_ROTA_ETIQUETA}): no
 *    importer, no seam, no NF-e submit module, no scheduling task or producer,
 *    no queue producer of this backend, and exactly one file of it names the
 *    write client. The union walk still
 *    refuses the engine and the scheduling modules. The route's own files write
 *    no Firestore document, name no aviso writer and enqueue nothing; and the two
 *    document helpers are named, comments included, by ONE production file,
 *    `agendamento/etiquetaAmazon.ts`;
 *  - (step 12a, PR 12-b) `feeds/` is Next-free, reads no process environment
 *    and never imports the `@/` alias; the write engine's SECOND entry, the
 *    batch entry `executarLoteEscritaAmazon`, has its OWN caller roster, kept
 *    apart from the first entry's; both entries reach the write client through
 *    the engine's one private write helper, so the write-client builder keeps
 *    its three places and the observer seam its engine site;
 *  - (step 12a, PR 12-c) the batch entry's roster is the send handler alone
 *    (`feeds/enviarFeed.ts`); the jobs queue has its OWN composition root
 *    (`functions/src/agendadorEstoque.ts`, the fifth `getFunctions(` caller),
 *    and the App Hosting root binds it too, for the receiver's feed wake-up;
 *    the six feed helpers of the SP-API package are named in production code
 *    by ONE module, `feeds/feedsAmazon.ts` (the redactor aside); the App
 *    Hosting union walk reaches no feed handler — of `feeds/`, only the jobs
 *    producer and the payload contract; and under `feeds/` only the lease I/O
 *    and the record's two writers make a Firestore WRITE call;
 *  - (step 12, PR 12-d) `estoque/` is Next-free, reads no process environment
 *    and never imports the `@/` alias; its PURE half (the nine modules PR 12-d
 *    shipped, and every module not in the I/O half below) imports by value only
 *    its siblings, the shared quantity core, the schemas, the SP-API package,
 *    `zod`, and exactly two named helpers of `@delfrance/data` (`sha256Hex`,
 *    `contaRefForms`) (the order import's resolution and the write engine's
 *    plan as TYPES only; both `@delfrance/data` barrels load Admin modules
 *    transitively, and no pure module calls one); and under it `publicado` is
 *    named by the family projection alone (never a gate);
 *  - (step 12, PR 12-e1) `estoque/`'s I/O half — the resolver, the family
 *    read, the outcome write-back, the producer and the patch task — loads
 *    EXACTLY the modules {@link E_S_EM_ESTOQUE} lists, and no pure module
 *    imports it; `estoque/` is imported by exactly
 *    {@link IMPORTADORES_DE_ESTOQUE}; under it only the write-back (its one
 *    precondition update, since step 13 the shared one it binds) and, since
 *    PR 12-e2, the tick (its lease and its final write on the sync document)
 *    make a Firestore WRITE call;
 *    `listings/listingsAmazon.ts` is the ONE caller of the package's listings
 *    helpers (since step 13, four; every exported function of the package
 *    module, async or not, is either a listed helper or a listed pure one, so
 *    a new one reds until classified); the App Hosting union walk reaches
 *    none of {@link MODULOS_DE_ESTOQUE_FORA_DO_APP_HOSTING}; and the stock root
 *    (`functions/src/agendadorEstoque.ts`) binds the jobs and the stock queues;
 *  - (step 12, PR 12-e2) the tick (`estoque/sincronizacaoEstoque.ts`), the
 *    movement window's reads (`estoque/descobertaFirestore.ts`) and the
 *    recovery delta (`estoque/deltaEstoque.ts`) join that I/O half and the App
 *    Hosting forbidden list; the tick's schedule (`functions/src/sweepEstoque.ts`)
 *    joins the importers of `estoque/` and of the stock root; the tick's own
 *    write calls touch only its sync document (its aviso goes through the
 *    avisos seam), whose handle no other module of `estoque/` names, and it
 *    only READS the conta; a conta's depósito has ONE parse, in
 *    `estoque/familiaEstoque.ts`; and no production module of `estoque/`
 *    names the produto's `integracoesComProduto` (a SKU is found through the
 *    link partition, never through that denormalised list; since step 9b the
 *    pin covers the whole app, below);
 *  - (step 12, PR 12-f) the daily reconcile (`estoque/reconciliacaoEstoque.ts`)
 *    and its drift blocks (`estoque/divergenciasFirestore.ts`) join that I/O
 *    half, its write rosters and the App Hosting forbidden list; the jobs root
 *    (`functions/src/filaLotes.ts`) joins the importers of `estoque/` (it binds
 *    the reconcile's page; the dispatcher imports no fluxo's module); and both
 *    read a stored depósito through the ONE parse. The stock feed provider
 *    (`estoque/provedorLoteEstoque.ts`) joins the I/O half and the App Hosting
 *    forbidden list; the seam (`feeds/destinosLote.ts`) imports it by value, its
 *    ONE fluxo value import; it reads the conta's depósito through the ONE
 *    parse; and it is the recovery delta's caller, so that module needs no
 *    entry of its own in the stock roots' walk. The batch evaluator
 *    (`estoque/avaliacaoLoteEstoque.ts`, shared by a reconcile page and a
 *    window batch's build) joins the I/O half and the App Hosting forbidden
 *    list; the daily schedule (`functions/src/reconciliacaoEstoque.ts`) joins
 *    the importers of `estoque/` and of the stock root; and each reconcile
 *    document has ONE writer: the run's and the request's handles are named by
 *    the reconcile alone (its one tier-1 helper), the drift handle by the block
 *    module alone (an overwrite, read back by id, never queried);
 *  - (step 12, PR 12-g) the manual push route `POST /api/marketplace/amazon/enviar-estoque`
 *    and its body (`estoque/envioManualEstoque.ts`, which joins the I/O half
 *    but NOT the App Hosting forbidden list) sit on the union walk: they reach
 *    the stock producer and its payload, the App Hosting root binds the stock
 *    queue behind its one `getFunctions(` call, and neither file names the
 *    stock valve or its canary, a way to reach Amazon, the quantity or the
 *    anchor list, or makes a write; the body reads the conta's depósito
 *    through the ONE parse.
 *  - (step 13, PR 13-b) the listings flows' shared modules live in `listings/`,
 *    which reaches nothing of `estoque/`, and every production module of it is
 *    in exactly one class: PURE ({@link LISTINGS_PUROS}, held to the stock pure
 *    half's allow-list, which a pure stock module may load), I/O
 *    ({@link E_S_EM_LISTINGS}, each loading EXACTLY its listed modules as
 *    values), or the ONE listings caller; only the outcome write-back makes a
 *    Firestore write ({@link ESCRITORES_EM_LISTINGS}); the App Hosting
 *    forbidden list {@link MODULOS_DE_LISTINGS_FORA_DO_APP_HOSTING} is derived
 *    from the I/O roster (the manual selection read, the producer core and,
 *    since step 11, the batched live read stay reachable, and the manual push
 *    guards scan the selection read as part of that push), and the union walk
 *    reaches none of it; and the `publicado` guard
 *    of `estoque/` scans `listings/` too (the `integracoesComProduto` one, since
 *    step 9b, the whole app).
 *  - (step 13, PRs 13-c, 13-d) `preco/` reaches nothing of `estoque/`, and every
 *    production module of it is PURE ({@link PRECO_PUROS}, held to its own
 *    allow-list) or I/O ({@link E_S_EM_PRECO}, each loading EXACTLY its listed
 *    modules as values) — exactly one; no module of it makes a Firestore write
 *    call (the task writes through the shared write-back and the aviso
 *    raiser); every price comparison lives in `preco/planoPreco.ts`; it is
 *    imported by exactly {@link IMPORTADORES_DE_PRECO}; the write engine's
 *    single-target entry gains the price task as its fourth caller; and the App
 *    Hosting forbidden list {@link MODULOS_DE_PRECO_FORA_DO_APP_HOSTING} is
 *    derived from the I/O roster (the producer stays reachable).
 *  - (step 13, PR 13-e) the run's I/O joins the I/O roster: only the run's one
 *    write and the parts writer make a Firestore write call
 *    ({@link ESCRITORES_EM_PRECO}), and only they name their handles in
 *    `preco/` besides the task's by-id reads; the claim module and the run's
 *    one write stay App-Hosting-reachable ({@link PRECO_NO_APP_HOSTING}), and
 *    the claim's own walk reaches neither the price task, the lease I/O nor
 *    the one listings caller; and a run's page (`execucaoPreco.ts`) is wiring
 *    the jobs root binds, off the App Hosting walk, writing through the run's
 *    one write and the parts writer only.
 *  - (step 13, PR 13-f) the price feed provider (`provedorLotePreco.ts`, the
 *    seam's price row) and the daily price step (`backstopPreco.ts`, which the
 *    daily root imports) join the I/O roster and the App Hosting forbidden
 *    list; neither makes a Firestore write call of its own nor names a handle
 *    but for by-id reads. The provider writes only through the run's one write
 *    (its ledger), the shared write-back and the price aviso raiser; the daily
 *    step imports no sibling of `preco/` at all (it never reads a run).
 *  - (step 13, PR 13-g) the four price routes ({@link ROTAS_DE_PRECO}) are
 *    every route that imports `preco/`, each thin, behind
 *    `PERM.integracao.write`, calling ONE function of their one body
 *    (`preco/envioManualPreco.ts`, App-Hosting-reachable, imported by those
 *    four alone and by no functions root); none of them, their body, the
 *    run's claim module or the shared selection read names a valve, a canary
 *    or the preview flag (comments included), a way to reach Amazon, a price
 *    computation or the task's, the page's, the provider's or the daily step's
 *    entry; none makes a write of its own; and each route's own walk reaches
 *    the body, the claim module and the producers, never the engine, the
 *    price task, a run's page, the parts writer, the provider, the daily
 *    step, the lease I/O or the one listings caller.
 *  - (step 9b) no production file of the WHOLE app names the produto's
 *    `integracoesComProduto` but the anchor binding
 *    ({@link BINDING_DA_ANCORA}), which names it exactly once (comments
 *    stripped): no backend reads that denormalised list, and a step that needs
 *    it elsewhere revisits the pin in its own plan. The anchor trigger's import
 *    closure, with the binding, is pinned file by file against its OWN
 *    forbidden list ({@link PROIBIDOS_NO_GATILHO_ANCORA}: the conta trigger's,
 *    plus every flow folder, the write engine and the task-SDK helpers), and
 *    the binding sits on the App Hosting forbidden list.
 *  - (step 10, PR 10-c1) `definicoes/` is Next-free, reads no process
 *    environment and never imports the `@/` alias;
 *    {@link CHAMADOR_DAS_DEFINICOES} is the ONE caller of the package's three
 *    Product Type Definitions helpers (the pre-signed schema link never leaves
 *    it); the stored-schema handle is named by {@link ESCRITOR_DAS_DEFINICOES}
 *    alone; the editor switch is named by the valves' module and read by the
 *    service's authorization and, since step 11, by the live read's body alone;
 *    and both triggers' forbidden lists refuse `definicoes/`.
 *  - (step 10, PR 10-c2) the listing editor's two read routes are thin, ask
 *    for BOTH permission bits in one call before the body, and bind ONE body
 *    ({@link CORPO_DAS_ROTAS_DE_DEFINICAO}), imported by those two routes
 *    alone across the app, as the service is by the body alone; the body opens
 *    the editor through `autorizarPeloEditor` alone (never the switch's name or
 *    reader, never the read switch), keeps ONE module-scope read cache and
 *    never copies a kept answer; the union walk above reaches both routes.
 *  - (step 11, PR 11-e2) `anunciosAoVivo/` is Next-free, reads no process
 *    environment, never imports the `@/` alias, writes no document and names no
 *    listing patch; its route is thin, asks for BOTH bits in one call, and is
 *    the ONE importer of {@link CORPO_AO_VIVO}, which on the App Hosting walk is
 *    the ONE caller of the batched live read (one read at a time, by its turn);
 *    the triggers' forbidden lists refuse the folder.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CAMINHO_RECEPTOR_AMAZON } from '@delfrance/schemas';

const RAIZ_LIB = fileURLToPath(new URL('.', import.meta.url));
const RAIZ_APP = fileURLToPath(new URL('../..', import.meta.url));
const RAIZ_REPO = fileURLToPath(new URL('../../../..', import.meta.url));

function arquivosTs(dir: string): string[] {
  const saida: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.next' || e.name === '.turbo') continue;
    const caminho = join(dir, e.name);
    if (e.isDirectory()) saida.push(...arquivosTs(caminho));
    else if (/\.(ts|tsx|mjs)$/.test(e.name)) saida.push(caminho);
  }
  return saida;
}

const rel = (p: string) => relative(RAIZ_LIB, p).split(sep).join('/');
const relApp = (p: string) => relative(RAIZ_APP, p).split(sep).join('/');
const ehTeste = (p: string) => p.endsWith('.test.ts');

/** The nested functions codebase's sources (PR 3-d): a production surface outside `lib/` and `app/`. */
const RAIZ_FUNCOES = join(RAIZ_APP, 'functions', 'src');

/** Its PRODUCTION files (tests excluded), absolute. */
const fontesDasFuncoes = () => arquivosTs(RAIZ_FUNCOES).filter((p) => !ehTeste(p));

/** Every PRODUCTION file under `lib/amazon`, `app/` and `functions/src`, absolute. */
const fontesDeProducaoDoApp = () =>
  [
    ...arquivosTs(RAIZ_LIB),
    ...arquivosTs(join(RAIZ_APP, 'app')),
    ...arquivosTs(RAIZ_FUNCOES),
  ].filter((p) => !ehTeste(p));

/** The source without its comments (the TypeScript printer), so prose cannot trip a code rule. */
function semComentarios(texto: string): string {
  const fonte = ts.createSourceFile('x.ts', texto, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  return ts.createPrinter({ removeComments: true }).printFile(fonte);
}

/* ------------------------------ import closure ----------------------------- */

/** Every module specifier in a source text: `from '…'`, `import '…'`, `import('…')`. */
function especificadores(texto: string): string[] {
  const saida: string[] = [];
  const re =
    /\bfrom\s+['"]([^'"]+)['"]|\bimport\s+['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const m of texto.matchAll(re)) saida.push(m[1] ?? m[2] ?? m[3] ?? '');
  return saida;
}

/** A source text by its path relative to `lib/amazon`, or `null`. */
type LeitorDeFonte = (caminho: string) => string | null;

const lerDoDisco: LeitorDeFonte = (caminho) => {
  const absoluto = join(RAIZ_LIB, ...caminho.split('/'));
  return existsSync(absoluto) ? readFileSync(absoluto, 'utf8') : null;
};

/** The same, by path relative to the APP root (`scripts/…`, `lib/amazon/…`). */
const lerDoApp: LeitorDeFonte = (caminho) => {
  const absoluto = join(RAIZ_APP, ...caminho.split('/'));
  return existsSync(absoluto) ? readFileSync(absoluto, 'utf8') : null;
};

/** A non-relative specifier as a source path the walk enters too, or `null` to leave it external. */
type ResolvedorDePacote = (espec: string) => string | null;

/**
 * Where a RELATIVE specifier in `arquivo` lands: the first of `.ts`, `.tsx`,
 * `/index.ts` that exists, else the bare normalized path (which reads as
 * nothing). ONE resolution, shared by the walk and by {@link violacoesD11}'s
 * "was it walked?" check, so the two cannot drift apart.
 */
function resolverRelativo(arquivo: string, espec: string, ler: LeitorDeFonte): string {
  const base = posix.normalize(posix.join(posix.dirname(arquivo), espec));
  return [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((c) => ler(c) !== null) ?? base;
}

/**
 * The transitive closure of RELATIVE imports from `entradas`: every file
 * reached, and every non-relative specifier any of them imports. A relative
 * import that resolves to no file is reported as `?<path>` — fail closed. With
 * `resolver`, a non-relative specifier it maps to a source file is ALSO walked
 * (it stays in `externos`, so it still has to be allow-listed).
 */
function fechoDeImportacoes(
  entradas: readonly string[],
  ler: LeitorDeFonte,
  resolver: ResolvedorDePacote = () => null,
): { arquivos: string[]; externos: string[] } {
  const arquivos: string[] = [];
  const externos = new Set<string>();
  const pendentes = [...entradas];
  while (pendentes.length > 0) {
    const arquivo = pendentes.pop() ?? '';
    if (arquivos.includes(arquivo)) continue;
    const texto = ler(arquivo);
    if (texto === null) {
      externos.add(`?${arquivo}`);
      continue;
    }
    arquivos.push(arquivo);
    for (const espec of especificadores(texto)) {
      if (!espec.startsWith('.')) {
        externos.add(espec);
        const pacote = resolver(espec);
        if (pacote !== null) pendentes.push(pacote);
        continue;
      }
      pendentes.push(resolverRelativo(arquivo, espec, ler));
    }
  }
  return { arquivos: arquivos.sort(), externos: [...externos].sort() };
}

/** What the logger's closure may never reach. */
const proibidoNoFecho = (espec: string) =>
  espec.startsWith('?') ||
  espec.startsWith('firebase-admin') ||
  espec.startsWith('@delfrance/data') ||
  espec.startsWith('next') ||
  espec.startsWith('@/');

/**
 * The logger's entry points, and the valves', which step 3's functions bundle
 * imports too. `env.ts` is reached (type-only, from the valves).
 */
const ENTRADAS_DO_FECHO = [
  'core/log.ts',
  'core/redacao.ts',
  'core/formatoDaRef.ts',
  'core/idConta.ts',
  'core/valvulas.ts',
];

/* ------------------------------ the sanitizer ------------------------------ */

/** Node modules that open a connection or start a process, with or without `node:`. */
const MODULOS_DE_REDE_OU_PROCESSO = new Set([
  'http',
  'https',
  'http2',
  'net',
  'tls',
  'dns',
  'dgram',
  'child_process',
  'worker_threads',
  'cluster',
]);

/** What the sanitizer's closure may never import, even if it were allow-listed. */
function proibidoNoSanitizador(espec: string): boolean {
  const modulo = espec.replace(/^node:/, '').split('/')[0] ?? '';
  return (
    espec.startsWith('?') ||
    espec.startsWith('firebase-admin') ||
    espec.startsWith('@delfrance/data') ||
    espec === '@delfrance/integrations-amazon-sp-api' ||
    espec.startsWith('@delfrance/integrations-amazon-sp-api/') ||
    espec.startsWith('next') ||
    espec.startsWith('@/') ||
    espec === 'undici' ||
    MODULOS_DE_REDE_OU_PROCESSO.has(modulo)
  );
}

/**
 * The ONLY external modules the sanitizer's closure imports. Fail closed: a new
 * one fails this test until it is added here, in review.
 */
const EXTERNOS_DO_SANITIZADOR = new Set([
  'zod',
  '@delfrance/core/wire',
  '@delfrance/core/documents',
  'node:fs',
  'node:path',
  'node:url',
  'node:crypto',
]);

/** The modules that hold the credential, the context, the park or Firestore handles. */
const MODULOS_DE_CREDENCIAL = [
  'core/credentialStore',
  'core/contexto',
  'core/estacionamento',
  'core/refCredencial',
  'core/contas',
].map((m) => `lib/amazon/${m}.ts`);

/**
 * Text that calls the network or loads code the import scan cannot see: ANY
 * reference to the global `fetch` (a call, but also this repo's own injection
 * idiom — a `f: typeof fetch = fetch` default, `const f = globalThis.fetch`,
 * `{ fetch }` — which a call-only pattern misses), a builtin fetched at run time
 * (`process.getBuiltinModule`, `process.binding`), and a global or `process`
 * member reached by a computed name (`globalThis['fe' + 'tch']`), which no
 * name-based pattern could follow.
 */
const CHAMADAS_PROIBIDAS = [
  /\bfetch\b/,
  /\brequire\s*\(/,
  /\bcreateRequire\b/,
  /\bimport\s*\(\s*[^'"\s)]/,
  /\bXMLHttpRequest\b/,
  /\bWebSocket\b/,
  /\bgetBuiltinModule\b/,
  /\bprocess\s*\.\s*_?(?:linked)?[bB]inding\b/,
  /\b(?:globalThis|global|self|window|process)\s*(?:\?\.\s*)?\[/,
];

/** The workspace package the sanitizer's closure may import subpaths of (all allow-listed above). */
const PREFIXO_CORE = '@delfrance/core/';
/** Its `exports` map, read from its manifest: `./wire` → `./src/wire/index.ts`. */
const EXPORTACOES_DO_CORE = z
  .object({ exports: z.record(z.string(), z.string()) })
  .parse(
    JSON.parse(readFileSync(join(RAIZ_REPO, 'packages', 'core', 'package.json'), 'utf8')),
  ).exports;

/**
 * `@delfrance/core/<sub>` → its source file, relative to the APP root, so the
 * walk enters the package instead of trusting it: a `fetch` added there would
 * otherwise reach the sanitizer unseen.
 */
const resolverPacoteDoSanitizador: ResolvedorDePacote = (espec) => {
  if (!espec.startsWith(PREFIXO_CORE)) return null;
  const alvo = EXPORTACOES_DO_CORE[`./${espec.slice(PREFIXO_CORE.length)}`];
  return alvo === undefined ? null : posix.join('../../packages/core', alvo);
};

/** A file outside the app (a walked package): its doc comments discuss `fetch()` legitimately. */
const ehDePacote = (arquivo: string) => arquivo.startsWith('../');

/**
 * Why the closure from `entradas` (app-relative paths) breaks the sanitizer's
 * isolation; empty when it does not. The app's own files are scanned raw (a
 * comment that spells a call fails too); a walked package's, without comments.
 */
function violacoesDoSanitizador(
  entradas: readonly string[],
  lerBruto: LeitorDeFonte,
  resolver: ResolvedorDePacote = resolverPacoteDoSanitizador,
): string[] {
  const ler: LeitorDeFonte = (caminho) => {
    const texto = lerBruto(caminho);
    return texto !== null && ehDePacote(caminho) ? semComentarios(texto) : texto;
  };
  const fecho = fechoDeImportacoes(entradas, ler, resolver);
  const violacoes: string[] = [];
  for (const espec of fecho.externos) {
    if (proibidoNoSanitizador(espec)) violacoes.push(`imports ${espec}`);
    else if (!EXTERNOS_DO_SANITIZADOR.has(espec)) {
      violacoes.push(`imports ${espec} (not allow-listed)`);
    }
  }
  for (const arquivo of fecho.arquivos) {
    if (MODULOS_DE_CREDENCIAL.includes(arquivo)) violacoes.push(`reaches ${arquivo}`);
    const texto = ler(arquivo) ?? '';
    for (const re of CHAMADAS_PROIBIDAS) {
      if (re.test(texto)) violacoes.push(`${arquivo} matches ${re.source}`);
    }
  }
  return violacoes;
}

const WIRE = 'apps/amazon/lib/amazon/fixtures/__wire__';
const LINHA_WIRE_PRETTIER = `${WIRE}/`;
const LINHA_WIRE_ATRIBUTOS = `${WIRE}/** text eol=lf`;

/* ------------------------------ observer seam ------------------------------ */

/** The one file allowed to see the raw call event and build an observer. */
const ARQUIVO_DO_LOGGER = 'lib/amazon/core/log.ts';
/** The logger as a module, relative to the app root (`@/` resolves there). */
const MODULO_DO_LOGGER = 'lib/amazon/core/log';
const PROPRIEDADE = 'onChamada: ';
const SEAM_OK = `${PROPRIEDADE}criarObservadorAmazon(`;

/**
 * The index of the `)` that closes the `(` at `abre`, skipping quoted text, or
 * -1 when it never closes.
 */
function fimDaChamada(texto: string, abre: number): number {
  let nivel = 0;
  let aspas: string | null = null;
  for (let i = abre; i < texto.length; i++) {
    const c = texto[i];
    if (aspas !== null) {
      if (c === '\\') i++;
      else if (c === aspas) aspas = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') aspas = c;
    else if (c === '(') nivel += 1;
    else if (c === ')') {
      nivel -= 1;
      if (nivel === 0) return i;
    }
  }
  return -1;
}

/** A specifier as an app-relative module path (`@/x` → `x`, `./x` against the file). */
function moduloDe(arquivo: string, espec: string): string {
  if (espec.startsWith('@/')) return espec.slice(2);
  if (espec.startsWith('.')) return posix.normalize(posix.join(posix.dirname(arquivo), espec));
  return espec;
}

/**
 * Why a source text (`arquivo` relative to the app root) breaks the observer
 * seam; empty when it does not.
 *
 * 1. Every `onChamada` is `onChamada: criarObservadorAmazon(…)`, and that call
 *    is the WHOLE value: the next token after its closing `)` is `,` or `}` —
 *    so `criarObservadorAmazon(…) && ((e) => …)` cannot slip an inline
 *    observer in.
 * 2. A file that has the seam imports `criarObservadorAmazon` under its own
 *    name from the logger module, and every other mention of the name is one of
 *    its seam calls — so a local function, a parameter or a renamed import of
 *    the same name cannot stand in for it.
 * 3. No file names the raw event type.
 */
function violacoesDoSeam(arquivo: string, texto: string): string[] {
  if (arquivo === ARQUIVO_DO_LOGGER) return [];
  const violacoes: string[] = [];
  const chamadas = new Set<number>();
  let i = texto.indexOf('onChamada');
  while (i !== -1) {
    if (!texto.startsWith(SEAM_OK, i)) {
      violacoes.push(`${arquivo}: onChamada at ${String(i)} is not ${SEAM_OK}…)`);
    } else {
      const nome = i + PROPRIEDADE.length;
      chamadas.add(nome);
      const fim = fimDaChamada(texto, i + SEAM_OK.length - 1);
      const depois =
        fim === -1
          ? ''
          : texto
              .slice(fim + 1)
              .trimStart()
              .charAt(0);
      if (depois !== ',' && depois !== '}') {
        violacoes.push(`${arquivo}: the observer at ${String(nome)} is not the whole value`);
      }
    }
    i = texto.indexOf('onChamada', i + 1);
  }
  if (chamadas.size > 0) {
    const importacoes: (readonly [number, number])[] = [];
    for (const m of texto.matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
      const nomes = (m[1] ?? '').split(',').map((n) => n.trim());
      if (
        nomes.includes('criarObservadorAmazon') &&
        moduloDe(arquivo, m[2] ?? '') === MODULO_DO_LOGGER
      ) {
        importacoes.push([m.index, m.index + m[0].length]);
      }
    }
    const fora = [...texto.matchAll(/\bcriarObservadorAmazon\b/g)]
      .map((m) => m.index)
      .filter((j) => !chamadas.has(j) && !importacoes.some(([a, b]) => j >= a && j < b));
    if (importacoes.length === 0 || fora.length > 0) {
      violacoes.push(
        `${arquivo}: criarObservadorAmazon is not the logger's (imported from it: ${String(importacoes.length > 0)}; other mentions at ${fora.join(', ') || 'none'})`,
      );
    }
  }
  if (/\bChamadaAmazon\b/.test(texto)) violacoes.push(`${arquivo}: names ChamadaAmazon`);
  return violacoes;
}

/* --------------------------- no `.message` logged -------------------------- */

/**
 * Every way a line is written here: ANY `.info(` / `.warn(` / `.error(` call —
 * on `logger`, `LOGGER_STDOUT_AMAZON`, `deps.logger?`, or the object
 * `warnNaoTipado(…)` returns — plus the three non-call line writers (the valve's
 * run-start line takes an envelope a caller fills) and the step-4 poll's own
 * line writer (`registrarPoll`, `pedidos/pollPedidos.ts`), whose campos would
 * otherwise reach `registrarEventoAmazon` unread by these scans. Fail closed: a
 * receiver of another name is still a logger call to this scan.
 */
const CHAMADA_DE_LOG =
  /(?:\.(?:info|warn|error)|\b(?:registrarEventoAmazon|registrarChamadaBloqueadaAmazon|registrarValvulaAmazon|registrarPoll))\(/g;

/**
 * Logger calls whose argument list reads a `.message` (an `AmazonError` message
 * embeds the request path, which can carry a seller id; a Firestore one, a
 * document path). An unbalanced call is read to the end of the text: fail
 * closed.
 */
function mensagensLogadas(arquivo: string, texto: string): string[] {
  const achados: string[] = [];
  for (const m of texto.matchAll(CHAMADA_DE_LOG)) {
    const abre = m.index + m[0].length - 1;
    const fim = fimDaChamada(texto, abre);
    const argumentos = texto.slice(abre, fim === -1 ? texto.length : fim + 1);
    if (/\.message\b/.test(argumentos)) achados.push(`${arquivo}: ${m[0]} at ${String(m.index)}`);
  }
  return achados;
}

/* ------------------------ step 3: the seller id, the SDK ------------------------ */

/**
 * The seller id under each of its five spellings: ours (`sellerId`), the stored
 * field (`selling_partner_id`), the push's (`SellerId`), and the local the OAuth
 * callback and the vínculo code name it by (`sellingPartnerId`,
 * `SellingPartnerId`). The `\b` keeps a longer name (`sellingPartnerIdValido`,
 * `contasPorSellingPartnerId`) out.
 */
const NOME_DE_SELLER_ID =
  /\b(?:sellerId|SellerId|selling_partner_id|sellingPartnerId|SellingPartnerId)\b/;

/**
 * Logger calls whose argument list names the seller id (step 3): a seller id is
 * never logged — by value, by key, or as a word in the message. The
 * `.message` scan's shape: every way a line is written, read to the matching
 * `)`, an unbalanced call to the end of the text (fail closed).
 */
function sellersLogados(arquivo: string, texto: string): string[] {
  const achados: string[] = [];
  for (const m of texto.matchAll(CHAMADA_DE_LOG)) {
    const abre = m.index + m[0].length - 1;
    const fim = fimDaChamada(texto, abre);
    const argumentos = texto.slice(abre, fim === -1 ? texto.length : fim + 1);
    if (NOME_DE_SELLER_ID.test(argumentos))
      achados.push(`${arquivo}: ${m[0]} at ${String(m.index)}`);
  }
  return achados;
}

/**
 * The ONE production module under `lib/amazon` that may import the Cloud Tasks
 * SDK: the shared task-SDK helpers (step 14, PR 14-c — moved there out of the
 * reads-queue producer `notificacoes/agendador.ts`, which re-exports them).
 */
const IMPORTADOR_DO_SDK_DE_TAREFAS = 'core/filaTarefas.ts';

/**
 * Of `fontes` (paths relative to `lib/amazon`, with their text), the PRODUCTION
 * files that import `firebase-admin/functions` (type-only included: fail
 * closed). Tests and `testing/**` are exempt — `testing/falhaDeEnfileiramento.ts`
 * must build the SDK's own classes.
 */
function importadoresDoSdkDeTarefas(fontes: readonly (readonly [string, string])[]): string[] {
  return fontes
    .filter(([caminho]) => !ehTeste(caminho) && !caminho.startsWith('testing/'))
    .filter(([, texto]) => especificadores(texto).includes('firebase-admin/functions'))
    .map(([caminho]) => caminho)
    .sort();
}

/**
 * The App Hosting composition root of the reads queue (3-c), since step 14 (PR
 * 14-d) of the NF-e queue's re-drive producer, since step 12a (PR 12-c) of the
 * jobs queue's feed wake-up, and since step 12 (PR 12-g) of the stock queue's
 * manual push: one of the app's five `getFunctions(` callers.
 */
const ARQUIVO_RAIZ_DA_FILA = 'lib/firebase/filaLeitura.ts';

/** The push receiver's route and body, relative to the app root (3-c). */
const ARQUIVOS_DO_RECEPTOR = [
  'app/api/webhooks/amazon/route.ts',
  'lib/amazon/notificacoes/receptor.ts',
] as const;

/** What the receiver may never import DIRECTLY: the conta context, the conta reads, the park, the Amazon client. */
const MODULOS_PROIBIDOS_NO_RECEPTOR = [
  'lib/amazon/core/contexto',
  'lib/amazon/core/contas',
  'lib/amazon/core/estacionamento',
];

/**
 * The receiver's forbidden direct imports (`arquivo` relative to the app
 * root): a relative or `@/` specifier that resolves to one of
 * {@link MODULOS_PROIBIDOS_NO_RECEPTOR}, or the Amazon package at all.
 */
function importacoesProibidasNoReceptor(arquivo: string, texto: string): string[] {
  return especificadores(texto)
    .filter((espec) => {
      if (espec === '@delfrance/integrations-amazon-sp-api') return true;
      if (espec.startsWith('@delfrance/integrations-amazon-sp-api/')) return true;
      if (!espec.startsWith('.') && !espec.startsWith('@/')) return false;
      return MODULOS_PROIBIDOS_NO_RECEPTOR.includes(moduloDe(arquivo, espec));
    })
    .map((espec) => `${arquivo} imports ${espec}`);
}

/** A CALL of the Admin SDK's `getFunctions` (comments aside): only a composition root binds the queue. */
const chamaGetFunctions = (texto: string) => /\bgetFunctions\s*\(/.test(semComentarios(texto));

/** The functions codebase's composition root of the reads queue (3-d): a second `getFunctions(` caller. */
const ARQUIVO_RAIZ_DA_FILA_FUNCOES = 'functions/src/agendador.ts';

/** The functions codebase's composition root of the NF-e queue (step 14, PR 14-c): the THIRD caller. */
const ARQUIVO_RAIZ_DA_FILA_NFE = 'functions/src/agendadorNfe.ts';

/**
 * The functions codebase's composition root of the Easy Ship scheduling queue
 * (step 15, PR 15-c): the FOURTH caller, never a second builder in the NF-e
 * root, whose closure the NF-e trigger's D11 guard pins file by file.
 */
const ARQUIVO_RAIZ_DA_FILA_AGENDAMENTO = 'functions/src/agendadorAgendamento.ts';

/**
 * The functions codebase's composition root of the stock flow (step 12a, PR
 * 12-c: the jobs queue; step 12, PR 12-e1: the stock queue too): the FIFTH
 * caller, for the feed handlers' own enqueues, the patch task's own and the
 * feed providers' (`functions/src/filaLotes.ts`'s seam root). Its own file,
 * never a producer added to another root, whose closure would then reach the
 * feed core or the stock flow.
 */
const ARQUIVO_RAIZ_DO_AGENDADOR_ESTOQUE = 'functions/src/agendadorEstoque.ts';

/**
 * Each composition root and the queue(s) it binds, by the path builders it
 * calls: a root that binds another root's queue — the NF-e producer added to
 * the functions codebase's reads-queue root, whose closure the NF-e trigger
 * must never reach — is a different file than this table says. The App
 * Hosting root binds FOUR queues (since step 14, PR 14-d: the re-drive route's
 * NF-e producer; since step 12a, PR 12-c: the receiver's feed wake-up onto the
 * jobs queue; since step 12, PR 12-g: the manual push route's stock producer),
 * behind its ONE `getFunctions(` call (`lib/firebase/filaLeitura.test.ts` pins
 * the single call); the stock root binds TWO (since step 12, PR 12-e1: the
 * stock queue beside the jobs queue), behind its own one call
 * (`functions/src/agendadorEstoque.test.ts`).
 */
const FILAS_DE_CADA_RAIZ: Readonly<Record<string, readonly string[]>> = {
  [ARQUIVO_RAIZ_DA_FILA]: [
    'caminhoDaFilaAmazon',
    'caminhoDaFilaEstoqueAmazon',
    'caminhoDaFilaLotesAmazon',
    'caminhoDaFilaNfeAmazon',
  ],
  [ARQUIVO_RAIZ_DA_FILA_FUNCOES]: ['caminhoDaFilaAmazon'],
  [ARQUIVO_RAIZ_DA_FILA_NFE]: ['caminhoDaFilaNfeAmazon'],
  [ARQUIVO_RAIZ_DA_FILA_AGENDAMENTO]: ['caminhoDaFilaAgendamentoAmazon'],
  [ARQUIVO_RAIZ_DO_AGENDADOR_ESTOQUE]: ['caminhoDaFilaEstoqueAmazon', 'caminhoDaFilaLotesAmazon'],
};

/** The queue-path builders a source CALLS (comments aside), sorted and deduplicated. */
function filasDaRaiz(texto: string): string[] {
  const nomes = [...semComentarios(texto).matchAll(/\b(caminhoDaFila\w*)\s*\(/g)].map(
    (m) => m[1] ?? '',
  );
  return [...new Set(nomes)].sort();
}

/* --------------------- step 3 (3-d): the functions codebase --------------------- */

/**
 * Does a source import the test doubles or fixtures (`lib/amazon/testing/…`), by
 * any path — relative, `@/`, or a dynamic `import()`? Production code never
 * does: a fake Firestore in the deploy bundle is a fake Firestore in production.
 */
const importaDoublesDeTeste = (texto: string) =>
  especificadores(texto).some((espec) => /(?:^|\/)amazon\/testing(?:\/|$)/.test(espec));

/**
 * Why a `functions/src` source opens a SECOND logger (run on comment-free
 * code; empty when it does not). `apps/amazon` has ONE logger
 * (`core/log.ts`), and Loja Integrada's functions root — the precedent — logs
 * through `firebase-functions`' `logger`, so the copy is the likely mistake:
 *
 * - a named `logger` import (any alias) from `firebase-functions` or any subpath;
 * - any import of a `…/logger` subpath (its `info`/`warn`/`error`, or the
 *   `compat` module that patches `console`);
 * - a namespace, default or side-effect import of `firebase-functions*`, or a
 *   run-time `import()`/`require()` of it — each reaches the logger by another
 *   name, and this codebase needs none of them (fail closed);
 * - any `console.`.
 */
function loggersParalelos(texto: string): string[] {
  const codigo = semComentarios(texto);
  const achados: string[] = [];
  for (const m of codigo.matchAll(
    /\bimport\s+(?:type\s+)?([^'";]*?)\s*from\s*['"](firebase-functions(?:\/[^'"]*)?)['"]/g,
  )) {
    const clausula = (m[1] ?? '').trim();
    const espec = m[2] ?? '';
    if (/(?:^|\/)logger(?:\/|$)/.test(espec)) achados.push(`${espec}: the logger module`);
    else if (/\*\s*as\b/.test(clausula)) achados.push(`${espec}: a namespace import`);
    else if (/^[A-Za-z_$][\w$]*\s*(?:,|$)/.test(clausula))
      achados.push(`${espec}: a default import`);
    else if (/\{[^}]*\blogger\b[^}]*\}/.test(clausula)) achados.push(`${espec}: imports logger`);
  }
  for (const m of codigo.matchAll(/\bimport\s*['"](firebase-functions[^'"]*)['"]/g)) {
    achados.push(`${m[1] ?? ''}: a side-effect import`);
  }
  for (const m of codigo.matchAll(/\b(?:import|require)\(\s*['"](firebase-functions[^'"]*)['"]/g)) {
    achados.push(`${m[1] ?? ''}: loaded at run time`);
  }
  if (/\bconsole\./.test(codigo)) achados.push('console.');
  return achados;
}

/** The non-call line writers, whose FIRST argument is the logger they write through. */
const ESCRITOR_COM_LOGGER =
  /^(?:registrarEventoAmazon|registrarChamadaBloqueadaAmazon|registrarValvulaAmazon)\($/;

/**
 * Every log call in a `functions/src` source (comment-free code) — any
 * `.info|warn|error(` or non-call writer, {@link CHAMADA_DE_LOG} — and those
 * that do NOT go through the app's stdout sink: a method call on anything but
 * `LOGGER_STDOUT_AMAZON`, or a writer whose first argument is anything else. A
 * writer handed a second logger is still a second logger.
 */
function chamadasDeLogNasFuncoes(
  arquivo: string,
  texto: string,
): { chamadas: number; fora: string[] } {
  const codigo = semComentarios(texto);
  let chamadas = 0;
  const fora: string[] = [];
  for (const m of codigo.matchAll(CHAMADA_DE_LOG)) {
    chamadas += 1;
    if (!ESCRITOR_COM_LOGGER.test(m[0])) {
      if (!/\bLOGGER_STDOUT_AMAZON\s*$/.test(codigo.slice(0, m.index))) {
        fora.push(`${arquivo}: ${m[0]} at ${String(m.index)} is not on LOGGER_STDOUT_AMAZON`);
      }
      continue;
    }
    const abre = m.index + m[0].length - 1;
    const fim = fimDaChamada(codigo, abre);
    const primeiro = codigo
      .slice(abre + 1, fim === -1 ? codigo.length : fim)
      .split(',')[0]
      ?.trim();
    if (primeiro !== 'LOGGER_STDOUT_AMAZON') {
      fora.push(`${arquivo}: ${m[0]} at ${String(m.index)} writes through ${primeiro ?? '?'}`);
    }
  }
  return { chamadas, fora };
}

/**
 * A LOCAL crypto compare in the receiver (run on comment-free source): the
 * primitives a hand-rolled key check would reach for, WebCrypto's `subtle`, or
 * any import of `crypto` / `node:crypto`. The receiver compares the relay key
 * only through the shared `verifyStaticSecret` (#1431).
 */
const CRIPTO_LOCAL =
  /\b(?:timingSafeEqual|createHmac|createHash|subtle)\b|['"](?:node:)?crypto['"]/;

/* ------------------------- step 4 (4-a): the backstop poll ------------------------- */

/** The ONE module that may call `searchOrders` (step-3/4 plan §3 decision 21). */
const CHAMADOR_DE_SEARCH_ORDERS = 'lib/amazon/pedidos/pollPedidos.ts';

/**
 * The ONE other module allowed to call `searchOrders`: the operator's read-only
 * "pedidos a despachar" report (`scripts/pedidos-a-despachar.ts`). Allowed
 * because it cannot take the poll's tokens or move anything: it reads a conta
 * only when that conta has NO `pollPedidosAmazon` document (`poll-ativo`
 * otherwise, zero calls), and it makes no Firestore write call (both pinned
 * below). Any third caller still reds.
 */
const RELATORIO_DE_SEARCH_ORDERS = 'lib/amazon/pedidos/pedidosADespacharRelatorio.ts';

/**
 * Files that NAME `searchOrders` without calling it, each with why: the log and
 * fixture redactor keys its allow-list tables by the operation and its path
 * (its import closure is pinned to `zod` and `@delfrance/core/*` above, so it
 * cannot reach a client).
 */
const NOMEIAM_SEARCH_ORDERS_SEM_CHAMAR = ['lib/amazon/core/redacao.ts'];

/**
 * A `searchOrders` call site, in comment-free code: the package's helper, its
 * path constant, its operation-name constant, its page schema (a direct
 * `cliente.get` needs it), the bare list path as a WHOLE string (a `getOrder`
 * path continues with `/`), or the operation name handed to a client. Any one
 * is enough to spend the poll's tokens: the bucket refills ≈ 5 per tick per app
 * and seller, so a second caller makes the poll throttle itself.
 */
const CHAMADA_DE_SEARCH_ORDERS =
  /\bbuscarPedidosAtualizados\b|\bbuscarPedidosADespachar\b|\bCAMINHO_SEARCH_ORDERS\b|\bOPERACAO_SEARCH_ORDERS\b|\brespostaSearchOrdersSchema\b|['"`]\/orders\/2026-01-01\/orders['"`]|['"`]searchOrders['"`]/;

/**
 * What the single-caller scan reads: every production file of the app PLUS its
 * `scripts/`, the natural home of a one-off verification script (the W7
 * listing must never call `searchOrders` while the poll runs). Only this scan
 * is widened; the others keep their scope.
 */
const fontesDoChamadorDeSearchOrders = () => [
  ...fontesDeProducaoDoApp(),
  ...arquivosTs(join(RAIZ_APP, 'scripts')).filter((p) => !ehTeste(p)),
];

const nomeiaSearchOrders = (texto: string) => CHAMADA_DE_SEARCH_ORDERS.test(semComentarios(texto));

/* ------------------------- step 5 (5-d): the order import ------------------------- */

/** The ONE module that may call `getOrder` (plan §2.2: a W7 script can spend none of it). */
const CHAMADOR_DE_GET_ORDER = 'lib/amazon/pedidos/lerPedidoAmazon.ts';

/**
 * Files that NAME `getOrder` without calling it, each with why: the log and
 * fixture redactor keys its allow-list tables by the operation (its closure is
 * pinned to `zod` and `@delfrance/core/*` above), the test-only fixtures
 * build a call line for the logger's tests (`testing/` is imported by tests
 * only, pinned above), and the PURE freight module (PR 7) stamps the
 * operation's name as the `fonte` of a package diary row — it loads nothing of
 * the SP-API package but types, and no context (pinned below), so it cannot call.
 */
const NOMEIAM_GET_ORDER_SEM_CHAMAR = [
  'lib/amazon/core/redacao.ts',
  'lib/amazon/frete/estadoFreteAmazon.ts',
  'lib/amazon/testing/fixtures.ts',
];

/**
 * A `getOrder` call site, in comment-free code: the package's helper, its path
 * builder, its operation-name constant, its response schema (a direct
 * `cliente.get` needs it), or the operation name handed to a client.
 */
const CHAMADA_DE_GET_ORDER =
  /\bbuscarPedido\b|\bcaminhoGetOrder\b|\bOPERACAO_GET_ORDER\b|\brespostaGetOrderSchema\b|['"`]getOrder['"`]/;

const nomeiaGetOrder = (texto: string) => CHAMADA_DE_GET_ORDER.test(semComentarios(texto));

/* -------------- step 14 (14-c): the Delivery calls' single caller -------------- */

/**
 * The ONE module that may call `getInvoiceStatus` and `submitInvoice` (step-14
 * plan §2.2: a W10 verification script can spend none of the Delivery budget,
 * and a second submit path would bypass status-first).
 */
const CHAMADOR_DA_ENTREGA = 'lib/amazon/nfe/entregaAmazon.ts';

/**
 * Production files that NAME a Delivery operation without calling it: the log
 * and fixture redactor keys its allow-list tables by the operation (its closure
 * is pinned to `zod` and `@delfrance/core/*`). Tests are exempt by construction
 * (the scan reads no test file): `nfe/conteudoNfe.test.ts`, `core/escrita.test.ts`
 * and the package-shaped fixture tests name the helpers to drive a recording
 * client or an injected fetch, and call nothing real.
 */
const NOMEIAM_A_ENTREGA_SEM_CHAMAR = ['lib/amazon/core/redacao.ts'];

/** A `getInvoiceStatus` call site, in comment-free code (the getOrder scan's shape). */
const CHAMADA_DE_STATUS_DA_NFE =
  /\bconsultarStatusNotaFiscal\b|\bCAMINHO_STATUS_NOTA_FISCAL\b|\bOPERACAO_GET_INVOICE_STATUS\b|\brespostaStatusNotaFiscalSchema\b|['"`]getInvoiceStatus['"`]/;

/** A `submitInvoice` call site, in comment-free code. */
const CHAMADA_DE_ENVIO_DA_NFE =
  /\benviarNotaFiscal\b|\bCAMINHO_NOTA_FISCAL\b|\bOPERACAO_SUBMIT_INVOICE\b|\brespostaEnvioNotaFiscalSchema\b|['"`]submitInvoice['"`]/;

const nomeiaStatusDaNfe = (texto: string) => CHAMADA_DE_STATUS_DA_NFE.test(semComentarios(texto));
const nomeiaEnvioDaNfe = (texto: string) => CHAMADA_DE_ENVIO_DA_NFE.test(semComentarios(texto));

/** The ONE module that may open a `WriteBatch` (plan §3 decision 1). */
const LOTE_DO_IMPORTADOR = 'lib/amazon/pedidos/escritaPedido.ts';

/** A `WriteBatch` opened, in comment-free code. */
const ABRE_LOTE = /\.\s*batch\s*\(/;

const abreLote = (texto: string) => ABRE_LOTE.test(semComentarios(texto));

/* ------------------------- step 5 (5-e): the seam fill ------------------------- */

/** The importer seam's table (plan §3 decision 32), relative to the APP root. */
const SEAM_DO_IMPORTADOR = 'lib/amazon/notificacoes/destinos.ts';

/** The ONLY production files that may import the seam: the functions codebase's two roots. */
const IMPORTADORES_DO_SEAM = ['functions/src/depsLeitura.ts', 'functions/src/pollPedidos.ts'];

/** The ONE production file that may name the ViaCEP module (the importer gets a structural port). */
const NOMEIA_VIA_CEP = 'functions/src/depsLeitura.ts';

/** The ViaCEP module, or any subpath of it. */
const ehViaCep = (espec: string) =>
  espec === '@delfrance/core/cep' || espec.startsWith('@delfrance/core/cep/');

/**
 * What the two 5-e scans (the seam's importers, the ViaCEP module's namers)
 * read: EVERY production file of the app, tests excluded — all of `lib/`
 * (`lib/firebase/` and `lib/auth/` too, not only `lib/amazon`), `app/`,
 * `functions/`, `scripts/`, `proxy.ts` and the root configs. The App Hosting
 * bundle holds `lib/firebase/filaLeitura.ts` and the proxy, so a scan scoped to
 * `lib/amazon` would let either import the seam or the ViaCEP module unseen.
 */
const fontesDeTodoOApp = () => arquivosTs(RAIZ_APP).filter((p) => !ehTeste(p));

/** Anti-vacuity of {@link fontesDeTodoOApp}: App Hosting files outside `lib/amazon`, `app/` and `functions/src`. */
const FORA_DE_LIB_AMAZON = ['lib/firebase/filaLeitura.ts', 'proxy.ts'];

/** Does `arquivo` (relative to the app root) import the module at `alvo` (app-relative, no extension)? */
const importaModulo = (arquivo: string, texto: string, alvo: string) =>
  especificadores(texto).some(
    (espec) =>
      (espec.startsWith('.') || espec.startsWith('@/')) && moduloDe(arquivo, espec) === alvo,
  );

/** The jobs queue's pure producer (step 12a, PR 12-c): on the App Hosting walk for the receiver's wake-up. */
const PRODUTOR_DE_LOTES = 'lib/amazon/feeds/agendadorLotes.ts';

/** The jobs queue's payload contract (step 12a, PR 12-b): what the producer and the receiver build. */
const CONTRATO_DE_LOTES = 'lib/amazon/feeds/tarefaLote.ts';

/**
 * The App Hosting bundle's entry points, relative to the APP root: every
 * production file under `app/` (the routes, the push receiver's included), the
 * proxy, and — named too, although the routes reach them — the receiver's body,
 * its two queue producers (the reads queue's; since step 12a, PR 12-c, the jobs
 * queue's) and the queues' App Hosting composition root.
 */
const entradasDoAppHosting = (): string[] => [
  ...arquivosTs(join(RAIZ_APP, 'app'))
    .filter((p) => !ehTeste(p))
    .map(relApp),
  'proxy.ts',
  'lib/amazon/notificacoes/receptor.ts',
  'lib/amazon/notificacoes/agendador.ts',
  PRODUTOR_DE_LOTES,
  'lib/firebase/filaLeitura.ts',
];

/**
 * The feed core's WIRING (step 12a, PR 12-c), none of which an App Hosting entry
 * needs: the dispatcher, the four handlers, the one caller of the SP-API feed
 * helpers and the lease I/O. The receiver's wake-up reaches only
 * {@link PRODUTOR_DE_LOTES} and {@link CONTRATO_DE_LOTES} of `feeds/`.
 */
const MODULOS_DE_FEED_FORA_DO_APP_HOSTING = [
  'lib/amazon/feeds/processarLote.ts',
  'lib/amazon/feeds/enviarFeed.ts',
  'lib/amazon/feeds/resultadoFeed.ts',
  'lib/amazon/feeds/incertoFeed.ts',
  'lib/amazon/feeds/recuperarFeed.ts',
  'lib/amazon/feeds/feedsAmazon.ts',
  'lib/amazon/feeds/vezFeedFirestore.ts',
];

/**
 * The stock flow's WIRING (step 12, PR 12-e1), none of which an App Hosting
 * entry needs: the patch task (it PATCHes through the engine, behind the queue's
 * concurrency 1 and its own budget) and its three Firestore I/O modules (the
 * masked link read, the family read, the outcome write-back). A route that
 * reaches the task could send a PATCH outside the stock queue; the stock
 * producer and the payload contract stay allowed (a route may ENQUEUE a task),
 * and so, since PR 12-g, does the manual push route's body
 * ({@link ARQUIVO_ENVIO_MANUAL_ESTOQUE}), which reads and enqueues only.
 */
const MODULOS_DE_ESTOQUE_FORA_DO_APP_HOSTING = [
  'lib/amazon/estoque/processarEstoque.ts',
  'lib/amazon/estoque/resolverEstoque.ts',
  'lib/amazon/estoque/familiaEstoqueFirestore.ts',
  'lib/amazon/estoque/envioEstoqueFirestore.ts',
  // (step 12, PR 12-e2) the movement window's reads, the tick, and the recovery
  // delta (a feed's catch-up, enqueued as patch tasks).
  'lib/amazon/estoque/descobertaFirestore.ts',
  'lib/amazon/estoque/sincronizacaoEstoque.ts',
  'lib/amazon/estoque/deltaEstoque.ts',
  // (step 12, PR 12-f) the batch evaluator: it reads Amazon's listings; the
  // daily reconcile and its drift blocks.
  'lib/amazon/estoque/avaliacaoLoteEstoque.ts',
  'lib/amazon/estoque/reconciliacaoEstoque.ts',
  'lib/amazon/estoque/divergenciasFirestore.ts',
  // (step 12, PR 12-f) the stock feed provider: it reads Amazon (the evaluator)
  // and hands batches to both queues.
  'lib/amazon/estoque/provedorLoteEstoque.ts',
];

/**
 * (step 13, PR 13-b) The listings flows' shared WIRING, none of which an App
 * Hosting entry needs: the per-SKU link reader, the batched link reader, the
 * walk, the outcome write-back and the task rungs. A route that reaches them
 * reads a flow's links, or writes an outcome, outside its task or its run.
 * Three stay allowed: the manual selection read (`listings/selecaoManual.ts`:
 * it only reads, for a route that only enqueues), the producer core
 * (`listings/produtorListing.ts`: the stock producer a route enqueues through
 * binds it) and, since step 11, the batched live read
 * (`listings/leituraLoteListings.ts`: the editor's live read, whose body is its
 * ONE caller on this walk). A test derives this list from the I/O
 * roster {@link E_S_EM_LISTINGS}, so a new I/O module of `listings/` reds until
 * it is listed here.
 */
const MODULOS_DE_LISTINGS_FORA_DO_APP_HOSTING = [
  'lib/amazon/listings/resolverVinculo.ts',
  'lib/amazon/listings/avaliacaoLoteVinculos.ts',
  'lib/amazon/listings/varreduraVinculos.ts',
  'lib/amazon/listings/envioListingFirestore.ts',
  'lib/amazon/listings/escritaListing.ts',
];

/**
 * (step 13, PR 13-d) The price flow's WIRING, none of which an App Hosting
 * entry needs: the price task (its reads, the write engine, the write-back).
 * The producer (`preco/produtorPreco.ts`) stays allowed: a route enqueues
 * through it. A test derives this list from the I/O roster {@link E_S_EM_PRECO},
 * so a new I/O module of `preco/` reds until it is listed here.
 */
const MODULOS_DE_PRECO_FORA_DO_APP_HOSTING = [
  'lib/amazon/preco/processarPreco.ts',
  // (PR 13-e) The parts writer: a run's pages and Decide write and read parts through it
  // (the price task reads its own part by id).
  'lib/amazon/preco/divergenciasPrecoFirestore.ts',
  // (PR 13-e) A run's page and its decision step: the walk, the live read, Decide.
  'lib/amazon/preco/execucaoPreco.ts',
  // (PR 13-f) The price feed provider: a batch's build, its write-back and the run's ledger.
  'lib/amazon/preco/provedorLotePreco.ts',
  // (PR 13-f) The daily price step: the conta query and the price feed's adoption.
  'lib/amazon/preco/backstopPreco.ts',
];

/** The manual stock push route (step 12, PR 12-g), relative to the APP root: a union-walk entry. */
const ROTA_ENVIO_MANUAL_ESTOQUE = 'app/api/marketplace/amazon/enviar-estoque/route.ts';

/**
 * Its body, relative to `lib/amazon`: the ONE I/O module of `estoque/` an App
 * Hosting entry reaches besides the producer (it reads, and enqueues through
 * the producer; it never reaches the task, the engine or Amazon).
 */
const ARQUIVO_ENVIO_MANUAL_ESTOQUE = 'estoque/envioManualEstoque.ts';

/**
 * The label route (step 15, PR 15-d), relative to the APP root: the ONE App
 * Hosting entry allowed to reach the write engine (step-15 plan §3 decision 13).
 * {@link entradasDoAppHosting} discovers every file under `app/`, so taking it out
 * of the union walk needs this pinned path.
 */
const ARQUIVO_ROTA_ETIQUETA = 'app/api/marketplace/amazon/etiqueta/route.ts';

/**
 * The UNION walk's entries: every App Hosting entry but the label route, which is
 * walked alone against {@link PROIBIDOS_NA_ROTA_ETIQUETA}.
 */
const entradasDaUniaoDoAppHosting = (): string[] =>
  entradasDoAppHosting().filter((e) => e !== ARQUIVO_ROTA_ETIQUETA);

/**
 * The app's `@/` alias (`tsconfig.json` `paths`: `@/*` → `./*`), as a
 * {@link ResolvedorDePacote} over `ler`: the walk ENTERS an aliased module
 * instead of leaving it external — the routes import everything through it.
 * An alias that resolves to no file comes back as its bare path, which reads
 * as nothing: the walk reports it `?<path>` (fail closed).
 */
const resolverAliasDoApp =
  (ler: LeitorDeFonte): ResolvedorDePacote =>
  (espec) => {
    if (!espec.startsWith('@/')) return null;
    const base = espec.slice(2);
    return [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((c) => ler(c) !== null) ?? base;
  };

/** The SP-API write engine (step 14, PR 14-b): the ONE builder of a write client. */
const MOTOR_DE_ESCRITA = 'lib/amazon/core/escrita.ts';

/**
 * The anchor binding (step 9b): the app's ONE binding of the shared `integracoesComProduto`
 * core, and the ONE production module of the app that names that produto field.
 */
const BINDING_DA_ANCORA = 'lib/amazon/ancora/integracoesComProdutoAmazon.ts';

/**
 * What the App Hosting union walk may never reach: the importer and the seam that
 * holds it (5-e); since the NF-e re-drive route joined the bundle (step 14, PR
 * 14-d), the write ENGINE, because a route that can reach it can build a write
 * client and bypass the task's valve and canary (step-14 plan §3 decision 20);
 * and since the label route (step 15, PR 15-d), the four scheduling modules no
 * App Hosting entry needs: the task, its producer, its two entries and its
 * payload (`notificacoes/notificacao.ts` declares the shapes it needs itself);
 * and since the receiver's feed wake-up (step 12a, PR 12-c), the feed core's
 * wiring ({@link MODULOS_DE_FEED_FORA_DO_APP_HOSTING}): a bundle that reaches a
 * handler, the lease I/O or the one caller of the feed helpers can submit a feed
 * outside the jobs queue; and since the stock queue (step 12, PR 12-e1), the
 * stock flow's wiring ({@link MODULOS_DE_ESTOQUE_FORA_DO_APP_HOSTING}), which
 * since the tick (PR 12-e2) holds the tick, its window reads and the recovery
 * delta too; and since step 13 (PR 13-b) the shared listings wiring
 * ({@link MODULOS_DE_LISTINGS_FORA_DO_APP_HOSTING}), and (PR 13-d) the price
 * wiring ({@link MODULOS_DE_PRECO_FORA_DO_APP_HOSTING}); and since step 9b the
 * anchor binding ({@link BINDING_DA_ANCORA}): no route may become a second
 * writer of the produto's anchor, and the binding imports `FieldValue`.
 */
const PROIBIDOS_NO_APP_HOSTING = [
  SEAM_DO_IMPORTADOR,
  'lib/amazon/pedidos/importarPedido.ts',
  MOTOR_DE_ESCRITA,
  'lib/amazon/agendamento/agendadorAgendamento.ts',
  'lib/amazon/agendamento/entradasAgendamento.ts',
  'lib/amazon/agendamento/processarAgendamento.ts',
  'lib/amazon/agendamento/tarefaAgendamento.ts',
  ...MODULOS_DE_FEED_FORA_DO_APP_HOSTING,
  ...MODULOS_DE_ESTOQUE_FORA_DO_APP_HOSTING,
  ...MODULOS_DE_LISTINGS_FORA_DO_APP_HOSTING,
  ...MODULOS_DE_PRECO_FORA_DO_APP_HOSTING,
  BINDING_DA_ANCORA,
];

/**
 * What the label route's OWN walk may never reach (step-15 plan §3 decision 13):
 * it may reach the engine, through the run, but it schedules or prints inside a
 * request and does nothing else. So: not the importer and its seam, not the
 * NF-e submit modules, not the scheduling task, its producer or its entries.
 * And, because the route enqueues nothing (step-15 plan §3 decision 14), not
 * this backend's own producers either: the queue's App Hosting root, the reads
 * and NF-e producers, and the task-SDK helpers. ViaCEP and `node:crypto` are the
 * shared `externos` check of {@link violacoesDoAppHosting}.
 */
const PROIBIDOS_NA_ROTA_ETIQUETA = [
  SEAM_DO_IMPORTADOR,
  'lib/amazon/pedidos/importarPedido.ts',
  'lib/amazon/nfe/processarNfe.ts',
  'lib/amazon/nfe/entregaAmazon.ts',
  'lib/amazon/nfe/conteudoNfe.ts',
  'lib/amazon/nfe/carimboFreteNfe.ts',
  'lib/amazon/agendamento/processarAgendamento.ts',
  'lib/amazon/agendamento/agendadorAgendamento.ts',
  'lib/amazon/agendamento/entradasAgendamento.ts',
  'lib/firebase/filaLeitura.ts',
  'lib/amazon/notificacoes/agendador.ts',
  'lib/amazon/nfe/agendadorNfe.ts',
  'lib/amazon/core/filaTarefas.ts',
];

/**
 * `node:crypto` (any spelling): the NF-e body's MD5 lives in
 * `nfe/conteudoNfe.ts`, the task's — an App Hosting file importing it is a
 * route building an upload.
 */
const ehCriptoDoNode = (espec: string) => espec === 'node:crypto' || espec === 'crypto';

/**
 * Why an App Hosting walk (a {@link fechoDeImportacoes} walk with the alias
 * resolver; type edges walked too, since {@link especificadores} reads every
 * `from '…'`) breaks plan §3 decisions 32 and 48 (or step-14 plan §3 decision
 * 20, or step-15 plan §3 decision 13); empty when it does not: it reaches a file
 * on `proibidos` (by default {@link PROIBIDOS_NO_APP_HOSTING}; the label route's
 * walk passes {@link PROIBIDOS_NA_ROTA_ETIQUETA}), imports the ViaCEP module (by
 * value or by type) or `node:crypto`, or holds an import the walk could not
 * resolve (fail closed).
 */
function violacoesDoAppHosting(
  fecho: {
    arquivos: readonly string[];
    externos: readonly string[];
  },
  proibidos: readonly string[] = PROIBIDOS_NO_APP_HOSTING,
): string[] {
  const violacoes: string[] = [];
  for (const arquivo of fecho.arquivos) {
    if (proibidos.includes(arquivo)) violacoes.push(`reaches ${arquivo}`);
  }
  for (const espec of fecho.externos) {
    if (ehViaCep(espec) || ehCriptoDoNode(espec)) violacoes.push(`imports ${espec}`);
    else if (espec.startsWith('?')) violacoes.push(`unresolved ${espec.slice(1)}`);
  }
  return violacoes;
}

/* --------------------- step 20: the conta trigger, D11 by construction --------------------- */

/** The conta trigger and the app's one `int_frete` binding, relative to the APP root. */
const ENTRADAS_DO_GATILHO = [
  'functions/src/onIntegracaoAmazonChanged.ts',
  'lib/amazon/frete/intFrete.ts',
];

/** The SP-API package: the only thing in this app that can call Amazon. */
const PACOTE_SP_API = '@delfrance/integrations-amazon-sp-api';
const ehDoPacoteSpApi = (espec: string) =>
  espec === PACOTE_SP_API || espec.startsWith(`${PACOTE_SP_API}/`);

/**
 * The app files (relative to the APP root) the trigger's closure may never
 * reach: the conta context and every module that reads a conta, a credential,
 * the park, a valve or the environment; the intake, the poll and the conta
 * flows; the App Hosting composition roots; and the functions codebase's other
 * roots (`options.ts` included: the trigger must not carry a region of its own).
 */
const PROIBIDOS_NO_GATILHO = [
  /^lib\/amazon\/core\/(?:contexto|contas|valvulas|estacionamento|credentialStore|renovacaoUnica|agente|contaCache)\.ts$/,
  /^lib\/amazon\/env\.ts$/,
  /^lib\/amazon\/(?:notificacoes|pedidos|conta|definicoes|anunciosAoVivo)\//,
  /^lib\/firebase\//,
  /^functions\/src\/(?:depsLeitura|agendador|filaLeitura|pollPedidos|options)\.ts$/,
];

/**
 * The module specifiers a source loads AS A VALUE, read off the TypeScript AST
 * (comments are not code here). TYPE-only — and so not a value — is: an
 * `import type …`, an `import { type A, type B }` with no default or namespace
 * binding (elided: this app's tsconfig keeps `verbatimModuleSyntax` off, and
 * esbuild follows it), and an `export type { … } from` (or every specifier
 * `type`). Everything else is a value: a mixed `{ type A, b }`, a default or
 * namespace import, a side-effect `import '…'`, an empty `import {} from`, a
 * value re-export, `import x = require(…)`, a `require(…)` call and a dynamic
 * `import(…)` — whose computed argument is `<dinamico>` (fail closed). A
 * no-substitution template (`` import(`…`) ``) is a plain specifier here.
 */
function importacoesDeValor(texto: string): string[] {
  const fonte = ts.createSourceFile('x.ts', texto, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const saida: string[] = [];
  const visitar = (no: ts.Node): void => {
    if (ts.isImportDeclaration(no) && ts.isStringLiteral(no.moduleSpecifier)) {
      const clausula = no.importClause;
      const nomeados = clausula?.namedBindings;
      const soTipo =
        clausula !== undefined &&
        (clausula.phaseModifier === ts.SyntaxKind.TypeKeyword ||
          (clausula.name === undefined &&
            nomeados !== undefined &&
            ts.isNamedImports(nomeados) &&
            nomeados.elements.length > 0 &&
            nomeados.elements.every((e) => e.isTypeOnly)));
      if (!soTipo) saida.push(no.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(no) &&
      no.moduleSpecifier !== undefined &&
      ts.isStringLiteral(no.moduleSpecifier)
    ) {
      const exportados = no.exportClause;
      const soTipo =
        no.isTypeOnly ||
        (exportados !== undefined &&
          ts.isNamedExports(exportados) &&
          exportados.elements.length > 0 &&
          exportados.elements.every((e) => e.isTypeOnly));
      if (!soTipo) saida.push(no.moduleSpecifier.text);
    } else if (ts.isImportEqualsDeclaration(no) && !no.isTypeOnly) {
      const ref = no.moduleReference;
      if (ts.isExternalModuleReference(ref)) {
        saida.push(ts.isStringLiteral(ref.expression) ? ref.expression.text : '<dinamico>');
      }
    } else if (
      ts.isCallExpression(no) &&
      (no.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(no.expression) && no.expression.text === 'require'))
    ) {
      const alvo = no.arguments[0];
      saida.push(alvo !== undefined && ts.isStringLiteralLike(alvo) ? alvo.text : '<dinamico>');
    }
    ts.forEachChild(no, visitar);
  };
  visitar(fonte);
  return saida;
}

/**
 * Why a trigger's closure (a {@link fechoDeImportacoes} walk from app-root
 * paths) could reach Amazon; empty when it cannot. `proibidos` is the
 * trigger's OWN list — {@link PROIBIDOS_NO_GATILHO} for the conta trigger,
 * {@link PROIBIDOS_NO_GATILHO_NFE} for the NF-e one:
 *
 * - every reached file whose RESOLVED path is in `proibidos`;
 * - every VALUE import of the SP-API package, or any subpath, in any reached
 *   file ({@link importacoesDeValor}) — a type import is fine, and is what
 *   `core/log.ts` does; a dynamic import of a computed name too (fail closed);
 * - every relative import the walk could not resolve (`?<path>`), and every
 *   `@/` import (the walk does not follow the alias) — fail closed;
 * - every module a reached file loads as a value that the walk did NOT follow
 *   (`unwalked <file> → <espec>`): the walk reads specifiers with a regex that
 *   knows only quoted `from '…'`, `import '…'` and `import('…')`, so a
 *   template-literal `` import(`…`) ``, a `require('…')`, an `import x = require(…)`
 *   or an `import ('…')` with a space would put a module in the bundle (esbuild
 *   follows all of them) that no check above ever reads — fail closed.
 *
 * TRANSITIVE by construction — the walk reaches every hop; a direct-only check
 * (`importacoesProibidasNoReceptor`) cannot see a module two hops away.
 */
function violacoesD11(
  fecho: { arquivos: readonly string[]; externos: readonly string[] },
  ler: LeitorDeFonte,
  proibidos: readonly RegExp[],
): string[] {
  const violacoes: string[] = [];
  const externos = new Set(fecho.externos);
  /** Did the walk follow this edge (a reached file, or a reported `?<path>`)? */
  const percorrida = (arquivo: string, espec: string): boolean => {
    if (!espec.startsWith('.')) return externos.has(espec);
    const alvo = resolverRelativo(arquivo, espec, ler);
    return fecho.arquivos.includes(alvo) || externos.has(`?${alvo}`);
  };
  for (const arquivo of fecho.arquivos) {
    if (proibidos.some((re) => re.test(arquivo))) violacoes.push(`reaches ${arquivo}`);
    for (const espec of importacoesDeValor(ler(arquivo) ?? '')) {
      if (ehDoPacoteSpApi(espec)) violacoes.push(`${arquivo} imports ${espec} as a value`);
      else if (espec === '<dinamico>') violacoes.push(`${arquivo} imports a computed module`);
      else if (!percorrida(arquivo, espec)) violacoes.push(`unwalked ${arquivo} → ${espec}`);
    }
  }
  for (const espec of fecho.externos) {
    if (espec.startsWith('?')) violacoes.push(`unresolved ${espec.slice(1)}`);
    else if (espec.startsWith('@/')) violacoes.push(`imports ${espec} (the alias is not walked)`);
  }
  return violacoes;
}

/* --------------------- step 14 (PR 14-b): the write engine --------------------- */

/** The ONE module that may build an SP-API write client (step-2b plan §3 decision 18). */
const CONSTRUTOR_DO_CLIENTE_DE_ESCRITA = 'lib/amazon/core/escrita.ts';

/** The package's write-client constructor, by name (a call, an import, a re-export). */
const CLIENTE_DE_ESCRITA = /\bcriarClienteEscritaSpApi\b/;

/** Whether a source names the write-client constructor in CODE (comments aside). */
const nomeiaClienteDeEscrita = (texto: string) => CLIENTE_DE_ESCRITA.test(semComentarios(texto));

/* --------------------- step 14 (PR 14-c): the NF-e trigger, D11 by construction --------------------- */

/** The NF-e trigger and its composition root, relative to the APP root. */
const ENTRADAS_DO_GATILHO_NFE = [
  'functions/src/onNfeAprovadaAmazon.ts',
  'functions/src/agendadorNfe.ts',
];

/**
 * The app files (relative to the APP root) the NF-e trigger's closure may never
 * reach — designed for THIS trigger, which runs on EVERY `nfev4` write of the
 * project: the conta context and every module that reads a conta, a credential,
 * the park, a valve or the environment, and the write engine; the intake and the
 * conta flows; the App Hosting composition roots; every `pedidos/` module but
 * the importer's digest (`orderIds.ts`, the ownership proof's); the NF-e
 * task's own modules (the handler, the Amazon calls, the stamp, the content
 * digest, the decision tables, the status reader, the live gates); and the
 * functions codebase's other roots (`options.ts` included: the trigger carries
 * no region of its own).
 *
 * ⚠️ This is why the NF-e root is a separate file and why the task-SDK helpers
 * moved to `core/filaTarefas.ts`: `functions/src/agendador.ts` →
 * `notificacoes/agendador.ts` → `./notificacao` (by VALUE) → the context, the
 * conta reads and the SP-API error classes.
 */
const PROIBIDOS_NO_GATILHO_NFE = [
  /^lib\/amazon\/core\/(?:contexto|contas|valvulas|estacionamento|credentialStore|renovacaoUnica|agente|contaCache|escrita)\.ts$/,
  /^lib\/amazon\/env\.ts$/,
  /^lib\/amazon\/(?:notificacoes|conta|definicoes|anunciosAoVivo)\//,
  /^lib\/firebase\//,
  /^lib\/amazon\/pedidos\/(?!orderIds\.ts$)/,
  /^lib\/amazon\/nfe\/(?:processarNfe|entregaAmazon|carimboFreteNfe|conteudoNfe|decisaoNfe|statusNfe|gatesPedidoNfe)\.ts$/,
  /^functions\/src\/(?:depsLeitura|agendador|filaLeitura|filaNfe|pollPedidos|options)\.ts$/,
];

/**
 * The three NF-e modules 14-b shipped LIGHT for this trigger (their headers
 * say so). Their old dedicated guard is SUPERSEDED by the trigger's: they sit
 * in its EXACT closure, and every check that guard made — a value or computed
 * import of the SP-API package, any `pedidos/` module but the digest, an
 * unresolved relative import, an `@/` one — is a check of {@link violacoesD11}
 * under {@link PROIBIDOS_NO_GATILHO_NFE}, over a superset of their closure.
 */
const MODULOS_LEVES_DA_NFE = [
  'lib/amazon/nfe/tarefaNfe.ts',
  'lib/amazon/nfe/motivosNfe.ts',
  'lib/amazon/nfe/pedidoNfe.ts',
];

/** The ONE `pedidos/` module the NF-e trigger may reach: the importer's digest. */
const ORDER_IDS_DA_NFE = 'lib/amazon/pedidos/orderIds.ts';

/* --------------------- step 9b: the anchor trigger, D11 by construction --------------------- */

/** The anchor trigger and the app's one binding of the anchor core, relative to the APP root. */
const ENTRADAS_DO_GATILHO_ANCORA = [
  'functions/src/onProdutoAmazonLinkChanged.ts',
  BINDING_DA_ANCORA,
];

/**
 * The app files (relative to the APP root) the anchor trigger's closure may never reach —
 * designed for THIS trigger, which runs on EVERY `prodAmazon` write of the project once the
 * stock and price flows send: everything the conta trigger's list refuses (the conta context
 * and every module that reads a conta, a credential, the park, a valve or the environment; the
 * intake, the poll and the conta flows; the App Hosting roots; the other functions roots and
 * `options.ts`), plus EVERY flow folder — `estoque/`, `listings/`, `preco/`, `feeds/`, `nfe/`,
 * `agendamento/`, `avisos/`, `frete/` — and the write engine and the task-SDK helpers. The
 * flow folders are exactly the tempting edges: the binding restates `listings/`' parent grammar
 * rather than importing it, and only its SUITE imports `listings/`.
 */
const PROIBIDOS_NO_GATILHO_ANCORA = [
  ...PROIBIDOS_NO_GATILHO,
  /^lib\/amazon\/(?:estoque|listings|preco|feeds|nfe|agendamento|avisos|frete)\//,
  /^lib\/amazon\/core\/(?:escrita|filaTarefas)\.ts$/,
];

/* --------------------- step 15 (PR 15-b): the Easy Ship scheduling --------------------- */

/**
 * The ONLY production callers of the write engine: one per write flow (step-15
 * plan §3 decision 13) — the scheduling run, the stock patch task (step 12, PR
 * 12-e1), the NF-e task and the price task (step 13, PR 13-d).
 */
const CHAMADORES_DO_MOTOR_DE_ESCRITA = [
  'lib/amazon/agendamento/executarAgendamento.ts',
  'lib/amazon/estoque/processarEstoque.ts',
  'lib/amazon/nfe/processarNfe.ts',
  'lib/amazon/preco/processarPreco.ts',
];

/**
 * A CALL of the write engine, in comment-free code — a type argument list
 * allowed, its own declaration (`function executarEscritaAmazon<…>(`) not.
 */
const CHAMADA_DO_MOTOR_DE_ESCRITA =
  /(?<!\bfunction\s+)\bexecutarEscritaAmazon\s*(?:<[^()]*>\s*)?\(/;

const chamaOMotorDeEscrita = (texto: string) =>
  CHAMADA_DO_MOTOR_DE_ESCRITA.test(semComentarios(texto));

/**
 * The production files that may NAME the write engine at all: its own module
 * (the declaration) and its four callers. The NAME scan fails closed where the
 * call scan cannot: an aliased import (`executarEscritaAmazon as motor`), a
 * bound reference or a re-export runs the engine under another name, and only
 * the name gives it away.
 */
const NOMEIAM_O_MOTOR_DE_ESCRITA = [MOTOR_DE_ESCRITA, ...CHAMADORES_DO_MOTOR_DE_ESCRITA].sort();

const nomeiaOMotorDeEscrita = (texto: string) =>
  /\bexecutarEscritaAmazon\b/.test(semComentarios(texto));

/** The ONE module that may name the token mint and the Easy Ship bulk. */
const CHAMADOR_DO_EASY_SHIP = 'lib/amazon/agendamento/easyShipAmazon.ts';

/**
 * Production files that NAME the mint or the bulk without calling either, each
 * with why: the redactor keys its allow-list tables by the operation and its
 * path (its closure is pinned to `zod` and `@delfrance/core/*`); the logger
 * holds the bulk's operation as a LOCAL literal
 * (`OPERACOES_COM_TOKEN_RESTRITO_AMAZON`, the line's `rdt` class: it may import
 * the package as TYPES only); and three sanitizer modules name the bulk's
 * operation or path for its capture attachments, never a helper. Tests are
 * exempt by construction (the scan reads no test file): they name the helpers
 * to drive a recording client or an injected fetch.
 */
const NOMEIAM_O_EASY_SHIP_SEM_CHAMAR = [
  'lib/amazon/core/log.ts',
  'lib/amazon/core/redacao.ts',
  'lib/amazon/sanitizacao/capturaParaFixture.ts',
  'lib/amazon/sanitizacao/executar.ts',
  'lib/amazon/sanitizacao/requisicao.ts',
];

/**
 * A mint or bulk call site, in comment-free code: either package helper, the
 * mint's one resource, either operation-name or path constant, either response
 * schema, either operation name, or either path — anywhere in a string.
 */
const CHAMADA_DO_EASY_SHIP =
  /\bcriarTokenRestrito\b|\bagendarPacotesEasyShip\b|\bRECURSO_RESTRITO_AGENDAMENTO\b|\bOPERACAO_TOKEN_RESTRITO\b|\bCAMINHO_TOKEN_RESTRITO\b|\brespostaTokenRestritoSchema\b|\bOPERACAO_AGENDAMENTO_EASY_SHIP\b|\bCAMINHO_AGENDAMENTO_EASY_SHIP\b|\brespostaAgendamentoEasyShipSchema\b|\bcreateRestrictedDataToken\b|\bcreateScheduledPackageBulk\b|\/tokens\/2021-03-01\/restrictedDataToken|\/easyShip\/2022-03-23\/packages\/bulk/;

const nomeiaOEasyShip = (texto: string) => CHAMADA_DO_EASY_SHIP.test(semComentarios(texto));

/** The write engine's one client builder (step-15 plan §2, PR 15-b). */
const CONSTRUTOR_LOCAL_DO_MOTOR = 'construirClienteEscrita';

/* --------------------- step 12a (PR 12-b): the batch entry --------------------- */

/**
 * The ONLY production callers of the write engine's batch entry: since the feed
 * wiring (step 12a, PR 12-c), the send handler alone — every feed of every
 * batch fluxo is built and submitted there. A roster of its own, never merged
 * into {@link CHAMADORES_DO_MOTOR_DE_ESCRITA}: that one is one caller per write
 * flow of the FIRST entry, and its regexes would refuse a batch caller anyway.
 */
const CHAMADORES_DO_LOTE_DE_ESCRITA: readonly string[] = ['lib/amazon/feeds/enviarFeed.ts'];

/**
 * A CALL of the batch entry, in comment-free code — a type argument list
 * allowed, its own declaration (`function executarLoteEscritaAmazon<…>(`) not.
 */
const CHAMADA_DO_LOTE_DE_ESCRITA =
  /(?<!\bfunction\s+)\bexecutarLoteEscritaAmazon\s*(?:<[^()]*>\s*)?\(/;

const chamaOLoteDeEscrita = (texto: string) =>
  CHAMADA_DO_LOTE_DE_ESCRITA.test(semComentarios(texto));

/**
 * The production files that may NAME the batch entry at all: the engine (the
 * declaration) and the batch roster. As for the first entry, the NAME scan
 * fails closed where the call scan cannot (an alias, a bound reference, a
 * re-export).
 */
const NOMEIAM_O_LOTE_DE_ESCRITA = [MOTOR_DE_ESCRITA, ...CHAMADORES_DO_LOTE_DE_ESCRITA].sort();

const nomeiaOLoteDeEscrita = (texto: string) =>
  /\bexecutarLoteEscritaAmazon\b/.test(semComentarios(texto));

/** The engine's one private write helper: every entry reaches the write client through it. */
const ESCRITA_UNICA_DO_MOTOR = 'escreverUmaVez';

/* ------------------- W5: the manual entry and the notifications setup ------------------- */

/**
 * The ONLY production caller of the write engine's THIRD entry, the manual one
 * (`executarEscritaManualAmazon`, no valve: a person's `--apply` is the gate):
 * the W5 notifications setup. A roster of its own, apart from the other two —
 * a flow that called it would write past its valve.
 */
const CHAMADORES_DA_ESCRITA_MANUAL: readonly string[] = [
  'lib/amazon/notificacoes/assinaturaNotificacoes.ts',
];

/** A CALL of the manual entry, in comment-free code; its own declaration is not one. */
const CHAMADA_DA_ESCRITA_MANUAL =
  /(?<!\bfunction\s+)\bexecutarEscritaManualAmazon\s*(?:<[^()]*>\s*)?\(/;

const chamaAEscritaManual = (texto: string) =>
  CHAMADA_DA_ESCRITA_MANUAL.test(semComentarios(texto));

const nomeiaAEscritaManual = (texto: string) =>
  /\bexecutarEscritaManualAmazon\b/.test(semComentarios(texto));

/** The W5 module, and its ONE production importer: the person-run script. */
const MODULO_DA_ASSINATURA = 'lib/amazon/notificacoes/assinaturaNotificacoes.ts';
const IMPORTADORES_DA_ASSINATURA = ['scripts/notificacoes-assinar.ts'];

/**
 * Files that NAME a notifications path without calling it, each with why: the
 * log and fixture redactor keys its allow-list tables by the operation and its
 * path (its import closure is pinned to `zod` and `@delfrance/core/*` above, so
 * it cannot reach a client).
 */
const NOMEIAM_AS_NOTIFICACOES_SEM_CHAMAR = ['lib/amazon/core/redacao.ts'];

/**
 * The package's notifications helpers and their grantless exchange. The
 * helpers are named by the W5 module alone; the exchange by the context
 * module alone (its third observer site), whose wrapper the W5 module calls.
 */
const AJUDANTES_DAS_NOTIFICACOES = [
  'listarDestinosAmazon',
  'destinosDaFilaAmazon',
  'criarDestinoSqsAmazon',
  'lerAssinaturaAmazon',
  'criarAssinaturaAmazon',
] as const;
const CHAMADA_DAS_NOTIFICACOES = new RegExp(
  `\\b(?:${[
    ...AJUDANTES_DAS_NOTIFICACOES,
    'OPERACAO_LER_DESTINOS',
    'OPERACAO_CRIAR_DESTINO',
    'OPERACAO_LER_ASSINATURA',
    'OPERACAO_CRIAR_ASSINATURA',
    'CAMINHO_DESTINOS',
    'CAMINHO_ASSINATURAS',
  ].join('|')})\\b|\\/notifications\\/v1\\/`,
);

/* --------------------- step 12a (PR 12-c): the feed wiring --------------------- */

/**
 * The ONE module that may call the SP-API package's six feed helpers
 * (`createFeedDocument`, `createFeed`, `getFeed`, `getFeedDocument`, the
 * document upload and the report download): a second caller would spend the
 * feed operations' small quotas outside the jobs queue's serial dispatch (and
 * `createFeed` is not idempotent), and the two pre-signed URLs never leave it.
 */
const CHAMADOR_DOS_FEEDS = 'lib/amazon/feeds/feedsAmazon.ts';

/**
 * Production files that NAME a feed operation without calling it, each with
 * why: the log and fixture redactor keys its allow-list tables by the operation
 * and its path (its closure is pinned to `zod` and `@delfrance/core/*`, so it
 * cannot reach a client). Every other mention — the handlers' docblocks, the
 * sanitizer's method rows (a bare object key, `getFeed: ['GET']`) — is a comment
 * or no call shape. Tests are exempt by construction (the scan reads no test
 * file): they name the helpers to drive a scripted fetch.
 */
const NOMEIAM_FEEDS_SEM_CHAMAR = ['lib/amazon/core/redacao.ts'];

/**
 * A feed call site, in comment-free code: any of the six package helpers, the
 * four operation-name constants, either path constant, the four answer schemas,
 * any of the four operation names as a WHOLE string, or a feeds path anywhere
 * in a string.
 */
const CHAMADA_DOS_FEEDS =
  /\b(?:criarDocumentoFeedAmazon|criarFeedAmazon|lerFeedAmazon|lerDocumentoFeedAmazon|enviarDocumentoFeedAmazon|baixarRelatorioFeedAmazon|OPERACAO_CRIAR_DOCUMENTO_FEED|OPERACAO_CRIAR_FEED|OPERACAO_LER_FEED|OPERACAO_LER_DOCUMENTO_FEED|CAMINHO_DOCUMENTOS_FEED|CAMINHO_FEEDS|documentoFeedCriadoSchema|feedCriadoSchema|feedAmazonSchema|documentoFeedSchema)\b|['"`](?:createFeedDocument|createFeed|getFeed|getFeedDocument)['"`]|\/feeds\/2021-06-30\//;

const nomeiaOsFeeds = (texto: string) => CHAMADA_DOS_FEEDS.test(semComentarios(texto));

/**
 * A Firestore WRITE call under `feeds/`, in comment-free code: `update`,
 * `create`, `batch`, `merge` and `mergeIfExists` on any receiver, and `set`,
 * `delete` and `add` on a ref (a name ending in `ref`/`Ref`), a collection
 * handle (`…Collection`) or a call's result (`docRef(…).set(`). A bare
 * `.set(`/`.delete(` on any other name is a `Map`'s or a `Set`'s — the report
 * reducer groups its issues in one — so the scan stays out of it.
 */
const ESCRITA_FIRESTORE_EM_FEEDS =
  /\.\s*(?:update|create|batch|merge|mergeIfExists)\s*\(|(?:\b\w*(?:ref|Ref|Collection)|\))\s*\.\s*(?:set|delete|add)\s*\(/g;

/**
 * The ONLY files under `feeds/` that write Firestore, each with its writes and
 * why: the lease I/O (`create` on a missing lease, `update` on the read it
 * decided from, through `vezFeedAmazonCollection`), the send handler's record
 * `create` (tier 0, after the lease names the feed) and the result handler's
 * record `update` (tier 1, through `feedAmazonCollection`). Every other module
 * — the dispatcher, the uncertain path, the recovery, the producer, the seam —
 * writes through these or through `avisos/avisos.ts`.
 */
const ESCRITORES_EM_FEEDS: Readonly<Record<string, number>> = {
  'feeds/vezFeedFirestore.ts': 2,
  'feeds/enviarFeed.ts': 1,
  'feeds/resultadoFeed.ts': 1,
};

/* --------------------- step 12 (PR 12-e1): the listings wire --------------------- */

/**
 * The ONE module that may call the SP-API package's listings helpers
 * (`getListingsItem`, `searchListingsItems`, and `patchListingsItem` with the
 * availability or, since step 13, the offer body): a second caller would spend
 * the listings operations' small rates outside the queues' serial dispatch, and
 * a second PATCH path would sit behind no budget and no ordering guard.
 */
const CHAMADOR_DOS_LISTINGS = 'lib/amazon/listings/listingsAmazon.ts';

/**
 * The package's listings helpers, by name: each an exported function of
 * {@link MODULO_DOS_LISTINGS_NO_PACOTE} that calls Amazon. The call scan below
 * is built from this list. A pin partitions EVERY exported function of the
 * module, async or not, between this list and {@link PUROS_DOS_LISTINGS}: a
 * function the package adds reds until it is classified, and one listed as
 * pure that is async or takes an SP-API client reds too, so a helper never
 * escapes the single-caller scan by its export form or by dropping `async`.
 */
const AJUDANTES_DOS_LISTINGS: readonly string[] = [
  'lerListingAmazon',
  'buscarListingsAmazon',
  'enviarDisponibilidadeAmazon',
  'enviarOfertaAmazon',
];

/**
 * The module's PURE exported functions, by name: they take no SP-API client,
 * are not async and call nothing (the SKU predicates, the two patch builders,
 * the offer reader), so any module may import them and the call scan leaves
 * them out.
 */
const PUROS_DOS_LISTINGS: readonly string[] = [
  'segmentoSkuAmazon',
  'skuTemCaminhoAmazon',
  'skuBuscavelAmazon',
  'patchDisponibilidadeAmazon',
  'patchOfertaAmazon',
  'ofertaDoListingAmazon',
];

/** The package module that declares the listings helpers (repository-relative). */
const MODULO_DOS_LISTINGS_NO_PACOTE = 'packages/integrations/amazon-sp-api/src/listings.ts';

/**
 * Production files that NAME a listings operation without calling it, each with
 * why: the log and fixture redactor keys its allow-list tables by the operation
 * and its path (its closure is pinned to `zod` and `@delfrance/core/*`, so it
 * cannot reach a client); and the listings flows' task rungs name the PATCH's
 * operation constant ONLY to tell the PATCH's own failure (it may have landed,
 * or was refused) from an LWA exchange's or the read's, on the error's
 * `operacao` — the tasks call the helpers through
 * {@link CHAMADOR_DOS_LISTINGS}. Every other mention — the
 * valves' and the plan's docblocks, the sanitizer's method rows (a bare object
 * key, `getListingsItem: ['GET', 'PATCH']`) — is a comment or no call shape.
 * Tests are exempt by construction (the scan reads no test file): they name the
 * helpers to drive a scripted fetch.
 */
const NOMEIAM_LISTINGS_SEM_CHAMAR = [
  'lib/amazon/core/redacao.ts',
  'lib/amazon/listings/escritaListing.ts',
];

/**
 * A listings call site, in comment-free code: any of the package helpers
 * ({@link AJUDANTES_DOS_LISTINGS}), the three operation-name constants, the
 * path constant, the three answer schemas, any of the three operation names as
 * a WHOLE string, or a listings path anywhere in a string. The pure builders and
 * the offer reader call nothing, so they are not in it.
 */
const NOMES_DA_CHAMADA_DOS_LISTINGS = [
  ...AJUDANTES_DOS_LISTINGS,
  'OPERACAO_LER_LISTING',
  'OPERACAO_BUSCAR_LISTINGS',
  'OPERACAO_ENVIAR_LISTING',
  'CAMINHO_LISTINGS',
  'listingAmazonSchema',
  'buscaListingsAmazonSchema',
  'envioListingAmazonSchema',
].join('|');

const CHAMADA_DOS_LISTINGS = new RegExp(
  `\\b(?:${NOMES_DA_CHAMADA_DOS_LISTINGS})\\b|['"\`](?:getListingsItem|searchListingsItems|patchListingsItem)['"\`]|\\/listings\\/2021-08-01\\/`,
);

const nomeiaOsListings = (texto: string) => CHAMADA_DOS_LISTINGS.test(semComentarios(texto));

/** What the pin reads off one exported function. */
interface FuncaoExportada {
  readonly assincrona: boolean;
  /** Some parameter's declared type names one of the package's SP-API clients. */
  readonly recebeCliente: boolean;
}

/** A parameter type naming an SP-API client of the package (the read or the write one). */
const TIPO_CLIENTE_SP_API = /\bSpApi\w*Client\b/;

/**
 * A module's top-level exported FUNCTIONS by exported name, async or not, each
 * with whether it is async and whether it takes an SP-API client: a function
 * declaration (`export default` as `default`), an exported `const` bound to an
 * arrow or function expression (through parentheses, `as` and `satisfies`), a
 * local one of either kind exported by an `export { … }` list or by
 * `export default <name>`, and an `export default` arrow or function
 * expression. An overload's signatures and body are one function. A re-export
 * from another module (`export { a } from`, `export * from` as `*`; type-only
 * ones aside) maps to `null`: this parse cannot see what it is. A private
 * function is never here, whatever it does.
 */
function funcoesExportadas(texto: string): ReadonlyMap<string, FuncaoExportada | null> {
  const fonte = ts.createSourceFile('x.ts', texto, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const tem = (no: ts.Node, tipo: ts.SyntaxKind) =>
    (ts.canHaveModifiers(no) ? (ts.getModifiers(no) ?? []) : []).some((m) => m.kind === tipo);
  const descrever = (f: ts.SignatureDeclarationBase): FuncaoExportada => ({
    assincrona: tem(f, ts.SyntaxKind.AsyncKeyword),
    recebeCliente: f.parameters.some(
      (p) => p.type !== undefined && TIPO_CLIENTE_SP_API.test(p.type.getText(fonte)),
    ),
  });
  const funcaoDe = (valor: ts.Expression): ts.ArrowFunction | ts.FunctionExpression | null => {
    let e = valor;
    while (
      ts.isParenthesizedExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isSatisfiesExpression(e) ||
      ts.isTypeAssertionExpression(e)
    ) {
      e = e.expression;
    }
    return ts.isArrowFunction(e) || ts.isFunctionExpression(e) ? e : null;
  };
  const juntar = (mapa: Map<string, FuncaoExportada | null>, nome: string, f: FuncaoExportada) => {
    const antes = mapa.get(nome);
    mapa.set(
      nome,
      antes === undefined || antes === null
        ? f
        : {
            assincrona: antes.assincrona || f.assincrona,
            recebeCliente: antes.recebeCliente || f.recebeCliente,
          },
    );
  };
  /** Every top-level function by LOCAL name, exported or not (an export list may name it). */
  const locais = new Map<string, FuncaoExportada | null>();
  const exportadas = new Map<string, FuncaoExportada | null>();
  for (const declaracao of fonte.statements) {
    const exportada = tem(declaracao, ts.SyntaxKind.ExportKeyword);
    if (ts.isFunctionDeclaration(declaracao)) {
      const f = descrever(declaracao);
      if (declaracao.name !== undefined) juntar(locais, declaracao.name.text, f);
      if (exportada) {
        const nome = tem(declaracao, ts.SyntaxKind.DefaultKeyword)
          ? 'default'
          : (declaracao.name?.text ?? 'default');
        juntar(exportadas, nome, f);
      }
      continue;
    }
    if (!ts.isVariableStatement(declaracao)) continue;
    for (const variavel of declaracao.declarationList.declarations) {
      const funcao = variavel.initializer === undefined ? null : funcaoDe(variavel.initializer);
      if (!ts.isIdentifier(variavel.name) || funcao === null) continue;
      juntar(locais, variavel.name.text, descrever(funcao));
      if (exportada) juntar(exportadas, variavel.name.text, descrever(funcao));
    }
  }
  for (const declaracao of fonte.statements) {
    if (ts.isExportAssignment(declaracao) && declaracao.isExportEquals !== true) {
      const funcao = funcaoDe(declaracao.expression);
      const local = ts.isIdentifier(declaracao.expression)
        ? locais.get(declaracao.expression.text)
        : undefined;
      if (funcao !== null) juntar(exportadas, 'default', descrever(funcao));
      else if (local !== undefined && local !== null) juntar(exportadas, 'default', local);
      continue;
    }
    if (!ts.isExportDeclaration(declaracao) || declaracao.isTypeOnly) continue;
    const clausula = declaracao.exportClause;
    if (declaracao.moduleSpecifier !== undefined) {
      if (clausula === undefined) {
        exportadas.set('*', null);
      } else if (ts.isNamespaceExport(clausula)) {
        exportadas.set(clausula.name.text, null);
      } else {
        for (const e of clausula.elements) if (!e.isTypeOnly) exportadas.set(e.name.text, null);
      }
      continue;
    }
    if (clausula === undefined || !ts.isNamedExports(clausula)) continue;
    for (const elemento of clausula.elements) {
      const local = locais.get((elemento.propertyName ?? elemento.name).text);
      if (!elemento.isTypeOnly && local !== undefined && local !== null) {
        juntar(exportadas, elemento.name.text, local);
      }
    }
  }
  return exportadas;
}

/**
 * What the single-caller guard gets wrong about a version of the package's
 * listings module. `faltam`: an exported function it does not cover — a listed
 * helper ({@link AJUDANTES_DOS_LISTINGS}) the call scan
 * ({@link CHAMADA_DOS_LISTINGS}) does not match as a call; any other exported
 * function not listed as pure ({@link PUROS_DOS_LISTINGS}), or listed as pure
 * but async or taking an SP-API client; a re-export this parse cannot see into.
 * `sobram`: a listed name the module no longer exports as a function. Both
 * empty is the pin. The lists and the scan are parameters only so a test can
 * hand it other ones.
 */
function divergenciasDosAjudantes(
  textoDoModulo: string,
  ajudantes: readonly string[] = AJUDANTES_DOS_LISTINGS,
  puros: readonly string[] = PUROS_DOS_LISTINGS,
  nomeia: (texto: string) => boolean = nomeiaOsListings,
): { readonly faltam: readonly string[]; readonly sobram: readonly string[] } {
  const exportadas = funcoesExportadas(textoDoModulo);
  const faltam = [...exportadas]
    .filter(([nome, f]) =>
      ajudantes.includes(nome)
        ? !nomeia(`await ${nome}(x);`)
        : f === null || !puros.includes(nome) || f.assincrona || f.recebeCliente,
    )
    .map(([nome]) => nome);
  return {
    faltam: faltam.sort(),
    sobram: [...ajudantes, ...puros].filter((nome) => !exportadas.has(nome)).sort(),
  };
}

/** The source text of the top-level function `nome` in `texto`, or `null`. */
function textoDaFuncao(texto: string, nome: string): string | null {
  const fonte = ts.createSourceFile('x.ts', texto, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  for (const declaracao of fonte.statements) {
    if (ts.isFunctionDeclaration(declaracao) && declaracao.name?.text === nome) {
      return declaracao.getText(fonte);
    }
  }
  return null;
}

/* -------------------------------- the pinned lines -------------------------------- */

const INVENTARIO = 'apps/amazon/lib/amazon/testing/especificacaoFolhas.json';
const LINHA_INVENTARIO_PRETTIER = INVENTARIO;
const LINHA_INVENTARIO_ATRIBUTOS = `${INVENTARIO} text eol=lf`;

describe('lib/amazon layout', () => {
  const todos = arquivosTs(RAIZ_LIB);
  const fontes = todos.filter((p) => !ehTeste(p));

  it('the scan found the tree (anti-vacuity)', () => {
    expect(fontes.map(rel)).toEqual(
      expect.arrayContaining([
        'env.ts',
        'avisos/avisos.ts',
        'conta/conectar.ts',
        'conta/expiracaoSweep.ts',
        'conta/iniciar.ts',
        'conta/oauthState.ts',
        'conta/status.ts',
        'conta/vinculoVendedor.ts',
        'core/agente.ts',
        'core/contaCache.ts',
        'core/contas.ts',
        'core/contexto.ts',
        'core/credentialStore.ts',
        'core/erros.ts',
        'core/filaTarefas.ts',
        'core/estacionamento.ts',
        'core/formatoDaRef.ts',
        'core/idConta.ts',
        'core/log.ts',
        'core/escrita.ts',
        'core/redacao.ts',
        'core/refCredencial.ts',
        'core/renovacaoUnica.ts',
        'core/respond.ts',
        'core/valvulas.ts',
        'estoque/descobertaEstoque.ts',
        'estoque/envioEstoque.ts',
        'estoque/envioEstoqueFirestore.ts',
        'estoque/familiaEstoque.ts',
        'estoque/familiaEstoqueFirestore.ts',
        'estoque/gateListing.ts',
        'estoque/motivosEstoque.ts',
        'estoque/opcoesEstoque.ts',
        'estoque/planoEstoque.ts',
        'estoque/processarEstoque.ts',
        'estoque/produtorEstoque.ts',
        'estoque/resolverEstoque.ts',
        'estoque/tarefaEstoque.ts',
        'estoque/vinculoEstoque.ts',
        'feeds/destinosLote.ts',
        'feeds/escadaFeed.ts',
        'feeds/provedorLote.ts',
        'feeds/registroFeed.ts',
        'feeds/relatorioFeed.ts',
        'feeds/tarefaLote.ts',
        'feeds/vezFeed.ts',
        'frete/estadoFreteAmazon.ts',
        'frete/intFrete.ts',
        'listings/listingsAmazon.ts',
        'nfe/agendadorNfe.ts',
        'nfe/avisoNfe.ts',
        'nfe/carimboFreteNfe.ts',
        'nfe/conteudoNfe.ts',
        'nfe/decisaoNfe.ts',
        'nfe/destinoAceite.ts',
        'nfe/entregaAmazon.ts',
        'nfe/gatesPedidoNfe.ts',
        'nfe/gatilhoNfe.ts',
        'nfe/motivosNfe.ts',
        'nfe/pedidoNfe.ts',
        'nfe/processarNfe.ts',
        'nfe/reenvioNfe.ts',
        'nfe/statusNfe.ts',
        'nfe/tarefaNfe.ts',
        'notificacoes/agendador.ts',
        'notificacoes/corpo.ts',
        'notificacoes/destinos.ts',
        'notificacoes/envelope.ts',
        'notificacoes/notificacao.ts',
        'notificacoes/prazo.ts',
        'notificacoes/receptor.ts',
        'agendamento/agendadorAgendamento.ts',
        'agendamento/decisaoAgendamento.ts',
        'agendamento/easyShipAmazon.ts',
        'agendamento/entradasAgendamento.ts',
        'agendamento/etiquetaAmazon.ts',
        'agendamento/executarAgendamento.ts',
        'agendamento/processarAgendamento.ts',
        'agendamento/tarefaAgendamento.ts',
        'pedidos/clienteAmazon.ts',
        'pedidos/codigosPedidoAmazon.ts',
        'pedidos/dinheiroAmazon.ts',
        'pedidos/erros.ts',
        'pedidos/escritaPagamento.ts',
        'pedidos/escritaPedido.ts',
        'pedidos/estadoPedidoAmazon.ts',
        'pedidos/falhaLeituraAmazon.ts',
        'pedidos/freteAmazon.ts',
        'pedidos/importarPedido.ts',
        'pedidos/incidentesPedidoAmazon.ts',
        'pedidos/itensAmazon.ts',
        'pedidos/janelaPoll.ts',
        'pedidos/lerPedidoAmazon.ts',
        'pedidos/notificacaoSintetica.ts',
        'pedidos/orcamentoPoll.ts',
        'pedidos/orderIds.ts',
        'pedidos/pacotesAmazon.ts',
        'pedidos/pagamentoAmazon.ts',
        'pedidos/pedidoMapeamento.ts',
        'pedidos/pollPedidos.ts',
        'pedidos/vendaAmazon.ts',
        'pedidos/vinculoProdutoAmazon.ts',
        'testing/documentos.ts',
        'testing/falhaDeEnfileiramento.ts',
        'testing/fakeDb.ts',
        'testing/fakeOauthState.ts',
        'testing/fixtures.ts',
        'testing/guardaDaLaneDeTarefas.ts',
        'testing/pedidoWireAmazon.ts',
        'testing/produtorAgendamento.ts',
        'testing/sandboxBr.ts',
        'testing/zipEtiqueta.ts',
        'sanitizacao/requisicao.ts',
        'sanitizacao/local.ts',
        'sanitizacao/lote.ts',
        'sanitizacao/falsificacao.ts',
        'sanitizacao/zip.ts',
        'sanitizacao/capturaParaFixture.ts',
        'sanitizacao/folhas.ts',
        'sanitizacao/executar.ts',
        'sanitizacao/escrita.ts',
        'fixtures/piiScan.ts',
        'fixtures/wireCorpus.ts',
      ]),
    );
  });

  it('only core/respond.ts imports next/*, and nothing imports the @/ alias', () => {
    for (const arquivo of fontes) {
      const texto = readFileSync(arquivo, 'utf8');
      const importaNext = /from 'next(\/[^']*)?'/.test(texto);
      expect(importaNext, rel(arquivo)).toBe(rel(arquivo) === 'core/respond.ts');
      expect(/from '@\//.test(texto), rel(arquivo)).toBe(false);
    }
  });

  it('reads no process.env', () => {
    for (const arquivo of fontes) {
      expect(readFileSync(arquivo, 'utf8'), rel(arquivo)).not.toContain('process.env');
    }
  });

  it('testing/ is imported by tests only', () => {
    for (const arquivo of fontes) {
      if (rel(arquivo).startsWith('testing/')) continue;
      expect(readFileSync(arquivo, 'utf8'), rel(arquivo)).not.toMatch(/from '[^']*testing\//);
    }
    // …and nothing outside lib/amazon reaches it from production code either —
    // the functions codebase included (3-d): its bundle ships to the cloud.
    for (const arquivo of arquivosTs(join(RAIZ_APP, 'app')).filter((p) => !ehTeste(p))) {
      expect(readFileSync(arquivo, 'utf8'), relApp(arquivo)).not.toMatch(/amazon\/testing\//);
    }
    const funcoes = fontesDasFuncoes();
    expect(funcoes.length).toBeGreaterThanOrEqual(5);
    for (const arquivo of funcoes) {
      expect(importaDoublesDeTeste(readFileSync(arquivo, 'utf8')), relApp(arquivo)).toBe(false);
    }
  });

  it('only the context loader reads through the conta cache — the connect flow never does', () => {
    // A cached copy that `isFresh` accepts (active, connected) would hide a conta
    // deleted mid-callback, and the undo would leave its credential orphaned.
    // The callback may only INVALIDATE the cache (`invalidarContaEmCache`).
    // The functions codebase (3-d) is read too: it binds the same pipeline.
    const fontes = fontesDeProducaoDoApp();
    const leitores = fontes
      .filter((p) => readFileSync(p, 'utf8').includes('lerContaEmCache'))
      .map((p) => (p.startsWith(RAIZ_LIB) ? rel(p) : relApp(p)))
      .sort();
    expect(leitores).toEqual(['core/contaCache.ts', 'core/contexto.ts']);
    // Anti-vacuity (3-d): the scan reads the functions codebase's own files.
    expect(fontes.map(relApp)).toEqual(
      expect.arrayContaining(['functions/src/index.ts', 'functions/src/depsLeitura.ts']),
    );
  });

  it('no route imports the park', () => {
    const rotas = arquivosTs(join(RAIZ_APP, 'app')).filter((p) => /[\\/]route\.ts$/.test(p));
    expect(rotas.length).toBeGreaterThanOrEqual(5);
    for (const rota of rotas) {
      expect(readFileSync(rota, 'utf8'), relApp(rota)).not.toMatch(/estacionamento/);
    }
  });

  // Retitled in step 5: a WriteBatch is now also a multi-document atomic write
  // (the ONE batch site, guarded below); this guard is about the TRANSACTION call.
  it('no file of this app names the transaction call (the multi-document read-and-write)', () => {
    const palavra = ['run', 'Transaction'].join('');
    const arquivos = arquivosTs(RAIZ_APP);
    expect(arquivos.length).toBeGreaterThan(40);
    for (const arquivo of arquivos) {
      expect(readFileSync(arquivo, 'utf8').includes(palavra), relApp(arquivo)).toBe(false);
    }
  });

  it('every test file sits beside a vitest-collected path (the config includes app, lib and the proxy)', () => {
    expect(existsSync(join(RAIZ_APP, 'proxy.test.ts'))).toBe(true);
    const config = readFileSync(join(RAIZ_APP, 'vitest.config.ts'), 'utf8');
    expect(config).toContain("'{app,lib,functions}/**/*.test.ts'");
    expect(config).toContain("'proxy.test.ts'");
  });

  // PR 3-e. The two configs PARTITION the app's tests by suffix, and a drift is
  // silent both ways: an emulator suite the offline config collects skips for
  // lack of its emulator host and reports green in `CI test`, and one neither
  // config collects runs nowhere. The emulator config runs only in ci-amazon.yml.
  // An app-wide directory walk (like the getFunctions( scan): CI headroom, not a budget.
  it(
    'the emulator config collects exactly the two emulator suffixes, and the offline config excludes them',
    { timeout: 30_000 },
    () => {
      const offline = readFileSync(join(RAIZ_APP, 'vitest.config.ts'), 'utf8');
      const emulador = readFileSync(join(RAIZ_APP, 'vitest.tasks.config.ts'), 'utf8');
      const includes = [...emulador.matchAll(/\binclude:\s*\[([^\]]*)\]/g)];
      expect(includes).toHaveLength(1);
      // The quoted entries, whole: a glob holds commas inside its braces.
      const globs = [...(includes[0]?.[1] ?? '').matchAll(/'([^']*)'/g)].map((m) => m[1]);
      expect(globs).toEqual([
        '{app,lib,functions}/**/*.{tasks,firestore}.test.ts',
        '*.{tasks,firestore}.test.ts',
      ]);
      expect(emulador).toContain("setupFiles: ['./vitest.tasks.setup.ts']");
      expect(emulador).toContain('fileParallelism: false');
      // Unanchored on purpose (the config says why): a root-level suite too.
      expect(offline).toContain("'**/*.firestore.test.ts'");
      expect(offline).toContain("'**/*.tasks.test.ts'");
      const pacote = JSON.parse(readFileSync(join(RAIZ_APP, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>;
      };
      expect(pacote.scripts['test:tasks']).toBe('vitest run --config vitest.tasks.config.ts');
      // Every emulator suite on disk sits where that include collects it — and
      // the scan found the three this PR adds (anti-vacuity).
      const suites = arquivosTs(RAIZ_APP)
        .map(relApp)
        .filter((p) => /\.(tasks|firestore)\.test\.ts$/.test(p));
      expect(suites).toEqual(
        expect.arrayContaining([
          'app/api/webhooks/amazon/route.tasks.test.ts',
          'functions/src/filaLeitura.tasks.test.ts',
          'functions/src/onIntegracaoAmazonChanged.tasks.test.ts',
          'lib/amazon/notificacoes/notificacao.firestore.test.ts',
        ]),
      );
      for (const suite of suites) {
        expect(/^(?:app|lib|functions)\//.test(suite) || !suite.includes('/'), suite).toBe(true);
      }
    },
  );

  // PR 3-e, D11's second layer. The setup only ever runs inside the lane, so a
  // refusal deleted from it fails nothing anywhere: pin that it CALLS both
  // (their behaviour is `testing/guardaDaLaneDeTarefas.test.ts`'s) and throws
  // on each answer, outside any comment.
  it('the emulator setup runs both D11 refusals and throws on them', () => {
    const setup = semComentarios(readFileSync(join(RAIZ_APP, 'vitest.tasks.setup.ts'), 'utf8'));
    // The printer re-quotes string literals, so the module specifier is matched either way.
    expect(setup).toMatch(/from ['"]\.\/lib\/amazon\/testing\/guardaDaLaneDeTarefas['"]/);
    expect(setup).toMatch(
      /if \(chamadasLigadasNoAmbiente\(process\.env\)\) \{\s*throw new Error\(/,
    );
    expect(setup).toMatch(
      /const (\w+) = envsDoArtefatoQueNomeiamAChave\(\);\s*if \(\1\.length > 0\) \{\s*throw new Error\(/,
    );
    // …and the fetch kill-switch replaces the global fetch, in this process.
    expect(setup).toMatch(/globalThis\.fetch = \(async \(/);
  });

  // PR 3-e. The same argument for the two fail-loud gates: the lane always has
  // both emulator hosts, so neither gate ever fires there, and deleting one
  // fails nothing anywhere — while it is all that keeps a lane missing an
  // emulator from skipping every suite and exiting 0 on a `required` row.
  it('the emulator setup throws without either emulator host under CI or REQUIRE_EMULATOR', () => {
    const setup = semComentarios(readFileSync(join(RAIZ_APP, 'vitest.tasks.setup.ts'), 'utf8'));
    expect(setup).toMatch(
      /export const EMULATED = Boolean\(process\.env\.FIRESTORE_EMULATOR_HOST\);/,
    );
    expect(setup).toMatch(
      /if \(!EMULATED && \(process\.env\.CI \|\| process\.env\.REQUIRE_EMULATOR\)\) \{\s*throw new Error\(/,
    );
    expect(setup).toMatch(
      /if \(!process\.env\.CLOUD_TASKS_EMULATOR_HOST && \(process\.env\.CI \|\| process\.env\.REQUIRE_EMULATOR\)\) \{\s*throw new Error\(/,
    );
  });
});

describe('the step-2b logger guards', () => {
  it('the redactor imports only zod and @delfrance/core/{wire,documents}; the two format modules import nothing', () => {
    const permitido = (espec: string) =>
      espec === 'zod' || espec === '@delfrance/core/wire' || espec === '@delfrance/core/documents';
    const redator = lerDoDisco('core/redacao.ts') ?? '';
    expect(especificadores(redator).filter((e) => !permitido(e))).toEqual([]);
    // Anti-vacuity: the reader sees the redactor's real imports.
    expect(especificadores(redator)).toEqual(
      expect.arrayContaining(['zod', '@delfrance/core/wire', '@delfrance/core/documents']),
    );
    for (const arquivo of ['core/formatoDaRef.ts', 'core/idConta.ts']) {
      expect(lerDoDisco(arquivo), arquivo).not.toBeNull();
      expect(especificadores(lerDoDisco(arquivo) ?? ''), arquivo).toEqual([]);
    }
  });

  it("the logger's and the valves' import closure reaches no Admin SDK, admin data layer, Next or @/ alias", () => {
    const fecho = fechoDeImportacoes(ENTRADAS_DO_FECHO, lerDoDisco);
    expect(fecho.arquivos).toEqual([...ENTRADAS_DO_FECHO, 'env.ts'].sort());
    expect(fecho.externos.filter(proibidoNoFecho)).toEqual([]);
    // Step 14 (PR 14-b): the NF-e digest's `node:crypto` lives in `nfe/conteudoNfe.ts`
    // and never reaches the logger, under either spelling.
    expect(fecho.externos.filter((e) => e === 'node:crypto' || e === 'crypto')).toEqual([]);
    // Anti-vacuity: the closure really walks the package and core imports.
    expect(fecho.externos).toEqual(
      expect.arrayContaining(['@delfrance/integrations-amazon-sp-api', 'zod']),
    );
  });

  it('the observer seam: only criarObservadorAmazon(…) is handed to the package, at exactly 5 sites, and only log.ts names the raw event', () => {
    const fontes = arquivosTs(RAIZ_APP).filter((p) => !ehTeste(p));
    const violacoes = fontes.flatMap((p) => violacoesDoSeam(relApp(p), readFileSync(p, 'utf8')));
    expect(violacoes).toEqual([]);
    // Anti-vacuity: the five wired sites — the LWA refresh, the SP-API client,
    // the code exchange, (step 14, PR 14-b) the write engine's write client and
    // (W5) the grantless exchange — and the logger itself is exempt.
    const sites = fontes.flatMap((p) =>
      [...readFileSync(p, 'utf8').matchAll(new RegExp(SEAM_OK.replace('(', '\\('), 'g'))].map(() =>
        relApp(p),
      ),
    );
    expect(sites.sort()).toEqual([
      'lib/amazon/conta/conectar.ts',
      'lib/amazon/core/contexto.ts',
      'lib/amazon/core/contexto.ts',
      'lib/amazon/core/contexto.ts',
      'lib/amazon/core/escrita.ts',
    ]);
    expect(fontes.map(relApp)).toContain(ARQUIVO_DO_LOGGER);
  });

  it('no `.message` inside the arguments of a logger call, under lib/amazon, app/ and functions/src', () => {
    const fontes = fontesDeProducaoDoApp();
    const achados = fontes.flatMap((p) => mensagensLogadas(relApp(p), readFileSync(p, 'utf8')));
    expect(achados).toEqual([]);
    // Anti-vacuity (3-d): the scan reads the functions codebase's own lines.
    expect(fontes.map(relApp)).toEqual(
      expect.arrayContaining(['functions/src/index.ts', 'functions/src/filaLeitura.ts']),
    );
    // Anti-vacuity: the scan sees the real logger calls AND the non-call writers.
    const chamadas = fontes.flatMap((p) =>
      [...readFileSync(p, 'utf8').matchAll(CHAMADA_DE_LOG)].map((m) => m[0]),
    );
    expect(chamadas.length).toBeGreaterThanOrEqual(15);
    expect(chamadas).toEqual(
      expect.arrayContaining([
        'registrarEventoAmazon(',
        'registrarChamadaBloqueadaAmazon(',
        'registrarValvulaAmazon(',
      ]),
    );
  });

  // An app-wide parse (≈ 0.2–0.4 s locally, more on a CI runner): CI headroom, not a budget.
  it(
    'only core/log.ts writes a `trechoCorpo` campo (the sink exempts it on a call line)',
    { timeout: 30_000 },
    () => {
      const fontes = fontesDeProducaoDoApp();
      const escritores = fontes
        .filter((p) => /\btrechoCorpo\b/.test(semComentarios(readFileSync(p, 'utf8'))))
        .map(relApp);
      expect(escritores).toEqual([ARQUIVO_DO_LOGGER]);
      // Anti-vacuity (3-d): the scan reads the functions codebase's own lines.
      expect(fontes.map(relApp)).toEqual(
        expect.arrayContaining(['functions/src/index.ts', 'functions/src/filaLeitura.ts']),
      );
    },
  );

  // A parse of every production file under lib/amazon: it took 5.5 s on a CI runner (#2130, #2142)
  // against vitest's 5 s default. CI headroom, not a budget — the same as the app-wide parse above.
  it(
    'no `console.` under lib/amazon (comments aside): the sink writes stdout itself',
    { timeout: 30_000 },
    () => {
      for (const arquivo of arquivosTs(RAIZ_LIB).filter((p) => !ehTeste(p))) {
        expect(semComentarios(readFileSync(arquivo, 'utf8')), rel(arquivo)).not.toMatch(
          /\bconsole\./,
        );
      }
    },
  );

  it('neither the logger nor the redactor has a `catch` at all (total by construction)', () => {
    for (const arquivo of ['core/log.ts', 'core/redacao.ts']) {
      const codigo = semComentarios(lerDoDisco(arquivo) ?? '');
      expect(codigo.length, arquivo).toBeGreaterThan(1000);
      expect(codigo, arquivo).not.toMatch(/\bcatch\b/);
    }
  });

  it('the generated leaf inventory keeps its .prettierignore and .gitattributes lines', () => {
    const linhas = (arquivo: string) =>
      readFileSync(join(RAIZ_REPO, arquivo), 'utf8').split(/\r?\n/);
    expect(linhas('.prettierignore')).toContain(LINHA_INVENTARIO_PRETTIER);
    expect(linhas('.gitattributes')).toContain(LINHA_INVENTARIO_ATRIBUTOS);
    expect(existsSync(join(RAIZ_REPO, INVENTARIO))).toBe(true);
  });
});

describe('the step-3 intake guards', () => {
  it('no seller id inside the arguments of a logger call, under lib/amazon, app/ and functions/src', () => {
    const fontes = fontesDeProducaoDoApp();
    const achados = fontes.flatMap((p) => sellersLogados(relApp(p), readFileSync(p, 'utf8')));
    expect(achados).toEqual([]);
    // Anti-vacuity (3-d): the scan reads the functions codebase's own lines.
    expect(fontes.map(relApp)).toEqual(
      expect.arrayContaining(['functions/src/index.ts', 'functions/src/filaLeitura.ts']),
    );
    // Anti-vacuity: the scan reads the intake's own logger calls, and the intake
    // really does handle the seller id beside them.
    const intake = readFileSync(join(RAIZ_LIB, 'notificacoes', 'notificacao.ts'), 'utf8');
    expect([...intake.matchAll(CHAMADA_DE_LOG)].map((m) => m[0])).toEqual(
      expect.arrayContaining(['registrarEventoAmazon(', 'registrarChamadaBloqueadaAmazon(']),
    );
    expect(NOME_DE_SELLER_ID.test(intake)).toBe(true);
  });

  it(`among PRODUCTION files under lib/amazon, only ${IMPORTADOR_DO_SDK_DE_TAREFAS} imports firebase-admin/functions`, () => {
    const fontes = arquivosTs(RAIZ_LIB).map((p) => [rel(p), readFileSync(p, 'utf8')] as const);
    expect(importadoresDoSdkDeTarefas(fontes)).toEqual([IMPORTADOR_DO_SDK_DE_TAREFAS]);
    // Anti-vacuity: the test double that builds the SDK's classes is seen, and exempt.
    expect(
      fontes.some(
        ([c, t]) =>
          c === 'testing/falhaDeEnfileiramento.ts' &&
          especificadores(t).includes('firebase-admin/functions'),
      ),
    ).toBe(true);
  });

  // An app-wide parse (≈ 0.2–0.4 s locally, more on a CI runner): CI headroom, not a budget.
  it(
    'no file under lib/amazon calls getFunctions(, and the FIVE composition roots are the app’s only callers, each binding its own queue',
    { timeout: 30_000 },
    () => {
      const lib = arquivosTs(RAIZ_LIB).filter((p) => !ehTeste(p));
      expect(lib.filter((p) => chamaGetFunctions(readFileSync(p, 'utf8'))).map(rel)).toEqual([]);
      // The EXACT list of composition roots, app-wide: the App Hosting
      // `lib/firebase/filaLeitura.ts` (3-c: the receiver's; since step 14, PR
      // 14-d, the re-drive route's NF-e producer too; since step 12a, PR 12-c,
      // the receiver's jobs producer), the functions codebase's
      // `functions/src/agendador.ts` (3-d, the step-4 poll's), its NF-e root
      // `functions/src/agendadorNfe.ts` (step 14, PR 14-c), its scheduling
      // root `functions/src/agendadorAgendamento.ts` (step 15, PR 15-c) and its
      // stock root `functions/src/agendadorEstoque.ts` (step 12a, PR 12-c: the
      // jobs queue; step 12, PR 12-e1: the stock queue).
      // Every file the walk returns (`.ts`, `.tsx`, `.mjs`): a `.tsx` page is app code too.
      const app = arquivosTs(RAIZ_APP).filter((p) => !ehTeste(p));
      expect(app.length).toBeGreaterThan(40);
      const raizes = app
        .filter((p) => chamaGetFunctions(readFileSync(p, 'utf8')))
        .map(relApp)
        .sort();
      expect(raizes).toEqual(
        [
          ARQUIVO_RAIZ_DA_FILA_FUNCOES,
          ARQUIVO_RAIZ_DA_FILA,
          ARQUIVO_RAIZ_DA_FILA_NFE,
          ARQUIVO_RAIZ_DA_FILA_AGENDAMENTO,
          ARQUIVO_RAIZ_DO_AGENDADOR_ESTOQUE,
        ].sort(),
      );
      // ★ Each root's queue set: the NF-e producer added to the functions
      // codebase's reads-queue root (whose closure reaches the context) is a
      // different table; the App Hosting root binds both.
      const filas = Object.fromEntries(
        raizes.map((r) => [r, filasDaRaiz(lerDoApp(r) ?? '')] as const),
      );
      expect(filas).toEqual(FILAS_DE_CADA_RAIZ);
    },
  );

  // DIRECT imports only: the closure still reaches them through `./notificacao`
  // and `../env`. That the happy path never uses them is pinned elsewhere:
  // `receptor.test.ts` (the db resolver never called, zero Firestore operations)
  // and `prazos.test.ts` (no Amazon call site in the route or its bodies).
  it('neither the push receiver route nor the receptor DIRECTLY imports the context, the conta reads, the park or the package', () => {
    const violacoes = ARQUIVOS_DO_RECEPTOR.flatMap((arquivo) => {
      const texto = lerDoApp(arquivo);
      expect(texto, arquivo).not.toBeNull();
      return importacoesProibidasNoReceptor(arquivo, texto ?? '');
    });
    expect(violacoes).toEqual([]);
    // Anti-vacuity: the scan reads the receptor's real imports.
    expect(especificadores(lerDoApp(ARQUIVOS_DO_RECEPTOR[1]) ?? '')).toEqual(
      expect.arrayContaining(['./notificacao', './agendador', '@delfrance/data/admin/signatures']),
    );
  });

  it('the receiver compares the relay key ONLY through the shared primitive (#1431)', () => {
    const receptor = semComentarios(lerDoApp(ARQUIVOS_DO_RECEPTOR[1]) ?? '');
    expect(receptor).toContain('verifyStaticSecret(');
    expect(receptor).not.toMatch(CRIPTO_LOCAL);
  });

  it('the route file sits at the relay contract’s path (CAMINHO_RECEPTOR_AMAZON)', () => {
    expect(ARQUIVOS_DO_RECEPTOR[0]).toBe(`app${CAMINHO_RECEPTOR_AMAZON}/route.ts`);
    expect(existsSync(join(RAIZ_APP, ...ARQUIVOS_DO_RECEPTOR[0].split('/')))).toBe(true);
    // …and that route exports the one verb the relay sends.
    expect(lerDoApp(ARQUIVOS_DO_RECEPTOR[0])).toMatch(/export async function POST\(/);
  });
});

describe('the step-3 functions codebase guards (3-d)', () => {
  it('the scan found the codebase (anti-vacuity)', () => {
    const funcoes = fontesDasFuncoes().map(relApp);
    expect(funcoes.length).toBeGreaterThanOrEqual(5);
    expect(funcoes).toEqual(
      expect.arrayContaining([
        'functions/src/agendador.ts',
        'functions/src/depsLeitura.ts',
        'functions/src/filaLeitura.ts',
        'functions/src/index.ts',
        'functions/src/lib/admin.ts',
        'functions/src/onIntegracaoAmazonChanged.ts',
        'functions/src/options.ts',
        'functions/src/pollPedidos.ts',
        'functions/src/tasksInvoker.ts',
      ]),
    );
  });

  it('no functions/src file opens a second logger: no firebase-functions logger, no console.', () => {
    const achados = fontesDasFuncoes().flatMap((p) =>
      loggersParalelos(readFileSync(p, 'utf8')).map((a) => `${relApp(p)}: ${a}`),
    );
    expect(achados).toEqual([]);
    // Anti-vacuity: the scan reads the codebase's real firebase-functions imports.
    const imports = fontesDasFuncoes().flatMap((p) => especificadores(readFileSync(p, 'utf8')));
    expect(imports).toEqual(
      expect.arrayContaining([
        'firebase-functions/v2',
        'firebase-functions/v2/scheduler',
        'firebase-functions/v2/tasks',
      ]),
    );
  });

  it('every log call in functions/src writes through LOGGER_STDOUT_AMAZON', () => {
    let chamadas = 0;
    const fora: string[] = [];
    for (const p of fontesDasFuncoes()) {
      const r = chamadasDeLogNasFuncoes(relApp(p), readFileSync(p, 'utf8'));
      chamadas += r.chamadas;
      fora.push(...r.fora);
    }
    expect(fora).toEqual([]);
    // Anti-vacuity: the dispatch line, the two lane lines and the expiry line.
    expect(chamadas).toBeGreaterThanOrEqual(3);
  });
});

describe('the step-4 backstop poll guards (4-a)', () => {
  const pedidos = arquivosTs(join(RAIZ_LIB, 'pedidos')).filter((p) => !ehTeste(p));

  it('pedidos/ reads no process environment: the environment is the deps’ `ambiente`', () => {
    expect(pedidos.map(rel).sort()).toEqual([
      'pedidos/clienteAmazon.ts',
      'pedidos/codigosPedidoAmazon.ts',
      'pedidos/dinheiroAmazon.ts',
      'pedidos/erros.ts',
      'pedidos/escritaPagamento.ts',
      'pedidos/escritaPedido.ts',
      'pedidos/estadoPedidoAmazon.ts',
      'pedidos/falhaLeituraAmazon.ts',
      'pedidos/freteAmazon.ts',
      'pedidos/importarPedido.ts',
      'pedidos/incidentesPedidoAmazon.ts',
      'pedidos/itensAmazon.ts',
      'pedidos/janelaPoll.ts',
      'pedidos/lerPedidoAmazon.ts',
      'pedidos/notificacaoSintetica.ts',
      'pedidos/orcamentoPoll.ts',
      'pedidos/orderIds.ts',
      'pedidos/pacotesAmazon.ts',
      'pedidos/pagamentoAmazon.ts',
      'pedidos/pedidoMapeamento.ts',
      'pedidos/pedidosADespachar.ts',
      'pedidos/pedidosADespacharRelatorio.ts',
      'pedidos/pollPedidos.ts',
      'pedidos/processarImportacaoManual.ts',
      'pedidos/solicitarImportacaoManual.ts',
      'pedidos/vendaAmazon.ts',
      'pedidos/vinculoProdutoAmazon.ts',
    ]);
    for (const arquivo of pedidos) {
      expect(readFileSync(arquivo, 'utf8'), rel(arquivo)).not.toMatch(/process\s*\.\s*env/);
    }
  });

  // An app-wide parse (≈ 0.2–0.4 s locally, more on a CI runner): CI headroom, not a budget.
  it(
    `searchOrders has exactly TWO caller modules under lib/amazon, app/, functions/src and scripts/: ${CHAMADOR_DE_SEARCH_ORDERS} and the read-only report ${RELATORIO_DE_SEARCH_ORDERS}`,
    { timeout: 30_000 },
    () => {
      const fontes = fontesDoChamadorDeSearchOrders();
      const nomeiam = fontes
        .filter((p) => nomeiaSearchOrders(readFileSync(p, 'utf8')))
        .map(relApp)
        .sort();
      expect(nomeiam.filter((p) => !NOMEIAM_SEARCH_ORDERS_SEM_CHAMAR.includes(p))).toEqual(
        [CHAMADOR_DE_SEARCH_ORDERS, RELATORIO_DE_SEARCH_ORDERS].sort(),
      );
      // Anti-vacuity: the scan sees the redactor's table (exempt, by name) and
      // reads the functions codebase and the app's scripts too.
      expect(nomeiam).toEqual(expect.arrayContaining(NOMEIAM_SEARCH_ORDERS_SEM_CHAMAR));
      expect(fontes.map(relApp)).toEqual(
        expect.arrayContaining([
          'functions/src/index.ts',
          'scripts/sanitizar.ts',
          CHAMADOR_DE_SEARCH_ORDERS,
        ]),
      );
    },
  );

  it('the poll narrows an enqueue failure through ehFalhaDoSdkDeTarefasAmazon and imports no SDK module', () => {
    const texto = lerDoApp(CHAMADOR_DE_SEARCH_ORDERS) ?? '';
    expect(semComentarios(texto)).toMatch(/\behFalhaDoSdkDeTarefasAmazon\(/);
    const especs = especificadores(texto);
    // The Cloud Tasks SDK's two error modules: the narrowing lives in
    // core/filaTarefas.ts, re-exported by agendador.ts (step 14, PR 14-c).
    expect(
      especs.filter((e) => e === 'firebase-admin/functions' || e === 'firebase-admin/app'),
    ).toEqual([]);
    expect(especs).toContain('../notificacoes/agendador');
  });

  it('the read-only report — searchOrders’ second caller — checks the poll document before the context, and makes no Firestore write call', () => {
    const codigo = semComentarios(lerDoApp(RELATORIO_DE_SEARCH_ORDERS) ?? '');
    // The poll check: the poll handle read, its `poll-ativo` answer, BEFORE the context loads.
    const poll = codigo.search(/\bpollPedidosAmazonCollection\.docRef\(/);
    const contexto = codigo.search(/\bloadAmazonContext\(/);
    expect(poll).toBeGreaterThan(-1);
    expect(contexto).toBeGreaterThan(poll);
    expect(codigo).toMatch(/\bmotivo:\s*["']poll-ativo["']/);
    // Read-only: neither the report nor its pure half writes (the context's own
    // access-token persist is the guarded token path's, outside both).
    for (const arquivo of [RELATORIO_DE_SEARCH_ORDERS, 'lib/amazon/pedidos/pedidosADespachar.ts']) {
      const fonte = semComentarios(lerDoApp(arquivo) ?? '');
      expect(fonte.length, arquivo).toBeGreaterThan(0);
      expect(fonte.match(ESCRITA_FIRESTORE_NO_AGENDAMENTO) ?? [], arquivo).toEqual([]);
    }
    // Anti-vacuity: the report DOES read (keys only) and DOES call the helper.
    expect(codigo).toMatch(/\bdb\.getAll\(/);
    expect(codigo).toMatch(/\bbuscarPedidosADespachar\(/);
  });
});

describe('the step-14 Delivery calls’ single caller (14-c)', () => {
  // App-wide parses: CI headroom, not a budget.
  it.each<[string, (texto: string) => boolean]>([
    ['getInvoiceStatus', nomeiaStatusDaNfe],
    ['submitInvoice', nomeiaEnvioDaNfe],
  ])(
    `%s has exactly ONE caller module under lib/amazon, app/, functions/src and scripts/: ${CHAMADOR_DA_ENTREGA}`,
    { timeout: 30_000 },
    (_operacao, nomeia) => {
      const nomeiam = fontesDoChamadorDeSearchOrders()
        .filter((p) => nomeia(readFileSync(p, 'utf8')))
        .map(relApp)
        .sort();
      expect(nomeiam.filter((p) => !NOMEIAM_A_ENTREGA_SEM_CHAMAR.includes(p))).toEqual([
        CHAMADOR_DA_ENTREGA,
      ]);
      // Anti-vacuity: the scan sees the exempt mentions, by name.
      expect(nomeiam).toEqual(expect.arrayContaining(NOMEIAM_A_ENTREGA_SEM_CHAMAR));
    },
  );

  it('the Delivery scans find every call shape, and nothing alike', () => {
    for (const fonte of [
      'await consultarStatusNotaFiscal(contexto.cliente, orderId);',
      'cliente.get({ operacao: OPERACAO_GET_INVOICE_STATUS, caminho: c, schema });',
      'cliente.get({ operacao: op, caminho: CAMINHO_STATUS_NOTA_FISCAL, schema });',
      "cliente.get({ operacao: 'getInvoiceStatus', caminho: c, schema: respostaStatusNotaFiscalSchema });",
    ]) {
      expect(nomeiaStatusDaNfe(fonte), fonte).toBe(true);
    }
    for (const fonte of [
      'await enviarNotaFiscal(escritor, entrada);',
      'escritor.post({ operacao: OPERACAO_SUBMIT_INVOICE, caminho: c, corpo, schema });',
      'escritor.post({ operacao: op, caminho: CAMINHO_NOTA_FISCAL, corpo, schema });',
      'escritor.post({ operacao: `submitInvoice`, caminho: c, corpo, schema });',
    ]) {
      expect(nomeiaEnvioDaNfe(fonte), fonte).toBe(true);
    }
    for (const fonte of [
      '// consultarStatusNotaFiscal(cliente, id)',
      '/* enviarNotaFiscal(escritor, e) */',
      '/** the ONE `submitInvoice` of the stored proc */ const y = 1;',
      'const x = enviarNotaFiscalAmazon;',
      "const nome = 'getInvoiceStatuses';",
      'lerStatusNfeNaAmazon(contexto, orderId);',
      'enviarNfeNaAmazon(escritor, orderId, conteudo);',
    ]) {
      expect(nomeiaStatusDaNfe(fonte) || nomeiaEnvioDaNfe(fonte), fonte).toBe(false);
    }
  });
});

describe('the step-5 order import guards (5-d)', () => {
  // App-wide parses: CI headroom, not a budget.
  it(
    `getOrder has exactly ONE caller module under lib/amazon, app/, functions/src and scripts/: ${CHAMADOR_DE_GET_ORDER}`,
    { timeout: 30_000 },
    () => {
      const fontes = fontesDoChamadorDeSearchOrders();
      const nomeiam = fontes
        .filter((p) => nomeiaGetOrder(readFileSync(p, 'utf8')))
        .map(relApp)
        .sort();
      expect(nomeiam.filter((p) => !NOMEIAM_GET_ORDER_SEM_CHAMAR.includes(p))).toEqual([
        CHAMADOR_DE_GET_ORDER,
      ]);
      // Anti-vacuity: the scan sees the exempt mentions, by name.
      expect(nomeiam).toEqual(expect.arrayContaining(NOMEIAM_GET_ORDER_SEM_CHAMAR));
    },
  );

  it('the freight module’s getOrder mention cannot be a call: it loads the SP-API package as TYPES only, and no context or client (PR 7)', () => {
    const valores = importacoesDeValor(lerDoApp('lib/amazon/frete/estadoFreteAmazon.ts') ?? '');
    // Anti-vacuity: the parse saw its value imports.
    expect(valores).toEqual(expect.arrayContaining(['@delfrance/schemas']));
    expect(
      valores.filter(
        (e) => ehDoPacoteSpApi(e) || /core\/(?:contexto|agente)|notificacoes\//.test(e),
      ),
    ).toEqual([]);
    expect(especificadores(lerDoApp('lib/amazon/frete/estadoFreteAmazon.ts') ?? '')).toContain(
      PACOTE_SP_API,
    );
    // The synthetic positive: a value import of the package is seen.
    expect(importacoesDeValor(`import { buscarPedido } from '${PACOTE_SP_API}';`)).toEqual([
      PACOTE_SP_API,
    ]);
  });

  it(
    `exactly ONE production module opens a WriteBatch: ${LOTE_DO_IMPORTADOR}`,
    { timeout: 30_000 },
    () => {
      const fontes = fontesDoChamadorDeSearchOrders();
      const abrem = fontes
        .filter((p) => abreLote(readFileSync(p, 'utf8')))
        .map(relApp)
        .sort();
      expect(abrem).toEqual([LOTE_DO_IMPORTADOR]);
    },
  );

  it('the importer’s types come FROM notificacao.ts — never the reverse (plan §3 decision 48)', () => {
    const notificacao = lerDoApp('lib/amazon/notificacoes/notificacao.ts') ?? '';
    expect(especificadores(notificacao).filter((e) => /importarPedido/.test(e))).toEqual([]);
    const importador = lerDoApp('lib/amazon/pedidos/importarPedido.ts') ?? '';
    expect(especificadores(importador)).toContain('../notificacoes/notificacao');
    // The ViaCEP module is named by NEITHER (the port is structural; 5-e's root names it).
    expect(notificacao).not.toMatch(/@delfrance\/core\/cep/);
    expect(importador).not.toMatch(/@delfrance\/core\/cep/);
  });
});

describe('the step-5 seam guards (5-e)', () => {
  // App-wide scans: CI headroom, not a budget.
  it(
    `${SEAM_DO_IMPORTADOR} is imported ONLY by the functions codebase's two roots`,
    { timeout: 30_000 },
    () => {
      const alvo = SEAM_DO_IMPORTADOR.replace(/\.ts$/, '');
      const fontes = fontesDeTodoOApp();
      const importadores = fontes
        .map((p) => [relApp(p), readFileSync(p, 'utf8')] as const)
        .filter(([arquivo, texto]) => importaModulo(arquivo, texto, alvo))
        .map(([arquivo]) => arquivo)
        .sort();
      expect(importadores).toEqual([...IMPORTADORES_DO_SEAM].sort());
      // Anti-vacuity: the scan read the seam's own file, the receiver's, and the
      // App Hosting files outside `lib/amazon` (the queue's root, the proxy).
      expect(fontes.map(relApp)).toEqual(
        expect.arrayContaining([
          SEAM_DO_IMPORTADOR,
          ARQUIVOS_DO_RECEPTOR[1],
          ...FORA_DE_LIB_AMAZON,
        ]),
      );
    },
  );

  it(
    `the ViaCEP module is named by exactly ONE production file of the app: ${NOMEIA_VIA_CEP}`,
    { timeout: 30_000 },
    () => {
      const fontes = fontesDeTodoOApp();
      const nomeiam = fontes
        .filter((p) => especificadores(readFileSync(p, 'utf8')).some(ehViaCep))
        .map(relApp)
        .sort();
      expect(nomeiam).toEqual([NOMEIA_VIA_CEP]);
      // Anti-vacuity: the scan reached the App Hosting files outside `lib/amazon`.
      expect(fontes.map(relApp)).toEqual(expect.arrayContaining(FORA_DE_LIB_AMAZON));
    },
  );

  // A walk of every App Hosting entry: CI headroom, not a budget.
  it(
    '★ the App Hosting union walk (every route but the label route, which has its own walk below; the receiver, its producer and root) never reaches the seam, the importer, the write engine or the four scheduling modules, and no app file of it imports the ViaCEP module or node:crypto — type edges and the @/ alias walked',
    { timeout: 30_000 },
    () => {
      const fecho = fechoDeImportacoes(
        entradasDaUniaoDoAppHosting(),
        lerDoApp,
        resolverAliasDoApp(lerDoApp),
      );
      expect(violacoesDoAppHosting(fecho)).toEqual([]);
      // Anti-vacuity: the walk entered the routes' aliased modules and reached the
      // pipeline the receiver persists through — and the step-5 modules it MAY
      // reach (the error classes the classifier names, the D17 codes by type) —
      // and, since step 14 (PR 14-d), the NF-e re-drive route, its body and the
      // NF-e producer it enqueues through; and, since step 9 (PR 9-a), the two link
      // routes, their body, the ONE listings caller (its two reads) and the shared
      // children seek; and, since step 10 (PR 10-c2), the listing editor's two read
      // routes, their body, the definitions service and its ONE client; and, since step 11
      // (PR 11-e2), the editor's live read: its route, its body and turn, the strict body
      // reader and the batched live read.
      expect(fecho.arquivos).toEqual(
        expect.arrayContaining([
          ROTA_AO_VIVO,
          CORPO_AO_VIVO,
          'lib/amazon/anunciosAoVivo/vezAoVivo.ts',
          'lib/amazon/core/corpoEstrito.ts',
          'lib/amazon/listings/anuncioAoVivo.ts',
          'lib/amazon/listings/leituraLoteListings.ts',
          'app/api/marketplace/amazon/definicao-produto/route.ts',
          'app/api/marketplace/amazon/enviar-nfe/route.ts',
          'app/api/marketplace/amazon/tipos-de-produto/route.ts',
          'app/api/marketplace/amazon/vincular/route.ts',
          'app/api/marketplace/amazon/vincular-pedido/route.ts',
          'app/api/webhooks/amazon/route.ts',
          'lib/amazon/core/respond.ts',
          'lib/amazon/definicoes/clienteDefinicoes.ts',
          'lib/amazon/definicoes/corpoDefinicao.ts',
          'lib/amazon/definicoes/obterDefinicao.ts',
          'lib/amazon/listings/listingsAmazon.ts',
          'lib/amazon/listings/selecaoManual.ts',
          'lib/amazon/nfe/agendadorNfe.ts',
          'lib/amazon/nfe/reenvioNfe.ts',
          'lib/amazon/notificacoes/notificacao.ts',
          'lib/amazon/notificacoes/receptor.ts',
          'lib/amazon/pedidos/erros.ts',
          'lib/amazon/pedidos/itensAmazon.ts',
          'lib/amazon/vinculos/vinculoManual.ts',
          'lib/firebase/filaLeitura.ts',
        ]),
      );
      // ★ The link body reads links through the order import's lookup, never through
      // the stock and price flows' per-SKU reader (`violacoesDoAppHosting` refuses it too).
      expect(fecho.arquivos).not.toContain('lib/amazon/listings/resolverVinculo.ts');
      expect(fecho.externos).toEqual(
        expect.arrayContaining(['@/lib/amazon/notificacoes/receptor']),
      );
      // ★ The step-14 task's own modules stay OUT of the bundle: the upload (the
      // MD5 builder, the Delivery helpers' one caller) is the queue's alone.
      for (const proibido of [
        'lib/amazon/nfe/conteudoNfe.ts',
        'lib/amazon/nfe/entregaAmazon.ts',
        'lib/amazon/nfe/processarNfe.ts',
        MOTOR_DE_ESCRITA,
      ]) {
        expect(fecho.arquivos, proibido).not.toContain(proibido);
      }
      // ★ …and no file of it names the SP-API write client (the engine is its only namer).
      expect(fecho.arquivos.filter((a) => nomeiaClienteDeEscrita(lerDoApp(a) ?? ''))).toEqual([]);
      expect(MOTOR_DE_ESCRITA).toBe(CONSTRUTOR_DO_CLIENTE_DE_ESCRITA);
    },
  );

  it('the functions roots DO reach the importer through the seam (the fill is real, anti-vacuity of the guard above)', () => {
    const fecho = fechoDeImportacoes(['functions/src/depsLeitura.ts'], lerDoApp);
    expect(fecho.arquivos).toEqual(
      expect.arrayContaining([SEAM_DO_IMPORTADOR, 'lib/amazon/pedidos/importarPedido.ts']),
    );
    expect(fecho.externos).toContain('@delfrance/core/cep');
    expect(violacoesDoAppHosting(fecho)).not.toEqual([]);
  });

  // (4) The D11 closure of the conta trigger is pinned file by file by the
  // step-20 block below; the seam fill adds no edge to it (that exact list is
  // unchanged), and `PROIBIDOS_NO_GATILHO` already refuses every
  // `notificacoes/` and `pedidos/` module and `functions/src/depsLeitura.ts`.
  // (The NF-e trigger's closure has its own block, step 14 PR 14-c.)
  it('the conta trigger’s closure reaches neither the seam nor the importer nor the ViaCEP module', () => {
    const fecho = fechoDeImportacoes(ENTRADAS_DO_GATILHO, lerDoApp);
    expect(violacoesDoAppHosting(fecho)).toEqual([]);
    expect(fecho.arquivos).toContain('functions/src/onIntegracaoAmazonChanged.ts');
  });
});

describe('the step-20 conta trigger guards (D11 by construction)', () => {
  it('the trigger’s import closure reaches no Amazon client, context, credential, park, valve or env reader — transitively, type edges walked', () => {
    const fecho = fechoDeImportacoes(ENTRADAS_DO_GATILHO, lerDoApp);
    expect(violacoesD11(fecho, lerDoApp, PROIBIDOS_NO_GATILHO)).toEqual([]);
    // EXACT, both lists: anti-vacuity AND a review gate. A new edge out of the
    // trigger, the binding or the logger reds this test until a reviewer reads
    // it — the trigger runs on EVERY conta write of every channel, so an
    // Amazon-capable path there must never arrive unnoticed.
    expect(fecho.arquivos).toEqual([
      'functions/src/lib/admin.ts',
      'functions/src/onIntegracaoAmazonChanged.ts',
      'lib/amazon/core/formatoDaRef.ts',
      'lib/amazon/core/idConta.ts',
      'lib/amazon/core/log.ts',
      'lib/amazon/core/redacao.ts',
      'lib/amazon/frete/intFrete.ts',
    ]);
    // `@delfrance/schemas` and `@delfrance/data` do not depend on the SP-API
    // package (their manifests), so those two package edges are not walked.
    expect(fecho.externos).toEqual(
      [
        'firebase-functions/v2/firestore',
        'firebase-admin/app',
        'firebase-admin/firestore',
        '@delfrance/schemas',
        '@delfrance/data/admin/frete',
        'zod',
        '@delfrance/core/documents',
        '@delfrance/core/wire',
        // TYPE-only, from `core/log.ts` — accepted by the value check above.
        PACOTE_SP_API,
      ].sort(),
    );
    // Anti-vacuity of the type-aware half: the logger really does import the
    // package, and only its types.
    const log = lerDoApp('lib/amazon/core/log.ts') ?? '';
    expect(especificadores(log)).toContain(PACOTE_SP_API);
    expect(importacoesDeValor(log)).not.toContain(PACOTE_SP_API);
    expect(importacoesDeValor(log)).toEqual(
      expect.arrayContaining(['./formatoDaRef', './idConta', './redacao']),
    );
  });

  it('no package edge the walks leave unwalked depends on the SP-API package (all three triggers)', () => {
    // `core` too since step 14 (PR 14-c): the NF-e trigger reaches its region,
    // datetime, wire and documents subpaths. (Step 9b's anchor trigger reaches
    // `@delfrance/data/admin/{produtos,collections}`, covered by `data`.)
    for (const pacote of ['schemas', 'data', 'core']) {
      const manifesto = z
        .object({
          dependencies: z.record(z.string(), z.string()).optional(),
          peerDependencies: z.record(z.string(), z.string()).optional(),
        })
        .parse(
          JSON.parse(readFileSync(join(RAIZ_REPO, 'packages', pacote, 'package.json'), 'utf8')),
        );
      const deps = Object.keys({ ...manifesto.dependencies, ...manifesto.peerDependencies });
      expect(deps.filter(ehDoPacoteSpApi), pacote).toEqual([]);
      // Anti-vacuity: the manifest was read.
      expect(deps.length, pacote).toBeGreaterThan(0);
    }
  });
});

describe('the step-14 write engine guards (14-b)', () => {
  // An app-wide parse: CI headroom, not a budget.
  it(
    `the SP-API write client is named by exactly ONE production file of the WHOLE app (all of lib/, app/, functions/, scripts/, proxy.ts): ${CONSTRUTOR_DO_CLIENTE_DE_ESCRITA}`,
    { timeout: 30_000 },
    () => {
      // Every production file, `lib/firebase/`, `lib/auth/` and the proxy
      // included: the App Hosting bundle holds them, and a write client built
      // there would bypass the valve and the canary.
      const fontes = fontesDeTodoOApp();
      const nomeiam = fontes
        .filter((p) => nomeiaClienteDeEscrita(readFileSync(p, 'utf8')))
        .map(relApp)
        .sort();
      expect(nomeiam).toEqual([CONSTRUTOR_DO_CLIENTE_DE_ESCRITA]);
      // Anti-vacuity: the scan read the App Hosting files outside `lib/amazon`,
      // the functions codebase and the scripts too.
      expect(fontes.map(relApp)).toEqual(
        expect.arrayContaining([
          ...FORA_DE_LIB_AMAZON,
          'functions/src/index.ts',
          'scripts/sanitizar.ts',
        ]),
      );
    },
  );

  it('nfe/ reads no process environment: the environment is the deps’ `ambiente`', () => {
    const nfe = arquivosTs(join(RAIZ_LIB, 'nfe')).filter((p) => !ehTeste(p));
    expect(nfe.map(rel).sort()).toEqual([
      'nfe/agendadorNfe.ts',
      'nfe/avisoNfe.ts',
      'nfe/carimboFreteNfe.ts',
      'nfe/conteudoNfe.ts',
      'nfe/decisaoNfe.ts',
      'nfe/destinoAceite.ts',
      'nfe/entregaAmazon.ts',
      'nfe/gatesPedidoNfe.ts',
      'nfe/gatilhoNfe.ts',
      'nfe/motivosNfe.ts',
      'nfe/pedidoNfe.ts',
      'nfe/processarNfe.ts',
      'nfe/reenvioNfe.ts',
      'nfe/statusNfe.ts',
      'nfe/tarefaNfe.ts',
    ]);
    for (const arquivo of nfe) {
      expect(readFileSync(arquivo, 'utf8'), rel(arquivo)).not.toMatch(/process\s*\.\s*env/);
    }
  });

  it('the write engine imports the write client from the package by VALUE, and nothing under nfe/ does', () => {
    expect(importacoesDeValor(lerDoApp(CONSTRUTOR_DO_CLIENTE_DE_ESCRITA) ?? '')).toContain(
      PACOTE_SP_API,
    );
    for (const arquivo of arquivosTs(join(RAIZ_LIB, 'nfe')).filter((p) => !ehTeste(p))) {
      expect(nomeiaClienteDeEscrita(readFileSync(arquivo, 'utf8')), rel(arquivo)).toBe(false);
    }
  });
});

describe('the step-14 NF-e trigger guards (14-c, D11 by construction)', () => {
  it('★ the NF-e trigger’s import closure reaches no context, conta read, credential, park, valve, env reader, write engine, intake, other root, NF-e task module or pedidos/ module but the digest — transitively, type edges walked', () => {
    const fecho = fechoDeImportacoes(ENTRADAS_DO_GATILHO_NFE, lerDoApp);
    expect(violacoesD11(fecho, lerDoApp, PROIBIDOS_NO_GATILHO_NFE)).toEqual([]);
    // EXACT, both lists: anti-vacuity AND a review gate. The trigger runs on
    // EVERY `nfev4` write of the project, so a new edge out of it — or out of
    // anything it reaches — reds this test until a reviewer reads it.
    expect(fecho.arquivos).toEqual([
      'functions/src/agendadorNfe.ts',
      'functions/src/lib/admin.ts',
      'functions/src/onNfeAprovadaAmazon.ts',
      'lib/amazon/avisos/avisos.ts',
      'lib/amazon/core/filaTarefas.ts',
      'lib/amazon/core/formatoDaRef.ts',
      'lib/amazon/core/idConta.ts',
      'lib/amazon/core/log.ts',
      'lib/amazon/core/redacao.ts',
      // (step 13, PR 13-b) the avisos seam names the listings flows' closed
      // set, a module that imports nothing.
      'lib/amazon/listings/fluxoListing.ts',
      'lib/amazon/nfe/agendadorNfe.ts',
      'lib/amazon/nfe/avisoNfe.ts',
      'lib/amazon/nfe/gatilhoNfe.ts',
      'lib/amazon/nfe/motivosNfe.ts',
      'lib/amazon/nfe/pedidoNfe.ts',
      'lib/amazon/nfe/tarefaNfe.ts',
      ORDER_IDS_DA_NFE,
    ]);
    // `@delfrance/schemas`, `@delfrance/data` and `@delfrance/core` do not depend
    // on the SP-API package (their manifests, pinned below), so those package
    // edges are not walked.
    expect(fecho.externos).toEqual(
      [
        '@delfrance/core/datetime',
        '@delfrance/core/documents',
        '@delfrance/core/region',
        '@delfrance/core/wire',
        '@delfrance/data/admin',
        '@delfrance/data/admin/avisos',
        '@delfrance/data/admin/collections',
        '@delfrance/schemas',
        'firebase-admin/app',
        'firebase-admin/firestore',
        'firebase-admin/functions',
        'firebase-functions/v2/firestore',
        'zod',
        // TYPE-only, from `core/log.ts` — accepted by the value check above.
        PACOTE_SP_API,
      ].sort(),
    );
  });

  it('★ the three LIGHT modules of 14-b sit in that closure — the trigger’s guard is theirs now', () => {
    const fecho = fechoDeImportacoes(ENTRADAS_DO_GATILHO_NFE, lerDoApp);
    expect(fecho.arquivos).toEqual(
      expect.arrayContaining([...MODULOS_LEVES_DA_NFE, ORDER_IDS_DA_NFE]),
    );
    // …and their own closure is a SUBSET of it, so every check the old guard
    // made on them is made here.
    const proprio = fechoDeImportacoes(MODULOS_LEVES_DA_NFE, lerDoApp);
    expect(proprio.arquivos.filter((a) => !fecho.arquivos.includes(a))).toEqual([]);
    expect(proprio.externos.filter((e) => !fecho.externos.includes(e))).toEqual([]);
  });

  it('the list is the NF-e trigger’s OWN: under the conta trigger’s, its closure would fail (it reaches the digest), and the reads root’s closure fails the NF-e list', () => {
    const fechoNfe = fechoDeImportacoes(ENTRADAS_DO_GATILHO_NFE, lerDoApp);
    expect(violacoesD11(fechoNfe, lerDoApp, PROIBIDOS_NO_GATILHO)).toEqual(
      expect.arrayContaining([`reaches ${ORDER_IDS_DA_NFE}`]),
    );
    // Anti-vacuity of the split: the reads-queue root really does reach the
    // context, the conta reads and the SP-API error classes by value.
    const fechoLeitura = fechoDeImportacoes([ARQUIVO_RAIZ_DA_FILA_FUNCOES], lerDoApp);
    const violacoes = violacoesD11(fechoLeitura, lerDoApp, PROIBIDOS_NO_GATILHO_NFE);
    expect(violacoes).toEqual(
      expect.arrayContaining([
        `reaches ${ARQUIVO_RAIZ_DA_FILA_FUNCOES}`,
        'reaches lib/amazon/notificacoes/notificacao.ts',
        'reaches lib/amazon/core/contexto.ts',
      ]),
    );
  });

  it('the NF-e root binds the NF-e queue and nothing of the reads queue’s producer', () => {
    const raiz = lerDoApp(ARQUIVO_RAIZ_DA_FILA_NFE) ?? '';
    expect(chamaGetFunctions(raiz)).toBe(true);
    expect(especificadores(raiz)).not.toContain('../../lib/amazon/notificacoes/agendador');
    expect(especificadores(lerDoApp(ARQUIVO_RAIZ_DA_FILA_FUNCOES) ?? '')).not.toContain(
      '../../lib/amazon/nfe/agendadorNfe',
    );
  });
});

/** The NF-e re-drive route and its body (step 14, PR 14-d), relative to the APP root. */
const ARQUIVOS_DO_REENVIO_NFE = [
  'app/api/marketplace/amazon/enviar-nfe/route.ts',
  'lib/amazon/nfe/reenvioNfe.ts',
] as const;

/**
 * What the re-drive (route and body) may never NAME in code (comments aside):
 * the write valve and its readers (step-14 plan §3 decision 20 — the task is
 * the one source of truth), the transition predicate (a re-drive is for a
 * document ALREADY ready), the trigger's named enqueue, and every way to reach
 * Amazon (the context, the one `getOrder` caller, the Delivery helpers, the
 * engine, a raw fetch).
 */
const PROIBIDOS_NO_REENVIO_NFE =
  /\b(?:lerValvula|decidirAlvo|decidirLote|AMAZON_MODO_NFE|AMAZON_CANARIO_NFE|decideNfeUploadTransition|enfileirarDoGatilho|idDaTarefaDoGatilhoNfeAmazon|loadAmazonContext|lerPedidoAmazon|consultarStatusNotaFiscal|enviarNotaFiscal|executarEscritaAmazon|criarClienteSpApi|criarClienteEscritaSpApi|fetch)\b/g;

/**
 * A Firestore WRITE call — a raw ref's or a shared collection handle's (the
 * body DOES hold two handles, `pedidoCollection` and `nfev4Collection`, whose
 * `set`, `merge`, `mergeIfExists` and `add` all write) — or the aviso seam's
 * writers: the re-drive writes nothing. A bare `.add(` is left out (the body's
 * `Set` of issue paths uses it), so `add` is matched ON the two handles only;
 * the fake db's write log in `reenvioNfe.test.ts` stays the behavioural pin.
 */
const ESCRITA_NO_REENVIO_NFE =
  /\.\s*(?:set|update|create|delete|batch|merge|mergeIfExists)\s*\(|\b(?:pedidoCollection|nfev4Collection)\s*\.\s*add\s*\(|\b(?:escreverAviso|resolverAviso|avisarNfeAmazon|resolverNfeAmazon|carimbarFreteNfeAmazon)\b/g;

describe('the step-9b anchor trigger guards (D11 by construction)', () => {
  // An import walk from two entries, plus every reached file parsed: CI headroom, not a budget.
  it(
    '★ the anchor trigger’s import closure reaches no context, conta read, credential, park, valve, env reader, flow folder, write engine or task-SDK helper — transitively, type edges walked',
    { timeout: 30_000 },
    () => {
      const fecho = fechoDeImportacoes(ENTRADAS_DO_GATILHO_ANCORA, lerDoApp);
      expect(violacoesD11(fecho, lerDoApp, PROIBIDOS_NO_GATILHO_ANCORA)).toEqual([]);
      // EXACT, both lists: anti-vacuity AND a review gate. The trigger runs on EVERY
      // `prodAmazon` write of the project, so a new edge out of it, the binding or the logger
      // reds this test until a reviewer reads it.
      expect(fecho.arquivos).toEqual([
        'functions/src/lib/admin.ts',
        'functions/src/onProdutoAmazonLinkChanged.ts',
        'lib/amazon/ancora/integracoesComProdutoAmazon.ts',
        'lib/amazon/core/formatoDaRef.ts',
        'lib/amazon/core/idConta.ts',
        'lib/amazon/core/log.ts',
        'lib/amazon/core/redacao.ts',
        'lib/amazon/problemas/encerrarProblema.ts',
      ]);
      // `@delfrance/schemas`, `@delfrance/data` and `@delfrance/core` do not depend on the SP-API
      // package (their manifests, pinned above), so those package edges are not walked.
      expect(fecho.externos).toEqual(
        [
          'firebase-functions/v2/firestore',
          'firebase-admin/app',
          'firebase-admin/firestore',
          '@delfrance/schemas',
          '@delfrance/data/admin/collections',
          '@delfrance/data/admin/problemas-anuncio',
          '@delfrance/data/admin/produtos',
          'zod',
          '@delfrance/core/documents',
          '@delfrance/core/wire',
          // TYPE-only, from `core/log.ts` — accepted by the value check above.
          PACOTE_SP_API,
        ].sort(),
      );
      // Anti-vacuity of the type-aware half: the logger really does import the package, and
      // only its types.
      const log = lerDoApp('lib/amazon/core/log.ts') ?? '';
      expect(especificadores(log)).toContain(PACOTE_SP_API);
      expect(importacoesDeValor(log)).not.toContain(PACOTE_SP_API);
    },
  );

  it(
    '★ the list is the anchor trigger’s OWN: the real closure passes it, and the binding’s suite — which imports listings/ — fails it while passing the conta trigger’s',
    { timeout: 30_000 },
    () => {
      const fecho = fechoDeImportacoes(ENTRADAS_DO_GATILHO_ANCORA, lerDoApp);
      expect(violacoesD11(fecho, lerDoApp, PROIBIDOS_NO_GATILHO_ANCORA)).toEqual([]);
      // Anti-vacuity of the flow-folder clause: the binding's SUITE really reaches `listings/`
      // (the parity pins), which the conta trigger's list accepts and this one refuses.
      const suite = fechoDeImportacoes(
        ['lib/amazon/ancora/integracoesComProdutoAmazon.test.ts'],
        lerDoApp,
      );
      expect(suite.arquivos).toEqual(
        expect.arrayContaining(['lib/amazon/listings/sondasVinculos.ts']),
      );
      const alcanca = (proibidos: readonly RegExp[]) =>
        violacoesD11(suite, lerDoApp, proibidos).filter((v) => v.startsWith('reaches '));
      expect(alcanca(PROIBIDOS_NO_GATILHO_ANCORA)).toEqual(
        expect.arrayContaining(['reaches lib/amazon/listings/sondasVinculos.ts']),
      );
      expect(alcanca(PROIBIDOS_NO_GATILHO).filter((v) => v.includes('/listings/'))).toEqual([]);
    },
  );

  it('the trigger and the binding name no batch, no other logger and no console', () => {
    for (const arquivo of ENTRADAS_DO_GATILHO_ANCORA) {
      const codigo = semComentarios(lerDoApp(arquivo) ?? '');
      expect(codigo, arquivo).not.toMatch(/\.batch\s*\(/);
      expect(codigo, arquivo).not.toMatch(/from\s+["']firebase-functions\/v2["']/);
      expect(codigo, arquivo).not.toMatch(/\bconsole\s*\./);
    }
    // Anti-vacuity: both files were read.
    expect(semComentarios(lerDoApp(ENTRADAS_DO_GATILHO_ANCORA[0] ?? '') ?? '')).toMatch(
      /\bonDocumentWritten\s*\(/,
    );
    expect(semComentarios(lerDoApp(BINDING_DA_ANCORA) ?? '')).toMatch(/\bremoverContaSeOrfa\s*\(/);
  });

  it('the binding is on the App Hosting forbidden list: no route may become a second anchor writer', () => {
    expect(PROIBIDOS_NO_APP_HOSTING).toContain(BINDING_DA_ANCORA);
    // …and the union walk's own check refuses it, ONE hop past an entry.
    const fecho = { arquivos: ['app/x/route.ts', BINDING_DA_ANCORA], externos: [] };
    expect(violacoesDoAppHosting(fecho)).toEqual([`reaches ${BINDING_DA_ANCORA}`]);
    // Anti-vacuity: the binding exists where the list names it.
    expect(lerDoApp(BINDING_DA_ANCORA)).not.toBeNull();
  });
});

/* --------------------- step 9 (PR 9-a): the link routes --------------------- */

/** The two link routes (step 9, PR 9-a) and their ONE body, relative to the APP root. */
const ROTAS_DE_VINCULO = [
  'app/api/marketplace/amazon/vincular/route.ts',
  'app/api/marketplace/amazon/vincular-pedido/route.ts',
] as const;
const CORPO_DOS_VINCULOS = 'lib/amazon/vinculos/vinculoManual.ts';

/**
 * The listings helpers that WRITE (`listings/listingsAmazon.ts`'s patches). The link routes
 * read Amazon's live listing and never send one, so neither they nor anything under
 * `vinculos/` names one, comments included: the first App Hosting module to reach the
 * listings caller stays a reader.
 */
const PATCHES_DOS_LISTINGS =
  /\b(?:enviarDisponibilidadeNaAmazon|enviarOfertaNaAmazon|enviarOfertaComTaxaNaAmazon)\b/g;

describe('the step-9 link routes guards (9-a)', () => {
  const vinculos = arquivosTs(join(RAIZ_LIB, 'vinculos')).filter((p) => !ehTeste(p));
  const contagem = (re: RegExp) =>
    Object.fromEntries(
      vinculos
        .map(
          (p) =>
            [rel(p), (semComentarios(readFileSync(p, 'utf8')).match(re) ?? []).length] as const,
        )
        .filter(([, n]) => n !== 0),
    );

  it(
    '★ under vinculos/, the comment-free code makes exactly ONE `.create(` and no other Firestore write call: the body’s link doc',
    { timeout: 30_000 },
    () => {
      expect(contagem(/\.\s*create\s*\(/g)).toEqual({ 'vinculos/vinculoManual.ts': 1 });
      expect(contagem(ESCRITA_FIRESTORE_EM_FEEDS)).toEqual({ 'vinculos/vinculoManual.ts': 1 });
      // Anti-vacuity: the folder holds exactly its two pure modules and the body.
      expect(vinculos.map(rel).sort()).toEqual([
        'vinculos/decisaoVinculoAmazon.ts',
        'vinculos/idVinculoAmazon.ts',
        'vinculos/vinculoManual.ts',
      ]);
      // NEAR-MISS: the id module names the create in its header only, so the count
      // is of comment-free code.
      const id = readFileSync(join(RAIZ_LIB, 'vinculos', 'idVinculoAmazon.ts'), 'utf8');
      expect(id).toMatch(/\.create\s*\(/);
      expect(semComentarios(id)).not.toMatch(/\.create\s*\(/);
    },
  );

  it(
    '★ neither the two routes nor anything under vinculos/ names a listings patch helper, comments included; the body calls the two reads',
    { timeout: 30_000 },
    () => {
      for (const arquivo of [...ROTAS_DE_VINCULO, ...vinculos.map(relApp)]) {
        const texto = lerDoApp(arquivo) ?? '';
        expect(texto, arquivo).not.toBe('');
        expect(texto.match(PATCHES_DOS_LISTINGS) ?? [], arquivo).toEqual([]);
      }
      const corpo = semComentarios(lerDoApp(CORPO_DOS_VINCULOS) ?? '');
      for (const leitura of ['buscarListingsNaAmazon', 'lerListingNaAmazon']) {
        expect(corpo, leitura).toMatch(new RegExp(`\\b${leitura}\\s*\\(`));
      }
      // The scan flags each patch, and NEAR-MISS: neither read, nor the rate-carrying read.
      for (const [fonte, achado] of [
        ['await enviarDisponibilidadeNaAmazon(c, s)', 'enviarDisponibilidadeNaAmazon'],
        ['await enviarOfertaNaAmazon(c, s)', 'enviarOfertaNaAmazon'],
        ['await enviarOfertaComTaxaNaAmazon(c, s)', 'enviarOfertaComTaxaNaAmazon'],
      ] as const) {
        expect(fonte.match(PATCHES_DOS_LISTINGS), fonte).toEqual([achado]);
      }
      expect(
        'await lerListingNaAmazon(c, s); await buscarListingsNaAmazon(c, b); await lerListingComTaxaNaAmazon(c, s);'.match(
          PATCHES_DOS_LISTINGS,
        ),
      ).toBeNull();
    },
  );

  it('the routes verify BOTH bits — produto + integracao, produto + pedido — and are thin, each binding its entry of the ONE body', () => {
    const [sku, pedido] = ROTAS_DE_VINCULO.map((r) => semComentarios(lerDoApp(r) ?? ''));
    expect(sku).toContain('verifyCaller(req, PERM.produto.write | PERM.integracao.write)');
    expect(sku).toContain('vincularSkuAmazon(');
    expect(sku).not.toMatch(/PERM\.pedido|vincularItemPedidoAmazon/);
    expect(pedido).toContain('verifyCaller(req, PERM.produto.write | PERM.pedido.write)');
    expect(pedido).toContain('vincularItemPedidoAmazon(');
    expect(pedido).not.toMatch(/PERM\.integracao|vincularSkuAmazon/);
    for (const rota of [sku ?? '', pedido ?? '']) {
      expect(rota).toMatch(/export async function POST\(/);
      expect(rota).toMatch(/from\s+["']@\/lib\/amazon\/vinculos\/vinculoManual["']/);
    }
  });

  // An app-wide scan: CI headroom, not a budget.
  it(
    'the body is imported by exactly the two routes, across lib, app, functions and scripts',
    { timeout: 30_000 },
    () => {
      const alvo = CORPO_DOS_VINCULOS.replace(/\.ts$/, '');
      const fontes = fontesDeTodoOApp();
      const importadores = fontes
        .map((p) => [relApp(p), readFileSync(p, 'utf8')] as const)
        .filter(([arquivo, texto]) => importaModulo(arquivo, texto, alvo))
        .map(([arquivo]) => arquivo)
        .sort();
      expect(importadores).toEqual([...ROTAS_DE_VINCULO].sort());
      // Anti-vacuity: the scan read the functions codebase and the scripts.
      expect(fontes.map(relApp)).toEqual(
        expect.arrayContaining([
          'functions/src/index.ts',
          'scripts/sanitizar.ts',
          CORPO_DOS_VINCULOS,
        ]),
      );
    },
  );
});

/* ---------------------- step 11 (PR 11-a): the unit rule ---------------------- */

/**
 * ANY use of one of the three family helpers, `ehFamiliaDeUm`, `unidadeVendavel` or
 * `unidadeVendavelDaRaiz`, by its whole name: a call, an import (aliased too), a value passed on
 * (`.map(ehFamiliaDeUm)`), an optional call. Each needs the name, so a ban on the name leaves no
 * way around it. The Amazon unit rule (a link's holder, the unit a dono stands for, refusal 4)
 * lives in `packages/schemas` (`produto/pureLogic/unidadeVinculoAmazon.ts`), so the web reads the
 * same answers. This app re-exports it and names none of the three itself, so a second copy of the
 * rule cannot grow here.
 */
const NOME_DE_HELPER_DE_FAMILIA = /\b(?:ehFamiliaDeUm|unidadeVendavel|unidadeVendavelDaRaiz)\b/;
const usaHelperDeFamilia = (texto: string) => NOME_DE_HELPER_DE_FAMILIA.test(semComentarios(texto));

describe('the step-11 unit rule guard (11-a)', () => {
  // An app-wide scan: CI headroom, not a budget.
  it(
    '★ no comment-free production file of the app names ehFamiliaDeUm, unidadeVendavel or unidadeVendavelDaRaiz: the unit rule lives in packages/schemas',
    { timeout: 30_000 },
    () => {
      const fontes = fontesDeTodoOApp();
      expect(fontes.filter((p) => usaHelperDeFamilia(readFileSync(p, 'utf8'))).map(relApp)).toEqual(
        [],
      );
      // Anti-vacuity: the scan read the three files that re-export the rule, the functions
      // codebase and the App Hosting files outside `lib/amazon`.
      expect(fontes.map(relApp)).toEqual(
        expect.arrayContaining([
          'lib/amazon/listings/vinculoListing.ts',
          'lib/amazon/pedidos/vinculoProdutoAmazon.ts',
          'lib/amazon/vinculos/decisaoVinculoAmazon.ts',
          'functions/src/index.ts',
          ...FORA_DE_LIB_AMAZON,
        ]),
      );
      // NEAR-MISS: test files do name the helpers, and the scan leaves them out.
      expect(fontes.some(ehTeste)).toBe(false);
      const testes = arquivosTs(RAIZ_APP).filter(ehTeste);
      expect(testes.some((p) => usaHelperDeFamilia(readFileSync(p, 'utf8')))).toBe(true);
    },
  );

  it('the scan catches a call, an import (aliased too), a value passed on, an optional call and an object key; NEAR-MISS: a comment or a longer name passes', () => {
    for (const fonte of [
      'return ehFamiliaDeUm(x);',
      'return ehFamiliaDeUm (x);',
      'return unidadeVendavel(f);',
      'return unidadeVendavelDaRaiz({ ehKit, produtoId, familia });',
      'const u = schemas.unidadeVendavelDaRaiz(r);',
      "import { ehFamiliaDeUm } from '@delfrance/schemas';",
      "import { unidadeVendavelDaRaiz as salto } from '@delfrance/data/admin/produtos';",
      'const unidades = raizes.map(unidadeVendavel);',
      'return ehFamiliaDeUm?.(x);',
      'const campos = { ehFamiliaDeUm: true };',
    ]) {
      expect(usaHelperDeFamilia(fonte), fonte).toBe(true);
    }
    for (const fonte of [
      '// ehFamiliaDeUm(x) was here\nconst a = 1;',
      '/** `unidadeVendavelDaRaiz(r)` is the hop. */\nconst a = 1;',
      'return ehFamiliaDeUmX(x);',
      'return unidadeVendavelDaRaizX(r);',
      'const unidadeVendavelAmazon = 1;',
    ]) {
      expect(usaHelperDeFamilia(fonte), fonte).toBe(false);
    }
  });
});

describe('the step-14 NF-e re-drive route guards (14-d)', () => {
  it('★ neither the route nor its body names the write valve, the transition predicate, the named enqueue or any way to reach Amazon', () => {
    for (const arquivo of ARQUIVOS_DO_REENVIO_NFE) {
      const codigo = semComentarios(lerDoApp(arquivo) ?? '');
      expect(codigo, arquivo).not.toBe('');
      expect(codigo.match(PROIBIDOS_NO_REENVIO_NFE) ?? [], arquivo).toEqual([]);
    }
    // Anti-vacuity: the body DOES read the switch and enqueue, by these names.
    const corpo = semComentarios(lerDoApp(ARQUIVOS_DO_REENVIO_NFE[1]) ?? '');
    expect(corpo).toContain('lerChaveDeChamadasAmazon(');
    expect(corpo).toContain('.enfileirar(');
    expect(corpo).toContain('tarefaInicialNfeAmazon(');
  });

  it('★ neither the route nor its body makes a Firestore write or an aviso write', () => {
    for (const arquivo of ARQUIVOS_DO_REENVIO_NFE) {
      const codigo = semComentarios(lerDoApp(arquivo) ?? '');
      expect(codigo.match(ESCRITA_NO_REENVIO_NFE) ?? [], arquivo).toEqual([]);
    }
  });

  it('the scans flag what they exist for, and nothing alike (near-misses)', () => {
    expect('const v = lerValvula(FLUXO_AMAZON.nfe, a);'.match(PROIBIDOS_NO_REENVIO_NFE)).toEqual([
      'lerValvula',
    ]);
    expect("a['AMAZON_MODO_NFE']".match(PROIBIDOS_NO_REENVIO_NFE)).toEqual(['AMAZON_MODO_NFE']);
    expect('await fetch(url)'.match(PROIBIDOS_NO_REENVIO_NFE)).toEqual(['fetch']);
    expect('await ref.update({ x: 1 })'.match(ESCRITA_NO_REENVIO_NFE)).toHaveLength(1);
    // The shared handles' writes, every one.
    for (const escrita of [
      'await pedidoCollection.merge(db, {}, pedidoId, { x: 1 });',
      'await pedidoCollection.mergeIfExists(db, {}, pedidoId, { x: 1 });',
      'await nfev4Collection.set(db, { pedidoId }, nfeId, {});',
      'await nfev4Collection.add(db, { pedidoId }, {});',
      'await pedidoCollection .add(db, {}, {});',
    ]) {
      expect(escrita.match(ESCRITA_NO_REENVIO_NFE), escrita).toHaveLength(1);
    }
    // NEAR-MISS: a Set's `add`, a handle's ref builders and its reads are no writes.
    expect(
      'const c = new Set<string>(); c.add(x); caminhos.add(chave); pedidoCollection.docRef(db, {}, id); nfev4Collection.ref(db, { pedidoId });'.match(
        ESCRITA_NO_REENVIO_NFE,
      ),
    ).toBeNull();
    // NEAR-MISS: the enqueue, the switch reader and a read are not writes or valves.
    expect(
      'await deps.agendador().enfileirar(t); lerChaveDeChamadasAmazon(a); await ref.get();'.match(
        PROIBIDOS_NO_REENVIO_NFE,
      ),
    ).toBeNull();
    expect(
      'await ref.get(); const lista = await col.get();'.match(ESCRITA_NO_REENVIO_NFE),
    ).toBeNull();
  });

  it('the route verifies PERM.pedido.write — never the integracao bit — and is thin', () => {
    const rota = semComentarios(lerDoApp(ARQUIVOS_DO_REENVIO_NFE[0]) ?? '');
    expect(rota).toContain('verifyCaller(req, PERM.pedido.write)');
    expect(rota).not.toMatch(/PERM\.integracao/);
    expect(rota).toContain('reenviarNfeAmazon(');
    expect(rota).toMatch(/export async function POST\(/);
  });
});

/**
 * The manual stock push route and its body (step 12, PR 12-g), and since step
 * 13 (PR 13-b) the shared selection read its body binds (the produtos, the
 * children seek, the partition listings), relative to the APP root. The body
 * stays at index 1.
 */
const ARQUIVOS_DO_ENVIO_MANUAL_ESTOQUE = [
  ROTA_ENVIO_MANUAL_ESTOQUE,
  `lib/amazon/${ARQUIVO_ENVIO_MANUAL_ESTOQUE}`,
  'lib/amazon/listings/selecaoManual.ts',
] as const;

/**
 * What the manual push (route and body) may never NAME in code (comments
 * aside): the stock write valve, its canary list and every reader of either —
 * the task is the one source of truth for a write —; every way to reach Amazon
 * (the context, a client, the write engine's two entries, the listings
 * helpers, a raw fetch); the quantity (the estoque handle, the family reads,
 * the core's rule, the plan): the task computes it when it runs; and the
 * produto's denormalised anchor list (a SKU is found through the link
 * partition).
 */
const PROIBIDOS_NO_ENVIO_MANUAL_ESTOQUE =
  /\b(?:lerValvula|decidirAlvo|decidirLote|lerModo|lerCanario|VALVULA_ENV_AMAZON|CANARIO_ENV_AMAZON|AMAZON_MODO_ESTOQUE|AMAZON_CANARIO_ESTOQUE|loadAmazonContext|criarClienteSpApi|criarClienteEscritaSpApi|executarEscritaAmazon|executarLoteEscritaAmazon|lerListingAmazon|buscarListingsAmazon|enviarDisponibilidadeAmazon|enviarOfertaAmazon|lerListingNaAmazon|buscarListingsNaAmazon|enviarDisponibilidadeNaAmazon|enviarOfertaNaAmazon|listingsAmazon|estoqueCollection|lerFamiliaEstoqueAmazon|lerFamiliasEstoqueAmazon|lerMembrosEstoqueAmazon|quantidadeEstoqueAmazon|quantidadeDoMembroCore|planejarEstoqueAmazon|processarEstoqueAmazon|integracoesComProduto|fetch)\b/g;

describe('the step-12 manual push route guards (12-g)', () => {
  it('★ neither the route, its body nor its selection read names the stock valve, its canary, any way to reach Amazon, the quantity or the anchor list', () => {
    for (const arquivo of ARQUIVOS_DO_ENVIO_MANUAL_ESTOQUE) {
      const codigo = semComentarios(lerDoApp(arquivo) ?? '');
      expect(codigo, arquivo).not.toBe('');
      expect(codigo.match(PROIBIDOS_NO_ENVIO_MANUAL_ESTOQUE) ?? [], arquivo).toEqual([]);
    }
    // Anti-vacuity: the body DOES read the switch and enqueue, by these names…
    const corpo = semComentarios(lerDoApp(ARQUIVOS_DO_ENVIO_MANUAL_ESTOQUE[1]) ?? '');
    expect(corpo).toContain('lerChaveDeChamadasAmazon(');
    expect(corpo).toContain('.enfileirarLote(');
    expect(corpo).toContain('tarefaEstoqueAmazonSchema.safeParse(');
    // …through the shared selection read, which DOES list the partitions
    // through the link handle (the scan's declared near-miss).
    expect(corpo).toContain('lerSelecaoManualAmazon(');
    const selecao = semComentarios(lerDoApp(ARQUIVOS_DO_ENVIO_MANUAL_ESTOQUE[2]) ?? '');
    expect(selecao).toMatch(/\bprodutoAmazonLinkCollection\s*\.\s*ref\s*\(/);
  });

  // (The transaction call is named by no file of the app at all: the guard above.)
  it('★ neither the route, its body nor its selection read makes a Firestore write or an aviso write', () => {
    for (const arquivo of ARQUIVOS_DO_ENVIO_MANUAL_ESTOQUE) {
      const codigo = semComentarios(lerDoApp(arquivo) ?? '');
      expect(codigo.match(ESCRITA_FIRESTORE_EM_FEEDS) ?? [], arquivo).toEqual([]);
      expect(codigo, arquivo).not.toMatch(
        /\b(?:escreverAviso|resolverAviso|sincronizarAvisoContaEstoqueAmazon)\b|\.\s*set\s*\(\s*(?:ref|doc)/,
      );
    }
    expect(Object.keys(ESCRITORES_EM_ESTOQUE)).not.toContain(ARQUIVO_ENVIO_MANUAL_ESTOQUE);
    expect(Object.keys(ESCRITORES_EM_LISTINGS)).not.toContain(
      ARQUIVOS_DO_ENVIO_MANUAL_ESTOQUE[2].slice('lib/amazon/'.length),
    );
  });

  it('the valve scan flags what it exists for, and nothing alike (near-misses)', () => {
    for (const [fonte, achado] of [
      ['const v = lerValvula(FLUXO_AMAZON.estoque, a);', 'lerValvula'],
      ["a['AMAZON_MODO_ESTOQUE']", 'AMAZON_MODO_ESTOQUE'],
      ['a.AMAZON_CANARIO_ESTOQUE', 'AMAZON_CANARIO_ESTOQUE'],
      ['const n = quantidadeEstoqueAmazon(m);', 'quantidadeEstoqueAmazon'],
      ['estoqueCollection.ref(db, { produtoId })', 'estoqueCollection'],
      ['await fetch(url)', 'fetch'],
      // The app's own listings wrappers and their module, not only the package's helpers.
      ['await lerListingNaAmazon(c, s)', 'lerListingNaAmazon'],
      ['await buscarListingsNaAmazon(c, s)', 'buscarListingsNaAmazon'],
      ['await enviarDisponibilidadeNaAmazon(c, s)', 'enviarDisponibilidadeNaAmazon'],
      ['await enviarOfertaNaAmazon(c, s)', 'enviarOfertaNaAmazon'],
      ['await enviarOfertaAmazon(c, s)', 'enviarOfertaAmazon'],
      ["import { x } from '../listings/listingsAmazon';", 'listingsAmazon'],
    ] as const) {
      expect(fonte.match(PROIBIDOS_NO_ENVIO_MANUAL_ESTOQUE), fonte).toEqual([achado]);
    }
    // NEAR-MISS: the switch reader, the SKU path check, the producer and a
    // link read are none of those.
    expect(
      'lerChaveDeChamadasAmazon(a); skuTemCaminhoAmazon(s); await deps.produtor().enfileirarLote(t); produtoAmazonLinkCollection.ref(db, { produtoId }); const estoqueSku = 1;'.match(
        PROIBIDOS_NO_ENVIO_MANUAL_ESTOQUE,
      ),
    ).toBeNull();
  });

  it('the route verifies PERM.integracao.write — never a pedido bit — and is thin', () => {
    const rota = semComentarios(lerDoApp(ROTA_ENVIO_MANUAL_ESTOQUE) ?? '');
    expect(rota).toContain('verifyCaller(req, PERM.integracao.write)');
    expect(rota).not.toMatch(/PERM\.pedido/);
    expect(rota).toContain('enviarEstoqueManualAmazon(');
    expect(rota).toMatch(/export async function POST\(/);
    // The body is reached through its ONE importer, the route.
    expect(IMPORTADORES_DE_ESTOQUE[ROTA_ENVIO_MANUAL_ESTOQUE]).toEqual([
      'estoque/envioManualEstoque',
    ]);
  });
});

describe('the step-15 Easy Ship scheduling guards (15-b)', () => {
  const agendamento = arquivosTs(join(RAIZ_LIB, 'agendamento')).filter((p) => !ehTeste(p));

  it('★ (1) agendamento/ is Next-free, reads no process environment and never imports the @/ alias', () => {
    expect(agendamento.map(rel).sort()).toEqual([
      'agendamento/agendadorAgendamento.ts',
      'agendamento/decisaoAgendamento.ts',
      'agendamento/easyShipAmazon.ts',
      'agendamento/entradasAgendamento.ts',
      'agendamento/etiquetaAmazon.ts',
      'agendamento/executarAgendamento.ts',
      'agendamento/processarAgendamento.ts',
      'agendamento/tarefaAgendamento.ts',
    ]);
    for (const arquivo of agendamento) {
      const texto = readFileSync(arquivo, 'utf8');
      expect(texto, rel(arquivo)).not.toMatch(/process\s*\.\s*env/);
      expect(/from 'next(\/[^']*)?'/.test(texto), rel(arquivo)).toBe(false);
      expect(
        especificadores(texto).filter((e) => e.startsWith('@/')),
        rel(arquivo),
      ).toEqual([]);
    }
  });

  // An app-wide parse: CI headroom, not a budget.
  it(
    `★ (2) the write engine is CALLED by exactly four production files, one per write flow, and NAMED by no other: ${CHAMADORES_DO_MOTOR_DE_ESCRITA.join(', ')}`,
    { timeout: 30_000 },
    () => {
      const fontes = fontesDoChamadorDeSearchOrders();
      const chamam = fontes
        .filter((p) => chamaOMotorDeEscrita(readFileSync(p, 'utf8')))
        .map(relApp)
        .sort();
      expect(chamam).toEqual(CHAMADORES_DO_MOTOR_DE_ESCRITA);
      // The name scan: no third file reaches the engine under another name.
      const nomeiam = fontes
        .filter((p) => nomeiaOMotorDeEscrita(readFileSync(p, 'utf8')))
        .map(relApp)
        .sort();
      expect(nomeiam).toEqual(NOMEIAM_O_MOTOR_DE_ESCRITA);
      // Anti-vacuity: the engine itself names the function (its declaration) and
      // is not a caller; the scan read the functions codebase and the scripts.
      expect(lerDoApp(CONSTRUTOR_DO_CLIENTE_DE_ESCRITA)).toContain('executarEscritaAmazon');
      expect(fontes.map(relApp)).toEqual(
        expect.arrayContaining(['functions/src/index.ts', 'scripts/sanitizar.ts']),
      );
    },
  );

  // An app-wide parse: CI headroom, not a budget.
  it(
    `★ (3) the token mint and the Easy Ship bulk are named in production code by ONE module: ${CHAMADOR_DO_EASY_SHIP}`,
    { timeout: 30_000 },
    () => {
      const nomeiam = fontesDoChamadorDeSearchOrders()
        .filter((p) => nomeiaOEasyShip(readFileSync(p, 'utf8')))
        .map(relApp)
        .sort();
      expect(nomeiam.filter((p) => !NOMEIAM_O_EASY_SHIP_SEM_CHAMAR.includes(p))).toEqual([
        CHAMADOR_DO_EASY_SHIP,
      ]);
      // Anti-vacuity: the scan sees every exempt mention, by name.
      expect(nomeiam).toEqual(expect.arrayContaining(NOMEIAM_O_EASY_SHIP_SEM_CHAMAR));
      // The caller really calls both helpers.
      const chamador = semComentarios(lerDoApp(CHAMADOR_DO_EASY_SHIP) ?? '');
      expect(chamador).toMatch(/\bcriarTokenRestrito\(/);
      expect(chamador).toMatch(/\bagendarPacotesEasyShip\(/);
    },
  );

  it('★ (4) the engine keeps ONE observer site — and it, with its one write-client constructor call, sits inside its one client builder', () => {
    const motor = lerDoApp(CONSTRUTOR_DO_CLIENTE_DE_ESCRITA) ?? '';
    expect(motor.split(SEAM_OK)).toHaveLength(2);
    const construtor = textoDaFuncao(motor, CONSTRUTOR_LOCAL_DO_MOTOR) ?? '';
    expect(construtor.split(SEAM_OK)).toHaveLength(2);
    const codigo = semComentarios(motor);
    expect(codigo.match(/\bcriarClienteEscritaSpApi\s*\(/g) ?? []).toHaveLength(1);
    expect(semComentarios(construtor)).toMatch(/\bcriarClienteEscritaSpApi\s*\(/);
    // The builder builds BOTH clients: its declaration, the LWA client's call
    // and the restricted factory's call.
    expect(codigo.match(new RegExp(`\\b${CONSTRUTOR_LOCAL_DO_MOTOR}\\(`, 'g')) ?? []).toHaveLength(
      3,
    );
    // The seam pin itself (`the observer seam: … at exactly 5 sites`, above)
    // counts the engine's once.
  });

  it('the scans flag what they exist for, and nothing alike (near-misses)', () => {
    for (const fonte of [
      'const r = await executarEscritaAmazon({ valvula });',
      'executarEscritaAmazon<A, P, R>({ valvula });',
      'return executarEscritaAmazon ({ valvula });',
    ]) {
      expect(chamaOMotorDeEscrita(fonte), fonte).toBe(true);
    }
    for (const fonte of [
      'export async function executarEscritaAmazon<A, P extends X, R>(e: E) {}',
      'function executarEscritaAmazon(e: E) {}',
      '// executarEscritaAmazon(e)',
      "import { executarEscritaAmazon } from '../core/escrita';",
      'const x = executarEscritaAmazonDepois(e);',
    ]) {
      expect(chamaOMotorDeEscrita(fonte), fonte).toBe(false);
    }
    // What the call scan cannot see, the NAME scan flags: an alias, a bound
    // reference, a member call, a re-export.
    for (const fonte of [
      "import { executarEscritaAmazon as motor } from '../core/escrita';",
      'const m = executarEscritaAmazon;',
      'escrita.executarEscritaAmazon.call(null, e);',
      "export { executarEscritaAmazon as rodar } from '../core/escrita';",
    ]) {
      expect(chamaOMotorDeEscrita(fonte), fonte).toBe(false);
      expect(nomeiaOMotorDeEscrita(fonte), fonte).toBe(true);
    }
    for (const fonte of [
      '// executarEscritaAmazon(e)',
      '/** see `executarEscritaAmazon` */ const y = 1;',
      'const x = executarEscritaAmazonDepois(e);',
    ]) {
      expect(nomeiaOMotorDeEscrita(fonte), fonte).toBe(false);
    }
    for (const fonte of [
      'await criarTokenRestrito(cliente, RECURSO_RESTRITO_AGENDAMENTO);',
      'await agendarPacotesEasyShip(escritor, { orderId });',
      "escritor.post({ operacao: 'createScheduledPackageBulk', caminho: c, corpo, schema });",
      "escritor.post({ operacao: op, caminho: '/easyShip/2022-03-23/packages/bulk', corpo, schema });",
      'escritor.post({ operacao: OPERACAO_TOKEN_RESTRITO, caminho: CAMINHO_TOKEN_RESTRITO, corpo, schema });',
      'escritor.post({ operacao: `createRestrictedDataToken`, caminho: c, corpo, schema });',
      "const motivo = 'a capture (POST /easyShip/2022-03-23/packages/bulk) only';",
    ]) {
      expect(nomeiaOEasyShip(fonte), fonte).toBe(true);
    }
    for (const fonte of [
      '// criarTokenRestrito(cliente, r)',
      '/* agendarPacotesEasyShip(escritor, e) */',
      '/** the `createScheduledPackageBulk` bulk */ const y = 1;',
      'const x = agendarNaAmazon(cliente, restrito, orderId);',
      "const nome = 'createScheduledPackageBulks';",
      "const caminho = '/easyShip/2022-03-23/timeSlot';",
    ]) {
      expect(nomeiaOEasyShip(fonte), fonte).toBe(false);
    }
  });
});

/**
 * A Firestore WRITE call (step 15, PR 15-c): a raw ref's or a shared collection
 * handle's — `set`, `update`, `create`, `delete`, `batch`, `merge`,
 * `mergeIfExists`, and `add` ON the two handles the task holds (a bare `.add(`
 * is a `Set`'s). The re-drive route's shape ({@link ESCRITA_NO_REENVIO_NFE})
 * minus the aviso writers by name: the scheduling task DOES write avisos, and
 * only through `avisos/avisos.ts`'s seam, outside the folder. A pedido write
 * under `agendamento/` is what this refuses (step-15 plan §3 decision 6); the
 * fake db's write log in `processarAgendamento.test.ts` stays the behavioural pin.
 * The label route's files add the aviso writers by name ({@link ESCRITOR_DE_AVISO}).
 */
const ESCRITA_FIRESTORE_NO_AGENDAMENTO =
  /\.\s*(?:set|update|create|delete|batch|merge|mergeIfExists)\s*\(|\b(?:pedidoCollection|nfev4Collection)\s*\.\s*add\s*\(/g;

/**
 * The aviso writers the scheduling task raises and resolves through, by name. The
 * label route answers its refusals and writes no aviso (step-15 plan §3 decision
 * 14), so its files name none of them.
 */
const ESCRITOR_DE_AVISO = /\b(?:sincronizarAvisosDoPedidoAmazon|escreverAviso|resolverAviso)\b/g;

/** The aviso module, as an app-relative module path ({@link importaModulo}). */
const MODULO_DE_AVISOS = 'lib/amazon/avisos/avisos';

/** A call that enqueues a task, under any of the producers' method names. */
const ENFILEIRA_TAREFA = /\benfileirar\w*\s*\(/g;

/** The ONE production file that may name the two document helpers (step-15 plan §2, PR 15-d). */
const CHAMADOR_DOS_DOCUMENTOS = 'lib/amazon/agendamento/etiquetaAmazon.ts';

/**
 * The package's two document helpers, by name, in RAW text: the guard reads
 * comments too. A second reader of the pre-signed link would be a path to a
 * buyer's label that no valve, canary or live decision sits in front of.
 */
const NOME_DOS_DOCUMENTOS = /\b(?:baixarDocumentosEasyShip|extrairEtiquetaZplEasyShip)\b/;

/**
 * Of `fontes` (app-relative paths with their raw text), the PRODUCTION files that
 * name a document helper. A test and a walked package's file are exempt: they
 * drive the helpers with a recording `fetch` and call nothing real.
 */
function nomeiamOsDocumentos(fontes: readonly (readonly [string, string])[]): string[] {
  return fontes
    .filter(([caminho]) => !ehTeste(caminho) && !ehDePacote(caminho))
    .filter(([, texto]) => NOME_DOS_DOCUMENTOS.test(texto))
    .map(([caminho]) => caminho)
    .sort();
}

describe('the step-15 Easy Ship scheduling wiring guards (15-c)', () => {
  const agendamento = arquivosTs(join(RAIZ_LIB, 'agendamento')).filter((p) => !ehTeste(p));

  it('★ (mutation 6) no production file under agendamento/ makes a Firestore WRITE call — its reads stay allowed, its avisos go through avisos.ts', () => {
    expect(agendamento.length).toBeGreaterThanOrEqual(7);
    for (const arquivo of agendamento) {
      const codigo = semComentarios(readFileSync(arquivo, 'utf8'));
      expect(codigo.match(ESCRITA_FIRESTORE_NO_AGENDAMENTO) ?? [], rel(arquivo)).toEqual([]);
    }
    // Anti-vacuity: the task DOES read the pedido and its NF-e documents, and
    // DOES write avisos — through the seam, by these names.
    const tarefa = semComentarios(lerDoApp('lib/amazon/agendamento/processarAgendamento.ts') ?? '');
    expect(tarefa).toMatch(/\bpedidoCollection\.docRef\(/);
    expect(tarefa).toMatch(/\bnfev4Collection\.ref\(/);
    expect(tarefa).toContain('sincronizarAvisosDoPedidoAmazon(');
  });

  it('the write scan flags what it exists for, and nothing alike (near-misses)', () => {
    for (const escrita of [
      'await ref.update({ x: 1 });',
      'await pedidoCollection.add(db, {}, {});',
      'await pedidoCollection.merge(db, {}, pedidoId, { x: 1 });',
      'await nfev4Collection .set(db, { pedidoId }, nfeId, {});',
      'const lote = db.batch();',
    ]) {
      expect(escrita.match(ESCRITA_FIRESTORE_NO_AGENDAMENTO), escrita).toHaveLength(1);
    }
    // NEAR-MISS: the two reads, a Set's add, and the aviso seam's call are no writes here.
    for (const leitura of [
      'await pedidoCollection.docRef(db, {}, pedidoId).get();',
      'await nfev4Collection.ref(db, { pedidoId }).get();',
      'const c = new Set<string>(); c.add(x);',
      'await sincronizarAvisosDoPedidoAmazon(db, deps, e);',
    ]) {
      expect(leitura.match(ESCRITA_FIRESTORE_NO_AGENDAMENTO), leitura).toBeNull();
    }
  });

  it('★ (mutation 13) the NF-e trigger’s D11 closure reaches NO agendamento/ module and not the scheduling root — that closure is unchanged', () => {
    const fecho = fechoDeImportacoes(ENTRADAS_DO_GATILHO_NFE, lerDoApp);
    expect(fecho.arquivos.filter((a) => a.startsWith('lib/amazon/agendamento/'))).toEqual([]);
    expect(fecho.arquivos).not.toContain(ARQUIVO_RAIZ_DA_FILA_AGENDAMENTO);
    // Anti-vacuity: the scheduling root DOES reach the producer, so a root that
    // imported it would bring it into the NF-e trigger's closure.
    const raiz = fechoDeImportacoes([ARQUIVO_RAIZ_DA_FILA_AGENDAMENTO], lerDoApp);
    expect(raiz.arquivos).toEqual(
      expect.arrayContaining([
        ARQUIVO_RAIZ_DA_FILA_AGENDAMENTO,
        'lib/amazon/agendamento/agendadorAgendamento.ts',
      ]),
    );
    // …and the NF-e root names nothing of the scheduling producer, by any path.
    expect(
      especificadores(lerDoApp(ARQUIVO_RAIZ_DA_FILA_NFE) ?? '').filter((e) =>
        /agendamento|agendadorAgendamento/.test(e),
      ),
    ).toEqual([]);
  });

  it(
    '★ (mutation 25) the App Hosting union walk (every entry but the label route) reaches NO agendamento/ module and not the scheduling root — type edges walked',
    { timeout: 30_000 },
    () => {
      const fecho = fechoDeImportacoes(
        entradasDaUniaoDoAppHosting(),
        lerDoApp,
        resolverAliasDoApp(lerDoApp),
      );
      expect(fecho.arquivos.filter((a) => a.startsWith('lib/amazon/agendamento/'))).toEqual([]);
      expect(fecho.arquivos).not.toContain(ARQUIVO_RAIZ_DA_FILA_AGENDAMENTO);
      // Anti-vacuity: the walk DOES reach the module that declares the order
      // import's deps (its local structural port of the producer) and the NF-e
      // producer the re-drive route enqueues through.
      expect(fecho.arquivos).toEqual(
        expect.arrayContaining([
          'lib/amazon/notificacoes/notificacao.ts',
          'lib/amazon/nfe/agendadorNfe.ts',
        ]),
      );
    },
  );

  it('the scheduling root binds the scheduling queue only, and is read by the NF-e queue, the read deps and the scheduling queue — never by the NF-e trigger’s root', () => {
    const raiz = lerDoApp(ARQUIVO_RAIZ_DA_FILA_AGENDAMENTO) ?? '';
    expect(chamaGetFunctions(raiz)).toBe(true);
    expect(filasDaRaiz(raiz)).toEqual(['caminhoDaFilaAgendamentoAmazon']);
    const importadores = fontesDasFuncoes()
      .map((p) => [relApp(p), readFileSync(p, 'utf8')] as const)
      .filter(([, texto]) => especificadores(texto).includes('./agendadorAgendamento'))
      .map(([arquivo]) => arquivo)
      .sort();
    expect(importadores).toEqual([
      'functions/src/depsLeitura.ts',
      'functions/src/filaAgendamento.ts',
      'functions/src/filaNfe.ts',
    ]);
  });
});

describe('the step-15 label route guards (15-d)', () => {
  const fechoDaRota = () =>
    fechoDeImportacoes([ARQUIVO_ROTA_ETIQUETA], lerDoApp, resolverAliasDoApp(lerDoApp));

  it('the union walk takes out the label route and no other entry', () => {
    const todas = entradasDoAppHosting();
    const uniao = entradasDaUniaoDoAppHosting();
    expect(lerDoApp(ARQUIVO_ROTA_ETIQUETA)).not.toBeNull();
    expect(todas.filter((e) => !uniao.includes(e))).toEqual([ARQUIVO_ROTA_ETIQUETA]);
    // Near-miss: the sibling route that must stay under the union's list.
    expect(uniao).toContain('app/api/marketplace/amazon/enviar-nfe/route.ts');
  });

  // The walks read, and the scans parse, every file they reach: CI headroom, not a budget.
  it(
    '★ the route’s own walk reaches the write engine and nothing on its forbidden list — type edges and the @/ alias walked',
    { timeout: 30_000 },
    () => {
      const fecho = fechoDaRota();
      expect(violacoesDoAppHosting(fecho, PROIBIDOS_NA_ROTA_ETIQUETA)).toEqual([]);
      // Anti-vacuity: the walk entered the body, the run, the one Easy Ship module,
      // the decisions and the engine.
      expect(fecho.arquivos).toEqual(
        expect.arrayContaining([
          ARQUIVO_ROTA_ETIQUETA,
          MOTOR_DE_ESCRITA,
          'lib/amazon/agendamento/decisaoAgendamento.ts',
          'lib/amazon/agendamento/easyShipAmazon.ts',
          'lib/amazon/agendamento/etiquetaAmazon.ts',
          'lib/amazon/agendamento/executarAgendamento.ts',
        ]),
      );
      // The exception is exactly the engine: of the union's list, the route reaches
      // nothing else.
      expect(violacoesDoAppHosting(fecho)).toEqual([`reaches ${MOTOR_DE_ESCRITA}`]);
    },
  );

  it(
    '★ on the route’s walk, the files naming the SP-API write client are exactly the engine; on the union walk, no file does',
    { timeout: 30_000 },
    () => {
      const fecho = fechoDaRota();
      expect(fecho.arquivos.filter((a) => nomeiaClienteDeEscrita(lerDoApp(a) ?? ''))).toEqual([
        MOTOR_DE_ESCRITA,
      ]);
      const uniao = fechoDeImportacoes(
        entradasDaUniaoDoAppHosting(),
        lerDoApp,
        resolverAliasDoApp(lerDoApp),
      );
      expect(uniao.arquivos.filter((a) => nomeiaClienteDeEscrita(lerDoApp(a) ?? ''))).toEqual([]);
    },
  );

  it(
    '★ on the union walk, the context is called only by the intake pipeline, the link routes’ body, the definitions service and the live read’s body, and the scheduling run by no file',
    { timeout: 30_000 },
    () => {
      const uniao = fechoDeImportacoes(
        entradasDaUniaoDoAppHosting(),
        lerDoApp,
        resolverAliasDoApp(lerDoApp),
      );
      const chamam = (nome: string) =>
        uniao.arquivos.filter((a) =>
          new RegExp(`\\b${nome}\\s*\\(`).test(semComentarios(lerDoApp(a) ?? '')),
        );
      // `core/contexto.ts` is the declaration. The pipeline sits on this walk for its
      // error classes and its failure persist; `receptor.test.ts` is what pins the
      // receiver's happy path to no db handle and no Firestore operation. The link
      // routes' body (step 9, PR 9-a) reads the conta's live listing, through two
      // reads and never a write client (the walk's write-client scan above). The
      // definitions service (step 10, PR 10-c2: on the walk through the editor's two read
      // routes and their body, which names no context itself) reads a product type's
      // definition or searches the types, reads only as well. So does the live read's body
      // (step 11, PR 11-e2).
      expect(chamam('loadAmazonContext')).toEqual([
        CORPO_AO_VIVO,
        'lib/amazon/core/contexto.ts',
        'lib/amazon/definicoes/obterDefinicao.ts',
        'lib/amazon/notificacoes/notificacao.ts',
        'lib/amazon/vinculos/vinculoManual.ts',
      ]);
      expect(chamam('executarAgendamentoAmazon')).toEqual([]);
      // Anti-vacuity: the label route's body holds both calls.
      const corpo = semComentarios(lerDoApp(CHAMADOR_DOS_DOCUMENTOS) ?? '');
      expect(corpo).toMatch(/\bloadAmazonContext\s*\(/);
      expect(corpo).toMatch(/\bexecutarAgendamentoAmazon\s*\(/);
    },
  );

  it(
    '★ (2) the route file and every agendamento/ file on its walk make no Firestore write, name no aviso writer, import no aviso module and enqueue nothing; the task’s file keeps the last three',
    { timeout: 30_000 },
    () => {
      const fecho = fechoDaRota();
      const proprios = fecho.arquivos.filter(
        (a) => a === ARQUIVO_ROTA_ETIQUETA || a.startsWith('lib/amazon/agendamento/'),
      );
      // Anti-vacuity: the two files the route owns, and the run it reuses.
      expect(proprios).toEqual(
        expect.arrayContaining([
          ARQUIVO_ROTA_ETIQUETA,
          CHAMADOR_DOS_DOCUMENTOS,
          'lib/amazon/agendamento/executarAgendamento.ts',
        ]),
      );
      for (const arquivo of proprios) {
        const texto = lerDoApp(arquivo) ?? '';
        const codigo = semComentarios(texto);
        expect(codigo, arquivo).not.toBe('');
        expect(codigo.match(ESCRITA_FIRESTORE_NO_AGENDAMENTO) ?? [], arquivo).toEqual([]);
        expect(codigo.match(ESCRITOR_DE_AVISO) ?? [], arquivo).toEqual([]);
        expect(codigo.match(ENFILEIRA_TAREFA) ?? [], arquivo).toEqual([]);
        expect(importaModulo(arquivo, texto, MODULO_DE_AVISOS), arquivo).toBe(false);
      }
      // Anti-vacuity: the scheduling task's file trips all three of the scans it keeps.
      const arquivoDaTarefa = 'lib/amazon/agendamento/processarAgendamento.ts';
      const tarefa = lerDoApp(arquivoDaTarefa) ?? '';
      expect(semComentarios(tarefa).match(ESCRITOR_DE_AVISO)).toContain(
        'sincronizarAvisosDoPedidoAmazon',
      );
      expect(semComentarios(tarefa).match(ENFILEIRA_TAREFA)).not.toBeNull();
      expect(importaModulo(arquivoDaTarefa, tarefa, MODULO_DE_AVISOS)).toBe(true);
    },
  );

  it('the aviso and enqueue scans flag what they exist for, and nothing alike (near-misses)', () => {
    for (const [fonte, nome] of [
      ['await sincronizarAvisosDoPedidoAmazon(db, deps, e);', 'sincronizarAvisosDoPedidoAmazon'],
      ['await escreverAviso(db, deps, a);', 'escreverAviso'],
      ['const r = resolverAviso;', 'resolverAviso'],
    ] as const) {
      expect(fonte.match(ESCRITOR_DE_AVISO), fonte).toEqual([nome]);
    }
    for (const fonte of [
      'await resolverAvisosAntigos(db);',
      'const escreverAvisoDepois = 1;',
      'const motivo = MOTIVO_AVISO_AMAZON.x;',
    ]) {
      expect(fonte.match(ESCRITOR_DE_AVISO), fonte).toBeNull();
    }
    for (const [fonte, chamada] of [
      ['await deps.agendador().enfileirar(t);', 'enfileirar('],
      ['await produtor.enfileirarEntrada(t, o);', 'enfileirarEntrada('],
    ] as const) {
      expect(fonte.match(ENFILEIRA_TAREFA), fonte).toEqual([chamada]);
    }
    for (const fonte of [
      'const enfileirada = 1;',
      "const r = 'enfileirar';",
      'jaEnfileirada(x);',
    ]) {
      expect(fonte.match(ENFILEIRA_TAREFA), fonte).toBeNull();
    }
    const arquivo = 'lib/amazon/agendamento/etiquetaAmazon.ts';
    for (const espec of ['../avisos/avisos', '@/lib/amazon/avisos/avisos']) {
      expect(
        importaModulo(arquivo, `import type { X } from '${espec}';`, MODULO_DE_AVISOS),
        espec,
      ).toBe(true);
    }
    // NEAR-MISS: another module of that folder, and a same-named one elsewhere.
    for (const espec of ['../avisos/outro', '../core/avisos']) {
      expect(importaModulo(arquivo, `import { x } from '${espec}';`, MODULO_DE_AVISOS), espec).toBe(
        false,
      );
    }
  });

  it(
    `★ (3) the two document helpers are named by ONE production file of the whole app, comments included: ${CHAMADOR_DOS_DOCUMENTOS}`,
    { timeout: 30_000 },
    () => {
      const fontes = fontesDeTodoOApp().map((p) => [relApp(p), readFileSync(p, 'utf8')] as const);
      expect(nomeiamOsDocumentos(fontes)).toEqual([CHAMADOR_DOS_DOCUMENTOS]);
      // Anti-vacuity: the scan read the App Hosting files outside `lib/amazon`,
      // the functions codebase and the scripts; and the caller calls both helpers.
      expect(fontes.map(([caminho]) => caminho)).toEqual(
        expect.arrayContaining([
          ...FORA_DE_LIB_AMAZON,
          'functions/src/index.ts',
          'scripts/sanitizar.ts',
        ]),
      );
      const chamador = semComentarios(lerDoApp(CHAMADOR_DOS_DOCUMENTOS) ?? '');
      expect(chamador).toMatch(/\bbaixarDocumentosEasyShip\(/);
      expect(chamador).toMatch(/\bextrairEtiquetaZplEasyShip\(/);
    },
  );

  it('the document scan flags a call, an import and a comment anywhere in production code, and nothing alike (near-misses)', () => {
    const fora = 'lib/amazon/core/outro.ts';
    for (const texto of [
      'await baixarDocumentosEasyShip(url, { fetch });',
      'extrairEtiquetaZplEasyShip(bytes);',
      "import { baixarDocumentosEasyShip as baixar } from '@delfrance/integrations-amazon-sp-api';",
      '// see extrairEtiquetaZplEasyShip(bytes)',
    ]) {
      expect(nomeiamOsDocumentos([[fora, texto]]), texto).toEqual([fora]);
    }
    // NEAR-MISS: a test and a package's own file are exempt, whatever they name.
    for (const caminho of [
      'lib/amazon/core/outro.test.ts',
      '../../packages/integrations/amazon-sp-api/src/documentosEasyShip.ts',
      '../../packages/integrations/amazon-sp-api/test/documentosEasyShip.ts',
    ]) {
      expect(
        nomeiamOsDocumentos([[caminho, 'baixarDocumentosEasyShip(url, o);']]),
        caminho,
      ).toEqual([]);
    }
    // NEAR-MISS: the error class and a longer or shorter name are no mention.
    for (const texto of [
      'if (err instanceof AmazonDocumentoEasyShipError) throw err;',
      'baixarDocumentosEasyShipDepois(url);',
      'extrairEtiquetaZpl(bytes);',
    ]) {
      expect(nomeiamOsDocumentos([[fora, texto]]), texto).toEqual([]);
    }
  });
});

describe('the step-12a feed core guards (12-b, 12-c)', () => {
  const feeds = arquivosTs(join(RAIZ_LIB, 'feeds')).filter((p) => !ehTeste(p));

  it('★ (1) feeds/ is Next-free, reads no process environment and never imports the @/ alias', () => {
    expect(feeds.map(rel).sort()).toEqual([
      'feeds/agendadorLotes.ts',
      'feeds/destinosLote.ts',
      'feeds/enviarFeed.ts',
      'feeds/escadaFeed.ts',
      'feeds/feedsAmazon.ts',
      'feeds/incertoFeed.ts',
      'feeds/processarLote.ts',
      'feeds/provedorLote.ts',
      'feeds/recuperarFeed.ts',
      'feeds/registroFeed.ts',
      'feeds/relatorioFeed.ts',
      'feeds/resultadoFeed.ts',
      'feeds/tarefaLote.ts',
      'feeds/vezFeed.ts',
      'feeds/vezFeedFirestore.ts',
    ]);
    for (const arquivo of feeds) {
      const texto = readFileSync(arquivo, 'utf8');
      expect(texto, rel(arquivo)).not.toMatch(/process\s*\.\s*env/);
      expect(/from 'next(\/[^']*)?'/.test(texto), rel(arquivo)).toBe(false);
      expect(
        especificadores(texto).filter((e) => e.startsWith('@/')),
        rel(arquivo),
      ).toEqual([]);
    }
  });

  // An app-wide parse: CI headroom, not a budget.
  it(
    `★ (2) the batch entry is CALLED by exactly one production file, the send handler, and NAMED by no other but the engine: ${CHAMADORES_DO_LOTE_DE_ESCRITA.join(', ')}`,
    { timeout: 30_000 },
    () => {
      expect(CHAMADORES_DO_LOTE_DE_ESCRITA).toEqual(['lib/amazon/feeds/enviarFeed.ts']);
      const fontes = fontesDoChamadorDeSearchOrders();
      const chamam = fontes
        .filter((p) => chamaOLoteDeEscrita(readFileSync(p, 'utf8')))
        .map(relApp)
        .sort();
      expect(chamam).toEqual(CHAMADORES_DO_LOTE_DE_ESCRITA);
      const nomeiam = fontes
        .filter((p) => nomeiaOLoteDeEscrita(readFileSync(p, 'utf8')))
        .map(relApp)
        .sort();
      expect(nomeiam).toEqual(NOMEIAM_O_LOTE_DE_ESCRITA);
      // The first entry's roster is untouched by the second: still one caller
      // per write flow, and the batch entry is none of them.
      expect(CHAMADORES_DO_MOTOR_DE_ESCRITA).toEqual([
        'lib/amazon/agendamento/executarAgendamento.ts',
        'lib/amazon/estoque/processarEstoque.ts',
        'lib/amazon/nfe/processarNfe.ts',
        'lib/amazon/preco/processarPreco.ts',
      ]);
      // Anti-vacuity: the engine declares the entry and does not call it; the
      // scan read the functions codebase and the scripts.
      const motor = semComentarios(lerDoApp(MOTOR_DE_ESCRITA) ?? '');
      expect(motor).toMatch(/\bfunction\s+executarLoteEscritaAmazon\s*</);
      expect(chamaOLoteDeEscrita(motor)).toBe(false);
      expect(fontes.map(relApp)).toEqual(
        expect.arrayContaining(['functions/src/index.ts', 'scripts/sanitizar.ts']),
      );
    },
  );

  it('★ (3) every entry (single, batch, W5 manual) reaches the write client through the ONE private write helper, which holds both builder calls', () => {
    const motor = lerDoApp(MOTOR_DE_ESCRITA) ?? '';
    const ajudante = semComentarios(textoDaFuncao(motor, ESCRITA_UNICA_DO_MOTOR) ?? '');
    // The helper holds the LWA client's builder call and the restricted
    // factory's, and the forced-refresh-once rule.
    expect(
      ajudante.match(new RegExp(`\\b${CONSTRUTOR_LOCAL_DO_MOTOR}\\(`, 'g')) ?? [],
    ).toHaveLength(2);
    expect(ajudante).toMatch(/\bexecutarComRenovacaoUnica\(/);
    // Each entry calls the helper exactly once and never names the builder or
    // the refresh rule itself.
    for (const entrada of [
      'executarEscritaAmazon',
      'executarLoteEscritaAmazon',
      'executarEscritaManualAmazon',
    ]) {
      const corpo = semComentarios(textoDaFuncao(motor, entrada) ?? '');
      expect(corpo, entrada).not.toBe('');
      expect(
        corpo.match(new RegExp(`\\b${ESCRITA_UNICA_DO_MOTOR}\\(`, 'g')) ?? [],
        entrada,
      ).toHaveLength(1);
      expect(corpo, entrada).not.toMatch(new RegExp(`\\b${CONSTRUTOR_LOCAL_DO_MOTOR}\\b`));
      expect(corpo, entrada).not.toMatch(/\bexecutarComRenovacaoUnica\b/);
    }
    // The file-wide pins are unchanged: three builder places, one observer site.
    const codigo = semComentarios(motor);
    expect(codigo.match(new RegExp(`\\b${CONSTRUTOR_LOCAL_DO_MOTOR}\\(`, 'g')) ?? []).toHaveLength(
      3,
    );
    expect(motor.split(SEAM_OK)).toHaveLength(2);
  });

  // An app-wide scan: CI headroom, not a budget.
  it(
    '★ the report request reaches the write client through the same helper, takes no write of its caller, and has ONE caller module',
    { timeout: 30_000 },
    () => {
      const motor = lerDoApp(MOTOR_DE_ESCRITA) ?? '';
      const corpo = semComentarios(
        textoDaFuncao(motor, 'solicitarRelatorioDevolucoesAmazon') ?? '',
      );
      expect(corpo.match(new RegExp(`\\b${ESCRITA_UNICA_DO_MOTOR}\\(`, 'g')) ?? []).toHaveLength(1);
      // The one write it can make is the report request: no valve is needed for that alone.
      expect(corpo).toMatch(/\(cliente\)\s*=>\s*criarRelatorioDevolucoesAmazon\(cliente, janela\)/);
      expect(corpo).not.toMatch(/\bescrever\b/);
      const nomeia = /\b(?:solicitarRelatorioDevolucoesAmazon|criarRelatorioDevolucoesAmazon)\b/;
      const chamadores = fontesDoChamadorDeSearchOrders()
        .filter((p) => {
          const texto = readFileSync(p, 'utf8');
          // Raw text first: only a file that names one is worth stripping of its comments.
          return nomeia.test(texto) && nomeia.test(semComentarios(texto));
        })
        .map(relApp)
        .sort();
      expect(chamadores).toEqual([
        MOTOR_DE_ESCRITA,
        'lib/amazon/devolucoes/sincronizarDevolucoes.ts',
      ]);
    },
  );

  it('the batch scans flag what they exist for, and nothing alike (near-misses)', () => {
    for (const fonte of [
      'const r = await executarLoteEscritaAmazon({ valvula });',
      'executarLoteEscritaAmazon<P, X, R>({ valvula });',
      'return executarLoteEscritaAmazon ({ valvula });',
    ]) {
      expect(chamaOLoteDeEscrita(fonte), fonte).toBe(true);
      // The first entry's scans never see a batch call.
      expect(chamaOMotorDeEscrita(fonte), fonte).toBe(false);
      expect(nomeiaOMotorDeEscrita(fonte), fonte).toBe(false);
    }
    for (const fonte of [
      'export async function executarLoteEscritaAmazon<P, X, R>(e: E) {}',
      'function executarLoteEscritaAmazon(e: E) {}',
      '// executarLoteEscritaAmazon(e)',
      "import { executarLoteEscritaAmazon } from '../core/escrita';",
      'const x = executarLoteEscritaAmazonDepois(e);',
      'const r = await executarEscritaAmazon({ valvula });',
    ]) {
      expect(chamaOLoteDeEscrita(fonte), fonte).toBe(false);
    }
    // What the call scan cannot see, the NAME scan flags.
    for (const fonte of [
      "import { executarLoteEscritaAmazon as lote } from '../core/escrita';",
      'const m = executarLoteEscritaAmazon;',
      'escrita.executarLoteEscritaAmazon.call(null, e);',
      "export { executarLoteEscritaAmazon as rodar } from '../core/escrita';",
    ]) {
      expect(chamaOLoteDeEscrita(fonte), fonte).toBe(false);
      expect(nomeiaOLoteDeEscrita(fonte), fonte).toBe(true);
    }
    for (const fonte of [
      '// executarLoteEscritaAmazon(e)',
      '/** see `executarLoteEscritaAmazon` */ const y = 1;',
      'const x = executarLoteEscritaAmazonDepois(e);',
      'const r = await executarEscritaAmazon({ valvula });',
    ]) {
      expect(nomeiaOLoteDeEscrita(fonte), fonte).toBe(false);
    }
  });

  // An app-wide parse: CI headroom, not a budget.
  it(
    `★ (12-c) the six feed helpers have exactly ONE caller module under lib/amazon, app/, functions/src and scripts/: ${CHAMADOR_DOS_FEEDS}`,
    { timeout: 30_000 },
    () => {
      const fontes = fontesDoChamadorDeSearchOrders();
      const nomeiam = fontes
        .filter((p) => nomeiaOsFeeds(readFileSync(p, 'utf8')))
        .map(relApp)
        .sort();
      expect(nomeiam.filter((p) => !NOMEIAM_FEEDS_SEM_CHAMAR.includes(p))).toEqual([
        CHAMADOR_DOS_FEEDS,
      ]);
      // Anti-vacuity: the scan sees the exempt redactor, by name, and the one
      // caller really calls all six helpers.
      expect(nomeiam).toEqual(expect.arrayContaining(NOMEIAM_FEEDS_SEM_CHAMAR));
      const chamador = semComentarios(lerDoApp(CHAMADOR_DOS_FEEDS) ?? '');
      for (const ajudante of [
        'criarDocumentoFeedAmazon',
        'enviarDocumentoFeedAmazon',
        'criarFeedAmazon',
        'lerFeedAmazon',
        'lerDocumentoFeedAmazon',
        'baixarRelatorioFeedAmazon',
      ]) {
        expect(chamador, ajudante).toMatch(new RegExp(`\\b${ajudante}\\s*\\(`));
      }
    },
  );

  it('(12-c) the feed scan finds every call shape, and nothing alike (near-misses)', () => {
    for (const fonte of [
      'await criarFeedAmazon(escritor, entrada);',
      'const d = await lerDocumentoFeedAmazon(cliente, id);',
      'await enviarDocumentoFeedAmazon(url, bytes, { fetch });',
      'cliente.get({ operacao: OPERACAO_LER_FEED, caminho: c, schema });',
      'escritor.post({ operacao: op, caminho: CAMINHO_FEEDS, corpo, schema: feedCriadoSchema });',
      "cliente.get({ operacao: 'getFeedDocument', caminho: c, schema: s });",
      'const c = `/feeds/2021-06-30/feeds/${feedId}`;',
      "import { baixarRelatorioFeedAmazon as baixar } from '@delfrance/integrations-amazon-sp-api';",
    ]) {
      expect(nomeiaOsFeeds(fonte), fonte).toBe(true);
    }
    for (const fonte of [
      '// criarFeedAmazon(escritor, entrada)',
      '/** the ONE `createFeed` of a run */ const y = 1;',
      'await criarFeedNaAmazon(escritor, entrada);',
      'await lerFeedNaAmazon(contexto, feedId);',
      "const nome = 'getFeeds';",
      "const metodos = { getFeed: ['GET'] };",
      'const r = registroFeedAmazonSchema.parse(x);',
      'const v = vezFeedAmazonSchema.parse(x);',
    ]) {
      expect(nomeiaOsFeeds(fonte), fonte).toBe(false);
    }
  });

  it(
    '★ (12-c) the App Hosting union walk reaches, of feeds/, ONLY the jobs producer and its payload contract — no handler, no lease I/O, not the feed helpers’ caller; type edges and the @/ alias walked',
    { timeout: 30_000 },
    () => {
      const fecho = fechoDeImportacoes(
        entradasDaUniaoDoAppHosting(),
        lerDoApp,
        resolverAliasDoApp(lerDoApp),
      );
      expect(fecho.arquivos.filter((a) => a.startsWith('lib/amazon/feeds/')).sort()).toEqual(
        [CONTRATO_DE_LOTES, PRODUTOR_DE_LOTES].sort(),
      );
      expect(violacoesDoAppHosting(fecho)).toEqual([]);
      for (const modulo of MODULOS_DE_FEED_FORA_DO_APP_HOSTING) {
        expect(PROIBIDOS_NO_APP_HOSTING, modulo).toContain(modulo);
        expect(fecho.arquivos, modulo).not.toContain(modulo);
      }
      // Anti-vacuity: the receiver and the App Hosting root are on the walk, and
      // the root names the jobs producer it binds.
      expect(fecho.arquivos).toEqual(
        expect.arrayContaining([
          'lib/amazon/notificacoes/receptor.ts',
          ARQUIVO_RAIZ_DA_FILA,
          PRODUTOR_DE_LOTES,
        ]),
      );
      expect(filasDaRaiz(lerDoApp(ARQUIVO_RAIZ_DA_FILA) ?? '')).toContain(
        'caminhoDaFilaLotesAmazon',
      );
      // …and the jobs queue's functions root DOES reach every one of them, so the
      // list above is not vacuous: a bundle importing the queue's body would fail.
      const fila = fechoDeImportacoes(['functions/src/filaLotes.ts'], lerDoApp);
      expect(fila.arquivos).toEqual(expect.arrayContaining(MODULOS_DE_FEED_FORA_DO_APP_HOSTING));
      expect(violacoesDoAppHosting(fila)).toEqual(
        expect.arrayContaining(MODULOS_DE_FEED_FORA_DO_APP_HOSTING.map((m) => `reaches ${m}`)),
      );
    },
  );

  it('(12-c, 12-e1, 12-e2, 12-f) the stock root binds the jobs and the stock queues only, and only those two queues, the stock tick and the daily reconcile’s schedule import it', () => {
    const raiz = lerDoApp(ARQUIVO_RAIZ_DO_AGENDADOR_ESTOQUE) ?? '';
    expect(chamaGetFunctions(raiz)).toBe(true);
    expect(filasDaRaiz(raiz)).toEqual(['caminhoDaFilaEstoqueAmazon', 'caminhoDaFilaLotesAmazon']);
    const importadores = fontesDasFuncoes()
      .map((p) => [relApp(p), readFileSync(p, 'utf8')] as const)
      .filter(([, texto]) => especificadores(texto).includes('./agendadorEstoque'))
      .map(([arquivo]) => arquivo)
      .sort();
    expect(importadores).toEqual([
      'functions/src/filaEstoque.ts',
      'functions/src/filaLotes.ts',
      'functions/src/reconciliacaoEstoque.ts',
      'functions/src/sweepEstoque.ts',
    ]);
  });

  it('★ (12-c) under feeds/, ONLY the lease I/O and the record’s two writers make a Firestore WRITE call — each its own count; the lease handle is the lease I/O’s alone', () => {
    const escritas = Object.fromEntries(
      feeds
        .map((p) => [rel(p), semComentarios(readFileSync(p, 'utf8'))] as const)
        .map(
          ([arquivo, codigo]) =>
            [arquivo, (codigo.match(ESCRITA_FIRESTORE_EM_FEEDS) ?? []).length] as const,
        )
        .filter(([, n]) => n !== 0),
    );
    expect(escritas).toEqual(ESCRITORES_EM_FEEDS);
    // The lease's handle is named by the lease I/O alone; the record's by its two writers.
    const nomeiam = (re: RegExp) =>
      feeds
        .filter((p) => re.test(semComentarios(readFileSync(p, 'utf8'))))
        .map(rel)
        .sort();
    expect(nomeiam(/\bvezFeedAmazonCollection\b/)).toEqual(['feeds/vezFeedFirestore.ts']);
    expect(nomeiam(/\bfeedAmazonCollection\b/)).toEqual([
      'feeds/enviarFeed.ts',
      'feeds/resultadoFeed.ts',
    ]);
    // Anti-vacuity: the report reducer DOES group its issues in Maps (`.set(`),
    // which the scan leaves alone; and every exempt writer exists.
    const relatorio = semComentarios(lerDoApp('lib/amazon/feeds/relatorioFeed.ts') ?? '');
    expect(relatorio).toMatch(/\.set\(/);
    for (const arquivo of Object.keys(ESCRITORES_EM_FEEDS)) {
      expect(feeds.map(rel), arquivo).toContain(arquivo);
    }
  });

  it('(12-c) the feeds write scan flags what it exists for, and nothing alike (near-misses)', () => {
    for (const escrita of [
      'await ref.update(patch, { lastUpdateTime });',
      'await ref.create(vez);',
      'await vezRef.set(vez);',
      'await feedAmazonCollection.docRef(db, {}, id).create(registro);',
      'await feedAmazonCollection.docRef(db, {}, id).set(registro);',
      'await feedAmazonCollection.merge(db, {}, id, { x: 1 });',
      'await feedAmazonCollection.add(db, {}, {});',
      'await ref.delete();',
      'const lote = db.batch();',
    ]) {
      expect(escrita.match(ESCRITA_FIRESTORE_EM_FEEDS), escrita).toHaveLength(1);
    }
    for (const leitura of [
      'porSku.set(sku, lista);',
      'agrupados.set(sku, [p]);',
      'vistos.delete(sku);',
      'const c = new Set<string>(); c.add(x);',
      'await feedAmazonCollection.docRef(db, {}, id).get();',
      'await vezFeedAmazonCollection.ref(db, {}).doc;',
    ]) {
      expect(leitura.match(ESCRITA_FIRESTORE_EM_FEEDS), leitura).toBeNull();
    }
  });
});

/* ------------------------- step 12 (PR 12-d): the stock core ------------------------- */

/**
 * What a production file under `estoque/` may load AS A VALUE: its siblings,
 * the shared quantity core, the schemas, the SP-API package (constants and
 * schemas, no client), `zod` (the task payload) and two `@delfrance/data`
 * barrels, each for ONE named pure helper ({@link NOMES_PERMITIDOS_EM_ESTOQUE}).
 * No Firestore handle, no context, no logger, no producer: the stock decisions
 * stay pure until a reader is wired around them.
 */
const VALORES_PERMITIDOS_EM_ESTOQUE = [
  '@delfrance/data/admin/estoque',
  '@delfrance/schemas',
  '@delfrance/integrations-amazon-sp-api',
  'zod',
  '@delfrance/data/admin',
  '@delfrance/data/admin/produtos',
];

/**
 * The two `@delfrance/data` barrels above export Firestore readers too, so from
 * each only the named pure helper may be imported: the task names' digest, and
 * the conta's two stored ref forms (the order import's own pair).
 */
const NOMES_PERMITIDOS_EM_ESTOQUE: Readonly<Record<string, readonly string[]>> = {
  '@delfrance/data/admin': ['sha256Hex'],
  '@delfrance/data/admin/produtos': ['contaRefForms'],
};

/** …and as a TYPE only, on top: the order import's resolution of a SKU, and the write engine's plan. */
const TIPOS_PERMITIDOS_EM_ESTOQUE = ['../pedidos/vinculoProdutoAmazon', '../core/escrita'];

/**
 * (step 13, PR 13-b) The PURE shared listings modules, which a pure module of
 * `estoque/` may also load as a value: the flows' closed set, the link verdict,
 * the listing gate, the partition helpers and the outcome watermark. Each is
 * held to the pure half's own allow-list (the 13-b listings guards), so a pure
 * stock module stays Firestore-free through them.
 * The flows' shared figures (`constantesListing.ts`, which imports nothing) are one more, and so
 * (step 11) is the reading of one live listing (`anuncioAoVivo.ts`).
 */
const LISTINGS_PUROS = [
  '../listings/fluxoListing',
  '../listings/vinculoListing',
  '../listings/gateListing',
  '../listings/anuncioAoVivo',
  '../listings/sondasVinculos',
  '../listings/envioListing',
  '../listings/constantesListing',
];

/**
 * The I/O half of `estoque/` (step 12, PR 12-e1): each module with EXACTLY the
 * non-sibling modules it loads AS A VALUE, and why. Every other production file
 * under `estoque/` is PURE ({@link VALORES_PERMITIDOS_EM_ESTOQUE}), and no pure
 * file imports one of these, so the 12-d decisions stay Firestore-free and are
 * proved without a db.
 *
 * - `resolverEstoque.ts` — the verdict's Firestore half, since step 13 (PR
 *   13-b) a binding of the shared reader (`listings/resolverVinculo.ts`, at the
 *   stock flow of `listings/fluxoListing.ts`), and the order import's dono-mask
 *   rule (`pedidos/vinculoProdutoAmazon.ts`: one binding, never a second copy).
 * - `familiaEstoqueFirestore.ts` — the family read: the estoque and produto
 *   handles, the shared quantity core's component rule (the core's own answer to
 *   "which components"), the schemas' canonical estoque id.
 *   Its `getAll` bound is the listings reads' one (`listings/constantesListing.ts`).
 * - `envioEstoqueFirestore.ts` — the outcome write-back: since step 13 (PR
 *   13-b) the stock binding of the shared write-back
 *   (`listings/envioListingFirestore.ts`: the masked read, the ONE precondition
 *   `update`, the WARNING), with the flows' closed set and field map (the stock
 *   flow, its field) and the schemas (the stock outcome's schema).
 * - `produtorEstoque.ts` — the stock queue's pure producer: the task-SDK
 *   helpers (the queue path's region grammar; `core/filaTarefas.ts` stays the
 *   ONE importer of the SDK under `lib/amazon`) and, since step 13 (PR 13-b),
 *   the shared producer core (`listings/produtorListing.ts`: the one enqueue,
 *   the delays, the batch).
 * - `processarEstoque.ts` — the patch task: the lease handle (ONE masked by-id
 *   read), the SP-API package (error classes, the dataset and operation
 *   constants, the path check), the schemas, the avisos seam, the write engine,
 *   the logger, the redactor's code grammar, the valves, the ONE listings
 *   caller, the shared read-failure ladder and, since step 13 (PR 13-b), the
 *   shared task rungs (`listings/escritaListing.ts`: the budget in the
 *   credential getter, the boundary's classifier, the 429 pause).
 * - `descobertaFirestore.ts` (PR 12-e2) — the movement window's reads: the
 *   estoque, produto and link handles (the group window query, the masked
 *   produto `getAll`, the projected partition listings) and the schemas (the
 *   window's index-field tuple, the conta id grammar).
 * - `sincronizacaoEstoque.ts` (PR 12-e2) — the five-minute tick: the avisos
 *   seam (`estoque-sem-deposito` on its flag's transition), the conta reads
 *   (the uncached list and the conta-id grammar), the logger, the valves (the
 *   read switch, the stock valve and, PR 12-f, the batch and member decisions
 *   of a delta feed under a canary list), the conta and sync-document handles,
 *   the gRPC class readers (its lease and its final write), and the schemas;
 *   since PR 12-f the jobs payload contract and its names (the window
 *   `feed-enviar`), and the feed lease's pure rule and its I/O (T4b's stranded
 *   start: the read, the parse, the consuming write). The producers' failure
 *   classes come through the reconcile's one classifier, a sibling.
 * - `deltaEstoque.ts` (PR 12-e2) — the recovery delta: the logger (its one
 *   line), the valves (the line's flow) and the schemas (the conta id and the
 *   feed reference grammars); the window, the producer and the payload are
 *   its siblings'.
 * - `avaliacaoLoteEstoque.ts` (PR 12-f) — the batch evaluator shared by a
 *   reconcile page and a window batch's build: since step 13 (PR 13-b) the
 *   shared batched link reader (`listings/avaliacaoLoteVinculos.ts`: reads
 *   1–4), the shared batched live read (`listings/leituraLoteListings.ts`: read
 *   6, its searches, GETs and lines) and the flows' closed set (the stock
 *   flow), the order import's dono-mask rule and the schemas (the conta id
 *   grammar); the stock masks, the family read, the verdict and the gate are
 *   its siblings'.
 * - `divergenciasFirestore.ts` (PR 12-f) — the drift blocks: the drift handle
 *   (the page's overwrite and the by-id `getAll`) and the schemas (the block
 *   schema, its id, the TTL helper, the conta id grammar).
 * - `reconciliacaoEstoque.ts` (PR 12-f) — the daily reconcile: the avisos seam
 *   (its four avisos, clocked by the run's first read), the context (the read
 *   switch first), the logger, the valves (the stock valve, the batch and the
 *   member decisions), the conta, run and request handles (the raw conta
 *   read, the two documents' tier-1 writes), the gRPC class readers
 *   (a lost precondition), since step 13 (PR 13-b) the shared walk and page
 *   core (`listings/varreduraVinculos.ts`: the walk's two `==`), the SP-API
 *   package (the 429's class), the schemas, the jobs payload contract and its
 *   names, the breaker's bound and the lease phase (one by-id lease read), and
 *   the shared read-failure ladder (a context refusal); and its daily run: the
 *   uncached conta list, the feed's daily backstop (the result handler's), and
 *   the producers' failure classes it contains (the jobs producer's, the
 *   task-SDK helpers', the region's).
 * - `provedorLoteEstoque.ts` (PR 12-f) — the stock feed provider: the avisos
 *   seam (its write-back's `estoque-recusado-pela-amazon`), the logger and the
 *   valves (its lines, the flow), the produto handle (the block snapshot's
 *   masked unit `getAll`), the SP-API package (the merge's named keys), the
 *   schemas, the seam's timing constants, the jobs producer's delay bound and
 *   the jobs payload contract and its names (a recovery's window `feed-enviar`); the evaluator, the window
 *   reader, the drift blocks, the family read, the write-back, the recovery
 *   delta, the reconcile request and the plan are its siblings'.
 * - `envioManualEstoque.ts` (PR 12-g) — the manual push route's body, an App
 *   Hosting entry's: the region error class (its pre-read region check), the
 *   conta handle (one masked by-id read), since step 13 (PR 13-b) the shared
 *   manual selection read (`listings/selecaoManual.ts`: the produtos, the
 *   children seek, the partition listings), the SP-API package (the SKU path
 *   check alone), the schemas (the codes, the envelopes, the bounds), zod (the
 *   strict body), the task-SDK helpers (the failures it names), the logger, the
 *   read switch, the environment's region name and the bounded body read; the
 *   payload, the producer and the depósito parse are its siblings'.
 */
const E_S_EM_ESTOQUE: Readonly<Record<string, readonly string[]>> = {
  'estoque/resolverEstoque.ts': [
    '../listings/fluxoListing',
    '../listings/resolverVinculo',
    '../pedidos/vinculoProdutoAmazon',
  ],
  'estoque/familiaEstoqueFirestore.ts': [
    '../listings/constantesListing',
    '@delfrance/data/admin/collections',
    '@delfrance/data/admin/estoque',
    '@delfrance/schemas',
  ],
  'estoque/envioEstoqueFirestore.ts': [
    '../listings/envioListingFirestore',
    '../listings/fluxoListing',
    '../listings/vinculoListing',
    '@delfrance/schemas',
  ],
  'estoque/produtorEstoque.ts': ['../core/filaTarefas', '../listings/produtorListing'],
  'estoque/processarEstoque.ts': [
    '../avisos/avisos',
    '../core/escrita',
    '../core/log',
    '../core/redacao',
    '../core/valvulas',
    '../listings/escritaListing',
    '../listings/listingsAmazon',
    '../pedidos/falhaLeituraAmazon',
    '@delfrance/data/admin/collections',
    '@delfrance/integrations-amazon-sp-api',
    '@delfrance/schemas',
  ],
  'estoque/descobertaFirestore.ts': ['@delfrance/data/admin/collections', '@delfrance/schemas'],
  'estoque/sincronizacaoEstoque.ts': [
    '../avisos/avisos',
    '../core/contas',
    '../core/log',
    '../core/valvulas',
    '../feeds/tarefaLote',
    '../feeds/vezFeed',
    '../feeds/vezFeedFirestore',
    '@delfrance/data/admin/collections',
    '@delfrance/data/admin/grpcErrors',
    '@delfrance/schemas',
  ],
  'estoque/deltaEstoque.ts': ['../core/log', '../core/valvulas', '@delfrance/schemas'],
  'estoque/avaliacaoLoteEstoque.ts': [
    '../listings/avaliacaoLoteVinculos',
    '../listings/fluxoListing',
    '../listings/leituraLoteListings',
    '../pedidos/vinculoProdutoAmazon',
    '@delfrance/schemas',
  ],
  'estoque/divergenciasFirestore.ts': ['@delfrance/data/admin/collections', '@delfrance/schemas'],
  'estoque/reconciliacaoEstoque.ts': [
    '../avisos/avisos',
    '../core/contas',
    '../core/contexto',
    '../core/filaTarefas',
    '../core/log',
    '../core/valvulas',
    '../feeds/agendadorLotes',
    '../feeds/provedorLote',
    '../feeds/resultadoFeed',
    '../feeds/tarefaLote',
    '../feeds/vezFeed',
    '../feeds/vezFeedFirestore',
    '../listings/varreduraVinculos',
    '../pedidos/falhaLeituraAmazon',
    '../problemas/registrarProblemas',
    '@delfrance/core/region',
    '@delfrance/data/admin/collections',
    '@delfrance/data/admin/grpcErrors',
    '@delfrance/integrations-amazon-sp-api',
    '@delfrance/schemas',
    'zod',
  ],
  'estoque/provedorLoteEstoque.ts': [
    '../avisos/avisos',
    '../core/log',
    '../core/valvulas',
    '../feeds/agendadorLotes',
    '../feeds/provedorLote',
    '../feeds/tarefaLote',
    '@delfrance/data/admin/collections',
    '@delfrance/integrations-amazon-sp-api',
    '@delfrance/schemas',
  ],
  'estoque/envioManualEstoque.ts': [
    '../core/filaTarefas',
    '../core/log',
    '../core/valvulas',
    '../env',
    '../listings/selecaoManual',
    '../notificacoes/corpo',
    '@delfrance/core/region',
    '@delfrance/data/admin/collections',
    '@delfrance/integrations-amazon-sp-api',
    '@delfrance/schemas',
    'zod',
  ],
};

/**
 * The ONLY files under `estoque/` that write Firestore, each with its writes
 * and why: (PR 12-e2) the tick's THREE on its own sync document — the lease's
 * `create`, the expired lease's `update(…, { lastUpdateTime })`, and the final
 * write's `update(…, { lastUpdateTime })` on the lease's commit (rule 7 tier
 * 1). Since step 13 (PR 13-b) the outcome write-back's ONE
 * `update(…, { lastUpdateTime })` lives in the shared
 * `listings/envioListingFirestore.ts` ({@link ESCRITORES_EM_LISTINGS}), which
 * `envioEstoqueFirestore.ts` binds. The patch task writes through the
 * write-back and through `avisos/avisos.ts`, the tick's aviso through the
 * latter; the readers and the producer write nothing.
 * (PR 12-f) The drift blocks' ONE overwrite by their page (`set` through the drift
 * handle, by the page that holds the run), and the reconcile's TWO — its ONE
 * write helper's `create` and `update(…, { lastUpdateTime })`, through which
 * every write of the run and of the request goes (rule 7 tier 1).
 * The scan is {@link ESCRITA_FIRESTORE_EM_FEEDS}, shape-only.
 */
const ESCRITORES_EM_ESTOQUE: Readonly<Record<string, number>> = {
  'estoque/divergenciasFirestore.ts': 1,
  'estoque/reconciliacaoEstoque.ts': 2,
  'estoque/sincronizacaoEstoque.ts': 3,
};

/**
 * Every production file OUTSIDE `estoque/` that imports it (step 12, PR
 * 12-e1), with the `estoque/` modules it names, and why:
 *
 * - `functions/src/agendadorEstoque.ts` — the stock root binds the stock
 *   producer onto its queue (the payload contract by type);
 * - `functions/src/filaEstoque.ts` — the stock queue runs the patch task;
 * - `functions/src/index.ts` — the load-time assertion reads the queue's name;
 * - `functions/src/sweepEstoque.ts` (PR 12-e2) — the stock tick's schedule runs
 *   the tick;
 * - `lib/amazon/feeds/destinosLote.ts` — the seam's root names the stock
 *   producer's TYPE (a provider factory receives it), and (PR 12-f) holds the
 *   stock provider's factory: its ONE value import of `estoque/`;
 * - `functions/src/filaLotes.ts` (PR 12-f) — the jobs root binds the daily
 *   reconcile's page (the dispatcher itself imports no fluxo's module);
 * - `functions/src/reconciliacaoEstoque.ts` (PR 12-f) — the daily reconcile's
 *   schedule runs its daily run;
 * - `app/api/marketplace/amazon/enviar-estoque/route.ts` (PR 12-g) — the manual
 *   push route binds its body;
 * - `lib/firebase/filaLeitura.ts` (PR 12-g) — the App Hosting root binds the
 *   stock producer onto its queue for that route (the payload contract by
 *   type). It sits OUTSIDE `lib/amazon`, so the scan reads `lib/` whole.
 * - `lib/amazon/vinculos/decisaoVinculoAmazon.ts` (step 9) — the link routes'
 *   pure decisions run the stock flow's listing gate on the live listing (both
 *   PURE modules of `estoque/`: the gate and its motivo and counter names).
 * - `lib/amazon/vinculos/vinculoManual.ts` (step 9, PR 9-a) — the link routes'
 *   body reads the live listing with the gate's own data set, and enqueues the
 *   new link's ONE named stock task through the pure producer (its payload and
 *   name: the patch task's contract). All three PURE; it reaches no I/O module.
 */
const IMPORTADORES_DE_ESTOQUE: Readonly<Record<string, readonly string[]>> = {
  'app/api/marketplace/amazon/enviar-estoque/route.ts': ['estoque/envioManualEstoque'],
  'functions/src/agendadorEstoque.ts': ['estoque/produtorEstoque', 'estoque/tarefaEstoque'],
  'functions/src/filaEstoque.ts': ['estoque/processarEstoque'],
  'functions/src/filaLotes.ts': ['estoque/reconciliacaoEstoque'],
  'functions/src/index.ts': ['estoque/produtorEstoque'],
  'functions/src/reconciliacaoEstoque.ts': ['estoque/reconciliacaoEstoque'],
  'functions/src/sweepEstoque.ts': ['estoque/sincronizacaoEstoque'],
  'lib/amazon/feeds/destinosLote.ts': ['estoque/produtorEstoque', 'estoque/provedorLoteEstoque'],
  'lib/amazon/vinculos/decisaoVinculoAmazon.ts': ['estoque/gateListing', 'estoque/motivosEstoque'],
  'lib/amazon/vinculos/vinculoManual.ts': [
    'estoque/gateListing',
    'estoque/produtorEstoque',
    'estoque/tarefaEstoque',
  ],
  'lib/firebase/filaLeitura.ts': ['estoque/produtorEstoque', 'estoque/tarefaEstoque'],
};

/** The names an import declaration of `espec` binds (namespace and default imports read as `*`). */
function nomesImportadosDe(texto: string, espec: string): string[] {
  const fonte = ts.createSourceFile('x.ts', texto, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const saida: string[] = [];
  for (const no of fonte.statements) {
    if (!ts.isImportDeclaration(no) || !ts.isStringLiteral(no.moduleSpecifier)) continue;
    if (no.moduleSpecifier.text !== espec) continue;
    const clausula = no.importClause;
    if (clausula?.name !== undefined) saida.push('*');
    const nomeados = clausula?.namedBindings;
    if (nomeados !== undefined && ts.isNamespaceImport(nomeados)) saida.push('*');
    if (nomeados !== undefined && ts.isNamedImports(nomeados)) {
      for (const e of nomeados.elements) saida.push((e.propertyName ?? e.name).text);
    }
  }
  return saida;
}

/** A specifier that lands under `lib/amazon/estoque/`, by any relative path or the `@/` alias. */
const IMPORTA_ESTOQUE = /(?:^|\/)amazon\/estoque\/|^\.\.?\/(?:\.\.\/)*estoque\//;

describe('the step-12 stock core guards (12-d)', () => {
  const estoque = arquivosTs(join(RAIZ_LIB, 'estoque')).filter((p) => !ehTeste(p));

  /** The pure half: every production file of `estoque/` not on the I/O roster. */
  const puros = estoque.filter((p) => !(rel(p) in E_S_EM_ESTOQUE));

  it('★ (1) estoque/ is Next-free, reads no process environment and never imports the @/ alias', () => {
    expect(estoque.map(rel).sort()).toEqual([
      'estoque/avaliacaoLoteEstoque.ts',
      'estoque/deltaEstoque.ts',
      'estoque/descobertaEstoque.ts',
      'estoque/descobertaFirestore.ts',
      'estoque/divergenciasFirestore.ts',
      'estoque/envioEstoque.ts',
      'estoque/envioEstoqueFirestore.ts',
      'estoque/envioManualEstoque.ts',
      'estoque/familiaEstoque.ts',
      'estoque/familiaEstoqueFirestore.ts',
      'estoque/gateListing.ts',
      'estoque/motivosEstoque.ts',
      'estoque/opcoesEstoque.ts',
      'estoque/planoEstoque.ts',
      'estoque/processarEstoque.ts',
      'estoque/produtorEstoque.ts',
      'estoque/provedorLoteEstoque.ts',
      'estoque/reconciliacaoEstoque.ts',
      'estoque/resolverEstoque.ts',
      'estoque/sincronizacaoEstoque.ts',
      'estoque/tarefaEstoque.ts',
      'estoque/vinculoEstoque.ts',
    ]);
    for (const arquivo of estoque) {
      const texto = readFileSync(arquivo, 'utf8');
      expect(texto, rel(arquivo)).not.toMatch(/process\s*\.\s*env/);
      expect(/from 'next(\/[^']*)?'/.test(texto), rel(arquivo)).toBe(false);
      expect(
        especificadores(texto).filter((e) => e.startsWith('@/')),
        rel(arquivo),
      ).toEqual([]);
    }
  });

  it('★ (2) estoque/’s PURE half: by value it imports only its siblings, the quantity core, the schemas, the SP-API package, zod and two named data helpers; the order import’s resolution and the engine’s plan by type only', () => {
    // Anti-vacuity: the pure half is the nine 12-d modules, not an emptied list.
    expect(puros.map(rel).sort()).toEqual([
      'estoque/descobertaEstoque.ts',
      'estoque/envioEstoque.ts',
      'estoque/familiaEstoque.ts',
      'estoque/gateListing.ts',
      'estoque/motivosEstoque.ts',
      'estoque/opcoesEstoque.ts',
      'estoque/planoEstoque.ts',
      'estoque/tarefaEstoque.ts',
      'estoque/vinculoEstoque.ts',
    ]);
    for (const arquivo of puros) {
      const texto = readFileSync(arquivo, 'utf8');
      const valores = importacoesDeValor(texto).filter((e) => !e.startsWith('./'));
      for (const espec of valores) {
        expect(
          [...VALORES_PERMITIDOS_EM_ESTOQUE, ...LISTINGS_PUROS],
          `${rel(arquivo)} → ${espec}`,
        ).toContain(espec);
      }
      for (const [espec, permitidos] of Object.entries(NOMES_PERMITIDOS_EM_ESTOQUE)) {
        for (const nome of nomesImportadosDe(texto, espec)) {
          expect(permitidos, `${rel(arquivo)} → ${espec} { ${nome} }`).toContain(nome);
        }
      }
      const todos = especificadores(texto).filter((e) => !e.startsWith('./'));
      for (const espec of todos) {
        expect(
          [...VALORES_PERMITIDOS_EM_ESTOQUE, ...LISTINGS_PUROS, ...TIPOS_PERMITIDOS_EM_ESTOQUE],
          `${rel(arquivo)} → ${espec}`,
        ).toContain(espec);
      }
    }
    // Anti-vacuity: the stock verdict, gate and window planner DO bind the shared
    // pure modules (step 13, PR 13-b)…
    for (const [arquivo, compartilhado] of [
      ['vinculoEstoque.ts', '../listings/vinculoListing'],
      ['gateListing.ts', '../listings/gateListing'],
      ['descobertaEstoque.ts', '../listings/sondasVinculos'],
    ] as const) {
      const texto = readFileSync(join(RAIZ_LIB, 'estoque', arquivo), 'utf8');
      expect(importacoesDeValor(texto), arquivo).toContain(compartilhado);
    }
    // …the shared verdict does read the resolution's type, and only as a type…
    const veredicto = readFileSync(join(RAIZ_LIB, 'listings', 'vinculoListing.ts'), 'utf8');
    expect(especificadores(veredicto)).toContain('../pedidos/vinculoProdutoAmazon');
    expect(importacoesDeValor(veredicto)).not.toContain('../pedidos/vinculoProdutoAmazon');
    // …the plan does read the engine's plan type, and only as a type…
    const plano = readFileSync(join(RAIZ_LIB, 'estoque', 'planoEstoque.ts'), 'utf8');
    expect(especificadores(plano)).toContain('../core/escrita');
    expect(importacoesDeValor(plano)).not.toContain('../core/escrita');
    // …and each data helper is imported, alone, by the file that needs it.
    const tarefa = readFileSync(join(RAIZ_LIB, 'estoque', 'tarefaEstoque.ts'), 'utf8');
    expect(nomesImportadosDe(tarefa, '@delfrance/data/admin')).toEqual(['sha256Hex']);
    const sondas = readFileSync(join(RAIZ_LIB, 'listings', 'sondasVinculos.ts'), 'utf8');
    expect(nomesImportadosDe(sondas, '@delfrance/data/admin/produtos')).toEqual(['contaRefForms']);
  });

  it('the named-helper scan reads every binding form (near-misses)', () => {
    const e = '@delfrance/data/admin/produtos';
    expect(nomesImportadosDe(`import { contaRefForms } from '${e}';`, e)).toEqual([
      'contaRefForms',
    ]);
    expect(nomesImportadosDe(`import { resolverProdutoPorSku as r } from '${e}';`, e)).toEqual([
      'resolverProdutoPorSku',
    ]);
    expect(nomesImportadosDe(`import * as dados from '${e}';`, e)).toEqual(['*']);
    expect(nomesImportadosDe(`import dados, { contaRefForms } from '${e}';`, e)).toEqual([
      '*',
      'contaRefForms',
    ]);
    expect(nomesImportadosDe(`import { contaRefForms } from '${e}/x';`, e)).toEqual([]);
  });

  it('★ (2b, 12-e1) estoque/’s I/O half loads EXACTLY its listed modules as values, and no pure module imports it', () => {
    const es = estoque.filter((p) => rel(p) in E_S_EM_ESTOQUE);
    expect(es.map(rel).sort()).toEqual(Object.keys(E_S_EM_ESTOQUE).sort());
    for (const arquivo of es) {
      const valores = [
        ...new Set(
          importacoesDeValor(readFileSync(arquivo, 'utf8')).filter((e) => !e.startsWith('./')),
        ),
      ].sort();
      expect(valores, rel(arquivo)).toEqual([...(E_S_EM_ESTOQUE[rel(arquivo)] ?? [])].sort());
    }
    // The pure half never reaches the I/O half, by value or by type.
    const nomesES = Object.keys(E_S_EM_ESTOQUE).map((a) => `./${a.slice('estoque/'.length, -3)}`);
    for (const arquivo of puros) {
      const especs = especificadores(readFileSync(arquivo, 'utf8'));
      expect(
        especs.filter((e) => nomesES.includes(e)),
        rel(arquivo),
      ).toEqual([]);
    }
    // Anti-vacuity: the task does import the I/O siblings it wires.
    const tarefa = especificadores(
      readFileSync(join(RAIZ_LIB, 'estoque', 'processarEstoque.ts'), 'utf8'),
    );
    expect(tarefa).toEqual(
      expect.arrayContaining([
        './resolverEstoque',
        './familiaEstoqueFirestore',
        './envioEstoqueFirestore',
        './produtorEstoque',
      ]),
    );
  });

  // An app-wide scan: CI headroom, not a budget.
  it(
    '★ (3, 12-e1, 12-e2, 12-g, 9-a) estoque/ is WIRED by EXACTLY the stock root, the stock queue, the stock tick’s schedule, the functions index, the seam’s root type, the manual push route, the App Hosting root and the link routes’ two modules — all of lib, app, functions and scripts',
    { timeout: 30_000 },
    () => {
      const fora = [
        ...fontesDoChamadorDeSearchOrders(),
        // The App Hosting roots outside `lib/amazon` (`lib/firebase`, `lib/auth`).
        ...arquivosTs(join(RAIZ_APP, 'lib')).filter(
          (p) => !ehTeste(p) && !relApp(p).startsWith('lib/amazon/'),
        ),
        ...(existsSync(join(RAIZ_APP, 'proxy.ts')) ? [join(RAIZ_APP, 'proxy.ts')] : []),
      ].filter((p) => !relApp(p).startsWith('lib/amazon/estoque/'));
      const importadores = Object.fromEntries(
        fora
          .map((p) => [relApp(p), especificadores(readFileSync(p, 'utf8'))] as const)
          .map(
            ([arquivo, especs]) =>
              [
                arquivo,
                [
                  ...new Set(
                    especs
                      .filter((e) => IMPORTA_ESTOQUE.test(e))
                      .map((e) => (/estoque\/[^/]+$/.exec(e) ?? [e])[0]),
                  ),
                ].sort(),
              ] as const,
          )
          .filter(([, nomeados]) => nomeados.length > 0),
      );
      expect(importadores).toEqual(IMPORTADORES_DE_ESTOQUE);
      // The seam's root names the stock producer by TYPE only; its ONE value
      // import of estoque/ is the stock provider's factory.
      const seam = readFileSync(join(RAIZ_LIB, 'feeds', 'destinosLote.ts'), 'utf8');
      expect(importacoesDeValor(seam).filter((e) => IMPORTA_ESTOQUE.test(e))).toEqual([
        '../estoque/provedorLoteEstoque',
      ]);
      // Anti-vacuity: the scan read the functions codebase, the scripts and the
      // App Hosting root outside `lib/amazon`.
      expect(fora.map(relApp)).toEqual(
        expect.arrayContaining([
          'functions/src/index.ts',
          'scripts/sanitizar.ts',
          ARQUIVO_RAIZ_DA_FILA,
        ]),
      );
    },
  );

  it('★ (5, 12-e1, 12-e2) under estoque/, ONLY the listed modules make a Firestore WRITE call — the tick’s lease and final write; the outcome write-back’s one precondition update is the shared one it binds', () => {
    const escritas = Object.fromEntries(
      estoque
        .map((p) => [rel(p), semComentarios(readFileSync(p, 'utf8'))] as const)
        .map(
          ([arquivo, codigo]) =>
            [arquivo, (codigo.match(ESCRITA_FIRESTORE_EM_FEEDS) ?? []).length] as const,
        )
        .filter(([, n]) => n !== 0),
    );
    expect(escritas).toEqual(ESCRITORES_EM_ESTOQUE);
    // Anti-vacuity: the stock write-back writes through the shared one, whose
    // one write IS the precondition update the scan counts (13-b).
    const binding = readFileSync(join(RAIZ_LIB, 'estoque', 'envioEstoqueFirestore.ts'), 'utf8');
    expect(importacoesDeValor(binding)).toContain('../listings/envioListingFirestore');
    expect(semComentarios(binding)).toMatch(/\bgravarEnvioListingAmazon\(/);
    const escritor = semComentarios(
      readFileSync(join(RAIZ_LIB, 'listings', 'envioListingFirestore.ts'), 'utf8'),
    );
    expect(escritor).toMatch(/\.update\(/);
    expect(escritor).toMatch(/lastUpdateTime/);
    // …and the tick's three ARE its lease's create, its lease's update and its
    // final write, the two updates under a precondition.
    const tick = semComentarios(
      readFileSync(join(RAIZ_LIB, 'estoque', 'sincronizacaoEstoque.ts'), 'utf8'),
    );
    expect(tick.match(/\.create\(/g) ?? []).toHaveLength(1);
    expect(tick.match(/\.update\(/g) ?? []).toHaveLength(2);
    expect((tick.match(/lastUpdateTime/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it('★ (4) publicado is never a gate: under estoque/ and listings/ (since step 13 the shared verdict and gate live there) only the family projection names it, and reads it once', () => {
    const listings = arquivosTs(join(RAIZ_LIB, 'listings')).filter((p) => !ehTeste(p));
    expect(listings.map(rel)).toEqual(
      expect.arrayContaining(['listings/vinculoListing.ts', 'listings/gateListing.ts']),
    );
    const nomeiam = [...estoque, ...listings]
      .filter((p) => /\bpublicado\b/.test(semComentarios(readFileSync(p, 'utf8'))))
      .map(rel);
    expect(nomeiam).toEqual(['estoque/familiaEstoque.ts']);
    const familia = semComentarios(
      readFileSync(join(RAIZ_LIB, 'estoque', 'familiaEstoque.ts'), 'utf8'),
    );
    expect(familia.match(/\.publicado\b/g) ?? []).toHaveLength(1);
    expect(familia).toMatch(/publicado:\s*raw\.publicado === true/);
  });

  it('the estoque import scan flags what it exists for, and nothing alike (near-misses)', () => {
    for (const espec of [
      '../estoque/familiaEstoque',
      './estoque/familiaEstoque',
      '../../lib/amazon/estoque/vinculoEstoque',
      '@/lib/amazon/estoque/gateListing',
      '../../../estoque/x',
    ]) {
      expect(IMPORTA_ESTOQUE.test(espec), espec).toBe(true);
    }
    for (const espec of [
      '@delfrance/data/admin/estoque',
      '../feeds/provedorLote',
      './estoqueAmazon',
      '../pedidos/estoqueX',
      '@delfrance/schemas',
    ]) {
      expect(IMPORTA_ESTOQUE.test(espec), espec).toBe(false);
    }
  });
});

/**
 * (step 13, PR 13-b) The ONLY files under `listings/` that write Firestore, each
 * with its writes: the outcome write-back's ONE `update(…, { lastUpdateTime })`
 * on the masked link-doc read it decided from (rule 7 tier 1). The shared
 * verdict, gate, readers, selection, walk and live read only READ.
 */
const ESCRITORES_EM_LISTINGS: Readonly<Record<string, number>> = {
  'listings/envioListingFirestore.ts': 1,
};

/**
 * (step 13, PR 13-b) The I/O modules of `listings/` an App Hosting entry may
 * reach: the manual selection read (read-only, for a route that only enqueues),
 * the producer core (it reads nothing; the stock producer the App Hosting
 * root binds is its binding) and, since step 11 (PR 11-e2), the batched live
 * read (it reads Amazon's listings and nothing else; its one caller there is
 * {@link CORPO_AO_VIVO}, pinned below).
 */
const LISTINGS_NO_APP_HOSTING = [
  'listings/selecaoManual.ts',
  'listings/produtorListing.ts',
  'listings/leituraLoteListings.ts',
];

/**
 * (step 13, PR 13-b) The I/O half of `listings/`: each module that is neither
 * one of {@link LISTINGS_PUROS} nor the ONE listings caller
 * ({@link CHAMADOR_DOS_LISTINGS}, which the listings-call scans hold), with
 * EXACTLY the non-sibling modules it loads AS A VALUE, and why. Every
 * production file of `listings/` is in exactly one of those three classes, so
 * a new module is either held to the pure allow-list or listed here; and every
 * module listed here is on the App Hosting forbidden list
 * ({@link MODULOS_DE_LISTINGS_FORA_DO_APP_HOSTING}, derived from this roster)
 * unless {@link LISTINGS_NO_APP_HOSTING} names it.
 *
 * - `avaliacaoLoteVinculos.ts` — the batched link reader: the produto handle
 *   (the masked `getAll`s), the schemas (the conta id grammar, the
 *   document-id check) and the order import's OWN query, dono read, hop and
 *   count (one binding, never a second copy).
 * - `resolverVinculo.ts` — the per-SKU link reader: the link and produto
 *   handles (masked reads, the children seek), the SDK's field path (a map
 *   entry read as one two-segment path), the schemas (the index-field tuple,
 *   the document-id check) and the order import's own query, dono read, hop
 *   and count.
 * - `selecaoManual.ts` — the manual selection read: the produto and link
 *   handles (masked by-id reads, the children seek, the partition listings);
 *   since PR 13-g the valves' own target predicate (`skuAlvoAmazon`).
 * - `varreduraVinculos.ts` — the walk and its page core: the link handle (the
 *   group query and the cursor's ref), the conta ref forms (the walk's two
 *   `==`) and the schemas (the index-field tuple, the cursor grammar).
 * - `leituraLoteListings.ts` — the batched live read: the logger (one line per
 *   search) and the SP-API package (the search size and the SKU checks); the
 *   calls go through its sibling, the ONE listings caller.
 * - `envioListingFirestore.ts` — the outcome write-back: the link handle (its
 *   ONE precondition `update`), the gRPC class readers (a lost precondition is
 *   9/5), the schemas (the document-id check) and the logger (its one WARNING).
 * - `escritaListing.ts` — the task rungs: the gRPC class reader, the region
 *   error class and the task-SDK helpers (the boundary's named failures), and
 *   the SP-API package (the PATCH's own failure classes and operation name).
 * - `produtorListing.ts` — the producer core: the task-SDK helpers (the
 *   transient naming, the held-name answer).
 */
const E_S_EM_LISTINGS: Readonly<Record<string, readonly string[]>> = {
  'listings/avaliacaoLoteVinculos.ts': [
    '../pedidos/vinculoProdutoAmazon',
    '@delfrance/data/admin/collections',
    '@delfrance/schemas',
  ],
  'listings/resolverVinculo.ts': [
    '../pedidos/vinculoProdutoAmazon',
    '@delfrance/data/admin/collections',
    '@delfrance/schemas',
    'firebase-admin/firestore',
  ],
  'listings/selecaoManual.ts': ['../core/valvulas', '@delfrance/data/admin/collections'],
  'listings/varreduraVinculos.ts': [
    '@delfrance/data/admin/collections',
    '@delfrance/data/admin/produtos',
    '@delfrance/schemas',
  ],
  'listings/leituraLoteListings.ts': ['../core/log', '@delfrance/integrations-amazon-sp-api'],
  'listings/envioListingFirestore.ts': [
    '../core/log',
    '@delfrance/data/admin/collections',
    '@delfrance/data/admin/grpcErrors',
    '@delfrance/schemas',
  ],
  'listings/escritaListing.ts': [
    '../core/filaTarefas',
    '@delfrance/core/region',
    '@delfrance/data/admin/grpcErrors',
    '@delfrance/integrations-amazon-sp-api',
  ],
  'listings/produtorListing.ts': ['../core/filaTarefas'],
};

/** The PURE shared listings modules, as files under `lib/amazon` (from {@link LISTINGS_PUROS}). */
const ARQUIVOS_LISTINGS_PUROS = LISTINGS_PUROS.map(
  (e) => `listings/${e.slice('../listings/'.length)}.ts`,
);

/**
 * Why `texto` cannot be a PURE listings module: each module it loads outside
 * the stock pure half's allow-list (a value import outside
 * {@link VALORES_PERMITIDOS_EM_ESTOQUE} and the pure siblings, a name of a
 * listed barrel outside {@link NOMES_PERMITIDOS_EM_ESTOQUE}, any import outside
 * those and {@link TIPOS_PERMITIDOS_EM_ESTOQUE}). Empty when it can.
 */
function foraDoPuroEmListings(texto: string): string[] {
  const irmaos = LISTINGS_PUROS.map((e) => `./${e.slice('../listings/'.length)}`);
  const fora: string[] = [];
  for (const espec of importacoesDeValor(texto)) {
    if (![...VALORES_PERMITIDOS_EM_ESTOQUE, ...irmaos].includes(espec)) fora.push(espec);
  }
  for (const [espec, permitidos] of Object.entries(NOMES_PERMITIDOS_EM_ESTOQUE)) {
    for (const n of nomesImportadosDe(texto, espec)) {
      if (!permitidos.includes(n)) fora.push(`${espec} { ${n} }`);
    }
  }
  for (const espec of especificadores(texto)) {
    if (
      ![...VALORES_PERMITIDOS_EM_ESTOQUE, ...irmaos, ...TIPOS_PERMITIDOS_EM_ESTOQUE].includes(espec)
    ) {
      fora.push(espec);
    }
  }
  return [...new Set(fora)];
}

describe('the step-12 patch path guards (12-e1)', () => {
  const listings = arquivosTs(join(RAIZ_LIB, 'listings')).filter((p) => !ehTeste(p));

  it('★ listings/ is Next-free, reads no process environment, never imports the @/ alias, and reaches nothing of estoque/', () => {
    expect(listings.map(rel).sort()).toEqual([
      'listings/anuncioAoVivo.ts',
      'listings/avaliacaoLoteVinculos.ts',
      'listings/constantesListing.ts',
      'listings/envioListing.ts',
      'listings/envioListingFirestore.ts',
      'listings/escritaListing.ts',
      'listings/fluxoListing.ts',
      'listings/gateListing.ts',
      'listings/leituraLoteListings.ts',
      'listings/listingsAmazon.ts',
      'listings/produtorListing.ts',
      'listings/resolverVinculo.ts',
      'listings/selecaoManual.ts',
      'listings/sondasVinculos.ts',
      'listings/varreduraVinculos.ts',
      'listings/vinculoListing.ts',
    ]);
    for (const arquivo of listings) {
      const texto = readFileSync(arquivo, 'utf8');
      expect(texto, rel(arquivo)).not.toMatch(/process\s*\.\s*env/);
      expect(/from 'next(\/[^']*)?'/.test(texto), rel(arquivo)).toBe(false);
      const especs = especificadores(texto);
      expect(
        especs.filter((e) => e.startsWith('@/')),
        rel(arquivo),
      ).toEqual([]);
      // A later listings flow (step 13) reuses this module: it carries no stock rule.
      expect(
        especs.filter((e) => IMPORTA_ESTOQUE.test(e)),
        rel(arquivo),
      ).toEqual([]);
    }
  });

  it('★ (13-b) the PURE shared modules of listings/ hold the stock pure half’s allow-list (VALORES/NOMES/TIPOS_PERMITIDOS_EM_ESTOQUE) and load, of listings/, only one another', () => {
    expect(listings.map(rel)).toEqual(expect.arrayContaining(ARQUIVOS_LISTINGS_PUROS));
    for (const arquivo of ARQUIVOS_LISTINGS_PUROS) {
      expect(foraDoPuroEmListings(readFileSync(join(RAIZ_LIB, arquivo), 'utf8')), arquivo).toEqual(
        [],
      );
    }
    // Anti-vacuity: the scan reads value imports — the verdict loads the flows'
    // set, the partition helpers load the conta ref forms.
    expect(
      importacoesDeValor(readFileSync(join(RAIZ_LIB, 'listings', 'vinculoListing.ts'), 'utf8')),
    ).toContain('./fluxoListing');
    expect(
      importacoesDeValor(readFileSync(join(RAIZ_LIB, 'listings', 'sondasVinculos.ts'), 'utf8')),
    ).toContain('@delfrance/data/admin/produtos');
  });

  it('the pure-listings scan refuses what it exists for, and nothing alike (near-misses)', () => {
    for (const [fonte, achado] of [
      // A Firestore reader of the order import, by value: I/O, never pure.
      [
        "import { lerDonosAmazon } from '../pedidos/vinculoProdutoAmazon';",
        '../pedidos/vinculoProdutoAmazon',
      ],
      // An I/O sibling, even by type only.
      ["import type { CampoListingAmazon } from './resolverVinculo';", './resolverVinculo'],
      [
        "import { produtoCollection } from '@delfrance/data/admin/collections';",
        '@delfrance/data/admin/collections',
      ],
      ["import { FieldPath } from 'firebase-admin/firestore';", 'firebase-admin/firestore'],
      [
        "import { resolverProdutoPorSku } from '@delfrance/data/admin/produtos';",
        '@delfrance/data/admin/produtos { resolverProdutoPorSku }',
      ],
    ] as const) {
      expect(foraDoPuroEmListings(fonte), fonte).toContain(achado);
    }
    // NEAR-MISS: the schemas, a pure sibling, the order import's resolution as
    // a TYPE and the conta ref forms are pure.
    expect(
      foraDoPuroEmListings(
        [
          "import { naoDocId } from '@delfrance/schemas';",
          "import { FLUXO_LISTING_AMAZON } from './fluxoListing';",
          "import type { ResolucaoVinculoAmazon } from '../pedidos/vinculoProdutoAmazon';",
          "import { contaRefForms } from '@delfrance/data/admin/produtos';",
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  it('★ (13-b) listings/ is partitioned: every production module is pure, on the I/O roster or the ONE listings caller — exactly one of them — and each I/O module loads EXACTLY its listed modules as values', () => {
    const chamador = CHAMADOR_DOS_LISTINGS.slice('lib/amazon/'.length);
    const arquivos = listings.map(rel);
    const classes = arquivos
      .map(
        (arquivo) =>
          [
            arquivo,
            [
              ARQUIVOS_LISTINGS_PUROS.includes(arquivo),
              arquivo in E_S_EM_LISTINGS,
              arquivo === chamador,
            ].filter(Boolean).length,
          ] as const,
      )
      .filter(([, n]) => n !== 1);
    expect(classes).toEqual([]);
    expect(Object.keys(E_S_EM_LISTINGS).filter((a) => !arquivos.includes(a))).toEqual([]);
    for (const arquivo of listings.filter((p) => rel(p) in E_S_EM_LISTINGS)) {
      const valores = [
        ...new Set(
          importacoesDeValor(readFileSync(arquivo, 'utf8')).filter((e) => !e.startsWith('./')),
        ),
      ].sort();
      expect(valores, rel(arquivo)).toEqual([...(E_S_EM_LISTINGS[rel(arquivo)] ?? [])].sort());
      // An I/O module could not pass as pure (the roster is no escape from that scan).
      expect(foraDoPuroEmListings(readFileSync(arquivo, 'utf8')), rel(arquivo)).not.toEqual([]);
    }
    // Anti-vacuity: the three classes are all inhabited.
    expect(arquivos).toContain(chamador);
    expect(Object.keys(E_S_EM_LISTINGS)).toContain('listings/resolverVinculo.ts');
  });

  it('★ (13-b) under listings/, ONLY the listed modules make a Firestore WRITE call — the outcome write-back’s one precondition update', () => {
    const escritas = Object.fromEntries(
      listings
        .map((p) => [rel(p), semComentarios(readFileSync(p, 'utf8'))] as const)
        .map(
          ([arquivo, codigo]) =>
            [arquivo, (codigo.match(ESCRITA_FIRESTORE_EM_FEEDS) ?? []).length] as const,
        )
        .filter(([, n]) => n !== 0),
    );
    expect(escritas).toEqual(ESCRITORES_EM_LISTINGS);
    // Anti-vacuity: that one write IS a precondition update of the flow's field.
    const escritor = semComentarios(
      readFileSync(join(RAIZ_LIB, 'listings', 'envioListingFirestore.ts'), 'utf8'),
    );
    expect(escritor).toMatch(/\.update\(patch, \{ lastUpdateTime: snap\.updateTime \}\)/);
    // NEAR-MISS: the scan does see a write in this folder's own handle shape.
    expect(
      'await produtoAmazonLinkCollection.docRef(db, { produtoId }, id).update(p);'.match(
        ESCRITA_FIRESTORE_EM_FEEDS,
      ),
    ).not.toBeNull();
  });

  it('★ (13-b) the App Hosting list holds EVERY I/O module of listings/ but the three it may reach — derived from E_S_EM_LISTINGS, never from itself', () => {
    // E_S_EM_LISTINGS is held to the folder by the partition pin above (a module
    // missing from it must pass the PURE allow-list, which no I/O module does),
    // so an entry dropped from the App Hosting list reds HERE, even while no
    // route reaches it yet. Three stay reachable on purpose: the manual
    // selection read, which only READS, for a route that only enqueues; the
    // producer core, which the stock producer a route enqueues through
    // binds; and the batched live read, for the editor's live read route.
    expect(Object.keys(E_S_EM_LISTINGS)).toEqual(expect.arrayContaining(LISTINGS_NO_APP_HOSTING));
    const esperado = Object.keys(E_S_EM_LISTINGS)
      .filter((arquivo) => !LISTINGS_NO_APP_HOSTING.includes(arquivo))
      .map((arquivo) => `lib/amazon/${arquivo}`)
      .sort();
    expect(esperado).toContain('lib/amazon/listings/resolverVinculo.ts');
    expect(esperado).toEqual(
      expect.arrayContaining([
        'lib/amazon/listings/varreduraVinculos.ts',
        'lib/amazon/listings/envioListingFirestore.ts',
        'lib/amazon/listings/escritaListing.ts',
      ]),
    );
    expect([...MODULOS_DE_LISTINGS_FORA_DO_APP_HOSTING].sort()).toEqual(esperado);
    for (const modulo of MODULOS_DE_LISTINGS_FORA_DO_APP_HOSTING) {
      expect(PROIBIDOS_NO_APP_HOSTING, modulo).toContain(modulo);
    }
  });

  it(
    '★ (13-b) the App Hosting union walk reaches NOTHING of the shared listings wiring but the three modules it may; the stock functions roots DO reach every one of that wiring',
    { timeout: 30_000 },
    () => {
      const fecho = fechoDeImportacoes(
        entradasDaUniaoDoAppHosting(),
        lerDoApp,
        resolverAliasDoApp(lerDoApp),
      );
      expect(violacoesDoAppHosting(fecho)).toEqual([]);
      for (const modulo of MODULOS_DE_LISTINGS_FORA_DO_APP_HOSTING) {
        expect(fecho.arquivos, modulo).not.toContain(modulo);
      }
      expect(fecho.arquivos).toEqual(
        expect.arrayContaining(LISTINGS_NO_APP_HOSTING.map((a) => `lib/amazon/${a}`)),
      );
      const fila = fechoDeImportacoes(
        ['functions/src/filaEstoque.ts', 'functions/src/filaLotes.ts'],
        lerDoApp,
      );
      expect(fila.arquivos).toEqual(
        expect.arrayContaining(MODULOS_DE_LISTINGS_FORA_DO_APP_HOSTING),
      );
    },
  );

  it('★ (13-b) a route importing any shared listings wiring is refused by the walk; NEAR-MISS: one importing the manual selection read, the producer core, the batched live read or the pure watermark passes', () => {
    const ROTA = 'app/api/marketplace/amazon/teste-listings/route.ts';
    const comRota =
      (alvo: string): LeitorDeFonte =>
      (caminho) =>
        caminho === ROTA
          ? `import { x } from '@/lib/amazon/listings/${alvo}';\nexport const y = x;\n`
          : lerDoApp(caminho);
    const caminhar = (alvo: string) => {
      const ler = comRota(alvo);
      return violacoesDoAppHosting(fechoDeImportacoes([ROTA], ler, resolverAliasDoApp(ler)));
    };
    for (const modulo of MODULOS_DE_LISTINGS_FORA_DO_APP_HOSTING) {
      const alvo = modulo.slice('lib/amazon/listings/'.length, -'.ts'.length);
      expect(caminhar(alvo), alvo).toContain(`reaches ${modulo}`);
    }
    // Anti-vacuity: the loop walked the new wiring too.
    expect(MODULOS_DE_LISTINGS_FORA_DO_APP_HOSTING).toEqual(
      expect.arrayContaining(['lib/amazon/listings/escritaListing.ts']),
    );
    expect(caminhar('selecaoManual')).toEqual([]);
    expect(caminhar('produtorListing')).toEqual([]);
    expect(caminhar('leituraLoteListings')).toEqual([]);
    expect(caminhar('envioListing')).toEqual([]);
  });

  // An app-wide parse: CI headroom, not a budget.
  it(
    `★ the package’s listings helpers have exactly ONE caller module under lib/amazon, app/, functions/src and scripts/: ${CHAMADOR_DOS_LISTINGS}`,
    { timeout: 30_000 },
    () => {
      const fontes = fontesDoChamadorDeSearchOrders();
      const nomeiam = fontes
        .filter((p) => nomeiaOsListings(readFileSync(p, 'utf8')))
        .map(relApp)
        .sort();
      expect(nomeiam.filter((p) => !NOMEIAM_LISTINGS_SEM_CHAMAR.includes(p))).toEqual([
        CHAMADOR_DOS_LISTINGS,
      ]);
      // Anti-vacuity: the scan sees every exempt mention, by name; the one caller
      // really calls every helper, and the exempt task rungs call none of them.
      expect(nomeiam).toEqual(expect.arrayContaining(NOMEIAM_LISTINGS_SEM_CHAMAR));
      const chamador = semComentarios(lerDoApp(CHAMADOR_DOS_LISTINGS) ?? '');
      expect(AJUDANTES_DOS_LISTINGS).toHaveLength(4);
      for (const ajudante of AJUDANTES_DOS_LISTINGS) {
        expect(chamador, ajudante).toMatch(new RegExp(`\\b${ajudante}\\s*\\(`));
      }
      const degraus = semComentarios(lerDoApp('lib/amazon/listings/escritaListing.ts') ?? '');
      expect(degraus).not.toMatch(new RegExp(`\\b(?:${AJUDANTES_DOS_LISTINGS.join('|')})\\b`));
      expect(degraus).toMatch(/\bOPERACAO_ENVIAR_LISTING\b/);
      expect(fontes.map(relApp)).toEqual(
        expect.arrayContaining(['functions/src/index.ts', 'scripts/sanitizar.ts']),
      );
    },
  );

  it('★ (step 13) every exported function of the package listings module is classified: the helpers EQUAL the async or client-taking ones, and every other one is listed pure', () => {
    const texto = readFileSync(
      join(RAIZ_REPO, ...MODULO_DOS_LISTINGS_NO_PACOTE.split('/')),
      'utf8',
    );
    const exportadas = funcoesExportadas(texto);
    expect([...exportadas.keys()].sort()).toEqual(
      [...AJUDANTES_DOS_LISTINGS, ...PUROS_DOS_LISTINGS].sort(),
    );
    expect(
      [...exportadas]
        .filter(([, f]) => f !== null && (f.assincrona || f.recebeCliente))
        .map(([nome]) => nome)
        .sort(),
    ).toEqual([...AJUDANTES_DOS_LISTINGS].sort());
    expect(AJUDANTES_DOS_LISTINGS.filter((nome) => PUROS_DOS_LISTINGS.includes(nome))).toEqual([]);
    // Every helper takes a client; no pure export does, and none is async.
    for (const nome of AJUDANTES_DOS_LISTINGS) {
      expect(exportadas.get(nome), nome).toMatchObject({ recebeCliente: true });
    }
    for (const nome of PUROS_DOS_LISTINGS) {
      expect(exportadas.get(nome), nome).toStrictEqual({ assincrona: false, recebeCliente: false });
    }
    expect(divergenciasDosAjudantes(texto)).toEqual({ faltam: [], sobram: [] });
    // Anti-vacuity: the module's private PATCH path exists, and is no export.
    expect(texto).toMatch(/\nasync function enviarPatchListing\(/);
    expect(exportadas.has('enviarPatchListing')).toBe(false);
  });

  it('★ the fail-closed pin: a fixture copy of the package module with ONE more exported function reds until it is classified, async or not, in each export form; NEAR-MISS: a private one, a type or a constant does not, nor a pure one once listed pure', () => {
    const real = readFileSync(join(RAIZ_REPO, ...MODULO_DOS_LISTINGS_NO_PACOTE.split('/')), 'utf8');
    const com = (extra: string) => `${real}\n${extra}\n`;
    for (const extra of [
      'export async function enviarNovoAmazon(): Promise<void> {}',
      'export const enviarNovoAmazon = async (): Promise<void> => {};',
      'export const enviarNovoAmazon = async function (): Promise<void> {};',
      'async function enviarLocal(): Promise<void> {}\nexport { enviarLocal as enviarNovoAmazon };',
      // Not async: a plain function handing back the client's own promise.
      'export function enviarNovoAmazon(escritor: SpApiEscritaClient): Promise<unknown> { return escritor.patch({} as never); }',
      'export const enviarNovoAmazon = (escritor: SpApiEscritaClient) => escritor.patch({} as never);',
      'export const enviarNovoAmazon = ((e: SpApiEscritaClient) => e.patch({} as never)) as (e: SpApiEscritaClient) => Promise<unknown>;',
      'function enviarLocal(e: SpApiEscritaClient) { return e.patch({} as never); }\nexport { enviarLocal as enviarNovoAmazon };',
      'const enviarLocal = (e: SpApiEscritaClient) => e.patch({} as never);\nexport { enviarLocal as enviarNovoAmazon };',
      // Nothing about it says helper, and it still reds: only the list says pure.
      'export function enviarNovoAmazon(): Promise<void> { return Promise.resolve(); }',
      // A re-export from another module cannot be seen into.
      "export { lerFeedAmazon as enviarNovoAmazon } from './feeds';",
    ]) {
      expect(divergenciasDosAjudantes(com(extra)), extra).toEqual({
        faltam: ['enviarNovoAmazon'],
        sobram: [],
      });
    }
    expect(divergenciasDosAjudantes(com("export * from './feeds';"))).toEqual({
      faltam: ['*'],
      sobram: [],
    });
    for (const padrao of [
      'export default function (e: SpApiEscritaClient) { return e.patch({} as never); }',
      'export default async () => {};',
      'function enviarLocal(e: SpApiEscritaClient) { return e.patch({} as never); }\nexport default enviarLocal;',
    ]) {
      expect(divergenciasDosAjudantes(com(padrao)), padrao).toEqual({
        faltam: ['default'],
        sobram: [],
      });
    }
    // Listed as pure is not enough for a function that is async or takes a client.
    const comoPuro = [...PUROS_DOS_LISTINGS, 'enviarNovoAmazon'];
    for (const extra of [
      'export async function enviarNovoAmazon(): Promise<void> {}',
      'export function enviarNovoAmazon(escritor: SpApiEscritaClient): Promise<unknown> { return escritor.patch({} as never); }',
      'export function enviarNovoAmazon(leitor: SpApiLeituraClient): Promise<unknown> { return leitor.get({} as never); }',
      // An overload's signatures are one function: the client in any of them counts.
      'export function enviarNovoAmazon(e: SpApiEscritaClient): unknown;\nexport function enviarNovoAmazon(e: unknown): unknown { return e; }',
    ]) {
      expect(divergenciasDosAjudantes(com(extra), AJUDANTES_DOS_LISTINGS, comoPuro), extra).toEqual(
        { faltam: ['enviarNovoAmazon'], sobram: [] },
      );
    }
    // A listed name the module no longer exports, helper or pure, is stale.
    const semOferta = real.replace(
      'export async function enviarOfertaAmazon(',
      'async function enviarOfertaAmazon(',
    );
    expect(semOferta).not.toBe(real);
    expect(divergenciasDosAjudantes(semOferta)).toEqual({
      faltam: [],
      sobram: ['enviarOfertaAmazon'],
    });
    const semLeitor = real.replace(
      'export function ofertaDoListingAmazon(',
      'function ofertaDoListingAmazon(',
    );
    expect(semLeitor).not.toBe(real);
    expect(divergenciasDosAjudantes(semLeitor)).toEqual({
      faltam: [],
      sobram: ['ofertaDoListingAmazon'],
    });
    // A name the list holds but the call scan misses is a gap too.
    const scanSemOferta = (texto: string) =>
      nomeiaOsListings(texto) && !texto.includes('enviarOfertaAmazon');
    expect(
      divergenciasDosAjudantes(real, AJUDANTES_DOS_LISTINGS, PUROS_DOS_LISTINGS, scanSemOferta),
    ).toEqual({ faltam: ['enviarOfertaAmazon'], sobram: [] });
    for (const quase of [
      'async function enviarPrivadoAmazon(): Promise<void> {}',
      'function enviarPrivadoAmazon(e: SpApiEscritaClient) { return e.patch({} as never); }',
      'export type EnviarNovoAmazon = (e: SpApiEscritaClient) => Promise<unknown>;',
      'export const MONTAR_NOVO_AMAZON = 1;',
    ]) {
      expect(divergenciasDosAjudantes(com(quase)), quase).toEqual({ faltam: [], sobram: [] });
    }
    for (const puro of [
      'export function montarNovoAmazon(): number { return 1; }',
      'export const montarNovoAmazon = (): number => 1;',
    ]) {
      expect(divergenciasDosAjudantes(com(puro)), puro).toEqual({
        faltam: ['montarNovoAmazon'],
        sobram: [],
      });
      expect(
        divergenciasDosAjudantes(com(puro), AJUDANTES_DOS_LISTINGS, [
          ...PUROS_DOS_LISTINGS,
          'montarNovoAmazon',
        ]),
        puro,
      ).toEqual({ faltam: [], sobram: [] });
    }
  });

  it('the listings scan finds every call shape, and nothing alike (near-misses)', () => {
    for (const fonte of [
      'await lerListingAmazon(cliente, entrada);',
      'const r = await buscarListingsAmazon(contexto.cliente, entrada);',
      'await enviarDisponibilidadeAmazon(escritor, entrada);',
      'await enviarOfertaAmazon(escritor, entrada);',
      'cliente.get({ operacao: OPERACAO_LER_LISTING, caminho: c, schema });',
      "escritor.patch({ operacao: 'patchListingsItem', caminho: c, corpo });",
      'const c = `/listings/2021-08-01/items/${sellerId}`;',
      'const s = envioListingAmazonSchema.parse(x);',
      "import { lerListingAmazon as ler } from '@delfrance/integrations-amazon-sp-api';",
    ]) {
      expect(nomeiaOsListings(fonte), fonte).toBe(true);
    }
    for (const fonte of [
      '// lerListingAmazon(cliente, entrada)',
      '/** the ONE `patchListingsItem` of a run */ const y = 1;',
      'await lerListingNaAmazon(contexto, entrada);',
      'await enviarDisponibilidadeNaAmazon(escritor, entrada);',
      'await enviarOfertaNaAmazon(escritor, entrada);',
      // The package's pure builders and its offer reader call nothing.
      'const p = patchDisponibilidadeAmazon(3); const q = patchOfertaAmazon(f);',
      'const o = ofertaDoListingAmazon(listing.attributes, agoraMs);',
      "const metodos = { getListingsItem: ['GET', 'PATCH'] };",
      "const nome = 'getListingsItems';",
      'const l: ListingAmazon = x;',
      'const v = skuTemCaminhoAmazon(sku);',
    ]) {
      expect(nomeiaOsListings(fonte), fonte).toBe(false);
    }
  });

  it(
    '★ the App Hosting union walk reaches NOTHING of the stock wiring — no task, no link read, no family read, no write-back; type edges and the @/ alias walked',
    { timeout: 30_000 },
    () => {
      const fecho = fechoDeImportacoes(
        entradasDaUniaoDoAppHosting(),
        lerDoApp,
        resolverAliasDoApp(lerDoApp),
      );
      expect(violacoesDoAppHosting(fecho)).toEqual([]);
      for (const modulo of MODULOS_DE_ESTOQUE_FORA_DO_APP_HOSTING) {
        expect(PROIBIDOS_NO_APP_HOSTING, modulo).toContain(modulo);
        expect(fecho.arquivos, modulo).not.toContain(modulo);
      }
      // …and the stock functions roots DO reach every one of them, so the list is
      // not vacuous: a bundle importing the queue's body, or the tick's, would
      // fail. The batch evaluator, the reconcile, the stock feed provider and,
      // through it, the recovery delta are reached through the jobs root (PR 12-f).
      const fila = fechoDeImportacoes(
        [
          'functions/src/filaEstoque.ts',
          'functions/src/sweepEstoque.ts',
          'functions/src/filaLotes.ts',
        ],
        lerDoApp,
      );
      expect(fila.arquivos).toEqual(expect.arrayContaining(MODULOS_DE_ESTOQUE_FORA_DO_APP_HOSTING));
      expect(violacoesDoAppHosting(fila)).toEqual(
        expect.arrayContaining(MODULOS_DE_ESTOQUE_FORA_DO_APP_HOSTING.map((m) => `reaches ${m}`)),
      );
    },
  );

  it('★ the App Hosting list holds EVERY I/O module of estoque/ but the producer and the manual push’s body — derived from E_S_EM_ESTOQUE, never from itself', () => {
    // E_S_EM_ESTOQUE is held to the folder by the purity pins above (a module
    // missing from it must pass the PURE allow-list, which no I/O module does),
    // so an entry dropped from the App Hosting list reds HERE, even while no
    // route reaches it yet. Two stay reachable on purpose: the producer (a
    // route may ENQUEUE a task; the payload contract is pure) and, since PR
    // 12-g, the manual push route's own body, which only READS and enqueues
    // through that producer.
    const naAppHosting = ['estoque/produtorEstoque.ts', ARQUIVO_ENVIO_MANUAL_ESTOQUE];
    const esperado = Object.keys(E_S_EM_ESTOQUE)
      .filter((arquivo) => !naAppHosting.includes(arquivo))
      .map((arquivo) => `lib/amazon/${arquivo}`)
      .sort();
    expect(esperado).toContain('lib/amazon/estoque/processarEstoque.ts');
    expect(Object.keys(E_S_EM_ESTOQUE)).toEqual(expect.arrayContaining(naAppHosting));
    expect([...MODULOS_DE_ESTOQUE_FORA_DO_APP_HOSTING].sort()).toEqual(esperado);
  });

  it(
    '★ (12-g) the manual push route reaches the stock PRODUCER, its payload and its own body — never the task, the engine, the tick, the reconcile, the recovery delta or the feed provider; type edges and the @/ alias walked',
    { timeout: 30_000 },
    () => {
      const fecho = fechoDeImportacoes(
        [ROTA_ENVIO_MANUAL_ESTOQUE],
        lerDoApp,
        resolverAliasDoApp(lerDoApp),
      );
      expect(violacoesDoAppHosting(fecho)).toEqual([]);
      // It is on the union walk, not the label route's own.
      expect(entradasDaUniaoDoAppHosting()).toContain(ROTA_ENVIO_MANUAL_ESTOQUE);
      // Anti-vacuity: the walk entered the body, the producer, the payload and
      // the App Hosting root that binds the producer…
      expect(fecho.arquivos).toEqual(
        expect.arrayContaining([
          ROTA_ENVIO_MANUAL_ESTOQUE,
          `lib/amazon/${ARQUIVO_ENVIO_MANUAL_ESTOQUE}`,
          'lib/amazon/estoque/produtorEstoque.ts',
          'lib/amazon/estoque/tarefaEstoque.ts',
          ARQUIVO_RAIZ_DA_FILA,
        ]),
      );
      // …and reached none of the stock wiring, nor the engine, nor any feed
      // handler (both already in the shared list, named here so a change to the
      // list cannot silently drop them for this route).
      for (const proibido of [
        'lib/amazon/estoque/processarEstoque.ts',
        'lib/amazon/estoque/sincronizacaoEstoque.ts',
        'lib/amazon/estoque/reconciliacaoEstoque.ts',
        'lib/amazon/estoque/deltaEstoque.ts',
        'lib/amazon/estoque/provedorLoteEstoque.ts',
        'lib/amazon/estoque/familiaEstoqueFirestore.ts',
        'lib/amazon/feeds/enviarFeed.ts',
        MOTOR_DE_ESCRITA,
      ]) {
        expect(PROIBIDOS_NO_APP_HOSTING, proibido).toContain(proibido);
        expect(fecho.arquivos, proibido).not.toContain(proibido);
      }
      // No file it reaches names the SP-API write client, or calls the listings or
      // feed helpers (the redactor only NAMES their operations, as exempted above).
      expect(fecho.arquivos.filter((a) => nomeiaClienteDeEscrita(lerDoApp(a) ?? ''))).toEqual([]);
      expect(
        fecho.arquivos
          .filter((a) => nomeiaOsListings(lerDoApp(a) ?? ''))
          .filter((a) => !NOMEIAM_LISTINGS_SEM_CHAMAR.includes(a)),
      ).toEqual([]);
      expect(
        fecho.arquivos
          .filter((a) => nomeiaOsFeeds(lerDoApp(a) ?? ''))
          .filter((a) => !NOMEIAM_FEEDS_SEM_CHAMAR.includes(a)),
      ).toEqual([]);
    },
  );
});

/** The tick (step 12, PR 12-e2), relative to `lib/amazon`. */
const ARQUIVO_DO_TICK_ESTOQUE = 'estoque/sincronizacaoEstoque.ts';

describe('the step-12 tick guards (12-e2)', () => {
  const estoque = arquivosTs(join(RAIZ_LIB, 'estoque')).filter((p) => !ehTeste(p));
  const codigo = (p: string) => semComentarios(readFileSync(p, 'utf8'));

  it('★ the tick’s own write calls are all on its sync document (its aviso goes through avisos.ts): the handle is the tick’s alone under estoque/, its three write calls are on the ONE ref it binds from that handle, and the conta is only read', () => {
    // Under estoque/, the sync document's handle is named by the tick alone.
    const nomeiam = estoque
      .filter((p) => /\bsincronizacaoEstoqueAmazonCollection\b/.test(codigo(p)))
      .map(rel);
    expect(nomeiam).toEqual([ARQUIVO_DO_TICK_ESTOQUE]);
    const fonte = readFileSync(join(RAIZ_LIB, ARQUIVO_DO_TICK_ESTOQUE), 'utf8');
    const tick = semComentarios(fonte);
    // Every write call the write scan counts in the tick is a `ref.` call…
    const escritas = tick.match(ESCRITA_FIRESTORE_EM_FEEDS) ?? [];
    expect(escritas).toHaveLength(ESCRITORES_EM_ESTOQUE[ARQUIVO_DO_TICK_ESTOQUE] ?? -1);
    expect(tick.match(/\bref\s*\.\s*(?:create|update)\s*\(/g) ?? []).toHaveLength(escritas.length);
    // …`ref` is bound ONCE, from the sync document's handle, and every helper
    // that writes receives that binding as its first argument.
    expect(tick.match(/\b(?:const|let|var)\s+ref\b[^;]*;/g) ?? []).toEqual([
      expect.stringMatching(/^const ref = sincronizacaoEstoqueAmazonCollection\.docRef\(/),
    ]);
    const chamadas = tick.match(/\b(?:tomarLease|aplicarFinal|escreverFinal)\s*\([^,)]*/g) ?? [];
    expect(chamadas.length).toBeGreaterThanOrEqual(6);
    for (const chamada of chamadas) expect(chamada, chamada).toMatch(/\(ref(?::|$)/);
    // The tick's collection handles are the conta's and the sync document's;
    // every use of the conta's is a by-id READ.
    expect(nomesImportadosDe(fonte, '@delfrance/data/admin/collections').sort()).toEqual([
      'integracaoCollection',
      'sincronizacaoEstoqueAmazonCollection',
    ]);
    // (The printer quotes the import's specifier with double quotes.)
    const conta = tick.match(/\bintegracaoCollection\b[^;]*/g) ?? [];
    const importacao = (u: string) =>
      /\bfrom\s+["']@delfrance\/data\/admin\/collections["']$/.test(u);
    expect(conta.filter(importacao)).toHaveLength(1);
    const usos = conta.filter((u) => !importacao(u));
    expect(usos.length).toBeGreaterThanOrEqual(1);
    for (const uso of usos) {
      expect(uso, uso).toMatch(/^integracaoCollection\.docRef\([^()]*\)\.get\(\)$/);
    }
  });

  // An app-wide walk: CI headroom, not a budget. (Widened in step 9b from `estoque/` and
  // `listings/` to the whole app; the raw-text prefilter parses only the files that hold the
  // name.)
  it(
    '★ only the anchor binding names the produto’s integracoesComProduto, exactly once, across every production file of the app (since step 13 the stock link readers and the manual selection live in listings/): a SKU is found through the link partition, never through that denormalised list',
    { timeout: 30_000 },
    () => {
      const fontes = fontesDeTodoOApp();
      const candidatos = fontes.filter((p) =>
        readFileSync(p, 'utf8').includes('integracoesComProduto'),
      );
      const nomeiam = candidatos
        .filter((p) => /\bintegracoesComProduto\b/.test(codigo(p)))
        .map(relApp)
        .sort();
      expect(
        nomeiam,
        'only the anchor binding names the produto’s anchor; a step that needs it elsewhere ' +
          'revisits this pin in its own plan',
      ).toEqual([BINDING_DA_ANCORA]);
      // Exactly ONCE in the binding's code: its `CAMPO_ANCORA`, the field's one spelling.
      const binding = codigo(join(RAIZ_APP, BINDING_DA_ANCORA));
      expect(binding.match(/\bintegracoesComProduto\b/g)).toHaveLength(1);
      expect(binding).toMatch(
        /\bconst\s+CAMPO_ANCORA\s*=\s*["']integracoesComProduto["']\s+as\s+const\b/,
      );
      // Anti-vacuity of the scan: it read the App Hosting files outside `lib/amazon`, the
      // functions codebase and the scripts; and the prefilter kept the binding and the
      // trigger, whose import specifier holds the name as a PREFIX only.
      expect(fontes.map(relApp)).toEqual(
        expect.arrayContaining([
          ...FORA_DE_LIB_AMAZON,
          'functions/src/index.ts',
          'scripts/sanitizar.ts',
        ]),
      );
      expect(candidatos.map(relApp)).toEqual(
        expect.arrayContaining([BINDING_DA_ANCORA, 'functions/src/onProdutoAmazonLinkChanged.ts']),
      );
      // Anti-vacuity: the field is real (the produto schema declares it), and the window reader
      // and the shared manual selection do list a link partition through its handle.
      const produto = readFileSync(
        join(RAIZ_REPO, 'packages', 'schemas', 'src', 'produto', 'collection', 'produto.ts'),
        'utf8',
      );
      expect(semComentarios(produto)).toMatch(/\bintegracoesComProduto\s*:/);
      const descoberta = codigo(join(RAIZ_LIB, 'estoque', 'descobertaFirestore.ts'));
      expect(descoberta).toMatch(/\bprodutoAmazonLinkCollection\s*\.\s*ref\s*\(/);
      const selecao = codigo(join(RAIZ_LIB, 'listings', 'selecaoManual.ts'));
      expect(selecao).toMatch(/\bprodutoAmazonLinkCollection\s*\.\s*ref\s*\(/);
    },
  );

  // An app-wide parse (8.2 s on a CI runner, #2157): CI headroom, not a budget.
  it(
    '★ a conta’s depósito has ONE parse: depositoIdDaContaEstoqueAmazon and its storable filter are declared in familiaEstoque.ts alone, and every production READ of a depositoOuterRef is the parse’s sole argument',
    { timeout: 30_000 },
    () => {
      const PARSE_UNICO = 'lib/amazon/estoque/familiaEstoque.ts';
      const producao = fontesDeProducaoDoApp().filter(
        (p) => !relApp(p).startsWith('lib/amazon/testing/'),
      );
      for (const declaracao of [
        /\b(?:function|const|let|var)\s+depositoIdDaContaEstoqueAmazon\b/,
        /\b(?:function|const|let|var)\s+depositoIdGravavelDaContaEstoqueAmazon\b/,
      ]) {
        expect(
          producao.filter((p) => declaracao.test(codigo(p))).map(relApp),
          declaracao.source,
        ).toEqual([PARSE_UNICO]);
      }
      // A READ of the field — a member access (`x.depositoOuterRef`,
      // `x?.depositoOuterRef`, `x['depositoOuterRef']`) or a destructuring —
      // outside the parse's own module (whose other read is an estoque ROW's
      // ref) is only ever the parse's sole argument: a second parse (a copy, a
      // split, a regex, a raw comparison of two refs) would read it bare. A
      // stored ref read back off a stock document goes through the same parse,
      // which takes either form. An object-literal KEY and a quoted field name
      // are not reads: a stock document that stores its own `depositoOuterRef`
      // (written from the parse's id) names the field so.
      const leitura =
        /(?:\?\.|\.)\s*depositoOuterRef\b|\[\s*(['"`])depositoOuterRef\1\s*\]|\b(?:const|let|var)\s*\{[^}]*\bdepositoOuterRef\b[^}]*\}\s*=/g;
      const lidas = (texto: string) => (texto.match(leitura) ?? []).length;
      // The scope, pinned on samples: reads count, a key and a quoted name do not.
      expect(lidas('conta.depositoOuterRef === bloco.depositoOuterRef')).toBe(2);
      expect(lidas("conta?.depositoOuterRef ?? conta['depositoOuterRef']")).toBe(2);
      expect(lidas('const { depositoOuterRef } = conta;')).toBe(1);
      expect(lidas("const doc = { depositoOuterRef: ref }; q.select('depositoOuterRef');")).toBe(0);
      const chamada =
        /\bdepositoId(?:Gravavel)?DaContaEstoqueAmazon\(\s*[\w.?]+\.depositoOuterRef\s*\)/g;
      const leem: string[] = [];
      for (const p of producao) {
        if (relApp(p) === PARSE_UNICO) continue;
        const texto = codigo(p);
        const pelaChamada = texto.match(chamada) ?? [];
        expect(lidas(texto), relApp(p)).toBe(pelaChamada.length);
        if (pelaChamada.length > 0) leem.push(relApp(p));
      }
      // Anti-vacuity: the patch task (P2), the tick (T3), the reconcile (its
      // claim, its page, its sends), the drift blocks' reader, the stock feed
      // provider (a send's depósito checks, a recovery's window) and (PR 12-g)
      // the manual push's conta gate all read it so.
      expect(leem.sort()).toEqual([
        'lib/amazon/estoque/divergenciasFirestore.ts',
        'lib/amazon/estoque/envioManualEstoque.ts',
        'lib/amazon/estoque/processarEstoque.ts',
        'lib/amazon/estoque/provedorLoteEstoque.ts',
        'lib/amazon/estoque/reconciliacaoEstoque.ts',
        'lib/amazon/estoque/sincronizacaoEstoque.ts',
      ]);
    },
  );
});

/** The daily reconcile and its drift blocks (step 12, PR 12-f), relative to `lib/amazon`. */
const ARQUIVO_DA_RECONCILIACAO_ESTOQUE = 'estoque/reconciliacaoEstoque.ts';
const ARQUIVO_DOS_BLOCOS_ESTOQUE = 'estoque/divergenciasFirestore.ts';

/** The drift handle's uses the block module may make: a by-id ref (the `getAll`) and the overwrite. */
const USO_DO_HANDLE_DOS_BLOCOS = /^divergenciaEstoqueAmazonCollection\.(?:docRef|set)\($/;

describe('the step-12 reconcile guards (12-f)', () => {
  const codigo = (p: string) => semComentarios(readFileSync(p, 'utf8'));
  /** Every use of the drift handle in `texto`, each cut at its call's opening parenthesis. */
  const usosDosBlocos = (texto: string) =>
    texto.match(/\bdivergenciaEstoqueAmazonCollection\b\s*(?:\.\s*\w+\s*\(|[^.\s])/g) ?? [];

  // An app-wide parse: CI headroom, not a budget.
  it(
    '★ each reconcile document has ONE writer across the app: the run’s and the request’s handles are named by the reconcile alone, the drift handle by the block module alone',
    { timeout: 30_000 },
    () => {
      const producao = fontesDeProducaoDoApp();
      const nomeiam = (re: RegExp) =>
        producao
          .filter((p) => re.test(codigo(p)))
          .map(relApp)
          .sort();
      const reconciliacao = `lib/amazon/${ARQUIVO_DA_RECONCILIACAO_ESTOQUE}`;
      expect(nomeiam(/\breconciliacaoEstoqueAmazonCollection\b/)).toEqual([reconciliacao]);
      expect(nomeiam(/\bpedidoReconciliacaoEstoqueAmazonCollection\b/)).toEqual([reconciliacao]);
      expect(nomeiam(/\bdivergenciaEstoqueAmazonCollection\b/)).toEqual([
        `lib/amazon/${ARQUIVO_DOS_BLOCOS_ESTOQUE}`,
      ]);
      // Anti-vacuity: both modules really import those handles from the shared barrel.
      const rec = readFileSync(join(RAIZ_LIB, ARQUIVO_DA_RECONCILIACAO_ESTOQUE), 'utf8');
      expect(nomesImportadosDe(rec, '@delfrance/data/admin/collections')).toEqual(
        expect.arrayContaining([
          'reconciliacaoEstoqueAmazonCollection',
          'pedidoReconciliacaoEstoqueAmazonCollection',
        ]),
      );
      const blocos = readFileSync(join(RAIZ_LIB, ARQUIVO_DOS_BLOCOS_ESTOQUE), 'utf8');
      expect(nomesImportadosDe(blocos, '@delfrance/data/admin/collections')).toEqual([
        'divergenciaEstoqueAmazonCollection',
      ]);
    },
  );

  it('★ the reconcile’s two write calls are its ONE helper’s create and update(…, { lastUpdateTime }) (tier 1); the blocks’ one write is the handle’s set (an overwrite, never a create), and the blocks are read by id in a getAll, never queried', () => {
    const rec = codigo(join(RAIZ_LIB, ARQUIVO_DA_RECONCILIACAO_ESTOQUE));
    const escritas = rec.match(ESCRITA_FIRESTORE_EM_FEEDS) ?? [];
    expect(escritas).toHaveLength(ESCRITORES_EM_ESTOQUE[ARQUIVO_DA_RECONCILIACAO_ESTOQUE] ?? -1);
    expect(rec.match(/\bref\s*\.\s*create\s*\(/g) ?? []).toHaveLength(1);
    expect(rec.match(/\bref\s*\.\s*update\s*\([^()]*\{\s*lastUpdateTime\s*:/g) ?? []).toHaveLength(
      1,
    );
    // Both inside the ONE helper every write of the run and of the request goes through.
    const helper = rec.match(/\basync function gravarComPrecondicao\b[\s\S]*?\n}/)?.[0] ?? '';
    expect(helper.match(ESCRITA_FIRESTORE_EM_FEEDS) ?? []).toHaveLength(escritas.length);

    const blocos = codigo(join(RAIZ_LIB, ARQUIVO_DOS_BLOCOS_ESTOQUE));
    expect(blocos.match(ESCRITA_FIRESTORE_EM_FEEDS) ?? []).toEqual([
      expect.stringMatching(/^divergenciaEstoqueAmazonCollection\s*\.\s*set\s*\($/),
    ]);
    expect(ESCRITORES_EM_ESTOQUE[ARQUIVO_DOS_BLOCOS_ESTOQUE]).toBe(1);
    // Every use of the handle (the import aside) is a by-id ref or the overwrite.
    const usos = usosDosBlocos(blocos).filter((u) => !u.endsWith('}'));
    expect(usos.length).toBeGreaterThanOrEqual(2);
    for (const uso of usos) expect(uso.replace(/\s+/g, ''), uso).toMatch(USO_DO_HANDLE_DOS_BLOCOS);
    expect(blocos).toMatch(/\bdb\s*\.\s*getAll\s*\(/);
    expect(blocos).not.toMatch(/\.\s*(?:where|orderBy|startAt|startAfter|endAt|limit)\s*\(/);
  });

  it('(12-f) the drift-handle scan flags a create, a query and a merge, and nothing alike (near-misses)', () => {
    const fora = (texto: string) =>
      usosDosBlocos(texto)
        .filter((u) => !u.endsWith('}'))
        .map((u) => u.replace(/\s+/g, ''))
        .filter((u) => !USO_DO_HANDLE_DOS_BLOCOS.test(u));
    for (const proibido of [
      'divergenciaEstoqueAmazonCollection.ref(db, { contaId }).where("execucaoId", "==", x);',
      'divergenciaEstoqueAmazonCollection.merge(db, { contaId }, id, {});',
      'divergenciaEstoqueAmazonCollection.add(db, { contaId }, {});',
      'const h = divergenciaEstoqueAmazonCollection;',
    ]) {
      expect(fora(proibido), proibido).toHaveLength(1);
    }
    for (const permitido of [
      'await divergenciaEstoqueAmazonCollection.set(db, { contaId }, id, {});',
      'divergenciaEstoqueAmazonCollection .docRef(db, { contaId }, id)',
      'import { divergenciaEstoqueAmazonCollection } from "@delfrance/data/admin/collections";',
    ]) {
      expect(fora(permitido), permitido).toEqual([]);
    }
    // A create through the by-id ref is a write the scan counts, never the set.
    const criado = 'await divergenciaEstoqueAmazonCollection.docRef(db, p, id).create(b);';
    expect(criado.match(ESCRITA_FIRESTORE_EM_FEEDS)).toEqual(['.create(']);
  });
});

/* ------------------------- step 13 (PR 13-c): the price core ------------------------- */

/**
 * (step 13, PR 13-c) What a PURE production file under `preco/`
 * ({@link PRECO_PUROS}) may load AS A VALUE: its siblings, the schemas, the
 * SP-API package (constants, the pure builders and the offer reader; no
 * client), the money helpers (the centavo), `zod` (the payloads), the task
 * names' digest, the LIGHT valve module, the jobs-queue contract (its version
 * and the batch caps) and the PURE shared listings modules. No Firestore
 * handle, no context, no logger, no producer and nothing of `estoque/`. Since
 * PR 13-d the task and its producer are the I/O half ({@link E_S_EM_PRECO}).
 */
const VALORES_PERMITIDOS_EM_PRECO = [
  '@delfrance/schemas',
  '@delfrance/integrations-amazon-sp-api',
  '@delfrance/core/money',
  'zod',
  '@delfrance/data/admin',
  '../core/valvulas',
  '../feeds/tarefaLote',
  ...LISTINGS_PUROS,
];

/** The `@delfrance/data` barrel exports Firestore readers too: only the digest may come from it. */
const NOMES_PERMITIDOS_EM_PRECO: Readonly<Record<string, readonly string[]>> = {
  '@delfrance/data/admin': ['sha256Hex'],
};

/**
 * The modules a source loads by a CALL or an import-equals — `require(…)`,
 * `import(…)` (a template or a computed argument included: `<dinamico>`),
 * `import x = require(…)` — read off the AST. A pure module needs none, and
 * their bindings cannot be name-checked.
 */
function importacoesPorChamada(texto: string): string[] {
  const fonte = ts.createSourceFile('x.ts', texto, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const saida: string[] = [];
  const visitar = (no: ts.Node): void => {
    if (ts.isImportEqualsDeclaration(no) && ts.isExternalModuleReference(no.moduleReference)) {
      const alvo = no.moduleReference.expression;
      saida.push(ts.isStringLiteralLike(alvo) ? alvo.text : '<dinamico>');
    } else if (
      ts.isCallExpression(no) &&
      (no.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(no.expression) && no.expression.text === 'require'))
    ) {
      const alvo = no.arguments[0];
      saida.push(alvo !== undefined && ts.isStringLiteralLike(alvo) ? alvo.text : '<dinamico>');
    }
    ts.forEachChild(no, visitar);
  };
  visitar(fonte);
  return saida;
}

/**
 * Why `texto` cannot be a module of `preco/`: each import outside the
 * allow-list (by type too; a value import read off the AST, so a template or
 * computed `import(…)` and a `require` are seen, a computed one as
 * `<dinamico>`), any import by a call (even of an allowed module), and a name
 * of a listed barrel outside its list. Empty when it can.
 */
function foraDoPuroEmPreco(texto: string): string[] {
  const fora: string[] = [];
  for (const espec of [...importacoesDeValor(texto), ...especificadores(texto)]) {
    if (!espec.startsWith('./') && !VALORES_PERMITIDOS_EM_PRECO.includes(espec)) fora.push(espec);
  }
  for (const espec of importacoesPorChamada(texto)) fora.push(`<chamada> ${espec}`);
  for (const [espec, permitidos] of Object.entries(NOMES_PERMITIDOS_EM_PRECO)) {
    for (const n of nomesImportadosDe(texto, espec)) {
      if (!permitidos.includes(n)) fora.push(`${espec} { ${n} }`);
    }
  }
  return [...new Set(fora)];
}

/**
 * A raw comparison of a price field (`.base`, `.minimo`, `.maximo`, and the
 * plan's reference price `.referencia`) in
 * comment-free code, on either side of the operator: only `preco/planoPreco.ts`
 * may compare prices (through the fold and the centavo). A comparison with
 * `null` or `undefined` is a presence check, not a price comparison; `=>` is
 * no operator.
 */
const COMPARACAO_DE_PRECO =
  /\.(?:base|minimo|maximo|referencia)\b\)*\s*(?:===|!==|==(?!=)|!=(?!=)|<=|>=|<(?!=)|>(?!=))(?!\s*(?:null|undefined)\b)|(?<!\b(?:null|undefined)\s*)(?:===|!==|==(?!=)|!=(?!=)|<=|>=|[^=<>\s-]\s*<(?!=)|[^=<>\s-]\s*>(?!=))[\s(]*[A-Za-z_$][\w$.?]*\.(?:base|minimo|maximo|referencia)\b/;

/**
 * (step 13, PR 13-c; PR 13-d) Every production file OUTSIDE `preco/` that
 * imports it, with what. PR 13-c had none; PR 13-d wires the price task onto
 * the jobs queue, and nothing else: the dispatcher parses the payload contract
 * (the queue's whole union), the jobs root binds the task, and the stock root
 * binds the producer onto the jobs queue's path. PR 13-e adds the run's page
 * to the jobs root and the page producer to the stock root. PR 13-f fills the
 * seam's price row (the provider's factory, the price producer's type for the
 * root) and binds the daily price step into the daily root. PR 13-g adds the
 * four price routes (their bodies) and the App Hosting root (the price task's
 * producer and the run's page producer).
 */
const IMPORTADORES_DE_PRECO: Readonly<Record<string, readonly string[]>> = {
  'app/api/marketplace/amazon/atualizar-precos/cancelar/route.ts': [
    '@/lib/amazon/preco/envioManualPreco',
  ],
  'app/api/marketplace/amazon/atualizar-precos/route.ts': ['@/lib/amazon/preco/envioManualPreco'],
  'app/api/marketplace/amazon/atualizar-precos/status/route.ts': [
    '@/lib/amazon/preco/envioManualPreco',
  ],
  'app/api/marketplace/amazon/enviar-precos/route.ts': ['@/lib/amazon/preco/envioManualPreco'],
  'functions/src/agendadorEstoque.ts': [
    '../../lib/amazon/preco/inicioExecucaoPreco',
    '../../lib/amazon/preco/produtorPreco',
    '../../lib/amazon/preco/tarefaPreco',
  ],
  'functions/src/filaLotes.ts': [
    '../../lib/amazon/preco/execucaoPreco',
    '../../lib/amazon/preco/processarPreco',
  ],
  'functions/src/reconciliacaoEstoque.ts': ['../../lib/amazon/preco/backstopPreco'],
  'lib/amazon/feeds/destinosLote.ts': ['../preco/produtorPreco', '../preco/provedorLotePreco'],
  'lib/amazon/feeds/processarLote.ts': ['../preco/tarefaPreco'],
  'lib/firebase/filaLeitura.ts': [
    '../amazon/preco/inicioExecucaoPreco',
    '../amazon/preco/produtorPreco',
    '../amazon/preco/tarefaPreco',
  ],
};

/** (step 13, PR 13-c) The PURE modules of `preco/`, held to {@link VALORES_PERMITIDOS_EM_PRECO}. */
const PRECO_PUROS = [
  'preco/issuesPreco.ts',
  'preco/modoPreco.ts',
  'preco/motivosPreco.ts',
  'preco/paginaPreco.ts',
  'preco/planoPreco.ts',
  'preco/tarefaPreco.ts',
];

/**
 * (step 13, PR 13-d) The I/O half of `preco/`: each module that is not one of
 * {@link PRECO_PUROS}, with EXACTLY the non-sibling modules it loads AS A
 * VALUE, and why. Every production file of `preco/` is in exactly one of the
 * two, so a new module is either held to the pure allow-list or listed here;
 * and every module listed here is on the App Hosting forbidden list
 * ({@link MODULOS_DE_PRECO_FORA_DO_APP_HOSTING}, derived from this roster)
 * unless {@link PRECO_NO_APP_HOSTING} names it.
 *
 * - `processarPreco.ts` — the price task: the run, part, lease and conta
 *   handles (masked by-id reads), the schemas (the faixa, the tabela parse,
 *   the outcome), the SP-API package (the offer reader, the error classes),
 *   the aviso raiser, the write engine, the logger, the redactor's code
 *   grammar, the valves, the preview flag's reader, the jobs producer's
 *   classes, the lease classifier, the shared listings wiring (the resolver,
 *   the verdict, the gate, the watermark's reading, the write-back, the task
 *   rungs, the one listings caller) and the read-failure ladder.
 * - `produtorPreco.ts` — the producer: the jobs queue's valve class and delay
 *   cap, and the shared producer core.
 * - (PR 13-e) `execucaoPrecoFirestore.ts` — the run's I/O: the run handle, the
 *   lost-precondition classes, the run schema.
 * - (PR 13-e) `divergenciasPrecoFirestore.ts` — the parts' I/O: the parts
 *   handle and the parts schema.
 * - (PR 13-e) `inicioExecucaoPreco.ts` — the claim, re-kick, cancel and status,
 *   and the page producer: the lease handle (a masked read), the schemas, the
 *   region's class, the task SDK's classes, the logger, the flow names, the
 *   jobs queue's valve class, delay cap and payload version, and the shared
 *   producer core.
 * - (PR 13-e) `execucaoPreco.ts` — a run's page and Decide: the schemas, the
 *   SP-API package (the 429's class), the aviso raiser, the logger, the
 *   valves, the payload version, the shared
 *   listings wiring (the walk, the link reader, the live read, the one listings
 *   caller's datasets, the masks, the flow names) and the read-failure ladder;
 *   the conta's tabelas through the task's reader (a sibling import).
 * - (PR 13-f) `provedorLotePreco.ts` — the price feed provider: the link-doc
 *   and feed-record handles (masked by-id reads; the conta's tabelas through
 *   the task's reader), the conta's ref
 *   forms, the schemas (the faixa, the outcome, the ledger's
 *   vocabulary), the SP-API package (the offer merge, the report's dataset),
 *   the aviso raiser, the logger, the valves, the preview flag's reader, the
 *   feed core's seam constants, its report bound and its payload version, and
 *   the shared listings wiring (the link and unit readers, the write-back, the
 *   masks, the flow names).
 * - (PR 13-f) `backstopPreco.ts` — the daily price step: the conta query, the
 *   logger, the valves, the jobs producer's classes, the feed backstop and the
 *   lease's parse class, and the shared boundary's classifier.
 * - (PR 13-g) `envioManualPreco.ts` — the four price routes' bodies: the conta
 *   handle (a masked by-id read), the schemas, the SP-API package (the path
 *   check), `zod` (the strict bodies), the region's class, the task SDK's
 *   classes, the logger, the read switch, the environment's names, the jobs
 *   queue's path, classes and payload version, the bounded body read, and the
 *   shared selection read and flow names.
 */
const E_S_EM_PRECO: Readonly<Record<string, readonly string[]>> = {
  'preco/backstopPreco.ts': [
    '../core/contas',
    '../core/log',
    '../core/valvulas',
    '../feeds/agendadorLotes',
    '../feeds/resultadoFeed',
    '../feeds/vezFeedFirestore',
    '../listings/escritaListing',
  ],
  'preco/divergenciasPrecoFirestore.ts': [
    '@delfrance/data/admin/collections',
    '@delfrance/schemas',
  ],
  'preco/envioManualPreco.ts': [
    '../core/filaTarefas',
    '../core/log',
    '../core/valvulas',
    '../env',
    '../feeds/agendadorLotes',
    '../feeds/tarefaLote',
    '../listings/fluxoListing',
    '../listings/selecaoManual',
    '../notificacoes/corpo',
    '@delfrance/core/region',
    '@delfrance/data/admin/collections',
    '@delfrance/integrations-amazon-sp-api',
    '@delfrance/schemas',
    'zod',
  ],
  'preco/execucaoPreco.ts': [
    '../avisos/avisos',
    '../core/log',
    '../core/valvulas',
    '../feeds/tarefaLote',
    '../listings/avaliacaoLoteVinculos',
    '../listings/fluxoListing',
    '../listings/leituraLoteListings',
    '../listings/listingsAmazon',
    '../listings/resolverVinculo',
    '../listings/varreduraVinculos',
    '../pedidos/falhaLeituraAmazon',
    '@delfrance/integrations-amazon-sp-api',
    '@delfrance/schemas',
  ],
  'preco/execucaoPrecoFirestore.ts': [
    '@delfrance/data/admin/collections',
    '@delfrance/data/admin/grpcErrors',
    '@delfrance/schemas',
  ],
  'preco/inicioExecucaoPreco.ts': [
    '../core/filaTarefas',
    '../core/log',
    '../core/valvulas',
    '../feeds/agendadorLotes',
    '../feeds/tarefaLote',
    '../listings/produtorListing',
    '@delfrance/core/region',
    '@delfrance/data/admin/collections',
    '@delfrance/schemas',
  ],
  'preco/processarPreco.ts': [
    '../avisos/avisos',
    '../core/escrita',
    '../core/log',
    '../core/redacao',
    '../core/valvulas',
    '../env',
    '../feeds/agendadorLotes',
    '../feeds/vezFeed',
    '../listings/envioListing',
    '../listings/envioListingFirestore',
    '../listings/escritaListing',
    '../listings/fluxoListing',
    '../listings/gateListing',
    '../listings/listingsAmazon',
    '../listings/resolverVinculo',
    '../listings/vinculoListing',
    '../pedidos/falhaLeituraAmazon',
    '@delfrance/data/admin/collections',
    '@delfrance/integrations-amazon-sp-api',
    '@delfrance/schemas',
  ],
  'preco/produtorPreco.ts': ['../feeds/agendadorLotes', '../listings/produtorListing'],
  'preco/provedorLotePreco.ts': [
    '../avisos/avisos',
    '../core/log',
    '../core/valvulas',
    '../env',
    '../feeds/provedorLote',
    '../feeds/relatorioFeed',
    '../feeds/tarefaLote',
    '../listings/avaliacaoLoteVinculos',
    '../listings/envioListing',
    '../listings/envioListingFirestore',
    '../listings/fluxoListing',
    '../listings/resolverVinculo',
    '../listings/vinculoListing',
    '@delfrance/data/admin/collections',
    '@delfrance/data/admin/produtos',
    '@delfrance/integrations-amazon-sp-api',
    '@delfrance/schemas',
  ],
};

/**
 * (step 13, PR 13-d) The I/O modules of `preco/` an App Hosting entry may
 * reach: the producer (it reads nothing; a route enqueues price tasks through
 * it).
 * (PR 13-e) The run's claim, re-kick, cancel and status (a route's body: a
 * masked run read, one tier-1 write, page enqueues), and the run's one write
 * it goes through.
 * (PR 13-g) The four price routes' bodies (a masked conta read, the shared
 * selection read, named enqueues, the claim, status and cancel).
 */
const PRECO_NO_APP_HOSTING = [
  'preco/produtorPreco.ts',
  'preco/inicioExecucaoPreco.ts',
  'preco/execucaoPrecoFirestore.ts',
  'preco/envioManualPreco.ts',
];

/**
 * (step 13, PR 13-e) The ONLY files under `preco/` that write Firestore, each
 * with its write calls: the run's one write (a `create` on no run, an
 * `update(…, { lastUpdateTime })` on the read it decided from) and the parts
 * writer (the holding page's full `set` by id). Every other module of `preco/` writes
 * through these, the shared write-back or the aviso raiser.
 */
const ESCRITORES_EM_PRECO: Readonly<Record<string, number>> = {
  'preco/execucaoPrecoFirestore.ts': 2,
  'preco/divergenciasPrecoFirestore.ts': 1,
};

/**
 * (step 13, PR 13-d) The Firestore collection handles the price task names,
 * each to build a by-id ref it only READS (a masked `getAll`): its writes go
 * through the shared write-back and the aviso raiser alone.
 */
const HANDLES_LIDOS_EM_PRECO = [
  'divergenciaPrecoAmazonCollection',
  'integracaoCollection',
  'precoAmazonCollection',
  'vezFeedAmazonCollection',
];

/**
 * Each use of a handle that is not `<handle>.docRef(`, in comment-free code:
 * the import declarations are taken out first, so a handle passed as an
 * argument, spread, or named in an object literal is a use like any other.
 */
function usosDeHandleForaDeRef(codigo: string, handle: string): string[] {
  const semImportacoes = codigo.replace(/^\s*import\b[^;]*?\bfrom\s*(['"])[^'"]*\1\s*;/gm, '');
  const usos = [
    ...semImportacoes.matchAll(new RegExp(`\\b${handle}\\b(?!\\s*\\.\\s*docRef\\s*\\()`, 'g')),
  ];
  return usos.map((m) => `${handle}@${String(m.index)}`);
}

/** A specifier that lands under `lib/amazon/preco/`, by any relative path or the `@/` alias. */
const IMPORTA_PRECO = /(?:^|\/)amazon\/preco\/|^\.\.?\/(?:\.\.\/)*preco\//;

describe('the step-13 price core guards (13-c)', () => {
  const preco = arquivosTs(join(RAIZ_LIB, 'preco')).filter((p) => !ehTeste(p));

  it('★ preco/ is Next-free, reads no process environment, never imports the @/ alias, and reaches nothing of estoque/', () => {
    expect(preco.map(rel).sort()).toEqual([
      'preco/backstopPreco.ts',
      'preco/divergenciasPrecoFirestore.ts',
      'preco/envioManualPreco.ts',
      'preco/execucaoPreco.ts',
      'preco/execucaoPrecoFirestore.ts',
      'preco/inicioExecucaoPreco.ts',
      'preco/issuesPreco.ts',
      'preco/modoPreco.ts',
      'preco/motivosPreco.ts',
      'preco/paginaPreco.ts',
      'preco/planoPreco.ts',
      'preco/processarPreco.ts',
      'preco/produtorPreco.ts',
      'preco/provedorLotePreco.ts',
      'preco/tarefaPreco.ts',
    ]);
    for (const arquivo of preco) {
      const texto = readFileSync(arquivo, 'utf8');
      expect(texto, rel(arquivo)).not.toMatch(/process\s*\.\s*env/);
      expect(/from 'next(\/[^']*)?'/.test(texto), rel(arquivo)).toBe(false);
      const especs = especificadores(texto);
      expect(
        especs.filter((e) => e.startsWith('@/') || IMPORTA_ESTOQUE.test(e)),
        rel(arquivo),
      ).toEqual([]);
    }
  });

  it('★ preco/’s PURE half loads only the allow-list (by type too) and names only the digest from the data barrel; NO module of preco/ but ESCRITORES_EM_PRECO makes a Firestore write call', () => {
    for (const arquivo of preco) {
      const texto = readFileSync(arquivo, 'utf8');
      if (PRECO_PUROS.includes(rel(arquivo))) {
        expect(foraDoPuroEmPreco(texto), rel(arquivo)).toEqual([]);
      }
      if (rel(arquivo) in ESCRITORES_EM_PRECO) continue;
      expect(semComentarios(texto).match(ESCRITA_FIRESTORE_EM_FEEDS), rel(arquivo)).toBeNull();
    }
    // Anti-vacuity: the scan reads real imports — the payloads' digest, the centavo.
    const lerPreco = (a: string) => readFileSync(join(RAIZ_LIB, 'preco', a), 'utf8');
    expect(nomesImportadosDe(lerPreco('tarefaPreco.ts'), '@delfrance/data/admin')).toEqual([
      'sha256Hex',
    ]);
    expect(importacoesDeValor(lerPreco('planoPreco.ts'))).toContain('@delfrance/core/money');
  });

  it('the price scan refuses what it exists for, and nothing alike (near-misses)', () => {
    for (const [fonte, achado] of [
      [
        "import { planejarEstoqueAmazon } from '../estoque/planoEstoque';",
        '../estoque/planoEstoque',
      ],
      [
        "import { precoAmazonCollection } from '@delfrance/data/admin/collections';",
        '@delfrance/data/admin/collections',
      ],
      // The listings caller and an I/O listings module, even by type only.
      [
        "import type { LeituraListingNaAmazon } from '../listings/listingsAmazon';",
        '../listings/listingsAmazon',
      ],
      [
        "import type { LeituraSkuListingsAmazon } from '../listings/leituraLoteListings';",
        '../listings/leituraLoteListings',
      ],
      ["import { registrarEventoAmazon } from '../core/log';", '../core/log'],
      [
        "import { lerVinculos } from '@delfrance/data/admin';",
        '@delfrance/data/admin { lerVinculos }',
      ],
      // A call-form load, which the regex specifiers alone never see.
      ["const m = require('../estoque/x');", '../estoque/x'],
      ['const m = await import(`../estoque/x`);', '../estoque/x'],
      ["import m = require('../core/log');", '../core/log'],
      ['const m = await import(nome);', '<dinamico>'],
      // …and one of an ALLOWED module: its bindings cannot be name-checked.
      [
        "const { lerVinculos } = await import('@delfrance/data/admin');",
        '<chamada> @delfrance/data/admin',
      ],
      [
        "const { lerVinculos } = require('@delfrance/data/admin');",
        '<chamada> @delfrance/data/admin',
      ],
    ] as const) {
      expect(foraDoPuroEmPreco(fonte), fonte).toContain(achado);
    }
    expect(
      foraDoPuroEmPreco(
        [
          "import { sha256Hex } from '@delfrance/data/admin';",
          "import { centavosDeReais } from '@delfrance/core/money';",
          "import { MODO_AMAZON } from '../core/valvulas';",
          "import { avaliarGateListingAmazon } from '../listings/gateListing';",
          "import { planejarPrecoAmazon } from './planoPreco';",
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  // An app-wide directory walk (like the getFunctions( scan): CI headroom, not a budget.
  it(
    '★ every price comparison lives in preco/planoPreco.ts: the ONE file of the app naming the fold, the ONE of preco/ loading the money helpers, and no other module of preco/ compares a price field',
    { timeout: 30_000 },
    () => {
      const fold = /\bmesmoPrecoEmReais\b/;
      expect(
        fontesDoChamadorDeSearchOrders()
          .filter((p) => fold.test(readFileSync(p, 'utf8')))
          .map(relApp),
      ).toEqual(['lib/amazon/preco/planoPreco.ts']);
      const outros = preco.filter((p) => rel(p) !== 'preco/planoPreco.ts');
      expect(outros).toHaveLength(14);
      for (const arquivo of outros) {
        const texto = readFileSync(arquivo, 'utf8');
        expect(especificadores(texto), rel(arquivo)).not.toContain('@delfrance/core/money');
        expect(
          COMPARACAO_DE_PRECO.exec(semComentarios(texto))?.[0] ?? null,
          rel(arquivo),
        ).toBeNull();
      }
      // Anti-vacuity: the plan compares through the fold and the centavo, and
      // the other modules do read price fields (they only never compare one).
      const plano = semComentarios(readFileSync(join(RAIZ_LIB, 'preco', 'planoPreco.ts'), 'utf8'));
      expect(plano).toMatch(/\bmesmoPrecoEmReais\(/);
      expect(plano).toMatch(/\bcentavosDeReais\(/);
      expect(
        semComentarios(readFileSync(join(RAIZ_LIB, 'preco', 'paginaPreco.ts'), 'utf8')),
      ).toMatch(/\.faixa\.base\b/);
    },
  );

  it('the price-comparison scan sees a raw comparison on either side, and not a presence check, an arrow or a copy (near-misses)', () => {
    for (const visto of [
      'if (lida.base === faixa.base) return;',
      'const q = faixa.base < lida.base / 2;',
      'return x.minimo >= 10;',
      'if (5 > oferta.maximo) {}',
      'const q = faixa.faixa.base * 2 < (lida?.base ?? 0);',
      'if ((a.base) > 1) {}',
      'const d = a !== r.item.oferta.base;',
      'const q = faixa.faixa.base * 2 < (plano.referencia ?? 0);',
      'if (r.referencia >= r.item.faixa.base) {}',
    ]) {
      expect(COMPARACAO_DE_PRECO.test(visto), visto).toBe(true);
    }
    for (const fora of [
      'if (r.item.oferta.base !== null) {}',
      'if (r.referencia !== null) {}',
      'quedaExcessivaPrecoAmazon(faixa.faixa.base, plano.referencia)',
      'if (x.minimo === undefined) {}',
      'const f = (r) => r.base;',
      'const item = { base: lida.base, minimo: lida.minimo };',
      'quedaExcessivaPrecoAmazon(faixa.faixa.base, lida?.base ?? null)',
      'const p: Pick<X, "base"> = y;',
    ]) {
      expect(COMPARACAO_DE_PRECO.test(fora), fora).toBe(false);
    }
  });

  // An app-wide directory walk (like the getFunctions( scan): CI headroom, not a budget.
  it(
    '★ preco/ is imported by exactly IMPORTADORES_DE_PRECO — the dispatcher (the payload), the jobs root (the task), the stock root (the producer) — across all of lib, app, functions and scripts (the price message cap sits beside the block cap)',
    { timeout: 30_000 },
    () => {
      const fora = [
        ...fontesDoChamadorDeSearchOrders(),
        ...arquivosTs(join(RAIZ_APP, 'lib')).filter(
          (p) => !ehTeste(p) && !relApp(p).startsWith('lib/amazon/'),
        ),
        ...(existsSync(join(RAIZ_APP, 'proxy.ts')) ? [join(RAIZ_APP, 'proxy.ts')] : []),
      ].filter((p) => !relApp(p).startsWith('lib/amazon/preco/'));
      const importadores = Object.fromEntries(
        fora
          .map((p) => {
            const texto = readFileSync(p, 'utf8');
            return [relApp(p), [...especificadores(texto), ...importacoesDeValor(texto)]] as const;
          })
          .map(
            ([arquivo, especs]) =>
              [arquivo, [...new Set(especs.filter((e) => IMPORTA_PRECO.test(e)))]] as const,
          )
          .filter(([, nomeados]) => nomeados.length > 0),
      );
      expect(importadores).toEqual(IMPORTADORES_DE_PRECO);
      // Anti-vacuity: the scan read the feed core, the functions codebase and the
      // App Hosting root outside lib/amazon; and it would see an import of preco/.
      expect(fora.map(relApp)).toEqual(
        expect.arrayContaining([
          'lib/amazon/feeds/tarefaLote.ts',
          'functions/src/index.ts',
          'lib/firebase/filaLeitura.ts',
          'proxy.ts',
        ]),
      );
      expect(IMPORTA_PRECO.test('../preco/planoPreco')).toBe(true);
      expect(IMPORTA_PRECO.test('@/lib/amazon/preco/tarefaPreco')).toBe(true);
      expect(IMPORTA_PRECO.test('../../lib/amazon/preco/processarPreco')).toBe(true);
      expect(IMPORTA_PRECO.test('../precos/x')).toBe(false);
      // (13-d) The feed core still never imports it: only the dispatcher, for the payload,
      // and (13-f) the seam table, for the price row.
      expect(
        Object.keys(importadores).filter(
          (a) =>
            a.startsWith('lib/amazon/feeds/') &&
            a !== 'lib/amazon/feeds/processarLote.ts' &&
            a !== 'lib/amazon/feeds/destinosLote.ts',
        ),
      ).toEqual([]);
    },
  );

  it('★ (13-d) preco/ is partitioned: every production module is PURE or on the I/O roster — exactly one — and each I/O module loads EXACTLY its listed modules as values', () => {
    const arquivos = preco.map(rel);
    const classes = arquivos
      .map((a) => [a, [PRECO_PUROS.includes(a), a in E_S_EM_PRECO].filter(Boolean).length] as const)
      .filter(([, n]) => n !== 1);
    expect(classes).toEqual([]);
    expect([...PRECO_PUROS, ...Object.keys(E_S_EM_PRECO)].sort()).toEqual([...arquivos].sort());
    for (const arquivo of preco.filter((p) => rel(p) in E_S_EM_PRECO)) {
      const texto = readFileSync(arquivo, 'utf8');
      const valores = [
        ...new Set(importacoesDeValor(texto).filter((e) => !e.startsWith('./'))),
      ].sort();
      expect(valores, rel(arquivo)).toEqual([...(E_S_EM_PRECO[rel(arquivo)] ?? [])].sort());
      // NEAR-MISS: an I/O module could not pass as pure (the roster is no escape from that scan).
      expect(foraDoPuroEmPreco(texto), rel(arquivo)).not.toEqual([]);
    }
    // Anti-vacuity: both classes are inhabited, and the task is I/O.
    expect(PRECO_PUROS).toContain('preco/planoPreco.ts');
    expect(Object.keys(E_S_EM_PRECO)).toContain('preco/processarPreco.ts');
  });

  it('★ (13-d) the PURE half of preco/ never reaches its I/O half, by value or by type: a sibling import naming an I/O module is refused', () => {
    const nomesES = Object.keys(E_S_EM_PRECO).map((a) => `./${a.slice('preco/'.length, -3)}`);
    const paraES = (texto: string) => [
      ...new Set(
        [...importacoesDeValor(texto), ...especificadores(texto)].filter((e) =>
          nomesES.includes(e),
        ),
      ),
    ];
    for (const arquivo of preco.filter((p) => PRECO_PUROS.includes(rel(p)))) {
      expect(paraES(readFileSync(arquivo, 'utf8')), rel(arquivo)).toEqual([]);
    }
    // Anti-vacuity: the I/O names are the two modules, and the scan sees both forms.
    expect([...nomesES].sort()).toEqual([
      './backstopPreco',
      './divergenciasPrecoFirestore',
      './envioManualPreco',
      './execucaoPreco',
      './execucaoPrecoFirestore',
      './inicioExecucaoPreco',
      './processarPreco',
      './produtorPreco',
      './provedorLotePreco',
    ]);
    expect(paraES("import { x } from './processarPreco';\n")).toEqual(['./processarPreco']);
    expect(paraES("import type { P } from './produtorPreco';\n")).toEqual(['./produtorPreco']);
    // NEAR-MISS: a pure sibling stays allowed.
    expect(paraES("import { y } from './planoPreco';\n")).toEqual([]);
  });

  it('★ (13-d) the price task writes Firestore ONLY through the shared write-back and the aviso raiser: every handle it names builds a by-id ref it READS', () => {
    const fonte = readFileSync(join(RAIZ_LIB, 'preco', 'processarPreco.ts'), 'utf8');
    const codigo = semComentarios(fonte);
    expect(codigo).toMatch(/\bgravarEnvioListingAmazon\(/);
    expect(codigo).toMatch(/\bsincronizarAvisoContaListingsAmazon\(/);
    expect(codigo).not.toMatch(/\b(?:escreverAviso|resolverAviso)\(/);
    // The roster IS the handles the task imports: a new one is scanned, never skipped.
    expect([...nomesImportadosDe(fonte, '@delfrance/data/admin/collections')].sort()).toEqual(
      [...HANDLES_LIDOS_EM_PRECO].sort(),
    );
    // NEAR-MISS: a handle passed on as an argument, or named in an object literal, is a use.
    for (const uso of [
      'escrever(precoAmazonCollection, db);',
      'const x = { precoAmazonCollection };',
      'f(db, precoAmazonCollection);',
    ]) {
      expect(usosDeHandleForaDeRef(uso, 'precoAmazonCollection'), uso).not.toEqual([]);
    }
    expect(
      usosDeHandleForaDeRef(
        "import {\n  integracaoCollection,\n  precoAmazonCollection,\n} from '@delfrance/data/admin/collections';\n",
        'precoAmazonCollection',
      ),
    ).toEqual([]);
    for (const handle of HANDLES_LIDOS_EM_PRECO) {
      expect(codigo, handle).toMatch(new RegExp(`\\b${handle}\\.docRef\\(`));
      expect(usosDeHandleForaDeRef(codigo, handle), handle).toEqual([]);
    }
    // NEAR-MISS: the scans see a write through a handle, and a handle used otherwise.
    for (const escrita of [
      'await divergenciaPrecoAmazonCollection.docRef(db, p, id).update(x);',
      'await precoAmazonCollection.set(db, {}, id, x);',
      'await ref.set(x);',
    ]) {
      expect(escrita.match(ESCRITA_FIRESTORE_EM_FEEDS), escrita).not.toBeNull();
    }
    expect(
      usosDeHandleForaDeRef('precoAmazonCollection.set(db, {}, id, x);', 'precoAmazonCollection'),
    ).not.toEqual([]);
    expect(
      usosDeHandleForaDeRef('precoAmazonCollection.docRef(db, {}, id)', 'precoAmazonCollection'),
    ).toEqual([]);
  });

  it('★ (13-d) the App Hosting list holds EVERY I/O module of preco/ but PRECO_NO_APP_HOSTING (the producer, the run’s claim module and its one write, the routes’ body) — derived from E_S_EM_PRECO, never from itself', () => {
    expect(Object.keys(E_S_EM_PRECO)).toEqual(expect.arrayContaining(PRECO_NO_APP_HOSTING));
    const esperado = Object.keys(E_S_EM_PRECO)
      .filter((arquivo) => !PRECO_NO_APP_HOSTING.includes(arquivo))
      .map((arquivo) => `lib/amazon/${arquivo}`)
      .sort();
    expect(esperado).toContain('lib/amazon/preco/processarPreco.ts');
    expect([...MODULOS_DE_PRECO_FORA_DO_APP_HOSTING].sort()).toEqual(esperado);
    for (const modulo of MODULOS_DE_PRECO_FORA_DO_APP_HOSTING) {
      expect(PROIBIDOS_NO_APP_HOSTING, modulo).toContain(modulo);
    }
  });

  it(
    '★ (13-d) the App Hosting union walk reaches NOTHING of the price wiring; the jobs root DOES reach it',
    { timeout: 30_000 },
    () => {
      const fecho = fechoDeImportacoes(
        entradasDaUniaoDoAppHosting(),
        lerDoApp,
        resolverAliasDoApp(lerDoApp),
      );
      expect(violacoesDoAppHosting(fecho)).toEqual([]);
      for (const modulo of MODULOS_DE_PRECO_FORA_DO_APP_HOSTING) {
        expect(fecho.arquivos, modulo).not.toContain(modulo);
      }
      const fila = fechoDeImportacoes(
        ['functions/src/filaLotes.ts', 'functions/src/reconciliacaoEstoque.ts'],
        lerDoApp,
      );
      expect(fila.arquivos).toEqual(expect.arrayContaining(MODULOS_DE_PRECO_FORA_DO_APP_HOSTING));
      // (PR 13-g) The price routes' bodies are App Hosting's alone: the union walk
      // reaches them, the jobs root never needs to.
      const DAS_ROTAS = 'preco/envioManualPreco.ts';
      expect(fecho.arquivos).toContain(`lib/amazon/${DAS_ROTAS}`);
      expect(fila.arquivos).toEqual(
        expect.arrayContaining(
          PRECO_NO_APP_HOSTING.filter((a) => a !== DAS_ROTAS).map((a) => `lib/amazon/${a}`),
        ),
      );
    },
  );

  it('★ (13-d) a route importing the price task is refused by the walk; NEAR-MISS: one importing the producer or the payload passes', () => {
    const ROTA = 'app/api/marketplace/amazon/teste-preco/route.ts';
    const caminhar = (alvo: string) => {
      const ler: LeitorDeFonte = (caminho) =>
        caminho === ROTA
          ? `import { x } from '@/lib/amazon/preco/${alvo}';\nexport const y = x;\n`
          : lerDoApp(caminho);
      return violacoesDoAppHosting(fechoDeImportacoes([ROTA], ler, resolverAliasDoApp(ler)));
    };
    for (const modulo of MODULOS_DE_PRECO_FORA_DO_APP_HOSTING) {
      const alvo = modulo.slice('lib/amazon/preco/'.length, -'.ts'.length);
      expect(caminhar(alvo), alvo).toContain(`reaches ${modulo}`);
    }
    expect(caminhar('produtorPreco')).toEqual([]);
    expect(caminhar('tarefaPreco')).toEqual([]);
  });

  // An app-wide parse: CI headroom, not a budget.
  it(
    '★ (13-e) under preco/, ONLY ESCRITORES_EM_PRECO make a Firestore WRITE call, each its own count; across the APP, the run handle is named by the run’s one write and the task’s by-id read alone, the parts handle by the parts writer and the task’s',
    { timeout: 30_000 },
    () => {
      const escritas = Object.fromEntries(
        preco
          .map((p) => [rel(p), semComentarios(readFileSync(p, 'utf8'))] as const)
          .map(
            ([arquivo, codigo]) =>
              [arquivo, (codigo.match(ESCRITA_FIRESTORE_EM_FEEDS) ?? []).length] as const,
          )
          .filter(([, n]) => n !== 0),
      );
      expect(escritas).toEqual(ESCRITORES_EM_PRECO);
      // Every production file of the app (lib/, app/, functions/src), not preco/
      // alone: a route, a feed hook or a root naming a handle reds here too.
      const producao = fontesDeProducaoDoApp();
      const nomeiam = (re: RegExp) =>
        producao
          .filter((p) => re.test(semComentarios(readFileSync(p, 'utf8'))))
          .map(relApp)
          .sort();
      expect(nomeiam(/\bprecoAmazonCollection\b/)).toEqual([
        'lib/amazon/preco/execucaoPrecoFirestore.ts',
        'lib/amazon/preco/processarPreco.ts',
      ]);
      expect(nomeiam(/\bdivergenciaPrecoAmazonCollection\b/)).toEqual([
        'lib/amazon/preco/divergenciasPrecoFirestore.ts',
        'lib/amazon/preco/processarPreco.ts',
      ]);
      // Anti-vacuity: the run's writes ARE a create and an update on the read's
      // precondition, and the parts' write IS the handle's full set.
      const execucao = semComentarios(lerDoApp('lib/amazon/preco/execucaoPrecoFirestore.ts') ?? '');
      expect(execucao).toMatch(/\.create\(dados\)/);
      expect(execucao).toMatch(/\.update\(dados, \{ lastUpdateTime: updateTime \}\)/);
      expect(execucao).not.toMatch(/\b(?:ref|precoAmazonCollection)\s*\.\s*set\(/);
      const partes = semComentarios(
        lerDoApp('lib/amazon/preco/divergenciasPrecoFirestore.ts') ?? '',
      );
      expect(partes).toMatch(/\bdivergenciaPrecoAmazonCollection\.set\(/);
      // NEAR-MISS: a write through the run handle anywhere else is seen by the scan.
      expect(
        'await precoAmazonCollection.docRef(db, {}, id).update(x);'.match(
          ESCRITA_FIRESTORE_EM_FEEDS,
        ),
      ).not.toBeNull();
      // Anti-vacuity: the app-wide list reaches beyond lib/ (the roots and the routes).
      expect(producao.map(relApp)).toContain('functions/src/filaLotes.ts');
      expect(producao.some((p) => relApp(p).startsWith('app/'))).toBe(true);
    },
  );

  it('★ (13-e) the claim module’s own walk reaches neither the price task, a run’s page, the lease I/O, the one listings caller nor the engine; it does reach the run’s one write and the shared producer core', () => {
    const CLAIM = 'lib/amazon/preco/inicioExecucaoPreco.ts';
    const fecho = fechoDeImportacoes([CLAIM], lerDoApp, resolverAliasDoApp(lerDoApp));
    expect(violacoesDoAppHosting(fecho)).toEqual([]);
    for (const proibido of [
      'lib/amazon/preco/processarPreco.ts',
      'lib/amazon/preco/execucaoPreco.ts',
      'lib/amazon/preco/divergenciasPrecoFirestore.ts',
      'lib/amazon/feeds/vezFeedFirestore.ts',
      'lib/amazon/listings/listingsAmazon.ts',
      MOTOR_DE_ESCRITA,
    ]) {
      expect(fecho.arquivos, proibido).not.toContain(proibido);
    }
    expect(fecho.arquivos).toEqual(
      expect.arrayContaining([
        'lib/amazon/preco/execucaoPrecoFirestore.ts',
        'lib/amazon/listings/produtorListing.ts',
      ]),
    );
    // NEAR-MISS: the same module importing the lease I/O, the task or the
    // listings caller is seen by this walk (the first two refused by the App
    // Hosting list as well).
    for (const [alvo, arquivo, proibido] of [
      ['../feeds/vezFeedFirestore', 'lib/amazon/feeds/vezFeedFirestore.ts', true],
      ['./processarPreco', 'lib/amazon/preco/processarPreco.ts', true],
      ['./execucaoPreco', 'lib/amazon/preco/execucaoPreco.ts', true],
      ['../listings/listingsAmazon', 'lib/amazon/listings/listingsAmazon.ts', false],
    ] as const) {
      const ler: LeitorDeFonte = (caminho) =>
        caminho === CLAIM
          ? `${lerDoApp(CLAIM) ?? ''}\nimport { x } from '${alvo}';\nexport const y = x;\n`
          : lerDoApp(caminho);
      const desvio = fechoDeImportacoes([CLAIM], ler, resolverAliasDoApp(ler));
      expect(desvio.arquivos, alvo).toContain(arquivo);
      expect(violacoesDoAppHosting(desvio).length > 0, alvo).toBe(proibido);
    }
  });

  it('★ (13-e) every non-writer I/O module of preco/ names each collection handle it imports ONLY to build a by-id ref it reads: the routes’ body and the task the conta’s, the claim the price lease’s', () => {
    const naoEscritores = Object.keys(E_S_EM_PRECO).filter((a) => !(a in ESCRITORES_EM_PRECO));
    expect([...naoEscritores].sort()).toEqual([
      'preco/backstopPreco.ts',
      'preco/envioManualPreco.ts',
      'preco/execucaoPreco.ts',
      'preco/inicioExecucaoPreco.ts',
      'preco/processarPreco.ts',
      'preco/produtorPreco.ts',
      'preco/provedorLotePreco.ts',
    ]);
    const handles: Record<string, string[]> = {};
    for (const arquivo of naoEscritores) {
      const fonte = lerDoApp(`lib/amazon/${arquivo}`) ?? '';
      const codigo = semComentarios(fonte);
      const nomes = [...nomesImportadosDe(fonte, '@delfrance/data/admin/collections')].sort();
      if (nomes.length > 0) handles[arquivo] = nomes;
      for (const handle of nomes) {
        expect(codigo, `${arquivo} ${handle}`).toMatch(new RegExp(`\\b${handle}\\.docRef\\(`));
        expect(usosDeHandleForaDeRef(codigo, handle), `${arquivo} ${handle}`).toEqual([]);
      }
    }
    expect(handles).toEqual({
      'preco/envioManualPreco.ts': ['integracaoCollection'],
      'preco/inicioExecucaoPreco.ts': ['vezFeedAmazonCollection'],
      'preco/processarPreco.ts': [...HANDLES_LIDOS_EM_PRECO].sort(),
      'preco/provedorLotePreco.ts': ['feedAmazonCollection', 'produtoAmazonLinkCollection'],
    });
    // NEAR-MISS: the page naming the run or the parts handle at all would show
    // here (its run writes go through the run's one write, its part through the
    // parts writer); and the import scan does see a second handle.
    const pagina = semComentarios(lerDoApp('lib/amazon/preco/execucaoPreco.ts') ?? '');
    expect(pagina).not.toMatch(/\b(?:precoAmazonCollection|divergenciaPrecoAmazonCollection)\b/);
    expect(
      nomesImportadosDe(
        "import { integracaoCollection, precoAmazonCollection } from '@delfrance/data/admin/collections';\n",
        '@delfrance/data/admin/collections',
      ),
    ).toContain('precoAmazonCollection');
  });

  it(
    '★ the task’s two-ref tabela read has ONE copy under preco/: only it and the routes’ body (their own read) parse the tabelas, only the task names its mask, and the page and the provider take `tabelas` alone (never the read’s clock)',
    { timeout: 30_000 },
    () => {
      const codigoDe = (p: string) => semComentarios(readFileSync(p, 'utf8'));
      const chamadasDe = (codigo: string, re: RegExp) => codigo.match(re)?.length ?? 0;
      const PARSE = /\btabelasDePrecoDaContaAmazon\s*\(/g;
      const MASCARA = /\bCAMPOS_CONTA_PRECO_AMAZON\b/g;
      const LEITOR = /\blerTabelasDaContaPrecoAmazon\s*\(/g;
      const SO_TABELAS = /\bconst \{ tabelas \} = await lerTabelasDaContaPrecoAmazon\(/g;
      const quem = (re: RegExp) =>
        preco
          .filter((p) => chamadasDe(codigoDe(p), re) > 0)
          .map(rel)
          .sort();
      expect(quem(PARSE)).toEqual(['preco/envioManualPreco.ts', 'preco/processarPreco.ts']);
      expect(chamadasDe(codigoDe(join(RAIZ_LIB, 'preco', 'processarPreco.ts')), PARSE)).toBe(1);
      expect(quem(MASCARA)).toEqual(['preco/processarPreco.ts']);
      expect(quem(LEITOR)).toEqual([
        'preco/execucaoPreco.ts',
        'preco/processarPreco.ts',
        'preco/provedorLotePreco.ts',
      ]);
      for (const arquivo of ['execucaoPreco.ts', 'provedorLotePreco.ts']) {
        const codigo = codigoDe(join(RAIZ_LIB, 'preco', arquivo));
        expect(chamadasDe(codigo, LEITOR), arquivo).toBe(1);
        expect(chamadasDe(codigo, SO_TABELAS), arquivo).toBe(1);
      }
      // NEAR-MISSES: an import line is not a call, a commented call is gone
      // once the comments are, the routes' own mask is another name, and the
      // task's whole-result binding is not the page's and provider's form.
      expect(
        chamadasDe("import { tabelasDePrecoDaContaAmazon } from '@delfrance/schemas';\n", PARSE),
      ).toBe(0);
      expect(chamadasDe(semComentarios('// tabelasDePrecoDaContaAmazon(raw)\nx();\n'), PARSE)).toBe(
        0,
      );
      expect(chamadasDe('const t = tabelasDePrecoDaContaAmazon(raw);', PARSE)).toBe(1);
      expect(chamadasDe('CAMPOS_CONTA_ROTA_PRECO_AMAZON', MASCARA)).toBe(0);
      expect(
        chamadasDe(
          semComentarios(
            'async function f() { const conta = await lerTabelasDaContaPrecoAmazon(db, id); }',
          ),
          SO_TABELAS,
        ),
      ).toBe(0);
      expect(
        chamadasDe(
          semComentarios(
            'async function f() { const { tabelas } = await lerTabelasDaContaPrecoAmazon(db, id); }',
          ),
          SO_TABELAS,
        ),
      ).toBe(1);
    },
  );

  it('★ (13-e) a run’s page writes ONLY through the run’s one write, the parts writer and the price aviso raiser — never an aviso writer of its own', () => {
    const codigo = semComentarios(lerDoApp('lib/amazon/preco/execucaoPreco.ts') ?? '');
    const outroEscritorDeAviso =
      /\b(?:escreverAviso|resolverAviso|sincronizarAvisoContaEstoqueAmazon)\(/;
    expect(codigo).toMatch(/\bescreverExecucaoPrecoAmazon\(/);
    expect(codigo).toMatch(/\bgravarParteDivergenciaPrecoAmazon\(/);
    expect(codigo).toMatch(/\bsincronizarAvisoContaListingsAmazon\(/);
    expect(codigo).not.toMatch(outroEscritorDeAviso);
    expect(codigo.match(ESCRITA_FIRESTORE_EM_FEEDS)).toBeNull();
    // It enqueues through the two price producers and, for a `lotes` plan's
    // block batches (PR 13-f), the dispatch's own jobs producer reached ONLY
    // through its `agendadorLotes` dep (bound in `functions/src/filaLotes.ts`,
    // pinned there by its test); never through a dep named `agendador`, never
    // the stock queue's producer.
    expect(codigo).not.toMatch(/\b(?:agendador|produtorEstoque)\b/);
    expect(codigo).toMatch(/\bprodutorPaginas\(\)\.enfileirarPagina\(/);
    expect(codigo).toMatch(/\bprodutorPreco\(\)\.enfileirarLote\(/);
    expect(codigo).toMatch(/\bagendadorLotes\(\)/);
    // NEAR-MISS: a direct write or a second aviso writer is seen.
    expect(
      'await ref.update(x, { lastUpdateTime });'.match(ESCRITA_FIRESTORE_EM_FEEDS),
    ).not.toBeNull();
    expect('await escreverAviso(db, plano, deps);').toMatch(outroEscritorDeAviso);
  });

  it('★ (13-f) the price feed provider writes ONLY through the run’s one write (its ledger), the shared write-back and the price aviso raiser — never the parts writer, a write call of its own or an aviso writer of its own', () => {
    const codigo = semComentarios(lerDoApp('lib/amazon/preco/provedorLotePreco.ts') ?? '');
    const proibido =
      /\b(?:escreverAviso|resolverAviso|sincronizarAvisoContaEstoqueAmazon|gravarParteDivergenciaPrecoAmazon)\b/;
    expect(codigo).toMatch(/\bescreverExecucaoPrecoAmazon\(/);
    expect(codigo).toMatch(/\bgravarEnvioListingAmazon\(/);
    expect(codigo).toMatch(/\bsincronizarAvisoContaListingsAmazon\(/);
    expect(codigo).not.toMatch(proibido);
    expect(codigo.match(ESCRITA_FIRESTORE_EM_FEEDS)).toBeNull();
    // NEAR-MISS: the parts writer and a second aviso writer are seen.
    expect('await gravarParteDivergenciaPrecoAmazon(db, parte);').toMatch(proibido);
    expect('await resolverAviso(db, chave, motivo, deps);').toMatch(proibido);
  });

  it('★ (13-f) the daily price step imports NO sibling of preco/ — by value or by type — so it can never read the run a re-kick needs (NEAR-MISS: a type import of the run module is seen)', () => {
    const doPasso = (texto: string) =>
      [...new Set([...importacoesDeValor(texto), ...especificadores(texto)])].filter((e) =>
        e.startsWith('./'),
      );
    const passo = lerDoApp('lib/amazon/preco/backstopPreco.ts') ?? '';
    expect(doPasso(passo)).toEqual([]);
    // Anti-vacuity: the step does import, from outside preco/.
    expect(importacoesDeValor(passo).length).toBeGreaterThan(0);
    expect(doPasso("import type { L } from './execucaoPrecoFirestore';\n")).toEqual([
      './execucaoPrecoFirestore',
    ]);
    expect(doPasso("import { lerExecucaoPrecoAmazon } from './execucaoPrecoFirestore';\n")).toEqual(
      ['./execucaoPrecoFirestore'],
    );
  });
});

/**
 * (step 13, PR 13-g) The four price routes, relative to the APP root, each with
 * its method and the ONE function of their body it calls: the manual push, and
 * the conta run's start, status and cancel. Union-walk entries (App Hosting).
 */
const ROTAS_DE_PRECO = [
  ['app/api/marketplace/amazon/enviar-precos/route.ts', 'POST', 'enviarPrecoManualAmazon'],
  [
    'app/api/marketplace/amazon/atualizar-precos/route.ts',
    'POST',
    'iniciarAtualizacaoPrecosAmazon',
  ],
  [
    'app/api/marketplace/amazon/atualizar-precos/status/route.ts',
    'GET',
    'resumoAtualizacaoPrecosAmazon',
  ],
  [
    'app/api/marketplace/amazon/atualizar-precos/cancelar/route.ts',
    'POST',
    'cancelarAtualizacaoPrecosAmazon',
  ],
] as const;

/** The two price routes that ENQUEUE (the manual push's tasks, a run's page 0), with their producer. */
const ROTAS_DE_PRECO_QUE_ENFILEIRAM: Readonly<Record<string, string>> = {
  'app/api/marketplace/amazon/enviar-precos/route.ts': 'produtorDaFilaPrecoAmazon',
  'app/api/marketplace/amazon/atualizar-precos/route.ts': 'produtorDaExecucaoPrecoAmazon',
};

/** Their ONE body, relative to `lib/amazon`: on the I/O roster, App-Hosting-reachable. */
const ARQUIVO_ROTAS_DE_PRECO = 'preco/envioManualPreco.ts';

/**
 * Every file the price routes' answers are decided in, relative to the APP
 * root: the four routes, their body, the run's claim, status and cancel the
 * body calls, and the shared selection read.
 */
const ARQUIVOS_DAS_ROTAS_DE_PRECO = [
  ...ROTAS_DE_PRECO.map(([rota]) => rota),
  `lib/amazon/${ARQUIVO_ROTAS_DE_PRECO}`,
  'lib/amazon/preco/inicioExecucaoPreco.ts',
  'lib/amazon/listings/selecaoManual.ts',
];

/**
 * What no file of {@link ARQUIVOS_DAS_ROTAS_DE_PRECO} may NAME, comments
 * INCLUDED (a route that names one in prose is one edit from reading it): any
 * write valve, canary list or the price preview flag, and every reader of
 * them. The task, the run's pages and the feed's send read them on the
 * functions surface; the routes are valve-blind.
 */
const VALVULAS_NAS_ROTAS_DE_PRECO =
  /\b(?:lerValvula|decidirAlvo|decidirLote|lerModo|lerCanario|VALVULA_ENV_AMAZON|CANARIO_ENV_AMAZON|AMAZON_MODO_\w+|AMAZON_CANARIO_\w+|AMAZON_PRECO_SO_VALIDACAO|PRECO_SO_VALIDACAO_ENV|valvulaPrecoEfetiva|lerPrecoSoValidacaoAmazon|soValidacaoDoDespachoPrecoAmazon)\b/g;

/**
 * What the routes, their body and the selection read may never name in CODE
 * (comments aside): every way to reach Amazon (the context, a client, the
 * engine's two entries, the package's listings helpers and the app's wrappers,
 * the feed helpers' module, a raw fetch); a price computed, read or compared
 * (the faixa, the shared price readers and the fold, the plan, the offer's
 * builder and reader, the produto's `precos` map — a route PATH's `-precos` is
 * not it); the entries of the price task, a run's page, the feed provider, the
 * daily step and the re-kick (only the claim re-kicks); and the produto's
 * anchor list.
 */
const PROIBIDOS_NAS_ROTAS_DE_PRECO =
  /\b(?:loadAmazonContext|criarClienteSpApi|criarClienteEscritaSpApi|executarEscritaAmazon|executarLoteEscritaAmazon|lerListingAmazon|buscarListingsAmazon|enviarDisponibilidadeAmazon|enviarOfertaAmazon|lerListingNaAmazon|lerListingComTaxaNaAmazon|buscarListingsNaAmazon|enviarDisponibilidadeNaAmazon|enviarOfertaNaAmazon|enviarOfertaComTaxaNaAmazon|listingsAmazon|feedsAmazon|vezFeedFirestore|faixaDePrecoAmazon|fontesPrecoDaUnidadeAmazon|precoDoFilhoNaTabela|precoDaTabela|mesmoPrecoEmReais|centavosDeReais|planejarPrecoAmazon|patchOfertaAmazon|ofertaDoListingAmazon|processarPrecoSkuAmazon|paginaPrecoAmazon|criarProvedorLotePrecoAmazon|executarBackstopDiarioPrecoAmazon|retomarExecucaoPrecoAmazon|integracoesComProduto|fetch)\b|(?<![-\w])precos\b/g;

/**
 * What no price route's OWN walk may reach (type edges and the `@/` alias
 * walked): the engine, the price task, a run's page, the parts writer, the
 * feed provider, the daily step, the lease I/O, the feed send and the one
 * listings caller — the last NOT on the shared App Hosting list (the label
 * route's run reaches it), so it is pinned here, per route.
 */
const NUNCA_NAS_ROTAS_DE_PRECO = [
  MOTOR_DE_ESCRITA,
  'lib/amazon/preco/processarPreco.ts',
  'lib/amazon/preco/execucaoPreco.ts',
  'lib/amazon/preco/divergenciasPrecoFirestore.ts',
  'lib/amazon/preco/provedorLotePreco.ts',
  'lib/amazon/preco/backstopPreco.ts',
  'lib/amazon/feeds/vezFeedFirestore.ts',
  'lib/amazon/feeds/enviarFeed.ts',
  CHAMADOR_DOS_LISTINGS,
];

/** Why one price route's own walk breaks its rules; empty when it does not. */
function violacoesDaRotaDePreco(rota: string, ler: LeitorDeFonte): string[] {
  const fecho = fechoDeImportacoes([rota], ler, resolverAliasDoApp(ler));
  return [
    ...violacoesDoAppHosting(fecho),
    ...NUNCA_NAS_ROTAS_DE_PRECO.filter((proibido) => fecho.arquivos.includes(proibido)).map(
      (proibido) => `reaches ${proibido}`,
    ),
  ];
}

/**
 * (PR 13-g) The price pair, the preview flag and their readers: what no App
 * Hosting file may NAME, comments included, but the two modules that DEFINE
 * them ({@link DEFINEM_O_PAR_DE_PRECO}). App-wide, so a later route that never
 * imports `preco/` is held to it too.
 */
const PAR_DE_PRECO_NO_APP_HOSTING =
  /\b(?:AMAZON_MODO_PRECO|AMAZON_CANARIO_PRECO|AMAZON_PRECO_SO_VALIDACAO|PRECO_SO_VALIDACAO_ENV|valvulaPrecoEfetiva|lerPrecoSoValidacaoAmazon|soValidacaoDoDespachoPrecoAmazon)\b/;
const DEFINEM_O_PAR_DE_PRECO = ['lib/amazon/core/valvulas.ts', 'lib/amazon/env.ts'];

/** Any flow's valve readers: on the union walk, only the valves' own module names them. */
const LEITORES_DE_VALVULA =
  /\b(?:lerValvula|decidirAlvo|decidirLote|lerModo|lerCanario|VALVULA_ENV_AMAZON|CANARIO_ENV_AMAZON)\b/;

/**
 * Which files the walk from `entradas` reaches (type edges and the `@/` alias
 * walked) name the price pair outside its definers, or, with `leitores`, a
 * valve reader outside the valves' module; empty when none does.
 */
function nomeiamValvulasNoAppHosting(
  entradas: readonly string[],
  ler: LeitorDeFonte,
  leitores: boolean,
): string[] {
  const { arquivos } = fechoDeImportacoes(entradas, ler, resolverAliasDoApp(ler));
  return arquivos.flatMap((arquivo) => {
    const texto = ler(arquivo) ?? '';
    return [
      ...(!DEFINEM_O_PAR_DE_PRECO.includes(arquivo) && PAR_DE_PRECO_NO_APP_HOSTING.test(texto)
        ? [`${arquivo} names the price pair`]
        : []),
      ...(leitores && arquivo !== 'lib/amazon/core/valvulas.ts' && LEITORES_DE_VALVULA.test(texto)
        ? [`${arquivo} names a valve reader`]
        : []),
    ];
  });
}

describe('the step-13 price route guards (13-g)', () => {
  it('★ the four price routes are EVERY route that imports preco/ (a new one reds until it is listed here and held to these guards), and each imports exactly their body', () => {
    // IMPORTADORES_DE_PRECO is itself DERIVED (its own test scans every file of
    // the app), so a route importing preco/ lands there first, then reds here.
    const rotas = ROTAS_DE_PRECO.map(([rota]) => rota);
    expect(new Set(rotas).size).toBe(4);
    expect(
      Object.keys(IMPORTADORES_DE_PRECO)
        .filter((a) => a.startsWith('app/'))
        .sort(),
    ).toEqual([...rotas].sort());
    for (const rota of rotas) {
      expect(IMPORTADORES_DE_PRECO[rota], rota).toEqual(['@/lib/amazon/preco/envioManualPreco']);
      expect(lerDoApp(rota), rota).not.toBeNull();
    }
    // NEAR-MISS: that scan sees a route's alias import of preco/, and not a
    // sibling folder that merely starts the same way.
    expect(IMPORTA_PRECO.test('@/lib/amazon/preco/envioManualPreco')).toBe(true);
    expect(IMPORTA_PRECO.test('@/lib/amazon/precos/envioManualPreco')).toBe(false);
  });

  it(
    '★ the body is imported by the four routes ALONE — no sibling, no root, no functions file — and is classified exactly: I/O, App-Hosting-reachable, no writer, not pure',
    { timeout: 30_000 },
    () => {
      const corpo = `lib/amazon/${ARQUIVO_ROTAS_DE_PRECO}`;
      const importam = fontesDeProducaoDoApp()
        .map((p) => [relApp(p), readFileSync(p, 'utf8')] as const)
        .filter(([arquivo, texto]) => importaModulo(arquivo, texto, corpo.slice(0, -'.ts'.length)))
        .map(([arquivo]) => arquivo)
        .sort();
      expect(importam).toEqual(ROTAS_DE_PRECO.map(([rota]) => rota).sort());
      expect(Object.keys(E_S_EM_PRECO)).toContain(ARQUIVO_ROTAS_DE_PRECO);
      expect(PRECO_NO_APP_HOSTING).toContain(ARQUIVO_ROTAS_DE_PRECO);
      expect(MODULOS_DE_PRECO_FORA_DO_APP_HOSTING).not.toContain(corpo);
      expect(PROIBIDOS_NO_APP_HOSTING).not.toContain(corpo);
      expect(Object.keys(ESCRITORES_EM_PRECO)).not.toContain(ARQUIVO_ROTAS_DE_PRECO);
      expect(PRECO_PUROS).not.toContain(ARQUIVO_ROTAS_DE_PRECO);
      // The functions bundle never carries it: no functions root reaches it.
      const raizes = fontesDasFuncoes().map(relApp);
      expect(fechoDeImportacoes(raizes, lerDoApp).arquivos).not.toContain(corpo);
      // NEAR-MISS: the import scan sees the body's specifier from a route's place.
      expect(
        importaModulo(
          'app/api/marketplace/amazon/x/route.ts',
          "import { y } from '@/lib/amazon/preco/envioManualPreco';",
          corpo.slice(0, -'.ts'.length),
        ),
      ).toBe(true);
    },
  );

  it('★ no route, body, claim module or selection read NAMES a write valve, a canary list or the preview flag — comments included', () => {
    for (const arquivo of ARQUIVOS_DAS_ROTAS_DE_PRECO) {
      const texto = lerDoApp(arquivo) ?? '';
      expect(texto, arquivo).not.toBe('');
      expect(texto.match(VALVULAS_NAS_ROTAS_DE_PRECO) ?? [], arquivo).toEqual([]);
    }
    // Anti-vacuity: the body DOES read the read switch, by its own names.
    const corpo = lerDoApp(`lib/amazon/${ARQUIVO_ROTAS_DE_PRECO}`) ?? '';
    expect(corpo).toContain('lerChaveDeChamadasAmazon(');
    expect(corpo).toContain('registrarChamadaBloqueadaAmazon(');
  });

  it('the valve scan flags each name it exists for, in prose too, and nothing alike (near-misses)', () => {
    for (const [fonte, achado] of [
      ['const v = lerValvula(FLUXO_AMAZON.preco, a);', 'lerValvula'],
      ['decidirAlvo(v, contaId, sku)', 'decidirAlvo'],
      ['decidirLote(v)', 'decidirLote'],
      ['lerModo(x)', 'lerModo'],
      ['lerCanario(x, t)', 'lerCanario'],
      ['a[VALVULA_ENV_AMAZON.preco]', 'VALVULA_ENV_AMAZON'],
      ['a[CANARIO_ENV_AMAZON.preco]', 'CANARIO_ENV_AMAZON'],
      ["a['AMAZON_MODO_PRECO']", 'AMAZON_MODO_PRECO'],
      ['a.AMAZON_CANARIO_PRECO', 'AMAZON_CANARIO_PRECO'],
      ['// never reads AMAZON_PRECO_SO_VALIDACAO', 'AMAZON_PRECO_SO_VALIDACAO'],
      ['a[PRECO_SO_VALIDACAO_ENV]', 'PRECO_SO_VALIDACAO_ENV'],
      ['valvulaPrecoEfetiva(v, f)', 'valvulaPrecoEfetiva'],
      ['lerPrecoSoValidacaoAmazon(a)', 'lerPrecoSoValidacaoAmazon'],
      ['soValidacaoDoDespachoPrecoAmazon(a, l)', 'soValidacaoDoDespachoPrecoAmazon'],
      // Another flow's pair is no less a valve.
      ["a['AMAZON_MODO_ESTOQUE']", 'AMAZON_MODO_ESTOQUE'],
    ] as const) {
      expect(fonte.match(VALVULAS_NAS_ROTAS_DE_PRECO), fonte).toEqual([achado]);
    }
    // NEAR-MISS: the read switch, the queue valve and the flow names are none of those.
    expect(
      'lerChaveDeChamadasAmazon(a); CHAMADAS_ENV_AMAZON; AMAZON_CHAMADAS; AMAZON_TASKS_DISABLED; FLUXO_AMAZON.preco; deps.filaDesligada; alvoValido(f, s);'.match(
        VALVULAS_NAS_ROTAS_DE_PRECO,
      ),
    ).toBeNull();
  });

  it('★ neither a route, their body nor the selection read names a way to reach Amazon, a price computation, the task’s, a page’s, the provider’s, the daily step’s or the re-kick’s entry, or the anchor list', () => {
    const naoDaExecucao = ARQUIVOS_DAS_ROTAS_DE_PRECO.filter(
      (a) => a !== 'lib/amazon/preco/inicioExecucaoPreco.ts',
    );
    expect(naoDaExecucao).toHaveLength(ARQUIVOS_DAS_ROTAS_DE_PRECO.length - 1);
    for (const arquivo of naoDaExecucao) {
      const codigo = semComentarios(lerDoApp(arquivo) ?? '');
      expect(codigo, arquivo).not.toBe('');
      expect(codigo.match(PROIBIDOS_NAS_ROTAS_DE_PRECO) ?? [], arquivo).toEqual([]);
    }
    // Anti-vacuity: the body enqueues through the producer's batch, after its
    // payload's own parse, and calls the claim, the status and the cancel.
    const corpo = semComentarios(lerDoApp(`lib/amazon/${ARQUIVO_ROTAS_DE_PRECO}`) ?? '');
    expect(corpo).toContain('.enfileirarLote(');
    expect(corpo).toContain('tarefaPrecoSkuAmazonSchema.parse(');
    expect(corpo).toContain('iniciarExecucaoPrecoAmazon(');
    expect(corpo).toContain('resumoExecucaoPrecoAmazon(');
    expect(corpo).toContain('cancelarExecucaoPrecoAmazon(');
    expect(corpo).toContain('lerSelecaoManualAmazon(');
    expect(corpo).toContain('skuAlvoAmazon(');
    // The route PATHS are strings of the body, and not the price map.
    expect(corpo).toContain('atualizar-precos/status');
  });

  it('the Amazon/price scan flags what it exists for, and nothing alike (near-misses)', () => {
    for (const [fonte, achado] of [
      ['await loadAmazonContext(db, id, d)', 'loadAmazonContext'],
      ['await fetch(url)', 'fetch'],
      ['await lerListingComTaxaNaAmazon(c, s)', 'lerListingComTaxaNaAmazon'],
      ['await enviarOfertaNaAmazon(c, s)', 'enviarOfertaNaAmazon'],
      ["import { x } from '../listings/listingsAmazon';", 'listingsAmazon'],
      ["import { x } from '../feeds/vezFeedFirestore';", 'vezFeedFirestore'],
      ['const f = faixaDePrecoAmazon(fontes, tabelas);', 'faixaDePrecoAmazon'],
      ['mesmoPrecoEmReais(a, b)', 'mesmoPrecoEmReais'],
      ['const c = centavosDeReais(p);', 'centavosDeReais'],
      ['patchOfertaAmazon(o, t)', 'patchOfertaAmazon'],
      ['await processarPrecoSkuAmazon(t, d)', 'processarPrecoSkuAmazon'],
      ['await retomarExecucaoPrecoAmazon(db, c, d)', 'retomarExecucaoPrecoAmazon'],
      ['const p = produto.precos;', 'precos'],
      ["q.select('precos')", 'precos'],
    ] as const) {
      expect(fonte.match(PROIBIDOS_NAS_ROTAS_DE_PRECO), fonte).toEqual([achado]);
    }
    // NEAR-MISS: a route path, the switch, the claim's own entries, the SKU's
    // path check and the target grammar are none of those.
    expect(
      "const r = 'atualizar-precos/cancelar'; '/api/marketplace/amazon/enviar-precos'; lerChaveDeChamadasAmazon(a); iniciarExecucaoPrecoAmazon(d); skuTemCaminhoAmazon(s); skuAlvoAmazon(f, s); const precosAtualizados = 1;".match(
        PROIBIDOS_NAS_ROTAS_DE_PRECO,
      ),
    ).toBeNull();
  });

  // (The transaction call is named by no file of the app at all: the guard above.)
  it('★ neither a route, their body nor the selection read makes a Firestore write, names an aviso writer, the run’s one write, the parts writer or a run or lease handle: the claim and the cancel are the body’s only writes, through the claim module', () => {
    const outraEscrita =
      /\b(?:escreverAviso|resolverAviso|sincronizarAvisoConta\w*|escreverExecucaoPrecoAmazon|gravarParteDivergenciaPrecoAmazon|gravarEnvioListingAmazon|precoAmazonCollection|divergenciaPrecoAmazonCollection|vezFeedAmazonCollection)\b/;
    const semExecucao = ARQUIVOS_DAS_ROTAS_DE_PRECO.filter(
      (a) => a !== 'lib/amazon/preco/inicioExecucaoPreco.ts',
    );
    for (const arquivo of semExecucao) {
      const codigo = semComentarios(lerDoApp(arquivo) ?? '');
      expect(codigo.match(ESCRITA_FIRESTORE_EM_FEEDS) ?? [], arquivo).toEqual([]);
      expect(codigo, arquivo).not.toMatch(outraEscrita);
      expect(codigo, arquivo).not.toMatch(/\.\s*set\s*\(\s*(?:ref|doc)/);
    }
    // The claim module writes only through the run's one write.
    const claim = semComentarios(lerDoApp('lib/amazon/preco/inicioExecucaoPreco.ts') ?? '');
    expect(claim.match(ESCRITA_FIRESTORE_EM_FEEDS) ?? []).toEqual([]);
    expect(claim).toMatch(/\bescreverExecucaoPrecoAmazon\(/);
    // NEAR-MISS: a direct write and the run's one write by name are seen.
    expect(
      'await ref.update(x, { lastUpdateTime });'.match(ESCRITA_FIRESTORE_EM_FEEDS),
    ).not.toBeNull();
    expect('await escreverExecucaoPrecoAmazon(db, c, d);').toMatch(outraEscrita);
    expect('await sincronizarAvisoContaListingsAmazon(db, d, p);').toMatch(outraEscrita);
  });

  it('★ each route file is THIN: PERM.integracao.write (never a read, pedido or frete bit), its one method, its one body function — and only the two that enqueue bind the jobs queue’s valve, region and their producer', () => {
    for (const [rota, metodo, funcao] of ROTAS_DE_PRECO) {
      const codigo = semComentarios(lerDoApp(rota) ?? '');
      expect(codigo, rota).toContain('verifyCaller(req, PERM.integracao.write)');
      expect(codigo, rota).not.toMatch(/PERM\.(?:pedido|frete)|PERM\.integracao\.read/);
      expect(codigo, rota).toMatch(new RegExp(`export async function ${metodo}\\(`));
      expect(codigo.match(/export async function (?:GET|POST|PUT|PATCH|DELETE)\(/g), rota).toEqual([
        `export async function ${metodo}(`,
      ]);
      expect(codigo.split(`${funcao}(`).length - 1, rota).toBe(1);
      const produtor = ROTAS_DE_PRECO_QUE_ENFILEIRAM[rota];
      if (produtor === undefined) {
        // The status and the cancel enqueue nothing: no producer, no region, no queue valve.
        expect(codigo, rota).not.toMatch(
          /\b(?:produtorDa\w+|regiaoDaFila\w+|fila\w*Desligada\w*)\b/,
        );
        expect(codigo, rota).not.toContain('@/lib/firebase/filaLeitura');
      } else {
        expect(codigo, rota).toContain(`produtor: ${produtor},`);
        expect(codigo, rota).toContain('filaDesligada: filaLotesDesligadaAmazon(),');
        expect(codigo, rota).toContain('regiao: regiaoDaFilaLeituraAmazon,');
        // Never the stock queue's.
        expect(codigo, rota).not.toMatch(
          /\b(?:produtorDaFilaEstoqueAmazon|filaEstoqueDesligadaAmazon)\b/,
        );
      }
    }
    // The run is claimed for THE CALLER.
    const inicio = semComentarios(lerDoApp(ROTAS_DE_PRECO[1][0]) ?? '');
    expect(inicio).toContain('iniciarAtualizacaoPrecosAmazon(req, auth.caller.uid,');
  });

  it(
    '★ each price route’s OWN walk (type edges, the @/ alias) reaches the body, the claim module, the selection read and the producers — never the engine, the price task, a run’s page, the parts writer, the provider, the daily step, the lease I/O, the feed send or the one listings caller',
    { timeout: 30_000 },
    () => {
      const uniao = entradasDaUniaoDoAppHosting();
      for (const [rota] of ROTAS_DE_PRECO) {
        expect(uniao, rota).toContain(rota);
        expect(violacoesDaRotaDePreco(rota, lerDoApp), rota).toEqual([]);
        const fecho = fechoDeImportacoes([rota], lerDoApp, resolverAliasDoApp(lerDoApp));
        expect(fecho.arquivos, rota).toEqual(
          expect.arrayContaining([
            rota,
            `lib/amazon/${ARQUIVO_ROTAS_DE_PRECO}`,
            'lib/amazon/preco/inicioExecucaoPreco.ts',
            'lib/amazon/preco/execucaoPrecoFirestore.ts',
            'lib/amazon/preco/produtorPreco.ts',
            'lib/amazon/preco/tarefaPreco.ts',
            'lib/amazon/listings/selecaoManual.ts',
            'lib/amazon/listings/produtorListing.ts',
          ]),
        );
        // Only the two that enqueue reach the App Hosting root that binds the producers.
        expect(fecho.arquivos.includes(ARQUIVO_RAIZ_DA_FILA), rota).toBe(
          ROTAS_DE_PRECO_QUE_ENFILEIRAM[rota] !== undefined,
        );
        for (const proibido of NUNCA_NAS_ROTAS_DE_PRECO) {
          expect(fecho.arquivos, `${rota} ${proibido}`).not.toContain(proibido);
        }
        // No file it reaches names the write client, or calls the listings or feed helpers.
        expect(
          fecho.arquivos.filter((a) => nomeiaClienteDeEscrita(lerDoApp(a) ?? '')),
          rota,
        ).toEqual([]);
        expect(
          fecho.arquivos
            .filter((a) => nomeiaOsListings(lerDoApp(a) ?? ''))
            .filter((a) => !NOMEIAM_LISTINGS_SEM_CHAMAR.includes(a)),
          rota,
        ).toEqual([]);
        expect(
          fecho.arquivos
            .filter((a) => nomeiaOsFeeds(lerDoApp(a) ?? ''))
            .filter((a) => !NOMEIAM_FEEDS_SEM_CHAMAR.includes(a)),
          rota,
        ).toEqual([]);
      }
    },
  );

  it(
    '★ (13-g mutation 6) a price route importing the lease I/O, the task, a page, the provider, the daily step or the one listings caller is refused by its walk; NEAR-MISS: one importing the producer or the payload passes',
    { timeout: 30_000 },
    () => {
      const STATUS = ROTAS_DE_PRECO[2][0];
      const comImportacao = (alvo: string) => {
        const ler: LeitorDeFonte = (caminho) =>
          caminho === STATUS
            ? `${lerDoApp(STATUS) ?? ''}\nimport { x } from '@/lib/amazon/${alvo}';\nexport const y = x;\n`
            : lerDoApp(caminho);
        return violacoesDaRotaDePreco(STATUS, ler);
      };
      for (const proibido of NUNCA_NAS_ROTAS_DE_PRECO) {
        const alvo = proibido.slice('lib/amazon/'.length, -'.ts'.length);
        expect(comImportacao(alvo), alvo).toContain(`reaches ${proibido}`);
      }
      // The one listings caller is on THIS list, not the shared one: the shared
      // walk alone would let it through.
      expect(PROIBIDOS_NO_APP_HOSTING).not.toContain(CHAMADOR_DOS_LISTINGS);
      expect(comImportacao('preco/produtorPreco')).toEqual([]);
      expect(comImportacao('preco/tarefaPreco')).toEqual([]);
      expect(comImportacao('listings/produtorListing')).toEqual([]);
    },
  );

  it(
    '★ APP-WIDE, comments included: no file the App Hosting union walk reaches names the price pair or the preview flag but their two definers, nor a valve reader but the valves’ module; the label route’s own walk names the price pair nowhere either (NEAR-MISS: a new route reading `process.env.AMAZON_MODO_PRECO`, or one whose body outside preco/ calls `lerValvula`, is flagged)',
    { timeout: 30_000 },
    () => {
      const uniao = entradasDaUniaoDoAppHosting();
      expect(nomeiamValvulasNoAppHosting(uniao, lerDoApp, true)).toEqual([]);
      expect(nomeiamValvulasNoAppHosting([ARQUIVO_ROTA_ETIQUETA], lerDoApp, false)).toEqual([]);
      // Anti-vacuity: the walk reaches both definers and the root that binds the
      // price producers, and each definer names what it defines.
      const { arquivos } = fechoDeImportacoes(uniao, lerDoApp, resolverAliasDoApp(lerDoApp));
      expect(arquivos).toEqual(
        expect.arrayContaining([...DEFINEM_O_PAR_DE_PRECO, ARQUIVO_RAIZ_DA_FILA]),
      );
      for (const definidor of DEFINEM_O_PAR_DE_PRECO) {
        expect(lerDoApp(definidor) ?? '', definidor).toMatch(PAR_DE_PRECO_NO_APP_HOSTING);
      }
      expect(lerDoApp('lib/amazon/core/valvulas.ts') ?? '').toMatch(LEITORES_DE_VALVULA);
      // NEAR-MISS: a new route that imports nothing of preco/ is held to it too.
      const ROTA_NOVA = 'app/api/marketplace/amazon/x/route.ts';
      const CORPO_NOVO = 'lib/amazon/x/corpo.ts';
      const com =
        (fontes: Readonly<Record<string, string>>): LeitorDeFonte =>
        (caminho) =>
          fontes[caminho] ?? lerDoApp(caminho);
      expect(
        nomeiamValvulasNoAppHosting(
          [...uniao, ROTA_NOVA],
          com({ [ROTA_NOVA]: 'export const modo = process.env.AMAZON_MODO_PRECO;\n' }),
          true,
        ),
      ).toEqual([`${ROTA_NOVA} names the price pair`]);
      expect(
        nomeiamValvulasNoAppHosting(
          [...uniao, ROTA_NOVA],
          com({
            [ROTA_NOVA]: "import { ler } from '@/lib/amazon/x/corpo';\nexport const v = ler;\n",
            [CORPO_NOVO]:
              "import { lerValvula } from '../core/valvulas';\nexport const ler = (a: never) => lerValvula('preco', a);\n",
          }),
          true,
        ),
      ).toEqual([`${CORPO_NOVO} names a valve reader`]);
      // …and the stock pair or the read switch is not the price pair.
      expect(
        nomeiamValvulasNoAppHosting(
          [...uniao, ROTA_NOVA],
          com({
            [ROTA_NOVA]:
              'export const m = [process.env.AMAZON_MODO_ESTOQUE, process.env.AMAZON_CHAMADAS];\n',
          }),
          true,
        ),
      ).toEqual([]);
    },
  );
});

describe('the step-2b capture sanitizer guards', () => {
  it('the sanitizer cannot reach a network, a process, a token or Firestore', () => {
    const fontes = arquivosTs(RAIZ_LIB)
      .filter((p) => !ehTeste(p))
      .map(relApp);
    const entradas = [
      ...fontes.filter(
        (p) => p.startsWith('lib/amazon/sanitizacao/') || p.startsWith('lib/amazon/fixtures/'),
      ),
      'scripts/sanitizar.ts',
    ];
    expect(violacoesDoSanitizador(entradas, lerDoApp)).toEqual([]);
    // Anti-vacuity: the walk reached the script, the run, the faker and the
    // redactor, walked the allow-listed package, and saw real imports.
    const fecho = fechoDeImportacoes(entradas, lerDoApp, resolverPacoteDoSanitizador);
    expect(fecho.arquivos).toEqual(
      expect.arrayContaining([
        'scripts/sanitizar.ts',
        'lib/amazon/sanitizacao/executar.ts',
        'lib/amazon/sanitizacao/escrita.ts',
        'lib/amazon/sanitizacao/falsificacao.ts',
        'lib/amazon/fixtures/piiScan.ts',
        'lib/amazon/core/redacao.ts',
        '../../packages/core/src/wire/index.ts',
        '../../packages/core/src/wire/prazo.ts',
        '../../packages/core/src/documents/index.ts',
      ]),
    );
    expect(fecho.externos).toEqual(expect.arrayContaining(['node:fs', 'node:crypto', 'zod']));
    expect(entradas.length).toBeGreaterThanOrEqual(12);
  });

  it('scripts/ is typechecked and linted: the tsconfig includes **/*.ts, the ESLint config ignores nothing of it', () => {
    expect(readFileSync(join(RAIZ_APP, 'tsconfig.json'), 'utf8')).toContain('"**/*.ts"');
    expect(readFileSync(join(RAIZ_APP, 'eslint.config.mjs'), 'utf8')).not.toMatch(/\bignores\b/);
    expect(existsSync(join(RAIZ_APP, 'scripts', 'sanitizar.ts'))).toBe(true);
    // No shebang: the script runs through `tsx` (package.json), never as an executable.
    expect(readFileSync(join(RAIZ_APP, 'scripts', 'sanitizar.ts'), 'utf8').startsWith('#!')).toBe(
      false,
    );
  });

  it('the committed corpus keeps its .prettierignore and .gitattributes lines', () => {
    const linhas = (arquivo: string) =>
      readFileSync(join(RAIZ_REPO, arquivo), 'utf8').split(/\r?\n/);
    expect(linhas('.prettierignore')).toContain(LINHA_WIRE_PRETTIER);
    expect(linhas('.gitattributes')).toContain(LINHA_WIRE_ATRIBUTOS);
    expect(existsSync(join(RAIZ_REPO, WIRE, 'README.md'))).toBe(true);
  });
});

// The guards above can only fail on a file that does not exist yet, so pin
// them on synthetic source text: each must flag what it exists to flag.
describe('the guards, on synthetic source', () => {
  const leitor =
    (arquivos: Readonly<Record<string, string>>): LeitorDeFonte =>
    (caminho) =>
      Object.hasOwn(arquivos, caminho) ? (arquivos[caminho] ?? null) : null;

  it('import closure: log.ts → formatoDaRef.ts and idConta.ts is accepted', () => {
    const fecho = fechoDeImportacoes(
      ['core/log.ts'],
      leitor({
        'core/log.ts':
          "import { versaoDaRef } from './formatoDaRef';\nimport { idDeContaValido } from './idConta';",
        'core/formatoDaRef.ts': 'export const x = 1;',
        'core/idConta.ts': 'export const y = 1;',
      }),
    );
    expect(fecho.arquivos).toEqual(['core/formatoDaRef.ts', 'core/idConta.ts', 'core/log.ts']);
    expect(fecho.externos.filter(proibidoNoFecho)).toEqual([]);
  });

  it('import closure: log.ts → refCredencial.ts is flagged, through the hash it imports', () => {
    const fecho = fechoDeImportacoes(
      ['core/log.ts'],
      leitor({
        'core/log.ts': "import { versaoDaRef } from './refCredencial';",
        'core/refCredencial.ts': "import { sha256Hex } from '@delfrance/data/admin';",
      }),
    );
    expect(fecho.externos.filter(proibidoNoFecho)).toEqual(['@delfrance/data/admin']);
  });

  it('import closure: valvulas.ts → idConta.ts and log.ts is accepted (the conta grammar, light)', () => {
    const fecho = fechoDeImportacoes(
      ['core/valvulas.ts'],
      leitor({
        'core/valvulas.ts':
          "import type { AmbienteAmazon } from '../env';\nimport { idDeContaValido } from './idConta';\nimport { registrarEventoAmazon } from './log';",
        'env.ts': "import { somarDiasCivis } from '@delfrance/core/datetime';",
        'core/idConta.ts': 'export const y = 1;',
        'core/log.ts': "import { idDeContaValido } from './idConta';",
      }),
    );
    expect(fecho.arquivos).toEqual([
      'core/idConta.ts',
      'core/log.ts',
      'core/valvulas.ts',
      'env.ts',
    ]);
    expect(fecho.externos.filter(proibidoNoFecho)).toEqual([]);
  });

  it("import closure: valvulas.ts → contas.ts is flagged, through Firestore's handle", () => {
    const recusado = fechoDeImportacoes(
      ['core/valvulas.ts'],
      leitor({
        'core/valvulas.ts': "import { idDeContaValido } from './contas';",
        'core/contas.ts':
          "import { integracaoCollection } from '@delfrance/data/admin/collections';",
      }),
    );
    expect(recusado.externos.filter(proibidoNoFecho)).toEqual([
      '@delfrance/data/admin/collections',
    ]);
  });

  it.each([
    ["import type { Firestore } from 'firebase-admin/firestore';", 'firebase-admin/firestore'],
    ["import { NextResponse } from 'next/server';", 'next/server'],
    ["import { x } from '@/lib/firebase/admin';", '@/lib/firebase/admin'],
    ["const m = await import('@delfrance/data/admin/cache');", '@delfrance/data/admin/cache'],
    ["export { y } from './sumiu';", '?core/sumiu'],
  ])('import closure flags %s', (fonte, esperado) => {
    const fecho = fechoDeImportacoes(['core/log.ts'], leitor({ 'core/log.ts': fonte }));
    expect(fecho.externos.filter(proibidoNoFecho)).toEqual([esperado]);
  });

  const IMPORTA_DO_LOGGER = "import { criarObservadorAmazon } from './log';\n";

  it.each([
    ['an inline observer', 'cliente({ onChamada: (e) => console.warn(e) })'],
    ['a forwarded one', 'cliente({ onChamada: deps.onChamada })'],
    ['the shorthand', 'cliente({ onChamada })'],
    ['a destructured one', 'const { onChamada } = deps;'],
    [
      'the raw event type',
      "import type { ChamadaAmazon } from '@delfrance/integrations-amazon-sp-api';",
    ],
    [
      'the call combined with an inline observer (&&)',
      `${IMPORTA_DO_LOGGER}cliente({ onChamada: criarObservadorAmazon({ conta }) && ((e) => console.warn(e.corpo)) })`,
    ],
    [
      'the call combined with a forwarded one (||)',
      `${IMPORTA_DO_LOGGER}cliente({ onChamada: criarObservadorAmazon({ conta }) || deps.x, x: 1 })`,
    ],
    [
      'an unbalanced call',
      `${IMPORTA_DO_LOGGER}cliente({ onChamada: criarObservadorAmazon({ conta: f(") })`,
    ],
    [
      'a local function of the same name',
      'const criarObservadorAmazon = (o) => (e) => console.log(e.corpo);\n' +
        'cliente({ onChamada: criarObservadorAmazon({ conta }) });',
    ],
    [
      'the name imported from elsewhere',
      "import { criarObservadorAmazon } from './outro/log';\n" +
        'cliente({ onChamada: criarObservadorAmazon({ conta }) });',
    ],
    [
      'another export renamed to the name',
      "import { linhaDaChamada as criarObservadorAmazon } from './log';\n" +
        'cliente({ onChamada: criarObservadorAmazon({ conta }) });',
    ],
    [
      'a parameter that shadows the import',
      `${IMPORTA_DO_LOGGER}function f(criarObservadorAmazon) { return cliente({ onChamada: criarObservadorAmazon({ conta }) }); }`,
    ],
  ])('seam flags %s', (_caso, fonte) => {
    expect(violacoesDoSeam('lib/amazon/core/contexto.ts', fonte).length).toBeGreaterThan(0);
  });

  it('seam accepts criarObservadorAmazon(…) imported from the logger, and exempts the logger itself', () => {
    expect(
      violacoesDoSeam(
        'lib/amazon/core/contexto.ts',
        "import { type LoggerAmazon, criarObservadorAmazon } from './log';\n" +
          'cliente({\n  onChamada: criarObservadorAmazon({ ...deps.registro, logger, conta: id }),\n  x: 1,\n});',
      ),
    ).toEqual([]);
    expect(
      violacoesDoSeam(
        'lib/amazon/conta/conectar.ts',
        "import { criarObservadorAmazon } from '../core/log';\n" +
          'trocar({ codigo, onChamada: criarObservadorAmazon({ logger, conta: f(")") }) })',
      ),
    ).toEqual([]);
    expect(
      violacoesDoSeam(
        'app/x/route.ts',
        "import { criarObservadorAmazon } from '@/lib/amazon/core/log';\n" +
          'trocar({ onChamada: criarObservadorAmazon({ logger, conta: id }) })',
      ),
    ).toEqual([]);
    // Near-miss: the same call, but the import path is relative to ANOTHER directory.
    expect(
      violacoesDoSeam(
        'app/x/route.ts',
        "import { criarObservadorAmazon } from './log';\n" +
          'trocar({ onChamada: criarObservadorAmazon({ logger, conta: id }) })',
      ),
    ).toHaveLength(1);
    expect(
      violacoesDoSeam(ARQUIVO_DO_LOGGER, 'export function f(e: ChamadaAmazon) { onChamada(e); }'),
    ).toEqual([]);
    // A longer name that merely contains the type's name is not the type.
    expect(violacoesDoSeam('app/x/route.ts', 'type R = ResultadoChamadaAmazon;')).toEqual([]);
  });

  it('`.message` in a logger call is flagged; outside one, or `.name` inside one, is not', () => {
    expect(mensagensLogadas('x.ts', "logger.warn('falhou', { erro: err.message });")).toHaveLength(
      1,
    );
    expect(
      mensagensLogadas('x.ts', "deps.logger?.warn('m', { e: (err as Error).message })"),
    ).toHaveLength(1);
    expect(
      mensagensLogadas('x.ts', "LOGGER_STDOUT_AMAZON.error('m', { e: x.message })"),
    ).toHaveLength(1);
    // Unbalanced: read to the end, fail closed.
    expect(mensagensLogadas('x.ts', "logger.info('m', { a: f(')' }, err.message")).toHaveLength(1);
    // The non-call writers, the untyped adapter, and a logger under another name.
    for (const fonte of [
      "registrarEventoAmazon(logger, 'chamada-bloqueada', 'INFO', 'm', { e: err.message });",
      'registrarChamadaBloqueadaAmazon(logger, { rota: err.message, valor });',
      'registrarValvulaAmazon(logger, valvula, { idTarefa: err.message });',
      "registrarPoll(deps, conta, 'WARNING', 'm', { e: err.message });",
      "warnNaoTipado(deps.logger).warn('m', { e: err.message });",
      "registro.error('m', { e: err.message });",
    ]) {
      expect(mensagensLogadas('x.ts', fonte), fonte).toHaveLength(1);
    }
    expect(
      mensagensLogadas(
        'x.ts',
        "registrarEventoAmazon(logger, 'chamada-bloqueada', 'INFO', 'm', { e: err.name });",
      ),
    ).toEqual([]);
    // Near-misses.
    expect(mensagensLogadas('x.ts', "logger.warn('falhou', { erro: err.name });")).toEqual([]);
    expect(
      mensagensLogadas(
        'x.ts',
        "const m = err.message;\nlogger.warn('a mensagem (message) não', {});",
      ),
    ).toEqual([]);
  });

  it('a seller id in a logger call is flagged — by value, by key, in the message, under all five spellings', () => {
    for (const fonte of [
      "logger.warn('m', { s: p.sellerId });",
      "logger.info('m', { selling_partner_id: conta.selling_partner_id });",
      "deps.logger?.error('m', { SellerId });",
      "registrarEventoAmazon(logger, 'tarefa', 'ERROR', 'm', { v: payload.sellerId }, {});",
      'registrarChamadaBloqueadaAmazon(logger, { rota: sellerId, valor });',
      'LOGGER_STDOUT_AMAZON.info(`sellerId ${x}`);',
      "logger.info('m', { a: f(')' }, sellerId",
      "logger.warn('m', { integracaoId, vendedor: sellingPartnerId });",
      "logger.error('m', { s: SellingPartnerId });",
      "registrarPoll(deps, conta, 'INFO', 'm', { v: contexto.conta.selling_partner_id });",
    ]) {
      expect(sellersLogados('x.ts', fonte), fonte).toHaveLength(1);
    }
  });

  it('near-miss: the seller id OUTSIDE a logger call, or a longer word, is not flagged', () => {
    expect(
      sellersLogados(
        'x.ts',
        "const ids = await contasPorSellingPartnerId(db, payload.sellerId);\nlogger.error('m', { contas: ids.join(',') });",
      ),
    ).toEqual([]);
    expect(sellersLogados('x.ts', "logger.info('m', { sellerIdade: 1, vendedor: 'x' });")).toEqual(
      [],
    );
    // A longer name holding a spelling, inside a logger call's arguments.
    expect(
      sellersLogados(
        'x.ts',
        "logger.warn('m', { valido: sellingPartnerIdValido(x), n: contasPorSellingPartnerId(db, x).length });",
      ),
    ).toEqual([]);
  });

  it('the searchOrders caller scan finds every call shape, and nothing alike', () => {
    for (const fonte of [
      'await buscarPedidosAtualizados(contexto.cliente, filtro);',
      'await buscarPedidosADespachar(contexto.cliente, filtro);',
      'cliente.get({ operacao: x, caminho: CAMINHO_SEARCH_ORDERS, schema });',
      "cliente.get({ operacao: x, caminho: '/orders/2026-01-01/orders', schema });",
      'cliente.get({ operacao: `searchOrders`, caminho: c, schema });',
      'const { buscarPedidosAtualizados: b } = pacote;',
      // A direct read built from the package's own exports, with a template path.
      'contexto.cliente.get({ operacao: OPERACAO_SEARCH_ORDERS, caminho: `/orders/${V}/orders`, query, schema: x });',
      'cliente.get({ operacao: op, caminho: `/orders/${V}/orders`, query, schema: respostaSearchOrdersSchema });',
    ]) {
      expect(nomeiaSearchOrders(fonte), fonte).toBe(true);
    }
    for (const fonte of [
      '// buscarPedidosAtualizados(contexto.cliente, filtro)',
      "const caminho = '/orders/2026-01-01/orders/' + id;",
      'const caminho = `/orders/2026-01-01/orders/${id}`;',
      'const corpo = searchOrdersBr();',
      'buscarPedidosAtualizadosV2(cliente);',
      'buscarPedidosADespacharAmazon(cliente);',
      'const op = OPERACAO_SEARCH_ORDERS_V2;',
      'respostaSearchOrdersSchemaAntiga.parse(corpo);',
    ]) {
      expect(nomeiaSearchOrders(fonte), fonte).toBe(false);
    }
  });

  it('the getOrder caller scan finds every call shape, and nothing alike (5-d)', () => {
    for (const fonte of [
      'await buscarPedido(contexto.cliente, payload.amazonOrderId);',
      'const { buscarPedido: b } = pacote;',
      'cliente.get({ operacao: x, caminho: caminhoGetOrder(id), schema });',
      'cliente.get({ operacao: OPERACAO_GET_ORDER, caminho: c, schema });',
      'cliente.get({ operacao: op, caminho: c, schema: respostaGetOrderSchema });',
      "cliente.get({ operacao: 'getOrder', caminho: c, schema });",
      'cliente.get({ operacao: `getOrder`, caminho: c, schema });',
    ]) {
      expect(nomeiaGetOrder(fonte), fonte).toBe(true);
    }
    for (const fonte of [
      '// buscarPedido(contexto.cliente, id)',
      '/* caminhoGetOrder(id) */',
      'buscarPedidosAtualizados(cliente, filtro);',
      'const corpo = getOrderBr();',
      'const op = OPERACAO_GET_ORDER_V2;',
      "const nome = 'getOrders';",
      'buscarPedidoAmazon(cliente);',
    ]) {
      expect(nomeiaGetOrder(fonte), fonte).toBe(false);
    }
  });

  it('the WriteBatch scan finds a batch opened in code, and nothing alike (5-d)', () => {
    for (const fonte of ['const lote = db.batch();', 'db . batch ( )', 'firestore.batch()']) {
      expect(abreLote(fonte), fonte).toBe(true);
    }
    for (const fonte of [
      '// db.batch()',
      '/* um lote: db.batch() */',
      'batch() { return lote; }',
      'const lote = db.batches;',
      'criarBatch(db);',
    ]) {
      expect(abreLote(fonte), fonte).toBe(false);
    }
  });

  describe('the App Hosting closure guard (5-e)', () => {
    const ROTA = 'app/api/webhooks/amazon/route.ts';
    const RECEPTOR = 'lib/amazon/notificacoes/receptor.ts';
    const NOTIFICACAO = 'lib/amazon/notificacoes/notificacao.ts';
    const IMPORTADOR = 'lib/amazon/pedidos/importarPedido.ts';

    /** A three-hop app: the route → (alias) the receptor → the pipeline, which imports `fonte`. */
    function fechoCom(fonteDaNotificacao: string, extras: Record<string, string> = {}) {
      const ler = leitor({
        [ROTA]: "import { receber } from '@/lib/amazon/notificacoes/receptor';",
        [RECEPTOR]: "import { processar } from './notificacao';",
        [NOTIFICACAO]: fonteDaNotificacao,
        [IMPORTADOR]: 'export function importarPedidoAmazon() {}',
        [SEAM_DO_IMPORTADOR]: "import { importarPedidoAmazon } from '../pedidos/importarPedido';",
        ...extras,
      });
      return fechoDeImportacoes([ROTA], ler, resolverAliasDoApp(ler));
    }

    it('accepts the pipeline as it is: a structural port, schemas by type, no importer', () => {
      const fecho = fechoCom(
        "import type { recoverEnderecoFromCep } from '@delfrance/schemas';\nexport function processar() {}",
      );
      expect(violacoesDoAppHosting(fecho)).toEqual([]);
      // Anti-vacuity: the alias edge WAS walked, three hops deep.
      expect(fecho.arquivos).toEqual([ROTA, NOTIFICACAO, RECEPTOR].sort());
    });

    it('★ flags a TYPE-ONLY edge to the ViaCEP module (mutation 12: ViaCepClient imported by type)', () => {
      expect(
        violacoesDoAppHosting(fechoCom("import type { ViaCepClient } from '@delfrance/core/cep';")),
      ).toEqual(['imports @delfrance/core/cep']);
      expect(
        violacoesDoAppHosting(
          fechoCom("import { type ViaCepClient } from '@delfrance/core/cep/viaCep';"),
        ),
      ).toEqual(['imports @delfrance/core/cep/viaCep']);
    });

    it('★ flags the importer reached from the pipeline — by value, by type, or through the seam (mutation 5)', () => {
      for (const fonte of [
        "import { importarPedidoAmazon } from '../pedidos/importarPedido';",
        "import type { importarPedidoAmazon } from '../pedidos/importarPedido';",
      ]) {
        expect(violacoesDoAppHosting(fechoCom(fonte)), fonte).toEqual([`reaches ${IMPORTADOR}`]);
      }
      expect(
        violacoesDoAppHosting(fechoCom("import { DESTINO_TIPO_AMAZON } from './destinos';")).sort(),
      ).toEqual([`reaches ${IMPORTADOR}`, `reaches ${SEAM_DO_IMPORTADOR}`].sort());
    });

    it('★ flags the seam imported by a ROUTE through the alias', () => {
      const ler = leitor({
        [ROTA]: "import { importadorPedidoAmazon } from '@/lib/amazon/notificacoes/destinos';",
        [SEAM_DO_IMPORTADOR]: "import { importarPedidoAmazon } from '../pedidos/importarPedido';",
        [IMPORTADOR]: 'export function importarPedidoAmazon() {}',
      });
      expect(
        violacoesDoAppHosting(fechoDeImportacoes([ROTA], ler, resolverAliasDoApp(ler))).sort(),
      ).toEqual([`reaches ${IMPORTADOR}`, `reaches ${SEAM_DO_IMPORTADOR}`].sort());
    });

    it('★ flags the write ENGINE reached from a route, and node:crypto imported by any of its files (step 14, PR 14-d)', () => {
      expect(
        violacoesDoAppHosting(
          fechoCom("import { executarEscritaAmazon } from '../core/escrita';", {
            [MOTOR_DE_ESCRITA]: 'export function executarEscritaAmazon() {}',
          }),
        ),
      ).toEqual([`reaches ${MOTOR_DE_ESCRITA}`]);
      for (const espec of ['node:crypto', 'crypto']) {
        expect(
          violacoesDoAppHosting(fechoCom(`import { createHash } from '${espec}';`)),
          espec,
        ).toEqual([`imports ${espec}`]);
      }
      // NEAR-MISS: the Web Crypto global and a longer module name are no edge to it.
      expect(
        violacoesDoAppHosting(
          fechoCom("import { x } from 'crypto-js';\nconst d = globalThis.crypto;"),
        ),
      ).toEqual([]);
    });

    /** A one-edge app: `rota` imports `alvo` through the alias. */
    function fechoDaRotaCom(rota: string, alvo: string) {
      const ler = leitor({
        [rota]: `import type { X } from '@/${alvo.replace(/\.ts$/, '')}';`,
        [alvo]: 'export type X = 1;',
      });
      return fechoDeImportacoes([rota], ler, resolverAliasDoApp(ler));
    }

    it('★ (step 15, PR 15-d) a synthetic edge from the NF-e re-drive route to the write engine still fails the default list, while the label route’s list allows it', () => {
      const fecho = fechoDaRotaCom(
        'app/api/marketplace/amazon/enviar-nfe/route.ts',
        MOTOR_DE_ESCRITA,
      );
      expect(violacoesDoAppHosting(fecho)).toEqual([`reaches ${MOTOR_DE_ESCRITA}`]);
      expect(violacoesDoAppHosting(fecho, PROIBIDOS_NA_ROTA_ETIQUETA)).toEqual([]);
    });

    it.each([
      ['lib/amazon/agendamento/agendadorAgendamento.ts'],
      ['lib/amazon/agendamento/entradasAgendamento.ts'],
      ['lib/amazon/agendamento/processarAgendamento.ts'],
      ['lib/amazon/agendamento/tarefaAgendamento.ts'],
    ])('★ (step 15, PR 15-d) the default list refuses %s from any route', (alvo) => {
      expect(violacoesDoAppHosting(fechoDaRotaCom(ROTA, alvo))).toEqual([`reaches ${alvo}`]);
    });

    it.each([
      [SEAM_DO_IMPORTADOR],
      [IMPORTADOR],
      ['lib/amazon/nfe/processarNfe.ts'],
      ['lib/amazon/nfe/entregaAmazon.ts'],
      ['lib/amazon/nfe/conteudoNfe.ts'],
      ['lib/amazon/nfe/carimboFreteNfe.ts'],
      ['lib/amazon/agendamento/processarAgendamento.ts'],
      ['lib/amazon/agendamento/agendadorAgendamento.ts'],
      ['lib/amazon/agendamento/entradasAgendamento.ts'],
      ['lib/firebase/filaLeitura.ts'],
      ['lib/amazon/notificacoes/agendador.ts'],
      ['lib/amazon/nfe/agendadorNfe.ts'],
      ['lib/amazon/core/filaTarefas.ts'],
    ])('★ (step 15, PR 15-d) the label route’s list refuses %s', (alvo) => {
      expect(
        violacoesDoAppHosting(
          fechoDaRotaCom(ARQUIVO_ROTA_ETIQUETA, alvo),
          PROIBIDOS_NA_ROTA_ETIQUETA,
        ),
      ).toEqual([`reaches ${alvo}`]);
    });

    it.each([
      ["import type { ViaCepClient } from '@delfrance/core/cep';", '@delfrance/core/cep'],
      ["import { createHash } from 'node:crypto';", 'node:crypto'],
      ["import { createHash } from 'crypto';", 'crypto'],
    ])('★ (step 15, PR 15-d) the label route’s walk still flags %s', (fonte, espec) => {
      const ler = leitor({ [ARQUIVO_ROTA_ETIQUETA]: fonte });
      expect(
        violacoesDoAppHosting(
          fechoDeImportacoes([ARQUIVO_ROTA_ETIQUETA], ler, resolverAliasDoApp(ler)),
          PROIBIDOS_NA_ROTA_ETIQUETA,
        ),
      ).toEqual([`imports ${espec}`]);
    });

    it.each([
      [MOTOR_DE_ESCRITA],
      ['lib/amazon/agendamento/decisaoAgendamento.ts'],
      ['lib/amazon/agendamento/easyShipAmazon.ts'],
      ['lib/amazon/agendamento/executarAgendamento.ts'],
      ['lib/amazon/agendamento/tarefaAgendamento.ts'],
    ])('NEAR-MISS (step 15, PR 15-d): the label route’s list allows %s', (alvo) => {
      expect(
        violacoesDoAppHosting(
          fechoDaRotaCom(ARQUIVO_ROTA_ETIQUETA, alvo),
          PROIBIDOS_NA_ROTA_ETIQUETA,
        ),
      ).toEqual([]);
    });

    it('fails closed: an alias or a relative import that resolves to no file', () => {
      const ler = leitor({
        [ROTA]: "import { x } from '@/lib/amazon/sumiu';\nimport { y } from './tambem-sumiu';",
      });
      expect(
        violacoesDoAppHosting(fechoDeImportacoes([ROTA], ler, resolverAliasDoApp(ler))).sort(),
      ).toEqual(
        ['unresolved lib/amazon/sumiu', 'unresolved app/api/webhooks/amazon/tambem-sumiu'].sort(),
      );
    });

    it('the seam-importer and ViaCEP scans see every import shape, and nothing alike', () => {
      const alvo = SEAM_DO_IMPORTADOR.replace(/\.ts$/, '');
      expect(
        importaModulo(
          'functions/src/x.ts',
          "import { a } from '../../lib/amazon/notificacoes/destinos';",
          alvo,
        ),
      ).toBe(true);
      expect(
        importaModulo(
          'app/x/route.ts',
          "import type { a } from '@/lib/amazon/notificacoes/destinos';",
          alvo,
        ),
      ).toBe(true);
      expect(
        importaModulo(
          'lib/amazon/x/y.ts',
          "const m = await import('../notificacoes/destinos');",
          alvo,
        ),
      ).toBe(true);
      // NEAR-MISS: a longer name, or the pipeline beside it.
      expect(
        importaModulo(
          'lib/amazon/x/y.ts',
          "import { a } from '../notificacoes/destinosNovos';",
          alvo,
        ),
      ).toBe(false);
      expect(
        importaModulo(
          'lib/amazon/x/y.ts',
          "import { a } from '../notificacoes/notificacao';",
          alvo,
        ),
      ).toBe(false);
      expect(ehViaCep('@delfrance/core/cep')).toBe(true);
      expect(ehViaCep('@delfrance/core/cep/viaCep')).toBe(true);
      expect(ehViaCep('@delfrance/core/cepx')).toBe(false);
      expect(ehViaCep('@delfrance/core/region')).toBe(false);
    });
  });

  it('the SDK import guard flags another production file, and exempts tests and testing/', () => {
    const sdk = "import { FirebaseFunctionsError } from 'firebase-admin/functions';";
    expect(
      importadoresDoSdkDeTarefas([
        [IMPORTADOR_DO_SDK_DE_TAREFAS, sdk],
        ['notificacoes/receptor.ts', "import type { TaskQueue } from 'firebase-admin/functions';"],
        ['pedidos/poll.ts', "const m = await import('firebase-admin/functions');"],
      ]),
    ).toEqual([IMPORTADOR_DO_SDK_DE_TAREFAS, 'notificacoes/receptor.ts', 'pedidos/poll.ts'].sort());
    expect(
      importadoresDoSdkDeTarefas([
        [IMPORTADOR_DO_SDK_DE_TAREFAS, sdk],
        ['testing/falhaDeEnfileiramento.ts', sdk],
        ['notificacoes/agendador.test.ts', sdk],
        ['notificacoes/receptor.ts', "import { ehFalhaDoSdkDeTarefasAmazon } from './agendador';"],
        ['core/x.ts', "import { FirebaseAppError } from 'firebase-admin/app';"],
      ]),
    ).toEqual([IMPORTADOR_DO_SDK_DE_TAREFAS]);
  });

  it('the receiver import guard flags the context, the conta reads, the park and the package — by any path', () => {
    const R = ARQUIVOS_DO_RECEPTOR[1];
    for (const fonte of [
      "import { loadAmazonContext } from '../core/contexto';",
      "import { contasPorSellingPartnerId } from '../core/contas';",
      "import type { X } from '../core/estacionamento';",
      "import { AmazonError } from '@delfrance/integrations-amazon-sp-api';",
      "import { y } from '@delfrance/integrations-amazon-sp-api/errors';",
      "const m = await import('../core/contexto');",
    ]) {
      expect(importacoesProibidasNoReceptor(R, fonte), fonte).toHaveLength(1);
    }
    expect(
      importacoesProibidasNoReceptor(
        ARQUIVOS_DO_RECEPTOR[0],
        "import { x } from '@/lib/amazon/core/contas';",
      ),
    ).toHaveLength(1);
    // Near-misses: the env module, the pipeline, another module named alike.
    for (const fonte of [
      "import { lerConfigDoReceptorAmazon } from '../env';",
      "import { persistirFalhaNotificacaoAmazon } from './notificacao';",
      "import { x } from '../core/contaCache';",
      "import { y } from './contexto';",
      "import { z } from '@delfrance/integrations-amazon-sp-apix';",
    ]) {
      expect(importacoesProibidasNoReceptor(R, fonte), fonte).toEqual([]);
    }
  });

  it('the local-crypto guard flags a hand-rolled compare or a crypto import, and nothing alike', () => {
    for (const fonte of [
      'const ok = crypto.timingSafeEqual(a, b);',
      "const h = createHash('sha256').update(v).digest();",
      "const m = createHmac('sha256', k);",
      "const d = await globalThis.crypto.subtle.digest('SHA-256', v);",
      "import { x } from 'node:crypto';",
      'import { y } from "crypto";',
      "const c = require('crypto');",
    ]) {
      expect(CRIPTO_LOCAL.test(fonte), fonte).toBe(true);
    }
    // Near-misses: the shared primitive, the digest-prefix helper, longer names.
    for (const fonte of [
      'const casa = verifyStaticSecret({ received: r, expected: e });',
      'const igual = timingSafeEquality(a, b);',
      'const prefixo = sha256Hex(v).slice(0, 8);',
      "const t = 'subtleza';",
      "import { z } from 'node:cryptography';",
    ]) {
      expect(CRIPTO_LOCAL.test(fonte), fonte).toBe(false);
    }
  });

  it('a second logger in functions/src is flagged — every way it can be opened', () => {
    for (const fonte of [
      "import { logger } from 'firebase-functions/v2';",
      "import { logger as log, setGlobalOptions } from 'firebase-functions/v2';",
      "import { logger } from 'firebase-functions';",
      "import { info } from 'firebase-functions/logger';",
      "import 'firebase-functions/logger/compat';",
      "import * as ff from 'firebase-functions/v2';",
      "import functions from 'firebase-functions';",
      "const { logger } = await import('firebase-functions/v2');",
      "registrarEventoAmazon(LOGGER_STDOUT_AMAZON, 'tarefa', 'INFO', 'm', {});\nconsole.warn('x');",
    ]) {
      expect(loggersParalelos(fonte), fonte).not.toEqual([]);
    }
  });

  it('near-miss: the codebase’s own imports, the app logger and a mention in a comment are not a second logger', () => {
    for (const fonte of [
      "import { onSchedule } from 'firebase-functions/v2/scheduler';",
      "import { onTaskDispatched } from 'firebase-functions/v2/tasks';",
      "import { setGlobalOptions } from 'firebase-functions/v2';",
      "import { LOGGER_STDOUT_AMAZON } from '../../lib/amazon/core/log';",
      "import { loggerX } from 'firebase-functions/v2';",
      "// never `import { logger } from 'firebase-functions/v2'`, never console.log\nconst x = 1;",
    ]) {
      expect(loggersParalelos(fonte), fonte).toEqual([]);
    }
  });

  it('a functions/src log call outside LOGGER_STDOUT_AMAZON is flagged; through it, it is not', () => {
    for (const fonte of [
      "logger.info('m', {});",
      "deps.logger.warn('m', {});",
      "registrarEventoAmazon(logger, 'varredura', 'INFO', 'm', {});",
      "registrarChamadaBloqueadaAmazon(deps.logger, { rota: 'x', valor });",
    ]) {
      const r = chamadasDeLogNasFuncoes('functions/src/x.ts', fonte);
      expect(r.chamadas, fonte).toBe(1);
      expect(r.fora, fonte).toHaveLength(1);
    }
    for (const fonte of [
      "registrarEventoAmazon(LOGGER_STDOUT_AMAZON, 'varredura', 'INFO', 'm', {});",
      "registrarEventoAmazon(\n  LOGGER_STDOUT_AMAZON,\n  'tarefa',\n  'INFO',\n  'm',\n  {},\n);",
      "LOGGER_STDOUT_AMAZON.warn('m', {});",
      "// logger.info('m') in prose\nconst y = 2;",
    ]) {
      const r = chamadasDeLogNasFuncoes('functions/src/x.ts', fonte);
      expect(r.fora, fonte).toEqual([]);
    }
  });

  it('`err.message` in a functions-shaped sweep line is flagged; the document id is not', () => {
    expect(
      mensagensLogadas(
        'functions/src/index.ts',
        "registrarEventoAmazon(LOGGER_STDOUT_AMAZON, 'varredura', 'WARNING', 'm', { erro: result.errors[0].message });",
      ),
    ).toHaveLength(1);
    expect(
      mensagensLogadas(
        'functions/src/index.ts',
        "registrarEventoAmazon(LOGGER_STDOUT_AMAZON, 'varredura', 'WARNING', 'm', { docIds: result.errors.map((e) => e.docId).join(',') });",
      ),
    ).toEqual([]);
  });

  it('the test doubles are found in an import by any path, and nothing alike is', () => {
    for (const fonte of [
      "import { FakeDb } from '../../lib/amazon/testing/fakeDb';",
      "import { seedConta } from '@/lib/amazon/testing/fixtures';",
      "const f = await import('../../lib/amazon/testing/fixtures');",
      "export { x } from '../../lib/amazon/testing';",
    ]) {
      expect(importaDoublesDeTeste(fonte), fonte).toBe(true);
    }
    for (const fonte of [
      "import { LOGGER_STDOUT_AMAZON } from '../../lib/amazon/core/log';",
      "import { x } from '../../lib/amazon/testingx/y';",
      "// a test imports '../../lib/amazon/testing/fakeDb'\nconst z = 3;",
    ]) {
      expect(importaDoublesDeTeste(fonte), fonte).toBe(false);
    }
  });

  it('the write-client scan finds every naming in code, and nothing alike (14-b)', () => {
    for (const fonte of [
      "import { criarClienteEscritaSpApi } from '@delfrance/integrations-amazon-sp-api';",
      'const c = criarClienteEscritaSpApi({ obterCredencial });',
      "export { criarClienteEscritaSpApi } from '@delfrance/integrations-amazon-sp-api';",
      'const f = pacote.criarClienteEscritaSpApi;',
    ]) {
      expect(nomeiaClienteDeEscrita(fonte), fonte).toBe(true);
    }
    for (const fonte of [
      '// criarClienteEscritaSpApi is the engine’s alone',
      '/** criarClienteEscritaSpApi */ const x = 1;',
      'const criarClienteEscritaSpApiFalso = 1;',
      'const c = criarClienteSpApi({});',
    ]) {
      expect(nomeiaClienteDeEscrita(fonte), fonte).toBe(false);
    }
  });

  it('getFunctions( is found in code and ignored in a comment or inside a longer name', () => {
    expect(chamaGetFunctions('const f = getFunctions(app).taskQueue(x);')).toBe(true);
    expect(chamaGetFunctions('export const g = () => getFunctions (app);')).toBe(true);
    expect(chamaGetFunctions('// nothing here calls getFunctions(\nconst x = 1;')).toBe(false);
    expect(chamaGetFunctions('/** see getFunctions(app) */ const y = 2;')).toBe(false);
    // Lowercase on purpose: only the leading `\b` rejects it.
    expect(chamaGetFunctions('const z = forgetFunctions(app);')).toBe(false);
  });

  it('`console.` is found in code and ignored in a comment', () => {
    expect(semComentarios('// console.warn\nconst x = 1;')).not.toMatch(/\bconsole\./);
    expect(semComentarios('/* x */ console.warn(1);')).toMatch(/\bconsole\./);
  });

  const SANITIZADOR = 'lib/amazon/sanitizacao/x.ts';
  const comRedator = (fonte: string) =>
    leitor({
      [SANITIZADOR]: fonte,
      'lib/amazon/core/redacao.ts': "import { z } from 'zod';",
      'lib/amazon/core/contexto.ts': "import { x } from '@delfrance/integrations-amazon-sp-api';",
      'lib/amazon/core/contas.ts': "import { y } from './idConta';",
      'lib/amazon/core/idConta.ts': 'export const y = 1;',
    });

  it('sanitizer closure: node:fs, node:crypto, zod and the redactor are accepted', () => {
    expect(
      violacoesDoSanitizador(
        [SANITIZADOR],
        comRedator(
          "import { readFileSync } from 'node:fs';\nimport { createHmac } from 'node:crypto';\nimport { x } from '../core/redacao';",
        ),
      ),
    ).toEqual([]);
  });

  it.each([
    ['a call to fetch(', "export const f = () => fetch('https://x.example');"],
    ['an injected fetch default', 'export const g = (u: string, f: typeof fetch = fetch) => f(u);'],
    [
      'a fetch bound off globalThis',
      'const f = globalThis.fetch; export const g = (u: string) => f(u);',
    ],
    ['an import of ../core/contexto', "import { y } from '../core/contexto';"],
    [
      'an import of ../core/contas (a credential module, even with clean imports)',
      "import { y } from '../core/contas';",
    ],
    ['node:child_process', "import { spawn } from 'node:child_process';"],
    ['bare child_process', "import { spawn } from 'child_process';"],
    ['node:https', "import https from 'node:https';"],
    ['dns/promises', "import { lookup } from 'node:dns/promises';"],
    ['undici', "import { request } from 'undici';"],
    [
      'the package client',
      "import { criarClienteSpApi } from '@delfrance/integrations-amazon-sp-api';",
    ],
    ['the Admin SDK', "import type { Firestore } from 'firebase-admin/firestore';"],
    ['the admin data layer', "import { x } from '@delfrance/data/admin';"],
    ['a module off the allow-list', "import pad from 'left-pad';"],
    ['a dynamic import of a computed name', 'const m = await import(nome);'],
    ['a require call', "const m = require('x');"],
    ['createRequire', "import { createRequire } from 'node:module';"],
    ['process.getBuiltinModule', "export const h = process.getBuiltinModule('node:https');"],
    ['process.binding', "export const t = process.binding('tcp_wrap');"],
    [
      'a global reached by a computed name',
      "export const f = (globalThis['fe' + 'tch'] as (u: string) => unknown)('https://x.invalid');",
    ],
  ])('sanitizer closure flags %s', (_caso, fonte) => {
    expect(violacoesDoSanitizador([SANITIZADOR], comRedator(fonte)).length).toBeGreaterThan(0);
  });

  // A network module is FORBIDDEN, not merely off the allow-list: allow-listing it
  // in review must still fail. Both spellings; the modules spelled out here, not
  // read from the set under test, so dropping one from the set fails.
  it.each(
    [
      'http',
      'https',
      'http2',
      'net',
      'tls',
      'dns',
      'dgram',
      'child_process',
      'worker_threads',
      'cluster',
    ].flatMap((m) => [`node:${m}`, m, `node:${m}/promises`]),
  )('sanitizer closure forbids %s even if it were allow-listed', (espec) => {
    expect(proibidoNoSanitizador(espec)).toBe(true);
    expect(
      violacoesDoSanitizador([SANITIZADOR], comRedator(`import x from '${espec}';`)),
    ).toContain(`imports ${espec}`);
  });

  /** An allow-listed workspace package, walked like the app's own files. */
  const PACOTE = '../../packages/core/src/wire/index.ts';
  const comPacote = (fontePacote: string, extras: Readonly<Record<string, string>> = {}) =>
    leitor({
      [SANITIZADOR]: "import { lerRespostaJson } from '@delfrance/core/wire';",
      [PACOTE]: fontePacote,
      ...extras,
    });
  const resolver = (espec: string) => (espec === '@delfrance/core/wire' ? PACOTE : null);

  it('sanitizer closure: an allow-listed package is walked, and its comments are not code', () => {
    const fonte = "import { z } from 'zod';\n/** `fetch()` has no timeout. */\nexport const x = 1;";
    expect(violacoesDoSanitizador([SANITIZADOR], comPacote(fonte), resolver)).toEqual([]);
    expect(fechoDeImportacoes([SANITIZADOR], comPacote(fonte), resolver).arquivos).toEqual([
      PACOTE,
      SANITIZADOR,
    ]);
  });

  it.each([
    ['a fetch call', "export const f = () => fetch('https://x.invalid');"],
    ['a network module', "import { request } from 'node:https';"],
    ['a module off the allow-list', "import pad from 'left-pad';"],
    ['the same, one relative import deeper', "export { y } from './prazo';"],
  ])('sanitizer closure flags, inside an allow-listed package, %s', (_caso, fonte) => {
    const extras = { '../../packages/core/src/wire/prazo.ts': "export const y = fetch('x');" };
    expect(
      violacoesDoSanitizador([SANITIZADOR], comPacote(fonte, extras), resolver).length,
    ).toBeGreaterThan(0);
  });

  /* ------------------- step 20: the conta trigger's D11 guard ------------------- */

  const GATILHO = 'functions/src/onIntegracaoAmazonChanged.ts';
  /** The relative specifier the trigger would write for an app-root path (`./x` beside it). */
  const especDoGatilhoPara = (alvo: string): string => {
    const relativo = posix.relative(posix.dirname(GATILHO), alvo.replace(/\.ts$/, ''));
    return relativo.startsWith('.') ? relativo : `./${relativo}`;
  };
  /** The trigger's closure on synthetic source: the guard's verdict. */
  const d11 = (arquivos: Readonly<Record<string, string>>): string[] => {
    const ler = leitor(arquivos);
    return violacoesD11(fechoDeImportacoes([GATILHO], ler), ler, PROIBIDOS_NO_GATILHO);
  };

  it.each([
    ['a named value import', `import { criarClienteSpApi } from '${PACOTE_SP_API}';`],
    ['a default import', `import cliente from '${PACOTE_SP_API}';`],
    ['a namespace import', `import * as sp from '${PACOTE_SP_API}';`],
    [
      'a MIXED import (one value binding beside a type)',
      `import { type ChamadaAmazon, criarObservador } from '${PACOTE_SP_API}';`,
    ],
    ['a side-effect import', `import '${PACOTE_SP_API}';`],
    ['an empty named import', `import {} from '${PACOTE_SP_API}';`],
    ['a value re-export', `export { criarClienteSpApi } from '${PACOTE_SP_API}';`],
    ['a dynamic import', `const sp = await import('${PACOTE_SP_API}');`],
    ['a subpath value import', `import { x } from '${PACOTE_SP_API}/errors';`],
    ['a require call', `const sp = require('${PACOTE_SP_API}');`],
  ])('D11 guard flags the SP-API package loaded as a value: %s', (_caso, fonte) => {
    expect(d11({ [GATILHO]: fonte })).toEqual([
      `${GATILHO} imports ${fonte.includes('/errors') ? `${PACOTE_SP_API}/errors` : PACOTE_SP_API} as a value`,
    ]);
  });

  it.each([
    ['an import type', `import type { ChamadaAmazon } from '${PACOTE_SP_API}';`],
    [
      'inline type specifiers only (elided)',
      `import { type ChamadaAmazon, type CodigoErroLwa } from '${PACOTE_SP_API}';`,
    ],
    ['an export type', `export type { ChamadaAmazon } from '${PACOTE_SP_API}';`],
    ['inline type re-exports only', `export { type ChamadaAmazon } from '${PACOTE_SP_API}';`],
    ['a longer package name', `import { x } from '${PACOTE_SP_API}x';`],
    [
      'a mention in a comment',
      `// never import { criarClienteSpApi } from the package\nconst x = 1;`,
    ],
  ])('NEAR-MISS: the D11 guard accepts %s', (_caso, fonte) => {
    expect(d11({ [GATILHO]: fonte })).toEqual([]);
  });

  it("D11 guard: the logger's REAL type-only import is accepted, through the closure", () => {
    const log = lerDoApp('lib/amazon/core/log.ts') ?? '';
    expect(
      d11({
        [GATILHO]: "import { LOGGER_STDOUT_AMAZON } from '../../lib/amazon/core/log';",
        'lib/amazon/core/log.ts': log,
        'lib/amazon/core/formatoDaRef.ts': 'export const a = 1;',
        'lib/amazon/core/idConta.ts': 'export const b = 1;',
        'lib/amazon/core/redacao.ts': "import { z } from 'zod';",
      }),
    ).toEqual([]);
    // …and the same logger with that import turned into a value one is flagged ONE hop away.
    const valor = log.replace(/^import type \{/m, 'import {');
    expect(valor).not.toBe(log);
    expect(
      d11({
        [GATILHO]: "import { LOGGER_STDOUT_AMAZON } from '../../lib/amazon/core/log';",
        'lib/amazon/core/log.ts': valor,
        'lib/amazon/core/formatoDaRef.ts': 'export const a = 1;',
        'lib/amazon/core/idConta.ts': 'export const b = 1;',
        'lib/amazon/core/redacao.ts': "import { z } from 'zod';",
      }),
    ).toEqual([`lib/amazon/core/log.ts imports ${PACOTE_SP_API} as a value`]);
  });

  it('D11 guard flags the context reached TWO hops deep, by its resolved path — which a direct-only check misses', () => {
    const arquivos = {
      [GATILHO]: "import { syncX } from '../../lib/amazon/frete/x';",
      'lib/amazon/frete/x.ts': "import { loadAmazonContext } from '../core/contexto';",
      'lib/amazon/core/contexto.ts': 'export const loadAmazonContext = 1;',
    };
    expect(d11(arquivos)).toEqual(['reaches lib/amazon/core/contexto.ts']);
    // The receiver's guard is DIRECT-only: on the same entry it sees nothing.
    expect(importacoesProibidasNoReceptor(GATILHO, arquivos[GATILHO])).toEqual([]);
  });

  it.each([
    'lib/amazon/core/contexto.ts',
    'lib/amazon/core/contas.ts',
    'lib/amazon/core/valvulas.ts',
    'lib/amazon/core/estacionamento.ts',
    'lib/amazon/core/credentialStore.ts',
    'lib/amazon/core/renovacaoUnica.ts',
    'lib/amazon/core/agente.ts',
    'lib/amazon/core/contaCache.ts',
    'lib/amazon/env.ts',
    'lib/amazon/notificacoes/notificacao.ts',
    'lib/amazon/pedidos/pollPedidos.ts',
    'lib/amazon/conta/conectar.ts',
    'lib/firebase/filaLeitura.ts',
    'functions/src/depsLeitura.ts',
    'functions/src/agendador.ts',
    'functions/src/filaLeitura.ts',
    'functions/src/pollPedidos.ts',
    'functions/src/options.ts',
  ])('D11 guard forbids reaching %s', (alvo) => {
    const espec = especDoGatilhoPara(alvo);
    expect(
      d11({ [GATILHO]: `import { x } from '${espec}';`, [alvo]: 'export const x = 1;' }),
    ).toEqual([`reaches ${alvo}`]);
  });

  it.each([
    'lib/amazon/core/log.ts',
    'lib/amazon/core/idConta.ts',
    'lib/amazon/frete/intFrete.ts',
    'functions/src/lib/admin.ts',
    'lib/amazon/core/contaCacheX.ts',
    'functions/src/optionsX.ts',
  ])('NEAR-MISS: the D11 guard lets the closure reach %s', (alvo) => {
    const espec = especDoGatilhoPara(alvo);
    expect(
      d11({ [GATILHO]: `import { x } from '${espec}';`, [alvo]: 'export const x = 1;' }),
    ).toEqual([]);
  });

  it('D11 guard fails closed: an unresolved relative import, an `@/` import and a computed dynamic import', () => {
    expect(d11({ [GATILHO]: "import { x } from './inexistente';" })).toEqual([
      'unresolved functions/src/inexistente',
    ]);
    expect(d11({ [GATILHO]: "import { x } from '@/lib/amazon/core/contexto';" })).toEqual([
      'imports @/lib/amazon/core/contexto (the alias is not walked)',
    ]);
    expect(d11({ [GATILHO]: 'const m = await import(nome);' })).toEqual([
      `${GATILHO} imports a computed module`,
    ]);
    expect(d11({ [GATILHO]: 'const m = require(nome);' })).toEqual([
      `${GATILHO} imports a computed module`,
    ]);
  });

  it.each([
    [
      'a template-literal dynamic import',
      'const m = await import(`../../lib/amazon/core/contexto`);',
    ],
    ['a require call', "const m = require('../../lib/amazon/core/contexto');"],
    ['an import-equals require', "import m = require('../../lib/amazon/core/contexto');"],
    ['a dynamic import with a space', "const m = await import ('../../lib/amazon/core/contexto');"],
  ])(
    'D11 guard fails closed on a module loaded in a form the walk does not follow: %s',
    (_caso, fonte) => {
      const arquivos = {
        [GATILHO]: fonte,
        'lib/amazon/core/contexto.ts': 'export const loadAmazonContext = 1;',
      };
      // The walk never reaches the context (so `reaches …` cannot fire)…
      expect(fechoDeImportacoes([GATILHO], leitor(arquivos)).arquivos).toEqual([GATILHO]);
      // …and the value import it did not follow is what flags it.
      expect(d11(arquivos)).toEqual([`unwalked ${GATILHO} → ../../lib/amazon/core/contexto`]);
    },
  );

  it.each([
    // The `@/` check reads only what the walk listed, so on its own it would pass this.
    [
      'an `@/` module through require',
      "const m = require('@/lib/amazon/core/contexto');",
      '@/lib/amazon/core/contexto',
    ],
    // The real tree's exact `externos` pin would not list this one either.
    [
      'a network module through a template-literal import',
      'const m = await import(`node:https`);',
      'node:https',
    ],
  ])(
    'D11 guard fails closed on a NON-relative module the walk does not follow: %s',
    (_caso, fonte, espec) => {
      expect(fechoDeImportacoes([GATILHO], leitor({ [GATILHO]: fonte })).externos).toEqual([]);
      expect(d11({ [GATILHO]: fonte })).toEqual([`unwalked ${GATILHO} → ${espec}`]);
    },
  );

  it('NEAR-MISS: a `require(…)` or template import only MENTIONED (a string, a comment) loads nothing', () => {
    expect(
      d11({
        [GATILHO]: [
          `const s = "require('../../lib/amazon/core/contexto')";`,
          '// await import(`../../lib/amazon/core/contexto`)',
          'export const x = s;',
        ].join('\n'),
        'lib/amazon/core/contexto.ts': 'export const loadAmazonContext = 1;',
      }),
    ).toEqual([]);
  });

  /* ------------------- step 14 (14-c): the NF-e trigger's D11 guard ------------------- */

  const GATILHO_NFE = 'functions/src/onNfeAprovadaAmazon.ts';
  /** The relative specifier the NF-e trigger would write for an app-root path. */
  const especDoGatilhoNfePara = (alvo: string): string => {
    const relativo = posix.relative(posix.dirname(GATILHO_NFE), alvo.replace(/\.ts$/, ''));
    return relativo.startsWith('.') ? relativo : `./${relativo}`;
  };
  /** The NF-e trigger's closure on synthetic source: its guard's verdict. */
  const d11Nfe = (arquivos: Readonly<Record<string, string>>): string[] => {
    const ler = leitor(arquivos);
    return violacoesD11(fechoDeImportacoes([GATILHO_NFE], ler), ler, PROIBIDOS_NO_GATILHO_NFE);
  };

  it.each([
    'lib/amazon/core/contexto.ts',
    'lib/amazon/core/contas.ts',
    'lib/amazon/core/valvulas.ts',
    'lib/amazon/core/estacionamento.ts',
    'lib/amazon/core/credentialStore.ts',
    'lib/amazon/core/renovacaoUnica.ts',
    'lib/amazon/core/agente.ts',
    'lib/amazon/core/contaCache.ts',
    'lib/amazon/core/escrita.ts',
    'lib/amazon/env.ts',
    'lib/amazon/notificacoes/agendador.ts',
    'lib/amazon/notificacoes/notificacao.ts',
    'lib/amazon/conta/conectar.ts',
    'lib/firebase/filaLeitura.ts',
    'lib/amazon/pedidos/importarPedido.ts',
    'lib/amazon/pedidos/lerPedidoAmazon.ts',
    'lib/amazon/pedidos/orderIdsX.ts',
    'lib/amazon/nfe/processarNfe.ts',
    'lib/amazon/nfe/entregaAmazon.ts',
    'lib/amazon/nfe/carimboFreteNfe.ts',
    'lib/amazon/nfe/conteudoNfe.ts',
    'lib/amazon/nfe/decisaoNfe.ts',
    'lib/amazon/nfe/statusNfe.ts',
    'lib/amazon/nfe/gatesPedidoNfe.ts',
    'functions/src/depsLeitura.ts',
    'functions/src/agendador.ts',
    'functions/src/filaLeitura.ts',
    'functions/src/filaNfe.ts',
    'functions/src/pollPedidos.ts',
    'functions/src/options.ts',
  ])('the NF-e D11 guard forbids reaching %s', (alvo) => {
    const espec = especDoGatilhoNfePara(alvo);
    expect(
      d11Nfe({ [GATILHO_NFE]: `import { x } from '${espec}';`, [alvo]: 'export const x = 1;' }),
    ).toEqual([`reaches ${alvo}`]);
  });

  it.each([
    'lib/amazon/pedidos/orderIds.ts',
    'lib/amazon/core/filaTarefas.ts',
    'lib/amazon/core/log.ts',
    'lib/amazon/avisos/avisos.ts',
    'lib/amazon/nfe/gatilhoNfe.ts',
    'lib/amazon/nfe/tarefaNfe.ts',
    'functions/src/agendadorNfe.ts',
    'functions/src/lib/admin.ts',
  ])('NEAR-MISS: the NF-e D11 guard lets the closure reach %s', (alvo) => {
    const espec = especDoGatilhoNfePara(alvo);
    expect(
      d11Nfe({ [GATILHO_NFE]: `import { x } from '${espec}';`, [alvo]: 'export const x = 1;' }),
    ).toEqual([]);
  });

  // The intent of 14-b's LIGHT check, now the trigger guard's: a light module
  // (`tarefaNfe.ts`) reached through the trigger, with its source substituted.
  it('★ the NF-e guard refuses, ONE hop past the trigger, a value import of the SP-API package, another pedidos/ module, an unresolved import and an `@/` one — and allows a type import and the digest', () => {
    const TAREFA = 'lib/amazon/nfe/tarefaNfe.ts';
    const viaTarefa = (corpo: string) =>
      d11Nfe({
        [GATILHO_NFE]: `import { x } from '${especDoGatilhoNfePara(TAREFA)}';`,
        [TAREFA]: corpo,
        'lib/amazon/pedidos/orderIds.ts': 'export const makePedidoIdAmazon = 1;',
        'lib/amazon/pedidos/importarPedido.ts': 'export const importarPedidoAmazon = 1;',
      });
    expect(viaTarefa(`import { criarClienteSpApi } from '${PACOTE_SP_API}';`)).toEqual([
      `${TAREFA} imports ${PACOTE_SP_API} as a value`,
    ]);
    expect(viaTarefa('const m = await import(nome);')).toEqual([
      `${TAREFA} imports a computed module`,
    ]);
    expect(viaTarefa("import { importarPedidoAmazon } from '../pedidos/importarPedido';")).toEqual([
      'reaches lib/amazon/pedidos/importarPedido.ts',
    ]);
    expect(viaTarefa("import { x } from '../pedidos/naoExiste';")).toEqual([
      'unresolved lib/amazon/pedidos/naoExiste',
    ]);
    expect(viaTarefa("import { x } from '@/lib/amazon/core/contexto';")).toEqual([
      'imports @/lib/amazon/core/contexto (the alias is not walked)',
    ]);
    expect(viaTarefa(`import type { CredencialSpApi } from '${PACOTE_SP_API}';`)).toEqual([]);
    expect(viaTarefa("import { makePedidoIdAmazon } from '../pedidos/orderIds';")).toEqual([]);
  });

  /* ------------------- step 9b: the anchor trigger's D11 guard ------------------- */

  const GATILHO_ANCORA = 'functions/src/onProdutoAmazonLinkChanged.ts';
  /** The relative specifier the anchor binding would write for an app-root path. */
  const especDoBindingPara = (alvo: string): string => {
    const relativo = posix.relative(posix.dirname(BINDING_DA_ANCORA), alvo.replace(/\.ts$/, ''));
    return relativo.startsWith('.') ? relativo : `./${relativo}`;
  };
  /** The anchor trigger's closure on synthetic source, under the list it is checked against. */
  const d11Ancora = (
    arquivos: Readonly<Record<string, string>>,
    proibidos: readonly RegExp[],
  ): string[] => {
    const ler = leitor(arquivos);
    return violacoesD11(fechoDeImportacoes([GATILHO_ANCORA], ler), ler, proibidos);
  };
  /** The trigger importing the binding, and the binding importing `alvo` (ONE hop past it). */
  const viaBinding = (alvo: string): Record<string, string> => ({
    [GATILHO_ANCORA]: "import { x } from '../../lib/amazon/ancora/integracoesComProdutoAmazon';",
    [BINDING_DA_ANCORA]: `import { y } from '${especDoBindingPara(alvo)}';\nexport const x = y;`,
    [alvo]: 'export const y = 1;',
  });

  it(
    '★ the anchor list is the trigger’s OWN: a flow module, the write engine or the task-SDK helpers ONE hop past the binding fail it, and each passes the conta trigger’s list',
    { timeout: 30_000 },
    () => {
      for (const alvo of [
        'lib/amazon/listings/sondasVinculos.ts',
        'lib/amazon/listings/selecaoManual.ts',
        'lib/amazon/estoque/familiaEstoque.ts',
        'lib/amazon/preco/planoPreco.ts',
        'lib/amazon/feeds/tarefaLote.ts',
        'lib/amazon/nfe/tarefaNfe.ts',
        'lib/amazon/agendamento/tarefaAgendamento.ts',
        'lib/amazon/avisos/avisos.ts',
        'lib/amazon/frete/intFrete.ts',
        'lib/amazon/core/escrita.ts',
        'lib/amazon/core/filaTarefas.ts',
      ]) {
        expect(d11Ancora(viaBinding(alvo), PROIBIDOS_NO_GATILHO_ANCORA), alvo).toEqual([
          `reaches ${alvo}`,
        ]);
        expect(d11Ancora(viaBinding(alvo), PROIBIDOS_NO_GATILHO), alvo).toEqual([]);
      }
      // And the conta trigger's own refusals carry over: the context, ONE hop past the binding.
      const contexto = 'lib/amazon/core/contexto.ts';
      expect(d11Ancora(viaBinding(contexto), PROIBIDOS_NO_GATILHO_ANCORA)).toEqual([
        `reaches ${contexto}`,
      ]);
    },
  );

  it(
    'NEAR-MISS: the anchor D11 guard lets the binding reach the logger’s closure and look-alike names',
    { timeout: 30_000 },
    () => {
      for (const alvo of [
        'lib/amazon/core/log.ts',
        'lib/amazon/core/idConta.ts',
        'lib/amazon/core/formatoDaRef.ts',
        'lib/amazon/core/redacao.ts',
        'lib/amazon/estoqueX.ts',
        'lib/amazon/core/escritaX.ts',
        'lib/amazon/core/filaTarefasX.ts',
      ]) {
        expect(d11Ancora(viaBinding(alvo), PROIBIDOS_NO_GATILHO_ANCORA), alvo).toEqual([]);
      }
    },
  );
});

/* --------------------- step 10 (PR 10-c1): the product type definitions --------------------- */

/**
 * The ONE module that may call the SP-API package's Product Type Definitions helpers: the
 * search, the definition read and the pre-signed schema download. A second caller would spend
 * those operations' small rates outside the service's download places, and a second reader of
 * the pre-signed link (a credential) would sit outside the service's log rules.
 */
const CHAMADOR_DAS_DEFINICOES = 'lib/amazon/definicoes/clienteDefinicoes.ts';

/** The package's three helpers that call Amazon or the pre-signed link, by name. */
const AJUDANTES_DAS_DEFINICOES: readonly string[] = [
  'buscarTiposProdutoAmazon',
  'lerDefinicaoProdutoAmazon',
  'baixarEsquemaDefinicaoAmazon',
];

/**
 * Production files that NAME a definitions operation without calling it, each with why: the
 * log and fixture redactor keys its tables by the two operations and their path (its closure
 * is pinned to `zod` and `@delfrance/core/*`), and the service's class ladder reads the
 * definition read's operation constant ONLY to tell its 404 (an unknown product type) from
 * another operation's, on the error's `operacao`.
 */
const NOMEIAM_DEFINICOES_SEM_CHAMAR = [
  'lib/amazon/core/redacao.ts',
  'lib/amazon/definicoes/decisaoDefinicao.ts',
];

/**
 * A definitions call site, in comment-free code: a helper, an operation constant, the path
 * constant, an answer schema, an operation name as a WHOLE string, or the API's path in a
 * string.
 */
const CHAMADA_DAS_DEFINICOES = new RegExp(
  `\\b(?:${[
    ...AJUDANTES_DAS_DEFINICOES,
    'OPERACAO_LER_DEFINICAO_PRODUTO',
    'OPERACAO_BUSCAR_TIPOS_PRODUTO',
    'CAMINHO_TIPOS_PRODUTO',
    'definicaoProdutoAmazonSchema',
    'buscaTiposProdutoAmazonSchema',
  ].join(
    '|',
  )})\\b|['"\`](?:getDefinitionsProductType|searchDefinitionsProductTypes)['"\`]|\\/definitions\\/2020-09-01\\/`,
);

/** The ONE production file naming the stored-schema handle: the store's two writes and its read. */
const ESCRITOR_DAS_DEFINICOES = 'lib/amazon/definicoes/armazemDefinicoes.ts';

describe('the step-10 product type definitions guards (10-c1)', () => {
  const definicoes = arquivosTs(join(RAIZ_LIB, 'definicoes')).filter((p) => !ehTeste(p));

  it('★ definicoes/ is Next-free, reads no process environment and never imports the @/ alias', () => {
    expect(definicoes.map(rel).sort()).toEqual([
      'definicoes/armazemDefinicoes.ts',
      'definicoes/clienteDefinicoes.ts',
      'definicoes/corpoDefinicao.ts',
      'definicoes/decisaoDefinicao.ts',
      'definicoes/obterDefinicao.ts',
    ]);
    for (const arquivo of definicoes) {
      const texto = readFileSync(arquivo, 'utf8');
      expect(texto, rel(arquivo)).not.toMatch(/process\s*\.\s*env/);
      for (const espec of especificadores(texto)) {
        expect(espec, rel(arquivo)).not.toMatch(/^(?:next(?:\/|$)|@\/)/);
      }
    }
  });

  // An app-wide parse: CI headroom, not a budget.
  it(
    `★ the package’s definitions helpers have exactly ONE caller module under lib/amazon, app/, functions/src and scripts/: ${CHAMADOR_DAS_DEFINICOES}`,
    { timeout: 30_000 },
    () => {
      const fontes = fontesDoChamadorDeSearchOrders();
      const nomeiam = fontes
        .filter((p) => CHAMADA_DAS_DEFINICOES.test(semComentarios(readFileSync(p, 'utf8'))))
        .map(relApp)
        .sort();
      expect(nomeiam.filter((p) => !NOMEIAM_DEFINICOES_SEM_CHAMAR.includes(p))).toEqual([
        CHAMADOR_DAS_DEFINICOES,
      ]);
      // Anti-vacuity: the scan sees every exempt mention, and the one caller calls every helper.
      expect(nomeiam).toEqual(expect.arrayContaining(NOMEIAM_DEFINICOES_SEM_CHAMAR));
      const chamador = semComentarios(lerDoApp(CHAMADOR_DAS_DEFINICOES) ?? '');
      for (const ajudante of AJUDANTES_DAS_DEFINICOES) {
        expect(chamador, ajudante).toMatch(new RegExp(`\\b${ajudante}\\s*\\(`));
      }
      const decisao = semComentarios(lerDoApp('lib/amazon/definicoes/decisaoDefinicao.ts') ?? '');
      expect(decisao).not.toMatch(new RegExp(`\\b(?:${AJUDANTES_DAS_DEFINICOES.join('|')})\\b`));
      expect(fontes.map(relApp)).toEqual(
        expect.arrayContaining(['functions/src/index.ts', 'scripts/sanitizar.ts']),
      );
    },
  );

  // An app-wide parse: CI headroom, not a budget.
  it(
    `★ the stored-schema handle is named by ONE production file of the app: ${ESCRITOR_DAS_DEFINICOES}`,
    { timeout: 30_000 },
    () => {
      const nomeiam = fontesDoChamadorDeSearchOrders()
        .filter((p) =>
          /\bdefinicaoAmazonCollection\b/.test(semComentarios(readFileSync(p, 'utf8'))),
        )
        .map(relApp);
      expect(nomeiam).toEqual([ESCRITOR_DAS_DEFINICOES]);
      // Anti-vacuity: it really imports the handle from the shared barrel.
      expect(
        nomesImportadosDe(
          lerDoApp(ESCRITOR_DAS_DEFINICOES) ?? '',
          '@delfrance/data/admin/collections',
        ),
      ).toEqual(['definicaoAmazonCollection']);
    },
  );

  // An app-wide parse: CI headroom, not a budget.
  it(
    '★ the editor switch is read in ONE place per route family: its name by the valves’ module alone, its reader by the definitions’ authorization and the live read’s body alone',
    { timeout: 30_000 },
    () => {
      const fontes = fontesDoChamadorDeSearchOrders();
      const nomeiam = (re: RegExp) =>
        fontes
          .filter((p) => re.test(semComentarios(readFileSync(p, 'utf8'))))
          .map(relApp)
          .sort();
      expect(nomeiam(/\bAMAZON_EDITOR_ANUNCIOS\b|\bCHAVE_EDITOR_ANUNCIOS_ENV_AMAZON\b/)).toEqual([
        'lib/amazon/core/valvulas.ts',
      ]);
      expect(nomeiam(/\blerEditorDeAnunciosAmazon\b/)).toEqual([
        CORPO_AO_VIVO,
        'lib/amazon/core/valvulas.ts',
        'lib/amazon/definicoes/obterDefinicao.ts',
      ]);
    },
  );

  it('★ both triggers’ forbidden lists refuse every module of definicoes/', () => {
    for (const arquivo of definicoes.map((p) => `lib/amazon/${rel(p)}`)) {
      expect(
        PROIBIDOS_NO_GATILHO.some((re) => re.test(arquivo)),
        arquivo,
      ).toBe(true);
      expect(
        PROIBIDOS_NO_GATILHO_NFE.some((re) => re.test(arquivo)),
        arquivo,
      ).toBe(true);
      expect(
        PROIBIDOS_NO_GATILHO_ANCORA.some((re) => re.test(arquivo)),
        arquivo,
      ).toBe(true);
    }
  });
});

/* --------------------- step 10 (PR 10-c2): the listing editor's read routes --------------------- */

/** The listing editor's two read routes, relative to the APP root. */
const ROTAS_DE_DEFINICAO = [
  'app/api/marketplace/amazon/definicao-produto/route.ts',
  'app/api/marketplace/amazon/tipos-de-produto/route.ts',
] as const;
/** Their ONE body: the strict query, the editor switch, the read cache, then the service. */
const CORPO_DAS_ROTAS_DE_DEFINICAO = 'lib/amazon/definicoes/corpoDefinicao.ts';
/** The service behind it, which a later functions caller would reach with no read cache. */
const SERVICO_DAS_DEFINICOES = 'lib/amazon/definicoes/obterDefinicao.ts';

/** The ONE permission check of each route: both bits in one call (each bit alone is a 403). */
const AMBOS_OS_BITS_DA_DEFINICAO =
  /\bverifyCaller\(\s*req\s*,\s*PERM\.produto\.read\s*\|\s*PERM\.integracao\.read\s*\)/g;

/**
 * What the body may never NAME in code (comments aside): the editor switch's variable and
 * reader (the authorization is the ONE way in, `autorizarPeloEditor`), the read switch and its
 * reader (the context checks it, so a fresh stored copy still answers with calls off), and the
 * context itself (the service loads it).
 */
const PROIBIDOS_NO_CORPO_DAS_DEFINICOES =
  /\b(?:AMAZON_EDITOR_ANUNCIOS|CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON|lerEditorDeAnunciosAmazon|AMAZON_CHAMADAS|CHAMADAS_ENV_AMAZON|CHAMADAS_LIGADAS|lerChaveDeChamadasAmazon|registrarChamadaBloqueadaAmazon|loadAmazonContext)\b/g;

/** A copy of a whole value: what a kept schema of several MiB must never get per request. */
const COPIA_DE_VALOR = /\bstructuredClone\s*\(|JSON\s*\.\s*parse\s*\(\s*JSON\s*\.\s*stringify/g;

describe('the step-10 definition routes guards (10-c2)', () => {
  const corpo = () => semComentarios(lerDoApp(CORPO_DAS_ROTAS_DE_DEFINICAO) ?? '');

  it('★ the body opens the editor through `autorizarPeloEditor` alone, once per route, and names neither switch nor the context', () => {
    const codigo = corpo();
    expect(codigo.match(/\bautorizarPeloEditor\s*\(/g) ?? []).toHaveLength(2);
    expect(codigo.match(PROIBIDOS_NO_CORPO_DAS_DEFINICOES) ?? []).toEqual([]);
    // NEAR-MISS: the scan sees each name in code, and not a longer identifier.
    expect('lerEditorDeAnunciosAmazon(a)'.match(PROIBIDOS_NO_CORPO_DAS_DEFINICOES)).toEqual([
      'lerEditorDeAnunciosAmazon',
    ]);
    expect('AMAZON_CHAMADAS_DESLIGADAS'.match(PROIBIDOS_NO_CORPO_DAS_DEFINICOES)).toBeNull();
  });

  it('★ ONE read cache, at module scope, never a copy of a kept answer — in the body, the routes and the service', () => {
    const codigo = corpo();
    expect(codigo.match(/\bcreateReadCache\s*</g) ?? []).toHaveLength(1);
    // Module scope: the one call is a top-level `const`, never inside a function.
    expect(codigo).toMatch(/^const cacheDefinicoes = createReadCache</m);
    for (const arquivo of [
      ...ROTAS_DE_DEFINICAO,
      CORPO_DAS_ROTAS_DE_DEFINICAO,
      'lib/amazon/definicoes/obterDefinicao.ts',
    ]) {
      expect(semComentarios(lerDoApp(arquivo) ?? '').match(COPIA_DE_VALOR) ?? [], arquivo).toEqual(
        [],
      );
    }
    // NEAR-MISS: both copy shapes are seen.
    expect('structuredClone(r)'.match(COPIA_DE_VALOR)).toHaveLength(1);
    expect('JSON.parse(JSON.stringify(r))'.match(COPIA_DE_VALOR)).toHaveLength(1);
  });

  // An app-wide parse: CI headroom, not a budget.
  it(
    '★ across lib, app, functions and scripts, the body is imported by exactly the two routes, and the service by the body alone',
    { timeout: 30_000 },
    () => {
      const fontes = fontesDeTodoOApp().map((p) => [relApp(p), readFileSync(p, 'utf8')] as const);
      const importadoresDe = (alvo: string) =>
        fontes
          .filter(([arquivo, texto]) => importaModulo(arquivo, texto, alvo.replace(/\.ts$/, '')))
          .map(([arquivo]) => arquivo)
          .sort();
      expect(importadoresDe(CORPO_DAS_ROTAS_DE_DEFINICAO)).toEqual([...ROTAS_DE_DEFINICAO].sort());
      expect(importadoresDe(SERVICO_DAS_DEFINICOES)).toEqual([CORPO_DAS_ROTAS_DE_DEFINICAO]);
      // Anti-vacuity: the scan read the functions codebase, the scripts and the body itself.
      expect(fontes.map(([arquivo]) => arquivo)).toEqual(
        expect.arrayContaining([
          'functions/src/index.ts',
          'scripts/sanitizar.ts',
          CORPO_DAS_ROTAS_DE_DEFINICAO,
          SERVICO_DAS_DEFINICOES,
        ]),
      );
    },
  );

  it('★ each route asks for BOTH bits in ONE call, before its body (NEAR-MISS: one bit alone is not that call)', () => {
    for (const rota of ROTAS_DE_DEFINICAO) {
      const codigo = semComentarios(lerDoApp(rota) ?? '');
      expect(codigo.match(AMBOS_OS_BITS_DA_DEFINICAO) ?? [], rota).toHaveLength(1);
      expect(codigo.match(/\bverifyCaller\(/g) ?? [], rota).toHaveLength(1);
      const chamadaDoCorpo = codigo.search(/\bresponder(?:Definicao|Tipos)Amazon\(/);
      expect(chamadaDoCorpo, rota).toBeGreaterThan(-1);
      expect(codigo.search(AMBOS_OS_BITS_DA_DEFINICAO), rota).toBeLessThan(chamadaDoCorpo);
    }
    for (const umBit of [
      'verifyCaller(req, PERM.produto.read)',
      'verifyCaller(req, PERM.integracao.read)',
      'verifyCaller(req, PERM.produto.read | PERM.integracao.write)',
    ]) {
      expect(umBit.match(AMBOS_OS_BITS_DA_DEFINICAO), umBit).toBeNull();
    }
  });

  it('★ the two route files are thin: they import the body (one export each) and nothing else of definicoes/', () => {
    const esperado: Readonly<Record<string, string>> = {
      'app/api/marketplace/amazon/definicao-produto/route.ts': 'responderDefinicaoAmazon',
      'app/api/marketplace/amazon/tipos-de-produto/route.ts': 'responderTiposAmazon',
    };
    for (const rota of ROTAS_DE_DEFINICAO) {
      const texto = lerDoApp(rota) ?? '';
      expect(texto, rota).not.toBe('');
      expect(
        especificadores(texto).filter((e) => e.includes('/definicoes/')),
        rota,
      ).toEqual(['@/lib/amazon/definicoes/corpoDefinicao']);
      expect(nomesImportadosDe(texto, '@/lib/amazon/definicoes/corpoDefinicao'), rota).toEqual([
        esperado[rota],
      ]);
      expect(semComentarios(texto), rota).not.toMatch(/createReadCache|autorizarPeloEditor/);
    }
  });
});

/* --------------------- step 11 (PR 11-e2): the listing editor's live read --------------------- */

/** The live read's route, relative to the APP root. */
const ROTA_AO_VIVO = 'app/api/marketplace/amazon/anuncios-ao-vivo/route.ts';
/** Its ONE body: the strict body, the editor switch, the turn, the context, the batched read. */
const CORPO_AO_VIVO = 'lib/amazon/anunciosAoVivo/corpoAnunciosAoVivo.ts';

/** A listing patch, by any of its names here, in the package, or by the write engine's entries. */
const ESCRITA_NO_ANUNCIO =
  /\b(?:enviarDisponibilidade|enviarOferta|patchDisponibilidade|patchOferta|patchListingsItem|executar(?:Lote)?Escrita)\w*/g;

describe('the step-11 live listing read guards (11-e2)', () => {
  const pasta = arquivosTs(join(RAIZ_LIB, 'anunciosAoVivo')).filter((p) => !ehTeste(p));

  it('★ anunciosAoVivo/ is Next-free, reads no process environment, never imports the @/ alias, writes no document and names no listing patch', () => {
    expect(pasta.map(rel).sort()).toEqual([
      'anunciosAoVivo/corpoAnunciosAoVivo.ts',
      'anunciosAoVivo/vezAoVivo.ts',
    ]);
    for (const arquivo of pasta) {
      const texto = readFileSync(arquivo, 'utf8');
      expect(texto, rel(arquivo)).not.toMatch(/process\s*\.\s*env/);
      for (const espec of especificadores(texto)) {
        expect(espec, rel(arquivo)).not.toMatch(/^(?:next(?:\/|$)|@\/)/);
      }
      expect(semComentarios(texto).match(ESCRITA_FIRESTORE_EM_FEEDS) ?? [], rel(arquivo)).toEqual(
        [],
      );
      // Comments included: a patch named here is one step from being called.
      expect(texto.match(ESCRITA_NO_ANUNCIO) ?? [], rel(arquivo)).toEqual([]);
    }
    // Anti-vacuity: the scan sees the two patches in the one listings caller; NEAR-MISS: not
    // its reads.
    const chamador = lerDoApp(CHAMADOR_DOS_LISTINGS) ?? '';
    expect(chamador.match(ESCRITA_NO_ANUNCIO)).toEqual(
      expect.arrayContaining(['enviarDisponibilidadeNaAmazon', 'enviarOfertaNaAmazon']),
    );
    expect('buscarListingsNaAmazon lerListingNaAmazon'.match(ESCRITA_NO_ANUNCIO)).toBeNull();
  });

  // An app-wide parse: CI headroom, not a budget.
  it(
    '★ across lib, app, functions and scripts, the body is imported by exactly its route, and the turn by the body alone',
    { timeout: 30_000 },
    () => {
      const fontes = fontesDeTodoOApp().map((p) => [relApp(p), readFileSync(p, 'utf8')] as const);
      const importadoresDe = (alvo: string) =>
        fontes
          .filter(([arquivo, texto]) => importaModulo(arquivo, texto, alvo.replace(/\.ts$/, '')))
          .map(([arquivo]) => arquivo)
          .sort();
      expect(importadoresDe(CORPO_AO_VIVO)).toEqual([ROTA_AO_VIVO]);
      expect(importadoresDe('lib/amazon/anunciosAoVivo/vezAoVivo.ts')).toEqual([CORPO_AO_VIVO]);
    },
  );

  it('★ the route is thin and asks for BOTH bits in ONE call, before its body', () => {
    const texto = lerDoApp(ROTA_AO_VIVO) ?? '';
    expect(
      especificadores(texto).filter((e) => e.includes('/lib/amazon/') && !e.includes('/core/')),
    ).toEqual(['@/lib/amazon/anunciosAoVivo/corpoAnunciosAoVivo']);
    expect(nomesImportadosDe(texto, '@/lib/amazon/anunciosAoVivo/corpoAnunciosAoVivo')).toEqual([
      'responderAnunciosAoVivoAmazon',
    ]);
    const codigo = semComentarios(texto);
    // The same two bits as the definition routes', by the same pattern (its near-misses are there).
    expect(codigo.match(AMBOS_OS_BITS_DA_DEFINICAO) ?? []).toHaveLength(1);
    expect(codigo.match(/\bverifyCaller\(/g) ?? []).toHaveLength(1);
    const chamadaDoCorpo = codigo.search(/\bresponderAnunciosAoVivoAmazon\(/);
    expect(chamadaDoCorpo).toBeGreaterThan(-1);
    expect(codigo.search(AMBOS_OS_BITS_DA_DEFINICAO)).toBeLessThan(chamadaDoCorpo);
  });

  it(
    '★ on the App Hosting walks the batched live read is named by the live read’s body alone, which calls it once: another caller would read beside it, with no turn',
    { timeout: 30_000 },
    () => {
      // The NAME, so an import under another name or the function passed as a value counts too.
      const nome = /\blerListingsEmLoteAmazon\b/;
      const nomeiam = (entradas: readonly string[]) =>
        fechoDeImportacoes([...entradas], lerDoApp, resolverAliasDoApp(lerDoApp)).arquivos.filter(
          (a) => nome.test(semComentarios(lerDoApp(a) ?? '')),
        );
      expect(nome.test('import { lerListingsEmLoteAmazon as ler } from "x";')).toBe(true);
      // The second one is the declaration.
      expect(nomeiam(entradasDaUniaoDoAppHosting())).toEqual([
        CORPO_AO_VIVO,
        'lib/amazon/listings/leituraLoteListings.ts',
      ]);
      expect(nomeiam([ARQUIVO_ROTA_ETIQUETA])).toEqual([]);
      const corpo = semComentarios(lerDoApp(CORPO_AO_VIVO) ?? '');
      expect(corpo.match(/\blerListingsEmLoteAmazon\s*\(/g) ?? []).toHaveLength(1);
      expect(corpo.match(/\bcomVezAoVivo\s*\(/g) ?? []).toHaveLength(1);
    },
  );

  it('★ the three triggers’ forbidden lists refuse every module of anunciosAoVivo/', () => {
    for (const arquivo of pasta.map((p) => `lib/amazon/${rel(p)}`)) {
      for (const lista of [
        PROIBIDOS_NO_GATILHO,
        PROIBIDOS_NO_GATILHO_NFE,
        PROIBIDOS_NO_GATILHO_ANCORA,
      ]) {
        expect(
          lista.some((re) => re.test(arquivo)),
          arquivo,
        ).toBe(true);
      }
    }
  });
});

describe('W5: the manual write entry and the notifications setup', () => {
  // An app-wide parse: CI headroom, not a budget.
  it(
    `★ the manual entry is CALLED by exactly one production file, the W5 module, and NAMED by no other but the engine: ${CHAMADORES_DA_ESCRITA_MANUAL.join(', ')}`,
    { timeout: 30_000 },
    () => {
      const fontes = fontesDoChamadorDeSearchOrders();
      const chamam = fontes
        .filter((p) => chamaAEscritaManual(readFileSync(p, 'utf8')))
        .map(relApp)
        .sort();
      expect(chamam).toEqual(CHAMADORES_DA_ESCRITA_MANUAL);
      const nomeiam = fontes
        .filter((p) => nomeiaAEscritaManual(readFileSync(p, 'utf8')))
        .map(relApp)
        .sort();
      expect(nomeiam).toEqual([MOTOR_DE_ESCRITA, ...CHAMADORES_DA_ESCRITA_MANUAL].sort());
      // The flows' rosters are untouched: no write flow calls the valve-free entry.
      for (const chamador of [
        ...CHAMADORES_DO_MOTOR_DE_ESCRITA,
        ...CHAMADORES_DO_LOTE_DE_ESCRITA,
      ]) {
        expect(nomeiaAEscritaManual(lerDoApp(chamador) ?? ''), chamador).toBe(false);
      }
      // Anti-vacuity: the engine declares the entry and does not call it; the
      // scan read the functions codebase and the scripts.
      const motor = semComentarios(lerDoApp(MOTOR_DE_ESCRITA) ?? '');
      expect(motor).toMatch(/\bfunction\s+executarEscritaManualAmazon\s*</);
      expect(chamaAEscritaManual(motor)).toBe(false);
      expect(fontes.map(relApp)).toEqual(
        expect.arrayContaining(['functions/src/index.ts', 'scripts/sanitizar.ts']),
      );
    },
  );

  // An app-wide parse: CI headroom, not a budget.
  it(
    `★ the W5 module is imported by ONE production file, the script, and is the ONE caller of the package's notifications helpers: ${MODULO_DA_ASSINATURA}`,
    { timeout: 30_000 },
    () => {
      const fontes = fontesDoChamadorDeSearchOrders();
      const importam = fontes
        .filter((p) =>
          especificadores(readFileSync(p, 'utf8')).some((e) =>
            /(?:^|\/)notificacoes\/assinaturaNotificacoes$/.test(e),
          ),
        )
        .map(relApp)
        .sort();
      expect(importam).toEqual(IMPORTADORES_DA_ASSINATURA);
      const nomeiam = fontes
        .filter((p) => CHAMADA_DAS_NOTIFICACOES.test(semComentarios(readFileSync(p, 'utf8'))))
        .map(relApp)
        .sort();
      expect(nomeiam.filter((p) => !NOMEIAM_AS_NOTIFICACOES_SEM_CHAMAR.includes(p))).toEqual([
        MODULO_DA_ASSINATURA,
      ]);
      // The exemption is real: the redactor names the paths (its table rows)
      // and none of the helpers.
      expect(nomeiam).toEqual(expect.arrayContaining(NOMEIAM_AS_NOTIFICACOES_SEM_CHAMAR));
      for (const isento of NOMEIAM_AS_NOTIFICACOES_SEM_CHAMAR) {
        const texto = semComentarios(lerDoApp(isento) ?? '');
        for (const ajudante of AJUDANTES_DAS_NOTIFICACOES) {
          expect(texto, `${isento}: ${ajudante}`).not.toMatch(new RegExp(`\\b${ajudante}\\b`));
        }
      }
      // The grantless exchange: the package's by the context module alone, its
      // wrapper by the context module (declaration) and the W5 module alone.
      const nomeiamATroca = (re: RegExp) =>
        fontes
          .filter((p) => re.test(semComentarios(readFileSync(p, 'utf8'))))
          .map(relApp)
          .sort();
      expect(nomeiamATroca(/\btrocarCredenciaisCliente\b/)).toEqual([
        'lib/amazon/core/contexto.ts',
      ]);
      expect(nomeiamATroca(/\btrocarCredenciaisClienteAmazon\b/)).toEqual([
        'lib/amazon/core/contexto.ts',
        MODULO_DA_ASSINATURA,
      ]);
      // Anti-vacuity: the one caller calls every helper.
      const modulo = semComentarios(lerDoApp(MODULO_DA_ASSINATURA) ?? '');
      for (const ajudante of AJUDANTES_DAS_NOTIFICACOES) {
        expect(modulo, ajudante).toMatch(new RegExp(`\\b${ajudante}\\s*\\(`));
      }
    },
  );

  it('the manual-entry and notifications scans flag what they exist for, and nothing alike (near-misses)', () => {
    for (const fonte of [
      'const r = await executarEscritaManualAmazon({ contexto });',
      'executarEscritaManualAmazon<R>({ contexto });',
    ]) {
      expect(chamaAEscritaManual(fonte), fonte).toBe(true);
      expect(chamaOMotorDeEscrita(fonte), fonte).toBe(false);
      expect(chamaOLoteDeEscrita(fonte), fonte).toBe(false);
    }
    for (const fonte of [
      'export async function executarEscritaManualAmazon<R>(e: E) {}',
      '// executarEscritaManualAmazon(e)',
      'const r = await executarEscritaAmazon({ valvula });',
      'const x = executarEscritaManualAmazonDepois(e);',
    ]) {
      expect(chamaAEscritaManual(fonte), fonte).toBe(false);
    }
    expect(nomeiaAEscritaManual('const m = executarEscritaManualAmazon;')).toBe(true);
    expect(CHAMADA_DAS_NOTIFICACOES.test("fetch('/notifications/v1/destinations')")).toBe(true);
    expect(CHAMADA_DAS_NOTIFICACOES.test('criarAssinaturaAmazon(escritor, e)')).toBe(true);
    expect(CHAMADA_DAS_NOTIFICACOES.test('const notificacoesV1 = 1;')).toBe(false);
    expect(CHAMADA_DAS_NOTIFICACOES.test('lerAssinaturaAmazonDepois(x)')).toBe(false);
  });
});
