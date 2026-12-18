/**
 * `despachoReconcile.ts`, the release's TABELA check and the `retabela` re-run (master plan step
 * 13, PR 13-f4), driven slice by slice in the GOLDEN world (`testing/reconcilePrecoLi.ts`,
 * imported, never edited): a conta re-pointed after the take asks ONE `estoque-reconcile-retabela-
 * <µs>` after the release lands; the release lists the contas ONCE for both checks; a depósito
 * re-run wins; the tabelas the run fixed come from the slice's states and, for the contas it did
 * not load, from their price roots in ONE masked read; a run that does not carry price asks
 * nothing; the enqueue's failures; the `revisao` repair and both last-attempt paths; and the
 * check's own containment. No call to the store: the global `fetch` throws. Invented ids only.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import { lerPrecosPorIdLi } from '@delfrance/integrations-loja-integrada';
import {
  type TarefaReconcileEstoqueLi,
  TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
} from '@delfrance/schemas';

import { relogioDoDocumentoUs } from '../../avisos/avisos';
import { __setRelogioDoCacheParaTestes } from '../../core/contaCache';
import {
  type AmbienteLi,
  CANARIO_ENV_LI,
  CHAMADAS_ENV_LI,
  VALVULA_ENV_LI,
} from '../../core/valvulas';
import { type ConsultaFake, grpc } from '../../testing/fakeDb';
import { filaPrecoGravadora } from '../../testing/filaPrecoReconcileLi';
import { lojaPrecoReconcileLi } from '../../testing/lojaPrecoReconcileLi';
import { linhaPrecoLi } from '../../testing/precoLi';
import {
  AGORA_RECONCILE_MS,
  CAMINHO_RUN_RECONCILE_LI,
  RUN_A,
  agendadorGravador,
  refDeposito,
  seedContaComDeposito,
} from '../../testing/reconcileEstoqueLi';
import {
  AMBIENTE_ESTOQUE_LIGADO_LI,
  CONTA_PRECO_A,
  CONTA_PRECO_B,
  type GetAllRastreadoLi,
  type MundoReconcilePrecoLi,
  mundoReconcilePrecoLi,
} from '../../testing/reconcilePrecoLi';
import { LiTarefasDesligadasError, LiTarefasTransitoriasError } from './agendadorReconcile';
import { idExecucaoRetabelaLi } from './contasPrecoReconcile';
import { idExecucaoRedepositoLi } from './contasReconcile';
import {
  type DepsReconcileEstoqueLi,
  type ResultadoReconcileLi,
  despacharReconcileEstoqueLi,
} from './despachoReconcile';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_RECONCILE_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('despachoReconcile.retabela.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const P = VALVULA_ENV_LI.preco;
/** Both arms: stock `on` (canary `*`), price `dry-run`. */
const AMBOS: AmbienteLi = { ...AMBIENTE_ESTOQUE_LIGADO_LI, [P]: 'dry-run' };
/** Price only: stock unset, price `dry-run`. */
const SO_PRECO: AmbienteLi = { [CHAMADAS_ENV_LI]: 'on', [P]: 'dry-run' };
/** Price `on`, canary `*`, beside the stock flow (the read switch on). */
const PRECO_ON: AmbienteLi = {
  ...AMBIENTE_ESTOQUE_LIGADO_LI,
  [P]: 'on',
  [CANARIO_ENV_LI.preco]: '*',
};
const ULTIMA = TASK_MAX_ATTEMPTS - 1;
const RAIZ_PRECO_A = `sincPrecoLojaIntegrada/${CONTA_PRECO_A}`;
const TAG_PRECO = '[loja-integrada/preco] reconcile';
const LINHA_ENFILEIRADA = `${TAG_PRECO} tabela mudou durante a execução — nova execução enfileirada`;

/** A tabela no fixture names: the re-point's target. */
const TABELA_NOVA = 'tab-nova-inventada';

/** The conta document's update µs: what names its re-run. */
function versaoDe(m: MundoReconcilePrecoLi, contaId: string): number {
  const c = m.fake.carimboDe(`integracao/${contaId}`);
  if (c === undefined) throw new Error(contaId);
  return relogioDoDocumentoUs(c);
}

/** The conta, written again with `patch` (a write the reconcile itself never makes). */
function reescreverConta(
  m: MundoReconcilePrecoLi,
  contaId: string,
  patch: Readonly<Record<string, unknown>>,
): number {
  m.fake.seed(`integracao/${contaId}`, { ...m.fake.ler(`integracao/${contaId}`), ...patch });
  return versaoDe(m, contaId);
}

/** The first conta re-pointed at another normal tabela; its µs. */
const repontarA = (m: MundoReconcilePrecoLi): number =>
  reescreverConta(m, CONTA_PRECO_A, {
    tabelaNormalOuterRef: `documents/listaDePrecos/${TABELA_NOVA}`,
  });

/** The stored run's counters, with `extra` merged in (what a queue phase would have recorded). */
function somarAoRun(m: MundoReconcilePrecoLi, extra: Readonly<Record<string, number>>): void {
  const run = m.fake.ler(CAMINHO_RUN_RECONCILE_LI) ?? {};
  m.fake.seed(CAMINHO_RUN_RECONCILE_LI, {
    ...run,
    contadores: { ...(run.contadores as Record<string, number>), ...extra },
  });
}

