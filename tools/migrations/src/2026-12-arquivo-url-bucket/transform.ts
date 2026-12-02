/**
 * Pure transform for the `arquivos.url` rewrite (ADR 0013 Phase 2 step 4). No
 * Firestore or Storage here — see `migrate.ts` for the IO and
 * `tools/migrations/arquivo-url-bucket.README.md` for the runbook.
 *
 * ## Why this exists
 *
 * Every reader in this app — 12 browser surfaces, plus the WhatsApp, Mercado
 * Livre and Shopee backends — uses the stored `arquivo.url` AS the download URL.
 * A legacy URL is unusable for two independent reasons:
 *
 * 1. **It names the legacy bucket.** The window copies the objects into the new
 *    project's default bucket (`<project>.firebasestorage.app`) with Storage
 *    Transfer, but the URL bakes the old bucket name in.
 * 2. **It never carried a download token.** The Flutter upload helper rebuilt
 *    the URL with `Uri.replace(queryParameters: {'alt': 'media'})`, which drops
 *    `&token=` (`.old/packages/backend/storage/storage/lib/src/utils.dart`). The
 *    legacy app never noticed: it never displayed `Arquivo.url`, and called
 *    `getDownloadURL()` at render time instead. Without a token the request is
 *    checked against Storage rules, which a plain `<img>` cannot satisfy (no
 *    auth header), so it answers 403 — reported by Chrome as
 *    `ERR_BLOCKED_BY_ORB`, which looks like a CORS failure and is not one.
 *
 * Legacy also wrote server-side objects through the GCS JSON API, which mints no
 * Firebase token at all, so ~22% of the copied objects (mostly the `resize200px`
 * / `resize400px` derivatives) have none. For those the plan asks `migrate.ts`
 * to MINT one, the same `firebaseStorageDownloadTokens` scheme the resize
 * function uses (`apps/functions/src/product-images/processOriginal.ts`).
 *
 * Rebuilding the URL at read time instead was weighed and rejected: the token
 * exists only in Storage metadata, so it would cost a rules-checked Storage
 * request per image per view, a new "upload landed" flag in the six places
 * `url != null` plays that role, and a permanent legacy-path branch (legacy
 * object names carry a `media/` prefix the new app's do not) — the compat-on-read
 * root `CLAUDE.md` rules out when there is a cutover.
 */
import { firebaseDownloadUrl } from '@delfrance/schemas';

/** Why a document was left alone. Each reaches the `out/` log except `jaMigrado`. */
export const SKIP_REASON = {
  /** `url` is absent, `null`, empty or not a string — nothing to rewrite. */
  semUrl: 'sem-url',
  /**
   * Not a Cloud Storage download URL this script recognises (an external CDN, a
   * marketplace picture, a malformed value). Left untouched and logged, so a
   * dry-run surfaces any shape the transform does not know yet.
   */
  naoStorage: 'nao-storage',
  /**
   * The object the URL names does not exist in the TARGET bucket. Either the
   * Storage transfer has not copied it (run its final pass first), or it was
   * deleted in legacy long ago. Rewriting would point at nothing, so the URL is
   * left as it is.
   */
  objetoAusente: 'objeto-ausente',
  /**
   * Already a tokened URL on the target bucket, with a token the object still
   * honours. Counted, not logged: after the first pass it is every document.
   */
  jaMigrado: 'ja-migrado',
} as const satisfies Record<string, string>;

export type SkipReason = (typeof SKIP_REASON)[keyof typeof SKIP_REASON];

/** What `migrate.ts` learned about one object from the bucket listing. */
export interface ObjetoStorage {
  /** `firebaseStorageDownloadTokens`, split on commas; empty when it has none. */
  readonly tokens: readonly string[];
  /** The object's metageneration, for the mint's `ifMetagenerationMatch`. */
  readonly metageneration: string;
}

