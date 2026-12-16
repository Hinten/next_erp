import { describe, it, expect } from 'vitest';
import { type EstadoNFe, ESTADO_NFE, UF_SIGLA } from '@delfrance/schemas';
import {
  ESTADOS_FINAIS_NFE,
  applyOutcome,
  classifyCStat,
  cStatToEstado,
  isBloqueada,
  isCStat,
  isEstadoFinalNFe,
  CSTAT_EPEC_DUPLICIDADE,
  CSTAT_EPEC_NAO_SINCRONIZADO,
  EPEC_EVENT_REGISTRADO,
  MAX_LOTE_POLL_RETRIES,
  MAX_RECONCILE_ATTEMPTS,
  nextAction,
  esperaMinimaDoRecibo,
  nextConsultaDelayMs,
  RECONCILE_BASE_DELAY_MS,
  RECONCILE_INDISPONIVEL_DELAY_MS,
  RECONCILE_MAX_DELAY_MS,
  resolveTpEmis,
  slotEncerrado,
} from '../../src/state/index';
import * as barril from '../../src/index';

describe('classifyCStat', () => {
  it.each([
    ['100', 'autorizada'],
    ['150', 'autorizada'],
    ['101', 'cancelada'],
    ['151', 'cancelada'], // cancelamento homologado fora de prazo
    ['102', 'inutilizada'],
    ['103', 'lote-recebido'],
    ['104', 'lote-processado'],
    ['105', 'lote-pendente'],
    ['106', 'lote-nao-localizado'],
    ['107', 'servico-em-operacao'],
    ['108', 'servico-paralisado'],
    ['109', 'servico-paralisado'],
    ['113', 'servico-paralisado'],
    ['114', 'servico-paralisado'],
    ['110', 'denegada'],
    ['204', 'duplicidade'],
    ['205', 'duplicidade'],
    ['218', 'duplicidade'],
    ['252', 'rejeitada-ambiente'],
    ['280', 'rejeitada-certificado'],
    ['290', 'rejeitada-certificado'],
    ['298', 'rejeitada-certificado'],
    ['301', 'denegada'],
    ['302', 'denegada'],
    ['539', 'duplicidade'],
    ['635', 'duplicidade'],
    ['656', 'consumo-indevido'],
    ['215', 'rejeitada-schema'],
    ['225', 'rejeitada-schema'],
    ['999', 'rejeitada'],
    // WIDTH pins (#512): `TStat` is `[0-9]{3,4}` (tiposBasico_v4.00.xsd), and
    // the NT 2025.002 IBS/CBS codes are 4 digits. Each row is also a NEAR-MISS
    // of a 3-digit code it must NOT be confused with: 100/101/102/108/110/656
    // by SUFFIX (1100…1656) and by PREFIX (1000…6560; 110 is a prefix of
    // 1100–1110 too), and the 290–298 numeric range by magnitude (2900) — so an
    // `endsWith`, a `startsWith`, or a range test without an upper bound reds
    // here.
    ['1115', 'rejeitada'],
    ['1100', 'rejeitada'],
    ['1101', 'rejeitada'],
    ['1102', 'rejeitada'],
    ['1108', 'rejeitada'],
    ['1110', 'rejeitada'],
    ['1656', 'rejeitada'],
    ['1000', 'rejeitada'],
    ['1010', 'rejeitada'],
    ['1020', 'rejeitada'],
    ['1080', 'rejeitada'],
    ['6560', 'rejeitada'],
    ['2900', 'rejeitada'],
    // The certificate set 290–298 is EXACT strings (#329). Its edges stay
    // distinct from their neighbours, and a leading-zero 4-digit value — a
    // valid `TStat` shape — is not the 3-digit code it would parse to: the old
    // `Number(cStat)` range folded '0290' onto 290.
    ['291', 'rejeitada-certificado'],
    ['295', 'rejeitada-certificado'],
    ['289', 'rejeitada'],
    ['299', 'rejeitada'],
    ['0290', 'rejeitada'],
    ['0298', 'rejeitada'],
    ['0100', 'rejeitada'],
    ['0656', 'rejeitada'],
  ] as const)('classifies %s as %s', (cStat, expected) => {
    expect(classifyCStat(cStat)).toBe(expected);
  });
});

