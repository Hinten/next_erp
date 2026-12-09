/**
 * Client for the product registration assistant's callables (#2264) —
 * `sugerirProdutoAssistente`, `pesquisarProdutoAssistente` and
 * `modelosProdutoAssistente` of the `storage` Functions codebase
 * (`apps/functions/src/produtos/assistente/assistente.ts`), which replaced the
 * `/api/produtos/assistente` routes of the deleted `apps/integrations`. The
 * Functions SDK attaches the signed-in user's ID token.
 *
 * Failures come out of the shared transport (`@/lib/firebase/callable`): a
 * refusal the server mapped is an `AdminClientHttpError` whose message is the
 * server's Portuguese sentence (and whose `status` / `code` are the old route's);
 * no answer at all is an `AdminClientNetworkError` with the fallback below. The
 * answers are parsed with the same schemas the server builds them from.
 */
import {
  PRODUTO_ASSISTENTE_CALLABLE,
  produtoAssistentePesquisaResponseSchema,
  produtoAssistenteResponseSchema,
  type ProdutoAssistentePesquisaRequest,
  type ProdutoAssistentePesquisaResponse,
  type ProdutoAssistenteRequest,
  type ProdutoAssistenteResponse,
} from '@delfrance/schemas';
import type { z } from 'zod';
import { AdminClientHttpError, chamarCallable, type TextosCallable } from '@/lib/firebase/callable';
import { iaModelosSchema, type MercadoLivreIaModelos } from '@/lib/mercado-livre/wire';

/**
 * The callables run for up to 60 s (`timeoutSeconds`; the provider calls stop at
 * 45 s). Set explicitly although it equals the SDK's 70 s default
 * (`options.timeout || 70000` in `@firebase/functions`): this timer starts before
 * the request leaves and the server's when it arrives, so it must stay ABOVE the
 * server's, or the operator reads "não respondeu" for an answer still on its way.
 */
export const ASSISTENTE_TIMEOUT_MS = 70_000;

const TEXTOS_ASSISTENTE: TextosCallable = {
  servico: 'O assistente de cadastro',
  semResposta: (codigo) =>
    `O assistente de cadastro não respondeu (${codigo}). Verifique a conexão e tente novamente.`,
  respostaInvalida: (campos) =>
    'O assistente de cadastro respondeu num formato que este aplicativo não reconhece. ' +
    `Campos inválidos: ${campos}. Normalmente isso significa que as funções do assistente e ` +
    'esta tela estão em versões diferentes — recarregue a página e, se continuar, avise o suporte.',
};

/**
 * Appended to the server's `AI_JA_EM_ANDAMENTO` sentence. A callable cannot be
 * cancelled, so a review or search abandoned by closing the assistant still runs
 * on the server and holds that operator's slot until it ends (≤ 45 s); without
 * this the operator reads "already running" right after closing it.
 */
export const AINDA_TERMINANDO =
  'Um pedido anterior ainda pode estar terminando, mesmo com o assistente fechado: ' +
  'aguarde até 1 minuto e tente novamente.';

async function chamarAssistente<S extends z.ZodType>(
  nome: string,
  dados: unknown,
  schema: S,
): Promise<z.infer<S>> {
  try {
    return await chamarCallable(nome, dados, schema, TEXTOS_ASSISTENTE, {
      timeout: ASSISTENTE_TIMEOUT_MS,
    });
  } catch (err) {
    if (err instanceof AdminClientHttpError && err.code === 'AI_JA_EM_ANDAMENTO')
      throw new AdminClientHttpError(`${err.message} ${AINDA_TERMINANDO}`, err.status, err.code);
    throw err;
  }
}

/** Review the draft: proposals to stage, never a write. */
export function sugerirCadastroProduto(
  dados: ProdutoAssistenteRequest,
): Promise<ProdutoAssistenteResponse> {
  return chamarAssistente(
    PRODUTO_ASSISTENTE_CALLABLE.sugerir,
    dados,
    produtoAssistenteResponseSchema,
  );
}

/** Public, Google-Search-grounded research: only the query leaves the browser. */
export function pesquisarProdutoPublico(
  dados: ProdutoAssistentePesquisaRequest,
): Promise<ProdutoAssistentePesquisaResponse> {
  return chamarAssistente(
    PRODUTO_ASSISTENTE_CALLABLE.pesquisar,
    dados,
    produtoAssistentePesquisaResponseSchema,
  );
}

/** The settings page's model list, effective model and default instruction. */
export function modelosProdutoAssistente(): Promise<MercadoLivreIaModelos> {
  return chamarAssistente(PRODUTO_ASSISTENTE_CALLABLE.modelos, null, iaModelosSchema);
}
