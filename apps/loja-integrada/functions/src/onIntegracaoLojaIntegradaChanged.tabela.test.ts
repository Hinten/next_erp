import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DisposicaoIntFrete } from '@delfrance/data/admin/frete';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';

import {
  LiTarefasDesligadasError,
  LiTarefasTransitoriasError,
} from '../../lib/lojaIntegrada/estoque/reconcile/agendadorReconcile';
import type { DocData } from '../../lib/lojaIntegrada/testing/fakeDb';

/**
 * The conta trigger's THIRD arm, the tabela re-point (master plan step 13, PR 13-f4), as WIRED in
 * the trigger: what reaches the arm, that it shares the write with the other two arms without
 * either one changing the other's work, and what the handler does with its failures. What the arm
 * DECIDES (the truth table, the valves, the name) is
 * `lib/lojaIntegrada/preco/gatilhoTabelaPrecoLi.test.ts`; the dispatched positive is
 * `lib/lojaIntegrada/preco/gatilhoTabelaPrecoLi.tasks.test.ts`.
 *
 * The harness is the shipped trigger suite's (`onIntegracaoLojaIntegradaChanged.test.ts`, which
 * this file never edits): the effect of the freight arm mocked, its gate the REAL predicate, the
 * handle counted, and the reads-queue producer root recorded. Absences are pinned here, offline:
 * an emulator cannot prove that a function did nothing, and a spelling-only update dispatched there
 * would meet the same-minute `adiar` of a run it fired wrongly and pass anyway.
 */
const core = vi.hoisted(() => ({
  reconciliar: vi.fn<(db: Firestore, integracaoId: string) => Promise<DisposicaoIntFrete>>(),
}));
vi.mock('@delfrance/data/admin/frete', async (importOriginal) => {
  const real = await importOriginal<typeof import('@delfrance/data/admin/frete')>();
  return {
    ...real,
    intFreteContaSync: (...args: Parameters<typeof real.intFreteContaSync>) => ({
      ...real.intFreteContaSync(...args),
      reconciliarIntFreteDaConta: core.reconciliar,
    }),
  };
});

const DB = { sentinela: 'o db do getDb' } as unknown as Firestore;
const admin = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock('./lib/admin', () => ({ getDb: admin.getDb }));

/** The reads-queue producer root both enqueue arms share: every enqueue it was handed, recorded. */
const reconcile = vi.hoisted(() => ({
  raiz: vi.fn(),
  enfileirados: [] as { tarefa: unknown; opcoes: unknown }[],
}));
vi.mock('./agendador', async (importOriginal) => {
  const real = await importOriginal<typeof import('./agendador')>();
  return { ...real, criarAgendadorReconcileEstoqueLiDoAmbiente: reconcile.raiz };
});

const { onIntegracaoLojaIntegradaChanged } = await import('./onIntegracaoLojaIntegradaChanged');

/* ---------------------------------- fixtures ------------------------------ */

const CONTA_ID = 'conta-li-tabela-1';
const LINHA_FRETE = '[loja-integrada] onIntegracaoLojaIntegradaChanged';
const LINHA_TABELA = '[loja-integrada/preco] reconcile da tabela — execução completa enfileirada';
/** A conta name no log line may carry. */
const NOME = 'Nome de conta que nunca vai ao log';

/** Invented tabela and depósito ids. */
const TAB_UM = 'tab-normal-um';
const TAB_DOIS = 'tab-normal-dois';
const DEP_UM = 'dep-um';
const DEP_DOIS = 'dep-dois';

const canonica = (id: string): string => `documents/listaDePrecos/${id}`;
const nua = (id: string): string => `listaDePrecos/${id}`;

