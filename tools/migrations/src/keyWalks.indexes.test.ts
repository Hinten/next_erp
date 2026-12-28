import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Every migration that walks a whole collection by document key needs a
 * DECLARED key index on Firestore Enterprise (#1895). Enterprise creates none —
 * not even on `__name__` — and nothing fails without one: no deploy, no emulator
 * run (the Standard emulator serves key order natively), no migration. Each page
 * just scans the whole collection and sorts in memory (#1874 measured 313 index
 * rows read per page of 100), so a walk inside the cutover window costs
 * N²/page instead of N.
 *
 * `key-walks.json` is the inventory. This pins it three ways, because each one
 * drifts silently on its own:
 *  1. every script that pages by key is IN the inventory — a new walk cannot
 *     land without saying what it walks;
 *  2. every inventory row is TRUE about its script — the collection is named
 *     there, in the scope the row claims, and so is the `parent` of a per-parent
 *     subcollection walk (the row `scripts/check-key-walks.mjs` cannot probe);
 *  3. every row and every known PERMANENT one has its `__name__ ASC` index, and
 *     every key-only index in `firestore.indexes.json` is either a row, a known
 *     PERMANENT one, or the COLLECTION-scope twin of a group one — so the
 *     post-cutover cleanup (#1896) deletes exactly the migration-only set.
 *
 * ⚠️ A COLLECTION_GROUP key index is not free for the app. A per-parent read
 * (`pedidos/{id}/pagamentos` `.get()`) is implicitly ordered by `__name__`, so
 * the planner serves it from the group key index with NO range and keeps the
 * parent in a residual filter: it scans the whole group. Measured on
 * `migracacao-teste` on 2026-12-04: 13 of 13 such reads did, 189,378 rows for
 * one `pagamentos` doc. A COLLECTION-scope `__name__ ASC` twin bounds the same
 * read to the parent (measured 2026-12-05, `medir-leituras-por-pai.README.md`):
 * the planner prefers the collection scope when both deliver the order. So every
 * group key index has a twin, for EVERY subcollection, not only the ones with a
 * runtime reader today — the produto delete walks every subcollection by key
 * (`deleteSubtree`), and any future `.get()` would scan the group silently.
 * The twin lives as long as its group index — #1896 deletes both, and a
 * PERMANENT group index (`produtolojaintegrada`) keeps a permanent twin. One
 * twin is a `PERMANENTES` row and stays when #1896 deletes its group index:
 * `prodAmazon`'s, because the produto's Amazon tab reads one produto's whole
 * partition (#1923). The twin bounds that read to the produto; with no key index
 * at all its cost is unmeasured (experiment B in
 * `medir-leituras-por-pai.README.md`). Other twins have per-parent readers too
 * (the produto delete guard probes every marketplace subcollection with
 * `limit(1)`); whether #1896 keeps any of them is decided there, not here.
 */

type Escopo = 'COLLECTION' | 'COLLECTION_GROUP';

interface Caminhada {
  script: string;
  collection: string;
  scope: Escopo;
  /**
   * Set when the walk pages `<parent>/{id}/<collection>` per parent rather than a
   * root collection or a group. The live checker lists such a row as NOT PROBED
   * (its root-collection probe plans nothing for it).
   */
  parent?: string;
}

interface IndexEntry {
  collectionGroup: string;
  queryScope: string;
  fields: Array<{ fieldPath: string; order?: string; arrayConfig?: string }>;
}

const SRC = fileURLToPath(new URL('.', import.meta.url));

/**
 * Key-only indexes with a PERMANENT reader outside tools/migrations — never part
 * of the post-cutover cleanup.
 */
const PERMANENTES: ReadonlyArray<{ collection: string; scope: Escopo; leitor: string }> = [
  {
    collection: 'arquivos',
    scope: 'COLLECTION',
    leitor: 'apps/functions arquivo orphan sweep, round-robin page (#1874)',
  },
  {
    collection: 'CMUN',
    scope: 'COLLECTION',
    leitor:
      'tools/cmun-table dump + import pre-flight (select cepInicial) — re-export/seed of the CEP table, after the cutover too (#785)',
  },
  {
    collection: 'produtolojaintegrada',
    scope: 'COLLECTION_GROUP',
    leitor:
      'apps/loja-integrada daily stock reconcile — its nightly ERP walk of every link doc by key ' +
      '(estoque/reconcile/caminhadaVinculos.ts, step 12; caminhadaVinculos.indexes.test.ts pins ' +
      'the query); the anchor census re-runs on it too',
  },
  {
    collection: 'itens',
    scope: 'COLLECTION',
    leitor:
      'apps/loja-integrada product import report pages — GET …/importacoes/[jobId]/itens and the ' +
      "job's actionable count at its end (importacao/job.indexes.test.ts); the collection id also " +
      'covers pedidos/{id}/itens',
  },
  {
    collection: 'prodAmazon',
    scope: 'COLLECTION',
    leitor:
      "apps/web produto Amazon tab — reads one produto's whole partition (#1923); the produto " +
      'delete guard (limit 1) and apps/amazon listings/selecaoManual.ts read one produto too. The ' +
      'twin bounds these reads to the produto; with no key index at all their cost is unmeasured ' +
      '(experiment B, medir-leituras-por-pai.README.md)',
  },
];

function lerCaminhadas(): Caminhada[] {
  const raw = JSON.parse(readFileSync(new URL('../key-walks.json', import.meta.url), 'utf8')) as {
    walks: Caminhada[];
  };
  return raw.walks;
}

function lerIndices(): IndexEntry[] {
  return (
    JSON.parse(
      readFileSync(new URL('../../../firestore.indexes.json', import.meta.url), 'utf8'),
    ) as { indexes: IndexEntry[] }
  ).indexes;
}

/** Every non-test `.ts` source under `src/<script>/`, keyed by script dir. */
function fontesPorScript(): Map<string, string> {
  const out = new Map<string, string>();
  for (const dir of readdirSync(SRC)) {
    const caminho = join(SRC, dir);
    if (!statSync(caminho).isDirectory()) continue;
    const textos = readdirSync(caminho)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .map((f) => readFileSync(join(caminho, f), 'utf8'));
    out.set(dir, textos.join('\n'));
  }
  return out;
}

const chave = (c: { collection: string; scope: string }) => `${c.scope} ${c.collection}`;
const ehSoChave = (i: IndexEntry) => i.fields.length === 1 && i.fields[0]?.fieldPath === '__name__';

/** The key-only indexes `indices` declares for exactly one (collection, scope). */
function indicesDeChave(
  indices: readonly IndexEntry[],
  alvo: { collection: string; scope: string },
): IndexEntry[] {
  return indices.filter(
    (i) =>
      ehSoChave(i) && chave({ collection: i.collectionGroup, scope: i.queryScope }) === chave(alvo),
  );
}

/** What each walked or permanent (collection, scope) must declare, and nothing else. */
const UM_INDICE_DE_CHAVE = [[{ fieldPath: '__name__', order: 'ASCENDING' }]];

describe('migration key walks ↔ key indexes (#1895)', () => {
  const caminhadas = lerCaminhadas();
  const fontes = fontesPorScript();

  it('every script that pages by document key is in key-walks.json', () => {
    const naoListados = [...fontes]
      .filter(([, texto]) => texto.includes('.orderBy(FieldPath.documentId())'))
      .map(([script]) => script)
      .filter((script) => !caminhadas.some((c) => c.script === script));
    expect(
      naoListados,
      'add each collection these scripts walk by key to tools/migrations/key-walks.json, and ' +
        'declare its __name__ ASC index in firestore.indexes.json — on Enterprise a key-ordered ' +
        'page without one scans the whole collection',
    ).toEqual([]);
  });

  it('every key-walks.json row is true about its script', () => {
    for (const c of caminhadas) {
      const texto = fontes.get(c.script);
      expect(texto, `${c.script}: no such script dir under tools/migrations/src`).toBeDefined();
      expect(texto, `${c.script}: still pages by key?`).toContain(
        '.orderBy(FieldPath.documentId())',
      );
      expect(texto, `${c.script}: never names '${c.collection}'`).toContain(`'${c.collection}'`);
      expect(texto, `${c.script}: claims ${c.scope} but never builds that scope`).toContain(
        c.scope === 'COLLECTION_GROUP' ? '.collectionGroup(' : '.collection(',
      );
      if (c.parent !== undefined) {
        expect(c.scope, `${c.script}: a per-parent subcollection walk is COLLECTION scope`).toBe(
          'COLLECTION',
        );
        expect(texto, `${c.script}: never names its parent '${c.parent}'`).toContain(
          `'${c.parent}'`,
        );
      }
    }
  });

  it('every walked (collection, scope) has exactly one __name__ ASC index', () => {
    const indices = lerIndices();
    for (const c of caminhadas) {
      expect(
        indicesDeChave(indices, c).map((i) => i.fields),
        `${chave(c)}: declare { collectionGroup, queryScope, fields: [{ fieldPath: "__name__", ` +
          'order: "ASCENDING" }] } in firestore.indexes.json',
      ).toEqual(UM_INDICE_DE_CHAVE);
    }
  });

  it('every PERMANENTES row has exactly one __name__ ASC index in its scope', () => {
    const indices = lerIndices();
    for (const p of PERMANENTES) {
      expect(
        indicesDeChave(indices, p).map((i) => i.fields),
        `${chave(p)}: a permanent reader with no key index scans on every read — declare ` +
          '{ collectionGroup, queryScope, fields: [{ fieldPath: "__name__", order: "ASCENDING" }] } ' +
          'in firestore.indexes.json',
      ).toEqual(UM_INDICE_DE_CHAVE);
    }
  });

  it('NEAR-MISS: the scope check finds no key index in a list without that scope', () => {
    const chaveAsc = [{ fieldPath: '__name__', order: 'ASCENDING' }];
    const falsos: IndexEntry[] = [
      // The same collection, the OTHER scope.
      { collectionGroup: 'prodAmazon', queryScope: 'COLLECTION_GROUP', fields: chaveAsc },
      // The right scope, but not key-only: `__name__` trails another field.
      {
        collectionGroup: 'prodAmazon',
        queryScope: 'COLLECTION',
        fields: [{ fieldPath: 'sku', order: 'ASCENDING' }, ...chaveAsc],
      },
    ];
    expect(indicesDeChave(falsos, { collection: 'prodAmazon', scope: 'COLLECTION' })).toHaveLength(
      0,
    );
    // ÂNCORA: the same list does answer the scope it declares.
    expect(
      indicesDeChave(falsos, { collection: 'prodAmazon', scope: 'COLLECTION_GROUP' }),
    ).toHaveLength(1);
  });

  it('NEAR-MISS: a key index declared twice is counted twice, so "exactly one" refuses it', () => {
    const chaveAsc = [{ fieldPath: '__name__', order: 'ASCENDING' }];
    const dobrado: IndexEntry[] = [
      { collectionGroup: 'prodAmazon', queryScope: 'COLLECTION', fields: chaveAsc },
      { collectionGroup: 'prodAmazon', queryScope: 'COLLECTION', fields: chaveAsc },
    ];
    expect(indicesDeChave(dobrado, { collection: 'prodAmazon', scope: 'COLLECTION' })).toHaveLength(
      2,
    );
  });

  it('NEAR-MISS: prodAmazon is PERMANENT at COLLECTION scope only; its group key index is not', () => {
    // Today the twin rule also attributes this index, so no other test notices the row gone or
    // moved to group scope. It is what keeps the index once #1896 deletes the group one.
    expect(PERMANENTES.filter((p) => p.collection === 'prodAmazon').map(chave)).toEqual([
      'COLLECTION prodAmazon',
    ]);
  });

  it('every COLLECTION_GROUP key index has a COLLECTION-scope twin', () => {
    const indices = lerIndices().filter(ehSoChave);
    const semGemeo = indices
      .filter((i) => i.queryScope === 'COLLECTION_GROUP')
      .map((i) => i.collectionGroup)
      .filter(
        (c) => !indices.some((i) => i.collectionGroup === c && i.queryScope === 'COLLECTION'),
      );
    expect(
      semGemeo,
      'declare { collectionGroup, queryScope: "COLLECTION", fields: [{ fieldPath: "__name__", ' +
        'order: "ASCENDING" }] } beside each — without it every per-parent read of that ' +
        'subcollection scans the whole group (see the ⚠️ at the top of this file)',
    ).toEqual([]);
  });

  it('every key-only index is a migration walk, a known permanent one or a group twin — nothing unattributed', () => {
    const gemeos = lerIndices()
      .filter((i) => ehSoChave(i) && i.queryScope === 'COLLECTION_GROUP')
      .map((i) => chave({ collection: i.collectionGroup, scope: 'COLLECTION' }));
    const conhecidos = new Set([...caminhadas.map(chave), ...PERMANENTES.map(chave), ...gemeos]);
    const orfaos = lerIndices()
      .filter(ehSoChave)
      .map((i) => chave({ collection: i.collectionGroup, scope: i.queryScope }))
      .filter((k) => !conhecidos.has(k));
    expect(
      orfaos,
      'a key-only index with no listed reader: add its walk to key-walks.json, or its permanent ' +
        'reader to PERMANENTES here — #1896 deletes the migration-only set after the cutover',
    ).toEqual([]);
  });
});