const contadoresDoRun = (m: MundoReconcilePrecoLi): Record<string, number> =>
  (m.fake.ler(CAMINHO_RUN_RECONCILE_LI)?.contadores ?? {}) as Record<string, number>;

/** A reads-queue producer whose every enqueue records the run document's lease at that moment. */
function filaComSonda(
  m: MundoReconcilePrecoLi,
  falha?: (t: TarefaReconcileEstoqueLi) => unknown,
): ReturnType<typeof agendadorGravador> {
  return agendadorGravador(falha, () => m.fake.ler(CAMINHO_RUN_RECONCILE_LI)?.emExecucaoAteMs);
}

/** Every enqueue that is not the chain's own continuation. */
const reRuns = (fila: ReturnType<typeof agendadorGravador>) =>
  fila.enfileirados.filter((t) => t.execucaoId !== RUN_A);

interface FatiaRetabelaLi {
  readonly seq: number;
  readonly resultado: ResultadoReconcileLi | null;
  readonly erro: unknown;
  readonly getAlls: readonly GetAllRastreadoLi[];
  readonly consultas: readonly ConsultaFake[];
}

/**
 * The chain from `seq` 0 of {@link RUN_A}, each slice with `extraDe(n)` deps and `antes(n)` run
 * first; it stops at a slice that does not hand off or throws.
 */
async function cadeia(
  m: MundoReconcilePrecoLi,
  o: {
    readonly db?: Firestore;
    readonly antes?: (n: number) => void;
    readonly extraDe?: (n: number) => Partial<DepsReconcileEstoqueLi>;
    /** The run's first task's own fields (an "Atualizar preços" request). */
    readonly primeira?: Readonly<Record<string, unknown>>;
  } = {},
): Promise<FatiaRetabelaLi[]> {
  const fatias: FatiaRetabelaLi[] = [];
  let seq = 0;
  for (let n = 0; n < 80; n += 1) {
    o.antes?.(n);
    const marca = { g: m.getAlls.length, q: m.fake.consultas.length };
    const r = await despacharReconcileEstoqueLi(
      o.db ?? m.db,
      {
        tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
        execucaoId: RUN_A,
        seq,
        ...(n === 0 ? (o.primeira ?? {}) : {}),
      },
      m.deps({ inicioMs: m.relogio.agora, ...o.extraDe?.(n) }),
    ).then(
      (resultado) => ({ resultado, erro: null }),
      (err: unknown) => ({ resultado: null, erro: err }),
    );
    fatias.push({
      seq,
      ...r,
      getAlls: m.getAlls.slice(marca.g),
      consultas: m.fake.consultas.slice(marca.q),
    });
    if (r.resultado?.kind !== 'continua') return fatias;
    seq = r.resultado.seq;
    m.relogio.agora += m.entreFatiasMs;
  }
  throw new Error('a cadeia não terminou');
}

const ultima = (fatias: readonly FatiaRetabelaLi[]): FatiaRetabelaLi => {
  const f = fatias.at(-1);
  if (f === undefined) throw new Error('nenhuma fatia');
  return f;
};
const listagens = (f: FatiaRetabelaLi): number =>
  f.consultas.filter((c) => c.colecao === 'integracao').length;
const leiturasMascaradas = (f: FatiaRetabelaLi): GetAllRastreadoLi[] =>
  f.getAlls.filter((g) => g.mascara?.join(',') === 'execucaoPreco');

/** A db that answers the release's masked price-root read with `falha` (every other read as is). */
function dbQueFalhaNaLeituraMascarada(m: MundoReconcilePrecoLi, falha: Error): Firestore {
  return new Proxy(m.db, {
    get(t, prop) {
      if (prop === 'getAll') {
        return (...args: unknown[]) => {
          const ultimo = args.at(-1) as { readonly fieldMask?: readonly string[] } | undefined;
          if (ultimo?.fieldMask?.join(',') === 'execucaoPreco') return Promise.reject(falha);
          return t.getAll(...(args as Parameters<Firestore['getAll']>));
        };
      }
      const valor: unknown = Reflect.get(t, prop, t);
      return typeof valor === 'function' ? (valor as (...a: unknown[]) => unknown).bind(t) : valor;
    },
  });
}

