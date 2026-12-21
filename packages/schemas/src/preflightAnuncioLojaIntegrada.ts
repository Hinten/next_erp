import { ACAO_ANUNCIO_LI, MAX_VARIACOES_LI, type FichaAnuncioLi } from './anuncioLojaIntegrada';
import { chaveDeOpcoesLi } from './comparacaoProdutoLojaIntegrada';
import {
  comporDescricaoLi,
  descricaoGrandeDemaisLi,
  type TabelaDaDescricaoLi,
} from './descricaoLojaIntegrada';
import {
  ehKitLi,
  medidasDoMembroLi,
  medidasFaltandoLi,
  produtosAMedirLi,
  type MedidasLi,
} from './medidasLojaIntegrada';
import {
  CODIGO_RECUSA_ANUNCIO_LI,
  codigoRecusaAnuncioLiSchema,
  mensagemRecusaAnuncioLi,
  type CodigoRecusaAnuncioLi,
  type ParamsRecusaAnuncioLi,
} from './mensagensAnuncioLojaIntegrada';
import { paiDoProdutoErp, precoAlvoLi } from './precoErpLojaIntegrada';
import {
  vinculoPublicadoLi,
  type VinculoPublicadoLi,
} from './produto/collection/lojaIntegradaLink';
import {
  gruposEmConflitoLi,
  opcoesDoFilhoErpLi,
  opcoesResolvidasLi,
  type GrupoComLinksLi,
  type OpcaoDaVarianteLi,
} from './produto/collection/lojaIntegradaLinkVariacoes';
import type { DimensoesEfetivas } from './produto/pureLogic/dimensoesKit';
import { ehMembroUnicoImplicito } from './produto/pureLogic/familia';
import { propagaPrecoAosFilhos } from './produto/pureLogic/precoCalculo';
import { mesmoSkuLi } from './produtoImportacaoLi';

/**
 * Can this product go to the Loja Integrada store (master plan step 11)? Every problem the ERP can see
 * before a call, all at once, each with its sentence and the produto to open.
 *
 * A NEW member (one the store does not have) needs measures, options, a price and a place for its
 * stock, because it is born without them. A member that is already there is not judged on those, so
 * a product that sells today can always be edited. A pause and a resume look only at the main
 * product's link.
 *
 * One exception, a KIT whose weight and box cannot be computed from its components (#2358: no
 * component with a whole box, a cycle, a chain too deep, a component not read): refused new or not
 * (owner decision 1), naming the produtos to fix, because no box it could send would be its own.
 *
 * Pure and total: facts that need a read (`estoquesAmbiguos`, `outroDono`, `dimensoesKit`) come in
 * as input.
 */

const MAX_SKU_LI = 255;
const R = CODIGO_RECUSA_ANUNCIO_LI;

/** One produto of the family, as a read hands it over. */
export interface MembroDoPreflightLi {
  readonly id: string;
  /** The raw produto document. */
  readonly dados: Readonly<Record<string, unknown>>;
  /** Its raw `produtolojaintegrada` documents, every conta's. */
  readonly links: readonly unknown[];
  /**
   * The produtos that hold two stock records at the conta's depósito: this one, or a component that
   * limits the kit. From the stock plan's own readers.
   */
  readonly estoquesAmbiguos: readonly { readonly produtoId: string; readonly rotulo: string }[];
  /** Another ERP produto linked to the same store id. */
  readonly outroDono: { readonly id: string; readonly nome: string | null } | null;
  /**
   * A kit's weight and box, computed from its components by the Admin loader (#2358). `null` for a
   * member that is no kit, and where no measure is judged (a pause, a resume): a kit with `null`
   * here reads no measure at all, never its stored copy.
   */
  readonly dimensoesKit: DimensoesDoKitLi | null;
}

/** What the read hands over for one kit member. */
export interface DimensoesDoKitLi {
  /** `dimensoesEfetivas` of the member, without `exigirCaixa`: a box it cannot derive is `null`. */
  readonly efetivas: DimensoesEfetivas;
  /**
   * How a sentence names each produto `produtosAMedirLi` names for this kit, by id. One left out is
   * named by its id.
   */
  readonly rotulos: Readonly<Record<string, string>>;
}

export interface ContaDoPreflightLi {
  readonly id: string;
  readonly nome: string | null;
  readonly ativo: boolean;
  readonly tabelaNormalId: string | null;
  readonly tabelaNormalNome: string | null;
  readonly tabelaPromocionalId: string | null;
  readonly tabelaPromocionalNome: string | null;
  readonly temDeposito: boolean;
}

