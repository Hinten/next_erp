/**
 * The price queue's bulk slot (master plan step 13, PR 13-f3): its interval, pinned against the
 * pacer, and the stock slot's tier-1 writer on `reconcileEstoqueLojaIntegrada/slot-preco` alone —
 * create, update under its own masked read, a 9 re-read and re-derived, a lost reply, the horizon
 * cut, the schedule limit — and the masked, fail-open read of the stored instant. The stock slot
 * (`atual`) is never touched. No transaction, no Loja Integrada call (the global `fetch` throws).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reconcileEstoqueLojaIntegradaCollection } from '@delfrance/data/admin/collections';
import { ID_RECONCILE_ESTOQUE_LI, ID_SLOT_PRECO_RECONCILE_LI } from '@delfrance/schemas';

import { RITMO_ESCRITA_LI_MS } from '../core/ritmo';
import {
  HORIZONTE_MAX_SLOT_ESTOQUE_LI_MS,
  INTERVALO_SLOT_ESTOQUE_LOTE_LI_MS,
  LIMITE_AGENDAMENTO_SLOT_ESTOQUE_LI_MS,
  ORCAMENTO_POR_CHAMADA_SLOT_ESTOQUE_LI_MS,
  lerProximoSlotLi,
  pisoDoSlotEstoqueLi,
  reservarSlotGlobalEstoqueLi,
} from '../estoque/slotEstoqueLi';
import { FakeDb, asDb, grpc } from '../testing/fakeDb';
import { AGORA_MS } from '../testing/fixtures';
import {
  INTERVALO_SLOT_PRECO_LOTE_LI_MS,
  MARGEM_SLOT_PRECO_LI_MS,
  lerSlotPrecoLi,
  reservarSlotPrecoLi,
} from './slotPrecoLi';

const SLOT_PRECO = `reconcileEstoqueLojaIntegrada/${ID_SLOT_PRECO_RECONCILE_LI}`;
const SLOT_ESTOQUE = `reconcileEstoqueLojaIntegrada/${ID_RECONCILE_ESTOQUE_LI}`;
const I = INTERVALO_SLOT_PRECO_LOTE_LI_MS;
const PISO = pisoDoSlotEstoqueLi(AGORA_MS);

/** Another writer's handle on the price slot (no precondition). */
const slotPrecoRef = (db: FakeDb) =>
  reconcileEstoqueLojaIntegradaCollection.docRef(asDb(db), {}, ID_SLOT_PRECO_RECONCILE_LI);

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('slotPrecoLi.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the interval: ONE bulk price run plus the margin, from the pacer', () => {
  it('= 2 pacer intervals + 2 calls (the deciding GET and the PUT, no read-back) + the margin = 8 s — a pacer change moves it', () => {
    const loteMs = 2 * RITMO_ESCRITA_LI_MS + 2 * ORCAMENTO_POR_CHAMADA_SLOT_ESTOQUE_LI_MS;
    expect(I).toBe(loteMs + MARGEM_SLOT_PRECO_LI_MS);
    expect([loteMs, MARGEM_SLOT_PRECO_LI_MS, I]).toEqual([6_000, 2_000, 8_000]);
    // ⚠️ NEAR-MISS: never the stock slot's bulk-plus-event interval.
    expect(I).not.toBe(17_000);
    expect(I).not.toBe(INTERVALO_SLOT_ESTOQUE_LOTE_LI_MS);
  });
});

