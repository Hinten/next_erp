# apps/amazon

API-only App Hosting backend for the Amazon (SP-API) marketplace channel, port 3011.

- The platform is called only through `@delfrance/integrations-amazon-sp-api`,
  never with a raw `fetch` here.
- **Mock only before the cutover (D11).** No code here calls Amazon until the
  window sets the read switch (`AMAZON_CHAMADAS=on`); tests run against the
  app-local fake db (`lib/amazon/testing/fakeDb.ts`), the in-memory attempt store
  (`fakeOauthState.ts`) and an injected fetch spy.
- The LWA authorization belongs to this integration alone, never the legacy
  app's (D10). Never put a token, the code, the client secret, the state, a
  seller id or a credential ref in a URL, a log line or a response.
- `vitest.config.ts` (`pnpm test`, in `ci.yml`'s `CI test channels`) excludes `*.firestore.test.ts`
  and `*.tasks.test.ts`; `vitest.tasks.config.ts` (`pnpm test:tasks`) includes exactly those
  two and runs only in `ci-amazon.yml` (see "CI (step 3)"). A file matching neither glob
  runs in NO job (`estrutura.test.ts` pins both globs). `eslint.config.mjs` lints both
  suffixes and only lets them build raw Firestore refs.
- `next` is an exact literal in `package.json`, never `catalog:` or a range.

## Routes (steps 2, 3 and 9 to 15)

| Method | Path | Permission | Read switch | Answers |
| --- | --- | --- | --- | --- |
| GET | `/api/marketplace/amazon/conta/[id]` | `PERM.integracao.read` | not gated (no Amazon call) | 200 `StatusContaAmazon` · 400 `AMAZON_ID_INVALIDO` · 404 `AMAZON_CONTA_NAO_ENCONTRADA` |
| POST | `/api/marketplace/amazon/conta/[id]/oauth/start` | `PERM.integracao.write` | 503 `AMAZON_CHAMADAS_DESLIGADAS`, no Firestore read | 200 `{ authorizeUrl }` · 400 · 404 · 500 `AMAZON_CONFIG_AUSENTE` (names only) |
| GET | `/api/oauth/amazon/callback` | public (outside the CORS matcher) | redirect `integracao_desligada`, nothing consumed | redirect to `${WEB_APP_URL}/canais/amazon[/<id>]?amazon=connected` or `?amazon=error&reason=<motivo>` |
| POST | `/api/webhooks/amazon` | public; the relay key (outside the CORS matcher) | not gated (no Amazon call) | EMPTY body: 503 config · 401 key · 500 failure not persisted · 200 everything else, every drop included |
| POST | `/api/marketplace/amazon/enviar-nfe` (step 14, PR 14-d) | `PERM.pedido.write` | 503 `AMAZON_CHAMADAS_DESLIGADAS`, no Firestore read (no Amazon call either way) | body `{ pedidoId, nfeId? }`, strict (`pedidoId` = the ERP pedido document id) · 202 `{ enfileirado: true, pedidoId, nfeId }` · every other answer in `nfe/reenvioNfe.ts`'s header · a region or an enqueue failure other than the valve PROPAGATES (500, one ERROR line) |
| POST | `/api/marketplace/amazon/enviar-estoque` (step 12, PR 12-g) | `PERM.integracao.write` | 503 `AMAZON_CHAMADAS_DESLIGADAS`, no Firestore read (no Amazon call either way) | body `{ integracaoId, produtoIds }`, strict (1–50 DISTINCT produto document ids) · 200 `envioEstoqueManualAmazonSchema`, rows naming the ANCHOR produto, even when nothing was sent · every 400 / 404 in `estoque/envioManualEstoque.ts`'s header (more than 50 produtos, or 100 distinct SKUs: nothing enqueued) · a region or an enqueue failure other than the valve PROPAGATES (500, one ERROR line) |
| POST | `/api/marketplace/amazon/enviar-precos` (step 13, PR 13-g) | `PERM.integracao.write` | as `enviar-estoque` | body `{ integracaoId, produtoIds, baixarPreco? }`, strict (`baixarPreco` absent ⇒ `false`) · 200 `envioPrecoManualAmazonSchema`, the stock row's shape, no price · 400 `AMAZON_PRECO_CORPO_INVALIDO` / `AMAZON_PRECO_SELECAO_EXCEDE_LIMITE` + `detalhes` (> 50 produtos, or > 30 SENDABLE SKUs: nothing enqueued) / `AMAZON_PRECO_CONTA_SEM_TABELA_NORMAL` · 404 `AMAZON_PRECO_CONTA_NAO_ENCONTRADA` · failures as `enviar-estoque` |
| POST | `/api/marketplace/amazon/atualizar-precos` | `PERM.integracao.write` | as `enviar-estoque` | body `{ integracaoId, baixarPreco?, confirmarReducaoEmMassa? }`, strict (both absent ⇒ `false`) · 202 `{ execucaoId, retomada }` (a run claimed, or a stalled one re-kicked) · 409 `AMAZON_PRECO_EXECUCAO_EM_CURSO` + `execucaoId` · 503 `AMAZON_PRECO_ENFILEIRAMENTO_FALHOU` + `motivo` (`fila-desligada`: the queue valve, nothing claimed) · 400 / 404 / 500 as `enviar-precos` |
| GET | `/api/marketplace/amazon/atualizar-precos/status?integracaoId=` | `PERM.integracao.write` | as `enviar-estoque` | 200 `resumoExecucaoPrecoAmazonSchema` (the run, each batch's end or `pendente` / `sem-desfecho`, `parada`, the price feed in flight) · 404 `AMAZON_PRECO_EXECUCAO_NAO_ENCONTRADA` (no run) · 400 / 404 conta as `enviar-precos` (no tabela rule) |
| POST | `/api/marketplace/amazon/atualizar-precos/cancelar` | `PERM.integracao.write` | as `enviar-estoque` | body `{ integracaoId }`, strict · 200 `{ execucaoId, fase }` (`cancelada`: a live run, or an ended one with work in flight; else unchanged) · 404 as the status |
| POST | `/api/marketplace/amazon/etiqueta` (step 15, PR 15-d) | `PERM.frete.read`; a FIRST schedule also needs `PERM.pedido.write` or `PERM.frete.write` | 503 `AMAZON_CHAMADAS_DESLIGADAS`, no Firestore read | body `{ pedidoId }`, strict (`pedidoId` = the ERP pedido document id) · 200 the label's bytes: `Content-Type` exactly `text/plain`, an attachment named `amazon-<orderId>.zpl` · 400 `AMAZON_ETIQUETA_CORPO_INVALIDO` (field paths) · 403 `AMAZON_ETIQUETA_SEM_PERMISSAO` · 404 `AMAZON_ETIQUETA_PEDIDO_NAO_ENCONTRADO` · 409 `AMAZON_ETIQUETA_NAO_ELEGIVEL` / `AMAZON_ETIQUETA_AGUARDANDO_NFE` / `AMAZON_ETIQUETA_RECUSADA` + `motivo` · 502 `AMAZON_ETIQUETA_INDISPONIVEL` · 503 `AMAZON_ETIQUETA_AMAZON_INDISPONIVEL` / `AMAZON_ETIQUETA_CONTA_INDISPONIVEL` / `AMAZON_ETIQUETA_DESLIGADA` · the LWA pair missing or a Firestore failure PROPAGATES (500, one ERROR line) |
| POST | `/api/marketplace/amazon/vincular` (step 9, PR 9-a) | `PERM.produto.write` + `PERM.integracao.write` (both bits) | 503 `AMAZON_CHAMADAS_DESLIGADAS`, no Firestore read | body `{ integracaoId, sku, produtoId, confirmarPacote? }`, strict (the SKU 1–80 UTF-16 units, its exact bytes, no edge whitespace) · 200 `respostaVinculoAmazonSchema` (`vinculo` `criado` / `existente`, `produtoId` = the sellable unit holding the link, `estoque` = the link's ONE stock task, `reimportacao: null`) · 400 `AMAZON_VINCULO_CORPO_INVALIDO` (field paths) · 404 `AMAZON_VINCULO_NAO_ENCONTRADO` + `motivo` · 409 `AMAZON_VINCULO_RECUSADO` + `motivo` (`ja-vinculado` also names the other unit's `produtoId`) / `AMAZON_VINCULO_CONFIRMAR_PACOTE` (re-post with `confirmarPacote: true`) · 503 `AMAZON_VINCULO_AMAZON_INDISPONIVEL` / `AMAZON_VINCULO_CONTA_INDISPONIVEL` · a coded answer links nothing; the ladder is `vinculos/vinculoManual.ts`'s header · a region failure, the LWA pair missing or any other failure PROPAGATES (500; the first two with one ERROR line; after the create, a repeat answers `existente`) |
| POST | `/api/marketplace/amazon/vincular-pedido` (step 9, PR 9-a) | `PERM.produto.write` + `PERM.pedido.write` (both bits) | as `vincular` | body `{ pedidoId, orderItemId, produtoId, confirmarPacote? }`, strict, NO `sku` (the stored line's exact bytes are linked) · 200 as `vincular`, plus the order's ONE re-import: `reimportacao` `enfileirada` / `adiada` (the enqueue failed; its failure document is persisted for the sweep) / `congelado` (an operator-edited pedido: linked, never re-imported) · 404 also `pedido` / `item`; 409 also `pedido-nao-amazon` / `item-ja-vinculado` / `item-sem-sku` · otherwise as `vincular` |
| GET | `/api/marketplace/amazon/definicao-produto?integracaoId=&tipo=&parentesco=` (step 10, PR 10-c2) | `PERM.produto.read` + `PERM.integracao.read` (both bits) | not read by the route; 503 `AMAZON_CHAMADAS_DESLIGADAS` only with no stored copy within 30 days | query strict (an unknown or repeated key refused) · 200 `respostaDefinicaoAmazonSchema` (`desatualizada: true`: an older stored copy) · 400 `AMAZON_DEFINICAO_CONSULTA_INVALIDA` (field paths) · 503 `AMAZON_DEFINICAO_EDITOR_DESLIGADO` (nothing read) · 404 `AMAZON_DEFINICAO_TIPO_DESCONHECIDO` · 503 `AMAZON_DEFINICAO_AMAZON_INDISPONIVEL` / `AMAZON_DEFINICAO_CONTA_INDISPONIVEL` + `motivo` · a Firestore failure or the LWA pair missing PROPAGATES (500, one ERROR line from the service) |
| GET | `/api/marketplace/amazon/tipos-de-produto?integracaoId=&busca=` (step 10, PR 10-c2) | as `definicao-produto` | 503 `AMAZON_CHAMADAS_DESLIGADAS` (nothing is stored) | `busca` trimmed, then 2–200 UTF-16 units (in the URL, so the platform's request log keeps it: accepted, not personal data) · 200 `respostaTiposAmazonSchema` (Amazon's order; never cached) · otherwise as `definicao-produto`, no 404 |
| POST | `/api/marketplace/amazon/anuncios-ao-vivo` (step 11, PR 11-e2) | `PERM.produto.read` + `PERM.integracao.read` (both bits) | 503 `AMAZON_CHAMADAS_DESLIGADAS` (from the context) | body `{ integracaoId, skus }`, strict (1–20 DISTINCT SKUs, exact bytes) · 200 `respostaAnunciosAoVivoAmazonSchema`, one row per SKU in the order asked, `nao-lido` + `motivo` for one no call can carry or confirm, or left when the read stopped · 400 `AMAZON_AO_VIVO_CORPO_INVALIDO` (field paths) · 503 `AMAZON_AO_VIVO_EDITOR_DESLIGADO` (nothing read) · a read that got no turn, or STOPPED with no SKU read, 503 `AMAZON_AO_VIVO_AMAZON_INDISPONIVEL` / `AMAZON_AO_VIVO_CONTA_INDISPONIVEL` + `motivo` · a Firestore failure or the LWA pair missing PROPAGATES (500, one ERROR line) |

Every answer carries `Cache-Control: no-store` and `Referrer-Policy: no-referrer`
(`lib/amazon/core/respond.ts`, `proxy.ts`, and site-wide in `next.config.ts`).
The callback's fifteen ordered steps live in `lib/amazon/conta/conectar.ts`; the
route is thin. Its steps 10–14 (seller binding, credential, undo, avisos, cache) are
`conta/gravarAutorizacao.ts`, shared with the PRIVATE app's self-authorization script
`conta:autorizacao-manual` (no OAuth redirect exists for a private app: MD9100;
`scripts/conta-autorizacao-manual.README.md`). Never write a credential another way. `proxy.ts` allows `GET, POST, OPTIONS`, and on an answer to an allowed origin
exposes `Content-Disposition` (the label's file name). Each route family's codes are its own
closed set, never a widening of `CODIGO_ERRO_AMAZON`, unique across all EIGHT, plus the read
switch's reused code: the re-drive's `CODIGO_ERRO_NFE_AMAZON` (`@delfrance/schemas`; `apps/web`
keeps an exhaustive copy `Record` and a literal pin over it; its caller is the pedido screen's
button, `apps/web/app/(app)/pedidos/_components/ReenviarNfeAmazonAction.tsx`, whose hold
(`apps/web/lib/amazon/reenvioNfe.ts`) guards one browser only); the label route's
`CODIGO_ERRO_ETIQUETA_AMAZON`, its envelope's `motivo` a plain string
(`erroEtiquetaAmazonSchema`: this backend deploys before `apps/web` and may send a slug the web
does not know yet; its one caller, the Amazon label provider
`apps/web/lib/checkout/etiqueta/providers/amazon.ts`, the checkout print and the `/pedidos` row
action, needs this backend deployed first); the manual stock push's `CODIGO_ERRO_ESTOQUE_AMAZON`
(`packages/schemas/src/estoqueAmazon.ts`); the price routes' `CODIGO_ERRO_PRECO_AMAZON`
(`packages/schemas/src/precoAmazon.ts`; one status each, `preco/envioManualPreco.ts`'s
`STATUS_DO_CODIGO_PRECO_AMAZON`); the link routes' `CODIGO_ERRO_VINCULO_AMAZON`
(`packages/schemas/src/vinculoAmazon.ts`, whose test pins the eight apart; one status each,
`vinculos/vinculoManual.ts`'s `STATUS_DO_CODIGO`; `motivo` and `produtoId` plain strings, as
the label route's; callers: `VinculoSkuAmazon`, `VincularItemAmazon`); the definition
routes' `CODIGO_ERRO_DEFINICAO_AMAZON` (`packages/schemas/src/definicaoAmazon.ts`; one status
each, `definicoes/obterDefinicao.ts`'s `STATUS_DO_CODIGO_DEFINICAO_AMAZON`; `motivo` a plain
string; no web caller yet); and the editor's live read's `CODIGO_ERRO_ANUNCIOS_AO_VIVO_AMAZON`
(`packages/schemas/src/anunciosAoVivoAmazon.ts`; one status each,
`anunciosAoVivo/corpoAnunciosAoVivo.ts`'s `STATUS_DO_CODIGO_AO_VIVO_AMAZON`; `motivo` a plain
string; no web caller yet). The stock and price sets':
`apps/web/lib/marketplace/{estoque,preco}/providers/amazon.ts` and the price run's
`AtualizacaoPrecosAmazon`.

## Operator order imports

`POST /api/marketplace/amazon/importar-pedido` starts one request for the selected
account. `GET /api/marketplace/amazon/importar-pedido/status` returns that
request's result to its owner. Both require `PERM.integracao.read | PERM.pedido.write`.
The request UUID names the task on `filaLeituraAmazon`. Its Admin-only receipt
expires after 24 hours and records successful order writes in the same batch.

Release the Functions worker with support for `importar-pedido-manual` before
releasing the Amazon API and the web action. The existing cutover deploy of
`firestore.indexes.json` applies the receipt's expiration policy.

## Receiver (step 3)

- `POST /api/webhooks/amazon` (= `CAMINHO_RECEPTOR_AMAZON`, the relay contract in
  `packages/schemas/src/relayAmazon.ts`) is THIN; `lib/amazon/notificacoes/receptor.ts` holds
  every decision, and its header holds their order, the answer table and the feed wake-up (step
  12a, onto the jobs queue). Never a 400/404/413 (D5). One `evento: 'notificacao'` line per
  delivery; never the seller id, the raw application id, a header or body text.
- The task payload is ids only, unknown keys STRIPPED, built field by field: a DECLARED departure
  from the `webhook-notifications` skill's `.passthrough()` rule (the
  body carries buyer data and the task re-fetches the order). Do not "fix" it.
- The enqueue races a 2-s deadline and the failure persist a 1.5-s one (`notificacoes/prazo.ts`),
  so the warm path answers inside the API destination's 5-s timeout (`prazos.test.ts`).
- ⚠️ `prazo.ts` holds the app's ONE consume-all: a rejection arriving AFTER its deadline answered
  is logged by class and dropped, because a rethrow there is an unhandled rejection that kills the
  instance. Rule 6 still applies everywhere else; do not "fix" that handler.
- The queue's composition root is `lib/firebase/filaLeitura.ts` (see "Functions codebase"). The
  task-SDK helpers live in `lib/amazon/core/filaTarefas.ts`, the ONE production importer of
  `firebase-admin/functions` under `lib/amazon` (`IMPORTADOR_DO_SDK_DE_TAREFAS`;
  `notificacoes/agendador.ts` re-exports them). The receptor DIRECTLY imports no SDK, context,
  conta read, park or Amazon client, and its happy path makes no Amazon call and no Firestore
  operation (`estrutura.test.ts`, `receptor.test.ts`, `prazos.test.ts`).
- ⚠️ The App Hosting union walk (every route but the label route, the receptor, its producers,
  `lib/firebase/filaLeitura.ts`, the proxy; `estrutura.test.ts`, the `@/` alias and type edges
  followed) NEVER reaches the step-5 importer or its seam, `@delfrance/core/cep` or a ViaCEP
  client, the write ENGINE (`core/escrita.ts`), `node:crypto`, anything under `agendamento/`, nor
  `PROIBIDOS_NO_APP_HOSTING` (the feed, stock, listings and price wiring). Reachable on purpose
  are only their producers and payloads, the shared manual selection, the price run's claim and
  its one write (never its page), the routes' own bodies, from the link routes' body (step 9)
  the ONE listings caller (its two reads, never a patch helper) and the stock flow's pure
  listing gate, and from the live read's body (step 11) the batched live read, which no other
  file of the walk calls; each pinned in `estrutura.test.ts`.
- ⚠️ **The label route is the ONE App Hosting entry allowed to reach the engine** (step 15;
  `ARQUIVO_ROTA_ETIQUETA` in `estrutura.test.ts`), because the label must be in the request's
  answer. It has its OWN walk and its OWN list (`PROIBIDOS_NA_ROTA_ETIQUETA`: not the seam, the
  importer, the NF-e task's modules, the scheduling task, producer or entries, no producer at all
  since it enqueues nothing, ViaCEP and `node:crypto` as on the union walk), so no other App
  Hosting entry reaches the engine or the scheduling producer.
- Both walks prove APP files
  only: they leave packages external, and the ViaCEP module itself is still loaded, inert,
  through the `@delfrance/schemas` barrel (`enderecoBuilder.ts` imports `ViaCepError` from it).
  That is why the seam table lives in `notificacoes/destinos.ts` (imported only by the functions
  roots), the importer's dependency and result types live in `notificacao.ts` (the importer
  imports them, never the reverse), and the CEP lookup is the STRUCTURAL port
  `BuscadorCepAmazon`. Never import the importer, `destinos.ts` or
  `@delfrance/core/cep` into `notificacao.ts`, not even by type.
- W5 (the SQS destination + the `ORDER_CHANGE` subscription) is the person-run
  `notificacoes:assinar` (`scripts/notificacoes-assinar.README.md`; decisions in
  `notificacoes/assinaturaNotificacoes.ts`): dry run by default, the relay's SOURCE queue only
  (`NOME_FILA_RELAY_AMAZON`), never moves a subscription. `AMAZON_APPLICATION_ID` must be the
  app that subscribed (the private one), or every delivery drops as `aplicacao-estrangeira`.

## Functions codebase (step 3)

- `functions/` is the nested Cloud Functions codebase `amazon` (NOT a workspace member: this
  app's tsconfig, `eslint .` and vitest cover it). `build.mjs` esbuild-bundles `src/index.ts`
  (`FUNCTIONS_REGION` defined with no default); `scripts/prepare-deploy.mjs` writes
  `.deploy/amazon-functions`. `firebase.amazon.deploy.json` ships INERT: the deploy is W9, by a
  person, never an agent. `functions/DEPLOY.md` has the prerequisites, every function's options,
  the commented-out runtime env and the IAM. ⚠️ The conta trigger `onIntegracaoAmazonChanged`
  stands outside the read switch: it makes no Amazon call and imports no importer, so deployed
  into a project it writes that project's `int_frete` on any Amazon conta save that moves a
  mirrored field. It deploys only after W12 (`functions/DEPLOY.md`).
- **The importer seam is FILLED (step 5, PR 5-e):** `lib/amazon/notificacoes/destinos.ts`, read
  per run by exactly two roots — `src/depsLeitura.ts` (the queue and the reprocess sweep; the only
  app file naming `@delfrance/core/cep`, binding the ONE process-wide `createViaCepClient()`) and
  `src/pollPedidos.ts`. So the read switch `AMAZON_CHAMADAS` is now the ONLY thing between a
  deploy and real imports. Tests that need the empty seam MOCK `destinos.ts`'s
  `importadorPedidoAmazon` to `null` (`mockReturnValueOnce`), never edit the table.
  `src/index.test.ts` pins the import's recent-cancel window (15 min) above the reprocess sweep's
  and the queue's `timeoutSeconds` plus a minute: raise a timeout past it and that test reds.
- `src/index.ts` imports `./options` FIRST and ALONE and exports ONLY triggers (a queue's export
  name = its `FILA_*_AMAZON`, asserted at load); its header and `functions/DEPLOY.md` list each
  one. `index.test.ts` pins every option off `__endpoint` in three families, each exhaustive:
  schedules, queues (`FILAS`) and Firestore triggers (`GATILHOS`, each pinned to database
  `default`, `retry: true`, no secret).
- ONE logger there too: every line is `registrarEventoAmazon(LOGGER_STDOUT_AMAZON, …)` — never
  `firebase-functions`' `logger` (Loja Integrada's root uses it; do not copy that), never
  `console.`, never an error message (a failed sweep row by document id only). The package
  errors reach the task wrapper's own "Unhandled error" log only through the pipeline's
  sanitizing boundary (`FalhaTarefaAmazonError`). `estrutura.test.ts` widens the `.message`,
  seller-id, `trechoCorpo`, `testing/` and conta-cache scans to `functions/src`. (The two
  declared exceptions, both from `packages/data`: the `int_frete` core's warning on
  `incompleto` — see "int_frete binding (step 20)" — and the shared handles' soft-read warning,
  which the order import meets in the cliente resolver — see "Logging (step 2b)".)
- FIVE composition roots are the app's only `getFunctions(` callers, each pinned to the
  queue(s) it binds (`FILAS_DE_CADA_RAIZ` in `estrutura.test.ts`; App Hosting's,
  `lib/firebase/filaLeitura.ts`, binds its four queues behind ONE call), and each reads the region
  as an object literal of STATIC `process.env` reads (esbuild's `define`). ⚠️
  `functions/src/agendador.ts` was deliberately NOT given the NF-e producer: its closure
  reaches `notificacoes/notificacao.ts` by value (the context, the conta reads, the SP-API
  error classes), which the NF-e trigger's D11 closure forbids. For the same reason the
  scheduling producer has its OWN root and was never added to `functions/src/agendadorNfe.ts`
  (an entry of that closure): `estrutura.test.ts` asserts the NF-e trigger's closure reaches
  nothing under `agendamento/`.
  `src/tasksInvoker.ts` stays byte-identical to every other codebase's copy.

## CI (step 3)

- The emulator suites run only in `.github/workflows/ci-amazon.yml`: ONE job, `Amazon Cloud
  Tasks round trip`, behind the pinnable `CI gate (amazon)`. The lane owns no `ci.yml`
  exclusion (the unit suite runs in `ci.yml`'s always-on `CI test channels`), so a
  skipped lane loses only the emulator suites (a suite without a lane runs nowhere); a new
  `*.tasks.test.ts` or `*.firestore.test.ts` joins the same job with no workflow edit. Editing the workflow →
  the `ci-lanes` skill; `ci-lane-gates.test.js` pins its emulator command, switch and regions.
- The workflow's job step and `env:` block hold the command and its env; its header holds what
  the round trip proves and what the lane CANNOT prove: Cloud Scheduler firing, `scheduleDelaySeconds`, `rateLimits`/`retryConfig`
  (pinned offline in `functions/src/index.test.ts`), index declarations, rules, the relay, or a
  trigger's `database` binding. Run it locally the same way (JDK 21, the job's env), through
  `firebase.amazon.tasks.json` — ONE DOT from `firebase.amazon.deploy.json`, the only one that
  deploys. On Windows the Firestore JVM can outlive `emulators:exec` and keep 8087: stop it after.
- D11 holds in the lane through TWO layers. The job env sets `AMAZON_CHAMADAS: 'off'` (the
  functions emulator inherits it, so a DISPATCHED function stops at the switch), and
  `vitest.tasks.setup.ts` refuses to start when the shell has it `on` or an artifact `.env*`
  file (anchored name) merely names it (`testing/guardaDaLaneDeTarefas.ts`, proved offline).
  Only code in the vitest process runs past the switch, with `ambiente` `on` as an object
  literal and an injected, scripted `fetch` that refuses anything else. Nothing in the lane
  enqueues onto the scheduling, jobs or stock queues, and the dispatched NF-e task stops at P6
  (`AMAZON_MODO_NFE` unset).
- ⚠️ All three Firestore triggers fire on EVERY suite's writes (the functions emulator loads the
  whole codebase). `vitest.tasks.config.ts` holds the FIVE sharing rules every suite follows
  (unique conta ids; INCOMPLETE contas, so the conta trigger only reads; a trigger suite awaits
  its trigger's last write; a ready sale `nfev4` only under a pedido whose stored evidence says
  NOT Delivery by Amazon; a suite asserting on a produto doc first awaits the anchor's write;
  the conta-trigger suite seeds complete contas, and
  `functions/src/onNfeAprovadaAmazon.tasks.test.ts` is the one exception to the fourth rule).
  Every suite's `beforeEach` wipes what it reads (one shared emulator, files
  run serially); a drop is proved by a LATER sentinel row, never by polling for an absence, and
  an absence only after a positive read.

## Return codes (daily)

- `syncAmazonReturnCodes` (`functions/src/sincronizacaoDevolucoes.ts`) saves the RETURN label's
  tracking code and the RMA on the pedido (`codigosDevolucao` of the incidente `amz-devolucao`),
  so the Pedidos search finds a sale by a returned parcel. Body, window and outcomes:
  `lib/amazon/devolucoes/sincronizarDevolucoes.ts`.
- ⚠️ The source is the returns REPORT, never `listReturns`: that answers 200 with zero returns
  for a BR Easy Ship seller. The report's columns are read by NAME, in windows-1252.
- `solicitarRelatorioDevolucoesAmazon` (`core/escrita.ts`) is the one POST a flow sends with no
  write valve (W5's manual entry has none either, but only a person's script calls it). Do not
  widen it: a POST that changes something at Amazon goes through the engine.

## Backstop poll (step 4)

- `pollAmazonOrders` (`functions/src/pollPedidos.ts`) binds the deps ONCE per tick; the body is
  `lib/amazon/pedidos/pollPedidos.ts`, whose header holds the gates and the outcome table; the
  poll document's fields are `packages/schemas/src/pollPedidosAmazon.ts`'s. `index.test.ts` pins tick budget 240 s < timeout 300 s < lease 360 s <
  the 900-s interval READ off the cron.
- Two gates in the code, in order, each with ZERO Firestore operations: no importer in the seam,
  then the read switch not exactly `on`. Since step 5 the first is permanently OPEN, so the read
  switch is the only gate left: no poll document, and no bootstrap anchor, can exist before W5. The gate code stays (an emptied seam
  closes the poll again).
- Units: `cursorMs` is ms (Amazon's `lastUpdatedTime`), a `vistos` stamp µs read straight from
  Amazon's ISO text: never compare the two without converting.
- A per-conta DEADLINE, checked before every page and every enqueue: a slow Cloud Tasks ends the
  run `orcamento-esgotado` with what it handed off written, never killed by the timeout with
  nothing written. Never remove it.
- `searchOrders` has exactly TWO caller modules (`pedidos/pollPedidos.ts` and the read-only
  report `pedidos/pedidosADespacharRelatorio.ts`), across `lib/`, `app/`, `functions/src` and
  `scripts/` (`estrutura.test.ts`): another caller spends the poll's ~5 tokens per tick. The
  report may only because it skips every conta that HAS a poll document (`poll-ativo`, zero
  calls) and writes nothing (`scripts/pedidos-a-despachar.README.md`). A W7 verification
  script must never call it while the poll runs.
- `amazonImportacaoParada` is raised only after the final write that stored its count LANDED,
  resolved by the next clean run, and closed by the expiry sweep's orphan pass once the conta
  is gone (clocked by the conta list's read time; a deactivated conta's row is a residue).
- **Re-bootstrap (W7) is by a person**, by the steps in `functions/DEPLOY.md` ("Re-bootstrapping
  a conta's poll"): a changed H redeployed FIRST, then a manual lease (`execucaoId` first). Never
  "check no lease is held, then delete": a run
  already holding it re-derives its OLD cursor back over a cursorless doc. Changing
  `AMAZON_POLL_LOOKBACK_H` after a conta's first LEASE (whatever that run's outcome) does nothing
  for it.

## int_frete binding (step 20)

- The ONE binding is `lib/amazon/frete/intFrete.ts`: `syncIntFreteAmazon`, the shared core
  (`@delfrance/data/admin/frete`) bound to `VINCULO_INT_FRETE_CONTA.amazon` with ZERO options
  (no tolerant scan). The trigger and step 5's importer go through it; never build a second one
  in this app. The window pass (W12) cannot import `apps/amazon`, so
  `tools/migrations/src/2026-10-amazon-int-frete/transform.ts` binds the SAME row with the SAME
  zero options, pinned by its `transform.test.ts` (row identity, no tolerant scan): all three
  must name the same doc. Freight tipo `amz` (never `amazon`); a new doc is
  `amz-<integracaoId>`; a migrated one (64-hex id) is adopted by `contaAmazonContaFreteAmazonOuterRef`.
- The trigger `functions/src/onIntegracaoAmazonChanged.ts` (its header holds the whole argument)
  hands the reconcile the conta id ONLY — never a snapshot or an event clock —, has no
  `try`/`catch` (Firestore/Zod errors reach the Eventarc retry), and logs one `evento:
  'int-frete'` line per reconcile with field NAMES only, never a value or the `nome`. The order
  import reads the conta's freight doc with `buscarIntFreteDaConta(…, { apenasAtivo: true })`
  over RAW bodies, uncached and outside any transaction (its answer feeds a write).
  Reconciliation never filters `ativo`.
- ⚠️ The declared departure from the one-logger rule: on `incompleto` the core also writes its
  own unstructured stderr warning (`[amazon] conta Amazon sem dados suficientes para criar o
  int_frete`, the conta id and field names only), from `packages/data`, where
  `estrutura.test.ts` cannot see it. One `incompleto` event therefore produces two WARNING
  lines. Routing it through an injectable logger is a core change for four channels.
- D11 by construction: `estrutura.test.ts` walks the trigger's whole import closure (type edges
  included) and pins it file by file; it may import the SP-API package as TYPES only. The conta
  trigger keeps its OWN forbidden list (`PROIBIDOS_NO_GATILHO`); since step 14 `violacoesD11`
  takes the list as a parameter, and the NF-e trigger has its own (`PROIBIDOS_NO_GATILHO_NFE`) —
  the two are not interchangeable (a test shows each closure fails the other's list).
- Emulator suites: the trigger fires on EVERY suite's `integracao` writes. A suite that seeds a
  COMPLETE Amazon conta (filial + `dataCadastro` + `nome`) becomes a trigger suite and must
  await the trigger's last write (`vitest.tasks.config.ts` has five rules; the fourth is
  the NF-e trigger's, the fifth the anchor's).

## NF-e upload (step 14)

- Three modules, each header holding its full ladder: the trigger
  `functions/src/onNfeAprovadaAmazon.ts` → `lib/amazon/nfe/gatilhoNfe.ts` (T1–T5), the queue
  `functions/src/filaNfe.ts` → `lib/amazon/nfe/processarNfe.ts` (P0–P12), and the human re-drive
  route → `lib/amazon/nfe/reenvioNfe.ts`. The importer's two transition resolves (an update INTO
  a cancelled sale, freight INTO `ESTADOS_FRETE_REMOVE_ESTOQUE`; on a redelivery, the conditions
  the pedido holds) are `pedidos/importarPedido.ts`'s step 8b.
