/**
 * The routes' body (`corpoDefinicao.ts`) over the shared FakeDb and a scripted `fetch`: the
 * builds in flight (joined by key even after the cache evicted their entry, at most four at
 * once), the read cache (the kept answer shared by reference and never changed, its 60-s bound
 * and the copy's own 24 h, its four entries, what is never kept), the lines this module writes
 * itself (`memoria`, `recusada`) and their severity, the lazy Admin handle, the editor switch
 * in front of the cache, the 400's key names, and the search's rows held to the grammar the
 * definition route accepts. The HTTP layer (permissions, the
 * query matrix, the headers) is the two `route.test.ts` files'.
 *
 * After EVERY test: the global `fetch` was never called, every download place is free, and no
 * line names the schema's link, its signature, the seller id, a label or the search text.
 * Every value here is invented.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { CAMINHO_TIPOS_PRODUTO, MARKETPLACE_ID_BR } from '@delfrance/integrations-amazon-sp-api';
import {
  CODIGO_ERRO_DEFINICAO_AMAZON as CODIGO,
  MOTIVO_ERRO_DEFINICAO_AMAZON as MOTIVO,
  PARENTESCO_DEFINICAO_AMAZON,
  type ParentescoDefinicaoAmazon,
  consultaDefinicaoAmazonSchema,
  erroDefinicaoAmazonSchema,
  idDefinicaoAmazon,
  respostaTiposAmazonSchema,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON } from '../core/valvulas';
import type { AmbienteAmazon } from '../env';
import { FakeDb, asDb, grpc } from '../testing/fakeDb';
import {
  AGORA_MS,
  AMBIENTE_LIGADO,
  DIA_MS,
  type LinhaDeLog,
  SEGREDOS,
  SPID_A,
  loggerEspiao,
  respostaJson,
  seedConta,
  seedCredencial,
  textoDe,
  tokenDeAcesso,
} from '../testing/fixtures';
import { PARAMETROS_DEFINICAO_GUARDADOS, comprimirConteudoDefinicao } from './armazemDefinicoes';
import { downloadsDefinicaoEmCurso } from './clienteDefinicoes';
import {
  CHAVE_SEM_NOME,
  type DepsRotaDefinicaoAmazon,
  MAX_DEFINICOES_EM_MEMORIA,
  type ResultadoRotaDefinicaoAmazon,
  responderDefinicaoAmazon,
  responderTiposAmazon,
} from './corpoDefinicao';
import { FRESCOR_DEFINICAO_MS } from './decisaoDefinicao';

const CONTA = 'conta-amz-corpo';
const OUTRA_CONTA = 'conta-amz-corpo-2';
const TIPO = 'TIPO_TESTE';
/** The one type the scripted Amazon answers 404 for. */
const TIPO_DESCONHECIDO = 'TIPO_DESCONHECIDO';
const CHILD = PARENTESCO_DEFINICAO_AMAZON.filho;
const PARENT = PARENTESCO_DEFINICAO_AMAZON.pai;
const CHECKSUM = 'CorpoPlantado==';
const ROTULO = 'Rotulo plantado do corpo';
const TEXTO_BUSCA = 'busca plantada do corpo';
const ASSINATURA = 'assinaturaplantadacorpo';
const LINK = `https://bucket-corpo.s3.amazonaws.com/esquema?X-Amz-Signature=${ASSINATURA}`;
const PLANTADOS = [LINK, ASSINATURA, SPID_A, CHECKSUM, ROTULO, TEXTO_BUSCA, ...SEGREDOS];
const URL_DEFINICAO = 'http://localhost:3011/api/marketplace/amazon/definicao-produto';
const URL_TIPOS = 'http://localhost:3011/api/marketplace/amazon/tipos-de-produto';

