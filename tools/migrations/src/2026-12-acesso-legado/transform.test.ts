import { describe, expect, it } from 'vitest';
import { PERM } from '@delfrance/auth';
import { decodePermissoes } from '@delfrance/schemas';
import {
  cargoDeGrantsDiretos,
  cargoIdDeReferencia,
  parsePermString,
  traduzirCargo,
  traduzirGrants,
  traduzirUsuario,
} from './transform';

const P = PERM.pedido;

describe('parsePermString', () => {
  it('reads <code>__<verb>', () => {
    expect(parsePermString('p8__update')).toEqual({ kind: 'grant', code: 'p8', verb: 'update' });
  });

  it('ignores empty and fake strings, like the legacy minter', () => {
    expect(parsePermString('')).toEqual({ kind: 'ignorada' });
    expect(parsePermString('   ')).toEqual({ kind: 'ignorada' });
    expect(parsePermString('FAKE__read')).toEqual({ kind: 'ignorada' });
  });

  it('refuses near-misses instead of guessing', () => {
    expect(parsePermString('p8__readx').kind).toBe('invalida');
    expect(parsePermString('p8_tipo_read').kind).toBe('invalida'); // field-level, single underscore
    expect(parsePermString('p8__').kind).toBe('invalida');
    expect(parsePermString('__read').kind).toBe('invalida');
    expect(parsePermString(42).kind).toBe('invalida');
  });
});

describe('traduzirGrants', () => {
  it('read alone stays read alone — no write', () => {
    const t = traduzirGrants(['p8__read']);
    expect(t.bits).toBe(P.read);
    expect(t.leituraImplicita).toEqual([]);
  });

  it('folds legacy update into write, and grants the read the >= check used to imply', () => {
    const t = traduzirGrants(['p8__update']);
    expect(t.bits).toBe(P.write | P.read);
    expect(t.leituraImplicita).toEqual(['pedido']);
  });

  it('write and update together are still one write bit', () => {
    expect(traduzirGrants(['p8__read', 'p8__write', 'p8__update']).bits).toBe(P.read | P.write);
  });

  it('delete alone gets delete + read, but NOT write', () => {
    const t = traduzirGrants(['p8__delete']);
    expect(t.bits).toBe(P.delete | P.read);
    expect(t.bits & P.write).toBe(0n);
  });

  it('a domain read through one code needs no implicit read for another code', () => {
    // p9 (order-state history) and p8 (pedidos) are both the pedido domain.
    const t = traduzirGrants(['p8__read', 'p9__write']);
    expect(t.bits).toBe(P.read | P.write);
    expect(t.leituraImplicita).toEqual([]);
  });

  it('implicit read stays inside its domain', () => {
    const t = traduzirGrants(['p8__write', 'c0__read']);
    expect(t.bits).toBe(P.write | P.read | PERM.cliente.read);
    expect(t.bits & PERM.cliente.write).toBe(0n);
  });

  it('configuracoes has no delete bit: delete lands on write', () => {
    const c = PERM.configuracoes;
    expect(traduzirGrants(['u1__read', 'u1__delete']).bits).toBe(c.read | c.write);
  });

  it('reports, and grants nothing for, unmapped and unknown codes', () => {
    const t = traduzirGrants(['w1__read', 'zz__write', 'p8__nope']);
    expect(t.bits).toBe(0n);
    expect(t.semDominio).toEqual(['w1']);
    expect(t.desconhecidos).toEqual(['zz']);
    expect(t.invalidas).toEqual(['p8__nope']);
  });

  it('one bad string does not cost the user their other grants (legacy threw here)', () => {
    expect(traduzirGrants(['p8__bogus', 'c0__read']).bits).toBe(PERM.cliente.read);
  });

  it('is order-independent', () => {
    expect(traduzirGrants(['c0__write', 'p8__read']).bits).toBe(
      traduzirGrants(['p8__read', 'c0__write']).bits,
    );
  });
});

describe('cargoIdDeReferencia', () => {
  it('strips the cargo/ prefix and accepts a bare id', () => {
    expect(cargoIdDeReferencia('cargo/abc')).toBe('abc');
    expect(cargoIdDeReferencia('abc')).toBe('abc');
    expect(cargoIdDeReferencia('cargo/')).toBeNull();
    expect(cargoIdDeReferencia(null)).toBeNull();
  });
});