- ⚠️ The trigger is the FOURTH function on every `pedidos/{pedidoId}/nfev4/{nfeId}` write of the
  project, so outside its two EDGES it makes ZERO reads and writes NO line. D11 by construction:
  its EXACT closure (with its root `functions/src/agendadorNfe.ts`) is pinned against
  `PROIBIDOS_NO_GATILHO_NFE`. Only the trigger (`id = sha256Hex(event.id)`) and E1 NAME a task on
  this flow's side; the chain and the re-drive route enqueue UNNAMED.
- In the task, the submit and everything after it is a NO-THROW boundary (a retry would re-read
  the status inside Amazon's read-after-write lag and submit again); a verification never
  consults the valve, so a flip never ends a chain that submitted; a LOST chain enqueue is never a
  silent drop. No line, aviso or payload carries the XML, its base64, the digest, the access key
  or Amazon's free text.
- `rateLimits { maxConcurrentDispatches: 1, maxDispatchesPerSecond: 1 }`: concurrency 1 is the
  ORDERING GUARD between one order's own writes (no event clock orders a stamp against a later
  clear) — raising it needs an event-clock watermark first. `timeoutSeconds 300` > the 220-s
  worst case read off `PRAZO_AMAZON_MS` (`index.test.ts`).
- There is NO NF-e sweep: the approval edge is consumed once, so the pedido's
  `nfeUploadRejeitado` aviso (`tarefas-desligadas` included) is the re-drive worklist, worked
  through `POST /api/marketplace/amazon/enviar-nfe` with `{ pedidoId }` = the row's `entidade`
  (the pedido document id), never its `params.pedido` (the Amazon order number). The route's ONLY
  side effect is ONE UNNAMED enqueue, and it never reads the NF-e pair (`AMAZON_MODO_NFE` /
  `AMAZON_CANARIO_NFE`: the task is the one source of truth). ⚠️ A second re-drive of the same
  pedido inside Amazon's read-after-write lag (≈ 3 min, `ULTIMO_DEGRAU_DO_ATRASO_NFE_AMAZON`) will
  most likely SUBMIT THE NF-e AGAIN — the status-first read does not stop it inside the lag — and
  a re-drive does not clear the pedido's aviso row: re-drive each pedido ONCE (after a 500 too)
  and wait ~5 min or for the aviso to change. "Reenvio" in `reenvioNfe.ts` is this HUMAN re-drive
  (a fresh chain); `tarefaNfe.ts`'s `reenvioNfeAmazon` / `reenvios` is the chain's one automatic
  resubmit.
