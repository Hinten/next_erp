/**
 * #1676 — the CC-e sequence reservation: the pure decisions, then the three
 * transactions under the SHARED optimistic-concurrency engine
 * (`@delfrance/data/testing`, via `test/helpers/occFirestore.ts`), where a run
 * held at its commit must abort, re-run its callback and decide again on the
 * fresh snapshot (root `CLAUDE.md` rule 7).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { deferred } from '@delfrance/data/testing';
import { ESTADO_ENVI_NFE_MSG, ESTADO_NFE, type CartaCorrecao } from '@delfrance/schemas';

import {
  CCE_RESERVA_ORFA_MS,
  decidirReservaCce,
  gravarDesfechoCce,
  idReservaCce,
  MAX_ENVIOS_CCE,
  ocupaSequencia,
  proximaSequenciaCce,
  proximoSufixoCce,
  type RegistroCce,
  reservaOrfa,
  reservarSequenciaCce,
  retomarReservaCce,
} from '../../../lib/nfe/orchestrator/carta-correcao-reserva';
import { NFeCartaCorrecaoError, NFeOrchestratorError } from '../../../lib/nfe/orchestrator/errors';
import { FirestoreOcc } from '../../helpers/occFirestore';

const { aguardandoEnvio, aguardandoVinculo, concluido, error } = ESTADO_ENVI_NFE_MSG;
const AGORA = Date.UTC(2026, 11, 2, 15, 0, 0);
const TEXTO = 'Correcao do peso bruto informado no campo de transporte da nota';
const OUTRO = 'Correcao do endereco de entrega informado nas observacoes da nota';

const CHAVE = '35260514200166000187550010000000071000000018';
const NFE = 'pedidos/PED-1/nfev4/s1';
const COL = `${NFE}/cartacorrecao`;
const CTX = { pedidoId: 'PED-1', nfeId: 's1' };
const ARGS = { xCorrecao: TEXTO, chave: CHAVE, filialId: 'F-1', tpEmis: 1 };

/** A stored record, as the soft parser hands it back. */
function reg(id: string, campos: Partial<CartaCorrecao>): RegistroCce {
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

function nfeAprovada(): Record<string, unknown> {
  return { estado: ESTADO_NFE.aprovada, chave: CHAVE, filialId: 'F-1', tpEmis: 1 };
}

function dadosDe(r: RegistroCce): Record<string, unknown> {
  const { id: _id, ...dados } = r;
  return dados;
}

afterEach(() => {
  vi.useRealTimers();
});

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

describe('the deterministic id', () => {
  it('pads the sequence to two digits', () => {
    expect(idReservaCce(1, 0)).toBe('cce-01-0');
    expect(idReservaCce(12, 3)).toBe('cce-12-3');
  });

  it('the next suffix is one above the highest stored at that sequence', () => {
    const ids = ['cce-02-0', 'cce-02-3', 'cce-02-x', 'cce-12-9', 'Xb7autoId', 'cce-2-7'];
    expect(proximoSufixoCce(ids, 2)).toBe(4);
    expect(proximoSufixoCce(ids, 12)).toBe(10);
    expect(proximoSufixoCce(ids, 3)).toBe(0);
  });
});

describe('reservaOrfa — the ms stamp, never Date.parse (#1653)', () => {
  it.each([
    ['1 minute old', AGORA - 60_000, false],
    ['one ms short of the grace', AGORA - CCE_RESERVA_ORFA_MS + 1, false],
    ['exactly the grace', AGORA - CCE_RESERVA_ORFA_MS, true],
    ['11 minutes old', AGORA - 11 * 60_000, true],
    ['a minute in the future (clock skew)', AGORA + 60_000, false],
    ['far in the future (no skew is that large)', AGORA + CCE_RESERVA_ORFA_MS + 1, true],
    ['no stamp', null, true],
  ] as const)('%s → orphan=%s', (_nome, stamp, esperado) => {
    expect(reservaOrfa({ ultima_modificacao: stamp }, AGORA)).toBe(esperado);
  });
});

describe('decidirReservaCce', () => {
  it('nothing stored → reserve seq 1 as cce-01-0', () => {
    expect(decidirReservaCce([], TEXTO, AGORA)).toEqual({
      tipo: 'reservar',
      nSeqEvento: 1,
      id: 'cce-01-0',
      esgotada: null,
    });
  });

  it('a FRESH reservation in flight answers the request, whatever the text', () => {
    const emVoo = reg('cce-02-0', { nSeqEvento: 2, estado: aguardandoEnvio, envios: 1 });
    expect(decidirReservaCce([emVoo], TEXTO, AGORA)).toEqual({
      tipo: 'em-andamento',
      registro: emVoo,
    });
    expect(decidirReservaCce([emVoo], OUTRO, AGORA)).toEqual({
      tipo: 'em-andamento',
      registro: emVoo,
    });
  });

  it('an ORPHAN of the same text is taken over; of another text it still blocks (MOC §5.10)', () => {
    const orfa = reg('cce-02-0', {
      nSeqEvento: 2,
      estado: aguardandoEnvio,
      envios: 1,
      ultima_modificacao: AGORA - 11 * 60_000,
    });
    expect(decidirReservaCce([orfa], TEXTO, AGORA)).toEqual({ tipo: 'retomar', registro: orfa });
    expect(decidirReservaCce([orfa], OUTRO, AGORA)).toEqual({
      tipo: 'em-andamento',
      registro: orfa,
    });
  });

  it('an orphan of the same text out of attempts is closed and replaced at the next sequence', () => {
    const orfa = reg('cce-02-0', {
      nSeqEvento: 2,
      estado: aguardandoEnvio,
      envios: MAX_ENVIOS_CCE,
      ultima_modificacao: AGORA - 11 * 60_000,
    });
    expect(decidirReservaCce([reg('a', { nSeqEvento: 1 }), orfa], TEXTO, AGORA)).toEqual({
      tipo: 'reservar',
      nSeqEvento: 3,
      id: 'cce-03-0',
      esgotada: orfa,
    });
    // Near-miss: one attempt short of the cap is still a takeover.
    const quase = { ...orfa, envios: MAX_ENVIOS_CCE - 1 };
    expect(decidirReservaCce([quase], TEXTO, AGORA).tipo).toBe('retomar');
  });

  it('the latest registered carta with this same text is reused', () => {
    const ultima = reg('cce-02-0', { nSeqEvento: 2, xCorrecao: TEXTO, envios: 1 });
    expect(
      decidirReservaCce([reg('a', { nSeqEvento: 1, xCorrecao: OUTRO }), ultima], TEXTO, AGORA),
    ).toEqual({
      tipo: 'reutilizar',
      registro: ultima,
    });
  });

  it('a 136 (aguardandoVinculo) is registered too — reused', () => {
    const pendente = reg('cce-01-0', { estado: aguardandoVinculo, cStat: '136', envios: 1 });
    expect(decidirReservaCce([pendente], TEXTO, AGORA).tipo).toBe('reutilizar');
  });

  it('NEAR-MISS: an IMPORTED legacy carta (no envios) with this text is not reused — a skipped legacy carta may sit above it', () => {
    const legado = reg('Xa1legacy', { xCorrecao: TEXTO, envios: null });
    expect(decidirReservaCce([legado], TEXTO, AGORA)).toMatchObject({
      tipo: 'reservar',
      nSeqEvento: 2,
    });
  });

  it('NEAR-MISS: not reused when a consSit showed SEFAZ holding a LATER sequence — that carta is in force', () => {
    const nossa = reg('cce-02-0', {
      nSeqEvento: 2,
      xCorrecao: TEXTO,
      envios: 2,
      cStat: '135',
      nSeqEventoSefazMax: 3,
    });
    expect(decidirReservaCce([nossa], TEXTO, AGORA)).toMatchObject({
      tipo: 'reservar',
      nSeqEvento: 4,
    });
  });

  it('NEAR-MISS: the same text in another case is another carta', () => {
    const ultima = reg('cce-01-0', { xCorrecao: TEXTO, envios: 1 });
    expect(decidirReservaCce([ultima], TEXTO.toUpperCase(), AGORA)).toMatchObject({
      tipo: 'reservar',
      nSeqEvento: 2,
    });
  });

  it('an OLDER registered carta with this text is not reused when a newer one replaced it', () => {
    const registros = [
      reg('a', { nSeqEvento: 1, xCorrecao: TEXTO }),
      reg('b', { nSeqEvento: 2, xCorrecao: OUTRO }),
    ];
    expect(decidirReservaCce(registros, TEXTO, AGORA)).toMatchObject({
      tipo: 'reservar',
      nSeqEvento: 3,
    });
  });

  it('an unknown-outcome record above the registered one wins the "latest" — no reuse', () => {
    const registros = [
      reg('a', { nSeqEvento: 1, xCorrecao: TEXTO }),
      reg('b', { nSeqEvento: 2, xCorrecao: OUTRO, estado: error, cStat: null }),
    ];
    expect(decidirReservaCce(registros, TEXTO, AGORA)).toMatchObject({
      tipo: 'reservar',
      nSeqEvento: 3,
    });
  });

  it('on a tie, the registered carta is what SEFAZ holds — reused', () => {
    const registros = [
      reg('tentativa', { nSeqEvento: 1, xCorrecao: OUTRO, estado: error, cStat: '573' }),
      reg('cce-01-0', { nSeqEvento: 1, xCorrecao: TEXTO, envios: 1 }),
    ];
    expect(decidirReservaCce(registros, TEXTO, AGORA)).toMatchObject({ tipo: 'reutilizar' });
    // …and the order of the docs does not matter.
    expect(decidirReservaCce([...registros].reverse(), TEXTO, AGORA)).toMatchObject({
      tipo: 'reutilizar',
    });
  });

  it('a rejected attempt frees its number: the retry reuses it under the next suffix', () => {
    const rejeitada = reg('cce-03-0', { nSeqEvento: 3, estado: error, cStat: '240' });
    const registros = [
      reg('a', { nSeqEvento: 1 }),
      reg('b', { nSeqEvento: 2, xCorrecao: OUTRO }),
      rejeitada,
    ];
    expect(decidirReservaCce(registros, TEXTO, AGORA)).toEqual({
      tipo: 'reservar',
      nSeqEvento: 3,
      id: 'cce-03-1',
      esgotada: null,
    });
  });

  it('the 21st carta is refused (GA03, cStat 594) — but the 20th is not', () => {
    expect(
      decidirReservaCce([reg('a', { nSeqEvento: 20, xCorrecao: OUTRO })], TEXTO, AGORA),
    ).toEqual({ tipo: 'limite', nSeqEvento: 21 });
    expect(
      decidirReservaCce([reg('a', { nSeqEvento: 19, xCorrecao: OUTRO })], TEXTO, AGORA),
    ).toMatchObject({ tipo: 'reservar', nSeqEvento: 20 });
  });
});

/** Hold the FIRST run to reach its commit until released. */
function segurarOPrimeiro(db: FirestoreOcc): { soltar: () => void; segurado: Promise<void> } {
  const libera = deferred();
  const parado = deferred();
  let primeira = true;
  db.occ.beforeCommit = async () => {
    if (primeira) {
      primeira = false;
      parado.resolve();
      await libera.promise;
    }
  };
  return { soltar: () => libera.resolve(), segurado: parado.promise };
}

describe('reservarSequenciaCce — the transaction', () => {
  it('creates cce-01-0 as aguardandoEnvio with envios 1 and both stamps', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(AGORA);
    const db = new FirestoreOcc();
    db.semear(NFE, nfeAprovada());

    const r = await reservarSequenciaCce(db.comoFirestore(), CTX, ARGS);

    expect(r).toEqual({
      tipo: 'enviar',
      retomada: false,
      reserva: { cceId: 'cce-01-0', nSeqEvento: 1, xCorrecao: TEXTO, envios: 1, cStat: null },
    });
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({
      estado: aguardandoEnvio,
      nSeqEvento: 1,
      envios: 1,
      xCorrecao: TEXTO,
      tpEmis: 1,
      timestamp: AGORA,
      ultima_modificacao: AGORA,
    });
  });

  it('re-checks the NF-e on its OWN read: cancelled meanwhile → refused, nothing reserved', async () => {
    const db = new FirestoreOcc();
    db.semear(NFE, { ...nfeAprovada(), estado: ESTADO_NFE.cancelada });
    await expect(reservarSequenciaCce(db.comoFirestore(), CTX, ARGS)).rejects.toBeInstanceOf(
      NFeCartaCorrecaoError,
    );
    expect(db.filhos(COL)).toHaveLength(0);
  });

  it('a chave that no longer matches the caller’s → refused', async () => {
    const db = new FirestoreOcc();
    db.semear(NFE, { ...nfeAprovada(), chave: CHAVE.replace(/8$/, '9') });
    await expect(reservarSequenciaCce(db.comoFirestore(), CTX, ARGS)).rejects.toBeInstanceOf(
      NFeOrchestratorError,
    );
  });

  it('two same-text requests together: ONE reservation; the held one re-runs and finds it in flight', async () => {
    const db = new FirestoreOcc();
    db.semear(NFE, nfeAprovada());
    const { soltar, segurado } = segurarOPrimeiro(db);

    const a = reservarSequenciaCce(db.comoFirestore(), CTX, ARGS);
    await segurado;
    const b = await reservarSequenciaCce(db.comoFirestore(), CTX, ARGS);
    soltar();
    const ra = await a;

    expect(b).toMatchObject({ tipo: 'enviar', reserva: { cceId: 'cce-01-0' } });
    expect(ra).toMatchObject({ tipo: 'responder', motivo: 'em-andamento' });
    expect(db.filhos(COL).map((f) => f.id)).toEqual(['cce-01-0']);
    // The held run lost the version check and retried — not a lucky ordering.
    expect(db.occ.txLog.some((e) => e.phase === 'abort')).toBe(true);
  });

  it('two DIFFERENT texts together: one reservation, the other is told one is in flight', async () => {
    const db = new FirestoreOcc();
    db.semear(NFE, nfeAprovada());
    const { soltar, segurado } = segurarOPrimeiro(db);

    const a = reservarSequenciaCce(db.comoFirestore(), CTX, ARGS);
    await segurado;
    const b = await reservarSequenciaCce(db.comoFirestore(), CTX, { ...ARGS, xCorrecao: OUTRO });
    soltar();

    expect(b).toMatchObject({ tipo: 'enviar', reserva: { xCorrecao: OUTRO } });
    expect(await a).toMatchObject({ tipo: 'responder', motivo: 'em-andamento' });
    expect(db.filhos(COL)).toHaveLength(1);
  });

  it('tier 0: an ALREADY_EXISTS the version check cannot see (a racer’s create) re-runs and finds the winner', async () => {
    const db = new FirestoreOcc();
    db.semear(NFE, nfeAprovada());
    let primeira = true;
    db.occ.beforeCommit = () => {
      if (!primeira) return;
      primeira = false;
      // The racer's create lands behind the engine's back: no version bump.
      db.porFora(`${COL}/cce-01-0`, {
        ...dadosDe(reg('cce-01-0', { estado: aguardandoEnvio, envios: 1, xCorrecao: OUTRO })),
        ultima_modificacao: Date.now(),
      });
    };

    const r = await reservarSequenciaCce(db.comoFirestore(), CTX, ARGS);

    expect(r).toMatchObject({ tipo: 'responder', motivo: 'em-andamento' });
    // The racer's doc is intact — never overwritten.
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({ xCorrecao: OUTRO });
  });

  it('a same-text orphan is taken over at its OWN sequence: envios + 1, stamp refreshed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(AGORA);
    const db = new FirestoreOcc();
    db.semear(NFE, nfeAprovada());
    db.semear(
      `${COL}/cce-01-0`,
      dadosDe(
        reg('cce-01-0', {
          estado: aguardandoEnvio,
          envios: 1,
          ultima_modificacao: AGORA - 11 * 60_000,
        }),
      ),
    );

    const r = await reservarSequenciaCce(db.comoFirestore(), CTX, ARGS);

    expect(r).toEqual({
      tipo: 'enviar',
      retomada: true,
      reserva: { cceId: 'cce-01-0', nSeqEvento: 1, xCorrecao: TEXTO, envios: 2, cStat: null },
    });
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({ envios: 2, ultima_modificacao: AGORA });
    expect(db.filhos(COL)).toHaveLength(1);
  });

  it('an exhausted same-text orphan is closed as error IN THE SAME transaction and the text reserved anew', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(AGORA);
    const db = new FirestoreOcc();
    db.semear(NFE, nfeAprovada());
    db.semear(
      `${COL}/cce-01-0`,
      dadosDe(
        reg('cce-01-0', {
          estado: aguardandoEnvio,
          envios: MAX_ENVIOS_CCE,
          ultima_modificacao: AGORA - 11 * 60_000,
        }),
      ),
    );

    const r = await reservarSequenciaCce(db.comoFirestore(), CTX, ARGS);

    expect(r).toMatchObject({
      tipo: 'enviar',
      retomada: false,
      reserva: { cceId: 'cce-02-0', nSeqEvento: 2 },
    });
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({ estado: error });
    expect(db.dados(`${COL}/cce-01-0`)?.error).toMatch(/não confirmado pela SEFAZ após 5/);
  });

  it('…and when that create loses (ALREADY_EXISTS) the close does NOT land either — the commit is all-or-nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(AGORA);
    const db = new FirestoreOcc();
    db.semear(NFE, nfeAprovada());
    db.semear(
      `${COL}/cce-01-0`,
      dadosDe(
        reg('cce-01-0', {
          estado: aguardandoEnvio,
          envios: MAX_ENVIOS_CCE,
          ultima_modificacao: AGORA - 11 * 60_000,
        }),
      ),
    );
    let primeira = true;
    db.occ.beforeCommit = () => {
      if (!primeira) return;
      primeira = false;
      // A racer reserved cce-02-0 for another text behind the version check.
      db.porFora(
        `${COL}/cce-02-0`,
        dadosDe(
          reg('cce-02-0', {
            nSeqEvento: 2,
            estado: aguardandoEnvio,
            envios: 1,
            xCorrecao: OUTRO,
            ultima_modificacao: AGORA,
          }),
        ),
      );
    };

    const r = await reservarSequenciaCce(db.comoFirestore(), CTX, ARGS);

    expect(r).toMatchObject({
      tipo: 'responder',
      motivo: 'em-andamento',
      registro: { id: 'cce-02-0' },
    });
    // The exhausted orphan was NOT closed by the failed commit.
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({ estado: aguardandoEnvio });
  });
});

