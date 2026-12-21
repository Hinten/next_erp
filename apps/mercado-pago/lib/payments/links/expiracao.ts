import { centavosDeReais } from '@delfrance/core/money';
import {
  ESTADO_PEDIDO,
  SITUACAO_LINK_PAGAMENTO,
  STATUS_LINK_PAGAMENTO,
  STATUS_PAGAMENTO_EM_TRANSITO,
  coberturaDoPedido,
  resumirLinksPagamento,
  type EstadoPedido,
  type LinkPagamentoResumo,
} from '@delfrance/schemas';

import { linhaDeCobertura } from './elegibilidade';
import { comoRegistro } from './leitura';

/*
 * The expired-link release (owner decision, 2026-12-17): a pedido that the FIRST
 * payment link moved to `aguardandoConfirmacaoDePagamento` holds a stock
 * reservation, and nothing else ever moves it out — link expiry is derived for
 * display only, a link cancel leaves the pedido alone, and the payment reconcile
 * (`nextPedidoEstado`) only produces `pago` / `aguardando`. Left alone, an unpaid
 * link order reserves its stock for ever.
 *
 * So once every link has lapsed — plus {@link CARENCIA_LINK_EXPIRADO_MS}, for a
 * Pix approved at the last second whose notification is still in flight — with
 * NOTHING paid and NOTHING in flight, the pedido moves to `pagamentoNaoRealizado`,
 * the legacy app's answer (`.old/.../mercado_pago/lib/src/tasks.dart:284`):
 *
 *  - it sits outside `ESTADOS_PEDIDO_RESERVA`, so `onPedidoEstoqueSync` releases
 *    the reservation on the estado write alone;
 *  - a new link may still be generated from it (`PODE_GERAR_LINK_PAGAMENTO`);
 *  - it is in `AUTO_ESTADO_SOURCES`, so a late approval still settles it to `pago`.
 *
 * Pure and total (the clock is an input): the scheduled task and the daily
 * backstop sweep both decide here, the sweep as a pre-filter on plain reads and
 * `liberarPedidoComLinksExpirados` again on its own transaction's reads.
 */

/** Grace after a link's deadline before its pedido may be released: 5 minutes. */
export const CARENCIA_LINK_EXPIRADO_MS = 5 * 60_000;

/**
 * The deadline assumed for a link with no readable `dataExpiracao`: its creation
 * plus 30 days — Mercado Pago's own upper bound on a Pix `date_of_expiration`, so
 * no payment can still be issued against it after that. Only legacy-corpus links
 * lack the date (the create flow always stores one).
 */
export const PRAZO_LINK_SEM_EXPIRACAO_MS = 30 * 24 * 60 * 60_000;

/** Why {@link decidirLiberacaoPorLinksExpirados} keeps the pedido where it is. */
export const MOTIVO_MANTER_LINK_EXPIRADO = {
  /** Not `aguardandoConfirmacaoDePagamento`: someone or something already moved it. */
  estado: 'estado',
  /** No payment link at all: not a link order, never ours to touch. */
  semLinks: 'semLinks',
  /** Money already counts toward the pedido (a payment or a troca credit): a live sale. */
  pago: 'pago',
  /** A pagamento may still be approved (pending / in review / in approval). */
  emTransito: 'emTransito',
  /** The pedido belongs to a marketplace channel, which owns its estado. */
  canal: 'canal',
  /** The pedido's newest NF-e locks its pagamentos. */
  nfe: 'nfe',
} as const;
export type MotivoManterLinkExpirado =
  (typeof MOTIVO_MANTER_LINK_EXPIRADO)[keyof typeof MOTIVO_MANTER_LINK_EXPIRADO];

export type DecisaoLinkExpirado =
  /** Every link lapsed, nothing paid, nothing in flight: release the pedido. */
  | { kind: 'liberar' }
  /** A link can still be paid; it stops being payable (grace included) at `ateMs`. */
  | { kind: 'aguardar'; ateMs: number }
  | { kind: 'manter'; motivo: MotivoManterLinkExpirado };

/** Everything the decision reads — every row RAW, as a snapshot hands it back. */
export interface EntradaLinkExpirado {
  /** The stored estado, already parsed (an unreadable one is the caller's `manter`). */
  estado: EstadoPedido;
  pedido: {
    ehSaida: boolean | null | undefined;
    valorCobrado: unknown;
    itensDevolvidos?: unknown;
  };
  /** Every link of the pedido — cancelled, concluded and legacy included. */
  links: ReadonlyArray<{ id: string; data: unknown }>;
  /** Every pagamento of the pedido (the whole subcollection). */
  pagamentos: ReadonlyArray<{ id: string; data: unknown }>;
  /** `canalDecideOEstado(...)`; the sweep's pre-filter passes `false` (the tx re-decides). */
  canalMarketplace: boolean;
  /** `nfeMaisRecenteTravaPagamentos(...)`; the pre-filter passes `false` (the tx re-decides). */
  pagamentosTravadosPorNFe: boolean;
  agoraMs: number;
}

