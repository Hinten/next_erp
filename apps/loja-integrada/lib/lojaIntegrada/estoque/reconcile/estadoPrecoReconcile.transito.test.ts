/**
 * `estadoPrecoReconcile.ts` (master plan step 13, PR 13-f3; module header, "The commit's bytes"):
 * what a queue START's in-transit flags add to the commit, PER BUCKET and in bucket order
 * (`transitoPorBaldePreco`) — a clean bucket whole as it would be written, a bucket already pending
 * only what its new flags add, a bucket whose ids are all flagged nothing — and the room a lone
 * start has for them (`folgaDoTransitoNoLotePrecoLi`): the share less the pending bytes and the
 * conta's root at its worst case, the very bound `cabeRaizNoLotePrecoLi` applies, with no progress
 * rule. Each boundary with its near-miss. Against `testing/fakeDb.ts`; invented ids only.
 */
import { describe, expect, it } from 'vitest';
import type { CandidatoPrecoLi } from '@delfrance/schemas';

import { FakeDb, asDb } from '../../testing/fakeDb';
import { semearNaFilaPrecoLi } from '../../testing/filaPrecoReconcileLi';
import { RUN_A } from '../../testing/reconcileEstoqueLi';
import {
  type EstadoContaPrecoLi,
  cabeRaizNoLotePrecoLi,
  carregarEstadosPrecoLi,
  folgaDoTransitoNoLotePrecoLi,
} from './estadoPrecoReconcile';

const MAXIMO = 10_000;
const H = '1111:0:2222:0';
const candidato = (i: string): CandidatoPrecoLi => ({ i, p: `p-${i}`, d: 1, h: H });

/**
 * C0 with one candidate (another conta, to make bytes pending), C1 with five: 1025 and 1057 in
 * bucket 01, 1026 in bucket 02, 1027 in bucket 03, 1024 in bucket 00. Both loaded with buckets.
 */
async function mundo(o: { readonly comLista?: boolean } = {}) {
  const db = new FakeDb();
  const ids = ['1025', '1057', '1026', '1027', '1024'];
  semearNaFilaPrecoLi(db, {
    contas: [
      { contaId: 'C0', candidatos: [candidato('2001')] },
      { contaId: 'C1', candidatos: o.comLista === false ? [] : ids.map(candidato) },
    ],
  });
  const estados = await carregarEstadosPrecoLi(
    asDb(db),
    RUN_A,
    [
      { idx: 0, contaId: 'C0' },
      { idx: 1, contaId: 'C1' },
    ],
    { baldes: 'todos' },
  );
  const de = (conta: string): EstadoContaPrecoLi => {
    const e = estados.get(conta);
    if (e === undefined) throw new Error(`${conta} não carregada`);
    return e;
  };
  return { estados, de };
}

const fila = (orcamento: number) => ({
  orcamento,
  maximoDocumento: MAXIMO,
  leitura: false,
  memoria: true,
});

describe('transitoPorBaldePreco — per bucket, in bucket order, nothing marked', () => {
  it('one group per bucket, sorted by bucket whatever the ids’ order; the sum is EXACTLY what marking them all adds', async () => {
    const { de } = await mundo();
    const e = de('C1');
    const grupos = e.transitoPorBaldePreco(['1026', '1057', '1024', '1025']);
    expect(grupos.map((g) => [g.balde, g.ids])).toEqual([
      ['00', ['1024']],
      ['01', ['1057', '1025']],
      ['02', ['1026']],
    ]);
    expect(grupos.every((g) => g.bytes > 0)).toBe(true);
    expect(e.bytesDosBaldesPendentes()).toBe(0);
    for (const id of ['1026', '1057', '1024', '1025']) e.marcarEmTransitoPreco(id);
    expect(e.bytesDosBaldesPendentes()).toBe(grupos.reduce((s, g) => s + g.bytes, 0));
  });

  it('a bucket already pending counts only its new flags (3 bytes each); ⚠️ NEAR-MISS: a clean bucket counts whole', async () => {
    const { de } = await mundo();
    const e = de('C1');
    e.marcarEmTransitoPreco('1025');
    const [pendente] = e.transitoPorBaldePreco(['1057']);
    expect(pendente).toEqual({ balde: '01', ids: ['1057'], bytes: 3 });
    const [limpo] = e.transitoPorBaldePreco(['1026']);
    expect(limpo?.bytes).toBeGreaterThan(3);
    const antes = e.bytesDosBaldesPendentes();
    e.marcarEmTransitoPreco('1057');
    e.marcarEmTransitoPreco('1026');
    expect(e.bytesDosBaldesPendentes() - antes).toBe(3 + (limpo?.bytes ?? 0));
  });

  it('a bucket whose ids are ALL flagged already: its group with 0 bytes, its ids still listed', async () => {
    const { de } = await mundo();
    const e = de('C1');
    e.marcarEmTransitoPreco('1027');
    expect(e.transitoPorBaldePreco(['1027'])).toEqual([{ balde: '03', ids: ['1027'], bytes: 0 }]);
    expect(e.bytesDoTransitoPreco(['1027'])).toBe(0);
  });
});

describe('folgaDoTransitoNoLotePrecoLi — a lone start’s room, no progress rule', () => {
  it('= share − pending − the root at its worst case; exactly that many bucket bytes fit, one more hands off', async () => {
    const { estados, de } = await mundo();
    de('C0').contar('x');
    const pendentes = de('C0').bytesPendentes();
    expect(pendentes).toBeGreaterThan(0);
    const orcamento = pendentes + MAXIMO + 5_000;
    const folga = folgaDoTransitoNoLotePrecoLi(estados.values(), 'C1', fila(orcamento));
    expect(folga).toBe(5_000);
    const limites = (baldesDaUnidade: number) => ({ ...fila(orcamento), baldesDaUnidade });
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C1', limites(folga)).cabe).toBe(true);
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C1', limites(folga + 1)).cabe).toBe(false);
  });

  it('⚠️ NEAR-MISS: nothing pending — the progress rule lets the start run at any size, the room does NOT: share − root only, negative below one root', async () => {
    const { estados } = await mundo();
    expect(folgaDoTransitoNoLotePrecoLi(estados.values(), 'C1', fila(MAXIMO + 700))).toBe(700);
    expect(folgaDoTransitoNoLotePrecoLi(estados.values(), 'C1', fila(MAXIMO - 1))).toBe(-1);
    expect(
      cabeRaizNoLotePrecoLi(estados.values(), 'C1', { ...fila(1), baldesDaUnidade: 1_000_000 })
        .cabe,
    ).toBe(true);
  });

  it('no list rides the commit (the conta and every pending root list-free) ⇒ unbounded', async () => {
    const { estados } = await mundo({ comLista: false });
    const semMemoria = { orcamento: 1, maximoDocumento: MAXIMO, leitura: false, memoria: false };
    expect(folgaDoTransitoNoLotePrecoLi(estados.values(), 'C1', semMemoria)).toBe(
      Number.POSITIVE_INFINITY,
    );
  });
});
