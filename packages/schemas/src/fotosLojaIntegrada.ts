import { z } from 'zod';
import { fotosForVariacao } from './produto/pureLogic/fotosVariacao';
import { posicaoDaImagemLi } from './produtoImportacaoLi';
import { millisSinceEpoch } from './shared/datetime';
import { idDocumentoEstoqueLiSchema } from './sincEstoqueLojaIntegrada';
import { normalizeContentType } from './storage/arquivo';
import { arquivoIdDaRefDeMidia } from './storage/refDeMidia';

/**
 * The photos of a Loja Integrada product (master plan step 11). They all stand on the PARENT. The
 * ERP's list replaces the store's, in this order: post the new ones, look, delete the old ones.
 *
 *  1. {@link candidatasDeFotosLi}: which ERP photos, in which order;
 *  2. {@link ofertaDeFotosLi}: which file of each one the store is offered;
 *  3. {@link contagemFotosLi}: did MORE THAN HALF of the product photos get in? Only then the old set
 *     goes. Otherwise the new ones go and the old set stays;
 *  4. {@link decidirFotosLi}: what a send has to do, from the record of the last one
 *     ({@link registroFotosLiSchema}) and what the store shows now. A right set costs no call.
 *
 * The size chart's photo travels in the list but never counts as a product photo.
 *
 * Pure and total: no clock, no network, no Firestore, and no input throws.
 */

/** The most photos one list may hold, the size chart's included. */
export const MAX_FOTOS_LISTA_LI = 20;

/** The most photos the store keeps on one product (help-center article 911229). */
export const MAX_FOTOS_NA_LOJA_LI = 50;

/** How long a kept old set waits before the same refused list is tried again. */
export const ESPERA_FOTOS_MANTIDAS_LI_MS = 24 * 60 * 60 * 1000;

/* -------------------------------------------------------------------------- */
/*                                  The record                                 */
/* -------------------------------------------------------------------------- */

/**
 * Where a photo change stands. Saved BEFORE the phase's first call:
 *
 *  - `enviando`: posting the new ones; the old set is whole;
 *  - `apagando-antigas`: more than half got in; deleting the old ones;
 *  - `desfazendo`: they did not, or the list changed; deleting the new ones;
 *  - `completa`: the new set stands;
 *  - `mantida`: the old set stands (with none, what got in stays).
 */
export const faseFotosLiSchema = z.enum([
  'enviando',
  'apagando-antigas',
  'desfazendo',
  'completa',
  'mantida',
]);
export type FaseFotosLi = z.infer<typeof faseFotosLiSchema>;

/** Named members of {@link faseFotosLiSchema} — see `delfrance/prefer-schema-enum`. */
export const FASE_FOTOS_LI = {
  enviando: 'enviando',
  apagandoAntigas: 'apagando-antigas',
  desfazendo: 'desfazendo',
  completa: 'completa',
  mantida: 'mantida',
} as const satisfies Record<string, FaseFotosLi>;

const arquivoIdSchema = idDocumentoEstoqueLiSchema;
/** The store's own id of one photo. */
const idImagemSchema = z.number().int().positive();

const fotoPostadaLiSchema = z.object({
  arquivoId: arquivoIdSchema,
  idLi: idImagemSchema,
  tabela: z.boolean(),
});
type FotoPostadaLi = Readonly<z.infer<typeof fotoPostadaLiSchema>>;

/** One of OUR photos, as the store listed it. `posicao` is the store's number: no integer is promised. */
const fotoNaLojaLiSchema = fotoPostadaLiSchema.extend({
  posicao: z.number().nullable(),
  principal: z.boolean().nullable(),
});
export type FotoNaLojaLi = Readonly<z.infer<typeof fotoNaLojaLiSchema>>;

/**
 * What the last send did with the photos. Written only by the publish task, and kept after the job:
 * the next send compares with it.
 *
 * ⚠️ One file may be in `novas` AND in `recusadas`: posted, and never seen in the store. In `novas`,
 * so a photo that shows up late is ours and no extra; in `recusadas`, so it never counts as accepted.
 * A later look that sees it takes it out of `recusadas`.
 */
