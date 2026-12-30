import { cabeNoControleAmazon, ehNossoAmazon } from './escrita';
import { ehObjetoJson, jsonCanonico, lerPropria } from './jsonCanonico';
import { opcoesDaFichaAmazon } from './opcoes';
import type { NoFichaAmazon, NoListaAmazon, ProjecaoFichaAmazon } from './projecao';
import type { CaminhoFichaAmazon } from './regras';

/**
 * What a person calls a place of the draft: `Manga › Tipo`, `Tópico › item 2`. By title alone, many
 * problems would read the same.
 *
 * - A row's number counts the rows of ours, as the page draws them. It is there when the list can hold
 *   more than one. A row of another language, store or currency is `outra linha`, and the trail ends at
 *   it: it can only be removed.
 * - Two fields of one object with the same title have their key in parentheses. The last field is left
 *   out when it only repeats the title before it, as the one value of an attribute often does.
 * - Inside a value the page shows as JSON, the steps are the keys.
 */

export interface LugarDescritoAmazon {
  readonly trilha: string;
  /** Its own label, for `Preencha «X»`. A row has the label of its list. */
  readonly titulo: string;
  /** `null`: the form does not describe this place, or shows it inside a JSON box. */
  readonly no: NoFichaAmazon | null;
  /** The unit of a number, in one control with it: the label is the control's. */
  readonly ehUnidade: boolean;
  /** The row of another language, store or currency the place is in. */
  readonly mantida: CaminhoFichaAmazon | null;
}

const SETA = ' › ';

function titulosRepetidos(nos: Iterable<NoFichaAmazon>): ReadonlySet<string> {
  const vistos = new Set<string>();
  const repetidos = new Set<string>();
  for (const { titulo } of nos) (vistos.has(titulo) ? repetidos : vistos).add(titulo);
  return repetidos;
}

function nomeDe({ chave, titulo }: NoFichaAmazon, repetidos: ReadonlySet<string>): string {
  return repetidos.has(titulo) ? `${titulo} (${chave})` : titulo;
}

/** The label of a field of this object; `null` when it has no such field. */
export function tituloDoCampoAmazon(no: NoFichaAmazon | null, chave: string): string | null {
  if (no?.tipo !== 'grupo') return null;
  const campo = no.campos.find((dele) => dele.chave === chave);
  return campo ? nomeDe(campo, titulosRepetidos(no.campos)) : null;
}

/** The label of a value in this field's list. */
export function rotuloDoValorAmazon(no: NoFichaAmazon | null, valor: unknown): string | null {
  const controle = no?.tipo === 'folha' ? no.controle : null;
  if (controle?.tipo !== 'lista' && controle?.tipo !== 'texto-com-sugestoes') return null;
  const chave = jsonCanonico(valor);
  const opcoes = opcoesDaFichaAmazon(controle.opcoes, valor);
  const rotulo = opcoes.find((opcao) => opcao.chave === chave)?.rotulo ?? null;
  // With no label, a number or a yes is its own JSON: the sentence writes it better.
  return typeof valor !== 'string' && rotulo === chave ? null : rotulo;
}

/** The name of one row, and whether it is ours. `null`: the only row there can be needs no number. */
function linhaDe(
  { item, maxItens, maxNossos }: NoListaAmazon,
  itens: readonly unknown[],
  indice: number,
): { readonly nossa: boolean; readonly nome: string | null } {
  const nossa = ehNossoAmazon(item, itens[indice]);
  const doOutroTipo = itens.slice(0, indice).filter((dele) => ehNossoAmazon(item, dele) !== nossa);
  const posicao = indice + 1 - doOutroTipo.length;
  if (!nossa) return { nossa, nome: `outra linha ${posicao}` };
  const varias =
    (maxNossos !== 1 && maxItens !== 1) ||
    itens.filter((dele) => ehNossoAmazon(item, dele)).length > 1;
  return { nossa, nome: varias ? `item ${posicao}` : null };
}

/** One reader per draft: a place, and the label of a top-level attribute. */
export function leitorDeLugaresAmazon(
  projecao: ProjecaoFichaAmazon,
  valores: Readonly<Record<string, unknown>>,
): {
  readonly lugar: (caminho: CaminhoFichaAmazon) => LugarDescritoAmazon;
  readonly tituloDoAtributo: (atributo: string) => string;
} {
  const repetidos = titulosRepetidos(projecao.atributos.values());
  const tituloDoAtributo = (atributo: string): string => {
    const no = projecao.atributos.get(atributo);
    return no ? nomeDe(no, repetidos) : atributo;
  };

  const lugar = ([primeiro, ...passos]: CaminhoFichaAmazon): LugarDescritoAmazon => {
    const atributo = String(primeiro);
    let no = projecao.atributos.get(atributo) ?? null;
    let valor = lerPropria(valores, atributo);
    let titulo = tituloDoAtributo(atributo);
    /** The last label, as the schema has it. */
    let doEsquema = no?.titulo ?? atributo;
    let ehUnidade = false;
    const trilha = [titulo];

    for (const [i, passo] of passos.entries()) {
      const semValor = (valor ?? null) === null;
      if (no?.tipo === 'lista' && typeof passo === 'number' && (semValor || Array.isArray(valor))) {
        const itens: readonly unknown[] = Array.isArray(valor) ? valor : [];
        const { nossa, nome } = linhaDe(no, itens, passo);
        if (nome !== null) trilha.push(nome);
        if (!nossa) {
          const mantida = [atributo, ...passos.slice(0, i + 1)];
          return { trilha: trilha.join(SETA), titulo, no, ehUnidade, mantida };
        }
        no = no.item;
        valor = itens[passo];
        continue;
      }
      const chave = String(passo);
      const aberto = semValor || (no !== null && ehObjetoJson(valor) && ehNossoAmazon(no, valor));
      const grupo = no?.tipo === 'grupo' && aberto ? no : null;
      const campo = grupo?.campos.find((dele) => dele.chave === chave) ?? null;
      const juntos = grupo?.controle && campo && cabeNoControleAmazon(valor);
      const semCampo = typeof passo === 'number' ? `item ${passo + 1}` : passo;
      const nome = tituloDoCampoAmazon(grupo, chave) ?? semCampo;
      if (juntos) ehUnidade = chave === 'unit';
      else if (!campo || nome !== doEsquema || i < passos.length - 1) {
        trilha.push(nome);
        titulo = nome;
        doEsquema = campo?.titulo ?? chave;
      }
      valor = lerPropria(valor, chave);
      no = campo;
    }
    return { trilha: trilha.join(SETA), titulo, no, ehUnidade, mantida: null };
  };
  return { lugar, tituloDoAtributo };
}
