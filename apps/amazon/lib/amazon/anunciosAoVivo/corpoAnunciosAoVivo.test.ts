/**
 * The live read's body, END TO END over a scripted Amazon: the real context, batched reader, calls,
 * row reading and turn; only the network, the clock, the sleeps and Firestore are fakes. ★ marks
 * the rules a screen depends on: a SKU nobody read is never `ausente`, what was read is kept, a
 * failure of ours is never hidden in a row, and one read runs at a time.
 *
 * The script answers only the datasets a call asked for, as Amazon does.
 *
 * After every test: one `resposta` line per request, no place left taken, no Firestore write (but
 * the context's own token, where a test says so), no secret or seller id in any line, and no SKU,
 * title or value in this flow's own lines (the shared call line keeps a SKU, by its own rules).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import {
  AmazonConfigError,
  CAMINHO_LISTINGS,
  MARKETPLACE_ID_BR,
} from '@delfrance/integrations-amazon-sp-api';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_ANUNCIOS_AO_VIVO_AMAZON as CODIGO,
  ESTADO_ANUNCIO_AO_VIVO_AMAZON as ESTADO,
  MAX_SKUS_ANUNCIOS_AO_VIVO_AMAZON,
  MOTIVO_ANUNCIOS_AO_VIVO_AMAZON as MOTIVO,
  type RespostaAnunciosAoVivoAmazon,
  codigoErroAnunciosAoVivoAmazonSchema,
  erroAnunciosAoVivoAmazonSchema,
  respostaAnunciosAoVivoAmazonSchema,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON } from '../core/valvulas';
import type { AmbienteAmazon } from '../env';
import { DADOS_ANUNCIO_AO_VIVO_AMAZON } from '../listings/anuncioAoVivo';
import {
  INTERVALO_BUSCAS_LISTINGS_AMAZON_MS,
  INTERVALO_GETS_LISTINGS_AMAZON_MS,
} from '../listings/leituraLoteListings';
import { FalhaTarefaAmazonError } from '../notificacoes/notificacao';
import { FakeDb, asDb, grpc } from '../testing/fakeDb';
import {
  AGORA_MS,
  AMBIENTE_LIGADO,
  SEGREDOS,
  SPID_A,
  caminhoCredencial,
  erroLwa,
  espiaoDeFetch,
  loggerEspiao,
  respostaJson,
  seedConta,
  seedCredencial,
  textoDe,
  tokenDeAcesso,
} from '../testing/fixtures';
import {
  type DepsAnunciosAoVivoAmazon,
  FASE_RESPOSTA_AO_VIVO,
  MAX_CORPO_AO_VIVO_BYTES,
  PRAZO_LEITURA_AO_VIVO_MS,
  type ResultadoAnunciosAoVivoAmazon,
  STATUS_DO_CODIGO_AO_VIVO_AMAZON,
  responderAnunciosAoVivoAmazon,
} from './corpoAnunciosAoVivo';
import { ESPERA_DA_VEZ_AO_VIVO_MS, MAX_PEDIDOS_AO_VIVO, pedidosAoVivoEmCurso } from './vezAoVivo';

const CONTA = 'conta-amz-ao-vivo';
const CAMINHO_BUSCA = `${CAMINHO_LISTINGS}/${SPID_A}`;
const AMBIENTE_EDITOR: AmbienteAmazon = {
  ...AMBIENTE_LIGADO,
  [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: 'on',
};
const TITULO = 'Titulo plantado do anuncio';
const VALOR = 'valor-plantado-do-atributo';

/* -------------------------------------------------------------------------- */
/*                                 the scenario                               */
/* -------------------------------------------------------------------------- */

/** One listings call Amazon received: a search (its SKUs, in order) or the GET of one SKU. */
interface Chamada {
  readonly tipo: 'busca' | 'get';
  readonly skus: readonly string[];
  /** The datasets it asked for. */
  readonly dados: readonly string[];
  readonly emMs: number;
}

interface Espera {
  readonly ms: number;
  readonly acabar: () => void;
}

let db: FakeDb;
let log: ReturnType<typeof loggerEspiao>;
let ambiente: AmbienteAmazon;
let relogio: number;
/** Amazon's catalogue: SKU → its listing. A SKU absent here GETs a 404. */
let amazon: Map<string, Record<string, unknown>>;
/** SKUs a search leaves out although Amazon lists them. */
let omitidos: Set<string>;
/** The searches that say they are cut. */
let cortadas: number;
/** What a call answers instead: by SKU for a GET, `*` for every search. */
let falhas: Map<string, () => Response>;
/** Runs when Amazon receives a call, before it answers. */
let aoChamar: (c: Chamada) => void | Promise<void>;
let chamadas: Chamada[];
let lwa: number;
let respostaLwa: () => Response;
let esperas: number[];
/** The waits for the turn, ended by hand. */
let esperasDaVez: Espera[];
let aberturasDoDb: number;
let requisicoes: number;
/** Whether the context may store a refreshed token in this test. */
let renovaToken: boolean;
let fetchEspiao: typeof globalThis.fetch;

function listing(sku: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sku,
    summaries: [
      {
        marketplaceId: MARKETPLACE_ID_BR,
        asin: 'B0TESTE0001',
        productType: 'TIPO_TESTE',
        itemName: TITULO,
        status: ['BUYABLE'],
      },
    ],
    attributes: { campo_de_teste: [{ value: VALOR, marketplace_id: MARKETPLACE_ID_BR }] },
    ...over,
  };
}

/** `n` SKUs `SKU-AV-01`…, each listed on Amazon. */
function varios(n: number): string[] {
  const skus = Array.from({ length: n }, (_v, i) => `SKU-AV-${String(i + 1).padStart(2, '0')}`);
  for (const sku of skus) amazon.set(sku, listing(sku));
  return skus;
}

