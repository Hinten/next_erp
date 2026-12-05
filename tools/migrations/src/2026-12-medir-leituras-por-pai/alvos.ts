import { FieldPath, type CollectionReference, type Query } from 'firebase-admin/firestore';

type Pipeline = FirebaseFirestore.Pipelines.Pipeline;

/**
 * The read SHAPE a runtime reader sends for one parent's subcollection, and its
 * no-sort pipeline twin when one exists (`null` when the read carries a clause
 * a bare pipeline would have to reproduce to be comparable).
 */
export interface FormaDaLeitura {
  rotulo: string;
  consulta(c: CollectionReference): Query;
  semOrdem: ((p: Pipeline) => Pipeline) | null;
  /**
   * The field the read orders by, when it names one; `null` for key order.
   * `alvos.test.ts` holds every ordered target to a COLLECTION-scope index on
   * that field whenever a group index could serve the order instead.
   */
  ordem: { campo: string; direcao: 'DESCENDING' } | null;
}

export const SEM_ORDEM: FormaDaLeitura = {
  rotulo: 'get()',
  consulta: (c) => c,
  semOrdem: (p) => p,
  ordem: null,
};

export function comLimite(n: number): FormaDaLeitura {
  return {
    rotulo: `limit(${n}).get()`,
    consulta: (c) => c.limit(n),
    semOrdem: (p) => p.limit(n),
    ordem: null,
  };
}

/** `orderBy(campo, 'desc')`, optionally limited — the web app's ordered listeners. */
export function ordenadaDesc(campo: string, n: number | null): FormaDaLeitura {
  return {
    rotulo: `orderBy(${campo} desc)${n === null ? '' : `.limit(${n})`}`,
    consulta: (c) => {
      const q = c.orderBy(campo, 'desc');
      return n === null ? q : q.limit(n);
    },
    semOrdem: null,
    ordem: { campo, direcao: 'DESCENDING' },
  };
}

/**
 * A document-KEY range inside the parent — `limparMensagensProvisorias` reads
 * `['local-', 'local.')`. Widened here to `['!', '~')`, the same shape over every
 * id the corpus uses: a parent rarely holds a `local-` bubble, and a 0-row
 * execution carries no plan to judge.
 */
export const FAIXA_DE_CHAVE: FormaDaLeitura = {
  rotulo: "where(__name__ >= '!').where(__name__ < '~').get()",
  consulta: (c) =>
    c.where(FieldPath.documentId(), '>=', '!').where(FieldPath.documentId(), '<', '~'),
  semOrdem: null,
  ordem: null,
};

/**
 * One per-parent read the probe explains.
 *  - `alvo`: a runtime read of a subcollection that has a COLLECTION_GROUP
 *    `__name__ ASC` index in `firestore.indexes.json` — the shape that can be
 *    planned onto it and scan the whole group.
 *  - `controle`: a per-parent read with NO COLLECTION_GROUP key index competing
 *    for it, read under a parent a target found: what a fix would restore.
 */
export interface Alvo {
  papel: 'alvo' | 'controle';
  /** The ROOT collection the parent lives in. */
  pai: string;
  sub: string;
  forma: FormaDaLeitura;
  /**
   * `file:line — when it runs` for every runtime reader of this shape;
   * `alvos.test.ts` checks each file still names the subcollection. Empty for a
   * control.
   */
  leitores: readonly string[];
}

