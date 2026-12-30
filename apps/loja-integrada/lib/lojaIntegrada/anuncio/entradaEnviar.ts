/**
 * The ERP reads an Enviar decides on (master plan step 11). At its job's `seq` 0: the conta, the
 * root and its variations as pre-flight members, every grupo, the root's description and size
 * chart, and what the price, stock and listing valves allow. At each member's `corpo` task: what that
 * member's edit takes. For the photos: the family's stored photo lists, and how many product photos
 * they hold. Firestore only and never cached: every read here decides a run. No store call, no
 * credential. A fact that cannot be read is thrown, never read as absent.
 *
 * A KIT member's weight and box are computed from its components here, at the task that uses them
 * (#2358, `dimensoesKitLi.ts`), never read from the kit; a kit takes nothing from the family root's
 * values either, and a member that is no kit takes the root's COMPUTED values when the root is a kit.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  grupoDeVariacoesCollection,
  produtoCollection,
  produtoExtraDataCollection,
  tabelaDeMedidasCollection,
} from '@delfrance/data/admin/collections';
import {
  type EntradaEnviarLi,
  type FichaAnuncioLi,
  type GrupoDoPreflightLi,
  MAX_VARIACOES_LI,
  type MembroDoPreflightLi,
  PRODUTO_EXTRA_DATA_DOC_ID,
  type TabelaDaDescricaoLi,
  candidatasDeFotosLi,
  comporDescricaoLi,
  ehKitLi,
  lerRefTabelaDeMedidas,
  medidasDoMembroLi,
  opcoesDoMembroErpLi,
  opcoesResolvidasLi,
  parseFakePath,
  preflightEnviarLi,
  rotuloDoProdutoErpLi,
} from '@delfrance/schemas';

import {
  type AmbienteLi,
  FLUXO_LI,
  MODO_LI,
  type ModoLi,
  decidirFamiliaLi,
  lerValvula,
  valvulaLigadaParaContaLi,
} from '../core/valvulas';
import { lerVinculosDoProdutoLi } from '../estoque/leituraEstoqueErp';
import type { ErpDoFilhoLi, ErpDoPaiLi } from './corpoEdicao';
import { calcularDimensoesDosKitsLi, lerDimensoesDosKitsLi } from './dimensoesKitLi';
import type { EntradaDoPassoLi, InicioDaAcaoLi } from './despachoAnuncio';
import {
  lerContaDoPreflightLi,
  lerProdutoBrutoLi,
  membroDoStatusLi,
  outroDonoLi,
} from './entradaStatus';

type DadosLi = Readonly<Record<string, unknown>>;

export interface OpcoesEntradaEnviarLi {
  readonly contaId: string;
  /** The root: the job's own produto. */
  readonly produtoId: string;
  readonly ficha: FichaAnuncioLi;
  readonly ambiente: AmbienteLi;
  /** The root's link documents, as the dispatch read them. */
  readonly vinculosDaRaiz: readonly unknown[];
}

/**
 * Everything the Enviar pre-flight takes. The tabela names are not read (a refusal names the tabela
 * by its absence only), nor the stock records (no member is created here).
 */
export async function lerEntradaEnviarLi(
  db: Firestore,
  o: OpcoesEntradaEnviarLi,
): Promise<EntradaEnviarLi> {
  const { contaId, produtoId } = o;
  const conta = await lerContaDoPreflightLi(db, contaId);
  const dados = await lerProdutoBrutoLi(db, produtoId);
  const lida =
    dados === null
      ? null
      : await membroDoStatusLi(db, contaId, { id: produtoId, dados }, o.vinculosDaRaiz);
  const lidos = dados === null ? [] : await lerFilhosLi(db, contaId, produtoId);
  // Every kit of the family in ONE loader: a component shared by two members is read once.
  const kits = await lerDimensoesDosKitsLi(db, lida === null ? lidos : [lida, ...lidos]);
  const comKit = (m: MembroDoPreflightLi): MembroDoPreflightLi => ({
    ...m,
    dimensoesKit: kits.get(m.id) ?? null,
  });
  const raiz = lida === null ? null : comKit(lida);
  const filhos = lidos.map(comKit);
  const precoAberto = valvulaLigadaParaContaLi(lerValvula(FLUXO_LI.preco, o.ambiente), contaId);
  const estoqueAberto = valvulaLigadaParaContaLi(lerValvula(FLUXO_LI.estoque, o.ambiente), contaId);
  return {
    conta,
    credencial: 'nao-lida',
    raiz,
    filhos,
    grupos: await lerGruposDoPreflightLi(db),
    ficha: o.ficha,
    descricaoErp: await lerDescricaoErpLi(db, produtoId),
    tabela: dados === null ? { tipo: 'sem-tabela' } : await lerTabelaDaDescricaoLi(db, dados),
    fluxosAbertos: { preco: precoAberto, estoque: estoqueAberto },
    simulacao: modoDoEnviarLi(o.ambiente, contaId, produtoId) !== MODO_LI.on,
  };
}

