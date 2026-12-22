import {
  idFromRefOrNull,
  parseFakePath,
  parseRef,
  remakeFakePath,
  toDocPathOrNull,
} from '@delfrance/schemas';

/**
 * Pure decision for the `produtos.grupoDeVariacoesUid[]` rewrite. No Firestore
 * here — `migrate.ts` does the I/O, and
 * `tools/migrations/grupo-variacoes-uid.README.md` is the runbook.
 *
 * ## Why this exists
 *
 * This app stores a BARE group doc id in every `grupoDeVariacoesUid` entry
 * (`sortGrupoUids` in `@delfrance/schemas`), and its readers hand the entry to
 * `grupoDeVariacoesCollection.docRef(db, {}, uid)`. The imported legacy corpus
 * holds PATHS there too: `audit:outer-ref` counted, on the production copy
 * (2026-12-09), 23,731 entries `grupoDeVariacoes/<id>` and 8,947 with a
 * leading `/`. A path entry makes the docRef `grupoDeVariacoes/grupoDeVariacoes/<id>`
 * — three segments — and the pedido editor crashes with `Invalid document
 * reference`. One rewrite of the stored data, not a dual-shape read
 * (root `CLAUDE.md`: "one-time migration, do not migrate gradually").
 *
 * ## What an entry becomes
 *
 * - A string with no `/` is already the bare form and stays byte-identical —
 *   whitespace included (`idFromRefOrNull` preserves it, and this pass folds
 *   nothing it was not asked to).
 * - A path whose document is a ROOT `grupoDeVariacoes/<id>`, in any of the
 *   tolerated spellings (`grupoDeVariacoes/<id>`, `/grupoDeVariacoes/<id>`,
 *   `documents/grupoDeVariacoes/<id>`, `/documents/grupoDeVariacoes/<id>`,
 *   doubled separators), becomes `idFromRefOrNull(entry)` — the `<id>`.
 * - Anything else stays EXACTLY as stored, in its position, and is reported
 *   as an entry skip with its reason: a non-string, an empty string, an odd
 *   segment count, an id spelled `null`/`undefined`, a document of another
 *   collection, or a `grupoDeVariacoes` below another document.
 *
 * Order is preserved. The ONE entry this pass removes is a repeat of an id
 * already earlier in the result — `grupoDeVariacoes/X` next to
 * `/grupoDeVariacoes/X` would otherwise become `X`, `X`. The first occurrence
 * keeps its place, and every removed repeat is logged with its stored index and
 * value ({@link PlanoGrupos.removidas}), so nothing is dropped silently. Why:
 * `ProdutoVariacaoLabel` renders one name per entry (the group shows twice, and
 * React warns on the duplicate key), every other reader already collapses
 * repeats through a `Set` or `sortGrupoUids`, and the app's own save path
 * (`sortGrupoUids` in the produto editor) writes the array de-duped — so this is
 * the shape the next save would write anyway. The comparison is the exact id:
 * `Size`, `SIZE` and ` SIZE` are three different group docs and all stay. An
 * entry left as stored is never compared, so it is never removed.
 */

/** The collection whose bare ids this field holds. */
export const COLECAO_GRUPO = 'grupoDeVariacoes';

/** The field this pass rewrites. */
export const CAMPO = 'grupoDeVariacoesUid';

/** Why one entry was left exactly as stored. Each reaches the `out/` log. */
export const MOTIVO_ENTRADA = {
  /** Not a string (a number, a map, `null`). */
  naoTexto: 'nao-texto',
  /** No document id can be read from it: `''`, `/`, an odd segment count. */
  semId: 'sem-id',
  /** A document path of another collection — not a group ref. */
  outraColecao: 'outra-colecao',
  /** `…/<doc>/grupoDeVariacoes/<id>`: a subcollection, not the root group. */
  subcolecao: 'subcolecao',
} as const satisfies Record<string, string>;

export type MotivoEntrada = (typeof MOTIVO_ENTRADA)[keyof typeof MOTIVO_ENTRADA];

/** How one stored entry is spelled — the census key, and what decides the write. */
export const FORMA_ENTRADA = {
  /** No `/`: the bare id this app writes. Left alone. */
  id: 'id',
  /** `grupoDeVariacoes/<id>`. Rewritten. */
  nua: 'nua',
  /** `documents/grupoDeVariacoes/<id>`. Rewritten. */
  canonica: 'canonica',
  /** `/grupoDeVariacoes/<id>` or `/documents/grupoDeVariacoes/<id>`. Rewritten. */
  barraInicial: 'barra-inicial',
  /** A root group path with doubled or trailing separators. Rewritten. */
  irregular: 'irregular',
  ...MOTIVO_ENTRADA,
} as const satisfies Record<string, string>;

