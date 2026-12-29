import { describe, expect, it } from 'vitest';
import { gitGrep } from './lib/repo-scan.js';

/**
 * Every file that touches the stock RESERVATION is inventoried here, with how it
 * treats the value. Add a file that mentions `quantidadeReservada` (or any
 * `*Reservada` / `*_reservada` / bare `reservada`) and this test fails until you
 * list it and say which case you are in.
 *
 * ## Why this is a test and not an ESLint rule (#931)
 *
 * A lint rule was evaluated and **cannot catch this bug class**. The defect #931
 * was opened for lived in `importCore.ts`, which never contains the identifier at
 * all: it reads `args.existingEstoqueReservada` — a plain local, fed from a bare
 * `.data()` read three files away — and the arithmetic
 * (`availableQuantity + reservada`) sits on a different line from any name a rule
 * could key on. Following a value from an untyped read into an expression is
 * dataflow analysis; the repo's one type-aware rule (`prefer-schema-enum`) works
 * only because it keys on *declarations*, and there is no declaration to key on
 * here. A rule would have passed the very commit it was written to prevent.
 *
 * So this asserts the one thing that IS mechanically checkable — the SET of files
 * involved — and makes the justification a reviewed artifact. It is the same
 * shape as `env-secrets-no-copy.test.js`, `env-example-location.test.js` and
 * `defaultQuery.indexes.test.ts`: failing the test fails CI exactly like a lint
 * error would.
 *
 * ## The invariant being protected
 *
 * `disponivel = quantidade − quantidadeReservada`, so a NEGATIVE reservation
 * *increases* availability — `8 − (−2) = 10` — and nothing guarantees the stored
 * value is non-negative (the ML sweep reads raw pipeline rows, the ML import a
 * bare `.data()`, and the Flutter app plus every Admin SDK writer bypass the Zod
 * schema entirely). That is the one failure direction that makes Mercado Livre
 * sell stock the store does not have. See ADR 0014 §7.
 */

/**
 * `Reservada` (the camelCase suffix), a standalone lowercase `reservada`, or the
 * snake_case suffix `_reservada`.
 *
 * ⚠️ NOT a case-insensitive `reservada`: that also matches **`preservada`**
 * ("preserved" in Portuguese), which appears in `IcmsSection.tsx` and has nothing
 * to do with stock. A false positive in a guard like this trains people to add
 * files to the inventory without reading them, which defeats it.
 *
 * ⚠️ `_reservada` was added by the Loja Integrada stock sync (master plan step 12):
 * `\breservada\b` cannot see `quantidade_reservada`, because `_` is a word
 * character, so the provider's wire spelling went past this guard unlisted. It is
 * a DIFFERENT counter — the STORE's own pending reservations — which model A ADDS
 * to the ERP quantity (`quantidade = S + max(0, quantidade_reservada)`); summed
 * with, or mistaken for, the ERP counter it is the same bug class in another
 * spelling, so its files are inventoried below with which reservation they mean.
 */
const PATTERN = 'Reservada|\\breservada\\b|_reservada';

/**
 * Source only. Tests, e2e specs and seed fixtures are excluded: they *should*
 * construct negative reservations freely — several exist precisely to pin the
 * floor — and inventorying them would be noise that hides a real new call site.
 */
const PATHSPECS = [
  '*.ts',
  '*.tsx',
  '*.mjs',
  ':(exclude)*.test.ts',
  ':(exclude)*.test.tsx',
  ':(exclude)*.spec.ts',
  ':(exclude)apps/web/e2e/*',
  ':(exclude)tools/test-fixtures/*',
  ':(exclude)packages/config-eslint/rules/*',
];

/**
 * Path → what that file does with the reservation. Grouped by treatment; the
 * grouping IS the audit #931 asked for.
 */
