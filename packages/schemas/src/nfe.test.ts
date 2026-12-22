import { describe, expect, it } from 'vitest';
import {
  CHAVE_NFE_REGEX,
  ESTADO_NFE,
  ESTADO_NFE_LABELS,
  envioSemResposta,
  estadoNFeSchema,
  motivoNaoDesvincularNfe,
  nfeImprimivel,
  nfeMeta,
  nfeSchema,
  pedidoCopiaDesvinculoId,
  type EstadoNFe,
} from './nfe';
import { pedidoMeta } from './pedido';

const MINIMAL = {
  numeracao: 1,
  serie: 1,
  chave: null,
  idLote: null,
  infNFe: null,
  xml_nfe_proc: null,
  xml_epec_proc: null,
  xml_assinado: null,
  nRec: null,
  retries: null,
  cStat: null,
  xMotivo: null,
  justificativaContingencia: null,
  error: null,
};

describe('nfeSchema', () => {
  it('accepts a minimal valid NF-e and applies defaults', () => {
    const out = nfeSchema.parse(MINIMAL);
    expect(out).toMatchObject({
      numeracao: 1,
      serie: 1,
      tpEmis: 1,
      estado: '0',
    });
  });

  it('rejects empty chave when provided (must be null or non-empty)', () => {
    expect(nfeSchema.safeParse({ ...MINIMAL, chave: '' }).success).toBe(false);
  });

  it('rejects justificativaContingencia shorter than 15 chars', () => {
    expect(
      nfeSchema.safeParse({
        ...MINIMAL,
        justificativaContingencia: 'curto',
      }).success,
    ).toBe(false);
  });

  it('rejects justificativaContingencia > 255 chars', () => {
    expect(
      nfeSchema.safeParse({
        ...MINIMAL,
        justificativaContingencia: 'x'.repeat(256),
      }).success,
    ).toBe(false);
  });

  it('accepts a valid justificativa', () => {
    const out = nfeSchema.parse({
      ...MINIMAL,
      justificativaContingencia: 'Sefaz indisponível por falha geral.',
    });
    expect(out.justificativaContingencia).toBeTruthy();
  });

  it('rejects unknown estado value', () => {
    expect(nfeSchema.safeParse({ ...MINIMAL, estado: 'z' }).success).toBe(false);
  });

  it('rejects non-integer numeracao / serie', () => {
    expect(nfeSchema.safeParse({ ...MINIMAL, numeracao: 1.5 }).success).toBe(false);
    expect(nfeSchema.safeParse({ ...MINIMAL, serie: 1.5 }).success).toBe(false);
  });

  // Regression: Firebase JS SDK v12 rejects `undefined` in addDoc/setDoc.
  it('rejects missing chave (must be present, even if null)', () => {
    const { chave, ...without } = MINIMAL;
    void chave;
    expect(nfeSchema.safeParse(without).success).toBe(false);
  });

  it('accepts nRec, xml_assinado and retries (the recovery fields)', () => {
    const out = nfeSchema.parse({
      ...MINIMAL,
      nRec: '351000000000000',
      xml_assinado: '<NFe>...</NFe>',
      retries: 2,
    });
    expect(out.nRec).toBe('351000000000000');
    expect(out.xml_assinado).toBe('<NFe>...</NFe>');
    expect(out.retries).toBe(2);
  });

  it('rejects negative retries', () => {
    expect(nfeSchema.safeParse({ ...MINIMAL, retries: -1 }).success).toBe(false);
  });

  it('rejects non-integer retries', () => {
    expect(nfeSchema.safeParse({ ...MINIMAL, retries: 1.5 }).success).toBe(false);
  });

  it('rejects empty xml_assinado / nRec (must be null or non-empty)', () => {
    expect(nfeSchema.safeParse({ ...MINIMAL, xml_assinado: '' }).success).toBe(false);
    expect(nfeSchema.safeParse({ ...MINIMAL, nRec: '' }).success).toBe(false);
  });
});

