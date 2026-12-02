/**
 * #1676 — which CC-e sequences SEFAZ may hold, and the next one to send. The
 * rule is shared by the reservation (apps/nfe) and the legacy import's audit
 * (#1681); these are its tests, moved here with it.
 */
import { describe, expect, it } from 'vitest';

import { ESTADO_ENVI_NFE_MSG } from './enviNfeMsg';
import type { CartaCorrecao } from './cartaCorrecao';
import { ocupaSequencia, proximaSequenciaCce, sequenciaCce } from './cartaCorrecaoSequencia';

const { aguardandoEnvio, aguardandoVinculo, concluido, error } = ESTADO_ENVI_NFE_MSG;
const AGORA = Date.UTC(2026, 11, 2, 15, 0, 0);
const TEXTO = 'Correcao do peso bruto informado no campo de transporte da nota';

/** A stored record, as the soft parser hands it back. */
function reg(id: string, campos: Partial<CartaCorrecao>): CartaCorrecao & { id: string } {
  return {
    xCorrecao: TEXTO,
    nSeqEvento: 1,
    xml_enviado: null,
    xml_retorno: null,
    cStat: null,
    xMotivo: null,
    nProt: null,
    error: null,
    tpEmis: 1,
    proximaConsultaEm: null,
    retries: null,
    envios: null,
    nSeqEventoSefazMax: null,
    xml_proc_evento: null,
    estado: concluido,
    timestamp: AGORA,
    ultima_modificacao: AGORA,
    ...campos,
    id,
  };
}

describe('ocupaSequencia — which records hold their number at SEFAZ', () => {
  it.each([
    ['concluido', { estado: concluido, cStat: '135' }],
    ['aguardandoVinculo', { estado: aguardandoVinculo, cStat: '136' }],
    ['aguardandoEnvio', { estado: aguardandoEnvio, cStat: null }],
    ['an error recording a 573', { estado: error, cStat: '573' }],
    ['a capped 136 (registered, never linked)', { estado: error, cStat: '136' }],
    [
      'an error with NO verdict (a legacy "incerta", a send that died)',
      { estado: error, cStat: null },
    ],
    ['an error with an empty cStat', { estado: error, cStat: '' }],
    [
      'a RE-SEND refused (656) after a takeover — the first send may have registered it',
      { estado: error, cStat: '656', envios: 2 },
    ],
    [
      'a re-check refused after its 136 registered it — it kept the nProt',
      { estado: error, cStat: '656', nProt: '135260000000001' },
    ],
  ] as const)('%s → holds', (_nome, r) => {
    expect(ocupaSequencia(r)).toBe(true);
  });

  it.each([
    ['a SEFAZ rejection (240)', '240'],
    ['a 594 (sequence out of range)', '594'],
    // Near-miss: a 4-digit code CONTAINING 573 is not 573.
    ['a 4-digit cStat that contains 573', '1573'],
  ])('%s → frees the number', (_nome, cStat) => {
    expect(ocupaSequencia({ estado: error, cStat })).toBe(false);
  });

  it('NEAR-MISS: a refusal of the ONLY send (envios 1, no nProt, empty nProt) frees the number', () => {
    expect(ocupaSequencia({ estado: error, cStat: '656', envios: 1, nProt: null })).toBe(false);
    expect(ocupaSequencia({ estado: error, cStat: '656', envios: null, nProt: '' })).toBe(false);
  });
});

describe('proximaSequenciaCce — a MAX, never a count', () => {
  it('starts at 1', () => {
    expect(proximaSequenciaCce([])).toBe(1);
  });

  it('a legacy corpus with a gap (seq 1 and 3 imported, 2 unreadable) → 4, where count + 1 is the held 3', () => {
    const registros = [reg('legA', { nSeqEvento: 1 }), reg('legB', { nSeqEvento: 3 })];
    expect(proximaSequenciaCce(registros)).toBe(4);
    expect(registros.length + 1).toBe(3); // what the old count produced
  });

  it('an unknown-outcome error above them is skipped too; a SEFAZ rejection above them is not', () => {
    expect(
      proximaSequenciaCce([
        reg('a', { nSeqEvento: 2 }),
        reg('b', { nSeqEvento: 5, estado: error }),
      ]),
    ).toBe(6);
    expect(
      proximaSequenciaCce([
        reg('a', { nSeqEvento: 2 }),
        reg('b', { nSeqEvento: 5, estado: error, cStat: '240' }),
      ]),
    ).toBe(3);
  });

  it('starts above the highest sequence a consSit showed (nSeqEventoSefazMax), even on a rejected record', () => {
    expect(
      proximaSequenciaCce([
        reg('a', { nSeqEvento: 1 }),
        reg('b', { nSeqEvento: 2, estado: error, cStat: '573', nSeqEventoSefazMax: 7 }),
      ]),
    ).toBe(8);
  });

  it('ignores a record whose nSeqEvento is unusable', () => {
    expect(
      proximaSequenciaCce([
        reg('a', { nSeqEvento: 2 }),
        reg('b', { nSeqEvento: '9' as unknown as number }),
        reg('c', { nSeqEvento: 0 }),
      ]),
    ).toBe(3);
  });
});

describe('sequenciaCce — a usable stored sequence, or null', () => {
  it.each([
    [1, 1],
    [20, 20],
    [0, null],
    [-1, null],
    [1.5, null],
    ['3', null],
    [null, null],
  ] as const)('%s → %s', (n, esperado) => {
    expect(sequenciaCce({ nSeqEvento: n as unknown as number })).toBe(esperado);
  });
});