export interface GrupoDoPreflightLi extends GrupoComLinksLi {
  readonly nome: string;
  /** By variante id. */
  readonly nomesDasVariantes: Readonly<Record<string, string>>;
}

/** The routes may not read the credential: they pass `nao-lida`, and the job's first task judges it. */
export type CredencialDoPreflightLi = 'ok' | 'invalida' | 'nao-lida';

export interface EntradaEnviarLi {
  readonly conta: ContaDoPreflightLi | null;
  readonly credencial: CredencialDoPreflightLi;
  /** `null`: no such produto. */
  readonly raiz: MembroDoPreflightLi | null;
  /**
   * The produtos whose `paiId` is the root, in `ordem`. The root itself, when it names itself as
   * parent, is left out.
   */
  readonly filhos: readonly MembroDoPreflightLi[];
  /** EVERY grupo: one grade linked in two of them is a conflict. */
  readonly grupos: readonly GrupoDoPreflightLi[];
  readonly ficha: FichaAnuncioLi;
  readonly descricaoErp: string | null;
  readonly tabela: TabelaDaDescricaoLi;
  readonly fluxosAbertos: { readonly preco: boolean; readonly estoque: boolean };
  /** Nothing will be created: a dry run, or a family outside the test list. */
  readonly simulacao: boolean;
}

/**
 * One problem. `produtoId` is the produto to open: the member, the root for a price it dictates, the
 * component for its stock record. `null` for a fact of the conta or of a grupo.
 */
export type RecusaAnuncioLi<C extends CodigoRecusaAnuncioLi = CodigoRecusaAnuncioLi> = {
  [X in C]: {
    readonly codigo: X;
    readonly produtoId: string | null;
    readonly params: ParamsRecusaAnuncioLi[X];
    readonly mensagem: string;
  };
}[C];

/** What the pre-flight read of one member. */
export interface MembroJulgadoLi {
  readonly produtoId: string;
  readonly vinculo: VinculoPublicadoLi;
  /** Empty for the main product. */
  readonly opcoes: readonly OpcaoDaVarianteLi[];
}

export interface ResultadoPreflightLi {
  readonly recusas: readonly RecusaAnuncioLi[];
  /** The main product first, then the children in order. Empty when it stopped early. */
  readonly membros: readonly MembroJulgadoLi[];
}

function recusa<C extends CodigoRecusaAnuncioLi>(
  codigo: C,
  produtoId: string | null,
  params: ParamsRecusaAnuncioLi[C],
): RecusaAnuncioLi<C> {
  return { codigo, produtoId, params, mensagem: mensagemRecusaAnuncioLi(codigo, params) };
}

/** In the enum's order (the order of one code is the caller's), each problem once. */
function emOrdem(recusas: readonly RecusaAnuncioLi[]): RecusaAnuncioLi[] {
  const unicas = new Map<string, RecusaAnuncioLi>();
  for (const r of recusas) {
    const chave = JSON.stringify([r.codigo, r.produtoId, r.mensagem]);
    if (!unicas.has(chave)) unicas.set(chave, r);
  }
  const ordem = codigoRecusaAnuncioLiSchema.options;
  return [...unicas.values()].sort((a, b) => ordem.indexOf(a.codigo) - ordem.indexOf(b.codigo));
}

/* -------------------------------------------------------------------------- */
/*                               Raw readers, names                            */
/* -------------------------------------------------------------------------- */

const emBranco = (texto: string | null | undefined) => (texto ?? '').trim() === '';

function campo(membro: Pick<MembroDoPreflightLi, 'dados'>, nome: string): unknown {
  return Object.hasOwn(membro.dados, nome) ? membro.dados[nome] : null;
}

function texto(membro: Pick<MembroDoPreflightLi, 'dados'>, nome: string): string {
  const v = campo(membro, nome);
  return typeof v === 'string' ? v : '';
}

/**
 * A stored list of refs. What is no text stays in the list as `''`, a ref that names nothing: dropped,
 * a child would go to the store with one option less.
 */
function refs(membro: Pick<MembroDoPreflightLi, 'dados'>, nome: string): string[] {
  const v = campo(membro, nome) ?? [];
  const lista: readonly unknown[] = Array.isArray(v) ? v : [v];
  return lista.map((ref) => (typeof ref === 'string' ? ref : ''));
}

