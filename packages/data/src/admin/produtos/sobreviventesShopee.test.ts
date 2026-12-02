import { describe, expect, it } from 'vitest';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { ESTADO_ANUNCIO_SHOPEE } from '@delfrance/schemas';

import { sobrevivemAnunciosDoProduto } from './sobreviventesShopee';

/* -------------------------------------------------------------------------- */
/*                               fake Firestore                               */
/* -------------------------------------------------------------------------- */
/**
 * Per-suite in-memory double, this package's convention (`sobreviventesLi.test.ts`,
 * `integracoesComProduto.test.ts`) — packages/data cannot import from apps/.
 *
 * Scoped to what the survivor read touches: `collection(path)` over link docs seeded by their full
 * path, and the read-only `tx` below, whose `get` runs the target's own `get`. The guarded write
 * that hands this closure its `tx` is the core's, pinned by `integracoesComProduto.test.ts`.
 *
 * ⚠️ Every method that would NARROW a query (`where`, `orderBy`, `limit`, `select`, the cursors)
 * is RECORDED rather than refused, and the double does not apply it: a narrowed read still returns
 * every doc, so only the recorded shape can tell an unfiltered read from a filtered one — which is
 * exactly what the index-decision test asserts. Every `get()` is recorded too, so "nothing was read
 * beside the transaction" means something.
 */
type DocData = Record<string, unknown>;

interface Leitura {
  readonly colecao: string;
  readonly estreitamentos: readonly string[];
}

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

class FakeDb {
  /** Full document path → data. */
  readonly docs = new Map<string, DocData>();
  readonly leituras: Leitura[] = [];

  seed(path: string, data: DocData): this {
    this.docs.set(path, data);
    return this;
  }

  collection(path: string) {
    return this.consulta(path, []);
  }

  private consulta(colecao: string, estreitamentos: readonly string[]) {
    const self = this;
    const metodos = Object.fromEntries(
      ESTREITAMENTOS.map((nome) => [nome, () => self.consulta(colecao, [...estreitamentos, nome])]),
    );
    return {
      ...metodos,
      path: colecao,
      async get() {
        self.leituras.push({ colecao, estreitamentos });
        const prefixo = `${colecao}/`;
        const docs = [...self.docs.entries()]
          .filter(([p]) => p.startsWith(prefixo) && !p.slice(prefixo.length).includes('/'))
          .map(([p, d]) => ({ id: p.slice(prefixo.length), data: () => d }));
        return { docs };
      },
    };
  }
}

const asDb = (db: FakeDb) => db as unknown as Firestore;

/** What a `tx.get` was handed — the double's query object, read back through its own fields. */
interface AlvoFake {
  readonly path: string;
  readonly get: () => Promise<unknown>;
}

/**
 * A read-only `tx`, enough for a survivor closure — which only reads. Every target it is handed is
 * kept in `alvos`, so a test can say WHAT the guarded read read.
 */
function txLeitura(alvos: AlvoFake[] = []): Transaction {
  return {
    get: async (alvo: AlvoFake) => {
      alvos.push(alvo);
      return alvo.get();
    },
  } as unknown as Transaction;
}

/* ---------------------------------- fixtures ------------------------------ */

const PRODUTO = 'prod-1';
const OUTRO_PRODUTO = 'prod-2';
const CONTA = 'int-1';
const OUTRA = 'int-2';
const ITEM_ID = 2500139861;

/** A published Shopee listing link on {@link CONTA} — the shape that COUNTS. */
function link(over: DocData = {}): DocData {
  return {
    contaProdutoShopeeOuterRef: `documents/integracao/${CONTA}`,
    item_id: ITEM_ID,
    item_name: 'Camiseta Básica',
    estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.ativo,
    ...over,
  };
}

function semearLink(db: FakeDb, id: string, over: DocData = {}, produto = PRODUTO): void {
  db.seed(`produtos/${produto}/prodshopee/${id}`, link(over));
}

async function sobrevive(db: FakeDb, conta = CONTA, produto = PRODUTO): Promise<boolean> {
  return sobrevivemAnunciosDoProduto(asDb(db), produto, conta)(txLeitura());
}

/* -------------------------------------------------------------------------- */
/*                     what survives — the plan's own readers                  */
/* -------------------------------------------------------------------------- */

