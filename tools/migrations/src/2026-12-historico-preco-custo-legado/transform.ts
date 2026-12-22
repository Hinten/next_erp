/**
 * Pure transform for #649: carry the legacy produto price/cost history into the
 * unified `historicoDeModificacoes` feed, then let the legacy rows go.
 *
 * ---- Why convert at all.
 *
 * The legacy Flutter app recorded price changes in
 * `produtos/{id}/historicoDePrecos` (one row per lista per `Produto.save()`), and
 * declared — but never wrote, from any code in `.old` — a sibling
 * `produtos/{id}/historicoDeCusto`. This repo stopped writing both in #643/#645:
 * every produto edit now lands as ONE `historicoDeModificacoes` entry, and the
 * "Histórico de preço/custo" button (`ProdutoHistoryButton`) reads ONLY that
 * collection (`campos array-contains 'precos' | 'custo'`). So after the import
 * every Flutter-era price change is invisible in the app, and a bare purge (the
 * issue's original wording) would delete it outright. Owner decision
 * (2026-12-02): convert first, purge only what was converted.
 *
 * ---- The entry, per legacy row (never grouped).
 *
 * Flutter stamped each row with its OWN `DateTime.now()` in a loop, so the rows
 * of one save do not share an exact timestamp — grouping them back into one
 * "event" would be a guess. One legacy row becomes one entry:
 *
 * | field | from |
 * |---|---|
 * | id / `eventId` | `legado-<colecao>-<legacyId>` — deterministic, so a re-run overwrites itself |
 * | `path` / `subcolecao` / `docId` | the legacy row's own path, collection and id — the shape a subdoc source (`onProdutoExtraDataChanged`) writes |
 * | `kind` | `'update'` |
 * | `campos` | `['precos']` or `['custo']` — {@link CAMPO_HISTORICO_PRECO_CUSTO}, what the button queries |
 * | `changes.precos` | `{ old: {<listaId>: {valor: valorOriginal}} or {}, new: {<listaId>: {valor: valorFinal}} or {} }` |
 * | `changes.custo` | `{ old: null, new: valor }` — the legacy row kept only the NEW cost; nothing is inferred (owner decision) |
 * | `timestamp` | the row's ms epoch × 1000 (`millisToMicros`) — µs, the feed's unit |
 *
 * `usuarioOuterRef` and `expiraEm` are deliberately ABSENT:
 *  - `usuarioOuterRef` absent is the schema's "row predates the field" state —
 *    the actor of a Flutter save is unknown, and `null` would falsely claim a
 *    system write.
 *  - `expiraEm` absent is how `PRODUTO_HISTORY_ROOT.retencao.manter` keeps every
 *    `precos`/`custo` row forever; a stamp would let the TTL policy delete the
 *    history this pass exists to keep.
 *
 * ---- ⚠️ `subcolecao` is the legacy collection on purpose — it blocks Restaurar.
 *
 * `changes.precos` holds ONE lista, not the produto's whole map. The Modificações
 * tab can "Restaurar" a `precos` change by writing `change.old` back as the
 * produto's `precos`, which from a one-lista map would ERASE every other lista's
 * price. `isRevertible` (`apps/web/lib/produtos/revert.ts`) only allows a
 * `subcolecao` of `null`, `extraData` or `imposto`, so naming the legacy
 * collection here disables the button ("Este campo não pode ser restaurado.")
 * with no web change. Never "fix" these entries to `subcolecao: null`.
 *
 * ---- ⚠️ This module does NOT import `historicoPrecoSchema`/`historicoCustoSchema`.
 *
 * #649's code half deletes them. The legacy wire shape is read here with its own
 * narrow readers (facts from `.old`: `models.g.dart:153-200`), so the schemas can
 * go before or after this script runs.
 *
 * ---- Equality.
 *
 * Whether a stored target "is" the planned entry is `valuesEqual`
 * (`@delfrance/core/equality`): structural identity only — same key SET, same
 * primitives, `{}` distinct from `null`, `10` distinct from `10.5`. Nothing is
 * folded: a target that differs in any leaf is rewritten (converter) or kept and
 * reported (purge), never deleted.
 */