export type ArquivoUrlPlan =
  | {
      readonly action: 'change';
      readonly from: string;
      readonly to: string;
      /** The decoded object name, e.g. `media/resize200px/<hash>.jpg`. */
      readonly objectName: string;
      /**
       * Set when the object has no token yet: `migrate.ts` must write this token
       * to the object's metadata BEFORE it writes `to` (which already carries it).
       */
      readonly mint: string | null;
    }
  | { readonly action: 'skip'; readonly reason: SkipReason; readonly value: unknown };

/** Hosts that serve a Cloud Storage object by `/b/<bucket>/o/<encoded name>`. */
const HOSTS_STORAGE = new Set([
  'firebasestorage.googleapis.com',
  'storage.googleapis.com',
  'www.googleapis.com',
]);

/**
 * The three path shapes found in the legacy corpus (measured on the 2026-11
 * rehearsal copy), all ending in `/b/<bucket>/o/<url-encoded object name>`:
 *   - `/v0/b/…`                       — Firebase `getDownloadURL()`, token dropped
 *   - `/download/storage/v1/b/…`      — GCS JSON API `mediaLink`
 *   - `/storage/v1/b/…`               — an older `mediaLink` form
 */
const CAMINHO_OBJETO = /^\/(?:v0|(?:download\/)?storage\/v1)\/b\/([^/]+)\/o\/([^/]+)$/;

export interface UrlStorage {
  readonly host: string;
  readonly bucket: string;
  /** Decoded — the object's real name in the bucket. */
  readonly objectName: string;
  /** The `token` query parameter, or `null` when absent. */
  readonly token: string | null;
}

/**
 * Parse a stored download URL into bucket + object name. `null` for anything
 * that is not one of the recognised shapes — including a percent-sequence that
 * does not decode, which a real Storage URL never has.
 */
export function parseUrlStorage(url: string): UrlStorage | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !HOSTS_STORAGE.has(parsed.hostname)) return null;
  // `pathname` keeps the percent-encoding, so an encoded `/` (`%2F`) inside the
  // object name stays inside the last segment instead of splitting the path.
  const m = CAMINHO_OBJETO.exec(parsed.pathname);
  if (!m) return null;
  const [, bucket, nomeCodificado] = m;
  const objectName = decodificar(nomeCodificado!);
  if (objectName === null || objectName === '') return null;
  return {
    host: parsed.hostname,
    bucket: bucket!,
    objectName,
    token: parsed.searchParams.get('token'),
  };
}

function decodificar(texto: string): string | null {
  try {
    return decodeURIComponent(texto);
  } catch (err) {
    // Rule 6: the one error `decodeURIComponent` throws on a malformed
    // sequence. Anything else is a bug and propagates.
    if (err instanceof URIError) return null;
    throw err;
  }
}

/** Split a stored `firebaseStorageDownloadTokens` value (comma-separated). */
export function tokensDe(valor: unknown): string[] {
  if (typeof valor !== 'string') return [];
  return valor
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t !== '');
}

export interface PlanArquivoUrlInput {
  /** The projected `arquivos` document — only {@link PLAN_FIELDS} is read. */
  readonly data: Record<string, unknown>;
  /** The new project's default bucket, e.g. `<project>.firebasestorage.app`. */
  readonly targetBucket: string;
  /**
   * Every object in the target bucket, by name. `migrate.ts` updates it as the
   * run mints, so two documents naming the same token-less object share ONE
   * minted token instead of racing two.
   */
  readonly objetos: ReadonlyMap<string, ObjetoStorage>;
  /** Supplies a fresh token for a mint — `randomUUID` in `migrate.ts`. */
  readonly novoToken: () => string;
}

/**
 * Decide what to do with one `arquivos` document.
 *
 * The target is always `firebaseDownloadUrl(targetBucket, objectName, token)` —
 * the exact shape every writer in this repo produces — so after the rewrite a
 * legacy document is indistinguishable from one this app uploaded.
 *
 * **Idempotent by construction**: the only `change` branch produces a URL on the
 * target bucket carrying one of the object's tokens, which the next run reads as
 * `ja-migrado`. That matters because the legacy app keeps writing the source
 * project until the window switches it off: an early run is a rehearsal, and the
 * authoritative run is the one inside the window, after the transfer's final
 * pass.
 *
 * ⚠️ The object is looked up by the name decoded from the URL, never rebuilt from
 * `filepath` + `filename`: legacy names carry a `media/` prefix those fields do
 * not, and some imported documents have neither field at all.
 */
