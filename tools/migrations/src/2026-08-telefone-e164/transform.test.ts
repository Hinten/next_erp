import { TIPO_CLIENTE } from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';
import {
  buildUpdate,
  ehNumeracaoBrPlausivel,
  planTelefone,
  planTelefoneParaAlvo,
  readNested,
  SKIP_REASON,
  type TelefoneAlvo,
  type TelefonePlanoAlvo,
} from './transform';
import { resolveTargets, TARGETS, UnknownTargetError } from './migrate';

describe('planTelefone', () => {
  it('normalizes a raw 10/11-digit BR number — the Flutter shape', () => {
    expect(planTelefone('11999998888')).toEqual({
      action: 'change',
      from: '11999998888',
      to: '5511999998888',
    });
    expect(planTelefone('1133334444')).toEqual({
      action: 'change',
      from: '1133334444',
      to: '551133334444',
    });
  });

  it('normalizes a punctuated value', () => {
    expect(planTelefone('(11) 99999-8888')).toMatchObject({ to: '5511999998888' });
    expect(planTelefone('+55 11 99999-8888')).toMatchObject({ to: '5511999998888' });
  });

  it('is IDEMPOTENT — an already-canonical value is skipped, not rewritten', () => {
    // This is what makes the migration re-runnable, which matters because the
    // legacy app keeps writing the raw shape into the source project until the
    // cutover switches it off.
    expect(planTelefone('5511999998888')).toEqual({
      action: 'skip',
      reason: SKIP_REASON.alreadyNormalized,
      value: '5511999998888',
    });
  });

  it('re-planning its own output is always a skip', () => {
    const first = planTelefone('11999998888');
    expect(first.action).toBe('change');
    if (first.action !== 'change') return;
    expect(planTelefone(first.to).action).toBe('skip');
  });

  it('skips a MASKED value — normalizing would invent digits', () => {
    expect(planTelefone('11*****8888')).toMatchObject({
      action: 'skip',
      reason: SKIP_REASON.masked,
    });
  });

  it('skips anything that would fail clienteSchema after normalization', () => {
    // Writing one of these makes the record unsavable from the web form —
    // strictly worse than leaving it alone.
    expect(planTelefone('123')).toMatchObject({ action: 'skip', reason: SKIP_REASON.invalid });
    expect(planTelefone('sem telefone')).toMatchObject({
      action: 'skip',
      reason: SKIP_REASON.invalid,
    });
    expect(planTelefone('9'.repeat(16))).toMatchObject({
      action: 'skip',
      reason: SKIP_REASON.invalid,
    });
  });

  it('leaves a foreign number alone — it already carries a country code', () => {
    expect(planTelefone('441632960961')).toMatchObject({
      action: 'skip',
      reason: SKIP_REASON.alreadyNormalized,
    });
  });

  it('preserves explicit international context for 10/11-digit foreign numbers', () => {
    expect(planTelefone('+1 415 555 2671', { internacional: true })).toMatchObject({
      to: '14155552671',
    });
    expect(planTelefone('14155552671', { internacional: true })).toMatchObject({
      action: 'skip',
      reason: SKIP_REASON.alreadyNormalized,
    });
    expect(planTelefone('11999998888')).toMatchObject({ to: '5511999998888' });
    expect(planTelefone('BSUID-14155552671', { internacional: true })).toMatchObject({
      action: 'skip',
      reason: SKIP_REASON.invalid,
    });
  });

  describe('BR numbering — the fold refuses only what cannot be a BR phone', () => {
    // Legacy rows that already began with 55 and were cut to 10/11 digits. The
    // old plan read 55 as the DDD and wrote 5555…, a valid-looking wrong number
    // that every later pass would see as already-normalized.
    it.each([
      ['55169811084', '11 digits, local 169811084 does not start with 9'],
      ['55219846544', '11 digits, local 219846544 does not start with 9'],
      ['55129817337', '11 digits, local 129817337 does not start with 9'],
      ['5512225731', '10 digits, local 12225731 starts with 1'],
      ['5515042118', '10 digits, local 15042118 starts with 1'],
      ['(55) 16981-1084', 'the same digits, punctuated'],
      ['0119999888', 'DDD with a 0'],
      ['1099998888', 'DDD ending in 0'],
      ['11099998888', '11 digits, local starts with 0'],
    ])('SKIPS %s (%s)', (stored) => {
      expect(planTelefone(stored)).toEqual({
        action: 'skip',
        reason: SKIP_REASON.numeracaoBrInvalida,
        value: stored,
      });
    });

    // Near-misses: real BR shapes, including genuine DDD 55 (Rio Grande do Sul).
    it.each([
      ['12982192222', '5512982192222', 'mobile, DDD 12'],
      ['55982914919', '5555982914919', 'mobile, DDD 55'],
      ['5539114078', '555539114078', 'landline, DDD 55'],
      ['3186664267', '553186664267', 'pre-2016 8-digit mobile'],
      ['1129998888', '551129998888', '8-digit local starting with 2'],
      ['1199998888', '551199998888', '8-digit local starting with 9'],
    ])('still CONVERTS %s → %s (%s)', (stored, to) => {
      expect(planTelefone(stored)).toEqual({ action: 'change', from: stored, to });
    });

    it('leaves already-normalized and +international values alone', () => {
      // 12/13 digits are never read as DDD + local, even when the digits after
      // 55 would fail the BR shape.
      for (const stored of ['5555169811084', '5512982192222', '555539114078']) {
        expect(planTelefone(stored)).toMatchObject({ reason: SKIP_REASON.alreadyNormalized });
      }
      // An explicit `+` or the international normalizer keeps its own country
      // code: the BR numbering check does not apply.
      expect(planTelefone('+1 415 555 2671')).toMatchObject({ to: '14155552671' });
      expect(planTelefone('14155552671', { internacional: true })).toMatchObject({
        reason: SKIP_REASON.alreadyNormalized,
      });
      expect(planTelefoneParaAlvo('clientes', {}, '+1 415 555 2671')).toMatchObject({
        to: '14155552671',
      });
      expect(planTelefoneParaAlvo('endereco', {}, '+1 415 555 2671')).toMatchObject({
        reason: SKIP_REASON.ambiguousInternational,
      });
    });

    it('applies on every target through planTelefoneParaAlvo', () => {
      for (const alvo of ALVOS) {
        expect(planTelefoneParaAlvo(alvo, {}, '55169811084')).toMatchObject({
          reason: SKIP_REASON.numeracaoBrInvalida,
        });
        expect(planTelefoneParaAlvo(alvo, {}, '55982914919')).toMatchObject({
          to: '5555982914919',
        });
      }
    });

    it('ehNumeracaoBrPlausivel checks the boundaries of each digit', () => {
      expect(ehNumeracaoBrPlausivel('11999998888')).toBe(true);
      expect(ehNumeracaoBrPlausivel('1122223333')).toBe(true);
      expect(ehNumeracaoBrPlausivel('99999998888')).toBe(true);
      expect(ehNumeracaoBrPlausivel('11899998888')).toBe(false); // 9-digit local, 8 first
      expect(ehNumeracaoBrPlausivel('1112223333')).toBe(false); // 8-digit local, 1 first
      expect(ehNumeracaoBrPlausivel('1102223333')).toBe(false); // 8-digit local, 0 first
      expect(ehNumeracaoBrPlausivel('112223333')).toBe(false); // 9 digits
      expect(ehNumeracaoBrPlausivel('119999988880')).toBe(false); // 12 digits
    });
  });

  it('treats absent, empty and non-string as nothing to do', () => {
    for (const value of [null, undefined, '', '   ', 11999998888, {}, []]) {
      expect(planTelefone(value)).toMatchObject({ action: 'skip', reason: SKIP_REASON.empty });
    }
  });
});

