/**
 * Melhor Envio webhook processing bound to the shared failures-only
 * notification pipeline (#681).
 */
import { nowMicros } from '@delfrance/core/datetime';
import { createHash } from 'node:crypto';
import type { Firestore, Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import { notificationResilienceFields, parseRef, toOuterRefOrNull } from '@delfrance/schemas';
import {
  incidenteCollection,
  etiquetaIncidenteCollection,
  notificacaoMelhorEnvioCollection,
  pedidoCollection,
} from '@delfrance/data/admin/collections';
import {
  defineNotificationPipeline,
  MAX_TENTATIVAS,
  MAX_TENTATIVAS_DEFERRED,
  type NotificationDisposition,
  type ReprocessOptions,
  type ReprocessResult,
  TASK_MAX_ATTEMPTS,
} from '@delfrance/data/admin/notifications';
import {
  MelhorEnvioHttpError,
  MelhorEnvioReauthRequiredError,
  type Order,
} from '@delfrance/integrations-freight-br';

import {
  ehEstadoFreteTerminal,
  ehStatusMeAntesDaPostagem,
  meStatusToEstadoFrete,
} from './estadoEtiqueta';
import { MelhorEnvioContaNotConfiguredError, MelhorEnvioConfigError } from './melhorEnvioErrors';

/** Deployed task function name and auto-provisioned queue name. */
export const MELHOR_ENVIO_NOTIFICATION_QUEUE = 'processMelhorEnvioNotification';

export { MAX_TENTATIVAS, MAX_TENTATIVAS_DEFERRED, TASK_MAX_ATTEMPTS };
export type { ReprocessOptions, ReprocessResult };

const meNotificationWireSchema = z
  .object({
    labelId: z.string().nullable().default(null),
    event: z.string().nullable().default(null),
    providerStatus: z.string().nullable().default(null),
    tracking: z.string().nullable().default(null),
  })
  .passthrough();

export type MelhorEnvioNotificationPayload = z.infer<typeof meNotificationWireSchema>;

const KNOWN_WIRE_KEYS = new Set(['labelId', 'event', 'providerStatus', 'tracking']);
const RESILIENCE_KEYS = new Set(Object.keys(notificationResilienceFields()));
const RESERVED_FIELD_NAME = /^__.*__$/;
const REMAINDER_MAX_FIELDS = 32;
const REMAINDER_MAX_FIELD_NAME_CHARS = 128;
const REMAINDER_MAX_VALUE_CHARS = 512;
const REMAINDER_MAX_BYTES = 8 * 1024;

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function truncate(value: string): string {
  return value.length <= REMAINDER_MAX_VALUE_CHARS
    ? value
    : `${value.slice(0, REMAINDER_MAX_VALUE_CHARS)}…`;
}

function scalarize(value: unknown): string | number | boolean | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return truncate(value);
  try {
    return truncate(JSON.stringify(value) ?? 'null');
  } catch (err) {
    if (!(err instanceof TypeError)) throw err;
    return null;
  }
}

function sanitizeRemainder(input: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  let budget = REMAINDER_MAX_BYTES;
  let dropped = 0;

  for (const key of Object.keys(input).sort()) {
    if (
      key === '' ||
      key.length > REMAINDER_MAX_FIELD_NAME_CHARS ||
      RESERVED_FIELD_NAME.test(key) ||
      Object.keys(output).length >= REMAINDER_MAX_FIELDS
    ) {
      dropped += 1;
      continue;
    }
    const value = scalarize(input[key]);
    if (value === undefined) continue;
    const cost = key.length + (typeof value === 'string' ? value.length : 8);
    if (cost > budget) {
      dropped += 1;
      continue;
    }
    budget -= cost;
    output[key] = value;
  }

  if (dropped > 0) {
    console.warn('[melhor-envio] notification remainder truncated', {
      dropped,
      kept: Object.keys(output).length,
    });
  }
  return output;
}

/** Normalize both a raw ME body and a stored/replayed flat payload. */
export function normalizeMelhorEnvioNotification(
  input: Record<string, unknown>,
): Record<string, unknown> {
  const data = objectValue(input.data);
  const remainder: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!KNOWN_WIRE_KEYS.has(key) && !RESILIENCE_KEYS.has(key)) remainder[key] = value;
  }

  return {
    ...sanitizeRemainder(remainder),
    labelId: asString(input.labelId) ?? asString(data?.id),
    event: asString(input.event),
    providerStatus: asString(input.providerStatus) ?? asString(data?.status),
    tracking: asString(input.tracking) ?? asString(data?.tracking),
  };
}