describe('reservarSlotPrecoLi: the stock writer on slot-preco alone', () => {
  it('absent ⇒ create({ proximoSlotMs }) on slot-preco and NOTHING else, 8 s apart; atual never read or written', async () => {
    const db = new FakeDb();

    const r = await reservarSlotPrecoLi(asDb(db), { quantidade: 3, agoraMs: () => AGORA_MS });

    expect(r).toMatchObject({
      inicios: [PISO, PISO + I, PISO + 2 * I],
      proximoMs: PISO + 3 * I,
      escrito: true,
    });
    expect(db.leituras).toEqual([SLOT_PRECO]);
    expect(db.escritas.map((e) => [e.verbo, e.caminho, e.dados])).toEqual([
      ['create', SLOT_PRECO, { proximoSlotMs: PISO + 3 * I }],
    ]);
    expect(db.ler(SLOT_ESTOQUE)).toBeUndefined();
  });

  it('⚠️ NEAR-MISS: the stock call with neither option still writes atual at 17 s', async () => {
    const db = new FakeDb();

    const r = await reservarSlotGlobalEstoqueLi(asDb(db), {
      quantidade: 3,
      agoraMs: () => AGORA_MS,
    });

    expect(r.inicios).toEqual([
      PISO,
      PISO + INTERVALO_SLOT_ESTOQUE_LOTE_LI_MS,
      PISO + 2 * INTERVALO_SLOT_ESTOQUE_LOTE_LI_MS,
    ]);
    expect(db.escritas.map((e) => [e.verbo, e.caminho])).toEqual([['create', SLOT_ESTOQUE]]);
    expect(db.ler(SLOT_PRECO)).toBeUndefined();
  });

  it('present ⇒ update under its MASKED read, advance-only; a stock slot beside it stays exactly as it was', async () => {
    const db = new FakeDb();
    const armazenado = AGORA_MS + 5 * 60_000;
    db.seed(SLOT_PRECO, { proximoSlotMs: armazenado });
    db.seed(SLOT_ESTOQUE, { execucaoId: 'estoque-reconcile-20270115', proximoSlotMs: 123 });
    const getAll = vi.spyOn(db, 'getAll');

    const r = await reservarSlotPrecoLi(asDb(db), { quantidade: 2, agoraMs: () => AGORA_MS });

    expect(getAll).toHaveBeenCalledTimes(1);
    expect(getAll.mock.calls[0]?.[1]).toEqual({ fieldMask: ['proximoSlotMs'] });
    expect(r.inicios).toEqual([armazenado, armazenado + I]);
    expect(db.escritas.map((e) => [e.verbo, e.caminho, e.dados])).toEqual([
      ['update', SLOT_PRECO, { proximoSlotMs: armazenado + 2 * I }],
    ]);
    expect(db.ler(SLOT_ESTOQUE)).toEqual({
      execucaoId: 'estoque-reconcile-20270115',
      proximoSlotMs: 123,
    });
  });

  it('RACE: a newer instant lands between the read and the update ⇒ 9 ⇒ re-read ⇒ the run starts after IT', async () => {
    const db = new FakeDb();
    db.seed(SLOT_PRECO, { proximoSlotMs: AGORA_MS + 60_000 });
    const outro = AGORA_MS + 20 * 60_000;
    db.antesDaProximaEscrita(SLOT_PRECO, async () => {
      await slotPrecoRef(db).update({ proximoSlotMs: outro });
    });

    const r = await reservarSlotPrecoLi(asDb(db), { quantidade: 2, agoraMs: () => AGORA_MS });

    expect(r.inicios).toEqual([outro, outro + I]);
    expect(db.ler(SLOT_PRECO)).toEqual({ proximoSlotMs: outro + 2 * I });
    expect(db.leituras).toEqual([SLOT_PRECO, SLOT_PRECO]);
  });

  it('a LOST REPLY (the update landed, the retry met its own stamp: 9) ⇒ written once, never advanced twice', async () => {
    const db = new FakeDb();
    const armazenado = AGORA_MS + 60_000;
    db.seed(SLOT_PRECO, { proximoSlotMs: armazenado });
    db.respostaPerdidaNaProximaEscrita(SLOT_PRECO);

    const r = await reservarSlotPrecoLi(asDb(db), { quantidade: 4, agoraMs: () => AGORA_MS });

    const base = Math.max(PISO, armazenado);
    expect(r).toMatchObject({ escrito: true, proximoMs: base + 4 * I });
    expect(db.escritas).toHaveLength(1);
    expect(db.ler(SLOT_PRECO)).toEqual({ proximoSlotMs: base + 4 * I });
  });

  it('the horizon cut reserves only the instants at or before now + h; none ⇒ NO write', async () => {
    const db = new FakeDb();
    // Five instants from the floor: the cut keeps those at or before now + h.
    const h = PISO - AGORA_MS + 2 * I;
    const r = await reservarSlotPrecoLi(asDb(db), {
      quantidade: 5,
      agoraMs: () => AGORA_MS,
      ateHorizonteMs: h,
    });
    expect(r.inicios).toEqual([PISO, PISO + I, PISO + 2 * I]);
    expect(db.ler(SLOT_PRECO)).toEqual({ proximoSlotMs: PISO + 3 * I });

    const vazio = new FakeDb();
    vazio.seed(SLOT_PRECO, { proximoSlotMs: AGORA_MS + HORIZONTE_MAX_SLOT_ESTOQUE_LI_MS + 1 });
    const nada = await reservarSlotPrecoLi(asDb(vazio), {
      quantidade: 2,
      agoraMs: () => AGORA_MS,
      ateHorizonteMs: HORIZONTE_MAX_SLOT_ESTOQUE_LI_MS,
    });
    expect(nada).toMatchObject({ escrito: false, excedeLimite: false, inicios: [] });
    expect(vazio.escritas).toEqual([]);
  });

  it('past the schedule limit ⇒ excedeLimite and NO write: the slot stays where it was', async () => {
    const db = new FakeDb();
    const armazenado = AGORA_MS + LIMITE_AGENDAMENTO_SLOT_ESTOQUE_LI_MS;
    db.seed(SLOT_PRECO, { proximoSlotMs: armazenado });

    const r = await reservarSlotPrecoLi(asDb(db), { quantidade: 1, agoraMs: () => AGORA_MS });

    expect(r).toMatchObject({ excedeLimite: true, escrito: false });
    expect(db.escritas).toEqual([]);
    expect(db.ler(SLOT_PRECO)).toEqual({ proximoSlotMs: armazenado });
  });
});

