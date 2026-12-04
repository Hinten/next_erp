/**
 * Pure decision for the `conversa.clienteOuterRef` backfill.
 *
 * The chat inbox's Cliente filter matches ONE field. Every Mercado Livre
 * importer writes `clienteOuterRef` (#768) and WhatsApp now does too (#1159),
 * but a Firestore `==` cannot OR two fields — so as long as part of the corpus
 * carries only `usarioOuterRef`, filtering by a customer silently returns half
 * their threads. This pass converges the stored data onto the one field so the
 * read side can stay a single equality forever.
 *
 * ---- The mapping. A conversa names its contact as `documents/usuarios/<uid>`
 * — or, on the legacy corpus, `documents/user/<uid>` (see below); the cliente
 * behind it is whichever `clientes` doc carries a matching `userCliente`. That is the same second hop the chat UI does today
 * (`useClienteLink`), executed once here instead of on every render.
 *
 * ⚠️ `userCliente` is stored in BOTH shapes — `documents/usuarios/<uid>` (what
 * `usuarioOuterRef()` writes) and the bare `usuarios/<uid>` the legacy corpus
 * carries. The index below normalizes both to a bare uid, because Firestore
 * cannot normalize a stored value inside a `where` and a single-shape match
 * would silently miss half the population.
 *
 * ⚠️ …and BOTH collections. The legacy Flutter app kept its users in `user`
 * (`USUARIO_COLLECTION = 'user'`), so every imported `usarioOuterRef` and every
 * imported `userCliente` names `user/<uid>`, with or without `documents/`.
 * `migrate:acesso-legado` copies `user/<uid>` to `usuarios/<uid>` under the SAME
 * uid, so `user/X` and `usuarios/X` are one person. The first rehearsal on the
 * production copy (2026-12-04) accepted `usuarios` only and mapped NOTHING:
 * 130,575 clientes indexed to 0 uids, 7,924 conversas `ref-invalida`.
 * `outer-ref-formato` does not change this — it fixes the prefix, never the
 * collection a ref points at.
 *
 * The uid is TRUSTED: the pass never reads `usuarios` or `user`. What it writes
 * comes from `clientes`, and the evidence for the link is that the conversa and
 * the cliente name the same uid — a `usuarios` doc adds nothing to that
 * equality. It is also how the legacy app joined them
 * (`usarioOuterRef__path__whereIn(userCliente)`) and what
 * `migrate:whatsapp-contato-cliente` does (`refId(…, ['usuarios', 'user'])`).
 *
 * ---- What this will NOT do.
 *
 * A conversa whose usuario resolves to **no** cliente, or to **more than one**,
 * is reported and left exactly as found. Both are real data conditions and
 * neither has a safe guess:
 *
 *  - `sem-cliente` — the contact was never paired, or its cliente was deleted.
 *    Writing a ref derived from the uid would point the filter at a `clientes`
 *    doc that does not exist, which is strictly worse than the absent field the
 *    UI already handles.
 *  - `ambiguo` — two clientes claim the same usuario. That is the duplicated
 *    identity #1067 exists to prevent; picking the lower doc id would hide a
 *    defect behind a coin flip, and merging clientes is a decision for a human,
 *    never a side effect of a backfill.
 *
 * Same discipline as the `depositoOuterRef` pass: an unrecognized value is
 * reported, never guessed at, because a plausible-looking wrong pointer is
 * harder to find later than an obvious gap.
 *
 * ---- Idempotent: a conversa that already carries `clienteOuterRef` is
 * `ja-normalizado` and is never written, so a re-run after an interrupted pass
 * touches only what is left — and a clean second pass reporting zero `resolvido`
 * IS the verification step.
 */
import { toDocPathOrNull } from '@delfrance/schemas';

/** The `clientes` collection name, as it appears in an outer ref. */
export const COLECAO_CLIENTES = 'clientes';
/**
 * The collections a `usarioOuterRef` / `userCliente` may point at: this app's
 * `usuarios` and the legacy Flutter `user`, which `acesso-legado` copies into
 * `usuarios` under the same uid.
 */
export const COLECOES_USUARIO: readonly string[] = ['usuarios', 'user'];

/** Why a stored value is not a usuario ref, or the uid it names. */
type LeituraUsuario = { ok: true; id: string } | { ok: false; motivo: string };

/**
 * Read a usuario ref in any stored form — `documents/usuarios/X`, `usuarios/X`,
 * `documents/user/X`, `user/X`, leading slash or not — down to the uid `X`.
 *
 * This is a FOLD whose output keys the index and the lookup, so its scope is
 * pinned both ways in `transform.test.ts`: the five forms above are equal; a
 * ref into any other collection, a SUBCOLLECTION doc (`clientes/c1/user/X` —
 * the last two segments alone would read as a usuario), a bare id, and a uid
 * differing only in case all stay distinct. The id is returned byte for byte.
 */
function lerUsuario(raw: string): LeituraUsuario {
  const path = toDocPathOrNull(raw);
  if (path === null) return { ok: false, motivo: 'não é um caminho de documento' };
  const segs = path.split('/');
  if (segs.length !== 2) return { ok: false, motivo: `"${path}" não é um documento raiz` };
  const [colecao, id] = segs as [string, string];
  if (!COLECOES_USUARIO.includes(colecao)) {
    return { ok: false, motivo: `aponta para "${colecao}", não "usuarios"/"user"` };
  }
  return { ok: true, id };
}

