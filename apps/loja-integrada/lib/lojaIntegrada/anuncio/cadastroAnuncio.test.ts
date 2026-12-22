/**
 * The card's category and brand against the store's lists (master plan step 11): what is pending,
 * and one list looked up per call through the catalogue read, against a scripted store. Every value
 * is invented; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { CAMINHO_CATEGORIAS_LI, CAMINHO_MARCAS_LI } from '@delfrance/integrations-loja-integrada';
import {
  type AnuncioLojaIntegrada,
  CODIGO_ANUNCIO_LI,
  type FichaAnuncioLi,
  MAX_PAGINAS_CATALOGO_LI,
  anuncioLojaIntegradaSchema,
} from '@delfrance/schemas';

import { LiChamadasDesligadasError, LiContaParadaError } from '../core/erros';
import {
  type ChamadaCatalogoLi,
  type RespostaCatalogoLi,
  categoriaLi,
  marcaLi,
  paginaCatalogoLi,
  plataformaCatalogoLi,
} from '../testing/catalogoLi';
import { FakeDb, asDb, increment } from '../testing/fakeDb';
import {
  AGORA_MS,
  AMBIENTE_LIGADO,
  gravadorDeLog,
  seedConta,
  seedCredencial,
} from '../testing/fixtures';
import { cadastroPendenteLi, conferirCadastroLi } from './cadastroAnuncio';
import type { DepsAnuncioLi, EntradaComMotorLi, MotorAbertoLi } from './despachoAnuncio';

const CONTA = 'conta-1';
const FICHA: FichaAnuncioLi = {
  categorias: [12, 13],
  marca: 5,
  destaque: null,
  usado: null,
  descricao: null,
};

let fetchGlobal: ReturnType<typeof vi.fn>;
beforeEach(() => {
  __resetAllReadCaches();
  fetchGlobal = vi.fn(() => {
    throw new Error('cadastroAnuncio.test: o fetch global não pode ser chamado');
  });
  vi.stubGlobal('fetch', fetchGlobal);
});
afterEach(() => {
  expect(fetchGlobal).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  __resetAllReadCaches();
});

describe('cadastroPendenteLi', () => {
  const NADA = { categorias: [], marca: null };

  it('no store product (a create) ⇒ every id of the card', () => {
    expect(cadastroPendenteLi(FICHA, null, null)).toEqual({ categorias: [12, 13], marca: 5 });
  });

  it('ids the product already shows are never looked up, in whatever order it shows them', () => {
    expect(cadastroPendenteLi(FICHA, { categorias: [13, 12], marca: 5 }, null)).toEqual(NADA);
    expect(cadastroPendenteLi(FICHA, { categorias: [12], marca: 6 }, null)).toEqual({
      categorias: [13],
      marca: 5,
    });
  });

  it('⚠️ NEAR-MISS: a product showing 120 does not show 12', () => {
    expect(cadastroPendenteLi(FICHA, { categorias: [120, 13], marca: 5 }, null)).toEqual({
      categorias: [12],
      marca: null,
    });
  });

  it('a list this run looked up (even empty) is not looked up again; `null` is not looked', () => {
    const naLoja = { categorias: [], marca: null };
    const olhadas = { categorias: [], marcas: null };
    expect(cadastroPendenteLi(FICHA, naLoja, olhadas)).toEqual({ categorias: [], marca: 5 });
    expect(cadastroPendenteLi(FICHA, naLoja, { categorias: null, marcas: [] })).toEqual({
      categorias: [12, 13],
      marca: null,
    });
  });

  it('a card with no category or brand asks nothing', () => {
    const vazia = { ...FICHA, categorias: null, marca: null };
    expect(cadastroPendenteLi(vazia, null, null)).toEqual(NADA);
  });
});

describe('conferirCadastroLi', () => {
  type Responder = (c: ChamadaCatalogoLi) => RespostaCatalogoLi;
  const listas: Responder = (c) =>
    c.caminho === CAMINHO_CATEGORIAS_LI
      ? paginaCatalogoLi('categoria', [categoriaLi(12), categoriaLi(13), categoriaLi(120)])
      : c.caminho === CAMINHO_MARCAS_LI
        ? paginaCatalogoLi('marca', [marcaLi(5)])
        : { status: 404, corpo: {} };

  function montar(responder: Responder = listas, o: { ambiente?: object } = {}) {
    const db = new FakeDb();
    seedConta(db, CONTA, { nome: 'Loja Teste' });
    seedCredencial(db, CONTA);
    const p = plataformaCatalogoLi(responder);
    const deps = {
      ambiente: o.ambiente ?? AMBIENTE_LIGADO,
      esperar: () => Promise.resolve(),
      agoraMs: () => AGORA_MS,
      increment,
      logger: { warn: vi.fn(), error: vi.fn() },
      fetch: p.fetch,
      registro: { escrever: gravadorDeLog().escrever },
    } as unknown as DepsAnuncioLi;
    const conferir = (cadastro: AnuncioLojaIntegrada['cadastro'] = null) => {
      const doc = anuncioLojaIntegradaSchema.parse({
        contaId: CONTA,
        produtoId: 'prod-pai',
        acao: 'enviar',
        estado: 'executando',
        ficha: FICHA,
        cadastro,
      });
      const e = { db: asDb(db), doc, deps } as unknown as EntradaComMotorLi;
      const aberto = { contexto: { conta: { nome: 'Loja Teste' } } } as unknown as MotorAbertoLi;
      return conferirCadastroLi(e, aberto, cadastroPendenteLi(FICHA, null, cadastro));
    };
    return { p, conferir, caminhos: () => p.chamadas.map((c) => c.caminho) };
  }

  it('the categories first, ONE list per call, the rows asked for kept', async () => {
    const m = montar();
    expect(await m.conferir()).toEqual({
      kind: 'lido',
      cadastro: {
        categorias: [
          { id: 12, nome: 'Categoria 12' },
          { id: 13, nome: 'Categoria 13' },
        ],
        marcas: null,
      },
    });
    expect(m.caminhos()).toEqual([CAMINHO_CATEGORIAS_LI]);
  });

  it('the categories looked ⇒ the brands next, the categories kept', async () => {
    const m = montar();
    const categorias = [{ id: 12, nome: 'Categoria 12' }];
    expect(await m.conferir({ categorias, marcas: null })).toEqual({
      kind: 'lido',
      cadastro: { categorias, marcas: [{ id: 5, nome: 'Marca 5' }] },
    });
    expect(m.caminhos()).toEqual([CAMINHO_MARCAS_LI]);
  });

  it('both looked ⇒ nothing to read, zero calls', async () => {
    const m = montar();
    expect(await m.conferir({ categorias: [], marcas: [] })).toEqual({ kind: 'pronto' });
    expect(m.caminhos()).toEqual([]);
  });

  it('every call reads the store again, never a copy cached a moment before', async () => {
    const m = montar();
    await m.conferir();
    await m.conferir();
    expect(m.caminhos()).toEqual([CAMINHO_CATEGORIAS_LI, CAMINHO_CATEGORIAS_LI]);
  });

  it('a category the store no longer has ⇒ categoria-inexistente, by its id and the store’s name', async () => {
    const m = montar((c) =>
      c.caminho === CAMINHO_CATEGORIAS_LI
        ? paginaCatalogoLi('categoria', [categoriaLi(120), categoriaLi(13)])
        : listas(c),
    );
    expect(await m.conferir()).toEqual({
      kind: 'inexistente',
      erro: {
        codigo: CODIGO_ANUNCIO_LI.categoriaInexistente,
        params: { nome: '12', conta: 'Loja Teste' },
      },
    });
  });

  it('a brand the store no longer has ⇒ marca-inexistente', async () => {
    const m = montar((c) =>
      c.caminho === CAMINHO_MARCAS_LI ? paginaCatalogoLi('marca', [marcaLi(50)]) : listas(c),
    );
    expect(await m.conferir({ categorias: [], marcas: null })).toMatchObject({
      kind: 'inexistente',
      erro: { codigo: CODIGO_ANUNCIO_LI.marcaInexistente, params: { nome: '5' } },
    });
  });

  it('the brands refused (403) ⇒ looked, cannot be checked: `[]`, and the write decides', async () => {
    const m = montar((c) =>
      c.caminho === CAMINHO_MARCAS_LI ? { status: 403, corpo: {} } : listas(c),
    );
    expect(await m.conferir({ categorias: [], marcas: null })).toEqual({
      kind: 'lido',
      cadastro: { categorias: [], marcas: [] },
    });
  });

  it('a list past the page ceiling ⇒ looked, cannot be checked: `[]`', async () => {
    const total = 50 * (MAX_PAGINAS_CATALOGO_LI + 1);
    const m = montar((c) =>
      c.caminho === CAMINHO_CATEGORIAS_LI
        ? paginaCatalogoLi('categoria', [categoriaLi(120)], {
            offset: Number(c.query.find(([k]) => k === 'offset')?.[1] ?? 0),
            total,
          })
        : listas(c),
    );
    expect(await m.conferir()).toEqual({
      kind: 'lido',
      cadastro: { categorias: [], marcas: null },
    });
  });

  it.each([
    ['an outage (503)', 503],
    ['a throttle (429)', 429],
  ])('%s ⇒ look again, nothing looked', async (_c, status) => {
    const m = montar(() => ({ status, corpo: {} }));
    expect(await m.conferir()).toEqual({ kind: 'olhar' });
  });

  it('⚠️ NEAR-MISS: the categories refused (403) park the conta, and that is the dispatch’s', async () => {
    const m = montar(() => ({ status: 403, corpo: {} }));
    await expect(m.conferir()).rejects.toThrow(LiContaParadaError);
  });

  it('the read switch off ⇒ its own error, rethrown, with no call', async () => {
    const m = montar(listas, { ambiente: {} });
    await expect(m.conferir()).rejects.toThrow(LiChamadasDesligadasError);
    expect(m.caminhos()).toEqual([]);
  });
});
