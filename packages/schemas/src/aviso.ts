import { z } from 'zod';
import type { CollectionMetadata } from './types';
import { microsSinceEpoch } from './shared/datetime';
import { ESTADO_FRETE, estadoFreteSchema } from './shared/frete';

// Mirrors `PERM.aviso` from @delfrance/auth (kept as local literals like the
// other schema files, so this package keeps no dependency edge to @delfrance/auth).
const PERM_AVISO_READ = 1n << 112n;
const PERM_AVISO_WRITE = 1n << 113n;
const PERM_AVISO_DELETE = 1n << 114n;

/* -------------------------------------------------------------------------- */
/*                                   Enums                                    */
/* -------------------------------------------------------------------------- */

export const SEVERIDADE_AVISO_LABELS = {
  critico: 'Crítico',
  atencao: 'Atenção',
  informativo: 'Informativo',
} as const;

/**
 * How loudly an aviso asks for the operator. NOT derivable from `tipo`: one
 * Shopee `get_app_push_config` read yields `Warning` (atenção) or `Suspended`
 * (crítico) from the same call site, and a violation is `atencao` until its
 * `fix_deadline_time` is close.
 *
 * `critico` is the only tier that escalates out of the app (see
 * `@delfrance/data/admin/avisos`), so widening it is not free: an escalation
 * everyone learns to ignore is worse than none in a three-person team.
 */
export const severidadeAvisoSchema = z
  .enum(['critico', 'atencao', 'informativo'])
  .meta({ labels: SEVERIDADE_AVISO_LABELS });
export type SeveridadeAviso = z.infer<typeof severidadeAvisoSchema>;

/** Named members of {@link severidadeAvisoSchema} — see `delfrance/prefer-schema-enum`. */
export const SEVERIDADE_AVISO = {
  critico: 'critico',
  atencao: 'atencao',
  informativo: 'informativo',
} as const satisfies Record<string, SeveridadeAviso>;

export const CANAL_AVISO_LABELS = {
  shopee: 'Shopee',
  mercadoLivre: 'Mercado Livre',
  mercadoPago: 'Mercado Pago',
  whatsapp: 'WhatsApp',
  melhorEnvio: 'Melhor Envio',
  lojaIntegrada: 'Loja Integrada',
  amazon: 'Amazon',
  nfe: 'NF-e',
  estoque: 'Estoque',
  sistema: 'Sistema',
} as const;

/**
 * Which subsystem raised the aviso. `sistema` covers what belongs to no channel
 * — infrastructure, sweeps, the retention job itself.
 */
export const canalAvisoSchema = z
  .enum([
    'shopee',
    'mercadoLivre',
    'mercadoPago',
    'whatsapp',
    'melhorEnvio',
    'lojaIntegrada',
    'amazon',
    'nfe',
    'estoque',
    'sistema',
  ])
  .meta({ labels: CANAL_AVISO_LABELS });
export type CanalAviso = z.infer<typeof canalAvisoSchema>;

/** Named members of {@link canalAvisoSchema} — see `delfrance/prefer-schema-enum`. */
export const CANAL_AVISO = {
  shopee: 'shopee',
  mercadoLivre: 'mercadoLivre',
  mercadoPago: 'mercadoPago',
  whatsapp: 'whatsapp',
  melhorEnvio: 'melhorEnvio',
  lojaIntegrada: 'lojaIntegrada',
  amazon: 'amazon',
  nfe: 'nfe',
  estoque: 'estoque',
  sistema: 'sistema',
} as const satisfies Record<string, CanalAviso>;

export const TIPO_AVISO_LABELS = {
  shopeeAutorizacaoExpirando: 'Autorização Shopee expirando',
  shopeeDesautorizado: 'Conta Shopee desautorizada',
  shopeePushDegradado: 'Entrega de notificações Shopee degradada',
  shopeePushSuspenso: 'Assinatura de notificações Shopee suspensa',
  canalSemCredencial: 'Canal sem credencial válida',
  nfeUploadRejeitado: 'Envio de NF-e ao canal não concluído',
  pedidoPrecisaDecisao: 'Pedido aguardando decisão',
  anuncioComViolacao: 'Anúncio com violação',
  jobConcluidoComFalhas: 'Processamento concluído com falhas',
  estoqueAcimaDoDisponivel: 'Estoque enviado acima do disponível',
  despachoAutomaticoPendente: 'Despacho automático pendente',
  etiquetaComPrazo: 'Etiqueta com prazo de impressão',
  reclamacaoAguardandoVendedor: 'Reclamação aguardando o vendedor',
  anuncioCategoriaAlterada: 'Categoria do anúncio alterada',
  shopeeKitReceitaDivergente: 'Kit da Shopee com composição antiga',
  anuncioForaDaSincronizacao: 'Anúncio fora da sincronização',
  lojaIntegradaTokenExpirando: 'Token da Loja Integrada expirando',
  lojaIntegradaReconexaoPendente: 'Token da Loja Integrada recusado',
  lojaIntegradaImportacaoParada: 'Importação de pedidos da Loja Integrada parada',
  lojaIntegradaSituacaoDesconhecida: 'Situação desconhecida em pedido da Loja Integrada',
  lojaIntegradaPedidoContestado: 'Pedido da Loja Integrada contestado',
  lojaIntegradaPedidoHub: 'Pedido da Loja Integrada vindo de um hub',
  lojaIntegradaFreteNaoSuportado: 'Forma de envio da Loja Integrada sem frete utilizável',
  lojaIntegradaPedidoPagoSemEndereco: 'Pedido pago da Loja Integrada sem endereço',
  lojaIntegradaReversaoComEtiqueta: 'Pedido da Loja Integrada revertido com etiqueta comprada',
  lojaIntegradaRastreioDivergente: 'Envio do pedido não refletido na Loja Integrada',
  lojaIntegradaCategoriaSemVinculo: 'Categoria da Loja Integrada sem vínculo',
  lojaIntegradaRevisaoFiscal: 'Produtos da Loja Integrada para revisão fiscal',
  lojaIntegradaImportacaoComPendencias: 'Importação de produtos da Loja Integrada com pendências',
  lojaIntegradaEstoqueSemErp: 'Produtos da Loja Integrada sem estoque no ERP',
  lojaIntegradaEstoqueRecusado: 'Estoque recusado pela Loja Integrada',
  lojaIntegradaEstoqueVinculo: 'Estoque da Loja Integrada parado por um vínculo',
  lojaIntegradaPrecoSemErp: 'Produtos da Loja Integrada sem preço no ERP',
  lojaIntegradaPrecoRecusado: 'Preço recusado pela Loja Integrada',
  lojaIntegradaPrecoNaoBaixado: 'Redução de preço não enviada à Loja Integrada',
  lojaIntegradaPrecoParado: 'Envio de preços da Loja Integrada parado',
  lojaIntegradaAnuncio: 'Anúncio na Loja Integrada',
  lojaIntegradaAnuncioStatus: 'Pausa ou reativação do anúncio na Loja Integrada',
  amazonReconexaoPendente: 'Autorização da Amazon recusada',
  amazonReautorizacaoExpirando: 'Autorização da Amazon expirando',
  amazonSegredoLwaExpirando: 'Segredo do aplicativo da Amazon expirando',
  amazonSegredoLwaRecusado: 'Segredo do aplicativo da Amazon recusado',
  amazonImportacaoParada: 'Importação de pedidos da Amazon parada',
  amazonPedidoPrecisaAtencao: 'Pedido da Amazon precisa de atenção',
  amazonContaPrecisaAtencao: 'Conta da Amazon precisa de atenção',
  devolucaoComImpacto: 'Devolução com tarifa ou impacto na reputação',
  entregaComProblema: 'Entrega com problema na transportadora',
  atendimentoIaAguardando: 'Conversa da IA esperando uma pessoa',
} as const;