/** Write `to` at a (possibly nested) path, copying every map on the way. */
function comValor(
  data: Readonly<Record<string, unknown>>,
  path: readonly string[],
  to: unknown,
): Record<string, unknown> {
  const [cabeca, ...resto] = path as [string, ...string[]];
  if (resto.length === 0) return { ...data, [cabeca]: to };
  const filho = data[cabeca];
  const mapa =
    filho !== null && typeof filho === 'object' ? (filho as Record<string, unknown>) : {};
  return { ...data, [cabeca]: comValor(mapa, resto, to) };
}

/** Apply a `change` the way `update()` would: the phone leaf plus the extra fields. */
function aplicar(
  data: Readonly<Record<string, unknown>>,
  path: readonly string[],
  plan: Extract<TelefonePlanoAlvo, { action: 'change' }>,
): Record<string, unknown> {
  return { ...comValor(data, path, plan.to), ...plan.extra };
}

const CAMPO: Record<TelefoneAlvo, readonly string[]> = Object.fromEntries(
  TARGETS.map((t) => [t.name, t.field]),
) as Record<TelefoneAlvo, readonly string[]>;
const ALVOS = TARGETS.map((t) => t.name);

/** The corpus shapes the fixed-point property runs over. */
const FIXTURES = [
  '+1 415 555 2671',
  '+1 (212) 555-0100',
  '11999998888',
  '(11) 99999-8888',
  '+55 11 99999-8888',
  '+44 20 7946 0958',
  '441632960961',
  '5511999998888',
  '14155552671',
  '1133334444',
  '+47 2234 5678',
  '55169811084',
  '5512225731',
  '55982914919',
  '5539114078',
  '3186664267',
];

