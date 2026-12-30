import { createHash, randomUUID } from 'node:crypto';
import { getStorage } from 'firebase-admin/storage';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';
import { arquivoCollection, produtoCollection } from '@delfrance/data/admin/collections';
import { putArquivoAdmin } from '@delfrance/storage/admin';
import {
  anexoSchema,
  buildAnexo,
  docIdSchema,
  FILETYPE,
  filetypeFromMime,
  idFromRefOrNull,
  productAnexoPath,
  productArquivoId,
  productVideoPath,
  videoSchema,
} from '@delfrance/schemas';
import { getAdminApp } from '../lib/admin';
import { authorize, denied, expiry, type Principal } from './auth';
import { photoBits, suppliedBytes, upload, uploadRef } from './photos';
import { PRODUTO_INEXISTENTE, projetar } from './catalogBase';
import { McpError, type Claim, type Tool, type ToolContext } from './types';

// Same limits as the product screen (VideoManager / AnexoManager).
const limits = { video: 30 * 1024 * 1024, anexo: 25 * 1024 * 1024 } as const;
const tipo = z.enum(['video', 'anexo']);
type Tipo = z.infer<typeof tipo>;
export const mediaName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .transform((v) => v.replace(/[\p{Cc}\p{Cf}/\\]/gu, ''));

export const mediaUpload = z.strictObject({
  tipo,
  nome: mediaName.optional(),
  base64: z
    .string()
    .min(4)
    .max(Math.ceil(limits.video / 3) * 4)
    .optional(),
  file: upload.shape.file,
});

const mp4Brands = new Set([
  'isom',
  'iso2',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'M4V ',
  'mmp4',
  'dash',
]);
const imageBrands = new Set([
  'mif1',
  'msf1',
  'miaf',
  'heic',
  'heix',
  'hevc',
  'hevx',
  'avif',
  'avis',
]);
/** Major then compatible brands of a leading `ftyp` box, or [] when there is none. */
function ftypBrands(bytes: Buffer) {
  if (bytes.length < 16 || bytes.toString('ascii', 4, 8) !== 'ftyp') return [];
  const size = bytes.readUInt32BE(0);
  if (size < 16 || size > bytes.length || size > 4096 || size % 4) return [];
  const brands = [bytes.toString('ascii', 8, 12)];
  for (let at = 16; at < size; at += 4) brands.push(bytes.toString('ascii', at, at + 4));
  return brands;
}

/**
 * Identifies the bytes instead of trusting a declared MIME. Videos: MP4 and MOV,
 * which both channels accept. Attachments: PDF and images only, so an attachment
 * can never be served as HTML or script from the bucket.
 */
export function sniffMedia(kind: Tipo, bytes: Buffer) {
  const ascii = (from: number, to: number) => bytes.toString('ascii', from, to);
  if (kind === 'video') {
    const brands = ftypBrands(bytes);
    // HEIC and AVIF images use the same ISO container, so an ftyp box alone
    // proves nothing: require a video brand and refuse any image brand.
    if (brands.length && !brands.some((b) => imageBrands.has(b))) {
      if (brands[0] === 'qt  ') return { contentType: 'video/quicktime', ext: 'mov' };
      if (brands.some((b) => mp4Brands.has(b))) return { contentType: 'video/mp4', ext: 'mp4' };
    }
    throw new McpError('Envie um vídeo MP4 ou MOV.');
  }
  if (ascii(0, 5) === '%PDF-') return { contentType: 'application/pdf', ext: 'pdf' };
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])))
    return { contentType: 'image/jpeg', ext: 'jpeg' };
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    return { contentType: 'image/png', ext: 'png' };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP')
    return { contentType: 'image/webp', ext: 'webp' };
  throw new McpError('Envie o anexo em PDF, JPEG, PNG ou WebP.');
}