/**
 * The kind of thing that happened. This is the **only** field the read-time
 * wording map keys on, so it is a closed enum rather than free text: adding a
 * `tipo` fails typecheck in `apps/web` until its message exists, which is what
 * keeps a stored aviso from rendering as a blank row.
 *
 * ⚠️ Every member must name its **machine resolver** before it ships. The
 * collection is `serverOwned`, so there is no operator "dismiss" button — an
 * aviso nothing resolves stands until retention sweeps it, and "a stale reason
 * on a healthy listing is indistinguishable from a real one".
 *
 * The list starts small on purpose: v1 wires no producer (the Shopee sweep needs
 * `apps/shopee/functions/`, created in that plan's step 3), so these are the
 * shapes the first producers will claim, not a speculative catalogue.
 *
 * ---
 *
 * **`estoqueAcimaDoDisponivel`** (Shopee step 12, #1520) — a marketplace
 * promotion has reserved more units of a listing than the ERP actually has, and
 * the stock we sent was clamped UP to the reservation rather than refused. The
 * operator can fix it: end the promotion, reduce its reserved stock in the
 * channel's own console, or restock.
 *
 *  - **Name is CHANNEL-NEUTRAL on purpose.** The condition is not Shopee's — any
 *    channel that lets a promotion hold stock can produce it — and `canal`
 *    already carries which one did. A `shopee…` prefix here would force a second
 *    tipo, a second wording and a second resolver the first time another channel
 *    needed the same sentence. None of the tipos before it fits:
 *    `anuncioComViolacao` means the channel took the listing down,
 *    `pedidoPrecisaDecisao` is per pedido, `jobConcluidoComFalhas` is per job.
 *  - **Machine resolver** (this docblock's own rule, above): **the next send of
 *    the same `(conta, produto)` that needed no clamp**, with
 *    `resolucaoMotivo: 'estoque-dentro-do-disponivel'`. It reports a TRANSITION,
 *    so a listing that quietly comes back within its reservation closes its own
 *    aviso without anyone looking.
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: produtoId })`
 *    — deliberately **no `janela`**. The promotion changes underneath us, so a
 *    windowed key would make the resolver compute a key that was never created
 *    and the row would stand until retention swept it.
 *  - **Severity `atencao`**, never `critico`: nothing is down, and `critico`
 *    escalates out of the app.
 *  - **`params` are NUMBERS only** — `anuncio`, `reservado`, `disponivel`. No
 *    provider prose, no promotion body, no produto name.
 *
 * ---
 *
 * **`nfeUploadRejeitado`** (first producer: Shopee step 14, #1522 —
 * `apps/shopee/lib/shopee/nfe/avisoNfe.ts`) — the NF-e of a marketplace pedido
 * did not get through to the channel: refused by it, flagged by SEFAZ behind
 * it, not uploadable at all (an illegible or oversized XML), or not confirmed
 * after every attempt. Which outcomes raise it is decided by the producer's
 * own closed set, never by this enum.
 *
 *  - **The label says "not concluded", not "rejected"**, on purpose: several of
 *    the reasons are not a refusal (the channel never answered, the grant
 *    lapsed, the queue is switched off), and the per-reason `erro` fragment is
 *    what names the cause and the remedy.
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: pedidoId })`
 *    — ONE row per PEDIDO, never per NF-e document and with no `janela`: a
 *    replacement NF-e that lands must close the row the cancelled one opened,
 *    which a per-document key cannot do.
 *  - **Severity `atencao`**, never `critico`: the pedido cannot ship until
 *    someone acts, but nothing is down, and `critico` escalates out of the app.
 *  - **`params` are exactly `pedido`** (the display number) **and `erro`** (a
 *    lowercase pt-BR fragment with no trailing period, remedy first). Provider
 *    text reaches `erro` only for the reasons whose meaning is not ours to know
 *    in advance, and only after the producer's sanitizer — never an access key,
 *    a CNPJ or the XML. The provider's own code stays in the log; `motivo`
 *    carries the producer's kebab reason.
 *  - **Machine resolvers** (this docblock's own rule, above), each reporting a
 *    TRANSITION: the producer's recheck finding OUR note attached and valid
 *    (`nfe-validada`); the order cancelled, seen at the producer's pre-read or
 *    by the order import (`pedido-cancelado`); and the shipment written into
 *    `ESTADOS_FRETE_REMOVE_ESTOQUE` by either caller of the channel's
 *    frete transaction — the parcel moved, so the problem has ended
 *    (`frete-despachado`).
 *
 * ---
 *
 * **`despachoAutomaticoPendente`** (first producer: Shopee step 15b, #1744 —
 * `apps/shopee/lib/shopee/avisos/despachoAutomatico.ts`) — a package on a
 * channel where the SELLER must arrange the shipment within minutes reached
 * the automatic arrange, and the arrange did NOT happen for a reason a person
 * must act on: the NF-e is not validated yet, or the automation cannot decide
 * or complete the arrange by itself. Without a dispatch attempt the channel
 * cancels the order.
 *
 *  - **Name is CHANNEL-NEUTRAL on purpose** (the `estoqueAcimaDoDisponivel`
 *    rule above): the provider's own name for these channels has been renamed
 *    once already, a `tipo` is persisted and not free to rename, and `canal`
 *    already carries which channel raised it.
 *  - **Machine resolvers** (this docblock's own rule, above), each reporting a
 *    TRANSITION: the package arranged by anyone — our arrange, the operator's
 *    checkout, the channel itself — seen by the producer or by the shipment
 *    token either caller of the channel's frete transaction observes
 *    (`arranjado`); the invoice cleared while the package was still waiting to
 *    be arranged, class `nfe` only (`nfe-validada`); the shipment ended without
 *    an arrange (`envio-encerrado`); the order cancelled (`pedido-cancelado`).
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade, janela:
 *    classe })` with `entidade` = `<pedidoId>:<packageNumber>` — ONE row per
 *    PACKAGE per CLASS. Per package because the arrange, its refusal and its
 *    resolution are per package: a per-pedido row on a split order would be
 *    closed by the first package while the second is still blocked. `janela`
 *    is the CLASS (`nfe` | `manual`), not a time window: it is a finite pair
 *    the resolver recomputes, so the windowed-key trap above does not apply —
 *    and it is what makes the dangerous transition (the NF-e validated, then
 *    OUR arrange refused) open a NEW, unread row instead of repeating one the
 *    operator has already read. The inner `:` folds to `_`
 *    ({@link chaveDeAviso}); a `pedidoId` is fixed-length, so the fold cannot
 *    collide.
 *  - **Severity by CLASS** (per call site, as {@link severidadeAvisoSchema}
 *    allows): `nfe` ⇒ `atencao` — the routine state of a fresh order whose
 *    NF-e is not emitted yet, and `critico` on every such order would teach the
 *    team to ignore it; `manual` ⇒ `critico` — the automation could not arrange
 *    and the channel cancels the order unless a person acts (the
 *    `shopeePushSuspenso` reason: orders are lost otherwise).
 *  - **`params` are exactly `pedido`** (the display number) **and `situacao`**
 *    (a lowercase pt-BR fragment, remedy first, no trailing period — the
 *    `nfeUploadRejeitado.erro` shape); `motivo` carries the producer's kebab
 *    reason. ⚠️ No deadline param: a repeat REPLACES `params` wholesale, so a
 *    deadline known only to the run that read the order would be erased by the
 *    next repeat that did not read it.
 *
 * ---
 *
 * **`etiquetaComPrazo`** (first producer: Shopee step 15b, #1744 — the same
 * module) — the shipment of a pedido on a channel with a PRINT deadline is
 * arranged and not yet collected: the channel requires the label to be issued
 * and printed within 1 hour of the order's creation (Shopee announcement 1573,
 * channels 90011/90012 only — a subset of the auto-arrange channels).
 *
 *  - **Name is CHANNEL-NEUTRAL**, for the reason above.
 *  - **Machine resolvers**, each a TRANSITION: the shipment collected — the
 *    frete transaction's confirmed estado at or past `postado`, never
 *    `aguardandoPostagem` or `checkFinalizado` (`coletado`); the order
 *    cancelled or the dispatch denied (`pedido-cancelado`). ⚠️ Nothing observes
 *    a PRINT (the print agent answers 200 on a failed print), so the row closes
 *    on the collection, and the wording tells the operator so.
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: pedidoId })`
 *    — ONE row per PEDIDO, no `janela`: one checkout prints every package of
 *    the pedido.
 *  - **Severity `atencao`**: the arrange already happened, so the
 *    no-dispatch cancellation does not apply; missing the hour costs the rider's
 *    wait and the channel's delivery window.
 *  - **`params` are exactly `pedido`.** No deadline param, for the reason above:
 *    the wording states the rule ("1 hora após a criação do pedido") instead of
 *    an instant.
 *
 * ---
 *
 * **`reclamacaoAguardandoVendedor`** (Shopee step 17, #1525 — first producer
 * `apps/shopee/lib/shopee/devolucoes/avisoDevolucao.ts`) — a marketplace return
 * waits for the SELLER (answer the request, answer the buyer's offer, send
 * evidence), and the channel decides alone at its deadline (Shopee `faq 477`:
 * the refund is issued to the buyer).
 *
 *  - **Name is CHANNEL-NEUTRAL**, for the `estoqueAcimaDoDisponivel` reason
 *    above. ⚠️ And never `pedidoPrecisaDecisao`: that tipo is per PEDIDO, and
 *    step 8's sweep closes its rows — it would close a return's row too.
 *  - **Machine resolver** (this docblock's own rule, above): the Shopee return
 *    importer, when the return no longer waits for the seller — terminal,
 *    accepted, or the offer/evidence answered. It reports a TRANSITION of the
 *    importer's CONFIRMED state, never the mere arrival of a delivery.
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: returnSn })`
 *    — ONE row per RETURN (a pedido can carry several), no `janela`. The
 *    `entidade` is the return id ALONE: it is alphanumeric
 *    (`ehReturnSnShopee`), so the segment fold never touches it.
 *  - **`prazo`** = the provider's NEAREST seller-facing deadline among the
 *    pendências that hold, copied — never computed.
 *  - **`params` are exactly `pedido`** (the provider's order id, as displayed),
 *    **`devolucao`** (the return id) **and `pendencia`** — a
 *    {@link PENDENCIA_RECLAMACAO} CODE, never a fragment, so a wording fix in
 *    `mensagens.ts` is retroactive. `motivo` = the provider's raw status token.
 *  - **Severity `atencao`**: nothing is down; a missed deadline costs one
 *    order's refund, and `critico` escalates out of the app.
 *  - **`relogioEvento`** = the return's provider clock in µs plus its content
 *    revision (capped below one second), so it rises STRICTLY with every content
 *    change — `escreverAviso` drops an EQUAL clock — and the resolve passes the
 *    same value to `resolverAviso`, so a late, older resolve cannot close a
 *    newer row. ⚠️ Per-return µs: never compare it with another tipo's.
 *
 * ---
 *
 * **`anuncioCategoriaAlterada`** (#847 — producer
 * `apps/mercado-livre/lib/marketplace/anuncios/categoriaAnuncio.ts`, run by the
 * ML functions trigger `onAnuncioCategoriaAlterada`) — Mercado Livre moved a
 * listing to another category on its own (automatic recategorization, or a split
 * of its category tree), while the produto's ERP category still names the OLD
 * one. The ERP category is what selects the price list's formulas
 * (`formulasPorCategoria` — commission, frete) and the NF-e tax rules, and it is
 * never moved automatically, so only an operator can decide.
 *
 *  - **Name is CHANNEL-NEUTRAL**, for the `estoqueAcimaDoDisponivel` reason
 *    above; `canal` says which marketplace did it.
 *  - **Raised NARROWLY**: only when the produto's ERP category is
 *    `categorias/<the ML category the listing just left>` — the import names ERP
 *    categories after ML's, so that is the case where the commission lever is
 *    demonstrably stale. A curated, non-ML ERP category raises nothing. Not
 *    raised either when ML's own `percentage_fee` is identical for both
 *    categories at the listing's price and type — nothing to reprice — but
 *    then the row is still RECORDED, closed as `mesma-comissao`, because the
 *    ERP category is still stale: a closed row that no one reviewed
 *    (`mesma-comissao`, `anuncio-encerrado`, `anuncio-desvinculado`) keeps
 *    its `params.categoriaErpId` tracked, so a LATER move at a different
 *    commission raises even though `anterior` no longer names it. That memory
 *    lasts as long as the row: `sweepAvisosResolvidos` deletes it 90 days
 *    after the close.
 *  - **Machine resolvers** (this docblock's own rule, above), each a
 *    TRANSITION: the produto's ERP category becomes the listing's current ML
 *    category (`categoria-erp-alinhada` — the operator aligned it, or ML moved
 *    the listing back); the ERP category changed to anything else
 *    (`categoria-erp-alterada` — an operator reviewed it and chose); the fees
 *    turned out identical on a later move (`mesma-comissao`); the listing
 *    stopped being live (`anuncio-encerrado`) or its link was deleted
 *    (`anuncio-desvinculado`). ⚠️ Residual: an operator who deliberately keeps
 *    the old category while the commission differs leaves the row open — there
 *    is no dismiss button (see `avisoMeta.serverOwned`).
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: produtoId,
 *    janela: linkDocId })` — ONE row per LISTING LINK. A produto can carry two
 *    listings on one conta, each its own occurrence; the link id rides in its
 *    own segment (not concatenated into `entidade`), so the fold of one id can
 *    never shift a boundary into the other.
 *  - **`params`**: `anuncio` (the ML listing id), `categoriaErpId` +
 *    `categoriaMlId` (always), `categoriaErpNome` + `categoriaMlNome` (when
 *    resolvable), `comissaoCategoriaErpPct` + `comissaoCategoriaMlPct` (NUMBERS,
 *    only when ML answered both — a fee preview, never a promise).
 *  - **Severity `atencao`**: nothing is down — the listing sells — but every
 *    sale may be priced on the wrong commission. The RAISE carries no
 *    `relogioEvento`: ML sends no clock for a recategorization, and every
 *    decision is re-derived from the CURRENT link and produto, so replays
 *    converge without one. Only the `mesma-comissao` record passes one — our
 *    own observation time, in ms — because the shared resolver seeds a
 *    missing row only with a clock; a clockless raise is never blocked by it.
 *
 * ---
 *
 * **`shopeeKitReceitaDivergente`** (produced by step 19 (#1527), Shopee native
 * kits) — the composition of a kit produto changed in the ERP after its native
 * Shopee kit was created, and the kit on Shopee still carries the OLD recipe.
 * Shopee does not let a kit's components or quantities change (a quantity
 * change is answered 200 and silently ignored), and it derives the kit's stock
 * itself from that frozen recipe — so the stock it shows may be wrong. The
 * operator republishes first (if Shopee already holds the same composition, the
 * aviso closes by itself), else recreates the kit or puts the ERP composition
 * back. A recipe change never BLOCKS anything (Lucas, L4): this aviso is the
 * whole signal.
 *
 *  - **Name is Shopee-prefixed on purpose**, unlike the channel-neutral tipos
 *    above: the condition IS the channel's — only a Shopee native kit freezes
 *    its composition at create — and the wording names Shopee's own remedy.
 *  - **Key**: ONE row per (conta, KIT produto) — `chaveAvisoReceitaKitShopee`
 *    (`receitaKitShopee.ts`), no `janela`. A family kit with three divergent
 *    children is ONE aviso naming the three, never three avisos.
 *  - **Severity `atencao`**: the kit still sells, and `critico` escalates out of
 *    the app.
 *  - **`params` are ids only** — `kit` (the kit produto), `anuncio` (the Shopee
 *    `item_id`, or `—`), `vinculo` (the link doc id the recriar advice names, or
 *    `—`) and `variacoes` (the divergent children, sorted, joined by `, `). No
 *    produto name, no SKU, no provider prose.
 *  - **`urlInterna`** = the kit produto's page, `campo: 'componentesKit'`.
 *  - **Machine resolvers** (this docblock's own rule, above) — FIVE motivos,
 *    `MOTIVO_RESOLUCAO_RECEITA_KIT` (`receitaKitShopee.ts`), each reached
 *    through ONE shared open/resolve decision (`decidirAvisoDeReceitaKit`,
 *    same module) over the CURRENT recipes, never a blind resolve:
 *    `receita-igual-a-shopee` (the ERP recipe was edited back to what Shopee
 *    holds), `kit-recriado` (a create arm finished — criar, recriar or
 *    converter — or a superseded old kit was seen deleted while the new one
 *    matches), `republicado-igual` (a republish read the kit back equal to the
 *    ERP), `importado` (a re-import found the kit equal to the ERP) and
 *    `sem-kit-ativo` (no native kit of that produto still sells on the conta —
 *    deleted in Seller Centre and reverified, or removed by a recriar). The
 *    last one is what keeps a kit that no longer exists from leaving its aviso
 *    standing until retention.
 *  - **`relogioEvento`** = the latest commit time, in µs, of every document the
 *    decision read, so a decision computed from an older snapshot that lands
 *    late is dropped as stale instead of reopening or closing a newer row.
 *  - **Writer — step 9's kit import** (`apps/shopee`, `produtos/kitShopee.ts`):
 *    after writing a native kit it calls `reavaliarAvisoDeReceitaKit`
 *    (`@delfrance/data/admin/avisos`) ONCE for (conta, kit) with motivo
 *    `importado`. Before its writes it stamps the fingerprint on the kit-model
 *    rows it is about to merge, so the trigger its own produto writes fire
 *    already reads the new stamp. A child whose ERP recipe differs from the
 *    kit's while one of its rows on an active native kit carries a stamp other
 *    than the current fingerprint (an edit this aviso tracks) is KEPT
 *    (L10(2)): no recipe and no stamp is written for it, so the aviso stays
 *    open and the import reports `receita-divergente`.
 *  - **Writer — the native-kit create and republish** (`apps/shopee`,
 *    `kits/aplicarKit.ts`'s `criarKit` and `kits/republicarKit.ts`): each calls
 *    `reavaliarAvisoDeReceitaKit` ONCE for (conta, kit) AFTER its own stamps —
 *    motivo `kit-recriado` once a create's completion has stamped every child
 *    whose READ-BACK folded equal, `republicado-igual` once a republish has
 *    re-stamped the children its read-back found equal — never a blind
 *    resolve. A child whose read-back folds DISTINCT keeps a `null` (or its
 *    old) stamp, so that same decision OPENS the aviso naming it. An uncertain
 *    create (`incerto`) writes nothing at all, this decision included.
 *  - **Writer — the recriar, the converter, the re-verify and the listing
 *    pushes** (`apps/shopee`, `kits/recriarKit.ts`, `anuncios/reverificarAnuncio.ts`
 *    and `anuncios/pushAnuncio.ts`): the recriar and the converter call
 *    `reavaliarAvisoDeReceitaKit` ONCE for (conta, kit) as their last step, motivo
 *    `kit-recriado` — a recriar whose delete did not take leaves the old kit
 *    superseded and still selling, so its rows keep the aviso OPEN. The
 *    re-verify (the `reverificar-anuncio` route and the `reverificar:anuncio`
 *    CLI) and the code 16/27 push handlers call it after any write whose
 *    resulting `estadoAnuncio` is `removido` on a link whose `kitNativo` is
 *    `true` — through ONE shared gate, `reavaliarAvisoDeKitRemovido` — with
 *    motivo `kit-recriado`: the decision answers `sem-kit-ativo` by itself when
 *    no kit of the produto still sells, and `kit-recriado` only when the deleted
 *    kit was the superseded old one and the new kit folds equal. An ordinary
 *    listing never reaches it. No Shopee push reports a SELLER delete, so the
 *    operator's re-verify is how a Seller-Centre deletion closes this aviso.
 *  - **Writer — the produto trigger** (`apps/functions`): `onProdutoChanged`
 *    calls `avisarReceitaKitShopee` (`produtos/avisoReceitaKitShopee.ts`) LAST,
 *    behind a pure gate on the recipe fingerprint (an ordinary save reads
 *    nothing). For every (conta, kit) the saved produto's `variashopee` rows
 *    name, it hands the pair to `reavaliarAvisoDeReceitaKit` with motivo
 *    `receita-igual-a-shopee` and the event time as `agoraUs` (the staleness
 *    clock stays the decision's own) — it decides nothing itself and writes
 *    this tipo only through that shared decision. A produto DELETE is never a
 *    recipe change, so deleting the child that held the only divergent row
 *    leaves the aviso open; a later re-import, republish or recriar/converter
 *    can close it (a sibling's recipe edit re-evaluates the kit too, but with
 *    every sibling in step it keeps the aviso open for that sibling).
 *
 * ---
 *
 * **`anuncioForaDaSincronizacao`** (#1200 — first producer
 * `apps/mercado-livre/lib/marketplace/estoque/auditoriaNaoEnumerados.ts`, the
 * monthly link audit) — a LIVE anúncio that no automatic stock or price sync can
 * reach. Both senders' anchor queries enumerate family PARENTS carrying the conta
 * (`paiId == null` plus `integracoesComProduto` containing it), so a link on a
 * variation child, a produto whose `paiId` is neither null nor a usable id, or a
 * link whose produto no longer exists is never enumerated — and leaves no trace:
 * the sweep reports `completed` while that listing keeps selling at whatever stock
 * it last had.
 *
 *  - **Name is CHANNEL-NEUTRAL**, for the `estoqueAcimaDoDisponivel` reason
 *    above: the gap belongs to the parent-anchored query shape, not to Mercado
 *    Livre, and `canal` already carries which channel raised it.
 *  - ⚠️ **The audit's FOURTH finding never raises this tipo.** A produto that
 *    merely lost the conta from `integracoesComProduto` (class 2: a lost trigger
 *    event, or the cutover import, which fires none) is HEALED in place — the
 *    conta re-added under a guard that re-reads the links — and only logged. No
 *    human is needed for it, and an aviso nobody has to act on teaches the team
 *    to ignore the bell. {@link situacaoAnuncioForaDaSincronizacaoSchema} has no
 *    member for it, on purpose.
 *  - **Machine resolvers** (this docblock's own rule, above), both seen by the
 *    producer: (1) a COMPLETED monthly walk of that conta's links that no longer
 *    finds the produto, re-confirmed by a fresh read of that produto's links and
 *    of the produto itself before it resolves
 *    (`resolucaoMotivo: 'nao-encontrado-na-auditoria'`). ⚠️ A TRUNCATED walk
 *    (page cap, time budget, a cursor that stopped advancing) resolves NOTHING:
 *    there "not found" only means "not reached", and resolving on it would close
 *    a real row this month and re-raise it the next — and neither does a run
 *    whose listing of the open avisos came back past its cap. (2) The conta is no longer
 *    an active Mercado Livre integração (`resolucaoMotivo: 'conta-inativa'`):
 *    nothing walks its links any more, so resolver (1) can never fire for it,
 *    and without this its rows would stand until retention. ⚠️ Both judge
 *    MERCADO LIVRE state, so both act only on rows stamped
 *    `canal: 'mercadoLivre'`: the next channel to produce this tipo brings its
 *    own resolvers, and resolver (2) would otherwise close that channel's rows
 *    every month — its conta is never an ML integração.
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: produtoId })`
 *    — ONE row per PRODUTO, no `janela`. Every monthly walk recomputes the same
 *    id, so a finding that persists refreshes its row instead of opening a new
 *    one. ⚠️ The SHAPE is load-bearing: an aviso stores its conta and entidade
 *    only in its id, so the producer reads the open avisos once per run (the
 *    bell's own `resolvidoEm == null`) and finds its rows by PARSING the id —
 *    exactly `<tipo>:<conta>:<produto>`, the conta segment compared whole — so
 *    `conta` must stay the second segment, and the fold must keep every `:` out
 *    of a segment. `entidade` is the produtoId, never the ML item id: the
 *    route is built from it, and a produto relisted under a new item id keeps the
 *    row the operator already knows about. The `estoqueAcimaDoDisponivel` fold
 *    caveat applies (a dot and an underscore in a produtoId are one key).
 *  - **Severity `atencao`**: the rest of the catalogue syncs normally, the
 *    finding is a standing data defect seen once a month rather than an
 *    incident, and `critico` escalates out of the app.
 *  - **`params` are exactly `situacao`** — a
 *    {@link SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO} CODE, never a fragment, so a
 *    wording fix in `mensagens.ts` is retroactive — **`anuncio`** (the
 *    lexicographically SMALLEST live ML item id the walk saw for that produto —
 *    not the first seen, so a walk that meets the same listings in another order
 *    recomputes the same params and writes nothing; `''` when no link names one)
 *    **and `anuncios`** (how many live anúncios of that produto are in the
 *    situação, a NUMBER). `motivo` = `situacao`. A repeat replaces `params`
 *    wholesale, which is safe here: every walk recomputes all three.
 *  - **No `relogioEvento`, ever**: this is a periodic observation by a single
 *    scheduled writer, not an out-of-order provider event — there is no provider
 *    clock to compare, and the dedup id alone is the race guard (tier 0). No
 *    `prazo` either: nobody set a deadline.
 *  - **Route**: the produto page (`ROTAS_AVISO.produto`), where the link is
 *    re-pointed or the cadastro fixed — EXCEPT `produto-ausente`, which goes to
 *    the conta's channel page (`ROTAS_AVISO.canalMercadoLivre`): a produto that
 *    no longer exists has no page to open.
 *
 * ---
 *
 * **`lojaIntegradaTokenExpirando`** (Loja Integrada step 2, #1829 — producers in
 * `apps/loja-integrada/lib/lojaIntegrada/avisos/avisos.ts`) — the conta's
 * Personal Token nears the expiry date the operator copied from the Loja
 * Integrada painel. The help documents three months unless the store owner
 * renews it there, and an unrenewed token is revoked for good. A token stored
 * with NO expiry (the operator's explicit "o token não expira",
 * `tokenExpiraEmMs: null`) never raises it.
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId })` — deliberately **no
 *    `janela` and no `entidade`**: a new expiry date must refresh the SAME row,
 *    never mint a second one (the Shopee authorization-expiry rule).
 *  - **Severity `atencao`**, canal `lojaIntegrada`. In-app only.
 *  - **`params` are exactly `loja`** (the conta name), **`dias`** (a NUMBER:
 *    `0` on the last day, negative once the date has passed) **and `expiraEm`**
 *    (`YYYY-MM-DD`, the São Paulo civil date). A repeat replaces them, which is
 *    how `dias` stays current.
 *  - **`prazo`** = the stored expiry in µs — the date copied from the painel,
 *    never computed.
 *  - **`relogioEvento`: none.** Clockless, like the Shopee expiry sweep: the
 *    event is time passing, which no document write records.
 *  - **Raised for every Loja Integrada conta holding a token, active or not**:
 *    deactivating a conta in the ERP does not stop the token's clock.
 *  - **Machine resolvers** (this docblock's own rule, above): a validated save
 *    or renewal whose new date is more than 30 days away; a save, renewal or
 *    sweep that finds the token stored with no expiry (`token-sem-validade`);
 *    the removal of the token (`credencial-removida`); the daily sweep when
 *    more than 30 days remain or the conta holds no token
 *    (`credencial-removida`), and when the conta no longer exists as a Loja
 *    Integrada conta (`conta-removida`).
 *
 * ---
 *
 * **`lojaIntegradaReconexaoPendente`** (Loja Integrada step 2, #1829 — the same
 * module) — Loja Integrada refused the stored token (HTTP 401 or 403) and the
 * conta was PARKED: its flows stop until a valid token is saved.
 *
 *  - **Channel-specific, never `canalSemCredencial`**: the remedy differs (only
 *    the store owner can generate or renew the token, in the painel) and so does
 *    the consequence the sentence must state (order intake stops) — the
 *    `shopeeDesautorizado` choice.
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId })`.
 *  - **Severity `critico`**, canal `lojaIntegrada`, raised WITHOUT escalation:
 *    in-app only.
 *  - **`params` are exactly `loja` and `status`** (`401` | `403`).
 *  - **`relogioEvento`** = the commit time of the credential document, in µs
 *    (its `updateTime`, or the write's `writeTime`). Commit times on one
 *    document rise strictly, so a late raise from a park that lost to a newer
 *    save is dropped with no wall clock involved. ⚠️ Per-document µs: never
 *    compare it with another tipo's.
 *  - **Machine resolvers**: a validated save or renewal, and the removal of the
 *    token, each clocked by its own write; the daily sweep when the conta is not
 *    parked (clocked) or holds no token (clockless, `credencial-removida`), and
 *    when the conta no longer exists (clockless, `conta-removida`).
 *
 * ---
 *
 * **`lojaIntegradaImportacaoParada`** (Loja Integrada step 3, #1830 — producer:
 * the 5-minute order poller of `apps/loja-integrada`, step-3 PR 3-e) — the
 * poller could not read a conta's changed orders, repeatedly or in a way that
 * will not heal by itself, so orders placed in the store are not reaching the
 * ERP through the guaranteed intake path (D13).
 *
 *  - **Channel-specific**: the motivos and their remedies are this poller's
 *    own (a look-back the window sets, a window too large to drain, a filter
 *    the platform ignored), and the consequence the sentence states is the
 *    order intake.
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId })` — one row per conta.
 *  - **Severity `critico`**, canal `lojaIntegrada`, raised WITHOUT escalation:
 *    in-app only.
 *  - **`params` are exactly `loja`** (the conta name) **and `motivo`** — a
 *    {@link MOTIVO_IMPORTACAO_PARADA_LI} CODE, never a sentence, so a wording
 *    fix in `mensagens.ts` is retroactive.
 *  - **`relogioEvento`** = the µs commit time of the poll run's FIRST write to
 *    its poll document (the lease, or the refusal record). Every write there is
 *    preconditioned, so these clocks rise strictly across runs, and a late raise
 *    from a run whose lease was taken over is dropped. ⚠️ Per-document µs:
 *    never compare it with another tipo's.
 *  - **Never raised** for a parked conta (`lojaIntegradaReconexaoPendente` says
 *    that), an inactive conta, the read switch off, a busy lease or an absent
 *    importer.
 *  - **Machine resolvers**: the poller, on a clean run after a stored failure
 *    (clocked by that run's lease); the daily expiry sweep's orphan pass when
 *    the conta no longer exists (`conta-removida`, CLOCKED by the conta
 *    enumeration's read time, so a conta created after that read keeps its row).
 *    A row left open when the conta is deactivated stays open until the conta
 *    is reactivated and polls cleanly, or is deleted (a documented residue).
 *
 * ---
 *
 * **The four order-import tipos** (Loja Integrada steps 5 and 6, #1817 and
 * #1818 — producer: the order importer of `apps/loja-integrada`, PR 5-c). Shared
 * by all four:
 *
 *  - **Severity `atencao`**, canal `lojaIntegrada`, in-app only: each one is
 *    about one order or one shipping method, the order intake keeps running,
 *    and `critico` escalates out of the app.
 *  - **`params.loja`** is the conta name.
 *  - Raised on an import that WROTE the order and on one that found nothing to
 *    change alike — never on one that read an older observation than the
 *    pedido already holds. A retry after a crash between the pedido write and
 *    the avisos therefore still raises them.
 *
 * **`lojaIntegradaSituacaoDesconhecida`** — an order arrived with a situação
 * codigo the shared table (`SITUACOES_LI`, `situacaoPedidoLojaIntegrada.ts`)
 * does not know. The order is still imported, marked with the importer's own
 * error text (a new pedido at `error`, an existing one keeping its estado), so
 * nothing is lost while a developer adds the codigo to the table.
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: pedidoId })`
 *    — one row per pedido; `pedidoId` is the deterministic digest.
 *  - **`params` are exactly `loja`, `pedido`** (the order's numero, as text)
 *    **and `codigo`** (the unknown codigo, as received).
 *  - **`relogioEvento`** = the order's modification stamp in µs, as the import
 *    converted it, so a late import of an older observation can neither reopen
 *    nor close the row. ⚠️ Per-order µs: never compare it with another tipo's.
 *  - **Route**: the pedido (`ROTAS_AVISO.pedido`).
 *  - **Machine resolver**: the next import of that order with a KNOWN codigo,
 *    clocked by its stamp. Residue: a table that learns the codigo in a later
 *    release does not resolve a row by itself — the order's next change does;
 *    an order that never changes again keeps its row until retention.
 *
 * **`lojaIntegradaPedidoContestado`** — Loja Integrada shows the order's
 * payment contested: a dispute (`pagamento_em_disputa`), or a refund-type
 * codigo on a pedido whose stock removal was already applied —
 * `pedido_chargeback` and `pagamento_devolvido_sem_retorno` always, and
 * `pagamento_devolvido` only when the payment was CAPTURED (an uncaptured one
 * is a cancellation: the table's `cancelado`, which raises nothing).
 *
 *  - ⚠️ **What it holds is the paid re-check's, not the dispute overlay's.**
 *    The overlay blocks only for the incident origins listed as marketplace
 *    ones, and Loja Integrada is not among them. The re-check reads the
 *    order's live situação and, when it cannot, falls back to THIS row by id:
 *    while it is open, the checkout and the Melhor Envio label buy are
 *    REFUSED, and a label reprint or a generic label goes on only after the
 *    operator acknowledges the risk. The wording names those four actions, so
 *    nobody reads the row as a hold it is not — nor misses the one it is.
 *  - What the import did: on a dispute the pedido stays `pago` and its payment
 *    `em_disputa` (a hold, still counted as paid). On a refund-type codigo
 *    after a removal it KEPT the stored estado and payment status, because the
 *    goods may not have come back: an estado that reverts the removal would
 *    restock them. The row is where that refund is recorded. WITHOUT an applied
 *    removal the same codigo reverses the sale through the table and raises
 *    nothing.
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: pedidoId })`
 *    — one row per pedido; a later observation replaces `params`.
 *  - **`params` are exactly `loja`, `pedido` and `motivo`** — a
 *    {@link MOTIVO_PEDIDO_CONTESTADO_LI} CODE, never a sentence. `motivo` (the
 *    field) carries the same code.
 *  - **`relogioEvento`**: the order's modification stamp in µs, as above.
 *  - **Route**: the pedido.
 *  - **Machine resolver**: ANY later import of that order that does not raise
 *    this tipo resolves it, whatever its codigo, clocked by its stamp (an
 *    `obsoleto` import writes nothing, so it never resolves). That covers a
 *    dispute closed back to a paid codigo, a cancellation, and ⚠️ a refund-type
 *    codigo WITHOUT an applied removal: that import reverses the sale and raises
 *    nothing, so it closes an open `disputa` row, which must never stand beside
 *    a reversed pedido. So "still contested" is never
 *    `SituacaoLi.motivoContestacao !== null` — that field names the motivo a
 *    codigo raises WHEN it raises, and is non-null on the refund-type codigos
 *    either way. An import that raises again (a refund after a removal,
 *    following a dispute) replaces the row's `params` instead.
 *    Residue, accepted: a row raised BY a refund-type codigo after a removal
 *    stands until retention, because those codigos are FINAL in Loja Integrada,
 *    unless the situação is changed in the painel.
 *
 * **`lojaIntegradaPedidoHub`** — an order carries a hub marker (an
 * `id_anymarket`, a `PAGAMENTOEXTERNO` payment form, or the webhook receiver's
 * hint): it was injected through the platform's marketplace hub, and this
 * integration imports only the storefront's own orders (D5). No pedido and no
 * pagamento are written for it. Never expected; the row exists so a hub
 * switched on in the painel is seen instead of silently skipped.
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: pedidoId })`
 *    — the digest the pedido WOULD have; no pedido document exists.
 *  - **`params` are exactly `loja` and `pedido`** (the numero).
 *  - **`relogioEvento`**: the order's modification stamp in µs, as above.
 *  - **Route**: the conta page (`ROTAS_AVISO.canalLojaIntegrada`): there is no
 *    pedido page to open.
 *  - **Machine resolver**: the next import of that order without a marker
 *    (which then imports it), or one that finds it in a dead-sale codigo
 *    (cancelled or refunded: nothing is left to import), clocked by its stamp.
 *
 * **`lojaIntegradaFreteNaoSuportado`** — an order's shipping method is MAPPED
 * in the conta's `int_frete.mapa`, but to a target the import cannot route to:
 * the target document is missing or inactive, its tipo is not one the import
 * routes (Melhor Envio, motoboy, retirada na loja), or a Melhor Envio target
 * names no service. The order still imports, its freight on the conta's own
 * Loja Integrada `int_frete`, and the label step resolves it later. ⚠️ Raised
 * for neither a DELIBERATE `fob` or `outros` mapping (the label step routes
 * those) nor an UNMAPPED method (its `mapa` row is already the operator's
 * to-do).
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade:
 *    sha256Hex(chave) })` — one row per shipping method, where `chave` is its
 *    full `'<id>---<code>'` registration key, DIGESTED: {@link chaveDeAviso}
 *    folds `.`, `/`, `\`, `:`, `#`, brackets and whitespace into `_` while the
 *    `mapa` keeps the code verbatim, so two distinct keys would share one row,
 *    and a long code would overflow the document id.
 *  - **`params` are exactly `loja`, `formaEnvio`** (the `mapa` row's display
 *    name), **`chave`** (the raw key, so the operator can find the row)
 *    **and `motivo`** — a {@link MOTIVO_FRETE_NAO_SUPORTADO_LI} CODE.
 *  - **`relogioEvento`** = the µs `readTime` of the read the routing decided
 *    from: the target document's read when one was made (every raise has one —
 *    a missing target is a read too), else the conta's `int_frete` read, whose
 *    `mapa` held the key unmapped or did not hold it. This row records an
 *    observation of the mapping's and the target's STATE, not an order event.
 *    ⚠️ Never compare it with the order-clocked tipos above.
 *  - **Route**: the conta page, whose "Mapeamento do Frete" tab holds the row.
 *  - **Machine resolver**: the next import of an order with that key whose
 *    routing raises no aviso — routed to its target, mapped to `fob` or
 *    `outros`, or unmapped (a method with no usable key has no row to resolve)
 *    — clocked as above. ⚠️ NEVER clockless: the reprocess sweep runs inline
 *    beside the serial queue, so an import that read the `mapa` before the
 *    operator re-mapped the key could otherwise close the row a newer target
 *    read had just raised. So an import that finds NO Loja Integrada
 *    `int_frete` for the conta reads nothing by id, has no clock, and leaves
 *    the row alone.
 *    Residue, accepted: one observation spans two reads and carries the newer
 *    one's clock, so a raise whose `mapa` read predates a concurrent re-map
 *    stands until the key's next import; a row whose conta has lost its Loja
 *    Integrada `int_frete` stands until an import routes the key again; a key
 *    no later order uses stands until retention.
 *
 * ---
 *
 * **`lojaIntegradaPedidoPagoSemEndereco`** (Loja Integrada step 5, PR 5-c,
 * owner decisions 2026-10-19 and 2026-10-20) — a PAID Loja Integrada order (a
 * codigo the label step's paid re-check accepts) with a shipment arrived
 * carrying NO CEP at all (no delivery block, or a CEP absent, empty, blank or
 * the `-` placeholder for "nothing was sent"), is not a pickup, and the pedido
 * holds no endereço of its own. Such an import is REFUSED with a retryable
 * error — the platform may still fill the address — so the queue's backoff
 * and the reprocess sweep retry it; this row is raised only when those
 * attempts RAN OUT, from the notification pipeline's signal for a thrown
 * failure parked at its cap, beside an ERROR log line. Nothing of a refused
 * order was written: no pedido (or no update of it), no pagamento, no
 * cliente, no endereço. A present but INVALID CEP — a masked one included —
 * is never this tipo: the customer typed it and waiting never fixes it, so
 * that order is not refused — it imports without an endereço (its freight
 * amount, no carrier route) and raises nothing here, nor closes a row already
 * open (the resolver below).
 *
 *  - **Severity `critico`**, canal `lojaIntegrada`, raised WITHOUT escalation:
 *    in-app only, like the other two critical tipos of this channel. A paid
 *    sale with no address to ship to is one nobody ships.
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: pedidoId })`
 *    — one row per pedido; `pedidoId` is the deterministic digest (the pedido
 *    may not exist yet).
 *  - **`params` are exactly `loja` and `pedido`** (the order's numero, as
 *    text).
 *  - **`relogioEvento`** = the order's modification stamp in µs, as the
 *    exhausted run's import converted it — per-order µs, the clock of the
 *    order-keyed tipos above: never compare it with another tipo's.
 *  - **Route**: the conta page (`ROTAS_AVISO.canalLojaIntegrada`): on a first
 *    import there is no pedido page to open.
 *  - **Machine resolver**: the next import of that order after which the
 *    pedido has a delivery endereço (one it already stores, never
 *    overwritten, or one the import stored from a readable CEP under the
 *    pedido's cliente), or its shipping method now maps to a pickup, or the
 *    order is no longer paid (owner decision, 2026-10-20) — decided from the
 *    snapshot the import's winning write decided from, and clocked by its
 *    stamp, so a late import of an older observation can neither close nor
 *    reopen the row. ⚠️ Nothing else closes it. A CEP the endereço builder
 *    cannot read gets past the no-CEP check but stores no endereço: that
 *    import leaves the row OPEN, with no write to it — the pedido imports
 *    with no endereço and no carrier route, and the operator still has an
 *    address to fix. So do a readable CEP whose buyer has no valid document
 *    (no cliente to store the endereço under, so none is stored) and an
 *    observation that carries no shipment. The wording says the row closes
 *    once the pedido has its delivery endereço, becomes a pickup or is no
 *    longer paid, and the runbook says to check that the CEP has 8 digits
 *    while it stays open.
 *    ⚠️ UNVERIFIED (D17: no capture shows it): that filling the address in the
 *    painel bumps the order's modification stamp, so the poller picks the
 *    order up again. The parked row is terminal, so if it does not, nothing
 *    re-imports the order; the wording says "should" and names the fallback (a
 *    developer checks the parked notification). Residue, accepted: an order
 *    nobody edits again keeps its row until retention.
 *
 * ---
 *
 * **`lojaIntegradaReversaoComEtiqueta`** (Loja Integrada step 5, PR 5-c, owner
 * decision 2026-10-19) — Loja Integrada REVERSED an order (a cancellation, a
 * refund, a chargeback or a refund without return) whose pedido already holds
 * a bought label (`freteInicial.printLabelId`). The import applies the
 * situação exactly as the table says — the reversal (and the stock sync's
 * restock) for a cancellation, the "keep both" arm with the contestado row for
 * a refund after an applied removal — and neither the label nor an NF-e is
 * cancelled by it: this row tells the operator to cancel both before the
 * parcel ships.
 *
 *  - **Severity `atencao`**, canal `lojaIntegrada`, in-app only: it is about
 *    one order, and the intake keeps running.
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: pedidoId })`
 *    — one row per pedido, apart from the `lojaIntegradaPedidoContestado` row
 *    the same refund may raise.
 *  - **`params` are exactly `loja`, `pedido` and `motivo`** — a
 *    {@link MOTIVO_REVERSAO_COM_ETIQUETA_LI} CODE naming the reversal, never a
 *    sentence. `motivo` (the field) carries the same code.
 *  - **`relogioEvento`**: the order's modification stamp in µs, per-order like
 *    the order-keyed tipos above.
 *  - **Route**: the pedido (`ROTAS_AVISO.pedido`), where the label is.
 *  - **Machine resolver**: ANY later import of that order that does not raise
 *    this tipo — the platform reopened the sale, or the pedido no longer holds
 *    a label — clocked by its stamp (an `obsoleto` import writes nothing).
 *    Residue, accepted and said in the wording: the reversal codigos are FINAL
 *    in Loja Integrada, so a row usually stands until retention unless the
 *    situação is changed in the painel; no import observes the label being
 *    cancelled.
 *
 * ---
 *
 * **`lojaIntegradaRastreioDivergente`** (Loja Integrada step 7 — producer:
 * `apps/loja-integrada/lib/lojaIntegrada/rastreio/avisosRastreio.ts`, raised by
 * the status write-back run) — a freight transition the ERP recorded (a posting,
 * a delivery, a pickup awaiting the buyer) was NOT reflected in Loja Integrada as
 * it should have been, or was reflected over something a person must look at:
 * the order is unpaid, stopped or in an unknown situação there, LI is ahead or
 * sideways, LI already holds another tracking code, the ERP's code or envio
 * cannot be sent, the write was refused or read back different, or a status set
 * in the instant before ours was overwritten.
 *
 *  - **Severity `atencao`**, canal `lojaIntegrada`, in-app only — except two
 *    `critico` cases. `situacao-sobrescrita` over a codigo the write-back never
 *    writes onto (a dispute, a cancellation request, a cancellation, a refund, a
 *    chargeback): the buyer's request or the provider's hold was erased and the
 *    buyer may already have the "sent" e-mail. That motivo is raised only when
 *    the write-back's own table would have REFUSED the overwritten codigo; a
 *    compatible intermediate step is a log line, not an aviso. And
 *    `situacao-bloqueada` at `cancelamento_solicitado` (1019): the buyer asked
 *    to cancel an order the ERP already shipped or delivered, and the parcel
 *    may still be stopped. Every other blocked or unpaid situação stays
 *    `atencao`.
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: pedidoId })` —
 *    one row per pedido, whatever the motivo.
 *  - **`params` are `loja`, `pedido` (the order `numero`) and `motivo`** — a
 *    {@link MOTIVO_RASTREIO_DIVERGENTE_LI} CODE, never a sentence — plus
 *    `situacao` (a situação CODIGO, rendered through `ROTULO_SITUACAO_LI`) for
 *    the five situação motivos, `estado` (the ERP freight estado) for
 *    `transicao-lateral` and `situacao-nao-paga`, and `status` (the HTTP status,
 *    a NUMBER) for `escrita-recusada`. `motivo` (the field) carries the code too.
 *  - **`relogioEvento`**: the freight EVENT's own clock in µs (the source row's
 *    ms stamp, converted once): an older event can neither reopen nor close a
 *    newer row. ⚠️ Per-pedido µs: never compare it with another tipo's.
 *  - **Raised only by a run whose write decision was `on`** — never under
 *    dry-run, outside the canary list or with the valve off: the window's
 *    replay raises it then, or writes.
 *  - **Route**: the pedido (`ROTAS_AVISO.pedido`).
 *  - **Machine resolvers**: a later CLEAN run for the same pedido under `on`
 *    (the write landed and was read back, or Loja Integrada already showed
 *    everything), clocked by its event — so a `transicao-lateral` raised because
 *    LI was ahead closes itself at the ERP's own later delivery run; and the
 *    expiry sweep's orphan pass once the conta is gone. Residue, accepted: a row
 *    whose pedido has no later event stands until an operator resolves it.
 *
 * ---
 *
 * **`amazonReconexaoPendente`** (Amazon step 2, #1926 — producers in
 * `apps/amazon/lib/amazon/avisos/avisos.ts`) — the Login with Amazon (LWA)
 * token endpoint refused the conta's CURRENT refresh token (`invalid_grant`, or
 * a 401/403 with no LWA code) and the conta was PARKED: its flows stop until an
 * operator reconnects it.
 *
 *  - **Channel-specific, never `canalSemCredencial`**: the remedy is the
 *    channel's own — a new consent through the conta's connect panel in the
 *    ERP; Seller Central's own reauthorize button is not supported — the
 *    `lojaIntegradaReconexaoPendente` choice.
 *  - **Never raised for an app-secret refusal** (`invalid_client`,
 *    `unauthorized_client`): that is `amazonSegredoLwaRecusado`, which parks
 *    nothing.
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId })`.
 *  - **Severity `critico`**, canal `amazon`, raised WITHOUT escalation: in-app
 *    only.
 *  - **`params` are exactly `loja`** (the conta name) **and `status`** (the
 *    refusing HTTP status, a NUMBER); `motivo` = the LWA code (`invalid_grant`),
 *    or `null` when the refusal carried none.
 *  - **`relogioEvento`** = the commit time of the credential document, in µs
 *    (the park's `writeTime`, or the document's `updateTime`). Commit times on
 *    one document rise strictly, so a late raise from a park that lost to a
 *    newer consent is dropped with no wall clock involved. ⚠️ Per-document µs:
 *    never compare it with another tipo's.
 *  - **Machine resolvers**: a consent (the OAuth callback, clocked by its
 *    credential write's `writeTime`); the daily sweep when the conta is not
 *    parked (clocked by the document's `updateTime`) or holds no credential
 *    (clocked by the snapshot's `readTime` — ⚠️ never clockless, or a park
 *    committed after that read would lose its open row for good); and the
 *    sweep's orphan pass when the conta no longer exists as an Amazon conta.
 *
 * ---
 *
 * **`amazonReautorizacaoExpirando`** (Amazon step 2, #1926 — the same module) —
 * the seller's authorization of the app nears its 365-day limit
 * (`reautorizarAteAmazon`, in `contaAmazon.ts`: São Paulo civil days from OUR
 * callback's code exchange). Past it, Amazon refuses the conta's refresh token.
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId })` — deliberately **no
 *    `janela`**: a reconnect moves the date, and the new date must refresh the
 *    SAME row, never mint a second one (the Shopee authorization-expiry rule).
 *  - **Severity `atencao`**, canal `amazon`. In-app only.
 *  - **`params` are exactly `loja`** (the conta name), **`dias`** (a NUMBER of
 *    São Paulo civil days: `0` on the date, negative once it has passed) **and
 *    `expiraEm`** (`YYYY-MM-DD`, the São Paulo civil date). A repeat replaces
 *    them, which is how `dias` stays current.
 *  - **`prazo`** = that date, in µs. ⚠️ The one COMPUTED deadline among the
 *    `prazo`s: nothing this integration reads from Amazon carries the expiry,
 *    only the documented rule, so the producer applies the rule to our own
 *    authorization clock. Calendar days only — no business-day rule to guess.
 *  - **`relogioEvento`: none.** Clockless, like the Shopee expiry sweep: the
 *    event is time passing, which no document write records.
 *  - **Raised for every Amazon conta holding a credential, active or not**:
 *    deactivating a conta in the ERP does not stop Amazon's clock.
 *  - **Machine resolvers**: a consent (the new date is 365 days away); the daily
 *    sweep when more than 30 days remain or the conta holds no credential; and
 *    the sweep's orphan pass when the conta no longer exists.
 *
 * ---
 *
 * **`amazonSegredoLwaExpirando`** (Amazon step 2, #1926 — the same module) — the
 * APPLICATION's LWA client secret nears the rotation deadline the operator
 * recorded (`AMAZON_LWA_SEGREDO_EXPIRA_EM`, a São Paulo `YYYY-MM-DD`, set at the
 * same rollout that installs each new secret). Amazon expires the secret on a
 * 180-day rotation, and an expired secret stops every conta's exchanges.
 *
 *  - **Per APPLICATION, not per conta**: the secret is the app's. Key
 *    `chaveDeAviso({ tipo })` — ONE row for the whole channel, no `conta`.
 *  - **Severity `atencao`**, canal `amazon`. In-app only.
 *  - **`params` are `dias` and `expiraEm`**, the shapes of
 *    `amazonReautorizacaoExpirando` — **both ABSENT when the date is unrecorded
 *    or invalid**: the aviso is still raised then, saying the deadline is
 *    unknown, because an unknown deadline is the riskier state.
 *  - **`prazo`** = the recorded date, in µs (copied from the environment, never
 *    computed); `null` when unrecorded.
 *  - **`relogioEvento`: none** (clockless: time passing).
 *  - **Route**: the conta LIST (`ROTAS_AVISO.canalAmazonLista`): no conta page
 *    owns it. The remedy is a deploy (the wording's `runbook`), not an in-app
 *    action.
 *  - **Evaluated only while the read switch is `on`** (`AMAZON_CHAMADAS`):
 *    before the cutover the legacy app owns the secret, and its deadline is
 *    tracked by hand.
 *  - **Machine resolver**: the daily sweep when more than 30 days remain.
 *    A row left open when the read switch goes back off (an incident or a
 *    rollback) is neither refreshed nor resolved — the sweep skips the secret
 *    while the switch is off — so its `dias` stays frozen at the last sweep's
 *    value until the switch is `on` again and the sweep re-evaluates it (a
 *    documented residue).
 *
 * ---
 *
 * **`amazonSegredoLwaRecusado`** (Amazon step 2, #1926 — the same module) — the
 * LWA token endpoint refused OUR application's credentials (`invalid_client` or
 * `unauthorized_client`): a wrong, expired or rotated client secret, or a client
 * id that does not match it. Every conta's exchange fails the same way until the
 * secret is fixed.
 *
 *  - **Never parks**: the fault is the application's, not a seller's. Parking
 *    would stop every conta for a fix that needs no reconnect, and staying
 *    silent would hide an outage — which is why this tipo exists.
 *  - **Per APPLICATION**: key `chaveDeAviso({ tipo })`, no `conta`.
 *  - **Severity `critico`**, canal `amazon`, raised WITHOUT escalation: in-app
 *    only.
 *  - **`params`: none.** `motivo` = the LWA code (`invalid_client` |
 *    `unauthorized_client`).
 *  - **`relogioEvento`: none** — deliberately clockless: the refusal repeats on
 *    every exchange, so a lost race in either direction heals at the next one.
 *  - **Route**: the conta LIST (`ROTAS_AVISO.canalAmazonLista`).
 *  - **Machine resolver**: any successful LWA exchange — the callback's code
 *    exchange or an access-token refresh: the secret just worked. No exchange
 *    happens while the read switch is off or while no Amazon conta exists, so
 *    a row raised before either stays open until the next accepted exchange (a
 *    documented residue: without an exchange the refusal cannot be re-checked).
 *
 * ---
 *
 * **`amazonImportacaoParada`** (Amazon step 4, #1929 — producer: the 15-minute
 * backstop poll of `apps/amazon`, `lib/amazon/pedidos/pollPedidos.ts`) — the
 * poll could not list a conta's changed orders, repeatedly or in a way that
 * will not heal by itself. The push path may still deliver orders, but the poll
 * is the GUARANTEED intake path: whatever push misses no longer reaches the
 * ERP.
 *
 *  - **Channel-specific**: the motivos and their remedies are this poll's own
 *    (a missing order-role grant, two contas on one seller, a look-back the
 *    window sets), the `lojaIntegradaImportacaoParada` choice.
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId })` — one row per conta.
 *  - **Route**: the conta page (`ROTAS_AVISO.canalAmazon`), where the reconnect
 *    panel lives; per conta, unlike the two per-app tipos routed to the list.
 *  - **Severity `critico`**, canal `amazon`, raised WITHOUT escalation: in-app
 *    only.
 *  - **`params` are exactly `loja`** (the conta name) **and `motivo`** — a
 *    {@link MOTIVO_IMPORTACAO_PARADA_AMAZON} CODE, never a sentence, so a
 *    wording fix in `mensagens.ts` is retroactive.
 *  - **`relogioEvento`** = the µs commit time of the poll run's FIRST write to
 *    its poll document (the lease, or the refusal record). Every write there is
 *    preconditioned, so these clocks rise strictly across runs, and a late raise
 *    from a run whose lease was taken over is dropped. ⚠️ Per-document µs:
 *    never compare it with another tipo's.
 *  - **Raised only once the write that stored its count LANDED**, at a per-motivo
 *    threshold of consecutive counted failures (1 for what never heals by
 *    itself, 2 for a malformed answer, 4 — one hour — for what may).
 *  - **Never raised** for a parked conta (`amazonReconexaoPendente` says that),
 *    an app-secret refusal (`amazonSegredoLwaRecusado`), an inactive or
 *    unconnected conta, the read switch off, a busy lease or an absent
 *    importer.
 *  - **Machine resolvers**: the poll, on a clean run after a stored failure
 *    (clocked by that run's lease); the daily expiry sweep's orphan pass when
 *    the conta no longer exists (`conta-removida`, CLOCKED by the conta
 *    enumeration's read time, so a conta created after that read keeps its
 *    row). A row left open when the conta is deactivated stays open until the
 *    conta is reactivated and polls cleanly, or is deleted (a documented
 *    residue: the enumeration lists inactive contas, and the poll skips them).
 *
 * ---
 *
 * **`amazonPedidoPrecisaAtencao`** (Amazon steps 5, 7 and 15, #1931, #1933 and
 * #1939 — producer in `apps/amazon/lib/amazon/avisos/avisos.ts`, called by the
 * order import and, from step 15's PR 15-c, for the two scheduling motivos, by
 * the Easy Ship scheduling task) — one Amazon order needs a person, for one of the
 * {@link MOTIVO_PEDIDO_AMAZON} reasons. Only a reason a later import can see END
 * is a member: a permanent fact of an order (fulfilled by Amazon, a zero value,
 * a cancellation after shipment, a split or divergent payment, a possible
 * refund) is a pedido INCIDENTE instead, on the pedido's Incidentes tab, because
 * this collection has no dismiss button and such a row would stand until
 * retention.
 *
 *  - **Channel-specific**: the motivos and their remedies (Seller Central, the
 *    pedido's lines, the pickup) are this import's own.
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: orderId,
 *    janela: motivo })` — ONE row per (order, motivo): two motivos of one order
 *    are two rows, each closed by its own resolver. `entidade` is Amazon's order
 *    id (digits and dashes, which the segment fold leaves alone); `janela` is the
 *    MOTIVO, a finite set the resolver recomputes, never a time window.
 *  - **Severity per motivo** (per call site, as {@link severidadeAvisoSchema}
 *    allows), canal `amazon`, every raise WITHOUT escalation (in-app only, the
 *    channel's convention): listed with each motivo below.
 *  - **`params` are exactly `pedido`** (Amazon's order id — the ONE value the
 *    wording prints) **and `motivo`** — a {@link MOTIVO_PEDIDO_AMAZON} CODE,
 *    never a sentence, so a wording fix in `mensagens.ts` is retroactive. The
 *    `motivo` field carries the same code. No buyer datum, no price.
 *  - **`relogioEvento`** = a FIRESTORE commit or read time in µs, never the
 *    order's own clock: the commit time of the import's pedido write, or the
 *    read time of the snapshot an import that wrote nothing decided from. The
 *    import re-derives an order on an EQUAL order clock, and `escreverAviso` /
 *    `resolverAviso` drop an equal clock, so an order-clocked resolve would be
 *    lost. ⚠️ Per-pedido timeline: never compare it with another tipo's.
 *  - **Route**: the pedido (`ROTAS_AVISO.pedido`).
 *  - **Never raised or resolved** by an import that read an older observation
 *    than the pedido already holds: that import writes nothing at all.
 *  - **Machine resolvers** — per motivo, the import of that order that sees the
 *    condition END, clocked as above — with each motivo's severity and residue:
 *     - `divergencia-itens` — **critico**. The lines or the order money Amazon
 *       sends differ from those of an approved pedido, or a line was cancelled
 *       on an order still to ship: the import kept the stored lines and blocked
 *       the pedido. Resolver: the import that finds the lines agreeing again,
 *       or the lines `congelado` (an operator edited them). Residue: the
 *       operator's edit is seen only at the order's next import, so an order
 *       Amazon never updates again keeps its row until retention.
 *     - `logistica-desconhecida` — **critico**. Amazon sent no usable
 *       `fulfilledBy`, so the import cannot tell who ships the order. Resolver:
 *       the import that reads one, or one that reads the order `CANCELLED` (a
 *       cancelled order needs no shipper). Residue: an order Amazon never updates again
 *       keeps its row until retention.
 *     - `aceitar-cancelamento` — **critico**. A PRINTED pedido was moved to
 *       `cancelado` by a buyer cancellation request: the operator must accept
 *       the cancellation in Seller Central. Later also raised by the NF-e upload
 *       and the label steps when they refuse an order with an open request.
 *       Resolver: the cancellation executed (Amazon `CANCELLED`), no request
 *       left, or Amazon `SHIPPED` (the order left; nothing remains to accept).
 *       Residue: an order Amazon never updates again keeps its row until
 *       retention.
 *     - `cancelado-so-no-erp` — **critico**. The stored pedido is `cancelado`
 *       while Amazon's order is still to ship (`UNSHIPPED` /
 *       `PARTIALLY_SHIPPED`) with no open request: the seller declined the
 *       request, or the ERP cancelled on its own. The operator reopens the
 *       pedido or cancels the order in Seller Central — never the import, whose
 *       ladder never moves a `cancelado` back. Resolver: Amazon `CANCELLED` or
 *       `SHIPPED`, or an import that finds the stored estado no longer
 *       `cancelado`. Residue: a reopen is seen only at the order's next import,
 *       so an order Amazon never updates again keeps its row until retention.
 *     - `status-desconhecido` — **atencao**. A fulfillment status the import
 *       does not know: a new pedido is created at the import's own error, an
 *       existing one keeps its estado. Resolver: the import that reads a known
 *       status. Residue: a status a later release learns does not resolve the
 *       row by itself — the order's next import does; an order Amazon never
 *       updates again keeps its row until retention.
 *     - `cancelamento-solicitado` — **atencao**. The buyer asked to cancel a
 *       pedido not yet printed; its estado is unchanged, and the seller decides
 *       in Seller Central. Resolver: no request left, the cancellation
 *       executed, or an import that finds the pedido printed while the request
 *       is open (it raises `aceitar-cancelamento` instead). Residue: an order Amazon never updates again keeps its row
 *       until retention.
 *     - `pacote-status-desconhecido` — **atencao**. A package status the freight
 *       import does not know, or a package without a reference: its freight
 *       estado was not moved. Resolver: every package token known and keyed.
 *       Residue: an order Amazon never updates again keeps its row until
 *       retention.
 *     - `coleta-cancelada` — **atencao**. The carrier pickup was cancelled — the
 *       pickup, not the order. Resolver: no package `LABEL_CANCELLED` left, or
 *       the order `CANCELLED`. Residue: an order Amazon never updates again
 *       keeps its row until retention.
 *     - `dimensoes-ausentes` — **critico**. Amazon refused to schedule the
 *       Easy Ship pickup because the listing lacks dimensions or weight: the
 *       operator fixes the listing in Seller Central and prints the label
 *       again. RAISED only by the Easy Ship scheduling task (step 15, from PR
 *       15-c), never by an import. Resolver: any import whose read shows
 *       scheduling has ENDED — a package scheduled or later
 *       (`PENDING_PICK_UP` / `PENDING_DROP_OFF` and up), the goods out, the
 *       pickup cancelled after it existed, or the order `SHIPPED` or
 *       `CANCELLED` (an import of an order still to schedule neither resolves
 *       it nor reads its key); and, from PR 15-c, the scheduling task when it
 *       schedules (or reads the order already scheduled), and the import that
 *       moves the pedido into a cancelled sale, which SEEDS a resolved row, so
 *       a task raise racing the cancellation is dropped.
 *       Residue: a raise landing after a newer import's read found no row
 *       opens a stale row (an import resolves only rows that exist), closed by
 *       the order's next import; and a schedule made by a PRINT or in Seller
 *       Central, which writes no aviso and is seen only at the order's next
 *       import — within the poll's 15 minutes if scheduling moves the order's
 *       clock, else at the pickup — so the row stays open after the remedy
 *       worked until then.
 *     - `agendamento-recusado` — **critico**. Amazon refused to schedule the
 *       Easy Ship pickup for any other reason (its code is logged, never
 *       shown: the `params` stay `pedido` + `motivo`), a slot refusal that
 *       persisted through every retry included: the operator checks the
 *       listing's weight and dimensions and the order's deadline, and
 *       schedules the pickup in Seller Central. RAISED only by the Easy Ship
 *       scheduling task (from PR 15-c), never by an import. Resolver: the same as
 *       `dimensoes-ausentes`'s. Residue: the same as `dimensoes-ausentes`'s.
 *  - **The conta-wide residue**: a DELETED conta's per-pedido rows have no
 *    resolver at all. The expiry sweep's orphan pass closes per-CONTA tipos
 *    only, and this tipo is deliberately NOT among them: the pass resolves every
 *    open row of a listed tipo whose id it does not compute, so listing this one
 *    would close every live pedido's row every day.
 *
 * ---
 *
 * **`amazonContaPrecisaAtencao`** (Amazon step 5, #1931 — producer in
 * `apps/amazon/lib/amazon/avisos/avisos.ts`, called by the order import,
 * from step 12 by the stock sync and from step 13 by the price push) — an
 * Amazon conta's own setup needs a person, as seen while importing its orders,
 * syncing its stock or pushing its prices. One of the
 * {@link MOTIVO_CONTA_AMAZON} reasons.
 *
 *  - **A tipo of its own, apart from `amazonPedidoPrecisaAtencao`**: this one IS
 *    in the expiry sweep's orphan pass, and its keys name no order, so the pass
 *    computes every one of them (one per motivo) for every listed conta
 *    (`conta/expiracaoSweep.ts`).
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, janela: motivo })` — no
 *    `entidade`; ONE row per (conta, motivo).
 *  - **Severity `atencao`** for every motivo, canal `amazon`, in-app only: the
 *    orders keep importing.
 *  - **`params` are exactly `motivo`** — a {@link MOTIVO_CONTA_AMAZON} CODE; the
 *    `motivo` field carries the same code. The route names the conta, so the
 *    wording prints no value.
 *  - **`relogioEvento`** = the µs read time of the raiser's own Firestore read:
 *    for the two import motivos, the import's UNCACHED conta read; for the five
 *    stock and the four price motivos, the read each bullet below names — a
 *    server read time, the timeline the orphan pass's conta enumeration shares
 *    — never an order's clock: one row gathers observations from many orders
 *    and SKUs, whose clocks do not compare. ⚠️ Never compare it with another
 *    tipo's.
 *  - **Route**: the conta page (`ROTAS_AVISO.canalAmazon`).
 *  - **Machine resolvers** — per motivo, clocked as above — with each motivo's
 *    severity and residue:
 *     - `conta-sem-operacao` — **atencao**. The conta names no operação, so its
 *       pedidos import without one (the import fills it once the conta has
 *       one). Resolver: the next import whose conta read finds an operação.
 *       Residue: a conta that imports no order after the fix keeps its row until
 *       its next import.
 *     - `intermediador-divergente` — **atencao**. The marketplace document
 *       Amazon names on an order does not match the conta's own document.
 *       Resolver: the next import whose verdict clears it. Residue: Amazon drops
 *       that document once an order ships, so a conta whose later orders carry
 *       none keeps its row until one does.
 *     - `estoque-sem-deposito` — **atencao**. The conta names no depósito, so no
 *       quantity can be computed and none of its listings' stock is sent.
 *       RAISED only by the 5-minute stock tick, on the conta's transition to
 *       "no depósito" (the flag on its stock sync document), clocked by the
 *       tick's read of that document; the stock tasks only log it, so a batch
 *       of tasks never writes one row per task. Resolver: the first tick that
 *       finds a depósito again (the reverse transition), clocked the same way.
 *       Residue: the tick walks ACTIVE contas only, so a conta deactivated while
 *       flagged keeps its row until it is active again with a depósito, or is
 *       deleted.
 *     - `estoque-deposito-sem-linhas` — **atencao**. The daily stock reconcile
 *       sent NOTHING because the depósito holds no estoque row for a
 *       catalogue-scale share of the conta's listings (a wrong or emptied
 *       depósito would publish zero for all of them), or because the conta's
 *       depósito changed between the reconcile's walk and its send. RAISED by
 *       the reconcile's decision, clocked by the run's FIRST read, and by the
 *       reconcile's feed send when the depósito changed, clocked by that send's
 *       read of the stock feed lease. Resolver: the next COMPLETED reconcile
 *       under the bound, clocked by its first read. Residue: a truncated run
 *       resolves nothing, so the row waits for a completed one (once a day).
 *     - `estoque-vinculos-recusados` — **atencao**. A reconcile refused at least
 *       one listing link a person must fix — a SKU two live produtos claim, a
 *       SKU with no live produto, a child link carrying its parent's SKU or
 *       ASIN, or a parent pointer that cannot be checked — and those listings
 *       keep selling at their last quantity. A unit with variations is NOT one
 *       (Amazon step 9): a family's parent link sells nothing of its own and is
 *       kept on purpose, so that refusal is only counted under its own key.
 *       RAISED by the reconcile's close when its run counted one, clocked by the
 *       run's first read. Resolver: a COMPLETED run that counted none, clocked
 *       the same way. Residue: which SKUs were refused is in the run's log line
 *       only, never on the row; a truncated run resolves nothing.
 *     - `estoque-recusado-pela-amazon` — **atencao**. Amazon rejected a stock
 *       update of at least one listing, which keeps its previous quantity.
 *       RAISED by the stock patch task on an `INVALID` answer (clocked by its
 *       write-back's read of the link docs), by a stock feed's result when its
 *       report rejects a SKU (clocked by the outcome clock the feed record
 *       stores), and by a completed reconcile that counted a rejected listing
 *       still out of sync (clocked by the run's first read). Resolver: a
 *       COMPLETED reconcile that counted no such listing. Residue: a stored
 *       rejection on a listing already in sync is stale and never counted, so it
 *       cannot hold the row open; the rejected SKUs are on each link doc's stock
 *       outcome and in the log, never on the row; a truncated run resolves
 *       nothing.
 *     - `feed-estoque-falhou` — **atencao**. A stock feed failed or could not be
 *       confirmed: Amazon ended it `FATAL` or `CANCELLED`, it was abandoned or
 *       overdue, the answer to its submission was lost, Amazon refused the
 *       submission or its document, its build ran out of time, or the automatic
 *       reconcile a failure requests was refused by its once-a-day guard. NEVER
 *       raised for a report's per-SKU errors (those are
 *       `estoque-recusado-pela-amazon`, so one listing Amazon keeps rejecting
 *       cannot hold this row open). RAISED by the feed's send, result, deadline
 *       and recovery paths, each clocked by its own Firestore read (a feed's
 *       outcome by the clock its record stores, the same on every retry). A slow
 *       feed raises nothing. Resolver: a stock feed Amazon ends `DONE`, or a
 *       COMPLETED reconcile with no drift while the conta's stock feed lease
 *       shows fewer than three consecutive failures and no unconfirmed
 *       submission. Residue: while the feeds keep failing (three in a row) or a
 *       submission stays unconfirmed, per-SKU patches keep Amazon in sync, so a
 *       clean reconcile proves nothing about the feed path and leaves the row
 *       open until a feed ends `DONE`.
 *     - `preco-recusado-pela-amazon` — **atencao**. Amazon refused the price of
 *       at least one listing of the conta, which keeps its previous offer.
 *       RAISED by the price task when Amazon's answer, or the task's own check
 *       of that send minutes later, carries a blocking price issue (clocked by
 *       its read of the link docs), by a price feed's result when its report
 *       carries a blocking price issue for a listing (clocked by the last
 *       link-doc read of its write-back), and by a COMPLETED conta price run
 *       that counted a listing with a blocking price issue (clocked by the
 *       run's first read). Blocking = an `ERROR` or one a person must confirm;
 *       a price `WARNING` alone, or an answer refused for another reason,
 *       raises nothing here. Resolver: a COMPLETED
 *       conta price run that counted none, clocked by its first read. Residue:
 *       a task sees one SKU, so pushing the fixed SKU again by hand never
 *       resolves the row (only a conta run does); which SKUs were refused is on
 *       each link doc's price outcome and in the log, never on the row; a
 *       truncated run resolves nothing.
 *     - `feed-preco-falhou` — **atencao**. A price feed failed or could not be
 *       confirmed: Amazon ended it `FATAL` or `CANCELLED`, it was abandoned or
 *       overdue, the answer to its submission was lost, Amazon refused the
 *       submission or its document, its build ran out of time, or it waited
 *       past its run's deadline without being sent. NEVER raised for a report's
 *       per-SKU price issues (those are `preco-recusado-pela-amazon`). A failed
 *       price feed is never sent again: the operator's next run sends what
 *       still differs. RAISED by the feed's send, result, deadline and recovery
 *       paths, each clocked by its own Firestore read, and RAISED AGAIN by a
 *       batch of the same run that ends `DONE` while an earlier batch of that
 *       run is recorded failed, clocked by that dispatch's read of the run.
 *       Resolver: a price feed Amazon ends `DONE` while no other batch of its
 *       run is recorded failed. Residue: a batch that ends before its send
 *       could record anything (the valve, the read switch, the conta) leaves no
 *       failure on its run, so a later clean batch resolves the row.
 *     - `preco-faixa-invertida` — **atencao**. A listing's promotional price is
 *       above its normal price, so its floor would exceed its selling price:
 *       its price is not sent and it keeps its previous offer. RAISED by the
 *       price task (clocked by its read of the unit) and by a COMPLETED conta
 *       price run that counted one (clocked by the run's first read). Resolver:
 *       a COMPLETED conta price run that counted none, clocked by its first
 *       read. Residue: a task sees one SKU, so fixing the tabela and pushing
 *       the SKU by hand never resolves the row (only a conta run does); a
 *       truncated run resolves nothing.
 *     - `preco-reducao-em-massa` — **atencao**. A conta price run allowed to
 *       lower prices sent NOTHING, because it would have lowered the selling
 *       price of a catalogue-scale share of the listings, or of one listing by
 *       more than half (a decimal slip); its counts and a sample of the largest
 *       decreases stay on the run, and a run whose request confirms the mass
 *       decrease is not stopped. RAISED by the run's decision, clocked by the
 *       run's first read. Resolver: the next conta price run that reaches its
 *       decision without the stop, clocked the same way. Residue: nothing was
 *       sent, so the listings keep their offers until a run sends; a truncated
 *       run resolves nothing.
 *  - **Every motivo, once the conta is gone**: the expiry sweep's orphan pass
 *    (`conta-removida`), CLOCKED by the conta enumeration's read time, so a conta
 *    created after that read keeps its row. A DEACTIVATED conta is still listed,
 *    so its rows stay open until a raiser resolves them or the conta is deleted
 *    (a documented residue).
 *
 * ---
 *
 * **The three product-import tipos** (Loja Integrada step 9, #1820 — producer:
 * the product import job of `apps/loja-integrada`). Shared by all three:
 *
 *  - **Severity `atencao`**, canal `lojaIntegrada`, in-app only: nothing stops,
 *    and `critico` escalates out of the app.
 *  - **`params.loja`** is the conta name.
 *  - **Raised and resolved only by an `aplicar` job** — a Simular run raises
 *    and resolves NOTHING (it changed nothing).
 *  - **`relogioEvento`** = the job's END, in µs (its ms stamp, converted once
 *    by the app's aviso module). A later job's end is later, so an older job can
 *    neither reopen nor close a newer job's row. ⚠️ Never compare it with
 *    another tipo's.
 *  - **Route**: the conta page (`ROTAS_AVISO.canalLojaIntegrada`), where the
 *    import's report lives. The detail (which product, which option) lives in
 *    the job's report, never in the aviso.
 *  - All three join the expiry sweep's orphan pass: a deleted conta's rows are
 *    closed (`conta-removida`).
 *
 * **`lojaIntegradaCategoriaSemVinculo`** — an `aplicar` job imported at least
 *    one product WITHOUT a category because this store category has no link
 *    for the conta (and the run only links categories), or its chain was
 *    refused (an unreadable or missing parent, a cycle, too deep). The
 *    category is the NF-e tax cascade's third tier, so the copy says those
 *    products need a tax review.
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: <store
 *    category id> })` — one row per store category.
 *  - **`params`**: `loja`, `caminho` (the category path as store ids, root
 *    first, joined by ` > `), `produtos` (a NUMBER: the products imported
 *    without it) and `motivo` — a {@link MOTIVO_CATEGORIA_SEM_VINCULO_LI} CODE.
 *  - **Machine resolvers**: a later job's catalogue phase that finds the
 *    category linked for the conta, or gone from the store's list; and the
 *    orphan pass once the conta is gone. The products already imported without
 *    it stay on the tax-review list (below) until reviewed.
 *  - ⚠️ **Never raised for a category the store's list does not hold** (the
 *    tree's `ausente`): there is nothing to link, and the "gone from the store's
 *    list" resolver would close the row on the very next run while the products
 *    still lack a category. Those products carry it on their own report item
 *    and on the tax-review list instead.
 *
 * **`lojaIntegradaRevisaoFiscal`** — an `aplicar` job created a produto or a
 *    categoria, left a produto without a category, or filled an EMPTY category:
 *    each changes how the NF-e resolves that produto's taxes, and nothing
 *    imported carries a tax setting.
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId })` — one row per conta.
 *  - **`params`**: `loja`, `abertos` (a NUMBER: the produtos still on the list)
 *    and `job` (the newest job's id: its `revisao` subcollection is the list the
 *    web shows).
 *  - **The list is durable**: each `aplicar` job copies the still-open entries
 *    of every earlier `aplicar` job back to the newest one that ended
 *    `concluido`, skipping Simular jobs (decided 2026-11-06), adds its own, and
 *    re-checks them all. Nothing closes an entry but EVIDENCE — the produto has
 *    its own tax setting, its category has one, a tax rule names the produto or
 *    its category (the resolver's own rule match), or the produto no longer
 *    exists (decided 2026-11-06).
 *  - **Machine resolvers**: the end of a later `aplicar` job whose re-check
 *    leaves the list empty; and the orphan pass once the conta is gone.
 *
 * **`lojaIntegradaImportacaoComPendencias`** — an `aplicar` job ended with at
 *    least one ACTIONABLE pendência (`PENDENCIAS_ACIONAVEIS_LI`: something a
 *    person can fix in the ERP or the store). A fact of the store alone — an
 *    empty family, a hidden product not created, a picture the store serves
 *    wrongly — is informational and never keeps it open.
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId })` — one row per conta.
 *  - **`params`**: `loja`, `acionaveis` (a NUMBER: the actionable pendências
 *    in total), `job` (the job's id), and one NUMBER per actionable code that
 *    occurred, keyed by the code itself.
 *  - **Machine resolvers**: an `aplicar` job with `alvo: todos` that ends
 *    `concluido` with ZERO actionable pendências; and the orphan pass once the
 *    conta is gone. A `selecionados`, `naoNoErp` or `jaNoErp` job never
 *    resolves it: its scope does not contain the raising job's.
 *
 * ---
 *
 * **The three stock-sync tipos** (Loja Integrada step 12, #1823 — producers:
 * the stock send run and the daily reconcile of `apps/loja-integrada`). Shared
 * by all three:
 *
 *  - **Severity `atencao`**, canal `lojaIntegrada`, in-app only: the store
 *    keeps selling on its own number, and `critico` escalates out of the app.
 *  - **`params.loja`** is the conta name.
 *  - **Raised and resolved only by a run whose write decision was `on`** —
 *    never under dry-run, outside the canary list or with the valve off (the
 *    dry-run logs the same counts instead).
 *  - **`relogioEvento`** = the producing run's start, in µs (its ms stamp,
 *    converted once by the app's aviso module): the reconcile run's for the
 *    two reconcile tipos, the send run's dispatch for the refusal. A later run
 *    starts later, so an older one can neither reopen nor close a newer one's
 *    row. ⚠️ Never compare it with another tipo's.
 *  - **`amostra`** (where present) is TEXT: up to the first
 *    {@link MAX_AMOSTRA_AVISO_ESTOQUE_LI} ERP produto ids of the cases, in id
 *    order, joined by `, ` — where the operator starts; the NUMBER beside it
 *    is the full count.
 *  - All three join the expiry sweep's orphan pass: a deleted conta's rows are
 *    closed (`conta-removida`).
 *
 * **`lojaIntegradaEstoqueSemErp`** — linked children of the conta that never
 *    had an ERP stock record at ANY depósito are HELD: never pushed, not as 0
 *    and not as nothing, so the store keeps its own number ("sem estoque no
 *    ERP"). A produto with a record at another depósito is not held: the
 *    conta depósito's real 0 is pushed.
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId })` — one row per conta.
 *  - **`params`**: `loja`, `produtos` (a NUMBER: the held children) and
 *    `amostra`.
 *  - **Route**: the conta page (`ROTAS_AVISO.canalLojaIntegrada`).
 *  - **Machine resolvers**: the end of a later reconcile run that holds none;
 *    and the orphan pass once the conta is gone. A repeat replaces `params`.
 *
 * **`lojaIntegradaEstoqueRecusado`** — Loja Integrada refused a child's stock
 *    write with a 3xx or 4xx other than 429 on the task's LAST attempt (a 3xx
 *    too: redirects are never followed, so nothing landed): the store's number
 *    for that product was not updated. A 429 or a 5xx never raises it (the
 *    write may have landed). A write refused with 401/403 is confirmed first by
 *    the next deciding read on the same credential: refused too ⇒ the conta
 *    parks instead, through `lojaIntegradaReconexaoPendente`; read fine ⇒ the
 *    refusal is the write's own, and this aviso carries its 401/403 status like
 *    any other.
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: produtoId })`
 *    — one row per child produto.
 *  - **`params`**: `loja`, `produto` (the ERP produto id), `idLi` (the store
 *    product id, as text) and `status` (the HTTP status, a NUMBER).
 *  - **Route**: the produto (`ROTAS_AVISO.produto`).
 *  - **Machine resolvers**: a later run for the same (conta, produto) under
 *    `on` that ends written or already reflected — the daily reconcile
 *    re-enqueues a child whose store row still differs, so a fixed cause
 *    closes the row within a day; and the orphan pass once the conta is gone.
 *    Residue, accepted: a produto unlinked after the refusal is never run
 *    again, so its row stands until retention.
 *
 * **`lojaIntegradaEstoqueVinculo`** — linked children whose stock is NOT sent
 *    because of how they are linked or stocked, one row per reason — a
 *    {@link MOTIVO_ESTOQUE_VINCULO_LI} CODE: two store products linked on one
 *    ERP produto (`ambiguo`), one store product linked from two ERP produtos
 *    (`duplicado`), a link whose store product has no row in the store's stock
 *    list (`sem-linha-na-loja`), a link whose ERP produto no longer exists
 *    (`ausente`), two stock records at the conta's depósito neither of which is
 *    the canonical one (`estoque-ambiguo`), and the reconcile's safety gate: more
 *    than 5% of the conta's EVALUATED children (the linked, non-parity children
 *    whose own record feeds the quantity; held ones count here only) have a
 *    stock record elsewhere but none at the conta's depósito, so the run sent
 *    NOTHING for that conta (`deposito-sem-registros`; the count is those
 *    children, the sample their produtos).
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: motivo })`
 *    — one row per (conta, motivo).
 *  - **`params`**: `loja`, `motivo` (the code; `motivo` the field too),
 *    `produtos` (a NUMBER: the cases) and `amostra`.
 *  - **Route**: the conta page (`ROTAS_AVISO.canalLojaIntegrada`).
 *  - **Machine resolvers**: the end of a later reconcile run that counts zero
 *    cases of that motivo for the conta (each run raises or resolves every
 *    motivo once); and the orphan pass once the conta is gone.
 *
 * ---
 *
 * **The four price-sync tipos** (Loja Integrada step 13 — producers: the price
 * send run and the daily reconcile of `apps/loja-integrada`). Shared by all
 * four, exactly as by the three stock tipos above:
 *
 *  - **Severity `atencao`**, canal `lojaIntegrada`, in-app only: the store
 *    keeps selling at its own price.
 *  - **`params.loja`** is the conta name.
 *  - **Raised and resolved only by a run whose write decision was `on`** —
 *    never under dry-run, outside the canary list or with the valve off.
 *  - **`relogioEvento`** = the producing run's start, in µs: the reconcile
 *    run's for the three reconcile tipos, the send run's dispatch for the
 *    refusal. ⚠️ Never compare it with another tipo's.
 *  - **`amostra`** (where present) is TEXT: up to the first
 *    {@link MAX_AMOSTRA_AVISO_PRECO_LI} ERP produto ids of the cases, in id
 *    order, joined by `, `; the NUMBER beside it is the full count.
 *  - All four join the expiry sweep's orphan pass: a deleted conta's rows are
 *    closed (`conta-removida`).
 *  - **A linked child the nightly's by-id price read does not get back**
 *    raises none of the four: it is counted and logged. One the answer lists
 *    as NOT FOUND was not returned to this conta; when the store has no such
 *    product, the stock reconcile's `lojaIntegradaEstoqueVinculo`
 *    (`sem-linha-na-loja`) reports that link while the stock flow runs, for
 *    up to {@link MAX_AMOSTRA_AVISO_ESTOQUE_LI} a conta a night. One the
 *    answer leaves out, or a batch failure skipped, has no aviso of its own:
 *    only its count and the log line (the stock reconcile reports such a
 *    link only when the store has no such product).
 *  - **The by-id read must have FINISHED** for the two tipos it decides
 *    (`lojaIntegradaPrecoNaoBaixado`, and `lojaIntegradaPrecoParado` with
 *    both motivos): they are raised or resolved only for a conta whose by-id
 *    read reached its end. A conta whose read never started (parked before
 *    it) or ended early (a park mid-read, a second id the store keeps
 *    failing) leaves both untouched, as the stock reconcile leaves
 *    `sem-linha-na-loja`: a part read would resolve a case it never looked
 *    at, or store a count below the real one. One exception, RESOLVE only: an
 *    "Atualizar preços" run that queued sends for its conta answers the row
 *    that asked for it even when the read ended early
 *    (`divergencia-em-massa` always, `lojaIntegradaPrecoNaoBaixado` only when
 *    the request may lower); a later finished read raises it again if it
 *    still holds.
 *
 * **`lojaIntegradaPrecoSemErp`** — linked children of the conta that are HELD:
 *    the map that prices them has no normal-tabela price now, an entry they
 *    depend on is present but unreadable, or the parent they name is not there
 *    (a deleted parent, or a parent id that names no document). Never pushed,
 *    not as 0 and not as nothing, so the store keeps its own price ("sem preço
 *    no ERP"). A child of a parent that propagates its price is priced from
 *    the PARENT's entry, so the fix for it is the parent's price.
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId })` — one row per conta.
 *  - **`params`**: `loja`, `produtos` (a NUMBER: every held child),
 *    `ilegiveis` (a NUMBER: of those, the ones held over an unreadable entry),
 *    `semPai` (a NUMBER: of those, the ones whose parent is not there) and
 *    `amostra` (every held child alike).
 *  - **Route**: the conta page (`ROTAS_AVISO.canalLojaIntegrada`).
 *  - **Machine resolvers**: the end of a later reconcile run that holds none;
 *    and the orphan pass once the conta is gone. A send run never writes it.
 *
 * **`lojaIntegradaPrecoRecusado`** — a child's price did not land, one row per
 *    child, with a {@link MOTIVO_PRECO_RECUSADO_LI} CODE: Loja Integrada
 *    refused the write with a 3xx or 4xx other than 429 on the task's LAST
 *    attempt (`recusado`; a 401/403 is confirmed by the next deciding read
 *    first, and a refused read parks the conta instead), or the store did not
 *    keep what was sent, even after the one follow-up (`nao-refletido`).
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: produtoId })`
 *    — one row per child produto; a repeat replaces `params`.
 *  - **`params`**: `loja`, `produto` (the ERP produto id), `idLi` (the store
 *    product id, as text), `motivo` (the code; `motivo` the field too) and,
 *    for `recusado`, `status` (the HTTP status, a NUMBER).
 *  - **Route**: the produto (`ROTAS_AVISO.produto`).
 *  - **Machine resolvers**: a later run for the same (conta, produto) under
 *    `on` that ends written and read back, or already reflected; and the orphan
 *    pass once the conta is gone. Residue, accepted: a produto unlinked after
 *    the refusal is never run again, so its row stands until retention.
 *
 * **`lojaIntegradaPrecoNaoBaixado`** — the daily reconcile found children whose
 *    ERP price is LOWER than the store's (a lower full price, a lower
 *    promotion, or a new promotion), and an account-wide push never lowers a
 *    price on its own: they were not sent. "Atualizar preços" with "permitir
 *    baixar preços" sends them.
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId })` — one row per conta.
 *  - **`params`**: `loja`, `produtos` (a NUMBER: the children not lowered),
 *    `baixadosNoErp` (a NUMBER: of those, the ones whose ERP price itself went
 *    down since the previous run — a lowering the event path should have
 *    carried) and `amostra`.
 *  - **Route**: the conta page (`ROTAS_AVISO.canalLojaIntegrada`).
 *  - **Machine resolvers**: the end of a later reconcile run whose by-id read
 *    of the conta finished and counts none (an "Atualizar preços" run that may
 *    lower counts none; it leaves the row as it was when it had something to send
 *    for the conta and queued none), or of such a run that queued sends for its
 *    conta with the read unfinished; and the orphan pass once the conta is gone. A run
 *    that skipped the conta because price sends are still queued leaves the
 *    row as it was: the lowerings it would count may be among them.
 *
 * **`lojaIntegradaPrecoParado`** — the daily reconcile sent NOTHING for some
 *    children of the conta, one row per reason — a {@link MOTIVO_PRECO_PARADO_LI}
 *    CODE: more children would be sent than the safety gate lets one night
 *    send (`divergencia-em-massa`: none of the conta's price sends of that run
 *    were enqueued; the count is the children that would have been), or a
 *    child was sent on each of the last two runs and still does not show the
 *    ERP price (`nao-converge`: it is not sent again until its ERP price or the
 *    store's value changes).
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: motivo })`
 *    — one row per (conta, motivo).
 *  - **`params`**: `loja`, `motivo` (the code; `motivo` the field too),
 *    `produtos` (a NUMBER: the cases) and `amostra`.
 *  - **Route**: the conta page (`ROTAS_AVISO.canalLojaIntegrada`).
 *  - **Machine resolvers**: the end of a later reconcile run whose by-id read
 *    of the conta finished and counts zero cases of that motivo (each such
 *    run raises or resolves every motivo once; "Atualizar preços" passes the
 *    gate for its conta, and resolves its `divergencia-em-massa` row once it
 *    queued sends, the read finished or not, or when a finished read left it
 *    nothing to send — never when it had something to send and queued none);
 *    and the orphan pass once the conta is gone.
 *
 * **`lojaIntegradaAnuncio`** — an Enviar of one ROOT produto in one Loja
 *    Integrada conta (master plan step 11) ended in `erro`. Pausar and Reativar
 *    never touch this row: their failures are `lojaIntegradaAnuncioStatus`.
 *    `critico` for `dado-perdido` and `criacao-incerta`, else `atencao`.
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: produtoId })`
 *    — one row per (conta, root produto).
 *  - **`params`**: `loja`, `produto` (the ERP produto id), `acao`, `codigo` (also
 *    the `motivo`) and `mensagem` (the job's own sentence).
 *  - **Route**: the produto page (`ROTAS_AVISO.produto`).
 *  - **Machine resolvers**: a later Enviar of that produto that ends `concluido`;
 *    an unlink of the whole family; and the orphan pass once the conta is gone.
 *
 * **`lojaIntegradaAnuncioStatus`** — a Pausar or a Reativar of one ROOT produto
 *    in one Loja Integrada conta (master plan step 11) ended in `erro`. `critico`
 *    for `dado-perdido`, else `atencao`. An open row that holds a lost value, or
 *    whose params do not read, keeps its text: a later Pausar or Reativar that
 *    fails raises it again as `critico`, without marking it unread again, and
 *    that newer failure shows only on the produto's card.
 *
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: produtoId })`
 *    — one row per (conta, root produto), beside the Enviar's.
 *  - **`params`**: as `lojaIntegradaAnuncio`'s, `acao` being `pausar` or
 *    `reativar`.
 *  - **Route**: the produto page (`ROTAS_AVISO.produto`).
 *  - **Machine resolvers**: a later Enviar of that produto that ends `concluido`
 *    or an unlink of the whole family (any open row); a Pausar or Reativar that
 *    ends `concluido` (only a row whose params read and lost nothing); and the
 *    orphan pass once the conta is gone.
 *
 * ---
 *
 * **`devolucaoComImpacto`** ("Auditar devolução no marketplace",
 * `auditoriaDevolucao.ts`) — the marketplace audit of a devolução found that
 * the ORIGIN sale cost the seller something: a charge caused by the return
 * (return shipping, a return-handling fee, a deduction), a reputation/metric
 * hit, or a reputation RISK the seller can still act on before a deadline.
 *
 *  - **Name is CHANNEL-NEUTRAL**, for the `estoqueAcimaDoDisponivel` reason
 *    above; `canal` says which marketplace (Mercado Livre or Shopee in v1).
 *  - **Raised by** the channel backend that wrote the audit (the on-demand
 *    route or the re-check sweep), only when `auditoriaTemImpacto` holds — a
 *    verdict that could not be READ (`desconhecido`) never raises one.
 *  - **Machine resolvers** (this docblock's own rule, above), each a
 *    TRANSITION of the stored audit: an operator acknowledges it in the audit
 *    panel (the route stamps `cienteEm` and resolves the row in the same
 *    request); or a later re-check of the same audit no longer shows an impact
 *    (a fee reversed, the claim excluded from reputation, the risk window
 *    passed with no hit).
 *  - **Key**: `chaveDeAviso({ tipo, conta: integracaoId, entidade: entradaId })`
 *    — ONE row per DEVOLUÇÃO. The entrada id is a Firestore auto-id, so the
 *    segment fold never touches it.
 *  - **`prazo`** = the provider's deadline when the reputation is `emRisco`
 *    (ML's reply window), copied, never computed; otherwise none.
 *  - **`params`**: `pedido` (the provider's order id, as displayed),
 *    `tarifas` and `reputacao` (the verdict CODES — wording lives in the web)
 *    and `totalCentavos` (a NUMBER).
 *  - **`urlInterna`** = the ORIGIN pedido (`ROTAS_AVISO.pedido`), where the
 *    audit incidente and its panel live.
 *  - **Severity `atencao`**: money already left, or reputation is at stake; it
 *    is not an outage, and `critico` escalates out of the app.
 *  - **`relogioEvento`** = the audit's `conferidoEmUs` watermark, so a late,
 *    older check can neither reopen nor close a newer row.
 *
 * ---
 *
 * **`entregaComProblema`** (producer:
 * `apps/functions/src/pedidos/avisoEntregaComProblema.ts`, called by the
 * `onPedidoChanged` trigger) — the freight of a pedido shipped with Melhor Envio
 * moved to `falhaNaEntrega` or `suspenso`: the parcel is stuck at the carrier,
 * and before this tipo nobody was told unless they opened the pedido.
 *
 *  - **Raised by a TRANSITION** of `freteInicial.estado`, whoever wrote it (the
 *    status webhook, the tracking poll, an operator). A pedido already in one of
 *    the two states when this shipped raises nothing, and neither does a pedido
 *    CREATED in one (an import of an old order).
 *  - **Melhor Envio only**, read from the `int_frete` doc the freight names. A
 *    marketplace runs its own delivery, and the other tipos have no carrier
 *    telling the ERP anything.
 *  - **Key**: `chaveDeAviso({ tipo, entidade: pedidoId, janela: motivo })` — one
 *    row per (pedido, motivo), so a paused delivery that then FAILS is a new,
 *    unread row and not a silent repeat of the old one. No `conta`: the pedido id
 *    is already unique.
 *  - **Machine resolver**: the freight leaving that state, whoever wrote it, or
 *    the pedido being deleted. So an operator can close the row by hand; Melhor Envio
 *    may never send another event for a parcel that failed. ⚠️ Only a state the
 *    tracking poll does not follow stays closed (`entregue`, `devolvido`,
 *    `cancelado`): on one of `ESTADOS_FRETE_RASTREAVEIS` (`aCaminhoDoRemetente`,
 *    for example) the poll writes the problem state back within 30 minutes, and the
 *    row reopens as unread. The wording names only states that hold. (A later Melhor
 *    Envio notification can still move `devolvido`, which is not terminal.)
 *  - **`params`**: `pedido` (the numero, else the id) and `motivo` (a
 *    {@link MOTIVO_ENTREGA_COM_PROBLEMA} CODE). `motivo` (the field) carries the
 *    same code. No customer data.
 *  - **`urlInterna`** = the pedido (`ROTAS_AVISO.pedido`), where the freight is.
 *  - **Severity `atencao`**: one parcel, not an outage.
 *  - **`relogioEvento`** = the commit time of the pedido write, µs.
 *
 * ---
 *
 * **`atendimentoIaAguardando`** (producer: `apps/whatsapp/lib/ia/avisar.ts`, in the
 * 5-minute sweep of the AI attendant) — a WhatsApp chat has waited for a person longer
 * than `limites.minutosParaAviso`: the AI suggested an answer or handed the customer over,
 * and nobody acted on the chat queue.
 *
 *  - **Key**: `chaveDeAviso({ tipo, entidade: conversaId })`, one row per conversa.
 *  - **Machine resolver**: the next sweep that finds the conversa no longer waiting
 *    (`esperaPessoaDesde`): a person entered, answered or closed it. An open row is not
 *    written again, so `ocorrencias` counts waits, not sweeps.
 *  - **`params`**: `motivo`, the hand-over code, or `sugestao`. No customer data.
 *  - **`urlInterna`** = the conversa (`ROTAS_AVISO.conversa`).
 *  - **Severity `atencao`**: one customer waiting, not an outage.
 *  - **`relogioEvento`**: null. There is one producer, and it reads the current state.
 */
