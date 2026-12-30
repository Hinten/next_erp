/**
 * The ERP reads an Enviar decides on (master plan step 11), against the fake Firestore, and its
 * `seq` 0 check. Every value is invented; nothing here may reach a store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CODIGO_RECUSA_ANUNCIO_LI,
  MAX_VARIACOES_LI,
  anuncioLojaIntegradaSchema,
} from '@delfrance/schemas';

import { CANARIO_ENV_LI, MODO_LI, VALVULA_ENV_LI } from '../core/valvulas';
import { FakeDb, asDb } from '../testing/fakeDb';
import { ID_FILHO_ANUNCIO_LI, ID_PAI_ANUNCIO_LI } from '../testing/lojaAnuncioLi';
import { seedLinkFilho } from '../testing/reconcileEstoqueLi';
import {
  CONTA_ENVIAR_LI as CONTA,
  FICHA_ENVIAR_LI as FICHA,
  FILHO_ENVIAR_LI as FILHO,
  RAIZ_ENVIAR_LI as RAIZ,
  type OpcoesFamiliaEnviarLi,
  seedFamiliaEnviarLi,
} from '../testing/rigEnviarLi';
import type { DepsAnuncioLi, EntradaDoPassoLi } from './despachoAnuncio';
import { conferirInicioDoEnviarLi, contarFotosDoErpLi, lerEntradaEnviarLi } from './entradaEnviar';
import type { PosseAnuncioLi } from './estadoAnuncio';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('entradaEnviar.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const LIGADO = { [VALVULA_ENV_LI.anuncio]: MODO_LI.on, [CANARIO_ENV_LI.anuncio]: '*' };

function montar(o: OpcoesFamiliaEnviarLi = {}) {
  const db = new FakeDb();
  seedFamiliaEnviarLi(db, o);
  return db;
}

const linksDe = (db: FakeDb, produtoId: string) =>
  db
    .idsEm(`produtos/${produtoId}/produtolojaintegrada`)
    .map((id) => db.ler(`produtos/${produtoId}/produtolojaintegrada/${id}`) ?? {});

const ler = (db: FakeDb, ambiente: Record<string, string> = LIGADO) =>
  lerEntradaEnviarLi(asDb(db), {
    contaId: CONTA,
    produtoId: RAIZ,
    ficha: FICHA,
    ambiente,
    vinculosDaRaiz: linksDe(db, RAIZ),
  });

describe('lerEntradaEnviarLi', () => {
  it('the family as the pre-flight takes it: no credential read, the grupo with its names', async () => {
    const db = montar();
    const e = await ler(db);
    expect(e).toMatchObject({
      conta: { id: CONTA, ativo: true, tabelaNormalNome: null },
      credencial: 'nao-lida',
      raiz: { id: RAIZ, outroDono: null, estoquesAmbiguos: [] },
      filhos: [{ id: FILHO, outroDono: null, estoquesAmbiguos: [] }],
      grupos: [{ id: 'grupo-1', nome: 'Cor', variantesIds: ['var-1'] }],
      ficha: FICHA,
      descricaoErp: '<p>texto</p>',
      tabela: { tipo: 'sem-tabela' },
      fluxosAbertos: { preco: false, estoque: false },
      simulacao: false,
    });
    expect(e.grupos[0]?.nomesDasVariantes).toEqual({ 'var-1': 'Azul' });
    expect(e.filhos[0]?.links).toEqual(linksDe(db, FILHO));
  });

  it.each([
    ['unset', {}],
    ['dry-run', { [VALVULA_ENV_LI.anuncio]: MODO_LI.dryRun, [CANARIO_ENV_LI.anuncio]: '*' }],
    ['on, outside the canary', { [VALVULA_ENV_LI.anuncio]: MODO_LI.on }],
  ])('the listing valve %s ⇒ a dry run', async (_c, ambiente) => {
    expect((await ler(montar(), ambiente)).simulacao).toBe(true);
  });

  it('the price and stock valves open for this conta only under `on` with a canary', async () => {
    const ambiente = {
      ...LIGADO,
      [VALVULA_ENV_LI.preco]: MODO_LI.on,
      [CANARIO_ENV_LI.preco]: '*',
      [VALVULA_ENV_LI.estoque]: MODO_LI.dryRun,
      [CANARIO_ENV_LI.estoque]: '*',
    };
    expect((await ler(montar(), ambiente)).fluxosAbertos).toEqual({ preco: true, estoque: false });
  });

  it('the children in `ordem`, one without it last, ties by id; the root naming itself left out', async () => {
    const db = montar({ filho: { ordem: 3 } });
    db.seed('produtos/prod-filho-0', { sku: 'SKU-A-0', paiId: RAIZ, ordem: 2 });
    db.seed('produtos/prod-filho-9', { sku: 'SKU-A-9', paiId: RAIZ });
    db.seed('produtos/prod-filho-2', { sku: 'SKU-A-2', paiId: RAIZ, ordem: 2 });
    db.seed(`produtos/${RAIZ}`, { ...db.ler(`produtos/${RAIZ}`), paiId: RAIZ });
    const e = await ler(db);
    expect(e.filhos.map((f) => f.id)).toEqual([
      'prod-filho-0',
      'prod-filho-2',
      FILHO,
      'prod-filho-9',
    ]);
  });

  it('one variation more than the store takes is read, for the pre-flight to refuse', async () => {
    const db = montar();
    for (let i = 2; i <= MAX_VARIACOES_LI + 1; i += 1) {
      db.seed(`produtos/prod-filho-${String(i)}`, { sku: `SKU-A-${String(i)}`, paiId: RAIZ });
    }
    expect((await ler(db)).filhos).toHaveLength(MAX_VARIACOES_LI + 1);
    // ⚠️ NEAR-MISS: however many the ERP holds, never more than two past the limit are read.
    for (let i = 2; i <= 10; i += 1) {
      db.seed(`produtos/prod-extra-${String(i)}`, { sku: `SKU-B-${String(i)}`, paiId: RAIZ });
    }
    expect((await ler(db)).filhos).toHaveLength(MAX_VARIACOES_LI + 2);
  });

  it('a variation linked where another produto is linked too ⇒ its other owner, by name', async () => {
    const db = montar();
    db.seed('produtos/prod-outro', { sku: 'SKU-X', nome: 'Outro produto' });
    seedLinkFilho(db, 'prod-outro', 'link-501', CONTA, ID_FILHO_ANUNCIO_LI);
    const e = await ler(db);
    expect(e.filhos[0]?.outroDono).toEqual({ id: 'prod-outro', nome: 'Outro produto' });
  });

  describe('the description and its size chart', () => {
    const comTabela = (ref: unknown) => montar({ raiz: { tabelaDeMedidasModaUid: ref } });

    it('a chart the produto names ⇒ its text', async () => {
      const db = comTabela('tabMedi/tab-1');
      db.seed('tabMedi/tab-1', { nome: 'Camisas', descricao: '<p>P: 50</p>' });
      expect((await ler(db)).tabela).toEqual({ tipo: 'tabela', texto: '<p>P: 50</p>' });
    });

    it('a chart with no text ⇒ `null` text, never “not found”', async () => {
      const db = comTabela('tabMedi/tab-1');
      db.seed('tabMedi/tab-1', { nome: 'Camisas', descricao: null });
      expect((await ler(db)).tabela).toEqual({ tipo: 'tabela', texto: null });
    });

    it.each([
      ['a document that does not exist', 'tabMedi/tab-9'],
      ['a ref outside the charts', 'produtos/tab-1'],
    ])('⚠️ NEAR-MISS: %s ⇒ nao-encontrada', async (_c, ref) => {
      expect((await ler(comTabela(ref))).tabela).toEqual({ tipo: 'nao-encontrada' });
    });

    it('a chart text that does not read ⇒ thrown, never read as no chart', async () => {
      const db = comTabela('tabMedi/tab-1');
      db.seed('tabMedi/tab-1', { nome: 'Camisas', descricao: 7 });
      await expect(ler(db)).rejects.toThrow(TypeError);
    });

    it('no description document ⇒ `null`; one that does not read ⇒ thrown', async () => {
      expect((await ler(montar({ descricao: null }))).descricaoErp).toBeNull();
      const db = montar();
      db.seed(`produtos/${RAIZ}/extraData/singleton`, { descricao: ['x'] });
      await expect(ler(db)).rejects.toThrow(TypeError);
    });
  });

  it('a grupo whose variants do not read ⇒ thrown, never an empty grupo', async () => {
    const db = montar();
    db.seed('grupoDeVariacoes/grupo-2', { nome: 'Tamanho', variacoes: 'P' });
    await expect(ler(db)).rejects.toThrow(TypeError);
  });

  describe("a kit's weight and box (#2358): computed from its components, in ONE loader", () => {
    const RECEITA = {
      'comp-1': { quantidade: 1, limitarEstoque: true, timestamp: null },
      'comp-2': { quantidade: 2, limitarEstoque: true, timestamp: null },
    };
    const ERRADAS = { pesoBrutoKg: 9, alturaCm: 99, larguraCm: 99, profundidadeCm: 99 };
    const componentes = (db: FakeDb) => {
      db.seed('produtos/comp-1', {
        sku: 'C-1',
        pesoBrutoKg: 0.1,
        alturaCm: 5,
        larguraCm: 6,
        profundidadeCm: 7,
      });
      db.seed('produtos/comp-2', {
        sku: 'C-2',
        pesoBrutoKg: 0.2,
        alturaCm: 3,
        larguraCm: 8,
        profundidadeCm: 9,
      });
    };

    it('every kit variation gets its computed values; a component shared by all is read ONCE', async () => {
      const db = montar({ filho: { componentesKit: RECEITA, ...ERRADAS } });
      for (const n of [2, 3, 4]) {
        db.seed(`produtos/prod-filho-${String(n)}`, {
          sku: `SKU-A-${String(n)}`,
          paiId: RAIZ,
          componentesKit: RECEITA,
          ...ERRADAS,
        });
      }
      componentes(db);
      const e = await ler(db);
      expect(e.filhos).toHaveLength(4);
      for (const f of e.filhos) {
        expect(f.dimensoesKit?.efetivas).toMatchObject({
          origem: 'kit',
          dimensoes: { pesoBrutoKg: 0.5 },
        });
      }
      expect(db.leituras.filter((c) => c === 'produtos/comp-1')).toHaveLength(1);
      expect(db.leituras.filter((c) => c === 'produtos/comp-2')).toHaveLength(1);
      // The main product is no kit: nothing computed for it.
      expect(e.raiz?.dimensoesKit).toBeNull();
    });

    it('⚠️ NEAR-MISS: no kit in the family ⇒ no component read, nothing computed', async () => {
      const db = montar();
      componentes(db);
      const e = await ler(db);
      expect(e.filhos[0]?.dimensoesKit).toBeNull();
      expect(db.leituras.filter((c) => c.startsWith('produtos/comp-'))).toEqual([]);
    });

    it('a kit whose components give no box ⇒ how a refusal names those components (SKU, else name)', async () => {
      const db = montar({ filho: { componentesKit: RECEITA, ...ERRADAS } });
      db.seed('produtos/comp-1', { sku: 'C-1', pesoBrutoKg: 0.1 });
      db.seed('produtos/comp-2', { nome: 'Peça dois' });
      const e = await ler(db);
      expect(e.filhos[0]?.dimensoesKit?.rotulos).toEqual({
        'comp-1': 'C-1',
        'comp-2': 'Peça dois',
      });
    });
  });

  it('no root ⇒ no member at all', async () => {
    const db = new FakeDb();
    seedFamiliaEnviarLi(db);
    const semRaiz = new FakeDb();
    for (const c of ['integracao/conta-1', 'grupoDeVariacoes/grupo-1']) {
      semRaiz.seed(c, db.ler(c) ?? {});
    }
    const e = await ler(semRaiz);
    expect(e).toMatchObject({ raiz: null, filhos: [], tabela: { tipo: 'sem-tabela' } });
  });
});

describe('contarFotosDoErpLi', () => {
  const contar = (db: FakeDb) => contarFotosDoErpLi(asDb(db), RAIZ);
  const vinteEUma = Array.from({ length: 21 }, (_, i) => `arq-${String(i + 1)}`);

  it('the main product’s photos and each variation’s first, once each; neither the chart nor a file is read', async () => {
    const db = montar({
      fotos: { raiz: ['arq-1', 'arq-2'], filho: ['arq-3', 'arq-4'], tabela: ['arq-5'] },
    });
    db.leituras.length = 0;
    expect(await contar(db)).toBe(3);
    expect(db.leituras).toEqual([`produtos/${RAIZ}`]);
  });

  it.each([
    ['a photo with no file at all', 1, { fotos: { raiz: ['arq-1'] }, arquivos: { 'arq-1': null } }],
    ['a photo list that does not read', 1, { raiz: { fotos: 'x' } }],
    ['21 photos and a chart', 20, { fotos: { raiz: vinteEUma, tabela: ['arq-t'] } }],
    ['NEAR-MISS: the size chart’s photo alone', 0, { fotos: { tabela: ['arq-5'] } }],
    ['no photo', 0, {}],
  ] as const satisfies readonly (readonly [string, number, OpcoesFamiliaEnviarLi])[])(
    '%s ⇒ %i',
    async (_caso, n, o) => {
      expect(await contar(montar(o))).toBe(n);
    },
  );

  it('the root produto gone ⇒ `null`, never 0', async () => {
    expect(await contar(new FakeDb())).toBeNull();
  });
});

describe('conferirInicioDoEnviarLi, the `seq` 0 check', () => {
  const entrada = (db: FakeDb, over: Record<string, unknown> = {}): EntradaDoPassoLi => ({
    db: asDb(db),
    doc: anuncioLojaIntegradaSchema.parse({
      contaId: CONTA,
      produtoId: RAIZ,
      acao: 'enviar',
      estado: 'executando',
      ficha: FICHA,
      ...over,
    }),
    posse: {} as PosseAnuncioLi,
    vinculosDaRaiz: linksDe(db, RAIZ),
    deps: { ambiente: LIGADO } as unknown as DepsAnuncioLi,
  });

  it('a family with nothing to refuse ⇒ its members in order, each with its store id', async () => {
    const db = montar();
    expect(await conferirInicioDoEnviarLi(entrada(db))).toEqual({
      problemas: [],
      membros: [
        { produtoId: RAIZ, idLi: ID_PAI_ANUNCIO_LI, feito: false, pular: [] },
        { produtoId: FILHO, idLi: ID_FILHO_ANUNCIO_LI, feito: false, pular: [] },
      ],
    });
  });

  it('⚠️ NEAR-MISS: a refusal ⇒ the problems with their sentences, the stored members kept', async () => {
    const db = montar();
    db.seed(`integracao/${CONTA}`, { ...db.ler(`integracao/${CONTA}`), ativo: false });
    const r = await conferirInicioDoEnviarLi(entrada(db));
    expect(r.membros).toBeNull();
    expect(r.problemas).toEqual([
      expect.objectContaining({ codigo: CODIGO_RECUSA_ANUNCIO_LI.contaInativa, produtoId: null }),
    ]);
    expect(r.problemas[0]?.mensagem).not.toBe('');
  });

  it('a job with no card ⇒ thrown: every Enviar start writes one', async () => {
    await expect(conferirInicioDoEnviarLi(entrada(montar(), { ficha: null }))).rejects.toThrow(
      TypeError,
    );
  });
});
