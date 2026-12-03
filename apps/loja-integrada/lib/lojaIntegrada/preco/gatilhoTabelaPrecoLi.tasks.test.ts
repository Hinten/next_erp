/**
 * The conta trigger's TABELA arm (master plan step 13, PR 13-f4) against the REAL emulators
 * (`ci-loja-integrada.yml`), DISPATCHED end to end: re-pointing the suite's own conta's normal
 * tabela (an UPDATE) fires the DEPLOYED conta trigger, which enqueues ONE named reconcile run on the
 * reads queue; the deployed reads queue runs it to its end. The lane's valves are `dry-run` and its
 * read switch off, so the run reads the ERP, fixes the conta's NEW tabelas at its take, stops each
 * store phase at the switch, enqueues no send and touches no slot. The observables are the run
 * document (`fase: fim`, the lease released, named by THIS write's commit time, and no re-run
 * asked) and the conta's price root (`ultimoReconcilePreco` of that run, with the new tabelas).
 *
 * No dispatched negative. That a CREATE, a spelling-only update (`documents/listaDePrecos/N` →
 * `listaDePrecos/N`, `{ N }` → `{ N, N }`), a conta without a depósito or the price valve off never
 * fires is proved OFFLINE only (`gatilhoTabelaPrecoLi.test.ts`,
 * `functions/src/onIntegracaoLojaIntegradaChanged.tabela.test.ts`): trigger events are not ordered,
 * so a wrongly fired run dispatched AFTER the re-point's would meet the same-minute `adiar` (decided
 * before `ocupado`, `estoque/reconcile/execucaoReconcile.ts`), be retried a minute later, pass every
 * assertion here, and then walk the whole emulator after this file — the spill this lane must
 * never see. A run the CREATE below fired wrongly would most likely reach its end first and fail
 * the name assertion here — a likelihood, never the proof.
 *
 * Isolation (`vitest.tasks.config.ts`, the seventh rule set): conta, depósito and tabela ids no
 * other suite seeds; the conta created first (a create fires neither enqueue arm), with no filial,
 * so the conta trigger's freight arm only reads; no produtos and no links, so neither the anchor
 * nor the price trigger fires; the run document and `slot-preco` wiped before and after the case;
 * the teardown deletes the conta's price documents FIRST, then its stock ones, the run and the slot,
 * the conta and its avisos. The dispatched run walks EVERY conta with a depósito in the emulator:
 * the files run one at a time and every other suite deletes its contas at teardown, so its `contas`
 * is exactly this one (asserted), and its release, meeting the tabelas it fixed, asks for no
 * re-run that could spill into the next file (asserted).
 *
 * NOT proven here: named-task dedup (the emulator accepts a named enqueue; a duplicate's answer is
 * not asserted), Eventarc redelivery, the deployed trigger's `database` binding (pinned offline in
 * `functions/src/index.test.ts`), and any real store call (none before the cutover).
 */
import type { Firestore } from 'firebase-admin/firestore';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { URL_BASE_LI } from '@delfrance/integrations-loja-integrada';
import {
  FASE_RECONCILE_ESTOQUE_LI,
  ID_SLOT_PRECO_RECONCILE_LI,
  INTEGRACAO_TIPO,
  MOTIVO_ESTOQUE_VINCULO_LI,
  MOTIVO_PRECO_PARADO_LI,
  TIPO_AVISO,
  chaveDeAviso,
} from '@delfrance/schemas';

import { getAdminFirestore } from '@/lib/firebase/admin';

import { relogioDoDocumentoUs } from '../avisos/avisos';
import { CHAMADAS_ENV_LI } from '../core/valvulas';
import { idExecucaoDaTabelaLi } from './gatilhoTabelaPrecoLi';

const EMULATED = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const TASKS = Boolean(process.env.CLOUD_TASKS_EMULATOR_HOST);

/** Obviously fake ids, distinct from every other emulator suite's. */
const CONTA = 'conta-li-reconcile-tab-ci';
const DEP = 'dep-li-reconcile-tab-ci';
const TAB_1 = 'tab-li-reconcile-tab-1-ci';
const TAB_2 = 'tab-li-reconcile-tab-2-ci';
const RUN_PATH = 'reconcileEstoqueLojaIntegrada/atual';
const SLOT_PRECO_PATH = `reconcileEstoqueLojaIntegrada/${ID_SLOT_PRECO_RECONCILE_LI}`;
const RAIZ_PRECO_PATH = `sincPrecoLojaIntegrada/${CONTA}`;
const RAIZ_ESTOQUE_PATH = `sincEstoqueLojaIntegrada/${CONTA}`;

function db(): Firestore {
  return getAdminFirestore();
}

