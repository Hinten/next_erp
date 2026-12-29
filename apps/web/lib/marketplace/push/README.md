# Produto-scoped marketplace pushes

The produtos table's **"Enviar preços"**, **"Enviar estoque"** and **"Pausar
anúncios"** buttons are the same machine with a different payload. The legacy app had them as two nearly
identical dialogs — `EnviarPrecoDialog`
(`.old/lib/produtos/pages/produtoTableView.dart:466-1136`) and
`EnviarEstoqueDialog` (`.old/lib/produtos/pages/enviarEstoqueDialog.dart`) — each
walking the selection, then each produto's `marketplace` entries, dispatching to
whichever channel each one named. This directory is that walk, written once.

- `types.ts` — `PushRowBase` (what every result row shares), `PushAlvo`,
  `PushIntegracao`, `PushDeps` (the per-channel clients), and `buildProviderMap`.
- `run.ts` — `enviarParaMarketplaces`: the fan-out, the single chunked
  integração read, the cancel checks (before the read, before each dispatch, and
  once after the loop) and the incremental `onProgress`.
- `PushProgressDialog.tsx` — the non-dismissible progress dialog, one live row
  per listing, Cancelar → Fechar.
- `acompanhamento.ts` — following the rows a run only QUEUED until each has its
  result, for the dialog that passes `acompanhar` ("What a queued row did", below).

The three operations bind to it in `../estoque/`, `../preco/` and
`../anuncioStatus/`.

⚠️ **`../anuncioStatus/` is the one whose payload is not a value but a
DIRECTION** (`acao: 'pausar' | 'reativar'`), so it has no per-run option at all —
`opcaoInicial={null}`, `renderOpcao={() => null}`. It is also the only one whose
row carries what the channel CONFIRMED (`statusFinal`) rather than what was sent:
Mercado Livre refuses to reactivate a zero-stock listing and answers `paused` on
a 200, and a row reading "Pausado" over that would be a green lie. The bulk
action is deliberately **pause-only**; reactivating lives in the produto's
channel tabs (Mercado Livre, Shopee, Loja Integrada), where the operator sees the
listing they are putting back on air.

## What is NOT shared, and why

**The provider contract.** Each operation keeps its own `types.ts` / `registry.ts`
with its own method name (`enviarEstoque` / `enviarPreco` / `definirStatus`) and
its own per-run input (`reenviarComErro` / `baixarPreco` / `acao`). Collapsing
those into one `push(input)` with an opaque `opcao` would save about sixteen
lines and cost every call site its readable name — and the input is not
incidental, it is the thing the operator ticks (or, for the status one, the
button they pressed).

**The skip vocabulary.** Each channel backend owns the operator-facing pt-BR
`mensagem` per listing, and the providers pass it through verbatim. The stock
and status codes are kebab (`anuncio-em-erro`, `sem-anuncio`,
`anuncio-cancelado`, `ja-pausado`) and the price codes are UPPER_SNAKE
(`PRECO_ANTIGO_MAIOR`, `PRECO_NAO_MODIFICAVEL`) because the price ones are the
same codes the account-wide job persists in its `skips` list. That
is deliberate, and nothing in this layer reads them.

## Why the ROW unit is the listing, not the produto

A produto can carry several live anúncios on **one** conta — the stock sweep's
link join deliberately has no `limit(1)`, and rendering only the first one once
hid a latched sibling completely (#781). So the legacy one-row-per-(produto,
integração) shape is deliberately widened here.

## Adding a channel

