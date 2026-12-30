/**
 * The layout rules of `lib/lojaIntegrada`, asserted as raw source text, because
 * breaking any of them fails nothing else:
 *
 *  - Next-free: step 3's functions bundle imports this tree. Only
 *    `core/respond.ts` may import `next/*`, and nothing may reach for the app's
 *    `@/` alias (the admin singleton lives there: `db` is a PARAMETER here);
 *  - no `process.env` read — configuration is a parameter too;
 *  - the test double and its fixtures are imported by tests only;
 *  - the name of the Admin SDK's multi-document atomic-write call appears in NO
 *    file of this app, tests and fakes included. The guard in
 *    `firestore-transaction-inventory.test.js` greps raw text, and a mention —
 *    even in a comment — would demand an inventory class for a site that does
 *    not exist. The word is assembled below so this file does not contain it;
 *  - the logger, the redactor and the valves stay light: `core/redacao.ts` and
 *    `core/refCredencial.ts` import only `zod` and `@delfrance/core/*`, and the
 *    transitive import closure of the logger and of `core/valvulas.ts` never
 *    reaches the Admin SDK, the admin data layer, Next or the app alias;
 *  - the observer seam: outside `core/log.ts`, every observer handed to the
 *    package is exactly `criarObservadorLi(…)` as imported from the logger —
 *    the whole value, under its own name, never shadowed — and no file names
 *    the raw event type: it carries the raw query and the full response text,
 *    and only the logger redacts them;
 *  - the capture sanitizer (`sanitizacao/**`, `fixtures/**`, `scripts/sanitizar.ts`)
 *    cannot reach a network, a process, a token or Firestore: its transitive
 *    import closure — the allow-listed `@delfrance/core/*` subpaths walked too,
 *    not trusted — holds no network or process module, no package client, no
 *    Admin SDK or admin data layer, none of the credential modules, and no text
 *    that calls `fetch`, loads code dynamically, fetches a builtin at run time or
 *    reaches a global by a computed name — and every external module it does
 *    import is on a short allow-list;
 *  - the committed fixture corpus keeps its `.prettierignore` and `.gitattributes`
 *    lines, so a re-run over an unchanged capture writes identical bytes;
 *  - every route that CALLS NOTHING (`ROTAS_SEM_CHAMADA_LI`: the label routing route,
 *    `PUT …/pedidos/[pedidoId]/rota-etiqueta`, step 15, and the product import's status,
 *    cancel, report and tax-review list routes,
 *    `…/conta/[id]/importacoes/[jobId]{,/cancelar,/itens,/revisao}`, step 9)
 *    calls nothing outside the ERP: the run-time import closure of its route file — the app's
 *    `@/` modules walked too, type-only imports set aside because they load nothing —
 *    reaches no package client, no credential module, no context loader, no pacer, no
 *    read switch, no network module and no text that calls `fetch`;
 *  - every READ route — the paid re-check (`GET …/pedidos/[pedidoId]/pagamento`, step 15),
 *    the four catalogue reads (`GET …/conta/[id]/{categorias,marcas,grades,grades/[gradeId]}`,
 *    step 10) and the product import's start (`…/conta/[id]/importacoes`, step 9) — reaches
 *    Loja Integrada only through the context loader, whose first act is the read switch: in
 *    each one's run-time closure no file calls `fetch`, and only `core/contexto.ts` builds a
 *    client, a validating GET or the CDN photo reader;
 *  - in the WHOLE app's non-test source, only `core/contexto.ts` names the CDN reader's factory,
 *    so no photo is downloaded but behind the switch;
 *  - none of those routes can reach the WRITE context (`core/contextoEscrita.ts`) or name its
 *    factory, with no exemption;
 *  - the stock TRIGGER and the kit FAN-OUT (step 12) call nothing outside the ERP: their run-time
 *    closure (the stock producer's root seen as a leaf) reaches no context loader, park, pacer,
 *    write engine or send run, names no client, calls no `fetch`, and loads the package only
 *    where an allow-list says why;
 *  - the price TRIGGER (step 13, PR 13-e) calls nothing outside the ERP either: walked with the
 *    stock trigger's rules, the PRICE producer's root a leaf, its closure reaches no context
 *    loader, park, pacer, write engine or send run — the price send run banned on top — names no
 *    client, calls no `fetch`, and loads the package only through the same allow-list;
 *  - the daily reconcile's price arm, ERP side (step 13, PR 13-f1), is reached from the stock
 *    reconcile's task path and calls nothing outside the ERP: each of its modules is in that path's
 *    closure, and their own closure, walked with the stock trigger's rules (the producer roots
 *    leaves, the price send run banned on top), reaches no context loader, park, pacer, write
 *    engine or send run, names no client and calls no `fetch` — and no module of it so much as
 *    names one, comments included;
 *  - the two operator STOCK routes (`ROTAS_DE_ENFILEIRAMENTO_ESTOQUE_LI`: the manual push
 *    `POST …/enviar-estoque` and the reconcile `POST …/conta/[id]/estoque/reconciliar`, step 12,
 *    PR 12-h) only enqueue: walked with the stock trigger's rules — the App Hosting producer root
 *    `lib/firebase/filasLi.ts` WALKED, not a leaf — plus a ban on every credential module and
 *    `core/contas.ts`, so they read no credential either;
 *  - the two operator PRICE routes (`ROTAS_DE_ENFILEIRAMENTO_PRECO_LI`: the manual push
 *    `POST …/enviar-precos` and "Atualizar preços" `POST …/conta/[id]/preco/atualizar`, step 13, PR
 *    13-g) only enqueue too: the SAME walk, the price send run banned on top;
 *  - the two routes that start listing jobs (`ROTAS_DE_ENFILEIRAMENTO_ANUNCIO_LI`: `POST …/publicar`
 *    and `POST …/anuncio-status`, step 11) only enqueue too: the SAME walk, the job itself and the
 *    send runs banned on top;
 *  - the two listing routes that queue nothing (`ROTAS_SEM_TAREFA_ANUNCIO_LI`, step 11: the listing
 *    card, `GET …/conta/[id]/anuncio/[produtoId]`, and `POST …/desvincular`) stay inside the ERP:
 *    that walk again, and they reach no queue producer either, nor does the unlink reach a valve;
 *  - the app's `getFunctions(` callers are exactly its five composition roots, and each binds only
 *    its own queues: the App Hosting root the stock, price and reads queues, and the writes queue
 *    for the listing payload alone (step 11; the one codebase-wide `TASKS_INVOKER_SA` list grants it
 *    enqueue on the whole queue, so this pin is what keeps the write-back's tasks off it), and the
 *    price root (step 13) the price queue alone;
 *  - the write chokepoint (the write engine's requirement 9, step 7), matched by FULL path in
 *    non-test source: only `core/contextoEscrita.ts` builds a write client; only
 *    `core/escrita.ts` names a package write operation or a write-client method; the write
 *    client's type is named in those two files only; no source names the package's request
 *    core; and no source imports a subpath of the package or reaches its files by a relative
 *    path (its manifest publishes the root alone, and a deep import is how its request core
 *    would be reached). The chokepoint exempts `testing/**`, so nothing in the WHOLE app but a
 *    test may import `testing/`.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pacoteLi from '@delfrance/integrations-loja-integrada';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const RAIZ_LIB = fileURLToPath(new URL('.', import.meta.url));
const RAIZ_APP = fileURLToPath(new URL('../..', import.meta.url));
const RAIZ_REPO = fileURLToPath(new URL('../../../..', import.meta.url));

// The tree is read-only during a run, so each directory is listed, each file read
// and each text stripped (of comments, of type-only imports) ONCE, whatever the
// number of assertions.
const LISTAGENS = new Map<string, readonly string[]>();
const TEXTOS = new Map<string, string>();
const AUSENTES = new Set<string>();
const SEM_COMENTARIOS = new Map<string, string>();
const SEM_IMPORTACOES_DE_TIPO = new Map<string, string>();

function arquivosTs(dir: string): string[] {
  let lista = LISTAGENS.get(dir);
  if (lista === undefined) {
    const saida: string[] = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.next') continue;
      const caminho = join(dir, e.name);
      if (e.isDirectory()) saida.push(...arquivosTs(caminho));
      else if (/\.(ts|tsx|mjs)$/.test(e.name)) saida.push(caminho);
    }
    lista = saida;
    LISTAGENS.set(dir, lista);
  }
  // A copy: the kept list must survive a caller that sorts or pushes in place.
  return [...lista];
}

/** A file's text by ABSOLUTE path; a missing file throws, as the raw read does. */
function lerArquivo(absoluto: string): string {
  let texto = TEXTOS.get(absoluto);
  if (texto === undefined) {
    texto = readFileSync(absoluto, 'utf8');
    TEXTOS.set(absoluto, texto);
  }
  return texto;
}

/** The same, or `null` where nothing exists at the path. */
function lerSeExiste(absoluto: string): string | null {
  if (AUSENTES.has(absoluto)) return null;
  if (TEXTOS.has(absoluto) || existsSync(absoluto)) return lerArquivo(absoluto);
  AUSENTES.add(absoluto);
  return null;
}

const rel = (p: string) => relative(RAIZ_LIB, p).split(sep).join('/');
const relApp = (p: string) => relative(RAIZ_APP, p).split(sep).join('/');
const ehTeste = (p: string) => p.endsWith('.test.ts');

