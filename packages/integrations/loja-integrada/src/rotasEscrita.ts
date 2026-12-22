/**
 * The write routes: the ONLY method and path pairs a write of this package can
 * reach, each with the ONLY body it accepts. Package-local on purpose — not
 * exported from the package root.
 *
 * The request core (`client.ts`, `executarLi`) looks every write (`PUT`, `POST`,
 * `DELETE`) up here, by its method AND its path, before it reads the
 * credential, and refuses with nothing fetched:
 *
 *  - a pair that matches no route — `LiConfigError('rota-nao-permitida')`:
 *    another resource, another verb on a route's path, or a route's path in
 *    another form (a trailing slash, a non-canonical id);
 *  - a body its route's schema refuses — `LiConfigError('corpo')`. Each schema
 *    is `.strict()` and holds JSON scalars and lists of text only
 *    ({@link ValorEscritaLi}), and the core serialises its OUTPUT, never the
 *    caller's object, so a number goes out as a JSON number, unquoted, exactly
 *    as the schema produced it;
 *  - any body at all on a route that takes none (the photo `DELETE`) —
 *    `LiConfigError('corpo')` too.
 *
 * So what the status write-back may never send — a codigo outside the three
 * write-back situações, a cleared or blank tracking code — what the stock
 * sync may never send — an unmanaged product, a negative or fractional
 * quantity, a quoted number, a situação other than the two fixed ones — and
 * what the price sync may never send — a full price of 0, a third decimal
 * place, a quoted price, a `null` custo, a missing `sob_consulta`, a stray key
 * — and what a product write may never send — a price, a stock, an image, a
 * stamp or any other undeclared key, a product created visible, a product sent
 * to the trash, a URI that is not built from ids — is refused for EVERY write
 * this package can make, not only for the operations in `pedidosEscrita.ts`,
 * `estoqueEscrita.ts`, `precoEscrita.ts` and `produtosEscrita.ts`, which build
 * their calls from these same definitions.
 *
 * ⚠️ The stock, price and product bodies hold the package's REQUEST numbers —
 * the stock quantity ({@link quantidadeDeEstoqueValidaLi}), the price
 * ({@link precoDeEscritaValidoLi}), the echoed custo ({@link custoEcoavelLi}),
 * and a product's weight and its whole numbers (the dimensions, a photo's
 * position) — strict on purpose: tolerance is the wrong direction outbound,
 * since accepting `'3'` would mean forwarding it.
 * `integration-response-numbers-tolerant.test.js` carves out each exact line
 * that spells a Zod number; keep each on its own short line, so Prettier never
 * wraps it out of the guard's line-based scan.
 */
import { centavosDeReais, roundReais } from '@delfrance/core/money';
import { TIPO_PRODUTO_LI } from '@delfrance/schemas';
import { z } from 'zod';

import { LiConfigError, type MetodoEscritaLi } from './errors';

/**
 * The ONLY situações this package can write: the three of the status
 * write-back. Never `pedido_pago`, `faturado` or a cancelled situação.
 */
export const CODIGOS_SITUACAO_ESCRITA_LI = [
  'pedido_enviado',
  'pedido_entregue',
  'pronto_para_retirada',
] as const;

export type CodigoSituacaoEscritaLi = (typeof CODIGOS_SITUACAO_ESCRITA_LI)[number];

/** The longest tracking code sent. */
export const MAX_OBJETO_ENVIO_LI = 200;

/** Visible ASCII (`\x21-\x7E`), one to {@link MAX_OBJETO_ENVIO_LI} characters. */
const OBJETO_ENVIO_VALIDO = /^[\x21-\x7E]{1,200}$/;

/**
 * Whether `valor` is a tracking code this package sends: a string of one to
 * {@link MAX_OBJETO_ENVIO_LI} visible-ASCII characters. No space anywhere, so
 * neither an empty nor a blank value can clear a code, and a pasted trailing
 * space is refused rather than trimmed.
 */
export function objetoDeEnvioValidoLi(valor: unknown): valor is string {
  return typeof valor === 'string' && OBJETO_ENVIO_VALIDO.test(valor);
}

