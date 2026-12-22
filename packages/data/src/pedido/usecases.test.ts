import { describe, expect, it } from 'vitest';
import {
  ESTADO_FRETE,
  ESTADO_PEDIDO,
  estadoFreteSchema,
  pedidoMeta,
  podeGerarLinkPagamento,
  valorDevolvido,
} from '@delfrance/schemas';
import type { EstadoFrete, Pedido } from '@delfrance/schemas';
import type { PedidoDataPort, PedidoDocData, PedidoWriteOp } from './port';
import {
  PagamentoConflictError,
  PagamentoNothingChangedError,
  PedidoConflictError,
  PedidoNothingChangedError,
  aplicarQuitacaoNaCriacao,
  buildIncidenteOp,
  buildPagamentoOp,
  buildPedidoPatch,
  cancelarPedido,
  confirmarEntregaPedido,
  deleteIncidente,
  deletePagamento,
  deveReconciliarAposSalvar,
  freteComDespachoAutorizado,
  isIgnoredForConcurrency,
  nextPedidoEstado,
  remotelyChangedFields,
  savePedido,
  saveChequeSplit,
  saveIncidente,
  savePagamento,
} from './usecases';

const VALUES = {
  numero: 'PED-1',
  estado: 'iniciado',
  descontoTotal: 5,
  itens: { p1: [{ quantidade: 1 }] },
  itensIds: ['p1'],
  freteInicial: { valorCobrado: 7 },
  valorCobrado: 100,
  valorCusto: 40,
  valorFreteInicial: 7,
  custoFreteInicial: 5,
  valorDevolucao: 0,
  valorCustoDevolvidos: 0,
  itensDevolvidos: { o1: { p1: [{ quantidade: 1 }] } },
  error: 'boom',
} as unknown as Pedido;

/** The caches `buildPedidoPatch` still persists — `valorCobrado` alone (#796). */
const ALL_CACHES = ['valorCobrado'];

/** Removed from `pedidoSchema`; still present on every migrated pedido. */
const CACHES_REMOVIDOS = [
  'valorCusto',
  'valorFreteInicial',
  'custoFreteInicial',
  'valorDevolucao',
  'valorCustoDevolvidos',
];

/**
 * The four aggregate pass-throughs #1151 removed from `pedidoSchema` — a
 * SECOND removal pass, for a different reason than the five above: these were
 * never derived from the pedido at all (a pipeline aggregates `incidentes` /
 * `orderML` at read time instead), and nothing in this app ever wrote one.
 * They reach `remotelyChangedFields` by the identical route, so they need the
 * identical guard.
 */
const CAMPOS_REMOVIDOS_1151 = [
  'valorComissoes',
  'valorDespesasIncidentes',
  'valorFretesIncidentes',
  'impostos',
];

describe('buildPedidoPatch', () => {
  it('returns only the touched plain field', () => {
    const patch = buildPedidoPatch(VALUES, { numero: true });
    expect(patch).toEqual({ numero: 'PED-1' });
  });

  it('is empty when nothing is dirty', () => {
    expect(buildPedidoPatch(VALUES, {})).toEqual({});
  });

  it('never writes synthetic / transient keys', () => {
    const patch = buildPedidoPatch(VALUES, {
      _itensFlat: [{ precoDeVenda: true }],
      error: true,
      id: true,
      ehSaidaOriginal: true,
    });
    // _itensFlat dirty → items branch; error/id/ehSaidaOriginal dropped
    expect(patch).not.toHaveProperty('error');
    expect(patch).not.toHaveProperty('_itensFlat');
    expect(patch).not.toHaveProperty('id');
    expect(patch).not.toHaveProperty('ehSaidaOriginal');
  });

  it('pulls itens + itensIds + every cache when items change', () => {
    const patch = buildPedidoPatch(VALUES, { _itensFlat: [{ quantidade: true }] });
    expect(patch.itens).toBe(VALUES.itens);
    expect(patch.itensIds).toEqual(['p1']);
    for (const c of ALL_CACHES) expect(patch).toHaveProperty(c);
  });

  it('pulls the caches (but not itens) when only frete or desconto change', () => {
    const frete = buildPedidoPatch(VALUES, { freteInicial: true });
    expect(frete).toHaveProperty('freteInicial');
    expect(frete).not.toHaveProperty('itens');
    for (const c of ALL_CACHES) expect(frete).toHaveProperty(c);

    const desconto = buildPedidoPatch(VALUES, { descontoTotal: true });
    expect(desconto.descontoTotal).toBe(5);
    for (const c of ALL_CACHES) expect(desconto).toHaveProperty(c);
  });

  it('pulls itensDevolvidos + caches when returns change', () => {
    const patch = buildPedidoPatch(VALUES, { itensDevolvidos: true });
    expect(patch.itensDevolvidos).toBe(VALUES.itensDevolvidos);
    for (const c of ALL_CACHES) expect(patch).toHaveProperty(c);
  });
});

function fakePort(
  current: PedidoDocData,
  nowVal = 777,
): {
  port: PedidoDataPort;
  written: () => Record<string, unknown> | undefined;
  committed: () => PedidoWriteOp[];
} {
  let out: Record<string, unknown> | undefined;
  const committed: PedidoWriteOp[] = [];
  return {
    port: {
      now: () => nowVal,
      newId: () => 'newid',
      async updatePedido(_id, apply) {
        out = apply(current);
      },
      async transact({ reads, apply }) {
        committed.push(...apply(new Map(reads.map((path) => [path, current]))));
      },
      async commit(ops) {
        committed.push(...ops);
      },
    },
    written: () => out,
    committed: () => committed,
  };
}

