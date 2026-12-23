/**
 * The pure family rules of a produto's Amazon screens (master plan step 11): which produtos'
 * `prodAmazon` partitions belong to the produto an operator opened, and (PRs 11-c2 and 11-c3)
 * the rows of the read-only family page `/produtos/<id>/amazon/<contaId>`, the proof that lets a
 * produto the children read missed join the family, and the reader of the imported fields.
 *
 * No React, no Firestore I/O, no clock. The reads live in `leituraFamilia.ts`.
 */
import {
  AMAZON_SUBMIT_STATUS,
  CLASSE_DOC_AMAZON,
  FORMA_RAIZ_ERP,
  MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON,
  RESULTADO_ENVIO_ESTOQUE_AMAZON,
  amazonIssueWireSchema,
  classificarDocAmazon,
  contaDoLinkAmazon,
  contaIdAmazonSchema,
  ehFamiliaDeUm,
  envioEstoqueAmazonSchema,
  envioMaisRecenteAmazon,
  envioPrecoAmazonSchema,
  formaDaRaizErp,
  naoDocId,
  raizDoTitularAmazon,
  type AmazonIssueWire,
  type FormaRaizErp,
  type MembroDeFamilia,
  type MotivoDocAmazonIlegivel,
  type ResultadoEnvioEstoqueAmazon,
  type produtoAmazonLinkSchema,
  type produtoSchema,
} from '@delfrance/schemas';

import type { DocVinculoAmazon } from './vinculo';

/**
 * The member a family-of-one root names, as a document id; `null` when none can be used.
 *
 * It is the id `filhoUnicoId` names when the produto is the parent of a family of one
 * (`ehFamiliaDeUm`: a produto with a `paiId` is a child, so a child that kept a stale pointer
 * names nobody), and only when that id can name a document: a string that passes `naoDocId` and
 * is not the produto's own id. `ehKit` is not read: a kit root names its sole member as any
 * root does.
 *
 * The fields are read as stored, so any value may arrive. `filhoUnicoId` is a denormalisation
 * that can go stale, while `paiId` cannot: the answer is the member the root NAMES, and a caller
 * that must know the member belongs to this family checks the member's own `paiId`.
 *
 * Total and non-throwing. `null` for: a number, `''`, `'a/b'`, `'.'` or `'..'` as the pointer; a
 * pointer to the produto itself; a produto with a `paiId`; no pointer at all.
 */
export function membroUnicoDaRaizAmazon(
  produtoId: string,
  produto: { readonly paiId?: unknown; readonly filhoUnicoId?: unknown },
): string | null {
  const { paiId, filhoUnicoId } = produto;
  if (typeof filhoUnicoId !== 'string' || naoDocId(filhoUnicoId) || filhoUnicoId === produtoId) {
    return null;
  }
  // A stored `paiId` of another type is still a set `paiId` (a child), as `ehFamiliaDeUm`
  // reads it; this only narrows the type the shared rule takes.
  if (paiId !== undefined && paiId !== null && typeof paiId !== 'string') return null;
  return ehFamiliaDeUm({ id: produtoId, paiId, filhoUnicoId }) ? filhoUnicoId : null;
}

/* -------------------------------------------------------------------------- */
/*                       The family page (PR 11-c2): reads                     */
/* -------------------------------------------------------------------------- */

/**
 * The most children the family page lists. Its children read asks for two more: one to know
 * there are more than it shows, and one for a root stored as its own parent.
 */
export const LIMITE_FILHOS_FAMILIA_AMAZON = 50;

/**
 * The fields of the family page's children read, in the order of the declared
 * `produtos (paiId ASC, nome ASC)` composite: the equality on the parent, then the order. The
 * ONE spelling of them: `leituraFamilia.ts` builds its query from this tuple, and
 * `leituraFamilia.indexes.test.ts` pins the index against it. Typed against the produto
 * schema's own keys, so a renamed field breaks the build here.
 */
export const CAMPOS_INDICE_FILHOS_FAMILIA_AMAZON = [
  'paiId',
  'nome',
] as const satisfies ReadonlyArray<keyof typeof produtoSchema.shape>;

/**
 * A produto as read: its id and its whole stored doc. Any field may hold any value (the
 * imported data has older shapes), so every field is read from `raw` by the shared readers.
 */
export interface ProdutoLidoFamiliaAmazon {
  readonly id: string;
  readonly raw: Readonly<Record<string, unknown>>;
}

