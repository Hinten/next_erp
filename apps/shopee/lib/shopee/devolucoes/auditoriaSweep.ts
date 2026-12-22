/**
 * The daily RE-CHECK of "Auditar devolução no marketplace" for Shopee — the body
 * of the `reconferirAuditoriasDevolucaoShopee` `onSchedule`
 * (`functions/src/index.ts`).
 *
 * One tick: the audits the shared core says are due (`listarAuditoriasDevidas`,
 * canal `shopee`, oldest due first, ≤ {@link LIMITE_AUDITORIAS_POR_TICK}), each
 * re-checked through the SAME `conferirAuditoriaDevolucao` + Shopee reader the
 * route uses — so the core's watermark, the fold, the 60-day window and the
 * aviso are exactly the route's. ONE metric cache for the whole tick
 * (`criarCacheMetricasShopee`): ~50 orders of a few shops page each metric once.
 *
 * ⚠️ Per-item isolation, narrowed (root rule 6): an item that throws a
 * per-conta / channel class (`erroContidoPorConta`) is counted and logged and the
 * tick moves on; anything else — `ShopeeConfigError` (our deployment), a bug —
 * fails the tick, because containing it would report a broken deploy as fifty
 * identical item errors under a green run (#778). A Shopee failure normally
 * never reaches here at all: the reader turns it into a `desconhecido` verdict.
 *
 * Writes only through the core (its own transaction, class B, inventoried
 * under `packages/data`); this file runs no transaction itself.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  conferirAuditoriaDevolucao,
  listarAuditoriasDevidas,
} from '@delfrance/data/admin/auditoria-devolucao';
import { CANAL_AUDITORIA_DEVOLUCAO, type StatusAuditoriaDevolucao } from '@delfrance/schemas';

import { erroContidoPorConta } from '../core/containment';
import { criarCacheMetricasShopee, criarLeitorAuditoriaShopee } from './leitorAuditoria';
import { depsDeAuditoria } from './rotaAuditoria';

/** How many due audits one tick re-checks at most. */
export const LIMITE_AUDITORIAS_POR_TICK = 50;

export interface AuditoriaSweepLogger {
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
}

export interface AuditoriaSweepDeps {
  /** ONE clock read for the whole tick, MILLISECONDS. */
  readonly nowMs: number;
  readonly logger?: AuditoriaSweepLogger;
  readonly limite?: number;
  /** Test seams — default to the shared core. */
  readonly listar?: typeof listarAuditoriasDevidas;
  readonly conferir?: typeof conferirAuditoriaDevolucao;
  /** The reader factory — default: the Shopee reader over the real conta. */
  readonly criarLeitor?: typeof criarLeitorAuditoriaShopee;
}

export interface AuditoriaSweepResult {
  readonly devidas: number;
  readonly conferidas: number;
  /** The core wrote a new block (an older check did not win the race). */
  readonly gravadas: number;
  /** The status each re-checked audit ended in. */
  readonly porStatus: Partial<Record<StatusAuditoriaDevolucao, number>>;
  /** The target is no longer auditable and had no block to close. */
  readonly alvosInvalidos: number;
  readonly erros: readonly { readonly entradaId: string; readonly erro: string }[];
}

export async function runShopeeAuditoriaSweep(
  db: Firestore,
  deps: AuditoriaSweepDeps,
): Promise<AuditoriaSweepResult> {
  const listar = deps.listar ?? listarAuditoriasDevidas;
  const conferir = deps.conferir ?? conferirAuditoriaDevolucao;
  const criarLeitor = deps.criarLeitor ?? criarLeitorAuditoriaShopee;
  const escrita = depsDeAuditoria(deps.nowMs);
  const escritaComLog = deps.logger === undefined ? escrita : { ...escrita, logger: deps.logger };

  const devidas = await listar(db, {
    canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
    agoraUs: escrita.agoraUs,
    limite: deps.limite ?? LIMITE_AUDITORIAS_POR_TICK,
  });
  const ler = criarLeitor({
    db,
    agoraUs: escrita.agoraUs,
    cacheMetricas: criarCacheMetricasShopee(),
  });

  let conferidas = 0;
  let gravadas = 0;
  let alvosInvalidos = 0;
  const porStatus: Partial<Record<StatusAuditoriaDevolucao, number>> = {};
  const erros: { entradaId: string; erro: string }[] = [];

  for (const devida of devidas) {
    try {
      const conferencia = await conferir(
        db,
        devida.pedido,
        CANAL_AUDITORIA_DEVOLUCAO.shopee,
        ler,
        escritaComLog,
      );
      conferidas += 1;
      if (conferencia.gravado) gravadas += 1;
      if (conferencia.auditoria === null) {
        alvosInvalidos += 1;
        continue;
      }
      const status = conferencia.auditoria.status;
      porStatus[status] = (porStatus[status] ?? 0) + 1;
    } catch (err) {
      if (!erroContidoPorConta(err)) throw err;
      erros.push({ entradaId: devida.pedido.entradaId, erro: err.name });
      deps.logger?.warn('[shopee/auditoria-devolucao] conferência falhou — item contido', {
        integracaoId: devida.pedido.integracaoId,
        pedidoOrigemId: devida.pedido.pedidoOrigemId,
        entradaId: devida.pedido.entradaId,
        erro: err.name,
      });
    }
  }

  return { devidas: devidas.length, conferidas, gravadas, porStatus, alvosInvalidos, erros };
}
