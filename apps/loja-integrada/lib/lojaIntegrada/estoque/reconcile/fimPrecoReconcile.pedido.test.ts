/**
 * `fimPrecoReconcile.ts`, the two rules the operator's price routes made necessary (master plan
 * step 13, PR 13-g): a run's own "Atualizar preços" request answers the rows that asked for it even
 * after an unfinished store read (never when it had something to send and queued none), and a
 * drained conta leaves the refused-lowering row as it was.
 * Every near-miss compares the open row whole. Against `testing/fakeDb.ts` and the real aviso
 * writer; invented ids.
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

const LIGADO = { [VALVULA_ENV_LI.preco]: 'on', [CANARIO_ENV_LI.preco]: '*' };
/** A canary list that names ONE store id of the conta: its avisos are live. */
const LISTA = { [VALVULA_ENV_LI.preco]: 'on', [CANARIO_ENV_LI.preco]: 'C1:10' };

const DIVERGENCIA = `avisos/${chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoParado, conta: 'C1', entidade: 'divergencia-em-massa' })}`;
const NAO_CONVERGE = `avisos/${chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoParado, conta: 'C1', entidade: 'nao-converge' })}`;
const NAO_BAIXADO = `avisos/${chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoNaoBaixado, conta: 'C1' })}`;
const LINHAS = [DIVERGENCIA, NAO_CONVERGE, NAO_BAIXADO];

/** A row an earlier run left open, as seeded. */
const ABERTO = {
  conta: 'C1',
  params: { loja: 'Loja A', produtos: 9 },
  relogioEvento: 1,
  resolvidoEm: null,
};

/** A requested conta whose store read ended early, after it queued two sends. */
const PARCIAL = { paisConcluido: 1, leituraCompleta: 0, filaIniciada: 1, enfileirados: 2 };

function mundo(contadores: Record<string, number>, o: { readonly abertos?: boolean } = {}): FakeDb {
  const db = new FakeDb();
  db.seed('integracao/C1', {
    tipo: INTEGRACAO_TIPO.lojaIntegrada,
    nome: 'Loja A',
    ativo: true,
    tabelaNormalOuterRef: 'documents/listaDePrecos/tab-n',
  });
  db.seed('sincPrecoLojaIntegrada/C1', {
    execucaoPreco: {
      execucaoId: RUN_A,
      tabelas: { normal: 'tab-n', promocional: null },
      amostras: {},
      contadores,
      candidatos: [],
      mantidos: [],
    },
  });
  if (o.abertos !== false) for (const linha of LINHAS) db.seed(linha, ABERTO);
  return db;
}

type Pedido = { readonly contaId: string; readonly permitirBaixar: boolean };

async function fim(
  db: FakeDb,
  pedido: Pedido | null | undefined,
  ambiente: Record<string, string> = LIGADO,
): Promise<void> {
  const estados = await carregarEstadosPrecoLi(asDb(db), RUN_A, [{ idx: 0, contaId: 'C1' }], {
    baldes: 'nenhum',
  });
  await new FimPrecoReconcileLi({
    db: asDb(db),
    deps: { agoraMs: () => AGORA_RECONCILE_MS, increment, logger: loggerGravador().logger },
    execucaoId: RUN_A,
    runIniciadoEmMs: INICIO_RUN_RECONCILE_MS,
    contas: ['C1'],
    valvula: lerValvula(FLUXO_LI.preco, ambiente),
    ...(pedido === undefined ? {} : { pedido }),
    estadoDe: async () => estados.get('C1') ?? null,
  }).unidade(0);
}

/** Which of the three rows the end resolved; every other one is asserted byte for byte. */
function resolvidas(db: FakeDb): string[] {
  return LINHAS.filter((linha) => {
    const dados = db.ler(linha);
    if (dados?.resolvidoEm != null) return true;
    expect(dados).toEqual(ABERTO);
    return false;
  });
}