const AMBIENTE_EDITOR: AmbienteAmazon = {
  ...AMBIENTE_LIGADO,
  [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: 'on',
};

const ESQUEMA = { type: 'object', properties: { campo_corpo: { title: 'Campo' } } };
const GRUPOS = [{ id: 'grupo', titulo: 'Grupo', descricao: null, atributos: ['campo_corpo'] }];

function definicaoWire(tipo: string): Record<string, unknown> {
  return {
    metaSchema: { link: { resource: LINK, verb: 'GET' }, checksum: 'meta==' },
    schema: { link: { resource: LINK, verb: 'GET' }, checksum: CHECKSUM },
    requirements: 'LISTING',
    requirementsEnforced: 'ENFORCED',
    propertyGroups: {
      grupo: { title: 'Grupo', description: null, propertyNames: ['campo_corpo'] },
    },
    locale: 'pt_BR',
    marketplaceIds: [MARKETPLACE_ID_BR],
    productType: tipo,
    displayName: ROTULO,
    productTypeVersion: { version: 'versao-corpo', latest: true, releaseCandidate: false },
  };
}

let fake: FakeDb;
let log: ReturnType<typeof loggerEspiao>;
let relogio: number;
let ambiente: AmbienteAmazon;
let chamadas: string[];
let buscaWire: Record<string, unknown>;
let fetchGlobal: ReturnType<typeof vi.spyOn>;
/** The Admin handle, as a spy: built only by a request that calls the service. */
let obterDb: Mock<() => Firestore>;
/** While set, every definition read waits on it (a build held in flight). */
let portao: Promise<void> | null;

function deps(): DepsRotaDefinicaoAmazon {
  return {
    ambiente,
    db: obterDb,
    agora: () => relogio,
    logger: log.logger,
    gerarCorrelationId: () => 'corr-corpo-teste',
    fetch: (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/auth/o2/token') {
        chamadas.push('LWA');
        return Promise.resolve(tokenDeAcesso());
      }
      if (url.hostname.endsWith('.amazonaws.com')) {
        chamadas.push('DOWNLOAD');
        return Promise.resolve(new Response(JSON.stringify(ESQUEMA)));
      }
      if (url.pathname === CAMINHO_TIPOS_PRODUTO) {
        chamadas.push('BUSCA');
        return Promise.resolve(respostaJson(200, buscaWire));
      }
      if (url.pathname.startsWith(`${CAMINHO_TIPOS_PRODUTO}/`)) {
        const tipo = url.pathname.slice(CAMINHO_TIPOS_PRODUTO.length + 1);
        chamadas.push(`GET ${tipo}`);
        if (tipo === TIPO_DESCONHECIDO) {
          return Promise.resolve(
            respostaJson(404, { errors: [{ code: 'NotFound', message: 'tipo ausente' }] }),
          );
        }
        const resposta = () => respostaJson(200, definicaoWire(tipo));
        return portao === null ? Promise.resolve(resposta()) : portao.then(resposta);
      }
      return Promise.reject(new Error(`rota não roteirizada: ${url.pathname}`));
    },
  };
}

function consulta(over: { conta?: string; tipo?: string; parentesco?: string } = {}): string {
  const q = new URLSearchParams({
    integracaoId: over.conta ?? CONTA,
    tipo: over.tipo ?? TIPO,
    parentesco: over.parentesco ?? CHILD,
  });
  return `${URL_DEFINICAO}?${q.toString()}`;
}

function definicao(
  over: Parameters<typeof consulta>[0] = {},
): Promise<ResultadoRotaDefinicaoAmazon> {
  return responderDefinicaoAmazon(new Request(consulta(over)), deps());
}

/** A FRESH stored copy (confirmed now): the service answers it with ONE read and no call. */
async function semear(
  tipo: string,
  parentesco: ParentescoDefinicaoAmazon = CHILD,
  conta = CONTA,
): Promise<void> {
  const conteudo = await comprimirConteudoDefinicao({ esquema: ESQUEMA, grupos: GRUPOS });
  fake.seed(`definicoesAmazon/${idDefinicaoAmazon(parentesco, tipo, conta)}`, {
    contaId: conta,
    productType: tipo,
    parentesco,
    parametros: PARAMETROS_DEFINICAO_GUARDADOS,
    checksum: CHECKSUM,
    versao: 'versao-corpo',
    displayName: ROTULO,
    conteudo,
    bytesRecebidos: 300,
    bytesGuardados: conteudo.byteLength,
    buscadoEmMs: relogio,
    verificadoEmMs: relogio,
  });
}

