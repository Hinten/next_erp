# apps/shopee/scripts/

Dev-only CLIs. **Never run by an agent** (root `CLAUDE.md` rule 8) — a human
runs them, from this worktree, against the project the environment points at.

| script                            | what it does                                                                                     | writes?                                          |
| --------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| `oauth-url.ts`                    | mints a Shopee consent URL without the web UI                                                    | one `oauthState` document                        |
| `importar-pedido.ts`              | imports ONE order through the real step-5 path                                                   | only with `--live`                               |
| `liquidar-pagamentos.ts`          | rehearses the weekly escrow settlement (step 6)                                                  | only with `--live`                               |
| `rastrear-pedido.ts`              | rehearses the shipment merge of ONE order (step 7)                                               | only with `--live`                               |
| `varrer-reservas.ts`              | rehearses the weekly stuck-reservation sweep (step 8)                                            | only with `--live`                               |
| `importar-anuncio.ts`             | imports ONE anúncio through the real step-9 path                                                 | only with `--live`                               |
| `publicar-anuncio.ts`             | publishes ONE produto (step 11), or as a native kit (step 19)                                    | only with `--live`                               |
| `enviar-estoque.ts`               | sends the stock of up to 50 produtos through the real step-12 path                               | only with `--live`                               |
| `enviar-precos.ts`                | sends the price of up to 50 produtos through the real step-13 path                               | only with `--live`                               |
| `enviar-nfe.ts`                   | uploads the approved NF-e of up to 50 pedidos (step 14)                                          | only with `--live`                               |
| `etiqueta.ts`                     | downloads the label of ONE pedido, arranging it first (step 15)                                  | only with `--live`                               |
| `importar-devolucao.ts`           | rehearses the import of ONE return (step 17) — dry run ONLY                                      | never — there is no live                         |
| `reverificar-anuncio.ts`          | re-reads ONE listing, how a Seller-Centre delete is learned (19)                                 | the READING — no modes                           |
| `reproduzir-pedido.ts`            | replays CAPTURED real order bodies through step 5, fully offline                                 | in-memory only — never                           |
| `capturar-pedido.ts`              | captures those two raw bodies from the PRODUCTION BR shop, read-only (§19.1)                     | two NEW local files — never Shopee or Firestore  |
| `capturar-auditoria-devolucao.ts` | captures the return audit's raw reads + its verdict from the PRODUCTION BR shop, read-only (§20) | one NEW local folder — never Shopee or Firestore |
| `pedidos-a-despachar.ts`          | imports the orders still to ship (cutover); runbook: its own `.README.md`                        | only with `--apply`                              |
| `codigos-devolucao.ts`            | saves the search codes of older returns; runbook: `lib/shopee/devolucoes/README.md` §20          | only with `--apply`                              |
| `reparar-linhas-legadas.ts`       | removes the copied lines the importer appended to legacy pedidos                                 | only with `--apply`                              |

⚠️ No `--` separator in any command below: pnpm forwards that token into the
script, which parses `process.argv` itself and rejects it.
`packages/config-eslint/rules/pnpm-run-args.test.js` fails CI on the spelling
that carries one.

---

## `importar:pedido` — rehearsing the first ERP write

`importarPedidoShopee` normally runs unattended: a Shopee push → Cloud Tasks →
`processShopeeNotification` → the code-3 arm. This script drives the same code
from a terminal against one named order, so the channel's first write to
`pedidos` / `clientes` / `enderecos` / `incidentes` is deliberate and observable
instead of arriving on a queue.

### 1. Environment

Same `.env.local` the app itself uses — the script is
`dotenv -e ../../.env.local -- tsx …`, exactly like `oauth:url`.