const deps = (over: Partial<DepsAnunciosAoVivoAmazon> = {}): DepsAnunciosAoVivoAmazon => ({
  ambiente,
  db: () => {
    aberturasDoDb += 1;
    return asDb(db);
  },
  agora: () => relogio,
  esperar: (ms) => {
    esperas.push(ms);
    relogio += ms;
    return Promise.resolve();
  },
  esperarVez: (ms) =>
    new Promise<void>((acabar) => {
      esperasDaVez.push({ ms, acabar });
    }),
  logger: log.logger,
  fetch: fetchEspiao,
  gerarCorrelationId: () => 'corr-ao-vivo-teste',
  ...over,
});

const requisicao = (corpo: BodyInit, signal?: AbortSignal) =>
  new Request('http://localhost:3011/api/marketplace/amazon/anuncios-ao-vivo', {
    method: 'POST',
    body: corpo,
    ...(signal === undefined ? {} : { signal }),
    ...(corpo instanceof ReadableStream ? { duplex: 'half' } : {}),
  } as RequestInit);

function pedirTexto(
  corpo: string,
  over?: Partial<DepsAnunciosAoVivoAmazon>,
  signal?: AbortSignal,
): Promise<ResultadoAnunciosAoVivoAmazon> {
  requisicoes += 1;
  return responderAnunciosAoVivoAmazon(requisicao(corpo, signal), deps(over));
}

const pedir = (
  skus: readonly string[],
  over?: Partial<DepsAnunciosAoVivoAmazon>,
  signal?: AbortSignal,
) => pedirTexto(JSON.stringify({ integracaoId: CONTA, skus }), over, signal);

/** The 200, as the web reads it: through the wire and the contract. */
function lida(r: ResultadoAnunciosAoVivoAmazon): RespostaAnunciosAoVivoAmazon {
  expect(r.status, textoDe(r.corpo)).toBe(200);
  return respostaAnunciosAoVivoAmazonSchema.parse(JSON.parse(JSON.stringify(r.corpo)));
}

/** A coded error, through the wire and the contract. */
function erro(r: ResultadoAnunciosAoVivoAmazon, status: 400 | 503) {
  expect(r.status, textoDe(r.corpo)).toBe(status);
  const corpo = erroAnunciosAoVivoAmazonSchema.parse(JSON.parse(JSON.stringify(r.corpo)));
  expect(corpo.error.length).toBeGreaterThan(20);
  return corpo;
}

const resumo = (r: ResultadoAnunciosAoVivoAmazon) =>
  lida(r).anuncios.map((a) => (a.motivo === null ? a.estado : `${a.estado}/${a.motivo}`));

const respostas = () =>
  log.linhas.filter(
    (l) => l.meta?.evento === 'anuncios-ao-vivo' && l.meta?.fase === FASE_RESPOSTA_AO_VIVO,
  );
/** The one `resposta` line of a test that made one request. */
function linha() {
  expect(respostas()).toHaveLength(1);
  return respostas()[0];
}

const buscas = () => chamadas.filter((c) => c.tipo === 'busca');
const gets = () => chamadas.filter((c) => c.tipo === 'get');
const erroHttp = (status: number) => () =>
  respostaJson(status, { errors: [{ code: 'X', message: VALOR }] });

/** Lets every pending promise run, the turn's included. */
async function assentar(): Promise<void> {
  for (let i = 0; i < 25; i += 1) await new Promise<void>((r) => setImmediate(r));
}

/** Nothing was read, asked, nor even opened. */
function nadaFeito() {
  expect(aberturasDoDb).toBe(0);
  expect(db.operacoes).toBe(0);
  expect(chamadas).toEqual([]);
  expect(lwa).toBe(0);
}

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  db = new FakeDb();
  seedConta(db, CONTA, { selling_partner_id: SPID_A });
  seedCredencial(db, CONTA);
  log = loggerEspiao();
  ambiente = AMBIENTE_EDITOR;
  relogio = AGORA_MS;
  amazon = new Map();
  omitidos = new Set();
  cortadas = 0;
  falhas = new Map();
  aoChamar = () => undefined;
  chamadas = [];
  lwa = 0;
  respostaLwa = tokenDeAcesso;
  esperas = [];
  esperasDaVez = [];
  aberturasDoDb = 0;
  requisicoes = 0;
  renovaToken = false;
  fetchEspiao = espiaoDeFetch(async (c) => {
    const url = new URL(c.url);
    if (url.pathname === '/auth/o2/token') {
      lwa += 1;
      return respostaLwa();
    }
    if (c.metodo !== 'GET') throw new Error(`método não roteirizado: ${c.metodo}`);
    const dados = (url.searchParams.get('includedData') ?? '').split(',');
    const comOsDados = (item: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(item).filter(([k]) => k === 'sku' || dados.includes(k)));
    if (url.pathname === CAMINHO_BUSCA) {
      const skus = (url.searchParams.get('identifiers') ?? '').split(',');
      const chamada: Chamada = { tipo: 'busca', skus, dados, emMs: relogio };
      chamadas.push(chamada);
      await aoChamar(chamada);
      const falha = falhas.get('*');
      if (falha !== undefined) return falha();
      // Amazon answers in its own order: the reverse of the asked one.
      const items = skus.filter((s) => amazon.has(s) && !omitidos.has(s)).reverse();
      const cortada = cortadas > 0;
      if (cortada) cortadas -= 1;
      return respostaJson(200, {
        numberOfResults: items.length + (cortada ? 1 : 0),
        items: items.map((s) => comOsDados(amazon.get(s) ?? {})),
      });
    }
    if (!url.pathname.startsWith(`${CAMINHO_BUSCA}/`)) {
      throw new Error(`rota não roteirizada: ${url.pathname}`);
    }
    const sku = decodeURIComponent(url.pathname.slice(CAMINHO_BUSCA.length + 1));
    const chamada: Chamada = { tipo: 'get', skus: [sku], dados, emMs: relogio };
    chamadas.push(chamada);
    await aoChamar(chamada);
    const falha = falhas.get(sku);
    if (falha !== undefined) return falha();
    const corpo = amazon.get(sku);
    return corpo === undefined ? erroHttp(404)() : respostaJson(200, comOsDados(corpo));
  }).fetch;
  vi.stubGlobal('fetch', () => Promise.reject(new Error('teste: nenhuma chamada de rede')));
});

