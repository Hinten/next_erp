import { z } from 'zod';
import { CALCULO_AMAZON, type CalculoAmazon } from './calculados';
import { type ProjecaoFichaAmazon, SECAO_OUTROS } from './projecao';
import { type CaminhoFichaAmazon, NIVEL_FICHA_AMAZON, type NivelFichaAmazon } from './regras';

/**
 * What is wrong with a listing, as one list a person can act on: which SKU, which section and field,
 * what to do, and where a click leads.
 *
 * ## One row for every source
 *
 * The validator, Amazon's stored answers and the ERP's own checks all give {@link ProblemaFichaAmazon},
 * and {@link juntarProblemasAmazon} makes one list of them. The banner, the counters and the filters
 * read that list, so they cannot disagree.
 *
 * ## Marks and places
 *
 * A row MARKS attributes, which is what a section counts, and LEADS to places, which is where a click
 * goes. It comes from the draft and never from the drawing, so a listing nobody opened has its rows
 * too, and `ondeCorrigirAmazon` finds the place at the click. `ordem` is only the order of the
 * attributes in the product type.
 */

export const tipoProblemaFichaAmazonSchema = z.enum([
  /** A rule of the product type's schema. */
  'regra',
  /** The validator misses a value the ERP computes. Never in the browser, where those rules wait. */
  'calculo-ausente',
  /** A stored value nobody can read: it must be filled in again. */
  'ilegivel',
  /** Amazon requires a field it does not describe. */
  'sem-campo',
  /** Stored, also a text nobody can read, and never sent: the type does not have it, or it is computed. */
  'nao-enviado',
  /** Amazon's answer: something is missing, and the row says all of it. */
  'amazon-falta',
  /** Any other answer of Amazon, also a "missing" that asks for more than the row marks. */
  'amazon',
  'sku-recusado',
  'sku-repetido',
  'tema-ausente',
  /** The product type cannot hold a variation. */
  'sem-parentesco',
  /** A value the family's theme asks for. */
  'eixo-sem-valor',
  'combinacao-repetida',
  'sem-tabela-preco',
  'sem-preco',
  'preco-invertido',
  'sem-peso',
  'sem-medidas',
  'kit-sem-calculo',
  'sem-foto',
  'foto-sem-arquivo',
]);
export type TipoProblemaFichaAmazon = z.infer<typeof tipoProblemaFichaAmazonSchema>;

/** Named members of {@link tipoProblemaFichaAmazonSchema} — see `delfrance/prefer-schema-enum`. */
export const TIPO_PROBLEMA_FICHA_AMAZON = {
  regra: 'regra',
  calculoAusente: 'calculo-ausente',
  ilegivel: 'ilegivel',
  semCampo: 'sem-campo',
  naoEnviado: 'nao-enviado',
  amazonFalta: 'amazon-falta',
  amazon: 'amazon',
  skuRecusado: 'sku-recusado',
  skuRepetido: 'sku-repetido',
  temaAusente: 'tema-ausente',
  semParentesco: 'sem-parentesco',
  eixoSemValor: 'eixo-sem-valor',
  combinacaoRepetida: 'combinacao-repetida',
  semTabelaPreco: 'sem-tabela-preco',
  semPreco: 'sem-preco',
  precoInvertido: 'preco-invertido',
  semPeso: 'sem-peso',
  semMedidas: 'sem-medidas',
  kitSemCalculo: 'kit-sem-calculo',
  semFoto: 'sem-foto',
  fotoSemArquivo: 'foto-sem-arquivo',
} as const satisfies Record<string, TipoProblemaFichaAmazon>;

const T = TIPO_PROBLEMA_FICHA_AMAZON;
const N = NIVEL_FICHA_AMAZON;

