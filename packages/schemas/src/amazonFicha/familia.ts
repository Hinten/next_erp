import {
  PARENTESCO_DEFINICAO_AMAZON as P,
  type ParentescoDefinicaoAmazon,
} from '../definicaoAmazon';
import { calculoDoAtributoAmazon } from './calculados';
import { ehNossoAmazon, noDoEnvioAmazon, vazioFichaAmazon } from './escrita';
import { jsonCanonico, lerPropria } from './jsonCanonico';
import type { AvaliacaoFichaAmazon } from './obrigatorios';
import { parentescoAmazon, temTexto } from './parentesco';
import {
  type ProblemaFichaAmazon,
  TIPO_PROBLEMA_FICHA_AMAZON as T,
  marcadorAmazon,
  novoProblemaAmazon,
} from './problemas';
import { problemasLocaisAmazon } from './problemasLocais';
import type { NoFichaAmazon, ProjecaoFichaAmazon } from './projecao';
import { type CaminhoFichaAmazon, NIVEL_FICHA_AMAZON as N, type NivelFichaAmazon } from './regras';
import {
  conferirSkuPropostoAmazon,
  skusRepetidosNaFamiliaAmazon,
  textoSkuRecusadoAmazon,
} from './skuProposto';
import { leitorDeLugaresAmazon } from './trilha';
import type { ValoresFichaAmazon } from './valoresDaFicha';

/**
 * What only the whole family can tell: two SKUs that are the same, a value the theme asks for, and two
 * variations with one combination. Pure, so the page and the server give one answer.
 *
 * ## Errors and warnings
 *
 * An error on a listing that is not on Amazon yet, also when its family is. A warning on a live one:
 * Amazon already accepted it. A row the family shares is an error while one of the listings it speaks
 * of is new.
 *
 * ## Not compared
 *
 * A combination is compared only when every axis of the family is known and readable. Any other
 * variation is in `naoComparados`: never "repeated", and never "right". While the theme or an axis is
 * not known, that is all of them. With all of them known, one with an axis that is empty, or where a
 * row of the page says to fill something in, is not compared either, and is not in that list: that
 * other row says what to do. Two values are the same only when they are equal exactly (`Azul` and
 * `azul` are two), since nobody knows how Amazon compares them. Its preview decides.
 */

export interface MembroFamiliaAmazon {
  /** The caller's key of this listing. */
  readonly chave: string;
  /** What a person calls it: another variation's row names it so. */
  readonly rotulo: string;
  readonly papel: ParentescoDefinicaoAmazon;
  /** The live SKU, or the proposed one. */
  readonly sku: string | null;
  readonly aoVivo: boolean;
  /** `null` = not loaded. `conferidos` and `avaliacao` with the family's theme in them. */
  readonly ficha: {
    readonly projecao: ProjecaoFichaAmazon;
    readonly conferidos: Readonly<Record<string, unknown>>;
    readonly ilegiveis: ValoresFichaAmazon['ilegiveis'];
    readonly avaliacao: AvaliacaoFichaAmazon;
  } | null;
}

type Carregado = MembroFamiliaAmazon & {
  readonly ficha: NonNullable<MembroFamiliaAmazon['ficha']>;
};

/** How many names one sentence has. */
const NOMES_NA_FRASE = 3;

function nomes(membros: readonly MembroFamiliaAmazon[]): string {
  const ditos = membros.slice(0, NOMES_NA_FRASE).map(({ rotulo }) => rotulo);
  const resto = membros.length - ditos.length;
  return `${ditos.join(', ')}${resto > 0 ? ` e mais ${resto}` : ''}`;
}

function nivelDe({ aoVivo }: MembroFamiliaAmazon): NivelFichaAmazon {
  return aoVivo ? N.aviso : N.erro;
}

function doSku(membros: readonly MembroFamiliaAmazon[]): readonly ProblemaFichaAmazon[] {
  const repetidos = skusRepetidosNaFamiliaAmazon(membros);
  // A live SKU cannot change, so only the new ones have a row.
  return membros.flatMap((membro) => {
    if (membro.aoVivo) return [];
    const { chave } = membro;
    const sku = membro.sku ?? '';
    const base = {
      chaves: [chave],
      nivel: N.erro,
      titulo: 'SKU',
      destino: { tipo: 'cabecalho', campo: 'sku' } as const,
      mesma: [],
    };
    const motivo = conferirSkuPropostoAmazon(sku);
    const outros = (repetidos.get(sku) ?? []).filter((outra) => outra !== chave);
    const linhas: ProblemaFichaAmazon[] = [];
    if (motivo !== null) {
      const comoCorrigir = textoSkuRecusadoAmazon(sku, motivo);
      linhas.push(novoProblemaAmazon({ ...base, tipo: T.skuRecusado, comoCorrigir }));
    }
    if (outros.length > 0) {
      const deles = nomes(membros.filter((dele) => outros.includes(dele.chave)));
      const comoCorrigir = `«${sku}» também é o SKU de: ${deles}. Cada anúncio precisa do seu.`;
      linhas.push(novoProblemaAmazon({ ...base, tipo: T.skuRepetido, comoCorrigir }));
    }
    return linhas;
  });
}