describe('sobrevivemAnunciosDoProduto — what survives', () => {
  it('a live sibling of the SAME conta survives, beside a removed one', async () => {
    const db = new FakeDb();
    semearLink(db, 'link-1', { estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.removido });
    semearLink(db, 'link-2');

    await expect(sobrevive(db)).resolves.toBe(true);
  });

  it.each([
    ['a never-folded one (estadoAnuncio null)', { estadoAnuncio: null }],
    ['a never-folded one (estadoAnuncio absent)', { estadoAnuncio: undefined }],
    ['a paused one', { estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.pausado }],
    ['a banned one', { estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.banido }],
    ['a superseded one', { substituidoPorLinkDocId: 'link-novo' }],
    ['its ref in the bare form', { contaProdutoShopeeOuterRef: `integracao/${CONTA}` }],
    [
      'its ref with a leading slash',
      { contaProdutoShopeeOuterRef: `/documents/integracao/${CONTA}` },
    ],
  ])('EQUAL: %s survives too — the filter is the plan’s own readers', async (_caso, over) => {
    // Each of these COUNTS for CONTA in the trigger's plan (`anuncioShopeeVivo` reads only
    // `item_id` and `estadoAnuncio`), so each must survive here: a query filtered on the two
    // canonical ref forms would miss the leading slash and drop a live conta.
    const db = new FakeDb();
    semearLink(db, 'link-1', over);

    await expect(sobrevive(db)).resolves.toBe(true);
  });

  it.each([
    ['of ANOTHER conta', { contaProdutoShopeeOuterRef: `documents/integracao/${OUTRA}` }],
    ['removed', { estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.removido }],
    ['that is a draft (item_id null)', { item_id: null }],
    ['with item_id 0', { item_id: 0 }],
    ["with item_id as text '2500139861'", { item_id: '2500139861' }],
    ['with a malformed conta ref', { contaProdutoShopeeOuterRef: 'documents/categorias/int-1' }],
    [
      'with its conta ref inside an array',
      { contaProdutoShopeeOuterRef: [`documents/integracao/${CONTA}`] },
    ],
    [
      'carrying only another channel’s conta field',
      { contaProdutoShopeeOuterRef: undefined, contaOuterRef: `documents/integracao/${CONTA}` },
    ],
  ])('NEAR-MISS: a sibling %s does not survive', async (_caso, over) => {
    const db = new FakeDb();
    semearLink(db, 'link-1', over);

    await expect(sobrevive(db)).resolves.toBe(false);
  });

  it('an empty subcollection answers false', async () => {
    await expect(sobrevive(new FakeDb())).resolves.toBe(false);
  });

  it('a live link under ANOTHER produto is not this produto’s survivor', async () => {
    const db = new FakeDb();
    semearLink(db, 'link-1', {}, OUTRO_PRODUTO);

    await expect(sobrevive(db)).resolves.toBe(false);
    await expect(sobrevive(db, CONTA, OUTRO_PRODUTO)).resolves.toBe(true);
  });

  it('a link document with no data reads as an empty link — false, never a throw', async () => {
    const tx = {
      get: async () => ({ docs: [{ data: () => undefined }] }),
    } as unknown as Transaction;

    await expect(sobrevivemAnunciosDoProduto(asDb(new FakeDb()), PRODUTO, CONTA)(tx)).resolves.toBe(
      false,
    );
  });
});

/* -------------------------------------------------------------------------- */
/*                 the read itself — rule 7 and the index decision             */
/* -------------------------------------------------------------------------- */

describe('sobrevivemAnunciosDoProduto — the read', () => {
  it('⛔ the verdict is the TRANSACTION’s read, never a read beside it', async () => {
    // Rule 7: only a read inside the guarded write's read set is a guard. So the transaction here
    // answers the OPPOSITE of what is stored, both ways, and the verdict must follow it each time.
    const db = new FakeDb();
    const alvos: AlvoFake[] = [];
    const txQueVe = (docs: DocData[]): Transaction =>
      ({
        get: async (alvo: AlvoFake) => {
          alvos.push(alvo);
          return { docs: docs.map((d) => ({ data: () => d })) };
        },
      }) as unknown as Transaction;

    // Nothing stored, a live link in the transaction's snapshot ⇒ it survives.
    await expect(
      sobrevivemAnunciosDoProduto(asDb(db), PRODUTO, CONTA)(txQueVe([link()])),
    ).resolves.toBe(true);
    // A live link stored, none in the transaction's snapshot ⇒ nothing survives.
    semearLink(db, 'link-1');
    await expect(sobrevivemAnunciosDoProduto(asDb(db), PRODUTO, CONTA)(txQueVe([]))).resolves.toBe(
      false,
    );

    // Nothing was read beside the transaction...
    expect(db.leituras).toEqual([]);
    // ...and what it was handed is this produto's own link collection.
    expect(alvos.map((a) => a.path)).toEqual([
      `produtos/${PRODUTO}/prodshopee`,
      `produtos/${PRODUTO}/prodshopee`,
    ]);
  });

  it('builds the closure without reading, and every run reads afresh (a retry re-derives)', async () => {
    const db = new FakeDb();
    const sobrevivem = sobrevivemAnunciosDoProduto(asDb(db), PRODUTO, CONTA);
    expect(db.leituras).toEqual([]);

    await expect(sobrevivem(txLeitura())).resolves.toBe(false);
    semearLink(db, 'link-1');
    await expect(sobrevivem(txLeitura())).resolves.toBe(true);
    semearLink(db, 'link-1', { estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.removido });
    await expect(sobrevivem(txLeitura())).resolves.toBe(false);
    expect(db.leituras).toHaveLength(3);
  });

  it('⛔ the read is UNFILTERED: the produto’s WHOLE subcollection — no where, no order, no limit, no projection', async () => {
    // THE INDEX DECISION, pinned (the module's header): no `prodshopee` COLLECTION index on the
    // conta ref exists, so a `where` would be an undeclared predicate that silently full-scans on
    // Enterprise — and the conta filter must stay in code, where it is the plan's own readers.
    const db = new FakeDb();
    semearLink(db, 'link-1');
    semearLink(db, 'link-2', { contaProdutoShopeeOuterRef: `documents/integracao/${OUTRA}` });
    const alvos: AlvoFake[] = [];

    await sobrevivemAnunciosDoProduto(asDb(db), PRODUTO, CONTA)(txLeitura(alvos));

    expect(alvos).toHaveLength(1);
    expect(db.leituras).toEqual([
      { colecao: `produtos/${PRODUTO}/prodshopee`, estreitamentos: [] },
    ]);
  });
});