export const tipoAvisoSchema = z
  .enum([
    'shopeeAutorizacaoExpirando',
    'shopeeDesautorizado',
    'shopeePushDegradado',
    'shopeePushSuspenso',
    'canalSemCredencial',
    'nfeUploadRejeitado',
    'pedidoPrecisaDecisao',
    'anuncioComViolacao',
    'jobConcluidoComFalhas',
    'estoqueAcimaDoDisponivel',
    'despachoAutomaticoPendente',
    'etiquetaComPrazo',
    'reclamacaoAguardandoVendedor',
    'anuncioCategoriaAlterada',
    'shopeeKitReceitaDivergente',
    'anuncioForaDaSincronizacao',
    'lojaIntegradaTokenExpirando',
    'lojaIntegradaReconexaoPendente',
    'lojaIntegradaImportacaoParada',
    'lojaIntegradaSituacaoDesconhecida',
    'lojaIntegradaPedidoContestado',
    'lojaIntegradaPedidoHub',
    'lojaIntegradaFreteNaoSuportado',
    'lojaIntegradaPedidoPagoSemEndereco',
    'lojaIntegradaReversaoComEtiqueta',
    'lojaIntegradaRastreioDivergente',
    'lojaIntegradaCategoriaSemVinculo',
    'lojaIntegradaRevisaoFiscal',
    'lojaIntegradaImportacaoComPendencias',
    'lojaIntegradaEstoqueSemErp',
    'lojaIntegradaEstoqueRecusado',
    'lojaIntegradaEstoqueVinculo',
    'lojaIntegradaPrecoSemErp',
    'lojaIntegradaPrecoRecusado',
    'lojaIntegradaPrecoNaoBaixado',
    'lojaIntegradaPrecoParado',
    'lojaIntegradaAnuncio',
    'lojaIntegradaAnuncioStatus',
    'amazonReconexaoPendente',
    'amazonReautorizacaoExpirando',
    'amazonSegredoLwaExpirando',
    'amazonSegredoLwaRecusado',
    'amazonImportacaoParada',
    'amazonPedidoPrecisaAtencao',
    'amazonContaPrecisaAtencao',
    'devolucaoComImpacto',
    'entregaComProblema',
    'atendimentoIaAguardando',
  ])
  .meta({ labels: TIPO_AVISO_LABELS });
