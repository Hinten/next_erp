import { z } from 'zod';
import { dataCivilNoFuso, somarDiasCivis } from '@delfrance/core/datetime';
import { FUSO_FISCAL } from './simplesNacional/competencia';

/* -------------------------------------------------------------------------- */
/*          Loja Integrada conta: the wire contract of apps/loja-integrada    */
/* -------------------------------------------------------------------------- */

/**
 * The shared wire contract between `apps/loja-integrada` (the routes that store,
 * renew and report a conta's Personal Token) and `apps/web` (the credential
 * panel). ONE definition, imported by both sides: `apps/web` has no dependency
 * edge to any app, so anything the panel and the routes must agree on lives
 * here or is written twice.
 *
 * Pure and total: no clock, no network, no Firestore. Every function takes the
 * instant it reasons about as a parameter.
 *
 * It holds: the expiry arithmetic and the accepted date window, the error
 * `code`s, the request bodies of the two `PUT`s, and every answer shape (the
 * status projection, the write answer, the removal answer, the error envelope).
 *
 * ⚠️ A NEW file on purpose, not a block inside `integracao.ts`: that file sits on
 * the NF-e live lane's path list, so every push touching it would cost a SEFAZ
 * homologação emission. This one is on no such list.
 */

/** A day, in milliseconds. */
const DIA_MS = 24 * 60 * 60 * 1000;

/**
 * The expiry aviso is raised at or below this many whole days left, and
 * resolved above it. Loja Integrada's own painel offers "Renovar" from 30 days
 * before the expiry, so the warning starts the day the remedy exists.
 */
export const LIMIAR_AVISO_TOKEN_LI_DIAS = 30;

/**
 * The furthest expiry date a save or a renewal accepts, in whole days from
 * today (São Paulo). Loja Integrada's help documents a Personal Token as valid
 * for three months, so a DATE past this is a typo in the year, never a real
 * one. Some slack over 92 days on purpose: a renewal on the last day of a month
 * must not be refused.
 *
 * ⚠️ A token whose painel shows NO expiry is not a far-away date: the operator
 * says so explicitly and the write carries `expiraEm: null`
 * ({@link corpoSalvarCredencialLiSchema}), which no window applies to.
 */
export const VALIDADE_TOKEN_LI_MAX_DIAS = 120;

/** The civil-date window an expiry date must fall in, both ends inclusive. */
export interface JanelaDeValidadeTokenLi {
  /** Today in São Paulo, `YYYY-MM-DD` — the earliest date accepted. */
  readonly desde: string;
  /** Today + {@link VALIDADE_TOKEN_LI_MAX_DIAS}, `YYYY-MM-DD` — the latest one. */
  readonly ate: string;
}

/**
 * The expiry dates a save or a renewal accepts at instant `agoraMs`: from today
 * to today + {@link VALIDADE_TOKEN_LI_MAX_DIAS}, as São Paulo CIVIL dates.
 *
 * ONE rule for both surfaces: the routes refuse a date outside it (422), and the
 * panel's date picker offers exactly it, so the picker can never offer a date
 * the route refuses.
 *
 * ⚠️ Civil dates in {@link FUSO_FISCAL}, never UTC: at 23:30 in São Paulo it is
 * already tomorrow in UTC, and a UTC "today" would refuse the operator's today.
 *
 * Both bounds are `YYYY-MM-DD` with a four-digit year, so they compare as
 * strings in calendar order.
 */
export function janelaDeValidadeTokenLi(agoraMs: number): JanelaDeValidadeTokenLi {
  const desde = dataCivilNoFuso(agoraMs, FUSO_FISCAL);
  const ate = somarDiasCivis(desde, VALIDADE_TOKEN_LI_MAX_DIAS);
  // Unreachable for any real clock: `desde` is a well-formed date, and adding
  // 120 days leaves Temporal's range only past the year 275 760.
  if (ate === null) {
    throw new RangeError(`janelaDeValidadeTokenLi: data fora do intervalo (${desde})`);
  }
  return { desde, ate };
}

/**
 * Whole days until the token's stated expiry.
 *
 * `Math.floor`, so the last partial day reads `0` rather than `1`: an operator
 * told "1 day left" on the morning it expires would plan for tomorrow. Negative
 * past the expiry, which is a real state — the date the operator copied has
 * passed, and unless the owner renewed it in the painel the token is revoked.
 *
 * Both arguments are epoch MILLISECONDS.
 */
