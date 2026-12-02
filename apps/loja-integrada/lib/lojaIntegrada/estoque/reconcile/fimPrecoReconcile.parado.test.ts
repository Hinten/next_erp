/**
 * `fimPrecoReconcile.ts`, the `lojaIntegradaPrecoParado` rows (master plan step 13, PR 13-f3): one
 * per (conta, motivo) — `divergencia-em-massa` and `nao-converge` — decided at the price end only
 * after a finished parents phase and store read, the queue phase started for the conta and no drain
 * skipped it, and only under `on`, live for the conta, still the conta the run priced, with no
 * contained fault; raised on a count, an OPEN row resolved on none. Against `testing/fakeDb.ts` and
 * the real aviso writer; invented ids.
 */
import { describe, expect, it } from 'vitest';
import { INTEGRACAO_TIPO, TIPO_AVISO, chaveDeAviso } from '@delfrance/schemas';

import { CANARIO_ENV_LI, FLUXO_LI, VALVULA_ENV_LI, lerValvula } from '../../core/valvulas';
import { FakeDb, asDb, increment } from '../../testing/fakeDb';
import {
  AGORA_RECONCILE_MS,
  INICIO_RUN_RECONCILE_MS,
  RUN_A,
  loggerGravador,
} from '../../testing/reconcileEstoqueLi';
import { carregarEstadosPrecoLi } from './estadoPrecoReconcile';
import { FimPrecoReconcileLi, casosDoFimPrecoLi } from './fimPrecoReconcile';

const RAIZ = 'sincPrecoLojaIntegrada/C1';
const TABELAS = { normal: 'tab-n', promocional: null };
const LIGADO = { [VALVULA_ENV_LI.preco]: 'on', [CANARIO_ENV_LI.preco]: '*' };

const chave = (motivo: 'divergencia-em-massa' | 'nao-converge') =>
  `avisos/${chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoParado, conta: 'C1', entidade: motivo })}`;
const DIVERGENCIA = chave('divergencia-em-massa');
const NAO_CONVERGE = chave('nao-converge');

/** A finished read, a queue start, no drain: what makes both rows decidable. */
const DECIDIVEL = { paisConcluido: 1, leituraCompleta: 1, filaIniciada: 1 };

function semear(
  db: FakeDb,
  contadores: Record<string, number>,
  amostras: Record<string, string[]> = {},
  conta: Record<string, unknown> = {},
): void {
  db.seed('integracao/C1', {
    tipo: INTEGRACAO_TIPO.lojaIntegrada,
    nome: 'Loja A',
    ativo: true,
    tabelaNormalOuterRef: 'documents/listaDePrecos/tab-n',
    ...conta,
  });
  db.seed(RAIZ, {
    execucaoPreco: {
      execucaoId: RUN_A,
      tabelas: TABELAS,
      amostras,
      contadores,
      candidatos: [],
      mantidos: [],
    },
  });
}

/** An OPEN Parado row of an earlier run, as seeded. */
const ABERTO = {
  tipo: TIPO_AVISO.lojaIntegradaPrecoParado,
  conta: 'C1',
  params: { loja: 'Loja A', produtos: 9 },
  relogioEvento: 1,
  resolvidoEm: null,
};

function semearAberto(db: FakeDb, caminho: string): void {
  db.seed(caminho, ABERTO);
}

async function fim(db: FakeDb, ambiente: Record<string, string> = LIGADO) {
  const log = loggerGravador();
  const estados = await carregarEstadosPrecoLi(asDb(db), RUN_A, [{ idx: 0, contaId: 'C1' }], {
    baldes: 'nenhum',
  });
  await new FimPrecoReconcileLi({
    db: asDb(db),
    deps: { agoraMs: () => AGORA_RECONCILE_MS, increment, logger: log.logger },
    execucaoId: RUN_A,
    runIniciadoEmMs: INICIO_RUN_RECONCILE_MS,
    contas: ['C1'],
    valvula: lerValvula(FLUXO_LI.preco, ambiente),
    estadoDe: async () => estados.get('C1') ?? null,
  }).unidade(0);
  return log;
}

