import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import {
  integracaoCollection,
  nfev4Collection,
  produtoShopeeLinkCollection,
} from '@delfrance/data/admin/collections';
import { nfeMeta } from '@delfrance/schemas';

import { JANELA_DEVOLUCOES_SEGUNDOS } from '../../lib/shopee/devolucoes/devolucoesSweep';
import { SHOPEE_STOCK_SEND_QUEUE } from '../../lib/shopee/estoque/constantesEstoque';
import {
  NFE_SHOPEE_MAX_TENTATIVAS,
  SHOPEE_NFE_UPLOAD_QUEUE,
} from '../../lib/shopee/nfe/constantesNfe';
import { LOST_PUSH_RETENTION_HOURS } from '../../lib/shopee/notificacoes/lostPushSweep';
import { SHOPEE_NOTIFICATION_QUEUE } from '../../lib/shopee/notificacoes/notificacao';
import { PRAZO_DO_TICK_ARRANJO_MS } from '../../lib/shopee/pedidos/arranjoAutomaticoSweep';
import {
  ENVIO_PRECO_MAX_TENTATIVAS,
  SHOPEE_PRICE_SYNC_QUEUE,
} from '../../lib/shopee/precos/constantesPreco';
import { SHOPEE_MASS_IMPORT_QUEUE } from '../../lib/shopee/produtos/importacaoMassa';

/**
 * The DECLARED options of every `onSchedule` trigger in this codebase, which
 * nothing else covers.
 *
 * `DEPLOY.md` names this exact gap: the functions emulator logs each schedule
 * as "ignored because the pubsub emulator does not exist or is not running", so
 * `ci-shopee.yml` loads them and never drives them — their bodies have unit
 * tests, their cron / time zone / timeout / `secrets` had no assertion anywhere.
 * #778 is the worked example of that costing a silently inert sweep: a
 * reprocess sweep shipped without its app secrets, threw a plain `Error` on
 * every document it touched, and the pipeline parked the whole failures-only
 * store in ~2.5 h while every green test kept saying the handler was fine.
 *
 * ⚠️ The enumeration is a MAP, and the last test in this file asserts it is
 * COMPLETE — every exported trigger carrying a `scheduleTrigger` must be a key
 * of `AGENDAMENTOS`. Step 4 added three schedules at once to a file whose
 * framing said "the two triggers", and without that test each of them would
 * have been uncovered until someone remembered to grow this file; a fourth
 * batch would be uncovered again.
 *
 * `onSchedule` does not run the handler at import time — it only records the
 * declared options onto `func.__endpoint` — so this is a pure config assertion,
 * not a live Firestore/Shopee test. We assert over `JSON.stringify(__endpoint)`
 * for the secrets (mirrors `apps/mercado-livre/functions/src/index.test.ts`),
 * because `secretEnvironmentVariables`/`{ key }` is firebase-functions-internal
 * and may change shape across versions — and over the PARSED
 * `scheduleTrigger` fields for the cron and the zone, where a substring match
 * over the blob would pass no matter which function declared what.
 *
 * `FUNCTIONS_REGION` is normally inlined at build time (esbuild `define` in
 * build.mjs); here it is stubbed BEFORE the import so `options.ts`'s
 * `setGlobalOptions` does not throw. `SHOPEE_TASKS_REGION` is saved and restored
 * as well because `options.ts` WRITES it (defaulting the enqueuer's region to
 * the inlined one), and `TASKS_INVOKER_SA` because `processNotification.ts`
 * reads it at module scope — none of the three may leak into other files
 * sharing this vitest project.
 */
const originalFunctionsRegion = process.env.FUNCTIONS_REGION;
process.env.FUNCTIONS_REGION = 'us-central1';
const originalShopeeTasksRegion = process.env.SHOPEE_TASKS_REGION;
const originalTasksInvokerSa = process.env.TASKS_INVOKER_SA;
process.env.TASKS_INVOKER_SA =
  'apphosting@p.iam.gserviceaccount.com,1-compute@developer.gserviceaccount.com';

// ⚠️ Keep this import at the TOP LEVEL — do NOT move it into a `beforeAll`.
// `./index` is the heaviest module in this codebase (firebase-functions v2 plus
// every handler it registers), and Vitest's `hookTimeout` defaults to 10 s:
// inside a hook it flakes under `turbo run test` fan-out, while a top-level
// `await import` is module evaluation and carries no such budget. Mirrors
// `apps/mercado-livre/functions/src/index.test.ts`.
const modulo = await import('./index');
const {
  backfillShopeeOrders,
  monitorShopeePushConfig,
  processShopeeMassImport,
  processShopeeNfeUpload,
  processShopeeNotification,
  processShopeePriceSync,
  reconferirAuditoriasDevolucaoShopee,
  reprocessShopeeNotifications,
  sendShopeeStock,
  sweepShopeeAuthorizationExpiry,
  sweepShopeeAutoArrange,
  sweepShopeeEscrowSettlement,
  sweepShopeeLostPushes,
  sweepShopeeReturns,
  sweepShopeeStock,
  sweepShopeeStockDaily,
  sweepShopeeStockReconciliacao,
  sweepShopeeStuckReservations,
  onProdutoShopeeLinkChanged,
  onNfeAprovadaShopee,
  onIntegracaoShopeeChanged,
} = modulo;

afterAll(() => {
  process.env.FUNCTIONS_REGION = originalFunctionsRegion;
  if (originalShopeeTasksRegion === undefined) delete process.env.SHOPEE_TASKS_REGION;
  else process.env.SHOPEE_TASKS_REGION = originalShopeeTasksRegion;
  if (originalTasksInvokerSa === undefined) delete process.env.TASKS_INVOKER_SA;
  else process.env.TASKS_INVOKER_SA = originalTasksInvokerSa;
});

/**
 * Every scheduled trigger this codebase exports. Adding one here is what puts
 * it under the cross-cutting assertions below (the exact secret set, cron
 * distinctness); the exhaustiveness test is what makes adding it mandatory.
 */
const AGENDAMENTOS = {
  sweepShopeeAuthorizationExpiry,
  reprocessShopeeNotifications,
  sweepShopeeLostPushes,
  monitorShopeePushConfig,
  backfillShopeeOrders,
  sweepShopeeEscrowSettlement,
  sweepShopeeStuckReservations,
  sweepShopeeStock,
  sweepShopeeStockDaily,
  sweepShopeeStockReconciliacao,
  sweepShopeeAutoArrange,
  sweepShopeeReturns,
  reconferirAuditoriasDevolucaoShopee,
} as const;

/**
 * Every TASK-QUEUE trigger this codebase exports — the sibling map of
 * {@link AGENDAMENTOS}, and it exists for the same reason.
 *
 * ⚠️ The exhaustiveness test below walks `scheduleTrigger` ONLY, so before this
 * map a `taskQueueTrigger` export was invisible to it: `processShopeeNotification`
 * has run every Shopee delivery since step 3 while nothing in this file could
 * see it, and its `timeoutSeconds` went from an implicit 60 to an explicit 300
 * in step 5 with the whole assertion living in one sibling file. The second task
 * function the note above predicted arrived in step 9 (`processShopeeMassImport`,
 * the mass product import) and landed COVERED — the exact-secrets set, the
 * explicit timeout and the ≤ 1800 s ladder below all applied to it the moment it
 * was added here, with no new assertion written.
 *
 * The THIRD arrived in step 12 (`sendShopeeStock`, the stock push) and landed
 * COVERED for the same reason — the exact-secrets set, the explicit timeout and
 * the ≤ 1800 s ladder all applied to it the moment it was added here, with no
 * new assertion written. Its own numbers (120 s, and that the handler never
 * sets `ignoreSyncFlag`) are in `sendStock.test.ts`.
 *
 * The FOURTH arrived in step 13 (`processShopeePriceSync`, the account-wide
 * price job) and landed COVERED the same way. Its own numbers (300 s, the
 * literal `{1, 1}` and `maxAttempts` naming `ENVIO_PRECO_MAX_TENTATIVAS`) are in
 * `processPriceSync.test.ts`; the equality is pinned once more below, because
 * the job reads that same constant to decide which attempt is its LAST.
 *
 * The FIFTH arrived in step 14 (`processShopeeNfeUpload`, the NF-e XML upload)
 * and landed COVERED the same way — its 4 × 120 + 3 × 300 = 1380 s ladder is
 * the only 4-attempt ladder of the five, below the three 1500 s ones (the
 * push, the mass import and the price job), which is why the numbers are
 * pinned again in its own describe below, beside `maxAttempts` naming
 * `NFE_SHOPEE_MAX_TENTATIVAS` (the handler finalizes a transient on the attempt
 * that constant calls LAST).
 *
 * Each queue's per-option assertions stay in its own sibling file
 * (`processNotification.test.ts`, `processMassImport.test.ts`,
 * `sendStock.test.ts`, `processPriceSync.test.ts`, `processNfeUpload.test.ts`),
 * which mock their channels;
 * what lives HERE is the
 * cross-cutting set — the exact secrets, the retry cap, the timeout, the ladder
 * — plus the completeness check.
 */
const FILAS = {
  processShopeeNotification,
  processShopeeMassImport,
  sendShopeeStock,
  processShopeePriceSync,
  processShopeeNfeUpload,
} as const;

/**
 * Every FIRESTORE-TRIGGER export of this codebase — the third sibling of
 * {@link AGENDAMENTOS} and {@link FILAS}, and it exists for the same reason.
 *
 * ⚠️ Both exhaustiveness tests below filter on `scheduleTrigger` /
 * `taskQueueTrigger`. A gen2 Firestore trigger carries **`eventTrigger`**, so
 * it is enumerated by NEITHER — before this map an `onDocument*` export had its
 * region, its `database`, its `secrets` and its `retry` read by NOTHING. Step
 * 11 (#1519) added the codebase's first one, which is the third batch to land
 * in a file whose framing once said "the two triggers".
 *
 * The failure this guards is the silent one, and it is the single most
 * expensive typo in the repo: an `onDocument*` that omits `database` — or
 * spells it `(default)` — deploys fine, binds to a database that does not exist
 * and NEVER FIRES, with nothing anywhere to say so.
 *
 * The SECOND arrived in step 14 (#1522, `onNfeAprovadaShopee`, the NF-e
 * approval trigger). ⚠️ Until then every per-trigger assertion NAMED
 * `onProdutoShopeeLinkChanged`, so a second trigger would have landed with its
 * `database`, `retry`, region and secrets read by nothing — the map exhaustive
 * and the coverage empty. The three `todo GATILHO…` tests below walk the map
 * instead, and {@link CAMINHOS_DOS_GATILHOS} makes the document path a
 * per-trigger row the compiler demands — and the THIRD (step 20,
 * `onIntegracaoShopeeChanged`) landed covered that way.
 */
