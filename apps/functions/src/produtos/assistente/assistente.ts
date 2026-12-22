/**
 * The product registration assistant as callables (#2264) — ported from the three
 * `/api/produtos/assistente` routes PR #2336 added to the deleted
 * `apps/integrations`. The prompt, the Vertex call and the answer's validation
 * live in `sugestoes.ts` beside this file, unchanged; this file is the transport
 * the routes were. The names are `PRODUTO_ASSISTENTE_CALLABLE` in
 * `@delfrance/schemas`, shared with the browser client
 * (`apps/web/lib/produtos/assistente/client.ts`).
 *
 * | Callable                      | data                                     | was                                    |
 * | ----------------------------- | ---------------------------------------- | -------------------------------------- |
 * | `sugerirProdutoAssistente`    | `produtoAssistenteRequestSchema`         | `POST /api/produtos/assistente`        |
 * | `pesquisarProdutoAssistente`  | `produtoAssistentePesquisaRequestSchema` | `POST /api/produtos/assistente/pesquisa` |
 * | `modelosProdutoAssistente`    | none                                     | `GET /api/produtos/assistente/modelos` |
 *
 * AUTH — parity with the routes' `verifyCaller` (`createCallerVerifier` in
 * `@delfrance/data/admin/auth`): every required bit, read from the verified
 * token's `permissions` claim with `hasPerm`, and NO `su` short-circuit (that
 * verifier has none; a superuser's minted mask carries every bit anyway, since
 * `su` is derived from it). Sugerir and pesquisar need `produto.read` AND
 * `produto.write`; modelos needs `integracao.read`. ⚠️ No revocation check, also
 * parity: the routes called `verifyIdToken(token)` without `checkRevoked`, which
 * is exactly what `onCall` itself does before the handler. Unlike the access
 * callables beside `../../access/`, nothing here writes or grants anything — the
 * worst a revoked (≤ 1 h) token buys is a billed model call on a draft — so the
 * extra Auth round trip per call would buy nothing the routes had.
 *
 * ERRORS. An `HttpsError` whose message is the Portuguese text the operator reads
 * and whose `details` is `{ status, code }` — the route's HTTP status and its
 * `code`. The callable code follows the meaning (`erroAssistente`):
 *
 * | status | code(s)                                                          | callable code         |
 * | ------ | ---------------------------------------------------------------- | --------------------- |
 * | 400    | AI_ENTRADA_INVALIDA, AI_FOTO_INVALIDA                            | `invalid-argument`    |
 * | 413    | AI_ENTRADA_INVALIDA (body over the limit)                        | `invalid-argument`    |
 * | 401    | AUTH_REQUIRED                                                    | `unauthenticated`     |
 * | 403    | FORBIDDEN                                                        | `permission-denied`   |
 * | 409    | AI_DESATIVADA, AI_PROVEDOR_NAO_SUPORTADO                         | `failed-precondition` |
 * | 409    | AI_JA_EM_ANDAMENTO                                               | `aborted`             |
 * | 502    | AI_RESPOSTA_INVALIDA, AI_INDISPONIVEL, AI_PESQUISA_SEM_FONTES    | `unavailable`         |
 * | 503    | AI_NAO_CONFIGURADA                                               | `unavailable`         |
 * | 504    | AI_TIMEOUT                                                       | `deadline-exceeded`   |
 *
 * Anything unclassified propagates (root rule 6) and the framework answers a
 * detail-less `internal`.
 *
 * LIMITS. The routes read at most 9 MiB (sugerir: three photos of ≤ 2 MiB as
 * base64) and 2048 bytes (pesquisa) of body before parsing it. A callable's body
 * is parsed before the handler runs — by the Functions Framework when deployed
 * (`bodyParser.json`, limit `1024mb`, saving `rawBody`) and by the emulator
 * runtime (`bodyParser.json`, limit `32mb`, same `rawBody`) — so the limit is
 * checked on `rawRequest.rawBody` (the whole `{"data": …}` envelope), first thing
 * after the permission check: no Zod parse, config read or model call runs on an
 * oversized body. Above the platform's own cap (Cloud Run's 32 MiB request limit;
 * the emulator's 32 MB parser) the request never reaches this code and the browser
 * sees a response without CORS headers, i.e. a detail-less `internal`.
 *
 * TIME. `TIMEOUT_MS` (45 s) aborts the provider calls, combined with the
 * `CallableResponse` signal (the client went away) as the route combined
 * `req.signal`; `timeoutSeconds: 60` (the route's `maxDuration`) outlives it so
 * the 504 is ours, not the platform's. The web calls with a 70 s timeout.
 *
 * ONE CALL AT A TIME, per operator AND per callable (`runSingleFlight`, keyed
 * `produto-assistente:<callable>:<uid>`). ⚠️ The routes shared ONE key across
 * sugerir and pesquisa, because both ran in one Next process; deployed, each
 * callable is its own Cloud Run service with its own process, so a shared key
 * could only ever hold in a test. The key says what production does: a pesquisa
 * no longer waits for that operator's review. The slot is per instance too — a
 * courtesy against the double-click, not a lock (`runSingleFlight`'s own note).
 *
 * Never log `request.data`: it carries the operator's prompt, the draft and photos.
 */
