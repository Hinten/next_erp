import { z } from 'zod';
import { TIPO_PRODUTO_PRECO_AMAZON_REGEX } from '../../precoAmazon';
import { bytesArmazenadosFirestore } from '../../shared/bytesFirestore';
import { naoDocId } from '../../shared/outerRef';

/**
 * The `ficha` map of an Amazon doc under `produtos/{id}/prodAmazon` (master plan step 11): the
 * listing draft a person edits on the Amazon family page. It sits on three kinds of doc: a link
 * (a live listing, `sku` set), a draft (`rascunho-<contaId>`, `sku: null`) and a family doc
 * (`familia-<contaId>`, `sku: null`, the parent listing). `amazonLinkDocs.ts` holds their ids,
 * their reader and their builders.
 *
 * ## The shape
 *  - `papel`: `sku` (one listing) or `familia` (the family's parent listing).
 *  - `versao`: an integer from 1, raised by one on each save. Never use the doc's `updateTime` as
 *    the version: the stock and price outcomes update a link doc all day.
 *  - `productType`: Amazon's product type, in its own grammar (upper case, digits, `_`).
 *  - `skuProposto` (a `sku` ficha) or `skuPaiProposto` (a family): the SKU the person proposes,
 *    as text. It is never the doc's `sku` field, which only a live link carries. The schema only
 *    bounds it; the SKU rule is `conferirSkuPropostoAmazon`, in the `amazon-ficha` entry.
 *  - A family also has `paiExistente` (the person chose a parent that is already live on Amazon;
 *    such a parent keeps its SKU and its theme), `variationTheme`, and `eixos`: for each ERP
 *    variation grupo id, the Amazon attribute that grupo fills.
 *  - `valores`: one entry per top-level Amazon attribute of THIS listing (for a family doc, the
 *    parent listing). `modelo` (a family only): the values a new child starts from. `modelo` never
 *    feeds a send by itself.
 *  - An entry of `valores` is `{ valor, fonte, base }`, one of `modelo` `{ valor, fonte }`. `fonte`
 *    says where the value came from (`amazon` = read from the live listing). `base` is the live
 *    value the person saw when they first edited that attribute: `null` when there is no base,
 *    `{ valor: null }` when Amazon had no value then.
 *
 * ## The stored text of a value
 * `valor` and `base.valor` are JSON TEXT, never a raw value: Firestore refuses an array directly
 * inside an array, and a value a person types may hold one. The stored form is fixed here, because
 * a later change would need a migration:
 *  - a JSON `null` is stored only as the field `null`, never as the text `null`;
 *  - every stored text is the canonical JSON of its value (the `jsonCanonico` rule of the
 *    `amazon-ficha` entry of this package: sorted keys, no spaces, numbers as `JSON.stringify`
 *    writes them). So two equal texts are two equal values, and exact text comparison is value
 *    comparison.
 *
 * This file checks only the text's size (at most {@link MAX_BYTES_TEXTO_JSON_FICHA_AMAZON} UTF-8
 * bytes). The package root never reaches the `amazon-ficha` entry, so the JSON and canonical-form
 * checks are in that entry: read a text through `lerTextoJsonAmazon` (every `valor` of a draft
 * through `valoresDaFichaAmazon`, which does not read `base.valor`), and make one only through
 * `textoJsonAmazon`.
 *
 * ## Rules for every reader and writer
 *  - Write the whole `ficha` with `update({ ficha })`. Never through the Admin handle's `merge()`,
 *    which deep-merges the map and keeps entries the person removed, and never through a dotted
 *    path: an attribute name is Amazon's text and may hold a dot.
 *  - Read a stored doc through `classificarDocAmazon`, and one map through `lerFichaAmazon` or
 *    `lerPublicacaoAmazon` (`amazonLinkDocs.ts`). Never through a full parse of this schema: one
 *    bad attribute would refuse the whole doc. The reader keeps every stored entry and reports a
 *    bad one by itself.
 *  - Build a new draft or family doc only through `docRascunhoAmazon` or `docFamiliaAmazon`.
 *  - Before writing `ficha` or `publicacao`, size the WHOLE doc after the write
 *    (`bytesDoDocumentoFirestore`) against `MAX_BYTES_DOC_VINCULO_AMAZON` (`amazonLink.ts`), never
 *    against Firestore's 1 MiB: the rest is kept for the stock and price outcomes.
 *  - The whole-ficha schemas below are for WRITES: they parse every field (unknown keys pass
 *    through) and refuse the ficha for one bad attribute. A read never parses a stored ficha with
 *    them.
 *  - The caps here size a value with {@link bytesArmazenadosAmazon}, which never walks an object
 *    that is not a map or an array (an SDK value, any class instance).
 *
 * Pure and total: no clock, no network, no Firestore.
 */

