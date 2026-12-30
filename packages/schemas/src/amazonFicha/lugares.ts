import {
  type CampoFichaAmazon,
  type ListaDesenhadaAmazon,
  type PecaFichaAmazon,
  SITUACAO_CAMPO_AMAZON as S,
  type SecaoDesenhadaAmazon,
  camposDoDesenhoAmazon,
} from './desenho';
import { idDoCampoAmazon } from './projecao';
import type { CaminhoFichaAmazon } from './regras';

/**
 * Where a place of the draft is on the page, looked up at the click. The drawing does not have every
 * place an error names: a number and its unit are one control, a value that does not fit is one JSON
 * box, a group whose one field has its title has no frame. The click then goes to the nearest thing
 * there is.
 */

export interface LugarNaTelaAmazon {
  /** The id of the section to open. */
  readonly secao: string;
  readonly atributo: string;
  /** The path of what was found. A row and its one field share a path: `parte` tells which. */
  readonly caminho: CaminhoFichaAmazon;
  readonly parte: 'campo' | 'mantida' | 'grupo' | 'lista' | 'linha' | 'atributo';
  /** The id of the field to focus; `null` = there is nothing to type there. */
  readonly foco: string | null;
}

/** Something drawn that has a path. */
type Achado = Pick<LugarNaTelaAmazon, 'caminho' | 'parte'> & {
  readonly pecas: readonly PecaFichaAmazon[];
};

/** Kept rows and frames, from the outside in. The EXTRA blank rows are nobody's place. */
function moldurasDe(pecas: readonly PecaFichaAmazon[]): readonly Achado[] {
  return pecas.flatMap((peca): readonly Achado[] => {
    if (peca.tipo === 'campo') return [];
    const { caminho } = peca;
    if (peca.tipo === 'grupo') {
      return [{ parte: 'grupo', caminho, pecas: peca.pecas }, ...moldurasDe(peca.pecas)];
    }
    return [
      { parte: 'lista', caminho, pecas: [peca] },
      ...peca.mantidas.map((mantida) => ({
        parte: 'mantida' as const,
        caminho: mantida.caminho,
        pecas: [],
      })),
      ...peca.linhas
        .filter(({ nova }) => !nova)
        .flatMap((linha): readonly Achado[] => [
          { parte: 'linha', caminho: linha.caminho, pecas: linha.pecas },
          ...moldurasDe(linha.pecas),
        ]),
    ];
  });
}

function dePecas(campo: CampoFichaAmazon): Achado {
  return { parte: 'campo', caminho: campo.caminho, pecas: [campo] };
}

/** The blank row of a list, also the extra one: where one more value goes. */
function linhaEmBranco({ linhas }: ListaDesenhadaAmazon): readonly PecaFichaAmazon[] | null {
  const emBranco = linhas.find(({ pecas }) => camposDoDesenhoAmazon(pecas).every((c) => c.vazio));
  return emBranco?.pecas ?? null;
}

function focoEm({ parte, pecas }: Achado, preencher: boolean): string | null {
  const [lista] = pecas;
  const daLinha = parte === 'lista' && preencher && lista?.tipo === 'lista' && linhaEmBranco(lista);
  const digitaveis = camposDoDesenhoAmazon(daLinha || pecas).filter(
    ({ situacao }) => situacao === S.editavel || situacao === S.removido,
  );
  const abertos = digitaveis.filter(({ recolhido }) => !recolhido);
  const campos = abertos.length > 0 ? abertos : digitaveis;
  const achado = preencher
    ? (campos.find((c) => c.obrigatorio && c.vazio) ?? campos.find((c) => c.vazio))
    : campos.find((c) => !c.vazio);
  return (achado ?? campos[0])?.id ?? null;
}

/**
 * `lugar` and `preencher` come from a row's `destino`. In this order: the very field, kept row or
 * frame; the first field inside the place; the nearest thing that holds it, up to the attribute.
 * `null` = the page has no such attribute.
 *
 * With `preencher` the focus goes to what is empty, a required field first. Without it, to a field
 * that has a value: that one is wrong, and an empty one beside it is not.
 */
export function ondeCorrigirAmazon(
  secoes: readonly SecaoDesenhadaAmazon[],
  lugar: CaminhoFichaAmazon,
  preencher: boolean,
): LugarNaTelaAmazon | null {
  const [atributo] = lugar;
  for (const secao of secoes) {
    const dele = secao.atributos.find((desenhado) => desenhado.atributo === atributo);
    if (!dele) continue;
    const campos = camposDoDesenhoAmazon(dele.pecas);
    const inteiro: Achado = { parte: 'atributo', caminho: [dele.atributo], pecas: dele.pecas };
    const porId = new Map<string, Achado>();
    // The field wins over the row that has the same path, and a list over its attribute.
    for (const achado of [...campos.map(dePecas), ...moldurasDe(dele.pecas), inteiro]) {
      const id = idDoCampoAmazon(achado.caminho);
      if (!porId.has(id)) porId.set(id, achado);
    }
    const alvo = idDoCampoAmazon(lugar);
    // Under a place with no frame there is one field.
    const dentro = campos.find(({ id }) => id.startsWith(`${alvo}/`));
    let achado = porId.get(alvo) ?? (dentro ? dePecas(dentro) : null);
    for (let ate = lugar.length - 1; !achado && ate > 0; ate -= 1) {
      achado = porId.get(idDoCampoAmazon(lugar.slice(0, ate))) ?? null;
    }
    const { caminho, parte } = achado ?? inteiro;
    const foco = focoEm(achado ?? inteiro, preencher);
    return { secao: secao.id, atributo: dele.atributo, caminho, parte, foco };
  }
  return null;
}
