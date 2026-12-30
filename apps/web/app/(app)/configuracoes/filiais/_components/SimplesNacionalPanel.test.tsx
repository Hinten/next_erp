import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import {
  APURACAO_ESTADO,
  C_ATIV_SN,
  RECUSA_IBS_CBS_SIMPLES,
  competenciaAApurar,
  simplesNacionalConfigSchema,
  type ApuracaoEstado,
  type SimplesNacionalConfig,
} from '@delfrance/schemas';

import { MantineTestProvider } from '@/lib/testing/mantine';

// The panel reaches Firestore at module scope through the collection handle and
// the client singleton; this suite is about the three QUERY STATES it renders,
// so both are stubbed and `getDoc` is the only thing the tests steer.
vi.mock('@/lib/auth', () => ({ usePermission: () => ({ allowed: true }) }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/data/simplesNacionalConfigCollection', () => ({
  SIMPLES_CONFIG_DOC_ID: 'default',
  simplesNacionalConfigCollection: { docRef: () => ({}) },
}));
vi.mock('@/lib/data/nfeConfigCollection', () => ({
  NFE_CONFIG_DOC_ID: 'default',
  nfeConfigCollection: { docRef: () => ({ nfe: true }) },
}));
const update = vi.hoisted(() => vi.fn());
vi.mock('@/lib/fiscal/simplesConfigPort', () => ({
  // The save judges the year with this clock: the panel's own, faked below.
  createSimplesConfigPort: () => ({ now: () => Date.now(), update }),
}));
const getDoc = vi.hoisted(() => vi.fn());
const getNfeConfig = vi.hoisted(() =>
  vi.fn(async (): Promise<unknown> => ({ exists: () => false })),
);
// What the SERVER holds, asked directly when a document looks missing.
const servidor = vi.hoisted(() => ({ existe: false }));
vi.mock('firebase/firestore', () => ({
  waitForPendingWrites: () => Promise.resolve(),
  runTransaction: (_db: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ get: () => Promise.resolve({ exists: () => servidor.existe }) }),
  // `getDoc` steers the Simples document; the NF-e settings have their own.
  getDoc: (ref: { nfe?: boolean }) => (ref.nfe ? getNfeConfig() : getDoc()),
}));

import { SimplesConfigRecusadaError } from '@/lib/fiscal/saveSimplesConfig';

import {
  aliquotaParaCampo,
  campoParaAliquota,
  descreverEstado,
  formatAliquota,
  SimplesNacionalPanel,
  situacaoIbsCbs,
} from './SimplesNacionalPanel';

describe('formatAliquota', () => {
  it('renders a fraction as a pt-BR percentage', () => {
    // Stored as 0.06728; the accountant says "6,728%".
    expect(formatAliquota(0.06728)).toBe('6,728%');
  });

  it('keeps three decimals — the rate is not money and 6,73% is a different tax', () => {
    expect(formatAliquota(0.04)).toBe('4,000%');
  });

  it('shows a dash for "not apurada yet" rather than 0%', () => {
    // 0% is a claim; "—" is the truth before the first apuração.
    expect(formatAliquota(null)).toBe('—');
    expect(formatAliquota(null)).not.toBe('0,000%');
  });
});

