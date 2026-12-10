import { z } from 'zod';
import { CONTA_ID_AMAZON_REGEX } from '../../notificacaoAmazon';
import { toOuterRef } from '../../shared/outerRef';
import {
  type PublicacaoAmazon,
  contaDoLinkAmazon,
  produtoAmazonLinkSchema,
  publicacaoAmazonSchema,
  vinculoAmazonConta,
} from './amazonLink';
import {
  type CabecalhoFichaAmazon,
  type FichaFamiliaAmazon,
  type FichaSkuAmazon,
  type PapelFichaAmazon,
  type ValorFichaAmazon,
  type ValorModeloFichaAmazon,
  MAX_BYTES_FICHA_AMAZON,
  PAPEL_FICHA_AMAZON,
  bytesArmazenadosAmazon,
  cabecalhoFichaAmazonSchema,
  ehMapaFirestoreAmazon,
  fichaAmazonSchema,
  nomeAtributoFichaAmazonSchema,
  valorFichaAmazonSchema,
  valorModeloFichaAmazonSchema,
} from './amazonLinkFicha';

/**
 * The three kinds of doc under `produtos/{id}/prodAmazon` (master plan step 11), told apart by
 * ONE reader, and the ONE way to build the two new kinds.
 *
 * | Kind | Id | `sku` |
 * | --- | --- | --- |
 * | link | any (step 9 uses a sha256 hex of the conta and the SKU) | the seller SKU |
 * | family doc | `familia-<contaId>` | `null` (absent reads as `null`) |
 * | draft | `rascunho-<contaId>` | `null` (absent reads as `null`) |
 *
 * A 64-hex id never starts with either prefix, so a new link never lands on a fixed id.
 *
 * ## Reading: {@link classificarDocAmazon}
 * The backends decide by FIELDS and never read the id: a doc whose `sku` is a non-empty string is
 * a link ({@link vinculoAmazonConta}), and stock and price send to it. The classifier agrees with
 * them, so it asks that question FIRST, whatever the id. Only then does it read the id, and only
 * for the two fixed prefixes, by exact bytes (no case fold). It reads the id at all because only
 * step-11 surfaces call it, and only for docs they expect at those two ids. A prefixed doc that
 * does not match its id (another conta, a `sku` that is not `null`, no ficha, the other ficha
 * `papel`, a bad header) is `ilegivel`, with its reason; anything else is `outro`.
 *
 * Every class but `outro` carries a read of BOTH maps: `ficha` ({@link lerFichaAmazon}) and
 * `publicacao` ({@link lerPublicacaoAmazon}). So a screen can still see a send lock on a doc it
 * cannot otherwise read.
 *
 * ## A stored ficha is read entry by entry
 * Only a bad header field (`papel`, `versao`, `productType`, `eixos`, ...), a `valores` or
 * `modelo` that is not a map, or a ficha over {@link MAX_BYTES_FICHA_AMAZON} makes the whole ficha
 * `invalida`. A bad attribute is ONE `invalida` entry, kept with its stored value (`bruto`) and the
 * fields that failed; the other entries still read. An entry is never skipped: there are as many
 * entries as stored keys, in stored order, so a writer can carry an untouched entry back as it was.
 * Any other stored key stays in the header (a `sku` ficha's stray `modelo` too).
 *
 * ## Writing a new doc: {@link docRascunhoAmazon} and {@link docFamiliaAmazon}
 * Each returns the fixed id and the doc parsed by {@link docSemSkuAmazonSchema}: `sku: null`, the
 * canonical conta ref, the `name` the caller gives, the ficha, and never a parent pointer or a
 * `publicacao` (the schema refuses both). A ficha of the other `papel` is refused. Whatever a
 * builder returns, {@link classificarDocAmazon} reads as its own kind.
 *
 * Pure and total: no clock, no network, no Firestore. The readers never throw on a value a
 * Firestore read returns: an SDK value or any other object that is not a map or an array is
 * never walked (`bytesArmazenadosAmazon`).
 */

