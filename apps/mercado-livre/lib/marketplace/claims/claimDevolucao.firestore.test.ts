/**
 * What the offline suite cannot prove about `registrarCodigosDevolucao`: that the
 * real `arrayUnion` keeps every code when two deliveries race, and leaves the rest
 * of the incidente — the resolução and the operator's fields — as it was.
 */
import { randomUUID } from 'node:crypto';
import { incidenteCollection } from '@delfrance/data/admin/collections';
import { describe, expect, it } from 'vitest';

import { getAdminFirestore } from '@/lib/firebase/admin';

import { registrarCodigosDevolucao } from './claimDevolucao';

const EMULATED = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

describe.skipIf(!EMULATED)('registrarCodigosDevolucao (Firestore emulator)', () => {
  it('two racing deliveries keep both codes and touch nothing else', async () => {
    const db = getAdminFirestore();
    const pedidoId = `ped-devolucao-${randomUUID()}`;
    const ref = incidenteCollection.docRef(db, { pedidoId }, 'inc');
    const original = {
      origem: 2,
      tipo: 'returns',
      comentarios: 'nota do operador',
      relogioProvedorUs: 5,
      resolucao: { tipo: 0, valor: 0, data: null, comentarios: null, frete: null },
    };
    await ref.set(original);

    await Promise.all(
      [['40000000001'], ['40000000002', 'AB123456789BR']].map((codigos) =>
        registrarCodigosDevolucao(db, { pedidoId, incidenteId: 'inc', codigos }),
      ),
    );

    const { codigosDevolucao, ...resto } = (await ref.get()).data() as Record<string, unknown>;
    expect([...(codigosDevolucao as string[])].sort()).toEqual([
      '40000000001',
      '40000000002',
      'AB123456789BR',
    ]);
    expect(resto).toEqual(original);
  });

  it('does not create an incidente', async () => {
    const db = getAdminFirestore();
    const pedidoId = `ped-devolucao-${randomUUID()}`;
    const alvo = { pedidoId, incidenteId: 'inc', codigos: ['40000000001'] };
    expect(await registrarCodigosDevolucao(db, alvo)).toBe('sem-incidente');
    expect((await incidenteCollection.docRef(db, { pedidoId }, 'inc').get()).exists).toBe(false);
  });
});