export type FormaEntrada = (typeof FORMA_ENTRADA)[keyof typeof FORMA_ENTRADA];

/** The spellings of a root group path — every one is rewritten to its id. */
type FormaCaminho =
  | typeof FORMA_ENTRADA.nua
  | typeof FORMA_ENTRADA.canonica
  | typeof FORMA_ENTRADA.barraInicial
  | typeof FORMA_ENTRADA.irregular;

export type DecisaoEntrada =
  | { readonly acao: 'manter'; readonly forma: typeof FORMA_ENTRADA.id; readonly id: string }
  | { readonly acao: 'reescrever'; readonly forma: FormaCaminho; readonly id: string }
  | { readonly acao: 'pular'; readonly forma: MotivoEntrada; readonly motivo: MotivoEntrada };

const pular = (motivo: MotivoEntrada): DecisaoEntrada => ({ acao: 'pular', forma: motivo, motivo });

/**
 * Ids a legacy writer produced by interpolating a missing value. Rewriting
 * `grupoDeVariacoes/null` to `null` would turn a visible path into a plausible
 * id that names no group, so such an entry is left as stored and reported.
 */
const IDS_INTERPOLADOS: ReadonlySet<string> = new Set(['null', 'undefined']);

/** What the decision does with ONE stored `grupoDeVariacoesUid` entry. */
export function decidirEntrada(raw: unknown): DecisaoEntrada {
  if (typeof raw !== 'string') return pular(MOTIVO_ENTRADA.naoTexto);
  if (!raw.includes('/')) {
    return raw === ''
      ? pular(MOTIVO_ENTRADA.semId)
      : { acao: 'manter', forma: FORMA_ENTRADA.id, id: raw };
  }
  // `toDocPathOrNull` refuses an odd segment count (`grupoDeVariacoes`,
  // `grupoDeVariacoes/g/variacoes`), so what passes always names a document.
  const docPath = toDocPathOrNull(raw);
  const id = idFromRefOrNull(raw);
  if (docPath === null || id === null || IDS_INTERPOLADOS.has(id)) {
    return pular(MOTIVO_ENTRADA.semId);
  }
  if (parseRef(docPath).collection !== COLECAO_GRUPO) return pular(MOTIVO_ENTRADA.outraColecao);
  if (docPath.split('/').length !== 2) return pular(MOTIVO_ENTRADA.subcolecao);
  return { acao: 'reescrever', forma: formaDoCaminho(raw, id), id };
}

function formaDoCaminho(raw: string, id: string): FormaCaminho {
  if (raw === `${COLECAO_GRUPO}/${id}`) return FORMA_ENTRADA.nua;
  if (raw === `documents/${COLECAO_GRUPO}/${id}`) return FORMA_ENTRADA.canonica;
  if (raw === `/${COLECAO_GRUPO}/${id}` || raw === `/documents/${COLECAO_GRUPO}/${id}`) {
    return FORMA_ENTRADA.barraInicial;
  }
  return FORMA_ENTRADA.irregular;
}

/** One entry the plan left as stored, with its position in the array. */
export interface EntradaPulada {
  readonly indice: number;
  readonly valor: unknown;
  readonly motivo: MotivoEntrada;
}

/** A repeat of an id already earlier in the result, removed. Logged. */
export interface EntradaRemovida {
  readonly indice: number;
  readonly valor: string;
  readonly id: string;
}

/** The `out/` reason of a removed repeat. */
export const MOTIVO_REMOVIDA = 'duplicata-removida';

/** Why a whole produto gets no write. */
export const MOTIVO_DOC = {
  /** The key is absent — the overwhelming majority of produtos. Not logged. */
  ausente: 'ausente',
  /** A stored `null`. Not logged. */
  nulo: 'nulo',
  /** Not an array (a string, a map). Logged: no reader expects it. */
  naoLista: 'nao-lista',
  /** No path to rewrite and no repeat to remove. Not logged. */
  semCaminho: 'sem-caminho',
} as const satisfies Record<string, string>;

export type MotivoDoc = (typeof MOTIVO_DOC)[keyof typeof MOTIVO_DOC];

export interface PlanoGrupos {
  readonly acao: 'reescrever' | 'pular';
  /** Set when `acao === 'pular'`. */
  readonly motivo: MotivoDoc | null;
  /** The stored value, verbatim. */
  readonly de: unknown;
  /** The array to write — `de`'s order, minus {@link removidas}. `null` when skipped. */
  readonly para: readonly unknown[] | null;
  /** Every entry's spelling, in array order (empty when the value is no array). */
  readonly formas: readonly FormaEntrada[];
  /** Entries left as stored, to log as skips (reported even when no write). */
  readonly pulas: readonly EntradaPulada[];
  /** Repeats removed from the result, in stored order (logged). */
  readonly removidas: readonly EntradaRemovida[];
}