import { logger } from 'firebase-functions';
import {
  HttpsError,
  onCall,
  type CallableRequest,
  type CallableResponse,
  type FunctionsErrorCode,
} from 'firebase-functions/v2/https';
import type { z } from 'zod';
import { PERM, hasPerm } from '@delfrance/auth';
import { AlreadyRunningError, resolveModelo, runSingleFlight } from '@delfrance/ai';
import {
  AiNotConfiguredError,
  AiUnparseableAnswerError,
  createVertexGenerateFn,
  createVertexListModelsFn,
  getAiModelosCached,
  loadConfigIa,
  modelosParaValidacao,
  pesquisarComVertex,
  VertexApiError,
} from '@delfrance/ai/admin';
import {
  CONFIG_IA_MODELO_PADRAO,
  CONFIG_IA_PRODUTO_DOC_ID,
  PRODUTO_ASSISTENTE_CALLABLE,
  PROVEDOR_IA,
  produtoAssistentePesquisaRequestSchema,
  produtoAssistentePesquisaResponseSchema,
  produtoAssistenteRequestSchema,
  type ConfigIa,
  type ProdutoAssistenteCallable,
} from '@delfrance/schemas';
import { getDb } from '../../lib/admin';
import { ADMIN_ORIGINS } from '../../lib/adminOrigins';
import {
  INSTRUCAO_PRODUTO_ASSISTENTE,
  ProdutoAssistenteRespostaInvalidaError,
  fotosSaoValidas,
  sugerirCadastroProduto,
} from './sugestoes';

/** The provider calls' budget; `timeoutSeconds` below must stay above it. */
export const TIMEOUT_MS = 45_000;
/** The model list's own budget, as the route had it. */
const MODELOS_TIMEOUT_MS = 10_000;
/** The route's limits, on the raw body. */
export const SUGERIR_MAX_BYTES = 9 * 1024 * 1024;
export const PESQUISAR_MAX_BYTES = 2048;

/** What the browser reads in `HttpsError.details`. */
export interface AssistenteErroDetalhes {
  /** The old route's HTTP status. */
  status: number;
  code: string;
}

/** The callable code for a route status, by meaning (the table in the header). */
function codigoHttps(status: number, code: string): FunctionsErrorCode {
  switch (status) {
    case 400:
    case 413:
      return 'invalid-argument';
    case 401:
      return 'unauthenticated';
    case 403:
      return 'permission-denied';
    case 409:
      // Another call from this operator is still out: a concurrency conflict, which
      // goes away on its own. The other 409s are settings the operator must change.
      return code === 'AI_JA_EM_ANDAMENTO' ? 'aborted' : 'failed-precondition';
    case 502:
    case 503:
      return 'unavailable';
    case 504:
      return 'deadline-exceeded';
    default:
      return 'internal';
  }
}

export function erroAssistente(status: number, code: string, mensagem: string): HttpsError {
  const details: AssistenteErroDetalhes = { status, code };
  return new HttpsError(codigoHttps(status, code), mensagem, details);
}

const entradaInvalida = () =>
  erroAssistente(400, 'AI_ENTRADA_INVALIDA', 'Confira os dados e as imagens antes de enviar.');
const tempoEsgotado = () =>
  erroAssistente(504, 'AI_TIMEOUT', 'O pedido foi interrompido. Tente novamente.');

/** The caller's uid, once the verified token carries EVERY bit of `required`. */
function exigirPermissao(request: CallableRequest<unknown>, required: bigint): string {
  if (!request.auth) throw erroAssistente(401, 'AUTH_REQUIRED', 'Usuário não autenticado.');
  const permissions: unknown = request.auth.token.permissions;
  if (!hasPerm(typeof permissions === 'string' ? permissions : undefined, required))
    throw erroAssistente(403, 'FORBIDDEN', 'Sem permissão para esta operação.');
  return request.auth.uid;
}

/**
 * Bytes of the request body as it arrived. Both runtimes save `rawBody`; without
 * it (a hand-built request) the JSON of the envelope stands in, so the limit can
 * never silently disappear.
 */
