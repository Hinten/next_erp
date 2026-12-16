import type {
  CollectionReference,
  DocumentData,
  DocumentReference,
  Firestore,
  QuerySnapshot,
} from 'firebase-admin/firestore';

import {
  cartaCorrecaoCollection,
  counterCollection,
  nfev4Collection,
  operacaoCollection,
  pedidoCollection,
} from '@delfrance/data/admin/collections';
import {
  PEDIDO_COUNTER_DOC_ID,
  buildPedidoDesvinculoSeed,
  mintNumeros,
  operacaoNumeroPrefix,
  registrarNfeDesvinculada,
} from '@delfrance/data/pedido';
import { isBloqueada } from '@delfrance/integrations-nfe';
import {
  ESTADO_ENVI_NFE_MSG,
  ESTADO_NFE,
  idFromRefOrNull,
  motivoNaoDesvincularNfe,
  nfeDesvinculadaSchema,
  pedidoCopiaDesvinculoId,
  toOuterRef,
  type NotaFiscalEletronica,
} from '@delfrance/schemas';

import { epecPendenteDeConciliacao } from './epec';
import { NFeDesvinculoError, NFeOrchestratorError, NFePedidoNotFoundError } from './errors';

/**
 * The CC-e subcollection apps/nfe writes (`cartaCorrecaoMeta`). Always read
 * inside the move's transaction, listed or not: a carta reserved between the
 * pre-read and the transaction is then seen there, and refused.
 */
export const SUBCOLECAO_CARTA_CORRECAO = 'cartacorrecao';
/**
 * The legacy Flutter CC-e subcollection, still present in the imported corpus
 * until `tools/migrations/src/2026-12-cce-cartacorrecao` runs (#1681). Nothing
 * writes it any more, so it is read only when the pre-read lists it.
 */
export const SUBCOLECAO_CCE_LEGADA = 'cce';
const SUBCOLECOES_CONHECIDAS: ReadonlySet<string> = new Set([
  SUBCOLECAO_CARTA_CORRECAO,
  SUBCOLECAO_CCE_LEGADA,
]);

/**
 * CC-e records the move refuses to carry: a reservation whose send may be in
 * flight (`aguardandoEnvio`), or one awaiting its `cce-vinculo` re-check
 * (`aguardandoVinculo`). Both processes address the record by
 * `{pedidoId, nfeId}`, so they would lose it once it moved.
 */
const ESTADOS_CCE_PENDENTES: ReadonlySet<unknown> = new Set([
  ESTADO_ENVI_NFE_MSG.aguardandoEnvio,
  ESTADO_ENVI_NFE_MSG.aguardandoVinculo,
]);

/**
 * Most CC-e records one move carries. Each is a set + a delete, so 200 keeps
 * the transaction far below Firestore's 500-write cap with room for the copy,
 * the counter, the NF-e and the original. SEFAZ allows 20 sequences per NF-e,
 * so only a corpus of failed legacy attempts could ever approach it.
 */
const MAX_REGISTROS_CCE = 200;

export interface DesvincularNFeArgs {
  pedidoId: string;
  nfeId: string;
  /** The chave the operator confirmed — the slot must still hold it. */
  chave: string;
  /** The verified caller's uid, recorded on the original. */
  uid: string;
  /** µs since epoch; injectable for tests. */
  agoraUs?: number;
}

export interface DesvincularNFeResult {
  pedidoCopiaId: string;
  numeroCopia: string | null;
  chave: string;
  /** `true` when this NF-e had already been moved: nothing was written. */
  reused: boolean;
}

/**
 * "Desvincular NF-e" — move a pedido's NF-e (and its CC-e records) onto a new
 * `cancelado` copy pedido, so the original's slot empties and it can be
 * re-emitted with a new número. The copy keeps the note retained, printable
 * and cancellable; when SEFAZ refused the cancelamento it is the origin of the
 * devolução (`buildPedidoDesvinculoSeed` says what it keeps and drops).
 *
 * ONE Admin transaction, all or nothing (root CLAUDE.md rule 7, class A):
 * the copy, the counter bump, the NF-e and every CC-e record at the new path,
 * their deletion at the old one and the original's `nfesDesvinculadas` commit
 * together or not at all, and every decision is re-derived from the
 * transaction's own reads. No SEFAZ call and no Storage object is involved (the
 * DANFE renders from `xml_nfe_proc`), and the triggers on the pedido and the
 * NF-e fire only after the commit, so they see the final state.
 *
 * ⚠️ "After the commit" is not "before the next write". The emptied slot is
 * exactly where the operator re-emits, and the delete's cascade
 * (`apps/functions/src/nfe/onNfeDeleted.ts`) can run after the replacement note
 * lands. That cascade therefore never deletes the slot itself and leaves a slot
 * that holds a document alone (#2511); this move leaves it nothing to sweep, as
 * the CC-e records go in this same transaction.
 *
 * The copy id is deterministic — `desvinc-<chave>` — so a retried call whose
 * first answer was lost finds the copy holding the note and returns it
 * `reused`, and a late cancelamento of the moved note can follow it there
 * (`cancelar.ts`).
 *
 * Refused with {@link NFeDesvinculoError} (409): the slot holds another chave,
 * SEFAZ may still be working on the note, a carta de correção is pending, the
 * pedido is itself a copy, or the NF-e doc has a subcollection the move does
 * not know. A missing pedido or NF-e is {@link NFePedidoNotFoundError} (404).
 */