describe('CHAVE_NFE_REGEX', () => {
  it('matches a 44-character chave and nothing else', () => {
    expect(CHAVE_NFE_REGEX.test('1'.repeat(44))).toBe(true);
    expect(CHAVE_NFE_REGEX.test('35260514200166000187550010000000071000000018')).toBe(true);
    expect(CHAVE_NFE_REGEX.test('1'.repeat(43))).toBe(false);
    expect(CHAVE_NFE_REGEX.test('1'.repeat(45))).toBe(false);
    expect(CHAVE_NFE_REGEX.test('')).toBe(false);
  });

  // NT 2026.004 / RFB IN 2.229-2024. The alphanumeric window is the emitente
  // CNPJ's 12-character body — positions 6–17 — and nothing else.
  it('accepts letters in the CNPJ body (positions 6–17)', () => {
    const alfa = `432601PC3D315K0001${'9'.repeat(26)}`;
    expect(alfa).toHaveLength(44);
    expect(CHAVE_NFE_REGEX.test(alfa)).toBe(true);
  });

  it('rejects letters OUTSIDE that window — where SEFAZ still forbids them', () => {
    // cUF/AAMM prefix (0–5)
    expect(CHAVE_NFE_REGEX.test(`43260A${'1'.repeat(38)}`)).toBe(false);
    // the CNPJ's two check digits (18–19) and everything after
    expect(CHAVE_NFE_REGEX.test(`432601PC3D315K0001A${'9'.repeat(25)}`)).toBe(false);
    expect(CHAVE_NFE_REGEX.test(`${'1'.repeat(43)}A`)).toBe(false);
    // lowercase is never accepted
    expect(CHAVE_NFE_REGEX.test(`432601pc3d315k0001${'9'.repeat(26)}`)).toBe(false);
  });

  it('mirrors the TChNFe XSD facet byte for byte', () => {
    // ⚠️ This constant is a copy of a SEFAZ facet, so the anchor is the SCHEMA,
    // not our history: `TChNFe` in tiposBasico_v4.00.xsd. If the two ever
    // disagree we accept chaves SEFAZ rejects, or reject ones it accepts.
    expect(CHAVE_NFE_REGEX.source).toBe('^[0-9]{6}[0-9A-Z]{12}[0-9]{26}$');
    expect(CHAVE_NFE_REGEX.flags).toBe('');
  });
});

describe('estado labels', () => {
  it('has a label for every estado', () => {
    for (const value of Object.values(ESTADO_NFE)) {
      expect(ESTADO_NFE_LABELS[value]).toBeDefined();
      expect(estadoNFeSchema.safeParse(value).success).toBe(true);
    }
  });
});

describe('nfeMeta', () => {
  it('targets the nfev4 subcollection of pedidos', () => {
    expect(nfeMeta.collectionPath).toBe('pedidos/{pedidoId}/nfev4');
  });

  it('uses the existing nfe BigInt permission bits', () => {
    expect(nfeMeta.permissions.read).toBe(1n << 32n);
    expect(nfeMeta.permissions.write).toBe(1n << 33n);
    expect(nfeMeta.permissions.delete).toBe(1n << 34n);
  });

  it('is registered as a cascade child of pedido (deletes on parent delete)', () => {
    const entry = pedidoMeta.cascade?.find((c) => c.path === nfeMeta.collectionPath);
    expect(entry).toBeDefined();
    expect(entry?.onDelete).toBe('cascade');
  });
});

describe('nfeImprimivel (#1675)', () => {
  const PROC = '<procEventoNFe>…EPEC…</procEventoNFe>';

  it.each([
    [ESTADO_NFE.aprovada, null, true],
    [ESTADO_NFE.epecAprovado, PROC, true],
    // an EPEC registered by an earlier send whose protocol was never recovered
    [ESTADO_NFE.epecAprovado, null, false],
    // the proc alone never makes a doc printable
    [ESTADO_NFE.enviando, PROC, false],
    [ESTADO_NFE.rejeitada, PROC, false],
    [ESTADO_NFE.cancelada, null, false],
    [ESTADO_NFE.error, null, false],
  ] as const)('estado %s · xml_epec_proc %s → %s', (estado, xml_epec_proc, esperado) => {
    expect(nfeImprimivel({ estado, xml_epec_proc })).toBe(esperado);
  });
});

