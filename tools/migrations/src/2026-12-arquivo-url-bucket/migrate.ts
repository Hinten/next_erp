import { randomUUID } from 'node:crypto';
import { getApp } from 'firebase-admin/app';
import {
  FieldPath,
  type CollectionReference,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { MIGRATIONS_APP_NAME } from '../admin';
import {
  emPiscinaOrdenada,
  isMainModule,
  MigrationArgError,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import {
  isNotFound,
  isPreconditionFailed,
  type ObjetoStorage,
  PLAN_FIELDS,
  planArquivoUrl,
  semToken,
  SKIP_REASON,
  type SkipReason,
  tokensDe,
  WRITE_VERDICT,
  type WriteVerdict,
} from './transform';

/**
 * Rewrite every `arquivos/{id}.url` to a tokened download URL on the new
 * project's bucket — ADR 0013 Phase 2 step 4. Idempotent, dry-run by default.
 * Runbook: `tools/migrations/arquivo-url-bucket.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:arquivo-url-bucket \
 *     --project <id> --bucket <project>.firebasestorage.app          # dry-run
 *   pnpm --filter @delfrance/migrations migrate:arquivo-url-bucket \
 *     --project <id> --bucket <project>.firebasestorage.app --apply  # write
 *
 * ⚠️ Run it AFTER the Storage Transfer's final pass: an object the transfer has
 * not copied yet is `objeto-ausente` and keeps its legacy URL. Re-running after a
 * later pass picks it up.
 *
 * ---- Storage: the whole target bucket is LISTED once, up front. A listing
 * already carries each object's custom metadata, so the tokens of ~63k objects
 * cost ~64 list calls rather than one `getMetadata` per document. An object with
 * no `firebaseStorageDownloadTokens` gets one minted —
 * `setMetadata({ metadata: { firebaseStorageDownloadTokens } })` with
 * `ifMetagenerationMatch` = the listed metageneration, so it never overwrites a
 * token another writer set after the listing (that loser is `mint-lost`). A
 * metadata patch fires no `onObjectFinalized`, so no resize or `uploadState` flip
 * runs, and nothing in `apps/` listens to `metadataUpdated`.
 *
 * The mints of a page land BEFORE that page's `url` writes, so a document never
 * points at a token its object does not honour. A crash in between leaves a
 * minted token and the old URL; the re-run's fresh listing sees the token and
 * reuses it.
 *
 * ---- Firestore: root `CLAUDE.md` rule 7 **tier 1**. The new `url` is DERIVED
 * from the URL the walk read, so each write carries `lastUpdateTime` = the
 * snapshot's `updateTime`; a document rewritten in between fails the
 * precondition and is logged as `changed-since-read` instead of being
 * clobbered. Inside the window no second writer should exist.
 *
 * ---- Log: the `out/` JSONL never holds a token — a download token is a bearer
 * credential for its object (see `semToken`).
 */

const PAGE_SIZE = 300;

/** Mints and guarded writes in flight per page — the package's usual ≈16. */
const CONCURRENCY = 16;

/** Objects per bucket list call (the JSON API's maximum is 1000). */
const LIST_PAGE_SIZE = 1000;

/**
 * The Cloud Storage surface this script needs. The real bucket is adapted in
 * {@link abrirBucket}; `migrate.test.ts` drives the walk with a fake.
 */
export interface BucketDeArquivos {
  readonly name: string;
  exists(): Promise<boolean>;
  /** One page of the bucket listing, with each object's tokens and metageneration. */
  listarPagina(pageToken: string | null): Promise<{
    objetos: Array<ObjetoStorage & { readonly name: string }>;
    proximo: string | null;
  }>;
  /** Set the object's download token, guarded by `ifMetagenerationMatch`. */
  gravarToken(objectName: string, token: string, metageneration: string): Promise<void>;
}

/** Adapt the project's real bucket, on the same project-checked app as the Firestore handle. */
export function abrirBucket(nome: string): BucketDeArquivos {
  const bucket = getStorage(getApp(MIGRATIONS_APP_NAME)).bucket(nome);
  return {
    name: bucket.name,
    exists: async () => (await bucket.exists())[0],
    listarPagina: async (pageToken) => {
      const [files, proximaConsulta] = await bucket.getFiles({
        autoPaginate: false,
        maxResults: LIST_PAGE_SIZE,
        ...(pageToken === null ? {} : { pageToken }),
      });
      return {
        objetos: files.map((f) => ({
          name: f.name,
          tokens: tokensDe(f.metadata.metadata?.firebaseStorageDownloadTokens),
          metageneration: String(f.metadata.metageneration ?? ''),
        })),
        proximo: (proximaConsulta as { pageToken?: string } | null)?.pageToken ?? null,
      };
    },
    gravarToken: async (objectName, token, metageneration) => {
      await bucket
        .file(objectName)
        .setMetadata(
          { metadata: { firebaseStorageDownloadTokens: token } },
          { ifMetagenerationMatch: metageneration },
        );
    },
  };
}

/**
 * Strip this script's own `--bucket <name>` (or `--bucket=<name>`) from argv and
 * hand the rest to the shared parser, which still rejects unknown flags. The
 * bucket is REQUIRED and never derived: a derived `<project>.appspot.com` names a
 * bucket the new project does not have, and a stray `FIREBASE_STORAGE_BUCKET` in
 * `.env.local` must not leak into a rewrite of every stored URL.
 */
export function separarBucket(argv: readonly string[]): {
  bucketName: string;
  resto: string[];
} {
  let bucketName: string | undefined;
  const resto: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--bucket') {
      const valor = argv[i + 1];
      if (valor === undefined || valor.startsWith('--')) {
        throw new MigrationArgError('--bucket requires a value.');
      }
      bucketName = valor;
      i += 1;
    } else if (arg.startsWith('--bucket=')) {
      bucketName = arg.slice('--bucket='.length);
    } else {
      resto.push(arg);
    }
  }
  if (bucketName === undefined || bucketName.trim() === '') {
    throw new MigrationArgError(
      '--bucket <name> is required (the NEW project bucket, e.g. <project>.firebasestorage.app).',
    );
  }
  return { bucketName: bucketName.trim(), resto };
}

