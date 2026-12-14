/**
 * The `tools/migrations` contract's project check, for one-time CLI scripts that
 * live in an app rather than in `tools/migrations`: `--project` must be matched
 * against the service account, never inferred from the environment.
 *
 * Moved here from `apps/mercado-livre/lib/firebase/admin.ts` (#2094's
 * `reparo:uptin`) when three more apps needed it for their "pedidos a
 * despachar" scripts — one rule, one copy. Each app keeps its own
 * `getAdminFirestoreDoProjeto`, because loading the service account and
 * building the admin app are per-app.
 *
 * Pure: no Firestore, no environment read, no file read.
 */

/** The credentials cannot be proven to belong to the project a script was told to touch. */
export class ProjetoDaCredencialError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjetoDaCredencialError';
  }
}

/**
 * Why a one-time script must NOT run against `projectId` with these
 * credentials — or `null` when it may.
 *
 * Pinning `FIREBASE_PROJECT_ID` alone is not this check: a service account of
 * ANOTHER project that holds IAM on the target would still pass, and
 * application default credentials name no project at all.
 */
export function motivoParaRecusarProjeto(
  projectId: string,
  serviceAccount: Record<string, unknown> | null,
  projetoDoAppExistente: string | null,
): string | null {
  if (!serviceAccount) {
    return (
      'Defina FIREBASE_SERVICE_ACCOUNT ou FIREBASE_SERVICE_ACCOUNT_PATH: este script não aceita ' +
      'credenciais padrão do ambiente, porque elas não dizem de qual projeto são.'
    );
  }
  if (serviceAccount.project_id !== projectId) {
    return (
      `A credencial é do projeto ${JSON.stringify(serviceAccount.project_id)}, ` +
      `mas --project pede ${JSON.stringify(projectId)}.`
    );
  }
  if (projetoDoAppExistente != null && projetoDoAppExistente !== projectId) {
    return (
      `O Firebase Admin já foi inicializado para ${JSON.stringify(projetoDoAppExistente)} ` +
      `neste processo; --project pede ${JSON.stringify(projectId)}.`
    );
  }
  return null;
}
