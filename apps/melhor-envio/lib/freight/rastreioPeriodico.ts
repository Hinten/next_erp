/**
 * Periodic Melhor Envio tracking reconciliation: the port of the legacy
 * `rastreioMelhorEnvios` job (`.old/packages/integracoes_frete/melhor_envio/lib/functions.dart`
 * + `lib/src/tasks.dart`), which the port had dropped.
 *
 * Why it runs next to the webhook: Melhor Envio notifies a status change ONCE,
 * when it happens, and only to the webhook registered at that moment. A change
 * from before the webhook existed (it was first registered on 2026-12-14),
 * from while the receiver was down, or whose 5 delivery attempts (15 minutes
 * apart) all failed is never sent again. The legacy app had no webhook at all,
 * so this poll was its ONLY status source. Without it, such a label keeps its
 * old freight state until its next change, and a parcel posted and delivered
 * while nobody listened never updates at all.
 *
 * Per tick:
 *  1. list the pedidos whose freight state can still move
 *     ({@link ESTADOS_FRETE_RASTREAVEIS}, the legacy `estadosVerificarRastreio`)
 *     AND that carry a label (`freteInicial.printLabelId`), as the legacy query
 *     did;
 *  2. group them by the `int_frete` they name, skipping any integration that is
 *     not Melhor Envio (legacy Loja Integrada rows carry a label id too);
 *  3. ask Melhor Envio for their tracking in batches (`POST /me/shipment/tracking`);
 *  4. for a label whose status maps to a different freight state, or whose
 *     tracking code is new, run {@link processMelhorEnvioNotification}: the
 *     webhook's own path, which re-reads the label from Melhor Envio and writes
 *     behind a `lastUpdateTime` precondition. The batch answer only DECIDES
 *     whether to look again; it never writes.
 *
 * ⚠️ Root `CLAUDE.md` rule 7: the write is the webhook path's tier-1
 * precondition, derived from that path's own fresh read. A lost precondition
 * (a webhook or an operator wrote the pedido in between) is counted and left to
 * the next tick, never retried with this tick's data.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { ESTADO_FRETE, type EstadoFrete } from '@delfrance/schemas';
import { pedidoCollection } from '@delfrance/data/admin/collections';
import { isFailedPrecondition } from '@delfrance/data/admin/grpcErrors';
import {
  MelhorEnvioError,
  MelhorEnvioReauthRequiredError,
} from '@delfrance/integrations-freight-br';

import {
  ehEstadoFreteTerminal,
  ehStatusMeAntesDaPostagem,
  meStatusToEstadoFrete,
} from './estadoEtiqueta';
import { MelhorEnvioContaNotConfiguredError } from './melhorEnvioErrors';
import {
  intFreteIdFromOuterRef,
  MelhorEnvioRemoteStateUnavailableError,
  processMelhorEnvioNotification,
  readFrete,
  requireMelhorEnvioNotificationRuntimeConfig,
  type MelhorEnvioNotificationPayload,
  type MelhorEnvioProcessOutcome,
} from './notificacao';

/**
 * Freight states a label can still leave: the legacy `estadosVerificarRastreio`
 * (`.old/packages/integracao_frete/lib/src/integracao_frete_base.dart`), kept
 * exactly. Terminal states are absent by construction.
 *
 * ⚠️ `despachoAutorizado` is deliberately NOT here, as in the legacy list. A
 * new purchase leaves the label on `aguardandoPostagem`; the labelled
 * `despachoAutorizado` pedidos in the imported corpus come from the legacy
 * buy-first flow, and moving them would change their stock state retroactively.
 */
export const ESTADOS_FRETE_RASTREAVEIS = [
  ESTADO_FRETE.postado,
  ESTADO_FRETE.recebidoPelaTransportadora,
  ESTADO_FRETE.aCaminho,
  ESTADO_FRETE.tentandoRealizarEntrega,
  ESTADO_FRETE.falhaNaEntrega,
  ESTADO_FRETE.enderecoNaoEncontrado,
  ESTADO_FRETE.objetoExtraviado,
  ESTADO_FRETE.aCaminhoDoRemetente,
  ESTADO_FRETE.aguardandoPostagem,
  ESTADO_FRETE.checkFinalizado,
  ESTADO_FRETE.empacotado,
  ESTADO_FRETE.suspenso,
] as const satisfies readonly EstadoFrete[];

/**
 * Upper bound on the pedidos one tick looks at. Production held about 110
 * labelled pedidos in these states on 2026-12-15, so hitting it means something
 * else is wrong; the tick says so in `limiteAtingido` instead of paging forever.
 */
export const LIMITE_CANDIDATOS = 1000;

/** Labels per `/me/shipment/tracking` call (the legacy sent up to 500 at once). */
export const LOTE_RASTREIO = 100;

/** How many applied changes a result lists by id (the counts are always complete). */
const MAX_APLICADOS_LISTADOS = 50;

export interface CandidatoRastreio {
  pedidoId: string;
  labelId: string;
  estado: string | null;
  codRastreio: string | null;
  intFreteId: string | null;
}

