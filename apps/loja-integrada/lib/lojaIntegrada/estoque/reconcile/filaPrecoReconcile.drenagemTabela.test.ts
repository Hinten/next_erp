/**
 * `filaPrecoReconcile.ts` (master plan step 13, PR 13-f4), the conta start's step 4: the DRAIN
 * EXEMPTION. On a drain night under the price valve EXACTLY `on`, a conta whose previous price end
 * exists and fixed other folded tabelas than this run did (or a stored `tabelas: null`, which the
 * schema tolerates and no writer stores) is NOT drained: its sends still queued on the price slot
 * name its OLD tabelas, which the send run drops (`tabela-mudou`), so its new sends repeat nothing
 * and queue behind the slot's reservation. The mass gate still applies, the requested conta is
 * never drained anyway, and `dry-run` neither drains nor exempts. Near-misses on both sides: the
 * same folded pair drains; one field off does not; no previous end (a conta never priced, given
 * its first tabela), and a previous end of THIS run (read as none), drain as in PR 13-f3. A run
 * start that failed CLOSED counts as a drain night for the exemption too, and the summary's
 * `drenagemDispensada` appears only on a drain night.
 *
 * ⚠️ Only a request sends (module header): the drain and its exemption apply only to a conta the
 * run's "Atualizar preços" request does NOT name, and such a conta sends nothing either way. So
 * what the exemption decides now is which counter its rows land in — `naoSolicitada` (and the
 * mass gate) instead of `adiadosDrenagem` — and the `drenagemDispensada` key; every "enqueued"
 * below is the REQUESTED conta's, which is never drained.
 *
 * The same re-pointed conta reads its non-convergence memory as EMPTY, on any night: its rows
 * count sends enqueued at the old tabelas, which the send run drops, so a key two re-points
 * inside one slot tail kept from the store is never held as non-converging. Both sides pinned,
 * the kept rows and the rows past an unfinished read included, and the no-end residual (a re-run
 * exempt again) counts nothing.
 *
 * The phase and the end run over one `testing/fakeDb.ts` (`testing/filaPrecoReconcileLi.ts`
 * seeds the run, imported and unedited), the REAL producer over a recording queue; invented ids,
 * tabelas and keys only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import {
  type CandidatoPrecoLi,
  type EnviadoPrecoLi,
  ID_SLOT_PRECO_RECONCILE_LI,
  MOTIVO_PRECO_PARADO_LI,
  type PrecoSolicitadoTarefaReconcileLi,
  TIPO_AVISO,
  type TabelasPrecoLi,
  type UltimoReconcilePrecoLi,
  chaveDeAviso,
} from '@delfrance/schemas';

import {
  type AmbienteLi,
  CANARIO_ENV_LI,
  FLUXO_LI,
  VALVULA_ENV_LI,
  lerValvula,
} from '../../core/valvulas';
import { FakeDb, asDb, grpc, increment } from '../../testing/fakeDb';
import {
  type ContaNaFilaPrecoSemeada,
  filaPrecoGravadora,
  semearNaFilaPrecoLi,
} from '../../testing/filaPrecoReconcileLi';
import {
  AGORA_RECONCILE_MS,
  INICIO_RUN_RECONCILE_MS,
  RUN_A,
  RUN_B,
  loggerGravador,
} from '../../testing/reconcileEstoqueLi';
import { CONTADOR_DRENAGEM_PRECO_LI, CONTADOR_FILA_PRECO_INICIADA_LI } from './armasReconcile';
import { type EstadoContaPrecoLi, carregarEstadosPrecoLi } from './estadoPrecoReconcile';
import {
  CONTADOR_FILA_PRECO_LI,
  FilaPrecoReconcileLi,
  MOTIVO_FILA_PRECO_LI,
  repontadaDesdeOFimAnteriorPrecoLi,
} from './filaPrecoReconcile';
import { FimPrecoReconcileLi } from './fimPrecoReconcile';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('filaPrecoReconcile.drenagemTabela.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const F = CONTADOR_FILA_PRECO_LI;
const H1 = '1111:0:2222:0';
const SLOT_PRECO = `reconcileEstoqueLojaIntegrada/${ID_SLOT_PRECO_RECONCILE_LI}`;
/** A bulk drain under way: the price slot six hours ahead of the run's clock. */
const SLOT_ADIANTE = AGORA_RECONCILE_MS + 6 * 3_600_000;
/** The run start's two drain lines: neither claims that nothing is enqueued. */
const TAG = '[loja-integrada/preco] reconcile';
const LINHA_DRENAGEM = `${TAG} drenagem em curso — só a conta pedida e as repontadas enfileiram preço`;
const LINHA_SLOT_ESGOTADO = `${TAG} tentativas esgotadas ao ler o slot de preço — só a conta pedida e as repontadas enfileiram preço`;

const ON: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'on', [CANARIO_ENV_LI.preco]: '*' };
const DRY: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'dry-run' };

/** The run's own "Atualizar preços" request for `conta-um`: the only conta a run sends for. */
const PEDIDO_UM: PrecoSolicitadoTarefaReconcileLi = { contaId: 'conta-um', permitirBaixar: false };