describe('isCStat — the XSD TStat shape, [0-9]{3,4} (NT 2025.002 §5.1)', () => {
  it.each(['000', '100', '999', '0100', '1115', '9999'])('accepts %j', (v) => {
    expect(isCStat(v)).toBe(true);
  });

  // Near-misses of every kind a looser check would let through: wrong width,
  // surrounding whitespace, signs/exponents a Number() parse accepts, and
  // non-ASCII digits a \d with the `u` flag or a locale parse might accept.
  it.each(['', '1', '10', '12345', 'abc', '10a', ' 100', '100 ', '100\n', '+100', '1e3', '١٠٠'])(
    'rejects %j',
    (v) => {
      expect(isCStat(v)).toBe(false);
    },
  );
});

describe('cStatToEstado', () => {
  it('100 → aprovada', () => {
    expect(cStatToEstado('100')).toBe(ESTADO_NFE.aprovada);
  });
  it('103 (lote-recebido) → aguardandoResposta', () => {
    expect(cStatToEstado('103')).toBe(ESTADO_NFE.aguardandoResposta);
  });
  it('105 (lote-pendente) → aguardandoResposta', () => {
    expect(cStatToEstado('105')).toBe(ESTADO_NFE.aguardandoResposta);
  });
  it('110 (denegada) → rejeitada', () => {
    expect(cStatToEstado('110')).toBe(ESTADO_NFE.rejeitada);
  });
  it('656 (consumo indevido) → error', () => {
    expect(cStatToEstado('656')).toBe(ESTADO_NFE.error);
  });
  it('204 (duplicidade) carries no terminal estado on its own', () => {
    expect(cStatToEstado('204')).toBe(null);
  });
  it('151 (cancelamento fora de prazo) → cancelada', () => {
    expect(cStatToEstado('151')).toBe(ESTADO_NFE.cancelada);
  });
  it('a 4-digit cStat (1115) → rejeitada (#512 width pin)', () => {
    expect(cStatToEstado('1115')).toBe(ESTADO_NFE.rejeitada);
  });
});

// #1733. NT 2024.001 (produção 2024-09-16, Ajuste SINIEF 43/23 — vendored at
// `.claude/skills/nfe/references/sources/nt/2024/NT2024_001_v1_20.pdf`) removed
// denial for mod 55: 302 (RV 5E17-40), 303 (5E17-60) and 307 (1C17-50) became
// rejections, and the emitente's irregularity is now 781 (1C17-38). The número
// is free, so a doc refused with one of them must stay re-emittable once the
// cadastro is regularized. Adding any of them to STATUS_BLOQUEADORES — #1733's
// proposed fix — would strand that pedido for good. 110 and 301 are left
// unpinned: SEFAZ no longer produces them for mod 55, so they can only describe
// an NF-e denied before that date, and blocking them would be harmless.
describe('STATUS_BLOQUEADORES — a cadastro irregularity is a rejection since NT 2024.001', () => {
  it.each(['302', '303', '307', '781'])(
    'cStat %s → rejeitada and NOT bloqueada: the pedido stays re-emittable',
    (cStat) => {
      expect(cStatToEstado(cStat)).toBe(ESTADO_NFE.rejeitada);
      expect(isBloqueada(cStat)).toBe(false);
    },
  );

  // Near-miss: the list is not empty — an authorized NF-e and a received lote
  // still block a re-emit.
  it.each(['100', '103'])('cStat %s stays bloqueada', (cStat) => {
    expect(isBloqueada(cStat)).toBe(true);
  });
});

