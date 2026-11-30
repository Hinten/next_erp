import { describe, expect, it } from 'vitest';
import { INTEGRACAO_TIPO, STATUS_PAGAMENTO } from '@delfrance/schemas';
import {
  CAMPOS_DO_PEDIDO,
  auditPedidoPago,
  candidatoAuditoria,
  detectarPedidoMl,
  ehContaMl,
  type PagamentoResumo,
} from './predicate';

const PATH = 'pedidos/ped-1';

function pag(over: Partial<PagamentoResumo> = {}): PagamentoResumo {
  return {
    id: 'p1',
    valor: 100,
    status_pagamento: STATUS_PAGAMENTO.aprovado,
    fonte: 'pagamentos',
    ...over,
  };
}

function pedido(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { estado: 'pago', valorCobrado: 100, ...over };
}

describe('auditPedidoPago — not a finding', () => {
  it('ignores a pedido that is not at pago', () => {
    expect(auditPedidoPago(PATH, pedido({ estado: 'emProcessamento' }), [])).toBeNull();
  });

  it('ignores a pedido whose approved sum covers valorCobrado', () => {
    expect(auditPedidoPago(PATH, pedido(), [pag()])).toBeNull();
  });

  it('treats exact equality as covered (>=, not >)', () => {
    expect(auditPedidoPago(PATH, pedido({ valorCobrado: 100 }), [pag({ valor: 100 })])).toBeNull();
  });

  it('ignores a null valorCobrado — there is no threshold to fall short of', () => {
    expect(auditPedidoPago(PATH, pedido({ valorCobrado: null }), [])).toBeNull();
  });

  it('sums across multiple approved pagamentos before deciding', () => {
    expect(
      auditPedidoPago(PATH, pedido({ valorCobrado: 100 }), [
        pag({ id: 'a', valor: 60 }),
        pag({ id: 'b', valor: 40 }),
      ]),
    ).toBeNull();
  });

  it('covers at the cent boundary (roundReais, not float drift)', () => {
    expect(
      auditPedidoPago(PATH, pedido({ valorCobrado: 0.3 }), [
        pag({ id: 'a', valor: 0.1 }),
        pag({ id: 'b', valor: 0.2 }),
      ]),
    ).toBeNull();
  });
});

describe('auditPedidoPago — kinds', () => {
  it('never-covered: even summing EVERY status falls short', () => {
    const row = auditPedidoPago(PATH, pedido({ valorCobrado: 100 }), [
      pag({ valor: 40, status_pagamento: STATUS_PAGAMENTO.recusado }),
    ]);
    expect(row).toMatchObject({
      kind: 'never-covered',
      valorCobrado: 100,
      somaAprovada: 0,
      somaTodos: 40,
      deficit: 100,
    });
  });

  it('refunded-after-pago: sum-of-all covers it, approved-only does not', () => {
    // The exact shape the `sumAllValores` advance produced, then a refund.
    const row = auditPedidoPago(PATH, pedido({ valorCobrado: 100 }), [
      pag({ id: 'a', valor: 100, status_pagamento: STATUS_PAGAMENTO.recusado }),
    ]);
    expect(row).toMatchObject({ kind: 'refunded-after-pago', somaAprovada: 0, somaTodos: 100 });
  });

  it('does not count a null status_pagamento as approved', () => {
    const row = auditPedidoPago(PATH, pedido({ valorCobrado: 100 }), [
      pag({ valor: 100, status_pagamento: null }),
    ]);
    expect(row?.somaAprovada).toBe(0);
  });

  it('does not count estornado_parcialmente as approved', () => {
    const row = auditPedidoPago(PATH, pedido({ valorCobrado: 100 }), [
      pag({ valor: 100, status_pagamento: STATUS_PAGAMENTO.estornado_parcialmente }),
    ]);
    expect(row?.somaAprovada).toBe(0);
  });
});

