/**
 * What the three "Auditar devolução" routes share — the body ladder, the codes and
 * the clock/aviso deps — kept Next-free so the sweep and the tests reach it
 * without `next/server`.
 *
 * The routes:
 * - `POST /api/marketplace/shopee/devolucao/auditoria` — run a check now;
 * - `POST /api/marketplace/shopee/devolucao/auditoria/ciente` — the operator
 *   acknowledged the result;
 * - `POST /api/marketplace/shopee/devolucao/auditoria/consulta` — ask Shopee about
 *   a sale with no devolução in the ERP; stores nothing.
 * The first two take {@link pedidoAuditoriaDevolucaoSchema}, the third
 * {@link pedidoConsultaDevolucaoSchema} (`@delfrance/schemas`) — the ONE wire
 * contract with `apps/web`; the server core re-reads everything the body claims.
 */
import { FieldValue } from 'firebase-admin/firestore';
import type { EscreverAvisoDeps } from '@delfrance/data/admin/avisos';
import {
  pedidoAuditoriaDevolucaoSchema,
  pedidoConsultaDevolucaoSchema,
  type PedidoAuditoriaDevolucao,
  type PedidoConsultaDevolucao,
} from '@delfrance/schemas';
import type { z } from 'zod';

import { agoraUsDe } from '../avisos/autorizacao';
import { lerJsonDoCorpo } from '../produtos/corpoImportacao';

/** The 400's code — a body that is not JSON, or not the contract. */
export const CODIGO_CORPO_INVALIDO = 'SHOPEE_AUDITORIA_CORPO_INVALIDO';
export const MSG_CORPO_INVALIDO =
  'Corpo inválido: envie { integracaoId, pedidoOrigemId, entradaId }, cada um um id de documento.';
export const MSG_CORPO_CONSULTA_INVALIDO =
  'Corpo inválido: envie { integracaoId, pedidoOrigemId }, cada um um id de documento.';

/** The 422's `error` when the core answered no block and named no reason. */
export const ERRO_AUDITORIA_ILEGIVEL = 'auditoria-ilegivel';

/** The ciente route's 404. */
export const CODIGO_AUDITORIA_INEXISTENTE = 'SHOPEE_AUDITORIA_INEXISTENTE';
export const MSG_AUDITORIA_INEXISTENTE = 'Não há auditoria desta devolução para esta conta.';

export type LeituraPedidoAuditoria<T = PedidoAuditoriaDevolucao> =
  | { readonly ok: true; readonly pedido: T }
  | {
      readonly ok: false;
      readonly corpo: { error: string; code: string; campos: readonly string[] };
    };

/** The body ladder of every route here: JSON, then the strict contract. */
async function lerCorpo<T>(
  req: Request,
  schema: z.ZodType<T>,
  mensagem: string,
): Promise<LeituraPedidoAuditoria<T>> {
  const json = await lerJsonDoCorpo(req);
  if (!json.ok) {
    return { ok: false, corpo: { error: json.erro, code: CODIGO_CORPO_INVALIDO, campos: [] } };
  }
  const lido = schema.safeParse(json.valor);
  if (!lido.success) {
    return {
      ok: false,
      corpo: {
        error: mensagem,
        code: CODIGO_CORPO_INVALIDO,
        // Field PATHS only — never the values the caller sent.
        campos: lido.error.issues.map((i) => i.path.join('.')),
      },
    };
  }
  return { ok: true, pedido: lido.data };
}

export function lerPedidoAuditoria(req: Request): Promise<LeituraPedidoAuditoria> {
  return lerCorpo(req, pedidoAuditoriaDevolucaoSchema, MSG_CORPO_INVALIDO);
}

export function lerPedidoConsulta(
  req: Request,
): Promise<LeituraPedidoAuditoria<PedidoConsultaDevolucao>> {
  return lerCorpo(req, pedidoConsultaDevolucaoSchema, MSG_CORPO_CONSULTA_INVALIDO);
}

/**
 * The aviso writer's deps for one request: `FieldValue.increment` (the data
 * package may only import firebase-admin TYPES) and now in µs, through the
 * channel's one ms → µs seam (`avisos/autorizacao.ts`). The SAME `agoraUs` is the
 * check's watermark — the core captures it before any read.
 */
export function depsDeAuditoria(nowMs: number): EscreverAvisoDeps {
  return { increment: (by: number) => FieldValue.increment(by), agoraUs: agoraUsDe({ nowMs }) };
}
