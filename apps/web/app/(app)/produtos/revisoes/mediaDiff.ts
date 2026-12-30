import type { Proposal } from '@/lib/erp-mcp/console';
import { object } from './presentation';

export type MediaKind = 'videos' | 'anexos';
/** The part of a preview that describes videos or attachments. `depois` is absent on a new product. */
export type MediaPreview = {
  antes?: unknown;
  depois?: unknown;
  removidos?: unknown;
  novos?: unknown;
};
export type MediaRow = {
  change: 'sai' | 'entra' | 'fica';
  /** From 1: in the current list for `sai`, in the proposed list for the others. */
  position: number;
  /** The current position of an item the proposal moves among the ones that stay. */
  movedFrom: number | null;
  /** `null` when the proposal does not know it. Never a file id. */
  nome: string | null;
  tipo: string | null;
  tamanho: number | null;
  arquivoId: string | null;
  uploadId: string | null;
  /** `sai` only: no other position keeps the file, so approval deletes it. */
  deleted: boolean;
};

const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
const rows = (value: unknown) => (Array.isArray(value) ? value.filter(object) : []);
/** What makes two entries the same file: the id comes from the file's content. */
const keyOf = (entry: Record<string, unknown>) => text(entry.arquivoId) ?? text(entry.nome);
/** Each value's place among the others, from 0. */
const ranks = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return values.map((v) => sorted.indexOf(v));
};

/**
 * What a proposal does to a product's videos or attachments, as the operator reads it: first
 * what leaves, then the proposed list in order. `order` is the one of the proposal's input.
 */
export function mediaChanges(media: MediaPreview, order?: unknown): MediaRow[] {
  const staged = rows(media.novos);
  const before = rows(media.antes);
  const after = media.depois === undefined ? staged : rows(media.depois);
  const removed = new Set<unknown>(Array.isArray(media.removidos) ? media.removidos : []);

  // The same file may be listed twice, so each current entry is matched once. An entry the
  // proposal removes is matched last: the other one is the one that stays.
  const free = before.map((_, i) => i).sort((a, b) => +removed.has(a) - +removed.has(b) || a - b);
  const from = after.map((entry) => {
    const key = keyOf(entry);
    const at = key === null ? -1 : free.findIndex((i) => keyOf(before[i]!) === key);
    return at < 0 ? null : free.splice(at, 1)[0]!;
  });
  const kept = from.filter((i) => i !== null);
  const keptRanks = ranks(kept);

  // An attachment entry has no name of its own: it is only in `novos`, in the order the files
  // were sent. The server adds them after the kept ones and then applies `order`, so the new
  // rows' values in `order` give that sequence back. With a repeated file the counts differ
  // and no name can be given for certain.
  const added = from.flatMap((i, at) => (i === null ? [at] : []));
  const sent =
    order == null || (Array.isArray(order) && !order.length)
      ? added
      : Array.isArray(order) && order.length === after.length
        ? added.map((at) => Number(order[at]))
        : null;
  const named =
    added.length === staged.length && (sent !== null || staged.length === 1)
      ? ranks(sent ?? [0])
      : null;

  const leaving = [...free]
    .sort((a, b) => a - b)
    .map((i): MediaRow => {
      const entry = before[i]!;
      const key = keyOf(entry);
      return {
        change: 'sai',
        position: i + 1,
        movedFrom: null,
        nome: text(entry.nome),
        tipo: null,
        tamanho: null,
        arquivoId: text(entry.arquivoId),
        uploadId: null,
        deleted: key === null || !after.some((other) => keyOf(other) === key),
      };
    });
  const proposed = after.map((entry, at): MediaRow => {
    const current = from[at]!;
    const file = current === null && named ? staged[named[added.indexOf(at)]!] : undefined;
    return {
      change: current === null ? 'entra' : 'fica',
      position: at + 1,
      movedFrom:
        current !== null &&
        current !== at &&
        keptRanks[kept.indexOf(current)] !== kept.indexOf(current)
          ? current + 1
          : null,
      nome: text(entry.nome) ?? text(file?.nome),
      tipo: text(file?.tipo),
      tamanho: typeof file?.tamanho === 'number' ? file.tamanho : null,
      arquivoId: text(entry.arquivoId),
      uploadId: text(file?.uploadId),
      deleted: false,
    };
  });
  return [...leaving, ...proposed];
}

const NOUN: Record<MediaKind, [one: string, many: string]> = {
  videos: ['vídeo', 'vídeos'],
  anexos: ['anexo', 'anexos'],
};

/** Whether a proposal can still change the product, already did, or never will. */
export type Phase = 'open' | 'applied' | 'closed';
export const phaseOf = (status: Proposal['status']): Phase =>
  status === 'applied'
    ? 'applied'
    : status === 'rejected' || status === 'withdrawn'
      ? 'closed'
      : 'open';

/** The whole change in one sentence. */
export function mediaSummary(kind: MediaKind, changes: MediaRow[], phase: Phase): string {
  const [one, many] = NOUN[kind];
  const count = (change: MediaRow['change']) => changes.filter((r) => r.change === change).length;
  const [entering, leaving, staying] = [count('entra'), count('sai'), count('fica')];
  if (entering === 1 && leaving === 1 && !staying)
    return `O ${one} atual ${{ open: 'será', applied: 'foi', closed: 'seria' }[phase]} substituído por um novo.`;
  const parts = [
    ...(leaving ? [leaving === 1 ? `sai 1 ${one}` : `saem ${leaving} ${many}`] : []),
    ...(entering
      ? [entering === 1 ? `entra 1 ${one} novo` : `entram ${entering} ${many} novos`]
      : []),
    ...(changes.some((r) => r.movedFrom !== null) ? ['a ordem muda'] : []),
  ];
  if (!parts.length) return `Nenhum ${one} muda.`;
  const sentence =
    parts.length > 1 ? parts.slice(0, -1).join(', ') + ' e ' + parts.at(-1) : parts[0]!;
  return (
    sentence[0]!.toUpperCase() +
    sentence.slice(1) +
    '.' +
    (entering || staying
      ? ''
      : ` O produto ${phase === 'closed' ? 'ficaria' : 'fica'} sem ${many}.`)
  );
}

const TYPES: Record<string, string> = {
  'application/pdf': 'PDF',
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'image/webp': 'WebP',
  'video/mp4': 'MP4',
  'video/quicktime': 'MOV',
};

/** `PDF · 48 KB`: the type from the MIME or the stored file's extension, then the size. */
export function fileDetail(tipo: string | null, tamanho: number | null, filename?: string | null) {
  const ext = /\.([a-z0-9]{2,5})$/i.exec(filename ?? '')?.[1]?.toUpperCase();
  const size =
    tamanho === null
      ? null
      : tamanho < 1024 * 1024
        ? Math.max(1, Math.round(tamanho / 1024)) + ' KB'
        : (tamanho / 1024 / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' MB';
  return [(tipo && TYPES[tipo]) ?? ext, size].filter(Boolean).join(' · ');
}
