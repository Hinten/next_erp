/**
 * Route a listing's persisted Mercado Livre MODERATION onto the screen (#1087).
 *
 * `itemsStatusSync`, `reverificarAnuncio` and the product IMPORTER write
 * `produtoMercadoLivre.moderacoes` — ML's `/moderations/last_moderation` answer,
 * parsed (`apps/mercado-livre/lib/marketplace/anuncios/moderacoes.ts`) — and the
 * editor subscribes to the link doc live, so a moderação repaints the moment an
 * `items` notification, a re-check or an import lands, and survives a reload.
 * Before this, ML paused a listing for a policy reason and the ERP showed a bare
 * "pausado".
 *
 * ⚠️ A stored `null` and a stored `[]` are DIFFERENT — "never asked" vs "asked,
 * ML reported none" — and the difference is USER-VISIBLE (#1239). The mass
 * import and a failed `/moderations` read both produce `null`, so a moderated
 * listing used to sit here showing `paused · moderation_penalty` with no alert
 * and no hint a reason existed. {@link moderacaoNaoConsultada} is the third
 * state; the strip renders it as its own notice with a button that fetches the
 * reason. Do not "fix" any of this by collapsing the two values — and note
 * {@link moderacoesDoLink} still returns `[]` for both on purpose, because the
 * question it answers ("what should I render?") has the same answer either way.
 *
 * ⚠️ A sibling of `listingCausas.ts`, deliberately NOT part of it. A causa is a
 * PAYLOAD validation failure ML answered a write of ours with; a moderação is a
 * POLICY verdict ML reached on its own. They differ in every way that matters
 * here: a causa always carries prose, a moderação may not; a causa is always
 * blocking, a moderação can sit on a listing ML still calls `active`; and a
 * causa's control mapping is resolved server-side against the payload we sent,
 * while a moderação names a content SECTION. One `split*` returning both would
 * have to lie about at least one of those.
 *
 * ⚠️ THE SAME ADDITIVE RULE `listingCausas.ts` records the hard way: what
 * {@link moderacoesPorCampo} resolves to a control is ALSO listed in the strip,
 * never moved out of it. Resolving to a control is not the same as being visible
 * on one — an earlier cut of the causas work kept single-control entries out of
 * the banner and a rejection pinned to an unrendered control displayed NOWHERE.
 * The banner depends on nothing.
 */
import type { MlModeracao, ProdutoMercadoLivreLink } from '@delfrance/schemas';
import { ML_CAUSA_CAMPO, precisaConsultarModeracao } from '@delfrance/schemas';

/**
 * How bad one moderação is, and — the part that matters — how much the UI is
 * ENTITLED to say about it.
 *
 *  - `com-conserto`  — ML gave a reason and a remedy. Fixable.
 *  - `sem-conserto`  — ML gave a reason and NO remedy. Its docs are explicit that
 *    a removed listing answers that way *because there is no way back*, so this
 *    is the one state where the UI may say the anúncio cannot be reactivated.
 *  - `sem-motivo`    — ML named the filter and gave no REASON. It may still have
 *    sent a REMEDY: `motivo` and `remedio` are independent `wordings` lookups and
 *    the backend keeps a REMEDY-only entry on its `nome`.
 *
 * ⚠️ `sem-motivo` must NEVER be rendered as `sem-conserto`. "ML supplied no
 * explanation" is not "this listing cannot be recovered"; conflating them tells
 * the operator to abandon a listing that may be perfectly fixable. That is the
 * whole reason this is a three-way verdict rather than a boolean on `remedio`.
 *
 * ⚠️ And it is a verdict about the ENTRY, not a render gate for its fields. It
 * decides the alert colour and whether the UI may claim the anúncio is finished —
 * nothing else. `remedio` renders whenever it is present, because
 * `sem-motivo` does NOT imply `remedio == null`: gating that field on
 * `com-conserto` discarded the one actionable sentence ML had sent.
 */
export type SeveridadeModeracao = 'sem-conserto' | 'sem-motivo' | 'com-conserto';

export function severidadeModeracao(moderacao: MlModeracao): SeveridadeModeracao {
  // Trim-aware rather than `== null`, so this is right for a raw entry too and
  // not only for one {@link moderacoesDoLink} already normalised. A blank
  // `motivo` classified as `sem-conserto` would render an EMPTY reason under the
  // red "não pode ser reativado" — the exact thing this type exists to prevent.
  if (textoOuNull(moderacao.motivo) == null) return 'sem-motivo';
  return textoOuNull(moderacao.remedio) == null ? 'sem-conserto' : 'com-conserto';
}

/** Alert colour per severity — the WORST entry decides the whole block. */
const COR_POR_SEVERIDADE: Record<SeveridadeModeracao, string> = {
  'sem-conserto': 'red',
  'sem-motivo': 'orange',
  'com-conserto': 'yellow',
};

