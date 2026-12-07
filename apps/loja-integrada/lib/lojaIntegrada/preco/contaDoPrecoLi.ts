/**
 * The conta gate of the operator's two price routes (master plan step 13, PR 13-g): the manual push
 * and "Atualizar preços" refuse, with nothing enqueued, a conta the price sync would skip. ONE
 * read, UNCACHED (`core/leituraDaConta.ts`): an operator action decides on it, so a deactivation or
 * a tabela change takes effect at once, never after the conta cache's 15 minutes. It only accepts or
 * refuses: the tabelas that PRICE the sends are read again when they run (`processarPreco.ts`, step
 * 4, for the push). Next-free, `db` a parameter; the HTTP answers are `core/respond.ts`'s
 * (`respostaDaContaDoPrecoLi`). The twin of `estoque/contaDoEstoqueLi.ts`.
 *
 * In this order:
 *
 *  - missing, or not a Loja Integrada conta (`tipo` 3) ⇒ `nao-encontrada` (404);
 *  - `ativo === false` ⇒ `inativa` (409) — the send run and the reconcile skip it;
 *  - no NORMAL price tabela (`tabelasDaContaLi`, either stored form of the ref; a promotional
 *    one alone prices nothing) ⇒ `sem-tabela-normal` (409);
 *  - no depósito, and only with `exigeDeposito` ⇒ `sem-deposito` (409). "Atualizar preços" asks for
 *    it: a reconcile run holds only contas with a depósito, so a request for another conta would
 *    be lost. The push does not: a price send run needs none.
 *
 * Neither a park nor the credential is checked: both live in the credential document, which these
 * routes never read. The send run and the run's store read check them when they run.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { type Integracao, depositoDaContaLi } from '@delfrance/schemas';

import { lerContaLojaIntegrada } from '../core/leituraDaConta';
import { tabelasDaContaLi, tabelasDobradasLi } from './tabelasLi';

/** What the gate found. */
export type VereditoContaPrecoLi =
  | { readonly tipo: 'ok'; readonly conta: Integracao }
  | { readonly tipo: 'nao-encontrada' }
  | { readonly tipo: 'inativa' }
  | { readonly tipo: 'sem-tabela-normal' }
  | { readonly tipo: 'sem-deposito' };

/** The conta gate (module header). */
export async function contaDoPrecoLi(
  db: Firestore,
  contaId: string,
  opcoes: { readonly exigeDeposito: boolean },
): Promise<VereditoContaPrecoLi> {
  const conta = await lerContaLojaIntegrada(db, contaId);
  if (conta === null) return { tipo: 'nao-encontrada' };
  if (conta.ativo === false) return { tipo: 'inativa' };
  if (tabelasDobradasLi(tabelasDaContaLi(conta)) === null) return { tipo: 'sem-tabela-normal' };
  if (opcoes.exigeDeposito && depositoDaContaLi(conta) === null) return { tipo: 'sem-deposito' };
  return { tipo: 'ok', conta };
}