export const registroFotosLiSchema = z.object({
  /** The store product this record is about. For any other one it says nothing. */
  idLi: z.number().int().positive(),
  fase: faseFotosLiSchema,
  /** The product photos behind `lista`, also the ones we could not offer. */
  totalFotos: z.number().int().nonnegative(),
  /** What we offered, in order. */
  lista: z
    .array(z.object({ arquivoId: arquivoIdSchema, tabela: z.boolean() }))
    .max(MAX_FOTOS_LISTA_LI),
  /** The photos of `lista` we posted, with their store ids. */
  novas: z.array(fotoPostadaLiSchema).default([]),
  /** Answered with a 4xx, or posted and still not seen after the check's last look. */
  recusadas: z.array(arquivoIdSchema).default([]),
  /** The store photos this run replaces, fixed by its first photo read. */
  antigas: z.array(idImagemSchema).default([]),
  /**
   * A POST that may have landed, and every photo the store showed right before it. After a cut POST,
   * only an id that is neither in `vistas` nor already ours can be it: a photo that stood there
   * before must never be taken for ours, because ours may be deleted.
   */
  emEnvio: z
    .object({ arquivoId: arquivoIdSchema, vistas: z.array(idImagemSchema) })
    .nullable()
    .default(null),
  /** OUR photos as the store listed them at our last look. */
  naLoja: z.array(fotoNaLojaLiSchema).default([]),
  /** The last phase change. */
  em: millisSinceEpoch(),
});
export type RegistroFotosLi = z.infer<typeof registroFotosLiSchema>;

/* -------------------------------------------------------------------------- */
/*                                   The list                                  */
/* -------------------------------------------------------------------------- */

/** One ERP photo: the ids its refs name, `null` where a ref is missing or cannot be read. */
export interface CandidataFotoLi {
  /** The original file. */
  readonly arquivoId: string | null;
  /** Its JPEG copy. The ref is stored before the copy exists. */
  readonly jpegId: string | null;
  /** The size chart's photo, never a product photo. */
  readonly tabela: boolean;
}

interface FotoLida {
  readonly arquivoId: string | null;
  readonly jpegId: string | null;
  readonly variantePath: unknown;
}

/** Always a NEW object: two unreadable photos are two photos. */
function lerFoto(bruta: unknown): FotoLida {
  const foto =
    typeof bruta === 'object' && bruta !== null ? (bruta as Record<string, unknown>) : {};
  const campo = (nome: string) => (Object.hasOwn(foto, nome) ? foto[nome] : undefined);
  return {
    arquivoId: arquivoIdDaRefDeMidia(campo('arquivoOuterRef')),
    jpegId: arquivoIdDaRefDeMidia(campo('arquivoJpegOuterRef')),
    variantePath: campo('variantePath'),
  };
}

/** A stored photo list. A value that is no list is ONE unreadable photo, never "no photo". */
function lerFotos(valor: unknown): FotoLida[] {
  if (valor === null || valor === undefined) return [];
  return Array.isArray(valor) ? valor.map(lerFoto) : [lerFoto(null)];
}

/**
 * The photos of one family: the first one of each child (`filhos`, already in their order), then the
 * parent's, without repeats, then the size chart's first one. At most {@link MAX_FOTOS_LISTA_LI}: the
 * chart takes the last place of a full list, unless its photo is already there. No product photo: an
 * empty list, whatever the chart has.
 *
 * Takes the stored values RAW: both stored ref forms are read here, and a schema parse may refuse one.
 * A photo whose refs cannot be read stays in the list: it counts as one we cannot offer.
 *
 * The same photo: the same ORIGINAL file id. Without one, the same stored element (three children
 * that fall back to one unreadable parent photo give it once).
 */
