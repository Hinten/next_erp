import {
  arquivoSchema,
  balancoSchema,
  categoriaLojaIntegradaLinkSchema,
  categoriaSchema,
  checkoutFretePedidoSchema,
  clienteSchema,
  conversaSchema,
  historicoEstadoPedidoSchema,
  impostoCategoriaSchema,
  impostoProdutoSchema,
  incidenteSchema,
  integracaoSchema,
  intFreteSchema,
  linkPgtoMercadoPagoSchema,
  mensagemSchema,
  orderMLSchema,
  pagamentoSchema,
  pedidoSchema,
  produtoAmazonLinkSchema,
  produtoLojaIntegradaLinkSchema,
  produtoMagaluLinkSchema,
  produtoMercadoLivreLinkSchema,
  produtoSchema,
  produtoShopeeLinkSchema,
  questionMercadoLivreSchema,
  regraImpostoSchema,
  tabelaDeMedidasSchema,
  variacaoMercadoLivreLinkSchema,
  variacaoShopeeLinkSchema,
} from '@delfrance/schemas';
import type { Esquema } from './esquema';

/**
 * THE table of `outer-ref-formato`: every collection the pass walks, and every
 * document-reference field it reads there.
 *
 * ---- Field paths. A tiny grammar, the same one `esquema.ts` prints when it
 * walks a Zod schema, so a table row and a schema leaf compare as strings:
 *  - `a` — a top-level field; `a.b` — a field of a nested map;
 *  - `a[]` — an array whose ELEMENTS are refs;
 *  - `a[].b` — an array of maps, each holding the ref at `b`.
 * At most one `[]` per path. A change inside an array rewrites the WHOLE array
 * (Firestore cannot address an element), copying every other key verbatim.
 *
 * ---- Two kinds of field.
 *  - A REF field (the default): canonical form `documents/<col>/<id>`
 *    (`outerRefSchema`). The pass checks the FORMAT only — the collection a ref
 *    names is counted in the report, never enforced. A legacy `user/<uid>` ref
 *    is a valid ref to the legacy users collection, and deciding where it should
 *    point is not a format question.
 *  - An ID field (`idDe` set): canonical form is the bare document id of the
 *    root collection `idDe`. Only `regras.produtos[]`/`categorias[]` are this
 *    kind: the new editor writes bare ids (`MacrosTab.tsx` `addProduto`), the
 *    legacy app wrote paths (`produtos/<id>`, `pedido_nfe_base.dart:841`), and
 *    the resolver reads both through `idFromRefOrNull`. Here — and only here —
 *    the collection IS checked, because folding a path to its last segment is
 *    only safe when the path names the collection the list is about.
 *
 * ---- Scope. The pass walks every collection the legacy export carries a ref
 * field into, and reads EVERY ref leaf of those collections — including the
 * ones only this app writes (canonical by construction): reading one more short
 * field of a document already being read costs nothing, and "production has
 * none" is a claim the report can check instead of assume. `campos.test.ts`
 * pins the table to the schemas both ways.
 */

export interface Campo {
  /** Path in the grammar above. */
  readonly caminho: string;
  /**
   * ID field only: the ROOT collection whose bare document id the value names.
   * Absent on a ref field.
   */
  readonly idDe?: string;
}

export interface Alvo {
  /**
   * The collection id — also the `--target` name, so it is unique in
   * {@link ALVOS}.
   */
  readonly colecao: string;
  /**
   * `raiz` walks `collection(colecao)`, `grupo` walks `collectionGroup(colecao)`.
   * Each matches the scope of the declared `__name__ ASC` key index the walk
   * rides (`key-walks.json`): `int_frete` is a root collection walked as a
   * GROUP because that is the key index that already exists for it.
   */
  readonly escopo: 'raiz' | 'grupo';
  /**
   * The Zod schema(s) a document of this collection parses with. Two for
   * `imposto`, whose group spans the produto and the categoria tax docs. Used
   * by `esquema.ts` to decide which fields the current schema already accepts
   * in canonical form, and by `campos.test.ts`.
   */
  readonly esquemas: readonly Esquema[];
  readonly campos: readonly Campo[];
}

