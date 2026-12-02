import type { Auth } from 'firebase-admin/auth';
import {
  FieldPath,
  type DocumentReference,
  type Firestore,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import { migrationAuth } from '../admin';
import {
  isMainModule,
  type ChangeSink,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import { traduzirCargo, traduzirUsuario, type CargoNovo, type Traducao } from './transform';

/**
 * Translate the legacy access model into this repo's (#173): every legacy
 * `cargo/<id>` → `cargos/<id>`, every legacy `user/<uid>` → `usuarios/<uid>`,
 * plus one synthesized `cargos/legado-diretas-<hash>` per distinct set of
 * direct user grants. Idempotent, dry-run by default. Runbook + window order:
 * `tools/migrations/acesso-legado.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:acesso-legado --project <id>
 *   pnpm --filter @delfrance/migrations migrate:acesso-legado --project <id> --apply
 *
 * It writes ONLY documents that do not exist yet — a re-run never overwrites a
 * `cargos`/`usuarios` document, so an edit made after the first run (the #1234
 * grant on a cargo, an admin fixing a user) survives it. Rule 7: tier 0 —
 * every target id is deterministic and this script is the sole writer of these
 * collections inside the freeze; nothing else creates them before the apps
 * deploy. No trigger listens on either collection.
 *
 * It mints NO claims: that is `migrate:claims-remint`, run after this one.
 *
 * Every decision lives in `transform.ts`; this file reads, writes and logs.
 */

const PAGE_SIZE = 300;
/** `auth.getUsers` accepts at most 100 identifiers per call. */
const AUTH_BATCH = 100;

function logTraducao(sink: ChangeSink, path: string, t: Traducao): void {
  for (const domain of t.leituraImplicita) {
    sink.skip(path, 'permissoes', domain, 'leitura-implicita-concedida');
  }
  for (const code of t.semDominio) sink.skip(path, 'permissoes', code, 'codigo-sem-dominio');
  for (const code of t.desconhecidos) sink.skip(path, 'permissoes', code, 'codigo-desconhecido');
  for (const raw of t.invalidas) sink.skip(path, 'permissoes', raw, 'perm-invalida');
}

async function existentes(db: Firestore, refs: DocumentReference[]): Promise<Set<string>> {
  if (refs.length === 0) return new Set();
  const snaps = await db.getAll(...refs);
  return new Set(snaps.filter((s) => s.exists).map((s) => s.ref.path));
}

async function emailsDeAuth(auth: Auth, uids: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (let i = 0; i < uids.length; i += AUTH_BATCH) {
    const { users } = await auth.getUsers(uids.slice(i, i + AUTH_BATCH).map((uid) => ({ uid })));
    for (const u of users) out.set(u.uid, u.email ?? null);
  }
  return out;
}

/** Page by document id — a stable cursor with bounded memory. */
async function* pagesByDocId(q0: Query): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = q0.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < PAGE_SIZE) return;
    cursor = snap.docs.at(-1);
  }
}

export async function runAcessoLegado(
  ctx: MigrationContext,
  auth: Auth,
): Promise<MigrationSummary> {
  const { db, sink, writer } = ctx;
  let docsScanned = 0;
  let docsChanged = 0;

  const criar = async (ref: DocumentReference, doc: Record<string, unknown>) => {
    await writer.set(ref, doc);
    sink.change(ref.path, '*', null, doc);
    docsChanged += 1;
  };

  // 1. Legacy cargos — a handful of documents, read in one go (no key walk).
  const legacyCargos = await db.collection('cargo').get();
  docsScanned += legacyCargos.size;
  const cargoIds = new Set(legacyCargos.docs.map((d) => d.id));
  const cargoRefs = legacyCargos.docs.map((d) => db.collection('cargos').doc(d.id));
  const cargosJa = await existentes(db, cargoRefs);
  for (const [i, snap] of legacyCargos.docs.entries()) {
    const ref = cargoRefs[i]!;
    const { doc, traducao, camposDescartados } = traduzirCargo(snap.data(), snap.id);
    logTraducao(sink, ref.path, traducao);
    if (camposDescartados > 0) {
      sink.skip(ref.path, 'permissoes_fields', camposDescartados, 'permissoes-fields-descartadas');
    }
    if (cargosJa.has(ref.path)) sink.skip(ref.path, '*', null, 'ja-existe');
    else await criar(ref, doc);
  }

  // 2. Legacy users — sem-auth chat contacts included: `usuarios` is where the
  //    new app resolves them by `externalId`.
  const diretasVistas = new Set<string>();
  for await (const page of pagesByDocId(db.collection('user'))) {
    docsScanned += page.length;
    const emails = await emailsDeAuth(
      auth,
      page.filter((d) => typeof d.get('externalId') !== 'string').map((d) => d.id),
    );
    const traduzidos = page.map((snap) => ({
      snap,
      ref: db.collection('usuarios').doc(snap.id),
      t: traduzirUsuario(snap.data(), cargoIds, emails.get(snap.id) ?? null),
    }));
    const novasDiretas = new Map<string, CargoNovo>();
    for (const { t } of traduzidos) {
      if (t.diretas && !diretasVistas.has(t.diretas.id)) {
        diretasVistas.add(t.diretas.id);
        novasDiretas.set(t.diretas.id, t.diretas.doc);
      }
    }
    const diretasRefs = [...novasDiretas.keys()].map((id) => db.collection('cargos').doc(id));
    const ja = await existentes(db, [...traduzidos.map((x) => x.ref), ...diretasRefs]);

    for (const ref of diretasRefs) {
      const doc = novasDiretas.get(ref.id)!;
      if (ja.has(ref.path)) sink.skip(ref.path, '*', null, 'ja-existe');
      else await criar(ref, doc);
    }
    for (const { ref, t } of traduzidos) {
      // Logged per USER, and whether or not a cargo was synthesized: a user
      // whose direct grants all fail to translate gets no cargo, and these
      // lines are then the only trace of what they lost.
      logTraducao(sink, ref.path, t.traducaoDiretas);
      for (const id of t.cargosAusentes) sink.skip(ref.path, 'cargos', id, 'cargo-ausente');
      if (t.camposDescartados > 0) {
        sink.skip(
          ref.path,
          'permissoes_fields',
          t.camposDescartados,
          'permissoes-fields-descartadas',
        );
      }
      if (t.diretas) sink.skip(ref.path, 'cargos', t.diretas.id, 'grants-diretos-viram-cargo');
      if (ja.has(ref.path)) sink.skip(ref.path, '*', null, 'ja-existe');
      else await criar(ref, t.doc);
    }
  }

  return { docsScanned, docsChanged };
}

if (isMainModule(import.meta.url)) {
  runMigration('acesso-legado', (ctx) =>
    runAcessoLegado(ctx, migrationAuth(ctx.args.projectId, ctx.args.serviceAccountPath)),
  ).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