export function candidatasDeFotosLi(e: {
  readonly filhos: readonly { readonly fotos: unknown; readonly variacoesUid: unknown }[];
  readonly fotosDoPai: unknown;
  readonly fotosDaTabela: unknown;
}): CandidataFotoLi[] {
  const doPai = lerFotos(e.fotosDoPai);
  const doProduto = new Map<string | FotoLida, CandidataFotoLi>();
  const juntar = (foto: FotoLida) => {
    const chave = foto.arquivoId ?? foto;
    if (doProduto.has(chave)) return;
    doProduto.set(chave, { arquivoId: foto.arquivoId, jpegId: foto.jpegId, tabela: false });
  };
  for (const filho of e.filhos) {
    const uids = Array.isArray(filho.variacoesUid) ? (filho.variacoesUid as unknown[]) : [];
    const primeira = fotosForVariacao(
      lerFotos(filho.fotos),
      doPai,
      uids.filter((uid) => typeof uid === 'string'),
    )[0];
    if (primeira !== undefined) juntar(primeira);
  }
  for (const foto of doPai) juntar(foto);

  const lista = [...doProduto.values()].slice(0, MAX_FOTOS_LISTA_LI);
  const tabela = lerFotos(e.fotosDaTabela)[0];
  if (lista.length === 0 || tabela === undefined) return lista;
  if (tabela.arquivoId !== null && lista.some((c) => c.arquivoId === tabela.arquivoId))
    return lista;
  const { arquivoId, jpegId } = tabela;
  return [...lista.slice(0, MAX_FOTOS_LISTA_LI - 1), { arquivoId, jpegId, tabela: true }];
}

/** A file the store can download: it stands in the map only with a usable file AND address. */
export interface ArquivoDaFotoLi {
  readonly contentType: string | null;
}

export interface FotoOferecidaLi {
  /** The file the store is offered: the JPEG copy's id, or the original's. */
  readonly arquivoId: string;
  /** Always a bare lower-case `image/…`, with no parameter. */
  readonly mime: string;
  readonly tabela: boolean;
}

export interface FotoNaoOferecidaLi extends CandidataFotoLi {
  /** `nao-e-imagem`: there is a file, and its stored type says it is no image. */
  readonly motivo: 'sem-arquivo' | 'nao-e-imagem';
}

export interface OfertaDeFotosLi {
  readonly lista: readonly FotoOferecidaLi[];
  readonly naoOferecidas: readonly FotoNaoOferecidaLi[];
  /** The product photos in both lists, the chart's left out. */
  readonly totalFotos: number;
}

const MIME_JPEG = 'image/jpeg';

/** An original's type as the store takes it, else `null`. No stored type counts as JPEG. */
function mimeDoOriginal(contentType: string | null): string | null {
  const mime = normalizeContentType(contentType ?? '');
  if (mime === '' || mime === 'image/jpg') return MIME_JPEG;
  return /^image\/[a-z0-9][a-z0-9.+-]*$/.test(mime) ? mime : null;
}

/**
 * The file of each photo: its JPEG copy when that file is usable, else the original with its OWN
 * type (a WebP goes as WebP: whether it is taken is the store's answer). So a copy that appears later
 * is another file, and the next send changes the set.
 *
 * Two photos with one and the same file are one photo: the second is neither offered nor counted.
 */
export function ofertaDeFotosLi(
  candidatas: readonly CandidataFotoLi[],
  arquivos: ReadonlyMap<string, ArquivoDaFotoLi>,
): OfertaDeFotosLi {
  const lista = new Map<string, FotoOferecidaLi>();
  const naoOferecidas: FotoNaoOferecidaLi[] = [];
  const oferecer = (arquivoId: string, mime: string, tabela: boolean) => {
    if (!lista.has(arquivoId)) lista.set(arquivoId, { arquivoId, mime, tabela });
  };
  for (const c of candidatas) {
    if (c.jpegId !== null && arquivos.has(c.jpegId)) {
      oferecer(c.jpegId, MIME_JPEG, c.tabela);
      continue;
    }
    const original = c.arquivoId === null ? undefined : arquivos.get(c.arquivoId);
    if (c.arquivoId === null || original === undefined) {
      naoOferecidas.push({ ...c, motivo: 'sem-arquivo' });
      continue;
    }
    const mime = mimeDoOriginal(original.contentType);
    if (mime === null) naoOferecidas.push({ ...c, motivo: 'nao-e-imagem' });
    else oferecer(c.arquivoId, mime, c.tabela);
  }
  const oferecidas = [...lista.values()];
  const totalFotos = [...oferecidas, ...naoOferecidas].filter((f) => !f.tabela).length;
  return { lista: oferecidas, naoOferecidas, totalFotos };
}