describe('a conta re-pointed after the take', () => {
  it(
    'both arms, price `dry-run`: the release records its µs and, AFTER the release landed, enqueues ONE `retabela` run',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
      const fila = filaComSonda(m);
      let versao = 0;
      const fatias = await cadeia(m, {
        antes: (n) => {
          if (n === 1) versao = repontarA(m);
        },
        extraDe: () => ({ agendador: () => fila.agendador }),
      });
      expect(fatias.length).toBeGreaterThan(2);
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(contadoresDoRun(m)).toMatchObject({ tabelaMudouEmUs: versao });
      const novaExecucaoId = idExecucaoRetabelaLi(versao);
      expect(reRuns(fila)).toEqual([{ execucaoId: novaExecucaoId, seq: 0, atrasoS: 0 }]);
      // The LAST enqueue, made with the lease already released: its first slice never meets it.
      expect(fila.enfileirados.at(-1)?.execucaoId).toBe(novaExecucaoId);
      expect(fila.sondados.at(-1)).toBe(0);
      expect(fila.sondados.slice(0, -1).every((lease) => lease !== 0)).toBe(true);
      expect(m.log.linhas.filter((l) => l.msg === LINHA_ENFILEIRADA)).toEqual([
        {
          nivel: 'info',
          msg: LINHA_ENFILEIRADA,
          meta: { execucaoId: RUN_A, novaExecucaoId },
        },
      ]);
      // The release slice lists the contas ONCE for both checks.
      expect(listagens(ultima(fatias))).toBe(1);
    },
  );

  it(
    'price only (stock unset): the tabela check makes the release’s ONE listing itself — same `retabela`',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: SO_PRECO });
      const fila = filaComSonda(m);
      let versao = 0;
      const fatias = await cadeia(m, {
        antes: (n) => {
          if (n === 1) versao = repontarA(m);
        },
        extraDe: () => ({ agendador: () => fila.agendador }),
      });
      expect(fatias.length).toBeGreaterThan(1);
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(listagens(ultima(fatias))).toBe(1);
      expect(reRuns(fila)).toEqual([
        { execucaoId: idExecucaoRetabelaLi(versao), seq: 0, atrasoS: 0 },
      ]);
      expect(fila.sondados.at(-1)).toBe(0);
      expect(m.fake.leituras.filter((c) => c.startsWith('sincEstoqueLojaIntegrada/'))).toEqual([]);
    },
  );

  it(
    '⚠️ NEAR-MISS, nothing re-pointed: still ONE listing at the release, no counter, no re-run',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
      const fila = filaComSonda(m);
      const fatias = await cadeia(m, { extraDe: () => ({ agendador: () => fila.agendador }) });
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(listagens(ultima(fatias))).toBe(1);
      expect(contadoresDoRun(m)).not.toHaveProperty('tabelaMudouEmUs');
      expect(reRuns(fila)).toEqual([]);
    },
  );
});

describe('the precedence: a depósito re-run wins', () => {
  it(
    'the depósito AND the tabela moved: ONE `redeposito` run, no tabela check at all (no masked read, no counter)',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
      const fila = filaComSonda(m);
      let versao = 0;
      const fatias = await cadeia(m, {
        antes: (n) => {
          if (n === 1) {
            versao = reescreverConta(m, CONTA_PRECO_A, {
              depositoOuterRef: refDeposito('dep-novo-inventado'),
              tabelaNormalOuterRef: `documents/listaDePrecos/${TABELA_NOVA}`,
            });
          }
        },
        extraDe: () => ({ agendador: () => fila.agendador }),
      });
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(reRuns(fila)).toEqual([
        { execucaoId: idExecucaoRedepositoLi(versao), seq: 0, atrasoS: 0 },
      ]);
      expect(contadoresDoRun(m)).toMatchObject({ depositoMudouEmUs: versao });
      expect(contadoresDoRun(m)).not.toHaveProperty('tabelaMudouEmUs');
      expect(leiturasMascaradas(ultima(fatias))).toEqual([]);
      expect(listagens(ultima(fatias))).toBe(1);
    },
  );

  it(
    '⚠️ BOTH stamps stored (a re-point recorded mid-run, then a depósito move at the release): ONE `redeposito` and never a `retabela` beside it — at the release and on the `revisao` repair',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
      const fila = filaComSonda(m);
      const tabelaUs = 1_800_000_000_000_777;
      let versao = 0;
      const fatias = await cadeia(m, {
        antes: (n) => {
          if (n === 1) {
            versao = reescreverConta(m, CONTA_PRECO_A, {
              depositoOuterRef: refDeposito('dep-novo-inventado'),
              tabelaNormalOuterRef: `documents/listaDePrecos/${TABELA_NOVA}`,
            });
            // What the queue phase records under price `on` for that re-point.
            somarAoRun(m, { tabelaMudouEmUs: tabelaUs });
          }
        },
        extraDe: () => ({ agendador: () => fila.agendador }),
      });
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(contadoresDoRun(m)).toMatchObject({
        depositoMudouEmUs: versao,
        tabelaMudouEmUs: tabelaUs,
      });
      const redeposito = { execucaoId: idExecucaoRedepositoLi(versao), seq: 0, atrasoS: 0 };
      expect(reRuns(fila)).toEqual([redeposito]);
      // The final slice dispatched again: the repair asks for the same run, and only it.
      const r = await despacharReconcileEstoqueLi(
        m.db,
        { tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId: RUN_A, seq: ultima(fatias).seq },
        m.deps({ agendador: () => fila.agendador }),
      );
      expect(r).toEqual({ kind: 'revisao' });
      expect(reRuns(fila)).toEqual([redeposito, redeposito]);
    },
  );
});