describe('isEstadoFinalNFe', () => {
  it.each([
    ['0', false], // gerado
    ['1', false], // enviando
    ['2', false], // aguardandoResposta
    ['3', false], // processamentoCompleto
    ['4', false], // processamentoCancelado
    ['a', true], // aprovada
    ['p', false], // epecAprovado — the pós-EPEC transmit still pends
    ['n', false], // rejeitada — re-verifying is the feature's purpose
    ['c', true], // cancelada
    ['i', true], // numeracaoInutilizada
    ['e', false], // error — re-verifying is the feature's purpose
  ] as ReadonlyArray<[EstadoNFe, boolean]>)('%s → %s', (estado, expected) => {
    expect(isEstadoFinalNFe(estado)).toBe(expected);
    expect(ESTADOS_FINAIS_NFE.has(estado)).toBe(expected);
  });

  it('null / undefined are not final', () => {
    expect(isEstadoFinalNFe(null)).toBe(false);
    expect(isEstadoFinalNFe(undefined)).toBe(false);
  });
});

// The emit claims' "closed slot" verdict. A cancelamento by this app leaves the
// doc at `cancelada` with the EVENT's cStat (135/155/573), none of which is in
// STATUS_BLOQUEADORES — judged by cStat alone, a re-emit regenerated that slot
// with the número SEFAZ had consumed and wiped its proc. Pairs: everything
// that closes a slot. Near-misses: what must stay re-emittable, or is routed
// elsewhere, and must NOT be folded into "closed".
describe('slotEncerrado — a closed nfev4 slot is never regenerated', () => {
  it.each([
    { caso: 'cancelada by this app (event 135)', estado: ESTADO_NFE.cancelada, cStat: '135' },
    { caso: 'cancelada fora de prazo (event 155)', estado: ESTADO_NFE.cancelada, cStat: '155' },
    { caso: 'cancelada on a duplicate event (573)', estado: ESTADO_NFE.cancelada, cStat: '573' },
    { caso: 'cancelada with no cStat', estado: ESTADO_NFE.cancelada, cStat: null },
    { caso: 'legacy cancelada (101)', estado: ESTADO_NFE.cancelada, cStat: '101' },
    { caso: 'legacy cancelada (151)', estado: ESTADO_NFE.cancelada, cStat: '151' },
    {
      caso: 'inutilizada by this app (102)',
      estado: ESTADO_NFE.numeracaoInutilizada,
      cStat: '102',
    },
    { caso: 'inutilizada, no cStat', estado: ESTADO_NFE.numeracaoInutilizada, cStat: null },
    { caso: 'inutilizada, rejection cStat', estado: ESTADO_NFE.numeracaoInutilizada, cStat: '215' },
    { caso: 'aprovada (100)', estado: ESTADO_NFE.aprovada, cStat: '100' },
    { caso: 'a no-receipt lote disposition (103)', estado: ESTADO_NFE.enviando, cStat: '103' },
  ])('$caso → closed', ({ estado, cStat }) => {
    expect(slotEncerrado({ estado, cStat })).toBe(true);
  });

  it.each([
    // The fix-and-resend path: regenerated with the SAME número.
    { caso: 'rejeitada (215)', estado: ESTADO_NFE.rejeitada, cStat: '215' },
    {
      caso: 'rejeitada, cadastro irregularity (302, #1733)',
      estado: ESTADO_NFE.rejeitada,
      cStat: '302',
    },
    { caso: 'error (656)', estado: ESTADO_NFE.error, cStat: '656' },
    { caso: 'error, no cStat', estado: ESTADO_NFE.error, cStat: null },
    // Crash-window anchors / placeholders: retransmitted, never closed.
    { caso: 'enviando, no cStat', estado: ESTADO_NFE.enviando, cStat: null },
    { caso: 'aguardandoResposta, no cStat', estado: ESTADO_NFE.aguardandoResposta, cStat: null },
    // The cancelamento event's cStat on any OTHER estado closes nothing: on an
    // EPEC-approved doc 135 is the EPEC's own registration, and the emit routes
    // that doc to the pós-EPEC transmission.
    {
      caso: 'epecAprovado with its EPEC event (135)',
      estado: ESTADO_NFE.epecAprovado,
      cStat: '135',
    },
    { caso: 'epecAprovado, duplicate EPEC (573)', estado: ESTADO_NFE.epecAprovado, cStat: '573' },
    { caso: 'rejeitada carrying 135', estado: ESTADO_NFE.rejeitada, cStat: '135' },
    { caso: 'no estado, no cStat', estado: null, cStat: null },
  ])('$caso → open', ({ estado, cStat }) => {
    expect(slotEncerrado({ estado, cStat })).toBe(false);
  });

  it('is exported from the package barrel', () => {
    expect(barril.slotEncerrado).toBe(slotEncerrado);
  });
});

