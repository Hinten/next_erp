import { describe, expect, it } from 'vitest';
import {
  ESTADO_PEDIDO,
  FORMA_PAGAMENTO,
  MODO_LINK_PAGAMENTO,
  STATUS_LINK_PAGAMENTO,
  STATUS_PAGAMENTO,
  type EstadoPedido,
} from '@delfrance/schemas';

import {
  CARENCIA_LINK_EXPIRADO_MS,
  MOTIVO_MANTER_LINK_EXPIRADO,
  PRAZO_LINK_SEM_EXPIRACAO_MS,
  decidirLiberacaoPorLinksExpirados,
  verificarEmParaPrazos,
  type EntradaLinkExpirado,
} from './expiracao';

const AGORA = Date.UTC(2026, 11, 20, 3, 0, 0);
const DIA = 86_400_000;
/** A deadline whose grace ended exactly 1 ms ago: lapsed. */
const EXPIROU = AGORA - CARENCIA_LINK_EXPIRADO_MS - 1;

/** An individual link of R$ 1,00, still `aberto` in storage, lapsed by the clock. */
function link(id: string, sobra: Record<string, unknown> = {}) {
  return {
    id,
    data: {
      modo: MODO_LINK_PAGAMENTO.individual,
      status: STATUS_LINK_PAGAMENTO.aberto,
      valorCobrado: 1,
      quantidadeMaxima: 1,
      dataExpiracao: EXPIROU,
      dataCriacao: EXPIROU - 3 * DIA,
      ...sobra,
    },
  };
}

function pagamento(id: string, sobra: Record<string, unknown> = {}) {
  return {
    id,
    data: {
      valor: 1,
      status_pagamento: STATUS_PAGAMENTO.aprovado,
      forma_de_pagamento: FORMA_PAGAMENTO.pix,
      linkPagamentoId: 'l1',
      ...sobra,
    },
  };
}

/** An unpaid R$ 1,00 saída waiting on one lapsed link: the release case. */
function entrada(sobra: Partial<EntradaLinkExpirado> = {}): EntradaLinkExpirado {
  return {
    estado: ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento,
    pedido: { ehSaida: true, valorCobrado: 1, itensDevolvidos: null },
    links: [link('l1')],
    pagamentos: [],
    canalMarketplace: false,
    pagamentosTravadosPorNFe: false,
    agoraMs: AGORA,
    ...sobra,
  };
}

const LIBERAR = { kind: 'liberar' };
const manter = (motivo: string) => ({ kind: 'manter', motivo });

describe('decidirLiberacaoPorLinksExpirados — the grace boundary', () => {
  it('releases 1 ms after deadline + grace, and waits AT deadline + grace', () => {
    expect(decidirLiberacaoPorLinksExpirados(entrada())).toEqual(LIBERAR);

    // Near-miss: the grace ends exactly now — still payable, so it waits 1 ms more.
    const noLimite = AGORA - CARENCIA_LINK_EXPIRADO_MS;
    expect(
      decidirLiberacaoPorLinksExpirados(
        entrada({ links: [link('l1', { dataExpiracao: noLimite })] }),
      ),
    ).toEqual({ kind: 'aguardar', ateMs: AGORA + 1 });
  });

  it('a link expired inside the grace is not released yet', () => {
    const expiradoHaUmMinuto = AGORA - 60_000;
    expect(
      decidirLiberacaoPorLinksExpirados(
        entrada({ links: [link('l1', { dataExpiracao: expiradoHaUmMinuto })] }),
      ),
    ).toEqual({ kind: 'aguardar', ateMs: expiradoHaUmMinuto + CARENCIA_LINK_EXPIRADO_MS + 1 });
  });

  it('waits for the LATEST still-payable link, ignoring the lapsed one', () => {
    const futuro = AGORA + 2 * DIA;
    const maisFuturo = AGORA + 5 * DIA;
    expect(
      decidirLiberacaoPorLinksExpirados(
        entrada({
          links: [
            link('l1'),
            link('l2', { dataExpiracao: futuro }),
            link('l3', { dataExpiracao: maisFuturo }),
          ],
        }),
      ),
    ).toEqual({ kind: 'aguardar', ateMs: maisFuturo + CARENCIA_LINK_EXPIRADO_MS + 1 });
  });

  it('verificarEmParaPrazos is the first instant the decision stops waiting', () => {
    const prazo = AGORA + DIA;
    const em = verificarEmParaPrazos([prazo - DIA, prazo]);
    expect(em).toBe(prazo + CARENCIA_LINK_EXPIRADO_MS + 1);
    const links = [link('l1', { dataExpiracao: prazo })];
    expect(decidirLiberacaoPorLinksExpirados(entrada({ links, agoraMs: em }))).toEqual(LIBERAR);
    expect(decidirLiberacaoPorLinksExpirados(entrada({ links, agoraMs: em - 1 })).kind).toBe(
      'aguardar',
    );
  });
});