export type TipoAviso = z.infer<typeof tipoAvisoSchema>;

/** Named members of {@link tipoAvisoSchema} — see `delfrance/prefer-schema-enum`. */
export const TIPO_AVISO = {
  shopeeAutorizacaoExpirando: 'shopeeAutorizacaoExpirando',
  shopeeDesautorizado: 'shopeeDesautorizado',
  shopeePushDegradado: 'shopeePushDegradado',
  shopeePushSuspenso: 'shopeePushSuspenso',
  canalSemCredencial: 'canalSemCredencial',
  nfeUploadRejeitado: 'nfeUploadRejeitado',
  pedidoPrecisaDecisao: 'pedidoPrecisaDecisao',
  anuncioComViolacao: 'anuncioComViolacao',
  jobConcluidoComFalhas: 'jobConcluidoComFalhas',
  estoqueAcimaDoDisponivel: 'estoqueAcimaDoDisponivel',
  despachoAutomaticoPendente: 'despachoAutomaticoPendente',
  etiquetaComPrazo: 'etiquetaComPrazo',
  reclamacaoAguardandoVendedor: 'reclamacaoAguardandoVendedor',
  anuncioCategoriaAlterada: 'anuncioCategoriaAlterada',
  shopeeKitReceitaDivergente: 'shopeeKitReceitaDivergente',
  anuncioForaDaSincronizacao: 'anuncioForaDaSincronizacao',
  lojaIntegradaTokenExpirando: 'lojaIntegradaTokenExpirando',
  lojaIntegradaReconexaoPendente: 'lojaIntegradaReconexaoPendente',
  lojaIntegradaImportacaoParada: 'lojaIntegradaImportacaoParada',
  lojaIntegradaSituacaoDesconhecida: 'lojaIntegradaSituacaoDesconhecida',
  lojaIntegradaPedidoContestado: 'lojaIntegradaPedidoContestado',
  lojaIntegradaPedidoHub: 'lojaIntegradaPedidoHub',
  lojaIntegradaFreteNaoSuportado: 'lojaIntegradaFreteNaoSuportado',
  lojaIntegradaPedidoPagoSemEndereco: 'lojaIntegradaPedidoPagoSemEndereco',
  lojaIntegradaReversaoComEtiqueta: 'lojaIntegradaReversaoComEtiqueta',
  lojaIntegradaRastreioDivergente: 'lojaIntegradaRastreioDivergente',
  lojaIntegradaCategoriaSemVinculo: 'lojaIntegradaCategoriaSemVinculo',
  lojaIntegradaRevisaoFiscal: 'lojaIntegradaRevisaoFiscal',
  lojaIntegradaImportacaoComPendencias: 'lojaIntegradaImportacaoComPendencias',
  lojaIntegradaEstoqueSemErp: 'lojaIntegradaEstoqueSemErp',
  lojaIntegradaEstoqueRecusado: 'lojaIntegradaEstoqueRecusado',
  lojaIntegradaEstoqueVinculo: 'lojaIntegradaEstoqueVinculo',
  lojaIntegradaPrecoSemErp: 'lojaIntegradaPrecoSemErp',
  lojaIntegradaPrecoRecusado: 'lojaIntegradaPrecoRecusado',
  lojaIntegradaPrecoNaoBaixado: 'lojaIntegradaPrecoNaoBaixado',
  lojaIntegradaPrecoParado: 'lojaIntegradaPrecoParado',
  lojaIntegradaAnuncio: 'lojaIntegradaAnuncio',
  lojaIntegradaAnuncioStatus: 'lojaIntegradaAnuncioStatus',
  amazonReconexaoPendente: 'amazonReconexaoPendente',
  amazonReautorizacaoExpirando: 'amazonReautorizacaoExpirando',
  amazonSegredoLwaExpirando: 'amazonSegredoLwaExpirando',
  amazonSegredoLwaRecusado: 'amazonSegredoLwaRecusado',
  amazonImportacaoParada: 'amazonImportacaoParada',
  amazonPedidoPrecisaAtencao: 'amazonPedidoPrecisaAtencao',
  amazonContaPrecisaAtencao: 'amazonContaPrecisaAtencao',
  devolucaoComImpacto: 'devolucaoComImpacto',
  entregaComProblema: 'entregaComProblema',
  atendimentoIaAguardando: 'atendimentoIaAguardando',
} as const satisfies Record<string, TipoAviso>;