const GATILHOS = {
  onProdutoShopeeLinkChanged,
  onNfeAprovadaShopee,
  onIntegracaoShopeeChanged,
} as const;

/**
 * The document path each trigger must listen on — derived from the HANDLE,
 * never a second literal, plus an ANCHOR literal so the comparison can never be
 * two `undefined`s agreeing. `satisfies` over the {@link GATILHOS} keys: a
 * trigger with no row here does not compile.
 */
const CAMINHOS_DOS_GATILHOS = {
  onProdutoShopeeLinkChanged: {
    colecao: produtoShopeeLinkCollection.resolvePath({ produtoId: '{produtoId}' }),
    ancora: 'produtos/{produtoId}/prodshopee',
    folha: '{linkId}',
  },
  onNfeAprovadaShopee: {
    colecao: nfev4Collection.resolvePath({ pedidoId: '{pedidoId}' }),
    ancora: 'pedidos/{pedidoId}/nfev4',
    folha: '{nfeId}',
  },
  onIntegracaoShopeeChanged: {
    colecao: integracaoCollection.resolvePath({}),
    ancora: 'integracao',
    folha: '{integracaoId}',
  },
} as const satisfies Record<
  keyof typeof GATILHOS,
  { colecao: string; ancora: string; folha: string }
>;

function endpointOf(fn: unknown): Record<string, unknown> {
  return (fn as { __endpoint: Record<string, unknown> }).__endpoint;
}

/**
 * Os NOMES dos segredos que a função vincula (`[]` quando nenhum), lidos do manifesto
 * SERIALIZADO — o que a CLI recebe. Desde o firebase-functions 7.4.1 um `secrets` omitido é
 * a sentinela `RESET_VALUE` (`null` no JSON: o deploy REMOVE qualquer vínculo), não
 * `undefined`; a forma interna não é contrato.
 */
function segredosDe(fn: unknown): (string | undefined)[] {
  const { secretEnvironmentVariables } = JSON.parse(JSON.stringify(endpointOf(fn))) as {
    secretEnvironmentVariables?: { key?: string }[] | null;
  };
  return (secretEnvironmentVariables ?? []).map((s) => s.key);
}

function gatilhoDe(fn: unknown): { schedule?: string; timeZone?: string } {
  return endpointOf(fn).scheduleTrigger as { schedule?: string; timeZone?: string };
}

function gatilhoDeEvento(fn: unknown): {
  eventFilters?: Record<string, string>;
  eventFilterPathPatterns?: Record<string, string>;
  retry?: boolean;
} {
  return endpointOf(fn).eventTrigger as {
    eventFilters?: Record<string, string>;
    eventFilterPathPatterns?: Record<string, string>;
    retry?: boolean;
  };
}

// The minutes of the hour a schedule fires on, read off the cron LITERAL, in
// the three shapes this codebase declares or must refuse: a comma list
// ('10,25,40,55 * * * *'), a step over the whole hour ('*/5 * * * *'), and
// Cloud Scheduler's 'every N minutes' under the ALIGNED reading (multiples of N
// from :00 — under the unaligned one it anchors no minute at all, so nothing
// could avoid it and nothing is lost by assuming alignment). `null` for any
// other shape (`*`, a range, a stepped range): a set this file cannot reason
// about, which a caller must REFUSE rather than skip.
function minutosDoCron(cron: string): number[] | null {
  const multiplosDe = (passo: number): number[] =>
    Array.from({ length: Math.ceil(60 / passo) }, (_, i) => i * passo);
  const intervalo = /^every (\d+) minutes$/.exec(cron);
  if (intervalo !== null) return multiplosDe(Number(intervalo[1]));
  const campo = cron.split(' ')[0] ?? '';
  const passo = /^\*\/(\d+)$/.exec(campo);
  if (passo !== null) return multiplosDe(Number(passo[1]));
  if (/^\d+(,\d+)*$/.test(campo)) return campo.split(',').map((m) => Number(m));
  return null;
}

/** The two partner credentials every Shopee-API-bound trigger must bind. */
const SEGREDOS = ['SHOPEE_PARTNER_ID', 'SHOPEE_PARTNER_KEY'];

describe('sweepShopeeAuthorizationExpiry', () => {
  it('roda SEMANALMENTE, segunda 04:00 America/Sao_Paulo', () => {
    // The period is load-bearing, not style. The aviso warns at ≤ 30 days and
    // does not nag, so a weekly cadence gives an operator four chances to see a
    // lapse coming; stretching it silently narrows that window, and the sweep
    // is the ONLY thing that reads the authorization clock at all (the legacy
    // Flutter app never did — the first signal was the day everything stopped).
    // 04:00 also keeps it clear of the other schedules on the same rate limit.
    expect(gatilhoDe(sweepShopeeAuthorizationExpiry).schedule).toBe('0 4 * * 1');
    expect(gatilhoDe(sweepShopeeAuthorizationExpiry).timeZone).toBe('America/Sao_Paulo');
  });

  it('NÃO é um cron diário — a quase-colisão que um `toContain` deixaria passar', () => {
    // The near-miss. `'0 4 * * *'` is one character away, reads identically at a
    // glance, and would quietly turn a weekly sweep into a daily walk of every
    // authorized shop — seven times the `get_shops_by_partner` budget for a
    // 30-day horizon that never needed it.
    expect(gatilhoDe(sweepShopeeAuthorizationExpiry).schedule).not.toBe('0 4 * * *');
  });

  it('tem timeoutSeconds 540 — o padrão de 60s não absorve a enumeração', () => {
    // One enumeration page per 100 shops plus a Firestore round trip per shop,
    // sequentially.
    expect(endpointOf(sweepShopeeAuthorizationExpiry).timeoutSeconds).toBe(540);
  });

  it('vincula as duas credenciais de parceiro', () => {
    // Without them the first `get_shops_by_partner` throws `ShopeeConfigError` —
    // and nothing fails at STARTUP, so the symptom is a sweep that logs errors
    // per shop rather than one that names the missing binding.
    const serializado = JSON.stringify(endpointOf(sweepShopeeAuthorizationExpiry));
    for (const segredo of SEGREDOS) expect(serializado).toContain(segredo);
  });
});

describe('reprocessShopeeNotifications', () => {
  it('roda a cada 10 minutos, no mesmo fuso', () => {
    // The hot lane re-drives `failed` pushes older than 1 h; the deferred lane
    // rides the same tick on a 24 h per-doc window, so the tick does not set the
    // per-doc cadence. Ten minutes keeps the instance warm (a 30-minute tick paid
    // a whole cold start every time).
    expect(gatilhoDe(reprocessShopeeNotifications).schedule).toBe('every 10 minutes');
    expect(gatilhoDe(reprocessShopeeNotifications).timeZone).toBe('America/Sao_Paulo');
  });

  it('o intervalo entre dois tiques supera o timeout — dois tiques nunca se sobrepõem (a varredura não reivindica linhas)', () => {
    const minutos = /^every (\d+) minutes$/.exec(
      gatilhoDe(reprocessShopeeNotifications).schedule ?? '',
    );
    expect(minutos).not.toBeNull();
    const timeoutS = Number(endpointOf(reprocessShopeeNotifications).timeoutSeconds);
    expect(timeoutS).toBe(540);
    expect(Number(minutos?.[1]) * 60).toBeGreaterThan(timeoutS);
  });

  it('tem timeoutSeconds 540 e vincula as duas credenciais', () => {
    // A re-drive runs the SAME conta arms as the original delivery, so it needs
    // the identical bindings — this is exactly #778's failure.
    const endpoint = endpointOf(reprocessShopeeNotifications);
    const serializado = JSON.stringify(endpoint);
    expect(endpoint.timeoutSeconds).toBe(540);
    for (const segredo of SEGREDOS) expect(serializado).toContain(segredo);
  });
});

describe('sweepShopeeLostPushes', () => {
  it('roda a cada 2 horas, aos :20, America/Sao_Paulo', () => {
    // The :20 is deliberate: it keeps the sweep clear of the reprocess sweep's
    // :00/:30 and of the Monday 04:00 walk, all three of which draw on the same
    // undocumented partner rate-limit budget (`rate_limit` is published EMPTY
    // on both push pages).
    expect(gatilhoDe(sweepShopeeLostPushes).schedule).toBe('20 */2 * * *');
    expect(gatilhoDe(sweepShopeeLostPushes).timeZone).toBe('America/Sao_Paulo');
  });

  it('⚠️ NÃO roda a cada 2 MINUTOS — a quase-colisão que um `toContain` deixaria passar', () => {
    // `'*/2 * * * *'` differs by one field, reads almost the same, and would
    // call `get_lost_push_message` 720 times a day against an endpoint whose
    // published rate limit is an empty string — i.e. unknown, so the only safe
    // assumption is that it exists.
    expect(gatilhoDe(sweepShopeeLostPushes).schedule).not.toBe('*/2 * * * *');
  });

  /**
   * The tick period in hours, read off the cron LITERAL rather than off a
   * constant beside it: both invariants below are about what Cloud Scheduler
   * will actually do.
   */
  const periodoEmHoras = (): number => {
    const campoDaHora = gatilhoDe(sweepShopeeLostPushes).schedule?.split(' ')[1] ?? '';
    const passo = /^\*\/(\d+)$/.exec(campoDaHora);
    expect(passo).not.toBeNull();
    const horas = Number(passo?.[1]);
    expect(Number.isInteger(horas)).toBe(true);
    return horas;
  };

  it('o período cabe DUAS vezes dentro da janela de retenção de 3 dias', () => {
    // Shopee holds a lost push for `LOST_PUSH_RETENTION_HOURS` and then drops
    // it for good, so the cadence has to leave room for at least one missed
    // tick — otherwise a single failed execution is a permanent loss with
    // nothing to re-read.
    expect(periodoEmHoras() * 2).toBeLessThanOrEqual(LOST_PUSH_RETENTION_HOURS);
  });

  it('⚠️ e a cadência rende EXATAMENTE 36 ticks na janela — o número que o docblock afirma', () => {
    // ⚠️ Propriedade SEPARADA, e mais apertada: a invariante acima tem 34 h de
    // folga (qualquer período até 36 h a satisfaz), então ela sozinha não
    // falharia se alguém trocasse `*/2` por `*/12` — e o docblock de
    // `sweepShopeeLostPushes` diz "36 ticks dentro da janela de 3 dias", que é
    // o que sustenta a margem de "perder 30 ticks seguidos ainda deixa 12 h".
    // Uma afirmação em prosa que nada verifica é a deriva que o CLAUDE.md raiz
    // nomeia; esta é a asserção que a prende.
    expect(LOST_PUSH_RETENTION_HOURS / periodoEmHoras()).toBe(36);
  });

  it('tem timeoutSeconds 540 — 5 páginas × 100 enfileiramentos sequenciais', () => {
    // Plus two provider round trips per page (the read and the confirm). The
    // gen2 60s default cannot absorb that, and a timeout mid-page means the
    // page is simply not confirmed — safe, but it repeats forever if the budget
    // is never enough.
    expect(endpointOf(sweepShopeeLostPushes).timeoutSeconds).toBe(540);
  });
});

