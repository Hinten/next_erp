/**
 * Every HTTP answer the conta routes and the pedidos routes build, in the repo's
 * error envelope `{ error, code, issues? }` (`erroContaLojaIntegradaSchema` in
 * `@delfrance/schemas`, which the panel and the pedidos screens parse):
 *
 *  - this app's own errors (`erros.ts`): in a route's catch, narrow with
 *    {@link isLiAppError} (it only tests the error) and pass the match to
 *    {@link respostaDeErroLi}; the route rethrows anything else, so an
 *    unrelated failure surfaces as a 500 instead of being swallowed (root
 *    `CLAUDE.md` rule 6);
 *  - the request-level refusals the three conta routes share: a malformed id, a
 *    malformed body ({@link lerCorpoLi}), a refused expiry date, a validation
 *    verdict other than `aceito`, a token already stored on another conta, the
 *    read switch off (503), and a caller that went away (499);
 *  - the pedidos routes' own (step 15): a malformed pedido id, a pedido that does
 *    not exist, and the label routing's write losing its precondition on every
 *    attempt;
 *  - the catalogue routes' own (step 10): a malformed grade id, and the envelope
 *    of a read that gave no answer (the shared read-failure mapper's);
 *  - the product import routes' own (step 9): a malformed job id, a job that is
 *    not this conta's, a running import (with its `jobId`), a job already ended,
 *    and a cancel that kept losing its precondition;
 *  - the stock routes' own (step 12, PR 12-h): the stock valve off, the Cloud
 *    Tasks valve closed, a running reconcile (with its `execucaoId`), a conta with
 *    no depósito, and a push over its children bound (with `limite` and
 *    `encontrados`);
 *  - the price routes' own (step 13, PR 13-g): the price valve off, a conta with no
 *    normal tabela, a running reconcile, and bulk price sends still queued;
 *  - the listing routes' own (step 11): the listing valve off, a running job, a
 *    stale card (with the stored one's `fichaEm`), a refused produto (with its
 *    `recusas`), a job that could not be queued, a write that kept losing, a
 *    listing document that does not read, a malformed produto id, a produto
 *    that does not exist, a variation asked for as a main product, and an unlink
 *    that names a variation of no such family or deleted only some links.
 *
 * ⚠️ The ONE module under `lib/lojaIntegrada/` that imports `next/server`, and
 * therefore the one module step 3's functions bundle must never reach. Nothing
 * else in this folder imports it.
 *
 * ⚠️ `issues` carries field PATHS only. No envelope built here carries a token,
 * a fingerprint, a ref, a body or a pedido's data: every sentence is a literal here, comes from
 * the listing messages module of `@delfrance/schemas`, from `erros.ts` (built from the conta id
 * and paths) or `conta/validade.ts` (an already-validated civil date at most), or is a validation
 * verdict's `motivo`, which the package builds without the token or any body text.
 */
import { NextResponse } from 'next/server';
import type { z } from 'zod';
import { formatIsoNoFuso } from '@delfrance/core/datetime';
import { camposInvalidos, resumirCampos } from '@delfrance/core/wire';
import type { ValidacaoTokenLi } from '@delfrance/integrations-loja-integrada';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_ERRO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  type CodigoErroLi,
  type CodigoErroPedidoManualLi,
  type ErroContaLojaIntegrada,
  FUSO_FISCAL,
  MENSAGEM_INICIO_ANUNCIO_LI,
  type RecusaAnuncioLi,
  mensagemDoFimAnuncioLi,
  mensagemRecusaAnuncioLi,
} from '@delfrance/schemas';

import type { ValidadeRecusada } from '../conta/validade';
import type { ContaDoEstoqueLi } from '../estoque/contaDoEstoqueLi';
import type { VereditoContaPrecoLi } from '../preco/contaDoPrecoLi';

import type { FalhaDeLeituraLi } from './falhaDeLeituraLi';
import {
  LiAppError,
  LiChamadasDesligadasError,
  LiContaInativaError,
  LiContaNaoEncontradaError,
  LiContaParadaError,
  LiCredencialAlteradaError,
  LiCredencialAusenteError,
  LiCredencialInvalidaError,
  LiCredencialTrocadaError,
  LiEstacionamentoEmConflitoError,
} from './erros';

