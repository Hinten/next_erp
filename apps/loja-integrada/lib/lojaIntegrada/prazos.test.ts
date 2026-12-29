import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import { PRAZO_CDN_LI_MS, PRAZO_LI_MS } from '@delfrance/integrations-loja-integrada';
import {
  CAUDA_DESPACHO_IMPORTACAO_LI_MS,
  MAX_PAGINAS_CATALOGO_LI,
  MAX_PRODUTOS_ANUNCIO_STATUS_LI,
  MAX_PRODUTOS_ENVIO_PRECO_LI,
  MAX_VARIACOES_DESVINCULAR_LI,
  MAX_VARIACOES_LI,
  ORCAMENTO_DESPACHO_IMPORTACAO_LI_MS,
  PROFUNDIDADE_MAX_KIT,
} from '@delfrance/schemas';

import { CONCORRENCIA_VINCULOS_CARTAO_LI } from './anuncio/cartaoAnuncio';
import { CONCORRENCIA_DESVINCULAR_LI } from './anuncio/desvincularAnuncio';
import { MAX_TENTATIVAS_INICIO_LI } from './anuncio/estadoAnuncio';
import { CONCORRENCIA_ANUNCIO_STATUS_LI } from './anuncio/statusManualAnuncio';
import { RITMO_LEITURA_LI_MS } from './core/ritmo';
import {
  DURACAO_MAXIMA_DESPACHO_IMPORTACAO_LI_MS,
  PIOR_CASO_FAMILIA_SEM_CHAMADA_LI_MS,
  PIOR_CASO_UNIDADE_IMPORTACAO_LI_MS,
  PRAZO_UPLOAD_LI_MS,
} from './importacao/orcamento';
import { unidadeDaFotoLi } from './importacao/fotos';
import { CONCORRENCIA_REDRIVE_LI, LIMITE_REDRIVE_LI } from './notificacoes/notificacao';
import {
  CONCORRENCIA_ENVIO_MANUAL_ESTOQUE_LI,
  MAX_ALVOS_ENVIO_ESTOQUE_LI,
  MAX_PRODUTOS_ENVIO_ESTOQUE_LI,
} from './estoque/envioManualEstoqueLi';
import { MAX_TENTATIVAS_SLOT_ESTOQUE_LI } from './estoque/slotEstoqueLi';
import {
  CONCORRENCIA_ENVIO_MANUAL_PRECO_LI,
  MAX_ALVOS_ENVIO_PRECO_LI,
} from './preco/envioManualPrecoLi';

/**
 * The credential routes must fit inside this backend's request ceiling.
 *
 * Each of `PUT …/credencial` and `PUT …/credencial/validade` makes exactly ONE
 * Loja Integrada call — the validating GET, bounded by `PRAZO_LI_MS.leitura` —
 * plus a handful of Firestore reads and writes, and then, after the token is
 * written, ONE re-drive of the conta's deferred notifications
 * (`redriveAposSalvarTokenLi`): a query and up to `LIMITE_REDRIVE_LI` (500)
 * single-document updates, `CONCORRENCIA_REDRIVE_LI` at a time. A request that
 * could outlive the ceiling is cut by the PLATFORM's 504, with the outcome
 * unknown and nothing in our code to say whether the token was stored. So the
 * call's budget, plus a margin for the handful of Firestore operations and a
 * cold start, plus the re-drive's write ROUNDS at a conservative per-round
 * cost, must sit below the SMALLEST `timeoutSeconds` pinned in
 * `apphosting*.yaml`, or below App Hosting's default when none is. A serial
 * re-drive (500 rounds) would not fit a 60 s pin; the bounded one does.
 *
 * ⚠️ The INVERSE of `packages/config-eslint/rules/http-client-timeout-ceiling.test.js`,
 * which needs the LARGEST ceiling (a client deadline must outlast it). Here the
 * conservative reading is the smallest pinned value: lowering `timeoutSeconds`
 * below the call must turn this red. A copy of the
 * `apps/melhor-envio/lib/freight/prazos.test.ts` reader — apps have no
 * dependency edge to each other.
 */
const TETO_APP_HOSTING_PADRAO_S = 300;
const MARGEM_MS = 30_000;
/**
 * One round of the re-drive: its query, or one batch of concurrent single-doc
 * updates. Conservative for an in-region Admin SDK RPC — a budget, not a measurement.
 */
const RODADA_FIRESTORE_MS = 250;
/** The re-drive's worst case: the query plus every write round of a full page. */
const REDRIVE_MS =
  (1 + Math.ceil(LIMITE_REDRIVE_LI / CONCORRENCIA_REDRIVE_LI)) * RODADA_FIRESTORE_MS;
