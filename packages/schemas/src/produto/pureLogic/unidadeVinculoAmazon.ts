import { naoDocId } from '../../shared/outerRef';
import { ehFamiliaDeUm } from './familia';
import { unidadeVendavelDaRaiz } from './skuExato';

/**
 * The Amazon unit rule: which produto an Amazon link sits under, and which produto it stands
 * for. Pure: no Firestore, no clock, no network.
 *
 * It was written in `apps/amazon` (the order binding of master plan step 5, the link routes of
 * step 9, refusal 4 of the listings flows of step 13) and moved here UNCHANGED in step 11,
 * because the web's Amazon family page needs the same answers and `apps/web` cannot depend on an
 * app. Moved, never copied: `apps/amazon` re-exports every name under its old one
 * (`pedidos/vinculoProdutoAmazon.ts`, `vinculos/decisaoVinculoAmazon.ts`,
 * `listings/vinculoListing.ts`), and its `estrutura.test.ts` refuses any use of
 * `ehFamiliaDeUm`, `unidadeVendavel` or `unidadeVendavelDaRaiz` (a call, an import, a value passed
 * on) in that app's production code, so the rule keeps one home.
 *
 * ## The unit a dono stands for ({@link unidadeDoDonoAmazon})
 *
 * The shared kit guard and family hop, `unidadeVendavelDaRaiz`, over the dono's id and its raw
 * doc: a kit stays itself, a family-of-one root answers its sole member (the produto that owns
 * the stock), anything else itself. The order binding, the stock and price flows and the link
 * routes read a link's unit through it.
 *
 * ## The holder (the sellable unit a new link sits under)
 *
 * {@link passoDoDetentorVinculoAmazon}: the picked produto's unit, by that same hop: a plain
 * family-of-one root stands for its sole member, a kit for itself, anything else for itself.
 * Plus the KIT-MEMBER hop: a kit's sole member mirrors the kit's `ehKit`, so a picked produto
 * with `ehKit === true` and a parent asks for ONE read of that parent
 * ({@link detentorDoMembroDeKitVinculoAmazon}); when the parent is a kit family-of-one root whose
 * `filhoUnicoId` is the picked id, the holder is the parent (the kit root every other channel
 * binds to). A kit-variation child of a family of many stays itself.
 *
 * ## Refusal 4 ({@link unidadeComVariacoesAmazon})
 *
 * A unit with a child other than a kit root's sole member sells nothing of its own. The caller
 * seeks the unit's children (`paiId == <unit>`) with a limit of at least
 * {@link LIMITE_FILHOS_UNIDADE_AMAZON}: with a smaller one, "one child" and "many" read the same.
 *
 * ## Pinned, not fixed (a move must not change an answer)
 *
 *  - `ehFamiliaDeUm` tests `filhoUnicoId` only against `null` and `''`, so a stored NUMBER there
 *    comes back from {@link unidadeDoDonoAmazon} as the unit "id". A caller that uses the result
 *    as a document id checks it first (`naoDocId`).
 *  - `paiId: ''` is "has a parent": such a root is not a family of one, so it stands for itself.
 *  - A family of one VARIATION (its sole child carries a variation taxonomy) answers its member,
 *    like a plain family of one: the rule reads the root's pointer, never the member.
 */

/** A produto document as read (masked or whole). */
type Raw = Readonly<Record<string, unknown>>;

/* -------------------------------------------------------------------------- */
/*                          the unit a dono stands for                         */
/* -------------------------------------------------------------------------- */

/** Everything {@link unidadeDoDonoAmazon} reads off a dono: the kit guard and the family fields. */
export const CAMPOS_UNIDADE_DO_DONO_AMAZON = ['ehKit', 'paiId', 'filhoUnicoId'] as const;

/**
 * The SELLABLE UNIT a dono stands for (module header): the shared kit guard
 * and family hop, `unidadeVendavelDaRaiz`, over the dono's id and its raw doc
 * (at least {@link CAMPOS_UNIDADE_DO_DONO_AMAZON}). Pure.
 */