/** Which listing a ficha describes: the family's parent, or one SKU. */
export const papelFichaAmazonSchema = z.enum(['familia', 'sku']);
export type PapelFichaAmazon = z.infer<typeof papelFichaAmazonSchema>;

/** Named members of {@link papelFichaAmazonSchema}: see `delfrance/prefer-schema-enum`. */
export const PAPEL_FICHA_AMAZON = {
  familia: 'familia',
  sku: 'sku',
} as const satisfies Record<string, PapelFichaAmazon>;

/** Where a value came from, per top-level attribute. `amazon` = read from the live listing. */
export const fonteValorFichaAmazonSchema = z.enum([
  'modelo',
  'grupo',
  'produto',
  'editado',
  'amazon',
]);
export type FonteValorFichaAmazon = z.infer<typeof fonteValorFichaAmazonSchema>;

/** Named members of {@link fonteValorFichaAmazonSchema}: see `delfrance/prefer-schema-enum`. */
export const FONTE_VALOR_FICHA_AMAZON = {
  modelo: 'modelo',
  grupo: 'grupo',
  produto: 'produto',
  editado: 'editado',
  amazon: 'amazon',
} as const satisfies Record<string, FonteValorFichaAmazon>;

/** Firestore's limit on a field path, in UTF-8 bytes. */
export const MAX_BYTES_CAMINHO_CAMPO_FIRESTORE = 1_500;
/**
 * The most a key of `valores`, `modelo` or `eixos` may weigh, in UTF-8 bytes (736). Such a key is
 * stored inside a nested field path, `ficha.valores.<key>.base.valor` at the deepest, and
 * Firestore caps a field path at 1,500 bytes. A key that is not a plain identifier is quoted with
 * backticks, and a backtick or a backslash in it is escaped, so it weighs at most twice its bytes
 * plus 2 there.
 */
export const MAX_BYTES_NOME_ATRIBUTO_FICHA_AMAZON = Math.floor(
  (MAX_BYTES_CAMINHO_CAMPO_FIRESTORE - 'ficha.valores.'.length - '.base.valor'.length - 2) / 2,
);
/** The most one stored JSON text may weigh, in UTF-8 bytes (64 KiB). */
export const MAX_BYTES_TEXTO_JSON_FICHA_AMAZON = 65_536;
/** The most one whole `ficha` may weigh, as Firestore sizes it (512 KiB). */
export const MAX_BYTES_FICHA_AMAZON = 524_288;
/** A bound on the proposed SKU's length, in UTF-16 units. It is a bound, not the SKU rule. */
export const MAX_UNIDADES_SKU_PROPOSTO_AMAZON = 200;

/**
 * What {@link bytesArmazenadosAmazon} counts for an object that is neither a map nor an array:
 * Firestore's limit on a document name (6 KiB). A reference weighs its document name, a timestamp
 * 8 bytes, a geo point 16.
 */
export const BYTES_VALOR_OPACO_AMAZON = 6_144;

/** A stored map: an object whose prototype is `Object`'s or none. An SDK value is not one. */
export function ehMapaFirestoreAmazon(valor: unknown): valor is Record<string, unknown> {
  if (typeof valor !== 'object' || valor === null || Array.isArray(valor)) return false;
  const prototipo: unknown = Object.getPrototypeOf(valor);
  return prototipo === Object.prototype || prototipo === null;
}

