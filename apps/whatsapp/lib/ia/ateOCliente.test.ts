import { expect, it } from 'vitest';
import { ateOCliente } from './processarTurno';

/** Capitals are the shop, small letters the customer. */
const ler = (texto: string, devidas: number | null) =>
  ateOCliente(
    [...texto].map((t) => ({ t, de: t === t.toUpperCase() ? 'loja' : 'cliente' })),
    devidas,
  )
    .map((m) => m.t)
    .join('');

it.each([
  // Sent anyway after b, or stored before it: b still waits.
  ['abL', 1, 'aLb'],
  ['abcL', 2, 'aLbc'],
  ['abLM', 1, 'aLMb'],
  // It answers nothing yet when all of them wait.
  ['aL', 1, 'La'],
  // Never across another answer, and always with one message to answer.
  ['aLbM', 3, 'aLMb'],
  ['abL', 0, 'aLb'],
  // Nothing after the customer: as it is.
  ['aLb', 1, 'aLb'],
  ['L', 1, ''],
  // Shadow mode compares with what the person wrote.
  ['abL', null, 'ab'],
])('%s with %s to answer', (texto, devidas, esperado) => {
  expect(ler(texto, devidas)).toBe(esperado);
});
