import { describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import {
  buildFotoRefsFromArquivoId,
  type Foto,
  type FotoReferencia,
  fotoReferenciaSchema,
  varianteFakePath,
} from '@delfrance/schemas';
import { DELETE_MARK } from '@delfrance/ui';

vi.mock('@/lib/data/fotoReferenciaCollection', () => ({
  fotoReferenciaCollection: {
    docRef: (_db: unknown, { produtoId }: { produtoId: string }, id: string) => ({
      id,
      path: `produtos/${produtoId}/fotosReferencia/${id}`,
    }),
  },
}));

import {
  ARCHIVE_MARK,
  escritasDeReferencias,
  estaNaGaleria,
  type FotoEditavel,
  restaurarNaGaleria,
  separarFotosArquivadas,
} from './fotosReferencia';

const AZUL = varianteFakePath('cores', 'azul');
const foto = (id: string, over: Partial<FotoEditavel> = {}): FotoEditavel => ({
  ...buildFotoRefsFromArquivoId(id),
  grupoDeVariacoesOuterRef: null,
  variantePath: null,
  ...over,
});
const marcada = (id: string, over: Partial<FotoEditavel> = {}) =>
  foto(id, { [ARCHIVE_MARK]: true, ...over });
const referencia = (f: Foto): FotoReferencia =>
  fotoReferenciaSchema.parse({ ...f, arquivadaEm: 1, origem: 'mcp', propostaId: 'p' });
const ids = (fotos: Foto[] | null) => fotos?.map((f) => f.arquivoOuterRef.split('/').pop());

describe('separarFotosArquivadas', () => {
  it('returns the very same value when nothing is marked, so an untouched field stays clean', () => {
    const fotos = [foto('a')];
    expect(separarFotosArquivadas(fotos).fotos).toBe(fotos);
    expect(separarFotosArquivadas(null)).toEqual({ fotos: null, arquivar: [] });
  });

  it('takes marked photos out and leaves no marker behind', () => {
    const { fotos, arquivar } = separarFotosArquivadas([foto('a'), marcada('b'), foto('c')]);
    expect(ids(fotos)).toEqual(['a', 'c']);
    expect(arquivar).toEqual([{ arquivoId: 'b', foto: foto('b') }]);
  });

  it('EQUAL pair: a photo still in another gallery, under either ref spelling, is not archived', () => {
    for (const ref of ['documents/arquivos/p_h', 'arquivos/p_h']) {
      const { fotos, arquivar } = separarFotosArquivadas([
        marcada('p_h', { variantePath: AZUL }),
        foto('p_h', { arquivoOuterRef: ref }),
      ]);
      expect(fotos).toHaveLength(1);
      expect(arquivar).toEqual([]);
    }
  });

  it('NEAR-MISS: a photo whose id differs only in case does not keep the archived one', () => {
    const { arquivar } = separarFotosArquivadas([marcada('p_h'), foto('p_H')]);
    expect(arquivar.map((a) => a.arquivoId)).toEqual(['p_h']);
  });

  it('archives a photo once when it leaves two galleries', () => {
    const { fotos, arquivar } = separarFotosArquivadas([
      marcada('a'),
      marcada('a', { variantePath: AZUL }),
    ]);
    expect(fotos).toEqual([]);
    expect(arquivar.map((a) => a.arquivoId)).toEqual(['a']);
  });

  it('keeps in the gallery a photo that names no arquivo, instead of losing it', () => {
    const { fotos, arquivar } = separarFotosArquivadas([
      marcada('a', { arquivoOuterRef: 'documents/outra/a' }),
    ]);
    expect(fotos).toEqual([foto('a', { arquivoOuterRef: 'documents/outra/a' })]);
    expect(arquivar).toEqual([]);
  });
});

describe('restaurarNaGaleria', () => {
  it('returns to the old option while the produto still has it, else to the main gallery', () => {
    const r = referencia(
      foto('a', {
        variantePath: AZUL,
        grupoDeVariacoesOuterRef: 'documents/grupoDeVariacoes/cores',
      }),
    );
    expect(restaurarNaGaleria([], r, [AZUL])).toEqual([
      foto('a', {
        variantePath: AZUL,
        grupoDeVariacoesOuterRef: 'documents/grupoDeVariacoes/cores',
      }),
    ]);
    expect(restaurarNaGaleria([], r, [])).toEqual([foto('a')]);
  });

  it('EQUAL pair: restoring a photo already in its gallery changes nothing', () => {
    const fotos = [foto('a', { arquivoOuterRef: 'arquivos/a' })];
    expect(estaNaGaleria(fotos, referencia(foto('a')), [])).toBe(true);
    expect(restaurarNaGaleria(fotos, referencia(foto('a')), [])).toBe(fotos);
  });

  it('NEAR-MISS: restoring an id that differs only in case adds a photo', () => {
    expect(ids(restaurarNaGaleria([foto('A')], referencia(foto('a')), []))).toEqual(['A', 'a']);
  });

  it('undoes a staged exit instead of adding the photo twice', () => {
    for (const marca of [ARCHIVE_MARK, DELETE_MARK]) {
      const fotos = [foto('a', { [marca]: true })];
      expect(estaNaGaleria(fotos, referencia(foto('a')), [])).toBe(false);
      expect(restaurarNaGaleria(fotos, referencia(foto('a')), [])).toEqual([foto('a')]);
    }
  });
});

describe('escritasDeReferencias', () => {
  const lida = { arquivadaEm: 5 };
  const context = { getBaseline: (path: string) => (path.endsWith('/velha') ? lida : undefined) };
  const db = {} as Firestore;

  it('archives under the arquivo id, newest first in gallery order, as an overwrite', () => {
    const { arquivar } = separarFotosArquivadas([marcada('a'), marcada('b')]);
    const writes = escritasDeReferencias(db, 'p1', { arquivar, excluir: [] }, context);
    expect(writes).toMatchObject([
      {
        type: 'set',
        ref: { path: 'produtos/p1/fotosReferencia/a' },
        data: { ...foto('a'), origem: 'operador', propostaId: null },
        guard: { overwrite: true },
      },
      { type: 'set', ref: { id: 'b' } },
    ]);
    const [a, b] = writes.map((w) => (w.type === 'set' ? (w.data.arquivadaEm as number) : 0));
    expect(a! - b!).toBe(1);
  });

  it('deletes against the version the operator saw, and never a photo being archived', () => {
    const { arquivar } = separarFotosArquivadas([marcada('a')]);
    const writes = escritasDeReferencias(
      db,
      'p1',
      { arquivar, excluir: ['a', 'velha', 'nunca-lida'] },
      context,
    );
    expect(writes.map((w) => [w.type, (w.ref as { id: string }).id])).toEqual([
      ['set', 'a'],
      ['delete', 'velha'],
      ['delete', 'nunca-lida'],
    ]);
    expect(writes[1]!.guard).toMatchObject({ baseline: lida });
    expect(writes[1]!.guard).not.toHaveProperty('overwrite');
    // No version read: `saveRecord` refuses it instead of deleting blind.
    expect(writes[2]!.guard!.baseline).toBeUndefined();
  });

  it('a reload after a conflict on one photo unstages that photo only', () => {
    const [, b] = escritasDeReferencias(
      db,
      'p1',
      { arquivar: [], excluir: ['a', 'b', 'B'] },
      context,
    );
    const recarregar = (valor: unknown) => b!.guard!.toFormValue(lida, valor);
    expect(recarregar(['a', 'b', 'B'])).toEqual(['a', 'B']);
    expect(recarregar(['b'])).toBeNull();
    expect(recarregar(null)).toBeNull();
  });
});