/** One row of an attribute, and where it is in the draft. */
interface Linha {
  readonly onde: CaminhoFichaAmazon;
  readonly valor: unknown;
}

/** Our rows of an attribute that have something in them. `null` = nobody can read or type it here. */
function nossasLinhas({ ficha }: Carregado, atributo: string): readonly Linha[] | null {
  const no = noDoEnvioAmazon(ficha.projecao, atributo);
  if (!no) return null;
  if (ficha.ilegiveis.some((ilegivel) => ilegivel.atributo === atributo)) return null;
  const valor = lerPropria(ficha.conferidos, atributo);
  const [item, linhas]: [NoFichaAmazon, readonly Linha[]] =
    no.tipo === 'lista' && Array.isArray(valor)
      ? [no.item, valor.map((dele: unknown, indice) => ({ onde: [atributo, indice], valor: dele }))]
      : [no, [{ onde: [atributo], valor }]];
  return linhas.filter(
    (dela) => ehNossoAmazon(item, dela.valor) && !vazioFichaAmazon(item, dela.valor),
  );
}

/**
 * The places of these attributes where the page says to fill something in. Read from its own rows, so
 * a variation is never left out for a part nobody can fill in, or for a row that is to be removed.
 */
function aPreencher(
  { chave, ficha }: Carregado,
  atributos: ReadonlySet<string>,
): readonly CaminhoFichaAmazon[] {
  const { avaliacao, conferidos, projecao } = ficha;
  // A warning only says what Amazon may ask for.
  const erros = avaliacao.erros.filter(
    ({ caminho, nivel }) => nivel === N.erro && atributos.has(String(caminho[0])),
  );
  if (erros.length === 0) return [];
  return problemasLocaisAmazon({
    ...{ chave, projecao, ficha: { valores: conferidos, ilegiveis: [] } },
    avaliacao: { ...avaliacao, erros },
  }).flatMap(({ destino }) =>
    destino.tipo === 'campo' && destino.preencher ? destino.lugares : [],
  );
}

/** Is this place in this row, or is it the whole list the row is in? */
function daLinha(lugar: CaminhoFichaAmazon, { onde }: Linha): boolean {
  return onde.slice(0, lugar.length).every((passo, i) => lugar[i] === passo);
}

/** What the type asks of this variation because of the theme. Not only axes: also a code, perhaps. */
function pedidosPeloTema({ ficha }: Carregado): readonly string[] {
  return [...ficha.avaliacao.obrigatorios]
    .filter(([, { porCausaDe }]) => porCausaDe.includes('variation_theme'))
    .map(([atributo]) => atributo)
    .filter((atributo) => calculoDoAtributoAmazon(atributo) === null);
}

function semValor(membro: Carregado, eixos: readonly string[]): readonly ProblemaFichaAmazon[] {
  const { chave, ficha } = membro;
  const marcar = marcadorAmazon(ficha.projecao);
  const { tituloDoAtributo } = leitorDeLugaresAmazon(ficha.projecao, {});
  return [...new Set([...eixos, ...pedidosPeloTema(membro)])]
    .filter((atributo) => nossasLinhas(membro, atributo)?.length === 0)
    .map((atributo) => {
      const titulo = tituloDoAtributo(atributo);
      return novoProblemaAmazon({
        chaves: [chave],
        tipo: T.eixoSemValor,
        nivel: nivelDe(membro),
        falta: true,
        titulo,
        comoCorrigir: `Preencha «${titulo}». O tema da família pede este valor.`,
        destino: { tipo: 'campo', lugares: [[atributo]], preencher: true },
        marca: marcar([atributo]),
        mesma: [atributo],
      });
    });
}

/** The groups of variations with one text, of two or more. A `null` text is in none. */
function iguais<M>(membros: readonly M[], textoDe: (membro: M) => string | null): readonly M[][] {
  const porTexto = new Map<string, M[]>();
  for (const membro of membros) {
    const texto = textoDe(membro);
    if (texto !== null) porTexto.set(texto, [...(porTexto.get(texto) ?? []), membro]);
  }
  return [...porTexto.values()].filter((deles) => deles.length > 1);
}