/**
 * Decide what to do with one produto. **Idempotent by construction**: a write
 * needs a path entry or a repeated id, and it writes neither — so a second run
 * over the result plans nothing. That matters because the
 * legacy app keeps writing the source project until the window switches it
 * off: an early run is a rehearsal, the authoritative run is inside the window.
 */
export function planejarGrupos(data: Readonly<Record<string, unknown>>): PlanoGrupos {
  const de = data[CAMPO];
  const sem = (motivo: MotivoDoc): PlanoGrupos => ({
    acao: 'pular',
    motivo,
    de,
    para: null,
    formas: [],
    pulas: [],
    removidas: [],
  });
  if (!(CAMPO in data)) return sem(MOTIVO_DOC.ausente);
  if (de === null) return sem(MOTIVO_DOC.nulo);
  if (!Array.isArray(de)) return sem(MOTIVO_DOC.naoLista);

  const para: unknown[] = [];
  const formas: FormaEntrada[] = [];
  const pulas: EntradaPulada[] = [];
  const removidas: EntradaRemovida[] = [];
  const vistos = new Set<string>();
  let reescritas = 0;
  de.forEach((raw: unknown, indice) => {
    const d = decidirEntrada(raw);
    formas.push(d.forma);
    if (d.acao === 'pular') {
      pulas.push({ indice, valor: raw, motivo: d.motivo });
      para.push(raw);
      return;
    }
    // Exact-id comparison, no fold (see the module header).
    if (vistos.has(d.id)) {
      removidas.push({ indice, valor: raw as string, id: d.id });
      return;
    }
    vistos.add(d.id);
    if (d.acao === 'reescrever') reescritas += 1;
    para.push(d.id);
  });

  if (reescritas === 0 && removidas.length === 0) {
    return {
      acao: 'pular',
      motivo: MOTIVO_DOC.semCaminho,
      de,
      para: null,
      formas,
      pulas,
      removidas,
    };
  }
  return { acao: 'reescrever', motivo: null, de, para, formas, pulas, removidas };
}

/**
 * The ONLY field {@link planejarGrupos} reads — the write walk's `.select()`.
 * A projected snapshot keeps an absent key absent and a stored `null` present,
 * so the plan decides exactly as on the full document. `transform.test.ts`
 * proxies the input and fails if the plan reads anything else.
 */
export const PLAN_FIELDS = [CAMPO] as const;

/* -------------------------------------------------------------------------- */
/*            Census of the two sibling fields (--report-only, no write)      */
/* -------------------------------------------------------------------------- */

/**
 * The fields the `--report-only` census reads: the rewritten one, plus the two
 * siblings `audit:outer-ref` flagged, `variacoesUid[]` and
 * `fotos[].variantePath`. `fotos` is projected whole — a select cannot reach
 * into array elements — and its entries are small maps.
 */
export const CENSO_FIELDS = [CAMPO, 'variacoesUid', 'fotos'] as const;

/**
 * How a variant fake path is spelled. The canonical one is
 * `documents/grupoDeVariacoes/<g>/variacoes/<v>` (`varianteFakePath`); every
 * reader in the repo goes through `parseFakePath` / `remakeFakePath`, which
 * read the 3rd-from-last and the last segment of ANY of these.
 */
export const FORMA_FAKE_PATH = {
  canonica: 'canonica',
  /** `grupoDeVariacoes/<g>/variacoes/<v>` — no `documents/`. */
  semDocuments: 'sem-documents',
  /** `/documents/…` or `/grupoDeVariacoes/…`. */
  barraInicial: 'barra-inicial',
  /** `parseFakePath` resolves it, but it is not the `grupoDeVariacoes/…/variacoes/…` shape. */
  outraResolvivel: 'outra-resolvivel',
  /** `parseFakePath` returns `null`: fewer than three segments (a bare id, say). */
  irresolvivel: 'irresolvivel',
  /** `''`. */
  vazia: 'vazia',
  /** Not a string. */
  naoTexto: 'nao-texto',
} as const satisfies Record<string, string>;

export type FormaFakePath = (typeof FORMA_FAKE_PATH)[keyof typeof FORMA_FAKE_PATH];

const FAKE_PATH = /^(\/)?(documents\/)?grupoDeVariacoes\/[^/]+\/variacoes\/[^/]+$/;