const sha512 = (b: Buffer) => createHash('sha512').update(b).digest('hex');
// No storage.rules match covers this prefix, so clients cannot read or write it.
// A bucket lifecycle rule removes the objects after seven days (MCP.md).
const stagingPath = (uid: string, uploadId: string) => `mcp-staging/${uid}/${uploadId}`;
const bucket = () => getStorage(getAdminApp()).bucket();

export async function stageMedia(db: Firestore, person: Principal, raw: unknown) {
  const input = mediaUpload.parse(raw);
  await db.runTransaction((tx) => authorize(db, tx, person, photoBits));
  const bytes = await suppliedBytes(input, limits[input.tipo]);
  const fileName = input.file?.file_name
    ? mediaName.safeParse(input.file.file_name).data
    : undefined;
  return stageMediaBytes(
    db,
    person,
    { tipo: input.tipo, nome: input.nome ?? fileName ?? null },
    bytes,
  );
}

/** Checks and stages one video or attachment, whichever way its bytes arrived. */
export async function stageMediaBytes(
  db: Firestore,
  person: Principal,
  input: { tipo: Tipo; nome: string | null },
  bytes: Buffer,
  claim?: Claim,
) {
  if (!bytes.length || bytes.length > limits[input.tipo])
    throw new McpError('Tamanho inválido para este tipo de arquivo.');
  const { contentType, ext } = sniffMedia(input.tipo, bytes);
  const uploadId = randomUUID(),
    hash = sha512(bytes),
    expiresAt = Date.now() + 7 * 86400000;
  await bucket()
    .file(stagingPath(person.uid, uploadId))
    .save(bytes, { contentType, resumable: false });
  // A request that loses the ticket leaves its private object to the bucket's lifecycle rule.
  const staged = await db.runTransaction(async (tx) => {
    await authorize(db, tx, person, photoBits);
    const claimed = await claim?.(tx);
    if (claimed?.done) return claimed.done;
    tx.create(uploadRef(db, uploadId), {
      uid: person.uid,
      expiresAt,
      expiraEm: expiry(expiresAt),
      kind: 'media',
      tipo: input.tipo,
      hash,
      size: bytes.length,
      contentType,
      ext,
      nome: input.nome,
    });
    claimed?.use({ uploadId, expiresAt });
    return { uploadId, expiresAt };
  });
  return { ...staged, tipo: input.tipo, contentType, size: bytes.length };
}

const meta = z.object({
  kind: z.literal('media'),
  tipo,
  hash: z.string().regex(/^[a-f0-9]{128}$/),
  size: z.number().int().positive(),
  contentType: z.string(),
  ext: z.string().regex(/^[a-z0-9]{2,5}$/),
  nome: z.string().nullable(),
});
async function mediaMeta(db: Firestore, tx: Transaction, uid: string, id: string, kind?: Tipo) {
  const raw = (await tx.get(uploadRef(db, z.uuid().parse(id)))).data();
  if (!raw || raw.uid !== uid || raw.expiresAt <= Date.now())
    throw new McpError('Arquivo ausente ou expirado. Envie novamente com enviar_arquivo.');
  const found = meta.safeParse(raw);
  if (!found.success || (kind && found.data.tipo !== kind))
    throw new McpError(
      'Este envio não é um ' + (kind ? (kind === 'video' ? 'vídeo.' : 'anexo.') : 'arquivo.'),
    );
  return found.data;
}

// Base64 adds a third, and Cloud Run refuses a response above 32 MiB: a whole
// 30 MiB video would not fit in one answer.
const PARTE_BYTES = 8 * 1024 * 1024;

/**
 * One part of a staged file, for the operator to open it before approving. Console only:
 * the object has no download URL and no client may read its prefix. The type is the one
 * `sniffMedia` found in the bytes, so it is never HTML.
 */