/**
 * How a sentence names an ERP produto: its SKU, else its name, else its id (a blank text names
 * nothing). Equal: a `sku` and the same `sku` with another `nome`. Distinct: a blank `sku` falls to
 * the `nome`, and both blank to the id.
 */
export function rotuloDoProdutoErpLi(p: Pick<MembroDoPreflightLi, 'id' | 'dados'>): string {
  const nomes = [texto(p, 'sku'), texto(p, 'nome')];
  return nomes.find((n) => !emBranco(n)) ?? p.id;
}

const rotulo = rotuloDoProdutoErpLi;

/** A variation's options as every check reads them: its `variacoesUid` against `grupos`. */
export function opcoesDoMembroErpLi(
  contaId: string,
  membro: Pick<MembroDoPreflightLi, 'dados'>,
  grupos: readonly GrupoComLinksLi[],
): OpcaoDaVarianteLi[] {
  return opcoesDoFilhoErpLi({ contaId, variacoesUid: refs(membro, 'variacoesUid'), grupos });
}

/** `nome`, or the id when it has none. */
const nomeOu = (nome: string | null | undefined, id: string) =>
  emBranco(nome) ? id : (nome ?? id);

/* -------------------------------------------------------------------------- */
/*                                  One member                                 */
/* -------------------------------------------------------------------------- */

interface ContextoDoMembro {
  readonly conta: ContaDoPreflightLi;
  readonly raiz: MembroDoPreflightLi;
  readonly membro: MembroDoPreflightLi;
  readonly grupos: readonly GrupoDoPreflightLi[];
}

/** The link rules of one member. A child is not compared with a main product whose link is bad. */
function recusasDoVinculo(
  e: Omit<ContextoDoMembro, 'grupos'>,
  vinculo: VinculoPublicadoLi,
): RecusaAnuncioLi[] {
  const { membro } = e;
  const raiz = membro.id === e.raiz.id;
  const quem = { rotulo: rotulo(membro), raiz };
  const conta = nomeOu(e.conta.nome, e.conta.id);
  if (vinculo.tipo === 'dois-ids') {
    return [recusa(R.doisVinculos, membro.id, { ...quem, conta, ids: vinculo.ids })];
  }
  if (vinculo.tipo === 'id-ilegivel') {
    return [recusa(R.vinculoIlegivel, membro.id, { ...quem, conta })];
  }
  if (vinculo.tipo === 'novo') return [];

  const recusas: RecusaAnuncioLi[] = [];
  const doPai = raiz ? vinculo : vinculoPublicadoLi(e.conta.id, e.raiz.links);
  const paiBom = doPai.tipo === 'novo' || (doPai.tipo === 'vinculado' && doPai.pais.length === 0);
  const quebrada = raiz
    ? !paiBom
    : paiBom &&
      (doPai.tipo === 'novo' ||
        vinculo.pais.length !== 1 ||
        vinculo.pais[0] !== String(doPai.idLi));
  if (quebrada) {
    const caso = raiz ? 'raiz' : 'variacao';
    recusas.push(recusa(R.familiaQuebrada, membro.id, { caso, rotulo: quem.rotulo }));
  }
  if (membro.outroDono !== null) {
    recusas.push(
      recusa(R.idDeOutroProduto, membro.id, {
        rotulo: quem.rotulo,
        id: vinculo.idLi,
        nome: nomeOu(membro.outroDono.nome, membro.outroDono.id),
      }),
    );
  }
  return recusas;
}

/** A new child's price, judged by the function that prices the send. */
function recusasDoPreco(e: ContextoDoMembro): RecusaAnuncioLi[] {
  const { conta, raiz, membro } = e;
  if (emBranco(conta.tabelaNormalId)) return [];
  const alvo = (tabelaPromocionalId: string | null) =>
    precoAlvoLi({
      produto: membro,
      pai: raiz.dados,
      tabelaNormalId: conta.tabelaNormalId,
      tabelaPromocionalId,
    });
  const preco = alvo(conta.tabelaPromocionalId);
  if (preco.tipo === 'enviar') return [];
  // Without the promotional table it would go: that one holds the bad price.
  const promocional = alvo(null).tipo === 'enviar';
  const tabela = promocional
    ? nomeOu(conta.tabelaPromocionalNome, conta.tabelaPromocionalId ?? '')
    : nomeOu(conta.tabelaNormalNome, conta.tabelaNormalId ?? '');
  const dono = propagaPrecoAosFilhos(campo(raiz, 'propagatePriceToChildren')) ? raiz : membro;
  return [recusa(R.semPreco, dono.id, { rotulo: rotulo(dono), tabela, promocional })];
}