export function planArquivoUrl(input: PlanArquivoUrlInput): ArquivoUrlPlan {
  const { data, targetBucket, objetos, novoToken } = input;
  const url = data.url;
  if (typeof url !== 'string' || url.trim() === '') {
    return { action: 'skip', reason: SKIP_REASON.semUrl, value: url ?? null };
  }
  const atual = parseUrlStorage(url);
  if (atual === null) return { action: 'skip', reason: SKIP_REASON.naoStorage, value: url };

  const objeto = objetos.get(atual.objectName);
  if (objeto === undefined) {
    return { action: 'skip', reason: SKIP_REASON.objetoAusente, value: url };
  }

  if (
    atual.token !== null &&
    objeto.tokens.includes(atual.token) &&
    url === firebaseDownloadUrl(targetBucket, atual.objectName, atual.token)
  ) {
    return { action: 'skip', reason: SKIP_REASON.jaMigrado, value: url };
  }

  const existente = objeto.tokens[0];
  const mint = existente === undefined ? novoToken() : null;
  return {
    action: 'change',
    from: url,
    to: firebaseDownloadUrl(targetBucket, atual.objectName, existente ?? (mint as string)),
    objectName: atual.objectName,
    mint,
  };
}

/**
 * The ONLY fields {@link planArquivoUrl} reads — and therefore the walk's
 * `.select()` projection in `migrate.ts`. `transform.test.ts` fails if the plan
 * reads anything else. A projected snapshot keeps `url: null` present and an
 * absent `url` absent; both plan as `sem-url`.
 */
export const PLAN_FIELDS = ['url'] as const;

/**
 * Replace the `token` value in a URL before it reaches the `out/` log. A download
 * token is a bearer credential for its object, and the log is a plain file on
 * the operator's disk; the object name is what an audit needs.
 */
export function semToken(url: string): string {
  return url.replace(/([?&]token=)[^&]*/, '$1<token>');
}

/** What became of one guarded `url` write. Every value reaches the `out/` log. */
export const WRITE_VERDICT = {
  /** The write landed (or, in dry-run, would land). Logged as a `change`. */
  landed: 'landed',
  /**
   * The `lastUpdateTime` precondition did not hold (gRPC FAILED_PRECONDITION):
   * the document was written after the walk read it. The other writer wins; the
   * next run re-reads it.
   */
  changedSinceRead: 'changed-since-read',
  /** The document no longer exists (gRPC NOT_FOUND). Nothing to rewrite. */
  deleted: 'deleted',
  /**
   * The object's token mint lost its `ifMetagenerationMatch` (HTTP 412):
   * something else changed the object's metadata after the listing. The URL is
   * NOT written, because it would carry a token the object may not honour; the
   * next run re-lists the bucket and picks up whatever token is there.
   */
  mintLost: 'mint-lost',
} as const satisfies Record<string, string>;

export type WriteVerdict = (typeof WRITE_VERDICT)[keyof typeof WRITE_VERDICT];

/** gRPC status NOT_FOUND. */
export const GRPC_NOT_FOUND = 5;

/** HTTP 412 Precondition Failed — a lost `ifMetagenerationMatch`. */
export const HTTP_PRECONDITION_FAILED = 412;

/**
 * True for a gRPC NOT_FOUND. A NUMERIC code check (root `CLAUDE.md` rule 6):
 * every other error, a string `'5'` included, is rethrown by the caller.
 */
export function isNotFound(err: unknown): boolean {
  return (
    typeof err === 'object' && err !== null && (err as { code?: unknown }).code === GRPC_NOT_FOUND
  );
}

/**
 * True for the Cloud Storage client's 412 on a metadata patch whose
 * `ifMetagenerationMatch` did not hold. Numeric, like {@link isNotFound}.
 */
export function isPreconditionFailed(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === HTTP_PRECONDITION_FAILED
  );
}