/** Where a click leads. */
export type DestinoProblemaFichaAmazon =
  | {
      readonly tipo: 'campo';
      /** Never empty, the attribute first in each. For `ondeCorrigirAmazon`, with `preencher`. */
      readonly lugares: readonly CaminhoFichaAmazon[];
      /** `true`: go to what is empty. `false`: go to what is there. */
      readonly preencher: boolean;
    }
  /** `produtoIds` `[]` = the listing's own produto. */
  | {
      readonly tipo: 'produto';
      readonly calculo: CalculoAmazon;
      readonly produtoIds: readonly string[];
    }
  /** Above the form. `sku` = the listing's own; `sku-pai` = the one its variations point to. */
  | { readonly tipo: 'cabecalho'; readonly campo: 'sku' | 'sku-pai' | 'tema' | 'tipo' }
  /** The settings of this Amazon account. */
  | { readonly tipo: 'conta' }
  | { readonly tipo: 'seller-central' }
  /** The listing as a whole. */
  | { readonly tipo: 'anuncio' }
  | { readonly tipo: 'nao-localizado' };

/** One answer of Amazon, as received. */
export interface RespostaAmazon {
  readonly mensagem: string | null;
  readonly codigo: string | null;
  readonly nivel: NivelFichaAmazon;
}

export interface ProblemaFichaAmazon {
  /** Unique in a joined list. */
  readonly id: string;
  /** The caller's key of the listing; `null` = several can share this problem. */
  readonly chave: string | null;
  /**
   * Every listing it speaks of, never empty. For a shared one, only the listings that have it: the
   * component of one kit says nothing about the others. `nivel` is the highest among them, so to stop
   * ONE listing, judge its own rows before joining: what stops a new one only warns on a live one.
   */
  readonly chaves: readonly string[];
  readonly tipo: TipoProblemaFichaAmazon;
  readonly nivel: NivelFichaAmazon;
  /** Only not filled in yet, by a person, in this form. */
  readonly falta: boolean;
  /** What it marks; `[]` = nothing in the form. */
  readonly atributos: readonly string[];
  /** The order of its first attribute among all of the type; `-1`, before them, when it marks none. */
  readonly ordem: number;
  readonly secao: { readonly id: string; readonly titulo: string } | null;
  /** `Manga › Tipo`, or what else it speaks of: `Tema da variação`. */
  readonly titulo: string;
  readonly destino: DestinoProblemaFichaAmazon;
  /** In Portuguese; `null` = only Amazon's own text is known. */
  readonly comoCorrigir: string | null;
  readonly amazon: readonly RespostaAmazon[];
  /** Amazon's, and the person changed its field since. Shown, and not counted. */
  readonly superado: boolean;
}

/* ------------------------------------ building rows ----------------------------------- */

/** What a row marks, and where the first of it is on the page. */
type Marca = Pick<ProblemaFichaAmazon, 'atributos' | 'ordem' | 'secao'>;

const SEM_MARCA: Marca = { atributos: [], ordem: -1, secao: null };

/**
 * Marks attributes, in page order. One the type does not have is in the last section, as drawn. With
 * no projection nobody knows a section, and the marks still say which attributes a row speaks of.
 */
export function marcadorAmazon(
  projecao: ProjecaoFichaAmazon | null,
): (atributos: readonly string[]) => Marca {
  if (!projecao) return (atributos) => ({ ...SEM_MARCA, atributos: [...new Set(atributos)] });
  const naPagina = new Map<string, { readonly ordem: number; readonly secao: Marca['secao'] }>();
  for (const { id, titulo, atributos } of projecao.secoes) {
    for (const atributo of atributos) {
      naPagina.set(atributo, { ordem: naPagina.size, secao: { id, titulo } });
    }
  }
  const { id, titulo } = SECAO_OUTROS;
  const depoisDeTodos = { ordem: naPagina.size, secao: { id, titulo } };
  const ondeFica = (atributo: string) => naPagina.get(atributo) ?? depoisDeTodos;
  return (nomes) => {
    const atributos = [...new Set(nomes)].sort((a, b) => ondeFica(a).ordem - ondeFica(b).ordem);
    const [primeiro] = atributos;
    if (primeiro === undefined) return SEM_MARCA;
    return { atributos, ...ondeFica(primeiro) };
  };
}

/**
 * What two rows of one fault mark together. First the one that is earlier on the page, so `ordem` and
 * `secao` stay those of the first attribute. One that knows no section comes after one that does. Of
 * two at one place, which only two product types can have, the first list gives the section.
 */
