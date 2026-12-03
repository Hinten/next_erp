import { describe, expect, it } from 'vitest';
import {
  ACCESS_CALLABLE,
  TIPO_COMANDO_ACESSO,
  TIPO_LEITURA_ACESSO,
  comandarAcessoRequestSchema,
  criarUsuarioAcessoRequestSchema,
  lerAcessoRequestSchema,
  tipoComandoAcessoSchema,
  tipoLeituraAcessoSchema,
} from './accessApi';
import { ACCESS_ACTION as A } from './accessOperation';
import { cargoSchema } from './cargo';

const role = cargoSchema.parse({ nome: 'Cargo', descricao: null, permissoes: '1' });
const editar = (extra: Record<string, unknown>) => ({
  tipo: TIPO_COMANDO_ACESSO.editar,
  operationId: 'op',
  expectedVersion: '1:2',
  ...extra,
});
const criar = { operationId: 'op', email: 'u@example.com', nome: 'User', senha: 'secret123' };

describe('the closed vocabularies, each with its prefer-schema-enum companion', () => {
  it('names every lerAcesso tipo', () => {
    expect(Object.values(TIPO_LEITURA_ACESSO)).toEqual(tipoLeituraAcessoSchema.options);
    expect(lerAcessoRequestSchema.shape.tipo.options).toEqual(tipoLeituraAcessoSchema.options);
  });

  it('names every comandarAcesso tipo, and the union discriminates on exactly those', () => {
    expect(Object.values(TIPO_COMANDO_ACESSO)).toEqual(tipoComandoAcessoSchema.options);
    // The union is built from z.literal(TIPO_COMANDO_ACESSO.x), not from the enum:
    // a member added to one and not the other must fail here.
    expect(comandarAcessoRequestSchema.options.map((o) => o.shape.tipo.value)).toEqual(
      tipoComandoAcessoSchema.options,
    );
  });

  it('names the three deployed callables', () => {
    expect(ACCESS_CALLABLE).toEqual({
      ler: 'lerAcesso',
      comandar: 'comandarAcesso',
      criarUsuario: 'criarUsuarioAcesso',
    });
  });
});

describe('lerAcessoRequestSchema', () => {
  it('accepts each tipo with a document id', () => {
    for (const tipo of tipoLeituraAcessoSchema.options) {
      expect(lerAcessoRequestSchema.parse({ tipo, id: 'role-1_A' })).toEqual({
        tipo,
        id: 'role-1_A',
      });
    }
  });

  it('refuses an unknown tipo and an id that is not a single path segment', () => {
    expect(lerAcessoRequestSchema.safeParse({ tipo: 'pedido', id: 'x' }).success).toBe(false);
    expect(lerAcessoRequestSchema.safeParse({ tipo: 'cargo', id: '../bad' }).success).toBe(false);
    expect(lerAcessoRequestSchema.safeParse({ tipo: 'cargo', id: 'a/b' }).success).toBe(false);
  });
});

describe('comandarAcessoRequestSchema', () => {
  it('fills an OMITTED cargo/usuario with null', () => {
    expect(
      comandarAcessoRequestSchema.parse(editar({ action: A.deleteCargo, targetId: 'role' })),
    ).toEqual(editar({ action: A.deleteCargo, targetId: 'role', cargo: null, usuario: null }));
  });

  it('carries the four editar actions and refuses the two that have their own entry point', () => {
    for (const action of [A.createCargo, A.updateCargo, A.deleteCargo, A.updateUser]) {
      expect(
        comandarAcessoRequestSchema.safeParse(editar({ action, targetId: 'role', cargo: role }))
          .success,
      ).toBe(true);
    }
    for (const action of [A.createUser, A.refreshUser]) {
      expect(
        comandarAcessoRequestSchema.safeParse(editar({ action, targetId: 'role' })).success,
      ).toBe(false);
    }
  });

  it('parses recalcularClaims and retomar, and refuses an unknown tipo', () => {
    expect(
      comandarAcessoRequestSchema.parse({
        tipo: TIPO_COMANDO_ACESSO.recalcularClaims,
        uid: 'u',
        operationId: 'op',
      }),
    ).toEqual({ tipo: 'recalcularClaims', uid: 'u', operationId: 'op' });
    expect(
      comandarAcessoRequestSchema.parse({ tipo: TIPO_COMANDO_ACESSO.retomar, operationId: 'op' }),
    ).toEqual({ tipo: 'retomar', operationId: 'op' });
    expect(
      comandarAcessoRequestSchema.safeParse({ tipo: 'outro', operationId: 'op' }).success,
    ).toBe(false);
  });
});

describe('criarUsuarioAcessoRequestSchema', () => {
  it('defaults the three optional fields when they are OMITTED', () => {
    expect(criarUsuarioAcessoRequestSchema.parse(criar)).toEqual({
      ...criar,
      cargos: [],
      colaborador: false,
      isSuperUser: false,
    });
  });

  it('⭐ refuses them as null — the encoding an undefined value gets on the callable wire', () => {
    // The near-miss of the case above: `.default()` fills only `undefined`, and
    // the callable SDK sends `undefined` as `null`. This is why every client
    // strips undefined keys before calling.
    for (const campo of ['cargos', 'colaborador', 'isSuperUser']) {
      expect(criarUsuarioAcessoRequestSchema.safeParse({ ...criar, [campo]: null }).success).toBe(
        false,
      );
    }
  });
});