/** Page by document id — a stable cursor with bounded memory. */
async function* pagesByDocId(
  coll: CollectionReference | Query,
): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = coll.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < PAGE_SIZE) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

async function listarBucket(bucket: BucketDeArquivos): Promise<Map<string, ObjetoStorage>> {
  const objetos = new Map<string, ObjetoStorage>();
  let pageToken: string | null = null;
  do {
    const pagina = await bucket.listarPagina(pageToken);
    for (const o of pagina.objetos) {
      objetos.set(o.name, { tokens: o.tokens, metageneration: o.metageneration });
    }
    pageToken = pagina.proximo;
  } while (pageToken !== null);
  return objetos;
}

interface Reescrita {
  doc: QueryDocumentSnapshot;
  from: string;
  to: string;
  objectName: string;
}

interface Mint {
  objectName: string;
  token: string;
  metageneration: string;
}

type MintVerdict = 'landed' | 'lost';

/** Skips that reach the log; `ja-migrado` is only counted. */
const SKIPS_LOGADOS: ReadonlySet<SkipReason> = new Set([
  SKIP_REASON.semUrl,
  SKIP_REASON.naoStorage,
  SKIP_REASON.objetoAusente,
]);

/**
 * The migration body over an already-open bucket. Exported for
 * `migrate.test.ts`; the entrypoint guard below keeps imports inert.
 */
export function runArquivoUrlBucket(
  bucket: BucketDeArquivos,
  novoToken: () => string = randomUUID,
): (ctx: MigrationContext) => Promise<MigrationSummary> {
  return (ctx) => walk(ctx, bucket, novoToken);
}

