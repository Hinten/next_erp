import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { consoleProgress, PROGRESS_INTERVAL_MS, progressLine } from './progress';

describe('per-phase progress lines', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps printing while a phase waits on one call, then reports count, time and rate', async () => {
    const lines: string[] = [];
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running = consoleProgress((l) => lines.push(l)).phase('chat', null, async (advance) => {
      advance(300);
      await gate;
      return 'ok';
    });
    await vi.advanceTimersByTimeAsync(2 * PROGRESS_INTERVAL_MS);
    expect(lines).toEqual([
      '[whatsapp-contato-cliente] chat: início',
      '[whatsapp-contato-cliente] chat: 300 docs · 0m15s · 20/s',
      '[whatsapp-contato-cliente] chat: 300 docs · 0m30s · 10/s',
    ]);
    release();
    expect(await running).toBe('ok');
    expect(lines.at(-1)).toBe(
      '[whatsapp-contato-cliente] chat: 300 docs · 0m30s · 10/s · concluída',
    );
    await vi.advanceTimersByTimeAsync(PROGRESS_INTERVAL_MS);
    expect(lines).toHaveLength(4);
  });

  it('marks a failed phase and rethrows its error unchanged', async () => {
    const lines: string[] = [];
    const failure = new RangeError('UNAVAILABLE');
    await expect(
      consoleProgress((l) => lines.push(l)).phase('censo', 5, () => Promise.reject(failure)),
    ).rejects.toBe(failure);
    expect(lines[0]).toContain('censo: início (5 docs)');
    expect(lines.at(-1)).toContain('INTERROMPIDA');
  });

  it('prints done/total and a decimal for slow rates', () => {
    expect(progressLine('censo', 32, 1000, 64_000)).toBe('censo: 32/1000 docs · 1m04s · 0.5/s');
  });
});