describe('descreverEstado', () => {
  it('vigente reads as published', () => {
    const d = descreverEstado(APURACAO_ESTADO.vigente, 0);
    expect(d?.cor).toBe('green');
  });

  it('no state says the calculated rate goes on the notas: only the informed one does', () => {
    for (const estado of Object.values(APURACAO_ESTADO)) {
      expect(descreverEstado(estado, 1)?.detalhe).not.toMatch(/aplicada|emiss|continua valendo/);
    }
  });

  // ⚠️ The load-bearing one. `incompleta` must not read as a neutral badge:
  // the number on screen is known to be untrustworthy and the rate shown is
  // still the OLD one.
  describe('incompleta — a warning, not information', () => {
    it('is red, not a neutral colour', () => {
      expect(descreverEstado(APURACAO_ESTADO.incompleta, 3)?.cor).toBe('red');
    });

    it('says plainly that the rate was NOT updated', () => {
      const d = descreverEstado(APURACAO_ESTADO.incompleta, 3);
      expect(d?.titulo).toMatch(/NÃO foi atualizada/);
    });

    it('names how many notes could not be read', () => {
      expect(descreverEstado(APURACAO_ESTADO.incompleta, 3)?.detalhe).toContain('3 nota');
    });

    it('explains the DIRECTION of the error — a smaller revenue means a smaller faixa', () => {
      // Without this the operator cannot tell whether an incomplete window is
      // harmless. It is not: it under-declares.
      expect(descreverEstado(APURACAO_ESTADO.incompleta, 1)?.detalhe).toMatch(
        /receita menor daria uma faixa menor/,
      );
    });

    it('says the rate shown is still the previous one', () => {
      expect(descreverEstado(APURACAO_ESTADO.incompleta, 1)?.detalhe).toMatch(
        /continua sendo a anterior/,
      );
    });

    it('handles a null counter without printing "null notes"', () => {
      expect(descreverEstado(APURACAO_ESTADO.incompleta, null)?.detalhe).toContain('0 nota');
    });
  });

  it('aguardandoAutorizacao points at the switch that unblocks it', () => {
    const d = descreverEstado(APURACAO_ESTADO.aguardandoAutorizacao, 0);
    expect(d?.cor).toBe('yellow');
    expect(d?.detalhe).toMatch(/recálculo automático/);
  });

  it('foraDoRegime names the ceiling rather than showing a wrong rate', () => {
    expect(descreverEstado(APURACAO_ESTADO.foraDoRegime, 0)?.detalhe).toContain('4.800.000');
  });

  it('renders nothing before the first apuração', () => {
    // A filial just configured has no state; an invented badge would imply a
    // run that never happened.
    expect(descreverEstado(null, null)).toBeNull();
  });

  it('every state is distinguishable by colour AND wording', () => {
    const estados = [
      APURACAO_ESTADO.vigente,
      APURACAO_ESTADO.incompleta,
      APURACAO_ESTADO.aguardandoAutorizacao,
      APURACAO_ESTADO.foraDoRegime,
    ] as const;
    const cores = estados.map((e) => descreverEstado(e, 0)?.cor);
    const titulos = estados.map((e) => descreverEstado(e, 0)?.titulo);
    expect(new Set(cores).size).toBe(estados.length);
    expect(new Set(titulos).size).toBe(estados.length);
  });
});

describe('aliquotaParaCampo / campoParaAliquota', () => {
  it('shows a stored fraction as the percentage the accountant says', () => {
    expect(aliquotaParaCampo(0.06728)).toBe(6.728);
    expect(campoParaAliquota(6.728)).toBe(0.06728);
  });

  it('keeps null as "not informed" in both directions — never 0%', () => {
    expect(aliquotaParaCampo(null)).toBeNull();
    expect(campoParaAliquota(null)).toBeNull();
  });

  it('spans the whole schema range: 0 and the 100% ceiling `.max(1)` allows', () => {
    expect(aliquotaParaCampo(0)).toBe(0);
    expect(aliquotaParaCampo(1)).toBe(100);
    expect(campoParaAliquota(100)).toBe(1);
  });

  it('⚠️ round-trips EXACTLY, which a bare × 100 does not', () => {
    // The defect this pair exists to prevent, stated as the arithmetic itself:
    // both raw operations are off by an ulp, and neither is visible at any
    // scale the field renders — so an untouched form would look identical and
    // still re-save a different number every time it was opened.
    expect(0.06728 * 100).not.toBe(6.728);
    expect(6.728 / 100).not.toBe(0.06728);

    // Every value the input can express: `decimalScale={4}` on a percentage is
    // six decimals of a fraction. Sampled across the whole 0–1 domain.
    for (let i = 0; i <= 1_000_000; i += 7) {
      const fracao = i / 1e6;
      expect(campoParaAliquota(aliquotaParaCampo(fracao))).toBe(fracao);
    }
  });

  it('⚠️ NEAR-MISS: two rates one ten-thousandth of a percent apart stay distinct', () => {
    // The fold must not reach further than the input's own precision. 6,7280%
    // and 6,7281% are different rates, and the `dirty` check that enables the
    // Save button is an equality over exactly these values — a rounding one
    // digit coarser would report a real edit as "nothing changed".
    expect(campoParaAliquota(6.728)).not.toBe(campoParaAliquota(6.7281));
    expect(aliquotaParaCampo(0.06728)).not.toBe(aliquotaParaCampo(0.067281));
  });
});

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MantineTestProvider>
      <QueryClientProvider client={client}>
        <SimplesNacionalPanel filialId="f1" />
      </QueryClientProvider>
    </MantineTestProvider>,
  );
}

