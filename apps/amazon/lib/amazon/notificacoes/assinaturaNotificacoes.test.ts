import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import {
  AmazonHttpError,
  type DestinoNotificacaoAmazon,
  TIPO_NOTIFICACAO_AMAZON,
  type TipoNotificacaoAmazon,
  URL_BASE_SP_API,
  URL_TOKEN_LWA,
} from '@delfrance/integrations-amazon-sp-api';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { FakeDb, asDb } from '../testing/fakeDb';
import {
  ACCESS_TOKEN_A,
  AGORA_MS,
  AMBIENTE_DESLIGADO,
  AMBIENTE_LIGADO,
  SPID_A,
  linhasDeChamada,
  loggerEspiao,
  respostaJson,
  seedConta,
  seedCredencial,
  tokenDeAcesso,
} from '../testing/fixtures';
import {
  type AssinaturaNotificacoesDeps,
  FLUXO_ASSINATURA_NOTIFICACOES_AMAZON,
  type ResultadoAssinaturaNotificacoesAmazon,
  executarAssinaturaNotificacoesAmazon,
  filaDoArnAmazon,
  linhasDoResultadoAssinatura,
  planejarAssinaturaNotificacoes,
  resultadoAssinaturaOk,
} from './assinaturaNotificacoes';

const ID = 'conta-1';
/** Synthetic ARNs: a made-up account, never a real one. */
const CONTA_AWS = '000000000000';
const ARN = `arn:aws:sqs:us-east-1:${CONTA_AWS}:amazon-relay-notificacoes`;
const ARN_DLQ = `arn:aws:sqs:us-east-1:${CONTA_AWS}:amazon-relay-notificacoes-dlq`;
const ARN_OUTRA = `arn:aws:sqs:us-east-1:${CONTA_AWS}:outra-fila`;
const TOKEN_SEM_CONCESSAO = 'tok|TESTE-sem-concessao-sintetico-naoreal-77';
const DESTINO_1 = '00000000-0000-4000-8000-000000000001';
const DESTINO_2 = '00000000-0000-4000-8000-000000000002';
const ASSINATURA_1 = '00000000-0000-4000-8000-0000000000a1';
/** A filter some other tool may have set: only buyer-requested changes. */
const FILTRO = {
  eventFilter: { eventFilterType: 'ORDER_CHANGE', orderChangeTypes: ['BuyerRequestedChange'] },
};
const PEDIDO = TIPO_NOTIFICACAO_AMAZON.pedido;
const FEED = TIPO_NOTIFICACAO_AMAZON.resultadoFeed;

/* -------------------------------------------------------------------------- */
/*                     A stateful Amazon, behind one fetch                    */
/* -------------------------------------------------------------------------- */

type Destino = DestinoNotificacaoAmazon & {
  name: string;
  resource: { sqs: { arn: string } };
};
interface Assinatura {
  subscriptionId: string;
  payloadVersion: string;
  destinationId: string;
  processingDirective?: unknown;
}
interface Requisicao {
  readonly url: URL;
  readonly metodo: string;
  readonly token: string | null;
  readonly form: URLSearchParams;
  readonly corpo: unknown;
}

