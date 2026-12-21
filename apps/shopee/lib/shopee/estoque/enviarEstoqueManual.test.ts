import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import {
  SHOPEE_ERROR_KIND,
  ShopeeConfigError,
  ShopeeError,
  ShopeeRateLimitError,
  ShopeeReauthRequiredError,
  type ShopeeClient,
} from '@delfrance/integrations-shopee';
import { ESTADO_ANUNCIO_SHOPEE } from '@delfrance/schemas';

import { type DocData, FakeDb, asDb, increment } from '../testing/fakeDb';
import { proximaViradaDaCotaMs } from '../anuncios/pausarAnuncio';
import {
  ENVIO_MANUAL_MAX_TENTATIVAS,
  ENVIO_MANUAL_RETRY_DELAY_MS,
  STOCK_SEND_MAX_ATTEMPTS,
  ratePauseMin,
} from './constantesEstoque';
import {
  OUTCOME_ENVIO_ESTOQUE,
  type EnvioEstoqueDeps,
  type ResultadoEnvioEstoqueShopee,
} from './enviarEstoque';
import {
  CHAVES_DA_LISTAGEM,
  CHAVES_DO_ENVELOPE,
  CHAVES_DO_MODELO,
  CHAVES_DO_RESUMO,
  CHAVES_SEM_ENVIO,
  MENSAGEM_ENVIO_LIMPO,
  concorrenciaEnvioManual,
  enviarEstoqueManualShopee,
  paraOutcomeDeEnvio,
  type DepsEnvioManual,
  type EnvioEstoqueListing,
} from './enviarEstoqueManual';
import {
  MENSAGEM_POR_MOTIVO,
  MOTIVO_ESTOQUE_SHOPEE,
  RESULTADO_MODELO,
  ShopeeEnvioEstoqueGuardError,
  ehRecusa,
  type LinhaDeModeloEnviada,
} from './errosEstoque';
import type { LinhaDeFamiliaShopee, TarefaDeEstoqueShopee } from './planoEstoque';

/* --------------------------------- fixtures ------------------------------- */

const INT = 'int-1';
const REF_CONTA = `documents/integracao/${INT}`;
const DEPOSITO = 'documents/deposito/dep-1';
const ITEM_ID = 2500139861;
const MODEL_ID = 2000458802;
const AGORA_MS = 1_760_000_000_000;

const CONTA: Readonly<Record<string, unknown>> = { depositoOuterRef: DEPOSITO, nome: 'Loja teste' };

/**
 * The shared double plus the ONE Admin-SDK read it does not model —
 * `Firestore.getAll(...refs, { fieldMask })`, with a real mask — which the
 * anchor resolution (`core/anchors.ts`) makes. Extended HERE (the price suites'
 * rule), never in `testing/fakeDb.ts`.
 */
class FakeDbComLote extends FakeDb {
  override getAll(...args: unknown[]) {
    const ultimo = args[args.length - 1];
    const opcoes =
      typeof ultimo === 'object' && ultimo !== null && 'fieldMask' in ultimo
        ? (ultimo as { fieldMask: string[] })
        : null;
    const refs = (opcoes === null ? args : args.slice(0, -1)) as {
      id: string;
      get: () => Promise<{ exists: boolean; data: () => DocData | undefined }>;
    }[];
    return Promise.all(
      refs.map(async (ref) => {
        const snap = await ref.get();
        const dados = snap.data();
        return {
          id: ref.id,
          exists: snap.exists,
          data: () => {
            if (!snap.exists || dados === undefined || opcoes === null) return dados;
            const saida: DocData = {};
            for (const c of opcoes.fieldMask) if (Object.hasOwn(dados, c)) saida[c] = dados[c];
            return saida;
          },
        };
      }),
    );
  }
}

function membro(produtoId: string, quantidade: number) {
  return {
    produtoId,
    ehKit: false,
    ehKitVirtual: false,
    publicado: true,
    componentesKit: null,
    timestampMs: AGORA_MS,
    estoque: { quantidade, quantidadeReservada: 0 },
    componentEstoques: [],
  };
}

function familia(
  anchorId: string,
  over: { conta?: string; link?: Record<string, unknown> } = {},
): LinhaDeFamiliaShopee {
  return {
    anchorId,
    anchor: membro(anchorId, 7),
    integracoesComProduto: [over.conta ?? INT],
    links: [
      {
        contaProdutoShopeeOuterRef: REF_CONTA,
        linkDocId: `link-${anchorId}`,
        item_id: ITEM_ID,
        item_status: 'NORMAL',
        estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.ativo,
        ...over.link,
      },
    ],
    children: [],
  };
}

function linhaDeModelo(over: Partial<LinhaDeModeloEnviada> = {}): LinhaDeModeloEnviada {
  return {
    modelId: MODEL_ID,
    produtoId: 'prod-1',
    varLinkDocId: null,
    quantidadeSolicitada: 7,
    quantidadeEnviada: 7,
    resultado: RESULTADO_MODELO.enviado,
    motivo: null,
    codigo: null,
    mensagem: MENSAGEM_POR_MOTIVO[MOTIVO_ESTOQUE_SHOPEE.clampadoNaReserva],
    clampado: false,
    piso: null,
    ...over,
  };
}

function resultadoEnviado(over: Partial<ResultadoEnvioEstoqueShopee> = {}) {
  return {
    outcome: OUTCOME_ENVIO_ESTOQUE.enviado,
    motivo: null,
    codigo: null,
    modelos: [linhaDeModelo()],
    quantidadeEnviada: 7,
    chamadasShopee: 1,
    pausadoAte: null,
    ...over,
  } satisfies ResultadoEnvioEstoqueShopee;
}

interface Chamada {
  readonly tarefa: TarefaDeEstoqueShopee;
  readonly retryCount: number | undefined;
  readonly ignoreSyncFlag: boolean | undefined;
}

function montarDeps(
  db: FakeDb,
  rows: readonly LinhaDeFamiliaShopee[],
  enviar: (c: Chamada) => Promise<ResultadoEnvioEstoqueShopee>,
  over: Partial<DepsEnvioManual> = {},
): { deps: DepsEnvioManual; chamadas: Chamada[]; esperas: number[] } {
  const chamadas: Chamada[] = [];
  const esperas: number[] = [];
  void db;
  const deps: DepsEnvioManual = {
    nowMs: AGORA_MS,
    agora: () => AGORA_MS,
    esperar: (ms: number) => {
      esperas.push(ms);
      return Promise.resolve();
    },
    conta: CONTA,
    contaNome: 'Loja teste',
    client: {} as unknown as ShopeeClient,
    increment: (by: number) => ({ __increment: by }),
    buscarFamilias: (_db, args) =>
      Promise.resolve(rows.filter((r) => args.produtoIds.includes(r.anchorId))),
    enviarTarefa: (_db: Firestore, raw: unknown, d: EnvioEstoqueDeps) => {
      const chamada: Chamada = {
        tarefa: raw as TarefaDeEstoqueShopee,
        retryCount: d.retryCount,
        ignoreSyncFlag: d.ignoreSyncFlag,
      };
      chamadas.push(chamada);
      return enviar(chamada);
    },
    ...over,
  };
  return { deps, chamadas, esperas };
}

