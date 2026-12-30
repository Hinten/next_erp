/**
 * Unlinks an ERP family, or some of its variations, from one conta's store (master plan step 11): the
 * link documents of that conta are deleted. Nothing is sent to the store, which keeps selling the
 * product with its last price and stock; the ERP stops sending both at once.
 *
 *  1. Every variation of the family is reached, however many: no limit on their query.
 *  2. Nothing is deleted while a listing job of the family runs, or when the listing document does
 *     not say whether one does.
 *  3. A whole unlink keeps what the main product's links hold as the family's card, with no stamp:
 *     the values the listing card shows and, when those have no text, the first that fits on any of
 *     the links (a typed text lives only there until a card is saved). A stored card is never
 *     touched. Either way, the texts deleted that nobody was shown and no card holds are counted.
 *  4. The variations' links go first, the main product's last and only once none of theirs is left: a
 *     main product unlinked under linked variations is a broken family. A run that stops halfway
 *     leaves the main product linked, and the same unlink again finishes it.
 *  5. A whole unlink closes the family's two alerts, even when it found no link to delete.
 *
 * Root rule 7: tier 1 per document, on the version of the read that judged it. A link rewritten
 * meanwhile is judged again on what it holds now, so one re-pointed to another conta survives. The
 * job's facts stay. For a later job `ocultos`, `emEscrita` and `fotos` count only beside a link naming
 * the same store id; an open `intencao` names a SKU, and is still a create nobody confirmed.
 *
 * ⚠️ Residuals. A job started between the check and the deletes loses its links under way: it ends in
 * an error, or finishes its edits on the old product. A create looks the SKU and the main product's
 * unknown variations up first, so it publishes a second product only when the main product's SKU also
 * changed in the ERP. An alert that job raises after ours closed is closed by the same unlink again. A
 * link that job (for a variation it creates) or the import writes after ours were listed survives:
 * the same unlink again deletes it.
 */
