/**
 * #824 — the Contingência panel used to build its write from the TanStack cache
 * it rendered with, then apply it inside a transaction without re-deriving from
 * the fresh doc. With `refetchOnWindowFocus: false` and no `onSnapshot`, a
 * mounted tab holds that snapshot indefinitely.
 *
 * The damage is asymmetric: an operator who flips only the RTC switch would
 * write the `none` mode from their stale `cfg` and silently switch contingency
 * OFF mid-outage — routing every emission back at the dead SEFAZ while
 * `ContingenciaBanner`, which queries for a mode other than `none`, stops
 * warning.
 */
import { describe, expect, it, vi } from 'vitest';
import { CONTINGENCIA_MODO, type NFeConfig } from '@delfrance/schemas';

import {
  NfeConfigConflictError,
  NfeConfigMissingError,
  NfeConfigSimplesLigadoError,
  saveNfeConfig,
  type NfeConfigSavePort,
} from './saveNfeConfig';

const NOW = 1_700_000_000_000;

const cfg = (over: Partial<NFeConfig> = {}): NFeConfig =>
  ({
    serie: 1,
    numeracao_atual: 10,
    idLote: 5,
    ambiente: 2,
    contingencia_modo: CONTINGENCIA_MODO.none,
    contingencia_justificativa: null,
    contingencia_dataInicio: null,
    emitirReformaTributaria: false,
    timestamp: 1,
    ...over,
  }) as NFeConfig;

/** A port whose `update` feeds `stored` in and captures what came back. */
function fakePort(
  stored: NFeConfig | null,
  simplesLigado = false,
): NfeConfigSavePort & { written: NFeConfig | null } {
  const port = {
    written: null as NFeConfig | null,
    now: () => NOW,
    update: vi.fn<NfeConfigSavePort['update']>(async (nextFor, { lerSimples }) => {
      port.written = nextFor(stored, lerSimples && simplesLigado);
    }),
  };
  return port;
}