afterEach(() => {
  vi.unstubAllGlobals();
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  expect(pedidosAoVivoEmCurso()).toBe(0);
  expect(respostas()).toHaveLength(requisicoes);
  const todas = log.linhas.map((l) => textoDe(l)).join('\n');
  for (const plantado of [SPID_A, ...SEGREDOS]) expect(todas, plantado).not.toContain(plantado);
  const nossas = log.linhas
    .filter((l) => l.meta?.evento === 'anuncios-ao-vivo')
    .map((l) => textoDe(l))
    .join('\n');
  for (const plantado of [TITULO, VALOR, 'SKU']) expect(nossas, plantado).not.toContain(plantado);
  expect(db.escritas.map((e) => e.caminho)).toEqual(
    renovaToken ? expect.arrayContaining([caminhoCredencial(CONTA)]) : [],
  );
});

/* -------------------------------------------------------------------------- */

describe('★ the refusals before the turn: nothing read, nothing asked', () => {
  const LONGO = 'x'.repeat(81);
  it.each<[string, string, string[]]>([
    ['not JSON', 'integracaoId=x', ['corpo']],
    ['no conta', JSON.stringify({ skus: ['SKU-1'] }), ['integracaoId']],
    ['no SKU', JSON.stringify({ integracaoId: CONTA, skus: [] }), ['skus']],
    [
      '21 SKUs',
      JSON.stringify({ integracaoId: CONTA, skus: Array.from({ length: 21 }, (_v, i) => `S${i}`) }),
      ['skus'],
    ],
    ['a repeated SKU', JSON.stringify({ integracaoId: CONTA, skus: ['S', 'S'] }), ['skus']],
    ['a long SKU', JSON.stringify({ integracaoId: CONTA, skus: ['S', LONGO] }), ['skus.1']],
    [
      'an extra key',
      JSON.stringify({ integracaoId: CONTA, skus: ['S'], extra: 1, 'SKU-9': 2 }),
      ['<chave>', 'extra'],
    ],
  ])('%s ⇒ 400 with the field paths', async (_c, corpo, issues) => {
    // The editor off as well: the body comes first.
    ambiente = AMBIENTE_LIGADO;
    const r = erro(await pedirTexto(corpo), 400);
    expect(r).toMatchObject({ code: CODIGO.CORPO_INVALIDO, issues });
    nadaFeito();
    expect(linha()).toMatchObject({
      nivel: 'info',
      meta: { resultado: 'recusada', codigo: CODIGO.CORPO_INVALIDO, conta: null, pedidos: null },
    });
  });

  it('★ a body that breaks (the client went away) is thrown as it is, with NO line', async () => {
    const quebra = new Error('conexão caiu');
    const fluxo = new ReadableStream<Uint8Array>({
      pull(c) {
        c.error(quebra);
      },
    });
    await expect(responderAnunciosAoVivoAmazon(requisicao(fluxo), deps())).rejects.toBe(quebra);
    expect(log.linhas).toEqual([]);
    nadaFeito();
  });

  it('★ the bound holds the largest valid body; NEAR-MISS: a bigger one is refused', async () => {
    expect(MAX_CORPO_AO_VIVO_BYTES).toBe(16 * 1024);
    // 20 SKUs of 80 units, every one a control character, which JSON escapes to 6 bytes each.
    const skus = Array.from(
      { length: MAX_SKUS_ANUNCIOS_AO_VIVO_AMAZON },
      (_v, i) => String.fromCharCode(1 + i) + '\u0001'.repeat(79),
    );
    const corpo = JSON.stringify({ integracaoId: CONTA, skus });
    expect(Buffer.byteLength(corpo)).toBeLessThan(MAX_CORPO_AO_VIVO_BYTES);
    ambiente = AMBIENTE_LIGADO;
    expect(erro(await pedirTexto(corpo), 503).code).toBe(CODIGO.EDITOR_DESLIGADO);
    const grande = corpo + ' '.repeat(MAX_CORPO_AO_VIVO_BYTES + 1 - Buffer.byteLength(corpo));
    expect(erro(await pedirTexto(grande), 400)).toMatchObject({ issues: ['corpo'] });
    nadaFeito();
  });

  it.each([undefined, '', 'ON', 'on ', 'true', 'dry-run', 'off'])(
    '★ the editor switch %j ⇒ 503, only the exact `on` opens it',
    async (valor) => {
      ambiente = { ...AMBIENTE_LIGADO, [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: valor };
      const r = erro(await pedir(['SKU-1']), 503);
      expect(r.code).toBe(CODIGO.EDITOR_DESLIGADO);
      expect(r.motivo).toBeUndefined();
      nadaFeito();
      expect(linha()).toMatchObject({
        nivel: 'info',
        meta: { resultado: 'recusada', conta: CONTA, pedidos: 1, esperaMs: null },
      });
    },
  );

  it('the read switch off ⇒ the shared code, no Firestore read and no call', async () => {
    ambiente = { ...AMBIENTE_EDITOR, AMAZON_CHAMADAS: undefined };
    const r = erro(await pedir(['SKU-1']), 503);
    expect(r).toEqual({ error: expect.any(String), code: CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS });
    expect(db.operacoes).toBe(0);
    expect(chamadas).toEqual([]);
    expect(linha()).toMatchObject({ nivel: 'info', meta: { resultado: 'recusada' } });
  });

  it('every code has its status', () => {
    expect(Object.keys(STATUS_DO_CODIGO_AO_VIVO_AMAZON).sort()).toEqual(
      [...codigoErroAnunciosAoVivoAmazonSchema.options].sort(),
    );
  });
});

describe('★ a read that finishes', () => {
  it('★ 20 SKUs are ONE search, and the rows come in the order ASKED', async () => {
    const skus = varios(20);
    // Neither sorted nor Amazon's order (which this script reverses).
    const pedidos = [...skus.slice(7), ...skus.slice(0, 7)];
    const r = lida(await pedir(pedidos));
    expect(r.anuncios.map((a) => a.sku)).toEqual(pedidos);
    expect(r.anuncios.every((a) => a.estado === ESTADO.listado && a.motivo === null)).toBe(true);
    expect(chamadas).toHaveLength(1);
    expect(linha()).toMatchObject({
      nivel: 'info',
      meta: {
        resultado: 'lida',
        codigo: null,
        motivo: null,
        conta: CONTA,
        pedidos: 20,
        listados: 20,
        incompletos: 0,
        ausentes: 0,
        naoLidos: 0,
        buscas: 1,
        rebuscas: 0,
        gets: 0,
        esperaMs: 0,
      },
    });
  });

  it('★ the values, the title and the issues arrive as Amazon has them', async () => {
    const issues = [{ code: '1', message: 'Texto de teste', severity: 'ERROR', enforcements: {} }];
    amazon.set('SKU-1', listing('SKU-1', { issues }));
    const [a] = lida(await pedir(['SKU-1'])).anuncios;
    expect(a).toMatchObject({
      sku: 'SKU-1',
      asin: 'B0TESTE0001',
      tipoProduto: 'TIPO_TESTE',
      titulo: TITULO,
      status: ['BUYABLE'],
      atributos: { campo_de_teste: [{ value: VALOR, marketplace_id: MARKETPLACE_ID_BR }] },
      problemas: issues,
    });
  });

  it('★ the search and the single read ask for the five datasets a row is built from', async () => {
    varios(2);
    omitidos.add('SKU-AV-02');
    const r = lida(await pedir(['SKU-AV-01', 'SKU-AV-02']));
    expect(chamadas.map((c) => c.tipo)).toEqual(['busca', 'get']);
    for (const c of chamadas) {
      expect([...c.dados].sort(), c.tipo).toEqual([...DADOS_ANUNCIO_AO_VIVO_AMAZON].sort());
    }
    expect(DADOS_ANUNCIO_AO_VIVO_AMAZON).toHaveLength(5);
    // The script drops what was not asked for.
    expect(r.anuncios.every((a) => a.titulo === TITULO && a.atributos !== null)).toBe(true);
  });

  it('★ EVERY SKU the search missed is asked: 20 new ones are 20 single reads and 20 `ausente`', async () => {
    const skus = varios(20);
    amazon.clear();
    expect(new Set(resumo(await pedir(skus)))).toEqual(new Set([ESTADO.ausente]));
    expect(gets()).toHaveLength(20);
    expect(linha()).toMatchObject({ nivel: 'info', meta: { resultado: 'lida', ausentes: 20 } });
  });

  it('★ a SKU the search missed is asked ALONE: its own 404 is `ausente`; NEAR-MISS: found there, `listado`', async () => {
    varios(3);
    amazon.delete('SKU-AV-02');
    omitidos.add('SKU-AV-03');
    expect(resumo(await pedir(['SKU-AV-01', 'SKU-AV-02', 'SKU-AV-03']))).toEqual([
      ESTADO.listado,
      ESTADO.ausente,
      ESTADO.listado,
    ]);
    expect(gets().map((c) => c.skus[0])).toEqual(['SKU-AV-02', 'SKU-AV-03']);
    expect(linha()).toMatchObject({
      meta: { resultado: 'lida', listados: 2, ausentes: 1, buscas: 1, gets: 2 },
    });
  });

  it('★ a CUT answer is searched again before anything is said of the SKU it left out', async () => {
    varios(2);
    cortadas = 1;
    aoChamar = () => {
      // Left out of the first answer alone.
      if (buscas().length === 1) omitidos.add('SKU-AV-02');
      else omitidos.clear();
    };
    expect(resumo(await pedir(['SKU-AV-01', 'SKU-AV-02']))).toEqual([
      ESTADO.listado,
      ESTADO.listado,
    ]);
    expect(buscas().map((c) => c.skus)).toEqual([['SKU-AV-01', 'SKU-AV-02'], ['SKU-AV-02']]);
    expect(gets()).toEqual([]);
    expect(linha()).toMatchObject({ meta: { buscas: 2, rebuscas: 1 } });
  });

  it('a submission with no summary is `incompleto`, never `ausente`', async () => {
    amazon.set('SKU-1', { sku: 'SKU-1', attributes: {}, issues: [] });
    const r = await pedir(['SKU-1']);
    expect(resumo(r)).toEqual([ESTADO.incompleto]);
    expect(linha()).toMatchObject({ meta: { incompletos: 1, ausentes: 0 } });
  });

  it('★ an item of a SKU nobody asked is no row, and does not stand for the one asked', async () => {
    amazon.set('SKU-1', listing('SKU-1'));
    falhas.set('*', () =>
      respostaJson(200, { numberOfResults: 1, items: [listing('SKU-ALHEIO')] }),
    );
    const r = lida(await pedir(['SKU-1']));
    expect(r.anuncios.map((a) => a.sku)).toEqual(['SKU-1']);
    // Confirmed by its own read.
    expect(gets().map((c) => c.skus[0])).toEqual(['SKU-1']);
  });

  it('★ SKUs no call can carry are `nao-lido` beside good ones, and the read is still `lida`', async () => {
    amazon.set('SKU-1', listing('SKU-1'));
    // Too long for a search, with a slash no path carries; the other two the search takes and
    // misses, and no path carries them (a slash, half of a surrogate pair).
    const semCaminho = `${'x'.repeat(41)}/`;
    expect(resumo(await pedir([semCaminho, 'SKU-1', 'SKU/2', 'SKU\uD800']))).toEqual([
      `${ESTADO.naoLido}/${MOTIVO.semCaminho}`,
      ESTADO.listado,
      `${ESTADO.naoLido}/${MOTIVO.naoConfirmado}`,
      `${ESTADO.naoLido}/${MOTIVO.naoConfirmado}`,
    ]);
    expect(linha()).toMatchObject({
      nivel: 'info',
      meta: { resultado: 'lida', listados: 1, naoLidos: 3, gets: 0 },
    });
  });

  it('★ a read that FINISHED is a 200, also with no SKU read (NEAR-MISS of the 503s below)', async () => {
    const semCaminho = `${'x'.repeat(41)}/`;
    const r = await pedir([semCaminho]);
    expect(resumo(r)).toEqual([`${ESTADO.naoLido}/${MOTIVO.semCaminho}`]);
    expect(chamadas).toEqual([]);
    expect(linha()).toMatchObject({ nivel: 'info', meta: { resultado: 'lida', naoLidos: 1 } });
  });

  it('★ an unread row has nothing but its SKU, its state and why', async () => {
    const semCaminho = `${'x'.repeat(41)}/`;
    expect(lida(await pedir([semCaminho])).anuncios).toEqual([
      {
        sku: semCaminho,
        estado: ESTADO.naoLido,
        motivo: MOTIVO.semCaminho,
        asin: null,
        tipoProduto: null,
        titulo: null,
        status: [],
        atributos: null,
        problemas: null,
        relacao: null,
        imagem: null,
      },
    ]);
  });

  it('a SKU keeps its exact bytes on the wire and in its row', async () => {
    const skus = ['SKU-a', 'SKU-A', 'SKU-é'];
    for (const s of skus) amazon.set(s, listing(s));
    expect(lida(await pedir(skus)).anuncios.map((a) => a.sku)).toEqual(skus);
  });

  it('★ `lidoEmMs` is the clock BEFORE the first listing call; NEAR-MISS: not that of the arrival', async () => {
    varios(1);
    aoChamar = () => {
      relogio += 5_000;
    };
    const r = lida(await pedir(['SKU-AV-01']));
    expect(r.lidoEmMs).toBe(AGORA_MS);
    expect(linha()).toMatchObject({ meta: { duracaoMs: 5_000 } });
    aoChamar = () => undefined;
    relogio = AGORA_MS;
    const contextoLento = () => {
      relogio += 3_000;
      return asDb(db);
    };
    const depois = lida(await pedir(['SKU-AV-01'], { db: contextoLento }));
    expect(depois.lidoEmMs).toBe(AGORA_MS + 3_000);
  });
});

describe('★ a read that stops early', () => {
  it('★ a 429 on the second single read keeps the 18 found and the first one’s row', async () => {
    const skus = varios(20);
    amazon.delete('SKU-AV-19');
    omitidos.add('SKU-AV-20');
    falhas.set('SKU-AV-20', erroHttp(429));
    const r = await pedir(skus);
    expect(resumo(r)).toEqual([
      ...Array.from({ length: 18 }, () => ESTADO.listado),
      ESTADO.ausente,
      `${ESTADO.naoLido}/${MOTIVO.limite}`,
    ]);
    expect(linha()).toMatchObject({
      nivel: 'warn',
      meta: {
        resultado: 'parcial',
        codigo: null,
        motivo: MOTIVO.limite,
        listados: 18,
        ausentes: 1,
        naoLidos: 1,
        buscas: null,
        gets: null,
      },
    });
  });

  it('★ an `ausente` alone is a SKU read: the others are answered beside it', async () => {
    falhas.set('SKU-2', erroHttp(500));
    expect(resumo(await pedir(['SKU-1', 'SKU-2']))).toEqual([
      ESTADO.ausente,
      `${ESTADO.naoLido}/${MOTIVO.transitorio}`,
    ]);
  });

  it('★ what the read had already decided keeps its own word; what no call can carry says so', async () => {
    amazon.set('SKU-1', listing('SKU-1'));
    falhas.set('SKU-Z', erroHttp(429));
    // Sorted: `SKU, 3` is read first, then `SKU-Z` fails, and the last two are never looked at.
    const semChamada = `${'x'.repeat(41)}/`;
    expect(resumo(await pedir(['SKU-1', 'SKU-Z', semChamada, 'SKU, 3', 'u, 4']))).toEqual([
      ESTADO.listado,
      `${ESTADO.naoLido}/${MOTIVO.limite}`,
      `${ESTADO.naoLido}/${MOTIVO.semCaminho}`,
      ESTADO.ausente,
      `${ESTADO.naoLido}/${MOTIVO.limite}`,
    ]);
    expect(gets().map((c) => c.skus[0])).toEqual(['SKU, 3', 'SKU-Z']);
  });

  it('★ a decided `nao-confirmado` is not overwritten by the failure that came after it', async () => {
    amazon.set('SKU-1', listing('SKU-1'));
    // Sorted: `SKU/2` is decided before `SKUZ` is asked.
    falhas.set('SKUZ', erroHttp(429));
    expect(resumo(await pedir(['SKU-1', 'SKU/2', 'SKUZ']))).toEqual([
      ESTADO.listado,
      `${ESTADO.naoLido}/${MOTIVO.naoConfirmado}`,
      `${ESTADO.naoLido}/${MOTIVO.limite}`,
    ]);
  });

  it('★ a SKU with no path that a search still carries is NOT `sem-caminho`: its second search failed', async () => {
    amazon.set('SKU-1', listing('SKU-1'));
    omitidos.add('SKU/2');
    cortadas = 1;
    aoChamar = (c) => {
      if (c.skus.length === 1) falhas.set('*', erroHttp(429));
    };
    expect(resumo(await pedir(['SKU-1', 'SKU/2']))).toEqual([
      ESTADO.listado,
      `${ESTADO.naoLido}/${MOTIVO.limite}`,
    ]);
    expect(buscas().map((c) => c.skus)).toEqual([['SKU-1', 'SKU/2'], ['SKU/2']]);
  });

  it('★ with NOTHING read, the 503 of the stop: a search that finds none, then a failed single read', async () => {
    falhas.set('SKU-1', erroHttp(429));
    const r = erro(await pedir(['SKU-1', 'SKU-2']), 503);
    expect(r).toMatchObject({ code: CODIGO.AMAZON_INDISPONIVEL, motivo: MOTIVO.limite });
    expect(linha()).toMatchObject({
      nivel: 'warn',
      meta: { resultado: 'recusada', motivo: MOTIVO.limite, listados: null },
    });
  });

  it('★ `nao-confirmado` is not a SKU read: beside a failure alone, still the 503', async () => {
    falhas.set('SKUZ', erroHttp(500));
    expect(erro(await pedir(['SKU/2', 'SKUZ']), 503).motivo).toBe(MOTIVO.transitorio);
  });

  it('★ the deadline: what was read stays, the rest says `prazo`, and no call starts after it', async () => {
    varios(3);
    omitidos = new Set(['SKU-AV-02', 'SKU-AV-03']);
    aoChamar = (c) => {
      // The first single read ends at the deadline itself.
      if (c.tipo === 'get') relogio = AGORA_MS + PRAZO_LEITURA_AO_VIVO_MS;
    };
    expect(resumo(await pedir(['SKU-AV-01', 'SKU-AV-02', 'SKU-AV-03']))).toEqual([
      ESTADO.listado,
      ESTADO.listado,
      `${ESTADO.naoLido}/${MOTIVO.prazo}`,
    ]);
    expect(gets()).toHaveLength(1);
    expect(linha()).toMatchObject({
      nivel: 'warn',
      meta: { resultado: 'parcial', motivo: MOTIVO.prazo, buscas: 1, gets: 1 },
    });
  });

  it('★ the deadline is exact: at its last ms a call still starts; NEAR-MISS: at the deadline, none', async () => {
    for (const [sobra, motivo] of [
      [1, null],
      [0, MOTIVO.prazo],
    ] as const) {
      relogio = AGORA_MS;
      chamadas = [];
      varios(1);
      omitidos = new Set(['SKU-AV-01']);
      aoChamar = (c) => {
        if (c.tipo === 'busca') relogio += PRAZO_LEITURA_AO_VIVO_MS - sobra;
      };
      const r = await pedir(['SKU-AV-01']);
      if (motivo === null) expect(resumo(r)).toEqual([ESTADO.listado]);
      else {
        const e = erro(r, 503);
        expect(e).toMatchObject({ code: CODIGO.AMAZON_INDISPONIVEL, motivo });
        expect(e.error).toMatch(/tempo esgotado\)\. Tente de novo\.$/);
        expect(gets()).toEqual([]);
      }
    }
  });

  it('★ the clock starts with the turn and BEFORE the context: what the context took is spent', async () => {
    varios(1);
    const demorado = () => {
      relogio += PRAZO_LEITURA_AO_VIVO_MS;
      return asDb(db);
    };
    const r = erro(await pedir(['SKU-AV-01'], { db: demorado }), 503);
    expect(r.motivo).toBe(MOTIVO.prazo);
    expect(chamadas).toEqual([]);
  });

  it('the calls keep the reader’s pace', async () => {
    varios(3);
    cortadas = 1;
    omitidos = new Set(['SKU-AV-02', 'SKU-AV-03']);
    await pedir(['SKU-AV-01', 'SKU-AV-02', 'SKU-AV-03']);
    const emMs = chamadas.map((c) => c.emMs - AGORA_MS);
    const b = INTERVALO_BUSCAS_LISTINGS_AMAZON_MS;
    expect(emMs).toEqual([0, b, 2 * b, 2 * b, 2 * b + INTERVALO_GETS_LISTINGS_AMAZON_MS]);
  });
});

