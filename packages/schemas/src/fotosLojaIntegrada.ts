import { z } from 'zod';
import { fotosForVariacao } from './produto/pureLogic/fotosVariacao';
import { posicaoDaImagemLi } from './produtoImportacaoLi';
import { millisSinceEpoch } from './shared/datetime';
import type { ResultadoFotosRecusadasLi } from './mensagensAnuncioLojaIntegrada';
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
 *     ({@link registroFotosLiSchema}) and what the store shows now. A right set costs no call;
 *  5. the steps of a send, each on one read of the store: {@link resolverEmEnvioLi} (a POST that may
 *     have landed), {@link proximaFotoLi} (what to post next), {@link conferenciaDasFotosLi} (the
 *     look after the posts), {@link alvosDaFaseLi}, {@link semFotoApagadaLi} and {@link fecharFaseLi}
 *     (the deletes).
 *
 * The size chart's photo travels in the list but never counts as a product photo.
 *
 * Pure and total: no clock, no network, no Firestore, and no input throws but a phase
 * {@link fecharFaseLi} cannot close.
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
  /**
   * The old set: the store photos the new one replaces, less the ones already deleted. Empty once the
   * phase is closed.
   */
  antigas: z.array(idImagemSchema).default([]),
  /**
   * A POST that may have landed, every photo the store showed right before it, and when it was
   * reserved. After a cut POST, only an id that is neither in `vistas` nor already ours can be it: a
   * photo that stood there before must never be taken for ours, because ours may be deleted.
   */
  emEnvio: z
    .object({ arquivoId: arquivoIdSchema, vistas: z.array(idImagemSchema), em: millisSinceEpoch() })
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
 * chart takes the last place of a full list, unless its photo is already there. A photo keeps its place
 * also when its file turns out to be unusable. No product photo: an empty list, whatever the chart has.
 *
 * Takes the stored values RAW: both stored ref forms are read here, and a schema parse may refuse one.
 * A photo whose refs cannot be read stays in the list: it counts as one we cannot offer.
 *
 * The same photo: the same ORIGINAL file id. Without one, the same stored element (three children
 * that fall back to one unreadable parent photo give it once).
 */
export function candidatasDeFotosLi(e: EntradaCandidatasLi): CandidataFotoLi[] {
  return percorrerCandidatas(e).map((p) => p.candidata);
}

type EntradaCandidatasLi = {
  readonly filhos: readonly { readonly fotos: unknown; readonly variacoesUid: unknown }[];
  readonly fotosDoPai: unknown;
  readonly fotosDaTabela: unknown;
};

/**
 * Where the ERP keeps one candidate: the first photo of the child at that index of `filhos`, the
 * parent's photo at `indice` of its stored list (an unreadable element counted), or the chart's.
 */
export interface OrigemFotoLi {
  readonly de: number | 'pai' | 'tabela';
  readonly indice: number;
}

/**
 * Where each of {@link candidatasDeFotosLi}'s photos comes from, in the same order: both come from
 * one walk. A child that falls back to a parent photo names the parent's place, never the child.
 */
export function origemDasCandidatasLi(e: EntradaCandidatasLi): OrigemFotoLi[] {
  return percorrerCandidatas(e).map((p) => p.origem);
}

