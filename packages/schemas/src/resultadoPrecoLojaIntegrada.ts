import { z } from 'zod';
import { contaIdLiSchema } from './notificacaoLojaIntegrada';
import { ttlExpiry } from './shared/ttl';
import { idDocumentoEstoqueLiSchema } from './sincEstoqueLojaIntegrada';

/* -------------------------------------------------------------------------- */
/*     Loja Integrada price: what became of ONE queued price send               */
/* -------------------------------------------------------------------------- */

/**
 * The saved result of one Loja Integrada price send, and the wire contract of the route that reads
 * it. "Enviar preços" only QUEUES (`precoManualLojaIntegrada.ts`): the send runs a minute or more
 * later, one at a time, so its answer cannot come back in the click's response. The price queue
 * saves it here, and the /produtos dialog asks for it.
 *
 *  - **The key is the send's own Cloud Tasks id** ({@link chaveResultadoPrecoLiSchema}), which the
 *    click and the send both compute from the same payload. So nothing is added to the strict task
 *    payload, and no document exists before the send has something to say.
 *  - **Admin-only** (default-deny: no Meta, outside `ALL_DOMAINS`): it holds store prices. A browser
 *    reads it through `POST /api/marketplace/loja-integrada/enviar-precos/resultados`.
 *  - **It expires** {@link RETENCAO_RESULTADO_PRECO_LI_DIAS} days after its last write (`shared/ttl.ts`).
 *
 * "Atualizar preços" sends save theirs too, once each: the document is what keeps the run's count
 * exact (`andamentoPrecoLojaIntegrada.ts`).
 *
 * The sentence is decided by the WRITER and stored: the codes beside it are for a later reader.
 */
export const COLECAO_RESULTADOS_PRECO_LI = 'resultadosPrecoLojaIntegrada';

/** How long a result is kept, in days: a dialog reads it within the hour, support within the month. */
export const RETENCAO_RESULTADO_PRECO_LI_DIAS = 30;

/** A price task's id, whole: `preco-` + 64 hex digits. It is also a safe document id. */
export const chaveResultadoPrecoLiSchema = z.string().regex(/^preco-[0-9a-f]{64}$/);

/**
 * What became of the send:
 *
 *  - `tentando`: an attempt failed and the queue will run it again — the ONLY value a later attempt
 *    replaces;
 *  - `enviado`: the price was written to the store;
 *  - `pulado`: nothing needed, or was allowed, to be written;
 *  - `falha`: it could not be written, and nothing will try again.
 */
export const situacaoResultadoPrecoLiSchema = z.enum(['tentando', 'enviado', 'pulado', 'falha']);
export type SituacaoResultadoPrecoLi = z.infer<typeof situacaoResultadoPrecoLiSchema>;

/** Named members of {@link situacaoResultadoPrecoLiSchema} — see `delfrance/prefer-schema-enum`. */
export const SITUACAO_RESULTADO_PRECO_LI = {
  tentando: 'tentando',
  enviado: 'enviado',
  pulado: 'pulado',
  falha: 'falha',
} as const satisfies Record<string, SituacaoResultadoPrecoLi>;

/** One leaf in integer centavos; `null` = no price (empty, 0 or unreadable). */
const centavosSchema = z.number().int().positive().nullable();

/** The two prices a buyer sees, on one side of a send. */
export const precosResultadoLiSchema = z.object({
  cheioCentavos: centavosSchema,
  promocionalCentavos: centavosSchema,
});
export type PrecosResultadoLi = z.infer<typeof precosResultadoLiSchema>;

/** The stored document (module header). */
export const resultadoPrecoLiSchema = z.object({
  contaId: contaIdLiSchema,
  produtoId: idDocumentoEstoqueLiSchema,
  situacao: situacaoResultadoPrecoLiSchema,
  /** The send run's outcome kind (`escrito`, `refletido`, …), or `tentativa-falhou`. */
  codigo: z.string(),
  /** The outcome's one detail (a motivo, a status, the leaves), when it has one. */
  motivo: z.string().nullable(),
  /** The pt-BR sentence the operator reads. */
  mensagem: z.string(),
  /** The store's prices as the send's own deciding read found them; `null` when it compared none. */
  antes: precosResultadoLiSchema.nullable(),
  /** The ERP's prices the send compared them with; `null` with `antes`. SENT only under `enviado`. */
  alvo: precosResultadoLiSchema.nullable(),
  /** The Cloud Tasks attempt that wrote this, 0-based. */
  tentativa: z.number().int().nonnegative(),
  atualizadoEmMs: z.number().int().nonnegative(),
  expiraEm: ttlExpiry(),
});
export type ResultadoPrecoLiDoc = z.infer<typeof resultadoPrecoLiSchema>;

/** The most keys one request may ask for: at least what one push queues (the backend's test pins it). */
export const MAX_CHAVES_RESULTADO_PRECO_LI = 30;

/** The question. Strict, like every request of these routes. */
export const corpoResultadosPrecoLiSchema = z.strictObject({
  chaves: z.array(chaveResultadoPrecoLiSchema).min(1).max(MAX_CHAVES_RESULTADO_PRECO_LI),
});
export type CorpoResultadosPrecoLi = z.infer<typeof corpoResultadosPrecoLiSchema>;

/**
 * One FOUND result. `precoAnterior` and `preco` are the full price in reais, before and after, and
 * only under `enviado`: `mensagem` says every price of the other situations.
 */
export const linhaResultadoPrecoLiSchema = z.object({
  chave: z.string(),
  situacao: situacaoResultadoPrecoLiSchema,
  motivo: z.string(),
  mensagem: z.string(),
  precoAnterior: z.number().nullable(),
  preco: z.number().nullable(),
});
export type LinhaResultadoPrecoLi = z.infer<typeof linhaResultadoPrecoLiSchema>;

/** The answer: the results found. A key with none is LEFT OUT — its send has not answered yet. */
export const respostaResultadosPrecoLiSchema = z.object({
  resultados: z.array(linhaResultadoPrecoLiSchema),
});
export type RespostaResultadosPrecoLi = z.infer<typeof respostaResultadosPrecoLiSchema>;
