/**
 * How a listing step reads a store write's failure (master plan step 11): a refusal the store
 * answered, a credential to park, or a throw to rethrow. Its own module, shared by the dispatch and
 * the step modules, so a step module imports only types from the dispatch.
 */
import { LiAuthError, LiHttpError, LiThrottleError } from '@delfrance/integrations-loja-integrada';

import { LiCredencialInvalidaError } from '../core/erros';
import { lerBaseAnuncioLi, nadaEnviadoLi } from '../core/escrita';
import { tratarFalhaDeAutenticacao } from '../core/estacionamento';
import type { AlvoLi } from '../core/valvulas';
import type { EntradaDoPassoLi, MotorAbertoLi } from './despachoAnuncio';

/** The conta's name for a sentence: the open context's, else its id. */
export function nomeDaLojaAnuncioLi(aberto: MotorAbertoLi | null, contaId: string): string {
  const nome = aberto?.contexto.conta.nome ?? '';
  return nome === '' ? contaId : nome;
}

/**
 * Park the conta on a 401/403 its credential earned. `credencial`: parked (or already, or no
 * usable credential); `null`: the refusal was for an older token or carried no ref — rethrow.
 */
export async function estacionarContaAnuncioLi(
  e: Pick<EntradaDoPassoLi, 'db' | 'deps'>,
  aberto: MotorAbertoLi,
  err: LiAuthError,
): Promise<'credencial' | null> {
  const nome = aberto.contexto.conta.nome;
  let tratamento: Awaited<ReturnType<typeof tratarFalhaDeAutenticacao>>;
  try {
    tratamento = await tratarFalhaDeAutenticacao(
      e.db,
      {
        integracaoId: aberto.contexto.integracaoId,
        lojaNome: nome === '' ? aberto.contexto.integracaoId : nome,
      },
      err,
      e.deps,
    );
  } catch (falha) {
    if (falha instanceof LiCredencialInvalidaError) return 'credencial';
    throw falha;
  }
  const r = tratamento.estacionamento;
  return r === null || r.tipo === 'credencial-substituida' ? null : 'credencial';
}

/**
 * What a store write's throw means, for its executor: `recusado` (the store said no; nothing
 * parked), `credencial` (parked), `null` (rethrow). A 401/403 is confirmed by the next deciding
 * read on the same pinned credential: refused too ⇒ park; it reads, or answers 404 (an answer to an
 * authorised request) ⇒ `recusado`. Any other failure of that read is thrown for the dispatch.
 */
export async function falhaDaEscritaAnuncioLi(
  e: Pick<EntradaDoPassoLi, 'db' | 'deps'>,
  aberto: MotorAbertoLi,
  o: { readonly alvo: AlvoLi },
  err: unknown,
): Promise<
  { readonly kind: 'recusado'; readonly status: number } | { readonly kind: 'credencial' } | null
> {
  if (err instanceof LiThrottleError) return null;
  if (err instanceof LiAuthError) {
    try {
      await lerBaseAnuncioLi(aberto.motor, o.alvo, 'produto-imagens');
    } catch (confirmacao) {
      if (!(confirmacao instanceof LiAuthError)) throw confirmacao;
      const parque = await estacionarContaAnuncioLi(e, aberto, confirmacao);
      return parque === null ? null : { kind: 'credencial' };
    }
    return { kind: 'recusado', status: err.status };
  }
  if (err instanceof LiHttpError && !err.transitorio && nadaEnviadoLi(aberto.motor)) {
    return { kind: 'recusado', status: err.status };
  }
  return null;
}