import { millisToMicros } from '@delfrance/core/datetime';
import { valuesEqual } from '@delfrance/core/equality';
import { CAMPO_HISTORICO_PRECO_CUSTO } from '@delfrance/schemas';

/** The two legacy subcollections this pass walks, in walk order. */
export const COLECOES_LEGADAS = ['historicoDePrecos', 'historicoDeCusto'] as const;
export type ColecaoLegada = (typeof COLECOES_LEGADAS)[number];

/** The produto-rooted modification history every converted entry lands in. */
export const COLECAO_ALVO = 'historicoDeModificacoes';

/** What `--target` selects. `converter` is the default (no `--target`). */
export const MODOS = ['converter', 'purgar'] as const;
export type Modo = (typeof MODOS)[number];

/**
 * A plausible ms-epoch window: 2000-01-01 … 2100-01-01. Flutter wrote
 * `millisecondsSinceEpoch`, so anything outside is a unit error — seconds land
 * below (~1.7e9), µs above (~1.7e15) — and is refused rather than converted to a
 * date decades away.
 */
const MS_MINIMO = Date.UTC(2000, 0, 1);
const MS_MAXIMO = Date.UTC(2100, 0, 1);

/** Why a legacy row is not converted. */
export type MotivoPulo =
  /** The path is not `produtos/<id>/<colecao>/<id>` — a same-named group elsewhere. */
  | 'fora-de-produtos'
  /** The row is not an object. */
  | 'sem-dados'
  /** `listaDePrecoHistoricoOuterRef` names no lista (`[documents/]listaDePrecos/<id>`). */
  | 'lista-invalida'
  /**
   * The ref is the doubled `documents/listaDePrecos/documents/listaDePrecos/<id>`:
   * the row records a change to a #803 GHOST `precos` key, a price nothing read.
   * See {@link ehListaFantasma}. Kept, never converted (owner decision 2026-12-10).
   */
  | 'lista-fantasma'
  /** A value is present but not a finite number (a string, NaN, a map…). */
  | 'valor-invalido'
  /** No value at all: both price sides null, or a cost row without `valor`. */
  | 'sem-valores'
  /** Both price sides equal — the button's `diffPrecos` would show nothing. */
  | 'sem-mudanca'
  /** `timestamp` is not an integer ms epoch inside {@link MS_MINIMO}…{@link MS_MAXIMO}. */
  | 'sem-timestamp';

/** The `historicoDeModificacoes` entry one legacy row becomes. */
export interface EntradaLegada {
  path: string;
  subcolecao: ColecaoLegada;
  docId: string;
  kind: 'update';
  campos: string[];
  changes: Record<string, { old: unknown; new: unknown }>;
  timestamp: number;
  eventId: string;
}

export type PlanoLinha =
  | { tipo: 'converter'; produtoId: string; alvoId: string; entrada: EntradaLegada }
  /** `produtoId` is `null` only for `fora-de-produtos` (no produto to name). */
  | { tipo: 'pular'; produtoId: string | null; motivo: MotivoPulo };

/** The deterministic target doc id — and `eventId` — of a legacy row. */
export function alvoIdDe(colecao: ColecaoLegada, legacyId: string): string {
  return `legado-${colecao}-${legacyId}`;
}

/** `produtos/<P>/<colecao>/<id>` → its parts, or `null` for any other path. */
export function partesDoCaminho(
  colecao: ColecaoLegada,
  path: string,
): { produtoId: string; legacyId: string } | null {
  const segs = path.split('/');
  if (segs.length !== 4) return null;
  const [raiz, produtoId, sub, legacyId] = segs;
  if (raiz !== 'produtos' || sub !== colecao || !produtoId || !legacyId) return null;
  return { produtoId, legacyId };
}

/**
 * The lista id of `listaDePrecoHistoricoOuterRef`. Flutter wrote
 * `documents/listaDePrecos/<id>` (`OuterRefField.toJson` → `pathWithDocuments`)
 * and parsed it back with `fromPathPrependDocuments`, so the bare
 * `listaDePrecos/<id>` is accepted too. The id is the key the produto's `precos`
 * map uses for that lista (`updatePreco` keys by `tabelaUid.split('/').last`).
 */
