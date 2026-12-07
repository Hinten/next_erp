/**
 * `avisosDoPedidoPrecoLi.ts` (master plan step 13, PR 13-g): which avisos an "Atualizar preços"
 * request answers, read exactly as the price end and the shared resolver read an open row. Against
 * `testing/fakeDb.ts`; invented ids.
 */
import { describe, expect, it, vi } from 'vitest';
import { TIPO_AVISO, chaveDeAviso } from '@delfrance/schemas';

import { FakeDb, asDb } from '../testing/fakeDb';
import {
  avisoAbertoLi,
  chavesDosAvisosDoPedidoLi,
  pedidoRespondeAvisoAbertoLi,
} from './avisosDoPedidoPrecoLi';

const parado = (conta: string, entidade: string) =>
  chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoParado, conta, entidade });
const naoBaixado = (conta: string) =>
  chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoNaoBaixado, conta });

describe('avisoAbertoLi', () => {
  it.each<[string, Readonly<Record<string, unknown>> | undefined, boolean]>([
    ['no row', undefined, false],
    ['no stamp at all', {}, true],
    ['a null stamp', { resolvidoEm: null }, true],
    ['a stamp', { resolvidoEm: 1 }, false],
    // Any stored value that is not null closes the row, as in `resolverAviso`.
    ['a stamp of 0', { resolvidoEm: 0 }, false],
  ])('%s ⇒ %s', (_caso, dados, aberto) => {
    expect(avisoAbertoLi(dados)).toBe(aberto);
  });
});

describe('chavesDosAvisosDoPedidoLi', () => {
  it('unticked: the mass-divergence row alone; ticked: the refused-lowering one too', () => {
    expect(chavesDosAvisosDoPedidoLi({ contaId: 'C1', permitirBaixar: false })).toEqual([
      parado('C1', 'divergencia-em-massa'),
    ]);
    expect(chavesDosAvisosDoPedidoLi({ contaId: 'C1', permitirBaixar: true })).toEqual([
      parado('C1', 'divergencia-em-massa'),
      naoBaixado('C1'),
    ]);
  });

  it('⚠️ NEAR-MISS: never the `nao-converge` row, never another conta’s', () => {
    const chaves = chavesDosAvisosDoPedidoLi({ contaId: 'C1', permitirBaixar: true });
    for (const outra of [
      parado('C1', 'nao-converge'),
      parado('C2', 'divergencia-em-massa'),
      naoBaixado('C2'),
    ]) {
      expect(chaves).not.toContain(outra);
    }
  });
});

describe('pedidoRespondeAvisoAbertoLi', () => {
  it.each([
    [false, 1],
    [true, 2],
  ])(
    'permitirBaixar %s: ONE getAll of %i row(s), masked to `resolvidoEm`, no query and no write',
    async (permitirBaixar, linhas) => {
      const db = new FakeDb();
      const getAll = vi.spyOn(db, 'getAll');
      const p = { contaId: 'C1', permitirBaixar };
      expect(await pedidoRespondeAvisoAbertoLi(asDb(db), p)).toBe(false);
      expect(getAll).toHaveBeenCalledTimes(1);
      expect(getAll.mock.calls[0]?.at(-1)).toEqual({ fieldMask: ['resolvidoEm'] });
      expect(db.leituras).toEqual(chavesDosAvisosDoPedidoLi(p).map((chave) => `avisos/${chave}`));
      expect(db.leituras).toHaveLength(linhas);
      expect(db.consultas).toEqual([]);
      expect(db.escritas).toEqual([]);
    },
  );

  it('a resolved divergence beside an open refused lowering: the open one is enough', async () => {
    const db = new FakeDb();
    db.seed(`avisos/${parado('C1', 'divergencia-em-massa')}`, { resolvidoEm: 5 });
    db.seed(`avisos/${naoBaixado('C1')}`, { resolvidoEm: null });
    const abre = (permitirBaixar: boolean) =>
      pedidoRespondeAvisoAbertoLi(asDb(db), { contaId: 'C1', permitirBaixar });
    expect(await abre(true)).toBe(true);
    expect(await abre(false)).toBe(false);
  });
});