/**
 * Why an `entregaComProblema` aviso stands — the freight state itself, since each
 * of the two asks for a different action. A subset of {@link estadoFreteSchema} by
 * construction (`extract`), so a renamed state fails here at compile time.
 *
 *  - `falhaNaEntrega` — the carrier could not deliver the parcel (Melhor Envio
 *    `undelivered`);
 *  - `suspenso` — the delivery was interrupted (Melhor Envio `paused` or
 *    `suspended`, which the ERP stores as one state). Melhor Envio documents
 *    `paused` as waiting for the RECIPIENT to act, and names nobody for
 *    `suspended`.
 *
 * ⚠️ `enderecoNaoEncontrado` and `objetoExtraviado` are not here: no Melhor Envio
 * status maps to them, so only an operator sets them, and an operator who does has
 * already seen the problem.
 */
export const motivoEntregaComProblemaSchema = estadoFreteSchema.extract([
  'falhaNaEntrega',
  'suspenso',
]);
export type MotivoEntregaComProblema = z.infer<typeof motivoEntregaComProblemaSchema>;

/** Named members of {@link motivoEntregaComProblemaSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_ENTREGA_COM_PROBLEMA = {
  falhaNaEntrega: ESTADO_FRETE.falhaNaEntrega,
  suspenso: ESTADO_FRETE.suspenso,
} as const satisfies Record<string, MotivoEntregaComProblema>;

/**
 * What a `reclamacaoAguardandoVendedor` return waits for — the aviso's
 * `params.pendencia`, a CODE the wording in `apps/web/lib/avisos/mensagens.ts`
 * renders (so a wording fix is retroactive, the `precoMotivos` precedent).
 *
 * The three things the seller can still do before the channel decides alone:
 * answer the return request, answer the buyer's offer, send the evidence the
 * channel asked for. ⚠️ Arranging the reverse pickup is deliberately NOT a
 * member in v1: when the seller must act on it is unsettled (register 242), so
 * it is shown on the panel and raises no aviso.
 *
 * Stored as an aviso PARAM (`z.record(string, string | number)`), so the aviso
 * schema itself does not validate it: a code newer than the web build reaches
 * the reader as a plain string, and `mensagens.ts` falls back rather than
 * printing `undefined`.
 */
