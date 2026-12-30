/**
 * What the three Loja Integrada `/produtos` push providers share — the manual stock
 * push (`lib/marketplace/estoque/providers/lojaIntegrada.ts`, master plan step
 * 12), the manual price push (`lib/marketplace/preco/providers/lojaIntegrada.ts`,
 * step 13) and the pause (`lib/marketplace/anuncioStatus/providers/lojaIntegrada.ts`,
 * step 11). Their routes answer the same row shape and only ENQUEUE, so all three
 * are sliced, fail and are drawn in the same way. Written once here and
 * parameterised by what differs per flow ({@link FluxoEnvioManualLi}) — the
 * `lib/amazon/envioManual.ts` precedent.
 *
 * ## The slices ({@link enviarEmFatiasLi})
 *
 * - **The selection is sliced** into requests of at most `fatia` distinct ids,
 *   sent one after the other: a supported channel receives the WHOLE /produtos
 *   selection (`push/run.ts`), and the body's cap would otherwise make the
 *   client throw and break every conta after this one.
 * - ⚠️ **At most ONE slice per run may queue anything.** The backend bounds what
 *   ONE request queues (a push: its children, and `LI_SELECAO_EXCEDE_LIMITE`
 *   refuses a slice whole above the bound; a pause: one job per main product,
 *   within the body's cap) so that a manual push never holds the flow's single-file
 *   queue long enough to delay the other sends on it; that bound is per REQUEST,
 *   so N slices would queue N times it. Once a slice MAY have queued something —
 *   a row `enfileirado`, a `falha` row (it may have landed), or an outcome
 *   nobody can confirm — every later id is `nao-tentado`
 *   ({@link MOTIVO_UM_LOTE_POR_ENVIO_LI}), with the sentence for WHY: a queued
 *   row is a fact, anything else only a possibility, and the rows above it
 *   already say the outcome is unconfirmed. A slice that provably queued nothing
 *   (only skips, or a refusal) lets the next one go: a sparse /produtos
 *   selection still reaches the ids of this channel it carries.
 * - **An id an earlier slice already answered** — a selected child its selected
 *   parent's expansion reached first — is left out of every later slice:
 *   neither sent again nor marked `nao-tentado`, so it keeps the one row it has.
 *   (The other order, a child answered first and its parent sent later, still
 *   gets the backend's second row for it: the parent's request is needed for
 *   its other children, and a backend row is never dropped — it may be a real
 *   queue.)
 * - **A cancel** returns the slices already answered and nothing more; the run
 *   reports the cancellation itself.
 *
 * ## The failures ({@link classificarFalhaDoEnvioManualLi}), in order
 *
 * A slice-level verdict is one row per requested id of THAT slice.
 *
 * 1. **cancel** — told apart by the SIGNAL, never by the error's shape (the
 *    `lib/shopee/falhaDoEnvio.ts` rule): a real network failure while nobody
 *    cancelled stays one;
 * 2. **`ZodError`** — a body the shared schema refused before any request ⇒
 *    `falha`, nothing queued;
 * 3. **an unreadable 2xx** (narrowed BEFORE its parent, the HTTP error) ⇒
 *    `falha` + the suffix: it may well have queued everything it was about to
 *    describe;
 * 4. **a non-2xx**: a code of `codigosNaoTentado` ⇒ `nao-tentado` with the
 *    backend's sentence (nothing was queued); any other ⇒ `falha` with its
 *    sentence, PLUS the suffix for a 5xx, which may come after some tasks landed;
 * 5. **our deadline** (narrowed BEFORE its parent, the network error) and **the
 *    network** ⇒ `falha` + the suffix;
 * 6. anything else ⇒ `null`: rethrown (root `CLAUDE.md` rule 6).
 */
import { ZodError } from 'zod';
import {
  RESULTADO_ENVIO_ESTOQUE_LI,
  type ResultadoEnvioEstoqueLi,
  type ResultadoEnvioPrecoLi,
} from '@delfrance/schemas';