/** The id prefix of a family doc. */
export const PREFIXO_ID_FAMILIA_AMAZON = 'familia-';
/** The id prefix of a draft. */
export const PREFIXO_ID_RASCUNHO_AMAZON = 'rascunho-';

/** @throws {RangeError} a conta id outside `CONTA_ID_AMAZON_REGEX`. */
function idComConta(prefixo: string, contaId: string): string {
  if (!CONTA_ID_AMAZON_REGEX.test(contaId)) {
    throw new RangeError('amazonLinkDocs.ts: contaId fora de CONTA_ID_AMAZON_REGEX');
  }
  return `${prefixo}${contaId}`;
}

/**
 * The family doc's id for a conta: `familia-<contaId>`.
 *
 * @throws {RangeError} a conta id outside `CONTA_ID_AMAZON_REGEX` (a bug, never a case).
 */
export function idFamiliaAmazon(contaId: string): string {
  return idComConta(PREFIXO_ID_FAMILIA_AMAZON, contaId);
}

/**
 * The draft's id for a conta: `rascunho-<contaId>`.
 *
 * @throws {RangeError} a conta id outside `CONTA_ID_AMAZON_REGEX` (a bug, never a case).
 */
export function idRascunhoAmazon(contaId: string): string {
  return idComConta(PREFIXO_ID_RASCUNHO_AMAZON, contaId);
}

/* -------------------------------------------------------------------------- */
/*                               Reading one map                               */
/* -------------------------------------------------------------------------- */

/**
 * One stored attribute of `valores` or `modelo`, read alone. `bruto` is the stored value, so a
 * writer carries an untouched entry back as it was. `campos`: the dotted path of each failed
 * field; empty when there is no field to blame (the key itself fails, or the value is not a map).
 */
export type EntradaFichaAmazon<V> =
  | {
      readonly atributo: string;
      readonly tipo: 'valida';
      readonly valor: V;
      readonly bruto: unknown;
    }
  | {
      readonly atributo: string;
      readonly tipo: 'invalida';
      readonly bruto: unknown;
      readonly campos: readonly string[];
    };

/** A ficha whose header reads: a `sku` ficha, or a family one with its `modelo`. */
export type FichaLidaAmazon =
  | {
      readonly tipo: 'lida';
      readonly cabecalho: Extract<CabecalhoFichaAmazon, { papel: typeof PAPEL_FICHA_AMAZON.sku }>;
      readonly valores: readonly EntradaFichaAmazon<ValorFichaAmazon>[];
    }
  | {
      readonly tipo: 'lida';
      readonly cabecalho: Extract<
        CabecalhoFichaAmazon,
        { papel: typeof PAPEL_FICHA_AMAZON.familia }
      >;
      readonly valores: readonly EntradaFichaAmazon<ValorFichaAmazon>[];
      readonly modelo: readonly EntradaFichaAmazon<ValorModeloFichaAmazon>[];
    };

/** A stored `ficha`, read: none, unreadable as a whole (with the fields to blame), or read. */
export type LeituraFichaAmazon =
  | { readonly tipo: 'ausente' }
  | { readonly tipo: 'invalida'; readonly campos: readonly string[] }
  | FichaLidaAmazon;

/** A stored `publicacao`, read: none, unreadable (with the fields to blame), or read. */
export type LeituraPublicacaoAmazon =
  | { readonly tipo: 'ausente' }
  | { readonly tipo: 'invalida'; readonly campos: readonly string[] }
  | { readonly tipo: 'lida'; readonly publicacao: PublicacaoAmazon };

const AUSENTE = { tipo: 'ausente' } as const;

/** The dotted path of each failed field, once each; a failure of the whole value adds none. */
function camposDoErro(erro: z.ZodError): string[] {
  const campos: string[] = [];
  for (const issue of erro.issues) {
    const caminho = issue.path.map(String).join('.');
    if (caminho !== '' && !campos.includes(caminho)) campos.push(caminho);
  }
  return campos;
}

