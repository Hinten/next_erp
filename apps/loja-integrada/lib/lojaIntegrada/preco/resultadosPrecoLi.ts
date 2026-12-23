/**
 * The saved results of the manual price sends (`resultadosPrecoLojaIntegrada`,
 * `packages/schemas/src/resultadoPrecoLojaIntegrada.ts`): the queue's one writer and the route's one
 * reader. Next-free; `db` and the clock are parameters; no environment read, no Loja Integrada call.
 *
 * ## Rule 7 — the FIRST final result wins
 *
 * One document per send, at the send's own task id. Two dispatches of one task can overlap (an
 * abandoned attempt still running, a rare duplicate delivery), and the second one finds the store
 * already changed: written over the first, its "already equal" would hide a price that WAS sent. So:
 *
 *  - no document ⇒ `create` (tier 0), which costs no read;
 *  - a `tentando` one ⇒ replaced by an `update` on the stamp it was read at (tier 1);
 *  - any other ⇒ left as it is.
 *
 * A lost race re-reads and decides again, at most {@link MAX_TENTATIVAS_RESULTADO_PRECO_LI} times.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { resultadoPrecoLojaIntegradaCollection } from '@delfrance/data/admin/collections';
import { isAlreadyExists, isFailedPrecondition } from '@delfrance/data/admin/grpcErrors';
import {
  type LinhaResultadoPrecoLi,
  type ResultadoPrecoLiDoc,
  RETENCAO_RESULTADO_PRECO_LI_DIAS,
  SITUACAO_RESULTADO_PRECO_LI,
  expiraEmApos,
  resultadoPrecoLiSchema,
} from '@delfrance/schemas';

export const MAX_TENTATIVAS_RESULTADO_PRECO_LI = 3;

/** `gravado`; `mantido` = an earlier final result stands; `em-conflito` = lost every race. */
export type DesfechoGravacaoPrecoLi = 'gravado' | 'mantido' | 'em-conflito';

/** Save one attempt's result (module header). A Firestore failure rejects as thrown. */
export async function salvarResultadoPrecoLi(
  db: Firestore,
  chave: string,
  resultado: Omit<ResultadoPrecoLiDoc, 'atualizadoEmMs' | 'expiraEm'>,
  agoraMs: number,
): Promise<DesfechoGravacaoPrecoLi> {
  const ref = resultadoPrecoLojaIntegradaCollection.docRef(db, {}, chave);
  const doc = resultadoPrecoLiSchema.parse({
    ...resultado,
    atualizadoEmMs: agoraMs,
    expiraEm: expiraEmApos(agoraMs, RETENCAO_RESULTADO_PRECO_LI_DIAS),
  });
  try {
    await ref.create(doc);
    return 'gravado';
  } catch (err) {
    if (!isAlreadyExists(err)) throw err;
  }
  for (let n = 1; n < MAX_TENTATIVAS_RESULTADO_PRECO_LI; n += 1) {
    const snap = await ref.get();
    if (!snap.exists || snap.updateTime === undefined) return 'em-conflito';
    if (snap.data()?.['situacao'] !== SITUACAO_RESULTADO_PRECO_LI.tentando) return 'mantido';
    try {
      await ref.update(doc, { lastUpdateTime: snap.updateTime });
      return 'gravado';
    } catch (err) {
      if (!isFailedPrecondition(err)) throw err;
    }
  }
  return 'em-conflito';
}

/** The full price in reais, for the row; the sentence carries the rest. */
const emReais = (centavos: number | null | undefined): number | null =>
  centavos == null ? null : centavos / 100;

/** The results found for `chaves`, in that order: one `getAll` by id, no query. */
export async function lerResultadosPrecoLi(
  db: Firestore,
  chaves: readonly string[],
): Promise<LinhaResultadoPrecoLi[]> {
  const unicas = [...new Set(chaves)];
  if (unicas.length === 0) return [];
  const snaps = await db.getAll(
    ...unicas.map((chave) => resultadoPrecoLojaIntegradaCollection.docRef(db, {}, chave)),
  );
  return snaps.flatMap((snap): LinhaResultadoPrecoLi[] => {
    if (!snap.exists) return [];
    const doc = resultadoPrecoLiSchema.parse(snap.data());
    const foiEnviado = doc.situacao === SITUACAO_RESULTADO_PRECO_LI.enviado;
    return [
      {
        chave: snap.id,
        situacao: doc.situacao,
        motivo: doc.motivo ?? doc.codigo,
        mensagem: doc.mensagem,
        precoAnterior: foiEnviado ? emReais(doc.antes?.cheioCentavos) : null,
        preco: foiEnviado ? emReais(doc.alvo?.cheioCentavos) : null,
      },
    ];
  });
}