describe('the queue phase’s own record', () => {
  /**
   * Price `on`, A re-pointed at slice 1 and pointed BACK right before the release's listing is
   * answered; the run's first task carrying `primeira`. Only the conta a run's request names is
   * read again by its queue phase (only a request sends), so only that conta's re-point is recorded.
   */
  async function repontadaEVoltou(primeira: Readonly<Record<string, unknown>>) {
    const m = mundoReconcilePrecoLi({ ambiente: PRECO_ON });
    const loja = lojaPrecoReconcileLi({
      linhas: [1001, 1002, 1003, 1004, 1007, 2001].map(
        (id) => [id, linhaPrecoLi(id, { cheio: '0.0100' })] as const,
      ),
    });
    const preco = filaPrecoGravadora();
    const fila = filaComSonda(m);
    const fetchComposto: typeof fetch = (entrada, init) => {
      const texto =
        typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
      return new URL(texto).pathname.startsWith('/v1/produto_preco')
        ? loja.fetch(entrada, init)
        : m.plataforma.fetch(entrada, init);
    };
    const original = m.fake.ler(`integracao/${CONTA_PRECO_A}`)?.tabelaNormalOuterRef;
    let versao = 0;
    const fatias = await cadeia(m, {
      primeira,
      antes: (n) => {
        if (n !== 1) return;
        versao = repontarA(m);
        // Pointed back right before the release's listing is answered.
        m.fake.antesDaProximaConsulta('integracao', () => {
          reescreverConta(m, CONTA_PRECO_A, { tabelaNormalOuterRef: original });
        });
      },
      extraDe: () => ({
        agendador: () => fila.agendador,
        lerPrecosPorIdLi,
        fetch: fetchComposto,
        agendadorPreco: () => preco.agendador,
      }),
    });
    return { m, fila, fatias, versao };
  }

  it(
    'price `on`, a request for A: the conta re-pointed and pointed BACK before the release — the queue phase recorded it, the listing sees nothing, the stored stamp still asks `retabela`',
    { timeout: 30_000 },
    async () => {
      const { m, fila, fatias, versao } = await repontadaEVoltou({
        precoSolicitado: { contaId: CONTA_PRECO_A, permitirBaixar: false },
      });
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      // The queue phase saw the re-point (its one WARNING) and recorded THAT write's stamp.
      expect(
        m.log.linhas.filter(
          (l) =>
            l.msg === `${TAG_PRECO} conta mudou durante a execução — nada dela é enviado` &&
            l.meta.contaId === CONTA_PRECO_A,
        ),
      ).toEqual([expect.objectContaining({ nivel: 'warn' })]);
      expect(
        m.log.linhas.find((l) => l.msg.includes('conta mudou durante a execução'))?.meta.motivo,
      ).toBe('tabela-mudou');
      // The release found nothing itself: the conta's current stamp (the point-back) is newer, so a
      // suspect would have named the re-run by it. The stored stamp names it.
      expect(versaoDe(m, CONTA_PRECO_A)).toBeGreaterThan(versao);
      expect(contadoresDoRun(m)).toMatchObject({ tabelaMudouEmUs: versao });
      expect(reRuns(fila)).toEqual([
        { execucaoId: idExecucaoRetabelaLi(versao), seq: 0, atrasoS: 0 },
      ]);
      expect(fila.sondados.at(-1)).toBe(0);
    },
  );

  it(
    '⚠️ NEAR-MISS: the same world with NO request — the queue phase never reads A again: no WARNING, nothing recorded, no `retabela` (A ends at the tabelas the run priced)',
    { timeout: 30_000 },
    async () => {
      const { m, fila, fatias } = await repontadaEVoltou({});
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(m.log.linhas.filter((l) => l.msg.includes('conta mudou durante a execução'))).toEqual(
        [],
      );
      expect(contadoresDoRun(m).tabelaMudouEmUs).toBeUndefined();
      expect(reRuns(fila)).toEqual([]);
    },
  );
});

describe('a run that does not carry price asks nothing', () => {
  it(
    'stock only, a tabela counter seeded: no tabela-check read, no `retabela`',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: AMBIENTE_ESTOQUE_LIGADO_LI });
      const fila = filaComSonda(m);
      const fatias = await cadeia(m, {
        antes: (n) => {
          if (n === 1) {
            repontarA(m);
            somarAoRun(m, { tabelaMudouEmUs: 1_800_000_000_000_777 });
          }
        },
        extraDe: () => ({ agendador: () => fila.agendador }),
      });
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(reRuns(fila)).toEqual([]);
      expect(listagens(ultima(fatias))).toBe(1);
      expect(leiturasMascaradas(ultima(fatias))).toEqual([]);
      expect(m.fake.leituras.filter((c) => c.startsWith('sincPrecoLojaIntegrada/'))).toEqual([]);
    },
  );

  it(
    '⚠️ the price arm ABANDONED (`precoAbandonado`) with a stored tabela stamp: no tabela check, no `retabela`',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
      const fila = filaComSonda(m);
      const fatias = await cadeia(m, {
        antes: (n) => {
          if (n === 1) {
            repontarA(m);
            somarAoRun(m, { precoAbandonado: 1, tabelaMudouEmUs: 1_800_000_000_000_777 });
          }
        },
        extraDe: () => ({ agendador: () => fila.agendador }),
      });
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(reRuns(fila)).toEqual([]);
      expect(leiturasMascaradas(ultima(fatias))).toEqual([]);
      expect(listagens(ultima(fatias))).toBe(1);
    },
  );

  it(
    '⚠️ the price arm DROPPED mid-run (its valve unset after the take), the conta re-pointed: no tabela check, no `retabela`',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
      const fila = filaComSonda(m);
      const fatias = await cadeia(m, {
        antes: (n) => {
          if (n === 1) repontarA(m);
        },
        extraDe: (n) => ({
          agendador: () => fila.agendador,
          ...(n >= 1 ? { ambiente: AMBIENTE_ESTOQUE_LIGADO_LI } : {}),
        }),
      });
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(contadoresDoRun(m)).toMatchObject({ precoAbandonado: 1 });
      expect(contadoresDoRun(m)).not.toHaveProperty('tabelaMudouEmUs');
      expect(reRuns(fila)).toEqual([]);
      expect(leiturasMascaradas(ultima(fatias))).toEqual([]);
    },
  );
});

