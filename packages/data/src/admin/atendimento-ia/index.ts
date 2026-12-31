import { buscarCliente, confirmarCliente } from './clientes';
import type { ContextoAtendente, ContextoDoCliente, FerramentaAtendente } from './contexto';
import { consultarMedidas } from './medidas';
import { buscarPedidos } from './pedidos';
import { consultarPolitica } from './politicas';
import { buscarProdutos, detalharProduto } from './produtos';

export { ferramentasDoClienteDeTeste } from './clienteDeTeste';
export {
  novaMemoriaDoTurno,
  RecusaAtendenteError,
  type ContextoAtendente,
  type ContextoDoCliente,
  type FerramentaAtendente,
  type MemoriaDoTurno,
  type OpcaoDeFrete,
} from './contexto';
export {
  CotacaoIndisponivelError,
  ferramentaDeFrete,
  type ContextoDoFrete,
  type CotacaoDeTransportadora,
  semCepsDoCliente,
} from './frete';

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

/** The tools about one customer: find, confirm, and only then show their orders. */
export const ferramentasDoCliente = (
  ctx: ContextoDoCliente,
): Record<string, FerramentaAtendente> => ({
  buscar_cliente: buscarCliente(ctx),
  confirmar_cliente: confirmarCliente(ctx),
  buscar_pedidos: buscarPedidos(ctx),
});