describe('a request answers the rows that asked for it, even after an unfinished read', () => {
  it('unticked: the mass-divergence row alone is resolved; `nao-converge` and the refused lowerings stay', async () => {
    const db = mundo(PARCIAL);
    await fim(db, { contaId: 'C1', permitirBaixar: false });
    expect(resolvidas(db)).toEqual([DIVERGENCIA]);
  });

  it('ticked: the refused-lowering row too', async () => {
    const db = mundo(PARCIAL);
    await fim(db, { contaId: 'C1', permitirBaixar: true });
    expect(resolvidas(db)).toEqual([DIVERGENCIA, NAO_BAIXADO]);
  });

  it('with no row open it writes nothing', async () => {
    const db = mundo(PARCIAL, { abertos: false });
    await fim(db, { contaId: 'C1', permitirBaixar: true });
    expect(LINHAS.map((linha) => db.ler(linha))).toEqual([undefined, undefined, undefined]);
  });

  it.each<[string, Record<string, number>, Pedido | null | undefined, Record<string, string>]>([
    [
      'nothing was enqueued',
      { ...PARCIAL, enfileirados: 0 },
      { contaId: 'C1', permitirBaixar: true },
      LIGADO,
    ],
    ['the run carries no request (a nightly): null', PARCIAL, null, LIGADO],
    ['the run carries no request (a nightly): absent', PARCIAL, undefined, LIGADO],
    ['the request names ANOTHER conta', PARCIAL, { contaId: 'C2', permitirBaixar: true }, LIGADO],
    [
      'a contained fault (`armaFalhou`)',
      { ...PARCIAL, armaFalhou: 1 },
      { contaId: 'C1', permitirBaixar: true },
      LIGADO,
    ],
    [
      'the price valve in `dry-run`',
      PARCIAL,
      { contaId: 'C1', permitirBaixar: true },
      { [VALVULA_ENV_LI.preco]: 'dry-run' },
    ],
  ])('⚠️ NEAR-MISS: %s ⇒ the three open rows byte for byte', async (_c, contadores, p, env) => {
    const db = mundo(contadores);
    await fim(db, p, env);
    expect(resolvidas(db)).toEqual([]);
  });

  it('⚠️ NEAR-MISS: a FINISHED read decides by its counts, request or not — a count is raised, not resolved', async () => {
    const db = mundo({ ...PARCIAL, leituraCompleta: 1, naoBaixados: 3 }, { abertos: false });
    await fim(db, { contaId: 'C1', permitirBaixar: true });
    expect(db.ler(NAO_BAIXADO)).toMatchObject({ params: { loja: 'Loja A', produtos: 3 } });
    expect(db.ler(NAO_BAIXADO)?.resolvidoEm ?? null).toBeNull();
  });

  it('…and the request adds NO case to a finished read (the resolver’s clock would hide one)', async () => {
    const casos = async (contadores: Record<string, number>) => {
      const estados = await carregarEstadosPrecoLi(
        asDb(mundo(contadores)),
        RUN_A,
        [{ idx: 0, contaId: 'C1' }],
        { baldes: 'nenhum' },
      );
      const estado = estados.get('C1')!;
      return [
        casosDoFimPrecoLi(estado),
        casosDoFimPrecoLi(estado, { contaId: 'C1', permitirBaixar: true }),
      ] as const;
    };
    const [sem, com] = await casos({ ...PARCIAL, leituraCompleta: 1, naoBaixados: 3 });
    expect(com).toEqual(sem);
    // NEAR-MISS: the same counters with an unfinished read gain the two.
    const [semP, comP] = await casos({ ...PARCIAL, naoBaixados: 3 });
    expect(comP).toHaveLength(semP.length + 2);
  });
});

