/**
 * The body an Enviar sends over a product already in the store (master plan step 11): the store's own
 * detail repeated, with the fields the ERP owns laid over it. Pure.
 *
 * The ERP owns the name, the measures and the brand of every member, and the description, the
 * categories and both flags of the main product. A value the ERP leaves EMPTY never erases the
 * store's: the store's stays, and the field is listed for the card when the store holds something.
 * Everything else — the SKU, `ativo`, the slug, the codes, the video, the parent, the grades and the
 * options — is repeated as the store holds it; the photos are left out of the body.
 *
 * The fence is the write engine's own (`recusasDoCorpoLi`, with `ativo` fixed): a store value the body
 * cannot carry, a fixed field the body would change, or a body the package refuses is `sem-copia`.
 */
import {
  LiConfigError,
  type ProdutoCompletoDetalheLi,
  type ProdutoFilhoAlteradoLi,
  type ProdutoPaiAlteradoLi,
} from '@delfrance/integrations-loja-integrada';
import {
  CAMPO_PRODUTO_LI,
  type CampoProdutoLi,
  type DescricaoCompostaLi,
  type FichaAnuncioLi,
  type MedidasLi,
  type OpcaoDoRecursoLi,
  TIPO_PRODUTO_LI,
  type ValoresProdutoLi,
  campoProdutoLiSchema,
  chaveDeOpcoesLi,
  nomeParaALojaLi,
  valoresDoErpLi,
} from '@delfrance/schemas';

import { recusasDoCorpoLi, valoresDoProdutoLi } from '../core/corpoAnuncioLi';
import { lerCopiaDoFilhoLi, lerCopiaDoPaiLi } from './ecoAnuncio';

/** What the card learns from one member's body. */
export interface NotasDaEdicaoLi {
  /** Fields the ERP left empty while the store holds a value: the store's stays. */
  readonly vazioNoErp: readonly CampoProdutoLi[];
  /** The ERP name is the store's longer name cut at the limit: the store's stays. */
  readonly nomeCortado: boolean;
  /** The size chart could not be read: the store's description stays. */
  readonly tabelaNaoEncontrada: boolean;
  /** The store's options are not the ERP variation's: the store's stay. */
  readonly opcoesDiferentes: boolean;
}

export type EdicaoDoMembroLi<P> =
  | {
      readonly kind: 'corpo';
      readonly produto: P;
      /** The description this body brings, `null` when it repeats the store's. */
      readonly descricao: string | null;
      readonly notas: NotasDaEdicaoLi;
    }
  | { readonly kind: 'sem-copia'; readonly campo: string };

/** What the ERP wants for any member. `marcaId`: the card's brand. */
export interface ErpDoMembroLi {
  readonly nome: string;
  readonly medidas: MedidasLi;
  readonly marcaId: number | null;
}

export interface ErpDoPaiLi extends ErpDoMembroLi {
  readonly ficha: FichaAnuncioLi;
  readonly descricao: DescricaoCompostaLi;
}

export interface ErpDoFilhoLi extends ErpDoMembroLi {
  /** The ERP variation's store options, `null` when they do not resolve. */
  readonly opcoes: readonly OpcaoDoRecursoLi[] | null;
}

/** The store's values the ERP may replace on any member. */
interface CopiaSobrepostaLi {
  readonly nome: string;
  readonly peso: number | null;
  readonly altura: number | null;
  readonly largura: number | null;
  readonly profundidade: number | null;
  readonly marca: number | null;
}

/** The ERP's wanted values over `copia`, each empty one replaced by the store's. */
function sobrepor(
  d: ProdutoCompletoDetalheLi,
  copia: CopiaSobrepostaLi,
  desejado: ValoresProdutoLi,
  erp: ErpDoMembroLi,
) {
  const naLoja = valoresDoProdutoLi(d);
  const vazios = new Set<CampoProdutoLi>();
  function escolher<T>(campo: CampoProdutoLi, nosso: T, daLoja: T): T {
    if (desejado[campo] !== undefined) return nosso;
    if (naLoja[campo] !== undefined && naLoja[campo] !== null) vazios.add(campo);
    return daLoja;
  }
  const nome =
    desejado.nome === undefined
      ? { nome: escolher(CAMPO_PRODUTO_LI.nome, erp.nome, copia.nome), cortadoNoErp: false }
      : nomeParaALojaLi(erp.nome, d.nome);
  const { medidas } = erp;
  return {
    escolher,
    vazios,
    nome,
    peso: escolher(CAMPO_PRODUTO_LI.peso, medidas.peso, copia.peso),
    altura: escolher(CAMPO_PRODUTO_LI.altura, medidas.altura, copia.altura),
    largura: escolher(CAMPO_PRODUTO_LI.largura, medidas.largura, copia.largura),
    profundidade: escolher(CAMPO_PRODUTO_LI.profundidade, medidas.profundidade, copia.profundidade),
    marcaId: escolher(CAMPO_PRODUTO_LI.marca, erp.marcaId, copia.marca),
  };
}

const emOrdem = (campos: ReadonlySet<CampoProdutoLi>) =>
  campoProdutoLiSchema.options.filter((c) => campos.has(c));

