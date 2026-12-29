/**
 * Body readers for the three step-11 listing-lifecycle POSTs — `publicar`,
 * `anuncio-status` and `reverificar-anuncio`.
 *
 * The discipline is `produtos/corpoImportacao.ts`'s, and this module REUSES it
 * rather than restating it: {@link LeituraCorpo}, `lerJsonDoCorpo` and
 * `corpoDeErro` all come from there, so the `SyntaxError`-only narrowing, the
 * one malformed-body sentence and the `{error, code?}` shape have exactly one
 * home. What is new here is the field rules of these three bodies.
 *
 * Next-free, clock-free and IO-free for the same reason every module under
 * `anuncios/` is: the Cloud Functions bundle reaches this folder through the
 * link trigger. A reader answers a VALUE or a pt-BR MESSAGE; turning a message
 * into a response is the route's job.
 *
 * ## ⚠️ Every id is checked BEFORE it can reach `.doc(id)`
 *
 * `.doc()` validates the resulting PATH, not the id, and it does so outside any
 * `try` the handler owns — so a separator-bearing value escapes as a 500 for
 * what is plainly a client error. Measured against a real `firebase-admin`
 * Firestore: `''` throws ("Path must be a non-empty string"), `'a/b'` throws
 * ("must point to a document"), and `'a/b/c'` does NOT throw — it resolves to a
 * document two levels below the collection we meant, which comes back as a
 * puzzling 404. {@link naoDocId} refuses all three with one condition, plus the
 * two relative-path names Firestore reserves.
 *
 * ## ⚠️ The selection cap REJECTS; it never truncates
 *
 * `definirStatusAnunciosShopee` raises a `ShopeeConfigError` above the cap and
 * `core/respond.ts` maps that class to a 500 — "server misconfig, not the
 * caller's fault" — which is the wrong answer for an operator who selected too
 * many rows. So the bound is enforced HERE, on the DEDUPED count, and answers
 * {@link CODIGO_SELECAO_EXCEDE_LIMITE} with the limit and what was asked. A
 * silently dropped tail under a green summary is the failure this whole area
 * exists to prevent.
 */
import {
  SHOPEE_ITEM_STATUS_WRITABLE,
  SHOPEE_UNLIST_MAX_ITEMS,
  type ShopeeItemStatusWritable,
} from '@delfrance/integrations-shopee';
import { ACAO_STATUS_ANUNCIO, naoDocId, type AcaoStatusAnuncio } from '@delfrance/schemas';

import { MSG_BODY_INVALIDO, type LeituraCorpo } from '../produtos/corpoImportacao';

/**
 * Is this request-body value unusable as a Firestore **document id**? The
 * mechanism is spelled out in the module docblock: `.doc()` validates the PATH
 * and does it outside our `try`, so a separator either throws a 500 or silently
 * addresses a document the caller had no business naming.
 *
 * Re-exported from `@delfrance/schemas` — the predicate's one home since the
 * produto's Shopee tab and `lerTabelaMedidasDoProduto` started resolving the
 * size-chart ref through `lerRefTabelaDeMedidas`, which needs it too. Every
 * reader in this folder keeps importing it from here.
 */
export { naoDocId };

/* -------------------------------------------------------------------------- */
/*  Codes and messages                                                         */
/* -------------------------------------------------------------------------- */

/** `acao` is neither `pausar` nor `reativar`. */
export const CODIGO_ACAO_INVALIDA = 'SHOPEE_ACAO_INVALIDA';

/** `produtoIds` is empty, holds an unusable id, or disagrees with `linkDocId`. */
export const CODIGO_SELECAO_INVALIDA = 'SHOPEE_SELECAO_INVALIDA';

/** More distinct produtos than `unlist_item`'s own `item_list` bound. */
export const CODIGO_SELECAO_EXCEDE_LIMITE = 'SHOPEE_SELECAO_EXCEDE_LIMITE';

/**
 * The one sentence an unusable document id gets, per field.
 *
 * ⚠️ ONE spelling: {@link MSG_PRODUTO_ID_INVALIDO} is built FROM it rather than
 * written beside it, so the constant a route test asserts and the sentence a
 * caller actually receives cannot drift apart.
 */
function msgIdInvalido(nome: string): string {
  return `${nome} deve ser um id de documento (sem "/" nem "..").`;
}

