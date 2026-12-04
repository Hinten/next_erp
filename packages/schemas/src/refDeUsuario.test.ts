import { describe, expect, it } from 'vitest';
import { outerRefSchema } from './shared/outerRef';
import {
  formasArmazenadasDaRefDeUsuario,
  refCanonicaDeUsuario,
  usuarioIdDaRef,
} from './refDeUsuario';
import { usuarioMeta } from './usuario';

describe('usuarioIdDaRef', () => {
  it.each([
    'documents/usuarios/U1',
    'usuarios/U1',
    'documents/user/U1',
    'user/U1',
    '/user/U1',
    '/documents/usuarios/U1/',
  ])('EQUAL: %s names usuario U1', (ref) => {
    expect(usuarioIdDaRef(ref)).toBe('U1');
  });

  it('EQUAL pair: the legacy `documents/user/<uid>` is the SAME person as `documents/usuarios/<uid>`', () => {
    expect(usuarioIdDaRef('documents/user/U1')).toBe(usuarioIdDaRef('documents/usuarios/U1'));
  });

  it('⚠️ NEAR-MISS: the uid is never folded — case, padding and a longer uid stay DISTINCT', () => {
    expect(usuarioIdDaRef('user/u1')).toBe('u1');
    expect(usuarioIdDaRef('user/u1')).not.toBe(usuarioIdDaRef('usuarios/U1'));
    expect(usuarioIdDaRef('documents/user/U1 ')).toBe('U1 ');
    expect(usuarioIdDaRef('user/U12')).not.toBe(usuarioIdDaRef('user/U1'));
  });

  it.each([
    ['another collection (canonical)', 'documents/clientes/U1'],
    ['another collection (bare)', 'clientes/U1'],
    ['a lookalike collection', 'users/U1'],
    ['the collection in another case', 'Usuarios/U1'],
    ['a `user` SUBCOLLECTION doc of another doc', 'clientes/c1/user/U1'],
    ['a `usuarios` SUBCOLLECTION doc (canonical)', 'documents/clientes/c1/usuarios/U1'],
    ['a nested doc under the usuario', 'usuarios/U1/sub/Y'],
    ['the bare collection', 'user'],
    ['the bare collection with a slash', 'usuarios/'],
    ['a naked uid', 'U1'],
    ['the relative name `.`', 'user/.'],
    ['the relative name `..`', 'documents/usuarios/..'],
    ['an empty string', ''],
  ])('⚠️ NEAR-MISS: %s names NO usuario ⇒ null', (_caso, ref) => {
    expect(usuarioIdDaRef(ref)).toBeNull();
  });

  it.each([null, undefined, 42, {}, ['user/U1']])(
    '⚠️ NEAR-MISS: a non-string (%j) names NO usuario ⇒ null',
    (ref) => {
      expect(usuarioIdDaRef(ref)).toBeNull();
    },
  );
});

describe('refCanonicaDeUsuario', () => {
  it('writes `documents/usuarios/<uid>`, a valid outer ref of the usuarios collection', () => {
    const ref = refCanonicaDeUsuario('U1');
    expect(ref).toBe(`documents/${usuarioMeta.collectionPath}/U1`);
    expect(outerRefSchema.safeParse(ref).success).toBe(true);
  });

  it('reads back to the uid it was built from', () => {
    expect(usuarioIdDaRef(refCanonicaDeUsuario('U1'))).toBe('U1');
  });
});

describe('formasArmazenadasDaRefDeUsuario', () => {
  it('lists the four stored spellings, canonical first', () => {
    expect(formasArmazenadasDaRefDeUsuario('U1')).toEqual([
      'documents/usuarios/U1',
      'usuarios/U1',
      'documents/user/U1',
      'user/U1',
    ]);
  });

  it('EQUAL: every spelling folds back to the uid — the `in` and the fold agree', () => {
    for (const forma of formasArmazenadasDaRefDeUsuario('U1')) {
      expect(usuarioIdDaRef(forma)).toBe('U1');
    }
  });

  it('⚠️ NEAR-MISS: no spelling of U1 folds to another uid', () => {
    const outras = formasArmazenadasDaRefDeUsuario('U12');
    for (const forma of formasArmazenadasDaRefDeUsuario('U1')) {
      expect(outras).not.toContain(forma);
      expect(usuarioIdDaRef(forma)).not.toBe('u1');
    }
  });
});