describe('monitorShopeePushConfig', () => {
  it('roda diariamente às 05:45 America/Sao_Paulo', () => {
    // One Public GET on a minute nothing else here shares, fresh when the
    // operator's day starts.
    expect(gatilhoDe(monitorShopeePushConfig).schedule).toBe('45 5 * * *');
    expect(gatilhoDe(monitorShopeePushConfig).timeZone).toBe('America/Sao_Paulo');
  });

  it('⚠️ NÃO é semanal — `45 5 * * 1` lê igual e daria UMA leitura por semana', () => {
    // A suspension loses every push not already in the 3-day queue, so the
    // reading has to be at most a day old. The weekly near-miss is one
    // character and would leave a suspended subscription unreported for up to
    // six days — past the retention window of the only queue that could have
    // recovered anything.
    expect(gatilhoDe(monitorShopeePushConfig).schedule).not.toBe('45 5 * * 1');
  });

  it('tem timeoutSeconds 120 — uma chamada Public, não uma varredura', () => {
    // ⚠️ Deliberately NOT the 540 every other schedule here carries. One GET
    // plus at most three aviso round trips; 540 would claim this might
    // legitimately take nine minutes and would hide a hang for that long
    // (`shopeeCall` carries no timeout of its own).
    expect(endpointOf(monitorShopeePushConfig).timeoutSeconds).toBe(120);
  });
});

describe('backfillShopeeOrders', () => {
  it('roda a cada 15 minutos, no mesmo fuso', () => {
    // The cadence bounds how late an order missed by BOTH the push and the
    // lost-push queue is imported — and a suspended subscription is exactly
    // that case, since Shopee never replays what it did not deliver.
    expect(gatilhoDe(backfillShopeeOrders).schedule).toBe('every 15 minutes');
    expect(gatilhoDe(backfillShopeeOrders).timeZone).toBe('America/Sao_Paulo');
  });

  it('tem timeoutSeconds 540 — 20 páginas por conta mais um enqueue por pedido', () => {
    expect(endpointOf(backfillShopeeOrders).timeoutSeconds).toBe(540);
  });

  it('vincula exatamente as duas credenciais de parceiro', () => {
    // Every `get_order_list` is HMAC-signed with the partner key even though it
    // is Shop-signed: the token rides in the query, the signature does not.
    const serializado = JSON.stringify(endpointOf(backfillShopeeOrders));
    for (const segredo of SEGREDOS) expect(serializado).toContain(segredo);
  });
});

describe('sweepShopeeAutoArrange (arranjo automático, passo 15b)', () => {
  const OUTROS = Object.entries(AGENDAMENTOS).filter(([nome]) => nome !== 'sweepShopeeAutoArrange');

  /** The tick period in SECONDS, derived from the cron literal — never a constant beside it. */
  const periodoEmSegundos = (): number => {
    const minutos = [...(minutosDoCron(gatilhoDe(sweepShopeeAutoArrange).schedule ?? '') ?? [])];
    minutos.sort((a, b) => a - b);
    expect(minutos.length).toBeGreaterThan(1);
    // The gap to the NEXT tick, the last one wrapping to the first of the next hour.
    const intervalos = minutos.map(
      (minuto, i) => (minutos[i + 1] ?? (minutos[0] ?? Number.NaN) + 60) - minuto,
    );
    // Equidistant, or "the period" would be a lie for some hour of the day.
    expect(new Set(intervalos).size).toBe(1);
    return (intervalos[0] ?? Number.NaN) * 60;
  };

  it('roda a cada 5 minutos, nos minutos :02 :07 … :57, America/Sao_Paulo', () => {
    // The cadence is the sweep's whole term in 1573's 15-minute SLA: for an NF-e
    // validated after the package's last push no push is documented at all, so
    // this tick is the PRIMARY signal and lists the package at most five minutes
    // after Shopee clears `invoice_pending`. The MINUTES are chosen, not
    // inherited — every one is ≡ 2 (mod 5), which no minute of the ten
    // fixed-minute crons is (the derived test below); the two `every N minutes`
    // siblings have no fixed minute to avoid.
    expect(gatilhoDe(sweepShopeeAutoArrange).schedule).toBe(
      '2,7,12,17,22,27,32,37,42,47,52,57 * * * *',
    );
    expect(gatilhoDe(sweepShopeeAutoArrange).timeZone).toBe('America/Sao_Paulo');
  });

  it('⛔ QUASE-FALHA: NÃO é `every 5 minutes` nem `*/5 * * * *` — e os dois co-disparariam com TODOS os doze vizinhos (os `every N minutes` lidos alinhados)', () => {
    // The two spellings a reviewer would write first, each the same cadence at a
    // glance. Both fire on the multiples of five, and EVERY minute the ten
    // fixed-minute crons hold is one — so either would put this sweep's
    // `search_package_list` on the same minute as every other family of Shopee
    // calls, against one undocumented per-APP rate-limit budget. The two
    // `every N minutes` siblings have no fixed minute: they collide here only
    // under the ALIGNED reading `minutosDoCron` applies, and under the
    // unaligned one nothing could avoid them. Derived, not asserted: the same
    // reader the next test uses must SEE the collision, or that test proves
    // nothing about them.
    expect(gatilhoDe(sweepShopeeAutoArrange).schedule).not.toBe('every 5 minutes');
    expect(gatilhoDe(sweepShopeeAutoArrange).schedule).not.toBe('*/5 * * * *');
    for (const quaseFalha of ['every 5 minutes', '*/5 * * * *']) {
      const minutos = new Set(minutosDoCron(quaseFalha) ?? []);
      expect(minutos.size, quaseFalha).toBe(12);
      const colidem = OUTROS.filter(([, fn]) =>
        (minutosDoCron(gatilhoDe(fn).schedule ?? '') ?? []).some((m) => minutos.has(m)),
      ).map(([nome]) => nome);
      expect(colidem.sort(), quaseFalha).toEqual(OUTROS.map(([nome]) => nome).sort());
    }
  });

  it('⚠️ os minutos NÃO cruzam nenhum dos dez crons de minuto fixo (nem os dois `every N minutes`, lidos alinhados) — derivado dos crons, nunca afirmado', () => {
    // Every sibling is read, none skipped: a cron this reader cannot parse is a
    // FAILURE here, never a silent pass — the derived-overlap test of the stock
    // describe skips the `every N minutes` pair, and a step form like
    // `2-57/5` would have been skipped by it too. ⚠️ The claim is exact for the
    // ten fixed-minute crons only. The two `every N minutes` siblings have no
    // fixed minute; they are read ALIGNED (multiples of N from :00), the one
    // reading under which a choice of minutes matters, and under the unaligned
    // one no choice of minutes could avoid them.
    const meus = new Set(minutosDoCron(gatilhoDe(sweepShopeeAutoArrange).schedule ?? '') ?? []);
    // ÂNCORA: the literal really parsed into twelve minutes.
    expect(meus.size).toBe(12);
    // Twelve siblings since the return audit's `reconferirAuditoriasDevolucaoShopee`.
    expect(OUTROS).toHaveLength(12);
    for (const [nome, fn] of OUTROS) {
      const deles = minutosDoCron(gatilhoDe(fn).schedule ?? '');
      expect(deles, nome).not.toBeNull();
      expect(
        (deles ?? []).filter((m) => meus.has(m)),
        nome,
      ).toEqual([]);
    }
  });

  it('a cadência DERIVADA do literal é de 300 s — doze ticks equidistantes por hora', () => {
    expect(periodoEmSegundos()).toBe(300);
  });

  it('tem timeoutSeconds 240 — ABAIXO dos 300 s entre ticks: o prazo da tentativa do Scheduler, sem retry', () => {
    // A tick still running when the next one starts would list the same
    // packages and enqueue each a second time. Shopee guards the arrange itself
    // (`is_shipment_arranged`, `package_already_shipped`), so the overlap would
    // cost duplicate tasks rather than a double ship — the bound is still free.
    // ⚠️ It is a BOUND, not a proof that ticks never overlap: Cloud Scheduler's
    // attempt deadline follows this number and the job sets no retry, and the
    // sweep stops STARTING contas at its own per-tick budget; a call already in
    // flight is bounded only by #1094 (`shopeeCall` sets no timeout), and
    // nothing here shows the platform killing a handler at 240 s.
    const timeout = endpointOf(sweepShopeeAutoArrange).timeoutSeconds;
    expect(timeout).toBe(240);
    expect(timeout as number).toBeLessThan(periodoEmSegundos());
  });

  it('o prazo PRÓPRIO do tique (`PRAZO_DO_TICK_ARRANJO_MS`) fica ABAIXO de timeoutSeconds, com folga para o resumo', () => {
    // The sweep stops STARTING contas at its own budget so the summary line is
    // still written before the platform's deadline, and the contas it left are
    // NAMED (`interrompidoPorPrazo`) rather than lost with the instance. A
    // budget at or above the timeout never fires before the kill. The margin
    // is a heuristic, not a bound: a conta started just under the budget still
    // runs its calls, and only #1094 would bound a hung one.
    const timeoutMs = (endpointOf(sweepShopeeAutoArrange).timeoutSeconds as number) * 1000;
    expect(PRAZO_DO_TICK_ARRANJO_MS).toBeLessThan(timeoutMs);
    expect(timeoutMs - PRAZO_DO_TICK_ARRANJO_MS).toBeGreaterThanOrEqual(30_000);
    // ÂNCORA: a budget that starves every tick would pass the two lines above.
    expect(PRAZO_DO_TICK_ARRANJO_MS).toBeGreaterThanOrEqual(timeoutMs / 2);
  });

  it('⛔ QUASE-FALHA: NÃO é 540 — o teto das outras varreduras por conta, maior que o próprio período', () => {
    // 540 is what a copy of `backfillShopeeOrders` brings along, and it reads
    // as the codebase's house number. Here it is longer than the period itself.
    expect(endpointOf(sweepShopeeAutoArrange).timeoutSeconds).not.toBe(540);
    // ÂNCORA: the mutant really WOULD overlap — otherwise this pin is taste.
    expect(540).toBeGreaterThanOrEqual(periodoEmSegundos());
  });

  it('vincula exatamente as duas credenciais e herda a região inlinada, sem `region:` próprio', () => {
    // Every `search_package_list` / `get_package_detail` is HMAC-signed with the
    // partner key even though it is Shop-signed. The region rides the bare
    // `import './options'` at the top of index.ts (#1108); a per-function
    // `region:` is what a copy from `apps/mercado-livre` would bring.
    expect(segredosDe(sweepShopeeAutoArrange)).toEqual(SEGREDOS);
    expect(endpointOf(sweepShopeeAutoArrange).region).toEqual([process.env.FUNCTIONS_REGION]);
    const fonte = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8');
    expect(fonte).not.toMatch(/^\s*region\s*:/m);
    // ÂNCORA: the file really was read, and really declares this schedule.
    expect(fonte).toContain('export const sweepShopeeAutoArrange = onSchedule(');
  });
});

