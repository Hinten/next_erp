/**
 * `gatilhoTabelaPrecoLi.ts` (master plan step 13, PR 13-f4): the conta trigger's tabela arm — its
 * pure decision, its PRICE valve, its depósito exclusion, its one named enqueue and its failures.
 * Nothing here touches Firestore (no `db` exists to touch) or the network (`fetch` throws). Every
 * id is invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FirebaseFunctionsError } from 'firebase-admin/functions';
import {
  INTEGRACAO_TIPO,
  TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
  type TarefaReconcileEstoqueLi,
  idExecucaoEstoqueLiSchema,
} from '@delfrance/schemas';

import { relogioDoDocumentoUs } from '../avisos/avisos';
import { type AmbienteLi, VALVULA_ENV_LI } from '../core/valvulas';
import {
  type AgendadorReconcileEstoqueLi,
  LiTarefasDesligadasError,
  LiTarefasTransitoriasError,
} from '../estoque/reconcile/agendadorReconcile';
import { idExecucaoRetabelaLi } from '../estoque/reconcile/contasPrecoReconcile';
import { idExecucaoRedepositoLi } from '../estoque/reconcile/contasReconcile';
import {
  agendarReconcileDoDepositoLi,
  idExecucaoDoDepositoLi,
} from '../estoque/reconcile/gatilhoDepositoLi';
import {
  PREFIXO_EXECUCAO_MANUAL_LI,
  idExecucaoManualLi,
} from '../estoque/reconcile/reconcileManualLi';
import { espiarStdout } from '../testing/fixtures';
import { loggerGravador } from '../testing/reconcileEstoqueLi';
import { FORMA_PROMO_LIMPA_ENV_LI } from './configPrecoLi';
import {
  agendarReconcileDaTabelaLi,
  idExecucaoDaTabelaLi,
  mudouTabelaDaContaLi,
} from './gatilhoTabelaPrecoLi';

let espiao: ReturnType<typeof espiarStdout>;
beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('gatilhoTabelaPrecoLi.test: o fetch global não pode ser chamado');
  });
  espiao = espiarStdout();
});
afterEach(() => {
  espiao.restaurar();
  vi.unstubAllGlobals();
});

/** Invented tabela ids, in the canonical and the bare stored form. */
const NORMAL = 'tab-normal';
const NORMAL_OUTRA = 'tab-normal-outra';
const PROMO = 'tab-promo';
const PROMO_OUTRA = 'tab-promo-outra';
const canonica = (id: string): string => `documents/listaDePrecos/${id}`;
const nua = (id: string): string => `listaDePrecos/${id}`;
const DEPOSITO = 'documents/depositos/dep-tabela';
const DEPOSITO_OUTRO = 'documents/depositos/dep-tabela-outro';
const NOME_DA_LOJA = 'Loja Tabela Inventada';

/** A conta: the tabela refs given (absent when `undefined`), a depósito, active. */
function conta(
  normal: unknown,
  promocional?: unknown,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    tipo: INTEGRACAO_TIPO.lojaIntegrada,
    nome: NOME_DA_LOJA,
    ativo: true,
    depositoOuterRef: DEPOSITO,
    ...(normal === undefined ? {} : { tabelaNormalOuterRef: normal }),
    ...(promocional === undefined ? {} : { tabelaPromocionalOuterRef: promocional }),
    ...over,
  };
}

const semDeposito = (c: Record<string, unknown>): Record<string, unknown> => {
  const { depositoOuterRef: _ignorado, ...resto } = c;
  return resto;
};
const semAtivo = (c: Record<string, unknown>): Record<string, unknown> => {
  const { ativo: _ignorado, ...resto } = c;
  return resto;
};

const OUTRO_TIPO = 99;