/** Every app error has a mapping; a new subclass must be added below. */
export function isLiAppError(err: unknown): err is LiAppError {
  return err instanceof LiAppError;
}

interface Mapeamento {
  readonly status: number;
  readonly code: CodigoErroLi;
  readonly issues?: readonly string[];
}

function mapear(err: LiAppError): Mapeamento {
  if (err instanceof LiContaNaoEncontradaError) {
    return { status: 404, code: CODIGO_ERRO_LI.contaNaoEncontrada };
  }
  if (err instanceof LiContaInativaError) {
    return { status: 409, code: CODIGO_ERRO_LI.contaInativa };
  }
  if (err instanceof LiCredencialAusenteError) {
    return { status: 409, code: CODIGO_ERRO_LI.credencialAusente };
  }
  if (err instanceof LiCredencialInvalidaError) {
    return { status: 409, code: CODIGO_ERRO_LI.credencialInvalida, issues: err.campos };
  }
  if (err instanceof LiCredencialAlteradaError) {
    return { status: 409, code: CODIGO_ERRO_LI.credencialAlterada };
  }
  if (err instanceof LiCredencialTrocadaError) {
    // Raised by the write context only (a functions run, never a route); the
    // same answer as the panel's lost race, so the mapper stays total.
    return { status: 409, code: CODIGO_ERRO_LI.credencialAlterada };
  }
  if (err instanceof LiContaParadaError) {
    return { status: 409, code: CODIGO_ERRO_LI.reconexaoPendente };
  }
  if (err instanceof LiEstacionamentoEmConflitoError) {
    // Transient by definition: three writers in a row won the same document.
    return { status: 503, code: CODIGO_ERRO_LI.estacionamentoEmConflito };
  }
  if (err instanceof LiChamadasDesligadasError) {
    // The same answer `respostaChamadasDesligadas` gives before the body is read.
    return { status: 503, code: CODIGO_ERRO_LI.chamadasDesligadas };
  }
  // A subclass nobody mapped is a bug in THIS file, not a client error.
  throw new TypeError(`respond.ts: ${err.name} não tem mapeamento HTTP`);
}

export function respostaDeErroLi(err: LiAppError): NextResponse {
  const m = mapear(err);
  return NextResponse.json(
    {
      error: err.message,
      code: m.code,
      ...(m.issues === undefined ? {} : { issues: [...m.issues] }),
    },
    { status: m.status },
  );
}

/* -------------------------------------------------------------------------- */
/*                 The request-level answers the routes share                  */
/* -------------------------------------------------------------------------- */

/** The optional fields of the envelope, beyond `error` and `code`. */
export interface ExtrasDoEnvelopeLi {
  /** Field PATHS only. */
  readonly issues?: readonly string[];
  /** The HTTP status Loja Integrada answered a validation with, if any. */
  readonly status?: number | null;
  /** The validation call's correlation id. */
  readonly correlationId?: string;
  /** The RUNNING product import, on `LI_IMPORTACAO_EM_ANDAMENTO` only. */
  readonly jobId?: string;
  /** The RUNNING reconcile, on `LI_RECONCILE_EM_ANDAMENTO` only. */
  readonly execucaoId?: string;
  /**
   * The manual push's bound and the children it FOUND before it stopped looking (a lower bound),
   * on `LI_SELECAO_EXCEDE_LIMITE`.
   */
  readonly limite?: number;
  readonly encontrados?: number;
  /** Why a listing cannot be sent, on `LI_ANUNCIO_RECUSADO` only. */
  readonly recusas?: NonNullable<ErroContaLojaIntegrada['recusas']>;
  /** The stored listing card's stamp; a `null` (it has none) is sent. */
  readonly fichaEm?: number | null;
}

