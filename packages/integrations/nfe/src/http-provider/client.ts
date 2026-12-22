/**
 * HTTP client for `apps/nfe`. Browser- and Node-callable; wraps the
 * three routes (`/api/nfe/emitir`, `/api/nfe/consultar`,
 * `/api/nfe/processar-pendentes`) with typed results and a Bearer
 * Firebase ID token from the caller's auth context.
 *
 * This is the only NF-e path `apps/web` takes: `useNFeClient()`
 * (`apps/web/lib/nfe/client.ts`) constructs it directly, wrapped in
 * `withNFeRetry`. There is no plugin registry and never was — the
 * `InvoiceProvider` contract this used to be contrasted with was
 * deleted in #1444, along with the `createNFeProvider()` adapter that
 * had zero callers.
 */
import { z } from 'zod';

import {
  abrirPrazo,
  ehTempoEsgotadoNoGateway,
  lerRespostaJson,
  type PrazoDeTransporte,
  resumirCampos,
} from '@delfrance/core/wire';
import { estadoNFeSchema } from '@delfrance/schemas';

import {
  NFeAuthError,
  NFeBadRequestError,
  NFeBlockedError,
  NFeCartaCorrecaoEmAndamentoError,
  NFeCartaCorrecaoSequenciaOcupadaError,
  NFeCertificateError,
  NFeDanfeUnavailableError,
  NFeDesvinculoRecusadoError,
  type NFeHttpError,
  NFeInutilizacaoAbortedError,
  NFeInutilizacaoNaoSeAplicaError,
  NFeNetworkError,
  NFePedidoNotFoundError,
  NFeRejectedError,
  NFeRuntimeNotReadyError,
  NFeSchemaError,
  NFeServerError,
  NFeTimeoutError,
  NFeXsdValidationFailedError,
} from './errors';

/**
 * ⚠️ Schemas rather than interfaces, with the types inferred from them.
 *
 * This is the highest-consequence of the six clients that ended in
 * `return parsed as T`: an EMPTY 200 on `/api/nfe/emitir` produced
 * `null as NFeEmitResult`, i.e. "the note was authorized" asserted with no
 * `chave`, no `nRec` and no `cStat`. The fiscal state machine then read
 * `undefined` off it.
 *
 * Numbers here are all `z.number()` rather than the tolerant `wireNumber()`
 * used on the marketplace clients, and that is deliberate: SEFAZ sends its own
 * values as STRINGS (`cStat`, `nProt`, `xMotivo` are all typed `string` below),
 * so every number in these shapes is one apps/nfe computed — a count, a stamp,
 * or an echoed request field. A string there is our own serialisation bug and
 * should be loud.
 *
 * Unknown keys pass; nothing is `.strict()`.
 */

/** Mirrors `apps/nfe/lib/nfe/orchestrator.ts:EmitResult`. */
export const nfeEmitResultSchema = z.object({
  nfeId: z.string(),
  pedidoId: z.string(),
  estado: estadoNFeSchema,
  chave: z.string(),
  nRec: z.string().nullable(),
  cStat: z.string(),
  xMotivo: z.string(),
  /**
   * `true` when the server did NOT send this NF-e and reports the doc's live
   * state instead: an existing nfev4 doc already in a `STATUS_BLOQUEADORES`
   * cStat, a doc with a send already in progress (#1675 — another emit's SOAP
   * call has not answered, or a paced retry is pending), or a reply the server
   * refused to write because another run re-stamped the doc mid-flight.
   *
   * ⚠️ `.optional()` because the doc block says so in as many words —
   * "absent, for backward compat with older route responses". That is a
   * statement about the wire, so it belongs in the schema.
   */
  reused: z.boolean().optional(),
});
export type NFeEmitResult = z.infer<typeof nfeEmitResultSchema>;

/** Mirrors `apps/nfe/lib/nfe/orchestrator.ts:EmitError` — per-pedido failure inside a batch. */
export const nfeEmitErrorSchema = z.object({
  pedidoId: z.string(),
  errorCode: z.string(),
  errorMessage: z.string(),
});
export type NFeEmitError = z.infer<typeof nfeEmitErrorSchema>;

/** Discriminate `NFeEmitResult` from `NFeEmitError` in a batch result. */
export function isNFeEmitError(r: NFeEmitResult | NFeEmitError): r is NFeEmitError {
  return (r as NFeEmitError).errorCode !== undefined;
}

/**
 * Mirrors `apps/nfe/lib/nfe/orchestrator.ts:BatchEmitResult`.
 *
 * ⚠️ A UNION per element, not a merged object: `isNFeEmitError` discriminates on
 * `errorCode`, and a schema that merged the two would make every field optional
 * and hand that predicate nothing to work with.
 */
export const nfeBatchEmitResultSchema = z.object({
  results: z.array(z.union([nfeEmitResultSchema, nfeEmitErrorSchema])),
});
export type NFeBatchEmitResult = z.infer<typeof nfeBatchEmitResultSchema>;