/** Each own key of a stored map, in stored order, read by `esquema`: one entry per key. */
function lerEntradas<V>(
  mapa: Record<string, unknown>,
  esquema: z.ZodType<V>,
): EntradaFichaAmazon<V>[] {
  return Object.keys(mapa).map((atributo): EntradaFichaAmazon<V> => {
    const bruto = mapa[atributo];
    if (!nomeAtributoFichaAmazonSchema.safeParse(atributo).success) {
      return { atributo, tipo: 'invalida', bruto, campos: [] };
    }
    const lido = esquema.safeParse(bruto);
    return lido.success
      ? { atributo, tipo: 'valida', valor: lido.data, bruto }
      : { atributo, tipo: 'invalida', bruto, campos: camposDoErro(lido.error) };
  });
}

/**
 * THE reader of a stored `ficha`. Total and non-throwing (module header). In this order: `null`
 * or absent ⇒ `ausente`; not a map ⇒ `invalida`; over {@link MAX_BYTES_FICHA_AMAZON} ⇒
 * `invalida`; a stored `valores` (or, on a family, `modelo`) that is not a map ⇒ `invalida` naming
 * it; a header that fails `cabecalhoFichaAmazonSchema` ⇒ `invalida` with its fields; else `lida`,
 * with one entry per stored key of `valores` (and of a family's `modelo`), each `valida` or
 * `invalida` on its own. The header is every other key; on a `sku` ficha that includes `modelo`.
 */
export function lerFichaAmazon(bruto: unknown): LeituraFichaAmazon {
  if (bruto === null || bruto === undefined) return AUSENTE;
  if (!ehMapaFirestoreAmazon(bruto)) return { tipo: 'invalida', campos: [] };
  if (bytesArmazenadosAmazon(bruto) > MAX_BYTES_FICHA_AMAZON) {
    return { tipo: 'invalida', campos: [] };
  }
  const { valores, ...semValores } = bruto;
  const { modelo, ...semModelo } = semValores;
  const ehFamilia = bruto.papel === PAPEL_FICHA_AMAZON.familia;
  const mapasRuins = [
    ...(valores !== undefined && !ehMapaFirestoreAmazon(valores) ? ['valores'] : []),
    ...(ehFamilia && modelo !== undefined && !ehMapaFirestoreAmazon(modelo) ? ['modelo'] : []),
  ];
  if (mapasRuins.length > 0) return { tipo: 'invalida', campos: mapasRuins };
  const cabecalho = cabecalhoFichaAmazonSchema.safeParse(ehFamilia ? semModelo : semValores);
  if (!cabecalho.success) return { tipo: 'invalida', campos: camposDoErro(cabecalho.error) };
  const entradasDe = <V>(mapa: unknown, esquema: z.ZodType<V>): EntradaFichaAmazon<V>[] =>
    ehMapaFirestoreAmazon(mapa) ? lerEntradas(mapa, esquema) : [];
  const lidos = entradasDe(valores, valorFichaAmazonSchema);
  const dados = cabecalho.data;
  if (dados.papel === PAPEL_FICHA_AMAZON.familia) {
    return {
      tipo: 'lida',
      cabecalho: dados,
      valores: lidos,
      modelo: entradasDe(modelo, valorModeloFichaAmazonSchema),
    };
  }
  return { tipo: 'lida', cabecalho: dados, valores: lidos };
}

/**
 * THE reader of a stored `publicacao`. Total and non-throwing (module header): `null` or absent ⇒
 * `ausente`; not a map (a Date, an SDK value) ⇒ `invalida` with no field, never `lida` with no
 * lock; a value `publicacaoAmazonSchema` refuses ⇒ `invalida` with its fields; else `lida`. Only
 * validated server code writes this map, so it is read whole.
 */
export function lerPublicacaoAmazon(bruto: unknown): LeituraPublicacaoAmazon {
  if (bruto === null || bruto === undefined) return AUSENTE;
  if (!ehMapaFirestoreAmazon(bruto)) return { tipo: 'invalida', campos: [] };
  const lido = publicacaoAmazonSchema.safeParse(bruto);
  return lido.success
    ? { tipo: 'lida', publicacao: lido.data }
    : { tipo: 'invalida', campos: camposDoErro(lido.error) };
}

