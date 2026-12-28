import { describe, expect, it } from 'vitest';

import {
  type SituacaoEtiqueta,
  situacaoDaEtiqueta,
  SITUACOES_ETIQUETA,
  SITUACOES_RETOMAVEIS,
  SITUACOES_SUBSTITUIVEIS,
} from '../../src/melhor-envio/situacaoEtiqueta';
import type { Order } from '../../src/melhor-envio/types';

const T = '2026-12-20 10:00:00';
const de = (campos: Partial<Order>): SituacaoEtiqueta =>
  situacaoDaEtiqueta({ id: 'lbl', ...campos }, 'lbl');

describe('situacaoDaEtiqueta', () => {
  it.each<[string, Partial<Order>, SituacaoEtiqueta]>([
    ['canceled_at', { canceled_at: T, paid_at: T, generated_at: T }, 'cancelada'],
    ['status canceled', { status: 'canceled' }, 'cancelada'],
    ['status cancelled', { status: 'cancelled' }, 'cancelada'],
    ['status expired', { status: 'expired', paid_at: T, generated_at: T }, 'expirada'],
    ['status expired over suspended_at', { status: 'expired', suspended_at: T }, 'expirada'],
    ['suspended_at', { suspended_at: T, paid_at: T }, 'suspensa'],
    ['status paused', { status: 'paused' }, 'suspensa'],
    ['posted_at', { posted_at: T, paid_at: T, generated_at: T }, 'postada'],
    ['status delivered', { status: 'delivered' }, 'postada'],
    ['paid, not generated', { status: 'released', paid_at: T }, 'nao-gerada'],
    ['paid and generated', { status: 'released', paid_at: T, generated_at: T }, 'ativa'],
    ['in the cart', { status: 'pending' }, 'nao-paga'],
  ])('%s', (_r, campos, esperado) => {
    expect(de(campos)).toBe(esperado);
  });

  // Where the fold STOPS: each of these is one step away from "replaceable".
  it.each<[string, Partial<Order>, SituacaoEtiqueta]>([
    ['expired_at alone', { status: 'released', expired_at: T, generated_at: T }, 'ativa'],
    ['status Expired', { status: 'Expired' }, 'indefinida'],
    ['status "canceled "', { status: 'canceled ' }, 'indefinida'],
    ['cancelled AND posted', { canceled_at: T, posted_at: T }, 'postada'],
    ['cancelled AND delivered', { canceled_at: T, status: 'delivered' }, 'postada'],
    ['empty canceled_at', { canceled_at: '', status: 'pending' }, 'nao-paga'],
    ['nothing at all', {}, 'indefinida'],
    ['a status never seen', { status: 'on_hold' }, 'indefinida'],
  ])('NEAR-MISS: %s is not replaceable', (_r, campos, esperado) => {
    const s = de(campos);
    expect(s).toBe(esperado);
    expect(SITUACOES_SUBSTITUIVEIS.has(s)).toBe(false);
  });

  it("another label's answer says nothing about this one", () => {
    expect(situacaoDaEtiqueta({ id: 'other', canceled_at: T }, 'lbl')).toBe('indefinida');
  });

  it('exactly two situations may be replaced, and none of them may be resumed', () => {
    expect(SITUACOES_ETIQUETA.filter((s) => SITUACOES_SUBSTITUIVEIS.has(s))).toEqual([
      'cancelada',
      'expirada',
    ]);
    expect(SITUACOES_ETIQUETA.filter((s) => SITUACOES_RETOMAVEIS.has(s))).toEqual([
      'nao-paga',
      'nao-gerada',
    ]);
  });
});