describe('mudouTabelaDaContaLi (pure): the truth table', () => {
  it.each<[string, Record<string, unknown> | null, Record<string, unknown> | null, boolean]>([
    // Fires.
    ['the normal tabela moved', conta(canonica(NORMAL)), conta(canonica(NORMAL_OUTRA)), true],
    ['none → a normal tabela', conta(undefined), conta(canonica(NORMAL)), true],
    ['a promo added', conta(canonica(NORMAL)), conta(canonica(NORMAL), canonica(PROMO)), true],
    ['a promo removed', conta(canonica(NORMAL), canonica(PROMO)), conta(canonica(NORMAL)), true],
    [
      'a promo replaced',
      conta(canonica(NORMAL), canonica(PROMO)),
      conta(canonica(NORMAL), canonica(PROMO_OUTRA)),
      true,
    ],
    [
      'the spelling AND the id moved (canonical → bare of another id)',
      conta(canonica(NORMAL)),
      conta(nua(NORMAL_OUTRA)),
      true,
    ],
    [
      'inactive → active with other tabelas',
      conta(canonica(NORMAL), undefined, { ativo: false }),
      conta(canonica(NORMAL_OUTRA)),
      true,
    ],
    [
      '`ativo` ABSENT after (the schema default: active)',
      conta(canonica(NORMAL)),
      semAtivo(conta(canonica(NORMAL_OUTRA))),
      true,
    ],
    // Does not fire.
    [
      '⚠️ NEAR-MISS of the absent `ativo`: `ativo: false` after',
      conta(canonica(NORMAL)),
      conta(canonica(NORMAL_OUTRA), undefined, { ativo: false }),
      false,
    ],
    ['a create, with tabelas and a depósito', null, conta(canonica(NORMAL)), false],
    ['a delete', conta(canonica(NORMAL)), null, false],
    [
      '⚠️ NEAR-MISS of the spelling-and-id row: the spelling alone (canonical → bare)',
      conta(canonica(NORMAL)),
      conta(nua(NORMAL)),
      false,
    ],
    [
      '⚠️ NEAR-MISS of the promo added: the promo names the normal one (the same pricing)',
      conta(canonica(NORMAL)),
      conta(canonica(NORMAL), canonica(NORMAL)),
      false,
    ],
    [
      '⚠️ NEAR-MISS of the promo removed: a promo that named the normal one, removed',
      conta(canonica(NORMAL), canonica(NORMAL)),
      conta(canonica(NORMAL)),
      false,
    ],
    ['the normal tabela → none', conta(canonica(NORMAL)), conta(undefined), false],
    [
      'a malformed normal ref after: another collection',
      conta(canonica(NORMAL)),
      conta('documents/outra/tab-normal-outra'),
      false,
    ],
    ['a malformed normal ref after: empty', conta(canonica(NORMAL)), conta(''), false],
    ['a malformed normal ref after: a number', conta(canonica(NORMAL)), conta(7), false],
    [
      "another channel's conta, both sides",
      conta(canonica(NORMAL), undefined, { tipo: OUTRO_TIPO }),
      conta(canonica(NORMAL_OUTRA), undefined, { tipo: OUTRO_TIPO }),
      false,
    ],
    [
      'retyped: Loja Integrada → another tipo',
      conta(canonica(NORMAL)),
      conta(canonica(NORMAL_OUTRA), undefined, { tipo: OUTRO_TIPO }),
      false,
    ],
    [
      'retyped: another tipo → Loja Integrada',
      conta(canonica(NORMAL), undefined, { tipo: OUTRO_TIPO }),
      conta(canonica(NORMAL_OUTRA)),
      false,
    ],
    [
      'no depósito after (absent), the normal tabela moved',
      semDeposito(conta(canonica(NORMAL))),
      semDeposito(conta(canonica(NORMAL_OUTRA))),
      false,
    ],
    [
      'the depósito removed and the normal tabela moved on one write',
      conta(canonica(NORMAL)),
      semDeposito(conta(canonica(NORMAL_OUTRA))),
      false,
    ],
    [
      'a rename only',
      conta(canonica(NORMAL)),
      conta(canonica(NORMAL), undefined, { nome: 'Outro nome inventado' }),
      false,
    ],
    [
      'an `ativo` flip only',
      conta(canonica(NORMAL), undefined, { ativo: false }),
      conta(canonica(NORMAL)),
      false,
    ],
    [
      'the depósito moved, the same tabelas (the depósito arm’s own write)',
      conta(canonica(NORMAL)),
      conta(canonica(NORMAL), undefined, { depositoOuterRef: DEPOSITO_OUTRO }),
      false,
    ],
  ])('%s', (_caso, before, after, dispara) => {
    expect(mudouTabelaDaContaLi(before, after)).toBe(dispara);
  });
});

