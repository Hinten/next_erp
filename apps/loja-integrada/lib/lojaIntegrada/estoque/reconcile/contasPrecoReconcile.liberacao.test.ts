/**
 * `contasPrecoReconcile.ts` at the RELEASE (master plan step 13, PR 13-f4): the tabelas a run
 * fixed, read back from the price roots ({@link tabelasFixadasDoRunLi}), and the release's tabela
 * check ({@link revisaoDeTabelaNaLiberacaoLi}) against `testing/fakeDb.ts` — what it reads, what it
 * answers, and the folds it must and must not apply. No Loja Integrada call: `fetch` throws. Every
 * id is invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { integracaoCollection } from '@delfrance/data/admin/collections';
import { type TabelasPrecoLi, idExecucaoEstoqueLiSchema } from '@delfrance/schemas';

import { relogioDoDocumentoUs } from '../../avisos/avisos';
import { listarContasLojaIntegrada } from '../../core/contas';
import { FakeDb, asDb } from '../../testing/fakeDb';
import { refDeposito, seedContaComDeposito } from '../../testing/reconcileEstoqueLi';
import { dbRastreadoLi } from '../../testing/reconcilePrecoLi';
import {
  idExecucaoRetabelaLi,
  revisaoDeTabelaNaLiberacaoLi,
  tabelasFixadasDoRunLi,
} from './contasPrecoReconcile';
import { idExecucaoRedepositoLi } from './contasReconcile';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('contasPrecoReconcile.liberacao.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const RUN = 'estoque-reconcile-20270301';
const OUTRO_RUN = 'estoque-reconcile-20270228';
const NORMAL = 'tab-normal';
const NORMAL_OUTRA = 'tab-normal-outra';
const PROMO = 'tab-promo';
const canonica = (id: string): string => `documents/listaDePrecos/${id}`;
const nua = (id: string): string => `listaDePrecos/${id}`;

/** A run that started after every stamp this fake issues: no conta was created during it. */
const DEPOIS_DE_TUDO_MS = 2_000_000_000_000;

/** A Loja Integrada conta with a depósito, active, and the tabela refs given. */
function seedConta(
  db: FakeDb,
  contaId: string,
  normal: unknown,
  promocional?: unknown,
  over: Record<string, unknown> = {},
): void {
  seedContaComDeposito(db, contaId, refDeposito(`dep-${contaId}`), {
    ...(normal === undefined ? {} : { tabelaNormalOuterRef: normal }),
    ...(promocional === undefined ? {} : { tabelaPromocionalOuterRef: promocional }),
    ...over,
  });
}

const versaoDe = (db: FakeDb, contaId: string): number => {
  const c = db.carimboDe(`integracao/${contaId}`);
  if (c === undefined) throw new Error(contaId);
  return relogioDoDocumentoUs(c);
};

const par = (normal: string, promocional: string | null = null): TabelasPrecoLi => ({
  normal,
  promocional,
});

describe('revisaoDeTabelaNaLiberacaoLi — what it reads', () => {
  it('⚠️ the steady state: ONE listing of the contas and no read by id at all', async () => {
    const fake = new FakeDb();
    seedConta(fake, 'conta-a', canonica(NORMAL));
    const { db, getAlls } = dbRastreadoLi(fake);
    const r = await revisaoDeTabelaNaLiberacaoLi(db, {
      fixadas: new Map([['conta-a', par(NORMAL)]]),
      runIniciadoEmMs: DEPOIS_DE_TUDO_MS,
    });
    expect(r).toBe(0);
    expect(fake.consultas.map((c) => c.colecao)).toEqual(['integracao']);
    expect(getAlls).toEqual([]);
  });

  it('the listing handed in is the ONE listing: no query of its own, called once', async () => {
    const fake = new FakeDb();
    seedConta(fake, 'conta-a', canonica(NORMAL_OUTRA));
    const listagem = await listarContasLojaIntegrada(asDb(fake));
    const consultasAntes = fake.consultas.length;
    const listar = vi.fn(() => Promise.resolve(listagem));
    const { db, getAlls } = dbRastreadoLi(fake);
    const r = await revisaoDeTabelaNaLiberacaoLi(db, {
      fixadas: new Map([['conta-a', par(NORMAL)]]),
      runIniciadoEmMs: DEPOIS_DE_TUDO_MS,
      listar,
    });
    expect(r).toBe(versaoDe(fake, 'conta-a'));
    expect(listar).toHaveBeenCalledTimes(1);
    expect(fake.consultas).toHaveLength(consultasAntes);
    expect(getAlls).toHaveLength(1);
  });
});

