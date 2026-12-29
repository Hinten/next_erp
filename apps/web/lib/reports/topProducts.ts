import { FirebaseError } from 'firebase/app';
import { getDoc, type Firestore } from 'firebase/firestore';
import { documentId, execute, field, type Expression } from 'firebase/firestore/pipelines';
import {
  buildSalesOrdersPipeline as sharedOrdersPipeline,
  buildTopProductsPipeline as sharedTopProductsPipeline,
  fotoSchema,
  fotosForVariacao,
  isTopProductsRow,
  isTopProductsVariation,
  loadTopProducts,
  naoDocId,
  readInBatches,
  ARQUIVOS_COLLECTION,
  arquivoIdDaRefDeMidia,
  toOuterRef,
  toOuterRefOrNull,
  type Foto,
  type OrderReportFilters,
  type TopProductsReport,
  type TopProductsRow,
  type TopProductsVariation,
} from '@delfrance/schemas';
import { arquivoCollection } from '@delfrance/storage';
import { coverArquivoIds } from '@/lib/produtos/fotoRefs';
import { pipelineOps } from './pedidoReportPredicates';

export {
  isTopProductsReport,
  normalizeOrderReportFilters as normalizeTopProductsFilters,
  reportDateRange as topProductsDateRange,
  topProductsGroupFromResult,
  type OrderReportFilters as TopProductsFilters,
  type TopProductsDiagnostic,
  type TopProductsReport,
  type TopProductsRow,
} from '@delfrance/schemas';

export interface TopProductsDecoration {
  nome: string;
  sku: string | null;
  photoUrl: string | null;
}

export interface HydratedTopProductsVariation extends TopProductsVariation, TopProductsDecoration {}

export interface HydratedTopProductsRow extends TopProductsVariation, TopProductsDecoration {
  variations: HydratedTopProductsVariation[];
}

const DOCUMENT_READS = { size: 30, concurrency: 6 };
const DISPLAY_FIELDS = ['nome', 'sku', 'fotos', 'variacoesUid'];

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && !naoDocId(value);
}

const orders = (db: Firestore) => db.pipeline().collection('pedidos');

export function buildSalesOrdersPipeline(db: Firestore, filters: OrderReportFilters) {
  const { pipeline, groups } = sharedOrdersPipeline(orders(db), pipelineOps, filters);
  // Built by `pipelineOps`, so it is this SDK's own expression.
  return { pipeline, groups: groups as Expression };
}

export function buildTopProductsPipeline(db: Firestore, filters: OrderReportFilters) {
  return sharedTopProductsPipeline(orders(db), pipelineOps, filters);
}

/** One `documents([...])` read of up to `DOCUMENT_READS.size` ids, keyed by document id. */
async function readProjectedBatch(
  db: Firestore,
  collection: string,
  batch: readonly string[],
  fields: readonly string[],
): Promise<Map<string, Record<string, unknown>>> {
  const documents = new Map<string, Record<string, unknown>>();
  const snapshot = await execute(
    db
      .pipeline()
      .documents(batch.map((id) => collection + '/' + id))
      .select(documentId(field('__name__')).as('rowId'), ...fields),
  );
  for (const result of snapshot.results) {
    const data = result.data();
    if (!validId(data.rowId) || !batch.includes(data.rowId)) {
      throw new TypeError('Identificador de documento projetado inválido.');
    }
    documents.set(data.rowId, data);
  }
  return documents;
}

export async function readProjectedDocuments(
  db: Firestore,
  collection: string,
  ids: readonly string[],
  fields: readonly string[],
): Promise<Map<string, Record<string, unknown>>> {
  const documents = new Map<string, Record<string, unknown>>();
  await readInBatches(ids, DOCUMENT_READS, async (batch) => {
    for (const [id, data] of await readProjectedBatch(db, collection, batch, fields)) {
      documents.set(id, data);
    }
  });
  return documents;
}

const photoUrl = (url: unknown) =>
  typeof url === 'string' && /^https?:\/\//.test(url) ? url : null;

/** The outcome of one point read that was refused — distinct from "no photo". */
const REFUSED = Symbol('refused');