/**
 * The three FIXED leaves of every stock write (master-plan step 12): the store
 * manages the product's stock (`gerenciado: true`), with a dispatch lead time
 * of zero days while it is in stock (`situacao_em_estoque: 0`), and the product
 * is unavailable once it runs out (`situacao_sem_estoque: -1`). Only
 * `quantidade` varies.
 *
 * ⚠️ Sent on EVERY stock write, so each one overwrites whatever per-product
 * lead time the store had set, by design (the master plan's step 12). The stock
 * route's schema is built from these same values, so a caller that compares a
 * stored row against what this package sends reads them here, never from a copy.
 *
 * ⚠️ The same strictness means no write can put a row BACK exactly when it held
 * a negative quantity, an unmanaged product or another lead time: a rollback
 * can only send `max(0, prior quantidade)` under these leaves
 * (`estoqueEscrita.ts`).
 */
export const ESTOQUE_FIXO_ESCRITA_LI = {
  gerenciado: true,
  situacao_em_estoque: 0,
  situacao_sem_estoque: -1,
} as const;

/** A stock write's quantity: any non-negative safe integer (strict, see the header). */
const QUANTIDADE_ESTOQUE_ESCRITA = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/**
 * Whether `valor` is a quantity this package sends on a stock write: a JSON
 * number that is a non-negative safe integer. A negative number, a fraction,
 * `NaN`, an infinity and every string (`'3'` included) are refused. Read through
 * the stock route's own schema, so the predicate and the route never disagree.
 */
export function quantidadeDeEstoqueValidaLi(valor: unknown): valor is number {
  return QUANTIDADE_ESTOQUE_ESCRITA.safeParse(valor).success;
}

/** A price we send, in reais: above 0 (the line the guard carves out; refined below). */
const REAIS_PRECO_ESCRITA = z.number().positive();

/**
 * A price this package SENDS (`cheio`, and a positive `promocional`): a JSON
 * number above 0 with at most two decimal places, judged as the money module
 * judges them (`roundReais(v) === v`, so `274.425` and `0.1 + 0.2` are
 * refused, never rounded here), whose centavos are a safe integer: so it
 * serialises with at most two decimals, and no larger amount than the price
 * fold reads can be sent. The body builder makes it as `centavos / 100` and
 * checks the exact round trip itself (`precoEscrita.ts`).
 */
const PRECO_ESCRITA = REAIS_PRECO_ESCRITA.refine(
  (v) => roundReais(v) === v && Number.isSafeInteger(centavosDeReais(v)),
  'no máximo 2 casas decimais',
);

/**
 * The store's OWN custo, echoed back on a price write (never the ERP's): a
 * JSON number, not negative. The two-decimal rule does NOT bind it: it is the
 * store's value, sent back as the store's produto detail carries it.
 */
const CUSTO_ECO_ESCRITA = z.number().min(0);

/**
 * A price write's `promocional`: a positive price ({@link PRECO_ESCRITA}), or
 * one of the clear's spellings, `0` and `null`. (The third spelling, the full
 * price itself, is a positive price.) Which clear is SENT is the body
 * builder's call, from the configured shape, and the price operation takes the
 * builder's inputs, never a body (`precoEscrita.ts`): the request core looks a
 * route up by its method and path alone, so the route accepts the union.
 */
const PROMOCIONAL_ESCRITA = z.union([PRECO_ESCRITA, z.literal(0), z.null()]);

/**
 * Whether `valor` is a price this package sends: a JSON number above 0 with at
 * most two decimal places and safe-integer centavos. `0`, a negative, a third
 * decimal place, `NaN`, an infinity and every string (`'274.42'` included) are
 * refused. Read through the price route's own schema.
 */
export function precoDeEscritaValidoLi(valor: unknown): valor is number {
  return PRECO_ESCRITA.safeParse(valor).success;
}

/**
 * Whether `valor` is a custo a price write can echo: a JSON number, not
 * negative (`0` included, any number of decimals). `null`, a string
 * (`'10.50'`, `'0.0000'`), a negative and `NaN` are refused: such a custo is
 * OMITTED from the body, never sent (`precoEscrita.ts`). Read through the price
 * route's own schema.
 */
export function custoEcoavelLi(valor: unknown): valor is number {
  return CUSTO_ECO_ESCRITA.safeParse(valor).success;
}

