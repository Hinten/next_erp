/**
 * The engine BOTH manual pushes run (master plan steps 12 and 13): a selection of produtos in, one
 * named Cloud Tasks enqueue per linked child out. The stock push
 * (`estoque/envioManualEstoqueLi.ts`, PR 12-h) and the price push (`preco/envioManualPrecoLi.ts`,
 * PR 13-g) hand it what differs — the masks, the bound, what a target's links mean, the enqueue —
 * and build their own answers: no sentence, no valve, no payload and no wire schema lives here.
 * Next-free, `db` a parameter; no environment read, no clock, no Loja Integrada call, no credential
 * read, no Firestore write of its own (`estrutura.test.ts` walks both routes' closures; a flow's
 * `antesDeEnfileirar` may write — the stock push's reserves its instants on the global slot).
 *
 * ## In order (each read the cheapest that answers its question)
 *
 *  1. The selected ids, deduplicated in request order (`solicitados` counts these).
 *  2. ONE masked `getAll` of all of them (`camposProduto`). A missing document ⇒ ONE
 *     `produto-ausente` entry; one whose `integracoesComProduto` does not name the conta ⇒ ONE
 *     `sem-vinculo` entry and no further read. That array is the produto-side conta list the other
 *     channels' sweeps pre-filter on — deliberately OVER-inclusive (`integracoesComProdutoLi.ts`),
 *     so a produto it lists is still classified by its links below; a link it misses is the window
 *     backfill's to restore, and such a produto is still covered by the nightly reconcile (for
 *     price, only under the exact `on`, and never with a lowering), which never reads the array.
 *     This is what keeps a mixed selection — the whole /produtos selection reaches every supported
 *     channel — from paying a listing per child of every family that is not on this store.
 *     ⚠️ It also means a family is reached only through a ROOT whose own array names the conta:
 *     a selected root that fails this test is never expanded. The anchor keeps each produto's
 *     array from that produto's OWN links (a child's link sits under the child), so a family whose
 *     root link is trashed or removed while its children's links still count is answered
 *     `sem-vinculo` here, although the reconcile still covers those children (it reads only the
 *     child's own links). Selecting the children directly covers it.
 *  3. A selected CHILD (a stored parent id, `paiArmazenadoLi`: a non-empty string) is its own
 *     target. A selected ROOT that passed is expanded:
 *     ONE query `produtos where paiId == <root> and integracoesComProduto array-contains <conta>`,
 *     projected to `camposFilho`, `limit` `limite` + 1 — on the declared COLLECTION index
 *     `produtos (paiId, integracoesComProduto, __name__)`, the SAME constant the `.where()` calls
 *     are built from ({@link CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI}; both suites pin the shape
 *     against `firestore.indexes.json`; Enterprise bills data scanned). Children found ⇒ they are
 *     the targets and the root never is (a parent's row is never sent); none ⇒ the root is its own
 *     target (a simple produto, or a parent none of whose children names the conta — its links
 *     then say `pai`). `concorrencia` at a time, stopping at the round that passes the bound.
 *  4. The targets, deduplicated (a root and one of its children both selected make one task).
 *     More than `limite` ⇒ `excede-limite`, refused WHOLE before any listing or enqueue — never
 *     truncated.
 *  5. Per target, ONE where-less listing of its own `produtolojaintegrada` documents
 *     (`lerVinculosDoProdutoLi`, the send runs' own read: the produto's partition, no index), then
 *     the flow's own pure verdict on them (`classificar`): `enviar` ⇒ the enqueue; `pulado` ⇒ a
 *     row; `sem-vinculo` ⇒ no row. A selected id none of whose targets made a row gets ONE
 *     `sem-vinculo` entry, never one per child. EVERY target is classified before the first
 *     enqueue: a listing that fails leaves nothing queued, and the flow knows how many it queues.
 *  6. With at least one `enviar`, the flow's `antesDeEnfileirar`, ONCE, with their count (optional:
 *     the price push has none). A motivo it answers is every such row's `falha`, and nothing is
 *     enqueued; `null` goes on.
 *  7. The flow's enqueue, `concorrencia` at a time in target order. Only a TRANSIENT Cloud Tasks
 *     failure (`LiTarefasTransitoriasError`) is that row's `falha` (`fila-indisponivel`: it may
 *     have landed, and a repeat in the same minute collides by name); the round still finishes.
 *     Anything else — a `ZodError`, a root's `MissingRegionError`, a deploy-shaped refusal, a valve
 *     that closed under the route's check — is rethrown once the round settles: a 500 after which
 *     some tasks MAY exist.
 *
 * The rows come back in target order, the entries in selection order.
 *
 * Cost per request: one masked `getAll` of the selection, one projected index query per selected
 * root that names the conta (it returns, and Enterprise bills, up to `limite` + 1 child produto
 * documents), one listing per target (at most `limite`, each about the size of its few link
 * documents), one enqueue per linked child. No FULL produto document is read.
 *
 * ⚠️ The bound is PER REQUEST: a caller that sends several requests in a row multiplies it. The web
 * providers (`apps/web/lib/marketplace/{estoque,preco}/providers/lojaIntegrada.ts`) therefore send
 * at most ONE request per conta and run that can enqueue anything.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { produtoCollection } from '@delfrance/data/admin/collections';

import { lerVinculosDoProdutoLi } from '../estoque/leituraEstoqueErp';
import { LiTarefasTransitoriasError } from '../notificacoes/agendador';
import { paiArmazenadoLi } from './paiArmazenadoLi';

/**
 * The COLLECTION index the expansion rides, in order — `produtos (paiId, integracoesComProduto,
 * __name__)`: an equality on the first, `array-contains` on the second. The SAME constant the
 * `.where()` calls are built from.
 */
