import { MERCADO_LIVRE_STORAGE_ROOT, STORAGE_ROOT } from './storagePaths';

/**
 * Which `arquivos` records belong to a conversation — pure and total: no clock,
 * no network, no Firestore.
 *
 * A file record is either catalogue content (a product photo, video or
 * attachment, a size-chart photo) or the media of a message (an inbound
 * WhatsApp file, an inbox composer upload, a Mercado Livre post-sale or claim
 * attachment). The two populations share one collection, and this module is the
 * single TypeScript statement of how to tell them apart. Every surface that
 * needs the answer imports it; a surface that cannot import TypeScript (the
 * generated rulesets) prints the same logic from the constants exported below
 * and is tested row by row against {@link arquivoDeMensagem}.
 *
 * Three independent signals, none of which needs a backfill for files this app
 * wrote:
 *
 * 1. **The document id** — `wa_<mediaId>` (`whatsappArquivoId`) and
 *    `chat_<128 hex>` (`chatArquivoId`) — confirmed by the stored folder when
 *    the document exists.
 * 2. **The stored folder** (`filepath`) — under `whatsapp` or `mercado-livre`.
 * 3. **`acesso: 'mensagem'`** — a server-only stamp for the legacy records that
 *    neither an id nor a folder can identify
 *    (`tools/migrations/arquivo-acesso.README.md`).
 *
 * ⚠️ **The exact folder `chat` alone is NOT a signal.** The legacy uploader keyed
 * a record by content hash and overwrote `filepath` on every upload of the same
 * bytes, so a bare-hash record whose folder reads `chat` may be a product photo
 * that was also sent in a conversation. `chat` only CONFIRMS a chat-shaped id.
 *
 * ⚠️ **The id alone is not a signal either, once the document exists.** Owner
 * media ids are `<ownerId>_<hash>`, so an owner whose id is literally `chat` or
 * `wa` produces `chat_<hash>` / `wa_<hash>`. Such a record stores an owner
 * folder (`produtos/chat/originals`), which does not confirm the id, so it stays
 * catalogue content. A MISSING document has no folder to consult: there a
 * chat-shaped id counts as message media.
 *
 * What the fold treats as equal: nothing is folded. Ids, folders and the stamp
 * are compared verbatim — case, padding and a longer lookalike stay distinct
 * (`Mensagem` ≠ `mensagem`, `whatsappx/1` ≠ `whatsapp/1`, `xchat_<hash>` ≠
 * `chat_<hash>`, 127 hex ≠ 128 hex). `arquivoAcesso.test.ts` pins both sides.
 */

/** The values of the server-only `acesso` stamp. One today. */
export const ARQUIVO_ACESSO_VALUES = ['mensagem'] as const;

export type ArquivoAcesso = (typeof ARQUIVO_ACESSO_VALUES)[number];

/** Named members of {@link ARQUIVO_ACESSO_VALUES}. */
export const ARQUIVO_ACESSO = {
  mensagem: 'mensagem',
} as const satisfies Record<string, ArquivoAcesso>;

/** The field that carries the stamp on an `arquivos` document. */
export const ARQUIVO_ACESSO_FIELD = 'acesso';

/**
 * Regex SOURCES of the document ids that name message media. Whole-string
 * patterns with explicit anchors, so one source reads the same in JavaScript
 * and in a rules `matches()` (RE2).
 *
 * ⚠️ `.` is the only construct the two engines read differently, and only for
 * `\r`, U+2028 and U+2029 (JavaScript excludes them, RE2 does not). No id or
 * folder this app or the legacy one writes holds a line terminator.
 */
export const ARQUIVO_ID_DE_MENSAGEM_PADROES = ['^wa_.*$', '^chat_[0-9a-f]{128}$'] as const;

/** The storage roots whose records are always message media. */
export const ARQUIVO_RAIZES_DE_MENSAGEM = [
  STORAGE_ROOT.whatsapp,
  MERCADO_LIVRE_STORAGE_ROOT,
] as const;