/** One envelope. Every refusal below goes through here. */
export function respostaLi(
  httpStatus: number,
  code: CodigoErroLi | CodigoErroPedidoManualLi,
  error: string,
  extras: ExtrasDoEnvelopeLi = {},
): NextResponse {
  return NextResponse.json(
    {
      error,
      code,
      ...(extras.issues === undefined ? {} : { issues: [...extras.issues] }),
      ...(extras.status === undefined ? {} : { status: extras.status }),
      ...(extras.correlationId === undefined ? {} : { correlationId: extras.correlationId }),
      ...(extras.jobId === undefined ? {} : { jobId: extras.jobId }),
      ...(extras.execucaoId === undefined ? {} : { execucaoId: extras.execucaoId }),
      ...(extras.limite === undefined ? {} : { limite: extras.limite }),
      ...(extras.encontrados === undefined ? {} : { encontrados: extras.encontrados }),
      ...(extras.recusas === undefined ? {} : { recusas: extras.recusas }),
      ...(extras.fichaEm === undefined ? {} : { fichaEm: extras.fichaEm }),
    },
    { status: httpStatus },
  );
}

/** 400 — the `[id]` segment cannot be a conta id (`naoEhIdDeConta`). */
export function respostaIdInvalido(): NextResponse {
  return respostaLi(400, CODIGO_ERRO_LI.idInvalido, 'Id de conta inválido.');
}

/** 400 — the `[pedidoId]` segment cannot be a document id (`naoDocId`). Nothing was read. */
export function respostaIdDePedidoInvalido(): NextResponse {
  return respostaLi(400, CODIGO_ERRO_LI.idInvalido, 'Id de pedido inválido.');
}

/**
 * 400 — the `[gradeId]` segment of a catalogue route is not a canonical positive integer
 * (`gradeIdDaRotaLi`). Answered before anything is read.
 */
export function respostaIdDeGradeInvalido(): NextResponse {
  return respostaLi(400, CODIGO_ERRO_LI.idInvalido, 'Id de grade inválido.');
}

/**
 * The envelope of a read that gave no answer (`core/falhaDeLeituraLi.ts`): a conta's own app
 * error through {@link respostaDeErroLi}, else the read's own status and code.
 */
export function respostaDeFalhaDeLeituraLi(falha: FalhaDeLeituraLi): NextResponse {
  return falha.tipo === 'conta'
    ? respostaDeErroLi(falha.erro)
    : respostaLi(falha.status, falha.code, falha.mensagem);
}

/**
 * 400 — the `[jobId]` segment of a product-import route is not a job id
 * (`ID_IMPORTACAO_LI_REGEX`). Answered before anything is read.
 */
export function respostaIdDeImportacaoInvalido(): NextResponse {
  return respostaLi(400, CODIGO_ERRO_LI.idInvalido, 'Id de importação inválido.');
}

/**
 * 400 — the items route's `?depois=` is not a report item's id, or is given twice. Answered before
 * anything is read.
 */
export function respostaCursorDeItensInvalido(): NextResponse {
  return respostaLi(400, CODIGO_ERRO_LI.idInvalido, 'Cursor de página inválido (depois).', {
    issues: ['depois'],
  });
}

/**
 * 404 — no product import with this id FOR THIS CONTA: a missing job and another conta's job get
 * this one answer, so a caller cannot probe ids across contas. Nothing was written.
 */
export function respostaImportacaoNaoEncontrada(): NextResponse {
  return respostaLi(404, CODIGO_ERRO_LI.importacaoNaoEncontrada, 'Importação não encontrada.');
}

/**
 * 409 — the conta already has a product import running (`pendente` or `executando`); `jobId` names
 * it, so the web attaches to it instead of starting another. Nothing was written.
 */
export function respostaImportacaoEmAndamento(jobId: string): NextResponse {
  return respostaLi(
    409,
    CODIGO_ERRO_LI.importacaoEmAndamento,
    'Esta conta já tem uma importação de produtos em andamento.',
    { jobId },
  );
}

/** 409 — the product import already ended; cancelling it changes nothing, and nothing was written. */
export function respostaImportacaoEncerrada(): NextResponse {
  return respostaLi(
    409,
    CODIGO_ERRO_LI.importacaoEncerrada,
    'Esta importação já terminou. Nada foi alterado.',
  );
}