export const CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI = ['paiId', 'integracoesComProduto'] as const;

/** A produto's own link documents, raw, every conta's ({@link lerVinculosDoProdutoLi}). */
export type LinksLidosLi = Awaited<ReturnType<typeof lerVinculosDoProdutoLi>>;

/** One target: the child (or simple produto) a task would be for. */
export interface AlvoEnvioManualLi {
  readonly produtoId: string;
  /** The FIRST selected id that led here, in request order. */
  readonly solicitadoId: string;
  readonly produtoNome: string | null;
  /** Its masked fields, as read (a selected one's `camposProduto`, a child's `camposFilho`). */
  readonly dados: Readonly<Record<string, unknown>>;
}

/** What a flow makes of one target's links. */
export type ClassificacaoAlvoLi<M extends string> =
  | { readonly tipo: 'enviar'; readonly idLi: string }
  | { readonly tipo: 'pulado'; readonly motivo: M; readonly idLi: string | null }
  | { readonly tipo: 'sem-vinculo' };

/** The three motivos the engine itself gives: both flows' schemas carry these exact strings. */
export type MotivoComumLi = 'produto-ausente' | 'sem-vinculo' | 'fila-indisponivel';

/** What differs between the two pushes (module header). */
export interface FluxoEnvioManualLi<M extends string> {
  /** The mask of the selection's `getAll`: `paiId` and `integracoesComProduto` among them. */
  readonly camposProduto: readonly string[];
  /** The expansion's projection. */
  readonly camposFilho: readonly string[];
  /** The most targets one request may enqueue. */
  readonly limite: number;
  /** The expansion queries, the listings, and the enqueues, in flight at once. */
  readonly concorrencia: number;
  /** The target's links, as this flow reads them. Pure. */
  classificar(alvo: AlvoEnvioManualLi, links: LinksLidosLi): ClassificacaoAlvoLi<M>;
  /**
   * Called ONCE, after every target is classified and before the first enqueue, with how many will
   * be enqueued (≥ 1; never called for none). A motivo fails every one of them with it, and nothing
   * is enqueued; `null` goes on. A rejection fails the request, nothing enqueued.
   */
  antesDeEnfileirar?(quantidade: number): Promise<M | null>;
  /** ONE named enqueue. `posicao`: 0-based, among the targets enqueued, in target order. */
  enfileirar(alvo: AlvoEnvioManualLi, posicao: number): Promise<void>;
}

