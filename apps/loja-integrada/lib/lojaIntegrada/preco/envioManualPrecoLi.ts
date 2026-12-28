/**
 * The MANUAL price push (master plan step 13, PR 13-g): the core of `POST
 * /api/marketplace/loja-integrada/enviar-precos`, the produtos table's "enviar preços" for a Loja
 * Integrada conta. It ENQUEUES; it sends nothing. One `preco` task (`origem: manual`, ids and the
 * lowering choice only) per linked child onto the price queue, through the pure producer
 * (`agendadorPreco.ts`); the send run reads the ERP and the store later and decides whether
 * anything is written. So a queued row says `enfileirado`, never "sent". Next-free; `db`, the
 * producer and the clock are parameters; no environment read, no Loja Integrada call, no credential
 * read, no Firestore write (`estrutura.test.ts` walks the route's closure).
 *
 * The selection, its expansion, the refusal of a whole request over the bound, the listings, the
 * enqueue rounds and their failure rule are the engine it shares with the stock push
 * (`produtos/envioManualLi.ts`: its header has the order and the cost). What is the PRICE push's
 * own:
 *
 *  - **Reads:** the selection masked to {@link CAMPOS_PRODUTO_ENVIO_PRECO_LI}, each child projected
 *    to {@link CAMPOS_FILHO_ENVIO_PRECO_LI}: its name. No price and no custo is read here — the
 *    price is derived when the task runs — and no stock parity: "envio de estoque desligado" says
 *    nothing about a price.
 *  - **The verdict on a target's links:** `vinculoDaContaLi` (`@delfrance/schemas`), the send run's
 *    own first step: `vinculado` ⇒ the enqueue; `pai` / `nao-suportado` / `vinculo-ambiguo` ⇒ a
 *    `pulado` row; `sem-vinculo` ⇒ no row.
 *  - **The enqueue:** `enfileirarTarefaPrecoLi` with no bulk option, so the task takes no price
 *    slot and is NAMED by the minute of a clock read right before it: a double click in one minute
 *    meets its own task (an answered already-exists is success, and still `enfileirado`). `baixar`
 *    is part of the name, so in one minute a push that may lower is never swallowed by one that
 *    may not, nor a manual push by a price event's send. The task's name rides the queued row
 *    (`chaveResultado`): the send run's result is saved under it (`resultadosPrecoLi.ts`), and
 *    `POST …/enviar-precos/resultados` answers it. This request itself writes nothing.
 *
 * ## What stays the SEND RUN's alone
 *
 * Everything after the links: the price itself and its cleanup, a child with no ERP price, a
 * lowering the task may not make, `refletido` (the store already shows the price), a price the
 * store refused, a duplicate link of the store id, the conta's park and its credential, and the
 * canary. A row this push queued may still end in any of those; the send run logs and saves it.
 *
 * ## The bound, and the wait
 *
 * The price queue is single-file. {@link MAX_ALVOS_ENVIO_PRECO_LI} = 30 unpaced tasks per request is
 * the stock push's figure, for the same reason (`estoque/envioManualEstoqueLi.ts`); the value is the
 * owner's to change. Bulk sends of a running drain sit at their own slot instants, so a manual task
 * runs between two of them — but Cloud Tasks orders no ready tasks, so behind a ready backlog it
 * may wait, which the queued row's sentence says.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  MODO_PRECO_LI,
  MOTIVO_ENVIO_PRECO_LI,
  type ModoPrecoLi,
  type MotivoEnvioPrecoLi,
  ORIGEM_TAREFA_PRECO_LI,
  type RespostaEnvioPrecoLi,
  respostaEnvioPrecoLiSchema,
  vinculoDaContaLi,
} from '@delfrance/schemas';

import {
  type ClassificacaoAlvoLi,
  type ContagensEnvioManualLi,
  type LinksLidosLi,
  enviarManualLi,
} from '../produtos/envioManualLi';
import { type AgendadorPrecoLi, enfileirarTarefaPrecoLi } from './agendadorPreco';

/** The most children one push may enqueue (module header, "The bound, and the wait"). */
export const MAX_ALVOS_ENVIO_PRECO_LI = 30;

/** The expansion queries, and the listings with their enqueues, in flight at once. */
export const CONCORRENCIA_ENVIO_MANUAL_PRECO_LI = 20;

/** The selected produtos' fields the push reads: its family, its contas, its name. */
export const CAMPOS_PRODUTO_ENVIO_PRECO_LI = ['paiId', 'integracoesComProduto', 'nome'] as const;

/** What the expansion projects of each child: the row's name. */
export const CAMPOS_FILHO_ENVIO_PRECO_LI = ['nome'] as const;

/**
 * The pt-BR sentence of a queued row: what THIS request put on the queue, never "enviado" and never
 * a promise about the store. What is written is decided by the send run, from its own reads and
 * from the functions codebase's OWN copies of the valve and the canary, so the dry-run clause names
 * this backend's setting only, and the lowering clause only what this request allows.
 */
export function mensagemEnfileiradoPrecoLi(modo: ModoPrecoLi, baixarPreco: boolean): string {
  return (
    'Na fila: o resultado costuma sair em cerca de 2 minutos, e cada variação a mais leva alguns ' +
    'segundos. A fila de preço relê o ERP e a loja e decide se envia; pode demorar mais quando há ' +
    'muitos envios de preço na fila.' +
    (baixarPreco
      ? ''
      : ' Este envio não baixa preço: um preço menor no ERP não é enviado por ele.') +
    (modo === MODO_PRECO_LI.dryRun ? ' Este backend está com o preço em modo de teste.' : '')
  );
}