/** Mirrors `apps/nfe/app/api/nfe/consultar/route.ts` response. */
export const nfeConsultaResultSchema = z.object({
  chave: z.string(),
  cStat: z.string(),
  xMotivo: z.string(),
  nProt: z.string().nullable(),
  /**
   * Raw `TRetConsSitNFe` for callers that need the full payload.
   *
   * ⚠️ Left `z.unknown()`: it is the SEFAZ envelope, nobody here reads it by
   * name, and modelling it would only invent a way to reject a response the
   * caller handles. The KEY is still required — in Zod 4 `z.unknown()` accepts
   * any value but does not make its key optional.
   */
  raw: z.unknown(),
});
export type NFeConsultaResult = z.infer<typeof nfeConsultaResultSchema>;

/** Mirrors `apps/nfe/lib/nfe/orchestrator/verificar.ts:VerificarChaveStatus`. */
export const nfeVerificarChaveStatusSchema = z.enum([
  'skipped-final',
  'atualizada',
  'sem-mudanca',
  'erro',
]);
export type NFeVerificarChaveStatus = z.infer<typeof nfeVerificarChaveStatusSchema>;

/** Mirrors `apps/nfe/lib/nfe/orchestrator/verificar.ts:VerificarChaveResult`. */
export const nfeVerificarChaveResultSchema = z.object({
  chave: z.string(),
  status: nfeVerificarChaveStatusSchema,
  estadoAnterior: estadoNFeSchema.nullable(),
  estadoNovo: estadoNFeSchema.nullable(),
  cStat: z.string().nullable(),
  xMotivo: z.string().nullable(),
  /** `name: message` of a per-chave failure — never the raw SEFAZ body. */
  error: z.string().nullable(),
});
export type NFeVerificarChaveResult = z.infer<typeof nfeVerificarChaveResultSchema>;

/** Mirrors `apps/nfe/app/api/nfe/verificar/route.ts` response. */
export const nfeVerificarResultSchema = z.object({
  filialId: z.string(),
  // ⚠️ No `.default([])` on either array. `verificarEnviNfeMsgs` always returns
  // both (`orchestrator/verificar.ts` returns `{ filialId, results,
  // msgsNaoEncontradas }` unconditionally) and no consumer reads them as
  // `?? []`, so a default could only ever rescue a FUTURE revision that dropped
  // the key — turning it into "zero chaves updated" instead of failing. That is
  // the same silent-empty-success this PR exists to remove. A `.default()` here
  // is earned by evidence about the wire, and there is none.
  results: z.array(nfeVerificarChaveResultSchema),
  /** Requested enviNfe msg ids that had no doc under the filial. */
  msgsNaoEncontradas: z.array(z.string()),
});
export type NFeVerificarResult = z.infer<typeof nfeVerificarResultSchema>;

/** One pendente the sweep could not resolve. */
export const nfeProcessarPendentesErroSchema = z.object({
  chave: z.string().nullable(),
  error: z.string(),
});

/**
 * Mirrors `apps/nfe/app/api/nfe/processar-pendentes/route.ts` response, which
 * is `runProcessarPendentes`'s `ProcessarPendentesResult` serialised verbatim.
 *
 * ⚠️ `errors` is a LIST, not a count. The interface this schema replaced
 * declared `errors: number` and had done since it was written — a lie the cast
 * made harmless and validation would have made fatal, because `z.number()`
 * rejects an array INCLUDING the clean-run `[]`. That would have been a 100%
 * outage of the ops poller, and the three fixtures in `client.test.ts` all
 * encoded the same wrong shape, so nothing in the suite could have caught it.
 * Exactly the `estado: 'aprovada'` failure this PR already documents, one field
 * over. Read the ROUTE, never the interface.
 */
export const nfeProcessarPendentesResultSchema = z.object({
  scanned: z.number(),
  recovered: z.number(),
  stillPending: z.number(),
  errors: z.array(nfeProcessarPendentesErroSchema),
});
export type NFeProcessarPendentesResult = z.infer<typeof nfeProcessarPendentesResultSchema>;

/** Args for an inutilização — a contiguous número range on a filial's série. */
export interface NFeInutilizarArgs {
  readonly filialId: string;
  readonly serie: number;
  readonly nNFIni: number;
  readonly nNFFin: number;
  /** Justification — SEFAZ requires 15–255 chars. */
  readonly xJust: string;
}

/** Mirrors `apps/nfe/lib/nfe/orchestrator.ts:InutilizarNumeracaoResult`. */
export const nfeInutilizarResultSchema = z.object({
  filialId: z.string(),
  serie: z.number(),
  nNFIni: z.number(),
  nNFFin: z.number(),
  cStat: z.string(),
  xMotivo: z.string(),
  nProt: z.string().nullable(),
  /** `true` when SEFAZ homologou (cStat 102). */
  aprovada: z.boolean(),
  /** Count of NF-e docs flipped to `numeracaoInutilizada` after a 102. */
  reconciled: z.number(),
});
export type NFeInutilizarResult = z.infer<typeof nfeInutilizarResultSchema>;

/** Mirrors `apps/nfe/lib/nfe/orchestrator/desvincular.ts:DesvincularNFeResult`. */
export const nfeDesvincularResultSchema = z.object({
  /** The `cancelado` copy pedido now holding the NF-e. */
  pedidoCopiaId: z.string().min(1),
  numeroCopia: z.string().nullable(),
  chave: z.string(),
  /** `true` when the NF-e had already been moved: nothing was written. */
  reused: z.boolean(),
});
export type NFeDesvincularResult = z.infer<typeof nfeDesvincularResultSchema>;