describe('the Parado rows — raised and resolved', () => {
  it('both RAISED under `on`, live, decidable: loja, motivo, produtos, the sorted sample; one row per (conta, motivo)', async () => {
    const db = new FakeDb();
    semear(
      db,
      { ...DECIDIVEL, bloqueadoDivergencia: 1, candidatosNoPortao: 120, naoConverge: 2 },
      { 'divergencia-em-massa': ['p3', 'p1'], 'nao-converge': ['p9', 'p8'] },
    );
    await fim(db);
    expect(db.ler(DIVERGENCIA)).toMatchObject({
      // Its key names the motivo as its entity (the path read here).
      tipo: 'lojaIntegradaPrecoParado',
      motivo: 'divergencia-em-massa',
      params: { loja: 'Loja A', motivo: 'divergencia-em-massa', produtos: 120, amostra: 'p1, p3' },
      relogioEvento: INICIO_RUN_RECONCILE_MS * 1000,
    });
    expect(db.ler(NAO_CONVERGE)).toMatchObject({
      params: { loja: 'Loja A', motivo: 'nao-converge', produtos: 2, amostra: 'p8, p9' },
    });
    expect(DIVERGENCIA).not.toBe(NAO_CONVERGE);
  });

  it('a count of 0 RESOLVES an open row — the gate not tripped resolves the divergence even with candidates', async () => {
    const db = new FakeDb();
    semear(db, { ...DECIDIVEL, candidatos: 40, naoConverge: 0 });
    semearAberto(db, DIVERGENCIA);
    semearAberto(db, NAO_CONVERGE);
    await fim(db);
    expect(db.ler(DIVERGENCIA)?.resolvidoEm).not.toBeNull();
    expect(db.ler(NAO_CONVERGE)?.resolvidoEm).not.toBeNull();
  });

  it('⚠️ NEAR-MISS: 0 with NO open row writes nothing', async () => {
    const db = new FakeDb();
    semear(db, { ...DECIDIVEL });
    await fim(db);
    expect(db.ler(DIVERGENCIA)).toBeUndefined();
    expect(db.ler(NAO_CONVERGE)).toBeUndefined();
  });
});

describe('the Parado rows — never decided, never written', () => {
  it.each([
    ['an unfinished read', { paisConcluido: 1, leituraCompleta: 0, filaIniciada: 1 }],
    ['no queue start for the conta', { paisConcluido: 1, leituraCompleta: 1 }],
    ['a drained conta', { ...DECIDIVEL, drenagem: 1 }],
    ['no parents phase', { leituraCompleta: 1, filaIniciada: 1 }],
  ])('%s ⇒ not decided: an open row stays as it was, byte for byte, no line', async (_n, base) => {
    const db = new FakeDb();
    semear(db, { ...base, bloqueadoDivergencia: 0, naoConverge: 3 });
    semearAberto(db, DIVERGENCIA);
    semearAberto(db, NAO_CONVERGE);
    const log = await fim(db);
    // Neither resolved (the divergence's 0) nor raised again (the 3 non-converging rows).
    expect(db.ler(DIVERGENCIA)).toEqual(ABERTO);
    expect(db.ler(NAO_CONVERGE)).toEqual(ABERTO);
    expect(log.linhas.filter((l) => l.meta.tipo === 'lojaIntegradaPrecoParado')).toEqual([]);
  });

  it('under `dry-run` ⇒ no aviso, ONE INFO per non-zero row, with its motivo', async () => {
    const db = new FakeDb();
    semear(db, { ...DECIDIVEL, naoConverge: 2 }, { 'nao-converge': ['p8', 'p9'] });
    const log = await fim(db, { [VALVULA_ENV_LI.preco]: 'dry-run' });
    expect(db.ler(NAO_CONVERGE)).toBeUndefined();
    expect(
      log.linhas
        .filter((l) => l.meta.tipo === 'lojaIntegradaPrecoParado')
        .map((l) => [l.nivel, l.meta.motivo, l.meta.produtos]),
    ).toEqual([['info', 'nao-converge', 2]]);
  });

  it.each([
    ['a contained fault (`armaFalhou`)', { armaFalhou: 1 }, LIGADO, {}],
    ['outside the canary', {}, { ...LIGADO, [CANARIO_ENV_LI.preco]: 'C9:1001' }, {}],
    [
      'a re-pointed conta',
      {},
      LIGADO,
      { tabelaNormalOuterRef: 'documents/listaDePrecos/tab-outra' },
    ],
  ])('%s ⇒ no aviso written', async (_n, extra, ambiente, conta) => {
    const db = new FakeDb();
    semear(db, { ...DECIDIVEL, naoConverge: 2, ...extra }, {}, conta);
    await fim(db, ambiente);
    expect(db.ler(NAO_CONVERGE)).toBeUndefined();
  });
});

describe('casosDoFimPrecoLi — the 13-f1 and 13-f2 rows unchanged', () => {
  it('no queue start ⇒ exactly the two earlier rows; with one, the two Parado rows after them', async () => {
    const db = new FakeDb();
    semear(db, { paisConcluido: 1, leituraCompleta: 1, retidos: 1, naoBaixados: 2 });
    const e = (
      await carregarEstadosPrecoLi(asDb(db), RUN_A, [{ idx: 0, contaId: 'C1' }], {
        baldes: 'nenhum',
      })
    ).get('C1');
    if (e === undefined) throw new Error('C1 sem estado');
    expect(casosDoFimPrecoLi(e).map((c) => [c.tipo, c.produtos])).toEqual([
      ['lojaIntegradaPrecoSemErp', 1],
      ['lojaIntegradaPrecoNaoBaixado', 2],
    ]);
    e.contar('filaIniciada');
    expect(casosDoFimPrecoLi(e).map((c) => [c.tipo, c.motivo ?? null])).toEqual([
      ['lojaIntegradaPrecoSemErp', null],
      ['lojaIntegradaPrecoNaoBaixado', null],
      ['lojaIntegradaPrecoParado', 'divergencia-em-massa'],
      ['lojaIntegradaPrecoParado', 'nao-converge'],
    ]);
  });
});