/**
 * ⚠️ These three replace an e2e assertion that could not survive: the panel's
 * read needs Firestore rules that this change GENERATES and a human DEPLOYS, so
 * on staging it is denied and the panel renders its error alert. That made the
 * old assertion a claim about a deployment state (`apps/web/CLAUDE.md` rule 8) —
 * green the day the rules ship, red on every PR until then. Here the read is the
 * test's own to decide, so all three states are reachable deterministically.
 */
describe('SimplesNacionalPanel — the three query states stay distinct', () => {
  it('a MISSING document offers to create one, and shows no apuração badge', () => {
    // Never apurada ⇒ no state alert at all. An invented badge would imply a run
    // that never happened.
    getDoc.mockResolvedValueOnce({ exists: () => false });
    renderPanel();
    return waitFor(() => {
      expect(screen.getByText(/simples nacional ainda não configurado/i)).toBeTruthy();
      expect(screen.getByRole('button', { name: /criar configuração/i })).toBeTruthy();
      expect(screen.queryByText(/apuração do mês publicada/i)).toBeNull();
      expect(screen.queryByText(/apuração incompleta/i)).toBeNull();
    });
  });

  it('a document that only this browser cannot find never offers to create one', async () => {
    getDoc.mockResolvedValueOnce({ exists: () => false });
    servidor.existe = true;
    try {
      renderPanel();
      expect(await screen.findByText(/este navegador não consegue abri-lo/)).toBeTruthy();
      expect(screen.queryByText(/ainda não configurado/i)).toBeNull();
      expect(screen.queryByRole('button', { name: /criar configuração/i })).toBeNull();
    } finally {
      servidor.existe = false;
    }
  });

  it('a DENIED read reads as a load failure, never as "not configured"', () => {
    // The distinction is the whole point: "no document" invites a create, while
    // "could not read" must not — creating over a document you were not allowed
    // to see is how one of two rate configs gets discarded silently.
    getDoc.mockRejectedValueOnce(new Error('Missing or insufficient permissions.'));
    renderPanel();
    return waitFor(() => {
      expect(
        screen.getByText(/falha ao carregar a configuração do simples nacional/i),
      ).toBeTruthy();
      expect(screen.queryByText(/ainda não configurado/i)).toBeNull();
      expect(screen.queryByRole('button', { name: /criar configuração/i })).toBeNull();
    });
  });

  it('an EXISTING document shows the apuração and offers to save, not to create', async () => {
    getDoc.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({
        anexo: 'I',
        aliquotaDeclarada: 0.06728,
        recalculoAutomatico: true,
        rbt12: 1_000_000,
        faixa: 4,
        aliquotaEfetiva: 0.0891,
        competencia: '2026-08',
        estadoApuracao: APURACAO_ESTADO.vigente,
        notasIlegiveis: 0,
        calculadoEm: null,
        filiaisConsolidadas: [],
      }),
    });
    renderPanel();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^salvar$/i })).toBeTruthy();
    });
    expect(screen.queryByText(/ainda não configurado/i)).toBeNull();
    expect(screen.getByText(/apuração do mês publicada/i)).toBeTruthy();
    expect(screen.getByText('2026-08')).toBeTruthy();
  });
});