export function tamanhoDoCorpo(request: CallableRequest<unknown>): number {
  const raw: unknown = (request.rawRequest as { rawBody?: unknown } | undefined)?.rawBody;
  if (Buffer.isBuffer(raw)) return raw.length;
  return Buffer.byteLength(JSON.stringify({ data: request.data ?? null }), 'utf8');
}

/** The provider calls' signal: our budget, or the client leaving, whichever comes first. */
function sinal(response: CallableResponse<unknown> | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return response ? AbortSignal.any([response.signal, timeout]) : timeout;
}

export function configProdutoAssistente(): Promise<ConfigIa> {
  return loadConfigIa(getDb(), CONFIG_IA_PRODUTO_DOC_ID);
}

export async function modeloProdutoAssistente(config: ConfigIa, signal: AbortSignal) {
  const lista = await getAiModelosCached(createVertexListModelsFn(signal));
  const env = process.env.PRODUTO_ASSISTENTE_AI_MODEL ?? null;
  const efetivo = resolveModelo({
    stored: config.modelo,
    env,
    padrao: CONFIG_IA_MODELO_PADRAO,
    disponiveis: modelosParaValidacao(lista),
  });
  return {
    ...lista,
    efetivo: {
      ...efetivo,
      origem: config.modelo?.trim() ? 'config' : env?.trim() ? 'env' : 'padrao',
      padrao: CONFIG_IA_MODELO_PADRAO,
    },
  };
}

/**
 * The shared envelope of the two paid callables: permission, size, shape,
 * settings, one call per operator at a time (`callable` names the slot — see the
 * header), and the error mapping. `work` throws an `erroAssistente` for its own
 * refusals.
 */
