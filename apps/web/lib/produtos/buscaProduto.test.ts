/**
 * The /produtos smart search box: reading a term as a marketplace id, and
 * resolving any term to the produtos the catalog list should show.
 *
 * The Firestore layer is mocked at the `@delfrance/data` helper boundary (same
 * shape as `resolveChaves.test.ts`), so constraints become inspectable literals
 * and `getDocs` routes on the fake base refs. `parseProdutoMercadoLivreOuterRef`
 * is deliberately NOT mocked — the anchor hop is half of what this module does,
 * and a stubbed parser would make every variation case vacuous.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { getDocMock, getDocsMock, getDocsByIdsMock, lookupMock } = vi.hoisted(() => ({
  getDocMock: vi.fn(),
  getDocsMock: vi.fn(),
  getDocsByIdsMock: vi.fn(),
  lookupMock: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  getDoc: getDocMock,
  getDocs: getDocsMock,
}));

vi.mock('@delfrance/data', () => ({
  buildQuery: (base: unknown, constraints: unknown[]) => ({ base, constraints }),
  groupQuery: (_db: unknown, groupId: string) => ({ kind: 'group', groupId }),
  whereEqual: (field: string, value: unknown) => ({ kind: 'eq', field, value }),
  whereOp: (field: string, op: string, value: unknown) => ({ kind: 'op', field, op, value }),
  limit: (n: number) => ({ kind: 'limit', n }),
}));

vi.mock('@/lib/data/produtoCollection', () => ({
  produtoCollection: {
    converter: {},
    ref: () => ({ kind: 'produtos' }),
    docRef: (_db: unknown, _ctx: unknown, id: string) => ({ kind: 'produtoDoc', id }),
  },
}));
vi.mock('@/lib/data/produtoMercadoLivreLinkCollection', () => ({
  produtoMercadoLivreLinkCollection: { converter: {} },
}));
vi.mock('@/lib/data/variacaoMercadoLivreLinkCollection', () => ({
  variacaoMercadoLivreLinkCollection: { converter: {} },
}));
vi.mock('@/lib/data/produtoShopeeLinkCollection', () => ({
  produtoShopeeLinkCollection: { converter: {} },
}));
vi.mock('@/lib/data/produtoMarketplaceSubcollections', () => ({
  prodAmazonCollection: { converter: {} },
}));
vi.mock('@/lib/data/getDocsByIds', () => ({ getDocsByIds: getDocsByIdsMock }));
// The `in` lookups run as one-shot pipelines (a Listen `in` full-scans on
// Enterprise); the helper has its own test, so here it is a routed stub.
vi.mock('@/lib/data/lookupByValue', () => ({ lookupByValue: lookupMock }));

import { FirebaseError } from 'firebase/app';
import type { Firestore } from 'firebase/firestore';
import type { LookupSpec } from '@/lib/data/lookupByValue';
import {
  MAX_PRODUTOS_BUSCA,
  limparTermoBusca,
  parseDocumentIdTerm,
  parseMarketplaceIdTerm,
  parseAsinTerm,
  etapasBuscaProduto,
  filtroSkuProduto,
  consultarVinculos,
  resolverEtapaProduto,
} from './buscaProduto';

const db = {} as Firestore;

interface FakeQuery {
  base: { kind: string; groupId?: string };
  constraints: Array<{ kind: string; field?: string; op?: string; value?: unknown; n?: number }>;
}

/** The six queries this module can issue, named by what they look up. */
type Alvo =
  | 'produtoGtin'
  | 'pmlUser'
  | 'varUser'
  | 'produtoSku'
  | 'pmlSku'
  | 'pmlId'
  | 'varSku'
  | 'varItemId'
  | 'varNumericId'
  | 'shopeeItemId'
  | 'amazonAsin';

function alvoDe(q: FakeQuery): Alvo {
  const field = q.constraints.find((c) => c.kind === 'eq' || c.kind === 'op')?.field;
  if (q.base.kind === 'produtos') return field === 'gtin' ? 'produtoGtin' : 'produtoSku';
  if (field === 'userProductId')
    return q.base.groupId === 'produtoMercadoLivre' ? 'pmlUser' : 'varUser';
  if (q.base.groupId === 'produtoMercadoLivre') return field === 'sku' ? 'pmlSku' : 'pmlId';
  if (field === 'sku') return 'varSku';
  if (field === 'itemId') return 'varItemId';
  return 'varNumericId';
}

/** Which target a pipeline lookup reads — the listing-id lookups go this way. */
function alvoDaBusca(spec: LookupSpec): Alvo {
  if (!('group' in spec.source)) throw new Error('item ids are looked up by collection group');
  const alvos: Record<string, Alvo> = {
    produtoMercadoLivre: 'pmlId',
    variacaoMercadoLivre: 'varItemId',
    prodshopee: 'shopeeItemId',
    prodAmazon: 'amazonAsin',
  };
  const alvo = alvos[spec.source.group];
  if (!alvo) throw new Error(`unexpected collection group ${spec.source.group}`);
  return alvo;
}