describe('sweepShopeeReturns (devoluções, passo 17)', () => {
  const OUTROS = Object.entries(AGENDAMENTOS).filter(([nome]) => nome !== 'sweepShopeeReturns');

  /** The tick period in HOURS, read off the cron literal's hour field — never a constant beside it. */
  const periodoEmHoras = (): number => {
    const campoDaHora = gatilhoDe(sweepShopeeReturns).schedule?.split(' ')[1] ?? '';
    const passo = /^\*\/(\d+)$/.exec(campoDaHora);
    expect(passo).not.toBeNull();
    const horas = Number(passo?.[1]);
    expect(Number.isInteger(horas)).toBe(true);
    return horas;
  };

  it('roda a cada 6 horas, aos :35, America/Sao_Paulo', () => {
    // Four ticks a day over a 15-day window: each return is re-read ~60 times,
    // so a missed tick costs nothing, and a return code 29 never announced is
    // reconciled at most six hours late. The MINUTE is chosen, not inherited —
    // :35 is fixed by no sibling (the derived test below).
    expect(gatilhoDe(sweepShopeeReturns).schedule).toBe('35 */6 * * *');
    expect(gatilhoDe(sweepShopeeReturns).timeZone).toBe('America/Sao_Paulo');
  });

  it('⛔ QUASE-FALHA: NÃO é `every 6 hours`, nem `35 6 * * *`, nem `*/35 * * * *`', () => {
    // `every 6 hours` has no fixed minute, so nothing could keep it off its
    // siblings; `35 6 * * *` is ONE character away and runs once a day;
    // `*/35` reads alike and fires at :00 and :35 of EVERY hour.
    for (const quaseFalha of ['every 6 hours', '35 6 * * *', '*/35 * * * *']) {
      expect(gatilhoDe(sweepShopeeReturns).schedule).not.toBe(quaseFalha);
    }
  });

  it('⚠️ o minuto :35 NÃO cruza nenhum vizinho (os `every N minutes` lidos alinhados) — derivado dos crons, nunca afirmado', () => {
    // Every sibling is read, none skipped: a cron this reader cannot parse is a
    // FAILURE here, never a silent pass. A copy of `40 4 * * 1`'s minute — or
    // of the stock tier's :10/:25/:40/:55 — is the mutant this pins.
    const meus = new Set(minutosDoCron(gatilhoDe(sweepShopeeReturns).schedule ?? '') ?? []);
    // ÂNCORA: the literal really parsed into ONE minute.
    expect([...meus]).toEqual([35]);
    expect(OUTROS).toHaveLength(12);
    for (const [nome, fn] of OUTROS) {
      const deles = minutosDoCron(gatilhoDe(fn).schedule ?? '');
      expect(deles, nome).not.toBeNull();
      expect(
        (deles ?? []).filter((m) => meus.has(m)),
        nome,
      ).toEqual([]);
    }
    // QUASE-FALHA: the same reader DOES see a collision on a sibling's minute.
    const vizinhoDeQuarenta = OUTROS.filter(([, fn]) =>
      (minutosDoCron(gatilhoDe(fn).schedule ?? '') ?? []).includes(40),
    ).map(([nome]) => nome);
    expect(vizinhoDeQuarenta.length).toBeGreaterThan(0);
  });

  it('a janela de 15 d − 300 s cobre o período DERIVADO com folga — um tick perdido não custa nada', () => {
    // The window is what makes a missed tick free: a return updated during a
    // failed tick is still inside the NEXT tick's window. Read off the cron.
    const periodoS = periodoEmHoras() * 3_600;
    expect(periodoEmHoras()).toBe(6);
    expect(JANELA_DEVOLUCOES_SEGUNDOS).toBeGreaterThanOrEqual(2 * periodoS);
  });

  it('tem timeoutSeconds 300 — muito abaixo das 6 h entre ticks', () => {
    // Per conta ≤ 10 list calls, 10 batched reads, 200 failure-row reads and
    // 200 sequential enqueues: the gen2 60 s default cannot absorb that, and two
    // ticks can never overlap.
    const timeout = endpointOf(sweepShopeeReturns).timeoutSeconds;
    expect(timeout).toBe(300);
    expect(timeout as number).toBeLessThan(periodoEmHoras() * 3_600);
  });

  it('vincula exatamente as duas credenciais e herda a região inlinada, sem `region:` próprio', () => {
    // Every `get_return_list` is HMAC-signed with the partner key even though it
    // is Shop-signed.
    expect(segredosDe(sweepShopeeReturns)).toEqual(SEGREDOS);
    expect(endpointOf(sweepShopeeReturns).region).toEqual([process.env.FUNCTIONS_REGION]);
    const fonte = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8');
    // ÂNCORA: the file really declares this schedule.
    expect(fonte).toContain('export const sweepShopeeReturns = onSchedule(');
  });
});

describe('reconferirAuditoriasDevolucaoShopee (auditoria de devolução)', () => {
  const OUTROS = Object.entries(AGENDAMENTOS).filter(
    ([nome]) => nome !== 'reconferirAuditoriasDevolucaoShopee',
  );

  it('roda DIARIAMENTE às 07:05, America/Sao_Paulo', () => {
    // An escrow settles in days and a metric moves with its period: a daily
    // re-check is the cadence of what it reads.
    expect(gatilhoDe(reconferirAuditoriasDevolucaoShopee).schedule).toBe('5 7 * * *');
    expect(gatilhoDe(reconferirAuditoriasDevolucaoShopee).timeZone).toBe('America/Sao_Paulo');
  });

  it('⛔ QUASE-FALHA: NÃO é `every 24 hours`, nem `*/5 * * * *`, nem `5 * * * *`', () => {
    // `every 24 hours` fixes no minute; `*/5` fires every five minutes;
    // `5 * * * *` is hourly — twenty-four times the metric paging.
    for (const quaseFalha of ['every 24 hours', '*/5 * * * *', '5 * * * *']) {
      expect(gatilhoDe(reconferirAuditoriasDevolucaoShopee).schedule).not.toBe(quaseFalha);
    }
  });

  it('⚠️ o minuto :05 NÃO cruza nenhum vizinho e é múltiplo de 5 (fora dos ≡ 2 do arranjo) — derivado dos crons', () => {
    const meus = new Set(
      minutosDoCron(gatilhoDe(reconferirAuditoriasDevolucaoShopee).schedule ?? '') ?? [],
    );
    // ÂNCORA: the literal really parsed into ONE minute, a multiple of five.
    expect([...meus]).toEqual([5]);
    expect(5 % 5).toBe(0);
    expect(OUTROS).toHaveLength(12);
    for (const [nome, fn] of OUTROS) {
      const deles = minutosDoCron(gatilhoDe(fn).schedule ?? '');
      expect(deles, nome).not.toBeNull();
      expect(
        (deles ?? []).filter((m) => meus.has(m)),
        nome,
      ).toEqual([]);
    }
  });

  it('tem timeoutSeconds 540 — 50 conferências sequenciais não cabem nos 60 s', () => {
    expect(endpointOf(reconferirAuditoriasDevolucaoShopee).timeoutSeconds).toBe(540);
  });

  it('vincula exatamente as duas credenciais e herda a região inlinada, sem `region:` próprio', () => {
    expect(segredosDe(reconferirAuditoriasDevolucaoShopee)).toEqual(SEGREDOS);
    expect(endpointOf(reconferirAuditoriasDevolucaoShopee).region).toEqual([
      process.env.FUNCTIONS_REGION,
    ]);
    const fonte = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8');
    // ÂNCORA: the file really declares this schedule.
    expect(fonte).toContain('export const reconferirAuditoriasDevolucaoShopee = onSchedule(');
  });
});

describe('sweepShopeeEscrowSettlement', () => {
  it('roda SEMANALMENTE, segunda 05:10 America/Sao_Paulo', () => {
    // Weekly is the cadence of the thing being read: an escrow release lags
    // delivery by 7–15 days, so a daily walk would spend six days out of seven
    // re-reading a window whose every row answers `ignorado-sem-mudanca`. The
    // MINUTE is the other half — :10 keeps the sweep clear of :00/:15/:30/:45
    // (backfill + reprocess) and :20 (lost push), and it sits between the 04:00
    // expiry walk and the 05:45 push monitor, all of which draw on ONE
    // undocumented partner rate-limit budget.
    expect(gatilhoDe(sweepShopeeEscrowSettlement).schedule).toBe('10 5 * * 1');
    expect(gatilhoDe(sweepShopeeEscrowSettlement).timeZone).toBe('America/Sao_Paulo');
  });

  it('⚠️ NÃO é um cron diário — a quase-colisão que um `toContain` deixaria passar', () => {
    // `'10 5 * * *'` is ONE character away, reads identically at a glance, and is
    // a real design alternative that was considered and rejected — which is
    // exactly what makes it dangerous. It would multiply `get_escrow_list` and
    // `get_escrow_detail` by seven against an endpoint whose published rate
    // limit is an empty string.
    expect(gatilhoDe(sweepShopeeEscrowSettlement).schedule).not.toBe('10 5 * * *');
  });

  it('tem timeoutSeconds 540 — 300 liquidações sequenciais mais 20 páginas', () => {
    // Each settlement is one `get_escrow_detail` plus one transaction (~1.2 s),
    // so the per-tick budget is ≈ 370 s and 540 is the gen2 ceiling it is sized
    // against. The gen2 60s default cannot absorb it, and a timeout mid-window
    // advances NOTHING — the tick simply repeats.
    expect(endpointOf(sweepShopeeEscrowSettlement).timeoutSeconds).toBe(540);
  });

  it('vincula exatamente as duas credenciais de parceiro', () => {
    // Every `get_escrow_list`/`get_escrow_detail` is HMAC-signed with the partner
    // key even though it is Shop-signed: the token rides in the query, the
    // signature does not.
    const serializado = JSON.stringify(endpointOf(sweepShopeeEscrowSettlement));
    for (const segredo of SEGREDOS) expect(serializado).toContain(segredo);
  });
});