/** The push's counts, for its one log line. */
export interface ContagensEnvioManualLi {
  solicitados: number;
  consultas: number;
  alvos: number;
  listagens: number;
  enfileirados: number;
  pulados: number;
  falhas: number;
}

/** A row WITHOUT its sentence. `motivo: null` ⇔ queued. */
export interface LinhaSemMensagemLi<M extends string> {
  readonly produtoId: string;
  readonly solicitadoId: string;
  readonly produtoNome: string | null;
  readonly idLi: string | null;
  readonly resultado: 'enfileirado' | 'pulado' | 'falha';
  readonly motivo: M | MotivoComumLi | null;
}

/** A selected id none of whose targets made a row, without its sentence. */
export interface ProdutoSemEnvioLi<M extends string> {
  readonly produtoId: string;
  readonly produtoNome: string | null;
  readonly motivo: M | MotivoComumLi;
}

export type ResultadoEnvioManualLi<M extends string> =
  /** More targets than `limite`: nothing listed, nothing enqueued. */
  | {
      readonly tipo: 'excede-limite';
      readonly limite: number;
      /** The targets found before the expansion stopped looking: a LOWER bound. */
      readonly alvos: number;
      readonly contagens: ContagensEnvioManualLi;
    }
  | {
      readonly tipo: 'respondido';
      readonly linhas: readonly LinhaSemMensagemLi<M>[];
      readonly semEnvio: readonly ProdutoSemEnvioLi<M>[];
      readonly contagens: ContagensEnvioManualLi;
    };

/** An OWN property only: an inherited one is not stored data. */
export function campoProprioLi(o: Readonly<Record<string, unknown>>, chave: string): unknown {
  return Object.hasOwn(o, chave) ? o[chave] : undefined;
}

function nomeDe(dados: Readonly<Record<string, unknown>>): string | null {
  const nome = campoProprioLi(dados, 'nome');
  return typeof nome === 'string' && nome !== '' ? nome : null;
}

/** Whether the produto-side conta list names this conta (step 2): a list holding exactly its id. */
function nomeiaAConta(dados: Readonly<Record<string, unknown>>, contaId: string): boolean {
  const contas = campoProprioLi(dados, 'integracoesComProduto');
  return Array.isArray(contas) && contas.includes(contaId);
}

/** A target before the selected id that led to it is known. */
type AlvoSemSolicitadoLi = Omit<AlvoEnvioManualLi, 'solicitadoId'>;

/** One selected id that passed step 2: what it is, and the targets it led to. */
interface SelecionadoLi {
  readonly id: string;
  readonly nome: string | null;
  /** Its masked fields, as step 2 read them. */
  readonly dados: Readonly<Record<string, unknown>>;
  /** A root (no `paiId`): expanded in step 3. A child is its own target. */
  readonly raiz: boolean;
  readonly alvos: string[];
}

/** Runs `tarefas` `n` at a time; resolves when all settle, rejects with the first other failure. */
async function emRodadas<T>(
  itens: readonly T[],
  n: number,
  tarefa: (item: T, indice: number) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < itens.length; i += n) {
    const desfechos = await Promise.allSettled(
      itens.slice(i, i + n).map((item, j) => tarefa(item, i + j)),
    );
    for (const d of desfechos) {
      if (d.status === 'rejected') throw d.reason;
    }
  }
}