describe('remotelyChangedFields', () => {
  it('is empty when the snapshot is unchanged', () => {
    expect(
      remotelyChangedFields({ numero: 'A', itens: { p1: 1 } }, { numero: 'A', itens: { p1: 1 } }),
    ).toEqual([]);
  });

  it('detects a backend edit that did NOT bump ultimaModificacao (the bug)', () => {
    // Raw Firebase-console edit: itens changed, ultimaModificacao identical.
    const baseline = { itens: { p1: [{ quantidade: 1 }] }, ultimaModificacao: 99 };
    const current = { itens: { p1: [{ quantidade: 5 }] }, ultimaModificacao: 99 };
    expect(remotelyChangedFields(baseline, current)).toEqual(['itens']);
  });

  it('ignores ultimaModificacao / timestamp stamp-only differences', () => {
    expect(
      remotelyChangedFields(
        { numero: 'A', ultimaModificacao: 1, timestamp: 1 },
        { numero: 'A', ultimaModificacao: 2, timestamp: 2 },
      ),
    ).toEqual([]);
  });

  it('reports a key present on only one side', () => {
    expect(remotelyChangedFields({ a: 1 }, { a: 1, b: 2 })).toEqual(['b']);
  });

  it('ignores the estoque sync trigger write-back (#972)', () => {
    // The sync writes these back seconds after the save that triggered it, and
    // does NOT stamp ultimaModificacao — so this compare was the only thing that
    // saw it, and it hard-failed the operator's next save with a modal naming
    // fields they can neither see nor edit.
    const baseline = {
      numero: 'A',
      estoqueAplicado: null,
      dataIndisponivelEstoque: null,
      dataRemocaoEstoque: null,
    };
    const current = {
      numero: 'A',
      estoqueAplicado: { depositoId: 'd1', ehSaida: true, reservado: { p1: 2 }, removido: null },
      dataIndisponivelEstoque: 1_700_000_000_000_000,
      dataRemocaoEstoque: null,
    };
    expect(remotelyChangedFields(baseline, current)).toEqual([]);
  });

  it('still reports a real change alongside the trigger write-back', () => {
    // The load-bearing one: the exclusion is PER FIELD, not a bail-out. A
    // concurrent edit to something the operator owns must survive it.
    const baseline = { itens: { p1: [{ quantidade: 1 }] }, estoqueAplicado: null };
    const current = {
      itens: { p1: [{ quantidade: 5 }] },
      estoqueAplicado: { reservado: { p1: 5 } },
    };
    expect(remotelyChangedFields(baseline, current)).toEqual(['itens']);
  });

  it('ignores every field the client is forbidden from writing', () => {
    // Drift guard: a field declared serverOwned is, a fortiori, one the operator
    // cannot have authored — so it must never raise a conflict. Auto-extends the
    // day another pedido field becomes server-owned.
    for (const field of pedidoMeta.serverOwnedFields ?? []) {
      expect(isIgnoredForConcurrency(field)).toBe(true);
    }
  });

  it('ignores the removed money caches so they cannot raise a phantom conflict', () => {
    // #796, keep-ignored per the #462 review: these five are gone from
    // `pedidoSchema`, and the client adapter's `baseline`/`current` DO go
    // through the Zod converter (`parseSoftRead`) — so on a doc that parses
    // successfully, both sides already strip them and this entry never fires.
    // It still matters when `parseSoftRead` falls back to the RAW doc on one
    // side only (a validation failure); every migrated pedido carries all
    // five in the raw Firestore doc (the legacy `Pedido.factory` recomputed
    // them on each integral save), so a raw-fallback vs. clean-parse mismatch
    // could otherwise surface a conflict modal naming a field that is not on
    // the operator's screen.
    for (const field of CACHES_REMOVIDOS) {
      expect(isIgnoredForConcurrency(field)).toBe(true);
    }
    const baseline = { numero: 'A', valorFreteInicial: 7, custoFreteInicial: 5 };
    const current = { numero: 'A', valorFreteInicial: 12.5, custoFreteInicial: 9 };
    expect(remotelyChangedFields(baseline, current)).toEqual([]);
  });

  it('ignores the removed aggregate pass-throughs too (#1151)', () => {
    // Same mechanism as the #796 five above, different reason for removal: no
    // writer ever existed in this app, and a pipeline now produces the numbers
    // at read time. The migrated corpus still stores all four, so the
    // raw-fallback path (`parseSoftRead` failing on one side only) could
    // otherwise surface a conflict modal naming a field the operator can
    // neither see nor have authored.
    //
    // ⚠️ Deliberately NOT asserted against `PEDIDO_HISTORY_IGNORE_FIELDS`
    // (`apps/functions`). That list and this one are a PAIR only for fields a
    // server TRIGGER writes behind the operator's back; these four have no
    // writer at all, so they are conflict-only — exactly what the pairing test
    // in `registrarHistoricoPedido.test.ts` says about the removed caches.
    //
    // Without this test the four are unpinned: deleting them from
    // `CONCURRENCY_IGNORE` leaves the whole suite green.
    for (const field of CAMPOS_REMOVIDOS_1151) {
      expect(isIgnoredForConcurrency(field)).toBe(true);
    }
    const baseline = { numero: 'A', valorComissoes: 12.5, impostos: 7.25 };
    const current = { numero: 'A', valorComissoes: 40, impostos: 19 };
    expect(remotelyChangedFields(baseline, current)).toEqual([]);
  });

  it('ignores the marketplace flag and the buyer-capture diary (#1513)', () => {
    // The Shopee order importer rewrites BOTH on every delivery of an order — a
    // push, a Cloud Tasks retry, the hourly sweep, the backfill — so without
    // this an operator holding the pedido editor open on a live marketplace
    // order collects a conflict modal per push, naming fields no control in
    // `buildPedidoPatch` can author.
    //
    // ⚠️ Unlike `serverOwnedFields` above, these two ARE client-writable (they
    // gate nothing — see the schema docblocks), so the drift guard that
    // auto-extends from that list does NOT cover them. They are pinned here.
    expect(isIgnoredForConcurrency('marketplace')).toBe(true);
    expect(isIgnoredForConcurrency('capturaComprador')).toBe(true);

    const baseline = {
      numero: 'A',
      marketplace: { tipo: 'shopee', status: 'READY_TO_SHIP' },
      capturaComprador: { estado: 'pendente', tentativas: 1 },
    };
    const current = {
      numero: 'A',
      marketplace: { tipo: 'shopee', status: 'SHIPPED' },
      capturaComprador: { estado: 'expirado', tentativas: 2 },
    };
    expect(remotelyChangedFields(baseline, current)).toEqual([]);
  });

  it('⚠️ NEAR-MISS: the SAME import moving `estado` still conflicts', () => {
    // The ignore above must silence the noise, never the signal: `estado` is
    // what moves stock and what an operator acts on, so a marketplace import
    // that cancels the sale under an open editor MUST still interrupt.
    const baseline = {
      numero: 'A',
      estado: 'pago',
      marketplace: { tipo: 'shopee', status: 'READY_TO_SHIP' },
    };
    const current = {
      numero: 'A',
      estado: 'cancelado',
      marketplace: { tipo: 'shopee', status: 'CANCELLED' },
    };
    expect(remotelyChangedFields(baseline, current)).toEqual(['estado']);
  });
});

