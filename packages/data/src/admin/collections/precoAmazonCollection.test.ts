import { describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import {
  FASE_EXECUCAO_PRECO_AMAZON,
  TIPO_OFERTA_PRECO_AMAZON,
  TTL_POLICIES,
  idDivergenciaPrecoAmazon,
} from '@delfrance/schemas';
import {
  divergenciaEstoqueAmazonCollection,
  divergenciaPrecoAmazonCollection,
  precoAmazonCollection,
} from './index';

const CONTA = { contaId: 'conta-amz-1' };
const EXEC = 'exec-1';

/** A run as the claim writes it: the six fields it names, the rest defaulted. */
const RUN = {
  execucaoId: EXEC,
  fase: FASE_EXECUCAO_PRECO_AMAZON.paginando,
  baixarPreco: false,
  confirmarReducaoEmMassa: false,
  solicitadaPor: 'uid-1',
  iniciadaEmMs: 1,
};

/** A part of one sendable SKU (synthetic prices), its TTL stamp a real `Date`. */
const PARTE = {
  execucaoId: EXEC,
  itens: [
    {
      sku: 'SKU-1',
      vinculo: 'produtos/p1/prodAmazon/l1',
      unidadeId: 'p1',
      oferta: { tipo: TIPO_OFERTA_PRECO_AMAZON.lida, base: 50, minimo: 50, maximo: 50 },
      faixa: { base: 60, minimo: 60, maximo: 60 },
      tipoProduto: 'LUGGAGE',
      lidoEmMs: 1,
    },
  ],
  expiraEm: new Date(Date.UTC(2027, 0, 8)),
};

/** The collection-group ids each handle's `groupQuery` asks the Admin SDK for, in call order. */
function gruposPedidos(...handles: readonly { groupQuery(db: never): unknown }[]): string[] {
  const collectionGroup = vi.fn((id: string) => ({ id }));
  for (const h of handles) h.groupQuery({ collectionGroup } as never);
  return collectionGroup.mock.calls.map(([id]) => id);
}

describe('the Amazon price-run handles (step 13)', () => {
  it('resolve to the documented paths: the run by conta id, a part under its run by its own id', () => {
    expect(precoAmazonCollection.docPath({}, 'conta-amz-1')).toBe('precosAmazon/conta-amz-1');
    expect(divergenciaPrecoAmazonCollection.docPath(CONTA, idDivergenciaPrecoAmazon(EXEC, 0))).toBe(
      'precosAmazon/conta-amz-1/divergenciasPrecoAmazon/exec-1-0',
    );
  });

  it('⚠️ NEAR-MISS: the price parts are never the stock drift blocks of the same conta, and a part path needs its conta', () => {
    expect(divergenciaPrecoAmazonCollection.resolvePath(CONTA)).not.toBe(
      divergenciaEstoqueAmazonCollection.resolvePath(CONTA),
    );
    expect(() => divergenciaPrecoAmazonCollection.resolvePath({})).toThrow(/contaId/);
  });

  it('⚠️ the parts’ collection group IS a TTL policy’s group; the run’s is NOT (a run is never stamped)', () => {
    const comTtl = new Set(TTL_POLICIES.map((p) => p.collectionGroup));
    const grupos = gruposPedidos(divergenciaPrecoAmazonCollection, precoAmazonCollection);
    expect(grupos).toEqual(['divergenciasPrecoAmazon', 'precosAmazon']);
    expect(grupos.map((g) => comTtl.has(g))).toEqual([true, false]);
  });

  it('each handle parses ONLY its own shape', () => {
    expect(precoAmazonCollection.parse(RUN)).toMatchObject(RUN);
    expect(divergenciaPrecoAmazonCollection.parse(PARTE)).toEqual(PARTE);
    expect(() => precoAmazonCollection.parse(PARTE)).toThrow(ZodError);
    expect(() => divergenciaPrecoAmazonCollection.parse(RUN)).toThrow(ZodError);
  });

  it('⚠️ a part’s expiraEm is a real Date: the same instant as a numeric epoch is REFUSED (a TTL policy ignores one)', () => {
    expect(() =>
      divergenciaPrecoAmazonCollection.parse({ ...PARTE, expiraEm: PARTE.expiraEm.getTime() }),
    ).toThrow(ZodError);
  });

  it('⚠️ the run handle validates a PATCH: parseMerge keeps the key given, adds no default, refuses an unknown key', () => {
    const patch = { fase: FASE_EXECUCAO_PRECO_AMAZON.cancelada };
    expect(precoAmazonCollection.parseMerge(patch)).toEqual(patch);
    expect(() => precoAmazonCollection.parseMerge({ faseX: 1 })).toThrow(ZodError);
  });
});
