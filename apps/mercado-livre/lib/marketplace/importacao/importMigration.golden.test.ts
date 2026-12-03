/**
 * GOLDEN tests for `handleUptinMigration` — the ordered `(op, path, data)` of
 * every transaction write the handler commits, per scenario, plus the exact
 * text of every refusal.
 *
 * They exist so the handler's link builders could be moved into the shared
 * pure module `uptinVinculos.ts` (#2094) with zero behaviour change: the
 * snapshots were recorded BEFORE that extraction and must not move with it.
 * A diff here is a behaviour change to the live UPtin takeover, not a
 * refactor — re-recording them needs the same review as changing the handler.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import {
  idLocalMercadoLivre,
  UPTIN_DESTINATION_TAG,
  UPTIN_SOURCE_TAG,
  type MlItem,
} from '@delfrance/integrations-mercado-livre';
import { toOuterRef } from '@delfrance/schemas';
import { handleUptinMigration, type UptinMigrationDeps } from './importMigration';

type Data = Record<string, unknown>;
type Write = { op: 'set' | 'create' | 'update' | 'delete'; path: string; data?: Data };

/** The suite's fake, plus a log of every COMMITTED transaction write, in order. */
class RecordingDb {
  docs = new Map<string, Data>();
  log: Write[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  collection(path: string) {
    return { doc: (id: string) => this.ref(`${path}/${id}`) };
  }

  getAll(...refs: Array<{ get: () => Promise<unknown> }>) {
    return Promise.all(refs.map((ref) => ref.get()));
  }

  ref(path: string) {
    const parts = path.split('/');
    const id = parts.at(-1)!;
    const ref = {
      path,
      id,
      parent: { parent: { id: parts.at(-3) } },
      get: async () => {
        const value = this.docs.get(path);
        return { id, ref, exists: value != null, data: () => value };
      },
    };
    return ref;
  }

  collectionGroup(group: string) {
    return {
      where: (field: string, op: string, value: unknown) => ({
        get: async () => {
          const paths = [...this.docs].filter(
            ([path, data]) =>
              path.split('/').at(-2) === group &&
              (op === 'in' && Array.isArray(value)
                ? value.includes(data[field])
                : data[field] === value),
          );
          return { docs: await Promise.all(paths.map(([path]) => this.ref(path).get())) };
        },
      }),
    };
  }

  runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      const writes: Array<{ entry: Write; apply: () => void }> = [];
      const put = (op: Write['op'], ref: { path: string }, data: Data) =>
        writes.push({
          entry: { op, path: ref.path, data },
          apply: () => {
            this.docs.set(ref.path, data);
          },
        });
      const get = (ref: { get: () => Promise<unknown> }) => ref.get();
      const value = await fn({
        get,
        getAll: (...refs: Array<{ get: () => Promise<unknown> }>) => Promise.all(refs.map(get)),
        set: (ref: { path: string }, data: Data) => put('set', ref, data),
        create: (ref: { path: string }, data: Data) => put('create', ref, data),
        update: (ref: { path: string }, data: Data) =>
          writes.push({
            entry: { op: 'update', path: ref.path, data },
            apply: () => {
              this.docs.set(ref.path, { ...this.docs.get(ref.path), ...data });
            },
          }),
        delete: (ref: { path: string }) =>
          writes.push({
            entry: { op: 'delete', path: ref.path },
            apply: () => {
              this.docs.delete(ref.path);
            },
          }),
      });
      for (const write of writes) {
        write.apply();
        this.log.push(write.entry);
      }
      return value;
    });
    this.queue = result.catch(() => undefined);
    return result;
  }
}

const NOW = 1_800_000_000_000;
const itemId = 'MLB100';
const target = { produtoId: 'base', linkDocId: 'old' };
const parent = 'produtos/base/produtoMercadoLivre/old';
const left = 'produtos/left/variacaoMercadoLivre/old-left';
const right = 'produtos/right/variacaoMercadoLivre/old-right';
const familyId = '18446744000000000615';
const closed: MlItem = {
  id: itemId,
  seller_id: 42,
  status: 'closed',
  tags: [UPTIN_SOURCE_TAG],
  variations: [{ id: 111 }, { id: 222 }],
};
const report = {
  item_id: itemId,
  activation_completed: '2026-10-01T12:00:00Z',
  new_items: [
    { variation_id: 111, new_item_id: 'MLB201' },
    { variation_id: '222', new_item_id: 'MLB202' },
  ],
};