- Avisos (`nfe/avisoNfe.ts`): ONE row per pedido; `params` exactly `pedido` and `erro`; a motivo
  outside set A is a `RangeError`, nothing written. `avisoNfe.ts` converts no clock (see
  "Layout").

## Stock (step 12)

- Each module's header holds its ladder and rules: the patch task `functions/src/filaEstoque.ts` →
  `lib/amazon/estoque/processarEstoque.ts` (P0–P10, the no-throw boundary, two accepted
  residues); the five-minute tick `functions/src/sweepEstoque.ts` → `estoque/sincronizacaoEstoque.ts`
  (T1–T9, the durable hand-offs); the daily reconcile `functions/src/reconciliacaoEstoque.ts` →
  `estoque/reconciliacaoEstoque.ts` (request, Start, page, Decide, Close, the block partition's
  price); the recovery delta `estoque/deltaEstoque.ts`; the stock feed provider
  `estoque/provedorLoteEstoque.ts`; the manual push route's body `estoque/envioManualEstoque.ts`;
  the pure producer `estoque/produtorEstoque.ts`. The window's keep rule, its residue and its
  cost are `descobertaEstoque.ts`'s.
- The daily reconcile's search also asks for `issues` and feeds the page `/produtos/problemas`
  (`problemas/registrarProblemas.ts`), last and contained: a failure there never fails a stock page.
  An unlinked SKU is closed by the link trigger (`problemas/encerrarProblema.ts`).