/* -------------------------------------------------------------------------- */
/*                                 The decision                                */
/* -------------------------------------------------------------------------- */

const maisDaMetade = (n: number, total: number) => 2 * n > total;

/**
 * Did more than half of the product photos get in (`maioria`), can they still (`alcancavel`), or not
 * any more (`perdida`)? Exactly half is not more than half. The chart never counts; a photo we could
 * not offer counts in the total.
 *
 * Accepted: in `novas` and not in `recusadas`. Not tried yet: in neither. An undo empties `novas` and
 * keeps `recusadas`, so it does not change a `perdida`.
 */
export function contagemFotosLi(
  r: Pick<RegistroFotosLi, 'lista' | 'novas' | 'recusadas' | 'totalFotos'>,
): 'maioria' | 'alcancavel' | 'perdida' {
  const recusadas = new Set(r.recusadas);
  const postadas = new Set(r.novas.filter((f) => !f.tabela).map((f) => f.arquivoId));
  const aceitas = [...postadas].filter((id) => !recusadas.has(id)).length;
  const faltam = r.lista.filter(
    (f) => !f.tabela && !postadas.has(f.arquivoId) && !recusadas.has(f.arquivoId),
  ).length;
  if (maisDaMetade(aceitas, r.totalFotos)) return 'maioria';
  return maisDaMetade(aceitas + faltam, r.totalFotos) ? 'alcancavel' : 'perdida';
}

/** One photo of the store's detail: what a decision reads of it. */
export interface ImagemDoDetalheLi {
  readonly id: number;
  readonly posicao?: unknown;
  readonly principal?: unknown;
}

export type DecisaoFotosLi =
  /** No photo call. Every reason but `igual` is a note for the person. */
  | {
      readonly acao: 'nada';
      readonly motivo:
        | 'igual'
        | 'mantida-recente'
        | 'sem-fotos-no-erp'
        | 'poucos-arquivos'
        | 'tabela-nao-encontrada'
        | 'muitas-fotos';
    }
  /** Our set is right; delete only these other photos. */
  | { readonly acao: 'apagar-extras'; readonly ids: readonly number[] }
  /** Post what is missing of the record's list, with today's `totalFotos`. */
  | { readonly acao: 'continuar' }
  /** Finish the deletes of the open phase, close it, then read the store and decide again. */
  | { readonly acao: 'terminar' }
  /** Delete our `novas` (phase `desfazendo`), close as `mantida`, then read and decide again. */
  | { readonly acao: 'desfazer' }
  /** A new record: post the whole list. `antigas` go after it, `nossas` is its first `naLoja`. */
  | {
      readonly acao: 'comecar';
      readonly antigas: readonly number[];
      readonly nossas: readonly FotoNaLojaLi[];
    };

/**
 * What a send does with the photos. The first line that matches wins:
 *
 *  1. a delete phase is open: `terminar`;
 *  2. a posting phase is open. The same list: `continuar`. Another list, and a photo of the old set
 *     still stands: `desfazer`. Else our new ones are the old set now, and the lines below decide;
 *  3. the produto's chart cannot be found (the list is not complete), or the ERP has no product photo;
 *  4. no file for any product photo, or for half of them or fewer while there is something to replace;
 *  5. `completa`, the same list, and every photo of ours still in its place: nothing, or only the
 *     photos that are not ours go (never while `primeira`);
 *  6. `mantida` less than 24 hours ago, the same list, a photo in the store that is not our chart's,
 *     and too many refused for this list ({@link contagemFotosLi}): wait. An undo for another reason
 *     refused nothing, so it does not wait;
 *  7. the old and the new ones together are more than the store keeps;
 *  8. start: what may be deleted is the old set.
 *
 * `primeira`: the parent is still one of OUR unfinished products. Then only photos we posted may ever
 * be deleted. The record of another store product is ignored.
 *
 * ⚠️ `imagens` is the store's WHOLE list, never one that did not read. A record with an open `emEnvio`
 * is resolved first: a photo that landed unnoticed would count here as somebody else's.
 *
 * The same list: the same file ids in the same order. In its place: the same `posicao` (`'0'` is `0`)
 * and the same `principal`.
 */