/** DANFE output formats the `GET /api/nfe/danfe` route serves. */
export type NFeDanfeFormat = 'simplificado' | 'retrato' | 'paisagem' | 'zpl2';

/** A downloaded DANFE artifact — the binary Blob plus its server filename. */
export interface NFeDanfeArtifact {
  readonly blob: Blob;
  /** Filename from the `Content-Disposition` header (e.g. `danfe-7.pdf`). */
  readonly filename: string;
  readonly contentType: string;
}

/** Mirrors `apps/nfe/app/api/nfe/status-servico/route.ts` response. */
export const nfeStatusServicoResultSchema = z.object({
  target: z.enum(['normal', 'svc']),
  /** `'sefaz'` for the home SEFAZ; `'svc-an'` / `'svc-rs'` for the SVC. */
  authorizer: z.string(),
  cStat: z.string(),
  xMotivo: z.string(),
  dhRecbto: z.string().nullable(),
  /** Average processing time hint (seconds), when SEFAZ returns one. */
  tMed: z.string().nullable(),
  /** `classifyCStat` category — `'servico-em-operacao'` is the green state. */
  category: z.string(),
});
export type NFeStatusServicoResult = z.infer<typeof nfeStatusServicoResultSchema>;

/**
 * One taxpayer's registry entry from a Consulta Cadastro lookup — browser-safe,
 * friendly field names (the `apps/nfe` route maps the raw SEFAZ casing
 * xNome/cSit/xLgr/… onto these so the browser never sees the wire shape).
 */
export const nfeConsultaCadastroInfCadSchema = z.object({
  ie: z.string(),
  cnpj: z.string().nullable(),
  cpf: z.string().nullable(),
  uf: z.string(),
  /** cSit: '0' não habilitado, '1' habilitado. */
  situacao: z.string(),
  razaoSocial: z.string().nullable(),
  ender: z
    .object({
      logradouro: z.string().nullable(),
      numero: z.string().nullable(),
      complemento: z.string().nullable(),
      bairro: z.string().nullable(),
      /** cMun (IBGE). */
      codigoMunicipio: z.string().nullable(),
      /** xMun. */
      municipio: z.string().nullable(),
      cep: z.string().nullable(),
    })
    .nullable(),
});
export type NFeConsultaCadastroInfCad = z.infer<typeof nfeConsultaCadastroInfCadSchema>;

/** Mirrors `apps/nfe/app/api/nfe/consulta-cadastro/route.ts` response. */
export const nfeConsultaCadastroResultSchema = z.object({
  /** `false` → UF doesn't offer consulta cadastro / cross-UF not vendored. */
  supported: z.boolean(),
  uf: z.string(),
  /** `null` when degraded/unsupported. */
  cStat: z.string().nullable(),
  xMotivo: z.string().nullable(),
  /** `true` on a transport failure where the request was otherwise valid. */
  degraded: z.boolean().optional(),
  // No `.default([])`: all four branches of `consulta-cadastro/route.ts` send
  // `infCad`, including both `supported:false` ones and the degraded one.
  infCad: z.array(nfeConsultaCadastroInfCadSchema),
});
export type NFeConsultaCadastroResult = z.infer<typeof nfeConsultaCadastroResultSchema>;

/** Mirrors `apps/nfe/app/api/nfe/carta-correcao/route.ts` response. */
export const nfeCartaCorrecaoResultSchema = z.object({
  pedidoId: z.string(),
  nfeId: z.string(),
  /** Event sequence number used for this CC-e (1, 2, 3, …). */
  nSeqEvento: z.number(),
  cStat: z.string(),
  xMotivo: z.string(),
  /** Event protocolo returned on cStat=135. */
  nProt: z.string().nullable(),
  /** `true` when SEFAZ registrou e vinculou (cStat 135). */
  accepted: z.boolean(),
  /**
   * `true` when SEFAZ registrou mas NÃO vinculou (cStat 136) — the CC-e is
   * aguardando vínculo and an async re-check was scheduled (mutually exclusive
   * with `accepted`). The route still returns 200; the re-check resolves it. #81.
   */
  pending: z.boolean(),
  /**
   * `true` when the request registered nothing new (#1676): the latest carta
   * already holds this text, or a 573 was proved to be this carta. Defaults to
   * `false` for a server that predates it.
   */
  reused: z.boolean().default(false),
  /** The persisted `cartacorrecao` record id. */
  cceId: z.string(),
});
export type NFeCartaCorrecaoResult = z.infer<typeof nfeCartaCorrecaoResultSchema>;

/**
 * Public A1 certificate metadata returned by the cert upload route — mirrors
 * `certificadoFilialInfoSchema`. Never carries key material.
 */
export const nfeCertificadoMetaSchema = z.object({
  subjectCommonName: z.string(),
  cnpj: z.string(),
  /** ms since epoch. */
  notAfter: z.number(),
  filename: z.string(),
  /** ms since epoch. */
  uploadedAt: z.number(),
});
export type NFeCertificadoMeta = z.infer<typeof nfeCertificadoMetaSchema>;

/** `DELETE /api/nfe/certificado` — the body nobody reads, validated anyway. */
export const nfeOkSchema = z.object({ ok: z.boolean() });