function amazonFalsa(
  inicial: { destinos?: Destino[]; assinaturas?: Partial<Record<string, Assinatura>> } = {},
  opts: {
    /** Answers the Nth (0-based) request with this instead. */
    sobrescrever?: (r: Requisicao, n: number) => Response | null;
  } = {},
) {
  const destinos: Destino[] = [...(inicial.destinos ?? [])];
  const assinaturas = new Map<string, Assinatura>(
    Object.entries(inicial.assinaturas ?? {}).filter(
      (e): e is [string, Assinatura] => e[1] !== undefined,
    ),
  );
  const requisicoes: Requisicao[] = [];
  let seq = 10;
  const fetch = (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    const headers = new Headers(init.headers);
    const texto = typeof init.body === 'string' ? init.body : '';
    const r: Requisicao = {
      url,
      metodo: init.method ?? 'GET',
      token: headers.get('x-amz-access-token'),
      form: new URLSearchParams(url.href === URL_TOKEN_LWA ? texto : ''),
      corpo: texto !== '' && url.href !== URL_TOKEN_LWA ? JSON.parse(texto) : null,
    };
    const n = requisicoes.push(r) - 1;
    const sob = opts.sobrescrever?.(r, n) ?? null;
    if (sob !== null) return Promise.resolve(sob);
    return Promise.resolve(responder(r));
  };
  function responder(r: Requisicao): Response {
    if (r.url.href === URL_TOKEN_LWA) {
      return r.form.get('grant_type') === 'client_credentials'
        ? tokenDeAcesso(TOKEN_SEM_CONCESSAO)
        : tokenDeAcesso();
    }
    expect(r.url.origin).toBe(URL_BASE_SP_API);
    const caminho = r.url.pathname;
    if (caminho === '/notifications/v1/destinations') {
      if (r.metodo === 'GET') return respostaJson(200, { payload: destinos });
      const corpo = r.corpo as { name: string; resourceSpecification: { sqs: { arn: string } } };
      seq += 1;
      const d: Destino = {
        name: corpo.name,
        destinationId: `00000000-0000-4000-8000-0000000000${String(seq)}`,
        resource: { sqs: { arn: corpo.resourceSpecification.sqs.arn } },
      };
      destinos.push(d);
      return respostaJson(200, { payload: d });
    }
    const m = /^\/notifications\/v1\/subscriptions\/([A-Z_]+)$/.exec(caminho);
    if (m !== null) {
      const tipo = m[1]!;
      if (r.metodo === 'GET') {
        const a = assinaturas.get(tipo);
        return a === undefined
          ? respostaJson(404, { errors: [{ code: 'NotFound', message: 'x' }] })
          : respostaJson(200, { payload: a });
      }
      const corpo = r.corpo as { payloadVersion: string; destinationId: string };
      seq += 1;
      const a: Assinatura = {
        subscriptionId: `00000000-0000-4000-8000-0000000000${String(seq)}`,
        payloadVersion: corpo.payloadVersion,
        destinationId: corpo.destinationId,
      };
      assinaturas.set(tipo, a);
      return respostaJson(200, { payload: a });
    }
    throw new Error(`a Amazon falsa não conhece ${r.metodo} ${caminho}`);
  }
  return { fetch: fetch as typeof globalThis.fetch, requisicoes, destinos, assinaturas };
}

const destinoNaFila = (destinationId = DESTINO_1, arn = ARN): Destino => ({
  name: 'amazon-relay-notificacoes',
  destinationId,
  resource: { sqs: { arn } },
});

let db: FakeDb;

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  db = new FakeDb();
});

afterEach(() => {
  __setRelogioDoCacheParaTestes();
  __resetAllReadCaches();
});

function contaPronta() {
  seedConta(db, ID, { selling_partner_id: SPID_A });
  seedCredencial(db, ID);
}

function rodar(
  amazon: ReturnType<typeof amazonFalsa>,
  over: Partial<{ apply: boolean; arnFila: string; tipos: TipoNotificacaoAmazon[] }> = {},
  depsOver: Partial<AssinaturaNotificacoesDeps> = {},
) {
  const log = loggerEspiao();
  const deps: AssinaturaNotificacoesDeps = {
    ambiente: AMBIENTE_LIGADO,
    agora: () => AGORA_MS,
    logger: log.logger,
    fetch: amazon.fetch,
    gerarCorrelationId: () => 'corr-teste',
    ...depsOver,
  };
  const promessa = executarAssinaturaNotificacoesAmazon(
    asDb(db),
    {
      integracaoId: ID,
      arnFila: over.arnFila ?? ARN,
      tipos: over.tipos ?? [PEDIDO],
      apply: over.apply ?? false,
    },
    deps,
  );
  return { promessa, linhas: log.linhas };
}

const posts = (a: ReturnType<typeof amazonFalsa>) =>
  a.requisicoes.filter((r) => r.metodo === 'POST' && r.url.href !== URL_TOKEN_LWA);
const trocas = (a: ReturnType<typeof amazonFalsa>, grant: string) =>
  a.requisicoes.filter((r) => r.url.href === URL_TOKEN_LWA && r.form.get('grant_type') === grant);

/* -------------------------------------------------------------------------- */
/*                                 The queue                                  */
/* -------------------------------------------------------------------------- */

