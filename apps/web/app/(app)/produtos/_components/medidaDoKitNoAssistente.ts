import { temComposicaoDeKit } from '@delfrance/schemas';
import { rascunhoParaDimensoes, type ValoresDoRascunho } from '@/lib/produtos/dimensoesDoRascunho';

/** The assistant's weight and box fields — the ones a kit computes from its components. */
const CAMPO_DE_MEDIDA = /^(peso|altura|largura|profundidade)/;

/**
 * Would applying an assistant suggestion to `campo` write a value the kit computes from its
 * components (#2358)? Only for a kit WITH components (`temComposicaoDeKit` over the form's draft,
 * staged removals dropped): a kit with no components is a normal produto whose weight and box stay
 * editable (owner decision 4), so a suggestion there applies like on any other produto.
 */
export function medidaCalculadaPeloKit(
  campo: string,
  valores: Pick<ValoresDoRascunho, 'ehKit' | 'componentesKit' | 'paiId'>,
): boolean {
  if (!CAMPO_DE_MEDIDA.test(campo)) return false;
  return temComposicaoDeKit(rascunhoParaDimensoes(valores).produto);
}