/**
 * `bytesArmazenadosFirestore`, except that an object that is neither a map nor an array (an SDK
 * timestamp, reference or geo point, any class instance) counts {@link BYTES_VALOR_OPACO_AMAZON}
 * and is never walked: a reference holds its client, which is circular, so walking one never
 * ends. A `ficha` or `publicacao` holds no such value by contract, but a stored one may.
 */
export function bytesArmazenadosAmazon(valor: unknown): number {
  return bytesArmazenadosFirestore(valor, (v) =>
    Array.isArray(v) || ehMapaFirestoreAmazon(v) ? undefined : BYTES_VALOR_OPACO_AMAZON,
  );
}

/** Firestore reserves `__.*__`. `[\s\S]`, not `.`: a newline must not slip through. */
const NOME_RESERVADO_FIRESTORE = /^__[\s\S]*__$/;

/** UTF-8 bytes of a string. */
function bytesUtf8(texto: string): number {
  return new TextEncoder().encode(texto).length;
}

/**
 * A key of `valores`, `modelo` or `eixos` Firestore accepts: not empty, not reserved (`__…__`),
 * at most {@link MAX_BYTES_NOME_ATRIBUTO_FICHA_AMAZON} UTF-8 bytes. No Amazon grammar: a dot is
 * legal, since the map is always written whole.
 */
export const nomeAtributoFichaAmazonSchema = z
  .string()
  .min(1)
  .refine((n) => !NOME_RESERVADO_FIRESTORE.test(n), { message: 'nome reservado pelo Firestore' })
  .refine((n) => bytesUtf8(n) <= MAX_BYTES_NOME_ATRIBUTO_FICHA_AMAZON, {
    message: `nome acima de ${String(MAX_BYTES_NOME_ATRIBUTO_FICHA_AMAZON)} bytes`,
  });

/**
 * Bounded text: not empty, at most `maxBytes` UTF-8 bytes. The root checks the bound only; the
 * stored contract (canonical JSON, never the text `null`) is in this file's header.
 */
export function esquemaTextoJsonAmazon(maxBytes: number) {
  return z
    .string()
    .min(1)
    .refine((t) => bytesUtf8(t) <= maxBytes, {
      message: `texto acima de ${String(maxBytes)} bytes`,
    });
}

/** One stored JSON text of a ficha value. */
export const textoJsonFichaAmazonSchema = esquemaTextoJsonAmazon(MAX_BYTES_TEXTO_JSON_FICHA_AMAZON);

/** A ficha's version: an integer from 1, raised by one on each save. */
export const versaoFichaAmazonSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

/** Amazon's product type, in the price flow's grammar. */
export const tipoProdutoFichaAmazonSchema = z.string().regex(TIPO_PRODUTO_PRECO_AMAZON_REGEX);

const skuPropostoAmazonSchema = z.string().min(1).max(MAX_UNIDADES_SKU_PROPOSTO_AMAZON);

/** An ERP variation grupo id: a map key that is also a document id. */
const idGrupoEixoAmazonSchema = nomeAtributoFichaAmazonSchema.refine((id) => !naoDocId(id), {
  message: 'id de grupo inválido',
});

/** The live value the person saw when they first edited the attribute; `valor: null` = none. */
export const baseValorFichaAmazonSchema = z
  .object({ valor: textoJsonFichaAmazonSchema.nullable() })
  .passthrough();

/** One attribute of `valores`. `valor` is a REQUIRED key: `null` = no value on this listing. */
export const valorFichaAmazonSchema = z
  .object({
    valor: textoJsonFichaAmazonSchema.nullable(),
    fonte: fonteValorFichaAmazonSchema,
    base: baseValorFichaAmazonSchema.nullable().default(null),
  })
  .passthrough();
export type ValorFichaAmazon = z.infer<typeof valorFichaAmazonSchema>;

/** One attribute of a family's `modelo`: no `base`, since nothing is sent from it. */
export const valorModeloFichaAmazonSchema = z
  .object({ valor: textoJsonFichaAmazonSchema.nullable(), fonte: fonteValorFichaAmazonSchema })
  .passthrough();