describe('situacaoIbsCbs — what the settings mean for the NF-e', () => {
  const situacao = (
    over: Partial<Parameters<typeof situacaoIbsCbs>[0]['config']> = {},
    resto: Partial<Omit<Parameters<typeof situacaoIbsCbs>[0], 'config'>> = {},
  ) =>
    situacaoIbsCbs({
      config: {
        enviarIbsCbsNaNfe: true,
        cAtivSN: C_ATIV_SN.mercadoriaAnexoI,
        anexo: 'I',
        aliquotaDeclarada: 0.0845,
        competenciaAliquotaDeclarada: '2027-03',
        rbt12: 1_000_000,
        ...over,
      },
      apuracao: null,
      emitirReformaTributaria: false,
      mesAtual: '2027-03',
      ...resto,
    });

  it('says nothing with the switch off, whatever else is wrong', () => {
    expect(situacao({ enviarIbsCbsNaNfe: false, aliquotaDeclarada: null })).toBeNull();
  });

  it('shows the rates the nota will carry', () => {
    expect(situacao()).toEqual({
      recusas: [],
      avisos: [],
      percentuais: expect.objectContaining({ pCBSSN: 1.2954, pIBSSN: 0.0144 }),
    });
  });

  it.each([
    ['no rate', { aliquotaDeclarada: null }, {}, /informe a alíquota/],
    ['the Reforma Tributária switch on', {}, { emitirReformaTributaria: true }, /desligue/],
    ['still 2026', {}, { mesAtual: '2026-12' }, /2027 e 2028/],
    ['a revenue in band 6', { rbt12: 3_600_000.01 }, {}, /3\.600\.000/],
  ])('refuses: %s', (_, over, resto, texto) => {
    const s = situacao(over, resto);
    expect(s?.recusas).toEqual([expect.stringMatching(texto)]);
    expect(s?.percentuais).toBeNull();
  });

  it('an older month and a missing one warn, and do not refuse', () => {
    const velha = situacao({}, { mesAtual: '2027-04' });
    expect(velha).toMatchObject({ recusas: [], avisos: [expect.stringContaining('é de 2027-03')] });
    expect(situacao({ competenciaAliquotaDeclarada: null })?.avisos).toHaveLength(1);
  });

  describe('against what the monthly job calculated', () => {
    const publicada = {
      estadoApuracao: APURACAO_ESTADO.vigente,
      // What the run of 2 March stores, never a month written by hand: with any
      // other one the warning is dead while the informed rate is up to date.
      competencia: competenciaAApurar(Date.parse('2027-03-02T06:00:00Z')),
      aliquotaEfetiva: 0.0912,
    };
    const avisosCom = (
      apuracao: Partial<typeof publicada> | { estadoApuracao: ApuracaoEstado },
      over: Parameters<typeof situacao>[0] = {},
    ) => situacao(over, { apuracao: { ...publicada, ...apuracao } })?.avisos;

    it('warns when both are of the same month and differ, naming the one the nota states', () => {
      expect(avisosCom({})).toEqual([
        expect.stringMatching(/2027-03 é 9,1200%, e a informada é 8,4500%.*leva a informada/),
      ]);
      // The smallest difference that can be typed.
      expect(avisosCom({ aliquotaEfetiva: 0.084501 })).toHaveLength(1);
    });

    it('is quiet when they are the same at the precision the field holds', () => {
      expect(avisosCom({ aliquotaEfetiva: 0.0845 })).toEqual([]);
      expect(avisosCom({ aliquotaEfetiva: 0.08450000004 })).toEqual([]);
    });

    it('does not compare another month, nor a rate that was not published', () => {
      expect(avisosCom({ competencia: '2027-02' })).toEqual([]);
      expect(avisosCom({ estadoApuracao: APURACAO_ESTADO.aguardandoAutorizacao })).toEqual([]);
      expect(avisosCom({}, { aliquotaDeclarada: null })).toEqual([]);
    });

    it('an incomplete revenue cannot rule band 6 out', () => {
      expect(avisosCom({ estadoApuracao: APURACAO_ESTADO.incompleta })).toEqual([
        expect.stringContaining('não passou de R$ 3.600.000,00'),
      ]);
    });
  });

  it('near-miss: exactly R$ 3.600.000 is still band 5', () => {
    expect(situacao({ rbt12: 3_600_000 })).toMatchObject({ recusas: [], avisos: [] });
  });
});

