/**
 * The pure half of `capturar:auditoria-devolucao`:
 *
 *  - §1 the parser, near-misses included;
 *  - §2 the path guards (the replay's, imported) and the exclusive folder;
 *  - §3 the network guard over the audit's FOUR paths — and the default list,
 *    which stays `capturar:pedido`'s two;
 *  - §4 the file names: unique, deterministic, status-suffixed;
 *  - §5 THE RUN: the real reader and the real builder over a stubbed fetch —
 *    which requests went out, the bytes saved, `veredito.json` equal to the
 *    builder's own answer, a permission refusal saved as data, a guard refusal
 *    and a lost response reported, the real filesystem never overwritten;
 *  - §6 THE PROPERTY: no printed line carries a credential, a URL, a
 *    `return_sn`, a buyer value or another order's `order_sn`;
 *  - §7 the source pins (`scripts/` is outside vitest's include).
 *
 * ⚠️ MOCK fixtures only: every credential (partner 1000001, shop 987654), every
 * order_sn, return_sn, name and amount below is invented. Nothing reaches a
 * network: each `fetch` is a stub. §5's one real-filesystem test writes only
 * inside a fresh OS temp directory, and removes it.
 */
import nodePath from 'node:path';
import nodeOs from 'node:os';
import {
  closeSync,
  existsSync,
  linkSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  SHOPEE_GET_ESCROW_DETAIL_PATH,
  SHOPEE_GET_METRIC_SOURCE_DETAIL_PATH,
  SHOPEE_GET_ORDER_DETAIL_PATH,
  SHOPEE_GET_RETURN_DETAIL_PATH,
  SHOPEE_METRICA_CONTA,
  SHOPEE_ERROR_KIND,
  SHOPEE_PROD_API_HOST,
  SHOPEE_RETURNS_ERROR_ALIASES,
  SHOPEE_SANDBOX_API_HOST,
  ShopeeApiError,
  ShopeeConfigError,
  ShopeeHttpError,
  ShopeeNetworkError,
  ShopeeRateLimitError,
  ShopeeReauthRequiredError,
  ShopeeSchemaError,
  lerPaginaDeMetrica,
  shopeeEscrowDetailPayloadSchema,
  shopeeMetricSourceDetailPayloadSchema,
  shopeeReturnDetailBodySchema,
  type PedidoDeMetrica,
} from '@delfrance/integrations-shopee';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO,
} from '@delfrance/schemas';

import {
  CAMINHOS_DA_CAPTURA,
  RequisicaoBloqueadaNaCapturaError,
  VARIAVEIS_DA_CAPTURA,
  criarClienteDaCaptura,
  descreverErroCaptura,
  ehErroDeParada,
  gravarSemSobrescrever,
  metodoDaRequisicao,
  requisicaoPermitidaNaCaptura,
  urlDaRequisicao,
  type CredenciaisDaCaptura,
  type OperacoesDeGravacao,
  type ResultadoDaGravacao,
  type TipoDoCaminho,
} from '../pedidos/capturarPedidoCli';
import { SHOPEE_ORDER_STATUS } from '../pedidos/orderStatusMaps';
import {
  METRICAS_AUDITADAS,
  RESPONSABILIDADE_FRETE_DEVOLUCAO,
  montarResultadoAuditoriaShopee,
} from './auditoria';
import {
  ARQUIVO_DO_VEREDITO,
  ArgumentoInvalidoError,
  ArquivoRecusadoError,
  CAMINHOS_DA_AUDITORIA,
  MARCADOR_DA_CAPTURA,
  USO_CAPTURAR_AUDITORIA,
  alvoDaCaptura,
  criarFetchEspelhoDaAuditoria,
  criarFetchGuardado,
  criarPastaDaCaptura,
  descreverErroCapturaAuditoria,
  ehParadaDaAuditoria,
  executarCapturaAuditoria,
  exigirCaminhosDaCapturaAuditoria,
  montarSaidaDaCapturaAuditoria,
  nomeDoArquivo,
  parseArgsCapturarAuditoria,
  resumoDoErro,
  type EntradaDaCapturaAuditoria,
} from './capturarAuditoriaCli';
import { STATUS_DEVOLUCAO_SHOPEE } from './devolucaoMapping';
import { MAX_DEVOLUCOES_POR_AUDITORIA } from './leitorAuditoria';

/* -------------------------------------------------------------------------- */
/*                                  vectors                                    */
/* -------------------------------------------------------------------------- */

const NOW_MS = 1_796_083_200_000;
/** 2026-12-01T00:00:00Z, µs. */
const AGORA_US = NOW_MS * 1000;
const CRIADA_RECENTE_S = NOW_MS / 1000 - 5 * 86_400;

const CREDENCIAIS: CredenciaisDaCaptura = {
  partnerId: 1000001,
  partnerKey: 'chave-de-teste-da-auditoria-k3m8',
  shopId: 987654,
  accessToken: 'token-de-teste-da-auditoria-z5p1',
};

const ORDER_SN = '261101TESTE0001';
/** Typed on the command line. */
const RETURN_SN = '2611010000000001';
/** Listed by the escrow only. */
const RETURN_SN_DO_ESCROW = '2611010000000002';
/** Rows of OTHER orders on a metric page — private data the report must never print. */
const OUTRAS_ORDENS = Array.from(
  { length: 100 },
  (_, i) => `261101OUTRA${String(i).padStart(4, '0')}`,
);

/** Invented buyer values, planted in the bodies. */
const NOME_COMPRADOR = 'Fulana Exemplo da Silva';
const USUARIO_COMPRADOR = 'fulana.exemplo.compradora';
const MENSAGEM_DA_SHOPEE = 'access_token=token-ecoado-pela-shopee no permission to current api';

const SAIDA = '/fora/capturas/devolucao-1';

const GRAVADO: ResultadoDaGravacao = { salvo: true, codigo: null, parcialRestante: null };

function envelope(response: unknown): string {
  return JSON.stringify({ request_id: 'req-fixture', error: '', message: '', response });
}

function erroTexto(codigo: string, message: string = MENSAGEM_DA_SHOPEE): string {
  return JSON.stringify({ request_id: 'req-fixture', error: codigo, message });
}

/** A refusal sentence that is NOT one of the reader's permission sentences. */
const MENSAGEM_DE_TOKEN = `Invalid access_token ${CREDENCIAIS.accessToken} for ${NOME_COMPRADOR}.`;

const ESCROW = {
  order_sn: ORDER_SN,
  buyer_user_name: USUARIO_COMPRADOR,
  return_order_sn_list: [RETURN_SN_DO_ESCROW],
  order_income: {
    reverse_shipping_fee: -20,
    rsf_seller_protection_fee_claim_amount: 0,
    order_adjustment: [{ amount: -5.5, adjustment_reason: 'Return Handling Fee deduction' }],
  },
};
const ESCROW_TEXTO = envelope(ESCROW);
const PEDIDO_TEXTO = envelope({
  order_list: [{ order_sn: ORDER_SN, order_status: SHOPEE_ORDER_STATUS.completed }],
});