export const pendenciaReclamacaoSchema = z.enum([
  'responder-solicitacao',
  'responder-proposta',
  'enviar-evidencias',
]);
export type PendenciaReclamacao = z.infer<typeof pendenciaReclamacaoSchema>;

/** Named members of {@link pendenciaReclamacaoSchema} — see `delfrance/prefer-schema-enum`. */
export const PENDENCIA_RECLAMACAO = {
  responderSolicitacao: 'responder-solicitacao',
  responderProposta: 'responder-proposta',
  enviarEvidencias: 'enviar-evidencias',
} as const satisfies Record<string, PendenciaReclamacao>;

/**
 * Why the Loja Integrada order poller stopped importing a conta — the
 * `lojaIntegradaImportacaoParada` aviso's `params.motivo`, a CODE the wording in
 * `apps/web/lib/avisos/mensagens.ts` renders (the {@link PENDENCIA_RECLAMACAO}
 * shape: a wording fix is retroactive). The poll document's last error (step-3
 * PR 3-e) is the same vocabulary.
 *
 *  - a refusal before any read: `credencial-ausente`, `credencial-invalida`
 *    (the conta is active but its token is missing or unreadable),
 *    `lookback-invalido` (the bootstrap look-back the window sets is not a
 *    valid number of hours), `id-de-conta-invalido`;
 *  - a run that could not finish: `orcamento-esgotado` (the platform answered
 *    too slowly to drain the window), `janela-instavel` (the list changed while
 *    it was read), `falha-transitoria` (throttling, 5xx or the network,
 *    repeatedly), `limite-de-paginas`, `paginacao-invalida`,
 *    `resposta-invalida`, `formato-de-data`;
 *  - a run that refused to advance on purpose: `filtro-ignorado` (the
 *    platform returned orders older than the filter), `janela-grande-demais`
 *    (more changed orders than one run may read).
 *
 * Stored as an aviso PARAM, so the aviso schema itself does not validate it: a
 * code newer than the web build reaches the reader as a plain string, and
 * `mensagens.ts` falls back rather than printing `undefined`.
 */
export const motivoImportacaoParadaLiSchema = z.enum([
  'credencial-ausente',
  'credencial-invalida',
  'lookback-invalido',
  'id-de-conta-invalido',
  'orcamento-esgotado',
  'janela-instavel',
  'falha-transitoria',
  'limite-de-paginas',
  'paginacao-invalida',
  'resposta-invalida',
  'formato-de-data',
  'filtro-ignorado',
  'janela-grande-demais',
]);
export type MotivoImportacaoParadaLi = z.infer<typeof motivoImportacaoParadaLiSchema>;

/** Named members of {@link motivoImportacaoParadaLiSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_IMPORTACAO_PARADA_LI = {
  credencialAusente: 'credencial-ausente',
  credencialInvalida: 'credencial-invalida',
  lookbackInvalido: 'lookback-invalido',
  idDeContaInvalido: 'id-de-conta-invalido',
  orcamentoEsgotado: 'orcamento-esgotado',
  janelaInstavel: 'janela-instavel',
  falhaTransitoria: 'falha-transitoria',
  limiteDePaginas: 'limite-de-paginas',
  paginacaoInvalida: 'paginacao-invalida',
  respostaInvalida: 'resposta-invalida',
  formatoDeData: 'formato-de-data',
  filtroIgnorado: 'filtro-ignorado',
  janelaGrandeDemais: 'janela-grande-demais',
} as const satisfies Record<string, MotivoImportacaoParadaLi>;

/**
 * Why the Amazon backstop poll stopped importing a conta — the
 * `amazonImportacaoParada` aviso's `params.motivo`, a CODE the wording in
 * `apps/web/lib/avisos/mensagens.ts` renders (the {@link PENDENCIA_RECLAMACAO}
 * shape: a wording fix is retroactive), and the poll document's `ultimoErro`
 * (`pollPedidosAmazon.ts`). Only COUNTED failures are members:
 *
 *  - a refusal before any read: `id-de-conta-invalido`, `credencial-ausente`,
 *    `credencial-invalida` (the conta is connected but its credential is
 *    missing or unreadable), `vendedor-duplicado` (two active contas hold one
 *    seller: neither is polled, or every order would import twice),
 *    `vendedor-invalido` (the seller id stored on the conta is outside its
 *    grammar — the callback never writes one, so a hand edit or a legacy row;
 *    a reconnect rewrites it),
 *    `lookback-invalido` (the bootstrap look-back the window sets is not a valid
 *    number of hours);
 *  - an answer from Amazon: `sem-permissao` (a 401/403 that a forced token
 *    refresh did not cure — a role grant), `limite-de-taxa` (429),
 *    `requisicao-recusada` (a 4xx on a request this poll built),
 *    `falha-transitoria` (5xx, network, timeout), `resposta-invalida` (a page or
 *    a row outside its shape);
 *  - this side: `fila-indisponivel` (the reads queue refused the enqueue the way
 *    a broken deploy does), `orcamento-esgotado` (the run's deadline arrived
 *    mid-drain).
 *
 * ⚠️ NOT members, on purpose: a parked conta, an app-secret refusal and an
 * expired pagination token — none is counted, so none can raise this aviso.
 *
 * Stored as an aviso PARAM, so the aviso schema itself does not validate it: a
 * code newer than the web build reaches the reader as a plain string, and
 * `mensagens.ts` falls back rather than printing `undefined`.
 */
export const motivoImportacaoParadaAmazonSchema = z.enum([
  'id-de-conta-invalido',
  'credencial-ausente',
  'credencial-invalida',
  'vendedor-duplicado',
  'vendedor-invalido',
  'lookback-invalido',
  'sem-permissao',
  'limite-de-taxa',
  'requisicao-recusada',
  'falha-transitoria',
  'resposta-invalida',
  'fila-indisponivel',
  'orcamento-esgotado',
]);
export type MotivoImportacaoParadaAmazon = z.infer<typeof motivoImportacaoParadaAmazonSchema>;

/** Named members of {@link motivoImportacaoParadaAmazonSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_IMPORTACAO_PARADA_AMAZON = {
  idDeContaInvalido: 'id-de-conta-invalido',
  credencialAusente: 'credencial-ausente',
  credencialInvalida: 'credencial-invalida',
  vendedorDuplicado: 'vendedor-duplicado',
  vendedorInvalido: 'vendedor-invalido',
  lookbackInvalido: 'lookback-invalido',
  semPermissao: 'sem-permissao',
  limiteDeTaxa: 'limite-de-taxa',
  requisicaoRecusada: 'requisicao-recusada',
  falhaTransitoria: 'falha-transitoria',
  respostaInvalida: 'resposta-invalida',
  filaIndisponivel: 'fila-indisponivel',
  orcamentoEsgotado: 'orcamento-esgotado',
} as const satisfies Record<string, MotivoImportacaoParadaAmazon>;

/**
 * Why one Amazon order needs a person — the `amazonPedidoPrecisaAtencao`
 * aviso's `params.motivo` AND its key's `janela`, a CODE the wording in
 * `apps/web/lib/avisos/mensagens.ts` renders (the {@link PENDENCIA_RECLAMACAO}
 * shape: a wording fix is retroactive). Ten members, each with its severity,
 * its machine resolver and its residue in the tipo's docblock entry above:
 *
 *  - **critico**: `divergencia-itens`, `logistica-desconhecida`,
 *    `aceitar-cancelamento`, `cancelado-so-no-erp`, and the two Easy Ship
 *    scheduling refusals `dimensoes-ausentes` and `agendamento-recusado`
 *    (step 15: raised by the scheduling task from PR 15-c, never by an import);
 *  - **atencao**: `status-desconhecido`, `cancelamento-solicitado`,
 *    `pacote-status-desconhecido`, `coleta-cancelada`.
 *
 * ⚠️ Only a reason a later import can see END is a member. A permanent fact of
 * an order is a pedido incidente, never a member here: this aviso has no dismiss
 * button, so a row nothing resolves stands until retention.
 *
 * Stored as an aviso PARAM, so the aviso schema itself does not validate it: a
 * code newer than the web build reaches the reader as a plain string, and
 * `mensagens.ts` falls back rather than printing `undefined`.
 */
export const motivoPedidoAmazonSchema = z.enum([
  'divergencia-itens',
  'logistica-desconhecida',
  'aceitar-cancelamento',
  'cancelado-so-no-erp',
  'status-desconhecido',
  'cancelamento-solicitado',
  'pacote-status-desconhecido',
  'coleta-cancelada',
  'dimensoes-ausentes',
  'agendamento-recusado',
]);
export type MotivoPedidoAmazon = z.infer<typeof motivoPedidoAmazonSchema>;

/** Named members of {@link motivoPedidoAmazonSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_PEDIDO_AMAZON = {
  divergenciaItens: 'divergencia-itens',
  logisticaDesconhecida: 'logistica-desconhecida',
  aceitarCancelamento: 'aceitar-cancelamento',
  canceladoSoNoErp: 'cancelado-so-no-erp',
  statusDesconhecido: 'status-desconhecido',
  cancelamentoSolicitado: 'cancelamento-solicitado',
  pacoteStatusDesconhecido: 'pacote-status-desconhecido',
  coletaCancelada: 'coleta-cancelada',
  dimensoesAusentes: 'dimensoes-ausentes',
  agendamentoRecusado: 'agendamento-recusado',
} as const satisfies Record<string, MotivoPedidoAmazon>;

/**
 * Why an Amazon conta's own setup needs a person — the
 * `amazonContaPrecisaAtencao` aviso's `params.motivo` AND its key's `janela`, a
 * CODE the wording in `apps/web/lib/avisos/mensagens.ts` renders. Eleven members,
 * all **atencao**, each with its raiser, its machine resolver and its residue in
 * the tipo's docblock entry above:
 *
 *  - raised by the order import (step 5): `conta-sem-operacao` (the conta names
 *    no operação) and `intermediador-divergente` (the marketplace document on
 *    an order does not match the conta's);
 *  - raised by the stock sync (step 12), one row per conta however many SKUs
 *    are involved (the per-SKU detail lives in the log and on each link doc):
 *    `estoque-sem-deposito` (the conta names no depósito),
 *    `estoque-deposito-sem-linhas` (the reconcile held back a send that would
 *    have zeroed a catalogue-scale share of the listings),
 *    `estoque-vinculos-recusados` (listing links a person must fix),
 *    `estoque-recusado-pela-amazon` (Amazon rejected a listing's stock update)
 *    and `feed-estoque-falhou` (a stock feed failed or could not be confirmed);
 *  - raised by the price push (step 13), one row per conta however many SKUs
 *    are involved: `preco-recusado-pela-amazon` (Amazon refused a listing's
 *    price), `feed-preco-falhou` (a price feed failed or could not be
 *    confirmed), `preco-faixa-invertida` (a promotional price above the normal
 *    one) and `preco-reducao-em-massa` (a price run held back a mass decrease).
 *
 * Stored as an aviso PARAM, with the same fallback contract as
 * {@link MOTIVO_PEDIDO_AMAZON}.
 */
export const motivoContaAmazonSchema = z.enum([
  'conta-sem-operacao',
  'intermediador-divergente',
  'estoque-sem-deposito',
  'estoque-deposito-sem-linhas',
  'estoque-vinculos-recusados',
  'estoque-recusado-pela-amazon',
  'feed-estoque-falhou',
  'preco-recusado-pela-amazon',
  'feed-preco-falhou',
  'preco-faixa-invertida',
  'preco-reducao-em-massa',
]);
export type MotivoContaAmazon = z.infer<typeof motivoContaAmazonSchema>;

