import { describe, expect, it } from 'vitest';
import { PERM, rulesClaimsFromBits } from '@delfrance/auth';
import { AccessError } from '@delfrance/data/admin/cargo-claims';
import { encodePermissoes } from '@delfrance/schemas';
import { planejarClaims, stripLegacyClaims, type UsuarioAcesso } from './transform';

const operador: UsuarioAcesso = {
  cargos: ['vendas'],
  ativo: true,
  colaborador: true,
  isSuperUser: false,
  externalId: null,
};
const bits = PERM.pedido.read | PERM.pedido.write;
const cargos = new Map([['vendas', { permissoes: encodePermissoes(bits) }]]);
const esperado = { permissions: bits.toString(), su: false, ...rulesClaimsFromBits(bits) };

describe('stripLegacyClaims', () => {
  it('drops exactly the legacy per-code keys', () => {
    const { claims, removidas } = stripLegacyClaims({
      p8: 3,
      '1hp': 1,
      su: 1,
      d_pedido: 3,
      permissions: '1',
      tenant: 'x',
      p88: 1,
    });
    expect(removidas).toEqual(['1hp', 'p8']);
    // `su` is re-projected by prepareClaims; `p88` is not a legacy code.
    expect(claims).toEqual({ su: 1, d_pedido: 3, permissions: '1', tenant: 'x', p88: 1 });
  });

  it('tolerates an account with no claims', () => {
    expect(stripLegacyClaims(undefined)).toEqual({ claims: {}, removidas: [] });
  });
});

describe('planejarClaims', () => {
  it('mints permissions, su and d_* from the cargos, replacing imported legacy claims', () => {
    const plano = planejarClaims(operador, cargos, {
      disabled: false,
      customClaims: { p8: 3, su: 0, tenant: 'x' },
    });
    expect(plano.claims).toEqual({ tenant: 'x', ...esperado });
    expect(plano.unchanged).toBe(false);
    expect(plano.removidas).toEqual(['p8']);
  });

  it('a re-run over already-minted claims writes nothing (idempotence)', () => {
    const plano = planejarClaims(operador, cargos, { disabled: false, customClaims: esperado });
    expect(plano.unchanged).toBe(true);
  });

  it('a strip alone is still a change', () => {
    const plano = planejarClaims(operador, cargos, {
      disabled: false,
      customClaims: { ...esperado, p8: 3 },
    });
    expect(plano.unchanged).toBe(false);
    expect(plano.claims).toEqual(esperado);
  });

  it('a stale d_* claim the cargos no longer grant is removed', () => {
    const plano = planejarClaims(operador, cargos, {
      disabled: false,
      customClaims: { ...esperado, d_cliente: 1 },
    });
    expect(plano.unchanged).toBe(false);
    expect(plano.claims).not.toHaveProperty('d_cliente');
  });

  it('a disabled account gets zero permissions', () => {
    const plano = planejarClaims(operador, cargos, { disabled: true, customClaims: undefined });
    expect(plano.claims).toEqual({ permissions: '0', su: false });
  });

  it('a non-colaborador, or an account with no usuarios doc, gets zero permissions', () => {
    const account = { disabled: false, customClaims: esperado };
    expect(planejarClaims({ ...operador, colaborador: false }, cargos, account).claims).toEqual({
      permissions: '0',
      su: false,
    });
    expect(planejarClaims(null, cargos, account).claims).toEqual({ permissions: '0', su: false });
  });

  it('a superuser gets su: true', () => {
    const plano = planejarClaims({ ...operador, isSuperUser: true }, new Map(), {
      disabled: false,
      customClaims: undefined,
    });
    expect(plano.claims.su).toBe(true);
  });

  it('reports listed cargos that resolve to nothing', () => {
    const plano = planejarClaims({ ...operador, cargos: ['vendas', 'sumiu'] }, cargos, {
      disabled: false,
      customClaims: undefined,
    });
    expect(plano.cargosAusentes).toEqual(['sumiu']);
  });

  it('refuses claims over the 1000-byte limit instead of truncating', () => {
    const grande = Object.fromEntries(
      Array.from({ length: 80 }, (_, i) => [`k${i}`, 'x'.repeat(10)]),
    );
    expect(() =>
      planejarClaims(operador, cargos, { disabled: false, customClaims: grande }),
    ).toThrow(AccessError);
  });
});