export function listaIdDe(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const m = /^(?:documents\/)?listaDePrecos\/([^/]+)$/.exec(raw);
  return m?.[1] ?? null;
}

/**
 * Whether the ref is EXACTLY `documents/listaDePrecos/documents/listaDePrecos/<id>`.
 *
 * Where it comes from (`.old`): `Produto.save()` writes one history row per
 * changed `precos` KEY, with the ref `ListaDePrecos.documents
 * .getReferenceFromId(<key>).docId!.path!` serialised by `pathWithDocuments`
 * (`models.dart:2078-2125`, `database_all/lib/src/types.dart:146-179`). A bare-id
 * key gives the normal `documents/listaDePrecos/<id>`; a key that is itself the
 * path `documents/listaDePrecos/<id>` gives this doubled shape. The one writer of
 * path keys is the Mercado Livre `items_prices` handler
 * (`mercado_livre/lib/src/tasks.dart:2179-2186`, `precos[tabelanormal_path]`) —
 * the #803 ghost key (`2026-08-ml-precos-ghost-keys`), which every legacy reader
 * skipped (`getPrecoPath` reads `precos[path.split('/').last]`).
 *
 * So the last segment does name the lista, but the VALUE is the price ML
 * reported, written only when it differed from the ERP's own price for that lista,
 * onto a key nothing read: it never was that lista's price, and `valorOriginal` is
 * the previous ghost value. Converting it would put ML-reported "changes" into the
 * lista's history beside the real ones, so it is skipped and kept (owner decision
 * 2026-12-10). ⚠️ Exact shape only: a tripled prefix, another collection in
 * between or an empty id matches no known writer and stays `lista-invalida`.
 */
export function ehListaFantasma(raw: unknown): boolean {
  return (
    typeof raw === 'string' &&
    /^documents\/listaDePrecos\/documents\/listaDePrecos\/[^/]+$/.test(raw)
  );
}

/** `undefined`/`null` → `null`; a finite number → itself; anything else → `'invalido'`. */
function lerValor(raw: unknown): number | null | 'invalido' {
  if (raw === undefined || raw === null) return null;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 'invalido';
}

function lerTimestampMs(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return null;
  return raw >= MS_MINIMO && raw < MS_MAXIMO ? raw : null;
}

function ehObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** One side of a converted `precos` change: the one lista, or an empty map. */
function ladoPrecos(listaId: string, valor: number | null): Record<string, { valor: number }> {
  return valor === null ? {} : { [listaId]: { valor } };
}

/**
 * Plan ONE legacy row: the entry it becomes, or why it is skipped. Pure — the
 * path is the only identity it trusts (the row never stores its produto).
 */
export function planLinha(colecao: ColecaoLegada, path: string, data: unknown): PlanoLinha {
  const partes = partesDoCaminho(colecao, path);
  if (partes === null) return { tipo: 'pular', produtoId: null, motivo: 'fora-de-produtos' };
  const { produtoId, legacyId } = partes;
  const pular = (motivo: MotivoPulo): PlanoLinha => ({ tipo: 'pular', produtoId, motivo });

  if (!ehObjeto(data)) return pular('sem-dados');

  let campo: string;
  let mudanca: { old: unknown; new: unknown };
  if (colecao === 'historicoDePrecos') {
    const ref = data.listaDePrecoHistoricoOuterRef;
    if (ehListaFantasma(ref)) return pular('lista-fantasma');
    const listaId = listaIdDe(ref);
    if (listaId === null) return pular('lista-invalida');
    const original = lerValor(data.valorOriginal);
    const final = lerValor(data.valorFinal);
    if (original === 'invalido' || final === 'invalido') return pular('valor-invalido');
    if (original === null && final === null) return pular('sem-valores');
    if (original === final) return pular('sem-mudanca');
    campo = CAMPO_HISTORICO_PRECO_CUSTO.preco;
    mudanca = { old: ladoPrecos(listaId, original), new: ladoPrecos(listaId, final) };
  } else {
    const valor = lerValor(data.valor);
    if (valor === 'invalido') return pular('valor-invalido');
    if (valor === null) return pular('sem-valores');
    campo = CAMPO_HISTORICO_PRECO_CUSTO.custo;
    mudanca = { old: null, new: valor };
  }

  const ms = lerTimestampMs(data.timestamp);
  if (ms === null) return pular('sem-timestamp');

  const alvoId = alvoIdDe(colecao, legacyId);
  return {
    tipo: 'converter',
    produtoId,
    alvoId,
    entrada: {
      path,
      subcolecao: colecao,
      docId: legacyId,
      kind: 'update',
      campos: [campo],
      changes: { [campo]: mudanca },
      timestamp: millisToMicros(ms),
      eventId: alvoId,
    },
  };
}