/** Named members of {@link motivoContaAmazonSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_CONTA_AMAZON = {
  contaSemOperacao: 'conta-sem-operacao',
  intermediadorDivergente: 'intermediador-divergente',
  estoqueSemDeposito: 'estoque-sem-deposito',
  estoqueDepositoSemLinhas: 'estoque-deposito-sem-linhas',
  estoqueVinculosRecusados: 'estoque-vinculos-recusados',
  estoqueRecusadoPelaAmazon: 'estoque-recusado-pela-amazon',
  feedEstoqueFalhou: 'feed-estoque-falhou',
  precoRecusadoPelaAmazon: 'preco-recusado-pela-amazon',
  feedPrecoFalhou: 'feed-preco-falhou',
  precoFaixaInvertida: 'preco-faixa-invertida',
  precoReducaoEmMassa: 'preco-reducao-em-massa',
} as const satisfies Record<string, MotivoContaAmazon>;

/**
 * Why a Loja Integrada order is contested — the `lojaIntegradaPedidoContestado`
 * aviso's `params.motivo`, a CODE the wording in
 * `apps/web/lib/avisos/mensagens.ts` renders (the {@link PENDENCIA_RECLAMACAO}
 * shape: a wording fix is retroactive). One member per contesting situação
 * codigo, named by `situacaoPedidoLojaIntegrada.ts`'s table:
 *
 *  - `disputa` — `pagamento_em_disputa`: a HOLD; the payment still counts as
 *    paid, and the codigo may move on;
 *  - `chargeback` — `pedido_chargeback`; `devolvido` — `pagamento_devolvido`;
 *    `devolvido-sem-retorno` — `pagamento_devolvido_sem_retorno`: refunds,
 *    FINAL in Loja Integrada, raised only when the pedido's stock removal was
 *    already applied — and `devolvido` only when the payment was also captured
 *    (otherwise the import reverses or cancels the sale on its own).
 *
 * Stored as an aviso PARAM, so the aviso schema itself does not validate it: a
 * code newer than the web build reaches the reader as a plain string, and
 * `mensagens.ts` falls back rather than printing `undefined`.
 */
export const motivoPedidoContestadoLiSchema = z.enum([
  'disputa',
  'chargeback',
  'devolvido',
  'devolvido-sem-retorno',
]);
export type MotivoPedidoContestadoLi = z.infer<typeof motivoPedidoContestadoLiSchema>;

/** Named members of {@link motivoPedidoContestadoLiSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_PEDIDO_CONTESTADO_LI = {
  disputa: 'disputa',
  chargeback: 'chargeback',
  devolvido: 'devolvido',
  devolvidoSemRetorno: 'devolvido-sem-retorno',
} as const satisfies Record<string, MotivoPedidoContestadoLi>;

/**
 * Which reversal landed on a Loja Integrada pedido whose label was already
 * bought — the `lojaIntegradaReversaoComEtiqueta` aviso's `params.motivo`, a
 * CODE the wording in `apps/web/lib/avisos/mensagens.ts` renders. One member
 * per reversal codigo of `situacaoPedidoLojaIntegrada.ts`'s table:
 *
 *  - `cancelado` — `pedido_cancelado`;
 *  - `devolvido` — `pagamento_devolvido`;
 *  - `chargeback` — `pedido_chargeback`;
 *  - `devolvido-sem-retorno` — `pagamento_devolvido_sem_retorno`.
 *
 * A cancellation REQUEST (`cancelamento_solicitado`) and a dispute
 * (`pagamento_em_disputa`) are no reversal: neither has a member. Stored as an
 * aviso PARAM, with the same fallback contract as
 * {@link MOTIVO_PEDIDO_CONTESTADO_LI}.
 */
export const motivoReversaoComEtiquetaLiSchema = z.enum([
  'cancelado',
  'devolvido',
  'chargeback',
  'devolvido-sem-retorno',
]);
export type MotivoReversaoComEtiquetaLi = z.infer<typeof motivoReversaoComEtiquetaLiSchema>;

/** Named members of {@link motivoReversaoComEtiquetaLiSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_REVERSAO_COM_ETIQUETA_LI = {
  cancelado: 'cancelado',
  devolvido: 'devolvido',
  chargeback: 'chargeback',
  devolvidoSemRetorno: 'devolvido-sem-retorno',
} as const satisfies Record<string, MotivoReversaoComEtiquetaLi>;

/**
 * Why a mapped Loja Integrada shipping method cannot route an order — the
 * `lojaIntegradaFreteNaoSuportado` aviso's `params.motivo`, a CODE the wording
 * in `apps/web/lib/avisos/mensagens.ts` renders. One member per remedy:
 *
 *  - `alvo-ausente` — the mapped `int_frete` document does not exist (re-map);
 *  - `alvo-inativo` — it exists but is inactive (re-activate or re-map);
 *  - `tipo-nao-suportado` — its tipo is not one the import routes (Melhor
 *    Envio, motoboy, retirada na loja), nor a deliberate `fob` / `outros`;
 *  - `alvo-sem-servico` — a Melhor Envio target that names no service.
 *
 * Stored as an aviso PARAM, with the same fallback contract as
 * {@link MOTIVO_PEDIDO_CONTESTADO_LI}.
 */
export const motivoFreteNaoSuportadoLiSchema = z.enum([
  'alvo-ausente',
  'alvo-inativo',
  'tipo-nao-suportado',
  'alvo-sem-servico',
]);
export type MotivoFreteNaoSuportadoLi = z.infer<typeof motivoFreteNaoSuportadoLiSchema>;

/** Named members of {@link motivoFreteNaoSuportadoLiSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_FRETE_NAO_SUPORTADO_LI = {
  alvoAusente: 'alvo-ausente',
  alvoInativo: 'alvo-inativo',
  tipoNaoSuportado: 'tipo-nao-suportado',
  alvoSemServico: 'alvo-sem-servico',
} as const satisfies Record<string, MotivoFreteNaoSuportadoLi>;

/**
 * Why a Loja Integrada status write-back was not reflected as it should have
 * been — the `lojaIntegradaRastreioDivergente` aviso's `params.motivo`, a CODE
 * the wording in `apps/web/lib/avisos/mensagens.ts` renders (a wording fix is
 * retroactive). One member per thing a person must look at:
 *
 *  - the situação Loja Integrada shows forbids the write: `situacao-bloqueada`
 *    (stopped: a dispute, a cancellation request, a cancellation, a refund, a
 *    chargeback), `situacao-nao-paga` (not paid yet), `situacao-desconhecida`
 *    (a codigo the shared table does not know), `transicao-lateral` (Loja
 *    Integrada is ahead or sideways: never moved back, never crossed between a
 *    pickup and a shipment);
 *  - `situacao-sobrescrita` — a status set in the instant before our write was
 *    overwritten by it;
 *  - the tracking code: `objeto-divergente` (Loja Integrada holds another one),
 *    `objeto-invalido` (the ERP's code cannot be sent as stored), and
 *    `envio-divergente` (the pedido stores no Loja Integrada envio);
 *  - the identity and the read: `pedido-divergente` (the live envio is not the
 *    pedido's), `pedido-ausente` (the order is not found), and
 *    `restauracao-indisponivel` (no copy could be logged before the write, so it
 *    was not made);
 *  - the write itself: `escrita-recusada` (Loja Integrada refused it), `deriva`
 *    (it landed but reads back different), `tentativas-esgotadas` (it kept
 *    failing).
 *
 * Stored as an aviso PARAM, with the same fallback contract as
 * {@link MOTIVO_PEDIDO_CONTESTADO_LI}.
 */
export const motivoRastreioDivergenteLiSchema = z.enum([
  'situacao-bloqueada',
  'situacao-nao-paga',
  'situacao-desconhecida',
  'transicao-lateral',
  'situacao-sobrescrita',
  'objeto-divergente',
  'objeto-invalido',
  'envio-divergente',
  'pedido-divergente',
  'pedido-ausente',
  'restauracao-indisponivel',
  'escrita-recusada',
  'deriva',
  'tentativas-esgotadas',
]);
export type MotivoRastreioDivergenteLi = z.infer<typeof motivoRastreioDivergenteLiSchema>;

/** Named members of {@link motivoRastreioDivergenteLiSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_RASTREIO_DIVERGENTE_LI = {
  situacaoBloqueada: 'situacao-bloqueada',
  situacaoNaoPaga: 'situacao-nao-paga',
  situacaoDesconhecida: 'situacao-desconhecida',
  transicaoLateral: 'transicao-lateral',
  situacaoSobrescrita: 'situacao-sobrescrita',
  objetoDivergente: 'objeto-divergente',
  objetoInvalido: 'objeto-invalido',
  envioDivergente: 'envio-divergente',
  pedidoDivergente: 'pedido-divergente',
  pedidoAusente: 'pedido-ausente',
  restauracaoIndisponivel: 'restauracao-indisponivel',
  escritaRecusada: 'escrita-recusada',
  deriva: 'deriva',
  tentativasEsgotadas: 'tentativas-esgotadas',
} as const satisfies Record<string, MotivoRastreioDivergenteLi>;

/**
 * Why a store category left imported products without a category — the
 * `lojaIntegradaCategoriaSemVinculo` aviso's `params.motivo`, a CODE the
 * wording in `apps/web/lib/avisos/mensagens.ts` renders (a wording fix is
 * retroactive):
 *
 *  - `sem-vinculo`: the category has no link for the conta, and the run only
 *    links categories;
 *  - the category's chain was refused (the product import's category tree,
 *    `categoriaLojaIntegrada.ts`, decides it): `pai-ilegivel` (an ancestor's
 *    parent does not read), `pai-ausente` (an ancestor's parent is not in the
 *    store's list), `ciclo`, `profundidade` (deeper than the tree accepts).
 *
 * Every refusal of the tree EXCEPT its `ausente` (the category itself is not in
 * the store's list): no row is raised for it, since the tipo's own "gone from
 * the store's list" resolver would close it at once (see the tipo above).
 *
 * Stored as an aviso PARAM, with the same fallback contract as
 * {@link MOTIVO_PEDIDO_CONTESTADO_LI}.
 */
export const motivoCategoriaSemVinculoLiSchema = z.enum([
  'sem-vinculo',
  'pai-ilegivel',
  'pai-ausente',
  'ciclo',
  'profundidade',
]);
export type MotivoCategoriaSemVinculoLi = z.infer<typeof motivoCategoriaSemVinculoLiSchema>;

/** Named members of {@link motivoCategoriaSemVinculoLiSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_CATEGORIA_SEM_VINCULO_LI = {
  semVinculo: 'sem-vinculo',
  paiIlegivel: 'pai-ilegivel',
  paiAusente: 'pai-ausente',
  ciclo: 'ciclo',
  profundidade: 'profundidade',
} as const satisfies Record<string, MotivoCategoriaSemVinculoLi>;

/**
 * Why linked children of a Loja Integrada conta get no stock send — the
 * `lojaIntegradaEstoqueVinculo` aviso's `params.motivo` AND its key's entity, a
 * CODE the wording in `apps/web/lib/avisos/mensagens.ts` renders (a wording fix
 * is retroactive):
 *
 *  - `ambiguo`: one ERP produto carries two counting child links of the conta;
 *  - `duplicado`: one store product id is linked from two ERP produtos;
 *  - `sem-linha-na-loja`: the store's stock list, read whole, has no row for a
 *    linked child (a send's read answered "not found" is the same fact, seen
 *    one product at a time);
 *  - `ausente`: a link whose ERP produto document no longer exists;
 *  - `estoque-ambiguo`: two stock records at the conta's depósito, neither the
 *    canonical one;
 *  - `deposito-sem-registros` (PR 12-g): the daily reconcile's safety gate — more
 *    than 5% of the conta's evaluated children have a stock record at another
 *    depósito and none at the conta's, the signature of a misconfigured depósito
 *    (every listing would be pushed 0), so NONE of the conta's sends of that run
 *    were enqueued.
 *
 * Stored as an aviso PARAM, with the same fallback contract as
 * {@link MOTIVO_PEDIDO_CONTESTADO_LI}.
 */
export const motivoEstoqueVinculoLiSchema = z.enum([
  'ambiguo',
  'duplicado',
  'sem-linha-na-loja',
  'ausente',
  'estoque-ambiguo',
  'deposito-sem-registros',
]);
export type MotivoEstoqueVinculoLi = z.infer<typeof motivoEstoqueVinculoLiSchema>;

/** Named members of {@link motivoEstoqueVinculoLiSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_ESTOQUE_VINCULO_LI = {
  ambiguo: 'ambiguo',
  duplicado: 'duplicado',
  semLinhaNaLoja: 'sem-linha-na-loja',
  ausente: 'ausente',
  estoqueAmbiguo: 'estoque-ambiguo',
  depositoSemRegistros: 'deposito-sem-registros',
} as const satisfies Record<string, MotivoEstoqueVinculoLi>;

/**
 * The most ERP produto ids a stock-sync aviso's `params.amostra` lists (the
 * `lojaIntegradaEstoqueSemErp` and `lojaIntegradaEstoqueVinculo` rows); the
 * NUMBER beside it is the full count.
 */
export const MAX_AMOSTRA_AVISO_ESTOQUE_LI = 200;

/**
 * Why a Loja Integrada child's price did not land — the
 * `lojaIntegradaPrecoRecusado` aviso's `params.motivo`, a CODE the wording in
 * `apps/web/lib/avisos/mensagens.ts` renders (a wording fix is retroactive):
 *
 *  - `recusado`: the store refused the price write (a 3xx, or a 4xx other than
 *    429) on the task's last attempt; `params.status` carries the HTTP status;
 *  - `nao-refletido`: the write was accepted, but the store's price read back
 *    differs from what was sent, and the one follow-up that re-sent it found
 *    the same — the store does not keep that value.
 *
 * Stored as an aviso PARAM, with the same fallback contract as
 * {@link MOTIVO_PEDIDO_CONTESTADO_LI}.
 */
export const motivoPrecoRecusadoLiSchema = z.enum(['recusado', 'nao-refletido']);
export type MotivoPrecoRecusadoLi = z.infer<typeof motivoPrecoRecusadoLiSchema>;

/** Named members of {@link motivoPrecoRecusadoLiSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_PRECO_RECUSADO_LI = {
  recusado: 'recusado',
  naoRefletido: 'nao-refletido',
} as const satisfies Record<string, MotivoPrecoRecusadoLi>;

/**
 * Why the daily price reconcile sent nothing for some children of a Loja
 * Integrada conta — the `lojaIntegradaPrecoParado` aviso's `params.motivo` AND
 * its key's entity, a CODE the wording in `apps/web/lib/avisos/mensagens.ts`
 * renders (a wording fix is retroactive):
 *
 *  - `divergencia-em-massa`: the safety gate — more of the conta's children
 *    would be enqueued than one night may send (more than the larger of 50
 *    and 10% of the evaluated children — those whose store price the night's
 *    by-id read got back and diffed; refused lowerings, deferred rows and
 *    non-converging ones are not counted), the signature of a tabela
 *    re-point or a whole-catalogue reprice nobody pushed, so NONE of the
 *    conta's price sends of that run were enqueued. "Atualizar preços" is the
 *    reviewed way to send them;
 *  - `nao-converge`: a child sent on each of the last two runs, with the same
 *    target and the same store value both times, still does not show the ERP
 *    price; it is not sent again until either changes.
 *
 * Stored as an aviso PARAM, with the same fallback contract as
 * {@link MOTIVO_PEDIDO_CONTESTADO_LI}.
 */
export const motivoPrecoParadoLiSchema = z.enum(['divergencia-em-massa', 'nao-converge']);
export type MotivoPrecoParadoLi = z.infer<typeof motivoPrecoParadoLiSchema>;

/** Named members of {@link motivoPrecoParadoLiSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_PRECO_PARADO_LI = {
  divergenciaEmMassa: 'divergencia-em-massa',
  naoConverge: 'nao-converge',
} as const satisfies Record<string, MotivoPrecoParadoLi>;

/**
 * The most ERP produto ids a price-sync aviso's `params.amostra` lists (the
 * `lojaIntegradaPrecoSemErp`, `lojaIntegradaPrecoNaoBaixado` and
 * `lojaIntegradaPrecoParado` rows); the NUMBER beside it is the full count.
 */
export const MAX_AMOSTRA_AVISO_PRECO_LI = 200;

/**
 * Why an `anuncioForaDaSincronizacao` anúncio is out of reach — the aviso's
 * `params.situacao` (and its `motivo`), a CODE the wording in
 * `apps/web/lib/avisos/mensagens.ts` renders, so a wording fix is retroactive.
 *
 * One member per finding a HUMAN must fix, each with its own remedy: a link on a
 * variation child (re-point it at the family parent), a cadastro whose `paiId`
 * is neither null nor a usable id (fix the cadastro), and a link that outlived
 * its produto (end the anúncio, or remove the orphan link).
 *
 * ⚠️ Its own closed set, NOT the walk's `NAO_ENUMERADO_*` codes. Those are an
 * `apps/mercado-livre` constant this browser-safe package cannot import, and they
 * carry a fourth member — the produto missing the conta — that the audit HEALS
 * and never raises, so there is deliberately no `conta-fora-do-produto` here.
 *
 * Stored as an aviso PARAM (`z.record(string, string | number)`), so the aviso
 * schema itself does not validate it: a code newer than the web build reaches
 * the reader as a plain string, and `mensagens.ts` falls back rather than
 * printing `undefined`.
 */
export const situacaoAnuncioForaDaSincronizacaoSchema = z.enum([
  'link-em-variacao',
  'pai-id-invalido',
  'produto-ausente',
]);
export type SituacaoAnuncioForaDaSincronizacao = z.infer<
  typeof situacaoAnuncioForaDaSincronizacaoSchema
>;

/** Named members of {@link situacaoAnuncioForaDaSincronizacaoSchema} — see `delfrance/prefer-schema-enum`. */
export const SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO = {
  linkEmVariacao: 'link-em-variacao',
  paiIdInvalido: 'pai-id-invalido',
  produtoAusente: 'produto-ausente',
} as const satisfies Record<string, SituacaoAnuncioForaDaSincronizacao>;

/* -------------------------------------------------------------------------- */
/*                              Route builders                                */
/* -------------------------------------------------------------------------- */

/**
 * The in-app routes an aviso may point at, as builders rather than literals.
 *
 * A producer stores its route on the document (`urlInterna.rota`), which makes
 * the aviso self-contained — the bell renders a link with no lookup. The cost is
 * that the route FREEZES at write time: resolved avisos live 90 days, unresolved
 * ones stand indefinitely, and the writer is a Cloud Function with no dependency
 * edge to `apps/web`, so a route rename there is typechecked against nothing.
 *
 * This is the mitigation. Every producer calls a builder here instead of writing
 * a literal, so each shape has exactly one definition — and
 * `apps/web/lib/avisos/rotas.test.ts` walks `app/(app)/**` asserting every
 * `padrao` below resolves to a real route directory. Without that test this is
 * only a convention, and conventions drift *toward plausible* (#1369).
 *
 * `padrao` is the Next.js route pattern; `build` produces the concrete path.
 * They are pinned against each other in `aviso.test.ts` so one cannot be edited
 * without the other.
 */
export const ROTAS_AVISO = {
  canalShopee: {
    padrao: '/canais/shopee/[id]',
    build: (integracaoId: string) => `/canais/shopee/${integracaoId}`,
  },
  canalMercadoLivre: {
    padrao: '/canais/mercado-livre/[id]',
    build: (integracaoId: string) => `/canais/mercado-livre/${integracaoId}`,
  },
  canalWhatsapp: {
    padrao: '/canais/whatsapp/[id]',
    build: (integracaoId: string) => `/canais/whatsapp/${integracaoId}`,
  },
  canalLojaIntegrada: {
    padrao: '/canais/loja-integrada/[id]',
    build: (integracaoId: string) => `/canais/loja-integrada/${integracaoId}`,
  },
  canalAmazon: {
    padrao: '/canais/amazon/[id]',
    build: (integracaoId: string) => `/canais/amazon/${integracaoId}`,
  },
  // The conta LIST, for the two per-APPLICATION Amazon avisos (the LWA app
  // secret): they belong to no conta, so there is no `[id]` page to open.
  canalAmazonLista: {
    padrao: '/canais/amazon',
    build: () => '/canais/amazon',
  },
  // ⚠️ `/pedidos/[id]` is NOT navigable — it is a bare directory holding
  // `editar/` and `nfe/`, with no page of its own. The whole app links to
  // `/pedidos/{id}/editar` (see `pedidos/_components/direcao.ts`). Caught by
  // `apps/web/lib/avisos/rotas.test.ts`, which is what it is for.
  pedido: {
    padrao: '/pedidos/[id]/editar',
    build: (pedidoId: string) => `/pedidos/${pedidoId}/editar`,
  },
  conversa: {
    padrao: '/chat/[id]',
    build: (conversaId: string) => `/chat/${encodeURIComponent(conversaId)}`,
  },
  produto: {
    padrao: '/produtos/[id]',
    build: (produtoId: string) => `/produtos/${produtoId}`,
  },
  // ⚠️ The CHECKOUT, not `pedido`: the form's Frete tab is read-only for a marketplace
  // pedido, while the checkout emits the NF-e, prints the DANFE and fetches the label.
  despachoCheckout: {
    padrao: '/despacho/checkout',
    build: (pedidoId: string) => `/despacho/checkout?pedido=${encodeURIComponent(pedidoId)}`,
  },
  inicio: {
    padrao: '/inicio',
    build: () => '/inicio',
  },
} as const;

