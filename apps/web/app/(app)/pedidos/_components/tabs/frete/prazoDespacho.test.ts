import { describe, expect, it } from 'vitest';
import { prazoDespachoManual } from './prazoDespacho';

describe('prazoDespachoManual in browser local time', () => {
  it.each([
    ['before noon', new Date(2026, 0, 5, 11, 59, 59, 999), new Date(2026, 0, 5, 16)],
    ['noon', new Date(2026, 0, 5, 12), new Date(2026, 0, 6, 16)],
    ['after noon', new Date(2026, 0, 5, 12, 1), new Date(2026, 0, 6, 16)],
    ['Friday before DST in New York', new Date(2026, 2, 6, 15), new Date(2026, 2, 9, 16)],
    ['Saturday morning', new Date(2026, 0, 10, 10), new Date(2026, 0, 12, 16)],
    ['holiday Monday', new Date(2026, 8, 4, 12), new Date(2026, 8, 8, 16)],
    ['Black Awareness Day', new Date(2026, 10, 20, 9), new Date(2026, 10, 23, 16)],
    ['Good Friday', new Date(2026, 3, 2, 12), new Date(2026, 3, 6, 16)],
    ['Good Friday in March', new Date(2027, 2, 26, 9), new Date(2027, 2, 29, 16)],
    ['Carnival Tuesday', new Date(2026, 1, 17, 9), new Date(2026, 1, 17, 16)],
    ['New Year and weekend', new Date(2026, 11, 31, 23), new Date(2027, 0, 4, 16)],
  ] as const)('%s', (_, now, expected) => {
    expect(prazoDespachoManual(now)).toEqual(expected);
  });
});