/**
 * One value of a write body: a JSON scalar, or a list of text (a product's
 * resource URIs). Which of them a route accepts is its schema's decision;
 * nothing is coerced on the way out, because the core serialises the schema's
 * output as it is.
 */
export type ValorEscritaLi = string | number | boolean | null | readonly string[];

/** A write body: one flat object of {@link ValorEscritaLi}, never a nested object. */
export type CorpoEscritaLi = Readonly<Record<string, ValorEscritaLi>>;

/** One write route: the method and path it matches, and the one body it accepts. */
export interface RotaEscritaLi {
  readonly metodo: MetodoEscritaLi;
  /** Anchored at both ends; an id is a canonical positive decimal, never a slash after it. */
  readonly caminho: RegExp;
  /** The one body it accepts; `null`: the route takes no body at all. */
  readonly corpo: z.ZodType<CorpoEscritaLi> | null;
  /**
   * Whether an answer of this route may repeat what we sent (a description, a
   * photo URL with its access token): then its text never reaches the observer,
   * whatever the status (`client.ts`).
   */
  readonly retemResposta: boolean;
}

/**
 * `corpo` as `schema` outputs it, or `LiConfigError('corpo')` naming `operacao`;
 * the value is never echoed. The ONE body check: the request core runs it on
 * every body it sends, and the product body builders (`produtosEscrita.ts`) run
 * it on the body they return, so a built body is one its route sends.
 */
export function corpoConferidoLi(
  schema: z.ZodType<CorpoEscritaLi>,
  corpo: unknown,
  operacao: string,
): CorpoEscritaLi {
  const lido = schema.safeParse(corpo);
  if (!lido.success) throw new LiConfigError('corpo', { operacao, refCredencial: null });
  return lido.data;
}

/** `PUT /v1/pedido_envio/{envio id}`: exactly `{objeto}`, a sendable code. */
const ROTA_OBJETO_ENVIO: RotaEscritaLi = {
  metodo: 'PUT',
  caminho: /^\/v1\/pedido_envio\/[1-9][0-9]*$/,
  corpo: z.object({ objeto: z.string().regex(OBJETO_ENVIO_VALIDO) }).strict(),
  retemResposta: false,
};

/** `PUT /v1/situacao/pedido/{numero}`: exactly `{codigo}`, one of the three. */
const ROTA_SITUACAO_PEDIDO: RotaEscritaLi = {
  metodo: 'PUT',
  caminho: /^\/v1\/situacao\/pedido\/[1-9][0-9]*$/,
  corpo: z.object({ codigo: z.enum(CODIGOS_SITUACAO_ESCRITA_LI) }).strict(),
  retemResposta: false,
};

/**
 * `PUT /v1/produto_estoque/{produto id}`: exactly the four leaves, the three
 * fixed ones ({@link ESTOQUE_FIXO_ESCRITA_LI}) as literals and a sendable
 * quantity ({@link quantidadeDeEstoqueValidaLi}). The path id is the PRODUTO's
 * id, the public document's path key; no trailing slash. A GET at this exact
 * path form was captured answering 200 (the owner's read-only stock captures);
 * the PUT itself stays unproven until the first canary write.
 */
const ROTA_ESTOQUE_PRODUTO: RotaEscritaLi = {
  metodo: 'PUT',
  caminho: /^\/v1\/produto_estoque\/[1-9][0-9]*$/,
  corpo: z
    .object({
      gerenciado: z.literal(ESTOQUE_FIXO_ESCRITA_LI.gerenciado),
      quantidade: QUANTIDADE_ESTOQUE_ESCRITA,
      situacao_em_estoque: z.literal(ESTOQUE_FIXO_ESCRITA_LI.situacao_em_estoque),
      situacao_sem_estoque: z.literal(ESTOQUE_FIXO_ESCRITA_LI.situacao_sem_estoque),
    })
    .strict(),
  retemResposta: false,
};

/**
 * A price write that echoes the store's custo: exactly the four leaves, in the
 * order the public document's example writes them (the order sent).
 */
const CORPO_PRECO_COM_CUSTO = z
  .object({
    cheio: PRECO_ESCRITA,
    custo: CUSTO_ECO_ESCRITA,
    promocional: PROMOCIONAL_ESCRITA,
    sob_consulta: z.boolean(),
  })
  .strict();