/** The point reads of ONE hydrate call, by outcome. A missing record ANSWERED. */
interface PointReadTally {
  refused: number;
  answered: number;
}

/**
 * True once a full batch's worth of point reads was refused and not one
 * answered: this user reads no file record at all, so the second pass can only
 * repeat the refusal.
 *
 * ⚠️ Both halves carry weight. `answered === 0` — a single record that answers
 * (even "not found") shows that records are judged one by one, and then every
 * refused batch may still hide readable photos. The size floor — a batch can
 * be ONE id (the tail of a rung), and one refused record is no evidence about
 * the rest. Re-evaluated at every refused batch, so a record that answers
 * later switches the second pass back on.
 */
function noRecordAnswers(tally: PointReadTally): boolean {
  return tally.answered === 0 && tally.refused >= DOCUMENT_READS.size;
}

/**
 * The photo `url` of each arquivo id; `null` for a record that is missing, has
 * no usable url, or that this user may not read.
 *
 * One `documents([...])` read per batch, as for the produtos. A batch is allowed
 * or refused as a whole, so when one is refused its ids are read again ONE BY
 * ONE — a single record the user may not read then costs that photo, not the
 * other 29. A user who may read every record never reaches the second pass and
 * pays no extra read.
 *
 * Only `permission-denied` degrades, in both passes; every other error rejects
 * (root `CLAUDE.md` rule 6).
 *
 * `tally` is what the second pass has seen so far in this call. Once it shows
 * that no record answers at all ({@link noRecordAnswers}), a refused batch is
 * left without photos instead of being asked again record by record: the
 * answer would be the same, at up to 30 more requests per batch.
 */
async function readPhotoUrls(
  db: Firestore,
  ids: readonly string[],
  tally: PointReadTally,
): Promise<Map<string, string | null>> {
  const urls = new Map<string, string | null>();
  await readInBatches(ids, DOCUMENT_READS, async (batch) => {
    try {
      const loaded = await readProjectedBatch(db, ARQUIVOS_COLLECTION, batch, ['url']);
      for (const id of batch) urls.set(id, photoUrl(loaded.get(id)?.url));
    } catch (error) {
      if (!(error instanceof FirebaseError && error.code === 'permission-denied')) throw error;
      if (noRecordAnswers(tally)) {
        for (const id of batch) urls.set(id, null);
        return;
      }
      const read = await Promise.all(batch.map((id) => readPhotoUrl(db, id)));
      batch.forEach((id, index) => {
        const url = read[index] ?? null;
        if (url === REFUSED) tally.refused += 1;
        else tally.answered += 1;
        urls.set(id, url === REFUSED ? null : url);
      });
    }
  });
  return urls;
}

/** The second pass of {@link readPhotoUrls}: one arquivo, judged on its own. */
async function readPhotoUrl(db: Firestore, id: string): Promise<string | null | typeof REFUSED> {
  try {
    return photoUrl((await getDoc(arquivoCollection.docRef(db, {}, id))).data()?.url);
  } catch (error) {
    if (!(error instanceof FirebaseError && error.code === 'permission-denied')) throw error;
    return REFUSED;
  }
}

export function loadTopProductsReport(
  db: Firestore,
  filters: OrderReportFilters,
): Promise<TopProductsReport> {
  return loadTopProducts(
    {
      salesGroups: async (input) =>
        (await execute(buildTopProductsPipeline(db, input))).results.map((row) => row.data()),
      readProducts: (ids, fields) => readProjectedDocuments(db, 'produtos', ids, fields),
    },
    filters,
  );
}

function readFotos(value: unknown): Foto[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw: unknown) => {
    if (!record(raw)) return [];
    const ref = (value: unknown) => {
      const id = arquivoIdDaRefDeMidia(value);
      return id === null ? null : toOuterRef(`${ARQUIVOS_COLLECTION}/${id}`);
    };
    const parsed = fotoSchema.safeParse({
      ...raw,
      arquivoOuterRef: ref(raw.arquivoOuterRef),
      arquivo200pxOuterRef: ref(raw.arquivo200pxOuterRef),
      arquivo400pxOuterRef: ref(raw.arquivo400pxOuterRef),
      arquivoJpegOuterRef: ref(raw.arquivoJpegOuterRef),
      grupoDeVariacoesOuterRef: toOuterRefOrNull(raw.grupoDeVariacoesOuterRef),
    });
    return parsed.success ? [parsed.data] : [];
  });
}