export async function stagedFile(
  db: Firestore,
  person: Principal,
  input: { uploadId: string; parte: number },
) {
  const m = await db.runTransaction(async (tx) => {
    await authorize(db, tx, person, photoBits);
    return mediaMeta(db, tx, person.uid, input.uploadId);
  });
  const partes = Math.ceil(m.size / PARTE_BYTES);
  if (input.parte >= partes) throw new McpError('Parte do arquivo inexistente.');
  const file = bucket().file(stagingPath(person.uid, input.uploadId));
  const [exists] = await file.exists();
  if (!exists) throw new McpError('Arquivo expirado. Envie novamente com enviar_arquivo.');
  const start = input.parte * PARTE_BYTES;
  const [bytes] = await file.download({
    start,
    end: Math.min(start + PARTE_BYTES, m.size) - 1,
  });
  return { base64: bytes.toString('base64'), contentType: m.contentType, partes };
}

export const organize = z.strictObject({
  id: docIdSchema.max(180),
  tipo,
  uploadIds: z.array(z.uuid()).max(5).default([]),
  remover: z.array(z.number().int().nonnegative()).max(50).optional(),
  order: z.array(z.number().int().nonnegative()).max(50).optional(),
});
function target(a: { id: string; tipo: Tipo }, m: z.infer<typeof meta>) {
  return {
    docId: productArquivoId(a.id, m.hash),
    storagePath: (a.tipo === 'video' ? productVideoPath : productAnexoPath)(a.id, m.hash, m.ext),
  };
}

/** Copies each staged object to the product's media path, create-first. */
export async function promoteMedia(db: Firestore, person: Principal, input: unknown) {
  const a = organize.parse(input);
  for (const uploadId of a.uploadIds) {
    const m = await db.runTransaction(async (tx) => {
      await authorize(db, tx, person, photoBits);
      const found = await mediaMeta(db, tx, person.uid, uploadId, a.tipo);
      // An arquivo that already holds a url is skipped by putArquivoAdmin anyway:
      // a resumed approval does not download the staged object again.
      const anchor = await tx.get(arquivoCollection.docRef(db, {}, target(a, found).docId));
      return typeof anchor.get('url') === 'string' && anchor.get('url') ? null : found;
    });
    if (!m) continue;
    const file = bucket().file(stagingPath(person.uid, uploadId));
    const [exists] = await file.exists();
    if (!exists) throw new McpError('Arquivo expirado. Envie novamente com enviar_arquivo.');
    const [bytes] = await file.download();
    if (sha512(bytes) !== m.hash) throw denied();
    await putArquivoAdmin({
      db,
      bucket: bucket(),
      ...target(a, m),
      bytes,
      contentType: m.contentType,
      filetype: a.tipo === 'video' ? FILETYPE.video : filetypeFromMime(m.contentType),
      // An attachment entry holds no name: without this one, only the file id is left.
      originalFilename: m.nome,
    });
  }
}

type Entry = { arquivoOuterRef: string } & Record<string, unknown>;

/**
 * One staged video or attachment as the product's `videos`/`anexos` entry,
 * checked inside the tool transaction: the caller's unexpired upload of this
 * kind, its arquivo (if any) at this product's path, and on approval the bytes
 * already promoted (`url`). Shared by `organizar_midia` and `propor_produto`.
 */
export async function stagedMedia(
  ctx: ToolContext,
  a: { id: string; tipo: Tipo },
  uploadId: string,
) {
  const { db, tx } = ctx;
  const m = await mediaMeta(db, tx, ctx.uid, uploadId, a.tipo);
  const { docId, storagePath } = target(a, m);
  const anchor = (await tx.get(arquivoCollection.docRef(db, {}, docId))).data();
  if (
    (anchor && anchor.filepath + '/' + anchor.filename !== storagePath) ||
    (ctx.applying && !anchor?.url)
  )
    throw new McpError('Arquivo pertence a outro cadastro ou envio incompleto.');
  const entry: Entry =
    a.tipo === 'video'
      ? videoSchema.parse({ ...buildAnexo(docId), nomeArquivo: m.nome, dataCadastro: ctx.now })
      : buildAnexo(docId);
  return {
    docId,
    entry,
    novo: { uploadId, nome: m.nome, tamanho: m.size, tipo: m.contentType },
  };
}
export function view(list: Entry[]) {
  return list.map((v, indice) => ({
    indice,
    arquivoId: idFromRefOrNull(v.arquivoOuterRef),
    nome: typeof v.nomeArquivo === 'string' ? v.nomeArquivo : null,
  }));
}