export function diasParaExpirarLi(expiraEmMs: number, agoraMs: number): number {
  return Math.floor((expiraEmMs - agoraMs) / DIA_MS);
}

/**
 * How the stored expiry reads today. `nao-expira` is the operator's explicit
 * "o token não expira" (a stored `tokenExpiraEmMs: null`), never an unknown
 * date: nothing about it is ever warned about.
 */
export const situacaoValidadeTokenLiSchema = z.enum(['ok', 'expirando', 'vencido', 'nao-expira']);
export type SituacaoValidadeTokenLi = z.infer<typeof situacaoValidadeTokenLiSchema>;

export const SITUACAO_VALIDADE_TOKEN_LI = {
  ok: 'ok',
  expirando: 'expirando',
  vencido: 'vencido',
  naoExpira: 'nao-expira',
} as const satisfies Record<string, SituacaoValidadeTokenLi>;

/**
 * `ok` above {@link LIMIAR_AVISO_TOKEN_LI_DIAS}, `expirando` from that down to
 * `0` (the last day — "vence hoje"), `vencido` below `0`.
 *
 * ⚠️ The same threshold the expiry aviso uses (`<=`), so the panel's colour and
 * the inbox never disagree about one conta.
 */
export function situacaoValidadeTokenLi(dias: number): SituacaoValidadeTokenLi {
  if (dias < 0) return SITUACAO_VALIDADE_TOKEN_LI.vencido;
  if (dias <= LIMIAR_AVISO_TOKEN_LI_DIAS) return SITUACAO_VALIDADE_TOKEN_LI.expirando;
  return SITUACAO_VALIDADE_TOKEN_LI.ok;
}

/**
 * The `code` of every error envelope (`{ error, code, issues? }`) the routes of
 * `apps/loja-integrada` answer with: the conta routes (`…/conta/[id]…`), among
 * them the catalogue reads (`GET …/conta/[id]/{categorias,marcas,grades}` and
 * `GET …/conta/[id]/grades/[gradeId]`, step 10), the pedidos routes
 * (`PUT …/pedidos/[pedidoId]/rota-etiqueta`, the label routing, and
 * `GET …/pedidos/[pedidoId]/pagamento`, the paid re-check), the product import
 * routes (`…/conta/[id]/importacoes…`, step 9), the stock routes
 * (`POST …/enviar-estoque` and `POST …/conta/[id]/estoque/reconciliar`, step
 * 12), the price routes (`POST …/enviar-precos` and
 * `POST …/conta/[id]/preco/atualizar`, step 13) and the listing routes
 * (`POST …/publicar`, `POST …/anuncio-status`, `GET …/conta/[id]/anuncio/[produtoId]` and
 * `POST …/desvincular`, step 11).
 * The web keys its copy and its decisions on `code`, never on the status alone: a 422 can mean
 * "refused by Loja Integrada" or "malformed, never sent", and a 503 can mean
 * "retry" or "switched off until the cutover" — each needs its own advice.
 */
