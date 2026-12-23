import { z } from 'zod';
import { type ResultadoFaixaPrecoAmazon, TIPO_FAIXA_PRECO_AMAZON } from '../precoAmazon';
import type { FaltasDoPacote } from '../produto/pureLogic/dimensoesKit';
import { CALCULO_AMAZON as C, type CalculoAmazon } from './calculados';
import {
  type PartesDoProblemaAmazon,
  type ProblemaFichaAmazon,
  TIPO_PROBLEMA_FICHA_AMAZON as T,
  marcadorAmazon,
  novoProblemaAmazon,
} from './problemas';
import type { ProjecaoFichaAmazon } from './projecao';
import { NIVEL_FICHA_AMAZON } from './regras';

export const situacaoFotoFichaAmazonSchema = z.enum(['pronta', 'sem-arquivo', 'nao-conferida']);
export type SituacaoFotoFichaAmazon = z.infer<typeof situacaoFotoFichaAmazonSchema>;

/** Named members of {@link situacaoFotoFichaAmazonSchema} — see `delfrance/prefer-schema-enum`. */
export const SITUACAO_FOTO_FICHA_AMAZON = {
  pronta: 'pronta',
  /** Amazon would refuse every file it has. */
  semArquivo: 'sem-arquivo',
  /** Nobody read its files yet. No row. */
  naoConferida: 'nao-conferida',
} as const satisfies Record<string, SituacaoFotoFichaAmazon>;

const SEM_CALCULO: Readonly<Record<NonNullable<FaltasDoPacote['semCalculo']>['motivo'], string>> = {
  ciclo: 'Tire do kit o componente que fecha o ciclo: há um kit que contém a si mesmo.',
  profundidade: 'Use componentes que não sejam kits: há níveis demais de kit dentro de kit.',
  inexistente: 'Tire do kit o componente que não existe mais.',
};

/**
 * What the produto lacks for its listing: the price, the package and the photos. It takes the RESULT
 * of each check, never a produto doc, so the page and the server judge with one reading. A `null` was
 * not asked, or is not loaded: no row.
 *
 * A fault in the family's main produto, or in a component of a kit, is one row for every listing it
 * reaches: twelve variations that show one photo of the parent give one row, and the parent's own
 * listing gives the same one. That row names the produto and leads to it.
 */