/* -------------------------------------------------------------------------- */
/*                          The write shape of a new doc                       */
/* -------------------------------------------------------------------------- */

/** The keys a new draft or family doc never carries, `null` included. */
const CAMPOS_AUSENTES_DOC_SEM_SKU_AMAZON = ['produtoAmazonPaiOuterRef', 'publicacao'] as const;

/**
 * A NEW draft or family doc, as it is created: the link schema with `sku` always `null`, a `ficha`
 * always set, and no parent pointer and no `publicacao` (either key, `null` included, is refused).
 * Its builders add the canonical conta ref. Never `.partial()` it (refined).
 */
export const docSemSkuAmazonSchema = produtoAmazonLinkSchema
  .extend({ sku: z.null(), ficha: fichaAmazonSchema })
  .superRefine((doc, ctx) => {
    for (const campo of CAMPOS_AUSENTES_DOC_SEM_SKU_AMAZON) {
      if (campo in doc) {
        ctx.addIssue({
          code: 'custom',
          path: [campo],
          message: 'um documento novo não leva este campo',
        });
      }
    }
  });
export type DocSemSkuAmazon = z.infer<typeof docSemSkuAmazonSchema>;

/** A doc to create: its fixed id and its parsed data. */
export interface DocNovoAmazon {
  readonly id: string;
  readonly dados: DocSemSkuAmazon;
}

/** What a builder needs: the conta, the doc's `name`, and the ficha. */
export interface EntradaDocNovoAmazon<F> {
  readonly contaId: string;
  readonly nome: string;
  readonly ficha: F;
}

/** The id comes first, so a bad conta id throws before anything else is built. */
function docNovoAmazon(
  papel: PapelFichaAmazon,
  id: string,
  entrada: EntradaDocNovoAmazon<FichaSkuAmazon | FichaFamiliaAmazon>,
): DocNovoAmazon {
  if (entrada.ficha.papel !== papel) {
    throw new RangeError(`amazonLinkDocs.ts: a ficha deste documento precisa do papel ${papel}`);
  }
  const dados = docSemSkuAmazonSchema.parse({
    contaAmazonOuterRef: toOuterRef(`integracao/${entrada.contaId}`),
    name: entrada.nome,
    sku: null,
    ficha: entrada.ficha,
  });
  return { id, dados };
}

/**
 * A new draft (`rascunho-<contaId>`), parsed. Its ficha's `papel` must be `sku`.
 *
 * @throws {RangeError} a bad conta id, or a ficha whose `papel` is not `sku`.
 * @throws {ZodError} a `nome` or a ficha the schema refuses.
 */
export function docRascunhoAmazon(entrada: EntradaDocNovoAmazon<FichaSkuAmazon>): DocNovoAmazon {
  return docNovoAmazon(PAPEL_FICHA_AMAZON.sku, idRascunhoAmazon(entrada.contaId), entrada);
}

/**
 * A new family doc (`familia-<contaId>`), parsed. Its ficha's `papel` must be `familia`.
 *
 * @throws {RangeError} a bad conta id, or a ficha whose `papel` is not `familia`.
 * @throws {ZodError} a `nome` or a ficha the schema refuses.
 */
export function docFamiliaAmazon(entrada: EntradaDocNovoAmazon<FichaFamiliaAmazon>): DocNovoAmazon {
  return docNovoAmazon(PAPEL_FICHA_AMAZON.familia, idFamiliaAmazon(entrada.contaId), entrada);
}

/* -------------------------------------------------------------------------- */
/*                                The classifier                               */
/* -------------------------------------------------------------------------- */

/** What a doc under `prodAmazon` is (module header). */
export const classeDocAmazonSchema = z.enum([
  'vinculo',
  'familia',
  'rascunho',
  'ilegivel',
  'outro',
]);
export type ClasseDocAmazon = z.infer<typeof classeDocAmazonSchema>;

