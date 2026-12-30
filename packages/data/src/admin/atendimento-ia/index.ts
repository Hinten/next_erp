import type { ContextoAtendente, FerramentaAtendente } from './contexto';
import { consultarMedidas } from './medidas';
import { consultarPolitica } from './politicas';
import { buscarProdutos, detalharProduto } from './produtos';

export {
  novaMemoriaDoTurno,
  RecusaAtendenteError,
  type ContextoAtendente,
  type FerramentaAtendente,
  type MemoriaDoTurno,
} from './contexto';

/** The tools that only read the catalogue and the approved texts, by the name the model sees. */
export function ferramentasDeCatalogo(ctx: ContextoAtendente): Record<string, FerramentaAtendente> {
  const politica = consultarPolitica(ctx);
  return {
    buscar_produtos: buscarProdutos(ctx),
    detalhar_produto: detalharProduto(ctx),
    consultar_medidas: consultarMedidas(ctx),
    ...(politica ? { consultar_politica: politica } : {}),
  };
}