const ref = (caminho: string): Campo => ({ caminho });

/** The frete snapshot's four refs, embedded under three different parents. */
const refsDeFrete = (pai: string): Campo[] =>
  [
    'integracaoFreteOuterRef',
    'integracaoTargetOuterRef',
    'clienteRecebedorOuterReference',
    'enderecoFreteOuterReference',
  ].map((c) => ref(`${pai}.${c}`));

/** A produto/tabMedi foto entry's five refs. */
const refsDeFoto = [
  'arquivoOuterRef',
  'arquivo200pxOuterRef',
  'arquivo400pxOuterRef',
  'arquivoJpegOuterRef',
  'grupoDeVariacoesOuterRef',
].map((c) => ref(`fotos[].${c}`));

/** Every collection walked, in walk order — roots first, then groups. */
export const ALVOS: readonly Alvo[] = [
  // ---- root collections
  {
    colecao: 'categorias',
    escopo: 'raiz',
    esquemas: [categoriaSchema],
    campos: [ref('categoriaPaiOuterRef')],
  },
  {
    colecao: 'chat',
    escopo: 'raiz',
    esquemas: [conversaSchema],
    campos: [
      ref('usarioOuterRef'),
      ref('integracaoOuterRef'),
      ref('pedidoOuterRef'),
      ref('incidenteOuterRef'),
      ref('produtoOuterRef'),
      ref('clienteOuterRef'),
    ],
  },
  {
    colecao: 'clientes',
    escopo: 'raiz',
    esquemas: [clienteSchema],
    // A plain `z.string()` today; the legacy `@OuterReference<Usuario>`.
    campos: [ref('userCliente')],
  },
  {
    colecao: 'integracao',
    escopo: 'raiz',
    esquemas: [integracaoSchema],
    campos: [
      ref('tabelasAtacado[].listaDePrecoAtacadoOuterRef'),
      ref('filialIntegracaoPedidoOuterRef'),
      ref('tabelaNormalOuterRef'),
      ref('tabelaPromocionalOuterRef'),
      ref('operacaoOuterRef'),
      ref('operacaoDevolucaoOuterRef'),
    ],
  },
  {
    colecao: 'pedidos',
    escopo: 'raiz',
    esquemas: [pedidoSchema],
    campos: [
      ref('vendedorPedidoOuterRef'),
      ref('integracaoPedidoOuterRef'),
      ref('operacaoPedidoOuterRef'),
      ref('clientePedidoOuterRef'),
      ref('enderecoFiscalOuterRef'),
      ref('listaDePrecosOuterRef'),
      ...refsDeFrete('freteInicial'),
      // "Desvincular NF-e" links — written only by apps/nfe's move, canonical
      // by construction; read like every other ref leaf of a walked collection.
      ref('nfeDesvinculadaDe'),
      ref('nfesDesvinculadas[].pedidoOuterRef'),
      ref('nfesDesvinculadas[].usuarioOuterRef'),
    ],
  },
  {
    colecao: 'produtos',
    escopo: 'raiz',
    esquemas: [produtoSchema],
    campos: [
      ref('categoriaProdutoOuterRef'),
      ref('tabelaDeMedidasModaUid'),
      ...refsDeFoto,
      ref('videos[].arquivoOuterRef'),
      ref('anexos[].arquivoOuterRef'),
    ],
  },
  {
    colecao: 'tabMedi',
    escopo: 'raiz',
    esquemas: [tabelaDeMedidasSchema],
    campos: refsDeFoto,
  },
  {
    colecao: 'balanco',
    escopo: 'raiz',
    esquemas: [balancoSchema],
    campos: [ref('depositoOuterRef'), ref('finalizacao.usuarioOuterRef')],
  },
  {
    colecao: 'questionsML',
    escopo: 'raiz',
    esquemas: [questionMercadoLivreSchema],
    campos: [ref('contaMercadoLivreQuestionOuterRef')],
  },
  {
    colecao: 'arquivos',
    escopo: 'raiz',
    esquemas: [arquivoSchema],
    // A plain `z.string()`; the legacy `ExternalId.integracaoPath` ("with
    // documents"), read through `refMatchesIntegracao`.
    campos: [ref('externalIds[].integracaoPath')],
  },
  // ---- collection groups
  {
    colecao: 'int_frete',
    escopo: 'grupo',
    esquemas: [intFreteSchema],
    campos: [
      ref('filialIntegracaoFreteOuterRef'),
      ref('contaMercadoLivreMercadoEnviosOuterRef'),
      ref('contaShopeeFreteOuterRef'),
      ref('contaLojaIntegradaEnviosOuterRef'),
      ref('contaAmazonContaFreteAmazonOuterRef'),
    ],
  },
  {
    colecao: 'checkout',
    escopo: 'grupo',
    esquemas: [checkoutFretePedidoSchema],
    campos: [
      ...refsDeFrete('freteNoMomentoDoCheckout'),
      ref('usuarioCheckoutFretePedidoOuterRef'),
      ref('itensCheckout[].produtoCheckoutPedidoOuterRef'),
    ],
  },
  {
    colecao: 'historicoEstadoPedido',
    escopo: 'grupo',
    esquemas: [historicoEstadoPedidoSchema],
    campos: [ref('usuarioHistoricoEstadosPedidoOuterRef')],
  },
  {
    colecao: 'incidentes',
    escopo: 'grupo',
    esquemas: [incidenteSchema],
    // `overrideBloqueio.usuarioOuterRef` is a plain `z.string()` today.
    campos: [...refsDeFrete('resolucao.frete'), ref('overrideBloqueio.usuarioOuterRef')],
  },
  {
    colecao: 'linkPgtoMercadoPago',
    escopo: 'grupo',
    esquemas: [linkPgtoMercadoPagoSchema],
    campos: [
      ref('contaMercadoPagoOuterRef'),
      ref('encerradoPorOuterRef'),
      ref('criadoPorOuterRef'),
    ],
  },
  {
    colecao: 'orderML',
    escopo: 'grupo',
    esquemas: [orderMLSchema],
    campos: [ref('contaMercadoLivreOuterRef')],
  },
  {
    colecao: 'pagamentos',
    escopo: 'grupo',
    esquemas: [pagamentoSchema],
    campos: [ref('metodoPagamentoOuterRef')],
  },
  {
    colecao: 'imposto',
    escopo: 'grupo',
    esquemas: [impostoProdutoSchema, impostoCategoriaSchema],
    // Each field lives on one of the two parents only; on the other it is absent.
    campos: [ref('impostoOpercaoOuterRef'), ref('impostoCategoriaOperacaoOuterRef')],
  },
  {
    colecao: 'produtoMercadoLivre',
    escopo: 'grupo',
    esquemas: [produtoMercadoLivreLinkSchema],
    campos: [ref('contaOuterRef')],
  },
  {
    colecao: 'variacaoMercadoLivre',
    escopo: 'grupo',
    esquemas: [variacaoMercadoLivreLinkSchema],
    campos: [
      ref('contaOuterRef'),
      ref('produtoVariacaoOuterRef'),
      ref('produtoMercadoLivreOuterRef'),
    ],
  },
  {
    colecao: 'prodshopee',
    escopo: 'grupo',
    esquemas: [produtoShopeeLinkSchema],
    campos: [ref('contaProdutoShopeeOuterRef')],
  },
  {
    colecao: 'variashopee',
    escopo: 'grupo',
    esquemas: [variacaoShopeeLinkSchema],
    campos: [ref('contaVariacaoShopeeOuterRef'), ref('produtoShopeeOuterRef')],
  },
  {
    colecao: 'prodAmazon',
    escopo: 'grupo',
    esquemas: [produtoAmazonLinkSchema],
    campos: [ref('contaAmazonOuterRef'), ref('produtoAmazonPaiOuterRef')],
  },
  {
    colecao: 'produtoMagalu2',
    escopo: 'grupo',
    esquemas: [produtoMagaluLinkSchema],
    campos: [ref('contaMagaluOuterRef')],
  },
  {
    colecao: 'produtolojaintegrada',
    escopo: 'grupo',
    esquemas: [produtoLojaIntegradaLinkSchema],
    campos: [ref('contaLojaIntegrada')],
  },
  {
    colecao: 'categorialojaintegrada',
    escopo: 'grupo',
    esquemas: [categoriaLojaIntegradaLinkSchema],
    campos: [ref('contaLojaIntegrada')],
  },
  {
    colecao: 'mensagem',
    escopo: 'grupo',
    esquemas: [mensagemSchema],
    campos: [
      ref('usarioMensagemOuterRef'),
      ref('clienteMensagemOuterRef'),
      // The six media refs sit on `outerRefLooseSchema` (any path with a slash).
      ref('anexoStorage'),
      ref('audio.audio'),
      ref('image.image'),
      ref('video.video'),
      ref('sticker.sticker'),
      ref('genericDocument.genericDocument'),
      ref('context.mensagemOuterRef'),
      ref('reaction.mensagemOuterRef'),
    ],
  },
  {
    colecao: 'regras',
    escopo: 'grupo',
    esquemas: [regraImpostoSchema],
    campos: [
      { caminho: 'produtos[]', idDe: 'produtos' },
      { caminho: 'categorias[]', idDe: 'categorias' },
    ],
  },
];