export async function desvincularNFe(
  fs: Firestore,
  args: DesvincularNFeArgs,
): Promise<DesvincularNFeResult> {
  const { pedidoId, nfeId, chave, uid } = args;
  console.debug(`[nfe/orchestrator] desvincularNFe pedidoId='${pedidoId}' nfeId='${nfeId}'`);

  const pedidoRef = pedidoCollection.docRef(fs, {}, pedidoId);
  const nfeRef = nfev4Collection.docRef(fs, { pedidoId }, nfeId);
  const copiaId = pedidoCopiaDesvinculoId(chave);
  const copiaRef = pedidoCollection.docRef(fs, {}, copiaId);
  const copiaNfeRef = nfev4Collection.docRef(fs, { pedidoId: copiaId }, nfeId);
  const counterRef = counterCollection.docRef(fs, {}, PEDIDO_COUNTER_DOC_ID);

  // Pre-read, outside the transaction: which subcollections the NF-e doc has.
  // A transaction cannot list collections. An unknown one is refused here, so
  // nothing is orphaned; the known ones are read again inside the transaction.
  const subcolecoes = await nfeRef.listCollections();
  const desconhecidas = subcolecoes
    .map((c) => c.id)
    .filter((id) => !SUBCOLECOES_CONHECIDAS.has(id));
  if (desconhecidas.length > 0) {
    throw new NFeDesvinculoError(
      `A NF-e tem registros que o ERP não sabe mover (${desconhecidas.join(', ')}). ` +
        'Nada foi alterado.',
      'NFE_SUBCOLECAO_DESCONHECIDA',
    );
  }
  const colecoesCce: CollectionReference[] = [
    cartaCorrecaoCollection.ref(fs, { pedidoId, nfeId }),
    ...subcolecoes.filter((c) => c.id === SUBCOLECAO_CCE_LEGADA),
  ];

  return fs.runTransaction(async (tx) => {
    // Every read first (Firestore requires reads before writes).
    const [pedidoSnap, nfeSnap, copiaSnap, copiaNfeSnap, counterSnap] = await tx.getAll(
      pedidoRef,
      nfeRef,
      copiaRef,
      copiaNfeRef,
      counterRef,
    );
    const registrosCce: Array<{ nome: string; snap: QuerySnapshot }> = [];
    for (const colecao of colecoesCce) {
      registrosCce.push({ nome: colecao.id, snap: await tx.get(colecao) });
    }

    // Already moved: the copy exists and holds this very note. A re-click after
    // a lost answer lands here — whatever the original's slot holds by now.
    if (copiaSnap!.exists) {
      const naCopia = copiaNfeSnap!.data() as Partial<NotaFiscalEletronica> | undefined;
      if (naCopia?.chave === chave) {
        return {
          pedidoCopiaId: copiaId,
          numeroCopia: textoOuNull(copiaSnap!.get('numero')),
          chave,
          reused: true,
        };
      }
      throw new NFeDesvinculoError(
        `O pedido ${copiaId} já existe e não guarda esta NF-e. Nada foi alterado.`,
        'COPIA_INCONSISTENTE',
      );
    }

    if (!pedidoSnap!.exists) throw new NFePedidoNotFoundError(pedidoId);
    if (!nfeSnap!.exists) throw new NFePedidoNotFoundError(pedidoId);
    const pedido = pedidoSnap!.data() as Record<string, unknown>;
    const nota = nfeSnap!.data() as NotaFiscalEletronica;

    if (nota.chave !== chave) {
      throw new NFeDesvinculoError(
        'A NF-e deste pedido mudou desde que você confirmou (outra chave de acesso). ' +
          'Atualize a página e confira antes de desvincular.',
        'NFE_ALTERADA',
      );
    }
    if (pedido.nfeDesvinculadaDe != null) {
      throw new NFeDesvinculoError(
        'Este pedido é a cópia que guarda uma NF-e desvinculada: ela já está separada do ' +
          'pedido original e não pode ser desvinculada de novo.',
        'PEDIDO_E_COPIA',
      );
    }
    const motivo = motivoNaoDesvincularNfe(nota) ?? motivoServidor(nota);
    if (motivo) throw new NFeDesvinculoError(motivo, 'NFE_EM_PROCESSAMENTO');

    let totalCce = 0;
    for (const { snap } of registrosCce) {
      totalCce += snap.size;
      if (snap.docs.some((d) => ESTADOS_CCE_PENDENTES.has(d.get('estado')))) {
        throw new NFeDesvinculoError(
          'Há uma carta de correção desta NF-e em andamento na SEFAZ. Aguarde o resultado ' +
            'antes de desvincular.',
          'CCE_PENDENTE',
        );
      }
    }
    if (totalCce > MAX_REGISTROS_CCE) {
      throw new NFeDesvinculoError(
        `A NF-e tem ${totalCce} registros de carta de correção, mais do que o ERP move de ` +
          'uma vez. Nada foi alterado.',
        'NFE_SUBCOLECAO_DESCONHECIDA',
      );
    }

    // The copy's número, from the same global sequence the browser uses.
    const operacaoId = idFromRefOrNull(pedido.operacaoPedidoOuterRef);
    let operacaoNome: string | null = null;
    if (operacaoId) {
      const operacaoSnap = await tx.get(operacaoCollection.docRef(fs, {}, operacaoId));
      operacaoNome = textoOuNull(operacaoSnap.get('nome'));
    }
    const counterDoc = counterSnap!.exists
      ? (counterSnap!.data() as Record<string, unknown>)
      : null;
    const { numeros, counterOp } = mintNumeros(counterDoc, [operacaoNumeroPrefix(operacaoNome)]);
    // `mintNumeros` always answers a `set` of `{ value }`; narrowed for the type.
    if (counterOp.type !== 'set') {
      throw new NFeOrchestratorError(`mintNumeros answered a '${counterOp.type}' counter op.`);
    }
    const numeroCopia = numeros[0]!;
    const agoraUs = args.agoraUs ?? Date.now() * 1000;

    const seed = buildPedidoDesvinculoSeed(pedido, {
      numero: numeroCopia,
      originalId: pedidoId,
      agoraUs,
    });
    const copia = pedidoCollection.parseRead(seed, copiaRef.path) as DocumentData;
    const entrada = nfeDesvinculadaSchema.parse({
      pedidoOuterRef: toOuterRef(copiaRef.path),
      nfeId,
      chave,
      numeracao: typeof nota.numeracao === 'number' ? nota.numeracao : null,
      serie: typeof nota.serie === 'number' ? nota.serie : null,
      estadoNfe: nota.estado,
      em: agoraUs,
      usuarioOuterRef: toOuterRef(`usuarios/${uid}`),
    });

    // Writes. The NF-e and the CC-e records move VERBATIM (`data()` round-trips
    // Timestamps and every legacy field), never through a parse.
    tx.create(copiaRef, copia);
    tx.set(counterRef, counterCollection.parse(counterOp.data) as DocumentData);
    tx.set(copiaNfeRef, nfeSnap!.data() as DocumentData);
    for (const { nome, snap } of registrosCce) {
      for (const registro of snap.docs) {
        tx.set(destinoDoRegistro(fs, copiaId, nfeId, nome, registro.id), registro.data());
        tx.delete(registro.ref);
      }
    }
    tx.delete(nfeRef);
    tx.update(
      pedidoRef,
      pedidoCollection.parseMerge({
        nfesDesvinculadas: registrarNfeDesvinculada(pedido.nfesDesvinculadas, entrada),
      }) as DocumentData,
    );

    return { pedidoCopiaId: copiaId, numeroCopia, chave, reused: false };
  });
}