/** A price write whose custo the store holds as `null` (or unreadable): the key is OMITTED. */
const CORPO_PRECO_SEM_CUSTO = z
  .object({
    cheio: PRECO_ESCRITA,
    promocional: PROMOCIONAL_ESCRITA,
    sob_consulta: z.boolean(),
  })
  .strict();

/**
 * Two strict objects, never one with an optional `custo`: the key is either a
 * sendable number or absent, never `null`, and `sob_consulta` is always there
 * (every price write is a FULL one).
 */
const CORPO_PRECO_PRODUTO = z.union([CORPO_PRECO_COM_CUSTO, CORPO_PRECO_SEM_CUSTO]);

/** A price write's body, as the price route accepts and serialises it. */
export type CorpoPrecoProdutoLi = z.infer<typeof CORPO_PRECO_PRODUTO>;

/**
 * Whether `valor` is a body the price route sends: one of the two strict shapes
 * above. Read through the route's own schema, so a caller's diff and the route
 * never disagree.
 */
export function corpoPrecoProdutoValidoLi(valor: unknown): valor is CorpoPrecoProdutoLi {
  return CORPO_PRECO_PRODUTO.safeParse(valor).success;
}

/**
 * `PUT /v1/produto_preco/{produto id}`: a FULL price body (`cheio`,
 * `promocional`, `sob_consulta`, and `custo` when the store holds one), each
 * leaf strict. The path id is the PRODUTO's id, the public document's path key;
 * no trailing slash. Unproven until the first canary write: the path form,
 * whether the store reads the body as full or partial, whether it keeps cents
 * on `promocional` (the document types that leaf as an integer), and which
 * clear it accepts (`precoEscrita.ts`).
 */
const ROTA_PRECO_PRODUTO: RotaEscritaLi = {
  metodo: 'PUT',
  caminho: /^\/v1\/produto_preco\/[1-9][0-9]*$/,
  corpo: CORPO_PRECO_PRODUTO,
  retemResposta: false,
};

/* -------------------------------------------------------------------------- */
/*            The product and its photos (master-plan step 11)                */
/* -------------------------------------------------------------------------- */

/** A product's weight in kilograms, as we send it: a JSON number, not negative. */
const PESO_KG_ESCRITA = z.number().min(0);

/** A whole number of a product write (a size in centimetres, a photo's position), not negative. */
const INTEIRO_PRODUTO_ESCRITA = z.number().int().min(0);

/** A text a product write sends: never empty. */
const TEXTO_ESCRITA = z.string().min(1);

/*
 * The resource URIs a product write sends, each in ONE form: the `/api` prefix,
 * canonical ids, no trailing slash, no query. They are built from ids
 * (`produtosEscrita.ts`), never copied from an answer, which spells them in
 * several ways. A grade is PLURAL on a parent (`grades`) and SINGULAR inside a
 * variation's option URI, as in the public document.
 */
const URI_PRODUTO = z.string().regex(/^\/api\/v1\/produto\/[1-9][0-9]*$/);
const URI_CATEGORIA = z.string().regex(/^\/api\/v1\/categoria\/[1-9][0-9]*$/);
const URI_MARCA = z.string().regex(/^\/api\/v1\/marca\/[1-9][0-9]*$/);
const URI_GRADE = z.string().regex(/^\/api\/v1\/grades\/[1-9][0-9]*$/);
const URI_OPCAO = z.string().regex(/^\/api\/v1\/grade\/[1-9][0-9]*\/variacao\/[1-9][0-9]*$/);

/** A size of a NEW product: at least one centimetre. */
const MEDIDA_NOVA = INTEIRO_PRODUTO_ESCRITA.min(1);

/** What a created parent and a created child share. `ativo: false`: everything is created hidden. */
const CAMPOS_PRODUTO_NOVO = {
  sku: TEXTO_ESCRITA,
  nome: TEXTO_ESCRITA,
  apelido: TEXTO_ESCRITA,
  mpn: z.null(),
  ncm: z.null(),
  ativo: z.literal(false),
  removido: z.literal(false),
  peso: PESO_KG_ESCRITA.positive(),
  altura: MEDIDA_NOVA,
  largura: MEDIDA_NOVA,
  profundidade: MEDIDA_NOVA,
  marca: URI_MARCA.nullable(),
};

