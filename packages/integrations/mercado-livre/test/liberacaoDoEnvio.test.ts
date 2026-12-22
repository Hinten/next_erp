import { describe, expect, it } from 'vitest';

import { liberacaoDoEnvio } from '../src/shipmentFields';
import { mlShipmentSchema } from '../src/types';

/** Parse through the real schema, so a field the schema drops would read null here too. */
function envio(body: Record<string, unknown>) {
  return mlShipmentSchema.parse({ id: 48815491032, ...body });
}

describe('liberacaoDoEnvio — a shipment ML holds for a later day', () => {
  it('pending + buffered is retained, and buffering.date is the release instant', () => {
    // Shape from ML's "Mercado Envios 2" page (Consultar a data de envio do produto).
    const r = liberacaoDoEnvio(
      envio({
        status: 'pending',
        substatus: 'buffered',
        lead_time: { buffering: { date: '2020-10-21T20:18:26.000Z' } },
      }),
    );
    expect(r).toEqual({ retido: true, liberacaoMs: Date.UTC(2020, 9, 21, 20, 18, 26) });
  });

  it('honours the offset of the date, not the process timezone', () => {
    const r = liberacaoDoEnvio(
      envio({
        status: 'pending',
        substatus: 'buffered',
        lead_time: { buffering: { date: '2026-12-18T00:00:00.000-03:00' } },
      }),
    );
    expect(r.liberacaoMs).toBe(Date.UTC(2026, 11, 18, 3, 0, 0));
  });

  it('retained with no usable date → liberacaoMs null (absent, null, garbage)', () => {
    for (const lead_time of [
      undefined,
      null,
      { buffering: null },
      { buffering: { date: null } },
      { buffering: { date: 'amanhã' } },
    ]) {
      const r = liberacaoDoEnvio(envio({ status: 'pending', substatus: 'buffered', lead_time }));
      expect(r).toEqual({ retido: true, liberacaoMs: null });
    }
  });

  it('near-misses are NOT retained: other pending substatuses publish no release date', () => {
    const date = { buffering: { date: '2026-12-18T13:00:00.000-03:00' } };
    for (const [status, substatus] of [
      ['pending', 'manufacturing'],
      ['pending', 'creating_route'],
      ['pending', null],
      ['handling', 'buffered'],
      ['ready_to_ship', 'invoice_pending'],
    ] as const) {
      expect(liberacaoDoEnvio(envio({ status, substatus, lead_time: date })).retido).toBe(false);
    }
  });
});
