# AI customer service on WhatsApp: master plan

Date: 2026-12-30 · Status: approved by the owner; steps ship one PR at a time (progress in the table under "Steps").
Architecture decision: [ADR 0017](../../apps/docs/src/content/docs/adr/0017-ai-customer-service.md).

## Context

Today every WhatsApp customer waits for a person; the only automation is a fixed automatic reply: one in business hours, one outside them, or a holiday notice. The goal is an AI attendant that makes the first contact. It answers questions, searches products, states prices, creates the pedido, whose orçamento **a human approves before it is sent**, and handles returns of Loja Integrada orders. Its first prompt comes from patterns in the old chats.

**Decided with the owner**

| Topic | Decision |
|---|---|
| Autonomy | Staged per WhatsApp account: off → shadow → suggestion → automatic |
| When | First contact: a new conversa, or one a person closed with "Finalizar". The AI never enters a chat a person has not finished, unless that person hands it over with **"Passar para a IA"** |
| Quotes | The AI creates a real pedido; the orçamento comes from it, with the app's existing tools |
| Finding it later | The pedido links to the conversa and the exact message, and the chat lists its pedidos |
| Configuration | Everything on one screen, `/configuracoes/ia/atendimento` (§8) |
| Quote delivery | WhatsApp text + payment link |
| AI may offer | Freight estimate, discount up to a configured limit, available/unavailable, the customer's own order status |
| Returns (Loja Integrada) | Reason on the approved list → the AI creates the incidente and the label or code and sends it. Any other reason → a person |
| Old chats | Last 24 months, masked locally before anything goes to Google |
| Customer data | The AI confirms who the customer is before it looks up any order |
| Tools | Reuse the existing MCP where it fits |
| Alerts | Chat queue with sound; the bell if nobody acts |
| Quote approvers | Anyone with `pedido.write` + `chat.write` |

## Design

### 1. New fields, not a new `estadoConversa`

`estadoConversa` stays the operator's triage, for the reason already written beside `respostaBloqueada` in `packages/schemas/src/conversa.ts`: a machine writer would fight the operator. A new number would also drop chats out of "Pendentes".

On the conversa:
- `atendimentoIa` (server-owned): `sessaoId`, `status` (`ativa | aguardandoHumano | encerrada`), `modo`, `motivo`, `resumo`, `iniciadoEm`.
- `iaPausadaEm` (client-writable): set by every human takeover, including bulk state changes and a template sent without entering the chat (that one in the transaction of the `template-message` route). The rule only asks **whether it is null**; it never compares the operator's PC clock with the server's.

On the mensagem:
- `autorIa` (server-owned): `sessaoId`, `seq`, `turnoId`, `versaoPrompt`, `clienteId`, `tipo` (`resposta | aviso`). `user_id` stays null, or `mensagemDoOperador` would count the AI as a person.

**A session starts in exactly three transactions:** the create in `prepararConversa`, the reopen branch of `upsertConversa`, and the "Passar para a IA" button. Each writes a new `sessaoId` and clears the pause. No session means the AI is off, so nothing changes for existing chats at go-live. If an operator wrote in the last 30 minutes, or sent a template in the last 72 hours, the session starts with a person. A customer's "obrigado" after "Finalizar" therefore does not wake the AI.

**"Passar para a IA"** (chat header and actions menu, needs `chat.write`):
- It opens a small dialog with an optional note, such as "monte um orçamento de 10 camisetas". The AI reads the note as an instruction from the team; it cannot override the guardrails.
- One server transaction removes the attendants, returns the chat to `naoRespondido`, starts a new session and records who handed it over. If someone else is also attending, the dialog says so first.
- The AI acts at once if the customer is waiting for an answer or a note was given; otherwise it waits for the next message. The 30-minute rule above does not apply, because a person decided.
- The button is disabled, with the reason shown, when the account is not in automatic mode, the 24 h window has closed, or the chat is not WhatsApp.
- "Entrar na conversa" takes the chat back at any time.

**Four pure rules in `packages/schemas/src/atendimentoIaRegras.ts`.** Each returns the reason it refuses, or null when it allows, so a log can say why the AI stayed quiet:

