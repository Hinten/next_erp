/**
 * "Atualizar preços na loja" on `/canais/loja-integrada/[id]` (master plan step
 * 13, PR 13-g): its labels, its dialog's paragraphs, and the copy of a failed
 * request. The component is `AtualizarPrecosLi.tsx`; the 202's sentence is the
 * BACKEND's (`mensagem`), never written here.
 *
 * ⚠️ Every sentence is about THIS REQUEST, and none promises an outcome: the
 * request starts a reconcile run whose queue decides, minutes or hours later and
 * from its own configuration, what is sent; other pushes and price events may
 * send other prices meanwhile. The request is "esta atualização", never "este
 * pedido": on this channel's other screens that is a sales order.
 *
 * A failed request is read by `classificarFalhaLi` (`erros.ts`): a definite refusal keeps its own
 * sentence (the backend's names the time a queue drains, or that a run is in progress), and what may
 * have been queued gets {@link MENSAGEM_PEDIDO_INCERTO_PRECO_LI}.
 */
import { CODIGO_ERRO_LI } from '@delfrance/schemas';

import { classificarFalhaLi } from './erros';

/**
 * The action's name: the page's button and the dialog's title. ⚠️ Two avisos
 * quote it (`lib/avisos/mensagens.ts`; a test holds them together).
 */
export const ROTULO_ATUALIZAR_PRECOS_LI = 'Atualizar preços na loja';

/** The lowering opt-in, OFF on every open. */
export const ROTULO_PERMITIR_BAIXAR_LI = 'Permitir baixar preços';

/** Under the opt-in. */
export const DESCRICAO_PERMITIR_BAIXAR_LI =
  'Vale só para esta atualização: preços menores e promoções novas ou menores do ERP também podem ' +
  'ser enviados.';

/** Shown while the opt-in is ticked. */
export const AVISO_PEDIDO_PODE_BAIXAR_LI = 'Esta atualização pode baixar preços na loja.';

/** What the request does, before the operator confirms it: what matters most FIRST. */
export const PARAGRAFOS_ATUALIZACAO_PRECO_LI: readonly string[] = [
  // By outcome, per produto: a NEW promotion that leaves the buyer's price no lower is sent anyway.
  // ⚠️ Always "esta atualização": a price event may lower a price while the run works.
  'Sem a opção abaixo, esta atualização não deixa nenhum produto mais barato na loja.',
  'O ERP confere os preços desta conta com a loja e envia os que estão diferentes, pelas tabelas ' +
    'de preço já salvas na conta. Trocar a tabela já inicia uma conferência: espere ela terminar ' +
    'antes de pedir aqui.',
  // "podem": without the opt-in a hand-set LOWER price is raised and a higher one is kept.
  'Preços e promoções alterados no painel da Loja Integrada podem ser substituídos pelos do ERP. O ' +
    'custo que está na loja é mantido.',
  'A conferência passa também pelas outras contas ativas e pelo estoque, quando ele está ligado. ' +
    'Os envios saem um de cada vez e podem levar horas; até terminarem, uma nova atualização pode ' +
    'ser recusada.',
];

/**
 * The note under the page's header, about "Recalcular preços". ⚠️ A recalculation writes the ERP's
 * prices, and the price trigger sends each one that changed, LOWER ones included: no option of this
 * action holds them back. "quando o envio… está ligado": the buttons go live before the price valve
 * does. It stands alone: a reader may not see the "Recalcular preços" button.
 */
export const NOTA_RECALCULO_PRECOS_LI =
  'Ao recalcular preços, os que mudarem também vão para a Loja Integrada, inclusive os que ' +
  'baixarem, quando o envio de preços está ligado. Os envios saem um de cada vez, então uma mudança ' +
  'no catálogo inteiro pode demorar bastante para aparecer na loja.';

/**
 * The outcome is UNKNOWN. The SAME choice is safe to repeat: in the same minute it
 * is the same task, later it meets the run in progress, the queue still draining,
 * or a run that finds less to send. ⚠️ The OTHER choice is ANOTHER task: a first
 * request that landed still counts after it, so the copy never calls every repeat
 * safe.
 */
export const MENSAGEM_PEDIDO_INCERTO_PRECO_LI =
  'Não foi possível confirmar a atualização: ela pode ter entrado na fila. Repetir com a mesma ' +
  'opção é seguro; se você trocar a opção, a primeira atualização ainda pode valer.';

/** A backend older than the route (a 404 with no code). */
export const MENSAGEM_BACKEND_SEM_ATUALIZACAO_PRECO_LI =
  'Este backend da Loja Integrada ainda não tem a atualização de preços.';

/** Not a failure of the call at all (a bug): the original goes to the console. */
export const MENSAGEM_FALHA_ATUALIZACAO_PRECO_LI =
  'Não foi possível pedir a atualização de preços.';

/** The 503s answered BEFORE anything is queued: the backend's sentence stands. */
const CODIGOS_503_SEM_ENFILEIRAR: ReadonlySet<string> = new Set<string>([
  CODIGO_ERRO_LI.precoDesligado,
  CODIGO_ERRO_LI.tarefasDesligadas,
  // This route only reports the read switch; its code means "nothing was done" on every route.
  CODIGO_ERRO_LI.chamadasDesligadas,
]);

/** The copy of a failed "Atualizar preços na loja", or `null` for what is not a failed call. */
export function descreverFalhaAtualizacaoPrecoLi(err: unknown): string | null {
  const falha = classificarFalhaLi(err, {
    codigosCertos: CODIGOS_503_SEM_ENFILEIRAR,
    backendAntigo: MENSAGEM_BACKEND_SEM_ATUALIZACAO_PRECO_LI,
  });
  if (falha === null) return null;
  return falha.tipo === 'certo' ? falha.mensagem : MENSAGEM_PEDIDO_INCERTO_PRECO_LI;
}
