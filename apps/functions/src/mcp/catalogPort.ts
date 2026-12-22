import { PERM } from '@delfrance/auth';
import {
  produtoCollection,
  produtoExtraDataCollection,
  produtoAmazonLinkCollection,
  produtoMagaluLinkCollection,
  produtoMercadoLivreLinkCollection,
  variacaoMercadoLivreLinkCollection,
  produtoShopeeLinkCollection,
  variacaoShopeeLinkCollection,
  produtoLojaIntegradaLinkCollection,
} from '@delfrance/data/admin/collections';
import {
  buildKitStatusChildOps,
  kitStatusChangeDoSave,
  type ProdutoDataPort,
  type ProdutoWriteOp,
} from '@delfrance/data/produto';
import {
  PRODUTO_EXTRA_DATA_DOC_ID,
  produtoExtraDataSchema,
  produtoPageSchema,
} from '@delfrance/schemas';
import {
  catalogId,
  fromSnapshot,
  readChildren,
  productRef,
  MAX_VARIANTS,
  type Family,
  type Item,
} from './catalogBase';
import { McpError, type ToolContext } from './types';

const links = new Map(
  [
    produtoAmazonLinkCollection,
    produtoMagaluLinkCollection,
    produtoMercadoLivreLinkCollection,
    variacaoMercadoLivreLinkCollection,
    produtoShopeeLinkCollection,
    variacaoShopeeLinkCollection,
    produtoLojaIntegradaLinkCollection,
  ].map((handle) => [handle.resolvePath({ produtoId: 'p' }).split('/').at(-1)!, handle]),
);
const toSnapshot = ({ id, data }: Item) => ({ id, nome: data.nome, precos: data.precos });
// ⛔ Never the five weight/box fields (#2358): a kit's are computed from its
// components wherever they are used, so a kit-scoped commit has nothing to
// write there — and a stored copy is one nothing reads or keeps current.
const kitKeys = new Set<string>([
  'ehKit',
  'ehKitVirtual',
  'componentesKit',
  'componentesKitKeys',
  'custo',
]);
const forbidden = () => new McpError('Operação fora da revisão de produto.');
type Scope = { kind: 'kit'; family: Family } | { kind: 'extra'; id: string } | null;
type AdminProdutoPort = ProdutoDataPort & { apply: () => void };

/**
 * Transaction-bound adapter for the product use cases. Each invocation plans one
 * reviewed family. commit stages typed operations, only apply can enqueue writes on
 * the outer approval transaction. No SDK batches, nested transactions or raw paths.
 * The narrower write scope deliberately excludes deletion, stock, tax and channels.
 */
