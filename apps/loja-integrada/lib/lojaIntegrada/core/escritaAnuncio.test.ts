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
  LiError,
  LiHttpError,
  LiNotFoundError,
} from '@delfrance/integrations-loja-integrada';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { CAMPO_PRODUTO_LI } from '@delfrance/schemas';

import { FakeDb, type DocData, asDb } from '../testing/fakeDb';
import {
  AGORA_MS,
  TOKEN_A,
  TOKEN_B,
  caminhoCredencial,
  gravadorDeLog,
  seedConta,
  seedCredencial,
} from '../testing/fixtures';
import {
  ID_FILHO_ANUNCIO_LI,
  ID_PAI_ANUNCIO_LI,
  type OpcoesLojaAnuncioLi,
  type RespostaRoteirizadaLi,
  criarLojaAnuncioLi,
  edicaoDoFilhoLi,
  edicaoDoPaiLi,
  filhoNaLojaLi,
  filhoNovoLi,
  gravarProdutoApagandoLi,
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
  type FalhaDeCriacaoLi,
  type FotoDoPlanoLi,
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
  lerHistoricoSituacaoParaConferenciaLi,
  registrarPlanoDeFotosLi,
} from './escrita';
import { LiCredencialTrocadaError } from './erros';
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

/** The URL a photo is sent by. Its token must reach the store and nothing else. */
const URL_DA_FOTO = 'https://fotos.invalid/a?alt=media&token=SEGREDO-1';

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
  /** `muda`: the store takes every request and no answer arrives. */
  const rede = { muda: false };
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
    fetch: async (input, init) => {
      tempo.push(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`);
      const resposta = await p.fetch(input, init);
      if (!rede.muda) return resposta;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason);
        });
      });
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
  return { db, p, motor, linhas, tempo, relogio, rede, escritas, doEvento, reservar, reservas };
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
  url: URL_DA_FOTO,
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

  it("an edit's line says how its echo read", async () => {
    const m = await montar();
    await lerEEscrever(m, 'produto-corpo');
    expect(m.doEvento('escrita')).toMatchObject([
      { tipo: 'produto-corpo', resultado: 'aplicada', leituraEco: 'ok' },
    ]);
  });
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

/** The main product's id, under another conta. */
const OUTRA_CONTA: AlvoLi = { ...PAI, contaId: 'conta-2' };

it.each(['produto-corpo', 'imagem-criar', 'imagem-apagar'] as const)(
  '%s: a target of another conta is a TypeError, nothing sent; the same base still serves',
  async (tipo) => {
    const m = await montar();
    const base = await lerPara(m, tipo);
    const escrever = {
      'produto-corpo': () =>
        escreverCorpoProdutoLi(
          m.motor,
          {
            familia: FAMILIA,
            alvo: OUTRA_CONTA,
            produto: edicaoDoPaiLi({ nome: 'Outro nome' }),
            mudaAtivo: false,
          },
          base as BaseProdutoAnuncioLi<'produto-completo'>,
          m.reservar,
        ),
      'imagem-criar': () =>
        escreverImagemNovaLi(
          m.motor,
          {
            familia: FAMILIA,
            alvo: OUTRA_CONTA,
            arquivoId: 'arq-1',
            imagem: { ...IMAGEM, posicao: 1 },
          },
          base as BaseProdutoAnuncioLi<'produto-imagens'>,
          m.reservar,
        ),
      'imagem-apagar': () =>
        escreverImagemApagadaLi(
          m.motor,
          { familia: FAMILIA, alvo: OUTRA_CONTA, imagemId: FOTO_ID },
          base as BaseProdutoAnuncioLi<'produto-imagens'>,
          m.reservar,
        ),
    }[tipo];
    await expect(escrever()).rejects.toThrow(
      new TypeError('escrita: o alvo é de outra conta que a do contexto'),
    );
    nadaSaiu(m);
    expect((await ESCRITAS[tipo](m, base)).kind).toBe('enviado');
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

  it.each(['produto-completo', 'produto-imagens'] as const)(
    "a %s read of another conta's product is refused before any wait",
    async (leitura) => {
      const m = await montar();
      await expect(lerBaseAnuncioLi(m.motor, OUTRA_CONTA, leitura)).rejects.toThrow(
        new TypeError('escrita: o alvo é de outra conta que a do contexto'),
      );
      expect(m.tempo).toEqual([]);
    },
  );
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

  it('a body refused after the credential was read: nothing sent, the run takes a fresh write', async () => {
    const m = await montar();
    // The package refuses a body that repeats the store's own credential.
    const produto = paiNovoLi({ descricaoCompleta: TOKEN_A });
    const erro = await erroDe(criar(m, await lerBaseCriacaoLi(m.motor, 'SKU-B'), produto));
    expect(erro).toBeInstanceOf(LiConfigError);
    expect(classificarFalhaDeCriacaoLi(m.motor, erro)).toBe('nao-enviada');
    expect(m.reservas()).toBe(1);
    expect(m.escritas()).toEqual([]);
    expect((await criar(m, await lerBaseCriacaoLi(m.motor, 'SKU-B'))).kind).toBe('enviado');
  });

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

  it('a detail that names another product is refused, nothing sent; a fresh read sends', async () => {
    const m = await montar();
    m.p.fila.push(
      naProxima(DETALHE_PAI, 'GET', () =>
        respostaJson(200, { ...paiNaLojaLi({ imagens: [FOTO] }), id: 999 }),
      ),
    );
    const base = await LEITORES['produto-completo'](m);
    await expect(ESCRITAS['produto-corpo'](m, base)).rejects.toThrow('(id outro-valor)');
    nadaSaiu(m);
    expect((await lerEEscrever(m, 'produto-corpo')).kind).toBe('enviado');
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
    '%s: an unreadable or null photo list, or the detail of another product, writes nothing',
    async (tipo) => {
      const m = await montar();
      const detalhe = paiNaLojaLi({ imagens: [FOTO] });
      for (const over of [
        { imagens: [{ posicao: 0 }] },
        { imagens: undefined },
        { imagens: null },
        { id: 999 },
      ]) {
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

  it.each(['produto-criar', 'imagem-criar', 'imagem-apagar'] as const)(
    '%s: a read whose line cannot be written blocks it too',
    async (tipo) => {
      const m = await montar({
        // A photo path the line cannot carry; the photo list still reads.
        pai: { imagens: [{ ...FOTO, caminho: {} }] },
        // A search row too large for the line; its SKU is not the one asked for.
        outros: [paiNaLojaLi({ id: 600, sku: `SKU-B${'x'.repeat(210_000)}` })],
        loja: { buscaSku: { sempre: 'prefixo' } },
      });
      expect(await lerEEscrever(m, tipo)).toEqual({ kind: 'sem-restauracao' });
      expect(m.doEvento('restauracao')).toEqual([]);
      nadaSaiu(m);
    },
  );

  it('a dry run still shows its diff, outside the list too; `on` writes nothing', async () => {
    const pai = { imagens: ['fotos/a.jpg'] };
    const seco = await montar({ modo: MODO_LI.dryRun, pai });
    expect(await lerEEscrever(seco, 'produto-corpo')).toEqual({
      kind: 'nao-enviado',
      motivo: 'valvula',
    });
    expect(seco.doEvento('diff')).toMatchObject([{ tipo: 'produto-corpo', mudou: true }]);
    const fora = await montar({ canario: `${ID}:erp:outra`, pai });
    expect(await lerEEscrever(fora, 'produto-corpo')).toEqual({
      kind: 'nao-enviado',
      motivo: 'fora-do-canario',
    });
    expect(fora.doEvento('diff')).toHaveLength(1);
    const ligado = await montar({ pai });
    expect(await lerEEscrever(ligado, 'produto-corpo')).toEqual({ kind: 'sem-restauracao' });
    nadaSaiu(ligado);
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
    await expect(lerCorpoDeVoltaLi(m.motor, OUTRA_CONTA)).rejects.toThrow(
      new TypeError('escrita: o alvo não é o da escrita que chegou nesta execução'),
    );
    await expect(lerHistoricoSituacaoParaConferenciaLi(m.motor, PAI)).rejects.toThrow(
      'só segue uma escrita de pedido',
    );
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

  it('a description the store emptied writes one line', async () => {
    const gravacaoProduto = gravarProdutoApagandoLi(['descricao_completa']);
    const { m, r } = await escreverELer({ loja: { gravacaoProduto } });
    expect(r).toEqual({ diferentes: [CAMPO_PRODUTO_LI.descricao], desconhecidos: [] });
    expect(m.doEvento('deriva')).toMatchObject([
      { escrito: '{"descricao":"<p>texto</p>"}', lido: '{"descricao":null}' },
    ]);
  });

  it('a deriva line masks and cuts both sides, and names only the fields that differ', async () => {
    const m = await montar();
    const base = lida(await lerBaseAnuncioLi(m.motor, PAI, 'produto-completo'));
    const escrito = `<img src="https://x.invalid/a?token=SEGREDO-7">${'e'.repeat(30_000)}`;
    const lidoHtml = `<img src="https://x.invalid/a?token=SEGREDO-8">${'l'.repeat(30_000)}`;
    const produto = edicaoDoPaiLi({ nome: 'Outro nome', peso: 0.9, descricaoCompleta: escrito });
    // The read-back does not say the name: unknown, never on the line.
    const { nome: _nome, ...semNome } = base.detalhe;
    const detalhe = { ...semNome, descricao_completa: lidoHtml } as typeof base.detalhe;
    const r = conferirCorpoLi(m.motor, PAI, produto, detalhe);
    expect([...r.diferentes].sort()).toEqual([CAMPO_PRODUTO_LI.descricao, CAMPO_PRODUTO_LI.peso]);
    expect(r.desconhecidos).toEqual([CAMPO_PRODUTO_LI.nome]);
    const [linha, ...mais] = m.doEvento('deriva');
    expect(mais).toEqual([]);
    const lados = [linha?.escrito, linha?.lido].map(
      (t) => JSON.parse(String(t)) as Record<string, string>,
    );
    for (const [lado, letra] of [
      [lados[0], 'e'],
      [lados[1], 'l'],
    ] as const) {
      expect(Object.keys(lado ?? {}).sort()).toEqual(['descricao', 'peso']);
      expect(lado?.descricao).toMatch(
        new RegExp(`^<img src="https://x\\.invalid/a\\?token=<redacted>">${letra}+<cortado:\\d+>$`),
      );
    }
    expect(JSON.stringify(linha)).not.toMatch(/SEGREDO-[78]/);
  });

  it("the read-back's call line is labelled as one", async () => {
    const m = await montar();
    await lerEEscrever(m, 'produto-corpo');
    await lerCorpoDeVoltaLi(m.motor, PAI);
    const operacoes = m.linhas
      .filter((l) => l.campos.caminho === DETALHE_PAI)
      .map((l) => l.campos.operacao)
      .filter((op) => op !== undefined);
    expect(operacoes).toEqual(['lerAnuncioParaEscrita', 'lerAnuncioDeVolta']);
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

  it("an edit's store side is masked and cut like its body", async () => {
    const html = `<img src="https://x.invalid/a?token=SEGREDO-6">${'a'.repeat(30_000)}`;
    const m = await montar({ modo: MODO_LI.dryRun, pai: { descricao_completa: html } });
    const base = lida(await lerBaseAnuncioLi(m.motor, PAI, 'produto-completo'));
    const produto = edicaoDoPaiLi({ descricaoCompleta: '<p>curto</p>' });
    const o = { familia: FAMILIA, alvo: PAI, produto, mudaAtivo: false };
    const linha = await diff(m, () => escreverCorpoProdutoLi(m.motor, o, base, m.reservar));
    const { descricao: texto } = linha.antes as { descricao: string };
    expect(texto).toMatch(/^<img src="https:\/\/x\.invalid\/a\?token=<redacted>">a+<cortado:\d+>$/);
    expect(texto.endsWith(`<cortado:${String(html.length)}>`)).toBe(true);
    expect(JSON.stringify(linha.antes)).not.toContain('SEGREDO-6');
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

  describe('the plan of the photos', () => {
    /** The photos {@link ESCRITAS} writes. */
    const NOVA: FotoDoPlanoLi = {
      tipo: 'imagem-criar',
      depois: { arquivoId: 'arq-1', mime: 'image/jpeg', principal: false, posicao: 1 },
    };
    const APAGADA: FotoDoPlanoLi = { tipo: 'imagem-apagar', antes: { imagemId: FOTO_ID } };
    const DO_PAI = { familia: FAMILIA, recurso: PAI.recurso };
    const diffs = (m: Montagem) => m.linhas.filter((l) => l.campos.evento === 'diff');

    it.each([
      ['imagem-criar', NOVA],
      ['imagem-apagar', APAGADA],
    ] as const)('%s ⇒ the write’s own dry-run line, byte for byte', async (tipo, foto) => {
      const m = await montar({ modo: MODO_LI.dryRun });
      await lerEEscrever(m, tipo);
      registrarPlanoDeFotosLi(m.motor, DO_PAI, [foto]);
      const [daEscrita, doPlano, ...mais] = diffs(m).map((l) => JSON.stringify(l));
      expect(doPlano).toBe(daEscrita);
      expect(doPlano).toContain(tipo);
      expect(mais).toEqual([]);
    });

    it('one line per photo, in order, with no read, no wait and no request; the product may not exist yet', async () => {
      const m = await montar({ modo: MODO_LI.dryRun });
      registrarPlanoDeFotosLi(m.motor, { familia: FAMILIA, recurso: null }, [NOVA, APAGADA, NOVA]);
      expect(diffs(m).map((l) => [l.campos.recurso, l.campos.tipo, l.campos.mudou])).toEqual([
        [null, 'imagem-criar', true],
        [null, 'imagem-apagar', true],
        [null, 'imagem-criar', true],
      ]);
      expect(m.tempo).toEqual(['log diff', 'log diff', 'log diff']);
      expect(m.p.requisicoes).toEqual([]);
    });

    it('a family that may write ⇒ a TypeError and no line; NEAR-MISS: one outside the canary ⇒ its line, saying so', async () => {
      const m = await montar({ canario: `${ID}:erp:${FAMILIA}` });
      expect(() => registrarPlanoDeFotosLi(m.motor, DO_PAI, [NOVA])).toThrow(TypeError);
      expect(diffs(m)).toEqual([]);
      registrarPlanoDeFotosLi(m.motor, { ...DO_PAI, familia: 'prod-outro' }, [NOVA]);
      expect(diffs(m).map((l) => l.campos.motivo)).toEqual(['fora-do-canario']);
    });

    it('a motor of another flow ⇒ a TypeError and no line', async () => {
      const m = await montar({ fluxo: 'preco', modo: MODO_LI.dryRun });
      expect(() => registrarPlanoDeFotosLi(m.motor, DO_PAI, [NOVA])).toThrow(TypeError);
      expect(diffs(m)).toEqual([]);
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

/* -------------------------------------------------------------------------- */
/*                       Every answer a write can meet                        */
/* -------------------------------------------------------------------------- */

/** A scripted reply, the store's own answer (`normal`), or a request cut by its deadline. */
type Passo = RespostaRoteirizadaLi | 'normal' | 'prazo';

/** One write of `tipo` met by `passo`: one reservation, one request, and how it ended. */
async function escreverCom(tipo: TipoAnuncioLi, passo: Passo) {
  const roteiro = passo === 'normal' || passo === 'prazo' ? {} : { uma: [passo] };
  const m = await montar({
    loja: { postProduto: roteiro, putProduto: roteiro, postImagem: roteiro, deleteImagem: roteiro },
  });
  const base = await lerPara(m, tipo);
  if (passo === 'prazo') {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    m.rede.muda = true;
  }
  let fim = false;
  const promessa = Promise.allSettled([ESCRITAS[tipo](m, base)]).finally(() => {
    fim = true;
  });
  for (let i = 0; passo === 'prazo' && i < 60 && !fim; i++) {
    await vi.advanceTimersByTimeAsync(1_000);
  }
  const [desfecho] = await promessa;
  vi.useRealTimers();
  m.rede.muda = false;
  expect(m.reservas()).toBe(1);
  expect(m.escritas()).toHaveLength(1);
  return { m, resultado: desfecho.status === 'fulfilled' ? desfecho.value : desfecho.reason };
}

/** Whether the run takes another write. One it refuses sends nothing. */
async function aceitaOutra(m: Montagem, tipo: TipoAnuncioLi): Promise<boolean> {
  const antes = m.escritas().length;
  // A read of its own, so only the run can refuse it.
  const base = await lerPara(m, tipo);
  const [r] = await Promise.allSettled([ESCRITAS[tipo](m, base)]);
  if (r.status === 'fulfilled') return true;
  expect(r.reason).toEqual(
    new TypeError(
      'escrita: esta execução já enviou uma escrita que chegou ou pode ter chegado — nenhuma outra',
    ),
  );
  expect(m.escritas()).toHaveLength(antes);
  return false;
}

const respondido = (...statuses: number[]): [string, Passo][] =>
  statuses.map((status) => [String(status), { status, chegou: false }]);
const SEM_RESPOSTA: [string, Passo][] = [
  ['a dropped connection, not stored', { perdida: true, chegou: false }],
  ['a dropped connection, stored', { perdida: true, chegou: true }],
  ['a 500, stored', { status: 500, chegou: true }],
  ['a request cut by its deadline', 'prazo'],
];

const comClasse = (
  classe: FalhaDeCriacaoLi,
  casos: readonly [string, Passo][],
): [string, FalhaDeCriacaoLi, Passo][] => casos.map(([nome, passo]) => [nome, classe, passo]);

describe.each(POSTS)('%s: one POST per run, whatever the answer', (tipo) => {
  it.each<[string, Passo, 'aplicada' | 'pendente', number]>([
    ['the documented answer', 'normal', 'aplicada', 201],
    ['a 202 with an id', '202', 'pendente', 202],
  ])('%s: created, with its id', async (_nome, passo, gravada, status) => {
    const { m, resultado } = await escreverCom(tipo, passo);
    expect(resultado).toMatchObject({
      kind: 'enviado',
      resposta: { criacao: 'criada', dados: { id: 70_001 } },
    });
    expect(m.doEvento('escrita')).toMatchObject([
      { tipo, resultado: gravada, status, leituraEco: 'ok', idCriado: 70_001 },
    ]);
    expect(await aceitaOutra(m, tipo)).toBe(false);
  });

  it.each<[Passo, string]>([
    ['202-sem-id', 'formato'],
    ['sem-id', 'formato'],
    ['corpo-cortado', 'falhou'],
  ])(
    '%s: it may exist, and the line warns with no id and says how the answer read',
    async (passo, leituraEco) => {
      const { m, resultado } = await escreverCom(tipo, passo);
      expect(resultado).toMatchObject({ kind: 'enviado', resposta: { criacao: 'incerta' } });
      const linha = m.linhas.find((l) => l.campos.evento === 'escrita');
      expect(linha).toMatchObject({
        severidade: 'WARNING',
        campos: { resultado: 'incerta', leituraEco },
      });
      expect(linha?.campos).not.toHaveProperty('idCriado');
      expect(await aceitaOutra(m, tipo)).toBe(false);
    },
  );

  it.each<[string, FalhaDeCriacaoLi, Passo]>([
    ...comClasse('recusada', respondido(400, 404, 405, 413, 415, 422)),
    ...comClasse('credencial', respondido(401, 403)),
    ...comClasse('incerta', respondido(302, 304, 402, 408, 409, 410, 429, 500, 503)),
    ...comClasse('incerta', SEM_RESPOSTA),
  ])('%s: %s, closed', async (_nome, classe, passo) => {
    const { m, resultado } = await escreverCom(tipo, passo);
    expect(resultado).toBeInstanceOf(LiError);
    expect(classificarFalhaDeCriacaoLi(m.motor, resultado)).toBe(classe);
    expect(m.doEvento('escrita')).toEqual([]);
    expect(await aceitaOutra(m, tipo)).toBe(false);
  });

  it('an error after a create that landed says nothing about it', async () => {
    const { m } = await escreverCom(tipo, 'normal');
    const recusa = new LiHttpError({
      operacao: 'teste',
      caminho: '/v1/produto',
      correlationId: 'c-1',
      refCredencial: 'r.1',
      metodo: 'POST',
      status: 400,
    });
    expect(classificarFalhaDeCriacaoLi(m.motor, recusa)).toBe('incerta');
  });
});

describe.each(['produto-corpo', 'imagem-apagar'] as const)('%s: open after a refusal', (tipo) => {
  const daEdicao = tipo === 'produto-corpo';

  it.each<[Passo, string, string]>([
    ['normal', 'aplicada', 'aplicada'],
    ['202', 'pendente', 'incerta'],
    ['corpo-cortado', 'aplicada', 'incerta'],
  ])('%s: sent, closed', async (passo, edicao, exclusao) => {
    const { m, resultado } = await escreverCom(tipo, passo);
    expect(resultado).toMatchObject({
      kind: 'enviado',
      resposta: daEdicao ? {} : { exclusao: exclusao === 'aplicada' ? 'aceita' : 'incerta' },
    });
    expect(m.doEvento('escrita')).toMatchObject([{ resultado: daEdicao ? edicao : exclusao }]);
    expect(await aceitaOutra(m, 'produto-corpo')).toBe(false);
  });

  it.each(respondido(302, 400, 401, 403, 404, 409, 422))(
    '%s: not done, the run takes a fresh write',
    async (_nome, passo) => {
      const { m, resultado } = await escreverCom(tipo, passo);
      expect(resultado).toBeInstanceOf(LiHttpError);
      expect(m.doEvento('escrita')).toEqual([]);
      expect(await aceitaOutra(m, tipo)).toBe(true);
    },
  );

  it.each([...respondido(429, 500, 503), ...SEM_RESPOSTA])(
    '%s: it may have landed, closed',
    async (_nome, passo) => {
      const { m, resultado } = await escreverCom(tipo, passo);
      expect(resultado).toBeInstanceOf(LiError);
      expect(await aceitaOutra(m, 'produto-corpo')).toBe(false);
    },
  );
});

describe.each(TIPOS)('%s: a refusal before the request', (tipo) => {
  // Only a create knows that nothing went out; the others stay closed, as every older kind does.
  it('the credential cannot be read again: nothing sent, only a create goes on', async () => {
    const m = await montar();
    const falha = Object.assign(new Error('UNAVAILABLE'), { code: 14 });
    const erro = await erroDe(
      lerEEscrever(m, tipo, () => {
        m.db.falharProximaLeitura(caminhoCredencial(ID), falha);
        return Promise.resolve();
      }),
    );
    expect(erro).toBe(falha);
    const criacao = ESCRITA_ANUNCIO_LI[tipo].metodo === 'POST';
    expect(classificarFalhaDeCriacaoLi(m.motor, erro)).toBe(criacao ? 'nao-enviada' : 'incerta');
    expect(m.escritas()).toEqual([]);
    expect(await aceitaOutra(m, tipo)).toBe(criacao);
  });

  it('a token saved during the hook: nothing sent', async () => {
    const m = await montar();
    const erro = await erroDe(
      lerEEscrever(m, tipo, () => {
        seedCredencial(m.db, ID, { personalToken: TOKEN_B });
        return Promise.resolve();
      }),
    );
    expect(erro).toBeInstanceOf(LiCredencialTrocadaError);
    expect(classificarFalhaDeCriacaoLi(m.motor, erro)).toBe('nao-enviada');
    expect(m.escritas()).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*                          The photo's URL and its token                     */
/* -------------------------------------------------------------------------- */

describe('the photo URL reaches the store and nothing else', () => {
  /** An error's own text and every cause below it. */
  function textosDoErro(err: unknown): string[] {
    if (!(err instanceof Error)) return [];
    return [err.message, JSON.stringify(err), ...textosDoErro(err.cause)];
  }

  it.each<[string, Passo]>([
    ['the documented answer, which repeats it', 'normal'],
    ['a 202', '202'],
    ['a 2xx with no id', 'sem-id'],
    ['a cut body', 'corpo-cortado'],
    ...respondido(302, 400, 401, 404, 409, 422, 429, 500),
    ...SEM_RESPOSTA,
  ])('%s', async (_nome, passo) => {
    const { m, resultado } = await escreverCom('imagem-criar', passo);
    expect(m.escritas()).toMatchObject([
      { corpo: { imagem_url: URL_DA_FOTO, produto: '/api/v1/produto/500', posicao: 1 } },
    ]);
    const visto = [
      JSON.stringify(m.linhas),
      JSON.stringify(m.p.requisicoes.map((r) => r.caminho)),
      JSON.stringify(resultado),
      ...textosDoErro(resultado),
    ].join('\n');
    expect(visto).not.toContain('SEGREDO-1');
    expect(visto).not.toContain('fotos.invalid');
  });

  it('an error answer that repeats it', async () => {
    const m = await montar();
    const base = await lerPara(m, 'imagem-criar');
    m.p.fila.push(() => respostaJson(400, { imagem_url: [URL_DA_FOTO] }));
    const erro = await erroDe(ESCRITAS['imagem-criar'](m, base));
    expect([JSON.stringify(m.linhas), ...textosDoErro(erro)].join('\n')).not.toContain('SEGREDO-1');
  });

  it("a token inside the store's own description is masked on the read's line", async () => {
    const m = await montar();
    const html = [
      'https://x.invalid/a?alt=media&token=SEGREDO-3',
      'https://x.invalid/a?alt=media\\u0026token=SEGREDO-4',
      'https://x.invalid/a%3Ftoken%3DSEGREDO-5',
    ].join(' ');
    m.p.fila.push(() =>
      respostaJson(200, { id: 500, descricao_completa: html, ...paiSemDescricao() }),
    );
    await lerBaseAnuncioLi(m.motor, PAI, 'produto-imagens');
    const linhas = JSON.stringify(m.linhas);
    expect(linhas).toContain('token=<redacted>');
    expect(linhas).toContain('token%3D<redacted>');
    expect(linhas).not.toContain('SEGREDO');
  });

  it("an edit's read writes its restore line with every token of the description masked", async () => {
    const m = await montar();
    const html = [
      'https://x.invalid/a?alt=media&token=SEGREDO-6',
      'https://x.invalid/a%3Ftoken%3DSEGREDO-7',
      'https://x.invalid/a?token=SEGREDO-8',
      'https://x.invalid/fotos/token-a.jpg',
    ].join(' ');
    // The third goes out JSON-escaped (`\u003D` for `=`), as an encoder may write it.
    const texto = JSON.stringify({
      id: 500,
      descricao_completa: html,
      ...paiSemDescricao(),
    }).replace('token=SEGREDO-8', 'token\\u003DSEGREDO-8');
    expect(texto).toContain('token\\u003DSEGREDO-8');
    m.p.fila.push(
      () => new Response(texto, { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const base = lida(await lerBaseAnuncioLi(m.motor, PAI, 'produto-completo'));
    expect(base.restauracao).toBe(true);
    const restauracoes = m.doEvento('restauracao');
    expect(restauracoes).toHaveLength(1);
    const corpo = String(restauracoes[0]?.corpo);
    expect(corpo).toContain('x.invalid/a?alt=media&token=<redacted> ');
    expect(corpo).toContain('x.invalid/a%3Ftoken%3D<redacted> ');
    expect(corpo).toContain('x.invalid/a?token=<redacted> ');
    expect(corpo).toContain('https://x.invalid/fotos/token-a.jpg');
    expect(JSON.stringify(m.linhas)).not.toContain('SEGREDO');
  });

  function paiSemDescricao(): DocData {
    const { descricao_completa: _html, ...resto } = paiNaLojaLi();
    return resto;
  }
});