describe('auditPedidoPago — legacy-shape reporting', () => {
  it('marks a row whose payments came only from the legacy singular path', () => {
    const row = auditPedidoPago(PATH, pedido({ valorCobrado: 100 }), [
      pag({ valor: 10, status_pagamento: STATUS_PAGAMENTO.recusado, fonte: 'pagamento' }),
    ]);
    // Not a defect on its own — reading only `pagamentos` would have reported
    // this pedido as having NO payments at all.
    expect(row?.fonte).toBe('pagamento');
  });

  it('marks a row that drew from both paths', () => {
    const row = auditPedidoPago(PATH, pedido({ valorCobrado: 100 }), [
      pag({ id: 'a', valor: 10, status_pagamento: STATUS_PAGAMENTO.recusado, fonte: 'pagamento' }),
      pag({ id: 'b', valor: 10, status_pagamento: STATUS_PAGAMENTO.recusado, fonte: 'pagamentos' }),
    ]);
    expect(row?.fonte).toBe('ambos');
  });

  it('reads a legacy MILLISECOND stamp as the same instant', () => {
    const ms = Date.parse('2026-08-06T11:24:58.000Z');
    const row = auditPedidoPago(
      PATH,
      pedido({ valorCobrado: 100, lastMarketplaceUpdate: ms, ultimaModificacao: ms }),
      [pag({ valor: 1 })],
    );
    expect(row?.lastMarketplaceUpdate).toBe(ms * 1000);
    expect(row?.ultimaModificacao).toBe(ms * 1000);
  });

  it('reads an already-microsecond stamp unchanged', () => {
    const us = Date.parse('2026-08-06T11:24:58.000Z') * 1000;
    const row = auditPedidoPago(PATH, pedido({ valorCobrado: 100, lastMarketplaceUpdate: us }), [
      pag({ valor: 1 }),
    ]);
    expect(row?.lastMarketplaceUpdate).toBe(us);
  });
});

describe('detectarPedidoMl — which conta a pedido ref names (contaIdFromRef + top level)', () => {
  const IDS_ML: ReadonlySet<string> = new Set(['C1']);

  it.each([
    ['documents/integracao/C1', true],
    ['integracao/C1', true],
    ['/documents/integracao/C1', false],
    ['documents/integracao/C1/', false],
    ['documents//integracao/C1', false],
  ])('EQUAL: %s is ML conta C1 (grafiaExata %s)', (ref, grafiaExata) => {
    expect(detectarPedidoMl(ref, IDS_ML)).toEqual({ contaId: 'C1', grafiaExata });
  });

  it.each([
    ['another conta', 'documents/integracao/C2'],
    ['another case (the id is never folded)', 'documents/integracao/c1'],
    ['a longer id', 'documents/integracao/C11'],
    ['a padded id', 'documents/integracao/ C1'],
    ['another collection', 'documents/categorias/C1'],
    ['a nested path ending in integracao/C1', 'documents/clientes/x/integracao/C1'],
    ['a sub-document of the conta', 'documents/integracao/C1/sub/x'],
    ['a bare id', 'C1'],
    ['the bare collection', 'integracao'],
    ['an empty string', ''],
  ])('⚠️ NEAR-MISS: %s (%j) is NOT ML', (_label, ref) => {
    expect(detectarPedidoMl(ref, IDS_ML)).toBeNull();
  });

  it.each([null, undefined, 1, { path: 'integracao/C1' }])(
    '⚠️ NEAR-MISS: a non-string %j is NOT ML',
    (ref) => {
      expect(detectarPedidoMl(ref, IDS_ML)).toBeNull();
    },
  );

  it('⚠️ NEAR-MISS: the same ref is NOT ML when C1 is not an ML conta', () => {
    expect(detectarPedidoMl('documents/integracao/C1', new Set(['C2']))).toBeNull();
  });
});

describe('ehContaMl — the integracao tipo', () => {
  it('EQUAL: tipo mercadoLivre is ML', () => {
    expect(ehContaMl({ tipo: INTEGRACAO_TIPO.mercadoLivre })).toBe(true);
  });

  it.each([
    INTEGRACAO_TIPO.shopee,
    INTEGRACAO_TIPO.lojaIntegrada,
    String(INTEGRACAO_TIPO.mercadoLivre),
    null,
    undefined,
  ])('⚠️ NEAR-MISS: tipo %j is NOT ML (compared exactly, no coercion)', (tipo) => {
    expect(ehContaMl({ tipo })).toBe(false);
  });
});