/** How many times the service read a stored copy: one per service call that reached rung 1. */
const leiturasDoArmazem = () => fake.leituras.filter((p) => p.startsWith('definicoesAmazon/'));

const linhas = (): LinhaDeLog[] => log.linhas.filter((l) => l.meta?.evento === 'definicao');
const resultados = () => linhas().map((l) => l.meta?.resultado);

/** Hold every definition read from now on; the returned function releases them. */
function reter(): () => void {
  let soltar: () => void = () => undefined;
  portao = new Promise<void>((r) => {
    soltar = r;
  });
  return () => soltar();
}

/** Wait, one macrotask at a time, until `cond` holds (the held builds reached their read). */
async function ate(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !cond(); i += 1) {
    await new Promise((r) => setTimeout(r, 0));
  }
  expect(cond()).toBe(true);
}

beforeEach(() => {
  __resetAllReadCaches();
  relogio = AGORA_MS;
  vi.spyOn(Date, 'now').mockImplementation(() => relogio);
  __setRelogioDoCacheParaTestes(() => relogio);
  fake = new FakeDb();
  obterDb = vi.fn(() => asDb(fake));
  portao = null;
  seedConta(fake, CONTA, { selling_partner_id: SPID_A });
  seedCredencial(fake, CONTA);
  log = loggerEspiao();
  ambiente = AMBIENTE_EDITOR;
  chamadas = [];
  buscaWire = { productTypes: [{ name: TIPO, displayName: ROTULO }] };
  fetchGlobal = vi.spyOn(globalThis, 'fetch');
});

afterEach(() => {
  expect(fetchGlobal).not.toHaveBeenCalled();
  expect(downloadsDefinicaoEmCurso()).toBe(0);
  const texto = textoDe(log.linhas);
  for (const plantado of PLANTADOS) expect(texto, plantado).not.toContain(plantado);
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.restoreAllMocks();
});

/* -------------------------------------------------------------------------- */
/*                                  the cache                                 */
/* -------------------------------------------------------------------------- */