/** Invented tabela ids. */
const NORMAL = 'tab-normal';
const NORMAL_OUTRA = 'tab-normal-outra';
const PROMO = 'tab-promo';
const PROMO_OUTRA = 'tab-promo-outra';

const par = (normal: string, promocional: string | null = null): TabelasPrecoLi => ({
  normal,
  promocional,
});

/** A previous price end of `execucaoId` (default an EARLIER run's) that fixed `tabelas`. */
const fimDe = (
  tabelas: TabelasPrecoLi | null,
  execucaoId: string = RUN_B,
): UltimoReconcilePrecoLi => ({
  execucaoId,
  iniciadoEmMs: 1,
  concluidoEmMs: 2,
  tabelas,
  contadores: {},
});

/** `n` invented candidates from store id `base`, `d` from `n` down. */
function candidatos(n: number, base = 1001): CandidatoPrecoLi[] {
  return Array.from({ length: n }, (_, k) => ({
    i: String(base + k),
    p: `p-${String(base + k)}`,
    d: n - k,
    h: H1,
  }));
}

/** A conta of the run that fixed `tabelas`, with `n` candidates of 1 000 evaluated. */
const conta = (
  contaId: string,
  n: number,
  o: {
    readonly tabelas: TabelasPrecoLi;
    readonly fimAnterior?: UltimoReconcilePrecoLi | null;
    readonly avaliados?: number;
    readonly base?: number;
    readonly enviadosPreco?: readonly EnviadoPrecoLi[];
    readonly mantidos?: readonly EnviadoPrecoLi[];
    /** Extra root counters (`leituraCompleta: 0`: a store read that did not finish). */
    readonly contadores?: Readonly<Record<string, number>>;
  },
): ContaNaFilaPrecoSemeada => ({
  contaId,
  tabelas: o.tabelas,
  contadores: { avaliados: o.avaliados ?? 1_000, ...o.contadores },
  candidatos: candidatos(n, o.base),
  ...(o.fimAnterior === undefined ? {} : { fimAnterior: o.fimAnterior }),
  ...(o.enviadosPreco === undefined ? {} : { enviadosPreco: [...o.enviadosPreco] }),
  ...(o.mantidos === undefined ? {} : { mantidos: [...o.mantidos] }),
});

interface Noite {
  readonly fake: FakeDb;
  readonly fila: ReturnType<typeof filaPrecoGravadora>;
  readonly log: ReturnType<typeof loggerGravador>;
  readonly run: Record<string, number>;
  estado(contaId: string): EstadoContaPrecoLi;
}

/**
 * One night of `contas`: the queue phase over every conta (a new phase per hand-off, a slice),
 * then each conta's price end, both on the same states — the drain gate's own harness.
 */
async function noite(o: {
  readonly contas: readonly ContaNaFilaPrecoSemeada[];
  readonly ambiente?: AmbienteLi;
  readonly slot?: number;
  readonly pedido?: PrecoSolicitadoTarefaReconcileLi | null;
  readonly run?: Record<string, number>;
  /** The queue's attempt (default 0). */
  readonly tentativa?: number;
  /** Run on the seeded fake before the phase starts (a scripted read failure). */
  readonly preparar?: (fake: FakeDb) => void;
}): Promise<Noite> {
  const fake = new FakeDb();
  semearNaFilaPrecoLi(fake, { contas: o.contas });
  if (o.slot !== undefined) fake.seed(SLOT_PRECO, { proximoSlotMs: o.slot });
  o.preparar?.(fake);
  const ids = o.contas.map((c) => c.contaId);
  const estados = await carregarEstadosPrecoLi(
    asDb(fake),
    RUN_A,
    ids.map((contaId, idx) => ({ idx, contaId })),
    { baldes: 'nenhum' },
  );
  const fila = filaPrecoGravadora();
  const log = loggerGravador();
  const run: Record<string, number> = { ...o.run };
  const valvula = lerValvula(FLUXO_LI.preco, o.ambiente ?? ON);
  const estadoDe = (idx: number) => Promise.resolve(estados.get(ids[idx] ?? '') ?? null);
  const fase = () =>
    new FilaPrecoReconcileLi({
      db: asDb(fake),
      deps: {
        agoraMs: () => AGORA_RECONCILE_MS,
        tentativa: o.tentativa ?? 0,
        logger: log.logger,
        agendadorPreco: () => fila.agendador,
      },
      execucaoId: RUN_A,
      runIniciadoEmMs: INICIO_RUN_RECONCILE_MS,
      contas: ids,
      valvula,
      pedido: o.pedido ?? null,
      estadoDe,
      raizCabeNoLote: () => true,
      cabe: () => true,
      contarRun: (nome, n = 1) => {
        run[nome] = (run[nome] ?? 0) + n;
      },
      contadorRun: (nome) => run[nome] ?? 0,
      registrarMaximoRun: (nome, n) => {
        if (n > (run[nome] ?? 0)) run[nome] = n;
      },
    });
  let f = fase();
  let idx = 0;
  for (let n = 0; n < 200 && idx < ids.length; n += 1) {
    const passo = await f.unidade({ idx, contaId: ids[idx] ?? '' });
    if (passo.tipo === 'conta-encerrada') idx += 1;
    else if (passo.tipo === 'passagem') f = fase();
    else if (passo.tipo !== 'unidade') throw new Error(`passo inesperado: ${passo.tipo}`);
  }
  const fim = new FimPrecoReconcileLi({
    db: asDb(fake),
    deps: { agoraMs: () => AGORA_RECONCILE_MS, increment, logger: log.logger },
    execucaoId: RUN_A,
    runIniciadoEmMs: INICIO_RUN_RECONCILE_MS,
    contas: ids,
    valvula,
    estadoDe,
  });
  for (let k = 0; k < ids.length; k += 1) await fim.unidade(k);
  return {
    fake,
    fila,
    log,
    run,
    estado: (contaId) => {
      const e = estados.get(contaId);
      if (e === undefined) throw new Error(`${contaId} sem estado`);
      return e;
    },
  };
}

