import type { Firestore } from 'firebase-admin/firestore';
import { isGrpcStatusError } from '@delfrance/data/admin';
import { controleIaCollection, conversaCollection } from '@delfrance/data/admin/collections';
import { bloqueioTurno, MOTIVO_TRANSFERENCIA_IA } from '@delfrance/schemas';
import { chamarPessoa, fecharTurnoMorto } from './processarTurno';
import { lerConfigIa } from './sessao';

const MAX_POR_VEZ = 200;

export interface ResultadoVarredura {
  vistas: number;
  /** Sessions that now wait for a person. */
  transferidas: number;
  erros: { conversaId: string; codigo: string }[];
}

/**
 * Calls a person for every customer message whose turn never finished: a lost task, a
 * worker that died, a queue that is off. Without it the customer would wait for nobody.
 */
export async function varrerTurnosIa(
  db: Firestore,
  agora = Date.now(),
): Promise<ResultadoVarredura> {
  const { docs } = await controleIaCollection
    .groupQuery(db)
    .where('prazoTurno', '<', agora)
    .orderBy('prazoTurno')
    .limit(MAX_POR_VEZ)
    .get();
  const resultado: ResultadoVarredura = { vistas: docs.length, transferidas: 0, erros: [] };
  for (const { ref } of docs) {
    const conversaRef = ref.parent.parent!;
    const conversaId = conversaRef.id;
    try {
      const transferiu = await db.runTransaction(async (tx) => {
        const [controleSnap, conversaSnap] = await tx.getAll(ref, conversaRef);
        if (!controleSnap?.exists) return false;
        const controle = controleIaCollection.parseRead(controleSnap.data());
        if (controle.prazoTurno === null || controle.prazoTurno >= agora) return false;
        // Late, but still at it: it will finish or its lease will end.
        if (controle.lease && controle.lease.ate > agora) return false;
        const conversa = conversaSnap?.exists
          ? conversaCollection.parseRead(conversaSnap.data())
          : null;
        const config = await lerConfigIa(tx, db);
        fecharTurnoMorto(tx, db, conversaId, controle, agora);
        tx.update(ref, controleIaCollection.parseMerge({ prazoTurno: null, lease: null }));
        if (
          !conversa ||
          conversa.atendimentoIa?.sessaoId !== controle.sessaoId ||
          bloqueioTurno({ config, conversa })
        )
          return false;
        chamarPessoa(
          tx,
          db,
          conversaId,
          { config, conversa },
          { motivo: MOTIVO_TRANSFERENCIA_IA.falhaTecnica, resumo: null, agora },
        );
        return true;
      });
      if (transferiu) resultado.transferidas++;
    } catch (err) {
      // One conversa that fails must not hold the others; the next run tries it again.
      if (!isGrpcStatusError(err)) throw err;
      resultado.erros.push({ conversaId, codigo: String(err.code) });
    }
  }
  return resultado;
}