/**
 * 503 `LI_IMPORTACAO_EM_CONFLITO` — the cancel lost its precondition on every attempt
 * (`LiCancelamentoEmConflitoError`, `importacao/job.ts`): the job kept writing its progress between
 * the read and the write. Nothing was written and the job still runs; a retry re-decides from a
 * fresh read. Never the start route's `LI_IMPORTACAO_EM_ANDAMENTO`, whose meaning is "attach to the
 * running job", and no `jobId`: the caller named the job in the path.
 */
export function respostaCancelamentoEmConflito(): NextResponse {
  return respostaLi(
    503,
    CODIGO_ERRO_LI.importacaoEmConflito,
    'A importação gravou um avanço a cada tentativa de cancelar. Nada foi gravado; tente de novo.',
  );
}

/** 404 — no pedido with this id. Nothing was written. */
export function respostaPedidoNaoEncontrado(): NextResponse {
  return respostaLi(404, CODIGO_ERRO_LI.pedidoNaoEncontrado, 'Pedido não encontrado.');
}

/**
 * 503 — the label routing's pedido write lost its `lastUpdateTime` precondition on
 * every attempt (`LiRotaEtiquetaEmConflitoError`, `pedidos/rotaEtiqueta.ts`):
 * another writer kept changing the pedido. Nothing was written; the caller may
 * retry, and a retry re-decides everything from a fresh read.
 */
export function respostaRotaEmConflito(): NextResponse {
  return respostaLi(
    503,
    CODIGO_ERRO_LI.rotaEmConflito,
    'O pedido foi alterado por outra ação ao mesmo tempo. Nada foi gravado; tente de novo.',
  );
}

/** A body read: the parsed value, or the 400 to answer with. */
export type CorpoLidoLi<T> =
  | { readonly ok: true; readonly dados: T }
  | { readonly ok: false; readonly resposta: NextResponse };

/** The fixed sentence of a body that is not JSON at all. */
export const MENSAGEM_CORPO_NAO_JSON = 'O corpo da requisição não é um JSON válido.';

/**
 * Read the JSON body and parse it with `schema`.
 *
 * ⚠️ **A malformed body answers a FIXED sentence, and `err` is never logged nor
 * returned.** V8's `SyntaxError` message QUOTES a slice of the text it could
 * not parse, and on the save route that text is the Personal Token. So the
 * catch narrows on `SyntaxError` (rule 6) and throws its message away; anything
 * else — a body already consumed, a stream that failed — is rethrown.
 *
 * A body of the wrong shape is a 400 with the offending field PATHS
 * (`camposInvalidos`), never a value and never Zod's message.
 */
export async function lerCorpoLi<S extends z.ZodType>(
  req: Request,
  schema: S,
): Promise<CorpoLidoLi<z.output<S>>> {
  let bruto: unknown;
  try {
    bruto = await req.json();
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    return {
      ok: false,
      resposta: respostaLi(400, CODIGO_ERRO_LI.corpoInvalido, MENSAGEM_CORPO_NAO_JSON),
    };
  }
  const r = schema.safeParse(bruto);
  if (!r.success) {
    const campos = camposInvalidos(r.error.issues);
    return {
      ok: false,
      resposta: respostaLi(
        400,
        CODIGO_ERRO_LI.corpoInvalido,
        `Corpo da requisição inválido (campos: ${resumirCampos(campos)}).`,
        { issues: campos },
      ),
    };
  }
  return { ok: true, dados: r.data };
}

/** 422 — the expiry date is malformed, past or too far; `issues` points at the field. */
export function respostaValidadeRecusada(v: ValidadeRecusada): NextResponse {
  return respostaLi(422, v.code, v.motivo, { issues: ['expiraEm'] });
}

/**
 * The answer to a validation verdict other than `aceito`. Nothing was stored.
 *
 * | verdict | HTTP | code |
 * | --- | --- | --- |
 * | `recusado` (401/403) | 422 | `LI_TOKEN_RECUSADO` |
 * | `invalido` (never sent) | 422 | `LI_TOKEN_INVALIDO` |
 * | `inconclusivo` | 502 | `LI_VALIDACAO_INCONCLUSIVA` |
 *
 * `error` is the verdict's `motivo`, which the package builds without the token
 * or any body text; `status` and `correlationId` ride along for support.
 */