async function walk(
  ctx: MigrationContext,
  bucket: BucketDeArquivos,
  novoToken: () => string,
): Promise<MigrationSummary> {
  const tag = '[arquivo-url-bucket]';
  if (!(await bucket.exists())) {
    throw new MigrationArgError(
      `--bucket ${bucket.name} does not exist in this project. Pass the NEW default bucket ` +
        '(Firebase console → Storage), e.g. <project>.firebasestorage.app.',
    );
  }

  const objetos = await listarBucket(bucket);
  const semTokenAntes = [...objetos.values()].filter((o) => o.tokens.length === 0).length;
  log(`${tag} gs://${bucket.name}: ${objetos.size} objects, ${semTokenAntes} without a token`);

  const conta = {
    scanned: 0,
    changed: 0,
    jaMigrado: 0,
    [SKIP_REASON.semUrl]: 0,
    [SKIP_REASON.naoStorage]: 0,
    [SKIP_REASON.objetoAusente]: 0,
    mints: 0,
    mintLost: 0,
    changedSinceRead: 0,
    deleted: 0,
  };
  /** Objects whose mint lost its precondition this run — their URLs wait for the re-run. */
  const mintPerdido = new Set<string>();
  const gsPath = (objectName: string) => `gs://${bucket.name}/${objectName}`;

  // ⚠️ The projection IS the transform's input: `PLAN_FIELDS` lives next to
  // `planArquivoUrl`, and its test fails if the plan reads anything else.
  for await (const docs of pagesByDocId(ctx.db.collection('arquivos').select(...PLAN_FIELDS))) {
    const reescritas: Reescrita[] = [];
    const mints: Mint[] = [];

    for (const doc of docs) {
      conta.scanned += 1;
      const plan = planArquivoUrl({
        data: doc.data() as Record<string, unknown>,
        targetBucket: bucket.name,
        objetos,
        novoToken,
      });
      if (plan.action === 'skip') {
        if (plan.reason === SKIP_REASON.jaMigrado) {
          conta.jaMigrado += 1;
        } else {
          conta[plan.reason] += 1;
          if (SKIPS_LOGADOS.has(plan.reason)) {
            const valor = typeof plan.value === 'string' ? semToken(plan.value) : plan.value;
            ctx.sink.skip(doc.ref.path, 'url', valor, plan.reason);
          }
        }
        continue;
      }
      if (mintPerdido.has(plan.objectName)) {
        // An earlier page's mint for this object lost: its listed metageneration
        // is stale, so a second mint would lose too. Leave it to the re-run.
        ctx.sink.skip(doc.ref.path, 'url', semToken(plan.to), WRITE_VERDICT.mintLost);
        conta.mintLost += 1;
        continue;
      }
      if (plan.mint !== null) {
        const anterior = objetos.get(plan.objectName)!;
        mints.push({
          objectName: plan.objectName,
          token: plan.mint,
          metageneration: anterior.metageneration,
        });
        // Every later document naming this object reuses THIS token — one mint
        // per object, never two racing ones.
        objetos.set(plan.objectName, { ...anterior, tokens: [plan.mint] });
      }
      reescritas.push({ doc, from: plan.from, to: plan.to, objectName: plan.objectName });
    }

    // 1. Mints first, so no `url` below ever carries a token its object lacks.
    if (mints.length > 0) {
      const { resultados, primeiraFalha } = await emPiscinaOrdenada(
        mints,
        CONCURRENCY,
        async (m): Promise<MintVerdict> => {
          if (!ctx.apply) return 'landed';
          return bucket.gravarToken(m.objectName, m.token, m.metageneration).then(
            () => 'landed' as const,
            (err: unknown) => {
              // Rule 6: the 412 of a lost `ifMetagenerationMatch`; anything else rethrown.
              if (isPreconditionFailed(err)) return 'lost' as const;
              throw err;
            },
          );
        },
      );
      mints.forEach((m, i) => {
        const r = resultados[i];
        if (r === undefined || r.status === 'rejected') return;
        if (r.value === 'landed') {
          ctx.sink.change(
            gsPath(m.objectName),
            'metadata.firebaseStorageDownloadTokens',
            null,
            '<token>',
          );
          conta.mints += 1;
        } else {
          ctx.sink.skip(
            gsPath(m.objectName),
            'metadata.firebaseStorageDownloadTokens',
            null,
            WRITE_VERDICT.mintLost,
          );
          mintPerdido.add(m.objectName);
          // Back to "no token": the next run re-lists and decides afresh.
          objetos.set(m.objectName, { tokens: [], metageneration: m.metageneration });
        }
      });
      // No `url` write of this page runs after a mint FAULT: the run stops here,
      // and the re-run reuses whatever tokens did land.
      if (primeiraFalha !== undefined) throw primeiraFalha.reason;
    }

    // 2. The guarded `url` writes — skipping any whose object's mint was lost.
    const { resultados, primeiraFalha } = await emPiscinaOrdenada(
      reescritas,
      CONCURRENCY,
      async (item): Promise<WriteVerdict> => {
        if (mintPerdido.has(item.objectName)) return WRITE_VERDICT.mintLost;
        return ctx.writer.updateGuarded(item.doc.ref, { url: item.to }, item.doc.updateTime).then(
          (landed) => (landed ? WRITE_VERDICT.landed : WRITE_VERDICT.changedSinceRead),
          (err: unknown) => {
            // Rule 6: a numeric gRPC code check, everything else rethrown.
            if (isNotFound(err)) return WRITE_VERDICT.deleted;
            throw err;
          },
        );
      },
    );

    // Log in INPUT order once every started write has settled, THEN rethrow —
    // so the JSONL holds exactly the writes that landed before a fault.
    reescritas.forEach((item, i) => {
      const r = resultados[i];
      if (r === undefined || r.status === 'rejected') return;
      const path = item.doc.ref.path;
      if (r.value === WRITE_VERDICT.landed) {
        ctx.sink.change(path, 'url', semToken(item.from), semToken(item.to));
        conta.changed += 1;
        return;
      }
      ctx.sink.skip(path, 'url', semToken(item.to), r.value);
      if (r.value === WRITE_VERDICT.changedSinceRead) conta.changedSinceRead += 1;
      else if (r.value === WRITE_VERDICT.deleted) conta.deleted += 1;
      else conta.mintLost += 1;
    });
    if (primeiraFalha !== undefined) throw primeiraFalha.reason;
  }

  log(
    `${tag} ${conta.changed} url ${ctx.apply ? 'rewritten' : 'to rewrite'}, ` +
      `${conta.mints} token(s) ${ctx.apply ? 'minted' : 'to mint'}; skipped: ` +
      `${conta.jaMigrado} ja-migrado, ${conta[SKIP_REASON.objetoAusente]} objeto-ausente, ` +
      `${conta[SKIP_REASON.naoStorage]} nao-storage, ${conta[SKIP_REASON.semUrl]} sem-url, ` +
      `${conta.mintLost} mint-lost, ${conta.changedSinceRead} changed-since-read, ` +
      `${conta.deleted} deleted`,
  );
  return { docsScanned: conta.scanned, docsChanged: conta.changed };
}

if (isMainModule(import.meta.url)) {
  const main = async (): Promise<void> => {
    const { bucketName, resto } = separarBucket(process.argv.slice(2));
    // `runMigration` builds the project-checked app first; the bucket is opened
    // on that same app inside the body, never on a default one.
    await runMigration(
      'arquivo-url-bucket',
      (ctx) => runArquivoUrlBucket(abrirBucket(bucketName))(ctx),
      resto,
    );
  };
  main().catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
