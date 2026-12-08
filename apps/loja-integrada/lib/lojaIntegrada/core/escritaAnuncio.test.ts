/**
 * The write engine's listing kinds (master plan step 11): create a product, edit one, add a photo,
 * delete one, against the fake store of `testing/lojaAnuncioLi.ts`.
 *
 * Every value is INVENTED. No Loja Integrada call: the store is a stub `fetch` handed to the write
 * context, and the global `fetch` throws in every test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LiAuthError,
  LiConfigError,
  LiHttpError,
  LiNotFoundError,
} from '@delfrance/integrations-loja-integrada';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { CAMPO_PRODUTO_LI } from '@delfrance/schemas';

import { FakeDb, type DocData, asDb } from '../testing/fakeDb';
import { AGORA_MS, gravadorDeLog, seedConta, seedCredencial } from '../testing/fixtures';
import {
  ID_FILHO_ANUNCIO_LI,
  ID_PAI_ANUNCIO_LI,
  type OpcoesLojaAnuncioLi,
  criarLojaAnuncioLi,
  edicaoDoFilhoLi,
  edicaoDoPaiLi,
  filhoNaLojaLi,
  filhoNovoLi,
  gravarProdutoReescrevendoHtmlLi,
  paiNaLojaLi,
  paiNovoLi,
} from '../testing/lojaAnuncioLi';
import { criarPlataformaEscritaLi, naProxima, respostaJson } from '../testing/plataformaEscritaLi';
import { __setRelogioDoCacheParaTestes } from './contaCache';
import { loadLojaIntegradaContextoEscrita } from './contextoEscrita';
import { MAX_TEXTO_NA_LINHA_LI } from './corpoAnuncioLi';
import {
  type AntesDeEnviarLi,
  type BaseAusenteLi,
  type BaseCriacaoLi,
  type BaseProdutoAnuncioLi,
  ESCRITA_ANUNCIO_LI,
  PRAZO_ULTIMA_ESCRITA_MS,
  PrazoDeEscritaEsgotadoLiError,
  type ResultadoAnuncioLi,
  type TipoAnuncioLi,
  classificarFalhaDeCriacaoLi,
  conferirCorpoLi,
  criarMotorEscritaLi,
  escreverCorpoProdutoLi,
  escreverImagemApagadaLi,
  escreverImagemNovaLi,
  escreverProdutoNovoLi,
  iniciarEscritaLi,
  lerBaseAnuncioLi,
  lerBaseCriacaoLi,
  lerCorpoDeVoltaLi,
} from './escrita';
import { RITMO_ESCRITA_LI_MS } from './ritmo';
import {
  type AlvoLi,
  type AmbienteLi,
  CANARIO_ENV_LI,
  CHAMADAS_ENV_LI,
  FLUXO_LI,
  MODO_LI,
  VALVULA_ENV_LI,
} from './valvulas';

const ID = 'conta-1';
const FAMILIA = 'prod-pai';
const PAI: AlvoLi = { contaId: ID, recurso: ID_PAI_ANUNCIO_LI };
const FILHO: AlvoLi = { contaId: ID, recurso: ID_FILHO_ANUNCIO_LI };
const DETALHE_PAI = '/v1/produto/500/';
const ESPERA = `espera ${String(RITMO_ESCRITA_LI_MS)}`;

const FOTO_ID = 9001;
const FOTO: DocData = {
  id: FOTO_ID,
  caminho: 'fotos/a.jpg?versao=1',
  posicao: '0',
  principal: true,
  mime: 'image/jpeg',
};

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('escritaAnuncio.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

interface OpcoesMontagem {
  readonly fluxo?: 'anuncio' | 'preco';
  readonly modo?: string;
  readonly canario?: string;
  readonly loja?: OpcoesLojaAnuncioLi;
  /** Over the main product's detail, which has one photo. */
  readonly pai?: DocData;
  /** More products of the store. */
  readonly outros?: readonly DocData[];
}