describe('sweepShopeeStuckReservations', () => {
  it('roda SEMANALMENTE, segunda 04:40 America/Sao_Paulo', () => {
    // Weekly is the cadence of the thing being read, twice over. The HORIZON is
    // what bounds the lateness — `SHOPEE_PEDIDO_TRAVADO_MAX_IDADE_D` is 7 days
    // and a weekly tick makes that an EFFECTIVE 7–14, since a pedido that goes
    // stale just after a tick waits for the next one — and a daily walk would
    // re-read the SAME stuck population seven times, because a reservation
    // nobody released is still stuck tomorrow. That is seven times the
    // `get_order_detail` budget against an endpoint whose published rate limit
    // is `[0,0,0]`, i.e. unknown. The MINUTE is the other half: :40 keeps it
    // clear of :00/:10/:15/:20/:30/:45 (every sibling schedule) and sits between
    // the 04:00 expiry walk and the 05:10 settlement sweep, all of which draw on
    // ONE undocumented partner rate-limit budget.
    expect(gatilhoDe(sweepShopeeStuckReservations).schedule).toBe('40 4 * * 1');
    expect(gatilhoDe(sweepShopeeStuckReservations).timeZone).toBe('America/Sao_Paulo');
  });

  it('⚠️ NÃO é um cron diário — a quase-colisão que um `toContain` deixaria passar', () => {
    // `'40 4 * * *'` is ONE character away, reads identically at a glance, and
    // would multiply the Shopee calls by seven over a population that does not
    // change between ticks — for no extra information at all.
    expect(gatilhoDe(sweepShopeeStuckReservations).schedule).not.toBe('40 4 * * *');
  });

  it('tem timeoutSeconds 540 — 10 páginas, 200 leituras de pagamento e até 204 chamadas por conta', () => {
    // Up to MAX_PAGINAS (10) paged candidate queries of PAGE_LIMIT (200), one
    // whole `pagamentos` subcollection read per candidate (≤ 200), then per
    // conta ⌈200/50⌉ = 4 batched `get_order_detail` calls — up to 204 when an
    // unknown `order_sn` forces the per-order fallback on every batch — plus
    // ≤ 200 enqueues and ≤ 200 aviso round trips, all SEQUENTIAL. That is a
    // ≈ 300 s budget and 540 is the gen2 ceiling it is sized against, so the
    // ceiling is margin rather than a claim that nine minutes is normal. The
    // gen2 60s default cannot absorb even the first batch, and a timeout
    // mid-tick writes nothing partial — there is no cursor document.
    expect(endpointOf(sweepShopeeStuckReservations).timeoutSeconds).toBe(540);
  });

  it('vincula exatamente as duas credenciais de parceiro', () => {
    // Every `get_order_detail` is HMAC-signed with the partner key even though
    // it is Shop-signed: the token rides in the query, the signature does not.
    const serializado = JSON.stringify(endpointOf(sweepShopeeStuckReservations));
    for (const segredo of SEGREDOS) expect(serializado).toContain(segredo);
  });
});

describe('sweepShopeeStock (incremental, passo 12)', () => {
  it('roda a cada quarto de hora nos minutos :10 :25 :40 :55', () => {
    // ⚠️ Os MINUTOS são escolhidos, não herdados, e DUAS sobreposições semanais
    // são aceitas. Dos sete agendamentos que esta codebase já roda, CINCO fixam
    // um minuto — :00 (expiração), :10 (liquidação, segundas 05:10), :20
    // (pushes perdidos), :40 (reservas travadas, segundas 04:40) e :45 (monitor
    // de push, DIÁRIO às 05:45) — e dois são intervalos sem minuto fixo
    // (`every 10 minutes`, `every 15 minutes`). O conjunto ocupado é, portanto,
    // {:00, :10, :15, :20, :30, :40, :45}, e `:10/:25/:40/:55` encontra dois
    // deles: segunda 05:10 com `sweepShopeeEscrowSettlement` (até 300
    // `get_escrow_detail` por conta) e segunda 04:40 com
    // `sweepShopeeStuckReservations` (até 204 `get_order_detail` por conta).
    // Ambas são semanais e ambas sacam do mesmo orçamento por APLICAÇÃO; a
    // saída sem colisão nenhuma é `12,27,42,57`. ⚠️ `monitorShopeePushConfig`
    // NÃO é vizinho deste tique: ele roda `45 5 * * *`.
    expect(gatilhoDe(sweepShopeeStock).schedule).toBe('10,25,40,55 * * * *');
    expect(gatilhoDe(sweepShopeeStock).timeZone).toBe('America/Sao_Paulo');
  });

  it('⚠️ as sobreposições são DERIVADAS dos crons, não afirmadas no comentário', () => {
    // O comentário acima já esteve errado três vezes (um vizinho trocado, dois
    // minutos ausentes do conjunto "ocupado" e uma sobreposição não nomeada), e
    // um comentário é o único registro de por que estes quatro minutos foram
    // sacados de um orçamento que a Shopee não publica. Isto o deriva.
    const minutosFixos = new Map<string, number[]>();
    for (const [nome, fn] of Object.entries(AGENDAMENTOS)) {
      const campo = (gatilhoDe(fn).schedule ?? '').split(' ')[0] ?? '';
      // `every 10 minutes` e `every 15 minutes` não ancoram minuto nenhum.
      if (!/^\d+(,\d+)*$/.test(campo)) continue;
      minutosFixos.set(
        nome,
        campo.split(',').map((m) => Number(m)),
      );
    }
    // Os dois `every N minutes` não ancoram minuto nenhum. O do passo 15b
    // (`sweepShopeeAutoArrange`) ancora DOZE, e nenhum deles toca este tique
    // (≡ 2 mod 5); o do passo 17 (`sweepShopeeReturns`) ancora o :35, que
    // também não; o da auditoria de devolução (`reconferirAuditoriasDevolucaoShopee`)
    // ancora o :05, que também não — por isso `vizinhos` abaixo continua sendo
    // os dois semanais.
    expect([...minutosFixos.keys()].sort()).toEqual(
      [
        'monitorShopeePushConfig',
        'reconferirAuditoriasDevolucaoShopee',
        'sweepShopeeAuthorizationExpiry',
        'sweepShopeeAutoArrange',
        'sweepShopeeEscrowSettlement',
        'sweepShopeeLostPushes',
        'sweepShopeeReturns',
        'sweepShopeeStock',
        'sweepShopeeStockDaily',
        'sweepShopeeStockReconciliacao',
        'sweepShopeeStuckReservations',
      ].sort(),
    );

    // As três varreduras de estoque são a MESMA família (o tique incremental
    // pula os slots 02:10 e 03:10 em código), então os vizinhos são os outros.
    const daFamilia = new Set([
      'sweepShopeeStock',
      'sweepShopeeStockDaily',
      'sweepShopeeStockReconciliacao',
    ]);
    const doTique = new Set([10, 25, 40, 55]);
    const vizinhos = [...minutosFixos.entries()]
      .filter(([nome, minutos]) => !daFamilia.has(nome) && minutos.some((m) => doTique.has(m)))
      .map(([nome]) => nome)
      .sort();
    // ⚠️ EXATAMENTE os dois semanais que o comentário nomeia — e o monitor de
    // push NÃO está entre eles (`45 5 * * *`, diário).
    expect(vizinhos).toEqual(['sweepShopeeEscrowSettlement', 'sweepShopeeStuckReservations']);
    expect(minutosFixos.get('monitorShopeePushConfig')).toEqual([45]);
    expect(minutosFixos.get('sweepShopeeStock')).toEqual([...doTique]);
  });

  it('⚠️ NÃO é `5,20,35,50` — a quase-colisão medida', () => {
    // O par de quase-falha, e ele existe porque o primeiro desenho ERA este: a
    // varredura de pushes perdidos roda `20 */2 * * *`, então `:20` colide com
    // ela em toda hora par. As duas leriam idênticas numa revisão e o custo é
    // invisível — duas famílias de chamadas Shopee no mesmo minuto, no mesmo
    // orçamento não publicado.
    expect(gatilhoDe(sweepShopeeStock).schedule).not.toBe('5,20,35,50 * * * *');
  });

  it('tem timeoutSeconds 540 — N contas × páginas × enfileiramentos sequenciais', () => {
    // Pior caso por tick: N contas, cada uma com as páginas de descoberta
    // limitadas por `MAX_PAGES_PER_SWEEP` e até `maxTasksPerSweep()`
    // enfileiramentos SEQUENCIAIS no Cloud Tasks. O padrão gen2 de 60 s não
    // absorve isso, e 540 é o mesmo teto das outras varreduras por conta.
    expect(endpointOf(sweepShopeeStock).timeoutSeconds).toBe(540);
  });
});

describe('sweepShopeeStockDaily (diário, passo 12)', () => {
  it('roda 02:10 America/Sao_Paulo', () => {
    // O slot é DELE: o wrapper incremental pula exatamente este tick em código,
    // porque um cron não consegue dizer "a cada quarto de hora EXCETO este".
    // Assim os dois nunca disputam os limites, o documento de estado nem a
    // continuação de uma mesma conta.
    expect(gatilhoDe(sweepShopeeStockDaily).schedule).toBe('10 2 * * *');
    expect(gatilhoDe(sweepShopeeStockDaily).timeZone).toBe('America/Sao_Paulo');
  });

  it('⚠️ NÃO roda às 02:00 — o minuto é o que separa os dois blocos de horário', () => {
    // `'0 2 * * *'` é o cron do gêmeo do Mercado Livre e é o que uma cópia
    // traria junto. Aqui ele cairia no minuto :00, que já é um minuto ocupado
    // nesta codebase, e faria os pulos em código do incremental — que testam a
    // faixa [10, 25) — deixarem de casar com o slot do diário.
    expect(gatilhoDe(sweepShopeeStockDaily).schedule).not.toBe('0 2 * * *');
  });
});

describe('sweepShopeeStockReconciliacao (mensal, passo 12)', () => {
  it('roda 03:10 America/Sao_Paulo no dia 1', () => {
    expect(gatilhoDe(sweepShopeeStockReconciliacao).schedule).toBe('10 3 1 * *');
    expect(gatilhoDe(sweepShopeeStockReconciliacao).timeZone).toBe('America/Sao_Paulo');
  });

  it('⚠️ NÃO é um cron DIÁRIO — um caractere separa uma passagem mensal de trinta', () => {
    // `'10 3 * * *'` está a um caractere e leria igual. A reconciliação FORÇA o
    // envio de toda família descoberta (`changedSinceMs = -1`), então rodá-la
    // todo dia é trinta varreduras completas do catálogo por mês contra um
    // limite de chamadas que a Shopee não publica — e não traria informação
    // nova, porque é justamente a deriva lenta que ela corrige.
    expect(gatilhoDe(sweepShopeeStockReconciliacao).schedule).not.toBe('10 3 * * *');
    expect(gatilhoDe(sweepShopeeStockReconciliacao).schedule).not.toBe('10 3 1 * 1');
  });
});