/** Every module specifier in a source text: `from '…'`, `import '…'`, `import('…')`. */
function especificadores(texto: string): string[] {
  const saida: string[] = [];
  const re =
    /\bfrom\s+['"]([^'"]+)['"]|\bimport\s+['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const m of texto.matchAll(re)) saida.push(m[1] ?? m[2] ?? m[3] ?? '');
  return saida;
}

/** A source text by its path relative to `lib/lojaIntegrada`, or `null`. */
type LeitorDeFonte = (caminho: string) => string | null;

const lerDoDisco: LeitorDeFonte = (caminho) => {
  return lerSeExiste(join(RAIZ_LIB, ...caminho.split('/')));
};

/** The same, by path relative to the APP root (`scripts/…`, `lib/lojaIntegrada/…`). */
const lerDoApp: LeitorDeFonte = (caminho) => {
  return lerSeExiste(join(RAIZ_APP, ...caminho.split('/')));
};

/** A non-relative specifier as a source path the walk enters too, or `null` to leave it external. */
type ResolvedorDePacote = (espec: string) => string | null;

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
      const base = posix.normalize(posix.join(posix.dirname(arquivo), espec));
      const alvo = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((c) => ler(c) !== null);
      pendentes.push(alvo ?? base);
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
 * imports too (the sanitizer's own, stricter closure is below). The valves keep
 * their own conta-id grammar: `core/contas.ts` would pull in the collections
 * handle, the credential store and the avisos.
 */
const ENTRADAS_DO_FECHO = [
  'core/log.ts',
  'core/redacao.ts',
  'core/refCredencial.ts',
  'core/valvulas.ts',
];

/* ----------------------------- the sanitizer ------------------------------ */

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

/** What the sanitizer's closure may never import (the plan's list, plus the bare spellings). */
function proibidoNoSanitizador(espec: string): boolean {
  const modulo = espec.replace(/^node:/, '').split('/')[0] ?? '';
  return (
    espec.startsWith('?') ||
    espec.startsWith('firebase-admin') ||
    espec.startsWith('@delfrance/data') ||
    espec === '@delfrance/integrations-loja-integrada' ||
    espec.startsWith('@delfrance/integrations-loja-integrada/') ||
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
  // The catalogue-id pseudonyms (`sanitizacao/pseudonimo.ts`): an HMAC, and the
  // random bytes of a new key. Computation only; it opens nothing.
  'node:crypto',
]);

/** The modules that hold the credential, the context or Firestore handles. */
const MODULOS_DE_CREDENCIAL = [
  'core/credentialStore',
  'core/contexto',
  'core/estacionamento',
  'core/credencial',
].map((m) => `lib/lojaIntegrada/${m}.ts`);

/**
 * Text that calls the network or loads code the import scan cannot see: a
 * builtin fetched at run time (`process.getBuiltinModule`, `process.binding`),
 * and a global or `process` member reached by a computed name
 * (`globalThis['fe' + 'tch']`), which no name-based pattern could follow.
 */
const CHAMADAS_PROIBIDAS = [
  /\bfetch\s*\(/,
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
  .parse(JSON.parse(lerArquivo(join(RAIZ_REPO, 'packages', 'core', 'package.json')))).exports;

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
 * `texto` with every comment removed, by the TypeScript printer — so a quoted
 * `//` or a regex literal cannot fool it the way a hand-rolled stripper could.
 */
function semComentarios(texto: string): string {
  let codigo = SEM_COMENTARIOS.get(texto);
  if (codigo === undefined) {
    const fonte = ts.createSourceFile(
      'x.ts',
      texto,
      ts.ScriptTarget.Latest,
      false,
      ts.ScriptKind.TS,
    );
    codigo = ts.createPrinter({ removeComments: true }).printFile(fonte);
    SEM_COMENTARIOS.set(texto, codigo);
  }
  return codigo;
}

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

/* --------------------------- the routes that call nothing --------------------------- */

/** The label routing route (step 15): ERP reads and one guarded pedido write, nothing else. */
const ROTA_ETIQUETA =
  'app/api/marketplace/loja-integrada/pedidos/[pedidoId]/rota-etiqueta/route.ts';

/**
 * What a call-free route's closure may never reach: the modules that hold a Loja Integrada
 * client's inputs (the credential, the context loader), the pacer and the read switch. A route
 * that calls nothing has no use for any of them.
 */
const MODULOS_FORA_DA_ROTA_ETIQUETA = [
  ...MODULOS_DE_CREDENCIAL,
  'lib/lojaIntegrada/core/valvulas.ts',
  'lib/lojaIntegrada/core/ritmo.ts',
  'lib/lojaIntegrada/core/contextoEscrita.ts',
];

/** The write context: no step-15 route may reach it, or name its factory or its loader. */
const MODULO_DO_CONTEXTO_DE_ESCRITA = 'lib/lojaIntegrada/core/contextoEscrita.ts';
const NOMES_DO_CONTEXTO_DE_ESCRITA = /\b(criarClienteEscritaLi|loadLojaIntegradaContextoEscrita)\b/;

/**
 * `texto` without its type-only imports and re-exports (`import type …`, `export type … from`):
 * they are erased at emit and load nothing at run time. Anything else stays — an inline
 * `import { type A } from 'x'` too, which keeps the module load under `verbatimModuleSyntax` —
 * so the walk follows every module the code can load.
 */
function semImportacoesDeTipo(texto: string): string {
  const guardado = SEM_IMPORTACOES_DE_TIPO.get(texto);
  if (guardado !== undefined) return guardado;
  const fonte = ts.createSourceFile('x.ts', texto, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  let saida = texto;
  for (const s of [...fonte.statements].reverse()) {
    const soDeTipo =
      (ts.isImportDeclaration(s) && s.importClause?.isTypeOnly === true) ||
      (ts.isExportDeclaration(s) && s.isTypeOnly);
    if (soDeTipo) saida = saida.slice(0, s.getStart(fonte)) + saida.slice(s.getEnd());
  }
  SEM_IMPORTACOES_DE_TIPO.set(texto, saida);
  return saida;
}

/**
 * `@/x` → the app-relative source file it names, so the walk enters the app's own aliased
 * modules instead of stopping at them. A name that resolves to no file is returned as is, and
 * the walk reports it as `?<path>` — fail closed.
 */
function resolverAliasDoApp(ler: LeitorDeFonte): ResolvedorDePacote {
  return (espec) => {
    if (!espec.startsWith('@/')) return null;
    const base = espec.slice(2);
    return [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((c) => ler(c) !== null) ?? base;
  };
}

/**
 * Why the run-time closure from `entradas` (app-relative paths) lets a call-free route reach
 * outside the ERP; empty when it does not. The files are scanned RAW for a `fetch` call: a comment
 * that spells one fails too.
 */
function violacoesDaRotaSemChamada(entradas: readonly string[], lerBruto: LeitorDeFonte): string[] {
  const ler: LeitorDeFonte = (caminho) => {
    const texto = lerBruto(caminho);
    return texto === null ? null : semImportacoesDeTipo(texto);
  };
  const fecho = fechoDeImportacoes(entradas, ler, resolverAliasDoApp(ler));
  const violacoes: string[] = [];
  for (const espec of fecho.externos) {
    const modulo = espec.replace(/^node:/, '').split('/')[0] ?? '';
    if (
      espec.startsWith('?') ||
      espec === '@delfrance/integrations-loja-integrada' ||
      espec.startsWith('@delfrance/integrations-loja-integrada/') ||
      espec === 'undici' ||
      MODULOS_DE_REDE_OU_PROCESSO.has(modulo)
    ) {
      violacoes.push(`imports ${espec}`);
    }
  }
  for (const arquivo of fecho.arquivos) {
    if (MODULOS_FORA_DA_ROTA_ETIQUETA.includes(arquivo)) violacoes.push(`reaches ${arquivo}`);
    const texto = lerBruto(arquivo) ?? '';
    if (/\bfetch\s*\(/.test(texto)) violacoes.push(`${arquivo} calls fetch`);
    if (NOMES_DO_CONTEXTO_DE_ESCRITA.test(texto)) {
      violacoes.push(`${arquivo} names the write context`);
    }
  }
  return violacoes;
}

/* ------------------------------ the read routes ----------------------------- */

/** The paid re-check route (step 15): ERP reads, then ONE read through the context loader. */
const ROTA_PAGAMENTO = 'app/api/marketplace/loja-integrada/pedidos/[pedidoId]/pagamento/route.ts';

/** The folder of every operator route. */
const PASTA_DAS_ROTAS = 'app/api/marketplace/loja-integrada';

/** The conta route family's folder: the credential routes and the catalogue reads (step 10). */
const PASTA_DA_CONTA = `${PASTA_DAS_ROTAS}/conta/[id]`;

/** The catalogue core every catalogue route delegates to. */
const NUCLEO_DO_CATALOGO = 'lib/lojaIntegrada/catalogo/catalogo.ts';

/** The product import's job routes' folder (step 9). */
const PASTA_DAS_IMPORTACOES = `${PASTA_DA_CONTA}/importacoes`;

/**
 * The product import's lifecycle module: the ONE core of its status, cancel and report routes. The
 * tax-review list route reads the job through it too, and the list through its own core.
 */
const NUCLEO_DO_JOB = 'lib/lojaIntegrada/importacao/job.ts';

/**
 * The tax-review list as read (step 9): the core of the list route, shared with the `revisao`
 * phase — which is why it is not in `revisaoFiscal.ts`, whose closure reaches the package.
 */
const NUCLEO_DA_LISTA_REVISAO = 'lib/lojaIntegrada/importacao/listaRevisaoFiscal.ts';

/**
 * Every route that READS Loja Integrada, with the core it delegates to: each must reach the store
 * through the context loader only. A new read route joins this list, or its closure goes unwalked.
 * The import's start makes no call at all, but it loads the context (the switch FIRST), so its
 * closure reaches the client's builder and is walked by these rules.
 */
const ROTAS_DE_LEITURA_LI: readonly (readonly [string, string])[] = [
  [ROTA_PAGAMENTO, 'lib/lojaIntegrada/pedidos/conferenciaPagamento.ts'],
  [`${PASTA_DA_CONTA}/categorias/route.ts`, NUCLEO_DO_CATALOGO],
  [`${PASTA_DA_CONTA}/marcas/route.ts`, NUCLEO_DO_CATALOGO],
  [`${PASTA_DA_CONTA}/grades/route.ts`, NUCLEO_DO_CATALOGO],
  [`${PASTA_DA_CONTA}/grades/[gradeId]/route.ts`, NUCLEO_DO_CATALOGO],
  [`${PASTA_DAS_IMPORTACOES}/route.ts`, 'lib/lojaIntegrada/importacao/inicio.ts'],
];

/**
 * Every route that calls NOTHING outside the ERP, with the core it delegates to, walked with the
 * label routing route's rules (no client input, no context, no pacer, no switch, no `fetch`). A new
 * call-free route joins this list, or its closure goes unwalked.
 */
const ROTA_PEDIDO_MANUAL = `${PASTA_DA_CONTA}/pedidos/importar/route.ts`;
const NUCLEO_PEDIDO_MANUAL = 'lib/lojaIntegrada/pedidos/solicitacaoPedidoManualLi.ts';
const ROTAS_SEM_CHAMADA_LI: readonly (readonly [string, string])[] = [
  [ROTA_ETIQUETA, 'lib/lojaIntegrada/pedidos/rotaEtiqueta.ts'],
  [`${PASTA_DAS_IMPORTACOES}/[jobId]/route.ts`, NUCLEO_DO_JOB],
  [`${PASTA_DAS_IMPORTACOES}/[jobId]/cancelar/route.ts`, NUCLEO_DO_JOB],
  [`${PASTA_DAS_IMPORTACOES}/[jobId]/itens/route.ts`, NUCLEO_DO_JOB],
  [`${PASTA_DAS_IMPORTACOES}/[jobId]/revisao/route.ts`, NUCLEO_DA_LISTA_REVISAO],
  [`${PASTA_DA_CONTA}/pedidos/importar/[solicitacaoId]/route.ts`, NUCLEO_PEDIDO_MANUAL],
  // What became of a push's price sends (outside the conta folder): one `getAll` by id.
  [
    'app/api/marketplace/loja-integrada/enviar-precos/resultados/route.ts',
    'lib/lojaIntegrada/preco/resultadosPrecoLi.ts',
  ],
  // How an "Atualizar preços" request is going: at most three documents.
  [
    `${PASTA_DA_CONTA}/preco/atualizar/status/route.ts`,
    'lib/lojaIntegrada/preco/situacaoPrecoLi.ts',
  ],
];

/** The product import's dispatch (step 9): one slice of a job, run by the reads queue. */
const DESPACHO_DA_IMPORTACAO = 'lib/lojaIntegrada/importacao/despacho.ts';

/** The reads queue's handler: it routes `tipo: importacao` to the dispatch and hands it its deps. */
const FILA_DE_LEITURA = 'functions/src/filaLeitura.ts';

/**
 * The product import's TASK path (step 9): the reads queue's handler that routes an import task,
 * the job-creation trigger, the one binding of a dispatch's deps, and the dispatch itself. No route
 * reaches them, so the read routes' walk never sees them; this list is walked with the SAME rules —
 * Loja Integrada through the context loader only, whose first act is the read switch. The handler
 * is an ENTRY of its own: walking forward from the deps binding and the dispatch never reaches the
 * file that imports them, so a client or a `fetch` written there would go unseen.
 */
const CAMINHO_DA_TAREFA_DA_IMPORTACAO = [
  FILA_DE_LEITURA,
  'functions/src/depsImportacao.ts',
  'functions/src/onImportacaoLojaIntegradaCriada.ts',
  DESPACHO_DA_IMPORTACAO,
] as const;

/**
 * The daily stock reconcile's TASK path (step 12, PR 12-g): the reads queue's handler (an entry of
 * its own, as for the import), the one binding of a slice's deps, and the slice. Its store phase
 * (`faseLi.ts`) is the reconcile's only reach into Loja Integrada, walked with the read routes'
 * rules: through the context loader only, whose first act is the read switch.
 */
const CAMINHO_DA_TAREFA_DO_RECONCILE = [
  FILA_DE_LEITURA,
  'functions/src/depsReconcileEstoque.ts',
  'lib/lojaIntegrada/estoque/reconcile/despachoReconcile.ts',
] as const;

/** The reconcile's store phase: the one module of that path that calls Loja Integrada. */
const FASE_LI_DO_RECONCILE = 'lib/lojaIntegrada/estoque/reconcile/faseLi.ts';

/** The reconcile's PRICE QUEUE phase (step 13, PR 13-f3, `fila-preco`): the price sends' one producer in the slice. */
const FILA_PRECO_DO_RECONCILE = 'lib/lojaIntegrada/estoque/reconcile/filaPrecoReconcile.ts';

/**
 * The daily reconcile's PRICE ARM, ERP side (step 13, PR 13-f1), each module reached from the
 * slice: the both-valve gate, the price state, the pure walk arm and its page reader, the parents
 * phase, the uncached conta re-read with the folded tabelas, the price end and the price units'
 * budget. None calls Loja Integrada, so each is walked with the stock trigger's rules (no context,
 * park, pacer, write engine or send run, no client named, no `fetch`) and must ALSO be in the
 * task path's closure — a module the slice stopped reaching would leave these rows proving nothing.
 */
const MODULOS_DO_BRACO_DE_PRECO_DO_RECONCILE = [
  'lib/lojaIntegrada/estoque/reconcile/armasReconcile.ts',
  'lib/lojaIntegrada/estoque/reconcile/estadoPrecoReconcile.ts',
  'lib/lojaIntegrada/estoque/reconcile/armaPrecoErp.ts',
  'lib/lojaIntegrada/estoque/reconcile/paginaErpReconcile.ts',
  'lib/lojaIntegrada/estoque/reconcile/paisPrecoReconcile.ts',
  'lib/lojaIntegrada/estoque/reconcile/contasPrecoReconcile.ts',
  'lib/lojaIntegrada/estoque/reconcile/fimPrecoReconcile.ts',
  'lib/lojaIntegrada/estoque/reconcile/orcamentoPrecoReconcile.ts',
  // PR 13-f2: everything the store read DECIDES (pure; the price end reads its counter names
  // from here, so the end never reaches the module that calls).
  'lib/lojaIntegrada/estoque/reconcile/candidatosPrecoReconcile.ts',
  // PR 13-f3: the price queue phase, its memory rules and the price slot — it ENQUEUES through
  // the pure producer and writes the slot, and may reach nothing a store call needs.
  FILA_PRECO_DO_RECONCILE,
  'lib/lojaIntegrada/estoque/reconcile/memoriaPrecoReconcile.ts',
  'lib/lojaIntegrada/preco/slotPrecoLi.ts',
] as const;

/**
 * The reconcile's PRICE STORE READ (step 13, PR 13-f2, `li-preco`): the one price module that calls
 * Loja Integrada, by id, through the context loader only — walked with the read routes' rules, as
 * the stock store phase is.
 */
const FASE_LI_PRECO_DO_RECONCILE = 'lib/lojaIntegrada/estoque/reconcile/faseLiPreco.ts';

/** The slice's runtime binding, where production hands the store read its by-id reader. */
const DEPS_DA_TAREFA_DO_RECONCILE = 'functions/src/depsReconcileEstoque.ts';

/**
 * The shared time-budget arithmetic (`importacao/orcamento.ts`: the import's, the stock reconcile's
 * and the price arm's one rule), a LEAF of the price arm's walk: it reads the package's two request
 * deadlines and the pacer's interval as CONSTANTS to size a unit's worst case, so walking into it
 * would put the package and the pacer module in a closure that calls neither. Its own text is still
 * scanned (no `fetch`, no client, no context loader named); what it computes is pinned where it
 * lives (`importacao/orcamento.test.ts`, `prazos.test.ts`).
 */
const ORCAMENTO_DA_IMPORTACAO = 'lib/lojaIntegrada/importacao/orcamento.ts';

/** The complete step's photos (step 9, PR 9-d): the dispatch's ONE path to the CDN. */
const MODULO_DAS_FOTOS = 'lib/lojaIntegrada/importacao/fotos.ts';

/**
 * The complete step's modules (step 9, PR 9-d), each reached from the dispatch: the task path's
 * walk must hold every one, so a call or a client written in any of them is seen.
 */
const MODULOS_DO_COMPLETAR = [
  'lib/lojaIntegrada/importacao/categorias.ts',
  'lib/lojaIntegrada/importacao/completar.ts',
  'lib/lojaIntegrada/importacao/familiaNova.ts',
  'lib/lojaIntegrada/importacao/filhoNovo.ts',
  MODULO_DAS_FOTOS,
  'lib/lojaIntegrada/importacao/revisaoFiscal.ts',
] as const;

/**
 * The stock TRIGGER and the kit FAN-OUT (step 12, PR 12-f): neither calls Loja Integrada, and
 * neither may reach what a call needs. The trigger's root and work, and the fan-out's work, are
 * the ENTRIES; the stock queue's handler is not, because it routes the send run too, which does
 * call (through its write context).
 */
const CAMINHO_DO_GATILHO_DE_ESTOQUE = [
  'functions/src/onEstoqueLojaIntegrada.ts',
  'lib/lojaIntegrada/estoque/gatilhoEstoque.ts',
  'lib/lojaIntegrada/estoque/processarKitsEstoque.ts',
] as const;

/**
 * What that closure may never reach: both context loaders, the park, the pacer, the write engine
 * and the send run (whose closure holds all of those).
 */
const MODULOS_FORA_DO_GATILHO_DE_ESTOQUE = [
  'lib/lojaIntegrada/core/contexto.ts',
  'lib/lojaIntegrada/core/contextoEscrita.ts',
  'lib/lojaIntegrada/core/estacionamento.ts',
  'lib/lojaIntegrada/core/ritmo.ts',
  'lib/lojaIntegrada/core/escrita.ts',
  'lib/lojaIntegrada/estoque/processarEstoque.ts',
];

/** What no file of that closure may name: a client, the validating GET, the CDN reader, a context loader. */
const NOMES_DE_CHAMADA_DO_GATILHO_DE_ESTOQUE =
  /\b(criarClienteLeituraLi|criarClienteEscritaLi|validarPersonalToken|criarLeitorCdnLi|loadLojaIntegradaContext|loadLojaIntegradaContextoEscrita)\b/;

/**
 * The ONLY files of that closure that LOAD the package at run time, each for a reason: the link
 * reader's constants (`pedidos/vinculoProdutoLi.ts`: the index fields and the limit the shared
 * link readers use). A load, never a call: the closure names no client (above).
 */
const CARREGAM_O_PACOTE_NO_GATILHO_DE_ESTOQUE = ['lib/lojaIntegrada/pedidos/vinculoProdutoLi.ts'];

/**
 * The stock queue's producer ROOT (`functions/src/agendadorEstoque.ts`), a LEAF of this walk: it
 * binds the Admin SDK's task queue through the reads root's region and valve readers
 * (`functions/src/agendador.ts`, which loads the reads pipeline and with it the read context), so
 * walking into it would put every reads-queue module in the trigger's closure. What it may do is
 * pinned where it lives (`functions/src/agendadorEstoque.test.ts`, `functions/src/index.test.ts`);
 * here it is seen, and not entered.
 */
const RAIZ_DO_PRODUTOR_DE_ESTOQUE = 'functions/src/agendadorEstoque.ts';

/**
 * The READS queue's producer root (`functions/src/agendador.ts`), a LEAF of the reconcile's
 * schedule and conta-arms walk for the same reason: it binds the reads pipeline's queue, and
 * walking into it would put the whole reads queue in a closure that enqueues one task.
 */
const RAIZ_DO_PRODUTOR_DE_LEITURA = 'functions/src/agendador.ts';

/**
 * The AUTOMATIC price paths step 13 once had, REMOVED so a price reaches Loja Integrada only through
 * an operator's click: the price trigger on every ERP produto write (PR 13-e) and the conta
 * trigger's tabela arm (PR 13-f4). The test below fails if any of them comes back.
 */
const CAMINHOS_DE_PRECO_AUTOMATICO_REMOVIDOS = [
  'functions/src/onPrecoLojaIntegrada.ts',
  'lib/lojaIntegrada/preco/gatilhoPreco.ts',
  'lib/lojaIntegrada/preco/relevanciaPrecoLi.ts',
  'lib/lojaIntegrada/preco/mapaTabelasLi.ts',
  'lib/lojaIntegrada/preco/gatilhoTabelaPrecoLi.ts',
] as const;

/**
 * The price queue's producer ROOT (`functions/src/agendadorPreco.ts`), a LEAF of that walk for the
 * stock root's reason: it binds the Admin SDK's task queue through the reads root's region and
 * valve readers, so walking into it would put every reads-queue module in a walked closure.
 * What it may do is pinned where it lives (`functions/src/agendadorPreco.test.ts`).
 */
const RAIZ_DO_PRODUTOR_DE_PRECO = 'functions/src/agendadorPreco.ts';

/** What an enqueue-only price closure may additionally never reach: the price send run. */
const MODULOS_FORA_DO_GATILHO_DE_PRECO = ['lib/lojaIntegrada/preco/processarPreco.ts'];

/**
 * The reconcile's NIGHTLY START, its DEPÓSITO-CHANGE arm (step 12, PR 12-g), and the conta trigger
 * that carries it: each enqueues ONE reads-queue task and reads nothing, so none may reach what a
 * Loja Integrada call needs — walked with the stock trigger's rules, both producer roots leaves.
 */
const CAMINHO_DO_INICIO_DO_RECONCILE = [
  'functions/src/reconciliarEstoque.ts',
  'lib/lojaIntegrada/estoque/reconcile/agendamentoReconcile.ts',
  'lib/lojaIntegrada/estoque/reconcile/gatilhoDepositoLi.ts',
  'functions/src/onIntegracaoLojaIntegradaChanged.ts',
] as const;

/** The manual stock push (step 12, PR 12-h): enqueue-only, through the App Hosting root. */
const ROTA_ENVIO_ESTOQUE = 'app/api/marketplace/loja-integrada/enviar-estoque/route.ts';

/** The operator's stock reconcile (step 12, PR 12-h): ONE named first slice on the reads queue. */
const ROTA_RECONCILIAR_ESTOQUE = `${PASTA_DA_CONTA}/estoque/reconciliar/route.ts`;

/** The manual price push (step 13, PR 13-g): enqueue-only, through the App Hosting root. */
const ROTA_ENVIO_PRECO = 'app/api/marketplace/loja-integrada/enviar-precos/route.ts';

/** "Atualizar preços" (step 13, PR 13-g): ONE named first slice, with its request, on the reads queue. */
const ROTA_ATUALIZAR_PRECO = `${PASTA_DA_CONTA}/preco/atualizar/route.ts`;

/** An Enviar (step 11): the listing document, then the job's first task on the writes queue. */
const ROTA_PUBLICAR = `${PASTA_DAS_ROTAS}/publicar/route.ts`;

/** A Pausar or a Reativar of many products (step 11): the same, once per main product. */
const ROTA_ANUNCIO_STATUS = `${PASTA_DAS_ROTAS}/anuncio-status/route.ts`;

/** What the listing card shows of one product (step 11): Firestore reads alone. */
const ROTA_CARTAO = `${PASTA_DA_CONTA}/anuncio/[produtoId]/route.ts`;

/** An unlink (step 11): Firestore reads, and deletes of the ERP's own link documents. */
const ROTA_DESVINCULAR = `${PASTA_DAS_ROTAS}/desvincular/route.ts`;

/** The App Hosting composition root of those routes' producers: WALKED by their walk, never a leaf. */
const RAIZ_DO_APP_HOSTING = 'lib/firebase/filasLi.ts';

/**
 * Why the App Hosting root (source `fonte`) binds the WRITES queue, whose name is `nomeDaFila`, to
 * more than a listing job's first task; empty when it does not. The queue also carries the status
 * write-back and its sweep, which only the functions codebase may enqueue.
 */
function violacoesDaFilaDeEscritaNaRaiz(fonte: string, nomeDaFila: string): string[] {
  const codigo = semComentarios(fonte);
  const violacoes: string[] = [];
  const usos = codigo.match(/\bFILA_ESCRITA_LI\b/g)?.length ?? 0;
  if (usos !== 2) {
    violacoes.push(`names the constant ${String(usos)} times, not its import and one use`);
  }
  if (
    !/criarAgendadorAnuncioLi\(\{\s*fila: \(\) => filaDoAppHosting<TarefaAnuncioLi>\(FILA_ESCRITA_LI\)/.test(
      codigo,
    )
  ) {
    violacoes.push('does not bind it as the listing producer’s queue');
  }
  if (
    !/import \{ FILA_ESCRITA_LI \} from ['"]\.\.\/lojaIntegrada\/rastreio\/agendadorEscrita['"]/.test(
      codigo,
    )
  ) {
    violacoes.push('takes more than the name from its module');
  }
  if (codigo.includes(nomeDaFila)) violacoes.push('names the queue by its literal');
  if (/AgendadorEscrita|FilaEscrita(?!_)|TarefaEscrita|VarreduraEscrita/.test(codigo)) {
    violacoes.push('names the write-back’s producer or payload');
  }
  return violacoes;
}

/**
 * The operator's stock routes (step 12, PR 12-h), with the core each delegates to: each only
 * ENQUEUES, so it is walked with the stock trigger's rules (no context, park, pacer, write engine or
 * send run; no client named; no `fetch`; the package loaded only for the link reader's constants)
 * PLUS {@link MODULOS_DE_CREDENCIAL_DAS_ROTAS_DE_ESTOQUE}. A new enqueue-only route joins this list,
 * or its closure goes unwalked. They cannot join `ROTAS_SEM_CHAMADA_LI`: both read the stock valve
 * (`core/valvulas.ts`, which that roster bans with the read switch) and the push reads links
 * through the module that loads the package's constants.
 */
const ROTAS_DE_ENFILEIRAMENTO_ESTOQUE_LI: readonly (readonly [string, string])[] = [
  [ROTA_ENVIO_ESTOQUE, 'lib/lojaIntegrada/estoque/envioManualEstoqueLi.ts'],
  [ROTA_RECONCILIAR_ESTOQUE, 'lib/lojaIntegrada/estoque/reconcile/reconcileManualLi.ts'],
];

/**
 * The operator's price routes (step 13, PR 13-g), with the core each delegates to: enqueue-only,
 * walked exactly as the stock ones — plus {@link MODULOS_FORA_DO_GATILHO_DE_PRECO}, the price send
 * run. A new enqueue-only price route joins this list, or its closure goes unwalked.
 */
const ROTAS_DE_ENFILEIRAMENTO_PRECO_LI: readonly (readonly [string, string])[] = [
  [ROTA_ENVIO_PRECO, 'lib/lojaIntegrada/preco/envioManualPrecoLi.ts'],
  [ROTA_ATUALIZAR_PRECO, 'lib/lojaIntegrada/preco/atualizacaoPrecoLi.ts'],
];

/** The routes that start listing jobs (step 11), with their cores: walked exactly as the stock ones. */
const ROTAS_DE_ENFILEIRAMENTO_ANUNCIO_LI: readonly (readonly [string, string])[] = [
  [ROTA_PUBLICAR, 'lib/lojaIntegrada/anuncio/inicioEnviar.ts'],
  [ROTA_ANUNCIO_STATUS, 'lib/lojaIntegrada/anuncio/statusManualAnuncio.ts'],
];

/**
 * The listing routes that queue nothing (step 11), each with what its walk must enter: walked as
 * those are.
 */
const ROTAS_SEM_TAREFA_ANUNCIO_LI: readonly (readonly [string, readonly string[]])[] = [
  [
    ROTA_CARTAO,
    ['lib/lojaIntegrada/anuncio/cartaoAnuncio.ts', 'lib/lojaIntegrada/anuncio/entradaEnviar.ts'],
  ],
  [
    ROTA_DESVINCULAR,
    [
      'lib/lojaIntegrada/anuncio/desvincularAnuncio.ts',
      'lib/lojaIntegrada/anuncio/avisosAnuncio.ts',
    ],
  ],
];

/** What the listing routes may additionally never reach: the job, and the send runs beside it. */
const MODULOS_FORA_DAS_ROTAS_DE_ANUNCIO = [
  'lib/lojaIntegrada/anuncio/despachoAnuncio.ts',
  'lib/lojaIntegrada/anuncio/criacaoAnuncio.ts',
  'lib/lojaIntegrada/rastreio/notificacaoEscrita.ts',
  'lib/lojaIntegrada/preco/processarPreco.ts',
];

/**
 * What those routes may additionally never reach: every module that holds the credential, and
 * `core/contas.ts` (its wrong-store guard loads the credential store and the fingerprint). The
 * stock trigger's rules alone prove no Loja Integrada call; this proves no credential read.
 */
const MODULOS_DE_CREDENCIAL_DAS_ROTAS_DE_ESTOQUE = [
  ...MODULOS_DE_CREDENCIAL,
  'lib/lojaIntegrada/core/contas.ts',
];

/** `ler` without type-only imports, each producer root in `folhas` read as a file importing nothing. */
function leitorDoGatilhoDeEstoque(
  lerBruto: LeitorDeFonte,
  folhas: readonly string[] = [RAIZ_DO_PRODUTOR_DE_ESTOQUE],
): LeitorDeFonte {
  return (caminho) => {
    const texto = lerBruto(caminho);
    if (texto === null) return null;
    return folhas.includes(caminho) ? '' : semImportacoesDeTipo(texto);
  };
}

/**
 * Why the run-time closure from `entradas` lets the stock trigger or the fan-out reach Loja
 * Integrada; empty when it does not. A `fetch` call is scanned RAW (a comment that spells one
 * fails too); a client's or a context loader's NAME with the comments removed (a doc comment
 * that says what a module is used by is not a call — the walk itself is what proves the reach).
 */
function violacoesDoGatilhoDeEstoque(
  entradas: readonly string[],
  lerBruto: LeitorDeFonte,
  folhas: readonly string[] = [RAIZ_DO_PRODUTOR_DE_ESTOQUE],
  /** Modules this walk bans ON TOP of the trigger's own (the operator routes: the credential). */
  proibidosAlemDoGatilho: readonly string[] = [],
): string[] {
  const ler = leitorDoGatilhoDeEstoque(lerBruto, folhas);
  const fecho = fechoDeImportacoes(entradas, ler, resolverAliasDoApp(ler));
  const violacoes: string[] = [];
  for (const espec of fecho.externos) {
    const modulo = espec.replace(/^node:/, '').split('/')[0] ?? '';
    if (
      espec.startsWith('?') ||
      espec.startsWith('@delfrance/integrations-loja-integrada/') ||
      espec === 'undici' ||
      MODULOS_DE_REDE_OU_PROCESSO.has(modulo)
    ) {
      violacoes.push(`imports ${espec}`);
    }
  }
  for (const arquivo of fecho.arquivos) {
    if (
      MODULOS_FORA_DO_GATILHO_DE_ESTOQUE.includes(arquivo) ||
      proibidosAlemDoGatilho.includes(arquivo)
    ) {
      violacoes.push(`reaches ${arquivo}`);
    }
    const texto = lerBruto(arquivo) ?? '';
    if (/\bfetch\s*\(/.test(texto)) violacoes.push(`${arquivo} calls fetch`);
    if (NOMES_DE_CHAMADA_DO_GATILHO_DE_ESTOQUE.test(semComentarios(texto))) {
      violacoes.push(`${arquivo} names a Loja Integrada client or context`);
    }
    const carrega = especificadores(ler(arquivo) ?? '').includes(
      '@delfrance/integrations-loja-integrada',
    );
    if (carrega && !CARREGAM_O_PACOTE_NO_GATILHO_DE_ESTOQUE.includes(arquivo)) {
      violacoes.push(`${arquivo} loads the package`);
    }
  }
  return violacoes;
}

/** The one module of a read route's closure allowed to build a Loja Integrada client. */
const CONSTRUTOR_DO_CLIENTE = 'lib/lojaIntegrada/core/contexto.ts';

/** What only {@link CONSTRUTOR_DO_CLIENTE} may name: the API client, the validating GET, the CDN reader. */
const CONSTRUTORES_DA_LOJA = /\b(criarClienteLeituraLi|validarPersonalToken|criarLeitorCdnLi)\b/;

/** The CDN photo reader's factory: named by {@link CONSTRUTOR_DO_CLIENTE} alone, app-wide. */
const FABRICA_DO_CDN = /\bcriarLeitorCdnLi\b/;

/**
 * Why the run-time closure from `entradas` lets a read route reach Loja Integrada other than
 * through the context loader (whose first act is the read switch); empty when it does not. The
 * files are scanned RAW: a `fetch` call anywhere, or a client, a validating GET or the CDN reader
 * named outside `core/contexto.ts`, fails — a comment that spells one too.
 */
function violacoesDaRotaDeLeitura(entradas: readonly string[], lerBruto: LeitorDeFonte): string[] {
  const ler: LeitorDeFonte = (caminho) => {
    const texto = lerBruto(caminho);
    return texto === null ? null : semImportacoesDeTipo(texto);
  };
  const fecho = fechoDeImportacoes(entradas, ler, resolverAliasDoApp(ler));
  const violacoes: string[] = [];
  for (const espec of fecho.externos) {
    const modulo = espec.replace(/^node:/, '').split('/')[0] ?? '';
    if (espec.startsWith('?') || espec === 'undici' || MODULOS_DE_REDE_OU_PROCESSO.has(modulo)) {
      violacoes.push(`imports ${espec}`);
    }
  }
  for (const arquivo of fecho.arquivos) {
    const texto = lerBruto(arquivo) ?? '';
    if (/\bfetch\s*\(/.test(texto)) violacoes.push(`${arquivo} calls fetch`);
    if (arquivo !== CONSTRUTOR_DO_CLIENTE && CONSTRUTORES_DA_LOJA.test(texto)) {
      violacoes.push(`${arquivo} reaches Loja Integrada outside the context loader`);
    }
    // No exemption: not even the read context loader may reach or name the write one.
    if (arquivo === MODULO_DO_CONTEXTO_DE_ESCRITA) violacoes.push(`reaches ${arquivo}`);
    if (NOMES_DO_CONTEXTO_DE_ESCRITA.test(texto)) {
      violacoes.push(`${arquivo} names the write context`);
    }
  }
  return violacoes;
}

/* --------------------------- the write chokepoint -------------------------- */

/** The write engine: the ONE module that sends a write (requirement 9). */
const ARQUIVO_DO_MOTOR = 'lib/lojaIntegrada/core/escrita.ts';

/**
 * Who may NAME each write identifier, by full app-relative path — never by basename: the app
 * already has `sanitizacao/escrita.ts`, `pedidos/escritaPedido.ts` and `pedidos/escritaPagamento.ts`.
 * Word-bounded, and read raw (a comment that names one counts): an aliased import or a method
 * reference names it too, while a longer name built on it does not.
 */
const DONOS_DA_ESCRITA: readonly { readonly nome: RegExp; readonly donos: readonly string[] }[] = [
  { nome: /\bcriarClienteEscritaLi\b/, donos: [MODULO_DO_CONTEXTO_DE_ESCRITA] },
  {
    nome: /\b(?:atualizarObjetoEnvioLi|alterarSituacaoPedidoLi|atualizarEstoqueProdutoLi|atualizarPrecoProdutoLi|lerAntesDeEscreverLi|enviarEscritaLi)\b/,
    donos: [ARQUIVO_DO_MOTOR],
  },
  { nome: /\bLiEscritaClient\b/, donos: [MODULO_DO_CONTEXTO_DE_ESCRITA, ARQUIVO_DO_MOTOR] },
  // The package's request core sends a write without the write client: nobody here names it.
  { nome: /\bexecutarLi\b/, donos: [] },
  // The product and photo writes. The reads and the body builders beside them have no row: they
  // cannot write.
  {
    nome: /\b(?:criarProdutoPaiLi|criarProdutoFilhoLi|alterarProdutoLi|criarImagemProdutoLi|apagarImagemProdutoLi)\b/,
    donos: [ARQUIVO_DO_MOTOR],
  },
];

/** The package, whose manifest publishes its root alone. */
const PACOTE_LI = '@delfrance/integrations-loja-integrada';

/**
 * A specifier that reaches the package's files by PATH (a relative `…/integrations/loja-integrada/src/…`):
 * it bypasses the manifest, and so the root's surface, exactly as a subpath would.
 */
const CAMINHO_DO_PACOTE_LI = /(?:^|\/)integrations\/loja-integrada(?:\/|$)/;

/** The chokepoint scans non-test source: a test and `lib/lojaIntegrada/testing/**` name the fakes. */
const ehFonteDaEscrita = (arquivo: string) =>
  !ehTeste(arquivo) && !arquivo.startsWith('lib/lojaIntegrada/testing/');

/**
 * App source that is neither a test, the shared test doubles, nor the test runner's own
 * config and setup files (`vitest.*` at the app root): what must never import `testing/`.
 */
const ehFonteQueNaoTesta = (arquivo: string) =>
  ehFonteDaEscrita(arquivo) && !/^vitest\.[^/]+$/.test(arquivo);

/** The `testing/` imports of a source text (`arquivo` relative to the app root): relative, aliased or deep. */
function importacoesDeTesting(arquivo: string, texto: string): string[] {
  return especificadores(texto)
    .filter((espec) => /(?:^|\/)testing\//.test(espec))
    .map((espec) => `${arquivo} imports ${espec}`);
}

/** Why a source text (`arquivo` relative to the app root) breaks the write chokepoint; empty when it does not. */
function violacoesDaEscrita(arquivo: string, texto: string): string[] {
  const violacoes: string[] = [];
  for (const { nome, donos } of DONOS_DA_ESCRITA) {
    const achado = nome.exec(texto);
    if (achado !== null && !donos.includes(arquivo)) {
      violacoes.push(`${arquivo} names ${achado[0]}`);
    }
  }
  for (const espec of especificadores(texto)) {
    if (espec.startsWith(`${PACOTE_LI}/`) || CAMINHO_DO_PACOTE_LI.test(espec)) {
      violacoes.push(`${arquivo} imports ${espec}`);
    }
  }
  return violacoes;
}

const LINHA_WIRE_PRETTIER = 'apps/loja-integrada/lib/lojaIntegrada/fixtures/__wire__/';
const LINHA_WIRE_ATRIBUTOS =
  'apps/loja-integrada/lib/lojaIntegrada/fixtures/__wire__/** text eol=lf';

/** The one file allowed to see the raw call event and build an observer. */
const ARQUIVO_DO_LOGGER = 'lib/lojaIntegrada/core/log.ts';
/** The logger as a module, relative to the app root (`@/` resolves there). */
const MODULO_DO_LOGGER = 'lib/lojaIntegrada/core/log';
const PROPRIEDADE = 'onChamada: ';
const SEAM_OK = `${PROPRIEDADE}criarObservadorLi(`;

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
 * 1. Every `onChamada` is `onChamada: criarObservadorLi(…)`, and that call is
 *    the WHOLE value: the next token after its closing `)` is `,` or `}` — so
 *    `criarObservadorLi(…) && ((e) => …)` cannot slip an inline observer in.
 * 2. A file that has the seam imports `criarObservadorLi` under its own name
 *    from the logger module, and every other mention of the name is one of its
 *    seam calls — so a local function, a parameter or a renamed import of the
 *    same name cannot stand in for it.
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
        nomes.includes('criarObservadorLi') &&
        moduloDe(arquivo, m[2] ?? '') === MODULO_DO_LOGGER
      ) {
        importacoes.push([m.index, m.index + m[0].length]);
      }
    }
    const fora = [...texto.matchAll(/\bcriarObservadorLi\b/g)]
      .map((m) => m.index)
      .filter((j) => !chamadas.has(j) && !importacoes.some(([a, b]) => j >= a && j < b));
    if (importacoes.length === 0 || fora.length > 0) {
      violacoes.push(
        `${arquivo}: criarObservadorLi is not the logger's (imported from it: ${String(importacoes.length > 0)}; other mentions at ${fora.join(', ') || 'none'})`,
      );
    }
  }
  if (/\bChamadaLi\b/.test(texto)) violacoes.push(`${arquivo}: names ChamadaLi`);
  return violacoes;
}

describe('lib/lojaIntegrada layout', () => {
  const todos = arquivosTs(RAIZ_LIB);
  const fontes = todos.filter((p) => !ehTeste(p));

  it('the scan found the tree', () => {
    expect(fontes.map(rel)).toEqual(
      expect.arrayContaining([
        'avisos/avisos.ts',
        'catalogo/cache.ts',
        'catalogo/catalogo.ts',
        'conta/expiracaoSweep.ts',
        'conta/status.ts',
        'conta/validade.ts',
        'core/credentialStore.ts',
        'core/estacionamento.ts',
        'core/contexto.ts',
        'core/contextoEscrita.ts',
        'core/escrita.ts',
        'core/igualdadeJsonLi.ts',
        'core/respond.ts',
        'core/log.ts',
        'core/redacao.ts',
        'core/refCredencial.ts',
        'core/valvulas.ts',
        'core/ritmo.ts',
        'notificacoes/notificacao.ts',
        'pedidos/dataLi.ts',
        'pedidos/janelaPoll.ts',
        'pedidos/orcamentoPoll.ts',
        'pedidos/pollPedidos.ts',
        'pedidos/rotaEtiqueta.ts',
        'sanitizacao/requisicao.ts',
        'sanitizacao/local.ts',
        'sanitizacao/lote.ts',
        'sanitizacao/capturaParaFixture.ts',
        'sanitizacao/folhas.ts',
        'sanitizacao/executar.ts',
        'sanitizacao/escrita.ts',
        'sanitizacao/pseudonimo.ts',
        'sanitizacao/sistemaNode.ts',
        'fixtures/piiScan.ts',
        'fixtures/wireCorpus.ts',
        'importacao/agendadorImportacao.ts',
        'importacao/despacho.ts',
        'importacao/inicio.ts',
        'importacao/job.ts',
        'importacao/orcamento.ts',
        ...MODULOS_DO_COMPLETAR.map((p) => p.slice('lib/lojaIntegrada/'.length)),
      ]),
    );
  });

  it('only core/respond.ts imports next/*, and nothing imports the @/ alias', () => {
    for (const arquivo of fontes) {
      const texto = lerArquivo(arquivo);
      const importaNext = /from 'next(\/[^']*)?'/.test(texto);
      expect(importaNext, rel(arquivo)).toBe(rel(arquivo) === 'core/respond.ts');
      expect(/from '@\//.test(texto), rel(arquivo)).toBe(false);
    }
  });

  it('reads no process.env', () => {
    for (const arquivo of fontes) {
      expect(lerArquivo(arquivo), rel(arquivo)).not.toContain('process.env');
    }
  });

  it('testing/ is imported by tests only — anywhere in the app (the chokepoint exempts testing/, so nothing else may reach it)', () => {
    const fontesDoApp = arquivosTs(RAIZ_APP).map(relApp).filter(ehFonteQueNaoTesta);
    const violacoes = fontesDoApp.flatMap((p) => importacoesDeTesting(p, lerDoApp(p) ?? ''));
    expect(violacoes).toEqual([]);
    // Anti-vacuity: the scan reached the app's other roots, not only this tree.
    expect(fontesDoApp).toEqual(
      expect.arrayContaining([
        'functions/src/index.ts',
        ...ROTAS_DE_LEITURA_LI.map(([rota]) => rota),
        ...ROTAS_SEM_CHAMADA_LI.map(([rota]) => rota),
        NUCLEO_DO_CATALOGO,
        NUCLEO_DO_JOB,
        ...CAMINHO_DA_TAREFA_DA_IMPORTACAO,
        MODULO_DO_CONTEXTO_DE_ESCRITA,
        'proxy.ts',
      ]),
    );
    expect(fontesDoApp.some((p) => p.startsWith('lib/lojaIntegrada/testing/'))).toBe(false);
  });

  it('core/redacao.ts and core/refCredencial.ts import only zod and @delfrance/core/*', () => {
    const permitido = (espec: string) => espec === 'zod' || espec.startsWith('@delfrance/core/');
    for (const arquivo of ['core/redacao.ts', 'core/refCredencial.ts']) {
      const texto = lerDoDisco(arquivo);
      expect(texto, arquivo).not.toBeNull();
      expect(
        especificadores(texto ?? '').filter((e) => !permitido(e)),
        arquivo,
      ).toEqual([]);
    }
    // Anti-vacuity: the reader sees the redactor's real imports.
    expect(especificadores(lerDoDisco('core/redacao.ts') ?? '')).toEqual(
      expect.arrayContaining(['zod', '@delfrance/core/wire', '@delfrance/core/documents']),
    );
  });

  it('core/igualdadeJsonLi.ts is a LEAF: it imports nothing, so every closure that embeds it stays as it is', () => {
    const texto = lerDoDisco('core/igualdadeJsonLi.ts');
    expect(texto).not.toBeNull();
    expect(texto).toContain('export function deepEqual(');
    expect(especificadores(texto ?? '')).toEqual([]);
  });

  it("the logger's and the valves' import closure reaches no Admin SDK, admin data layer, Next or @/ alias", () => {
    const fecho = fechoDeImportacoes(ENTRADAS_DO_FECHO, lerDoDisco);
    expect(fecho.arquivos).toEqual(ENTRADAS_DO_FECHO.slice().sort());
    expect(fecho.externos.filter(proibidoNoFecho)).toEqual([]);
  });

  it('the observer seam: only criarObservadorLi(…) is handed to the package, and only log.ts names the raw event', () => {
    const fontes = arquivosTs(RAIZ_APP).filter((p) => !ehTeste(p));
    const violacoes = fontes.flatMap((p) => violacoesDoSeam(relApp(p), lerArquivo(p)));
    expect(violacoes).toEqual([]);
    // Anti-vacuity: the four wired sites exist, and the logger itself is exempt.
    const sites = fontes.filter((p) => lerArquivo(p).includes(SEAM_OK)).map(relApp);
    expect(sites.sort()).toEqual([
      'app/api/marketplace/loja-integrada/conta/[id]/credencial/route.ts',
      'app/api/marketplace/loja-integrada/conta/[id]/credencial/validade/route.ts',
      'lib/lojaIntegrada/core/contexto.ts',
      'lib/lojaIntegrada/core/contextoEscrita.ts',
    ]);
    // The write context builds TWO clients, each with its own inline observer (never a shared const).
    const doContextoDeEscrita = lerDoApp(MODULO_DO_CONTEXTO_DE_ESCRITA) ?? '';
    expect(doContextoDeEscrita.split(SEAM_OK)).toHaveLength(3);
    expect(fontes.map(relApp)).toContain(ARQUIVO_DO_LOGGER);
  });

  it('the sanitizer cannot reach a network, a process, a token or Firestore', () => {
    const entradas = [
      ...fontes
        .map(relApp)
        .filter(
          (p) =>
            p.startsWith('lib/lojaIntegrada/sanitizacao/') ||
            p.startsWith('lib/lojaIntegrada/fixtures/'),
        ),
      'scripts/sanitizar.ts',
    ];
    expect(violacoesDoSanitizador(entradas, lerDoApp)).toEqual([]);
    // Anti-vacuity: the walk reached the script, the run and the redactor, and saw real imports.
    const fecho = fechoDeImportacoes(entradas, lerDoApp, resolverPacoteDoSanitizador);
    expect(fecho.arquivos).toEqual(
      expect.arrayContaining([
        'scripts/sanitizar.ts',
        'lib/lojaIntegrada/sanitizacao/executar.ts',
        'lib/lojaIntegrada/sanitizacao/escrita.ts',
        'lib/lojaIntegrada/sanitizacao/pseudonimo.ts',
        'lib/lojaIntegrada/sanitizacao/sistemaNode.ts',
        'lib/lojaIntegrada/fixtures/piiScan.ts',
        'lib/lojaIntegrada/core/redacao.ts',
        // The shared comparator leaf, which imports nothing.
        'lib/lojaIntegrada/core/igualdadeJsonLi.ts',
        // The allow-listed workspace packages are walked too, not trusted.
        '../../packages/core/src/wire/index.ts',
        '../../packages/core/src/wire/prazo.ts',
        '../../packages/core/src/documents/index.ts',
      ]),
    );
    expect(fecho.externos).toEqual(expect.arrayContaining(['node:fs', 'zod']));
  });

  it.each(ROTAS_SEM_CHAMADA_LI)(
    'the call-free route %s reaches nothing outside the ERP: no package client, credential, context, pacer, read switch or fetch in its run-time closure',
    (rota, nucleo) => {
      expect(lerDoApp(rota), rota).not.toBeNull();
      expect(violacoesDaRotaSemChamada([rota], lerDoApp)).toEqual([]);
      // Anti-vacuity: the walk entered the route's own modules through the alias, and saw the
      // data layer it does use.
      const ler: LeitorDeFonte = (c) => {
        const texto = lerDoApp(c);
        return texto === null ? null : semImportacoesDeTipo(texto);
      };
      const fecho = fechoDeImportacoes([rota], ler, resolverAliasDoApp(ler));
      expect(fecho.arquivos).toEqual(
        expect.arrayContaining([
          rota,
          nucleo,
          'lib/lojaIntegrada/core/respond.ts',
          'lib/lojaIntegrada/core/erros.ts',
          'lib/auth/verifyCaller.ts',
        ]),
      );
      expect(fecho.externos).toEqual(
        expect.arrayContaining([
          '@delfrance/schemas',
          '@delfrance/data/admin/collections',
          '@delfrance/data/admin/grpcErrors',
        ]),
      );
    },
  );

  it('the tax-review list route reads the job through the lifecycle and the list through its own core, never through the revisao phase, whose closure reaches the package', () => {
    const ler: LeitorDeFonte = (c) => {
      const texto = lerDoApp(c);
      return texto === null ? null : semImportacoesDeTipo(texto);
    };
    const fecho = fechoDeImportacoes(
      [`${PASTA_DAS_IMPORTACOES}/[jobId]/revisao/route.ts`],
      ler,
      resolverAliasDoApp(ler),
    );
    expect(fecho.arquivos).toEqual(
      expect.arrayContaining([NUCLEO_DO_JOB, NUCLEO_DA_LISTA_REVISAO]),
    );
    const FASE_DA_REVISAO = 'lib/lojaIntegrada/importacao/revisaoFiscal.ts';
    expect(fecho.arquivos).not.toContain(FASE_DA_REVISAO);
    // Why the list has a module of its own: walked by the same rules, the phase fails them.
    expect(violacoesDaRotaSemChamada([FASE_DA_REVISAO], lerDoApp).length).toBeGreaterThan(0);
  });

  it('the type-only import of the package in core/respond.ts is real, and set aside by every call-free walk', () => {
    expect(lerDoApp('lib/lojaIntegrada/core/respond.ts')).toContain(
      "import type { ValidacaoTokenLi } from '@delfrance/integrations-loja-integrada';",
    );
  });

  it('only core/contexto.ts names the CDN reader’s factory, in the WHOLE app’s non-test source', () => {
    const fontesDoApp = arquivosTs(RAIZ_APP)
      .map(relApp)
      .filter((p) => !ehTeste(p));
    const nomeiam = fontesDoApp.filter((p) => FABRICA_DO_CDN.test(lerDoApp(p) ?? ''));
    expect(nomeiam).toEqual([CONSTRUTOR_DO_CLIENTE]);
    // Anti-vacuity: the loader really builds it, after its refusals.
    expect(lerDoApp(CONSTRUTOR_DO_CLIENTE)).toContain('criarLeitorCdnLi({');
  });

  it.each(ROTAS_DE_LEITURA_LI)(
    'the read route %s reaches Loja Integrada only through the context loader: no fetch, and no client or validating GET of its own, in its run-time closure',
    (rota, nucleo) => {
      expect(lerDoApp(rota), rota).not.toBeNull();
      expect(violacoesDaRotaDeLeitura([rota], lerDoApp)).toEqual([]);
      // Anti-vacuity: the walk entered the core and the context loader, and the exemption is real.
      const ler: LeitorDeFonte = (c) => {
        const texto = lerDoApp(c);
        return texto === null ? null : semImportacoesDeTipo(texto);
      };
      const fecho = fechoDeImportacoes([rota], ler, resolverAliasDoApp(ler));
      expect(fecho.arquivos).toEqual(
        expect.arrayContaining([rota, nucleo, CONSTRUTOR_DO_CLIENTE, 'lib/auth/verifyCaller.ts']),
      );
      expect(fecho.externos).toContain('@delfrance/integrations-loja-integrada');
      expect(lerDoApp(CONSTRUTOR_DO_CLIENTE)).toContain('criarClienteLeituraLi({');
    },
  );

  // The widest closure in the app (both reads-queue lanes, every import phase), walked twice:
  // about a second here, eight on a loaded CI runner, so the default timeout would turn load
  // into a red test.
  it(
    'the import task path (the queue handler, trigger, deps, dispatch) reaches Loja Integrada only through the context loader: no fetch, and no client, validating GET or CDN reader of its own, in its run-time closure',
    { timeout: 30_000 },
    () => {
      for (const entrada of CAMINHO_DA_TAREFA_DA_IMPORTACAO) {
        expect(lerDoApp(entrada), entrada).not.toBeNull();
      }
      expect(violacoesDaRotaDeLeitura(CAMINHO_DA_TAREFA_DA_IMPORTACAO, lerDoApp)).toEqual([]);
      // Anti-vacuity: the walk entered the dispatch, its phases and the context loader through the
      // functions codebase's relative imports, and saw the package the context reads through.
      const ler: LeitorDeFonte = (c) => {
        const texto = lerDoApp(c);
        return texto === null ? null : semImportacoesDeTipo(texto);
      };
      const fecho = fechoDeImportacoes(
        CAMINHO_DA_TAREFA_DA_IMPORTACAO,
        ler,
        resolverAliasDoApp(ler),
      );
      expect(fecho.arquivos).toEqual(
        expect.arrayContaining([
          ...CAMINHO_DA_TAREFA_DA_IMPORTACAO,
          CONSTRUTOR_DO_CLIENTE,
          // The handler's OWN imports were walked too: the reads queue's other lane (order intake)
          // rides the same closure and is held to the same rules.
          'functions/src/depsLeitura.ts',
          'lib/lojaIntegrada/notificacoes/notificacao.ts',
          'functions/src/agendador.ts',
          'lib/lojaIntegrada/importacao/agendadorImportacao.ts',
          'lib/lojaIntegrada/importacao/catalogoDoJob.ts',
          'lib/lojaIntegrada/importacao/listagem.ts',
          'lib/lojaIntegrada/importacao/detalhes.ts',
          'lib/lojaIntegrada/importacao/familiaDoJob.ts',
          'lib/lojaIntegrada/importacao/vinculos.ts',
          // The complete step's writers ride the same closure (PR 9-d): the photos, which
          // download from the CDN, are held to the same rules as every read.
          ...MODULOS_DO_COMPLETAR,
        ]),
      );
      expect(fecho.externos).toEqual(
        expect.arrayContaining([
          '@delfrance/integrations-loja-integrada',
          // The photos' shared uploader: the walk reached the photo module's own imports.
          '@delfrance/storage/admin',
        ]),
      );
      // The dispatch loads the context ONCE, and names no package client of its own.
      const despacho = lerDoApp(DESPACHO_DA_IMPORTACAO) ?? '';
      expect(despacho.split('loadLojaIntegradaContext(')).toHaveLength(2);
      // The photos download through the reader the dispatch hands them from THAT context — once,
      // and only through it.
      expect(despacho.split('cdn: this.contextoAtual().cdn')).toHaveLength(2);
      const fotos = lerDoApp(MODULO_DAS_FOTOS) ?? '';
      expect(fotos.split('.baixarImagemLi(')).toHaveLength(2);
      expect(fotos).toContain('deps.cdn.baixarImagemLi(');
    },
  );

  it(
    'the stock reconcile task path (step 12, PR 12-g: the queue handler, deps, slice) reaches Loja Integrada only through the context loader: no fetch, and no client, validating GET or CDN reader of its own',
    { timeout: 30_000 },
    () => {
      for (const entrada of CAMINHO_DA_TAREFA_DO_RECONCILE) {
        expect(lerDoApp(entrada), entrada).not.toBeNull();
      }
      expect(violacoesDaRotaDeLeitura(CAMINHO_DA_TAREFA_DO_RECONCILE, lerDoApp)).toEqual([]);
      // Anti-vacuity: the walk entered the store phase and the context loader it reads through.
      const ler: LeitorDeFonte = (c) => {
        const texto = lerDoApp(c);
        return texto === null ? null : semImportacoesDeTipo(texto);
      };
      const fecho = fechoDeImportacoes(
        CAMINHO_DA_TAREFA_DO_RECONCILE,
        ler,
        resolverAliasDoApp(ler),
      );
      expect(fecho.arquivos).toEqual(
        expect.arrayContaining([
          ...CAMINHO_DA_TAREFA_DO_RECONCILE,
          FASE_LI_DO_RECONCILE,
          CONSTRUTOR_DO_CLIENTE,
          'lib/lojaIntegrada/estoque/reconcile/faseErp.ts',
          'lib/lojaIntegrada/estoque/reconcile/filaReconcile.ts',
          'lib/lojaIntegrada/estoque/reconcile/fimReconcile.ts',
          'lib/lojaIntegrada/estoque/slotEstoqueLi.ts',
          'lib/lojaIntegrada/core/falhaDeLeituraLi.ts',
        ]),
      );
      // Only the store phase loads the context: the queue and end phases never do.
      for (const sem of [
        'lib/lojaIntegrada/estoque/reconcile/filaReconcile.ts',
        'lib/lojaIntegrada/estoque/reconcile/fimReconcile.ts',
      ]) {
        expect(lerDoApp(sem) ?? '', sem).not.toMatch(/\bloadLojaIntegradaContext\b/);
      }
      expect(fecho.externos).toContain('@delfrance/integrations-loja-integrada');
      // The store phase loads the context ONCE, and names no package client of its own.
      const faseLi = lerDoApp(FASE_LI_DO_RECONCILE) ?? '';
      expect(faseLi.split('loadLojaIntegradaContext(')).toHaveLength(2);
      expect(faseLi).toContain('lerPaginaEstoqueLi(contexto.cliente');
      expect(faseLi).toContain('buscarEstoqueProdutoLi(contexto.cliente');
    },
  );

  it(
    'the reconcile’s price arm, ERP side (step 13, PR 13-f1), rides the stock task path and calls NOTHING outside the ERP: every module in the slice’s closure, none reaching a context, park, pacer, write engine or send run, naming a client or a context loader, or calling fetch',
    { timeout: 30_000 },
    () => {
      for (const modulo of MODULOS_DO_BRACO_DE_PRECO_DO_RECONCILE) {
        expect(lerDoApp(modulo), modulo).not.toBeNull();
      }
      // Each one is reached from the task path (walked as the read routes are walked above).
      const ler: LeitorDeFonte = (c) => {
        const texto = lerDoApp(c);
        return texto === null ? null : semImportacoesDeTipo(texto);
      };
      const daTarefa = fechoDeImportacoes(
        CAMINHO_DA_TAREFA_DO_RECONCILE,
        ler,
        resolverAliasDoApp(ler),
      );
      expect(daTarefa.arquivos).toEqual(
        expect.arrayContaining([...MODULOS_DO_BRACO_DE_PRECO_DO_RECONCILE]),
      );
      // Their own closure, walked with the stock trigger's rules plus the price send run's ban:
      // the producer roots leaves, as for the triggers, and so is the shared budget arithmetic
      // (below).
      const folhas = [
        RAIZ_DO_PRODUTOR_DE_ESTOQUE,
        RAIZ_DO_PRODUTOR_DE_LEITURA,
        RAIZ_DO_PRODUTOR_DE_PRECO,
        ORCAMENTO_DA_IMPORTACAO,
      ];
      expect(
        violacoesDoGatilhoDeEstoque(
          MODULOS_DO_BRACO_DE_PRECO_DO_RECONCILE,
          lerDoApp,
          folhas,
          MODULOS_FORA_DO_GATILHO_DE_PRECO,
        ),
      ).toEqual([]);
      // RAW text, comments included: none names the context loader, a client or `fetch` at all.
      for (const modulo of MODULOS_DO_BRACO_DE_PRECO_DO_RECONCILE) {
        const texto = lerDoApp(modulo) ?? '';
        expect(texto, modulo).not.toMatch(NOMES_DE_CHAMADA_DO_GATILHO_DE_ESTOQUE);
        expect(texto, modulo).not.toMatch(/\bfetch\b/);
      }
      // Anti-vacuity: the walk entered the stock walk's page evaluator and readers, the shared
      // link reader, the clear's forma and the avisos; and the rules bite — walked by them, the
      // reconcile's store phase fails on the context loader it reaches.
      const doBraco = fechoDeImportacoes(
        MODULOS_DO_BRACO_DE_PRECO_DO_RECONCILE,
        leitorDoGatilhoDeEstoque(lerDoApp, folhas),
        resolverAliasDoApp(leitorDoGatilhoDeEstoque(lerDoApp, folhas)),
      );
      expect(doBraco.arquivos).toEqual(
        expect.arrayContaining([
          ORCAMENTO_DA_IMPORTACAO,
          'lib/lojaIntegrada/estoque/reconcile/faseErp.ts',
          'lib/lojaIntegrada/estoque/leituraEstoqueErp.ts',
          'lib/lojaIntegrada/preco/leituraPrecoErp.ts',
          'lib/lojaIntegrada/preco/configPrecoLi.ts',
          'lib/lojaIntegrada/preco/tabelasLi.ts',
          'lib/lojaIntegrada/core/valvulas.ts',
          'lib/lojaIntegrada/avisos/avisos.ts',
          ...CARREGAM_O_PACOTE_NO_GATILHO_DE_ESTOQUE,
        ]),
      );
      expect(
        violacoesDoGatilhoDeEstoque([FASE_LI_DO_RECONCILE], lerDoApp, folhas).length,
      ).toBeGreaterThan(0);
    },
  );

  it(
    'the reconcile’s price store read (step 13, PR 13-f2) reaches Loja Integrada only through the context loader, by id: in the slice’s closure, no fetch, no client of its own, one context load, the by-id reader called with the context’s client, no other reader and no price fold of its own',
    { timeout: 30_000 },
    () => {
      expect(lerDoApp(FASE_LI_PRECO_DO_RECONCILE)).not.toBeNull();
      // Reached from the task path: a module the slice stopped reaching would prove nothing here.
      const ler: LeitorDeFonte = (c) => {
        const texto = lerDoApp(c);
        return texto === null ? null : semImportacoesDeTipo(texto);
      };
      const daTarefa = fechoDeImportacoes(
        CAMINHO_DA_TAREFA_DO_RECONCILE,
        ler,
        resolverAliasDoApp(ler),
      );
      expect(daTarefa.arquivos).toContain(FASE_LI_PRECO_DO_RECONCILE);
      // Walked with the read routes' rules: through the context loader only.
      expect(violacoesDaRotaDeLeitura([FASE_LI_PRECO_DO_RECONCILE], lerDoApp)).toEqual([]);
      const doLeitor = fechoDeImportacoes(
        [FASE_LI_PRECO_DO_RECONCILE],
        ler,
        resolverAliasDoApp(ler),
      );
      expect(doLeitor.arquivos).toEqual(
        expect.arrayContaining([
          CONSTRUTOR_DO_CLIENTE,
          'lib/lojaIntegrada/core/falhaDeLeituraLi.ts',
          'lib/lojaIntegrada/estoque/reconcile/candidatosPrecoReconcile.ts',
        ]),
      );
      // RAW text, comments included: ONE context load, the ONE by-id read on its client, no other
      // package reader, and none of the shared price folds (those are the pure module's, which
      // carries the fold inventory's row).
      const texto = lerDoApp(FASE_LI_PRECO_DO_RECONCILE) ?? '';
      expect(texto.split('loadLojaIntegradaContext(')).toHaveLength(2);
      expect(texto.split('lerPrecosPorIdLi(')).toHaveLength(2);
      expect(texto).toContain('lerPrecosPorIdLi(contexto.cliente');
      expect(texto).not.toMatch(
        /\b(lerPagina\w*|buscar\w*Li|listar\w*Li|paginarLi|executarLi|atualizar\w*Li|alterarSituacaoPedidoLi)\b/,
      );
      expect(texto).not.toMatch(/produto_preco\?/);
      expect(texto).not.toMatch(
        /\b(precoRefletidoLi|efetivoPrecoLi|valorPrecoLi|mesmoPrecoLi|promocionalLimpo\w*Li)\b/,
      );
      // The reader the slice is handed: production binds the package's own (the identity is
      // `functions/src/depsReconcileEstoque.test.ts`'s; here, that the bundle's text binds it).
      expect(lerDoApp(DEPS_DA_TAREFA_DO_RECONCILE) ?? '').toMatch(/\blerPrecosPorIdLi\b/);
      // Anti-vacuity: walked with the stock trigger's rules, the store read fails on the context
      // loader it reaches.
      const folhas = [
        RAIZ_DO_PRODUTOR_DE_ESTOQUE,
        RAIZ_DO_PRODUTOR_DE_LEITURA,
        RAIZ_DO_PRODUTOR_DE_PRECO,
        ORCAMENTO_DA_IMPORTACAO,
      ];
      const pelasRegrasDoGatilho = violacoesDoGatilhoDeEstoque(
        [FASE_LI_PRECO_DO_RECONCILE],
        lerDoApp,
        folhas,
      );
      expect(pelasRegrasDoGatilho).toContain(
        `${FASE_LI_PRECO_DO_RECONCILE} names a Loja Integrada client or context`,
      );
    },
  );

  it(
    'the reconcile’s price queue phase (step 13, PR 13-f3) enqueues through the pure price producer at price-slot instants and reaches no store call: in the slice’s closure, the producer and the slot writer reached, never the price send run or the context loader, and the binding hands it the price root',
    { timeout: 30_000 },
    () => {
      const texto = lerDoApp(FILA_PRECO_DO_RECONCILE);
      expect(texto).not.toBeNull();
      const folhas = [
        RAIZ_DO_PRODUTOR_DE_ESTOQUE,
        RAIZ_DO_PRODUTOR_DE_LEITURA,
        RAIZ_DO_PRODUTOR_DE_PRECO,
        ORCAMENTO_DA_IMPORTACAO,
      ];
      // Its own closure, with the stock trigger's rules plus the price send run's ban.
      expect(
        violacoesDoGatilhoDeEstoque(
          [FILA_PRECO_DO_RECONCILE],
          lerDoApp,
          folhas,
          MODULOS_FORA_DO_GATILHO_DE_PRECO,
        ),
      ).toEqual([]);
      const ler = leitorDoGatilhoDeEstoque(lerDoApp, folhas);
      const daFila = fechoDeImportacoes([FILA_PRECO_DO_RECONCILE], ler, resolverAliasDoApp(ler));
      // Anti-vacuity: the walk reached the pure producer, the price slot, the stock slot's writer
      // and the memory rules — and never the send run.
      expect(daFila.arquivos).toEqual(
        expect.arrayContaining([
          'lib/lojaIntegrada/preco/agendadorPreco.ts',
          'lib/lojaIntegrada/preco/slotPrecoLi.ts',
          'lib/lojaIntegrada/estoque/slotEstoqueLi.ts',
          'lib/lojaIntegrada/estoque/reconcile/memoriaPrecoReconcile.ts',
        ]),
      );
      expect(daFila.arquivos).not.toContain('lib/lojaIntegrada/preco/processarPreco.ts');
      // RAW text, comments included: no context loader named; the one enqueue path is the
      // producer's, at instants of the price slot's reservation.
      const raw = texto ?? '';
      expect(raw).not.toMatch(/\bloadLojaIntegradaContext\b/);
      expect(raw).toContain('enfileirarTarefaPrecoLi(');
      expect(raw).toContain('reservarSlotPrecoLi(');
      // Production hands the slice the price root itself (the identity is
      // `functions/src/depsReconcileEstoque.test.ts`'s; here, that the bundle's text binds it).
      expect(lerDoApp(DEPS_DA_TAREFA_DO_RECONCILE) ?? '').toMatch(
        /\bagendadorPreco: criarAgendadorPrecoLiDoAmbiente\b/,
      );
      // The rules bite: a send run reached from this walk is what the ban names.
      expect(
        violacoesDoGatilhoDeEstoque(
          ['lib/lojaIntegrada/preco/processarPreco.ts'],
          lerDoApp,
          folhas,
          MODULOS_FORA_DO_GATILHO_DE_PRECO,
        ),
      ).toContain('reaches lib/lojaIntegrada/preco/processarPreco.ts');
    },
  );

  it(
    'the stock trigger and the kit fan-out (step 12) call NOTHING outside the ERP: no context, park, pacer, write engine or send run, no client named, no fetch, and the package loaded only for constants',
    { timeout: 30_000 },
    () => {
      for (const entrada of CAMINHO_DO_GATILHO_DE_ESTOQUE) {
        expect(lerDoApp(entrada), entrada).not.toBeNull();
      }
      expect(violacoesDoGatilhoDeEstoque(CAMINHO_DO_GATILHO_DE_ESTOQUE, lerDoApp)).toEqual([]);
      // Anti-vacuity: the walk entered the reads, the map, the slot and the producer, and the one
      // package load is real.
      const ler = leitorDoGatilhoDeEstoque(lerDoApp);
      const fecho = fechoDeImportacoes(CAMINHO_DO_GATILHO_DE_ESTOQUE, ler, resolverAliasDoApp(ler));
      expect(fecho.arquivos).toEqual(
        expect.arrayContaining([
          ...CAMINHO_DO_GATILHO_DE_ESTOQUE,
          'lib/lojaIntegrada/estoque/leituraEstoqueErp.ts',
          'lib/lojaIntegrada/estoque/depositosLi.ts',
          'lib/lojaIntegrada/estoque/mapaKitsLi.ts',
          'lib/lojaIntegrada/estoque/slotEstoqueLi.ts',
          'lib/lojaIntegrada/estoque/agendadorEstoque.ts',
          'lib/lojaIntegrada/core/valvulas.ts',
          'functions/src/agendadorEstoque.ts',
          ...CARREGAM_O_PACOTE_NO_GATILHO_DE_ESTOQUE,
        ]),
      );
      expect(fecho.externos).toContain('@delfrance/integrations-loja-integrada');
      // The rules bite: walked by them, the send run fails on what it reaches.
      expect(
        violacoesDoGatilhoDeEstoque(['lib/lojaIntegrada/estoque/processarEstoque.ts'], lerDoApp)
          .length,
      ).toBeGreaterThan(0);
    },
  );

  it('the automatic price paths stay REMOVED: no price trigger on produto writes and no tabela arm on the conta trigger (a price reaches Loja Integrada only through an operator’s click)', () => {
    for (const removido of CAMINHOS_DE_PRECO_AUTOMATICO_REMOVIDOS) {
      expect(lerDoApp(removido), removido).toBeNull();
    }
    // Anti-vacuity: the reader does find the files beside them.
    expect(lerDoApp(RAIZ_DO_PRODUTOR_DE_PRECO)).not.toBeNull();
    expect(lerDoApp('functions/src/onIntegracaoLojaIntegradaChanged.ts')).not.toBeNull();
    // No source may import them back under another name either.
    const indice = lerDoApp('functions/src/index.ts') ?? '';
    expect(indice).not.toMatch(/export\s*\{\s*onPrecoLojaIntegrada\b/);
  });

  it(
    'the reconcile’s nightly start and depósito-change arm (step 12, PR 12-g) call NOTHING outside the ERP and read no credential: no context, park, pacer, write engine, send run, credential module or conta listing, no client named, no fetch',
    { timeout: 30_000 },
    () => {
      const folhas = [RAIZ_DO_PRODUTOR_DE_ESTOQUE, RAIZ_DO_PRODUTOR_DE_LEITURA];
      for (const entrada of CAMINHO_DO_INICIO_DO_RECONCILE) {
        expect(lerDoApp(entrada), entrada).not.toBeNull();
      }
      // The start and the arms only enqueue, so none may load the credential either: the operator
      // routes' ban on top of the trigger's rules.
      expect(
        violacoesDoGatilhoDeEstoque(
          CAMINHO_DO_INICIO_DO_RECONCILE,
          lerDoApp,
          folhas,
          MODULOS_DE_CREDENCIAL_DAS_ROTAS_DE_ESTOQUE,
        ),
      ).toEqual([]);
      // Anti-vacuity: the walk entered the valve, the reads producer's pure module and its root.
      const ler = leitorDoGatilhoDeEstoque(lerDoApp, folhas);
      const fecho = fechoDeImportacoes(
        CAMINHO_DO_INICIO_DO_RECONCILE,
        ler,
        resolverAliasDoApp(ler),
      );
      expect(fecho.arquivos).toEqual(
        expect.arrayContaining([
          ...CAMINHO_DO_INICIO_DO_RECONCILE,
          'lib/lojaIntegrada/core/valvulas.ts',
          'lib/lojaIntegrada/estoque/reconcile/agendadorReconcile.ts',
          RAIZ_DO_PRODUTOR_DE_LEITURA,
        ]),
      );
      // The rules bite: the SLICE, walked by them, fails on what it reaches.
      expect(
        violacoesDoGatilhoDeEstoque(
          ['lib/lojaIntegrada/estoque/reconcile/despachoReconcile.ts'],
          lerDoApp,
          folhas,
        ).length,
      ).toBeGreaterThan(0);
      // And the credential ban bites: the release's tabela check lists the contas through
      // `core/contas.ts`, so an arm that reached it would go red.
      expect(
        violacoesDoGatilhoDeEstoque(
          ['lib/lojaIntegrada/estoque/reconcile/contasPrecoReconcile.ts'],
          lerDoApp,
          folhas,
          MODULOS_DE_CREDENCIAL_DAS_ROTAS_DE_ESTOQUE,
        ),
      ).toContain('reaches lib/lojaIntegrada/core/contas.ts');
    },
  );

  /** ONE enqueue-only operator route, walked: what it may never reach, and what it must. */
  function conferirRotaDeEnfileiramento(
    rota: string,
    nucleo: string,
    contaGate: string,
    /** Banned on top of the trigger's own rules and the credential modules. */
    proibidosAlem: readonly string[],
  ): void {
    expect(lerDoApp(rota), rota).not.toBeNull();
    expect(
      violacoesDoGatilhoDeEstoque(
        [rota],
        lerDoApp,
        [],
        [...MODULOS_DE_CREDENCIAL_DAS_ROTAS_DE_ESTOQUE, ...proibidosAlem],
      ),
    ).toEqual([]);
    // Anti-vacuity: the walk entered the route's core, the valves, the producer root and its pure
    // producers, the uncached conta read, the auth and the answers.
    const ler = leitorDoGatilhoDeEstoque(lerDoApp, []);
    const fecho = fechoDeImportacoes([rota], ler, resolverAliasDoApp(ler));
    expect(fecho.arquivos).toEqual(
      expect.arrayContaining([
        rota,
        nucleo,
        contaGate,
        RAIZ_DO_APP_HOSTING,
        'lib/lojaIntegrada/core/valvulas.ts',
        'lib/lojaIntegrada/anuncio/agendadorAnuncio.ts',
        'lib/lojaIntegrada/rastreio/agendadorEscrita.ts',
        'lib/lojaIntegrada/estoque/agendadorEstoque.ts',
        'lib/lojaIntegrada/estoque/reconcile/agendadorReconcile.ts',
        'lib/lojaIntegrada/preco/agendadorPreco.ts',
        'lib/lojaIntegrada/notificacoes/agendador.ts',
        'lib/lojaIntegrada/core/leituraDaConta.ts',
        'lib/lojaIntegrada/core/respond.ts',
        'lib/auth/verifyCaller.ts',
      ]),
    );
    expect(fecho.externos).toEqual(
      expect.arrayContaining(['firebase-admin/functions', '@delfrance/core/region']),
    );
    // The reads queue's pipeline (context, park, pacer, package) is never pulled in by its name.
    expect(fecho.arquivos).not.toContain('lib/lojaIntegrada/notificacoes/notificacao.ts');
  }

  it.each(ROTAS_DE_ENFILEIRAMENTO_ESTOQUE_LI)(
    'the operator stock route %s (step 12, PR 12-h) only ENQUEUES: no context, park, pacer, write engine, send run, credential or conta guard, no client named, no fetch — the App Hosting root walked',
    { timeout: 30_000 },
    (rota, nucleo) => {
      conferirRotaDeEnfileiramento(
        rota,
        nucleo,
        'lib/lojaIntegrada/estoque/contaDoEstoqueLi.ts',
        [],
      );
    },
  );

  it.each(ROTAS_DE_ENFILEIRAMENTO_PRECO_LI)(
    'the operator price route %s (step 13, PR 13-g) only ENQUEUES: the stock routes’ rules, and no price send run',
    // An import walk of the whole route closure: seconds on a loaded runner.
    { timeout: 30_000 },
    (rota, nucleo) => {
      conferirRotaDeEnfileiramento(
        rota,
        nucleo,
        'lib/lojaIntegrada/preco/contaDoPrecoLi.ts',
        MODULOS_FORA_DO_GATILHO_DE_PRECO,
      );
    },
  );

  it.each(ROTAS_DE_ENFILEIRAMENTO_ANUNCIO_LI)(
    'the listing route %s (step 11) only ENQUEUES: the stock routes’ rules, and neither the listing job nor a send run',
    // An import walk of the whole route closure: seconds on a loaded runner.
    { timeout: 30_000 },
    (rota, nucleo) => {
      conferirRotaDeEnfileiramento(
        rota,
        nucleo,
        'lib/lojaIntegrada/core/leituraDaConta.ts',
        MODULOS_FORA_DAS_ROTAS_DE_ANUNCIO,
      );
      // Anti-vacuity: each banned module is a file of this app.
      for (const proibido of MODULOS_FORA_DAS_ROTAS_DE_ANUNCIO) {
        expect(lerDoApp(proibido), proibido).not.toBeNull();
      }
    },
  );

  it.each(ROTAS_SEM_TAREFA_ANUNCIO_LI)(
    'the listing route %s (step 11) stays inside the ERP: the stock routes’ rules, not the listing job, and no queue producer',
    // An import walk of the whole route closure: seconds on a loaded runner.
    { timeout: 30_000 },
    (rota, entra) => {
      expect(
        violacoesDoGatilhoDeEstoque(
          [rota],
          lerDoApp,
          [],
          [...MODULOS_DE_CREDENCIAL_DAS_ROTAS_DE_ESTOQUE, ...MODULOS_FORA_DAS_ROTAS_DE_ANUNCIO],
        ),
      ).toEqual([]);
      const ler = leitorDoGatilhoDeEstoque(lerDoApp, []);
      const fecho = fechoDeImportacoes([rota], ler, resolverAliasDoApp(ler));
      // Anti-vacuity: the walk entered the core, what it reads, the auth and the answers.
      expect(fecho.arquivos).toEqual(
        expect.arrayContaining([
          rota,
          ...entra,
          'lib/lojaIntegrada/core/leituraDaConta.ts',
          'lib/lojaIntegrada/core/respond.ts',
          'lib/auth/verifyCaller.ts',
        ]),
      );
      expect(fecho.arquivos).not.toContain(RAIZ_DO_APP_HOSTING);
      expect(fecho.externos).not.toContain('firebase-admin/functions');
      // The card shows what the valve says; an unlink does not know one.
      expect(fecho.arquivos.includes('lib/lojaIntegrada/core/valvulas.ts')).toBe(
        rota === ROTA_CARTAO,
      );
    },
  );

  it(
    'the manual order route enqueues without reaching the store client or credential',
    { timeout: 30_000 },
    () => {
      conferirRotaDeEnfileiramento(
        ROTA_PEDIDO_MANUAL,
        NUCLEO_PEDIDO_MANUAL,
        'lib/lojaIntegrada/core/leituraDaConta.ts',
        [],
      );
    },
  );

  it('the price push reads links through the send run’s own reader, and never the price plan (it loads the package’s client code)', () => {
    const ler = leitorDoGatilhoDeEstoque(lerDoApp, []);
    const { arquivos } = fechoDeImportacoes([ROTA_ENVIO_PRECO], ler, resolverAliasDoApp(ler));
    expect(arquivos).toEqual(
      expect.arrayContaining([
        'lib/lojaIntegrada/produtos/envioManualLi.ts',
        'lib/lojaIntegrada/estoque/leituraEstoqueErp.ts',
        ...CARREGAM_O_PACOTE_NO_GATILHO_DE_ESTOQUE,
      ]),
    );
    expect(arquivos).not.toContain('lib/lojaIntegrada/preco/planoPrecoLi.ts');
  });

  it('the push reads links through the send run’s own reader and plan; the reconcile through the run document’s module', () => {
    const ler = leitorDoGatilhoDeEstoque(lerDoApp, []);
    const doEnvio = fechoDeImportacoes([ROTA_ENVIO_ESTOQUE], ler, resolverAliasDoApp(ler));
    expect(doEnvio.arquivos).toEqual(
      expect.arrayContaining([
        'lib/lojaIntegrada/estoque/leituraEstoqueErp.ts',
        'lib/lojaIntegrada/estoque/planoEstoqueLi.ts',
        ...CARREGAM_O_PACOTE_NO_GATILHO_DE_ESTOQUE,
      ]),
    );
    const doReconcile = fechoDeImportacoes(
      [ROTA_RECONCILIAR_ESTOQUE],
      ler,
      resolverAliasDoApp(ler),
    );
    expect(doReconcile.arquivos).toContain(
      'lib/lojaIntegrada/estoque/reconcile/execucaoReconcile.ts',
    );
    // The slice itself (its store phase calls Loja Integrada) is never reached.
    expect(doReconcile.arquivos).not.toContain(
      'lib/lojaIntegrada/estoque/reconcile/despachoReconcile.ts',
    );
  });

  it('the operator routes’ extra ban BITES: a route reaching core/contas.ts or the credential store fails it, and only it; the send run fails the trigger’s rules', () => {
    const fontes: Record<string, string> = {
      'app/x-contas/route.ts':
        "import { lerContaLojaIntegrada } from '@/lib/lojaIntegrada/core/contas';\nexport const c = lerContaLojaIntegrada;\n",
      'lib/lojaIntegrada/core/contas.ts':
        "import { lerCredencial } from './credentialStore';\nexport const l = lerCredencial;\n",
      'lib/lojaIntegrada/core/credentialStore.ts': 'export const lerCredencial = 1;\n',
    };
    const ler: LeitorDeFonte = (c) => fontes[c] ?? null;
    expect(
      violacoesDoGatilhoDeEstoque(
        ['app/x-contas/route.ts'],
        ler,
        [],
        MODULOS_DE_CREDENCIAL_DAS_ROTAS_DE_ESTOQUE,
      ).sort(),
    ).toEqual([
      'reaches lib/lojaIntegrada/core/contas.ts',
      'reaches lib/lojaIntegrada/core/credentialStore.ts',
    ]);
    // ⚠️ NEAR-MISS: the trigger's rules alone let it through — the extra ban is what catches it.
    expect(violacoesDoGatilhoDeEstoque(['app/x-contas/route.ts'], ler, [])).toEqual([]);
    expect(
      violacoesDoGatilhoDeEstoque(
        ['lib/lojaIntegrada/estoque/processarEstoque.ts'],
        lerDoApp,
        [],
        MODULOS_DE_CREDENCIAL_DAS_ROTAS_DE_ESTOQUE,
      ).length,
    ).toBeGreaterThan(0);
  });

  it(
    'the app’s getFunctions( callers are exactly its FIVE composition roots, and each binds only its own queues — the App Hosting root the stock, price and reads queues, and the writes queue for the listing payload alone',
    { timeout: 30_000 },
    () => {
      const chamaGetFunctions = (texto: string) =>
        /\bgetFunctions\s*\(/.test(semComentarios(texto));
      const fontesDoApp = arquivosTs(RAIZ_APP).map(relApp).filter(ehFonteQueNaoTesta);
      const raizes = fontesDoApp.filter((p) => chamaGetFunctions(lerDoApp(p) ?? '')).sort();
      expect(raizes).toEqual(
        [
          'functions/src/agendador.ts',
          'functions/src/agendadorEscrita.ts',
          'functions/src/agendadorEstoque.ts',
          'functions/src/agendadorPreco.ts',
          RAIZ_DO_APP_HOSTING,
        ].sort(),
      );
      // Each queue by its constant OR by its name's literal value (read from the constant's own
      // source, so a renamed queue moves both): a root binding a queue by a string literal through
      // a generic helper names no constant at all.
      const valorDaFila = (arquivo: string, constante: string): string => {
        const m = new RegExp(`export const ${constante} = '([A-Za-z]+)';`).exec(
          lerDoApp(arquivo) ?? '',
        );
        expect(m, `${constante} in ${arquivo}`).not.toBeNull();
        return m?.[1] ?? '';
      };
      const FILAS: Readonly<Record<string, string>> = {
        FILA_ESCRITA_LI: valorDaFila(
          'lib/lojaIntegrada/rastreio/agendadorEscrita.ts',
          'FILA_ESCRITA_LI',
        ),
        FILA_ESTOQUE_LI: valorDaFila(
          'lib/lojaIntegrada/estoque/agendadorEstoque.ts',
          'FILA_ESTOQUE_LI',
        ),
        FILA_LEITURA_LI: valorDaFila(
          'lib/lojaIntegrada/notificacoes/agendador.ts',
          'FILA_LEITURA_LI',
        ),
        FILA_PRECO_LI: valorDaFila('lib/lojaIntegrada/preco/agendadorPreco.ts', 'FILA_PRECO_LI'),
      };
      const filasDe = (codigo: string): string[] =>
        [
          ...new Set(
            Object.entries(FILAS)
              .filter(
                ([constante, valor]) =>
                  new RegExp(`\\b${constante}\\b`).test(codigo) || codigo.includes(valor),
              )
              .map(([constante]) => constante),
          ),
        ].sort();
      const filas = Object.fromEntries(
        raizes.map((r) => [r, filasDe(semComentarios(lerDoApp(r) ?? ''))]),
      );
      expect(filas).toEqual({
        'functions/src/agendador.ts': ['FILA_LEITURA_LI'],
        'functions/src/agendadorEscrita.ts': ['FILA_ESCRITA_LI'],
        'functions/src/agendadorEstoque.ts': ['FILA_ESTOQUE_LI'],
        'functions/src/agendadorPreco.ts': ['FILA_PRECO_LI'],
        [RAIZ_DO_APP_HOSTING]: [
          'FILA_ESCRITA_LI',
          'FILA_ESTOQUE_LI',
          'FILA_LEITURA_LI',
          'FILA_PRECO_LI',
        ],
      });
      // ⚠️ The App Hosting SA holds enqueue rights on the whole WRITES queue (`TASKS_INVOKER_SA` is
      // one list): what its root may put there is the listing payload, and nothing else.
      const raiz = lerDoApp(RAIZ_DO_APP_HOSTING) ?? '';
      const naRaiz = (fonte: string) =>
        violacoesDaFilaDeEscritaNaRaiz(fonte, FILAS.FILA_ESCRITA_LI ?? '');
      expect(naRaiz(raiz)).toEqual([]);
      // No other file of the app may name that queue, so none binds it past the root's one use.
      expect(
        fontesDoApp
          .filter((p) => filasDe(semComentarios(lerDoApp(p) ?? '')).includes('FILA_ESCRITA_LI'))
          .sort(),
      ).toEqual([
        'functions/src/agendadorEscrita.ts',
        'functions/src/filaEscrita.ts',
        'functions/src/index.ts',
        RAIZ_DO_APP_HOSTING,
        'lib/lojaIntegrada/rastreio/agendadorEscrita.ts',
      ]);
      const trocada = (de: string, por: string): string => {
        expect(raiz).toContain(de);
        return raiz.replace(de, por);
      };
      const nomeada3 = 'names the constant 3 times, not its import and one use';
      expect(
        naRaiz(`${raiz}\nexport const f = () => filaDoAppHosting<unknown>(FILA_ESCRITA_LI);\n`),
      ).toEqual([nomeada3]);
      expect(naRaiz(`${raiz}\nconst f = FILA_ESCRITA_LI;\n`)).toEqual([nomeada3]);
      expect(
        naRaiz(
          trocada('<TarefaAnuncioLi>(FILA_ESCRITA_LI)', '<TarefaFilaEscritaLi>(FILA_ESCRITA_LI)'),
        ),
      ).toEqual([
        'does not bind it as the listing producer’s queue',
        'names the write-back’s producer or payload',
      ]);
      expect(
        naRaiz(
          trocada(
            'import { FILA_ESCRITA_LI }',
            'import { FILA_ESCRITA_LI, criarAgendadorEscritaLi }',
          ),
        ),
      ).toEqual([
        'takes more than the name from its module',
        'names the write-back’s producer or payload',
      ]);
      expect(
        naRaiz(
          `${raiz}\nexport const f = () => filaDoAppHosting<unknown>('${FILAS.FILA_ESCRITA_LI ?? ''}');\n`,
        ),
      ).toEqual(['names the queue by its literal']);
      // ⚠️ NEAR-MISS: the same names in a comment bind nothing.
      expect(
        naRaiz(
          `${raiz}\n// FILA_ESCRITA_LI, '${FILAS.FILA_ESCRITA_LI ?? ''}', criarAgendadorEscritaLi\n`,
        ),
      ).toEqual([]);
      // ⚠️ NEAR-MISS (synthetic): a literal-bound writes producer IS seen, a comment naming it is not.
      expect(
        filasDe(
          semComentarios(
            "// never 'filaEscritaLojaIntegrada' here\nconst f = () => fila('filaEscritaLojaIntegrada');\n",
          ),
        ),
      ).toEqual(['FILA_ESCRITA_LI']);
      expect(filasDe(semComentarios("// 'filaEscritaLojaIntegrada'\nconst x = 1;\n"))).toEqual([]);
    },
  );

  it('the stock trigger’s rules each BITE on their own (synthetic sources): a fetch call, a client named in code, the package loaded outside the allow-list — and none for the near-misses', () => {
    const fontes: Record<string, string> = {
      'lib/lojaIntegrada/estoque/x-fetch.ts':
        "export const r = () => fetch('https://loja.invalid');\n",
      'lib/lojaIntegrada/estoque/x-nome.ts': 'export const c = criarClienteLeituraLi;\n',
      'lib/lojaIntegrada/estoque/x-nome-comentado.ts':
        '// built only by criarClienteLeituraLi, never here\nexport const c = 1;\n',
      'lib/lojaIntegrada/estoque/x-pacote.ts':
        "import { URL_BASE_LI } from '@delfrance/integrations-loja-integrada';\nexport const u = URL_BASE_LI;\n",
      [CARREGAM_O_PACOTE_NO_GATILHO_DE_ESTOQUE[0] ?? '']:
        "import { LIMITE } from '@delfrance/integrations-loja-integrada';\nexport const l = LIMITE;\n",
    };
    const ler: LeitorDeFonte = (c) => fontes[c] ?? null;
    const de = (arquivo: string) => violacoesDoGatilhoDeEstoque([arquivo], ler);

    expect(de('lib/lojaIntegrada/estoque/x-fetch.ts')).toEqual([
      'lib/lojaIntegrada/estoque/x-fetch.ts calls fetch',
    ]);
    expect(de('lib/lojaIntegrada/estoque/x-nome.ts')).toEqual([
      'lib/lojaIntegrada/estoque/x-nome.ts names a Loja Integrada client or context',
    ]);
    expect(de('lib/lojaIntegrada/estoque/x-pacote.ts')).toEqual([
      'lib/lojaIntegrada/estoque/x-pacote.ts loads the package',
    ]);
    // ⚠️ NEAR-MISSES: the name inside a comment only, and the package loaded by the ONE file
    // allowed to (for its constants).
    expect(de('lib/lojaIntegrada/estoque/x-nome-comentado.ts')).toEqual([]);
    expect(de(CARREGAM_O_PACOTE_NO_GATILHO_DE_ESTOQUE[0] ?? '')).toEqual([]);
  });

  it('every operator route is covered by exactly one of the read, enqueue, call-free or credential checks', () => {
    const naPasta = arquivosTs(RAIZ_APP)
      .map(relApp)
      .filter((p) => p.startsWith(`${PASTA_DAS_ROTAS}/`) && p.endsWith('/route.ts'));
    // The status route calls nothing, and the credential routes read the conta uncached and
    // validate a candidate token: each has its own guard (`prazos.test.ts`), and none goes
    // through the context loader.
    const daCredencial = [
      `${PASTA_DA_CONTA}/route.ts`,
      `${PASTA_DA_CONTA}/credencial/route.ts`,
      `${PASTA_DA_CONTA}/credencial/validade/route.ts`,
    ];
    const listadas = [
      ...[
        ...ROTAS_DE_LEITURA_LI,
        ...ROTAS_SEM_CHAMADA_LI,
        ...ROTAS_DE_ENFILEIRAMENTO_ESTOQUE_LI,
        ...ROTAS_DE_ENFILEIRAMENTO_PRECO_LI,
        ...ROTAS_DE_ENFILEIRAMENTO_ANUNCIO_LI,
        ...ROTAS_SEM_TAREFA_ANUNCIO_LI,
      ].map(([rota]) => rota),
      ...daCredencial,
      ROTA_PEDIDO_MANUAL,
    ];
    expect(naPasta.sort()).toEqual(listadas.sort());
    expect(naPasta.length).toBeGreaterThan(20);
  });

  it('every route that uses an App Hosting queue producer is covered by the enqueue checks', () => {
    const produtoras = arquivosTs(RAIZ_APP)
      .map(relApp)
      .filter((p) => p.startsWith('app/') && p.endsWith('/route.ts'))
      .filter((p) => /lib\/firebase\/filasLi['"]/.test(semComentarios(lerDoApp(p) ?? '')));
    expect(produtoras.sort()).toEqual(
      [
        ...[
          ...ROTAS_DE_ENFILEIRAMENTO_ESTOQUE_LI,
          ...ROTAS_DE_ENFILEIRAMENTO_PRECO_LI,
          ...ROTAS_DE_ENFILEIRAMENTO_ANUNCIO_LI,
        ].map(([rota]) => rota),
        ROTA_PEDIDO_MANUAL,
      ].sort(),
    );
    expect(produtoras).toHaveLength(7);
  });

  it('the write chokepoint: only core/contextoEscrita.ts builds a write client, only core/escrita.ts calls a write operation or method, no source imports a package subpath', () => {
    const fontes = arquivosTs(RAIZ_APP).map(relApp).filter(ehFonteDaEscrita);
    const violacoes = fontes.flatMap((p) => violacoesDaEscrita(p, lerDoApp(p) ?? ''));
    expect(violacoes).toEqual([]);
    // Anti-vacuity: the scan reached the owners, and they really hold the calls.
    expect(fontes).toEqual(
      expect.arrayContaining([
        ARQUIVO_DO_MOTOR,
        MODULO_DO_CONTEXTO_DE_ESCRITA,
        ROTA_PAGAMENTO,
        NUCLEO_DO_CATALOGO,
      ]),
    );
    const motor = lerDoApp(ARQUIVO_DO_MOTOR) ?? '';
    expect(motor).toContain('atualizarObjetoEnvioLi(');
    expect(motor).toContain('alterarSituacaoPedidoLi(');
    expect(motor).toContain('.lerAntesDeEscreverLi(');
    expect(motor).toContain('criarProdutoPaiLi(');
    expect(motor).toContain('criarProdutoFilhoLi(');
    expect(motor).toContain('alterarProdutoLi(');
    expect(motor).toContain('criarImagemProdutoLi(');
    expect(motor).toContain('apagarImagemProdutoLi(');
    expect(lerDoApp(MODULO_DO_CONTEXTO_DE_ESCRITA)).toContain('criarClienteEscritaLi({');
  });

  it('scripts/ is typechecked and linted: the tsconfig includes **/*.ts, the ESLint config ignores nothing of it', () => {
    const tsconfig = lerArquivo(join(RAIZ_APP, 'tsconfig.json'));
    expect(tsconfig).toContain('"**/*.ts"');
    expect(lerArquivo(join(RAIZ_APP, 'eslint.config.mjs'))).not.toMatch(/\bignores\b/);
    expect(existsSync(join(RAIZ_APP, 'scripts', 'sanitizar.ts'))).toBe(true);
  });

  it('the committed corpus keeps its .prettierignore and .gitattributes lines', () => {
    const linhas = (arquivo: string) => lerArquivo(join(RAIZ_REPO, arquivo)).split(/\r?\n/);
    expect(linhas('.prettierignore')).toContain(LINHA_WIRE_PRETTIER);
    expect(linhas('.gitattributes')).toContain(LINHA_WIRE_ATRIBUTOS);
  });

  it('no file of this app names the multi-document atomic-write call', () => {
    const palavra = ['run', 'Transaction'].join('');
    const arquivos = arquivosTs(RAIZ_APP);
    expect(arquivos.length).toBeGreaterThan(20);
    for (const arquivo of arquivos) {
      expect(lerArquivo(arquivo).includes(palavra), relative(RAIZ_APP, arquivo)).toBe(false);
    }
  });

  it('the stock plan’s zero option has ONE caller: the publish’s stock step', () => {
    const opcao = 'zeroSeNuncaTeveEstoque';
    const fontes = arquivosTs(RAIZ_APP).filter((p) => !ehTeste(p));
    const comOpcao = fontes.filter((p) => lerArquivo(p).includes(opcao)).map(relApp);
    expect(comOpcao.sort()).toEqual([
      'lib/lojaIntegrada/anuncio/publicacaoFilho.ts',
      'lib/lojaIntegrada/estoque/planoEstoqueLi.ts',
      'lib/lojaIntegrada/estoque/processarEstoque.ts',
    ]);
    // Exactly once in the publish's stock step.
    const publicacao = join(RAIZ_APP, 'lib/lojaIntegrada/anuncio/publicacaoFilho.ts');
    expect(lerArquivo(publicacao).split(opcao)).toHaveLength(2);
    // A dependency, never a payload field: no task schema names it.
    for (const tarefa of ['tarefaEstoqueLojaIntegrada.ts', 'tarefaPrecoLojaIntegrada.ts']) {
      const texto = lerArquivo(join(RAIZ_REPO, 'packages', 'schemas', 'src', tarefa));
      expect(texto, tarefa).not.toContain(opcao);
    }
  });
});

// The two guards above can only fail on a file that does not exist yet, so pin
// them on synthetic source text: each must flag what it exists to flag.
describe('the guards, on synthetic source', () => {
  const leitor =
    (arquivos: Readonly<Record<string, string>>): LeitorDeFonte =>
    (caminho) =>
      Object.hasOwn(arquivos, caminho) ? (arquivos[caminho] ?? null) : null;

  it('import closure: log.ts → refCredencial.ts is accepted', () => {
    const fecho = fechoDeImportacoes(
      ['core/log.ts'],
      leitor({
        'core/log.ts': "import { versaoDaRef } from './refCredencial';\nimport { z } from 'zod';",
        'core/refCredencial.ts': 'export const x = 1;',
      }),
    );
    expect(fecho.arquivos).toEqual(['core/log.ts', 'core/refCredencial.ts']);
    expect(fecho.externos.filter(proibidoNoFecho)).toEqual([]);
  });

  it('import closure: log.ts → credencial.ts is flagged, through what credencial.ts imports', () => {
    const fecho = fechoDeImportacoes(
      ['core/log.ts'],
      leitor({
        'core/log.ts': "import { versaoDaRef } from './credencial';",
        'core/credencial.ts': "import { sha256Hex } from '@delfrance/data/admin';",
      }),
    );
    expect(fecho.externos.filter(proibidoNoFecho)).toEqual(['@delfrance/data/admin']);
  });

  it("import closure: valvulas.ts → log.ts is accepted; valvulas.ts → contas.ts is flagged, through Firestore's handle", () => {
    const aceito = fechoDeImportacoes(
      ['core/valvulas.ts'],
      leitor({
        'core/valvulas.ts': "import { registrarEventoLi } from './log';",
        'core/log.ts': "import { versaoDaRef } from './refCredencial';",
        'core/refCredencial.ts': 'export const x = 1;',
      }),
    );
    expect(aceito.externos.filter(proibidoNoFecho)).toEqual([]);
    const recusado = fechoDeImportacoes(
      ['core/valvulas.ts'],
      leitor({
        'core/valvulas.ts': "import { naoEhIdDeConta } from './contas';",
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

  const IMPORTA_DO_LOGGER = "import { criarObservadorLi } from './log';\n";

  it.each([
    ['an inline observer', 'cliente({ onChamada: (e) => console.warn(e) })'],
    ['a forwarded one', 'cliente({ onChamada: deps.x })'],
    ['the shorthand', 'cliente({ onChamada })'],
    ['a destructured one', 'const { onChamada } = deps;'],
    [
      'the raw event type',
      "import type { ChamadaLi } from '@delfrance/integrations-loja-integrada';",
    ],
    [
      'the call combined with an inline observer',
      `${IMPORTA_DO_LOGGER}cliente({ onChamada: criarObservadorLi({ conta }) && ((e) => console.warn(e.corpo)) })`,
    ],
    [
      'the call combined with a forwarded one',
      `${IMPORTA_DO_LOGGER}cliente({ onChamada: criarObservadorLi({ conta }) || deps.x, x: 1 })`,
    ],
    [
      'an unbalanced call',
      `${IMPORTA_DO_LOGGER}cliente({ onChamada: criarObservadorLi({ conta: f(") })`,
    ],
    [
      'a local function of the same name',
      'const criarObservadorLi = (o) => (e) => console.log(e.corpo);\n' +
        'cliente({ onChamada: criarObservadorLi({ conta }) });',
    ],
    [
      'the name imported from elsewhere',
      "import { criarObservadorLi } from './outro/log';\n" +
        'cliente({ onChamada: criarObservadorLi({ conta }) });',
    ],
    [
      'another export renamed to the name',
      "import { escritorPadrao as criarObservadorLi } from './log';\n" +
        'cliente({ onChamada: criarObservadorLi({ conta }) });',
    ],
    [
      'a parameter that shadows the import',
      `${IMPORTA_DO_LOGGER}function f(criarObservadorLi) { return cliente({ onChamada: criarObservadorLi({ conta }) }); }`,
    ],
  ])('seam flags %s', (_caso, fonte) => {
    expect(violacoesDoSeam('lib/lojaIntegrada/core/contexto.ts', fonte)).toHaveLength(1);
  });

  const SANITIZADOR = 'lib/lojaIntegrada/sanitizacao/x.ts';
  const comRedator = (fonte: string) =>
    leitor({
      [SANITIZADOR]: fonte,
      'lib/lojaIntegrada/core/redacao.ts': "import { z } from 'zod';",
      'lib/lojaIntegrada/core/contexto.ts':
        "import { x } from '@delfrance/integrations-loja-integrada';",
    });

  it('sanitizer closure: node:fs, zod and the redactor are accepted', () => {
    expect(
      violacoesDoSanitizador(
        [SANITIZADOR],
        comRedator("import { readFileSync } from 'node:fs';\nimport { x } from '../core/redacao';"),
      ),
    ).toEqual([]);
  });

  it.each([
    ['a call to fetch(', "export const f = () => fetch('https://x.example');"],
    ['an import of ../core/contexto', "import { y } from '../core/contexto';"],
    ['node:child_process', "import { spawn } from 'node:child_process';"],
    ['bare child_process', "import { spawn } from 'child_process';"],
    ['node:https', "import https from 'node:https';"],
    ['dns/promises', "import { lookup } from 'node:dns/promises';"],
    ['undici', "import { request } from 'undici';"],
    ['the package client', "import { URL_BASE_LI } from '@delfrance/integrations-loja-integrada';"],
    ['the Admin SDK', "import type { Firestore } from 'firebase-admin/firestore';"],
    ['the admin data layer', "import { x } from '@delfrance/data/admin';"],
    ['a module off the allow-list', "import pad from 'left-pad';"],
    ['a dynamic import of a computed name', 'const m = await import(nome);'],
    ['a require call', "const m = require('x');"],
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

  const ROTA = 'app/x/route.ts';
  const NUCLEO = 'lib/lojaIntegrada/pedidos/x.ts';
  const daRota = (nucleo: string, rota = "import { f } from '@/lib/lojaIntegrada/pedidos/x';") =>
    leitor({
      [ROTA]: rota,
      [NUCLEO]: nucleo,
      'lib/lojaIntegrada/core/contexto.ts':
        "import { x } from '@delfrance/integrations-loja-integrada';",
      'lib/lojaIntegrada/core/valvulas.ts': 'export const v = 1;',
      'lib/lojaIntegrada/core/erros.ts': 'export class E extends Error {}',
      [MODULO_DO_CONTEXTO_DE_ESCRITA]: "import { y } from '../core/erros';",
    });

  it('routing route closure: the data layer, an app error and a TYPE-only import of the package are accepted', () => {
    const nucleo =
      "import { pedidoCollection } from '@delfrance/data/admin/collections';\n" +
      "import type { LiError } from '@delfrance/integrations-loja-integrada';\n" +
      "export type { LiAuthError } from '@delfrance/integrations-loja-integrada';\n" +
      "import { E } from '../core/erros';";
    expect(violacoesDaRotaSemChamada([ROTA], daRota(nucleo))).toEqual([]);
  });

  it.each([
    [
      'the package client',
      "import { criarClienteLeituraLi } from '@delfrance/integrations-loja-integrada';",
    ],
    ['a package subpath', "import { x } from '@delfrance/integrations-loja-integrada/pedidos';"],
    [
      'an INLINE type specifier (the module still loads)',
      "import { type LiError } from '@delfrance/integrations-loja-integrada';",
    ],
    ['the context loader', "import { loadLojaIntegradaContext } from '../core/contexto';"],
    [
      'the WRITE context (a module that itself names nothing forbidden)',
      "import { y } from '../core/contextoEscrita';",
    ],
    [
      'the write context’s loader, by name',
      'export const z = (c: { loadLojaIntegradaContextoEscrita: unknown }) => c;',
    ],
    ['the read switch', "import { lerChamadasLi } from '../core/valvulas';"],
    ['a fetch call', "export const f = () => fetch('https://x.invalid');"],
    ['a network module', "import { request } from 'node:https';"],
    ['undici', "import { request } from 'undici';"],
  ])('routing route closure flags, one module deep, %s', (_caso, nucleo) => {
    expect(violacoesDaRotaSemChamada([ROTA], daRota(nucleo)).length).toBeGreaterThan(0);
  });

  it('routing route closure flags an alias that resolves to no file (fail closed)', () => {
    expect(
      violacoesDaRotaSemChamada(
        [ROTA],
        daRota('', "import { f } from '@/lib/lojaIntegrada/sumiu';"),
      ),
    ).toEqual(['imports ?lib/lojaIntegrada/sumiu']);
  });

  const LEITURA = 'app/y/route.ts';
  const daRotaDeLeitura = (
    nucleo: string,
    construtor = "import { criarClienteLeituraLi } from '@delfrance/integrations-loja-integrada';\n" +
      'export const c = () => criarClienteLeituraLi({});',
  ) =>
    leitor({
      [LEITURA]: "import { f } from '@/lib/lojaIntegrada/pedidos/y';",
      'lib/lojaIntegrada/pedidos/y.ts': nucleo,
      [CONSTRUTOR_DO_CLIENTE]: construtor,
      [MODULO_DO_CONTEXTO_DE_ESCRITA]: 'export const w = 1;',
    });

  it('read route closure: the context loader building the client, and the package read through it, are accepted', () => {
    const nucleo =
      "import { buscarPedidoLi } from '@delfrance/integrations-loja-integrada';\n" +
      "import { c } from '../core/contexto';\n" +
      'export const f = () => buscarPedidoLi(c(), 1);';
    expect(violacoesDaRotaDeLeitura([LEITURA], daRotaDeLeitura(nucleo))).toEqual([]);
    // The loader building the CDN reader too is its own business.
    const construtor =
      "import { criarClienteLeituraLi, criarLeitorCdnLi } from '@delfrance/integrations-loja-integrada';\n" +
      'export const c = () => ({ cliente: criarClienteLeituraLi({}), cdn: criarLeitorCdnLi() });';
    expect(violacoesDaRotaDeLeitura([LEITURA], daRotaDeLeitura(nucleo, construtor))).toEqual([]);
  });

  it.each([
    [
      'a client built outside the context loader',
      "import { criarClienteLeituraLi } from '@delfrance/integrations-loja-integrada';",
    ],
    [
      'a validating GET',
      "import { validarPersonalToken } from '@delfrance/integrations-loja-integrada';",
    ],
    [
      'a CDN reader built outside the context loader',
      "import { criarLeitorCdnLi } from '@delfrance/integrations-loja-integrada';\n" +
        'export const cdn = criarLeitorCdnLi();',
    ],
    ['a fetch call', "export const f = () => fetch('https://x.invalid');"],
    ['a network module', "import { request } from 'node:https';"],
    ['an alias that resolves to no file', "import { f } from '@/lib/lojaIntegrada/sumiu';"],
  ])('read route closure flags, one module deep, %s', (_caso, nucleo) => {
    expect(violacoesDaRotaDeLeitura([LEITURA], daRotaDeLeitura(nucleo)).length).toBeGreaterThan(0);
  });

  it.each([
    ['the write context module', "import { w } from '../core/contextoEscrita';"],
    [
      'the write client factory, even imported for its type position',
      "import { criarClienteEscritaLi } from '@delfrance/integrations-loja-integrada';",
    ],
    ['the write context loader, by name', 'export const n = "loadLojaIntegradaContextoEscrita";'],
  ])('read route closure flags the write side: %s', (_caso, nucleo) => {
    expect(violacoesDaRotaDeLeitura([LEITURA], daRotaDeLeitura(nucleo)).length).toBeGreaterThan(0);
  });

  it('read route closure: the read context loader has NO exemption for the write factory', () => {
    const construtor =
      "import { criarClienteLeituraLi, criarClienteEscritaLi } from '@delfrance/integrations-loja-integrada';\n" +
      'export const c = () => criarClienteLeituraLi({});';
    const nucleo = "import { c } from '../core/contexto';\n" + 'export const f = () => c();';
    expect(violacoesDaRotaDeLeitura([LEITURA], daRotaDeLeitura(nucleo, construtor))).toEqual([
      `${CONSTRUTOR_DO_CLIENTE} names the write context`,
    ]);
  });

  /* The write chokepoint (requirement 9), on synthetic source. */
  const OUTRO = 'lib/lojaIntegrada/rastreio/x.ts';

  it.each([
    [
      'a second caller of an operation',
      OUTRO,
      "import { atualizarObjetoEnvioLi } from '@delfrance/integrations-loja-integrada';\n" +
        "await atualizarObjetoEnvioLi(c, 801, 'X');",
    ],
    [
      'an aliased import',
      OUTRO,
      "import { alterarSituacaoPedidoLi as mudar } from '@delfrance/integrations-loja-integrada';\n" +
        "await mudar(c, 1, 'pedido_enviado');",
    ],
    [
      'a caller of the stock write operation',
      OUTRO,
      "import { atualizarEstoqueProdutoLi } from '@delfrance/integrations-loja-integrada';\n" +
        'await atualizarEstoqueProdutoLi(c, 1001, 5);',
    ],
    [
      'a caller of the price write operation',
      OUTRO,
      "import { atualizarPrecoProdutoLi } from '@delfrance/integrations-loja-integrada';\n" +
        'await atualizarPrecoProdutoLi(c, 1001, corpo);',
    ],
    ['a method reference', OUTRO, 'const ler = contexto.escrita.lerAntesDeEscreverLi;'],
    ['a destructured method', OUTRO, 'const { enviarEscritaLi } = contexto.escrita;'],
    [
      'the write client built outside the write context',
      CONSTRUTOR_DO_CLIENTE,
      "import { criarClienteEscritaLi } from '@delfrance/integrations-loja-integrada';",
    ],
    [
      'the engine building its own client',
      ARQUIVO_DO_MOTOR,
      'criarClienteEscritaLi({ obterCredencial })',
    ],
    [
      'the write context calling an operation itself',
      MODULO_DO_CONTEXTO_DE_ESCRITA,
      "await alterarSituacaoPedidoLi(escrita, 1, 'pedido_enviado');",
    ],
    [
      'a file named like the engine elsewhere (matched by FULL path)',
      'lib/lojaIntegrada/sanitizacao/escrita.ts',
      "await atualizarObjetoEnvioLi(c, 801, 'X');",
    ],
    [
      'the client type named elsewhere',
      OUTRO,
      "import type { LiEscritaClient } from '@delfrance/integrations-loja-integrada';",
    ],
    ['a comment that names a write method', OUTRO, '// then call enviarEscritaLi on the client'],
    [
      'a package subpath import',
      OUTRO,
      "import { executarLi } from '@delfrance/integrations-loja-integrada/src/client';",
    ],
    [
      'a package subpath re-export',
      'app/x/route.ts',
      "export { rotaDeEscritaLi } from '@delfrance/integrations-loja-integrada/src/rotasEscrita';",
    ],
    [
      'a RELATIVE import into the package source',
      OUTRO,
      "import { lerComSchemaLi } from '../../../../packages/integrations/loja-integrada/src/client';",
    ],
    [
      'a relative import of the package directory itself',
      'functions/src/x.ts',
      "import * as li from '../../../../packages/integrations/loja-integrada';",
    ],
    ['the request core named anywhere', OUTRO, 'await executarLi(opcoes, pedido);'],
    ['a caller of the parent create', OUTRO, 'await criarProdutoPaiLi(c, pai);'],
    ['a caller of the variation create', OUTRO, 'await criarProdutoFilhoLi(c, filho);'],
    ['a caller of the product edit', OUTRO, 'await alterarProdutoLi(c, 1001, produto);'],
    ['a caller of the photo create', OUTRO, 'await criarImagemProdutoLi(c, foto);'],
    ['a caller of the photo delete', OUTRO, 'await apagarImagemProdutoLi(c, 5101);'],
    [
      'the module beside the engine naming a product write',
      'lib/lojaIntegrada/core/corpoAnuncioLi.ts',
      "import { alterarProdutoLi } from '@delfrance/integrations-loja-integrada';",
    ],
  ])('chokepoint flags %s', (_caso, arquivo, fonte) => {
    expect(violacoesDaEscrita(arquivo, fonte).length).toBeGreaterThan(0);
  });

  it('chokepoint passes the owners, a bare `.ler(` on another receiver, longer names and the package root', () => {
    expect(
      violacoesDaEscrita(
        ARQUIVO_DO_MOTOR,
        "await atualizarObjetoEnvioLi(c, 801, 'X');\n" +
          "await alterarSituacaoPedidoLi(c, 1, 'pedido_enviado');\n" +
          'await atualizarEstoqueProdutoLi(c, 1001, 5);\n' +
          'await atualizarPrecoProdutoLi(c, 1001, corpo);\n' +
          'await criarProdutoPaiLi(c, pai);\n' +
          'await criarProdutoFilhoLi(c, filho);\n' +
          'await alterarProdutoLi(c, 1001, produto);\n' +
          'await criarImagemProdutoLi(c, foto);\n' +
          'await apagarImagemProdutoLi(c, 5101);\n' +
          'await contexto.escrita.lerAntesDeEscreverLi(p);\n' +
          'type C = LiEscritaClient;',
      ),
    ).toEqual([]);
    expect(
      violacoesDaEscrita(
        MODULO_DO_CONTEXTO_DE_ESCRITA,
        'const escrita: LiEscritaClient = criarClienteEscritaLi({ obterCredencial });',
      ),
    ).toEqual([]);
    // The positive control: the sanitizer's own file-system `ler` is not a write method.
    expect(
      violacoesDaEscrita(
        'lib/lojaIntegrada/sanitizacao/executar.ts',
        'const texto = fs.ler(caminho);',
      ),
    ).toEqual([]);
    expect(
      violacoesDaEscrita(OUTRO, 'const v = lerAntesDeEscreverLiV2(); enviarEscritaLista();'),
    ).toEqual([]);
    expect(
      violacoesDaEscrita(OUTRO, 'criarProdutoPaiLista(); montarProdutoAlteradoLi(p);'),
    ).toEqual([]);
    expect(
      violacoesDaEscrita(
        OUTRO,
        "import { buscarPedidoLi } from '@delfrance/integrations-loja-integrada';",
      ),
    ).toEqual([]);
    // A path that merely names the channel is not the package's source.
    expect(
      violacoesDaEscrita(
        OUTRO,
        "import { x } from '../../../../web/lib/loja-integrada/rotaEtiqueta';\n" +
          'const y = executarLista();',
      ),
    ).toEqual([]);
    // Test sources and the shared test doubles are exempt; source is not.
    expect(ehFonteDaEscrita('lib/lojaIntegrada/core/escrita.test.ts')).toBe(false);
    expect(ehFonteDaEscrita('lib/lojaIntegrada/testing/fakeDb.ts')).toBe(false);
    expect(ehFonteDaEscrita(OUTRO)).toBe(true);
  });

  it('the product write names the chokepoint guards are the package’s own exports', () => {
    const superficie = pacoteLi as Record<string, unknown>;
    const nomes = [
      'criarProdutoPaiLi',
      'criarProdutoFilhoLi',
      'alterarProdutoLi',
      'criarImagemProdutoLi',
      'apagarImagemProdutoLi',
    ];
    // A rename in the package must not leave the row above matching nothing.
    for (const nome of nomes) expect(typeof superficie[nome], nome).toBe('function');
  });

  it.each([
    [
      'a functions source, through the alias',
      'functions/src/x.ts',
      "import { FakeDb } from '@/lib/lojaIntegrada/testing/fakeDb';",
    ],
    [
      'a route, relatively',
      'app/x/route.ts',
      "import { f } from '../../lib/lojaIntegrada/testing/fixtures';",
    ],
    ['a lib source, dynamically', OUTRO, "const m = await import('../testing/pedidosLi');"],
    [
      'a re-export',
      'proxy.ts',
      "export { seedConta } from './lib/lojaIntegrada/testing/fixtures';",
    ],
  ])('testing/ guard flags %s', (_caso, arquivo, fonte) => {
    expect(ehFonteQueNaoTesta(arquivo)).toBe(true);
    expect(importacoesDeTesting(arquivo, fonte)).toHaveLength(1);
  });

  it('testing/ guard passes a package whose NAME ends in testing, a comment, and the test runner’s own files', () => {
    expect(
      importacoesDeTesting(
        OUTRO,
        "import { x } from '@firebase/rules-unit-testing';\n// testing/fakeDb.ts builds the SDK's classes",
      ),
    ).toEqual([]);
    expect(ehFonteQueNaoTesta('vitest.setup.ts')).toBe(false);
    expect(ehFonteQueNaoTesta('vitest.tasks.setup.ts')).toBe(false);
    expect(ehFonteQueNaoTesta('functions/src/vitest.x.ts')).toBe(true);
    expect(ehFonteQueNaoTesta('lib/lojaIntegrada/testing/fakeDb.ts')).toBe(false);
  });

  it('seam accepts criarObservadorLi(…) imported from the logger, and exempts the logger itself', () => {
    expect(
      violacoesDoSeam(
        'lib/lojaIntegrada/core/contexto.ts',
        "import { type OpcoesObservadorLi, criarObservadorLi } from './log';\n" +
          'cliente({\n  onChamada: criarObservadorLi({ ...deps.registro, conta: id }),\n  x: 1,\n});',
      ),
    ).toEqual([]);
    expect(
      violacoesDoSeam(
        'app/x/route.ts',
        "import { criarObservadorLi } from '@/lib/lojaIntegrada/core/log';\n" +
          'validarPersonalToken({ token, onChamada: criarObservadorLi({ conta: f(")") }) })',
      ),
    ).toEqual([]);
    // Near-miss: the same call, but the import path is relative to ANOTHER directory.
    expect(
      violacoesDoSeam(
        'app/x/route.ts',
        "import { criarObservadorLi } from './log';\n" +
          'validarPersonalToken({ token, onChamada: criarObservadorLi({ conta: id }) })',
      ),
    ).toHaveLength(1);
    expect(
      violacoesDoSeam(ARQUIVO_DO_LOGGER, 'export function f(e: ChamadaLi) { onChamada(e); }'),
    ).toEqual([]);
    // A longer name that merely contains the type's name is not the type.
    expect(violacoesDoSeam('app/x/route.ts', 'type R = ResultadoChamadaLi;')).toEqual([]);
  });
});