/** What the run does with one legacy row, in the mode it runs in. */
export type Veredito =
  /** converter: the target is absent or differs — (re)written. */
  | 'convertido'
  /** converter: the target already holds exactly this entry. */
  | 'ja-convertido'
  /** the row is unconvertible ({@link MotivoPulo}) — kept, logged. */
  | 'pulado'
  /** the parent produto does not exist: converter leaves it, purgar DELETES it. */
  | 'orfao'
  /** purgar: the target holds exactly this entry — the legacy row is deleted. */
  | 'purgar'
  /** purgar: no target yet — kept (run the converter first). */
  | 'nao-convertido'
  /** purgar: a target exists but differs from the plan — kept, never deleted. */
  | 'divergente';

export interface Decisao {
  veredito: Veredito;
  acao: 'gravar' | 'apagar' | 'manter';
}

/**
 * Decide one row. `alvo` is the stored target entry's data, `undefined` when the
 * target does not exist (never read for a skipped row or an absent produto).
 *
 * ⚠️ The purge deletes a converted row ONLY when its target is byte-for-byte the
 * entry this transform plans NOW (`valuesEqual`). An absent or differing target
 * keeps the legacy row — the one source the history could still be rebuilt from.
 * The single exception is an ORPHAN (its produto is gone): there is nothing to
 * convert it into, no screen can reach it, and the produto delete cascade would
 * have removed it had it run in this project.
 */
export function decidir(
  modo: Modo,
  plano: PlanoLinha,
  produtoExiste: boolean,
  alvo: unknown,
): Decisao {
  // A path outside `produtos/` names no produto to be an orphan of.
  if (plano.produtoId === null) return { veredito: 'pulado', acao: 'manter' };
  if (!produtoExiste) {
    return { veredito: 'orfao', acao: modo === 'purgar' ? 'apagar' : 'manter' };
  }
  if (plano.tipo === 'pular') return { veredito: 'pulado', acao: 'manter' };

  const igual = alvo !== undefined && valuesEqual(alvo, plano.entrada);
  if (modo === 'converter') {
    return igual
      ? { veredito: 'ja-convertido', acao: 'manter' }
      : { veredito: 'convertido', acao: 'gravar' };
  }
  if (alvo === undefined) return { veredito: 'nao-convertido', acao: 'manter' };
  return igual
    ? { veredito: 'purgar', acao: 'apagar' }
    : { veredito: 'divergente', acao: 'manter' };
}

/**
 * `--target` → the mode. None → `converter`; exactly one known mode otherwise.
 * Both at once is refused: the purge must read targets the converter has already
 * COMMITTED, so they are two runs, in order.
 */
export function resolverModo(targets: readonly string[]): Modo | { erro: string } {
  if (targets.length === 0) return 'converter';
  const desconhecidos = targets.filter((t) => !(MODOS as readonly string[]).includes(t));
  if (desconhecidos.length > 0) {
    return {
      erro: `--target desconhecido: ${desconhecidos.join(', ')} (use ${MODOS.join(' | ')})`,
    };
  }
  if (targets.length > 1) {
    return { erro: '--target aceita UM modo por execução: converter primeiro, purgar depois' };
  }
  return targets[0] as Modo;
}