const naoInfo = (n: Noite) => n.log.linhas.filter((l) => l.nivel !== 'info');
/** The conta's ONE summary line's meta. */
function resumo(n: Noite, contaId: string): Readonly<Record<string, unknown>> {
  const linhas = n.log.linhas.filter(
    (l) => l.msg.endsWith('fila de preço da conta') && l.meta.contaId === contaId,
  );
  expect(linhas).toHaveLength(1);
  return linhas[0]?.meta ?? {};
}
const enviadasDe = (n: Noite, contaId: string) =>
  n.fila.enviadas.filter((x) => x.tarefa.contaId === contaId);
const leiturasDoSlot = (n: Noite) => n.fake.leituras.filter((c) => c === SLOT_PRECO).length;

describe('repontadaDesdeOFimAnteriorPrecoLi: folded pair against folded pair, never re-folded', () => {
  it.each<[string, boolean, UltimoReconcilePrecoLi | null, TabelasPrecoLi]>([
    ['no previous end', false, null, par(NORMAL)],
    ['the same normal, no promo', false, fimDe(par(NORMAL)), par(NORMAL)],
    ['the same normal and promo', false, fimDe(par(NORMAL, PROMO)), par(NORMAL, PROMO)],
    ['another normal', true, fimDe(par(NORMAL)), par(NORMAL_OUTRA)],
    ['the promo removed', true, fimDe(par(NORMAL, PROMO)), par(NORMAL)],
    ['a promo added', true, fimDe(par(NORMAL)), par(NORMAL, PROMO)],
    ['another promo', true, fimDe(par(NORMAL, PROMO)), par(NORMAL, PROMO_OUTRA)],
    ['a stored `tabelas: null` (schema-tolerated, never written)', true, fimDe(null), par(NORMAL)],
  ])('%s ⇒ %s', (_caso, esperado, fimAnterior, tabelasDoRun) => {
    expect(repontadaDesdeOFimAnteriorPrecoLi(fimAnterior, tabelasDoRun)).toBe(esperado);
  });
});