/** The sentence a bad `produtoId` gets. Asserted by a test, so it is a constant. */
export const MSG_PRODUTO_ID_INVALIDO = msgIdInvalido('produtoId');

/** The sentence a `status` outside the two writable values gets. */
export const MSG_STATUS_PUBLICACAO = `status aceita apenas ${SHOPEE_ITEM_STATUS_WRITABLE.normal} e ${SHOPEE_ITEM_STATUS_WRITABLE.unlist}.`;

/** The sentence a `categoryId` that is not a wire id gets. */
export const MSG_CATEGORY_ID_INVALIDO = 'categoryId deve ser um inteiro positivo.';

/** The sentence an empty or malformed `produtoIds` gets. */
export const MSG_SELECAO_INVALIDA = 'Selecione ao menos 1 produto (ids de documento válidos).';

/** The sentence a `linkDocId` arriving with a wider selection gets. */
export const MSG_LINK_EXIGE_UM_PRODUTO = 'linkDocId exige exatamente 1 produto.';

/** The sentence an unknown `acao` gets. */
export const MSG_ACAO_INVALIDA = `acao deve ser "${ACAO_STATUS_ANUNCIO.pausar}" ou "${ACAO_STATUS_ANUNCIO.reativar}".`;

/** The sentence a `recriar` that is not a JSON boolean gets (step 19, R-a). */
export const MSG_RECRIAR_INVALIDO = 'recriar deve ser true ou false.';

/** The sentence a `converterEmKit` that is not a JSON boolean gets (step 19, R-a). */
export const MSG_CONVERTER_INVALIDO = 'converterEmKit deve ser true ou false.';

/**
 * The sentence a `confirmarSegundoAnuncio` that is not a JSON boolean gets
 * (#1911, D15).
 */
export const MSG_CONFIRMAR_SEGUNDO_ANUNCIO_INVALIDO =
  'confirmarSegundoAnuncio deve ser true ou false.';

/**
 * The sentence a `confirmarCriacaoIncerta` that is not a JSON boolean gets
 * (#1911, D5).
 */
export const MSG_CONFIRMAR_CRIACAO_INCERTA_INVALIDO =
  'confirmarCriacaoIncerta deve ser true ou false.';

/**
 * The sentence a `criacaoIncertaAdota` that is not a list of Shopee item ids
 * gets (#1911 batch-B review, Lucas §I1) — `null` included: see
 * {@link lerCriacaoIncertaAdota}.
 */
export const MSG_CRIACAO_INCERTA_ADOTA_INVALIDO =
  'criacaoIncertaAdota deve ser uma lista de ids de anúncio da Shopee (inteiros positivos; ' +
  '[] = criar um anúncio novo).';

/** `criacaoIncertaAdota` without the attestation it qualifies (#1911 batch-B review, §I1). */
export const MSG_CRIACAO_INCERTA_ADOTA_SEM_ATESTACAO =
  'criacaoIncertaAdota só vale junto com confirmarCriacaoIncerta: true.';

/** A `criarKitNativo` that is not a JSON boolean (#1912). */
export const MSG_CRIAR_KIT_NATIVO_INVALIDO = 'criarKitNativo deve ser true ou false.';

/** A `confirmarRecriarVariacoes` that is not a signature this route ever answered. */
export const MSG_CONFIRMAR_RECRIAR_INVALIDO =
  'confirmarRecriarVariacoes deve ser a assinatura do resumo de variações, como a rota a respondeu.';

/** A `baixarPreco` that is not a JSON boolean. */
export const MSG_BAIXAR_PRECO_INVALIDO = 'baixarPreco deve ser true ou false.';

/**
 * `criarKitNativo` beside anything that names or picks another arm (#1912): the
 * intent is a native kit's FIRST create, which is always unnamed.
 */
export const MSG_CRIAR_KIT_NATIVO_COM_OUTRA_ACAO =
  'criarKitNativo não vai junto com linkDocId, recriar ou converterEmKit — a primeira publicação ' +
  'de um kit nativo não nomeia vínculo.';

/** Both kit actions in one request (step 19, R-a): one action per publish. */
export const MSG_OPCOES_DE_KIT_EXCLUSIVAS =
  'recriar e converterEmKit não podem ir juntos — uma ação de kit por pedido.';