export const ALVOS: readonly Alvo[] = [
  /* ------------------ unordered whole-subcollection reads ------------------- */
  {
    papel: 'alvo',
    pai: 'pedidos',
    sub: 'pagamentos',
    forma: SEM_ORDEM,
    leitores: [
      'apps/nfe/lib/nfe/orchestrator/bundle.ts:407 — every NF-e emission and consulta',
      'packages/data/src/admin/pedidoReconcile.ts:367 — tx.get, every Mercado Pago payment notification',
      'apps/mercado-livre/lib/marketplace/pedidos/orderPaymentImport.ts:381 — tx.get, every ML payments notification',
      'apps/shopee/lib/shopee/pedidos/pagamentoTx.ts:750 — tx.get, Shopee order/payment import',
      'apps/mercado-pago/lib/payments/links/linkStore.ts:155 — tx.get, payment-link creation',
    ],
  },
  {
    papel: 'alvo',
    pai: 'operacao',
    sub: 'regras',
    forma: SEM_ORDEM,
    leitores: [
      'apps/nfe/lib/nfe/orchestrator/bundle.ts:308 — every NF-e emission (getRegra of the operação)',
      'packages/data/src/admin/imposto/firestoreImpostoResolver.ts:146 — ML dados fiscais, Shopee publish',
    ],
  },
  {
    papel: 'alvo',
    pai: 'produtos',
    sub: 'imposto',
    forma: SEM_ORDEM,
    leitores: [
      'apps/nfe/lib/nfe/imposto-resolver.ts:91 — NF-e emission, per item',
      'packages/data/src/admin/imposto/firestoreImpostoResolver.ts:98 — marketplace tax resolver, tier 2',
    ],
  },
  {
    papel: 'alvo',
    pai: 'categorias',
    sub: 'imposto',
    forma: SEM_ORDEM,
    leitores: [
      'apps/nfe/lib/nfe/imposto-resolver.ts:101 — NF-e emission, per item the produto tier leaves empty',
      'packages/data/src/admin/imposto/firestoreImpostoResolver.ts:108 — marketplace tax resolver, tier 3',
    ],
  },
  {
    papel: 'alvo',
    pai: 'pedidos',
    sub: 'nfev4',
    forma: SEM_ORDEM,
    leitores: [
      'apps/nfe/lib/nfe/orchestrator/consultar.ts:471 — consultarPedido',
      'apps/mercado-pago/lib/payments/links/linkStore.ts:159 — tx.get, payment-link creation',
      'apps/shopee/lib/shopee/nfe/reverificacaoNfe.ts:154 — Shopee NF-e upload task',
      'apps/amazon/lib/amazon/nfe/processarNfe.ts:1250 — Amazon NF-e upload task',
      'apps/web/lib/checkout/nfeFlow.ts:52 — despacho checkout NF-e flow',
    ],
  },
  {
    papel: 'alvo',
    pai: 'pedidos',
    sub: 'incidentes',
    forma: SEM_ORDEM,
    leitores: [
      'apps/functions/src/pedidos/sincronizarBloqueioIncidente.ts:188 — tx.get, onIncidenteBloqueioSync trigger',
      'apps/web/lib/checkout/loadPedidoCheckout.ts:146 — despacho checkout screen load',
    ],
  },
  {
    papel: 'alvo',
    pai: 'pedidos',
    sub: 'linkPgtoMercadoPago',
    forma: SEM_ORDEM,
    leitores: [
      'apps/mercado-pago/lib/payments/links/linkStore.ts:144 — tx.get, payment-link creation',
      'apps/mercado-pago/lib/payments/links/sincronizarPedido.ts:181 — sync-links route',
    ],
  },
  {
    papel: 'alvo',
    pai: 'produtos',
    sub: 'estoques',
    forma: SEM_ORDEM,
    leitores: [
      'apps/mercado-livre/lib/marketplace/anuncios/publish.ts:1388 — every ML publish, per produto and child',
      'apps/mercado-livre/lib/marketplace/importacao/import.ts:1293 — ML product import',
      'apps/shopee/lib/shopee/produtos/estoquePrecos.ts:104 — Shopee publish and listing import',
      'apps/amazon/lib/amazon/estoque/familiaEstoqueFirestore.ts:129 — Amazon stock family read',
      'apps/web/app/(app)/pedidos/_components/useEstoqueDisponivel.ts:147 — listener, pedido item line',
    ],
  },
  {
    papel: 'alvo',
    pai: 'produtos',
    sub: 'produtoMercadoLivre',
    forma: SEM_ORDEM,
    leitores: [
      'apps/mercado-livre/lib/marketplace/anuncios/publish.ts:220 — every ML publish',
      'apps/mercado-livre/lib/marketplace/importacao/import.ts:993 — ML product import, SKU branch',
      'apps/mercado-livre/lib/marketplace/anuncios/categoriaAnuncio.ts:406 — onProdutoCategoriaAlterada',
    ],
  },
  {
    papel: 'alvo',
    pai: 'produtos',
    sub: 'variacaoMercadoLivre',
    forma: SEM_ORDEM,
    leitores: [
      'apps/mercado-livre/lib/marketplace/anuncios/publish.ts:1415 — ML publish, per child',
      'apps/mercado-livre/lib/marketplace/anuncios/integracoesComProduto.ts:301 — tx.get, link-change trigger',
      'apps/mercado-livre/lib/marketplace/estoque/estoqueSend.ts:1858 — ML stock-send task',
    ],
  },
  {
    papel: 'alvo',
    pai: 'produtos',
    sub: 'prodshopee',
    forma: SEM_ORDEM,
    leitores: [
      'apps/shopee/lib/shopee/anuncios/linkAnuncio.ts:267 — Shopee publish and draft paths',
      'packages/data/src/admin/produtos/sobreviventesShopee.ts:63 — tx.get, link-change anchor denorm',
      'apps/web/lib/shopee/kitNativo.ts:76 — ShopeeEditor kit notice',
    ],
  },
  {
    papel: 'alvo',
    pai: 'produtos',
    sub: 'variashopee',
    forma: SEM_ORDEM,
    leitores: [
      'apps/shopee/lib/shopee/anuncios/linkAnuncio.ts:476 — Shopee publish, per child',
      'packages/data/src/admin/avisos/receitaKitShopee.ts:254 — tx.get, kit recipe aviso',
    ],
  },
  {
    papel: 'alvo',
    pai: 'produtos',
    sub: 'prodAmazon',
    forma: SEM_ORDEM,
    leitores: [
      'apps/amazon/lib/amazon/ancora/integracoesComProdutoAmazon.ts:238 — tx.get, link-change anchor denorm',
      'apps/amazon/lib/amazon/estoque/descobertaFirestore.ts:244 — Amazon stock discovery sweep',
    ],
  },
  {
    // ⚠️ Its group key index is PERMANENT (keyWalks.indexes.test.ts), so this
    // read keeps its plan after #1896.
    papel: 'alvo',
    pai: 'produtos',
    sub: 'produtolojaintegrada',
    forma: SEM_ORDEM,
    leitores: [
      'apps/loja-integrada/lib/lojaIntegrada/estoque/leituraEstoqueErp.ts:229 — every LI stock/price send and the nightly reconcile, per produto',
      'packages/data/src/admin/produtos/sobreviventesLi.ts:67 — tx.get, link-change anchor denorm',
    ],
  },

  /* ------------------------------ limit only -------------------------------- */
  {
    papel: 'alvo',
    pai: 'pedidos',
    sub: 'orderML',
    forma: comLimite(1),
    leitores: [
      'apps/mercado-livre/lib/marketplace/pedidos/pedidoTravadoSweep.ts:423 — weekly travado sweep, gate 4',
    ],
  },
  {
    papel: 'alvo',
    pai: 'produtos',
    sub: 'produtoMagalu2',
    forma: comLimite(1),
    leitores: [
      'packages/data/src/produto/usecases.ts:673 — produto delete guard: one limit(1) probe per marketplace sub (web clientPort.subcollectionHasDocs)',
    ],
  },

  /* ---------------------------- key range ----------------------------------- */
  {
    papel: 'alvo',
    pai: 'chat',
    sub: 'mensagem',
    forma: FAIXA_DE_CHAVE,
    leitores: [
      'apps/mercado-livre/lib/marketplace/chat/mensagemProvisoria.ts:67 — after each ML claim / post-sale message import',
    ],
  },

  /* ------- ordered by a field: does the key index (or another group index) win? ------- */
  {
    // No COLLECTION-scope nfev4 index at all: the comment at the reader calls
    // this a same-parent scan, never measured.
    papel: 'alvo',
    pai: 'pedidos',
    sub: 'nfev4',
    forma: ordenadaDesc('ultima_modificacao', 1),
    leitores: [
      'apps/web/app/(app)/pedidos/_components/useLatestNfe.ts:278 — listener per NF cell of the /pedidos list',
      'apps/web/app/(app)/pedidos/_components/PedidoForm.tsx:614 — listener, every pedido edit form',
    ],
  },
  {
    // `mensagem` has `timestamp DESC` at COLLECTION_GROUP scope only.
    papel: 'alvo',
    pai: 'chat',
    sub: 'mensagem',
    forma: ordenadaDesc('timestamp', 1),
    leitores: ['apps/web/lib/chat/lastMensagemQuery.ts:46 — per conversa tile and chat badge'],
  },
  {
    papel: 'alvo',
    pai: 'pedidos',
    sub: 'checkout',
    forma: ordenadaDesc('timestamp', 1),
    leitores: [
      'apps/web/app/(app)/pedidos/_components/tabs/CheckoutTab.tsx:67 — listener, pedido checkout tab',
      'apps/web/lib/checkout/loadPedidoCheckout.ts:141 — despacho checkout screen load',
    ],
  },
  {
    papel: 'alvo',
    pai: 'pedidos',
    sub: 'incidentes',
    forma: ordenadaDesc('timestamp', null),
    leitores: [
      'apps/web/app/(app)/pedidos/_components/tabs/IncidentesTab.tsx:156 — listener, pedido incidentes tab',
    ],
  },
  {
    papel: 'alvo',
    pai: 'operacao',
    sub: 'regras',
    forma: ordenadaDesc('dataCadastro', null),
    leitores: [
      'apps/web/app/(app)/operacoes/_components/MacrosTab.tsx:85 — listener, operação Macros tab',
    ],
  },
  {
    // A COLLECTION-scope `pagamentos (dataCadastro DESC)` exists: expected to
    // stay inside the parent.
    papel: 'alvo',
    pai: 'pedidos',
    sub: 'pagamentos',
    forma: ordenadaDesc('dataCadastro', null),
    leitores: [
      'apps/web/app/(app)/pedidos/_components/PagamentosSection.tsx:137 — listener, pedido edit',
    ],
  },
  {
    // A COLLECTION-scope `historicoEstadoPedido (data DESC)` exists.
    papel: 'alvo',
    pai: 'pedidos',
    sub: 'historicoEstadoPedido',
    forma: ordenadaDesc('data', null),
    leitores: [
      'apps/web/app/(app)/pedidos/_components/tabs/EstadoHistoricoTab.tsx:124 — listener, estado-history tab',
    ],
  },

  /* ------------------------------- controls --------------------------------- */
  {
    // Only a COLLECTION-scope key index (`itens`, permanent): does one bound a
    // per-parent classic read to its partition? The mechanism of a COLLECTION
    // twin for each target's group key index.
    papel: 'controle',
    pai: 'pedidos',
    sub: 'itens',
    forma: SEM_ORDEM,
    leitores: [],
  },
  {
    // No key index at all, one COLLECTION-scope `(data DESC)`: what a per-parent
    // read costs once the group key indexes are gone (#1896).
    papel: 'controle',
    pai: 'pedidos',
    sub: 'historicoFtIni',
    forma: SEM_ORDEM,
    leitores: [],
  },
];