export function respostaDeVeredito(v: ValidacaoTokenLi): NextResponse {
  const extras = { status: v.status, correlationId: v.correlationId };
  switch (v.veredito) {
    case 'recusado':
      return respostaLi(422, CODIGO_ERRO_LI.tokenRecusado, v.motivo, extras);
    case 'invalido':
      return respostaLi(422, CODIGO_ERRO_LI.tokenInvalido, v.motivo, extras);
    case 'inconclusivo':
      return respostaLi(502, CODIGO_ERRO_LI.validacaoInconclusiva, v.motivo, extras);
    case 'aceito':
      // An accepted token is stored, never answered as a refusal.
      throw new TypeError('respostaDeVeredito: o veredito aceito não é uma recusa');
  }
}

/**
 * 422 `LI_TOKEN_INVALIDO` — the token is short enough to appear inside its own
 * versioned ref, which the package would refuse on EVERY request made with it
 * (`LiConfigError('ref')`). Checked before any call, so nothing was sent.
 */
export function respostaTokenNaRef(): NextResponse {
  return respostaLi(
    422,
    CODIGO_ERRO_LI.tokenInvalido,
    'O token é curto demais para ser um Personal Token. Nada foi enviado à Loja Integrada.',
  );
}

/**
 * 503 `LI_CHAMADAS_DESLIGADAS` — the read switch (`LOJA_INTEGRADA_CHAMADAS`,
 * `core/valvulas.ts`) is not exactly `on`. Answered before the body is read, so
 * nothing was sent to Loja Integrada and nothing was stored (D17: mock only
 * until the cutover, when the window sets the switch on both surfaces). The
 * sentence names both causes: after the window the same answer means a mis-set
 * value (`ON`, ` on`, `true`), which the `chamada-bloqueada` line flags as a
 * WARNING.
 */
export function respostaChamadasDesligadas(): NextResponse {
  return respostaLi(
    503,
    CODIGO_ERRO_LI.chamadasDesligadas,
    'As chamadas à Loja Integrada estão desligadas neste backend (até a migração, ou ' +
      'por configuração). Nada foi enviado à Loja Integrada nem salvo.',
  );
}

/**
 * 503 `LI_ESTOQUE_DESLIGADO` — the stock valve (`LOJA_INTEGRADA_MODO_ESTOQUE`) is `off` on this
 * backend (unset, blank or any value but the exact `dry-run`/`on`), so no send run or reconcile
 * would run: the stock routes answer it before any read, with nothing enqueued (step 12).
 */
export function respostaEstoqueDesligado(): NextResponse {
  return respostaLi(
    503,
    CODIGO_ERRO_LI.estoqueDesligado,
    'O estoque da Loja Integrada está desligado neste backend (até a migração, ou por ' +
      'configuração). Nada foi enfileirado.',
  );
}

/**
 * 503 `LI_TAREFAS_DESLIGADAS` — this backend's Cloud Tasks valve
 * (`LOJA_INTEGRADA_TASKS_DISABLED=1`) is closed: a route that enqueues does nothing.
 */
export function respostaTarefasDesligadas(): NextResponse {
  return respostaLi(
    503,
    CODIGO_ERRO_LI.tarefasDesligadas,
    'As filas da Loja Integrada estão desligadas neste backend. Nada foi enfileirado.',
  );
}

/**
 * 409 `LI_RECONCILE_EM_ANDAMENTO` — a stock reconcile run holds its lease; `execucaoId` names it.
 * Nothing was enqueued: the running chain covers every conta (step 12).
 */
export function respostaReconcileEmAndamento(execucaoId: string): NextResponse {
  return respostaLi(
    409,
    CODIGO_ERRO_LI.reconcileEmAndamento,
    'Uma reconciliação de estoque já está em andamento (ela cobre todas as contas). Nada foi ' +
      'enfileirado.',
    { execucaoId },
  );
}

/**
 * 409 `LI_CONTA_SEM_DEPOSITO` — the conta names no depósito: no stock to send, and no reconcile run
 * (stock or price) holds it.
 */
export function respostaContaSemDeposito(): NextResponse {
  return respostaLi(
    409,
    CODIGO_ERRO_LI.contaSemDeposito,
    'A conta da Loja Integrada não tem depósito configurado. Nada foi enfileirado.',
  );
}

