import { describe, expect, it } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import {
  EFEITO_PROBLEMA_ANUNCIO,
  SITUACAO_PROBLEMA_ANUNCIO,
  assinaturaDoProblema,
  idProblemaAnuncio,
  type ConteudoProblemaAnuncio,
} from '@delfrance/schemas';
import { aplicarAcaoNoProblemaAnuncio, gravarProblemaAnuncio } from './gravarProblemaAnuncio';
import type { ObservacaoProblemaAnuncio } from './transicao';

const ALVO = { canal: 'mercadoLivre', contaId: 'c1', anuncioId: 'MLB1' } as const;
const ID = idProblemaAnuncio(ALVO);
const LINHA = `problemasAnuncio/${ID}`;
const DONO = { produtoId: 'p1', sku: 'SKU-1', linkDocId: 'link-1' };

function conteudo(over: Partial<ConteudoProblemaAnuncio> = {}): ConteudoProblemaAnuncio {
  return {
    efeito: EFEITO_PROBLEMA_ANUNCIO.parado,
    codigos: ['A'],
    problemas: [
      { codigo: 'A', motivo: 'm', remedio: null, secoes: [], evidencias: [], prazo: null },
    ],
    motivoLido: true,
    prazo: null,
    ...over,
  };
}
const problema = (over?: Partial<ConteudoProblemaAnuncio>): ObservacaoProblemaAnuncio => ({
  tipo: 'problema',
  conteudo: conteudo(over),
});

const grpc = (code: number) => Object.assign(new Error(String(code)), { code });

/** `create` / `get` / `update` with a real `lastUpdateTime` precondition. */
function fakeDb() {
  const docs = new Map<string, { data: Record<string, unknown>; updateTime: number }>([
    ['produtos/p1', { data: { nome: 'Camiseta' }, updateTime: 1 }],
  ]);
  const estado = { relogio: 1, escritas: 0, depoisDeLer: null as null | (() => Promise<unknown>) };
  const ref = (path: string) => ({
    path,
    get: async () => {
      const doc = docs.get(path);
      const snap = {
        exists: doc !== undefined,
        updateTime: doc?.updateTime,
        data: () => doc?.data,
      };
      if (path === LINHA) {
        const interferir = estado.depoisDeLer;
        estado.depoisDeLer = null;
        await interferir?.();
      }
      return snap;
    },
    create: (data: Record<string, unknown>) => {
      if (docs.has(path)) return Promise.reject(grpc(6));
      estado.escritas += 1;
      docs.set(path, { data, updateTime: (estado.relogio += 1) });
      return Promise.resolve();
    },
    update: (patch: Record<string, unknown>, pre: { lastUpdateTime: number }) => {
      const doc = docs.get(path);
      if (doc === undefined) return Promise.reject(grpc(5));
      if (doc.updateTime !== pre.lastUpdateTime) return Promise.reject(grpc(9));
      estado.escritas += 1;
      docs.set(path, {
        data: { ...doc.data, ...patch },
        updateTime: (estado.relogio += 1),
      });
      return Promise.resolve();
    },
  });
  const db = {
    collection: (c: string) => ({ doc: (d: string) => ref(`${c}/${d}`) }),
    doc: (p: string) => ref(p),
  } as unknown as Firestore;
  return { db, estado, linha: () => docs.get(LINHA)?.data };
}

const observar = (db: Firestore, o: ObservacaoProblemaAnuncio, agoraMs: number, dono = DONO) =>
  gravarProblemaAnuncio(db, ALVO, dono, o, agoraMs);
const ignorar = (db: Firestore, over?: Partial<ConteudoProblemaAnuncio>) =>
  aplicarAcaoNoProblemaAnuncio(
    db,
    ID,
    { tipo: 'ignorar', motivo: 'não vendo mais', assinatura: assinaturaDoProblema(conteudo(over)) },
    { uid: 'u1', agoraMs: 1_500 },
  );