describe('filaDoArnAmazon', () => {
  it('the source queue reads origem; its DLQ dlq; any other queue outra', () => {
    expect(filaDoArnAmazon(ARN)).toBe('origem');
    expect(filaDoArnAmazon(ARN_DLQ)).toBe('dlq');
    expect(filaDoArnAmazon(ARN_OUTRA)).toBe('outra');
  });

  it.each([
    ['a prefix of the name', `arn:aws:sqs:us-east-1:${CONTA_AWS}:amazon-relay-notificaco`],
    ['a suffix added', `arn:aws:sqs:us-east-1:${CONTA_AWS}:amazon-relay-notificacoes-2`],
    ['another case', `arn:aws:sqs:us-east-1:${CONTA_AWS}:Amazon-relay-notificacoes`],
  ])('NEAR-MISS: %s is outra, never origem', (_c, arn) => {
    expect(filaDoArnAmazon(arn)).toBe('outra');
  });

  it.each([
    ['a FIFO queue', `${ARN}.fifo`],
    ['a trailing space', `${ARN} `],
    ['the queue URL', `https://sqs.us-east-1.amazonaws.com/${CONTA_AWS}/amazon-relay-notificacoes`],
    ['an 11-digit account', 'arn:aws:sqs:us-east-1:00000000000:amazon-relay-notificacoes'],
    ['not a string', 42],
  ])('%s is invalida', (_c, arn) => {
    expect(filaDoArnAmazon(arn)).toBe('invalida');
  });
});

/* -------------------------------------------------------------------------- */
/*                                  The plan                                  */
/* -------------------------------------------------------------------------- */

describe('planejarAssinaturaNotificacoes', () => {
  const sub = (destinationId: string, subscriptionId = ASSINATURA_1) => ({
    subscriptionId,
    payloadVersion: '1.0',
    destinationId,
  });

  it('nothing at Amazon: create the destination (named after the queue) and the subscription', () => {
    const d = planejarAssinaturaNotificacoes([], 0, new Map([[PEDIDO, null]]));
    expect(d).toEqual({
      tipo: 'plano',
      plano: {
        destino: { acao: 'criar', nome: 'amazon-relay-notificacoes' },
        outrosDestinos: 0,
        assinaturas: [{ tipo: PEDIDO, acao: 'criar' }],
      },
    });
  });

  it('a subscription on THIS destination is kept; NEAR-MISS: one on another destination is outro-destino', () => {
    const aqui = planejarAssinaturaNotificacoes(
      [destinoNaFila()],
      3,
      new Map([[PEDIDO, sub(DESTINO_1)]]),
    );
    expect(aqui).toMatchObject({
      plano: {
        destino: { acao: 'existente', destinationId: DESTINO_1 },
        outrosDestinos: 2,
        assinaturas: [{ tipo: PEDIDO, acao: 'existente', subscriptionId: ASSINATURA_1 }],
      },
    });
    const ali = planejarAssinaturaNotificacoes(
      [destinoNaFila()],
      1,
      new Map([[PEDIDO, sub(DESTINO_2)]]),
    );
    expect(ali).toMatchObject({
      plano: {
        assinaturas: [{ acao: 'outro-destino', destinationIdAtual: DESTINO_2 }],
      },
    });
  });

  it('a FILTERED subscription on THIS destination is filtrada; NEAR-MISS: a null directive is kept', () => {
    const filtrada = planejarAssinaturaNotificacoes(
      [destinoNaFila()],
      1,
      new Map([[PEDIDO, { ...sub(DESTINO_1), processingDirective: FILTRO }]]),
    );
    expect(filtrada).toMatchObject({
      plano: {
        assinaturas: [
          {
            tipo: PEDIDO,
            acao: 'filtrada',
            subscriptionId: ASSINATURA_1,
            destinationIdAtual: DESTINO_1,
          },
        ],
      },
    });
    const semFiltro = planejarAssinaturaNotificacoes(
      [destinoNaFila()],
      1,
      new Map([[PEDIDO, { ...sub(DESTINO_1), processingDirective: null }]]),
    );
    expect(semFiltro).toMatchObject({
      plano: { assinaturas: [{ tipo: PEDIDO, acao: 'existente' }] },
    });
  });

  it('a filtered subscription on ANOTHER destination is filtrada too (the filter is named first)', () => {
    const d = planejarAssinaturaNotificacoes(
      [destinoNaFila()],
      2,
      new Map([[PEDIDO, { ...sub(DESTINO_2), processingDirective: FILTRO }]]),
    );
    expect(d).toMatchObject({
      plano: { assinaturas: [{ acao: 'filtrada', destinationIdAtual: DESTINO_2 }] },
    });
  });

  it('no destination on the queue but a subscription exists: it points elsewhere by construction', () => {
    const d = planejarAssinaturaNotificacoes([], 1, new Map([[PEDIDO, sub(DESTINO_2)]]));
    expect(d).toMatchObject({ plano: { assinaturas: [{ acao: 'outro-destino' }] } });
  });

  it('two destinations on the queue: refused, with the count', () => {
    expect(
      planejarAssinaturaNotificacoes(
        [destinoNaFila(DESTINO_1), destinoNaFila(DESTINO_2)],
        2,
        new Map([[PEDIDO, null]]),
      ),
    ).toEqual({ tipo: 'destinos-duplicados', quantos: 2 });
  });
});