describe('retomarReservaCce — the sweep’s takeover', () => {
  function semearOrfa(db: FirestoreOcc, campos: Partial<CartaCorrecao> = {}): void {
    db.semear(
      `${COL}/cce-01-0`,
      dadosDe(
        reg('cce-01-0', {
          estado: aguardandoEnvio,
          envios: 1,
          ultima_modificacao: AGORA - 11 * 60_000,
          ...campos,
        }),
      ),
    );
  }

  it('takes an orphan over (envios 2) and returns the stored cStat', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(AGORA);
    const db = new FirestoreOcc();
    semearOrfa(db, { cStat: '573' });
    expect(await retomarReservaCce(db.comoFirestore(), CTX, 'cce-01-0')).toEqual({
      tipo: 'retomada',
      reserva: { cceId: 'cce-01-0', nSeqEvento: 1, xCorrecao: TEXTO, envios: 2, cStat: '573' },
    });
  });

  it('two takeovers together: ONE wins; the other finds a fresh stamp', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(AGORA);
    const db = new FirestoreOcc();
    semearOrfa(db);
    const { soltar, segurado } = segurarOPrimeiro(db);

    const a = retomarReservaCce(db.comoFirestore(), CTX, 'cce-01-0');
    await segurado;
    const b = await retomarReservaCce(db.comoFirestore(), CTX, 'cce-01-0');
    soltar();

    expect(b.tipo).toBe('retomada');
    expect((await a).tipo).toBe('em-andamento');
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({ envios: 2 });
  });

  it('at the cap → closed as error, nothing to send', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(AGORA);
    const db = new FirestoreOcc();
    semearOrfa(db, { envios: MAX_ENVIOS_CCE });
    const r = await retomarReservaCce(db.comoFirestore(), CTX, 'cce-01-0');
    expect(r.tipo).toBe('esgotada');
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({ estado: error, envios: MAX_ENVIOS_CCE });
  });

  it('fresh, resolved or gone → not taken', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(AGORA);
    const db = new FirestoreOcc();
    semearOrfa(db, { ultima_modificacao: AGORA - 60_000 });
    expect((await retomarReservaCce(db.comoFirestore(), CTX, 'cce-01-0')).tipo).toBe(
      'em-andamento',
    );
    semearOrfa(db, { estado: concluido });
    expect((await retomarReservaCce(db.comoFirestore(), CTX, 'cce-01-0')).tipo).toBe('resolvida');
    expect((await retomarReservaCce(db.comoFirestore(), CTX, 'nada')).tipo).toBe('ausente');
  });
});

