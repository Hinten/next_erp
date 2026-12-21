/**
 * The daily re-check of Mercado Livre devolução audits still `pendente` — the
 * core of the `reconferirAuditoriasDevolucaoMercadoLivre` schedule
 * (`functions/src/index.ts`, which is only the wrapper).
 *
 * One run: list the audits of this channel due for a check
 * (`listarAuditoriasDevidas`, oldest due first, capped), then run ONE full check
 * per item through the shared core — the same `conferirAuditoriaDevolucao` the
 * route runs, so the sweep and the "Reconferir" button can never disagree.
 *
 * - **Per-item isolation, narrowly**: a Mercado Livre failure or a Firestore gRPC
 *   failure on one item is counted and logged, and the run moves on. Anything
 *   else (a bug, a missing server secret) is rethrown — it would fail every item
 *   identically, and a run that "isolated" it would report green while doing
 *   nothing.
 * - **Time budget**: items stop being STARTED once the budget is spent; what is
 *   left is reported, never silently dropped — those audits stay due and the
 *   next run picks them up first (they are the oldest due).
 * - The watermark (`conferidoEmUs`) is captured per item, at that item's start
 *   (`depsDeItem` is called per item), so a slow run never stamps item 50 with
 *   the run's start.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { MercadoLivreError } from '@delfrance/integrations-mercado-livre';
import { isGrpcStatusError } from '@delfrance/data/admin/grpcErrors';
import type { EscreverAvisoDeps } from '@delfrance/data/admin/avisos';
import {
  type LeitorConferenciaAuditoria,
  conferirAuditoriaDevolucao,
  listarAuditoriasDevidas,
} from '@delfrance/data/admin/auditoria-devolucao';
import { CANAL_AUDITORIA_DEVOLUCAO } from '@delfrance/schemas';
import { millisToMicros } from '@delfrance/core/datetime';

/** Items per run. Each costs ~5–15 ML GETs; 50 fits the schedule's timeout with room. */
export const LIMITE_AUDITORIAS_POR_RODADA = 50;

export interface DepsSweepAuditoria {
  ler: LeitorConferenciaAuditoria;
  /** Built per ITEM — its `agoraUs` is that item's watermark. */
  depsDeItem: () => EscreverAvisoDeps;
  /** Now, in ms (injected for tests). */
  agoraMs: () => number;
  /** Stop STARTING items once this many ms have passed since the run began. */
  orcamentoMs: number;
  limite?: number;
  logger?: { warn: (msg: string, meta?: Record<string, unknown>) => void };
}

export interface ResultadoSweepAuditoria {
  /** Due audits the query returned (≤ limite). */
  devidas: number;
  /** Checks that ran to the end (written or dropped by the watermark). */
  processadas: number;
  /** Of those, how many the watermark let write. */
  gravadas: number;
  /** Items that failed, isolated. */
  falhas: { entradaId: string; pedidoOrigemId: string; erro: string }[];
  /** Due items NOT started because the time budget ran out. */
  restantes: number;
  /** The query filled the cap — more audits may be due beyond it. */
  limiteAtingido: boolean;
}

function falhaIsolavel(err: unknown): err is Error {
  return err instanceof MercadoLivreError || isGrpcStatusError(err);
}

export async function reconferirAuditoriasDevolucaoMl(
  db: Firestore,
  deps: DepsSweepAuditoria,
): Promise<ResultadoSweepAuditoria> {
  const inicio = deps.agoraMs();
  const limite = deps.limite ?? LIMITE_AUDITORIAS_POR_RODADA;
  const devidas = await listarAuditoriasDevidas(db, {
    canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
    agoraUs: millisToMicros(inicio),
    limite,
  });

  const resultado: ResultadoSweepAuditoria = {
    devidas: devidas.length,
    processadas: 0,
    gravadas: 0,
    falhas: [],
    restantes: 0,
    limiteAtingido: devidas.length >= limite,
  };

  for (const [indice, item] of devidas.entries()) {
    if (deps.agoraMs() - inicio >= deps.orcamentoMs) {
      resultado.restantes = devidas.length - indice;
      break;
    }
    try {
      const conferencia = await conferirAuditoriaDevolucao(
        db,
        item.pedido,
        CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
        deps.ler,
        deps.depsDeItem(),
      );
      resultado.processadas += 1;
      if (conferencia.gravado) resultado.gravadas += 1;
    } catch (err) {
      if (!falhaIsolavel(err)) throw err;
      const erro = `${err.name}: ${err.message}`;
      resultado.falhas.push({
        entradaId: item.pedido.entradaId,
        pedidoOrigemId: item.pedido.pedidoOrigemId,
        erro,
      });
      deps.logger?.warn('[mercado-livre] auditoria de devolução falhou nesta rodada', {
        entradaId: item.pedido.entradaId,
        pedidoOrigemId: item.pedido.pedidoOrigemId,
        erro,
      });
    }
  }
  return resultado;
}