/**
 * A new PARENT (`atributo`): its description, its grades and its categories, at
 * least one of each list.
 */
export const CORPO_PRODUTO_PAI_NOVO = z
  .object({
    ...CAMPOS_PRODUTO_NOVO,
    tipo: z.literal(TIPO_PRODUTO_LI.atributo),
    descricao_completa: z.string(),
    destaque: z.boolean(),
    usado: z.boolean(),
    grades: z.array(URI_GRADE).min(1),
    categorias: z.array(URI_CATEGORIA).min(1),
  })
  .strict();

/**
 * A new CHILD (`atributo_opcao`): its parent and its options. It has no
 * description, `destaque` or `usado` of its own (the public document says none
 * is needed), and `categorias` is `null`: the family's are the parent's.
 */
export const CORPO_PRODUTO_FILHO_NOVO = z
  .object({
    ...CAMPOS_PRODUTO_NOVO,
    tipo: z.literal(TIPO_PRODUTO_LI.atributoOpcao),
    pai: URI_PRODUTO,
    variacoes: z.array(URI_OPCAO).min(1),
    categorias: z.null(),
  })
  .strict();

/** A size an edit sends back: what the store holds may be `0` or `null`. */
const MEDIDA_ECO = INTEIRO_PRODUTO_ESCRITA.nullable();

/**
 * What an edited parent and an edited child share. An edit is a FULL echo (the
 * public document: every field must be sent), so it must be able to send back
 * what a live product holds: an empty or `null` `apelido`, `mpn` or `ncm`, no
 * weight, a size of `0`. Looser than a create for that reason alone.
 *
 * Not everything, on purpose: `nome` is never empty (an edit sends the ERP's
 * name) and a child's `categorias` is always `null`, although a live variation
 * can hold an empty name or a category of its own. So this body is not a restore
 * snapshot: what the store held is recorded from the deciding read's own answer.
 *
 * `removido: false`: no edit can send a product to the trash. ⚠️ Sent over a
 * product that IS in the trash, it may restore it: editing only a product whose
 * fresh detail says `removido: false` is the caller's rule.
 *
 * `gtin` and `url_video_youtube` are a text, or the key is absent: never `null`
 * or `''`, which could blank a stored one.
 *
 * ⚠️ The route cannot see what the store holds. Never sending `null` or `[]`
 * over a stored value is the caller's rule.
 */
const CAMPOS_PRODUTO_ALTERADO = {
  sku: TEXTO_ESCRITA,
  nome: TEXTO_ESCRITA,
  apelido: z.string().nullable(),
  mpn: z.string().nullable(),
  ncm: z.string().nullable(),
  ativo: z.boolean(),
  removido: z.literal(false),
  peso: PESO_KG_ESCRITA.nullable(),
  altura: MEDIDA_ECO,
  largura: MEDIDA_ECO,
  profundidade: MEDIDA_ECO,
  marca: URI_MARCA.nullable(),
  gtin: TEXTO_ESCRITA.optional(),
  url_video_youtube: TEXTO_ESCRITA.optional(),
};

/** An edited PARENT. `grades` is never `[]`: an edit must not be able to empty a family's grades. */
export const CORPO_PRODUTO_PAI_ALTERADO = z
  .object({
    ...CAMPOS_PRODUTO_ALTERADO,
    tipo: z.literal(TIPO_PRODUTO_LI.atributo),
    descricao_completa: z.string().nullable(),
    destaque: z.boolean(),
    usado: z.boolean(),
    grades: z.array(URI_GRADE).min(1),
    categorias: z.array(URI_CATEGORIA),
  })
  .strict();

/** An edited CHILD: a description only when it has one, never an empty one. */
export const CORPO_PRODUTO_FILHO_ALTERADO = z
  .object({
    ...CAMPOS_PRODUTO_ALTERADO,
    tipo: z.literal(TIPO_PRODUTO_LI.atributoOpcao),
    pai: URI_PRODUTO,
    variacoes: z.array(URI_OPCAO).min(1),
    categorias: z.null(),
    descricao_completa: TEXTO_ESCRITA.optional(),
  })
  .strict();

/** `https`, then visible ASCII only. */
const URL_DE_IMAGEM_LI = /^https:\/\/[\x21-\x7E]+$/;

