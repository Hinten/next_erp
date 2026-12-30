import {
  FieldValue,
  Timestamp,
  type DocumentReference,
  type Firestore,
} from 'firebase-admin/firestore';
import { custoParaLimiteUsd } from '@delfrance/ai';
import { dataCivilNoFuso } from '@delfrance/core/datetime';
import { consumirLimite } from '@delfrance/data/admin';
import { limiteIaCollection } from '@delfrance/data/admin/collections';
import { expiraEmApos, type UsoTurnoIa } from '@delfrance/schemas';

const HORA_MS = 3_600_000;
/** The day of a limit is the shop's, whatever the server's clock. */
const dia = (agora: number) => dataCivilNoFuso(agora, 'America/Sao_Paulo');
/** After its window, and long enough to look at when someone asks why. */
export const expiraContador = (agora: number) => Timestamp.fromDate(expiraEmApos(agora, 2));

const contador = (db: Firestore, id: string) => limiteIaCollection.docRef(db, {}, id);

/** Per conversa, which is one customer in one account. A new session does not reset them. */
export const contadoresDeTurnos = (
  db: Firestore,
  conversaId: string,
  agora: number,
): { hora: DocumentReference; dia: DocumentReference } => ({
  hora: contador(db, `turnosHora-${conversaId}-${Math.floor(agora / HORA_MS)}`),
  dia: contador(db, `turnosDia-${conversaId}-${dia(agora)}`),
});

/** False when the customer has no seconds of audio left today. */
export const consumirAudio = (
  db: Firestore,
  conversaId: string,
  { segundos, maximo, agora }: { segundos: number; maximo: number; agora: number },
): Promise<boolean> =>
  consumirLimite(db, contador(db, `audio-${conversaId}-${dia(agora)}`), {
    custo: segundos,
    maximo,
    expiraEm: expiraContador(agora),
  });

const gastoDoDia = (db: Firestore, agora: number) => contador(db, `gasto-${dia(agora)}`);

/** Dollars spent today by every account. Read outside the turn's transaction: the turns
 * running at this moment may go a little past the limit, which is a last resort. */
export async function gastoHoje(db: Firestore, agora: number): Promise<number> {
  return Number((await gastoDoDia(db, agora).get()).get('used') ?? 0);
}

export async function somarGasto(
  db: Firestore,
  { modelo, uso, agora }: { modelo: string; uso: UsoTurnoIa; agora: number },
): Promise<void> {
  const custo = custoParaLimiteUsd(modelo, uso);
  if (custo === 0) return;
  await gastoDoDia(db, agora).set(
    { used: FieldValue.increment(custo), expiraEm: expiraContador(agora) },
    { merge: true },
  );
}