describe('savePedido', () => {
  const baseline = { numero: 'A', itens: { p1: [{ quantidade: 1 }] }, ultimaModificacao: 10 };

  it('throws PedidoNothingChangedError on an empty patch', async () => {
    const { port } = fakePort(baseline);
    await expect(savePedido(port, { pedidoId: 'x', patch: {}, baseline })).rejects.toBeInstanceOf(
      PedidoNothingChangedError,
    );
  });

  it('writes the patch + a fresh ultimaModificacao when the snapshot is unchanged', async () => {
    const { port, written } = fakePort({ ...baseline }, 999);
    await savePedido(port, { pedidoId: 'x', patch: { numero: 'B' }, baseline });
    expect(written()).toEqual({ numero: 'B', ultimaModificacao: 999 });
  });

  it('conflicts on a backend edit even though ultimaModificacao is unchanged', async () => {
    // The reported bug: items changed directly in Firebase, no timestamp bump.
    const current = { ...baseline, itens: { p1: [{ quantidade: 5 }] } };
    const { port } = fakePort(current);
    await expect(
      savePedido(port, { pedidoId: 'x', patch: { numero: 'B' }, baseline }),
    ).rejects.toMatchObject({ name: 'PedidoConflictError', current });
  });

  it('throws PedidoConflictError with a "deleted" message when the doc vanished', async () => {
    const { port } = fakePort(null);
    const err = await savePedido(port, { pedidoId: 'x', patch: { numero: 'B' }, baseline }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(PedidoConflictError);
    expect((err as PedidoConflictError).current).toBeNull();
    expect((err as Error).message).toMatch(/excluíd/i);
  });

  it('commits when only the estoque sync write-back landed since load (#972)', async () => {
    // The regression test for the reported flake AND the production symptom: the
    // operator flipped the estado, the sync applied the stock and wrote its
    // snapshot back, and now the operator flips the estado again. Nothing THEY
    // authored changed, so the save must go through — before this, it raised a
    // conflict modal and the editor never navigated away.
    const carregado = {
      ...baseline,
      estado: 'pago',
      estoqueAplicado: null,
      dataRemocaoEstoque: null,
    };
    const comWriteBack = {
      ...carregado,
      estoqueAplicado: { reservado: null, removido: { p1: 1 } },
      dataRemocaoEstoque: 1_700_000_000_000_000,
    };
    const { port, written } = fakePort(comWriteBack, 777);
    await savePedido(port, {
      pedidoId: 'x',
      patch: { estado: 'cancelado' },
      baseline: carregado,
    });
    expect(written()).toEqual({ estado: 'cancelado', ultimaModificacao: 777 });
  });

  it('still conflicts when the estado itself moved remotely', async () => {
    // The other half: the exclusion must not blunt the guard on a field the
    // operator owns, even when the write-back rode along with it.
    const carregado = { ...baseline, estado: 'pago', estoqueAplicado: null };
    const current = {
      ...carregado,
      estado: 'finalizado',
      estoqueAplicado: { removido: { p1: 1 } },
    };
    const { port } = fakePort(current);
    await expect(
      savePedido(port, { pedidoId: 'x', patch: { estado: 'cancelado' }, baseline: carregado }),
    ).rejects.toMatchObject({ name: 'PedidoConflictError', current });
  });

  it('overrides a conflict by re-basing on the reviewed snapshot (F3 "salvar mesmo assim")', async () => {
    // The user reviewed the version with quantidade=5; re-save with that as the
    // baseline → succeeds (a FURTHER edit would conflict again, never a clobber).
    const reviewed = { ...baseline, itens: { p1: [{ quantidade: 5 }] } };
    const { port, written } = fakePort(reviewed, 5);
    await savePedido(port, { pedidoId: 'x', patch: { numero: 'B' }, baseline: reviewed });
    expect(written()).toEqual({ numero: 'B', ultimaModificacao: 5 });
  });

  describe('the result the estado reconcile is decided from (#703)', () => {
    const carrinho = { numero: 'A', estado: ESTADO_PEDIDO.carrinho, valorCobrado: 20 };
    const save = (stored: Record<string, unknown>, patch: Record<string, unknown>) =>
      savePedido(fakePort(stored).port, { pedidoId: 'x', patch, baseline: stored });

    it('reports a total that moved', async () => {
      await expect(save(carrinho, { valorCobrado: 10 })).resolves.toEqual({
        totalMudou: true,
        estadoGravado: ESTADO_PEDIDO.carrinho,
      });
    });

    it('does NOT report a total that rode the patch unchanged (an edit reverted before saving)', async () => {
      // `buildPedidoPatch` copies `valorCobrado` whenever the items are dirty, so
      // its presence in the patch proves nothing — only the stored value does.
      await expect(save(carrinho, { valorCobrado: 20, numero: 'B' })).resolves.toMatchObject({
        totalMudou: false,
      });
    });

    it('does NOT report a total when the patch never carried one', async () => {
      await expect(save(carrinho, { numero: 'B' })).resolves.toMatchObject({ totalMudou: false });
    });

    it('⚠️ NEAR-MISS: a one-cent change is still a change', async () => {
      // No fold: 20 vs 20.01 must not collapse into "unchanged".
      await expect(save(carrinho, { valorCobrado: 20.01 })).resolves.toMatchObject({
        totalMudou: true,
      });
    });

    it('takes estadoGravado from the patch when it carries one, else from the STORED doc', async () => {
      await expect(
        save(carrinho, { valorCobrado: 10, estado: ESTADO_PEDIDO.pago }),
      ).resolves.toMatchObject({ estadoGravado: ESTADO_PEDIDO.pago });
      // The ML-import race: the editor loaded `carrinho`, the import promoted the
      // pedido, and `EditarPedidoView` refreshed the undirty `estado` in the
      // baseline from the live snapshot — so the save COMMITS, and the result must
      // report the estado it committed on, not the one the form was opened with.
      const promovido = { ...carrinho, estado: ESTADO_PEDIDO.emProcessamento };
      await expect(save(promovido, { valorCobrado: 10 })).resolves.toMatchObject({
        estadoGravado: ESTADO_PEDIDO.emProcessamento,
      });
    });

    it('reports a null estadoGravado for a value outside the enum', async () => {
      await expect(
        save({ ...carrinho, estado: 'legadoDesconhecido' }, { valorCobrado: 10 }),
      ).resolves.toMatchObject({ estadoGravado: null });
    });

    // #367 — `valorCobrado` stays GROSS, so an edit that only adds / removes /
    // re-prices RETURNED items never moves it, yet it moves what the payments are
    // measured against (the troca credit). Without its own arm such a save would
    // never reconcile and the pedido would keep the estado of the old credit.
    describe('the troca devolução credit (#367)', () => {
      const item = (precoDeVenda: number, quantidade = 1) => ({
        precoDeVenda,
        descontoUnitario: 0,
        quantidade,
      });
      const troca = {
        numero: 'A',
        estado: ESTADO_PEDIDO.iniciado,
        ehSaida: true,
        valorCobrado: 150,
        itensDevolvidos: { o1: { p1: [item(10)], p2: [item(5)] } }, // credit 15
      };

      it('reports a patch that moves ONLY the credit (valorCobrado never rode it)', async () => {
        await expect(
          save(troca, { itensDevolvidos: { o1: { p1: [item(10)] } } }), // 15 → 10
        ).resolves.toEqual({ totalMudou: true, estadoGravado: ESTADO_PEDIDO.iniciado });
      });

      it('⚠️ NEAR-MISS: the same items with their keys reordered are NOT a change', async () => {
        // Deep-inequal on the raw map, equal in credit: comparing the maps (or a
        // JSON of them) would reconcile on a re-serialization that changed nothing.
        await expect(
          save(troca, { itensDevolvidos: { o1: { p2: [item(5)], p1: [item(10)] } } }),
        ).resolves.toMatchObject({ totalMudou: false });
      });

      it('⚠️ NEAR-MISS: a one-cent move in the credit is still a change', async () => {
        await expect(
          save(troca, { itensDevolvidos: { o1: { p1: [item(10)], p2: [item(5.01)] } } }),
        ).resolves.toMatchObject({ totalMudou: true });
      });

      it('reports the devolução being removed, and being added to a pedido that had none', async () => {
        await expect(save(troca, { itensDevolvidos: null })).resolves.toMatchObject({
          totalMudou: true,
        });
        await expect(
          save({ ...troca, itensDevolvidos: null }, { itensDevolvidos: troca.itensDevolvidos }),
        ).resolves.toMatchObject({ totalMudou: true });
      });

      it('does NOT report a patch that never carried itensDevolvidos', async () => {
        await expect(save(troca, { numero: 'B' })).resolves.toMatchObject({ totalMudou: false });
      });

      it('does NOT report a devolução change on a stored ENTRADA (it has no credit)', async () => {
        await expect(
          save({ ...troca, ehSaida: false }, { itensDevolvidos: { o1: { p1: [item(99)] } } }),
        ).resolves.toMatchObject({ totalMudou: false });
      });

      it('reads the direction the pedido will HOLD: a patch flipping ehSaida drops the credit', async () => {
        // Same items on both sides; only the direction moved, so the credit went
        // 15 → 0. Reading `ehSaida` off the stored doc alone would call it "unchanged".
        await expect(
          save(troca, { ehSaida: false, itensDevolvidos: troca.itensDevolvidos }),
        ).resolves.toMatchObject({ totalMudou: true });
      });
    });
  });
});

describe('deveReconciliarAposSalvar (#703)', () => {
  it('reconciles a total change while the items are still editable', () => {
    for (const estado of [
      ESTADO_PEDIDO.iniciado,
      ESTADO_PEDIDO.carrinho,
      ESTADO_PEDIDO.escolhendoFormaDePagamento,
    ]) {
      expect(deveReconciliarAposSalvar({ totalMudou: true, estadoGravado: estado })).toBe(true);
    }
  });

  it('⚠️ does NOT reconcile a pedido the ML import moved to emProcessamento under the editor', () => {
    // #703 blocker 1: once off `emProcessamento`, ML can never advance it to `pago`.
    expect(
      deveReconciliarAposSalvar({
        totalMudou: true,
        estadoGravado: ESTADO_PEDIDO.emProcessamento,
      }),
    ).toBe(false);
  });

  it('does NOT reconcile past the cart phase, or with no estado to judge', () => {
    for (const estado of [ESTADO_PEDIDO.pago, ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento]) {
      expect(deveReconciliarAposSalvar({ totalMudou: true, estadoGravado: estado })).toBe(false);
    }
    expect(deveReconciliarAposSalvar({ totalMudou: true, estadoGravado: null })).toBe(false);
  });

  it('does NOT reconcile when the total did not move', () => {
    expect(
      deveReconciliarAposSalvar({ totalMudou: false, estadoGravado: ESTADO_PEDIDO.carrinho }),
    ).toBe(false);
  });
});

describe('estado history', () => {
  it('is never written from here — the onPedidoChanged trigger owns it', async () => {
    const { port, written, committed } = fakePort({ estado: 'iniciado' }, 4242);
    await savePedido(port, {
      pedidoId: 'ped1',
      patch: { estado: 'pago' },
      baseline: { estado: 'iniciado' },
    });
    // The estado lands on the pedido doc; no historicoEstadoPedido op rides along.
    expect(written()).toEqual({ estado: 'pago', ultimaModificacao: 4242 });
    expect(committed()).toEqual([]);
  });
});

describe('incidentes', () => {
  const inc = { tipo: 'returns', origem: null, motivoDoIncidente: 'x', comentarios: null };

  it('buildIncidenteOp creates with a fresh id + timestamp + ultimaModificacao', () => {
    const { port } = fakePort(null, 555);
    const op = buildIncidenteOp(port, 'ped1', null, inc);
    expect(op).toEqual({
      type: 'set',
      path: 'pedidos/ped1/incidentes/newid',
      data: { ...inc, ultimaModificacao: 555, timestamp: 555 },
    });
  });

  it('buildIncidenteOp updates at the given id WITHOUT touching timestamp', () => {
    const { port } = fakePort(null, 555);
    const op = buildIncidenteOp(port, 'ped1', 'inc1', { ...inc, timestamp: 1 });
    expect(op.path).toBe('pedidos/ped1/incidentes/inc1');
    expect((op as { data: Record<string, unknown> }).data).toMatchObject({
      timestamp: 1,
      ultimaModificacao: 555,
    });
  });

  it('saveIncidente commits one set op', async () => {
    const { port, committed } = fakePort(null);
    await saveIncidente(port, { pedidoId: 'ped1', incidente: inc });
    expect(committed()).toHaveLength(1);
    expect(committed()[0]?.type).toBe('set');
  });

  it('refuses a staged delete after a cart anchor appears even before checkout', async () => {
    const { port, committed } = fakePort({
      resolucao: { frete: { estado: 'iniciado', printLabelId: 'paid' } },
    });
    await expect(deleteIncidente(port, { pedidoId: 'ped1', incidenteId: 'inc1' })).rejects.toThrow(
      /frete/,
    );
    expect(committed()).toEqual([]);
  });
  it('deleteIncidente commits one delete op at the doc path', async () => {
    const { port, committed } = fakePort(null);
    await deleteIncidente(port, { pedidoId: 'ped1', incidenteId: 'inc1' });
    expect(committed()).toEqual([{ type: 'delete', path: 'pedidos/ped1/incidentes/inc1' }]);
  });
});

describe('pagamentos', () => {
  const pgto = { forma_de_pagamento: 1, status_pagamento: 0, valor: 100, parcelas: 1 };

  it('buildPagamentoOp creates with a fresh id + dataCadastro + ultimaModificacao', () => {
    const { port } = fakePort(null, 555);
    const op = buildPagamentoOp(port, 'ped1', pgto);
    expect(op).toEqual({
      type: 'set',
      path: 'pedidos/ped1/pagamentos/newid',
      data: { ...pgto, ultimaModificacao: 555, dataCadastro: 555 },
    });
  });

  it('savePagamento create commits one set op', async () => {
    const { port, committed } = fakePort(null);
    await savePagamento(port, { mode: 'create', pedidoId: 'ped1', pagamento: pgto });
    expect(committed()).toHaveLength(1);
    expect(committed()[0]?.type).toBe('set');
  });

  it('blocks an edit when the same patched field changed remotely', async () => {
    const baseline = { ...pgto, descricaoPagamento: 'original' };
    const current = { ...baseline, descricaoPagamento: 'remota' };
    const { port, committed } = fakePort(current);

    await expect(
      savePagamento(port, {
        mode: 'update',
        pedidoId: 'ped1',
        pagamentoId: 'pg1',
        patch: { descricaoPagamento: 'local' },
        baseline,
      }),
    ).rejects.toMatchObject({
      name: 'PagamentoConflictError',
      current,
      fields: ['descricaoPagamento'],
    });
    expect(committed()).toEqual([]);
  });

  it('preserves a concurrent disjoint field and updates only the explicit patch', async () => {
    const baseline = { ...pgto, descricaoPagamento: 'original', marketplace: { orderSn: 'A' } };
    const current = { ...baseline, marketplace: { orderSn: 'B' }, ultimaModificacao: 800 };
    const { port, committed } = fakePort(current, 700);

    await savePagamento(port, {
      mode: 'update',
      pedidoId: 'ped1',
      pagamentoId: 'pg1',
      patch: { descricaoPagamento: 'local' },
      baseline,
    });

    expect(committed()).toEqual([
      {
        type: 'update',
        path: 'pedidos/ped1/pagamentos/pg1',
        data: { descricaoPagamento: 'local', ultimaModificacao: 800 },
      },
    ]);
  });

  it('treats a missing pagamento as a conflict', async () => {
    const { port } = fakePort(null);
    await expect(
      savePagamento(port, {
        mode: 'update',
        pedidoId: 'ped1',
        pagamentoId: 'pg1',
        patch: { valor: 90 },
        baseline: pgto,
      }),
    ).rejects.toBeInstanceOf(PagamentoConflictError);
  });

  it('does not write an empty or ineffective patch', async () => {
    const { port, committed } = fakePort(pgto);
    await expect(
      savePagamento(port, {
        mode: 'update',
        pedidoId: 'ped1',
        pagamentoId: 'pg1',
        patch: {},
        baseline: pgto,
      }),
    ).rejects.toBeInstanceOf(PagamentoNothingChangedError);
    await expect(
      savePagamento(port, {
        mode: 'update',
        pedidoId: 'ped1',
        pagamentoId: 'pg1',
        patch: { valor: pgto.valor },
        baseline: pgto,
      }),
    ).rejects.toBeInstanceOf(PagamentoNothingChangedError);
    expect(committed()).toEqual([]);
  });

  it('a reviewed force-save still detects a third change', async () => {
    const reviewed = { ...pgto, descricaoPagamento: 'segunda versão' };
    const third = { ...reviewed, descricaoPagamento: 'terceira versão' };
    const { port } = fakePort(third);
    await expect(
      savePagamento(port, {
        mode: 'update',
        pedidoId: 'ped1',
        pagamentoId: 'pg1',
        patch: { descricaoPagamento: 'local' },
        baseline: reviewed,
      }),
    ).rejects.toMatchObject({ fields: ['descricaoPagamento'], current: third });
  });

  it('deletePagamento deletes only when the full baseline still matches', async () => {
    const { port, committed } = fakePort(pgto);
    await deletePagamento(port, { pedidoId: 'ped1', pagamentoId: 'pg1', baseline: pgto });
    expect(committed()).toEqual([{ type: 'delete', path: 'pedidos/ped1/pagamentos/pg1' }]);
  });

  it('deletePagamento refuses to delete after any concurrent change', async () => {
    const current = { ...pgto, marketplace: { orderSn: 'novo' } };
    const { port, committed } = fakePort(current);
    await expect(
      deletePagamento(port, { pedidoId: 'ped1', pagamentoId: 'pg1', baseline: pgto }),
    ).rejects.toMatchObject({ name: 'PagamentoConflictError', current });
    expect(committed()).toEqual([]);
  });

  it('saveChequeSplit commits one set op per pagamento, each with a fresh id', async () => {
    let n = 0;
    const committed: PedidoWriteOp[] = [];
    const port: PedidoDataPort = {
      now: () => 555,
      newId: () => `id${++n}`,
      async updatePedido() {},
      async transact() {},
      async commit(ops) {
        committed.push(...ops);
      },
    };
    const rows = [
      { ...pgto, valor: 33.33 },
      { ...pgto, valor: 33.33 },
      { ...pgto, valor: 33.34 },
    ];
    await saveChequeSplit(port, { pedidoId: 'ped1', pagamentos: rows });
    expect(committed).toHaveLength(3);
    expect(committed.map((op) => op.path)).toEqual([
      'pedidos/ped1/pagamentos/id1',
      'pedidos/ped1/pagamentos/id2',
      'pedidos/ped1/pagamentos/id3',
    ]);
    for (const op of committed) {
      expect(op.type).toBe('set');
      expect((op as { data: Record<string, unknown> }).data).toMatchObject({
        ultimaModificacao: 555,
        dataCadastro: 555,
      });
    }
  });
});

describe('nextPedidoEstado (rule table)', () => {
  it('fully paid → pago + authorize despacho', () => {
    expect(nextPedidoEstado(ESTADO_PEDIDO.iniciado, 100, 100, 100)).toEqual({
      estado: 'pago',
      autorizarDespacho: true,
    });
    expect(nextPedidoEstado(ESTADO_PEDIDO.iniciado, 100, 120, 120)).toEqual({
      estado: 'pago',
      autorizarDespacho: true,
    });
  });

  it('is idempotent once pago', () => {
    expect(nextPedidoEstado(ESTADO_PEDIDO.pago, 100, 100, 100)).toBeNull();
  });

  it('partially paid → aguardando (no despacho)', () => {
    expect(nextPedidoEstado(ESTADO_PEDIDO.iniciado, 100, 50, 50)).toEqual({
      estado: 'aguardandoConfirmacaoDePagamento',
      autorizarDespacho: false,
    });
  });

  it('is idempotent once aguardando while still partial', () => {
    expect(
      nextPedidoEstado(ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento, 100, 50, 50),
    ).toBeNull();
  });

  it('downgrades a pago pedido that drops below its total', () => {
    expect(nextPedidoEstado(ESTADO_PEDIDO.pago, 100, 50, 50)).toEqual({
      estado: 'aguardandoConfirmacaoDePagamento',
      autorizarDespacho: false,
    });
    expect(nextPedidoEstado(ESTADO_PEDIDO.pago, 100, 0, 0)).toEqual({
      estado: 'aguardandoConfirmacaoDePagamento',
      autorizarDespacho: false,
    });
  });

  it('leaves estado alone when nothing is paid and it is not pago', () => {
    expect(nextPedidoEstado(ESTADO_PEDIDO.iniciado, 100, 0, 0)).toBeNull();
  });

  it('never forces a transition on a zero-total pedido (even with a payment)', () => {
    expect(nextPedidoEstado(ESTADO_PEDIDO.iniciado, 0, 0, 0)).toBeNull();
    expect(nextPedidoEstado(ESTADO_PEDIDO.iniciado, 0, 50, 50)).toBeNull();
  });

  it('never auto-reverts a terminal / fulfilled / refunded estado', () => {
    // Fully paid but cancelled/finalized → must NOT bounce back to pago.
    expect(nextPedidoEstado(ESTADO_PEDIDO.cancelado, 100, 100, 100)).toBeNull();
    expect(nextPedidoEstado(ESTADO_PEDIDO.finalizado, 100, 100, 100)).toBeNull();
    expect(nextPedidoEstado(ESTADO_PEDIDO.fraude, 100, 100, 100)).toBeNull();
    expect(nextPedidoEstado(ESTADO_PEDIDO.processandoCancelamento, 100, 100, 100)).toBeNull();
    // Partially paid (refund) on a refund state → must NOT erase it.
    expect(nextPedidoEstado(ESTADO_PEDIDO.estornadoParcialmente, 100, 50, 50)).toBeNull();
    expect(nextPedidoEstado(ESTADO_PEDIDO.estornadoIntegralmente, 100, 0, 0)).toBeNull();
  });
  describe('a troca: the credit settles, but only a payment makes it PARTIAL (#367 OD4)', () => {
    // 150 total, 100 returned (credit), nothing paid beyond it:
    // valorQuitado 100, valorPagoAlemDaDevolucao 0.
    it('a credit-only partial leaves every payment-driven estado where it is', () => {
      for (const estado of [
        ESTADO_PEDIDO.iniciado,
        ESTADO_PEDIDO.carrinho,
        ESTADO_PEDIDO.escolhendoFormaDePagamento,
        ESTADO_PEDIDO.pagamentoNaoRealizado,
      ]) {
        expect(nextPedidoEstado(estado, 150, 100, 0)).toBeNull();
      }
    });

    it('⚠️ NEAR-MISS: one paid cent on top of the same credit → aguardando', () => {
      expect(nextPedidoEstado(ESTADO_PEDIDO.iniciado, 150, 100.01, 0.01)).toEqual({
        estado: 'aguardandoConfirmacaoDePagamento',
        autorizarDespacho: false,
      });
    });

    it('the credit alone still settles an even swap — the full branch ignores valorPago', () => {
      expect(nextPedidoEstado(ESTADO_PEDIDO.iniciado, 150, 150, 0)).toEqual({
        estado: 'pago',
        autorizarDespacho: true,
      });
    });

    it('a pago troca the credit alone still covers stays pago (no downgrade without a payment)', () => {
      expect(nextPedidoEstado(ESTADO_PEDIDO.pago, 150, 150, 0)).toBeNull();
      expect(nextPedidoEstado(ESTADO_PEDIDO.pago, 150, 200, 0)).toBeNull();
    });

    it('a pago troca that the credit alone no longer covers is still downgraded', () => {
      // The refund case: the difference was paid and refunded, the credit remains.
      expect(nextPedidoEstado(ESTADO_PEDIDO.pago, 150, 100, 0)).toEqual({
        estado: 'aguardandoConfirmacaoDePagamento',
        autorizarDespacho: false,
      });
    });
  });

  describe('the payment-link allow-list stays inside the payment-driven estados (#367)', () => {
    // `podeGerarLinkPagamento` lives in `@delfrance/schemas` and `AUTO_ESTADO_SOURCES`
    // (private here) lives with `nextPedidoEstado`: two lists that must agree, in two
    // packages, with no import edge between them. A link is only useful if paying it
    // can settle the pedido, so this pins the one direction that matters — every
    // estado that may generate a link must be one a full payment settles to `pago`.
    const geraveis = Object.values(ESTADO_PEDIDO).filter((estado) =>
      podeGerarLinkPagamento(estado),
    );

    it('finds the estados to check (guards a vacuous loop over an emptied allow-list)', () => {
      expect(geraveis.length).toBeGreaterThan(0);
    });

    it.each(geraveis)('%s: a payment covering the total settles it to pago', (estado) => {
      expect(nextPedidoEstado(estado, 100, 100, 100)?.estado).toBe(ESTADO_PEDIDO.pago);
    });

    it.each([
      ESTADO_PEDIDO.cancelado,
      ESTADO_PEDIDO.finalizado,
      ESTADO_PEDIDO.fraude,
      ESTADO_PEDIDO.processandoCancelamento,
      ESTADO_PEDIDO.estornadoParcialmente,
      ESTADO_PEDIDO.estornadoIntegralmente,
    ])('NEAR-MISS: %s is not payment-driven, so it is NOT in the link allow-list', (estado) => {
      // The invariant above bites only if these really fail it: a full payment moves
      // none of them, so a link generated there could never settle the pedido.
      expect(nextPedidoEstado(estado, 100, 100, 100)).toBeNull();
      expect(podeGerarLinkPagamento(estado)).toBe(false);
    });
  });
});

/**
 * The frete estados a payment-driven `pago` may flip to `despachoAutorizado`
 * (#702), spelled out instead of imported from `ESTADOS_FRETE_PRE_AUTORIZACAO`:
 * importing the set the rule is built on would only assert `Set.has === Set.has`.
 * Widening that set reds the table below instead of letting a payment rewrite one
 * more warehouse estado. Mirrors `FLIPPABLE` in `../admin/pedidoReconcile.test.ts`.
 */
const FLIPPABLE: readonly EstadoFrete[] = [
  ESTADO_FRETE.iniciado,
  ESTADO_FRETE.aguardandoAutorizacao,
  ESTADO_FRETE.aguardandoNFe,
  ESTADO_FRETE.aguardandoValidacaoTransporadora,
];

describe('freteComDespachoAutorizado (#702)', () => {
  it.each([...estadoFreteSchema.options])(
    'from frete estado %s: flips only when it precedes authorization',
    (estado) => {
      const frete = { estado, codRastreio: 'BR1' };

      const result = freteComDespachoAutorizado(frete);

      if (FLIPPABLE.includes(estado)) {
        // The rest of the block rides along untouched.
        expect(result).toEqual({ estado: ESTADO_FRETE.despachoAutorizado, codRastreio: 'BR1' });
      } else {
        // Not "same value" — null, so the caller never rewrites the block at all.
        expect(result).toBeNull();
      }
    },
  );

  it('does not mutate the block it was given', () => {
    const frete = { estado: ESTADO_FRETE.iniciado, codRastreio: null };
    freteComDespachoAutorizado(frete);
    expect(frete).toEqual({ estado: ESTADO_FRETE.iniciado, codRastreio: null });
  });

  it('repairs a malformed block that carries no estado at all', () => {
    expect(freteComDespachoAutorizado({ codRastreio: null })).toEqual({
      estado: ESTADO_FRETE.despachoAutorizado,
      codRastreio: null,
    });
  });

  it('leaves a marketplace-owned block alone, even from a pre-authorization estado', () => {
    const owned = { estado: ESTADO_FRETE.iniciado, externalOptionIntegracao: 'mercadoLivre' };
    expect(freteComDespachoAutorizado(owned)).toBeNull();
  });

  it('NEAR-MISS: an app-managed melhorEnvios block from the same estado still flips', () => {
    expect(
      freteComDespachoAutorizado({
        estado: ESTADO_FRETE.iniciado,
        externalOptionIntegracao: 'melhorEnvios',
      }),
    ).toEqual({
      estado: ESTADO_FRETE.despachoAutorizado,
      externalOptionIntegracao: 'melhorEnvios',
    });
  });

  it('⚠️ a block whose tipo names the Loja Integrada ROUTER is not an owner any more — it is authorized like an app-managed one', () => {
    // The import never writes this block tipo; a migrated block that carries it
    // (a legacy hand pick) used to read as marketplace-owned and was left
    // alone. A router owns nothing, so the payment authorizes its dispatch.
    expect(
      freteComDespachoAutorizado({
        estado: ESTADO_FRETE.iniciado,
        externalOptionIntegracao: 'lojaIntegrada',
      }),
    ).toEqual({
      estado: ESTADO_FRETE.despachoAutorizado,
      externalOptionIntegracao: 'lojaIntegrada',
    });
  });

  it('a Loja Integrada pedido on its conta’s freight doc (null block tipo) is authorized like any app-managed one', () => {
    // Unchanged by the router flip: the reconcile reads the BLOCK tipo, which
    // the Loja Integrada import leaves null.
    const frete = {
      estado: ESTADO_FRETE.iniciado,
      externalOptionIntegracao: null,
      integracaoFreteOuterRef: 'documents/int_frete/lojaIntegrada-c1',
    };
    expect(freteComDespachoAutorizado(frete)).toEqual({
      ...frete,
      estado: ESTADO_FRETE.despachoAutorizado,
    });
  });

  it.each([null, undefined, 'iniciado', 0])('has nothing to authorize on %j', (frete) => {
    expect(freteComDespachoAutorizado(frete)).toBeNull();
  });
});

describe('aplicarQuitacaoNaCriacao (OD2 — the even swap is created pago)', () => {
  const devolvidos = (valor: number) => ({
    o1: { p1: [{ precoDeVenda: valor, descontoUnitario: 0, quantidade: 1 }] },
  });
  /** A saída `iniciado`, total 150, returning 150 by default — the even swap. */
  const troca = (over: Record<string, unknown> = {}) => ({
    numero: 'PED-1',
    estado: ESTADO_PEDIDO.iniciado,
    ehSaida: true,
    valorCobrado: 150,
    itensDevolvidos: devolvidos(150),
    freteInicial: { estado: ESTADO_FRETE.iniciado, codRastreio: null },
    ...over,
  });

  it('creates an even swap directly as pago, with the frete dispatch authorized', () => {
    const values = troca();

    const result = aplicarQuitacaoNaCriacao(values);

    expect(result).toEqual({
      ...values,
      estado: ESTADO_PEDIDO.pago,
      freteInicial: { estado: ESTADO_FRETE.despachoAutorizado, codRastreio: null },
    });
    // The input is not the thing that changed.
    expect(values.estado).toBe(ESTADO_PEDIDO.iniciado);
    expect(values.freteInicial.estado).toBe(ESTADO_FRETE.iniciado);
  });

  it('⚠️ NEAR-MISS: a credit one cent short leaves the pedido untouched (stays editable)', () => {
    const values = troca({ itensDevolvidos: devolvidos(149.99) });
    const result = aplicarQuitacaoNaCriacao(values);
    expect(result).toEqual(values);
    expect(result.estado).toBe(ESTADO_PEDIDO.iniciado);
  });

  it('a partial credit does not even reach aguardando — the created estado is untouched', () => {
    const result = aplicarQuitacaoNaCriacao(troca({ itensDevolvidos: devolvidos(100) }));
    expect(result.estado).toBe(ESTADO_PEDIDO.iniciado);
    expect(result.freteInicial.estado).toBe(ESTADO_FRETE.iniciado);
  });

  it('a credit above the total is still an even swap → pago', () => {
    expect(aplicarQuitacaoNaCriacao(troca({ itensDevolvidos: devolvidos(200) })).estado).toBe(
      ESTADO_PEDIDO.pago,
    );
  });

  it('compares the ROUNDED credit — the figure the footer shows (OD3)', () => {
    const itensDevolvidos = {
      o1: { p1: [{ precoDeVenda: 1.01, descontoUnitario: 0, quantidade: 0.5 }] },
    };
    const credito = valorDevolvido({ itensDevolvidos });
    expect(aplicarQuitacaoNaCriacao(troca({ itensDevolvidos, valorCobrado: credito })).estado).toBe(
      ESTADO_PEDIDO.pago,
    );
    // NEAR-MISS: one cent more on the total and it is no longer covered.
    expect(
      aplicarQuitacaoNaCriacao(troca({ itensDevolvidos, valorCobrado: credito + 0.01 })).estado,
    ).toBe(ESTADO_PEDIDO.iniciado);
  });

  it('never settles an ENTRADA — it carries no credit', () => {
    const values = troca({ ehSaida: false });
    expect(aplicarQuitacaoNaCriacao(values)).toEqual(values);
  });

  it('never settles a pedido with no devolução, or with a zero total', () => {
    const semDevolucao = troca({ itensDevolvidos: null });
    expect(aplicarQuitacaoNaCriacao(semDevolucao)).toEqual(semDevolucao);
    // total 0: nextPedidoEstado has nothing to settle, credit or not.
    const totalZero = troca({ valorCobrado: 0 });
    expect(aplicarQuitacaoNaCriacao(totalZero)).toEqual(totalZero);
  });

  it('leaves an estado the payment rule does not drive (or cannot read) untouched', () => {
    for (const estado of [
      'legadoDesconhecido',
      ESTADO_PEDIDO.cancelado,
      ESTADO_PEDIDO.finalizado,
    ]) {
      const values = troca({ estado });
      expect(aplicarQuitacaoNaCriacao(values)).toEqual(values);
    }
    // Already pago: no transition, so no frete flip either.
    const jaPago = troca({ estado: ESTADO_PEDIDO.pago });
    expect(aplicarQuitacaoNaCriacao(jaPago)).toEqual(jaPago);
  });

  it('is pago but leaves a marketplace-owned frete block as it was (#702)', () => {
    const freteDoMarketplace = {
      estado: ESTADO_FRETE.iniciado,
      externalOptionIntegracao: 'mercadoLivre',
    };
    const result = aplicarQuitacaoNaCriacao(troca({ freteInicial: freteDoMarketplace }));
    expect(result.estado).toBe(ESTADO_PEDIDO.pago);
    expect(result.freteInicial).toEqual(freteDoMarketplace);
  });

  it('is pago but does not regress a frete already past authorization (#702)', () => {
    const empacotado = { estado: ESTADO_FRETE.empacotado, codRastreio: null };
    const result = aplicarQuitacaoNaCriacao(troca({ freteInicial: empacotado }));
    expect(result.estado).toBe(ESTADO_PEDIDO.pago);
    expect(result.freteInicial).toEqual(empacotado);
  });

  it('is pago without inventing a frete block the pedido never had', () => {
    const result = aplicarQuitacaoNaCriacao(troca({ freteInicial: null }));
    expect(result.estado).toBe(ESTADO_PEDIDO.pago);
    expect(result.freteInicial).toBeNull();
  });
});

describe('cancelarPedido', () => {
  it('sets estado cancelado on the pedido doc', async () => {
    const { port, written } = fakePort({ estado: 'pago', valorCobrado: 100 }, 777);
    const result = await cancelarPedido(port, { pedidoId: 'x' });
    expect(result).toBe(true);
    expect(written()).toEqual({ estado: 'cancelado', ultimaModificacao: 777 });
  });

  it('writes no história row — the onPedidoChanged trigger owns it', async () => {
    const { port, committed } = fakePort({ estado: 'pago', valorCobrado: 100 }, 777);
    await cancelarPedido(port, { pedidoId: 'x' });
    // The subcollection is `meta.serverOwned`: a client append is denied by the
    // rules, and the trigger derives the actor from this write's auth context.
    expect(committed()).toEqual([]);
  });

  it('is idempotent — a no-op (empty patch) when already cancelado', async () => {
    const { port, written, committed } = fakePort({ estado: 'cancelado', valorCobrado: 100 }, 777);
    const result = await cancelarPedido(port, { pedidoId: 'x' });
    expect(result).toBe(false);
    expect(written()).toEqual({});
    expect(committed()).toEqual([]);
  });

  it('skips everything when the doc is gone', async () => {
    const { port, committed } = fakePort(null, 777);
    const result = await cancelarPedido(port, { pedidoId: 'x' });
    expect(result).toBe(false);
    expect(committed()).toEqual([]);
  });
});

describe('confirmarEntregaPedido', () => {
  it('confirms a pago pedido: freteInicial.estado=entregue, estado=finalizado', async () => {
    const { port, written } = fakePort({ estado: 'pago', freteInicial: null }, 777);
    const result = await confirmarEntregaPedido(port, { pedidoId: 'x' });
    expect(result).toBe('confirmado');
    const patch = written() as {
      estado: string;
      freteInicial: { estado: string };
      ultimaModificacao: number;
    };
    expect(patch.estado).toBe('finalizado');
    expect(patch.freteInicial.estado).toBe('entregue');
    expect(patch.ultimaModificacao).toBe(777);
  });

  it('confirms an emProcessamento pedido too', async () => {
    const { port, written } = fakePort({ estado: 'emProcessamento', freteInicial: null }, 777);
    const result = await confirmarEntregaPedido(port, { pedidoId: 'x' });
    expect(result).toBe('confirmado');
    expect((written() as { estado: string }).estado).toBe('finalizado');
  });

  it('synthesizes a semFrete (sem-transporte) block when freteInicial is absent', async () => {
    const { port, written } = fakePort({ estado: 'pago', freteInicial: null, ehSaida: true }, 777);
    await confirmarEntregaPedido(port, { pedidoId: 'x' });
    const patch = written() as { freteInicial: { modalidade: string; estado: string } };
    expect(patch.freteInicial.modalidade).toBe('9');
    expect(patch.freteInicial.estado).toBe('entregue');
  });

  it('preserves the rest of an existing freteInicial block, only moving estado', async () => {
    const { port, written } = fakePort(
      {
        estado: 'pago',
        freteInicial: { estado: 'aCaminho', modalidade: '1', codRastreio: 'BR123' },
      },
      777,
    );
    await confirmarEntregaPedido(port, { pedidoId: 'x' });
    const patch = written() as {
      freteInicial: { estado: string; modalidade: string; codRastreio: string };
    };
    expect(patch.freteInicial.estado).toBe('entregue');
    expect(patch.freteInicial.modalidade).toBe('1');
    expect(patch.freteInicial.codRastreio).toBe('BR123');
  });

  it('blocks a cancelado pedido — no write', async () => {
    const { port, written, committed } = fakePort({ estado: 'cancelado' }, 777);
    const result = await confirmarEntregaPedido(port, { pedidoId: 'x' });
    expect(result).toBe('bloqueado');
    expect(written()).toEqual({});
    expect(committed()).toEqual([]);
  });

  it('blocks every estado outside {emProcessamento, pago}', async () => {
    for (const estado of ['iniciado', 'estornadoParcialmente', 'fraude', 'finalizado']) {
      const { port, written } = fakePort({ estado }, 777);
      const result = await confirmarEntregaPedido(port, { pedidoId: 'x' });
      expect(result).toBe('bloqueado');
      expect(written()).toEqual({});
    }
  });

  it('blocks when the doc is gone — mirrors cancelarPedido', async () => {
    const { port, committed } = fakePort(null, 777);
    const result = await confirmarEntregaPedido(port, { pedidoId: 'x' });
    expect(result).toBe('bloqueado');
    expect(committed()).toEqual([]);
  });

  it('writes no história row — the onPedidoChanged trigger owns it', async () => {
    const { port, committed } = fakePort({ estado: 'pago', freteInicial: null }, 777);
    await confirmarEntregaPedido(port, { pedidoId: 'x' });
    expect(committed()).toEqual([]);
  });

  // #1322 — bloqueioFinalizarAtivo: an open reclamação/devolução refuses
  // `finalizado` even though ML keeps the pedido `pago` for the whole claim,
  // which is exactly why it would otherwise sit in ESTADOS_CONFIRMAVEIS.
  it('blocks a pago pedido with an open reclamação (disputaAbertaEm) — no write', async () => {
    const { port, written, committed } = fakePort(
      { estado: 'pago', freteInicial: null, disputaAbertaEm: 1_700_000_000_000_000 },
      777,
    );
    const result = await confirmarEntregaPedido(port, { pedidoId: 'x' });
    expect(result).toBe('incidenteAberto');
    expect(written()).toEqual({});
    expect(committed()).toEqual([]);
  });

  it('blocks a pago pedido with an open devolução (devolucaoAbertaEm) — no write', async () => {
    const { port, written } = fakePort(
      { estado: 'pago', freteInicial: null, devolucaoAbertaEm: 1_700_000_000_000_000 },
      777,
    );
    const result = await confirmarEntregaPedido(port, { pedidoId: 'x' });
    expect(result).toBe('incidenteAberto');
    expect(written()).toEqual({});
  });

  it('still confirms once the finalizar block has been released (bloqueiosLiberados)', async () => {
    const { port, written } = fakePort(
      {
        estado: 'pago',
        freteInicial: null,
        disputaAbertaEm: 1_700_000_000_000_000,
        bloqueiosLiberados: ['finalizar'],
      },
      777,
    );
    const result = await confirmarEntregaPedido(port, { pedidoId: 'x' });
    expect(result).toBe('confirmado');
    expect((written() as { estado: string }).estado).toBe('finalizado');
  });
});
