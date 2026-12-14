/**
 * The PURE half of `scripts/pedidos-a-despachar.ts` — the one-time catch-up of
 * the 2026-12-14 cutover: list the Shopee orders that still have to leave the
 * warehouse, and say which of them the ERP does not hold yet.
 *
 * No Firestore, no Shopee call, no clock: the classifier, the listing windows,
 * the outcome fold and the help text. The I/O lives in
 * `pedidosADespacharExecucao.ts`; the parts every channel shares (arguments,
 * the per-conta plan, the counts) live in `@delfrance/data/admin/cli`.
 *
 * ## "Needs dispatch" on Shopee
 *
 * An order whose `order_status` is one of {@link STATUS_A_DESPACHAR_SHOPEE}:
 *
 *  - `READY_TO_SHIP` — paid, the seller has not arranged the shipment yet;
 *  - `PROCESSED` — the shipment is arranged (label/tracking exists), the parcel
 *    has not been handed to the carrier;
 *  - `RETRY_SHIP` — the carrier's pickup failed and the seller must ship again.
 *    Included on purpose (a decision for review): the order is paid and still
 *    in the seller's hands, exactly what an operator ships on Monday.
 *
 * Everything else is OUT, by an exact, case-sensitive match on the wire value —
 * `UNPAID`/`PENDING` (not paid), `SHIPPED`/`TO_CONFIRM_RECEIVE`/`COMPLETED`
 * (already left), `IN_CANCEL`/`CANCELLED`/`TO_RETURN`. Nothing is trimmed or
 * case-folded: Shopee's statuses are upper-case enum strings, and a value that
 * is not one of the three verbatim is a value nobody can ship on its strength.
 */
import {
  DIAS_MAXIMO_DESPACHO,
  DIAS_PADRAO_DESPACHO,
  type DecisaoDespacho,
  type DesfechoAplicacao,
} from '@delfrance/data/admin/cli';
import { SHOPEE_ORDER_LIST_MAX_WINDOW_SECONDS } from '@delfrance/integrations-shopee';

import type { ResultadoImportacaoPedidoShopee } from './importarPedido';
import { SHOPEE_ORDER_STATUS } from './orderStatusMaps';

/** The three `order_status` values an operator still has to ship. */
export const STATUS_A_DESPACHAR_SHOPEE: ReadonlySet<string> = new Set([
  SHOPEE_ORDER_STATUS.readyToShip,
  SHOPEE_ORDER_STATUS.processed,
  SHOPEE_ORDER_STATUS.retryShip,
]);

/** The counted reason of an order whose status Shopee did not tell us. */
export const MOTIVO_STATUS_DESCONHECIDO_SHOPEE = 'status-desconhecido';

/**
 * ONE order's verdict, from its `order_status` VERBATIM.
 *
 * `null` (or blank) is an order whose status neither `get_order_list` nor
 * `get_order_detail` answered — counted under
 * {@link MOTIVO_STATUS_DESCONHECIDO_SHOPEE}, never guessed into the plan.
 */
export function classificarPedidoShopee(orderStatus: string | null): DecisaoDespacho {
  if (orderStatus == null || orderStatus === '') {
    return { despachar: false, motivo: MOTIVO_STATUS_DESCONHECIDO_SHOPEE };
  }
  if (STATUS_A_DESPACHAR_SHOPEE.has(orderStatus)) return { despachar: true };
  return { despachar: false, motivo: `status-${orderStatus.toLowerCase()}` };
}

/** One `get_order_list` window, in Unix SECONDS (the wire unit). */
export interface JanelaShopee {
  readonly timeFromS: number;
  readonly timeToS: number;
}

const SEGUNDOS_POR_DIA = 24 * 60 * 60;

/**
 * The `create_time` windows covering `[agora − dias, agora]`, NEWEST first.
 *
 * Shopee refuses a window wider than {@link SHOPEE_ORDER_LIST_MAX_WINDOW_SECONDS}
 * (15 days) with `order.order_list_invalid_time`, so a longer reach is split.
 * Both ends are whole seconds: `agora` is floored ONCE and every other bound is
 * derived from it by whole days, so no window is ever wider than the bound.
 * Consecutive windows SHARE their boundary second (the older one's `timeToS` is
 * the newer one's `timeFromS`) — an order created in that second may come back
 * twice, and the plan dedupes it by `order_sn`; a gap would lose it silently.
 */
