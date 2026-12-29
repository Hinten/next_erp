/**
 * The one query of the price progress and its index (root rule 1): Firestore Enterprise runs it
 * without one, as a full scan of the collection at every refresh of a card, and nothing fails.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

import { FakeDb, asDb } from '../testing/fakeDb';
import { consultaAtualizacaoMaisNova } from './situacaoPrecoLi';

it('the conta’s newest request rides a declared index: the filter, then the order', async () => {
  const db = new FakeDb();
  await consultaAtualizacaoMaisNova(asDb(db), 'C1').get();
  const [consulta] = db.consultas;
  expect(db.consultas).toHaveLength(1);
  expect(consulta?.filtros.map((f) => [f[0], f[1]])).toEqual([['contaId', '==']]);
  expect(consulta?.ordens.map(([campo, sentido]) => [campo, sentido])).toEqual([
    ['pedidoEmMs', 'desc'],
  ]);

  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(resolve(dir, 'pnpm-workspace.yaml'))) {
    if (dir === dirname(dir)) throw new Error('no pnpm-workspace.yaml above this test');
    dir = dirname(dir);
  }
  const { indexes } = JSON.parse(readFileSync(resolve(dir, 'firestore.indexes.json'), 'utf8')) as {
    indexes: { collectionGroup: string; queryScope: string; fields: unknown[] }[];
  };
  expect(
    indexes
      .filter((i) => i.collectionGroup === consulta?.colecao && i.queryScope === 'COLLECTION')
      .map((i) => i.fields),
  ).toContainEqual([
    { fieldPath: 'contaId', order: 'ASCENDING' },
    { fieldPath: 'pedidoEmMs', order: 'DESCENDING' },
  ]);
});