describe('★ each failure’s code and reason', () => {
  const TENTE = /^A Amazon não respondeu .*Tente de novo\.$/;
  const NAO_ADIANTA = /^A Amazon recusou .*Tentar de novo não deve resolver\.$/;
  const A_CONTA = /^A conta da Amazon /;
  const semLista = () => respostaJson(200, { numberOfResults: 1, items: 'x' });
  const semRede = () => {
    throw new TypeError('fetch failed');
  };
  it.each<[string, () => Response, string, string, RegExp]>([
    ['429', erroHttp(429), CODIGO.AMAZON_INDISPONIVEL, MOTIVO.limite, TENTE],
    ['500', erroHttp(500), CODIGO.AMAZON_INDISPONIVEL, MOTIVO.transitorio, TENTE],
    ['the network', semRede, CODIGO.AMAZON_INDISPONIVEL, MOTIVO.transitorio, TENTE],
    ['400', erroHttp(400), CODIGO.AMAZON_INDISPONIVEL, MOTIVO.http, NAO_ADIANTA],
    // ⚠️ A 404 of the SEARCH says nothing of a SKU: never `ausente`.
    ['404 of the search', erroHttp(404), CODIGO.AMAZON_INDISPONIVEL, MOTIVO.http, NAO_ADIANTA],
    ['a strange shape', semLista, CODIGO.AMAZON_INDISPONIVEL, MOTIVO.respostaIlegivel, NAO_ADIANTA],
    ['403 twice', erroHttp(403), CODIGO.CONTA_INDISPONIVEL, MOTIVO.authSpApi, A_CONTA],
  ])(
    'the search answers %s: the code, the reason, and whether trying again helps',
    async (_c, falha, code, motivo, frase) => {
      renovaToken = motivo === MOTIVO.authSpApi;
      falhas.set('*', falha);
      const r = erro(await pedir(['SKU-1']), 503);
      expect(r).toMatchObject({ code, motivo });
      expect(r.error).toMatch(frase);
      expect(linha()).toMatchObject({
        nivel: 'warn',
        meta: { resultado: 'recusada', codigo: code, motivo },
      });
      expect(gets()).toEqual([]);
    },
  );

  it('LWA refuses the stale token’s refresh ⇒ `auth-lwa`, no listing call', async () => {
    seedCredencial(db, CONTA, { expirationDate: AGORA_MS - 1 });
    respostaLwa = () => erroLwa(400, 'invalid_grant');
    expect(erro(await pedir(['SKU-1']), 503)).toMatchObject({
      code: CODIGO.CONTA_INDISPONIVEL,
      motivo: MOTIVO.authLwa,
    });
    expect(chamadas).toEqual([]);
  });

  it.each<[string, () => void, string]>([
    [
      'no such conta',
      () => {
        db = new FakeDb();
      },
      MOTIVO.contaIndisponivel,
    ],
    [
      'an inactive conta',
      () => {
        seedConta(db, CONTA, { selling_partner_id: SPID_A, ativo: false });
      },
      MOTIVO.contaInativa,
    ],
    [
      'a conta never connected',
      () => {
        seedConta(db, CONTA, { selling_partner_id: null });
      },
      MOTIVO.contaIndisponivel,
    ],
    [
      'a seller id no call may name',
      () => {
        seedConta(db, CONTA, { selling_partner_id: 'A B' });
      },
      MOTIVO.contaIndisponivel,
    ],
    [
      'no credential',
      () => {
        db = new FakeDb();
        seedConta(db, CONTA, { selling_partner_id: SPID_A });
      },
      MOTIVO.contaIndisponivel,
    ],
    [
      'a parked credential',
      () => {
        seedCredencial(db, CONTA, { reconexaoPendente: { status: 403, desdeMs: AGORA_MS } });
      },
      MOTIVO.contaIndisponivel,
    ],
  ])('%s ⇒ the conta’s 503, no call', async (_c, preparar, motivo) => {
    preparar();
    expect(erro(await pedir(['SKU-1']), 503)).toMatchObject({
      code: CODIGO.CONTA_INDISPONIVEL,
      motivo,
      error: expect.stringMatching(A_CONTA) as string,
    });
    expect(chamadas).toEqual([]);
    expect(linha()).toMatchObject({ nivel: 'warn', meta: { motivo } });
  });
});

