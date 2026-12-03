/**
 * The pure rules, the copy and the per-browser hold of the pedido screen's
 * "Reenviar NF-e à Amazon" (master plan step 21, over the step-14 route
 * `POST /api/marketplace/amazon/enviar-nfe`, the client's `enviarNfe`).
 * No React here: the component reads these.
 *
 * ## The rule: one re-drive, then wait
 *
 * The route ENQUEUES one unnamed NF-e upload task and calls nothing at Amazon,
 * and the task reads Amazon's invoice status before it submits. That read does
 * not make a repeat harmless: Amazon's status lags a submit by about 3 minutes,
 * so a second re-drive inside that lag most likely SUBMITS THE NOTE AGAIN. So
 * the operator re-drives ONCE (after a 500 too) and then waits. The button
 * enforces it with two holds, both per browser:
 *
 * - the CLICK hold: the click instant is written to `localStorage` (and to
 *   memory, for a browser whose storage is blocked) BEFORE the request, and the
 *   button stays disabled until {@link ESPERA_REENVIO_NFE_AMAZON_MS} after it —
 *   the call's own `longo` deadline (every enqueue this click can cause lands
 *   by then) plus {@link JANELA_REENVIO_NFE_AMAZON_MS}. One rule covers a 202,
 *   an unknown outcome, a reload or a tab closed mid-flight. Only an answer
 *   that PROVES nothing was enqueued releases it, and only the mark that click
 *   wrote (compare-and-delete: a newer click's mark stays);
 * - the AUTHORIZATION hold: the write that turns a note `aprovada` already
 *   enqueues its upload with no delay, so a click in the minutes after it is
 *   the likeliest double submit. While the pedido's latest NF-e is `aprovada`,
 *   the button stays disabled until {@link JANELA_REENVIO_NFE_AMAZON_MS} after
 *   the later of its `data_autorizacao` and its `ultima_modificacao`
 *   ({@link autorizacaoDaNfeAmazon}). It is read from the SAME latest-NF-e
 *   query the pedido form already keeps live
 *   ({@link consultaNfeMaisRecenteDoPedido}), which the Firestore SDK serves
 *   from that one listener: no read is added.
 *
 * Both are checked at render (the button disabled, its tooltip naming when it
 * comes back) AND again at click time, which re-reads the storage (another tab
 * of this browser may have clicked since the render).
 *
 * ## Where the button is offered ({@link podeOferecerReenvioNfeAmazon})
 *
 * A saída whose freight block is Amazon's, on a DENY-list of freight estados.
 * The order import reaches each denied estado only once Amazon no longer needs
 * the note: `fulfillment` is Amazon's own warehouse (the task ends log-only);
 * `aguardandoAgendamento` follows Amazon's acceptance of the note (or its
 * "not required"); `aguardandoPostagem` follows the scheduling; a
 * `despachoNegado` implies a label existed; and every goods-out estado
 * (`ESTADOS_FRETE_MERCADORIA_FORA`) comes later still. A re-drive there costs
 * the route's reads, two tasks and a few Amazon calls for nothing. Every other
 * estado stays offered — `aguardandoNFe`, `error` (a re-drive is how a stale
 * error clears after a fix in Seller Central), `iniciado`, `cancelado` (the
 * route enqueues a cancelled sale on purpose, for its incidente) and any value
 * this build does not know, a legacy one included.
 *
 * ## Not built
 *
 * - No guard across browsers or operators: the holds live in one browser. The
 *   modal states the rule; only a backend-side task name could enforce it.
 * - A merchant-fulfilled order whose STORED programs say it is not Delivery by
 *   Amazon keeps the button: the predicate that reads those programs lives in
 *   `apps/amazon`, and a second copy here is forbidden. A click there is a 202
 *   whose task ends log-only, and such an order never raises the NF-e aviso the
 *   modal tells the operator to follow.
 * - No pre-check of which note the route would pick, no status read and no
 *   polling after a 202: the route answers those (a refusal enqueues nothing).
 */
import type { FirebaseError } from 'firebase/app';
import type { Firestore, Query } from 'firebase/firestore';
import { z } from 'zod';
import { coerceToMillis } from '@delfrance/core/datetime';
import { buildQuery, limit, orderByField } from '@delfrance/data';
import {
  ESTADO_FRETE,
  ESTADO_NFE,
  ESTADOS_FRETE_MERCADORIA_FORA,
  INTEGRACAO_FRETE,
  type EstadoFrete,
  type NotaFiscalEletronica,
  type Pedido,
} from '@delfrance/schemas';