/** The two doc shapes the module reads: a parent id, or the doc's own id. */
interface FakeDoc {
  id?: string;
  data: () => Record<string, unknown>;
  ref: { parent: { parent: { id: string } | null } };
}

/** A collection-group doc: what matters is its PARENT document's id. */
function linkDoc(parentId: string, data: Record<string, unknown> = {}): FakeDoc {
  return { data: () => data, ref: { parent: { parent: { id: parentId } } } };
}
/** A `produtos` doc, which is addressed by its own id. */
function produtoDoc(id: string, data: Record<string, unknown> = {}): FakeDoc {
  return { id, data: () => data, ref: { parent: { parent: null } } };
}

/** Route `getDocs` and the pipeline lookups per target; anything unnamed comes back empty. */
function routeDocs(map: Partial<Record<Alvo, FakeDoc[]>>) {
  getDocsMock.mockImplementation((q: FakeQuery) => Promise.resolve({ docs: map[alvoDe(q)] ?? [] }));
  lookupMock.mockImplementation((_db: unknown, spec: LookupSpec) =>
    Promise.resolve(
      (map[alvoDaBusca(spec)] ?? []).map((d) => ({ id: d.id ?? '', ref: d.ref, data: d.data() })),
    ),
  );
}

/** Every target queried, Listen or pipeline, in the order the module issued them. */
function alvosConsultados(): Alvo[] {
  const listen = getDocsMock.mock.calls.map(
    (c, i) => [getDocsMock.mock.invocationCallOrder[i]!, alvoDe(c[0] as FakeQuery)] as const,
  );
  const pipeline = lookupMock.mock.calls.map(
    (c, i) => [lookupMock.mock.invocationCallOrder[i]!, alvoDaBusca(c[1] as LookupSpec)] as const,
  );
  return [...listen, ...pipeline].sort((a, b) => a[0] - b[0]).map(([, alvo]) => alvo);
}

/** The pipeline lookups issued, by target. */
function buscasPipeline(): Array<{ alvo: Alvo; spec: LookupSpec }> {
  return lookupMock.mock.calls.map((c) => ({
    alvo: alvoDaBusca(c[1] as LookupSpec),
    spec: c[1] as LookupSpec,
  }));
}

const outerRef = (anchorId: string) => `documents/produtos/${anchorId}/produtoMercadoLivre/link-1`;

/**
 * Route the document-id point read.
 *
 * ⚠️ A `beforeEach` default, not a per-test opt-in. EVERY whitespace-free term
 * now probes the document id, so a bare `mockReset` would leave `getDoc`
 * returning `undefined` and `.then` on it would crash tests that have nothing
 * to do with this branch.
 */
function routeDoc(doc?: FakeDoc) {
  getDocMock.mockResolvedValue(
    doc ? { exists: () => true, id: doc.id, data: doc.data } : { exists: () => false },
  );
}

/** The doc ref the probe was built from, or undefined if it never ran. */
function idProbado(): string | undefined {
  return (getDocMock.mock.calls[0]?.[0] as { id: string } | undefined)?.id;
}

beforeEach(() => {
  routeDoc();
  lookupMock.mockResolvedValue([]);
});

afterEach(() => {
  getDocMock.mockReset();
  getDocsMock.mockReset();
  getDocsByIdsMock.mockReset();
  lookupMock.mockReset();
});

/**
 * Pasted terms that LOOK like `MLB1940716232` on screen. Measured on production
 * (2026-12-16): before the fix every one of these walked the six-stage cascade
 * and ended in "Nenhum resultado." after 9–11 s, while the clean id resolved in
 * ~2 s. Escapes, never the literal characters — an invisible character in the
 * source is exactly the bug being pinned.
 */
const COLADOS_DO_MESMO_ANUNCIO = [
  ['zero-width space before', '​MLB1940716232'],
  ['left-to-right mark after', 'MLB1940716232‎'],
  ['BOM before', '﻿MLB1940716232'],
  ['soft hyphen inside the prefix', 'ML­B1940716232'],
  ['leading #', '#MLB1940716232'],
  ['space instead of hyphen', 'MLB 1940716232'],
  ['hyphen between spaces', 'MLB - 1940716232'],
  ['lower case with a space', 'mlb 1940716232'],
  ['no-break spaces around', ' MLB1940716232 '],
] as const;