/* -------------------------------------------------------------------------- */
/*                               The whole run                                */
/* -------------------------------------------------------------------------- */

describe('executarAssinaturaNotificacoesAmazon — refusals before any call', () => {
  it.each([
    ['the DLQ', ARN_DLQ, 'arn-da-dlq'],
    ['another queue', ARN_OUTRA, 'fila-desconhecida'],
    ['a FIFO ARN', `${ARN}.fifo`, 'arn-invalido'],
  ])('%s → recusada, zero Firestore operations, zero fetches', async (_c, arnFila, motivo) => {
    contaPronta();
    const amazon = amazonFalsa();
    const { promessa } = rodar(amazon, { arnFila, apply: true });
    expect(await promessa).toEqual({ tipo: 'recusada', motivo, plano: null, quantos: null });
    expect(db.operacoes).toBe(0);
    expect(amazon.requisicoes).toHaveLength(0);
  });

  it('the read switch off → configuracao, nothing read; NEAR-MISS: "On" is not on', async () => {
    contaPronta();
    for (const ambiente of [AMBIENTE_DESLIGADO, { ...AMBIENTE_LIGADO, AMAZON_CHAMADAS: 'On' }]) {
      const amazon = amazonFalsa();
      const r = await rodar(amazon, { apply: true }, { ambiente }).promessa;
      expect(r).toEqual({
        tipo: 'configuracao',
        motivo: 'chamadas-desligadas',
        chaves: ['AMAZON_CHAMADAS'],
      });
      expect(amazon.requisicoes).toHaveLength(0);
    }
    expect(db.operacoes).toBe(0);
  });

  it('an unconnected conta → recusada conta-nao-conectada, zero fetches', async () => {
    seedConta(db, ID);
    const amazon = amazonFalsa();
    const r = await rodar(amazon, { apply: true }).promessa;
    expect(r).toMatchObject({ tipo: 'recusada', motivo: 'conta-nao-conectada' });
    expect(amazon.requisicoes).toHaveLength(0);
  });

  it('an empty or repeated type list is a programming error', async () => {
    contaPronta();
    for (const tipos of [[], [PEDIDO, PEDIDO]]) {
      await expect(rodar(amazonFalsa(), { tipos }).promessa).rejects.toBeInstanceOf(TypeError);
    }
  });
});

describe('executarAssinaturaNotificacoesAmazon — the dry run writes nothing at Amazon', () => {
  it('★ a fresh setup: grantless destinations read, seller subscription read, ZERO POSTs', async () => {
    contaPronta();
    const amazon = amazonFalsa();
    const r = await rodar(amazon).promessa;
    expect(r).toEqual({
      tipo: 'simulada',
      plano: {
        destino: { acao: 'criar', nome: 'amazon-relay-notificacoes' },
        outrosDestinos: 0,
        assinaturas: [{ tipo: PEDIDO, acao: 'criar' }],
      },
    });
    expect(posts(amazon)).toHaveLength(0);
    // Which credential each read carried: the app's for the destinations, the seller's for the subscription.
    const destinos = amazon.requisicoes.find((x) => x.url.pathname.endsWith('/destinations'));
    const assinatura = amazon.requisicoes.find((x) => x.url.pathname.includes('/subscriptions/'));
    expect(destinos?.token).toBe(TOKEN_SEM_CONCESSAO);
    expect(assinatura?.token).toBe(ACCESS_TOKEN_A);
    expect(assinatura?.url.searchParams.get('payloadVersion')).toBe('1.0');
    // The grantless exchange: exactly four form fields, the notifications scope.
    const [troca] = trocas(amazon, 'client_credentials');
    expect([...troca!.form.keys()].sort()).toEqual([
      'client_id',
      'client_secret',
      'grant_type',
      'scope',
    ]);
    expect(troca!.form.get('scope')).toBe('sellingpartnerapi::notifications');
    expect(resultadoAssinaturaOk(r)).toBe(true);
  });

  it('--com-feeds also reads FEED_PROCESSING_FINISHED at its own payload version', async () => {
    contaPronta();
    const amazon = amazonFalsa();
    const r = await rodar(amazon, { tipos: [PEDIDO, FEED] }).promessa;
    expect(r).toMatchObject({
      tipo: 'simulada',
      plano: { assinaturas: [{ tipo: PEDIDO }, { tipo: FEED }] },
    });
    const versoes = amazon.requisicoes
      .filter((x) => x.url.pathname.includes('/subscriptions/'))
      .map(
        (x) => `${x.url.pathname.split('/').at(-1)!}@${x.url.searchParams.get('payloadVersion')!}`,
      );
    expect(versoes).toEqual(['ORDER_CHANGE@1.0', 'FEED_PROCESSING_FINISHED@2020-09-04']);
  });
});