/** One-shot, deduplicated derivative ladder. Lower rungs load only after a miss. */
async function resolvePhotoUrls(db: Firestore, candidates: ReadonlyMap<string, string[]>) {
  const urls = new Map<string, string | null>();
  const files = new Map<string, string | null>();
  // One tally for the whole ladder: what rung 0 learned also spares the rungs below.
  const tally: PointReadTally = { refused: 0, answered: 0 };
  const maxDepth = Math.max(0, ...[...candidates.values()].map((ids) => ids.length));
  for (let depth = 0; depth < maxDepth; depth++) {
    const next = [
      ...new Set(
        [...candidates].flatMap(([id, ids]) => {
          const candidate = ids[depth];
          return !urls.has(id) && candidate && !files.has(candidate) ? [candidate] : [];
        }),
      ),
    ];
    if (next.length > 0) {
      const loaded = await readPhotoUrls(db, next, tally);
      for (const id of next) files.set(id, loaded.get(id) ?? null);
    }
    for (const [id, ids] of candidates) {
      if (urls.has(id)) continue;
      const candidate = ids[depth];
      const url = candidate ? files.get(candidate) : null;
      if (url) urls.set(id, url);
    }
  }
  return urls;
}

/** Decorate only the requested top-N rows; quantities remain independently cacheable. */
export async function hydrateTopProductsRows(
  db: Firestore,
  rows: readonly TopProductsRow[],
): Promise<HydratedTopProductsRow[]> {
  const ids = rows.flatMap((row) => [
    row.produtoId,
    ...row.variations.map((item) => item.produtoId),
  ]);
  const products = await readProjectedDocuments(db, 'produtos', ids, DISPLAY_FIELDS);
  const photos = new Map<string, string[]>();
  for (const row of rows) {
    const parentFotos = readFotos(products.get(row.produtoId)?.fotos);
    photos.set(row.produtoId, coverArquivoIds({ fotos: parentFotos }));
    for (const variation of row.variations) {
      if (variation.produtoId === row.produtoId) continue;
      const product = products.get(variation.produtoId);
      const variationIds = Array.isArray(product?.variacoesUid)
        ? product.variacoesUid.filter((uid): uid is string => typeof uid === 'string')
        : [];
      const fotos = fotosForVariacao(readFotos(product?.fotos), parentFotos, variationIds);
      photos.set(variation.produtoId, coverArquivoIds({ fotos }));
    }
  }
  const urls = await resolvePhotoUrls(db, photos);
  const decorate = (id: string): TopProductsDecoration => {
    const product = products.get(id);
    const nome = typeof product?.nome === 'string' ? product.nome.trim() : '';
    const sku = typeof product?.sku === 'string' ? product.sku : null;
    return { nome: nome || sku || id, sku, photoUrl: urls.get(id) ?? null };
  };
  return rows.map((row) => ({
    ...row,
    ...decorate(row.produtoId),
    variations: row.variations.map((variation) => ({
      ...variation,
      ...decorate(variation.produtoId),
    })),
  }));
}

function validDecoration(value: unknown): value is TopProductsDecoration {
  return (
    record(value) &&
    typeof value.nome === 'string' &&
    value.nome.trim() !== '' &&
    (value.sku === null || typeof value.sku === 'string') &&
    (value.photoUrl === null ||
      (typeof value.photoUrl === 'string' && /^https?:\/\//.test(value.photoUrl)))
  );
}

export function isHydratedTopProductsRow(value: unknown): value is HydratedTopProductsRow {
  return (
    record(value) &&
    isTopProductsRow(value) &&
    validDecoration(value) &&
    value.variations.every(
      (variation: unknown) => isTopProductsVariation(variation) && validDecoration(variation),
    )
  );
}
