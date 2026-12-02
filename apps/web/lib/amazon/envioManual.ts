/**
 * What the Amazon `/produtos` push providers share — the manual stock push
 * (`lib/marketplace/estoque/providers/amazon.ts`, master plan step 12) and the
 * manual price push (`lib/marketplace/preco/providers/amazon.ts`, step 13),
 * whose route answers the stock push's very envelope
 * (`envioPrecoManualAmazonSchema` IS `envioEstoqueManualAmazonSchema`).
 *
 * Both routes call one conta with the whole selection and only ENQUEUE: one
 * task per SKU, named after the request's own reference. So both fail the same
 * ways before any per-listing row exists, and both answer rows in the same
 * terms. Written once here, parameterised by what differs per flow: the flow's
 * own code table (`desfechoDoCodigo`) and its "outcome unknown" sentence
 * (`sufixoIncerto`) — the `lib/shopee/falhaDoEnvio.ts` precedent.
 *
 * ## The ladder ({@link classificarFalhaDoEnvioManualAmazon}), in order
 *
 * 1. **cancel** — the caller's signal aborted AND the failure is the abort
 *    (either shape: {@link AmazonRedeError}, or the `DOMException`
 *    `AbortError` the client rethrows untouched) ⇒ no rows; the run reports the
 *    cancellation itself. Told apart by the SIGNAL, never by the error's shape,
 *    so a real network failure while nobody cancelled stays one;
 * 2. **an unreadable 2xx** ({@link AmazonRespostaInvalidaError}, narrowed
 *    BEFORE its parent) ⇒ `falha` + the suffix: the route may have queued every
 *    task it was about to describe;
 * 3. **a non-2xx** ({@link AmazonBackendError}):
 *    - a code of the flow's table ⇒ that outcome, with the BACKEND's sentence
 *      (it says nothing was queued and, for the limit, names the counts);
 *    - the read switch's reused `AMAZON_CHAMADAS_DESLIGADAS` ⇒ `nao-tentado`,
 *      with the ROUTE's sentence (the stock route's ends "…nada foi
 *      enfileirado."; the price route's says only that the calls are off). ⚠️ Never
 *      {@link mensagemErroAmazon} here: that is the conta panel's sentence;
 *    - `verifyCaller`'s coded families (`auth/…`, `app/…`) ⇒ `falha`, with
 *      {@link mensagemErroAmazon}'s session / deploy copy;
 *    - any other code (one a newer backend added) ⇒ `falha`, the backend's text;
 *    - no code ⇒ `falha`, {@link mensagemHttpEnvioManualAmazon}'s status copy,
 *      PLUS the suffix exactly when {@link repetivelAmazon} says the answer may
 *      be transient (a codeless 5xx other than 501): the route answers 500
 *      after part of a batch may already be on the queue. A 501 or a 4xx is not
 *      uncertain;
 * 4. **our deadline** ({@link AmazonTempoEsgotadoError}, narrowed BEFORE its
 *    parent) ⇒ `falha` `tempo-esgotado` + the suffix;
 * 5. **the network** ({@link AmazonRedeError}) ⇒ `falha` `rede` + the suffix;
 * 6. anything else ⇒ `null`: the caller rethrows it (root `CLAUDE.md` rule 6).
 *
 * ⚠️ The suffix is the flow's, and it must never say that repeating is safe and
 * free: each request mints a NEW task reference, so a re-send queues every SKU
 * of the selection again. Nothing else in an uncertain row may invite one
 * either, which is why a codeless 5xx does not get the conta panel's
 * "Tente novamente em instantes.".
 */
import {
  CODIGO_ERRO_AMAZON,
  RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON,
  type EnvioEstoqueManualAmazon,
  type ResultadoEnvioEstoqueManualAmazon,
} from '@delfrance/schemas';

import type { PushOutcome } from '@/lib/marketplace/push/types';

import {
  AmazonBackendError,
  AmazonRedeError,
  AmazonRespostaInvalidaError,
  AmazonTempoEsgotadoError,
  ehCodigoVerifyCallerAmazon,
  mensagemErroAmazon,
  mensagemHttpAmazon,
  repetivelAmazon,
} from './erros';

