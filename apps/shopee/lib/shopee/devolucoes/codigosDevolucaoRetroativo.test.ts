import { describe, expect, it } from 'vitest';
import {
  SHOPEE_ERROR_KIND,
  ShopeeApiError,
  ShopeeConfigError,
  type GetReturnListParams,
  type ShopeeClient,
} from '@delfrance/integrations-shopee';

import { FIXTURE_RETURN_LIST_DOC, lerListaDeDevolucoes } from '../fixtures/wireCorpus';
import { makePedidoIdShopee } from '../pedidos/orderIds';
import { FakeDb, asDb } from '../testing/fakeDb';
import {
  executarCodigosDevolucaoShopee,
  janelasDeAtualizacao,
  type OpcoesCodigosShopee,
} from './codigosDevolucaoRetroativo';
import { idIncidenteDevolucaoShopee } from './idsDevolucao';

/* Invented ids only: never a real conta, order, return or tracking code. */
const CONTA = 'int-1';
const ORDER_SN = '260910KJBHUJDM';
const RETURN_SN = '260910ABCDE0001';
const PEDIDO_PATH = `pedidos/${makePedidoIdShopee(CONTA, ORDER_SN)}`;
const INCIDENTE_PATH = `${PEDIDO_PATH}/incidentes/${idIncidenteDevolucaoShopee(RETURN_SN)}`;
const AGORA_MS = Date.UTC(2030, 0, 1);

const envelope = lerListaDeDevolucoes(FIXTURE_RETURN_LIST_DOC);
type Pagina = (typeof envelope)['response'];
type Linha = Pagina['return'][number];

function linha(over: Partial<NonNullable<Linha>> = {}): NonNullable<Linha> {
  const base = envelope.response.return[0];
  if (base == null) throw new Error('a linha da doc deveria ler');
  return {
    ...base,
    return_sn: RETURN_SN,
    order_sn: ORDER_SN,
    tracking_number: 'TESTE1',
    ...over,
  };
}

/** Page `pageNo` of the newest window; every older window is empty. */
function cliente(paginas: readonly (readonly Linha[])[], sempreMais = false) {
  const chamadas: GetReturnListParams[] = [];
  const client: Pick<ShopeeClient, 'getReturnList'> = {
    getReturnList: (p) => {
      chamadas.push(p);
      const nova = p.updateTimeToS === AGORA_MS / 1000;
      return Promise.resolve({
        ...envelope,
        response: {
          ...envelope.response,
          more: nova && (sempreMais || p.pageNo < paginas.length - 1),
          return: nova ? [...(paginas[p.pageNo] ?? [])] : [],
        },
      });
    },
  };
  return { client, chamadas };
}

function semear(codigos?: unknown): FakeDb {
  const db = new FakeDb();
  db.seed(PEDIDO_PATH, { numero: ORDER_SN });
  db.seed(INCIDENTE_PATH, {
    externalId: RETURN_SN,
    relogioProvedorUs: 7,
    ...(codigos === undefined ? {} : { codigosDevolucao: codigos }),
  });
  db.writes.length = 0;
  return db;
}

async function rodar(
  db: FakeDb,
  client: Pick<ShopeeClient, 'getReturnList'>,
  over: Partial<OpcoesCodigosShopee> = {},
) {
  const evidencia: Record<string, unknown>[] = [];
  const resumo = await executarCodigosDevolucaoShopee(asDb(db), {
    apply: true,
    contas: null,
    dias: 15,
    agoraMs: AGORA_MS,
    evidencia: { escrever: (l) => void evidencia.push(l) },
    log: () => undefined,
    listarContas: () => Promise.resolve([{ integracaoId: CONTA, shopId: 987654 }]),
    clientFor: () => Promise.resolve(client),
    ...over,
  });
  return { resumo, evidencia };
}