/** What the listing valve allows this family: anything but `on` is a dry run of the Enviar. */
export function modoDoEnviarLi(ambiente: AmbienteLi, contaId: string, raizId: string): ModoLi {
  return decidirFamiliaLi(lerValvula(FLUXO_LI.anuncio, ambiente), { contaId, familia: raizId })
    .modo;
}

/** The produtos naming the root as parent, in `ordem` (a missing one last), then by id. */
async function lerDocsDosFilhosLi(
  db: Firestore,
  raizId: string,
): Promise<{ readonly id: string; readonly dados: DadosLi }[]> {
  const snap = await produtoCollection
    .ref(db, {})
    .where('paiId', '==', raizId)
    .limit(MAX_VARIACOES_LI + 2)
    .get();
  return snap.docs
    .filter((d) => d.id !== raizId)
    .map((d) => ({ id: d.id, dados: d.data() as DadosLi }))
    .sort((a, b) => ordemDe(a.dados) - ordemDe(b.dados) || (a.id < b.id ? -1 : 1));
}

/** Those variations as pre-flight members, each with its links and its store id's other owner. */
async function lerFilhosLi(
  db: Firestore,
  contaId: string,
  raizId: string,
): Promise<MembroDoPreflightLi[]> {
  const membros: MembroDoPreflightLi[] = [];
  for (const d of await lerDocsDosFilhosLi(db, raizId)) {
    const links = await lerVinculosDoProdutoLi(db, d.id);
    const outroDono = await outroDonoLi(db, contaId, d.id, links);
    membros.push({
      id: d.id,
      dados: d.dados,
      links,
      estoquesAmbiguos: [],
      outroDono,
      dimensoesKit: null,
    });
  }
  return membros;
}

function ordemDe(dados: DadosLi): number {
  const o = dados.ordem;
  return typeof o === 'number' && Number.isInteger(o) ? o : Number.MAX_SAFE_INTEGER;
}

/** Every grupo, with its variants' names. */
async function lerGruposDoPreflightLi(db: Firestore): Promise<GrupoDoPreflightLi[]> {
  const snap = await grupoDeVariacoesCollection.ref(db, {}).get();
  return snap.docs.map((d) => grupoDoPreflightLi(d.id, d.data() as DadosLi));
}

/** One grupo as the pre-flight takes it. A grupo whose `variacoes` is no list is thrown. */
function grupoDoPreflightLi(id: string, dados: DadosLi): GrupoDoPreflightLi {
  const variacoes: unknown = dados.variacoes ?? [];
  if (!Array.isArray(variacoes)) throw new TypeError(`grupo ${id}: variacoes ilegíveis`);
  const nomes: Record<string, string> = {};
  const ids: string[] = [];
  for (const v of variacoes as readonly unknown[]) {
    if (typeof v !== 'object' || v === null) continue;
    const { id: varianteId, nome } = v as DadosLi;
    if (typeof varianteId !== 'string') continue;
    ids.push(varianteId);
    if (typeof nome === 'string') nomes[varianteId] = nome;
  }
  return {
    id,
    variantesIds: ids,
    linksVariacoesli: dados.linksVariacoesli,
    nome: typeof dados.nome === 'string' ? dados.nome : id,
    nomesDasVariantes: nomes,
  };
}

/** The produto's own description; `null` when it has none. Any other shape is thrown. */
export async function lerDescricaoErpLi(db: Firestore, produtoId: string): Promise<string | null> {
  const ref = produtoExtraDataCollection.docRef(db, { produtoId }, PRODUTO_EXTRA_DATA_DOC_ID);
  const snap = await ref.get();
  return textoOuNuloLi(snap.exists ? (snap.data() as DadosLi).descricao : null, 'descricao');
}

/** The size chart document the produto names, raw. A ref that names none is one not found. */
export async function lerDocDaTabelaLi(
  db: Firestore,
  dados: DadosLi,
): Promise<
  | { readonly tipo: 'sem-tabela' }
  | { readonly tipo: 'nao-encontrada' }
  | { readonly tipo: 'tabela'; readonly dados: DadosLi }
> {
  const ref = lerRefTabelaDeMedidas(dados.tabelaDeMedidasModaUid);
  if (ref.tipo === 'sem-tabela') return { tipo: 'sem-tabela' };
  if (ref.tipo === 'ref-invalida') return { tipo: 'nao-encontrada' };
  const snap = await tabelaDeMedidasCollection.docRef(db, {}, ref.id).get();
  if (!snap.exists) return { tipo: 'nao-encontrada' };
  return { tipo: 'tabela', dados: snap.data() as DadosLi };
}