function semear(db: FakeDb, produtoIds: readonly string[]): void {
  for (const id of produtoIds) db.seed(`produtos/${id}`, { nome: `Camiseta ${id}`, paiId: null });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

/* ------------------------------ the accounting ----------------------------- */

describe('enviarEstoqueManualShopee — a contabilidade', () => {
  it('1 — todo id pedido cai em EXATAMENTE uma lista, numa mistura achado/não-achado/outra-conta', async () => {
    const db = new FakeDbComLote();
    semear(db, ['prod-1', 'prod-2', 'prod-3']);
    const { deps } = montarDeps(
      db,
      [familia('prod-1'), familia('prod-3', { conta: 'int-outra' })],
      () => Promise.resolve(resultadoEnviado()),
    );

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1', 'prod-2', 'prod-3'], reenviarComErro: false },
      deps,
    );

    const cobertos = [
      ...res.listings.map((l) => l.produtoId),
      ...res.produtosSemEnvio.map((p) => p.produtoId),
    ].sort();
    expect(cobertos).toEqual(['prod-1', 'prod-2', 'prod-3']);
    expect(res.produtosSemEnvio.map((p) => [p.produtoId, p.motivo])).toEqual([
      ['prod-2', MOTIVO_ESTOQUE_SHOPEE.produtoNaoEncontrado],
      ['prod-3', MOTIVO_ESTOQUE_SHOPEE.contaForaDoProduto],
    ]);
    expect(res.solicitados).toBe(3);
    expect(res.familias).toBe(2);
  });

  it('2 — PAR: o mesmo id pedido duas vezes é UM produto (a dobra do conjunto)', async () => {
    const db = new FakeDbComLote();
    semear(db, ['prod-1']);
    const { deps, chamadas } = montarDeps(db, [familia('prod-1')], () =>
      Promise.resolve(resultadoEnviado()),
    );

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1', 'prod-1'], reenviarComErro: false },
      deps,
    );

    expect(res.solicitados).toBe(1);
    expect(chamadas).toHaveLength(1);
  });

  it('3 — QUASE-PAR: "prod-1" e "prod-1 " são produtos DISTINTOS, nada é fundido', async () => {
    const db = new FakeDbComLote();
    semear(db, ['prod-1', 'prod-1 ']);
    const { deps } = montarDeps(db, [familia('prod-1')], () => Promise.resolve(resultadoEnviado()));

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1', 'prod-1 '], reenviarComErro: false },
      deps,
    );

    expect(res.solicitados).toBe(2);
    expect(res.produtosSemEnvio.map((p) => p.produtoId)).toEqual(['prod-1 ']);
  });

  it('4 — o depósito é derivado da conta e chega ao leitor por ids', async () => {
    const db = new FakeDbComLote();
    semear(db, ['prod-1']);
    const vistos: string[] = [];
    const { deps } = montarDeps(db, [familia('prod-1')], () => Promise.resolve(resultadoEnviado()));
    const comEspiao: DepsEnvioManual = {
      ...deps,
      buscarFamilias: (_db, args) => {
        vistos.push(args.depositoId);
        return Promise.resolve([familia('prod-1')]);
      },
    };

    await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1'], reenviarComErro: false },
      comEspiao,
    );

    expect(vistos).toEqual(['dep-1']);
  });

  it('5 — uma conta sem depósito recusa com a classe de guarda, antes de qualquer leitura', async () => {
    const db = new FakeDbComLote();
    const { deps, chamadas } = montarDeps(db, [familia('prod-1')], () =>
      Promise.resolve(resultadoEnviado()),
    );

    await expect(
      enviarEstoqueManualShopee(
        asDb(db),
        { integracaoId: INT, produtoIds: ['prod-1'], reenviarComErro: false },
        { ...deps, conta: { depositoOuterRef: '  ' } },
      ),
    ).rejects.toBeInstanceOf(ShopeeEnvioEstoqueGuardError);
    expect(chamadas).toHaveLength(0);
  });

  it('6 — acima do limite de produtos a classe é de CONFIGURAÇÃO (a rota recusa antes)', async () => {
    const db = new FakeDbComLote();
    const ids = Array.from({ length: 51 }, (_v, i) => `prod-${String(i)}`);
    const { deps } = montarDeps(db, [], () => Promise.resolve(resultadoEnviado()));

    await expect(
      enviarEstoqueManualShopee(
        asDb(db),
        { integracaoId: INT, produtoIds: ids, reenviarComErro: false },
        deps,
      ),
    ).rejects.toBeInstanceOf(ShopeeConfigError);
  });
});

/* --------------------------- child → anchor (S1–S4) ------------------------ */