/**
 * Is this page address usable before any read? The produto id must be a document id
 * (`naoDocId`) and the conta id must pass `contaIdAmazonSchema`. A URL is user input, and the
 * fixed doc ids of a conta throw on a bad conta id, so nothing is read for a bad address.
 *
 * Total and non-throwing over any value.
 */
export function enderecoFamiliaAmazon(
  id: unknown,
  contaId: unknown,
): { readonly ok: true; readonly id: string; readonly contaId: string } | { readonly ok: false } {
  if (typeof id !== 'string' || naoDocId(id)) return { ok: false };
  const conta = contaIdAmazonSchema.safeParse(contaId);
  return conta.success ? { ok: true, id, contaId: conta.data } : { ok: false };
}

/** Where the page goes once the opened produto (and its parent, when it names one) is read. */
export type DestinoDoProdutoAmazon =
  /** The opened produto is a root: the page stays on it. */
  | { readonly tipo: 'ficar' }
  /** The opened produto is a child of a readable root: the page moves to that root. */
  | { readonly tipo: 'raiz'; readonly raizId: string }
  /** The server says the parent does not exist: the page stays on the child, with a warning. */
  | { readonly tipo: 'pai-ausente' }
  /** The parent was not confirmed by the server (a cached miss, or no read): nothing is decided. */
  | { readonly tipo: 'nao-conferido' }
  /** The parent has a parent of its own: the family cannot be read. */
  | { readonly tipo: 'ilegivel' };

/**
 * Where the page goes for an opened produto, one hop at most, so `A → B → A` cannot loop.
 *
 * The parent is the one `raizDoTitularAmazon` names: a `paiId` that is a string, a document id
 * and not the produto's own id. So an absent, `null` or `''` `paiId`, a self-parent, a path and a
 * non-string all read as a root ⇒ `ficar`, and no parent read is needed. The parent to read is
 * `raizDoTitularAmazon(aberto.id, aberto)`, the same call this makes.
 *
 * @param pai the parent's read; `null` when it was not read. A produto that names a parent with
 *   no read of it answers `nao-conferido`, never `ficar`: the page must not list a child as a
 *   root.
 *
 * Then: the parent exists and is a root ⇒ `raiz`; it has a parent of its own ⇒ `ilegivel`; the
 * SERVER says it does not exist ⇒ `pai-ausente`; only a cache says so ⇒ `nao-conferido`.
 *
 * Total and non-throwing.
 */
export function destinoDoProdutoAmazon(
  aberto: { readonly id: string; readonly paiId: unknown },
  pai: { readonly existe: boolean; readonly doServidor: boolean; readonly paiId: unknown } | null,
): DestinoDoProdutoAmazon {
  const raizId = raizDoTitularAmazon(aberto.id, aberto);
  if (raizId === null) return { tipo: 'ficar' };
  if (pai === null) return { tipo: 'nao-conferido' };
  if (!pai.existe) return pai.doServidor ? { tipo: 'pai-ausente' } : { tipo: 'nao-conferido' };
  return raizDoTitularAmazon(raizId, pai) === null
    ? { tipo: 'raiz', raizId }
    : { tipo: 'ilegivel' };
}

/**
 * The produtos the page could name as members but that the children read did not return: the
 * sole member the root names (`membroUnicoDaRaizAmazon`) and the `?produto=` id. So at most two.
 * The page reads each one once and lets it join only when {@link membroProvadoAmazon} says so: a
 * stale `filhoUnicoId` must never pull another family's links into a row.
 *
 * `?produto=` counts only when it passes `naoDocId` and is not the root. The ids are taken
 * exactly as given: no trim, no case fold. The root's member comes first; an id that is both is
 * listed once.
 *
 * @param filhosIds the ids of the children the page lists.
 */
export function candidatosForaDaListaAmazon(
  raiz: ProdutoLidoFamiliaAmazon,
  filhosIds: readonly string[],
  produtoParam: string | null,
): string[] {
  const filhos = new Set(filhosIds);
  const candidatos: string[] = [];
  const membro = membroUnicoDaRaizAmazon(raiz.id, raiz.raw);
  if (membro !== null && !filhos.has(membro)) candidatos.push(membro);
  if (
    produtoParam !== null &&
    !naoDocId(produtoParam) &&
    produtoParam !== raiz.id &&
    !filhos.has(produtoParam) &&
    !candidatos.includes(produtoParam)
  ) {
    candidatos.push(produtoParam);
  }
  return candidatos;
}