/**
 * `recriar` with no `linkDocId` (step 19, S1F-02): a recriar always NAMES the kit
 * it replaces, so re-running it is literally the same request.
 */
export const MSG_RECRIAR_SEM_LINK =
  'recriar exige linkDocId — informe o vínculo do kit nativo que será recriado.';

/**
 * `criacaoIncertaAdota` with no `linkDocId` (#1911 batch-B review, §I1 round 3):
 * the expectation qualifies the attestation of ONE draft's uncertain create, so
 * it names that draft — the same "name your target" rule as
 * {@link MSG_RECRIAR_SEM_LINK}.
 */
export const MSG_CRIACAO_INCERTA_ADOTA_SEM_LINK =
  'criacaoIncertaAdota exige linkDocId — a confirmação da criação incerta vale para o ' +
  'rascunho que ela atesta: informe o vínculo desse rascunho.';

/* -------------------------------------------------------------------------- */
/*  Primitive readers                                                          */
/* -------------------------------------------------------------------------- */

function ok<T>(valor: T): LeituraCorpo<T> {
  return { ok: true, valor };
}

function erro<T>(mensagem: string, codigo?: string): LeituraCorpo<T> {
  return codigo === undefined
    ? { ok: false, erro: mensagem }
    : { ok: false, erro: mensagem, codigo };
}

/** The body as a plain record, or the one malformed-body message. */
function objeto(body: unknown): LeituraCorpo<Record<string, unknown>> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return erro(MSG_BODY_INVALIDO);
  }
  return ok(body as Record<string, unknown>);
}

/** A REQUIRED document id. */
function lerId(src: Record<string, unknown>, nome: string): LeituraCorpo<string> {
  const bruto = src[nome];
  if (bruto === undefined || bruto === null) return erro(`${nome} é obrigatório.`);
  if (naoDocId(bruto)) return erro(msgIdInvalido(nome));
  return ok(bruto as string);
}

/**
 * An OPTIONAL document id: absent or `null` ⇒ `null`, anything else must be
 * usable. An explicit `null` is "no narrowing", which is what a form sends for
 * a field the operator left alone.
 */
function lerIdOpcional(src: Record<string, unknown>, nome: string): LeituraCorpo<string | null> {
  const bruto = src[nome];
  if (bruto === undefined || bruto === null) return ok(null);
  if (naoDocId(bruto)) return erro(msgIdInvalido(nome));
  return ok(bruto as string);
}

/* -------------------------------------------------------------------------- */
/*  `POST /publicar`                                                           */
/* -------------------------------------------------------------------------- */

/**
 * `{ integracaoId, produtoId, linkDocId?, status?, categoryId?, principal?,
 * recriar?, converterEmKit?, criarKitNativo?, confirmarSegundoAnuncio?,
 * confirmarCriacaoIncerta?, criacaoIncertaAdota?, confirmarRecriarVariacoes?,
 * baixarPreco? }`.
 */
