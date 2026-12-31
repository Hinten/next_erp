import { afterEach, expect, it, vi } from 'vitest';
import type * as Admin from '@delfrance/ai/admin';
import { __resetAiModelosCache } from '@delfrance/ai/admin';
import { escolherModelo } from './modelo';

const listar = vi.hoisted(() => vi.fn());
vi.mock('@delfrance/ai/admin', async (original) => ({
  ...(await original<typeof Admin>()),
  createVertexListModelsFn: () => listar,
}));
afterEach(__resetAiModelosCache);

it('keeps the chosen model when the list never comes, and asks again next time', async () => {
  listar.mockReturnValue(new Promise(() => {}));
  const r = await escolherModelo('gemini-escolhido', 5);
  expect(r).toMatchObject({ modelo: 'gemini-escolhido', lista: { fonte: 'fallback' } });
  await escolherModelo('gemini-escolhido', 5);
  expect(listar).toHaveBeenCalledTimes(2);
});
