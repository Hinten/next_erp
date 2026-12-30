import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import { PRAZO_AMAZON_MS } from '@delfrance/integrations-amazon-sp-api';

import {
  PRAZO_ENFILEIRAMENTO_RECEPTOR_MS,
  PRAZO_PERSISTENCIA_RECEPTOR_MS,
} from './notificacoes/receptor';
import { PRAZO_LEITURA_AO_VIVO_MS } from './anunciosAoVivo/corpoAnunciosAoVivo';
import { ESPERA_DA_VEZ_AO_VIVO_MS } from './anunciosAoVivo/vezAoVivo';

/**
 * The OAuth routes must fit inside this backend's request ceiling.
 *
 * The callback makes exactly ONE Amazon call — the code exchange, bounded by
 * `PRAZO_AMAZON_MS.lwa` — plus a handful of Firestore reads and writes. A
 * request that could outlive the ceiling is cut by the PLATFORM's 504 with the
 * outcome unknown; for a single-use code that means "consent again". So the
 * call's budget plus a margin for the Firestore work and a cold start must sit
 * below the SMALLEST `timeoutSeconds` pinned in `apphosting*.yaml`, or below
 * App Hosting's default (300 s) when none is.
 *
 * ⚠️ The INVERSE of `packages/config-eslint/rules/http-client-timeout-ceiling.test.js`
 * (which needs the LARGEST ceiling): lowering `timeoutSeconds` below the call
 * must turn this red. A copy of the Loja Integrada / Melhor Envio reader — apps
 * have no dependency edge to each other.
 */