describe('limparTermoBusca', () => {
  it.each([
    ['​MLB1940716232', 'MLB1940716232'],
    ['MLB1940716232‎', 'MLB1940716232'],
    ['﻿ SKU-X ', 'SKU-X'],
    ['Cami­seta', 'Camiseta'],
    ['⁠abc‍', 'abc'],
  ])('drops format characters and trims: %j → %j', (term, esperado) => {
    expect(limparTermoBusca(term)).toBe(esperado);
  });

  it('is idempotent', () => {
    for (const [, term] of COLADOS_DO_MESMO_ANUNCIO) {
      const uma = limparTermoBusca(term);
      expect(limparTermoBusca(uma)).toBe(uma);
    }
  });

  // ⛔ Near-misses: the fold must stop here. A legacy nome stored with a double
  // space has to keep prefix-matching the term pasted from it, and a tab is a
  // word break — dropping it would glue two words into one.
  it.each([
    ['Camiseta  Azul', 'Camiseta  Azul'],
    ['Camiseta\tAzul', 'Camiseta\tAzul'],
    ['00042', '00042'],
    ['aBc-12', 'aBc-12'],
    ['#SKU-1', '#SKU-1'],
  ])('keeps %j as %j — case, zeros, inner spacing and # are not its business', (term, esperado) => {
    expect(limparTermoBusca(term)).toBe(esperado);
  });
});

describe('parseMarketplaceIdTerm', () => {
  it.each(COLADOS_DO_MESMO_ANUNCIO)(
    'reads a pasted id (%s) as the listing it names',
    (_caso, term) => {
      expect(parseMarketplaceIdTerm(term)).toEqual({
        candidates: ['MLB1940716232'],
        variationId: null,
        numeroItem: null,
        bareNumber: false,
      });
    },
  );

  it.each([
    // Under the digit floor even once the separator is allowed.
    ['MLB 1234'],
    ['#MLB-1234'],
    // ⚠️ Long enough to clear MIN_DIGITOS_ID, so ONLY the site-code list can
    // reject them — otherwise the floor would hide a too-wide prefix.
    ['MOD 12345'],
    ['ABC 12345'],
    ['#MAX 123456'],
    // Anchored to the whole term: a nome that CONTAINS an id stays a nome.
    ['Camiseta MLB 12345'],
    ['MLB 12345 Camiseta'],
    // One separator between prefix and digits, not two groups of digits.
    ['MLB 123 45678'],
  ])('rejects %j — the separator allowance does not widen what counts as an id', (term) => {
    expect(parseMarketplaceIdTerm(term)).toBeNull();
  });

  it('reads a #-prefixed bare number as a bare number, so its miss still falls through', () => {
    expect(parseMarketplaceIdTerm('#1940716232')).toEqual({
      candidates: ['MLB1940716232', 'MLU1940716232'],
      variationId: 1940716232,
      numeroItem: 1940716232,
      bareNumber: true,
    });
    expect(parseMarketplaceIdTerm('#1234')).toBeNull();
  });

  it.each([
    ['MLB1234567890', 'MLB1234567890'],
    ['MLB-1234567890', 'MLB1234567890'],
    ['mlb-1234567890', 'MLB1234567890'],
    ['  MLB-1234567890  ', 'MLB1234567890'],
    ['MLU-999888', 'MLU999888'],
    ['MLA123456789', 'MLA123456789'],
  ])('normalises %s to %s', (term, expected) => {
    expect(parseMarketplaceIdTerm(term)).toEqual({
      candidates: [expected],
      variationId: null,
      numeroItem: null,
      bareNumber: false,
    });
  });

  it.each([
    ['MOD-12'],
    ['MOD12'],
    ['MAX-3'],
    ['MIN-4'],
    ['MED-10'],
    // ⚠️ The discriminating pair: long enough to clear MIN_DIGITOS_ID, so ONLY
    // the site-code list can reject them. Without these the list is untested —
    // the digit floor alone kills every short case above.
    ['MOD-12345'],
    ['MAX123456'],
  ])('rejects %j — an ordinary catalog term, not a site code', (term) => {
    // These are why the prefix is matched against the real ML site-code list
    // rather than `M` + two letters. Claiming one is not a wasted query: it
    // used to make the miss FINAL, hiding a produto whose name was being typed.
    expect(parseMarketplaceIdTerm(term)).toBeNull();
  });

  it.each([['MLB-123'], ['MLB1234'], ['MLU-9']])(
    'rejects %j — a real site code, but too few digits for an item id',
    (term) => {
      expect(parseMarketplaceIdTerm(term)).toBeNull();
    },
  );

  it('prefixes a bare number for every configured site AND keeps it as a variation id', () => {
    expect(parseMarketplaceIdTerm('123456789')).toEqual({
      candidates: ['MLB123456789', 'MLU123456789'],
      variationId: 123456789,
      numeroItem: 123456789,
      bareNumber: true,
    });
  });

  it('drops the variation id past the safe-integer boundary but keeps the candidates', () => {
    const grande = '9007199254740993'; // 2^53 + 1 — Number() rounds this silently
    expect(parseMarketplaceIdTerm(grande)).toEqual({
      candidates: [`MLB${grande}`, `MLU${grande}`],
      variationId: null,
      numeroItem: null,
      bareNumber: true,
    });
  });

  it.each([
    ['camiseta preta'],
    ['CAM-PRETA-M'],
    ['AB-1234'], // an SKU shaped like an id, but too short to be a site code
    ['ABC-1234'], // the discriminating case: site-code SHAPED, but no leading `M`
    ['XPT123456'],
    ['1234'], // too short to be an item id
    [''],
    ['   '],
    ['MLB'], // prefix with no digits
  ])('rejects %j', (term) => {
    expect(parseMarketplaceIdTerm(term)).toBeNull();
  });
});