/** Most severe first — the order {@link corDaModeracao} scans. */
const SEVERIDADE_ORDEM: readonly SeveridadeModeracao[] = [
  'sem-conserto',
  'sem-motivo',
  'com-conserto',
];

/**
 * One colour for the block. Red only when something really is unrecoverable, so
 * the strongest signal on the screen keeps meaning what it says.
 *
 * The per-entry TEXT still carries the truth for each moderação: a fixable entry
 * sitting inside a red block still shows its remedy.
 */
export function corDaModeracao(moderacoes: readonly MlModeracao[]): string {
  const severidades = new Set(moderacoes.map(severidadeModeracao));
  for (const s of SEVERIDADE_ORDEM) {
    if (severidades.has(s)) return COR_POR_SEVERIDADE[s];
  }
  return COR_POR_SEVERIDADE['com-conserto'];
}

/**
 * The moderações worth rendering.
 *
 * ⚠️ Re-applies the gate the backend mapper already applies, and that is not
 * redundant. Every field on `mlModeracaoSchema` is nullable and the shape is
 * `.passthrough()`, so an entry saying nothing at all PARSES — and this reads
 * documents the Flutter app and a legacy corpus can also have touched. An empty
 * entry would render an alert with no content, which is the "red alert saying
 * nothing" the whole feature exists to avoid.
 *
 * ⚠️ It also NORMALISES (see {@link normalizar}), and that is the contract every
 * consumer downstream relies on: after this, a blank string is null, so
 * `motivo == null` and `remedio != null` are correct tests rather than
 * nearly-correct ones. Read the field off a raw link doc and they are not.
 */
export function moderacoesDoLink(link: Pick<ProdutoMercadoLivreLink, 'moderacoes'>): MlModeracao[] {
  const out: MlModeracao[] = [];
  for (const bruta of link.moderacoes ?? []) {
    if (bruta == null) continue;
    const m = normalizar(bruta);
    if (m.motivo == null && m.nome == null) continue;
    out.push(m);
  }
  return out;
}

/**
 * ML reports a moderation on this listing and **nobody ever fetched the reason**
 * (#1239) — the third value of `moderacoes`, which {@link moderacoesDoLink}
 * cannot express and deliberately does not try to.
 *
 * A sibling rather than a widened return, because these are two questions:
 * `moderacoesDoLink` answers *what are the entries*, this answers *should there
 * be entries at all*. Only the strip needs the second one; `moderacoesPorCampo`
 * must keep seeing exactly what it sees today.
 *
 * ⚠️ **`moderacoes == null` is the "never asked" test — never
 * `moderacoesDoLink(link).length === 0`.** A stored `[]` is a real answer from
 * ML ("asked, reported none") and must stay silent, and so must an array whose
 * entries all normalise to nothing: that array still means ML was asked, even
 * though `moderacoesDoLink` drops it to `[]`. Reading emptiness instead of
 * nullness would put a "not consulted" notice on listings ML has already
 * cleared.
 *
 * ⚠️ **The status predicate is the other half, and it is not optional.** `null`
 * on its own means only "this field was never populated", which is also the
 * resting state of every legacy row and of every link a publish, stock or price
 * send created (#1252) — all of them perfectly healthy. Gating on `null` alone
 * would warn about listings that have nothing wrong with them. The notice is
 * earned only when ML's OWN `status`/`sub_status` say a moderation exists.
 *
 * `precisaConsultarModeracao` is the same pure predicate the backend gates its
 * `/moderations` call on, imported from `@delfrance/schemas` so the two sides
 * cannot drift — see its docblock beside the field it gates.
 */
export function moderacaoNaoConsultada(
  link: Pick<ProdutoMercadoLivreLink, 'moderacoes' | 'status' | 'sub_status'>,
): boolean {
  if (link.moderacoes != null) return false;
  return precisaConsultarModeracao(link.status, link.sub_status);
}

/**
 * Blank-to-null, once, at the boundary — so every consumer downstream may use a
 * plain `== null` and be right.
 *
 * ⚠️ This exists because the alternative is a trim-aware predicate at each of
 * the six places a field is read, and missing ONE of them is a real defect: a
 * `motivo: '   '` entry would clear the visibility gate on its `nome`, classify
 * as `sem-conserto`, and render an EMPTY reason under the red "não pode ser
 * reativado". Normalising in one place makes that unrepresentable instead of
 * merely unlikely.
 *
 * Today's writer (`mapModeracoes`) already trims and nulls blanks, so nothing on
 * disk should need this — but the module's whole premise is that it reads
 * documents the Flutter app and a legacy corpus also touched, and it would be
 * inconsistent to say that and then trust the strings.
 */
function normalizar(m: MlModeracao): MlModeracao {
  return {
    ...m,
    nome: textoOuNull(m.nome),
    motivo: textoOuNull(m.motivo),
    remedio: textoOuNull(m.remedio),
    secoes: textosNaoVazios(m.secoes),
    evidencias: textosNaoVazios(m.evidencias),
  };
}