export type ValorModeloFichaAmazon = z.infer<typeof valorModeloFichaAmazonSchema>;

const valoresFichaAmazonSchema = z
  .record(nomeAtributoFichaAmazonSchema, valorFichaAmazonSchema)
  .default({});
const modeloFichaAmazonSchema = z
  .record(nomeAtributoFichaAmazonSchema, valorModeloFichaAmazonSchema)
  .default({});

/* The header: every field but `valores` and `modelo`. A read checks it whole. */
const camposCabecalhoFichaSku = {
  papel: z.literal(PAPEL_FICHA_AMAZON.sku),
  versao: versaoFichaAmazonSchema,
  productType: tipoProdutoFichaAmazonSchema,
  skuProposto: skuPropostoAmazonSchema.nullable().default(null),
};
const camposCabecalhoFichaFamilia = {
  papel: z.literal(PAPEL_FICHA_AMAZON.familia),
  versao: versaoFichaAmazonSchema,
  productType: tipoProdutoFichaAmazonSchema,
  skuPaiProposto: skuPropostoAmazonSchema.nullable().default(null),
  paiExistente: z.boolean().default(false),
  variationTheme: z.string().min(1).max(200).nullable().default(null),
  eixos: z.record(idGrupoEixoAmazonSchema, nomeAtributoFichaAmazonSchema).default({}),
};

/** A parent that is already live keeps its SKU and its theme, so the ficha names both. */
const paiExistenteCompleto = (f: {
  paiExistente: boolean;
  skuPaiProposto: string | null;
  variationTheme: string | null;
}) => !f.paiExistente || (f.skuPaiProposto !== null && f.variationTheme !== null);
const RECUSA_PAI_EXISTENTE = {
  path: ['paiExistente'],
  message: 'um pai existente guarda o SKU e o tema do pai',
};

/**
 * A ficha's header: every field but `valores` and `modelo`. The reader checks it whole; a bad
 * header makes the whole ficha unreadable, a bad attribute does not.
 */
export const cabecalhoFichaAmazonSchema = z.discriminatedUnion('papel', [
  z.object(camposCabecalhoFichaSku).passthrough(),
  z
    .object(camposCabecalhoFichaFamilia)
    .passthrough()
    .refine(paiExistenteCompleto, RECUSA_PAI_EXISTENTE),
]);
export type CabecalhoFichaAmazon = z.infer<typeof cabecalhoFichaAmazonSchema>;

/** The whole `sku` ficha, every field parsed: for WRITES. A read uses `lerFichaAmazon`. */
export const fichaSkuAmazonSchema = z
  .object({ ...camposCabecalhoFichaSku, valores: valoresFichaAmazonSchema })
  .passthrough();

/** The whole family ficha, every field parsed: for WRITES. `valores` = the PARENT listing. */
export const fichaFamiliaAmazonSchema = z
  .object({
    ...camposCabecalhoFichaFamilia,
    valores: valoresFichaAmazonSchema,
    modelo: modeloFichaAmazonSchema,
  })
  .passthrough()
  .refine(paiExistenteCompleto, RECUSA_PAI_EXISTENTE);

/**
 * Either ficha, every field parsed, at most {@link MAX_BYTES_FICHA_AMAZON} as Firestore sizes it
 * ({@link bytesArmazenadosAmazon}).
 */
export const fichaAmazonSchema = z
  .discriminatedUnion('papel', [fichaSkuAmazonSchema, fichaFamiliaAmazonSchema])
  .superRefine((ficha, ctx) => {
    if (bytesArmazenadosAmazon(ficha) > MAX_BYTES_FICHA_AMAZON) {
      ctx.addIssue({ code: 'custom', message: 'ficha acima de 512 KiB' });
    }
  });
export type FichaAmazon = z.infer<typeof fichaAmazonSchema>;
export type FichaSkuAmazon = z.infer<typeof fichaSkuAmazonSchema>;
export type FichaFamiliaAmazon = z.infer<typeof fichaFamiliaAmazonSchema>;
