/**
 * What the two "Auditar devolução" routes share — the body ladder, the codes and
 * the clock/aviso deps — kept Next-free so the sweep and the tests reach it
 * without `next/server`.
 *
 * The routes:
 * - `POST /api/marketplace/shopee/devolucao/auditoria` — run a check now;
 * - `POST /api/marketplace/shopee/devolucao/auditoria/ciente` — the operator
 *   acknowledged the result.
 * Both take {@link pedidoAuditoriaDevolucaoSchema} (`@delfrance/schemas`), the
 * ONE wire contract with `apps/web`; the server core re-reads everything the
 * body claims.
 */
import { FieldValue } from 'firebase-admin/firestore';
import type { EscreverAvisoDeps } from '@delfrance/data/admin/avisos';
import { pedidoAuditoriaDevolucaoSchema, type PedidoAuditoriaDevolucao } from '@delfrance/schemas';

import { agoraUsDe } from '../avisos/autorizacao';
import { lerJsonDoCorpo } from '../produtos/corpoImportacao';

/** The 400's code — a body that is not JSON, or not the contract. */
export const CODIGO_CORPO_INVALIDO = 'SHOPEE_AUDITORIA_CORPO_INVALIDO';
export const MSG_CORPO_INVALIDO =
  'Corpo inválido: envie { integracaoId, pedidoOrigemId, entradaId }, cada um um id de documento.';

/** The 422's `error` when the core answered no block and named no reason. */
export const ERRO_AUDITORIA_ILEGIVEL = 'auditoria-ilegivel';

/** The ciente route's 404. */
export const CODIGO_AUDITORIA_INEXISTENTE = 'SHOPEE_AUDITORIA_INEXISTENTE';
export const MSG_AUDITORIA_INEXISTENTE = 'Não há auditoria desta devolução para esta conta.';

export type LeituraPedidoAuditoria =
  | { readonly ok: true; readonly pedido: PedidoAuditoriaDevolucao }
  | {
      readonly ok: false;
      readonly corpo: { error: string; code: string; campos: readonly string[] };
    };

/** The body ladder of both routes: JSON, then the strict contract. */
export async function lerPedidoAuditoria(req: Request): Promise<LeituraPedidoAuditoria> {
  const json = await lerJsonDoCorpo(req);
  if (!json.ok) {
    return { ok: false, corpo: { error: json.erro, code: CODIGO_CORPO_INVALIDO, campos: [] } };
  }
  const lido = pedidoAuditoriaDevolucaoSchema.safeParse(json.valor);
  if (!lido.success) {
    return {
      ok: false,
      corpo: {
        error: MSG_CORPO_INVALIDO,
        code: CODIGO_CORPO_INVALIDO,
        // Field PATHS only — never the values the caller sent.
        campos: lido.error.issues.map((i) => i.path.join('.')),
      },
    };
  }
  return { ok: true, pedido: lido.data };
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
