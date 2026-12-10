/**
 * How a listing step reads a store write's failure (master plan step 11): a refusal the store
 * answered, a credential to park, or a throw to rethrow; and the job's log lines. Its own module,
 * shared by the dispatch and the step modules, so a step module imports only types from the dispatch.
 */
import { LiAuthError, LiHttpError, LiThrottleError } from '@delfrance/integrations-loja-integrada';

import { LiCredencialInvalidaError } from '../core/erros';
import { lerBaseAnuncioLi, lerBaseCriacaoLi, nadaEnviadoLi } from '../core/escrita';
import { tratarFalhaDeAutenticacao } from '../core/estacionamento';
import type { AlvoLi } from '../core/valvulas';
import type { DepsAnuncioLi, EntradaDoPassoLi, MotorAbertoLi } from './despachoAnuncio';

const PREFIXO = '[loja-integrada/anuncio]';

/** One ERROR line of the listing job. */
export function linhaDeErroAnuncioLi(
  deps: Pick<DepsAnuncioLi, 'logger'>,
  evento: string,
  meta: Record<string, unknown>,
): void {
  if (deps.logger?.error === undefined) console.error(`${PREFIXO} ${evento}`, meta);
  else deps.logger.error(`${PREFIXO} ${evento}`, meta);
}

/** One WARN line of the listing job. */
export function linhaDeAvisoAnuncioLi(
  deps: Pick<DepsAnuncioLi, 'logger'>,
  evento: string,
  meta: Record<string, unknown>,
): void {
  if (deps.logger === undefined) console.warn(`${PREFIXO} ${evento}`, meta);
  else deps.logger.warn(`${PREFIXO} ${evento}`, meta);
}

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
  let tratamento: Awaited<ReturnType<typeof tratarFalhaDeAutenticacao>>;
  try {
    tratamento = await tratarFalhaDeAutenticacao(
      e.db,
      {
        integracaoId: aberto.contexto.integracaoId,
        lojaNome: nomeDaLojaAnuncioLi(aberto, aberto.contexto.integracaoId),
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
 * read on the same pinned credential — the product's detail (`alvo`), or for a create the search by
 * its SKU (`sku`): refused too ⇒ park; it reads, or answers 404 (an answer to an authorised request)
 * ⇒ `recusado`. Any other failure of that read is thrown for the dispatch.
 */
export async function falhaDaEscritaAnuncioLi(
  e: Pick<EntradaDoPassoLi, 'db' | 'deps'>,
  aberto: MotorAbertoLi,
  o: { readonly alvo: AlvoLi } | { readonly sku: string },
  err: unknown,
): Promise<
  { readonly kind: 'recusado'; readonly status: number } | { readonly kind: 'credencial' } | null
> {
  if (err instanceof LiThrottleError) return null;
  if (err instanceof LiAuthError) {
    try {
      if ('sku' in o) await lerBaseCriacaoLi(aberto.motor, o.sku);
      else await lerBaseAnuncioLi(aberto.motor, o.alvo, 'produto-imagens');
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
