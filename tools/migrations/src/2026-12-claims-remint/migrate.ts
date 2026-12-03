import { FirebaseAuthError, type Auth, type UserRecord } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import { PERM } from '@delfrance/auth';
import {
  AccessError,
  getActiveOperationId,
  readCargos,
  withAccessAuth,
  writeClaims,
} from '@delfrance/data/admin/cargo-claims';
import { decodePermissoes, usuarioAccessSchema } from '@delfrance/schemas';
import { migrationAuth } from '../admin';
import {
  emPiscinaOrdenada,
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import { planejarClaims, type PlanoClaims, type UsuarioAcesso } from './transform';

/**
 * #173 — re-mint the custom claims (`permissions`, `su`, `d_*`) of EVERY Auth
 * account from its `usuarios` document and the `cargos` it lists. Idempotent
 * (an account that already carries the right claims is not written), dry-run
 * by default. Runbook + window order: `tools/migrations/claims-remint.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:claims-remint --project <id>
 *   pnpm --filter @delfrance/migrations migrate:claims-remint --project <id> --apply
 *
 * Runs AFTER `migrate:acesso-legado` (which creates `usuarios`/`cargos` from
 * the legacy model) and AFTER the #1234 cargo grant, if decided by then.
 *
 * It walks Auth, not `usuarios`: Auth is who can sign in, and it skips the
 * sem-auth chat contacts (`usuarios` docs with an `externalId`) by
 * construction. The derivation is `prepareClaims` — see `transform.ts`.
 *
 * Rule 7: a claims write is a whole-object overwrite of one account. The only
 * other writer is the cargo editor's access operation, so the run refuses to
 * start while one is active and fails at the end if one began meanwhile (the
 * answer to both is: wait, then re-run — the run is idempotent). Inside the
 * window no operator can start one, since the apps are not deployed yet.
 */

const LIST_PAGE = 1000;
const CONCORRENCIA = 16;

export class RemintPreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RemintPreflightError';
  }
}

async function preflight(db: Firestore): Promise<{ cargosComIncidente: number }> {
  const ativa = await getActiveOperationId(db);
  if (ativa !== null) {
    throw new RemintPreflightError(
      `An access operation is active (accessControl/current.activeId=${ativa}). Wait for it to ` +
        'finish, then re-run.',
    );
  }
  for (const colecao of ['usuarios', 'cargos'] as const) {
    if ((await db.collection(colecao).limit(1).get()).empty) {
      throw new RemintPreflightError(
        `\`${colecao}\` is empty: a re-mint now would strip every account to zero permissions. ` +
          'Run `migrate:acesso-legado --apply` first.',
      );
    }
  }
  const cargos = await db.collection('cargos').select('permissoes').get();
  const incidente = PERM.incidenteResolucao.read | PERM.incidenteResolucao.write;
  const cargosComIncidente = cargos.docs.filter(
    (d) => (decodePermissoes({ permissoes: d.get('permissoes') as string }) & incidente) !== 0n,
  ).length;
  return { cargosComIncidente };
}

interface Item {
  account: UserRecord;
  plano: PlanoClaims;
}

export async function runClaimsRemint(
  ctx: MigrationContext,
  rawAuth: Auth,
): Promise<MigrationSummary> {
  const { db, sink, writer, apply } = ctx;
  const auth = withAccessAuth(rawAuth, FirebaseAuthError);

  const { cargosComIncidente } = await preflight(db);
  if (cargosComIncidente === 0) {
    sink.skip('cargos', 'permissoes', 'incidenteResolucao', 'nenhum-cargo-com-incidenteResolucao');
    console.warn(
      '⚠️  No cargo carries PERM.incidenteResolucao (#1234). This re-mint grants it to no ' +
        'cargo-derived operator; only superusers will see the Mercado Livre claim panel. A later ' +
        'cargo edit propagates on its own, but if #1234 is decided, apply it first.',
    );
  }

  let docsScanned = 0;
  let docsChanged = 0;
  let pageToken: string | undefined;
  do {
    const page = await rawAuth.listUsers(LIST_PAGE, pageToken);
    pageToken = page.pageToken;
    docsScanned += page.users.length;
    if (page.users.length === 0) continue;

    const snaps = await db.getAll(...page.users.map((u) => db.collection('usuarios').doc(u.uid)));
    const usuarios = new Map<string, UsuarioAcesso | null>();
    for (const snap of snaps) {
      if (!snap.exists) {
        usuarios.set(snap.id, null);
        continue;
      }
      const parsed = usuarioAccessSchema.safeParse(snap.data());
      if (parsed.success) usuarios.set(snap.id, parsed.data);
      else sink.skip(snap.ref.path, '*', parsed.error.issues, 'usuario-invalido');
    }
    const cargos = await readCargos(
      db,
      [...usuarios.values()].flatMap((u) => u?.cargos ?? []),
    );

    const itens: Item[] = [];
    for (const account of page.users) {
      // An invalid `usuarios` doc is reported above and left alone: no
      // derivation can be trusted from it.
      if (!usuarios.has(account.uid)) continue;
      const usuario = usuarios.get(account.uid)!;
      const path = `auth/${account.uid}`;
      if (usuario === null) sink.skip(path, 'usuarios', null, 'sem-documento-usuarios');
      let plano: PlanoClaims;
      try {
        plano = planejarClaims(usuario, cargos, account);
      } catch (err) {
        if (!(err instanceof AccessError)) throw err;
        sink.skip(path, 'customClaims', err.code, 'claims-recusadas');
        continue;
      }
      for (const id of plano.cargosAusentes) sink.skip(path, 'cargos', id, 'cargo-ausente');
      if (plano.removidas.length > 0) {
        sink.skip(path, 'customClaims', plano.removidas, 'claims-legadas-removidas');
      }
      if (!plano.unchanged) itens.push({ account, plano });
    }

    // Claims writes are per-account Auth RPCs on disjoint accounts. Logged only
    // once each has settled, in input order, then the first failure rethrown.
    const { resultados, primeiraFalha } = await emPiscinaOrdenada(
      itens,
      CONCORRENCIA,
      async ({ account, plano }) => (apply ? writeClaims(auth, account.uid, plano) : 'updated'),
    );
    for (const [i, r] of resultados.entries()) {
      if (r?.status !== 'fulfilled') continue;
      const { account, plano } = itens[i]!;
      const path = `auth/${account.uid}`;
      if (r.value === 'missing') {
        sink.skip(path, 'customClaims', null, 'conta-removida-durante-a-execucao');
        continue;
      }
      if (r.value === 'unchanged') continue;
      sink.change(path, 'customClaims', account.customClaims ?? null, plano.claims);
      if (apply) writer.registrarCommitExterno();
      docsChanged += 1;
    }
    if (primeiraFalha) throw primeiraFalha.reason;
  } while (pageToken);

  const ativa = await getActiveOperationId(db);
  if (ativa !== null) {
    throw new RemintPreflightError(
      `An access operation (${ativa}) started during the re-mint; its claims may have been ` +
        'overwritten. Wait for it to finish, then re-run.',
    );
  }
  return { docsScanned, docsChanged };
}

if (isMainModule(import.meta.url)) {
  runMigration('claims-remint', (ctx) =>
    runClaimsRemint(ctx, migrationAuth(ctx.args.projectId, ctx.args.serviceAccountPath)),
  ).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