describe('enviarEstoqueManualShopee — um FILHO pedido resolve na âncora (#1529, S1–S4)', () => {
  const ANCORA = 'prod-1';
  const FILHO = 'prod-1-p';

  function semearFamilia(db: FakeDb): void {
    db.seed(`produtos/${ANCORA}`, { nome: 'Camiseta', paiId: null });
    db.seed(`produtos/${FILHO}`, { nome: 'Camiseta P', paiId: ANCORA });
  }

  /** `montarDeps`, recording every id list the by-ids reader is handed. */
  function comLeitor(db: FakeDb, rows: readonly LinhaDeFamiliaShopee[]) {
    const lidos: (readonly string[])[] = [];
    const m = montarDeps(db, rows, () => Promise.resolve(resultadoEnviado()));
    const deps: DepsEnvioManual = {
      ...m.deps,
      buscarFamilias: (_db, args) => {
        lidos.push(args.produtoIds);
        return Promise.resolve(rows.filter((r) => args.produtoIds.includes(r.anchorId)));
      },
    };
    return { deps, chamadas: m.chamadas, lidos };
  }

  it('⚠️ (S1) [filho] ⇒ a família é lida pela ÂNCORA, a linha nomeia a âncora e nada fica sem envio', async () => {
    const db = new FakeDbComLote();
    semearFamilia(db);
    const { deps, chamadas, lidos } = comLeitor(db, [familia(ANCORA)]);

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: [FILHO], reenviarComErro: false },
      deps,
    );

    expect(lidos).toEqual([[ANCORA]]);
    expect(chamadas.map((c) => c.tarefa.produtoId)).toEqual([ANCORA]);
    expect(res.listings.map((l) => [l.produtoId, l.outcome])).toEqual([[ANCORA, 'enviado']]);
    // MUT-1: the anchor nobody requested still carries its OWN name — never null
    // (the web dialog's 'Produto desconhecido') and never the child's.
    expect(res.listings[0]?.produtoNome).toBe('Camiseta');
    expect(res.produtosSemEnvio).toEqual([]);
    expect(res.solicitados).toBe(1);
    expect(res.familias).toBe(1);
  });

  it('⚠️ (S2) [filho, âncora] ⇒ UMA família, UM envio por vínculo — a dedução vem DEPOIS da resolução', async () => {
    const db = new FakeDbComLote();
    semearFamilia(db);
    const { deps, chamadas, lidos } = comLeitor(db, [familia(ANCORA)]);

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: [FILHO, ANCORA], reenviarComErro: false },
      deps,
    );

    expect(lidos).toEqual([[ANCORA]]);
    expect(chamadas).toHaveLength(1);
    expect(res.listings).toHaveLength(1);
    // The row is the ANCHOR's, with the anchor's own name — never the child's.
    expect(res.listings[0]).toMatchObject({ produtoId: ANCORA, produtoNome: 'Camiseta' });
    expect(res.solicitados).toBe(2);
    expect(res.familias).toBe(1);
  });

  it('⚠️ (S3) [filho] cuja âncora não tem anúncio nesta conta ⇒ produtosSemEnvio nomeia o FILHO, com o motivo do planejador', async () => {
    const db = new FakeDbComLote();
    semearFamilia(db);
    const { deps, chamadas } = comLeitor(db, [familia(ANCORA, { conta: 'int-outra' })]);

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: [FILHO], reenviarComErro: false },
      deps,
    );

    expect(chamadas).toHaveLength(0);
    expect(res.listings).toEqual([]);
    expect(res.produtosSemEnvio).toEqual([
      {
        produtoId: FILHO,
        produtoNome: 'Camiseta P',
        motivo: MOTIVO_ESTOQUE_SHOPEE.contaForaDoProduto,
        mensagem: MENSAGEM_POR_MOTIVO[MOTIVO_ESTOQUE_SHOPEE.contaForaDoProduto],
      },
    ]);
  });

  it('(S3) o veredito da família vale para CADA id pedido que resolveu nela, na ordem do pedido', async () => {
    const db = new FakeDbComLote();
    semearFamilia(db);
    db.seed('produtos/prod-2', { nome: 'Outra', paiId: null });
    const { deps } = comLeitor(db, [
      familia(ANCORA, { conta: 'int-outra' }),
      familia('prod-2', { conta: 'int-outra' }),
    ]);

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: [ANCORA, 'prod-2', FILHO], reenviarComErro: false },
      deps,
    );

    expect(res.produtosSemEnvio.map((p) => p.produtoId)).toEqual([ANCORA, 'prod-2', FILHO]);
  });

  it('⚠️ (S4) um filho cujo paiId nomeia um documento AUSENTE ⇒ produto-nao-encontrado para o FILHO, nunca um sumiço', async () => {
    const db = new FakeDbComLote();
    db.seed(`produtos/${FILHO}`, { nome: 'Camiseta P', paiId: 'prod-pai-apagado' });
    const { deps, chamadas, lidos } = comLeitor(db, []);

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: [FILHO], reenviarComErro: false },
      deps,
    );

    expect(lidos).toEqual([['prod-pai-apagado']]);
    expect(chamadas).toHaveLength(0);
    expect(res.produtosSemEnvio).toEqual([
      {
        produtoId: FILHO,
        produtoNome: 'Camiseta P',
        motivo: MOTIVO_ESTOQUE_SHOPEE.produtoNaoEncontrado,
        mensagem: MENSAGEM_POR_MOTIVO[MOTIVO_ESTOQUE_SHOPEE.produtoNaoEncontrado],
      },
    ]);
  });

  it('uma seleção só de ids AUSENTES não chama o leitor por ids (ele recusa uma lista vazia)', async () => {
    const db = new FakeDbComLote();
    const { deps, lidos } = comLeitor(db, []);

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-fantasma'], reenviarComErro: false },
      deps,
    );

    expect(lidos).toEqual([]);
    expect(res.produtosSemEnvio.map((p) => [p.produtoId, p.motivo])).toEqual([
      ['prod-fantasma', MOTIVO_ESTOQUE_SHOPEE.produtoNaoEncontrado],
    ]);
  });
});

/* -------------------------------- the ladder ------------------------------- */