describe('the tabelas the run fixed', () => {
  it(
    'a ONE-slice end loaded every state: no masked read at the release',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: SO_PRECO });
      const fatias = await cadeia(m);
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(leiturasMascaradas(ultima(fatias))).toEqual([]);
    },
  );

  it(
    'an end over TWO slices: ONE masked read, of exactly the conta the release slice did not load',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
      const fatias = await cadeia(m);
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(leiturasMascaradas(ultima(fatias))).toEqual([
        { caminhos: [RAIZ_PRECO_A], mascara: ['execucaoPreco'] },
      ]);
      // Steady state: nothing asked, nothing read again by id for the check.
      expect(contadoresDoRun(m)).not.toHaveProperty('tabelaMudouEmUs');
    },
  );
});

describe('the `retabela` enqueue’s failures — never a rethrow of a queue failure', () => {
  async function comFalha(falha: unknown) {
    const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
    const fila = filaComSonda(m, (t) =>
      t.execucaoId.startsWith('estoque-reconcile-retabela-') ? falha : null,
    );
    let versao = 0;
    const fatias = await cadeia(m, {
      antes: (n) => {
        if (n === 1) versao = repontarA(m);
      },
      extraDe: () => ({ agendador: () => fila.agendador }),
    });
    const meta = { execucaoId: RUN_A, novaExecucaoId: idExecucaoRetabelaLi(versao) };
    const linhas = m.log.linhas.filter((l) => l.msg.includes('tabela mudou'));
    return { m, fatias, meta, linhas, fila };
  }

  it('the sweep-only valve closed ⇒ ONE WARNING, `encerrado`', { timeout: 30_000 }, async () => {
    const { fatias, meta, linhas, fila } = await comFalha(new LiTarefasDesligadasError());
    expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
    expect(linhas).toEqual([
      {
        nivel: 'warn',
        msg: `${TAG_PRECO} tabela mudou — tarefas desligadas, nova execução não enfileirada`,
        meta,
      },
    ]);
    expect(reRuns(fila)).toEqual([]);
  });

  it(
    'a transient failure ⇒ ONE ERROR `revisao-nao-enfileirada`, `encerrado`, no throw',
    { timeout: 30_000 },
    async () => {
      const { fatias, meta, linhas } = await comFalha(
        new LiTarefasTransitoriasError('FirebaseFunctionsError', 'unknown-error', 503),
      );
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(linhas).toEqual([
        {
          nivel: 'error',
          msg: `${TAG_PRECO} tabela mudou — nova execução não enfileirada`,
          meta: { ...meta, motivo: 'revisao-nao-enfileirada' },
        },
      ]);
    },
  );

  it(
    '⚠️ anything else is RETHROWN — after the release, which already landed',
    { timeout: 30_000 },
    async () => {
      const falha = new Error('falha inventada');
      const { m, fatias, linhas } = await comFalha(falha);
      expect(ultima(fatias).erro).toBe(falha);
      expect(m.fake.ler(CAMINHO_RUN_RECONCILE_LI)).toMatchObject({ emExecucaoAteMs: 0 });
      expect(linhas).toEqual([]);
    },
  );
});

describe('asked again: the `revisao` repair and the last attempt', () => {
  it(
    'the final slice dispatched again after its release landed ⇒ `revisao`, the SAME `retabela` name asked again',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
      const fila = filaComSonda(m);
      let versao = 0;
      const fatias = await cadeia(m, {
        antes: (n) => {
          if (n === 1) versao = repontarA(m);
        },
        extraDe: () => ({ agendador: () => fila.agendador }),
      });
      const r = await despacharReconcileEstoqueLi(
        m.db,
        { tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId: RUN_A, seq: ultima(fatias).seq },
        m.deps({ agendador: () => fila.agendador }),
      );
      expect(r).toEqual({ kind: 'revisao' });
      const nome = { execucaoId: idExecucaoRetabelaLi(versao), seq: 0, atrasoS: 0 };
      expect(reRuns(fila)).toEqual([nome, nome]);
    },
  );

  it(
    'a release that LANDED behind a DEADLINE_EXCEEDED on the LAST attempt ⇒ `revisao`, ONE `retabela`',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
      const fila = filaComSonda(m);
      let versao = 0;
      const fatias = await cadeia(m, {
        antes: (n) => {
          if (n !== 1) return;
          versao = repontarA(m);
          // The release's listing comes right before its commit: that commit's reply is lost.
          m.fake.antesDaProximaConsulta('integracao', () => {
            m.fake.respostaPerdidaNaProximaEscrita(
              CAMINHO_RUN_RECONCILE_LI,
              grpc(4, 'DEADLINE_EXCEEDED'),
            );
          });
        },
        extraDe: (n) => ({
          agendador: () => fila.agendador,
          ...(n >= 1 ? { tentativa: ULTIMA } : {}),
        }),
      });
      expect(ultima(fatias).resultado).toEqual({ kind: 'revisao' });
      expect(m.fake.ler(CAMINHO_RUN_RECONCILE_LI)).toMatchObject({ emExecucaoAteMs: 0 });
      expect(reRuns(fila)).toEqual([
        { execucaoId: idExecucaoRetabelaLi(versao), seq: 0, atrasoS: 0 },
      ]);
      expect(fila.sondados.at(-1)).toBe(0);
    },
  );

  it(
    'a chain released on its LAST attempt asks for what its stored counters hold ⇒ `retabela`, AFTER the release; NEAR-MISS: an abandoned price arm asks nothing',
    { timeout: 30_000 },
    async () => {
      const STAMP = 1_800_000_000_000_777;
      for (const abandonado of [false, true]) {
        const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
        const fila = filaComSonda(m);
        const fatias = await cadeia(m, {
          antes: (n) => {
            if (n !== 1) return;
            somarAoRun(m, {
              tabelaMudouEmUs: STAMP,
              ...(abandonado ? { precoAbandonado: 1 } : {}),
            });
            m.fake.falharConsulta('produtolojaintegrada', grpc(14, 'UNAVAILABLE'));
          },
          extraDe: (n) => ({
            agendador: () => fila.agendador,
            ...(n >= 1 ? { tentativa: ULTIMA } : {}),
          }),
        });
        expect(ultima(fatias).resultado, String(abandonado)).toEqual({
          kind: 'tentativas-esgotadas',
        });
        expect(m.fake.ler(CAMINHO_RUN_RECONCILE_LI)).toMatchObject({ emExecucaoAteMs: 0 });
        expect(reRuns(fila), String(abandonado)).toEqual(
          abandonado ? [] : [{ execucaoId: idExecucaoRetabelaLi(STAMP), seq: 0, atrasoS: 0 }],
        );
        if (!abandonado) expect(fila.sondados.at(-1)).toBe(0);
      }
    },
  );
});