describe('gravarProblemaAnuncio', () => {
  it('opens a row with the produto name, and an identical reading writes nothing', async () => {
    const { db, estado, linha } = fakeDb();
    expect(await observar(db, problema(), 1_000)).toBe('aberto');
    expect(linha()).toMatchObject({
      situacao: 'aberto',
      produtoNome: 'Camiseta',
      sku: 'SKU-1',
      linkDocId: 'link-1',
      detectadoEm: 1_000,
    });
    expect(await observar(db, problema(), 2_000)).toBe('inalterado');
    expect(estado.escritas).toBe(1);
  });

  it('losing a link closes only the row that link owns', async () => {
    const { db, linha } = fakeDb();
    await observar(db, problema(), 1_000);
    const antigo = { ...DONO, linkDocId: 'link-0' };
    expect(await observar(db, { tipo: 'desvinculado' }, 2_000, antigo)).toBe('inalterado');
    const outroProduto = { ...DONO, produtoId: 'p0' };
    expect(await observar(db, { tipo: 'desvinculado' }, 2_000, outroProduto)).toBe('inalterado');
    expect(linha()?.situacao).toBe(SITUACAO_PROBLEMA_ANUNCIO.aberto);
    expect(await observar(db, { tipo: 'desvinculado' }, 3_000)).toBe('resolvido');
  });

  it('a changed problem updates the row without moving detectadoEm', async () => {
    const { db, linha } = fakeDb();
    await observar(db, problema(), 1_000);
    expect(await observar(db, problema({ prazo: 9_000 }), 2_000)).toBe('atualizado');
    expect(linha()).toMatchObject({ detectadoEm: 1_000, atualizadoEm: 2_000, prazo: 9_000 });
  });

  it.each(['saudavel', 'encerrado', 'em-analise', 'nao-lido', 'desvinculado'] as const)(
    '%s creates no row',
    async (tipo) => {
      const { db, linha } = fakeDb();
      expect(await observar(db, { tipo }, 1_000)).toBe('inalterado');
      expect(linha()).toBeUndefined();
    },
  );

  it('a review keeps the row open, and a failed read changes nothing', async () => {
    const { db, linha } = fakeDb();
    await observar(db, problema(), 1_000);
    expect(await observar(db, { tipo: 'nao-lido' }, 2_000)).toBe('inalterado');
    expect(await observar(db, { tipo: 'em-analise' }, 2_000)).toBe('atualizado');
    expect(linha()).toMatchObject({ situacao: 'aberto', emAnalise: true });
    await observar(db, problema(), 3_000);
    expect(linha()).toMatchObject({ emAnalise: false });
  });

  it('resolving stamps the expiry, and reopening clears it', async () => {
    const { db, linha } = fakeDb();
    await observar(db, problema(), 1_000);
    expect(await observar(db, { tipo: 'saudavel' }, 2_000)).toBe('resolvido');
    expect(linha()?.expiraEm).toEqual(new Date(2_000 + 90 * 86_400_000));
    expect(await observar(db, problema(), 3_000)).toBe('reaberto');
    expect(linha()).toMatchObject({ expiraEm: null, resolvidoEm: null, detectadoEm: 3_000 });
  });

  it('a removed listing stays until it is unlinked', async () => {
    const { db, linha } = fakeDb();
    await observar(db, problema({ efeito: 'removido' }), 1_000);
    expect(await observar(db, { tipo: 'encerrado' }, 2_000)).toBe('inalterado');
    expect(linha()).toMatchObject({ situacao: 'aberto' });
    expect(await observar(db, { tipo: 'desvinculado' }, 3_000)).toBe('resolvido');
  });
});

describe('ignoring', () => {
  it('hides the same problem, even reworded, and a new code brings it back', async () => {
    const { db, linha } = fakeDb();
    await observar(db, problema(), 1_000);
    expect(await ignorar(db)).toBe('aplicado');
    expect(await ignorar(db)).toBe('sem-mudanca');
    expect(await observar(db, problema({ prazo: 7 }), 2_000)).toBe('atualizado');
    expect(linha()).toMatchObject({ situacao: 'ignorado', ignorado: { por: 'u1' } });
    expect(await observar(db, problema({ codigos: ['A', 'B'] }), 3_000)).toBe('reaberto');
    expect(linha()).toMatchObject({ situacao: 'aberto', ignorado: null, detectadoEm: 3_000 });
  });

  it('can be undone', async () => {
    const { db, linha } = fakeDb();
    await observar(db, problema(), 1_000);
    await ignorar(db);
    const quem = { uid: 'u1', agoraMs: 2_000 };
    expect(await aplicarAcaoNoProblemaAnuncio(db, ID, { tipo: 'reabrir' }, quem)).toBe('aplicado');
    expect(linha()).toMatchObject({ situacao: 'aberto', ignorado: null, detectadoEm: 1_000 });
  });

  it('refuses a row whose problem is not the one on the screen', async () => {
    const { db, linha } = fakeDb();
    expect(await ignorar(db)).toBe('inexistente');
    await observar(db, problema({ codigos: ['OUTRO'] }), 1_000);
    expect(await ignorar(db)).toBe('mudou');
    expect(linha()).toMatchObject({ situacao: 'aberto' });
    await observar(db, { tipo: 'saudavel' }, 2_000);
    expect(await ignorar(db, { codigos: ['OUTRO'] })).toBe('resolvido');
  });
});

describe('races', () => {
  it('an operator ignoring while a trigger updates loses neither write', async () => {
    const { db, estado, linha } = fakeDb();
    await observar(db, problema(), 1_000);
    estado.depoisDeLer = () => ignorar(db);
    await observar(db, problema({ prazo: 9_000 }), 2_000);
    expect(linha()).toMatchObject({ situacao: 'ignorado', prazo: 9_000 });
  });

  it('a problem that changes under the click is not hidden', async () => {
    const { db, estado, linha } = fakeDb();
    await observar(db, problema(), 1_000);
    estado.depoisDeLer = () => observar(db, problema({ codigos: ['B'] }), 2_000);
    expect(await ignorar(db)).toBe('mudou');
    expect(linha()).toMatchObject({ situacao: 'aberto', codigos: ['B'] });
  });

  it('two first sightings make one row', async () => {
    const { db, estado, linha } = fakeDb();
    estado.depoisDeLer = () => observar(db, problema(), 1_000);
    expect(await observar(db, problema(), 1_001)).toBe('inalterado');
    expect(linha()).toMatchObject({ detectadoEm: 1_000 });
  });
});