/**
 * Whether `url` may be a photo's address: the store downloads it, so it is
 * `https` and visible ASCII. The photo route checks its body by this same rule.
 */
export function urlDeImagemAceitaLi(url: string): boolean {
  return URL_DE_IMAGEM_LI.test(url);
}

/**
 * What every photo carries. The URL is {@link urlDeImagemAceitaLi}'s. The type
 * is the file's own, any bare lower-case `image/…`; whether the store takes it
 * is the store's answer.
 */
const CAMPOS_IMAGEM_NOVA = {
  imagem_url: z.string().regex(URL_DE_IMAGEM_LI),
  produto: URI_PRODUTO,
  mime: z.string().regex(/^image\/[a-z0-9][a-z0-9.+-]*$/),
};

/** The MAIN photo: position 0 and no other, as the public document requires. */
const CORPO_IMAGEM_PRINCIPAL = z
  .object({ ...CAMPOS_IMAGEM_NOVA, principal: z.literal(true), posicao: z.literal(0) })
  .strict();

/** Any other photo, at any position. */
const CORPO_IMAGEM_COMUM = z
  .object({ ...CAMPOS_IMAGEM_NOVA, principal: z.literal(false), posicao: INTEIRO_PRODUTO_ESCRITA })
  .strict();

/**
 * `POST /v1/produto`: create ONE product, a parent or a child, hidden. No price,
 * stock or image (each has its own write) and no `gtin` (only an edit takes one).
 * The path is the public document's key, with no trailing slash, and stays
 * unproven until the first canary write, as every write path here.
 */
const ROTA_CRIAR_PRODUTO: RotaEscritaLi = {
  metodo: 'POST',
  caminho: /^\/v1\/produto$/,
  corpo: z.union([CORPO_PRODUTO_PAI_NOVO, CORPO_PRODUTO_FILHO_NOVO]),
  retemResposta: true,
};

/**
 * `PUT /v1/produto/{produto id}`: edit, show or hide ONE product, as a full
 * echo. No trailing slash (the detail's `GET` keeps its own).
 */
const ROTA_ALTERAR_PRODUTO: RotaEscritaLi = {
  metodo: 'PUT',
  caminho: /^\/v1\/produto\/[1-9][0-9]*$/,
  corpo: z.union([CORPO_PRODUTO_PAI_ALTERADO, CORPO_PRODUTO_FILHO_ALTERADO]),
  retemResposta: true,
};

/** `POST /v1/produto_imagem`: add ONE photo to a product, by its URL. */
const ROTA_CRIAR_IMAGEM: RotaEscritaLi = {
  metodo: 'POST',
  caminho: /^\/v1\/produto_imagem$/,
  corpo: z.union([CORPO_IMAGEM_PRINCIPAL, CORPO_IMAGEM_COMUM]),
  retemResposta: true,
};

/**
 * `DELETE /v1/produto_imagem/{image id}`: remove ONE photo. No body at all. The
 * id is the one the product detail lists (`imagens[].id`), never `imagem_id`.
 */
const ROTA_APAGAR_IMAGEM: RotaEscritaLi = {
  metodo: 'DELETE',
  caminho: /^\/v1\/produto_imagem\/[1-9][0-9]*$/,
  corpo: null,
  retemResposta: true,
};

/** Every route a write of this package can reach. */
const ROTAS_ESCRITA_LI: readonly RotaEscritaLi[] = [
  ROTA_OBJETO_ENVIO,
  ROTA_SITUACAO_PEDIDO,
  ROTA_ESTOQUE_PRODUTO,
  ROTA_PRECO_PRODUTO,
  ROTA_CRIAR_PRODUTO,
  ROTA_ALTERAR_PRODUTO,
  ROTA_CRIAR_IMAGEM,
  ROTA_APAGAR_IMAGEM,
];

/**
 * The route `metodo` and `caminho` name TOGETHER, or `null` when they name none.
 * The request core always passes the verb; it defaults to `PUT`, the only verb
 * of the first routes.
 */
export function rotaDeEscritaLi(
  caminho: string,
  metodo: MetodoEscritaLi = 'PUT',
): RotaEscritaLi | null {
  return (
    ROTAS_ESCRITA_LI.find((rota) => rota.metodo === metodo && rota.caminho.test(caminho)) ?? null
  );
}