describe('the tabela check’s own failures (root rule 6)', () => {
  it(
    'a coding bug in its read is CONTAINED: ONE ERROR `arma-preco-falhou`, no stamp recorded, no re-run asked — the release and the stock end land',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
      const fila = filaComSonda(m);
      const fatias = await cadeia(m, {
        db: dbQueFalhaNaLeituraMascarada(m, new TypeError('bug inventado')),
        antes: (n) => {
          if (n === 1) repontarA(m);
        },
        extraDe: () => ({ agendador: () => fila.agendador }),
      });
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(m.log.linhas.filter((l) => l.msg.includes('revisão das tabelas'))).toEqual([
        {
          nivel: 'error',
          msg: `${TAG_PRECO} revisão das tabelas falhou — nenhuma revisão nova registrada`,
          meta: {
            execucaoId: RUN_A,
            seq: ultima(fatias).seq,
            fase: 'fim',
            classe: 'TypeError',
            motivo: 'arma-preco-falhou',
          },
        },
      ]);
      expect(m.fake.ler(CAMINHO_RUN_RECONCILE_LI)).toMatchObject({ emExecucaoAteMs: 0 });
      expect(
        m.fake.ler(`sincEstoqueLojaIntegrada/${CONTA_PRECO_B}`)?.ultimoReconcile,
      ).toMatchObject({ execucaoId: RUN_A });
      expect(contadoresDoRun(m)).not.toHaveProperty('tabelaMudouEmUs');
      expect(reRuns(fila)).toEqual([]);
    },
  );

  it(
    'a Firestore failure before the last attempt is RETHROWN with nothing written: the run document unchanged',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
      const falha = grpc(14, 'UNAVAILABLE');
      const fila = filaComSonda(m);
      let antesDaUltima: unknown = null;
      const fatias = await cadeia(m, {
        db: dbQueFalhaNaLeituraMascarada(m, falha),
        antes: () => {
          antesDaUltima = {
            dados: m.fake.ler(CAMINHO_RUN_RECONCILE_LI),
            carimbo: m.fake.carimboDe(CAMINHO_RUN_RECONCILE_LI),
          };
        },
        extraDe: () => ({ agendador: () => fila.agendador }),
      });
      expect(ultima(fatias).erro).toBe(falha);
      expect({
        dados: m.fake.ler(CAMINHO_RUN_RECONCILE_LI),
        carimbo: m.fake.carimboDe(CAMINHO_RUN_RECONCILE_LI),
      }).toEqual(antesDaUltima);
      expect(m.fake.ler(CAMINHO_RUN_RECONCILE_LI)?.emExecucaoAteMs).not.toBe(0);
      expect(m.log.linhas.filter((l) => l.nivel === 'error')).toEqual([]);
    },
  );

  it(
    '⚠️ NEAR-MISS: the same failure on the LAST attempt ⇒ ONE ERROR `tentativas-esgotadas`, no re-run, the release lands',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
      const fila = filaComSonda(m);
      const fatias = await cadeia(m, {
        db: dbQueFalhaNaLeituraMascarada(m, grpc(14, 'UNAVAILABLE')),
        antes: (n) => {
          if (n === 1) repontarA(m);
        },
        extraDe: (n) => ({
          agendador: () => fila.agendador,
          ...(n >= 1 ? { tentativa: ULTIMA } : {}),
        }),
      });
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(m.log.linhas.filter((l) => l.nivel === 'error')).toEqual([
        {
          nivel: 'error',
          msg: `${TAG_PRECO} tentativas esgotadas na revisão das tabelas — nenhuma revisão nova registrada`,
          meta: {
            execucaoId: RUN_A,
            seq: ultima(fatias).seq,
            fase: 'fim',
            classe: 'Error',
            motivo: 'tentativas-esgotadas',
          },
        },
      ]);
      expect(m.fake.ler(CAMINHO_RUN_RECONCILE_LI)).toMatchObject({ emExecucaoAteMs: 0 });
      expect(reRuns(fila)).toEqual([]);
    },
  );
});

