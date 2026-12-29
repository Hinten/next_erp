import type { z } from 'zod';
import type { DomainSchema, avisosLeituraSchema } from '@delfrance/schemas';
import {
  ALL_DOMAINS,
  ARQUIVOS_COLLECTION,
  AVISOS_LEITURA_COLLECTION_PATH,
  AVISOS_LEITURA_MAX_LIDOS,
} from '@delfrance/schemas';
import { GRUPO_ECONOMICO_COLLECTION_PATH } from '@delfrance/core/tenant';
import { ARQUIVO_MENSAGEM_READ_GUARD, type ReadGuard } from './readGuards';
import { ARQUIVO_PATH_GUARD, type WriteGuard } from './writeGuards';

/** Every schema-backed domain the generator emits match blocks for. */
export const DOMAINS: ReadonlyArray<DomainSchema<z.ZodTypeAny>> = ALL_DOMAINS;

/**
 * Field-validator whitelist, by collectionPath. The old Flutter generator hit
 * the 256 KiB compiled-ruleset deploy limit emitting validators for every
 * collection and recovered by validating only the critical ones — we start
 * there. Everything else still gets permission checks, just no field clauses.
 */
export const VALIDATOR_WHITELIST: ReadonlySet<string> = new Set([
  'clientes',
  'produtos',
  'pedidos',
  'pedidos/{pedidoId}/pagamentos',
  'metodo_pgto',
]);

/**
 * Hand-written write guards, by collectionPath — for invariants a schema-derived
 * validator cannot state, because they tie a doc's fields to its own id or to
 * another doc. ANDed outside the su bypass like a validator. See `writeGuards.ts`.
 */
export const WRITE_GUARDS: ReadonlyMap<string, WriteGuard> = new Map([
  [ARQUIVOS_COLLECTION, ARQUIVO_PATH_GUARD],
]);

/**
 * Hand-written read guards, by collectionPath — for a read that needs more than
 * the collection's own read permission. Each one replaces that collection's
 * `allow read` with a narrowed `allow get` and `allow list`, inside the su
 * branch. See `readGuards.ts`.
 */
export const READ_GUARDS: ReadonlyMap<string, ReadGuard> = new Map([
  [ARQUIVOS_COLLECTION, ARQUIVO_MENSAGEM_READ_GUARD],
]);

/**
 * The rules check for each `avisosLeitura` field, given the expression that
 * reads it. Keyed by `avisosLeituraSchema.shape`, so adding a field to the
 * schema fails typecheck here until it has a check — and `hasOnly` is built
 * from the same keys, so the allow-list cannot drift from the schema either.
 *
 * Every key is OPTIONAL in the rule because the two writers in `apps/web`
 * (`useAvisos`) leave different documents: the first individual read is a merge
 * of `{ lidos: arrayUnion(entry) }` onto a missing document, which creates
 * `{ lidos: [entry] }` with no watermark; "marcar todas" overwrites with both.
 *
 * ⚠️ Rules cannot iterate a list, so the elements of `lidos` are not type-checked
 * — only that it is a list and how long it is. `ultimaVisualizacaoUs` is `int`
 * because the web SDK writes a safe-integer JS number as an integer value, and a
 * µs epoch is well inside that range.
 *
 * ⚠️ The check runs on the WHOLE resulting document, so a stored key outside the
 * schema refuses the next merge. Only an overwrite ("marcar todas") clears it.
 * No writer has ever produced one: these are the only two writes.
 */
export const AVISOS_LEITURA_FIELD_CHECKS = {
  ultimaVisualizacaoUs: (v: string) => `(${v} is int && ${v} >= 0)`,
  lidos: (v: string) => `(${v} is list && ${v}.size() <= ${String(AVISOS_LEITURA_MAX_LIDOS)})`,
} as const satisfies Record<keyof typeof avisosLeituraSchema.shape, (v: string) => string>;

const AVISOS_LEITURA_KEYS = Object.keys(AVISOS_LEITURA_FIELD_CHECKS).sort() as Array<
  keyof typeof AVISOS_LEITURA_FIELD_CHECKS