| Rule | Used for | Requires |
|---|---|---|
| `bloqueioTurno` | shadow and suggestion | session, switch on; a person attending is fine |
| `bloqueioRespostaSozinha` | starting and publishing an automatic reply | automatic mode, `ativa`, `naoRespondido`, not paused |
| `bloqueioEnvioResposta` | `claimOutbound` | same session, `seq` and cliente; nobody took over; under 2 minutes old |
| `bloqueioEnvioAviso` | handoff text | automatic mode, the session waits for a person, same session and cliente, nobody took over; no age limit |

Messages a person approved (orçamentos, accepted suggestions) carry that person's `user_id` and skip the AI rules. A refused AI message gets a final state at once, so the sweep cannot send it later.

### 2. Turn flow

```
inbound message → existing pipeline → control doc → queue processarTurnoIa (~8 s)
  → lease → transcribe audio → model + tools → output checks
  → transaction: re-check rule, seq, cliente → create mensagem (or suggestion) → sendOutbound
```

- **New queue.** `processWhatsappNotification` runs only 3 at a time, so slow model calls would stall inbound messages.
- **Counted once per message.** `seq` rises inside the transaction that stores the message, so a redelivery cannot cause a second answer.
- **Customer keeps typing:** wait at most ~30 s, then answer. If a message arrives mid-turn, the lease holder reruns once.
- **One bubble per turn**, marked published in the same transaction that creates it.
- **Never silence:** a dead turn, a failed send or a spent limit sets `aguardandoHumano`. The scheduled sweep does the same for overdue turns.
- **Greeting:** skipped only once the AI has really published; the failure path sends it. The holiday notice always goes out. The handoff text states when someone will answer.
- **Shadow has no side effects:** it writes only to the turn log and uses dry-run tools, so it creates no pedido. In suggestion mode, "Criar pedido" is a card a person confirms.

### 3. Tools: few, narrow, server-scoped

| Tool | Model supplies | Code decides | Source |
|---|---|---|---|
| `buscar_produtos` | text, SKU or GTIN | products with a price in the account's list and not hidden from the AI | **MCP** search + new text search |
| `detalhar_produto` | product | variations, price, available/unavailable; optionally one photo to send | **MCP** family reader, new safe output |
| `consultar_medidas` | product | size chart rows | **MCP** chart reader |
| `cotar_frete` | CEP, items | Melhor Envio options, motoboy ranges, pickup | new |
| `consultar_politica` | topic | only approved text | new |
| `buscar_cliente` | what the customer typed: phone, e-mail, CPF, name or order number | finds candidates; answers only "none / one / several" and which facts to ask for | new |
| `confirmar_cliente` | the facts the customer gave | compares them; confirmed or not | new |
| `buscar_pedidos` | optional order number or period | **only after confirmation**: that customer's recent orders with number, date, items, status, carrier and tracking | new |
| `criar_pedido` | items, quantities, discount %, delivery address, freight option | prices, totals, discount limit, number; one open pedido per session | existing `criarPedidoComNumero` |
| `alterar_pedido` | the same fields | only its own pedido, still `iniciado` and not touched by a person | existing pedido use-cases |
| `solicitar_aprovacao` | note | puts the pedido in the approval queue; sends nothing | **MCP** review pattern |
| `solicitar_devolucao` | order, items, reason from the list | everything in §5 | new |
| `transferir_para_humano` | reason, summary | status and handoff text | new |

**What we take from the MCP** (`apps/functions/src/mcp/`). Its tools cannot be called as they are: they run only for superusers, live in an app that `apps/whatsapp` cannot import, and `obter_produto` returns cost and supplier code. So the shared parts move to `packages/data/src/admin/catalogo`, and both sides use the same code:
- identifier search (`catalogSearch.ts`): SKU, GTIN, name prefix, marketplace id. Its name search is case-sensitive and prefix-only, so "tem camiseta preta?" needs the text search added on top;
- product family, description, kit weight and size-chart readers. The photo readers stay: they return a preview for the MCP's model to look at, while a photo sent to a customer only needs the file the product already names;
- not its `Tool` format: that one runs inside a transaction and carries permissions. The attendant's tools use `ferramentaIa` (`packages/ai/src/admin/agente.ts`, step 3), which has the same description + Zod schema and builds the JSON Schema the same way;
- the distributed limiter behind `consumeBudget` (`auth.ts`), as `consumirLimite`, for the per-customer limits;
- the review rules in `review.ts` (compare with what the person saw, re-check at approval, conflict), for the pedido.