describe('price unset: the release is the depósito-only one', () => {
  it(
    'a depósito re-point: ONE `redeposito` run and its stock line — no price line, no masked read',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: AMBIENTE_ESTOQUE_LIGADO_LI });
      const fila = filaComSonda(m);
      let versao = 0;
      const fatias = await cadeia(m, {
        antes: (n) => {
          if (n === 1) {
            versao = reescreverConta(m, CONTA_PRECO_A, {
              depositoOuterRef: refDeposito('dep-novo-inventado'),
            });
          }
        },
        extraDe: () => ({ agendador: () => fila.agendador }),
      });
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(reRuns(fila)).toEqual([
        { execucaoId: idExecucaoRedepositoLi(versao), seq: 0, atrasoS: 0 },
      ]);
      expect(
        m.log.linhas.filter((l) => l.msg.includes('depósito mudou durante a execução')),
      ).toHaveLength(1);
      expect(m.log.linhas.filter((l) => l.msg.startsWith(TAG_PRECO))).toEqual([]);
      expect(listagens(ultima(fatias))).toBe(1);
      expect(leiturasMascaradas(ultima(fatias))).toEqual([]);
    },
  );
});

describe('a stamp already stored survives a failed tabela check', () => {
  // Both contained paths: a coding bug on any attempt, a retryable failure on the last one.
  it.each<[string, string, () => Error, number | undefined]>([
    ['a coding bug', 'arma-preco-falhou', () => new TypeError('bug inventado'), undefined],
    [
      'a retryable failure on the LAST attempt',
      'tentativas-esgotadas',
      () => grpc(14, 'UNAVAILABLE'),
      ULTIMA,
    ],
  ])(
    'the queue phase recorded a re-point, then the release check hits %s: ONE `%s` and still ONE `retabela`, named by the stored stamp',
    { timeout: 30_000 },
    async (_caso, motivo, falha, tentativa) => {
      const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
      const fila = filaComSonda(m);
      const STAMP = 1_800_000_000_000_777;
      const fatias = await cadeia(m, {
        db: dbQueFalhaNaLeituraMascarada(m, falha()),
        antes: (n) => {
          // What the queue phase records under price `on` for a re-point it saw.
          if (n === 1) somarAoRun(m, { tabelaMudouEmUs: STAMP });
        },
        extraDe: (n) => ({
          agendador: () => fila.agendador,
          ...(n >= 1 && tentativa !== undefined ? { tentativa } : {}),
        }),
      });
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(
        m.log.linhas.filter((l) => l.msg.includes('revisão das tabelas')).map((l) => l.meta.motivo),
      ).toEqual([motivo]);
      expect(contadoresDoRun(m)).toMatchObject({ tabelaMudouEmUs: STAMP });
      expect(reRuns(fila)).toEqual([
        { execucaoId: idExecucaoRetabelaLi(STAMP), seq: 0, atrasoS: 0 },
      ]);
    },
  );
});

describe('the tabela check’s attempt boundary and failure classes', () => {
  it(
    'a retryable failure one attempt BEFORE the last is rethrown, with no line; ⚠️ NEAR-MISS: on the last it is contained',
    { timeout: 60_000 },
    async () => {
      for (const tentativa of [ULTIMA - 1, ULTIMA]) {
        const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
        const falha = grpc(14, 'UNAVAILABLE');
        const fila = filaComSonda(m);
        const fatias = await cadeia(m, {
          db: dbQueFalhaNaLeituraMascarada(m, falha),
          extraDe: (n) => ({
            agendador: () => fila.agendador,
            ...(n >= 1 ? { tentativa } : {}),
          }),
        });
        if (tentativa === ULTIMA) {
          expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
        } else {
          expect(ultima(fatias).erro, String(tentativa)).toBe(falha);
          expect(m.log.linhas.filter((l) => l.msg.includes('revisão das tabelas'))).toEqual([]);
        }
      }
    },
  );

  it(
    'on the LAST attempt a failure neither retryable nor contained propagates: never swallowed as `tentativas-esgotadas`',
    { timeout: 30_000 },
    async () => {
      class FalhaInventadaLi extends Error {}
      const falha = new FalhaInventadaLi('falha inventada');
      const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
      const fila = filaComSonda(m);
      const fatias = await cadeia(m, {
        db: dbQueFalhaNaLeituraMascarada(m, falha),
        extraDe: (n) => ({
          agendador: () => fila.agendador,
          ...(n >= 1 ? { tentativa: ULTIMA } : {}),
        }),
      });
      expect(ultima(fatias).erro).toBe(falha);
      expect(
        m.log.linhas.filter((l) => l.msg.includes('tentativas esgotadas na revisão das tabelas')),
      ).toEqual([]);
    },
  );
});

describe('the masked root read: only the contas the release slice did not ask for', () => {
  /** A third conta with a depósito and NO tabela, seeded before the take: listed, never priced. */
  const comTerceira = (m: MundoReconcilePrecoLi) => (n: number) => {
    if (n === 0) {
      seedContaComDeposito(m.fake, 'C9', refDeposito('dep-c9-inventado'), { nome: 'Loja C9' });
    }
  };

  it(
    'a conta the slice ASKED for and the run did not price (no tabela) is not read again: a one-slice end reads no root',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: SO_PRECO });
      const fatias = await cadeia(m, { antes: comTerceira(m) });
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(leiturasMascaradas(ultima(fatias))).toEqual([]);
    },
  );

  it(
    '⚠️ NEAR-MISS: the same conta in an end over TWO slices — the priced contas the release slice did not ask for ARE read, in ONE masked read, and that one is not',
    { timeout: 30_000 },
    async () => {
      const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
      const fatias = await cadeia(m, { antes: comTerceira(m) });
      expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
      expect(leiturasMascaradas(ultima(fatias))).toEqual([
        {
          caminhos: [RAIZ_PRECO_A, `sincPrecoLojaIntegrada/${CONTA_PRECO_B}`],
          mascara: ['execucaoPreco'],
        },
      ]);
    },
  );
});