describe('enviarEstoqueManualShopee — a escada', () => {
  it('7 — a ÚLTIMA tentativa mapeia no teto da fila menos um e as anteriores em 0', async () => {
    const db = new FakeDbComLote();
    semear(db, ['prod-1']);
    let n = 0;
    const { deps, chamadas, esperas } = montarDeps(db, [familia('prod-1')], () => {
      n += 1;
      if (n === 1) return Promise.reject(new ShopeeError('falha transitória'));
      return Promise.resolve(resultadoEnviado());
    });

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1'], reenviarComErro: false },
      deps,
    );

    expect(chamadas.map((c) => c.retryCount)).toEqual([0, STOCK_SEND_MAX_ATTEMPTS - 1]);
    expect(esperas).toEqual([ENVIO_MANUAL_RETRY_DELAY_MS]);
    expect(res.listings[0]?.outcome).toBe('enviado');
  });

  it('8 — nunca passa de ENVIO_MANUAL_MAX_TENTATIVAS, e o erro do canal vira uma FALHA', async () => {
    const db = new FakeDbComLote();
    semear(db, ['prod-1']);
    const { deps, chamadas } = montarDeps(db, [familia('prod-1')], () =>
      Promise.reject(new ShopeeError('recusa persistente')),
    );

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1'], reenviarComErro: false },
      deps,
    );

    expect(chamadas).toHaveLength(ENVIO_MANUAL_MAX_TENTATIVAS);
    expect(res.listings[0]?.outcome).toBe('falha');
    expect(res.listings[0]?.motivo).toBe(MOTIVO_ESTOQUE_SHOPEE.recusaDesconhecida);
  });

  it('9 — o envio manual IGNORA a válvula de sincronização', async () => {
    const db = new FakeDbComLote();
    semear(db, ['prod-1']);
    const { deps, chamadas } = montarDeps(db, [familia('prod-1')], () =>
      Promise.resolve(resultadoEnviado()),
    );

    await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1'], reenviarComErro: false },
      deps,
    );

    expect(chamadas[0]?.ignoreSyncFlag).toBe(true);
  });

  it('10 — um erro de CONFIGURAÇÃO não é contido: sobe para a rota responder 500', async () => {
    const db = new FakeDbComLote();
    semear(db, ['prod-1']);
    const { deps } = montarDeps(db, [familia('prod-1')], () =>
      Promise.reject(new ShopeeConfigError('corpo malformado que NÓS montamos')),
    );

    await expect(
      enviarEstoqueManualShopee(
        asDb(db),
        { integracaoId: INT, produtoIds: ['prod-1'], reenviarComErro: false },
        deps,
      ),
    ).rejects.toBeInstanceOf(ShopeeConfigError);
  });

  it('11 — um reauth que ESCAPA do remetente interrompe a corrida inteira', async () => {
    // ⚠️ O título nomeia a metade que este teste realmente cobre. O remetente
    // CONTÉM um token morto do `update_stock` (ele grava `lastError` na conta e
    // devolve `erro-registrado`/`reauth`), então o único reauth que chega aqui
    // é um que escapou de dentro dele — hoje o da leitura de promoção do braço
    // A, que relança de propósito. O par está no teste 11b.
    // Largura 1: com duas esteiras a segunda linha já passou da guarda antes da
    // primeira lançar, e o que se mede aqui é a guarda, não o escalonamento.
    vi.stubEnv('SHOPEE_STOCK_MANUAL_CONCURRENCY', '1');
    const db = new FakeDbComLote();
    semear(db, ['prod-1', 'prod-2', 'prod-3']);
    const { deps, chamadas } = montarDeps(
      db,
      [familia('prod-1'), familia('prod-2'), familia('prod-3')],
      () =>
        Promise.reject(
          new ShopeeReauthRequiredError('reconecte', {
            code: 'error_auth',
            kind: SHOPEE_ERROR_KIND.reauth,
            httpStatus: 200,
            path: '/api/v2/product/get_item_promotion',
          }),
        ),
    );

    await expect(
      enviarEstoqueManualShopee(
        asDb(db),
        { integracaoId: INT, produtoIds: ['prod-1', 'prod-2', 'prod-3'], reenviarComErro: false },
        deps,
      ),
    ).rejects.toBeInstanceOf(ShopeeReauthRequiredError);
    // ⚠️ "Interrompe" é uma afirmação sobre o que NÃO rodou depois. O pool
    // espera seus trabalhadores antes de propagar, e o aborto é armado ANTES do
    // relance — sem isso as linhas restantes continuariam chamando
    // `update_stock` e gravando vínculos DEPOIS da rota já ter respondido o
    // erro, em envios que envelope nenhum relata.
    // Só a primeira linha foi tentada — duas vezes, pela escada curta do
    // empurrão manual, e nunca prod-2 ou prod-3.
    expect(new Set(chamadas.map((c) => c.tarefa.produtoId))).toEqual(new Set(['prod-1']));
  });

  it('11c — ⚠️ o aborto alcança as ESTEIRAS IRMÃS, não só a linha seguinte', async () => {
    // O que a largura 1 não consegue mostrar. Com duas esteiras sobre o MESMO
    // cursor, `Promise.all` entrega a rejeição na primeira e deixa a outra
    // seguir puxando itens: ela continuaria chamando `update_stock` e gravando
    // vínculos DEPOIS de a rota ter respondido o erro, em envios que envelope
    // nenhum relata — porque, numa rejeição, `montarResposta` nunca roda.
    // A correção é dupla: `abortado` ANTES do relance (as iterações seguintes
    // curto-circuitam) e `allSettled` (o pool espera as esteiras antes de
    // propagar), de modo que o teste pode afirmar o que NÃO rodou.
    vi.stubEnv('SHOPEE_STOCK_MANUAL_CONCURRENCY', '2');
    const db = new FakeDbComLote();
    const ids = ['prod-1', 'prod-2', 'prod-3', 'prod-4', 'prod-5', 'prod-6'];
    semear(db, ids);
    const { deps, chamadas } = montarDeps(
      db,
      ids.map((id) => familia(id)),
      // O envio que DÁ certo é lento de propósito: ele deixa a esteira irmã
      // estacionada no instante em que a primeira lança, que é exatamente a
      // janela em que a corrida órfã acontece.
      (c) =>
        c.tarefa.produtoId === 'prod-1'
          ? Promise.reject(
              new ShopeeReauthRequiredError('reconecte', {
                code: 'error_auth',
                kind: SHOPEE_ERROR_KIND.reauth,
                httpStatus: 200,
                path: '/api/v2/product/get_item_promotion',
              }),
            )
          : new Promise((resolve) => setTimeout(() => resolve(resultadoEnviado()), 5)),
    );

    await expect(
      enviarEstoqueManualShopee(
        asDb(db),
        { integracaoId: INT, produtoIds: ids, reenviarComErro: false },
        deps,
      ),
    ).rejects.toBeInstanceOf(ShopeeReauthRequiredError);

    // A propriedade: depois que a corrida RESPONDEU, nada mais é tentado.
    const noMomentoDaRejeicao = chamadas.length;
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(chamadas).toHaveLength(noMomentoDaRejeicao);
    expect(new Set(chamadas.map((c) => c.tarefa.produtoId))).toEqual(new Set(['prod-1', 'prod-2']));
  });

  it('11b — ⚠️ PAR: um token morto que o remetente CONTÉM vira linha e não para nada', async () => {
    // A outra metade. `processShopeeStockSendTask` narra o reauth do próprio
    // `update_stock`, grava o erro na conta e devolve SUCESSO à fila — de modo
    // que, no empurrão manual, ele é uma linha `falha`/`reauth` e as demais
    // continuam. Sem este par, o teste 11 lê como "todo reauth para a corrida",
    // que é falso na superfície que mais importa.
    const db = new FakeDbComLote();
    semear(db, ['prod-1', 'prod-2']);
    const { deps, chamadas } = montarDeps(db, [familia('prod-1'), familia('prod-2')], () =>
      Promise.resolve(
        resultadoEnviado({
          outcome: OUTCOME_ENVIO_ESTOQUE.erroRegistrado,
          motivo: MOTIVO_ESTOQUE_SHOPEE.reauth,
          codigo: 'error_auth',
          modelos: [],
          quantidadeEnviada: 0,
        }),
      ),
    );

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1', 'prod-2'], reenviarComErro: false },
      deps,
    );

    expect(chamadas).toHaveLength(2);
    expect(res.listings.map((l) => [l.outcome, l.motivo])).toEqual([
      ['falha', MOTIVO_ESTOQUE_SHOPEE.reauth],
      ['falha', MOTIVO_ESTOQUE_SHOPEE.reauth],
    ]);
    expect(res.pausadoAte).toBeNull();
  });
});

/* ------------------------------- the deadline ------------------------------ */