export function unirMarcasAmazon(a: Marca, b: Marca): Marca {
  const lugar = ({ ordem, secao }: Marca): number => (secao === null ? Infinity : ordem);
  const [antes, depois] = lugar(b) < lugar(a) ? [b, a] : [a, b];
  const { ordem, secao } = antes;
  return { atributos: [...new Set([...antes.atributos, ...depois.atributos])], ordem, secao };
}

/** What makes a row. `id`, `chave` and the marks are read from it. */
export type PartesDoProblemaAmazon = Pick<
  ProblemaFichaAmazon,
  'chaves' | 'tipo' | 'nivel' | 'titulo' | 'destino' | 'comoCorrigir'
> &
  Partial<Pick<ProblemaFichaAmazon, 'falta' | 'amazon' | 'superado'>> & {
    /** The same fault in another listing is this very row. */
    readonly daFamilia?: boolean;
    /** Not given: it marks nothing in the form. */
    readonly marca?: Marca;
    /**
     * What makes another row the SAME fault, beside its listing and its kind. Never the level: the
     * same fault only warns on a live listing.
     */
    readonly mesma: readonly string[];
  };

export function novoProblemaAmazon({
  daFamilia = false,
  marca = SEM_MARCA,
  mesma,
  ...partes
}: PartesDoProblemaAmazon): ProblemaFichaAmazon {
  const chave = daFamilia ? null : (partes.chaves[0] ?? null);
  const id = JSON.stringify([chave, partes.tipo, ...mesma]);
  return { falta: false, amazon: [], superado: false, ...marca, ...partes, chave, id };
}

function nivelMaisGraveAmazon(a: NivelFichaAmazon, b: NivelFichaAmazon): NivelFichaAmazon {
  return a === N.erro ? a : b;
}

/* ---------------------------------------- joining --------------------------------------- */

/** Rows of the ERP that say a value is missing, so that Amazon's "missing" is the same fault. */
const DIZEM_QUE_FALTA: ReadonlySet<TipoProblemaFichaAmazon> = new Set([
  T.ilegivel,
  // It sends the person to ask Amazon, and this is the answer.
  T.semCampo,
  T.temaAusente,
  T.semTabelaPreco,
  T.semPreco,
  // There are two, and neither can be sent.
  T.precoInvertido,
  T.semPeso,
  T.semMedidas,
  T.kitSemCalculo,
  T.semFoto,
]);

const DA_AMAZON: ReadonlySet<TipoProblemaFichaAmazon> = new Set([T.amazon, T.amazonFalta]);

function comRespostas(
  problema: ProblemaFichaAmazon,
  outros: readonly ProblemaFichaAmazon[],
): ProblemaFichaAmazon {
  const respostas = [problema, ...outros].flatMap(({ amazon }) => amazon);
  const textoDe = ({ mensagem, codigo, nivel }: RespostaAmazon): string =>
    JSON.stringify([mensagem, codigo, nivel]);
  return {
    ...problema,
    nivel: outros.reduce(
      (nivel, outro) => nivelMaisGraveAmazon(nivel, outro.nivel),
      problema.nivel,
    ),
    amazon: [...new Map(respostas.map((resposta) => [textoDe(resposta), resposta])).values()],
  };
}

/**
 * Which of two rows of one fault speaks for both: one that still counts before an old one, then one
 * that says something is wrong before one that only says it is missing.
 */
function quemFala(a: ProblemaFichaAmazon, b: ProblemaFichaAmazon): ProblemaFichaAmazon {
  const lugar = ({ falta, superado }: ProblemaFichaAmazon): number =>
    Number(superado) * 2 + Number(falta);
  return lugar(b) < lugar(a) ? b : a;
}