describe('onProdutoShopeeLinkChanged', () => {
  it('escuta produtos/{produtoId}/prodshopee/{linkId}', () => {
    // ⚠️ Pinned against the HANDLE's own path, not a second literal. The leaf
    // name is the VERIFIED Flutter one (#289) — the guessed `produtoshopee`
    // never matched a collection Flutter writes, and the failure was silent:
    // the trigger simply never fires, exactly like a wrong `database`.
    const doHandle = produtoShopeeLinkCollection.resolvePath({ produtoId: '{produtoId}' });

    expect(gatilhoDeEvento(onProdutoShopeeLinkChanged).eventFilterPathPatterns?.document).toBe(
      `${doHandle}/{linkId}`,
    );
    // ÂNCORA: the handle really resolved a wildcard path, so the comparison
    // above cannot be two `undefined`s agreeing.
    expect(doHandle).toBe('produtos/{produtoId}/prodshopee');
  });

  it("⚠️ liga-se ao banco NOMEADO 'default' — não a '(default)'", () => {
    // THE load-bearing assertion of this describe, and it MUST be an exact
    // equality on the parsed field — never a `JSON.stringify(...)
    // .toContain('default')`. The serialized endpoint always carries
    // `"namespace":"(default)"`, and an OMITTED `database` defaults to
    // `"(default)"` too, so a substring check passes in every case and guards
    // nothing. Firestore Enterprise names this project's database literally
    // `default`; a trigger bound to `(default)` deploys fine and never fires.
    expect(gatilhoDeEvento(onProdutoShopeeLinkChanged).eventFilters?.database).toBe('default');
  });

  it("⛔ QUASE-FALHA: um database '(default)' ou ausente é REPROVADO", () => {
    // The near-miss of the assertion above, spelled as the two things a
    // `toContain` cannot distinguish: the sentinel spelling, and no value at
    // all.
    const banco = gatilhoDeEvento(onProdutoShopeeLinkChanged).eventFilters?.database;

    expect(banco).toBeDefined();
    expect(banco).not.toBe('(default)');
  });

  it('declara a região inlinada', () => {
    // ⚠️ Inherited from `setGlobalOptions` (options.ts), NOT declared per
    // function — which is the codebase's own pattern and the reason it is worth
    // asserting: the registration rides the bare `import './options'` at the
    // TOP of index.ts, and a duplicate import further down would merge into it
    // and move the registration AFTER the trigger modules. The functions then
    // deploy fine, to the wrong region (#1108).
    expect(endpointOf(onProdutoShopeeLinkChanged).region).toEqual([process.env.FUNCTIONS_REGION]);
  });

  it('declara retry: true', () => {
    // At-least-once redelivery for TRANSIENT Firestore failures. It is safe
    // ONLY because of how each arm is written: the add is an `arrayUnion`
    // (commutative, idempotent) and the remove re-derives its verdict from a
    // guarded re-read of what is stored NOW — a redelivery replays the ORIGINAL
    // CloudEvent, i.e. the same stale before/after snapshots.
    expect(gatilhoDeEvento(onProdutoShopeeLinkChanged).retry).toBe(true);
  });

  it('NÃO vincula segredo nenhum — nunca chama a Shopee', () => {
    // The sibling of the exact-set assertions below, in the opposite direction.
    // `secrets:` is a whitelist an operator grants one by one, and a needless
    // binding is one more Secret Manager grant that can 403 the function at
    // startup — taking down the owner of `integracoesComProduto`, which is the
    // anchor pre-filter every sweep opens with.
    expect(segredosDe(onProdutoShopeeLinkChanged)).toEqual([]);
  });

  it('⚠️ o id do banco é INLINADO pelo build.mjs, não lido em execução', () => {
    // ⚠️ This has to be a SOURCE assertion, because no runtime assertion can
    // see it: unbundled, `process.env.FIREBASE_DATABASE_ID ?? 'default'`
    // answers `'default'` whether the build inlined anything or not, so the
    // exact-equality test above stays green over the mutation that matters.
    // What breaks in the cloud is narrower — Firebase reads no env during
    // codebase ANALYSIS, so without the `define` the analyzed endpoint carries
    // `undefined` and the trigger is registered against the non-existent
    // `(default)`.
    //
    // ⚠️ `src/lib/admin.ts` reading the same variable at RUNTIME for `getDb()`
    // is a DIFFERENT thing and does not cover this — a reader who sees it there
    // concludes the variable is already handled.
    const build = readFileSync(fileURLToPath(new URL('../build.mjs', import.meta.url)), 'utf8');

    expect(build).toContain("'process.env.FIREBASE_DATABASE_ID': JSON.stringify(databaseId)");
    expect(build).toContain("process.env.FIREBASE_DATABASE_ID || 'default'");
    // ÂNCORA: the file really was read and really is this codebase's build.
    expect(build).toContain("'process.env.FUNCTIONS_REGION': JSON.stringify(region)");
  });
});

describe('as quase-falhas que um `toContain` sozinho não pega', () => {
  it('nenhum dos agendamentos vincula um TERCEIRO segredo', () => {
    // `secrets:` is a whitelist an operator has to grant one by one. A name that
    // drifts in — a typo, a copied line from another channel — deploys fine and
    // then fails the FUNCTION at startup with a Secret Manager 403, taking that
    // schedule down entirely. `toContain('SHOPEE_PARTNER_ID')` cannot see that;
    // the exact set can.
    for (const [nome, fn] of Object.entries(AGENDAMENTOS)) {
      expect(segredosDe(fn), nome).toEqual(SEGREDOS);
    }
  });

  it('os agendamentos são DISTINTOS — nenhum PAR compartilha um cron', () => {
    // All-pairs, not "the first two differ": a copy-paste that left two of the
    // TWELVE on the same cron would satisfy every per-function assertion above
    // taken one at a time, and would run one of them twice while the other
    // never ran at all. ⚠️ TEN since step 12 added the three stock sweeps —
    // which are also the likeliest copy-paste pair in the map, since they are
    // three wrappers over one function — ELEVEN since step 15b added
    // `sweepShopeeAutoArrange`, whose likeliest copy is `backfillShopeeOrders`
    // (it was written on that body's pattern), and TWELVE since step 17 added
    // `sweepShopeeReturns`, written on the auto-arrange sweep's, and THIRTEEN
    // since the return audit's `reconferirAuditoriasDevolucaoShopee`.
    const crons = Object.values(AGENDAMENTOS).map((fn) => gatilhoDe(fn).schedule);
    expect(crons).toHaveLength(13);
    expect(new Set(crons).size).toBe(crons.length);
  });

  it('nenhuma FILA vincula um terceiro segredo — a mesma whitelist dos agendamentos', () => {
    for (const [nome, fn] of Object.entries(FILAS)) {
      expect(segredosDe(fn), nome).toEqual(SEGREDOS);
    }
  });

  it('toda FILA declara retry, vazão e um timeout explícito', () => {
    // Um `onTaskDispatched` sem `timeoutSeconds` roda com o padrão gen2 de 60 s
    // — o que já foi o caso desta função, e o que a importação de pedido do
    // passo 5 estoura. Nada aqui afirma QUAL é o número (isso é de
    // `processNotification.test.ts`); o que se afirma é que existe um, junto
    // com as duas metades da escada de re-tentativa.
    for (const [nome, fn] of Object.entries(FILAS)) {
      const endpoint = endpointOf(fn);
      const trigger = endpoint.taskQueueTrigger as {
        retryConfig?: { maxAttempts?: number; maxBackoffSeconds?: number };
        rateLimits?: { maxConcurrentDispatches?: number };
      };
      expect(typeof endpoint.timeoutSeconds, nome).toBe('number');
      expect(trigger.retryConfig?.maxAttempts, nome).toBeGreaterThan(0);
      expect(trigger.rateLimits?.maxConcurrentDispatches, nome).toBeGreaterThan(0);
      // ⚠️ A invariante que liga os três: a escada inteira — N execuções e os
      // N-1 backoffs ENTRE elas — tem de fechar em no máximo meia janela da
      // varredura quente (que re-conduz um `failed` de mais de 1 h). É a
      // margem, não o "cabe numa hora", que distingue um orçamento honesto de
      // um que só esconde um travamento por mais tempo.
      const tentativas = trigger.retryConfig?.maxAttempts ?? 0;
      const escadaSegundos =
        tentativas * (endpoint.timeoutSeconds as number) +
        Math.max(tentativas - 1, 0) * (trigger.retryConfig?.maxBackoffSeconds ?? 0);
      expect(escadaSegundos, nome).toBeLessThanOrEqual(1800);
    }
  });

  it('todo onTaskDispatched exportado está coberto por FILAS', () => {
    // A gêmea da asserção de exaustividade abaixo, para o outro tipo de
    // gatilho. Sem ela, uma função de fila nova sobe, recebe entregas e nenhum
    // teste jamais lê as suas opções — que é exatamente o buraco em que
    // `processShopeeNotification` viveu do passo 3 ao 5.
    const exportados = Object.entries(modulo as unknown as Record<string, unknown>)
      .filter(([, valor]) => {
        const endpoint = (valor as { __endpoint?: Record<string, unknown> } | null)?.__endpoint;
        return endpoint !== undefined && endpoint.taskQueueTrigger !== undefined;
      })
      .map(([nome]) => nome);
    expect(exportados.sort()).toEqual(Object.keys(FILAS).sort());
  });

  it('todo gatilho de evento exportado está coberto por GATILHOS', () => {
    // A terceira gêmea, e a que fechou o buraco maior: as duas asserções acima
    // percorrem `scheduleTrigger` / `taskQueueTrigger`, então um `onDocument*`
    // exportado não era lido por NADA — nem a região, nem o `database`, nem os
    // segredos, nem o `retry`. O passo 11 (#1519) trouxe o primeiro desta
    // codebase, e é isto que torna crescer o mapa obrigatório em vez de
    // lembrado.
    const exportados = Object.entries(modulo as unknown as Record<string, unknown>)
      .filter(([, valor]) => {
        const endpoint = (valor as { __endpoint?: Record<string, unknown> } | null)?.__endpoint;
        return endpoint !== undefined && endpoint.eventTrigger !== undefined;
      })
      .map(([nome]) => nome);
    expect(exportados.sort()).toEqual(Object.keys(GATILHOS).sort());
  });

  it("todo GATILHO se liga ao banco NOMEADO 'default' — nunca a '(default)' nem a um ausente", () => {
    // The step-11 describe's assertions, walked over the MAP (#1522): with two
    // triggers, a describe that names one leaves the other's `database` read by
    // nothing. Exact equality on the parsed field, never a `toContain` over the
    // serialized endpoint — that blob always carries `"namespace":"(default)"`,
    // so a substring check passes in every case.
    for (const [nome, fn] of Object.entries(GATILHOS)) {
      const banco = gatilhoDeEvento(fn).eventFilters?.database;
      expect(banco, nome).toBe('default');
      // QUASE-FALHA: the sentinel spelling and the absent value, both refused.
      expect(banco, nome).toBeDefined();
      expect(banco, nome).not.toBe('(default)');
    }
  });

  it('todo GATILHO declara retry: true, a região inlinada e NENHUM segredo', () => {
    // `retry: true` is at-least-once for transient Firestore failures; without
    // it the event is dropped on the first one. The region rides the bare
    // `import './options'` at the top of index.ts (#1108). And no trigger here
    // calls Shopee — a needless `secrets:` binding is one more Secret Manager
    // grant that can 403 the function at startup.
    for (const [nome, fn] of Object.entries(GATILHOS)) {
      expect(gatilhoDeEvento(fn).retry, nome).toBe(true);
      expect(endpointOf(fn).region, nome).toEqual([process.env.FUNCTIONS_REGION]);
      expect(segredosDe(fn), nome).toEqual([]);
    }
  });

  it('todo GATILHO escuta o caminho da sua linha em CAMINHOS_DOS_GATILHOS — e dois nunca o mesmo', () => {
    // A guessed collection name deploys fine and never fires, exactly like a
    // wrong `database`. Distinctness catches a whole trigger copy-pasted with
    // the first one's `document:` kept.
    const caminhos: string[] = [];
    for (const [nome, fn] of Object.entries(GATILHOS)) {
      const esperado = CAMINHOS_DOS_GATILHOS[nome as keyof typeof GATILHOS];
      const caminho = gatilhoDeEvento(fn).eventFilterPathPatterns?.document;
      expect(caminho, nome).toBe(`${esperado.colecao}/${esperado.folha}`);
      // ÂNCORA: the handle really resolved a wildcard path.
      expect(esperado.colecao, nome).toBe(esperado.ancora);
      caminhos.push(caminho ?? '');
    }
    expect(new Set(caminhos).size).toBe(caminhos.length);
    expect(Object.keys(CAMINHOS_DOS_GATILHOS).sort()).toEqual(Object.keys(GATILHOS).sort());
  });

  it('as TRÊS famílias são DISJUNTAS — nada é agendamento, fila e gatilho ao mesmo tempo', () => {
    // Um export que aparecesse em dois mapas satisfaria as duas asserções de
    // exaustividade correspondentes e teria as suas opções lidas pelo conjunto
    // errado. Os TRÊS pares, não só o primeiro: com três famílias há três
    // maneiras de duplicar, e duas delas passariam por uma verificação escrita
    // para duas.
    const familias = { AGENDAMENTOS, FILAS, GATILHOS };
    const pares = [
      ['AGENDAMENTOS', 'FILAS'],
      ['AGENDAMENTOS', 'GATILHOS'],
      ['FILAS', 'GATILHOS'],
    ] as const;

    for (const [a, b] of pares) {
      const naPrimeira = new Set(Object.keys(familias[a]));
      for (const nome of Object.keys(familias[b])) {
        expect(naPrimeira.has(nome), `${nome} está em ${a} E em ${b}`).toBe(false);
      }
    }
  });

  it('todo onSchedule exportado está coberto por um describe acima', () => {
    // THE exhaustiveness assertion. Without it, a new schedule is uncovered
    // until somebody remembers to grow this file — which is precisely what
    // happened between step 3 and step 4, and the failure mode is silent: the
    // function deploys, fires on whatever cron it declared, and no test ever
    // reads it. It enumerates the module's own exports rather than a list, so
    // there is nothing to keep in sync but `AGENDAMENTOS` itself.
    const exportados = Object.entries(modulo as unknown as Record<string, unknown>)
      .filter(([, valor]) => {
        const endpoint = (valor as { __endpoint?: Record<string, unknown> } | null)?.__endpoint;
        return endpoint !== undefined && endpoint.scheduleTrigger !== undefined;
      })
      .map(([nome]) => nome);
    expect(exportados.sort()).toEqual(Object.keys(AGENDAMENTOS).sort());
    // ⚠️ The COUNT as well, the `FILAS` precedent below: ten in index.ts plus
    // the three of ./sweepStock since the return audit's re-check. A map that grows while every
    // document's count stays put is a list again — `ci-shopee.yml`,
    // `CLAUDE.md` and `DEPLOY.md` each say this number in prose.
    expect(exportados).toHaveLength(13);
    expect(exportados).toContain('sweepShopeeAutoArrange');
    expect(exportados).toContain('sweepShopeeReturns');
    expect(exportados).toContain('reconferirAuditoriasDevolucaoShopee');
  });
});