/** Re-normalizes on the task boundary so every producer is held to one gate. */
export const melhorEnvioNotificationTaskSchema = z.preprocess((value) => {
  const input = objectValue(value);
  return input ? normalizeMelhorEnvioNotification(input) : value;
}, meNotificationWireSchema);

/** Null means a JSON value that is not a webhook object. */
export function parseNotificationBody(raw: unknown): MelhorEnvioNotificationPayload | null {
  const input = objectValue(raw);
  if (!input) return null;
  const parsed = melhorEnvioNotificationTaskSchema.safeParse(input);
  if (!parsed.success) return null;
  const { labelId, event, providerStatus, tracking } = parsed.data;
  return labelId || event || providerStatus || tracking ? parsed.data : null;
}

function notificationKey(payload: MelhorEnvioNotificationPayload): string {
  return JSON.stringify([payload.labelId, payload.event, payload.providerStatus, payload.tracking]);
}

/** Safe, deterministic failure-row id; provider values never become a path. */
export function notificationDocId(payload: MelhorEnvioNotificationPayload): string {
  return `me-${createHash('sha256').update(notificationKey(payload)).digest('hex')}`;
}

export interface PedidoMatch {
  incidenteId?: string;
  codigo?: boolean;
  id: string;
  data: unknown;
  updateTime: Timestamp;
}

export interface MelhorEnvioProcessDeps {
  findPedidoByLabel(db: Firestore, labelId: string): Promise<PedidoMatch | null>;
  loadCurrentLabel(db: Firestore, intFreteId: string, labelId: string): Promise<Order>;
  updatePedido(db: Firestore, pedido: PedidoMatch, patch: Record<string, unknown>): Promise<void>;
}

export function requireMelhorEnvioNotificationRuntimeConfig(): void {
  const sandbox = process.env.MELHOR_ENVIO_SANDBOX;
  if (sandbox !== 'true' && sandbox !== 'false') {
    throw new MelhorEnvioConfigError(
      'MELHOR_ENVIO_SANDBOX deve ser configurado explicitamente como true ou false.',
    );
  }
  const publicUrl = process.env.MELHOR_ENVIO_PUBLIC_URL?.trim();
  if (!publicUrl) {
    throw new MelhorEnvioConfigError(
      'MELHOR_ENVIO_PUBLIC_URL deve ser configurada para renovar o token OAuth.',
    );
  }
  try {
    const url = new URL(publicUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new TypeError('unsupported protocol');
    }
  } catch (err) {
    if (!(err instanceof TypeError)) throw err;
    throw new MelhorEnvioConfigError('MELHOR_ENVIO_PUBLIC_URL deve ser uma URL absoluta válida.');
  }
}

const defaultProcessDeps: MelhorEnvioProcessDeps = {
  async findPedidoByLabel(db, labelId) {
    if (!labelId.includes('/') && labelId.length <= 500) {
      const vinculo = await etiquetaIncidenteCollection.docRef(db, {}, labelId).get();
      if (vinculo.exists) {
        const { pedidoId, incidenteId, intFreteId, operacao } = etiquetaIncidenteCollection.parse(
          vinculo.data(),
        );
        const snap = await incidenteCollection.docRef(db, { pedidoId }, incidenteId).get();
        const freight = snap.exists
          ? incidenteCollection.parseRead(snap.data()).resolucao?.frete
          : null;
        if (
          !snap.updateTime ||
          freight?.printLabelId !== labelId ||
          intFreteIdFromOuterRef(freight.integracaoFreteOuterRef) !== intFreteId
        )
          return null;
        return {
          id: pedidoId,
          incidenteId,
          codigo: operacao === 'codigo',
          data: { freteInicial: freight },
          updateTime: snap.updateTime,
        };
      }
    }
    const snap = await pedidoCollection
      .ref(db, {})
      .where('freteInicial.printLabelId', '==', labelId)
      .limit(1)
      .get();
    const doc = snap.docs[0];
    return doc ? { id: doc.id, data: doc.data(), updateTime: doc.updateTime } : null;
  },
  async loadCurrentLabel(db, intFreteId, labelId) {
    requireMelhorEnvioNotificationRuntimeConfig();
    const { loadMelhorEnvioContext } = await import('./melhorEnvio');
    const ctx = await loadMelhorEnvioContext(db, intFreteId);
    return ctx.api.getOrder(labelId);
  },
  async updatePedido(db, pedido, patch) {
    if (pedido.incidenteId) {
      const campos: Record<string, unknown> = { ultimaModificacao: nowMicros() };
      for (const [key, value] of Object.entries(patch))
        campos[key.replace('freteInicial.', 'resolucao.frete.')] = value;
      // All incident-only fields above are scoped to the bound resolution.
      await incidenteCollection
        .docRef(db, { pedidoId: pedido.id }, pedido.incidenteId)
        .update(campos, { lastUpdateTime: pedido.updateTime });
      return;
    }
    await pedidoCollection.docRef(db, {}, pedido.id).update(patch, {
      lastUpdateTime: pedido.updateTime,
    });
  },
};