/**
 * The stock routes' conta refusals (`estoque/contaDoEstoqueLi.ts`): a conta missing or of another
 * channel ⇒ 404 `LI_CONTA_NAO_ENCONTRADA`, inactive ⇒ 409 `LI_CONTA_INATIVA` (the app errors'
 * own sentences), no depósito ⇒ 409 `LI_CONTA_SEM_DEPOSITO`. Nothing was enqueued.
 */
export function respostaDaContaDoEstoqueLi(
  contaId: string,
  recusa: Exclude<ContaDoEstoqueLi, { readonly tipo: 'ok' }>,
): NextResponse {
  switch (recusa.tipo) {
    case 'nao-encontrada':
      return respostaDeErroLi(new LiContaNaoEncontradaError(contaId));
    case 'inativa':
      return respostaDeErroLi(new LiContaInativaError(contaId));
    case 'sem-deposito':
      return respostaContaSemDeposito();
  }
}

/**
 * 400 `LI_SELECAO_EXCEDE_LIMITE` — the manual push would enqueue more children than `limite`;
 * `encontrados` is how many it found before it stopped looking (a LOWER bound: the expansion stops
 * at the round that passes the bound). Refused whole, never truncated: nothing was enqueued.
 * `oQue` is what the push sends.
 */
export function respostaSelecaoExcedeLimite(
  limite: number,
  encontrados: number,
  oQue: 'estoque' | 'preço' = 'estoque',
): NextResponse {
  return respostaLi(
    400,
    CODIGO_ERRO_LI.selecaoExcedeLimite,
    `Selecione no máximo ${String(limite)} variações vinculadas desta conta para enviar o ` +
      `${oQue} (a seleção tem pelo menos ${String(encontrados)}). Nada foi enfileirado.`,
    { limite, encontrados },
  );
}

/**
 * 503 `LI_PRECO_DESLIGADO` — the price valve (`LOJA_INTEGRADA_MODO_PRECO`) is `off` on this backend
 * (unset, blank or any value but the exact `dry-run`/`on`): both price routes answer it before any
 * read, with nothing enqueued (step 13).
 */
export function respostaPrecoDesligado(): NextResponse {
  return respostaLi(
    503,
    CODIGO_ERRO_LI.precoDesligado,
    'O preço da Loja Integrada está desligado neste backend (até a migração, ou por ' +
      'configuração). Nada foi enfileirado.',
  );
}

/** 409 `LI_CONTA_SEM_TABELA_NORMAL` — the conta names no normal price tabela: no price to derive. */
export function respostaContaSemTabelaNormal(): NextResponse {
  return respostaLi(
    409,
    CODIGO_ERRO_LI.contaSemTabelaNormal,
    'A conta da Loja Integrada não tem tabela de preço normal configurada. Nada foi enfileirado.',
  );
}

/**
 * The price routes' conta refusals (`preco/contaDoPrecoLi.ts`): a conta missing or of another
 * channel ⇒ 404 `LI_CONTA_NAO_ENCONTRADA`, inactive ⇒ 409 `LI_CONTA_INATIVA` (the app errors' own
 * sentences), no normal tabela ⇒ 409 `LI_CONTA_SEM_TABELA_NORMAL`, no depósito ("Atualizar preços"
 * only) ⇒ 409 `LI_CONTA_SEM_DEPOSITO`. Nothing was enqueued.
 */
export function respostaDaContaDoPrecoLi(
  contaId: string,
  recusa: Exclude<VereditoContaPrecoLi, { readonly tipo: 'ok' }>,
): NextResponse {
  switch (recusa.tipo) {
    case 'nao-encontrada':
      return respostaDeErroLi(new LiContaNaoEncontradaError(contaId));
    case 'inativa':
      return respostaDeErroLi(new LiContaInativaError(contaId));
    case 'sem-tabela-normal':
      return respostaContaSemTabelaNormal();
    case 'sem-deposito':
      return respostaContaSemDeposito();
  }
}

