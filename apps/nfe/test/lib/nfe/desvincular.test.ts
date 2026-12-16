/**
 * "Desvincular NF-e" — the move of an NF-e onto a `cancelado` copy pedido, run
 * under the SHARED optimistic-concurrency engine (`@delfrance/data/testing`, via
 * `test/helpers/occFirestore.ts`): one transaction, all or nothing, every
 * decision re-derived from its own reads (root `CLAUDE.md` rule 7, class A).
 */
import { describe, expect, it, vi } from 'vitest';

import { deferred } from '@delfrance/data/testing';
import { ESTADO_ENVI_NFE_MSG, ESTADO_NFE } from '@delfrance/schemas';

import { desvincularNFe } from '../../../lib/nfe/orchestrator/desvincular';
import { NFeDesvinculoError, NFePedidoNotFoundError } from '../../../lib/nfe/orchestrator/errors';
import { FirestoreOcc } from '../../helpers/occFirestore';

const CHAVE = '35260514200166000187550010000000071000000018';
const OUTRA_CHAVE = '35260514200166000187550010000000081000000010';
const PEDIDO = 'pedidos/PED-1';
const NFE = `${PEDIDO}/nfev4/s1`;
const COPIA_ID = `desvinc-${CHAVE}`;
const COPIA = `pedidos/${COPIA_ID}`;
const COPIA_NFE = `${COPIA}/nfev4/s1`;
const CONTADOR = 'counters/pedido';
const AGORA_US = 1_765_900_000_000_000;
const ARGS = { pedidoId: 'PED-1', nfeId: 's1', chave: CHAVE, uid: 'u-1', agoraUs: AGORA_US };

function pedido(campos: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    numero: 'VEN-000010',
    estado: 'pago',
    ehSaida: true,
    operacaoPedidoOuterRef: 'documents/operacao/op1',
    clientePedidoOuterRef: 'documents/clientes/c1',
    integracaoPedidoOuterRef: 'documents/integracao/i1',
    itens: { p1: [{ produtoUid: 'p1', quantidade: 2, precoDeVenda: 50 }] },
    itensIds: ['p1'],
    infCpl: 'texto complementar',
    estoqueAplicado: { depositoId: 'd1', ehSaida: true },
    ...campos,
  };
}

function nota(campos: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    numeracao: 7,
    serie: 1,
    tpEmis: 1,
    chave: CHAVE,
    estado: ESTADO_NFE.cancelada,
    cStat: '135',
    xMotivo: 'Evento registrado e vinculado a NF-e',
    xml_nfe_proc: '<nfeProc>…</nfeProc>',
    filialId: 'F-1',
    legadoNaoModelado: 'fica como está',
    ...campos,
  };
}

function cce(estado: string, nSeqEvento = 1): Record<string, unknown> {
  return { xCorrecao: 'Correcao do endereco de entrega', nSeqEvento, estado, cStat: '135' };
}

/** A database with the pedido, its NF-e, the operação and the counter. */
function base(opts: { pedido?: Record<string, unknown>; nota?: Record<string, unknown> } = {}) {
  const db = new FirestoreOcc();
  db.semear(PEDIDO, pedido(opts.pedido));
  db.semear(NFE, nota(opts.nota));
  db.semear('operacao/op1', { nome: 'Venda' });
  db.semear(CONTADOR, { value: 41 });
  return db;
}

async function recusa(p: Promise<unknown>): Promise<NFeDesvinculoError> {
  const err = await p.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(NFeDesvinculoError);
  return err as NFeDesvinculoError;
}

/** Nothing moved: the note, its cartas and the counter are as seeded, and no copy exists. */
function nadaMudou(db: FirestoreOcc) {
  expect(db.dados(COPIA)).toBeUndefined();
  expect(db.dados(COPIA_NFE)).toBeUndefined();
  expect(db.dados(NFE)).toMatchObject({ chave: CHAVE });
  expect(db.dados(CONTADOR)).toEqual({ value: 41 });
  expect(db.dados(PEDIDO)!.nfesDesvinculadas ?? null).toBeNull();
}