describe('envioSemResposta — a send SEFAZ never answered', () => {
  const MARCA = 'A SEFAZ não respondeu ao envio desta NF-e.';

  it.each([
    [ESTADO_NFE.enviando, null, MARCA],
    [ESTADO_NFE.aguardandoResposta, null, MARCA],
  ] as const)('marked: estado %s · nRec %s · error set → true', (estado, nRec, error) => {
    expect(envioSemResposta({ estado, nRec, error })).toBe(true);
  });

  it.each([
    // the same in-flight anchor, but no mark — an ordinary crash window
    ['no error', ESTADO_NFE.enviando, null, null],
    ['an empty error', ESTADO_NFE.enviando, null, ''],
    ['a blank error', ESTADO_NFE.aguardandoResposta, null, '   '],
    // in flight on a receipt: the reconcile owns it, never this rule
    ['a receipt', ESTADO_NFE.aguardandoResposta, '351000000000001', MARCA],
    // out of flight: the mark no longer describes the doc
    ['rejeitada', ESTADO_NFE.rejeitada, null, MARCA],
    ['error', ESTADO_NFE.error, null, MARCA],
    ['aprovada', ESTADO_NFE.aprovada, null, MARCA],
    ['EPEC aprovado', ESTADO_NFE.epecAprovado, null, MARCA],
  ] as const)('near-miss — %s → false', (_caso, estado, nRec, error) => {
    expect(envioSemResposta({ estado, nRec, error })).toBe(false);
  });

  it('reads a raw stored doc whose error is not a string as unmarked', () => {
    const cru = { estado: ESTADO_NFE.enviando, nRec: null, error: 42 } as unknown as Parameters<
      typeof envioSemResposta
    >[0];
    expect(envioSemResposta(cru)).toBe(false);
  });
});

describe('motivoNaoDesvincularNfe — which NF-e "Desvincular NF-e" may move', () => {
  const CHAVE = '35260514200166000187550010000000071000000018';

  it.each([
    ESTADO_NFE.aprovada,
    ESTADO_NFE.cancelada,
    ESTADO_NFE.numeracaoInutilizada,
    ESTADO_NFE.rejeitada,
    ESTADO_NFE.error,
  ])('a settled estado %s can be unlinked', (estado) => {
    expect(motivoNaoDesvincularNfe({ estado, chave: CHAVE })).toBeNull();
  });

  it.each([
    ESTADO_NFE.gerado,
    ESTADO_NFE.enviando,
    ESTADO_NFE.aguardandoResposta,
    ESTADO_NFE.processamentoCompleto,
    ESTADO_NFE.processamentoCancelado,
  ])('an in-flight estado %s is refused: SEFAZ may still answer it', (estado) => {
    expect(motivoNaoDesvincularNfe({ estado, chave: CHAVE })).toMatch(/processamento/);
  });

  it('an EPEC not yet transmitted is refused with its own reason', () => {
    expect(motivoNaoDesvincularNfe({ estado: ESTADO_NFE.epecAprovado, chave: CHAVE })).toMatch(
      /EPEC/,
    );
  });

  it('covers every estado: none falls through unclassified', () => {
    const permitidos = new Set<EstadoNFe>(
      estadoNFeSchema.options.filter(
        (e) => motivoNaoDesvincularNfe({ estado: e, chave: CHAVE }) === null,
      ),
    );
    expect([...permitidos].sort()).toEqual(['a', 'c', 'e', 'i', 'n']);
  });

  it('a doc without a chave is refused even when settled (near-miss)', () => {
    expect(motivoNaoDesvincularNfe({ estado: ESTADO_NFE.cancelada, chave: null })).toMatch(/chave/);
    expect(motivoNaoDesvincularNfe({ estado: ESTADO_NFE.cancelada, chave: '' })).toMatch(/chave/);
  });

  it('the copy pedido id is deterministic per chave', () => {
    expect(pedidoCopiaDesvinculoId(CHAVE)).toBe(`desvinc-${CHAVE}`);
    expect(pedidoCopiaDesvinculoId(CHAVE)).not.toBe(
      pedidoCopiaDesvinculoId(`${CHAVE.slice(0, 43)}9`),
    );
  });
});
