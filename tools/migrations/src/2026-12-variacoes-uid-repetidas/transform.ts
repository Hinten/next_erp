import { parseFakePath, remakeFakePath } from '@delfrance/schemas';

/**
 * Pure decision for removing repeated variants from `produtos.variacoesUid[]`.
 * No Firestore here: `migrate.ts` does the I/O, and
 * `tools/migrations/variacoes-uid-repetidas.README.md` is the runbook.
 *
 * ## Why this exists
 *
 * `variacoesUid` names a child's variant combination, one fake path per grupo
 * (`documents/grupoDeVariacoes/<g>/variacoes/<v>`). Every importer recognizes
 * an existing child by `sameCombo(stored, combo)`, which compares the two
 * arrays' RAW LENGTHS first and then checks that each stored entry is in the
 * combo's set. When a produto names one variant twice (the census of
 * `migrate:grupo-variacoes-uid --report-only` found 29 on the production copy,
 * 2026-12-10), that comparison goes wrong both ways:
 *
 * - **A miss.** A one-grupo child `[X, X']` (two spellings of one variant) has
 *   length 2, the combo `[X]` has length 1, so the child is never recognized,
 *   and the import treats the variation as unknown.
 * - **A false match.** Against a combo of the SAME length, `[X, X']` matches
 *   `[X, Y]`: both of its entries are in `{X, Y}`. The importer can bind the
 *   variation `X + Y` to a child that is only `X`.
 *
 * The web editor's save (`normalizeVariacoesUid`) already removes repeats, so
 * one save from the app would fix such a produto. This pass does the same once,
 * for the whole imported corpus, instead of waiting for someone to open each one.
 *
 * ## What "the same variant" means
 *
 * {@link chaveVariante}: `remakeFakePath(entry) ?? entry`, **`sameCombo`'s own
 * key**, so this pass removes exactly what that reader would count twice.
 * `parseFakePath` reads the 3rd-from-last and the last segment, so
 * `documents/…`, the form without `documents/`, a leading `/` and doubled
 * separators all name the same `(grupo, variante)`. An entry `parseFakePath`
 * cannot read is compared as the exact stored string. A non-string is never
 * compared, so it is never removed.
 *
 * Nothing else is folded: `V` and `v`, `V` and `V `, are different variant ids.
 * And `G1/variacoes/V` next to `G2/variacoes/V` is NOT a repeat: every reader
 * keys on the grupo too, so those are two variants and both stay (logged for a
 * person, see {@link PlanoVariacoes.emDoisGrupos}).
 *
 * ## What is removed, and what goes to a person
 *
 * A later entry with the key of an earlier one is a repeat. Order is kept, and
 * the FIRST entry keeps its stored spelling: this pass removes, it never
 * rewrites (the spelling is `outer-ref-formato`'s job).
 *
 * But the key folds the collection segments away, so two entries can share a
 * key while their paths name different documents:
 * `documents/grupoDeVariacoes/G/variacoes/V` and
 * `documents/produtos/G/variacoes/V`. Every reader treats them as one variant,
 * yet which one the writer meant is not knowable from here. When a repeat's
 * path differs from the first entry's by more than spelling
 * ({@link mesmoDocumento}), the whole produto is left as stored and logged
 * `repeticao-divergente` for a person.
 */

/** The field this pass rewrites. */
export const CAMPO = 'variacoesUid';

/**
 * What "the same variant" means: the key `sameCombo` compares with
 * (`remakeFakePath(u) ?? u`). `null` for a non-string, which is never compared.
 *
 * A string `parseFakePath` cannot read has fewer than three segments, so its
 * key (the raw string) can never equal a canonical path, which has five.
 */
export function chaveVariante(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  return remakeFakePath(raw) ?? raw;
}

/**
 * The path's segments with the spelling folded away: empty segments (a leading,
 * trailing or doubled `/`) and ONE leading `documents` marker. The same fold as
 * `toOuterRef` in `@delfrance/schemas`, without its even-segment demand, since a
 * variant fake path that is not well formed still has to be compared.
 */