/**
 * The refusals only this app can judge, on a note the shared rule
 * (`motivoNaoDesvincularNfe`) already let through. pt-BR, shown as is.
 */
function motivoServidor(nota: NotaFiscalEletronica): string | null {
  const falhou = nota.estado === ESTADO_NFE.rejeitada || nota.estado === ESTADO_NFE.error;
  if (falhou && isBloqueada(nota.cStat)) {
    return (
      `A SEFAZ pode ter registrado esta NF-e (cStat ${nota.cStat}). Use "Verificar novamente" ` +
      'para saber o resultado antes de desvincular.'
    );
  }
  if (epecPendenteDeConciliacao(nota)) {
    return (
      'Há um EPEC registrado para esta numeração aguardando conciliação manual. ' +
      'Resolva o EPEC antes de desvincular.'
    );
  }
  return null;
}

function destinoDoRegistro(
  fs: Firestore,
  copiaId: string,
  nfeId: string,
  subcolecao: string,
  id: string,
): DocumentReference {
  if (subcolecao === SUBCOLECAO_CARTA_CORRECAO) {
    return cartaCorrecaoCollection.docRef(fs, { pedidoId: copiaId, nfeId }, id);
  }
  // eslint-disable-next-line no-restricted-syntax -- the legacy Flutter `cce` subcollection has no handle (no schema); its docs move verbatim under the same name
  return nfev4Collection.docRef(fs, { pedidoId: copiaId }, nfeId).collection(subcolecao).doc(id);
}

function textoOuNull(valor: unknown): string | null {
  return typeof valor === 'string' && valor !== '' ? valor : null;
}
