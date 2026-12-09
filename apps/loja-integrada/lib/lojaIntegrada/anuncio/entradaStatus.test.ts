/**
 * The ERP reads a Pausar or a Reativar decides on (master plan step 11), against the fake Firestore:
 * the conta as the pre-flight takes it, the one hop to the root, and `outroDono`. Every value is
 * invented; nothing here may reach a store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';

import { type DocData, FakeDb, asDb } from '../testing/fakeDb';
import { caminhoConta, seedConta } from '../testing/fixtures';
import { seedLinkFilho } from '../testing/reconcileEstoqueLi';
import {
  lerContaDoPreflightLi,
  lerProdutoBrutoLi,
  lerRaizDoStatusLi,
  membroDoStatusLi,
} from './entradaStatus';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('entradaStatus.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const CONTA = 'conta-1';

function seedLinkRaiz(db: FakeDb, produtoId: string, contaId: string, idLi: number): void {
  seedLinkFilho(db, produtoId, `${contaId}-${String(idLi)}`, contaId, idLi, {
    paiProdutoIntegradaId: null,
  });
}

async function membro(db: FakeDb, links: readonly unknown[], dados: DocData = { sku: 'SKU-A' }) {
  return membroDoStatusLi(asDb(db), CONTA, { id: 'prod-pai', dados }, links);
}

/** The produto's own link documents, as the dispatch and the start read them. */
function linksDe(db: FakeDb, produtoId: string): DocData[] {
  return db
    .idsEm(`produtos/${produtoId}/produtolojaintegrada`)
    .map((id) => db.ler(`produtos/${produtoId}/produtolojaintegrada/${id}`) ?? {});
}

const consultasDeGrupo = (db: FakeDb) => db.consultas.filter((c) => c.grupo === true).length;

describe('lerContaDoPreflightLi', () => {
  it('a conta as the pre-flight takes it', async () => {
    const db = new FakeDb();
    seedConta(db, CONTA, { nome: 'Loja Teste' });
    expect(await lerContaDoPreflightLi(asDb(db), CONTA)).toEqual({
      id: CONTA,
      nome: 'Loja Teste',
      ativo: true,
      tabelaNormalId: null,
      tabelaNormalNome: null,
      tabelaPromocionalId: null,
      tabelaPromocionalNome: null,
      temDeposito: false,
    });
  });

  it('inactive only when `ativo` is false: a conta with no `ativo` is active (pair)', async () => {
    const db = new FakeDb();
    seedConta(db, CONTA, { ativo: false });
    db.seed(caminhoConta('conta-2'), { tipo: INTEGRACAO_TIPO.lojaIntegrada, nome: 'Loja 2' });
    expect((await lerContaDoPreflightLi(asDb(db), CONTA))?.ativo).toBe(false);
    expect((await lerContaDoPreflightLi(asDb(db), 'conta-2'))?.ativo).toBe(true);
  });

  it('a conta document off its schema, with no `ativo`, is active too', async () => {
    const db = new FakeDb();
    const conta = { tipo: INTEGRACAO_TIPO.lojaIntegrada, nome: 'Loja 2', cor: 'azul' };
    db.seed(caminhoConta('conta-2'), conta);
    expect((await lerContaDoPreflightLi(asDb(db), 'conta-2'))?.ativo).toBe(true);
  });

  it('⚠️ NEAR-MISS: a conta of another tipo, or none, is no conta', async () => {
    const db = new FakeDb();
    seedConta(db, CONTA, { tipo: INTEGRACAO_TIPO.lojaIntegrada + 1 });
    expect(await lerContaDoPreflightLi(asDb(db), CONTA)).toBeNull();
    expect(await lerContaDoPreflightLi(asDb(db), 'conta-2')).toBeNull();
  });

  it('a depósito and the tabelas, in both stored ref forms; none ⇒ false and null (pair)', async () => {
    const db = new FakeDb();
    const conta = { tipo: INTEGRACAO_TIPO.lojaIntegrada, nome: 'Loja' };
    db.seed(caminhoConta('conta-a'), {
      ...conta,
      depositoOuterRef: 'documents/depositos/dep-1',
      tabelaNormalOuterRef: 'documents/listaDePrecos/tab-n',
      tabelaPromocionalOuterRef: 'listaDePrecos/tab-p',
    });
    db.seed(caminhoConta('conta-b'), { ...conta, depositoOuterRef: 'depositos/dep-1' });
    db.seed(caminhoConta('conta-c'), { ...conta, depositoOuterRef: 'documents/filiais/dep-1' });
    const a = await lerContaDoPreflightLi(asDb(db), 'conta-a');
    expect(a).toMatchObject({
      temDeposito: true,
      tabelaNormalId: 'tab-n',
      tabelaPromocionalId: 'tab-p',
    });
    expect((await lerContaDoPreflightLi(asDb(db), 'conta-b'))?.temDeposito).toBe(true);
    expect((await lerContaDoPreflightLi(asDb(db), 'conta-c'))?.temDeposito).toBe(false);
  });
});