function segmentos(raw: string): string {
  const segs = raw.split('/').filter((s) => s.length > 0);
  if (segs[0] === 'documents') segs.shift();
  return segs.join('/');
}

/**
 * Do two entries with the same {@link chaveVariante} name the same document,
 * differing only in spelling? `false` means a person must look.
 *
 * Equal: `documents/grupoDeVariacoes/G/variacoes/V` ≡ `grupoDeVariacoes/G/variacoes/V`
 * ≡ `/documents/grupoDeVariacoes/G/variacoes/V` ≡ `documents//grupoDeVariacoes/G/variacoes/V/`.
 * Distinct: another collection (`documents/produtos/G/variacoes/V`), another
 * subcollection (`…/G/variantes/V`), a deeper path, a doubled `documents/`.
 */
export function mesmoDocumento(a: string, b: string): boolean {
  return segmentos(a) === segmentos(b);
}

/** A repeat removed from the result. `primeiro` is the entry it repeats. */
export interface EntradaRepetida {
  readonly indice: number;
  readonly valor: string;
  readonly primeiroIndice: number;
  readonly primeiroValor: string;
}

/** Why a whole produto gets no write. */
export const MOTIVO_DOC = {
  /** The key is absent. Not logged. */
  ausente: 'ausente',
  /** A stored `null`. Not logged. */
  nulo: 'nulo',
  /** Not an array. Logged. */
  naoLista: 'nao-lista',
  /** No repeat to remove. Not logged. */
  semRepeticao: 'sem-repeticao',
  /** A repeat whose path names another document. Logged, for a person. */
  repeticaoDivergente: 'repeticao-divergente',
} as const satisfies Record<string, string>;

export type MotivoDoc = (typeof MOTIVO_DOC)[keyof typeof MOTIVO_DOC];

/** The `out/` reason of a removed repeat. */
export const MOTIVO_REMOVIDA = 'repeticao-removida';

/** The `out/` reason of a variant id named under two grupos (not a repeat). */
export const MOTIVO_EM_DOIS_GRUPOS = 'variante-em-dois-grupos';

export interface PlanoVariacoes {
  readonly acao: 'reescrever' | 'pular';
  /** Set when `acao === 'pular'`. */
  readonly motivo: MotivoDoc | null;
  /** The stored value, verbatim. */
  readonly de: unknown;
  /** The array to write: `de`'s order minus {@link removidas}. `null` when skipped. */
  readonly para: readonly unknown[] | null;
  /** Repeats that differ only in spelling. Removed when `acao === 'reescrever'`. */
  readonly removidas: readonly EntradaRepetida[];
  /** Repeats whose path names another document. Any of them skips the produto. */
  readonly divergentes: readonly EntradaRepetida[];
  /**
   * Variant ids named under two or more grupos (`G1/variacoes/V`, `G2/variacoes/V`).
   * NOT a repeat: every reader keys on the grupo too, so nothing is removed.
   * Reported because a variant id normally lives in one grupo, and a person can
   * tell from the grupos which entry is right.
   */
  readonly emDoisGrupos: readonly string[];
}

/**
 * Decide what to do with one produto. **Idempotent by construction**: a write
 * needs a removable repeat, and the written array has none, so a second run
 * plans nothing for it. A `repeticao-divergente` produto is never written, so
 * every run reports it again until a person fixes it.
 */