const QUANDO = { seconds: 1_800_000_000, nanoseconds: 5_000 };
const QUANDO_US = 1_800_000_000_000_005;
const PRECO_DRY: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'dry-run' };

/** A producer that records every enqueue as given (payload and options). */
function produtor(falha?: () => unknown): {
  readonly agendador: AgendadorReconcileEstoqueLi;
  readonly enfileirados: { tarefa: TarefaReconcileEstoqueLi; opcoes: { atrasoS: number } }[];
} {
  const enfileirados: { tarefa: TarefaReconcileEstoqueLi; opcoes: { atrasoS: number } }[] = [];
  return {
    enfileirados,
    agendador: {
      async enfileirar(tarefa, opcoes) {
        const erro = falha?.() ?? null;
        if (erro !== null) throw erro;
        enfileirados.push({ tarefa, opcoes: { atrasoS: opcoes.atrasoS } });
      },
    },
  };
}

async function rodar(o: {
  readonly before?: Record<string, unknown> | null;
  readonly after?: Record<string, unknown> | null;
  readonly ambiente?: AmbienteLi;
  readonly atualizadoEm?: { readonly seconds: number; readonly nanoseconds: number } | null;
  readonly falha?: () => unknown;
}) {
  const fila = produtor(o.falha);
  const construir = vi.fn(() => fila.agendador);
  const log = loggerGravador();
  const r = await agendarReconcileDaTabelaLi({
    integracaoId: 'conta-tabela',
    before: o.before === undefined ? conta(canonica(NORMAL)) : o.before,
    after: o.after === undefined ? conta(canonica(NORMAL_OUTRA)) : o.after,
    atualizadoEm: o.atualizadoEm === null ? undefined : (o.atualizadoEm ?? QUANDO),
    ambiente: o.ambiente ?? PRECO_DRY,
    agendador: construir,
    logger: log.logger,
  });
  return { r, fila, construir, linhas: log.linhas };
}

describe('agendarReconcileDaTabelaLi: the one enqueue', () => {
  it('a re-point at price `dry-run` ⇒ ONE task on the reads queue, named by the after side’s µs, seq 0, at once', async () => {
    const { r, fila, linhas } = await rodar({});
    const execucaoId = idExecucaoDaTabelaLi(QUANDO_US);
    expect(execucaoId).toBe(`estoque-reconcile-tabela-${String(QUANDO_US)}`);
    expect(r).toEqual({ kind: 'enfileirado', execucaoId });
    expect(fila.enfileirados).toEqual([
      {
        tarefa: { tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId, seq: 0 },
        opcoes: { atrasoS: 0 },
      },
    ]);
    expect(linhas).toEqual([
      {
        nivel: 'info',
        msg: '[loja-integrada/preco] reconcile da tabela — execução completa enfileirada',
        meta: { integracaoId: 'conta-tabela', execucaoId },
      },
    ]);
    expect(espiao.escritas()).toEqual([]);
  });

  it('no stamp ⇒ `ignorado`, the producer never built, no line', async () => {
    const { r, construir, linhas } = await rodar({ atualizadoEm: null });
    expect(r).toEqual({ kind: 'ignorado' });
    expect(construir).not.toHaveBeenCalled();
    expect(linhas).toEqual([]);
  });

  it('a write that moves no tabela ⇒ `ignorado`, no valve read (no registration line even with a typo)', async () => {
    const { r, construir } = await rodar({
      after: conta(nua(NORMAL)),
      ambiente: { [VALVULA_ENV_LI.preco]: 'dryrun' },
    });
    expect(r).toEqual({ kind: 'ignorado' });
    expect(construir).not.toHaveBeenCalled();
    expect(espiao.escritas()).toEqual([]);
  });
});

