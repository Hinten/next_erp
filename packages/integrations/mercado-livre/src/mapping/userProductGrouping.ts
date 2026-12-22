/**
 * Which attributes of a User-Products member are **"de agrupamento"** — the ones
 * that place it in its família, and that `PUT /items/{id}` refuses to edit on a
 * listing created in or migrated to User Products **from 21/12/2026**.
 *
 * Source: DevCenter news of 09/12/2026 ("Preço por Variação adequação obrigatória
 * antes de 21/12") and its reference, `developers.mercadolivre.com.br/pt_br/preco-variacao`
 * (read 2026-12-16). From that date ML routes those edits to two other resources:
 *
 *  - `PUT /user-products-families/{family_id}` — `family_name`, `domain_id` and
 *    the PARENT_PK attributes (`ITEM_CONDITION` included); *no custom attributes*.
 *    Online; 409 when the new hash already belongs to another família.
 *  - `PUT /user-products-families/{family_id}/user-products` — CHILD_PK and custom
 *    attributes, with **every** user product of the família in the body (cause 38
 *    `user_products.incomplete` otherwise). Asynchronous: 202 + a `task_id`.
 *
 * ⚠️ This port does not call either yet. Until it does, a republish simply stops
 * SENDING these attributes on an update (see `buildUserProductItemPayload`), and
 * `apps/mercado-livre`'s publish refuses — before any write — a republish whose
 * intended value for one of them differs from what ML holds, rather than drop the
 * operator's edit in silence.
 *
 * ## Three sources, and why the floor does not come from ML
 *
 * The família's own record (`GET /user-products-families/{id}`,
 * {@link groupingFromFamily}) is the authority on PARENT_PK and CHILD_PK ids. Two
 * further classes are grouping BY DEFINITION and are never left to that read:
 *
 *  - **every id-less attribute.** An id-less attribute is a custom characteristic
 *    ("personalizado"), and ML computes a família from each custom's NAME — so it
 *    is grouping whatever `custom_attributes_names` says. That covers this repo's
 *    own two: the parent-sku characteristic (`ML_ATTR_SKU_PAI_NOME`) and a grupo
 *    outside ML's taxonomy sent as a custom combination.
 *  - **`ITEM_CONDITION`**, which the reference lists among the PARENT_PKs and
 *    which a família record may or may not echo.
 *
 * The member's own variation axes (its `attributeCombinations`) are the third
 * floor, applied by the payload builder, which is where the member is known.
 */
import type { MlUserProductFamilyDetail } from '../types';
import type { MlAttribute } from './attributes';

/** `ITEM_CONDITION` — a PARENT_PK on every família, per ML's reference. */
export const ML_ATTR_ITEM_CONDITION = 'ITEM_CONDITION';

/** A família's grouping attributes, as its own record states them. */
export interface UserProductGrouping {
  /** PARENT_PK ids — the attributes every member shares and that define the família. */
  readonly parentIds: ReadonlySet<string>;
  /** CHILD_PK ids (`child_attributes_ids`) — the attributes that vary between members. */
  readonly childIds: ReadonlySet<string>;
  /** `custom_attributes_names` — informative only: every id-less attribute is grouping. */
  readonly customNames: ReadonlySet<string>;
}

/**
 * The classification when the família record is UNAVAILABLE — ML answered no
 * `family_id` for the member, so there is nothing to read. Only the floor applies
 * (id-less customs, `ITEM_CONDITION`, the member's own axes).
 *
 * ⚠️ Not a fallback for a FAILED read: a 5xx or a 404 is not "no família", and
 * the caller must surface it instead of publishing on the floor alone.
 */
export const USER_PRODUCT_GROUPING_FLOOR: UserProductGrouping = {
  parentIds: new Set<string>(),
  childIds: new Set<string>(),
  customNames: new Set<string>(),
};

/**
 * Classify a família from its own record.
 *
 * ⚠️ Every entry of `attributes` counts as PARENT_PK, whatever its `hierarchy`
 * says. The reference documents that array as "os atributos PARENT_PK" and shows
 * every entry tagged so; trusting the tag instead would turn a value ML did not
 * spell exactly `PARENT_PK` into an attribute we keep sending — the failure this
 * module exists to prevent — while over-classifying costs at most a field the
 * republish no longer edits.
 */
export function groupingFromFamily(family: MlUserProductFamilyDetail): UserProductGrouping {
  const parentIds = new Set<string>();
  for (const a of family.attributes) {
    if (typeof a.id === 'string' && a.id !== '') parentIds.add(a.id);
  }
  return {
    parentIds,
    childIds: new Set(family.child_attributes_ids.filter((id) => id !== '')),
    customNames: new Set(family.custom_attributes_names.filter((n) => n !== '')),
  };
}

/**
 * Is this attribute "de agrupamento" for the família `grouping` describes?
 *
 * Id-less ⇒ always (a custom characteristic — see the module docblock). Otherwise
 * it must be `ITEM_CONDITION` or named by the família's PARENT_PK / CHILD_PK ids.
 * Matching is EXACT on the id: ML's attribute ids are canonical upper-case codes,
 * and a near-miss like `COLOR_FAMILY` beside `COLOR` is a different attribute.
 */
export function isGroupingAttribute(
  attr: { id?: MlAttribute['id'] | null },
  grouping: UserProductGrouping,
): boolean {
  const id = attr.id;
  if (id == null || id === '') return true;
  if (id === ML_ATTR_ITEM_CONDITION) return true;
  return grouping.parentIds.has(id) || grouping.childIds.has(id);
}
