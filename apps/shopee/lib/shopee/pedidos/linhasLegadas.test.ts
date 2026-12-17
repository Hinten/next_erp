import { describe, expect, it } from 'vitest';
import type { ItemDoPedido } from '@delfrance/schemas';

import {
  adotarLinhaLegada,
  linhaLegadaCorrespondente,
  mktplaceIdLegadoShopee,
} from './linhasLegadas';
import { makeItemEnsureUniqueId } from './orderIds';

const ORDER_SN = '261210GA8ANCCQ';

/** A line as the Flutter importer stored it: no `ensureUniqueId`, `order_item_id` as `mktplaceId`. */
function legada(patch: Partial<ItemDoPedido> = {}): ItemDoPedido {
  return {
    produtoUid: 'prod-legado',
    ordem: 0,
    ensureUniqueId: null,
    mktplaceId: '846056136',
    sku: 'SKU-1',
    gtin: null,
    nomeDeVenda: 'Camiseta Preta M',
    precoDeVenda: 56.94,
    descontoUnitario: 0,
    quantidade: 1,
    custo: 7,
    timestamp: 1_765_000_000_000,
    imposto: null,
    dfeReferenciado: null,
    ajusteRtc: null,
    ...patch,
  };
}

/** The same line as this channel maps it today. */
function recebida(patch: Partial<ItemDoPedido> = {}): ItemDoPedido {
  return {
    ...legada(),
    produtoUid: null,
    ensureUniqueId: makeItemEnsureUniqueId(ORDER_SN, '12984093', 0),
    mktplaceId: '12984093',
    custo: null,
    timestamp: 1_789_000_000_000_000,
    ...patch,
  };
}

describe('mktplaceIdLegadoShopee', () => {
  it('é o order_item_id em decimal — a grafia do importador legado', () => {
    expect(mktplaceIdLegadoShopee({ order_item_id: 846056136 })).toBe('846056136');
  });

  it('sem order_item_id é null, nunca a string "null"', () => {
    expect(mktplaceIdLegadoShopee({ order_item_id: null })).toBeNull();
  });
});

describe('linhaLegadaCorrespondente — o que é a MESMA linha', () => {
  it('mesma ordem e mesmo order_item_id ⇒ é ela', () => {
    const armazenada = legada();
    expect(linhaLegadaCorrespondente([armazenada], recebida(), '846056136', new Set())).toBe(
      armazenada,
    );
  });

  it('dois nulls são iguais — o legado não tinha order_item_id e a Shopee ainda não manda', () => {
    const armazenada = legada({ mktplaceId: null });
    expect(linhaLegadaCorrespondente([armazenada], recebida(), null, new Set())).toBe(armazenada);
  });

  it('acha a linha certa entre várias, pela ordem', () => {
    const zero = legada({ ordem: 0, mktplaceId: '111' });
    const um = legada({ ordem: 1, mktplaceId: '222' });
    expect(linhaLegadaCorrespondente([zero, um], recebida({ ordem: 1 }), '222', new Set())).toBe(
      um,
    );
  });
});

describe('linhaLegadaCorrespondente — NEAR-MISSES que têm de continuar distintos', () => {
  it('⚠️ ordem diferente ⇒ não é ela', () => {
    expect(
      linhaLegadaCorrespondente([legada({ ordem: 1 })], recebida(), '846056136', new Set()),
    ).toBeNull();
  });

  it('⚠️ order_item_id diferente na mesma ordem ⇒ não é ela', () => {
    expect(
      linhaLegadaCorrespondente(
        [legada({ mktplaceId: '999' })],
        recebida(),
        '846056136',
        new Set(),
      ),
    ).toBeNull();
  });

  it('⚠️ armazenado SEM mktplaceId contra um order_item_id conhecido ⇒ não é ela (linha de operador)', () => {
    // apps/web writes every line with no ensureUniqueId and no mktplaceId; a
    // position-only fallback would adopt an operator's line as Shopee's.
    expect(
      linhaLegadaCorrespondente([legada({ mktplaceId: null })], recebida(), '846056136', new Set()),
    ).toBeNull();
  });

  it('⚠️ armazenado COM mktplaceId contra um payload sem order_item_id ⇒ não é ela', () => {
    expect(linhaLegadaCorrespondente([legada()], recebida(), null, new Set())).toBeNull();
  });

  it('⚠️ uma linha que JÁ tem ensureUniqueId nunca é adotada, qualquer que seja o valor', () => {
    const comId = legada({ ensureUniqueId: 'outro-id' });
    expect(linhaLegadaCorrespondente([comId], recebida(), '846056136', new Set())).toBeNull();
  });

  it('⚠️ uma linha já adotada nesta passada não é adotada de novo', () => {
    const armazenada = legada();
    expect(
      linhaLegadaCorrespondente([armazenada], recebida(), '846056136', new Set([armazenada])),
    ).toBeNull();
  });
});

describe('adotarLinhaLegada', () => {
  it('toma só a identidade nova — produto, custo, imposto, carimbo e dinheiro ficam os legados', () => {
    const armazenada = legada({ imposto: { origem: '0' } as ItemDoPedido['imposto'] });
    const nova = recebida({ precoDeVenda: 40, descontoUnitario: 3 });
    const adotada = adotarLinhaLegada(armazenada, nova);

    expect(adotada).toEqual({
      ...armazenada,
      ensureUniqueId: nova.ensureUniqueId,
      mktplaceId: '12984093',
    });
    // The caller refreshes the Shopee-owned fields afterwards; adoption itself
    // changes nothing but the identity.
    expect(adotada.precoDeVenda).toBe(56.94);
    expect(armazenada.ensureUniqueId).toBeNull();
  });
});
