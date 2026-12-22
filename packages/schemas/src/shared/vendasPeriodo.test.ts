import { describe, it, expect } from 'vitest';
import {
  janelasVendas,
  limitesTimestampPedido,
  vendasPeriodoConsultaSchema,
} from './vendasPeriodo';

const now = Date.parse('2026-02-12T02:42:01.123Z');
describe('janelasVendas', () => {
  it('uses São Paulo wall time on the current partial day and the same prior date', () => {
    const w = janelasVendas({ inicio: '2026-02-01', fim: '2026-02-11' }, now)!;
    expect(w.horaParcial).toBe('23:42');
    expect(w.atual.fimExclusivoUs).toBe(now * 1000);
    expect(w.anterior?.fimExclusivoUs).toBe(Date.parse('2025-02-12T02:42:01.123Z') * 1000);
    expect(w.atual.inicioUs).toBe(Date.parse('2026-02-01T03:00Z') * 1000);
  });
  it('retains the leap day on either side of a full month and does not duplicate February 28', () => {
    for (const year of [2024, 2025]) {
      const w = janelasVendas(
        { inicio: year + '-02-01', fim: year === 2024 ? '2024-02-29' : '2025-02-28' },
        now,
      )!;
      expect(w.atual.fimExclusivoUs).toEqual(Date.parse(year + '-03-01T03:00Z') * 1000);
      expect(w.anterior?.fimExclusivoUs).toEqual(Date.parse(year - 1 + '-03-01T03:00Z') * 1000);
    }
    expect(janelasVendas({ inicio: '2024-02-29', fim: '2024-02-29' }, now)?.anterior).toBeNull();
    expect(janelasVendas({ inicio: '2024-02-29', fim: '2024-03-03' }, now)?.anterior?.inicio).toBe(
      '2023-03-01',
    );
    expect(janelasVendas({ inicio: '2025-02-28', fim: '2025-02-28' }, now)?.anterior?.fim).toBe(
      '2024-02-28',
    );
  });
  it('rejects invalid, reversed or future dates and extra parameters', () => {
    expect(janelasVendas({ inicio: '2025-02-29', fim: '2025-03-01' }, now)).toBeNull();
    expect(janelasVendas({ inicio: '2025-03-02', fim: '2025-03-01' }, now)).toBeNull();
    expect(janelasVendas({ inicio: '2025-03-02', fim: '2026-02-12' }, now)).toBeNull();
    expect(
      vendasPeriodoConsultaSchema.safeParse({
        inicio: '2025-02-01',
        fim: '2025-02-02',
        uid: 'other',
      }).success,
    ).toBe(false);
  });
  it('seeks both wire units without rounding the microsecond cutoff down', () => {
    expect(limitesTimestampPedido(now * 1000, now * 1000 + 1)).toEqual({
      inicioMs: now,
      fimMs: now + 1,
      inicioUs: now * 1000,
      fimUs: now * 1000 + 1,
    });
  });
});