- A payload carries identities only, never a quantity: the task computes THE quantity when it
  runs, from a fresh read (a gone unit is `unidade-ausente`, never a derived 0).
- `rateLimits { maxConcurrentDispatches: 1, maxDispatchesPerSecond: 2 }`: concurrency 1 is the
  ORDERING GUARD between one conta's patches (an absolute PATCH carries no clock Amazon
  compares). `timeoutSeconds 300` > the 160-s Amazon worst case, and the 200-s budget leaves
  the PATCH, its refresh and a second PATCH inside it (`index.test.ts`).
- ⚠️ Concurrency 1 bounds DISPATCHES, not executions, so right before EVERY PATCH the task checks
  its own 200-s budget (`ORCAMENTO_ANTES_DO_PATCH_MS`) with the write's credential IN HAND —
  inside the write client's credential getter and the forced refresh's, never before them. A
  PATCH that may have landed writes the provisional `incerto` outcome FIRST, then throws; after an
  answered PATCH everything is a NO-THROW boundary that contains only NAMED failures (an unnamed
  one is a bug, and crosses).
- Work moves on only through DURABLE hand-offs (named patch tasks, ONE window `feed-enviar`, a
  reconcile request), and the tick's cursor moves only past a window that was enqueued or durably
  handed off. Every Firestore write of the sync is ONE document under a native precondition, or a
  drift block's overwrite; no transaction, no batch.
- The two collection-group indexes the sync reads, `estoques (depositoOuterRef,
  ultimaModificacao, __name__)` (the window) and `prodAmazon (contaAmazonOuterRef, __name__)` (the
  walk), are DECLARED and pinned by `packages/schemas/src/estoqueAmazon.indexes.test.ts`;
  deploying them and the `divergenciasEstoqueAmazon` TTL override is window work
  (`functions/DEPLOY.md`, which also has "Send all": force the `reconcileAmazonStock` job).
- The manual push (PR 12-g) is ENQUEUE-ONLY and VALVE-BLIND: it never reads the stock pair (see
  "Environment and write valves") and never computes the quantity; above 100 distinct SKUs it
  enqueues NOTHING. ⚠️ Its 40-s budget bounds when an enqueue STARTS, not when
  the route answers: a caller's timeout means UNKNOWN (part of the batch may be on the queue), and
  a re-send is safe (a new reference, so new names).
- The fake db (`testing/fakeDb.ts`) models the window and the walk exactly; its header lists how.
- `estrutura.test.ts` pins the I/O half: each I/O module of `estoque/` loads EXACTLY its listed
  modules as values (`E_S_EM_ESTOQUE`), no pure module imports one, only the listed writers make
  a Firestore WRITE call (`ESCRITORES_EM_ESTOQUE`; the write-back's is the shared one it binds),
  and the production importers of `estoque/` are exactly `IMPORTADORES_DE_ESTOQUE`. It also pins
  that every production READ of a `depositoOuterRef` is the ONE parse's sole argument (an
  object-literal key is not a read); that no production module but the anchor binding names the
  produto's `integracoesComProduto` (a SKU is found through the link partition); and that the run
  and request handles are named by the reconcile alone and the drift handle by
  `divergenciasFirestore.ts` alone (a `set`, read back by id, never queried).

## Listings (shared, step 13)

