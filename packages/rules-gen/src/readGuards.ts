import { PERM, rulesCheckForBit } from '@delfrance/auth';
import {
  ARQUIVO_ACESSO,
  ARQUIVO_ACESSO_FIELD,
  ARQUIVO_ID_DE_MENSAGEM_PADROES,
  ARQUIVO_PASTA_DE_MENSAGEM_PADRAO,
  ARQUIVO_PASTA_EXATA_QUE_CONFIRMA_ID,
  ARQUIVO_PASTA_QUE_CONFIRMA_ID_PADRAO,
  type ArquivoDadosDeAcesso,
} from '@delfrance/schemas';
import { rulesMatches } from './rulesRegex';

/**
 * A hand-written read guard for ONE collection — the escape hatch for a read
 * that needs more than the collection's own read permission.
 *
 * Emission (see `emitRules`): `functions` lands beside the write-guard
 * functions, and the single `allow read` of that collection is replaced by
 *
 *     allow get:  if isSuperUser() || (p(<read>) && <get>);
 *     allow list: if isSuperUser() || (p(<read>) && <list>);
 *
 * so each condition NARROWS the read permission and sits INSIDE the
 * `isSuperUser()` branch — the reverse of a write guard, which a super user
 * cannot pass. `get` may use `docId` (the generated document wildcard),
 * `request`, `resource` and `database`.
 *
 * ⚠️ `list` must be decidable from the request alone. Rules are not filters: a
 * list condition is judged for the query, not applied to each document it
 * returns, so one that depends on `resource` does not restrict which documents
 * come back. `emitRules` refuses a `list` that names `resource`. On Firestore
 * Enterprise a pipeline read of the collection is judged by `list` as well,
 * including one that names its documents.
 *
 * ⚠️ A guarded collection must have no other match block: Firestore ORs every
 * matching `allow`, so a second block can only widen the read. `emitRules`
 * refuses the two cases it can see — a guarded subcollection that also emits a
 * collection-group read, and a hand-written extra block whose path names the
 * guarded documents. A block that puts a wildcard where the collection has a
 * name (the e2e namespace block) depends on its own condition and is left to
 * the tests of the guarded collection.
 */
export interface ReadGuard {
  /** Complete rules function declarations, one line per entry (unindented). */
  functions: ReadonlyArray<string>;
  /** Extra condition on `allow get`. */
  get: string;
  /** Extra condition on `allow list`. Must not read `resource`. */
  list: string;
}

/** A rules string literal. Refuses a value that would end or escape the literal. */
const q = (s: string): string => {
  if (/['\\\r\n]/.test(s)) {
    throw new Error(`${JSON.stringify(s)} cannot be printed as a rules string literal`);
  }
  return `'${s}'`;
};
const claimCheck = (bit: bigint): string => {
  const { claim, k } = rulesCheckForBit(bit);
  return `p(${q(claim)}, ${String(k)})`;
};

/** The stored fields the rule reads, typed against the classifier's own input. */
const CAMPO_FILEPATH = 'filepath' satisfies keyof ArquivoDadosDeAcesso;
const CAMPO_ACESSO = ARQUIVO_ACESSO_FIELD satisfies keyof ArquivoDadosDeAcesso;
const campo = (name: string): string => `res.data.get(${q(name)}, null)`;

/** Reading a conversation needs the Mensagens read permission. */
const PODE_LER_MENSAGENS = claimCheck(PERM.mensagem.read);

/**
 * `arquivos`: the file of a conversation needs the Mensagens read permission on
 * top of the Arquivos one.
 *
 * The collection holds two populations — catalogue content (product photos,
 * videos, attachments, size-chart photos) and the media of messages (WhatsApp,
 * the inbox composer, Mercado Livre). `arquivoDeMensagem` in
 * `packages/schemas/src/storage/arquivoAcesso.ts` is the single statement of how
 * to tell them apart; the functions below print the same logic, and every
 * pattern and literal comes from that module's exported constants (through
 * `rulesMatches`, which refuses a source RE2 would read differently).
 * `test/arquivos.rules.test.ts` runs the two side by side, row by row.
 *
 *     get:  a catalogue record needs Arquivos read; a conversation record needs
 *           Mensagens read as well. A MISSING document is judged by its id
 *           alone (`resource == null`), so a `getDoc` of a product-shaped id
 *           that does not exist yet still answers "not found".
 *     list: Arquivos read AND Mensagens read, whatever the query. A list cannot
 *           be narrowed per document (see {@link ReadGuard}), so a user without
 *           Mensagens read reads `arquivos` one document at a time.
 *
 * The verdict on a stored document depends on its `acesso` marker, so that
 * field is server-only (`arquivoMeta.serverOwnedFields`): no client write can
 * set, change or remove it.
 */
export const ARQUIVO_MENSAGEM_READ_GUARD: ReadGuard = {
  functions: [
    '// arquivos: whether a record is the file of a conversation. Printed from the',
    '// classifier constants in packages/schemas/src/storage/arquivoAcesso.ts.',
    '// res = the stored document, or null when it does not exist. See',
    '// packages/rules-gen/src/readGuards.ts.',
    'function arquivoIdDeMensagem(id) {',
    `  return ${ARQUIVO_ID_DE_MENSAGEM_PADROES.map((fonte) => rulesMatches('id', fonte)).join(' || ')};`,
    '}',
    '',
    'function arquivoPastaDeMensagem(fp) {',
    `  return fp is string && ${rulesMatches('fp', ARQUIVO_PASTA_DE_MENSAGEM_PADRAO)};`,
    '}',
    '',
    'function arquivoPastaConfirmaId(fp) {',
    `  return fp == ${q(ARQUIVO_PASTA_EXATA_QUE_CONFIRMA_ID)} || (fp is string && ${rulesMatches('fp', ARQUIVO_PASTA_QUE_CONFIRMA_ID_PADRAO)});`,
    '}',
    '',
    'function arquivoDeMensagem(id, res) {',
    `  return (arquivoIdDeMensagem(id) && (res == null || arquivoPastaConfirmaId(${campo(CAMPO_FILEPATH)})))`,
    `    || (res != null && (${campo(CAMPO_ACESSO)} == ${q(ARQUIVO_ACESSO.mensagem)} || arquivoPastaDeMensagem(${campo(CAMPO_FILEPATH)})));`,
    '}',
  ],
  get: `${PODE_LER_MENSAGENS} || !arquivoDeMensagem(docId, resource)`,
  list: PODE_LER_MENSAGENS,
};