export interface RastreioPeriodicoDeps {
  listarCandidatos(db: Firestore, limite: number): Promise<CandidatoRastreio[]>;
  /** One batch for one integration; the raw, unvalidated tracking body. */
  consultarRastreio(
    db: Firestore,
    intFreteId: string,
    labelIds: readonly string[],
  ): Promise<unknown>;
  aplicar(
    db: Firestore,
    payload: MelhorEnvioNotificationPayload,
  ): Promise<MelhorEnvioProcessOutcome>;
}

function textoOuNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

const defaultDeps: RastreioPeriodicoDeps = {
  async listarCandidatos(db, limite) {
    const snap = await pedidoCollection
      .ref(db, {})
      .where('freteInicial.estado', 'in', [...ESTADOS_FRETE_RASTREAVEIS])
      .where('freteInicial.printLabelId', '>', '')
      .select(
        'freteInicial.estado',
        'freteInicial.printLabelId',
        'freteInicial.codRastreio',
        'freteInicial.integracaoFreteOuterRef',
      )
      .limit(limite)
      .get();
    const candidatos: CandidatoRastreio[] = [];
    for (const doc of snap.docs) {
      const data: unknown = doc.data();
      const frete = readFrete(data);
      const freteBruto = (data as { freteInicial?: { printLabelId?: unknown } } | null)
        ?.freteInicial;
      const labelId = textoOuNull(freteBruto?.printLabelId);
      if (!labelId) continue;
      candidatos.push({
        pedidoId: doc.id,
        labelId,
        estado: frete.estado,
        codRastreio: frete.codRastreio,
        intFreteId: intFreteIdFromOuterRef(frete.integracaoFreteOuterRef),
      });
    }
    return candidatos;
  },
  async consultarRastreio(db, intFreteId, labelIds) {
    requireMelhorEnvioNotificationRuntimeConfig();
    const { loadMelhorEnvioContext } = await import('./melhorEnvio');
    const ctx = await loadMelhorEnvioContext(db, intFreteId);
    return ctx.api.tracking(labelIds);
  },
  aplicar: (db, payload) => processMelhorEnvioNotification(db, payload),
};

/** One label's entry in the tracking answer. Everything else in it is ignored. */
const itemRastreioSchema = z
  .object({
    status: z.string().nullable().optional(),
    tracking: z.string().nullable().optional(),
  })
  .passthrough();

/**
 * The tracking body as a map from label id to its (still unvalidated) entry.
 * Melhor Envio answers an object keyed by order id; an empty array stands for
 * "no entries". Anything else is not a tracking answer at all.
 */
function lerRespostaRastreio(raw: unknown): Map<string, unknown> | null {
  if (Array.isArray(raw)) return raw.length === 0 ? new Map() : null;
  if (raw == null || typeof raw !== 'object') return null;
  return new Map(Object.entries(raw as Record<string, unknown>));
}

/**
 * Why a label was skipped. `nao-postada` is a known pre-posting status
 * (`pending` / `released`, {@link ehStatusMeAntesDaPostagem}); `sem-status-mapeado`
 * is left for a status this code does not know, so a new Melhor Envio status
 * shows up as its own count instead of hiding among labels not yet posted.
 */
export type MotivoSemAcao =
  | 'ausente'
  | 'resposta-invalida'
  | 'nao-postada'
  | 'sem-status-mapeado'
  | 'sem-alteracao'
  | 'estado-terminal';

export type DecisaoRastreio =
  | { acao: 'aplicar'; providerStatus: string; tracking: string | null }
  | { acao: 'ignorar'; motivo: MotivoSemAcao };

/**
 * Whether one label's tracking entry warrants running the webhook path for it.
 * Pure: compares the entry with what the pedido stored at listing time.
 *
 * Comparisons are exact. `meStatusToEstadoFrete` is the only fold, and it is
 * the same one the webhook path writes with, so a status the decision calls
 * "no change" cannot be one the write would have changed.
 */
export function decidirRastreio(candidato: CandidatoRastreio, item: unknown): DecisaoRastreio {
  if (item === undefined) return { acao: 'ignorar', motivo: 'ausente' };
  const parsed = itemRastreioSchema.safeParse(item);
  if (!parsed.success) return { acao: 'ignorar', motivo: 'resposta-invalida' };

  const status = textoOuNull(parsed.data.status);
  if (ehStatusMeAntesDaPostagem(status)) return { acao: 'ignorar', motivo: 'nao-postada' };
  const alvo = meStatusToEstadoFrete(status);
  if (!status || !alvo) return { acao: 'ignorar', motivo: 'sem-status-mapeado' };
  if (ehEstadoFreteTerminal(candidato.estado)) {
    return { acao: 'ignorar', motivo: 'estado-terminal' };
  }

  const tracking = textoOuNull(parsed.data.tracking);
  const mudaEstado = candidato.estado !== alvo;
  const mudaRastreio = tracking != null && tracking !== candidato.codRastreio;
  if (!mudaEstado && !mudaRastreio) return { acao: 'ignorar', motivo: 'sem-alteracao' };
  return { acao: 'aplicar', providerStatus: status, tracking };
}

export interface RastreioAplicado {
  pedidoId: string;
  labelId: string;
  de: string | null;
  para: string | null;
}