export function decidirFotosLi(e: {
  readonly registro: RegistroFotosLi | null;
  readonly idLi: number;
  readonly oferta: OfertaDeFotosLi;
  readonly tabelaEncontrada: boolean;
  readonly imagens: readonly ImagemDoDetalheLi[];
  readonly primeira: boolean;
  readonly agoraMs: number;
}): DecisaoFotosLi {
  const { oferta, imagens } = e;
  const r = e.registro !== null && e.registro.idLi === e.idLi ? e.registro : null;
  const nossas = new Map<number, FotoPostadaLi>(
    [...(r?.naLoja ?? []), ...(r?.novas ?? [])].map((f) => [f.idLi, f]),
  );
  const nossasNaLoja = imagens.flatMap((imagem): FotoNaLojaLi[] => {
    const nossa = nossas.get(imagem.id);
    if (nossa === undefined) return [];
    const { arquivoId, idLi, tabela } = nossa;
    const principal = typeof imagem.principal === 'boolean' ? imagem.principal : null;
    return [{ arquivoId, idLi, tabela, posicao: posicaoDaImagemLi(imagem.posicao), principal }];
  });

  let bloqueio: 'tabela-nao-encontrada' | 'sem-fotos-no-erp' | null = null;
  if (!e.tabelaEncontrada) bloqueio = 'tabela-nao-encontrada';
  else if (oferta.totalFotos === 0) bloqueio = 'sem-fotos-no-erp';
  const mesma =
    r !== null &&
    bloqueio === null &&
    r.lista.length === oferta.lista.length &&
    r.lista.every((f, i) => f.arquivoId === oferta.lista[i]?.arquivoId);

  // 1
  if (r?.fase === FASE_FOTOS_LI.apagandoAntigas || r?.fase === FASE_FOTOS_LI.desfazendo) {
    return { acao: 'terminar' };
  }
  // 2
  if (r?.fase === FASE_FOTOS_LI.enviando) {
    if (mesma) return { acao: 'continuar' };
    if (imagens.some((i) => r.antigas.includes(i.id))) return { acao: 'desfazer' };
  }
  // 3
  if (bloqueio !== null) return { acao: 'nada', motivo: bloqueio };
  // 4
  const antigas = e.primeira ? nossasNaLoja.map((f) => f.idLi) : imagens.map((i) => i.id);
  const oferecidas = oferta.lista.filter((f) => !f.tabela).length;
  if (oferecidas === 0 || (antigas.length > 0 && !maisDaMetade(oferecidas, oferta.totalFotos))) {
    return { acao: 'nada', motivo: 'poucos-arquivos' };
  }
  // 5
  const noLugar = (f: FotoNaLojaLi) =>
    nossasNaLoja.some(
      (n) => n.idLi === f.idLi && n.posicao === f.posicao && n.principal === f.principal,
    );
  if (
    mesma &&
    r.fase === FASE_FOTOS_LI.completa &&
    r.naLoja.some((f) => !f.tabela) &&
    r.naLoja.every(noLugar)
  ) {
    const extras = imagens.filter((i) => !nossas.has(i.id)).map((i) => i.id);
    return e.primeira || extras.length === 0
      ? { acao: 'nada', motivo: 'igual' }
      : { acao: 'apagar-extras', ids: extras };
  }
  // 6
  if (
    mesma &&
    r.fase === FASE_FOTOS_LI.mantida &&
    e.agoraMs - r.em < ESPERA_FOTOS_MANTIDAS_LI_MS &&
    imagens.some((i) => nossas.get(i.id)?.tabela !== true) &&
    contagemFotosLi({ ...r, totalFotos: oferta.totalFotos }) === 'perdida'
  ) {
    return { acao: 'nada', motivo: 'mantida-recente' };
  }
  // 7
  if (imagens.length + oferta.lista.length > MAX_FOTOS_NA_LOJA_LI) {
    return { acao: 'nada', motivo: 'muitas-fotos' };
  }
  // 8
  return { acao: 'comecar', antigas, nossas: nossasNaLoja };
}