describe('a drain night: a conta re-pointed since its previous end is NOT drained', () => {
  it('another normal tabela ⇒ not drained: compared, never sent — its rows naoSolicitada, the summary says `drenagemDispensada`', async () => {
    const n = await noite({
      contas: [
        conta('conta-um', 3, { tabelas: par(NORMAL_OUTRA), fimAnterior: fimDe(par(NORMAL)) }),
      ],
      slot: SLOT_ADIANTE,
    });
    // Still a drain night: the run start read the slot ahead and counted it, in ONE INFO line.
    expect(n.run[CONTADOR_DRENAGEM_PRECO_LI]).toBe(1);
    expect(
      n.log.linhas
        .filter((l) => l.meta.motivo === MOTIVO_FILA_PRECO_LI.drenagemEmCurso)
        .map((l) => [l.nivel, l.msg]),
    ).toEqual([['info', LINHA_DRENAGEM]]);
    const e = n.estado('conta-um');
    expect(e.contador(F.drenagem)).toBe(0);
    expect(e.contador(F.adiadosDrenagem)).toBe(0);
    expect(e.contador(F.bloqueadoDivergencia)).toBe(0);
    expect(e.contador(F.naoSolicitada)).toBe(3);
    expect(e.contador(F.enfileirados)).toBe(0);
    expect(n.fila.tentativas).toEqual([]);
    expect(n.fake.escritasEm(SLOT_PRECO)).toEqual([]);
    expect(resumo(n, 'conta-um')).toMatchObject({
      bloqueio: MOTIVO_FILA_PRECO_LI.naoSolicitada,
      enfileiraveis: 0,
      drenagemDispensada: true,
    });
    expect(naoInfo(n)).toEqual([]);
  });

  it('⚠️ NEAR-MISS: the same conta REQUESTED ⇒ enqueued BEHIND the slot at its NEW tabela, never drained (no `drenagemDispensada` key)', async () => {
    const n = await noite({
      contas: [
        conta('conta-um', 3, { tabelas: par(NORMAL_OUTRA), fimAnterior: fimDe(par(NORMAL)) }),
      ],
      slot: SLOT_ADIANTE,
      pedido: PEDIDO_UM,
    });
    expect(n.run[CONTADOR_DRENAGEM_PRECO_LI]).toBe(1);
    const e = n.estado('conta-um');
    expect([e.contador(F.drenagem), e.contador(F.naoSolicitada)]).toEqual([0, 0]);
    expect(e.contador(F.enfileirados)).toBe(3);
    const enviadas = enviadasDe(n, 'conta-um');
    expect(enviadas.map((x) => x.tarefa.produtoId).sort()).toEqual(['p-1001', 'p-1002', 'p-1003']);
    // Each names the NEW tabela: the old sends still queued are the ones the send run drops.
    for (const x of enviadas) expect(x.tarefa).toMatchObject({ tabelaNormalId: NORMAL_OUTRA });
    for (const x of enviadas) expect(x.scheduleTime.getTime()).toBeGreaterThanOrEqual(SLOT_ADIANTE);
    const meta = resumo(n, 'conta-um');
    expect(meta).toMatchObject({ bloqueio: null, enfileiraveis: 3 });
    expect(meta).not.toHaveProperty('drenagemDispensada');
  });

  it.each<[string, TabelasPrecoLi | null, TabelasPrecoLi]>([
    ['the promo removed', par(NORMAL, PROMO), par(NORMAL)],
    ['a promo added', par(NORMAL), par(NORMAL, PROMO)],
    ['another promo', par(NORMAL, PROMO), par(NORMAL, PROMO_OUTRA)],
    ['a stored `tabelas: null` (schema-tolerated, never written)', null, par(NORMAL)],
  ])(
    '⚠️ NEAR-MISS of the same pair: %s ⇒ not drained (naoSolicitada), `drenagemDispensada`',
    async (_caso, antes, agora) => {
      const n = await noite({
        contas: [conta('conta-um', 2, { tabelas: agora, fimAnterior: fimDe(antes) })],
        slot: SLOT_ADIANTE,
      });
      const e = n.estado('conta-um');
      expect(e.contador(F.drenagem)).toBe(0);
      expect(e.contador(F.naoSolicitada)).toBe(2);
      expect(n.fila.tentativas).toEqual([]);
      expect(resumo(n, 'conta-um')).toMatchObject({
        bloqueio: MOTIVO_FILA_PRECO_LI.naoSolicitada,
        drenagemDispensada: true,
      });
    },
  );
});

describe('a drain night: the conta drains as in PR 13-f3', () => {
  it.each<[string, TabelasPrecoLi]>([
    ['the same normal, no promo', par(NORMAL)],
    ['the same normal and promo', par(NORMAL, PROMO)],
  ])(
    '%s as its previous end ⇒ drained: nothing enqueued, no `drenagemDispensada` key',
    async (_caso, tabelas) => {
      const n = await noite({
        contas: [conta('conta-um', 3, { tabelas, fimAnterior: fimDe(tabelas) })],
        slot: SLOT_ADIANTE,
      });
      const e = n.estado('conta-um');
      expect(e.contador(F.drenagem)).toBe(1);
      expect(e.contador(F.adiadosDrenagem)).toBe(3);
      expect(e.contador(F.enfileirados)).toBe(0);
      expect(n.fila.tentativas).toEqual([]);
      const meta = resumo(n, 'conta-um');
      expect(meta).toMatchObject({ bloqueio: MOTIVO_FILA_PRECO_LI.drenagemEmCurso });
      expect(meta).not.toHaveProperty('drenagemDispensada');
    },
  );

  it('no previous end — a conta never priced, given its first tabela (none → N) — ⇒ drained (its first pricing belongs to the nightly)', async () => {
    const n = await noite({
      contas: [conta('conta-um', 3, { tabelas: par(NORMAL_OUTRA) })],
      slot: SLOT_ADIANTE,
    });
    expect(n.estado('conta-um').contador(F.drenagem)).toBe(1);
    expect(n.fila.tentativas).toEqual([]);
    expect(resumo(n, 'conta-um')).not.toHaveProperty('drenagemDispensada');
  });

  it('⚠️ a previous end of THIS run is read as none ⇒ drained, even with another pair stored', async () => {
    const n = await noite({
      contas: [
        conta('conta-um', 3, {
          tabelas: par(NORMAL_OUTRA),
          fimAnterior: fimDe(par(NORMAL), RUN_A),
        }),
      ],
      slot: SLOT_ADIANTE,
    });
    expect(n.estado('conta-um').contador(F.drenagem)).toBe(1);
    expect(n.fila.tentativas).toEqual([]);
    expect(resumo(n, 'conta-um')).not.toHaveProperty('drenagemDispensada');
  });
});

