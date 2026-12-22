import { unidadeVendavel } from './familia';

/** The stored produto fields the component decision reads. Deliberately loose —
 *  these are raw Firestore values, not a parsed `Produto`. */
export interface ProdutoComponenteBruto {
  ehKit?: unknown;
  paiId?: string | null;
  filhoUnicoId?: string | null;
  componentesKit?: unknown;
}

export type DecisaoDeComponente =
  | { tipo: 'recusar'; motivo: string }
  | {
      tipo: 'adicionar';
      /** The id to STORE — the sellable unit, not necessarily what was picked. */
      alvo: string;
      /** A staged-deleted entry to revive (its key, which may differ from `alvo`). */
      reaproveitarDe: string | null;
      /**
       * Keys the caller must DELETE before writing `alvo` — every other key that
       * named this same produto. Dropping only the revived one leaves the map
       * holding two entries for one physical produto.
       */
      removerChaves: string[];
    };

/**
 * Whether a component may be added to this kit, and under WHICH id.
 *
 * ## ⚠️ The id that is stored is the sellable unit, not the one picked
 *
 * A produto with no variations is a family of one (#1398): the parent is a
 * wrapper and the CHILD owns the estoque. The picker cannot tell them apart —
 * both carry the same nome and SKU and neither is badged — and `componentesKit`
 * is read by ~fifteen surfaces of which only two resolve the hop themselves. So
 * the map has to name the child, and this is where that happens for every kit
 * built from now on. Without it the #1402 migration fixes the corpus once and the
 * next kit an operator builds re-creates the bug.
 *
 * ## ⚠️ Every guard runs on BOTH ids
 *
 * The two were not symmetric before, and one gap was reachable: `id ===
 * produtoId` was checked while `excludeIds` was checked against the PROP, which
 * does not contain `produtoId` (only `pickerExcludeIds` does, and this function
 * never saw it). In the per-variation editor `produtoId` is the CHILD and the
 * parent sits in `excludeIds` — so picking the parent resolves straight onto
 * `produtoId` with nothing left to refuse it, and the kit contains itself.
 * The on-demand weight/box reader (`dimensoesEfetivas`, #2358) then refuses the
 * kit as a `ciclo` — every send and quote of it, not just one save.
 *
 * ## ⚠️ Pure, and exported, because the guards are the part that can be wrong
 *
 * `KitManager` already keeps its decisions out of the component for that reason
 * (`stripKitForSave`). The caller
 * does the two reads and shows the notification; everything that decides is here.
 *
 * @param doc the PICKED produto's stored document, or `undefined` when it could
 *   not be read.
 * @param docAlvo the resolved sole member's stored document — only consulted when
 *   the resolution moved the id. `undefined` means the pointer names a document
 *   that is gone, and then the component resolves to ITSELF: `unidadeVendavel`
 *   never proves the child exists, and a dangling `filhoUnicoId` is a state the
 *   repo has seen and never repairs. Adopting the id anyway would add a component
 *   with no custo and no weight that reads 0 for ever.
 */
export function decidirComponente(args: {
  id: string;
  /** `null` in create mode — the produto has no id yet, so no self-check applies. */
  produtoId: string | null;
  excludeIds?: readonly string[];
  componentes: Readonly<Record<string, { _delete?: boolean }>>;
  doc: ProdutoComponenteBruto | undefined;
  docAlvo?: ProdutoComponenteBruto | undefined;
}): DecisaoDeComponente {
  const { id, produtoId, componentes, doc, docAlvo } = args;
  const excludeIds = args.excludeIds ?? [];

  if (!doc) {
    return { tipo: 'recusar', motivo: 'Não foi possível ler este produto.' };
  }
  if (produtoId !== null && id === produtoId) {
    return { tipo: 'recusar', motivo: 'Um produto não pode ser componente de si mesmo.' };
  }
  // A kit cannot be a component of another kit. The picker filters `ehKit`, but
  // the "Recentes" group is unfiltered and a produto can become a kit mid-edit.
  if (doc.ehKit === true) {
    return { tipo: 'recusar', motivo: 'Um kit não pode ser componente de outro kit.' };
  }
  if (produtoId !== null && doc.paiId === produtoId) {
    return {
      tipo: 'recusar',
      motivo: 'Uma variação do próprio produto não pode ser componente do kit.',
    };
  }

  const resolvido = unidadeVendavel({ id, paiId: doc.paiId, filhoUnicoId: doc.filhoUnicoId });
  // See `docAlvo` above: an unreadable sole member means the component stays
  // itself rather than becoming an id nothing can resolve.
  const alvo = resolvido !== id && !docAlvo ? id : resolvido;
  const docDoAlvo = alvo === id ? doc : docAlvo;

  if (produtoId !== null && alvo === produtoId) {
    return { tipo: 'recusar', motivo: 'Um produto não pode ser componente de si mesmo.' };
  }
  // ⚠️ Re-checked on the CHILD, not just the picked parent. The mirror freezes
  // the four kit fields the moment an operator diverges any of them, so "member
  // is a kit under a non-kit parent" is a state the code allows — and
  // `buildChildrenComponentesKitOps` writes a child's `componentesKit` WITHOUT
  // `ehKit`, so "not a kit" is not the same as "has no composition".
  if (docDoAlvo && (docDoAlvo.ehKit === true || docDoAlvo.componentesKit != null)) {
    return { tipo: 'recusar', motivo: 'Um kit não pode ser componente de outro kit.' };
  }
  if (excludeIds.includes(id) || excludeIds.includes(alvo)) {
    return {
      tipo: 'recusar',
      motivo: 'Este produto não pode ser componente deste kit.',
    };
  }

  // ⚠️ BOTH keys, and EITHER of them being active refuses. A legacy map still
  // names the parent, so guarding only the resolved id lets one physical produto
  // occupy two entries — and `kitEstoqueDisponivel` takes the MIN, so the parent
  // scores 0 and the kit reads 0. The fix producing the bug.
  //
  // ⛔ An earlier version collapsed the two lookups into one (`sobAlvo ?? sobId`)
  // before testing `_delete`, and that hid an ACTIVE parent entry behind a
  // staged-deleted child entry: nothing refused, the child was revived, and
  // `reaproveitarDe === alvo` made the caller's drop-the-old-key branch a no-op,
  // so the map kept BOTH — the exact state this guard exists to prevent, reached
  // through the guard. Reviewer-found; the reverse direction was already correct,
  // which is what made it a one-sided hole.
  const relacionadas = [...new Set([id, alvo])].filter((k) => componentes[k] !== undefined);
  if (relacionadas.some((k) => componentes[k]!._delete !== true)) {
    return { tipo: 'recusar', motivo: 'Este componente já foi adicionado.' };
  }

  return {
    tipo: 'adicionar',
    alvo,
    // A staged-deleted entry keeps its quantidade when re-added. The one filed
    // under `alvo` is preferred because that is the key being written.
    reaproveitarDe: relacionadas.includes(alvo) ? alvo : (relacionadas[0] ?? null),
    // ⚠️ Every OTHER key naming this produto goes, whether or not it is the one
    // being revived — that is what stops an un-delete leaving a second entry.
    removerChaves: relacionadas.filter((k) => k !== alvo),
  };
}