async function organizeMedia(ctx: ToolContext, raw: Record<string, unknown>) {
  const a = organize.parse(raw);
  const video = a.tipo === 'video';
  const field = video ? 'videos' : 'anexos';
  const { db, tx } = ctx;
  const ref = produtoCollection.docRef(db, {}, a.id);
  const stored = (await tx.get(ref)).data();
  if (!stored) throw new McpError(PRODUTO_INEXISTENTE);
  const current = projetar(ctx, a.id, stored);
  const before: Entry[] = video
    ? z.array(videoSchema).parse(current.videos ?? [])
    : z.array(anexoSchema).parse(current.anexos ?? []);
  const removed = new Set(a.remover ?? []);
  if (removed.size !== (a.remover?.length ?? 0) || [...removed].some((i) => i >= before.length))
    throw new McpError('Índice para remover inexistente ou repetido.');
  if (!removed.size && !a.uploadIds.length && !a.order)
    throw new McpError('Nenhuma alteração nos ' + field + '.');
  const list = before.filter((_, i) => !removed.has(i));
  const novos = [];
  for (const uploadId of a.uploadIds) {
    const { docId, entry, novo } = await stagedMedia(ctx, a, uploadId);
    novos.push(novo);
    if (!list.some((v) => idFromRefOrNull(v.arquivoOuterRef) === docId)) list.push(entry);
  }
  const indices = a.order ?? list.map((_, i) => i);
  if (
    indices.length !== list.length ||
    new Set(indices).size !== list.length ||
    indices.some((i) => i >= list.length)
  )
    throw new McpError(
      'A ordem precisa citar cada item restante uma vez. Para excluir, use remover.',
    );
  const after = indices.map((i) => list[i]!);
  return {
    preview: {
      nome: current.nome,
      id: a.id,
      tipo: a.tipo,
      antes: view(before),
      depois: view(after),
      removidos: [...removed].sort((x, y) => x - y),
      novos,
      uploadIds: a.uploadIds,
    },
    warnings:
      video && a.uploadIds.length
        ? [
            'Depois de aprovar, marque na aba Vídeos se cada vídeo vai para o Mercado Livre ou a Shopee. Formato e duração não são preenchidos pelo MCP.',
          ]
        : [],
    links: ['/produtos/' + encodeURIComponent(a.id) + '/editar'],
    apply: () => {
      tx.update(
        ref,
        produtoCollection.parseMerge({ [field]: after, ultimaModificacao: Date.now() }),
      );
    },
    projeta: [{ id: a.id, data: { [field]: after } }],
  };
}

export const mediaTools: Record<string, Tool> = {
  enviar_arquivo: {
    description:
      'Prepare um vídeo (MP4 ou MOV, até 30 MiB) ou anexo (PDF, JPEG, PNG ou WebP, até 25 MiB) privado. Para arquivos locais, prefira preparar_envios. Prefira file para arquivos grandes; base64 cabe só em envios pequenos. Use o uploadId em videos ou anexos de propor_produto (produto novo) ou em organizar_midia. Não altera o produto.',
    schema: mediaUpload,
    permissions: photoBits,
    kind: 'upload',
    async run() {
      throw denied();
    },
  },
  organizar_midia: {
    description:
      'Proponha adicionar, remover e ordenar vídeos ou anexos do produto pai. Consulte os índices em obter_produto (videos[] ou anexos[]). remover lista índices atuais; order é a permutação da lista que sobra (itens mantidos, depois os novos na ordem de uploadIds).',
    schema: organize,
    permissions: photoBits,
    kind: 'proposal',
    run: organizeMedia,
  },
};