describe('nextAction', () => {
  it('100 → done-authorized', () => {
    expect(nextAction('100', 0)).toBe('done-authorized');
  });
  it('204 → recover-via-consulta', () => {
    expect(nextAction('204', 0)).toBe('recover-via-consulta');
  });
  it('103 → poll-lote', () => {
    expect(nextAction('103', 0)).toBe('poll-lote');
  });
  it('105 polls while retries below cap', () => {
    expect(nextAction('105', 0)).toBe('poll-lote');
    expect(nextAction('105', MAX_LOTE_POLL_RETRIES - 1)).toBe('poll-lote');
  });
  it('105 backs off once cap reached', () => {
    expect(nextAction('105', MAX_LOTE_POLL_RETRIES)).toBe('backoff');
  });
  it('rejeição com cStat fora dos buckets conhecidos → done-rejected', () => {
    expect(nextAction('999', 0)).toBe('done-rejected');
  });
  it('656 (consumo indevido) → backoff', () => {
    expect(nextAction('656', 0)).toBe('backoff');
  });
  it('a 4-digit cStat (1115) → done-rejected (#512 width pin)', () => {
    expect(nextAction('1115', 0)).toBe('done-rejected');
  });
});

describe('applyOutcome', () => {
  it('autorização stamps aprovada and resets retries', () => {
    const patch = applyOutcome(
      { estado: ESTADO_NFE.aguardandoResposta, retries: 2 },
      { cStat: '100', xMotivo: 'Autorizado o uso da NF-e' },
    );
    expect(patch).toEqual({
      estado: ESTADO_NFE.aprovada,
      cStat: '100',
      xMotivo: 'Autorizado o uso da NF-e',
      retries: 0,
      nRec: null,
      action: 'done-authorized',
      tMed: null,
    });
  });

  it('lote pendente (105) increments retries', () => {
    const patch = applyOutcome(
      { estado: ESTADO_NFE.aguardandoResposta, retries: 1 },
      { cStat: '105', xMotivo: 'Lote em processamento' },
    );
    expect(patch.estado).toBe(ESTADO_NFE.aguardandoResposta);
    expect(patch.retries).toBe(2);
    expect(patch.action).toBe('poll-lote');
  });

  it('duplicidade preserva nRec extraído', () => {
    const patch = applyOutcome(
      { estado: ESTADO_NFE.enviando, retries: 0 },
      {
        cStat: '204',
        xMotivo: 'Rejeição: Duplicidade de NF-e [nRec:351000000000000]',
        nRec: '351000000000000',
      },
    );
    expect(patch.action).toBe('recover-via-consulta');
    expect(patch.nRec).toBe('351000000000000');
    expect(patch.estado).toBe(ESTADO_NFE.enviando);
  });

  it('rejeição genérica → estado rejeitada', () => {
    const patch = applyOutcome(
      { estado: ESTADO_NFE.enviando, retries: 0 },
      { cStat: '999', xMotivo: 'Rejeição: motivo desconhecido' },
    );
    expect(patch.estado).toBe(ESTADO_NFE.rejeitada);
    expect(patch.action).toBe('done-rejected');
  });

  it('retries default to 0 when current value is null', () => {
    const patch = applyOutcome(
      { estado: ESTADO_NFE.aguardandoResposta, retries: null },
      { cStat: '105', xMotivo: 'Lote em processamento' },
    );
    expect(patch.retries).toBe(1);
  });

  // Anti-regression defense: consSitNFe for a cancelada/inutilizada NF-e
  // still returns the ORIGINAL authorization protNFe (cStat 100) — an
  // autorizada outcome must never downgrade a final estado back to aprovada.
  describe('cancelada/inutilizada anti-regression defense', () => {
    it("cancelada + outcome 100 → stays 'c' done-terminal, keeping the provided cStat/xMotivo", () => {
      const patch = applyOutcome(
        {
          estado: ESTADO_NFE.cancelada,
          retries: 3,
          cStat: '101',
          xMotivo: 'Cancelamento de NF-e homologado',
        },
        { cStat: '100', xMotivo: 'Autorizado o uso da NF-e' },
      );
      expect(patch).toEqual({
        estado: ESTADO_NFE.cancelada,
        cStat: '101',
        xMotivo: 'Cancelamento de NF-e homologado',
        retries: 0,
        nRec: null,
        action: 'done-terminal',
        tMed: null,
      });
    });

    it("cancelada + outcome 100 WITHOUT current cStat/xMotivo → stays 'c' with the outcome's", () => {
      const patch = applyOutcome(
        { estado: ESTADO_NFE.cancelada, retries: 0 },
        { cStat: '100', xMotivo: 'Autorizado o uso da NF-e' },
      );
      expect(patch.estado).toBe(ESTADO_NFE.cancelada);
      expect(patch.action).toBe('done-terminal');
      expect(patch.cStat).toBe('100');
    });

    it("inutilizada + outcome 100 → stays 'i' done-terminal", () => {
      const patch = applyOutcome(
        { estado: ESTADO_NFE.numeracaoInutilizada, retries: 0, cStat: '102', xMotivo: 'Inut' },
        { cStat: '100', xMotivo: 'Autorizado o uso da NF-e' },
      );
      expect(patch.estado).toBe(ESTADO_NFE.numeracaoInutilizada);
      expect(patch.cStat).toBe('102');
      expect(patch.action).toBe('done-terminal');
    });

    it("cancelada + outcome 105 (lote-pendente) → stays 'c' done-terminal, no retry scheduled", () => {
      const patch = applyOutcome(
        { estado: ESTADO_NFE.cancelada, retries: 2, cStat: '101', xMotivo: 'Cancelamento' },
        { cStat: '105', xMotivo: 'Lote em processamento', tMed: '5' },
      );
      expect(patch).toEqual({
        estado: ESTADO_NFE.cancelada,
        cStat: '101',
        xMotivo: 'Cancelamento',
        retries: 0,
        nRec: null,
        action: 'done-terminal',
        tMed: null,
      });
    });

    it("cancelada + a business rejection → stays 'c' done-terminal", () => {
      const patch = applyOutcome(
        { estado: ESTADO_NFE.cancelada, retries: 0, cStat: '101', xMotivo: 'Cancelamento' },
        { cStat: '999', xMotivo: 'Rejeição: Erro não catalogado' },
      );
      expect(patch.estado).toBe(ESTADO_NFE.cancelada);
      expect(patch.cStat).toBe('101');
      expect(patch.action).toBe('done-terminal');
    });

    it("inutilizada + outcome 656 (consumo indevido) → stays 'i' done-terminal", () => {
      const patch = applyOutcome(
        { estado: ESTADO_NFE.numeracaoInutilizada, retries: 0, cStat: '102', xMotivo: 'Inut' },
        { cStat: '656', xMotivo: 'Rejeição: Consumo Indevido' },
      );
      expect(patch.estado).toBe(ESTADO_NFE.numeracaoInutilizada);
      expect(patch.cStat).toBe('102');
      expect(patch.action).toBe('done-terminal');
    });

    it("cancelada + outcome 204 (duplicidade, mapped-null) → stays 'c' done-terminal, never recover-via-consulta", () => {
      const patch = applyOutcome(
        { estado: ESTADO_NFE.cancelada, retries: 0, cStat: '101', xMotivo: 'Cancelamento' },
        { cStat: '204', xMotivo: 'Rejeição: Duplicidade de NF-e [nRec:351000000000123]' },
      );
      expect(patch.estado).toBe(ESTADO_NFE.cancelada);
      expect(patch.action).toBe('done-terminal');
    });

    it("same-estado outcome flows through normally: cancelada + outcome 101 → 'c' with the outcome's cStat", () => {
      const patch = applyOutcome(
        { estado: ESTADO_NFE.cancelada, retries: 0, cStat: '999', xMotivo: 'stale' },
        { cStat: '101', xMotivo: 'Cancelamento de NF-e homologado' },
      );
      expect(patch.estado).toBe(ESTADO_NFE.cancelada);
      expect(patch.cStat).toBe('101');
      expect(patch.xMotivo).toBe('Cancelamento de NF-e homologado');
      expect(patch.action).toBe('done-terminal');
    });

    it("forward transition stays allowed: aprovada + outcome 101 → 'c'", () => {
      const patch = applyOutcome(
        { estado: ESTADO_NFE.aprovada, retries: 0, cStat: '100', xMotivo: 'Autorizado' },
        { cStat: '101', xMotivo: 'Cancelamento de NF-e homologado' },
      );
      expect(patch.estado).toBe(ESTADO_NFE.cancelada);
      expect(patch.cStat).toBe('101');
      expect(patch.action).toBe('done-terminal');
    });

    it("aprovada + outcome 204 (duplicidade, no estado of its own) → stays 'a'", () => {
      const patch = applyOutcome(
        { estado: ESTADO_NFE.aprovada, retries: 0, cStat: '100', xMotivo: 'Autorizado' },
        { cStat: '204', xMotivo: 'Rejeição: Duplicidade de NF-e [nRec:351000000000123]' },
      );
      expect(patch.estado).toBe(ESTADO_NFE.aprovada);
      expect(patch.cStat).toBe('204');
    });
  });
});