- `lib/amazon/listings/` holds each rule the stock and price flows share ONCE, parameterised by
  the flow (`fluxoListing.ts`, a light closed set equal to the valves' batch flows; the shared
  figures sit in `constantesListing.ts`, which imports nothing); the stock
  modules keep their names as thin BINDINGS, so their suites stay unedited. PR 13-b: the link
  verdict `vinculoListing.ts` (refusals 1–4 for every flow, 5 stock's; each flow reads its own
  outcome field), the listing gate `gateListing.ts` (`nao-listado`, `pai`, `asin-divergente`;
  a binding's own refusal at its point of the order), the per-SKU reader `resolverVinculo.ts`
  (the masks name their flow, and the batch refuses another flow's verdict), the batched reader
  `avaliacaoLoteVinculos.ts`, the walk and page core `varreduraVinculos.ts`, the manual selection
  `selecaoManual.ts`, the batched live read `leituraLoteListings.ts` (a caller's own map keeps what
  was read before a failure), the outcome watermark and
  write-back `envioListing.ts` + `envioListingFirestore.ts`, the task rungs `escritaListing.ts` and
  the producer core `produtorListing.ts` — each header holds its rule. `avisos/avisos.ts`'s
  `sincronizarAvisoContaListingsAmazon` holds each flow to its own closed motivo set. Each module
  is pure, on the I/O roster `E_S_EM_LISTINGS` or the one listings caller; only the write-back
  writes Firestore (`ESCRITORES_EM_LISTINGS`); nothing reaches `estoque/`. The fake db models a
  two-segment `FieldPath` mask (logged `[mapa, chave]`), so the `precos.<tabela>` masks run
  offline too.
- Step 11: `anuncioAoVivo.ts` (pure) is the ONE reading of a live listing for a person: its state,
  the form's product type, its family, and the link doc's title. Raw attributes and issues. Its
  reader's word, `anuncios-ao-vivo`, is a third flow of the live read alone, never a write flow.
- The unit rule (a link's holder, a dono's unit, refusal 4) lives in `packages/schemas`
  (`produto/pureLogic/unidadeVinculoAmazon.ts`), so the web can use it; `vinculoListing.ts`,
  `pedidos/vinculoProdutoAmazon.ts` and `vinculos/decisaoVinculoAmazon.ts` re-export it under
  their old names, and `estrutura.test.ts` refuses any use (call, import, value) of
  `ehFamiliaDeUm`, `unidadeVendavel` or `unidadeVendavelDaRaiz` in the app's production code.

## Price (step 13)

- `lib/amazon/preco/` (PR 13-c): its PURE half is held to its own allow-list (`PRECO_PUROS`,
  `estrutura.test.ts`: nothing of `estoque/`). `planoPreco.ts` holds EVERY price comparison (the
  one file naming `mesmoPrecoEmReais`). `MAX_MENSAGENS_LOTE_PRECO_AMAZON` sits beside the block
  cap (`feeds/tarefaLote.ts`), derived by `preco/limitesLotePreco.test.ts`.
- Each piece's header holds its ladder: the task `preco/processarPreco.ts` (`tipo: 'preco-sku'` on
  the JOBS queue, no queue of its own); the run `precosAmazon/{contaId}`, its claim, cancel and
  status in `preco/inicioExecucaoPreco.ts` (App-Hosting-safe) and its pages and Decide in
  `preco/execucaoPreco.ts`; the feed provider `preco/provedorLotePreco.ts` (nothing is re-sent);
  the backstop `preco/backstopPreco.ts` (run by `reconcileAmazonStock` whatever stock did; it only
  ADOPTS a stuck price lease); and the routes' ONE body `preco/envioManualPreco.ts`.
- ⚠️ A WRITE-AHEAD `incerto` record lands before every price PATCH (none, no PATCH) and the
  answer's `emMs` is past it, so a lost answer still reads as a recent send. Under
  `AMAZON_PRECO_SO_VALIDACAO=1` the PATCH is a `VALIDATION_PREVIEW`: no record, no write-back, no
  check. Decide stores the plan BEFORE any enqueue (a retry reuses it), and its mass-decrease stop
  comes before any send. A MANUAL push alone has a per-SKU drop limit (over 50 %, or an unreadable
  live price: refused, even with consent).
- The routes are enqueue-only and VALVE-BLIND: none of them, the body, the claim module or the
  selection read names a valve, a canary or the preview flag, comments included
  (`estrutura.test.ts`).

## Anchor (step 9b)

- `functions/src/onProdutoAmazonLinkChanged.ts` keeps `produtos.integracoesComProduto` via
  `lib/amazon/ancora/integracoesComProdutoAmazon.ts`, the shared core's one binding: a
  `prodAmazon` doc counts when `contaDoLinkAmazon` reads its conta and its `sku` is non-empty;
  a root also lists its children's contas. Decided from the payload before `getDb()`;
  `evento: 'ancora'`, no link id.
- Step 11's draft (`rascunho-<contaId>`) and family doc (`familia-<contaId>`) have `sku: null`:
  neither counts, nothing sends to one, and their writes cost the trigger no read. Tell the kinds
  apart only with `classificarDocAmazon` (`packages/schemas`), which asks this count first.

- The editor's form, its checks and what a send may carry are ONE pure module, the subpath
  `@delfrance/schemas/amazon-ficha` (its `index.ts` says which file holds what): use it here and
  in the web, never a second reading of a product type's schema or of a stored value.

## Product type definitions (step 10)

- `lib/amazon/definicoes/` serves the listing editor's two read routes; each header holds its
  piece (`obterDefinicao.ts`: the ladder, `corpoDefinicao.ts`: the routes' order and cache). A
  schema is kept gzipped in `definicoesAmazon` (server-only; `armazemDefinicoes.ts` its ONE
  reader and writer). A copy confirmed in the last 24 h answers with no context and no call;
  else one definition read, and a download only when no stored copy has Amazon's checksum (at
  most 2 per instance, then `ocupado`); when Amazon cannot be asked, a copy confirmed within 30
  days answers `desatualizada`. Two racing refreshes: see "Rule 7, per write".
- Order: the permission, the strict query, then the editor switch `AMAZON_EDITOR_ANUNCIOS`
  (through `autorizarPeloEditor` only), before any read. The routes never read
  `AMAZON_CHAMADAS`: the context loader does, before the first call, so a fresh stored copy
  opens the editor with calls off.
- Per instance the definition route builds at most 4 answers at once (another key: 503
  `ocupado`, nothing read); an equal request joins its build. It keeps only a FRESH 200 in
  `createReadCache` (4 entries, key conta + type + parentage), 60 s and never past the copy's
  24 h; the kept answer is shared, never changed, but each request serializes its own. A hit or
  a join writes one `memoria` line with the shared answer's severity (a join of a 500: none).
  The search is never cached.

## The live read (step 11)

- `lib/amazon/anunciosAoVivo/` serves `anuncios-ao-vivo`: what Amazon has NOW for the editor's
  SKUs. The body's header holds the order and what a read that stops early answers. ⚠️ A SKU
  nobody could read is `nao-lido`, never `ausente`: the editor would open it as a new listing.
- ONE read at a time per instance (`vezAoVivo.ts`: 4 places, 20 s of wait, then `ocupado`), because
  two would double the batched reader's pace and a 429 there makes the conta's stock and price
  reads wait. So on App Hosting nothing else calls that reader. Another instance, and the stock and
  price pages of the functions codebase, are not seen. No cache.
- A new route reads its JSON body through `core/corpoEstrito.ts` (bounded, strict, field paths): a
  convention, with no guard; the older routes keep their own copy.

## Layout

- `lib/amazon/` is Next-free except `core/respond.ts`, never imports the `@/`
  alias, and never reads `process.env`: the environment is a PARAMETER
  (`env.ts`), so step 3's functions bundle can import it. `estrutura.test.ts`
  pins all of it.
- `lib/amazon/avisos/avisos.ts` is the ONLY module that converts a clock to microseconds
  (three conversion sites, counted by its test). The poll's order stamps are µs read
  straight from Amazon's ISO text (`pedidos/janelaPoll.ts`), never a converted clock; so is
  the order import's watermark (`lerInstanteAmazon`, offset REQUIRED), and its "now" is
  `agoraUsDe` from `avisos.ts`, read ONCE per import. `coerceToMicros`
  (`pedidoMapeamento.ts`, `freteAmazon.ts`, `pagamentoAmazon.ts`) only READS STORED stamps
  (legacy ms integers, ISO text) — it is not a clock conversion, and it never reads the wire.
- The order import (step 5) lives in `lib/amazon/pedidos/` and `lib/amazon/frete/`
  (`importarPedido.ts`'s header holds the orchestration). Its single sites:
  `lerPedidoAmazon.ts` is the ONE `getOrder` caller across `lib/`, `app/`, `functions/src` and
  `scripts/` (its second parameter is just `{ amazonOrderId, pisoUs }`: it reads no payload);
  `escritaPedido.ts` is the ONE `.batch(` site (`estrutura.test.ts` pins both);
  `vinculoProdutoAmazon.ts` reads link docs only, no SKU fallback; `frete/estadoFreteAmazon.ts` is
  the ONE freight-estado verdict steps 7, 14 and 15 route through; and
  `pedidos/falhaLeituraAmazon.ts` is the ONE class ladder of a READ-side failure
  (`classificarFalhaDeLeituraAmazon`): the NF-e task and the Easy Ship scheduling map its tokens,
  never a second copy.
- The write engine `core/escrita.ts` (step 14) is the ONE module that builds an SP-API write
  client (`estrutura.test.ts` refuses the constructor named in any other production file of the
  app — all of `lib/`, `app/`, `functions/`, `scripts/` and `proxy.ts`), every client through
  its ONE local builder with its own observer; its header holds both entries' order. It never
  repeats a write that may have landed, and the forced-refresh-once rule wraps the WHOLE
  `escrever`. The single-target entry has exactly four callers, one per write flow
  (`nfe/processarNfe.ts`, `agendamento/executarAgendamento.ts`, `estoque/processarEstoque.ts`,
  `preco/processarPreco.ts`); the batch entry `executarLoteEscritaAmazon` exactly one, the feed
  send `feeds/enviarFeed.ts` (`CHAMADORES_DO_LOTE_DE_ESCRITA`); the VALVE-FREE manual entry
  `executarEscritaManualAmazon` exactly one, the W5 module `notificacoes/assinaturaNotificacoes.ts`
  (`CHAMADORES_DA_ESCRITA_MANUAL`), imported only by `scripts/notificacoes-assinar.ts`: never
  call it from a flow. The label route adds no caller: it runs through `executarAgendamento.ts`.
- `nfe/tarefaNfe.ts`, `nfe/motivosNfe.ts` and `nfe/pedidoNfe.ts` stay LIGHT: they sit in the NF-e
  trigger's EXACT D11 closure (`ENTRADAS_DO_GATILHO_NFE`, checked against
  `PROIBIDOS_NO_GATILHO_NFE` by `violacoesD11`, type edges walked) — no SP-API value import,
  nothing of `pedidos/` but `orderIds.ts`, no unresolved or `@/` import.
- The Easy Ship scheduling (step 15) lives in `lib/amazon/agendamento/`, Next-free, reading no
  process environment and never importing `@/` (`estrutura.test.ts`); each module's header holds
  its piece (the payload, the decisions, the run, the producer, the entries E1/E2, the task
  A0–A9, the label body). `easyShipAmazon.ts` is the ONE module naming the token mint and the
  bulk, and never returns, logs or stores the token. Only the bulk's OWN HTTP answer can raise a
  scheduling refusal, never a mint's or an LWA exchange's (`easyShipAmazon.ts`'s
  `ehFalhaHttpDoBulkEasyShip`; `executarAgendamento.ts` tags each failure's read or write PHASE). Entry tasks are NAMED per OBSERVATION, never per pedido. Nothing under
  `agendamento/` makes a Firestore WRITE call (`estrutura.test.ts`): the avisos go through
  `avisos/avisos.ts`. ⚠️ The order import's deps name the producer only through a LOCAL
  structural port in `notificacoes/notificacao.ts` (`ProdutorAgendamentoAmazon`): that module
  sits on the App Hosting union walk, which reaches nothing under `agendamento/` — never import
  the producer's type there.
- ⚠️ **`SHIPPED` does not mean the goods left.** Amazon marks a Delivery-by-Amazon order `SHIPPED`
  once its pickup is scheduled, while its package still waits at `PENDING_PICK_UP` /
  `PENDING_DROP_OFF` (production, 2026-12-14). Only a package says the goods are out (the fold in
  `frete/estadoFreteAmazon.ts`). In the scheduling decision, a `SHIPPED` order is `ja-agendado`
  exactly where its packages would answer that on `UNSHIPPED`, and `ja-enviado` otherwise: it is
  never scheduled (`decisaoAgendamento.ts`, row 5).
- ⚠️ The label route's body `agendamento/etiquetaAmazon.ts` is the ONE production file naming
  `baixarDocumentosEasyShip` and `extrairEtiquetaZplEasyShip`, comments included
  (`estrutura.test.ts`, the whole app): a second reader of the pre-signed link would sit behind no
  valve, canary or live decision. The zip is never forwarded and nothing is stored; the route file
  and every `agendamento/` file on its walk name no aviso writer and enqueue nothing. Its worst
  case, 240 s, is pinned under the 300-s ceiling (`prazos.test.ts`).
- The `JSON_LISTINGS_FEED` core (step 12a) lives in `lib/amazon/feeds/`, each module's header
  holding its piece: the record (`registroFeed.ts`), the poll ladder (`escadaFeed.ts`), the report
  (`relatorioFeed.ts`), the jobs payload union and every task name (`tarefaLote.ts`), the provider
  seam's types (`provedorLote.ts`) and table (`destinosLote.ts`, bound ONCE per process by
  `functions/src/filaLotes.ts`), the lease's state machine (`vezFeed.ts`) and its I/O
  (`vezFeedFirestore.ts`), the dispatcher (`processarLote.ts`), the send (`enviarFeed.ts`), the
  result (`resultadoFeed.ts`), the uncertain wait (`incertoFeed.ts`), the recovery
  (`recuperarFeed.ts`) and the jobs producer (`agendadorLotes.ts`). `feedsAmazon.ts` is the ONE
  caller of the package's six feed helpers — the two pre-signed URLs never leave it. Every lease
  write is refused, writing nothing, unless its HOLDER still holds the lease; under `feeds/`, only
  the lease I/O and the record's two writers make a Firestore WRITE call (`estrutura.test.ts`).
  The record and the lease are `feedsAmazon` / `feedsAmazonEmCurso` (`@delfrance/schemas`
  `feedAmazon.ts`, Admin-only, no Meta; handles `feedAmazonCollection` /
  `vezFeedAmazonCollection`); only the record carries the TTL stamp `expiraEm` (180 days).
- The stock sync (step 12) lives in `lib/amazon/estoque/`. PR 12-d shipped its PURE half (by
  value it imports only its siblings, the shared quantity core, the schemas, the SP-API
  package, `zod`, of `@delfrance/data` only `sha256Hex` and `contaRefForms`, and since step
  13 the PURE shared modules `listings/{fluxoListing,vinculoListing,gateListing,sondasVinculos,envioListing,constantesListing}.ts`,
  held to the same allow-list — `estrutura.test.ts`; both `@delfrance/data` barrels load Admin modules transitively, and no
  pure module calls one, nor imports the I/O half — see "Stock (step 12)"):
  `opcoesEstoque.ts` (the core's
  options, PINNED: component-min, no virtual-kit skip, no ceiling); `familiaEstoque.ts` (also
  the ONE parse of a conta's depósito ref, P2's and T3's; THE quantity = `quantidadeDoMembroCore`
  under those options, never a second rule), then the link verdict, the listing gate, the plan,
  the window, the payload and its name, the link outcome and the motivos — each module's header
  holds its rule. `publicado` is never a gate: only the family projection names it.
- The conta cache (`core/contaCache.ts`) is token-free and used by the context
  loader ONLY; the credential is re-read uncached on every request.
- Routes never import the park (`core/estacionamento.ts`); step 3 is its first caller.
- The logger stays LIGHT: the import closure of `core/log.ts`, `core/redacao.ts`,
  `core/formatoDaRef.ts` (the ref FORMAT, no import at all), `core/idConta.ts` (the
  conta-id grammar, no import at all; `core/contas.ts` re-exports it) and
  `core/valvulas.ts` never reaches `firebase-admin`, `@delfrance/data`, `next` or `@/`;
  `redacao.ts` imports only `zod` and `@delfrance/core/{wire,documents}`. `refCredencial.ts`
  keeps the hash and re-exports the format. `estrutura.test.ts` pins all of it.

## Logging (step 2b)

- ONE logger: `LoggerAmazon` in `core/log.ts`, campos PRIMITIVE only (a list is joined into
  one string at the call site). Routes hand in `LOGGER_STDOUT_AMAZON` (one JSON line on
  stdout, `severity` + `message` written AFTER the campos; every campo re-checked at run
  time by `camposSeguros`: masked, cut to 256 bytes, non-primitives `<nao-primitivo>`).
  Never `console.*`, never a second logger. A shared module that logs untyped campos
  (`escreverAviso`) gets the app's `warn` through `warnNaoTipado`.
- ONE line per Amazon call, built by `criarObservadorAmazon` and handed to the package's
  hook at EXACTLY five sites: the LWA refresh, the grantless exchange (W5, the
  `notificacoes:assinar` script's only) and the SP-API client (`core/contexto.ts`;
  callers pass `registro` — flow, attempt, task/notification ids — and the loader writes
  `logger` and `conta` LAST), the code exchange (`conta/conectar.ts`), and the write
  engine's one client builder (`core/escrita.ts`, step 14; labelled the loader's way; since
  step 15 it builds the LWA write client AND every restricted client, each with its OWN
  observer, so the engine keeps one site). Only `core/log.ts` names the raw event type;
  `estrutura.test.ts` refuses any other observer (inline, forwarded, shorthand, combined,
  shadowed, renamed).
- The line is a projection (`CHAVES_DA_LINHA`, 27 keys): envelope by grammar, the redacted
  path + query, `credencial` (`lwa-acesso` / `rdt` / `lwa-refresh` / `lwa-codigo` /
  `lwa-sem-concessao`), the ref's
  VERSION only, codes through the closed `CODIGOS_ERRO_AMAZON` (`<outro>` otherwise). `rdt`
  (step 15) is an SP-API call sent with a Restricted Data Token — the Easy Ship bulk, listed
  in `OPERACOES_COM_TOKEN_RESTRITO_AMAZON`, a LOCAL literal (the logger may import the
  package as types only); the token MINT is sent with the LWA token, so it says
  `lwa-acesso`. A restricted call is labelled with the LWA credential's ref version.
  NEVER in a line: a token, the client secret, the state, the code, a seller id (a path
  slot is `<sellerId>`), the ref or its fingerprint, an LWA body, a header, a raw query.