/** One row per `id`: the family's theme refused on 50 children is one fault. */
function umaPorId(problemas: readonly ProblemaFichaAmazon[]): readonly ProblemaFichaAmazon[] {
  const porId = new Map<string, ProblemaFichaAmazon>();
  for (const problema of problemas) {
    const igual = porId.get(problema.id);
    if (!igual) {
      porId.set(problema.id, problema);
      continue;
    }
    // Of an old answer beside one that still counts, only what Amazon said is kept.
    const somam = igual.superado === problema.superado;
    porId.set(problema.id, {
      ...quemFala(igual, problema),
      ...(somam && {
        nivel: nivelMaisGraveAmazon(igual.nivel, problema.nivel),
        // The listings can be of two types, and each then marks what its own type has.
        ...unirMarcasAmazon(igual, problema),
      }),
      amazon: comRespostas(igual, [problema]).amazon,
      chaves: [...new Set([...igual.chaves, ...problema.chaves])],
    });
  }
  return [...porId.values()];
}

/** Does the row say that this very attribute is empty, and not a field inside it? */
function doAtributoInteiro({ destino }: ProblemaFichaAmazon): boolean {
  return destino.tipo === 'campo' && destino.lugares.every((lugar) => lugar.length === 1);
}

/** Each listing it speaks of, with each attribute it marks. */
function marcadosPor({ atributos, chaves }: ProblemaFichaAmazon): readonly string[] {
  return chaves.flatMap((chave) =>
    atributos.map((nome) => JSON.stringify([chave, 'atributo', nome])),
  );
}

/** Without the rows that another row explains better. */
function semEco(problemas: readonly ProblemaFichaAmazon[]): readonly ProblemaFichaAmazon[] {
  const textoDe = (tipo: string, chave: string | null, atributo: string): string =>
    JSON.stringify([tipo, chave, atributo]);
  const ditos = new Set(
    problemas.flatMap(({ tipo, chave, atributos }) =>
      atributos.map((atributo) => textoDe(tipo, chave, atributo)),
    ),
  );
  const semValor = new Set(
    problemas.filter(({ tipo }) => DIZEM_QUE_FALTA.has(tipo)).flatMap(marcadosPor),
  );
  const semArquivo = new Set(
    problemas.filter(({ tipo }) => tipo === T.fotoSemArquivo).flatMap(marcadosPor),
  );
  return problemas.flatMap((problema) => {
    const { amazon, atributos, chave, destino, falta, tipo } = problema;
    // On the server the validator checks the computed values too, and the produto's row says what
    // one lacks. A photo with no file only says why there is NO main photo: when there is one, the
    // photo with no file is another. Amazon's own "missing" can be another photo too.
    if (destino.tipo === 'produto' && (tipo === T.regra || tipo === T.calculoAusente)) {
      const explicado = (texto: string): boolean =>
        semValor.has(texto) || (tipo === T.calculoAusente && semArquivo.has(texto));
      return marcadosPor(problema).every(explicado) ? [] : [problema];
    }
    if (!falta || DA_AMAZON.has(tipo) || atributos.length === 0) return [problema];
    const todosTem = (outro: TipoProblemaFichaAmazon): boolean =>
      atributos.every((atributo) => ditos.has(textoDe(outro, chave, atributo)));
    const explicada =
      // A value nobody can read is empty for the validator and for the family alike.
      todosTem(T.ilegivel) ||
      // The theme asks for it: that row says why, and only warns on a live listing.
      (tipo === T.regra && doAtributoInteiro(problema) && todosTem(T.eixoSemValor));
    if (!explicada) return [problema];
    // The answers of Amazon an earlier join put in it go on, to the row that replaces it.
    const nivel = amazon.reduce<NivelFichaAmazon>(
      (n, r) => nivelMaisGraveAmazon(n, r.nivel),
      N.aviso,
    );
    return amazon.length > 0 ? [{ ...problema, tipo: T.amazonFalta, nivel }] : [];
  });
}

/**
 * A row with no theme speaks of both: a missing level is that same row, also when this listing misses
 * only one of them. It MARKS only what is missing, since a mark counts as a problem.
 */
const DO_TEMA: readonly string[] = ['parentage_level', 'variation_theme'];