async function aguardar(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Polls `caminho` until `pronto` holds (a POSITIVE state only), within `prazoMs`. */
async function aguardarDoc(
  caminho: string,
  pronto: (dados: FirebaseFirestore.DocumentData | undefined) => boolean,
  prazoMs = 90_000,
): Promise<FirebaseFirestore.DocumentData | undefined> {
  const fim = Date.now() + prazoMs;
  for (;;) {
    const dados = (await db().doc(caminho).get()).data();
    if (pronto(dados)) return dados;
    if (Date.now() > fim) {
      throw new Error(`${caminho} não chegou ao estado esperado: ${JSON.stringify(dados)}`);
    }
    await aguardar(500);
  }
}

/**
 * The avisos this conta could raise (none at the lane's `dry-run`): the stock ones and the price
 * ones the run's end decides. The refused-price aviso is keyed by produto, and no produto is seeded.
 */
function chavesDosAvisos(): string[] {
  return [
    chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaEstoqueSemErp, conta: CONTA }),
    ...Object.values(MOTIVO_ESTOQUE_VINCULO_LI).map((motivo) =>
      chaveDeAviso({
        tipo: TIPO_AVISO.lojaIntegradaEstoqueVinculo,
        conta: CONTA,
        entidade: motivo,
      }),
    ),
    chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoSemErp, conta: CONTA }),
    chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoNaoBaixado, conta: CONTA }),
    ...Object.values(MOTIVO_PRECO_PARADO_LI).map((motivo) =>
      chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoParado, conta: CONTA, entidade: motivo }),
    ),
  ];
}

async function limpar(): Promise<void> {
  // The price documents FIRST (root and buckets), then the stock ones, then the run and the slot.
  await db().recursiveDelete(db().doc(RAIZ_PRECO_PATH));
  await db().recursiveDelete(db().doc(RAIZ_ESTOQUE_PATH));
  await db().doc(RUN_PATH).delete();
  await db().doc(SLOT_PRECO_PATH).delete();
  await db().recursiveDelete(db().collection('integracao').doc(CONTA));
  for (const chave of chavesDosAvisos()) await db().collection('avisos').doc(chave).delete();
}

describe.skipIf(!EMULATED || !TASKS)('the conta trigger’s tabela arm against the emulators', () => {
  const redeGlobal: string[] = [];

  beforeAll(() => {
    db();
  });

  beforeEach(async () => {
    await limpar();
    const anterior = globalThis.fetch;
    vi.stubGlobal('fetch', (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      redeGlobal.push(url);
      return anterior(input, init);
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    const loja = new URL(URL_BASE_LI).hostname;
    const vazadas = redeGlobal.filter((u) => new URL(u).hostname === loja);
    redeGlobal.length = 0;
    expect(vazadas).toEqual([]);
    await limpar();
  });

  afterAll(async () => {
    await limpar();
  });

  it(
    'DISPATCHED: re-pointing a conta’s normal tabela (an UPDATE) runs ONE full reconcile to its end, named by that write',
    { timeout: 180_000 },
    async () => {
      expect(process.env[CHAMADAS_ENV_LI]).not.toBe('on');
      const conta = db().collection('integracao').doc(CONTA);
      // A CREATE: neither enqueue arm fires on one (the nightly bootstraps a new conta).
      await conta.create({
        tipo: INTEGRACAO_TIPO.lojaIntegrada,
        nome: 'Loja tabela CI',
        ativo: true,
        depositoOuterRef: `documents/depositos/${DEP}`,
        tabelaNormalOuterRef: `documents/listaDePrecos/${TAB_1}`,
      });
      const escrita = await conta.update({
        tabelaNormalOuterRef: `documents/listaDePrecos/${TAB_2}`,
      });

      const run = await aguardarDoc(
        RUN_PATH,
        (d) =>
          typeof d?.execucaoId === 'string' &&
          d.execucaoId.startsWith('estoque-reconcile-tabela-') &&
          d.fase === FASE_RECONCILE_ESTOQUE_LI.fim &&
          d.emExecucaoAteMs === 0,
      );
      // Named by THIS write: the after side's commit time, in µs.
      expect(run?.execucaoId).toBe(idExecucaoDaTabelaLi(relogioDoDocumentoUs(escrita.writeTime)));
      expect(run?.contas, 'outra conta com depósito ficou no emulador').toEqual([CONTA]);
      // The run carried the price arm (the PRICE valve alone fired it), and its release met the
      // tabelas it fixed: no re-run asked, nothing left in flight.
      expect(run?.contadores).toMatchObject({ precoNoRun: 1 });
      expect(run?.contadores?.tabelaMudouEmUs).toBeUndefined();
      expect(run?.contadores?.depositoMudouEmUs).toBeUndefined();
      // The price end of THAT run, with the NEW tabelas, folded (no promotional one).
      const raiz = await aguardarDoc(
        RAIZ_PRECO_PATH,
        (d) => d?.ultimoReconcilePreco?.execucaoId === run?.execucaoId,
      );
      expect(raiz?.ultimoReconcilePreco?.tabelas).toEqual({ normal: TAB_2, promocional: null });
    },
  );
});