export type RotaAvisoKey = keyof typeof ROTAS_AVISO;

/* -------------------------------------------------------------------------- */
/*                                  Schema                                    */
/* -------------------------------------------------------------------------- */

/**
 * Where an aviso sends the operator inside the ERP. `campo` names the field to
 * focus or highlight on arrival — a background listing write rejected by the
 * channel has no open form to surface into, so the route alone is not enough to
 * act on.
 */
export const urlInternaAvisoSchema = z
  .object({
    rota: z.string().min(1).describe('Rota'),
    campo: z.string().nullable().default(null).describe('Campo'),
  })
  .passthrough();
export type UrlInternaAviso = z.infer<typeof urlInternaAvisoSchema>;

/**
 * Aviso — `avisos`. The in-app operator notification inbox: one row per
 * operator-actionable business event, written by the Admin SDK, read by the bell
 * in the app shell.
 *
 * ## What belongs here, and what emphatically does not
 *
 * `avisos` carries **operator-actionable business events** — an authorization
 * expiring, an order awaiting a decision, an NF-e upload rejected for a fixable
 * configuration reason — where the audience is the person who can fix it and the
 * fix is in this app.
 *
 * It carries **no webhook plumbing telemetry**. That distinction is not a
 * preference: #809 proposed an ERP screen over `notificacoesMercadoLivre` and was
 * closed `wontfix` because "it is a failures-only processing log. Whoever needs
 * to investigate a parked notification is a dev, and devs have Cloud Logging."
 * That reasoning still holds, and nothing here should erode it. If a parked
 * notification means a business event was lost, raise an aviso about the
 * **business event**, never about the parked document.
 *
 * ## Identity and races
 *
 * The document id IS the dedup key ({@link chaveDeAviso}) — deliberately not
 * stored as a field, so an id and a field can never disagree. That makes the
 * write idempotent by construction (root `CLAUDE.md` rule 7, tier 0): the same
 * logical event reaching us twice from two producers (the weekly Shopee expiry
 * sweep and Shopee's own `push 12`) merges onto one row instead of duplicating.
 * Repeats bump {@link ocorrencias} with `FieldValue.increment`, which is tier 0
 * again — nothing to compare, nothing to lose.
 *
 * `relogioEvento` is the tier-2 escape hatch for genuinely out-of-order provider
 * events: compare stored against incoming inside a transaction, drop when not
 * fresher, and advance it on the write that WINS.
 */
export const avisoSchema = z
  .object({
    tipo: tipoAvisoSchema.describe('Tipo'),
    severidade: severidadeAvisoSchema.describe('Severidade'),
    canal: canalAvisoSchema.nullable().default(null).describe('Canal'),
    /**
     * Values the read-time wording interpolates (`{ loja: 'Delfrance', dias: 29 }`)
     * — **structured params, never a rendered sentence**. The pt-BR text lives in
     * `apps/web/lib/avisos/mensagens.ts` keyed on `tipo`, so fixing a wording
     * applies retroactively to every row already written. Same reason the Shopee
     * plan stores `precoMotivos` as codes.
     */
    params: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
    /**
     * The provider's own code for WHY, where one exists — Shopee's
     * `authorize_type`, an NF-e upload error number, a `violation_type`. Kept
     * separate from `tipo` because the operator ACTION differs per reason while
     * the event class does not: five de-authorization reasons, five remedies.
     */
    motivo: z.string().nullable().default(null).describe('Motivo'),
    /**
     * Routing hint. `null` = everyone who can act, which is the normal case for
     * machine sweeps; a uid for something genuinely personal ("your bulk price
     * job finished with 40 failures").
     *
     * ⚠️ **Not a security boundary.** The generated ruleset can only express
     * `isSuperUser() || p('d_aviso', 1)` — there is no `resource.data` hook — so
     * every operator can read every row regardless of what this says. The bell
     * filters on it client-side, over documents already in the local cache.
     */
    destinatarioUid: z.string().nullable().default(null).describe('Destinatário'),
    urlInterna: urlInternaAvisoSchema.nullable().default(null).describe('Link interno'),
    /**
     * A provider-supplied external link, for what is fixable only on their site.
     *
     * ⚠️ Untrusted input — it arrives from a provider API. Never hand it to an
     * `href` without {@link urlExternaSegura}.
     */
    urlExterna: z.string().nullable().default(null).describe('Link externo'),
    /**
     * A deadline the PROVIDER supplied — a violation's `fix_deadline_time`, a
     * return's `due_date`, a `ship_by_date`. Copied, never computed: we do not
     * know their business-day rules, and a deadline we invented is worse than
     * none.
     */
    prazo: microsSinceEpoch('Prazo').nullable().default(null),
    criadoEm: microsSinceEpoch('Criado em'),
    atualizadoEm: microsSinceEpoch('Atualizado em'),
    /** Starts at 1 for the first stored observation (open or resolved); each later raise increments it. */
    ocorrencias: z.number().int().positive().default(1).describe('Ocorrências'),
    /**
     * The provider's event clock for the delivery that last won, in whatever unit
     * that provider uses. ⚠️ Compare only against another value of the SAME
     * provider: `ultimaModificacao` is µs on pedido/produto but ms on the ML
     * links, and a cross-unit comparison is a guard that never fires.
     */
    relogioEvento: z.number().int().nullable().default(null),
    /**
     * When a machine resolved it — a **timestamp, not a boolean**, following
     * `disputaAbertaEm`: null/not-null answers the guard, and the value
     * additionally says how long the aviso stood, which is the only way to tell
     * a fast fix from one nobody noticed for a week.
     */
    resolvidoEm: microsSinceEpoch('Resolvido em').nullable().default(null),
    resolucaoMotivo: z.string().nullable().default(null).describe('Motivo da resolução'),
  })
  .passthrough();

export type Aviso = z.infer<typeof avisoSchema>;

export const avisoMeta: CollectionMetadata = {
  collectionPath: 'avisos',
  permissions: {
    read: PERM_AVISO_READ,
    write: PERM_AVISO_WRITE,
    delete: PERM_AVISO_DELETE,
  },
  // Written exclusively through the Admin SDK (sweeps, task handlers, triggers).
  // The generator emits `allow create, update, delete: if false` with no `su`
  // bypass, so the write/delete bits above gate nothing — they exist because
  // `resolvePermissions` requires one PERM bit per action.
  //
  // ⚠️ This also forbids an in-app "dismiss" button, deliberately: it forces
  // every `tipo` to name its machine resolver instead of leaning on the operator
  // to tidy up. Adding one later means `serverOwnedFields` (mutually exclusive
  // with `serverOwned`) or an authed route on a channel backend — the latter
  // touches no ruleset and is the cleaner upgrade.
  serverOwned: true,
  // The bell's query: everything unresolved, newest first, one page. Declaring it
  // is what makes the composite index MANDATORY — `delfrance/default-query-needs-index`
  // plus the `defaultQuery.indexes` backstop. On this Enterprise edition an
  // unindexed listener raises no error and offers no index link; it silently
  // full-scans and bills data scanned, and `limit` shrinks the RESULT, not the
  // scan. A hand-rolled `onSnapshot` in a component would be invisible to both
  // gates, which is exactly why the query lives here.
  defaultQuery: {
    where: [{ field: 'resolvidoEm', value: null }],
    orderBy: [{ field: 'criadoEm', direction: 'desc' }],
    limit: 50,
    columns: ['severidade', 'tipo', 'canal', 'criadoEm'],
  },
};

export const aviso = { schema: avisoSchema, meta: avisoMeta };

/* -------------------------------------------------------------------------- */
/*                         Per-user read state (bare)                         */
/* -------------------------------------------------------------------------- */

/**
 * `avisosLeitura/{uid}` — one document per operator, holding what they have read.
 *
 * ⚠️ **Deliberately NOT a `DomainSchema` and NOT in `ALL_DOMAINS`.** A registered
 * meta would emit `allow write: if isSuperUser() || p('d_aviso', 2)`, letting any
 * operator overwrite anyone else's read state; and adding a stricter match block
 * on the same path would not help, because Firestore ORs every matching `allow`
 * — a second block WIDENS access, it cannot narrow it. So the only rule for this
 * path is the hand-written `EXTRA_MATCH_BLOCK` in `@delfrance/rules-gen`, scoped
 * to `request.auth.uid == uid` and checking each write against this schema's
 * fields — no other key, `ultimaVisualizacaoUs` an int, `lidos` a list of at
 * most {@link AVISOS_LEITURA_MAX_LIDOS} entries.
 *
 * That is the `grupoEconomico` shape exactly (schema outside `ALL_DOMAINS`, one
 * extra block, a `defineCollection` handle in `apps/web`, and an allow-list entry
 * in `collectionCoverage.test.ts`), with one difference worth knowing: that block
 * is read-only, this one grants the client a WRITE.
 *
 * Read state is per `(operator, aviso)` because `avisos` is a shared inbox — a
 * `lida` boolean on the aviso itself would mean "somebody read it", and the first
 * operator to open the panel would silence the bell for everyone else.
 */
export const AVISOS_LEITURA_COLLECTION_PATH = 'avisosLeitura';

export const avisosLeituraSchema = z
  .object({
    /** Everything created at or before this instant counts as read. */
    ultimaVisualizacaoUs: microsSinceEpoch('Última visualização').default(0),
    /**
     * Avisos read individually SINCE `ultimaVisualizacaoUs`, one
     * {@link entradaDeLeitura} per read — `<avisoId>@<criadoEm>`, the aviso id
     * AND the version the operator saw, **never a bare id**.
     *
     * ⚠️ The version is the point. `escreverAviso` reopens a resolved aviso under
     * the SAME document id with a fresh `criadoEm`, precisely so it re-alerts. A
     * bare id would keep matching after that reopen and the problem that came
     * back would stay silenced until somebody pressed "marcar todas"; an entry
     * names the version it covered and stops matching the moment `criadoEm`
     * moves. A repeat keeps `criadoEm`, so it keeps matching — which is what dedup
     * is for.
     *
     * {@link marcarTodosComoLidos} advances the watermark and clears this array
     * in the same write, so it holds only reads made since the last "marcar
     * todas como lidas".
     *
     * ⚠️ That is a reset, **not a bound**: an operator who only ever marks rows
     * individually never triggers it, and the array grows by one per individual
     * read. Re-reading a REOPENED aviso adds a second entry for the same id; the
     * older one never matches again and waits for the same reset. Slow, but real,
     * and worth stating rather than implying otherwise.
     *
     * The bound is the RULESET's: {@link AVISOS_LEITURA_MAX_LIDOS}. A write that
     * would leave more entries than that is refused, so the next individual read
     * fails until "marcar todas como lidas" resets the array.
     *
     * Deliberately not pruned client-side. Dropping ids that have left the
     * visible page would need a read-modify-write, and the write path uses
     * `arrayUnion` precisely because the client SDK has no `lastUpdateTime`
     * precondition (`apps/web/CLAUDE.md` rule 3): two tabs marking different
     * avisos at once would start losing one of the two. Trading a slow, visible
     * growth for a silent lost update is the wrong direction. If it ever matters,
     * the server can prune — it has the preconditions the browser lacks.
     */
    lidos: z.array(z.string()).default([]),
  })
  .passthrough();

export type AvisosLeitura = z.infer<typeof avisosLeituraSchema>;

/**
 * The most `avisosLeitura.lidos` entries the generated ruleset accepts on a
 * client write (`@delfrance/rules-gen`, the `avisosLeitura/{uid}` block).
 *
 * Sized so the cap, not Firestore's 1 MiB document limit, is what stops the
 * array: a typical entry (`chaveDeAviso` output, `@`, a 16-digit µs stamp) is
 * well under 110 bytes, so 5,000 of them stay near half a MiB. Legitimate use
 * sits far below it — the bell lists at most 50 open avisos, and "marcar todas
 * como lidas" empties the array. Raising it is safe; lowering it below a live
 * document's length refuses that operator's next individual read.
 */
export const AVISOS_LEITURA_MAX_LIDOS = 5000;

/* -------------------------------------------------------------------------- */
/*                                Pure folds                                  */
/* -------------------------------------------------------------------------- */

/**
 * Firestore document-id constraints we must not violate, since {@link chaveDeAviso}
 * output IS the id: no `/` (it would fork a subcollection path), not `.` or `..`,
 * no leading `__`, and at most 1500 bytes.
 */
const SEPARADOR_CHAVE = ':';
const MAX_BYTES_CHAVE = 1500;

/**
 * Normalize one segment of a dedup key. `/` is the dangerous one — an outerRef
 * like `documents/usuarios/abc` would otherwise turn a document id into a nested
 * path — but any control or reserved character is folded for the same reason.
 *
 * ⚠️ **{@link SEPARADOR_CHAVE} itself is in the set, and that is the whole
 * point.** Leaving it intact would let a colon inside a segment shift the
 * segment boundaries: `conta: 'loja:123'` and `(conta: 'loja', entidade: '123')`
 * would join to the same string, so two unrelated operator events would collapse
 * onto one document — one aviso lost, silently, with `ocorrencias` reading as a
 * plausible repeat. Colons in segments are not hypothetical: a violation key is
 * `item-9:BANNED` and an ISO instant in `janela` carries them too.
 *
 * ⚠️ This is an equivalence fold: two inputs differing only in folded characters
 * produce the SAME aviso — `a/b`, `a:b` and `a_b` are one key. That is the
 * accepted cost, and `aviso.test.ts` pins it both ways: pairs that must collapse
 * AND near-misses that must stay distinct.
 */
function segmentoChave(valor: string | number): string {
  return String(valor)
    .replace(/[/\\.#[\]:]/g, '_')
    .replace(/\s+/g, '_')
    .trim();
}

export interface ChaveAvisoInput {
  tipo: TipoAviso;
  /** The account/integration the event belongs to, when it belongs to one. */
  conta?: string | null;
  /** The specific entity — an `order_sn`, an `item_id`, a `return_sn`. */
  entidade?: string | null;
  /**
   * What makes two otherwise-identical events DIFFERENT occurrences rather than
   * a repeat of one. For a recurring warning this is the window it refers to
   * ("expiry on 2026-11-02"), NOT the delivery: the weekly sweep and Shopee's
   * `push 12` describe the same expiry and must collapse onto one row, while the
   * same conta in two different expiry windows must not.
   */
  janela?: string | null;
}

/**
 * The dedup identity of an aviso, and its Firestore document id.
 *
 * Keying on `(tipo, conta, entidade, janela)` rather than on the delivery is the
 * whole point: provider notifications are at-least-once, arrive out of order, are
 * re-driven hours later by sweeps, and are frequently duplicated by a pull
 * backstop covering the same event. Anything keyed on a delivery id produces one
 * row per attempt.
 */
export function chaveDeAviso(input: ChaveAvisoInput): string {
  const chave = [input.tipo, input.conta, input.entidade, input.janela]
    .map((parte) => (parte == null || parte === '' ? '' : segmentoChave(parte)))
    .join(SEPARADOR_CHAVE)
    .replace(/:+$/, '');

  // `TextEncoder`, not `Buffer.byteLength`: this package is reached from
  // `apps/web`, so everything in it must be browser-safe.
  if (new TextEncoder().encode(chave).length > MAX_BYTES_CHAVE) {
    throw new RangeError(
      `chaveDeAviso: chave excede ${String(MAX_BYTES_CHAVE)} bytes e não pode ser um id de documento: ${chave.slice(0, 80)}…`,
    );
  }
  return chave;
}

/**
 * The `avisosLeitura.lidos` entry recording that an operator read
 * `avisoId` AS OF `criadoEmUs` — the version they saw, not the moment they
 * clicked.
 *
 * ⚠️ **A version, never a clock reading.** `criadoEm` is stamped by a Cloud
 * Function and the read happens in a browser, so "read at <browser now>"
 * compared against `criadoEm` would compare two different clocks — the trap
 * {@link marcarTodosComoLidos} documents. A client running slow would record its
 * read "before" a reopen it had already seen, and the row it just marked would
 * stay bold. Equality on the version the operator saw involves no clock at all.
 *
 * ⚠️ This is an equivalence fold — it decides when two reads are "the same" — so
 * its scope is pinned both ways in `aviso.test.ts`. Ids CAN contain `@`
 * ({@link chaveDeAviso} does not fold it), but `String(number)` never does, so
 * the LAST `@` splits an entry uniquely: no two `(avisoId, criadoEm)` pairs can
 * produce the same string.
 */
export function entradaDeLeitura(avisoId: string, criadoEmUs: number): string {
  return `${avisoId}@${String(criadoEmUs)}`;
}

/**
 * Is this aviso unread FOR THIS OPERATOR, and addressed to them at all?
 *
 * Pure and total so the bell, the `/inicio` list and any future consumer cannot
 * disagree — the failure mode #1369 documents, where two copies of one rule drift
 * toward plausible and both look right in review.
 *
 * An individual read covers only the VERSION it names ({@link entradaDeLeitura}):
 * a repeat keeps `criadoEm` and stays read, a reopen moves it and reads as unread
 * again — the re-alert `escreverAviso` promises. ⚠️ A bare id in `lidos` counts
 * for nothing, deliberately: honouring it "for compatibility" is exactly the
 * check that kept a reopened aviso silenced.
 */
export function avisoNaoLido(
  aviso: Pick<Aviso, 'criadoEm' | 'destinatarioUid' | 'resolvidoEm'>,
  avisoId: string,
  leitura: AvisosLeitura | null,
  uid: string,
): boolean {
  if (aviso.resolvidoEm != null) return false;
  if (aviso.destinatarioUid != null && aviso.destinatarioUid !== uid) return false;
  if (leitura == null) return true;
  if (leitura.lidos.includes(entradaDeLeitura(avisoId, aviso.criadoEm))) return false;
  return aviso.criadoEm > leitura.ultimaVisualizacaoUs;
}

/**
 * The next read state after marking every currently-visible aviso read.
 *
 * ⚠️ Clearing `lidos` is not an optimisation, it is what BOUNDS the array: the
 * watermark now covers everything those ids referred to. Advancing one without
 * clearing the other grows the array forever; clearing without advancing marks
 * nothing read.
 *
 * ⚠️ **Pass the newest `criadoEm` the operator can actually SEE — never a clock
 * reading.** The rows are stamped by a Cloud Function and the panel runs in a
 * browser, so a "now" taken here is a DIFFERENT clock from the one the watermark
 * is compared against. A client running a few minutes fast would mark avisos
 * read that have not been raised yet: they arrive already counted as read and
 * the bell never lights for them. The newest visible `criadoEm` is also the
 * truthful definition of "I have seen everything up to here".
 */
export function marcarTodosComoLidos(ateCriadoEmUs: number): AvisosLeitura {
  return { ultimaVisualizacaoUs: ateCriadoEmUs, lidos: [] };
}

/**
 * A stored internal route is only safe to render as a link if it is genuinely
 * internal. Returns the route when it is, `null` otherwise.
 *
 * `avisos` is `serverOwned`, so only our own producers write `urlInterna` — but
 * `rota` is built from provider-supplied ids, nothing forces a producer through
 * {@link ROTAS_AVISO}, and a stored value outlives the code that wrote it. This
 * makes "internal" true by construction rather than by convention, and it is the
 * convention that drifts.
 *
 * ⚠️ `//evil.com` starts with `/` and is PROTOCOL-RELATIVE — a browser navigates
 * off-site. A bare `startsWith('/')` is not the check.
 */
export function rotaInternaSegura(rota: string | null | undefined): string | null {
  if (rota == null || rota === '') return null;
  if (!rota.startsWith('/')) return null;
  if (rota.startsWith('//')) return null;
  return rota;
}

/**
 * A provider-supplied URL is only safe to render as a link if it is `https:` and
 * points somewhere we expect. Returns the URL when it passes, `null` otherwise —
 * never throws, because a malformed link must degrade to "no button", not to a
 * broken panel.
 */
export function urlExternaSegura(
  url: string | null | undefined,
  hostsPermitidos: ReadonlyArray<string>,
): string | null {
  if (url == null || url === '') return null;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (err) {
    if (err instanceof TypeError) return null;
    throw err;
  }

  if (parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase();
  const permitido = hostsPermitidos.some(
    (allow) => host === allow.toLowerCase() || host.endsWith(`.${allow.toLowerCase()}`),
  );
  return permitido ? parsed.toString() : null;
}
