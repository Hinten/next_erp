/**
 * The ONE module that reads and writes `definicoesAmazon` (master plan step 10): a product
 * type's JSON schema for one conta and one parentage level, kept gzipped between requests
 * (`definicaoAmazonGuardadaSchema`, `@delfrance/schemas`). `estrutura.test.ts` pins that no
 * other production file names the handle.
 *
 * ## Read: by id only, and a damaged copy is an absent one
 *
 * {@link lerDefinicaoGuardada} makes one `get` by id, and answers the document with its update
 * time (the confirm's precondition). Absent, a shape that does not parse (`safeParse`, never
 * the soft read, which would hand back the damaged document), another
 * {@link PARAMETROS_DEFINICAO_GUARDADOS}, or another conta, type or parentage than its id
 * says: `null`. {@link abrirConteudoDefinicao} inflates with an
 * {@link MAX_BYTES_INFLADOS_DEFINICAO} output cap, so a damaged document cannot fill the
 * memory: bytes that do not inflate, an output over the cap, text that is not JSON, or JSON
 * that is not `{ esquema, grupos }` is `null`. A Firestore failure is rethrown: only the
 * document's CONTENT can be "absent".
 *
 * ## Writes
 *
 * - {@link guardarDefinicao}: a full `set` of a schema just downloaded. `conteudo` and its
 *   `checksum` are one write, always.
 * - {@link confirmarDefinicao}: an `update` of the new stamp, version and label, under the
 *   read's update time. Only when Amazon's groups changed does it also rewrite `conteudo`,
 *   with its `checksum` and size.
 * - Over {@link MAX_BYTES_GUARDADOS_DEFINICAO} compressed bytes, a new schema is not written
 *   and the stored copy, if any, stays as it was. A confirm whose new groups do not fit still
 *   writes the stamp, version and label (Amazon confirmed the checksum; only the groups stay
 *   old), so a confirmed copy never ages out. The size is measured AFTER gzip, on what would
 *   be stored: a document under 1 MiB is the cap's reason.
 *
 * ## What runs where
 *
 * gzip and gunzip are the ASYNC zlib functions: they run on libuv's thread pool. Building the
 * compact JSON (`JSON.stringify`) and parsing an inflated copy (`JSON.parse`) run on the main
 * thread, a few tens of milliseconds for a 4 MiB schema.
 *
 * ## Root rule 7
 *
 * - The full `set` has no guard, on purpose: last write wins. It writes every field from ONE
 *   request: a schema Amazon served, stamped with the clock BEFORE that request's definition
 *   read. So whichever of two racing writes lands last leaves a consistent copy, at worst one
 *   version old and never marked newer than it is, and the next request past 24 hours checks
 *   it against Amazon's checksum again.
 * - The confirm is a PARTIAL write, so it is tier 1: `update(patch, { lastUpdateTime })` on the
 *   read whose checksum it compared. When another writer replaced the document meanwhile (a
 *   newer schema, or one labelled with other `parametros` by another deploy) or deleted it,
 *   the precondition fails (9, or 5) and NOTHING is written: a stamp, version or label never
 *   lands beside another request's content. Losing is harmless: the document is a cache, the
 *   answer was already built, and the winner's copy stays whole.
 */
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';

import type { Firestore, Timestamp } from 'firebase-admin/firestore';
import { definicaoAmazonCollection } from '@delfrance/data/admin/collections';
import { isFailedPrecondition, isNotFound } from '@delfrance/data/admin/grpcErrors';
import { PARAMETROS_DEFINICAO } from '@delfrance/integrations-amazon-sp-api';
import {
  type ConteudoDefinicaoAmazon,
  type DefinicaoAmazonGuardada,
  type GrupoDefinicaoAmazon,
  type ParentescoDefinicaoAmazon,
  conteudoDefinicaoAmazonSchema,
  definicaoAmazonGuardadaSchema,
  idDefinicaoAmazon,
} from '@delfrance/schemas';

const comprimir = promisify(gzip);
const inflar = promisify(gunzip);

/**
 * The fixed request values a stored schema was read with, joined by `|`, BUILT from the
 * package's constant: changing one there makes every stored copy absent, with no migration.
 */
