import {
  ESTADO_FRETE,
  ESTADO_PEDIDO,
  pedidoMeta,
  toOuterRef,
  type NfeDesvinculada,
} from '@delfrance/schemas';

/**
 * "Desvincular NF-e" — the copy pedido an NF-e is moved onto.
 *
 * A pedido has ONE nfev4 slot per emission mode, so a note that has to be
 * replaced (cancelled, or kept valid at SEFAZ and returned through a
 * devolução) cannot leave room for a new one while it sits there. apps/nfe
 * therefore MOVES it, in one transaction, onto a new `cancelado` pedido built
 * here: the original's slot empties and it can be re-emitted with a new
 * número, while the old note stays retained, printable and cancellable on the
 * copy. The orchestrator is `apps/nfe/lib/nfe/orchestrator/desvincular.ts`.
 *
 * The copy KEEPS the business content the moved XML describes — cliente,
 * operação, endereços, itens, valores, `infCpl`, vendedor, the integração —
 * because a devolução integral made from it later reads exactly those
 * (`buildDevolucaoIntegralSeed`), and the cancelamento's legacy filial
 * fallback resolves through the integração. It must be inert everywhere
 * else, so it drops what the rest of the system keys on:
 *
 *  - every server-owned field (stock markers, the marketplace watermark, the
 *    dispute overlay, the desvincular links) — the stock sync then sees a
 *    `cancelado` pedido with nothing applied and moves nothing;
 *  - `marketplace` / `capturaComprador` — the importers' diaries of an order
 *    this copy is not;
 *  - the relational links (`entradas/saidasRelacionadas`, `itensDevolvidos`)
 *    and the NF-e inputs of a FUTURE note (`chNFeReferenciadas`,
 *    `chNFePagamentoAntecipado`) — the copy never emits one;
 *  - the print and error state, and each line's marketplace identity
 *    (`ensureUniqueId`);
 *  - the freight IDENTITY ({@link FRETE_IDENTIDADE_KEYS}): the label, tracking
 *    code and shipment ids the Melhor Envio webhook and poll look pedidos up
 *    by, and `externalOptionIntegracao`, whose absence makes the Mercado Livre
 *    invoice upload skip the copy. The freight MONEY and dates stay — they are
 *    part of the sale the note describes.
 *
 * And it SETS `bloquearEmissaoNFe: true`. Its slot holds the moved note, and an
 * emission from the copy would regenerate a `rejeitada`/`error` note under the
 * same número with the copy's data — a second invoice for one sale. The
 * `cancelado` estado already blocks a saída's emission; the flag keeps that
 * true if the estado is ever edited.
 */
export const DESVINCULO_COPIA_STRIP_KEYS = [
  'numero',
  'estado',
  'foiImpresso',
  'dtImpressao',
  'timestamp',
  'ultimaModificacao',
  'dataFinalExpedicao',
  'error',
  'marketplace',
  'capturaComprador',
  'chNFeReferenciadas',
  'chNFePagamentoAntecipado',
  'itensDevolvidos',
  'entradasRelacionadas',
  'saidasRelacionadas',
  'bloquearEmissaoNFe',
  ...(pedidoMeta.serverOwnedFields ?? []),
] as const;

/**
 * The `freteInicial` keys that IDENTIFY the origin's shipment to a carrier or
 * marketplace — dropped from the copy so nothing that looks a pedido up by
 * them (the Melhor Envio webhook by `printLabelId`, its tracking poll, the
 * Mercado Livre shipment sync) can ever land on it.
 */
export const FRETE_IDENTIDADE_KEYS = [
  'externalId',
  'printLabelId',
  'codRastreio',
  'externalOptionId',
  'externalOptionData',
  'externalOptionIntegracao',
  'externalOptionSelectionDate',
] as const;

/** Per-line keys the copy must not inherit: the marketplace line identity. */
const ITEM_STRIP_KEYS = ['ensureUniqueId'] as const;

function itensDaCopia(itens: unknown): unknown {
  if (itens == null || typeof itens !== 'object' || Array.isArray(itens)) return itens;
  const out: Record<string, unknown> = {};
  for (const [produtoUid, lista] of Object.entries(itens as Record<string, unknown>)) {
    out[produtoUid] = Array.isArray(lista)
      ? lista.map((item) => {
          if (item == null || typeof item !== 'object') return item;
          const copia: Record<string, unknown> = { ...(item as Record<string, unknown>) };
          for (const key of ITEM_STRIP_KEYS) delete copia[key];
          return copia;
        })
      : lista;
  }
  return out;
}

function freteDaCopia(freteInicial: unknown): unknown {
  if (freteInicial == null || typeof freteInicial !== 'object') return freteInicial;
  const frete: Record<string, unknown> = { ...(freteInicial as Record<string, unknown>) };
  for (const key of FRETE_IDENTIDADE_KEYS) delete frete[key];
  frete.estado = ESTADO_FRETE.cancelado;
  return frete;
}

/**
 * The copy pedido's document, built from the ORIGINAL as read inside the
 * move's transaction. Raw in, raw out: the caller validates it tolerantly
 * (`pedidoCollection.parseRead`), so a legacy original the schema cannot parse
 * is still copied rather than blocking the move. Pure.
 */
export function buildPedidoDesvinculoSeed(
  original: Record<string, unknown>,
  args: { numero: string; originalId: string; agoraUs: number },
): Record<string, unknown> {
  const copia: Record<string, unknown> = { ...original };
  for (const key of DESVINCULO_COPIA_STRIP_KEYS) delete copia[key];
  return {
    ...copia,
    itens: itensDaCopia(original.itens),
    freteInicial: freteDaCopia(original.freteInicial),
    numero: args.numero,
    estado: ESTADO_PEDIDO.cancelado,
    bloquearEmissaoNFe: true,
    nfeDesvinculadaDe: toOuterRef(`pedidos/${args.originalId}`),
    timestamp: args.agoraUs,
    ultimaModificacao: args.agoraUs,
  };
}

/**
 * The ORIGINAL's `nfesDesvinculadas` after recording one more move: the stored
 * list (as read in the transaction) with `entrada` appended — or kept as is
 * when an entry for the same chave is already there, so a retried move never
 * records it twice. A stored value that is not a list starts a new one. Pure.
 */
export function registrarNfeDesvinculada(
  armazenado: unknown,
  entrada: NfeDesvinculada,
): NfeDesvinculada[] {
  const lista = Array.isArray(armazenado) ? (armazenado as NfeDesvinculada[]) : [];
  return lista.some((e) => e?.chave === entrada.chave) ? lista : [...lista, entrada];
}