/**
 * Does a produto read outside the children read belong to this family? Only when it exists and
 * its stored `paiId` is exactly the root's id: no trim, no case fold. `paiId` is the field that
 * cannot go stale (a root's `filhoUnicoId` can), so it is the only proof read.
 *
 * `false` for: no doc (`null`); a `paiId` that is absent, `null`, `''`, another root's id, the
 * same id with other spaces or case, or not a string.
 *
 * Total and non-throwing.
 */
export function membroProvadoAmazon(
  raizId: string,
  candidato: ProdutoLidoFamiliaAmazon | null,
): boolean {
  return candidato !== null && candidato.raw.paiId === raizId;
}

/* -------------------------------------------------------------------------- */
/*                       The family page (PR 11-c2): rows                      */
/* -------------------------------------------------------------------------- */

/**
 * One flow's stored outcome over the docs of one SKU (stock: `envioEstoqueAmazon`; price:
 * `envioPrecoAmazon`), and how many problems it counts.
 *
 *  - `ausente`: no doc of the SKU holds the field. Counts 0.
 *  - `ilegivel`: no doc holds an outcome the flow's schema reads, and at least one holds one it
 *    refuses. Counts 1: the page never says "no problem" about an outcome it cannot read.
 *  - `lida`: the latest readable outcome (`envioMaisRecenteAmazon`). Each stored problem counts
 *    1, whatever its severity; `recusado` with no problem stored counts 1; `incerto` counts 0
 *    (an uncertain patch stores no answer) and its state is shown. `emMs` is `null` when it lies
 *    outside what a date can hold; that outcome still ranks by its stored `emMs`, as the shared
 *    rule ranks it everywhere. `noLimite`: the list is at its cap, so Amazon may have reported
 *    more. `ilegiveisAoLado`: outcomes on other docs of the SKU the schema refuses, shown as a
 *    marker and never counted.
 */
export type FonteEnvioAmazon =
  | { readonly estado: 'ausente'; readonly problemas: 0 }
  | { readonly estado: 'ilegivel'; readonly problemas: 1 }
  | {
      readonly estado: 'lida';
      readonly resultado: ResultadoEnvioEstoqueAmazon;
      /** Our submission instant, in ms; `null` outside [0, 8.64e15]. */
      readonly emMs: number | null;
      readonly lista: readonly AmazonIssueWire[];
      readonly noLimite: boolean;
      readonly ilegiveisAoLado: number;
      readonly problemas: number;
    };

/**
 * One entry of a link doc's imported `issues`: read by `amazonIssueWireSchema`, or not. An entry
 * the schema refuses (a string, `null`, a field of another type), or one it reads with no code,
 * message, severity or attribute name (`{}`, an object of other keys), is still an entry: it
 * counts, and the page shows it as unreadable, never hides it.
 */
export type IssueImportadaAmazon =
  | { readonly legivel: true; readonly issue: AmazonIssueWire }
  | { readonly legivel: false; readonly valor: unknown };

/**
 * The imported fields of one link doc, as stored. They carry no date, and no send in this repo
 * rewrites them, so they stay apart from the issue count. The ONE reader of them
 * ({@link lerImportadosDoDocAmazon}) feeds both the row's counter and its list, so the two can
 * never disagree. `submitStatus`, `listingStatus` and an unreadable entry's `valor` are any
 * stored value: a screen turns them into plain text itself (React cannot render an object).
 */
export interface ImportadosDoDocAmazon {
  /**
   * Each entry of the stored `issues`. A list gives one entry per item, whatever its shape; any
   * other stored value is ONE entry, read the same way; absent or `null` gives none.
   */
  readonly issues: readonly IssueImportadaAmazon[];
  /** The stored `submitStatus`, any value; `undefined` when the key is absent. */
  readonly submitStatus: unknown;
  /** The stored `listingStatus`, any value (`[]`, a list, a string…); `undefined` when absent. */
  readonly listingStatus: unknown;
  /** `submitStatus` is exactly `INVALID` (no case fold). */
  readonly invalido: boolean;
  /** At least one of `issues`, `submitStatus` and `listingStatus` holds a value other than `null`. */
  readonly presente: boolean;
}