import { nfeCollection } from '@/lib/data/nfeCollection';
import { formatarInstanteJob } from '@/lib/marketplace/contaJobs/cadencia';

import { PRAZO_REENVIO_NFE_AMAZON_MS } from './client';
import {
  AmazonBackendError,
  AmazonRedeError,
  AmazonTempoEsgotadoError,
  MENSAGEM_REENVIO_NFE_AMAZON_AGUARDE,
  mensagemErroEnvioNfeAmazon,
  reenvioNfeIncerto,
} from './erros';

/* -------------------------------------------------------------------------- */
/*                                  The holds                                 */
/* -------------------------------------------------------------------------- */

/**
 * The wait after a submit before a re-drive may follow it: Amazon's
 * read-after-write lag (about 3 minutes) plus room — the route's own
 * documented "wait about 5 minutes".
 */
export const JANELA_REENVIO_NFE_AMAZON_MS = 300_000;

/**
 * The CLICK hold: the re-drive's `longo` deadline (after it, every enqueue the
 * click can cause has landed) plus {@link JANELA_REENVIO_NFE_AMAZON_MS}.
 * Derived, so a raise of the deadline (forced by the #1094 ceiling guard when
 * the backend's timeout rises) raises the hold with it.
 */
export const ESPERA_REENVIO_NFE_AMAZON_MS =
  PRAZO_REENVIO_NFE_AMAZON_MS.longo + JANELA_REENVIO_NFE_AMAZON_MS;

/** The click hold in whole minutes, rounded UP, as the copy states it. */
const MINUTOS_DA_ESPERA = Math.ceil(ESPERA_REENVIO_NFE_AMAZON_MS / 60_000);

/** The authorization hold in whole minutes, rounded UP, as the copy states it. */
const MINUTOS_DA_JANELA = Math.ceil(JANELA_REENVIO_NFE_AMAZON_MS / 60_000);

/** The AUTHORIZATION hold of the pedido's latest NF-e (epoch ms). */
export interface AutorizacaoNfeAmazon {
  /** The note's `data_autorizacao`: SEFAZ's authorization instant, the one the tooltip names. */
  readonly autorizadaEm: number;
  /**
   * When the hold ends: {@link JANELA_REENVIO_NFE_AMAZON_MS} after the LATER of
   * `autorizadaEm` and the note's `ultima_modificacao`.
   */
  readonly fim: number;
}

/**
 * The AUTHORIZATION hold, or `null` when there is none: the pedido's latest
 * NF-e (`nfeMaisRecente`, the first row of {@link consultaNfeMaisRecenteDoPedido})
 * is `aprovada` with an authorization instant.
 *
 * ⚠️ The window runs from the LATER of `data_autorizacao` and
 * `ultima_modificacao`. The upload is enqueued by the WRITE that turns the note
 * `aprovada`, while `data_autorizacao` is SEFAZ's receipt instant: an
 * asynchronous consult or a duplicidade recovery persists the approval minutes
 * (or hours) after it, and a window from `data_autorizacao` alone would have
 * ended before the trigger's own upload was queued. A later rewrite of the
 * note only lengthens the hold — the safe direction.
 *
 * Both instants go through `coerceToMillis`: a note the schema could not parse
 * reaches here RAW (an ISO string, or µs), and a µs value taken for ms would
 * hold the button for millennia. A note in any other estado, one with no
 * authorization instant, or no note at all ⇒ `null`. The caller compares
 * `fim` with its own clock.
 */
export function autorizacaoDaNfeAmazon(
  nfeMaisRecente:
    | Pick<NotaFiscalEletronica, 'estado' | 'data_autorizacao' | 'ultima_modificacao'>
    | null
    | undefined,
): AutorizacaoNfeAmazon | null {
  if (nfeMaisRecente === null || nfeMaisRecente === undefined) return null;
  if (nfeMaisRecente.estado !== ESTADO_NFE.aprovada) return null;
  const autorizadaEm = coerceToMillis(nfeMaisRecente.data_autorizacao);
  if (autorizadaEm === null) return null;
  const gravadaEm = coerceToMillis(nfeMaisRecente.ultima_modificacao) ?? autorizadaEm;
  return {
    autorizadaEm,
    fim: Math.max(autorizadaEm, gravadaEm) + JANELA_REENVIO_NFE_AMAZON_MS,
  };
}

