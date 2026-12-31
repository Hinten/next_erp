/**
 * Reads of the product catalogue shared by the agents: the MCP (`apps/functions`)
 * and the WhatsApp attendant. Moved from the MCP unchanged; its suite pins them.
 *
 * ⚠️ They return the WHOLE record, cost and supplier code included. Each tool picks
 * the fields it shows from a list of its own.
 */
import type { DocumentSnapshot, Firestore, Transaction } from 'firebase-admin/firestore';
import {
  ASSISTANT_VARIATION_COMBINATION_LIMIT,
  CAMPOS_PRODUTO_PARA_DIMENSOES,
  dimensoesEfetivas,
  docIdSchema,
  ehMembroUnicoImplicito,
  formaDaRaizErp,
  idsFaltandoParaDimensoes,
  naoDocId,
  PRODUTO_EXTRA_DATA_DOC_ID,
  produtoExtraDataSchema,
  produtoParaDimensoesArmazenado,
  produtoSchema,
  toOuterRefOrNull,
  type DimensoesEfetivas,
  type ProdutoParaDimensoes,
} from '@delfrance/schemas';
import { produtoCollection, produtoExtraDataCollection } from '../collections';

/** A refusal in words an operator may read. Anything else thrown is a failure. */
export class CatalogoError extends Error {}

/** Fields a proposal will save on one produto; `novo` when it also creates the document. */
export type Projetado = { id: string; data: Record<string, unknown>; novo?: true };
/**
 * The family as the earlier parts of the same proposal leave it, by produto id. Only
 * `propor_edicao_produto` fills it: each part then reads what the previous ones will save,
 * so a price follows the kit saved with it. The documents are still read in the
 * transaction and these fields are laid over them, so every `versao` is the stored one.
 */
export type Projecao = ReadonlyMap<string, Omit<Projetado, 'id'>>;

/** Every read goes through the transaction; a read-only one is enough. */
export interface LeituraCatalogo {
  db: Firestore;
  tx: Transaction;
  projecao?: Projecao;
  /**
   * Reads a produto with a broken field as it is stored, instead of throwing: one bad
   * document must not fail a customer's whole search. Every field may then have the
   * wrong type. Off for the MCP, which must not propose over data it cannot read.
   */
  tolerante?: boolean;
}

// All references, including keys read out of legacy maps, must stay one document deep.
export const catalogId = docIdSchema
  .max(1500)
  .refine(
    (v) =>
      !naoDocId(v) &&
      !/^__.*__$/u.test(v) &&
      v.trim() !== '' &&
      !Object.hasOwn(Object.prototype, v) &&
      v !== 'prototype' &&
      Buffer.byteLength(v) <= 1500,
    'Identificador inválido.',
  );
export const MAX_VARIANTS = ASSISTANT_VARIATION_COMBINATION_LIMIT;
/** A follow-up on a product that is still a pending propor_produto lands here. */
export const PRODUTO_INEXISTENTE =
  'Produto não encontrado. Um produto proposto com propor_produto só existe depois de aprovado: confira com listar_propostas ou consultar_proposta.';

export function version(snap: DocumentSnapshot) {
  return snap.updateTime
    ? String(snap.updateTime.seconds) + '.' + String(snap.updateTime.nanoseconds)
    : null;
}

export function productRef(ctx: LeituraCatalogo, id: string) {
  return produtoCollection.docRef(ctx.db, {}, catalogId.parse(id));
}

/** A stored produto with the pending fields of the same proposal over it. */
export function projetar<T extends object>(ctx: LeituraCatalogo, id: string, raw: T): T {
  const pendente = ctx.projecao?.get(id);
  return pendente ? { ...raw, ...pendente.data } : raw;
}
/** The variations of `id` that the same proposal creates: no query can return them yet. */
export function filhosProjetados(ctx: LeituraCatalogo, id: string) {
  return [...(ctx.projecao ?? [])].flatMap(([filho, { data, novo }]) =>
    novo && data.paiId === id ? [{ id: filho, data }] : [],
  );
}

export function fromSnapshot(snap: DocumentSnapshot, ctx?: LeituraCatalogo) {
  const raw = snap.data();
  if (!raw) throw new CatalogoError(PRODUTO_INEXISTENTE);
  const data = ctx ? projetar(ctx, snap.id, raw) : raw;
  return itemDe(snap.id, data, version(snap), ctx?.tolerante);
}
function itemDe(
  id: string,
  raw: Record<string, unknown>,
  versao: string | null,
  tolerante = false,
) {
  // Normalize for validation only. The apply phase patches just the fields under review.
  const normal = {
    ...raw,
    categoriaProdutoOuterRef:
      toOuterRefOrNull(raw.categoriaProdutoOuterRef) ?? raw.categoriaProdutoOuterRef,
    tabelaDeMedidasModaUid:
      toOuterRefOrNull(raw.tabelaDeMedidasModaUid) ?? raw.tabelaDeMedidasModaUid,
    // A legacy root's spelling of "no parent".
    ...(tolerante && raw.paiId === '' ? { paiId: null } : {}),
  };
  const data = tolerante
    ? produtoCollection.parseRead(normal, 'produtos/' + id)
    : produtoSchema.parse(normal);
  return { id: catalogId.parse(id), data, versao };
}
export type Item = ReturnType<typeof fromSnapshot>;

export async function readProducts(ctx: LeituraCatalogo, ids: string[]) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map<string, Item>();
  const snaps = await ctx.tx.getAll(...unique.map((id) => productRef(ctx, id)));
  return new Map(snaps.filter((s) => s.exists).map((s) => [s.id, fromSnapshot(s, ctx)]));
}