/** A trimmed non-empty string, or null. */
function textoOuNull(v: string | null | undefined): string | null {
  const t = typeof v === 'string' ? v.trim() : null;
  return t != null && t.length > 0 ? t : null;
}

function textosNaoVazios(vs: readonly string[] | null | undefined): string[] {
  const out: string[] = [];
  for (const v of vs ?? []) {
    const t = textoOuNull(v);
    if (t != null) out.push(t);
  }
  return out;
}

/**
 * ML `evidences[].section_name` → a label an operator reads.
 *
 * Lives here rather than beside the schema — unlike `ESTADO_PUBLICACAO_ML_LABELS`,
 * `secoes` is a free ML string and not a Zod enum with a companion const, so
 * there is no enum for it to be the labels OF. Presentation, so: apps/web.
 */
export const SECAO_LABELS: Record<string, string> = {
  pictures: 'Fotos',
  title: 'Título',
  category: 'Categoria',
  item: 'Anúncio',
};

/**
 * Human label for one section, falling back to the RAW value — the same shape
 * `estadoLabel` uses. ML documents four sections and is free to add a fifth; an
 * unknown one must still tell the operator where to look, not vanish.
 */
export function secaoLabel(secao: string): string {
  return SECAO_LABELS[secao] ?? secao;
}

/** `pictures, title` → `Fotos, Título`, de-duplicated, for the strip's "Onde:". */
export function secoesLabel(secoes: readonly string[]): string {
  return [...new Set(textosNaoVazios(secoes).map(secaoLabel))].join(', ');
}

/** ML's section name for photos — the one whose evidences are picture ids. */
const SECAO_FOTOS = 'pictures';

/** A Mercado Livre picture id, whole: `798737-MLB109108073820_042026`. */
const ID_FOTO_ML = /^\d+-[A-Z]{3}\d+_\d{6}$/;

/** One evidence shown as a photo: a rendition for the strip and the largest one. */
export interface FotoDaEvidencia {
  miniatura: string;
  original: string;
}

/**
 * The CDN URLs of a photo ML pointed at, or null when the evidence is not one.
 *
 * ⚠️ BOTH tests are needed. `evidencias` and `secoes` are independent lists, so
 * a `pictures` + `title` moderação mixes picture ids with phrases and nothing
 * says which came from where; and a value ML wrote may only reach a URL when all
 * of it is a picture id. Anything else stays text.
 *
 * `-O` is the 500px rendition and `-F` the largest, the same size codes
 * `highResPictureUrl` (`@delfrance/integrations-mercado-livre`) rewrites. That
 * helper needs a URL ML already sent; here there is only the id.
 *
 * ⚠️ An id ML no longer serves does NOT fail to load: the CDN redirects it to an
 * "image not available" GIF with a 200, so no `error` event fires (checked
 * 2026-12-22).
 */
export function fotoDaEvidencia(
  secoes: readonly string[],
  evidencia: string,
): FotoDaEvidencia | null {
  if (!secoes.includes(SECAO_FOTOS) || !ID_FOTO_ML.test(evidencia)) return null;
  const base = `https://http2.mlstatic.com/D_${evidencia}`;
  return { miniatura: `${base}-O.jpg`, original: `${base}-F.jpg` };
}

/**
 * ML section → the listing-form control that can fix it, reusing the ONE control
 * vocabulary `ML_CAUSA_CAMPO` already defines so a moderação and a causa land on
 * the same inputs instead of growing a second channel.
 *
 * `pictures` and `item` are deliberately absent: the photos are managed outside
 * this form and `item` names the whole listing, so neither resolves to a control.
 * That is exactly why the strip cannot depend on this mapping (module docblock).
 */
const SECAO_CAMPO: Record<string, string> = {
  title: ML_CAUSA_CAMPO.title,
  category: ML_CAUSA_CAMPO.categoryId,
};

/**
 * What each control shows for a moderação — merged with the causa map and the
 * pre-flight refusal through `mergeServerErrors`.
 *
 * ⚠️ A `sem-motivo` entry contributes an explicitly FRAMED line
 * (`Moderado pelo Mercado Livre (FILTRO)`) rather than the bare `nome`. The
 * schema forbids storing `nome` as the reason because a raw SCREAMING_SNAKE id
 * reads as ML's own prose; here the framing is what makes it honest — the
 * operator can see it is our sentence, not ML's.
 */
export function moderacoesPorCampo(
  link: Pick<ProdutoMercadoLivreLink, 'moderacoes'>,
): Record<string, string[]> {
  const porCampo: Record<string, string[]> = {};
  for (const moderacao of moderacoesDoLink(link)) {
    const mensagem = moderacao.motivo ?? `Moderado pelo Mercado Livre (${moderacao.nome ?? ''})`;
    for (const secao of new Set(moderacao.secoes)) {
      const campo = SECAO_CAMPO[secao];
      if (campo == null) continue;
      (porCampo[campo] ??= []).push(mensagem);
    }
  }
  return porCampo;
}