/** The pt-BR sentence of each skip and failure. */
export const MENSAGEM_MOTIVO_ENVIO_PRECO_LI: Readonly<Record<MotivoEnvioPrecoLi, string>> = {
  [MOTIVO_ENVIO_PRECO_LI.semVinculo]: 'Sem anúncio vinculado nesta conta da Loja Integrada.',
  [MOTIVO_ENVIO_PRECO_LI.pai]:
    'Só o produto pai está vinculado nesta conta, sem variação vinculada: nada a enviar.',
  [MOTIVO_ENVIO_PRECO_LI.naoSuportado]:
    'Vinculado a um produto simples da loja (sem grade): o envio de preço ainda não cobre esse caso.',
  [MOTIVO_ENVIO_PRECO_LI.vinculoAmbiguo]:
    'Vinculado a dois produtos desta loja: corrija o vínculo antes de enviar.',
  [MOTIVO_ENVIO_PRECO_LI.produtoAusente]: 'Produto não encontrado no ERP.',
  [MOTIVO_ENVIO_PRECO_LI.filaIndisponivel]:
    'Não confirmado pela fila; repetir no mesmo minuto não duplica.',
};

/** What the push was asked: the conta, the selection, the valve the route read, the lowering choice. */
export interface PedidoEnvioManualPrecoLi {
  readonly contaId: string;
  readonly produtoIds: readonly string[];
  readonly modo: ModoPrecoLi;
  /** May the sends of this request LOWER a price? */
  readonly baixarPreco: boolean;
}

export interface DepsEnvioManualPrecoLi {
  readonly db: Firestore;
  readonly agendador: AgendadorPrecoLi;
  /** Read right before each enqueue (the task's minute window). */
  readonly agoraMs: () => number;
}

export type ResultadoEnvioManualPrecoLi =
  | {
      readonly tipo: 'respondido';
      readonly resposta: RespostaEnvioPrecoLi;
      readonly contagens: ContagensEnvioManualLi;
    }
  /** More targets than {@link MAX_ALVOS_ENVIO_PRECO_LI}: nothing listed, nothing enqueued. */
  | {
      readonly tipo: 'excede-limite';
      readonly limite: number;
      readonly alvos: number;
      readonly contagens: ContagensEnvioManualLi;
    };

/** One target's links, by the send run's own link step (module header). */
function classificarAlvoPrecoLi(
  contaId: string,
  links: LinksLidosLi,
): ClassificacaoAlvoLi<MotivoEnvioPrecoLi> {
  const vinculo = vinculoDaContaLi(contaId, links);
  switch (vinculo.tipo) {
    case 'sem-vinculo':
      return { tipo: 'sem-vinculo' };
    case 'pai':
    case 'nao-suportado':
    case 'vinculo-ambiguo':
      return { tipo: 'pulado', motivo: vinculo.tipo, idLi: null };
    case 'vinculado':
      return { tipo: 'enviar', idLi: vinculo.idLi };
  }
}

/** The push (module header). */
export async function enviarPrecoManualLi(
  pedido: PedidoEnvioManualPrecoLi,
  deps: DepsEnvioManualPrecoLi,
): Promise<ResultadoEnvioManualPrecoLi> {
  const { contaId, modo, baixarPreco } = pedido;
  /** Queued produto → its task's id. */
  const chaves = new Map<string, string>();
  const r = await enviarManualLi<MotivoEnvioPrecoLi>(deps.db, pedido, {
    camposProduto: CAMPOS_PRODUTO_ENVIO_PRECO_LI,
    camposFilho: CAMPOS_FILHO_ENVIO_PRECO_LI,
    limite: MAX_ALVOS_ENVIO_PRECO_LI,
    concorrencia: CONCORRENCIA_ENVIO_MANUAL_PRECO_LI,
    classificar: (_alvo, links) => classificarAlvoPrecoLi(contaId, links),
    enfileirar: async (alvo) => {
      const chave = await enfileirarTarefaPrecoLi(deps.agendador, deps.agoraMs, {
        contaId,
        produtoId: alvo.produtoId,
        origem: ORIGEM_TAREFA_PRECO_LI.manual,
        geracao: 0,
        baixar: baixarPreco,
      });
      chaves.set(alvo.produtoId, chave);
    },
  });
  if (r.tipo === 'excede-limite') return r;
  return {
    tipo: 'respondido',
    resposta: respostaEnvioPrecoLiSchema.parse({
      contaId,
      modo,
      baixarPreco,
      solicitados: r.contagens.solicitados,
      listings: r.linhas.map((l) => ({
        ...l,
        mensagem:
          l.motivo === null
            ? mensagemEnfileiradoPrecoLi(modo, baixarPreco)
            : MENSAGEM_MOTIVO_ENVIO_PRECO_LI[l.motivo],
        chaveResultado: chaves.get(l.produtoId) ?? null,
      })),
      produtosSemEnvio: r.semEnvio.map((p) => ({
        ...p,
        mensagem: MENSAGEM_MOTIVO_ENVIO_PRECO_LI[p.motivo],
      })),
    }),
    contagens: r.contagens,
  };
}