describe('desvincularNFe — the move', () => {
  it('moves a cancelada NF-e and its cartas onto a new cancelado copy, in one commit', async () => {
    const db = base();
    db.semear(`${NFE}/cartacorrecao/cce-01-1`, cce(ESTADO_ENVI_NFE_MSG.concluido));

    const res = await desvincularNFe(db.comoFirestore(), ARGS);

    expect(res).toEqual({
      pedidoCopiaId: COPIA_ID,
      numeroCopia: 'VEN-000042',
      chave: CHAVE,
      reused: false,
    });
    // The copy: new número from the shared sequence, cancelado, emission
    // blocked, linked back — and none of the original's stock state.
    expect(db.dados(CONTADOR)).toEqual({ value: 42 });
    const copia = db.dados(COPIA)!;
    expect(copia).toMatchObject({
      numero: 'VEN-000042',
      estado: 'cancelado',
      bloquearEmissaoNFe: true,
      nfeDesvinculadaDe: 'documents/pedidos/PED-1',
      clientePedidoOuterRef: 'documents/clientes/c1',
      integracaoPedidoOuterRef: 'documents/integracao/i1',
      infCpl: 'texto complementar',
      timestamp: AGORA_US,
    });
    expect(copia.estoqueAplicado ?? null).toBeNull();
    expect(copia.nfesDesvinculadas ?? null).toBeNull();

    // The NF-e moved VERBATIM — an unmodelled legacy key included.
    expect(db.dados(COPIA_NFE)).toEqual(nota());
    expect(db.dados(NFE)).toBeUndefined();
    expect(db.dados(`${COPIA_NFE}/cartacorrecao/cce-01-1`)).toEqual(
      cce(ESTADO_ENVI_NFE_MSG.concluido),
    );
    expect(db.dados(`${NFE}/cartacorrecao/cce-01-1`)).toBeUndefined();

    // The original records where it went, and keeps everything else.
    const original = db.dados(PEDIDO)!;
    expect(original.nfesDesvinculadas).toEqual([
      {
        pedidoOuterRef: `documents/${COPIA}`,
        nfeId: 's1',
        chave: CHAVE,
        numeracao: 7,
        serie: 1,
        estadoNfe: ESTADO_NFE.cancelada,
        em: AGORA_US,
        usuarioOuterRef: 'documents/usuarios/u-1',
      },
    ]);
    expect(original).toMatchObject({ numero: 'VEN-000010', estado: 'pago' });
    expect(original.estoqueAplicado).toEqual({ depositoId: 'd1', ehSaida: true });
  });

  it('moves an aprovada NF-e (SEFAZ refused the cancelamento: the copy is the devolução origin)', async () => {
    const db = base({ nota: { estado: ESTADO_NFE.aprovada, cStat: '100' } });
    const res = await desvincularNFe(db.comoFirestore(), ARGS);
    expect(res.reused).toBe(false);
    expect(db.dados(COPIA_NFE)).toMatchObject({ estado: ESTADO_NFE.aprovada, chave: CHAVE });
    expect(db.dados(NFE)).toBeUndefined();
  });

  it('moves the legacy Flutter `cce` subcollection under its own name', async () => {
    const db = base();
    db.semear(`${NFE}/cce/legado-1`, { justificativa: 'texto antigo', estado: '3' });
    await desvincularNFe(db.comoFirestore(), ARGS);
    expect(db.dados(`${COPIA_NFE}/cce/legado-1`)).toEqual({
      justificativa: 'texto antigo',
      estado: '3',
    });
    expect(db.dados(`${NFE}/cce/legado-1`)).toBeUndefined();
  });

  it('a pedido with no operação numbers its copy with the NUL prefix', async () => {
    const db = base({ pedido: { operacaoPedidoOuterRef: null } });
    const res = await desvincularNFe(db.comoFirestore(), ARGS);
    expect(res.numeroCopia).toBe('NUL-000042');
  });

  it('appends to an original that already had a note moved off it', async () => {
    const anterior = {
      pedidoOuterRef: `documents/pedidos/desvinc-${OUTRA_CHAVE}`,
      nfeId: 's1',
      chave: OUTRA_CHAVE,
      numeracao: 6,
      serie: 1,
      estadoNfe: ESTADO_NFE.cancelada,
      em: AGORA_US - 1,
      usuarioOuterRef: null,
    };
    const db = base({ pedido: { nfesDesvinculadas: [anterior] } });
    await desvincularNFe(db.comoFirestore(), ARGS);
    expect(
      (db.dados(PEDIDO)!.nfesDesvinculadas as Array<{ chave: string }>).map((e) => e.chave),
    ).toEqual([OUTRA_CHAVE, CHAVE]);
  });
});