describe('nextConsultaDelayMs', () => {
  it('attempt 0 respects SEFAZ tMed (seconds → ms) when present', () => {
    expect(nextConsultaDelayMs(0, '3')).toBe(3000);
    expect(nextConsultaDelayMs(0, 5)).toBe(5000);
  });

  it('attempt 0 falls back to the base delay when tMed is absent/invalid', () => {
    expect(nextConsultaDelayMs(0)).toBe(RECONCILE_BASE_DELAY_MS);
    expect(nextConsultaDelayMs(0, null)).toBe(RECONCILE_BASE_DELAY_MS);
    expect(nextConsultaDelayMs(0, '0')).toBe(RECONCILE_BASE_DELAY_MS);
    expect(nextConsultaDelayMs(0, 'abc')).toBe(RECONCILE_BASE_DELAY_MS);
  });

  it('attempt 0 caps a huge tMed at the max delay', () => {
    expect(nextConsultaDelayMs(0, '99999')).toBe(RECONCILE_MAX_DELAY_MS);
  });

  it('later attempts back off exponentially (deterministic — base·2^n, capped)', () => {
    // Deterministic so the backstop due-gate (proximaConsultaEm) can be derived
    // from the same value and never drift ahead of the task (#77 review).
    for (const attempt of [1, 2, 3]) {
      const expected = Math.min(RECONCILE_BASE_DELAY_MS * 2 ** attempt, RECONCILE_MAX_DELAY_MS);
      expect(nextConsultaDelayMs(attempt)).toBe(expected);
      // Stable across calls — no random jitter.
      expect(nextConsultaDelayMs(attempt)).toBe(nextConsultaDelayMs(attempt));
    }
  });

  it('never exceeds the max delay even for large attempts', () => {
    for (const attempt of [8, 12, 20]) {
      expect(nextConsultaDelayMs(attempt)).toBe(RECONCILE_MAX_DELAY_MS);
    }
  });

  it('MAX_RECONCILE_ATTEMPTS is a sane positive cap', () => {
    expect(MAX_RECONCILE_ATTEMPTS).toBeGreaterThan(0);
    expect(Number.isInteger(MAX_RECONCILE_ATTEMPTS)).toBe(true);
  });
});