/**
 * The four id shapes this catalog actually carries. Not decoration — a tidy
 * `^[A-Za-z0-9]{20}$` guard passes the first and silently refuses the other
 * three, which are the IMPORTED produtos an operator is most likely chasing.
 */
const AUTO_ID = '7u13Z9TlQGgsg8N9Jfk2';
const HEX_ID = '3f9731b6f257482a1956a11ffc028fbc288b7d05dc736174f90fcb9951dba8d6';
const ML_ID = 'XMLB0000000000000001000000000000000003921756196207441vMLBMLB5125183715';
const FIXTURE_ID = 'dev-camiseta-pai';

describe('parseDocumentIdTerm', () => {
  it.each([AUTO_ID, HEX_ID, ML_ID, FIXTURE_ID])('reads %s as a bare document id', (id) => {
    expect(parseDocumentIdTerm(id)).toEqual({ id, fromPath: false });
  });

  it.each([
    [`/produtos/${AUTO_ID}`, AUTO_ID],
    [`/produtos/${AUTO_ID}/`, AUTO_ID],
    [`produtos/${HEX_ID}`, HEX_ID],
    [`documents/produtos/${ML_ID}`, ML_ID],
    [`https://erp.example.com/produtos/${AUTO_ID}`, AUTO_ID],
    [`https://erp.example.com/produtos/${AUTO_ID}/editar?aba=precos#topo`, AUTO_ID],
  ])('reads the id out of the path %s', (termo, esperado) => {
    expect(parseDocumentIdTerm(termo)).toEqual({ id: esperado, fromPath: true });
  });

  // ⚠️ The near-miss that a "last segment" rule gets wrong, and it is the URL
  // every row on this screen links to. `idFromRef`/`parseRef` both return
  // `editar` here — a term that parses cleanly and matches nothing, which
  // reads exactly like "that produto does not exist".
  it('takes the segment AFTER produtos, never the last one — the last is the route', () => {
    expect(parseDocumentIdTerm(`/produtos/${AUTO_ID}/editar`)?.id).toBe(AUTO_ID);
    expect(parseDocumentIdTerm(`/produtos/${AUTO_ID}/editar`)?.id).not.toBe('editar');
  });

  it.each(['camiseta preta', '  duas palavras  ', 'a	b'])(
    'refuses %j — whitespace, so a multi-word name search pays for no read',
    (termo) => {
      expect(parseDocumentIdTerm(termo)).toBeNull();
    },
  );

  it.each([
    'clientes/abc',
    'documents/pedidos/p1',
    '/produtos',
    '/produtos/',
    'https://erp.example.com/',
    'https://www.mercadolivre.com.br/p/MLB123',
  ])('refuses %j — a path naming no produtos document', (termo) => {
    expect(parseDocumentIdTerm(termo)).toBeNull();
  });

  // ⚠️ None of these makes `doc()` throw — verified against the installed
  // client SDK, which only counts path segments. The BACKEND refuses them, so
  // without this the read itself rejects and the search box shows an error.
  it.each(['.', '..', '__proto__', '__name__'])(
    'refuses %j — an id the Firestore backend rejects, so the read never does',
    (termo) => {
      expect(parseDocumentIdTerm(termo)).toBeNull();
    },
  );

  it('refuses a term past the 1500-character id limit rather than paying for a rejected read', () => {
    expect(parseDocumentIdTerm('x'.repeat(1500))).not.toBeNull();
    expect(parseDocumentIdTerm('x'.repeat(1501))).toBeNull();
  });

  it('refuses an empty term', () => {
    expect(parseDocumentIdTerm('')).toBeNull();
    expect(parseDocumentIdTerm('   ')).toBeNull();
  });

  // ⚠️ Unlike the marketplace branch, which upper-cases the site prefix.
  // Document ids are case-sensitive, so folding one here would look up a
  // document that does not exist.
  it('keeps the id exactly as typed — document ids are case-sensitive', () => {
    expect(parseDocumentIdTerm('Dev-Camiseta-PAI')?.id).toBe('Dev-Camiseta-PAI');
  });

  // ⚠️ A route deny-list was considered and rejected: it drifts as routes are
  // added, and it would refuse a produto whose id genuinely IS `novo`. The cost
  // of allowing it is one point read that misses.
  it('accepts /produtos/novo, because a produto whose id is "novo" must stay findable', () => {
    expect(parseDocumentIdTerm('/produtos/novo')).toEqual({ id: 'novo', fromPath: true });
  });
});

