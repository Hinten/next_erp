import { resolveModelo } from '@delfrance/ai';
import {
  createVertexListModelsFn,
  getAiModelosCached,
  modelosParaValidacao,
} from '@delfrance/ai/admin';
import { CONFIG_IA_MODELO_PADRAO } from '@delfrance/schemas';

/** The model a call really uses: the chosen one, if Google still serves it. */
export async function escolherModelo(escolhido: string | null) {
  const lista = await getAiModelosCached(createVertexListModelsFn());
  return {
    lista,
    ...resolveModelo({
      stored: escolhido,
      padrao: CONFIG_IA_MODELO_PADRAO,
      disponiveis: modelosParaValidacao(lista),
    }),
  };
}