/** A new child's options. The conflicts between links are the caller's, over all its new children. */
function recusasDasOpcoes(
  e: ContextoDoMembro,
  opcoes: readonly OpcaoDaVarianteLi[],
): RecusaAnuncioLi[] {
  const quem = { rotulo: rotulo(e.membro) };
  if (opcoes.length === 0) return [recusa(R.semOpcoes, e.membro.id, quem)];
  const recusas: RecusaAnuncioLi[] = [];
  for (const o of opcoes) {
    if (o.tipo === 'variante-inexistente') {
      recusas.push(recusa(R.varianteInexistente, e.membro.id, quem));
    }
    const grupo = e.grupos.find((g) => g.id === o.grupoId);
    if (o.tipo === 'sem-opcao' && grupo !== undefined) {
      const { nomesDasVariantes: nomes } = grupo;
      recusas.push(
        recusa(R.varianteSemOpcao, null, {
          grupo: nomeOu(grupo.nome, grupo.id),
          variante: nomeOu(
            Object.hasOwn(nomes, o.varianteId) ? nomes[o.varianteId] : null,
            o.varianteId,
          ),
          conta: nomeOu(e.conta.nome, e.conta.id),
        }),
      );
    }
  }
  return recusas;
}

/** The measures the send would take for this member: a kit's computed ones, never its stored. */
function medidasDoMembroPreflightLi(e: ContextoDoMembro): MedidasLi {
  const { raiz, membro } = e;
  const filho = membro.id !== raiz.id;
  return medidasDoMembroLi(membro.dados, filho ? raiz.dados : null, {
    proprias: membro.dimensoesKit?.efetivas ?? null,
    doPai: filho ? (raiz.dimensoesKit?.efetivas ?? null) : null,
  });
}

/**
 * A kit's measures are its components' (#2358), so its refusal names them: each produto to fix, the
 * one to open. New or already in the store alike (owner decision 1: a kit whose box cannot be
 * computed is refused, an edit too — the store's own box would ride along with a weight it does not
 * belong to):
 *
 *  - short of a box (`kit-sem-caixa`): each direct component, to measure;
 *  - not computable at all (`kit-nao-calculavel`: a cycle, a chain too deep, a produto not read):
 *    each produto of the chain, with what to fix. Never "fill in the kit's measures": nothing reads
 *    them.
 */
function recusasDoKit(e: ContextoDoMembro): RecusaAnuncioLi[] {
  const { membro } = e;
  const calculadas = membro.dimensoesKit?.efetivas ?? null;
  const ids = produtosAMedirLi(membro.dados, calculadas);
  if (ids.length === 0 || calculadas === null) return [];
  const rotulos = membro.dimensoesKit?.rotulos ?? {};
  const nome = (id: string) => (Object.hasOwn(rotulos, id) ? (rotulos[id] ?? id) : id);
  if (calculadas.origem !== 'recusado' || calculadas.motivo === 'semCaixa') {
    return ids.map((id) => recusa(R.kitSemCaixa, id, { rotulo: nome(id) }));
  }
  const { motivo } = calculadas;
  const cadeia = motivo === 'naoCarregado' ? [] : calculadas.ids.map(nome);
  return ids.map((id) => recusa(R.kitNaoCalculavel, id, { rotulo: nome(id), motivo, cadeia }));
}

