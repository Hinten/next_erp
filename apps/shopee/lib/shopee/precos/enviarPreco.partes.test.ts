import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  SHOPEE_ERROR_KIND,
  SHOPEE_SURFACE,
  SHOPEE_UPDATE_PRICE_MAX_MODELS,
  ShopeeConfigError,
  ShopeeNetworkError,
  ShopeeRateLimitError,
  ShopeeReauthRequiredError,
  shopeeErrorFromEnvelope,
  shopeeItemBaseInfoRowSchema,
  shopeeModelListPayloadSchema,
  shopeeUpdatePriceSchema,
  type ShopeeClient,
  type ShopeeUpdatePriceResponse,
} from '@delfrance/integrations-shopee';

import { FakeDb, asDb } from '../testing/fakeDb';
import {
  conferirCompletudeDoItemDePreco,
  enviarPrecoDoItem,
  type DepsEnvioPreco,
  type LinhaModeloPreco,
  type ResultadoEnvioPreco,
} from './enviarPreco';
import { MOTIVO_PRECO_SHOPEE } from './errosPreco';
import type { ItemDePreco } from './planoPreco';
import type { ContextoContaPreco } from './regiaoPreco';
import { lerValvulaPreco } from './valvulaPreco';

/**
 * A listing of MORE than 50 models, sent in parts (the module docblock's "A
 * listing sent in parts"). Every number here is invented.
 *
 * The Shopee of this file is STATEFUL and refuses what the real one refuses: a
 * call with more than 50 models throws the package's own `ShopeeConfigError`,
 * and a call whose listing would break the 4× ratio — judged against the models
 * NOT sent, at their current prices (P11b) — answers the generic
 * `error_update_price_fail`. So a test that passes here proves the order and the
 * size of the parts, not only that two calls were made; and a retry reads what
 * the first attempt really left behind.
 */

const AGORA_MS = 1_760_000_000_000;
const ANCORA = 'prod-grande';
const LINK_DOC = 'link-grande';
const ITEM_ID = 1_234_567;
const PRIMEIRO_MODELO = 7_000_000_001;
const CAMINHO = '/api/v2/product/update_price';
const CAMINHO_LINK = `produtos/${ANCORA}/prodshopee/${LINK_DOC}`;

const CODIGO_RECUSADO = 'product.error_update_price_fail';
const FRASE_RECUSADO = 'Update price failed, please try later.';

const M = MOTIVO_PRECO_SHOPEE;

const modelo = (i: number): number => PRIMEIRO_MODELO + i;
const filho = (i: number): string => `filho-${String(i).padStart(3, '0')}`;
const caminhoVar = (i: number): string => `produtos/${filho(i)}/variashopee/var-${String(i)}`;
/** `[inicio, fim)` como lista de posições. */
const faixa = (inicio: number, fim: number): number[] =>
  Array.from({ length: fim - inicio }, (_, k) => inicio + k);

/** `n` modelos seguidos que vão de `de` para `para`. */
interface Faixa {
  readonly n: number;
  readonly de: number;
  readonly para: number;
}

interface Chamada {
  readonly item_id: number;
  readonly price_list: readonly { readonly model_id: number; readonly original_price: number }[];
}

/** O que a N-ésima chamada (0-based) responde no lugar do comportamento normal. */
type Roteiro = (
  chamada: Chamada,
  aplicar: (ids?: readonly number[]) => void,
) => ShopeeUpdatePriceResponse;

interface Mundo {
  readonly db: FakeDb;
  readonly item: ItemDePreco;
  readonly deps: DepsEnvioPreco;
  /** O preço de cada modelo na Shopee AGORA. */
  readonly naShopee: Map<number, number>;
  readonly updatePrice: Mock<(corpo: Chamada) => Promise<ShopeeUpdatePriceResponse>>;
  /** Por índice de chamada; ausente = a Shopee normal. */
  readonly roteiro: Map<number, Roteiro>;
}

function envelope(
  sucesso: readonly (readonly [number, number])[],
  falhas: readonly (readonly [number, string])[] = [],
): ShopeeUpdatePriceResponse {
  return shopeeUpdatePriceSchema.parse({
    request_id: 'req-1',
    error: '',
    message: null,
    warning: null,
    response: {
      success_list: sucesso.map(([model_id, original_price]) => ({ model_id, original_price })),
      failure_list: falhas.map(([model_id, failed_reason]) => ({ model_id, failed_reason })),
    },
  });
}