export async function readChildren(ctx: LeituraCatalogo, id: string) {
  const found = await ctx.tx.get(
    produtoCollection
      .ref(ctx.db, {})
      .where('paiId', '==', id)
      .limit(MAX_VARIANTS + 1),
  );
  const novos = filhosProjetados(ctx, id);
  if (found.size + novos.length > MAX_VARIANTS)
    throw new CatalogoError('Família com mais de 50 variações. Revise no ERP.');
  return [
    ...found.docs.map((s) => fromSnapshot(s, ctx)),
    ...novos.map((n) => itemDe(n.id, n.data, null)),
  ].sort((a, b) => (a.data.ordem ?? 0) - (b.data.ordem ?? 0) || a.id.localeCompare(b.id));
}

export async function readFamily(ctx: LeituraCatalogo, id: string) {
  const parent = fromSnapshot(await ctx.tx.get(productRef(ctx, id)), ctx);
  if (parent.data.paiId) throw new CatalogoError('Selecione o produto pai pelo ID.');
  return montarFamilia(parent, await readChildren(ctx, id));
}

export function montarFamilia(parent: Item, children: Item[]) {
  const { id } = parent;
  const only = children.length === 1 ? children[0] : undefined;
  const raiz = { ...parent.data, id };
  const membro = only ? { ...only.data, id: only.id } : null;
  const forma = formaDaRaizErp({ raiz, membro, contagemDeFilhos: children.length });
  const implicit =
    only && membro && ehMembroUnicoImplicito(raiz, membro, children.length) ? only : null;
  return { parent, children, forma, implicit };
}
export type Family = ReturnType<typeof montarFamilia>;

export async function readExtra(ctx: LeituraCatalogo, id: string) {
  const ref = produtoExtraDataCollection.docRef(
    ctx.db,
    { produtoId: catalogId.parse(id) },
    PRODUTO_EXTRA_DATA_DOC_ID,
  );
  const snap = await ctx.tx.get(ref);
  return {
    ref,
    versao: version(snap),
    data: !snap.exists
      ? null
      : ctx.tolerante
        ? produtoExtraDataCollection.parseRead(snap.data(), ref.path)
        : produtoExtraDataSchema.parse(snap.data()),
  };
}

/**
 * What the kit reader needs of each produto, by id. `null` = read, does not
 * exist. Prototype-less (see {@link novoMapaDimensoes}): the reader asks
 * `id in mapa`, and on a plain object an id like `constructor` reads as loaded.
 */
export type MapaDimensoes = Record<string, ProdutoParaDimensoes | null>;

export function novoMapaDimensoes(conhecidos: Readonly<MapaDimensoes> = {}): MapaDimensoes {
  return Object.assign(Object.create(null) as MapaDimensoes, conhecidos);
}

/** Bounds the in-transaction reads like `loadComponents` does. */
const MAX_LEITURAS_DIMENSOES = 400;
/** Safety net: nesting is bounded by `PROFUNDIDADE_MAX_KIT`, so a real catalogue converges in a few waves. */
const MAX_ONDAS_DIMENSOES = 12;

/**
 * A kit's weight and box, computed from its components INSIDE the tool's
 * transaction (#2358) — never the kit's stored copy. `raizes` are the produtos
 * to answer for, with the data the caller holds for them (a proposal's
 * `depois` passes the patched produto, so the preview shows the NEW recipe's
 * values). `cache` carries what is already read — `loadComponents`'
 * `measurements` — and gains every produto this reads, so a second call (e.g.
 * `antes` then `depois`) reads nothing twice; the roots never enter it, since
 * the same id can be answered for two versions of its data.
 *
 * Loops on `idsFaltandoParaDimensoes` with one masked `tx.getAll` per wave,
 * like the Admin `CarregadorDimensoes`, which cannot be used here: these reads
 * must sit in `ctx.tx`. An id that is not a valid document id is never read; it
 * stays absent and the reader refuses it `naoCarregado` instead of inventing a
 * weight.
 */
export async function dimensoesNaTransacao(
  ctx: LeituraCatalogo,
  raizes: readonly { id: string; data: unknown }[],
  cache: MapaDimensoes = novoMapaDimensoes(),
): Promise<Map<string, DimensoesEfetivas>> {
  const mapa = novoMapaDimensoes(cache);
  for (const { id, data } of raizes) mapa[id] = produtoParaDimensoesArmazenado(data);
  const ids = raizes.map((r) => r.id);
  const ilegiveis = new Set<string>();
  let leituras = 0;
  for (let onda = 0; ; onda++) {
    const faltando = idsFaltandoParaDimensoes(ids, mapa).filter((id) => {
      if (ilegiveis.has(id)) return false;
      if (catalogId.safeParse(id).success) return true;
      ilegiveis.add(id);
      return false;
    });
    if (faltando.length === 0) break;
    leituras += faltando.length;
    if (onda >= MAX_ONDAS_DIMENSOES || leituras > MAX_LEITURAS_DIMENSOES)
      throw new CatalogoError(
        'Composição grande demais para calcular peso e dimensões. Revise no ERP.',
      );
    const snaps = await ctx.tx.getAll(...faltando.map((id) => productRef(ctx, id)), {
      fieldMask: [...CAMPOS_PRODUTO_PARA_DIMENSOES],
    });
    faltando.forEach((id, i) => {
      const snap = snaps[i];
      const lido = snap?.exists
        ? produtoParaDimensoesArmazenado(projetar(ctx, id, snap.data()!))
        : null;
      mapa[id] = lido;
      cache[id] = lido;
    });
  }
  return new Map(ids.map((id) => [id, dimensoesEfetivas(id, mapa)]));
}