/** A Loja Integrada conta WITH a depósito and a normal tabela, every mirrored field present. */
const conta = (over: DocData = {}): DocData => ({
  tipo: INTEGRACAO_TIPO.lojaIntegrada,
  nome: NOME,
  ativo: true,
  filialIntegracaoPedidoOuterRef: 'documents/filiais/f-1',
  dataCadastro: 1_700_000_000_000,
  depositoOuterRef: `documents/depositos/${DEP_UM}`,
  tabelaNormalOuterRef: canonica(TAB_UM),
  ...over,
});

const DISPOSICAO: DisposicaoIntFrete = {
  action: 'atualizado',
  intFreteId: `lojaIntegrada-${CONTA_ID}`,
  campos: ['nome'],
};

type Snap = {
  exists: boolean;
  data: () => DocData;
  updateTime?: { seconds: number; nanoseconds: number };
};
type Evento = {
  data: { before: Snap; after: Snap } | undefined;
  params: { integracaoId: string };
  time: string;
};

type Carimbo = { seconds: number; nanoseconds: number };
/** The after side's commit stamp in every event: 2026-10-15T12:00:00.123456Z. */
const ATUALIZADO_EM: Carimbo = { seconds: 1_760_529_600, nanoseconds: 123_456_000 };
/**
 * The before side's: ten minutes EARLIER, so a run named by the wrong side would carry another
 * name (the shipped harness hands both sides one stamp and cannot tell them apart).
 */
const ANTES_EM: Carimbo = { seconds: 1_760_529_000, nanoseconds: 111_111_000 };
const US = String(1_760_529_600_123_456);
const EXECUCAO_TABELA = `estoque-reconcile-tabela-${US}`;
const EXECUCAO_DEPOSITO = `estoque-reconcile-deposito-${US}`;

/** The run a re-point committed at `c` names (the app's µs: seconds, then truncated ns). */
const execucaoTabelaDe = (c: Carimbo): string =>
  `estoque-reconcile-tabela-${String(c.seconds * 1_000_000 + Math.floor(c.nanoseconds / 1_000))}`;

function snap(data: DocData | null, updateTime: Carimbo): Snap {
  return { exists: data != null, data: () => data ?? {}, updateTime };
}

function run(
  before: DocData | null,
  after: DocData | null,
  carimbos: { readonly antes: Carimbo; readonly depois: Carimbo } = {
    antes: ANTES_EM,
    depois: ATUALIZADO_EM,
  },
): Promise<unknown> {
  return (onIntegracaoLojaIntegradaChanged as unknown as { run(e: Evento): Promise<unknown> }).run({
    data: { before: snap(before, carimbos.antes), after: snap(after, carimbos.depois) },
    params: { integracaoId: CONTA_ID },
    time: '2026-10-15T12:00:00.000Z',
  });
}

const tarefa = (execucaoId: string) => ({
  tarefa: { tipo: 'estoque-reconcile', execucaoId, seq: 0 },
  opcoes: { atrasoS: 0 },
});

let info: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error(
      'onIntegracaoLojaIntegradaChanged.tabela.test: o fetch global não pode ser chamado',
    );
  });
  vi.clearAllMocks();
  reconcile.enfileirados.length = 0;
  reconcile.raiz.mockImplementation(() => ({
    enfileirar: async (t: unknown, opcoes: unknown) => {
      reconcile.enfileirados.push({ tarefa: t, opcoes });
    },
  }));
  // The lane's shape: both valves `dry-run`, the price setting unset (its default reads).
  vi.stubEnv('LOJA_INTEGRADA_MODO_ESTOQUE', 'dry-run');
  vi.stubEnv('LOJA_INTEGRADA_MODO_PRECO', 'dry-run');
  vi.stubEnv('LOJA_INTEGRADA_PRECO_PROMO_LIMPO', '');
  admin.getDb.mockImplementation(() => DB);
  core.reconciliar.mockResolvedValue(DISPOSICAO);
  info = vi.spyOn(logger, 'info').mockImplementation(() => {});
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  info.mockRestore();
  warn.mockRestore();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/* -------------------------------------------------------------------------- */

