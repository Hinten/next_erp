import { describe, expect, it } from 'vitest';

import { AgendaVirtual } from '../agendaVirtual';
import { Cadencia, RAMPA_MS, TAXA_INICIAL, TAXA_MAXIMA, taxaEm } from './cadencia';

/** Take `n` turns at once and return the virtual time each was granted. */
async function turnos(agenda: AgendaVirtual, cadencia: Cadencia, n: number): Promise<number[]> {
  const em: number[] = [];
  await agenda.conduzir(
    Promise.all(
      Array.from({ length: n }, () => cadencia.vez().then(() => void em.push(agenda.agora))),
    ),
  );
  return em;
}

const relogioDe = (agenda: AgendaVirtual) => ({
  agora: () => agenda.agora,
  esperar: (ms: number) => agenda.estacionar('espera', ms, () => undefined),
});

describe('Cadencia', () => {
  it('ramps from the initial rate to the cap and stays there, under 500/s', () => {
    expect(taxaEm(0)).toBe(TAXA_INICIAL);
    expect(taxaEm(RAMPA_MS / 2)).toBe((TAXA_INICIAL + TAXA_MAXIMA) / 2);
    expect(taxaEm(RAMPA_MS)).toBe(TAXA_MAXIMA);
    expect(taxaEm(RAMPA_MS * 10)).toBe(TAXA_MAXIMA);
    expect(TAXA_MAXIMA).toBeLessThan(500);
  });

  it('spaces starts asked for all at once', async () => {
    const agenda = new AgendaVirtual();
    const em = await turnos(agenda, new Cadencia(relogioDe(agenda)), 301);
    expect(em[0]).toBe(0);
    // 300 gaps at ≈150/s, a little faster as the ramp climbs.
    expect(em.at(-1)).toBeGreaterThan(1_950);
    expect(em.at(-1)).toBeLessThan(2_000);
  });

  it('a batch takes the slots of all its writes, at the rate it is given', async () => {
    const agenda = new AgendaVirtual();
    const cadencia = new Cadencia(relogioDe(agenda), () => 1_000);
    const em: number[] = [];
    await agenda.conduzir(
      Promise.all([100, 50, 1].map((n) => cadencia.vez(n).then(() => void em.push(agenda.agora)))),
    );
    expect(em).toEqual([0, 100, 150]);
  });

  it('an idle stretch earns no burst afterwards', async () => {
    const agenda = new AgendaVirtual();
    const cadencia = new Cadencia(relogioDe(agenda));
    await turnos(agenda, cadencia, 1);
    agenda.agora = RAMPA_MS * 2;
    const em = await turnos(agenda, cadencia, 46);
    expect(em.at(-1)! - em[0]!).toBeCloseTo((45 * 1000) / TAXA_MAXIMA, 3);
  });
});