/** Regex source: a folder that is one of {@link ARQUIVO_RAIZES_DE_MENSAGEM} or sits under it. */
export const ARQUIVO_PASTA_DE_MENSAGEM_PADRAO = `^(${ARQUIVO_RAIZES_DE_MENSAGEM.join('|')})(/.*)?$`;

/**
 * The folder that confirms a chat-shaped id by EQUALITY (the composer's
 * `chat`). Never a classifier by itself — see the ⚠️ in the file header.
 */
export const ARQUIVO_PASTA_EXATA_QUE_CONFIRMA_ID = STORAGE_ROOT.chat;

/** Regex source: the other folders that confirm a chat-shaped id (`whatsapp` and below). */
export const ARQUIVO_PASTA_QUE_CONFIRMA_ID_PADRAO = `^${STORAGE_ROOT.whatsapp}(/.*)?$`;

const ID_DE_MENSAGEM = ARQUIVO_ID_DE_MENSAGEM_PADROES.map((fonte) => new RegExp(fonte));
const PASTA_DE_MENSAGEM = new RegExp(ARQUIVO_PASTA_DE_MENSAGEM_PADRAO);
const PASTA_QUE_CONFIRMA_ID = new RegExp(ARQUIVO_PASTA_QUE_CONFIRMA_ID_PADRAO);

/** The two fields of an `arquivos` document the classifier reads. */
export interface ArquivoDadosDeAcesso {
  filepath?: unknown;
  acesso?: unknown;
}

/** The projection a reader needs to classify a stored document. */
export const ARQUIVO_ACESSO_CAMPOS_LIDOS = ['filepath', ARQUIVO_ACESSO_FIELD] as const;

/**
 * True when `id` has the SHAPE of a message-media id: `wa_…` or
 * `chat_<128 lowercase hex>`. A shape only — see {@link arquivoDeMensagem} for
 * the verdict on a document.
 */
export function arquivoIdDeMensagem(id: string): boolean {
  return ID_DE_MENSAGEM.some((padrao) => padrao.test(id));
}

/**
 * True when `filepath` is a message-media root or sits under one
 * (`whatsapp`, `whatsapp/<conta>`, `mercado-livre/<conta>/packs/<pack>`). A
 * non-string is never message media.
 */
export function arquivoPastaDeMensagem(filepath: unknown): boolean {
  return typeof filepath === 'string' && PASTA_DE_MENSAGEM.test(filepath);
}

/**
 * True when `filepath` CONFIRMS a chat-shaped id: exactly `chat`, or `whatsapp`
 * and below. A non-string confirms nothing.
 */
export function arquivoPastaConfirmaIdDeMensagem(filepath: unknown): boolean {
  return (
    typeof filepath === 'string' &&
    (filepath === ARQUIVO_PASTA_EXATA_QUE_CONFIRMA_ID || PASTA_QUE_CONFIRMA_ID.test(filepath))
  );
}

/**
 * Whether the `arquivos` record `id` is the media of a message.
 *
 * `data` is the stored document, or `null` when it does not exist:
 *
 *     (idDeMensagem(id) AND (data == null OR pastaConfirmaId(data.filepath)))
 *  OR (data != null AND (data.acesso == 'mensagem' OR pastaDeMensagem(data.filepath)))
 *
 * So a missing document with a chat-shaped id IS message media, a missing
 * document with any other id is not, and a stored document is judged by its
 * folder and its stamp — the id only counts when the folder confirms it.
 */
export function arquivoDeMensagem(id: string, data: ArquivoDadosDeAcesso | null): boolean {
  if (data === null || data === undefined) return arquivoIdDeMensagem(id);
  if (arquivoIdDeMensagem(id) && arquivoPastaConfirmaIdDeMensagem(data.filepath)) return true;
  return data.acesso === ARQUIVO_ACESSO.mensagem || arquivoPastaDeMensagem(data.filepath);
}