describe('revisaoDeTabelaNaLiberacaoLi — what asks for a re-run', () => {
  it('a conta re-pointed since the take ⇒ its update µs, from ONE getAll of exactly that conta', async () => {
    const fake = new FakeDb();
    seedConta(fake, 'conta-a', canonica(NORMAL_OUTRA));
    seedConta(fake, 'conta-b', canonica(NORMAL));
    const { db, getAlls } = dbRastreadoLi(fake);
    const r = await revisaoDeTabelaNaLiberacaoLi(db, {
      fixadas: new Map([
        ['conta-a', par(NORMAL)],
        ['conta-b', par(NORMAL)],
      ]),
      runIniciadoEmMs: DEPOIS_DE_TUDO_MS,
    });
    expect(r).toBe(versaoDe(fake, 'conta-a'));
    expect(getAlls).toEqual([{ caminhos: ['integracao/conta-a'], mascara: null }]);
  });

  // The listing is ordered by `nome` (`Loja conta-a` first) and the conta written LAST is the
  // newest: one order lists the newest last, the other first, so neither "the last suspect wins"
  // nor "the first one wins" passes both.
  it.each<[string, readonly [string, string]]>([
    ['the newest listed last', ['conta-a', 'conta-b']],
    ['the newest listed first', ['conta-b', 'conta-a']],
  ])(
    'two re-pointed contas ⇒ the NEWEST stamp (%s), both read in ONE getAll',
    async (_caso, ordem) => {
      const [velha, nova] = ordem;
      const fake = new FakeDb();
      seedConta(fake, velha, canonica(NORMAL_OUTRA));
      seedConta(fake, nova, canonica(NORMAL_OUTRA));
      const { db, getAlls } = dbRastreadoLi(fake);
      const r = await revisaoDeTabelaNaLiberacaoLi(db, {
        fixadas: new Map([
          ['conta-a', par(NORMAL)],
          ['conta-b', par(NORMAL)],
        ]),
        runIniciadoEmMs: DEPOIS_DE_TUDO_MS,
      });
      expect(versaoDe(fake, nova)).toBeGreaterThan(versaoDe(fake, velha));
      expect(r).toBe(versaoDe(fake, nova));
      expect(getAlls).toHaveLength(1);
      expect([...(getAlls[0]?.caminhos ?? [])].sort()).toEqual([
        'integracao/conta-a',
        'integracao/conta-b',
      ]);
    },
  );

  it.each<[string, unknown, unknown, TabelasPrecoLi]>([
    ['the bare spelling of the fixed normal tabela', nua(NORMAL), undefined, par(NORMAL)],
    [
      'a promo naming the normal one, against the fixed `{ N, null }`',
      canonica(NORMAL),
      canonica(NORMAL),
      par(NORMAL),
    ],
  ])(
    '⚠️ folded EQUAL — %s ⇒ 0, not a suspect (no getAll)',
    async (_caso, normal, promo, fixada) => {
      const fake = new FakeDb();
      seedConta(fake, 'conta-a', normal, promo);
      const { db, getAlls } = dbRastreadoLi(fake);
      const r = await revisaoDeTabelaNaLiberacaoLi(db, {
        fixadas: new Map([['conta-a', fixada]]),
        runIniciadoEmMs: DEPOIS_DE_TUDO_MS,
      });
      expect(r).toBe(0);
      expect(getAlls).toEqual([]);
    },
  );

  it.each<[string, unknown, unknown, TabelasPrecoLi]>([
    ['another normal tabela', canonica(NORMAL_OUTRA), undefined, par(NORMAL)],
    [
      'a promo added (`{ N, P }` against `{ N, null }`)',
      canonica(NORMAL),
      canonica(PROMO),
      par(NORMAL),
    ],
    [
      'a promo removed (`{ N, null }` against `{ N, P }`)',
      canonica(NORMAL),
      undefined,
      par(NORMAL, PROMO),
    ],
    [
      'another promo (`{ N, P }` against `{ N, Q }`)',
      canonica(NORMAL),
      canonica(PROMO),
      par(NORMAL, 'tab-promo-outra'),
    ],
  ])('⚠️ NEAR-MISS, folded DISTINCT — %s ⇒ its stamp', async (_caso, normal, promo, fixada) => {
    const fake = new FakeDb();
    seedConta(fake, 'conta-a', normal, promo);
    const r = await revisaoDeTabelaNaLiberacaoLi(asDb(fake), {
      fixadas: new Map([['conta-a', fixada]]),
      runIniciadoEmMs: DEPOIS_DE_TUDO_MS,
    });
    expect(r).toBe(versaoDe(fake, 'conta-a'));
  });

  it.each<[string, (db: FakeDb) => void]>([
    [
      'no depósito',
      (db) => seedContaComDeposito(db, 'conta-a', null, { tabelaNormalOuterRef: canonica(NORMAL) }),
    ],
    ['inactive', (db) => seedConta(db, 'conta-a', canonica(NORMAL), undefined, { ativo: false })],
    ['no normal tabela', (db) => seedConta(db, 'conta-a', undefined, canonica(PROMO))],
    ['a malformed normal ref', (db) => seedConta(db, 'conta-a', 'documents/outra/tab-normal')],
  ])(
    'not a suspect — %s ⇒ 0, no getAll (the run did not price it either)',
    async (_caso, semear) => {
      const fake = new FakeDb();
      semear(fake);
      const { db, getAlls } = dbRastreadoLi(fake);
      const r = await revisaoDeTabelaNaLiberacaoLi(db, {
        fixadas: new Map(),
        runIniciadoEmMs: DEPOIS_DE_TUDO_MS,
      });
      expect(r).toBe(0);
      expect(getAlls).toEqual([]);
    },
  );

  it('a conta the run did NOT price, now naming a tabela ⇒ its stamp', async () => {
    const fake = new FakeDb();
    seedConta(fake, 'conta-a', canonica(NORMAL));
    const r = await revisaoDeTabelaNaLiberacaoLi(asDb(fake), {
      fixadas: new Map(),
      runIniciadoEmMs: DEPOIS_DE_TUDO_MS,
    });
    expect(r).toBe(versaoDe(fake, 'conta-a'));
  });

  it('⚠️ NEAR-MISS pair: a conta CREATED during the run and never written since asks nothing; written since, it asks', async () => {
    const nuncaEscrita = new FakeDb();
    const inicio = Math.floor(relogioDoDocumentoUs(nuncaEscrita.seed('marco/inicio', {})) / 1000);
    seedConta(nuncaEscrita, 'conta-a', canonica(NORMAL));
    expect(
      await revisaoDeTabelaNaLiberacaoLi(asDb(nuncaEscrita), {
        fixadas: new Map(),
        runIniciadoEmMs: inicio,
      }),
    ).toBe(0);

    const escrita = new FakeDb();
    const inicio2 = Math.floor(relogioDoDocumentoUs(escrita.seed('marco/inicio', {})) / 1000);
    seedConta(escrita, 'conta-a', canonica(NORMAL_OUTRA));
    seedConta(escrita, 'conta-a', canonica(NORMAL));
    expect(
      await revisaoDeTabelaNaLiberacaoLi(asDb(escrita), {
        fixadas: new Map(),
        runIniciadoEmMs: inicio2,
      }),
    ).toBe(versaoDe(escrita, 'conta-a'));
  });

  it('a conta gone between the listing and the re-read ⇒ 0', async () => {
    const fake = new FakeDb();
    seedConta(fake, 'conta-a', canonica(NORMAL_OUTRA));
    const listar = async () => {
      const listagem = await listarContasLojaIntegrada(asDb(fake));
      await integracaoCollection.docRef(asDb(fake), {}, 'conta-a').delete();
      return listagem;
    };
    const r = await revisaoDeTabelaNaLiberacaoLi(asDb(fake), {
      fixadas: new Map([['conta-a', par(NORMAL)]]),
      runIniciadoEmMs: DEPOIS_DE_TUDO_MS,
      listar,
    });
    expect(r).toBe(0);
  });

  it.each<[string, boolean, 'zero' | 'carimbo']>([
    ['pointed BACK at the fixed tabela between the listing and its re-read ⇒ 0', true, 'zero'],
    ['⚠️ NEAR-MISS: still re-pointed at the re-read ⇒ its stamp', false, 'carimbo'],
  ])(
    'a suspect is judged by its re-read against the FIXED tabelas: %s',
    async (_caso, devolvida, esperado) => {
      const fake = new FakeDb();
      seedConta(fake, 'conta-a', canonica(NORMAL_OUTRA));
      const listar = async () => {
        const listagem = await listarContasLojaIntegrada(asDb(fake));
        if (devolvida) seedConta(fake, 'conta-a', canonica(NORMAL));
        return listagem;
      };
      const r = await revisaoDeTabelaNaLiberacaoLi(asDb(fake), {
        fixadas: new Map([['conta-a', par(NORMAL)]]),
        runIniciadoEmMs: DEPOIS_DE_TUDO_MS,
        listar,
      });
      expect(r).toBe(esperado === 'zero' ? 0 : versaoDe(fake, 'conta-a'));
    },
  );
});

