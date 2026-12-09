/**
 * The MANUAL stock push (master plan step 12, PR 12-h): the core of `POST
 * /api/marketplace/loja-integrada/enviar-estoque`, the produtos table's "enviar estoque" for a
 * Loja Integrada conta. It ENQUEUES; it sends nothing. One `estoque` task (`origem: manual`, ids
 * only) per linked child onto the stock queue, through the merged pure producer
 * (`agendadorEstoque.ts`); the send run decides minutes later, from its own fresh reads, whether
 * anything is written. So a queued row says `enfileirado`, never "sent". Next-free, `db`, the
 * producer and the clock are parameters; no environment read, no Loja Integrada call, no
 * credential read (`estrutura.test.ts` walks the route's closure).
 *
 * The selection, its expansion, the refusal of a whole request over the bound, the listings, the
 * enqueue rounds and their failure rule are the engine it shares with the price push since step
 * 13 (`produtos/envioManualLi.ts`: its header has the order and the cost). What is the STOCK
 * push's own:
 *
 *  - **Reads:** at most {@link MAX_PRODUTOS_ENVIO_ESTOQUE_LI} selected ids, masked to
 *    {@link CAMPOS_PRODUTO_ENVIO_MANUAL_LI}; each child projected to
 *    {@link CAMPOS_FILHO_ENVIO_MANUAL_LI}: parity and the name. No stock record.
 *  - **The verdict on a target's links:** the send run's own link-only plan
 *    (`planoDosVinculosEstoqueLi`, the ONE copy): `vinculado` ⇒ the enqueue; `paridade` (the
 *    operator's per-listing "do not send stock") and `pai` / `nao-suportado` / `vinculo-ambiguo`
 *    ⇒ a `pulado` row; `sem-vinculo` ⇒ no row.
 *  - **The enqueue:** `enfileirarTarefaEstoqueLi`, the clock read right before it, so the task is
 *    NAMED by its minute window — a double click in the same minute meets its own task (an
 *    answered already-exists is success, and still `enfileirado`); a click in the next minute is
 *    one more send run.
 *
 * ## What stays the SEND RUN's alone
 *
 * Everything after the links: the never-had-stock hold (`retido`), a duplicate link of the store
 * id (`vinculo-duplicado`), an ambiguous stock record, `refletido` (the store already shows the
 * number), the store's 404, the conta's park and its credential (which this route never reads),
 * the depósito it re-reads, the canary and the cap. A row this route queued may still end in any
 * of those; the send run logs it, and the nightly reconcile re-covers the produto.
 *
 * ## The bound, and why it is 30
 *
 * The stock queue is single-file (one dispatch at a time), and a manual run is a read-back run
 * (about 11 s): {@link MAX_ALVOS_ENVIO_ESTOQUE_LI} = 30 unpaced tasks hold it for about five and a
 * half minutes, the burst the stock trigger already makes for one component's eager kits. Cloud
 * Tasks orders no ready tasks, so a larger batch would delay every event-driven send behind it
 * (an oversell window). The value is the owner's to change; a larger one should reserve its sends
 * on the global slot instead (`slotEstoqueLi.ts`), which queues them behind any reconcile.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  MAX_PRODUTOS_ENVIO_ESTOQUE_LI,
  MOTIVO_ENVIO_ESTOQUE_LI,
  MODO_ESTOQUE_LI,
  ORIGEM_TAREFA_ESTOQUE_LI,
  type ModoEstoqueLi,
  type MotivoEnvioEstoqueLi,
  type RespostaEnvioEstoqueLi,
  respostaEnvioEstoqueLiSchema,
} from '@delfrance/schemas';

import {
  type AlvoEnvioManualLi,
  CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI,
  type ClassificacaoAlvoLi,
  type ContagensEnvioManualLi,
  type LinksLidosLi,
  campoProprioLi,
  enviarManualLi,
} from '../produtos/envioManualLi';
import { type AgendadorEstoqueLi, enfileirarTarefaEstoqueLi } from './agendadorEstoque';
import { planoDosVinculosEstoqueLi } from './planoEstoqueLi';

export { CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI, MAX_PRODUTOS_ENVIO_ESTOQUE_LI };

/** The most children one push may enqueue (module header, "The bound"). */
export const MAX_ALVOS_ENVIO_ESTOQUE_LI = 30;

/** The expansion queries, and the listings with their enqueues, in flight at once. */
export const CONCORRENCIA_ENVIO_MANUAL_ESTOQUE_LI = 20;

/** The selected produtos' fields the push reads: its family, its contas, parity, name. */
export const CAMPOS_PRODUTO_ENVIO_MANUAL_LI = [
  'paiId',
  'integracoesComProduto',
  'statusProdutosMarketplace',
  'nome',
] as const;

/** What the expansion projects of each child: parity and the row's name. */
export const CAMPOS_FILHO_ENVIO_MANUAL_LI = ['statusProdutosMarketplace', 'nome'] as const;

/** What every queued row says first: only what this route KNOWS (the task is on the queue). */
const NA_FILA_LI =
  'Na fila: em alguns minutos a fila de estoque relê o ERP e a loja e decide se envia.';

/**
 * The pt-BR sentence of a queued row, by the stock valve THIS backend read. Never "enviado", and
 * never a promise about the store: what is written is decided by the send run, from its own reads
 * and from the functions codebase's OWN copies of the valve and the canary (a set-alike pair that
 * nothing cross-checks, and the canary is never applied on this surface), so a sentence derived
 * from this backend's copy could contradict it. The dry-run clause names this backend's setting.
 */
export const MENSAGEM_ENFILEIRADO_LI: Readonly<Record<ModoEstoqueLi, string>> = {
  [MODO_ESTOQUE_LI.on]: NA_FILA_LI,
  [MODO_ESTOQUE_LI.dryRun]: `${NA_FILA_LI} Este backend está com o estoque em modo de teste.`,
};