describe('executarAssinaturaNotificacoesAmazon — --apply', () => {
  it('★ a fresh setup: creates the destination (grantless), then the subscription (seller) on it, and reads both back', async () => {
    contaPronta();
    const amazon = amazonFalsa();
    const r = await rodar(amazon, { apply: true }).promessa;
    const [criarDestino, criarAssinatura] = posts(amazon);
    expect(posts(amazon)).toHaveLength(2);
    expect(criarDestino!.url.pathname).toBe('/notifications/v1/destinations');
    expect(criarDestino!.token).toBe(TOKEN_SEM_CONCESSAO);
    expect(criarDestino!.corpo).toEqual({
      name: 'amazon-relay-notificacoes',
      resourceSpecification: { sqs: { arn: ARN } },
    });
    const criado = amazon.destinos[0]!.destinationId;
    expect(criarAssinatura!.url.pathname).toBe('/notifications/v1/subscriptions/ORDER_CHANGE');
    expect(criarAssinatura!.token).toBe(ACCESS_TOKEN_A);
    expect(criarAssinatura!.corpo).toEqual({ payloadVersion: '1.0', destinationId: criado });
    expect(r).toMatchObject({
      tipo: 'aplicada',
      confirmacao: {
        destinationId: criado,
        destinoConfirmado: true,
        assinaturas: [{ tipo: PEDIDO, confirmada: true }],
      },
    });
    expect(resultadoAssinaturaOk(r)).toBe(true);
    // ONE grantless exchange for the whole run: the token is reused (it does not expire for an hour).
    expect(trocas(amazon, 'client_credentials')).toHaveLength(1);
  });

  it('idempotent: a second --apply plans nothing and writes nothing', async () => {
    contaPronta();
    const amazon = amazonFalsa();
    await rodar(amazon, { apply: true }).promessa;
    const antes = posts(amazon).length;
    __resetAllReadCaches();
    const r = await rodar(amazon, { apply: true }).promessa;
    expect(r.tipo).toBe('ja-configurada');
    expect(posts(amazon)).toHaveLength(antes);
  });

  it('a destination already on the queue is REUSED: only the subscription is created, on it', async () => {
    contaPronta();
    const amazon = amazonFalsa({ destinos: [destinoNaFila(), destinoNaFila(DESTINO_2, ARN_DLQ)] });
    const r = await rodar(amazon, { apply: true }).promessa;
    expect(posts(amazon).map((p) => p.url.pathname)).toEqual([
      '/notifications/v1/subscriptions/ORDER_CHANGE',
    ]);
    expect(posts(amazon)[0]!.corpo).toEqual({ payloadVersion: '1.0', destinationId: DESTINO_1 });
    expect(r).toMatchObject({
      tipo: 'aplicada',
      plano: { destino: { acao: 'existente', destinationId: DESTINO_1 }, outrosDestinos: 1 },
    });
  });

  it('a subscription on ANOTHER destination stops the run: nothing written, even with --apply', async () => {
    contaPronta();
    const amazon = amazonFalsa({
      destinos: [destinoNaFila()],
      assinaturas: {
        ORDER_CHANGE: {
          subscriptionId: ASSINATURA_1,
          payloadVersion: '1.0',
          destinationId: DESTINO_2,
        },
      },
    });
    const r = await rodar(amazon, { apply: true }).promessa;
    expect(r).toMatchObject({ tipo: 'recusada', motivo: 'assinatura-em-outro-destino' });
    expect(posts(amazon)).toHaveLength(0);
    expect(resultadoAssinaturaOk(r)).toBe(false);
  });

  it('a FILTERED subscription on this destination stops the run: nothing written, never JÁ CONFIGURADA', async () => {
    contaPronta();
    const amazon = amazonFalsa({
      destinos: [destinoNaFila()],
      assinaturas: {
        ORDER_CHANGE: {
          subscriptionId: ASSINATURA_1,
          payloadVersion: '1.0',
          destinationId: DESTINO_1,
          processingDirective: FILTRO,
        },
      },
    });
    const r = await rodar(amazon, { apply: true }).promessa;
    expect(r).toMatchObject({
      tipo: 'recusada',
      motivo: 'assinatura-filtrada',
      plano: { assinaturas: [{ acao: 'filtrada', subscriptionId: ASSINATURA_1 }] },
    });
    expect(posts(amazon)).toHaveLength(0);
    expect(resultadoAssinaturaOk(r)).toBe(false);
    const linhas = linhasDoResultadoAssinatura(r);
    expect(linhas.join('\n')).toContain('COM filtro');
    expect(linhas.at(-1)).toContain('processingDirective');
  });

  it('NEAR-MISS: the same subscription with a null directive is JÁ CONFIGURADA', async () => {
    contaPronta();
    const amazon = amazonFalsa({
      destinos: [destinoNaFila()],
      assinaturas: {
        ORDER_CHANGE: {
          subscriptionId: ASSINATURA_1,
          payloadVersion: '1.0',
          destinationId: DESTINO_1,
          processingDirective: null,
        },
      },
    });
    const r = await rodar(amazon, { apply: true }).promessa;
    expect(r.tipo).toBe('ja-configurada');
    expect(posts(amazon)).toHaveLength(0);
    expect(resultadoAssinaturaOk(r)).toBe(true);
  });

  it('two destinations on the queue: refused, nothing written', async () => {
    contaPronta();
    const amazon = amazonFalsa({ destinos: [destinoNaFila(DESTINO_1), destinoNaFila(DESTINO_2)] });
    const r = await rodar(amazon, { apply: true }).promessa;
    expect(r).toEqual({
      tipo: 'recusada',
      motivo: 'destinos-duplicados',
      plano: null,
      quantos: 2,
    });
    expect(posts(amazon)).toHaveLength(0);
  });

  it('a read-back that names another destination is NOT confirmed (exit code non-zero)', async () => {
    contaPronta();
    let apos = false;
    const amazon = amazonFalsa(
      { destinos: [destinoNaFila()] },
      {
        sobrescrever: (r) => {
          // Only an SP-API write starts the read-back (the LWA exchange is a POST too).
          if (r.metodo === 'POST' && r.url.href !== URL_TOKEN_LWA) apos = true;
          if (apos && r.metodo === 'GET' && r.url.pathname.includes('/subscriptions/')) {
            return respostaJson(200, {
              payload: {
                subscriptionId: ASSINATURA_1,
                payloadVersion: '1.0',
                destinationId: DESTINO_2,
              },
            });
          }
          return null;
        },
      },
    );
    const r = await rodar(amazon, { apply: true }).promessa;
    expect(r).toMatchObject({
      tipo: 'aplicada',
      confirmacao: { destinoConfirmado: true, assinaturas: [{ confirmada: false }] },
    });
    expect(resultadoAssinaturaOk(r)).toBe(false);
  });

  it('a read-back that answers a FILTERED subscription on the right destination is NOT confirmed', async () => {
    contaPronta();
    let apos = false;
    const amazon = amazonFalsa(
      { destinos: [destinoNaFila()] },
      {
        sobrescrever: (r) => {
          if (r.metodo === 'POST' && r.url.href !== URL_TOKEN_LWA) apos = true;
          if (apos && r.metodo === 'GET' && r.url.pathname.includes('/subscriptions/')) {
            return respostaJson(200, {
              payload: {
                subscriptionId: ASSINATURA_1,
                payloadVersion: '1.0',
                destinationId: DESTINO_1,
                processingDirective: FILTRO,
              },
            });
          }
          return null;
        },
      },
    );
    const r = await rodar(amazon, { apply: true }).promessa;
    expect(r).toMatchObject({
      tipo: 'aplicada',
      confirmacao: { destinoConfirmado: true, assinaturas: [{ confirmada: false }] },
    });
    expect(resultadoAssinaturaOk(r)).toBe(false);
  });

  it('a 500 on the subscription write propagates, and the write is sent ONCE (it may have landed)', async () => {
    contaPronta();
    const amazon = amazonFalsa(
      { destinos: [destinoNaFila()] },
      {
        sobrescrever: (r) =>
          r.metodo === 'POST' && r.url.pathname.includes('/subscriptions/')
            ? respostaJson(500, { errors: [{ code: 'InternalFailure', message: 'x' }] })
            : null,
      },
    );
    await expect(rodar(amazon, { apply: true }).promessa).rejects.toBeInstanceOf(AmazonHttpError);
    expect(posts(amazon)).toHaveLength(1);
  });

  it('a 403 on the grantless read re-mints the app token ONCE and retries ONCE', async () => {
    contaPronta();
    let recusou = false;
    const amazon = amazonFalsa(
      {},
      {
        sobrescrever: (r) => {
          if (!recusou && r.url.pathname.endsWith('/destinations')) {
            recusou = true;
            return respostaJson(403, { errors: [{ code: 'Unauthorized', message: 'x' }] });
          }
          return null;
        },
      },
    );
    const r = await rodar(amazon).promessa;
    expect(r.tipo).toBe('simulada');
    expect(trocas(amazon, 'client_credentials')).toHaveLength(2);
  });
});

