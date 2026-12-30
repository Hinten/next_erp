# Catalog MCP and review console

The existing `storage` Functions codebase exports two Gen2 HTTPS functions.
`erpMcp` serves Streamable HTTP and the OAuth endpoints. `erpMcpConsole`
is a separate Firebase callable for signed-in ERP users. Both start disabled.
The Mercado Livre and Shopee backends each supply a read-only preflight endpoint.
The Mercado Livre one retains its existing chart sync and UPtin migration journals.
This adds no App Hosting backend.

## Human rollout

1. In staging, create a dedicated Functions service account. Grant only the
   runtime permissions needed to read Firebase users, use Firestore transactions on
   the named `default` database, and write approved images to the existing
   bucket. Restrict who can deploy as or impersonate this identity. It needs
   no marketplace credentials. Use separate identities and clients in production.
2. Review the indexes and `expiraEm` policies in `firestore.indexes.json`.
   A human must deploy them and verify they are active before enabling writes.
   No catalog backfill is required. The new paths have no client allow rules.
   Client access is covered by `superuser.rules.test.ts`.
   Videos and attachments are staged as private objects under
   `mcp-staging/<uid>/` in the default bucket. No `storage.rules` match covers
   that prefix, so clients are denied. A human adds a lifecycle rule that
   deletes them after seven days (the upload record expires at the same time):

   ```powershell
   '{"lifecycle":{"rule":[{"action":{"type":"Delete"},"condition":{"age":7,"matchesPrefix":["mcp-staging/"]}}]}}' | Out-File -Encoding ascii lifecycle.json
   gcloud storage buckets update gs://<bucket> --lifecycle-file=lifecycle.json --account=<operator> --project=<project>
   ```

   ⚠️ `--lifecycle-file` replaces the bucket's whole lifecycle configuration.
   Read the current one first (`gcloud storage buckets describe gs://<bucket>
--format="default(lifecycle_config)"`) and merge it in.

3. Set the configuration below for the existing deployments, following
   [the Functions guide](./DEPLOY.md). Deploy the functions with the switch off
   first to learn the public HTTPS origin of the Gen2 service. Use an origin
   rooted at the service, with no path prefix. That makes OAuth discovery
   and the `/mcp` resource share the same origin.
4. Enable staging. Verify metadata at `/.well-known/oauth-authorization-server`
   and `/.well-known/oauth-protected-resource/mcp`, then run the checklist
   below on test data. Only after review should an operator enable production.
   Before that, check who is a superuser there: see "Who has access".

