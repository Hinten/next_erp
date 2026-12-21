# lib/shopee/pedidos/ — the order's money, payments, settlement and shipment tracking (steps 5–7)

Moved out of `apps/shopee/CLAUDE.md` in step 12 (#1520) to free the Codex
instruction budget (`.codex/project-config.test.mjs`). The payments and
shipment sections were the guide's own bytes; nothing needed repairing — both
`##` heading lines stayed in the guide as stubs, and the one internal "below"
points inside its own section. ⚠️ The one byte-level difference:
`**/CLAUDE.md` is `.prettierignore`d and this file is not, so Prettier aligned
the settle-live table's pipes. The money section was added on 2026-11-24, when
the guide kept only a pointer to it.

## The order's money (`dinheiroShopee.ts`, 2026-11-24)

ONE pure module — no Firestore, no wire call, no clock, the `dinheiroAmazon.ts`
shape — closes one order's money; `itens.ts`, `orderFreteMapping.ts`,
`orderMapping.ts`, `pagamentoMapping.ts` and the importer only consume it. The
rule is legacy parity — Lucas's decision of 2026-11-24
(`.old/packages/canais_de_venda/shopee/lib/src/tasks.dart:583-603`, the floor at
`:464-511` and `:586-670`): the NF-e states what the buyer paid, buyer-side
offsets as discount, with a floor. Shopee's guide 382 shows another formula and
leaves the choice to the seller's fiscal team.

- **The line.** `precoDeVenda = discounted_price ÷` the escrow's own
  `quantity_purchased` (the detail fallback when no escrow row pairs);
  `descontoUnitario = (discount_from_coin + discount_from_voucher_shopee +
discount_from_voucher_seller) ÷ quantity`, rounded and clamped at 0.
  `seller_discount` / `shopee_discount` are NOT added: `discounted_price` is
  already net of them. Four real BR orders (2026-11-24) close to the centavo on
  `buyer_total_amount = Σ discounted_price − Σ (those three offsets) +
buyer_paid_shipping_fee`.
- **The order level runs only when the escrow ANSWERS** (`totalDoCompradorShopee`)
  — `order_income` with a finite `buyer_paid_shipping_fee` and a positive
  `buyer_total_amount`, or a ZERO one on a PAID order whose lines carry money
  (vouchers and coins covered it all — the floor's own case). So an unpaid
  order's all-zero escrow writes no zero anywhere, and an estimate never enters
  the residual. The freight paid is `buyer_paid_shipping_fee` VERBATIM, `0`
  included (a free-shipping order); without the escrow it is
  `estimated_shipping_fee`, which the paid re-import corrects unless the pedido
  is frozen. `custoCalculado` = the escrow's `actual_shipping_fee` (> 0) ?? the
  detail's ?? the estimate. `freteDoPedidoShopee` is the ONE reader of both.
- **The residual** `r = Σ line nets + freight paid − buyer_total_amount`.
  `|r| ≤ 0.01` closes; `r > 0.01` is an un-itemized offset (`pix_discount`,
  `payment_promotion`) and becomes `descontoTotal`, which the NF-e apportions
  over the lines; a negative `r` within one centavo PER UNIT is the lines' own
  per-unit rounding (`toleranciaDeArredondamento`) and closes; a negative `r`
  that the buyer's card-instalment charge explains to within that same bound
  closes as `encargo-do-comprador` (`encargoDoCompradorShopee`, below); anything
  else below the bound invents nothing — the pagamento states the NF-e total
  and the import files ONE `shp-pagamento-divergente` incidente (deterministic
  id, `create`, Amazon's `pagamento-divergente` rule).
- **The buyer's instalment charge** (`encargoDoCompradorShopee`, 2026-12-18). A
  buyer paying by card in instalments pays a financing charge on top of the
  goods; `buyer_total_amount` includes it, the escrow is computed without it,
  and the seller never receives it. The field is
  `buyer_payment_info.initial_buyer_txn_fee`: over 464 BR imports it was
  positive on exactly the 34 whose buyer paid above lines + freight, and equal
  to that excess on all 34 (`order_income.buyer_transaction_fee` read `0` on 2
  of them, so it is not the field). It is a CHECKOUT snapshot, so it counts
  only while the snapshot's `buyer_total_amount` still equals the live one — a
  refund that moved the live total turns it off and the order falls back to
  `pago-acima` + incidente. The NF-e and `valor` never contained it (`vNF` is
  the goods); it leaves the `tarifas` spread and the cupom leg's arithmetic,
  and files no incidente.
- **The floor.** The NF-e goods total never goes below `max(R$ 5,00, 50 % × Σ
original_price, custoCalculado)` — `PISO_NFE_MINIMO_REAIS` and
  `FRACAO_MINIMA_DO_ORIGINAL`, the legacy values; tune them only with evidence.
  When it binds, the line discounts are scaled down (largest remainder, to the
  centavo), then `descontoTotal`, and the NF-e total beyond what the buyer paid
  toward it becomes a second pagamento: forma `outros`, `descricaoPagamento`
  "Cupom de desconto Shopee" (the NF-e's `xPag` beside tPag 99), the buyer leg's
  status, `tarifas: 0`, at the legacy identity `<order_sn>-desconto`. That holds
  on `pago-acima` too — the buyer leg is then what the buyer paid, so no
  incidente. The floor never raises a line above its own `discounted_price`.
- **The modalidade.** The freight block is seeded, on CREATE only, with the
  conta's `modalidadeFreteImportacao ?? FOB` — as Mercado Livre, Amazon and Loja
  Integrada read it; an existing pedido is priced with its STORED block's. FOB
  stays FOB when the buyer paid freight.
- **The totals.** `vNF` (`totalDaNotaShopee`) is `derivePedidoFreteTotals` over
  the lines and `descontoTotal` with the freight member only under CIF — the
  NF-e emits `vFrete` for that modalidade alone. The pedido's `valorCobrado` is
  the same derive WITH the freight, as the web recomputes it, so an operator
  save changes nothing. Once the escrow answers, the pagamentos sum to `vNF`:
  the buyer leg is `vNF − cupom` (= `buyer_total_amount` minus the freight it
  paid unless CIF), plus the cupom leg.
- **Without the escrow** (no `order_income`, a contained `get_escrow_detail`
  failure, a refused kit parse) there is no residual and no floor, and the buyer
  leg is the detail's `total_amount` (else the pedido's own total) — the
  pre-2026-11-24 anchor, kept so that lines not net of a voucher make the NF-e
  refuse (cStat 865) instead of stating a pre-voucher value. On a PAID order
  that money is PROVISIONAL (`provisorio`): a CREATE writes it, but an update of
  an existing pedido keeps the stored lines' price and discount, `valorCobrado`,
  `descontoTotal`, the freight figures (`orderPedidoTx.ts`) and the stored
  pagamentos' DATA (`pagamentoTx.ts`, the degraded-delivery freeze), so a later
  escrow failure never undoes money an earlier delivery closed.

The four real orders, amounts only, are `testing/vetoresDinheiro.ts`;
`dinheiroShopee.test.ts` pins each arm with a near-miss and `totais.test.ts`
pins Σ pagante = `vNF` over every escrow vector through the shared pure
functions (and that the no-escrow arm deliberately does not close).
⚠️ The cupom leg is counted APART from the payment legs, because it follows the
floor, which the pedido re-derives on every delivery: on a pedido no human froze,
an escrow-backed delivery that no longer maps it RETIRES it (`estornado`,
`valor` kept, never deleted) and one that maps it again re-activates it; under
`hasUserInteraction` it is frozen like a leg and never retired, and a cupom we
retired comes back only with the PRIMARY leaving `estornado` (a reversed
cancellation) (`pagamentoTx.ts`'s header; the import log's `movimentoCupom`).

## Legacy lines (`linhasLegadas.ts`, 2026-12-15)

The line merge in `orderPedidoTx.ts` is append-only by `ensureUniqueId`, and
the Flutter Shopee importer never set that field: every pre-cutover line is
stored with `ensureUniqueId: null` and `mktplaceId = order_item_id`. Before
this module, the first post-cutover delivery of a legacy pedido matched nothing
and appended a second copy of every line (46 pedidos on 2026-12-14). Since then,
an incoming line that matches no id ADOPTS the id-less stored line at the same
`ordem` whose `mktplaceId` equals its `order_item_id` exactly. The stored line
takes the fresh `ensureUniqueId` and `mktplaceId`, keeps its `produtoUid`,
`custo`, `imposto` and `timestamp`, and gets the same Shopee-owned refresh as a
line matched by id. It is strict by design: a missing id on one side never
falls back to the position, because an operator's line (`apps/web`) is id-less
too. A pedido doubled BEFORE the fix stays as it is (no more growth); the
stock sync had read its growth as a pack merge (#795) and deducted the copies a
second time. Removing the copies is the one-time `reparar:linhas-legadas` CLI
(`reparoLinhasLegadas.ts`, runbook in `scripts/README.md`), never the importer;
the stock sync then gives the units back. The same batch closes the "não
vinculado" incidente the importer raised on a copy whose legacy twin was bound
(the importer now reads lines as it LEFT them, so an adoption raises none).
The import log `linhas sem ensureUniqueId no pedido armazenado` counts both
populations (`adotadas`, `legadasRestantes`).

## Payments and settlement (`lib/shopee/pedidos/pagamento*.ts` + `liquida*.ts`, step 6)

**There is no payment event.** Shopee ships no payment push and no payment
resource of its own, so a pagamento is written on the SAME code-3 task that
writes the pedido, from the SAME two calls (`get_order_detail` +
`get_escrow_detail`), in a SECOND transaction (`pagamentoTx.ts`) that runs after
`salvarPedidoShopee` and before the incidentes. **Nothing new is fetched on the
task path**, which is why `processShopeeNotification`'s 300 s budget is
unchanged. ⚠️ A pedido that came out `ignorado-sem-mudanca` does **not** skip the
pagamento path — the escrow carries no clock of its own, so the money can move
while the order row does not. Only `ignorado-obsoleto` skips it.

**Identity: a digest, and a DIFFERENT preimage from the pedido's.**
`makePagamentoIdShopee(contaId, orderSn, sufixo?) =
sha256("integracao/<contaId>-<order_sn><sufixo>")` — the LEGACY Flutter
preimage, which built it from `pathNoDocuments`. ⚠️ It is **not** Mercado
Livre's `sha256("/documents/integracao/…")` — the leading slash and the
`documents/` segment are exactly what differ — and it is **not** the pedido's
bare `sha256("<contaId>-<order_sn>")` one collection up. The legacy corpus
survives the cutover with its ids, so a different spelling forks every migrated
Shopee pagamento on its first re-import. The `id` FIELD is `order_sn` on the
primary and `<order_sn>-<n>` on a secondary, but **ownership inside the
transaction is decided by RECOMPUTING the doc id**, never by reading that field:
it rides `...base` through the operator's form and is therefore reachable by an
edit. The legacy `<order_sn>-desconto` sibling is the cupom leg (above) and is
OURS since 2026-11-24: ownership recomputes its id too
(`idsDePagamentoDaOrdemShopee`), so a migrated one is updated in place, never
duplicated — and a numeric suffix can never collide with it.

**N documents, not one.** A BR order's `get_order_detail.payment_info[]` is a
LIST (NT 2025.001) and a combined payment really does carry two rows — one
`credit_card`, one `pix`, each with its own `payment_amount`. The fan-out
happens only when `2 ≤ N ≤ 8` **and** `Σ payment_amount` equals the buyer leg
(`valorDoComprador`) to the centavo; anything else collapses to ONE primary
document with a named reason (`soma-divergente` / `excede-maximo`) and one
`console.warn` carrying numbers only. Under FOB with freight paid the legs sum
to the freight-inclusive total, so they collapse. Entries are ordered DETERMINISTICALLY by content (method,
authorization code, amount, joined on a NUL) so the wire order can never decide
which document takes which id.

**⚠️ Σ pagante `valor` MUST equal `vNF` to the centavo.** The NF-e bundle sums
`vPag` over `isPagamentoPagante` and throws (cStat 866 for an excess, 865 for a
shortfall), and `<vTroco>` is not available to us — `canalDevolveTroco` is
FALSE for every marketplace. So `valor` comes from the money model above (the
buyer leg, plus the cupom leg when the floor binds), **never `escrow_amount`**,
which moves until the order completes — and it is NOT the pedido's
`valorCobrado`, which carries the freight under every modalidade. The
transaction's `divergenciaDeSoma` compares against the STORED pedido's `vNF`
(`totalDaNotaDoPedidoArmazenado`). A non-pagante status makes a payment
invisible to the NF-e rather than merely unpaid.
⚠️ A later delivery carrying FEWER payment legs (the cupom is not one) never
deletes, never neutralises and never re-takes the primary's `valor` — whether
`payment_info` survives past
`READY_TO_SHIP` is settle-live register item 22 and is **NOT yet known**, so a
shrinking payload is read as lost detail either way — and re-taking it would
nearly double Σ pagante against the siblings an earlier, richer delivery wrote.
That is the "degraded delivery" freeze, and a stored document is never
deleted — one the operator removed is recreated on the next delivery, because
the money really did move. A delivery whose money is PROVISIONAL (a paid order
whose escrow did not answer, `dinheiroProvisorio`) is degraded too, whatever
its document count, as soon as one document of ours is stored.
⚠️ **Degraded means DETAIL LOSS** — fewer usable `payment_info` entries than
the legs still in play (a sibling we retired, beside a primary outside
`estornado`, no longer counts). A money-answered delivery carrying at least as
many, which the mapper COLLAPSED because the buyer leg moved (provisional
money's freight-inclusive total giving way to the escrow's, Codex on PR #2224),
lost nothing: off the latch, the primary re-takes the whole buyer leg and every
superseded sibling is RETIRED like the cupom (`estornado`, `valor` kept) and
returns only by the cupom's rule (the import log's `pernasRetiradas` /
`pernasReativadas`). Residual: legs created on provisional money whose first
escrow-answered delivery also lost `payment_info` stay frozen above `vNF` until
a delivery carrying as many entries arrives.
⚠️ **The freeze has a second direction, and it costs the same.** While the DATA
group is frozen — by `degradado` or by a human's `hasUserInteraction` — a
delivery that maps MORE documents than we own does not CREATE the extra ones
either: the stored primary is still standing at whatever a poorer earlier
delivery gave it (often the WHOLE buyer leg, because that delivery carried
no `payment_info` at all), so a new sibling at its own leg amount lands Σ
pagante ABOVE the nota. `hasUserInteraction` is a LATCH, so nothing later
repairs it (the cupom leg is withheld by that latch alone, never by degraded
legs). One `console.info` says the set could not grow. The gate needs at
least one document of OURS already stored: a pedido a human touched before its
first pagamento arrived still gets the whole set created, and so does one the
operator deleted.

**The status ladder is driven by the ORDER status, never by a payment event.**
No usable `pay_time` ⇒ no pagamento is CREATED (⚠️ the gate is creation-only: a
document of ours that already exists still gets the ladder and the dates, so a
`CANCELLED` re-read whose `pay_time` came back `0` still moves a stored
`aprovado` to `estornado`). `PENDING` + `pay_time` ⇒ `em_processo_aprovacao`;
the five shipping statuses + `COMPLETED` ⇒ `aprovado`; `IN_CANCEL` / `TO_RETURN`
⇒ `em_disputa`, which **STILL COUNTS AS PAID** (`isPagamentoPagante`'s own
docblock: a mediation is a hold, not a reversal); `CANCELLED` ⇒ `estornado`.
`aprovado` never regresses to `em_processo_aprovacao`; `estornado → aprovado` is
allowed and logged as a resurrection (the ladder is driven by a re-fetch of the
live order); a stored value outside the governable set — an operator's
`recusado` or `devolvido` — is never walked back.

**`tarifas` is the marketplace's cut, and it is the SPREAD**:
`buyer_total_amount − encargo − (escrow_amount_after_adjustment ?? escrow_amount)`
— the legacy rule (`tasks.dart:286`) without its `abs()`, Lucas's decision of
2026-11-24 (24.20 / 15.06 / 17.43 / 20.73 on the four real BR orders), minus
the buyer's instalment charge (`encargoDoCompradorShopee`, 2026-12-18 — the
seller never pays it, so it was never part of the cut). The
other arm, Shopee's named fee columns (`commission_fee + service_fee +
seller_transaction_fee`, FAQ 479, BR `net_*` preferred), misses two BR fees the
escrow carries (`ads_escrow_top_up_fee_or_technical_support_fee`,
`shipping_seller_protection_fee_amount`); it stays implemented behind the named
seam `COMPOSICAO_TARIFAS_SHOPEE` and rides the import log as `tarifasNomeadas`.
⚠️ `credit_card_transaction_fee` is a ROLLUP of the buyer and seller halves and
is **never** summed with them. The value is clamped at 0 (`pagamentoSchema`
declares `.min(0)`; an unclamped negative is a ZodError that PARKS the code-3
delivery terminally — `disposicaoDaFalhaDeImportacao` in
`notificacoes/notificacao.ts` — and, on the weekly sweep, is not in
`erroContidoPorConta` at all, so it aborts the WHOLE tick rather than one
conta — #794; a negative spread means Shopee credited the seller); the
pre-clamp raw and the named fees ride the new `pagamento.marketplace` block, a
DIARY nothing gates on. ⚠️ `tarifas` and `tarifasBrutas` are NOT the two
readings — they are the shipped composition clamped and unclamped, i.e. one
number twice — so the import log carries the other arm as `tarifasNomeadas`
(and `taxaAds`, the BR fee outside it). The weekly sweep calls the SAME
function, so the import and the settlement move together. On N documents the
fee rides the PRIMARY and the secondaries — the cupom leg included — carry a
real `0`.

**`cartao` is written only for formas 3/4/17 and is NEVER cleared.** It comes
from a `payment_info` entry (`tpIntegra '2'`, the processor's CNPJ, the brand,
`transaction_id` as `cAut`) and is OMITTED — not `null` — when no entry supplies
it: PIX needs a `<card>` block or SEFAZ rejects with cStat 391, and a `null`
would mean "there is none" where the truth is "we did not learn". A masked or
CPF-shaped register is written nowhere, and `payment_processor_register` /
`transaction_id` never reach a log line.

**Two writers, DISJOINT masks.** The task path owns `valor`,
`forma_de_pagamento`, `status_pagamento`, `parcelas`, `aVista`, `cartao`, `id`,
`descricaoPagamento` and the date stamps, and it never names `liquidacao` in a
patch. The weekly sweep owns the **top-level `liquidacao`** — top level, not
nested inside `marketplace`, precisely because an `update()` masks at a
top-level key, and that is what makes the two masks genuinely disjoint — and it
REFRESHES the marketplace-owned money (`tarifas` and the `marketplace` escrow
diary). Both compute that money with the SAME pure `tarifasDeShopee` /
`diarioMarketplaceDeEscrow`, imported by each and re-derived by neither, so two
writers racing one document agree by construction instead of by a comparison.
⚠️ `onPagamentoChanged` ignores only `id` and `ultimaModificacao`, so a replay
that re-stamps anything else files a `historicoDeModificacoes` row: both writers
compare field by field (no `deepEqual`, no `stripNullsDeep`) and a byte-identical
delivery produces an EMPTY patch and no write at all. That is also why
`marketplace.atualizadoEm` carries the ORDER clock and never `now`.

**The sweep: `sweepShopeeEscrowSettlement`, Mondays 05:10 America/Sao_Paulo.**
Per active conta it pages `get_escrow_list` on `escrow_release_time` — the ONLY
Shopee surface that exposes that field at all — from a durable per-conta cursor
(`liquidacaoShopee/{integracaoId}`, MILLISECONDS, this sweep its only writer,
ONE merge per conta per tick, no transaction) with a one-day overlap, a 30-day
initial lookback and a 15-day self-imposed maximum window (the page documents
none). Paging is by `page_no`, not a cursor, and Shopee documents **no
ordering**.

- **Drained** (`more === false`) ⇒ the cursor advances to the WINDOW's upper
  bound, never to `now`: `[ateMs, now]` was not queried. **Truncated** by the
  page cap or the per-tick liquidation budget ⇒ nothing advances and the window
  plus the next page number are persisted for the next tick.
- ⚠️ **A cold conta takes two ticks to reach the present, and that is not a
  bug.** `ateMs` is measured from `deMs`, so the first window of a conta with no
  cursor is `[now − 30 d, now − 15 d]`; the following week's tick covers the
  rest. The alternative — measuring the bound from `now` — would claim ground
  the query never covered.
- **The page-repeat guard.** A non-empty page with `more: true` that contributes
  ZERO new `order_sn` means `page_no` is being ignored: the tick stops, names
  it, CLEARS the stored page number and restarts from page 1 next week. An
  EMPTY page with `more: true` keeps paging (bounded by the page cap) — the two
  cases read identically and are deliberately tested as a near-miss pair.
- **Parked rows (`pendentes`, ≤ 200, ≤ 4 attempts).** A row whose pagamento does
  not exist yet is stored WHOLE (not as an id) and gets ONE synthetic code 3
  with `origem: 'liquidacao'`, so the pedido and its pagamento arrive by the
  normal import path. ⚠️ **Every tick REPLAYS that list before it pages
  anything**, and that replay is what `MAX_TENTATIVAS = 4` counts: a released
  row is visible only in the windows covering its release time, so once the
  cursor moves past it the row never comes back and the parked copy is the only
  place its payout still exists. A row that settles leaves the list; one still
  missing a pedido four weeks later is dropped with a warning, because that is a
  human question and not a retry. ⚠️ The same is true of a row whose escrow
  answers `order_not_found`: it is counted in `puladas` and skipped for ever, and
  `--order-sn` can only CONFIRM that answer, because the flag is dry-run only —
  there is no CLI path that settles such a row.
- **Budgets per tick**: 100 rows per page, 20 pages, 300 settlements, 50
  synthetic pushes. A contained conta error leaves the cursor untouched and
  records `lastError` — a 30-second outage must never skip 300 orders and then
  advance past them.
- **The rehearsal CLI `liquidar:pagamentos`** runs the same window derivation
  and the same pure decision function a live tick runs, so a dry run prints the
  exact patch rather than a second implementation's opinion of it. ⚠️ Sharing
  the DECISION is not enough — the ROW SET has to match too, so the dry run also
  REPLAYS the parked list before it pages, and tags every row with its source
  (`pendente` / `listagem`). Without that it would print "nothing to do" for
  exactly the rows the parked list exists for, and `--live` would then write
  them. ⚠️ Two behaviours an operator will notice: `--order-sn` is
  **dry-run only** (the
  escrow listing is queried BY WINDOW and has no by-id form, so that path never
  learns `payout_amount` or `escrow_release_time`; the settlement itself is
  FILL-OR-KEEP, so a null incoming stamp never overwrites a stored one, and the
  refusal is defence in depth against a write that could never learn anything),
  and a `--de`/`--ate` window
  override **never advances the cursor** (an operator-chosen window would
  otherwise claim the unqueried ground between the cursor and that window).

**Not built, and not a shortcut anybody may add later: `get_escrow_detail_batch`.**
Its response drops eleven fields the single call carries — including
`buyer_total_amount`, `escrow_amount_after_adjustment`, `total_adjustment_amount`
and `tenure_info_list` — so it can produce neither the pagamento's `valor` nor
its `tarifas`, and it carries **no per-order `error`**, so a batch of 50 in which
one order fails is indistinguishable from a batch in which none did.

**The settle-live register for step 6** — five questions the docs cannot answer,
each instrumented rather than guessed:

| question                                           | state, and what settles it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payout_amount`: cents or units?                   | ⏳ the page contradicts itself INSIDE one document (table `"5733.04"`, rendered JSON `57334`). The per-order settlement log prints `payoutAmount` beside `escrowAmount` / `escrowAmountAfterAdjustment` **and their ratio** — ~1 is units, ~100 is cents. Nothing in the package or the sweep converts it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| BR `payment_info[]`: present, and masking-gated?   | ⏳ the SG sandbox answered `payment_info: null` (key present); announcement 1240 says `READY_TO_SHIP`. The import log carries `entradasPaymentInfo` — a COUNT, never a value — so the first live BR orders answer both halves without a field ever reaching a log line.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `instalment_plan` format beyond `"N/A"`            | ⏳ three shapes on record (the `"N/A"` sentinel, a quoted number, an int), so the package schema is a union and ONE reader owns the fold; an unparsable raw is logged once, by the parser.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| when is the escrow READABLE, and when FINAL?       | ⏳ undocumented. The escrow read stays CONTAINED on the task path (an absent one omits the fee keys rather than erasing them), and the sweep is what stamps final — `liquidacao.escrowReleaseTimeUs` being set is the strongest "money is final" signal this channel has.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `pago-acima`: which field holds the buyer's extra? | ✅ `buyer_payment_info.initial_buyer_txn_fee` (BR production log read, 2026-12-18). The import log's `cobrancaDoComprador` (#2513) showed it positive on exactly the 34 of 464 imports whose buyer paid above lines + freight, equal to the excess on all 34, all of them credit card in 2–10 instalments; `buyer_transaction_fee` and `credit_card_transaction_fee` matched on 32 and read `0` on 2; `iof_tax_amount` was `0` everywhere. `encargoDoCompradorShopee` takes it out of `tarifas` and closes the residual as `encargo-do-comprador`, with no incidente. ⏳ One half is still open: the reader trusts the fee only while the checkout snapshot's `buyer_total_amount` equals the live one, which no BR body has shown yet; the log's `cobrancaDoComprador.totalNoCheckout` / `totalAgora` settle it. If they never match on a quiet order, the guard is inert and the order keeps today's `pago-acima` + incidente. |

## Shipment tracking (`lib/shopee/pedidos/frete*.ts` + `rastrearPedido*.ts`, step 7)

Three push codes — **4** (`order_trackingno_push`), **30**
(`package_fulfillment_status_push`) and **47** (`package_info_push`) — become
ONE thing: a per-package observation merged into `pedidos/{id}.freteInicial`.

**The push is a POINTER, never a payload.** Every delivery re-fetches
`v2.order.get_package_detail` for the named package — one call, one package —
and applies THAT. `guide 746` says it in Shopee's own words ("Push NÃO substitui
API. O Push só diz: 'Algo mudou.'"), and here it is load-bearing three times
over: it makes a replayed or out-of-order delivery idempotent, it gives **code 4**
a clock (its page documents no `update_time`, so the only clock on that body is
the envelope stamp, which is OURS), and it is what stops `push 44`'s
echoed-unchanged `logistics_channel_id` from rewriting a channel nothing moved.
`changed_fields` is therefore a DIAGNOSTIC and never a gate: the gate is
structural, because no push value has a path into a patch.

**Why `get_package_detail` and not `get_tracking_info`.** The tracking page is
per-ORDER, returns **no tracking number**, types its package-level field against
the 13-value `LogisticsStatus` while push 33 sends the 11-value
`PackageFulfillmentStatus`, and is the only page in the whole cached API corpus
that documents `logistics.error_status_limit` — a status gate whose passing
statuses no page names. The package page answers `fulfillment_status` +
`tracking_number` + `ship_by_date` + `logistics_channel_id` + `update_time` for
up to 50 packages in one call, in the same enum the push uses.
`get_tracking_info` is **not built**; `get_tracking_number` is step 15's.

**Two `-` problems, one page.** `get_package_detail` samples `"error": "-"`
where every other order page samples `""`, so the op carries its own
`emptyErrorAliases: ['-']` — per OPERATION, because the contradiction is per
PAGE, and it is now the THIRD such constant beside the two lost-push ones. And
it samples `"tracking_number": "-"` on the PAYLOAD, so `textoShopeeUtilizavel`
— the string twin of `positivoOuNull`, in `orderMapping.ts` — is the one reader
that turns it into `null` before anything is written. The rule is the WHOLE
trimmed value: `'--'` and `'BR-123'` survive. A `codRastreio` of `"-"` is a
value `/pedidos` renders verbatim beside a copy button.

**Three push codes and one order import, ONE record.** Everything that can
observe a package produces the same `PacoteObservadoShopee` — the pull (always,
on a push) and the code-3 order import from `get_order_detail.package_list[]`,
which is the **BACKSTOP** and costs no new call because step 5 already fetched
that body. The backstop is not optional politeness: the pushes are lossy by
design (`timeout=3`, `push_guarantee=0`, three retries and then gone) and the
sandbox console cannot emit codes 30 or 47 at all. The record carries the RAW
wire token and its `fonte`, and the fold is one table in one place.

**The pedido may not exist yet, and that is expected.** No page anywhere states
an ordering between push codes, so a code 4 can precede the code 3 that creates
the pedido. The handler reads the pedido FIRST — before spending the Shopee
call — and on a miss enqueues ONE synthetic code 3 (`origem: 'rastreio'`, the
**fourth** `OrigemSintetica` member and the only one driven by a push rather
than by a sweep) and DEFERS. The bound is **`1 + MAX_TENTATIVAS_DEFERRED` = 8**
synthetics per delivery — a `defer` does not retry on the queue, the deferred
lane re-drives daily seven times and then parks, and this handler enqueues at
most one per invocation — and the sequence stops the moment the pedido exists.
⚠️ "Only on the last retry" is NOT implementable: the shared pipeline's
`process(db, payload)` carries no attempt count.

**The arm's outcomes.** `frete { acaoFrete, orderSn, packageNumber, pedidoId,
statusMarketplace, estadoEscrito, campos, detail }` resolves (its own
`toDisposition` label, `'frete'`), and `frete-adiado { shopId, orderSn,
packageNumber, reason, sintetica }` defers. ⚠️ The field is `acaoFrete` and not
`acao` on purpose: `handleNotificationTask` reads the result with structural
`in` checks and the `pedido` outcome already carries an `acao`, so an `acao`
here would put an import action in the frete column of the task log.
`TaskResult` gained `packageNumber?` and `acaoFrete?`, both spread only when
present (the key is ABSENT, never `null`), and `acaoFrete` rides a **code-3**
delivery too — there it is the BACKSTOP's verdict. Since step 15b the `frete`
outcome also carries `acaoArranjo` (the automatic arrange's desfecho, or `null`
when it did not run) and `TaskResult` gains `acaoArranjo?` on the same terms —
a third vocabulary on the same log line, so again never `acao`.

⚠️ **The arm reaches both the reader and the handler through
`await import(...)`.** A static import would pull the schema tree into the
receiver route's Next bundle: `fretePushShopee.ts` imports the small tolerant
readers from `orderMapping.ts`, which imports `@delfrance/schemas` as VALUES. A
test bans any static value import from `../pedidos/` in `notificacao.ts` for
exactly that reason, and it covers the reader as well as the handler. Since
step 15b the handler's lazy default makes a SECOND dynamic import,
`../pedidos/arranjoAutomatico`, and hands its `arranjarPacoteAutomatico` to the
handler as `deps.arranjar` — the ONE place the automatic arrange is wired.
Folding it into the first import (a re-export through `rastrearPedido.ts`)
would make the `rastrear:pedido` script load `ship_order`; both specifiers are
pinned literally.

**After the frete transaction: two aviso resolvers, then the arrange (steps 14
and 15b).** `salvarFreteShopee` owns every write of this step. What runs after
it returns, OUTSIDE it and in this order, is step 14's
`resolverAvisoNfeSeEncerrado`, step 15b's `resolverAvisosDeDespachoSeEncerrado`
and — on the push path only — step 15b's automatic arrange. The code-3 import
runs the same two resolvers after its own frete write, over the same
`observados` projection the transaction stored, and never arranges.

- **The despacho resolver** is the NF-e resolver's twin: it receives the
  CONFIRMED estado, runs on every frete outcome (a replay included, so a
  delivery whose resolve failed retries it) and lets a Firestore failure
  PROPAGATE. It gates on the channel FIRST, so a pedido with no auto-arrange
  package — every Shopee Xpress order — costs ZERO reads. It only RESOLVES: a
  `despachoAutomaticoPendente` row by its own package's token (past the
  arrange ⇒ `arranjado`; cancelled or refused by Shopee ⇒ `envio-encerrado`) or
  by an order `CANCELLED` (the import's order row — the push path has none);
  the `etiquetaComPrazo` row on a post-collection estado (`coletado`) or a
  cancelled shipment or order. `IN_CANCEL` resolves nothing. Resolving is a correct
  observation on any path, so it runs under `rastrear:pedido --live` too.
- **The arrange** (`arranjoAutomatico.ts`) runs LAST, so a resolve driven by
  the pre-arrange estado can never close an alert the arrange opens in the same
  delivery. It is reached only through `ShopeeRastrearPedidoDeps.arranjar`,
  ABSENT by default: `ship_order` is irreversible, and `rastrear:pedido --live`
  calls this handler with no deps, so a rehearsal never ships. It gets the
  FRESH `get_package_detail` row — never `observado`, which drops
  `is_shipment_arranged`, `invoice_pending` and `pending_terms` — and runs on
  every frete outcome except the transaction's own `ignorado-sem-pedido`: a
  replay and a late push still carry a fresh row, and a lost arrange is an
  order Shopee cancels. It is never gated on step 14's `error` stamp.
  ⚠️ Its aviso OPENS are gated on the transaction's CONFIRMED frete estado
  (`estadoFreteConfirmado`), not on the row alone: when the row is older than
  the stored frete (`ignorado-obsoleto`, a lagging replica) the arrange still
  runs — Shopee absorbs a duplicate ship — but an open that estado has already
  overtaken is dropped, so a stale row cannot resurrect an alert a newer
  delivery resolved.
- **Its result is information, never a disposition.** The arrange turns every
  Shopee answer into a desfecho (`ResultadoRastreioShopee.arranjo`, `null` when
  it did not run); what escapes it is our own `ShopeeConfigError`, a gRPC
  failure or an unknown error — each a `throw` at `disposicaoDaFalhaDeRastreio`
  — plus a `ZodError` from its aviso writer, which parks as a mapper bug. So no
  Shopee answer to the arrange can park or defer a delivery whose frete write
  committed. The handler's one log line carries the result as flat fields
  (`acaoArranjo`, `motivoArranjo`, `canalArranjo`, `faseArranjo`,
  `shopeeCodeArranjo`, `temPreparacaoAutomatica`) beside `despachoResolvidos` /
  `etiquetaResolvida`, picked field by field and never the object spread in;
  the seller's pickup address and slot text never leave the arrange.
- **Rule 7 residuals (R-m), each cleared by the next fresh delivery for the
  package.** Two CONCURRENT deliveries can still reopen an alert for seconds:
  one that read its row before a transition and committed its frete write
  FIRST opens after the other's resolve, and the confirmed estado cannot see
  that order. `resolverAviso` gives up on a `FAILED_PRECONDITION` (pre-existing,
  `packages/data`), so a resolve that lost to a concurrent repeat is dropped
  without a re-read. And when another arranger shipped first, a Shopee refusal
  other than `package_already_shipped` opens the `manual` class (critico) on a
  package that is already arranged, until the next push's resolver sees the
  arranged token.

**When the NF-e comes after the order (the normal BR case).** The arrange never
ships an invoice-pending package: it opens the `nfe` class of
`despachoAutomaticoPendente` (atenção) and waits. Step 14's trigger uploads the
note 360 s after its approval (`ATRASO_SERPRO_S`) and Shopee validates it on its
own clock, and
**no push is documented for that validation** (register 227). So the arrange
needs a re-observation of the package — a later push for it, or the
five-minute sweep below — and announcement 1573's 15-minute SLA is met only
when the NF-e is emitted within minutes of the order. Emission is human; the ERP
can only say it.

**The sweep: `sweepShopeeAutoArrange` (`arranjoAutomaticoSweep.ts`, step
15b).** Every five minutes, on the minutes ≡ 2 (mod 5) so it shares no minute
with the eight fixed-minute crons (the two `every N minutes` schedules have no
fixed minute, so no choice of minutes could avoid them), and `timeoutSeconds:
240`, below the cadence. That bounds a tick, it does not make overlap
impossible: 240 s is the Scheduler's attempt deadline, never retried, and the
sweep stops STARTING contas once its own budget (`PRAZO_DO_TICK_ARRANJO_MS`,
200 s) is spent, but a conta already started or a hung Shopee call (bounded
only by #1094) can run past both — an overlap costs a duplicate enqueue, never
a double ship. It arranges nothing and its own code writes nothing (a due
access-token renewal pays the token store's lease, as for every shop-signed
caller): it finds the
packages no push announced and hands each one to the arm above as ONE synthetic
code 30 (`notificacaoSinteticaDePacote`, `origem: 'arranjo-automatico'`), so
the arrange keeps its ONE site. ⚠️ It is NOT a pure backstop: for a late NF-e
it is the PRIMARY signal.

- **Three gates, in order, each answering having read NOTHING:** its own valve
  `SHOPEE_ARRANJO_SWEEP_DISABLED`, the arrange's (`arranjoAutomaticoDesligado`)
  and `shopeeTasksDesabilitado()` — read before deciding, never learnt from a
  caught `ShopeeTasksDisabledError`, which `erroContidoPorConta` would count as
  N contained conta failures.
- **Per active conta** (no `shop_id` ⇒ counted in `semShopId`, never called).
  Before starting each other conta: the tick's budget (once spent, no further
  conta starts and the tick reports `interrompidoPorPrazo`), then ONE raw read
  of its credential document — a refresh the token store stamped TERMINAL
  (`falhaRefreshOf`) needs a re-consent, so the conta is counted in
  `reconexaoPendente` and costs no Shopee call, where it used to pay a lease, a
  refresh POST and a release every tick. Then ONE `search_package_list` per
  page — `package_status 2`, `fulfillment_type 2`, `invoice_pending: false`,
  `logistics_channel_ids` = `CANAIS_ARRANJO_AUTOMATICO` itself, ShipByDate
  ascending, 100 rows a page, at most `MAX_PAGINAS_ARRANJO_POR_CONTA` (5) pages
  — ending on `more` alone, because Shopee answers `next_cursor: ""` when it is
  false. Every tick restarts at page 1; a tail a cap cut is re-read five
  minutes later — unless the head never drains (the stuck packages under
  **Residuals** below).
- **A free triage of each search row:** an unreadable row or a number that is
  no package (`-`, blank, a comma — the detail guard would refuse it with a
  `ShopeeConfigError`, which fails the tick), a repeat, `arranjadoNaBusca`
  (`=== true` only; a `null` is not arranged), and a KNOWN channel off the set
  (`foraDoCanal`, register 224's instrument) are counted and dropped. An unknown
  channel goes on to the detail, where one still unknown is counted apart
  (`canalDesconhecidoNoDetalhe`), never as off the set.
- **ONE `get_package_detail` per ≤ 50 survivors, reconciled by
  `package_number`**, never by position and EXACTLY, the way the handler the
  code 30 feeds finds its row (`rastrearPedido.ts`) — a detail row that spells
  the number differently is `ausentesNoDetalhe`, never a task the arm would only
  park. Unreadable, absent or unknown-channel rows raise ONE warn per conta,
  counts only, so a schema drift is never a silent no-op. Then
  `elegibilidadeDoArranjoAutomatico(observacaoDoPacoteShopee(row))` — the hook's
  own rungs, pinned as raw text so the sweep never grows a copy. Only a
  `candidato` is enqueued: an invoice-pending package (`nfePendenteNaBusca`,
  register 222's instrument) or a `PICKUP_RETRY` one costs a count, never a task
  every five minutes.
- **Per candidate, ONE pedido-existence read** (`makePedidoIdShopee`; two
  packages of one order cost one read): present ⇒ the code 30; absent ⇒ ONE
  code 3 per `order_sn`, and the tick after the import enqueues the package (a
  code 30 would only defer a row per package and enqueue the same code 3 one hop
  later). ⚠️ That code 3 is stamped with the START of the UTC day, never the
  tick's clock, so its doc id `3:<shop>:<order>:<day>` is stable for the day,
  and on this path only the sweep first reads that ONE `notificacoesShopee`
  document: present means today's import already failed, so the order is
  skipped and counted in `pedidosComFalhaHoje`. A deterministically failing
  import costs at most one attempt and one row per order per UTC day, where a
  per-tick stamp minted a fresh parked row every five minutes. The code 30
  for a PRESENT pedido gets the same bound (PR #1758's review): the day's
  stamp, one read of `30:<shop>:<package>:<day>`, and a skip counted in
  `pacotesComFalhaHoje` while that row stands (the store deletes a row once
  it resolves, so a standing row means today's delivery is still failing).
  At most
  `MAX_ENFILEIRADOS_ARRANJO_POR_CONTA` (100) enqueues per conta; once reached,
  no further detail read is spent.
- **Containment.** `ShopeeRateLimitError` (burst or daily) is tested FIRST and
  ends the whole tick: the quota is per APP, and the next tick is the retry.
  Every class `erroContidoPorConta` names is recorded on its conta and the walk
  moves on; anything else — `ShopeeConfigError` above all — fails the tick. ⚠️
  A Cloud Tasks enqueue failure carries a STRING code (`FirebaseFunctionsError`,
  `FirebaseAppError`), which that boundary's gRPC check misses, so the real
  scheduler (`shopeeTasks.ts`, #1759) names the transient ones
  `ShopeeTasksTransientError` and the boundary contains them per conta too; a
  permission, a missing queue or a bad argument is a broken deploy and still
  fails the tick. A contained `ShopeeApiError` is described by its class and
  Shopee code only, because its message quotes Shopee's text.
- **No write of its own, and ids and counts only.** No transaction and no
  cursor document; between two ticks, a push and an operator the only guard is
  Shopee's (`is_shipment_arranged`, `package_already_shipped`). No log line or
  result field carries an `order_sn`, a package or a tracking number, and the
  schedule's one info line sums the per-conta counters with every `FasePacote`
  key present.
- **Residuals, stated rather than fixed (R-m / V9).** A STUCK package — a
  candidate the hook refuses every time (`precisa-escolha`, or a Shopee
  refusal) — is re-enqueued every tick, and each task spends up to FIVE Shopee
  calls (`get_package_detail`, `get_order_detail`, `get_shipping_parameter`,
  `ship_order` and its one documented re-send; the design's "≤ 3" undercounted),
  so a Shopee-side refusal is one failed `ship_order` per tick until a human
  acts on the `manual` aviso or Shopee cancels the order. With 100 or more stuck
  packages on one conta they fill the enqueue cap every tick — ShipByDate
  ascending puts the oldest first — and no newer package of that conta is
  reached. Two ACTIVE contas on one `shop_id` (pre-existing, shared with the
  backfill) are walked twice, and the one `findIntegracaoByShopId` does not
  pick reads every pedido as absent. The stuck case is bounded by Shopee's
  auto-cancel and judged zero at Delfrance's volume today.

**What this step never writes.** `lastMarketplaceUpdate` — the ORDER clock,
step 5's single writer, and comparing a package event against it is ADR 0011's
cross-clock failure — and `freteInicial.ultimaModificacao`, step 5's order
watermark: rewriting it would ping-pong with `mesmoFrete` and file one audit row
per delivery. ⚠️ **"Never written" here means never ASSIGNED.** The stored
`ultimaModificacao` IS carried by the whole-map rebuild's spread and must be,
because `update()` masks at the top-level key and omitting a nested field from
the rewrite ERASES it — so the honest assertion, and the one a test pins, is
that the value in the patch is byte-identical to the stored one. Also never
written: a `historicoFtIni` row (the `onPedidoChanged` trigger derives that trail
from the `freteInicial.estado` this step writes, comparing the NESTED estado only
— call-site appends were rejected in PR #720); a `freteInicial` block that does
not exist (step 5 seeds it; an absent one answers `ignorado-sem-frete-inicial`,
an absent pedido `ignorado-sem-pedido`, and this transaction creates neither);
`externalId`, `volumes`, `valorCobrado`, `custoCalculado`, `custoFinal`,
`dataPrevisaoEntrega` and `dataEntrega` (no source — `pickup_done_time` is not a
delivery time), all of which ride the spread unchanged; the pedido's own
`estado` / `itens` / `marketplace` / `capturaComprador`; any stock; a label; a
return; an `int_frete`. **Beyond the block it writes exactly one thing**: the
pedido's `ultimaModificacao`, which is in both ignore lists, so it files no audit
row and only surfaces the pedido in the recency monitor.

⚠️ **`freteInicial.estado` moves PHYSICAL STOCK.** `sincronizarEstoquePedido`
observes it and `ESTADOS_FRETE_REMOVE_ESTOQUE` starts at `empacotado` — and this
channel's table puts `LOGISTICS_REQUEST_CREATED` at `aguardandoPostagem`, which
is inside that set. A fold that answers one estado too eagerly takes goods out of
inventory; one that never answers leaves a delivered order reserving them. That
is why an **unknown token writes nothing at all** and is logged once per
delivery, rather than defaulting to anything.

⚠️ **"Nothing" is the BLOCK estado, and the rule is about N packages.** An
unknown token — or a return-only one, or a `package_list[]` row carrying no
`logistics_status` at all — on **ANY** package blocks the block-estado write for
the whole pedido: `dobrarPacotesShopee` answers `estado: null` and raises
`estadoBloqueadoPorPacoteSemEstado`, which rides `diagnosticos` into the one log
line, and `preverFreteShopee` then refuses with `token-desconhecido` (the outcome
is `ignorado-desconhecido` when nothing else changed). The diary still records
the raw token, so **a table fix retro-applies on the next delivery**, with no
wire event. Read as "an unreadable row is simply invisible to the fold" the
sentence was true for ONE package and false for two: the remaining packages
decided alone, and the only direction they can move the answer is UP the ladder,
into the removal set, for a parcel nobody could read. The other three fold
outputs (`codRastreio`, `prazoDespacho`, `externalOptionId`) and the diary merge
are untouched — an unreadable token costs the estado slot, never the delivery.
⚠️ A FAILED package is NOT this case: `faq 510` says to ignore it and the fold
still does (a `cancelado` beside a `postado` folds to `postado`), because a
failure is a state we READ.

**The diary is `freteInicial.pacotes`** — an array of typed rows sorted ASC by
`numero` (plain code-unit comparison, never `localeCompare`), nested inside a
block the rulesets emit one `is map` clause for, so it regenerated no ruleset and
needs no index. Each row keeps the RAW `estadoMarketplace` as the **source of
truth** and its `estado` as a PROJECTION re-derived from that token on every
delivery (#1369), so a correction to the table retro-applies with no wire event.
`atualizadoEm` (µs, the PACKAGE clock) advances ONLY when one of the four WIRE
fields changed — never because we looked, never on a change to the derived
estado — which is what makes a replay an empty patch and stops the backstop
re-stamping every row on every import. Rows the delivery did not name are left
exactly as stored: Shopee splits ONE order into N packages (`package_list[]`, and
`get_package_detail.is_split_up` / `can_split_order`), so a number missing from
one answer is not evidence the parcel stopped existing. ⚠️ That is NOT what
`consolidaPacote: 'nao'` says — that row says the other direction, several orders
are never consolidated into one parcel here (`orderPedidoTx.ts` reads it that
way), and it carries no split claim at all.

**The block's single `estado` is a FOLD over the diary**, not the latest event:
the LEAST-ADVANCED live package by ladder index, and when none is live the first
member of a DECLARED failure precedence (never "the latest by clock", which is
not idempotent under out-of-order pushes). It reproduces `faq 510` — Shopee's own
order status follows the package fulfilled earliest, ignores failed packages and
completes only when all are delivered — and it is the stock-safe direction, since
a pedido's stock leaves as a WHOLE. The write is then gated by a monotone verdict
that refuses a regression, preserves a return or an `error` state, and logs a
`ressuscitado` when a terminal is traded for a non-terminal.

⚠️ **`prazoDespacho` CHANGED OWNER.** Step 5 no longer refreshes it —
`CAMPOS_FRETE_ATUALIZAVEIS_SHOPEE` is **seven** fields now and `mesmoFrete`
compares those seven — because step 5's order-level value and step 7's
per-package minimum would otherwise overwrite each other on every delivery of a
split order. The create path still seeds the order-level deadline. Step 7 folds
the EARLIEST package deadline, never `min(stored, incoming)`: `push 44`'s two
samples disagree on the DIRECTION of a `ship_by_date` move, so a monotone floor
would make a pushed-out deadline unreachable for ever.

⚠️ **Convergence between the push and the backstop is REAL but narrower than
"the package call wins".** A `get_package_detail` observation has higher
fidelity than a `get_order_detail` one, and the lower-fidelity source never
re-stamps `fonte` or `atualizadoEm` — those two are what the sentence is about.
`estadoMarketplace` is deliberately **take-new-when-present**, so a later order
import really does overwrite a pull's token in the diary ROW: measured, a pull
that wrote `LOGISTICS_PICKUP_DONE` is followed by an import that rewrites that
row's token to `LOGISTICS_READY`. Two nets contain it and both are pinned — the
ladder never walks the BLOCK estado back (`postado` stands), and the clock and
`fonte` are not re-stamped, so the row does not claim to be fresher than it is.
A fill-or-keep on the token was the alternative and is worse: it would make the
machine one-way and a `PICKUP_RETRY` after a `PICKUP_FAILED` unreachable. Whether
the two readings ever disagree LIVE is register item 28, and the per-delivery log
prints both tokens plus a `divergePushVsPull` boolean.

⚠️ **A step-7 write is not literally byte-preserving over an under-populated
stored block** — and that is true of every writer of `freteInicial`, not of step
7 alone. `parseMerge` validates the nested block in FULL, so a partially stored
sub-object (a `transportadora` holding only `nome`) comes back with its own
schema defaults materialised. The field-by-field content comparison is what keeps
a replay an empty patch; it is not a byte comparison of the stored map.

⚠️ **`hasUserInteraction` is NOT read here**, deliberately, and step 5's freeze
is not widened. That freeze exists for MONEY and step 7 writes none; the estado
it writes is stock-moving, so blinding the tracking feed of the one pedido an
operator touched is the expensive direction; Mercado Livre's shipment import
ignores the flag too. An operator hand-edit made before the web fix below is
simply a stored value the ladder arbitrates — a hand-set `entregue` refuses a
later `postado`, a hand-typed `codRastreio` is replaced by the first fold value.

**The Frete tab now locks on the BLOCK.** `apps/web`'s `FreteTab` used to key
`marketplaceOwned` on the resolved `int_frete` document alone, and when that was
written no step set an `integracaoFreteOuterRef` on a Shopee pedido — so a
Shopee pedido rendered the editable generic body and a save latched
`hasUserInteraction`. Ownership is now the OR of the two declarations over the
marketplace-owned PREDICATE: a resolved document can WIDEN the lock and can
never narrow it. ⚠️ One consequence worth knowing before someone reports it as
a bug: `headerDisabled` also disables the `IntegracaoFreteSelect`, so an
operator can no longer attach a different `int_frete` to a Shopee pedido by
hand — the importer owns the block.

**Step 5, not this step: the conta's `int_frete` ref — step 20's "stamps no
pedido" (Q1 (a), #1528) was REVERSED by Lucas on 2026-11-18.** It sits here
because step 7's whole-block rebuild spreads the stored block and so carries
both refs below. The order import (step 5's read-only half,
`importarPedido.ts`) now looks up the conta's ACTIVE `int_frete` doc through the
app's one binding (`lib/shopee/frete/intFrete.ts`,
`buscarIntFreteDaConta(…, { apenasAtivo: true })` — one uncached query, before
any transaction) and stamps `documents/int_frete/<id>` on the mapped block, as
Mercado Livre, Amazon and Loja Integrada stamp theirs. Only a CREATE writes it —
Lucas's deliberate departure from those channels (Amazon, for one, fills a
stored `null` on update): an update's merge refreshes its seven fields over the
stored spread, so a stored ref — a migrated legacy one, or `null` on a pedido
imported before the reversal — is KEPT, and nothing is backfilled. No active doc
⇒ the pedido's `integracaoFreteOuterRef` is `null`, as before. The doc is read
for its id alone: the cut-off stays `HORARIO_DE_CORTE_PADRAO_SHOPEE`, never the
doc's `horarioDeCorte`. Beside it the block gains the DELIVERY address
(`enderecoFreteOuterReference`), Mercado Livre's rule — the fiscal endereço —
written at exactly two moments: the CREATE, and the update transaction that
FIRST fills `enderecoFiscalOuterRef` (a BR order imported masked, then
unmasked), over an empty stored delivery ref, outside the `hasUserInteraction`
freeze, by a whole-block rebuild; never on a pedido whose fiscal address was
already set, never by fabricating a block that is absent (so an unfrozen pedido
stored with no block keeps a `null` delivery ref — the documented gap in
`orderPedidoTx.ts`), and skipped with one warn when the rebuilt block fails the
freight schema.

**Step 5 again: the TEST buyer mode (`importar:pedido --importar-cliente`).** The
SG sandbox order can never exercise the buyer path (region `SG`, masked name,
6-digit postcode), so the importer takes ONE optional, test-only dependency,
`simulacaoComprador`, that only the script passes — a test greps every route,
trigger, sweep and the notification arm. It swaps ONLY the row the buyer adapter
reads (`simularCompradorShopee` in `comprador.ts`: region `BR`, Shopee's usable
CPF, else the CLI's `--cpf-teste`, else the fake `CPF_FALSO_DE_TESTE` — only
the SOURCE is ever reported, `fonteDoCpf` — and the optional name/zip
substitutes); the
REAL row keeps `paisId`, `bloquearEmissaoNFe` and every fiscal flag. The
importer re-checks the sandbox override from its own environment and the real
region from the order it read — in the read half and again in the write half,
`gravarPreparoPedidoShopee` — and throws before any buyer or pedido write when
either fails. The read-only half returns the preview as `preparo.simulacao`
(real vs simulated verdict, the endereço gates' own `portoesDoEnderecoShopee`
answer and the builder outcome before any ViaCEP; `null` on a real import), and
the result gains `compradorDeTeste` (the key is absent on a real import). The
`--live` refusals (no named project under a matching service account; a
document held by a cliente with another name; a stored link that is not the
test buyer's; a capture that leaves nothing to do) live in
`importarCompradorTeste.ts`, script-only, which then hands the SAME preparo to
`gravarPreparoPedidoShopee` — one Shopee read, no transaction of its own.
Runbook: `scripts/README.md`, «Simulação do comprador».

⚠️ **Code 24 is not part of this step** (see the re-park note under **Inbound
push**), and **`FREIGHT_TIPO_CAPS.shopee.canTrack` stays `false`** — step 7 did
not take it, and neither did step 15. Nothing reads the flag today except
`freightCapsFor` consumers, and `mercadoLivre` carries `canTrack: false` beside a
live shipments handler — so flipping it would make Shopee the first marketplace
with `canTrack: true` for no behavioural reason.

⚠️ **Corrected by step 15 (#1523):** this page used to promise that step 15
would flip `canTrack` together with `canFetchLabel`, `canPrint` and `channel`.
It flips **`canFetchLabel` ONLY**, and each of the other three stays off for a
reason of its own: `canPrint`, because `etiquetaRowState` tests it BEFORE
`canFetchLabel`, so a Shopee pedido carrying a `printLabelId` would route
"Imprimir" to Melhor Envio's reprint; `channel`, because it names a FREIGHT
HTTP route segment and the label route lives on this marketplace backend;
`canTrack`, because nothing reads it (above).

**The rehearsal.** `rastrear:pedido` is the only way to exercise the estado path
before a BR shop exists: of the codes this step owns, the sandbox console's Push
Test Data offers **only 4** — not 30, not 47 — so a state transition cannot be
pushed at all from there. Dry-run by default, it runs the SAME pure prediction the transaction runs
and prints the exact patch — plus what the code-3 backstop would fold from the
same order, which is register item 28 answered by eye. See `scripts/README.md`
§9.