/**
 * Caller-provided config. `baseUrl` is the origin of `apps/nfe`
 * (in dev: `http://localhost:3004`; in prod: `https://nfe-<env>.web.app`).
 * `getAuthToken` runs on every call so a Firebase ID-token refresh
 * is picked up transparently. `fetch` is injectable for tests.
 */
export interface NFeHttpClientConfig {
  readonly baseUrl: string;
  readonly getAuthToken: () => Promise<string>;
  readonly fetch?: typeof globalThis.fetch;
}

export interface NFeHttpClient {
  emitir(pedidoId: string): Promise<NFeEmitResult>;
  emitirLote(pedidoIds: ReadonlyArray<string>): Promise<NFeBatchEmitResult>;
  consultar(chave: string): Promise<NFeConsultaResult>;
  /**
   * Re-verify the NF-es referenced by up to 10 `enviNfe` audit msgs against
   * SEFAZ (the "Verificar novamente" action). Always resolves with per-chave
   * statuses for an authorized request — per-chave failures live in
   * `results[]`, never as a thrown error.
   */
  verificar(filialId: string, enviNfeMsgIds: ReadonlyArray<string>): Promise<NFeVerificarResult>;
  processarPendentes(): Promise<NFeProcessarPendentesResult>;
  /** Cancel a specific authorized NF-e (RecepcaoEvento, tpEvento=110111). */
  cancelar(pedidoId: string, nfeId: string, xJust: string): Promise<NFeEmitResult>;
  /** Inutilizar an unused número range (NfeInutilizacao4). */
  inutilizar(args: NFeInutilizarArgs): Promise<NFeInutilizarResult>;
  /**
   * "Desvincular NF-e": move the NF-e `nfeId` of a pedido — which must still
   * hold `chave` — onto a new `cancelado` copy pedido, so the pedido can be
   * re-emitted with a new número. No SEFAZ call. A refusal is
   * `NFeDesvinculoRecusadoError` (409); a repeat is `reused`.
   */
  desvincular(pedidoId: string, nfeId: string, chave: string): Promise<NFeDesvincularResult>;
  /** Register a carta de correção (CC-e) for an authorized NF-e (RecepcaoEvento, tpEvento=110110). */
  cartaCorrecao(
    pedidoId: string,
    nfeId: string,
    xCorrecao: string,
  ): Promise<NFeCartaCorrecaoResult>;
  /**
   * Download the DANFE for an authorized NF-e as a binary artifact (PDF for
   * `simplificado`, the ZPL label text for `zpl2`). `dpi` tunes the ZPL
   * printhead density (default 203). Returns the Blob + its server filename.
   */
  danfe(
    pedidoId: string,
    nfeId: string,
    format: NFeDanfeFormat,
    dpi?: number,
  ): Promise<NFeDanfeArtifact>;
  /**
   * Download the Carta de Correção PDF for a specific registrada CC-e
   * (`cartacorrecao/{cceId}`). Returns the Blob + its server filename.
   */
  cartaCorrecaoDanfe(pedidoId: string, nfeId: string, cceId: string): Promise<NFeDanfeArtifact>;
  /**
   * Check SEFAZ availability (NfeStatusServico4) — `'normal'` asks the home
   * SEFAZ, `'svc'` asks the UF's contingency environment. `filialId` names the
   * filial whose A1 cert signs the mTLS handshake (the server doesn't require a
   * shared env cert — it signs per-filial). Decision support for the manual
   * contingency toggle.
   */
  statusServico(target: 'normal' | 'svc', filialId: string): Promise<NFeStatusServicoResult>;
  /**
   * Query SEFAZ Consulta Cadastro (NFeConsultaCadastro4) for a CNPJ in a UF.
   * Best-effort — resolves (never throws) on an unsupported UF or SEFAZ
   * downtime; the route returns `supported:false` / `degraded` instead.
   */
  consultaCadastro(cnpj: string, uf: string, filialId: string): Promise<NFeConsultaCadastroResult>;
  /**
   * Upload a filial's A1 certificate (.pfx/.p12, base64) + its password. The
   * server validates the PFX, encrypts the private key at rest, and returns
   * only the public metadata — the password + key never come back.
   */
  uploadCertificado(
    filialId: string,
    pfxBase64: string,
    password: string,
    filename: string,
  ): Promise<NFeCertificadoMeta>;
  /** Remove a filial's stored A1 certificate (secret doc + filial metadata). */
  deleteCertificado(filialId: string): Promise<void>;
}

/**
 * How long this client waits for each route (#1094).
 *
 * `fetch()` has no default timeout, so a route that accepted the connection and
 * never answered left the caller spinning for ever. But no `apps/nfe` route
 * observes a client abort — the server keeps running, possibly mid-SOAP with
 * SEFAZ — so a deadline is only harmless where a RE-SEND is harmless:
 *
 *  - `curto` (300 s) — the route writes nothing a repeat could duplicate: a
 *    consult, a status probe, a Consulta Cadastro, a DANFE/CC-e render (whose
 *    print or save runs only AFTER it resolves). It covers one SEFAZ call (the
 *    SOAP transport's `SEFAZ_SOAP_TIMEOUT_MS`, 240 s since 2026-12-14) plus a
 *    cold start, so the browser never gives up on a consult the server is still
 *    waiting on.
 *  - `longo` — a repeat could overlap a live run: an emission retransmits the
 *    stored bytes, a CC-e registers a second sequence, `verificar` and
 *    `processarPendentes` are sequential SEFAZ loops (cStat 656), and the
 *    certificate pair is two unordered writes. It must be at least the backend's
 *    request ceiling (App Hosting's 300 s) plus a margin for the CORS preflight
 *    and a cold start, so the abort never fires before the platform's own 504 and
 *    opens no window that 504 does not.
 *
 * ⚠️ No config knob: a caller-tunable budget on `emitir` is exactly how that
 * window would reopen. The ceiling invariant is pinned by
 * `packages/config-eslint/rules/http-client-timeout-ceiling.test.js`.
 */