describe('tabelasFixadasDoRunLi — the tabelas this run fixed, read back', () => {
  const raiz = (contaId: string): string => `sincPrecoLojaIntegrada/${contaId}`;

  it('ONE getAll masked to `execucaoPreco` over exactly the ids given; only THIS run’s valid roots answer', async () => {
    const fake = new FakeDb();
    fake.seed(raiz('conta-a'), {
      execucaoPreco: { execucaoId: RUN, tabelas: par(NORMAL, PROMO) },
      enviadosPreco: [],
    });
    fake.seed(raiz('conta-b'), { execucaoPreco: { execucaoId: OUTRO_RUN, tabelas: par(NORMAL) } });
    fake.seed(raiz('conta-c'), { execucaoPreco: { execucaoId: RUN, tabelas: 'fora-do-formato' } });
    fake.seed(raiz('conta-e'), { ultimoReconcilePreco: null });
    const { db, getAlls } = dbRastreadoLi(fake);
    const ids = ['conta-a', 'conta-b', 'conta-c', 'conta-d', 'conta-e'];
    const fixadas = await tabelasFixadasDoRunLi(db, RUN, ids);
    expect([...fixadas]).toEqual([['conta-a', par(NORMAL, PROMO)]]);
    expect(getAlls).toEqual([{ caminhos: ids.map(raiz), mascara: ['execucaoPreco'] }]);
  });

  it('an empty list reads nothing', async () => {
    const fake = new FakeDb();
    const { db, getAlls } = dbRastreadoLi(fake);
    expect([...(await tabelasFixadasDoRunLi(db, RUN, []))]).toEqual([]);
    expect(getAlls).toEqual([]);
    expect(fake.leituras).toEqual([]);
  });
});

describe('idExecucaoRetabelaLi', () => {
  it('its own prefix, a valid run id, disjoint from the depósito re-run for the same µs', () => {
    const us = 1_800_000_000_000_005;
    const nome = idExecucaoRetabelaLi(us);
    expect(nome).toBe(`estoque-reconcile-retabela-${String(us)}`);
    expect(idExecucaoEstoqueLiSchema.safeParse(nome).success).toBe(true);
    expect(nome).not.toBe(idExecucaoRedepositoLi(us));
    expect(nome.startsWith('estoque-reconcile-redeposito-')).toBe(false);
  });
});