/** That size chart, as the description composer takes it. */
export async function lerTabelaDaDescricaoLi(
  db: Firestore,
  dados: DadosLi,
): Promise<TabelaDaDescricaoLi> {
  const tabela = await lerDocDaTabelaLi(db, dados);
  if (tabela.tipo !== 'tabela') return tabela;
  return { tipo: 'tabela', texto: textoOuNuloLi(tabela.dados.descricao, 'tabela') };
}

function textoOuNuloLi(v: unknown, campo: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new TypeError(`${campo}: ilegível`);
  return v;
}

/* -------------------------------------------------------------------------- */
/*                                  The photos                                  */
/* -------------------------------------------------------------------------- */

/**
 * The root, its variations and their photo lists as stored, the size chart's apart; `null`: the root
 * produto is gone.
 */
export async function lerFotosDaFamiliaLi(db: Firestore, raizId: string) {
  const raiz = await lerProdutoBrutoLi(db, raizId);
  if (raiz === null) return null;
  const filhos = await lerDocsDosFilhosLi(db, raizId);
  const fotos = {
    filhos: filhos.map(({ dados }) => ({ fotos: dados.fotos, variacoesUid: dados.variacoesUid })),
    fotosDoPai: raiz.fotos,
  };
  return { raiz, filhos, fotos };
}

type FamiliaLidaLi = NonNullable<Awaited<ReturnType<typeof lerFotosDaFamiliaLi>>>;

/**
 * How many product photos a family read holds, with a usable file or not: at most 20, the size
 * chart's never among them.
 */
export function quantasFotosLi({ fotos }: FamiliaLidaLi): number {
  return candidatasDeFotosLi({ ...fotos, fotosDaTabela: null }).length;
}

/** That count for the main product, read now. `null`: the root produto is gone. */
export async function contarFotosDoErpLi(db: Firestore, raizId: string): Promise<number | null> {
  const familia = await lerFotosDaFamiliaLi(db, raizId);
  return familia === null ? null : quantasFotosLi(familia);
}

/* -------------------------------------------------------------------------- */
/*                         One member, at its `corpo` task                      */
/* -------------------------------------------------------------------------- */

/** What one member's edit takes from the ERP, read at its own task. */
export interface ErpDoCorpoLi<E> {
  /** How a sentence names the member. */
  readonly rotulo: string;
  /** Its SKU as stored, `''` when it is no text. */
  readonly sku: string;
  readonly erp: E;
}

export interface ErpDoPaiNoCorpoLi extends ErpDoCorpoLi<ErpDoPaiLi> {
  /**
   * The store grades the variations' options name, in order; `null` when one variation is gone or
   * its options do not all resolve (the family's grades are then not known).
   */
  readonly grades: readonly number[] | null;
}

const textoLi = (dados: DadosLi, campo: string) =>
  typeof dados[campo] === 'string' ? dados[campo] : '';

/** The grupos a produto's `variacoesUid` names. */
function gruposDoMembroLi(dados: DadosLi): string[] {
  const v = dados.variacoesUid;
  const refs: readonly unknown[] = Array.isArray(v) ? v : [v];
  return refs.flatMap((ref) => {
    const lido = typeof ref === 'string' ? parseFakePath(ref) : null;
    return lido === null ? [] : [lido.grupoId];
  });
}

/** The grupos `ids` name, each read by id. One that is gone is left out. */
async function lerGruposPorIdLi(
  db: Firestore,
  ids: Iterable<string>,
): Promise<GrupoDoPreflightLi[]> {
  const grupos: GrupoDoPreflightLi[] = [];
  for (const id of new Set(ids)) {
    const snap = await grupoDeVariacoesCollection.docRef(db, {}, id).get();
    if (snap.exists) grupos.push(grupoDoPreflightLi(id, snap.data() as DadosLi));
  }
  return grupos;
}

/**
 * The main product's side of its create or its edit: name, measures, the card, the composed
 * description and the grades its variations name. `null`: the produto is gone.
 */