export const CODIGO_ERRO_LI = {
  /**
   * 400 — the id cannot be a document id: empty, containing `/`, or exactly `.`
   * or `..` (`naoDocId`); a conta id additionally refuses any `.`.
   */
  idInvalido: 'LI_ID_INVALIDO',
  /**
   * 400 — the body is not JSON, or not the expected shape, or names a variation its produto does
   * not have (paths only).
   */
  corpoInvalido: 'LI_CORPO_INVALIDO',
  /** 422 — the expiry date is not a real `YYYY-MM-DD` date. */
  validadeInvalida: 'LI_VALIDADE_INVALIDA',
  /** 422 — the expiry date is before today (São Paulo). */
  validadePassada: 'LI_VALIDADE_PASSADA',
  /** 422 — the expiry date is after today + {@link VALIDADE_TOKEN_LI_MAX_DIAS}. */
  validadeDistante: 'LI_VALIDADE_DISTANTE',
  /** 404 — no conta with this id, or it is not a Loja Integrada conta. */
  contaNaoEncontrada: 'LI_CONTA_NAO_ENCONTRADA',
  /** 409 — the conta is inactive. */
  contaInativa: 'LI_CONTA_INATIVA',
  /** 409 — the conta holds no token. */
  credencialAusente: 'LI_CREDENCIAL_AUSENTE',
  /** 409 — the stored credential does not parse (paths only). Remove it, then save. */
  credencialInvalida: 'LI_CREDENCIAL_INVALIDA',
  /** 409 — the credential changed after the operator's page read it. */
  credencialAlterada: 'LI_CREDENCIAL_ALTERADA',
  /** 409 — Loja Integrada refused the stored token; the conta is parked. */
  reconexaoPendente: 'LI_RECONEXAO_PENDENTE',
  /** 409 — the same token is already stored on another Loja Integrada conta. */
  tokenDeOutraConta: 'LI_TOKEN_DE_OUTRA_CONTA',
  /** 422 — Loja Integrada refused the candidate token (401/403). */
  tokenRecusado: 'LI_TOKEN_RECUSADO',
  /** 422 — the candidate token is malformed; nothing reached Loja Integrada. */
  tokenInvalido: 'LI_TOKEN_INVALIDO',
  /** 502 — the validation could not conclude anything; nothing was saved. */
  validacaoInconclusiva: 'LI_VALIDACAO_INCONCLUSIVA',
  /** 503 — the park lost its precondition three times in a row; retry. */
  estacionamentoEmConflito: 'LI_ESTACIONAMENTO_EM_CONFLITO',
  /**
   * 503 — the backend's read switch (`LOJA_INTEGRADA_CHAMADAS`) is not `on`, so
   * it calls Loja Integrada for nothing: nothing was sent and nothing was saved.
   * The state of every environment until the cutover (mock only), and after it
   * the answer to a mis-set value (`ON`, ` on`, `true`); retrying does not help.
   */
  chamadasDesligadas: 'LI_CHAMADAS_DESLIGADAS',
  /** 404 — no pedido with this id (the pedidos routes). */
  pedidoNaoEncontrado: 'LI_PEDIDO_NAO_ENCONTRADO',
  /**
   * 409 — Loja Integrada answered 404 for an order the ERP imported from it. Imported
   * orders do not disappear from the store, so this points at the conta's credential
   * (another store's token), never at a vanished order. Blocks the paid re-check.
   */
  pedidoAusenteNaLoja: 'LI_PEDIDO_AUSENTE_NA_LOJA',
  /**
   * 502 — Loja Integrada answered with ANOTHER order: its `numero`, or its shipment
   * id, differs from the pedido's. Like the 409 above, a credential problem; blocks
   * the paid re-check.
   */
  pedidoDivergente: 'LI_PEDIDO_DIVERGENTE',
  /**
   * 503 — Loja Integrada throttled the call (429). The route does not retry; the
   * caller may, a little later.
   */
  limiteDeChamadas: 'LI_LIMITE_DE_CHAMADAS',
  /** 504 — Loja Integrada did not answer before the request deadline. */
  tempoEsgotadoLoja: 'LI_TEMPO_ESGOTADO_LOJA',
  /**
   * 502 — Loja Integrada is unreachable, answered 5xx, or answered a body that
   * does not parse. Transient as far as the caller is concerned.
   */
  lojaIndisponivel: 'LI_LOJA_INDISPONIVEL',
  /**
   * 503 — the label routing's pedido write lost its precondition three times in a
   * row (another writer kept changing the pedido); nothing was written. Retry.
   */
  rotaEmConflito: 'LI_ROTA_EM_CONFLITO',
  /**
   * 409 — Loja Integrada answered 404 for the grade the catalogue route asked for:
   * deleted in the painel, or the conta's token is another store's. Never cached.
   */
  gradeAusenteNaLoja: 'LI_GRADE_AUSENTE_NA_LOJA',
  /**
   * 502 — a catalogue list needs more pages than the route may read
   * (`MAX_PAGINAS_CATALOGO_LI`). The list is refused whole, never truncated.
   */
  catalogoExcedeLimite: 'LI_CATALOGO_EXCEDE_LIMITE',
  /**
   * 502 — Loja Integrada refused (403) a catalogue read other than the category
   * list. Only that list fails: the conta is NOT parked, so its orders keep flowing.
   */
  recursoNaoPermitido: 'LI_RECURSO_NAO_PERMITIDO',
  /**
   * 409 — the conta already has a product import running (`pendente` or
   * `executando`); the envelope's `jobId` names it, so the web attaches to it.
   * Only the import's start route answers it.
   */
  importacaoEmAndamento: 'LI_IMPORTACAO_EM_ANDAMENTO',
  /** 404 — no product import with this id for this conta (another conta's job reads the same). */
  importacaoNaoEncontrada: 'LI_IMPORTACAO_NAO_ENCONTRADA',
  /** 409 — the product import already ended (cancelling it again changes nothing). */
  importacaoEncerrada: 'LI_IMPORTACAO_ENCERRADA',
  /**
   * 503 — a cancel lost its write to the running import on every attempt (the job kept recording
   * its progress between the read and the write). Nothing was written and the job still runs; a
   * retry re-decides from a fresh read. Only the import's cancel route answers it.
   */
  importacaoEmConflito: 'LI_IMPORTACAO_EM_CONFLITO',
  /**
   * 503 — the stock valve (`LOJA_INTEGRADA_MODO_ESTOQUE`) is `off` on this backend, so no stock
   * send or reconcile would run: the stock routes (step 12) enqueue nothing. Like the read switch,
   * the state of every environment until the cutover; retrying does not help.
   */
  estoqueDesligado: 'LI_ESTOQUE_DESLIGADO',
  /**
   * 503 — the backend's Cloud Tasks valve (`LOJA_INTEGRADA_TASKS_DISABLED=1`) is closed: a route
   * that enqueues does nothing. A deployment decision; retrying does not help.
   */
  tarefasDesligadas: 'LI_TAREFAS_DESLIGADAS',
  /**
   * 409 — a stock reconcile run holds its lease; the envelope's `execucaoId` names it. Nothing was
   * enqueued: the running chain covers every conta. "Atualizar preços" (step 13) answers it too: its
   * request needs a run of its own. The running one may be this conta's own earlier request.
   */
  reconcileEmAndamento: 'LI_RECONCILE_EM_ANDAMENTO',
  /**
   * 409 — the conta names no depósito, so no stock can be sent or reconciled for it — and an
   * "Atualizar preços" run, which holds only contas with one, would leave it out.
   */
  contaSemDeposito: 'LI_CONTA_SEM_DEPOSITO',
  /**
   * 400 — the manual stock or price push would enqueue more children than one request may (the
   * envelope's `limite` and `encontrados`). Refused whole, never truncated; nothing was enqueued.
   */
  selecaoExcedeLimite: 'LI_SELECAO_EXCEDE_LIMITE',
  /**
   * 503 — the price valve (`LOJA_INTEGRADA_MODO_PRECO`) is `off` on this backend: both price routes
   * (step 13) enqueue nothing. The state of every environment until the cutover; retrying does not
   * help.
   */
  precoDesligado: 'LI_PRECO_DESLIGADO',
  /**
   * 409 — the conta names no NORMAL price tabela, so no price can be derived for it. Nothing was
   * enqueued.
   */
  contaSemTabelaNormal: 'LI_CONTA_SEM_TABELA_NORMAL',
  /**
   * 409 — bulk price sends are still queued (the price slot is in the future): "Atualizar preços"
   * enqueued nothing. It clears by itself when they have left.
   */
  precoDrenando: 'LI_PRECO_DRENANDO',
  /**
   * 503 — the listing valve (`LOJA_INTEGRADA_MODO_ANUNCIO`) is `off` on this backend: a route that
   * starts a listing job (step 11) reads, saves and enqueues nothing. The state of every environment
   * until the cutover; retrying does not help.
   */
  anuncioDesligado: 'LI_ANUNCIO_DESLIGADO',
  /** 409 — a listing job of this produto is running. Nothing was saved, enqueued or unlinked. */
  anuncioEmAndamento: 'LI_ANUNCIO_EM_ANDAMENTO',
  /**
   * 409 — another save changed the listing card after the page was opened. Nothing was saved; the
   * envelope's `fichaEm` is the stored card's stamp.
   */
  fichaDesatualizada: 'LI_FICHA_DESATUALIZADA',
  /**
   * 422 — the produto cannot be sent as it is, or is a variation where its main product was meant
   * (the card's read, the unlink); the envelope's `recusas` says why. Nothing was enqueued. The
   * typed card was saved exactly when `fichaEm` is there.
   */
  anuncioRecusado: 'LI_ANUNCIO_RECUSADO',
  /**
   * 503 — the card was saved (`fichaEm`), but the job's first task could not be queued: no job runs,
   * and the next click may start one.
   */
  anuncioNaoIniciado: 'LI_ANUNCIO_NAO_INICIADO',
  /**
   * 503 — a write on the listing document, or an unlink's delete, lost to another writer on every
   * attempt. Nothing was enqueued; a retry decides from a fresh read. An unlink may have deleted
   * some links by then: its sentence says when it did.
   */
  anuncioEmConflito: 'LI_ANUNCIO_EM_CONFLITO',
  /**
   * 500 — the stored listing document does not read, so nothing can be decided on it. Nothing was
   * saved, enqueued or unlinked; retrying does not help.
   */
  anuncioIlegivel: 'LI_ANUNCIO_ILEGIVEL',
  /** 404 — the produto whose listing card or unlink was asked for is not in the ERP. */
  produtoNaoEncontrado: 'LI_PRODUTO_NAO_ENCONTRADO',
} as const;
export type CodigoErroLi = (typeof CODIGO_ERRO_LI)[keyof typeof CODIGO_ERRO_LI];