/** A recusa da chamada INTEIRA, da classe que o pacote mesmo constrói. */
function recusa(code: string, message = FRASE_RECUSADO): Error {
  return shopeeErrorFromEnvelope(
    { error: code, message, request_id: 'req-1', warning: null },
    { path: CAMINHO, httpStatus: 200, surface: SHOPEE_SURFACE.business },
  );
}

function burst(): ShopeeRateLimitError {
  return new ShopeeRateLimitError('limite de rajada', {
    code: 'error_rate_limit',
    kind: SHOPEE_ERROR_KIND.burst,
    httpStatus: 429,
    path: CAMINHO,
    retryAfterSeconds: 7,
  });
}

function mundo(...faixas: readonly Faixa[]): Mundo {
  const linhas = faixas.flatMap((f) => Array.from({ length: f.n }, () => f));
  const db = new FakeDb();
  db.seed(CAMINHO_LINK, { item_id: ITEM_ID, item_status: 'NORMAL' });
  linhas.forEach((_, i) => {
    db.seed(caminhoVar(i), { model_id: modelo(i) });
  });
  const naShopee = new Map(linhas.map((f, i) => [modelo(i), f.de]));
  const roteiro = new Map<number, Roteiro>();

  const updatePrice = vi.fn<(corpo: Chamada) => Promise<ShopeeUpdatePriceResponse>>();
  updatePrice.mockImplementation(async (corpo) => {
    await Promise.resolve();
    const indice = updatePrice.mock.calls.length - 1;
    if (corpo.price_list.length > SHOPEE_UPDATE_PRICE_MAX_MODELS) {
      throw new ShopeeConfigError('price_list deve conter de 1 a 50 modelos');
    }
    const aplicar = (ids?: readonly number[]): void => {
      for (const e of corpo.price_list) {
        if (ids === undefined || ids.includes(e.model_id)) {
          naShopee.set(e.model_id, e.original_price);
        }
      }
    };
    const daVez = roteiro.get(indice);
    if (daVez !== undefined) return daVez(corpo, aplicar);
    const depois = new Map(naShopee);
    for (const e of corpo.price_list) depois.set(e.model_id, e.original_price);
    const precos = [...depois.values()];
    if (Math.max(...precos) > 4 * Math.min(...precos)) throw recusa(CODIGO_RECUSADO);
    aplicar();
    return envelope(corpo.price_list.map((e) => [e.model_id, e.original_price]));
  });

  const getModelList = vi.fn(async () => {
    await Promise.resolve();
    return shopeeModelListPayloadSchema.parse({
      model: [...naShopee].map(([model_id, preco]) => ({
        model_id,
        model_status: 'MODEL_NORMAL',
        price_info: [{ currency: 'BRL', original_price: preco, current_price: preco }],
      })),
    });
  });

  return {
    db,
    naShopee,
    updatePrice,
    roteiro,
    item: {
      produtoId: ANCORA,
      linkDocId: LINK_DOC,
      itemId: ITEM_ID,
      semModelos: false,
      alvos: linhas.map((f, i) => ({
        modelId: modelo(i),
        produtoId: filho(i),
        varLinkDocId: `var-${String(i)}`,
        precoAlvo: f.para,
      })),
    },
    deps: {
      db: asDb(db),
      conta: {
        integracaoId: 'int-1',
        client: { getModelList, updatePrice } as unknown as ShopeeClient,
        regiao: 'BR',
        moeda: 'BRL',
        multiplo: 4,
        tabelaNormalId: 'tabela-normal',
      } as ContextoContaPreco,
      nowMs: AGORA_MS,
      baixarPreco: false,
      lerBase: async () => {
        await Promise.resolve();
        return shopeeItemBaseInfoRowSchema.parse({
          item_id: ITEM_ID,
          item_status: 'NORMAL',
          has_model: true,
        });
      },
      valvula: lerValvulaPreco('on', '*'),
      limites: { maxAltaPct: null, maxQuedaPct: null },
    },
  };
}

const rodar = (m: Mundo, over: Partial<DepsEnvioPreco> = {}): Promise<ResultadoEnvioPreco> =>
  enviarPrecoDoItem(m.item, { ...m.deps, ...over });

/** As posições dos modelos de cada chamada feita. */
const chamadas = (m: Mundo): number[][] =>
  m.updatePrice.mock.calls.map(([c]) => c.price_list.map((e) => e.model_id - PRIMEIRO_MODELO));