/** A link doc of this conta in a row, with its imported fields. */
export interface DocImportadoDaLinhaAmazon extends ImportadosDoDocAmazon {
  readonly produtoId: string;
  readonly linkId: string;
  /** The doc's SKU, exactly as stored. */
  readonly sku: string;
}

/** One seller SKU of a row: every link doc of this conta that holds exactly this SKU. */
export interface SkuDaLinhaAmazon {
  /** The SKU exactly as stored: no trim, no case fold. */
  readonly sku: string;
  readonly docs: readonly { readonly produtoId: string; readonly linkId: string }[];
  readonly estoque: FonteEnvioAmazon;
  readonly preco: FonteEnvioAmazon;
  /** `estoque.problemas + preco.problemas`. */
  readonly problemas: number;
  /** Entries of the imported `issues`, over every doc of the SKU. Not in `problemas`. */
  readonly importados: number;
  /** A doc of the SKU stores the imported `submitStatus` `INVALID`. */
  readonly importadoInvalido: boolean;
}

/** A doc of this conta with no SKU: a family doc, a draft, or one at a fixed id it fails. */
export interface DocSemSkuDaLinhaAmazon {
  readonly produtoId: string;
  readonly linkId: string;
  readonly classe:
    | typeof CLASSE_DOC_AMAZON.familia
    | typeof CLASSE_DOC_AMAZON.rascunho
    | typeof CLASSE_DOC_AMAZON.ilegivel;
  /** Why an `ilegivel` doc could not be read; `null` for the other two. */
  readonly motivo: MotivoDocAmazonIlegivel | null;
}

/** One row of the family page: one member, or a root merged with its sole plain member. */
export interface LinhaFamiliaAmazon {
  readonly papel: 'raiz' | 'raiz-e-membro' | 'filho';
  /** One id, or `[root, member]` for a merged row. */
  readonly produtoIds: readonly string[];
  /** A non-blank string, else `null`. */
  readonly nome: string | null;
  /** The produto's own `sku` (a non-blank string), else `null`. */
  readonly skuErp: string | null;
  /** The stored `ehKit` is exactly `true` (on either produto of a merged row). */
  readonly ehKit: boolean;
  /** A finite number, else `null`. */
  readonly ordem: number | null;
  readonly skus: readonly SkuDaLinhaAmazon[];
  readonly docsSemSku: readonly DocSemSkuDaLinhaAmazon[];
  /** Docs with no readable conta: shown on every conta's page. Not in `problemas`. */
  readonly semConta: number;
  /** Docs that are neither a link nor at a fixed id: shown on every conta's page. Not in `problemas`. */
  readonly outro: number;
  /** The issue count: the sum over `skus`. */
  readonly problemas: number;
  /** The imported issues, apart from `problemas`: the entries over `docsImportados`. */
  readonly importados: number;
  /** A doc of `docsImportados` is `invalido`. */
  readonly importadoInvalido: boolean;
  /**
   * The row's link docs of this conta that store an imported field (`presente`), in row order:
   * the produto's place in the row, then the doc id. `importados` and `importadoInvalido` are
   * read from this same list.
   */
  readonly docsImportados: readonly DocImportadoDaLinhaAmazon[];
}

/**
 * The latest instant a `Date` can hold, in ms. Formatting a later one throws `RangeError`,
 * while the outcome schema allows up to `Number.MAX_SAFE_INTEGER`.
 */
const INSTANTE_MAXIMO_MS = 8.64e15;

/** An outcome's `emMs`, or `null` outside [0, {@link INSTANTE_MAXIMO_MS}]. */
function instanteLegivel(ms: number): number | null {
  return Number.isFinite(ms) && ms >= 0 && ms <= INSTANTE_MAXIMO_MS ? ms : null;
}

/** A non-blank string as stored (not trimmed), else `null`. */
function textoOuNulo(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor : null;
}

/** A finite number, else `null`. */
function numeroOuNulo(valor: unknown): number | null {
  return typeof valor === 'number' && Number.isFinite(valor) ? valor : null;
}

/** Absent, `null` or a string: the types the shared family rules take for a pointer. */
function textoOuAusente(valor: unknown): valor is string | null | undefined {
  return valor === undefined || valor === null || typeof valor === 'string';
}

