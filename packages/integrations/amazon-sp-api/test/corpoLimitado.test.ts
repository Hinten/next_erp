import { describe, expect, it, vi } from 'vitest';

import { lerCorpoLimitado } from '../src/corpoLimitado';
import * as barril from '../src/index';
import { falha } from './_helpers/mockFetch';

/*
 * The ONE bounded body reader of the three document modules. Each module's own
 * suite proves its limit and its error class; this one pins the rule itself.
 */

/** A body served one chunk per pull, counting pulls, with a `cancel` spy. */
function emPedacos(pedacos: readonly number[][]) {
  let puxados = 0;
  const cancelar = vi.fn();
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const p = pedacos[puxados];
        puxados += 1;
        if (p === undefined) controller.close();
        else controller.enqueue(new Uint8Array(p));
      },
      cancel: cancelar,
    },
    { highWaterMark: 0 },
  );
  return { res: new Response(stream), cancelar, puxados: () => puxados };
}

const recusa = new RangeError('passou');
const recusar = () => recusa;

describe('lerCorpoLimitado', () => {
  it('★ EXACTLY the limit is read whole and in order, never cancelled', async () => {
    const { res, cancelar } = emPedacos([[1, 2], [3], [4, 5]]);
    expect([...(await lerCorpoLimitado(res, 5, recusar))]).toEqual([1, 2, 3, 4, 5]);
    expect(cancelar).not.toHaveBeenCalled();
  });

  it('★ NEAR-MISS: one byte past it cancels on that chunk, then throws what `recusar` builds', async () => {
    const { res, cancelar, puxados } = emPedacos([[1, 2], [3, 4, 5, 6], [7]]);
    expect(await falha(lerCorpoLimitado(res, 5, recusar))).toBe(recusa);
    expect(cancelar).toHaveBeenCalledTimes(1);
    expect(puxados()).toBe(2);
  });

  it('with `null`, the same body stops at the limit: its first bytes, the stream cancelled', async () => {
    const { res, cancelar, puxados } = emPedacos([[1, 2], [3, 4, 5, 6], [7]]);
    expect([...(await lerCorpoLimitado(res, 5, null))]).toEqual([1, 2, 3, 4, 5]);
    expect(cancelar).toHaveBeenCalledTimes(1);
    expect(puxados()).toBe(2);
  });

  it('no body is zero bytes', async () => {
    expect(await lerCorpoLimitado(new Response(null), 5, recusar)).toHaveLength(0);
  });

  it('is internal: the barrel does not export it', () => {
    expect(Object.keys(barril)).not.toContain('lerCorpoLimitado');
  });
});