export const NFE_PRAZO_MS = { curto: 300_000, longo: 360_000 } as const;

type Nivel = keyof typeof NFE_PRAZO_MS;
type Operacao = keyof NFeHttpClient;

/**
 * Every method's tier. `satisfies Record<keyof NFeHttpClient, …>` makes a new
 * method a compile error until someone decides whether repeating it is safe.
 */
export const NFE_NIVEL_POR_OPERACAO = {
  emitir: 'longo',
  emitirLote: 'longo',
  consultar: 'curto',
  verificar: 'longo',
  processarPendentes: 'longo',
  cancelar: 'longo',
  inutilizar: 'longo',
  // No SEFAZ call, and a repeat is harmless: the copy's id is deterministic,
  // so a re-POST after a lost answer comes back `reused`, writing nothing.
  desvincular: 'curto',
  cartaCorrecao: 'longo',
  danfe: 'curto',
  cartaCorrecaoDanfe: 'curto',
  statusServico: 'curto',
  consultaCadastro: 'curto',
  uploadCertificado: 'longo',
  deleteCertificado: 'longo',
} as const satisfies Record<Operacao, Nivel>;

/** What the operator should look at before repeating a `longo` operation. */
const O_QUE_CONFERIR: Partial<Record<Operacao, string>> = {
  emitir: 'o estado da NF-e',
  emitirLote: 'o estado das NF-es do lote',
  cancelar: 'o estado da NF-e',
  cartaCorrecao: 'as cartas de correção da NF-e',
  inutilizar: 'as inutilizações da filial',
  verificar: 'o estado das NF-es',
  processarPendentes: 'o estado das NF-es pendentes',
  uploadCertificado: 'o certificado da filial',
  deleteCertificado: 'o certificado da filial',
};

function mensagemDeTempoEsgotado(operacao: Operacao, timeoutMs: number | null): string {
  if (NFE_NIVEL_POR_OPERACAO[operacao] === 'longo') {
    const alvo = O_QUE_CONFERIR[operacao] ?? 'o resultado';
    return (
      'A integração fiscal não respondeu a tempo, e a operação pode ainda estar em andamento ' +
      `no servidor. Aguarde alguns minutos e confira ${alvo} antes de repetir.`
    );
  }
  const quando = timeoutMs === null ? 'a tempo' : `em ${String(Math.round(timeoutMs / 1000))} s`;
  return `A integração fiscal não respondeu ${quando}. Tente novamente.`;
}

/**
 * Map a rejection from the transport — the `fetch` itself OR the body read.
 *
 * ⚠️ Classified by asking the deadline (`motivoDeTempoEsgotado()`), never by
 * the rejection's class: `fetch` rejects with the abort signal's reason as-is
 * (a `DOMException` — not the `TypeError` this file used to claim), and under
 * jsdom that `DOMException` belongs to another realm.
 *
 * ⚠️ A failure that arrives LATE is a timeout too (`origem: 'gateway'`). This
 * client runs in the browser, cross-origin to `apps/nfe`, and the platform's own
 * 504 comes from its frontend without CORS headers — so it reaches `fetch` as a
 * `TypeError`, never as a status. As a plain `NFeNetworkError` it was RETRYABLE,
 * and `withNFeRetry` re-POSTed an emission 200–800 ms later over the run still
 * talking to SEFAZ. See `LIMIAR_FALHA_TARDIA_MS`.
 *
 * Everything else stays today's typed wrap, now also covering the body read,
 * which used to sit outside any `try`.
 */
function erroDeTransporte(
  err: unknown,
  prazo: PrazoDeTransporte,
  operacao: Operacao,
  timeoutMs: number,
): NFeNetworkError {
  const origem = prazo.motivoDeTempoEsgotado();
  if (origem !== null) {
    const ms = origem === 'prazo' ? timeoutMs : null;
    return new NFeTimeoutError(
      mensagemDeTempoEsgotado(operacao, ms),
      { origem, timeoutMs: ms, operacao },
      err,
    );
  }
  return new NFeNetworkError(err instanceof Error ? err.message : 'fetch failed', err);
}

/** The platform's gateway 504 as this client's timeout (see `ehTempoEsgotadoNoGateway`). */
function tempoEsgotadoNoGateway(operacao: Operacao): NFeTimeoutError {
  return new NFeTimeoutError(mensagemDeTempoEsgotado(operacao, null), {
    origem: 'gateway',
    timeoutMs: null,
    operacao,
  });
}

/** Pull the filename out of a `Content-Disposition` header, if present. */
function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header);
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

/** Strip a trailing slash off `baseUrl` so route concatenation is clean. */
function normalizeBase(baseUrl: string): string {
  return baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
}