describe('★ a failure of OURS is a 500, never a row', () => {
  it('★ Firestore fails in the middle, with 18 SKUs in hand: thrown, ONE ERROR line, no partial answer', async () => {
    const skus = varios(20);
    omitidos = new Set(['SKU-AV-19', 'SKU-AV-20']);
    const falha = grpc(14, 'UNAVAILABLE');
    aoChamar = (c) => {
      // The next call re-reads the credential.
      if (c.tipo === 'busca') db.falharLeitura(caminhoCredencial(CONTA), falha);
    };
    await expect(pedir(skus)).rejects.toBe(falha);
    expect(linha()).toMatchObject({
      nivel: 'error',
      meta: { resultado: 'falhou', codigo: null, motivo: 'Firestore/14' },
    });
  });

  it('the LWA pair missing from the deploy', async () => {
    ambiente = { ...AMBIENTE_EDITOR, AMAZON_LWA_CLIENT_SECRET: undefined };
    await expect(pedir(['SKU-1'])).rejects.toThrow();
    expect(linha()).toMatchObject({
      nivel: 'error',
      meta: { resultado: 'falhou', motivo: 'ConfigAmazonAusenteError' },
    });
  });

  it('★ an error of the package leaves without its text; NEAR-MISS: a bug leaves as itself, unnamed in the line', async () => {
    const doPacote = new AmazonConfigError('quantidade', {
      operacao: VALOR,
      refCredencial: null,
    });
    const saida = await pedir(['SKU-1'], {
      gerarCorrelationId: () => {
        throw doPacote;
      },
    }).then(
      () => null,
      (err: unknown) => err,
    );
    expect(saida).toBeInstanceOf(FalhaTarefaAmazonError);
    expect(textoDe(saida)).not.toContain(VALOR);
    const bug = new RangeError(VALOR);
    await expect(
      pedir(['SKU-1'], {
        gerarCorrelationId: () => {
          throw bug;
        },
      }),
    ).rejects.toBe(bug);
    expect(respostas().map((l) => l.meta?.motivo)).toEqual(['AmazonConfigError', '<outro>']);
  });
});