describe('saveNfeConfig', () => {
  it('re-derives untouched fields from the TX-FRESH doc, not the stale baseline', async () => {
    // The exact reported shape: the tab rendered while contingency was off, an
    // outage turned it on meanwhile, and this operator touches only RTC.
    const baseline = cfg({ contingencia_modo: CONTINGENCIA_MODO.none });
    const fresh = cfg({
      contingencia_modo: CONTINGENCIA_MODO.svc,
      contingencia_justificativa: 'SEFAZ fora do ar desde 08h',
      contingencia_dataInicio: 1_699_000_000_000,
      numeracao_atual: 42,
    });
    const port = fakePort(fresh);

    // No conflict despite the drift: this save writes only
    // `emitirReformaTributaria`, and the fields that moved are outside it.
    await saveNfeConfig(port, { modo: null, justificativa: null, rtc: true, baseline });

    expect(port.written).toMatchObject({
      // The whole point: contingency stays ON.
      contingencia_modo: CONTINGENCIA_MODO.svc,
      contingencia_justificativa: 'SEFAZ fora do ar desde 08h',
      contingencia_dataInicio: 1_699_000_000_000,
      emitirReformaTributaria: true,
      // And the server-owned counter is never rolled back.
      numeracao_atual: 42,
    });
  });

  it('raises a conflict when a field this save writes changed remotely', async () => {
    const baseline = cfg({ contingencia_modo: CONTINGENCIA_MODO.none });
    const fresh = cfg({
      contingencia_modo: CONTINGENCIA_MODO.svc,
      contingencia_justificativa: 'outage',
    });

    await expect(
      saveNfeConfig(fakePort(fresh), {
        modo: CONTINGENCIA_MODO.epec,
        justificativa: 'preciso emitir agora mesmo',
        rtc: null,
        baseline,
      }),
    ).rejects.toBeInstanceOf(NfeConfigConflictError);
  });

  it('names the overlapping fields on the conflict', async () => {
    const baseline = cfg();
    const fresh = cfg({ contingencia_modo: CONTINGENCIA_MODO.svc, emitirReformaTributaria: true });

    const err = await saveNfeConfig(fakePort(fresh), {
      modo: CONTINGENCIA_MODO.epec,
      justificativa: 'preciso emitir agora mesmo',
      rtc: null,
      baseline,
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(NfeConfigConflictError);
    // `emitirReformaTributaria` changed remotely too, but this save does not
    // write it — a remote change the operator is not touching is not a conflict.
    expect((err as NfeConfigConflictError).fields).toEqual(['contingencia_modo']);
  });

  it('does not raise a conflict for a remote change to a field it never writes', async () => {
    const baseline = cfg();
    // Only the counter moved — an emission, which happens constantly.
    const port = fakePort(cfg({ numeracao_atual: 99, idLote: 12 }));

    await saveNfeConfig(port, { modo: null, justificativa: null, rtc: true, baseline });

    expect(port.written).toMatchObject({ emitirReformaTributaria: true, numeracao_atual: 99 });
  });

  it('re-baselining on the reviewed version lets the override through', async () => {
    // "Salvar mesmo assim": the panel passes the doc the modal SHOWED as the
    // baseline. Nothing moved since, so the guard finds no overlap and the
    // operator's choice is applied.
    const reviewed = cfg({ contingencia_modo: CONTINGENCIA_MODO.svc });
    const port = fakePort(reviewed);

    await saveNfeConfig(port, {
      modo: CONTINGENCIA_MODO.none,
      justificativa: null,
      rtc: null,
      baseline: reviewed,
    });

    expect(port.written).toMatchObject({ contingencia_modo: CONTINGENCIA_MODO.none });
  });

  it('a THIRD write landing while the modal is open raises the conflict again', async () => {
    // The bug this replaced: a `force` flag skipped the check outright, so a
    // write landing between the modal opening and the operator clicking
    // "Salvar mesmo assim" was silently overwritten — the same
    // switch-contingency-off-mid-outage damage, one step later in the flow.
    const reviewed = cfg({ contingencia_modo: CONTINGENCIA_MODO.svc });
    // …but someone flipped it to EPEC while the operator was reading the diff.
    const port = fakePort(cfg({ contingencia_modo: CONTINGENCIA_MODO.epec }));

    await expect(
      saveNfeConfig(port, {
        modo: CONTINGENCIA_MODO.none,
        justificativa: null,
        rtc: null,
        baseline: reviewed,
      }),
    ).rejects.toBeInstanceOf(NfeConfigConflictError);

    expect(port.written).toBeNull();
  });

  it('stamps dhCont when the mode turns on and clears it on the way back', async () => {
    const on = fakePort(cfg());
    await saveNfeConfig(on, {
      modo: CONTINGENCIA_MODO.svc,
      justificativa: 'SEFAZ fora do ar desde 08h',
      rtc: null,
      baseline: cfg(),
    });
    expect(on.written).toMatchObject({ contingencia_dataInicio: NOW });

    const off = fakePort(
      cfg({ contingencia_modo: CONTINGENCIA_MODO.svc, contingencia_dataInicio: 123 }),
    );
    await saveNfeConfig(off, {
      modo: CONTINGENCIA_MODO.none,
      justificativa: null,
      rtc: null,
      baseline: cfg({ contingencia_modo: CONTINGENCIA_MODO.svc, contingencia_dataInicio: 123 }),
    });
    expect(off.written).toMatchObject({
      contingencia_modo: CONTINGENCIA_MODO.none,
      contingencia_dataInicio: null,
      contingencia_justificativa: null,
    });
  });

  it('keeps an existing dhCont while the mode stays on', async () => {
    const port = fakePort(
      cfg({ contingencia_modo: CONTINGENCIA_MODO.svc, contingencia_dataInicio: 123 }),
    );
    await saveNfeConfig(port, {
      modo: CONTINGENCIA_MODO.epec,
      justificativa: 'mudanca de modo durante a mesma queda',
      rtc: null,
      baseline: cfg({ contingencia_modo: CONTINGENCIA_MODO.svc, contingencia_dataInicio: 123 }),
    });
    expect(port.written).toMatchObject({ contingencia_dataInicio: 123 });
  });

  it('throws instead of silently succeeding when the doc is gone', async () => {
    // Before #824 this was `if (!snap.exists()) return;` — the edit was
    // discarded and the panel still showed "Configuração de NF-e salva."
    await expect(
      saveNfeConfig(fakePort(null), {
        modo: CONTINGENCIA_MODO.none,
        justificativa: null,
        rtc: true,
        baseline: cfg(),
      }),
    ).rejects.toBeInstanceOf(NfeConfigMissingError);
  });

  describe('with the Simples Nacional IBS/CBS on (NT 2026.005)', () => {
    const semTocar = { modo: null, justificativa: null } as const;
    const contingencia = {
      modo: CONTINGENCIA_MODO.svc,
      justificativa: 'SEFAZ fora do ar desde 08h',
    } as const;

    it('refuses to turn the Reforma Tributária on: the two together stop the emission', async () => {
      const port = fakePort(cfg(), true);
      await expect(
        saveNfeConfig(port, { ...semTocar, rtc: true, baseline: cfg() }),
      ).rejects.toBeInstanceOf(NfeConfigSimplesLigadoError);
      expect(port.written).toBeNull();
    });

    it('⚠️ never blocks a contingency change, nor reads the other document for it', async () => {
      // An outage is when this save must work, even in a filial that already has
      // both switches on.
      const ambas = cfg({ emitirReformaTributaria: true });
      const port = fakePort(ambas, true);
      await saveNfeConfig(port, { ...contingencia, rtc: null, baseline: ambas });
      expect(port.update).toHaveBeenCalledWith(expect.any(Function), { lerSimples: false });
      expect(port.written).toMatchObject({ contingencia_modo: CONTINGENCIA_MODO.svc });

      // The same with the switch clicked twice, which leaves it where it was.
      const clicada = fakePort(ambas, true);
      await saveNfeConfig(clicada, { ...contingencia, rtc: true, baseline: ambas });
      expect(clicada.written).toMatchObject({ contingencia_modo: CONTINGENCIA_MODO.svc });
    });

    it('near-misses: turning it off, and turning it on in a filial without the other', async () => {
      const ambas = cfg({ emitirReformaTributaria: true });
      const desliga = fakePort(ambas, true);
      await saveNfeConfig(desliga, { ...semTocar, rtc: false, baseline: ambas });
      expect(desliga.written?.emitirReformaTributaria).toBe(false);

      const liga = fakePort(cfg(), false);
      await saveNfeConfig(liga, { ...semTocar, rtc: true, baseline: cfg() });
      expect(liga.written?.emitirReformaTributaria).toBe(true);
    });
  });
});
