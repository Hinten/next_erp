import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import type { DomainSchema } from '@delfrance/schemas';
import { resolvePermissions } from './claims-map';
import { emitRules, operand } from './emit';

function domain(
  collectionPath: string,
  permissions: DomainSchema<z.ZodTypeAny>['meta']['permissions'] = {
    read: PERM.cliente.read,
    write: PERM.cliente.write,
    delete: PERM.cliente.delete,
  },
  schema: z.ZodTypeAny = z.object({ nome: z.string().max(10) }),
): DomainSchema<z.ZodTypeAny> {
  return { schema, meta: { collectionPath, permissions } };
}

describe('emitRules', () => {
  it('emits split create/update with validator calls for whitelisted paths only', () => {
    const out = emitRules([domain('foo'), domain('bar')], [], new Set(['foo']));
    // Super user bypasses the write check; the validator is ANDed OUTSIDE it.
    expect(out).toContain(
      "allow create: if (isSuperUser() || p('d_cliente', 2)) && v_foo(request.resource.data, request.resource.data.keys());",
    );
    expect(out).toContain(
      "allow update: if (isSuperUser() || p('d_cliente', 2)) && v_foo(request.resource.data, request.resource.data.diff(resource.data).affectedKeys());",
    );
    expect(out).toContain('match /bar/{docId} {');
    expect(out).toContain("allow create, update: if isSuperUser() || p('d_cliente', 2);");
    expect(out).not.toContain('v_bar');
  });

  it('emits an explicit delete deny with no su bypass when permissions.delete is null', () => {
    const permissions = {
      read: PERM.configuracoes.read,
      write: PERM.configuracoes.write,
      delete: null,
    };
    const filial = domain('filiais', permissions);
    const out = emitRules([filial], [], new Set());

    expect(resolvePermissions(filial.meta).delete).toBeNull();
    expect(out).toContain("allow create, update: if isSuperUser() || p('d_configuracoes', 2);");
    expect(out).toContain(
      '// Client delete disabled by collection metadata — no su bypass.\n' +
        '      allow delete: if false;',
    );
    expect(out).not.toContain("allow delete: if isSuperUser() || p('d_configuracoes', 2);");
  });

  it('gates serverOwnedFields: create allows only null, update denies any touch', () => {
    const withOwned: DomainSchema<z.ZodTypeAny> = {
      schema: z.object({ nome: z.string(), snap: z.object({ a: z.number() }).nullable() }),
      meta: {
        collectionPath: 'foo',
        permissions: {
          read: PERM.cliente.read,
          write: PERM.cliente.write,
          delete: PERM.cliente.delete,
        },
        serverOwnedFields: ['snap'],
      },
    };
    const out = emitRules([withOwned], [], new Set(['foo']));
    expect(out).toContain(
      "v_foo(request.resource.data, request.resource.data.keys()) && (!request.resource.data.keys().hasAny(['snap']) || request.resource.data.get('snap', null) == null);",
    );
    expect(out).toContain(
      "v_foo(request.resource.data, request.resource.data.diff(resource.data).affectedKeys()) && !request.resource.data.diff(resource.data).affectedKeys().hasAny(['snap']);",
    );
  });

  it('gates serverOwnedFields on non-whitelisted collections by splitting create/update', () => {
    const withOwned: DomainSchema<z.ZodTypeAny> = {
      schema: z.object({ nome: z.string() }),
      meta: {
        collectionPath: 'bar',
        permissions: {
          read: PERM.cliente.read,
          write: PERM.cliente.write,
          delete: PERM.cliente.delete,
        },
        serverOwnedFields: ['snap'],
      },
    };
    const out = emitRules([withOwned], [], new Set());
    expect(out).toContain(
      "allow create: if (isSuperUser() || p('d_cliente', 2)) && (!request.resource.data.keys().hasAny(['snap']) || request.resource.data.get('snap', null) == null);",
    );
    expect(out).toContain(
      "allow update: if (isSuperUser() || p('d_cliente', 2)) && !request.resource.data.diff(resource.data).affectedKeys().hasAny(['snap']);",
    );
    expect(out).not.toContain('allow create, update:');
  });

  it('emits a read-only deny-all block for a serverOwned collection', () => {
    const owned: DomainSchema<z.ZodTypeAny> = {
      schema: z.object({ campos: z.array(z.string()) }),
      meta: {
        collectionPath: 'produtos/{produtoId}/historicoDeModificacoes',
        permissions: {
          read: PERM.produto.read,
          write: PERM.produto.write,
          delete: PERM.produto.delete,
        },
        serverOwned: true,
      },
    };
    const out = emitRules([owned], [], new Set());
    expect(out).toContain(
      'match /produtos/{produtoId}/historicoDeModificacoes/{docId} {\n' +
        "      allow read: if isSuperUser() || p('d_produto', 1);\n" +
        '      // Server-owned collection — Admin SDK only, no su bypass.\n' +
        '      allow create, update, delete: if false;\n' +
        '    }',
    );
    expect(out).not.toContain('v_produtos');
  });

  it('throws when serverOwned coexists with a validator-whitelist entry', () => {
    const owned: DomainSchema<z.ZodTypeAny> = {
      schema: z.object({ nome: z.string() }),
      meta: {
        collectionPath: 'foo',
        permissions: {
          read: PERM.cliente.read,
          write: PERM.cliente.write,
          delete: PERM.cliente.delete,
        },
        serverOwned: true,
      },
    };
    expect(() => emitRules([owned], [], new Set(['foo']))).toThrow(/validator-whitelisted/);
  });

  it('throws when serverOwned coexists with non-empty serverOwnedFields', () => {
    const owned: DomainSchema<z.ZodTypeAny> = {
      schema: z.object({ nome: z.string() }),
      meta: {
        collectionPath: 'foo',
        permissions: {
          read: PERM.cliente.read,
          write: PERM.cliente.write,
          delete: PERM.cliente.delete,
        },
        serverOwned: true,
        serverOwnedFields: ['snap'],
      },
    };
    expect(() => emitRules([owned], [], new Set())).toThrow(/exclusive with serverOwnedFields/);
  });

  it('reuses meta placeholders as wildcards and appends {docId}', () => {
    const out = emitRules([domain('clientes/{clienteId}/enderecos')], [], new Set());
    expect(out).toContain('match /clientes/{clienteId}/enderecos/{docId} {');
  });

  it('emits one collection-group read block per subcollection leaf', () => {
    const out = emitRules(
      [domain('a/{aId}/leaf'), domain('b/{bId}/c/{cId}/leaf'), domain('top')],
      [],
      new Set(),
    );
    expect(out.match(/match \/\{path=\*\*\}\/leaf\/\{docId\}/g)).toHaveLength(1);
    expect(out).not.toContain('/{path=**}/top/');
  });

  it('omits the group block for a leaf that opted out with noCollectionGroupRead', () => {
    // The flat, parent-scoped block still exists — only the recursive
    // `{path=**}` read surface is dropped, for collections every read of which
    // is scoped to one parent anyway (balanço's movimentos / relatorios).
    const opted: DomainSchema<z.ZodTypeAny> = {
      schema: z.object({ nome: z.string() }),
      meta: {
        collectionPath: 'a/{aId}/quieto',
        permissions: {
          read: PERM.cliente.read,
          write: PERM.cliente.write,
          delete: PERM.cliente.delete,
        },
        noCollectionGroupRead: true,
      },
    };
    const out = emitRules([opted], [], new Set());
    expect(out).toContain('match /a/{aId}/quieto/{docId} {');
    expect(out).not.toContain('/{path=**}/quieto/');
  });

  it('does not treat an opted-out subcollection as a top-level name', () => {
    // Regression guard: the opt-out must not fall through to the `topLevel`
    // branch, or a same-named sibling leaf would falsely trip the collision
    // check and break generation.
    const opted: DomainSchema<z.ZodTypeAny> = {
      schema: z.object({ nome: z.string() }),
      meta: {
        collectionPath: 'a/{aId}/leaf',
        permissions: {
          read: PERM.cliente.read,
          write: PERM.cliente.write,
          delete: PERM.cliente.delete,
        },
        noCollectionGroupRead: true,
      },
    };
    expect(() => emitRules([opted, domain('b/{bId}/leaf')], [], new Set())).not.toThrow();
    const out = emitRules([opted, domain('b/{bId}/leaf')], [], new Set());
    // `b`'s leaf still gets its group block — the opt-out is per-domain.
    expect(out.match(/match \/\{path=\*\*\}\/leaf\/\{docId\}/g)).toHaveLength(1);
  });

  it('unions the read claims when metas share a subcollection leaf', () => {
    // The legacy-aligned tax paths made this real: `produtos/{id}/imposto`
    // and `categorias/{id}/imposto` both end in `imposto`. The group block
    // cannot tell the parents apart, so EITHER owning collection's read
    // claim grants the group read (deduped, sorted). Flat blocks keep
    // their own per-collection permissions.
    const other = {
      read: PERM.produto.read,
      write: PERM.produto.write,
      delete: PERM.produto.delete,
    };
    const out = emitRules([domain('a/{aId}/leaf'), domain('b/{bId}/leaf', other)], [], new Set());
    expect(out.match(/match \/\{path=\*\*\}\/leaf\/\{docId\}/g)).toHaveLength(1);
    expect(out).toContain(
      "allow read: if isSuperUser() || p('d_cliente', 1) || p('d_produto', 1);",
    );
  });

  it('rejects a group leaf that collides with a top-level collection name', () => {
    // {path=**} matches an empty prefix, so /{path=**}/leaf would also grant
    // reads on a top-level /leaf — generation must fail instead.
    expect(() => emitRules([domain('a/{aId}/leaf'), domain('leaf')], [], new Set())).toThrow(
      /collides with a top-level collection/,
    );
  });

  it('rejects a group leaf that collides with an extra (hand-written) top-level block', () => {
    expect(() =>
      emitRules(
        [domain('a/{aId}/leaf')],
        [{ path: 'leaf/{leafId}', body: ['allow read: if false;'] }],
        new Set(),
      ),
    ).toThrow(/collides with a top-level collection/);
  });

  it('rejects duplicate collection paths', () => {
    expect(() => emitRules([domain('foo'), domain('foo')], [], new Set())).toThrow(
      /duplicate collectionPath/,
    );
  });

  it("rejects '{docId}' used as a path segment", () => {
    expect(() => emitRules([domain('foo/{docId}/bar')], [], new Set())).toThrow(/reserved/);
  });

  it('rejects malformed segments', () => {
    expect(() => emitRules([domain('foo/{1bad}/bar')], [], new Set())).toThrow(/not a literal/);
  });

  it('appends extra match blocks verbatim', () => {
    const out = emitRules([], [{ path: 'x/{xId}', body: ['allow read: if false;'] }], new Set());
    expect(out).toContain('match /x/{xId} {\n      allow read: if false;\n    }');
  });

  describe('write guards', () => {
    const guard = {
      functions: ['function g(id) {', "  return id == 'ok';", '}'],
      create: 'g(docId)',
      update: "!request.resource.data.diff(resource.data).affectedKeys().hasAny(['k'])",
    };

    it('splits create/update and ANDs the guard outside the su bypass', () => {
      const out = emitRules(
        [domain('foo'), domain('bar')],
        [],
        new Set(),
        new Map([['foo', guard]]),
      );
      expect(out).toContain("allow create: if (isSuperUser() || p('d_cliente', 2)) && g(docId);");
      expect(out).toContain(
        "allow update: if (isSuperUser() || p('d_cliente', 2)) && !request.resource.data.diff(resource.data).affectedKeys().hasAny(['k']);",
      );
      // Near-miss: an unguarded sibling keeps the merged permission-only rule.
      expect(out).toContain(
        'match /bar/{docId} {\n' +
          "      allow read: if isSuperUser() || p('d_cliente', 1);\n" +
          "      allow create, update: if isSuperUser() || p('d_cliente', 2);\n",
      );
      expect(out).toContain("    function g(id) {\n      return id == 'ok';\n    }");
    });

    it('ANDs the guard after the validator and the server-owned-field guard', () => {
      const withOwned: DomainSchema<z.ZodTypeAny> = {
        schema: z.object({ nome: z.string().max(10), snap: z.string().nullable() }),
        meta: {
          collectionPath: 'foo',
          permissions: {
            read: PERM.cliente.read,
            write: PERM.cliente.write,
            delete: PERM.cliente.delete,
          },
          serverOwnedFields: ['snap'],
        },
      };
      const out = emitRules([withOwned], [], new Set(['foo']), new Map([['foo', guard]]));
      expect(out).toContain(
        "allow create: if (isSuperUser() || p('d_cliente', 2)) && v_foo(request.resource.data, request.resource.data.keys()) && (!request.resource.data.keys().hasAny(['snap']) || request.resource.data.get('snap', null) == null) && g(docId);",
      );
      expect(out).toContain(
        "allow update: if (isSuperUser() || p('d_cliente', 2)) && v_foo(request.resource.data, request.resource.data.diff(resource.data).affectedKeys()) && !request.resource.data.diff(resource.data).affectedKeys().hasAny(['snap']) && !request.resource.data.diff(resource.data).affectedKeys().hasAny(['k']);",
      );
    });

    it('throws when a guard names no registered collection', () => {
      expect(() => emitRules([domain('foo')], [], new Set(), new Map([['fooo', guard]]))).toThrow(
        /names no registered collection/,
      );
    });

    it('throws when a guard targets a serverOwned collection', () => {
      const owned: DomainSchema<z.ZodTypeAny> = {
        schema: z.object({ nome: z.string() }),
        meta: {
          collectionPath: 'foo',
          permissions: {
            read: PERM.cliente.read,
            write: PERM.cliente.write,
            delete: PERM.cliente.delete,
          },
          serverOwned: true,
        },
      };
      expect(() => emitRules([owned], [], new Set(), new Map([['foo', guard]]))).toThrow(
        /cannot carry a write guard/,
      );
    });
  });

  describe('read guards', () => {
    const readGuard = {
      functions: ['function restrito(id, res) {', "  return res != null && id == 'x';", '}'],
      get: "p('d_produto', 1) || !restrito(docId, resource)",
      list: "p('d_produto', 1)",
    };
    const semGuarda = (): string => emitRules([domain('foo'), domain('bar')], [], new Set());
    const comGuarda = (guard = readGuard): string =>
      emitRules(
        [domain('foo'), domain('bar')],
        [],
        new Set(),
        new Map(),
        new Map([['foo', guard]]),
      );

    it('splits read into get and list, each narrowing the permission inside the super-user branch', () => {
      const out = comGuarda();
      expect(out).toContain(
        'match /foo/{docId} {\n' +
          "      allow get: if isSuperUser() || (p('d_cliente', 1) && (p('d_produto', 1) || !restrito(docId, resource)));\n" +
          "      allow list: if isSuperUser() || (p('d_cliente', 1) && p('d_produto', 1));\n" +
          "      allow create, update: if isSuperUser() || p('d_cliente', 2);\n",
      );
      expect(out).toContain(
        "    function restrito(id, res) {\n      return res != null && id == 'x';\n    }",
      );
      // Near-miss: the guarded block has no plain `allow read` left beside the
      // split, which Firestore would OR with it.
      const foo = out.slice(out.indexOf('match /foo/{docId} {'));
      expect(foo.slice(0, foo.indexOf('}'))).not.toContain('allow read');
    });

    it('leaves every collection without a guard byte-identical', () => {
      const out = comGuarda();
      // An empty map is the default: nothing changes at all.
      expect(emitRules([domain('foo'), domain('bar')], [], new Set(), new Map(), new Map())).toBe(
        semGuarda(),
      );
      // With a guard on `foo`, undoing exactly its own lines gives the unguarded
      // output back — so `bar` and everything around it did not move.
      const desfeito = out
        .replace(
          "\n    function restrito(id, res) {\n      return res != null && id == 'x';\n    }\n",
          '',
        )
        .replace(
          "      allow get: if isSuperUser() || (p('d_cliente', 1) && (p('d_produto', 1) || !restrito(docId, resource)));\n" +
            "      allow list: if isSuperUser() || (p('d_cliente', 1) && p('d_produto', 1));\n",
          "      allow read: if isSuperUser() || p('d_cliente', 1);\n",
        );
      expect(desfeito).toBe(semGuarda());
      expect(out).not.toBe(semGuarda());
    });

    it('keeps the write side as it was, guards included', () => {
      const writeGuard = { functions: [], create: 'g(docId)', update: 'h(docId)' };
      const out = emitRules(
        [domain('foo')],
        [],
        new Set(),
        new Map([['foo', writeGuard]]),
        new Map([['foo', readGuard]]),
      );
      expect(out).toContain("allow create: if (isSuperUser() || p('d_cliente', 2)) && g(docId);");
      expect(out).toContain("allow update: if (isSuperUser() || p('d_cliente', 2)) && h(docId);");
      expect(out).toContain("allow delete: if isSuperUser() || p('d_cliente', 4);");
    });

    it('guards the read of a serverOwned collection too', () => {
      const owned: DomainSchema<z.ZodTypeAny> = {
        schema: z.object({ nome: z.string() }),
        meta: {
          collectionPath: 'foo',
          permissions: {
            read: PERM.cliente.read,
            write: PERM.cliente.write,
            delete: PERM.cliente.delete,
          },
          serverOwned: true,
        },
      };
      const out = emitRules([owned], [], new Set(), new Map(), new Map([['foo', readGuard]]));
      expect(out).toContain(
        "      allow list: if isSuperUser() || (p('d_cliente', 1) && p('d_produto', 1));\n" +
          '      // Server-owned collection — Admin SDK only, no su bypass.\n' +
          '      allow create, update, delete: if false;',
      );
      expect(out).not.toContain('allow read');
    });

    it('throws when a guard names no registered collection', () => {
      expect(() =>
        emitRules([domain('foo')], [], new Set(), new Map(), new Map([['fooo', readGuard]])),
      ).toThrow(/read guard for 'fooo' names no registered collection/);
    });

    it('refuses a list condition that reads resource, directly or through a helper', () => {
      expect(() => comGuarda({ ...readGuard, list: '!restrito(docId, resource)' })).toThrow(
        /list condition must not read 'resource'/,
      );
      expect(() => comGuarda({ ...readGuard, list: 'resource.data.publico == true' })).toThrow(
        /list condition must not read 'resource'/,
      );
      expect(() =>
        comGuarda({
          ...readGuard,
          functions: ['function publico() {', '  return resource.data.publico == true;', '}'],
          list: 'publico()',
        }),
      ).toThrow(/must take the document as a parameter/);
      // Near-misses: `resource` in the GET condition is the whole point of the
      // split; a comment line and a longer identifier are not the global.
      expect(() => comGuarda()).not.toThrow();
      expect(() =>
        comGuarda({
          ...readGuard,
          functions: ['// reads the resource passed in', ...readGuard.functions],
          list: 'resourceful()',
        }),
      ).not.toThrow();
    });

    it('refuses a guarded subcollection that also emits a collection-group read', () => {
      const sub = (noCollectionGroupRead: boolean): DomainSchema<z.ZodTypeAny> => ({
        schema: z.object({ nome: z.string() }),
        meta: {
          collectionPath: 'a/{aId}/leaf',
          permissions: {
            read: PERM.cliente.read,
            write: PERM.cliente.write,
            delete: PERM.cliente.delete,
          },
          noCollectionGroupRead,
        },
      });
      const guards = new Map([['a/{aId}/leaf', readGuard]]);
      expect(() => emitRules([sub(false)], [], new Set(), new Map(), guards)).toThrow(
        /cannot emit a collection-group read/,
      );
      // Near-miss: with the group read opted out, the guard is the only rule.
      const out = emitRules([sub(true)], [], new Set(), new Map(), guards);
      expect(out).toContain('match /a/{aId}/leaf/{docId} {\n      allow get:');
      expect(out).not.toContain('{path=**}');
    });

    it('refuses a hand-written extra block on the documents of a guarded collection', () => {
      const sub: DomainSchema<z.ZodTypeAny> = {
        schema: z.object({ nome: z.string() }),
        meta: {
          collectionPath: 'a/{aId}/leaf',
          permissions: {
            read: PERM.cliente.read,
            write: PERM.cliente.write,
            delete: PERM.cliente.delete,
          },
          noCollectionGroupRead: true,
        },
      };
      const guards = new Map([
        ['foo', readGuard],
        ['a/{aId}/leaf', readGuard],
      ]);
      const com = (path: string): string =>
        emitRules(
          [domain('foo'), domain('bar'), sub],
          [{ path, body: ['allow read: if request.auth != null;'] }],
          new Set(),
          new Map(),
          guards,
        );
      for (const path of [
        'foo/{id}',
        'foo/{rest=**}',
        '{rest=**}',
        'a/{x}/leaf/{id}',
        'a/{x}/{rest=**}',
      ]) {
        expect(() => com(path), path).toThrow(/extra block .* reaches the read-guarded/);
      }
      // Near-misses: another collection, a longer name, a subcollection of the
      // guarded documents, the parent document of a guarded subcollection, and a
      // sibling leaf. A block that puts a single-segment wildcard where the
      // guarded path has a name is judged by its own condition, not here.
      for (const path of [
        'bar/{id}',
        'fooo/{id}',
        'foo/{id}/sub/{subId}',
        'a/{x}',
        'a/{x}/other/{id}',
        '{ns}/{document=**}',
      ]) {
        expect(() => com(path), path).not.toThrow();
      }
    });
  });

  describe('operand', () => {
    it('leaves a single call bare', () => {
      expect(operand("p('d_mensagem', 1)")).toBe("p('d_mensagem', 1)");
      expect(operand('!restrito(docId, resource)')).toBe('!restrito(docId, resource)');
      expect(operand('request.auth.token.get(d, 0)')).toBe('request.auth.token.get(d, 0)');
    });

    // Near-misses: anything that could regroup under `&&` gets its parentheses.
    it.each([
      ["p('d_a', 1) || p('d_b', 1)", "(p('d_a', 1) || p('d_b', 1))"],
      ["p('d_a', 1) || !f(docId, resource)", "(p('d_a', 1) || !f(docId, resource))"],
      ['a == b', '(a == b)'],
      ['f(g(x))', '(f(g(x)))'],
      ['f(x) && g(y)', '(f(x) && g(y))'],
    ])('parenthesizes %s', (expr, expected) => {
      expect(operand(expr)).toBe(expected);
    });
  });

  it('fails when a whitelisted schema yields no clauses', () => {
    const empty = domain('foo', undefined, z.object({ blob: z.unknown() }));
    expect(() => emitRules([empty], [], new Set(['foo']))).toThrow(/no clauses/);
  });
});

describe('resolvePermissions', () => {
  it('maps action-bit reuse by bit identity (configuracoes write as delete)', () => {
    const meta = {
      collectionPath: 'cargos',
      permissions: {
        read: PERM.configuracoes.read,
        write: PERM.configuracoes.write,
        delete: PERM.configuracoes.write,
      },
    };
    expect(resolvePermissions(meta).delete).toEqual({ claim: 'd_configuracoes', k: 2 });
  });

  it('rejects composite masks', () => {
    const meta = {
      collectionPath: 'foo',
      permissions: {
        read: PERM.cliente.read | PERM.cliente.write,
        write: PERM.cliente.write,
        delete: PERM.cliente.delete,
      },
    };
    expect(() => resolvePermissions(meta)).toThrow(/single PERM bit/);
  });

  it('rejects bits that are not in PERM', () => {
    const meta = {
      collectionPath: 'foo',
      permissions: { read: 1n << 78n, write: PERM.cliente.write, delete: PERM.cliente.delete },
    };
    expect(() => resolvePermissions(meta)).toThrow(/not in PERM/);
  });
});