describe('`drenagemDispensada` is reported only where a drain was dispensed', () => {
  it.each<[string, boolean]>([
    ['a night with NO drain (no slot ahead) ⇒ naoSolicitada, no `drenagemDispensada` key', false],
    ['⚠️ NEAR-MISS: the slot ahead (a drain night) ⇒ naoSolicitada, `drenagemDispensada`', true],
  ])('a re-pointed conta under `on`, %s', async (_caso, comDrenagem) => {
    const n = await noite({
      contas: [
        conta('conta-um', 2, { tabelas: par(NORMAL_OUTRA), fimAnterior: fimDe(par(NORMAL)) }),
      ],
      ...(comDrenagem ? { slot: SLOT_ADIANTE } : {}),
    });
    expect(n.run[CONTADOR_DRENAGEM_PRECO_LI] ?? 0).toBe(comDrenagem ? 1 : 0);
    expect(n.estado('conta-um').contador(F.drenagem)).toBe(0);
    expect(n.estado('conta-um').contador(F.naoSolicitada)).toBe(2);
    expect(n.fila.tentativas).toEqual([]);
    const meta = resumo(n, 'conta-um');
    if (comDrenagem) expect(meta).toMatchObject({ drenagemDispensada: true });
    else expect(meta).not.toHaveProperty('drenagemDispensada');
  });
});

describe('a run start that failed CLOSED is a drain night for the exemption too', () => {
  const ULTIMA = TASK_MAX_ATTEMPTS - 1;
  const linhaDoSlot = (n: Noite) =>
    n.log.linhas.filter((l) => l.msg.includes('tentativas esgotadas ao ler o slot de preço'));

  it('the slot read exhausted on the LAST attempt, a re-pointed conta: read as a drain, the conta exempt (naoSolicitada, nothing sent)', async () => {
    const n = await noite({
      contas: [
        conta('conta-um', 2, { tabelas: par(NORMAL_OUTRA), fimAnterior: fimDe(par(NORMAL)) }),
      ],
      tentativa: ULTIMA,
      preparar: (fake) => fake.falharProximaLeitura(SLOT_PRECO, grpc(14, 'UNAVAILABLE')),
    });
    expect(n.run[CONTADOR_DRENAGEM_PRECO_LI]).toBe(1);
    expect(linhaDoSlot(n).map((l) => [l.nivel, l.msg])).toEqual([['error', LINHA_SLOT_ESGOTADO]]);
    const e = n.estado('conta-um');
    expect(e.contador(F.drenagem)).toBe(0);
    expect(e.contador('tentativasEsgotadas')).toBe(0);
    expect(e.contador(F.naoSolicitada)).toBe(2);
    expect(n.fila.tentativas).toEqual([]);
    expect(resumo(n, 'conta-um')).toMatchObject({ drenagemDispensada: true });
  });

  it('⚠️ NEAR-MISS: the same failed start, the conta REQUESTED ⇒ enqueued, its batch reserving by its own read', async () => {
    const n = await noite({
      contas: [
        conta('conta-um', 2, { tabelas: par(NORMAL_OUTRA), fimAnterior: fimDe(par(NORMAL)) }),
      ],
      tentativa: ULTIMA,
      preparar: (fake) => fake.falharProximaLeitura(SLOT_PRECO, grpc(14, 'UNAVAILABLE')),
      pedido: PEDIDO_UM,
    });
    expect(n.run[CONTADOR_DRENAGEM_PRECO_LI]).toBe(1);
    const e = n.estado('conta-um');
    expect(e.contador(F.drenagem)).toBe(0);
    expect(e.contador('tentativasEsgotadas')).toBe(0);
    expect(enviadasDe(n, 'conta-um')).toHaveLength(2);
    expect(leiturasDoSlot(n)).toBe(2);
  });

  it('⚠️ the slot still unreadable at the batch: the requested conta ends `tentativasEsgotadas`, nothing sent', async () => {
    const n = await noite({
      contas: [
        conta('conta-um', 2, { tabelas: par(NORMAL_OUTRA), fimAnterior: fimDe(par(NORMAL)) }),
      ],
      tentativa: ULTIMA,
      preparar: (fake) => fake.falharLeitura(SLOT_PRECO, grpc(14, 'UNAVAILABLE')),
      pedido: PEDIDO_UM,
    });
    expect(n.run[CONTADOR_DRENAGEM_PRECO_LI]).toBe(1);
    const e = n.estado('conta-um');
    expect(e.contador(F.drenagem)).toBe(0);
    expect(e.contador('tentativasEsgotadas')).toBe(1);
    expect(e.contador(F.naoEnfileirados)).toBe(2);
    expect(n.fila.tentativas).toEqual([]);
  });

  it('⚠️ NEAR-MISS: the same failed start, the conta at its previous tabelas ⇒ drained, nothing enqueued', async () => {
    const n = await noite({
      contas: [conta('conta-um', 2, { tabelas: par(NORMAL), fimAnterior: fimDe(par(NORMAL)) })],
      tentativa: ULTIMA,
      preparar: (fake) => fake.falharProximaLeitura(SLOT_PRECO, grpc(14, 'UNAVAILABLE')),
    });
    expect(n.run[CONTADOR_DRENAGEM_PRECO_LI]).toBe(1);
    expect(n.estado('conta-um').contador(F.drenagem)).toBe(1);
    expect(n.fila.tentativas).toEqual([]);
    expect(resumo(n, 'conta-um')).not.toHaveProperty('drenagemDispensada');
  });
});