/**
 * 409 `LI_RECONCILE_EM_ANDAMENTO` to "Atualizar preços" — a reconcile run holds its lease;
 * `execucaoId` names it. Nothing was enqueued, and unlike the stock button's answer
 * ({@link respostaReconcileEmAndamento}) the running chain normally does NOT do what was asked: it
 * carries no request for this conta. It may be this conta's own earlier request (a click whose
 * answer was lost, or another operator's), which the lease read does not tell apart, so the
 * sentence is true of both.
 */
export function respostaPrecoEmAndamento(execucaoId: string): NextResponse {
  return respostaLi(
    409,
    CODIGO_ERRO_LI.reconcileEmAndamento,
    'Uma conferência da Loja Integrada já está em andamento; pode ser a de uma atualização de ' +
      'preços pedida antes para esta conta. Nada novo foi enfileirado: quando ela terminar, se os ' +
      'preços não mudarem na loja, peça de novo.',
    { execucaoId },
  );
}

/** One minute, in ms. */
const MINUTO_MS = 60_000;

/**
 * 409 `LI_PRECO_DRENANDO` — bulk price sends are still queued, until about `ateMs` (the price
 * slot). The instant is ROUNDED UP to a whole minute — a truncated one would name a minute in which
 * the same request is still refused — and printed in Brasília time, never in the process's zone.
 */
export function respostaPrecoDrenando(ateMs: number): NextResponse {
  const ate = formatIsoNoFuso(Math.ceil(ateMs / MINUTO_MS) * MINUTO_MS, FUSO_FISCAL);
  const quando = `${ate.slice(8, 10)}/${ate.slice(5, 7)} às ${ate.slice(11, 16)}`;
  return respostaLi(
    409,
    CODIGO_ERRO_LI.precoDrenando,
    'Ainda há envios de preço na fila, desta ou de outra conta da Loja Integrada, até por volta ' +
      `de ${quando} (horário de Brasília). Nada foi enfileirado: peça de novo depois disso, ou ` +
      'envie produtos específicos pela tela de produtos.',
  );
}

/**
 * 503 `LI_ANUNCIO_DESLIGADO` — the listing valve (`LOJA_INTEGRADA_MODO_ANUNCIO`) is `off` on this
 * backend (unset, blank or any value but the exact `dry-run`/`on`): answered before any read, with
 * nothing saved or enqueued (step 11).
 */
export function respostaAnuncioDesligado(): NextResponse {
  return respostaLi(
    503,
    CODIGO_ERRO_LI.anuncioDesligado,
    'O envio de anúncios da Loja Integrada está desligado neste backend (até a migração, ou por ' +
      'configuração). Nada foi enviado nem salvo.',
  );
}

/** 409 `LI_ANUNCIO_EM_ANDAMENTO` — a listing job of this produto is running. Nothing was written. */
export function respostaAnuncioEmAndamento(): NextResponse {
  return respostaLi(409, CODIGO_ERRO_LI.anuncioEmAndamento, MENSAGEM_INICIO_ANUNCIO_LI.emAndamento);
}

/**
 * 409 `LI_FICHA_DESATUALIZADA` — the page was opened on an older card. `fichaEm` is the stored
 * card's stamp, `null` when it has none. Nothing was saved.
 */
export function respostaFichaDesatualizada(fichaEm: number | null): NextResponse {
  return respostaLi(
    409,
    CODIGO_ERRO_LI.fichaDesatualizada,
    MENSAGEM_INICIO_ANUNCIO_LI.fichaDesatualizada,
    { fichaEm },
  );
}

/**
 * 422 `LI_ANUNCIO_RECUSADO` — the produto is refused: `recusas` says why, without the params its
 * sentences were made from. `fichaEm` is the saved card's stamp; `null` ⇒ nothing was saved, and the
 * field is left out, because a `null` there would read as a stamp.
 */
export function respostaAnuncioRecusado(
  recusas: readonly RecusaAnuncioLi[],
  fichaEm: number | null,
): NextResponse {
  const [unica] = recusas;
  return respostaLi(
    422,
    CODIGO_ERRO_LI.anuncioRecusado,
    recusas.length === 1 && unica !== undefined
      ? unica.mensagem
      : 'O produto não foi enviado. Corrija os itens da lista e envie de novo.',
    {
      recusas: recusas.map(({ codigo, produtoId, mensagem }) => ({ codigo, produtoId, mensagem })),
      ...(fichaEm === null ? {} : { fichaEm }),
    },
  );
}