/** The hold that ends LATER, with what its tooltip names. */
export type EsperaReenvioNfeAmazon =
  /** The click hold: `em` is the click instant, `fim` = `em` + the click hold. */
  | { readonly motivo: 'clique'; readonly em: number; readonly fim: number }
  /** The authorization hold: `autorizadaEm` is the note's authorization instant. */
  | { readonly motivo: 'autorizacao'; readonly autorizadaEm: number; readonly fim: number };

/**
 * Of the click mark (`marcaEm`, the click instant) and the authorization hold
 * (`autorizacaoNfe`, from {@link autorizacaoDaNfeAmazon}), the hold that ends
 * later — a tie goes to the click — or `null` when there is neither. It reads
 * no clock: the button is held while the answer's `fim` is in the caller's
 * future.
 */
export function esperaReenvioNfeAmazon(
  marcaEm: number | null,
  autorizacaoNfe: AutorizacaoNfeAmazon | null,
): EsperaReenvioNfeAmazon | null {
  const clique =
    marcaEm === null
      ? null
      : ({ motivo: 'clique', em: marcaEm, fim: marcaEm + ESPERA_REENVIO_NFE_AMAZON_MS } as const);
  const autorizacao =
    autorizacaoNfe === null
      ? null
      : ({
          motivo: 'autorizacao',
          autorizadaEm: autorizacaoNfe.autorizadaEm,
          fim: autorizacaoNfe.fim,
        } as const);
  if (clique === null) return autorizacao;
  if (autorizacao === null) return clique;
  return autorizacao.fim > clique.fim ? autorizacao : clique;
}

/**
 * The text of a hold (the button's tooltip, and the notice a click inside it
 * gets): when the hold began and when the button comes back, in São Paulo time
 * (`formatarInstanteJob`).
 */
export function textoEsperaReenvioNfeAmazon(espera: EsperaReenvioNfeAmazon): string {
  if (espera.motivo === 'clique') {
    return (
      `Reenvio pedido em ${formatarInstanteJob(espera.em)}. O botão volta em ` +
      `${formatarInstanteJob(espera.fim)}: um segundo reenvio antes disso pode enviar a mesma ` +
      'NF-e duas vezes à Amazon.'
    );
  }
  return (
    `NF-e autorizada em ${formatarInstanteJob(espera.autorizadaEm)}: o ERP já está enviando a ` +
    `nota à Amazon. O reenvio volta em ${formatarInstanteJob(espera.fim)}.`
  );
}

/* -------------------------------------------------------------------------- */
/*                    The click hold's store (this browser)                    */
/* -------------------------------------------------------------------------- */

/**
 * The `localStorage` key: ONE JSON map `{ [pedidoId]: clickMs }` for every
 * pedido, pruned of expired marks on every write.
 */
export const CHAVE_REENVIO_NFE_AMAZON = 'delfrance:amazon:reenvio-nfe';

/**
 * The marks this tab wrote, ALWAYS mirrored here: a browser whose storage is
 * blocked or full still holds the button in this tab.
 */
const memoria = new Map<string, number>();

/** The stored map's outer shape; each value is then kept only when it is a finite number. */
const marcasArmazenadasSchema = z.record(z.string(), z.unknown());

/** Whether a mark made at `em` still holds at `agoraMs`. */
function marcaViva(em: number, agoraMs: number): boolean {
  return agoraMs < em + ESPERA_REENVIO_NFE_AMAZON_MS;
}

/** Drop every mark that no longer holds at `agoraMs`. */
function podar(marcas: Map<string, number>, agoraMs: number): void {
  for (const [pedidoId, em] of marcas) {
    if (!marcaViva(em, agoraMs)) marcas.delete(pedidoId);
  }
}

/**
 * The browser's `localStorage`, or `null` on the server or when the browser
 * refuses it (even reading the property can throw a `DOMException` when site
 * data is blocked).
 */
