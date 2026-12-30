import { describe, expect, it } from 'vitest';
import {
  historicoModificacao,
  historicoModificacaoMeta,
} from '../produto/collection/historicoModificacoes';
import {
  historicoModificacaoPedido,
  historicoModificacaoPedidoMeta,
} from '../pedido/collection/historicoModificacoes';
import {
  historicoModificacaoOperacao,
  historicoModificacaoOperacaoMeta,
} from '../operacaoHistoricoModificacoes';
import { historicoModificacaoSchema } from './historicoModificacoes';

/**
 * The three `historicoDeModificacoes` roots share one entry schema and one
 * trigger factory, so their metas must agree on everything except the path and
 * the permission domain. A meta FACTORY would have guaranteed that — but it
 * would also have switched off `delfrance/default-query-needs-index`, which
 * only fires on a `defaultQuery` sitting beside a string-LITERAL
 * `collectionPath`. Keeping every meta literal preserves the lint error; this
 * test replaces what the factory would have enforced.
 */
describe('historicoDeModificacoes metas agree across roots', () => {
  const metas = [
    ['produto', historicoModificacaoMeta] as const,
    ['pedido', historicoModificacaoPedidoMeta] as const,
    ['operacao', historicoModificacaoOperacaoMeta] as const,
  ];

  it.each(metas)('%s: is server-owned (an audit trail no client may write)', (_name, meta) => {
    expect(meta.serverOwned).toBe(true);
  });

  it.each(metas)('%s: suppresses the collection-group read block', (_name, meta) => {
    // Every root must set it. `emit.ts` unions the read claims of every collection
    // sharing a leaf into ONE `{path=**}/historicoDeModificacoes` block, and the
    // wildcard matches any parent — so suppressing it on one root alone would
    // leave the other roots' block granting cross-domain reads.
    expect(meta.noCollectionGroupRead).toBe(true);
  });

  it.each(metas)('%s: declares the SAME defaultQuery, so one index serves all', (_name, meta) => {
    expect(meta.defaultQuery).toEqual({
      orderBy: [{ field: 'timestamp', direction: 'desc' }],
      limit: 50,
    });
  });

  it.each(metas)('%s: shares the leaf name that single index is keyed on', (_name, meta) => {
    expect(meta.collectionPath.split('/').at(-1)).toBe('historicoDeModificacoes');
  });

  it('binds every bundle to the one shared entry schema', () => {
    expect(historicoModificacao.schema).toBe(historicoModificacaoSchema);
    expect(historicoModificacaoPedido.schema).toBe(historicoModificacaoSchema);
    expect(historicoModificacaoOperacao.schema).toBe(historicoModificacaoSchema);
  });

  it('scopes each root to its OWN permission domain', () => {
    // produto bit 8, pedido bit 16, fiscal bit 72 — reading one root's history
    // must not require another root's claim, and must not be granted by one.
    expect(historicoModificacaoMeta.permissions.read).toBe(1n << 8n);
    expect(historicoModificacaoPedidoMeta.permissions.read).toBe(1n << 16n);
    expect(historicoModificacaoOperacaoMeta.permissions.read).toBe(1n << 72n);
  });
});

describe('historicoModificacaoSchema — the actor field', () => {
  const base = {
    path: 'pedidos/p1',
    docId: 'p1',
    kind: 'update' as const,
    campos: ['estado'],
    changes: { estado: { old: 'iniciado', new: 'pago' } },
    timestamp: 1_700_000_000_000_000,
    eventId: 'evt-1',
  };

  it('keeps an ABSENT actor absent — a legacy row must not claim to be a system write', () => {
    const parsed = historicoModificacaoSchema.parse(base);
    expect('usuarioOuterRef' in parsed).toBe(false);
  });

  it('keeps an explicit null distinct from absent (an Admin-SDK write: "Sistema")', () => {
    const parsed = historicoModificacaoSchema.parse({ ...base, usuarioOuterRef: null });
    expect(parsed.usuarioOuterRef).toBeNull();
  });

  it('accepts a documents/usuarios/<uid> outer ref', () => {
    const ref = 'documents/usuarios/AbCdEf0123456789AbCdEf01';
    expect(
      historicoModificacaoSchema.parse({ ...base, usuarioOuterRef: ref }).usuarioOuterRef,
    ).toBe(ref);
  });

  it('rejects a bare uid — the stored form is always the outer-ref path', () => {
    expect(() =>
      historicoModificacaoSchema.parse({ ...base, usuarioOuterRef: 'AbCdEf0123456789AbCdEf01' }),
    ).toThrow();
  });
});
