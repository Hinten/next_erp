/**
 * The return label's codes on the pedido, so an operator holding a returned parcel
 * finds the sale: {@link agruparDevolucoesAmazon} (pure) and
 * {@link salvarCodigosDevolucaoAmazon} (the one writer).
 *
 * The codes live in `codigosDevolucao` of ONE incidente per pedido,
 * `pedidos/{id}/incidentes/amz-devolucao`, the field Mercado Livre and Shopee fill too:
 * the Pedidos and Entradas searches look it up whatever the channel.
 *
 * ## Tier 0 (root rule 7)
 *
 * The id is deterministic and the codes only ACCUMULATE: `create`, and on a document
 * that is already there `arrayUnion`. Two runs, a retry or an operator's edit cannot
 * lose a code or anything else of the incidente. A run that brings nothing new writes
 * nothing.
 *
 * `ORIGEM_INCIDENTE.outros` + `TIPO_INCIDENTE.outros`, as every incidente this channel
 * files (`pedidos/incidentesPedidoAmazon.ts`): the report says a return was REQUESTED,
 * not that it is still open, so it must never block a shipment, an NF-e or `finalizado`.
 *
 * A return of an order the ERP does not hold is counted and skipped: a subcollection
 * document under a missing pedido is an orphan nothing lists.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { incidenteCollection, pedidoCollection } from '@delfrance/data/admin/collections';
import { isAlreadyExists } from '@delfrance/data/admin/grpcErrors';
import type { LinhaDevolucaoAmazon } from '@delfrance/integrations-amazon-sp-api';
import {
  ORIGEM_INCIDENTE,
  PEDIDO_AMAZON_REGEX,
  TIPO_INCIDENTE,
  normalizarRastreio,
} from '@delfrance/schemas';

import { agoraUsDe } from '../avisos/avisos';
import { makePedidoIdAmazon } from '../pedidos/orderIds';

/** The incidente id (and `subtipo`) of a pedido's Amazon returns. */
export const ID_INCIDENTE_DEVOLUCAO_AMAZON = 'amz-devolucao';

/** One order's return codes: every tracking code and RMA of its rows, once each. */
export interface DevolucaoDoPedidoAmazon {
  readonly orderId: string;
  readonly codigos: readonly string[];
}

export interface DevolucoesAgrupadasAmazon {
  readonly devolucoes: readonly DevolucaoDoPedidoAmazon[];
  /** Rows whose order id is outside Amazon's grammar, or that carry no code at all. */
  readonly linhasIgnoradas: number;
}

/** The report's rows (one per ITEM) by order, in report order. */
export function agruparDevolucoesAmazon(
  linhas: readonly LinhaDevolucaoAmazon[],
): DevolucoesAgrupadasAmazon {
  const porPedido = new Map<string, Set<string>>();
  let linhasIgnoradas = 0;
  for (const linha of linhas) {
    const codigos = [linha.rastreio, linha.rma].map(normalizarRastreio).filter((c) => c !== '');
    if (!PEDIDO_AMAZON_REGEX.test(linha.orderId) || codigos.length === 0) {
      linhasIgnoradas += 1;
      continue;
    }
    const doPedido = porPedido.get(linha.orderId) ?? new Set<string>();
    for (const codigo of codigos) doPedido.add(codigo);
    porPedido.set(linha.orderId, doPedido);
  }
  return {
    devolucoes: [...porPedido].map(([orderId, codigos]) => ({ orderId, codigos: [...codigos] })),
    linhasIgnoradas,
  };
}

/** What one order's codes did. */
export type DesfechoCodigosAmazon = 'criado' | 'atualizado' | 'sem-novidade' | 'sem-pedido';

export interface DepsCodigosDevolucaoAmazon {
  /** `FieldValue.arrayUnion`, injected so `lib/` holds no Admin SDK value. */
  readonly uniao: (...codigos: string[]) => unknown;
  /** Now, in ms. */
  readonly agora: () => number;
}

function textoDaDevolucao(orderId: string): string {
  return (
    `[Amazon] O comprador pediu a devolução do pedido ${orderId}. Os códigos da etiqueta de ` +
    'devolução foram guardados: use-os na busca de Pedidos para achar esta venda. ' +
    'Acompanhe a devolução no Seller Central.'
  );
}

/** Save one order's codes (module header). */
export async function salvarCodigosDevolucaoAmazon(
  db: Firestore,
  integracaoId: string,
  devolucao: DevolucaoDoPedidoAmazon,
  deps: DepsCodigosDevolucaoAmazon,
): Promise<DesfechoCodigosAmazon> {
  const pedidoId = makePedidoIdAmazon(integracaoId, devolucao.orderId);
  const ref = incidenteCollection.docRef(db, { pedidoId }, ID_INCIDENTE_DEVOLUCAO_AMAZON);
  const [pedido, incidente] = await db.getAll(pedidoCollection.docRef(db, {}, pedidoId), ref, {
    fieldMask: ['codigosDevolucao'],
  });
  if (pedido?.exists !== true) return 'sem-pedido';

  if (incidente?.exists !== true) {
    const nowUs = agoraUsDe({ nowMs: deps.agora() });
    try {
      await ref.create(
        incidenteCollection.parse({
          origem: ORIGEM_INCIDENTE.outros,
          tipo: TIPO_INCIDENTE.outros,
          subtipo: ID_INCIDENTE_DEVOLUCAO_AMAZON,
          motivoDoIncidente: textoDaDevolucao(devolucao.orderId),
          comentarios: null,
          timestamp: nowUs,
          ultimaModificacao: nowUs,
          externalId: null,
          resolucao: null,
          codigosDevolucao: [...devolucao.codigos],
        }),
      );
      return 'criado';
    } catch (err) {
      // Another run created it between the read and here: add to it instead.
      if (!isAlreadyExists(err)) throw err;
    }
  }

  const guardados: unknown = incidente?.data()?.codigosDevolucao;
  const faltantes = devolucao.codigos.filter(
    (codigo) => !(Array.isArray(guardados) && guardados.includes(codigo)),
  );
  if (faltantes.length === 0) return 'sem-novidade';
  // No clock moves: the codes are a search key, not an edit of the incidente.
  await ref.update({ codigosDevolucao: deps.uniao(...faltantes) });
  return 'atualizado';
}
