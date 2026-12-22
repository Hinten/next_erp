/**
 * "Auditar devolução no marketplace" — WHICH Mercado Livre orders a devolução is
 * about. Pure and total.
 *
 * One ERP sale may hold several ML orders (a pack), and the buyer may return them
 * one at a time, each as its own devolução. Auditing the whole sale for each one
 * showed the same total on every devolução, so the audit narrows to the orders of
 * the items actually returned.
 *
 * ⚠️ Narrowing must be PROVEN. Wrongly leaving an order out hides a charge; reading
 * the whole sale only repeats one, and the screen says so. So any doubt — a line that
 * matches nothing, an order whose lines cannot be read, the same listing or produto in
 * two orders of the sale (the devolução form lets the operator pick either line), a
 * devolução of several sales — answers the WHOLE SALE.
 */
import type { AlvoAuditoria } from '@delfrance/data/admin/auditoria-devolucao';
import {
  ESCOPO_AUDITORIA_DEVOLUCAO,
  linhasDevolvidas,
  type EscopoAuditoriaDevolucao,
  type LinhaDevolvida,
} from '@delfrance/schemas';
import type { MlClaim, MlClaimReturn } from '@delfrance/integrations-mercado-livre';

import { makeItemEnsureUniqueId } from '../pedidos/orderIds';
import type { LeituraMl } from './auditoria';

/** One ML order of the sale, from the `orderML` mirror. */
export interface PedidoMlEspelhado {
  readonly orderId: string;
  /** The mirror's `order_items`, raw. */
  readonly orderItems: unknown;
}

export interface EscopoDaDevolucao {
  readonly orderIds: string[];
  readonly escopo: EscopoAuditoriaDevolucao;
}

/** An order line of the sale: the import's line identity and the listing it sold. */
interface LinhaDoPedidoMl {
  readonly uid: string;
  readonly mktplaceId: string;
}

function registro(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

/**
 * The identities the import gave an order's lines (`mlOrderItemToItemDoPedido`): the
 * variation id when there is one, else the item id, plus the line's 0-based position.
 * `null` when ANY line cannot be read — the order might then hold the returned item.
 */
function linhasDoPedidoMl(pedido: PedidoMlEspelhado): LinhaDoPedidoMl[] | null {
  const { orderItems } = pedido;
  if (!Array.isArray(orderItems) || orderItems.length === 0) return null;
  const linhas: LinhaDoPedidoMl[] = [];
  for (const [index, bruta] of (orderItems as unknown[]).entries()) {
    const item = registro(registro(bruta)?.item);
    const id = item?.variation_id ?? item?.id;
    if ((typeof id !== 'string' && typeof id !== 'number') || id === '') return null;
    const mktplaceId = String(id);
    linhas.push({
      uid: makeItemEnsureUniqueId(Number(pedido.orderId), mktplaceId, index),
      mktplaceId,
    });
  }
  return linhas;
}

function somar(mapa: Map<string, Set<string>>, chave: string, orderId: string): void {
  const atual = mapa.get(chave);
  if (atual) atual.add(orderId);
  else mapa.set(chave, new Set([orderId]));
}

/** Stands for "an order of this sale the mirror does not hold". */
const PEDIDO_DESCONHECIDO = '?';

/** The orders the returned lines belong to, or `null` when that cannot be proven. */
function localizar(
  pedidos: readonly PedidoMlEspelhado[],
  devolvidas: readonly LinhaDevolvida[],
  vendidas: readonly LinhaDevolvida[],
): Set<string> | null {
  if (devolvidas.length === 0) return null;
  const porUid = new Map<string, { orderId: string; mktplaceId: string }>();
  const porAnuncio = new Map<string, Set<string>>();
  for (const pedido of pedidos) {
    const linhas = linhasDoPedidoMl(pedido);
    if (linhas === null) return null;
    for (const { uid, mktplaceId } of linhas) {
      porUid.set(uid, { orderId: pedido.orderId, mktplaceId });
      somar(porAnuncio, mktplaceId, pedido.orderId);
    }
  }
  const porProduto = new Map<string, Set<string>>();
  for (const { produtoUid, ensureUniqueId } of vendidas) {
    if (produtoUid === null || ensureUniqueId === null) continue;
    somar(porProduto, produtoUid, porUid.get(ensureUniqueId)?.orderId ?? PEDIDO_DESCONHECIDO);
  }

  const achados = new Set<string>();
  for (const linha of devolvidas) {
    // A line that HAS an identity and matches nothing is not placed: falling back to
    // its listing would ignore the mismatch.
    const mktplaceId =
      linha.ensureUniqueId === null
        ? linha.mktplaceId
        : (porUid.get(linha.ensureUniqueId)?.mktplaceId ?? null);
    if (mktplaceId === null) return null;
    const doAnuncio = porAnuncio.get(mktplaceId);
    if (doAnuncio?.size !== 1) return null;
    if (linha.produtoUid !== null && (porProduto.get(linha.produtoUid)?.size ?? 1) > 1) return null;
    for (const orderId of doAnuncio) achados.add(orderId);
  }
  return achados;
}

/**
 * The orders to audit for this devolução. `pedidos` only when the match really
 * NARROWED the sale: when the returned items span every order (or the sale has only
 * one), the amounts ARE the whole sale's, and the screen has to say so.
 */
export function escopoDaDevolucao(
  pedidos: readonly PedidoMlEspelhado[],
  alvo: Pick<AlvoAuditoria, 'entrada' | 'origem'>,
): EscopoDaDevolucao {
  const todos = pedidos.map((p) => p.orderId);
  const vendaInteira = { orderIds: todos, escopo: ESCOPO_AUDITORIA_DEVOLUCAO.venda };
  const vendas = alvo.entrada.saidasRelacionadas;
  if (!Array.isArray(vendas) || new Set(vendas).size !== 1) return vendaInteira;
  const achados = localizar(
    pedidos,
    linhasDevolvidas(alvo.entrada.itens),
    linhasDevolvidas(alvo.origem.itens),
  );
  if (achados === null || achados.size === todos.length) return vendaInteira;
  return {
    orderIds: todos.filter((id) => achados.has(id)),
    escopo: ESCOPO_AUDITORIA_DEVOLUCAO.pedidos,
  };
}

/**
 * Is this claim PROVABLY about another order of the sale? Its return answers first —
 * it lists the orders it covers. Without one that can be read in full, the claim's own
 * `resource` answers, unless ML returned the claim for one of OUR orders
 * (`achadaNoEscopo`). Anything else — a pack claim, an id the sale does not know — is
 * kept: an extra claim keeps the audit waiting, a missing one would reassure.
 */
export function claimDeOutroPedido(
  claim: Pick<MlClaim, 'resource' | 'resource_id'>,
  devolucao: LeituraMl<MlClaimReturn | null>,
  args: {
    noEscopo: ReadonlySet<string>;
    daVenda: ReadonlySet<string>;
    achadaNoEscopo: boolean;
  },
): boolean {
  const cobertos = devolucao.ok ? (devolucao.valor?.orders ?? []) : [];
  const ids = cobertos.map((o) => (o.order_id === null ? null : String(o.order_id)));
  if (ids.some((id) => id !== null && args.noEscopo.has(id))) return false;
  if (ids.length > 0 && ids.every((id) => id !== null && args.daVenda.has(id))) return true;
  if (args.achadaNoEscopo || claim.resource !== 'order') return false;
  const doClaim = String(claim.resource_id);
  return args.daVenda.has(doClaim) && !args.noEscopo.has(doClaim);
}