const APP_DIR = path.resolve(__dirname, '../..');
const TIMEOUT_SECONDS_LINHA = /^\s*timeoutSeconds\s*:\s*(\d+)\s*(?:#.*)?$/;

/**
 * The pedidos routes (step 15) and the core each delegates to, with how many order-detail reads
 * (`buscarPedidoLi(`) and context loads (`loadLojaIntegradaContext(`) each file makes. The paid
 * re-check makes exactly ONE read, through ONE context (so it is switched and paced); the label
 * routing makes none. The route files themselves make none: the cores do. Nor does the shared
 * read-failure mapper the paid re-check hands its failures to: it answers a failure and parks,
 * and a "confirming" read there would be a second paced read no other row here would see.
 */
const ROTAS_DE_PEDIDOS: readonly (readonly [string, number, number])[] = [
  ['app/api/marketplace/loja-integrada/pedidos/[pedidoId]/pagamento/route.ts', 0, 0],
  ['lib/lojaIntegrada/pedidos/conferenciaPagamento.ts', 1, 1],
  ['lib/lojaIntegrada/core/falhaDeLeituraLi.ts', 0, 0],
  ['app/api/marketplace/loja-integrada/pedidos/[pedidoId]/rota-etiqueta/route.ts', 0, 0],
  ['lib/lojaIntegrada/pedidos/rotaEtiqueta.ts', 0, 0],
];

/**
 * The catalogue routes (step 10) and the core they delegate to, with how many context loads
 * (`loadLojaIntegradaContext(`) each file makes. The route files make none and read nothing: the
 * core makes ONE context load and names each package catalogue GET exactly once (the one list or
 * detail a request reads), and the cache module makes no read at all.
 */
const ROTAS_DO_CATALOGO: readonly (readonly [string, number])[] = [
  ['app/api/marketplace/loja-integrada/conta/[id]/categorias/route.ts', 0],
  ['app/api/marketplace/loja-integrada/conta/[id]/marcas/route.ts', 0],
  ['app/api/marketplace/loja-integrada/conta/[id]/grades/route.ts', 0],
  ['app/api/marketplace/loja-integrada/conta/[id]/grades/[gradeId]/route.ts', 0],
  ['lib/lojaIntegrada/catalogo/catalogo.ts', 1],
  ['lib/lojaIntegrada/catalogo/cache.ts', 0],
];

/** The core of the catalogue routes: the one file that may name the package's catalogue GETs. */
const NUCLEO_DO_CATALOGO = 'lib/lojaIntegrada/catalogo/catalogo.ts';

/** The package's catalogue GETs, each named once by the core and by nothing else here. */
const LEITURAS_DO_CATALOGO = [
  'listarCategoriasLi(',
  'listarMarcasLi(',
  'listarGradesLi(',
  'buscarGradeLi(',
] as const;

/**
 * The product import's routes (step 9) and the cores they delegate to, with how many context loads
 * (`loadLojaIntegradaContext(`) each file makes. The START core makes exactly ONE — the read switch,
 * the conta, the credential — and calls nothing through it; the route files, the lifecycle module
 * (the status, cancel and report routes' only core, and the tax-review list route's job read) and
 * the tax-review list's reader make none. No file here names a package read: the import's reads
 * run in the reads queue's dispatch, never in a request.
 */
const ROTAS_DA_IMPORTACAO: readonly (readonly [string, number])[] = [
  ['app/api/marketplace/loja-integrada/conta/[id]/importacoes/route.ts', 0],
  ['app/api/marketplace/loja-integrada/conta/[id]/importacoes/[jobId]/route.ts', 0],
  ['app/api/marketplace/loja-integrada/conta/[id]/importacoes/[jobId]/cancelar/route.ts', 0],
  ['app/api/marketplace/loja-integrada/conta/[id]/importacoes/[jobId]/itens/route.ts', 0],
  ['app/api/marketplace/loja-integrada/conta/[id]/importacoes/[jobId]/revisao/route.ts', 0],
  ['lib/lojaIntegrada/importacao/inicio.ts', 1],
  ['lib/lojaIntegrada/importacao/job.ts', 0],
  ['lib/lojaIntegrada/importacao/listaRevisaoFiscal.ts', 0],
];

const ROTAS_DO_PEDIDO_MANUAL: readonly string[] = [
  'app/api/marketplace/loja-integrada/conta/[id]/pedidos/importar/route.ts',
  'app/api/marketplace/loja-integrada/conta/[id]/pedidos/importar/[solicitacaoId]/route.ts',
];

/** Every package read the import makes (in its dispatch), and the other ways out — none in a request. */
const SAIDAS_PARA_A_LOJA =
  /lerPaginaLi\(|lerPaginaProdutosLi\(|buscarProdutoLi\(|baixarImagemLi\(|criarLeitorCdnLi|listarCategoriasLi\(|listarMarcasLi\(|listarGradesLi\(|buscarGradeLi\(|criarClienteLeituraLi|validarPersonalToken|paginarLi|buscarPedidoLi|listarHistoricoSituacaoLi|buscarProdutoPorIdExternoLi|\.get\(\s*\{\s*operacao|fetch\(/;

/**
 * The operator's stock routes (step 12, PR 12-h) and their cores, with how many context loads
 * (`loadLojaIntegradaContext(`) each file makes: NONE — both only enqueue, and the send run or the
 * reconcile slice reaches Loja Integrada later, in the functions codebase. No file here names a
 * package read either.
 */
const ROTAS_DO_ESTOQUE: readonly (readonly [string, number])[] = [
  ['app/api/marketplace/loja-integrada/enviar-estoque/route.ts', 0],
  ['app/api/marketplace/loja-integrada/conta/[id]/estoque/reconciliar/route.ts', 0],
  ['lib/lojaIntegrada/estoque/envioManualEstoqueLi.ts', 0],
  ['lib/lojaIntegrada/estoque/slotEstoqueLi.ts', 0],
  ['lib/lojaIntegrada/estoque/reconcile/reconcileManualLi.ts', 0],
  ['lib/lojaIntegrada/estoque/contaDoEstoqueLi.ts', 0],
];

/**
 * The operator's price routes (step 13, PR 13-g), their cores, and the engine the two pushes
 * share: no context load either — each only enqueues.
 */
const ROTAS_DO_PRECO: readonly (readonly [string, number])[] = [
  ['app/api/marketplace/loja-integrada/enviar-precos/route.ts', 0],
  ['app/api/marketplace/loja-integrada/conta/[id]/preco/atualizar/route.ts', 0],
  ['lib/lojaIntegrada/preco/envioManualPrecoLi.ts', 0],
  ['lib/lojaIntegrada/preco/atualizacaoPrecoLi.ts', 0],
  ['lib/lojaIntegrada/preco/contaDoPrecoLi.ts', 0],
  ['lib/lojaIntegrada/preco/avisosDoPedidoPrecoLi.ts', 0],
  ['lib/lojaIntegrada/produtos/envioManualLi.ts', 0],
  ['app/api/marketplace/loja-integrada/enviar-precos/resultados/route.ts', 0],
  ['lib/lojaIntegrada/preco/resultadosPrecoLi.ts', 0],
  ['app/api/marketplace/loja-integrada/conta/[id]/preco/atualizar/status/route.ts', 0],
  ['lib/lojaIntegrada/preco/situacaoPrecoLi.ts', 0],
  ['lib/lojaIntegrada/preco/andamentoPrecoLi.ts', 0],
];

/**
 * The listing routes (step 11), their cores and those cores' reads: no context load. Two start jobs,
 * one enqueue each; the card's only reads; the unlink deletes the ERP's own documents.
 */
const ROTAS_DO_ANUNCIO: readonly (readonly [string, number])[] = [
  ['app/api/marketplace/loja-integrada/publicar/route.ts', 0],
  ['lib/lojaIntegrada/anuncio/inicioEnviar.ts', 0],
  ['lib/lojaIntegrada/anuncio/inicioAnuncio.ts', 0],
  ['lib/lojaIntegrada/anuncio/entradaEnviar.ts', 0],
  ['app/api/marketplace/loja-integrada/anuncio-status/route.ts', 0],
  ['lib/lojaIntegrada/anuncio/statusManualAnuncio.ts', 0],
  ['lib/lojaIntegrada/anuncio/inicioStatus.ts', 0],
  ['lib/lojaIntegrada/anuncio/entradaStatus.ts', 0],
  ['app/api/marketplace/loja-integrada/conta/[id]/anuncio/[produtoId]/route.ts', 0],
  ['lib/lojaIntegrada/anuncio/cartaoAnuncio.ts', 0],
  ['app/api/marketplace/loja-integrada/desvincular/route.ts', 0],
  ['lib/lojaIntegrada/anuncio/desvincularAnuncio.ts', 0],
];

/** The call each of those routes delegates to. */
const NUCLEO_DA_ROTA_DE_ANUNCIO: Readonly<Record<string, string>> = {
  'app/api/marketplace/loja-integrada/publicar/route.ts': 'iniciarEnviarAnuncioLi(',
  'app/api/marketplace/loja-integrada/anuncio-status/route.ts': 'statusManualAnuncioLi(',
  'app/api/marketplace/loja-integrada/conta/[id]/anuncio/[produtoId]/route.ts':
    'lerCartaoAnuncioLi(',
  'app/api/marketplace/loja-integrada/desvincular/route.ts': 'desvincularAnuncioLi(',
};

/** The three conta routes, and how many validating calls and re-drives each may make. */
const ROTAS: readonly (readonly [string, number, number])[] = [
  ['app/api/marketplace/loja-integrada/conta/[id]/route.ts', 0, 0],
  ['app/api/marketplace/loja-integrada/conta/[id]/credencial/route.ts', 1, 1],
  ['app/api/marketplace/loja-integrada/conta/[id]/credencial/validade/route.ts', 1, 1],
];

/**
 * Every `timeoutSeconds` pinned in these YAML texts, plus every line that
 * mentions the key but cannot be read as one — fail closed, so
 * `timeoutSeconds: "900"` or a flow mapping is reported instead of silently
 * falling back to the default.
 */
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

function contar(texto: string, agulha: string): number {
  return texto.split(agulha).length - 1;
}

describe('the credential routes fit inside the backend ceiling', () => {
  it('reads the backend config (anti-vacuity)', () => {
    const { arquivos, ilegiveis } = configDoBackend();
    expect(arquivos).toContain('apphosting.yaml');
    // Fail CLOSED: a pin the parser cannot read must not silently fall back to 300 s.
    expect(ilegiveis).toEqual([]);
  });

  it('PRAZO_LI_MS.leitura + margin + the re-drive ≤ the smallest ceiling', () => {
    const { pinados } = configDoBackend();
    const tetoS = pinados.length > 0 ? Math.min(...pinados) : TETO_APP_HOSTING_PADRAO_S;
    expect(PRAZO_LI_MS.leitura).toBeGreaterThan(0);
    expect(CONCORRENCIA_REDRIVE_LI).toBeGreaterThan(1);
    expect(PRAZO_LI_MS.leitura + MARGEM_MS + REDRIVE_MS).toBeLessThanOrEqual(tetoS * 1000);
  });

  it('each route makes at most the one validating call and the one re-drive the budget counts', () => {
    for (const [rota, chamadas, redrives] of ROTAS) {
      const fonte = readFileSync(path.join(APP_DIR, rota), 'utf8');
      expect(contar(fonte, 'validarPersonalToken('), rota).toBe(chamadas);
      expect(contar(fonte, 'redriveAposSalvarTokenLi('), rota).toBe(redrives);
      // Never the unwrapped re-drive, which takes its own page size.
      expect(fonte, rota).not.toContain('redrivePedidosAdiadosDaConta(');
      // No other way out to Loja Integrada: no context client, no raw fetch.
      expect(fonte, rota).not.toMatch(/criarClienteLeituraLi|loadLojaIntegradaContext|fetch\(/);
    }
  });

  // No pin exists in this app's yaml today, so the parsing branch above never
  // runs on the real files — pin the parser on synthetic text instead.
  it('the reader parses a pin, ignores a comment, and fails closed on an unreadable one', () => {
    expect(pinsDeTimeout(['runConfig:\n  cpu: 1\n  timeoutSeconds: 60 # curto\n'])).toEqual({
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
    expect(PRAZO_LI_MS.leitura + MARGEM_MS).toBeGreaterThan(30 * 1000);
    // A 60 s pin fits the BOUNDED re-drive, and would not fit a serial one.
    expect(PRAZO_LI_MS.leitura + MARGEM_MS + REDRIVE_MS).toBeLessThanOrEqual(60 * 1000);
    const serialMs = (1 + LIMITE_REDRIVE_LI) * RODADA_FIRESTORE_MS;
    expect(PRAZO_LI_MS.leitura + MARGEM_MS + serialMs).toBeGreaterThan(60 * 1000);
  });
});

/**
 * The pedidos routes (step 15). The paid re-check makes ONE order-detail read through a context:
 * the pacer's wait (outside the call's deadline, `core/ritmo.ts`), then the call bounded by
 * `PRAZO_LI_MS.leitura`, plus a handful of Firestore reads (the pedido, the conta, the credential
 * twice, the mirror) and, on a 401, the park's few writes — all inside the margin. The label
 * routing makes no Loja Integrada call at all.
 */
describe('the pedidos routes fit inside the backend ceiling', () => {
  it('the pacer + PRAZO_LI_MS.leitura + margin ≤ the smallest ceiling', () => {
    const { pinados } = configDoBackend();
    const tetoS = pinados.length > 0 ? Math.min(...pinados) : TETO_APP_HOSTING_PADRAO_S;
    expect(RITMO_LEITURA_LI_MS).toBeGreaterThan(0);
    expect(RITMO_LEITURA_LI_MS + PRAZO_LI_MS.leitura + MARGEM_MS).toBeLessThanOrEqual(tetoS * 1000);
  });

  it('the paid re-check makes exactly ONE order-detail read, through ONE context; nothing else reaches Loja Integrada', () => {
    for (const [arquivo, leituras, contextos] of ROTAS_DE_PEDIDOS) {
      const fonte = readFileSync(path.join(APP_DIR, arquivo), 'utf8');
      expect(contar(fonte, 'buscarPedidoLi('), arquivo).toBe(leituras);
      expect(contar(fonte, 'loadLojaIntegradaContext('), arquivo).toBe(contextos);
      // No other way out: no raw fetch, no client of its own, no other package read.
      expect(fonte, arquivo).not.toMatch(
        /criarClienteLeituraLi|validarPersonalToken|listarHistoricoSituacaoLi|buscarProdutoPorIdExternoLi|paginarLi|\.get\(\s*\{\s*operacao|fetch\(/,
      );
    }
  });
});

/**
 * The catalogue routes (step 10). A list read is at most `MAX_PAGINAS_CATALOGO_LI` paced pages,
 * each the pacer's wait (outside the call's deadline, `core/ritmo.ts`) plus one call bounded by
 * `PRAZO_LI_MS.leitura`; a grade detail is one such page. The context's handful of Firestore reads
 * (the conta, the credential once per page) and, on a 401, the park's few writes sit inside the
 * margin. The shared load never takes the caller's signal, so a closed tab does not shorten it:
 * the whole worst case must fit the ceiling.
 */
describe('the catalogue routes fit inside the backend ceiling', () => {
  it('MAX_PAGINAS_CATALOGO_LI × (the pacer + PRAZO_LI_MS.leitura) + margin ≤ the smallest ceiling', () => {
    const { pinados } = configDoBackend();
    const tetoS = pinados.length > 0 ? Math.min(...pinados) : TETO_APP_HOSTING_PADRAO_S;
    expect(MAX_PAGINAS_CATALOGO_LI).toBeGreaterThan(1);
    const porPaginaMs = RITMO_LEITURA_LI_MS + PRAZO_LI_MS.leitura;
    expect(MAX_PAGINAS_CATALOGO_LI * porPaginaMs + MARGEM_MS).toBeLessThanOrEqual(tetoS * 1000);
    // Today's numbers: 10 × (2 s + 20 s) + 30 s = 250 s under the 300 s default.
    expect(MAX_PAGINAS_CATALOGO_LI * porPaginaMs + MARGEM_MS).toBe(250_000);
  });

  it('the route files read nothing; the core makes ONE context load and names each catalogue GET once; nothing else reaches Loja Integrada', () => {
    for (const [arquivo, contextos] of ROTAS_DO_CATALOGO) {
      const fonte = readFileSync(path.join(APP_DIR, arquivo), 'utf8');
      expect(contar(fonte, 'loadLojaIntegradaContext('), arquivo).toBe(contextos);
      for (const leitura of LEITURAS_DO_CATALOGO) {
        expect(contar(fonte, leitura), `${arquivo}: ${leitura}`).toBe(
          arquivo === NUCLEO_DO_CATALOGO ? 1 : 0,
        );
      }
      // No other way out: no raw fetch, no client of its own, no pager, no other package read.
      expect(fonte, arquivo).not.toMatch(
        /criarClienteLeituraLi|validarPersonalToken|paginarLi|buscarPedidoLi|listarHistoricoSituacaoLi|buscarProdutoPorIdExternoLi|\.get\(\s*\{\s*operacao|fetch\(/,
      );
    }
    // Every operator route must appear in exactly one route inventory.
    const pastaDasRotas = 'app/api/marketplace/loja-integrada';
    const naPasta = readdirSync(path.join(APP_DIR, pastaDasRotas), { recursive: true })
      .map((f) => `${pastaDasRotas}/${String(f).replaceAll('\\', '/')}`)
      .filter((f) => f.endsWith('/route.ts'));
    const inventariadas = [
      ...ROTAS_DO_CATALOGO.map(([a]) => a),
      ...ROTAS.map(([a]) => a),
      ...ROTAS_DA_IMPORTACAO.map(([a]) => a),
      ...ROTAS_DO_ESTOQUE.map(([a]) => a),
      ...ROTAS_DO_PRECO.map(([a]) => a),
      ...ROTAS_DE_PEDIDOS.map(([a]) => a),
      ...ROTAS_DO_PEDIDO_MANUAL,
      ...ROTAS_DO_ANUNCIO.map(([a]) => a),
    ].filter((a) => a.startsWith('app/'));
    expect(naPasta.sort()).toEqual(inventariadas.sort());
    expect(naPasta.length).toBeGreaterThan(20);
    // Anti-vacuity: each route delegates to the core, exactly once.
    for (const [arquivo] of ROTAS_DO_CATALOGO.filter(([a]) => a.startsWith('app/'))) {
      const fonte = readFileSync(path.join(APP_DIR, arquivo), 'utf8');
      expect(contar(fonte, 'lerCatalogoLi('), arquivo).toBe(1);
    }
  });
});

it('manual order import leaves Loja Integrada reads to the queue worker', () => {
  for (const arquivo of ROTAS_DO_PEDIDO_MANUAL) {
    const fonte = readFileSync(path.join(APP_DIR, arquivo), 'utf8');
    expect(contar(fonte, 'loadLojaIntegradaContext('), arquivo).toBe(0);
    expect(fonte, arquivo).not.toMatch(SAIDAS_PARA_A_LOJA);
  }
});

/**
 * The product import (step 9). Its ROUTES make no Loja Integrada call: the start loads the context
 * once (the read switch FIRST, then the conta and one credential read) and creates the job; the
 * status, cancel and report routes read and write only the job, and the tax-review list route reads
 * only the job and its list. So each fits the backend's ceiling with the margin alone.
 *
 * Its reads run in the reads queue's DISPATCH, held to a time budget (`importacao/orcamento.ts`):
 * a unit starts only while its worst case still ends inside `ORCAMENTO_DESPACHO_IMPORTACAO_LI_MS`,
 * and `CAUDA_DESPACHO_IMPORTACAO_LI_MS` covers the hand-off. A photo unit (`importacao/fotos.ts`)
 * is one CDN download and one upload the app races against its own deadline (the shared uploader
 * takes none); an original refused as too large is fetched again at 800x800 in a unit of its own. The queue's own arithmetic with that
 * co-tenant (`3 × (300 + 100) + 2 × 300 ≤ 1 800`) is pinned beside its options in
 * `functions/src/index.test.ts`.
 */
describe('the product import: its routes call nothing, its dispatch fits its budget', () => {
  it('the start core makes ONE context load; the route files and the lifecycle make none; no file names a package read', () => {
    for (const [arquivo, contextos] of ROTAS_DA_IMPORTACAO) {
      const fonte = readFileSync(path.join(APP_DIR, arquivo), 'utf8');
      expect(contar(fonte, 'loadLojaIntegradaContext('), arquivo).toBe(contextos);
      expect(fonte, arquivo).not.toMatch(SAIDAS_PARA_A_LOJA);
    }
    // Anti-vacuity: the start route delegates to the start core, the job routes to the lifecycle.
    const [inicio, ...dosJobs] = ROTAS_DA_IMPORTACAO.filter(([a]) => a.startsWith('app/'));
    expect(
      contar(readFileSync(path.join(APP_DIR, inicio?.[0] ?? ''), 'utf8'), 'iniciarImportacaoLi('),
    ).toBe(1);
    for (const [arquivo] of dosJobs) {
      expect(readFileSync(path.join(APP_DIR, arquivo), 'utf8'), arquivo).toMatch(
        /lerJobDaContaLi\(|cancelarImportacaoLi\(/,
      );
    }
    // The tax-review list route reads its list through the list's reader, once.
    const lista = dosJobs.find(([a]) => a.endsWith('/revisao/route.ts'));
    expect(
      contar(
        readFileSync(path.join(APP_DIR, lista?.[0] ?? ''), 'utf8'),
        'lerRevisaoFiscalDaImportacaoLi(',
      ),
    ).toBe(1);
  });

  it('the start fits the smallest ceiling with the margin alone (no call to wait for)', () => {
    const { pinados } = configDoBackend();
    const tetoS = pinados.length > 0 ? Math.min(...pinados) : TETO_APP_HOSTING_PADRAO_S;
    expect(MARGEM_MS).toBeLessThanOrEqual(tetoS * 1000);
  });

  it('a call unit = the pacer + the read deadline; a family with no call = 10 s', () => {
    expect(PIOR_CASO_UNIDADE_IMPORTACAO_LI_MS.chamada).toBe(
      RITMO_LEITURA_LI_MS + PRAZO_LI_MS.leitura,
    );
    expect(PIOR_CASO_UNIDADE_IMPORTACAO_LI_MS.familia).toBe(PIOR_CASO_FAMILIA_SEM_CHAMADA_LI_MS);
  });

  it('a photo unit = the pacer + the CDN deadline + the upload deadline = 52 s; the 800x800 refetch is a 52 s unit of its OWN', () => {
    expect(PRAZO_UPLOAD_LI_MS).toBe(30_000);
    expect(PIOR_CASO_UNIDADE_IMPORTACAO_LI_MS.foto).toBe(
      RITMO_LEITURA_LI_MS + PRAZO_CDN_LI_MS + PRAZO_UPLOAD_LI_MS,
    );
    expect(PIOR_CASO_UNIDADE_IMPORTACAO_LI_MS.foto).toBe(52_000);
    expect(PIOR_CASO_UNIDADE_IMPORTACAO_LI_MS.foto).toBeLessThanOrEqual(
      ORCAMENTO_DESPACHO_IMPORTACAO_LI_MS,
    );
    // The photo module asks for that row for every step, the reduced form's included.
    expect(unidadeDaFotoLi()).toBe('foto');
    // The original refused as too large and its 800x800 in ONE unit would be 74 s: no 70 s budget
    // could ever start it, so the refetch is checkpointed and budgeted as a unit of its own.
    const umaUnidadeSo = 2 * (RITMO_LEITURA_LI_MS + PRAZO_CDN_LI_MS) + PRAZO_UPLOAD_LI_MS;
    expect(umaUnidadeSo).toBe(74_000);
    expect(umaUnidadeSo).toBeGreaterThan(ORCAMENTO_DESPACHO_IMPORTACAO_LI_MS);
    // A photo unit plus the tail stays far inside the reads queue's 300 s function timeout.
    expect(PIOR_CASO_UNIDADE_IMPORTACAO_LI_MS.foto + CAUDA_DESPACHO_IMPORTACAO_LI_MS).toBeLessThan(
      300_000,
    );
  });

  it('every unit fits an empty budget, and budget + tail ≤ 100 s', () => {
    for (const custo of Object.values(PIOR_CASO_UNIDADE_IMPORTACAO_LI_MS)) {
      expect(custo).toBeLessThanOrEqual(ORCAMENTO_DESPACHO_IMPORTACAO_LI_MS);
    }
    expect(DURACAO_MAXIMA_DESPACHO_IMPORTACAO_LI_MS).toBe(
      ORCAMENTO_DESPACHO_IMPORTACAO_LI_MS + CAUDA_DESPACHO_IMPORTACAO_LI_MS,
    );
    expect(DURACAO_MAXIMA_DESPACHO_IMPORTACAO_LI_MS).toBeLessThanOrEqual(100_000);
    // Today's numbers: 70 s of units + a 30 s tail.
    expect([ORCAMENTO_DESPACHO_IMPORTACAO_LI_MS, CAUDA_DESPACHO_IMPORTACAO_LI_MS]).toEqual([
      70_000, 30_000,
    ]);
  });
});

/**
 * The operator's stock routes (step 12, PR 12-h). Neither calls Loja Integrada: the push makes
 * Firestore reads and Cloud Tasks enqueues in bounded rounds, the reconcile two reads and ONE
 * enqueue. So each fits the ceiling with its rounds and the margin — the push's worst case is the
 * conta read, the selection's ONE getAll, one expansion round per {@link
 * CONCORRENCIA_ENVIO_MANUAL_ESTOQUE_LI} selected roots, the listing rounds, the slot's reservation
 * (at most {@link MAX_TENTATIVAS_SLOT_ESTOQUE_LI} writes, one read before each and one after the
 * last loss) and the enqueue rounds.
 */
describe('the stock routes: they call nothing, and fit the ceiling with their rounds', () => {
  it('no context load and no way out to Loja Integrada in any route or core file', () => {
    for (const [arquivo, contextos] of ROTAS_DO_ESTOQUE) {
      const fonte = readFileSync(path.join(APP_DIR, arquivo), 'utf8');
      expect(contar(fonte, 'loadLojaIntegradaContext('), arquivo).toBe(contextos);
      expect(fonte, arquivo).not.toMatch(SAIDAS_PARA_A_LOJA);
    }
    // Anti-vacuity: each route delegates to its core, exactly once.
    const [envio, reconcile] = ROTAS_DO_ESTOQUE;
    expect(
      contar(readFileSync(path.join(APP_DIR, envio?.[0] ?? ''), 'utf8'), 'enviarEstoqueManualLi('),
    ).toBe(1);
    expect(
      contar(
        readFileSync(path.join(APP_DIR, reconcile?.[0] ?? ''), 'utf8'),
        'iniciarReconcileManualLi(',
      ),
    ).toBe(1);
  });

  it('the push’s worst case — conta + getAll + the expansion rounds + 2 × the target rounds + the slot’s reservation — plus margin ≤ the smallest ceiling, and the web’s 60 s', () => {
    const { pinados } = configDoBackend();
    const tetoS = pinados.length > 0 ? Math.min(...pinados) : TETO_APP_HOSTING_PADRAO_S;
    const rodadas =
      2 +
      Math.ceil(MAX_PRODUTOS_ENVIO_ESTOQUE_LI / CONCORRENCIA_ENVIO_MANUAL_ESTOQUE_LI) +
      2 * Math.ceil(MAX_ALVOS_ENVIO_ESTOQUE_LI / CONCORRENCIA_ENVIO_MANUAL_ESTOQUE_LI) +
      (2 * MAX_TENTATIVAS_SLOT_ESTOQUE_LI + 1);
    expect(rodadas * RODADA_FIRESTORE_MS + MARGEM_MS).toBeLessThanOrEqual(tetoS * 1000);
    // Today's numbers: (2 + 10 + 2 × 5 + 7) rounds × 250 ms + 30 s = 37.25 s, inside the browser's
    // own 60 s (`PRAZO_ENVIO_ESTOQUE_LI_MS`, `apps/web/lib/loja-integrada/client.ts`).
    expect(rodadas * RODADA_FIRESTORE_MS + MARGEM_MS).toBe(37_250);
    expect(rodadas * RODADA_FIRESTORE_MS + MARGEM_MS).toBeLessThan(60_000);
  });
});

/**
 * The operator's price routes (step 13, PR 13-g): as the stock ones, they call nothing outside the
 * ERP. The push's rounds are the stock push's, from the price's own constants; "Atualizar preços"
 * makes at most five: the conta, the lease, the slot, one getAll of aviso rows, ONE enqueue.
 */
describe('the price routes: they call nothing, and fit the ceiling with their rounds', () => {
  const tetoMs = () => {
    const { pinados } = configDoBackend();
    return (pinados.length > 0 ? Math.min(...pinados) : TETO_APP_HOSTING_PADRAO_S) * 1000;
  };

  it('no context load and no way out to Loja Integrada in any route, core or engine file', () => {
    for (const [arquivo, contextos] of ROTAS_DO_PRECO) {
      const fonte = readFileSync(path.join(APP_DIR, arquivo), 'utf8');
      expect(contar(fonte, 'loadLojaIntegradaContext('), arquivo).toBe(contextos);
      expect(fonte, arquivo).not.toMatch(SAIDAS_PARA_A_LOJA);
    }
    // Anti-vacuity: each route delegates to its core, exactly once.
    const [envio, atualizar] = ROTAS_DO_PRECO;
    for (const [rota, nucleo] of [
      [envio, 'enviarPrecoManualLi('],
      [atualizar, 'iniciarAtualizacaoPrecoLi('],
    ] as const) {
      expect(contar(readFileSync(path.join(APP_DIR, rota?.[0] ?? ''), 'utf8'), nucleo)).toBe(1);
    }
  });

  it('"Atualizar preços"’s worst case — conta, lease, slot, the aviso rows, the enqueue — plus margin ≤ the smallest ceiling', () => {
    const rodadas = 5;
    expect(rodadas * RODADA_FIRESTORE_MS + MARGEM_MS).toBeLessThanOrEqual(tetoMs());
    // Today's numbers: 5 rounds × 250 ms + 30 s = 31.25 s.
    expect(rodadas * RODADA_FIRESTORE_MS + MARGEM_MS).toBe(31_250);
  });

  it('the push’s worst case — conta + getAll + the expansion rounds + 2 × the target rounds — plus margin ≤ the smallest ceiling', () => {
    const rodadas =
      2 +
      Math.ceil(MAX_PRODUTOS_ENVIO_PRECO_LI / CONCORRENCIA_ENVIO_MANUAL_PRECO_LI) +
      2 * Math.ceil(MAX_ALVOS_ENVIO_PRECO_LI / CONCORRENCIA_ENVIO_MANUAL_PRECO_LI);
    expect(rodadas * RODADA_FIRESTORE_MS + MARGEM_MS).toBeLessThanOrEqual(tetoMs());
    // Today's numbers: (2 + 10 + 2 × 2) rounds × 250 ms + 30 s = 34 s.
    expect(rodadas * RODADA_FIRESTORE_MS + MARGEM_MS).toBe(34_000);
  });
});

/**
 * The listing routes (step 11): they call nothing outside the ERP. The Enviar's worst
 * case is the largest family it takes, whose variations are read one after another: the links of
 * each, its store id's other owner, and that owner's name (`publicar/route.test.ts` measures those
 * three). A pause's or a resume's is the most products one request takes, each a variation of a main
 * product whose store id another product names (`statusManualAnuncio.test.ts` measures its reads).
 * The card's is the largest family too, its variations' links read a few at a time
 * (`cartaoAnuncio.test.ts` measures its reads). An unlink's is a family as large as the most
 * variations one request names, with one link each (`desvincular/route.test.ts` measures its reads
 * and writes); a whole family has no limit, and one cut halfway is finished by the same request.
 */
describe('the listing routes: they call nothing, and fit the ceiling with their rounds', () => {
  const tetoMs = () => {
    const { pinados } = configDoBackend();
    return (pinados.length > 0 ? Math.min(...pinados) : TETO_APP_HOSTING_PADRAO_S) * 1000;
  };
  // A lost start write is read again; a lost stamp is read by its write, then by its caller.
  const daEscrita = MAX_TENTATIVAS_INICIO_LI * 2 + 1 + MAX_TENTATIVAS_INICIO_LI * 3;

  it('no context load and no way out to Loja Integrada in any route, core or read file', () => {
    for (const [arquivo, contextos] of ROTAS_DO_ANUNCIO) {
      const fonte = readFileSync(path.join(APP_DIR, arquivo), 'utf8');
      expect(contar(fonte, 'loadLojaIntegradaContext('), arquivo).toBe(contextos);
      expect(fonte, arquivo).not.toMatch(SAIDAS_PARA_A_LOJA);
    }
    // Anti-vacuity: each route delegates to its core, exactly once.
    for (const [rota] of ROTAS_DO_ANUNCIO.filter(([a]) => a.startsWith('app/'))) {
      const nucleo = NUCLEO_DA_ROTA_DE_ANUNCIO[rota];
      expect(nucleo, rota).toBeDefined();
      expect(contar(readFileSync(path.join(APP_DIR, rota), 'utf8'), nucleo ?? ''), rota).toBe(1);
    }
  });

  it('the Enviar’s worst case — the reads, the lost start writes, the enqueue and the lost stamps — plus margin ≤ the smallest ceiling', () => {
    // The route's conta, the listing document, the root's links, the pre-flight's conta, the root,
    // its store id's other owner and that owner's name, the variations.
    const daRaiz = 8;
    const dasVariacoes = 3 * (MAX_VARIACOES_LI + 2);
    // One wave per level of kits inside kits, one of the last components' parents, one of labels.
    const dosKits = PROFUNDIDADE_MAX_KIT + 2;
    const daDescricao = 3; // The grupos, the description, the size chart.
    const rodadas = daRaiz + dasVariacoes + dosKits + daDescricao + daEscrita;
    expect(rodadas * RODADA_FIRESTORE_MS + MARGEM_MS).toBeLessThanOrEqual(tetoMs());
    // Today's numbers: (8 + 156 + 5 + 3 + 16) rounds × 250 ms + 30 s = 77 s.
    expect(rodadas * RODADA_FIRESTORE_MS + MARGEM_MS).toBe(77_000);
  });

  it('a pause’s or a resume’s worst case — the selection, then each wave of starts — plus margin ≤ the smallest ceiling', () => {
    // The route's conta, the selection, the main products nobody clicked.
    const daSelecao = 3;
    // The conta, the clicked produto, its main product, the links, the store id's other owner and
    // that owner's name, the listing document.
    const doInicio = 7 + daEscrita;
    const ondas = Math.ceil(MAX_PRODUTOS_ANUNCIO_STATUS_LI / CONCORRENCIA_ANUNCIO_STATUS_LI);
    const rodadas = daSelecao + ondas * doInicio;
    expect(rodadas * RODADA_FIRESTORE_MS + MARGEM_MS).toBeLessThanOrEqual(tetoMs());
    // Today's numbers: (3 + 5 × (7 + 16)) rounds × 250 ms + 30 s = 59.5 s.
    expect(rodadas * RODADA_FIRESTORE_MS + MARGEM_MS).toBe(59_500);
  });

  it('the card’s worst case — the family, then each wave of links — plus margin ≤ the smallest ceiling', () => {
    // The conta, the document and the main product together; then the variations.
    const daFamilia = 2;
    // Beside the waves: the main product's own links, the description, the size chart.
    const dosVinculos = Math.ceil((MAX_VARIACOES_LI + 2) / CONCORRENCIA_VINCULOS_CARTAO_LI);
    const rodadas = daFamilia + dosVinculos;
    expect(rodadas * RODADA_FIRESTORE_MS + MARGEM_MS).toBeLessThanOrEqual(tetoMs());
    // Today's numbers: (2 + 6) rounds × 250 ms + 30 s = 32 s.
    expect(rodadas * RODADA_FIRESTORE_MS + MARGEM_MS).toBe(32_000);
  });

  it('an unlink’s worst case — the family, every write losing until its last attempt, the alerts — plus margin ≤ the smallest ceiling', () => {
    const ondas = Math.ceil(MAX_VARIACOES_DESVINCULAR_LI / CONCORRENCIA_DESVINCULAR_LI);
    // A write that loses is followed by the read that decides it again.
    const daEscritaPerdida = MAX_TENTATIVAS_INICIO_LI * 2;
    // The conta, the main product, its variations; then every produto's links, the main one's last.
    const daFamilia = 3 + ondas + 1;
    const daFicha = 1 + daEscritaPerdida;
    const dosVinculos = (ondas + 1) * daEscritaPerdida;
    // Each of the two alerts: is it open, then up to 3 tries of a read and a write.
    const dosAvisos = 2 * (1 + 3 * 2);
    const rodadas = daFamilia + daFicha + dosVinculos + dosAvisos;
    expect(rodadas * RODADA_FIRESTORE_MS + MARGEM_MS).toBeLessThanOrEqual(tetoMs());
    // Today's numbers: (24 + 7 + 126 + 14) rounds × 250 ms + 30 s = 72.75 s.
    expect(rodadas * RODADA_FIRESTORE_MS + MARGEM_MS).toBe(72_750);
  });
});
