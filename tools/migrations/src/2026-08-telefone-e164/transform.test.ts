import { TIPO_CLIENTE } from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';
import {
  buildUpdate,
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
    // Near-miss: the same digits with NO context take the historical BR assumption,
    // and a BR change writes no marker.
    expect(planTelefoneParaAlvo('clientes', {}, '14155552671')).toEqual({
      action: 'change',
      from: '14155552671',
      to: '5514155552671',
      extra: {},
    });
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
      expect(planTelefoneParaAlvo('endereco', data, '14155552671')).toMatchObject({
        to: '5514155552671',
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
    // no context. Pass 1 strips the `+`, pass 2 prefixes 55 — the bug.
    const regraAntiga = (_data: Record<string, unknown>, stored: unknown): TelefonePlanoAlvo => {
      const plan = planTelefone(stored, { internacional: false });
      return plan.action === 'change' ? { ...plan, extra: {} } : plan;
    };
    expect(
      segundoPasso(regraAntiga, CAMPO.endereco, comValor({}, CAMPO.endereco, '+1 415 555 2671')),
    ).toEqual({ action: 'change', from: '14155552671', to: '5514155552671', extra: {} });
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
