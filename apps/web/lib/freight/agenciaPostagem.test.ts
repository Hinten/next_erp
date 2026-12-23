import { describe, expect, it } from 'vitest';
import { UF_SIGLA, type AgenciaPadrao } from '@delfrance/schemas';
import type { Agency } from '@delfrance/integrations-freight-br/http-client';
import { agencyLabel } from './agencyLabel';
import { escolherAgencia, padraoDaTransportadora } from './agenciaPostagem';

const ag = (id: number): Agency => ({ id, name: `Agência ${id}` });
const padrao = (companyId: number, agenciaId: number): AgenciaPadrao => ({
  companyId,
  companyNome: `Transportadora ${companyId}`,
  agenciaId,
  agenciaNome: `Agência ${agenciaId}`,
  uf: UF_SIGLA.SP,
  cidade: 'São Paulo',
});
const BASE = {
  doRemetente: [ag(10), ag(20), ag(30)],
  daCidadeDoPadrao: [],
  padrao: null,
  listaDoPadraoFalhou: false,
  persistida: null,
};

describe('escolherAgencia', () => {
  it('opens with the integration default, over the agency the pedido stored', () => {
    expect(escolherAgencia({ ...BASE, padrao: padrao(2, 30), persistida: 20 })).toEqual({
      id: 30,
      origem: 'padrao',
      padraoAusente: false,
    });
  });

  it('finds a default listed only in its own city', () => {
    expect(
      escolherAgencia({ ...BASE, padrao: padrao(2, 99), daCidadeDoPadrao: [ag(99)] }),
    ).toMatchObject({ id: 99, origem: 'padrao' });
  });

  it('never sends a default Melhor Envio no longer lists: says so and falls back', () => {
    expect(escolherAgencia({ ...BASE, padrao: padrao(2, 99) })).toEqual({
      id: 10,
      origem: 'primeira',
      padraoAusente: true,
    });
    expect(escolherAgencia({ ...BASE, padrao: padrao(2, 99), persistida: 20 })).toEqual({
      id: 20,
      origem: 'pedido',
      padraoAusente: true,
    });
  });

  it('keeps the default when the list could not be READ — that is not "gone"', () => {
    expect(
      escolherAgencia({
        ...BASE,
        doRemetente: [],
        padrao: padrao(2, 99),
        listaDoPadraoFalhou: true,
      }),
    ).toEqual({ id: 99, origem: 'padrao', padraoAusente: false });
  });

  it('without a default: the stored agency when listed, else the first, named as arbitrary', () => {
    expect(escolherAgencia({ ...BASE, persistida: 20 })).toMatchObject({
      id: 20,
      origem: 'pedido',
    });
    // Another carrier's agency, or a text id: neither is on this list.
    expect(escolherAgencia({ ...BASE, persistida: 77 })).toMatchObject({ origem: 'primeira' });
    expect(escolherAgencia({ ...BASE, persistida: '20' })).toMatchObject({ origem: 'primeira' });
  });

  it('a single agency is no arbitrary pick; no agency at all sends none (Correios)', () => {
    expect(escolherAgencia({ ...BASE, doRemetente: [ag(10)] })).toMatchObject({
      id: 10,
      origem: 'unica',
    });
    expect(escolherAgencia({ ...BASE, doRemetente: [] })).toEqual({
      id: null,
      origem: null,
      padraoAusente: false,
    });
  });
});

describe('padraoDaTransportadora', () => {
  const padroes = [padrao(2, 10), padrao(9, 20)];

  it("matches by carrier, never another carrier's default", () => {
    expect(padraoDaTransportadora(padroes, 9, [ag(10)])?.agenciaId).toBe(20);
    expect(padraoDaTransportadora(padroes, 5, [ag(10), ag(20)])).toBeNull();
  });

  it('with the carrier unknown, only a default listed for this label counts', () => {
    expect(padraoDaTransportadora(padroes, null, [ag(20)])?.companyId).toBe(9);
    expect(padraoDaTransportadora(padroes, null, [ag(30)])).toBeNull();
  });
});

describe('agencyLabel', () => {
  it('names the street, so two agencies of one city can be told apart', () => {
    expect(
      agencyLabel({
        id: 1,
        name: 'Jadlog Centro',
        address: {
          address: 'Rua A',
          number: '10',
          district: 'Centro',
          city: { city: 'São Paulo' },
        },
      } as Agency),
    ).toBe('Jadlog Centro — Rua A, 10, Centro, São Paulo');
  });

  it('leaves out what Melhor Envio did not send', () => {
    expect(agencyLabel({ id: 1, name: 'X', address: { city: 'Osasco' } } as Agency)).toBe(
      'X — Osasco',
    );
    expect(agencyLabel({ id: 7, name: ' ' })).toBe('Agência 7');
  });
});