/**
 * Map an HTTP error response to one of our typed errors. The route
 * layer in `apps/nfe` returns `{ error, code? }` for failures — we
 * inspect status code first, fall back to message on the body.
 */
function errorFromResponse(
  status: number,
  body: unknown,
  context: { pedidoId?: string },
): NFeHttpError {
  const message =
    body !== null && typeof body === 'object' && 'error' in body
      ? String((body as { error: unknown }).error)
      : `HTTP ${status}`;

  const bodyCode =
    body !== null && typeof body === 'object' && 'code' in body
      ? (body as { code: unknown }).code
      : undefined;

  // A per-filial cert pre-flight failure (no stored cert / wrong key / expired)
  // is resolved BEFORE any SEFAZ contact. The routes tag it `code: 'NFeCertError'`
  // — surface it as a dedicated cert error carrying the route's pt-BR message,
  // never as an `NFeRejectedError` ("SEFAZ rejected: …"), which the generic 422
  // mapping below would otherwise produce.
  if (bodyCode === 'NFeCertError') {
    return new NFeCertificateError(message, status, body, 'NFeCertError');
  }

  // A document that failed the SEFAZ XSD on the server — our request, or SEFAZ's
  // reply (#1602) — is tagged `code: 'NFeXsdValidationError'`. Map it BEFORE the
  // status branches: at a 5xx it would otherwise become a RETRYABLE
  // `NFeServerError`, and a retried Consulta Cadastro re-POSTs to SEFAZ.
  if (bodyCode === 'NFeXsdValidationError') {
    return new NFeXsdValidationFailedError(message, status, body);
  }

  // Ajuste SINIEF 40/2026: `POST /inutilizar` refused the filial's UF before any
  // SEFAZ call. Map it BEFORE the 422 branch, which would read it as a SEFAZ
  // rejection with an unknown cStat.
  if (bodyCode === 'INUTILIZACAO_NAO_SE_APLICA') {
    return new NFeInutilizacaoNaoSeAplicaError(message, status, body);
  }

  // CC-e (#1676), both BEFORE the status branches: the 409 would read as the
  // emit block (`NFeBlockedError`), and the 422 as a bare SEFAZ rejection with
  // no explanation.
  if (bodyCode === 'CCE_EM_ANDAMENTO') {
    return new NFeCartaCorrecaoEmAndamentoError(message, body);
  }
  if (bodyCode === 'CCE_SEQUENCIA_OCUPADA') {
    const xMotivo =
      body !== null && typeof body === 'object' && 'xMotivo' in body
        ? String((body as { xMotivo: unknown }).xMotivo)
        : message;
    return new NFeCartaCorrecaoSequenciaOcupadaError(message, xMotivo, body);
  }

  if (status === 400) return new NFeBadRequestError(message, body);
  if (status === 401 || status === 403) return new NFeAuthError(message, status, body);
  if (status === 404) {
    return new NFePedidoNotFoundError(context.pedidoId ?? '(unknown)', body);
  }
  if (status === 409) {
    // 409 is shared: the inutilização pre-check abort carries an explicit
    // marker; everything else at 409 is the bloquearEmissaoNFe emit block.
    if (bodyCode === 'INUTILIZACAO_ABORTED') {
      return new NFeInutilizacaoAbortedError(message, body);
    }
    return new NFeBlockedError(context.pedidoId ?? '(unknown)', body);
  }
  if (status === 422) {
    // The route returns the full EmitResult on 422 — extract cStat + xMotivo.
    const result = body as Partial<NFeEmitResult> | null;
    return new NFeRejectedError(result?.cStat ?? '(unknown)', result?.xMotivo ?? message, body);
  }
  if (status === 503) return new NFeRuntimeNotReadyError(message, body);
  return new NFeServerError(message, status, body);
}

/** The route's `error` text, or `HTTP <status>` when the body has none. */
function mensagemDoCorpo(body: unknown, status: number): string {
  return body !== null && typeof body === 'object' && 'error' in body
    ? String((body as { error: unknown }).error)
    : `HTTP ${status}`;
}

/**
 * Error mapping for the cert endpoints (`/api/nfe/certificado`). The upload
 * **never contacts SEFAZ**, so its 422 is a cert-validation failure carrying a
 * pt-BR `error` message — NOT an `NFeRejectedError` ("SEFAZ rejected: …"), which
 * the generic 422 mapping would wrongly produce. Auth (401/403) still maps to
 * `NFeAuthError`; everything else becomes an `NFeCertificateError` whose message
 * is the route's pt-BR text, ready to show.
 */
function certErrorFromResponse(status: number, body: unknown): NFeHttpError {
  const message =
    body !== null && typeof body === 'object' && 'error' in body
      ? String((body as { error: unknown }).error)
      : `HTTP ${status}`;
  if (status === 401 || status === 403) return new NFeAuthError(message, status, body);
  const code =
    body !== null && typeof body === 'object' && 'code' in body
      ? String((body as { code: unknown }).code)
      : undefined;
  return new NFeCertificateError(message, status, body, code);
}

/**
 * Construct the HTTP client. The returned object is stateless modulo
 * the auth-token callback — safe to share across requests.
 */