import type { Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import {
  produtoCollection,
  produtoLojaIntegradaLinkCollection,
} from '@delfrance/data/admin/collections';
import { isFailedPrecondition, isNotFound } from '@delfrance/data/admin/grpcErrors';
import {
  type FichaAnuncioLi,
  contaDoLinkLi,
  fichaInicialLi,
  paiDoProdutoErp,
  textoDoLinkLi,
  textoEmBrancoLi,
  toOuterRef,
  vinculoADesvincularLi,
} from '@delfrance/schemas';

import { emParaleloLi } from '../estoque/leituraEstoqueErp';
import { fecharAvisosDoAnuncioLi } from './avisosAnuncio';
import { lerProdutoBrutoLi } from './entradaStatus';
import {
  MAX_TENTATIVAS_INICIO_LI,
  cabecalhoDoInicioLi,
  emAndamentoAnuncioLi,
  fichaGuardadaLi,
  gravarFichaLi,
  lerAnuncioLi,
} from './estadoAnuncio';

/** How many variations' links are read, or deleted, at once. */
export const CONCORRENCIA_DESVINCULAR_LI = 10;

type RespostaDesvincularCoreLi =
  | {
      readonly kind: 'desvinculado';
      readonly apagados: number;
      /** Links that stopped being this conta's before their delete. */
      readonly mantidos: number;
      readonly fichaSalva: boolean;
      /** Distinct texts of the main product's links on no card, saved or shown to anyone. */
      readonly textosPerdidos: number;
      readonly avisosFechados: number;
    }
  | {
      readonly kind:
        | 'produto-ausente'
        | 'nao-e-raiz'
        | 'alvo-invalido'
        | 'documento-ilegivel'
        | 'em-andamento';
    }
  /**
   * Another writer won every attempt of one write; `apagados` links already went. The main product's
   * are not touched while one of a variation's is still there.
   */
  | { readonly kind: 'em-conflito'; readonly apagados: number };

export interface EntradaDesvincularLi {
  readonly contaId: string;
  /** The conta's name, for the alerts. */
  readonly loja: string;
  /** The ROOT produto. */
  readonly produtoId: string;
  /** The whole family, or the variations to unlink, by ERP id: never the main product alone. */
  readonly alvo: 'familia' | readonly string[];
}

export async function desvincularAnuncioLi(
  db: Firestore,
  e: EntradaDesvincularLi,
  deps: { readonly agoraMs: () => number },
): Promise<RespostaDesvincularCoreLi> {
  const { contaId, loja, produtoId, alvo } = e;
  const raiz = await lerProdutoBrutoLi(db, produtoId);
  if (raiz === null) return { kind: 'produto-ausente' };
  if (paiDoProdutoErp(raiz, produtoId) !== null) return { kind: 'nao-e-raiz' };

  const daFamilia = new Set(await variacoesDoProdutoLi(db, produtoId));
  const inteira = alvo === 'familia';
  const variacoes = inteira ? [...daFamilia] : alvo;
  if (!variacoes.every((id) => daFamilia.has(id))) return { kind: 'alvo-invalido' };

  const lerLinks = async (id: string) => {
    const { docs } = await produtoLojaIntegradaLinkCollection.ref(db, { produtoId: id }).get();
    return docs.filter((d) => vinculoADesvincularLi(d.data(), contaId));
  };
  const dasVariacoes = await emParaleloLi(variacoes, CONCORRENCIA_DESVINCULAR_LI, lerLinks);
  const daRaiz = inteira ? await lerLinks(produtoId) : [];

  // Only the main product's links hold what the card shows.
  const ehUsado = typeof raiz.ehUsado === 'boolean' ? raiz.ehUsado : null;
  const { ficha, textosFora } = fichaDosLinksLi(contaId, daRaiz, ehUsado);
  const guardar = daRaiz.length === 0 ? null : ficha;
  const inicio = await liberarDesvinculoLi(db, { contaId, produtoId, ficha: guardar }, deps);
  if (inicio.kind !== 'livre') return inicio;

  const filhos = await apagarVinculosLi(dasVariacoes, contaId);
  if (filhos.disputado) return { kind: 'em-conflito', apagados: filhos.apagados };
  const pai = await apagarVinculosLi([daRaiz], contaId);
  const apagados = filhos.apagados + pai.apagados;
  if (pai.disputado) return { kind: 'em-conflito', apagados };

  // The clock is read now: an alert raised while the links went must be older than its close.
  const avisosFechados = inteira
    ? await fecharAvisosDoAnuncioLi(db, { contaId, loja, produtoId, agoraMs: deps.agoraMs() })
    : 0;
  return {
    kind: 'desvinculado',
    apagados,
    mantidos: filhos.mantidos + pai.mantidos,
    fichaSalva: inicio.fichaSalva,
    textosPerdidos: textosFora(inicio.descricao),
    avisosFechados,
  };
}

/** Every variation of the family, by ERP id, with no limit; a root naming itself its own is not one. */
async function variacoesDoProdutoLi(db: Firestore, produtoId: string): Promise<string[]> {
  const { docs } = await produtoCollection.ref(db, {}).where('paiId', '==', produtoId).get();
  return docs.map((d) => d.id).filter((id) => id !== produtoId);
}

/**
 * The card the listing card's read answers for these links; with no text, or a blank one, the first
 * written text that fits on any of them. Its other fields stay those of one store product. With none
 * of this conta's own among the links, they are the ones whose conta does not read: read as this
 * conta's, so what they hold is kept too.
 *
 * `textosFora`: how many distinct written texts are neither the stored card's nor the one the listing
 * card's read shows. A person who had that one on screen chose what the stored card holds instead.
 */
function fichaDosLinksLi(
  contaId: string,
  docs: readonly QueryDocumentSnapshot[],
  ehUsado: boolean | null,
): {
  readonly ficha: FichaAnuncioLi;
  readonly textosFora: (doCartao: string | null) => number;
} {
  const dados = docs.map((d) => d.data());
  const daLeitura = fichaInicialLi({ contaId, links: dados, ehUsado });
  const ficha = dados.some((l) => contaDoLinkLi(l) === contaId)
    ? daLeitura
    : fichaInicialLi({
        contaId,
        links: dados.map((l) => ({
          ...l,
          contaLojaIntegrada: toOuterRef(`integracao/${contaId}`),
        })),
        ehUsado,
      });
  const escritos = dados.flatMap((l) => {
    const t = textoDoLinkLi(l);
    return t === null || textoEmBrancoLi(t.texto) ? [] : [t];
  });
  const outro = textoEmBrancoLi(ficha.descricao) ? escritos.find((t) => t.cabe)?.texto : undefined;
  return {
    ficha: { ...ficha, descricao: outro ?? ficha.descricao },
    textosFora: (doCartao) =>
      new Set(
        escritos.map((t) => t.texto).filter((t) => t !== doCartao && t !== daLeitura.descricao),
      ).size,
  };
}

/**
 * The listing document's say, read right before the first write: no job runs, and `ficha` (`null`:
 * nothing to keep) is saved when no card is stored. A lost save is decided again on the document
 * that won. `descricao`: the text of the card then stored.
 */
async function liberarDesvinculoLi(
  db: Firestore,
  e: {
    readonly contaId: string;
    readonly produtoId: string;
    readonly ficha: FichaAnuncioLi | null;
  },
  deps: { readonly agoraMs: () => number },
): Promise<
  | { readonly kind: 'livre'; readonly fichaSalva: boolean; readonly descricao: string | null }
  | Exclude<RespostaDesvincularCoreLi, { kind: 'desvinculado' }>
> {
  const { contaId, produtoId, ficha } = e;
  let leitura = await lerAnuncioLi(db, contaId, produtoId);
  for (let tentativa = 0; tentativa < MAX_TENTATIVAS_INICIO_LI; tentativa++) {
    const h = cabecalhoDoInicioLi(leitura);
    if (h === 'ilegivel') return { kind: 'documento-ilegivel' };
    if (h !== null && emAndamentoAnuncioLi(h, deps.agoraMs())) return { kind: 'em-andamento' };
    const { guardada } = fichaGuardadaLi(leitura);
    if (ficha === null || guardada !== null) {
      return { kind: 'livre', fichaSalva: false, descricao: guardada?.descricao ?? null };
    }
    const g = await gravarFichaLi(db, { contaId, produtoId }, leitura, { ficha, fichaEm: null });
    if (g.kind === 'gravado') {
      return { kind: 'livre', fichaSalva: true, descricao: ficha.descricao };
    }
    leitura = g.leitura;
  }
  return { kind: 'em-conflito', apagados: 0 };
}

interface VinculosApagadosLi {
  readonly apagados: number;
  readonly mantidos: number;
  /** One of them lost every attempt and still stands. */
  readonly disputado: boolean;
}

/**
 * Deletes these links, one list per produto: a few produtos at once, one document after the other in
 * each. A failure stops the documents not yet tried and is thrown once no delete is still running.
 */
async function apagarVinculosLi(
  porProduto: readonly (readonly QueryDocumentSnapshot[])[],
  contaId: string,
): Promise<VinculosApagadosLi> {
  const feitos: DesfechoApagarLi[] = [];
  const falhas: unknown[] = [];
  await emParaleloLi(porProduto, CONCORRENCIA_DESVINCULAR_LI, async (docs) => {
    for (const doc of docs) {
      if (falhas.length > 0) return;
      const [r] = await Promise.allSettled([apagarVinculoLi(doc, contaId)]);
      if (r.status === 'rejected') falhas.push(r.reason);
      else feitos.push(r.value);
    }
  });
  if (falhas.length > 0) throw falhas[0];
  return {
    apagados: feitos.filter((d) => d === 'apagado').length,
    mantidos: feitos.filter((d) => d === 'mantido').length,
    disputado: feitos.includes('disputado'),
  };
}

type DesfechoApagarLi = 'apagado' | 'ja-apagado' | 'mantido' | 'disputado';

/** One link: deleted as it was judged, else judged again on what it holds now. */
async function apagarVinculoLi(
  doc: QueryDocumentSnapshot,
  contaId: string,
): Promise<DesfechoApagarLi> {
  let versao = doc.updateTime;
  for (let tentativa = 0; tentativa < MAX_TENTATIVAS_INICIO_LI; tentativa++) {
    try {
      await doc.ref.delete({ lastUpdateTime: versao });
      return 'apagado';
    } catch (err) {
      if (!isFailedPrecondition(err) && !isNotFound(err)) throw err;
    }
    const agora = await doc.ref.get();
    if (!agora.exists) return 'ja-apagado';
    if (!vinculoADesvincularLi(agora.data(), contaId)) return 'mantido';
    if (agora.updateTime === undefined) throw new TypeError('anuncio: vínculo sem updateTime');
    versao = agora.updateTime;
  }
  return 'disputado';
}