describe('the read cache', () => {
  it('pins its size', () => {
    expect(MAX_DEFINICOES_EM_MEMORIA).toBe(4);
  });

  it('★ a kept answer is the SAME object (never copied) and is never changed by a later request', async () => {
    await semear(TIPO);
    await semear(TIPO, PARENT);
    const primeira = await definicao();
    expect(primeira.status).toBe(200);
    const antes = structuredClone(primeira);
    // Other keys run in between: another parentage, and a key the editor refuses.
    expect((await definicao({ parentesco: PARENT })).status).toBe(200);
    ambiente = AMBIENTE_LIGADO;
    expect((await definicao()).status).toBe(503);
    ambiente = AMBIENTE_EDITOR;

    const segunda = await definicao();
    expect(segunda).toBe(primeira);
    expect(primeira).toEqual(antes);
    expect(leiturasDoArmazem()).toHaveLength(2);
    expect(chamadas).toEqual([]);
  });

  it('★ a hit: no Firestore operation, no call, and ONE INFO `memoria` line with no value', async () => {
    await semear(TIPO);
    await definicao();
    const operacoes = fake.operacoes;
    log.linhas.length = 0;
    expect((await definicao()).status).toBe(200);
    expect(fake.operacoes).toBe(operacoes);
    expect(chamadas).toEqual([]);
    expect(linhas()).toHaveLength(1);
    expect(linhas()[0]).toMatchObject({
      nivel: 'info',
      mensagem: '[amazon] definicao memoria',
      meta: {
        evento: 'definicao',
        acao: 'definicao',
        resultado: 'memoria',
        codigo: null,
        motivo: null,
        productType: TIPO,
        parentesco: CHILD,
        conta: CONTA,
        fluxo: 'definicao-produto',
      },
    });
  });

  it('★ the key is (conta, type, parentage): NEAR-MISS each other value is its own load', async () => {
    seedConta(fake, OUTRA_CONTA, { selling_partner_id: SPID_A });
    await semear(TIPO);
    await semear(TIPO, PARENT);
    await semear('OUTRO_TIPO');
    await semear(TIPO, CHILD, OUTRA_CONTA);
    await definicao();
    await definicao({ parentesco: PARENT });
    await definicao({ tipo: 'OUTRO_TIPO' });
    await definicao({ conta: OUTRA_CONTA });
    expect(leiturasDoArmazem()).toHaveLength(4);
    await definicao();
    expect(leiturasDoArmazem()).toHaveLength(4);
  });

  it('★ kept for 60 s: a hit at 59 999 ms, NEAR-MISS the service again at 60 000 ms', async () => {
    await semear(TIPO);
    await definicao();
    relogio = AGORA_MS + 59_999;
    await definicao();
    expect(leiturasDoArmazem()).toHaveLength(1);
    relogio = AGORA_MS + 60_000;
    await definicao();
    expect(leiturasDoArmazem()).toHaveLength(2);
    expect(resultados()).toEqual(['guardada', 'memoria', 'guardada']);
  });

  it('★ four entries: a fifth key drops the LEAST RECENTLY USED one (NEAR-MISS: a touched key stays)', async () => {
    const tipos = ['TIPO_A', 'TIPO_B', 'TIPO_C', 'TIPO_D', 'TIPO_E'];
    for (const tipo of tipos) await semear(tipo);
    for (const tipo of tipos.slice(0, 4)) await definicao({ tipo });
    // Touch A: B is now the least recently used.
    await definicao({ tipo: 'TIPO_A' });
    await definicao({ tipo: 'TIPO_E' });
    const lidos = () => leiturasDoArmazem().length;
    const n = lidos();
    await definicao({ tipo: 'TIPO_A' });
    expect(lidos()).toBe(n);
    await definicao({ tipo: 'TIPO_B' });
    expect(lidos()).toBe(n + 1);
  });

  it.each<[string, string, number]>([
    ['a stale 200', 'TIPO_VELHO', 200],
    ['a 503 (calls off, no copy)', 'TIPO_SEM_COPIA', 503],
    ['a 404', TIPO_DESCONHECIDO, 404],
  ])(
    '★ %s keeps no entry once answered: a fresh fifth key evicts no kept answer (NEAR-MISS: the key its build displaced is read again)',
    async (_c, tipo, status) => {
      const guardados = ['TIPO_A', 'TIPO_B', 'TIPO_C', 'TIPO_D', 'TIPO_E'];
      for (const t of guardados) await semear(t);
      if (status === 200) {
        relogio = AGORA_MS - 2 * DIA_MS;
        await semear(tipo);
        relogio = AGORA_MS;
      }
      if (status !== 404) ambiente = { ...AMBIENTE_EDITOR, AMAZON_CHAMADAS: undefined };
      for (const t of guardados.slice(0, 4)) await definicao({ tipo: t });
      // Its build took a place (TIPO_A's, the least recently used), then left none.
      expect(await definicao({ tipo })).toMatchObject({ status });
      await definicao({ tipo: 'TIPO_E' });
      const n = leiturasDoArmazem().length;
      await definicao({ tipo: 'TIPO_B' });
      expect(leiturasDoArmazem()).toHaveLength(n);
      await definicao({ tipo: 'TIPO_A' });
      expect(leiturasDoArmazem()).toHaveLength(n + 1);
    },
  );

  it('★ a build in flight is joined by its WHOLE key: PARENT beside CHILD, or a second conta, is its own build (NEAR-MISS: an equal request joins, below)', async () => {
    seedConta(fake, OUTRA_CONTA, { selling_partner_id: SPID_A });
    seedCredencial(fake, OUTRA_CONTA);
    const gets = (tipo: string) => chamadas.filter((c) => c === `GET ${tipo}`).length;
    let soltar = reter();
    const filho = definicao();
    const pai = definicao({ parentesco: PARENT });
    await ate(() => gets(TIPO) === 2);
    soltar();
    expect(await filho).toMatchObject({ status: 200, corpo: { parentesco: CHILD } });
    expect(await pai).toMatchObject({ status: 200, corpo: { parentesco: PARENT } });

    soltar = reter();
    const deUma = definicao({ tipo: 'OUTRO_TIPO' });
    const deOutra = definicao({ tipo: 'OUTRO_TIPO', conta: OUTRA_CONTA });
    await ate(() => gets('OUTRO_TIPO') === 2);
    soltar();
    const [a, b] = await Promise.all([deUma, deOutra]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b).not.toBe(a);
    expect(resultados()).toEqual(['baixada', 'baixada', 'baixada', 'baixada']);
  });

  it('★ two equal requests at once: ONE service call, ONE download; the second writes `memoria`', async () => {
    const [a, b] = await Promise.all([definicao(), definicao()]);
    expect(a.status).toBe(200);
    expect(b).toBe(a);
    expect(chamadas.filter((c) => c === 'DOWNLOAD')).toHaveLength(1);
    expect(chamadas.filter((c) => c === `GET ${TIPO}`)).toHaveLength(1);
    expect(leiturasDoArmazem()).toHaveLength(1);
    expect(resultados()).toEqual(['baixada', 'memoria']);
    expect(linhas()[1]).toMatchObject({ nivel: 'info', meta: { codigo: null, motivo: null } });
  });

  it('★ a joiner of a STALE 200 writes a WARNING `memoria` with the motivo `desatualizada` (NEAR-MISS: a fresh one, above, is INFO with none)', async () => {
    await semear(TIPO);
    relogio = AGORA_MS + 2 * DIA_MS;
    ambiente = { ...AMBIENTE_EDITOR, AMAZON_CHAMADAS: undefined };
    const [a, b] = await Promise.all([definicao(), definicao()]);
    expect(a).toMatchObject({ status: 200, corpo: { desatualizada: true } });
    expect(b).toBe(a);
    expect(linhas().map((l) => [l.nivel, l.meta?.resultado, l.meta?.motivo])).toEqual([
      ['warn', 'desatualizada', 'chamadas-desligadas'],
      ['warn', 'memoria', 'desatualizada'],
    ]);
  });

  it('★ a kept answer ends with its copy’s 24 h, not only with the TTL (NEAR-MISS: 1 ms before, a hit)', async () => {
    await semear(TIPO);
    relogio = AGORA_MS + FRESCOR_DEFINICAO_MS - 10_000;
    expect(await definicao()).toMatchObject({ status: 200, corpo: { desatualizada: false } });
    ambiente = { ...AMBIENTE_EDITOR, AMAZON_CHAMADAS: undefined };
    relogio = AGORA_MS + FRESCOR_DEFINICAO_MS - 1;
    expect(await definicao()).toMatchObject({ status: 200, corpo: { desatualizada: false } });
    // Still inside the 60 s, but the copy is now old: the service answers, and says so.
    relogio = AGORA_MS + FRESCOR_DEFINICAO_MS;
    expect(await definicao()).toMatchObject({ status: 200, corpo: { desatualizada: true } });
    expect(resultados()).toEqual(['guardada', 'memoria', 'desatualizada']);
  });

  it('★ a build in flight is joined even after the cache evicted its entry: ONE definition read', async () => {
    const soltar = reter();
    const primeira = definicao({ tipo: 'TIPO_A' });
    await ate(() => chamadas.includes('GET TIPO_A'));
    portao = null;
    // Four other keys are kept; the fifth entry evicts TIPO_A's, still in flight.
    for (const tipo of ['TIPO_B', 'TIPO_C', 'TIPO_D', 'TIPO_E']) {
      await semear(tipo);
      expect((await definicao({ tipo })).status).toBe(200);
    }
    const segunda = definicao({ tipo: 'TIPO_A' });
    soltar();
    const [a, b] = await Promise.all([primeira, segunda]);
    expect(a.status).toBe(200);
    expect(b).toBe(a);
    expect(chamadas.filter((c) => c === 'GET TIPO_A')).toHaveLength(1);
    expect(resultados()).toEqual([
      'guardada',
      'guardada',
      'guardada',
      'guardada',
      'baixada',
      'memoria',
    ]);
  });

  it('★ at most four builds at once: a fifth KEY answers 503 `ocupado` with nothing read (NEAR-MISS: a key in flight joins; once released, the fifth is built)', async () => {
    const soltar = reter();
    const tipos = ['TIPO_A', 'TIPO_B', 'TIPO_C', 'TIPO_D'];
    expect(tipos).toHaveLength(MAX_DEFINICOES_EM_MEMORIA);
    const emCurso = tipos.map((tipo) => definicao({ tipo }));
    await ate(() => tipos.every((t) => chamadas.includes(`GET ${t}`)));
    const handles = obterDb.mock.calls.length;
    const operacoes = fake.operacoes;
    log.linhas.length = 0;

    const [r1, r2] = await Promise.all([
      definicao({ tipo: 'TIPO_E' }),
      definicao({ tipo: 'TIPO_E' }),
    ]);
    expect(r1).toMatchObject({
      status: 503,
      corpo: { code: CODIGO.AMAZON_INDISPONIVEL, motivo: MOTIVO.ocupado },
    });
    expect(r2).toBe(r1);
    expect(obterDb.mock.calls.length).toBe(handles);
    expect(fake.operacoes).toBe(operacoes);
    expect(
      linhas().map((l) => [l.nivel, l.meta?.resultado, l.meta?.codigo, l.meta?.motivo]),
    ).toEqual([
      ['warn', 'recusada', CODIGO.AMAZON_INDISPONIVEL, MOTIVO.ocupado],
      ['warn', 'memoria', CODIGO.AMAZON_INDISPONIVEL, MOTIVO.ocupado],
    ]);

    // NEAR-MISS: a key already in flight joins its build instead.
    const juntou = definicao({ tipo: 'TIPO_A' });
    portao = null;
    soltar();
    const [a] = await Promise.all(emCurso);
    expect(await juntou).toBe(a);
    expect(chamadas.filter((c) => c === 'GET TIPO_A')).toHaveLength(1);
    // NEAR-MISS: the builds done, the fifth key is built.
    expect((await definicao({ tipo: 'TIPO_E' })).status).toBe(200);
  });

  it('★ the Admin handle is built only by a request that calls the service: never for a 400, the editor off, or a hit', async () => {
    await responderDefinicaoAmazon(new Request(`${URL_DEFINICAO}?tipo=shirt`), deps());
    await responderTiposAmazon(new Request(`${URL_TIPOS}?busca=x`), deps());
    ambiente = AMBIENTE_LIGADO;
    await definicao();
    await responderTiposAmazon(
      new Request(`${URL_TIPOS}?integracaoId=${CONTA}&busca=${encodeURIComponent(TEXTO_BUSCA)}`),
      deps(),
    );
    expect(obterDb).not.toHaveBeenCalled();
    // NEAR-MISS: a request that calls the service builds it, once; the hit after it does not.
    ambiente = AMBIENTE_EDITOR;
    await semear(TIPO);
    await definicao();
    expect(obterDb).toHaveBeenCalledTimes(1);
    await definicao();
    expect(obterDb).toHaveBeenCalledTimes(1);
  });

  it('the cache writes no line of its own: 500 hits, no `console.warn`', async () => {
    await semear(TIPO);
    await definicao();
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (let i = 0; i < 500; i += 1) await definicao();
    expect(aviso).not.toHaveBeenCalled();
    expect(resultados().filter((r) => r === 'memoria')).toHaveLength(500);
  });

  it('★ a joiner of a REJECTION writes no line of its own: ONE ERROR line, and the failure is not kept', async () => {
    const caminho = `definicoesAmazon/${idDefinicaoAmazon(CHILD, TIPO, CONTA)}`;
    fake.falharLeitura(caminho, grpc(14, 'UNAVAILABLE'));
    const [a, b] = await Promise.allSettled([definicao(), definicao()]);
    expect(a.status).toBe('rejected');
    expect(b.status).toBe('rejected');
    expect(linhas().map((l) => [l.nivel, l.meta?.resultado])).toEqual([['error', 'falhou']]);
    // NEAR-MISS: the next request asks the service again.
    fake.falharLeitura(caminho, null);
    await semear(TIPO);
    expect((await definicao()).status).toBe(200);
    expect(resultados()).toEqual(['falhou', 'guardada']);
  });

  it('a joiner of a coded answer writes `memoria` with its code and motivo, and the answer is not kept', async () => {
    ambiente = { ...AMBIENTE_EDITOR, AMAZON_CHAMADAS: undefined };
    const [a, b] = await Promise.all([definicao(), definicao()]);
    expect(a.status).toBe(503);
    expect(b).toBe(a);
    expect(linhas()[1]).toMatchObject({
      meta: { resultado: 'memoria', codigo: 'AMAZON_CHAMADAS_DESLIGADAS' },
    });
    await definicao();
    expect(leiturasDoArmazem()).toHaveLength(2);
  });

  it('★ the editor switch is read BEFORE the cache: off closes a kept answer (NEAR-MISS: back on, a hit)', async () => {
    await semear(TIPO);
    await definicao();
    const operacoes = fake.operacoes;
    ambiente = { ...AMBIENTE_EDITOR, [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: 'ON' };
    const r = await definicao();
    expect(r).toMatchObject({ status: 503, corpo: { code: CODIGO.EDITOR_DESLIGADO } });
    ambiente = AMBIENTE_EDITOR;
    expect((await definicao()).status).toBe(200);
    expect(fake.operacoes).toBe(operacoes);
    expect(resultados()).toEqual(['guardada', 'recusada', 'memoria']);
  });
});

/* -------------------------------------------------------------------------- */
/*                              the route's lines                             */
/* -------------------------------------------------------------------------- */

describe('the lines this module writes', () => {
  it('a 400: `recusada` with the code only, no conta, no product type, no value of the query', async () => {
    const r = await responderDefinicaoAmazon(
      new Request(`${URL_DEFINICAO}?integracaoId=${CONTA}&tipo=${TIPO}&parentesco=FILHO`),
      deps(),
    );
    expect(r).toMatchObject({ status: 400, corpo: { issues: ['parentesco'] } });
    expect(linhas()).toEqual([
      expect.objectContaining({
        nivel: 'info',
        meta: expect.objectContaining({
          resultado: 'recusada',
          codigo: CODIGO.CONSULTA_INVALIDA,
          conta: null,
          productType: null,
          parentesco: null,
        }) as unknown,
      }),
    ]);
    expect(textoDe(log.linhas)).not.toContain('FILHO');
    expect(fake.operacoes).toBe(0);
  });

  it('the editor off: `recusada` with the code, naming no switch', async () => {
    ambiente = AMBIENTE_LIGADO;
    await definicao();
    expect(linhas()).toEqual([
      expect.objectContaining({
        meta: expect.objectContaining({
          resultado: 'recusada',
          codigo: CODIGO.EDITOR_DESLIGADO,
          conta: CONTA,
          productType: TIPO,
          parentesco: CHILD,
        }) as unknown,
      }),
    ]);
    expect(textoDe(log.linhas)).not.toContain(CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON);
  });

  it('the editor off answers a text for the person: what is off, and that nothing was read', async () => {
    ambiente = AMBIENTE_LIGADO;
    const { error } = erroDefinicaoAmazonSchema.parse((await definicao()).corpo);
    expect(error).toContain('editor de anúncios da Amazon está desligado');
    expect(error).toContain('Nada foi lido');
  });

  it('★ each 400 is its own route’s: the line’s acao and fluxo, and a text naming that route’s keys (NEAR-MISS: never the other route’s)', async () => {
    const def = await responderDefinicaoAmazon(new Request(`${URL_DEFINICAO}?tipo=shirt`), deps());
    const tip = await responderTiposAmazon(new Request(`${URL_TIPOS}?busca=x`), deps());
    const textoDef = erroDefinicaoAmazonSchema.parse(def.corpo).error;
    const textoTip = erroDefinicaoAmazonSchema.parse(tip.corpo).error;
    expect(textoDef).toContain('&parentesco=');
    expect(textoDef).not.toContain('&busca=');
    expect(textoTip).toContain('&busca=');
    expect(textoTip).not.toContain('&parentesco=');
    expect(linhas().map((l) => [l.meta?.acao, l.meta?.fluxo])).toEqual([
      ['definicao', 'definicao-produto'],
      ['busca', 'tipos-de-produto'],
    ]);
  });

  it('★ NEAR-MISS an unknown key with a digit (a piece of an unencoded text) is `<chave>`; the same letters alone are named', async () => {
    const r = await responderTiposAmazon(
      new Request(`${URL_TIPOS}?integracaoId=${CONTA}&busca=camisa&tam2=1&tam=1`),
      deps(),
    );
    expect(r).toMatchObject({ status: 400, corpo: { issues: [CHAVE_SEM_NOME, 'tam'] } });
  });

  it('★ an unknown key is named only when it reads as a key name: a piece of an unencoded text is `<chave>` (NEAR-MISS: 32 letters named, 33 not)', async () => {
    const r = await responderTiposAmazon(
      new Request(
        `${URL_TIPOS}?integracaoId=${CONTA}&busca=camisa&polo%20azul%20plantado&extra=1` +
          `&${'k'.repeat(32)}=1&${'q'.repeat(33)}=1`,
      ),
      deps(),
    );
    expect(r).toMatchObject({
      status: 400,
      corpo: { issues: [CHAVE_SEM_NOME, 'extra', 'k'.repeat(32)] },
    });
    expect(JSON.stringify(r.corpo)).not.toContain('plantado');
    expect(JSON.stringify(r.corpo)).not.toContain('q'.repeat(33));
    expect(fake.operacoes).toBe(0);
  });

  it('★ a `__proto__` key is a key the strict query refuses, never a prototype', async () => {
    const r = await responderDefinicaoAmazon(new Request(`${consulta()}&__proto__=x`), deps());
    expect(r).toMatchObject({ status: 400, corpo: { issues: ['__proto__'] } });
    expect(fake.operacoes).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/*                             the search's rows                              */
/* -------------------------------------------------------------------------- */

describe('the search', () => {
  const buscar = () =>
    responderTiposAmazon(
      new Request(`${URL_TIPOS}?integracaoId=${CONTA}&busca=${encodeURIComponent(TEXTO_BUSCA)}`),
      deps(),
    );

  it('★ every answered row is a `tipo` the definition route accepts; rows outside the grammar are dropped (NEAR-MISS at each edge)', async () => {
    const SESSENTA_E_QUATRO = `A${'B'.repeat(63)}`;
    buscaWire = {
      productTypes: [
        { name: TIPO, displayName: ROTULO },
        { name: 'tipo_teste', displayName: 'minusculas' },
        { name: 'X', displayName: null },
        { name: '1TIPO', displayName: null },
        { name: SESSENTA_E_QUATRO, displayName: null },
        { name: `${SESSENTA_E_QUATRO}C`, displayName: null },
        { name: 'TIPO.PONTO', displayName: null },
        { name: 'TIPO_2', displayName: null },
      ],
    };
    const r = await buscar();
    expect(r.status).toBe(200);
    const { tipos } = respostaTiposAmazonSchema.parse(r.corpo);
    expect(tipos.map((t) => t.productType)).toEqual([TIPO, 'X', SESSENTA_E_QUATRO, 'TIPO_2']);
    for (const t of tipos) {
      expect(consultaDefinicaoAmazonSchema.shape.tipo.safeParse(t.productType).success).toBe(true);
    }
    for (const fora of ['tipo_teste', '1TIPO', `${SESSENTA_E_QUATRO}C`, 'TIPO.PONTO']) {
      expect(consultaDefinicaoAmazonSchema.shape.tipo.safeParse(fora).success).toBe(false);
    }
  });

  it('the search is NOT cached: two equal searches are two calls', async () => {
    await buscar();
    await buscar();
    expect(chamadas.filter((c) => c === 'BUSCA')).toHaveLength(2);
  });
});