export function createAdminProdutoPort(
  ctx: ToolContext,
  scope: Scope = null,
  projected?: ReadonlyMap<string, Item>,
): AdminProdutoPort {
  if (!(ctx.bits & PERM.produto.read)) throw forbidden();
  const family = scope?.kind === 'kit' ? scope.family : null;
  const products = new Map(
    (family ? [family.parent, ...family.children] : []).map((row) => [row.id, row]),
  );
  const patches = new Map<string, Record<string, unknown>>();
  let extra: Exclude<ProdutoWriteOp, { type: 'delete' }> | undefined;
  let sequence = 0;
  let applied = false;
  const stage = (ops: ProdutoWriteOp[]) => {
    if (!scope || applied || !(ctx.bits & PERM.produto.write) || ops.length > MAX_VARIANTS + 1)
      throw forbidden();
    const pending = new Map(patches);
    let nextExtra = extra;
    for (const op of ops) {
      if (op.type === 'delete') throw forbidden();
      if (scope.kind === 'extra') {
        const expected = produtoExtraDataCollection.docPath(
          { produtoId: catalogId.parse(scope.id) },
          PRODUTO_EXTRA_DATA_DOC_ID,
        );
        if (op.path !== expected || nextExtra) throw forbidden();
        const strict = produtoExtraDataSchema.strict();
        strict.parse(op.data);
        nextExtra = {
          ...op,
          data:
            op.type === 'set'
              ? produtoExtraDataCollection.parse(op.data)
              : produtoExtraDataCollection.parseMerge(op.data),
        };
        continue;
      }
      const id = catalogId.parse(op.path.split('/')[1]);
      const row = products.get(id);
      if (
        op.type !== 'update' ||
        !row ||
        op.path !== produtoCollection.docPath({}, id) ||
        Object.keys(op.data).some((k) => !kitKeys.has(k))
      )
        throw forbidden();
      const patch = produtoCollection.parseMerge({ ...pending.get(id), ...op.data });
      const after = produtoPageSchema.parse({
        ...row.data,
        ...patch,
        id,
        parentIsKit: !!row.data.paiId,
      });
      const keys = Object.keys(after.componentesKit ?? {}).sort();
      if (
        !after.ehKit ||
        keys.length === 0 ||
        keys.some((k) => products.has(k)) ||
        JSON.stringify(keys) !== JSON.stringify([...(after.componentesKitKeys ?? [])].sort())
      )
        throw forbidden();
      pending.set(id, patch);
    }
    for (const [id, patch] of pending) patches.set(id, patch);
    extra = nextExtra;
  };
  return {
    newId: () => catalogId.parse(ctx.id + '-produto-' + String(++sequence)),
    now: () => ctx.now,
    async getChildren(id) {
      return (await readChildren(ctx, catalogId.parse(id))).map(toSnapshot);
    },
    async getKitReferences(id, max) {
      if (!Number.isInteger(max) || max < 1 || max > MAX_VARIANTS) throw forbidden();
      const snap = await ctx.tx.get(
        produtoCollection
          .ref(ctx.db, {})
          .where('componentesKitKeys', 'array-contains', catalogId.parse(id))
          .limit(max),
      );
      return snap.docs.map((s) => toSnapshot(fromSnapshot(s)));
    },
    async getKitFlags(ids) {
      const unique = [...new Set(ids.filter(Boolean).map((id) => catalogId.parse(id)))];
      if (unique.length > 200) throw forbidden();
      // The recipe builder has already read these exact documents in this same transaction.
      const missing = unique.filter((id) => !projected?.has(id));
      const flags = unique.flatMap((id) => {
        const found = projected?.get(id);
        return found ? [{ id, ehKit: found.data.ehKit }] : [];
      });
      if (!missing.length) return flags;
      const snapshots = await ctx.tx.getAll(...missing.map((id) => productRef(ctx, id)), {
        fieldMask: ['ehKit'],
      });
      return [
        ...flags,
        ...snapshots
          .filter((s) => s.exists)
          .map((s) => ({ id: s.id, ehKit: s.get('ehKit') === true })),
      ];
    },
    async subcollectionHasDocs(id, subcollection) {
      const handle = links.get(subcollection);
      if (!handle || !(ctx.bits & PERM.integracao.read)) throw forbidden();
      const snap = await ctx.tx.get(
        handle
          .ref(ctx.db, { produtoId: catalogId.parse(id) })
          .select()
          .limit(1),
      );
      return !snap.empty;
    },
    async commit(ops) {
      stage(ops);
    },
    async commitKitStatus(id, childIds, requested) {
      if (
        !family ||
        id !== family.parent.id ||
        !requested.ehKit ||
        childIds.length !== family.children.length ||
        family.children.some((row) => !childIds.includes(row.id))
      )
        throw forbidden();
      const change = kitStatusChangeDoSave(family.parent.data, patches.get(id) ?? {});
      if (
        change.ehKit !== requested.ehKit ||
        change.ehKitVirtual !== requested.ehKitVirtual ||
        change.oldEhKit !== requested.oldEhKit ||
        change.oldEhKitVirtual !== requested.oldEhKitVirtual
      )
        throw forbidden();
      const ops = buildKitStatusChildOps(
        { ...change, membroUnicoId: family.implicit?.id ?? null },
        family.children,
      );
      stage(ops);
      return ops.length ? childIds : [];
    },
    apply() {
      if (!ctx.applying || applied || !scope || !(ctx.bits & PERM.produto.write)) throw forbidden();
      applied = true;
      if (scope.kind === 'extra' && extra) {
        const ref = produtoExtraDataCollection.docRef(
          ctx.db,
          { produtoId: scope.id },
          PRODUTO_EXTRA_DATA_DOC_ID,
        );
        if (extra.type === 'set') ctx.tx.create(ref, extra.data);
        else ctx.tx.update(ref, produtoExtraDataCollection.parseMerge(extra.data));
      }
      if (scope.kind === 'kit') {
        if (patches.size !== products.size) throw forbidden();
        const ultimaModificacao = Date.now();
        for (const [id, patch] of patches)
          ctx.tx.update(
            productRef(ctx, id),
            produtoCollection.parseMerge({ ...patch, ultimaModificacao }),
          );
      }
    },
  };
}