export type MelhorEnvioProcessDetail =
  | 'estado-e-rastreio-atualizados'
  | 'estado-atualizado'
  | 'rastreio-atualizado'
  | 'sem-alteracao'
  | 'estado-terminal'
  | 'released'
  | 'pending'
  | 'label-ausente'
  | 'label-desconhecida'
  | 'status-nao-mapeado'
  | 'integracao-ausente-ou-invalida'
  | 'integracao-nao-configurada'
  | 'oauth-reconectar'
  | 'etiqueta-indisponivel';

export type MelhorEnvioProcessOutcome =
  | {
      kind: 'applied';
      detail: Extract<
        MelhorEnvioProcessDetail,
        'estado-e-rastreio-atualizados' | 'estado-atualizado' | 'rastreio-atualizado'
      >;
      pedidoId: string;
      estado: string | null;
      providerStatusEfetivo: string;
    }
  | {
      kind: 'noop';
      detail: Extract<
        MelhorEnvioProcessDetail,
        'sem-alteracao' | 'estado-terminal' | 'released' | 'pending'
      >;
      pedidoId?: string;
      estado?: string | null;
      providerStatusEfetivo?: string | null;
    }
  | {
      kind: 'dropped';
      detail: Extract<
        MelhorEnvioProcessDetail,
        'label-ausente' | 'label-desconhecida' | 'status-nao-mapeado'
      >;
      reason: string;
    }
  | {
      kind: 'deferred';
      detail: Extract<
        MelhorEnvioProcessDetail,
        | 'integracao-ausente-ou-invalida'
        | 'integracao-nao-configurada'
        | 'oauth-reconectar'
        | 'etiqueta-indisponivel'
      >;
      reason: string;
      pedidoId: string;
      estado: string | null;
      providerStatusEfetivo?: null;
    };

/** Tolerant read of the stored freight fields every status writer compares against. */
export function readFrete(data: unknown): {
  estado: string | null;
  codRastreio: string | null;
  integracaoFreteOuterRef: string | null;
} {
  const root = objectValue(data);
  const frete = objectValue(root?.freteInicial);
  return {
    estado: asString(frete?.estado),
    codRastreio: asString(frete?.codRastreio),
    integracaoFreteOuterRef: asString(frete?.integracaoFreteOuterRef),
  };
}

/** The `int_frete` id a pedido's stored outerRef names, or null for any other shape. */
export function intFreteIdFromOuterRef(outerRef: string | null): string | null {
  const canonical = toOuterRefOrNull(outerRef);
  if (!canonical) return null;
  const { collection, id } = parseRef(canonical);
  return collection === 'int_frete' ? id : null;
}

export class MelhorEnvioRemoteStateUnavailableError extends Error {
  constructor(status: string | null) {
    super(`Situação atual da etiqueta ainda não acionável: ${status ?? '(ausente)'}.`);
    this.name = 'MelhorEnvioRemoteStateUnavailableError';
  }
}

async function loadAuthoritativeLabel(
  db: Firestore,
  deps: MelhorEnvioProcessDeps,
  pedido: PedidoMatch,
  intFreteId: string,
  labelId: string,
  estado: string | null,
): Promise<
  | { loaded: true; order: Order }
  | { loaded: false; outcome: Extract<MelhorEnvioProcessOutcome, { kind: 'deferred' }> }