describe('agendarReconcileDaTabelaLi: the run’s name', () => {
  it('µs TRUNCATION: 5 000 ns and 5 999 ns name the same run; 6 000 ns another', async () => {
    const a = await rodar({ atualizadoEm: { seconds: 1_800_000_000, nanoseconds: 5_000 } });
    const b = await rodar({ atualizadoEm: { seconds: 1_800_000_000, nanoseconds: 5_999 } });
    const c = await rodar({ atualizadoEm: { seconds: 1_800_000_000, nanoseconds: 6_000 } });
    const nome = (x: typeof a) => (x.r.kind === 'enfileirado' ? x.r.execucaoId : null);
    expect(nome(a)).toBe(idExecucaoDaTabelaLi(QUANDO_US));
    expect(nome(b)).toBe(nome(a));
    expect(nome(c)).toBe(idExecucaoDaTabelaLi(QUANDO_US + 1));
  });

  it('a valid run id, disjoint from every other run family for the same instant', () => {
    const us = relogioDoDocumentoUs(QUANDO);
    const ms = Math.floor(us / 1000);
    const nome = idExecucaoDaTabelaLi(us);
    expect(idExecucaoEstoqueLiSchema.safeParse(nome).success).toBe(true);
    const outros = [
      idExecucaoDoDepositoLi(us),
      idExecucaoRedepositoLi(us),
      idExecucaoRetabelaLi(us),
      idExecucaoManualLi(ms),
    ];
    const prefixo = (id: string): string => id.slice(0, id.lastIndexOf('-') + 1);
    for (const outro of outros) {
      expect(outro).not.toBe(nome);
      expect(nome.startsWith(prefixo(outro)), outro).toBe(false);
      expect(outro.startsWith(prefixo(nome)), outro).toBe(false);
    }
    expect(nome.startsWith(PREFIXO_EXECUCAO_MANUAL_LI)).toBe(false);
  });
});

describe('agendarReconcileDaTabelaLi: the PRICE arm’s valve alone', () => {
  it('the price valve unset ⇒ `desligado`, the producer never built, no line at all', async () => {
    const { r, construir, linhas } = await rodar({ ambiente: {} });
    expect(r).toEqual({ kind: 'desligado' });
    expect(construir).not.toHaveBeenCalled();
    expect(linhas).toEqual([]);
    expect(espiao.escritas()).toEqual([]);
  });

  it.each([['OFF'], ['dryrun']])(
    'the price valve `%s` ⇒ `desligado` plus the valve’s registration line, once',
    async (modo) => {
      const { r, construir, linhas } = await rodar({ ambiente: { [VALVULA_ENV_LI.preco]: modo } });
      expect(r).toEqual({ kind: 'desligado' });
      expect(construir).not.toHaveBeenCalled();
      expect(linhas).toEqual([]);
      const escritas = espiao.escritas();
      expect(escritas).toHaveLength(1);
      expect(JSON.parse(escritas[0] ?? '{}')).toMatchObject({
        evento: 'valvula',
        fluxo: 'preco',
        conta: 'conta-tabela',
        modoReconhecido: false,
      });
    },
  );

  it('⚠️ NEAR-MISS of the both-valve rule: stock `dry-run`, price unset ⇒ `desligado` (the depósito arm would fire here)', async () => {
    const ambiente: AmbienteLi = { [VALVULA_ENV_LI.estoque]: 'dry-run' };
    const { r, construir } = await rodar({ ambiente });
    expect(r).toEqual({ kind: 'desligado' });
    expect(construir).not.toHaveBeenCalled();

    const fila = produtor();
    const deposito = await agendarReconcileDoDepositoLi({
      integracaoId: 'conta-tabela',
      before: conta(canonica(NORMAL)),
      after: conta(canonica(NORMAL), undefined, { depositoOuterRef: DEPOSITO_OUTRO }),
      atualizadoEm: QUANDO,
      ambiente,
      agendador: () => fila.agendador,
      logger: loggerGravador().logger,
    });
    expect(deposito.kind).toBe('enfileirado');
  });

  it.each<[string, AmbienteLi]>([
    ['stock unset, price `dry-run`', { [VALVULA_ENV_LI.preco]: 'dry-run' }],
    [
      'stock `dry-run`, price `on`',
      { [VALVULA_ENV_LI.estoque]: 'dry-run', [VALVULA_ENV_LI.preco]: 'on' },
    ],
    ['price `on` alone', { [VALVULA_ENV_LI.preco]: 'on' }],
  ])('%s ⇒ ONE enqueue', async (_caso, ambiente) => {
    const { r, fila } = await rodar({ ambiente });
    expect(r.kind).toBe('enfileirado');
    expect(fila.enfileirados).toHaveLength(1);
  });

  it('price `dry-run` with the price setting unreadable ⇒ `desligado`, the producer never built, no line', async () => {
    const { r, construir, linhas } = await rodar({
      ambiente: { [VALVULA_ENV_LI.preco]: 'dry-run', [FORMA_PROMO_LIMPA_ENV_LI]: 'abc' },
    });
    expect(r).toEqual({ kind: 'desligado' });
    expect(construir).not.toHaveBeenCalled();
    expect(linhas).toEqual([]);
    expect(espiao.escritas()).toEqual([]);
  });
});