/**
 * The row a route answer's `resultado` becomes. TOTAL by typecheck over the
 * contract's results.
 *
 * ⚠️ `enviado` becomes `enfileirado`, NEVER `enviado`: the route only put the
 * SKU's task on the queue, and the task decides minutes later, from fresh
 * reads, whether anything is written at Amazon. Showing "Enviado" would tell the
 * operator Amazon already shows the number, and invite the re-click that queues
 * everything again.
 */
export const OUTCOME_DO_RESULTADO_AMAZON: Readonly<
  Record<ResultadoEnvioEstoqueManualAmazon, PushOutcome>
> = {
  [RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.enviado]: 'enfileirado',
  [RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.pulado]: 'pulado',
  [RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.falha]: 'falha',
  [RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.naoTentado]: 'nao-tentado',
};

/**
 * No client: logged out, or this build cannot reach the backend safely
 * (`useBackendAmazon`'s `indisponivel`) — so never "you are not logged in".
 */
export const MENSAGEM_SEM_CLIENTE_AMAZON =
  'O backend da Amazon não está disponível nesta sessão (faça login de novo ou avise o suporte).';

/** The motivo of a no-client row. */
export const MOTIVO_SEM_CLIENTE_AMAZON = 'sem-cliente';

/** The motivo of an unreadable 2xx. */
export const MOTIVO_RESPOSTA_INVALIDA_AMAZON = 'resposta-invalida';

/** The motivo of a non-2xx that carried no code. */
export const MOTIVO_ERRO_HTTP_AMAZON = 'erro-http';

/** The motivo of our own deadline. */
export const MOTIVO_TEMPO_ESGOTADO_AMAZON = 'tempo-esgotado';

/** The motivo of a request that never got an answer. */
export const MOTIVO_REDE_AMAZON = 'rede';

/** What a coded refusal of the whole request turns into: nothing tried, or a failure. */
export type DesfechoContaAmazon = Extract<PushOutcome, 'falha' | 'nao-tentado'>;

/** What a failed manual push call turned into. */
export type FalhaDoEnvioManualAmazon =
  /** The operator hit Cancelar. No rows: the run reports the cancellation itself. */
  | { readonly tipo: 'cancelado' }
  /** One row per requested produto, all carrying this verdict. */
  | {
      readonly tipo: 'conta';
      readonly outcome: DesfechoContaAmazon;
      /** The envelope's code, or one of this module's `MOTIVO_*_AMAZON`. */
      readonly motivo: string;
      /** Operator copy: the backend's own sentence whenever it sent one. */
      readonly mensagem: string;
    };

/** What differs per flow. */
export interface OpcoesFalhaDoEnvioManualAmazon {
  /**
   * The flow's OWN codes (its closed set in `@delfrance/schemas`) and the
   * outcome each becomes. Declare it as a `Record` over that set, so a code the
   * contract gains fails typecheck until it has an outcome.
   */
  readonly desfechoDoCodigo: Readonly<Record<string, DesfechoContaAmazon>>;
  /**
   * Appended (with its own leading space) when the outcome is UNKNOWN: the
   * route may have queued part or all of the batch.
   */
  readonly sufixoIncerto: string;
}

/**
 * The status copy of a CODELESS non-2xx on a manual push route.
 *
 * ⚠️ Never {@link mensagemHttpAmazon} for a 5xx: its "Tente novamente em
 * instantes." would invite, right before the suffix that warns against it, the
 * re-send that queues every SKU of the selection again. A 4xx keeps the conta
 * routes' status copy (the session, the permission, a missing route).
 */
export function mensagemHttpEnvioManualAmazon(status: number): string {
  if (status >= 500) return `O backend da Amazon falhou (HTTP ${String(status)}).`;
  return mensagemHttpAmazon(status);
}

function conta(
  outcome: DesfechoContaAmazon,
  motivo: string,
  mensagem: string,
): FalhaDoEnvioManualAmazon {
  return { tipo: 'conta', outcome, motivo, mensagem };
}