/** The push (module header). */
export async function enviarManualLi<M extends string>(
  db: Firestore,
  pedido: { readonly contaId: string; readonly produtoIds: readonly string[] },
  fluxo: FluxoEnvioManualLi<M>,
): Promise<ResultadoEnvioManualLi<M>> {
  const { contaId } = pedido;
  const unicos = [...new Set(pedido.produtoIds)];
  const contagens: ContagensEnvioManualLi = {
    solicitados: unicos.length,
    consultas: 0,
    alvos: 0,
    listagens: 0,
    enfileirados: 0,
    pulados: 0,
    falhas: 0,
  };
  const semEnvio: ProdutoSemEnvioLi<M>[] = [];

  // 2. The selection, masked, in ONE getAll.
  const snaps =
    unicos.length === 0
      ? []
      : await db.getAll(...unicos.map((id) => produtoCollection.docRef(db, {}, id)), {
          fieldMask: [...fluxo.camposProduto],
        });
  const alvos = new Map<string, AlvoEnvioManualLi>();
  const juntarAlvo = (selecionado: SelecionadoLi, alvo: AlvoSemSolicitadoLi) => {
    selecionado.alvos.push(alvo.produtoId);
    if (!alvos.has(alvo.produtoId)) {
      alvos.set(alvo.produtoId, { ...alvo, solicitadoId: selecionado.id });
    }
  };
  const selecionados: SelecionadoLi[] = [];
  unicos.forEach((id, n) => {
    const snap = snaps[n];
    if (snap === undefined || !snap.exists) {
      semEnvio.push({ produtoId: id, produtoNome: null, motivo: 'produto-ausente' });
      return;
    }
    const dados: Readonly<Record<string, unknown>> = snap.data() ?? {};
    if (!nomeiaAConta(dados, contaId)) {
      semEnvio.push({ produtoId: id, produtoNome: nomeDe(dados), motivo: 'sem-vinculo' });
      return;
    }
    selecionados.push({
      id,
      nome: nomeDe(dados),
      dados,
      raiz: paiArmazenadoLi(dados) === null,
      alvos: [],
    });
  });
  const raizes = selecionados.filter((s) => s.raiz);

  // 3. The roots' children that name the conta, on the declared index.
  const filhosDaRaiz = new Map<string, readonly AlvoSemSolicitadoLi[]>();
  const [campoPai, campoContas] = CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI;
  let alvosAteAqui = 0;
  for (let i = 0; i < raizes.length; i += fluxo.concorrencia) {
    const rodada = raizes.slice(i, i + fluxo.concorrencia);
    const respostas = await Promise.all(
      rodada.map(async (raiz) => {
        const snap = await produtoCollection
          .ref(db, {})
          .where(campoPai, '==', raiz.id)
          .where(campoContas, 'array-contains', contaId)
          .select(...fluxo.camposFilho)
          .limit(fluxo.limite + 1)
          .get();
        return [raiz.id, snap.docs] as const;
      }),
    );
    contagens.consultas += rodada.length;
    for (const [raizId, docs] of respostas) {
      const filhos = docs.map((d): AlvoSemSolicitadoLi => {
        const dados: Readonly<Record<string, unknown>> = d.data();
        return { produtoId: d.id, produtoNome: nomeDe(dados), dados };
      });
      filhosDaRaiz.set(raizId, filhos);
      alvosAteAqui += Math.max(1, filhos.length);
    }
    // The roots' targets are distinct by construction (a child has ONE `paiId`), so a bound the
    // families read so far already pass needs no more queries.
    if (alvosAteAqui > fluxo.limite) break;
  }

  // 4. The targets, in selection order, deduplicated.
  for (const selecionado of selecionados) {
    const filhos = selecionado.raiz ? filhosDaRaiz.get(selecionado.id) : [];
    // A root the early stop never queried: the request is refused below anyway.
    if (filhos === undefined) continue;
    if (filhos.length === 0) {
      // A selected child, or a root with no child naming the conta: its own target.
      juntarAlvo(selecionado, {
        produtoId: selecionado.id,
        produtoNome: selecionado.nome,
        dados: selecionado.dados,
      });
    } else {
      for (const filho of filhos) juntarAlvo(selecionado, filho);
    }
  }
  contagens.alvos = alvos.size;
  const naoConsultadas = raizes.some((r) => !filhosDaRaiz.has(r.id));
  if (alvos.size > fluxo.limite || naoConsultadas) {
    return {
      tipo: 'excede-limite',
      limite: fluxo.limite,
      alvos: Math.max(alvos.size, alvosAteAqui),
      contagens,
    };
  }

  // 5. Per target: its links and the flow's verdict on them.
  const linhas = new Map<string, LinhaSemMensagemLi<M>>();
  const registrar = (
    alvo: AlvoEnvioManualLi,
    resultado: LinhaSemMensagemLi<M>['resultado'],
    idLi: string | null,
    motivo: M | MotivoComumLi | null,
  ) =>
    linhas.set(alvo.produtoId, {
      produtoId: alvo.produtoId,
      solicitadoId: alvo.solicitadoId,
      produtoNome: alvo.produtoNome,
      idLi,
      resultado,
      motivo,
    });
  const idLiDoEnvio = new Map<string, string>();
  await emRodadas([...alvos.values()], fluxo.concorrencia, async (alvo) => {
    const links = await lerVinculosDoProdutoLi(db, alvo.produtoId);
    contagens.listagens += 1;
    const veredito = fluxo.classificar(alvo, links);
    if (veredito.tipo === 'sem-vinculo') return;
    if (veredito.tipo === 'pulado') {
      registrar(alvo, 'pulado', veredito.idLi, veredito.motivo);
      contagens.pulados += 1;
      return;
    }
    idLiDoEnvio.set(alvo.produtoId, veredito.idLi);
  });

  // 6–7. What the flow does once before the enqueues, then the enqueues, in target order.
  const aEnviar = [...alvos.values()].flatMap((alvo) => {
    const idLi = idLiDoEnvio.get(alvo.produtoId);
    return idLi === undefined ? [] : [{ alvo, idLi }];
  });
  const recusa =
    aEnviar.length === 0 ? null : ((await fluxo.antesDeEnfileirar?.(aEnviar.length)) ?? null);
  if (recusa !== null) {
    for (const { alvo, idLi } of aEnviar) registrar(alvo, 'falha', idLi, recusa);
    contagens.falhas += aEnviar.length;
  } else {
    await emRodadas(aEnviar, fluxo.concorrencia, async ({ alvo, idLi }, posicao) => {
      try {
        await fluxo.enfileirar(alvo, posicao);
      } catch (err) {
        if (!(err instanceof LiTarefasTransitoriasError)) throw err;
        registrar(alvo, 'falha', idLi, 'fila-indisponivel');
        contagens.falhas += 1;
        return;
      }
      registrar(alvo, 'enfileirado', idLi, null);
      contagens.enfileirados += 1;
    });
  }

  // ONE `sem-vinculo` entry per selected id none of whose targets made a row.
  for (const selecionado of selecionados) {
    if (!selecionado.alvos.some((id) => linhas.has(id))) {
      semEnvio.push({
        produtoId: selecionado.id,
        produtoNome: selecionado.nome,
        motivo: 'sem-vinculo',
      });
    }
  }
  // Selection order for the entries too (the step-2 ones were pushed first).
  const ordem = new Map(unicos.map((id, n) => [id, n]));
  semEnvio.sort((a, b) => (ordem.get(a.produtoId) ?? 0) - (ordem.get(b.produtoId) ?? 0));

  return {
    tipo: 'respondido',
    // The rows in target order.
    linhas: [...alvos.keys()].flatMap((id) => {
      const l = linhas.get(id);
      return l === undefined ? [] : [l];
    }),
    semEnvio,
    contagens,
  };
}