describe('lerRaizDoStatusLi, the one hop', () => {
  it('a child ⇒ its parent’s id and data', async () => {
    const db = new FakeDb();
    db.seed('produtos/prod-pai', { sku: 'SKU-A' });
    db.seed('produtos/prod-filho-1', { sku: 'SKU-A-1', paiId: 'prod-pai' });
    expect(await lerRaizDoStatusLi(asDb(db), 'prod-filho-1')).toEqual({
      raizId: 'prod-pai',
      dados: { sku: 'SKU-A' },
    });
  });

  it.each([
    ['no `paiId`', {}],
    ['a self-parent', { paiId: 'prod-pai' }],
    ['an empty `paiId`', { paiId: '' }],
  ])('⚠️ NEAR-MISS: %s is a root: itself, no second read', async (_caso, over) => {
    const db = new FakeDb();
    db.seed('produtos/prod-pai', { sku: 'SKU-A', ...over });
    expect(await lerRaizDoStatusLi(asDb(db), 'prod-pai')).toEqual({
      raizId: 'prod-pai',
      dados: { sku: 'SKU-A', ...over },
    });
    expect(db.leituras).toEqual(['produtos/prod-pai']);
  });

  it('an absent produto, and a child whose parent is gone ⇒ no data', async () => {
    const db = new FakeDb();
    db.seed('produtos/prod-filho-1', { paiId: 'prod-pai' });
    expect(await lerRaizDoStatusLi(asDb(db), 'prod-outro')).toEqual({
      raizId: 'prod-outro',
      dados: null,
    });
    expect(await lerRaizDoStatusLi(asDb(db), 'prod-filho-1')).toEqual({
      raizId: 'prod-pai',
      dados: null,
    });
  });

  it('a `paiId` that is no document id is never read: the clicked produto, with its own data', async () => {
    const db = new FakeDb();
    db.seed('produtos/prod-filho-1', { sku: 'SKU-A-1', paiId: 'a/b' });
    expect(await lerRaizDoStatusLi(asDb(db), 'prod-filho-1')).toEqual({
      raizId: 'prod-filho-1',
      dados: { sku: 'SKU-A-1', paiId: 'a/b' },
    });
    expect(db.leituras).toEqual(['produtos/prod-filho-1']);
  });

  it('a parent that names a parent is not followed', async () => {
    const db = new FakeDb();
    db.seed('produtos/prod-avo', {});
    db.seed('produtos/prod-pai', { paiId: 'prod-avo' });
    db.seed('produtos/prod-filho-1', { paiId: 'prod-pai' });
    const r = await lerRaizDoStatusLi(asDb(db), 'prod-filho-1');
    expect(r).toEqual({ raizId: 'prod-pai', dados: { paiId: 'prod-avo' } });
    expect(db.leituras).not.toContain('produtos/prod-avo');
  });
});