describe('lerSlotPrecoLi: ONE masked read, fail open', () => {
  it('a valid stored instant ⇒ it, from ONE getAll masked to proximoSlotMs on slot-preco; nothing written', async () => {
    const db = new FakeDb();
    db.seed(SLOT_PRECO, { proximoSlotMs: AGORA_MS + 30_000 });
    db.seed(SLOT_ESTOQUE, { proximoSlotMs: AGORA_MS + 999_000 });
    const getAll = vi.spyOn(db, 'getAll');

    expect(await lerSlotPrecoLi(asDb(db))).toBe(AGORA_MS + 30_000);
    expect(getAll).toHaveBeenCalledTimes(1);
    expect(getAll.mock.calls[0]?.[1]).toEqual({ fieldMask: ['proximoSlotMs'] });
    expect(db.leituras).toEqual([SLOT_PRECO]);
    expect(db.escritas).toEqual([]);
  });

  it.each([
    ['absent document', undefined],
    ['a string', { proximoSlotMs: '1800000000000' }],
    ['a negative number', { proximoSlotMs: -1 }],
    ['a fraction', { proximoSlotMs: 1.5 }],
    ['the field absent', { outro: 1 }],
  ] as const)('%s ⇒ null (fail open)', async (_nome, dados) => {
    const db = new FakeDb();
    if (dados !== undefined) db.seed(SLOT_PRECO, { ...dados });
    expect(await lerSlotPrecoLi(asDb(db))).toBeNull();
  });

  it('the stock slot’s reader reads atual: the same function, the other document', async () => {
    const db = new FakeDb();
    db.seed(SLOT_ESTOQUE, { proximoSlotMs: AGORA_MS + 7_000 });
    expect(await lerProximoSlotLi(asDb(db), ID_RECONCILE_ESTOQUE_LI)).toBe(AGORA_MS + 7_000);
    expect(await lerSlotPrecoLi(asDb(db))).toBeNull();
  });

  it('a read failure is rethrown as thrown', async () => {
    const db = new FakeDb();
    const falha = grpc(14, 'UNAVAILABLE');
    db.falharLeitura(SLOT_PRECO, falha);
    await expect(lerSlotPrecoLi(asDb(db))).rejects.toBe(falha);
  });
});