describe('traduzirCargo', () => {
  it('keeps the id-independent fields and encodes the bitmask', () => {
    const { doc, camposDescartados } = traduzirCargo(
      { nome: 'Vendas', permissoes_base: ['p8__read', 'p8__write'], permissoes_fields: ['x'] },
      'c1',
    );
    expect(decodePermissoes(doc)).toBe(P.read | P.write);
    expect(doc.nome).toBe('Vendas');
    expect(doc.descricao).toBeNull();
    expect(camposDescartados).toBe(1);
  });

  it('a nameless cargo is named after its id', () => {
    expect(traduzirCargo({}, 'c1').doc.nome).toBe('c1');
  });
});

describe('cargoDeGrantsDiretos', () => {
  it('the same set in another order (or with duplicates/fakes) is the same cargo', () => {
    const a = cargoDeGrantsDiretos(['p8__read', 'c0__write']);
    const b = cargoDeGrantsDiretos(['c0__write', 'fake__x', 'p8__read', 'p8__read']);
    expect(a?.id).toBeDefined();
    expect(b?.id).toBe(a?.id);
  });

  it('a set differing by one grant is a different cargo', () => {
    expect(cargoDeGrantsDiretos(['p8__read'])?.id).not.toBe(
      cargoDeGrantsDiretos(['p8__read', 'p8__write'])?.id,
    );
  });

  it('nothing translatable → no cargo', () => {
    expect(cargoDeGrantsDiretos([])).toBeNull();
    expect(cargoDeGrantsDiretos(['fake__read', 'w1__read'])).toBeNull();
  });
});

describe('traduzirUsuario', () => {
  const existentes = new Set(['vendas', 'estoque']);

  it('maps the legacy user, dropping deleted cargos and adding the direct-grant cargo', () => {
    const t = traduzirUsuario(
      {
        nome: 'Ana',
        apelido: 'A',
        colaborador: true,
        isSuperUser: false,
        cargo: ['cargo/vendas', 'cargo/apagado', 'cargo/vendas'],
        permissoes_base: ['c0__read'],
        data_cadastro: 1_700_000_000_000,
      },
      existentes,
      'ana@example.com',
    );
    expect(t.doc.cargos).toEqual(['vendas', t.diretas!.id]);
    expect(t.cargosAusentes).toEqual(['apagado']);
    expect(t.doc).toMatchObject({
      nome: 'Ana',
      email: 'ana@example.com',
      colaborador: true,
      ativo: true,
      isSuperUser: false,
      jaFoiColaborador: true,
      externalId: null,
      timestamp: 1_700_000_000_000,
    });
    expect(t.doc).not.toHaveProperty('apelido');
  });

  it('a non-colaborador stays one (the new derivation then mints nothing)', () => {
    const t = traduzirUsuario({ nome: 'X', colaborador: false }, existentes, null);
    expect(t.doc.colaborador).toBe(false);
    expect(t.diretas).toBeNull();
  });

  it('keeps the diagnostics of direct grants that translate to nothing (no cargo made)', () => {
    const t = traduzirUsuario(
      { nome: 'X', colaborador: true, permissoes_base: ['zz__write', 'w1__read', 'p8__bogus'] },
      existentes,
      null,
    );
    expect(t.diretas).toBeNull();
    expect(t.doc.cargos).toEqual([]);
    expect(t.traducaoDiretas.desconhecidos).toEqual(['zz']);
    expect(t.traducaoDiretas.semDominio).toEqual(['w1']);
    expect(t.traducaoDiretas.invalidas).toEqual(['p8__bogus']);
  });

  it('a clean direct-grant set carries the cargo and empty diagnostics', () => {
    const t = traduzirUsuario({ nome: 'X', permissoes_base: ['p8__read'] }, existentes, null);
    expect(t.diretas).not.toBeNull();
    expect(t.traducaoDiretas).toEqual(t.diretas!.traducao);
    expect(t.traducaoDiretas.desconhecidos).toEqual([]);
    expect(t.traducaoDiretas.invalidas).toEqual([]);
  });

  it('keeps a sem-auth contact identifiable by externalId', () => {
    const t = traduzirUsuario({ nome: 'Cliente', externalId: 'abc123' }, existentes, null);
    expect(t.doc.externalId).toBe('abc123');
  });

  it('an email the schema refuses becomes null rather than failing the user', () => {
    expect(traduzirUsuario({ nome: 'X' }, existentes, 'not-an-email').doc.email).toBeNull();
  });

  it('a malformed data_cadastro becomes null', () => {
    expect(
      traduzirUsuario({ nome: 'X', data_cadastro: 'ontem' }, existentes, null).doc.timestamp,
    ).toBeNull();
  });
});