> {
  try {
    return { loaded: true, order: await deps.loadCurrentLabel(db, intFreteId, labelId) };
  } catch (err) {
    if (err instanceof MelhorEnvioContaNotConfiguredError) {
      return {
        loaded: false,
        outcome: {
          kind: 'deferred',
          detail: 'integracao-nao-configurada',
          reason: 'A integração Melhor Envio associada ao pedido não está disponível.',
          pedidoId: pedido.id,
          estado,
        },
      };
    }
    if (err instanceof MelhorEnvioReauthRequiredError) {
      return {
        loaded: false,
        outcome: {
          kind: 'deferred',
          detail: 'oauth-reconectar',
          reason: 'A conta Melhor Envio precisa ser reconectada.',
          pedidoId: pedido.id,
          estado,
        },
      };
    }
    if (err instanceof MelhorEnvioHttpError && [401, 403, 404].includes(err.status)) {
      return {
        loaded: false,
        outcome: {
          kind: 'deferred',
          detail: 'etiqueta-indisponivel',
          reason: `A etiqueta não pôde ser consultada no Melhor Envio (HTTP ${err.status}).`,
          pedidoId: pedido.id,
          estado,
        },
      };
    }
    throw err;
  }
}

function effectiveProviderStatus(payload: MelhorEnvioNotificationPayload): string | null {
  return payload.providerStatus ?? payload.event?.replace(/^order\./, '') ?? null;
}

/** Deterministic channel processing. Infrastructure failures throw. */
export async function processMelhorEnvioNotification(
  db: Firestore,
  payload: MelhorEnvioNotificationPayload,
  deps: MelhorEnvioProcessDeps = defaultProcessDeps,
): Promise<MelhorEnvioProcessOutcome> {
  if (!payload.labelId) {
    return { kind: 'dropped', detail: 'label-ausente', reason: 'labelId ausente' };
  }

  const providerStatus = effectiveProviderStatus(payload);
  // A label that has not left the sender yet: nothing to change on the pedido,
  // and no reason to spend a Firestore query or a Melhor Envio call finding out.
  if (ehStatusMeAntesDaPostagem(providerStatus)) {
    return { kind: 'noop', detail: providerStatus };
  }
  if (!meStatusToEstadoFrete(providerStatus)) {
    return {
      kind: 'dropped',
      detail: 'status-nao-mapeado',
      reason: `status do Melhor Envio não mapeado: ${providerStatus ?? '(ausente)'}`,
    };
  }

  const pedido = await deps.findPedidoByLabel(db, payload.labelId);
  if (!pedido) {
    return {
      kind: 'dropped',
      detail: 'label-desconhecida',
      reason: `nenhum pedido encontrado para a etiqueta ${payload.labelId}`,
    };
  }

  const frete = readFrete(pedido.data);
  const intFreteId = intFreteIdFromOuterRef(frete.integracaoFreteOuterRef);
  if (!intFreteId) {
    return {
      kind: 'deferred',
      detail: 'integracao-ausente-ou-invalida',
      reason: 'O pedido não possui uma referência válida para a integração Melhor Envio.',
      pedidoId: pedido.id,
      estado: frete.estado,
    };
  }

  const currentLabel = await loadAuthoritativeLabel(
    db,
    deps,
    pedido,
    intFreteId,
    payload.labelId,
    frete.estado,
  );
  if (!currentLabel.loaded) return currentLabel.outcome;
  const providerStatusEfetivo = asString(currentLabel.order.status);
  if (!providerStatusEfetivo) throw new MelhorEnvioRemoteStateUnavailableError(null);
  const target = meStatusToEstadoFrete(providerStatusEfetivo);
  if (!target) throw new MelhorEnvioRemoteStateUnavailableError(providerStatusEfetivo);

  const isTerminal = ehEstadoFreteTerminal(frete.estado);
  const patch: Record<string, unknown> = {};
  if (!isTerminal && frete.estado !== target) patch['freteInicial.estado'] = target;
  const order = currentLabel.order;
  // A retried webhook can carry an older tracking value. Only trust the
  // current order for incident shipments, especially the customer-facing code.
  const tracking = asString(order.tracking) ?? (pedido.incidenteId ? null : payload.tracking);
  if (pedido.incidenteId) {
    if (order.id !== payload.labelId) throw new MelhorEnvioRemoteStateUnavailableError(null);
    const stored = objectValue(objectValue(pedido.data)?.freteInicial);
    if (order.generated_at && stored?.geradoEm !== order.generated_at)
      patch['freteInicial.geradoEm'] = order.generated_at;
    if (order.generated_at && stored?.compraPendente) patch['freteInicial.compraPendente'] = false;
    if (pedido.codigo && order.expired_at && stored?.validadeCodigo !== order.expired_at)
      patch['freteInicial.validadeCodigo'] = order.expired_at;
    if (pedido.codigo && tracking && stored?.codigoDevolucao !== tracking)
      patch['freteInicial.codigoDevolucao'] = tracking;
  }
  if (tracking != null && frete.codRastreio !== tracking) {
    patch['freteInicial.codRastreio'] = tracking;
  }

  if (Object.keys(patch).length === 0) {
    return {
      kind: 'noop',
      detail: isTerminal ? 'estado-terminal' : 'sem-alteracao',
      pedidoId: pedido.id,
      estado: frete.estado,
      providerStatusEfetivo,
    };
  }

  await deps.updatePedido(db, pedido, patch);
  const changedEstado = 'freteInicial.estado' in patch;
  const changedTracking = 'freteInicial.codRastreio' in patch;
  const detail = changedEstado
    ? changedTracking
      ? 'estado-e-rastreio-atualizados'
      : 'estado-atualizado'
    : 'rastreio-atualizado';
  return {
    kind: 'applied',
    detail,
    pedidoId: pedido.id,
    estado: changedEstado ? target : frete.estado,
    providerStatusEfetivo,
  };
}

