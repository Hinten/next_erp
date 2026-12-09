/**
 * The pure rules of the Amazon listing link screens (step 9): the produto
 * suggestions for a SKU, the order lines a link is offered on, the link docs the
 * produto's Amazon tab lists, the unlink's parent-pointer check, and the copy of
 * a link that was made. A link that FAILED is `erros.ts`'s
 * (`desfechoDaFalhaDoVinculoAmazon`).
 *
 * No React, no Firestore I/O, no clock.
 */
import {
  ESTOQUE_VINCULO_AMAZON,
  REIMPORTACAO_VINCULO_AMAZON,
  RESULTADO_VINCULO_AMAZON,
  contaDoLinkAmazon,
  ehFamiliaDeUm,
  ponteiroPaiDoVinculoAmazon,
  vinculoAmazonConta,
  type EstoqueVinculoAmazon,
  type ProdutoDeFamilia,
  type ReimportacaoVinculoAmazon,
  type RespostaVinculoAmazon,
  type ResultadoVinculoAmazon,
} from '@delfrance/schemas';

/* -------------------------------------------------------------------------- */
/*                                the suggestions                             */
/* -------------------------------------------------------------------------- */

/** The `limit` of the one suggestion query (`produtos` where `sku` equals the exact SKU). */
export const LIMITE_SUGESTOES_VINCULO_AMAZON = 10;

/**
 * The suggestion rows with each family of one shown ONCE, as its root: a legacy
 * sole member carries its parent's SKU verbatim, so the query answers both, and
 * the backend links the same unit for either. Order kept.
 *
 * A row is dropped only when a root IN the list names it as its sole member AND
 * the row names that root back: `filhoUnicoId` can go stale, `paiId` cannot. So
 * two variations of one parent both stay, and so does a member whose root is not
 * in the list.
 */
export function sugestoesDeProdutoAmazon<T extends ProdutoDeFamilia>(rows: readonly T[]): T[] {
  const raizDoMembro = new Map<string, string>();
  for (const row of rows) {
    if (ehFamiliaDeUm(row) && row.filhoUnicoId != null) raizDoMembro.set(row.filhoUnicoId, row.id);
  }
  return rows.filter((row) => row.paiId == null || raizDoMembro.get(row.id) !== row.paiId);
}

/* -------------------------------------------------------------------------- */
/*                         the order lines with no produto                    */
/* -------------------------------------------------------------------------- */

/**
 * What the predicate reads of a FLATTENED pedido line (the form's `FlatItem`:
 * `flattenItens` already resolved `produtoUid` from the stored map's key).
 */
export interface LinhaPedidoVinculoAmazon {
  readonly produtoUid?: string | null;
  readonly mktplaceId?: string | null;
  readonly sku?: string | null;
}

/** An order line a link can be asked for: its `orderItemId` and its SKU, as stored. */
export interface LinhaSemProdutoAmazon {
  readonly mktplaceId: string;
  readonly sku: string;
}

/**
 * The line, when it has no produto and carries both an `mktplaceId` and a SKU;
 * else `null`. Nothing is trimmed: a SKU of one space is a SKU to the route. It
 * says nothing of the CHANNEL, which the caller knows (the pedido's integração,
 * or the incidente's id).
 */
export function linhaSemProdutoAmazon(
  linha: LinhaPedidoVinculoAmazon,
): LinhaSemProdutoAmazon | null {
  const { produtoUid, mktplaceId, sku } = linha;
  if (produtoUid) return null;
  return mktplaceId && sku ? { mktplaceId, sku } : null;
}

/** Every line of {@link linhaSemProdutoAmazon}, in order. */
export function linhasSemProdutoAmazon(
  linhas: readonly LinhaPedidoVinculoAmazon[],
): LinhaSemProdutoAmazon[] {
  return linhas.map(linhaSemProdutoAmazon).filter((linha) => linha !== null);
}

/* -------------------------------------------------------------------------- */
/*                         the produto's links, and the unlink                */
/* -------------------------------------------------------------------------- */

/** One link doc, by its path: `produtos/<produtoId>/prodAmazon/<linkId>`. */
export interface AlvoVinculoAmazon {
  readonly produtoId: string;
  readonly linkId: string;
}