describe('what the exemption leaves standing', () => {
  it('the mass gate: a re-pointed conta with 60 of 100 diverging ⇒ ONE ERROR, the gate counted, nothing enqueued', async () => {
    const n = await noite({
      contas: [
        conta('conta-um', 60, {
          tabelas: par(NORMAL_OUTRA),
          fimAnterior: fimDe(par(NORMAL)),
          avaliados: 100,
        }),
      ],
      slot: SLOT_ADIANTE,
    });
    const e = n.estado('conta-um');
    expect(e.contador(F.drenagem)).toBe(0);
    expect(e.contador(F.bloqueadoDivergencia)).toBe(1);
    expect(e.contador(F.candidatosNoPortao)).toBe(60);
    expect(n.fila.tentativas).toEqual([]);
    expect(naoInfo(n).map((l) => [l.nivel, l.meta.motivo])).toEqual([
      ['error', 'divergencia-em-massa'],
    ]);
    expect(resumo(n, 'conta-um')).toMatchObject({
      bloqueio: 'divergencia-em-massa',
      drenagemDispensada: true,
    });
  });

  it('one night, three contas: the requested one is never drained (no exemption to report) and alone sends, a re-pointed one is exempt (naoSolicitada), an unchanged one drains', async () => {
    const n = await noite({
      contas: [
        conta('conta-um', 2, { tabelas: par(NORMAL_OUTRA), fimAnterior: fimDe(par(NORMAL)) }),
        conta('conta-dois', 2, {
          tabelas: par(NORMAL_OUTRA),
          fimAnterior: fimDe(par(NORMAL)),
          base: 2001,
        }),
        conta('conta-tres', 2, {
          tabelas: par(NORMAL),
          fimAnterior: fimDe(par(NORMAL)),
          base: 3001,
        }),
      ],
      slot: SLOT_ADIANTE,
      pedido: { contaId: 'conta-um', permitirBaixar: false },
    });
    expect(n.estado('conta-um').contador(F.drenagem)).toBe(0);
    expect(enviadasDe(n, 'conta-um')).toHaveLength(2);
    expect(resumo(n, 'conta-um')).not.toHaveProperty('drenagemDispensada');
    expect(n.estado('conta-dois').contador(F.drenagem)).toBe(0);
    expect(n.estado('conta-dois').contador(F.naoSolicitada)).toBe(2);
    expect(enviadasDe(n, 'conta-dois')).toEqual([]);
    expect(resumo(n, 'conta-dois')).toMatchObject({ drenagemDispensada: true });
    expect(n.estado('conta-tres').contador(F.drenagem)).toBe(1);
    expect(n.estado('conta-tres').contador(F.naoSolicitada)).toBe(0);
    expect(enviadasDe(n, 'conta-tres')).toEqual([]);
    expect(resumo(n, 'conta-tres')).not.toHaveProperty('drenagemDispensada');
  });

  it('⚠️ NEAR-MISS: `dry-run` reads no slot and exempts nothing, even with a drain an `on` slice counted earlier in the run', async () => {
    const n = await noite({
      contas: [
        conta('conta-um', 3, { tabelas: par(NORMAL_OUTRA), fimAnterior: fimDe(par(NORMAL)) }),
      ],
      ambiente: DRY,
      slot: SLOT_ADIANTE,
      run: { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1, [CONTADOR_DRENAGEM_PRECO_LI]: 1 },
    });
    expect(leiturasDoSlot(n)).toBe(0);
    expect(n.fila.tentativas).toEqual([]);
    expect(n.estado('conta-um').contador(F.drenagem)).toBe(0);
    expect(resumo(n, 'conta-um')).not.toHaveProperty('drenagemDispensada');
  });

  it('⚠️ NEAR-MISS: `dry-run` on a fresh run ⇒ no slot read, nothing enqueued, no exemption', async () => {
    const n = await noite({
      contas: [
        conta('conta-um', 3, { tabelas: par(NORMAL_OUTRA), fimAnterior: fimDe(par(NORMAL)) }),
      ],
      ambiente: DRY,
      slot: SLOT_ADIANTE,
    });
    expect(leiturasDoSlot(n)).toBe(0);
    expect(n.run[CONTADOR_DRENAGEM_PRECO_LI]).toBeUndefined();
    expect(n.fila.tentativas).toEqual([]);
    expect(resumo(n, 'conta-um')).not.toHaveProperty('drenagemDispensada');
  });
});