export interface MelhorEnvioTaskResult {
  outcome: 'done' | 'failed' | 'parked' | 'dropped' | 'deferred';
  labelId?: string;
  pedidoId?: string;
  estado?: string | null;
  kind?: MelhorEnvioProcessOutcome['kind'];
  detail?: MelhorEnvioProcessDetail;
  providerStatusEfetivo: string | null;
}

function pipelineFor(deps: MelhorEnvioProcessDeps) {
  return defineNotificationPipeline<MelhorEnvioNotificationPayload, MelhorEnvioProcessOutcome>({
    channel: 'melhor-envio',
    collection: notificacaoMelhorEnvioCollection,
    taskSchema: melhorEnvioNotificationTaskSchema,
    docIdOf: notificationDocId,
    dedupKeyOf: notificationKey,
    toDocFields: (payload) => normalizeMelhorEnvioNotification(payload),
    fromDoc: (parsed, raw) => {
      const source = objectValue(parsed) ?? raw;
      const result = melhorEnvioNotificationTaskSchema.safeParse(source);
      if (!result.success) {
        throw new Error('Notificação Melhor Envio corrompida: campos inválidos');
      }
      return result.data;
    },
    graduateDeferredTransientErrors: true,
    process: (db, payload) => processMelhorEnvioNotification(db, payload, deps),
    toDisposition: (outcome): NotificationDisposition => {
      if (outcome.kind === 'dropped') {
        return { kind: 'drop', reason: outcome.reason, label: outcome.detail };
      }
      if (outcome.kind === 'deferred') {
        return { kind: 'defer', reason: outcome.reason };
      }
      return { kind: 'resolve', label: outcome.detail };
    },
  });
}

const basePipeline = pipelineFor(defaultProcessDeps);

export function persistNotificationFailure(
  db: Firestore,
  payload: MelhorEnvioNotificationPayload,
  erro: string,
): Promise<void> {
  return basePipeline.persistFailure(db, payload, erro);
}

export async function handleNotificationTask(
  db: Firestore,
  data: unknown,
  retryCount: number,
  deps: MelhorEnvioProcessDeps = defaultProcessDeps,
): Promise<MelhorEnvioTaskResult> {
  const result = await pipelineFor(deps).handleTask(db, data, retryCount);
  const pedidoId = result.result && 'pedidoId' in result.result ? result.result.pedidoId : null;
  const estado = result.result && 'estado' in result.result ? result.result.estado : null;
  const providerStatusEfetivo =
    result.result && 'providerStatusEfetivo' in result.result
      ? result.result.providerStatusEfetivo
      : null;
  return {
    outcome: result.outcome,
    ...(result.payload?.labelId ? { labelId: result.payload.labelId } : {}),
    ...(pedidoId != null ? { pedidoId } : {}),
    ...(estado != null ? { estado } : {}),
    providerStatusEfetivo: providerStatusEfetivo ?? null,
    ...(result.result ? { kind: result.result.kind, detail: result.result.detail } : {}),
  };
}

export function reprocessNotifications(
  db: Firestore,
  opts: ReprocessOptions = {},
  deps: MelhorEnvioProcessDeps = defaultProcessDeps,
): Promise<ReprocessResult> {
  return pipelineFor(deps).reprocess(db, opts);
}

export function reprocessDeferredNotifications(
  db: Firestore,
  opts: ReprocessOptions = {},
  deps: MelhorEnvioProcessDeps = defaultProcessDeps,
): Promise<ReprocessResult> {
  return pipelineFor(deps).reprocessDeferred(db, opts);
}
