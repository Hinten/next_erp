import { resolveModelo } from '@delfrance/ai';
import {
  createVertexListModelsFn,
  getAiModelosCached,
  modelosParaValidacao,
} from '@delfrance/ai/admin';
import { CONFIG_IA_MODELO_PADRAO } from '@delfrance/schemas';

/** Longer than Google ever takes, and short next to the time a turn has. */
const PRAZO_DA_LISTA_MS = 10_000;

/**
 * ⚠️ The list only checks a choice already made. A stalled one must end as any other failure of
 * it, with the choice kept, or a test, a turn and the settings page would all hang on it.
 */
function listar(prazoMs: number) {
  const sinal = AbortSignal.timeout(prazoMs);
  const estourou = new Promise<never>((_, rejeitar) => {
    sinal.addEventListener('abort', () =>
      rejeitar(new Error('A lista de modelos demorou demais.')),
    );
  });
  return Promise.race([createVertexListModelsFn(sinal)(), estourou]);
}

/** The model a call really uses: the chosen one, if Google still serves it. */
export async function escolherModelo(escolhido: string | null, prazoMs = PRAZO_DA_LISTA_MS) {
  const lista = await getAiModelosCached(() => listar(prazoMs));
  return {
    lista,
    ...resolveModelo({
      stored: escolhido,
      padrao: CONFIG_IA_MODELO_PADRAO,
      disponiveis: modelosParaValidacao(lista),
    }),
  };
}