describe('membroDoStatusLi, `outroDono`', () => {
  it.each(['documents/integracao/conta-1', 'integracao/conta-1'])(
    'another produto linked to the same store id for this conta ⇒ its id and name (conta ref %s)',
    async (forma) => {
      const db = new FakeDb();
      for (const produtoId of ['prod-pai', 'prod-outro']) {
        seedLinkFilho(db, produtoId, 'link-500', CONTA, 500, {
          paiProdutoIntegradaId: null,
          contaLojaIntegrada: forma,
        });
      }
      db.seed('produtos/prod-outro', { nome: 'Produto Outro' });
      expect((await membro(db, linksDe(db, 'prod-pai'))).outroDono).toEqual({
        id: 'prod-outro',
        nome: 'Produto Outro',
      });
    },
  );

  it('the member carries the root, its links and no ambiguous stock', async () => {
    const db = new FakeDb();
    seedLinkRaiz(db, 'prod-pai', CONTA, 500);
    seedLinkRaiz(db, 'prod-outro', CONTA, 500);
    db.seed('produtos/prod-outro', { nome: 'Produto Outro' });
    const m = await membro(db, linksDe(db, 'prod-pai'));
    expect(m.outroDono).toEqual({ id: 'prod-outro', nome: 'Produto Outro' });
    expect(m).toMatchObject({ id: 'prod-pai', estoquesAmbiguos: [] });
    expect(m.links).toHaveLength(1);
  });

  it('⚠️ NEAR-MISS: only the root is linked to it ⇒ none', async () => {
    const db = new FakeDb();
    seedLinkRaiz(db, 'prod-pai', CONTA, 500);
    expect((await membro(db, linksDe(db, 'prod-pai'))).outroDono).toBeNull();
    expect(consultasDeGrupo(db)).toBe(1);
  });

  it('⚠️ NEAR-MISS: another conta’s link to the same store id ⇒ none', async () => {
    const db = new FakeDb();
    seedLinkRaiz(db, 'prod-pai', CONTA, 500);
    seedLinkRaiz(db, 'prod-outro', 'conta-2', 500);
    db.seed('produtos/prod-outro', { nome: 'Produto Outro' });
    expect((await membro(db, linksDe(db, 'prod-pai'))).outroDono).toBeNull();
  });

  it('three owners (the root and two others) ⇒ the first other, by id', async () => {
    const db = new FakeDb();
    seedLinkRaiz(db, 'prod-pai', CONTA, 500);
    seedLinkRaiz(db, 'prod-outro-b', CONTA, 500);
    seedLinkRaiz(db, 'prod-outro-a', CONTA, 500);
    expect((await membro(db, linksDe(db, 'prod-pai'))).outroDono).toEqual({
      id: 'prod-outro-a',
      nome: null,
    });
  });

  it.each([
    ['no document', undefined],
    ['a blank name', { nome: ' ' }],
    ['a name that is no text', { nome: 7 }],
  ])('the other produto with %s ⇒ `nome: null`', async (_caso, dados) => {
    const db = new FakeDb();
    seedLinkRaiz(db, 'prod-pai', CONTA, 500);
    seedLinkRaiz(db, 'prod-outro', CONTA, 500);
    if (dados !== undefined) db.seed('produtos/prod-outro', dados);
    expect((await membro(db, linksDe(db, 'prod-pai'))).outroDono).toEqual({
      id: 'prod-outro',
      nome: null,
    });
  });

  it.each([
    ['an unlinked root', [], { sku: 'SKU-A' }],
    ['a root that names a parent', 'linked', { paiId: 'prod-avo' }],
  ])('%s ⇒ none, with no query at all', async (_caso, links, dados) => {
    const db = new FakeDb();
    seedLinkRaiz(db, 'prod-pai', CONTA, 500);
    seedLinkRaiz(db, 'prod-outro', CONTA, 500);
    const m = await membro(db, links === 'linked' ? linksDe(db, 'prod-pai') : [], dados);
    expect(m.outroDono).toBeNull();
    expect(db.consultas).toEqual([]);
  });
});

describe('lerProdutoBrutoLi', () => {
  it('the stored document whole, or null', async () => {
    const db = new FakeDb();
    db.seed('produtos/prod-pai', { sku: 'SKU-A', qualquer: { a: 1 } });
    expect(await lerProdutoBrutoLi(asDb(db), 'prod-pai')).toEqual({
      sku: 'SKU-A',
      qualquer: { a: 1 },
    });
    expect(await lerProdutoBrutoLi(asDb(db), 'prod-outro')).toBeNull();
  });
});