describe('the call lines and the report never carry the queue ARN', () => {
  it('★ the grantless exchange says lwa-sem-concessao under this flow; NO line, report or result names the AWS account', async () => {
    contaPronta();
    const amazon = amazonFalsa();
    const { promessa, linhas } = rodar(amazon, { apply: true });
    const r = await promessa;
    const chamadas = linhasDeChamada(linhas);
    const troca = chamadas.find((l) => l.operacao === 'trocarCredenciaisCliente');
    expect(troca).toMatchObject({
      credencial: 'lwa-sem-concessao',
      fluxo: FLUXO_ASSINATURA_NOTIFICACOES_AMAZON,
      conta: ID,
    });
    // The grantless SP-API calls carry no ref version, so no excerpt at all.
    for (const l of chamadas.filter(
      (c) => String(c.operacao).endsWith('Destination') || c.operacao === 'getDestinations',
    )) {
      expect(l.trechoCorpo, String(l.operacao)).toBeNull();
    }
    // Anti-vacuity: the account really was in the traffic.
    expect(JSON.stringify(amazon.requisicoes.map((x) => x.corpo))).toContain(CONTA_AWS);
    expect(JSON.stringify(linhas)).not.toContain(CONTA_AWS);
    expect(JSON.stringify(r)).not.toContain(CONTA_AWS);
    expect(linhasDoResultadoAssinatura(r).join('\n')).not.toContain(CONTA_AWS);
    expect(JSON.stringify(linhas)).not.toContain(SPID_A);
    expect(JSON.stringify(linhas)).not.toContain(TOKEN_SEM_CONCESSAO);
  });
});

describe('linhasDoResultadoAssinatura', () => {
  it('every result kind prints at least one line and ends with its verdict', () => {
    const plano = {
      destino: { acao: 'criar' as const, nome: 'amazon-relay-notificacoes' },
      outrosDestinos: 0,
      assinaturas: [{ tipo: PEDIDO, acao: 'criar' as const }],
    };
    const casos: ResultadoAssinaturaNotificacoesAmazon[] = [
      { tipo: 'configuracao', motivo: 'lwa-ausente', chaves: ['AMAZON_LWA_CLIENT_ID'] },
      { tipo: 'recusada', motivo: 'arn-da-dlq', plano: null, quantos: null },
      { tipo: 'simulada', plano },
      { tipo: 'ja-configurada', plano },
    ];
    for (const c of casos) {
      const linhas = linhasDoResultadoAssinatura(c);
      expect(linhas.length, c.tipo).toBeGreaterThan(0);
    }
    expect(linhasDoResultadoAssinatura(casos[1]!).at(-1)).toContain('DLQ');
    expect(linhasDoResultadoAssinatura(casos[2]!).at(-1)).toContain('--apply');
  });
});
