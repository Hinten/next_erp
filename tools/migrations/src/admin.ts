import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type App, type ServiceAccount, cert, getApps, initializeApp } from 'firebase-admin/app';
import { type Auth, getAuth } from 'firebase-admin/auth';
import { type Firestore, getFirestore } from 'firebase-admin/firestore';

/**
 * Dedicated app name so migrations never reuse a stray default app. Exported for
 * a script that needs another service on the SAME project-checked app — e.g.
 * `getStorage(getApp(MIGRATIONS_APP_NAME))` after `migrationDb` ran.
 */
export const MIGRATIONS_APP_NAME = 'migrations';

type RawServiceAccount = ServiceAccount & {
  project_id?: string;
  private_key?: string;
  client_email?: string;
};

/**
 * Resolve a service-account path that may be root-relative (e.g.
 * `.ignore/service_account.json` from `.env.local`) while the script cwd is
 * `tools/migrations`. Tries cwd first, then two levels up (repo root). Mirrors
 * `tools/test-fixtures/src/admin.ts`.
 */
export function resolveCredentialPath(inputPath: string): string {
  const fromCwd = resolve(inputPath);
  if (existsSync(fromCwd)) return fromCwd;
  const fromRoot = resolve(process.cwd(), '..', '..', inputPath);
  if (existsSync(fromRoot)) return fromRoot;
  throw new Error(
    `Service account file not found at "${inputPath}". Tried: "${fromCwd}" and "${fromRoot}".`,
  );
}

function loadServiceAccount(serviceAccountPath?: string): ServiceAccount {
  const explicit = serviceAccountPath?.trim();
  const envPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH?.trim();
  const envJson = process.env.FIREBASE_SERVICE_ACCOUNT?.trim();

  let raw: string;
  if (explicit) raw = readFileSync(resolveCredentialPath(explicit), 'utf8');
  else if (envPath) raw = readFileSync(resolveCredentialPath(envPath), 'utf8');
  else if (envJson) raw = envJson;
  else
    throw new Error(
      'Provide FIREBASE_SERVICE_ACCOUNT (JSON), FIREBASE_SERVICE_ACCOUNT_PATH, or --service-account.',
    );

  const parsed = JSON.parse(raw) as RawServiceAccount;
  return {
    projectId: parsed.projectId ?? parsed.project_id,
    privateKey: parsed.privateKey ?? parsed.private_key,
    clientEmail: parsed.clientEmail ?? parsed.client_email,
  };
}

/**
 * Firestore handle for a migration, bound to an **explicit** project. The
 * project is never inferred from the environment — a migration refuses to run
 * without `--project`, so a stray `FIREBASE_PROJECT_ID` can never silently
 * point a destructive backfill at production. If the supplied service account
 * names a different project than `--project`, we refuse rather than risk
 * writing to the wrong database. Targets the database named by
 * `FIREBASE_DATABASE_ID` (default `'default'`), matching the rest of the repo.
 */
export function migrationDb(projectId: string, serviceAccountPath?: string): Firestore {
  const databaseId = process.env.FIREBASE_DATABASE_ID?.trim() || 'default';
  return getFirestore(migrationApp(projectId, serviceAccountPath), databaseId);
}

/**
 * Firebase Auth handle for a migration that reads or writes Auth accounts
 * (#173's claims re-mint). Same named app and the same `--project` vs
 * service-account check as {@link migrationDb}, so the two handles a script
 * holds can never point at different projects.
 */
export function migrationAuth(projectId: string, serviceAccountPath?: string): Auth {
  return getAuth(migrationApp(projectId, serviceAccountPath));
}

/**
 * The service account, refused when it names another project than `--project`.
 * Exported for the one caller that builds raw GAPIC clients beside
 * {@link migrationDb} (`medir:censo-whatsapp`), so both pass the same check.
 */
export function migrationCredentials(
  projectId: string,
  serviceAccountPath?: string,
): ServiceAccount {
  const credentials = loadServiceAccount(serviceAccountPath);
  if (credentials.projectId && credentials.projectId !== projectId) {
    throw new Error(
      `Service account project "${credentials.projectId}" does not match --project "${projectId}". ` +
        'Refusing to run against a project the credentials were not issued for.',
    );
  }
  return credentials;
}

function migrationApp(projectId: string, serviceAccountPath?: string): App {
  const credentials = migrationCredentials(projectId, serviceAccountPath);
  // Select OUR named app, never `getApps()[0]` — a stray default app
  // (possibly another project) must not be reused, which would defeat the
  // explicit `--project` guard.
  const existing = getApps().find((a) => a.name === MIGRATIONS_APP_NAME);
  if (existing) {
    if (existing.options.projectId !== projectId) {
      throw new Error(
        `The migrations app is already bound to "${existing.options.projectId}", not "${projectId}".`,
      );
    }
    return existing;
  }
  return initializeApp({ credential: cert(credentials), projectId }, MIGRATIONS_APP_NAME);
}