>;

/**
 * Hand-written match blocks for collections without a DomainSchema.
 *
 * grupoEconomico: the tenant registry. Every signed-in user reads their own
 * grupo doc (useTenant reads the `grupoEconomico` claim and fetches that id);
 * there are no client writes — the Flutter/admin side manages tenants.
 *
 * avisosLeitura: one doc per operator holding what they have read of the
 * `avisos` inbox. ⚠️ It is here rather than in `ALL_DOMAINS` for a reason that
 * is easy to get backwards: a registered `*Meta` can only emit
 * `isSuperUser() || p('d_<domain>', k)`, which would let ANY aviso-holder
 * overwrite ANY other operator's read state — and adding a stricter block on
 * top would not fix it, because Firestore ORs every matching `allow`, so a
 * second block widens access and can never narrow it. The only way to scope
 * this to its owner is for this block to be the ONLY rule on the path.
 *
 * ⚠️ Unlike grupoEconomico's, this block grants the client a WRITE — marking an
 * aviso read is a client action. So beyond the owner check it validates the
 * document the write LEAVES (`request.resource.data`, the merged result): only
 * `avisosLeituraSchema`'s keys, each with its type, `lidos` capped at
 * `AVISOS_LEITURA_MAX_LIDOS`. See {@link AVISOS_LEITURA_FIELD_CHECKS}.
 */
export const EXTRA_MATCH_BLOCKS: ReadonlyArray<{ path: string; body: ReadonlyArray<string> }> = [
  {
    path: `${GRUPO_ECONOMICO_COLLECTION_PATH}/{grupoId}`,
    body: [
      "allow read: if isSuperUser() || (request.auth != null && request.auth.token.get('grupoEconomico', '') == grupoId);",
    ],
  },
  {
    path: `${AVISOS_LEITURA_COLLECTION_PATH}/{uid}`,
    body: [
      'function avisosLeituraValido(d) {',
      `  return d.keys().hasOnly([${AVISOS_LEITURA_KEYS.map((k) => `'${k}'`).join(', ')}])`,
      ...AVISOS_LEITURA_KEYS.map(
        (k, i, all) =>
          `    && (!('${k}' in d) || ${AVISOS_LEITURA_FIELD_CHECKS[k](`d.${k}`)})${i === all.length - 1 ? ';' : ''}`,
      ),
      '}',
      'allow read: if request.auth != null && request.auth.uid == uid;',
      'allow create, update: if request.auth != null && request.auth.uid == uid',
      '  && avisosLeituraValido(request.resource.data);',
    ],
  },
];

/**
 * STAGING-ONLY match block, appended only when generating with `--e2e`
 * (`firestore.e2e.rules`, deployed via `firebase.staging.json`). The Playwright
 * fixtures write one `e2e_`-prefixed top-level collection — the rules probe
 * `e2e_probe`, keyed by run id (`tools/test-fixtures/src/admin.ts` →
 * `E2E_PROBE_COLLECTION` / `e2eRunId()`) — which the fixed-path production rules
 * default-deny, and that is exactly what broke e2e when the generated ruleset was
 * deployed to staging (#160). This grants the authenticated ephemeral test user
 * full access to any `e2e_`-prefixed namespace and everything under it. It is
 * inert for real collections (the regex only matches the `e2e_` prefix) and is
 * NEVER emitted into the production ruleset.
 *
 * ⚠️ The regex is on the collection NAME, so it covers both the old
 * `e2e_<runId>_<collection>` shape and today's fixed `e2e_probe`. Moving the run
 * id from the name into the document key therefore needed no ruleset change and
 * no rules deploy.
 */
export const E2E_NAMESPACE_BLOCK: { path: string; body: ReadonlyArray<string> } = {
  path: '{nsColl}/{document=**}',
  body: ["allow read, write: if request.auth != null && nsColl.matches('^e2e_[0-9A-Za-z_]+$');"],
};
