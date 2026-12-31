import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** A browser nobody clicked yet: `resume` settles only when somebody does. */
let clicar = () => {};
const notas = vi.fn();
class ContextoFalso {
  state = 'suspended';
  currentTime = 0;
  destination = {};
  private pendentes: (() => void)[] = [];
  constructor() {
    clicar = () => {
      this.state = 'running';
      for (const p of this.pendentes) p();
    };
  }
  resume = () => new Promise<void>((resolve) => void this.pendentes.push(resolve));
  createOscillator = () => ({
    frequency: {},
    connect: (n: unknown) => n,
    start: notas,
    stop: () => {},
  });
  createGain = () => ({
    gain: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} },
    connect: (n: unknown) => n,
  });
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  notas.mockClear();
  vi.stubGlobal('AudioContext', ContextoFalso);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('plays once, however many rang before the click', async () => {
  const { tocarSomFilaIa } = await import('./somFilaIa');
  const todos = [1, 2, 3].map(() => tocarSomFilaIa());
  vi.advanceTimersByTime(500);
  clicar();
  await Promise.all(todos);
  expect(notas).toHaveBeenCalledTimes(2);
});

it('says nothing about a customer of hours ago, and rings for the next one', async () => {
  const { tocarSomFilaIa } = await import('./somFilaIa');
  const velho = tocarSomFilaIa();
  vi.advanceTimersByTime(3_600_000);
  clicar();
  await velho;
  expect(notas).not.toHaveBeenCalled();
  await tocarSomFilaIa();
  expect(notas).toHaveBeenCalledTimes(2);
});