describe('etapasBuscaProduto', () => {
  it.each([
    ['Camiseta azul', 'prefixo'],
    ['CAMISETA', 'prefixo'],
    ['10000 Lumens', 'prefixo'],
    ['CAM-123', 'codigo'],
    ['abc_42', 'codigo'],
    ['123456', 'codigo'],
    ['00012345', 'codigo'],
    ['abc42', 'codigo'],
    ['123456789012345678901', 'codigo'],
    [AUTO_ID, 'documento'],
    ['a'.repeat(64), 'documento'],
    ['MLB-1234567890', 'anuncio'],
    ['MLBU1234567890', 'anuncio'],
    ['mlbu-1234567890', 'anuncio'],
    ['/produtos/abc/editar', 'documento'],
  ])('routes %s to %s first', (term, step) => expect(etapasBuscaProduto(term)[0]).toBe(step));
  it('keeps ambiguous legacy shapes searchable without widening explicit ids', () => {
    expect(etapasBuscaProduto('camiseta')).toEqual([
      'prefixo',
      'codigo',
      'documento',
      'links',
      'texto',
      'trecho',
    ]);
    expect(etapasBuscaProduto('10000')).toEqual([
      'codigo',
      'documento',
      'links',
      'prefixo',
      'texto',
      'trecho',
    ]);
    expect(etapasBuscaProduto('MLBU-12345')).toEqual(['anuncio']);
    expect(etapasBuscaProduto('MLBU-1234')).not.toContain('anuncio');
    expect(etapasBuscaProduto('/produtos/abc')).toEqual(['documento']);
    expect(etapasBuscaProduto(' ')).toEqual([]);
  });
  // The production failure: each of these walked all six stages to an empty
  // table. One indexed stage is the whole fix — for the catalog AND the pickers.
  it.each(COLADOS_DO_MESMO_ANUNCIO)(
    'routes a pasted id (%s) straight to the listing lookup',
    (_caso, term) => {
      expect(etapasBuscaProduto(term)).toEqual(['anuncio']);
      expect(etapasBuscaProduto(term, 'seletor')).toEqual(['anuncio']);
    },
  );
  it('treats an invisible-only term as empty, not as a search for nothing', () => {
    expect(etapasBuscaProduto('​‎')).toEqual([]);
  });
  it('plans an invisible-prefixed code exactly like the clean one', () => {
    expect(etapasBuscaProduto('​CAM-123')).toEqual(etapasBuscaProduto('CAM-123'));
    expect(etapasBuscaProduto('​' + AUTO_ID)).toEqual(etapasBuscaProduto(AUTO_ID));
  });
  it('cleans the smart SKU filter value too', () => {
    expect(filtroSkuProduto('​aBc-12')).toEqual({ op: 'eq', value: 'aBc-12' });
  });
  it('keeps smart SKU filters idempotent, case-sensitive and zero-padded', () => {
    expect(filtroSkuProduto(' abc ')).toEqual({
      op: 'between',
      value: 'abc',
      valueTo: 'abc\uf8ff',
    });
    for (const value of ['00042', 'aBc-12']) {
      const filter = filtroSkuProduto(value);
      expect(filter).toEqual({ op: 'eq', value });
      expect(filtroSkuProduto(filter.value)).toEqual(filter);
    }
  });
});