describe('agendarReconcileDaTabelaLi: the depósito exclusion', () => {
  it('the depósito AND the normal tabela moved on one write ⇒ `ignorado`, the producer never built', async () => {
    const { r, construir } = await rodar({
      after: conta(canonica(NORMAL_OUTRA), undefined, { depositoOuterRef: DEPOSITO_OUTRO }),
    });
    expect(r).toEqual({ kind: 'ignorado' });
    expect(construir).not.toHaveBeenCalled();
  });

  it('⚠️ NEAR-MISS: the normal tabela alone, the same depósito in the other spelling ⇒ enqueued', async () => {
    const { r } = await rodar({
      after: conta(canonica(NORMAL_OUTRA), undefined, {
        depositoOuterRef: 'depositos/dep-tabela',
      }),
    });
    expect(r.kind).toBe('enfileirado');
  });

  it('decided BEFORE the price valve: under a misspelt price valve the depósito AND the tabela moved ⇒ `ignorado` with no registration line (the tabela alone under that valve is `desligado` with one, above)', async () => {
    const { r, construir, linhas } = await rodar({
      after: conta(canonica(NORMAL_OUTRA), undefined, { depositoOuterRef: DEPOSITO_OUTRO }),
      ambiente: { [VALVULA_ENV_LI.preco]: 'dryrun' },
    });
    expect(r).toEqual({ kind: 'ignorado' });
    expect(construir).not.toHaveBeenCalled();
    expect(linhas).toEqual([]);
    expect(espiao.escritas()).toEqual([]);
  });
});

describe('the two enqueue arms over ONE write, as the trigger runs them', () => {
  /** The depósito arm, then the tabela arm, on one recording producer. */
  async function ambosOsBracos(
    before: Record<string, unknown>,
    after: Record<string, unknown>,
    ambiente: AmbienteLi,
  ) {
    const fila = produtor();
    const comum = {
      integracaoId: 'conta-tabela',
      before,
      after,
      atualizadoEm: QUANDO,
      ambiente,
      agendador: () => fila.agendador,
      logger: loggerGravador().logger,
    };
    const deposito = await agendarReconcileDoDepositoLi(comum);
    const tabela = await agendarReconcileDaTabelaLi(comum);
    return { deposito, tabela, nomes: fila.enfileirados.map((e) => e.tarefa.execucaoId) };
  }

  it('both valves off by a price typo, the depósito and the tabela moved: the price valve registered ONCE (by the depósito arm)', async () => {
    const r = await ambosOsBracos(
      conta(canonica(NORMAL)),
      conta(canonica(NORMAL_OUTRA), undefined, { depositoOuterRef: DEPOSITO_OUTRO }),
      { [VALVULA_ENV_LI.preco]: 'dryrun' },
    );
    expect(r.deposito).toEqual({ kind: 'desligado' });
    expect(r.tabela).toEqual({ kind: 'ignorado' });
    expect(r.nomes).toEqual([]);
    expect(espiao.escritas().filter((l) => l.includes('"fluxo":"preco"'))).toHaveLength(1);
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    [
      'a depósito ADDED (none → D) with a re-point',
      semDeposito(conta(canonica(NORMAL))),
      conta(canonica(NORMAL_OUTRA)),
    ],
    [
      'an inactive conta re-activated on another depósito with a re-point',
      conta(canonica(NORMAL), undefined, { ativo: false }),
      conta(canonica(NORMAL_OUTRA), undefined, { depositoOuterRef: DEPOSITO_OUTRO }),
    ],
  ])(
    '%s ⇒ the depósito arm’s run alone, the tabela arm `ignorado`',
    async (_caso, before, after) => {
      const r = await ambosOsBracos(before, after, PRECO_DRY);
      expect(r.deposito.kind).toBe('enfileirado');
      expect(r.tabela).toEqual({ kind: 'ignorado' });
      expect(r.nomes).toEqual([idExecucaoDoDepositoLi(QUANDO_US)]);
    },
  );

  it('⚠️ NEAR-MISS: the same re-point on a conta that keeps its depósito ⇒ the tabela arm’s run alone', async () => {
    const r = await ambosOsBracos(
      conta(canonica(NORMAL)),
      conta(canonica(NORMAL_OUTRA)),
      PRECO_DRY,
    );
    expect(r.deposito).toEqual({ kind: 'ignorado' });
    expect(r.tabela.kind).toBe('enfileirado');
    expect(r.nomes).toEqual([idExecucaoDaTabelaLi(QUANDO_US)]);
  });
});