describe('enviarEstoqueManualShopee — o prazo', () => {
  it('12 — o prazo corre no relógio DECORRIDO injetado', async () => {
    const db = new FakeDbComLote();
    semear(db, ['prod-1']);
    let leituras = 0;
    const { deps, chamadas } = montarDeps(db, [familia('prod-1')], () =>
      Promise.resolve(resultadoEnviado()),
    );
    const comRelogio: DepsEnvioManual = {
      ...deps,
      agora: () => {
        leituras += 1;
        // A primeira leitura é o início; a segunda já passou do orçamento.
        return leituras === 1 ? 0 : 120_001;
      },
    };

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1'], reenviarComErro: false },
      comRelogio,
    );

    expect(chamadas).toHaveLength(0);
    expect(res.listings[0]?.outcome).toBe('nao-tentado');
    expect(res.listings[0]?.motivo).toBe(MOTIVO_ESTOQUE_SHOPEE.tempoEsgotado);
  });

  it('13 — QUASE-MISS: um nowMs injetado NO PASSADO não estoura o prazo', async () => {
    const db = new FakeDbComLote();
    semear(db, ['prod-1']);
    const { deps, chamadas } = montarDeps(db, [familia('prod-1')], () =>
      Promise.resolve(resultadoEnviado()),
    );
    // `nowMs` muito antigo, relógio decorrido vivo e constante: se o prazo
    // fosse medido como `nowMs + orçamento` a corrida inteira sairia vazia.
    const comRelogio: DepsEnvioManual = { ...deps, nowMs: 1, agora: () => AGORA_MS };

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1'], reenviarComErro: false },
      comRelogio,
    );

    expect(chamadas).toHaveLength(1);
    expect(res.listings[0]?.outcome).toBe('enviado');
  });
});

/* ------------------------------ the concurrency ---------------------------- */

describe('concorrenciaEnvioManual', () => {
  it('14 — é LIMITADA pela concorrência da fila, nunca apenas default dela', () => {
    vi.stubEnv('SHOPEE_STOCK_MANUAL_CONCURRENCY', '25');
    vi.stubEnv('SHOPEE_STOCK_CONCURRENT_DISPATCHES', '3');
    expect(concorrenciaEnvioManual()).toBe(3);
  });

  it('15 — nunca 0: um valor zerado ou negativo daria deadlock no pool', () => {
    vi.stubEnv('SHOPEE_STOCK_MANUAL_CONCURRENCY', '0');
    vi.stubEnv('SHOPEE_STOCK_CONCURRENT_DISPATCHES', '0');
    expect(concorrenciaEnvioManual()).toBe(1);
  });

  it('16 — abaixo do teto o valor pedido vale', () => {
    vi.stubEnv('SHOPEE_STOCK_MANUAL_CONCURRENCY', '1');
    vi.stubEnv('SHOPEE_STOCK_CONCURRENT_DISPATCHES', '4');
    expect(concorrenciaEnvioManual()).toBe(1);
  });
});

/* -------------------------------- the abort -------------------------------- */