import type { PushOutcome } from '@/lib/marketplace/push/types';

import {
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
  LojaIntegradaClientRespostaInvalidaError,
  LojaIntegradaClientTempoEsgotadoError,
} from './client';

/** The motivo of an id left out because an earlier slice of this run queued, or may have (header). */
export const MOTIVO_UM_LOTE_POR_ENVIO_LI = 'um-lote-por-envio';

/** No client: logged out, or this build cannot reach the backend safely. */
export const MENSAGEM_SEM_CLIENTE_LI =
  'O backend da Loja Integrada não está disponível nesta sessão (faça login de novo ou avise o suporte).';

/** The network copy — the other providers' sentence, naming this channel's backend. */
export const MENSAGEM_REDE_LI = 'Não foi possível contatar o backend da Loja Integrada.';

/** A body the shared schema refused before any request (a malformed conta or produto id). */
export const MENSAGEM_SELECAO_INVALIDA_LI =
  'A seleção tem um identificador que o backend da Loja Integrada não aceita. Nada foi enfileirado.';

/**
 * Why a slice of this run stops the later ones: it queued a child (a fact), or
 * its outcome is UNKNOWN — a `falha` row, a 5xx, the deadline, the network, a
 * 2xx this build cannot read (a possibility).
 */
export type LoteDaRodadaLi = 'enfileirado' | 'incerto';

/** What a row says, in every flow. */
export type ResultadoEnvioManualLi = ResultadoEnvioEstoqueLi | ResultadoEnvioPrecoLi;

/** The part of the three routes' 200 answers this module reads. */
export interface RespostaEnvioManualLi {
  readonly listings: readonly {
    readonly produtoId: string;
    readonly solicitadoId: string;
    readonly produtoNome: string | null;
    readonly idLi: string | null;
    readonly resultado: ResultadoEnvioManualLi;
    readonly motivo: string | null;
    readonly mensagem: string;
  }[];
  readonly produtosSemEnvio: readonly {
    readonly produtoId: string;
    readonly produtoNome: string | null;
    readonly motivo: string;
    readonly mensagem: string;
  }[];
}

/** What differs per flow. */
export interface FluxoEnvioManualLi {
  /** The selected produto ids one request carries at most (the route's body cap). */
  readonly fatia: number;
  /**
   * The codes that mean NOTHING was attempted for the whole slice: the backend is
   * switched off for this flow (until the migration, or by configuration), or the
   * slice reaches more children than one push may queue. The backend's sentence
   * says which, and what to do.
   */
  readonly codigosNaoTentado: ReadonlySet<string>;
  /** Appended (with its own leading space) when the outcome is UNKNOWN. */
  readonly sufixoIncerto: string;
  /**
   * The copy of {@link MOTIVO_UM_LOTE_POR_ENVIO_LI}, one sentence per cause.
   * ⚠️ Never claim the queue for a cause that only MAY have queued.
   */
  readonly mensagemUmLote: Readonly<Record<LoteDaRodadaLi, string>>;
}

/** The fields of one display row this module decides; the provider builds the rest. */
export interface CamposLinhaEnvioManualLi {
  readonly produtoId: string;
  readonly produtoNome: string | null;
  /** The store product id; `null` when no link named one. */
  readonly anuncioId: string | null;
  readonly outcome: PushOutcome;
  readonly motivo: string | null;
  readonly mensagem: string;
}

/**
 * The row a route answer's `resultado` becomes. ⚠️ `enfileirado` stays itself,
 * NEVER `enviado`: the route only queued the work, and its run decides later, from
 * fresh reads, whether anything is written.
 */
const OUTCOME_DO_RESULTADO_LI: Readonly<Record<ResultadoEnvioManualLi, PushOutcome>> = {
  [RESULTADO_ENVIO_ESTOQUE_LI.enfileirado]: 'enfileirado',
  [RESULTADO_ENVIO_ESTOQUE_LI.pulado]: 'pulado',
  [RESULTADO_ENVIO_ESTOQUE_LI.falha]: 'falha',
};