describe('candidatoAuditoria — the cheap filters before any subcollection read', () => {
  const IDS_ML: ReadonlySet<string> = new Set(['C1']);

  it('an ML pedido at pago is a candidate', () => {
    expect(
      candidatoAuditoria(
        { estado: 'pago', integracaoPedidoOuterRef: 'documents/integracao/C1' },
        IDS_ML,
      ),
    ).toEqual({ contaId: 'C1', grafiaExata: true });
  });

  it('⚠️ NEAR-MISS: the same ML pedido at another estado is not', () => {
    expect(
      candidatoAuditoria(
        { estado: 'emProcessamento', integracaoPedidoOuterRef: 'documents/integracao/C1' },
        IDS_ML,
      ),
    ).toBeNull();
  });

  it('⚠️ NEAR-MISS: a pedido at pago of another conta is not', () => {
    expect(
      candidatoAuditoria(
        { estado: 'pago', integracaoPedidoOuterRef: 'documents/integracao/C2' },
        IDS_ML,
      ),
    ).toBeNull();
  });
});

describe('CAMPOS_DO_PEDIDO — the projection of the pedido walk', () => {
  const IDS_ML: ReadonlySet<string> = new Set(['C1']);
  const ms = Date.parse('2026-08-06T11:24:58.000Z');

  /** A whole stored pedido, with the heavy maps the projection must drop. */
  const completo: Record<string, unknown> = {
    estado: 'pago',
    integracaoPedidoOuterRef: 'documents/integracao/C1',
    valorCobrado: 100,
    lastMarketplaceUpdate: ms,
    ultimaModificacao: ms + 60_000,
    itens: [{ produto: 'documents/produtos/p1', quantidade: 2 }],
    freteInicial: { valor: 10 },
    clienteOuterRef: 'documents/clientes/x',
  };
  const pagamentos = [pag({ valor: 40, status_pagamento: STATUS_PAGAMENTO.recusado })];

  /** Every key the decision reads, recorded on a FLAGGED pedido (every branch taken). */
  function camposLidos(pedido: Record<string, unknown>): Set<string> {
    const lidos = new Set<string>();
    const espiao = new Proxy(pedido, {
      get(alvo, chave, receptor) {
        if (typeof chave === 'string') lidos.add(chave);
        return Reflect.get(alvo, chave, receptor) as unknown;
      },
    });
    expect(candidatoAuditoria(espiao, IDS_ML)).not.toBeNull();
    expect(auditPedidoPago(PATH, espiao, pagamentos)).not.toBeNull();
    return lidos;
  }

  it('lists exactly the fields the decision reads — none missing, none dead', () => {
    expect([...camposLidos(completo)].sort()).toEqual([...CAMPOS_DO_PEDIDO].sort());
  });

  it('EQUAL: the projected pedido gives the same candidate and row as the whole document', () => {
    const projetado = Object.fromEntries(
      CAMPOS_DO_PEDIDO.filter((c) => c in completo).map((c) => [c, completo[c]]),
    );
    expect(candidatoAuditoria(projetado, IDS_ML)).toEqual(candidatoAuditoria(completo, IDS_ML));
    expect(auditPedidoPago(PATH, projetado, pagamentos)).toEqual(
      auditPedidoPago(PATH, completo, pagamentos),
    );
  });

  it('⚠️ NEAR-MISS: a projection one field short silently changes the answer', () => {
    // What the pin above exists to stop: drop `valorCobrado` and the flagged
    // pedido reads as covered, with nothing failing.
    const semValor = Object.fromEntries(
      CAMPOS_DO_PEDIDO.filter((c) => c !== 'valorCobrado').map((c) => [c, completo[c]]),
    );
    expect(auditPedidoPago(PATH, completo, pagamentos)).not.toBeNull();
    expect(auditPedidoPago(PATH, semValor, pagamentos)).toBeNull();
  });
});