/** The conta's memory as the phase left it (an unreadable one fails the test). */
function memoriaDe(n: Noite, contaId: string): EnviadoPrecoLi[] {
  const m = n.estado(contaId).memoriaPreco();
  if (m === 'ilegivel') throw new Error(`${contaId}: memória ilegível`);
  return [...m.values()];
}
/** The `nao-converge` Parado row's writes (raised or resolved). */
const escritasNaoConverge = (n: Noite, contaId: string) =>
  n.fake.escritas.filter(
    (w) =>
      w.caminho ===
      `avisos/${chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoParado, conta: contaId, entidade: MOTIVO_PRECO_PARADO_LI.naoConverge })}`,
  );

describe('the memory of a re-pointed conta reads as EMPTY: `n` counts runs at the SAME tabelas', () => {
  it.each<[string, number | undefined]>([
    ['a drain night (exempt)', SLOT_ADIANTE],
    ['a night with no drain', undefined],
  ])(
    'a key enqueued on the last two runs (`n: 2`), the previous end at OTHER tabelas, no request, %s ⇒ not held (naoSolicitada, never nao-converge), nothing sent, the row dropped',
    async (_caso, slot) => {
      const n = await noite({
        contas: [
          conta('conta-um', 1, {
            tabelas: par(NORMAL, PROMO),
            fimAnterior: fimDe(par(NORMAL)),
            enviadosPreco: [{ i: '1001', h: H1, n: 2 }],
          }),
        ],
        ...(slot === undefined ? {} : { slot }),
      });
      const e = n.estado('conta-um');
      expect(e.contador(F.naoConverge)).toBe(0);
      expect(e.contador(F.naoSolicitada)).toBe(1);
      expect(n.fila.tentativas).toEqual([]);
      expect(memoriaDe(n, 'conta-um')).toEqual([]);
      expect(resumo(n, 'conta-um')).toMatchObject({ naoConverge: 0, memoriaAntes: 1 });
      expect(escritasNaoConverge(n, 'conta-um')).toEqual([]);
    },
  );

  it('⚠️ NEAR-MISS: the same memory, the previous end at the run’s OWN tabelas ⇒ HELD: nothing enqueued, `n: 2` kept, the Parado row raised', async () => {
    const n = await noite({
      contas: [
        conta('conta-um', 1, {
          tabelas: par(NORMAL, PROMO),
          fimAnterior: fimDe(par(NORMAL, PROMO)),
          enviadosPreco: [{ i: '1001', h: H1, n: 2 }],
        }),
      ],
    });
    expect(n.estado('conta-um').contador(F.naoConverge)).toBe(1);
    expect(n.fila.tentativas).toEqual([]);
    expect(memoriaDe(n, 'conta-um')).toEqual([{ i: '1001', h: H1, n: 2 }]);
    expect(escritasNaoConverge(n, 'conta-um')).toHaveLength(1);
  });

  it.each<[string, boolean]>([
    ['re-pointed ⇒ both dropped: the memory is only what this run enqueued', true],
    ['⚠️ NEAR-MISS: at the previous end’s tabelas ⇒ both kept, unchanged', false],
  ])(
    'a kept row (`mantidos`) and a row past an unfinished read’s cursor, the conta %s',
    async (_caso, repontada) => {
      const n = await noite({
        contas: [
          conta('conta-um', 1, {
            tabelas: par(NORMAL_OUTRA),
            fimAnterior: fimDe(par(repontada ? NORMAL : NORMAL_OUTRA)),
            mantidos: [{ i: '2001', h: H1, n: 2 }],
            enviadosPreco: [
              { i: '2001', h: H1, n: 2 },
              { i: '3001', h: H1, n: 2 },
            ],
            // A read that never started this run: no cursor, so every row is past it.
            contadores: { leituraCompleta: 0 },
          }),
        ],
        pedido: PEDIDO_UM,
      });
      expect(enviadasDe(n, 'conta-um').map((x) => x.tarefa.produtoId)).toEqual(['p-1001']);
      expect(memoriaDe(n, 'conta-um')).toEqual(
        repontada
          ? [{ i: '1001', h: H1, n: 1 }]
          : [
              { i: '1001', h: H1, n: 1 },
              { i: '2001', h: H1, n: 2 },
              { i: '3001', h: H1, n: 2 },
            ],
      );
    },
  );

  it('two re-points inside one slot tail never hold a key no send reached: each requested re-run restarts it, and the next request at the same tabelas counts from there', async () => {
    // Every run sees the same key: the product is in no promo tabela, so the key does not move.
    // A request at { N, — } enqueued it once; then { N, P }; then { N, Q }, each while the earlier
    // sends were still queued (and so dropped by the send run, `tabela-mudou`). Every run is an
    // "Atualizar preços" request for the conta: only a request sends.
    const um = await noite({
      contas: [
        conta('conta-um', 1, {
          tabelas: par(NORMAL, PROMO),
          fimAnterior: fimDe(par(NORMAL)),
          enviadosPreco: [{ i: '1001', h: H1, n: 1 }],
        }),
      ],
      slot: SLOT_ADIANTE,
      pedido: PEDIDO_UM,
    });
    expect(enviadasDe(um, 'conta-um')).toHaveLength(1);
    expect(memoriaDe(um, 'conta-um')).toEqual([{ i: '1001', h: H1, n: 1 }]);

    const dois = await noite({
      contas: [
        conta('conta-um', 1, {
          tabelas: par(NORMAL, PROMO_OUTRA),
          fimAnterior: fimDe(par(NORMAL, PROMO)),
          enviadosPreco: memoriaDe(um, 'conta-um'),
        }),
      ],
      slot: SLOT_ADIANTE,
      pedido: PEDIDO_UM,
    });
    expect(dois.estado('conta-um').contador(F.naoConverge)).toBe(0);
    expect(enviadasDe(dois, 'conta-um')).toHaveLength(1);
    expect(memoriaDe(dois, 'conta-um')).toEqual([{ i: '1001', h: H1, n: 1 }]);
    expect(escritasNaoConverge(dois, 'conta-um')).toEqual([]);

    // The next request, at the tabelas the last run ended with, no drain: counted, still sent.
    const tres = await noite({
      contas: [
        conta('conta-um', 1, {
          tabelas: par(NORMAL, PROMO_OUTRA),
          fimAnterior: fimDe(par(NORMAL, PROMO_OUTRA)),
          enviadosPreco: memoriaDe(dois, 'conta-um'),
        }),
      ],
      pedido: PEDIDO_UM,
    });
    expect(tres.estado('conta-um').contador(F.naoConverge)).toBe(0);
    expect(enviadasDe(tres, 'conta-um')).toHaveLength(1);
    expect(memoriaDe(tres, 'conta-um')).toEqual([{ i: '1001', h: H1, n: 2 }]);
  });

  it('the requested conta, re-pointed since its previous end, is not held either', async () => {
    const n = await noite({
      contas: [
        conta('conta-um', 1, {
          tabelas: par(NORMAL_OUTRA),
          fimAnterior: fimDe(par(NORMAL)),
          enviadosPreco: [{ i: '1001', h: H1, n: 2 }],
        }),
      ],
      pedido: { contaId: 'conta-um', permitirBaixar: false },
    });
    expect(n.estado('conta-um').contador(F.naoConverge)).toBe(0);
    expect(enviadasDe(n, 'conta-um')).toHaveLength(1);
    expect(memoriaDe(n, 'conta-um')).toEqual([{ i: '1001', h: H1, n: 1 }]);
  });
});