export function planejarVariacoes(data: Readonly<Record<string, unknown>>): PlanoVariacoes {
  const de = data[CAMPO];
  const sem = (motivo: MotivoDoc): PlanoVariacoes => ({
    acao: 'pular',
    motivo,
    de,
    para: null,
    removidas: [],
    divergentes: [],
    emDoisGrupos: [],
  });
  if (!(CAMPO in data)) return sem(MOTIVO_DOC.ausente);
  if (de === null) return sem(MOTIVO_DOC.nulo);
  if (!Array.isArray(de)) return sem(MOTIVO_DOC.naoLista);

  const para: unknown[] = [];
  const removidas: EntradaRepetida[] = [];
  const divergentes: EntradaRepetida[] = [];
  const primeiroDe = new Map<string, number>();
  de.forEach((raw: unknown, indice) => {
    const chave = chaveVariante(raw);
    if (chave === null) {
      para.push(raw);
      return;
    }
    const primeiroIndice = primeiroDe.get(chave);
    if (primeiroIndice === undefined) {
      primeiroDe.set(chave, indice);
      para.push(raw);
      return;
    }
    // Both are strings: only a string has a key.
    const valor = raw as string;
    const primeiroValor = de[primeiroIndice] as string;
    const entrada = { indice, valor, primeiroIndice, primeiroValor };
    if (mesmoDocumento(primeiroValor, valor)) removidas.push(entrada);
    else divergentes.push(entrada);
  });
  const emDoisGrupos = variantesEmDoisGrupos(de);

  const base = { de, removidas, divergentes, emDoisGrupos };
  if (divergentes.length > 0) {
    return { acao: 'pular', motivo: MOTIVO_DOC.repeticaoDivergente, para: null, ...base };
  }
  if (removidas.length === 0) {
    return { acao: 'pular', motivo: MOTIVO_DOC.semRepeticao, para: null, ...base };
  }
  return { acao: 'reescrever', motivo: null, para, ...base };
}

/** Variant ids `parseFakePath` reads under two or more grupos, in first-seen order. */
function variantesEmDoisGrupos(de: readonly unknown[]): string[] {
  const grupos = new Map<string, Set<string>>();
  for (const raw of de) {
    if (typeof raw !== 'string') continue;
    const p = parseFakePath(raw);
    if (p === null) continue;
    const s = grupos.get(p.varianteId) ?? new Set<string>();
    s.add(p.grupoId);
    grupos.set(p.varianteId, s);
  }
  return [...grupos.entries()].filter(([, s]) => s.size > 1).map(([v]) => v);
}

/**
 * The ONLY field {@link planejarVariacoes} reads: the walk's `.select()`. A
 * projected snapshot keeps an absent key absent and a stored `null` present,
 * so the plan decides exactly as on the full document. `transform.test.ts`
 * proxies the input and fails if the plan reads anything else.
 */
export const PLAN_FIELDS = [CAMPO] as const;

/* -------------------------------------------------------------------------- */
/*                         Census (--report-only, no write)                    */
/* -------------------------------------------------------------------------- */

/** Counts across the whole walk. */
export class Censo {
  docs = 0;
  /** Produtos by plan outcome (`reescrever` or `pular:<motivo>`). */
  readonly produtos = new Map<string, number>();
  /** Repeats the pass would remove. */
  repeticoesRemovidas = 0;
  /** Produtos with a variant id under two grupos. */
  emDoisGrupos = 0;
  /**
   * Produtos with a non-string entry stored twice (two `null`s, say). Never
   * removed: no reader compares a non-string. The `grupo-variacoes-uid` census
   * counts these in its "variante repetida" line, this one does not.
   */
  naoTextoRepetido = 0;

  somar(plano: PlanoVariacoes): void {
    this.docs += 1;
    somar(this.produtos, plano.acao === 'reescrever' ? 'reescrever' : `pular:${plano.motivo}`);
    if (plano.acao === 'reescrever') this.repeticoesRemovidas += plano.removidas.length;
    if (plano.emDoisGrupos.length > 0) this.emDoisGrupos += 1;
    if (Array.isArray(plano.de) && temNaoTextoRepetido(plano.de)) this.naoTextoRepetido += 1;
  }

  /** Produtos naming one variant twice: the `grupo-variacoes-uid` census line, strings only. */
  get comRepeticao(): number {
    return (
      (this.produtos.get('reescrever') ?? 0) +
      (this.produtos.get(`pular:${MOTIVO_DOC.repeticaoDivergente}`) ?? 0)
    );
  }