function armazenamento(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch (err) {
    if (err instanceof DOMException) return null;
    throw err;
  }
}

/**
 * The stored marks, or `null` when the storage cannot be read. A corrupted
 * text or a value off the shape is no mark (never an error): this map is only
 * ever written by this module.
 */
function lerArmazenadas(): Map<string, number> | null {
  const local = armazenamento();
  if (local === null) return null;
  let texto: string | null;
  try {
    texto = local.getItem(CHAVE_REENVIO_NFE_AMAZON);
  } catch (err) {
    if (err instanceof DOMException) return null;
    throw err;
  }
  const marcas = new Map<string, number>();
  if (texto === null) return marcas;
  let bruto: unknown;
  try {
    bruto = JSON.parse(texto);
  } catch (err) {
    if (err instanceof SyntaxError) return marcas;
    throw err;
  }
  const lido = marcasArmazenadasSchema.safeParse(bruto);
  if (!lido.success) return marcas;
  for (const [pedidoId, em] of Object.entries(lido.data)) {
    if (typeof em === 'number' && Number.isFinite(em)) marcas.set(pedidoId, em);
  }
  return marcas;
}

/** Write the marks back (or remove the key when none is left); a refused write is dropped. */
function gravarArmazenadas(marcas: Map<string, number>): void {
  const local = armazenamento();
  if (local === null) return;
  try {
    if (marcas.size === 0) local.removeItem(CHAVE_REENVIO_NFE_AMAZON);
    else local.setItem(CHAVE_REENVIO_NFE_AMAZON, JSON.stringify(Object.fromEntries(marcas)));
  } catch (err) {
    // A full or blocked storage: the memory mirror still holds this tab.
    if (err instanceof DOMException) return;
    throw err;
  }
}

/**
 * The click instant of the pedido's LIVE click hold at `agoraMs` — the later
 * of this tab's mark and the stored one (another tab, or a reload) — or `null`
 * when neither holds any more.
 */
export function lerReenvioNfeAmazon(pedidoId: string, agoraMs: number): number | null {
  const candidatas: number[] = [];
  const naMemoria = memoria.get(pedidoId);
  if (naMemoria !== undefined) candidatas.push(naMemoria);
  const armazenada = lerArmazenadas()?.get(pedidoId);
  if (armazenada !== undefined) candidatas.push(armazenada);
  const vivas = candidatas.filter((em) => marcaViva(em, agoraMs));
  return vivas.length === 0 ? null : Math.max(...vivas);
}

/**
 * Mark a re-drive of the pedido clicked at `emMs` — BEFORE its request leaves,
 * so a reload or a closed tab mid-flight still finds it. Writes memory and
 * storage, pruning expired marks from both.
 */
export function marcarReenvioNfeAmazon(pedidoId: string, emMs: number): void {
  podar(memoria, emMs);
  memoria.set(pedidoId, emMs);
  const marcas = lerArmazenadas();
  if (marcas === null) return;
  podar(marcas, emMs);
  marcas.set(pedidoId, emMs);
  gravarArmazenadas(marcas);
}

/**
 * Release the mark a REFUSED re-drive wrote at `emMs` — compare-and-delete:
 * only when the stored instant is still that one, so a newer click's mark
 * (another tab) stays.
 */
export function desmarcarReenvioNfeAmazon(pedidoId: string, emMs: number): void {
  if (memoria.get(pedidoId) === emMs) memoria.delete(pedidoId);
  const marcas = lerArmazenadas();
  if (marcas === null || marcas.get(pedidoId) !== emMs) return;
  marcas.delete(pedidoId);
  podar(marcas, emMs);
  gravarArmazenadas(marcas);
}

/** TESTS ONLY: forget this module's in-memory marks. */
export function __resetReenvioNfeAmazonMemoria(): void {
  memoria.clear();
}

/* -------------------------------------------------------------------------- */
/*                               Where it is offered                          */
/* -------------------------------------------------------------------------- */

/**
 * The freight estados that never offer the re-drive (module header): Amazon's
 * own warehouse, the estados the order import reaches only once Amazon no
 * longer needs the note, and every goods-out estado.
 */