/** The uid a usuario ref names, or `null` when `raw` is not one. */
export function usuarioIdDaRef(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const lido = lerUsuario(raw);
  return lido.ok ? lido.id : null;
}

/** `documents/clientes/<id>` — the form every writer in this repo emits. */
export function clienteOuterRefFor(clienteId: string): string {
  return `documents/${COLECAO_CLIENTES}/${clienteId}`;
}

/**
 * The `clientes` fields the uid index reads — and therefore the projection of
 * the `clientes` walk (`migrate.ts`). {@link ClienteRow} is DERIVED from this
 * list, so a field the index starts reading has to be added here first, and the
 * walk fetches it by construction.
 */
export const CAMPOS_CLIENTE = ['userCliente'] as const;

/** One `clientes` row, reduced to what the mapping needs. */
export type ClienteRow = { readonly id: string } & {
  readonly [K in (typeof CAMPOS_CLIENTE)[number]]: unknown;
};

/**
 * uid → the cliente doc ids claiming it.
 *
 * An array rather than a single id **on purpose**: collapsing duplicates here
 * would destroy the very signal `ambiguo` reports. Doc ids are sorted so a
 * report is stable across runs.
 */
export type ClientesPorUsuario = ReadonlyMap<string, readonly string[]>;

/**
 * Build the uid → clientes index from every `clientes` row.
 *
 * Rows with a null/empty/non-string `userCliente` are simply absent — they link
 * to no usuario, which is the normal state for a cliente created through the
 * ERP's own cadastro screen.
 */
export function indexarClientesPorUsuario(rows: Iterable<ClienteRow>): ClientesPorUsuario {
  const porUsuario = new Map<string, string[]>();
  for (const row of rows) {
    // A `userCliente` naming some other collection is not a usuario link. Skip
    // rather than index it under a uid it does not actually reference.
    const id = usuarioIdDaRef(row.userCliente);
    if (id === null) continue;
    const atual = porUsuario.get(id);
    if (atual) atual.push(row.id);
    else porUsuario.set(id, [row.id]);
  }
  for (const ids of porUsuario.values()) ids.sort();
  return porUsuario;
}

/** What the migration decided about one conversa. */
export type ConversaClienteRefVerdict =
  /** `clienteOuterRef` is already set — nothing to write. */
  | { kind: 'ja-normalizado' }
  /** No `usarioOuterRef` either: an anonymous conversa, nothing to map from. */
  | { kind: 'sem-usuario' }
  /** Exactly one cliente claims the usuario — the ref is written. */
  | { kind: 'resolvido'; de: string; para: string; clienteId: string }
  /** A `usarioOuterRef` that does not name a root `usuarios`/`user` doc. Left untouched. */
  | { kind: 'ref-invalida'; valor: unknown; motivo: string }
  /** No cliente carries this `userCliente`. Left untouched. */
  | { kind: 'sem-cliente'; usuarioId: string }
  /** Two or more clientes claim it. Left untouched — a human decides. */
  | { kind: 'ambiguo'; usuarioId: string; clienteIds: readonly string[] };

/**
 * The `chat` fields {@link planConversaClienteRef} reads — the decision's half
 * of the `chat` walk's projection (`migrate.ts` adds `origem`, which it reads
 * itself). {@link ConversaRow} is DERIVED from this list for the same reason as
 * {@link CAMPOS_CLIENTE}: a field the decision reads but the walk did not fetch
 * would arrive `undefined`, and an absent `clienteOuterRef` reads as "not yet
 * normalized" — the projection would turn `ja-normalizado` into an overwrite.
 */
export const CAMPOS_CONVERSA = ['clienteOuterRef', 'usarioOuterRef'] as const;

/** A conversa doc, reduced to the two fields this pass reads. */
export type ConversaRow = { readonly [K in (typeof CAMPOS_CONVERSA)[number]]: unknown };

/**
 * Decide what to do with one conversa.
 *
 * ⚠️ The `ja-normalizado` check comes FIRST and treats any non-empty string as
 * set. A conversa written by a current ML importer or by the WhatsApp pipeline
 * after #1159 already carries the right value; re-deriving it from the usuario
 * hop could only disagree, and disagreeing with a live writer is how a backfill
 * turns into a regression.
 */
export function planConversaClienteRef(
  conversa: ConversaRow,
  porUsuario: ClientesPorUsuario,
): ConversaClienteRefVerdict {
  if (typeof conversa.clienteOuterRef === 'string' && conversa.clienteOuterRef !== '') {
    return { kind: 'ja-normalizado' };
  }

  const bruto = conversa.usarioOuterRef;
  if (bruto == null || bruto === '') return { kind: 'sem-usuario' };
  if (typeof bruto !== 'string') {
    return { kind: 'ref-invalida', valor: bruto, motivo: 'usarioOuterRef não é string' };
  }

  const lido = lerUsuario(bruto);
  if (!lido.ok) {
    return { kind: 'ref-invalida', valor: bruto, motivo: `usarioOuterRef ${lido.motivo}` };
  }
  const { id } = lido;

  const clienteIds = porUsuario.get(id) ?? [];
  if (clienteIds.length === 0) return { kind: 'sem-cliente', usuarioId: id };
  if (clienteIds.length > 1) return { kind: 'ambiguo', usuarioId: id, clienteIds };

  const clienteId = clienteIds[0]!;
  return { kind: 'resolvido', de: bruto, para: clienteOuterRefFor(clienteId), clienteId };
}