const INVENTARIO = {
  // ---- The floor itself ---------------------------------------------------
  'packages/schemas/src/produto/collection/estoque.ts':
    'Defines `reservaEfetiva` (the single floor) and `estoqueDisponivel`. The schema deliberately carries NO `.min(0)` — it failed the whole document in `parseSoftRead`.',

  // ---- Reads it, floors via reservaEfetiva / estoqueDisponivel -----------
  'packages/data/src/admin/estoque/quantidades.ts':
    'The marketplace stock sweep (#1520 R9). Every availability read goes through `estoqueDisponivel` before the shared marketplace quantity calculation. `desfazerMovimento` may synthesize a negative reservation while reconstructing the window start. The downstream floor prevents it from adding stock, as tested in `quantidades.test.ts`.',
  'packages/schemas/src/produto/pureLogic/estoqueMarketplace.ts':
    'Comment only. The shared marketplace calculation receives each product and component’s availability after the caller applies `estoqueDisponivel`. It computes kit limits and rounds the result without reading or writing a reservation counter.',
  'packages/data/src/admin/estoque/ledger.ts':
    'Declares `MovimentoDaJanela.dr`, the window ledger’s SIGNED change in the reservation. Types only — no implementation, no arithmetic; each channel supplies its own aggregate and `quantidades.ts` above is what subtracts the value.',
  'apps/mercado-livre/lib/marketplace/importacao/importCore.ts':
    'Adds the reservation BACK into `quantidade` (ML `available_quantity` is `disponivel`). Both arms floor with `reservaEfetiva`; a raw negative would shrink stock on every re-import.',
  'apps/mercado-livre/lib/marketplace/estoque/bulkEstoquePlan.ts':
    'After the #1520 promotion this file no longer does the arithmetic — it SUPPLIES it. The joins `select` the raw counter into the rows the quantity core reads, and the ledger pre-pass sums `movimentoReservada` into a SIGNED per-window delta that is deliberately NOT floored (flooring one leg of a movement would destroy units). Every availability read, and the negative reservation the window-start reconstruction may synthesize on purpose, now live in `packages/data/src/admin/estoque/quantidades.ts` above.',
  'apps/shopee/lib/shopee/estoque/descobertaEstoque.ts':
    'Shopee’s stock discovery (#1520) — the twin of `bulkEstoquePlan.ts` directly above, and the same position: it does no arithmetic, it SUPPLIES it. The estoque joins `select` the raw `quantidadeReservada` into the rows the promoted quantity core reads, and the ledger aggregate sums `movimentoReservada` into a SIGNED per-window delta that is deliberately NOT floored — flooring one leg of a movement destroys units. Every availability read, and the negative reservation the window-start reconstruction may synthesize on purpose, live in `packages/data/src/admin/estoque/quantidades.ts` above.',
  'apps/amazon/lib/amazon/estoque/familiaEstoque.ts':
    'Amazon’s stock family read model (step 12). Names `quantidadeReservada` only in the list of estoque fields a reader may project, and hands every row RAW to the promoted quantity core (`quantidadeDoMembroCore`), whose `estoqueDisponivel` applies the `reservaEfetiva` floor — this file does no arithmetic on the value and never writes it. Its test pins that a negative reservation adds nothing (10 − (−2) ⇒ 10).',
  'apps/mercado-livre/lib/marketplace/estoque/estoqueRetryRefresh.ts':
    'Retry refresh reads the stored reservation from each deduplicated estoque document, tolerantly coerces a missing/non-finite value to zero, and computes availability only through `estoqueDisponivel`, so a negative reservation cannot invent stock.',
  'apps/mercado-livre/lib/marketplace/anuncios/upSoleMember.ts':
    '#1087 sole-member plan. SPLITS the parent row when publish gives a User-Products produto its one child: the child takes `quantidade - reservaEfetiva(...)` and the parent is left holding exactly the reserve. Floored through `reservaEfetiva`, then `Math.max(0, ...)` on the difference, so a negative stored value can neither inflate what moves nor push the remainder below zero. The reserve stays put deliberately — an open pedido’s release decrements the produto its LINE names, which is the parent.',
  'apps/mercado-livre/lib/marketplace/anuncios/upSoleMemberWrite.ts':
    '#1087 sole-member writer. Reads `quantidadeReservada` off the stored row and hands it to the planner above UNFLOORED and untyped — the floor is that planner’s, in one place, and this file does no arithmetic on it.',
  'apps/mercado-livre/scripts/check-deposito-source.ts':
    '#802 pre-flip check. Compares `disponivel` at the conta’s depósito against the legacy hardcoded one, both through `estoqueDisponivel`, so the floor is the sweep’s own. A missing doc or a missing field reads as 0 — deliberately, since that is exactly what the sweep publishes for a family with no estoque at the depósito.',
  'apps/web/app/(app)/pedidos/_components/useEstoqueDisponivel.ts':
    'Pedido-form availability. Sums through `estoqueDisponivel` / `estoqueDisponivelComKit`.',
  'apps/web/app/(app)/produtos/_components/EstoqueManager.tsx':
    'Estoque tab. Displays the stored value verbatim (deliberately — the defect must stay visible) and computes availability through `estoqueDisponivel`.',
  'apps/web/app/(app)/produtos/_components/EstoqueMovimentacaoModal.tsx':
    'Movement editor. Local input state only; availability preview goes through `estoqueDisponivel`.',
  'apps/web/lib/reports/productLocation.ts':
    'Product-location report. Displays the stored reservation verbatim and computes availability through `estoqueDisponivel`, so a negative stored value stays visible without inventing stock.',
  'apps/web/lib/tiktok-stock/stock.ts':
    'The TikTok workbook export derives availability from the ERP warehouse row through `estoqueDisponivel`. An absent reservation field reads as zero and a malformed value makes availability indeterminate. `stock.test.ts` covers positive reservations reducing availability and a negative reservation leaving ten units at ten. The export performs no stock writes.',
  'apps/shopee/lib/shopee/produtos/mapeamento.ts':
    'Shopee listing import (#1517). Adds the reservation BACK into `quantidade` (Σ `seller_stock[].stock` is the BUYABLE count, i.e. `disponivel`). Floored with `reservaEfetiva` on the one branch that reads it — the overwrite of an existing row — so a stored negative cannot shrink the ERP count below Shopee’s on every re-import (#931); on the create branch the reserve is a literal 0. Pure: it plans the number and writes nothing.',

  // ---- A DIFFERENT reservation, named only to be told apart ---------------
  'apps/shopee/lib/shopee/estoque/reservaPromocao.ts':
    '⚠️ NOT this reservation. Shopee’s `total_reserved_stock` is a PROMOTION reserve that sets a FLOOR the stock sender clamps UP to, whereas `quantidadeReservada` is SUBTRACTED to get availability — two numbers with the same name pulling in OPPOSITE directions, which is exactly why the file is inventoried: the disclaimer has to be a reviewed artifact rather than folklore, and the two must never be summed, compared or folded into one another. The ERP counter is named once, in that sentence, and touched nowhere else — the quantity reaches this module already computed and already floored by `packages/data/src/admin/estoque/quantidades.ts`, and every function here only ever RAISES it. Pure: no Firestore, no clock, and no arithmetic on the ERP reservation at all.',

  // ---- The STORE's reservation (Loja Integrada `quantidade_reservada`) ----
  'apps/loja-integrada/lib/lojaIntegrada/estoque/quantidadeEstoqueLi.ts':
    '⚠️ Two reservations, kept apart (master plan step 12, model A). The ERP counter is never touched here: S comes from the promoted core (`packages/data/src/admin/estoque/quantidades.ts` above), which floors it through `estoqueDisponivel`. The STORE’s `quantidade_reservada`, from its row read just before the PUT, is ADDED to S as `max(0, R)` in `alvoEstoqueLi` — the one spelling of model A — so a negative store value can never send less than S, and anything that is not a safe integer REFUSES (`null`) rather than being coerced to 0. `quantidade_disponivel` (the store’s own derived figure) is never read.',
  'apps/loja-integrada/lib/lojaIntegrada/estoque/planoEstoqueLi.ts':
    'The stock sync’s pure decisions (master plan step 12). The ERP `quantidadeReservada` is read only in the trigger’s relevance gate, for availability, through `estoqueDisponivel` (absent or `null` ⇒ 0, as the shared core reads it; a present non-finite value is UNREADABLE and fails open to "relevant", never coerced). The store’s `quantidade_reservada` reaches model A only through `alvoEstoqueLi` (above): in the send decision through `corpoEstoqueLi`, and in the reconcile’s ordering delta as `quantidade − alvoEstoqueLi(S, R)`; one model A refuses sorts the row FIRST (unbounded), never reads as 0. No write of either counter.',
  'apps/loja-integrada/lib/lojaIntegrada/estoque/processarEstoque.ts':
    'The stock send run (master plan step 12, PR 12-e). Reads the STORE’s `quantidade_reservada` off the read-back after a landed write, and only through `alvoEstoqueLi` (above) — model A’s one spelling — to decide the drift rule: the quantity model A targets now against the quantity sent, so a reservation that moves only below zero targets the same quantity and is no drift (the EQUAL pair and the near-misses are pinned in `processarEstoque.test.ts`). The deciding read’s reservation reaches model A inside `decidirEnvioEstoqueLi`. Never summed with, compared to or folded into the ERP counter, which this file never names: S arrives from the plan already floored by the shared core. The store’s reservation, not the ERP counter.',
  'apps/loja-integrada/lib/lojaIntegrada/estoque/reconcile/faseLi.ts':
    'The daily stock reconcile’s store phase (master plan step 12, PR 12-g). Names the STORE’s `quantidade_reservada` once, as a field of the one INFO line it logs per candidate (the row’s numbers as read, never computed on). Every decision on the reservation is the plan’s: `diffLinhaEstoqueLi` (`planoEstoqueLi.ts` above), which reaches model A only through `alvoEstoqueLi`, so a negative store value never sends less than S and an unreadable one sorts the row first. No arithmetic here and no write of either counter; the ERP counter is never named — S arrives in the snapshot already floored by the shared core. The store’s reservation, not the ERP counter.',
  'apps/loja-integrada/lib/lojaIntegrada/testing/plataformaEscritaLi.ts':
    'Test support (`testing/` is imported by tests only): the stateful store’s stock rows for the write engine’s suites. It stores the store’s own `quantidade_reservada` as given and, after a PUT, recomputes `quantidade_disponivel = quantidade − quantidade_reservada` — the formula the store’s GET rows show, which model A’s premise rests on; what a real PUT does with pending reservations is the fake’s assumption, unproven until the first canary write. Arithmetic on test data only, unfloored on purpose (a negative row must round-trip). The store’s reservation, never the ERP counter.',
  'apps/loja-integrada/lib/lojaIntegrada/core/redacao.ts':
    'The app’s traffic redactor (its `log` and `fixture` profiles). Names the store’s `quantidade_reservada` once, as a `decimal` leaf of the `ESTOQUE` keep-list that `manutencao` wires to the `produto-estoque` catalogue resource (the shape a captured value must have to be kept in a fixture); the same keep-list, at the root of `GET /v1/produto_estoque/{id}` only, decides the write engine’s restore snapshot, which carries the value verbatim or is `null` (master plan step 12). The store’s reservation, not the ERP counter; no arithmetic.',
  'apps/loja-integrada/lib/lojaIntegrada/testing/especificacaoPii.ts':
    'Test support (`testing/` is imported by tests only): the public OpenAPI document’s `GET /v1/produto_estoque/{produto_id}` example, transcribed with its `quantidade_reservada: 0`. The store’s reservation, as data; no arithmetic.',
  'packages/integrations/loja-integrada/src/types.ts':
    'The stock wire (master plan step 12): `liEstoqueProdutoLinhaSchema` declares the store’s `quantidade_reservada` as a REQUIRED `wireInt()` of any sign, so a list row without it lands in `ilegiveis` and a detail without it refuses the read — never read as 0. Parsing only: the value reaches model A through `alvoEstoqueLi` (`quantidadeEstoqueLi.ts` above), which floors it. The store’s reservation, not the ERP counter; no arithmetic.',
  'packages/integrations/loja-integrada/test/_fixtures/especificacao.ts':
    'Test fixtures: the public OpenAPI document’s `produto_estoque` examples (`estoquePaginaExemplo`, `estoqueDetalheExemplo`, `estoqueEcoExemplo`), transcribed with their `quantidade_reservada: 0`. The store’s reservation, as data; no arithmetic.',

  // ---- Writes it, floors the RESULT ---------------------------------------
  'apps/functions/src/estoques/aplicarEstoque.ts':
    'Read-free WriteBatch: `increment` followed by `FieldValue.maximum(0)` on the same doc, so the stored counter cannot land below zero.',
  'apps/functions/src/estoques/sincronizarEstoquePedido.ts':
    'Transactional pedido→estoque sync. Floors with `Math.max(0, …)` and raises an `estoque-drift` incidente when the floor absorbs a release.',
  'packages/data/src/produto/usecases.ts':
    '`planMovimentacao`. Clamps a balanço’s counted reservation and the resulting saldo; the entrada/saída DELTA stays signed by design (it is an increment).',
  'packages/data/src/balanco/finalizePlan.ts':
    'Balanço finalize planner. `contadoresSaos` treats a negative reservation as STORED JUNK, so such a row is deliberately not `inalterado` — it gets a real write and self-heals; the clamp itself happens once, inside `planMovimentacao`.',

  // ---- Rejects a bad value at a boundary ----------------------------------
  'packages/data/src/produto/estoqueComando.ts':
    'The `aplicarEstoque` callable input — UNTRUSTED. Keeps `z.number().min(0).finite()`; this is where a negative write is actually rejected.',
  'packages/schemas/src/produto/pageModel/pageModel.ts':
    'Produto page validation. Flags a negative reservation (and one exceeding the quantity) so a defective row is visible to a human, not only in a console.warn.',

  // ---- Signed delta — must NOT be floored ---------------------------------
  'tools/migrations/src/2026-08-historico-estoque-v2/transform.ts':
    '⚠️ v1→v2 ledger. `movimentoReservada` is a SIGNED delta; flooring it would corrupt the summable-ledger invariant ADR 0014 §4 depends on.',
  'packages/data/src/pedido/estoquePlan.ts':
    '⚠️ Plan-space deltas (`resAlvo − resAplicado`), not the stored counter. A negative delta is a release and must stay signed.',

  // ---- Raw read; floored by its consumer ----------------------------------
  'apps/mercado-livre/lib/marketplace/importacao/import.ts':
    '`readEstoque` returns the stored value RAW on purpose (nothing launders the evidence); its only consumer is `importCore`, which floors.',
  'apps/mercado-livre/lib/marketplace/importacao/importVariations.ts':
    'Second copy of `readEstoque`, same contract.',
  'apps/functions/src/estoques/aplicarBalanco.ts':
    'Passes the stored counters into `planejarItemBalanco` straight off `.data()`, uncoerced on purpose — `finalizePlan` owns both the coercion and the `>= 0` sanity check.',
  'apps/shopee/lib/shopee/produtos/estoquePrecos.ts':
    'Shopee listing import (#1517), the I/O half. `lerLinhaDeEstoque` answers the stored reservation RAW (a missing/non-numeric field reads as 0, a stored negative is carried through intact) because its only consumer is the pure planner in `mapeamento.ts`, which floors it with `reservaEfetiva` — one floor, in one place, and the evidence #931 wants is not laundered on the way there. This file does no arithmetic on the value at all, and it never WRITES the counter: the overwrite arm is a merge naming only `quantidade` + `ultimaModificacao` (the picking flow owns the reserve), and the create arm writes the plan’s literal 0.',

  // ---- Declarations, display, diagnostics — no arithmetic -----------------
  'apps/whatsapp/lib/whatsapp/vinculos.ts':
    '#1084: the conflict message "A conversa reservada..." refers to the transactionally claimed canonical WhatsApp conversation. This is conversation-identity terminology only: no stock reservation is read, written, or used in arithmetic.',
  'packages/schemas/src/produto/collection/historicoEstoque.ts':
    'Ledger schema: declares `movimentoReservada` / `saldoReservada`. No arithmetic.',
  'packages/schemas/src/pedido/collection/pedido.ts':
    'Declares `estoqueAplicado.reservado`, the per-pedido snapshot of held reservation.',
  'packages/schemas/src/pedido/pureLogic/estoque.ts':
    'Decides WHETHER to reserve (a boolean); no numeric reservation math.',
  'packages/data/src/admin/collections/incidenteCollection.ts':
    'Comment only — names the estoque-drift incidente.',
  'apps/web/lib/data/estoqueProdutoCollection.ts':
    'Comment only — notes the counters are movement-owned.',
  'apps/web/app/(app)/pedidos/_components/tabs/EstoqueSyncTab.tsx':
    'Displays `movimentoReservada` as a signed delta. No arithmetic.',
  'apps/mercado-livre/scripts/check-stock-indexes.mjs':
    'Index-verification script mirroring the sweep pipelines. Projections and seed fixtures only.',
  'tools/migrations/src/cutover/plano.ts':
    'The cutover runbook as data. Names the #931 audit only as a step id and the script it runs (`audit:estoque-reservada-negativa`), and orders `historico-estoque-v2` after it. Reads and writes no reservation; no arithmetic.',

  // ---- Reads it in order to REPORT on it ---------------------------------
  'tools/migrations/src/2026-08-estoque-reservada-negativa/predicate.ts':
    'The #931 audit’s classifier. Reads the stored value RAW on purpose — it is the evidence — and only uses `estoqueDisponivel` to report what the row would have invented.',
  'tools/migrations/src/2026-08-estoque-reservada-negativa/audit.ts':
    'The audit’s walk. Filters `< 0` in memory and reads each hit’s ledger; writes nothing (`--apply` is rejected).',
  'tools/migrations/src/2026-09-produto-sem-variacoes/predicate.ts':
    'The #1402 census’s classifier. Uses the reservation TWICE, both read-only: `temEstoque` keys on the RAW counter (a row with 5 in stock and 5 reserved is holding units even though its available reads zero), while `moveria`/`ficaNoPai` split through `reservaEfetiva`, so a stored negative can never inflate the AVAILABLE count the census reports and the residue proofs decide on (the conversion itself moves no units). Flags a negative as `reservada-negativa` rather than laundering it — the #931 evidence stays intact.',
  'tools/migrations/src/2026-09-produto-sem-variacoes/audit.ts':
    'The census’s walk. Reads each candidate’s estoque rows and hands them to the classifier verbatim; writes nothing (`--apply` is rejected). No arithmetic of its own beyond summing the classifier’s per-row totals.',
  'tools/migrations/src/2026-12-shopee-variacoes-duplicadas/transform.ts':
    'The guard of the duplicate-variation cleanup. Compares the RAW stored value with `0` and refuses the delete on anything else: a negative, a missing or a non-numeric counter included. No arithmetic, no floor — flooring a negative to `0` would let the row through.',
  'tools/migrations/src/2026-12-shopee-variacoes-duplicadas/migrate.ts':
    'Its I/O half. Reads each `estoques` row’s counter raw and hands it to the guard above. Never writes a reservation; a row is only deleted, and only when every counter reads exactly `0`.',
  'tools/migrations/src/2026-09-produto-sem-variacoes/migrate.ts':
    'The #1398 conversion’s I/O half. It moves NO stock and writes no estoque row: the conversion makes the existing produto the sole child, so its rows, their reservations and their ledger stay on the id every pedido line already names, and a reservation is released from the row it was taken on. It never WRITES `quantidadeReservada` and never decides anything from it here; the field appears only in the projection `lerEstoques` hands to `resumirEstoques` (the classifier above), whose `moveriaTotal` (AVAILABLE units, through `reservaEfetiva`) is read for exactly one decision — the residue proofs on families that ALREADY exist (`planejarPonteiro`’s `residuo-disponivel-no-pai` and phase 2’s guard), where a parent still holding available units keeps its pointer and its kits. A stored negative reservation therefore cannot make a residue look empty.',
};