export const PARAMETROS_DEFINICAO_GUARDADOS = Object.values(PARAMETROS_DEFINICAO).join('|');

/** The largest `conteudo` written, in compressed bytes: the document stays under 1 MiB. */
export const MAX_BYTES_GUARDADOS_DEFINICAO = 900_000;

/** The inflate cap: twice the download cap, so any stored schema fits and nothing more does. */
export const MAX_BYTES_INFLADOS_DEFINICAO = 8 * 1024 * 1024;

/** Whose schema: one conta, one product type, one parentage level. */
export interface ChaveDefinicaoAmazon {
  readonly contaId: string;
  readonly productType: string;
  readonly parentesco: ParentescoDefinicaoAmazon;
}

/** Whether `bytesGuardados` compressed bytes may be written. Pure. */
export function cabeNoArmazemDefinicao(bytesGuardados: number): boolean {
  return bytesGuardados <= MAX_BYTES_GUARDADOS_DEFINICAO;
}

function idDaChave(chave: ChaveDefinicaoAmazon): string {
  return idDefinicaoAmazon(chave.parentesco, chave.productType, chave.contaId);
}

/** A stored copy as one read saw it. */
export interface CopiaLidaDefinicao {
  readonly doc: DefinicaoAmazonGuardada;
  /** The document's update time at this read: the precondition of its confirm. */
  readonly atualizadoEm: Timestamp;
}

/** The stored copy of `chave`, or `null` when absent or damaged (module header). */
export async function lerDefinicaoGuardada(
  db: Firestore,
  chave: ChaveDefinicaoAmazon,
): Promise<CopiaLidaDefinicao | null> {
  const snap = await definicaoAmazonCollection.docRef(db, {}, idDaChave(chave)).get();
  // An existing document always carries its update time.
  if (!snap.exists || snap.updateTime === undefined) return null;
  const lida = definicaoAmazonGuardadaSchema.safeParse(snap.data());
  if (!lida.success) return null;
  const d = lida.data;
  const mesmaChave =
    d.contaId === chave.contaId &&
    d.productType === chave.productType &&
    d.parentesco === chave.parentesco;
  return mesmaChave && d.parametros === PARAMETROS_DEFINICAO_GUARDADOS
    ? { doc: d, atualizadoEm: snap.updateTime }
    : null;
}

/** A zlib refusal of the bytes (not gzip, cut short, a bad checksum) or of the output cap. */
function ehRecusaDoZlib(err: unknown): boolean {
  if (err instanceof RangeError) return true;
  if (typeof err !== 'object' || err === null || !('code' in err)) return false;
  return typeof err.code === 'string' && err.code.startsWith('Z_');
}

