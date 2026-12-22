import { describe, expect, it } from 'vitest';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { PAPEL_FICHA_AMAZON } from '@delfrance/schemas';

import { sobrevivemVinculosDoProdutoAmazon } from './sobreviventesAmazon';

/* -------------------------------------------------------------------------- */
/*                               fake Firestore                               */
/* -------------------------------------------------------------------------- */
/**
 * Per-suite in-memory double, this package's convention (`sobreviventesShopee.test.ts`): link docs
 * seeded by full path, and every method that would narrow a query RECORDED with its arguments.
 * `select` is applied too, so a projection missing a field the readers need changes a verdict.
 */
type DocData = Record<string, unknown>;

const ESTREITAMENTOS = [
  'where',
  'orderBy',
  'limit',
  'limitToLast',
  'offset',
  'select',
  'startAt',
  'startAfter',
  'endAt',
  'endBefore',
] as const;

type Estreitamento = readonly [nome: string, ...args: unknown[]];

class FakeDb {
  readonly docs = new Map<string, DocData>();
  readonly leituras: Array<{ colecao: string; estreitamentos: readonly Estreitamento[] }> = [];

  seed(path: string, data: DocData): this {
    this.docs.set(path, data);
    return this;
  }

  collection(path: string) {
    return this.consulta(path, []);
  }

  private consulta(colecao: string, estreitamentos: readonly Estreitamento[]) {
    const self = this;
    const metodos = Object.fromEntries(
      ESTREITAMENTOS.map((nome) => [
        nome,
        (...args: unknown[]) => self.consulta(colecao, [...estreitamentos, [nome, ...args]]),
      ]),
    );
    return {
      ...metodos,
      path: colecao,
      async get() {
        self.leituras.push({ colecao, estreitamentos });
        const campos = estreitamentos.find(([nome]) => nome === 'select')?.slice(1);
        const prefixo = `${colecao}/`;
        const docs = [...self.docs.entries()]
          .filter(([p]) => p.startsWith(prefixo) && !p.slice(prefixo.length).includes('/'))
          .map(([p, d]) => ({
            id: p.slice(prefixo.length),
            data: () =>
              Object.fromEntries(
                Object.entries(d).filter(([k]) => campos === undefined || campos.includes(k)),
              ),
          }));
        return { docs };
      },
    };
  }
}

const asDb = (db: FakeDb) => db as unknown as Firestore;

/** A read-only `tx`: a survivor closure only reads, and only through it. */
function txLeitura(): Transaction {
  return { get: (alvo: { get: () => Promise<unknown> }) => alvo.get() } as unknown as Transaction;
}

/* ---------------------------------- fixtures ------------------------------ */

const PRODUTO = 'P1';

/** A link of conta C1 that COUNTS: a conta ref and a seller SKU. */
function semearLink(db: FakeDb, id: string, over: DocData = {}, produto = PRODUTO): void {
  db.seed(`produtos/${produto}/prodAmazon/${id}`, {
    contaAmazonOuterRef: 'documents/integracao/C1',
    sku: 'SKU-1',
    asin: null,
    ...over,
  });
}

/** A stored sku ficha (master plan step 11), raw. Invented values. */
const FICHA_SKU = {
  papel: PAPEL_FICHA_AMAZON.sku,
  versao: 1,
  productType: 'TIPO_TESTE',
  valores: {},
};

const sobrevive = (db: FakeDb, conta = 'C1', produto = PRODUTO): Promise<boolean> =>
  sobrevivemVinculosDoProdutoAmazon(asDb(db), produto, conta)(txLeitura());

/* -------------------------------------------------------------------------- */