| Setting                       | Location                                | Value                                                                                                                                                                 |
| ----------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ERP_MCP_ML_SERVICE_ACCOUNT`  | Functions build, ML and Shopee runtimes | Dedicated runtime service account email, the same one everywhere. Rebuild when changing it.                                                                           |
| `ERP_MCP_ML_URL`              | Functions and ML runtime                | Exact HTTPS URL of the ML backend ending in `/api/internal/mcp/preflight`. Also the Google ID token audience.                                                         |
| `ERP_MCP_SHOPEE_URL`          | Functions and Shopee runtime, optional  | The same for the Shopee backend. Unset, the Shopee reads and proposals that need the marketplace answer "A consulta à Shopee está desativada."; nothing else changes. |
| `ERP_MCP_ENABLED`             | Functions, ML and Shopee runtimes       | `1` to enable. All other values deny access.                                                                                                                          |
| `ERP_MCP_ISSUER`              | Functions runtime                       | Root HTTPS origin of `erpMcp`.                                                                                                                                        |
| `ERP_MCP_WEB_ORIGIN`          | Functions runtime                       | Root HTTPS origin of the authenticated ERP web app. Also include it in `ALLOWED_ADMIN_ORIGINS`.                                                                       |
| `ERP_MCP_CLIENTS`             | Functions runtime                       | JSON array of registered public client IDs and exact redirect URIs.                                                                                                   |
| `ERP_MCP_FILE_HOSTS`          | Functions runtime, optional             | Comma-separated exact HTTPS download hosts under `.oaiusercontent.com`. Empty disables URL downloads.                                                                 |
| `NEXT_PUBLIC_ERP_MCP_ENABLED` | Web build                               | `1` shows controls. The offline E2E build also shows them. Authorization is always server-side.                                                                       |

⚠️ **Rollout order for a new proposal status.** The web console parses the
proposal list with a strict status enum. Roll out the web app before the Functions
codebase whenever the Functions side adds a status (for example `withdrawn`),
or a single row in the new status makes the whole review list fail to load.

## Who has access

Every active superuser, and nobody else. No setting names a person. The user needs
the **Super user** option on their profile, an active account that is not an external
contact, and a login that already carries the full superuser mask. After the option is
turned on, the user signs out and in again.

- Each superuser can connect an agent and approve that agent's proposals. Proposals,
  sessions and photos stay private to the user whose agent created them.
- The "Contexto MCP" notes are shared: there is one set per product, integration or
  the whole ERP, not one per user. Any superuser can change the manual part. An agent
  saves the automatic part without an approval, and every superuser's agent reads it.
- The switch in Configurações → Inteligência artificial stops the MCP for everyone.
- Removing the option or deactivating the user blocks the next tool, approval or send.
  Each one reads the profile again in its own transaction.
- Two reads may use an answer up to 60 seconds old: opening a request, and the
  read-only Mercado Livre or Shopee lookup. Refusals are never cached, so new access works at once.
- Sending a size chart or starting an UPtin migration still needs a login from the last
  10 minutes.

Register only callbacks you control. A local public client with a fixed
loopback port can use this value for `ERP_MCP_CLIENTS`.

```json
[{ "clientId": "next-erp-local", "redirectUri": "http://127.0.0.1:54321/callback" }]
```

## Connect Codex

Use a pre-registered public client. The default Codex callback can use a
different port for each login. This deployment checks the exact registered
URI, so configure the callback URL **and** listener port before registration.
For the example above, place these top-level settings before any table in
`~/.codex/config.toml`. They apply to other OAuth servers too. Codex also
supports per-server overrides for existing configurations. See
[Codex MCP registration and callbacks](https://developers.openai.com/codex/mcp/).

```toml
mcp_oauth_callback_url = "http://127.0.0.1:54321/callback"
mcp_oauth_callback_port = 54321
```

Replace the example origin with the deployed issuer, keeping `/mcp` in
both flags. Check that the callback printed during registration matches
the configured URI exactly. Codex can initiate login during registration.
Review the requested scopes before authorizing. Use the explicit login
command for read access. The
[Codex CLI reference](https://developers.openai.com/codex/cli/reference/)
describes the registration and scope flags.

```sh
codex mcp add next-erp --url https://mcp.example.com/mcp --oauth-client-id next-erp-local --oauth-resource https://mcp.example.com/mcp
codex mcp login next-erp --scopes catalog.read
```

To register products, log in with the writing scopes instead. A session keeps the
scopes it was granted: log in again after adding one.

```sh
codex mcp login next-erp --scopes catalog.read,catalog.propose,photos.stage,context.write,offline_access
```

For other clients, use authorization code with PKCE S256, a new random
state and the exact resource URL. Submit the same redirect URI and resource
at token exchange. Configure public client authentication (`none`). Browser
callbacks also support exact HTTPS URLs on `chatgpt.com`. Discovery advertises
issuer identification. The callback's `iss` must match the discovery issuer,
including its trailing slash. Removing a callback invalidates pending requests
and sessions for that client and callback when the updated configuration is active.

Request `catalog.read` first. Add `catalog.propose` to draft changes,
`photos.stage` for private images, `context.write` for automatic summaries,
and `offline_access` for rotating refresh tokens. The operator checks the
client and permissions on the ERP consent page. Code lifetime is one minute,
access lifetime is at most ten minutes, and offline grants last up to seven
days. Refresh replay revokes the grant. Send a single JSON-RPC message per
HTTP POST. The server limits usage to 120 units
per UID per minute, with larger requests costing ten. `listar_mais_vendidos`
costs one unit plus five for each started 90 days it has to scan. Keep access tokens
and download URLs out of logs.

## Sending files from the agent

Codex and Claude cannot hand a local file to an MCP tool, and base64 through
the model only fits tiny images. `preparar_envios` (scope `photos.stage`)
returns one ticket per file, up to 30, and a `curl` command for
`POST /upload` on the `erpMcp` origin:

```sh
curl --fail-with-body -sS -X POST "https://mcp.example.com/upload" -H "Authorization: Bearer TICKET" -H "Content-Type: application/octet-stream" --data-binary "@foto.jpg"
```

- A ticket lives ten minutes and takes one file. Only its digest is stored, in
  `mcpCredentials` with `expiraEm`, so there is no new collection, index or rule.
- Each upload re-reads the ticket, its session, the MCP switch and the operator's
  permissions in the transaction that stages the file. Revoking the session or
  flipping the switch kills its open tickets.
- Repeating the command with the same file returns the same `uploadId`. The same
  ticket with another file is refused.
- The content checks, limits and private staging are the ones of `enviar_foto`
  and `enviar_arquivo`. A photo costs three units, a video or attachment ten.
- Codex must be logged in with `photos.stage`, and its sandbox must allow
  network access to the issuer. Without network, the operator sends the photos
  at `/produtos/revisoes?upload=1` (up to 20 at a time) and pastes the codes.

## Best sellers

`listar_mais_vendidos` ranks products by units sold in a period of at most 731
days. It is read-only and creates no proposal. The query, the fiscal calendar
and the kit rules are the shared ones of `packages/schemas/src/relatorios`, so
the totals match the ERP's `/relatorios/mais-vendidos` for outgoing `pago` and
`finalizado` orders. It returns no revenue, order or customer data.

- `opcoes_catalogo` lists the account IDs (`contas`, needs integration read
  access) and category IDs (`categorias`, needs category read access).
- The scan runs outside any transaction, between two authorization checks. Each
  instance keeps a ranking (IDs and quantities only) for 15 minutes. After 100
  seconds the tool answers with a request for a shorter period; the function
  itself stops at 120.
- The period cannot end after today (São Paulo date): days still to come would
  be compared with complete days of last year.
- It needs no new index. Both shapes are declared in `firestore.indexes.json`.
  Before the first deploy, prove on staging that they are used and note the time
  and read units, for 30 and for 731 days, with and without `--account`:

  ```sh
  pnpm exec tsx apps/web/scripts/check-top-products-indexes.mjs --project <STAGING_PROJECT> --start-us <START> --end-exclusive-us <END> --account <INTEGRATION_ID>
  ```

  Expect `"status": "pass"`. If two years take more than about 60 seconds, lower
  `MAX_DIAS` in `src/mcp/salesRanking.ts` before enabling: the function stops at
  120 seconds.

## One proposal for every change to a product

`propor_edicao_produto` (`src/mcp/catalogEdit.ts`) carries any number of changes to
one existing product: its fields, its variations, new combinations, the kit recipes,
the size chart, photos, videos, attachments and price increases. The operator opens
one review and approves once.

- It runs the tools that make each change alone, in the order of `MCP_EDICAO_AREAS`
  (`@delfrance/schemas`). Each part reads the product as the earlier parts leave it
  (`ToolContext.projecao`), so a price is calculated with the kit cost saved with it.
- Everything is read before anything is written, and all writes go in the approval's
  one transaction. A refused part refuses the call and names the part. A blocked part
  blocks the whole proposal until the operator takes it out on the review screen.
- A variation created in the same proposal has no id yet, so `kit.variacoes` names it by
  its options (`opcoes`). A simple product can become a kit with sizes in one approval.
- Files are copied before the transaction, under the same lock as `organizar_fotos`.
- One proposal takes up to 60 new photos (`PHOTOS_PER_CALL` in `src/mcp/photos.ts`), the
  same in `organizar_fotos`, `propor_produto` and a merge. Before raising it, check what
  bounds it: the approval copies the photos (four at a time) inside the function's 120
  seconds, the review screen spends one of the 120 calls per minute on each thumbnail,
  and the stored proposal has 400 kB for about 1 kB per photo, before and after.
- The permissions are those of the parts sent (`Tool.inputPermissions`).
- Removing a video or an attachment needs its own confirmation, because the file is
  deleted. A removed photo is kept in the product's reference photos.

### Merging proposals that already exist

`juntar_propostas` (`src/mcp/merge.ts`, `juntar` in `review.ts`) turns 2 to 10
undecided proposals for one product into one `propor_edicao_produto` proposal. The
server reads the stored inputs, so the agent does not send the data again.

- Different fields merge on their own. Two values for one field, or a field whose
  stored value is no longer the one the proposal was made from, is a conflict:
  nothing is written and the answer lists each one with its options. The agent
  repeats the call with the value in `ajustes` or the field in `descartar`.
- A kit, a size chart, new combinations, photos, videos and attachments are one
  choice each. Photos use positions, so a changed gallery is always a conflict.
- The review shows the originals, the operator's comments on them and each decision
  of the agent. Warnings and confirmations are calculated again on the result.
- The originals become `withdrawn` (`replacedBy`) in the transaction that creates the
  new proposal. If one of them was approved or edited first, nothing is created.
- Not mergeable: a new product, creating or editing a size chart, size-chart photos,
  anything sent to Mercado Livre, and a price proposal for several products.
- Filing a second proposal for a product answers with
  `propostasPendentesMesmoProduto`, which tells the agent to merge.

⚠️ **Rollout order.** The web app must know this tool before the Functions codebase
creates its proposals. Rolling the Functions back to a version that lists only the
tools it knows hides these proposals but keeps them stored.

## Creating a Mercado Livre listing

`propor_anuncio` with `novo: true` needs a final Mercado Livre category.
`buscar_categorias_ml` (`src/mcp/mlCategories.ts`) finds one and reads what it asks for.
The guide the agent reads (`guia_cadastro`) explains the whole path, from choosing the
account to one proposal.

- With `termo` it returns up to eight suggestions with their full path. Several
  categories share a name, so the path tells them apart. With `categoria` it opens one
  level of the tree or, for a final category, returns its attributes. With neither, it
  lists the top categories. It needs no product, so the agent can use it while a new
  product still waits for approval.
- It needs `catalog.read` and the product and integration read permissions. The query
  goes through the same internal route as the other listing reads. The Mercado Livre
  tokens stay in that backend.
- A search costs at most ten Mercado Livre calls: the account check, the search and one
  read per suggestion. The other forms cost two or three. The ML backend keeps category
  data for 15 minutes per instance, so repeating a query costs only the account check.
- `auditar_anuncios` returns categories in the same compact form. Lists of fixed options
  are complete. Suggestions for a free-text attribute stop at 50, with `totalOpcoes`: the
  ERP matches typed text with the whole list when it saves.
- `preenchidosPeloErp` names the attributes that come from the product (color, size,
  GTIN, SKU, weight, package, brand, size chart) and where to edit each one.
  `propor_anuncio` refuses them, and one refusal lists every wrong attribute.

⚠️ **Rollout order.** Deploy the ML backend before the Functions codebase. An older
backend refuses the new query, so only `buscar_categorias_ml` fails until it is live.
An older Functions version works with the newer backend.

⚠️ Do not reword the `pendencias` of a listing proposal. They are stored in the preview,
and approval compares it, so a new text turns every open proposal into a conflict.

## Shopee listings

`propor_anuncio_shopee` creates a draft (`novo: true`), or edits a draft or a published
listing (`linkDocId`). It accepts the title, the description, the category, the brand and
the attributes. Price, stock, photos, status, shipping channels, publishing and discarding
are not available to the agent, and native kits are refused.

- **Approving saves to the ERP only.** The operator then uses «Publicar» (a draft) or
  «Republicar» (a published listing) on the Shopee tab of the product. A published listing
  carries the unsent-edit mark until then.
- The write follows the rules of the ERP's own Shopee editor
  (`packages/schemas/src/produto/collection/shopeeEdicaoRascunho.ts`): a listing being
  published right now is refused, and an edit made after the preview turns the review into
  a conflict.
- Changing the category deletes the stored attributes, so the proposal must carry the
  attributes of the new category. Otherwise attributes merge by `attribute_id`, and an
  empty `values` list removes one. A refusal lists every wrong attribute.
- The brand must be on the account's list (`buscar_marcas_shopee`), or `0` for "Sem marca".
- `consultar_anuncios_shopee` and `buscar_marcas_shopee` read the ERP only.
  `auditar_anuncios_shopee`, `buscar_categorias_shopee` and every proposal ask the Shopee
  backend. No route there changes a listing.
- Whatever still blocks publishing appears as `pendencias` and does not block the save.

⚠️ **Rollout order.** Shopee backend with its variables, then the web app, then the
Functions codebase with `ERP_MCP_SHOPEE_URL`. The Functions runtime account needs no
Shopee credentials. To roll back, unset `ERP_MCP_SHOPEE_URL` and redeploy the functions.

⚠️ As for Mercado Livre, do not reword the `pendencias`, warnings or confirmations while
proposals are open: approval compares them.

## Migrating a legacy Mercado Livre listing

Use a single parent product and a single legacy listing per proposal.
Use `consultar_anuncios` to identify the local `linkDocId`. An online
`auditar_anuncios` checks eligibility against the connected seller.
An offline audit only identifies legacy listings.

1. Call `avaliar_migracao_uptin` with `integracaoId`, `produtoId` and
   `linkDocId`. Inspect the seller, original MLB item, status and mapping
   from each ML variation to an ERP child and SKU. Resolve blockers in the ERP.
2. Call `preparar_migracao_uptin` with the same fields, a `motivo` and a
   stable UUID `requestId`. The tool requires `catalog.propose` and product
   and integration read and write permissions. It creates an isolated review.
3. At `/produtos/revisoes`, verify the exact account and mapping.
   **Mercado Livre closes the original listing and creates one listing per
   variation.** Select **Aprovar e migrar para UPtin** and separately confirm
   the start within ten minutes using a recent ERP login. The backend
   rechecks the listing and consumes the approved revision once. A changed
   seller, listing or mapping requires a fresh review.
4. Call `consultar_migracao_uptin` with the proposal `id` to read progress,
   blockers and confirmed replacement MLB IDs, even after the original link
   disappears. Both read tools require `catalog.read` and product and
   integration read permissions. The MCP has no execution or reconciliation
   command. The existing notification and delayed verification handlers
   reconcile remote results. A lost response or HTTP 202 leaves the request
   unconfirmed. Check the original receipt in the review center without
   resubmitting. Only a completed receipt for this attempt with a distinct
   replacement for every reviewed variation counts as applied.

Deploy the compatible ML backend before enabling the updated Functions
and web controls. Completion receipts gain an optional `destinos` field.
Existing operations need no backfill. During rollback keep processing the
existing migration queue and preserve the receipts.

## Staging checklist

- Search a known SKU, GTIN, product ID and marketplace ID. Name lookup uses
  a case-sensitive prefix. Call `ler_contexto` with the actual product and
  integration IDs. Read notes as evidence. Resolve disagreements with the
  operator. Only confirmed durable facts belong in the 1,000 characters
  shared between manual and automatic text at each level. History retains
  20 prior versions in the editor.
- Retry `propor_produto` with the same UUID `requestId`. Check the isolated
  proposal at `/produtos/revisoes`. Reject it and verify no live product
  exists. For another proposal, approve once from an ERP session older than
  ten minutes and verify the parent and members: approval never asks for the
  password. Authorizing an agent, switching the MCP on or off and confirming
  a send to Mercado Livre still do. A conflicting edit needs a fresh review.
  Validate costs and sellable components for kits, and that the new kit stores
  no weight or box: its preview shows the values computed from the components.
- File a `propor_produto` with something missing, then the corrected one with
  the same SKU and a new `requestId`. The second response lists the first under
  `propostasPendentesMesmoSku`. `consultar_proposta` returns the original
  `input`. File the correction once more with `substitui` (`id` and `revision` of
  the pending one): the old proposal is withdrawn in the same transaction, and a
  stale revision or an approved proposal creates nothing. To give up without a
  new proposal, use `retirar_proposta` at the current revision:
  `/produtos/revisoes` shows it as **Retirada pelo agente** with the reason and
  no actions. A stale revision, an approved or applied proposal, and a
  `catalog.read`-only session are refused. Before approval, any follow-up on
  the new product (`propor_alteracao_produto`, `organizar_fotos`,
  `propor_vinculo_tabela`) says the product exists only after approval. The
  agent must never use a browser on the ERP screens.
- Send one `propor_produto` with several mistakes (a wrong category, a wrong
  option, an expired photo): the refusal lists all of them. A valid but thin one
  answers with `faltando`, which is advice for the agent and is not stored.
- Ask for a kit sold in P, M and G from components that have those sizes. The
  agent must send `variacoes`, and the Kit tab of the review must show the parent
  plus one recipe per variation. Send one variation's own recipe in
  `detalhesVariacoes[].componentes`: it is kept, and when it differs from the
  ERP's suggestion the review shows a notice, never a refusal. Approve it and
  check that each variation holds its recipe. With an initial price list, a
  variation that costs more than the parent is named in a warning with both
  costs, because the family starts at one price.
- Propose a kit without `variacoes` from one size of a component: it is refused.
  With `kitTamanhoFixo: true` it is accepted, with a warning for the operator.
  With `variacoes` but one exact size in every variation's recipe, suggested or sent
  by the agent, the review warns that the kit repeats that size (`propor_kit` too).
- Propose a product without weight and package measures. The preview must show
  the ERP defaults (1 kg gross, 0.9 kg net, 5 × 10 × 10 cm), the warning
  `Valores padrão do ERP, não medidos` and the mark on each field, and
  `faltando` must still ask for the real ones. Clear one in the editor and
  regenerate: it stays empty.
- Propose a product without `sku`. The preview must show the generated SKU
  (at most 9 digits) and the warning `SKU gerado pelo ERP`. Approve it and
  check that the product holds exactly that SKU.
- Call `guia_cadastro` and check that the agent follows the flow. Read a
  product with `obter_produto` and confirm it lists `fotos`, `videos` and
  `anexos` by index. With only `catalog.read`, `ver_foto_produto` must show
  each catalog photo (derivative first, then the original) and refuse an
  index the product does not have.
- Ask the agent to upload several local photos with `preparar_envios` and
  `curl`. Check that a used ticket refuses another file and that revoking the
  session refuses the remaining tickets.
- Upload supplier images at `/produtos/revisoes?upload=1` or via
  `enviar_foto`. Share the returned upload ID with the assistant.
  `obter_foto` returns an owner-checked JPEG preview. Original inputs are
  limited to 5 MiB and 32 MP. Private normalized images expire after seven
  days, including every chunk. Store only reviewed catalog photos through
  `organizar_fotos`. Existing file cleanup handles unreferenced anchors.
- Replace a product photo: get the full-size file with `baixar_foto_original`,
  upload the edited one with `preparar_envios`, then file one `organizar_fotos`
  with `remover`, `uploadIds` and `order`. The review shows the old photo under
  "Vão para as referências". After approval it is in
  `produtos/<id>/fotosReferencia` and `listar_fotos_referencia` lists it.
  `restaurar` puts it back and keeps the reference. The agent has no way to
  delete a product photo; a photo still in another gallery of the product is
  not archived. Size-chart photos have no references: removing one deletes it
  and shows in red. ⚠️ The link of `baixar_foto_original` is the file's
  permanent download URL and does not expire. ⚠️ Deploy `reconcileArquivoOrphans`
  with the reference check before or together with these tools: an older sweep
  deletes archived files.
- Send an MP4 or MOV (up to 30 MiB) and a PDF (up to 25 MiB) with
  `enviar_arquivo`, then attach them with `organizar_midia`. A wrong type is
  refused by content, not by its declared MIME. Nothing reaches
  `produtos/<id>/videos|anexos` before approval. After approval, tick the
  channels for each video on the Vídeos tab: the MCP cannot measure format or
  duration and leaves both channel flags off. Base64 is bounded by the 8 MiB
  request, so larger files must come through `preparar_envios` or the ChatGPT
  `file` parameter. The review says in words which file enters, leaves and
  stays, and that a file that leaves is deleted for good. Open both files from
  the review before approving: the staged one comes from the console action
  `arquivo` (`{ uploadId, parte }`, 8 MiB parts, owner-checked, not an MCP
  tool). Deploy the functions before or together with the web app, or opening a
  staged file fails. After approval, the Anexos tab shows the name the file was
  sent with.
- For a new product, stage two photos, a PDF and an MP4 first, then file ONE
  `propor_produto` with `variacoes`, `detalhesVariacoes` (SKU, GTIN, name and
  supplier code of each combination), `fotos` (one tied to an option through
  `variacao`), `videos` and `anexos`. The Variações tab of the review shows the
  groups and options selected on the parent and each variation's data. The review shows the private thumbnails
  in the proposed order and lists the video and attachment by name. Nothing
  reaches `produtos/<id>/…` before approval. Approve once: the product is
  created with the gallery on the parent, the option's photo carries its
  `variantePath`, and the Vídeos and Anexos tabs list the files. A photo for
  an option outside `variacoes`, another user's upload, an expired one, or a
  video sent in `fotos` is refused at proposal time. An approval refused
  before the copy (for example a SKU taken meanwhile) copies nothing. If the
  copy itself is interrupted, retry after three minutes: files already copied
  are skipped, and copied files of a product that was never created are
  removed by the unreferenced arquivo sweep after its grace window.
- File one `propor_edicao_produto` for a test product with a new name, a photo, the
  size chart and a price. Check that "O que muda" lists the four parts, take one out,
  confirm the new preview and approve once. All the remaining parts must be saved.
- File separate proposals for one test product (name, chart, photos, price). From the
  second one, the answer lists the others under `propostasPendentesMesmoProduto`. File
  a second name too, then ask the agent to merge: the first call must answer
  `criada: false` with the name conflict, and the second must create one proposal.
  The review shows "Propostas juntadas" and the decision, the originals show
  **Retirada pelo agente**, and one approval applies everything.
- Edit a family's variations with `propor_alteracao_variacoes`: rename one,
  change a SKU to one already in use (refused), and reorder with the full list
  of variation IDs. A product without variations is edited on the parent.
- Toggle `publicado` and `propagatePriceToChildren` through
  `propor_alteracao_produto`. Each requires its own confirmation. Edit one
  Google Merchant field and check the others are kept.
- Search ERP charts first. Searching and reading them needs no account: omit
  `integracaoId` and `buscar_tabelas_medidas` and `obter_tabela_medidas` return
  the stored guides of every account, each with its own `integracaoId`. These
  calls need only the product read permission. Naming an account also requires
  the integration read permission. Seller charts (`origem: ml`, `chartId`) and
  domain specifications query Mercado Livre and require `integracaoId`. Use explicit row-to-variation identities
  when importing. Review source measurements beside the photo. Leave unclear
  cells pending. Never infer a value to resolve a duplicate. Use the existing
  `/medidas` editor for assisted extraction and manual corrections.
- Approve the local draft, then separately prepare and approve one chart
  upload. Check the seller, affected products, units and computed sizes.
  Remote listings outside the ERP can also share a chart. Prefer copying
  when uncertain. For a lost response, check the original operation UUID and
  the receipt in `/medidas`. Never start a second creation to investigate.
  Resolve validation errors, then verify the family again before linking.
  Reconcile an already successful upload by its ID if a later link fails.
  Publication remains a separate operator decision.
- Propose a new product with size variations and `tabelaMedidas`
  (`tabMediId`, optional `integracaoId` and `chartIndex`). The review shows the
  row of each variation. Without `integracaoId`, the guides of every account
  are checked and shown under their account, and a warning says that Mercado
  Livre was not consulted. The proposal is blocked when no guide has exactly one
  row for each variation. A table with no guides is accepted with a warning,
  because it has no rows to check. With `integracaoId`, only that account's
  guides count, `chartIndex` may name one of them, and a guide not yet sent to
  Mercado Livre only warns. Approval writes
  `tabelaDeMedidasModaUid` with the product, in the same transaction. No
  Mercado Livre call is made, so this works without `ERP_MCP_ML_URL`. A chart
  edited before approval turns the review into a conflict.
- `propor_vinculo_tabela` links an existing product. Without `integracaoId` it
  runs the same row check as `propor_produto` and never contacts Mercado Livre.
  It blocks a product with a Mercado Livre listing in any account, because the
  guide each listing gets depends on its category and on the guide as sent,
  which only the account can confirm. Name the account, or choose the chart on
  the product screen. With `integracaoId` it checks every listing in that
  account; with none there, it runs the row check and skips the Mercado Livre
  preflight, so it also works without `ERP_MCP_ML_URL`.
- Simulate increases, check propagation and confirm individual increases
  above 20%. Families with Loja Integrada links are held pending
  [#2528](https://github.com/Hinten/next_erp/issues/2528). Approved changes
  still use existing asynchronous catalog triggers. Inspect child prices
  and channel results after those triggers settle.
- Ask for a listing of a test product that has none. The agent must search the category,
  read its attributes and file one `propor_anuncio`. Check the category path, that no
  color, size, GTIN or brand was sent, and that values missing from the sources were
  reported instead of invented. After approval nothing is published.
- On a Shopee sandbox account, ask for a title change on a published listing. Check that
  the review names the account, the category path and the brand, that approving changes
  only the ERP, that the Shopee tab then shows an unsent edit, and that «Republicar»
  sends it. Ask for a new draft in another category and check that the agent reads its
  attributes first. Edit the listing in the ERP between proposal and approval: conflict.
- Use a simulated seller for UPtin. Change the SKU or seller after review
  and verify that dispatch is blocked. Simulate a lost response and delayed
  completion. Verify a single start request and check the new IDs by variation.
- Ask for the best sellers of the last 30 days and compare units with
  `/relatorios/mais-vendidos` for the same dates, after **Atualizar dados** (the
  screen keeps a report for six hours). Repeat with one account, a name, a
  category and the comparison with last year.
- Log in as an employee who has many roles but is not a superuser: the MCP screens
  are hidden and connecting an agent is refused.
- Revoke an active client under Configurações → Inteligência artificial and verify
  denial. Then connect again, turn off the user's Super user option and verify that
  the next tool call is denied. Inspect the append-only
  `mcpAudit` records alongside proposal revisions and the ML operation journal.
  The audit is create-only through the application. Project administrators
  retain privileged infrastructure access.

## Emergency stop

Use the session switch in Configurações → Inteligência artificial. Each
switch changes the grant generation, invalidating existing sessions and
pending consent even after re-enabling. For a deployment-wide shutdown,
disable both server flags and hide the web controls. Reconcile pending
marketplace receipts before attempting any further sends. The switches
cannot recall a request already accepted by a provider or undo an applied
catalog change. Preserve the journal, audit and TTL policies during rollback.