/** Every rule that looks at one member. The one copy, for the click and for each later task. */
function julgarMembro(
  e: ContextoDoMembro,
): MembroJulgadoLi & { readonly recusas: readonly RecusaAnuncioLi[] } {
  const { conta, raiz, membro, grupos } = e;
  const filho = membro.id !== raiz.id;
  const vinculo = vinculoPublicadoLi(conta.id, membro.links);
  const opcoes = filho ? opcoesDoMembroErpLi(conta.id, membro, grupos) : [];
  const recusas = recusasDoVinculo(e, vinculo);
  const quem = { rotulo: rotulo(membro) };

  const sku = texto(membro, 'sku');
  if (emBranco(texto(membro, 'nome'))) recusas.push(recusa(R.nomeVazio, membro.id, quem));
  if (emBranco(sku)) recusas.push(recusa(R.skuVazio, membro.id, quem));
  else if (sku !== sku.trim() || sku.length > MAX_SKU_LI) {
    recusas.push(recusa(R.skuInvalido, membro.id, { sku }));
  }

  recusas.push(...recusasDoKit(e));
  if (vinculo.tipo === 'novo') {
    const campos = medidasFaltandoLi(medidasDoMembroPreflightLi(e));
    const doKit = produtosAMedirLi(membro.dados, membro.dimensoesKit?.efetivas ?? null);
    // A kit's missing measure is its components', named by `recusasDoKit`.
    if (campos.length > 0 && doKit.length === 0) {
      recusas.push(recusa(R.medidaFaltando, membro.id, { ...quem, campos }));
    }

    const nomeDaConta = { conta: nomeOu(conta.nome, conta.id) };
    if (emBranco(conta.tabelaNormalId)) recusas.push(recusa(R.semTabelaPreco, null, nomeDaConta));
    if (!conta.temDeposito) recusas.push(recusa(R.semDeposito, null, nomeDaConta));
    if (filho) {
      recusas.push(...recusasDasOpcoes(e, opcoes), ...recusasDoPreco(e));
      for (const { produtoId, rotulo: dono } of membro.estoquesAmbiguos) {
        recusas.push(recusa(R.estoqueAmbiguo, produtoId, { rotulo: dono }));
      }
    }
  }
  return { produtoId: membro.id, vinculo, opcoes, recusas };
}

function recusasDosConflitos(
  conta: ContaDoPreflightLi,
  grupos: readonly GrupoDoPreflightLi[],
  opcoes: readonly OpcaoDaVarianteLi[],
): RecusaAnuncioLi[] {
  return gruposEmConflitoLi({ contaId: conta.id, grupos, opcoes }).map((ids) =>
    recusa(R.vinculosEmConflito, null, {
      grupos: ids.map((id) => nomeOu(grupos.find((g) => g.id === id)?.nome, id)),
      conta: nomeOu(conta.nome, conta.id),
    }),
  );
}

/**
 * The same member, looked at again by a later task of the job. `grupos`: the ones its `variacoesUid`
 * name, or none once it is in the store. The rules over the whole family were the first task's.
 */
export function recusasDoMembroAnuncioLi(e: ContextoDoMembro): readonly RecusaAnuncioLi[] {
  const { vinculo, opcoes, recusas } = julgarMembro(e);
  return emOrdem([
    ...recusas,
    ...(vinculo.tipo === 'novo' ? recusasDosConflitos(e.conta, e.grupos, opcoes) : []),
  ]);
}

/* -------------------------------------------------------------------------- */
/*                                  The family                                 */
/* -------------------------------------------------------------------------- */

/** The four problems that hide every other one. */
function recusasDeEntrada(e: {
  readonly conta: ContaDoPreflightLi | null;
  readonly credencial: CredencialDoPreflightLi;
  readonly raiz: MembroDoPreflightLi | null;
}): RecusaAnuncioLi[] {
  const { conta, raiz } = e;
  const recusas: RecusaAnuncioLi[] = [];
  if (conta?.ativo !== true) recusas.push(recusa(R.contaInativa, null, {}));
  if (conta !== null && e.credencial === 'invalida') {
    recusas.push(recusa(R.credencial, null, { conta: nomeOu(conta.nome, conta.id) }));
  }
  if (raiz === null) recusas.push(recusa(R.produtoAusente, null, {}));
  else if (paiDoProdutoErp(raiz.dados, raiz.id) !== null) {
    recusas.push(recusa(R.naoERaiz, raiz.id, {}));
  }
  return recusas;
}

/**
 * No child, or only the ERP's own copy of the main product, read as the product screen reads it. In
 * the store already, that copy is a variation like any other.
 */
function ehProdutoSemVariacoes(
  contaId: string,
  raiz: MembroDoPreflightLi,
  filhos: readonly MembroDoPreflightLi[],
): boolean {
  const [filho, outro] = filhos;
  if (filho === undefined) return true;
  if (outro !== undefined || vinculoPublicadoLi(contaId, filho.links).tipo !== 'novo') return false;
  const ordem = campo(filho, 'ordem');
  const identidade = (m: MembroDoPreflightLi) => ({
    id: m.id,
    nome: texto(m, 'nome'),
    sku: texto(m, 'sku'),
    variacoesUid: refs(m, 'variacoesUid'),
    grupoDeVariacoesUid: refs(m, 'grupoDeVariacoesUid'),
  });
  return ehMembroUnicoImplicito(
    { ...identidade(raiz), paiId: null, filhoUnicoId: filho.id },
    { ...identidade(filho), paiId: raiz.id, ordem: typeof ordem === 'number' ? ordem : null },
    1,
  );
}