/** Files matching the pattern, over the index + untracked-but-not-ignored. */
function ficheirosComReserva() {
  return gitGrep({ patterns: PATTERN, pathspecs: PATHSPECS, mode: 'extended' });
}

describe('every file touching the stock reservation is inventoried', () => {
  it('has no UNLISTED file mentioning the reservation', () => {
    const naoListados = ficheirosComReserva().filter((f) => !(f in INVENTARIO));
    expect(
      naoListados,
      [
        'These files touch `quantidadeReservada` (or a `*Reservada` sibling) and are not in',
        'INVENTARIO. A negative reservation INCREASES availability (`8 - (-2) = 10`) and',
        'nothing guarantees the stored value is >= 0, so a new call site has to state which',
        'case it is in:',
        '',
        '  - reading it for availability  -> go through `estoqueDisponivel` / `reservaEfetiva`',
        '  - writing the counter          -> floor the RESULT (`Math.max(0, ...)` / `maximum(0)`)',
        '  - a signed ledger/plan delta   -> do NOT floor it, and say so',
        '',
        'Then add the file here with that one-liner. Offending files:',
        ...naoListados.map((f) => `  - ${f}`),
      ].join('\n'),
    ).toEqual([]);
  });

  it('has no STALE entry for a file that no longer mentions it', () => {
    const atuais = new Set(ficheirosComReserva());
    const obsoletos = Object.keys(INVENTARIO).filter((f) => !atuais.has(f));
    expect(
      obsoletos,
      [
        'These INVENTARIO entries no longer match anything — the file was renamed, deleted,',
        'or stopped touching the reservation. Remove them, so the inventory keeps being read',
        'as current rather than decoration:',
        ...obsoletos.map((f) => `  - ${f}`),
      ].join('\n'),
    ).toEqual([]);
  });

  it('⚠️ does not match `preservada`, which is an unrelated Portuguese word', () => {
    // A guard with false positives trains people to add files without reading
    // them, which defeats the point. `IcmsSection.tsx` says "preservada"
    // ("preserved") and has nothing to do with stock.
    const regex = new RegExp(PATTERN);
    expect(regex.test('preservada')).toBe(false);
    expect(regex.test('quantidadeReservada')).toBe(true);
    expect(regex.test('existingStock?.reservada')).toBe(true);
    expect(regex.test('movimentoReservada')).toBe(true);
    // The store's wire spelling (step 12): invisible to `\breservada\b`.
    expect(regex.test('linha.quantidade_reservada')).toBe(true);
    expect(new RegExp('Reservada|\\breservada\\b').test('linha.quantidade_reservada')).toBe(false);
  });
});