/** One `prodAmazon` doc as read: its path and its raw data. */
export interface DocVinculoAmazon extends AlvoVinculoAmazon {
  readonly dados: unknown;
}

/** One row of the produto's Amazon tab. */
export interface VinculoAmazonDoProduto extends AlvoVinculoAmazon {
  /** The `integracao` id, or `null` when the stored conta ref is unreadable. */
  readonly contaId: string | null;
  readonly sku: string;
  readonly asin: string | null;
  readonly nome: string | null;
}

/** A raw doc's fields, or `null` when it is not a plain object. */
function camposDe(dados: unknown): Record<string, unknown> | null {
  if (typeof dados !== 'object' || dados === null || Array.isArray(dados)) return null;
  return dados as Record<string, unknown>;
}

function textoOuNulo(valor: unknown): string | null {
  return typeof valor === 'string' && valor !== '' ? valor : null;
}

/**
 * The tab's row of a raw link doc, or `null` for a doc that is not a link yet:
 * `vinculoAmazonConta`, the backends' own test (a non-empty string `sku`), so a
 * draft with no SKU never shows. Any other malformed field reads as `null` and
 * the row still shows: a broken link is exactly what someone comes to remove.
 */
export function lerVinculoAmazonDoProduto(doc: DocVinculoAmazon): VinculoAmazonDoProduto | null {
  const campos = camposDe(doc.dados);
  if (campos === null || !vinculoAmazonConta(campos)) return null;
  const sku = textoOuNulo(campos.sku);
  if (sku === null) return null;
  return {
    linkId: doc.linkId,
    produtoId: doc.produtoId,
    contaId: contaDoLinkAmazon(campos),
    sku,
    asin: textoOuNulo(campos.asin),
    nome: textoOuNulo(campos.name),
  };
}

/** The most children whose links an unlink checks, one partition read each; more ⇒ refused. */
export const LIMITE_FILHOS_DESVINCULO_AMAZON = 50;

/**
 * The candidates whose parent pointer names `alvo` — BOTH the produto and the
 * link id, since the same link id can exist under two produtos. Deleting a link
 * another one points at would leave that child refused by the stock and price
 * syncs, so any answer here refuses the unlink.
 *
 * Pass the RAW docs, a draft with no SKU included. `alvo` itself never counts: a
 * link pointing at itself must stay removable. An UNREADABLE pointer names
 * nothing, so it does not block either: the backends already refuse that child,
 * visibly, and this unlink cannot make it worse.
 */
export function vinculosQueApontamAmazon<T extends DocVinculoAmazon>(
  alvo: AlvoVinculoAmazon,
  candidatos: readonly T[],
): T[] {
  const ehAlvo = (v: AlvoVinculoAmazon) =>
    v.produtoId === alvo.produtoId && v.linkId === alvo.linkId;
  return candidatos.filter((candidato) => {
    if (ehAlvo(candidato)) return false;
    const pai = ponteiroPaiDoVinculoAmazon(camposDe(candidato.dados)?.produtoAmazonPaiOuterRef);
    return pai.tipo === 'caminho' && ehAlvo(pai);
  });
}

/* -------------------------------------------------------------------------- */
/*                          the copy of a link that was made                  */
/* -------------------------------------------------------------------------- */

const FRASE_VINCULO: Readonly<Record<ResultadoVinculoAmazon, string>> = {
  [RESULTADO_VINCULO_AMAZON.criado]: 'SKU vinculado ao produto.',
  [RESULTADO_VINCULO_AMAZON.existente]: 'Este SKU já estava vinculado a este produto.',
};