- The excerpt fails closed: no excerpt for LWA, for ANY 401/403, for a call without a ref
  version, or for a `segredo` path (RDT, client secret, `/documents`). Otherwise the
  allow-list walk of `redacao.ts` (path → template → table; denied subtrees/keys/prefixes
  win at any depth, any case; the regex layer runs PER LEAF on decoded strings, Amazon-made
  id leaves skip only the check-digit pass — a seller-typed one (SKU, alias, promotion,
  package ref) never does; mask first, cut to 2 KiB second). A non-2xx body keeps
  structure, booleans, `null`, integers below 1e7 and known codes only. Never widen a
  table, a code set or a key rule "to see the error". ⚠️ ONE named exception, outside the
  walk and `log` only: `mensagemErro` = `mensagemDeErroListingAmazon` (`redacao.ts`), the
  top-level `errors[].message` of a 4xx (never 401/403) on the listings item path, masked
  and cut to 256 bytes — a refused listing WRITE (the 2026-12-21 price preview's
  `InvalidInput`) cannot be replayed to learn why. Never add a path to it casually.
- ⚠️ **The observer must never throw.** The package rethrows an observer's error in place
  of the outcome, and at the code exchange the state is already consumed: a throwing
  logger loses the seller's grant. `log.ts` and `redacao.ts` have no `catch` — they are
  total by construction; the totality matrix covers every outcome the five call sites can
  emit. A write client's observer matters most: a throw there would hide whether a write landed.
- Never log `err.message` of an `AmazonError` (it embeds the path, which can carry a seller
  id): log `err.name`, the status and the codes. `estrutura.test.ts` refuses a `.message`
  inside any `.info|warn|error(` call and any non-call writer (`registrarEventoAmazon`,
  `registrarChamadaBloqueadaAmazon`, `registrarValvulaAmazon`), and a `trechoCorpo` campo
  outside `log.ts`. The sweep's returned `erros[].erro` is the class name too.
- A new operation stays keys-only in the log (and refused as a fixture) until its step adds
  its table rows AND regenerates the committed leaf inventory, from the repo root:
  `node .master_plans/amazon/evidence/amazon-doc.mjs folhas --saida
  apps/amazon/lib/amazon/testing/especificacaoFolhas.json` (the cache or
  raw.githubusercontent.com, never the SP-API; `OPERACOES_FOLHAS` lists the operations).
  `redacao.test.ts` demands every inventory leaf be classified exactly once.
- The order import (step 5) writes `evento: 'pedido'` lines (`importarPedido.ts`): one CLOSED
  code per line, the order id and counts — never a buyer datum, a price, a `cancelReason`, a token
  or a tracking number. Its `getOrder` and LWA calls write the ordinary call lines. The reads
  queue's ONE `evento: 'tarefa'` line per dispatch also carries the import's report (`acao`,
  `itens`, the line counts); a `done` import whose `itens` is `divergencia-itens-aprovado` (an
  order BLOCKED for a person) logs WARNING.
- The Easy Ship scheduling (step 15) writes `evento: 'agendamento'` lines (the engine's dry-run
  diff; an entry's WARNING `agendamento-nao-enfileirado` or INFO `ja-enfileirada`; ONE dispatch
  line per task run, `registrarDespachoAgendamentoAmazon`, ERROR for `leitura-falhou` /
  `escrita-falhou` / `sem-permissao`), and the label route ONE line per answer (`rota:
  'etiqueta'`; the switch's refusal is the shared `chamada-bloqueada` line). Step 15's own
  lines never carry the label's pre-signed URL, the Restricted Data Token, a label byte, a
  zip entry name, a tracking, package or slot id, Amazon's text or the caller's uid. Its SP-API CALL lines
  (`evento: 'chamada'`) are the ordinary ones: by step 2b's design their excerpt KEEPS
  Amazon-made package, slot and tracking ids, and denies the URL and the token.
- ⚠️ A SECOND declared departure from the one-logger rule, beside the `int_frete` core's (see
  "int_frete binding"): the shared collection handles' SOFT read (`parseRead`, `packages/data`)
  writes `[data] schema mismatch on <path>` plus the Zod issue list (codes, paths, messages) to
  stderr when a stored document fails its schema — outside `LOGGER_STDOUT_AMAZON` and outside
  `estrutura.test.ts`'s reach. The order import meets it on the shared cliente resolver's
  candidate reads (`findOrCreateCliente`: `clientes/<id>`, a legacy cliente), as well as on the
  reads this app already had (`lerContaAmazon`'s `integracao/<id>`, `escreverAviso`'s
  `avisos/<key>`). Its own pedido, pagamento, link and freight reads are RAW (no handle parse).
  Routing the soft read through an injectable logger is a shared-core change for every channel.

## Fixtures and captures (step 2b)

- **Agents never open a raw capture** (no `cat`, editor or file-reading tool): owner captures
  live outside every checkout and are read only by the sanitizer
  (`pnpm --filter @delfrance/amazon-app sanitizar --entrada <abs> [--dry-run]`); an agent
  reads its output and the fixtures. Capture protocol: `scripts/README.md`.
- Fixtures (`lib/amazon/fixtures/__wire__/`) come ONLY from the sanitizer, never by hand: the
  `fixture` profile of `core/redacao.ts` (the one redactor — never a second one), the keyed id
  faker (`sanitizacao/falsificacao.ts`, fakes are fixpoints) and both layers of
  `fixtures/piiScan.ts`. Any finding refuses the whole run. A label zip/ZPL/PDF is refused by
  its first bytes and never opened. New model examples: `amazon-doc.mjs exemplo` /
  `notif-exemplo` into a folder outside the checkout, then the sanitizer.
- Run `sanitizar --entrada <abs> --verificar <files>…` over every changed doc, fixture and the
  PR body draft before every push that touches docs or fixtures (public repo).
- The sanitizer's closure (`sanitizacao/`, `fixtures/`, `scripts/sanitizar.ts`) stays inside
  zod, `@delfrance/core/{wire,documents}` and `node:{fs,path,url,crypto}`; `estrutura.test.ts`
  pins it. `MINIMO_DE_FIXTURES` in `wireCorpus.test.ts` equals the committed count.

## Environment and write valves (`core/valvulas.ts`)

- Each variable is documented where it is set: the comment block of `apphosting.yaml` (this
  backend), `functions/DEPLOY.md` "Runtime env" (the functions codebase) and the root
  `.env.example`; the read switch, the four valves `AMAZON_MODO_{ESTOQUE,PRECO,NFE,AGENDAMENTO}`,
  their canary lists `AMAZON_CANARIO_*` and the list grammar are `core/valvulas.ts`'s header.
  `apphosting.yaml` lists them as COMMENT rows only — never an `env:` row (a baked `off` could
  override a console flip).
- The editor switch `AMAZON_EDITOR_ANUNCIOS` (this backend only, exactly `on`) sits above the
  read switch: off, the definition routes and the live read read nothing.
- A plain read is blank-guarded (blank = unset) and never trimmed (`AMAZON_TASKS_REGION` aside,
  trimmed by `requireRegion`); a valve or a canary list is NOT: only unset and `''` are empty, and
  nothing is trimmed or folded. Only the exact `on` writes and only the exact `dry-run` diffs; a
  write also needs `AMAZON_CHAMADAS=on` and a canary hit (exactly `*` is the only widening; there
  is no per-conta wildcard). A batch of stock or price is a feed ONLY under `on` + exactly `*`;
  under a list it sends patches for the canary targets alone, and every member still goes through
  `decidirAlvo`.
- Order inside a write flow: `lerValvula` FIRST (its two names read once, a snapshot for the
  run), `registrarValvulaAmazon` second (`evento: 'valvula'`), then `decidirLote` per batch and
  `decidirAlvo` per member. Every TASK reads its pair FIRST on every dispatch, before any read.
  Under `off` the stock, price and scheduling tasks and the feed send (`feed-enviar`) read
  nothing. A feed already submitted still finishes: the core's result, uncertain-wait and
  recovery handlers (`feeds/{resultadoFeed,incertoFeed,recuperarFeed}.ts`) read no write valve,
  so a flip never strands a submitted feed or its lease; never add a valve check there (only a
  provider's own re-send step reads one, e.g. stock's recovery delta). The NF-e task reads on to P6 and raises `envio-nao-ligado` there, and its
  verification never consults the valve (a flip never ends a chain that submitted). An enqueue-only surface never reads a pair (the NF-e re-drive, the
  scheduling entries, the manual stock push, the price routes): no App Hosting code reads the
  stock or price pair or the preview flag (`estrutura.test.ts`). The label route alone reads one
  (the scheduling pair, once per print, after the read switch and before any Firestore read); the
  label fetch IS the bulk, so `off`, `dry-run` and `on` outside the canary never print: where a
  bulk would be needed they answer 503 `AMAZON_ETIQUETA_DESLIGADA`.
- The queue valve `AMAZON_TASKS_DISABLED=1` has NO sweep behind the NF-e, scheduling, jobs or
  stock queues, and each surface's copy closes only its own producers (`functions/DEPLOY.md`,
  `apphosting.yaml`). The price preview flag `AMAZON_PRECO_SO_VALIDACAO` is FUNCTIONS ONLY, set
  with a canary LIST, never `*`.
- W8 (the window, never before it), per flow: `dry-run` → a canary list → `on` → `*`, set ALIKE
  on both surfaces. Check the run-start line, then the dry-run diffs, then clean read-backs. For
  the scheduling pair a mismatch schedules without printable labels, or prints without the
  automatic schedule.

## Rule 7, per write