export const ESTADOS_SEM_REENVIO_NFE_AMAZON: ReadonlySet<EstadoFrete> = new Set<EstadoFrete>([
  ESTADO_FRETE.fulfillment,
  ESTADO_FRETE.aguardandoAgendamento,
  ESTADO_FRETE.aguardandoPostagem,
  ESTADO_FRETE.despachoNegado,
  ...ESTADOS_FRETE_MERCADORIA_FORA,
]);

/**
 * What the gate reads of the pedido: the live document the edit screen already
 * holds. ⚠️ Either key may be ABSENT: a stored pedido the schema cannot parse
 * reaches the screen RAW (`parseSoftRead`), without the schema's `.default()`s.
 */
export type PedidoParaReenvioNfeAmazon = Partial<Pick<Pedido, 'ehSaida' | 'freteInicial'>>;

/**
 * Whether the pedido screen offers the re-drive at all: a saída (a legacy
 * document with no `ehSaida` counts as one, as the schema's default does),
 * whose freight block is Amazon's (an absent block is none), and whose freight
 * estado is not in {@link ESTADOS_SEM_REENVIO_NFE_AMAZON}. An estado this
 * build does not know stays offered: the route answers what it cannot take.
 */
export function podeOferecerReenvioNfeAmazon(pedido: PedidoParaReenvioNfeAmazon): boolean {
  if (pedido.ehSaida === false) return false;
  const frete = pedido.freteInicial ?? null;
  if (frete === null || frete.externalOptionIntegracao !== INTEGRACAO_FRETE.amazon) return false;
  return !ESTADOS_SEM_REENVIO_NFE_AMAZON.has(frete.estado);
}

/**
 * The pedido's latest NF-e, built EXACTLY as the pedido form builds its own
 * (`PedidoForm`'s NF-e lock, and the `/pedidos` NF column's `useLatestNfe`):
 * `pedidos/{pedidoId}/nfev4` by `ultima_modificacao` descending, one document.
 *
 * ⚠️ It must stay EQUAL to theirs: the Firestore SDK joins an equal query to
 * the listener already open on the same page, so the authorization hold reads
 * nothing extra. A drift costs a second listener and its reads on every Amazon
 * pedido page (never correctness); the unit test pins the shape with
 * `queryEqual`.
 */
export function consultaNfeMaisRecenteDoPedido(
  db: Firestore,
  pedidoId: string,
): Query<NotaFiscalEletronica> {
  return buildQuery(nfeCollection.ref(db, { pedidoId }), [
    orderByField('ultima_modificacao', 'desc'),
    limit(1),
  ]);
}

/* -------------------------------------------------------------------------- */
/*                                   The copy                                 */
/* -------------------------------------------------------------------------- */

/** The button, and the confirmation modal's title. */
export const ROTULO_REENVIO_NFE_AMAZON = 'Reenviar NF-e à Amazon';

/** The modal's confirm button. */
export const ROTULO_CONFIRMAR_REENVIO_NFE_AMAZON = 'Reenviar';

/**
 * The modal's two paragraphs: the upload is automatic and when to re-drive;
 * then the rule and both holds.
 */
export const PARAGRAFOS_MODAL_REENVIO_NFE_AMAZON = [
  'O ERP envia a NF-e autorizada à Amazon automaticamente. Use o reenvio quando o aviso de ' +
    'envio de NF-e deste pedido pedir, ou depois de corrigir o que impediu o envio.',
  `Reenvie uma vez e aguarde. Nos ${String(MINUTOS_DA_JANELA)} minutos seguintes à autorização ` +
    'da NF-e o ERP já está enviando a nota, e depois de um reenvio o botão fica bloqueado neste ' +
    `navegador por cerca de ${String(MINUTOS_DA_ESPERA)} minutos: um segundo envio nesses ` +
    'intervalos pode mandar a mesma NF-e duas vezes à Amazon.',
] as const;

/** The title of every notification the re-drive raises. */
export const TITULO_NOTIFICACAO_REENVIO_NFE_AMAZON = 'Reenvio da NF-e à Amazon';

/** The tooltip while the pedido's NF-e emission is blocked (the route's 409 `emissao-bloqueada`). */
export const MENSAGEM_REENVIO_NFE_EMISSAO_BLOQUEADA = 'Emissão de NF-e bloqueada para este pedido';

/** The tooltip while the pedido's latest-NF-e snapshot loads (the button is held meanwhile). */
export const MENSAGEM_REENVIO_NFE_CARREGANDO = 'Carregando a NF-e do pedido…';

