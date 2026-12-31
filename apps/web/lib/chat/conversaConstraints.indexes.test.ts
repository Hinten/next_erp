import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONVERSA_TABS,
  DEFAULT_ORDEM,
  conversaConstraintSpecs,
  type ConstraintSpec,
  type ConversaQueryInput,
} from './conversaConstraints';

/**
 * Pairs the inbox's hot live queries with `firestore.indexes.json`.
 *
 * Every one of these is an `onSnapshot` listener that re-attaches on each
 * mount, and Firestore Enterprise answers an unindexed query with a silent
 * full scan of `chat`, billed by data scanned — `limit(200)` bounds the rows,
 * not the scan. The `todas` default (`orderBy ultima_modificacao desc`, no
 * filter) had no index for exactly that reason until the 2026-12 read-cost
 * audit, while the builder's own header claimed all three defaults were
 * covered. Nothing else compares the two.
 *
 * Scope: the default ordering of each tab, plus the cliente filter (which only
 * ever runs on `todas`). The non-default orderings and the Canal / etiqueta
 * filters are explicit operator choices and remain unindexed on purpose.
 */

type IndexField = { fieldPath: string; order?: string; arrayConfig?: string };
type IndexEntry = { collectionGroup: string; queryScope?: string; fields: IndexField[] };

const indexes = (
  JSON.parse(readFileSync(resolve('../../firestore.indexes.json'), 'utf8')) as {
    indexes: IndexEntry[];
  }
).indexes;

/** Equality / array-contains fields (any order), then the sort fields in order. A range is
 * on the field it sorts by, so the sort entry covers it. */
function requiredFields(specs: ConstraintSpec[]): { prefix: IndexField[]; sort: IndexField[] } {
  const prefix: IndexField[] = [];
  const sort: IndexField[] = [];
  for (const s of specs) {
    if (s.kind === 'where' && s.op === 'array-contains') {
      prefix.push({ fieldPath: s.field, arrayConfig: 'CONTAINS' });
    } else if (s.kind === 'where' && s.op === '==') {
      prefix.push({ fieldPath: s.field, order: 'ASCENDING' });
    } else if (s.kind === 'orderBy') {
      sort.push({
        fieldPath: s.field,
        order: s.direction === 'desc' ? 'DESCENDING' : 'ASCENDING',
      });
    }
  }
  return { prefix, sort };
}

const sameField = (a: IndexField, b: IndexField) =>
  a.fieldPath === b.fieldPath &&
  (a.order ?? null) === (b.order ?? null) &&
  (a.arrayConfig ?? null) === (b.arrayConfig ?? null);

function isServed(specs: ConstraintSpec[]): boolean {
  const { prefix, sort } = requiredFields(specs);
  return indexes.some((idx) => {
    if (idx.collectionGroup !== 'chat' || (idx.queryScope ?? 'COLLECTION') !== 'COLLECTION') {
      return false;
    }
    const fields = idx.fields.filter((f) => f.fieldPath !== '__name__');
    if (fields.length !== prefix.length + sort.length) return false;
    const head = fields.slice(0, prefix.length);
    const tail = fields.slice(prefix.length);
    return (
      prefix.every((p) => head.some((h) => sameField(h, p))) &&
      sort.every((s, i) => sameField(tail[i]!, s))
    );
  });
}

const HOT: Array<[string, ConversaQueryInput]> = [
  [
    'the alert of the AI queue',
    { tab: 'ia', ordem: DEFAULT_ORDEM.ia, esperaMaisNovaPrimeiro: true },
  ],
  ...CONVERSA_TABS.map((tab): [string, ConversaQueryInput] => [
    `${tab} + ${DEFAULT_ORDEM[tab]}`,
    { tab, ordem: DEFAULT_ORDEM[tab], uid: 'op1' },
  ]),
  [
    'todas + ultima + cliente filter',
    { tab: 'todas', ordem: 'ultima', clienteOuterRef: 'documents/clientes/c1' },
  ],
];

describe('chat inbox live queries — index coverage (Firestore Enterprise)', () => {
  it.each(HOT)('%s is served by a declared index', (_label, input) => {
    expect(isServed(conversaConstraintSpecs(input))).toBe(true);
  });

  it('near-miss: a combination with no declared index is reported as unserved', () => {
    // Canal filter on the default `todas` ordering: the only integracaoOuterRef
    // index sorts by `ultimaModificacaoIntegracao`, so this stays a scan. If an
    // index for it is ever added, move it into HOT instead of deleting this.
    expect(
      isServed(conversaConstraintSpecs({ tab: 'todas', ordem: 'ultima', integracaoId: 'int7' })),
    ).toBe(false);
  });
});