export interface FalhaRastreio {
  intFreteId: string;
  motivo: 'oauth-reconectar' | 'erro-consulta' | 'resposta-invalida';
  mensagem: string;
}

export interface RastreioPeriodicoResult {
  candidatos: number;
  limiteAtingido: boolean;
  /** Labels sent to Melhor Envio this tick. */
  consultados: number;
  /** Count per reason a label was skipped, or per `kind:detail` of the write path. */
  contagem: Record<string, number>;
  aplicados: RastreioAplicado[];
  falhas: FalhaRastreio[];
}

function contar(contagem: Record<string, number>, chave: string, n = 1): void {
  contagem[chave] = (contagem[chave] ?? 0) + n;
}

function lotes<T>(itens: readonly T[], tamanho: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < itens.length; i += tamanho) out.push(itens.slice(i, i + tamanho));
  return out;
}

/** Re-checks every pending Melhor Envio label once. Infrastructure failures throw. */
export async function rastrearEtiquetasPendentes(
  db: Firestore,
  deps: RastreioPeriodicoDeps = defaultDeps,
): Promise<RastreioPeriodicoResult> {
  const listados = await deps.listarCandidatos(db, LIMITE_CANDIDATOS);
  const result: RastreioPeriodicoResult = {
    candidatos: listados.length,
    limiteAtingido: listados.length >= LIMITE_CANDIDATOS,
    consultados: 0,
    contagem: {},
    aplicados: [],
    falhas: [],
  };

  // One entry per label: a copied pedido can repeat its original's label id,
  // and the write path resolves a label to a single pedido anyway.
  const porIntegracao = new Map<string, CandidatoRastreio[]>();
  const vistos = new Set<string>();
  for (const candidato of listados) {
    if (vistos.has(candidato.labelId)) {
      contar(result.contagem, 'label-repetida');
      continue;
    }
    vistos.add(candidato.labelId);
    if (!candidato.intFreteId) {
      contar(result.contagem, 'integracao-ausente-ou-invalida');
      continue;
    }
    const grupo = porIntegracao.get(candidato.intFreteId) ?? [];
    grupo.push(candidato);
    porIntegracao.set(candidato.intFreteId, grupo);
  }

  for (const [intFreteId, candidatos] of porIntegracao) {
    for (const lote of lotes(candidatos, LOTE_RASTREIO)) {
      let raw: unknown;
      try {
        raw = await deps.consultarRastreio(
          db,
          intFreteId,
          lote.map((c) => c.labelId),
        );
      } catch (err) {
        if (err instanceof MelhorEnvioContaNotConfiguredError) {
          // Not a Melhor Envio integration (or deleted): none of its labels is ours to track.
          contar(result.contagem, 'integracao-nao-melhor-envio', candidatos.length);
          break;
        }
        if (err instanceof MelhorEnvioReauthRequiredError) {
          result.falhas.push({ intFreteId, motivo: 'oauth-reconectar', mensagem: err.message });
          contar(result.contagem, 'oauth-reconectar', candidatos.length);
          break;
        }
        if (err instanceof MelhorEnvioError) {
          result.falhas.push({ intFreteId, motivo: 'erro-consulta', mensagem: err.message });
          contar(result.contagem, 'erro-consulta', lote.length);
          continue;
        }
        throw err;
      }
      result.consultados += lote.length;

      const resposta = lerRespostaRastreio(raw);
      if (!resposta) {
        result.falhas.push({
          intFreteId,
          motivo: 'resposta-invalida',
          mensagem: 'O Melhor Envio respondeu ao rastreio com um corpo que não é um mapa.',
        });
        contar(result.contagem, 'resposta-invalida', lote.length);
        continue;
      }

      for (const candidato of lote) {
        const decisao = decidirRastreio(candidato, resposta.get(candidato.labelId));
        if (decisao.acao === 'ignorar') {
          contar(result.contagem, decisao.motivo);
          continue;
        }
        let outcome: MelhorEnvioProcessOutcome;
        try {
          outcome = await deps.aplicar(db, {
            labelId: candidato.labelId,
            event: null,
            providerStatus: decisao.providerStatus,
            tracking: decisao.tracking,
          });
        } catch (err) {
          if (isFailedPrecondition(err)) {
            // Someone wrote the pedido after the write path read it: the next tick re-derives.
            contar(result.contagem, 'conflito');
            continue;
          }
          if (err instanceof MelhorEnvioRemoteStateUnavailableError) {
            contar(result.contagem, 'estado-remoto-indisponivel');
            continue;
          }
          if (err instanceof MelhorEnvioError) {
            contar(result.contagem, 'erro-consulta');
            continue;
          }
          throw err;
        }
        contar(result.contagem, `${outcome.kind}:${outcome.detail}`);
        if (outcome.kind === 'applied' && result.aplicados.length < MAX_APLICADOS_LISTADOS) {
          result.aplicados.push({
            pedidoId: outcome.pedidoId,
            labelId: candidato.labelId,
            de: candidato.estado,
            para: outcome.estado,
          });
        }
      }
    }
  }

  return result;
}
