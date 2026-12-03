/**
 * Fixtures of the daily reconcile's PRICE QUEUE phase (master plan step 13, PR 13-f3), **for tests
 * only** (`estrutura.test.ts`: nothing outside a test imports `testing/`): a recording price queue
 * behind the REAL price producer, and a price-only run seeded at `fila-preco` in a {@link FakeDb} —
 * what the store read leaves. The frozen recorders (`reconcilePrecoLi.ts`, `reconcileEstoqueLi.ts`)
 * are imported, never edited. Every id, key and amount is INVENTED (`testing/precoLi.ts`
 * conventions: store ids from 1000, repeated-digit prices).
 */
import {
  type CandidatoPrecoLi,
  type EntradaSnapshotPrecoLi,
  type EnviadoPrecoLi,
  FLAG_ENTRADA_PRECO_LI,
  type ReconcileContaPrecoLi,
  type TabelasPrecoLi,
  type TarefaPrecoLi,
  type UltimoReconcilePrecoLi,
  baldeSnapshotEstoqueLi,
} from '@delfrance/schemas';

import {
  type AgendadorPrecoLi,
  type FilaPrecoLi,
  criarAgendadorPrecoLi,
} from '../preco/agendadorPreco';
import { falhaDoFunctions } from './falhaDeEnfileiramento';
import type { DocData, FakeDb } from './fakeDb';
import {
  AGORA_RECONCILE_MS,
  CAMINHO_RUN_RECONCILE_LI,
  INICIO_RUN_RECONCILE_MS,
  RUN_A,
  refDeposito,
  seedContaComDeposito,
} from './reconcileEstoqueLi';

/** One price task the {@link filaPrecoGravadora} accepted. */
export interface EnviadaPrecoLi {
  readonly tarefa: TarefaPrecoLi;
  readonly id: string;
  readonly scheduleTime: Date;
}

/**
 * The PRICE queue as the real producer reaches it: a transport that records every task, answers a
 * repeated name with the SDK's own `task-already-exists` (so the producer's success path is the
 * real one), and fails a task when `falhar` returns an error. `agendador` is the REAL producer over
 * it (`criarAgendadorPrecoLi`), the sweep-only valve closed when `desligado`. The mirror of
 * `filaEstoqueGravadora`.
 */
export function filaPrecoGravadora(
  o: {
    readonly falhar?: (t: TarefaPrecoLi) => Error | null;
    readonly desligado?: boolean;
  } = {},
): {
  readonly agendador: AgendadorPrecoLi;
  readonly enviadas: EnviadaPrecoLi[];
  readonly tentativas: string[];
} {
  const nomes = new Set<string>();
  const enviadas: EnviadaPrecoLi[] = [];
  const tentativas: string[] = [];
  const fila: FilaPrecoLi = {
    async enqueue(tarefa, { id, scheduleTime }) {
      tentativas.push(id);
      await Promise.resolve();
      const falha = o.falhar?.(tarefa) ?? null;
      if (falha !== null) throw falha;
      if (nomes.has(id)) throw falhaDoFunctions('task-already-exists', 409);
      nomes.add(id);
      enviadas.push({ tarefa, id, scheduleTime });
    },
  };
  return {
    agendador: criarAgendadorPrecoLi({ fila: () => fila, desligado: o.desligado ?? false }),
    enviadas,
    tentativas,
  };
}

/** The root of a seeded conta. */
export const raizPrecoLi = (contaId: string): string => `sincPrecoLojaIntegrada/${contaId}`;

/** A seeded conta's bucket `id` (`'00'`..`'31'`). */
export const baldePrecoLi = (contaId: string, id: string): string =>
  `${raizPrecoLi(contaId)}/snapshot/${id}`;

/** A valid entry of produto `p` with the target `{ c, q }` and `extra` keys. */
export function entradaValidaPrecoLi(
  p: string,
  extra: Partial<EntradaSnapshotPrecoLi> = {},
): EntradaSnapshotPrecoLi {
  return { p, f: FLAG_ENTRADA_PRECO_LI.valido, a: { c: 1111, q: null }, ...extra };
}