/** Classify a failed manual push call (the module header's ladder). `null` ⇒ rethrow. */
export function classificarFalhaDoEnvioManualAmazon(
  err: unknown,
  signal: AbortSignal | undefined,
  { desfechoDoCodigo, sufixoIncerto }: OpcoesFalhaDoEnvioManualAmazon,
): FalhaDoEnvioManualAmazon | null {
  if (
    signal?.aborted === true &&
    (err instanceof AmazonRedeError || (err instanceof DOMException && err.name === 'AbortError'))
  ) {
    return { tipo: 'cancelado' };
  }
  // ⚠️ BEFORE its parent: a 2xx this build cannot read may have queued everything.
  if (err instanceof AmazonRespostaInvalidaError) {
    return conta('falha', MOTIVO_RESPOSTA_INVALIDA_AMAZON, err.message + sufixoIncerto);
  }
  if (err instanceof AmazonBackendError) {
    const { codigo } = err;
    if (codigo !== null) {
      const desfecho = Object.hasOwn(desfechoDoCodigo, codigo)
        ? desfechoDoCodigo[codigo]
        : undefined;
      if (desfecho !== undefined) return conta(desfecho, codigo, err.message);
      if (codigo === CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS) {
        return conta('nao-tentado', codigo, err.message);
      }
      if (ehCodigoVerifyCallerAmazon(codigo)) {
        return conta('falha', codigo, mensagemErroAmazon(err));
      }
      return conta('falha', codigo, err.message);
    }
    const incerto = repetivelAmazon(err);
    return conta(
      'falha',
      MOTIVO_ERRO_HTTP_AMAZON,
      mensagemHttpEnvioManualAmazon(err.status) + (incerto ? sufixoIncerto : ''),
    );
  }
  // ⚠️ BEFORE its parent: the deadline may have cut a request the route ran.
  if (err instanceof AmazonTempoEsgotadoError) {
    return conta('falha', MOTIVO_TEMPO_ESGOTADO_AMAZON, err.message + sufixoIncerto);
  }
  if (err instanceof AmazonRedeError) {
    return conta('falha', MOTIVO_REDE_AMAZON, err.message + sufixoIncerto);
  }
  return null;
}

/** The fields of one display row this module decides; the provider builds the rest. */
export interface CamposLinhaEnvioManualAmazon {
  readonly produtoId: string;
  readonly produtoNome: string | null;
  readonly anuncioId: string | null;
  readonly outcome: PushOutcome;
  readonly motivo: string | null;
  readonly mensagem: string;
}

/**
 * One route answer, as display rows: one per listing, then one per selected
 * produto that produced none.
 *
 * - A listing row is (family ANCHOR, SKU): `produtoId` is the anchor and
 *   `anuncioId` the SKU; its outcome comes from {@link OUTCOME_DO_RESULTADO_AMAZON};
 *   the route answers no motivo per listing, so `motivo` is `null` and the
 *   backend's `mensagem` says it.
 * - Its name is the backend's (the ANCHOR's stored name), else the name the
 *   selection holds for that same id. ⚠️ `nomePorProdutoId` is keyed by the
 *   SELECTION, so an anchor reached through a selected child finds nothing
 *   there and stays `null` — never the child's name.
 * - A `produtosSemEnvio` entry is `pulado`, under its OWN id and name.
 */
export function linhasDoEnvioManualAmazon<R>(
  res: EnvioEstoqueManualAmazon,
  nomePorProdutoId: ReadonlyMap<string, string>,
  linha: (campos: CamposLinhaEnvioManualAmazon) => R,
): R[] {
  const rows = res.listings.map((l) =>
    linha({
      produtoId: l.produtoId,
      produtoNome: l.produtoNome ?? nomePorProdutoId.get(l.produtoId) ?? null,
      anuncioId: l.sku,
      outcome: OUTCOME_DO_RESULTADO_AMAZON[l.resultado],
      motivo: null,
      mensagem: l.mensagem,
    }),
  );
  for (const p of res.produtosSemEnvio) {
    rows.push(
      linha({
        produtoId: p.produtoId,
        produtoNome: p.produtoNome ?? nomePorProdutoId.get(p.produtoId) ?? null,
        anuncioId: null,
        outcome: 'pulado',
        motivo: null,
        mensagem: p.mensagem,
      }),
    );
  }
  return rows;
}