/** What a failed slice turned into. */
export type FalhaDoEnvioManualLi =
  | { readonly tipo: 'cancelado' }
  | {
      readonly tipo: 'fatia';
      readonly outcome: 'falha' | 'nao-tentado';
      readonly motivo: string;
      readonly mensagem: string;
      /** The outcome is UNKNOWN: the route may have queued some children (header). */
      readonly podeTerEnfileirado: boolean;
    };

/** Classify a failed push call (the header's ladder). `null` ⇒ not ours: the caller rethrows. */
export function classificarFalhaDoEnvioManualLi(
  err: unknown,
  signal: AbortSignal | undefined,
  fluxo: Pick<FluxoEnvioManualLi, 'codigosNaoTentado' | 'sufixoIncerto'>,
): FalhaDoEnvioManualLi | null {
  if (
    signal?.aborted === true &&
    (err instanceof LojaIntegradaClientNetworkError ||
      (err instanceof DOMException && err.name === 'AbortError'))
  ) {
    return { tipo: 'cancelado' };
  }
  if (err instanceof ZodError) {
    return {
      tipo: 'fatia',
      outcome: 'falha',
      motivo: 'selecao-invalida',
      mensagem: MENSAGEM_SELECAO_INVALIDA_LI,
      podeTerEnfileirado: false,
    };
  }
  const incerta = (motivo: string, mensagem: string): FalhaDoEnvioManualLi => ({
    tipo: 'fatia',
    outcome: 'falha',
    motivo,
    mensagem: mensagem + fluxo.sufixoIncerto,
    podeTerEnfileirado: true,
  });
  // ⚠️ BEFORE the HTTP error, its parent.
  if (err instanceof LojaIntegradaClientRespostaInvalidaError) {
    return incerta('resposta-invalida', err.message);
  }
  if (err instanceof LojaIntegradaClientHttpError) {
    if (err.code !== null && fluxo.codigosNaoTentado.has(err.code)) {
      return {
        tipo: 'fatia',
        outcome: 'nao-tentado',
        motivo: err.code,
        mensagem: err.message,
        podeTerEnfileirado: false,
      };
    }
    const motivo = err.code ?? 'erro-http';
    if (err.status >= 500) return incerta(motivo, err.message);
    return {
      tipo: 'fatia',
      outcome: 'falha',
      motivo,
      mensagem: err.message,
      podeTerEnfileirado: false,
    };
  }
  // ⚠️ BEFORE the network error, its parent.
  if (err instanceof LojaIntegradaClientTempoEsgotadoError) {
    return incerta('tempo-esgotado', err.message);
  }
  if (err instanceof LojaIntegradaClientNetworkError) return incerta('rede', MENSAGEM_REDE_LI);
  return null;
}

/** `ids` in consecutive slices of at most `tamanho`, in order. */
function fatiar(ids: readonly string[], tamanho: number): string[][] {
  const fatias: string[][] = [];
  for (let i = 0; i < ids.length; i += tamanho) fatias.push(ids.slice(i, i + tamanho));
  return fatias;
}

/**
 * One conta's manual push, sliced (header), as display rows built by `linha`.
 * `enviar` is the flow's client call for one slice, or `null` when there is no
 * client: then one `falha` row per id, zero calls.
 */