/** Puts Amazon's "missing" INTO the rows that already say it, when they cover all it names. */
function comFaltasDaAmazon(
  problemas: readonly ProblemaFichaAmazon[],
): readonly ProblemaFichaAmazon[] {
  /** What the ERP computes, by what it is computed from. */
  const doCalculo = ({ chaves, destino, tipo }: ProblemaFichaAmazon): readonly string[] => {
    const semTabela = tipo === T.semTabelaPreco ? CALCULO_AMAZON.preco : null;
    const calculo = destino.tipo === 'produto' ? destino.calculo : semTabela;
    return calculo ? chaves.map((chave) => JSON.stringify([chave, 'calculo', calculo])) : [];
  };
  /** Each thing some row says is missing, and the id of that row. */
  const dizem = new Map<string, string>();
  const quemDiz = problemas
    .filter(({ falta, tipo }) => !DA_AMAZON.has(tipo) && (falta || DIZEM_QUE_FALTA.has(tipo)))
    // Its own row before a shared one, then the one that asks for the least. Never the order of the
    // lists: joined again, an answer must find the same row.
    .sort(
      (a, b) =>
        Number(a.chave === null) - Number(b.chave === null) ||
        a.atributos.length - b.atributos.length ||
        (a.id < b.id ? -1 : 1),
    );
  // A shared one only for the listings it speaks of.
  for (const problema of quemDiz) {
    const { atributos, id, tipo } = problema;
    const diz = tipo === T.temaAusente ? [...atributos, ...DO_TEMA] : atributos;
    for (const texto of [...marcadosPor({ ...problema, atributos: diz }), ...doCalculo(problema)]) {
      if (!dizem.has(texto)) dizem.set(texto, id);
    }
  }
  const recebidos = new Map<string, ProblemaFichaAmazon[]>();
  const ficam = problemas.filter((problema) => {
    const { atributos, superado, tipo } = problema;
    if (tipo !== T.amazonFalta || superado) return true;
    const pedidos = atributos.length > 0 ? marcadosPor(problema) : doCalculo(problema);
    const donos = pedidos.map((pedido) => dizem.get(pedido));
    if (donos.length === 0 || !donos.every((dono) => dono !== undefined)) return true;
    for (const dono of donos) recebidos.set(dono, [...(recebidos.get(dono) ?? []), problema]);
    return false;
  });
  return ficam.map((problema) => comRespostas(problema, recebidos.get(problema.id) ?? []));
}

/**
 * One list from every source, with each fault once:
 *
 * 1. rows with one `id` are one row, with the highest level and every answer of Amazon. Beside one that
 *    still counts, an old answer adds nothing but what Amazon said;
 * 2. an unreadable value replaces the "fill in" rows of that field;
 * 3. a missing value of the theme replaces the validator's "fill in" of that attribute;
 * 4. what the produto lacks replaces what the validator says of the value computed from it, and a photo
 *    with no file replaces only that there is no main photo;
 * 5. Amazon's "missing" goes into the row that already says it, if there is one for all it names.
 *
 * Errors first, then warnings. In each, what the family shares, then the listings in the order the
 * caller gave them, each in page order. So give each listing's rows together. Amazon's rows are of one
 * listing each, never shared: a shared one would go into another row for all its listings or for none.
 *
 * The result can be joined again, and nothing changes. With a list that was not there before nothing
 * is lost, but an answer of Amazon can be in two rows, and an old one can decide the level of a row
 * that is replaced. So better join all the original lists.
 */
export function juntarProblemasAmazon(
  ...listas: readonly (readonly ProblemaFichaAmazon[])[]
): readonly ProblemaFichaAmazon[] {
  const juntos = comFaltasDaAmazon(semEco(umaPorId(listas.flat())));
  return [N.erro, N.aviso].flatMap((nivel) => {
    const deles = juntos.filter((problema) => problema.nivel === nivel);
    const chaves = [...new Set([null, ...deles.map(({ chave }) => chave)])];
    // `sort` is stable: rows of one attribute stay in the order of their source.
    return chaves.flatMap((chave) =>
      deles.filter((problema) => problema.chave === chave).sort((a, b) => a.ordem - b.ordem),
    );
  });
}