Per operation: **a backend route**, **a provider file**, **one row in
`buildProviderMap`**. Once per channel: **its client in `PushDeps`** — a REQUIRED
field, so the compiler lists every `deps` literal to thread it through (the three
dialogs, the produto ML tab's one line, the tests). You never touch `run.ts`,
`PushProgressDialog`, the produtos page or the other channels' providers. The
per-operation READMEs spell it out (`../estoque/README.md`, `../preco/README.md`).

⚠️ **Which contas a run calls comes from the selection's `integracoesComProduto`**
(`run.ts` dispatches to the union of those ids): a conta no selected produto names
is never called, so that denorm's completeness bounds every run. Each channel's
link trigger keeps it — Mercado Livre on parent and variação links, Shopee on the
parent link only, Loja Integrada on the link's own produto (main produto and
variations alike), Amazon on the link's own produto (a family root also lists its
children's contas, step 9b).

⚠️ **Known limit (#1529, Q6(v)):** a selection made ONLY of variation children of a family published by THIS app reaches no Shopee conta — the link trigger stamps the conta on the anchor alone, and `run.ts` dispatches to the contas the selection's `integracoesComProduto` names. The default `/produtos` list shows parents only. A child that DOES reach the backend is resolved to its anchor there.

Each row is painted in its integração's registered `cor` — a solid edge, a faint
background and the name badge (`integracoesPorId`, the page's shared
`useIntegracoes` map, so no extra read). That colour says **where** the row went;
the outcome badge says **how it went** and never changes colour with the conta. A
conta with no `cor`, or an id the map does not hold, gets a neutral row; the name
still comes from the run.

The dialog's only per-operation WORDING is `rotuloSucesso` — that of the
`enviado` outcome ("Enviado" / "Pausado"). The outcome VOCABULARY itself stays
fixed: every channel backend answers in the same five `PushOutcome` values and
the badge colours mean the same thing whatever the operation.

⚠️ **`enfileirado` is the fifth, and it is not a success wording.** A backend
that only QUEUES the work answers it — Loja Integrada's and Amazon's stock pushes
(master plan step 12) and price pushes (step 13), and Loja Integrada's pause
(step 11); Amazon's routes say `enviado`, and its providers map that to
`enfileirado`: the route sent nothing, and the channel's queue decides minutes
later, from fresh reads, whether anything is written. It gets its own badge
("Enfileirado", blue) and its own count in the summary, which appears only when
it is above zero, so a run without queued rows keeps the exact
`Enviados N · Pulados N · Falhas N` line the e2e specs pin. `rotuloSucesso`
never renames it.

### What a queued row did

A channel that saves its sends' results can pass `acompanhar` (`acompanhamento.ts`):
which rows are pending, and how to ask for them. Once the run ended, the dialog asks
every 5 s for the rows still pending, one question at a time, and each turns into
Enviado / Pulado / Erro by itself. Loja Integrada's price push is the only one today
(`lib/loja-integrada/resultadoPreco.ts`).

- **Without it nothing changes**, and neither does a row its `pendente` refuses:
  "Enfileirado" stays the dialog's last word (Amazon, both stock pushes, Loja
  Integrada's pause).
- **It only watches.** The dialog can be closed as soon as the run ended; closing
  stops the questions, never the sends.
- **After 15 minutes it stops** and offers "Continuar acompanhando". It never turns
  silence into an outcome: a row with no result stays "Enfileirado".

`resolve*PushProvider` falls back on its own — any tipo without an exact provider
goes to that operation's `unsupportedChannel`, which claims **no** tipos
precisely so registering a real channel never means editing the placeholder.

## Where the tests are

`run.ts` is pinned by `../estoque/enviarEstoqueRun.test.ts` — dedup, the
whole-selection dispatch, the per-conta row keys and every cancel check, including
a cancel during the only, final or middle conta's dispatch (#1914). It runs
against the shared code path through the estoque binding, so it is not duplicated
under `../preco/`; that suite pins only what the price binding itself decides.

A cancel that lands DURING the last conta's dispatch has no next loop iteration to
see it: a provider answers an abort with `{ rows: [] }` and relies on the run to
report it, so the run's return re-reads the signal (`cancelado || cancelou()`).
`run.test.ts` (#1529, R1) pins that same check against the orchestrator directly,
beside the estoque binding's #1914 cases.