/** What the count reads of one stored outcome, whichever flow wrote it. */
interface EnvioLidoAmazon {
  readonly emMs: number;
  readonly resultado: ResultadoEnvioEstoqueAmazon;
  readonly problemas: readonly AmazonIssueWire[];
}

/** One flow's stored outcome: its field on the link doc and the flow's own schema. */
interface FonteDoEnvioAmazon {
  readonly campo: keyof typeof produtoAmazonLinkSchema.shape;
  readonly ler: (valor: unknown) => EnvioLidoAmazon | null;
}

const FONTE_ESTOQUE: FonteDoEnvioAmazon = {
  campo: 'envioEstoqueAmazon',
  ler: (valor) => {
    const lido = envioEstoqueAmazonSchema.safeParse(valor);
    return lido.success ? lido.data : null;
  },
};

const FONTE_PRECO: FonteDoEnvioAmazon = {
  campo: 'envioPrecoAmazon',
  ler: (valor) => {
    const lido = envioPrecoAmazonSchema.safeParse(valor);
    return lido.success ? lido.data : null;
  },
};

/** A link doc of this conta, as the row reads it. */
interface LinkDaLinha {
  readonly produtoId: string;
  readonly linkId: string;
  readonly campos: Readonly<Record<string, unknown>>;
}

/**
 * One flow's outcome over the docs of one SKU. `envioMaisRecenteAmazon` sees entries read by
 * this flow's schema only, so a stock answer never comes from a price outcome.
 */
function fonteDoEnvio(links: readonly LinkDaLinha[], fonte: FonteDoEnvioAmazon): FonteEnvioAmazon {
  let ilegiveis = 0;
  const entradas = links.map(({ linkId, campos }) => {
    const valor = campos[fonte.campo];
    if (valor === undefined || valor === null) return { linkId, envio: null };
    const envio = fonte.ler(valor);
    if (envio === null) ilegiveis += 1;
    return { linkId, envio };
  });
  // The shared rule, unfiltered, so this page names the same current outcome as the server's
  // link verdict. An `emMs` past what a date can hold still ranks as the latest; only its
  // display date is dropped.
  const recente = envioMaisRecenteAmazon(entradas);
  if (recente === null) {
    return ilegiveis > 0
      ? { estado: 'ilegivel', problemas: 1 }
      : { estado: 'ausente', problemas: 0 };
  }
  const lista = recente.problemas;
  let problemas = lista.length;
  if (recente.resultado === RESULTADO_ENVIO_ESTOQUE_AMAZON.incerto) problemas = 0;
  else if (recente.resultado === RESULTADO_ENVIO_ESTOQUE_AMAZON.recusado && lista.length === 0) {
    problemas = 1;
  }
  return {
    estado: 'lida',
    resultado: recente.resultado,
    emMs: instanteLegivel(recente.emMs),
    lista,
    noLimite: lista.length >= MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON,
    ilegiveisAoLado: ilegiveis,
    problemas,
  };
}

/**
 * One stored entry of `issues`, read by the shared issue schema. The schema defaults every field
 * to `null` and keeps unknown keys, so `{}` or an object of other keys parses too. Such an entry
 * holds nothing the page shows as an issue (no code, message, severity or attribute name), so it
 * is kept as unreadable: the page then shows what is stored instead of a blank issue.
 */
function lerIssueImportada(valor: unknown): IssueImportadaAmazon {
  const lido = amazonIssueWireSchema.safeParse(valor);
  if (!lido.success) return { legivel: false, valor };
  const { code, message, severity, attributeNames } = lido.data;
  const mostra =
    code !== null || message !== null || severity !== null || (attributeNames ?? []).length > 0;
  return mostra ? { legivel: true, issue: lido.data } : { legivel: false, valor };
}

/**
 * The imported fields one link doc stores ({@link ImportadosDoDocAmazon}): the ONE reader the
 * row's counter and its list both use. They are counted apart from the issue count: they carry
 * no date and no send in this repo rewrites them, so counted there they would never clear.
 *
 * `issues`: a list gives one entry per item, whatever its shape; any other stored value (a
 * string, an object) is one entry, so an unreadable import never reads as zero; absent or
 * `null` gives none. Each entry is read by `amazonIssueWireSchema`, and one it refuses, or reads
 * with nothing to show, stays an entry, marked unreadable. `submitStatus` and `listingStatus` are
 * returned as stored.
 *
 * Total and non-throwing over any stored doc.
 */