/**
 * Table paths no schema declares: legacy refs this app still reads off the raw
 * document. `produtoAmazonPaiOuterRef` is read by `ponteiroPaiDoVinculoAmazon`.
 */
export const SO_NO_LEGADO: readonly string[] = ['prodAmazon: produtoAmazonPaiOuterRef'];

/**
 * Ref leaves of a WALKED collection that this pass deliberately leaves alone.
 * `campos.test.ts` requires every ref leaf of an {@link ALVOS} schema to be in
 * the table or here, and every entry here to still name a real leaf.
 */
export const FORA_DE_ESCOPO: ReadonlyArray<{
  readonly colecao: string;
  readonly caminho: string;
  readonly motivo: string;
}> = [
  {
    colecao: 'integracao',
    caminho: 'depositoOuterRef',
    motivo:
      'owned by `deposito-outer-ref` (#955), which walks it with the estoques it joins; ' +
      'two passes writing one field would race for nothing',
  },
  {
    colecao: 'int_frete',
    caminho: 'contaTikTokFreteOuterRef',
    motivo: 'the legacy data has no TikTok freight records and the ERP writes this ref canonically',
  },
];

/**
 * Registered collections (`ALL_DOMAINS`, by `collectionPath`) that hold ref
 * fields but are NOT walked. `campos.test.ts` requires every domain with a ref
 * leaf to be an {@link ALVOS} target or listed here, so a new collection with a
 * ref field reds the test until someone decides.
 */
