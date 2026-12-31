import type { DocumentReference, Firestore, Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import { consumirLimite } from './limite';

const ref = {} as DocumentReference;
const expiraEm = { seconds: 1 } as Timestamp;

function banco(usado?: number) {
  const gravados: unknown[] = [];
  const tx = {
    get: async () => ({ get: () => usado }),
    set: (_: unknown, dados: unknown) => gravados.push(dados),
  };
  const db = { runTransaction: (fn: (t: typeof tx) => unknown) => fn(tx) };
  return { db: db as unknown as Firestore, gravados };
}

describe('consumirLimite', () => {
  it('starts a new window at zero', async () => {
    const { db, gravados } = banco();
    expect(await consumirLimite(db, ref, { custo: 3, maximo: 10, expiraEm })).toBe(true);
    expect(gravados).toEqual([{ used: 3, expiraEm }]);
  });

  it('allows exactly the maximum, and spends nothing past it', async () => {
    const cabe = banco(7);
    expect(await consumirLimite(cabe.db, ref, { custo: 3, maximo: 10, expiraEm })).toBe(true);
    expect(cabe.gravados).toEqual([{ used: 10, expiraEm }]);
    const passa = banco(8);
    expect(await consumirLimite(passa.db, ref, { custo: 3, maximo: 10, expiraEm })).toBe(false);
    expect(passa.gravados).toEqual([]);
  });
});