/** Named members of {@link classeDocAmazonSchema}: see `delfrance/prefer-schema-enum`. */
export const CLASSE_DOC_AMAZON = {
  vinculo: 'vinculo',
  familia: 'familia',
  rascunho: 'rascunho',
  ilegivel: 'ilegivel',
  outro: 'outro',
} as const satisfies Record<string, ClasseDocAmazon>;

/**
 * Why a doc at a fixed id is `ilegivel`, in the order they are checked: not a map; the id's
 * suffix is not a conta id; the doc names another conta; a `sku` that is neither `null` nor a SKU
 * the backends count (`''`, a number, ...); no ficha; a ficha unreadable as a whole; the other
 * ficha `papel` for this id.
 */
export const motivoDocAmazonIlegivelSchema = z.enum([
  'nao-objeto',
  'conta-invalida',
  'conta-diferente',
  'sku-inesperado',
  'sem-ficha',
  'ficha-invalida',
  'papel-diferente',
]);
export type MotivoDocAmazonIlegivel = z.infer<typeof motivoDocAmazonIlegivelSchema>;

/** Named members of {@link motivoDocAmazonIlegivelSchema}: see `delfrance/prefer-schema-enum`. */
export const MOTIVO_DOC_AMAZON_ILEGIVEL = {
  naoObjeto: 'nao-objeto',
  contaInvalida: 'conta-invalida',
  contaDiferente: 'conta-diferente',
  skuInesperado: 'sku-inesperado',
  semFicha: 'sem-ficha',
  fichaInvalida: 'ficha-invalida',
  papelDiferente: 'papel-diferente',
} as const satisfies Record<string, MotivoDocAmazonIlegivel>;

/** Both maps of a doc, read. */
interface MapasLidosAmazon {
  readonly ficha: LeituraFichaAmazon;
  readonly publicacao: LeituraPublicacaoAmazon;
}

/** A family ficha, read. */
export type FichaFamiliaLidaAmazon = Extract<FichaLidaAmazon, { modelo: unknown }>;
/** A `sku` ficha, read. */
export type FichaSkuLidaAmazon = Exclude<FichaLidaAmazon, { modelo: unknown }>;

/** A doc under `prodAmazon`, classified (module header). */
export type LeituraDocAmazon =
  | ({ readonly classe: typeof CLASSE_DOC_AMAZON.vinculo } & MapasLidosAmazon)
  | {
      readonly classe: typeof CLASSE_DOC_AMAZON.familia;
      readonly contaId: string;
      readonly ficha: FichaFamiliaLidaAmazon;
      readonly publicacao: LeituraPublicacaoAmazon;
    }
  | {
      readonly classe: typeof CLASSE_DOC_AMAZON.rascunho;
      readonly contaId: string;
      readonly ficha: FichaSkuLidaAmazon;
      readonly publicacao: LeituraPublicacaoAmazon;
    }
  | ({
      readonly classe: typeof CLASSE_DOC_AMAZON.ilegivel;
      /** Which fixed id the doc sits at. */
      readonly papel: typeof CLASSE_DOC_AMAZON.familia | typeof CLASSE_DOC_AMAZON.rascunho;
      /** The id's suffix when it is a valid conta id, else `null`. */
      readonly contaId: string | null;
      readonly motivo: MotivoDocAmazonIlegivel;
    } & MapasLidosAmazon)
  | { readonly classe: typeof CLASSE_DOC_AMAZON.outro };

/** A family ficha read: it alone carries `modelo`. */
function ehFichaFamiliaLida(ficha: FichaLidaAmazon): ficha is FichaFamiliaLidaAmazon {
  return 'modelo' in ficha;
}