describe('a request that had something to send and queued NOTHING answers no row, its read finished', () => {
  const COMPLETA = { paisConcluido: 1, leituraCompleta: 1, filaIniciada: 1 };
  const MARCADO = { contaId: 'C1', permitirBaixar: true };
  const SEM_MARCAR = { contaId: 'C1', permitirBaixar: false };

  it.each<[string, Record<string, string>]>([
    ['naoEnfileirados', LIGADO],
    ['slotEsgotado', LIGADO],
    ['recusadosFila', LIGADO],
    ['candidatosBloqueados', LIGADO],
    ['foraDoCanario', LISTA],
  ])(
    'nothing queued and 5 `%s`: ticked leaves the mass divergence AND the refused lowerings open, unticked the first alone',
    async (contador, ambiente) => {
      const contadores = { ...COMPLETA, enfileirados: 0, [contador]: 5 };
      const marcado = mundo(contadores);
      await fim(marcado, MARCADO, ambiente);
      expect(resolvidas(marcado)).toEqual([NAO_CONVERGE]);
      // The refused lowerings are still an unticked run's own count.
      const semMarcar = mundo(contadores);
      await fim(semMarcar, SEM_MARCAR, ambiente);
      expect(resolvidas(semMarcar)).toEqual([NAO_CONVERGE, NAO_BAIXADO]);
    },
  );

  it.each<[string, Record<string, number>, Pedido | null, Record<string, string>]>([
    ['one send queued and 5 dropped', { enfileirados: 1, naoEnfileirados: 5 }, MARCADO, LIGADO],
    [
      'one listed send queued and 5 outside the canary',
      { enfileirados: 1, foraDoCanario: 5 },
      MARCADO,
      LISTA,
    ],
    ['nothing to send: the store already matches', { enfileirados: 0 }, MARCADO, LIGADO],
    [
      'the same drops in a run with no request',
      { enfileirados: 0, naoEnfileirados: 5 },
      null,
      LIGADO,
    ],
    [
      'nothing queued and 5 outside the canary in a run with no request',
      { enfileirados: 0, foraDoCanario: 5 },
      null,
      LISTA,
    ],
    [
      'the same drops, the request naming ANOTHER conta',
      { enfileirados: 0, slotEsgotado: 5 },
      { contaId: 'C2', permitirBaixar: true },
      LIGADO,
    ],
  ])('⚠️ NEAR-MISS: %s ⇒ the three rows resolve', async (_c, contadores, pedido, ambiente) => {
    const db = mundo({ ...COMPLETA, ...contadores });
    await fim(db, pedido, ambiente);
    expect(resolvidas(db)).toEqual(LINHAS);
  });

  it('the queue phase never started (`filaIniciada` 0): ticked leaves every row open', async () => {
    const db = mundo({ ...COMPLETA, filaIniciada: 0 });
    await fim(db, MARCADO);
    expect(resolvidas(db)).toEqual([]);
  });

  it.each<[string, Pedido | null]>([
    ['an unticked request', SEM_MARCAR],
    ['no request', null],
    ['a ticked request naming ANOTHER conta', { contaId: 'C2', permitirBaixar: true }],
  ])(
    '⚠️ NEAR-MISS: the same with %s ⇒ the refused lowerings are decided by their count',
    async (_c, pedido) => {
      const db = mundo({ ...COMPLETA, filaIniciada: 0 });
      await fim(db, pedido);
      expect(resolvidas(db)).toEqual([NAO_BAIXADO]);
    },
  );
});

describe('a drained conta leaves the refused-lowering row as it was', () => {
  const COMPLETA = { paisConcluido: 1, leituraCompleta: 1, filaIniciada: 1 };

  it('a finished read with `drenagem` 1 and 3 refused lowerings: an open row is not raised again…', async () => {
    const db = mundo({ ...COMPLETA, drenagem: 1, naoBaixados: 3 });
    await fim(db, null);
    expect(resolvidas(db)).toEqual([]);
  });

  it('…a 0 does not resolve it, and no row is created', async () => {
    const aberta = mundo({ ...COMPLETA, drenagem: 1, naoBaixados: 0 });
    await fim(aberta, null);
    expect(resolvidas(aberta)).toEqual([]);
    const vazia = mundo({ ...COMPLETA, drenagem: 1, naoBaixados: 3 }, { abertos: false });
    await fim(vazia, null);
    expect(vazia.ler(NAO_BAIXADO)).toBeUndefined();
  });

  it('⚠️ NEAR-MISS: the drain holds back no other row: a conta with no ERP price is still raised', async () => {
    const db = mundo({ ...COMPLETA, drenagem: 1, retidos: 2 }, { abertos: false });
    await fim(db, null);
    const semErp = chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoSemErp, conta: 'C1' });
    expect(db.ler(`avisos/${semErp}`)).toMatchObject({ params: { loja: 'Loja A', produtos: 2 } });
  });

  it('⚠️ NEAR-MISS: `drenagem` 0 ⇒ the same counts raise it', async () => {
    const db = mundo({ ...COMPLETA, drenagem: 0, naoBaixados: 3 }, { abertos: false });
    await fim(db, null);
    expect(db.ler(NAO_BAIXADO)).toMatchObject({ params: { loja: 'Loja A', produtos: 3 } });
  });
});