describe('desvincularNFe — all or nothing', () => {
  it('a write failing at commit leaves no copy, the counter, the note and its cartas in place', async () => {
    const db = base();
    db.semear(`${NFE}/cartacorrecao/cce-01-1`, cce(ESTADO_ENVI_NFE_MSG.concluido));
    // The original vanishes behind the engine's back after the reads, so the
    // LAST write of the commit (its `nfesDesvinculadas` update) fails NOT_FOUND.
    db.occ.beforeCommit = () => {
      db.apagarPorFora(PEDIDO);
      return Promise.resolve();
    };

    const err = await desvincularNFe(db.comoFirestore(), ARGS).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 5 });

    expect(db.dados(COPIA)).toBeUndefined();
    expect(db.dados(COPIA_NFE)).toBeUndefined();
    expect(db.dados(`${COPIA_NFE}/cartacorrecao/cce-01-1`)).toBeUndefined();
    expect(db.dados(NFE)).toEqual(nota());
    expect(db.dados(`${NFE}/cartacorrecao/cce-01-1`)).toEqual(cce(ESTADO_ENVI_NFE_MSG.concluido));
    expect(db.dados(CONTADOR)).toEqual({ value: 41 });
  });

  it('an unknown subcollection under the NF-e is refused before anything is written', async () => {
    const db = base();
    db.semear(`${NFE}/anexos/a1`, { nome: 'x' });
    const err = await recusa(desvincularNFe(db.comoFirestore(), ARGS));
    expect(err.code).toBe('NFE_SUBCOLECAO_DESCONHECIDA');
    expect(err.message).toContain('anexos');
    nadaMudou(db);
    expect(db.dados(`${NFE}/anexos/a1`)).toEqual({ nome: 'x' });
  });
});

describe('desvincularNFe — idempotence and races', () => {
  it('a repeat after the move answers reused with the same copy, and mints nothing', async () => {
    const db = base();
    const primeira = await desvincularNFe(db.comoFirestore(), ARGS);
    const segunda = await desvincularNFe(db.comoFirestore(), ARGS);
    expect(segunda).toEqual({ ...primeira, reused: true });
    expect(db.dados(CONTADOR)).toEqual({ value: 42 });
  });

  it('a repeat after the slot was re-emitted (new chave) still answers reused', async () => {
    const db = base();
    await desvincularNFe(db.comoFirestore(), ARGS);
    db.semear(NFE, nota({ chave: OUTRA_CHAVE, estado: ESTADO_NFE.aprovada, numeracao: 8 }));
    const res = await desvincularNFe(db.comoFirestore(), ARGS);
    expect(res.reused).toBe(true);
    expect(db.dados(NFE)).toMatchObject({ chave: OUTRA_CHAVE });
  });

  it('two moves of one note at once: one moves, the other retries and answers reused', async () => {
    const db = base();
    const libera = deferred();
    let primeira = true;
    db.occ.beforeCommit = async () => {
      if (primeira) {
        primeira = false;
        await libera.promise;
      }
    };
    const a = desvincularNFe(db.comoFirestore(), ARGS);
    const b = desvincularNFe(db.comoFirestore(), ARGS);
    await vi.waitFor(() => {
      expect(db.occ.txLog.some((e) => e.phase === 'commit')).toBe(true);
    });
    libera.resolve();
    const resultados = await Promise.all([a, b]);

    expect(resultados.map((r) => r.reused).sort()).toEqual([false, true]);
    expect(db.occ.txLog.some((e) => e.phase === 'abort')).toBe(true);
    expect(db.dados(CONTADOR)).toEqual({ value: 42 });
    expect(db.dados(PEDIDO)!.nfesDesvinculadas).toHaveLength(1);
  });

  it('a carta reserved while the move waits at its commit makes the retry refuse', async () => {
    // No `cartacorrecao` existed at the pre-read, so only the in-transaction
    // read of it can see the reservation.
    const db = base();
    const libera = deferred();
    const parado = deferred();
    let primeira = true;
    db.occ.beforeCommit = async () => {
      if (primeira) {
        primeira = false;
        parado.resolve();
        await libera.promise;
      }
    };
    const movendo = desvincularNFe(db.comoFirestore(), ARGS).catch((e: unknown) => e);
    await parado.promise;
    db.occ.beforeCommit = undefined;
    await db.runTransaction((tx) => {
      (tx as { create: (r: unknown, d: unknown) => void }).create(
        db.ref(`${NFE}/cartacorrecao/cce-01-1`),
        cce(ESTADO_ENVI_NFE_MSG.aguardandoEnvio),
      );
      return Promise.resolve();
    });
    libera.resolve();

    const err = await movendo;
    expect(err).toBeInstanceOf(NFeDesvinculoError);
    expect((err as NFeDesvinculoError).code).toBe('CCE_PENDENTE');
    nadaMudou(db);
  });
});