function member(id: string, overrides: Data = {}) {
  return {
    code: 200,
    body: {
      id,
      seller_id: 42,
      family_id: familyId,
      family_name: 'Família nova',
      user_product_id: `UP-${id}`,
      status: id === 'MLB201' ? 'paused' : 'active',
      category_id: 'MLB1000',
      tags: [UPTIN_DESTINATION_TAG],
      attributes: [{ id: 'SELLER_SKU', value_name: `sku-${id}` }],
      attribute_combinations: [{ id: 'COLOR', value_name: id === 'MLB201' ? 'Azul' : 'Preto' }],
      ...overrides,
    },
  };
}

function fixture() {
  const store = new RecordingDb();
  store.docs.set('produtos/base', { nome: 'Base' });
  store.docs.set('produtos/left', { paiId: 'base', sku: 'sku-left' });
  store.docs.set('produtos/right', { paiId: 'base', sku: 'sku-right' });
  store.docs.set(parent, {
    id: itemId,
    title: 'Original',
    contaOuterRef: 'integracao/conta',
    estado: 'p',
    descricao: 'Texto do operador',
    crossdocking: 2,
    category_id: 'MLB999',
  });
  store.docs.set(left, {
    id: 111,
    sku: 'sku-left',
    produtoMercadoLivreOuterRef: parent,
    produtoVariacaoOuterRef: 'produtos/left',
    attributes: [{ id: 'COLOR', value_name: 'Azul' }],
  });
  store.docs.set(right, {
    id: 222,
    sku: 'sku-right',
    produtoMercadoLivreOuterRef: toOuterRef(parent),
    produtoVariacaoOuterRef: 'produtos/right',
  });
  const api = {
    getItem: vi.fn(async (): Promise<MlItem> => closed),
    validateUptin: vi.fn(async () => ({ is_valid: true, cause: [] as Array<{ message: string }> })),
    startUptin: vi.fn(async () => {}),
    getLastModeration: vi.fn(async () => [
      {
        name: 'POOR_QUALITY_THUMBNAIL',
        date_created: '2026-10-01T12:00:00Z',
        wordings: [{ type: 'REASON', value: 'Foto de baixa qualidade' }],
      },
    ]),
    getMigrationLiveListing: vi.fn(async () => report),
    getItemsByIds: vi.fn(
      async (): Promise<Array<{ code: number; body: Data }>> => [
        member('MLB202'),
        member('MLB201'),
      ],
    ),
  };
  const deps: UptinMigrationDeps = {
    db: store as unknown as Firestore,
    api: api as unknown as UptinMigrationDeps['api'],
    sellerUserId: 42,
    integracaoId: 'conta',
  };
  return { store, api, deps };
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('handleUptinMigration — golden writes', () => {
  it('one family: links both children, deletes the source, completes the receipt', async () => {
    const { deps, store } = fixture();
    expect(await handleUptinMigration(deps, itemId, target, closed)).toBe('concluida');
    expect(store.log).toMatchSnapshot();
  });

  it('a source already waiting is not stamped again', async () => {
    const { deps, store } = fixture();
    store.docs.set(parent, { ...store.docs.get(parent), estado: 'am' });
    expect(await handleUptinMigration(deps, itemId, target, closed)).toBe('concluida');
    expect(store.log).toMatchSnapshot();
  });

  it('split families: one family link per family_id, all flagged uptinSomenteMembros', async () => {
    const { deps, store, api } = fixture();
    api.getItemsByIds.mockResolvedValueOnce([
      member('MLB202', { family_id: '9001' }),
      member('MLB201', { family_id: '9000' }),
    ]);
    expect(await handleUptinMigration(deps, itemId, target, closed)).toBe('concluida');
    expect(store.log).toMatchSnapshot();
  });

  it('reuses an existing family link and an existing member link', async () => {
    const { deps, store } = fixture();
    const fam = 'produtos/base/produtoMercadoLivre/fam-existente';
    store.docs.set(fam, {
      id: familyId,
      isUserProductModel: true,
      contaOuterRef: 'integracao/conta',
      estado: 'p',
      status: 'active',
      descricao: 'Família antiga',
      category_id: 'MLB1000',
    });
    store.docs.set('produtos/left/variacaoMercadoLivre/membro-201', {
      itemId: 'MLB201',
      produtoMercadoLivreOuterRef: fam,
      contaOuterRef: 'integracao/conta',
      sku: 'sku-antigo',
      status: 'active',
    });
    expect(await handleUptinMigration(deps, itemId, target, closed)).toBe('concluida');
    expect(store.log).toMatchSnapshot();
  });

  it('a family of one without family_id keys the family on the member item id', async () => {
    const { deps, store, api } = fixture();
    store.docs.delete(right);
    store.docs.delete('produtos/right');
    const single: MlItem = { ...closed, variations: [{ id: 111 }] };
    api.getMigrationLiveListing.mockResolvedValueOnce({
      ...report,
      new_items: [{ variation_id: 111, new_item_id: 'MLB201' }],
    });
    api.getItemsByIds.mockResolvedValueOnce([member('MLB201', { family_id: null })]);
    expect(await handleUptinMigration(deps, itemId, target, single)).toBe('concluida');
    expect(store.log).toMatchSnapshot();
  });

  it('records a member moderation and folds it onto the family', async () => {
    const { deps, store, api } = fixture();
    api.getItemsByIds.mockResolvedValueOnce([
      member('MLB202', { status: 'under_review', sub_status: ['waiting_for_patch'] }),
      member('MLB201', { status: 'under_review', sub_status: ['waiting_for_patch'] }),
    ]);
    expect(await handleUptinMigration(deps, itemId, target, closed)).toBe('concluida');
    expect(api.getLastModeration).toHaveBeenCalledTimes(2);
    expect(store.log).toMatchSnapshot();
  });

  it('a disagreeing category keeps the source category on a new family link', async () => {
    const { deps, store, api } = fixture();
    api.getItemsByIds.mockResolvedValueOnce([
      member('MLB202', { category_id: 'MLB2000' }),
      member('MLB201', { category_id: 'MLB1000', status: 'active' }),
    ]);
    expect(await handleUptinMigration(deps, itemId, target, closed)).toBe('concluida');
    expect(store.log).toMatchSnapshot();
  });
});

type Setup = (f: ReturnType<typeof fixture>) => void;

const refusals: Array<[string, Setup, string]> = [
  [
    'report about another item',
    ({ api }) => {
      api.getMigrationLiveListing.mockResolvedValueOnce({ ...report, item_id: 'MLB999' });
    },
    'O Mercado Livre retornou o status de outro anúncio.',
  ],
  [
    'closed source without activation',
    ({ api }) => {
      api.getMigrationLiveListing.mockResolvedValueOnce({
        ...report,
        activation_completed: null as unknown as string,
      });
    },
    'O anúncio de origem foi encerrado, mas o Mercado Livre ainda não confirmou a ativação das variações.',
  ],
  [
    'duplicated replacement',
    ({ api }) => {
      api.getMigrationLiveListing.mockResolvedValueOnce({
        ...report,
        new_items: [
          { variation_id: 111, new_item_id: 'MLB201' },
          { variation_id: 222, new_item_id: 'MLB201' },
        ],
      });
    },
    'O Mercado Livre retornou vínculos de migração incompletos ou duplicados.',
  ],
  [
    'no replacement yet',
    ({ api }) => {
      api.getMigrationLiveListing.mockResolvedValueOnce({ ...report, new_items: [] });
    },
    'O Mercado Livre ainda não informou os novos anúncios.',
  ],
  [
    'a multiget entry that is not 200',
    ({ api }) => {
      api.getItemsByIds.mockResolvedValueOnce([member('MLB202'), { code: 404, body: {} }]);
    },
    'O Mercado Livre não confirmou todos os novos anúncios. Verifique novamente.',
  ],
  [
    'a member from another seller',
    ({ api }) => {
      api.getItemsByIds.mockResolvedValueOnce([
        member('MLB202'),
        member('MLB201', { seller_id: 99 }),
      ]);
    },
    'O anúncio não pertence ao vendedor conectado a esta conta.',
  ],
  [
    'a member without the destination tag',
    ({ api }) => {
      api.getItemsByIds.mockResolvedValueOnce([member('MLB202'), member('MLB201', { tags: [] })]);
    },
    'O Mercado Livre ainda não confirmou a família do anúncio MLB201.',
  ],
  [
    'a member missing from the multiget',
    ({ api }) => {
      api.getItemsByIds.mockResolvedValueOnce([member('MLB202')]);
    },
    'O Mercado Livre não retornou todos os novos anúncios.',
  ],
  [
    'a second source link on the conta',
    ({ store }) => {
      store.docs.set('produtos/other/produtoMercadoLivre/dup', {
        id: itemId,
        contaOuterRef: 'integracao/conta',
      });
    },
    'O anúncio de origem tem mais de um vínculo nesta conta. Revise os vínculos no ERP.',
  ],
  [
    'a reported variation with no ERP link',
    ({ store }) => {
      store.docs.delete(right);
    },
    'Vincule a variação 222 a um único produto no ERP.',
  ],
  [
    'two variations on one ERP produto',
    ({ store }) => {
      store.docs.delete(right);
      store.docs.set('produtos/left/variacaoMercadoLivre/old-right', {
        id: 222,
        produtoMercadoLivreOuterRef: parent,
      });
    },
    'Há mais de uma variação do anúncio vinculada ao mesmo produto no ERP.',
  ],
  [
    'a child that moved to another parent',
    ({ store }) => {
      store.docs.set('produtos/right', { paiId: 'elsewhere' });
    },
    'Os produtos vinculados às variações mudaram. Revise os vínculos do anúncio.',
  ],
  [
    'an open unmapped source variation',
    ({ store }) => {
      store.docs.set('produtos/extra/variacaoMercadoLivre/old-extra', {
        id: 333,
        status: 'active',
        produtoMercadoLivreOuterRef: parent,
      });
    },
    'A lista de variações do anúncio mudou ou a migração está incompleta. Revise os vínculos.',
  ],
  [
    'the family already bound under another produto',
    ({ store }) => {
      store.docs.set('produtos/other/produtoMercadoLivre/fam', {
        id: familyId,
        isUserProductModel: true,
        contaOuterRef: 'integracao/conta',
      });
    },
    `A família ${familyId} já está vinculada a outro anúncio no ERP.`,
  ],
  [
    'an unrelated doc at the family link id',
    ({ store }) => {
      store.docs.set(`produtos/base/produtoMercadoLivre/100000000000000000${familyId}`, {
        id: 'outra-coisa',
      });
    },
    `Conflito no vínculo da família ${familyId}.`,
  ],
  [
    'the new item already linked elsewhere',
    ({ store }) => {
      store.docs.set('produtos/other/variacaoMercadoLivre/conflict', { itemId: 'MLB202' });
    },
    'O novo anúncio MLB202 já possui um vínculo incompatível no ERP.',
  ],
  [
    'an unrelated doc at the member link id',
    ({ store }) => {
      const familyDoc = `100000000000000000${familyId}`;
      store.docs.set(
        `produtos/right/variacaoMercadoLivre/${idLocalMercadoLivre(familyDoc, 'MLB202')}`,
        { sku: 'x' },
      );
    },
    'Conflito no vínculo da variação MLB202.',
  ],
];

describe('handleUptinMigration — refusal messages', () => {
  it.each(refusals)('%s', async (_name, setup, message) => {
    const f = fixture();
    setup(f);
    const before = new Map(f.store.docs);
    await expect(handleUptinMigration(f.deps, itemId, target, closed)).rejects.toThrow(message);
    // A refusal commits nothing beyond the waiting stamp.
    expect(f.store.log.filter((w) => w.op !== 'update')).toEqual([]);
    for (const path of [parent, left, right]) {
      if (before.has(path)) expect(f.store.docs.has(path)).toBe(true);
    }
  });

  it('refuses a source that is gone before the takeover', async () => {
    const f = fixture();
    f.store.docs.delete(parent);
    await expect(handleUptinMigration(f.deps, itemId, target, closed)).rejects.toThrow(
      'O vínculo de origem não está mais no ERP. Atualize a página.',
    );
  });

  it('refuses a source link that is no longer the legacy owner', async () => {
    const f = fixture();
    f.store.docs.set(parent, { ...f.store.docs.get(parent), isUserProductModel: true });
    await expect(handleUptinMigration(f.deps, itemId, target, closed)).rejects.toThrow(
      'O vínculo do anúncio mudou. Atualize a página.',
    );
  });

  it('refuses a source item from another seller', async () => {
    const f = fixture();
    await expect(
      handleUptinMigration(f.deps, itemId, target, { ...closed, seller_id: 7 }),
    ).rejects.toThrow('O anúncio não pertence ao vendedor conectado a esta conta.');
  });
});