export function unidadeDoDonoAmazon(
  donoId: string,
  raw: Readonly<Record<string, unknown>>,
): string {
  return unidadeVendavelDaRaiz({
    ehKit: raw.ehKit === true,
    produtoId: donoId,
    familia: {
      id: donoId,
      paiId: raw.paiId as string | null | undefined,
      filhoUnicoId: raw.filhoUnicoId as string | null | undefined,
    },
  });
}

/* -------------------------------------------------------------------------- */
/*                                  the holder                                */
/* -------------------------------------------------------------------------- */

/** The holder, or the one parent read the kit-member hop needs first (module header). */
export type PassoDetentorVinculoAmazon =
  | { readonly tipo: 'detentor'; readonly detentorId: string }
  | { readonly tipo: 'ler-pai'; readonly paiId: string };

/**
 * The first step of the holder (module header): a picked kit with a parent other than itself
 * asks for that parent's read (`ler-pai`); anything else is decided here, with no read — a
 * `paiId` that is no document id included: it names no parent that can be read.
 * `raw` holds at least `ehKit`, `paiId` and `filhoUnicoId`.
 */
export function passoDoDetentorVinculoAmazon(
  produtoId: string,
  raw: Raw,
): PassoDetentorVinculoAmazon {
  const paiId = raw.paiId;
  if (raw.ehKit === true && typeof paiId === 'string' && !naoDocId(paiId) && paiId !== produtoId) {
    return { tipo: 'ler-pai', paiId };
  }
  return { tipo: 'detentor', detentorId: unidadeDoDonoAmazon(produtoId, raw) };
}

/**
 * The holder of a picked kit whose parent was read (`pai`: its document, or `null` when gone):
 * the parent when it is a kit family-of-one root whose sole member is the picked produto, else
 * the picked produto's own unit.
 */
export function detentorDoMembroDeKitVinculoAmazon(
  produtoId: string,
  raw: Raw,
  paiId: string,
  pai: Raw | null,
): string {
  if (
    pai !== null &&
    pai.ehKit === true &&
    ehFamiliaDeUm({
      id: paiId,
      paiId: pai.paiId as string | null | undefined,
      filhoUnicoId: pai.filhoUnicoId as string | null | undefined,
    }) &&
    pai.filhoUnicoId === produtoId
  ) {
    return paiId;
  }
  return unidadeDoDonoAmazon(produtoId, raw);
}

/* -------------------------------------------------------------------------- */
/*                                  refusal 4                                 */
/* -------------------------------------------------------------------------- */

/**
 * The most children of the unit a reader seeks (`paiId == <unit>`): two tell
 * none, one and more apart, which is all refusal 4 asks.
 */
export const LIMITE_FILHOS_UNIDADE_AMAZON = 2;

/** The unit as refusal 4 reads it: its own document and the children a seek found. */
export interface UnidadeComFilhosAmazon {
  /** The unit's produto document (at least {@link CAMPOS_UNIDADE_DO_DONO_AMAZON}). */
  readonly raw: Readonly<Record<string, unknown>>;
  /** The ids of the unit's children the seek returned, in any order (empty = none). */
  readonly filhosIds: readonly string[];
}

/**
 * Refusal 4 (module header): whether the unit `unidadeId` has a child other
 * than its own sole member as a kit root — `ehKit` exactly `true`, no `paiId`,
 * and a `filhoUnicoId` naming EXACTLY the one child the seek found. Any other
 * child, two of them, or a field that cannot be read, refuses (fail closed).
 * `filhosIds` must come from a seek with a limit of at least
 * {@link LIMITE_FILHOS_UNIDADE_AMAZON}, or "one child" and "many" read the same.
 */
export function unidadeComVariacoesAmazon(
  unidadeId: string,
  unidade: UnidadeComFilhosAmazon,
): boolean {
  const [unico, ...outros] = unidade.filhosIds;
  if (unico === undefined) return false;
  if (outros.length > 0) return true;
  const { ehKit, paiId, filhoUnicoId } = unidade.raw;
  if (ehKit !== true || typeof filhoUnicoId !== 'string') return true;
  if (paiId !== null && paiId !== undefined) return true;
  return !(ehFamiliaDeUm({ id: unidadeId, paiId: null, filhoUnicoId }) && unico === filhoUnicoId);
}