export function lerImportadosDoDocAmazon(
  campos: Readonly<Record<string, unknown>>,
): ImportadosDoDocAmazon {
  const { issues, submitStatus, listingStatus } = campos;
  let entradas: readonly unknown[] = [];
  if (Array.isArray(issues)) entradas = issues as readonly unknown[];
  else if (issues !== undefined && issues !== null) entradas = [issues];
  return {
    issues: entradas.map(lerIssueImportada),
    submitStatus,
    listingStatus,
    invalido: submitStatus === AMAZON_SUBMIT_STATUS.invalid,
    presente: [issues, submitStatus, listingStatus].some((v) => v !== undefined && v !== null),
  };
}

/** Code-unit order, `null` last. */
function compararTexto(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : 1;
}

/** Ascending, `null` last. */
function compararNumero(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : 1;
}

/**
 * One SKU's entry: both flows read apart, then summed. Also each doc's imported fields, read
 * once here, so the SKU's counter and the row's list come from the same reading.
 */
function skuDaLinha(
  sku: string,
  links: readonly LinkDaLinha[],
): { readonly entrada: SkuDaLinhaAmazon; readonly importados: DocImportadoDaLinhaAmazon[] } {
  const estoque = fonteDoEnvio(links, FONTE_ESTOQUE);
  const preco = fonteDoEnvio(links, FONTE_PRECO);
  const importados = links.map(
    ({ produtoId, linkId, campos }): DocImportadoDaLinhaAmazon => ({
      produtoId,
      linkId,
      sku,
      ...lerImportadosDoDocAmazon(campos),
    }),
  );
  return {
    entrada: {
      sku,
      docs: links.map(({ produtoId, linkId }) => ({ produtoId, linkId })),
      estoque,
      preco,
      problemas: estoque.problemas + preco.problemas,
      importados: somaDeImportados(importados),
      importadoInvalido: importados.some((doc) => doc.invalido),
    },
    importados,
  };
}

/** The entries of the imported `issues` over some docs: every entry counts 1, readable or not. */
function somaDeImportados(docs: readonly ImportadosDoDocAmazon[]): number {
  return docs.reduce((soma, doc) => soma + doc.issues.length, 0);
}

/** What {@link formaDaRaizErp} reads of a member, narrowed from the stored doc. */
function membroDeFamilia(membro: ProdutoLidoFamiliaAmazon): MembroDeFamilia {
  // The shared rule reads only whether a taxonomy list holds an entry.
  const lista = (valor: unknown) => (Array.isArray(valor) ? (valor as string[]) : null);
  const { paiId, variacoesUid, grupoDeVariacoesUid } = membro.raw;
  return {
    id: membro.id,
    paiId: typeof paiId === 'string' ? paiId : null,
    variacoesUid: lista(variacoesUid),
    grupoDeVariacoesUid: lista(grupoDeVariacoesUid),
  };
}

/**
 * The root's shape (`formaDaRaizErp`) and the member a family of one merges with. The member is
 * looked up in the proven member set only, and the child count is that set's size. A stored
 * `paiId` or `filhoUnicoId` of another type is still set, as the shared rule reads a string one,
 * and no member can match it: that is `forma-ilegivel`. So is a member whose taxonomy is stored
 * as neither a list nor `null`: whether it is a variation cannot be read, so nothing is merged.
 */
function formaDaFamilia(
  raiz: ProdutoLidoFamiliaAmazon,
  membros: readonly ProdutoLidoFamiliaAmazon[],
): { readonly forma: FormaRaizErp; readonly membro: ProdutoLidoFamiliaAmazon | null } {
  const { paiId, filhoUnicoId } = raiz.raw;
  if (!textoOuAusente(paiId) || !textoOuAusente(filhoUnicoId)) {
    return { forma: FORMA_RAIZ_ERP.formaIlegivel, membro: null };
  }
  const membroId = membroUnicoDaRaizAmazon(raiz.id, raiz.raw);
  const membro = membroId === null ? null : (membros.find((m) => m.id === membroId) ?? null);
  const listaOuAusente = (v: unknown) => v === undefined || v === null || Array.isArray(v);
  if (
    membro !== null &&
    !(listaOuAusente(membro.raw.variacoesUid) && listaOuAusente(membro.raw.grupoDeVariacoesUid))
  ) {
    return { forma: FORMA_RAIZ_ERP.formaIlegivel, membro: null };
  }
  const forma = formaDaRaizErp({
    raiz: { id: raiz.id, paiId: paiId ?? null, filhoUnicoId: filhoUnicoId ?? null },
    membro: membro === null ? null : membroDeFamilia(membro),
    contagemDeFilhos: membros.length,
  });
  return { forma, membro: forma === FORMA_RAIZ_ERP.familiaDeUm ? membro : null };
}