describe('gravarDesfechoCce — the guards', () => {
  const ID = 'cce-01-0';
  const esperadoEmEnvio = { estado: aguardandoEnvio, envios: 1, retries: null } as const;

  function db1(campos: Partial<CartaCorrecao>): FirestoreOcc {
    const db = new FirestoreOcc();
    db.semear(`${COL}/${ID}`, dadosDe(reg(ID, campos)));
    return db;
  }

  it('a matching compare-and-set lands', async () => {
    const db = db1({ estado: aguardandoEnvio, envios: 1 });
    const g = await gravarDesfechoCce(db.comoFirestore(), CTX, ID, {
      registrado: false,
      patch: { estado: error, cStat: '240' },
      esperado: esperadoEmEnvio,
    });
    expect(g.gravado).toBe(true);
    expect(db.dados(`${COL}/${ID}`)).toMatchObject({ estado: error, cStat: '240' });
  });

  it.each([
    ['envios moved (a takeover in between)', { estado: aguardandoEnvio, envios: 2 }],
    ['estado moved', { estado: aguardandoVinculo, envios: 1 }],
    ['retries moved', { estado: aguardandoEnvio, envios: 1, retries: 0 }],
  ] as const)('a non-registered outcome is DROPPED when %s', async (_nome, campos) => {
    const db = db1(campos);
    const antes = db.dados(`${COL}/${ID}`);
    const g = await gravarDesfechoCce(db.comoFirestore(), CTX, ID, {
      registrado: false,
      patch: { estado: error, cStat: '240' },
      esperado: esperadoEmEnvio,
    });
    expect(g.gravado).toBe(false);
    expect(g.registro).toMatchObject(campos);
    expect(db.dados(`${COL}/${ID}`)).toEqual(antes);
  });

  it('a REGISTERED outcome overwrites any non-final estado — an error a takeover closed included', async () => {
    const db = db1({ estado: error, cStat: null, envios: 5 });
    const g = await gravarDesfechoCce(db.comoFirestore(), CTX, ID, {
      registrado: true,
      patch: { estado: concluido, cStat: '135', nProt: '135260000000001' },
      esperado: esperadoEmEnvio,
    });
    expect(g.gravado).toBe(true);
    expect(db.dados(`${COL}/${ID}`)).toMatchObject({ estado: concluido, nProt: '135260000000001' });
  });

  it('concluido is FINAL: a late error is dropped', async () => {
    const db = db1({ estado: concluido, cStat: '135', nProt: '135260000000001' });
    const g = await gravarDesfechoCce(db.comoFirestore(), CTX, ID, {
      registrado: false,
      patch: { estado: error, cStat: '240' },
      esperado: { estado: concluido, envios: null, retries: null },
    });
    expect(g.gravado).toBe(false);
    expect(db.dados(`${COL}/${ID}`)).toMatchObject({ estado: concluido, cStat: '135' });
  });

  it('concluido is FINAL: a registered outcome only FILLS a missing nProt / proc — nothing else moves', async () => {
    const db = db1({ estado: concluido, cStat: '573', nProt: null });
    const g = await gravarDesfechoCce(db.comoFirestore(), CTX, ID, {
      registrado: true,
      patch: {
        estado: concluido,
        cStat: '135',
        nProt: '135260000000002',
        xml_proc_evento: '<procEventoNFe/>',
      },
      esperado: esperadoEmEnvio,
    });
    expect(g.gravado).toBe(true);
    expect(db.dados(`${COL}/${ID}`)).toMatchObject({
      cStat: '573',
      nProt: '135260000000002',
      xml_proc_evento: '<procEventoNFe/>',
    });
  });

  it('concluido that already has its nProt: the registered outcome changes nothing', async () => {
    const db = db1({ estado: concluido, nProt: '135260000000001', xml_proc_evento: '<p/>' });
    const g = await gravarDesfechoCce(db.comoFirestore(), CTX, ID, {
      registrado: true,
      patch: { estado: concluido, nProt: '135260000000009', xml_proc_evento: '<q/>' },
      esperado: esperadoEmEnvio,
    });
    expect(g.gravado).toBe(false);
    expect(db.dados(`${COL}/${ID}`)).toMatchObject({
      nProt: '135260000000001',
      xml_proc_evento: '<p/>',
    });
  });

  it('a record deleted meanwhile → nothing written, nothing recreated', async () => {
    const db = new FirestoreOcc();
    const g = await gravarDesfechoCce(db.comoFirestore(), CTX, ID, {
      registrado: true,
      patch: { estado: concluido },
      esperado: esperadoEmEnvio,
    });
    expect(g).toEqual({ gravado: false, registro: null });
    expect(db.dados(`${COL}/${ID}`)).toBeUndefined();
  });

  it('the re-check race: a capped error held at its commit while a concluido lands → the concluido stays', async () => {
    const db = db1({ estado: aguardandoVinculo, cStat: '136', retries: 9, envios: 1 });
    const { soltar, segurado } = segurarOPrimeiro(db);
    const esperadoVinculo = { estado: aguardandoVinculo, envios: 1, retries: 9 } as const;

    const capado = gravarDesfechoCce(db.comoFirestore(), CTX, ID, {
      registrado: false,
      patch: { estado: error, error: 'não vinculada', retries: null },
      esperado: esperadoVinculo,
    });
    await segurado;
    await gravarDesfechoCce(db.comoFirestore(), CTX, ID, {
      registrado: true,
      patch: { estado: concluido, cStat: '135', retries: null },
      esperado: esperadoVinculo,
    });
    soltar();

    expect((await capado).gravado).toBe(false);
    expect(db.dados(`${COL}/${ID}`)).toMatchObject({ estado: concluido, cStat: '135' });
  });
});