  /** The operator-facing summary lines: counts only, never a value. */
  linhas(): string[] {
    const fmt =
      [...this.produtos.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([k, n]) => `${k}=${n}`)
        .join(' · ') || '(none)';
    return [
      `produtos lidos: ${this.docs}`,
      `variacoesUid — produtos: ${fmt}`,
      `variacoesUid — produtos com variante repetida: ${this.comRepeticao} ` +
        `(${this.produtos.get('reescrever') ?? 0} removíveis, ` +
        `${this.produtos.get(`pular:${MOTIVO_DOC.repeticaoDivergente}`) ?? 0} para uma pessoa)`,
      `variacoesUid — repetições a remover: ${this.repeticoesRemovidas}`,
      `variacoesUid — produtos com variante em dois grupos (não é repetição): ${this.emDoisGrupos}`,
      `variacoesUid — produtos com valor não-texto repetido (nunca removido): ${this.naoTextoRepetido}`,
    ];
  }
}

function somar<K>(m: Map<K, number>, k: K): void {
  m.set(k, (m.get(k) ?? 0) + 1);
}

/** A primitive non-string stored twice (`null`, `7`). Maps are never equal. */
function temNaoTextoRepetido(de: readonly unknown[]): boolean {
  const vistos = new Set<unknown>();
  for (const v of de) {
    if (typeof v === 'string' || (typeof v === 'object' && v !== null)) continue;
    if (vistos.has(v)) return true;
    vistos.add(v);
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/*                         Guarded-write verdicts + log                       */
/* -------------------------------------------------------------------------- */

/** What became of one guarded write. Every value reaches the `out/` log. */
export const WRITE_VERDICT = {
  /** The write landed (or, in dry-run, would land). Logged as a `change`. */
  landed: 'landed',
  /** The `lastUpdateTime` precondition failed: someone wrote the produto after the read. */
  changedSinceRead: 'changed-since-read',
  /** The produto no longer exists (gRPC NOT_FOUND). */
  deleted: 'deleted',
} as const satisfies Record<string, string>;

export type WriteVerdict = (typeof WRITE_VERDICT)[keyof typeof WRITE_VERDICT];

/** gRPC status NOT_FOUND. */
export const GRPC_NOT_FOUND = 5;

/**
 * True for a gRPC NOT_FOUND, the one fault `migrate.ts` turns into a logged
 * skip. A NUMERIC code check (root `CLAUDE.md` rule 6): every other error, a
 * string `'5'` included, is rethrown by the caller.
 */
export function isNotFound(err: unknown): boolean {
  return (
    typeof err === 'object' && err !== null && (err as { code?: unknown }).code === GRPC_NOT_FOUND
  );
}

/** One planned write, in the order the walk read it. */
export interface PendingWrite {
  readonly path: string;
  readonly de: unknown;
  readonly para: readonly unknown[];
  readonly removidas: readonly EntradaRepetida[];
}

/**
 * The value of one `repeticao-removida` row: the removed entry, the entry it
 * repeats, and the whole array before and after, so each row stands alone.
 */
export function linhaDaRemovida(w: PendingWrite, r: EntradaRepetida): Record<string, unknown> {
  return {
    removida: r.valor,
    repeteIndice: r.primeiroIndice,
    repeteValor: r.primeiroValor,
    de: w.de,
    para: w.para,
  };
}

export type LogRow =
  | { readonly kind: 'change'; readonly path: string; readonly from: unknown; readonly to: unknown }
  | {
      readonly kind: 'skip';
      readonly path: string;
      readonly value: unknown;
      readonly reason: Exclude<WriteVerdict, 'landed'>;
    };

/**
 * A page's guarded-write outcomes as log rows, in INPUT order. A `change` row
 * exists only for a write that landed; a lost precondition or a deleted produto
 * is a `skip` carrying the array NOT written; a write that failed or never
 * started gets no row. The caller rethrows, the runner's `aborted` record
 * covers it, and the idempotent re-run picks it up.
 */
export function logRowsInInputOrder(
  pending: readonly PendingWrite[],
  resultados: ReadonlyArray<PromiseSettledResult<WriteVerdict> | undefined>,
): LogRow[] {
  const rows: LogRow[] = [];
  pending.forEach((w, i) => {
    const r = resultados[i];
    if (r === undefined || r.status === 'rejected') return;
    if (r.value === WRITE_VERDICT.landed) {
      rows.push({ kind: 'change', path: w.path, from: w.de, to: w.para });
    } else {
      rows.push({ kind: 'skip', path: w.path, value: w.para, reason: r.value });
    }
  });
  return rows;
}