describe('enviarEstoqueManualShopee — os limites de taxa', () => {
  it('17 — uma RAJADA aborta o resto como nao-tentado/conta-pausada e carimba pausadoAte', async () => {
    const db = new FakeDbComLote();
    semear(db, ['prod-1', 'prod-2']);
    db.seed(`estoqueShopeeSync/${INT}`, { pausadoAte: AGORA_MS + 300_000 });
    const { deps, chamadas } = montarDeps(db, [familia('prod-1'), familia('prod-2')], () =>
      Promise.reject(
        new ShopeeRateLimitError('limite', {
          code: 'error_rate_limit',
          kind: SHOPEE_ERROR_KIND.burst,
          httpStatus: 429,
          path: '/api/v2/product/update_stock',
          retryAfterSeconds: 60,
        }),
      ),
    );

    // ⚠️ Largura 1 DE VERDADE: sem o stub, `concorrenciaEnvioManual()` responde
    // 2 (os padrões da regra C-w), as duas linhas correm concorrentes e o teste
    // passa porque AMBAS caem na mesma rajada — nunca porque a segunda viu o
    // aborto da primeira, que é o mecanismo que o título nomeia.
    vi.stubEnv('SHOPEE_STOCK_MANUAL_CONCURRENCY', '1');

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1', 'prod-2'], reenviarComErro: false },
      { ...deps },
    );

    expect(res.pausadoAte).toBe(new Date(AGORA_MS + 300_000).toISOString());
    // O mecanismo, e não só o resultado: a segunda linha nunca foi tentada.
    expect(chamadas).toHaveLength(1);
    for (const l of res.listings) {
      expect(l.outcome).toBe('nao-tentado');
      expect(l.motivo).toBe(MOTIVO_ESTOQUE_SHOPEE.contaPausada);
    }
  });

  /**
   * O braço que o teste 17 não alcança. Lá o documento de estado já traz uma
   * pausa armada e a releitura responde; aqui a rajada ESCAPA do remetente
   * antes de a pausa ser armada, o documento está VAZIO e a janela é DERIVADA.
   *
   * ⚠️ O relógio decorrido é de propósito NÃO-epoch (0, 1, 2…) e o `nowMs` é
   * fixo. `pausadoAte` é um instante que o envelope renderiza em ISO, então só
   * pode partir do instante LÓGICO: somado ao relógio decorrido, o mesmo
   * `Retry-After` vira um carimbo de 1970. Com um relógio decorrido que também
   * fosse epoch, a troca passaria despercebida — por isso ele não é.
   */
  function rajadaQueEscapa(retryAfterSeconds?: number) {
    const db = new FakeDbComLote();
    semear(db, ['prod-1', 'prod-2']);
    let decorrido = 0;
    const montado = montarDeps(
      db,
      [familia('prod-1'), familia('prod-2')],
      () =>
        Promise.reject(
          new ShopeeRateLimitError('limite', {
            code: 'error_rate_limit',
            kind: SHOPEE_ERROR_KIND.burst,
            httpStatus: 429,
            path: '/api/v2/product/update_stock',
            ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
          }),
        ),
      {
        agora: () => {
          const lido = decorrido;
          decorrido += 1;
          return lido;
        },
      },
    );
    return { db, ...montado };
  }

  it('17b — ⚠️ PAR: uma rajada que escapa ANTES de armar a pausa carimba nowMs + Retry-After, nunca o relógio decorrido', async () => {
    // Largura 1, para que a segunda linha veja o aborto da primeira.
    vi.stubEnv('SHOPEE_STOCK_MANUAL_CONCURRENCY', '1');
    const { db, deps, chamadas } = rajadaQueEscapa(60);

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1', 'prod-2'], reenviarComErro: false },
      deps,
    );

    // A premissa do braço: não havia pausa armada para a releitura devolver.
    expect(db.store[`estoqueShopeeSync/${INT}`]).toBeUndefined();
    expect(res.pausadoAte).toBe(new Date(AGORA_MS + 60 * 1_000).toISOString());
    expect(chamadas).toHaveLength(1);
    expect(res.listings.map((l) => [l.produtoId, l.outcome, l.motivo])).toEqual([
      ['prod-1', 'nao-tentado', MOTIVO_ESTOQUE_SHOPEE.contaPausada],
      ['prod-2', 'nao-tentado', MOTIVO_ESTOQUE_SHOPEE.contaPausada],
    ]);
  });

  it('17c — QUASE-PAR: sem Retry-After a mesma rajada carimba nowMs + ratePauseMin() minutos, não os 60 s do par', async () => {
    vi.stubEnv('SHOPEE_STOCK_MANUAL_CONCURRENCY', '1');
    // 7, e não o padrão 5: prova que o botão configurado é lido, não um número fixo.
    vi.stubEnv('SHOPEE_STOCK_RATE_PAUSE_MIN', '7');
    expect(ratePauseMin()).toBe(7);
    const { db, deps, chamadas } = rajadaQueEscapa();

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1', 'prod-2'], reenviarComErro: false },
      deps,
    );

    expect(db.store[`estoqueShopeeSync/${INT}`]).toBeUndefined();
    expect(res.pausadoAte).toBe(new Date(AGORA_MS + 7 * 60 * 1_000).toISOString());
    expect(res.pausadoAte).not.toBe(new Date(AGORA_MS + 60 * 1_000).toISOString());
    expect(chamadas).toHaveLength(1);
    expect(res.listings.map((l) => [l.produtoId, l.outcome, l.motivo])).toEqual([
      ['prod-1', 'nao-tentado', MOTIVO_ESTOQUE_SHOPEE.contaPausada],
      ['prod-2', 'nao-tentado', MOTIVO_ESTOQUE_SHOPEE.contaPausada],
    ]);
  });

  it('18 — a COTA DIÁRIA usa a virada importada, não o cabeçalho', async () => {
    const db = new FakeDbComLote();
    semear(db, ['prod-1']);
    const { deps } = montarDeps(db, [familia('prod-1')], () =>
      Promise.reject(
        new ShopeeRateLimitError('cota', {
          code: 'error_quota',
          kind: SHOPEE_ERROR_KIND.daily,
          httpStatus: 429,
          path: '/api/v2/product/update_stock',
          retryAfterSeconds: 5,
        }),
      ),
    );

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1'], reenviarComErro: false },
      deps,
    );

    expect(res.pausadoAte).not.toBeNull();
    // Muito além dos 5 s do cabeçalho: é a virada diária.
    expect(new Date(res.pausadoAte ?? '').getTime() - AGORA_MS).toBeGreaterThan(5 * 60 * 1000);
  });

  it('18b — ⚠️ o remetente REAL CONTÉM a cota diária, e o envelope ainda carimba pausadoAte', async () => {
    // O teste 18 injeta um remetente que REJEITA — um caminho que a produção
    // nunca toma. O remetente real trata a cota diária internamente: ele arma a
    // pausa e DEVOLVE `descartado` + `cota-diaria` + a virada, sem lançar nada.
    // Então o degrau `ShopeeRateLimitError` daqui jamais a vê, e casar um único
    // slug (`conta-pausada`) respondia 200 com `pausadoAte: null` enquanto o
    // documento de estado que esta mesma chamada acabara de escrever dizia que
    // a conta está bloqueada até a virada da cota.
    const db = new FakeDbComLote();
    semear(db, ['prod-1']);
    db.seed(`estoqueShopeeSync/${INT}`, { pausadoAte: null, pauseCount: 0 });
    const cliente = {
      updateStock: () =>
        Promise.reject(
          new ShopeeRateLimitError('cota', {
            code: 'error_daily_quota',
            kind: SHOPEE_ERROR_KIND.daily,
            httpStatus: 429,
            path: '/api/v2/product/update_stock',
            retryAfterSeconds: 30,
          }),
        ),
    } as unknown as ShopeeClient;
    const { deps } = montarDeps(db, [familia('prod-1')], () => Promise.resolve(resultadoEnviado()));

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1'], reenviarComErro: false },
      // ⚠️ SEM `enviarTarefa`: é o `processShopeeStockSendTask` de verdade.
      { ...deps, enviarTarefa: undefined, client: cliente, increment },
    );

    expect(res.listings[0]?.outcome).toBe('nao-tentado');
    expect(res.listings[0]?.motivo).toBe(MOTIVO_ESTOQUE_SHOPEE.cotaDiaria);
    // O carimbo que faltava — e o documento de estado concorda com ele.
    expect(res.pausadoAte).toBe(new Date(proximaViradaDaCotaMs(AGORA_MS)).toISOString());
    const estado = db.store[`estoqueShopeeSync/${INT}`]?.data as Record<string, unknown>;
    expect(estado.pausadoAte).toBe(proximaViradaDaCotaMs(AGORA_MS));
  });

  it('18c — ⚠️ e ela ABORTA o resto: a segunda linha não é nem tentada', async () => {
    // O mesmo veredito do remetente, agora com a costura injetada para poder
    // CONTAR as tentativas. Largura 1 para que a segunda linha veja o aborto.
    vi.stubEnv('SHOPEE_STOCK_MANUAL_CONCURRENCY', '1');
    const db = new FakeDbComLote();
    semear(db, ['prod-1', 'prod-2']);
    const { deps, chamadas } = montarDeps(db, [familia('prod-1'), familia('prod-2')], () =>
      Promise.resolve(
        resultadoEnviado({
          outcome: OUTCOME_ENVIO_ESTOQUE.descartado,
          motivo: MOTIVO_ESTOQUE_SHOPEE.cotaDiaria,
          codigo: 'error_daily_quota',
          modelos: [],
          quantidadeEnviada: 0,
          pausadoAte: proximaViradaDaCotaMs(AGORA_MS),
        }),
      ),
    );

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1', 'prod-2'], reenviarComErro: false },
      deps,
    );

    expect(chamadas).toHaveLength(1);
    expect(res.pausadoAte).toBe(new Date(proximaViradaDaCotaMs(AGORA_MS)).toISOString());
    expect(res.listings[1]?.motivo).toBe(MOTIVO_ESTOQUE_SHOPEE.contaPausada);
  });

  it('19b — ⚠️ M-112: o agendador do empurrão recusa com a classe que o remetente ESTREITA', async () => {
    // A costura do enfileiramento, atravessada de verdade: o degrau de pausa do
    // remetente real chama `scheduler.enqueue`, e `agendadorQueRecusa` precisa
    // rejeitar com `ShopeeStockTasksDisabledError` — a ÚNICA classe que
    // `reenfileirarComAtraso` estreita. Com a classe compartilhada
    // (`ShopeeTasksDisabledError`) o erro atravessa tudo sem classificação: nem
    // uma é `ShopeeError`, então ele sairia pelo `throw err` do pool e a corrida
    // inteira REJEITARIA em vez de devolver a linha.
    const db = new FakeDbComLote();
    semear(db, ['prod-1']);
    db.seed(`estoqueShopeeSync/${INT}`, { pausadoAte: AGORA_MS + 600_000, pauseCount: 1 });
    const { deps } = montarDeps(db, [familia('prod-1')], () => Promise.resolve(resultadoEnviado()));

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1'], reenviarComErro: false },
      { ...deps, enviarTarefa: undefined, increment },
    );

    expect(res.listings[0]?.outcome).toBe('nao-tentado');
    expect(res.listings[0]?.motivo).toBe(MOTIVO_ESTOQUE_SHOPEE.contaPausada);
    expect(res.pausadoAte).toBe(new Date(AGORA_MS + 600_000).toISOString());
  });

  it('19 — a válvula de filas fechada vira nao-tentado/conta-pausada e aborta', async () => {
    const db = new FakeDbComLote();
    semear(db, ['prod-1']);
    const { deps } = montarDeps(db, [familia('prod-1')], () =>
      Promise.resolve(
        resultadoEnviado({
          outcome: OUTCOME_ENVIO_ESTOQUE.descartado,
          motivo: MOTIVO_ESTOQUE_SHOPEE.tasksDesabilitadas,
          modelos: [],
          quantidadeEnviada: 0,
          pausadoAte: AGORA_MS + 60_000,
        }),
      ),
    );

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1'], reenviarComErro: false },
      deps,
    );

    expect(res.listings[0]?.outcome).toBe('nao-tentado');
    expect(res.listings[0]?.motivo).toBe(MOTIVO_ESTOQUE_SHOPEE.contaPausada);
    expect(res.pausadoAte).toBe(new Date(AGORA_MS + 60_000).toISOString());
  });
});