/** The stored `{ esquema, grupos }`, or `null` when the bytes are damaged (module header). */
export async function abrirConteudoDefinicao(
  guardada: DefinicaoAmazonGuardada,
): Promise<ConteudoDefinicaoAmazon | null> {
  let texto: string;
  try {
    const bytes = await inflar(guardada.conteudo, {
      maxOutputLength: MAX_BYTES_INFLADOS_DEFINICAO,
    });
    texto = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (err) {
    // zlib's own refusals, and the strict decoder's TypeError on a malformed byte.
    if (ehRecusaDoZlib(err) || err instanceof TypeError) return null;
    throw err;
  }
  let json: unknown;
  try {
    json = JSON.parse(texto);
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
  const lido = conteudoDefinicaoAmazonSchema.safeParse(json);
  return lido.success ? lido.data : null;
}

/** gzip of the COMPACT JSON of `conteudo`: what `conteudo` stores. */
export async function comprimirConteudoDefinicao(
  conteudo: ConteudoDefinicaoAmazon,
): Promise<Uint8Array> {
  return comprimir(JSON.stringify(conteudo));
}

/** What a write did, with the size. */
export interface GravacaoDefinicao {
  /** The document now holds what this request answered. */
  readonly guardada: boolean;
  /** The compressed size of the content written, or that would have been. */
  readonly bytesGuardados: number;
  /** Over {@link MAX_BYTES_GUARDADOS_DEFINICAO}: the content was not written. */
  readonly grandeDemais: boolean;
}

/** A schema just downloaded, as {@link guardarDefinicao} stores it. */
export interface DefinicaoNova {
  readonly checksum: string;
  readonly versao: string | null;
  readonly displayName: string | null;
  readonly conteudo: ConteudoDefinicaoAmazon;
  readonly bytesRecebidos: number;
  readonly buscadoEmMs: number;
  readonly verificadoEmMs: number;
}

/** A full `set` of a downloaded schema, unless it is too big (module header). */
export async function guardarDefinicao(
  db: Firestore,
  chave: ChaveDefinicaoAmazon,
  nova: DefinicaoNova,
): Promise<GravacaoDefinicao> {
  const conteudo = await comprimirConteudoDefinicao(nova.conteudo);
  const bytesGuardados = conteudo.byteLength;
  if (!cabeNoArmazemDefinicao(bytesGuardados)) {
    return { guardada: false, bytesGuardados, grandeDemais: true };
  }
  await definicaoAmazonCollection.set(db, {}, idDaChave(chave), {
    contaId: chave.contaId,
    productType: chave.productType,
    parentesco: chave.parentesco,
    parametros: PARAMETROS_DEFINICAO_GUARDADOS,
    checksum: nova.checksum,
    versao: nova.versao,
    displayName: nova.displayName,
    conteudo,
    bytesRecebidos: nova.bytesRecebidos,
    bytesGuardados,
    buscadoEmMs: nova.buscadoEmMs,
    verificadoEmMs: nova.verificadoEmMs,
  });
  return { guardada: true, bytesGuardados, grandeDemais: false };
}

/** Amazon's confirmation of a stored checksum, with what it answered beside it. */
export interface ConfirmacaoDefinicao {
  readonly verificadoEmMs: number;
  readonly versao: string | null;
  readonly displayName: string | null;
  /** Amazon's new groups, when they differ from the stored ones; `null` when they do not. */
  readonly gruposNovos: readonly GrupoDefinicaoAmazon[] | null;
}

/**
 * Stamp a stored copy as confirmed, under the update time of the read `lida` came from; rewrite
 * its content (with its `checksum`) only when the groups changed and fit (module header).
 * `guardada: false` when another writer replaced or deleted the document since that read
 * (nothing written), or when the new groups do not fit (the stamp alone written).
 */
export async function confirmarDefinicao(
  db: Firestore,
  chave: ChaveDefinicaoAmazon,
  lida: CopiaLidaDefinicao,
  esquema: ConteudoDefinicaoAmazon['esquema'],
  confirmacao: ConfirmacaoDefinicao,
): Promise<GravacaoDefinicao> {
  const carimbo = {
    verificadoEmMs: confirmacao.verificadoEmMs,
    versao: confirmacao.versao,
    displayName: confirmacao.displayName,
  };
  let patch: Record<string, unknown> = carimbo;
  let bytesGuardados = lida.doc.bytesGuardados;
  let grandeDemais = false;
  if (confirmacao.gruposNovos !== null) {
    const conteudo = await comprimirConteudoDefinicao({
      esquema,
      grupos: [...confirmacao.gruposNovos],
    });
    bytesGuardados = conteudo.byteLength;
    grandeDemais = !cabeNoArmazemDefinicao(bytesGuardados);
    // The content and its checksum travel together, always.
    if (!grandeDemais) {
      patch = { ...carimbo, checksum: lida.doc.checksum, conteudo, bytesGuardados };
    }
  }
  try {
    await definicaoAmazonCollection
      .docRef(db, {}, idDaChave(chave))
      .update(definicaoAmazonCollection.parseMerge(patch), { lastUpdateTime: lida.atualizadoEm });
  } catch (err) {
    // Another writer replaced or deleted the document since the read (9, or 5): nothing written.
    if (isFailedPrecondition(err) || isNotFound(err)) {
      return { guardada: false, bytesGuardados, grandeDemais };
    }
    throw err;
  }
  return { guardada: !grandeDemais, bytesGuardados, grandeDemais };
}