describe('esperaMinimaDoRecibo — a paralisado receipt is paced, never polled at backoff (#1654)', () => {
  it('RECONCILE_INDISPONIVEL_DELAY_MS is one hour — longer than any backoff step', () => {
    expect(RECONCILE_INDISPONIVEL_DELAY_MS).toBe(3_600_000);
    expect(RECONCILE_INDISPONIVEL_DELAY_MS).toBeGreaterThan(RECONCILE_MAX_DELAY_MS);
  });

  it.each(['108', '109', '113', '114'])(
    'lote cStat %s (serviço paralisado) → one hour',
    (cStat) => {
      expect(esperaMinimaDoRecibo(cStat)).toBe(RECONCILE_INDISPONIVEL_DELAY_MS);
    },
  );

  it.each(['104', '105', '106', '107', '103', '656', '1080', '1090', 'abc', ''])(
    'lote cStat %s → null (the normal backoff applies)',
    (cStat) => {
      expect(esperaMinimaDoRecibo(cStat)).toBeNull();
    },
  );

  it('over the whole 3/4-digit space, non-null exactly for 108/109/113/114', () => {
    const todos = Array.from({ length: 10_000 }, (_, i) => String(i).padStart(3, '0'));
    expect(todos.filter((c) => esperaMinimaDoRecibo(c) != null)).toEqual([
      '108',
      '109',
      '113',
      '114',
    ]);
  });

  it('both are exported from the package barrel (apps/nfe imports them from there)', () => {
    expect(barril.RECONCILE_INDISPONIVEL_DELAY_MS).toBe(RECONCILE_INDISPONIVEL_DELAY_MS);
    expect(barril.esperaMinimaDoRecibo).toBe(esperaMinimaDoRecibo);
  });
});