describe('★ one read at a time', () => {
  /** Holds every search until released, one release each, in order. */
  function segurarBuscas(): (() => void)[] {
    const soltar: (() => void)[] = [];
    aoChamar = (c) =>
      c.tipo === 'get'
        ? undefined
        : new Promise<void>((r) => {
            soltar.push(r);
          });
    return soltar;
  }

  it('★ the second request reads nothing before the first one answered', async () => {
    varios(2);
    const soltar = segurarBuscas();
    const um = pedir(['SKU-AV-01']);
    const dois = pedir(['SKU-AV-02']);
    await assentar();
    expect(aberturasDoDb).toBe(1);
    expect(buscas().map((c) => c.skus[0])).toEqual(['SKU-AV-01']);
    relogio += 19_000;
    soltar[0]?.();
    await um;
    await assentar();
    expect(buscas().map((c) => c.skus[0])).toEqual(['SKU-AV-01', 'SKU-AV-02']);
    soltar[1]?.();
    expect(resumo(await dois)).toEqual([ESTADO.listado]);
    expect(respostas().map((l) => l.meta?.esperaMs)).toEqual([0, 19_000]);
  });

  it('★ the 45 s start with the TURN, not with the request', async () => {
    varios(2);
    omitidos.add('SKU-AV-02');
    const soltar = segurarBuscas();
    const um = pedir(['SKU-AV-01']);
    const dois = pedir(['SKU-AV-02']);
    await assentar();
    relogio += 19_000;
    soltar[0]?.();
    await um;
    await assentar();
    relogio += PRAZO_LEITURA_AO_VIVO_MS - 1;
    soltar[1]?.();
    // Its single read still started, 64 s after it arrived.
    expect(resumo(await dois)).toEqual([ESTADO.listado]);
    expect(gets()).toHaveLength(1);
  });

  it('★ a read that throws a 500, and one that ends in a 503, hand the turn on', async () => {
    varios(1);
    const falha = grpc(14, 'UNAVAILABLE');
    db.falharLeitura(caminhoCredencial(CONTA), falha);
    const um = pedir(['SKU-AV-01']);
    const dois = pedir(['SKU-AV-01'], { ambiente: { ...AMBIENTE_EDITOR, AMAZON_CHAMADAS: 'off' } });
    const tres = pedir(['SKU-AV-01']);
    await expect(um).rejects.toBe(falha);
    db.falharLeitura(caminhoCredencial(CONTA), null);
    expect(erro(await dois, 503).code).toBe(CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS);
    expect(resumo(await tres)).toEqual([ESTADO.listado]);
  });

  it('★ 20 s without the turn ⇒ `ocupado`, nothing read, and the next one still gets it', async () => {
    varios(3);
    const soltar = segurarBuscas();
    const um = pedir(['SKU-AV-01']);
    const dois = pedir(['SKU-AV-02']);
    const tres = pedir(['SKU-AV-03']);
    await assentar();
    expect(esperasDaVez.map((e) => e.ms)).toEqual([
      ESPERA_DA_VEZ_AO_VIVO_MS,
      ESPERA_DA_VEZ_AO_VIVO_MS,
    ]);
    relogio += ESPERA_DA_VEZ_AO_VIVO_MS;
    esperasDaVez[0]?.acabar();
    expect(erro(await dois, 503)).toMatchObject({
      code: CODIGO.AMAZON_INDISPONIVEL,
      motivo: MOTIVO.ocupado,
      error: expect.stringContaining('na fila') as string,
    });
    expect(respostas()).toEqual([
      expect.objectContaining({
        nivel: 'warn',
        meta: expect.objectContaining({
          resultado: 'recusada',
          motivo: MOTIVO.ocupado,
          esperaMs: ESPERA_DA_VEZ_AO_VIVO_MS,
        }),
      }),
    ]);
    soltar[0]?.();
    await um;
    await assentar();
    soltar[1]?.();
    expect(resumo(await tres)).toEqual([ESTADO.listado]);
    expect(buscas().map((c) => c.skus[0])).toEqual(['SKU-AV-01', 'SKU-AV-03']);
  });

  it('★ a client that goes away while it waits: no read, its line says `abandonada`, and the next one is served', async () => {
    varios(3);
    const soltar = segurarBuscas();
    const cliente = new AbortController();
    const um = pedir(['SKU-AV-01']);
    const dois = pedir(['SKU-AV-02'], undefined, cliente.signal);
    const tres = pedir(['SKU-AV-03']);
    await assentar();
    cliente.abort();
    // The answer reaches nobody; its shape is still the contract's.
    erro(await dois, 503);
    expect(respostas()).toEqual([
      expect.objectContaining({
        nivel: 'info',
        meta: expect.objectContaining({ resultado: 'abandonada', conta: CONTA, pedidos: 1 }),
      }),
    ]);
    soltar[0]?.();
    await um;
    await assentar();
    soltar[1]?.();
    expect(resumo(await tres)).toEqual([ESTADO.listado]);
    expect(buscas().map((c) => c.skus[0])).toEqual(['SKU-AV-01', 'SKU-AV-03']);
  });

  it('★ past the last place ⇒ `ocupado` at once, nothing read; the ones in line are served', async () => {
    varios(MAX_PEDIDOS_AO_VIVO + 1);
    const soltar = segurarBuscas();
    const dentro = Array.from({ length: MAX_PEDIDOS_AO_VIVO }, () => pedir(['SKU-AV-01']));
    await assentar();
    const lidoAntes = db.operacoes;
    expect(erro(await pedir(['SKU-AV-05']), 503).motivo).toBe(MOTIVO.ocupado);
    expect(db.operacoes).toBe(lidoAntes);
    expect(esperasDaVez).toHaveLength(MAX_PEDIDOS_AO_VIVO - 1);
    for (let i = 0; i < MAX_PEDIDOS_AO_VIVO; i += 1) {
      soltar[i]?.();
      await dentro[i];
      await assentar();
    }
    expect(buscas()).toHaveLength(MAX_PEDIDOS_AO_VIVO);
  });
});

describe('the lines', () => {
  it('★ the planted SKU, title, value and seller id reach the call and the answer, and no line (checked after every test)', async () => {
    amazon.set('SKU-PLANTADO', listing('SKU-PLANTADO'));
    const r = await pedir(['SKU-PLANTADO']);
    expect(textoDe(r.corpo)).toContain(TITULO);
    expect(textoDe(r.corpo)).toContain(VALOR);
    expect(buscas()[0]?.skus).toEqual(['SKU-PLANTADO']);
  });

  it('★ the call’s line, the search’s and the answer’s all name this flow and its conta', async () => {
    varios(1);
    await pedir(['SKU-AV-01']);
    expect(
      log.linhas.map((l) => [l.meta?.evento, l.meta?.fase, l.meta?.fluxo, l.meta?.conta]),
    ).toEqual([
      ['chamada', undefined, 'anuncios-ao-vivo', CONTA],
      ['anuncios-ao-vivo', 'busca', 'anuncios-ao-vivo', CONTA],
      ['anuncios-ao-vivo', 'resposta', 'anuncios-ao-vivo', CONTA],
    ]);
  });
});