| variable                                                                      | why it matters here                                                                                   |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `FIREBASE_PROJECT_ID` (or `FIREBASE_SERVICE_ACCOUNT_PATH`'s own `project_id`) | the project written to. `--project <id>` overrides it.                                                |
| `FIREBASE_DATABASE_ID`                                                        | Enterprise names the database `default`; unset resolves to that.                                      |
| `SHOPEE_SANDBOX=1`                                                            | the sandbox app. ⚠️ **Opt-in, exactly `'1'`** — unset, blank, `true` and `0` all mean **PRODUCTION**. |
| `SHOPEE_PARTNER_ID` / `SHOPEE_PARTNER_KEY`                                    | without them `loadShopeeContext` throws before any Shopee call.                                       |

The script prints the project, the database, the raw `SHOPEE_SANDBOX`, the
resolved Shopee environment and the shop id **before it does anything** — read
those five lines before you let it continue.

### 2. The integração must already be connected

The script does not connect anything. It needs an `integracao` document that is
`tipo: shopee` and carries a `shop_id` (a consent given by MAIN ACCOUNT has no
`shop_id`, cannot sign a call, and the script stops on it saying so).

Connect it either from the panel (`/canais/shopee/<id>` → **Conectar conta**) or
headless:

```bash
pnpm --filter @delfrance/shopee-app oauth:url --project <projectId> --integracao <integracaoId>
```

Open the printed URL, log in with the sandbox shop, land on
`?shopee=connected`. The `<integracaoId>` is the Firestore document id of that
integração — the same one both commands take.

### 3. Dry run first — always

```bash
pnpm --filter @delfrance/shopee-app importar:pedido --integracao int-1 --order-sn 220810QSK8S7BX
```

It calls `get_order_detail` and `get_escrow_detail`, resolves the produto of
every line, looks up the conta's active `int_frete` doc (one Firestore query),
runs the mappers and prints what a write **would** store. It writes nothing —
the function it calls (`prepararImportacaoPedidoShopee`) contains no writer at
all, which is why the guarantee is structural rather than a promise in a
comment.

⚠️ A dry run is **not offline**: it spends the same two Shopee calls against the
same rate limits.

Add `--json` for the machine-readable form: the same redacted summary on stdout,
with the preamble on stderr so the stdout stays parseable.

Four more flags switch on the TEST buyer mode, sandbox only — `--importar-cliente`
(the mode itself), and `--importar-endereco`, `--nome-teste <nome>` and
`--cep-teste <8 dígitos>`, each refused without it. See
[Simulação do comprador](#simulação-do-comprador----importar-cliente-sandbox-only).

A boolean flag takes no value: `--live=false`, `--json=1` or
`--importar-endereco=nao` is refused rather than read as the bare flag (which,
for `--live=false`, would have run LIVE).

### 4. What to read in the output

| line                  | what it tells you                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `escrow`              | `lido` or `AUSENTE`. Absent means prices came from the detail alone — expected on an unpaid order, worth a look otherwise (§7).            |
| `pedido já existe?`   | whether this run would be a `criado` or an update; an update also prints `int_frete armazenado` (which it keeps) and `entrega armazenada`. |
| `conferência`         | `Σ itens − desconto + frete` vs what the buyer paid. `diferença 0` is healthy; on `piso … APLICADO` it equals the cupom; below 0 see §7.   |
| `estado alvo`         | what the ladder wants (`pago`, `aguardandoConfirmacaoDePagamento`, …), or `(erro)` for a status this ladder does not model.                |
| `capturaComprador`    | `capturado` / `pendente` / `expirado`, plus the refused field NAMES.                                                                       |
| `linhas sem produto`  | how many lines bound to no produto. On staging, expect **all of them**.                                                                    |
| `freteInicial`        | `valorCobrado` is what the buyer paid (`0` = free shipping), `custoCalculado` what it costs; `modalidade`: the conta's, else FOB.          |
| `int_frete da conta`  | the conta's ACTIVE doc (`documents/int_frete/<id>`) or `nenhum ativo — o pedido fica sem ref`; only a NEW pedido stores it.                |
| `endereço de entrega` | the delivery address — the fiscal one, so null in a dry run (the buyer is never resolved there).                                           |
| item rows             | ids, sku, quantity, price (the unit `discounted_price`), per-unit discount (the buyer-side offsets: vouchers, coins).                      |

A STORED summary (the `--live` read-back) prints the ref as `integracaoFreteOuterRef`
— what the pedido holds — instead of `int_frete da conta`.

⚠️ **The output carries no buyer data by construction** — no name, document,
phone, address or e-mail, `observacoesInternas` shows only a character count,
and the cliente/endereço appear as outer-ref ids. It is safe to paste into an
issue. Keep it that way if you extend it. The one exception is the buyer mode's
dry run, which prints what Shopee sent in `recipient_address` to **stderr**
only (below); stdout and `--json` stay paste-safe there too.

In buyer mode the dry run adds a `### comprador — MODO DE TESTE` block (and
`--json` a `comprador` key), and `--live` a `### comprador — MODO DE TESTE
(gravado)` block — both described in the section below.

### 5. The live run

```bash
pnpm --filter @delfrance/shopee-app importar:pedido --integracao int-1 --order-sn 220810QSK8S7BX --live
```

This calls `importarPedidoShopee(db, { integracaoId, shopId, orderSn, nowMs })` —
the same call, the same arguments and the same client seam the task handler
uses. It prints the stored `estado` / `lastMarketplaceUpdate` / `int_frete` /
`entrega` **before** the import, then the outcome, then the pedido read back:

- `criado` — the document did not exist;
- `atualizado` — it did, and this payload was newer or equal and changed
  something;
- `ignorado-obsoleto` — the stored watermark is newer; a stale redelivery;
- `ignorado-sem-mudanca` — accepted, re-mapped, nothing came out different.
  **Re-running the same order lands here, and that is the idempotence working.**
- `ignorado-inexistente` — Shopee denies the order.

Every one of those exits `0`; only a throw exits `1`, and it is reported by
error CLASS plus Shopee's `code`/`message`, never a payload.

There is no `--force` and none is needed: the importer is idempotent on
`(integracaoId, order_sn)` — the pedido id is a digest of the pair, not a query.

### 6. Then look at the staging web app

`/pedidos` — the pedido appears with `numero` = the `order_sn`. Open it and
check: the estado, the items (unbound lines sit in the `NONE` bucket), the Frete
tab (`valorCobrado`, the dispatch deadline, the package as one volume, and — see
the caveat below — the freight `estado` the step-7 backstop folded), and the
`observacoesInternas` if the buyer wrote one. `/incidentes` carries one
non-blocking row per unbound line. ⚠️ Since step 7 the Frete tab is **read-only**
on a Shopee pedido: the block declares `externalOptionIntegracao: 'shopee'`, and
that alone locks it. Since 2026-11-18 a pedido this run CREATES also carries
the conta's `integracaoFreteOuterRef` (Lucas reversed step 20's "stamps no
pedido"), so its picker shows the conta's freight doc; a pedido that already
existed keeps whatever it stored.

### 7. Caveats you should expect to see (none of these is a bug)

- **Every line resolves to NONE, with one incidente each.** Step 9 has not
  written a `prodshopee` / `variashopee` link document yet, so the first two
  rungs of the cascade have nothing to match and the SKU rung only fires if a
  produto in staging happens to carry that exact SKU.
- **The two composite indexes are not deployed on staging** — `variashopee
(model_id, contaVariacaoShopeeOuterRef)` and `prodshopee (item_id,
contaProdutoShopeeOuterRef)`, which is **#1532**, migration-window work. On
  Firestore Enterprise a missing composite index does not throw and offers no
  one-click link: the query silently full-scans and is billed by data scanned.
  Here it scans an EMPTY collection group, so the cost is nil — but do not read
  the absence of an error as the indexes being there.
- **The `int_frete` composite may not be deployed on staging either** —
  `int_frete (tipo, contaShopeeFreteOuterRef, ativo, dataCadastro DESC)`, the
  same **#1532**. Since 2026-11-18 every import (dry run included) queries it for
  the conta's active doc; without the index the query full-scans `int_frete`, a
  small collection (the channel contas' docs plus the Melhor Envio, motoboy,
  retirada and fob configs), and the answer is the same.
- **`int_frete da conta` reads `nenhum ativo` on a conta saved before step 20
  reached the environment.** The conta trigger creates `shopee-<integracaoId>` on
  the conta's next save that moves a mirrored field; until then (or while the
  conta lacks its filial, nome or dataCadastro — `incompleto`) the pedido is
  created with a `null` ref, exactly as before 2026-11-18.
- **An UPDATE never shows the ref it found landing.** Only a CREATE writes
  `integracaoFreteOuterRef`; a re-run over an existing pedido keeps the stored
  one (or the stored null) — the dry run prints both, `int_frete armazenado`
  under `pedido já existe?`.
- **A non-BR order gets `bloquearEmissaoNFe: true` and
  `capturaComprador: expirado`.** The sandbox order is Singaporean: there is no
  CPF on that wire to unmask, so the capture is not "pending", it is over, and
  the pedido is blocked from an NF-e it could never legally carry. `regiao:nao-br`
  is the refused field.
- **In a dry run `clientePedidoOuterRef` and `enderecoFiscalOuterRef` are always
  null**, even for an order the live run would link — resolving a buyer means
  `findOrCreateCliente`, which is a write. The `capturaComprador` verdict is what
  answers "would it have linked".
- **`descontoTotal` is usually `0`.** The buyer-side offsets (vouchers, coins)
  are item-level and ride each line's `descontoUnitario`; `descontoTotal` holds
  only a residual no line carries (a PIX or payment promotion), so the NF-e
  total equals what the buyer paid. The rule is `lib/shopee/pedidos/README.md`'s
  money section (legacy parity — Lucas's decision of 2026-11-24).
- **A pagamento under FOB excludes the freight the buyer paid**, because the
  NF-e states freight only under CIF; the pedido's `valorCobrado` still carries
  it. So on an order with paid freight `valorCobrado` ≠ Σ pagamentos under FOB,
  and that is correct.
- **A second pagamento "Cupom de desconto Shopee" (forma `outros`) appears only
  when the NF-e floor bound** — the import log says `pisoAplicado: true`, and
  the conferência's `diferença` then equals the cupom (healthy).
- **A negative `diferença`** is the buyer paying more than the lines state
  (`pago-acima`, ONE `shp-pagamento-divergente` incidente) — unless it is within
  one centavo per unit, which is the lines' per-unit rounding and closes.
- **`escrow AUSENTE` on a paid order** prices from the detail, and the pagamento
  anchors on the order's `total_amount` — so a voucher the lines do not net makes
  the NF-e refuse (865) instead of emitting. On an existing pedido the money is
  provisional (`dinheiroProvisorio: true`): the stored money and pagamentos stay.
- **`custoFinal` stays null; `codRastreio` is step 7's** — written by
  `rastrear:pedido` and by the code-4/30/47 push arm, never by the import.
  `get_order_detail` carries no tracking number at all, so a value invented here
  would look like a shipment that happened.
- **A LIVE import now MOVES `freteInicial.estado`, and a dry run does not.**
  Step 7 attached its BACKSTOP to this path: after the pedido and the pagamentos,
  the same fold runs over the `get_order_detail.package_list[]` this import
  already fetched — no new Shopee call. So the SG sandbox order lands at
  `despachoAutorizado` (its package reads `LOGISTICS_READY`) with a one-row
  `freteInicial.pacotes` diary, **not** at step 5's `iniciado` seed. ⚠️ The DRY
  RUN still prints `iniciado`: it stops at step 5's mapper, and the backstop
  lives in the write half. ⚠️ `despachoAutorizado` is **not** in
  `ESTADOS_FRETE_REMOVE_ESTOQUE`, so this particular fold moves no stock — an
  order whose package already reads `LOGISTICS_REQUEST_CREATED` folds to
  `aguardandoPostagem`, which is. Use `rastrear:pedido --dry-run` to see the
  diary; this script's summary does not print it.
- **A live run can move stock, indirectly.** The importer itself moves none, but
  both `aguardandoConfirmacaoDePagamento` and `pago` are estados that
  `onPedidoEstoqueSync` reserves against — so wherever that trigger is deployed,
  writing the pedido is what sets it off. Deleting the pedido afterwards is not a
  clean undo.

### Simulação do comprador — `--importar-cliente` (sandbox only)

The SG sandbox order never captures a buyer: its order-level region is `SG`
(`regiao:nao-br`), Shopee masks the recipient's name (`"****"`) and sends a
6-digit postal code, so even a CPF would create nothing. This TEST mode shows
whether the buyer and the address land, keeping the rest of Shopee's data:

```bash
pnpm --filter @delfrance/shopee-app importar:pedido --integracao int-1 --order-sn 220810QSK8S7BX --importar-cliente --importar-endereco --nome-teste "Comprador Sandbox" --cep-teste 01001000
```

| flag                      | effect                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--importar-cliente`      | the buyer adapter reads a SIMULATED row: region `BR` and the document by precedence — Shopee's own CPF when usable, else `--cpf-teste`, else the repo's fake `12345678909`. The real capture path creates (or matches) and links the cliente.                                                                                                                                                              |
| `--importar-endereco`     | also writes the endereço. Without it the cliente is linked and no endereço is written.                                                                                                                                                                                                                                                                                                                     |
| `--nome-teste <nome>`     | replaces ONLY `recipient_address.name`. Non-empty.                                                                                                                                                                                                                                                                                                                                                         |
| `--cep-teste <8 dígitos>` | replaces ONLY `recipient_address.zipcode`. Exactly 8 digits, no hyphen.                                                                                                                                                                                                                                                                                                                                    |
| `--cpf-teste <cpf>`       | the test CPF to use INSTEAD of the repo's fake — never instead of a usable CPF Shopee sent (the real data wins). 11 digits, bare or as `000.000.000-00`, with valid check digits (`validateCpfCnpj`, through the capture's own `cpfCnpjUtilizavel`); an all-same-digit CPF, a CNPJ (the mode simulates a PF), 10/12 digits, letters or partial punctuation are refused. Stored canonical (11 bare digits). |

The last four are refused without `--importar-cliente`. What stays REAL: the
order-level region still drives `paisId` (the endereço's `pais` is `SG`),
`bloquearEmissaoNFe` (still `true`) and every fiscal flag, and the order status
still decides the capture window.

⚠️ **On staging the repo's fake CPF is already taken.** Test clientes hold
`12345678909`: the NF-e live CI lane's homologação tests write a
`ci-<run>-cliente` with it, and their leftovers stay on staging; dev seeds
write one too (`seed-pedidos-dev`'s `dev-pedidos-cliente`; staging's
`dev-frete-me-cliente` is older than the Melhor Envio seed's current document,
which is no longer the fake). So a `--live` without `--cpf-teste` is refused by the collision
check below (the refusal lists their ids), and new holders keep appearing.
Pass `--cpf-teste` with a test CPF no cliente holds:

```bash
pnpm -s --filter @delfrance/shopee-app importar:pedido --integracao int-1 --order-sn 220810QSK8S7BX --importar-cliente --nome-teste "Comprador Sandbox" --cpf-teste "<um CPF de teste>" --live --project <staging-project>
```

⚠️ **You type the CPF, so it lands in your shell history.** Use a
TEST CPF from a generator — never a real person's. The script repeats it
nowhere: the preamble says `cpf-teste=sim`, `CPF de teste aplicado` says
`sim (informado em --cpf-teste)` in the dry run AND in the `--live` block,
`--json` carries `fonteDoCpf: "cpf-teste"` in both modes (inside `comprador`),
and every refusal names the flag, never the digits. ⚠️ **pnpm does repeat it**:
without `-s` it prints the command line, arguments included, in its
`$ dotenv … tsx scripts/importar-pedido.ts …` banner and again in its
`ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL` block when the script exits 1 — exactly the
transcript that gets pasted. `pnpm -s` (`--silent`, before `--filter`) drops
both and keeps the script's own stdout, stderr and exit code (verified on the
pinned pnpm 11.2.2). The `--live` collision check runs on that document, so a
cliente holding the fake no longer stands in the way.

**Refused — exit 1, before any buyer or pedido write** (the importer re-checks
the first two itself, in its read half AND its write half):

- without the sandbox override: `SHOPEE_SANDBOX=1` **and** the resolved sandbox
  API host (`overrideDeSandboxAtivo`, the price push's own gate);
- on an order whose REAL region is not exactly two uppercase letters other than
  `BR` — `BR`, absent, blank or a lowercase `br` all refuse: a fake CPF must
  never pair with a real buyer;
- in `--live`, before any Shopee call, without an explicit `--project` equal to
  the project the admin app resolved, AND a service account
  (`FIREBASE_SERVICE_ACCOUNT` / `FIREBASE_SERVICE_ACCOUNT_PATH`) issued for it
  (`tools/migrations`' rule). Application default credentials (a gcloud login)
  name no project and are refused;
- on the command line, a `--cpf-teste` that is not a check-digit-valid CPF (the
  shapes above) — before anything is opened;
- in `--live`, when the document the run would use (Shopee's, `--cpf-teste`'s
  or the fake — the precedence above) already belongs to a cliente with ANOTHER
  name. The refusal prints that cliente's id, never a name or the digits, and
  its way out depends on the source: over the FAKE (the NF-e live lane's
  `ci-*-cliente` and the dev seeds' clientes hold `12345678909`) pass
  `--cpf-teste <outro CPF de teste>`
  first, or `--nome-teste "<that cliente's name>"` to reuse it, or delete it;
  over a `--cpf-teste`, pass another one (or `--nome-teste`); over Shopee's own
  document `--cpf-teste` changes nothing, since Shopee's wins — reuse or
  delete. A holder with the SAME name (trimmed and whitespace-collapsed,
  nothing else folded) converges — an idempotent re-run; note that
  `findOrCreateCliente` may then rewrite that cliente's `nome` to the
  collapsed form (bumping its `ultimaModificacao`) when the stored spelling
  differed — a cosmetic write on a cliente that already existed;
- in `--live`, when the pedido already LINKS a cliente (or an endereço) that is
  not the test buyer — one an operator set on the pedido form, say. Over a
  stored cliente the importer skips `findOrCreateCliente`, so the collision
  check would protect nothing and the simulated address would land under that
  cliente. A cliente linked by an earlier TEST run (same document, same name)
  is fine;
- in `--live`, when the pedido already exists and its capture leaves nothing to
  do: `expirado` always — an SG order you already imported normally is
  `expirado` — and `capturado` once the cliente is linked and either the
  endereço is too or `--importar-endereco` was not passed. «use um pedido de
  teste novo». A `capturado` pedido still missing its endereço is NOT refused
  with `--importar-endereco`: run `--nome-teste` first, add the endereço later.

**The dry run** prints everything §4 lists — `capturaComprador` there is the
SIMULATED verdict, what this run would store — plus the buyer block:

| line                    | what it tells you                                                                                                                                          |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `veredito real`         | what a normal import stores, e.g. `expirado regiao:nao-br`                                                                                                 |
| `veredito simulado`     | what this run stores: `capturado`, or `pendente nome:mascarado`                                                                                            |
| `CPF de teste aplicado` | `sim (informado em --cpf-teste)`, `sim (o CPF falso do repo)` or `não — vale o da Shopee` — the source, never the digits (`--json`: `fonteDoCpf`)          |
| `endereço`              | `ok`, `sem-cep`, `uf-desconhecida — … seria recuperada pelo ViaCEP em --live`, or `não construído (<campo>:<veredito>)`                                    |
| `CEP` / `UF` / `país`   | the CEP's DIGIT COUNT (`sem-cep — CEP precisa de 8 dígitos; veio com 6`), the UF and whether it is the builder's `AC` default because Shopee sent no state |
| `fallbacks`             | the fields the builder filled: `numero=S/N`, `bairro=SEM BAIRRO`, `cidade=NAO INFORMADA`                                                                   |

…and, on **stderr only**, the VALUES Shopee sent in `recipient_address` —
`name`, `phone`, `full_address`, `zipcode`, `state`, `city`, `district`,
`town` — to see how they arrive. Never on stdout, never in `--json`. The dry
run calls no `findOrCreateCliente`, no `ensureEndereco` and no ViaCEP.

**`--live`** runs the refusals, then the importer's WRITE half over the SAME
read (`gravarPreparoPedidoShopee`), so it writes exactly the identity the
refusals checked and spends `get_order_detail` + `get_escrow_detail` once —
`findOrCreateCliente`, `ensureEndereco` and the pedido transaction's fill-once
guards link `clientePedidoOuterRef`, `enderecoFiscalOuterRef` and
`freteInicial.enderecoFreteOuterReference` (on create, or on the first fiscal
fill). It adds the cliente id, `criado` and `matchedBy`, the
`CPF de teste aplicado` source (the dry run's three values — which document the
cliente was created or matched under, never its digits), the endereço id, the
pedido id and a `limpeza` line with the document paths the pedido now links —
ids, sources and paths only. ViaCEP runs only on `uf-desconhecida`, as in any import.

**Expected on the SG order:**

| flags                                            | result                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--importar-cliente`                             | `pendente nome:mascarado`, endereço `não construído`, CEP `veio com 6`; nothing created. In `--live` the pedido stores `pendente` — not terminal, so a re-run may link it — **while the order is before `SHIPPED` / `COMPLETED` / `CANCELLED` / `TO_RETURN`**; past those it stores `expirado`, which is. |
| `+ --nome-teste`                                 | `capturado`: a PF cliente under the test CPF; endereço `sem-cep`                                                                                                                                                                                                                                          |
| `+ --nome-teste --cep-teste --importar-endereco` | cliente + endereço linked: UF `AC` (no state sent), país `SG`, fallbacks `S/N` / `SEM BAIRRO` / `NAO INFORMADA`; the delivery address is that endereço                                                                                                                                                    |

⚠️ A pedido that already exists as `expirado` — every SG order a NORMAL import
reached first, a code-3 push from the sandbox included — is refused, so the
mode needs an order no import has stored yet.

**Cleanup — the pedido is part of it.** The `--live` output's `limpeza` line
lists the paths the pedido links. The test binding lives ON the pedido:
`clientePedidoOuterRef`, `enderecoFiscalOuterRef` and
`freteInicial.enderecoFreteOuterReference` are fill-once (a non-empty ref,
dangling or not, is never refilled) and `capturaComprador` stays latched at
`capturado`, while nothing durable says the buyer was a test one. So either
delete `pedidos/<id>` with its `pagamentos` subcollection — remembering §5's
caveat that deleting a pedido is not a clean stock undo — or null those three
refs and `capturaComprador` in the console. Then delete the endereço
(`clientes/<id>/enderecos/<id>`) and, **only when a test run CREATED it**
(`criado=sim`), the cliente: when the run reused an existing cliente — the dev
seed's, via `--nome-teste "<that name>"` — keep that cliente and delete only
the endereço and the pedido. The leftover `clienteIdentidades` row is harmless:
`findOrCreateCliente` re-reads every owner it lists and drops one that no
longer exists.

Rule 7: no new transaction. The collision check is a read OUTSIDE the cliente
transaction, so a writer landing between the two is not excluded — accepted on a
single-operator sandbox, where a lost race links the run to whichever holder
`findOrCreateCliente` picks, exactly as a real import would.

---

## `liquidar:pagamentos` — rehearsing the weekly settlement

`sweepShopeeEscrowSettlement` runs unattended, **once a week** (Mondays 05:10
America/Sao_Paulo), and it is the only thing in this channel that ever writes
what the marketplace actually PAID. Shopee sends no payment event of any kind:
`escrow_release_time` — the field that says the money really left — is exposed by
exactly ONE endpoint, `get_escrow_list`, so the final figure has to be fetched.
This script drives that same code from a terminal, against one named integração,
so the channel's first settlement write is deliberate and observable instead of
arriving on a Monday morning.

### 8.1 Environment

Identical to `importar:pedido` — same `.env.local`, same five lines printed
before anything happens (project, database, raw `SHOPEE_SANDBOX`, resolved Shopee
environment, shop id). Read them before you let it continue.

The integração must already be connected and carry a `shop_id` (see §2 above).

### 8.2 Dry run first — always

```bash
pnpm --filter @delfrance/shopee-app liquidar:pagamentos --integracao int-1
```

With no window it uses **the window the next tick would use**: the stored cursor
minus a one-day overlap, or 30 days back on a conta that has never drained one.
It replays the conta's parked list (`pendentes`) FIRST — exactly as a live tick
does, and for the same reason: a parked row does not come back from the listing
once the cursor moved past its release time, so a rehearsal that only paged would
print "nothing to do" for precisely the rows the parked list exists for. Then it
pages `get_escrow_list`, calls `get_escrow_detail` for every row, reads each row's
pagamento and prints what a live tick **would** change. Every row says which
source it came from (`[pendente]` or `[listagem]`). It writes nothing — the
function it calls (`simularLiquidacaoShopee`) contains no writer at all, and its
verdict comes from the very same `preverLiquidacaoShopee` the transaction uses, so
the rehearsal cannot disagree with the run it rehearses.

⚠️ One honest difference, and it is a COST not a disagreement: a live tick parks
an absent pagamento WITHOUT calling `get_escrow_detail`, while the rehearsal reads
the escrow for every row so it can show what the settlement would look like once
the pedido arrives. A rehearsal over a long parked list therefore spends one
rate-limited call per parked row.

A fixed window:

```bash
pnpm --filter @delfrance/shopee-app liquidar:pagamentos --integracao int-1 --de 2026-09-01 --ate 2026-09-08
```

⚠️ **Both dates are read as midnight UTC**, never in the machine's zone, so
`--ate 2026-09-08` does **not** include the 8th. Pass both or neither.

One order, inspect-only:

```bash
pnpm --filter @delfrance/shopee-app liquidar:pagamentos --integracao int-1 --order-sn 220810QSK8S7BX
```

⚠️ `--order-sn` is refused together with `--live`, and that is a fact about
Shopee rather than a missing feature: the escrow LISTING is queried by
release-time window and has no by-id form, so a single-order path never learns
`payout_amount` or `escrow_release_time`. Writing through it would stamp both as
null **over a release time an earlier tick had already recorded**. Use it to look;
use `--live --de/--ate` to write.

Add `--json` for the machine-readable form — the same redacted summary on stdout,
preamble on stderr.

### 8.3 What to read in the output

| line                        | what it tells you                                                                                                                                                                                                                            |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `janela`                    | the release-time window actually asked for, as ms + ISO UTC.                                                                                                                                                                                 |
| `janela drenada?`           | `sim` means `more: false` — the window finished. `NÃO` means a page or budget cap stopped it and the cursor would not move.                                                                                                                  |
| `[pendente]` / `[listagem]` | which of the live tick's two row sources produced the row — a replayed `pendentes` entry, or a `get_escrow_list` page. A parked row is invisible to the listing once the cursor passed its release time.                                     |
| `pedidoId` / `pagamentoId`  | both are DIGESTS of `(integracaoId, order_sn)`; `AUSENTE` on either is what parks the row and sends a synthetic code 3.                                                                                                                      |
| `payout / escrow`           | ⚠️ the open question of step 6. `payout_amount`'s unit is unresolved on Shopee's own page (the table prints a float, the sample prints an integer 100× larger), so the sweep logs the RATIO beside it: **~1 means units, ~100 means cents.** |
| `tarifas`                   | the clamped figure `pagamento.tarifas` would take — the spread, `buyer_total_amount − escrow_amount_after_adjustment` (the import's own rule; a negative raw clamps to 0).                                                                   |
| `ação`                      | `liquidado`, `ignorado-sem-mudanca` (the idempotent overlap — writes nothing), `ignorado-obsoleto` (the stored release stamp is newer) or `ignorado-sem-pagamento`.                                                                          |
| `campos que mudariam`       | the exact dotted field names a live run would write. `(nenhum)` beside `ignorado-sem-mudanca` is the healthy steady state.                                                                                                                   |

⚠️ **The output carries no buyer data by construction.** The escrow body it is
built from has ~100 money fields plus `buyer_payment_info`; the summary is an
allow-list of fourteen, and a buyer field has nowhere to travel. It is safe to
paste into an issue. Keep it that way if you extend it.

### 8.4 The live run

```bash
pnpm --filter @delfrance/shopee-app liquidar:pagamentos --integracao int-1 --live --de 2026-09-01 --ate 2026-09-08
```

This calls `runShopeeEscrowSettlement` exactly as the schedule does, scoped to
one integração. ⚠️ **The cursor document is NOT written unless you add
`--cursor`**, so a rehearsal cannot silently advance a conta's week; and even
with `--cursor`, a run that carried `--de/--ate` never advances `cursorMs` — a
hand-picked window says nothing about the ground between the cursor and it.

What a live run can change:

- `pagamento.liquidacao` — `payoutAmount`, `escrowReleaseTimeUs`, `liquidadoEmUs`,
  `fonte`. The sweep is this block's only writer.
- `pagamento.marketplace` and `pagamento.tarifas` — refreshed from a fresher
  escrow, through the same pure functions the order import uses.
- `pagamento.ultimaModificacao` — only when something above actually changed.

What it can **never** change: `valor`, `forma_de_pagamento`, `status_pagamento`,
`parcelas`, `aVista`, `cartao`, the date stamps, the pedido, the `estado` or any
stock. So `Σ pagante valor == vNF` on the nota (what the import's money model
wrote) cannot move from here.

It can also enqueue **synthetic code-3 notifications** — up to 50 per run, one per
released order whose pedido or pagamento is missing — and each of those imports a
pedido through the normal step-5 path. That is the one pedido-creating side
effect, and it is why the run prints `sintéticas` separately from `liquidados`.

### 8.5 Caveats you should expect to see (none of these is a bug)

- **Every row answers `ignorado-sem-pagamento` on a fresh staging project.** Step
  5 has to have imported the order first; until then the rows are parked in
  `liquidacaoShopee/<integracaoId>.pendentes` and re-driven by a synthetic push.
- **`ignorado-sem-mudanca` on a second run is the idempotence working**, and it
  writes _nothing at all_ — not even `ultimaModificacao`. Any write would file a
  `historicoDeModificacoes` row per conta per week for ever.
- **The sandbox may answer an empty page.** Whether a sandbox order's escrow is
  ever released is settle-live **register item 27** and is UNMEASURED — nobody
  has called this endpoint yet. An empty page exercises the endpoint and settles
  nothing; a row that DOES come back is the answer to item 27, so record it.
- **`janela drenada? NÃO` on a first run over a wide window is normal** — the page
  cap (20) and the per-tick settlement budget (300) both truncate deliberately,
  and the next tick resumes at the persisted page.
- **`payout / escrow` may look 100× apart.** That is the open question, not a
  defect; record the ratio you see.

---

## `rastrear:pedido` — rehearsing the shipment merge

`rastrearPedidoShopee` normally runs unattended: a Shopee push (code **4**
`order_trackingno_push`, **30** `package_fulfillment_status_push` or **47**
`package_info_push`) → Cloud Tasks → `processShopeeNotification` → the frete arm.
Those three pushes are **lossy by design** — `timeout=3`, `push_guarantee=0`,
three retries and then gone — and the sandbox console's Push Test Data offers
code 4 but **not** 30 and **not** 47. So the first time this channel ever moves a
`freteInicial.estado`, which is a **stock-moving** field, would otherwise happen
unattended, from a push nobody can replay, against whatever `get_package_detail`
decided to answer. This script drives the same code from a terminal, against one
named order.

### 9.1 Environment

Identical to `importar:pedido` — same `.env.local`, and the same connected
integração carrying a `shop_id` (see §2 above). The preamble goes to **stderr**
and leads with the mode: `modo: DRY-RUN — não grava nada` or
`modo: LIVE — VAI GRAVAR`, then the project, the database, the raw
`SHOPEE_SANDBOX`, the integração, the `order_sn`, the `--package` value, the
resolved Shopee environment and the shop id. Read them before you let it
continue.

A conta connected by MAIN ACCOUNT has no `shop_id`, cannot sign a call, and the
script stops on it saying so (exit `1`).

### 9.2 Dry run first — always

```bash
pnpm --filter @delfrance/shopee-app rastrear:pedido --integracao int-1 --order-sn 260910KJBHUJDM
```

It reads the pedido at its digest id (no query, no mirror collection), resolves
the package set in three **tagged rungs** and prints where each package came
from — `[flag]` (`--package`), `[volume]` (the stored
`freteInicial.volumes[].numero`, which step 5 wrote one per package) and
`[order_detail]` (`get_order_detail.package_list[].package_number`) — then prints
the difference in **both** directions (`só na Shopee` / `só no pedido`). Then it
makes ONE batched `get_package_detail` for that set, runs the same producer the
push arm runs, and runs the **same** `preverFreteShopee` the transaction runs —
so `campos que mudariam` is the exact dotted field list a live delivery would
write, not a second implementation's opinion of it. Last it prints what the
**code-3 backstop** would fold from the same order's `package_list[]`.

It writes nothing and enqueues nothing, and that is structural rather than a
promise: `simularRastreioShopee` contains no writer and no scheduler, and a test
strips its comments and asserts the module names neither.

⚠️ A dry run is **not offline**: it spends one `get_package_detail` and, unless
`--package` was given, one `get_order_detail`, against the same rate limits.

One package only:

```bash
pnpm --filter @delfrance/shopee-app rastrear:pedido --integracao int-1 --order-sn 260910KJBHUJDM --package OFG242672552205937
```

⚠️ `--package` makes the tool skip `get_order_detail` **entirely** — that is the
whole meaning of the flag — so that run has **no drift report and no backstop
comparison**.

| flag                | meaning                                                                                                                                                                                                                          |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--integracao <id>` | required — the integração document id                                                                                                                                                                                            |
| `--order-sn <sn>`   | required — the Shopee order                                                                                                                                                                                                      |
| `--package <n>`     | ONE `package_number`. Refused: a blank value, a bare `-` (Shopee's own absence sentinel on this page) and any value containing a comma (the batch separator) — all three in the parser, before a Firestore read or a Shopee call |
| `--dry-run`         | the **DEFAULT**                                                                                                                                                                                                                  |
| `--live`            | writes; **refused together with `--dry-run`** rather than resolved by precedence                                                                                                                                                 |
| `--project <id>`    | overrides `FIREBASE_PROJECT_ID` before the admin app resolves it                                                                                                                                                                 |
| `--json`            | the same redacted summary on stdout, preamble on stderr                                                                                                                                                                          |
| `--help`, `-h`      | prints the usage and exits `0` — answered before any dynamic import, so it touches no environment, no Firestore and no Shopee                                                                                                    |

⚠️ A bare `--` is refused with the pnpm explanation — no command in this file
carries one (see the note at the top).

### 9.3 What to read in the output

| line                                     | what it tells you                                                                                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pedido existe?` / `tem freteInicial?`   | a `NÃO` on either is what a real delivery answers `ignorado-sem-pedido` / `ignorado-sem-frete-inicial` for. This step creates neither.                                                                        |
| `só na Shopee` / `só no pedido`          | the drift between the stored volumes and Shopee's packages. A package Shopee knows and the volumes do not is a SPLIT, and nothing in the web UI shows it.                                                     |
| `[flag]` / `[volume]` / `[order_detail]` | which rung produced that package.                                                                                                                                                                             |
| `fulfillment_status → estado alvo`       | the RAW wire token and what the channel's table projects it to. A `—` on the right means the table does not know the token: a real delivery would write **nothing** and log it once.                          |
| `tracking_number`                        | printed in the clear, deliberately — it IS `codRastreio`, and `/pedidos` renders it verbatim beside a copy button.                                                                                            |
| `ship_by_date` / `update_time`           | wire **SECONDS**, with the ISO UTC beside them.                                                                                                                                                               |
| `ação`                                   | what the transaction would answer: `atualizado`, `ignorado-sem-mudanca`, `ignorado-obsoleto` (a stored package clock is newer), `ignorado-desconhecido`, `ignorado-sem-frete-inicial`, `ignorado-sem-pedido`. |
| `campos que mudariam`                    | the exact dotted names (`freteInicial.estado`, `.codRastreio`, `.prazoDespacho`, `.externalOptionId`, `.pacotes`). `(nenhum)` beside `ignorado-sem-mudanca` is the healthy steady state.                      |
| the BACKSTOP block                       | what a code-3 import would fold from the SAME order, token by token. Comparing it with the pull's token is settle-live **register item 28** answered by eye.                                                  |

⚠️ **The output carries no buyer data by construction.** The package summary is
an allow-list of **fourteen** fields; the `get_package_detail` body it is built
from also carries `recipient_address`, `driver_info`, `virtual_contact_number`
and a prescription block, and none of them has a field to travel in. The
`--live` re-read is a SECOND allow-list, which is why `externalOptionData`
(Melhor Envio's untyped bag, rendered raw) never appears. It is safe to paste
into an issue. Keep it that way if you extend it.

### 9.4 The live run

```bash
pnpm --filter @delfrance/shopee-app rastrear:pedido --integracao int-1 --order-sn 260910KJBHUJDM --live
```

This calls `rastrearPedidoShopee` **once per resolved package** — the real arm
body, the real transaction and the real synthetic code 3 — then re-reads the
pedido and prints the stored block: `estado`, `codRastreio`, `externalOptionId`,
`prazoDespacho`, `ultimaModificacao` and every `pacotes` row.

What a live run can change:

- `freteInicial.estado` — ⚠️ **stock-moving**: `onPedidoEstoqueSync` observes it
  and everything from `aguardandoPostagem` onward removes physical stock.
- `freteInicial.codRastreio`, `.prazoDespacho`, `.externalOptionId` and the
  `.pacotes` diary.
- the pedido's own `ultimaModificacao` — in both ignore lists, so it files no
  audit row.

What it can **never** change: `lastMarketplaceUpdate` and
`freteInicial.ultimaModificacao` (step 5 owns both), `valorCobrado`,
`custoCalculado`, `volumes`, the items, the pedido's `estado`, any pagamento.

⚠️ It can also enqueue a **synthetic code 3** — one per package whose pedido does
not exist yet, printed as `code 3 sintético ... ENFILEIRADO` — and each of those
imports a pedido through the normal step-5 path. That is the one pedido-creating
side effect, and a dry run cannot reach it: it never calls the handler.

⚠️ A rehearsal has no push behind it, so the diagnostic it hands the handler
carries `code: 4` with **every claim field null** — no `statusDoPush`, no
`trackingNoDoPush`, no clock. That pattern is how a reader tells a rehearsal line
from a real delivery in the task log.

Exit `0` on **any** `ação`, the `ignorado-*` ones included — those are answers,
not failures. Exit `1` only on a throw (reported by error CLASS plus Shopee's
`code`/`path`, never a payload) or on a conta with no `shop_id`.

### 9.5 Caveats you should expect to see (none of these is a bug)

- **`pedido existe? NÃO` on a fresh staging project.** Run `importar:pedido`
  first. A real delivery would DEFER and enqueue one synthetic code 3 (bounded at
  8 per delivery); a dry run enqueues nothing.
- **`ignorado-sem-mudanca` on a second run is the idempotence working**, and it
  writes _nothing at all_ — not even `ultimaModificacao`. Any write would file a
  `historicoDeModificacoes` row per delivery for ever.
- **What `get_package_detail` answers for a `LOGISTICS_READY` package on a
  SANDBOX shop is settle-live register item 33 and is UNMEASURED** — nobody has
  called this endpoint. Record what comes back. ⚠️ A body worth committing to
  `__wire__` needs `redact.ts` extended FIRST (the `driver_info` SEGMENT plus six
  more suffixes): the row leaves those keys undeclared and they ride
  `.passthrough()`, so a raw capture records them in full.
- **`só na Shopee` being non-empty is not a defect.** Step 5 writes one volume
  per package AT IMPORT and Shopee can split an order afterwards — that drift is
  exactly what this report exists to show.
- **`tracking_number: —` before the label exists is normal**, and so is a literal
  `-` arriving on the wire: the reader turns that whole-value sentinel into
  `null` before anything is written (how often it really arrives is settle-live
  register item 30).
- **More than 50 resolved packages are truncated** to the batch's own limit, with
  a printed warning — `get_package_detail` refuses a longer list before it
  fetches.
- **The BACKSTOP block can omit `freteInicial.prazoDespacho` on an order whose
  `ship_by_date` is absent or zero-filled.** The rehearsal hands the fold
  `prazoDaOrdemUs: null`; a live code-3 import hands it the mapped deadline,
  which on such an order comes from the mapper's 14:00-on-`pay_time` fallback. So
  when that fallback differs from the STORED deadline, the live import writes one
  more field than the rehearsal predicts. The per-package half and the PUSH half
  are exact — production passes `null` there too — and the divergence is named in
  `rastrearPedidoSimulacao.ts`'s header.
- **A live run can move stock, indirectly.** The transaction moves none itself,
  but `onPedidoEstoqueSync` reacts to the `estado` it writes, so wherever that
  trigger is deployed, writing the freight state is what sets it off.

---

## `varrer:reservas` — rehearsing the weekly stuck-reservation sweep

`sweepShopeeStuckReservations` normally runs unattended, Mondays 04:40, over
every active conta. This script drives the same tick from a terminal.

**It is the load-bearing artefact of step 8, not a formality.** The whole step
rests on one question nobody can answer from documentation: **does Shopee
auto-cancel an unpaid BR order, after how long, and with which
`cancel_by` / `cancel_reason`?** The 215-page documentation cache contains no
payment deadline, no auto-cancel rule and no window, and the sandbox cannot
produce an aged unpaid order at all (order creation there has no payment step).
So a few weeks of DRY-RUN ticks read week over week are the only instrument that
exists — and they have to run **before** anyone decides whether to turn the
master flag on.

### 10.1 Environment

Same `.env.local` as every other script here (`dotenv -e ../../.env.local -- tsx
…`), and the same variables as §1 — plus the three the sweep itself reads, whose
real home is `apps/shopee/functions/.env.deploy`:

| variable                              | why it matters here                                                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SHOPEE_PEDIDO_TRAVADO_SWEEP_ENABLED` | the master flag. `--live` **honours** it: with it unset the tick prints `enabled: false`, names the variable and exits `0`.                      |
| `SHOPEE_PEDIDO_TRAVADO_DRY_RUN`       | if it is `1`, the environment forces a dry run and `--live` cannot override it — the preamble says `⚠️ o ambiente força DRY_RUN`.                |
| `SHOPEE_PEDIDO_TRAVADO_MAX_IDADE_D`   | the horizon in days (default 7). `--max-idade-d <n>` sets this same variable before the imports, so the rehearsal exercises the one real reader. |

The preamble goes to **stderr** and leads with the mode
(`modo: DRY-RUN — não enfileira e não grava nada` /
`modo: LIVE — VAI ENFILEIRAR E ESCREVER AVISOS` — this CLI's own wording, not
the three above: its live run has exactly two effects and the line names both),
then the project, the database, the raw `SHOPEE_SANDBOX`, the integração scope,
the
horizon, **both** flag values raw, and the resolved Shopee environment (plus the
shop, when `--integracao` scoped it to one conta). The two flags are separate
lines on purpose: `--live` honours one of them and the other outranks `--live`.

### 10.2 Dry run first — always

```bash
pnpm --filter @delfrance/shopee-app varrer:reservas
```

That is the schedule's own scope: **every active conta**. Scope it to one while
you are learning what it prints:

```bash
pnpm --filter @delfrance/shopee-app varrer:reservas --integracao int-1
```

⚠️ **A dry run is not offline.** It reads Firestore _and_ calls Shopee —
`get_order_detail`, batched 50 `order_sn` at a time — and spends the same
rate-limited calls a live tick does. What it skips is exactly **two** effects:
the synthetic code-3 enqueue and the aviso writes/resolves. Every verdict is
decided on the same side of that boundary in both modes, which is what makes the
report an instrument rather than a rehearsal of the plumbing.

⚠️ **`--dry-run` is the default and it supplies BOTH seams** — `forcarDryRun`
_and_ `ignorarFlagMestra` — so the rehearsal runs before
`SHOPEE_PEDIDO_TRAVADO_SWEEP_ENABLED` exists anywhere. The sweep asserts that
pair and throws `ShopeeConfigError` when they come apart, so "can rehearse
before the flag, can never write before the flag" is structural rather than a
promise.

| flag                | meaning                                                                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--integracao <id>` | restricts the tick to ONE conta. Omitted ⇒ every active conta, as the schedule runs. An id that is not an ACTIVE Shopee conta ⇒ `contas: []`, a loud stderr line naming it, exit `0`          |
| `--max-idade-d <n>` | overrides the horizon; must be a number greater than zero. `0`, `-1`, `x` and `7d` are all **refused** — a clamp would silently rehearse a horizon nobody asked for                           |
| `--dry-run`         | the **DEFAULT**                                                                                                                                                                               |
| `--live`            | runs the tick for real; **refused together with `--dry-run`** rather than resolved by precedence                                                                                              |
| `--project <id>`    | overrides `FIREBASE_PROJECT_ID` before the admin app resolves it                                                                                                                              |
| `--json`            | one parseable document on stdout (`{ resultado, candidatos }`), preamble on stderr                                                                                                            |
| `--help`, `-h`      | prints the usage and exits `0` — it wins over every validation, a contradiction included, and is answered before any dynamic import, so it touches no environment, no Firestore and no Shopee |

⚠️ A bare `--` is refused, and no command in this file carries one (see the note
at the top).

### 10.3 What to read in the output

Three blocks: the run header, the verdict vector, and the tables.

| line                                                           | what it tells you                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled` / `dryRun` / `motivo`                                | `enabled: false` means the master flag is off and NOTHING was read — the honest `dryRun` beside it is what tells you whether you also set the rehearsal flag.                                                                                                                     |
| `examinados` / `paginas` / `truncado`                          | how much of the candidate page was walked. A `truncado: true` week after week means the tick never reaches the tail — read `naoMarketplace` next.                                                                                                                                 |
| `naoMarketplace` / `adotado` / `contaInativa` / `foraDoEscopo` | the four gate-1 rejects — rows this channel does not own, or that this run is not scoped to. ⚠️ **Never summed with `candidatos`**: only a row the channel PROVED it owns can carry a verdict. (`semShopId` is separate again — a conta skipped before its candidates were read.) |
| `candidatos` + `veredictos`                                    | the vector, with the zero arms present. `Σ veredictos === candidatos` on every tick; an absent arm would be indistinguishable from an arm that never existed, so the zeros are printed.                                                                                           |
| `statusArmazenado` × `idadeStatusDias` → `statusPorIdade`      | the stored `marketplace.status` distribution cross-tabulated against age, computed from the candidate documents alone — **zero Shopee calls**. This is the instrument.                                                                                                            |
| `statusArmazenadoPorVeredito`                                  | the join: what each stored status turned into once Shopee was asked.                                                                                                                                                                                                              |
| `redriveAparentementeNaoAplicado`                              | a `redirecionado-*` whose stored status already equalled the live one — a delivery was accepted and the estado still did not move.                                                                                                                                                |
| `avisosVarridos` / `reconciliados` / `reconciliacaoTruncada`   | pass (b). A sustained `reconciliacaoTruncada: true` means stale rows at the tail are never reconciled, and the fix is a discriminated index (migration window), not a code change.                                                                                                |
| the per-candidate rows                                         | twelve allow-listed fields: `pedidoId`, `integracaoId`, `orderSn`, `veredito`, `orderStatus`, `pendingTerms`, `temPayTime`, `idadeDias`, `cancelBy`, `cancelReason`, `enfileiraria`, `avisaria`.                                                                                  |

**How the tables answer the central question**, read over three or four
consecutive Mondays:

| what you read                                                                                         | what it means                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNPAID` mass in the `30-60` / `60-90` buckets migrating to `redirecionado-cancelado`                 | Shopee DOES auto-cancel; the bucket where the mass moves IS the horizon, and `MAX_IDADE_D` should be tuned to just past it                                                                                                      |
| `UNPAID` persisting as `ainda-nao-pago` at `60-90` and `90+`, tick after tick, `ocorrencias` climbing | Shopee does **not** auto-cancel; the residual is real and non-empty, and whether the sweep should ever write the release itself becomes a conversation to have with Lucas                                                       |
| `PENDING` + `temPayTime` appearing at all                                                             | a PAID sale held on Shopee's side past a week. Its aviso says do not cancel it; if `pending_terms` reads `SYSTEM_PENDING` and its documented four hours have become twelve days, that is a Shopee ticket, not a design question |
| `inexistente` concentrating in one age bucket                                                         | Shopee purges orders at that age — nothing in the corpus states it                                                                                                                                                              |
| `naoMarketplace` dominating `examinados`, with `truncado: true`                                       | the candidate page is colonised by stale non-Shopee pedidos; that is the evidence for a discriminated index, which is migration-window work (#1208)                                                                             |
| `nao-verificavel` non-trivial                                                                         | the read itself was unreliable — every other number that tick is a lower bound and must be read as one                                                                                                                          |

⚠️ **The output carries no buyer data by construction.** The per-candidate
summary is an ALLOW-LIST of twelve fields built one at a time, and `temPayTime`
is a **boolean** — the stamp itself never leaves the sweep. The defence is
layered: the sweep never lets a `get_order_detail` row out in the first place,
and it never requests `buyer_cancel_reason`, so the buyer's own words never
reach this process. It is safe to paste into an issue. Keep it that way if you
extend it.

### 10.4 The live run

```bash
pnpm --filter @delfrance/shopee-app varrer:reservas --live
```

`--live` supplies **neither** seam, so `SHOPEE_PEDIDO_TRAVADO_SWEEP_ENABLED=1`
must already be in the environment. That is deliberate: flipping the master flag
is a human's act in the migration window (root `CLAUDE.md` rule 8), and a CLI
must not be a second door. With the flag off the tick prints `enabled: false`,
names the variable and exits `0` having read nothing at all.

What a live run can do — and it is only ever these two things:

- **enqueue** one synthetic code 3 (`origem: 'reserva-travada'`) per candidate
  whose order MOVED, onto the same queue a real push uses. Each one is a real
  step-5 import, and the estado step 5 writes is what releases the reservation
  through `onPedidoEstoqueSync`.
- **write or resolve `avisos`** — one `pedidoPrecisaDecisao` row per residual
  candidate, plus the two in-line resolves and pass (b)'s.

What it can **never** do: write the pedido. Not the estado, not an incidente,
not `ultimaModificacao` — the sweep has no writer for one and runs no
transaction, so `pedido.estado` keeps exactly one writer on this channel,
step 5. It also never cancels anything on Shopee's side.

Exit `0` on **any** verdict. `ainda-nao-pago`, `inexistente` and
`nao-verificavel` are answers, not failures, and so is an empty conta list. Exit
`1` only on a throw, described by CLASS (the same table `importar:pedido` uses)
and never a payload.

### 10.5 Caveats you should expect to see (none of these is a bug)

- **`candidatos: 0` on a fresh staging project** just means nothing has been
  sitting in `aguardandoConfirmacaoDePagamento` past the horizon. Note that the
  horizon is measured from the pedido's `timestamp`, which is the ORDER's
  creation time — so importing an old enough `UNPAID` order makes it a candidate
  immediately.
- **`naoMarketplace` counting rows you did not expect.** The candidate query
  carries no channel clause — no declared index could give it one — so manual
  and Mercado Livre pedidos are read and rejected by the ownership proof. That
  number is the measurement, not a defect (settle-live register item 45).
- **A second run prints the same verdicts and `ocorrencias: 2` on the avisos.**
  The chave carries no `janela` and no event clock, so a re-raise increments the
  counter without moving `criadoEm` — which is what makes "this has been stuck
  for N weeks" readable at all.
- **An aviso stays open for one extra week after the pedido is genuinely
  fixed.** The sweep resolves in line only on the two verdicts that void the
  aviso's own premise; everything else waits for pass (b) to OBSERVE that the
  pedido left the candidate set. Observing the fix is worth more than guessing
  it.
- **`status-desconhecido` never enqueues**, deliberately: a re-drive would make
  step 5 write `estado: error`, which is outside the reserve set and would
  RELEASE the reservation for a token nobody understands. ⚠️ The scheduled tick
  logs the COUNT only — the raw token is in the `orderStatus` column of THIS
  rehearsal's per-candidate table and nowhere else, so a `status-desconhecido`
  seen in the weekly log is read by re-running `varrer:reservas` scoped to that
  conta. Then add a rung to step 5's ladder (settle-live register item 43).
- **`inexistente` never enqueues either.** The code-3 arm parks an order Shopee
  no longer knows, and the synthetic doc id carries the tick's own clock, so a
  re-driver would write one new parked dead-letter document per candidate per
  week and release nothing.
- **A rate-limit error of either class ends that conta's tick**, with its
  remaining candidates counted `nao-verificavel`. There is no retry, on purpose:
  the daily quota resets at 00:00 UTC+8 and un-restricting an app that hammered
  the API is a human ticket.
- **`chamadas` can exceed `⌈candidatos / 50⌉`.** A batch refused with
  `error_not_found` falls back to one call per `order_sn`, so one refused batch
  of 50 costs 51 calls. Measured on the SG sandbox, that only happens when EVERY
  `order_sn` of the call is unknown — settle-live register item 38.
- **Never run by an agent** (root `CLAUDE.md` rule 8) — in `--live` it enqueues
  real Cloud Tasks and writes real documents.

---

## `importar:anuncio` — rehearsing the first produto write

`importarAnuncioShopee` normally runs unattended: the `importar-todos` job
drains a queue of `item_id`s through the Cloud Tasks function, ten per dispatch.
This script drives the same code from a terminal against ONE named anúncio, so
the channel's first write to `produtos` / `grupoDeVariacoes` / `categorias` /
`arquivos` — and its first write to `prodshopee` / `variashopee`, which step 5
only ever READ — is deliberate and observable instead of arriving on a queue.

It is also the only place the whole plan is printed. The importer is split
`preparar` (write-free) → `planejar` (pure) → `aplicar`, so a dry run runs the
first two halves and renders the plan the third one would execute. That is not a
re-implementation of the live path: it is the live path, minus the writer.

### 11.1 Environment

Same `.env.local` as every other script here (`dotenv -e ../../.env.local -- tsx
…`), and the same variables as §1. Step 9 adds **no** variable of its own —
what it adds are three fields read off the **integração document**, and the
preamble prints all three because each one silently disables a leg:

| field on `integracao/{id}`  | what its absence does                                                                                                 |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `tabelaNormalOuterRef`      | `(nenhuma — sem preço)` — no price is written anywhere, on the parent or on any child                                 |
| `tabelaPromocionalOuterRef` | printed, and printed as **`NUNCA escrita — #803`**: the import never writes the promotional table even when it is set |
| `depositoOuterRef`          | `(nenhum — sem estoque)` — the estoque leg skips with one log line                                                    |

The preamble goes to **stderr** and leads with the mode
(`modo: DRY-RUN — não grava nada` / `modo: LIVE — VAI GRAVAR`), then the
project, the database, the raw `SHOPEE_SANDBOX`, the integração, the `item_id`,
the resolved Shopee environment, the shop id and those three refs — read all of
them before you let it continue. A conta connected by MAIN ACCOUNT has no
`shop_id`, so nothing can be signed; the script says so and exits `1` rather
than printing a stack.

### 11.2 Dry run first — always

```bash
pnpm --filter @delfrance/shopee-app importar:anuncio --integracao int-1 --item 2500139861
```

⚠️ **A dry run is not offline.** It reads Firestore _and_ calls Shopee — always
one `get_item_base_info`, then `get_kit_item_info` for a `tag.kit` listing or
`get_model_list` for a `has_model` one, never both — and spends the same
rate-limited calls a live run does. What it skips is exactly the writing. That
property is **structural**, not a promise: `prepararImportacaoShopee`'s call
graph contains no writer, no bucket and no fetch, and a test drives it with a
FakeDb that throws on every write verb.

The usage the script itself prints (`--help`, answered before any dynamic
import, so it touches no environment, no Firestore and no Shopee):

```
Importa UM anúncio da Shopee para o catálogo do ERP, pelo caminho real do step 9.

  pnpm --filter @delfrance/shopee-app importar:anuncio \
    --integracao <integracaoId> --item <item_id> [opções]

Obrigatórios
  --integracao <id>   documento da integração Shopee (ex.: int-1)
  --item <item_id>    o anúncio da Shopee, só dígitos (ex.: 2500139861)

Opções
  --dry-run           lê, resolve e PLANEJA, sem gravar nada. É o PADRÃO.
  --live              GRAVA: roda o importador de verdade (produto, variações,
                      grupos, categorias, vínculos, estoque, preço e fotos) e
                      depois relê o produto.
  --project <id>      sobrescreve FIREBASE_PROJECT_ID antes de abrir o admin.
  --json              imprime o mesmo resumo redigido em JSON no stdout
                      (o cabeçalho vai para o stderr).
  --help, -h          mostra esta ajuda e sai com 0, sem abrir o Firestore
                      nem chamar a Shopee.
```

| flag                | meaning                                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--integracao <id>` | **required** — the Shopee integração document. A conta that is missing, inactive or of another tipo fails HERE, in `loadShopeeContext`, rather than at Shopee |
| `--item <item_id>`  | **required** — digits only. `2500139861`, never a URL and never a `model_id`                                                                                  |
| `--dry-run`         | the **DEFAULT**                                                                                                                                               |
| `--live`            | runs the real importer and then re-reads the produto                                                                                                          |
| `--project <id>`    | overrides `FIREBASE_PROJECT_ID` before the admin app resolves it                                                                                              |
| `--json`            | the same REDACTED summary as one parseable document on stdout, preamble on stderr                                                                             |
| `--help`, `-h`      | prints the usage and exits `0`, ahead of every validation and before any dynamic import                                                                       |

⚠️ A bare `--` is refused, and no command in this file carries one (see the note
at the top).

### 11.3 What to read in the output

Five blocks: the produto, preço and estoque, the variations, the grupos, and
categoria/vínculos/fotos — plus a sixth, the component table, when the listing
is a kit.

| line                                          | what it tells you                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `produto … criar/atualizar id=… kit=…`        | the deterministic id, and whether this run mints or merges. The id is `sha256("shopee\|<integracaoId>\|<item_id>")` — the same anúncio under a different integração is a DIFFERENT produto, on purpose.                                                                                                                                                                                                             |
| `campos do produto` / `campos de extraData`   | the exact key set a merge would carry. On an UPDATE this is the fill rule at work: only absent fields are filled, except the small `sobrescreverDadosProduto` carve-out.                                                                                                                                                                                                                                            |
| `descrição` / `tax_info`                      | **counts and field NAMES only.** The description's characters are counted and the `tax_info` values are never rendered — the summary is an allow-list, so it is safe to paste into an issue. Keep it that way if you extend it.                                                                                                                                                                                     |
| `preço … (nenhum) motivo=<token>`             | why no price would be written: `opcao-desligada`, `sem-tabela`, `pai-com-filhos`, `sem-price-info`, `moeda-nao-brl`, `valor-abaixo-do-minimo`. On the SG sandbox this is normally `moeda-nao-brl` — see §11.5.                                                                                                                                                                                                      |
| `propagar preço … sim/não/—`                  | the `propagatePriceToChildren` this run would WRITE (CREATE, or a produto with no children): `sim` = one price across models, the parent carries it; `não` = they differ or one is unpriced; `—` = none written.                                                                                                                                                                                                    |
| `estoque … (nenhum) motivo=<token>`           | the same shape for stock. A parent that owns children never carries one.                                                                                                                                                                                                                                                                                                                                            |
| `### variações (N models → …)`                | `criar` / `existentes` / `semLink`. A `semLink` row is a `model_id: 0` child: the produto is created, the `variashopee` link is not, and that is the wire's answer rather than a failure.                                                                                                                                                                                                                           |
| the per-model rows                            | `criar` / `atualizar` / `sem mudança`, the child's own id, and its own `link` and `estoque`. A re-import of an unchanged listing should read `sem mudança` on every row.                                                                                                                                                                                                                                            |
| `### grupos de variações`                     | `novo` / `match + patch` / `match` per grupo. `match` with no patch on a second run is the `linksVariacoesShopee` merge proving it does not churn.                                                                                                                                                                                                                                                                  |
| `categoria …`                                 | the root-first path, or `(nenhuma — id desconhecido ou opção desligada)`. No API call is made: the chain comes from step 10's cached tree.                                                                                                                                                                                                                                                                          |
| `prodshopee` / `variashopee`                  | `CRIAR` vs `MERGE`, per document. Nothing is ever deleted, so a `MERGE` over a link you did not expect is information, not damage. The parent may also read `ADOTAR RASCUNHO` (#1911, P5): the listing is the one a draft's UNCERTAIN create made (attempt evidence + `create_time` inside its window), and the live write adopts that draft — or, when the evidence is gone by then, creates a fresh link instead. |
| `fotos … no anúncio · já em cache · a baixar` | counts only; the image URLs are deliberately omitted. `já em cache` is the `externalIds` hit — a second run should download nothing.                                                                                                                                                                                                                                                                                |
| `### kit — componentes (R/N resolvidos)`      | the K1 table. `R < N` means the kit is REFUSED — see §11.5.                                                                                                                                                                                                                                                                                                                                                         |

### 11.4 The live run

```bash
pnpm --filter @delfrance/shopee-app importar:anuncio --integracao int-1 --item 2500139861 --live
```

`--live` runs `importarAnuncioShopee` (or `importarKitShopee`) for real and then
re-reads the produto, so the last block of the output is what Firestore actually
holds rather than what the plan intended. The writes happen in ONE order —
taxonomia → categorias → the guarded price patch → produto → extraData →
estoque → the parent link → each child → `filhoUnicoId` → photos — and two of
those placements are load-bearing: taxonomia is first because a lost grupo race
must refuse the item before any produto exists, and the price patch precedes the
produto merge because the merge bumps `updateTime` and would invalidate the
price precondition we are about to assert.

⚠️ **A lost race is answered by re-planning, exactly once.** Both guarded writes
fail loudly on a concurrent winner; the importer then re-reads and re-plans the
whole item against a fresh memo rather than re-applying a patch that would write
the loser's values over the winner's. A second loss ends the item as
`taxonomia-em-conflito`, with no PRODUTO written — a `grupoDeVariacoes` this item
created or patched before the losing write does survive, which the CLI says out
loud on that motivo.

Exit `0` on any DRY RUN, including a BLOCKED plan — there a refusal is an answer
and it prints as `bloqueado: <motivo>`. ⚠️ Under `--live` a refusal is **not**
caught: it takes the error path, prints `❌ ShopeeImportBlockedError (<motivo>)`
and exits `1`, like any other throw. Every failure is described by CLASS and
never by payload.

### 11.5 Caveats you should expect to see (none of these is a bug)

- **The sandbox shop is SGD, so a rehearsal imports NO price.** The import takes
  only the first **BRL** `price_info` entry, so the plan prints
  `preço … (nenhum) motivo=moeda-nao-brl`. Measured on the sandbox, not assumed.
  It is the currency rule working; a BR shop is the only place the price leg can
  be observed at all.
- **`tax_info` is absent on a non-BR shop**, so the summary prints
  `tax_info … ausente · campos: —`. The fiscal block is a BR-only answer;
  `need_tax_info` is sent on every call regardless.
- **`standardise_tier_variation[]` comes back all-zero outside Fashion.**
  Measured: `variation_id: 0` and every `variation_option_id: 0`, with no
  `variation_group_id`. `0` means CUSTOM, so outside Fashion only the NAMES
  identify a tier or an option — which is why the grupo rung falls through to an
  exact-name match instead of a `shopee-<id>` document.
- **`weight` arrives as a STRING** (kilograms). `'1,1'`, `'0'` and `''` all map
  to `null` rather than to a default — an invented weight is worse than an
  absent one, because freight would quote against it.
- **A `gtin_code` of `"00"` means ABSENT** and is dropped; `'0'` and `'000'` are
  kept, because they are values somebody typed.
- **A kit prints no stock at all.** A kit produto's stock is its components',
  so no estoque row is written for it in either mode.
- **A kit on a fresh catálogo is REFUSED** — `bloqueado:
kit-componente-nao-vinculado`, printed together with the component table so
  you can see exactly which component has no produto yet. Import the components
  first and run the same command again; **run it twice** is the procedure, not a
  workaround. The mass-import job avoids it by draining `filaKits` LAST.
- **A `has_model` listing has no `price_info` on the item itself** — it is on
  every model. The parent therefore prints `motivo=pai-com-filhos` (`sem-tabela`
  when the conta has no tabela normal) and each child carries its own price.
  Measured on the sandbox; no model there is priced
  in BRL, so the `propagar preço` line (added after that measurement) reads `—`
  by the family rule. A BRL shop differs only when the run CREATES the parent or
  the parent is a produto with no children yet: one price across the models ⇒
  the parent carries it and prints `sim`; `não` when they differ or one is
  unpriced (`motivo=pai-com-filhos`); `—` when none is priced, or a price option
  (on a produto with no children, either of the two) or the tabela is missing. A
  re-import of a parent that already has children never writes it a price or the
  flag (`—`). The dry run plans a CREATE; a live run whose create collides with
  an unlinked document of an earlier attempt decides it as a produto with no
  children instead, or writes nothing more when that document has one.
- **The categoria leg is skipped when the category id is unknown to the cached
  tree**, printing `(nenhuma — id desconhecido ou opção desligada)` and one
  warn. Nothing fails: a category tree is a cached read, and an import that
  blocked on it would be worse than an unlinked categoria that says so once.
- **A second run should write almost nothing** — every model `sem mudança`,
  every grupo `match`, `fotos … a baixar 0` — and that is the idempotence check
  worth doing before any live run against a real catalogue.
- **Never run by an agent** (root `CLAUDE.md` rule 8) — in `--live` it writes
  real produtos, real links and real files into Storage.

---

## `publicar:anuncio` — rehearsing the first listing WRITE

Every script above this one either READS Shopee or writes the ERP. This one is
the first that writes **Shopee**: `--live` creates or updates a real listing on
a real marketplace, visible to real buyers. `publicarAnuncioShopee` normally
runs from the `publicar` route; this script drives the same code from a terminal
against ONE named produto, so the channel's first `add_item` is deliberate and
observable instead of arriving on an HTTP call nobody was watching.

It is also where the whole plan is printed. The publisher is split `preparar`
(write-free) → `planejar` (pure) → `aplicar`, so a dry run runs the first two
halves and renders what the third would send. That is not a re-implementation of
the live path: it is the live path, minus the writer. The reasoning behind every
line it prints is `lib/shopee/anuncios/README.md`.

Since step 19 it is also how the first **native Shopee kits** get created (§12.6).
Both modes go through ONE entry point, `anuncios/publicarShopee.ts`: the
dispatcher reads the produto and the conta's links once and picks the arm — step
11's ordinary listing, or a kit arm — so the dry run and `--live` always address
the SAME listing.

### 12.1 Environment

Same `.env.local` as every other script here (`dotenv -e ../../.env.local -- tsx
…`), and the same variables as §1. Step 11 adds **no** variable of its own —
what it needs are three fields on the **integração document**, and each one
silently disables a leg:

| field on `integracao/{id}` | what its absence does                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------- |
| `operacaoOuterRef`         | `tax_info` is omitted with `motivo=sem-operacao` — the listing publishes with NO fiscal block             |
| `tabelaNormalOuterRef`     | the produto reads as priceless and the plan is BLOCKED with `sem-preco` / `filho-sem-preco`               |
| `depositoOuterRef`         | the available stock reads as `0`, which a shop with a stock minimum refuses as `estoque-abaixo-do-minimo` |

⚠️ **The shop must be authorized.** A conta connected by MAIN ACCOUNT has no
`shop_id`, so nothing can be Shop-signed: the script prints an instruction and
exits `1` rather than a stack. That is a legitimate state, not a bug.

⚠️ **This CLI writes on the real marketplace**, so the project the environment
points at decides which shop you are publishing to. Read the preamble — mode,
project, database, `SHOPEE_SANDBOX`, the integração, the produto — before you let
it continue, exactly as in §1.

### 12.2 Dry run first — always

```bash
pnpm --filter @delfrance/shopee-app publicar:anuncio --integracao int-1 --produto prod-1
```

⚠️ **A dry run is not offline, and it is not free.** It reads Firestore, calls
`get_item_limit`, the category tree and `get_channel_list` — and **it uploads the
pictures**. The `add_item` body needs real `image_id`s to be a body at all, so
the photo resolver runs for real; the cost is paid ONCE, because every id lands
in `arquivos.externalIds` and the next pass reuses it. What a dry run never does
is WRITE Firestore or create a listing, and that property is **structural**:
neither `prepararPublicacao` nor `planejarPublicacao` has a writer anywhere in
its body, proved by a FakeDb that throws on every write verb.

The usage the script itself prints (`--help`, answered before any validation and
before the first dynamic import, so it touches no environment, no Firestore and
no Shopee):

```
Publica UM produto do ERP como anúncio na Shopee, pelo caminho real do step 11 —
ou, para um kit virtual, como KIT NATIVO da Shopee (step 19).

  pnpm --filter @delfrance/shopee-app publicar:anuncio \
    --integracao <integracaoId> --produto <produtoId> [opções]

Obrigatórios
  --integracao <id>   documento da integração Shopee (ex.: int-1)
  --produto <id>      o produto PAI do ERP (nunca uma variação)

Opções
  --link <docId>      o vínculo prodshopee a usar, quando o produto tem mais de um
  --categoria <id>    category_id folha, só dígitos. Só é usado quando o vínculo
                      NÃO tem categoria; nunca sobrescreve a armazenada. Num kit
                      nativo é ignorado: a categoria vem do componente principal.
  --status UNLIST     publica pausado. O padrão é NORMAL (à venda). Num kit
                      nativo vale na CRIAÇÃO (add_kit_item com «unlisted»)
                      e é ignorado numa republicação.
  --dry-run           lê, resolve as fotos e PLANEJA, sem escrever. É o PADRÃO.
  --live              PUBLICA DE VERDADE na Shopee e grava os vínculos.
  --project <id>      sobrescreve FIREBASE_PROJECT_ID antes de abrir o admin.
  --json              imprime o mesmo resumo redigido em JSON no stdout
                      (o cabeçalho vai para o stderr).
  --help, -h          mostra esta ajuda e sai com 0, sem abrir o Firestore
                      nem chamar a Shopee.

Kit nativo da Shopee (step 19)
  --principal <id>    o componente PRINCIPAL do kit (o id do produto componente
                      no ERP). Obrigatório ao CRIAR um kit cujos componentes vêm
                      de mais de um anúncio da Shopee: ela copia dele categoria,
                      atributos e marca, e não deixa trocar depois. Num kit que
                      já existe ele só é COMPARADO com o principal lido da Shopee.
  --recriar           cria um kit NOVO com a composição do ERP e só então exclui
                      o kit antigo. Exige --link <o vínculo do kit antigo>.
  --converter-em-kit  troca o anúncio COMUM deste produto por um kit nativo novo.
                      O anúncio comum fica INTOCADO na Shopee e continua recebendo
                      estoque e preço até ser excluído no Seller Centre (depois,
                      rode reverificar:anuncio com o --link dele).
  --recriar e --converter-em-kit não andam juntos.
  Sem nenhuma das duas, o ERP escolhe sozinho: cria o kit quando o produto é
  «É kit» + «É kit virtual» e não tem anúncio vivo nesta conta, e atualiza o kit
  nativo que já existe.
  ⚠️ NUNCA rode um comando de kit enquanto outra execução dele ainda estiver
  viva: o add_kit_item não é idempotente, e duas execuções ao mesmo tempo podem
  criar dois kits com o mesmo SKU. Se a resposta for INCERTO, espere e rode o
  comando exatamente como ele foi impresso.

Rascunho (#1911)
  --link <rascunho>   publica um RASCUNHO da aba Shopee: o ERP trava o rascunho
                      antes de ler o conteúdo, só envia o add_item enquanto a
                      trava vale, e recusa (sem enviar nada) quando outra
                      execução está publicando, quando a última tentativa pode
                      ter criado o anúncio e a busca pelo SKU não decide, ou
                      quando a conta já tem anúncio ou rascunho deste produto.
                      Antes do PRIMEIRO add_item do rascunho o ERP procura na
                      loja um anúncio com o SKU do produto: sem vínculo, importe-o
                      (importar:anuncio) em vez de criar outro; vinculado a OUTRO
                      produto, dê a um dos dois um SKU próprio. Nenhuma flag passa
                      por cima dessa busca.
  --confirmar-segundo-anuncio
                      confirma que este rascunho pode virar um SEGUNDO anúncio
                      do produto nesta conta (a Shopee pode tratar duplicata
                      como spam). Só vale no --live; nunca passa por cima de
                      outro vínculo que esteja sendo publicado.
  --confirmar-criacao-incerta
                      depois de uma criação INCERTA (o add_item pode ter
                      criado o anúncio), o ERP procura o anúncio pelo SKU antes
                      de enviar de novo. Esta flag confirma que você conferiu
                      no Seller Centre, e só vale em DOIS casos: a tentativa
                      foi enviada sem SKU (não há busca), ou o anúncio achado
                      já está vinculado no ERP e é um segundo anúncio feito de
                      propósito. Nunca pula a busca de um produto com SKU, nem
                      uma busca ambígua ou incompleta, nem um SKU que mudou
                      depois da tentativa. Só vale no --live.
  Sem --link, quando a conta ainda não tem NENHUM vínculo deste produto (nem
  anúncio, nem rascunho), o --live de um anúncio comum cria primeiro um
  RASCUNHO (o vínculo onde a trava e a memória de uma criação incerta moram) e
  publica esse rascunho. Com um anúncio vivo, sem --link ATUALIZA esse anúncio.
  Se o rascunho criado for recusado antes do envio, ele FICA: conta como
  vínculo Shopee (bloqueia a exclusão do produto) até ser publicado com
  --link <rascunho> ou descartado, e a próxima execução sem --link pede o
  --link dele.
```

| flag                          | meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--integracao <id>`           | **required** — the Shopee integração document. A conta missing, inactive or of another tipo fails HERE, in `loadShopeeContext`                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `--produto <id>`              | **required** — the **PARENT** produto. A child is refused by the dispatcher (`produto-e-filho`) before any Shopee call; a native kit is published through the kit arms (§12.6)                                                                                                                                                                                                                                                                                                                                                                      |
| `--link <docId>`              | optional — which `prodshopee` link to use when the produto has more than one; **required with `--recriar`** (the OLD kit's link). A `linkDocId` belonging to another conta resolves to nothing and the script exits `1`. Without it the dispatcher picks — never a superseded link (§12.6)                                                                                                                                                                                                                                                          |
| `--categoria <id>`            | optional — **digits only, and never trimmed**: `' 100017'` is refused rather than repaired. Used ONLY when the resolved link carries no `category_id`; it never overwrites one. Ignored on a native kit (the category is the main component's)                                                                                                                                                                                                                                                                                                      |
| `--status`                    | `NORMAL` (default) or `UNLIST`, **exactly** — no case fold and no alias, so `unlist` is refused. On a native kit it is USED by a create (`add_kit_item` with `unlisted: true`, register 305 — recriar/converter included) and ignored by a republish; a `--recriar` never deletes a kit on sale for a paused one (`kit-novo-inativo`)                                                                                                                                                                                                               |
| `--dry-run`                   | the **DEFAULT**, and redundant. ⚠️ `--live --dry-run` is **REFUSED**, never resolved by precedence                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `--live`                      | the only opt-in to a real publish                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `--project <id>`              | overrides `FIREBASE_PROJECT_ID` before the admin app resolves it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `--json`                      | the same REDACTED summary as one parseable document on stdout, preamble on stderr; `tipo` says `item` or `kit`                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `--help`, `-h`                | prints the usage and exits `0`, ahead of every validation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `--principal <id>`            | step 19 — the kit's MAIN component, as the ERP id of the component produto. Required on a kit CREATE spanning 2+ Shopee listings (`principal-obrigatorio`); on an existing kit it is only compared (`principal-diferente`). Refused on an ordinary listing (`opcao-de-kit-em-anuncio-comum`)                                                                                                                                                                                                                                                        |
| `--recriar`                   | step 19 — recreate the native kit `--link` names: the new kit FIRST, then `delete_item` on the old one. ⚠️ Without `--link` it is a usage error, so a re-run is literally the same command                                                                                                                                                                                                                                                                                                                                                          |
| `--converter-em-kit`          | step 19 — replace the produto's ORDINARY listing with a new native kit; the ordinary one is superseded, never touched. ⚠️ With `--recriar` it is a usage error: one kit action per run                                                                                                                                                                                                                                                                                                                                                              |
| `--confirmar-segundo-anuncio` | #1911 — with `--link <draft>` under `--live`: this draft may become a SECOND listing of the produto on the conta (D15). Without it, a conta that already holds a live listing or another draft of the produto refuses `SHOPEE_RASCUNHO_CONTA_JA_TEM_ANUNCIO`; it never overrides a sibling link that is being published (§12.7). Does not imply `--live`                                                                                                                                                                                            |
| `--confirmar-criacao-incerta` | #1911 P5 — under `--live`, after an UNCERTAIN create (§12.7): you checked Seller Centre. Honoured for EXACTLY two look-up verdicts — `criacao-incerta-sem-sku` (the attempt was sent with no SKU, so there is nothing to search by) and `criacao-incerta-ja-vinculada` (the listing found is already linked in the ERP, and a second one is intended). Ignored everywhere else: it never skips the search on a produto with a SKU, and never overrides an ambiguous or incomplete one, nor a SKU changed since the attempt. Does not imply `--live` |

⚠️ A bare `--` is refused, and no command in this file carries one (see the note
at the top).

### 12.3 What to read in the output

Fourteen blocks, in order. The whole rendering is an **allow-list** — named
fields only, never a raw payload — so it is safe to paste into an issue. Keep it
that way if you extend it.

| line                                                                                                                          | what it tells you                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `## O que uma publicação faria (produto …, sequência create\|update)`                                                         | whether this run would CREATE a listing or update the one the link already names. `create` on a produto you believe is published means the link is missing, not that Shopee forgot it.                                                                                   |
| `item_id … vínculo=`                                                                                                          | `novo` on a create, else the stored id, plus which `prodshopee` document decided.                                                                                                                                                                                        |
| `status … pedido=… add_item envia=…`                                                                                          | the two are DIFFERENT on purpose: a create with children always sends `UNLIST` and is re-listed after the models exist. `pedido=` is what you asked for.                                                                                                                 |
| `categoria … (folha\|nao-folha\|desconhecida)`                                                                                | the resolved id, the leaf verdict and the root-first path, or `(fora da árvore)`. A non-leaf is refused as `categoria-invalida`.                                                                                                                                         |
| `item_name` / `descrição` / `condition` / `weight` / `dimension` / `brand` / `item_sku / gtin_code` / `pre_order` / `imagens` | the body's scalar fields. The description is **counted, never rendered** (`«REDIGIDA — N caractere(s)»`), and `imagens` is a COUNT: the URLs and the `image_id`s are omitted deliberately.                                                                               |
| `### attribute_list (N)`                                                                                                      | per attribute the id, how many values and whether it is mandatory (a ROOT's flag: a filled mandatory CHILD prints `false`) — then `obrigatórios SEM valor` as NAMES, the `atributo-obrigatorio` refusal spelled out, a missing child as `filho (em pai: valor)`.         |
| `### tax_info`                                                                                                                | `bloco … ENVIADO inteiro` or `omitido (<motivo>)`, the `chaves` line always, then one `chave valor` line per field. ⚠️ **The VALUES are printed here** — unlike `importar:anuncio`, which prints keys only. A CFOP or a CSOSN is a catalogue code, not a seller's datum. |
| `### size_chart_info`                                                                                                         | what goes out: `size_chart_id N` (the template id IS printed), `size_chart — a PRIMEIRA foto da tabela` (never its `image_id`), `NADA — … RECUSADA` or `— omitido (<motivo>; foto: …)`; then `fonte`, the `tabMedi` counts and `size_chart_limit` as ADVICE. See below.  |
| `### logistic_info (N a enviar)`                                                                                              | one row per channel sent (`fee_type`, `enabled`, `is_free`) and then `pulados` with each channel's reason. A channel can appear in both lists — one says "on anyway", the other "not sent by us". With an unstamped link this is the FULL pass (§12.5).                  |
| `### tiers (N)`                                                                                                               | per grupo the `variation_id` and the group, then each option with `foto=sim\|não` and `(ocupada por modelo sem filho)` where a live model holds a position nothing of ours binds.                                                                                        |
| `### modelos (acao=…, profundidade mudou=…)`                                                                                  | `init` / `update` / `nenhuma`, the new models' `tier_index`, sku, price and stock, the re-listed ones, the skus to update, the `modelos sem filho` that are KEPT, and any `vínculos desaparecidos`.                                                                      |
| `### fotos e sequência`                                                                                                       | five counts plus one line per failure (`arquivoId — motivo`, **never** the message or the URL), and which re-list door is planned.                                                                                                                                       |
| `### passos que o --live executaria (N)`                                                                                      | the plan's own step list, numbered. It is READ from the plan, never re-listed by the renderer, so it cannot start lying about what the publisher does.                                                                                                                   |
| `### problemas: NENHUM — este produto é publicável`                                                                           | the line you are looking for. Otherwise `### problemas (N) — NADA seria enviado` and one line per problema (campo · motivo · mensagem) — a non-empty list means **nothing** would be sent, not that part of it would.                                                    |

**`### size_chart_info` (step 18)** is read off the BUILT `add_item` body, never
re-derived from the decision, so a key the mapper stops sending disappears from
the printout by itself. `enviado` is the template the tabela picked for this
conta and the listing's category, else the tabela's FIRST photo, else nothing —
and `omitido` is not an error: it says why no template (the `fonte` line's
`sem modelo: <motivo>`) and, after `foto:`, why no photo either. The one refusing
state is `NADA — a foto da tabela não subiu e a publicação é RECUSADA`: a `⛔`
line carries the problema's sentence, a line saying `--live` would answer 422 on
`size_chart_info` before any listing write follows, and the same problema is
listed under `### problemas`. The `⚠️` lines are advice and never refuse: a category that
declares the chart MANDATORY with nothing to send, a template sent to a category
that says it takes none (it goes anyway; Shopee decides), and the first photo
WITHHELD under `support_image_size_chart=false`.

**`### tiers` (#1911, D12)** prints `variation_id=0` for a CUSTOM tier, and
since #1911 a grupo with NO binding entry for this conta and leaf gets one: the
tier is named after the grupo, and every option is `0` named after its variante.
It used to be a `variacao-sem-vinculo` problema. Four grupo-level refusals remain
under `### problemas` (and two per-variante ones: the Q1 bullet below, and the one
after the list). A binding entry that
exists but cannot be read is refused ("existe mas não pôde ser lido"); fix it in
Variações. ⚠️ The
dry run plans against no live tree, so it can never show the other three (S1, S2,
S3) nor the Q1 one, and all four arrive after `update_item`, in the model leg, so
the item fields are already sent:

- On an UPDATE, `--live` refuses a custom grupo (no entry, or a stored `0`) that
  pairs with no live tier, with one of two sentences (#1911 P14b). **S1**, when
  a tier left over is CUSTOM and no STANDARD one left over is named like the grupo
  (or nothing is readable): its name matches no live
  tier through the name fold (the ends trimmed; case and inner spaces kept) —
  "…Ajuste o nome do grupo em Variações, ou o do tier no Seller Centre, para que
  os dois fiquem iguais." A grupo renamed in the ERP, or a migrated listing whose
  tier was named by the legacy app, hits it. Only a rename clears it; a re-import
  never does. **S2**, when every tier left over is STANDARD, or the grupo is
  already named like a STANDARD tier left over: "Para esta conta e a
  categoria {categoria}, o grupo "{G}" não tem vínculo com a variação padronizada
  {ids}, que o anúncio usa — … Vincule o grupo a essa variação nessa categoria em
  Variações (aba Shopee), ou importe o anúncio." Bind it in the binding editor on
  `/variacoes/[id]`, tab Shopee; a re-import helps only when its cascade lands on
  this grupo and the variantes are named like the live options.
- Since #2043 it also refuses a stored STANDARD entry whose `variation_id` no live
  tier carries (**S3**): "…Corrija o vínculo em Variações (aba Shopee): troque-o
  pela variação que o anúncio usa ou remova-o." A re-import cannot clear it,
  because the merge never overwrites a non-zero stored id and, beside another
  variation, appends nothing to the entry. When the listing uses a standard
  variation with options, swap the entry in the binding editor: remove it and add
  one for the same conta and category with that variation, in one save. Otherwise
  remove it, and the next run answers S1 or S2 by the live tier; when the tier is
  custom, also rename the grupo (or the tier in Seller Centre) so the names match
  (see `../lib/shopee/anuncios/README.md`).
- Since #1911 P14b (**Q1**, Lucas 2026-11-11) it also refuses, per variante, an
  APPEND under a stored STANDARD entry that paired BY NAME with a live CUSTOM
  tier: a used variante that holds a row of the entry but that no live option
  claims (tied to it by the import's rung 3, renamed in the ERP, or left behind by
  a Seller Centre rename of the custom option) would become a new option and its
  child's model would move onto it — "A variante "{v}" do grupo "{g}" não casa
  pelo nome com nenhuma opção do tier personalizado "{tier}" do anúncio, e o
  vínculo do grupo usa a variação padronizada {id} — … Renomeie a variante em
  Variações para o nome da opção do anúncio, ou mova as variações deste anúncio
  para outro grupo." When every tier is authored, the child's own "não tem
  posição" line follows it. ⚠️ Both exits have unstated preconditions: the rename
  works only when no other variante already claims that option (an id-`0` row
  binding it to another variante, or an earlier variante of the same name — then
  the refusal repeats naming the option itself), and the move only into a grupo
  named like the tier (else S1) where each used variante is claimed by its live
  option (else, under a custom entry, the model moves unrefused). Since Q-B
  (Lucas 2026-11-11) this refusal YIELDS when the option duplicate check would
  refuse the very option the variante would append — an earlier option of
  another variante, itself unrefused, already took its key (the same non-zero
  id, or at id `0` the same name sent — one id-`0` row binding both, say): that
  check then refuses it `combinacao-duplicada`, and since the yield asks that
  check, a yielded option is never appended unrefused. Its child is placed in
  that grupo, so it gets no "não tem posição" line THERE but meets the remaining
  model checks like any placed child (another grupo's position, price, stock).
  Otherwise this refusal speaks for each: a non-zero row two unclaimed variantes
  share, or a key only an option the check refuses on its variante key would
  have taken (one variante claiming two live options). A
  child bound to no live model (a brand-new variante, or an unlinked child whose
  live model's SKU differs) is refused the same way, although no model of it
  would move — open for Lucas (see `../lib/shopee/anuncios/README.md`).

One more `variacao-sem-vinculo` the dry run CAN show, because the plan decides it
without a live tree: a grupo whose STANDARD entry binds no option to a variante a
child uses — "A variante "{v}" do grupo "{g}" não está vinculada a nenhuma opção
da variação padronizada {id}. Corrija o vínculo em Variações (aba Shopee):
vincule a variante a uma opção dessa variação, troque o vínculo por outra
variação ou remova-o." Since #1911 P14b (#2108 point 8) the import no longer
fills that entry with rows of another variation, so a grupo bound to one variation
meets this first on a listing of another.

### 12.4 The live run

```bash
pnpm --filter @delfrance/shopee-app publicar:anuncio --integracao int-1 --produto prod-1 --live
```

⚠️ **`--live` creates a REAL listing.** Use `--status UNLIST` to publish it
paused and look at it in Seller Centre before it is for sale — that is the
rehearsal shape for a first real publish, and re-listing it later is one
`anuncio-status reativar` away. On a native kit the same flag pauses a CREATE
(`add_kit_item` with `unlisted: true` — the doc's word, settle register 305 on
the SG sandbox first; the summary's `item_status` says whether Shopee obeyed)
and is ignored by a republish. A `--recriar --status UNLIST` over a kit that is
on sale creates the new kit paused and then STOPS at `kit-novo-inativo`: the
old kit is deleted only once the new one is re-listed, and re-running `--recriar`
never re-lists it. Re-list the NEW kit first (`anuncio-status` with `acao`
`reativar`, `produtoIds [<produto>]` and the new kit's `linkDocId`, which the
warning names), then re-run the same `--recriar` (PR #1868 review).

The live printout is shorter and different on purpose: `item_id` / `vínculo` /
`sequência`, then the **read-back** (`estadoAnuncio`, `item_status`, `deboost`)
or `DEGRADOU — a segunda escrita de vínculo NÃO aconteceu` when the confirmation
read refused, `relistagem` naming which door worked, `tax_info` (`enviado` or
`omitido (<motivo>)`), `size_chart_info` (step 18 —
`enviado <id> · lido de volta <id>`, with `DIVERGE` when the read-back's id
differs from the one sent and `—` when the read-back degraded; for the photo,
`foto lida de volta: sim|não`, never the URL;
else `omitido (<motivo>)`), the violation aviso, the count of calls spent on
Shopee, and the modelos / fotos counters. Everything there comes from what Shopee
ANSWERED — the status is never echoed back from the request. ⚠️ That
`size_chart_info` echo is the instrument for register 262 (is a JSON-number
`size_chart_id` accepted on write?) — read it on the first BR publish with a
matched template.

**The exit codes.** `0` on any DRY RUN that reached a PLAN, **including a blocked
one**: a `problema` is an answer, and reading them is what the dry run is for.
`0` on `--help`. `1` on any throw, described by CLASS plus the Shopee code and
path, never by a payload. `1` when the produto is not found, or the named
`--link` belongs to another conta. `1` on a conta with no `shop_id`.
⚠️ **`1` in BOTH modes for every refusal thrown before a plan exists**: the
dispatcher's (`produto-e-filho`, `vinculos-ambiguos`, `vinculo-substituido`,
`kit-virtual-sem-kit`, the converter's, `opcao-de-kit-em-anuncio-comum`, and
#1911's two draft refusals `rascunho-em-kit-virtual` and `rascunho-nao-nomeado`
— all with ZERO Shopee calls) and a kit CREATE arm's phase A (`kit-sem-sku`,
`kit-sku-repetido`, `sem-peso`, … — Firestore only, before the first Shopee
read). The rule is "was a plan reached", not "how bad is the refusal".
⚠️ Under `--live` a refusal is not caught either, and the transcript adds `Nada
garante que nada foi criado` plus `releia com --dry-run`. ⚠️ A kit `--live`
whose `add_kit_item` outcome is **INCERTO** exits `1` too (§12.6), and so,
since #1911's P5, does an ordinary listing's create whose `add_item` outcome is
INCERTO (§12.7 — it prints the exact command to re-run). ⚠️ A
DRAFT's lock refusal (`ConflitoDeRascunhoShopeeError`, #1911) exits `1` WITHOUT
that tail: every one of them is thrown before an `add_item` that could create
the listing is sent (on the fiscal retry's second leg, the first leg was
Shopee's refusal), and its own block ends with what the run did not do (`Nada
foi enviado à Shopee por esta execução`, or `Esta execução não criou nenhum
anúncio.` for `PUBLICACAO_EXPIRADA`; §12.7).

⚠️ **"Native kit" is the whole rule, and step 12 corrected the code to match
this sentence.** `produto.ehKit` **never** refuses a publish: an ERP kit
publishes as an ordinary Shopee listing with the component-derived quantity —
the old-model kits stay ordinary until someone converts them on purpose
(`--converter-em-kit`). A NATIVE Shopee kit (`link.kitNativo === true`, or an
`ehKit` + `ehKitVirtual` produto with no live listing) is no longer refused at
all since step 19: the dispatcher sends it to the kit arms (§12.6).
`produto-e-kit` survives only as a defensive assertion of the item planner — a
kit that slipped past the dispatcher, which is a defect of the ERP.

### 12.5 Caveats you should expect to see (none of these is a bug)

- **THE DRY RUN UPLOADS ITS PICTURES** — and the tabela de medidas' FIRST photo
  when no template matched (step 18: `size_chart` is an `image_id` too). Said
  again because it surprises everyone: the body needs real `image_id`s. Paid
  once, cached on the arquivo.
- **`ShopeePublishRejectedError (fotos)` with one `size_chart_info` problema**
  under `--live` (step 18): the tabela's first photo did not upload, and the
  publish is REFUSED rather than sent without the chart. No listing and no link
  were written — it is thrown before the link read; the pictures the photo pass
  uploaded stay cached on their arquivos, as on every run. The headline says
  "Publicação recusada pela Shopee em fotos" only when Shopee refused the
  upload; a failed download or a skipped file reads "Publicação interrompida em
  fotos" and the problema says to try again. The dry run shows the same state as
  `NADA — … RECUSADA`.
- **`tax_info` omitted with `motivo=sem-operacao`** on a produto whose conta has
  no `operacaoOuterRef`, or whose operação has no rule matching the produto. The
  block is whole or absent — there is no partial `tax_info`.
- **`taxInfoOmitido: 'recusado-incompleto'`** after a live run means Shopee
  refused the block as incomplete and the publisher retried the SAME call ONCE
  without it. The listing published; the fiscal block did not.
- **`logistica-sem-canal`** on a shop whose only enabled channel needs a
  `size_id` the produto has none of (`SIZE_SELECTION`). A shop with no usable
  channel cannot publish, and that is Shopee's rule, not ours.
- **A link with no `logisticaGravadaEm` ignores its stored list** (#2015). That
  is every migrated link, and every staging link written before #2015. The
  `### logistic_info` block then prints the FULL pass: every fitting channel,
  with `is_free` from the produto flag. Its `pulados` read exactly like "no size
  stored", and nothing in the output says the stored list was ignored. To keep
  the listing's Seller Centre logistics, run
  `pnpm --filter @delfrance/shopee-app importar:anuncio --integracao <conta> --item <item_id> --live`
  first (§11), then dry-run again.
- **`logistica-nao-confirmada`** (#2015): a compulsory `SIZE_SELECTION` /
  `CUSTOM_PRICE` channel's size or fee sits only in such an unstamped list. Run
  that same import for the `item_id` named in the sentence, then publish again.
  A draft, a `removido` link or kit-criar gets `logistica-sem-canal` instead.
- **`logistica-sem-valor-gravado`** (#2099, CPY-4): the same compulsory channel,
  with NO usable size or fee for it in that unstamped list (absent, unreadable,
  only another channel's, or no list at all). The sentence names the channel as `«nome» (id)` (the id
  alone when the shop gives it no name) and the `item_id`. If the value is set in
  Seller Centre, run that same import and publish again; if not, set it there
  first. The import runs at the schema defaults, so it also re-prices that
  listing's produto (or its children) from Shopee (`sobrescreverPreco: true`) and
  appends the listing's photos the produto's current `fotos` lack (a photo removed
  from the produto comes back). A draft, a `removido` link or kit-criar gets
  `logistica-sem-canal` instead, as above.
- **The ≥ 5 s wait looks like a hang** between `add_item` and the tier leg on a
  create with children. It is `esperar(5000)`, and it is deliberate: Shopee
  needs the item to settle before `init_tier_variation`.
- **The parent's price and stock are ignored once models exist.** They ride the
  create because the body requires them, and the models replace them inside the
  same sequence.
- **`estoque-abaixo-do-minimo`** names a band you did not choose: the shop's own
  `stock_limit.min_limit`. The sandbox shop's minimum is **2**, measured — so a
  produto with one unit available is refused, and Mercado Livre accepting `0`
  here is not evidence about Shopee.
- **A re-list refused with `error_set_normal_unlisted_item`** falls back to
  `update_item {item_status: 'NORMAL'}`. Two documented doors, one literal
  ordering them; seeing the second one used is information, not a failure.
- **`modelos sem filho`** is a live model with no ERP child. It is **KEPT** in
  every list, because an omitted model is a DELETED model at Shopee.
- **The model plan on an UPDATE path is PROVISIONAL in a dry run.** `preparar`
  reads no `get_model_list`, so the printed leg is reconciled against an unknown
  live tree; the live run re-derives it from a FRESH read. Stated in the module
  header too.
- **A dry run over an existing listing prints the CREATE body's fields** —
  `item_status`, `seller_stock` and `pre_order` included — because `criar` is
  always the complete body and `atualizar` is the field-wise subset of it. The
  header line tells you which sequence would actually run.
- **Never run by an agent** (root `CLAUDE.md` rule 8) — in `--live` it publishes
  on a real marketplace, and in either mode it uploads pictures to Shopee.

### 12.6 Native kits (step 19)

The same command creates and maintains a NATIVE Shopee kit (`add_kit_item`). The
dispatcher picks the arm from the produto and this conta's links, with no Shopee
call; the reasoning is `lib/shopee/kits/README.md`.

| the conta holds, for this produto                  | no kit option                                                  | `--recriar` (with `--link`)                      | `--converter-em-kit`                                           |
| -------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------- |
| one live native-kit link                           | `kit-atualizar` — the republish                                | `kit-recriar` on the named old kit               | `ja-e-kit-nativo` (nothing to convert)                         |
| a live ORDINARY listing                            | step 11's item arm (step 11's lexically-first pick, unchanged) | `opcao-de-kit-em-anuncio-comum`                  | `kit-converter` — the new kit, the ordinary listing SUPERSEDED |
| no live listing, produto «É kit» + «É kit virtual» | `kit-criar` — the FIRST create                                 | `kit-recriar` on a removed or superseded old kit | `converter-sem-anuncio-comum`                                  |
| two live native-kit links                          | `vinculos-ambiguos` — name one with `--link`                   | `kit-recriar` on the named one                   | `vinculos-ambiguos`                                            |

- **`kit-criar`** — phase A (Firestore only) refuses first: a SKU that is
  missing, padded with spaces, or shared with another root produto (step 9's
  import finds the kit by it); name, description, weight, dimensions; no
  sellable child, more than 9 children, or more than one variation axis. Then
  the **duplicate-SKU scan** (`get_item_list` + `get_item_base_info`): any
  Shopee kit already carrying this SKU refuses `kit-ja-existe-na-shopee` —
  **import it** with `importar:anuncio` instead of creating another.
  `--principal` is required when the components come from 2+ Shopee listings.
- **`kit-atualizar`** — never scans, and never refuses for a recipe reason:
  Shopee freezes a kit's components and quantities, so a composition the ERP
  changed is the warning `receita-divergente` (and the aviso stays open) — run
  `--recriar` to apply it. It also completes a create that was interrupted.
- **`kit-recriar`** — creates the new kit FIRST and deletes the old one only
  when the new one reads live, carries the ERP's composition and is newer;
  otherwise it warns and leaves the old one untouched. Re-running the SAME
  command resumes from wherever it stopped.
- **`kit-converter`** — for an old-model kit: the native kit becomes the
  listing the ERP publishes to; the ordinary listing stays live on Shopee and
  keeps receiving stock (step 12) and price (step 13) until you delete it in
  Seller Centre and run the `reverificar:anuncio` command the summary prints
  (§18).

**Drafts (#1911).** A link with no `item_id` (and no `kitNativo: true`) is a DRAFT, never a row of the
table above: an unnamed publish never picks one, so the live listing wins
whatever the doc ids. When the conta holds nothing but drafts, an ordinary
produto refuses `rascunho-nao-nomeado` (exit `1`; name one with `--link`), while
a kit-virtual produto still answers `kit-criar` and leaves the draft alone.
`--link <draft>` is how a draft is published — a first create — and on a
produto that publishes as a native kit it refuses `rascunho-em-kit-virtual`.
Depth: `lib/shopee/kits/README.md`.

**A `--live` create with no link mints a draft first (#1911, P5).** When the
conta holds NO link of the produto at all, the live run first creates a draft
(brand `0` — "Sem marca", the old default byte for byte — plus `--categoria`
when given) through the draft route's own create, then publishes THAT draft
under its lock, so an uncertain outcome has a document to live on. The dry run
mints nothing. A refusal before the send leaves the draft behind, and the next
unnamed run answers `rascunho-nao-nomeado`: name it with `--link`. ⚠️ Until
then the leftover draft counts as a Shopee link for the produto delete guard
(`deleteProdutoCascade` in `packages/data`, and `findProdutoReferences` for a
variation's child delete in `apps/web`: "vinculado(a) a anúncio(s): Shopee").
Discard it with «Descartar» in its block on the produto's Shopee tab (#1911
P10), or `POST …/rascunho/descartar` with
`{integracaoId, produtoId, linkDocId, base}` (`base` required); until P10 is in
the `apps/web` deployed on the project you run against (staging: batch B's
first staging web deploy; production: #1998 step 4's web rebuild) the route is
the only discard, so do not run a no-link `--live` there before it. The draft
also FIXES the title and category it was minted with: a later `--categoria` or
a renamed produto does not change them (the CLI says so beside a `categoria-invalida` /
`nome-fora-da-faixa` refusal); edit it in the draft's editor on that tab, or
through `…/rascunho/atualizar`. If a link
of the produto appears between the dispatcher's read and the mint's (another
run, the import), the run answers 409 `SHOPEE_RASCUNHO_CONTENCAO` with nothing
sent — run it again. A produto missing, with no usable `nome`, or refused by the
dispatcher (a child, a native kit) mints nothing — its own refusal comes first.

**This CLI publishes a draft; it never edits or discards one (#1911, P4).**
Those belong to the draft route — `POST …/rascunho`, `…/rascunho/atualizar`,
`…/rascunho/descartar`, all `PERM.integracao.write`, zero Shopee calls, and the
routes the produto's Shopee tab calls (#1911 P10) — whose
every answer is in `lib/shopee/anuncios/README.md` ("A draft is created, edited
and discarded through the draft route"). Its discard is this app's ONE
`prodshopee` delete, of a draft only, so §11.3's "nothing is ever deleted" still
holds for every link the import touches. A draft that answers
`SHOPEE_RASCUNHO_CRIACAO_INCERTA` (§12.7) is discarded only on the operator's
attestation (`confirmarCriacaoIncerta: true`) that Seller Centre holds no such
listing, or holds it already linked in the ERP — one with NO link is imported
instead (give it the produto's SKU first), which normally adopts the draft; if
the import makes a separate link instead (no readable attempt window, two
adoptable drafts, an unknown `create_time`, the SKU on two produtos), the
listing is then linked in the ERP and the draft is discarded with the
attestation.

**The kit dry run** prints `## O que um kit nativo faria (produto …, arma …)`:
the target link and its live `item_status`, `item_sku`, the variations and
their axis, the main component, the kit bands (`servidos` or `indisponíveis
neste host`), the duplicate-SKU scan with its pages and calls (`não roda` on a
republish), `kit novo` (`CRIAR`, `COMPLETAR o kit … já vinculado` — nothing is
created — or `RECUSADO`); then the `add_kit_item` body a create would send
(title, the description COUNTED, the pictures COUNTED, weight, dimension,
channels, the tier's options, and per model its `tier_index`, SKU, price and
components as `item/modelo ×qtd`, the main one marked) — or the planned models,
or for a republish the `update_kit_item` content; then the photo counts (`não
resolvidas` when nothing would be sent: no picture was uploaded), the warnings
and the problems. It never calls `add_kit_item`, `update_kit_item` or
`delete_item`.

**The kit live run** prints `## O que o kit nativo fez na Shopee e no ERP`: the
arm and its outcome (`criado`, `retomado`, `atualizado` or `incerto`), the
`item_id` and the link, the read-back, the models bound / appended / without a
child, the old listing (`EXCLUÍDO na Shopee`, `SUBSTITUÍDO — continua vivo na
Shopee`, `INTOCADO`), the recipe-aviso resolutions, the Shopee calls, and every
warning with its code.

⚠️ **`INCERTO`** — `add_kit_item` failed in a way that does not prove nothing
was created. NOTHING was written in the ERP, and the command exits `1`. The
block prints Shopee's answer, the sentence (wait 4 minutes, then run exactly the
same command: if the kit exists the ERP refuses with "importe-o" and
`importar:anuncio` links it; otherwise it creates it) and the command itself,
with your `--project` and `--live`. Copy THAT line: after a recriar or a
converter, a plain publish is a different action.

⚠️ **Never run a kit command while another run of it is still alive.**
`add_kit_item` is not idempotent, and two concurrent runs can create two kits
with one SKU; the next create-arm run refuses listing both, and you delete one
in Seller Centre (register 303).

⚠️ **On the SG sandbox** both kit summaries say `sandbox SG: preço em SGD num
campo BRL`: the kit's prices are the ERP's reais, sent into an SGD shop.

### 12.7 Publishing a draft under its lock (#1911)

`--live --link <draft>` is a draft's FIRST create, and it runs under the
publish lock the `publicar` route takes (the mechanism and every way out:
`lib/shopee/anuncios/README.md`, "A draft's first create runs under a LOCK").
The script hands down a LIVE clock (`aoVivo.agora`, read again before EACH
`add_item` leg) and NO request deadline — a terminal has no platform ceiling,
so the lock's own expiry (300 s from the reservation) is the only bound. The
photo pass counts against it: a run that is still uploading pictures when
fewer than 30 s of the lock remain stops BEFORE `add_item` with
`SHOPEE_PUBLICACAO_EXPIRADA`, and the re-run reuses the cached `image_id`s. A
republish of a listing, and a dry run, take no lock.

A refusal prints `❌ ConflitoDeRascunhoShopeeError (<code>)` — or
`❌ RecusaDeRascunhoShopeeError (<code>)` when the no-link mint itself was
refused (same codes; e.g. a racing draft ⇒ `CONTA_JA_TEM_ANUNCIO`) — then `rascunho`,
`código`, `aguardar … s` when waiting can help, `vínculos (N):` when a sibling
link is the cause, the sentence, and a closing line — `Nada foi enviado à
Shopee por esta execução.` for every code but `SHOPEE_PUBLICACAO_EXPIRADA`,
which closes with `Esta execução não criou nenhum anúncio.` instead: the send
gate also guards the fiscal retry's SECOND `add_item` leg, after a first one
that was sent and refused all-or-nothing; it exits `1`.

| code                                   | what happened                                                                                                                                                                                                                                                                                                                                                                       | what to do                                                                                                            |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `SHOPEE_PUBLICACAO_EM_ANDAMENTO`       | another run (the tab, or another terminal) holds this draft's lock — or held it and may still be finishing (the 240 s after it expired, only for a lock that run STAMPED before its send: one that never reached the send frees the draft the instant it expires) — or a sibling link of the conta is mid-publish or uncertain                                                      | wait `aguardar`, look at the listing, then re-run                                                                     |
| `SHOPEE_RASCUNHO_CONTA_JA_TEM_ANUNCIO` | the conta already holds a live listing or another draft of this produto (`vínculos`)                                                                                                                                                                                                                                                                                                | re-run with `--confirmar-segundo-anuncio` only if a SECOND listing is intended — Shopee may treat a duplicate as spam |
| `SHOPEE_PUBLICACAO_EXPIRADA`           | the send gate refused an `add_item` leg (the fiscal retry's second one follows a first sent and refused all-or-nothing): the lock would expire during the send, or is no longer this run's — or a look-up under the lock (ENSURE, the first create's same-SKU scan) stopped before its next Shopee read because it would not fit (batch-A review); nothing decided, nothing created | re-run (here the bound is the lock's 300 s, not the route's 180 s)                                                    |
| `SHOPEE_RASCUNHO_CONTENCAO`            | the lock write lost three times in a row to concurrent writes on the draft                                                                                                                                                                                                                                                                                                          | re-run                                                                                                                |
| `SHOPEE_RASCUNHO_JA_PUBLICADO`         | the link is no longer a draft: the listing exists                                                                                                                                                                                                                                                                                                                                   | publish it as an update (the same command)                                                                            |
| `SHOPEE_RASCUNHO_CRIACAO_INCERTA`      | the draft is uncertain and NO attempt window can be read from it (both the record and the old lock are unreadable) — since P5 the only way this code is still answered on a publish                                                                                                                                                                                                 | check Seller Centre; import the listing if it exists, then discard the draft — nothing is re-sent without a window    |

⚠️ **An `add_item` whose outcome is unknown** (a network drop, an edge page,
an unparseable answer, an `error_*` code the documented refusals do not hold)
is NOT a lock refusal. Since #1911's P5 the run prints
`### ⚠️ INCERTO — a Shopee pode ter criado o anúncio`: the `produtoId`, the
DRAFT (`trava mantida; tentativa registrada`), `aguardar` (240 s), whether the
re-send can check the SKU (`não (a tentativa foi enviada sem SKU)` when it
cannot), Shopee's code and sentence when it answered one, the sentence, and
**the command to re-run — exactly**, naming the draft with `--link`, carrying
`--status UNLIST` and `--confirmar-segundo-anuncio` when you passed them, then
your `--project`, then `--live` (never `--confirmar-criacao-incerta`: that one is
yours to add after checking Seller Centre); it exits `1` (`--json`: the same
fields plus `comandoDeRetomada`). No `falhaPublicacao` is stamped; the lock is
RE-ARMED for the 240 s wait and the attempt's start AND the SKU it sent are
recorded on the draft (`criacaoIncertaDesde`, `criacaoIncertaSku`). ⚠️ Do not
change the produto's SKU before the re-run: the search uses the SKU the attempt
SENT, and a SKU that moved since is refused. Until the wait ends the next run
answers `EM_ANDAMENTO`. After it, the next run SEARCHES before sending anything:
one `get_item_list` window from the attempt's start (− 300 s), the candidates'
base info, and the SKU the attempt sent compared through the import's fold. It then ADOPTS the
one listing the attempt made (the run continues as an update — no second
`add_item`), or sends `add_item` only after a COMPLETE search found nothing,
or refuses with one of four problems (exit `1`, nothing sent):

| problem                        | what to do                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `criacao-incerta-ambigua`      | two or more candidates, or one the search cannot decide (`item_sku` or `create_time` unreported): `importar:anuncio` the right one. Or the produto's SKU MOVED since the attempt (the sentence names both): put ONE SKU on the listing and the produto and import it, or — the listing does not exist — restore the sent SKU and re-run, or discard the draft with the attestation |
| `criacao-incerta-ja-vinculada` | a listing with the sent SKU is already linked in the ERP (to this produto or, named, another): if it IS the attempt's, discard THIS draft with the attestation (`…/rascunho/descartar` + `confirmarCriacaoIncerta`) and never publish it again; if a second listing is intended, `--confirmar-criacao-incerta`                                                                     |
| `busca-de-anuncio-incompleta`  | the walk stopped before its last page (the 20-page ceiling, or a cursor that did not advance). Re-running helps only a cursor that failed — the window never shrinks. Check Seller Centre: import the listing if it exists; if not, discard the draft with the attestation and create a new one                                                                                    |
| `criacao-incerta-sem-sku`      | the attempt was sent with no SKU, so there is nothing to search by. Check Seller Centre: if the listing exists, give it there the SAME SKU you give the produto, THEN `importar:anuncio` (it normally adopts the draft — if it links the listing apart instead, discard the draft; imported without a SKU it lands on a NEW produto); if not, `--confirmar-criacao-incerta`        |

A documented refusal (`criacaoIncerta.ts`'s closed table) releases the lock and
stamps the failure, exactly as a non-draft publish does; so does a token-step
failure (the four credential classes, thrown before any request), minus the
stamp — Shopee was never reached. ⚠️ `error_repeated_mtsku` ("A similar product
has already been uploaded") is a refusal of that table: the problem
`anuncio-semelhante-existente` carries Shopee's sentence and the CLI prints the
D15 one beside it — import the listing if it is this produto's; a second one
must differ (Shopee may treat a duplicate as spam). The dry run does not search
yet: it takes no lock and prints the plan only.

⚠️ **A draft's FIRST `add_item` looks before it creates** (#1911 P5b — Lucas,
2026-10-26). Under `--live`, after the lock and the second-listing check and
immediately before the send, the run walks the shop's listings (the native-kit
create's same-SKU scan, in its ordinary mode: up to 100 pages of
`get_item_list`, one base-info batch, the import's SKU fold — surrounding
spaces ignored, case kept) for one carrying the SKU the body sends. A produto
with no SKU skips it; a retry of an UNCERTAIN create runs the search above
instead — unless the produto's SKU changed after that search began, and then
this one runs too, on the SKU the body sends. On a large shop this is the slow
part of a first publish — one page per 100 listings plus one base-info call per 50. A refusal exits `1`, nothing
sent, the lock handed back; no flag overrides any of the three:

| problem                                 | what to do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `anuncio-existente-sem-vinculo`         | the shop already holds a listing with this SKU that no produto links (the ids are in the sentence): `importar:anuncio` it instead of creating a second one, then discard the draft. The import binds it to THIS produto only when the produto's stored SKU is exact (no spaces at the ends) and no other produto uses it — fix that first, or it creates a NEW produto                                                                                                                     |
| `anuncio-existente-de-outro-produto`    | a listing with this SKU is linked to ANOTHER produto (named): two produtos share one SKU — give one of them its own, then publish again                                                                                                                                                                                                                                                                                                                                                    |
| `busca-de-anuncio-existente-incompleta` | the walk stopped before the end (more than 10 000 listings, or a cursor that did not advance). Re-running helps only the cursor; past 10 000 listings no first create can pass — the native-kit create has the same limit. OR Shopee listed some listings but returned no data for them (the sentence names the ids): nothing was created — run it again; if it persists, check those listings in Seller Centre (the native-kit create refuses the same case as `busca-de-kit-incompleta`) |

The dry run does NOT run this search either — its summary of a create prints
`busca de SKU na loja .... NÃO rodou`, so "problemas: NENHUM" there never means
"no listing has this SKU".

---

## `enviar:estoque` — rehearsing the first quantity WRITE

`publicar:anuncio` above writes a listing. This one writes a **number on a
listing that already exists**, which is the one Shopee write an operator will
run again every day. `enviarEstoqueManualShopee` normally runs from the
`enviar-estoque` route; this script drives **the same module** from a terminal
against up to 50 named produtos, so the channel's first `update_stock` is
deliberate and observable instead of arriving on an HTTP call nobody was
watching.

It is also the only place the whole PLAN is printed. The dry run stops one step
short of the sender — `planejarEnvioEstoqueShopee` (resolve each id to its
family anchor → `buscarFamiliasShopeePorIds` over the anchors →
`quantidadesDaFamiliaShopee` → `montarTarefasDeEstoqueShopee`) plus one
`get_item_promotion` for the floor column — and renders exactly the tasks the
live path would send. That is not a re-implementation: `planejarEnvioEstoqueShopee`
is the live path's own write-free prefix, the ONE call both modes make, and the
two branches load **different modules** (`lib/shopee/estoque/enviarEstoqueCli.ts`'s
header), so the dry run cannot reach a sender even by accident. The reasoning
behind every line it prints is `lib/shopee/estoque/README.md`.

⚠️ **Both modes resolve a variação to its family anchor, and plan the family the
same way.** Before the review of PR #1948 the dry run kept its own prefix and
read the ids as typed: a variação was planned as its OWN anchor — no conta, no
listing link — so the rehearsal printed `conta-fora-do-produto` and "nothing
would be sent", while `--live`, which resolves the anchor, pushed the whole
family's stock through the anchor's listing. The divergence ran in the direction
that writes. Now a variação requested on its own prints its anchor's listing,
with a `via variação` line naming it; a variação whose anchor has no listing
prints its OWN id with `âncora=<anchorId>`; and a variação beside its own anchor
is ONE family, one `update_stock` — exactly what `--live` sends.

### 13.1 Environment

Same `.env.local` as every other script here (`dotenv -e ../../.env.local -- tsx
…`), and the same variables as §1. Step 12 adds **no variable this command
reads** — its `SHOPEE_STOCK_*` knobs belong to the nested Cloud Functions
codebase (`functions/DEPLOY.md`). What it needs are two things on the
**integração document**:

| field on `integracao/{id}` | what its absence does                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `depositoOuterRef`         | **refused**, `SHOPEE_CONTA_SEM_DEPOSITO`: with no depósito there is no quantity to derive, so the command stops rather than sending a guess |
| an authorized `shop_id`    | a conta connected by MAIN ACCOUNT can sign nothing Shop-scoped; the script prints a re-consent instruction and exits `1`, never a stack     |

⚠️ **This CLI IGNORES `SHOPEE_STOCK_SYNC_ENABLED`**, on purpose, and the
preamble prints the raw value beside that sentence
(`scripts/enviar-estoque.ts:155-160`). That variable is the master valve of the
three **scheduled** sweeps and of the `sendShopeeStock` queue; the manual push
passes `ignoreSyncFlag: true` because the button has to work before the
automatic sync is switched on. So a project with the sweeps OFF still sends from
here.

⚠️ **This CLI writes on the real marketplace**, so the project the environment
points at decides which shop receives the quantity. Read the preamble — mode,
project, database, `SHOPEE_SANDBOX`, the integração, the produto list, the valve
— before you let it continue, exactly as in §1.

### 13.2 Dry run first — always

```bash
pnpm --filter @delfrance/shopee-app enviar:estoque --integracao int-1 --produto prod-1
```

```
--integracao <id>     obrigatório — o documento da integração Shopee.
--produto <id>        obrigatório e REPETÍVEL — a âncora OU uma variação.
--reenviar-com-erro   ignora a impressão digital da última recusa, e SÓ ela.
--dry-run             É O PADRÃO.
--live                a única forma de enviar.
--project <id>        sobrescreve FIREBASE_PROJECT_ID antes de abrir o admin.
--json                resumo redigido em JSON no stdout; cabeçalho no stderr.
--help, -h            sai com 0 antes de tocar env, Firestore ou Shopee.
```

| flag                  | meaning                                                                                                                                                                             |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--integracao <id>`   | **required** — the Shopee integração document. A conta missing, inactive or of another tipo fails HERE, in `loadShopeeContext`                                                      |
| `--produto <id>`      | **required and REPEATABLE** — an anchor or a **variação**, resolved to its anchor in both modes. ⚠️ **No comma-separated form**: a comma is legal in an id. Deduped, in flag order. |
| `--reenviar-com-erro` | bypasses the per-link **skip set** and NOTHING else. A removed, banned, in-review, native-kit or id-less listing still refuses with it on                                           |
| `--dry-run`           | the **DEFAULT**, and redundant. ⚠️ `--live --dry-run` is **REFUSED**, never resolved by precedence                                                                                  |
| `--live`              | the only opt-in to a real quantity write                                                                                                                                            |
| `--project <id>`      | sets `FIREBASE_PROJECT_ID` before the admin app opens                                                                                                                               |
| `--json`              | the same REDACTED summary as one parseable document on stdout, preamble on stderr                                                                                                   |
| `--help`, `-h`        | prints the usage and exits `0`, ahead of every validation and before the first `await import(`                                                                                      |

⚠️ **The cap is 50 produtos, counted AFTER the duplicates are removed**
(`SHOPEE_ENVIO_ESTOQUE_MAX_PRODUTOS`). 51 flags naming 50 distinct produtos is
ACCEPTED; 51 distinct ones is refused by this command's own argument error, with
the usage — not by the module, which would answer a server-misconfiguration
error, the wrong sentence for a human who typed one flag too many.

⚠️ A bare `--` is refused, and no command in this file carries one (see the note
at the top).

**What the dry run calls, and what it can never call.** Firestore:
`lerEstadoEstoque`, then `planejarEnvioEstoqueShopee` — one masked `getAll` of
the requested produtos (`nome`, `paiId`), one more for the names of anchors
nobody requested, and `buscarFamiliasShopeePorIds` over the deduped ANCHORS.
Shopee: `client.getItemPromotion` chunked at `SHOPEE_ITEM_PROMOTION_MAX_IDS`. It
never reaches `enviarEstoqueManualShopee`, `processShopeeStockSendTask`,
`update_stock`, any scheduler or any Firestore write — the sender module is not
even imported on that path, a test over the script's raw text keeps it that way,
and `planejarEnvioEstoque.test.ts` pins the planning module's exact import list.

### 13.3 What to read in the output

A header, then one block per anúncio, then the skips. The whole rendering is an
**allow-list** — named fields only, never a raw payload — so it is safe to paste
into an issue. Keep it that way if you extend it.

| line                                                | what it tells you                                                                                                                                                                                                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `integração` / `solicitados` / `famílias lidas`     | what you asked for and how many family rows discovery returned — `--live`'s own two numbers. A variação sharing its anchor's family, or an anchor with no row (reported as a skip, never dropped), puts `famílias lidas` below `solicitados`.                 |
| `anúncios no plano` / `modelos no plano`            | how many `update_stock` calls a live run would make, and how many models ride in them. One call per **listing**, never per model.                                                                                                                             |
| `orçamento da task`                                 | the encoded-body budget and the warning threshold. A listing above the warning prints `⚠️ acima do aviso` on its own `tamanho` line; at 50 models a real payload is ~6 KiB against 80 KiB, so this is a drift backstop, not a bound.                          |
| `### anúncio i/N — <produtoId>`                     | one block per planned listing, under the family ANCHOR: `produto` (with its name), `via variação` (the variações you asked for that resolved here), `anúncio` (`item_id`), `vínculo` (the `prodshopee` doc), `estado`, `kit nativo`, `parte P/T`.             |
| `parte 1/1`                                         | the normal case. `1/2` means the listing's models exceeded the wire's 50-model ceiling and were split across two tasks — a listing of 51 to 100 models, or drifted link data — and safe, because a partial `stock_list` leaves the omitted models untouched.  |
| `modelos (N)` — the table                           | `model_id · produto · qtd · envia · piso · banda · clampeado`. ⚠️ `qtd` is the planner's **unclamped** number and `envia` is what would actually go — read them as a pair. `model_id 0` is the no-model listing, a real id, never "no model".                 |
| `piso` / `clampeado: piso`                          | the reserved floor `get_item_promotion` reported for that model. `clampeado: piso` means **Shopee has promised more units than you hold** and the send would be raised to the floor — the thing this column exists to show.                                   |
| `banda` — always `—` today                          | the category's `stock_limit.max`. **Nothing resolves a band on this path**, deliberately: filling it would cost one `get_item_limit` per listing. The column is the seam a future band read plugs into, so `clampeado` can only say `piso` or `nenhum` today. |
| `kit <produtoId> — a conta que produz a quantidade` | for an ERP kit, one line per component (`disponivel`, `por kit`, `limita`) and then `min =`. This is the whole arithmetic behind the number, printed rather than asserted.                                                                                    |
| `### pulos (N) — não seriam enviados`               | one line per refusal or annotation: produto, anúncio, motivo slug, the pt-BR message, `model=` / `modelos=`. A produto with no listing at all keeps the id you TYPED, plus `âncora=<anchorId>` for a variação (`--live`'s `produtos sem envio`).              |
| `### totais por motivo`                             | the same skips folded by motivo, each marked `recusa` or `aviso`. ⚠️ `clampado-na-reserva` is an **aviso**, not a `recusa` — counting `motivo !== null` as a failure reports every clamped send as one.                                                       |

⚠️ **A dry run cannot tell you what Shopee currently shows.** It prints what the
ERP would send and what the promotion read says the floor is; only a live send
plus a read-back proves what the listing now holds. And do not look for
`update_time` to confirm anything — a stock write does **not** move it
(measured, probe P5), so `get_item_list?update_time_from` can neither detect
Shopee-side drift nor confirm your write.

### 13.4 The live run

```bash
pnpm --filter @delfrance/shopee-app enviar:estoque --integracao int-1 --produto prod-1 --live
```

⚠️ **`--live` writes a REAL quantity** on a real listing, and it force-sends:
the manual path passes `ignoreSyncFlag: true`, so the master valve does not
protect you here. It also writes the link documents' eleven stock fields
through the real handler.

The live printout is shorter and different on purpose: the header counters
(`enviados`, `pulados`, `falhas`, `não tentados`, `pausado até`), then one row
per listing — `produtoId`, the produto's **name**, `anuncioId`, its `outcome`
and the counts — followed by its motivo and the rendered message, then one
`model …` line per model with `pedida=` / `enviada=` / the per-model result /
`clampado piso=` / Shopee's verbatim code, and finally
`### produtos sem envio`. Everything there comes from what Shopee ANSWERED —
`enviada=` is what was sent, never echoed back out of `success_list`.

**The exit codes.**

| code | when                                                                                                                                                                 |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | any envelope, **including one where every listing failed** — a per-listing refusal is DATA, and the route answers `200` there, so the two surfaces must not disagree |
| `0`  | a dry run that plans nothing at all                                                                                                                                  |
| `0`  | `--help`                                                                                                                                                             |
| `1`  | a bad command line (`--live --dry-run`, a missing `--produto`, more than 50 distinct ids); prints THIS command's usage                                               |
| `1`  | a conta with no `shop_id`, printed as a re-consent instruction rather than a stack                                                                                   |
| `1`  | any throw: the depósito guard by CLASS plus its `code`, then the Shopee ladder by class plus code/path. ⚠️ Never a payload, and never the guard's `extra` bag        |

### 13.5 Caveats you should expect to see (none of these is a bug)

- **A paused conta is REPORTED, not refused.** The route answers `409
SHOPEE_CONTA_PAUSADA` before any provider call; this command reads the state
  document, prints the pause and **proceeds**, because inspecting a paused conta
  is exactly what a dry run is for. Under `--live` you then get a page of
  `nao-tentado` rows carrying `pausadoAte` — the refusing scheduler's answer,
  per listing. The two surfaces still agree on the exit code. ⚠️ The pause is
  printed, not honoured: the shop-signed client is built and the dry run's one
  `get_item_promotion` per ≤50 listings is still spent, so that a paused conta
  gets its real `piso` column. What the 409 saves on the web surface, this one
  deliberately does not.
- **`kit-derivado`** on a **native Shopee kit** (`link.kitNativo === true`). An
  ERP `ehKit` produto is an ordinary listing and IS sent, at its
  component-derived quantity — that is what the `kit` block prints.
- **`recusa-anterior`** on a listing that has not changed state since its last
  refusal. That is the skip set working: it lifts on a state change or on a
  clock, and `--reenviar-com-erro` bypasses it (and nothing else).
- **`clampado-na-reserva` plus an aviso.** A clamp is an ANNOTATION on a
  SUCCESSFUL send, and it raises `estoqueAcimaDoDisponivel` in the operator
  inbox for the MODEL's produto. The row closes itself on the next clean,
  unclamped send of the same produto — nothing else closes it.
- **`bloqueado-por-promocao`** clears itself after `SHOPEE_STOCK_PROMOCAO_RETRY_MIN`
  minutes. A promotion ending moves no `item_status`, so this one is a TIME
  skip, not a fingerprint skip.
- **A whole conta skipped** as `loja-fbs`, `multi-armazem`, `loja-cbsc`,
  `loja-outlet`, `loja-banida-ou-congelada` or `loja-em-ferias`. Those are the
  conta gates, decided once per run before any listing is read.
- **`envio-parcial`** when one model of fifty is refused: the listing keeps the
  models Shopee accepted and the refusal is recorded per model. It deliberately
  does **not** stamp `estoqueEnviadoEm`, so the next tick re-sends.
- **The plan is PROVISIONAL about the floor.** `get_item_promotion` is read once,
  before the send; a promotion that starts between the two answers a refusal the
  sender handles by re-reading the floor and retrying ONCE.
- **`produtoNome` costs no extra read per id.** The names come from the anchor
  resolution's masked batch read — the same one `--live` makes — plus one more
  masked read for anchors nobody requested, so a listing reached through a
  variação still carries the ANCHOR's name.
- **Never run by an agent** (root `CLAUDE.md` rule 8) — under `--live` it writes
  quantities on a real marketplace, and even a dry run calls Shopee.

---

## `enviar:precos` — rehearsing the first PRICE write

`enviar:estoque` above writes a quantity. This one writes a **price on a listing
that already exists** — the one Shopee write where a wrong number is accepted
with a `200` and sold at. `enviarPrecoManualShopee` normally runs from the
`enviar-precos` route; this script drives **the same module** from a terminal
against up to 50 named produtos, so the channel's first `update_price` is
deliberate and observable.

It is also the only place the whole per-model DECISION is printed before
anything is sent. The dry run resolves each produto to its family anchor, reads
the families, plans and prices every listing, reads each listing fresh and asks
`decidirEnvioDePreco` — the SAME pure function the live sender obeys — what it
would do. The two branches load **different modules**: the dry run imports the
sender and the manual run for their types only, and a test over the raw text of
both files keeps it that way. The reasoning behind every line it prints is
`lib/shopee/precos/README.md`.

### 14.1 Environment

Same `.env.local` as every other script here, and the same variables as §1. Step
13's two manual knobs (`SHOPEE_PRICE_MANUAL_DEADLINE_MS`,
`SHOPEE_PRICE_MANUAL_CONCURRENCY`) are read by the `--live` run exactly as the
route reads them. ⚠️ So is the PRICE VALVE (`lib/shopee/precos/README.md` §19),
because the sender reads it: `--live` writes only with `SHOPEE_MODO_PRECO=on`
and a `SHOPEE_CANARIO_PRECO` naming the listing (or `*`) in the local env —
anything else makes the live run read, decide and log, and write NOTHING (rows
`pulado simulacao`). The change cap (`SHOPEE_PRECO_MAX_{ALTA,QUEDA}_PCT`; by
default only drops have one) applies to both branches. The preamble prints, on
stderr and BEFORE anything is read:

| line              | what it tells you                                                                                                                                              |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `modo`            | `DRY-RUN` or `LIVE — VAI ESCREVER PREÇO DE VERDADE`.                                                                                                           |
| `projeto`         | the project the admin app resolved — the one whose data is read and, under `--live`, written.                                                                  |
| `database`        | `default` unless `FIREBASE_DATABASE_ID` says otherwise.                                                                                                        |
| `SHOPEE_SANDBOX`  | the RAW value, spelled out when unset or blank. Only exactly `1` is the sandbox.                                                                               |
| `ambiente Shopee` | the resolved verdict: `SANDBOX` or `PRODUÇÃO`.                                                                                                                 |
| `host da API`     | the RESOLVED API host — the second half of the region override.                                                                                                |
| `override SG`     | `ATIVO` only when the flag is on AND the host is the sandbox host (`overrideDeSandboxAtivo`, the verdict's own predicate). Otherwise only a BR shop is priced. |
| `tabela normal`   | the conta's `tabelaNormalOuterRef`; blank means the conta is refused below.                                                                                    |
| `pausado`         | the stock sync's pause, with its motive — REPORTED, never honoured here (§14.5).                                                                               |
| `região`          | printed after the verdict: the shop's region, its currency and the max/min ratio between one listing's variations (BR 4×, SG 5×).                              |

⚠️ **The conta verdict runs FIRST, in both modes.** A shop outside Brazil
(unless the override is active), a cross-border, banned or frozen shop, a conta
with no `shop_id`, no normal price table or no usable credential is REFUSED
before any listing is read. The command prints the refusal with the code the
route would answer — `422 SHOPEE_PRECO_CONTA_RECUSADA`, or `400
SHOPEE_CONTA_SEM_TABELA_NORMAL` for the missing table — and exits `0`: the route
answers that refusal as a response, and the two surfaces agree.

⚠️ **This CLI writes on the real marketplace**, so the project the environment
points at decides which shop receives the price. Read the preamble before you
let it continue, exactly as in §1.

### 14.2 Dry run first — always

```bash
pnpm --filter @delfrance/shopee-app enviar:precos --integracao int-1 --produto prod-1
```

```
--integracao <id>     obrigatório — o documento da integração Shopee.
--produto <id>        obrigatório e REPETÍVEL — a âncora OU uma variação.
--baixar-preco        AUTORIZA reduzir o preço. Sem ela, uma redução é pulada.
--dry-run             É O PADRÃO.
--live                a única forma de enviar.
--project <id>        sobrescreve FIREBASE_PROJECT_ID antes de abrir o admin.
--json                resumo redigido em JSON no stdout; cabeçalho no stderr.
--help, -h            sai com 0 antes de tocar env, Firestore ou Shopee.
```

| flag                | meaning                                                                                                                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--integracao <id>` | **required** — the Shopee integração document. A conta missing, inactive or of another tipo fails HERE, in `loadShopeeContext`                                                                                                |
| `--produto <id>`    | **required and REPEATABLE**. As in `enviar:estoque`, a **variação** is accepted: it resolves to its family anchor, and a variação beside its own anchor is ONE family. ⚠️ **No comma-separated form**. Deduped, in flag order |
| `--baixar-preco`    | turns the decrease guard OFF. Without it a lower price — and a listing whose current price Shopee does not report — is SKIPPED. ⚠️ It takes no value: `--baixar-preco=false` is REFUSED, never read as "present"              |
| `--dry-run`         | the **DEFAULT**, and redundant. ⚠️ `--live --dry-run` is **REFUSED**, never resolved by precedence                                                                                                                            |
| `--live`            | the only opt-in to a real price write                                                                                                                                                                                         |
| `--project <id>`    | sets `FIREBASE_PROJECT_ID` before the admin app opens                                                                                                                                                                         |
| `--json`            | the same REDACTED summary as one parseable document on stdout, preamble on stderr                                                                                                                                             |
| `--help`, `-h`      | prints the usage and exits `0`, ahead of every validation and before the first `await import(`                                                                                                                                |

⚠️ **The cap is 50 produtos, counted AFTER the duplicates are removed**
(`SHOPEE_ENVIO_PRECO_MAX_PRODUTOS`). 51 flags naming 50 distinct produtos is
ACCEPTED; 51 distinct ones is refused by this command's own argument error.

**What the dry run calls, and what it can never call.** Firestore: one masked
read of the requested produtos (`nome`, `paiId`), one more for the names of
anchors nobody requested, and `lerFamiliasDePrecoPorIds`. Shopee:
`get_shop_info` (the verdict, cached with the stock sync's), ONE batched
`get_item_base_info` for every planned listing, and one `get_model_list` per
listing with variations — the listings are read one after another. A listing
with no tabela price for any model is decided without being read. It never
reaches `enviarPrecoManualShopee`, `enviarPrecoDoItem`, `update_price`, any link
write-back or any Firestore write.

### 14.3 What to read in the output

A header, then one block per listing, then the plan's skips and the produtos
that reached no listing. The whole rendering is an **allow-list** — named fields
only, never a raw payload — so it is safe to paste into an issue.

| line                                             | what it tells you                                                                                                                                                                                                                                                             |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `região` / `moeda` / `razão máxima`              | the verdict's context. ⚠️ **Every price below is in `moeda`** — no currency symbol is printed beside a number, because on the SG sandbox it is `SGD` and an `R$` there would be a lie.                                                                                        |
| `baixar preço`                                   | whether the decrease guard is on. Off (`AUTORIZADO`) only with `--baixar-preco`.                                                                                                                                                                                              |
| `enviaria` / `pularia` / `recusaria`             | MODEL rows per decision, over every listing read. One `update_price` per 50 models of a listing, never per model.                                                                                                                                                             |
| `### anúncio i/N — <produtoId>`                  | one block per listing: `produto` (the anchor, with its name), `anúncio` (the `item_id`), `vínculo`, `variações`, and the listing's `decisão` — for `enviaria`, how many models would be sent (the body is the diff), and in how many `update_price` calls when more than one. |
| `modelos (N)` — the table                        | `model_id · variação · anterior · alvo · decisão · motivo`. `anterior` is Shopee's shelf price now, `alvo` the tabela price. ⚠️ `model_id 0` is the no-model listing, a real id.                                                                                              |
| `preco-igual`                                    | already equal to the centavo — nothing is sent for that model, and nothing is stamped.                                                                                                                                                                                        |
| `preco-menor-bloqueado` / `preco-atual-ilegivel` | the decrease guard: rerun with `--baixar-preco` if the reduction is intended.                                                                                                                                                                                                 |
| `razao-de-precos-excedida`                       | the listing would end with a max/min ratio above the region's multiple — judged against the models NOT sent too, at their current prices. Shopee's own answer to this is a generic refusal, so this line is the only place you learn why.                                     |
| `moeda-divergente` / `modelo-ausente`            | the listing is not in the conta's currency, or a linked variation no longer exists on Shopee — reimport the listing.                                                                                                                                                          |
| `### pulos do plano`                             | listings refused before any read: `sem-item-id`, `anuncio-removido`, `sem-modelos` (also a native Shopee kit with no model row yet), `forma-de-modelo-divergente`, `modelos-excedem-limite` (more than 100 models; `modelos=` says how many).                                 |
| `### produtos sem envio`                         | a requested produto that reaches no listing: `produto-nao-encontrado`, or `sem-link` (no listing of THIS conta).                                                                                                                                                              |

⚠️ **A dry run is not a cheaper `--live`.** A promotion lock, the category's
price band, a per-model `failure_list` and the echo check only exist once
Shopee has been asked. A clean rehearsal says "nothing we can see refuses this",
never "this will land".

### 14.4 The live run

```bash
pnpm --filter @delfrance/shopee-app enviar:precos --integracao int-1 --produto prod-1 --live
```

⚠️ **`--live` writes a REAL price** on a real listing — the route's own run,
with the same deadline, pool and retry ladder — and writes the link documents'
price fields through the real sender. Add `--baixar-preco` only when a lower
price is intended.

The live printout is one row PER MODEL: `produto`, its name, `anúncio`,
`variação`, the `resultado` (`enviado` / `pulado` / `falha` / `nao-tentado`),
`anterior`, what was `enviado`, the motivo (`limpo` on a clean send) and the
rendered sentence, with Shopee's verbatim code in brackets when it answered one;
then `### produtos sem envio`. The header counts ROWS, so a three-model listing
contributes three. A row reads `enviado` only after Shopee's echo matched what
was sent — and do not look at `update_time` to confirm it: a price write does
**not** move it (probe P5).

**The exit codes.**

| code | when                                                                                                                                           |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | any envelope, **including one where every row failed** — and one a quota pause or a dead grant cut short (`nao-tentado` rows, the route's 200) |
| `0`  | a dry run that plans nothing at all                                                                                                            |
| `0`  | a conta the verdict refuses — printed with the route's code (§14.1)                                                                            |
| `0`  | `--help`                                                                                                                                       |
| `1`  | a bad command line; prints THIS command's usage                                                                                                |
| `1`  | any throw, described by CLASS plus Shopee's `code`/`path`. ⚠️ Never a payload, and never the guard's `extra` bag                               |

### 14.5 Caveats you should expect to see (none of these is a bug)

- **SGD is not BRL.** The only sandbox shop is SG: under the override the ERP's
  tabela number is sent AS Singapore dollars. That is the rehearsal working, not
  a conversion — BRL, BR's 4× and BR's price band cannot be rehearsed before
  production.
- **A paused conta is REPORTED, not refused.** The route answers a `409` with
  `SHOPEE_CONTA_PAUSADA` before any provider call; this command prints the stock
  sync's pause and **proceeds** — the dry run still reads, and under `--live` a
  throttled send comes back as `nao-tentado conta-pausada` rows carrying
  `pausadoAte`. Price READS that pause and never writes it.
- **Do not re-import between hand-setting a price and the live send.** On a BR
  shop the import's default `sobrescreverPreco: true` overwrites the ERP's
  normal-table price with Shopee's — the opposite direction from this command.
  (On the SGD sandbox the import plans no price at all, §11.5 — do not rely on
  that either.)
- **`bloqueado-por-promocao` / `preco-riscado`** are SKIPS with no link stamp: a
  promotion locks the price from its scheduled start (Shopee's faq 140) and the
  next run simply tries again.
- **`preco-recusado`** is Shopee's one generic answer for a ratio violation, a
  deleted listing or a variation structure that changed — the sentence lists
  the measured causes. Rerun the dry run: the ratio line above catches the first
  one before the wire.
- **A variação requested alone** prints its ANCHOR's listing: the price is per
  model, so the whole listing is read and decided together.
- **A native Shopee kit is priced too** (step 19, L5) — planned like any listing
  with models, and sent through `update_kit_item` (only the changed models, each
  with its LIVE components resent verbatim) instead of `update_price`; the
  transport is chosen from the fresh base read. Its 200 never proves anything
  (Shopee answers 200 to kit writes it silently ignores), so a kit is ALWAYS
  re-read: `preco-nao-atualizado` on a kit means the re-read still shows the old
  price. After a "converter em kit nativo" both listings are priced — the old
  ordinary one keeps selling until it is deleted in Seller Centre (§12.6).
- **Never run by an agent** (root `CLAUDE.md` rule 8) — under `--live` it writes
  prices on a real marketplace, and even a dry run calls Shopee.

---

## `enviar:nfe` — rehearsing the first NF-e upload

The upload normally runs unattended: an NF-e approval → the trigger → the NF-e
queue → `processarNfeShopee`. This script drives **the same handler** from a
terminal against up to 50 named pedidos, so the channel's first
`upload_invoice_doc` is deliberate and observable — and it is the re-drive for a
pedido whose trigger never fired (the queue valve was shut, or the NF-e arrived
with the migrated corpus, which fires no trigger). The reasoning behind every
line it prints is `lib/shopee/nfe/README.md`.

### 15.1 Environment

Same `.env.local` as every other script here, and the same variables as §1. The
preamble prints, on stderr and BEFORE anything is read: `modo`, `projeto`,
`database`, the RAW `SHOPEE_SANDBOX` (only exactly `1` is the sandbox), the
pedidos and the NF-e slot (`--nfe`, or the slot rule). There is no conta flag:
each pedido PROVES its own conta, exactly as the trigger does.

⚠️ **This CLI uploads a fiscal document to a real marketplace order**, so the
project the environment points at decides which orders receive it. Read the
preamble before you let it continue, exactly as in §1.

### 15.2 Dry run first — always

```bash
pnpm --filter @delfrance/shopee-app enviar:nfe --pedido <pedidoId>
```

| flag             | meaning                                                                                                                                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--pedido <id>`  | **required and REPEATABLE** — the pedido DOCUMENT id (the digest), never Shopee's order number. ⚠️ No comma-separated form. Deduped in flag order; more than 50 distinct is REFUSED, never truncated |
| `--nfe <id>`     | the `nfev4` document to send (e.g. `s1`), only with exactly ONE `--pedido`. Without it the pedido's documents are listed and the slot rule the route shares picks one — or says why none goes        |
| `--dry-run`      | the **DEFAULT**, and redundant. ⚠️ `--live --dry-run` is **REFUSED**, never resolved by precedence                                                                                                   |
| `--live`         | the only opt-in to a real upload                                                                                                                                                                     |
| `--project <id>` | sets `FIREBASE_PROJECT_ID` before the admin app opens                                                                                                                                                |
| `--json`         | the same REDACTED summary as one parseable document on stdout; the preamble and every library line go to stderr                                                                                      |
| `--help`, `-h`   | prints the usage and exits `0`, ahead of every validation and before the first `await import(`                                                                                                       |

**What the dry run calls, and what it can never call.** Firestore: the slot
(one document, or the pedido's `nfev4` listing), the NF-e, the pedido and the
conta. Shopee: ONE `get_order_detail` per pedido — the handler's own pre-read,
through `simularEnvioNfeShopee`. It never reaches the upload, the aviso writer,
the frete stamp or any enqueue: its deps carry none of them.

### 15.3 What to read in the output

A header, one table row per pedido (`pedido · nfe · desfecho · motivo · chave ·
bytes · serpro`), then one block per pedido. The whole rendering is an
**allow-list** — named fields only — so it is safe to paste into an issue.

| line                | what it tells you                                                                                                                                                                                    |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `desfecho`          | the outcome slug, then the motivo slug and its pt-BR sentence — the same vocabulary the route, the aviso and the task log use                                                                        |
| `nota na Shopee`    | `chave: confere` (Shopee holds OUR key), `difere` (another note — never overwritten unless it belongs to a CANCELLED NF-e of the same pedido), `ausente` (nothing attached). ⚠️ Never the key itself |
| `XML`               | our proc's UTF-8 size against the package's 1 MiB ceiling                                                                                                                                            |
| `espera SERPRO`     | seconds still due since the authorization; above zero on an upload the dry run WOULD send means `--live` refuses it now                                                                              |
| `efeitos previstos` | what the outcome would do: raise the aviso, mark the frete with an error, resolve the aviso, schedule a recheck                                                                                      |
| `trecho da Shopee`  | only for `sefaz-pendente` / `recusa-desconhecida`, and MASKED: seven or more digits (spaced or not), a long token with digits, or spaced letter-and-digit groups print as `•••` (`nfe/README.md` §9) |

⚠️ **A dry run is not a cheaper `--live`.** Shopee's refusal of the file itself
(the CNPJ, the IE, the CFOP, the federal record) only exists once the file is
sent. A clean rehearsal says "nothing we can see refuses this".

### 15.4 The live run

```bash
pnpm --filter @delfrance/shopee-app enviar:nfe --pedido <pedidoId> --live
```

⚠️ **`--live` uploads the XML for real**, through `processarNfeShopee` as the
queue's FIRST attempt, and the handler may raise or resolve the pedido's aviso and
mark its frete with an error. It **never enqueues**: a recheck, a SERPRO wait or a
rate-limit pause the queue would have scheduled is printed as
`NÃO enfileirado … <fase> em N s`, and you run the command again after that
delay. What the re-run does depends on what was deferred. After a **recheck**
(the upload landed), its pre-read finds OUR key and answers `ja-enviado`, with
no second upload — once Shopee shows the key. Under read-your-write lag it may
read no key yet and upload again, which is harmless: a 200, an "already
attached" answer (the same-order resend text is unverified, register 188) or
an unreadable one each ends in a read-back, and the absence of our key never
marks the frete. After a **SERPRO wait** or a **rate-limit pause** nothing was
attached, so the re-run UPLOADS, which is the point of running it again.

- **A fresh approval is REFUSED** with `aguardando-serpro` (outcome `adiado`) until
  six minutes after the authorization — Shopee checks the note against the
  federal record, which lags SEFAZ. Nothing is read at Shopee for that pedido.
  ⚠️ This refusal needs a RECORDED authorization instant. The imported legacy
  corpus has one, and since #1743 so does every NF-e `apps/nfe` authorizes (the
  protocol's `dhRecbto`, stamped in the same write as the proc). An NF-e without
  one (approved before that deploy, or with no readable `dhRecbto`) is NOT
  refused — a refusal would repeat on every run — so its `espera SERPRO` prints
  `—` and the upload proceeds; an upload that reaches Shopee too early gets case
  5's answer, and the handler re-enqueues it after the SERPRO wait.
- **A transient Shopee failure THROWS** (exit `1`), exactly as it would reach the
  queue's retry; nothing is marked for the absence of an answer. The pedidos
  concluded before it are printed on stderr, then the error by CLASS and code.

| code | when                                                                                  |
| ---- | ------------------------------------------------------------------------------------- |
| `0`  | any report — including one where every pedido was refused, and a SERPRO refusal       |
| `0`  | `--help`                                                                              |
| `1`  | a bad command line; prints THIS command's usage                                       |
| `1`  | any throw, described by CLASS plus Shopee's `code`/`path` — ⚠️ never Shopee's message |

### 15.5 Caveats you should expect to see (none of these is a bug)

- **`chave: —` under `--live`.** The handler's result carries the outcome, not the
  pre-read's verdict; read the verdict with `--dry-run`.
- **`nao-refletida-ainda` right after a `200`** — Shopee had not reflected the
  file on the order yet (no key, or still the key of the CANCELLED NF-e this
  one replaces); the recheck the queue would run is printed, run again later.
- **The sandbox shop is SG**, so its orders are `pedido-nao-br` and nothing is
  sent: the upload cannot be rehearsed end to end before a BR shop.
- **Never run by an agent** (root `CLAUDE.md` rule 8) — under `--live` it sends a
  fiscal document to a real marketplace, and even a dry run calls Shopee.

---

## `baixar:etiqueta` — rehearsing the first `ship_order`

The label normally comes from the pedido screen's **Imprimir** button → the label
route → `executarEtiquetaShopee`. This script drives **the same runner** from a
terminal against ONE named pedido, so the channel's first `ship_order` is
deliberate and observable — and its dry run says where a pedido stands (arranged?
tracked? the document ready?) without changing anything at Shopee. The runner's
reasoning is `lib/shopee/etiqueta/` (`executarEtiqueta.ts`, `faseEtiqueta.ts`).

### 16.1 Environment

Same `.env.local` as every other script here, and the same variables as §1. The
preamble prints, on stderr and BEFORE anything is read: `modo`, `projeto`,
`database`, the RAW `SHOPEE_SANDBOX` (only exactly `1` is the sandbox) and the
format. There is no conta flag: the pedido PROVES its own conta, through the label
route's own ladder (the pedido, `provaDeIdentidadeShopee`, a frete owned by
another integration, the conta's tipo and `ativo`) — a refusal there costs zero
Shopee calls.

⚠️ **`--live` arranges the shipment of a real marketplace order, and `ship_order`
is irreversible.** Read the preamble before you let it continue, exactly as in §1.

### 16.2 Dry run first — always

```bash
pnpm --filter @delfrance/shopee-app baixar:etiqueta --pedido <pedidoId>
```

| flag                  | meaning                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------- |
| `--pedido <id>`       | **required**, once — the pedido DOCUMENT id (the digest), never Shopee's order number                         |
| `--formato pdf\|zpl2` | the format asked of Shopee; default `pdf` (`zpl2` = the thermal label). Anything else is REFUSED              |
| `--pacote <número>`   | only this package of a split order (at most 64 characters). Without it, the whole order                       |
| `--endereco <id>`     | the answer to the shipping-mode question: the pickup address                                                  |
| `--horario <id>`      | the pickup slot; only beside `--endereco`                                                                     |
| `--dropoff`           | the answer to the shipping-mode question: drop the parcel at the agency. ⚠️ `--dropoff --endereco` is REFUSED |
| `--dry-run`           | the **DEFAULT**, and redundant. ⚠️ `--live --dry-run` is **REFUSED**, never resolved by precedence            |
| `--live`              | the only opt-in to a real `ship_order`, `create_shipping_document` and download                               |
| `--project <id>`      | sets `FIREBASE_PROJECT_ID` before the admin app opens                                                         |
| `--help`, `-h`        | prints the usage and exits `0`, ahead of every validation and before the first `await import(`                |

There is **no `--confirmar-janela`**: the 1-hour confirm was removed with its
whole apparatus (legacy parity, Lucas 2026-09-30).

**What the dry run calls, and what it can never call.** Firestore: the pedido and
the conta. Shopee: every READ the runner makes — `get_order_detail` (with only
`package_list,fulfillment_flag`), `get_package_detail`, `get_tracking_number`,
`get_shipping_document_parameter`, `get_shipping_document_result` — plus, when the
next step is the arrange, ONE `get_shipping_parameter` to print the mode verdict.
It never calls `ship_order`, `create_shipping_document` or
`download_shipping_document`: the runner answers `simulado` at the first of them.
The dry run is ONE runner call.

### 16.3 What to read in the output

A header, then one block per runner call. The whole rendering is an
**allow-list** — named fields only — so it is safe to paste into an issue: it
NEVER prints the order number, a package number, a tracking number, an address
or its id, a byte, or the pedido id. A package is named by its POSITION
(`Pacote 1 de 2`).

| line                     | what it tells you                                                                                                                        |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `próxima ação`           | the dry run's stop: `programar` (the arrange), `criar-documento` or `baixar`, with how many packages it names                            |
| `modo de envio`          | at an arrange: `coleta`/`postagem na agência` it would send without asking, or the question it would ask (counts of addresses and slots) |
| `package_number no ship` | whether the arrange would carry the package number (only on a split order until the probe flips `SHOPEE_SHIP_ORDER_PACOTE`)              |
| `tipo de etiqueta`       | at a download: the document type token (`NORMAL_AIR_WAYBILL`, `THERMAL_AIR_WAYBILL`, or Shopee's default)                                |
| `fases`                  | each package's phase, by position: `programar`, `arranjado`, `nfe-pendente`, `nao-pronto`, `retido`, `janela-fechada`, …                 |
| `progresso`              | organised / total, with a tracking number, documents ready — counts only                                                                 |
| `recusa`                 | the motivo slug and its pt-BR sentence — the same vocabulary the route's 409 carries                                                     |
| `arquivo`                | `--live`: the sniffed format, its `Content-Type` and the byte LENGTH. ⚠️ The file is NOT written                                         |

### 16.4 The live run

```bash
pnpm --filter @delfrance/shopee-app baixar:etiqueta --pedido <pedidoId> --live
```

⚠️ **`--live` arranges the shipment for real** when a package is not arranged
yet, then polls the tracking number and the document inside a **5-minute budget
for the whole run**, and downloads the label — printing only its format and
length. A re-run is the resume path: an arranged package is never arranged again.

The run re-calls the runner in exactly two cases, both because the package
number is never printed (so you could not type it into a second command):

- **the shipping-mode question**, when you gave `--endereco [--horario]` or
  `--dropoff`: the answer is bound to the package the question named, once per
  package. Without an answer the question ends the run — the address and slot
  ids are NOT printed; answer from the ERP's Imprimir button, or with
  `--dropoff` when the agency is offered;
- **`baixar-por-pacote`** (the packages go by different couriers): one download
  per package, in Shopee's order.

Everything else ends the run: a wait (`aguardar` — run again later), a refusal,
and `nfe-pendente`, which prints **"use `enviar:nfe`"** — this CLI never
re-drives the NF-e (§15).

| code | when                                                                                  |
| ---- | ------------------------------------------------------------------------------------- |
| `0`  | any report — a refusal, a question, a wait and every dry run included                 |
| `0`  | `--help`                                                                              |
| `1`  | a bad command line; prints THIS command's usage                                       |
| `1`  | any throw, described by CLASS plus Shopee's `code`/`path` — ⚠️ never Shopee's message |

⚠️ A throw under `--live` after the arrange leaves the package ARRANGED at Shopee;
the failure path says so. Read it again with the dry run before repeating.

### 16.5 Caveats you should expect to see (none of these is a bug)

- **`aguardar` with `aguardando-rastreio` after 5 minutes** — the courier has not
  assigned a tracking number yet, and no label is created without one while
  `IMPRIMIR_SEM_RASTREIO` is off. Run again later; nothing is arranged twice.
- **`nfe-pendente` on a fresh order** — Shopee holds the arrange until the NF-e is
  attached (step 14); `pacote-nao-pronto` means Shopee has not released the
  package for shipping yet.
- **The sandbox shop is SG** — its channels, addresses and document types are not
  BR's, so a sandbox rehearsal proves the wiring, not BR's wire.
- **Never run by an agent** (root `CLAUDE.md` rule 8) — under `--live` it arranges
  a real shipment, and even a dry run calls Shopee.

---

## `importar:devolucao` — rehearsing the return import (dry run ONLY)

A return normally arrives unattended: a `push 32` (code 29), the 6-hourly
`sweepShopeeReturns` poller or the reclamação action route's post-click refresh
→ Cloud Tasks → the code-29 arm → `importarDevolucaoShopee` → ONE
`get_return_detail` → the incidente transaction → the
`reclamacaoAguardandoVendedor` aviso. The SG sandbox has no Returns module
(`guide 644`), so the first BR return this channel sees would otherwise be
imported unobserved. This script pulls ONE named return and prints what that
arm WOULD do with it — the decision on the stored incidente and the aviso
effect — without writing anything. It is the instrument for the settle-live
register's BR-only questions (231–247 in the master plan). The reasoning behind
every line is `lib/shopee/devolucoes/README.md`.

### 17.1 Environment

Same `.env.local` as every other script here, and the same variables as §1. The
preamble prints, on stderr and BEFORE anything is read: `modo`, `projeto`,
`database`, the RAW `SHOPEE_SANDBOX` (only exactly `1` is the sandbox), the
integração, the return_sn and the order_sn, then the resolved Shopee environment
and the shop id. The integração must already be connected (§2): a conta with no
`shop_id` stops the run, saying so.

### 17.2 The dry run — the only mode

```bash
pnpm --filter @delfrance/shopee-app importar:devolucao --integracao <integracaoId> --return-sn <returnSn>
```

| flag                | meaning                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `--integracao <id>` | **required** — the integração DOCUMENT id                                                                                   |
| `--return-sn <sn>`  | **required** — Shopee's return_sn, ALPHANUMERIC, at most 64 characters; anything else is REFUSED before anything is opened  |
| `--order-sn <sn>`   | the order the delivery would name. Without it the detail's own `order_sn` names the pedido; with it, a mismatch is reported |
| `--dry-run`         | the only mode, and redundant                                                                                                |
| `--live`            | ⚠️ **REFUSED**, with the reason — see §17.4                                                                                 |
| `--project <id>`    | sets `FIREBASE_PROJECT_ID` before the admin app opens                                                                       |
| `--json`            | the same REDACTED summary as one parseable document on stdout; the preamble goes to stderr                                  |
| `--help`, `-h`      | prints the usage and exits `0`, ahead of every validation and before the first `await import(`                              |

**What it calls, and what it can never call.** Shopee: ONE `get_return_detail`.
Firestore: the conta, the pedido at its digest id, the incidente at
`pedidos/<id>/incidentes/shopee-devolucao-<return_sn>` and the aviso row at its
chave — reads only. It runs the two PURE decisions the live arm runs on its own
snapshot — `preverIncidenteDevolucaoShopee` (`devolucaoTx.ts`) and
`preverEfeitoDoAvisoDeDevolucao` (`avisoDevolucao.ts`) — so the verdict is the
transaction's, not a second implementation's opinion of it. It calls no writer
and builds no task scheduler — `salvarIncidenteDevolucaoShopee` and
`aplicarAvisoDeDevolucao` live in those same two modules and the script never
names them, and `importarDevolucao.ts` (pull + transaction + aviso + enqueue) is
never imported — so nothing is written and nothing is enqueued.
⚠️ The one write it can CAUSE is the token store's own: like every CLI here, the
call may renew the conta's access token on its way to Shopee.

⚠️ **One deliberate difference from the arm.** The arm reads the pedido FIRST
and, when it is missing, makes ZERO Shopee calls (one synthetic code 3, then a
defer). The rehearsal always pulls the detail — the pull is the instrument — and
then reports `ignorado-sem-pedido` with the id of the code-3 row the arm would
enqueue (`3:<shop>:<order_sn>:<UTC day start>`).

### 17.3 What to read in the output

A header, then four blocks. The rendering is an **allow-list**: ids, Shopee's
TOKENS (statuses, reason codes, currency — anything that is not
`[A-Za-z0-9_]{1,64}` prints as `<nao-token>`, never verbatim), counts, flags,
stamps and the mapped amounts. The package's returns schemas STRIP every buyer
field (`user`, addresses, images, videos, `text_reason`) before the response
reaches the script, and the reverse tracking code is only counted, so it is safe
to paste into an issue — keep it that way if you extend it.

| line                      | what it tells you                                                                                                                                                                |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `erro do envelope`        | the success envelope's raw `error`, JSON-quoted so `""`, `" "` and `"-"` stay distinct — **register 231**                                                                        |
| `status`                  | the PULLED token (the push's own claim never wins), flagged `token DESCONHECIDO` outside the seven documented ones — an unknown token reads as OPEN                              |
| `update_time (s)`         | the watermark's source, seconds plus ISO UTC — **register 233**                                                                                                                  |
| `pedido existe?`          | `NÃO` ⇒ the arm would defer and enqueue one synthetic code 3 (its doc id is printed)                                                                                             |
| `mapeado`                 | `claimStatus`, the watermark in µs, then every block field and the six deadlines — the logistics tokens answer **236, 240, 241**                                                 |
| `decisão` → `ação`        | `criado`, `atualizado`, `relogio-avancado`, `ignorado-sem-mudanca` or `ignorado-obsoleto` — what the transaction would do to the stored incidente                                |
| `campos que gravaria`     | the patch's keys — the nine importer-owned keys, or only `relogioProvedorUs` + `ultimaModificacao` on a watermark-only advance; plus `codigosDevolucao` when there are new codes |
| `revisao` / `claimStatus` | before → after; `revisao` moves with CONTENT only                                                                                                                                |
| `aviso` → `efeito`        | `abrir` (with the pendência, its prazo, the status as motivo), `resolver` (with why) or `nenhum`, plus the `relogioEvento` it would carry                                        |
| `armazenado`              | the stored aviso row's clock, `resolvidoEm` and occurrences — DATA to compare against: the inbox drops an equal or older `relogioEvento`                                         |

Two other answers end the run early, both exit `0`: `ignorado-inexistente`
(Shopee says the return does not exist in this shop — the arm would PARK it;
the rehearsal also prints Shopee's code) and `ignorado-outro-pedido` (the detail describes another
order or return than the flags named — the arm would park it, writing nothing).

### 17.4 There is no live run

`--live` is refused on purpose (reconcile R-19). A return's incidente has ONE
writer — the code-29 arm — and that is rule 7's answer for this path (tier 2,
the `relogioProvedorUs` watermark): a terminal import would be a second door into
a transaction the push, the poller and the action route already drive. To apply
a return for real, let the arm do it — the poller re-imports every return
updated in its trailing 15-day window that is absent, newer, divergent or
breaking an importer invariant.

| code | when                                                                                  |
| ---- | ------------------------------------------------------------------------------------- |
| `0`  | any verdict — every `ignorado-*` included                                             |
| `0`  | `--help`                                                                              |
| `1`  | a bad command line (`--live` included); prints THIS command's usage                   |
| `1`  | a conta with no `shop_id`                                                             |
| `1`  | any throw, described by CLASS plus Shopee's `code`/`path` — ⚠️ never Shopee's message |

### 17.5 Caveats you should expect to see (none of these is a bug)

- **The sandbox shop is SG and has no Returns module**, so a sandbox run is
  expected to end on a Shopee error (described by class and code) — the
  rehearsal needs a BR shop.
- **`ignorado-sem-mudanca` after a delivery already landed** — the arm had
  already applied this exact detail; the aviso line then shows the effect the arm
  re-applies on a replay, and `armazenado` shows it already standing.
- **`relogio-avancado` with no aviso effect** — Shopee bumped `update_time`
  without changing anything the incidente stores.
- **Never run by an agent** (root `CLAUDE.md` rule 8) — it signs a real Shopee
  call with a real conta's token.

---

## `reverificar:anuncio` — confirming that a listing is gone (step 19)

**No Shopee push reports a SELLER delete**, and the stock and price senders
never write `estadoAnuncio`. So after a "converter em kit nativo" (L8) the OLD
ordinary listing keeps selling — and keeps receiving stock and price from steps
12/13 — until Lucas deletes it in Seller Centre, and the ERP learns of that
deletion only when somebody re-verifies that listing. This command is the
`reverificar-anuncio` route from a terminal: the same function
(`reverificarAnuncioShopee`), the same body (`integracaoId`, `produtoId`,
`linkDocId?`), the same single clock read. It adds no logic; its pure half is
`lib/shopee/anuncios/reverificarAnuncioCli.ts`.

### 18.1 Environment

Same `.env.local` as every other script here, and the same variables as §1. The
preamble prints, on stderr and BEFORE anything is read: `projeto`, `database`,
the RAW `SHOPEE_SANDBOX`, the integração, the produto and the vínculo, then the
resolved Shopee environment and the shop id. A conta with no `shop_id` stops
the run, saying so.

### 18.2 The only mode

```bash
pnpm --filter @delfrance/shopee-app reverificar:anuncio --integracao <integracaoId> --produto <produtoId> --link <linkDocId>
```

| flag                   | meaning                                                                                                                                                                                                                                                                                               |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--integracao <id>`    | **required** — the integração DOCUMENT id                                                                                                                                                                                                                                                             |
| `--produto <id>`       | **required** — the produto that owns the `prodshopee` link                                                                                                                                                                                                                                            |
| `--link <docId>`       | the link to re-verify. Without it the LIVE listing is picked (`resolverLinkVivoPorProduto`): the active native kit, else a non-draft listing neither removed nor superseded, else the remaining non-drafts, and a draft (`item_id` null or absent, #1911) only last — the lexically first within each |
| `--dry-run` / `--live` | ⚠️ **REFUSED**, with the reason: the command only READS Shopee and writes the reading                                                                                                                                                                                                                 |
| `--project <id>`       | sets `FIREBASE_PROJECT_ID` before the admin app opens                                                                                                                                                                                                                                                 |
| `--json`               | the same REDACTED summary as one parseable document on stdout; the preamble and every library line go to stderr                                                                                                                                                                                       |
| `--help`, `-h`         | prints the usage and exits `0`, ahead of every validation and before the first `await import(`                                                                                                                                                                                                        |

**What it calls.** Shopee: `get_item_base_info`, `get_model_list` (only when the
listing has models) and the best-effort `get_item_violation_info` — reads only;
nothing is ever sent TO Shopee. **What it writes** is the reading: the link's
`item_status`/`estadoAnuncio`/`deboost`/`condition`/`violations`, the model
marks of THIS listing only (the sync is per listing — the other listing's rows
under the same children are never touched), the violation aviso's resolution,
and — on a link whose `kitNativo` is `true`, read `removido` — the kit's
`shopeeKitReceitaDivergente` aviso, re-evaluated through the one shared
decision (`sem-kit-ativo` when no kit of the produto still sells, `kit-recriado`
when the deleted kit was the old one of a recriar and the new one matches the
ERP). An identical reading writes nothing on the link, so a re-run is safe.

### 18.3 The runbook: deleting an old listing

1. Delete the old listing (or the old native kit) in Seller Centre.
2. Run the command with `--link` naming THAT link's doc id (the dispatcher's
   refusals and the kit aviso name it).
3. Read `estadoAnuncio`: `removido` (Shopee answers `SELLER_DELETE`, or the item
   is gone) means the ERP now knows — steps 12/13 skip the link as
   `anuncio-removido`, and the link doc stays for the orders that name it.

### 18.4 What to read in the output

| line               | what it tells you                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------- |
| `ação`             | `atualizado`, `ignorado-sem-mudanca` or `removido` (the item no longer exists at all)                         |
| `vínculo`          | the link that was actually re-verified — check it is the one you meant when you omitted `--link`              |
| `estadoAnuncio`    | the fold; `removido` adds a closing paragraph on what changes for steps 12/13                                 |
| `item_status`      | Shopee's raw status; `— (nada foi lido)` on the not-found arm, which never invents one                        |
| `violações`        | a COUNT — the rows carry provider prose and never reach the terminal (the route returns them to the operator) |
| `modelos`          | total on Shopee · refreshed · newly marked absent — this listing's rows only                                  |
| `aviso de receita` | the native-kit recipe decision: not applicable, resolved, still OPEN, or no kit left (`sem-kit-ativo`)        |

| code | when                                                                                                 |
| ---- | ---------------------------------------------------------------------------------------------------- |
| `0`  | any reading — `removido` included, which is the answer this command most often exists to get         |
| `1`  | no link of this conta for the produto (the route's 404), or a link never published (the route's 409) |
| `1`  | a bad command line (`--dry-run`/`--live` included); prints THIS command's usage                      |
| `1`  | a conta with no `shop_id`, or any throw — described by CLASS plus Shopee's `code`/`path`             |

**Never run by an agent** (root `CLAUDE.md` rule 8) — it signs a real Shopee
call with a real conta's token and writes what it reads.

---

## `reproduzir:pedido` — replaying a REAL order offline (CPF and address capture)

The SG sandbox order carries no Brazilian buyer, so the buyer half of step 5 —
`buyer_cpf_id`, the recipient's name, the endereço gates, the ViaCEP fallback and
the `capturaComprador` diary — has never run against a body Shopee really sends
for a BR order. This command runs it: you capture the raw responses of a REAL
production order, and the replay feeds those bytes to the real step-5 importer
as if Shopee had just answered them. Everything after the `fetch` is production
code — the wire schema, the escrow containment, the mappers, `findOrCreateCliente`,
`ensureEndereco`, the pedido / pagamento / frete writes and the incidentes.

What it guarantees, structurally (`scripts/reproduzir-pedido.ts` and
`lib/shopee/pedidos/reproduzirPedido{,Cli}.ts`):

- **No Shopee call.** The client's `fetch` answers the two captured paths and
  rejects every other one; the API host is an `.invalid` name that resolves
  nowhere, and the credentials are fixed fakes.
- **No Firestore.** The database is the in-memory `FakeDb`, seeded with a fixture
  conta (`int-1`, shop `987654`) and its active `int_frete` doc. No `.env.local`,
  no service account, no project — the package script runs without `dotenv`.
- **Nothing leaves the machine.** `globalThis.fetch` is replaced, before anything
  else loads, by a guard that refuses every host; under `--viacep` it lets
  `https://viacep.com.br` through and nothing else.
- **Nothing printed carries a buyer value.** The report is an allow-list (verdicts,
  counts, field NAMES, ids), and it is then SCANNED for the capture's own buyer
  values — CPF/CNPJ in any punctuation, phone, CEP, name, address, the buyer's
  handle and id, the message to the seller, the escrow's buyer name. A hit
  withholds the WHOLE report (stdout stays empty, exit 1, stderr names the leaking
  FIELDS); a log line that leaks is suppressed and counted. The `order_sn` is
  printed as `«order_sn»` plus its first six characters and its length. The
  endereço's document id never prints (`«endereco_id»`): it is the legacy
  `makeEnderecoId`, an unsalted sha1 of the address, so one guess would confirm
  the address it hides.
- **Raw captures stay outside every checkout.** `--detalhe`, `--escrow` and
  `--saida` take ABSOLUTE paths only, and are refused when any ancestor
  directory — of the path as typed or of its real location behind a junction or
  symlink — holds a `.git` (a worktree's is a FILE) or a `pnpm-workspace.yaml`.

⚠️ **An agent never reads a real capture.** You run the command on your machine
and paste its stdout; the report is built to be pasted.

### 19.1 The captures — `capturar:pedido`

Per order, the capture is the importer's own two read-only, **shop-signed** GETs
against the PRODUCTION BR shop — and `capturar:pedido` makes them through the
same package client the importer uses, so the bodies are what the import would
have read (`lib/shopee/pedidos/capturarPedidoCli.ts`; its test records both
requests next to `prepararImportacaoPedidoShopee`'s and pins them equal):

1. `GET /api/v2/order/get_order_detail` with `order_sn_list=<order_sn>`,
   `request_order_status_pending=true` and `response_optional_fields=` exactly
   the importer's list:

   ```text
   item_list,recipient_address,buyer_cpf_id,buyer_username,buyer_user_id,pay_time,payment_method,payment_info,total_amount,package_list,invoice_data,actual_shipping_fee,estimated_shipping_fee,shipping_carrier,order_chargeable_weight_gram,cancel_by,cancel_reason,buyer_cancel_reason,edt,pickup_done_time,fulfillment_flag,return_request_due_date,note,note_update_time
   ```

   An optional field that is not named comes back ABSENT, not empty — a capture
   without `recipient_address` / `buyer_cpf_id` / `item_list` describes the
   capture, not the order, and the replay's report says so in capitals.

2. `GET /api/v2/payment/get_escrow_detail` with `order_sn=<order_sn>` in the
   query string — asked only once the detail is on disk. An unpaid order answers
   an error envelope: it is saved anyway; the replay serves it and the importer
   prices from the detail, exactly as it would live. A rate limit or a dead
   authorisation is NOT saved: the importer rethrows those (the list is
   `lib/shopee/pedidos/escrowNaoContido.ts`, shared by both), so the replay
   would fail — the command then prints the next step without `--escrow`.

What the command guarantees, structurally (`scripts/capturar-pedido.ts`):

- **Those two requests and nothing else.** Before anything else runs,
  `globalThis.fetch` is replaced by a guard that lets through only a `GET` to
  `https://openplatform.shopee.com.br` on those two paths, and follows no
  redirect (a 3xx fails the call; nothing is saved). The token endpoints live
  on that same host and are refused like everything else, so the command
  **cannot renew the token**: the access token is the one you typed, used as is.
- **Only the four `SHOPEE_CAP_*` variables.** It loads no `.env.local` and reads
  none of this app's own Shopee variables (those are the staging sandbox app's).
- **The bytes Shopee sent.** Each file is the raw response body, written as it
  arrived (never re-serialised, never redacted), and never over an existing
  file. The write is atomic — a `<arquivo>.parcial` first, then the final name,
  then the partial is removed — so a full disk or a dropped network folder
  leaves nothing under the final name, and the output says which file was
  saved and which was not.
- **Outside every checkout.** `--pasta` and both files go through the replay's
  own guards (as typed and behind any junction), before any credential is used.
- **Nothing printed carries a value.** No URL, token, key, sign, shop id or body
  value — paths, statuses, error codes, counts, tokens and booleans only.

#### Where the four values come from

From the **live app the legacy ERP uses** — the BR shop is not authorised on
this repo's staging app.

| value          | where to find it                                                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `partner_id`   | that app's page in the Shopee Open Platform Console                                                                                                     |
| `partner_key`  | the same Console page                                                                                                                                   |
| `shop_id`      | legacy Firestore, collection `integracao`: the Shopee conta document, field `shop_id`                                                                   |
| `access_token` | the same conta document, subcollection **`actokshopee`**: the newest document by `expirationDate` — copy **only** `access_token`, never `refresh_token` |

Before you use the token, check its document: `expirationDate` at least about
**75 minutes** in the future, and `isExpired` not `true`. ⚠️ **Never renew it** —
not here, not anywhere: Shopee's refresh token is single-use and rotating, and a
renewal by anyone but the legacy app can break the live integration. If it is
expired or too close, **stop and tell us**; only the legacy app renews its own
token, when it next needs one. If a newer document with a future
`expirationDate` appears there on its own, you may use that one.

#### The credentials, in this window only

One Windows PowerShell window, kept open for every order you capture:

```powershell
function Ler-Segredo([string]$rotulo) {
  $s = Read-Host -Prompt $rotulo -AsSecureString
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}
$env:SHOPEE_CAP_PARTNER_ID   = Ler-Segredo 'partner_id (app ao vivo)'
$env:SHOPEE_CAP_PARTNER_KEY  = Ler-Segredo 'partner_key (app ao vivo)'
$env:SHOPEE_CAP_SHOP_ID      = Ler-Segredo 'shop_id (loja BR)'
$env:SHOPEE_CAP_ACCESS_TOKEN = Ler-Segredo 'access_token (valido agora)'
```

- What you type is masked and stays out of the PowerShell history; the variables
  die with the window.
- Type the ids as digits only — no quotes, no leading zero. The command refuses
  anything else, naming the VARIABLE and never its value.
- Your PC clock must be right: Shopee refuses a timestamp more than 5 minutes off.

#### One order, one command

The folder must already exist, OUTSIDE every checkout and outside OneDrive
(`Documents` and `Desktop` are often synced — use a folder straight under your
user profile). The command runs from INSIDE the checkout that has this script,
so the first line moves the window there (the variables above survive it):

```powershell
Set-Location <the checkout that has scripts\capturar-pedido.ts>
New-Item -ItemType Directory -Force C:\Users\<você>\capturas-shopee-pedidos | Out-Null
pnpm --filter @delfrance/shopee-app capturar:pedido --order-sn <order_sn> --pasta C:\Users\<você>\capturas-shopee-pedidos --nome pedido-cpf-1
```

⚠️ If the command prints **nothing at all** and returns, the window is not
inside the checkout: outside a pnpm workspace `--filter` matches no project,
and pnpm says nothing and exits `0`. Run the `Set-Location` line, then the
command again. (The same holds for `reproduzir:pedido`.)

| flag              | meaning                                                                                                           |
| ----------------- | ----------------------------------------------------------------------------------------------------------------- |
| `--order-sn <sn>` | **required** — the order, as Shopee shows it (upper-case letters and digits, 6 to 32 characters)                  |
| `--pasta <pasta>` | **required** — an ABSOLUTE path to an existing folder outside every checkout                                      |
| `--nome <rótulo>` | **required** — names the two files `<rótulo>.detalhe.json` / `<rótulo>.escrow.json` (`a-z`, `0-9`, `-`, up to 40) |
| `--help`, `-h`    | usage, exit `0`                                                                                                   |

A label is used once: an existing file is never overwritten, so a second capture
of the same order takes a new `--nome`. (A failed write leaves no file under the
label, so the same `--nome` serves again; a leftover `<arquivo>.parcial` — an
interrupted capture, buyer data inside — is refused until you delete it.) The
output shows, per call, the API
**path**, the HTTP status and Shopee's envelope `error` code; for the detail also
how many rows `order_list` holds, whether the asked order came, its `region` and
`order_status`, and whether `recipient_address`, `buyer_cpf_id` and `item_list`
arrived; then which files were SAVED, and the exact `reproduzir:pedido` command
to run next with both absolute paths. Exit `0` when the detail was saved (even
if the escrow is an error envelope), `1` otherwise.

**Stop conditions** — the output names each one, and nothing else is called
after a failed detail:

| you see                                                                                     | do                                                                                                                  |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `🛑 PARE` — `error_auth`, `invalid_acceess_token` (Shopee's spelling), a dead authorisation | the token expired or is wrong: **stop, never renew it**, change nothing; send us only the code                      |
| `🛑 PARE` — `error_sign`                                                                    | check the PC clock and re-enter the four variables ONCE; if it repeats, stop and send the code                      |
| `🛑 PARE` — `source_ip_undeclared`, `error_permission`, or an HTTP 4xx with no Shopee body  | the live app restricts IPs or lacks a permission: **stop and change nothing in the Console**; send us only the code |
| `⏸ ShopeeRateLimitError (burst)` / `(daily)`                                                | wait a minute and run again with a new `--nome` / the daily quota resets at 00:00 UTC+8 (13:00 in Brasília)         |
| `ShopeeNetworkError`, or `⚠️ ShopeeHttpError` with a 5xx                                    | nothing was saved for that call; run once more with a new `--nome`                                                  |
| `a order pedida … NÃO veio`                                                                 | a wrong `order_sn`, or an order of another shop: nothing was saved                                                  |
| `NÃO salvo — a gravação falhou (<código>)`                                                  | Shopee answered but the disk did not take it (full, a network folder): fix that; nothing was left under the name    |
| `sobrou o arquivo parcial …`                                                                | delete that file now — it holds the buyer's data                                                                    |

The manual alternative — the Open Platform console's API test tool, sending
exactly the two requests above and saving each raw body untouched — still works.

Never edit or redact a saved file: the replay needs the buyer's real values to
judge them, and what leaves your machine is the replay's redacted report, never
the file. (A file that is only the `response` object, or another tool's output,
is refused naming its top-level KEYS.)

**Which orders to capture:**

| order                                                                    | what the report should say                                                                                                                           |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| a recent PAID, not yet shipped CPF order (`READY_TO_SHIP` / `PROCESSED`) | `capturaComprador capturado`, documento `utilizável — 11 dígitos, DV válidos, PF`, a cliente created, an endereço linked                             |
| a CNPJ buyer, if the shop has one                                        | the same, with `14 dígitos … PJ (CNPJ)`                                                                                                              |
| an OLD `COMPLETED` order                                                 | masked ⇒ `expirado`, `nome:mascarado` / `cpf_cnpj:mascarado`, no cliente — a CLEAR one is itself a finding (the window is wider than step 5 assumes) |
| optionally, an `UNPAID` order                                            | `pendente` while masked, and the escrow as an error envelope                                                                                         |

### 19.2 Running it

```bash
pnpm --filter @delfrance/shopee-app reproduzir:pedido --detalhe <fora-do-checkout>/pedido-a.detalhe.json --escrow <fora-do-checkout>/pedido-a.escrow.json
```

Every path is **absolute** (`C:\Users\<você>\capturas-shopee\pedido-a.detalhe.json`):
`pnpm --filter` runs the script inside `apps/shopee`, so a relative path would
resolve somewhere other than where you typed it, and is refused.

| flag                  | meaning                                                                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `--detalhe <arquivo>` | **required** — the raw `get_order_detail` body                                                                                          |
| `--escrow <arquivo>`  | the raw `get_escrow_detail` body of the SAME order (compared, refused when it is another's). Without it the import uses detail prices   |
| `--order-sn <sn>`     | picks the order when the detail capture holds several                                                                                   |
| `--viacep`            | the REAL ViaCEP for an `uf-desconhecida` endereço — the CEP leaves the machine in that one case. Default: a stub that answers "unknown" |
| `--saida <arquivo>`   | writes the read-back documents WITH the buyer's values to a NEW JSON file outside every checkout (never overwrites)                     |
| `--help`, `-h`        | usage, exit `0`                                                                                                                         |

The importer runs TWICE on the same bytes, the second time at a clock 5 minutes
later: that pass is the idempotence probe the backfill's 5-minute overlap (or a
Cloud Tasks retry) would be. A production redelivery never shares the first
clock, so a rewrite driven by the clock (a zero-filled `update_time` falls back
to it) shows up here instead of hiding.

### 19.3 What to read in the output

stdout is the report; stderr carries the importer's own log lines (each scanned
first) and the warnings.

| section                     | what it tells you                                                                                                                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `A captura`                 | region, status, currency, how many item lines, whether the escrow was captured, and every optional field that did NOT arrive                                                          |
| `O que a reprodução serviu` | one `get_order_detail` and one `get_escrow_detail` per pass; any other path is listed — it would be a call the replay does not model                                                  |
| `1ª passada`                | `criado` (or `ignorado-inexistente`), the pagamento and frete outcomes, the unbound lines                                                                                             |
| `Comprador`                 | the stored `capturaComprador` (verdict + refused field NAMES), and the document and name as Shopee sent them: absent / MASCARADO / inválido / utilizável                              |
| `Cliente`                   | linked or not, created by this run, which fields are filled — by NAME                                                                                                                 |
| `Endereço`                  | the builder's outcome over the capture (`ok` / `sem-cep` / `uf-desconhecida`), the gates, the CEP's digit count, the stored UF (closed set), `pais`, `codigoMunicipio`, the fallbacks |
| the pedido summary          | the same allow-listed summary `importar:pedido --live` prints — the `int_frete` ref and the delivery endereço included                                                                |
| `NF-e`                      | `vNF (Σ itens − desconto + frete se CIF) X · Σ pagamentos Y · confere` — the NF-e Σ vPag = vNF check over the STORED documents, amounts only; `DIVERGE` is the finding                |
| `Incidentes`                | one per line: the in-memory catálogo is empty, so every line is EXPECTED unbound                                                                                                      |
| `ViaCEP`                    | the mode and how many CEPs the importer asked about — a count, never a CEP                                                                                                            |
| `2ª passada`                | `ignorado-sem-mudanca`, `documentos alterados 0` and one cliente — anything else is an idempotence finding, EXCEPT the stub case below                                                |

⚠️ **The ViaCEP stub changes the address verdict.** When the recipient's `state`
maps to no UF (an unaccented `Sao Paulo`, say), the importer asks ViaCEP for the
CEP's UF. Production asks the real ViaCEP, which normally answers; the default
replay asks a STUB that answers "unknown", so the report shows `uf-desconhecida`,
`UF gravada AC` (the builder's fallback) and `endereco:uf-desconhecida` in the
diary — and the second pass then changes the pedido's diary (the linked endereço
is not re-evaluated on a redelivery), which is NOT an idempotence finding. The
report says so in capitals whenever the stub was consulted; rerun with `--viacep`
to see what production stores.

**Expected for a paid CPF order inside the window:** `capturado`, a cliente
`criado nesta execução sim`, an endereço `ok` with UF in the closed set, the
pedido's `freteInicial` delivery endereço equal to the fiscal one,
`integracaoFreteOuterRef` pointing at `documents/int_frete/shopee-int-1`, the
`NF-e` line `confere`, and the second pass `ignorado-sem-mudanca` with
`documentos alterados 0` (with the stub consulted, see the caveat above).

**Expected money (the rule is `lib/shopee/pedidos/README.md`'s money section):**
the stderr conferência with `diferencaDeTotais 0`; a free-shipping order's
`freteInicial.valorCobrado 0`; each line's net (price − discount) equal to what
the buyer paid for it; under FOB the pagamento's `valor` equal to
`buyer_total_amount` minus the freight the buyer paid, and the pedido's
`valorCobrado` equal to `buyer_total_amount`; `tarifas` equal to
`buyer_total_amount − escrow_amount_after_adjustment`. A second pagamento
"Cupom de desconto Shopee" only when the import log says `pisoAplicado: true`
(then `diferencaDeTotais` and the pedido's excess over `buyer_total_amount` both
equal the cupom). A paid order replayed with no escrow may show
`NF-e … DIVERGE` by design: its pagamento anchors on `total_amount` (§7).

### 19.4 `--saida`, and cleaning up

`--saida` is the one output with values: the pedido, pagamentos, incidentes,
cliente and endereço exactly as the import wrote them, for you to read locally.
The script says on stderr where it wrote it. Never paste it, never commit it.

There is nothing to clean in Firestore — the database lived in memory. When you
are done, **delete the capture folder and every `--saida` file**: they hold a
real buyer's CPF, name, phone and address.

| code | when                                                                                                |
| ---- | --------------------------------------------------------------------------------------------------- |
| `0`  | any import outcome — `ignorado-inexistente` included                                                |
| `1`  | a bad command line, a relative path or one inside a checkout, a missing file, an existing `--saida` |
| `1`  | a capture that is not a Shopee envelope, has no order, or pairs two different orders                |
| `1`  | a WITHHELD report (residue found), or any throw — described by CLASS and field PATHS, never a value |

---

## `capturar:auditoria-devolucao` — capturing what the return audit REALLY reads

The "Auditar devolução no marketplace" reader (`lib/shopee/devolucoes/leitorAuditoria.ts`)
and its verdict builder (`auditoria.ts`) were written from Shopee's documentation
alone, over MOCK fixtures: nobody has seen what the production BR shop answers to
those reads. This command records it, for 2–3 real returned orders, so the wire
schemas and the verdict can later be compared with reality and mock fixtures
derived from it. It runs the REAL reader and the REAL builder — only the client and
the known `return_sn`s are injected — so the requests are the ones production
makes, in its order, and the verdict printed is the one the audit WOULD store.

Per order, the reader makes these read-only, **shop-signed** GETs against the
PRODUCTION BR shop:

1. `GET /api/v2/payment/get_escrow_detail` — `order_sn=<order_sn>`;
2. `GET /api/v2/order/get_order_detail` — `order_sn_list=<order_sn>` (for
   `order_status`);
3. `GET /api/v2/returns/get_return_detail` — once per return: every `--return-sn`
   you pass ∪ the escrow's `return_order_sn_list` (sorted, at most 20);
4. `GET /api/v2/account_health/get_metric_source_detail` — the six audited metrics
   (43, 92, 3, 88, 42, 91), each paged 100 rows at a time until `total_count`
   (at most 30 pages per metric).

What the command guarantees, structurally (`scripts/capturar-auditoria-devolucao.ts`
and `lib/shopee/devolucoes/capturarAuditoriaCli.ts`):

- **Those four paths and nothing else.** Before anything else runs,
  `globalThis.fetch` is replaced by `capturar:pedido`'s guard over the four paths
  above: only a `GET` to `https://openplatform.shopee.com.br`, no redirect
  followed. The token endpoints live on that same host and are refused like
  everything else, so the command **cannot renew the token**.
- **No Firestore at all.** It opens no project, reads no document and writes
  nothing — no audit block, no aviso. The verdict goes to a file and to the screen.
- **Only the four `SHOPEE_CAP_*` variables** — the same four as §19.1, from the
  live legacy app. No `.env.local` is loaded.
- **The bytes Shopee sent, one file per request**, written as they arrived (never
  re-serialised, never redacted), atomically and never over an existing file — the
  same writer as `capturar:pedido`. A failed write is reported, not thrown.
- **Outside every checkout.** `--pasta` and `<pasta>/<nome>` are refused inside any
  checkout (as typed and behind any junction) before any credential is read.
- **Nothing printed carries a value.** No URL, token, key, sign, shop id,
  `return_sn` or body value — sequence numbers, API paths, metric ids and pages,
  HTTP statuses, Shopee error codes, file names, the verdict enums and the fee
  totals in centavos.

### 20.1 Running it

The credentials: the four `SHOPEE_CAP_*` values typed into ONE PowerShell window
with §19.1's `Ler-Segredo`, the token checked to be valid for at least ~75
minutes, and **never renewed**.

⚠️ **Since the 12-13 cutover, take them from THIS ERP, not from the legacy app.**
§19.1's table predates the cutover: this ERP now owns the shop's token and its
refresher rotates it, so the legacy `actokshopee` documents are stale.

| value          | where to find it (production project)                                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `partner_id`   | the live app's page in the Shopee Open Platform Console (the same value as the Secret Manager secret `SHOPEE_PARTNER_ID` the backend binds)                  |
| `partner_key`  | the same Console page (Secret Manager `SHOPEE_PARTNER_KEY`)                                                                                                  |
| `shop_id`      | the Shopee conta document `integracao/<id>`, field `shop_id`                                                                                                 |
| `access_token` | `integracao/<id>/credenciais/current`, field `access_token` — copy **only** that field, never `refresh_token`; `expirationDate` (ms) must be ≥ ~75 min ahead |

If the token expires sooner, **wait** — do not renew it: Shopee's refresh token is
single-use and rotating, and only this ERP's leased refresher may spend it; it
writes a fresh `current` document the next time a Shopee job needs the token.
Then, in that window, from INSIDE the checkout that has this script:

```powershell
Set-Location <the checkout that has scripts\capturar-auditoria-devolucao.ts>
New-Item -ItemType Directory -Force C:\Users\<você>\capturas-shopee-auditoria | Out-Null
pnpm --filter @delfrance/shopee-app capturar:auditoria-devolucao --order-sn <order_sn> --return-sn <return_sn> --pasta C:\Users\<você>\capturas-shopee-auditoria --nome devolucao-1
```

| flag               | meaning                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `--order-sn <sn>`  | **required** — the RETURNED order, as Shopee shows it (upper-case letters and digits, 6 to 32 characters)          |
| `--pasta <pasta>`  | **required** — an ABSOLUTE path to an existing folder outside every checkout and outside OneDrive                  |
| `--nome <rótulo>`  | **required** — the NEW subfolder `<pasta>\<rótulo>` that receives the files (`a-z`, `0-9`, `-`, up to 40)          |
| `--return-sn <sn>` | the return's id (letters and digits; repeatable, up to 20). Without it, only the returns the escrow lists are read |
| `--help`, `-h`     | usage, exit `0`                                                                                                    |

`<pasta>\<rótulo>` must not exist: the command creates it (and only it) once the
credentials are accepted, and never writes into an older capture. A second capture
of the same order takes a new `--nome`. Pass the `--return-sn` the Seller Centre
shows for the return — the escrow's `return_order_sn_list` is exactly what this
capture is meant to verify, so it is not trusted to be the only source.

**Which orders to capture** (2–3 in all):

| order                                              | why                                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------------------ |
| a return CLOSED a few days ago, order `COMPLETED`  | the settled case: return fees in the escrow, the order listed in the metrics   |
| a return still OPEN (requested / processing)       | the `pendente` ladder, and what `shipping_fee_responsibility` reads mid-return |
| optionally, a return closed more than ~30 days ago | what the metrics say once the period rolled over                               |

### 20.2 What gets written

Into `<pasta>\<rótulo>\`, one file per request and the verdict:

| file                               | what                                                                          |
| ---------------------------------- | ----------------------------------------------------------------------------- |
| `001-escrow.json`                  | the raw `get_escrow_detail` body                                              |
| `002-pedido.json`                  | the raw `get_order_detail` body                                               |
| `003-devolucao-1.json`, …          | one raw `get_return_detail` body per return, in the reader's (sorted) order   |
| `NNN-metrica-<id>-pagina-<n>.json` | one raw `get_metric_source_detail` body per metric PAGE                       |
| `veredito.json`                    | the verdict the reader + builder returned — what the audit would fold & store |

The number is the request's position in the run. Only an HTTP **200** takes the
bare name; any other status is a suffix (`005-metrica-43-pagina-1.403.json`), so a
refusal never reads as the resource. A request that got no response saves nothing
and is reported.

⚠️ **The folder is private data.** The escrow, order and return bodies carry the
buyer's data, and **every metric page lists the `order_sn` of OTHER orders of the
shop** (a metric has no order filter — the reader pages the whole period). Never
paste, send or commit any file of it; keep it outside every checkout.

### 20.3 What to read in the output

One line per request: its number, the API path (with `[devolução #n]` or
`[métrica <id> · página <n>]`), the HTTP status, Shopee's envelope `error` code
and the file — `SALVO` or `NÃO salvo — a gravação falhou (<código>)`. On a
return line, `error=(vazio: "-")` (or `" "`) is Shopee's own "no error" spelling
for that endpoint family, not an anomaly. When the client refused a body, an
indented `↳ o cliente recusou:` line says how: a `ShopeeSchemaError` with the
field PATHS that did not match the schema (that is a finding — exactly what this
capture is for), or the class and code. A refusal of the token, the signature or
the IP adds `capturar:pedido`'s `🛑 PARE` lines under it, and the run then ends
`🛑 PARE — captura RECUSADA (código 1)` instead of `✅ captura completa`.

Then the verdict: `tarifas.veredito`, `tarifas.totalCentavos` (Σ of the fee
items, as the core stores it), `tarifas.estornadas`, `reputacao.veredito`, the
motivos, `reputacao.detalhes` (which metric listed the order), how many returns
were read, `motivoIndisponivel`, and whether `veredito.json` was saved.

| you see                                                           | do                                                                                                                                                 |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `⚠️ account_health: sem permissão`                                | the live app may not read the shop's metrics. **Check** (change nothing) whether the app has the Account Health permission in the Console; tell us |
| `⚠️ payment/returns: sem permissão`                               | the same for the escrow or the return reads                                                                                                        |
| `🛑` / `PARE` — `error_auth`, a dead authorisation                | the token expired or is wrong: **stop, never renew it**; send us only the report                                                                   |
| `🛑 PARE` — `error_sign`, `source_ip_undeclared`, a bare HTTP 4xx | §19.1's stop conditions apply as they are                                                                                                          |
| `sem resposta — nada salvo`                                       | a network failure: run once more with a new `--nome`                                                                                               |
| `NÃO salvo — a gravação falhou`, `sobrou o arquivo parcial`       | the disk refused a file: fix that, delete the partial (it holds real data), run again with a new `--nome`                                          |

A permission refusal on `account_health` is DATA, not a failure: its body is saved
(`.403.json` or whatever status Shopee sent), the verdict says
`sem-permissao-metricas`, and the exit code stays `0`. The same holds for a
permission refusal in a Shopee envelope on any of the four paths
(`error_permission` and the codes the reader files as a missing permission):
unlike `capturar:pedido`, this capture does not `🛑 PARE` on them — recording them
is its job.

| code | when                                                                                                                                                   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `0`  | the verdict was built and every response that arrived is on disk (Shopee error envelopes included)                                                     |
| `1`  | a bad command line, a refused path or credential, a request with no response, a failed write, a `🛑 PARE` refusal (token, signature, IP), or any throw |

### 20.4 What to send back

**Only the report (stdout)** — it is built to be pasted. Keep the folders, private
and outside every checkout, until we agree how to compare them with the schemas and
derive the mock fixtures; then delete them.

### 20.5 What the first captures showed (2026-12)

Three returned orders (two settled, one in progress) were captured and compared
with the schemas and the verdict. Every body parsed; the verdict was wrong on the
two settled ones (`pendente` for ever). The findings — `ACCEPTED` on a settled
return, the upper-case `SHOPEE` responsibility, the string reason code, the sale
fees Shopee keeps after a full return, and the empty metric pages — and what
changed are in `lib/shopee/devolucoes/README.md` §19. Re-run this capture on a
new return only to confirm a change there; the mock fixtures already carry the
shapes.

---

## `reparar:linhas-legadas` — removing the lines the importer doubled (one-time)

Before `lib/shopee/pedidos/linhasLegadas.ts`, the first post-cutover delivery of
a legacy (Flutter-era) pedido appended a COPY of each of its lines, because the
legacy lines carry no `ensureUniqueId`. On a legacy-marker pedido the stock sync
(#795) then read the growth as a pack merge and deducted the copied units a
second time. And when a copy resolved to no produto, the importer raised a
"produto não vinculado" incidente for it, although its legacy twin was bound.
This script removes the copies and closes those incidentes; the stock sync
gives the units back. The design, the pairing rule and its refusals are in
`lib/shopee/pedidos/reparoLinhasLegadas.ts`'s header.

```bash
pnpm --filter @delfrance/shopee-app reparar:linhas-legadas --project <project-id>
pnpm --filter @delfrance/shopee-app reparar:linhas-legadas --project <project-id> --pedido <id>
pnpm --filter @delfrance/shopee-app reparar:linhas-legadas --project <project-id> --apply
```

| flag                 | meaning                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------- |
| `--project <id>`     | REQUIRED, and must be the service account's own project                                   |
| `--apply`            | writes; without it nothing is written anywhere but the evidence file                      |
| `--desde AAAA-MM-DD` | scans the pedidos modified since that day, 00:00 São Paulo (default `2026-12-12`)         |
| `--pedido <id>`      | only that pedido (repeatable, up to 50) — no scan; try ONE this way before the whole scan |

**Order of operations.**

1. Roll out the importer fix first (the Shopee functions codebase AND the App
   Hosting backend). Until then every new delivery of a legacy pedido doubles
   it again.
2. Dry run. Read every `⏸` line: `ambiguo`, `quantidade-divergente`, `revisar`
   and `interacao-humana` are never written, and each one is a pedido for a
   person to open.
3. `--apply` with one `--pedido`, then open that pedido: one line per item, in
   its stock history a `devolucao` for the copied units when the dry run said
   `o estoque volta`, and in its Incidentes tab the "não vinculado" row closed
   when the dry run said `fecha … incidente(s)`.
4. `--apply` for the whole scan.
5. Run the dry run again: the expected result is `a reparar 0` (the idempotence
   check). A `conflito` (exit code 1) only means another write landed between
   the read and the write; the re-run picks it up.

**What it writes, and what it does not.** Per pedido, in ONE batch: `itens`,
`itensIds` and `ultimaModificacao`, plus `resolucao` + `ultimaModificacao` on
each false "não vinculado" incidente — only an open one, and only where the
line carries a produto after the repair (an incidente on a line that is still
unbound is true and stays). Every write is guarded by its own snapshot's
`updateTime`, so a concurrent change to any of them refuses the whole batch
(`conflito`) and the re-run redoes it. It moves no stock itself and calls
nothing at Shopee. An NF-e already issued with the doubled
quantities is not touched: check whether any repaired pedido was invoiced after
the cutover.

| exit | when                                                                     |
| ---- | ------------------------------------------------------------------------ |
| `0`  | every planned write landed (or a dry run), refused pedidos included      |
| `1`  | a bad command line, a `conflito` (re-run), or any throw (safe to repeat) |