| Write | Tier | Mechanism |
| --- | --- | --- |
| OAuth state `put` | 0 | full overwrite of `oauthState/current`; a newer attempt supersedes |
| OAuth state redeem | seam | the shared store's own atomic redeem, already inventoried in `packages/data` |
| `selling_partner_id` on the conta | 1 | `update(…, { lastUpdateTime })`, ≤ 3 re-decides (`conflito`); never `merge`/`set` |
| Consent credential | 0 | full `set`; a concurrent park/refresh is defused by identity (ref, `acessoRef`) |
| Access-token persist | 0 | field `update` of exactly `{access_token, expirationDate, acessoRef}` |
| Park | 1 | `update({reconexaoPendente}, { lastUpdateTime })`, ≤ 3 re-decides |
| Avisos | seam | `escreverAviso` / `resolverAviso`; the reconexão row always clocked (µs) |
| Receiver, happy path | — | no write (the enqueue is the whole effect) |
| Receiver failure persist | 0 | the shared core's `create` on the deterministic `push:<NotificationId>`; ALREADY_EXISTS = already durable |
| Poll failure persist (step 4) | 0 | the same core `create` on `poll:<conta>:<orderId>:<µs>`; ALREADY_EXISTS = already durable |
| Poll refusal record (step 4) | 1 | `create`, or `update(…, { lastUpdateTime })` never while a lease is held; never the cursor or the lease |
| Poll lease (step 4) | 1 | `create`, or once EXPIRED `update(…, { lastUpdateTime })`; that update also anchors a cursorless doc (W7) |
| Poll final write (step 4) | 1 | `update(…, { lastUpdateTime: <lease writeTime> })`; on 9/5 re-read ONCE and RE-DERIVE (max cursor, merged `vistos`, our `pendente` only if `===` on its two scalars; no fold) |
| Conta cache | — | per-instance invalidate after the shared authorization writer (the callback, the self-authorization script), by the intake task before a poll's `vendedor-mudou` drop (then a reload), and by the poll before each conta's run; others bounded by TTL + `isFresh` |
| `int_frete/amz-<id>` create (step 20) | 0 (inside the core's class-A reconcile) | `tx.create` at `amz-<id>`. On a miss, the lookup `tx.get`s that id inside the transaction, so a concurrent first reconcile conflicts (ABORTED, retried by the SDK) and re-derives `inalterado`. A stray ALREADY_EXISTS is NOT retried by the SDK: the trigger then rides the Eventarc retry (`retry: true`), and `--apply` stops and is simply re-run (idempotent) |
| `int_frete` mirror patch and deactivate (step 20) | A (the core's) | the shared core's ONE reconcile transaction (inventoried in `packages/data`): every input from its own `tx.get`s, no event clock, never a delete; this app adds no site |
| Pedido create / update (step 5, PR 5-d) | 2 (via 1) | ONE `WriteBatch` (`pedidos/escritaPedido.ts`), decided from one `getAll` of the pedido AND its pagamento: `create`, or `update(…, { lastUpdateTime })` on that pedido snapshot; the watermark (`lastMarketplaceUpdate`, µs) compared on it, a strictly older one dropped on a pedido this importer wrote, the accepted value written by the winner; a lost precondition (9/5/6) writes nothing and re-derives from a fresh read, ≤ 3 attempts, then `AmazonPedidoEmConflitoError` (retry). When the pedido's own patch is empty but a pagamento write rides the batch, the pedido's precondition rides a CARRIER (its stored `lastMarketplaceUpdate`, re-written as read). The commit's clock (the per-pedido aviso clock) is the LATEST `writeTime` of the results: the server answers a content-identical carrier with the document's PREVIOUS update time |
| Pagamento create / update (step 6, PR 6) | 2 (via 1) | in the SAME batch (`pedidos/escritaPagamento.ts`, decided by the pure `pedidos/pagamentoAmazon.ts` from the same snapshot): `create` at the pedido's digest, or `update(…, { lastUpdateTime })` on its own snapshot; the status paired with the pedido estado (`aprovado` ⇔ `pago`, `estornado` ⇔ `estornadoIntegralmente`) and decided TOGETHER with it (`pago` is never written beside a pagamento that stays `estornado`), an operator's status never walked, `estornado` → `aprovado` only on a strictly newer order clock. Whenever the batch writes the pedido and the pagamento EXISTS, the pagamento is proven current too: its own update, or a content-identical CARRIER (one stored field re-written as read, `status_pagamento` first) — every pedido decision reads the pagamento (the CANCELLED predicate, the ladder, `Z`, row 10). ⚠️ Residue: an ABSENT pagamento cannot be guarded without a write, so one created between the read and the commit is not seen by that attempt (the next import re-derives from it) |
| `freteInicial` estado, the `pacotes[]` diary, `codRastreio` (step 7, PR 7) | rides the batch | re-derived per attempt inside the SAME batch as the pedido (`frete/estadoFreteAmazon.ts`'s forward-only verdict, the package fold computed BEFORE the CANCELLED decision); applied on an EQUAL order clock so a package-only change survives a clock that did not move; a live rung after a failure or a terminal only on a STRICTLY newer clock, and NEVER from an estado where the goods are out to one where they are in (any clock; a stored goods-out diary row keeps its `estado` too, and the CANCELLED predicate reads those rows). EXCEPT status-only evidence (PR 5-f: a row whose token is unknown, read through its closed `packageStatus.status`): it lives in the row's verbatim wire fields, which any later-applied read rewrites, an equal-clock stale re-derive included, so a goods-in reading of the same package erases it (the second residual in `frete/estadoFreteAmazon.ts`, pinned in `pedidos/pedidoMapeamento.test.ts`); an empty diff writes nothing; never on a block whose `externalOptionIntegracao` is not `amz` |
| First-seen CANCELLED skip (a no-write decision, step 5) | bounded wait | no precondition guards a write that is not made: while the cancellation is younger than 15 min the import throws the retryable `AmazonCancelamentoRecenteError` (every retry re-fetches and re-reads), so no importer holding an older read can still create a reserving pedido afterwards. A first-seen order with any other reversal signal waits out the same window for the same reason, then is skipped as `reversao-nao-importada`; one reversed long ago (the cutover look-back) is past the window and skipped at once |
| Cliente (step 5) | shared | `findOrCreateCliente` — its own transaction in `packages/data`, already inventoried; only the ref rides the batch, fill-once on each attempt's snapshot, and only when every endereço the pedido stores (the freight delivery one, the fiscal one) is that cliente's |
| Endereço (step 5) | 0 | `ensureEndereco`: `create` at the legacy sha1 id under the cliente the pedido will carry, ALREADY_EXISTS swallowed; run while EITHER ref it fills is empty. It fills two refs, the freight block's `enderecoFreteOuterReference` and the pedido's `enderecoFiscalOuterRef` (the NF-e's `<dest>`), each fill-once on its own field and only when it pairs with that attempt's cliente, inside the batch. So a re-import fills a fiscal ref a pedido lacks; a stored one (an operator's pick) is never replaced |
| Pedido incidentes (step 5) | 0 | `create` at a deterministic id (`amz-prod-<orderItemId>`, `amz-cliente-sem-identidade`, `amz-endereco-fiscal-ausente`, `amz-<code>`), only ALREADY_EXISTS swallowed; after the commit, from the winning attempt |
| Incidente `amz-devolucao` (return codes, daily) | 0 | `create` at the deterministic id, else `arrayUnion` of the missing codes ALONE (no clock moves); ALREADY_EXISTS falls to the `arrayUnion`. No code missing, or no pedido: no write |
| Order-import avisos (step 5) | seam, tier 2 on the Firestore timeline | `escreverAviso` / `resolverAviso` (both drop an EQUAL clock), after the commit and never on `obsoleto`: per-pedido rows clocked by the batch's commit `writeTime` (`importado`) or the winning snapshot's `readTime` (`sem-mudanca`), per-conta rows by the uncached conta read's `readTime`; one `getAll` over the keys first, and a resolve only on a row that EXISTS |
| Link docs, `int_frete`, conta (step 5) | — | read only |
| NF-e trigger, happy path (step 14) | 0 | no document; the ONE enqueue is NAMED after `event.id` (`ALREADY_EXISTS` = already durable) |
| NF-e task, happy path (step 14) | — | no write (a submit, a `processando`, an `aceita` with no stored stamp); the chain enqueues UNNAMED |
| Freight `error` stamp / its clear (step 14) | 1 | `nfe/carimboFreteNfe.ts`: a FRESH raw read, the pure decision, `update({ freteInicial: { ...stored, estado }, ultimaModificacao: max(stored µs, now) }, { lastUpdateTime })` — the nested order clock CARRIED, never `lastMarketplaceUpdate`; 9/5 ⇒ re-read and re-decide, ≤ 3, then `AmazonNfeCarimboEmConflitoError`. The clear only from `error`, applied directly (never through the freight verdict). Between the task's own writes: the queue's concurrency 1 |
| `nfeUploadRejeitado` raise / resolve (step 14) | seam, tier 2 on the Firestore timeline | `escreverAviso` / `resolverAviso`: the task's rows clocked by its P3 pedido `readTime`, the trigger's by T2's; the task's resolve READS first and writes nothing when there is no row; the importer's transition resolve ALWAYS seeds (a resolved tombstone drops a later stale raise) |
| `amazonPedidoPrecisaAtencao` `aceitar-cancelamento` from the NF-e task (step 14) | seam, tier 2 | the existing per-pedido key, clocked by the task's P3 `readTime`; the live read is floored by the stored watermark |
| Incidente `amz-nfe-pedido-cancelado` (step 14) | 0 | `create` at the deterministic id, only ALREADY_EXISTS swallowed (the task and the importer's cancel transition) |
| NF-e re-drive route (step 14) | — | no write: ONE UNNAMED enqueue is the whole effect. A double re-drive is two tasks, and the status-first read does NOT dedupe them inside Amazon's read-after-write lag (≈ 3 min): the second most likely submits again (accepted) — hence the operator rule, one re-drive per pedido, then wait |
| Scheduling entries E1 / E2 (step 15, PR 15-c) | 0 | NAMED per OBSERVATION, never per pedido: E1 after the NF-e dispatch's own task id, E2 after `(pedidoId, the import read's watermarkUs)`; `task-already-exists` = that observation is already durable (one INFO line). A new observation always lands, whatever an earlier task for the order concluded (a name is refused for ≈ 1 h after its task RAN) |
| Scheduling `espera` / `pausa` re-enqueue (step 15) | — | UNNAMED (a tombstone would refuse the next rung), at most one per dispatch, nothing after it; a transient throws for the queue's retry before the last attempt, the last attempt and the deterministic classes end the chain with ONE WARNING |
| Easy Ship bulk (step 15) | provider-idempotent for a SEQUENTIAL resubmit | status-first in the task: the live `getOrder` reads the order already scheduled and sends nothing; `ScheduledPackageAlreadyExists` reads as scheduled; concurrency 1 serialises the automatic schedules; a retry waits the queue's ≥ 60-s backoff and re-reads first. The label route (PR 15-d) sends the bulk for every print, because that call IS the label fetch, at most once per request (a second time only through the engine's forced-refresh-once rule, after a 401/403 Amazon did not process), and its 503 asks for a wait of about a minute, never an immediate retry: a cut bulk may still be running at Amazon. Two concurrent FIRST-time calls (a print racing the task, two prints, a re-click over a cut bulk) are undocumented and unguarded in code |
| `amazonPedidoPrecisaAtencao` `dimensoes-ausentes` / `agendamento-recusado` (step 15) | seam, tier 2 on the Firestore timeline | raised ONLY by the scheduling task, resolved by it on a schedule (only rows that exist), both clocked by its pedido read's `readTime`; the importer resolves them once scheduling has ENDED (its batch `writeTime`, else its snapshot's `readTime`); between the task's own writes: concurrency 1 |
| The importer's cancel SEED of both scheduling motivos (step 15) | seam, tier 2 | the import that moves a pedido into a cancelled sale (or meets that condition on a redelivery) resolves BOTH with a SEEDING clocked resolve (`semearResolucaoDoPedidoAmazon`): an absent row becomes a resolved tombstone, so a task raise racing the cancellation — clocked by its OLDER pedido read — is dropped |
| `amazonPedidoPrecisaAtencao` `aceitar-cancelamento` from the scheduling task (step 15) | seam, tier 2 | the existing per-pedido key, clocked by the task's pedido `readTime`; the live read is floored by the stored watermark |
| Scheduling task, pedido / freight | — | NO write: the schedule's mirror is the order import's (`estrutura.test.ts`: no Firestore write call under `agendamento/`) |
| Label route (step 15) | — | NO pedido, freight, scheduling or aviso write and no enqueue: the operator reads the reason in the answer, the task raises the avisos, the order import mirrors the schedule. A print that schedules therefore leaves a task-raised row open until the next import shows the schedule. The ONE write it can cause is the context's, on a stale LWA token or the forced refresh after a 401/403: the access-token persist above and, best effort, the `amazonSegredoLwaRecusado` resolve, both unchanged; it is the first App Hosting surface to come through the context, and so the first to run the access-token persist (the OAuth callback already resolves that aviso after its own exchange) |
| Feed lease `feedsAmazonEmCurso` (step 12a) | 1 | `feeds/vezFeedFirestore.ts`: `create` on a missing lease, else `update(…, { lastUpdateTime })` on the read the pure decision (`vezFeed.ts`) came from; 9/5/6 ⇒ re-read and re-decide, ≤ 3, then `AmazonVezFeedEmConflitoError`. Every release is holder-checked, and the named `vez` recovery it owes is enqueued BEFORE its write |
| Feed submission (step 12a) | — | the NAMED `feed-incerto` is enqueued, then the lease turns `enviando`, both BEFORE `createFeed`; `createFeed` has no idempotency key and is NEVER repeated after an uncertain answer (cut, 5xx, a 2xx failing its schema): the lease is expired at once and the uncertain path recovers after 12 h. A fluxo's submissions stay ≥ its floor apart (stock 120 s, price 300 s) |
| Feed record `feedsAmazon` create (step 12a) | 0 | `create` at `{contaId}_{feedId}`, only after the lease names that `feedId`; ALREADY_EXISTS = already recorded |
| Feed record status, counts and clock (step 12a) | 1 | `feeds/resultadoFeed.ts`: forward-only, `update(…, { lastUpdateTime })`, re-derived from a fresh read on 9/5, ≤ 3, then `AmazonRegistroFeedEmConflitoError`; every rung advances `rodadas`; `relogioDesfecho` is stored ONCE and reused by every later attempt; the terminal status is the tail's LAST write |
| Jobs-queue enqueues (step 12a) | 0 / unnamed | NAMED, each name a `sha256Hex` digest carrying the conta (the wake-up's, the seller): the notification wake-up, every poll rung (enqueued by its predecessor), the adoption rung, the uncertain wait, every recovery; ALREADY_EXISTS = already durable. UNNAMED: the waits — a 429, the submission floor, a turned-away batch, the uncertain wait's early re-enqueue |
| Receiver feed wake-up (step 12a) | — | no Firestore write: ONE named enqueue per (seller or `-`, feed); a failed one is ONE WARNING, never persisted |
| Stock `patchListingsItem` (step 12) | provider-ordered, idempotent value | an ABSOLUTE quantity computed at dispatch from a fresh read, compared with Amazon's live read first; one conta's patches serialised by the queue's concurrency 1, and a task past its 200-s budget never PATCHes (concurrency bounds dispatches, not executions); a retry after a PATCH that may have landed re-reads and re-sends the current value |
| Provisional `incerto` outcome (step 12) | 2 (via 1) | the write-back below, BEFORE the retry's throw, with the PATCH's own `emMs` and quantity: the retry's plan reads it as a recent send of that quantity, so a lost answer whose PATCH applies late is corrected, never taken for `igual`. ⚠️ Residue: written only once a failure is OBSERVED, so a dispatch that dies after its PATCH left, a write-back lost inside the boundary, or a provisional entry landing after the retry's read leaves no record, and a retry inside the 15-min lag may take `igual` over a late PATCH (the next movement or the daily reconcile corrects it) |
| `envioEstoqueAmazon` on the link docs (step 12) | 2 (via 1) | `estoque/envioEstoqueFirestore.ts`, the stock binding of `listings/envioListingFirestore.ts`: each link doc read with `getAll(…, { fieldMask: ['envioEstoqueAmazon'] })`, `decidirGravacaoEnvioListing` (strictly newer `emMs` wins, equal keeps the stored), `update({ envioEstoqueAmazon }, { lastUpdateTime })`; 9/5 ⇒ only the loser re-read and re-decided, ≤ 3, then ONE WARNING for the call, never a throw. An `emMs` more than 24 h ahead (µs, not ms) is a `RangeError`, nothing read |
| Stock read-back task (step 12) | 0 | NAMED by (conta, Amazon's `submissionId`, SKU), 360 s later: a retried patch task enqueues it once; never chained (a read-back earns none), never for a reconcile's patch |
| Stock-queue enqueues (step 12) | 0 / unnamed | NAMED per observation (`nomeDaTarefaEstoque`: origem, conta, reference, SKU); `ALREADY_EXISTS` = already durable. The tick's tasks and a recovery's unforced ones are named by the OBSERVATION (a re-read window dedupes; a row written again moves its commit time, so a new name), a recovery's FORCED ones by the recovered feed's reference; (PR 12-f) a window batch handed to patches by each SKU's observation, its FORCED ones `catch-up` by the batch's `execucaoId`. UNNAMED: the 429 pause (a name would collide with the running task). ⚠️ The pause carries no counter: a 429 that never ends re-pauses every 60 s until the stock valve is `off`, the read switch is not `on`, or a pause enqueue fails (then the queue's five attempts bound it) |
| Stock conta avisos (step 12) | seam, tier 2 on the Firestore timeline | `sincronizarAvisoContaEstoqueAmazon` (`avisos/avisos.ts`, the five stock motivos only): a raise clocked by its raiser's Firestore read time (the patch task's `INVALID`: the write-back's link-doc read, raised only when that outcome won or is still in conflict; the tick's `estoque-sem-deposito`: its T4 sync-doc read, raised or resolved on the flag's transition, or by a run taking over an unreleased lease, and BEFORE the flag's write; PR 12-f: the reconcile's by its `relogioInicio`, the feed write-back's by its last link-doc read (else the record's `relogioDesfecho`), a refused automatic request's by the request read); a resolve SEEDS a resolved row when none exists, so an older raise arriving later is dropped |
| Stock sync doc lease (step 12) | 1 | `estoque/sincronizacaoEstoque.ts`: `create`, or once the stored `vez` EXPIRED `update({ vez }, { lastUpdateTime })`, its expiry 270 s after the TICK's start; ALREADY_EXISTS / FAILED_PRECONDITION ⇒ another tick holds it, nothing more written |
| Stock sync doc final write (step 12) | 1 | `update(…, { lastUpdateTime: <the lease's writeTime> })`: the lease released, `ultimoTickMs`, `semDeposito`, `falhasSeguidas` and `cursorMs` (advance-only, moved only past a window whose every SKU the payload can carry was enqueued or that had none, or that was durably handed off; RESET to now only after the reconcile request of a depósito change or of a cursor no window can be planned from) with `depositoDoCursor`; on 9/5 re-read ONCE: another tick's lease ⇒ nothing written; still ours ⇒ RE-DERIVED from the re-read and retried once |
| Stock reconcile run (step 12) | 1 | `estoque/reconciliacaoEstoque.ts`'s ONE write helper: claimed by `create`, or `update(…, { lastUpdateTime })` over an ended run or one 2 h without progress; each page's state update tier 1 on its step-0 read, the run check (`execucaoId` + `proximaPagina`) re-derived from a fresh read on 9/5/6, ≤ 3, then `ReconciliacaoEstoqueEmConflitoError`; a live run 15+ min without progress gets its next page RE-KICKED (the tick and every Start). Nobody else writes it |
| Stock reconcile request (step 12) | 1 | the same helper on `pedidoReconciliacaoEstoqueAmazon/{contaId}`: `pendente` and the automatic guard live HERE, so a request never breaks a page's precondition; cleared by the claim, read by the close |
| Reconcile enqueues (step 12) | 0 / unnamed | NAMED: page `n` by (conta, run, `n`), its re-kick by the stall's stamp, each block `feed-enviar` by (conta, run, `k`) — `nomeEnvioFeed` of its own `execucaoIdDoLoteBlocosFeed(conta, run, k)`, so a decide run again after a lost `enviando` meets every batch it enqueued —, the drift's patch tasks `reconciliacao` by the run; UNNAMED: a page's 429 re-enqueue, after a progress stamp on the run so the re-kick never doubles a throttled page (step 0 drops a stale copy, but each copy would re-read a whole page) |
| Drift blocks (step 12) | the page's overwrite | `set` at `{execucaoId}-{n}` BEFORE the page's state update; read by id (a block batch: its range, `execucaoIdRun` + `parteInicial` + `partes` from the payload), never queried; TTL 7 days |
| Stranded feed start (step 12) | 1 | the tick's T4b, through `consumirPendenteVezFeed`: the named `vez` recovery FIRST, then `pendenteDesdeMs` cleared on the lease's own read |
| Daily feed backstop (step 12) | 0 | a missing record through the send's ONE create (ALREADY_EXISTS = recorded); the adoption rung NAMED per (conta, feed, São Paulo date) |
| Price write-ahead and outcome `envioPrecoAmazon` (step 13) | 2 (via 1) | the shared write-back above bound to the price field (`CAMPO_DO_ENVIO_PRECO_AMAZON`), with two price-only parameters: a check REFINES its own send's entry (same `emMs`, `via`, `submissionId`), and a stored `emMs` more than 5 min ahead is set aside (ONE WARNING). The `incerto` write-ahead precedes every PATCH; the answer's `emMs` = max(getter clock, write-ahead + 1) |
| Price run doc, parts and enqueues (step 13) | 1; the page's overwrite; 0 / unnamed | the run's ONE write (`preco/execucaoPrecoFirestore.ts`): `create`, or `update(…, { lastUpdateTime })` on the read it decided from, ≤ 3 attempts, each re-checking run, page and phase; the claim and the cancel (the run routes'), each page update, Decide's plan and `concluida` and the `falhou`/`truncada` close go through it, never a `set`. A part: `set` by id BEFORE its page's update (both writers: `ESCRITORES_EM_PRECO`). NAMED: a page by (conta, run, page), the re-kick by the stall, Decide's tasks by (origem, conta, run, SKU), its batches (PR 13-f) by (conta, run, `k`) after their ledger, each `desfecho` written ONCE, current run only; UNNAMED: the 429 pause |
| Price-task enqueues and avisos (step 13) | 0 / unnamed; seam | NAMED by (origem, conta, reference, SKU), the check by Amazon's `submissionId`; UNNAMED the 429 pause and the wait behind a price feed. The conta avisos through `sincronizarAvisoContaListingsAmazon` (the price set), clocked by the raiser's Firestore read |
| Manual stock and price pushes (PRs 12-g, 13-g) | 0 | NO Firestore write: ONE NAMED task per SKU (a patch task, a `preco-sku`; `origem: 'manual'`, named by the request's own reference and the SKU), so a retried batch of the same request dedupes; a re-send is a new reference, so new names, and the duplicates are harmless (each task recomputes the current value) |
| Anchor add (step 9b) | 0 | the core's `adicionarConta` (`arrayUnion`) on the holder, then a child's root; a holder with no document ⇒ nothing written |
| Anchor remove (step 9b) | 1 | the core's ONE guarded transaction; its closure reads the anchor, then the conta's `tipo`, then the partition (a root: its family, ≤ 50 children, more ⇒ keep) |
| Link create (step 9, PR 9-a) | 0; 3 across produtos | the link routes' ONE `create`, at `produtos/<unit>/prodAmazon/<id>`, the id the sha256 hex of the conta id and the exact SKU (`idVinculoAmazon`); only ALREADY_EXISTS answers `existente`. Two produtos linked to one SKU at once: both creates land, and the shared lookup reads two donos ⇒ `vinculo-ambiguo` (stock and price refuse, the aviso is raised, the next click answers 409). Its stock task is a named stock-queue enqueue above (`origem: 'manual'`, a fresh reference); a failed re-import enqueue is the poll failure persist above |
| Link `asin` repair (`scripts/vinculos-reparar-asin.ts`) | 1 | `reparos/reparoAsinFirestore.ts`, by a person: a FRESH masked read, then `update({ asin }, { lastUpdateTime })` only while the doc holds the planned SKU and old ASIN; 9/5 ⇒ `conflito`, never retried (a re-run re-plans) |
| Dead-link delete (`scripts/vinculos-apagar-sem-listing.ts`) | 1 | `reparos/vinculosSemListingFirestore.ts`, by a person: a FRESH whole read, the copy on disk, then `delete({ lastUpdateTime })` only while the doc is the planned link and this ERP never used it; 9/5 ⇒ `conflito`, never retried |
| The live read (step 11) | — | writes nothing of its own. The context may persist a refreshed token and resolve `amazonSegredoLwaRecusado`, as on the label route |
| Stored schema `definicoesAmazon` (step 10) | 0 (`set`); 1 (confirm) | a full `set` of a schema just downloaded, every field from ONE request and stamped with the clock BEFORE its definition read, so the last of two racing writes wins, at worst one version old and never marked newer. The confirm (stamp, version, label; the content and checksum only when the groups changed) is `update(…, { lastUpdateTime })` on the read whose checksum it compared; 9/5 writes nothing, the answer still served (`naoGuardada`) |

This app adds **ONE** multi-document atomic-write site: the order import's batch
(`pedidos/escritaPedido.ts`), each write under its own precondition. It opens **no** transaction
(`estrutura.test.ts` pins both: one `.batch(` module, and the transaction call named nowhere).

See `.master_plans/amazon/amazon-marketplace-integration.md` (master plan, tracker #1923).