/** That 422 for a variation asked for where its main product was meant. Nothing was written. */
export function respostaAnuncioDeVariacao(produtoId: string): NextResponse {
  const codigo = CODIGO_RECUSA_ANUNCIO_LI.naoERaiz;
  const mensagem = mensagemRecusaAnuncioLi(codigo, {});
  return respostaAnuncioRecusado([{ codigo, produtoId, params: {}, mensagem }], null);
}

/**
 * 503 `LI_ANUNCIO_NAO_INICIADO` — the job's first task could not be queued, in the sentence the
 * listing document stores for it. The card was saved, stamped `fichaEm`.
 */
export function respostaAnuncioNaoIniciado(fichaEm: number): NextResponse {
  return respostaLi(
    503,
    CODIGO_ERRO_LI.anuncioNaoIniciado,
    mensagemDoFimAnuncioLi(ACAO_ANUNCIO_LI.enviar, CODIGO_ANUNCIO_LI.fila, {}),
    { fichaEm },
  );
}

/** 503 `LI_ANUNCIO_EM_CONFLITO` — the write kept losing to another writer. Nothing was enqueued. */
export function respostaAnuncioEmConflito(): NextResponse {
  return respostaLi(503, CODIGO_ERRO_LI.anuncioEmConflito, MENSAGEM_INICIO_ANUNCIO_LI.emConflito);
}

/**
 * The same 503 for an unlink that had already deleted some links when another writer kept changing
 * one of the others. The same request again deletes the rest.
 */
export function respostaDesvinculoParcial(): NextResponse {
  return respostaLi(
    503,
    CODIGO_ERRO_LI.anuncioEmConflito,
    MENSAGEM_INICIO_ANUNCIO_LI.desvinculoParcial,
  );
}

/** 400 `LI_CORPO_INVALIDO` — an unlink's `alvo` names a variation its produto does not have. */
export function respostaAlvoInvalido(): NextResponse {
  return respostaLi(
    400,
    CODIGO_ERRO_LI.corpoInvalido,
    'Uma das variações escolhidas não é deste produto. Nada foi desvinculado: recarregue a página ' +
      'e escolha de novo.',
    { issues: ['alvo'] },
  );
}

/** 500 `LI_ANUNCIO_ILEGIVEL` — the listing document does not read. Nothing was written. */
export function respostaAnuncioIlegivel(): NextResponse {
  return respostaLi(
    500,
    CODIGO_ERRO_LI.anuncioIlegivel,
    MENSAGEM_INICIO_ANUNCIO_LI.documentoIlegivel,
  );
}

/**
 * 400 — the `[produtoId]` segment cannot be a produto's document id (`idDocumentoEstoqueLiSchema`).
 * Answered before anything is read.
 */
export function respostaIdDeProdutoInvalido(): NextResponse {
  return respostaLi(400, CODIGO_ERRO_LI.idInvalido, 'Id de produto inválido.');
}

/** 404 `LI_PRODUTO_NAO_ENCONTRADO` — no such produto in the ERP. */
export function respostaProdutoNaoEncontrado(): NextResponse {
  return respostaLi(
    404,
    CODIGO_ERRO_LI.produtoNaoEncontrado,
    mensagemRecusaAnuncioLi(CODIGO_RECUSA_ANUNCIO_LI.produtoAusente, {}),
  );
}

/** 409 — the same token is already stored on another Loja Integrada conta. */
export function respostaTokenDeOutraConta(): NextResponse {
  return respostaLi(
    409,
    CODIGO_ERRO_LI.tokenDeOutraConta,
    'Este token já está salvo em outra conta da Loja Integrada (ativa ou inativa). ' +
      'Cada conta usa o token da sua própria loja.',
  );
}

/**
 * The caller went away during a Loja Integrada call (a credential route's
 * validation, the paid re-check's read): 499 with an EMPTY body (nobody is
 * listening). The abort can only land inside that call, before any write the
 * request would make.
 */
export function respostaCancelada(): NextResponse {
  return new NextResponse(null, { status: 499 });
}