/** One SKU, one product, the main product's included. Told once per SKU, on the second that has it. */
function recusasDeSkuRepetido(membros: readonly MembroDoPreflightLi[]): RecusaAnuncioLi[] {
  return membros.flatMap((membro, i) => {
    const sku = texto(membro, 'sku');
    const antes = membros.slice(0, i).filter((m) => mesmoSkuLi(texto(m, 'sku'), sku));
    return antes.length === 1 && !emBranco(sku) ? [recusa(R.skuRepetido, membro.id, { sku })] : [];
  });
}

interface FilhoResolvido {
  readonly membro: MembroDoPreflightLi;
  readonly novo: boolean;
  readonly chave: string | null;
  /** Its grades in ascending order. */
  readonly grades: readonly number[];
}

/**
 * What the store asks of a family: no two variations with the same options, and the same grades in
 * all of them. Only a new child is refused: for its options, against the one that stays (a linked one
 * when there is any, else the first); for its grades, against the ones most children have (the linked
 * ones when there is any). A tie goes to the first.
 */
function recusasEntreFilhos(filhos: readonly FilhoResolvido[]): RecusaAnuncioLi[] {
  const queFica = (lista: readonly FilhoResolvido[]) => lista.find((f) => !f.novo) ?? lista[0];
  // A grade twice in one variation never matches: the model has each of its grades once.
  const semRepetir = filhos.filter((f) => new Set(f.grades).size === f.grades.length);
  const ligados = semRepetir.filter((f) => !f.novo);
  const candidatos = (ligados.length > 0 ? ligados : semRepetir).map((f) => f.grades.join());
  const quantos = (grades: string) => candidatos.filter((c) => c === grades).length;
  const modelo = candidatos.reduce<string | null>(
    (melhor, c) => (melhor === null || quantos(c) > quantos(melhor) ? c : melhor),
    null,
  );
  return filhos
    .filter((f) => f.novo)
    .flatMap((f) => {
      const recusas: RecusaAnuncioLi[] = [];
      const igual = queFica(filhos.filter((outro) => outro.chave === f.chave));
      if (igual !== undefined && igual !== f) {
        const rotulos = { rotulo1: rotulo(igual.membro), rotulo2: rotulo(f.membro) };
        recusas.push(recusa(R.opcoesRepetidas, f.membro.id, rotulos));
      }
      if (f.grades.join() !== modelo) {
        recusas.push(recusa(R.gruposDiferentes, f.membro.id, { rotulo: rotulo(f.membro) }));
      }
      return recusas;
    });
}

/**
 * An Enviar. Every problem comes back together, in the order of the enum: the main product first,
 * then the children. The first four codes hide the rest.
 */
