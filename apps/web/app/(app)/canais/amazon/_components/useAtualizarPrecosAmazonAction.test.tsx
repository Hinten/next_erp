/**
 * `useAtualizarPrecosAmazonAction` — the rail's "Atualizar preços" on
 * `/canais/amazon`: the action's shape, the request each click issues, the
 * refusal it turns a card's bloqueio into, and the remembered contas (the latch
 * and its `sessionStorage`). The card that answers the request has its own test.
 * The ids are obviously fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { SnapshotRow } from '@delfrance/data/hooks';
import { INTEGRACAO_TIPO, type Integracao, integracaoSchema } from '@delfrance/schemas';

import {
  CHAVE_CONTAS_PRECOS_AMAZON,
  lerContasLembradas,
  useAtualizarPrecosAmazonAction,
} from './useAtualizarPrecosAmazonAction';

function linha(id: string, nome: string): SnapshotRow<Integracao> {
  return {
    id,
    path: `integracao/${id}`,
    data: {
      ...integracaoSchema.partial().parse({ tipo: INTEGRACAO_TIPO.amazon }),
      nome,
    } as Integracao,
  } as SnapshotRow<Integracao>;
}

const A = linha('conta-a', 'Conta A');
const B = linha('conta-b', 'Conta B');

beforeEach(() => {
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the action', () => {
  it('is "Atualizar preços", one selected conta at a time, reading no field of the row', () => {
    const { result } = renderHook(() => useAtualizarPrecosAmazonAction());
    const { action } = result.current;
    expect(action.id).toBe('amazon-atualizar-precos');
    expect(action.label).toBe('Atualizar preços');
    expect(action.requiresSelection).toBe(true);
    expect(action.maxSelection).toBe(1);
    // Declared EMPTY, never left out: an undeclared list forces a full read.
    expect(action.rowEligibilityFields).toEqual([]);
    expect(action.confirm).toBeUndefined();
  });

  it('⭐ every click is a NEW request for the clicked conta, even the same conta twice', async () => {
    const { result } = renderHook(() => useAtualizarPrecosAmazonAction());
    expect(result.current.state.pedidoInicio).toBeNull();

    await act(async () => {
      await result.current.action.run([A]);
    });
    const primeiro = result.current.state.pedidoInicio;
    expect(primeiro).toEqual({ contaId: 'conta-a', seq: 1 });

    await act(async () => {
      await result.current.action.run([A]);
    });
    const segundo = result.current.state.pedidoInicio;
    expect(segundo).toEqual({ contaId: 'conta-a', seq: 2 });
    expect(segundo).not.toBe(primeiro);

    await act(async () => {
      await result.current.action.run([B]);
    });
    expect(result.current.state.pedidoInicio).toEqual({ contaId: 'conta-b', seq: 3 });
  });

  it('⚠️ NEAR MISS — a run with no row, or two, issues nothing', async () => {
    const { result } = renderHook(() => useAtualizarPrecosAmazonAction());
    await act(async () => {
      await result.current.action.run([]);
      await result.current.action.run([A, B]);
    });
    expect(result.current.state.pedidoInicio).toBeNull();
  });

  it('⭐ refuses a conta with the reason its card reported, and only that conta', () => {
    const { result } = renderHook(() => useAtualizarPrecosAmazonAction());
    act(() => result.current.state.informarBloqueio('conta-a', 'Motivo falso'));

    const recusa = result.current.action.rowIneligibleReason;
    expect(recusa?.(A)).toBe('Motivo falso');
    expect(recusa?.(B)).toBeNull();

    // The card cleared it: the conta is accepted again.
    act(() => result.current.state.informarBloqueio('conta-a', null));
    expect(result.current.action.rowIneligibleReason?.(A)).toBeNull();
  });

  it('⚠️ NEAR MISS — a report that changes nothing keeps the same action object', () => {
    const { result } = renderHook(() => useAtualizarPrecosAmazonAction());
    act(() => result.current.state.informarBloqueio('conta-a', 'Motivo falso'));
    const antes = result.current.action;
    act(() => result.current.state.informarBloqueio('conta-a', 'Motivo falso'));
    act(() => result.current.state.informarBloqueio('conta-b', null));
    expect(result.current.action).toBe(antes);
  });
});

describe('the remembered contas', () => {
  it('⭐ keeps each conta once, refreshes its label, and stores them for a reload', () => {
    const { result } = renderHook(() => useAtualizarPrecosAmazonAction());
    expect(result.current.state.lembradas).toEqual([]);

    act(() => result.current.state.acompanhar({ id: 'conta-a', nome: 'Conta A' }));
    act(() => result.current.state.acompanhar({ id: 'conta-b', nome: 'Conta B' }));
    act(() => result.current.state.acompanhar({ id: 'conta-a', nome: 'Conta A renomeada' }));
    expect(result.current.state.lembradas).toEqual([
      { id: 'conta-a', nome: 'Conta A renomeada' },
      { id: 'conta-b', nome: 'Conta B' },
    ]);
    expect(JSON.parse(window.sessionStorage.getItem(CHAVE_CONTAS_PRECOS_AMAZON) ?? 'null')).toEqual(
      result.current.state.lembradas,
    );

    // A reload reads them back.
    const { result: depois } = renderHook(() => useAtualizarPrecosAmazonAction());
    expect(depois.current.state.lembradas).toEqual(result.current.state.lembradas);
  });

  it('a click alone remembers nothing: only a start or a cancel sent does', async () => {
    const { result } = renderHook(() => useAtualizarPrecosAmazonAction());
    await act(async () => {
      await result.current.action.run([A]);
    });
    expect(result.current.state.lembradas).toEqual([]);
  });

  it('⭐ dismissing forgets that conta alone, and clears the storage with the last one', () => {
    const { result } = renderHook(() => useAtualizarPrecosAmazonAction());
    act(() => result.current.state.acompanhar({ id: 'conta-a', nome: 'Conta A' }));
    act(() => result.current.state.acompanhar({ id: 'conta-b', nome: 'Conta B' }));

    act(() => result.current.state.dispensar('conta-a'));
    expect(result.current.state.lembradas).toEqual([{ id: 'conta-b', nome: 'Conta B' }]);

    act(() => result.current.state.dispensar('conta-b'));
    expect(result.current.state.lembradas).toEqual([]);
    expect(window.sessionStorage.getItem(CHAVE_CONTAS_PRECOS_AMAZON)).toBeNull();
  });

  it('⚠️ NEAR MISS — dismissing a conta it does not hold changes nothing', () => {
    const { result } = renderHook(() => useAtualizarPrecosAmazonAction());
    act(() => result.current.state.acompanhar({ id: 'conta-a', nome: 'Conta A' }));
    const antes = result.current.state.lembradas;
    act(() => result.current.state.dispensar('conta-x'));
    expect(result.current.state.lembradas).toBe(antes);
  });
});

describe('lerContasLembradas', () => {
  it('reads the valid entries, drops the malformed ones and duplicates, and labels a blank name with the id', () => {
    window.sessionStorage.setItem(
      CHAVE_CONTAS_PRECOS_AMAZON,
      JSON.stringify([
        { id: 'conta-a', nome: 'Conta A' },
        { id: '', nome: 'sem id' },
        { nome: 'sem id nenhum' },
        'lixo',
        { id: 'conta-b', nome: '' },
        { id: 'conta-a', nome: 'Repetida' },
      ]),
    );
    expect(lerContasLembradas()).toEqual([
      { id: 'conta-a', nome: 'Conta A' },
      { id: 'conta-b', nome: 'conta-b' },
    ]);
  });

  it('⚠️ NEAR MISS — a corrupt value, or one that is not a list, is no list', () => {
    window.sessionStorage.setItem(CHAVE_CONTAS_PRECOS_AMAZON, '{não é json');
    expect(lerContasLembradas()).toEqual([]);
    window.sessionStorage.setItem(CHAVE_CONTAS_PRECOS_AMAZON, JSON.stringify({ id: 'conta-a' }));
    expect(lerContasLembradas()).toEqual([]);
  });

  it('a storage the browser refuses is no list', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Bloqueado.', 'SecurityError');
    });
    expect(lerContasLembradas()).toEqual([]);
  });

  it('⚠️ NEAR MISS — any OTHER failure of the storage is not swallowed', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new TypeError('Inesperado.');
    });
    expect(() => lerContasLembradas()).toThrow(TypeError);
  });
});