describe('resolverEtapaProduto', () => {
  it.each(['MLBU1234567890', 'mlbu-1234567890'])(
    'looks up %s on both userProductId fields only',
    async (term) => {
      routeDocs({
        pmlUser: [linkDoc('p')],
        varUser: [linkDoc('child', { produtoMercadoLivreOuterRef: outerRef('parent') })],
      });
      expect((await resolverEtapaProduto(db, term, 'anuncio')).ids).toEqual(['p', 'parent']);
      expect(alvosConsultados()).toEqual(['pmlUser', 'varUser']);
      for (const [q] of getDocsMock.mock.calls)
        expect(q.constraints[0]).toEqual({
          kind: 'eq',
          field: 'userProductId',
          value: 'MLBU1234567890',
        });
    },
  );
  it.each([7, 8, 12, 13, 14, 15])('queries GTIN only for 8–14 digits (%i)', async (length) => {
    const value = '0'.repeat(length);
    routeDocs({
      produtoSku: [produtoDoc('p')],
      produtoGtin: [produtoDoc('child', { paiId: 'p' })],
    });
    expect((await resolverEtapaProduto(db, value, 'codigo')).ids).toEqual(['p']);
    expect(alvosConsultados()).toEqual(
      length >= 8 && length <= 14 ? ['produtoGtin', 'produtoSku'] : ['produtoSku'],
    );
    for (const [q] of getDocsMock.mock.calls) expect(q.constraints[0].value).toBe(value);
  });
  it('includes numeric variation ids for bare numbers only', async () => {
    routeDocs({});
    await resolverEtapaProduto(db, '123456789', 'links');
    expect(alvosConsultados()).toContain('varNumericId');
  });

  it('sends the normalised candidates, not the term as typed', async () => {
    routeDocs({});
    await resolverEtapaProduto(db, 'MLB-1234567890', 'anuncio');
    expect(buscasPipeline().find((b) => b.alvo === 'pmlId')!.spec).toEqual({
      source: { group: 'produtoMercadoLivre', handle: expect.anything() },
      where: { field: 'id', op: 'in', value: ['MLB1234567890'] },
      limit: MAX_PRODUTOS_BUSCA + 1,
    });
  });

  // A Listen `in` walks the whole collection group on Enterprise whatever index
  // exists — 30k read units here — so no `in` may reach `getDocs`.
  it('runs every item-id `in` as a pipeline and keeps the `==` lookups on getDocs', async () => {
    routeDocs({});
    await resolverEtapaProduto(db, '123456789', 'links');
    expect(buscasPipeline().map((b) => [b.alvo, b.spec.where.field, b.spec.where.op])).toEqual([
      ['pmlId', 'id', 'in'],
      ['varItemId', 'itemId', 'in'],
      ['shopeeItemId', 'item_id', '=='],
    ]);
    for (const [q] of getDocsMock.mock.calls)
      expect((q as FakeQuery).constraints.some((c) => c.op === 'in')).toBe(false);
    expect(alvosConsultados()).toEqual([
      'pmlSku',
      'varSku',
      'pmlId',
      'varItemId',
      'varNumericId',
      'shopeeItemId',
    ]);
  });

  it('looks a pasted id up by its clean candidate on both listing fields', async () => {
    routeDocs({ pmlId: [linkDoc('prod-a')] });
    await expect(resolverEtapaProduto(db, '​#MLB 1940716232', 'anuncio')).resolves.toEqual({
      ids: ['prod-a'],
      truncated: false,
    });
    expect(alvosConsultados()).toEqual(['pmlId', 'varItemId']);
    for (const { spec } of buscasPipeline())
      expect(spec.where).toMatchObject({ op: 'in', value: ['MLB1940716232'] });
  });

  // An invisible character left in the equality would miss a SKU that looks
  // identical on screen — fixing only the stage choice is not enough.
  it('compares a SKU without the invisible characters it was pasted with', async () => {
    routeDocs({ produtoSku: [produtoDoc('p')] });
    expect((await resolverEtapaProduto(db, '​SKU-X‎', 'codigo')).ids).toEqual(['p']);
    expect((getDocsMock.mock.calls[0]![0] as FakeQuery).constraints[0]).toEqual({
      kind: 'eq',
      field: 'sku',
      value: 'SKU-X',
    });

    getDocsMock.mockClear();
    routeDocs({ pmlSku: [linkDoc('q')] });
    expect((await resolverEtapaProduto(db, '﻿SKU-Y', 'links')).ids).toEqual(['q']);
    for (const [q] of getDocsMock.mock.calls)
      expect((q as FakeQuery).constraints[0]).toMatchObject({ value: 'SKU-Y' });
  });

  it('resolves an anchor link hit to its parent produto', async () => {
    routeDocs({ pmlId: [linkDoc('prod-a')] });
    await expect(resolverEtapaProduto(db, 'MLB1234567890', 'anuncio')).resolves.toEqual({
      ids: ['prod-a'],
      truncated: false,
    });
  });

  it('resolves a User-Products member id to the family ANCHOR, not the variation child', async () => {
    // The doc lives under the CHILD; its outer ref names the anchor. Returning
    // `filho-1` would hand the list an id its `paiId == null` filter drops.
    routeDocs({
      varItemId: [linkDoc('filho-1', { produtoMercadoLivreOuterRef: outerRef('anchor-1') })],
    });
    await expect(resolverEtapaProduto(db, 'MLB1234567890', 'anuncio')).resolves.toEqual({
      ids: ['anchor-1'],
      truncated: false,
    });
  });

  it('falls back to a paiId read when a variation link carries no usable outer ref', async () => {
    routeDocs({ varSku: [linkDoc('filho-2', { produtoMercadoLivreOuterRef: null })] });
    getDocsByIdsMock.mockResolvedValue(new Map([['filho-2', { paiId: 'anchor-2' }]]));

    await expect(resolverEtapaProduto(db, 'SKU-X', 'links')).resolves.toEqual({
      ids: ['anchor-2'],
      truncated: false,
    });
    expect(getDocsByIdsMock).toHaveBeenCalledWith(db, expect.anything(), ['filho-2']);
  });

  it('maps a produto matched by its own SKU to its parent when it is a variation child', async () => {
    routeDocs({
      produtoSku: [produtoDoc('filho-3', { paiId: 'anchor-3' }), produtoDoc('pai-4', {})],
    });
    const res = await resolverEtapaProduto(db, 'SKU-Y', 'codigo');
    expect(res?.ids).toEqual(['anchor-3', 'pai-4']);
  });

  it('reports a SITE-PREFIXED term that matched nothing as HANDLED, skipping the nome search', async () => {
    routeDocs({});
    await expect(resolverEtapaProduto(db, 'MLB1234567890', 'anuncio')).resolves.toEqual({
      ids: [],
      truncated: false,
    });
  });

  it('dedupes BEFORE capping, so duplicates neither displace matches nor fake a truncation', async () => {
    // Cap-then-dedupe would slice ['a','a'] off the front, lose 'b' entirely,
    // and then report truncated — wrong result AND wrong warning.
    routeDocs({ pmlSku: [linkDoc('a'), linkDoc('a'), linkDoc('b')] });
    await expect(resolverEtapaProduto(db, 'SKU-DUP', 'links', 2)).resolves.toEqual({
      ids: ['a', 'b'],
      truncated: false,
    });
  });

  it('caps the result and says so', async () => {
    const demais = Array.from({ length: MAX_PRODUTOS_BUSCA + 1 }, (_, i) => linkDoc(`p-${i}`));
    routeDocs({ pmlSku: demais });
    const res = await resolverEtapaProduto(db, 'SKU-COMPARTILHADO', 'links');
    expect(res?.ids).toHaveLength(MAX_PRODUTOS_BUSCA);
    expect(res?.truncated).toBe(true);
  });

  it('resolves a produto by its own document id, so a pasted id finds its row', async () => {
    routeDocs({});
    routeDoc(produtoDoc(AUTO_ID));
    await expect(resolverEtapaProduto(db, AUTO_ID, 'documento')).resolves.toEqual({
      ids: [AUTO_ID],
      truncated: false,
    });
  });

  // ⚠️ The list filters `paiId == null`. Returning the CHILD id hands it an id
  // it silently drops — indistinguishable, on screen, from "does not exist".
  it("maps a variation child's document id to its family ANCHOR, so the row is not dropped", async () => {
    routeDocs({});
    routeDoc(produtoDoc('filho-1', { paiId: 'pai-1' }));
    await expect(resolverEtapaProduto(db, 'filho-1', 'documento')).resolves.toEqual({
      ids: ['pai-1'],
      truncated: false,
    });
  });

  // `consultarProduto` hands the RAW term to `parseDocumentIdTerm`, so the
  // probe is only clean if the parser cleans — a caller-side clean is not enough.
  it('probes the clean document id when the id was pasted with invisible characters', async () => {
    routeDocs({});
    routeDoc(produtoDoc(AUTO_ID));
    expect(parseDocumentIdTerm(`​${AUTO_ID}‎`)).toEqual({ id: AUTO_ID, fromPath: false });
    await expect(resolverEtapaProduto(db, `﻿${AUTO_ID}`, 'documento')).resolves.toEqual({
      ids: [AUTO_ID],
      truncated: false,
    });
    expect(idProbado()).toBe(AUTO_ID);
  });

  it('reads the id out of a pasted /produtos/<id>/editar URL, the one every row links to', async () => {
    routeDocs({});
    routeDoc(produtoDoc(AUTO_ID));
    await expect(
      resolverEtapaProduto(
        db,
        `https://erp.example.com/produtos/${AUTO_ID}/editar?aba=fotos`,
        'documento',
      ),
    ).resolves.toEqual({ ids: [AUTO_ID], truncated: false });
    expect(idProbado()).toBe(AUTO_ID);
  });

  it('reports a PATH-shaped miss as HANDLED, so a pasted URL never falls through to the nome search', async () => {
    routeDocs({});
    await expect(resolverEtapaProduto(db, `/produtos/${AUTO_ID}`, 'documento')).resolves.toEqual({
      ids: [],
      truncated: false,
    });
  });

  it('falls through on speculative offline misses only', async () => {
    getDocMock.mockRejectedValue(new FirebaseError('unavailable', 'offline'));
    expect((await resolverEtapaProduto(db, 'algum', 'documento')).ids).toEqual([]);
    await expect(resolverEtapaProduto(db, '/produtos/algum', 'documento')).rejects.toThrow(
      'offline',
    );
    getDocMock.mockRejectedValue(new FirebaseError('permission-denied', 'denied'));
    await expect(resolverEtapaProduto(db, 'algum', 'documento')).rejects.toThrow('denied');
  });

  // ⚠️⚠️ Pins the catch's SCOPE, not just that it applies. The catch sits on
  // the READ; chained after the `.then` it would swallow the anchor hop too, so
  // a bug in there would read as "produto not found" rather than surfacing.
  // Inert today — `parseSoftRead` logs instead of throwing — which is exactly
  // why only a test can keep the code and its comment from drifting apart.
  it('does NOT swallow an error thrown by the anchor hop — only the read is caught', async () => {
    routeDocs({});
    getDocMock.mockResolvedValue({
      exists: () => true,
      id: 'algum',
      data: () => {
        throw new Error('converter blew up');
      },
    });
    await expect(resolverEtapaProduto(db, 'algum', 'documento')).rejects.toThrow(
      'converter blew up',
    );
  });
});