const TETO_APP_HOSTING_PADRAO_S = 300;
const MARGEM_MS = 30_000;
const APP_DIR = path.resolve(__dirname, '../..');
const TIMEOUT_SECONDS_LINHA = /^\s*timeoutSeconds\s*:\s*(\d+)\s*(?:#.*)?$/;

/** The label route (step 15, PR 15-d), and its body, which reaches Amazon. */
const ROTA_ETIQUETA = 'app/api/marketplace/amazon/etiqueta/route.ts';
const CORPO_DA_ETIQUETA = 'lib/amazon/agendamento/etiquetaAmazon.ts';

/** The manual stock push route (step 12, PR 12-g), and its body: enqueue-only. */
const ROTA_ENVIO_MANUAL_ESTOQUE = 'app/api/marketplace/amazon/enviar-estoque/route.ts';
const CORPO_DO_ENVIO_MANUAL_ESTOQUE = 'lib/amazon/estoque/envioManualEstoque.ts';
const CORPO_DA_IMPORTACAO_MANUAL = 'lib/amazon/pedidos/solicitarImportacaoManual.ts';

/**
 * The four price routes (step 13, PR 13-g) — the manual push and the conta
 * run's start, status and cancel —, their ONE body, and the run's claim,
 * status and cancel that body calls: enqueue-only, one tier-1 write, or a read.
 */
const ROTAS_DE_PRECO = [
  'app/api/marketplace/amazon/enviar-precos/route.ts',
  'app/api/marketplace/amazon/atualizar-precos/route.ts',
  'app/api/marketplace/amazon/atualizar-precos/status/route.ts',
  'app/api/marketplace/amazon/atualizar-precos/cancelar/route.ts',
] as const;
const CORPO_DAS_ROTAS_DE_PRECO = 'lib/amazon/preco/envioManualPreco.ts';
const CORPO_DA_EXECUCAO_DE_PRECO = 'lib/amazon/preco/inicioExecucaoPreco.ts';

/** The shared manual selection read both manual pushes go through (step 13, PR 13-b). */
const SELECAO_MANUAL = 'lib/amazon/listings/selecaoManual.ts';

/**
 * The two link routes (step 9, PR 9-a) — the conta screen's SKU link and the order line's
 * link —, and their ONE body, which reaches Amazon too (the conta's live listing: a search,
 * then one listing read on a miss; never a write).
 */
const ROTAS_DE_VINCULO = [
  'app/api/marketplace/amazon/vincular/route.ts',
  'app/api/marketplace/amazon/vincular-pedido/route.ts',
] as const;
const CORPO_DAS_ROTAS_DE_VINCULO = 'lib/amazon/vinculos/vinculoManual.ts';

/**
 * The listing editor's two read routes (step 10, PR 10-c2) — one product type's schema and
 * the product type search —, their ONE body, and the service it calls: reads only, through
 * the context (a definition, its schema's download; a search), never a write to Amazon.
 */
const ROTAS_DE_DEFINICAO = [
  'app/api/marketplace/amazon/definicao-produto/route.ts',
  'app/api/marketplace/amazon/tipos-de-produto/route.ts',
] as const;
const CORPO_DAS_ROTAS_DE_DEFINICAO = 'lib/amazon/definicoes/corpoDefinicao.ts';
const SERVICO_DE_DEFINICOES = 'lib/amazon/definicoes/obterDefinicao.ts';
const CLIENTE_DE_DEFINICOES = 'lib/amazon/definicoes/clienteDefinicoes.ts';

/**
 * The listing editor's live read (step 11, PR 11-e2) and its body: reads only, through the
 * context (searches, then one listing read per SKU a search missed), one request at a time.
 */
const ROTA_AO_VIVO = 'app/api/marketplace/amazon/anuncios-ao-vivo/route.ts';
const CORPO_AO_VIVO = 'lib/amazon/anunciosAoVivo/corpoAnunciosAoVivo.ts';

/**
 * The routes, and how many code exchanges each may make: status / start /
 * callback / the NF-e re-drive (step 14, PR 14-d — ZERO Amazon calls of any
 * kind, below) / the label route (step 15, PR 15-d — through its body, never an
 * exchange: a stale token's refresh is the context's) / the manual stock push
 * (step 12, PR 12-g — ZERO Amazon calls of any kind, below) / the two link routes
 * (step 9, PR 9-a — two reads through their body, never an exchange) / the two definition
 * routes (step 10, PR 10-c2 — reads through their body's service, never an exchange) / the
 * live read (step 11, PR 11-e2 — reads through its body, never an exchange).
 */
const ROTAS: readonly (readonly [string, number])[] = [
  ['app/api/marketplace/amazon/conta/[id]/route.ts', 0],
  ['app/api/marketplace/amazon/conta/[id]/oauth/start/route.ts', 0],
  ['app/api/oauth/amazon/callback/route.ts', 0],
  ['app/api/marketplace/amazon/enviar-nfe/route.ts', 0],
  [ROTA_ETIQUETA, 0],
  [ROTA_ENVIO_MANUAL_ESTOQUE, 0],
  // The four price routes (step 13, PR 13-g — ZERO Amazon calls of any kind, below).
  ...ROTAS_DE_PRECO.map((rota) => [rota, 0] as const),
  // The two link routes (step 9, PR 9-a — reads only, through the context, below).
  ...ROTAS_DE_VINCULO.map((rota) => [rota, 0] as const),
  // The two definition routes (step 10, PR 10-c2 — reads only, through the service, below).
  ...ROTAS_DE_DEFINICAO.map((rota) => [rota, 0] as const),
  // The live read (step 11, PR 11-e2 — reads only, through the context, below).
  [ROTA_AO_VIVO, 0],
  // Manual imports enqueue or read a receipt. The reads worker calls Amazon.
  ['app/api/marketplace/amazon/importar-pedido/route.ts', 0],
  ['app/api/marketplace/amazon/importar-pedido/status/route.ts', 0],
  [CORPO_DA_IMPORTACAO_MANUAL, 0],
  // The callback's body lives in `conectar.ts`; the ONE exchange is counted there.
  ['lib/amazon/conta/conectar.ts', 1],
];

/**
 * The bodies of the other ROTAS (all but the label route's, the link routes', the definition
 * routes' and the live read's): none calls the context or the scheduling run. The definition routes'
 * body is left out on purpose: it names no context itself, but its service loads one.
 */
const CORPOS_SEM_CONTEXTO = [
  'lib/amazon/conta/status.ts',
  'lib/amazon/conta/iniciar.ts',
  'lib/amazon/conta/conectar.ts',
  'lib/amazon/nfe/reenvioNfe.ts',
  CORPO_DO_ENVIO_MANUAL_ESTOQUE,
  CORPO_DAS_ROTAS_DE_PRECO,
  CORPO_DA_EXECUCAO_DE_PRECO,
  CORPO_DA_IMPORTACAO_MANUAL,
];

/**
 * The route files OUTSIDE {@link ROTAS}, each with why: the push receiver
 * (its own ZERO-call test below) and the health check (step 1: no body, no
 * read). Every other `route.ts` under `app/` must be in `ROTAS`, so a new
 * route reds until it says how many code exchanges it makes.
 */
const ROTAS_FORA_DE_ROTAS = ['app/api/webhooks/amazon/route.ts', 'app/api/health/route.ts'];

/** Every production `route.ts` under `app/`, relative to the APP root. */
function arquivosDeRota(dir = path.join(APP_DIR, 'app')): string[] {
  const saida: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const caminho = path.join(dir, e.name);
    if (e.isDirectory()) saida.push(...arquivosDeRota(caminho));
    else if (e.name === 'route.ts') {
      saida.push(path.relative(APP_DIR, caminho).split(path.sep).join('/'));
    }
  }
  return saida.sort();
}