export async function enviarEmFatiasLi<R extends { readonly produtoId: string }>({
  produtoIds,
  nomePorProdutoId,
  signal,
  fluxo,
  enviar,
  linha,
}: {
  readonly produtoIds: readonly string[];
  readonly nomePorProdutoId: ReadonlyMap<string, string>;
  readonly signal: AbortSignal | undefined;
  readonly fluxo: FluxoEnvioManualLi;
  readonly enviar: ((produtoIds: string[]) => Promise<RespostaEnvioManualLi>) | null;
  readonly linha: (campos: CamposLinhaEnvioManualLi) => R;
}): Promise<R[]> {
  // Distinct, in selection order: `solicitados` on the backend counts the same.
  const ids = [...new Set(produtoIds)];

  /** One slice's answer, as display rows. */
  const linhasDaResposta = (res: RespostaEnvioManualLi): R[] => {
    const rows = res.listings.map((l) =>
      linha({
        // A push answers per CHILD, its own listing on this channel (the store
        // product id tells two children of one family apart); a pause answers
        // per MAIN product.
        produtoId: l.produtoId,
        // The row's own name when the backend read it; else the name of the id
        // the operator SELECTED (another one of the family, or itself).
        produtoNome:
          l.produtoNome ??
          nomePorProdutoId.get(l.solicitadoId) ??
          nomePorProdutoId.get(l.produtoId) ??
          null,
        anuncioId: l.idLi,
        outcome: OUTCOME_DO_RESULTADO_LI[l.resultado],
        motivo: l.motivo,
        mensagem: l.mensagem,
      }),
    );
    // A selected id that led to no row: ONE row, under the id the operator asked
    // for.
    for (const p of res.produtosSemEnvio) {
      rows.push(
        linha({
          produtoId: p.produtoId,
          produtoNome: p.produtoNome ?? nomePorProdutoId.get(p.produtoId) ?? null,
          anuncioId: null,
          outcome: 'pulado',
          motivo: p.motivo,
          mensagem: p.mensagem,
        }),
      );
    }
    return rows;
  };

  /** A slice-level verdict, as one row per requested id of that slice. */
  const fatiaInteira = (
    fatia: readonly string[],
    outcome: 'falha' | 'nao-tentado',
    motivo: string,
    mensagem: string,
  ): R[] =>
    fatia.map((produtoId) =>
      linha({
        produtoId,
        produtoNome: nomePorProdutoId.get(produtoId) ?? null,
        anuncioId: null,
        outcome,
        motivo,
        mensagem,
      }),
    );

  if (enviar === null) {
    return fatiaInteira(ids, 'falha', 'sem-cliente', MENSAGEM_SEM_CLIENTE_LI);
  }

  const rows: R[] = [];
  // Why a slice of this run MAY have queued anything (header): then no other slice goes.
  let lote: LoteDaRodadaLi | null = null;
  // Every id a slice of this run already answered: no later slice answers it again (header).
  const respondidos = new Set<string>();
  const registrar = (novas: readonly R[]): void => {
    rows.push(...novas);
    for (const r of novas) respondidos.add(r.produtoId);
  };
  for (const selecionados of fatiar(ids, fluxo.fatia)) {
    // Cancelled between slices: what was answered stands, the run reports it.
    if (signal?.aborted === true) break;
    const fatia = selecionados.filter((id) => !respondidos.has(id));
    if (fatia.length === 0) continue;
    if (lote !== null) {
      registrar(
        fatiaInteira(fatia, 'nao-tentado', MOTIVO_UM_LOTE_POR_ENVIO_LI, fluxo.mensagemUmLote[lote]),
      );
      continue;
    }
    try {
      const res = await enviar(fatia);
      registrar(linhasDaResposta(res));
      // A queued row is a fact and wins over a `falha` beside it (header).
      if (res.listings.some((l) => l.resultado === RESULTADO_ENVIO_ESTOQUE_LI.enfileirado)) {
        lote = 'enfileirado';
      } else if (res.listings.some((l) => l.resultado === RESULTADO_ENVIO_ESTOQUE_LI.falha)) {
        lote = 'incerto';
      }
    } catch (err) {
      const falha = classificarFalhaDoEnvioManualLi(err, signal, fluxo);
      if (falha === null) throw err; // never a generic catch (repo rule 6)
      if (falha.tipo === 'cancelado') break;
      registrar(fatiaInteira(fatia, falha.outcome, falha.motivo, falha.mensagem));
      if (falha.podeTerEnfileirado) lote = 'incerto';
    }
  }
  return rows;
}