/** The context a cliente may carry; meaningless (and ignored) on every other target. */
const CONTEXTOS: ReadonlyArray<Record<string, unknown>> = [
  {},
  { tipo: TIPO_CLIENTE.pessoaFisica },
  { tipo: TIPO_CLIENTE.estrangeiro },
  { telefoneGerenciado: true },
  { telefoneGerenciado: false },
];

/**
 * Run a plan, apply it, and plan the RESULT again — the second pass the
 * idempotence claim promises is free. Returns the second verdict, or `null`
 * when the first pass already wrote nothing.
 */
function segundoPasso(
  plano: (data: Record<string, unknown>, stored: unknown) => TelefonePlanoAlvo,
  path: readonly string[],
  inicial: Record<string, unknown>,
): TelefonePlanoAlvo | null {
  const primeiro = plano(inicial, readNested(inicial, path));
  if (primeiro.action !== 'change') return null;
  const depois = aplicar(inicial, path, primeiro);
  return plano(depois, readNested(depois, path));
}

describe('planTelefoneParaAlvo', () => {
  it('clientes keeps the #1084 rule — explicit +, Estrangeiro or telefoneGerenciado', () => {
    expect(planTelefoneParaAlvo('clientes', {}, '+1 415 555 2671')).toEqual({
      action: 'change',
      from: '+1 415 555 2671',
      to: '14155552671',
      extra: { telefoneGerenciado: true },
    });
    expect(
      planTelefoneParaAlvo('clientes', { tipo: TIPO_CLIENTE.estrangeiro }, '14155552671'),
    ).toMatchObject({ action: 'skip', reason: SKIP_REASON.alreadyNormalized });
    expect(
      planTelefoneParaAlvo('clientes', { telefoneGerenciado: true }, '14155552671'),
    ).toMatchObject({ action: 'skip', reason: SKIP_REASON.alreadyNormalized });
    // Near-miss: the same digits with NO context take the BR path, where they
    // are not a possible BR number (DDD 14 + a 9-digit local not starting with
    // 9), so they are refused rather than prefixed with 55.
    expect(planTelefoneParaAlvo('clientes', {}, '14155552671')).toEqual({
      action: 'skip',
      reason: SKIP_REASON.numeracaoBrInvalida,
      value: '14155552671',
    });
    // A BR change writes no marker.
    expect(
      planTelefoneParaAlvo('clientes', { tipo: TIPO_CLIENTE.pessoaFisica }, '11999998888'),
    ).toEqual({ action: 'change', from: '11999998888', to: '5511999998888', extra: {} });
  });

  it('a short +foreign number on a context-free target is SKIPPED with its + intact', () => {
    for (const alvo of ['endereco', 'filial', 'intFrete', 'cheque'] as const) {
      expect(planTelefoneParaAlvo(alvo, {}, '+1 415 555 2671')).toEqual({
        action: 'skip',
        reason: SKIP_REASON.ambiguousInternational,
        value: '+1 415 555 2671',
      });
      // Near-miss: the raw legacy BR shape on the same target is still a change.
      expect(planTelefoneParaAlvo(alvo, {}, '11999998888')).toEqual({
        action: 'change',
        from: '11999998888',
        to: '5511999998888',
        extra: {},
      });
    }
  });

  it('the ambiguity is exactly 10/11 digits behind a + — the boundaries stay distinct', () => {
    // 10 digits behind a `+`: ambiguous.
    expect(planTelefoneParaAlvo('endereco', {}, '+1 212 555 010')).toMatchObject({
      reason: SKIP_REASON.ambiguousInternational,
    });
    // 12+ digits behind a `+`: the country code is unambiguous, normalize it.
    expect(planTelefoneParaAlvo('endereco', {}, '+44 20 7946 0958')).toMatchObject({
      action: 'change',
      to: '442079460958',
    });
    expect(planTelefoneParaAlvo('endereco', {}, '+55 11 99999-8888')).toMatchObject({
      action: 'change',
      to: '5511999998888',
    });
    // 9 digits behind a `+`: too short to be any phone — invalid, as before.
    expect(planTelefoneParaAlvo('endereco', {}, '+1 212 555 01')).toMatchObject({
      reason: SKIP_REASON.invalid,
    });
    // A masked value keeps its own, more specific reason.
    expect(planTelefoneParaAlvo('endereco', {}, '+1 415 *** 2671')).toMatchObject({
      reason: SKIP_REASON.masked,
    });
  });

  it('non-clientes targets read NO context from the document', () => {
    // `CAMPOS_DE_CONTEXTO` lists nothing for them; this is what makes that true.
    for (const data of CONTEXTOS) {
      // With the cliente context these digits would be `already-normalized`.
      expect(planTelefoneParaAlvo('endereco', data, '14155552671')).toMatchObject({
        reason: SKIP_REASON.numeracaoBrInvalida,
      });
      expect(planTelefoneParaAlvo('endereco', data, '+1 415 555 2671')).toMatchObject({
        reason: SKIP_REASON.ambiguousInternational,
      });
    }
  });

  it('FIXED POINT for every target: a second pass over its own output never changes anything', () => {
    const falhas: string[] = [];
    for (const alvo of ALVOS) {
      for (const contexto of CONTEXTOS) {
        for (const telefone of FIXTURES) {
          const inicial = comValor(contexto, CAMPO[alvo], telefone);
          const segundo = segundoPasso(
            (data, stored) => planTelefoneParaAlvo(alvo, data, stored),
            CAMPO[alvo],
            inicial,
          );
          if (segundo?.action === 'change') {
            falhas.push(`${alvo} ${JSON.stringify(contexto)} ${telefone} → ${segundo.to}`);
          }
        }
      }
    }
    expect(falhas).toEqual([]);
  });

  it('the fixed-point harness catches the old context-free rule (it is not vacuous)', () => {
    // The pre-fix decision for endereco/filial/intFrete/cheque: planTelefone with
    // no context. Pass 1 strips the `+`, pass 2 prefixes 55 — the bug. A foreign
    // number whose digits also read as a plausible BR number (`47` is a real
    // DDD) — a US one no longer shows it, since its bare digits are now
    // refused as `numeracao-br-invalida`.
    const regraAntiga = (_data: Record<string, unknown>, stored: unknown): TelefonePlanoAlvo => {
      const plan = planTelefone(stored, { internacional: false });
      return plan.action === 'change' ? { ...plan, extra: {} } : plan;
    };
    expect(
      segundoPasso(regraAntiga, CAMPO.endereco, comValor({}, CAMPO.endereco, '+47 2234 5678')),
    ).toEqual({ action: 'change', from: '4722345678', to: '554722345678', extra: {} });
  });
});