describe('SimplesNacionalPanel — IBS/CBS on the NF-e', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2027-03-10T15:00:00Z'), toFake: ['Date'] });
    update.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const abrir = async (config: Partial<SimplesNacionalConfig>) => {
    const doc = simplesNacionalConfigSchema.parse(config);
    getDoc.mockResolvedValue({ exists: () => true, data: () => doc });
    renderPanel();
    return { doc, chave: await screen.findByRole('switch', { name: /enviar ibs\/cbs/i }) };
  };
  const salvar = () => screen.getByRole<HTMLButtonElement>('button', { name: /^salvar$/i });

  it('turns it on: shows the rates and saves only the switch', async () => {
    const { doc, chave } = await abrir({
      aliquotaDeclarada: 0.0845,
      competenciaAliquotaDeclarada: '2027-03',
    });
    expect(salvar().disabled).toBe(true);
    fireEvent.click(chave);
    expect(screen.getByText(/CBS de 1,2954% e IBS de 0,0144%/)).toBeTruthy();

    fireEvent.click(salvar());
    await waitFor(() => expect(update).toHaveBeenCalledOnce());
    const nextFor = update.mock.calls[0]![0] as (d: unknown, rtc: boolean) => unknown;
    expect(nextFor(doc, false)).toEqual({
      ...doc,
      enviarIbsCbsNaNfe: true,
      ultimaModificacao: Date.now(),
    });
  });

  it('shows the difference from the calculated rate, read from the stored document', async () => {
    const { chave } = await abrir({
      aliquotaDeclarada: 0.0845,
      competenciaAliquotaDeclarada: '2027-03',
      estadoApuracao: APURACAO_ESTADO.vigente,
      competencia: '2027-03',
      aliquotaEfetiva: 0.0912,
    });
    expect(screen.queryByText(/confira antes de emitir/i)).toBeNull();
    fireEvent.click(chave);
    expect(screen.getByText(/a informada é 8,4500%/)).toBeTruthy();
    // It warns; the nota still goes out.
    expect(salvar().disabled).toBe(false);
  });

  it('cannot be saved in a state that would stop every nota', async () => {
    const { chave } = await abrir({ aliquotaDeclarada: null });
    fireEvent.click(chave);
    expect(screen.getByText(/nenhuma venda desta filial seria emitida/i)).toBeTruthy();
    expect(salvar().disabled).toBe(true);
    // Near-miss: turning it back off leaves nothing to save and nothing red.
    fireEvent.click(chave);
    expect(screen.queryByText(/nenhuma venda desta filial seria emitida/i)).toBeNull();
  });

  it('reads the Reforma Tributária switch of the other tab', async () => {
    getNfeConfig.mockResolvedValue({
      exists: () => true,
      data: () => ({ emitirReformaTributaria: true }),
    });
    const { chave } = await abrir({ aliquotaDeclarada: 0.0845 });
    fireEvent.click(chave);
    expect(await screen.findByText(/desligue "Emitir Reforma Tributária/)).toBeTruthy();
    expect(salvar().disabled).toBe(true);
    getNfeConfig.mockResolvedValue({ exists: () => false });
  });

  it('a refusal from the save itself reloads both documents and keeps the edit', async () => {
    const { doc, chave } = await abrir({
      aliquotaDeclarada: 0.0845,
      competenciaAliquotaDeclarada: '2027-03',
    });
    fireEvent.click(chave);
    // Meanwhile somebody cleared the rate: the panel still shows a good one.
    getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ ...doc, aliquotaDeclarada: null }),
    });
    update.mockRejectedValueOnce(
      new SimplesConfigRecusadaError([RECUSA_IBS_CBS_SIMPLES.semAliquota]),
    );
    fireEvent.click(salvar());
    expect(await screen.findByText(/nenhuma venda desta filial seria emitida/i)).toBeTruthy();
    expect((chave as HTMLInputElement).checked).toBe(true);
    expect(salvar().disabled).toBe(true);
  });

  it('offers the filial only the two sale codes, never 90 (não tributada)', async () => {
    await abrir({});
    fireEvent.click(screen.getByRole('combobox', { name: /código de atividade/i }));
    const opcoes = await screen.findAllByRole('option', { hidden: true });
    expect(opcoes.map((o) => o.textContent?.slice(0, 2))).toEqual(
      expect.arrayContaining(['01', '02']),
    );
    expect(opcoes.some((o) => o.textContent?.startsWith('90'))).toBe(false);
  });

  it('a malformed month blocks the save', async () => {
    await abrir({ aliquotaDeclarada: 0.0845 });
    const mes = screen.getByLabelText(/mês da alíquota/i);
    fireEvent.change(mes, { target: { value: '03/2027' } });
    expect(screen.getByText('Use o formato AAAA-MM.')).toBeTruthy();
    expect(salvar().disabled).toBe(true);
    fireEvent.change(mes, { target: { value: '2027-03' } });
    expect(salvar().disabled).toBe(false);
  });
});