describe('agendarReconcileDaTabelaLi: failures (root rule 6)', () => {
  it('the sweep-only valve closed ⇒ `tarefas-desligadas` and ONE WARNING, no throw', async () => {
    const { r, linhas } = await rodar({ falha: () => new LiTarefasDesligadasError() });
    const execucaoId = idExecucaoDaTabelaLi(QUANDO_US);
    expect(r).toEqual({ kind: 'tarefas-desligadas', execucaoId });
    expect(linhas).toEqual([
      {
        nivel: 'warn',
        msg: '[loja-integrada/preco] reconcile da tabela — tarefas desligadas, nada enfileirado',
        meta: { integracaoId: 'conta-tabela', execucaoId },
      },
    ]);
  });

  it('a transient Cloud Tasks failure is RETHROWN as is (the trigger retries; the name collides)', async () => {
    const falha = new LiTarefasTransitoriasError('FirebaseFunctionsError', 'unknown-error', 503);
    const log = loggerGravador();
    await expect(
      agendarReconcileDaTabelaLi({
        integracaoId: 'conta-tabela',
        before: conta(canonica(NORMAL)),
        after: conta(canonica(NORMAL_OUTRA)),
        atualizadoEm: QUANDO,
        ambiente: PRECO_DRY,
        agendador: () => produtor(() => falha).agendador,
        logger: log.logger,
      }),
    ).rejects.toBe(falha);
    expect(log.linhas).toEqual([]);
  });

  it('a deterministic SDK failure the producer did not name is RETHROWN as is', async () => {
    const falha = new FirebaseFunctionsError({ code: 'not-found', message: 'fila inventada' });
    const log = loggerGravador();
    await expect(
      agendarReconcileDaTabelaLi({
        integracaoId: 'conta-tabela',
        before: conta(canonica(NORMAL)),
        after: conta(canonica(NORMAL_OUTRA)),
        atualizadoEm: QUANDO,
        ambiente: PRECO_DRY,
        agendador: () => produtor(() => falha).agendador,
        logger: log.logger,
      }),
    ).rejects.toBe(falha);
    expect(log.linhas).toEqual([]);
  });
});

describe('agendarReconcileDaTabelaLi: no value logged', () => {
  it('no line carries a tabela id, the depósito or the conta’s name', async () => {
    const linhas = [
      ...(await rodar({})).linhas,
      ...(await rodar({ falha: () => new LiTarefasDesligadasError() })).linhas,
      ...(await rodar({ ambiente: { [VALVULA_ENV_LI.preco]: 'OFF' } })).linhas,
    ];
    const texto = [...linhas.map((l) => JSON.stringify(l)), ...espiao.escritas()].join('\n');
    expect(linhas).toHaveLength(2);
    for (const valor of [NORMAL, NORMAL_OUTRA, 'dep-tabela', NOME_DA_LOJA]) {
      expect(texto).not.toContain(valor);
    }
  });
});