/** The discovered route files no registry names (fail closed). */
const rotasSemRegistro = (descobertas: readonly string[], registradas: readonly string[]) =>
  descobertas.filter((r) => !registradas.includes(r)).sort();

function pinsDeTimeout(textos: string[]): { pinados: number[]; ilegiveis: string[] } {
  const pinados: number[] = [];
  const ilegiveis: string[] = [];
  for (const texto of textos) {
    for (const linha of texto.split(/\r?\n/)) {
      if (!/timeoutSeconds/.test(linha.replace(/#.*$/, ''))) continue;
      const m = TIMEOUT_SECONDS_LINHA.exec(linha);
      if (m === null) ilegiveis.push(linha.trim());
      else pinados.push(Number(m[1]));
    }
  }
  return { pinados, ilegiveis };
}

function configDoBackend(): { arquivos: string[]; pinados: number[]; ilegiveis: string[] } {
  const arquivos = readdirSync(APP_DIR).filter((f) => /^apphosting.*\.yaml$/.test(f));
  return {
    arquivos,
    ...pinsDeTimeout(arquivos.map((f) => readFileSync(path.join(APP_DIR, f), 'utf8'))),
  };
}

const contar = (texto: string, agulha: string) => texto.split(agulha).length - 1;
const ler = (rota: string) => readFileSync(path.join(APP_DIR, rota), 'utf8');

/** The smallest ceiling, in seconds: the smallest pin, else App Hosting's default. */
function tetoDoBackendS(): number {
  const { pinados } = configDoBackend();
  return pinados.length > 0 ? Math.min(...pinados) : TETO_APP_HOSTING_PADRAO_S;
}

describe('the OAuth routes fit inside the backend ceiling', () => {
  it('reads the backend config (anti-vacuity), failing closed on an unreadable pin', () => {
    const { arquivos, ilegiveis } = configDoBackend();
    expect(arquivos).toContain('apphosting.yaml');
    expect(ilegiveis).toEqual([]);
  });

  it('PRAZO_AMAZON_MS.lwa + 30 s ≤ the smallest ceiling (300 s with no pin)', () => {
    expect(PRAZO_AMAZON_MS.lwa).toBeGreaterThan(0);
    expect(PRAZO_AMAZON_MS.lwa + MARGEM_MS).toBeLessThanOrEqual(tetoDoBackendS() * 1000);
  });

  it(
    'status / start / callback / re-drive / label / stock push / links / definitions / live read make 0 / 0 / 1 / 0 / 0 / 0 / 0 / 0 / 0 code exchanges, and no route ever refreshes',
    { timeout: 30_000 },
    () => {
      for (const [arquivo, trocas] of ROTAS) {
        const fonte = ler(arquivo);
        expect(contar(fonte, 'trocarCodigoAutorizacao('), arquivo).toBe(trocas);
        expect(contar(fonte, 'trocarRefreshToken('), arquivo).toBe(0);
      }
      // The status and start bodies never exchange either.
      for (const corpo of ['lib/amazon/conta/status.ts', 'lib/amazon/conta/iniciar.ts']) {
        expect(contar(ler(corpo), 'trocarCodigoAutorizacao('), corpo).toBe(0);
        expect(contar(ler(corpo), 'trocarRefreshToken('), corpo).toBe(0);
      }
      // Neither do the label route's body, the link routes' body, the definition routes'
      // body, its service and its client (step 10), nor the live read's body (step 11).
      for (const corpo of [
        CORPO_DA_ETIQUETA,
        CORPO_DAS_ROTAS_DE_VINCULO,
        CORPO_DAS_ROTAS_DE_DEFINICAO,
        SERVICO_DE_DEFINICOES,
        CLIENTE_DE_DEFINICOES,
        CORPO_AO_VIVO,
      ]) {
        expect(contar(ler(corpo), 'trocarCodigoAutorizacao('), corpo).toBe(0);
        expect(contar(ler(corpo), 'trocarRefreshToken('), corpo).toBe(0);
      }
    },
  );

  it(
    '★ routes are thin and their bodies keep their declared paths to the context and scheduling',
    { timeout: 30_000 },
    () => {
      const rotas = ROTAS.map(([arquivo]) => arquivo).filter((a) => a.startsWith('app/'));
      expect(rotas).toHaveLength(17);
      expect(rotas).toContain(ROTA_ENVIO_MANUAL_ESTOQUE);
      expect(rotas).toContain(ROTA_ETIQUETA);
      expect(rotas).toEqual(expect.arrayContaining([...ROTAS_DE_VINCULO]));
      expect(rotas).toEqual(expect.arrayContaining([...ROTAS_DE_DEFINICAO]));
      expect(CORPOS_SEM_CONTEXTO).not.toContain(CORPO_DAS_ROTAS_DE_DEFINICAO);
      expect(rotas).toContain(ROTA_AO_VIVO);
      expect(CORPOS_SEM_CONTEXTO).not.toContain(CORPO_AO_VIVO);
      for (const arquivo of rotas) {
        expect(ler(arquivo), arquivo).not.toMatch(
          /loadAmazonContext|criarClienteSpApi|criarClienteEscritaSpApi|executarAgendamentoAmazon|fetch\(/,
        );
      }
      for (const corpo of CORPOS_SEM_CONTEXTO) {
        expect(contar(ler(corpo), 'loadAmazonContext('), corpo).toBe(0);
        expect(contar(ler(corpo), 'executarAgendamentoAmazon('), corpo).toBe(0);
      }
      expect(contar(ler(CORPO_DA_ETIQUETA), 'loadAmazonContext(')).toBe(1);
      expect(contar(ler(CORPO_DA_ETIQUETA), 'executarAgendamentoAmazon(')).toBe(1);
      // The link routes' body: ONE context load per request, both routes' ladders through it.
      const vinculo = ler(CORPO_DAS_ROTAS_DE_VINCULO);
      expect(contar(vinculo, 'loadAmazonContext(')).toBe(1);
      expect(contar(vinculo, 'executarAgendamentoAmazon(')).toBe(0);
      expect(vinculo).not.toMatch(
        /criarClienteSpApi|criarClienteEscritaSpApi|executarEscritaAmazon|executarLoteEscritaAmazon|fetch\(/,
      );
      // The live read's body: ONE context load per request, never the run, a client or a write.
      const aoVivo = ler(CORPO_AO_VIVO);
      expect(contar(aoVivo, 'loadAmazonContext(')).toBe(1);
      expect(contar(aoVivo, 'executarAgendamentoAmazon(')).toBe(0);
      expect(aoVivo).not.toMatch(
        /criarClienteSpApi|criarClienteEscritaSpApi|executarEscritaAmazon|executarLoteEscritaAmazon|fetch\(/,
      );
      // The definition routes' body: no context of its own, ONE through the service per
      // request (the search's goes through the same helper), never the run, a client or a
      // write.
      const corpoDefinicao = ler(CORPO_DAS_ROTAS_DE_DEFINICAO);
      expect(contar(corpoDefinicao, 'loadAmazonContext')).toBe(0);
      expect(contar(ler(SERVICO_DE_DEFINICOES), 'loadAmazonContext(')).toBe(1);
      for (const arquivo of [
        CORPO_DAS_ROTAS_DE_DEFINICAO,
        SERVICO_DE_DEFINICOES,
        CLIENTE_DE_DEFINICOES,
      ]) {
        expect(contar(ler(arquivo), 'executarAgendamentoAmazon('), arquivo).toBe(0);
        expect(ler(arquivo), arquivo).not.toMatch(
          /criarClienteSpApi|criarClienteEscritaSpApi|executarEscritaAmazon|executarLoteEscritaAmazon|fetch\(/,
        );
      }
    },
  );

  it('the push receiver (route and body, and since step 12a the jobs producer and payload its feed wake-up goes through) makes ZERO Amazon calls of any kind', () => {
    for (const arquivo of [
      'app/api/webhooks/amazon/route.ts',
      'lib/amazon/notificacoes/receptor.ts',
      'lib/amazon/notificacoes/envelope.ts',
      'lib/amazon/notificacoes/corpo.ts',
      'lib/amazon/feeds/agendadorLotes.ts',
      'lib/amazon/feeds/tarefaLote.ts',
    ]) {
      const fonte = ler(arquivo);
      expect(contar(fonte, 'trocarCodigoAutorizacao('), arquivo).toBe(0);
      expect(contar(fonte, 'trocarRefreshToken('), arquivo).toBe(0);
      expect(fonte, arquivo).not.toMatch(/loadAmazonContext|criarClienteSpApi|fetch\(/);
    }
  });

  it('★ the NF-e re-drive (route and body) makes ZERO Amazon calls of any kind: it only enqueues (step 14, PR 14-d)', () => {
    for (const arquivo of [
      'app/api/marketplace/amazon/enviar-nfe/route.ts',
      'lib/amazon/nfe/reenvioNfe.ts',
    ]) {
      const fonte = ler(arquivo);
      expect(contar(fonte, 'trocarCodigoAutorizacao('), arquivo).toBe(0);
      expect(contar(fonte, 'trocarRefreshToken('), arquivo).toBe(0);
      expect(fonte, arquivo).not.toMatch(
        /loadAmazonContext|criarClienteSpApi|criarClienteEscritaSpApi|executarEscritaAmazon|lerPedidoAmazon\(|consultarStatusNotaFiscal|enviarNotaFiscal|fetch\(/,
      );
    }
  });

  it('★ the manual stock push (route and body) makes ZERO Amazon calls of any kind: it only enqueues (step 12, PR 12-g)', () => {
    for (const arquivo of [ROTA_ENVIO_MANUAL_ESTOQUE, CORPO_DO_ENVIO_MANUAL_ESTOQUE]) {
      const fonte = ler(arquivo);
      expect(contar(fonte, 'trocarCodigoAutorizacao('), arquivo).toBe(0);
      expect(contar(fonte, 'trocarRefreshToken('), arquivo).toBe(0);
      expect(fonte, arquivo).not.toMatch(
        /loadAmazonContext|criarClienteSpApi|criarClienteEscritaSpApi|executarEscritaAmazon|executarLoteEscritaAmazon|lerListingAmazon|buscarListingsAmazon|enviarDisponibilidadeAmazon|listingsAmazon|feedsAmazon|fetch\(/,
      );
    }
    // Anti-vacuity: the body is the one that enqueues, through the producer's batch.
    expect(ler(CORPO_DO_ENVIO_MANUAL_ESTOQUE)).toContain('.enfileirarLote(');
  });

  it('★ the price routes (route files and bodies, the run’s claim module and the shared selection read) make ZERO Amazon calls of any kind: they only enqueue, claim, read or cancel (step 13, PR 13-g)', () => {
    for (const arquivo of [
      ...ROTAS_DE_PRECO,
      CORPO_DAS_ROTAS_DE_PRECO,
      CORPO_DA_EXECUCAO_DE_PRECO,
      SELECAO_MANUAL,
    ]) {
      const fonte = ler(arquivo);
      expect(contar(fonte, 'trocarCodigoAutorizacao('), arquivo).toBe(0);
      expect(contar(fonte, 'trocarRefreshToken('), arquivo).toBe(0);
      expect(fonte, arquivo).not.toMatch(
        /loadAmazonContext|criarClienteSpApi|criarClienteEscritaSpApi|executarEscritaAmazon|executarLoteEscritaAmazon|lerListingAmazon|buscarListingsAmazon|enviarDisponibilidadeAmazon|enviarOfertaAmazon|lerListingNaAmazon|lerListingComTaxaNaAmazon|buscarListingsNaAmazon|enviarOfertaNaAmazon|enviarOfertaComTaxaNaAmazon|listingsAmazon|feedsAmazon|vezFeedFirestore|processarPreco|provedorLotePreco|backstopPreco|['/]execucaoPreco['"]|fetch\(/,
      );
    }
    // Anti-vacuity: the manual push enqueues through the producer's batch, and
    // the run's start through the page producer.
    expect(ler(CORPO_DAS_ROTAS_DE_PRECO)).toContain('.enfileirarLote(');
    expect(ler(CORPO_DA_EXECUCAO_DE_PRECO)).toContain('.enfileirarPagina(');
    // NEAR-MISS: the scan sees a run page's module by its specifier, and not the
    // run's one write, whose name starts the same way.
    const pagina = /['/]execucaoPreco['"]/;
    expect(pagina.test("import { p } from './execucaoPreco';")).toBe(true);
    expect(pagina.test("import { e } from './execucaoPrecoFirestore';")).toBe(false);
  });

  it('★ every route file under app/ is registered — in ROTAS, or named with why it is not — so a new route reds until it says how many code exchanges it makes', () => {
    const descobertas = arquivosDeRota();
    const registradas = [
      ...ROTAS.map(([arquivo]) => arquivo).filter((a) => a.startsWith('app/')),
      ...ROTAS_FORA_DE_ROTAS,
    ];
    expect(rotasSemRegistro(descobertas, registradas)).toEqual([]);
    // The reverse: every registered route exists, once.
    expect(registradas.filter((r) => !descobertas.includes(r))).toEqual([]);
    expect(new Set(registradas).size).toBe(registradas.length);
    // Anti-vacuity: the walk found the price routes, nested folders included.
    expect(descobertas).toEqual(expect.arrayContaining([...ROTAS_DE_PRECO]));
    // NEAR-MISS: a route file the registry does not name is reported.
    const nova = 'app/api/marketplace/amazon/teste/route.ts';
    expect(rotasSemRegistro([...descobertas, nova], registradas)).toEqual([nova]);
  });

  it('the reader parses a pin, ignores a comment, and fails closed on an unreadable one', () => {
    expect(pinsDeTimeout(['runConfig:\n  timeoutSeconds: 60 # curto\n'])).toEqual({
      pinados: [60],
      ilegiveis: [],
    });
    expect(pinsDeTimeout(['# No `timeoutSeconds` — the default\n'])).toEqual({
      pinados: [],
      ilegiveis: [],
    });
    expect(pinsDeTimeout(['runConfig:\n  timeoutSeconds: "300"\n']).ilegiveis).toEqual([
      'timeoutSeconds: "300"',
    ]);
    // A pin this small is exactly what this test exists to reject.
    expect(PRAZO_AMAZON_MS.lwa + MARGEM_MS).toBeGreaterThan(30 * 1000);
  });
});

/**
 * The label route runs inside ONE request on this backend, so everything it can
 * call must fit under the request ceiling with a margin for its Firestore work: a
 * print the PLATFORM cuts answers a 504 with the bulk's outcome unknown.
 *
 * Read off the package's own deadlines. A refresh of a stale token comes at the
 * first request (`loadAmazonContext` itself only reads the credential), and the
 * engine's forced-refresh-once rule wraps the read and the write separately.
 */
describe('the label route’s worst case fits the backend ceiling', () => {
  const piorCasoDaEtiquetaMs =
    PRAZO_AMAZON_MS.lwa + // the stale token's refresh, at the first request
    PRAZO_AMAZON_MS.leitura + // getOrder
    PRAZO_AMAZON_MS.lwa + // its forced refresh
    PRAZO_AMAZON_MS.leitura + // getOrder again
    2 * PRAZO_AMAZON_MS.escrita + // the token mint and the bulk
    PRAZO_AMAZON_MS.lwa + // the write's forced refresh
    2 * PRAZO_AMAZON_MS.escrita + // the token mint and the bulk again
    PRAZO_AMAZON_MS.documento; // the zip

  it('★ worst case + 30 s ≤ the smallest ceiling, anchored at [240 000 ms, 300 s]', () => {
    const tetoS = tetoDoBackendS();
    expect(piorCasoDaEtiquetaMs + MARGEM_MS).toBeLessThanOrEqual(tetoS * 1000);
    // ÂNCORA: a new call on this path, a longer deadline or a lower pin moves this
    // pair on purpose, and the web client's own deadline must then be looked at.
    expect([piorCasoDaEtiquetaMs, tetoS]).toEqual([240_000, 300]);
  });
});

/**
 * The two link routes (step 9, PR 9-a) run inside ONE request on this backend too: the
 * conta's live listing is read before the link is created, so a request the PLATFORM cuts
 * answers a 504 with the create's outcome unknown (a repeat answers `existente`).
 *
 * Read off the package's own deadlines: a stale token's refresh at the first request, then
 * the search under the reads' forced-refresh-once rule, then, on a search miss, the listing
 * read under its own. Firestore and at most two Cloud Tasks enqueues (the stock task, the
 * re-import) are the margin's: every effect is idempotent, so no enqueue budget is pinned.
 */
describe('the link routes’ worst case fits the backend ceiling', () => {
  const piorCasoDoVinculoMs =
    PRAZO_AMAZON_MS.lwa + // the stale token's refresh, at the first request
    PRAZO_AMAZON_MS.leitura + // searchListingsItems
    PRAZO_AMAZON_MS.lwa + // its forced refresh
    PRAZO_AMAZON_MS.leitura + // the search again
    PRAZO_AMAZON_MS.leitura + // getListingsItem, on a search miss
    PRAZO_AMAZON_MS.lwa + // its forced refresh
    PRAZO_AMAZON_MS.leitura; // the listing read again

  it(
    '★ worst case + 30 s ≤ the smallest ceiling, anchored at [140 000 ms, 300 s]',
    { timeout: 30_000 },
    () => {
      const tetoS = tetoDoBackendS();
      expect(piorCasoDoVinculoMs + MARGEM_MS).toBeLessThanOrEqual(tetoS * 1000);
      // ÂNCORA: a new call on this path, a longer deadline or a lower pin moves this
      // pair on purpose, and the web client's own deadline must then be looked at.
      expect([piorCasoDoVinculoMs, tetoS]).toEqual([140_000, 300]);
    },
  );
});

/**
 * The listing editor's two read routes (step 10, PR 10-c2) run inside ONE request on this
 * backend too. Neither writes to Amazon, so a request the PLATFORM cuts loses only its
 * answer; the editor asks again. A request that JOINS a definition load already in flight
 * (the read cache) waits at most for that load, which started earlier: its own worst case is
 * not longer than the one below.
 *
 * Read off the package's own deadlines: a stale token's refresh at the first request, then
 * the definition read (or the search) under the reads' forced-refresh-once rule, then, for a
 * definition, at most ONE download of its schema (`documento`: a pre-signed link, no LWA, no
 * refresh). A stored copy that answers, or a confirmed checksum, makes fewer calls. The
 * Firestore reads and the one stored-copy write are the margin's.
 */
describe('the definition routes’ worst case fits the backend ceiling', () => {
  const piorCasoDaDefinicaoMs =
    PRAZO_AMAZON_MS.lwa + // the stale token's refresh, at the first request
    PRAZO_AMAZON_MS.leitura + // getDefinitionsProductType
    PRAZO_AMAZON_MS.lwa + // its forced refresh
    PRAZO_AMAZON_MS.leitura + // the definition read again
    PRAZO_AMAZON_MS.documento; // the schema's download

  const piorCasoDaBuscaMs =
    PRAZO_AMAZON_MS.lwa + // the stale token's refresh, at the first request
    PRAZO_AMAZON_MS.leitura + // searchDefinitionsProductTypes
    PRAZO_AMAZON_MS.lwa + // its forced refresh
    PRAZO_AMAZON_MS.leitura; // the search again

  it(
    '★ the definition: worst case + 30 s ≤ the smallest ceiling, anchored at [100 000 ms, 300 s]',
    { timeout: 30_000 },
    () => {
      const tetoS = tetoDoBackendS();
      expect(piorCasoDaDefinicaoMs + MARGEM_MS).toBeLessThanOrEqual(tetoS * 1000);
      // ÂNCORA: a new call on this path, a longer deadline or a lower pin moves this
      // pair on purpose, and the web client's own deadline must then be looked at.
      expect([piorCasoDaDefinicaoMs, tetoS]).toEqual([100_000, 300]);
    },
  );

  it(
    '★ the search: worst case + 30 s ≤ the smallest ceiling, anchored at [80 000 ms, 300 s]',
    { timeout: 30_000 },
    () => {
      const tetoS = tetoDoBackendS();
      expect(piorCasoDaBuscaMs + MARGEM_MS).toBeLessThanOrEqual(tetoS * 1000);
      expect([piorCasoDaBuscaMs, tetoS]).toEqual([80_000, 300]);
    },
  );

  it('★ the service has exactly the calls counted above: ONE definition read, ONE download, ONE search, each read under the forced-refresh-once rule', () => {
    const servico = ler(SERVICO_DE_DEFINICOES);
    const cliente = ler(CLIENTE_DE_DEFINICOES);
    expect(contar(servico, 'lerDefinicaoNaAmazon(')).toBe(1);
    expect(contar(servico, '.baixarEsquema(')).toBe(1);
    expect(contar(servico, 'buscarTiposNaAmazon(')).toBe(1);
    // The two reads, each inside ONE forced-refresh-once wrapper; the download outside any.
    expect(contar(cliente, 'executarComRenovacaoUnica(')).toBe(2);
    expect(contar(cliente, 'baixarEsquemaDefinicaoAmazon(')).toBe(1);
  });
});

/**
 * The listing editor's live read (step 11, PR 11-e2) runs inside ONE request on this backend
 * too. It writes nothing, so a request the PLATFORM cuts loses only its answer.
 *
 * Its number of calls is not fixed (a listing read per SKU the search missed), so its own clock
 * bounds it: the wait for the turn, then the time in which a call may START, then the last call
 * started, read off the package's deadlines: at the worst it finds a stale token, and then falls
 * under the reads' forced-refresh-once rule. The wait is bounded by itself, not by what the other
 * requests do. The context's own reads are inside the 45 s; the last call's Firestore work (the
 * credential read of each request, a refreshed token's write, the aviso's resolve) is the margin's.
 */
describe('the live listing read’s worst case fits the backend ceiling', () => {
  const ultimaChamadaMs =
    PRAZO_AMAZON_MS.lwa + // the stale token's refresh
    PRAZO_AMAZON_MS.leitura + // the search, or one listing read
    PRAZO_AMAZON_MS.lwa + // its forced refresh
    PRAZO_AMAZON_MS.leitura; // the same call again
  const piorCasoAoVivoMs = ESPERA_DA_VEZ_AO_VIVO_MS + PRAZO_LEITURA_AO_VIVO_MS + ultimaChamadaMs;

  it(
    '★ worst case + 30 s ≤ the smallest ceiling, anchored at [145 000 ms, 300 s]',
    { timeout: 30_000 },
    () => {
      const tetoS = tetoDoBackendS();
      expect(piorCasoAoVivoMs + MARGEM_MS).toBeLessThanOrEqual(tetoS * 1000);
      // ÂNCORA: a longer wait, clock or deadline, or a lower pin, moves this pair on purpose,
      // and the web client's own deadline must then be looked at.
      expect([piorCasoAoVivoMs, tetoS]).toEqual([145_000, 300]);
    },
  );

  // The order (the turn, then the clock, then the context) is `corpoAnunciosAoVivo.test.ts`'s.
  it('the body has ONE turn, ONE clock and ONE batched read', () => {
    const corpo = ler(CORPO_AO_VIVO);
    expect(contar(corpo, 'lerListingsEmLoteAmazon(')).toBe(1);
    expect(contar(corpo, 'deps.agora() + PRAZO_LEITURA_AO_VIVO_MS')).toBe(1);
    expect(contar(corpo, 'comVezAoVivo(')).toBe(1);
  });
});

/**
 * The push receiver must answer inside the AWS API destination's 5-second
 * timeout on the WARM path (step-3 plan §3 decision 32): past it the pipe
 * counts a failure and retries, and after `maxReceiveCount` deliveries a
 * notification that was already durably persisted lands in the DLQ.
 *
 * enqueue deadline + persist deadline + 500 ms (auth, the bounded body, the
 * parse) + a 1-s margin must not exceed 5 000 ms. A cold start is outside this
 * budget on purpose (`minInstances: 0`, §3 decision 16).
 */
const TIMEOUT_API_DESTINATION_MS = 5000;
const ORCAMENTO_AUTENTICACAO_E_CORPO_MS = 500;
const MARGEM_RECEPTOR_MS = 1000;

describe('the push receiver fits the API destination’s 5-s timeout', () => {
  it('enqueue + persist deadlines + 500 ms + a 1-s margin ≤ 5 000 ms', () => {
    expect(PRAZO_ENFILEIRAMENTO_RECEPTOR_MS).toBeGreaterThan(0);
    expect(PRAZO_PERSISTENCIA_RECEPTOR_MS).toBeGreaterThan(0);
    expect(
      PRAZO_ENFILEIRAMENTO_RECEPTOR_MS +
        PRAZO_PERSISTENCIA_RECEPTOR_MS +
        ORCAMENTO_AUTENTICACAO_E_CORPO_MS +
        MARGEM_RECEPTOR_MS,
    ).toBeLessThanOrEqual(TIMEOUT_API_DESTINATION_MS);
  });

  it('the enqueue deadline is below the SDK’s own retry ladder (≥ 7 s on 503s), so the race can win', () => {
    expect(PRAZO_ENFILEIRAMENTO_RECEPTOR_MS).toBeLessThan(7000);
  });
});