export interface CorpoPublicar {
  readonly integracaoId: string;
  readonly produtoId: string;
  /** Narrows to ONE `prodshopee` document; another conta's resolves to a 404. */
  readonly linkDocId: string | null;
  /** What the operator asked for. Absent ⇒ `NORMAL`. */
  readonly status: ShopeeItemStatusWritable;
  /**
   * The operator's explicit category choice (C36). Used **only** when the
   * resolved link has no `category_id` — it never overrides a stored value.
   */
  readonly categoryId: number | null;
  /**
   * Step 19 (L1): the native kit's MAIN component — an ERP component produto
   * id, under the document-id rules. Absent or `null` ⇒ `null`.
   */
  readonly principal: string | null;
  /** Step 19 (L4(4)): recreate the native kit `linkDocId` names. Absent/`null` ⇒ `false`. */
  readonly recriar: boolean;
  /** Step 19 (L8): convert the ordinary listing into a native kit. Absent/`null` ⇒ `false`. */
  readonly converterEmKit: boolean;
  /**
   * #1912: the operator asked for a native kit's FIRST create (the web's
   * «Publicar como kit nativo»). The publish refuses 409
   * `SHOPEE_KIT_CRIACAO_VINCULOS_MUDARAM` with nothing sent when the dispatcher
   * would pick any other arm — so a click can never republish an ordinary
   * listing that appeared meanwhile. Absent/`null` ⇒ `false` (the CLI's).
   */
  readonly criarKitNativo: boolean;
  /**
   * #1911 (D15): the operator confirmed that publishing this DRAFT may create a
   * SECOND listing of the produto on the conta. Absent/`null` ⇒ `false`.
   * Re-checked by the draft's reservation, where the duplicate actually
   * happens — it never overrides a sibling that is being published, and a
   * publish that is not a draft's first create never reads it.
   */
  readonly confirmarSegundoAnuncio: boolean;
  /**
   * #1911 (D5): the operator attested in Seller Centre that the earlier,
   * UNCERTAIN create of this DRAFT made nothing to import. Absent/`null` ⇒
   * `false`. Honoured by the draft's look-up for exactly two verdicts —
   * `criacao-incerta-sem-sku` and `criacao-incerta-ja-vinculada` (K1-11) — and
   * ignored everywhere else: it never skips the look-up of a produto that has a
   * SKU, and a publish that is not a draft's first create never reads it.
   */
  readonly confirmarCriacaoIncerta: boolean;
  /**
   * #1911 batch-B review (Lucas §I1): what the attestation EXPECTS the publish
   * to do — `[L]` = adopt the unlinked listing `L` the refusal showed, `[]` = a
   * deliberate create. `null` ⇔ ABSENT, which keeps the bare attestation's
   * meaning (the CLI's). Valid only beside `confirmarCriacaoIncerta: true` AND a
   * `linkDocId` (the draft it attests — round 3: a body without one would mint
   * a fresh draft the reservation then refuses). ENSURE (`criacaoIncerta.ts`) honours an attested verdict only when its
   * FRESH scan does exactly this; anything else refuses with nothing sent.
   */
  readonly criacaoIncertaAdota: readonly number[] | null;
  /**
   * The `assinatura` of the re-creation summary the operator confirmed
   * (`recriarVariacoes.ts`); `null` = none, so a publish that would replace the
   * listing's variations answers 409 with the summary instead.
   */
  readonly confirmarRecriarVariacoes: string | null;
  /** "Permitir baixar preços", for that re-creation alone. Absent/`null` ⇒ `false`. */
  readonly baixarPreco: boolean;
}

/**
 * `status` — the two values `add_item` accepts, defaulting to `NORMAL`.
 *
 * ⚠️ No case fold: `'normal'` is not `'NORMAL'` on this wire, and lowercasing
 * here would send a value Shopee refuses while the operator was told the
 * request was fine (`lerStatuses`'s own rule, one folder over).
 */
function lerStatusPublicacao(src: Record<string, unknown>): LeituraCorpo<ShopeeItemStatusWritable> {
  const bruto = src['status'];
  if (bruto === undefined || bruto === null) return ok(SHOPEE_ITEM_STATUS_WRITABLE.normal);
  if (
    bruto !== SHOPEE_ITEM_STATUS_WRITABLE.normal &&
    bruto !== SHOPEE_ITEM_STATUS_WRITABLE.unlist
  ) {
    return erro(MSG_STATUS_PUBLICACAO);
  }
  return ok(bruto);
}

/**
 * `categoryId` — absent or `null` ⇒ `null`, else a positive safe integer.
 *
 * ⚠️ A numeric STRING is REFUSED, never coerced, for the reason
 * `corpoImportacao.ts` records about `itemId`: a stringified Shopee id matches
 * nothing on the wire or in the category index, and coercion is the defect
 * rather than the convenience. Whether the id is a LEAF is not this reader's
 * question — `ehFolha` answers that inside the publisher, against the index.
 */
function lerCategoryId(src: Record<string, unknown>): LeituraCorpo<number | null> {
  const bruto = src['categoryId'];
  if (bruto === undefined || bruto === null) return ok(null);
  if (typeof bruto !== 'number' || !Number.isSafeInteger(bruto) || bruto <= 0) {
    return erro(MSG_CATEGORY_ID_INVALIDO);
  }
  return ok(bruto);
}

/**
 * An OPTIONAL flag (step 19): absent or `null` ⇒ `false`, else a JSON boolean.
 *
 * ⚠️ The STRING `'true'` is refused, never coerced — the `categoryId` rule: a
 * form that serialises its checkbox as text is a client defect, and coercion
 * would also accept `'false'` as truthy in the one place a `Boolean(…)` slips in.
 */