function devolucao(returnSn: string): Record<string, unknown> {
  return {
    return_sn: returnSn,
    order_sn: ORDER_SN,
    status: STATUS_DEVOLUCAO_SHOPEE.closed,
    update_time: CRIADA_RECENTE_S,
    create_time: CRIADA_RECENTE_S,
    shipping_fee_responsibility: RESPONSABILIDADE_FRETE_DEVOLUCAO.vendedor,
    user: { username: USUARIO_COMPRADOR, email: 'fulana@example.com' },
    text_reason: `${NOME_COMPRADOR} não gostou`,
  };
}

/** Metric 43 spans TWO pages (100 + 1 rows); the second lists the order. */
function paginaDeMetrica(metricId: number, pageNo: number): Record<string, unknown> {
  if (metricId === SHOPEE_METRICA_CONTA.devolucaoReembolso) {
    const ordens = pageNo === 1 ? OUTRAS_ORDENS : [ORDER_SN];
    return {
      metric_id: metricId,
      total_count: OUTRAS_ORDENS.length + 1,
      return_refund_order_list: ordens.map((order_sn) => ({ order_sn })),
    };
  }
  return { metric_id: metricId, total_count: 0, return_refund_order_list: [] };
}

/* ------------------------------- the stub -------------------------------- */

interface Corpo {
  readonly texto: string;
  readonly status?: number;
}

type Rota = (url: URL) => Corpo | undefined;

interface Gravada {
  readonly metodo: string;
  readonly url: URL;
}

/** The happy shop: every read answers. */
const ROTA_FELIZ: Rota = (url) => {
  switch (url.pathname) {
    case SHOPEE_GET_ESCROW_DETAIL_PATH:
      return { texto: ESCROW_TEXTO };
    case SHOPEE_GET_ORDER_DETAIL_PATH:
      return { texto: PEDIDO_TEXTO };
    case SHOPEE_GET_RETURN_DETAIL_PATH:
      return { texto: envelope(devolucao(url.searchParams.get('return_sn') ?? '')) };
    case SHOPEE_GET_METRIC_SOURCE_DETAIL_PATH:
      return {
        texto: envelope(
          paginaDeMetrica(
            Number(url.searchParams.get('metric_id')),
            Number(url.searchParams.get('page_no')),
          ),
        ),
      };
    default:
      return undefined;
  }
};