/** A row while its docs are sorted into it. */
interface LinhaEmMontagem {
  readonly papel: LinhaFamiliaAmazon['papel'];
  readonly produtoIds: readonly string[];
  readonly nome: string | null;
  readonly skuErp: string | null;
  readonly ehKit: boolean;
  readonly ordem: number | null;
  readonly links: Map<string, LinkDaLinha[]>;
  readonly docsSemSku: DocSemSkuDaLinhaAmazon[];
  semConta: number;
  outro: number;
}

function linhaEmMontagem(
  papel: LinhaFamiliaAmazon['papel'],
  produtos: readonly ProdutoLidoFamiliaAmazon[],
): LinhaEmMontagem {
  // A merged row shows the root's name and SKU, or the member's when the root has none.
  const primeiro = (campo: string) =>
    produtos.map((p) => textoOuNulo(p.raw[campo])).find((valor) => valor !== null) ?? null;
  return {
    papel,
    produtoIds: produtos.map((p) => p.id),
    nome: primeiro('nome'),
    skuErp: primeiro('sku'),
    ehKit: produtos.some((p) => p.raw.ehKit === true),
    ordem: produtos.length === 1 ? numeroOuNulo(produtos[0]?.raw.ordem) : null,
    links: new Map(),
    docsSemSku: [],
    semConta: 0,
    outro: 0,
  };
}

/** Sort one doc into its row (the doc's conta decides whether this page shows it). */
function classificarNaLinha(linha: LinhaEmMontagem, doc: DocVinculoAmazon, contaId: string): void {
  const { produtoId, linkId } = doc;
  const leitura = classificarDocAmazon(linkId, doc.dados);
  switch (leitura.classe) {
    case CLASSE_DOC_AMAZON.vinculo: {
      // The classifier said `vinculo` only for a plain object whose `sku` is a non-empty string.
      const campos = doc.dados as Readonly<Record<string, unknown>>;
      const conta = contaDoLinkAmazon(campos);
      // A ref whose id is no conta id names no conta, as the classifier reads a fixed id's suffix.
      if (conta === null || !contaIdAmazonSchema.safeParse(conta).success) {
        linha.semConta += 1;
      } else if (conta === contaId) {
        const sku = campos.sku as string;
        const grupo = linha.links.get(sku) ?? [];
        grupo.push({ produtoId, linkId, campos });
        linha.links.set(sku, grupo);
      }
      return;
    }
    case CLASSE_DOC_AMAZON.familia:
    case CLASSE_DOC_AMAZON.rascunho:
      if (leitura.contaId === contaId) {
        linha.docsSemSku.push({ produtoId, linkId, classe: leitura.classe, motivo: null });
      }
      return;
    case CLASSE_DOC_AMAZON.ilegivel:
      if (leitura.contaId === null) {
        linha.semConta += 1;
      } else if (leitura.contaId === contaId) {
        linha.docsSemSku.push({
          produtoId,
          linkId,
          classe: leitura.classe,
          motivo: leitura.motivo,
        });
      }
      return;
    case CLASSE_DOC_AMAZON.outro:
      linha.outro += 1;
      return;
  }
}

/**
 * The family page's rows, from the root, the proven member set and every doc of their
 * `prodAmazon` partitions.
 *
 * Rows, by the root's shape (`formaDaRaizErp`, with the member looked up in `membros` and the
 * child count = `membros.length`):
 *  - a family of one plain member (`familia-de-um`): ONE row covering both produtos, `raiz-e-membro`;
 *  - a family of one variation: the root row and the variation row;
 *  - `forma-ilegivel`: the root row and one row per member, nothing merged.
 * The root row comes first, then the children by `ordem` (absent last), then `nome`, then id
 * (code-unit order). A member repeated, or equal to the root, is listed once.
 *
 * Docs (`classificarDocAmazon`), by conta (`contaDoLinkAmazon` for a link, the classifier's
 * `contaId` otherwise; never filtered in the query):
 *  - a link of this conta joins the row's entry for its EXACT `sku` (a `Map` key: no trim, no
 *    case fold), across both produtos of a merged row; another conta's link is not shown;
 *  - a family doc, a draft or an `ilegivel` doc of this conta is a doc with no SKU;
 *  - a doc with no readable conta, and an `outro` doc, are counted on every conta's page.
 * A doc of a produto with no row is ignored.
 *
 * The issue count of a row is the sum over its SKUs of {@link FonteEnvioAmazon}'s, stock plus
 * price, with no dedupe between them. The imported `issues`, conta-less and `outro` docs and an
 * `ilegivel` motive are never in it.
 *
 * `vazia`: no row holds a doc of this conta, a conta-less doc or an `outro` doc. Whether the
 * answer came from the server is the caller's to say.
 *
 * Pure and total: no clock, no I/O.
 */
