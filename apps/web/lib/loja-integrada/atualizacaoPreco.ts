/**
 * "Atualizar preços na loja" on `/canais/loja-integrada/[id]` (master plan step
 * 13, PR 13-g): its labels, its dialog's paragraphs, and the copy of a failed
 * request. The component is `AtualizarPrecosLi.tsx`; the 202's sentence is the
 * BACKEND's (`mensagem`), never written here.
 *
 * ⚠️ Every sentence is about THIS REQUEST, and none promises an outcome: the
 * request starts a reconcile run whose queue decides, minutes or hours later and
 * from its own configuration, what is sent; other pushes and price events may
 * send other prices meanwhile.
 *
 * ## A failed request ({@link descreverFalhaAtualizacaoPrecoLi}), in order
 *
 * 1. **an unreadable 2xx** (narrowed BEFORE its parent, the HTTP error) ⇒ the
 *    uncertain copy: the run was most likely queued;
 * 2. **a coded refusal** — any status below 500, or one of the 503s that say
 *    nothing was queued ⇒ the backend's own sentence (it names the time a queue
 *    drains, or that a run is in progress);
 * 3. **any other 5xx** ⇒ the uncertain copy: it may come after the enqueue;
 * 4. **a codeless 4xx**: 404 ⇒ a backend older than the route; 401 ⇒ the
 *    session; anything else ⇒ the client's status copy (a 403 names the missing
 *    permission);
 * 5. **the network**, our deadline included (its subclass) ⇒ the uncertain copy;
 * 6. a `FirebaseError` ⇒ the session: no request left;
 * 7. anything else ⇒ `null`: not a failure of the call.
 */
import { FirebaseError } from 'firebase/app';
import { CODIGO_ERRO_LI } from '@delfrance/schemas';

import {
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
  LojaIntegradaClientRespostaInvalidaError,
} from './client';
import { MENSAGEM_SESSAO_NAO_CONFIRMADA_LI, MENSAGEM_SESSAO_RECUSADA_LI } from './erros';

/**
 * The action's name: the page's button and the dialog's title. ⚠️ Two avisos
 * quote it (`lib/avisos/mensagens.ts`; a test holds them together).
 */
export const ROTULO_ATUALIZAR_PRECOS_LI = 'Atualizar preços na loja';

/** The lowering opt-in, OFF on every open. */
export const ROTULO_PERMITIR_BAIXAR_LI = 'Permitir baixar preços';

/** Under the opt-in. */
export const DESCRICAO_PERMITIR_BAIXAR_LI =
  'Se marcada, vale só para este pedido: um preço maior na loja pode ser baixado para o do ERP, e ' +
  'promoções novas ou menores do ERP podem ser enviadas.';

/** Shown while the opt-in is ticked. */
export const AVISO_PEDIDO_PODE_BAIXAR_LI = 'Este pedido pode baixar preços na loja.';

/** What the request does, before the operator confirms it. */
export const PARAGRAFOS_ATUALIZACAO_PRECO_LI: readonly string[] = [
  'O ERP confere os preços desta conta com a loja e envia os que estão diferentes, pelas tabelas ' +
    'de preço salvas na conta (alterações ainda não salvas não contam). Trocar a tabela já inicia ' +
    'uma conferência: espere ela terminar antes de pedir aqui.',
  // By outcome, per produto: a NEW promotion that leaves the buyer's price no lower is sent anyway.
  'Este pedido não baixa nenhum preço, a menos que você marque a opção abaixo. Sem ela, um produto ' +
    'que ficaria mais barato na loja, por um preço menor ou por uma promoção nova ou menor do ERP, ' +
    'fica como está.',
  // "podem": without the opt-in a hand-set LOWER price is raised and a higher one is kept.
  'Um preço ou uma promoção alterados à mão no painel da Loja Integrada podem ser substituídos ' +
    'pelos do ERP. O custo que está na loja é mantido.',
  'A conferência é geral: passa por todas as contas ativas da Loja Integrada e pelo estoque, ' +
    'quando ele está ligado. Só uma roda por vez.',
  'Os envios saem um de cada vez e podem levar bastante tempo. Enquanto houver envios na fila, um ' +
    'novo pedido pode ser recusado até eles terminarem.',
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
  'Não foi possível confirmar o pedido: ele pode ter sido enfileirado. Repetir com a mesma opção é ' +
  'seguro; se você trocar a opção, o primeiro pedido ainda pode valer.';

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

/** The copy of a failed "Atualizar preços na loja" (the header's ladder), or `null`. */
export function descreverFalhaAtualizacaoPrecoLi(err: unknown): string | null {
  // ⚠️ BEFORE the HTTP error, its parent.
  if (err instanceof LojaIntegradaClientRespostaInvalidaError) {
    return MENSAGEM_PEDIDO_INCERTO_PRECO_LI;
  }
  if (err instanceof LojaIntegradaClientHttpError) {
    if (err.status >= 500) {
      return err.code !== null && CODIGOS_503_SEM_ENFILEIRAR.has(err.code)
        ? err.message
        : MENSAGEM_PEDIDO_INCERTO_PRECO_LI;
    }
    if (err.code === null && err.status === 404) return MENSAGEM_BACKEND_SEM_ATUALIZACAO_PRECO_LI;
    if (err.code === null && err.status === 401) return MENSAGEM_SESSAO_RECUSADA_LI;
    return err.message;
  }
  // Our deadline is a subclass, with the same copy.
  if (err instanceof LojaIntegradaClientNetworkError) return MENSAGEM_PEDIDO_INCERTO_PRECO_LI;
  if (err instanceof FirebaseError) return MENSAGEM_SESSAO_NAO_CONFIRMADA_LI;
  return null;
}