describe('o nome do export da fila', () => {
  it('é exatamente SHOPEE_NOTIFICATION_QUEUE — o alvo do enqueue', () => {
    // The deployed function name IS the export key, and the receiver enqueues
    // against the constant. `index.ts` asserts the pair at module load (so a
    // half-rename fails Firebase's codebase analysis loudly); this pins the same
    // property offline, where the failure names itself. A drift here is silent
    // in production: the Admin SDK happily enqueues onto a queue path that does
    // not exist and the task simply never arrives.
    expect(SHOPEE_NOTIFICATION_QUEUE in modulo).toBe(true);
    expect((modulo as unknown as Record<string, unknown>)[SHOPEE_NOTIFICATION_QUEUE]).toBeDefined();
  });
});

describe('processShopeeMassImport', () => {
  it('é a SEGUNDA fila da codebase', () => {
    // ⚠️ Não é contagem por contagem. Até o passo 9 esta codebase tinha UMA
    // fila, e o docblock do `FILAS` registra o buraco em que ela viveu: o teste
    // de exaustividade percorre `scheduleTrigger`, então um segundo
    // `onTaskDispatched` que ninguém pusesse no mapa subiria, receberia
    // despachos e teria as suas opções lidas por NADA. Esta asserção é o que
    // torna o mapa um fato verificável em vez de uma lista que alguém lembrou
    // de crescer: as filas são exportadas, são DISTINTAS entre si, e o módulo
    // não exporta uma a mais (isso é do teste de exaustividade acima).
    //
    // ⚠️ O passo 12 trouxe a TERCEIRA (`sendShopeeStock`), o passo 13 a
    // QUARTA (`processShopeePriceSync`) e o passo 14 a QUINTA
    // (`processShopeeNfeUpload`), e é por isto que os dois literais
    // abaixo moram aqui: um mapa que cresce sem que a contagem cresça junto
    // volta a ser uma lista, e a asserção passaria descrevendo uma codebase
    // que não existe mais.
    const comFila = Object.entries(modulo as unknown as Record<string, unknown>)
      .filter(([, valor]) => {
        const endpoint = (valor as { __endpoint?: Record<string, unknown> } | null)?.__endpoint;
        return endpoint !== undefined && endpoint.taskQueueTrigger !== undefined;
      })
      .map(([nome]) => nome);
    expect(comFila.sort()).toEqual([
      'processShopeeMassImport',
      'processShopeeNfeUpload',
      'processShopeeNotification',
      'processShopeePriceSync',
      'sendShopeeStock',
    ]);
    expect(Object.keys(FILAS)).toHaveLength(5);
    expect(processShopeeMassImport).not.toBe(processShopeeNotification);
    expect(sendShopeeStock).not.toBe(processShopeeMassImport);
    expect(processShopeePriceSync).not.toBe(sendShopeeStock);
    expect(processShopeePriceSync).not.toBe(processShopeeMassImport);
    expect(processShopeeNfeUpload).not.toBe(processShopeePriceSync);
    expect(processShopeeNfeUpload).not.toBe(sendShopeeStock);
  });

  it('o nome do export é exatamente SHOPEE_MASS_IMPORT_QUEUE', () => {
    // Gêmea da asserção da fila de notificação, e o risco é MAIOR aqui: esta
    // função reenfileira contra a própria fila a cada continuação de varredura
    // ou de dreno, então um rename pela metade não quebra o começo do job —
    // quebra a CONTINUAÇÃO, e o job fica `running` para sempre sem nada que o
    // re-conduza. `index.ts` afirma o par na carga do módulo (a análise de
    // codebase do Firebase falha alto); isto fixa a mesma propriedade offline.
    expect(SHOPEE_MASS_IMPORT_QUEUE in modulo).toBe(true);
    expect((modulo as unknown as Record<string, unknown>)[SHOPEE_MASS_IMPORT_QUEUE]).toBeDefined();
    expect(SHOPEE_MASS_IMPORT_QUEUE).not.toBe(SHOPEE_NOTIFICATION_QUEUE);
  });
});

describe('sendShopeeStock (passo 12)', () => {
  it('é a TERCEIRA fila, e o nome do export é exatamente SHOPEE_STOCK_SEND_QUEUE', () => {
    // Gêmea das duas asserções acima, e aqui o risco é o MAIOR dos três: esta
    // função reenfileira contra a PRÓPRIA fila em dois braços — a conta pausada
    // e o 429 — então um rename pela metade não quebra o primeiro despacho,
    // quebra a varredura NO MEIO. As tasks que saíram antes da pausa chegaram,
    // as reenfileiradas miram uma fila que não existe, e toda superfície segue
    // reportando sucesso enquanto aqueles anúncios ficam com a quantidade
    // antiga. `index.ts` afirma o par na carga do módulo (a análise de codebase
    // do Firebase falha alto); isto fixa a mesma propriedade offline.
    expect(SHOPEE_STOCK_SEND_QUEUE in modulo).toBe(true);
    expect((modulo as unknown as Record<string, unknown>)[SHOPEE_STOCK_SEND_QUEUE]).toBeDefined();
    expect(SHOPEE_STOCK_SEND_QUEUE).not.toBe(SHOPEE_NOTIFICATION_QUEUE);
    expect(SHOPEE_STOCK_SEND_QUEUE).not.toBe(SHOPEE_MASS_IMPORT_QUEUE);
  });

  it('a terceira trava de rename é um `if` PRÓPRIO que nomeia o seu arquivo', () => {
    // ⚠️ O que está sendo fixado não é "existe uma trava" — é que ela nomeia o
    // ARQUIVO a consertar. Um laço sobre as três constantes satisfaria qualquer
    // asserção de "o par foi comparado" e produziria uma mensagem com o caminho
    // INTERPOLADO; quem lê o erro no meio de um deploy precisa do caminho
    // literal, e as três constantes moram em três módulos diferentes.
    //
    // A asserção é textual porque a propriedade é textual: a frase inteira,
    // caminho incluído, tem de existir como UM literal. Um
    // `` `…drift: functions/src/${arquivo} must export…` `` não contém esta
    // substring, e é exatamente esse o mutante.
    const fonte = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8');

    expect(fonte).toContain(
      "'[shopee] function-name drift: functions/src/sendStock.ts must export a '",
    );
    expect(fonte).toContain('if (!(SHOPEE_STOCK_SEND_QUEUE in stockSendHandlers))');
    // ÂNCORA: as travas são CINCO desde o passo 14, e cada uma nomeia um
    // arquivo diferente — uma frase que aparecesse duas vezes seria uma cópia
    // que esqueceu o nome.
    const travas = fonte.match(/function-name drift: functions\/src\/[A-Za-z]+\.ts/g) ?? [];
    expect(travas.sort()).toEqual([
      'function-name drift: functions/src/processMassImport.ts',
      'function-name drift: functions/src/processNfeUpload.ts',
      'function-name drift: functions/src/processNotification.ts',
      'function-name drift: functions/src/processPriceSync.ts',
      'function-name drift: functions/src/sendStock.ts',
    ]);
  });
});

