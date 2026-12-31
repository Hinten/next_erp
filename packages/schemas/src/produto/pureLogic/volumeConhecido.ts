import type { Volume } from '../../shared/frete';
import { estimarDimensoes, normalizeProdutoId } from './dimensoes';
import {
  componentesValidosDoKit,
  faltasDoPacote,
  temComposicaoDeKit,
  type MapaParaDimensoes,
} from './dimensoesKit';
import { medidasEfetivasDoPedido } from './medidasEfetivasDoPedido';
import {
  pesoCadastrado,
  pesoPedido,
  precisaDoPaiNoPedido,
  volumePadrao,
  type PesoPedidoItem,
} from './volumePadrao';

/**
 * Nothing about this package is a guess. {@link faltasDoPacote} is content with one measured
 * component in a kit; here each one counts, or the box comes out too small.
 */
function medidoPorInteiro(id: string, mapa: MapaParaDimensoes): boolean {
  const faltas = faltasDoPacote(id, mapa);
  if (!faltas || faltas.semCalculo) return false;
  if (faltas.semPeso.length > 0 || faltas.semMedidas.length > 0) return false;
  const produto = mapa[id];
  if (temComposicaoDeKit(produto))
    return componentesValidosDoKit(produto?.componentesKit).every(([c]) =>
      medidoPorInteiro(c, mapa),
    );
  // A variation with no recipe takes what it lacks from the kit it varies.
  const paiId = produto?.paiId;
  if (produto && paiId && precisaDoPaiNoPedido(produto) && temComposicaoDeKit(mapa[paiId]))
    return medidoPorInteiro(paiId, mapa);
  return true;
}

/**
 * The package of some items, or null when part of it would be a guess: an item, or a component
 * of a kit, with no weight or no box on file, or more than one package can carry. `mapa` is
 * what the loader read for them (`CarregadorDimensoes`).
 *
 * ⚠️ For a price nobody checks before a customer reads it. The Frete tab fills the same gaps
 * with a standard weight and box, and warns the person looking at it.
 */
export function volumeConhecido(
  itens: readonly PesoPedidoItem[],
  mapa: MapaParaDimensoes,
): Volume | null {
  if (itens.length === 0) return null;
  const ids = itens.map((item) => normalizeProdutoId(item.produtoUid) ?? '');
  const { medidas } = medidasEfetivasDoPedido(ids, mapa);
  for (const id of ids) {
    if (!medidoPorInteiro(id, mapa)) return null;
    if (!((pesoCadastrado(medidas[id]!, medidas) ?? 0) > 0)) return null;
  }
  const estimativa = estimarDimensoes(itens, medidas);
  if (estimativa.aviso === 'excedeuLimiteLegal') return null;
  return volumePadrao(pesoPedido(itens, medidas), estimativa);
}