describe('parseAsinTerm', () => {
  it.each([
    ['B0CXYZ1234', 'B0CXYZ1234'],
    ['b0cxyz1234', 'B0CXYZ1234'],
    ['#B0CXYZ1234', 'B0CXYZ1234'],
    ['\u200bB0CXYZ1234 ', 'B0CXYZ1234'],
  ])('reads %j as the ASIN %s', (term, asin) => {
    expect(parseAsinTerm(term)).toBe(asin);
  });

  // ⛔ Near-misses: one character short or long, the wrong prefix, an ASIN
  // inside a nome, and a pure number (a SKU / GTIN / Shopee id, never an ASIN).
  it.each([
    ['B0CXYZ123'],
    ['B0CXYZ12345'],
    ['B1CXYZ1234'],
    ['Camiseta B0CXYZ1234'],
    ['B0CXYZ-1234'],
    ['0123456789'],
    [''],
  ])('rejects %j', (term) => {
    expect(parseAsinTerm(term)).toBeNull();
  });
});

describe('Shopee and Amazon listing ids', () => {
  it('finds the anchor owning a Shopee listing, looking item_id up as a NUMBER', async () => {
    routeDocs({ shopeeItemId: [linkDoc('anchor-shopee')] });
    await expect(resolverEtapaProduto(db, '13267515578', 'links')).resolves.toEqual({
      ids: ['anchor-shopee'],
      truncated: false,
    });
    const busca = buscasPipeline().find((b) => b.alvo === 'shopeeItemId')!;
    // The string '13267515578' would match no stored (numeric) item_id.
    expect(busca.spec).toEqual({
      source: { group: 'prodshopee', handle: expect.anything() },
      where: { field: 'item_id', op: '==', value: 13267515578 },
      limit: MAX_PRODUTOS_BUSCA + 1,
    });
  });

  it.each(['MLB13267515578', 'MLBU13267515578', 'SKU-X', '1234'])(
    'issues no Shopee lookup for %j',
    async (term) => {
      routeDocs({});
      await resolverEtapaProduto(db, term, term.startsWith('MLB') ? 'anuncio' : 'links');
      expect(alvosConsultados()).not.toContain('shopeeItemId');
    },
  );

  it('maps an ASIN on a variation child to its anchor for the catalog', async () => {
    routeDocs({ amazonAsin: [linkDoc('filho-amz')] });
    getDocsByIdsMock.mockResolvedValue(new Map([['filho-amz', { paiId: 'anchor-amz' }]]));
    await expect(resolverEtapaProduto(db, 'b0cxyz1234', 'links')).resolves.toEqual({
      ids: ['anchor-amz'],
      truncated: false,
    });
    expect(buscasPipeline().find((b) => b.alvo === 'amazonAsin')!.spec.where).toEqual({
      field: 'asin',
      op: '==',
      value: 'B0CXYZ1234',
    });
    expect(getDocsByIdsMock).toHaveBeenCalledWith(db, expect.anything(), ['filho-amz']);
  });

  it('keeps an ASIN on a standalone produto as that produto', async () => {
    routeDocs({ amazonAsin: [linkDoc('solto')] });
    getDocsByIdsMock.mockResolvedValue(new Map([['solto', { paiId: null }]]));
    expect((await resolverEtapaProduto(db, 'B0CXYZ1234', 'links')).ids).toEqual(['solto']);
  });

  it('hands a picker the child itself, with no paiId read', async () => {
    routeDocs({ amazonAsin: [linkDoc('filho-amz')] });
    await expect(consultarVinculos(db, 'B0CXYZ1234', 'links', 10, false)).resolves.toEqual([
      'filho-amz',
    ]);
    expect(getDocsByIdsMock).not.toHaveBeenCalled();
  });

  it.each(['SKU-X', '13267515578', 'MLB1234567890'])(
    'issues no Amazon lookup for %j',
    async (term) => {
      routeDocs({});
      await resolverEtapaProduto(db, term, term.startsWith('MLB') ? 'anuncio' : 'links');
      expect(alvosConsultados()).not.toContain('amazonAsin');
    },
  );
});