/* ------------------------------ the skip bypass ---------------------------- */

describe('enviarEstoqueManualShopee — reenviarComErro', () => {
  const linkRecusado = {
    estoqueRecusaEm: AGORA_MS - 1_000,
    estoqueRecusaEstado: ESTADO_ANUNCIO_SHOPEE.ativo,
    estoqueRecusaItemStatus: 'NORMAL',
  };

  it('20 — desligado, a impressão digital da recusa anterior PULA o anúncio', async () => {
    const db = new FakeDbComLote();
    semear(db, ['prod-1']);
    const { deps, chamadas } = montarDeps(db, [familia('prod-1', { link: linkRecusado })], () =>
      Promise.resolve(resultadoEnviado()),
    );

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1'], reenviarComErro: false },
      deps,
    );

    expect(chamadas).toHaveLength(0);
    expect(res.listings[0]?.motivo).toBe(MOTIVO_ESTOQUE_SHOPEE.recusaAnterior);
  });

  it('21 — ligado, o mesmo anúncio É enviado (a opção chega ao planejador)', async () => {
    const db = new FakeDbComLote();
    semear(db, ['prod-1']);
    const { deps, chamadas } = montarDeps(db, [familia('prod-1', { link: linkRecusado })], () =>
      Promise.resolve(resultadoEnviado()),
    );

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1'], reenviarComErro: true },
      deps,
    );

    expect(chamadas).toHaveLength(1);
    expect(res.listings[0]?.outcome).toBe('enviado');
  });

  it('22 — mesmo ligado, um anúncio REMOVIDO continua recusando', async () => {
    const db = new FakeDbComLote();
    semear(db, ['prod-1']);
    const { deps, chamadas } = montarDeps(
      db,
      [familia('prod-1', { link: { estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.removido } })],
      () => Promise.resolve(resultadoEnviado()),
    );

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1'], reenviarComErro: true },
      deps,
    );

    expect(chamadas).toHaveLength(0);
    expect(res.listings[0]?.motivo).toBe(MOTIVO_ESTOQUE_SHOPEE.anuncioRemovido);
  });
});

/* ------------------------------- the outcomes ------------------------------ */

describe('paraOutcomeDeEnvio', () => {
  it('23 — a tabela inteira', () => {
    const base = resultadoEnviado({ modelos: [] });
    expect(paraOutcomeDeEnvio(base)).toEqual({ outcome: 'enviado', motivo: null });
    expect(paraOutcomeDeEnvio({ ...base, outcome: OUTCOME_ENVIO_ESTOQUE.enviadoParcial })).toEqual({
      outcome: 'falha',
      motivo: MOTIVO_ESTOQUE_SHOPEE.envioParcial,
    });
    expect(
      paraOutcomeDeEnvio({
        ...base,
        outcome: OUTCOME_ENVIO_ESTOQUE.pulado,
        motivo: MOTIVO_ESTOQUE_SHOPEE.syncDesabilitado,
      }),
    ).toEqual({ outcome: 'pulado', motivo: MOTIVO_ESTOQUE_SHOPEE.syncDesabilitado });
    expect(
      paraOutcomeDeEnvio({
        ...base,
        outcome: OUTCOME_ENVIO_ESTOQUE.erroRegistrado,
        motivo: MOTIVO_ESTOQUE_SHOPEE.reauth,
      }),
    ).toEqual({ outcome: 'falha', motivo: MOTIVO_ESTOQUE_SHOPEE.reauth });
    expect(
      paraOutcomeDeEnvio({
        ...base,
        outcome: OUTCOME_ENVIO_ESTOQUE.descartado,
        motivo: MOTIVO_ESTOQUE_SHOPEE.tasksDesabilitadas,
      }),
    ).toEqual({ outcome: 'nao-tentado', motivo: MOTIVO_ESTOQUE_SHOPEE.contaPausada });
    expect(
      paraOutcomeDeEnvio({
        ...base,
        outcome: OUTCOME_ENVIO_ESTOQUE.descartado,
        motivo: MOTIVO_ESTOQUE_SHOPEE.cotaDiaria,
      }),
    ).toEqual({ outcome: 'nao-tentado', motivo: MOTIVO_ESTOQUE_SHOPEE.cotaDiaria });
    expect(
      paraOutcomeDeEnvio({ ...base, outcome: OUTCOME_ENVIO_ESTOQUE.pausadoReenfileirado }),
    ).toEqual({ outcome: 'nao-tentado', motivo: MOTIVO_ESTOQUE_SHOPEE.contaPausada });
  });

  it('24 — PAR: um envio CLAMPADO continua sendo `enviado` e o motivo NÃO é recusa', () => {
    const r = paraOutcomeDeEnvio(
      resultadoEnviado({ motivo: MOTIVO_ESTOQUE_SHOPEE.clampadoNaReserva, modelos: [] }),
    );
    expect(r.outcome).toBe('enviado');
    expect(r.motivo).not.toBeNull();
    expect(ehRecusa(r.motivo ?? MOTIVO_ESTOQUE_SHOPEE.semLink)).toBe(false);
  });

  it('25 — QUASE-PAR: um envio PARCIAL é recusa e vira falha', () => {
    const r = paraOutcomeDeEnvio(
      resultadoEnviado({ outcome: OUTCOME_ENVIO_ESTOQUE.enviadoParcial, modelos: [] }),
    );
    expect(r.outcome).toBe('falha');
    expect(ehRecusa(r.motivo ?? MOTIVO_ESTOQUE_SHOPEE.clampadoNaReserva)).toBe(true);
  });
});