/** As linhas do resultado — conferidas por S1: UMA por alvo, na ordem. */
function linhasDe(m: Mundo, r: ResultadoEnvioPreco): readonly LinhaModeloPreco[] {
  if (r.tipo === 'pausa' || r.tipo === 'fatal') throw new Error(`esperava linhas, veio ${r.tipo}`);
  conferirCompletudeDoItemDePreco(m.item, r.modelos);
  return r.modelos;
}

/** `resultado/motivo/codigo` ⇒ as posições que o leem, em ordem. */
function porDesfecho(m: Mundo, r: ResultadoEnvioPreco): Record<string, number[]> {
  const saida: Record<string, number[]> = {};
  linhasDe(m, r).forEach((l, i) => {
    const chave = `${l.resultado}/${String(l.motivo)}/${String(l.codigo)}`;
    (saida[chave] ??= []).push(i);
  });
  return saida;
}

const caminhosEscritos = (m: Mundo): string[] => m.db.writes.map((w) => w.path);

let warn: Mock;
let info: Mock;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined) as unknown as Mock;
  info = vi.spyOn(console, 'info').mockImplementation(() => undefined) as unknown as Mock;
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** Os avisos de interrupção entre partes, só os campos. */
const interrupcoes = (): unknown[] =>
  warn.mock.calls
    .map((c) => c[1] as { evento?: string } | undefined)
    .filter((campos) => campos?.evento === 'interrompido-entre-partes');

describe('enviarPrecoDoItem — quantas chamadas um anúncio leva', () => {
  it('⚠️ PAR — 50 modelos ⇒ UMA chamada; QUASE-IGUAL — 51 ⇒ duas (50 + 1); 100 ⇒ duas de 50', async () => {
    for (const [n, tamanhos] of [
      [50, [50]],
      [51, [50, 1]],
      [100, [50, 50]],
    ] as const) {
      const m = mundo({ n, de: 10, para: 12 });

      const r = await rodar(m);

      expect(chamadas(m).map((c) => c.length)).toEqual(tamanhos);
      expect(chamadas(m).flat()).toEqual(faixa(0, n));
      expect(m.updatePrice.mock.calls.every(([c]) => c.item_id === ITEM_ID)).toBe(true);
      // `get_model_list` + uma por parte; a leitura de base é do leitor injetado.
      expect(r).toMatchObject({ tipo: 'enviado', chamadasShopee: 1 + tamanhos.length });
      expect(porDesfecho(m, r)).toEqual({ 'enviado/null/null': faixa(0, n) });
      expect([...m.naShopee.values()].every((p) => p === 12)).toBe(true);
      // Os filhos na ordem dos alvos, e o anúncio UMA vez, por último e limpo.
      expect(caminhosEscritos(m)).toEqual([...faixa(0, n).map(caminhoVar), CAMINHO_LINK]);
      expect(m.db.writes.at(-1)?.patch).toMatchObject({
        precoEnviadoEm: AGORA_MS,
        precoRecusaMotivo: null,
      });
      expect(interrupcoes()).toEqual([]);
    }
  });

  it('⚠️ só a SEGUNDA metade mudou ⇒ uma chamada, só com ela; a primeira fica `preco-igual` e não é escrita', async () => {
    const m = mundo({ n: 50, de: 10, para: 10 }, { n: 50, de: 10, para: 12 });

    const r = await rodar(m);

    expect(chamadas(m)).toEqual([faixa(50, 100)]);
    expect(porDesfecho(m, r)).toEqual({
      'pulado/preco-igual/null': faixa(0, 50),
      'enviado/null/null': faixa(50, 100),
    });
    expect(caminhosEscritos(m)).toEqual([...faixa(50, 100).map(caminhoVar), CAMINHO_LINK]);
  });

  it('⚠️ a ordem respeita a razão DEPOIS de cada chamada: com os caros na frente da lista, os baratos vão antes — e a Shopee aceita as duas', async () => {
    const m = mundo({ n: 50, de: 30, para: 45 }, { n: 50, de: 10, para: 15 });

    const r = await rodar(m);

    expect(chamadas(m)).toEqual([faixa(50, 100), faixa(0, 50)]);
    expect(r.tipo).toBe('enviado');
    // As linhas saem na ordem dos ALVOS, não na das chamadas.
    expect(linhasDe(m, r).map((l) => l.modelId)).toEqual(faixa(0, 100).map(modelo));
  });

  it('⛔ nenhuma ordem serve (tudo de 10 para 41) ⇒ `falha razao-de-precos-excedida` SEM chamada nenhuma, e o anúncio fica inteiro no preço antigo', async () => {
    const m = mundo({ n: 100, de: 10, para: 41 });

    const r = await rodar(m);

    expect(m.updatePrice).not.toHaveBeenCalled();
    expect(r).toMatchObject({
      tipo: 'falha',
      motivo: M.razaoDePrecosExcedida,
      codigo: 'erp:razao-de-precos-excedida',
    });
    expect(new Set(m.naShopee.values())).toEqual(new Set([10]));
  });

  it('⚠️ os portões falam ANTES da primeira chamada: uma queda suspeita só no modelo 100 segura os 100', async () => {
    const m = mundo({ n: 99, de: 10, para: 12 }, { n: 1, de: 10, para: 4 });

    const r = await rodar(m, {
      baixarPreco: true,
      limites: { maxAltaPct: null, maxQuedaPct: 50 },
    });

    expect(r).toMatchObject({ tipo: 'falha', motivo: M.variacaoSuspeita });
    expect(m.updatePrice).not.toHaveBeenCalled();
    expect(m.db.writes).toEqual([]);
  });

  it('⛔ a válvula vale para o anúncio inteiro: `dry-run` com 100 modelos não chama `update_price` nem escreve', async () => {
    const m = mundo({ n: 100, de: 10, para: 12 });

    const r = await rodar(m, { valvula: lerValvulaPreco('dry-run', '*') });

    expect(r).toMatchObject({ tipo: 'pulado', motivo: 'simulacao' });
    expect(linhasDe(m, r)).toHaveLength(100);
    expect(m.updatePrice).not.toHaveBeenCalled();
    expect(m.db.writes).toEqual([]);
  });

  it('a linha de DECISÃO é UMA e mostra as 100 mudanças, sem omitir', async () => {
    const m = mundo({ n: 100, de: 10, para: 12 });

    await rodar(m);

    const decisoes = info.mock.calls
      .map((c) => JSON.parse(String(c[0])) as { evento?: string; mudancas?: unknown[] })
      .filter((campos) => campos.evento === 'decisao');
    expect(decisoes).toHaveLength(1);
    expect(decisoes[0]).toMatchObject({ enviados: 100, chamadasShopee: 3, mudancasOmitidas: 0 });
    expect(decisoes[0]?.mudancas).toHaveLength(100);
  });
});

