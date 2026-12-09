/**
 * The avisos an "Atualizar preços" request ANSWERS (master plan step 13, PR 13-g): the rows whose
 * TEXT tells the operator to make that request. While one of them is open for the conta, a bulk
 * price drain does not refuse the request (`preco/atualizacaoPrecoLi.ts`): refusing it would close
 * the only way out the row itself names.
 *
 *  - `lojaIntegradaPrecoParado` / `divergencia-em-massa`: the nightly held the conta whole, and only
 *    a requested run passes its gate — with the lowering box ticked or not;
 *  - `lojaIntegradaPrecoNaoBaixado`: lowerings no run may send without the box — so it counts only
 *    for a request WITH `permitirBaixar`.
 *
 * Never `nao-converge` (no request makes those keys converge), never another conta's row.
 *
 * A LEAF: the schemas, the avisos collection and `avisos/avisos.ts` alone, so the operator routes'
 * closure stays free of the package, the context and the credential modules (`estrutura.test.ts`).
 * `db` a parameter, no write, no environment.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { avisoCollection } from '@delfrance/data/admin/collections';
import { MOTIVO_PRECO_PARADO_LI, TIPO_AVISO, chaveDeAviso } from '@delfrance/schemas';

import { chavePrecoNaoBaixadoLi } from '../avisos/avisos';

/**
 * Open exactly as `resolverAviso` reads it: the row exists and has no `resolvidoEm` stamp (absent
 * or `null`).
 */
export function avisoAbertoLi(dados: Readonly<Record<string, unknown>> | undefined): boolean {
  return dados !== undefined && !(Object.hasOwn(dados, 'resolvidoEm') && dados.resolvidoEm != null);
}

/** The document ids of the rows this request answers (module header): one, or two when ticked. */
export function chavesDosAvisosDoPedidoLi(p: {
  readonly contaId: string;
  readonly permitirBaixar: boolean;
}): readonly string[] {
  const divergencia = chaveDeAviso({
    tipo: TIPO_AVISO.lojaIntegradaPrecoParado,
    conta: p.contaId,
    entidade: MOTIVO_PRECO_PARADO_LI.divergenciaEmMassa,
  });
  return p.permitirBaixar ? [divergencia, chavePrecoNaoBaixadoLi(p.contaId)] : [divergencia];
}

/** Is any of those rows open? ONE `getAll` of the one or two rows, masked to `resolvidoEm`. */
export async function pedidoRespondeAvisoAbertoLi(
  db: Firestore,
  p: { readonly contaId: string; readonly permitirBaixar: boolean },
): Promise<boolean> {
  const snaps = await db.getAll(
    ...chavesDosAvisosDoPedidoLi(p).map((chave) => avisoCollection.docRef(db, {}, chave)),
    { fieldMask: ['resolvidoEm'] },
  );
  return snaps.some((snap) => {
    const dados: Readonly<Record<string, unknown>> | undefined = snap.exists
      ? snap.data()
      : undefined;
    return avisoAbertoLi(dados);
  });
}