/** The engine's fence over a built body. */
function cercado<P extends ProdutoPaiAlteradoLi | ProdutoFilhoAlteradoLi>(
  d: ProdutoCompletoDetalheLi,
  idLi: number,
  produto: P,
  resto: Omit<Extract<EdicaoDoMembroLi<P>, { kind: 'corpo' }>, 'kind' | 'produto'>,
): EdicaoDoMembroLi<P> {
  try {
    const recusa = recusasDoCorpoLi(d, idLi, produto, { mudaAtivo: false })[0];
    if (recusa !== undefined) return { kind: 'sem-copia', campo: recusa.campo };
  } catch (err) {
    if (err instanceof LiConfigError) return { kind: 'sem-copia', campo: 'corpo' };
    throw err;
  }
  return { kind: 'corpo', produto, ...resto };
}

/** The main product's edit body over `detalhe` (store product `idLi`). */
export function edicaoErpDoPaiLi(
  detalhe: ProdutoCompletoDetalheLi,
  idLi: number,
  erp: ErpDoPaiLi,
): EdicaoDoMembroLi<ProdutoPaiAlteradoLi> {
  const lida = lerCopiaDoPaiLi(detalhe);
  if (lida.kind === 'sem-copia') return lida;
  if (typeof detalhe.ativo !== 'boolean') return { kind: 'sem-copia', campo: 'ativo' };
  const c = lida.copia;
  const { ficha } = erp;
  const desejado = valoresDoErpLi({
    nome: erp.nome,
    medidas: erp.medidas,
    marcaId: erp.marcaId,
    categoriaIds: ficha.categorias,
    destaque: ficha.destaque,
    usado: ficha.usado,
  });
  const s = sobrepor(detalhe, c, desejado, erp);
  const composta = erp.descricao;
  const descricao = composta.tipo === 'texto' ? composta.html : null;
  const descricaoCompleta =
    descricao ??
    (composta.tipo === 'sem-texto'
      ? s.escolher(CAMPO_PRODUTO_LI.descricao, null, c.descricao_completa)
      : c.descricao_completa);
  const produto: ProdutoPaiAlteradoLi = {
    tipo: TIPO_PRODUTO_LI.atributo,
    sku: c.sku,
    nome: s.nome.nome,
    apelido: c.apelido,
    mpn: c.mpn,
    ncm: c.ncm,
    ativo: detalhe.ativo,
    peso: s.peso,
    altura: s.altura,
    largura: s.largura,
    profundidade: s.profundidade,
    marcaId: s.marcaId,
    descricaoCompleta,
    destaque: s.escolher(CAMPO_PRODUTO_LI.destaque, ficha.destaque, c.destaque) ?? false,
    usado: s.escolher(CAMPO_PRODUTO_LI.usado, ficha.usado, c.usado) ?? false,
    gradeIds: c.grades,
    categoriaIds: s.escolher(CAMPO_PRODUTO_LI.categorias, ficha.categorias, c.categorias) ?? [],
    ...(c.gtin === null ? {} : { gtin: c.gtin }),
    ...(c.url_video_youtube === null ? {} : { urlVideoYoutube: c.url_video_youtube }),
  };
  return cercado(detalhe, idLi, produto, {
    descricao,
    notas: {
      vazioNoErp: emOrdem(s.vazios),
      nomeCortado: s.nome.cortadoNoErp,
      tabelaNaoEncontrada: composta.tipo === 'tabela-nao-encontrada',
      opcoesDiferentes: false,
    },
  });
}

/** A variation's edit body over `detalhe` (store product `idLi`). */
export function edicaoErpDoFilhoLi(
  detalhe: ProdutoCompletoDetalheLi,
  idLi: number,
  erp: ErpDoFilhoLi,
): EdicaoDoMembroLi<ProdutoFilhoAlteradoLi> {
  const lida = lerCopiaDoFilhoLi(detalhe);
  if (lida.kind === 'sem-copia') return lida;
  if (typeof detalhe.ativo !== 'boolean') return { kind: 'sem-copia', campo: 'ativo' };
  const c = lida.copia;
  const desejado = valoresDoErpLi({ nome: erp.nome, medidas: erp.medidas, marcaId: erp.marcaId });
  const s = sobrepor(detalhe, c, desejado, erp);
  const produto: ProdutoFilhoAlteradoLi = {
    tipo: TIPO_PRODUTO_LI.atributoOpcao,
    sku: c.sku,
    nome: s.nome.nome,
    apelido: c.apelido,
    mpn: c.mpn,
    ncm: c.ncm,
    ativo: detalhe.ativo,
    peso: s.peso,
    altura: s.altura,
    largura: s.largura,
    profundidade: s.profundidade,
    marcaId: s.marcaId,
    paiId: c.pai,
    opcoes: c.variacoes,
    ...(c.descricao_completa === null ? {} : { descricaoCompleta: c.descricao_completa }),
    ...(c.gtin === null ? {} : { gtin: c.gtin }),
    ...(c.url_video_youtube === null ? {} : { urlVideoYoutube: c.url_video_youtube }),
  };
  const opcoesDiferentes =
    erp.opcoes === null || chaveDeOpcoesLi(erp.opcoes) !== chaveDeOpcoesLi(c.variacoes);
  return cercado(detalhe, idLi, produto, {
    descricao: null,
    notas: {
      vazioNoErp: emOrdem(s.vazios),
      nomeCortado: s.nome.cortadoNoErp,
      tabelaNaoEncontrada: false,
      opcoesDiferentes,
    },
  });
}