export const COLECOES_NAO_CAMINHADAS: Readonly<Record<string, string>> = {
  'produtos/{produtoId}/estoques':
    'depositoOuterRef is owned by `deposito-outer-ref` (#955) — its only ref field',
  'produtos/{produtoId}/estoques/{estoqueId}/historicoEstoque':
    'the stock ledger: the legacy model had no ref field, and the v2 reshape (#933) and every ' +
    'in-repo writer emit the canonical form — see `deposito-outer-ref` transform.ts',
  'pedidos/{pedidoId}/historicoFtIni':
    'the legacy model has this collection but no ref field in it; `onPedidoChanged`, the only ' +
    'writer here, emits the canonical form',
  'operacao/{operacaoId}/historicoDeModificacoes':
    'written only by this app (canonical); not in the legacy model',
  'pedidos/{pedidoId}/historicoDeModificacoes':
    'written only by this app (canonical); not in the legacy model',
  'produtos/{produtoId}/fotosReferencia':
    'written only by this app, through `fotoReferenciaSchema` (canonical); not in the legacy model',
  'produtos/{produtoId}/historicoDeModificacoes':
    'written only by this app (canonical); not in the legacy model',
  'balanco/{balancoId}/movimentos':
    'written only by this app (canonical); the legacy `balanco/*/movimento` is a different, ' +
    'unmodeled collection',
};