export function createNFeHttpClient(config: NFeHttpClientConfig): NFeHttpClient {
  const baseUrl = normalizeBase(config.baseUrl);
  const doFetch = config.fetch ?? globalThis.fetch;

  async function call<S extends z.ZodType>(
    operacao: Operacao,
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    schema: S,
    init: {
      body?: unknown;
      context?: { pedidoId?: string };
      /** Override the default status→error mapping (cert endpoints use this). */
      mapError?: (status: number, body: unknown) => NFeHttpError;
    } = {},
  ): Promise<z.infer<S>> {
    // Outside the deadline: Firebase Auth bounds its own token refresh, and the
    // window measures the ROUTE, not the SDK.
    const token = await config.getAuthToken();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    };
    const requestInit: RequestInit = { method, headers };
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      requestInit.body = JSON.stringify(init.body);
    }

    const timeoutMs = NFE_PRAZO_MS[NFE_NIVEL_POR_OPERACAO[operacao]];
    const prazo = abrirPrazo(timeoutMs);
    requestInit.signal = prazo.signal;

    // ⚠️ The body read is INSIDE the window and the mapping: a route that sends
    // its headers and then stalls would otherwise hang past the deadline, and an
    // abort landing mid-body would escape as a raw DOMException that every
    // caller's `NFeHttpError || NFeNetworkError` narrowing rethrows.
    let res: Response;
    let text: string;
    try {
      res = await doFetch(`${baseUrl}${path}`, requestInit);
      text = await res.text();
    } catch (err) {
      throw erroDeTransporte(err, prazo, operacao, timeoutMs);
    } finally {
      prazo.liberar();
    }

    if (!res.ok) {
      // Tolerate empty bodies on errors (some 503 paths don't ship JSON).
      let body: unknown = null;
      if (text.length > 0) {
        try {
          body = JSON.parse(text);
        } catch (err) {
          if (err instanceof SyntaxError) {
            // Server returned non-JSON. Keep the raw text as the body —
            // preserves diagnostics on the ERROR path, where the mapper decides
            // what reaches the caller.
            body = { error: text };
          } else {
            throw err;
          }
        }
      }
      // ⚠️ Before ANY status mapping, including the cert endpoints' `mapError`:
      // a 504 no route of ours wrote is the platform giving up on the request,
      // and `apps/nfe` may still be running it. As an `NFeServerError` it would
      // be retryable. (Only a READABLE 504 lands here — same-origin or
      // server-side. The cross-origin browser case arrives as a late network
      // failure: see `erroDeTransporte`.)
      if (ehTempoEsgotadoNoGateway(res.status, body)) throw tempoEsgotadoNoGateway(operacao);
      const mapError =
        init.mapError ?? ((s: number, b: unknown) => errorFromResponse(s, b, init.context ?? {}));
      throw mapError(res.status, body);
    }

    const leitura = lerRespostaJson(text, schema);
    if (leitura.ok) return leitura.data;

    // ⚠️ The success path deliberately does NOT reuse the error path's
    // `{ error: text }` fallback. On an error a raw body is diagnostics; on a
    // 2xx it is a body claiming to be a fiscal result, and handing it on is how
    // an empty 200 on `/api/nfe/emitir` used to assert "authorized" with no
    // chave, no nRec and no cStat.
    // ⚠️ EMPTY and NON-JSON share the first arm: neither is version skew — in
    // both the request failed to reach a route that answers JSON. An empty 200
    // on `/api/nfe/emitir` is the sharpest case in the repo, so it must not be
    // reported as a field problem.
    throw new NFeSchemaError(
      leitura.motivo !== 'formato'
        ? `A integração fiscal respondeu HTTP ${String(res.status)} sem um corpo JSON — o ` +
            'pedido não chegou à rota esperada.'
        : 'A integração fiscal respondeu num formato que este aplicativo não reconhece. ' +
            `Campos inválidos: ${resumirCampos(leitura.campos)}.`,
      res.status,
      leitura.motivo !== 'formato' ? [] : leitura.campos,
    );
  }

  /** Like `call`, but for a binary (non-JSON) success body. Errors are JSON. */
  async function fetchArtifact(
    operacao: Operacao,
    path: string,
    fallbackName: string,
    context: { pedidoId?: string } = {},
  ): Promise<NFeDanfeArtifact> {
    const token = await config.getAuthToken();
    const timeoutMs = NFE_PRAZO_MS[NFE_NIVEL_POR_OPERACAO[operacao]];
    const prazo = abrirPrazo(timeoutMs);

    // ⚠️ Both bodies — the error JSON and the success Blob — are read inside the
    // window, for the same reason as in `call`: a stalled DANFE render must end
    // in a typed timeout, not a spinner or a raw DOMException. Nothing is
    // printed or saved until this returns, so the deadline sits BEFORE the side
    // effect `reprintCheckout.ts` protects.
    let res: Response;
    let text = '';
    let blob: Blob | null = null;
    try {
      res = await doFetch(`${baseUrl}${path}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal: prazo.signal,
      });
      if (res.ok) blob = await res.blob();
      else text = await res.text();
    } catch (err) {
      throw erroDeTransporte(err, prazo, operacao, timeoutMs);
    } finally {
      prazo.liberar();
    }
    if (!res.ok || blob === null) {
      let body: unknown = null;
      if (text.length > 0) {
        try {
          body = JSON.parse(text);
        } catch (err) {
          if (err instanceof SyntaxError) body = { error: text };
          else throw err;
        }
      }
      if (ehTempoEsgotadoNoGateway(res.status, body)) throw tempoEsgotadoNoGateway(operacao);
      // The DANFE route's 422 means "not renderable" (a presentation
      // precondition), NOT a SEFAZ rejection — `errorFromResponse` would
      // mis-map it to `NFeRejectedError`. Surface the dedicated error instead.
      if (res.status === 422) {
        const message =
          body !== null && typeof body === 'object' && 'error' in body
            ? String((body as { error: unknown }).error)
            : 'DANFE indisponível';
        throw new NFeDanfeUnavailableError(message, body);
      }
      throw errorFromResponse(res.status, body, context);
    }
    return {
      blob,
      filename: filenameFromDisposition(res.headers.get('content-disposition')) ?? fallbackName,
      contentType: res.headers.get('content-type') ?? 'application/octet-stream',
    };
  }

  return {
    emitir: (pedidoId) =>
      call('emitir', 'POST', '/api/nfe/emitir', nfeEmitResultSchema, {
        body: { pedidoId },
        context: { pedidoId },
      }),
    emitirLote: (pedidoIds) =>
      call('emitirLote', 'POST', '/api/nfe/emitir-lote', nfeBatchEmitResultSchema, {
        body: { pedidoIds: [...pedidoIds] },
      }),
    consultar: (chave) =>
      call(
        'consultar',
        'GET',
        `/api/nfe/consultar?chave=${encodeURIComponent(chave)}`,
        nfeConsultaResultSchema,
      ),
    verificar: (filialId, enviNfeMsgIds) =>
      call('verificar', 'POST', '/api/nfe/verificar', nfeVerificarResultSchema, {
        body: { filialId, enviNfeMsgIds: [...enviNfeMsgIds] },
      }),
    processarPendentes: () =>
      call(
        'processarPendentes',
        'POST',
        '/api/nfe/processar-pendentes',
        nfeProcessarPendentesResultSchema,
        {
          body: {},
        },
      ),
    cancelar: (pedidoId, nfeId, xJust) =>
      call('cancelar', 'POST', '/api/nfe/cancelar', nfeEmitResultSchema, {
        body: { pedidoId, nfeId, xJust },
        context: { pedidoId },
      }),
    inutilizar: (args) =>
      call('inutilizar', 'POST', '/api/nfe/inutilizar', nfeInutilizarResultSchema, {
        body: { ...args },
      }),
    desvincular: (pedidoId, nfeId, chave) =>
      call('desvincular', 'POST', '/api/nfe/desvincular', nfeDesvincularResultSchema, {
        body: { pedidoId, nfeId, chave },
        context: { pedidoId },
        // Every 409 of this route is a refusal with its own pt-BR reason — never
        // the emit block the generic mapping reads a 409 as.
        mapError: (status, body) =>
          status === 409
            ? new NFeDesvinculoRecusadoError(mensagemDoCorpo(body, status), body)
            : errorFromResponse(status, body, { pedidoId }),
      }),
    cartaCorrecao: (pedidoId, nfeId, xCorrecao) =>
      call('cartaCorrecao', 'POST', '/api/nfe/carta-correcao', nfeCartaCorrecaoResultSchema, {
        body: { pedidoId, nfeId, xCorrecao },
        context: { pedidoId },
      }),
    danfe: (pedidoId, nfeId, format, dpi) => {
      const params = new URLSearchParams({ pedidoId, nfeId, format });
      if (dpi != null) params.set('dpi', String(dpi));
      const ext = format === 'zpl2' ? 'zpl2' : 'pdf';
      return fetchArtifact('danfe', `/api/nfe/danfe?${params.toString()}`, `danfe.${ext}`, {
        pedidoId,
      });
    },
    cartaCorrecaoDanfe: (pedidoId, nfeId, cceId) => {
      const params = new URLSearchParams({ pedidoId, nfeId, cceId });
      return fetchArtifact(
        'cartaCorrecaoDanfe',
        `/api/nfe/carta-correcao/danfe?${params.toString()}`,
        'carta-correcao.pdf',
        { pedidoId },
      );
    },
    statusServico: (target, filialId) =>
      call(
        'statusServico',
        'GET',
        `/api/nfe/status-servico?target=${encodeURIComponent(target)}&filialId=${encodeURIComponent(filialId)}`,
        nfeStatusServicoResultSchema,
      ),
    consultaCadastro: (cnpj, uf, filialId) =>
      // POST (not GET) so the queried CNPJ travels in the body, never in a URL
      // that would land in access logs / proxies / browser history.
      call(
        'consultaCadastro',
        'POST',
        '/api/nfe/consulta-cadastro',
        nfeConsultaCadastroResultSchema,
        {
          body: { cnpj, uf, filialId },
        },
      ),
    uploadCertificado: (filialId, pfxBase64, password, filename) =>
      call('uploadCertificado', 'POST', '/api/nfe/certificado', nfeCertificadoMetaSchema, {
        body: { filialId, pfxBase64, password, filename },
        mapError: certErrorFromResponse,
      }),
    deleteCertificado: async (filialId) => {
      await call(
        'deleteCertificado',
        'DELETE',
        `/api/nfe/certificado?filialId=${encodeURIComponent(filialId)}`,
        nfeOkSchema,
        { mapError: certErrorFromResponse },
      );
    },
  };
}