export function problemasDoErpAmazon({
  chave,
  produtoId,
  principalId,
  projecao,
  aoVivo,
  preco,
  pacote,
  fotos,
}: {
  readonly chave: string;
  readonly produtoId: string;
  /**
   * The produto this one takes a value from when it has none: its `paiId`, or itself for the main one,
   * also when the listing is alone on Amazon. `null` = a produto with no variations.
   */
  readonly principalId: string | null;
  /** `null` = the product type's schema is not loaded. */
  readonly projecao: ProjecaoFichaAmazon | null;
  /** On Amazon already: then all of it only warns. */
  readonly aoVivo: boolean;
  /**
   * `produtoId`: whose price it is, also when there is none. The main produto's while it passes its
   * price on (`propagaPrecoAosFilhos`), else the listing's own.
   */
  readonly preco: {
    readonly resultado: ResultadoFaixaPrecoAmazon;
    readonly produtoId: string;
  } | null;
  /** `nomes`: by id, for every id in `faltas`. Of a kit inside a kit, those are at the bottom. */
  readonly pacote: {
    readonly faltas: FaltasDoPacote;
    readonly nomes: Readonly<Record<string, string>>;
  } | null;
  /** `produtoId`: whose photos they are; with none anywhere, the main produto. */
  readonly fotos: {
    readonly produtoId: string;
    /** The ones this listing shows. */
    readonly lista: readonly {
      /** From 1, in ALL the photos of that produto. Not its place among the ones shown here. */
      readonly posicaoNoDono: number;
      readonly situacao: SituacaoFotoFichaAmazon;
    }[];
  } | null;
}): readonly ProblemaFichaAmazon[] {
  const nivel = aoVivo ? NIVEL_FICHA_AMAZON.aviso : NIVEL_FICHA_AMAZON.erro;
  // The type may not have it. With no schema nobody knows, and Amazon's answer finds it by name.
  const noTipo = (nome: string): boolean => projecao?.atributos.has(nome) ?? true;
  const marcar = (nomes: readonly string[]) => marcadorAmazon(projecao)(nomes.filter(noTipo));
  const principal = (dono: string): string => (dono === principalId ? ' principal' : '');

  const linhas: ProblemaFichaAmazon[] = [];
  const guardar = (
    dono: string,
    calculo: CalculoAmazon,
    atributos: readonly string[],
    partes: Pick<PartesDoProblemaAmazon, 'tipo' | 'titulo' | 'comoCorrigir'>,
    mesma: readonly string[] = [],
  ): void => {
    const deVarios = dono === principalId || dono !== produtoId;
    linhas.push(
      novoProblemaAmazon({
        ...partes,
        chaves: [chave],
        daFamilia: deVarios,
        nivel,
        marca: marcar(atributos),
        destino: { tipo: 'produto', calculo, produtoIds: deVarios ? [dono] : [] },
        mesma: deVarios ? [dono, ...mesma] : mesma,
      }),
    );
  };

  if (preco) {
    const { resultado, produtoId: dono } = preco;
    const atributos = ['purchasable_offer'];
    const titulo = 'Preço';
    if (resultado.tipo === TIPO_FAIXA_PRECO_AMAZON.semTabelaNormal) {
      linhas.push(
        novoProblemaAmazon({
          chaves: [chave],
          daFamilia: true,
          tipo: T.semTabelaPreco,
          nivel,
          titulo,
          comoCorrigir: 'Escolha a «Tabela de preços» da conta Amazon, em Canais de venda.',
          marca: marcar(atributos),
          destino: { tipo: 'conta' },
          mesma: [],
        }),
      );
    } else if (resultado.tipo === TIPO_FAIXA_PRECO_AMAZON.semPreco) {
      const comoCorrigir = `Informe o preço do produto${principal(dono)} na «Tabela de preços» desta conta.`;
      guardar(dono, C.preco, atributos, { tipo: T.semPreco, titulo, comoCorrigir });
    } else if (resultado.tipo === TIPO_FAIXA_PRECO_AMAZON.faixaInvertida) {
      const comoCorrigir = `Baixe o preço promocional do produto${principal(dono)} ou suba o normal.`;
      guardar(dono, C.preco, atributos, { tipo: T.precoInvertido, titulo, comoCorrigir });
    }
  }

  if (pacote) {
    const { faltas, nomes } = pacote;
    const peso = ['item_package_weight'];
    const medidas = ['item_package_dimensions'];
    /** Of a component only the gross weight counts: the sum of the kit never reads the net one. */
    const oQueFalta = (id: string, doProduto: string, doComponente: string): string => {
      if (id !== produtoId) {
        return `Informe ${doComponente} de «${Object.hasOwn(nomes, id) ? nomes[id] : id}», um componente do kit.`;
      }
      return `Informe ${doProduto} no produto${principalId === null ? '' : ' principal'}.`;
    };
    // What a variation lacks, its parent lacks too: one row for all of them.
    const dono = (id: string): string => (id === produtoId ? (principalId ?? id) : id);
    for (const id of faltas.semPeso) {
      const comoCorrigir = oQueFalta(id, 'o peso', 'o peso bruto');
      guardar(dono(id), C.pacote, peso, { tipo: T.semPeso, titulo: 'Peso', comoCorrigir });
    }
    for (const id of faltas.semMedidas) {
      const tres = 'altura, largura e profundidade';
      const comoCorrigir = oQueFalta(id, tres, tres);
      guardar(dono(id), C.pacote, medidas, { tipo: T.semMedidas, titulo: 'Medidas', comoCorrigir });
    }
    if (faltas.semCalculo) {
      const { kitId, motivo } = faltas.semCalculo;
      const partes = {
        ...{ tipo: T.kitSemCalculo, titulo: 'Peso e medidas' },
        comoCorrigir: SEM_CALCULO[motivo],
      };
      guardar(kitId, C.pacote, [...peso, ...medidas], partes);
    }
  }

  if (fotos) {
    const { lista, produtoId: dono } = fotos;
    const atributos = ['main_product_image_locator'];
    if (lista.length === 0) {
      const comoCorrigir = `Adicione uma foto ao produto${principal(dono)}.`;
      guardar(dono, C.foto, atributos, { tipo: T.semFoto, titulo: 'Fotos', comoCorrigir });
    }
    for (const { posicaoNoDono, situacao } of lista) {
      if (situacao !== SITUACAO_FOTO_FICHA_AMAZON.semArquivo) continue;
      const qual = `a foto ${posicaoNoDono}${principal(dono) && ' do produto principal'}`;
      const comoCorrigir = `Envie de novo ${qual}: ela não tem um arquivo que a Amazon aceite.`;
      const partes = { tipo: T.fotoSemArquivo, titulo: `Foto ${posicaoNoDono}`, comoCorrigir };
      guardar(dono, C.foto, atributos, partes, [String(posicaoNoDono)]);
    }
  }
  return linhas;
}