/** One conta of a run seeded at `fila-preco`. */
export interface ContaNaFilaPrecoSemeada {
  readonly contaId: string;
  /** Default `{ normal: 'tab-<conta>', promocional: null }`. */
  readonly tabelas?: TabelasPrecoLi;
  /**
   * The root's counters, over `{ paisConcluido: 1, leituraCompleta: 1, leituraEncerrada: 1 }`
   * (a parents phase and a store read both finished).
   */
  readonly contadores?: Readonly<Record<string, number>>;
  readonly candidatos?: readonly CandidatoPrecoLi[];
  readonly mantidos?: readonly EnviadoPrecoLi[];
  /** The stored memory (`enviadosPreco`), as given — off its schema on purpose, if so. */
  readonly enviadosPreco?: unknown;
  /** The stored cursor (default none). */
  readonly cursor?: ReconcileContaPrecoLi | null;
  /** The stored previous end (default none). */
  readonly fimAnterior?: UltimoReconcilePrecoLi | null;
  /**
   * The snapshot entries, by store id; default one valid entry per candidate, of its produto,
   * with a target and no carry.
   */
  readonly entradas?: Readonly<Record<string, EntradaSnapshotPrecoLi>>;
  /** Extra fields of the conta document (`ativo: false`, another tabela ref…). */
  readonly conta?: Readonly<DocData>;
}

/**
 * A price-only run of {@link RUN_A} at `fila-preco` (`fase` `fila`), the lease held at `seq` 5 —
 * what the store read leaves: the run document (`run` merged over it), and per conta its document
 * with a depósito and its tabelas, its root of this run and its 32 buckets of this run. Nothing of
 * the price slot.
 */
export function semearNaFilaPrecoLi(
  fake: FakeDb,
  o: { readonly contas: readonly ContaNaFilaPrecoSemeada[]; readonly run?: Readonly<DocData> },
): void {
  fake.seed(CAMINHO_RUN_RECONCILE_LI, {
    execucaoId: RUN_A,
    iniciadoEmMs: INICIO_RUN_RECONCILE_MS,
    emExecucaoAteMs: AGORA_RECONCILE_MS + 3_600_000,
    seq: 5,
    fase: 'fila',
    fasePreco: 'fila-preco',
    contas: o.contas.map((c) => c.contaId),
    idxConta: 0,
    walk: { ultimoDocPath: 'produtos/x/produtolojaintegrada/l1', concluida: true },
    candidatos: [],
    contadores: { precoNoRun: 1, estoqueForaDoRun: 1 },
    ...o.run,
  });
  for (const c of o.contas) {
    const tabelas = c.tabelas ?? { normal: `tab-${c.contaId}`, promocional: null };
    seedContaComDeposito(fake, c.contaId, refDeposito(`dep-${c.contaId}`), {
      tabelaNormalOuterRef: `documents/listaDePrecos/${tabelas.normal}`,
      ...(tabelas.promocional === null
        ? {}
        : { tabelaPromocionalOuterRef: `documents/listaDePrecos/${tabelas.promocional}` }),
      ...c.conta,
    });
    const candidatos = c.candidatos ?? [];
    fake.seed(raizPrecoLi(c.contaId), {
      execucaoPreco: {
        execucaoId: RUN_A,
        tabelas,
        amostras: {},
        contadores: { paisConcluido: 1, leituraCompleta: 1, leituraEncerrada: 1, ...c.contadores },
        candidatos: [...candidatos],
        mantidos: [...(c.mantidos ?? [])],
      },
      ...(c.enviadosPreco === undefined ? {} : { enviadosPreco: c.enviadosPreco }),
      ...(c.cursor === undefined ? {} : { reconcilePreco: c.cursor }),
      ...(c.fimAnterior === undefined ? {} : { ultimoReconcilePreco: c.fimAnterior }),
    });
    const entradas =
      c.entradas ?? Object.fromEntries(candidatos.map((x) => [x.i, entradaValidaPrecoLi(x.p)]));
    const porBalde = new Map<string, Record<string, EntradaSnapshotPrecoLi>>();
    for (const [idLi, entrada] of Object.entries(entradas)) {
      const balde = baldeSnapshotEstoqueLi(idLi);
      if (balde === null) throw new TypeError(`semearNaFilaPrecoLi: id ${idLi} sem balde`);
      porBalde.set(balde, { ...(porBalde.get(balde) ?? {}), [idLi]: entrada });
    }
    for (let n = 0; n < 32; n += 1) {
      const balde = String(n).padStart(2, '0');
      fake.seed(baldePrecoLi(c.contaId, balde), {
        execucaoId: RUN_A,
        e: porBalde.get(balde) ?? {},
        anteriores: {},
      });
    }
  }
}