/** The pt-BR sentence of each skip and failure. */
export const MENSAGEM_MOTIVO_ENVIO_ESTOQUE_LI: Readonly<Record<MotivoEnvioEstoqueLi, string>> = {
  [MOTIVO_ENVIO_ESTOQUE_LI.semVinculo]: 'Sem anúncio vinculado nesta conta da Loja Integrada.',
  [MOTIVO_ENVIO_ESTOQUE_LI.pai]:
    'Só o produto pai está vinculado nesta conta, sem variação vinculada: nada a enviar.',
  [MOTIVO_ENVIO_ESTOQUE_LI.naoSuportado]:
    'Vinculado a um produto simples da loja (sem grade): o envio de estoque ainda não cobre esse caso.',
  [MOTIVO_ENVIO_ESTOQUE_LI.vinculoAmbiguo]:
    'Vinculado a dois produtos desta loja: corrija o vínculo antes de enviar.',
  [MOTIVO_ENVIO_ESTOQUE_LI.paridade]: 'Envio de estoque desligado para este anúncio.',
  [MOTIVO_ENVIO_ESTOQUE_LI.produtoAusente]: 'Produto não encontrado no ERP.',
  [MOTIVO_ENVIO_ESTOQUE_LI.filaIndisponivel]:
    'Não confirmado pela fila; repetir no mesmo minuto não duplica.',
};

/** What the push was asked: the conta, the selection, and the stock valve the route read. */
export interface PedidoEnvioManualEstoqueLi {
  readonly contaId: string;
  readonly produtoIds: readonly string[];
  readonly modo: ModoEstoqueLi;
}

export interface DepsEnvioManualEstoqueLi {
  readonly db: Firestore;
  readonly agendador: AgendadorEstoqueLi;
  /** Read right before each enqueue (the task's minute window). */
  readonly agoraMs: () => number;
}

/** The push's counts, for its one log line. */
export type ContagensEnvioManualEstoqueLi = ContagensEnvioManualLi;

export type ResultadoEnvioManualEstoqueLi =
  | {
      readonly tipo: 'respondido';
      readonly resposta: RespostaEnvioEstoqueLi;
      readonly contagens: ContagensEnvioManualEstoqueLi;
    }
  /** More targets than {@link MAX_ALVOS_ENVIO_ESTOQUE_LI}: nothing listed, nothing enqueued. */
  | {
      readonly tipo: 'excede-limite';
      readonly limite: number;
      readonly alvos: number;
      readonly contagens: ContagensEnvioManualEstoqueLi;
    };

/** One target's links, by the send run's own link-only plan (module header). */
function classificarAlvoEstoqueLi(
  contaId: string,
  alvo: AlvoEnvioManualLi,
  links: LinksLidosLi,
): ClassificacaoAlvoLi<MotivoEnvioEstoqueLi> {
  const plano = planoDosVinculosEstoqueLi({
    contaId,
    links,
    produto: {
      statusProdutosMarketplace: campoProprioLi(alvo.dados, 'statusProdutosMarketplace'),
    },
  });
  switch (plano.tipo) {
    case 'sem-vinculo':
      return { tipo: 'sem-vinculo' };
    case 'pai':
    case 'nao-suportado':
    case 'vinculo-ambiguo':
      return { tipo: 'pulado', motivo: plano.tipo, idLi: null };
    case 'paridade':
      return { tipo: 'pulado', motivo: MOTIVO_ENVIO_ESTOQUE_LI.paridade, idLi: plano.idLi };
    case 'vinculado':
      return { tipo: 'enviar', idLi: plano.idLi };
  }
}

/** The push (module header). */
export async function enviarEstoqueManualLi(
  pedido: PedidoEnvioManualEstoqueLi,
  deps: DepsEnvioManualEstoqueLi,
): Promise<ResultadoEnvioManualEstoqueLi> {
  const { contaId } = pedido;
  const r = await enviarManualLi<MotivoEnvioEstoqueLi>(deps.db, pedido, {
    camposProduto: CAMPOS_PRODUTO_ENVIO_MANUAL_LI,
    camposFilho: CAMPOS_FILHO_ENVIO_MANUAL_LI,
    limite: MAX_ALVOS_ENVIO_ESTOQUE_LI,
    concorrencia: CONCORRENCIA_ENVIO_MANUAL_ESTOQUE_LI,
    classificar: (alvo, links) => classificarAlvoEstoqueLi(contaId, alvo, links),
    enfileirar: (alvo) =>
      enfileirarTarefaEstoqueLi(deps.agendador, deps.agoraMs, {
        contaId,
        produtoId: alvo.produtoId,
        origem: ORIGEM_TAREFA_ESTOQUE_LI.manual,
        estoqueId: null,
        apagado: false,
        estoqueIds: null,
        geracao: 0,
      }),
  });
  if (r.tipo === 'excede-limite') return r;
  return {
    tipo: 'respondido',
    resposta: respostaEnvioEstoqueLiSchema.parse({
      contaId,
      modo: pedido.modo,
      solicitados: r.contagens.solicitados,
      listings: r.linhas.map((l) => ({
        ...l,
        mensagem:
          l.motivo === null
            ? MENSAGEM_ENFILEIRADO_LI[pedido.modo]
            : MENSAGEM_MOTIVO_ENVIO_ESTOQUE_LI[l.motivo],
      })),
      produtosSemEnvio: r.semEnvio.map((p) => ({
        ...p,
        mensagem: MENSAGEM_MOTIVO_ENVIO_ESTOQUE_LI[p.motivo],
      })),
    }),
    contagens: r.contagens,
  };
}