describe('enviarPrecoDoItem — a Shopee recusa uma das partes', () => {
  it('⚠️ a SEGUNDA recusada ⇒ `envio-parcial`: 50 `enviado` gravados, 50 `preco-recusado` carimbados com o código da Shopee', async () => {
    const m = mundo({ n: 100, de: 10, para: 12 });
    m.roteiro.set(1, () => {
      throw recusa(CODIGO_RECUSADO);
    });

    const r = await rodar(m);

    expect(chamadas(m)).toHaveLength(2);
    expect(r).toMatchObject({ tipo: 'falha', motivo: M.envioParcial, codigo: CODIGO_RECUSADO });
    expect(porDesfecho(m, r)).toEqual({
      'enviado/null/null': faixa(0, 50),
      [`falha/${M.precoRecusado}/${CODIGO_RECUSADO}`]: faixa(50, 100),
    });
    expect(new Set(caminhosEscritos(m))).toEqual(
      new Set([...faixa(0, 100).map(caminhoVar), CAMINHO_LINK]),
    );
    expect(m.db.writes.at(-1)).toMatchObject({
      path: CAMINHO_LINK,
      patch: { precoRecusaMotivo: M.precoRecusado, precoRecusaCodigo: CODIGO_RECUSADO },
    });
  });

  it('⚠️ a PRIMEIRA recusada inteira ⇒ a segunda NÃO vai: o código é do ANÚNCIO. As linhas dela leem o mesmo motivo, sem código e sem carimbo', async () => {
    const m = mundo({ n: 100, de: 10, para: 12 });
    m.roteiro.set(0, () => {
      throw recusa(CODIGO_RECUSADO);
    });

    const r = await rodar(m);

    expect(chamadas(m)).toHaveLength(1);
    expect(r).toMatchObject({ tipo: 'falha', motivo: M.precoRecusado, codigo: CODIGO_RECUSADO });
    expect(porDesfecho(m, r)).toEqual({
      [`falha/${M.precoRecusado}/${CODIGO_RECUSADO}`]: faixa(0, 50),
      [`falha/${M.precoRecusado}/null`]: faixa(50, 100),
    });
    expect(caminhosEscritos(m)).toEqual([...faixa(0, 50).map(caminhoVar), CAMINHO_LINK]);
  });

  it('um BLOQUEIO por promoção na primeira parte pula o anúncio inteiro, como num anúncio pequeno: nenhuma escrita', async () => {
    const m = mundo({ n: 100, de: 10, para: 12 });
    m.roteiro.set(0, () => {
      throw recusa('product.error_item_price_lock_by_promotion', 'item is in promotion');
    });

    const r = await rodar(m);

    expect(chamadas(m)).toHaveLength(1);
    expect(r.tipo).toBe('pulado');
    const linhas = linhasDe(m, r);
    expect(new Set(linhas.map((l) => l.resultado))).toEqual(new Set(['pulado']));
    expect(new Set(linhas.map((l) => l.motivo)).size).toBe(1);
    expect(m.db.writes).toEqual([]);
  });

  it('⚠️ QUASE-IGUAL — um modelo recusado PELO NOME na primeira não segura a segunda: 99 `enviado`, um recusado', async () => {
    const m = mundo({ n: 100, de: 10, para: 12 });
    m.roteiro.set(0, (c, aplicar) => {
      const aceitos = c.price_list.filter((e) => e.model_id !== modelo(3));
      aplicar(aceitos.map((e) => e.model_id));
      return envelope(
        aceitos.map((e) => [e.model_id, e.original_price]),
        [[modelo(3), 'model ID not exist in sku']],
      );
    });

    const r = await rodar(m);

    expect(chamadas(m)).toHaveLength(2);
    expect(r).toMatchObject({ tipo: 'falha', motivo: M.envioParcial });
    const linhas = linhasDe(m, r);
    expect(linhas.filter((l) => l.resultado === 'enviado')).toHaveLength(99);
    expect(linhas[3]?.resultado).toBe('falha');
  });

  it('⚠️ …mas se o recusado, parado no preço antigo, faria a segunda ferir a razão, ela NÃO vai: `razao-de-precos-excedida` nossa, e quem fala pelo anúncio é a recusa da Shopee', async () => {
    // 1.ª parte: 10 → 20; 2.ª: 10 → 45. Com o modelo 0 ainda a 10, 45/10 > 4.
    const m = mundo({ n: 50, de: 10, para: 20 }, { n: 50, de: 10, para: 45 });
    m.roteiro.set(0, (c, aplicar) => {
      const aceitos = c.price_list.filter((e) => e.model_id !== modelo(0));
      aplicar(aceitos.map((e) => e.model_id));
      return envelope(
        aceitos.map((e) => [e.model_id, e.original_price]),
        [[modelo(0), 'model ID not exist in sku']],
      );
    });

    const r = await rodar(m);

    expect(chamadas(m)).toEqual([faixa(0, 50)]);
    const linhas = linhasDe(m, r);
    expect(linhas.slice(1, 50).every((l) => l.resultado === 'enviado')).toBe(true);
    expect(new Set(linhas.slice(50).map((l) => `${l.resultado}/${String(l.motivo)}`))).toEqual(
      new Set([`falha/${M.razaoDePrecosExcedida}`]),
    );
    expect(r).toMatchObject({ tipo: 'falha', motivo: M.envioParcial });
    // O carimbo do anúncio é a recusa que a Shopee deu, não a parte que nós seguramos.
    expect(m.db.writes.at(-1)?.path).toBe(CAMINHO_LINK);
    expect(m.db.writes.at(-1)?.patch).toMatchObject({ precoRecusaMotivo: linhas[0]?.motivo });
    expect(linhas[0]?.motivo).not.toBe(M.razaoDePrecosExcedida);
  });

  it('⚠️ um modelo SEM RESPOSTA na primeira pode estar em qualquer dos dois preços: a segunda só vai se couber nos DOIS', async () => {
    const semOZero: Roteiro = (c, aplicar) => {
      aplicar();
      return envelope(
        c.price_list
          .filter((e) => e.model_id !== modelo(0))
          .map((e) => [e.model_id, e.original_price]),
      );
    };
    const naoCabe = mundo({ n: 50, de: 10, para: 20 }, { n: 50, de: 10, para: 45 });
    naoCabe.roteiro.set(0, semOZero);
    const cabe = mundo({ n: 50, de: 10, para: 20 }, { n: 50, de: 10, para: 40 });
    cabe.roteiro.set(0, semOZero);

    const rNaoCabe = await rodar(naoCabe);
    const rCabe = await rodar(cabe);

    expect(chamadas(naoCabe)).toHaveLength(1);
    expect(linhasDe(naoCabe, rNaoCabe)[0]?.motivo).toBe(M.modeloSemResposta);
    expect(chamadas(cabe)).toHaveLength(2);
    expect(linhasDe(cabe, rCabe).filter((l) => l.resultado === 'enviado')).toHaveLength(99);
  });

  it('o ECO é conferido nas duas: um preço diferente devolvido só na segunda ⇒ aquele modelo é `preco-nao-atualizado`', async () => {
    const m = mundo({ n: 100, de: 10, para: 12 });
    m.roteiro.set(1, (c, aplicar) => {
      aplicar();
      return envelope(
        c.price_list.map((e) => [e.model_id, e.model_id === modelo(77) ? 10 : e.original_price]),
      );
    });

    const r = await rodar(m);

    expect(porDesfecho(m, r)).toEqual({
      'enviado/null/null': faixa(0, 100).filter((i) => i !== 77),
      [`falha/${M.precoNaoAtualizado}/null`]: [77],
    });
  });
});