describe('desvincularNFe — what it refuses', () => {
  it('the slot holds another chave than the one confirmed', async () => {
    const db = base({ nota: { chave: OUTRA_CHAVE } });
    expect((await recusa(desvincularNFe(db.comoFirestore(), ARGS))).code).toBe('NFE_ALTERADA');
  });

  it.each([
    ESTADO_NFE.gerado,
    ESTADO_NFE.enviando,
    ESTADO_NFE.aguardandoResposta,
    ESTADO_NFE.epecAprovado,
  ])('an NF-e SEFAZ may still be working on (estado %s)', async (estado) => {
    const db = base({ nota: { estado, cStat: null } });
    expect((await recusa(desvincularNFe(db.comoFirestore(), ARGS))).code).toBe(
      'NFE_EM_PROCESSAMENTO',
    );
    nadaMudou(db);
  });

  it('a rejeitada whose cStat blocks re-emission (SEFAZ may hold the número)', async () => {
    const db = base({ nota: { estado: ESTADO_NFE.rejeitada, cStat: '103' } });
    const err = await recusa(desvincularNFe(db.comoFirestore(), ARGS));
    expect(err.code).toBe('NFE_EM_PROCESSAMENTO');
    expect(err.message).toContain('Verificar novamente');
  });

  it('near-miss: a rejeitada with an ordinary rejection cStat moves', async () => {
    const db = base({ nota: { estado: ESTADO_NFE.rejeitada, cStat: '225' } });
    expect((await desvincularNFe(db.comoFirestore(), ARGS)).reused).toBe(false);
  });

  it('an EPEC awaiting conciliation', async () => {
    const db = base({ nota: { estado: ESTADO_NFE.error, tpEmis: 4, cStat: '573' } });
    expect((await recusa(desvincularNFe(db.comoFirestore(), ARGS))).code).toBe(
      'NFE_EM_PROCESSAMENTO',
    );
  });

  it.each([ESTADO_ENVI_NFE_MSG.aguardandoEnvio, ESTADO_ENVI_NFE_MSG.aguardandoVinculo])(
    'a carta de correção in estado %s',
    async (estado) => {
      const db = base();
      db.semear(`${NFE}/cartacorrecao/cce-02-1`, cce(estado, 2));
      expect((await recusa(desvincularNFe(db.comoFirestore(), ARGS))).code).toBe('CCE_PENDENTE');
      nadaMudou(db);
    },
  );

  it('near-miss: a carta that ended in error does not block', async () => {
    const db = base();
    db.semear(`${NFE}/cartacorrecao/cce-01-1`, cce(ESTADO_ENVI_NFE_MSG.error));
    expect((await desvincularNFe(db.comoFirestore(), ARGS)).reused).toBe(false);
  });

  it('a pedido that is itself a copy', async () => {
    const db = base({ pedido: { nfeDesvinculadaDe: 'documents/pedidos/PED-0' } });
    expect((await recusa(desvincularNFe(db.comoFirestore(), ARGS))).code).toBe('PEDIDO_E_COPIA');
  });

  it('a copy id taken by a pedido that does not hold this note', async () => {
    const db = base();
    db.semear(COPIA, { numero: 'X' });
    expect((await recusa(desvincularNFe(db.comoFirestore(), ARGS))).code).toBe(
      'COPIA_INCONSISTENTE',
    );
  });

  it('a missing pedido or NF-e is a 404', async () => {
    const semNota = new FirestoreOcc();
    semNota.semear(PEDIDO, pedido());
    await expect(desvincularNFe(semNota.comoFirestore(), ARGS)).rejects.toBeInstanceOf(
      NFePedidoNotFoundError,
    );
  });
});
