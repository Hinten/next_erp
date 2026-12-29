import {
  CATEGORIAS_ISSUE_PRECO_AMAZON,
  issueDeOutraLojaAmazon,
  nivelDaIssueAmazon,
} from '../issueAmazon';
import { CALCULO_AMAZON as C, type CalculoAmazon, calculoDoAtributoAmazon } from './calculados';
import { CONTEXTO_FICHA_AMAZON_BR } from './contexto';
import { noDoEnvioAmazon, vazioFichaAmazon } from './escrita';
import { lerPropria } from './jsonCanonico';
import {
  type DestinoProblemaFichaAmazon,
  type ProblemaFichaAmazon,
  TIPO_PROBLEMA_FICHA_AMAZON as T,
  marcadorAmazon,
  novoProblemaAmazon,
} from './problemas';
import { type ProjecaoFichaAmazon, nosSobAmazon } from './projecao';
import { leitorDeLugaresAmazon } from './trilha';
import type { ValoresFichaAmazon } from './valoresDaFicha';

/**
 * Amazon's stored answer about one listing, as rows.
 *
 * Amazon names ATTRIBUTES, not places, and sometimes only a field inside one (`our_price`). So a name
 * leads to its attribute and never deeper, which would be a guess. Without a name, the category
 * decides. The code and the message are shown and never decide: Amazon can change both.
 *
 * ## When an answer is old
 *
 * A wrong value of two names is old when both changed, also when one is the price: nobody knows
 * which one Amazon means. A "missing" speaks of each:
 * - the fields it names are one fault. It is old when none is empty and one of them changed, or the
 *   whole answer is about an older draft;
 * - the price, a field INSIDE an attribute that has a value, and a field Amazon does not describe
 *   stay until they change themselves: that the others were filled in says nothing of them.
 */

const DAS_FOTOS: readonly string[] = ['INVALID_IMAGE', 'MISSING_IMAGE'];
const DO_ANUNCIO: readonly string[] = ['DUPLICATE', 'LISTING'];
const CODIGO_DE_BARRAS = 'externally_assigned_product_identifier';
const DUPLICADO =
  'A Amazon acha que este produto pode já existir no catálogo. Confira o código de barras (GTIN/EAN).';

const O_QUE: Readonly<Record<Exclude<CalculoAmazon, 'parentesco'>, string>> = {
  preco: 'o preço',
  estoque: 'o estoque',
  foto: 'a foto',
  pacote: 'o peso e as medidas',
};

/** `«Cor», «Gola» e «Manga»`. */
function emLista(titulos: readonly string[]): string {
  const ditos = titulos.map((titulo) => `«${titulo}»`);
  const ultimo = ditos.pop() ?? '';
  return ditos.length > 0 ? `${ditos.join(', ')} e ${ultimo}` : ultimo;
}

/** Its own text; a blank one says nothing. */
function textoEm(issue: unknown, chave: string): string | null {
  const valor = lerPropria(issue, chave);
  return typeof valor === 'string' && valor.trim() !== '' ? valor : null;
}

function textosEm(issue: unknown, chave: string): readonly string[] {
  const valor = lerPropria(issue, chave);
  const ehTexto = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
  return Array.isArray(valor) ? valor.filter(ehTexto) : [];
}

/**
 * The attribute that has a field with this key; `null` for a key that two attributes have. A selector
 * the ERP fills in is one too. What is inside a JSON box is not seen.
 */
function donosDosCampos({ atributos }: ProjecaoFichaAmazon): ReadonlyMap<string, string | null> {
  const donos = new Map<string, string | null>();
  for (const [atributo, raiz] of atributos) {
    const chaves = nosSobAmazon(raiz).flatMap((no) => [
      ...(no.chave === null ? [] : [no.chave]),
      ...(no.tipo === 'grupo' ? no.automaticos.map(([seletor]) => seletor) : []),
    ]);
    for (const chave of chaves) {
      const outro = donos.has(chave) && donos.get(chave) !== atributo;
      donos.set(chave, outro ? null : atributo);
    }
  }
  return donos;
}