function stubDeShopee(rota: Rota): {
  readonly fetch: typeof globalThis.fetch;
  readonly gravadas: Gravada[];
} {
  const gravadas: Gravada[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(urlDaRequisicao(input));
    gravadas.push({ metodo: metodoDaRequisicao(input, init), url });
    const c = rota(url);
    if (c === undefined) return Promise.reject(new TypeError('o stub não tem esta rota'));
    return Promise.resolve(
      new Response(c.texto, {
        status: c.status ?? 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  };
  return { fetch, gravadas };
}

async function capturar(
  rota: Rota = ROTA_FELIZ,
  opcoes: {
    readonly returnSns?: readonly string[];
    readonly caminhos?: readonly string[];
    readonly gravar?: EntradaDaCapturaAuditoria['gravar'];
  } = {},
) {
  const stub = stubDeShopee(rota);
  // The script's stack: the guard under the tee, the real client over the tee.
  const guardado = criarFetchGuardado(stub.fetch, opcoes.caminhos ?? CAMINHOS_DA_AUDITORIA);
  const espelho = criarFetchEspelhoDaAuditoria(guardado);
  const client = criarClienteDaCaptura(CREDENCIAIS, espelho.fetch, { now: () => NOW_MS });
  const arquivos = new Map<string, string>();
  const resultado = await executarCapturaAuditoria({
    client,
    requisicoes: espelho.requisicoes,
    orderSn: ORDER_SN,
    returnSns: opcoes.returnSns ?? [RETURN_SN],
    agoraUs: AGORA_US,
    gravar:
      opcoes.gravar ??
      ((nome, texto) => {
        arquivos.set(nome, texto);
        return GRAVADO;
      }),
  });
  const saida = montarSaidaDaCapturaAuditoria(resultado, { saida: SAIDA });
  return { stub, resultado, arquivos, saida, texto: saida.linhas.join('\n') };
}

/** A request as `<path-tail> <discriminating params>` — no signature, no token. */
function resumoDaGravada(g: Gravada): string {
  const q = g.url.searchParams;
  const partes = [
    g.metodo,
    g.url.pathname,
    ...['order_sn', 'order_sn_list', 'return_sn', 'metric_id', 'page_no', 'page_size']
      .filter((k) => q.has(k))
      .map((k) => `${k}=${q.get(k) ?? ''}`),
  ];
  return partes.join(' ');
}

/** What the real builder says over the stub's bodies — parsed by the package's own schemas. */
function vereditoEsperado() {
  const metricas = METRICAS_AUDITADAS.map((metricId) => {
    const paginas = metricId === SHOPEE_METRICA_CONTA.devolucaoReembolso ? [1, 2] : [1];
    const pedidos: PedidoDeMetrica[] = paginas.flatMap(
      (p) =>
        lerPaginaDeMetrica(
          shopeeMetricSourceDetailPayloadSchema.parse(paginaDeMetrica(metricId, p)),
        ).pedidos,
    );
    return {
      metricId,
      leitura: {
        ok: true as const,
        valor: { pedidos, completa: true, linhasIlegiveis: 0, totalConhecido: true },
      },
    };
  });
  return montarResultadoAuditoriaShopee({
    orderSn: ORDER_SN,
    agoraUs: AGORA_US,
    escrow: { ok: true, valor: shopeeEscrowDetailPayloadSchema.parse(ESCROW) },
    statusPedido: { ok: true, valor: SHOPEE_ORDER_STATUS.completed },
    // Ignored while a return is read (it is only the no-return clock).
    atualizacaoPedidoUs: null,
    devolucoes: [RETURN_SN, RETURN_SN_DO_ESCROW].map((returnSn) => ({
      returnSn,
      detalhe: {
        ok: true as const,
        valor: shopeeReturnDetailBodySchema.parse(devolucao(returnSn)),
      },
    })),
    metricas,
  });
}

/* ========================================================================== */
/*  1 · the parser                                                            */
/* ========================================================================== */

describe('§1 parseArgsCapturarAuditoria', () => {
  const validos = ['--order-sn', ORDER_SN, '--pasta', '/fora/capturas', '--nome', 'devolucao-1'];

  it('os três obrigatórios, e --return-sn repetível ⇒ capturar', () => {
    expect(parseArgsCapturarAuditoria(validos)).toEqual({
      kind: 'capturar',
      args: { orderSn: ORDER_SN, returnSns: [], pasta: '/fora/capturas', nome: 'devolucao-1' },
    });
    expect(
      parseArgsCapturarAuditoria([
        ...validos,
        '--return-sn',
        RETURN_SN,
        `--return-sn= ${RETURN_SN_DO_ESCROW} `,
      ]),
    ).toEqual({
      kind: 'capturar',
      args: {
        orderSn: ORDER_SN,
        returnSns: [RETURN_SN, RETURN_SN_DO_ESCROW],
        pasta: '/fora/capturas',
        nome: 'devolucao-1',
      },
    });
  });

  it('--help / -h vencem antes de qualquer validação', () => {
    expect(parseArgsCapturarAuditoria(['--help'])).toEqual({ kind: 'ajuda' });
    expect(parseArgsCapturarAuditoria(['--order-sn', 'minusculo', '-h'])).toEqual({
      kind: 'ajuda',
    });
  });

  it('falta um obrigatório ⇒ recusa nomeando a flag', () => {
    expect(() => parseArgsCapturarAuditoria(validos.slice(2))).toThrow(
      /--order-sn <sn> é obrigatório/,
    );
    expect(() => parseArgsCapturarAuditoria([...validos.slice(0, 2), ...validos.slice(4)])).toThrow(
      /--pasta <pasta> é obrigatório/,
    );
    expect(() => parseArgsCapturarAuditoria(validos.slice(0, 4))).toThrow(
      /--nome <rótulo> é obrigatório/,
    );
    expect(() => parseArgsCapturarAuditoria([...validos, '--return-sn'])).toThrow(
      /--return-sn exige um valor/,
    );
  });

  it('malformados ⇒ recusa SEM repetir o valor', () => {
    const casos: [string[], RegExp][] = [
      [['--order-sn', '261101teste0001', ...validos.slice(2)], /MAIÚSCULAS e dígitos/],
      [['--order-sn', 'ABC12', ...validos.slice(2)], /MAIÚSCULAS e dígitos/],
      [[...validos.slice(0, 4), '--nome', 'a/b'], /--nome tem de ser só letras minúsculas/],
      [[...validos, '--return-sn', '2611-0001'], /--return-sn tem de ser só letras e dígitos/],
      [[...validos, '--return-sn', 'x'.repeat(65)], /--return-sn tem de ser só letras/],
    ];
    for (const [argv, re] of casos) {
      let mensagem = '';
      try {
        parseArgsCapturarAuditoria(argv);
      } catch (err) {
        if (!(err instanceof ArgumentoInvalidoError)) throw err;
        mensagem = err.message;
      }
      expect(mensagem, argv.join(' ')).toMatch(re);
      for (const valor of ['261101teste0001', 'ABC12', 'a/b', '2611-0001']) {
        expect(mensagem, argv.join(' ')).not.toContain(valor);
      }
    }
  });

  it('--return-sn repetido com o MESMO valor, ou além do teto ⇒ recusa', () => {
    expect(() =>
      parseArgsCapturarAuditoria([...validos, '--return-sn', RETURN_SN, '--return-sn', RETURN_SN]),
    ).toThrow(/--return-sn informado duas vezes/);
    const muitos = Array.from({ length: MAX_DEVOLUCOES_POR_AUDITORIA + 1 }, (_, i) => [
      '--return-sn',
      `26110100000${String(i).padStart(5, '0')}`,
    ]).flat();
    expect(() => parseArgsCapturarAuditoria([...validos, ...muitos])).toThrow(
      /no máximo 20 devoluções/,
    );
    // QUASE-ERRO: exactly the cap passes.
    const noTeto = muitos.slice(0, MAX_DEVOLUCOES_POR_AUDITORIA * 2);
    const c = parseArgsCapturarAuditoria([...validos, ...noTeto]);
    expect(c.kind === 'capturar' ? c.args.returnSns : []).toHaveLength(
      MAX_DEVOLUCOES_POR_AUDITORIA,
    );
  });

  it('opção desconhecida, duplicada, solta ou o separador -- ⇒ recusa', () => {
    expect(() => parseArgsCapturarAuditoria([...validos, '--live'])).toThrow(
      /Opção desconhecida: --live/,
    );
    expect(() => parseArgsCapturarAuditoria([...validos, '--returnSn=1'])).toThrow(
      /Opção desconhecida: --returnSn=…/,
    );
    expect(() => parseArgsCapturarAuditoria([...validos, '--nome', 'b'])).toThrow(
      /--nome informado duas vezes/,
    );
    expect(() => parseArgsCapturarAuditoria(['--', ...validos])).toThrow(/Separador "--"/);
    const solto = 'token-colado-no-lugar-errado';
    let mensagem = '';
    try {
      parseArgsCapturarAuditoria([...validos, solto]);
    } catch (err) {
      if (!(err instanceof ArgumentoInvalidoError)) throw err;
      mensagem = err.message;
    }
    expect(mensagem).toMatch(/Argumento solto/);
    expect(mensagem).not.toContain(solto);
  });

  it('a ajuda nomeia as quatro variáveis e as flags, sem o separador --', () => {
    for (const v of Object.values(VARIAVEIS_DA_CAPTURA))
      expect(USO_CAPTURAR_AUDITORIA).toContain(v);
    for (const f of ['--order-sn', '--pasta', '--nome', '--return-sn']) {
      expect(USO_CAPTURAR_AUDITORIA).toContain(f);
    }
    expect(USO_CAPTURAR_AUDITORIA).not.toMatch(/capturar:auditoria-devolucao --(?!\w)/);
    expect(descreverErroCapturaAuditoria(new ArgumentoInvalidoError('x'))).toEqual([
      '❌ x',
      '',
      USO_CAPTURAR_AUDITORIA,
    ]);
  });
});

/* ========================================================================== */
/*  2 · the path guards                                                       */
/* ========================================================================== */

describe('§2 exigirCaminhosDaCapturaAuditoria e criarPastaDaCaptura', () => {
  const posix = (
    existentes: string[],
    tipos: Record<string, TipoDoCaminho> = {},
    realpath?: Record<string, string>,
  ) => ({
    existe: (p: string) => existentes.includes(p) || tipos[p] !== undefined,
    tipo: (p: string): TipoDoCaminho => tipos[p] ?? 'ausente',
    caminhos: nodePath.posix,
    ...(realpath === undefined ? {} : { realpath: (p: string) => realpath[p] ?? p }),
  });

  it('pasta fora do checkout, existente, subpasta nova ⇒ os dois caminhos', () => {
    const fs = posix(['/home/u/next_erp/.git'], { '/home/u/capturas': 'diretorio' });
    expect(
      exigirCaminhosDaCapturaAuditoria({ pasta: '/home/u/capturas/', nome: 'devolucao-1' }, fs),
    ).toEqual({ pasta: '/home/u/capturas', saida: '/home/u/capturas/devolucao-1' });
  });

  it('a subpasta <nome> já existe (pasta OU arquivo) ⇒ recusa: nunca escreve numa existente', () => {
    for (const tipo of ['diretorio', 'outro'] as const) {
      const fs = posix([], { '/fora/c': 'diretorio', '/fora/c/a': tipo });
      expect(() => exigirCaminhosDaCapturaAuditoria({ pasta: '/fora/c', nome: 'a' }, fs)).toThrow(
        /<pasta>\/<nome> já existe/,
      );
    }
    // QUASE-ERRO: another label's folder does not block this one.
    const fs = posix([], { '/fora/c': 'diretorio', '/fora/c/b': 'diretorio' });
    expect(exigirCaminhosDaCapturaAuditoria({ pasta: '/fora/c', nome: 'a' }, fs).saida).toBe(
      '/fora/c/a',
    );
  });

  it('dentro de um checkout, ou por uma junção para dentro de um ⇒ recusa', () => {
    const dentro = posix(['/home/u/next_erp/.claude/worktrees/w/.git'], {
      '/home/u/next_erp/.claude/worktrees/w/cap': 'diretorio',
    });
    expect(() =>
      exigirCaminhosDaCapturaAuditoria(
        { pasta: '/home/u/next_erp/.claude/worktrees/w/cap', nome: 'a' },
        dentro,
      ),
    ).toThrow(/--pasta aponta para dentro de um checkout/);
    const juncao = posix(
      ['/home/u/next_erp/.git'],
      { '/fora/link': 'diretorio' },
      { '/fora/link': '/home/u/next_erp/cap' },
    );
    expect(() =>
      exigirCaminhosDaCapturaAuditoria({ pasta: '/fora/link', nome: 'a' }, juncao),
    ).toThrow(/através de um link ou junção/);
    // QUASE-ERRO of the prefix: next_erp-capturas is not inside next_erp.
    const vizinha = posix(['/home/u/next_erp/.git'], { '/home/u/next_erp-capturas': 'diretorio' });
    expect(
      exigirCaminhosDaCapturaAuditoria({ pasta: '/home/u/next_erp-capturas', nome: 'a' }, vizinha)
        .saida,
    ).toBe('/home/u/next_erp-capturas/a');
  });

  it('relativa, inexistente ou um arquivo ⇒ recusa', () => {
    expect(() =>
      exigirCaminhosDaCapturaAuditoria({ pasta: 'capturas', nome: 'a' }, posix([])),
    ).toThrow(/--pasta precisa de um caminho ABSOLUTO/);
    expect(() =>
      exigirCaminhosDaCapturaAuditoria({ pasta: '/fora/nada', nome: 'a' }, posix([])),
    ).toThrow(/--pasta não existe/);
    expect(() =>
      exigirCaminhosDaCapturaAuditoria(
        { pasta: '/fora/a.txt', nome: 'a' },
        posix([], { '/fora/a.txt': 'outro' }),
      ),
    ).toThrow(/--pasta não é uma pasta/);
  });

  it('Windows: a caixa da letra do drive não escapa do checkout', () => {
    const conjunto = new Set(['c:\\users\\x\\next_erp\\.git']);
    const fs = {
      existe: (p: string) => conjunto.has(p.toLowerCase()),
      tipo: (p: string): TipoDoCaminho => (p.endsWith('\\a') ? 'ausente' : 'diretorio'),
      caminhos: nodePath.win32,
    };
    expect(() =>
      exigirCaminhosDaCapturaAuditoria({ pasta: 'c:\\Users\\X\\next_erp\\cap', nome: 'a' }, fs),
    ).toThrow(ArquivoRecusadoError);
    expect(
      exigirCaminhosDaCapturaAuditoria({ pasta: 'C:\\Users\\x\\capturas', nome: 'a' }, fs).saida,
    ).toBe('C:\\Users\\x\\capturas\\a');
  });

  it('criarPastaDaCaptura: EEXIST e outro erro de sistema viram recusa; um bug sobe como veio', () => {
    const sistema = (code: string) =>
      Object.assign(new Error(`${code}: falha simulada`), { code, errno: -1, syscall: 'mkdir' });
    expect(() =>
      criarPastaDaCaptura('/fora/c/a', () => {
        throw sistema('EEXIST');
      }),
    ).toThrow(/não pôde ser criada \(EEXIST\)\. Ela apareceu depois da checagem/);
    expect(() =>
      criarPastaDaCaptura('/fora/c/a', () => {
        throw sistema('EACCES');
      }),
    ).toThrow(ArquivoRecusadoError);
    // QUASE-ERRO: an error without errno/syscall is not a system error.
    expect(() =>
      criarPastaDaCaptura('/fora/c/a', () => {
        throw new TypeError('bug');
      }),
    ).toThrow(TypeError);
    const criadas: string[] = [];
    criarPastaDaCaptura('/fora/c/a', (c) => {
      criadas.push(c);
    });
    expect(criadas).toEqual(['/fora/c/a']);
  });
});

/* ========================================================================== */
/*  3 · the network guard                                                     */
/* ========================================================================== */

describe('§3 a guarda de rede sobre os QUATRO caminhos da auditoria', () => {
  it('a lista é a do leitor — e a padrão continua a do capturar:pedido', () => {
    expect(CAMINHOS_DA_AUDITORIA).toEqual([
      '/api/v2/payment/get_escrow_detail',
      '/api/v2/order/get_order_detail',
      '/api/v2/returns/get_return_detail',
      '/api/v2/account_health/get_metric_source_detail',
    ]);
    expect(CAMINHOS_DA_CAPTURA).toEqual([
      SHOPEE_GET_ORDER_DETAIL_PATH,
      SHOPEE_GET_ESCROW_DETAIL_PATH,
    ]);
    // The default list never lets the audit's two extra paths through.
    const devolucao = `${SHOPEE_PROD_API_HOST}${SHOPEE_GET_RETURN_DETAIL_PATH}`;
    expect(requisicaoPermitidaNaCaptura(devolucao, 'GET')).toBe(false);
    expect(requisicaoPermitidaNaCaptura(devolucao, 'GET', CAMINHOS_DA_AUDITORIA)).toBe(true);
  });

  function gravador() {
    const inits: (RequestInit | undefined)[] = [];
    const fetch: typeof globalThis.fetch = (_input, init) => {
      inits.push(init);
      return Promise.resolve(new Response('{}'));
    };
    return { fetch, inits };
  }

  it('GET nos quatro caminhos passa, com redirect: "error"', async () => {
    const g = gravador();
    const guardado = criarFetchGuardado(g.fetch, CAMINHOS_DA_AUDITORIA);
    for (const caminho of CAMINHOS_DA_AUDITORIA) {
      const res = await guardado(`${SHOPEE_PROD_API_HOST}${caminho}?sign=s&access_token=t`, {
        method: 'GET',
        redirect: 'follow',
      });
      expect(res.status, caminho).toBe(200);
    }
    expect(g.inits).toHaveLength(4);
    for (const init of g.inits) expect(init?.redirect).toBe('error');
  });

  it('POST, outro host, outro caminho e o endpoint do token ⇒ recusados, sem a query', async () => {
    const g = gravador();
    const guardado = criarFetchGuardado(g.fetch, CAMINHOS_DA_AUDITORIA);
    const base = SHOPEE_PROD_API_HOST;
    for (const [url, metodo] of [
      [`${base}${SHOPEE_GET_RETURN_DETAIL_PATH}?access_token=t`, 'POST'],
      [`${base}/api/v2/auth/access_token/get?sign=s&access_token=t`, 'POST'],
      [`${base}/api/v2/auth/access_token/get?sign=s&access_token=t`, 'GET'],
      [`${base}/api/v2/returns/get_return_list?access_token=t`, 'GET'],
      [`${base}/api/v2/returns/confirm?access_token=t`, 'POST'],
      [`${base}/api/v2/account_health/get_metric_source_detail/?access_token=t`, 'GET'],
      [`${SHOPEE_SANDBOX_API_HOST}${SHOPEE_GET_RETURN_DETAIL_PATH}?access_token=t`, 'GET'],
      [`https://evil.example${SHOPEE_GET_ESCROW_DETAIL_PATH}?access_token=t`, 'GET'],
    ] as const) {
      const err: unknown = await guardado(url, { method: metodo }).catch((e: unknown) => e);
      expect(err, `${metodo} ${url}`).toBeInstanceOf(RequisicaoBloqueadaNaCapturaError);
      expect(String((err as Error).message), url).not.toMatch(/[?&=]/);
    }
    expect(g.inits).toEqual([]);
  });
});

/* ========================================================================== */
/*  4 · the file names                                                        */
/* ========================================================================== */

describe('§4 nomeDoArquivo', () => {
  it('sequência de três dígitos + o que foi lido; só o 200 leva o nome puro', () => {
    expect(nomeDoArquivo({ seq: 1, discriminador: { tipo: 'escrow' } }, 200)).toBe(
      '001-escrow.json',
    );
    expect(nomeDoArquivo({ seq: 2, discriminador: { tipo: 'pedido' } }, 200)).toBe(
      '002-pedido.json',
    );
    expect(nomeDoArquivo({ seq: 3, discriminador: { tipo: 'devolucao', indice: 1 } }, 200)).toBe(
      '003-devolucao-1.json',
    );
    expect(
      nomeDoArquivo(
        { seq: 12, discriminador: { tipo: 'metrica', metricId: '43', pagina: '2' } },
        200,
      ),
    ).toBe('012-metrica-43-pagina-2.json');
    // QUASE-ERRO: a 201, a 403, a 500 never take the bare name.
    for (const status of [201, 204, 403, 429, 500]) {
      expect(nomeDoArquivo({ seq: 5, discriminador: { tipo: 'escrow' } }, status)).toBe(
        `005-escrow.${String(status)}.json`,
      );
    }
  });

  it('numa execução: únicos, determinísticos, e nunca o valor de um return_sn', async () => {
    const a = await capturar();
    const b = await capturar();
    const nomesA = a.resultado.chamadas.map((c) => c.arquivo);
    expect(nomesA).toEqual(b.resultado.chamadas.map((c) => c.arquivo));
    expect(new Set(nomesA).size).toBe(nomesA.length);
    for (const nome of nomesA) {
      expect(nome).not.toContain(RETURN_SN);
      expect(nome).not.toContain(ORDER_SN);
    }
  });
});

/* ========================================================================== */
/*  5 · the run                                                               */
/* ========================================================================== */

describe('§5 executarCapturaAuditoria — o leitor e o construtor DE VERDADE', () => {
  it('as requisições do leitor, na ordem dele; os corpos CRUS; o veredito do construtor', async () => {
    const { stub, resultado, arquivos, saida, texto } = await capturar();

    // Exactly the reader's reads: escrow, status, the returns (typed ∪ escrow,
    // sorted), and the six metrics paged — 43 spans two pages.
    expect(stub.gravadas.map(resumoDaGravada)).toEqual([
      `GET ${SHOPEE_GET_ESCROW_DETAIL_PATH} order_sn=${ORDER_SN}`,
      `GET ${SHOPEE_GET_ORDER_DETAIL_PATH} order_sn_list=${ORDER_SN}`,
      `GET ${SHOPEE_GET_RETURN_DETAIL_PATH} return_sn=${RETURN_SN}`,
      `GET ${SHOPEE_GET_RETURN_DETAIL_PATH} return_sn=${RETURN_SN_DO_ESCROW}`,
      ...METRICAS_AUDITADAS.flatMap((id) =>
        (id === SHOPEE_METRICA_CONTA.devolucaoReembolso ? [1, 2] : [1]).map(
          (p) =>
            `GET ${SHOPEE_GET_METRIC_SOURCE_DETAIL_PATH} metric_id=${String(id)} page_no=${String(p)} page_size=100`,
        ),
      ),
    ]);
    for (const g of stub.gravadas) {
      expect(g.url.origin).toBe(SHOPEE_PROD_API_HOST);
      expect(g.url.searchParams.get('access_token')).toBe(CREDENCIAIS.accessToken);
    }

    // One file per request, the bytes as sent.
    expect([...arquivos.keys()]).toEqual([
      '001-escrow.json',
      '002-pedido.json',
      '003-devolucao-1.json',
      '004-devolucao-2.json',
      '005-metrica-43-pagina-1.json',
      '006-metrica-43-pagina-2.json',
      '007-metrica-92-pagina-1.json',
      '008-metrica-3-pagina-1.json',
      '009-metrica-88-pagina-1.json',
      '010-metrica-42-pagina-1.json',
      '011-metrica-91-pagina-1.json',
      ARQUIVO_DO_VEREDITO,
    ]);
    expect(arquivos.get('001-escrow.json')).toBe(ESCROW_TEXTO);
    expect(arquivos.get('002-pedido.json')).toBe(PEDIDO_TEXTO);
    expect(arquivos.get('004-devolucao-2.json')).toBe(envelope(devolucao(RETURN_SN_DO_ESCROW)));
    expect(arquivos.get('006-metrica-43-pagina-2.json')).toBe(envelope(paginaDeMetrica(43, 2)));

    // veredito.json IS the builder's answer over the same bodies.
    const esperado = vereditoEsperado();
    expect(resultado.resultado).toEqual(esperado);
    expect(JSON.parse(arquivos.get(ARQUIVO_DO_VEREDITO) ?? 'null')).toEqual(esperado);
    // ANCHOR: the vectors exercise a real verdict, not an empty one.
    expect(esperado.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(esperado.tarifas.itens.map((i) => i.valorCentavos)).toEqual([2000, 550]);
    expect(esperado.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.afetada);

    expect(saida.codigo).toBe(0);
    expect(texto).toContain('tarifas.veredito ........ cobradas');
    expect(texto).toContain('tarifas.totalCentavos ... 2550 (Σ de 2 item(ns)');
    expect(texto).toContain('reputacao.veredito ...... afetada');
    expect(texto).toContain('reputacao.detalhes ...... metrica-43');
    expect(texto).toContain('motivoIndisponivel ...... (nenhum)');
    expect(texto).toContain(
      `  006 · ${SHOPEE_GET_METRIC_SOURCE_DETAIL_PATH} [métrica 43 · página 2] · HTTP 200 · error=(vazio) · 006-metrica-43-pagina-2.json SALVO`,
    );
    expect(texto).toContain('captura completa: 11 corpo(s) + veredito.json');
  });

  it('o alvo é sintético: canal shopee, marcadores fixos, nada do Firestore', () => {
    expect(alvoDaCaptura(ORDER_SN)).toEqual({
      canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
      integracaoId: MARCADOR_DA_CAPTURA,
      pedidoOrigemId: MARCADOR_DA_CAPTURA,
      entradaId: MARCADOR_DA_CAPTURA,
      origem: {},
      entrada: {},
      numeroPedido: ORDER_SN,
    });
  });

  it('sem --return-sn: só a devolução que o escrow lista é lida', async () => {
    const { stub } = await capturar(ROTA_FELIZ, { returnSns: [] });
    expect(
      stub.gravadas
        .filter((g) => g.url.pathname === SHOPEE_GET_RETURN_DETAIL_PATH)
        .map((g) => g.url.searchParams.get('return_sn')),
    ).toEqual([RETURN_SN_DO_ESCROW]);
  });

  it('account_health SEM PERMISSÃO ⇒ a recusa é DADO: salva com o status, relatada, código 0', async () => {
    const rota: Rota = (url) =>
      url.pathname === SHOPEE_GET_METRIC_SOURCE_DETAIL_PATH
        ? { texto: erroTexto('error_permission'), status: 403 }
        : ROTA_FELIZ(url);
    const { resultado, arquivos, saida, texto } = await capturar(rota);
    expect(resultado.resultado?.reputacao.motivo).toBe(
      MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoMetricas,
    );
    // The fee half is unaffected.
    expect(resultado.resultado?.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    // One refused page per metric (the cache keeps the refusal), each saved under .403.
    const metricas = [...arquivos.keys()].filter((n) => n.includes('metrica'));
    expect(metricas).toEqual(
      METRICAS_AUDITADAS.map(
        (id, i) => `${String(5 + i).padStart(3, '0')}-metrica-${String(id)}-pagina-1.403.json`,
      ),
    );
    expect(arquivos.get(metricas[0] ?? '')).toBe(erroTexto('error_permission'));
    expect(texto).toContain('account_health: sem permissão');
    expect(texto).toContain('error=error_permission');
    expect(texto).toContain('o cliente recusou: ShopeeApiError (other) code=error_permission');
    expect(saida.codigo).toBe(0);
  });

  it.each([
    ['error_auth (sem frase de permissão)', 'error_auth', 403],
    ['invalid_acceess_token (a grafia da Shopee)', 'invalid_acceess_token', 403],
    ['error_sign', 'error_sign', 403],
    ['source_ip_undeclared', 'source_ip_undeclared', 403],
  ] as const)(
    'token/assinatura/IP recusado em tudo (%s) ⇒ 🛑 PARE por linha e no fim; nunca ✅; código 1',
    async (_nome, codigo, status) => {
      const { resultado, arquivos, saida, texto } = await capturar(() => ({
        texto: erroTexto(codigo, MENSAGEM_DE_TOKEN),
        status,
      }));
      // The refusals are still saved, as sent — they are the evidence.
      expect(arquivos.get(`001-escrow.${String(status)}.json`)).toBe(
        erroTexto(codigo, MENSAGEM_DE_TOKEN),
      );
      expect(resultado.chamadas.every((c) => c.erro !== null && ehParadaDaAuditoria(c.erro))).toBe(
        true,
      );
      expect(saida.codigo).toBe(1);
      expect(texto).not.toContain('✅');
      expect(texto).not.toContain('captura completa');
      expect(texto).toContain(
        `🛑 PARE — captura RECUSADA (código 1): ${String(resultado.chamadas.length)} de ${String(resultado.chamadas.length)}`,
      );
      expect(texto).toMatch(
        new RegExp(
          `001 · .*\\n {6}↳ o cliente recusou: .*\\n {6}🛑 PARE: ShopeeApiError code=${codigo}`,
        ),
      );
      expect(texto).toContain('Não renove o token');
      // Value-free all the same.
      for (const s of [CREDENCIAIS.accessToken, NOME_COMPRADOR, MENSAGEM_DE_TOKEN]) {
        expect(texto).not.toContain(s);
      }
    },
  );

  it('a borda responde 403 SEM envelope em tudo ⇒ 🛑 PARE (lista de IPs), código 1', async () => {
    const { resultado, saida, texto } = await capturar(() => ({
      texto: '<html>blocked</html>',
      status: 403,
    }));
    expect(resultado.chamadas[0]?.erro).toBeInstanceOf(ShopeeHttpError);
    expect(saida.codigo).toBe(1);
    expect(texto).toContain('🛑 PARE: ShopeeHttpError httpStatus=403');
    expect(texto).toContain('🛑 PARE — captura RECUSADA (código 1)');
    expect(texto).not.toContain('captura completa');
  });

  it('error_auth COM a frase de permissão em account_health é DADO, não PARE: código 0', async () => {
    const rota: Rota = (url) =>
      url.pathname === SHOPEE_GET_METRIC_SOURCE_DETAIL_PATH
        ? { texto: erroTexto('error_auth'), status: 403 }
        : ROTA_FELIZ(url);
    const { resultado, saida, texto } = await capturar(rota);
    expect(resultado.resultado?.reputacao.motivo).toBe(
      MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoMetricas,
    );
    expect(texto).toContain('account_health: sem permissão');
    expect(texto).not.toContain('PARE');
    expect(saida.codigo).toBe(0);
  });

  it('ehErroDeParada concorda com a linha 🛑 PARE do descreverErroCaptura, caso a caso', () => {
    const init = (code: string) => ({
      code,
      kind: SHOPEE_ERROR_KIND.other,
      httpStatus: 403,
      path: SHOPEE_GET_ESCROW_DETAIL_PATH,
    });
    const casos: unknown[] = [
      new ShopeeApiError('x', init('error_auth')),
      new ShopeeApiError('x', init('common.error_auth')),
      new ShopeeApiError('x', init('error_sign')),
      new ShopeeApiError('x', init('source_ip_undeclared')),
      new ShopeeApiError('x', init('error_permission')),
      new ShopeeApiError('x', init('error_param')),
      new ShopeeApiError('x', init('error_server')),
      new ShopeeReauthRequiredError('x', {
        ...init('invalid_refresh_token'),
        kind: SHOPEE_ERROR_KIND.reauth,
      }),
      new ShopeeRateLimitError('x', { ...init('error_auth'), kind: 'burst' }),
      new ShopeeHttpError('x', { httpStatus: 403, path: SHOPEE_GET_ESCROW_DETAIL_PATH }),
      new ShopeeHttpError('x', { httpStatus: 404, path: SHOPEE_GET_ESCROW_DETAIL_PATH }),
      new ShopeeHttpError('x', { httpStatus: 502, path: SHOPEE_GET_ESCROW_DETAIL_PATH }),
      new ShopeeNetworkError('x'),
      new ShopeeSchemaError('x', {
        httpStatus: 200,
        path: SHOPEE_GET_ESCROW_DETAIL_PATH,
        campos: [],
      }),
      new TypeError('x'),
    ];
    for (const err of casos) {
      const pare = descreverErroCaptura(err).some((l) => l.startsWith('🛑 PARE'));
      expect(ehErroDeParada(err), String((err as { code?: unknown }).code ?? err)).toBe(pare);
    }
    // ANCHOR: both answers occur.
    expect(casos.filter(ehErroDeParada).length).toBeGreaterThan(3);
    expect(casos.filter((e) => !ehErroDeParada(e)).length).toBeGreaterThan(3);
  });

  it.each(SHOPEE_RETURNS_ERROR_ALIASES.map((a) => [a]))(
    'get_return_detail com error=%j (o "sem erro" da família returns) ⇒ "(vazio: …)", nunca formato inesperado',
    async (alias) => {
      const corpo = JSON.stringify({
        request_id: 'req-fixture',
        error: alias,
        message: '',
        response: devolucao(RETURN_SN),
      });
      const rota: Rota = (url) =>
        url.pathname === SHOPEE_GET_RETURN_DETAIL_PATH ? { texto: corpo } : ROTA_FELIZ(url);
      const { resultado, saida, texto } = await capturar(rota);
      expect(resultado.chamadas[2]?.erro).toBeNull();
      expect(texto).toContain(
        `003 · ${SHOPEE_GET_RETURN_DETAIL_PATH} [devolução #1] · HTTP 200 · error=(vazio: "${alias}") · 003-devolucao-1.json SALVO`,
      );
      expect(texto).not.toContain('formato inesperado');
      expect(saida.codigo).toBe(0);
    },
  );

  it('fora da família returns, "-" continua formato inesperado (o alias não vaza)', async () => {
    const rota: Rota = (url) =>
      url.pathname === SHOPEE_GET_ORDER_DETAIL_PATH
        ? { texto: erroTexto('-', '') }
        : ROTA_FELIZ(url);
    const { texto } = await capturar(rota);
    expect(texto).toMatch(/002 · .* · error=\(formato inesperado\)/);
  });

  it('o corpo que o schema recusa é SALVO como veio, e o relatório diz os CAMPOS', async () => {
    const quebrado = envelope({ ...devolucao(RETURN_SN), status: 12345 });
    const rota: Rota = (url) =>
      url.pathname === SHOPEE_GET_RETURN_DETAIL_PATH &&
      url.searchParams.get('return_sn') === RETURN_SN
        ? { texto: quebrado }
        : ROTA_FELIZ(url);
    const { resultado, arquivos, texto } = await capturar(rota);
    expect(arquivos.get('003-devolucao-1.json')).toBe(quebrado);
    expect(resultado.chamadas[2]?.erro).toBeInstanceOf(ShopeeSchemaError);
    expect(texto).toMatch(
      /003 · .* · 003-devolucao-1\.json SALVO\n {6}↳ o cliente recusou: ShopeeSchemaError — campos: .*status/,
    );
    // A read failure is never a negative verdict.
    expect(resultado.resultado?.tarifas.motivo).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal);
  });

  it('a guarda recusa (lista do capturar:pedido): relatado pelo alvo, sem query; nada salvo; código 1', async () => {
    const { stub, resultado, arquivos, saida, texto } = await capturar(ROTA_FELIZ, {
      caminhos: CAMINHOS_DA_CAPTURA,
    });
    // The refused requests never reached the stub.
    expect(stub.gravadas.map((g) => g.url.pathname)).toEqual([
      SHOPEE_GET_ESCROW_DETAIL_PATH,
      SHOPEE_GET_ORDER_DETAIL_PATH,
    ]);
    const bloqueadas = resultado.chamadas.filter((c) => c.requisicao.bloqueada !== null);
    expect(bloqueadas.length).toBe(2 + METRICAS_AUDITADAS.length);
    expect([...arquivos.keys()]).toEqual([
      '001-escrow.json',
      '002-pedido.json',
      ARQUIVO_DO_VEREDITO,
    ]);
    expect(texto).toContain(
      '↳ a guarda de rede bloqueou: GET openplatform.shopee.com.br/api/v2/returns/get_return_detail',
    );
    expect(texto).not.toMatch(/[?&](sign|access_token|return_sn)=/);
    expect(saida.codigo).toBe(1);
    expect(texto).toContain(
      `captura INCOMPLETA (código 1): ${String(bloqueadas.length)} sem resposta`,
    );
  });

  it('a gravação de UM corpo falha ⇒ relatado pelo código, o resto salvo, código 1', async () => {
    const gravados: string[] = [];
    const { texto, saida } = await capturar(ROTA_FELIZ, {
      gravar: (nome) => {
        gravados.push(nome);
        return nome === '002-pedido.json'
          ? { salvo: false, codigo: 'ENOSPC', parcialRestante: '/fora/x/002-pedido.json.parcial' }
          : GRAVADO;
      },
    });
    expect(gravados).toHaveLength(12);
    expect(texto).toContain('002-pedido.json NÃO salvo — a gravação falhou (ENOSPC)');
    expect(texto).toContain('sobrou o arquivo parcial /fora/x/002-pedido.json.parcial');
    expect(saida.codigo).toBe(1);
  });

  it('um escritor que LANÇA (um bug) sobe como veio — nada é engolido', async () => {
    await expect(
      capturar(ROTA_FELIZ, {
        gravar: () => {
          throw new TypeError('bug no escritor');
        },
      }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it('um ShopeeError que o leitor NÃO absorve é relatado, e os corpos já lidos são salvos', async () => {
    const gravados: string[] = [];
    const stub = stubDeShopee(ROTA_FELIZ);
    const espelho = criarFetchEspelhoDaAuditoria(
      criarFetchGuardado(stub.fetch, CAMINHOS_DA_AUDITORIA),
    );
    const real = criarClienteDaCaptura(CREDENCIAIS, espelho.fetch, { now: () => NOW_MS });
    const r = await executarCapturaAuditoria({
      client: {
        ...real,
        getOrderDetail: () => Promise.reject(new ShopeeConfigError('recebido: valor-secreto')),
      },
      requisicoes: espelho.requisicoes,
      orderSn: ORDER_SN,
      returnSns: [],
      agoraUs: AGORA_US,
      gravar: (nome) => {
        gravados.push(nome);
        return GRAVADO;
      },
    });
    expect(r.resultado).toBeNull();
    expect(r.erroDoLeitor).toBeInstanceOf(ShopeeConfigError);
    expect(gravados).toEqual(['001-escrow.json']);
    const saida = montarSaidaDaCapturaAuditoria(r, { saida: SAIDA });
    expect(saida.codigo).toBe(1);
    const texto = saida.linhas.join('\n');
    expect(texto).toContain('ShopeeConfigError');
    expect(texto).not.toContain('valor-secreto');
  });

  it('no sistema de arquivos DE VERDADE: os bytes como vieram, e uma segunda captura nunca sobrescreve', async () => {
    const pasta = mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'captura-auditoria-teste-'));
    try {
      const fs: OperacoesDeGravacao = {
        criarExclusivo: (c) => openSync(c, 'wx'),
        escrever: (fd, t) => {
          writeFileSync(fd, t, { encoding: 'utf8' });
        },
        fechar: (fd) => {
          closeSync(fd);
        },
        vincular: (de, para) => {
          linkSync(de, para);
        },
        remover: (c) => {
          rmSync(c, { force: true });
        },
      };
      const gravar = (nome: string, texto: string) =>
        gravarSemSobrescrever(nodePath.join(pasta, nome), texto, fs);

      const primeira = await capturar(ROTA_FELIZ, { gravar });
      expect(primeira.saida.codigo).toBe(0);
      const nomes = readdirSync(pasta).sort();
      expect(nomes).toHaveLength(12);
      expect(nomes.some((n) => n.endsWith('.parcial'))).toBe(false);
      expect(readFileSync(nodePath.join(pasta, '001-escrow.json'), 'utf8')).toBe(ESCROW_TEXTO);
      expect(JSON.parse(readFileSync(nodePath.join(pasta, ARQUIVO_DO_VEREDITO), 'utf8'))).toEqual(
        vereditoEsperado(),
      );

      // The same names again, other bytes: every write refused, every file intact.
      const outra: Rota = (url) =>
        url.pathname === SHOPEE_GET_ESCROW_DETAIL_PATH
          ? { texto: envelope({ ...ESCROW, order_income: null }) }
          : ROTA_FELIZ(url);
      const segunda = await capturar(outra, { gravar });
      expect(segunda.saida.codigo).toBe(1);
      expect(segunda.texto).toContain('001-escrow.json NÃO salvo — a gravação falhou (EEXIST)');
      expect(readFileSync(nodePath.join(pasta, '001-escrow.json'), 'utf8')).toBe(ESCROW_TEXTO);
      expect(readdirSync(pasta).sort()).toEqual(nomes);
      expect(existsSync(nodePath.join(pasta, '001-escrow.json.parcial'))).toBe(false);
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  });
});

/* ========================================================================== */
/*  6 · THE PROPERTY                                                          */
/* ========================================================================== */

describe('§6 nada impresso carrega credencial, URL, return_sn ou valor de corpo', () => {
  it.each([
    ['tudo responde', ROTA_FELIZ],
    [
      'account_health recusado',
      ((url) =>
        url.pathname === SHOPEE_GET_METRIC_SOURCE_DETAIL_PATH
          ? { texto: erroTexto('error_permission'), status: 403 }
          : ROTA_FELIZ(url)) satisfies Rota,
    ],
    [
      'token morto em tudo',
      (() => ({ texto: erroTexto('error_auth'), status: 403 })) satisfies Rota,
    ],
    [
      'borda HTML em tudo',
      (() => ({
        texto: `<html>${NOME_COMPRADOR} ${USUARIO_COMPRADOR}</html>`,
        status: 403,
      })) satisfies Rota,
    ],
  ] as const)('%s', async (_nome, rota) => {
    const { stub, resultado, texto } = await capturar(rota);
    const tudo = [
      texto,
      ...resultado.chamadas.flatMap((c) => (c.erro === null ? [] : [resumoDoErro(c.erro)])),
      ...resultado.chamadas.flatMap((c) =>
        c.erro === null ? [] : descreverErroCapturaAuditoria(c.erro),
      ),
    ].join('\n');

    expect(stub.gravadas.length).toBeGreaterThan(0);
    const segredos = [
      CREDENCIAIS.accessToken,
      CREDENCIAIS.partnerKey,
      String(CREDENCIAIS.shopId),
      String(CREDENCIAIS.partnerId),
      ORDER_SN,
      RETURN_SN,
      RETURN_SN_DO_ESCROW,
      NOME_COMPRADOR,
      USUARIO_COMPRADOR,
      'fulana@example.com',
      MENSAGEM_DA_SHOPEE,
      'token-ecoado-pela-shopee',
      'Return Handling Fee deduction',
      ...OUTRAS_ORDENS,
      ...stub.gravadas.map((g) => g.url.searchParams.get('sign') ?? 'sem-sign'),
      ...stub.gravadas.map((g) => g.url.search),
    ];
    for (const s of segredos) expect(tudo, s).not.toContain(s);
    expect(tudo).not.toMatch(/[?&](sign|access_token|shop_id|partner_id|timestamp|return_sn)=/);
    expect(tudo).not.toMatch(/https?:\/\//);
  });

  it('ÂNCORA: o corpo SALVO tem os valores que o relatório omite (a varredura não passa no vazio)', async () => {
    const { arquivos } = await capturar();
    const corpos = [...arquivos.values()].join('\n');
    for (const v of [USUARIO_COMPRADOR, NOME_COMPRADOR, RETURN_SN, OUTRAS_ORDENS[0] ?? '']) {
      expect(corpos, v).toContain(v);
    }
  });
});

/* ========================================================================== */
/*  7 · the source pins                                                       */
/* ========================================================================== */

/** `apps/shopee/`. */
const RAIZ_DO_APP = new URL('../../../', import.meta.url);
const CLI = 'lib/shopee/devolucoes/capturarAuditoriaCli.ts';
const SCRIPT = 'scripts/capturar-auditoria-devolucao.ts';

function fonte(arquivo: string): string {
  return readFileSync(new URL(arquivo, RAIZ_DO_APP), 'utf8');
}

describe('§7 as fontes', () => {
  it('a lib não lê o ambiente nem um relógio; nenhuma das duas escreve no Firestore ou renova', () => {
    expect(fonte(CLI)).not.toContain('process.env');
    expect(fonte(CLI)).not.toContain('Date.now(');
    for (const arquivo of [CLI, SCRIPT]) {
      const texto = fonte(arquivo);
      expect(texto.length, arquivo).toBeGreaterThan(1000);
      for (const proibido of [
        'conferirAuditoriaDevolucao(',
        'gravarConferenciaAuditoria(',
        'escreverAviso',
        'getAdminFirestore',
        'loadShopeeContext',
        'refresh_access_token',
        'refreshAccessToken',
        'dotenv',
        'SHOPEE_PARTNER_KEY',
        ['run', 'Transaction'].join(''),
      ]) {
        expect(texto, `${arquivo} ∌ ${proibido}`).not.toContain(proibido);
      }
    }
  });

  it('o package.json roda o script SEM carregar arquivo de env', () => {
    const pacote = JSON.parse(fonte('package.json')) as { scripts: Record<string, string> };
    expect(pacote.scripts['capturar:auditoria-devolucao']).toBe(
      'tsx scripts/capturar-auditoria-devolucao.ts',
    );
  });

  it('o script: a guarda dos QUATRO caminhos PRIMEIRO, depois caminhos, credenciais, pasta, espelho, cliente', () => {
    const texto = fonte(SCRIPT);
    const posicoes = [
      'globalThis.fetch = criarFetchGuardado(globalThis.fetch, CAMINHOS_DA_AUDITORIA)',
      'parseArgsCapturarAuditoria(process.argv.slice(2))',
      'exigirCaminhosDaCapturaAuditoria(args,',
      'lerCredenciaisDaCaptura(process.env)',
      'criarPastaDaCaptura(caminhos.saida,',
      'criarFetchEspelhoDaAuditoria(globalThis.fetch)',
      'criarClienteDaCaptura(credenciais, espelho.fetch)',
      'executarCapturaAuditoria({',
    ].map((trecho) => {
      const i = texto.indexOf(trecho);
      expect(i, trecho).toBeGreaterThan(-1);
      return i;
    });
    expect(posicoes).toEqual([...posicoes].sort((a, b) => a - b));
    expect(texto.match(/globalThis\.fetch = /g)).toHaveLength(1);
    expect(texto).toContain("openSync(caminho, 'wx')");
    expect(texto).toContain('linkSync(de, para)');
    expect(texto).toContain('gravarSemSobrescrever(');
    expect(texto.match(/\bwriteFileSync\(/g)).toHaveLength(1);
    expect(texto).not.toMatch(/\brenameSync\(|\bcopyFileSync\(|recursive: true/);
    expect(texto.match(/\bprocess\.env\b/g)).toHaveLength(1);
    expect(texto.match(/\bDate\.now\(/g)).toHaveLength(1);
    expect(texto).toContain('agoraUsDe({ nowMs: Date.now() })');
    expect(texto).toContain('realpath: (c: string) => realpathSync.native(c)');
  });

  it('o README traz o runbook: o comando, as quatro variáveis e o aviso das métricas', () => {
    const readme = fonte('scripts/README.md');
    expect(readme).toContain(
      'pnpm --filter @delfrance/shopee-app capturar:auditoria-devolucao --order-sn',
    );
    expect(readme).toContain('`capturar-auditoria-devolucao.ts`');
    for (const v of Object.values(VARIAVEIS_DA_CAPTURA)) expect(readme).toContain(v);
    expect(readme).toContain('account_health: sem permissão');
  });
});