/** A civil date, `YYYY-MM-DD` — never a `Date`, so no zone can shift it. */
const DATA_CIVIL = /^\d{4}-\d{2}-\d{2}$/;

/**
 * What `GET /api/marketplace/loja-integrada/conta/[id]` answers: an explicit
 * PROJECTION of the credential document, never the document.
 *
 * ⚠️ It carries no token, no fingerprint and no `refCredencial` — the park's
 * ref is an internal guard input, not something an operator acts on.
 *
 * NON-strict on purpose: a later step may add a field, and a browser built
 * against this version must keep parsing the answer (unknown keys are
 * stripped, never refused).
 *
 * Units: `atualizadoEmMs` / `reconexaoPendente.desdeMs` are MILLISECONDS for
 * display; `versaoCredencialUs` is the MICROSECONDS of the credential
 * document's last commit — an opaque version the panel echoes back as
 * `versaoEsperada` on its next write, never a clock to render or compare.
 */
export const statusContaLojaIntegradaSchema = z.object({
  configurado: z.boolean(),
  /**
   * The expiry as a São Paulo civil date. `null` when no token is stored, and
   * when the stored token does not expire — `situacaoValidade` tells the two
   * apart (`null` vs `nao-expira`), never this field.
   */
  expiraEm: z.string().regex(DATA_CIVIL).nullable(),
  /** `null` exactly when `expiraEm` is. */
  diasParaExpirar: z.number().int().nullable(),
  /** `null` only when no token is stored; `nao-expira` for a token with no expiry. */
  situacaoValidade: situacaoValidadeTokenLiSchema.nullable(),
  /** ms — when the stored token was last validated (save or renewal). */
  atualizadoEmMs: z.number().int().nullable(),
  /** µs — the credential document's commit time; echo it, never interpret it. */
  versaoCredencialUs: z.number().int().nonnegative().nullable(),
  reconexaoPendente: z
    .object({
      /** ms, for display only. */
      desdeMs: z.number().int(),
      status: z.union([z.literal(401), z.literal(403)]),
    })
    .nullable(),
});
export type StatusContaLojaIntegrada = z.infer<typeof statusContaLojaIntegradaSchema>;