describe('sobrevivemVinculosDoProdutoAmazon: what survives', () => {
  it.each([
    ['in the canonical ref form', {}],
    ['in the bare ref form', { contaAmazonOuterRef: 'integracao/C1' }],
    ['with a leading slash in the ref', { contaAmazonOuterRef: '/documents/integracao/C1' }],
    ['with no status field at all', { asin: undefined, listingStatus: [], submitStatus: null }],
    ['carrying its ficha (master plan step 11)', { ficha: FICHA_SKU }],
  ])('EQUAL: a link %s survives', async (_caso, over) => {
    const db = new FakeDb();
    semearLink(db, 'l1', over);
    await expect(sobrevive(db)).resolves.toBe(true);
  });

  it.each([
    ['of another conta', { contaAmazonOuterRef: 'documents/integracao/C2' }],
    ['of a conta differing in case only', { contaAmazonOuterRef: 'documents/integracao/c1' }],
    ['with an empty sku', { sku: '' }],
    ['with a null sku', { sku: null }],
    [
      'that is a draft or a family doc (master plan step 11: sku null, a ficha)',
      {
        sku: null,
        ficha: FICHA_SKU,
      },
    ],
    ['with a numeric sku', { sku: 123 }],
    [
      'with only another conta field',
      { contaAmazonOuterRef: null, contaOuterRef: 'integracao/C1' },
    ],
  ])('NEAR-MISS: a link %s does not survive', async (_caso, over) => {
    const db = new FakeDb();
    semearLink(db, 'l1', over);
    await expect(sobrevive(db)).resolves.toBe(false);
  });

  it('no link, or a link of another produto, is no survivor; one counting sibling is enough', async () => {
    const db = new FakeDb();
    await expect(sobrevive(db)).resolves.toBe(false);
    semearLink(db, 'l1', {}, 'P2');
    await expect(sobrevive(db)).resolves.toBe(false);
    await expect(sobrevive(db, 'C1', 'P2')).resolves.toBe(true);
    semearLink(db, 'l1', { sku: '' });
    semearLink(db, 'l2');
    await expect(sobrevive(db)).resolves.toBe(true);
  });
});

describe('sobrevivemVinculosDoProdutoAmazon: the read', () => {
  it('the verdict is the TRANSACTION’s read, never a read beside it', async () => {
    // The transaction answers the opposite of what is stored, both ways (root CLAUDE.md rule 7).
    const db = new FakeDb();
    const txQueVe = (docs: DocData[]): Transaction =>
      ({ get: async () => ({ docs: docs.map((d) => ({ data: () => d })) }) }) as never;
    const vivo = { contaAmazonOuterRef: 'integracao/C1', sku: 'SKU-1' };

    await expect(
      sobrevivemVinculosDoProdutoAmazon(asDb(db), PRODUTO, 'C1')(txQueVe([vivo])),
    ).resolves.toBe(true);
    semearLink(db, 'l1');
    await expect(
      sobrevivemVinculosDoProdutoAmazon(asDb(db), PRODUTO, 'C1')(txQueVe([])),
    ).resolves.toBe(false);
    expect(db.leituras).toEqual([]);
  });

  it('builds the closure without reading, and every run reads afresh (a retry re-derives)', async () => {
    const db = new FakeDb();
    const sobrevivem = sobrevivemVinculosDoProdutoAmazon(asDb(db), PRODUTO, 'C1');
    expect(db.leituras).toEqual([]);
    await expect(sobrevivem(txLeitura())).resolves.toBe(false);
    semearLink(db, 'l1');
    await expect(sobrevivem(txLeitura())).resolves.toBe(true);
  });

  it('reads the produto’s WHOLE partition: a projection, and no other narrowing', async () => {
    // The index decision: no COLLECTION index names the conta, so a `where` would scan silently.
    const db = new FakeDb();
    semearLink(db, 'l1');
    await sobrevive(db);
    expect(db.leituras).toEqual([
      {
        colecao: `produtos/${PRODUTO}/prodAmazon`,
        estreitamentos: [['select', 'contaAmazonOuterRef', 'sku']],
      },
    ]);
  });
});
