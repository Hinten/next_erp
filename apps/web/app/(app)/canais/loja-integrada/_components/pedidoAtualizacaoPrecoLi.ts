/**
 * ONE "Atualizar preços na loja" request, as both of its surfaces send it — the
 * conta page (`AtualizarPrecosLi.tsx`) and the `/canais/loja-integrada` rail
 * (`useAtualizarPrecosLiAction.tsx`): the call, and the failure ladder of
 * `lib/loja-integrada/atualizacaoPreco.ts` over what it throws.
 *
 * ⚠️ It NEVER rejects. Both callers are ASYNC click handlers, so a throw would
 * become an unhandled rejection no error boundary sees, and the operator would be
 * told nothing. An error that is not a failed call (a bug) gets the generic copy,
 * and its original goes to the console where it can be read.
 */
import { FirebaseError } from 'firebase/app';
import type { RespostaAtualizacaoPrecoLi } from '@delfrance/schemas';

import {
  MENSAGEM_FALHA_ATUALIZACAO_PRECO_LI,
  descreverFalhaAtualizacaoPrecoLi,
} from '@/lib/loja-integrada/atualizacaoPreco';
import {
  type LojaIntegradaClient,
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
} from '@/lib/loja-integrada/client';

/** What became of one request: the 202, or the copy of its failure. */
export type ResultadoPedidoAtualizacaoPrecoLi =
  | { readonly tipo: 'enfileirado'; readonly resposta: RespostaAtualizacaoPrecoLi }
  | { readonly tipo: 'falhou'; readonly mensagem: string };

export async function pedirAtualizacaoPrecoLi(
  client: Pick<LojaIntegradaClient, 'atualizarPrecos'>,
  integracaoId: string,
  permitirBaixar: boolean,
): Promise<ResultadoPedidoAtualizacaoPrecoLi> {
  try {
    const resposta = await client.atualizarPrecos(integracaoId, { permitirBaixar });
    return { tipo: 'enfileirado', resposta };
  } catch (err) {
    let mensagem: string | null = null;
    if (
      err instanceof LojaIntegradaClientHttpError ||
      err instanceof LojaIntegradaClientNetworkError ||
      err instanceof FirebaseError
    ) {
      mensagem = descreverFalhaAtualizacaoPrecoLi(err);
    } else {
      // Not a failure of the call at all: keep the original where it can be read.
      console.error('[loja-integrada] o pedido de atualização de preços falhou', err);
    }
    return { tipo: 'falhou', mensagem: mensagem ?? MENSAGEM_FALHA_ATUALIZACAO_PRECO_LI };
  }
}