/**
 * The last instant at which this link could still take a payment, or `null` when
 * it never can again: a link that reached its quota, or one whose stored status is
 * terminal (`cancelado` / `concluido`), is closed whatever its date says.
 *
 * Otherwise it is the stored `dataExpiracao`, falling back to creation +
 * {@link PRAZO_LINK_SEM_EXPIRACAO_MS}. A link with NEITHER date (a legacy doc read
 * with nothing usable) has no instant at all and counts as lapsed — that is what
 * lets the daily sweep clear very old link orders.
 *
 * Legacy links (`situacao === legado`) go through the same date rule: their
 * payments cannot be attributed, but Mercado Pago still honours their deadline.
 */
function prazoDoLink(resumo: LinkPagamentoResumo): number | null {
  if (resumo.situacao === SITUACAO_LINK_PAGAMENTO.pago) return null;
  if (
    resumo.status === STATUS_LINK_PAGAMENTO.cancelado ||
    resumo.status === STATUS_LINK_PAGAMENTO.concluido
  ) {
    return null;
  }
  if (resumo.dataExpiracaoMs !== null) return resumo.dataExpiracaoMs;
  if (resumo.dataCriacaoMs !== null) return resumo.dataCriacaoMs + PRAZO_LINK_SEM_EXPIRACAO_MS;
  return null;
}

/** Whether any pagamento of the pedido may still be approved. */
function algumPagamentoEmTransito(pagamentos: ReadonlyArray<{ data: unknown }>): boolean {
  return pagamentos.some((pagamento) => {
    const status = comoRegistro(pagamento.data).status_pagamento;
    return typeof status === 'number' && STATUS_PAGAMENTO_EM_TRANSITO.has(status);
  });
}

/**
 * Whether this pedido, whose links were created to collect its payment, should now
 * be released to `pagamentoNaoRealizado`. First match wins:
 *
 * 1. `estado` is not `aguardandoConfirmacaoDePagamento` → `manter/estado`.
 * 2. no link at all → `manter/semLinks`.
 * 3. a marketplace channel → `manter/canal`; an NF-e lock → `manter/nfe`.
 * 4. anything counts as paid (`coberturaDoPedido(...).valorQuitado > 0`, in
 *    centavos: a payment that pays, a pagamento with no status — the canonical
 *    "paid" — or a troca's devolução credit) → `manter/pago`. A partly paid pedido
 *    is a live sale, and the owner chose to leave it to the operator.
 * 5. a pagamento still `pendente` / `em_revisao` / `em_processo_aprovacao` →
 *    `manter/emTransito`.
 * 6. some link can still be paid: its deadline + {@link CARENCIA_LINK_EXPIRADO_MS}
 *    is `>= agoraMs` → `aguardar` until the LATEST such instant + 1 ms.
 * 7. otherwise → `liberar`.
 *
 * The payment checks come before the clock on purpose: a refusal for money is
 * final for this run, while `aguardar` invites a later look.
 */
export function decidirLiberacaoPorLinksExpirados(e: EntradaLinkExpirado): DecisaoLinkExpirado {
  if (e.estado !== ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento) {
    return { kind: 'manter', motivo: MOTIVO_MANTER_LINK_EXPIRADO.estado };
  }
  if (e.links.length === 0) {
    return { kind: 'manter', motivo: MOTIVO_MANTER_LINK_EXPIRADO.semLinks };
  }
  if (e.canalMarketplace) return { kind: 'manter', motivo: MOTIVO_MANTER_LINK_EXPIRADO.canal };
  if (e.pagamentosTravadosPorNFe) {
    return { kind: 'manter', motivo: MOTIVO_MANTER_LINK_EXPIRADO.nfe };
  }

  const { valorQuitado } = coberturaDoPedido(
    {
      valorCobrado: typeof e.pedido.valorCobrado === 'number' ? e.pedido.valorCobrado : null,
      ehSaida: e.pedido.ehSaida,
      itensDevolvidos: e.pedido.itensDevolvidos,
    },
    e.pagamentos.map((pagamento) => linhaDeCobertura(pagamento.data)),
  );
  if (centavosDeReais(valorQuitado) > 0) {
    return { kind: 'manter', motivo: MOTIVO_MANTER_LINK_EXPIRADO.pago };
  }
  if (algumPagamentoEmTransito(e.pagamentos)) {
    return { kind: 'manter', motivo: MOTIVO_MANTER_LINK_EXPIRADO.emTransito };
  }

  const resumos = resumirLinksPagamento({
    links: e.links,
    pagamentos: e.pagamentos,
    agoraMs: e.agoraMs,
  });
  let ultimoPagavel: number | null = null;
  for (const resumo of resumos) {
    const prazo = prazoDoLink(resumo);
    if (prazo === null) continue;
    const fimDaCarencia = prazo + CARENCIA_LINK_EXPIRADO_MS;
    if (fimDaCarencia >= e.agoraMs && (ultimoPagavel === null || fimDaCarencia > ultimoPagavel)) {
      ultimoPagavel = fimDaCarencia;
    }
  }
  if (ultimoPagavel !== null) return { kind: 'aguardar', ateMs: ultimoPagavel + 1 };
  return { kind: 'liberar' };
}

/**
 * When to look again for a batch of links just created: the latest deadline +
 * {@link CARENCIA_LINK_EXPIRADO_MS} + 1 ms — the first instant at which
 * {@link decidirLiberacaoPorLinksExpirados} can answer anything but `aguardar` for
 * them.
 */
export function verificarEmParaPrazos(prazosMs: ReadonlyArray<number>): number {
  return Math.max(...prazosMs) + CARENCIA_LINK_EXPIRADO_MS + 1;
}