function percorrerCandidatas(
  e: EntradaCandidatasLi,
): { readonly candidata: CandidataFotoLi; readonly origem: OrigemFotoLi }[] {
  const doPai = lerFotos(e.fotosDoPai);
  const doProduto = new Map<
    string | FotoLida,
    { readonly candidata: CandidataFotoLi; readonly origem: OrigemFotoLi }
  >();
  const juntar = (foto: FotoLida, origem: OrigemFotoLi) => {
    const chave = foto.arquivoId ?? foto;
    if (doProduto.has(chave)) return;
    const candidata = { arquivoId: foto.arquivoId, jpegId: foto.jpegId, tabela: false };
    doProduto.set(chave, { candidata, origem });
  };
  for (const [i, filho] of e.filhos.entries()) {
    const uids = Array.isArray(filho.variacoesUid) ? (filho.variacoesUid as unknown[]) : [];
    const primeira = fotosForVariacao(
      lerFotos(filho.fotos),
      doPai,
      uids.filter((uid) => typeof uid === 'string'),
    )[0];
    if (primeira === undefined) continue;
    const noPai = doPai.indexOf(primeira);
    juntar(primeira, noPai === -1 ? { de: i, indice: 0 } : { de: 'pai', indice: noPai });
  }
  for (const [indice, foto] of doPai.entries()) juntar(foto, { de: 'pai', indice });

  const lista = [...doProduto.values()].slice(0, MAX_FOTOS_LISTA_LI);
  const tabela = lerFotos(e.fotosDaTabela)[0];
  if (lista.length === 0 || tabela === undefined) return lista;
  if (tabela.arquivoId !== null && lista.some((c) => c.candidata.arquivoId === tabela.arquivoId))
    return lista;
  const { arquivoId, jpegId } = tabela;
  return [
    ...lista.slice(0, MAX_FOTOS_LISTA_LI - 1),
    { candidata: { arquivoId, jpegId, tabela: true }, origem: { de: 'tabela', indice: 0 } },
  ];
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

/** A photo list to count over: a record's, or today's offer. */
interface ListaContadaLi {
  readonly lista: readonly { readonly arquivoId: string; readonly tabela: boolean }[];
  readonly totalFotos: number;
}

/**
 * Did more than half of the product photos get in (`maioria`), can they still (`alcancavel`), or not
 * any more (`perdida`)? Exactly half is not more than half. The chart never counts (`lista` says which
 * one it is); a photo we could not offer counts in the total.
 *
 * Accepted: in `novas` and not in `recusadas`. Not tried yet: in neither. An undo leaves in `novas`
 * only photos the store was not showing and keeps `recusadas`, so it does not change a `perdida`.
 */
export function contagemFotosLi(
  r: ListaContadaLi & {
    readonly novas: readonly { readonly arquivoId: string }[];
    readonly recusadas: readonly string[];
  },
): 'maioria' | 'alcancavel' | 'perdida' {
  const postadas = new Set(r.novas.map((f) => f.arquivoId));
  const possiveis = r.lista.filter((f) => !f.tabela && !r.recusadas.includes(f.arquivoId));
  const aceitas = possiveis.filter((f) => postadas.has(f.arquivoId));
  if (maisDaMetade(aceitas.length, r.totalFotos)) return 'maioria';
  return maisDaMetade(possiveis.length, r.totalFotos) ? 'alcancavel' : 'perdida';
}

/** One photo of the store's detail: what a decision reads of it. */
export interface ImagemDoDetalheLi {
  readonly id: number;
  readonly posicao?: unknown;
  readonly principal?: unknown;
}

export type DecisaoFotosLi =
  /** No photo call. */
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
  /**
   * Our set is right; delete only these other photos (phase `apagando-antigas`). The record goes on
   * with the counts line 5 took: today's `lista` and `totalFotos` for a `mantida` one, its own for a
   * `completa` one.
   */
  | { readonly acao: 'apagar-extras'; readonly ids: readonly number[] }
  /**
   * Store today's `lista` and `totalFotos` in the record (the same files: only a chart flag or the
   * total may differ), and post what is missing.
   */
  | { readonly acao: 'continuar' }
  /** Finish the deletes of the open phase and close it, then decide again. */
  | { readonly acao: 'terminar' }
  /** Delete our `novas` (phase `desfazendo`), close as `mantida`, then decide again. */
  | { readonly acao: 'desfazer' }
  /**
   * A new record: post the whole list. `antigas` go after it, `nossas` is its first `naLoja`. ⚠️ A
   * photo we posted that the store never showed is in neither. If it shows up later it is nobody's:
   * it stays while `primeira`, and the next send after that deletes it.
   */
  | {
      readonly acao: 'comecar';
      readonly antigas: readonly number[];
      readonly nossas: readonly FotoNaLojaLi[];
    };

/**
 * What a send does with the photos. The first line that matches wins:
 *
 *  1. a delete phase is open, and what it leaves still stands: `terminar`. `apagando-antigas` leaves
 *     more than half of the new product photos, `desfazendo` a photo of the old set. Else a person
 *     deleted them meanwhile: what stands is the old set now, and lines 3 to 8 decide;
 *  2. a posting phase is open. The same list: `continuar` (its refusals stand, however old). Another
 *     list, or line 3 holds, and a photo of the old set still stands: `desfazer`. Else our new ones are
 *     the old set now, and the lines below decide;
 *  3. the produto's chart cannot be found (the list is not complete), or the ERP has no product photo;
 *  4. no file for any product photo, or for half of them or fewer while there is something to replace;
 *  5. our set is whole: the same list, each of its files posted or refused, every photo we posted
 *     stands (the refused ones aside), a product photo among them, and the ones of our last look are in
 *     their place. Then only what may be deleted and is not of this set goes: other people's photos and
 *     our older ones. With none, nothing. The phase is `completa`, or `mantida` and more than half of
 *     TODAY's photos stand by now: some showed up late, or photos with no file left the ERP;
 *  6. `mantida` less than 24 hours ago, the same list, a photo in the store that is not our chart's,
 *     and too many refused for this list ({@link contagemFotosLi}): wait. An undo for another reason
 *     refused nothing, so it does not wait;
 *  7. the old and the new ones together are more than the store keeps;
 *  8. start: what may be deleted is the old set.
 *
 * Lines 3, 4, 6 and 7 answer `nada`, with the reason. Lines 1, 5 and 6 count what stands NOW: a photo
 * seen late is accepted, one deleted since is not. Our old chart alone is no old set.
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
  const nossas = nossasPorIdLi(r);
  const nossasNaLoja = nossasNaLojaLi(r, imagens);

  let bloqueio: 'tabela-nao-encontrada' | 'sem-fotos-no-erp' | null = null;
  if (!e.tabelaEncontrada) bloqueio = 'tabela-nao-encontrada';
  else if (oferta.totalFotos === 0) bloqueio = 'sem-fotos-no-erp';
  const mesma =
    r !== null &&
    bloqueio === null &&
    r.lista.length === oferta.lista.length &&
    r.lista.every((f, i) => f.arquivoId === oferta.lista[i]?.arquivoId);

  const dePe = new Set(imagens.map((i) => i.id));
  const { novas: novasDePe, recusadas } = comoEstaoLi(r, imagens);
  const contagem = ({ lista, totalFotos }: ListaContadaLi) =>
    contagemFotosLi({ lista, totalFotos, novas: novasDePe, recusadas });
  const ehTabela = (id: number) => nossas.get(id)?.tabela === true;

  // 1
  if (r !== null && faseDeApagarSegueLi(r, imagens)) return { acao: 'terminar' };
  // 2
  if (r?.fase === FASE_FOTOS_LI.enviando) {
    if (mesma) return { acao: 'continuar' };
    if (velhaDePeLi(r, imagens)) return { acao: 'desfazer' };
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
  const tratadas = new Set([...(r?.novas ?? []).map((f) => f.arquivoId), ...(r?.recusadas ?? [])]);
  if (
    mesma &&
    (r.fase === FASE_FOTOS_LI.completa
      ? novasDePe.some((f) => !f.tabela)
      : r.fase === FASE_FOTOS_LI.mantida && contagem(oferta) === 'maioria') &&
    r.lista.every(({ arquivoId }) => tratadas.has(arquivoId)) &&
    r.novas.every((f) => dePe.has(f.idLi) || r.recusadas.includes(f.arquivoId)) &&
    r.naLoja.every(noLugar)
  ) {
    const doConjunto = new Set(r.novas.map((f) => f.idLi));
    const extras = antigas.filter((id) => !doConjunto.has(id));
    return extras.length === 0
      ? { acao: 'nada', motivo: 'igual' }
      : { acao: 'apagar-extras', ids: extras };
  }
  // 6
  if (
    mesma &&
    r.fase === FASE_FOTOS_LI.mantida &&
    e.agoraMs - r.em < ESPERA_FOTOS_MANTIDAS_LI_MS &&
    imagens.some((i) => !ehTabela(i.id)) &&
    contagem(oferta) === 'perdida'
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

/* -------------------------------------------------------------------------- */
/*                               The send's steps                              */
/* -------------------------------------------------------------------------- */

/** Our photos by their store id: the last look's and the posted ones (`null`: none). */
function nossasPorIdLi(r: RegistroFotosLi | null): Map<number, FotoPostadaLi> {
  return new Map([...(r?.naLoja ?? []), ...(r?.novas ?? [])].map((f) => [f.idLi, f]));
}

/** The posted photos that stand now, and the refused files with none of them: a late one counts. */
function comoEstaoLi(r: RegistroFotosLi | null, imagens: readonly ImagemDoDetalheLi[]) {
  const dePe = new Set(imagens.map((i) => i.id));
  const novas = (r?.novas ?? []).filter((f) => dePe.has(f.idLi));
  const recusadas = (r?.recusadas ?? []).filter((id) => !novas.some((f) => f.arquivoId === id));
  return { novas, recusadas };
}

/** Does a photo of the old set stand? Our old chart alone is no old set. */
function velhaDePeLi(r: RegistroFotosLi, imagens: readonly ImagemDoDetalheLi[]): boolean {
  const dePe = new Set(imagens.map((i) => i.id));
  const nossas = nossasPorIdLi(r);
  return r.antigas.some((id) => dePe.has(id) && nossas.get(id)?.tabela !== true);
}

/**
 * OUR photos the store lists now: an image whose store id the record holds (`naLoja` or `novas`),
 * with the store's place. A photo of our file under another id is not ours.
 */
export function nossasNaLojaLi(
  r: RegistroFotosLi | null,
  imagens: readonly ImagemDoDetalheLi[],
): FotoNaLojaLi[] {
  const nossas = nossasPorIdLi(r);
  return imagens.flatMap((imagem): FotoNaLojaLi[] => {
    const nossa = nossas.get(imagem.id);
    if (nossa === undefined) return [];
    const { arquivoId, idLi, tabela } = nossa;
    const principal = typeof imagem.principal === 'boolean' ? imagem.principal : null;
    return [{ arquivoId, idLi, tabela, posicao: posicaoDaImagemLi(imagem.posicao), principal }];
  });
}

/**
 * Does the store show a product photo of OURS on `idLi`? One that stands, not only one we posted. Our
 * size chart does not count, nor does a record of another store product.
 */
export const temFotoNossaNaLojaLi = (
  r: RegistroFotosLi | null,
  idLi: number,
  imagens: readonly ImagemDoDetalheLi[],
): boolean => r?.idLi === idLi && nossasNaLojaLi(r, imagens).some((f) => !f.tabela);

/**
 * Does an open delete phase still have a reason to delete, on this read? `apagando-antigas`: more
 * than half of the new product photos stand. `desfazendo`: a photo of the old set stands that is not
 * our chart. Any other phase: no. Line 1 of {@link decidirFotosLi}; a delete step asks it again on
 * its own read, so a phase a person emptied meanwhile is never followed. ⚠️ An undo already decided
 * goes on: new photos the store shows only then are deleted too.
 */
export function faseDeApagarSegueLi(
  r: RegistroFotosLi,
  imagens: readonly ImagemDoDetalheLi[],
): boolean {
  if (r.fase === FASE_FOTOS_LI.apagandoAntigas) {
    return contagemFotosLi({ ...r, ...comoEstaoLi(r, imagens) }) === 'maioria';
  }
  return r.fase === FASE_FOTOS_LI.desfazendo && velhaDePeLi(r, imagens);
}

/**
 * The record's open POST, judged on a fresh read. `fechado`: none. An image that is neither in
 * `vistas` nor already ours is the POST's (`resolvido`, filed under `novas`): one at most, the lowest
 * id, since a POST makes one photo. None: younger than `prazoMs` it may still show (`em-voo`); older,
 * it did not land (`resolvido`, nothing filed). ⚠️ A photo a person adds in the panel while the POST is
 * open, or an earlier one of ours the store shows only then, is taken for the POST's when it is the only
 * new one or has the lowest id. The POST stays open until a photo step reads the store, maybe days.
 */
export function resolverEmEnvioLi(e: {
  readonly registro: RegistroFotosLi;
  readonly imagens: readonly ImagemDoDetalheLi[];
  readonly agoraMs: number;
  readonly prazoMs: number;
}):
  | { readonly kind: 'fechado' }
  | { readonly kind: 'em-voo' }
  | { readonly kind: 'resolvido'; readonly registro: RegistroFotosLi } {
  const r = e.registro;
  if (r.emEnvio === null) return { kind: 'fechado' };
  const { arquivoId, vistas, em } = r.emEnvio;
  const conhecidas = new Set([...vistas, ...nossasPorIdLi(r).keys()]);
  const ids = e.imagens.map((i) => i.id).filter((id) => !conhecidas.has(id));
  if (ids.length === 0 && e.agoraMs - em < e.prazoMs) return { kind: 'em-voo' };
  const tabela = r.lista.find((f) => f.arquivoId === arquivoId)?.tabela === true;
  const dela = ids.sort((a, b) => a - b).slice(0, 1);
  const novas = [...r.novas, ...dela.map((idLi) => ({ arquivoId, idLi, tabela }))];
  return { kind: 'resolvido', registro: { ...r, novas, emEnvio: null } };
}

/**
 * Is posting on of no use? More than half can no longer get in and an old photo stands, so the new
 * ones would be undone. With no old set, every photo that gets in stays: post on. ⚠️ When the old
 * photos disappear right after the stop, the ones that got in stay, and the files never tried wait for
 * the first send after 24 hours.
 */
export const naoAdiantaPostarLi = (
  r: RegistroFotosLi,
  imagens: readonly ImagemDoDetalheLi[],
): boolean => contagemFotosLi(r) === 'perdida' && velhaDePeLi(r, imagens);

/**
 * The next photo of the list to post: the first neither posted nor refused. The chart waits until a
 * product photo was accepted (posted, not refused). The first product photo posted while none is
 * accepted is the main one, at 0; every other one takes its place in the list.
 */
export function proximaFotoLi(r: RegistroFotosLi): {
  readonly arquivoId: string;
  readonly tabela: boolean;
  readonly principal: boolean;
  readonly posicao: number;
} | null {
  const postadas = new Set(r.novas.map((f) => f.arquivoId));
  const recusadas = new Set(r.recusadas);
  const aceita = r.novas.some((f) => !f.tabela && !recusadas.has(f.arquivoId));
  for (const [i, f] of r.lista.entries()) {
    if (postadas.has(f.arquivoId) || recusadas.has(f.arquivoId)) continue;
    if (f.tabela && !aceita) continue;
    // The chart is reached only once a product photo was accepted: never the main one.
    const principal = !aceita;
    return { arquivoId: f.arquivoId, tabela: f.tabela, principal, posicao: principal ? 0 : i };
  }
  return null;
}

/**
 * The look after the posts (phase `enviando`, no open POST). A posted photo the store does not show
 * makes it look again, until `ultimaOlhada`: then it is refused. A refused photo seen now is not.
 * More than half accepted: the old set goes (`apagando-antigas`), or with none standing the phase
 * is `completa`. Otherwise our new ones go while an old photo stands (`desfazendo`), else what got in
 * stays (`mantida`). Our old chart alone is no old set. A closed phase keeps no old set.
 */
export function conferenciaDasFotosLi(e: {
  readonly registro: RegistroFotosLi;
  readonly imagens: readonly ImagemDoDetalheLi[];
  readonly ultimaOlhada: boolean;
  readonly agoraMs: number;
}): { readonly kind: 'olhar' } | { readonly kind: 'fechar'; readonly registro: RegistroFotosLi } {
  const r = e.registro;
  const dePe = new Set(e.imagens.map((i) => i.id));
  const naoVistas = r.novas.filter((f) => !r.recusadas.includes(f.arquivoId) && !dePe.has(f.idLi));
  if (naoVistas.length > 0 && !e.ultimaOlhada) return { kind: 'olhar' };
  const todas = [...new Set([...r.recusadas, ...naoVistas.map((f) => f.arquivoId)])];
  const { novas, recusadas } = comoEstaoLi({ ...r, recusadas: todas }, e.imagens);
  let fase: FaseFotosLi;
  if (contagemFotosLi({ ...r, novas, recusadas }) === 'maioria') {
    const velha = r.antigas.some((id) => dePe.has(id));
    fase = velha ? FASE_FOTOS_LI.apagandoAntigas : FASE_FOTOS_LI.completa;
  } else {
    fase = velhaDePeLi(r, e.imagens) ? FASE_FOTOS_LI.desfazendo : FASE_FOTOS_LI.mantida;
  }
  const fechada = fase === FASE_FOTOS_LI.completa || fase === FASE_FOTOS_LI.mantida;
  return {
    kind: 'fechar',
    registro: {
      ...r,
      recusadas,
      fase,
      antigas: fechada ? [] : r.antigas,
      naLoja: nossasNaLojaLi(r, e.imagens),
      em: e.agoraMs,
    },
  };
}

/**
 * What the open delete phase still has to delete, in record order, each id once: the old set's
 * standing photos (`apagando-antigas`), or our standing new ones (`desfazendo`). Else none.
 */
export function alvosDaFaseLi(r: RegistroFotosLi, imagens: readonly ImagemDoDetalheLi[]): number[] {
  const dePe = new Set(imagens.map((i) => i.id));
  let ids: number[] = [];
  if (r.fase === FASE_FOTOS_LI.apagandoAntigas) ids = r.antigas;
  else if (r.fase === FASE_FOTOS_LI.desfazendo) ids = r.novas.map((f) => f.idLi);
  return [...new Set(ids)].filter((id) => dePe.has(id));
}

/**
 * The record after a photo's delete was answered: the photo is out of every list. So a phase deletes
 * each photo once, also when the store goes on listing it, and never keeps it as ours.
 */
export function semFotoApagadaLi(r: RegistroFotosLi, idLi: number): RegistroFotosLi {
  const outra = (f: { readonly idLi: number }) => f.idLi !== idLi;
  return {
    ...r,
    antigas: r.antigas.filter((id) => id !== idLi),
    novas: r.novas.filter(outra),
    naLoja: r.naLoja.filter(outra),
  };
}

/**
 * Close an open delete phase on the read that found nothing left to delete: `apagando-antigas` is
 * `completa`, `desfazendo` is `mantida`. Its `novas` stay: they are the photos the store never showed,
 * and one that shows up later is ours. Any other phase is a `TypeError`.
 */
export function fecharFaseLi(
  r: RegistroFotosLi,
  imagens: readonly ImagemDoDetalheLi[],
  agoraMs: number,
): RegistroFotosLi {
  const naLoja = nossasNaLojaLi(r, imagens);
  if (r.fase === FASE_FOTOS_LI.apagandoAntigas) {
    return { ...r, fase: FASE_FOTOS_LI.completa, naLoja, antigas: [], em: agoraMs };
  }
  if (r.fase !== FASE_FOTOS_LI.desfazendo) {
    throw new TypeError(`fecharFaseLi: a fase ${r.fase} não apaga`);
  }
  return { ...r, fase: FASE_FOTOS_LI.mantida, naLoja, antigas: [], em: agoraMs };
}

/** The files of `lista` the store refused, in order: one that shows now was accepted late. */
export function recusadasDaListaLi(
  r: RegistroFotosLi,
  imagens: readonly ImagemDoDetalheLi[],
): string[] {
  const { recusadas } = comoEstaoLi(r, imagens);
  return r.lista.map((f) => f.arquivoId).filter((id) => recusadas.includes(id));
}

/**
 * How a refusal note ends: the new set goes on (`outras-na-loja`), the old one stays
 * (`antigas-mantidas`: a photo stands that is neither of this list nor our old chart), only the other
 * photos of this list stand (`so-as-outras`), or no product photo stands at all (`sem-foto`).
 */
export function resultadoDasRecusadasLi(
  r: RegistroFotosLi,
  imagens: readonly ImagemDoDetalheLi[],
): ResultadoFotosRecusadasLi {
  if (r.fase === FASE_FOTOS_LI.completa || r.fase === FASE_FOTOS_LI.apagandoAntigas) {
    return 'outras-na-loja';
  }
  const nossas = nossasPorIdLi(r);
  const daLista = new Set(r.novas.map((f) => f.idLi));
  if (imagens.some((i) => !daLista.has(i.id) && nossas.get(i.id)?.tabela !== true)) {
    return 'antigas-mantidas';
  }
  return imagens.some((i) => nossas.get(i.id)?.tabela === false) ? 'so-as-outras' : 'sem-foto';
}
