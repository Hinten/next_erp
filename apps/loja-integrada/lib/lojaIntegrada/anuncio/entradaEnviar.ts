/**
 * The ERP reads an Enviar decides on (master plan step 11), at its job's `seq` 0: the conta, the
 * root and its variations as pre-flight members, every grupo, the root's description and size
 * chart, and what the price, stock and listing valves allow. Firestore only and never cached: every
 * read here decides a run. No store call, no credential. A fact that cannot be read is thrown,
 * never read as absent.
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
  lerRefTabelaDeMedidas,
  preflightEnviarLi,
} from '@delfrance/schemas';

import {
  type AmbienteLi,
  FLUXO_LI,
  MODO_LI,
  decidirFamiliaLi,
  lerValvula,
  valvulaLigadaParaContaLi,
} from '../core/valvulas';
import { lerVinculosDoProdutoLi } from '../estoque/leituraEstoqueErp';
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
  const raiz =
    dados === null
      ? null
      : await membroDoStatusLi(db, contaId, { id: produtoId, dados }, o.vinculosDaRaiz);
  const filhos = dados === null ? [] : await lerFilhosLi(db, contaId, produtoId);
  const precoAberto = valvulaLigadaParaContaLi(lerValvula(FLUXO_LI.preco, o.ambiente), contaId);
  const estoqueAberto = valvulaLigadaParaContaLi(lerValvula(FLUXO_LI.estoque, o.ambiente), contaId);
  const familia = decidirFamiliaLi(lerValvula(FLUXO_LI.anuncio, o.ambiente), {
    contaId,
    familia: produtoId,
  });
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
    simulacao: familia.modo !== MODO_LI.on,
  };
}

/** The produtos naming the root as parent, in `ordem` (a missing one last), then by id. */
async function lerFilhosLi(
  db: Firestore,
  contaId: string,
  raizId: string,
): Promise<MembroDoPreflightLi[]> {
  const snap = await produtoCollection
    .ref(db, {})
    .where('paiId', '==', raizId)
    .limit(MAX_VARIACOES_LI + 2)
    .get();
  const docs = snap.docs
    .filter((d) => d.id !== raizId)
    .map((d) => ({ id: d.id, dados: d.data() as DadosLi }))
    .sort((a, b) => ordemDe(a.dados) - ordemDe(b.dados) || (a.id < b.id ? -1 : 1));
  const membros: MembroDoPreflightLi[] = [];
  for (const d of docs) {
    const links = await lerVinculosDoProdutoLi(db, d.id);
    const outroDono = await outroDonoLi(db, contaId, d.id, links);
    membros.push({ id: d.id, dados: d.dados, links, estoquesAmbiguos: [], outroDono });
  }
  return membros;
}

function ordemDe(dados: DadosLi): number {
  const o = dados.ordem;
  return typeof o === 'number' && Number.isInteger(o) ? o : Number.MAX_SAFE_INTEGER;
}

/** Every grupo, with its variants' names. A grupo whose `variacoes` is no list is thrown. */
async function lerGruposDoPreflightLi(db: Firestore): Promise<GrupoDoPreflightLi[]> {
  const snap = await grupoDeVariacoesCollection.ref(db, {}).get();
  return snap.docs.map((d) => {
    const dados = d.data() as DadosLi;
    const variacoes: unknown = dados.variacoes ?? [];
    if (!Array.isArray(variacoes)) throw new TypeError(`grupo ${d.id}: variacoes ilegíveis`);
    const nomes: Record<string, string> = {};
    const ids: string[] = [];
    for (const v of variacoes as readonly unknown[]) {
      if (typeof v !== 'object' || v === null) continue;
      const { id, nome } = v as DadosLi;
      if (typeof id !== 'string') continue;
      ids.push(id);
      if (typeof nome === 'string') nomes[id] = nome;
    }
    return {
      id: d.id,
      variantesIds: ids,
      linksVariacoesli: dados.linksVariacoesli,
      nome: typeof dados.nome === 'string' ? dados.nome : d.id,
      nomesDasVariantes: nomes,
    };
  });
}

/** The produto's own description; `null` when it has none. Any other shape is thrown. */
export async function lerDescricaoErpLi(db: Firestore, produtoId: string): Promise<string | null> {
  const ref = produtoExtraDataCollection.docRef(db, { produtoId }, PRODUTO_EXTRA_DATA_DOC_ID);
  const snap = await ref.get();
  return textoOuNuloLi(snap.exists ? (snap.data() as DadosLi).descricao : null, 'descricao');
}

/** The size chart the produto names, as the description composer takes it. */
export async function lerTabelaDaDescricaoLi(
  db: Firestore,
  dados: DadosLi,
): Promise<TabelaDaDescricaoLi> {
  const ref = lerRefTabelaDeMedidas(dados.tabelaDeMedidasModaUid);
  if (ref.tipo === 'sem-tabela') return { tipo: 'sem-tabela' };
  if (ref.tipo === 'ref-invalida') return { tipo: 'nao-encontrada' };
  const snap = await tabelaDeMedidasCollection.docRef(db, {}, ref.id).get();
  if (!snap.exists) return { tipo: 'nao-encontrada' };
  return { tipo: 'tabela', texto: textoOuNuloLi((snap.data() as DadosLi).descricao, 'tabela') };
}

function textoOuNuloLi(v: unknown, campo: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new TypeError(`${campo}: ilegível`);
  return v;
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