export async function executarProdutoAssistente<S extends z.ZodType, T>(
  request: CallableRequest<unknown>,
  response: CallableResponse<unknown> | undefined,
  callable: ProdutoAssistenteCallable,
  schema: S,
  maxBytes: number,
  work: (input: z.output<S>, config: ConfigIa, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const uid = exigirPermissao(request, PERM.produto.read | PERM.produto.write);
  const signal = sinal(response, TIMEOUT_MS);
  try {
    if (tamanhoDoCorpo(request) > maxBytes) {
      throw erroAssistente(
        413,
        'AI_ENTRADA_INVALIDA',
        'O pedido e as imagens excedem o limite de envio.',
      );
    }
    const parsed = schema.safeParse(request.data);
    if (!parsed.success) throw entradaInvalida();
    const config = await configProdutoAssistente();
    if (!config.ativo) {
      throw erroAssistente(
        409,
        'AI_DESATIVADA',
        'O assistente está desativado nas configurações de IA.',
      );
    }
    if (config.provedor !== PROVEDOR_IA.vertex) {
      throw erroAssistente(
        409,
        'AI_PROVEDOR_NAO_SUPORTADO',
        'Selecione Vertex AI nas configurações do assistente.',
      );
    }
    signal.throwIfAborted();
    return await runSingleFlight(`produto-assistente:${callable}:${uid}`, () =>
      work(parsed.data, config, signal),
    );
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    if (err instanceof AlreadyRunningError)
      throw erroAssistente(409, 'AI_JA_EM_ANDAMENTO', err.message);
    if (err instanceof AiNotConfiguredError) {
      logger.warn('produto-assistente: IA não configurada', { mensagem: err.message });
      throw erroAssistente(
        503,
        'AI_NAO_CONFIGURADA',
        'O serviço de inteligência artificial não está configurado.',
      );
    }
    if (
      err instanceof AiUnparseableAnswerError ||
      err instanceof ProdutoAssistenteRespostaInvalidaError
    ) {
      throw erroAssistente(
        502,
        'AI_RESPOSTA_INVALIDA',
        'O assistente devolveu uma resposta inválida. Tente reformular o pedido.',
      );
    }
    if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError'))
      throw tempoEsgotado();
    if (err instanceof VertexApiError || (err instanceof TypeError && err.cause != null)) {
      if (signal.aborted) throw tempoEsgotado();
      // The provider's own words reach the log only: an IAM refusal (a runtime
      // service account without `roles/aiplatform.user`) lands here.
      logger.warn('produto-assistente: provedor indisponível', {
        erro: err.name,
        mensagem: err.message.slice(0, 500),
      });
      throw erroAssistente(
        502,
        'AI_INDISPONIVEL',
        'O serviço de inteligência artificial está indisponível. Tente novamente.',
      );
    }
    throw err;
  }
}

export function sugerirProdutoAssistenteHandler(
  request: CallableRequest<unknown>,
  response?: CallableResponse<unknown>,
) {
  return executarProdutoAssistente(
    request,
    response,
    PRODUTO_ASSISTENTE_CALLABLE.sugerir,
    produtoAssistenteRequestSchema,
    SUGERIR_MAX_BYTES,
    async (input, config, signal) => {
      if (!fotosSaoValidas(input.fotos ?? [])) {
        throw erroAssistente(
          400,
          'AI_FOTO_INVALIDA',
          'As fotos devem ser JPEG, PNG, WebP ou HEIF de até 2 MB cada.',
        );
      }
      const modelo = await modeloProdutoAssistente(config, signal);
      signal.throwIfAborted();
      return sugerirCadastroProduto(input, {
        generate: createVertexGenerateFn(),
        modelo: modelo.efetivo.modelo,
        config,
        signal,
      });
    },
  );
}

export function pesquisarProdutoAssistenteHandler(
  request: CallableRequest<unknown>,
  response?: CallableResponse<unknown>,
) {
  return executarProdutoAssistente(
    request,
    response,
    PRODUTO_ASSISTENTE_CALLABLE.pesquisar,
    produtoAssistentePesquisaRequestSchema,
    PESQUISAR_MAX_BYTES,
    async ({ consulta }, _config, signal) => {
      const resposta = await pesquisarComVertex({
        modelo: CONFIG_IA_MODELO_PADRAO,
        consulta,
        signal,
      });
      const parsed = produtoAssistentePesquisaResponseSchema.safeParse(resposta);
      if (!parsed.success || !parsed.data.resposta.trim()) {
        throw erroAssistente(
          502,
          'AI_PESQUISA_SEM_FONTES',
          'A pesquisa não encontrou resultados com fontes verificáveis. Tente outra consulta.',
        );
      }
      return parsed.data;
    },
  );
}

/**
 * The settings page's model list. Like the route, it maps nothing past the
 * permission check: the list itself never fails (`getAiModelosCached` falls back
 * to the shipped models), so what is left — a Firestore outage — is `internal`.
 */
export async function modelosProdutoAssistenteHandler(
  request: CallableRequest<unknown>,
  response?: CallableResponse<unknown>,
) {
  exigirPermissao(request, PERM.integracao.read);
  const config = await configProdutoAssistente();
  const modelos = await modeloProdutoAssistente(config, sinal(response, MODELOS_TIMEOUT_MS));
  return {
    ...modelos,
    agente: CONFIG_IA_PRODUTO_DOC_ID,
    promptPadrao: INSTRUCAO_PRODUTO_ASSISTENTE,
  };
}

// The export names ARE the deployed names the browser calls through
// `PRODUTO_ASSISTENTE_CALLABLE` (`@delfrance/schemas`): rename one, rename both.
// CORS: the same allow-list as the access callables — the old routes sat behind
// the same `proxy.ts` matcher.

/**
 * `memory` + `concurrency`, because the 256 MiB default does not hold this one. A
 * worst-case request (three 2 MiB photos, ~8 MiB of base64) is held several times
 * over at its peak — the raw body, the parsed strings, the decoded photos, the
 * Vertex request's JSON and its bytes. Measured on the built bundle (2026-12-09):
 * ~150 MiB RSS once this codebase is loaded, ~+65 MiB at one request's peak, ~300
 * MiB at four in parallel. And firebase-tools gives a 256 MiB gen2 function 1 vCPU
 * and therefore a concurrency of 80 (`resolveCpuAndConcurrency`), so the default
 * would admit enough parallel photo requests to kill the instance. 512 MiB (what
 * the old App Hosting backend ran with) and at most 4 at a time per instance keep
 * the worst case inside it; more operators get more instances (global
 * `maxInstances: 10`). Single-flight stays a per-instance courtesy, as it was on
 * App Hosting (`runSingleFlight`'s own note): with more instances, two calls from
 * one operator are a little likelier to land apart and both run. And it is per
 * callable — each of the three below deploys as its own service (header).
 */
export const sugerirProdutoAssistente = onCall(
  { cors: ADMIN_ORIGINS, timeoutSeconds: 60, memory: '512MiB', concurrency: 4 },
  sugerirProdutoAssistenteHandler,
);
export const pesquisarProdutoAssistente = onCall(
  { cors: ADMIN_ORIGINS, timeoutSeconds: 60 },
  pesquisarProdutoAssistenteHandler,
);
export const modelosProdutoAssistente = onCall(
  { cors: ADMIN_ORIGINS },
  modelosProdutoAssistenteHandler,
);