export function janelasDeCriacaoShopee(agoraMs: number, dias: number): JanelaShopee[] {
  if (!Number.isInteger(dias) || dias < 1 || dias > DIAS_MAXIMO_DESPACHO) {
    throw new RangeError(
      `dias deve ser um inteiro de 1 a ${String(DIAS_MAXIMO_DESPACHO)} (recebido: ${String(dias)}).`,
    );
  }
  const ateS = Math.floor(agoraMs / 1000);
  const inicioS = ateS - dias * SEGUNDOS_POR_DIA;
  const janelas: JanelaShopee[] = [];
  let timeToS = ateS;
  while (timeToS > inicioS) {
    const timeFromS = Math.max(inicioS, timeToS - SHOPEE_ORDER_LIST_MAX_WINDOW_SECONDS);
    janelas.push({ timeFromS, timeToS });
    timeToS = timeFromS;
  }
  return janelas;
}

/**
 * The importer's answer folded onto the shared outcome — the SAME fold the
 * `importar-pedido` route's `statusDaImportacao` makes: a pedido write that came
 * out unchanged still counts as `atualizado` when the import wrote a pagamento
 * or the shipment block.
 */
export function desfechoDaImportacaoShopee(
  resultado: Pick<ResultadoImportacaoPedidoShopee, 'acao' | 'pagamentosGravados' | 'acaoFrete'>,
): DesfechoAplicacao {
  if (resultado.acao === 'criado') return 'criado';
  if (resultado.acao === 'ignorado-inexistente') return 'ignorado';
  if (
    resultado.acao === 'atualizado' ||
    resultado.pagamentosGravados > 0 ||
    resultado.acaoFrete === 'atualizado'
  ) {
    return 'atualizado';
  }
  if (resultado.acao === 'ignorado-obsoleto') return 'ignorado';
  return 'sem-mudanca';
}

/** The definition printed by `--help` and repeated in the runbook. */
export const DEFINICAO_DESPACHO_SHOPEE =
  'A despachar = pedido Shopee CRIADO nos últimos --dias dias (padrão ' +
  `${String(DIAS_PADRAO_DESPACHO)}, máximo ${String(DIAS_MAXIMO_DESPACHO)}) cujo order_status é ` +
  'READY_TO_SHIP (pago, envio não organizado), PROCESSED (envio organizado, ainda não ' +
  'entregue à transportadora) ou RETRY_SHIP (a coleta falhou, enviar de novo).';

export const USO_PEDIDOS_A_DESPACHAR_SHOPEE = [
  'Pedidos Shopee a despachar — lista na Shopee, importa/atualiza no ERP.',
  '',
  DEFINICAO_DESPACHO_SHOPEE,
  '',
  'Uso:',
  '  pnpm --filter @delfrance/shopee-app pedidos:a-despachar --project <project-id>',
  '  pnpm --filter @delfrance/shopee-app pedidos:a-despachar --project <project-id> --conta <integracao-id> --dias 20',
  '  pnpm --filter @delfrance/shopee-app pedidos:a-despachar --project <project-id> --apply',
  '',
  'Flags:',
  '  --project <id>   OBRIGATÓRIO; precisa ser o project_id da service account.',
  '  --conta <id>     só esta integração (repetível). Padrão: todas as contas Shopee ativas.',
  `  --dias <n>       quantos dias para trás listar (1–${String(DIAS_MAXIMO_DESPACHO)}, padrão ${String(DIAS_PADRAO_DESPACHO)}).`,
  '  --apply          grava pelo importador do canal. Sem ela: DRY-RUN, não grava nada.',
  '  --help, -h       esta ajuda.',
  '',
  'Ambiente (no SHELL — o dotenv não sobrescreve variáveis já definidas):',
  '  FIREBASE_SERVICE_ACCOUNT_PATH   a service account do projeto de destino.',
  '  SHOPEE_PARTNER_ID / SHOPEE_PARTNER_KEY   o app Shopee de PRODUÇÃO.',
  "  SHOPEE_SANDBOX=0                 produção (só '1' liga o sandbox).",
  '  SHOPEE_EGRESS_PROXY_URL         http://localhost:3128 pelo túnel IAP (apps/shopee/EGRESS.md).',
  '',
  'Runbook: apps/shopee/scripts/pedidos-a-despachar.README.md',
].join('\n');