describe('decidirLiberacaoPorLinksExpirados — closed links', () => {
  it('a cancelled or concluded link counts as lapsed even before its date', () => {
    const futuro = AGORA + 10 * DIA;
    for (const status of [STATUS_LINK_PAGAMENTO.cancelado, STATUS_LINK_PAGAMENTO.concluido]) {
      expect(
        decidirLiberacaoPorLinksExpirados(
          entrada({ links: [link('l1', { status, dataExpiracao: futuro })] }),
        ),
      ).toEqual(LIBERAR);
    }
    // Near-miss: the same future date on an OPEN link waits.
    expect(
      decidirLiberacaoPorLinksExpirados(entrada({ links: [link('l1', { dataExpiracao: futuro })] }))
        .kind,
    ).toBe('aguardar');
  });

  it('releases the VEN-000033 shape: link concluded after a payment that was then refunded', () => {
    const futuro = AGORA + 2 * DIA;
    const decisao = decidirLiberacaoPorLinksExpirados(
      entrada({
        links: [link('l1', { status: STATUS_LINK_PAGAMENTO.concluido, dataExpiracao: futuro })],
        pagamentos: [pagamento('p1', { status_pagamento: STATUS_PAGAMENTO.estornado })],
      }),
    );
    expect(decisao).toEqual(LIBERAR);
  });
});

describe('decidirLiberacaoPorLinksExpirados — money keeps the sale', () => {
  it('one approved centavo keeps it; a refused/cancelled/refunded payment does not', () => {
    expect(
      decidirLiberacaoPorLinksExpirados(
        entrada({ pagamentos: [pagamento('p1', { valor: 0.01 })] }),
      ),
    ).toEqual(manter(MOTIVO_MANTER_LINK_EXPIRADO.pago));
    for (const status of [
      STATUS_PAGAMENTO.recusado,
      STATUS_PAGAMENTO.cancelado,
      STATUS_PAGAMENTO.estornado,
      STATUS_PAGAMENTO.estornado_totalmente,
      STATUS_PAGAMENTO.devolvido,
    ]) {
      expect(
        decidirLiberacaoPorLinksExpirados(
          entrada({ pagamentos: [pagamento('p1', { status_pagamento: status })] }),
        ),
      ).toEqual(LIBERAR);
    }
  });

  it('a pagamento with NO status is the canonical "paid" and keeps the sale', () => {
    expect(
      decidirLiberacaoPorLinksExpirados(
        entrada({ pagamentos: [pagamento('p1', { status_pagamento: null })] }),
      ),
    ).toEqual(manter(MOTIVO_MANTER_LINK_EXPIRADO.pago));
  });

  it('a payment that may still be approved keeps the sale', () => {
    for (const status of [
      STATUS_PAGAMENTO.pendente,
      STATUS_PAGAMENTO.em_revisao,
      STATUS_PAGAMENTO.em_processo_aprovacao,
    ]) {
      expect(
        decidirLiberacaoPorLinksExpirados(
          entrada({ pagamentos: [pagamento('p1', { status_pagamento: status })] }),
        ),
      ).toEqual(manter(MOTIVO_MANTER_LINK_EXPIRADO.emTransito));
    }
  });

  it('a troca credit counts as paid; without it the same pedido is released', () => {
    const comDevolucao = {
      ehSaida: true,
      valorCobrado: 100,
      itensDevolvidos: { o1: { p1: [{ precoDeVenda: 30, descontoUnitario: 0, quantidade: 1 }] } },
    };
    expect(decidirLiberacaoPorLinksExpirados(entrada({ pedido: comDevolucao }))).toEqual(
      manter(MOTIVO_MANTER_LINK_EXPIRADO.pago),
    );
    expect(
      decidirLiberacaoPorLinksExpirados(
        entrada({ pedido: { ...comDevolucao, itensDevolvidos: null } }),
      ),
    ).toEqual(LIBERAR);
  });
});