describe('readNested', () => {
  it('reads a top-level and a nested field', () => {
    expect(readNested({ telefone: '11999998888' }, ['telefone'])).toBe('11999998888');
    expect(readNested({ sede: { telefone: '11999998888' } }, ['sede', 'telefone'])).toBe(
      '11999998888',
    );
  });

  it('returns undefined for a missing or non-object segment instead of throwing', () => {
    // These documents predate the schema and are read raw.
    expect(readNested({}, ['sede', 'telefone'])).toBeUndefined();
    expect(readNested({ sede: null }, ['sede', 'telefone'])).toBeUndefined();
    expect(readNested({ sede: 'nao-e-objeto' }, ['sede', 'telefone'])).toBeUndefined();
  });
});

describe('buildUpdate', () => {
  it('emits a DOTTED key so a nested map is not replaced', () => {
    // `update({ sede: { telefone } })` would wipe every sibling field of
    // `sede`; the dotted form touches exactly the one leaf.
    expect(buildUpdate(['sede', 'telefone'], '5511999998888')).toEqual({
      'sede.telefone': '5511999998888',
    });
    expect(buildUpdate(['telefone'], '5511999998888')).toEqual({ telefone: '5511999998888' });
  });
});

describe('resolveTargets', () => {
  it('defaults to clientes alone — the endereço family is opt-in', () => {
    expect(resolveTargets([]).map((t) => t.name)).toEqual(['clientes']);
  });

  it('allows every address target now that the ME boundary emits local phones', () => {
    expect(resolveTargets(['endereco', 'filial', 'intFrete']).map((t) => t.name)).toEqual([
      'endereco',
      'filial',
      'intFrete',
    ]);
  });

  it('resolves an explicit selection in the order given', () => {
    expect(resolveTargets(['cheque', 'clientes']).map((t) => t.name)).toEqual([
      'cheque',
      'clientes',
    ]);
  });

  it('rejects an unknown target rather than silently migrating nothing', () => {
    expect(() => resolveTargets(['clientes', 'typo'])).toThrow(UnknownTargetError);
  });

  it('de-duplicates — a repeated target must not scan the group twice', () => {
    // Each target is a full collection-group scan (on its declared key index,
    // #1895) billed by data scanned, so a duplicate silently doubles the bill
    // for no work.
    expect(resolveTargets(['clientes', 'clientes']).map((t) => t.name)).toEqual(['clientes']);
    expect(resolveTargets(['cheque', 'clientes', 'cheque']).map((t) => t.name)).toEqual([
      'cheque',
      'clientes',
    ]);
  });
});