/**
 * What a successful save (`PUT …/credencial`) or renewal (`PUT …/credencial/validade`)
 * answers: the status computed from the values just written, plus whether that
 * write closed an open "token recusado" aviso.
 */
export const respostaCredencialLojaIntegradaSchema = statusContaLojaIntegradaSchema.extend({
  reconexaoResolvida: z.boolean(),
});
export type RespostaCredencialLojaIntegrada = z.infer<typeof respostaCredencialLojaIntegradaSchema>;

/* -------------------------------------------------------------------------- */
/*                               Request bodies                                */
/* -------------------------------------------------------------------------- */

/**
 * The longest Personal Token a save accepts, after trimming. The real length is
 * not documented anywhere we could read; this only bounds the body.
 */
export const MAX_TOKEN_LI = 1024;

/** The version a write carries: the `versaoCredencialUs` the panel last read. */
const versaoCredencialSchema = z.number().int().nonnegative();

/**
 * `PUT /api/marketplace/loja-integrada/conta/[id]/credencial` — validate a
 * Personal Token against Loja Integrada and store it.
 *
 * - `token` is trimmed at BOTH ends here, once (a paste often carries a trailing
 *   line break), and never anywhere else. Whitespace INSIDE it is kept: the
 *   package refuses it before any request, and the route answers that as a
 *   malformed token rather than guessing what was meant.
 * - `expiraEm` is the date the operator copied from the painel, or `null` when
 *   the operator states the token does not expire (the painel shows no expiry).
 *   ⚠️ The key is REQUIRED either way, `.nullable()` and never `.default(null)`:
 *   a body that forgets the field is a 400, never a silent "não expira". Only
 *   its type is checked here: a bad or out-of-window date is a 422 from the
 *   route, so the panel can show it on the date field instead of as a
 *   malformed request; `null` skips the window altogether.
 * - `versaoEsperada` is `null` when the panel saw no stored token, otherwise the
 *   `versaoCredencialUs` it last read. A mismatch is a 409, before any call.
 *
 * Strict: an unknown key is a 400.
 */