/** What ties the family together is on the page under other names. */
function doParentesco(atributo: string): { campo: 'sku-pai' | 'tema'; titulo: string } | null {
  if (calculoDoAtributoAmazon(atributo) !== C.parentesco) return null;
  return atributo === 'child_parent_sku_relationship'
    ? { campo: 'sku-pai', titulo: 'SKU do anúncio pai' }
    : { campo: 'tema', titulo: 'Tema da variação' };
}

const SEM_ESQUEMA: ProjecaoFichaAmazon = { secoes: [], atributos: new Map() };

/**
 * One row for each answer about our store, also for one nobody can read. Show them through
 * `juntarProblemasAmazon`: a "missing" of Amazon goes into the row of the ERP that already says it.
 * They come before the drawing: what the ones not `superado` mark is its `comProblema`.
 */
export function problemasDaAmazon({
  chave,
  produtoId,
  principalId,
  donos,
  projecao,
  ficha,
  issues,
  mudados,
  respostaAntiga,
}: {
  readonly chave: string;
  /** This one and the next: as in `problemasDoErpAmazon`. */
  readonly produtoId: string;
  readonly principalId: string | null;
  /** Whose price and whose photos this listing has, by produto; `null` = not loaded. */
  readonly donos: { readonly preco: string | null; readonly foto: string | null };
  /** `null` = the product type's schema is not loaded. */
  readonly projecao: ProjecaoFichaAmazon | null;
  readonly ficha: ValoresFichaAmazon;
  /** The newer of two lists: the preview's and the publication's. */
  readonly issues: readonly unknown[];
  /**
   * The attributes changed since that answer, as far as the page knows. A computed one too, when the
   * produto has another price or another photo now, or the family another theme or another parent SKU.
   */
  readonly mudados: ReadonlySet<string>;
  /** The answer is about an older draft. */
  readonly respostaAntiga: boolean;
}): readonly ProblemaFichaAmazon[] {
  const { atributos } = projecao ?? SEM_ESQUEMA;
  const { valores } = ficha;
  const marcar = marcadorAmazon(projecao);
  const { tituloDoAtributo } = leitorDeLugaresAmazon(projecao ?? SEM_ESQUEMA, valores);
  const donosDe = donosDosCampos(projecao ?? SEM_ESQUEMA);
  const ilegiveis = new Set(ficha.ilegiveis.map(({ atributo }) => atributo));

  const atributoDe = (nome: string): string | null => {
    const daqui = atributos.has(nome) || guardado(nome) || calculoDoAtributoAmazon(nome) !== null;
    return daqui ? nome : (donosDe.get(nome) ?? null);
  };
  /** `false`: the type does not have it, or Amazon does not describe it. */
  const temCampo = (atributo: string): boolean =>
    projecao === null || noDoEnvioAmazon(projecao, atributo) !== null;
  const guardado = (nome: string): boolean => Object.hasOwn(valores, nome) || ilegiveis.has(nome);
  const vazio = (atributo: string): boolean => {
    const no = atributos.get(atributo);
    const valor = lerPropria(valores, atributo);
    return no ? vazioFichaAmazon(no, valor) : (valor ?? null) === null;
  };
  const doMesmoCalculo = (calculo: CalculoAmazon): boolean =>
    [...mudados].some((nome) => calculoDoAtributoAmazon(nome) === calculo);
  // Nobody changes the level by itself: a child stays one, with another theme or another parent.
  const mudou = (nome: string): boolean =>
    mudados.has(nome) || (nome === 'parentage_level' && doMesmoCalculo(C.parentesco));
  const donoDe = (calculo: CalculoAmazon): string =>
    (calculo === C.preco || calculo === C.foto ? donos[calculo] : null) ?? produtoId;

  const tituloDe = (atributo: string): string =>
    doParentesco(atributo)?.titulo ?? tituloDoAtributo(atributo);
  const textoDoCalculo = (calculo: CalculoAmazon, atributo: string): string => {
    if (calculo === C.parentesco) {
      const { campo } = doParentesco(atributo) ?? {};
      return `Confira o ${campo === 'sku-pai' ? 'SKU do anúncio pai' : 'tema da variação'}.`;
    }
    const doPrincipal = calculo !== C.estoque && donoDe(calculo) === principalId;
    // Its own weight, or the one of the main produto: nobody told which.
    const doPacote = calculo === C.pacote && principalId !== null;
    const talvez = doPacote ? ' principal, ou nesta variação' : '';
    return `Corrija ${O_QUE[calculo]} no produto${doPrincipal ? ' principal' : talvez}.`;
  };

  return issues.flatMap((issue) => {
    const loja = CONTEXTO_FICHA_AMAZON_BR.marketplace_id;
    if (issueDeOutraLojaAmazon(lerPropria(issue, 'marketplaceIds'), loja)) return [];
    const [mensagem, codigo] = [textoEm(issue, 'message'), textoEm(issue, 'code')];
    const nivel = nivelDaIssueAmazon(lerPropria(issue, 'severity'));
    const categorias = textosEm(issue, 'categories');
    const tem = (...quais: readonly string[]) => categorias.some((dela) => quais.includes(dela));
    const pede = categorias.some((dela) => dela.startsWith('MISSING_'));

    // A feed report has one name, and not a list.
    const umNome = textoEm(issue, 'attributeName');
    const ditos = [...new Set([...textosEm(issue, 'attributeNames'), ...(umNome ? [umNome] : [])])];
    const soDuplicado = tem('DUPLICATE') && categorias.every((dela) => DO_ANUNCIO.includes(dela));
    // With no name, the text of a duplicate still speaks of one field.
    const nomes =
      ditos.length === 0 && soDuplicado && atributos.has(CODIGO_DE_BARRAS)
        ? [CODIGO_DE_BARRAS]
        : ditos;
    const semDono = nomes.filter((nome) => atributoDe(nome) === null);
    const nomeados = nomes.flatMap((nome) => atributoDe(nome) ?? []);

    /** By the attribute itself, and by nothing inside it. */
    const soPeloNome = (nome: string): boolean =>
      nomes.includes(nome) && nomeados.filter((dele) => dele === nome).length === 1;
    /** The fields whose value tells whether they are still missing. */
    const diretos = nomeados.filter(
      (nome) =>
        calculoDoAtributoAmazon(nome) === null &&
        temCampo(nome) &&
        (vazio(nome) || soPeloNome(nome)),
    );
    const preenchidos = !diretos.some(vazio) && (respostaAntiga || diretos.some(mudou));
    const restam = nomeados.filter((nome) =>
      diretos.includes(nome) ? !preenchidos : !mudou(nome),
    );
    // What a "missing" still speaks of. Of any other answer, all of it or nothing.
    const falados = pede && restam.length > 0 ? restam : nomeados;
    const digitados = falados.filter((nome) => calculoDoAtributoAmazon(nome) === null);
    const calculados = falados.filter((nome) => calculoDoAtributoAmazon(nome) !== null);
    const vazios = pede ? digitados.filter((nome) => temCampo(nome) && vazio(nome)) : [];
    const [quaisDeles = []] = [
      vazios,
      ...(pede ? [calculados, digitados] : [digitados, calculados]),
    ].filter((lista) => lista.length > 0);
    // In page order, so the section, the title and the click all start at the same one.
    const alvos = marcar(quaisDeles).atributos;
    // With an empty field beside it, one that has a value is not what is missing.
    const calar = (nome: string): boolean => vazios.length > 0 && diretos.includes(nome);
    // What the row says nothing of is in its title.
    const outros = [
      ...falados.filter((nome) => !alvos.includes(nome) && !calar(nome)).map(tituloDe),
      ...semDono,
    ];

    const [primeiro] = alvos;
    const aprovar = tem('QUALIFICATION_REQUIRED');
    let calculo = primeiro === undefined ? null : calculoDoAtributoAmazon(primeiro);
    if (primeiro === undefined && !aprovar) {
      if (tem(...DAS_FOTOS)) calculo = C.foto;
      else if (tem(...CATEGORIAS_ISSUE_PRECO_AMAZON)) calculo = C.preco;
    }

    /** Where a click leads, and the title of a row with no name in it. */
    const onde = (): readonly [DestinoProblemaFichaAmazon, string] => {
      const doCabecalho = primeiro === undefined ? null : doParentesco(primeiro);
      if (doCabecalho) return [{ tipo: 'cabecalho', campo: doCabecalho.campo }, ''];
      if (calculo !== null) {
        const dono = donoDe(calculo);
        const produtoIds = dono === produtoId ? [] : [dono];
        return [{ tipo: 'produto', calculo, produtoIds }, calculo === C.foto ? 'Fotos' : 'Preço'];
      }
      if (aprovar) return [{ tipo: 'seller-central' }, 'Seller Central'];
      if (alvos.length > 0) {
        const lugares = alvos.map((atributo) => [atributo]);
        return [{ tipo: 'campo', lugares, preencher: vazios.length > 0 }, ''];
      }
      if (tem(...DO_ANUNCIO)) return [{ tipo: 'anuncio' }, 'Anúncio'];
      return [{ tipo: 'nao-localizado' }, 'Não localizado'];
    };

    const semAlvo =
      // A field that is gone, or what only the category says.
      (nomes.length > 0 && nomes.every(mudou)) || (calculo !== null && doMesmoCalculo(calculo));
    const comAlvo = pede ? restam.length === 0 : nomeados.every(mudou);
    const superado = primeiro === undefined ? semAlvo : comAlvo;
    const soAprovar = aprovar && calculo === null;

    const quais = emLista(alvos.map(tituloDe));
    const comoCorrigir = (): string | null => {
      if (superado) return 'Esta resposta da Amazon é anterior à última mudança. Valide de novo.';
      if (calculo !== null) {
        const textos = (alvos.length > 0 ? alvos : ['']).map((atributo) =>
          textoDoCalculo(calculoDoAtributoAmazon(atributo) ?? calculo, atributo),
        );
        return [...new Set(textos)].join(' ');
      }
      if (soAprovar) return 'Peça a aprovação no Seller Central.';
      if (vazios.length > 0) return `Preencha ${quais}.`;
      if (alvos.length > 0 && !alvos.some(temCampo)) {
        const oQue =
          alvos.length > 1 ? 'campos que ela não descreve' : 'um campo que ela não descreve';
        return alvos.some(guardado)
          ? 'O valor guardado não será enviado. Descarte-o.'
          : `A Amazon fala de ${oQue}: ${quais}. Veja a resposta dela.`;
      }
      if (quais !== '' && pede) return `A Amazon pede mais em ${quais}. Confira cada parte.`;
      if (quais !== '' && tem('INVALID_ATTRIBUTE')) return `Confira o valor de ${quais}.`;
      if (tem('DUPLICATE')) return DUPLICADO;
      if (quais !== '') return `Confira ${quais}.`;
      const calada = mensagem === null && codigo === null;
      return calada ? 'A Amazon apontou um problema sem dizer qual. Valide de novo.' : null;
    };

    const [destino, titulo] = onde();
    // A computed one the type does not have has no place of its own on the page.
    const naPagina = (nome: string): boolean =>
      projecao === null || atributos.has(nome) || calculoDoAtributoAmazon(nome) === null;
    // Only a row whose marks say all of it can go into another one.
    const dizTudo = outros.length === 0 && alvos.every(naPagina) && !soAprovar;
    return novoProblemaAmazon({
      chaves: [chave],
      tipo: pede && dizTudo ? T.amazonFalta : T.amazon,
      nivel,
      falta: vazios.length > 0 && !soAprovar,
      superado,
      titulo: [...new Set([...alvos.map(tituloDe), ...outros])].join(', ') || titulo,
      comoCorrigir: comoCorrigir(),
      destino,
      marca: marcar(alvos.filter(naPagina)),
      // Something missing and something wrong are two things to do, also with one text.
      mesma: [
        ...[codigo ?? '', mensagem ?? '', destino.tipo, calculo ?? '', String(pede)],
        ...[...nomes].sort(),
      ],
      amazon: [{ mensagem, codigo, nivel }],
    });
  });
}