/* -------------------------------- the shape -------------------------------- */

describe('enviarEstoqueManualShopee — o envelope', () => {
  async function envelopeCompleto() {
    const db = new FakeDbComLote();
    semear(db, ['prod-1', 'prod-2']);
    const { deps } = montarDeps(db, [familia('prod-1')], () =>
      Promise.resolve(
        resultadoEnviado({
          modelos: [
            linhaDeModelo(),
            linhaDeModelo({ modelId: MODEL_ID + 1, clampado: true, piso: 12 }),
            linhaDeModelo({
              modelId: MODEL_ID + 2,
              resultado: RESULTADO_MODELO.recusado,
              quantidadeEnviada: null,
            }),
          ],
        }),
      ),
    );
    return enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1', 'prod-2'], reenviarComErro: false },
      deps,
    );
  }

  it('26 — os CINCO conjuntos de chaves são exatamente as constantes exportadas', async () => {
    const res = await envelopeCompleto();
    expect(Object.keys(res).sort()).toEqual([...CHAVES_DO_ENVELOPE].sort());
    expect(Object.keys(res.resumo).sort()).toEqual([...CHAVES_DO_RESUMO].sort());
    expect(Object.keys(res.listings[0] as EnvioEstoqueListing).sort()).toEqual(
      [...CHAVES_DA_LISTAGEM].sort(),
    );
    expect(Object.keys(res.produtosSemEnvio[0] ?? {}).sort()).toEqual([...CHAVES_SEM_ENVIO].sort());
    // O quinto nível — o das linhas de MODELO, que carregam as palavras da
    // própria Shopee em `codigo`. As quatro listas acima não o enxergam.
    expect(Object.keys(res.listings[0]?.variacoes[0] ?? {}).sort()).toEqual(
      [...CHAVES_DO_MODELO].sort(),
    );
  });

  it('27 — clampados e modelosRecusados vêm das linhas de modelo do remetente', async () => {
    const res = await envelopeCompleto();
    expect(res.listings[0]?.clampados).toBe(1);
    expect(res.listings[0]?.modelosRecusados).toBe(1);
    expect(res.listings[0]?.variacoes).toHaveLength(3);
  });

  it('28 — variacaoProdutoId e rearme são null em TODA linha', async () => {
    const res = await envelopeCompleto();
    for (const l of res.listings) {
      expect(l.variacaoProdutoId).toBeNull();
      expect(l.rearme).toBeNull();
    }
  });

  it('29 — toda mensagem é o texto do mapa (ou a frase do envio limpo), nunca o slug', async () => {
    // ⚠️ prod-4 existe para que ao menos UMA linha chegue aqui com um motivo
    // NÃO nulo vindo do remetente — é a única que atravessa `mensagemDe` com um
    // motivo em mãos. Sem ela as três linhas eram: um envio limpo (motivo
    // nulo), um pulo (a mensagem é do planejador) e um produto não encontrado
    // (uma consulta direta ao mapa), e nenhuma delas enxerga a função.
    const db = new FakeDbComLote();
    semear(db, ['prod-1', 'prod-2', 'prod-3', 'prod-4']);
    const { deps } = montarDeps(
      db,
      [
        familia('prod-1'),
        familia('prod-2', { link: { estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.banido } }),
        familia('prod-4'),
      ],
      (c) =>
        Promise.resolve(
          c.tarefa.produtoId === 'prod-4'
            ? resultadoEnviado({ motivo: MOTIVO_ESTOQUE_SHOPEE.clampadoNaReserva })
            : resultadoEnviado(),
        ),
    );

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      {
        integracaoId: INT,
        produtoIds: ['prod-1', 'prod-2', 'prod-3', 'prod-4'],
        reenviarComErro: false,
      },
      deps,
    );

    const textos = [
      ...res.listings.map((l) => [l.motivo, l.mensagem] as const),
      ...res.produtosSemEnvio.map((p) => [p.motivo, p.mensagem] as const),
    ];
    expect(textos.length).toBeGreaterThan(3);
    // A linha com motivo NÃO nulo existe, e o par (motivo nulo) também.
    expect(textos.some(([m]) => m === MOTIVO_ESTOQUE_SHOPEE.clampadoNaReserva)).toBe(true);
    expect(textos.some(([m]) => m === null)).toBe(true);
    for (const [motivo, mensagem] of textos) {
      expect(mensagem).not.toBe(motivo);
      expect(mensagem).toBe(
        motivo === null
          ? MENSAGEM_ENVIO_LIMPO
          : MENSAGEM_POR_MOTIVO[motivo as keyof typeof MENSAGEM_POR_MOTIVO],
      );
    }
  });

  it('30 — o resumo conta as quatro categorias sobre as linhas', async () => {
    const res = await envelopeCompleto();
    expect(res.resumo).toEqual({ enviados: 1, pulados: 0, falhas: 0, naoTentados: 0 });
    expect(res.listings[0]?.quantidade).toBe(7);
  });

  it('31 — o nome do produto vem do documento, e um produto sem nome lê null', async () => {
    const db = new FakeDbComLote();
    db.seed('produtos/prod-1', { nome: 'Camiseta prod-1', paiId: null });
    db.seed('produtos/prod-2', { nome: '   ', paiId: null });
    const { deps } = montarDeps(db, [familia('prod-1')], () => Promise.resolve(resultadoEnviado()));

    const res = await enviarEstoqueManualShopee(
      asDb(db),
      { integracaoId: INT, produtoIds: ['prod-1', 'prod-2'], reenviarComErro: false },
      deps,
    );

    expect(res.listings[0]?.produtoNome).toBe('Camiseta prod-1');
    expect(res.produtosSemEnvio[0]?.produtoNome).toBeNull();
  });
});