describe('the release keeps the MAX stamp', () => {
  it(
    'a newer stamp the queue phase stored outranks the older one the release finds; ⚠️ NEAR-MISS: an older stored stamp loses to the release’s',
    { timeout: 60_000 },
    async () => {
      for (const delta of [5_000_000, -5_000_000]) {
        const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
        const fila = filaComSonda(m);
        let versao = 0;
        await cadeia(m, {
          antes: (n) => {
            if (n !== 1) return;
            versao = repontarA(m);
            somarAoRun(m, { tabelaMudouEmUs: versao + delta });
          },
          extraDe: () => ({ agendador: () => fila.agendador }),
        });
        const esperado = Math.max(versao, versao + delta);
        expect(contadoresDoRun(m).tabelaMudouEmUs, String(delta)).toBe(esperado);
        expect(reRuns(fila), String(delta)).toEqual([
          { execucaoId: idExecucaoRetabelaLi(esperado), seq: 0, atrasoS: 0 },
        ]);
      }
    },
  );
});

describe('a conta CREATED during the run is judged against the run’s START', () => {
  /** The fake's first commit time, in ms (`testing/fakeDb.ts` starts its clock there). */
  const PRIMEIRO_CARIMBO_MS = 1_800_000_000_000;

  it(
    'created during the run and never written since ⇒ no `retabela`; ⚠️ NEAR-MISS: written again ⇒ its `retabela`',
    { timeout: 60_000 },
    async () => {
      for (const escritaDeNovo of [false, true]) {
        const m = mundoReconcilePrecoLi({ ambiente: SO_PRECO });
        // The run STARTS before the fake's first commit (every stamp it issues is later), and its
        // clock is past those stamps by the release: the start, not "now", must decide.
        m.relogio.agora = PRIMEIRO_CARIMBO_MS - 1_000_000;
        const fila = filaComSonda(m);
        let versao = 0;
        await cadeia(m, {
          antes: (n) => {
            if (n !== 1) return;
            m.relogio.agora = PRIMEIRO_CARIMBO_MS + 60_000;
            const dados = {
              nome: 'Loja C9',
              tabelaNormalOuterRef: `documents/listaDePrecos/${TABELA_NOVA}`,
            };
            seedContaComDeposito(m.fake, 'C9', refDeposito('dep-c9-inventado'), dados);
            if (escritaDeNovo) {
              seedContaComDeposito(m.fake, 'C9', refDeposito('dep-c9-inventado'), {
                ...dados,
                nome: 'Loja C9 renomeada',
              });
            }
            versao = versaoDe(m, 'C9');
          },
          extraDe: () => ({ agendador: () => fila.agendador }),
        });
        expect(reRuns(fila), String(escritaDeNovo)).toEqual(
          escritaDeNovo ? [{ execucaoId: idExecucaoRetabelaLi(versao), seq: 0, atrasoS: 0 }] : [],
        );
      }
    },
  );
});

describe('a depósito re-run found by the release’s OWN listing still skips the tabela check', () => {
  it(
    'the depósito AND the tabela moved right before the release lists ⇒ ONE `redeposito`, no tabela counter, no masked read; ⚠️ NEAR-MISS: the tabela alone ⇒ `retabela`',
    { timeout: 60_000 },
    async () => {
      for (const comDeposito of [true, false]) {
        const m = mundoReconcilePrecoLi({ ambiente: AMBOS });
        const fila = filaComSonda(m);
        let versao = 0;
        const fatias = await cadeia(m, {
          antes: (n) => {
            if (n !== 1) return;
            m.fake.antesDaProximaConsulta('integracao', () => {
              versao = reescreverConta(m, CONTA_PRECO_A, {
                ...(comDeposito ? { depositoOuterRef: refDeposito('dep-novo-inventado') } : {}),
                tabelaNormalOuterRef: `documents/listaDePrecos/${TABELA_NOVA}`,
              });
            });
          },
          extraDe: () => ({ agendador: () => fila.agendador }),
        });
        expect(ultima(fatias).resultado).toEqual({ kind: 'encerrado' });
        if (comDeposito) {
          expect(contadoresDoRun(m)).toMatchObject({ depositoMudouEmUs: versao });
          expect(contadoresDoRun(m)).not.toHaveProperty('tabelaMudouEmUs');
          expect(leiturasMascaradas(ultima(fatias))).toEqual([]);
          expect(reRuns(fila)).toEqual([
            { execucaoId: idExecucaoRedepositoLi(versao), seq: 0, atrasoS: 0 },
          ]);
        } else {
          expect(contadoresDoRun(m)).toMatchObject({ tabelaMudouEmUs: versao });
          expect(reRuns(fila)).toEqual([
            { execucaoId: idExecucaoRetabelaLi(versao), seq: 0, atrasoS: 0 },
          ]);
        }
      }
    },
  );
});