/**
 * What a doc under `prodAmazon` is, with both of its maps read. Total and non-throwing. In this
 * order:
 *  1. a doc {@link vinculoAmazonConta} counts ⇒ `vinculo`, whatever its id;
 *  2. an id that starts with neither `familia-` nor `rascunho-` (exact bytes) ⇒ `outro`;
 *  3. not a map ⇒ `ilegivel` `nao-objeto` (both maps `ausente`);
 *  4. the id's suffix outside `CONTA_ID_AMAZON_REGEX` ⇒ `conta-invalida`;
 *  5. {@link contaDoLinkAmazon} is not the suffix ⇒ `conta-diferente` (both stored ref forms read);
 *  6. a `sku` present and not `null` ⇒ `sku-inesperado` (an absent `sku` reads as `null`);
 *  7. no ficha ⇒ `sem-ficha`;
 *  8. a ficha unreadable as a whole ⇒ `ficha-invalida` (one bad attribute is not that);
 *  9. a `sku` ficha at `familia-`, or a family ficha at `rascunho-` ⇒ `papel-diferente`;
 * 10. else `familia` or `rascunho`.
 */
export function classificarDocAmazon(docId: string, dados: unknown): LeituraDocAmazon {
  if (vinculoAmazonConta(dados)) {
    const link = dados as Record<string, unknown>;
    return {
      classe: CLASSE_DOC_AMAZON.vinculo,
      ficha: lerFichaAmazon(link.ficha),
      publicacao: lerPublicacaoAmazon(link.publicacao),
    };
  }
  const prefixos = [
    [PREFIXO_ID_FAMILIA_AMAZON, CLASSE_DOC_AMAZON.familia],
    [PREFIXO_ID_RASCUNHO_AMAZON, CLASSE_DOC_AMAZON.rascunho],
  ] as const;
  const achado = prefixos.find(([prefixo]) => docId.startsWith(prefixo));
  if (achado === undefined) return { classe: CLASSE_DOC_AMAZON.outro };
  const [prefixo, papel] = achado;
  const sufixo = docId.slice(prefixo.length);
  const contaId = CONTA_ID_AMAZON_REGEX.test(sufixo) ? sufixo : null;
  const ilegivel = (
    motivo: MotivoDocAmazonIlegivel,
    mapas: MapasLidosAmazon,
  ): LeituraDocAmazon => ({
    classe: CLASSE_DOC_AMAZON.ilegivel,
    papel,
    contaId,
    motivo,
    ...mapas,
  });
  if (!ehMapaFirestoreAmazon(dados)) {
    return ilegivel(MOTIVO_DOC_AMAZON_ILEGIVEL.naoObjeto, { ficha: AUSENTE, publicacao: AUSENTE });
  }
  const ficha = lerFichaAmazon(dados.ficha);
  const publicacao = lerPublicacaoAmazon(dados.publicacao);
  const mapas = { ficha, publicacao };
  if (contaId === null) return ilegivel(MOTIVO_DOC_AMAZON_ILEGIVEL.contaInvalida, mapas);
  if (contaDoLinkAmazon(dados) !== contaId) {
    return ilegivel(MOTIVO_DOC_AMAZON_ILEGIVEL.contaDiferente, mapas);
  }
  if (dados.sku !== null && dados.sku !== undefined) {
    return ilegivel(MOTIVO_DOC_AMAZON_ILEGIVEL.skuInesperado, mapas);
  }
  if (ficha.tipo === 'ausente') return ilegivel(MOTIVO_DOC_AMAZON_ILEGIVEL.semFicha, mapas);
  if (ficha.tipo === 'invalida') return ilegivel(MOTIVO_DOC_AMAZON_ILEGIVEL.fichaInvalida, mapas);
  if (papel === CLASSE_DOC_AMAZON.familia) {
    return ehFichaFamiliaLida(ficha)
      ? { classe: CLASSE_DOC_AMAZON.familia, contaId, ficha, publicacao }
      : ilegivel(MOTIVO_DOC_AMAZON_ILEGIVEL.papelDiferente, mapas);
  }
  return ehFichaFamiliaLida(ficha)
    ? ilegivel(MOTIVO_DOC_AMAZON_ILEGIVEL.papelDiferente, mapas)
    : { classe: CLASSE_DOC_AMAZON.rascunho, contaId, ficha, publicacao };
}