export function preflightEnviarLi(e: EntradaEnviarLi): ResultadoPreflightLi {
  const { conta, raiz, grupos } = e;
  const deEntrada = recusasDeEntrada(e);
  if (deEntrada.length > 0 || conta === null || raiz === null) {
    return { recusas: deEntrada, membros: [] };
  }
  const filhos = e.filhos.filter((f) => f.id !== raiz.id);

  const recusas: RecusaAnuncioLi[] = [];
  const semVariacoes = ehProdutoSemVariacoes(conta.id, raiz, filhos);
  if (semVariacoes) recusas.push(recusa(R.semVariacoes, raiz.id, {}));
  if (filhos.length > MAX_VARIACOES_LI) {
    recusas.push(recusa(R.variacoesDemais, raiz.id, { n: filhos.length }));
  }

  // The ERP's own copy of a product without variations is nothing a person edits.
  const familia = [raiz, ...(semVariacoes ? [] : filhos)];
  const julgados = familia.map((membro) => ({
    membro,
    ...julgarMembro({ conta, raiz, membro, grupos }),
  }));
  const novos = julgados.filter((j) => j.vinculo.tipo === 'novo');
  const raizNova = novos.some((j) => j.membro === raiz);
  // When no linked variation matches the main product, one line for the family is enough, and its
  // way out is another one.
  const ligados = julgados.filter((j) => j.membro !== raiz && j.vinculo.tipo === 'vinculado');
  const nenhumCombina =
    ligados.length > 0 &&
    ligados.every((j) => j.recusas.some((r) => r.codigo === R.familiaQuebrada));
  if (nenhumCombina) recusas.push(recusa(R.familiaQuebrada, raiz.id, { caso: 'todas' }));
  for (const j of julgados) {
    recusas.push(
      ...j.recusas.filter((r) => {
        if (j.membro === raiz) return true;
        // A measure a child lacks, the main product lacks too. While that one is refused for it, one
        // line is enough. Not a kit's: a kit takes no measure from the main product, so that one's
        // line never covers it.
        if (r.codigo === R.medidaFaltando) return !raizNova || ehKitLi(j.membro.dados);
        return r.codigo !== R.familiaQuebrada || !nenhumCombina;
      }),
    );
  }

  recusas.push(
    ...recusasDeSkuRepetido(familia),
    ...recusasDosConflitos(
      conta,
      grupos,
      novos.flatMap((j) => j.opcoes),
    ),
    ...recusasEntreFilhos(
      julgados.flatMap(({ membro, vinculo, opcoes }) => {
        const pares = opcoesResolvidasLi(opcoes);
        if (pares === null) return [];
        const grades = pares.map((p) => p.gradeId).sort((a, b) => a - b);
        return [{ membro, novo: vinculo.tipo === 'novo', chave: chaveDeOpcoesLi(pares), grades }];
      }),
    ),
  );

  if (raizNova) {
    if (e.tabela.tipo === 'nao-encontrada') {
      recusas.push(recusa(R.tabelaMedidasAusente, raiz.id, {}));
    }
    if (e.ficha.categorias === null) recusas.push(recusa(R.semCategoria, raiz.id, {}));
    if (e.ficha.marca === null) recusas.push(recusa(R.semMarca, raiz.id, {}));
  }
  const descricao = comporDescricaoLi(
    { propria: e.ficha.descricao, erp: e.descricaoErp, tabela: e.tabela },
    raizNova,
  );
  if (descricao.tipo === 'texto' && descricaoGrandeDemaisLi(descricao.html)) {
    recusas.push(recusa(R.descricaoGrande, raiz.id, {}));
  }
  if (novos.length > 0 && !e.simulacao) {
    const fluxos = (['preco', 'estoque'] as const).filter((f) => !e.fluxosAbertos[f]);
    const novas = raizNova ? [] : novos.map((j) => rotulo(j.membro));
    if (fluxos.length > 0) recusas.push(recusa(R.fluxoFechado, null, { fluxos, novas }));
  }

  return {
    recusas: emOrdem(recusas),
    membros: julgados.map(({ produtoId, vinculo, opcoes }) => ({ produtoId, vinculo, opcoes })),
  };
}

/**
 * A Pausar or a Reativar: only the first four codes and the main product's link. A price, a stock or
 * a measure never keeps a person from taking a product off the store.
 */
export function preflightStatusLi(e: {
  readonly acao: typeof ACAO_ANUNCIO_LI.pausar | typeof ACAO_ANUNCIO_LI.reativar;
  readonly conta: ContaDoPreflightLi | null;
  readonly credencial: CredencialDoPreflightLi;
  readonly raiz: MembroDoPreflightLi | null;
  /** A job runs for this product. */
  readonly emAndamento: boolean;
  /** The first send has not reached its end. */
  readonly primeiraPorTerminar: boolean;
}): readonly RecusaAnuncioLi[] {
  const { conta, raiz } = e;
  const deEntrada = recusasDeEntrada(e);
  if (deEntrada.length > 0 || conta === null || raiz === null) return deEntrada;

  const vinculo = vinculoPublicadoLi(conta.id, raiz.links);
  const recusas = recusasDoVinculo({ conta, raiz, membro: raiz }, vinculo);
  if (vinculo.tipo === 'novo' && !e.emAndamento) {
    recusas.push(recusa(R.naoVinculado, raiz.id, { conta: nomeOu(conta.nome, conta.id) }));
  }
  if (e.acao === ACAO_ANUNCIO_LI.reativar && e.primeiraPorTerminar) {
    recusas.push(recusa(R.envioNaoTerminou, raiz.id, {}));
  }
  return emOrdem(recusas);
}