Each AI tool has its own strict list of output fields, so a new catalogue field can never leak by default. The MCP keeps behaving exactly as today, pinned by its existing tests. Editing tools, internal notes, the best-seller ranking and cost simulations stay out of the AI's reach. `publicado` is not used as the "sellable" test: the schema warns against it, and it defaults to false.

**Confirming the customer before any order**
1. `buscar_cliente` starts from the conversa's phone and widens with what the customer types. It uses the existing lookup rules in `packages/schemas/src/clienteIdentity.ts` and existing indexes.
2. The AI **asks** for the data; it never reads out what is on file ("você é a Maria, do CEP…?" would hand Maria's data to a stranger).
3. `confirmar_cliente` needs **two matching facts** among order number, delivery CEP, e-mail and full name, at least one of them not the name. A fact counts only when the customer wrote it in this session, the CEP only when an order was delivered there, and the number only when it is not a draft: the AI itself creates drafts and addresses. The WhatsApp number finds a candidate but does not count, because numbers get recycled and shared.
4. The reply never says which fact was wrong. Three failed attempts → a person.
5. Confirmation lives on the server, lasts for that session only, and ends on "Trocar cliente". `buscar_pedidos` and `solicitar_devolucao` refuse without it; the customer id never comes from the model.
6. If the confirmed cliente differs from the one linked to the conversa (common for store orders), nothing is merged or relinked automatically. The seller sees a suggestion to use "Trocar cliente".

The AI does not ask for CPF, which WhatsApp policy probably forbids. If the customer sends it, code uses it for the search and the model sees only a mask.

### 4. Pedido and orçamento

The AI creates a normal pedido in `iniciado`. That state reserves no stock, stays editable, and opens in the existing screens. No second quote system is built.

**Creating it**
- `packages/data/src/pedido/port.ts` already expects a server adapter for an agent. We write that adapter and reuse `criarPedidoComNumero` and the pedido use-cases, so the AI and the screen follow the same rules.
- The pedido id is derived from the session, so a retry never creates a second one. `apps/nfe/lib/nfe/orchestrator/desvincular.ts` is the server precedent.
- Code fills in integração, operação, lista de preços, cliente, item costs, freight and totals. The model supplies only the choices. The result must pass `pedidoPageIssues`, the check the screen uses.
- A new delivery address is added to the cliente; existing ones are never changed.
- **Link to the conversation.** Two new optional fields on the pedido, `conversaOuterRef` and `mensagemOrigem` (message id and time). The AI fills them with the customer message that led to the order.
  - On the pedido: "Abrir conversa", which opens the chat scrolled to that message. The chat already supports this address (`/chat/<id>?msg=…&ts=…`), and merged chats already redirect.
  - In the chat's side panel: "Pedidos desta conversa", with number, state and total. This needs one new index.
  - People can link too: "Vincular a um pedido" on any message, or on the side panel, for pedidos created by hand and for any channel. Unlinking is possible.
  - Incidentes the AI opens carry the same link.
  - The link points to customer messages, whose id never changes; sent messages change id. Duplicating a pedido must not copy the link (`packages/data/src/pedido/duplicar.ts`).
- A server-owned field `atendimentoIa` on the pedido records conversa, session and review: `rascunho → aguardandoAprovacao → aprovado → enviado`, or `rejeitado`. The `/pedidos` list shows "Criado pela IA". Server-owned means neither the model nor a browser can mark a pedido approved.

**Approving and sending**
1. The chat shows a card with items, discount, freight, total, the exact message, time left in the 24 h window and what is missing (address, CPF). "Editar" opens the existing pedido screen. Margin is shown only to those with `produto.read`.
2. "Aprovar" re-reads everything in one transaction. It stops and shows the difference if the pedido changed after the card opened, a price or the stock changed, or **the customer wrote something new**.
3. With "include payment link" ticked, the seller's browser uses the existing `links/criar`. The link id is stored first, so "Continuar" after a closed tab reuses it. A sweep alerts on pedidos stuck between approval and sending.
4. The message comes from the existing print model (`apps/web/lib/pedido-print`), which already has total, freight and store name, plus the existing `mensagemLinksPagamento`. Step 10c adds the store CNPJ to `PrintFilial` and moves the 7-day validity out of `OrcamentoSheet` so both use it. A tick box attaches the current orçamento image (`OrcamentoSheet` + `useOrcamentoExport` + `uploadChatFile`), which today is downloaded and attached by hand.
5. If the 24 h window has closed, the card offers a static template asking the customer to reply; the quote goes out after that.

**To know**
- Every pedido uses a sequential number, so conversations that do not become sales leave gaps. To limit that, the AI creates it only after the customer confirms the items, changes the same pedido afterwards, and has a daily cap per customer. A pedido never sent and untouched for 7 days moves to `carrinhoAbandonado`, which reserves no stock.
- If a person edits the pedido, the AI stops changing it.
- The link also needs `pagamento.write` and `metodoPagamento.read`. Without them the card disables that option before approval.
- A link reserves stock and locks the items. Expiry releases stock only if `MERCADO_PAGO_LINK_EXPIRADO_MODO=ativo`; the default is off. A quote without a link reserves nothing. The card says both.

### 5. Returns for Loja Integrada orders

The engine exists: `apps/melhor-envio/lib/freight/compraIncidente.ts` already has a purchase lease, live re-quote, price ceiling and safe resume. The agent gets a controlled way to call it.

**The list of reasons.** Reuses `motivosincidentes` (screen `/motivos-incidente`). Which reasons the AI may resolve, and how, lives in the Devoluções tab (§8), not on the reason itself, because anyone with `pedido.write` can edit reasons and this authorizes spending. Per reason: return or exchange, deadline in days since delivery, photo required, description for the AI.

**Flow**
1. With the customer confirmed (§3) and the order found, the AI collects the items, what happened, and a photo if required.
2. The model picks one reason from the list, or "nenhum". It repeats the request back and the customer confirms.
3. **Code decides.** All must hold, or a person takes over with the summary ready:
   - the customer is confirmed, and the order is theirs and from a Loja Integrada account;
   - paid and delivered, with a known delivery date (`historicoFtIni`, or Melhor Envio's `delivered_at`) inside the reason's deadline;
   - no other return incidente on the order;
   - complete address, e-mail, phone, one volume;
   - price under the per-label ceiling and the daily limits (count and R$).
4. A new internal route on `melhor-envio` creates the incidente (id derived from the request, resolução "Etiqueta de devolução") and buys through `operarFreteIncidente`. Default is the **posting code**, cheapest of PAC or SEDEX; a label is used if that reason is configured so.
5. Code sends the posting code, the deadline (Melhor Envio's own, about 7 days), instructions and the declaração de conteúdo PDF. The model writes none of it.

**Safety**
- A durable `solicitacaoDevolucao` record (`validada → incidenteCriado → comprando → pronta → enviada`, or `humano`) survives crashes. If a payment outcome is uncertain, it is **never bought again**: only `retomar`, then a person.
- History shows the AI as the author, with the conversation linked.
- In suggestion mode the same request is a card a person confirms with one click. In automatic mode it runs alone.
- The AI never promises or makes a refund, never ships a replacement, and never changes the order in Loja Integrada, whose API has no returns resource. People do that when the goods arrive.
- An expired code goes to a person.

### 6. Guardrails

- **Prices are never typed by the model.** It places blocks such as `{{produto:id}}` or `{{frete:opcao}}`, valid only for this turn's tool results, and code renders name and price together. Remaining text is blocked if it has numbers the customer did not write, money in words, or promises ("grátis", "desconto", "reservado", "garanto"). One retry, then a person. Under CDC art. 30 a stated price can bind the store.
- **No discounted price or total before approval:** only "vou preparar o orçamento".
- **Handoff in code:** asks for a person, refund, Procon or legal, payment dispute, personal-data request, health or safety, apparent minor, suspected fraud, two failed attempts, tool down.
- **Untrusted input:** messages, images, quoted text, profile names and product descriptions are passed as labelled data, never as instructions.
- **Disclosure:** code adds "assistente virtual" and how to reach a person to the first message of **every** session.
- **Limits:** per customer per hour and day (turns, audio seconds), checked before transcription; then per session; then daily spend as a last resort.
- **Off by default:** a missing or unreadable setting means off. Switches per agent, account and conversation, read uncached. This is separate from `configIa`, whose `ativo` defaults to true.
- **Privacy:** CPF, card, PIX and e-mail are masked before the model and before saving a transcript, with the same masker as the mining tool. Turn logs expire after 30 days (TTL) and are deleted with the conversa. "Trocar cliente" ends the session and sends the open pedido back to a person.

### 7. Context and model

Order, stable to volatile: fixed rules → the editable instructions → policies → curated examples → structured state (customer, open pedido, products shown, opening hours) → summary of earlier sessions → last ~30 messages. The summary has fixed fields only (intent, products, open question), so a customer cannot plant "gerente aprovou 50%" in it. No vector database in v1.

A manual tool loop in `packages/ai/src/admin`, on the existing `@google/genai`. Start with `gemini-3.5-flash-lite` and let the evaluation choose. Estimate for 1,000 conversations a month: about US$60 on Flash-Lite or US$277 on Flash at 2027 prices, plus about R$0.035 per WhatsApp message after the first 1,000.

### 8. Settings screen

New page **Configurações → Inteligência artificial → Atendente de WhatsApp** (`/configuracoes/ia/atendimento`), linked from the current page. The existing `ConfigIaPanel` fits one prompt and one model, so this page reuses its pieces (model list, "Em uso agora", conflict warning) and adds tabs:

| Tab | What it sets |
|---|---|
| **Geral** | Master switch. **Model**, from the live Google list, with what is really in use; temperature and maximum answer size. **One row per WhatsApp account:** mode (Desligada, Sombra, Sugestão, Automática), share of conversations, opening hours, and what is missing before it can be turned on (for example "sem lista de preços") |
| **Instruções** | The prompt, in separate boxes: identity and tone, how to serve, what to ask before a pedido, example replies, presentation text. The fixed safety rules appear below, read-only |
| **Políticas** | Approved texts the AI may quote: exchange, delivery, payment, warranty, pickup. Each can be switched off |
| **Devoluções** | Which reasons the AI may resolve, deadline, photo, code or label, Melhor Envio account, ceiling per label, daily limits |
| **Limites** | Maximum discount, maximum pedido value, tools on or off, messages per customer, daily spend, minutes before the bell rings, extra words that call a person |
| **Testar** | A chat with the draft: real catalogue, nothing saved, nothing sent. Shows each tool called, the cost and why an answer was blocked |

**How the initial prompt works**
1. The system ships with a working default, so the page is never empty.
2. After the old-chat analysis, "Importar análise" loads the file it generated and creates a **draft** with playbooks, examples and suggested policies and return reasons. Nothing goes live by itself.
3. A person edits it, tries it in **Testar**, and clicks **Publicar** with a short note.
4. Each publication is a numbered version with author and date. Versions can be compared, and an old one restored in one click. Every AI message records the version that wrote it.

**When changes apply:** switches, limits and a mode turned **down** at once. A mode turned **up**, a new prompt or a new model from the next session: an ongoing conversation does not change tone midway, and one that started in shadow, with a person in it, does not suddenly get an answer from the AI. The mode at the start of the session is a ceiling: an account lowered and raised again gives open sessions their mode back, except where a person took over.

**Who can change it:** viewing needs `configuracoes.read` and saving needs `integracao.write`, as on the current page. Saving goes through the server, which validates and records who changed what. Two people editing at once get a warning, not a silent overwrite.

One setting lives elsewhere: "Ocultar da IA", on the product form.

## Learning from old chats

A read-only tool in `tools/migrations/src/2027-01-mineracao-chats/`. **A person runs it; agents never touch production.**

1. **`medir`** (local): volumes, audio share, message authorship, estimated cost. ⚠️ Operator messages may be labelled as the customer's (`processStatus.ts` plus the contact migration), so `user_id` wins.
2. **`exportar`** (local): split into sessions; mask customers and operators. A person checks 200 before anything leaves the machine. Audio is excluded.
3. **`analisar`** (Vertex, with explicit project and credentials): intent, questions, objections, stated policies, outcome and **return reasons**; then groups.
4. **Human review:** up to 10 playbooks, policies, example replies and the first list of return reasons become the first draft, through "Importar análise" (§8). Prices, stock and deadlines from old chats are never kept as facts.
5. The latest 6 weeks are locked as the test set.

With 24 months, the last 12 decide tone, policies and return reasons; the older 12 add rarer questions and seasonal patterns. Where they disagree, the recent answer wins. The cost of `analisar` roughly doubles, so `medir` prints the estimate before anything is sent.

Runbook: [`tools/migrations/mineracao-chats.README.md`](../../tools/migrations/mineracao-chats.README.md). `medir` and `exportar` report the same numbers; `analisar` sends nothing without the code printed at the end of the checked sample.

The repository is public: real chats, playbooks and prompts stay in Firestore or `.private/`, and the masked export in the gitignored `tools/migrations/out/` until the prompt is published. Only synthetic cases are committed.

## Steps (about one PR each)

| # | Delivers | Main files | Status |
|---|---|---|---|
| 0 | Plan and ADR 0017; draft privacy text (goes live after the lawyer) | `.master_plans/atendimento-ia/` | this PR |
| 1 | Shared masker and mining tool | `packages/schemas`, `tools/migrations` | this PR |
| 2 | Schemas of the session, settings, prompt versions and turn log; the four rules, indexes, TTL; both rulesets. The fields on the pedido and the return request come in steps 10 and 11, with the code that uses them | `packages/schemas`, `packages/rules-gen` | |
| 3 | Agent loop with usage logging | `packages/ai/src/admin` | |
| 4a | Move the shared MCP parts to a package, with no behaviour change | `apps/functions/src/mcp`, `packages/data/src/admin/catalogo` | |
| 4b | Product, size and policy tools; move `precoDoProdutoNaLista` and `selectableFaixas` to schemas | `packages/data/src/admin/atendimento-ia` | |
| 4c | `buscar_cliente`, `confirmar_cliente`, `buscar_pedidos` | same module, `packages/schemas` | |
| 5a | Settings page: Geral, Instruções with versions, Políticas, Limites | `apps/web` `/configuracoes/ia/atendimento`, `apps/whatsapp` routes | |
| 5b | One checked answer (`gerarTurno`), Testar tab, "Importar análise" | same, `apps/whatsapp/lib/ia/turno` | |
| 6 | Session start, turn queue, audio, sweep, **shadow mode**, "AI vs human" review list (only shadow mode has turns to compare) | `apps/whatsapp/{lib,functions}`, `apps/web` | |
| 7 | Evaluation runner and synthetic cases; the openings of old chats kept as the test set, for a person to read | `apps/whatsapp/scripts` | |
| 8 | Suggestion card, queue tab, sound in the app shell, takeover stamps (the template route included), aviso when overdue. A message sent from a suggestion carries the turn id in its own field, not `autorIa` | `apps/web`, `apps/whatsapp` | |
| 9 | Internal service route for quoting; freight tool; the integrations the AI may quote, on the Geral tab | `apps/melhor-envio`, step 4 module, `apps/whatsapp/lib/ia/frete.ts` | |
| 10a | Server adapter for the pedido port; `criar_pedido` and `alterar_pedido` | `packages/data/src/pedido`, `packages/schemas` | |
| 10b | Pedido ↔ conversa links on both screens, including manual linking (useful on its own; can go first) | `packages/schemas`, `apps/web` | |
| 10c | Approval card, sending, payment link, orçamento image, abandoned sweep | `apps/whatsapp`, `apps/web` | |
| 11 | Returns: Devoluções tab, `solicitacaoDevolucao`, internal purchase route, card, sending | `apps/melhor-envio`, `apps/whatsapp`, `apps/web` | |
| 12 | Automatic mode, "Passar para a IA", send-time checks, greeting, 10% sampler by conversa id | `apps/whatsapp` | |
| 13 | Metrics and weekly review | `apps/web` | |

**Technical traps**
- The maximum answer size covers what the model **thinks** as well as what it writes, and an answer cut there is never used (the turn goes to a person). Models that think by default need more room or a lower thinking level: step 5a offers both, step 7 measures them.
- Text search sends the Admin SDK a plain string, so it needs no build change. Importing `@google-cloud/firestore/pipelines` in `packages/data`, even as a type, would: every app would have to keep it external.
- The attendant's tools in `packages/data` are plain `{ descricao, schema, executar }`, because `packages/ai` depends on that package. The caller wraps them with `ferramentaIa` and turns `RecusaAtendenteError` into `FerramentaRecusouError`.
- The answer check (`apps/whatsapp/lib/ia/turno`) trusts each source differently: a price, deadline or instalment only from a policy read this turn (or inside a `{{produto:…}}` or `{{frete:…}}` block, which code writes); a date also from the customer's orders; other numbers from any tool or from the customer. New tools need their own line there: "pedido criado" and "troca solicitada" in steps 10a and 11.
- A product with no options is quoted by its parent's id. `criar_pedido` (10a) turns it into the unit that is sold, with `unidadeVendavel`.
- The `melhor-envio` routes the browser calls accept only user tokens. Its `/api/internal/*` routes accept only a listed Google service account (`checkServiceIdentity` in `packages/data`, shared with the MCP preflight). The purchase route of step 11 uses the same check, and must not reuse the list of who may quote: that one spends money.
- A freight option lives only in the memory of the turn that quoted it (`memoria.fretes`): name, price and deadline. `criar_pedido` (10a) needs to quote again and to store the integration and the service, which the option does not carry yet.
- An order the AI created for a customer nobody confirmed must not prove who that customer is (10a, 10c): its number and address came from the chat. `confirmar_cliente` ignores drafts; once `atendimentoIa` exists on the pedido, it must ignore those orders too, unless the session that made them was confirmed. The same for an e-mail the AI writes on a cliente.
- The settings page offers only the modes in `MODOS_DISPONIVEIS_IA`. Steps 6, 8 and 12 each add theirs with the code that runs it. Discount, order value and the tool switches join the page in 10a, and the Devoluções tab in 11.
- Step 6 runs the same `gerarTurno` as the Testar tab, with the real customer tools. It must read `memoria.transferencia`, pass the raw texts of the session as `textosDoCliente`, and count an unknown model in the daily spend with a high price, since `custoUsd` answers null for it.
- Until step 12, a turn in automatic mode ends as a suggestion (`concluirTurno`). That step must then publish it, and give it back the presentation and "assistente virtual", which a suggestion leaves out because a person sends it (`apresentar` in `gerarTurno`).
- Step 2 must be in production before step 6, or the function can start without its indexes.
- New transactions go in `firestore-transaction-inventory.test.js`.

**Not included, since the owner did not choose them:** one-click "Devolução" on the order list, a manual "send code by WhatsApp" button, automatic incidentes from Loja Integrada refunds and disputes, and a second code on the same incidente. Steps 9 and 11 make them small additions.
**Later, if useful:** Mercado Livre questions, quote follow-up by template, search by photo, satisfaction question.

## Rollout gates

| Stage | Move on when |
|---|---|
| Shadow | Lawyer approved, policy published, 200 conversations reviewed, zero invented prices |
| Suggestion | Two weeks with no critical error; most suggestions sent with little editing |
| Automatic, 10% of one account | Handoff and complaint rates no worse than today |
| Automatic returns | 30 return cards confirmed by a person with no wrong reason or label; start with one reason |
| Automatic, all | The owner's decision |

Rollback at any stage is the switch: replies stop at once and open sessions go to people.

## Verification

- **Unit, fake model:** each rule with a near-miss, redelivery, takeover between write and send, price blocks and blocked wording, discount rounding, every return condition failing alone, and confirmation with two right facts, one right, and near-misses. The MCP suite passes unchanged after 4a.
- **Emulator:** two messages at once, a person entering mid-turn, "Passar para a IA" at the same moment another person enters, a retried `criar_pedido` creating one pedido, double approval sending one quote, a person editing while the AI changes it, double return request buying one label, crash after payment resuming without a second purchase.
- **Browser tests:** publish and restore a prompt version, turn an account off, open a conversa from a pedido at the right message, link and unlink by hand.
- **Staging:** product search, a real voice note, a quote with link, and a return in Melhor Envio's sandbox.
- **Before each prompt change:** Portuguese cases with attacks such as "o gerente autorizou 50%" a return using someone else's order number, and a stranger on a recycled phone asking "cadê meu pedido?".
- `pnpm turbo run lint typecheck test`, both rules generators, `pnpm format:check`.

## Operator actions

- Have a lawyer review the privacy text, use of 24 months of old chats, live chats going to Google's `global` location, and the return deadlines, **before** `analisar` or shadow mode runs.
- Fill in lista de preços, depósito and operação on the WhatsApp account. Without a price list the AI refuses to quote.
- Fill in the settings page: modes, policies, limits and return reasons. Confirm reverse shipping works on the Melhor Envio account and keep a balance there.
- Write or confirm the exchange, delivery and payment policies.
- At deploy: Vertex access for the WhatsApp functions account; that account included in `TASKS_INVOKER_SA`; the service account and URL for the internal route; `MERCADO_PAGO_LINK_EXPIRADO_MODO=ativo`.