export async function lerErpDoPaiLi(
  db: Firestore,
  o: {
    readonly contaId: string;
    readonly produtoId: string;
    readonly ficha: FichaAnuncioLi;
    /** The variations, as the run's first task found them. */
    readonly filhos: readonly string[];
    /** The store does not have the product yet, so a size chart goes alone too. */
    readonly primeira: boolean;
  },
): Promise<ErpDoPaiNoCorpoLi | null> {
  const dados = await lerProdutoBrutoLi(db, o.produtoId);
  if (dados === null) return null;
  const kit = await calcularDimensoesDosKitsLi(db, [{ id: o.produtoId, dados }]);
  const descricao = comporDescricaoLi(
    {
      propria: o.ficha.descricao,
      erp: await lerDescricaoErpLi(db, o.produtoId),
      tabela: await lerTabelaDaDescricaoLi(db, dados),
    },
    o.primeira,
  );
  return {
    rotulo: rotuloDoProdutoErpLi({ id: o.produtoId, dados }),
    sku: textoLi(dados, 'sku'),
    erp: {
      nome: textoLi(dados, 'nome'),
      medidas: medidasDoMembroLi(dados, null, {
        proprias: kit.get(o.produtoId) ?? null,
        doPai: null,
      }),
      marcaId: o.ficha.marca,
      ficha: o.ficha,
      descricao,
    },
    grades: await lerGradesDaFamiliaLi(db, o.contaId, o.filhos),
  };
}

async function lerGradesDaFamiliaLi(
  db: Firestore,
  contaId: string,
  filhos: readonly string[],
): Promise<readonly number[] | null> {
  const lidos: DadosLi[] = [];
  for (const id of filhos) {
    const dados = await lerProdutoBrutoLi(db, id);
    if (dados === null) return null;
    lidos.push(dados);
  }
  const grupos = await lerGruposPorIdLi(db, lidos.flatMap(gruposDoMembroLi));
  const grades = new Set<number>();
  for (const dados of lidos) {
    const opcoes = opcoesResolvidasLi(opcoesDoMembroErpLi(contaId, { dados }, grupos));
    if (opcoes === null) return null;
    for (const o of opcoes) grades.add(o.gradeId);
  }
  return [...grades].sort((a, b) => a - b);
}

/** A variation's side of its edit: name, measures (the main product's fill in), brand, options. */
export async function lerErpDoFilhoLi(
  db: Firestore,
  o: {
    readonly contaId: string;
    readonly raizId: string;
    readonly produtoId: string;
    readonly ficha: FichaAnuncioLi;
  },
): Promise<ErpDoCorpoLi<ErpDoFilhoLi> | null> {
  const dados = await lerProdutoBrutoLi(db, o.produtoId);
  if (dados === null) return null;
  const doPai = await lerProdutoBrutoLi(db, o.raizId);
  // A kit takes nothing from the root, so the root's are computed only for a member that is none.
  const kits = await calcularDimensoesDosKitsLi(db, [
    { id: o.produtoId, dados },
    ...(doPai === null || ehKitLi(dados) ? [] : [{ id: o.raizId, dados: doPai }]),
  ]);
  const grupos = await lerGruposPorIdLi(db, gruposDoMembroLi(dados));
  return {
    rotulo: rotuloDoProdutoErpLi({ id: o.produtoId, dados }),
    sku: textoLi(dados, 'sku'),
    erp: {
      nome: textoLi(dados, 'nome'),
      medidas: medidasDoMembroLi(dados, doPai, {
        proprias: kits.get(o.produtoId) ?? null,
        doPai: kits.get(o.raizId) ?? null,
      }),
      marcaId: o.ficha.marca,
      opcoes: opcoesResolvidasLi(opcoesDoMembroErpLi(o.contaId, { dados }, grupos)),
    },
  };
}

/**
 * The Enviar's `seq` 0 check: the ERP family read once, judged by the pre-flight; its members in
 * order. Later steps follow `doc.membros` only.
 */
export async function conferirInicioDoEnviarLi(e: EntradaDoPassoLi): Promise<InicioDaAcaoLi> {
  const { contaId, produtoId, ficha } = e.doc;
  if (ficha === null) throw new TypeError('anuncio: envio sem ficha');
  const entrada = await lerEntradaEnviarLi(e.db, {
    contaId,
    produtoId,
    ficha,
    ambiente: e.deps.ambiente,
    vinculosDaRaiz: e.vinculosDaRaiz,
  });
  const r = preflightEnviarLi(entrada);
  if (r.recusas.length > 0) {
    return {
      problemas: r.recusas.map((x) => ({
        produtoId: x.produtoId,
        codigo: x.codigo,
        mensagem: x.mensagem,
      })),
      membros: null,
    };
  }
  const membros = r.membros.map((m) => {
    if (m.vinculo.tipo !== 'vinculado' && m.vinculo.tipo !== 'novo') {
      throw new TypeError(`anuncio: vínculo ${m.vinculo.tipo} passou na conferência`);
    }
    const idLi = m.vinculo.tipo === 'vinculado' ? m.vinculo.idLi : null;
    return { produtoId: m.produtoId, idLi, feito: false, pular: [] };
  });
  return { problemas: [], membros };
}
