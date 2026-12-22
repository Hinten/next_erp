import { describe, expect, it } from 'vitest';
import { planClienteBusca } from './transform';

describe('client search backfill', () => {
  it('fills legacy records and is idempotent', () => {
    const cliente = { nome: 'ANA Açucena', telefone: '+55 (11) 98768-9123' };
    const patch = planClienteBusca(cliente);
    expect(patch).toMatchObject({
      nomeBusca: 'ana acucena',
      nomeBuscaFragmentos: expect.arrayContaining(['acu']),
      telefoneBuscaTermos: expect.arrayContaining(['fim:123']),
    });
    expect(planClienteBusca({ ...cliente, ...patch })).toBeNull();
  });

  it('clears stale derived data when the source fields are empty', () => {
    expect(planClienteBusca({ nomeBusca: 'anterior', telefoneBuscaTermos: ['123'] })).toEqual({
      nomeBusca: null,
      nomeBuscaFragmentos: [],
      telefoneBuscaTermos: [],
    });
  });
});