describe('decidirLiberacaoPorLinksExpirados — not ours to touch', () => {
  it('only acts on aguardandoConfirmacaoDePagamento', () => {
    const outros: EstadoPedido[] = [
      ESTADO_PEDIDO.iniciado,
      ESTADO_PEDIDO.pago,
      ESTADO_PEDIDO.pagamentoNaoRealizado,
      ESTADO_PEDIDO.cancelado,
    ];
    for (const estado of outros) {
      expect(decidirLiberacaoPorLinksExpirados(entrada({ estado }))).toEqual(
        manter(MOTIVO_MANTER_LINK_EXPIRADO.estado),
      );
    }
  });

  it('a pedido with no link is not a link order', () => {
    expect(decidirLiberacaoPorLinksExpirados(entrada({ links: [] }))).toEqual(
      manter(MOTIVO_MANTER_LINK_EXPIRADO.semLinks),
    );
  });

  it('a marketplace channel or an NF-e lock keeps it', () => {
    expect(decidirLiberacaoPorLinksExpirados(entrada({ canalMarketplace: true }))).toEqual(
      manter(MOTIVO_MANTER_LINK_EXPIRADO.canal),
    );
    expect(decidirLiberacaoPorLinksExpirados(entrada({ pagamentosTravadosPorNFe: true }))).toEqual(
      manter(MOTIVO_MANTER_LINK_EXPIRADO.nfe),
    );
  });
});

describe('decidirLiberacaoPorLinksExpirados — legacy links', () => {
  /** A legacy-app link: no `modo`, no `status`. */
  function legado(sobra: Record<string, unknown> = {}) {
    return { id: 'legado', data: { valorCobrado: 1, ...sobra } };
  }

  it('honours a legacy link’s own deadline', () => {
    const futuro = AGORA + DIA;
    expect(
      decidirLiberacaoPorLinksExpirados(entrada({ links: [legado({ dataExpiracao: futuro })] }))
        .kind,
    ).toBe('aguardar');
    expect(
      decidirLiberacaoPorLinksExpirados(entrada({ links: [legado({ dataExpiracao: EXPIROU })] })),
    ).toEqual(LIBERAR);
  });

  it('with no expiry, falls back to creation + 30 days', () => {
    const criadoNoLimite = AGORA - PRAZO_LINK_SEM_EXPIRACAO_MS - CARENCIA_LINK_EXPIRADO_MS;
    expect(
      decidirLiberacaoPorLinksExpirados(
        entrada({ links: [legado({ dataCriacao: criadoNoLimite })] }),
      ).kind,
    ).toBe('aguardar');
    expect(
      decidirLiberacaoPorLinksExpirados(
        entrada({ links: [legado({ dataCriacao: criadoNoLimite - 1 })] }),
      ),
    ).toEqual(LIBERAR);
  });

  it('a link with no date at all counts as lapsed (very old orders are released)', () => {
    expect(decidirLiberacaoPorLinksExpirados(entrada({ links: [legado()] }))).toEqual(LIBERAR);
  });
});