async function montar(o: OpcoesMontagem = {}) {
  const fluxo = o.fluxo ?? 'anuncio';
  const db = new FakeDb();
  seedConta(db, ID);
  seedCredencial(db, ID);
  const p = criarPlataformaEscritaLi({
    produtos: [paiNaLojaLi({ imagens: [FOTO], ...o.pai }), filhoNaLojaLi(), ...(o.outros ?? [])],
    anuncio: criarLojaAnuncioLi(o.loja),
  });
  const gravador = gravadorDeLog();
  /** Every wait, every request, every engine line and every hook, in order. */
  const tempo: string[] = [];
  const relogio = { agoraMs: AGORA_MS };
  const amb: AmbienteLi = {
    [CHAMADAS_ENV_LI]: MODO_LI.on,
    [VALVULA_ENV_LI[fluxo]]: o.modo ?? MODO_LI.on,
    [CANARIO_ENV_LI[fluxo]]: o.canario ?? '*',
  };
  const inicio = iniciarEscritaLi(FLUXO_LI[fluxo], amb, { conta: ID, escrever: gravador.escrever });
  if (inicio.kind !== 'ativo') throw new TypeError('montar: a válvula está desligada');
  const contexto = await loadLojaIntegradaContextoEscrita(asDb(db), ID, {
    ambiente: amb,
    esperar: (ms) => {
      tempo.push(`espera ${String(ms)}`);
      return p.esperar(ms);
    },
    fetch: (input, init) => {
      tempo.push(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`);
      return p.fetch(input, init);
    },
    registro: { escrever: gravador.escrever, fluxo: FLUXO_LI[fluxo] },
  });
  const motor = criarMotorEscritaLi({
    inicio,
    contexto,
    agora: () => relogio.agoraMs,
    inicioDaTarefaMs: AGORA_MS,
    registro: {
      escrever: (severidade, mensagem, campos) => {
        gravador.escrever(severidade, mensagem, campos);
        tempo.push(`log ${String(campos.evento)}`);
      },
    },
  });
  const { linhas } = gravador;
  const escritas = () => p.requisicoes.filter((r) => r.metodo !== 'GET');
  /** The campos of every line of one event. */
  const doEvento = (evento: string) =>
    linhas.filter((l) => l.campos.evento === evento).map((l) => l.campos);
  /** A hook that only records that it ran. */
  const reservar = () => {
    tempo.push('reserva');
    return Promise.resolve();
  };
  const reservas = () => tempo.filter((t) => t === 'reserva').length;
  return { db, p, motor, linhas, tempo, relogio, escritas, doEvento, reservar, reservas };
}
type Montagem = Awaited<ReturnType<typeof montar>>;

const passarDoPrazo = (m: Montagem) => {
  m.relogio.agoraMs = AGORA_MS + PRAZO_ULTIMA_ESCRITA_MS + 1;
};

function lida<B extends { readonly kind: 'lida' }>(base: B | BaseAusenteLi): B {
  if (base.kind !== 'lida') throw new TypeError('a base veio ausente');
  return base;
}

/** The error of a write that must fail. */
async function erroDe(escrita: Promise<unknown>): Promise<unknown> {
  const [r] = await Promise.allSettled([escrita]);
  if (r?.status !== 'rejected') throw new Error('a escrita deveria ter falhado');
  return r.reason;
}

type Base = BaseCriacaoLi | BaseProdutoAnuncioLi;

/** Each reader, over the main product (the create's: a SKU the store does not have). */
const LEITORES = {
  'busca-sku': (m: Montagem): Promise<Base> => lerBaseCriacaoLi(m.motor, 'SKU-B'),
  'produto-completo': async (m: Montagem, alvo = PAI): Promise<Base> =>
    lida(await lerBaseAnuncioLi(m.motor, alvo, 'produto-completo')),
  'produto-imagens': async (m: Montagem, alvo = PAI): Promise<Base> =>
    lida(await lerBaseAnuncioLi(m.motor, alvo, 'produto-imagens')),
};
type Leitor = keyof typeof LEITORES;

const IMAGEM = {
  url: 'https://fotos.invalid/a.jpg',
  mime: 'image/jpeg',
  principal: false,
} as const;

/** One write of each kind that passes its fences. The hook records itself unless one is given. */
const ESCRITAS: Record<
  TipoAnuncioLi,
  (m: Montagem, base: Base, hook?: AntesDeEnviarLi) => Promise<ResultadoAnuncioLi<unknown>>
> = {
  'produto-criar': (m, base, hook = m.reservar) =>
    escreverProdutoNovoLi(
      m.motor,
      { familia: FAMILIA, novo: { papel: 'pai', produto: paiNovoLi() } },
      base as BaseCriacaoLi,
      hook,
    ),
  'produto-corpo': (m, base, hook = m.reservar) =>
    escreverCorpoProdutoLi(
      m.motor,
      {
        familia: FAMILIA,
        alvo: PAI,
        produto: edicaoDoPaiLi({ nome: 'Outro nome' }),
        mudaAtivo: false,
      },
      base as BaseProdutoAnuncioLi<'produto-completo'>,
      hook,
    ),
  'imagem-criar': (m, base, hook = m.reservar) =>
    escreverImagemNovaLi(
      m.motor,
      { familia: FAMILIA, alvo: PAI, arquivoId: 'arq-1', imagem: { ...IMAGEM, posicao: 1 } },
      base as BaseProdutoAnuncioLi<'produto-imagens'>,
      hook,
    ),
  'imagem-apagar': (m, base, hook = m.reservar) =>
    escreverImagemApagadaLi(
      m.motor,
      { familia: FAMILIA, alvo: PAI, imagemId: FOTO_ID },
      base as BaseProdutoAnuncioLi<'produto-imagens'>,
      hook,
    ),
};
const TIPOS = Object.keys(ESCRITAS) as TipoAnuncioLi[];
const POSTS = ['produto-criar', 'imagem-criar'] as const;

const lerPara = (m: Montagem, tipo: TipoAnuncioLi): Promise<Base> =>
  LEITORES[ESCRITA_ANUNCIO_LI[tipo].leitura](m);
/** The kind's own deciding read, then its write. */
const lerEEscrever = async (m: Montagem, tipo: TipoAnuncioLi, hook?: AntesDeEnviarLi) =>
  ESCRITAS[tipo](m, await lerPara(m, tipo), hook);

/* -------------------------------------------------------------------------- */
/*                     The table, the bases, the flow, the target             */
/* -------------------------------------------------------------------------- */

describe('the kinds', () => {
  it('each has its verb, its deciding read and its field', () => {
    expect(ESCRITA_ANUNCIO_LI).toEqual({
      'produto-criar': { metodo: 'POST', leitura: 'busca-sku', campo: 'produto' },
      'produto-corpo': { metodo: 'PUT', leitura: 'produto-completo', campo: 'produto' },
      'imagem-criar': { metodo: 'POST', leitura: 'produto-imagens', campo: 'imagem' },
      'imagem-apagar': { metodo: 'DELETE', leitura: 'produto-imagens', campo: 'imagem' },
    });
  });

  it.each([
    ['produto-criar', 'POST /v1/produto', '/v1/produto/', null],
    ['produto-corpo', 'PUT /v1/produto/500', DETALHE_PAI, 500],
    ['imagem-criar', 'POST /v1/produto_imagem', DETALHE_PAI, 500],
    ['imagem-apagar', 'DELETE /v1/produto_imagem/9001', DETALHE_PAI, 500],
  ] as const)(
    '%s: two waits, the read, the restore line, the reservation, the request, one line',
    async (tipo, pedido, leitura, recurso) => {
      const m = await montar({ canario: `${ID}:erp:${FAMILIA}` });
      expect((await lerEEscrever(m, tipo)).kind).toBe('enviado');
      expect(m.tempo).toEqual([
        ESPERA,
        ESPERA,
        `GET ${leitura}`,
        'log restauracao',
        'reserva',
        pedido,
        'log escrita',
      ]);
      expect(m.doEvento('restauracao')).toMatchObject([{ recurso, caminho: leitura, status: 200 }]);
      expect(m.doEvento('escrita')).toMatchObject([{ recurso, tipo, resultado: 'aplicada' }]);
    },
  );
});

describe.each(TIPOS)('%s takes only its own base', (tipo) => {
  const dono = ESCRITA_ANUNCIO_LI[tipo].leitura;

  it.each([MODO_LI.on, MODO_LI.dryRun])(
    'a base of another reader is a TypeError; its own passes (%s)',
    async (modo) => {
      const m = await montar({ modo });
      for (const leitor of (Object.keys(LEITORES) as Leitor[]).filter((l) => l !== dono)) {
        const base = await LEITORES[leitor](m);
        await expect(ESCRITAS[tipo](m, base)).rejects.toThrow(
          new TypeError('escrita: a base não foi lida pela leitura prévia deste tipo de escrita'),
        );
      }
      expect(m.doEvento('diff')).toEqual([]);
      expect((await lerEEscrever(m, tipo)).kind).toBe(
        modo === MODO_LI.on ? 'enviado' : 'nao-enviado',
      );
    },
  );

  it("another run's base, or a copy of its own, is a TypeError", async () => {
    const m = await montar();
    const outra = await montar();
    const base = await lerPara(m, tipo);
    const motivo = new TypeError('escrita: a base não é uma leitura decisória deste motor');
    await expect(ESCRITAS[tipo](outra, base)).rejects.toThrow(motivo);
    await expect(ESCRITAS[tipo](m, { ...base })).rejects.toThrow(motivo);
    expect((await ESCRITAS[tipo](m, base)).kind).toBe('enviado');
  });

  it.each([MODO_LI.on, MODO_LI.dryRun])(
    "another flow's valve is a TypeError (%s)",
    async (modo) => {
      const m = await montar({ fluxo: 'preco', modo });
      const base = await lerPara(m, tipo);
      await expect(ESCRITAS[tipo](m, base)).rejects.toThrow(
        new TypeError('escrita: uma escrita de anúncio só sai com a válvula de anúncio'),
      );
      expect(m.escritas()).toEqual([]);
      expect(m.doEvento('diff')).toEqual([]);
    },
  );
});

it.each(['produto-corpo', 'imagem-criar', 'imagem-apagar'] as const)(
  "%s: another product's base is a TypeError, and so is another conta's target",
  async (tipo) => {
    const m = await montar();
    const { leitura } = ESCRITA_ANUNCIO_LI[tipo];
    await expect(ESCRITAS[tipo](m, await LEITORES[leitura](m, FILHO))).rejects.toThrow(
      new TypeError('escrita: a base é de outro alvo'),
    );
    await expect(LEITORES[leitura](m, { ...PAI, contaId: 'conta-2' })).rejects.toThrow(TypeError);
    expect(m.escritas()).toEqual([]);
    expect((await lerEEscrever(m, tipo)).kind).toBe('enviado');
  },
);

describe('the family decides, not the store product', () => {
  it.each([
    ['outside the list', `${ID}:erp:outra`, 'fora-do-canario'],
    ['no list', '', 'sem-canario'],
  ])('%s: one diff line, no reservation, nothing sent', async (_nome, canario, motivo) => {
    for (const tipo of TIPOS) {
      const m = await montar({ canario });
      expect(await lerEEscrever(m, tipo)).toEqual({ kind: 'nao-enviado', motivo });
      expect(m.doEvento('diff')).toMatchObject([{ tipo, mudou: true, motivo }]);
      expect(m.reservas()).toBe(0);
      expect(m.escritas()).toEqual([]);
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                                 The reads                                  */
/* -------------------------------------------------------------------------- */

describe('the deciding reads', () => {
  it('a 404 on the SKU search is thrown, never read as "no such product"', async () => {
    const m = await montar();
    m.p.fila.push(naProxima('/v1/produto/', 'GET', () => respostaJson(404, undefined)));
    await expect(lerBaseCriacaoLi(m.motor, 'SKU-B')).rejects.toBeInstanceOf(LiNotFoundError);
  });

  it('a 404 on the product is `ausente`; any other refusal is thrown', async () => {
    const m = await montar();
    const alvo = { contaId: ID, recurso: 999 };
    expect(await lerBaseAnuncioLi(m.motor, alvo, 'produto-imagens')).toEqual({
      kind: 'ausente',
      alvo,
    });
    m.p.fila.push(naProxima('/v1/produto/999/', 'GET', () => respostaJson(400, {})));
    await expect(lerBaseAnuncioLi(m.motor, alvo, 'produto-imagens')).rejects.toBeInstanceOf(
      LiHttpError,
    );
  });

  it('the restore line of each: the rows found, the whole product, the photos alone', async () => {
    const m = await montar({ pai: { seo_title: 'Um título' } });
    await lerBaseCriacaoLi(m.motor, 'SKU-A');
    await LEITORES['produto-completo'](m);
    await LEITORES['produto-imagens'](m);
    const [busca, completo, imagens] = m
      .doEvento('restauracao')
      .map((l) => JSON.parse(String(l.corpo)) as DocData);
    const fotos = [{ id: FOTO_ID, caminho: 'fotos/a.jpg', posicao: '0', principal: true }];
    expect(busca).toEqual({ sku: 'SKU-A', busca: 'completa', linhas: [{ id: 500, sku: 'SKU-A' }] });
    expect(completo).toMatchObject({
      id: 500,
      descricao_completa: '<p>texto</p>',
      seo_title: 'Um título',
      imagens: fotos,
    });
    expect(imagens).toEqual({ id: 500, imagens: fotos });
  });
});

/* -------------------------------------------------------------------------- */
/*                                 The fences                                 */
/* -------------------------------------------------------------------------- */

/** Nothing left the engine: no request, no diff line, no reservation. */
function nadaSaiu(m: Montagem) {
  expect(m.escritas()).toEqual([]);
  expect(m.doEvento('diff')).toEqual([]);
  expect(m.reservas()).toBe(0);
}

describe('the fences of a create', () => {
  const criar = (m: Montagem, base: BaseCriacaoLi, produto = paiNovoLi()) =>
    escreverProdutoNovoLi(
      m.motor,
      { familia: FAMILIA, novo: { papel: 'pai', produto } },
      base,
      m.reservar,
    );

  it.each(['SKU-C', 'sku-b', 'SKU-B '])(
    'a search made for SKU-B does not serve %j; the same base still creates SKU-B',
    async (sku) => {
      const m = await montar();
      const base = await lerBaseCriacaoLi(m.motor, 'SKU-B');
      await expect(criar(m, base, paiNovoLi({ sku }))).rejects.toThrow(
        new TypeError('escrita: a busca foi feita por outro SKU'),
      );
      nadaSaiu(m);
      expect((await criar(m, base)).kind).toBe('enviado');
    },
  );

  it.each(['sem-total', 'mais-paginas', 'linha-ilegivel'] as const)(
    'a search that is not whole (%s) creates nothing; a whole one does',
    async (modo) => {
      const m = await montar({ loja: { buscaSku: { uma: [modo] } } });
      const base = await lerBaseCriacaoLi(m.motor, 'SKU-B');
      await expect(criar(m, base)).rejects.toThrow(
        new TypeError('escrita: a busca pelo SKU não veio inteira'),
      );
      nadaSaiu(m);
      expect((await criar(m, await lerBaseCriacaoLi(m.motor, 'SKU-B'))).kind).toBe('enviado');
    },
  );

  it.each([false, true])(
    'a SKU the store holds is refused (in the trash: %s)',
    async (removido) => {
      const m = await montar({ outros: [paiNaLojaLi({ id: 600, sku: 'SKU-B', removido })] });
      await expect(criar(m, await lerBaseCriacaoLi(m.motor, 'SKU-B'))).rejects.toThrow(
        new TypeError('escrita: a loja já tem um produto com este SKU'),
      );
      nadaSaiu(m);
    },
  );

  it.each([
    ['SKU-B ', 'prefixo'],
    ['SKU-B-1', 'prefixo'],
    ['sku-b', 'outra-caixa'],
  ] as const)('NEAR-MISS: a row with the SKU %j is another product', async (sku, modo) => {
    const m = await montar({
      outros: [paiNaLojaLi({ id: 600, sku })],
      loja: { buscaSku: { sempre: modo } },
    });
    const base = await lerBaseCriacaoLi(m.motor, 'SKU-B');
    expect(base.linhas.map((l) => l.sku)).toEqual([sku]);
    expect((await criar(m, base)).kind).toBe('enviado');
  });

  it.each([MODO_LI.on, MODO_LI.dryRun])(
    'a body the package refuses is its own error; the same base still serves (%s)',
    async (modo) => {
      const m = await montar({ modo });
      const base = await lerBaseCriacaoLi(m.motor, 'SKU-B');
      const erro = await erroDe(criar(m, base, paiNovoLi({ gradeIds: [] })));
      expect(erro).toBeInstanceOf(LiConfigError);
      expect(classificarFalhaDeCriacaoLi(m.motor, erro)).toBe('nao-enviada');
      nadaSaiu(m);
      expect((await criar(m, base)).kind).toBe(modo === MODO_LI.on ? 'enviado' : 'nao-enviado');
    },
  );

  it('a variation with no main product in the store is never sent, and its base is not spent', async () => {
    const m = await montar();
    const base = await lerBaseCriacaoLi(m.motor, 'SKU-A-2');
    const criarFilho = (paiId: number | null) =>
      escreverProdutoNovoLi(
        m.motor,
        { familia: FAMILIA, novo: { papel: 'filho', produto: { ...filhoNovoLi(), paiId } } },
        base,
        m.reservar,
      );
    await expect(criarFilho(null)).rejects.toThrow(
      new TypeError('escrita: a variação ainda não tem o produto principal na loja'),
    );
    nadaSaiu(m);
    expect((await criarFilho(500)).kind).toBe('enviado');
    expect(m.escritas()).toMatchObject([
      { caminho: '/v1/produto', corpo: { tipo: 'atributo_opcao', pai: '/api/v1/produto/500' } },
    ]);
  });
});

describe('the fences of an edit', () => {
  const editar = (
    m: Montagem,
    base: Base,
    over: Parameters<typeof edicaoDoPaiLi>[0],
    mudaAtivo = false,
  ) =>
    escreverCorpoProdutoLi(
      m.motor,
      { familia: FAMILIA, alvo: PAI, produto: edicaoDoPaiLi(over), mudaAtivo },
      base as BaseProdutoAnuncioLi<'produto-completo'>,
      m.reservar,
    );

  it.each([MODO_LI.on, MODO_LI.dryRun])(
    'a refused body names its fields and no value; the same base still serves (%s)',
    async (modo) => {
      const m = await montar({ modo });
      const base = await LEITORES['produto-completo'](m);
      await expect(editar(m, base, { sku: 'SKU-Z', descricaoCompleta: null })).rejects.toThrow(
        new TypeError(
          'escrita: este corpo não serve para o produto lido (descricao apagaria, sku outro-valor)',
        ),
      );
      nadaSaiu(m);
      expect((await editar(m, base, {})).kind).toBe(
        modo === MODO_LI.on ? 'enviado' : 'nao-enviado',
      );
    },
  );

  it('hiding is refused in an edit, and passes in a pause', async () => {
    const m = await montar();
    const base = await LEITORES['produto-completo'](m);
    await expect(editar(m, base, { ativo: false })).rejects.toThrow('(ativo outro-valor)');
    nadaSaiu(m);
    expect((await editar(m, base, { ativo: false }, true)).kind).toBe('enviado');
    expect(m.p.estado.produtos.get(500)?.ativo).toBe(false);
  });

  it('a variation is edited through its own detail', async () => {
    const m = await montar();
    const base = lida(await lerBaseAnuncioLi(m.motor, FILHO, 'produto-completo'));
    const r = await escreverCorpoProdutoLi(
      m.motor,
      {
        familia: FAMILIA,
        alvo: FILHO,
        produto: edicaoDoFilhoLi({ nome: 'Outro nome' }),
        mudaAtivo: false,
      },
      base,
      m.reservar,
    );
    expect(r.kind).toBe('enviado');
    expect(m.escritas()).toMatchObject([{ metodo: 'PUT', caminho: '/v1/produto/501' }]);
  });
});

describe('the fences of a photo', () => {
  const semFotos = new TypeError('escrita: a leitura não mostra as fotos deste produto');

  it.each(['imagem-criar', 'imagem-apagar'] as const)(
    '%s: an unreadable photo list, or the detail of another product, writes nothing',
    async (tipo) => {
      const m = await montar();
      const detalhe = paiNaLojaLi({ imagens: [FOTO] });
      for (const over of [{ imagens: [{ posicao: 0 }] }, { imagens: undefined }, { id: 999 }]) {
        m.p.fila.push(
          naProxima(DETALHE_PAI, 'GET', () => respostaJson(200, { ...detalhe, ...over })),
        );
        await expect(lerEEscrever(m, tipo)).rejects.toThrow(semFotos);
      }
      nadaSaiu(m);
      expect((await lerEEscrever(m, tipo)).kind).toBe('enviado');
    },
  );

  it('a product with no photo takes its first one', async () => {
    const m = await montar({ pai: { imagens: [] } });
    expect((await lerEEscrever(m, 'imagem-criar')).kind).toBe('enviado');
  });

  it('only a photo the read lists is deleted; the same base still deletes that one', async () => {
    const m = await montar();
    const base = lida(await lerBaseAnuncioLi(m.motor, PAI, 'produto-imagens'));
    const apagar = (imagemId: number) =>
      escreverImagemApagadaLi(m.motor, { familia: FAMILIA, alvo: PAI, imagemId }, base);
    await expect(apagar(FOTO_ID + 1)).rejects.toThrow(
      new TypeError('escrita: a foto não está na leitura decisória do produto'),
    );
    nadaSaiu(m);
    expect((await apagar(FOTO_ID)).kind).toBe('enviado');
    expect(m.p.estado.produtos.get(500)?.imagens).toEqual([]);
  });

  it('a photo type the package refuses: its own error after the reservation, nothing sent', async () => {
    const m = await montar();
    const base = lida(await lerBaseAnuncioLi(m.motor, PAI, 'produto-imagens'));
    const erro = await erroDe(
      escreverImagemNovaLi(
        m.motor,
        {
          familia: FAMILIA,
          alvo: PAI,
          arquivoId: 'arq-1',
          imagem: { ...IMAGEM, mime: 'text/html', posicao: 1 },
        },
        base,
        m.reservar,
      ),
    );
    expect(erro).toBeInstanceOf(LiConfigError);
    expect(classificarFalhaDeCriacaoLi(m.motor, erro)).toBe('nao-enviada');
    expect(m.reservas()).toBe(1);
    expect(m.escritas()).toEqual([]);
    expect((await lerEEscrever(m, 'imagem-criar')).kind).toBe('enviado');
  });
});

/* -------------------------------------------------------------------------- */
/*                              No restore line                               */
/* -------------------------------------------------------------------------- */

describe('no restore line, no write', () => {
  it('a description that only passes the cap escaped blocks the edit, never a photo', async () => {
    // 60 KB as stored; every quote is four characters on the line.
    const m = await montar({ pai: { descricao_completa: '"'.repeat(60_000) } });
    const base = await LEITORES['produto-completo'](m);
    expect(base.restauracao).toBe(false);
    const r = await escreverCorpoProdutoLi(
      m.motor,
      {
        familia: FAMILIA,
        alvo: PAI,
        produto: edicaoDoPaiLi({ descricaoCompleta: '<p>curto</p>' }),
        mudaAtivo: false,
      },
      base as BaseProdutoAnuncioLi<'produto-completo'>,
      m.reservar,
    );
    expect(r).toEqual({ kind: 'sem-restauracao' });
    nadaSaiu(m);
    expect((await lerEEscrever(m, 'imagem-criar')).kind).toBe('enviado');
  });

  it('a photo the line cannot carry blocks the edit', async () => {
    const m = await montar({ pai: { imagens: ['fotos/a.jpg'] } });
    expect(await lerEEscrever(m, 'produto-corpo')).toEqual({ kind: 'sem-restauracao' });
    nadaSaiu(m);
  });
});

/* -------------------------------------------------------------------------- */
/*                                  The hook                                  */
/* -------------------------------------------------------------------------- */

describe('the hook', () => {
  it.each(TIPOS)('%s: its throw goes out as it is, and nothing was sent', async (tipo) => {
    const m = await montar();
    const falha = new Error('a reserva perdeu a corrida');
    const base = await lerPara(m, tipo);
    const erro = await erroDe(ESCRITAS[tipo](m, base, () => Promise.reject(falha)));
    expect(erro).toBe(falha);
    expect(classificarFalhaDeCriacaoLi(m.motor, erro)).toBe('nao-enviada');
    expect(m.escritas()).toEqual([]);
    // The run is open, the base is not.
    await expect(ESCRITAS[tipo](m, base)).rejects.toThrow('leia de novo');
    expect((await lerEEscrever(m, tipo)).kind).toBe('enviado');
  });

  it('a hook that throws before its first await is the same', async () => {
    const m = await montar();
    const falha = new Error('antes de tudo');
    const hook = () => {
      throw falha;
    };
    expect(await erroDe(lerEEscrever(m, 'produto-criar', hook))).toBe(falha);
    expect((await lerEEscrever(m, 'produto-criar')).kind).toBe('enviado');
  });

  it.each(TIPOS)('%s: two started together send one, with one reservation', async (tipo) => {
    const m = await montar();
    const [um, dois] = [await lerPara(m, tipo), await lerPara(m, tipo)];
    const r = await Promise.allSettled([ESCRITAS[tipo](m, um), ESCRITAS[tipo](m, dois)]);
    expect(r.map((x) => x.status)).toEqual(['fulfilled', 'rejected']);
    expect(m.escritas()).toHaveLength(1);
    expect(m.reservas()).toBe(1);
  });

  it.each(TIPOS)('%s: past the deadline nothing is reserved and nothing is sent', async (tipo) => {
    const m = await montar();
    const base = await lerPara(m, tipo);
    passarDoPrazo(m);
    expect(await erroDe(ESCRITAS[tipo](m, base))).toBeInstanceOf(PrazoDeEscritaEsgotadoLiError);
    nadaSaiu(m);
  });

  it.each(TIPOS)('%s: a deadline that passes during the hook stops the request', async (tipo) => {
    const m = await montar();
    const erro = await erroDe(
      lerEEscrever(m, tipo, async () => {
        // A read of its own must not take the check meant for the write.
        await lerBaseAnuncioLi(m.motor, FILHO, 'produto-imagens');
        passarDoPrazo(m);
      }),
    );
    expect(erro).toBeInstanceOf(PrazoDeEscritaEsgotadoLiError);
    expect(classificarFalhaDeCriacaoLi(m.motor, erro)).toBe('nao-enviada');
    expect(m.escritas()).toEqual([]);
  });

  it('a photo delete needs none', async () => {
    const m = await montar();
    const base = lida(await lerBaseAnuncioLi(m.motor, PAI, 'produto-imagens'));
    const o = { familia: FAMILIA, alvo: PAI, imagemId: FOTO_ID };
    expect((await escreverImagemApagadaLi(m.motor, o, base)).kind).toBe('enviado');
  });
});

/* -------------------------------------------------------------------------- */
/*                       The reads after a write, and the dry run             */
/* -------------------------------------------------------------------------- */

it.each(POSTS)('%s refused with 401: the same read runs on the closed run', async (tipo) => {
  const roteiro = { uma: [{ status: 401, chegou: false }] };
  const m = await montar({ loja: { postProduto: roteiro, postImagem: roteiro } });
  const erro = await erroDe(lerEEscrever(m, tipo));
  expect(erro).toBeInstanceOf(LiAuthError);
  expect(classificarFalhaDeCriacaoLi(m.motor, erro)).toBe('credencial');
  expect((await lerPara(m, tipo)).kind).toBe('lida');
  // The confirming read's own refusal says nothing about the create.
  m.p.fila.push(() => respostaJson(403, {}));
  const daLeitura = await erroDe(lerPara(m, tipo));
  expect(daLeitura).toBeInstanceOf(LiAuthError);
  expect(classificarFalhaDeCriacaoLi(m.motor, daLeitura)).toBe('incerta');
});

describe('the read-back of an edit', () => {
  it('only after an edit of this product landed', async () => {
    const m = await montar();
    await expect(lerCorpoDeVoltaLi(m.motor, PAI)).rejects.toThrow(TypeError);
    await lerEEscrever(m, 'produto-corpo');
    await expect(lerCorpoDeVoltaLi(m.motor, FILHO)).rejects.toThrow(TypeError);
    m.tempo.length = 0;
    const volta = await lerCorpoDeVoltaLi(m.motor, PAI);
    expect(volta).toMatchObject({ verificado: true, status: 200, detalhe: { nome: 'Outro nome' } });
    expect(m.tempo).toEqual([ESPERA, ESPERA, `GET ${DETALHE_PAI}`]);
    const foto = await montar();
    await lerEEscrever(foto, 'imagem-criar');
    await expect(lerCorpoDeVoltaLi(foto.motor, PAI)).rejects.toThrow(
      new TypeError('escrita: o tipo não é o da escrita que chegou nesta execução'),
    );
  });

  it('a failed read is contained; our own misconfiguration is not', async () => {
    const m = await montar();
    await lerEEscrever(m, 'produto-corpo');
    for (const [status, classe] of [
      [500, 'LiHttpError'],
      [401, 'LiAuthError'],
      [404, 'LiNotFoundError'],
    ] as const) {
      m.p.fila.push(naProxima(DETALHE_PAI, 'GET', () => respostaJson(status, {})));
      expect(await lerCorpoDeVoltaLi(m.motor, PAI)).toMatchObject({ verificado: false, classe });
    }
    const config = new LiConfigError('caminho', { operacao: 'teste', refCredencial: null });
    m.p.fila.push(naProxima(DETALHE_PAI, 'GET', () => config));
    await expect(lerCorpoDeVoltaLi(m.motor, PAI)).rejects.toBe(config);
  });

  async function escreverELer(o: OpcoesMontagem, over: DocData = {}) {
    const m = await montar(o);
    await lerEEscrever(m, 'produto-corpo');
    const agora = m.p.estado.produtos.get(500);
    m.p.fila.push(naProxima(DETALHE_PAI, 'GET', () => respostaJson(200, { ...agora, ...over })));
    const volta = await lerCorpoDeVoltaLi(m.motor, PAI);
    if (!volta.verificado) throw new TypeError(volta.classe);
    const produto = edicaoDoPaiLi({ nome: 'Outro nome' });
    return { m, r: conferirCorpoLi(m.motor, PAI, produto, volta.detalhe) };
  }

  it('the body as sent: nothing differs, no line', async () => {
    const { m, r } = await escreverELer({});
    expect(r).toEqual({ diferentes: [], desconhecidos: [] });
    expect(m.doEvento('deriva')).toEqual([]);
  });

  it('another name: one line with that field alone', async () => {
    const { m, r } = await escreverELer({}, { nome: 'Produto 500' });
    expect(r).toEqual({ diferentes: [CAMPO_PRODUTO_LI.nome], desconhecidos: [] });
    expect(m.doEvento('deriva')).toMatchObject([
      {
        recurso: 500,
        tipo: 'produto-corpo',
        campo: 'produto',
        escrito: '{"nome":"Outro nome"}',
        lido: '{"nome":"Produto 500"}',
      },
    ]);
  });

  it('a field the read does not say is unknown, never different', async () => {
    const { m, r } = await escreverELer({}, { nome: undefined });
    expect(r).toEqual({ diferentes: [], desconhecidos: [CAMPO_PRODUTO_LI.nome] });
    expect(m.doEvento('deriva')).toEqual([]);
  });

  it("the store's own version of the description alone writes no line", async () => {
    const gravacaoProduto = gravarProdutoReescrevendoHtmlLi((html) => `${html}\n`);
    const { m, r } = await escreverELer({ loja: { gravacaoProduto } });
    expect(r).toEqual({ diferentes: [CAMPO_PRODUTO_LI.descricao], desconhecidos: [] });
    expect(m.doEvento('deriva')).toEqual([]);
  });
});

describe('the dry run', () => {
  const diff = async (m: Montagem, escrever: () => Promise<ResultadoAnuncioLi<unknown>>) => {
    expect(await escrever()).toEqual({ kind: 'nao-enviado', motivo: 'valvula' });
    expect(m.escritas()).toEqual([]);
    expect(m.reservas()).toBe(0);
    const [linha, ...mais] = m.doEvento('diff');
    expect(mais).toEqual([]);
    return { ...linha, antes: lerJson(linha?.antes), depois: lerJson(linha?.depois) };
  };
  const lerJson = (texto: unknown) => JSON.parse(String(texto)) as unknown;

  it('a create shows its body, hidden, and no store product', async () => {
    const m = await montar({ modo: MODO_LI.dryRun });
    const linha = await diff(m, () => lerEEscrever(m, 'produto-criar'));
    expect(linha).toMatchObject({
      recurso: null,
      campo: 'produto',
      antes: null,
      depois: { tipo: 'atributo', sku: 'SKU-B', ativo: false },
      mudou: true,
    });
  });

  it('a variation whose main product does not exist yet is still checked and shown', async () => {
    const m = await montar({ modo: MODO_LI.dryRun });
    const base = await lerBaseCriacaoLi(m.motor, 'SKU-A-2');
    const criar = (over: DocData) =>
      escreverProdutoNovoLi(
        m.motor,
        {
          familia: FAMILIA,
          novo: { papel: 'filho', produto: { ...filhoNovoLi(), ...over, paiId: null } },
        },
        base,
        m.reservar,
      );
    await expect(criar({ opcoes: [] })).rejects.toBeInstanceOf(LiConfigError);
    const linha = await diff(m, () => criar({}));
    expect(linha).toMatchObject({
      depois: { tipo: 'atributo_opcao', sku: 'SKU-A-2', pai: '<produto principal>' },
    });
  });

  it('an edit shows only the fields that differ', async () => {
    const m = await montar({ modo: MODO_LI.dryRun });
    expect(await diff(m, () => lerEEscrever(m, 'produto-corpo'))).toMatchObject({
      recurso: 500,
      antes: { nome: 'Produto 500' },
      depois: { nome: 'Outro nome' },
      mudou: true,
    });
  });

  it('an edit that repeats the store says so', async () => {
    const m = await montar({ modo: MODO_LI.dryRun });
    const base = lida(await lerBaseAnuncioLi(m.motor, PAI, 'produto-completo'));
    const o = { familia: FAMILIA, alvo: PAI, produto: edicaoDoPaiLi(), mudaAtivo: false };
    expect(await diff(m, () => escreverCorpoProdutoLi(m.motor, o, base, m.reservar))).toMatchObject(
      { antes: {}, depois: {}, mudou: false },
    );
  });

  it('a photo shows its file and its place, never its URL', async () => {
    const m = await montar({ modo: MODO_LI.dryRun });
    expect(await diff(m, () => lerEEscrever(m, 'imagem-criar'))).toMatchObject({
      campo: 'imagem',
      antes: null,
      depois: { arquivoId: 'arq-1', mime: 'image/jpeg', principal: false, posicao: 1 },
    });
    expect(JSON.stringify(m.linhas)).not.toContain('fotos.invalid');
  });

  it('a photo delete shows the id', async () => {
    const m = await montar({ modo: MODO_LI.dryRun });
    expect(await diff(m, () => lerEEscrever(m, 'imagem-apagar'))).toMatchObject({
      antes: { imagemId: FOTO_ID },
      depois: null,
    });
  });

  it('a long text is cut, after its URL tokens are masked', async () => {
    const m = await montar({ modo: MODO_LI.dryRun });
    const html = `<img src="https://x.invalid/a?token=SEGREDO-2">${'a'.repeat(30_000)}`;
    const base = await lerBaseCriacaoLi(m.motor, 'SKU-B');
    const produto = paiNovoLi({ descricaoCompleta: html });
    const linha = await diff(m, () =>
      escreverProdutoNovoLi(
        m.motor,
        { familia: FAMILIA, novo: { papel: 'pai', produto } },
        base,
        m.reservar,
      ),
    );
    const { descricao_completa: texto } = linha.depois as { descricao_completa: string };
    expect(texto).toMatch(/^<img src="https:\/\/x\.invalid\/a\?token=<redacted>">a+<cortado:\d+>$/);
    expect(texto.endsWith(`<cortado:${String(html.length)}>`)).toBe(true);
    expect(texto.length).toBeLessThan(MAX_TEXTO_NA_LINHA_LI + 50);
    expect(JSON.stringify(m.linhas)).not.toContain('SEGREDO-2');
  });
});