describe('executarCodigosDevolucaoShopee', () => {
  it('--apply acrescenta os códigos ao incidente que existe, e a segunda rodada não escreve', async () => {
    const db = semear();
    const { client } = cliente([[linha()]]);
    const { resumo } = await rodar(db, client);
    expect(resumo).toMatchObject({ contasComErro: 0, devolucoes: 1, semRastreio: 0 });
    expect(resumo.desfechos.gravado).toBe(1);
    // Nothing else of the incidente moves, not even its clock.
    expect(db.store[INCIDENTE_PATH]?.data).toEqual({
      externalId: RETURN_SN,
      relogioProvedorUs: 7,
      codigosDevolucao: ['TESTE1', RETURN_SN],
    });

    db.writes.length = 0;
    expect((await rodar(db, client)).resumo.desfechos['sem-mudanca']).toBe(1);
    expect(db.writes).toEqual([]);
  });

  it('sem --apply nada é escrito, e o desfecho diz o que seria', async () => {
    const db = semear();
    const { resumo } = await rodar(db, cliente([[linha()]]).client, { apply: false });
    expect(resumo.desfechos['a-gravar']).toBe(1);
    expect(db.writes).toEqual([]);
  });

  it('um código já salvo por uma entrega fica', async () => {
    const db = semear(['OUTRO1']);
    await rodar(db, cliente([[linha()]]).client);
    expect(db.store[INCIDENTE_PATH]?.data.codigosDevolucao).toEqual([
      'OUTRO1',
      'TESTE1',
      RETURN_SN,
    ]);
  });

  it('`-` não é código: salva só o return_sn e conta em semRastreio', async () => {
    const db = semear();
    const { resumo } = await rodar(db, cliente([[linha({ tracking_number: '-' })]]).client);
    expect(resumo.semRastreio).toBe(1);
    expect(db.store[INCIDENTE_PATH]?.data.codigosDevolucao).toEqual([RETURN_SN]);
  });

  it('nunca CRIA: sem pedido e sem incidente são relatados', async () => {
    const db = new FakeDb();
    const { client } = cliente([[linha()]]);
    expect((await rodar(db, client)).resumo.desfechos['sem-pedido']).toBe(1);
    db.seed(PEDIDO_PATH, { numero: ORDER_SN });
    db.writes.length = 0;
    expect((await rodar(db, client)).resumo.desfechos['sem-incidente']).toBe(1);
    expect(db.writes).toEqual([]);
  });

  it('linhas ilegíveis e ids que o importador recusaria só são contadas', async () => {
    const { resumo } = await rodar(
      semear(),
      cliente([[null, linha({ return_sn: 'a/b' }), linha({ order_sn: '-' })]]).client,
    );
    expect(resumo).toMatchObject({ devolucoes: 0, linhasIlegiveis: 3 });
  });

  it('lê todas as páginas, em ordem', async () => {
    const { client, chamadas } = cliente([[linha()], [linha({ return_sn: '260910ABCDE0002' })]]);
    const { resumo } = await rodar(semear(), client);
    expect(resumo.devolucoes).toBe(2);
    // 15 days need a second, minutes-wide window: ours stop short of Shopee's limit.
    expect(chamadas.map((c) => c.pageNo)).toEqual([0, 1, 0]);
  });

  it('uma página repetida com mais por vir para a conta e a acusa — o que leu é salvo', async () => {
    const db = semear();
    const { client, chamadas } = cliente([[linha()], [linha()], [linha()]]);
    const { resumo } = await rodar(db, client);
    expect(chamadas).toHaveLength(2);
    expect(resumo.contasComErro).toBe(1);
    expect(resumo.desfechos.gravado).toBe(1);
  });

  it('uma listagem que não acaba para no teto de páginas', async () => {
    const paginas = Array.from({ length: 30 }, (_, i) => [
      linha({ return_sn: `260910ABCDE${String(i).padStart(4, '0')}` }),
    ]);
    const { client, chamadas } = cliente(paginas, true);
    const { resumo } = await rodar(semear(), client);
    expect(chamadas).toHaveLength(10);
    expect(resumo.contasComErro).toBe(1);
  });

  it('uma recusa da Shopee é da conta, e a próxima roda', async () => {
    const recusa = new ShopeeApiError('recusado', {
      kind: SHOPEE_ERROR_KIND.reauth,
      code: 'error_auth',
      httpStatus: 403,
      path: '/api/v2/returns/get_return_list',
    });
    const { client } = cliente([[]]);
    const { resumo, evidencia } = await rodar(semear(), client, {
      listarContas: () =>
        Promise.resolve([
          { integracaoId: 'int-ruim', shopId: 1 },
          { integracaoId: CONTA, shopId: 2 },
        ]),
      clientFor: (_db, id) => (id === CONTA ? Promise.resolve(client) : Promise.reject(recusa)),
    });
    expect(resumo).toMatchObject({ contas: 2, contasComErro: 1 });
    expect(evidencia[0]).toMatchObject({ kind: 'conta-erro', integracaoId: 'int-ruim' });
  });

  it('um erro de configuração NOSSO aborta a rodada', async () => {
    const erro = new ShopeeConfigError('SHOPEE_PARTNER_ID ausente');
    await expect(
      rodar(semear(), cliente([]).client, { clientFor: () => Promise.reject(erro) }),
    ).rejects.toBe(erro);
  });

  it('--conta que não é uma conta ativa, ou sem shop_id, é erro da conta', async () => {
    const { resumo } = await rodar(semear(), cliente([]).client, {
      contas: ['int-x', 'int-2'],
      listarContas: () => Promise.resolve([{ integracaoId: 'int-2', shopId: null }]),
    });
    expect(resumo.contasComErro).toBe(2);
  });
});

describe('janelasDeAtualizacao', () => {
  it('cobre os 60 dias sem buraco, nenhuma janela acima de 15 dias', () => {
    const janelas = janelasDeAtualizacao(AGORA_MS, 60);
    expect(janelas[0]?.ate).toBe(AGORA_MS / 1000);
    expect(janelas.at(-1)?.de).toBe(AGORA_MS / 1000 - 60 * 86_400);
    for (const [i, { de, ate }] of janelas.entries()) {
      expect(ate - de).toBeGreaterThan(0);
      expect(ate - de).toBeLessThanOrEqual(1_296_000);
      if (i > 0) expect(ate).toBe(janelas[i - 1]?.de);
    }
  });
});