describe('enviarPrecoDoItem — interrompido ENTRE duas partes, e a retomada', () => {
  it('⚠️ rajada na segunda ⇒ `pausa`, sem linhas e sem escrita, com UM aviso do que já pousou; a retomada manda SÓ o resto, numa chamada', async () => {
    const m = mundo({ n: 100, de: 10, para: 12 });
    m.roteiro.set(1, () => {
      throw burst();
    });

    const primeira = await rodar(m);

    expect(primeira).toMatchObject({ tipo: 'pausa', retryAfterSeconds: 7, chamadasShopee: 3 });
    expect(primeira).not.toHaveProperty('modelos');
    expect(m.db.writes).toEqual([]);
    expect(interrupcoes()).toEqual([
      {
        evento: 'interrompido-entre-partes',
        itemId: ITEM_ID,
        partesEnviadas: 1,
        partes: 2,
        modelosAceitos: 50,
      },
    ]);
    // A Shopee está MEIO a meio, e é isso que a retomada lê.
    expect([...m.naShopee.values()].filter((p) => p === 12)).toHaveLength(50);

    m.updatePrice.mockClear();
    m.roteiro.clear();
    const segunda = await rodar(m);

    expect(chamadas(m)).toEqual([faixa(50, 100)]);
    expect(segunda.tipo).toBe('enviado');
    expect(porDesfecho(m, segunda)).toEqual({
      'pulado/preco-igual/null': faixa(0, 50),
      'enviado/null/null': faixa(50, 100),
    });
    expect([...m.naShopee.values()].every((p) => p === 12)).toBe(true);
    expect(caminhosEscritos(m)).toEqual([...faixa(50, 100).map(caminhoVar), CAMINHO_LINK]);
  });

  it('⚠️ um erro de REDE na segunda sobe como a MESMA instância (o Cloud Tasks repete), com o aviso e sem escrita', async () => {
    const m = mundo({ n: 100, de: 10, para: 12 });
    const erro = new ShopeeNetworkError('socket hang up');
    m.roteiro.set(1, () => {
      throw erro;
    });

    await expect(rodar(m)).rejects.toBe(erro);

    expect(m.db.writes).toEqual([]);
    expect(interrupcoes()).toHaveLength(1);
  });

  it('QUASE-IGUAL — o mesmo erro na PRIMEIRA sobe sem aviso: nada pousou', async () => {
    const m = mundo({ n: 100, de: 10, para: 12 });
    const erro = new ShopeeNetworkError('socket hang up');
    m.roteiro.set(0, () => {
      throw erro;
    });

    await expect(rodar(m)).rejects.toBe(erro);

    expect(chamadas(m)).toHaveLength(1);
    expect(interrupcoes()).toEqual([]);
  });

  it('a autorização que cai na segunda ⇒ `fatal`, sem linhas e sem escrita, com o aviso', async () => {
    const m = mundo({ n: 100, de: 10, para: 12 });
    m.roteiro.set(1, () => {
      throw new ShopeeReauthRequiredError('autorização expirada', {
        code: 'invalid_access_token',
        kind: SHOPEE_ERROR_KIND.reauth,
        httpStatus: 403,
        path: CAMINHO,
      });
    });

    const r = await rodar(m);

    expect(r).toMatchObject({ tipo: 'fatal', chamadasShopee: 3 });
    expect(m.db.writes).toEqual([]);
    expect(interrupcoes()).toHaveLength(1);
  });
});