describe('the no-end residual', () => {
  // The previous END is an earlier run's, at the OLD tabelas; the memory rows are those of an
  // abandoned requested run, which enqueued the same keys once under the NEW tabelas.
  const memoriaResidual = (): EnviadoPrecoLi[] =>
    candidatos(3).map((c) => ({ i: c.i, h: c.h, n: 1 }));
  const residual = (pedido: PrecoSolicitadoTarefaReconcileLi | null) =>
    noite({
      contas: [
        conta('conta-um', 3, {
          tabelas: par(NORMAL_OUTRA),
          fimAnterior: fimDe(par(NORMAL)),
          enviadosPreco: memoriaResidual(),
        }),
      ],
      slot: SLOT_ADIANTE,
      pedido,
    });

  it('an earlier requested run enqueued and ended WITHOUT its price end: the request’s re-run enqueues anyway, its memory read as empty (`n: 1`, never a step toward a hold)', async () => {
    const n = await residual(PEDIDO_UM);
    const e = n.estado('conta-um');
    expect(e.contador(F.drenagem)).toBe(0);
    expect(e.contador(F.naoConverge)).toBe(0);
    expect(enviadasDe(n, 'conta-um')).toHaveLength(3);
    expect(resumo(n, 'conta-um')).not.toHaveProperty('drenagemDispensada');
    expect(memoriaDe(n, 'conta-um')).toEqual(memoriaResidual());
  });

  it('⚠️ the same world with NO request: exempt again (`drenagemDispensada`), never held, nothing sent, the rows naoSolicitada and dropped from the memory', async () => {
    const n = await residual(null);
    const e = n.estado('conta-um');
    expect(e.contador(F.drenagem)).toBe(0);
    expect(e.contador(F.naoConverge)).toBe(0);
    expect(e.contador(F.naoSolicitada)).toBe(3);
    expect(n.fila.tentativas).toEqual([]);
    expect(resumo(n, 'conta-um')).toMatchObject({ drenagemDispensada: true });
    expect(memoriaDe(n, 'conta-um')).toEqual([]);
  });

  it('⚠️ NEAR-MISS: the same memory, the previous end at the run’s tabelas (no drain), requested ⇒ the repeat IS counted (`n: 2`)', async () => {
    const memoria = memoriaResidual();
    const n = await noite({
      contas: [
        conta('conta-um', 3, {
          tabelas: par(NORMAL_OUTRA),
          fimAnterior: fimDe(par(NORMAL_OUTRA)),
          enviadosPreco: memoria,
        }),
      ],
      pedido: PEDIDO_UM,
    });
    expect(enviadasDe(n, 'conta-um')).toHaveLength(3);
    expect(memoriaDe(n, 'conta-um')).toEqual(memoria.map((l) => ({ ...l, n: 2 })));
  });
});