function repetidas(
  membros: readonly Carregado[],
  eixos: readonly string[],
): readonly ProblemaFichaAmazon[] {
  /** What a variation has in these attributes; `null` when one is empty, unfinished or unreadable. */
  const textoDe = (atributos: readonly string[]) => {
    const nomes = new Set(atributos);
    return (membro: Carregado): string | null => {
      const linhas = atributos.map((atributo) => nossasLinhas(membro, atributo) ?? []);
      if (linhas.some(({ length }) => length === 0)) return null;
      const todas = linhas.flat();
      const falta = aPreencher(membro, nomes).some((lugar) =>
        todas.some((linha) => daLinha(lugar, linha)),
      );
      return falta ? null : jsonCanonico(linhas.map((delas) => delas.map(({ valor }) => valor)));
    };
  };
  return iguais(membros, textoDe(eixos)).flatMap((grupo) => {
    // Something else the theme asks for may be an axis nobody mapped. If it differs, or is not there
    // yet, nobody knows. (The axes are in it too, and are equal.)
    const mais = [...new Set(grupo.flatMap(pedidosPeloTema))];
    const certas = new Set(iguais(grupo, textoDe(mais)).flat());
    return grupo.map((membro) => {
      const { chave, ficha } = membro;
      const { tituloDoAtributo } = leitorDeLugaresAmazon(ficha.projecao, {});
      const titulos = eixos.map(tituloDoAtributo);
      const outros = nomes(grupo.filter((dele) => dele !== membro));
      const certa = certas.has(membro);
      const quais = titulos.map((titulo) => `«${titulo}»`).join(certa ? ' ou ' : ' e ');
      return novoProblemaAmazon({
        chaves: [chave],
        tipo: T.combinacaoRepetida,
        nivel: certa ? nivelDe(membro) : N.aviso,
        titulo: titulos.join(', '),
        comoCorrigir: `Mesma combinação de: ${outros}. ${certa ? 'Mude' : 'Confira'} ${quais}.`,
        destino: { tipo: 'campo', lugares: eixos.map((eixo) => [eixo]), preencher: false },
        marca: marcadorAmazon(ficha.projecao)(eixos),
        mesma: eixos,
      });
    });
  });
}

/**
 * The rows of one family, for `juntarProblemasAmazon`. A listing with no family is a family of one
 * with the role `nenhum`: only its SKU is checked.
 */
export function conferirFamiliaAmazon({
  tema,
  eixos,
  membros,
}: {
  readonly tema: string | null;
  /**
   * The attributes the page mapped, one for each grupo that varies; `null` = no single attribute holds
   * that grupo. Never read from the theme's name.
   */
  readonly eixos: readonly (string | null)[];
  readonly membros: readonly MembroFamiliaAmazon[];
}): {
  readonly problemas: readonly ProblemaFichaAmazon[];
  /** The `chave` of each variation nobody could compare. */
  readonly naoComparados: readonly string[];
} {
  const filhos = membros.filter(({ papel }) => papel === P.filho);
  const carregados = membros.filter((membro): membro is Carregado => membro.ficha !== null);
  const filhosCarregados = carregados.filter(({ papel }) => papel === P.filho);
  const novo = ({ aoVivo }: MembroFamiliaAmazon): boolean => !aoVivo;
  const temTema = temTexto(tema);
  const semParentesco = carregados.filter(({ ficha, papel }) => {
    return parentescoAmazon(ficha.projecao, papel, { tema, skuPai: null }).semLugar.length > 0;
  });
  /** Such a listing has another type to choose first. One not loaded may be of the same type. */
  const cabe = (membro: MembroFamiliaAmazon): boolean =>
    semParentesco.every((dele) => dele !== membro && membro.ficha !== null);
  // The new parent of live variations needs the theme too. A parent alone is no family yet.
  const pedemTema =
    filhos.length > 0 ? membros.filter((m) => m.papel !== P.nenhum && novo(m) && cabe(m)) : [];
  const chavesDe = (deles: readonly MembroFamiliaAmazon[]) => deles.map(({ chave }) => chave);

  const problemas = [...doSku(membros)];
  if (semParentesco.length > 0) {
    problemas.push(
      novoProblemaAmazon({
        chaves: chavesDe(semParentesco),
        daFamilia: true,
        tipo: T.semParentesco,
        nivel: semParentesco.some(novo) ? N.erro : N.aviso,
        titulo: 'Tipo de produto',
        comoCorrigir: 'Escolha outro tipo de produto: este não aceita variações.',
        destino: { tipo: 'cabecalho', campo: 'tipo' },
        mesma: [],
      }),
    );
  }
  if (!temTema && pedemTema.length > 0) {
    problemas.push(
      novoProblemaAmazon({
        chaves: chavesDe(pedemTema),
        daFamilia: true,
        tipo: T.temaAusente,
        nivel: N.erro,
        titulo: 'Tema da variação',
        comoCorrigir: 'Escolha o tema da variação.',
        destino: { tipo: 'cabecalho', campo: 'tema' },
        // Amazon's answer about it, and the validator's, are this same fault.
        marca: marcadorAmazon(carregados.find(cabe)?.ficha.projecao ?? null)(['variation_theme']),
        mesma: [],
      }),
    );
  }
  const mapeados = [...new Set(eixos.filter((eixo) => eixo !== null))];
  if (temTema) {
    problemas.push(...filhosCarregados.filter(cabe).flatMap((filho) => semValor(filho, mapeados)));
  }

  const conhecidos = temTema && eixos.length > 0 && !eixos.includes(null);
  const comparados = conhecidos
    ? filhosCarregados.filter((filho) => mapeados.every((eixo) => nossasLinhas(filho, eixo)))
    : [];
  problemas.push(...repetidas(comparados, mapeados));
  const conferidas = new Set(comparados.map(({ chave }) => chave));
  const naoComparados = chavesDe(filhos).filter((chave) => !conferidas.has(chave));
  return { problemas, naoComparados };
}