export const corpoSalvarCredencialLiSchema = z.strictObject({
  token: z.string().trim().min(1).max(MAX_TOKEN_LI),
  expiraEm: z.string().nullable(),
  versaoEsperada: versaoCredencialSchema.nullable(),
});
export type CorpoSalvarCredencialLi = z.input<typeof corpoSalvarCredencialLiSchema>;

/**
 * `PUT /api/marketplace/loja-integrada/conta/[id]/credencial/validade` — the
 * token was renewed in the painel (renewal keeps the SAME token, which is never
 * shown again), so the stored one is re-validated and only its expiry changes.
 * There is always a stored token to renew, so the version is never `null`.
 *
 * `expiraEm` as in {@link corpoSalvarCredencialLiSchema}: a date, or `null` for
 * "o token não expira" — so the stored token moves between the two either way
 * without being pasted again.
 */
export const corpoRenovarValidadeLiSchema = z.strictObject({
  expiraEm: z.string().nullable(),
  versaoEsperada: versaoCredencialSchema,
});
export type CorpoRenovarValidadeLi = z.input<typeof corpoRenovarValidadeLiSchema>;

/* -------------------------------------------------------------------------- */
/*                         Other answers of the routes                         */
/* -------------------------------------------------------------------------- */

/** What `DELETE …/conta/[id]/credencial` answers. It is idempotent. */
export const respostaRemocaoCredencialLiSchema = z.object({ ok: z.literal(true) });
export type RespostaRemocaoCredencialLi = z.infer<typeof respostaRemocaoCredencialLiSchema>;

/**
 * Every non-2xx body of the conta routes and the pedidos routes: the repo's
 * `{ error, code, issues? }` envelope, plus the fields only some outcomes
 * carry.
 *
 * - `issues` — field PATHS only, never a value;
 * - `status` — the HTTP status Loja Integrada answered, on a refused or
 *   inconclusive validation (`null` when there was none);
 * - `correlationId` — the validation call's id, to find it in the logs;
 * - `jobId` — the RUNNING product import, on `LI_IMPORTACAO_EM_ANDAMENTO`
 *   only, so the web attaches to it instead of starting another;
 * - `execucaoId` — the RUNNING stock reconcile, on `LI_RECONCILE_EM_ANDAMENTO`
 *   only (step 12);
 * - `limite` and `encontrados` — the manual stock or price push's cap and the
 *   children it found before it stopped looking (a LOWER bound), on
 *   `LI_SELECAO_EXCEDE_LIMITE` only (step 12);
 * - `recusas` — why a listing is refused, one entry per problem, on
 *   `LI_ANUNCIO_RECUSADO` (step 11);
 * - `fichaEm` — when that click's card was saved, on every envelope of a click
 *   that saved it (a 500 without this envelope may have saved it too); on
 *   `LI_FICHA_DESATUALIZADA`, the stored card's own stamp (step 11).
 *
 * `code` is a plain string rather than {@link CODIGO_ERRO_LI}'s union: a code a
 * newer backend adds must still parse in an older browser.
 *
 * ⚠️ No envelope ever carries the token, its fingerprint or a response body.
 */
export const erroContaLojaIntegradaSchema = z.object({
  error: z.string(),
  code: z.string(),
  issues: z.array(z.string()).nullable().optional(),
  status: z.number().int().nullable().optional(),
  correlationId: z.string().nullable().optional(),
  jobId: z.string().nullable().optional(),
  execucaoId: z.string().nullable().optional(),
  limite: z.number().int().nullable().optional(),
  encontrados: z.number().int().nullable().optional(),
  recusas: z
    .array(z.object({ codigo: z.string(), produtoId: z.string().nullable(), mensagem: z.string() }))
    .nullable()
    .optional(),
  fichaEm: z.number().nullable().optional(),
});
export type ErroContaLojaIntegrada = z.infer<typeof erroContaLojaIntegradaSchema>;