describe('processShopeePriceSync (passo 13)', () => {
  it('é a ÚNICA função da codebase em CPU fracionada', () => {
    // CPU fracionada exige `concurrency: 1`: num gatilho do Firestore ou num
    // receptor isso responde 429 a uma rajada. Uma segunda função aqui é uma
    // decisão a medir, não um copiar-e-colar (`DEPLOY.md`, "Fractional CPU").
    const comCpu = Object.entries(modulo)
      .filter(([, fn]) => {
        const ep = (fn as unknown as { __endpoint?: Record<string, unknown> }).__endpoint;
        return ep !== undefined && ep.cpu !== undefined;
      })
      .map(([nome]) => nome);
    expect(comCpu).toEqual(['processShopeePriceSync']);
  });

  it('é a QUARTA fila, e o nome do export é exatamente SHOPEE_PRICE_SYNC_QUEUE', () => {
    // Gêmea das três asserções acima (M48). O risco é o da importação em massa
    // com um TERCEIRO braço: o job reenfileira contra a PRÓPRIA fila a cada
    // continuação de plano ou dreno, na pausa por rajada e no parque da cota
    // diária — então um rename pela metade não quebra o primeiro despacho da
    // rota, quebra a CONTINUAÇÃO, e o job fica `running` até a recuperação de
    // órfão de seis horas. `index.ts` afirma o par na carga do módulo; isto
    // fixa a mesma propriedade offline.
    expect(SHOPEE_PRICE_SYNC_QUEUE).toBe('processShopeePriceSync');
    expect(SHOPEE_PRICE_SYNC_QUEUE in modulo).toBe(true);
    expect((modulo as unknown as Record<string, unknown>)[SHOPEE_PRICE_SYNC_QUEUE]).toBe(
      processShopeePriceSync,
    );
    expect(SHOPEE_PRICE_SYNC_QUEUE).not.toBe(SHOPEE_NOTIFICATION_QUEUE);
    expect(SHOPEE_PRICE_SYNC_QUEUE).not.toBe(SHOPEE_MASS_IMPORT_QUEUE);
    expect(SHOPEE_PRICE_SYNC_QUEUE).not.toBe(SHOPEE_STOCK_SEND_QUEUE);
  });

  it('a quarta trava de rename é um `if` PRÓPRIO que nomeia o seu arquivo', () => {
    // A mesma propriedade textual da terceira: a frase inteira, caminho
    // incluído, existe como UM literal, e a condição testa a constante do PREÇO
    // contra o namespace do módulo do PREÇO — um `if` copiado que esquecesse um
    // dos dois nomes compilaria e compararia o par errado.
    const fonte = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8');

    expect(fonte).toContain(
      "'[shopee] function-name drift: functions/src/processPriceSync.ts must export a '",
    );
    expect(fonte).toContain('if (!(SHOPEE_PRICE_SYNC_QUEUE in priceSyncHandlers))');
    expect(fonte).toContain("import * as priceSyncHandlers from './processPriceSync';");
  });

  it('PAR: maxAttempts da fila === ENVIO_PRECO_MAX_TENTATIVAS — a última tentativa do job É a da fila', () => {
    // O job compara `retryCount` com `ENVIO_PRECO_MAX_TENTATIVAS - 1` para
    // decidir carimbar `failed` em vez de relançar. Uma fila com MAIS
    // tentativas carimbaria antes da última; uma com MENOS descartaria a task
    // com o job `running` — e nada re-conduz esta fila. Lido do ENDPOINT
    // declarado, não da fonte: é o número que o deploy grava na fila.
    const gatilho = endpointOf(processShopeePriceSync).taskQueueTrigger as {
      retryConfig?: { maxAttempts?: number };
    };
    expect(gatilho.retryConfig?.maxAttempts).toBe(ENVIO_PRECO_MAX_TENTATIVAS);
    // QUASE-IGUAL: a constante continua sendo 3 — o número que a escada de
    // 1500 s pressupõe (3 × 300 + 2 × 300).
    expect(ENVIO_PRECO_MAX_TENTATIVAS).toBe(3);
    expect(endpointOf(processShopeePriceSync).timeoutSeconds).toBe(300);
  });
});

describe('onNfeAprovadaShopee (passo 14)', () => {
  it('escuta pedidos/{pedidoId}/nfev4/{nfeId} — a meta do schema e o handle concordam', () => {
    // ⚠️ Two sources that must agree, and both are pinned: the trigger reads
    // `nfeMeta.collectionPath` and every handler read goes through
    // `nfev4Collection`. A trigger on one path and a handler reading another
    // would enqueue tasks that answer `nfe-nao-encontrada` for ever.
    const doHandle = nfev4Collection.resolvePath({ pedidoId: '{pedidoId}' });

    expect(gatilhoDeEvento(onNfeAprovadaShopee).eventFilterPathPatterns?.document).toBe(
      `${nfeMeta.collectionPath}/{nfeId}`,
    );
    expect(nfeMeta.collectionPath).toBe(doHandle);
    // ÂNCORA: neither side is `undefined`, and the leaf is the real one.
    expect(doHandle).toBe('pedidos/{pedidoId}/nfev4');
  });

  it("⚠️ liga-se ao banco NOMEADO 'default', com retry e sem segredo", () => {
    expect(gatilhoDeEvento(onNfeAprovadaShopee).eventFilters?.database).toBe('default');
    expect(gatilhoDeEvento(onNfeAprovadaShopee).retry).toBe(true);
    expect(segredosDe(onNfeAprovadaShopee)).toEqual([]);
  });

  it('⛔ o export NÃO se chama `onNfeAprovada` — o nome que o Mercado Livre já implanta', () => {
    // Function names are per PROJECT, not per codebase, and nothing in the repo
    // asserts cross-codebase uniqueness (register row 201, #1707): a Shopee
    // `onNfeAprovada` would replace — or be replaced by — Mercado Livre's at
    // deploy time. PAR: the Shopee name is exported; QUASE-FALHA: the ML one
    // is not.
    expect('onNfeAprovadaShopee' in modulo).toBe(true);
    expect('onNfeAprovada' in modulo).toBe(false);
  });
});

describe('processShopeeNfeUpload (passo 14)', () => {
  it('é a QUINTA fila, e o nome do export é exatamente SHOPEE_NFE_UPLOAD_QUEUE', () => {
    // Gêmea das quatro asserções acima. Aqui há produtores FORA do handler — o
    // gatilho e a rota `/enviar-nfe` — além das autorreenfileiradas (SERPRO,
    // pausas, reverificação), então um rename pela metade derruba o PRIMEIRO
    // envio de toda NF-e aprovada com os dois produtores respondendo sucesso, e
    // não há varredura de NF-e para achá-la depois.
    expect(SHOPEE_NFE_UPLOAD_QUEUE).toBe('processShopeeNfeUpload');
    expect(SHOPEE_NFE_UPLOAD_QUEUE in modulo).toBe(true);
    expect((modulo as unknown as Record<string, unknown>)[SHOPEE_NFE_UPLOAD_QUEUE]).toBe(
      processShopeeNfeUpload,
    );
    expect(SHOPEE_NFE_UPLOAD_QUEUE).not.toBe(SHOPEE_NOTIFICATION_QUEUE);
    expect(SHOPEE_NFE_UPLOAD_QUEUE).not.toBe(SHOPEE_MASS_IMPORT_QUEUE);
    expect(SHOPEE_NFE_UPLOAD_QUEUE).not.toBe(SHOPEE_STOCK_SEND_QUEUE);
    expect(SHOPEE_NFE_UPLOAD_QUEUE).not.toBe(SHOPEE_PRICE_SYNC_QUEUE);
  });

  it('a quinta trava de rename é um `if` PRÓPRIO que nomeia o seu arquivo', () => {
    const fonte = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8');

    expect(fonte).toContain(
      "'[shopee] function-name drift: functions/src/processNfeUpload.ts must export a '",
    );
    expect(fonte).toContain('if (!(SHOPEE_NFE_UPLOAD_QUEUE in nfeUploadHandlers))');
    expect(fonte).toContain("import * as nfeUploadHandlers from './processNfeUpload';");
  });

  it('PAR: maxAttempts da fila === NFE_SHOPEE_MAX_TENTATIVAS — a última tentativa do handler É a da fila', () => {
    // The handler finalizes a transient (`canal-indisponivel` + one recheck)
    // when `retryCount >= NFE_SHOPEE_MAX_TENTATIVAS - 1`. A queue with MORE
    // attempts would finalize before its real last one; one with FEWER would
    // drop a task on a rethrow meant to be retried — and with no NF-e sweep,
    // that upload would never happen. Read off the ENDPOINT.
    const gatilho = endpointOf(processShopeeNfeUpload).taskQueueTrigger as {
      retryConfig?: { maxAttempts?: number; maxBackoffSeconds?: number };
    };
    expect(gatilho.retryConfig?.maxAttempts).toBe(NFE_SHOPEE_MAX_TENTATIVAS);
    // QUASE-IGUAL: the constant is still 4 and the timeout still 120 — the pair
    // the 1380 s ladder presupposes (4 × 120 + 3 × 300), the only 4-attempt
    // ladder of the five, below the three 1500 s ones.
    expect(NFE_SHOPEE_MAX_TENTATIVAS).toBe(4);
    expect(endpointOf(processShopeeNfeUpload).timeoutSeconds).toBe(120);
    const escada =
      NFE_SHOPEE_MAX_TENTATIVAS * 120 +
      (NFE_SHOPEE_MAX_TENTATIVAS - 1) * (gatilho.retryConfig?.maxBackoffSeconds ?? 0);
    expect(escada).toBe(1380);
  });
});