function lerFlag(src: Record<string, unknown>, nome: string, msg: string): LeituraCorpo<boolean> {
  const bruto = src[nome];
  if (bruto === undefined || bruto === null) return ok(false);
  if (typeof bruto !== 'boolean') return erro(msg);
  return ok(bruto);
}

/**
 * `criacaoIncertaAdota` (#1911 batch-B review, Lucas §I1) — ABSENT ⇒ `null`,
 * else an array (possibly empty) of positive safe integers, copied.
 *
 * ⚠️ An explicit `null` is REFUSED, never read as absent — the opposite of every
 * optional field above, on purpose: absent means "the bare attestation", the
 * one meaning WITHOUT the guard, so a client that serialised a forgotten
 * expectation as `null` would silently publish unguarded. The safe direction
 * is a 400 the client sees. A numeric STRING is refused like `categoryId`'s.
 * Nothing is deduped or sorted: the guard compares the list as sent, and only
 * `[]` or exactly one id can ever match (`criacaoIncerta.ts`).
 */
function lerCriacaoIncertaAdota(
  src: Record<string, unknown>,
): LeituraCorpo<readonly number[] | null> {
  const bruto = src['criacaoIncertaAdota'];
  // JSON has no `undefined`: this is the ABSENT key.
  if (bruto === undefined) return ok(null);
  if (
    !Array.isArray(bruto) ||
    bruto.some((id) => typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
  ) {
    return erro(MSG_CRIACAO_INCERTA_ADOTA_INVALIDO);
  }
  return ok([...(bruto as number[])]);
}

/** The signature is a sha256 in hex: anything else confirms nothing we ever showed. */
const ASSINATURA_DE_RECRIACAO = /^[0-9a-f]{64}$/;

function lerAssinaturaDeRecriacao(src: Record<string, unknown>): LeituraCorpo<string | null> {
  const bruto = src['confirmarRecriarVariacoes'];
  if (bruto === undefined || bruto === null) return ok(null);
  return typeof bruto === 'string' && ASSINATURA_DE_RECRIACAO.test(bruto)
    ? ok(bruto)
    : erro(MSG_CONFIRMAR_RECRIAR_INVALIDO);
}

export function lerCorpoPublicar(body: unknown): LeituraCorpo<CorpoPublicar> {
  const src = objeto(body);
  if (!src.ok) return src;

  const integracaoId = lerId(src.valor, 'integracaoId');
  if (!integracaoId.ok) return integracaoId;
  const produtoId = lerId(src.valor, 'produtoId');
  if (!produtoId.ok) return produtoId;
  const linkDocId = lerIdOpcional(src.valor, 'linkDocId');
  if (!linkDocId.ok) return linkDocId;
  const status = lerStatusPublicacao(src.valor);
  if (!status.ok) return status;
  const categoryId = lerCategoryId(src.valor);
  if (!categoryId.ok) return categoryId;
  const principal = lerIdOpcional(src.valor, 'principal');
  if (!principal.ok) return principal;
  const recriar = lerFlag(src.valor, 'recriar', MSG_RECRIAR_INVALIDO);
  if (!recriar.ok) return recriar;
  const converterEmKit = lerFlag(src.valor, 'converterEmKit', MSG_CONVERTER_INVALIDO);
  if (!converterEmKit.ok) return converterEmKit;
  const criarKitNativo = lerFlag(src.valor, 'criarKitNativo', MSG_CRIAR_KIT_NATIVO_INVALIDO);
  if (!criarKitNativo.ok) return criarKitNativo;
  const confirmarSegundoAnuncio = lerFlag(
    src.valor,
    'confirmarSegundoAnuncio',
    MSG_CONFIRMAR_SEGUNDO_ANUNCIO_INVALIDO,
  );
  if (!confirmarSegundoAnuncio.ok) return confirmarSegundoAnuncio;
  const confirmarCriacaoIncerta = lerFlag(
    src.valor,
    'confirmarCriacaoIncerta',
    MSG_CONFIRMAR_CRIACAO_INCERTA_INVALIDO,
  );
  if (!confirmarCriacaoIncerta.ok) return confirmarCriacaoIncerta;
  const criacaoIncertaAdota = lerCriacaoIncertaAdota(src.valor);
  if (!criacaoIncertaAdota.ok) return criacaoIncertaAdota;
  const confirmarRecriarVariacoes = lerAssinaturaDeRecriacao(src.valor);
  if (!confirmarRecriarVariacoes.ok) return confirmarRecriarVariacoes;
  const baixarPreco = lerFlag(src.valor, 'baixarPreco', MSG_BAIXAR_PRECO_INVALIDO);
  if (!baixarPreco.ok) return baixarPreco;
  // The expectation QUALIFIES an attestation (§I1): alone it would mean nothing
  // the server checks, so it is refused rather than ignored.
  if (criacaoIncertaAdota.valor !== null && !confirmarCriacaoIncerta.valor) {
    return erro(MSG_CRIACAO_INCERTA_ADOTA_SEM_ATESTACAO);
  }
  // ONE kit action per request (R-a): the dispatcher cannot pick between them.
  if (recriar.valor && converterEmKit.valor) return erro(MSG_OPCOES_DE_KIT_EXCLUSIVAS);
  // A recriar always NAMES its target (S1F-02): every re-run is the same request.
  if (recriar.valor && linkDocId.valor === null) return erro(MSG_RECRIAR_SEM_LINK);
  // A FIRST kit create is unnamed by definition (#1912).
  if (criarKitNativo.valor && (linkDocId.valor !== null || recriar.valor || converterEmKit.valor)) {
    return erro(MSG_CRIAR_KIT_NATIVO_COM_OUTRA_ACAO);
  }
  // So does an attestation's expectation (§I1, round 3). Without `linkDocId`
  // the publisher MINTS a fresh draft for a produto with no link (K1-5); a
  // fresh draft never reads `incerta`, so the reservation refuses the
  // expectation AFTER that draft was written, and it stays behind. Refused
  // here instead, before anything is read or written. Absent and `null` read
  // alike: `lerIdOpcional` folds both into "no link named".
  if (criacaoIncertaAdota.valor !== null && linkDocId.valor === null) {
    return erro(MSG_CRIACAO_INCERTA_ADOTA_SEM_LINK);
  }

  return ok({
    integracaoId: integracaoId.valor,
    produtoId: produtoId.valor,
    linkDocId: linkDocId.valor,
    status: status.valor,
    categoryId: categoryId.valor,
    principal: principal.valor,
    recriar: recriar.valor,
    converterEmKit: converterEmKit.valor,
    criarKitNativo: criarKitNativo.valor,
    confirmarSegundoAnuncio: confirmarSegundoAnuncio.valor,
    confirmarCriacaoIncerta: confirmarCriacaoIncerta.valor,
    criacaoIncertaAdota: criacaoIncertaAdota.valor,
    confirmarRecriarVariacoes: confirmarRecriarVariacoes.valor,
    baixarPreco: baixarPreco.valor,
  });
}

/* -------------------------------------------------------------------------- */
/*  `POST /anuncio-status`                                                     */
/* -------------------------------------------------------------------------- */

/** `{ integracaoId, produtoIds, acao, linkDocId? }`. */
export interface CorpoAnuncioStatus {
  readonly integracaoId: string;
  /** DEDUPED, request order kept — the orchestrator's `solicitados`. */
  readonly produtoIds: readonly string[];
  readonly acao: AcaoStatusAnuncio;
  readonly linkDocId: string | null;
}

/**
 * {@link LeituraCorpo} widened by the two NUMBERS the oversize refusal carries.
 *
 * They ride the refusal because the operator needs both the bound and what was
 * counted — the count is the DEDUPED one, so "I selected 51 rows" and "the
 * request says 50" is a difference the body has to be able to explain. Every
 * other arm is an ordinary {@link LeituraCorpo} and is assignable as-is.
 */
export type LeituraCorpoAnuncioStatus =
  | { readonly ok: true; readonly valor: CorpoAnuncioStatus }
  | {
      readonly ok: false;
      readonly erro: string;
      readonly codigo?: string;
      readonly limite?: number;
      readonly solicitados?: number;
    };

const ACOES = new Set<string>(Object.values(ACAO_STATUS_ANUNCIO));

export function lerCorpoAnuncioStatus(body: unknown): LeituraCorpoAnuncioStatus {
  const src = objeto(body);
  if (!src.ok) return src;

  const integracaoId = lerId(src.valor, 'integracaoId');
  if (!integracaoId.ok) return integracaoId;

  const acaoBruta = src.valor['acao'];
  if (typeof acaoBruta !== 'string' || !ACOES.has(acaoBruta)) {
    return { ok: false, erro: MSG_ACAO_INVALIDA, codigo: CODIGO_ACAO_INVALIDA };
  }
  const acao = acaoBruta as AcaoStatusAnuncio;

  const brutos = src.valor['produtoIds'];
  if (!Array.isArray(brutos) || brutos.length === 0 || brutos.some((id) => naoDocId(id))) {
    return { ok: false, erro: MSG_SELECAO_INVALIDA, codigo: CODIGO_SELECAO_INVALIDA };
  }

  // DEDUPED, request order KEPT: the per-listing result rows come back in this
  // order, and the orchestrator's `solicitados` counts exactly this list.
  const vistos = new Set<string>();
  const produtoIds: string[] = [];
  for (const id of brutos as string[]) {
    if (vistos.has(id)) continue;
    vistos.add(id);
    produtoIds.push(id);
  }

  // ⚠️ REJECT, never truncate, and on the DEDUPED count — see the module
  // docblock. 51 ids of which 50 are distinct is a request this ACCEPTS.
  if (produtoIds.length > SHOPEE_UNLIST_MAX_ITEMS) {
    return {
      ok: false,
      erro: `Selecione no máximo ${String(SHOPEE_UNLIST_MAX_ITEMS)} produtos.`,
      codigo: CODIGO_SELECAO_EXCEDE_LIMITE,
      limite: SHOPEE_UNLIST_MAX_ITEMS,
      solicitados: produtoIds.length,
    };
  }

  const linkDocId = lerIdOpcional(src.valor, 'linkDocId');
  if (!linkDocId.ok) return linkDocId;
  // A single-listing run addresses ONE produto by construction: the link doc
  // lives under exactly one anchor, so a wider selection would silently mean
  // something other than what was asked.
  if (linkDocId.valor !== null && produtoIds.length !== 1) {
    return { ok: false, erro: MSG_LINK_EXIGE_UM_PRODUTO, codigo: CODIGO_SELECAO_INVALIDA };
  }

  return {
    ok: true,
    valor: { integracaoId: integracaoId.valor, produtoIds, acao, linkDocId: linkDocId.valor },
  };
}

/**
 * The 400 body of `anuncio-status`, built ON `corpoDeErro`'s two arms (never
 * beside them) and widened by the two numbers the oversize arm carries.
 */
export function corpoDeErroAnuncioStatus(leitura: {
  readonly erro: string;
  readonly codigo?: string;
  readonly limite?: number;
  readonly solicitados?: number;
}): { error: string; code?: string; limite?: number; solicitados?: number } {
  const base =
    leitura.codigo === undefined
      ? { error: leitura.erro }
      : { error: leitura.erro, code: leitura.codigo };
  return leitura.limite === undefined || leitura.solicitados === undefined
    ? base
    : { ...base, limite: leitura.limite, solicitados: leitura.solicitados };
}

/* -------------------------------------------------------------------------- */
/*  `POST /reverificar-anuncio`                                                */
/* -------------------------------------------------------------------------- */

/** `{ integracaoId, produtoId, linkDocId? }`. */
export interface CorpoReverificar {
  readonly integracaoId: string;
  readonly produtoId: string;
  readonly linkDocId: string | null;
}

export function lerCorpoReverificar(body: unknown): LeituraCorpo<CorpoReverificar> {
  const src = objeto(body);
  if (!src.ok) return src;

  const integracaoId = lerId(src.valor, 'integracaoId');
  if (!integracaoId.ok) return integracaoId;
  const produtoId = lerId(src.valor, 'produtoId');
  if (!produtoId.ok) return produtoId;
  const linkDocId = lerIdOpcional(src.valor, 'linkDocId');
  if (!linkDocId.ok) return linkDocId;

  return ok({
    integracaoId: integracaoId.valor,
    produtoId: produtoId.valor,
    linkDocId: linkDocId.valor,
  });
}