/** Classify one `variacoesUid[]` / `fotos[].variantePath` value. */
export function classificarFakePath(raw: unknown): FormaFakePath {
  if (typeof raw !== 'string') return FORMA_FAKE_PATH.naoTexto;
  if (raw === '') return FORMA_FAKE_PATH.vazia;
  const m = FAKE_PATH.exec(raw);
  if (m) {
    if (m[1] !== undefined) return FORMA_FAKE_PATH.barraInicial;
    return m[2] !== undefined ? FORMA_FAKE_PATH.canonica : FORMA_FAKE_PATH.semDocuments;
  }
  return parseFakePath(raw) === null
    ? FORMA_FAKE_PATH.irresolvivel
    : FORMA_FAKE_PATH.outraResolvivel;
}

/** One sibling value worth a human's look: anything not canonical. */
export interface AchadoCenso {
  readonly campo: string;
  readonly valor: unknown;
  readonly forma: FormaFakePath;
}

/** Counts across the whole walk. */
export class Censo {
  docs = 0;
  /** `grupoDeVariacoesUid` entries by spelling. */
  readonly grupos = new Map<FormaEntrada, number>();
  /** `grupoDeVariacoesUid` documents by plan outcome. */
  readonly gruposDocs = new Map<string, number>();
  /** Produtos the rewrite would remove a repeated id from. */
  gruposComDuplicata = 0;
  readonly variacoesUid = new Map<FormaFakePath, number>();
  /**
   * Produtos whose `variacoesUid` names one variant twice once each entry is
   * canonicalized (`remakeFakePath`, the raw string when it cannot) — e.g. the
   * canonical and the `documents/`-less spelling side by side. `sameCombo`
   * compares raw LENGTHS first, so such a child stops matching its siblings.
   */
  variacoesComRepeticao = 0;
  readonly variantePath = new Map<FormaFakePath, number>();
  /** `fotos` entries with no `variantePath` at all (absent or `null`). */
  fotosSemVariante = 0;

  /** Count one produto; returns the sibling values that are not canonical. */
  somar(data: Readonly<Record<string, unknown>>): AchadoCenso[] {
    this.docs += 1;
    const plano = planejarGrupos(data);
    somar(this.gruposDocs, plano.acao === 'reescrever' ? 'reescrever' : `pular:${plano.motivo}`);
    for (const f of plano.formas) somar(this.grupos, f);
    if (plano.removidas.length > 0) this.gruposComDuplicata += 1;

    const achados: AchadoCenso[] = [];
    const variacoes = data.variacoesUid;
    if (Array.isArray(variacoes)) {
      const chaves = new Set<unknown>();
      let repetiu = false;
      variacoes.forEach((v: unknown, i) => {
        const chave = typeof v === 'string' ? (remakeFakePath(v) ?? v) : v;
        if (chaves.has(chave)) repetiu = true;
        chaves.add(chave);
        const forma = classificarFakePath(v);
        somar(this.variacoesUid, forma);
        if (forma !== FORMA_FAKE_PATH.canonica) {
          achados.push({ campo: `variacoesUid[${i}]`, valor: v, forma });
        }
      });
      if (repetiu) this.variacoesComRepeticao += 1;
    }
    const fotos = data.fotos;
    if (Array.isArray(fotos)) {
      fotos.forEach((foto: unknown, i) => {
        const v = ehMapa(foto) ? foto.variantePath : undefined;
        if (v === undefined || v === null) {
          this.fotosSemVariante += 1;
          return;
        }
        const forma = classificarFakePath(v);
        somar(this.variantePath, forma);
        if (forma !== FORMA_FAKE_PATH.canonica) {
          achados.push({ campo: `fotos[${i}].variantePath`, valor: v, forma });
        }
      });
    }
    return achados;
  }

  /** The operator-facing summary lines — counts only, never a value. */
  linhas(): string[] {
    const fmt = (m: ReadonlyMap<string, number>) =>
      [...m.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([k, n]) => `${k}=${n}`)
        .join(' · ') || '(none)';
    return [
      `produtos lidos: ${this.docs}`,
      `grupoDeVariacoesUid — produtos: ${fmt(this.gruposDocs)}`,
      `grupoDeVariacoesUid — entradas: ${fmt(this.grupos)}`,
      `grupoDeVariacoesUid — produtos com id repetido (removido): ${this.gruposComDuplicata}`,
      `variacoesUid — entradas: ${fmt(this.variacoesUid)}`,
      `variacoesUid — produtos com variante repetida: ${this.variacoesComRepeticao}`,
      `fotos[].variantePath — valores: ${fmt(this.variantePath)} · sem variantePath=${this.fotosSemVariante}`,
    ];
  }
}

function somar<K>(m: Map<K, number>, k: K): void {
  m.set(k, (m.get(k) ?? 0) + 1);
}

function ehMapa(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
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
 * True for a gRPC NOT_FOUND — the one fault `migrate.ts` turns into a logged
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
 * started gets no row — the caller rethrows and the runner's `aborted` record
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