export function linhasDaFamiliaAmazon(entrada: {
  readonly raiz: ProdutoLidoFamiliaAmazon;
  readonly membros: readonly ProdutoLidoFamiliaAmazon[];
  readonly docs: readonly DocVinculoAmazon[];
  readonly contaId: string;
}): { linhas: LinhaFamiliaAmazon[]; forma: FormaRaizErp; vazia: boolean } {
  const { raiz, docs, contaId } = entrada;
  // A self-parent root comes back from its own children read: it is still one row.
  const vistos = new Set([raiz.id]);
  const membros: ProdutoLidoFamiliaAmazon[] = [];
  for (const m of entrada.membros) {
    if (vistos.has(m.id)) continue;
    vistos.add(m.id);
    membros.push(m);
  }
  const { forma, membro } = formaDaFamilia(raiz, membros);

  const filhos = membro === null ? membros : membros.filter((m) => m.id !== membro.id);
  const montagens = [
    membro === null
      ? linhaEmMontagem('raiz', [raiz])
      : linhaEmMontagem('raiz-e-membro', [raiz, membro]),
    ...filhos
      .map((filho) => linhaEmMontagem('filho', [filho]))
      .sort(
        (a, b) =>
          compararNumero(a.ordem, b.ordem) ||
          compararTexto(a.nome, b.nome) ||
          compararTexto(a.produtoIds[0] ?? null, b.produtoIds[0] ?? null),
      ),
  ];

  const linhaDoProduto = new Map<string, LinhaEmMontagem>();
  for (const linha of montagens) {
    for (const id of linha.produtoIds) linhaDoProduto.set(id, linha);
  }
  for (const doc of docs) {
    const linha = linhaDoProduto.get(doc.produtoId);
    if (linha !== undefined) classificarNaLinha(linha, doc, contaId);
  }

  const linhas = montagens.map((m): LinhaFamiliaAmazon => {
    const posicao = (produtoId: string) => m.produtoIds.indexOf(produtoId);
    const porDoc = (
      a: { readonly produtoId: string; readonly linkId: string },
      b: { readonly produtoId: string; readonly linkId: string },
    ) => posicao(a.produtoId) - posicao(b.produtoId) || compararTexto(a.linkId, b.linkId);
    const lidos = [...m.links.entries()]
      .sort(([a], [b]) => compararTexto(a, b))
      .map(([sku, links]) => skuDaLinha(sku, [...links].sort(porDoc)));
    const skus = lidos.map((l) => l.entrada);
    const docsImportados = lidos
      .flatMap((l) => l.importados)
      .filter((doc) => doc.presente)
      .sort(porDoc);
    return {
      papel: m.papel,
      produtoIds: m.produtoIds,
      nome: m.nome,
      skuErp: m.skuErp,
      ehKit: m.ehKit,
      ordem: m.ordem,
      skus,
      docsSemSku: [...m.docsSemSku].sort(porDoc),
      semConta: m.semConta,
      outro: m.outro,
      problemas: skus.reduce((soma, s) => soma + s.problemas, 0),
      // A doc with no imported field has no entry and is not INVALID, so these equal the sums
      // over `skus`: both come from the same reading.
      importados: somaDeImportados(docsImportados),
      importadoInvalido: docsImportados.some((doc) => doc.invalido),
      docsImportados,
    };
  });

  const vazia = linhas.every(
    (l) => l.skus.length === 0 && l.docsSemSku.length === 0 && l.semConta === 0 && l.outro === 0,
  );
  return { linhas, forma, vazia };
}