describe('onIntegracaoLojaIntegradaChanged — the TABELA arm (master plan step 13, PR 13-f4)', () => {
  it('a tabela-only re-point at price dry-run enqueues ONE full run, seq 0, at once, named by the after side’s update time — zero reads, one line', async () => {
    await run(conta(), conta({ tabelaNormalOuterRef: canonica(TAB_DOIS) }));

    expect(reconcile.enfileirados).toEqual([tarefa(EXECUCAO_TABELA)]);
    expect(reconcile.raiz).toHaveBeenCalledTimes(1);
    // The freight filter ignores tabela fields: no handle, no reconcile.
    expect(admin.getDb).not.toHaveBeenCalled();
    expect(core.reconciliar).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledExactlyOnceWith(LINHA_TABELA, {
      integracaoId: CONTA_ID,
      execucaoId: EXECUCAO_TABELA,
    });
    expect(warn).not.toHaveBeenCalled();
    const linhas = JSON.stringify(info.mock.calls);
    for (const valor of [NOME, TAB_UM, TAB_DOIS, DEP_UM]) expect(linhas).not.toContain(valor);
  });

  it('the same write with the PRICE valve unset (stock dry-run) enqueues nothing and never builds the producer', async () => {
    vi.stubEnv('LOJA_INTEGRADA_MODO_PRECO', '');

    await run(conta(), conta({ tabelaNormalOuterRef: canonica(TAB_DOIS) }));

    expect(reconcile.raiz).not.toHaveBeenCalled();
    expect(reconcile.enfileirados).toEqual([]);
    expect(admin.getDb).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('the depósito AND the tabela moved on one write, both valves dry-run: exactly ONE enqueue, the depósito arm’s', async () => {
    await run(
      conta(),
      conta({
        depositoOuterRef: `documents/depositos/${DEP_DOIS}`,
        tabelaNormalOuterRef: canonica(TAB_DOIS),
      }),
    );

    expect(reconcile.enfileirados).toEqual([tarefa(EXECUCAO_DEPOSITO)]);
    // NEAR-MISS: the depósito alone names the same depósito run; the tabela alone the tabela run.
    reconcile.enfileirados.length = 0;
    await run(conta(), conta({ depositoOuterRef: `documents/depositos/${DEP_DOIS}` }));
    await run(conta(), conta({ tabelaNormalOuterRef: canonica(TAB_DOIS) }));
    expect(reconcile.enfileirados).toEqual([tarefa(EXECUCAO_DEPOSITO), tarefa(EXECUCAO_TABELA)]);
  });

  it('the freight arm and the tabela arm on ONE write (a rename and a re-point): the freight doc reconciled AND the run enqueued — two lines', async () => {
    await run(conta(), conta({ nome: 'Outro nome', tabelaNormalOuterRef: canonica(TAB_DOIS) }));

    expect(core.reconciliar).toHaveBeenCalledExactlyOnceWith(DB, CONTA_ID);
    expect(reconcile.enfileirados).toEqual([tarefa(EXECUCAO_TABELA)]);
    expect(info.mock.calls.map((c: readonly unknown[]) => c[0])).toEqual([
      LINHA_FRETE,
      LINHA_TABELA,
    ]);
  });

  it('a transient enqueue failure of the tabela arm propagates to the Eventarc retry, the SAME object (the name keeps the retry idempotent)', async () => {
    const falha = new LiTarefasTransitoriasError('FirebaseFunctionsError', 'unavailable', 503);
    reconcile.raiz.mockImplementation(() => ({
      enfileirar: async () => {
        throw falha;
      },
    }));

    await expect(run(conta(), conta({ tabelaNormalOuterRef: canonica(TAB_DOIS) }))).rejects.toBe(
      falha,
    );
    expect(info).not.toHaveBeenCalled();
  });

  it('a deterministic SDK failure propagates too, the same object', async () => {
    const falha = Object.assign(new Error('task queue refused'), {
      code: 'functions/invalid-argument',
    });
    reconcile.raiz.mockImplementation(() => ({
      enfileirar: async () => {
        throw falha;
      },
    }));

    await expect(run(conta(), conta({ tabelaNormalOuterRef: canonica(TAB_DOIS) }))).rejects.toBe(
      falha,
    );
  });

  it('the closed sweep-only valve resolves the handler with ONE warning and nothing enqueued', async () => {
    reconcile.raiz.mockImplementation(() => ({
      enfileirar: async () => {
        throw new LiTarefasDesligadasError();
      },
    }));

    await expect(
      run(conta(), conta({ tabelaNormalOuterRef: canonica(TAB_DOIS) })),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledExactlyOnceWith(
      '[loja-integrada/preco] reconcile da tabela — tarefas desligadas, nada enfileirado',
      { integracaoId: CONTA_ID, execucaoId: EXECUCAO_TABELA },
    );
    expect(info).not.toHaveBeenCalled();
  });

  it('a CREATE with a depósito and tabelas enqueues nothing (the nightly prices a new conta)', async () => {
    await run(null, conta({ tabelaPromocionalOuterRef: canonica(TAB_DOIS) }));

    expect(reconcile.raiz).not.toHaveBeenCalled();
    expect(reconcile.enfileirados).toEqual([]);
  });

  it.each<[string, DocData, DocData, readonly ReturnType<typeof tarefa>[]]>([
    [
      'canonical → bare, the same tabela',
      conta({ tabelaNormalOuterRef: canonica(TAB_UM) }),
      conta({ tabelaNormalOuterRef: nua(TAB_UM) }),
      [],
    ],
    [
      '{N} → {N, N}: the promotional tabela names the normal one again',
      conta(),
      conta({ tabelaPromocionalOuterRef: nua(TAB_UM) }),
      [],
    ],
    [
      '⚠️ NEAR-MISS: canonical N1 → bare N2 (a spelling AND another tabela)',
      conta({ tabelaNormalOuterRef: canonica(TAB_UM) }),
      conta({ tabelaNormalOuterRef: nua(TAB_DOIS) }),
      [tarefa(EXECUCAO_TABELA)],
    ],
  ])('a spelling change at price dry-run (%s)', async (_caso, before, after, esperado) => {
    await run(before, after);

    expect(reconcile.enfileirados).toEqual(esperado);
    expect(reconcile.raiz).toHaveBeenCalledTimes(esperado.length);
    expect(admin.getDb).not.toHaveBeenCalled();
  });
});

describe('onIntegracaoLojaIntegradaChanged — the tabela run is named by the AFTER side', () => {
  it('two re-points in a row (A → B at t1, B → C at t2) name two runs, each by its own after side; ⚠️ NEAR-MISS: the second’s before stamp IS the first’s after stamp', async () => {
    const t1 = ATUALIZADO_EM;
    const t2: Carimbo = { seconds: ATUALIZADO_EM.seconds + 60, nanoseconds: 7_000 };
    await run(conta(), conta({ tabelaNormalOuterRef: canonica(TAB_DOIS) }), {
      antes: ANTES_EM,
      depois: t1,
    });
    await run(
      conta({ tabelaNormalOuterRef: canonica(TAB_DOIS) }),
      conta({ tabelaNormalOuterRef: canonica('tab-normal-tres') }),
      { antes: t1, depois: t2 },
    );

    const nomes = reconcile.enfileirados.map(
      (e) => (e.tarefa as { readonly execucaoId: string }).execucaoId,
    );
    expect(nomes).toEqual([execucaoTabelaDe(t1), execucaoTabelaDe(t2)]);
    expect(execucaoTabelaDe(t1)).toBe(EXECUCAO_TABELA);
    expect(new Set(nomes).size).toBe(2);
  });
});