/** ⚠️ Queued is not sent: no row says the quantity reached Amazon. */
const FRASE_ESTOQUE: Readonly<Record<EstoqueVinculoAmazon, string>> = {
  [ESTOQUE_VINCULO_AMAZON.enfileirado]:
    'O estoque deste SKU entrou na fila de envio; ainda não foi enviado à Amazon.',
  [ESTOQUE_VINCULO_AMAZON.naoTentado]:
    'O estoque deste SKU não entrou na fila, que está desligada no backend; quando ela for ' +
    'religada, a conferência diária de estoque cuida dele.',
  [ESTOQUE_VINCULO_AMAZON.naoEnfileirado]:
    'O estoque deste SKU não entrou na fila de envio agora; a conferência diária de estoque ' +
    'cuida dele.',
  [ESTOQUE_VINCULO_AMAZON.pulado]:
    'Pelo formato deste SKU, o estoque dele só vai à Amazon em envios em lote: confira a ' +
    'quantidade na Seller Central.',
  // Not "covered": the route answers this without asking whether the syncs accept the link,
  // and they refuse a legacy one whose parent pointer is broken. A new link carries none.
  [ESTOQUE_VINCULO_AMAZON.jaCoberto]:
    'Nada novo entrou na fila de envio: o estoque dele segue a sincronização normal. Se a ' +
    'quantidade deste anúncio na Amazon não acompanha a do ERP, desvincule o SKU na aba Amazon ' +
    'do produto e vincule de novo.',
};

/**
 * ⚠️ Any save from the pedido form marks the pedido as edited by hand, and such a pedido is
 * never re-imported: an operator told only of a conflict would save FIRST, and that is what
 * leaves the line without its produto. Once the import landed, the save's own guard reports
 * the conflict.
 */
export const MENSAGEM_NAO_SALVE_PEDIDO_AMAZON =
  'Não salve o pedido antes de o item mostrar o produto: um pedido salvo à mão no ERP não é mais ' +
  'reimportado da Amazon. Alterações não salvas vão dar conflito depois da reimportação: ' +
  'recarregue o pedido e refaça-as.';

/** Nobody resolves the line's incidente but the operator. */
const RESOLVA_O_INCIDENTE = 'Quando o item mostrar o produto, resolva o incidente dele.';

const FRASE_REIMPORTACAO: Readonly<Record<ReimportacaoVinculoAmazon, string>> = {
  [REIMPORTACAO_VINCULO_AMAZON.enfileirada]:
    'O pedido entrou na fila para ser reimportado da Amazon: recarregue-o em instantes e confira ' +
    `se o item recebeu o produto. ${MENSAGEM_NAO_SALVE_PEDIDO_AMAZON} ${RESOLVA_O_INCIDENTE}`,
  [REIMPORTACAO_VINCULO_AMAZON.adiada]:
    'A reimportação do pedido não entrou na fila agora, mas ficou registrada e será tentada de ' +
    'novo: recarregue o pedido mais tarde e, se o item continuar sem produto, vincule de novo. ' +
    `${MENSAGEM_NAO_SALVE_PEDIDO_AMAZON} ${RESOLVA_O_INCIDENTE}`,
  [REIMPORTACAO_VINCULO_AMAZON.congelado]:
    'Este pedido já foi editado no ERP, por isso não é reimportado e o item continua sem ' +
    'produto: escolha o produto no próprio item, se o pedido ainda permitir edição. ' +
    RESOLVA_O_INCIDENTE,
};

/** The order-line route always says what became of the re-import; this keeps the copy total. */
const FRASE_SEM_REIMPORTACAO =
  'Recarregue o pedido em instantes e confira se o item recebeu o produto. ' +
  `${MENSAGEM_NAO_SALVE_PEDIDO_AMAZON} ${RESOLVA_O_INCIDENTE}`;

/** The conta screen's text for a link the route confirmed. */
export function mensagemVinculoSkuAmazon(
  resposta: Pick<RespostaVinculoAmazon, 'vinculo' | 'estoque'>,
): string {
  return `${FRASE_VINCULO[resposta.vinculo]} ${FRASE_ESTOQUE[resposta.estoque]}`;
}

/** The order line's text for a link the route confirmed: the line first, the stock last. */
export function mensagemVinculoItemPedidoAmazon(
  resposta: Pick<RespostaVinculoAmazon, 'vinculo' | 'estoque' | 'reimportacao'>,
): string {
  const reimportacao =
    resposta.reimportacao === null
      ? FRASE_SEM_REIMPORTACAO
      : FRASE_REIMPORTACAO[resposta.reimportacao];
  return `${FRASE_VINCULO[resposta.vinculo]} ${reimportacao} ${FRASE_ESTOQUE[resposta.estoque]}`;
}