/**
 * A 202. ⚠️ "Enfileirado", never "enviado": the task decides minutes later, from
 * fresh reads, whether anything is submitted, and an outcome that raises no
 * aviso is visible only in the backend's logs — so the exit is Seller Central.
 */
export const MENSAGEM_REENVIO_NFE_ENFILEIRADO =
  'Reenvio enfileirado — a NF-e ainda não foi enviada. O ERP consulta a Amazon e envia a nota ' +
  'se ela ainda não tiver sido aceita. Em alguns minutos o aviso de envio de NF-e do pedido é ' +
  'atualizado, ou resolvido se a Amazon aceitar a nota; se nada mudar, confira o pedido na ' +
  `Seller Central. O reenvio fica bloqueado neste navegador por cerca de ${String(MINUTOS_DA_ESPERA)} minutos.`;

/** A failure the click handler does not recognise: its outcome is unknown, so it waits too. */
export const MENSAGEM_REENVIO_NFE_FALHOU = `Não foi possível confirmar o reenvio da NF-e. ${MENSAGEM_REENVIO_NFE_AMAZON_AGUARDE}`;

/* -------------------------------------------------------------------------- */
/*                         What a failed click turns into                     */
/* -------------------------------------------------------------------------- */

/**
 * The failures {@link desfechoDaFalhaDoReenvioNfeAmazon} describes; anything
 * else is logged. The click handler narrows to them with its own `instanceof`
 * checks: the generic-catch lint reads those syntactically, so no type-guard
 * helper can stand in for them.
 */
export type FalhaConhecidaReenvioNfeAmazon = AmazonBackendError | AmazonRedeError | FirebaseError;

/** What a failed re-drive shows, and whether its click hold stays. */
export interface DesfechoFalhaReenvioNfeAmazon {
  /**
   * `true`: the request may have enqueued, so the click hold STAYS and the copy
   * asks for the wait. `false`: a refusal that proves nothing was enqueued, so
   * the hold is released.
   */
  readonly incerto: boolean;
  readonly mensagem: string;
}

const MENSAGEM_REENVIO_NFE_TEMPO_ESGOTADO = `O backend da Amazon não respondeu a tempo. ${MENSAGEM_REENVIO_NFE_AMAZON_AGUARDE}`;

const MENSAGEM_REENVIO_NFE_REDE =
  'A conexão com o backend da Amazon caiu antes da resposta. ' +
  MENSAGEM_REENVIO_NFE_AMAZON_AGUARDE;

/** The ID token could not be read: the request never left, so nothing was sent. */
const MENSAGEM_REENVIO_NFE_SESSAO =
  'Não foi possível confirmar sua sessão para falar com o backend da Amazon; nada foi ' +
  'enviado. Recarregue a página.';

/**
 * A failed re-drive, in order:
 *
 * 1. a non-2xx or an unreadable 2xx ({@link AmazonBackendError}) ⇒
 *    `reenvioNfeIncerto` and `mensagemErroEnvioNfeAmazon` (`erros.ts`);
 * 2. our deadline ({@link AmazonTempoEsgotadoError}, narrowed BEFORE its
 *    parent) ⇒ unknown: the request may have reached the route;
 * 3. the network ({@link AmazonRedeError}) ⇒ unknown, for the same reason;
 * 4. a token failure (`FirebaseError`, raised before any request) ⇒ a refusal:
 *    nothing was sent.
 */
export function desfechoDaFalhaDoReenvioNfeAmazon(
  err: FalhaConhecidaReenvioNfeAmazon,
): DesfechoFalhaReenvioNfeAmazon {
  if (err instanceof AmazonBackendError) {
    return { incerto: reenvioNfeIncerto(err), mensagem: mensagemErroEnvioNfeAmazon(err) };
  }
  if (err instanceof AmazonTempoEsgotadoError) {
    return { incerto: true, mensagem: MENSAGEM_REENVIO_NFE_TEMPO_ESGOTADO };
  }
  if (err instanceof AmazonRedeError) return { incerto: true, mensagem: MENSAGEM_REENVIO_NFE_REDE };
  return { incerto: false, mensagem: MENSAGEM_REENVIO_NFE_SESSAO };
}