describe('resolveTpEmis', () => {
  it('mode none → 1 for any UF', () => {
    expect(resolveTpEmis(UF_SIGLA.SP)).toBe(1);
    expect(resolveTpEmis(UF_SIGLA.PR, 'none')).toBe(1);
  });

  it("mode 'svc' resolves per UF — SP (SVC-AN) → 6", () => {
    expect(resolveTpEmis(UF_SIGLA.SP, 'svc')).toBe(6);
    expect(resolveTpEmis(UF_SIGLA.MG, 'svc')).toBe(6);
  });

  it("mode 'svc' resolves per UF — PR (SVC-RS) → 7", () => {
    expect(resolveTpEmis(UF_SIGLA.PR, 'svc')).toBe(7);
    expect(resolveTpEmis(UF_SIGLA.BA, 'svc')).toBe(7);
  });

  it("mode 'epec' → 4 for ANY UF (the evento goes to the Ambiente Nacional)", () => {
    expect(resolveTpEmis(UF_SIGLA.SP, 'epec')).toBe(4);
    expect(resolveTpEmis(UF_SIGLA.PR, 'epec')).toBe(4);
    expect(resolveTpEmis(UF_SIGLA.AM, 'epec')).toBe(4);
  });
});

describe('EPEC constants', () => {
  it('135 AND 136 both register the EPEC (legacy parity — unlike CC-e, where 136 rejects)', () => {
    expect(EPEC_EVENT_REGISTRADO.has('135')).toBe(true);
    expect(EPEC_EVENT_REGISTRADO.has('136')).toBe(true);
    expect(EPEC_EVENT_REGISTRADO.size).toBe(2);
  });

  it('468 = EPEC não sincronizado (keep estado p + retry); 485 = duplicidade de EPEC', () => {
    expect(CSTAT_EPEC_NAO_SINCRONIZADO).toBe('468');
    expect(CSTAT_EPEC_DUPLICIDADE).toBe('485');
  });
});
