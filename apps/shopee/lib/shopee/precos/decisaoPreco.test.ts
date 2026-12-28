import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import {
  PRICE_LIST_SO_A_DIFERENCA,
  SHOPEE_PRECO_MODEL_ID_SEM_MODELO,
  limitesDeVariacaoPreco,
} from './constantesPreco';
import {
  codigoDoErpDePreco,
  decidirEnvioDePreco,
  montarCorpoDePreco,
  parteCabeNaRazao,
  repartirCorpoDePreco,
  type DecisaoDePreco,
  type LinhaModeloPreco,
} from './decisaoPreco';
import { MOTIVO_PRECO_SHOPEE, type MotivoPrecoShopee } from './errosPreco';
import type { LeituraDePreco, ModeloLido } from './leituraPreco';
import type { AlvoDeModelo, ItemDePreco } from './planoPreco';

/* -------------------------------------------------------------------------- */
/*                                  fixtures                                   */
/* -------------------------------------------------------------------------- */

const ITEM = 2_500_139_861;
const MODELO_A = 2_000_458_802;
const MODELO_B = 2_000_458_803;
const MODELO_C = 2_000_458_804;
/** A Shopee model with NO ERP child — never addressed, but judged by the ratio. */
const MODELO_SOLTO = 2_000_458_899;

const BR = { moeda: 'BRL', multiplo: 4 } as const;
const SG = { moeda: 'SGD', multiplo: 5 } as const;
const GUARDA = { baixarPreco: false } as const;
const SEM_GUARDA = { baixarPreco: true } as const;

const M = MOTIVO_PRECO_SHOPEE;

/** This module's raw TEXT — its purity is measured on it. */
const FONTE = readFileSync(fileURLToPath(new URL('./decisaoPreco.ts', import.meta.url)), 'utf8');

/** A no-model item priced at `precoAlvo`. */
function itemSemModelos(precoAlvo: number | null): ItemDePreco {
  return {
    produtoId: 'p-ancora',
    linkDocId: 'link-1',
    itemId: ITEM,
    semModelos: true,
    alvos: [
      {
        modelId: SHOPEE_PRECO_MODEL_ID_SEM_MODELO,
        produtoId: 'p-ancora',
        varLinkDocId: null,
        precoAlvo,
      },
    ],
  };
}

/** A has-model item: one alvo per `[modelId, precoAlvo]`. */
function itemComModelos(alvos: readonly (readonly [number, number | null])[]): ItemDePreco {
  return {
    produtoId: 'p-ancora',
    linkDocId: 'link-1',
    itemId: ITEM,
    semModelos: false,
    alvos: alvos.map(
      ([modelId, precoAlvo]): AlvoDeModelo => ({
        modelId,
        produtoId: `p-filho-${String(modelId)}`,
        varLinkDocId: `var-${String(modelId)}`,
        precoAlvo,
      }),
    ),
  };
}

/** One fresh model. */
function lido(
  modelId: number,
  precoAnterior: number | null,
  moeda: string | null = 'BRL',
): ModeloLido {
  return { modelId, precoAnterior, moeda, status: 'MODEL_NORMAL' };
}

/** A no-model listing's read. */
function leituraSemModelos(
  precoAnterior: number | null,
  over: Partial<Omit<LeituraDePreco, 'modelos'>> & { moeda?: string | null } = {},
): LeituraDePreco {
  return {
    itemStatus: over.itemStatus === undefined ? 'NORMAL' : over.itemStatus,
    temModelos: over.temModelos ?? false,
    modelos: [
      {
        modelId: SHOPEE_PRECO_MODEL_ID_SEM_MODELO,
        precoAnterior,
        moeda: over.moeda === undefined ? 'BRL' : over.moeda,
        status: null,
      },
    ],
  };
}

/** A has-model listing's read. */
function leituraComModelos(
  modelos: readonly ModeloLido[],
  over: Partial<Omit<LeituraDePreco, 'modelos'>> = {},
): LeituraDePreco {
  return {
    itemStatus: over.itemStatus === undefined ? 'NORMAL' : over.itemStatus,
    temModelos: over.temModelos ?? true,
    modelos,
  };
}

/** `[modelId, resultado, motivo]` per row — the compact shape most tests assert. */
function resumo(d: DecisaoDePreco) {
  return d.linhas.map((l) => [l.modelId, l.resultado, l.motivo]);
}

let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  warn.mockRestore();
});

/* -------------------------------------------------------------------------- */
/*                               G2 — the status                              */
/* -------------------------------------------------------------------------- */

describe('G2 — o status FRESCO do anúncio', () => {
  it('PAR — BANNED, REVIEWING e os dois DELETE pulam o item inteiro, cada linha com o mesmo slug', () => {
    const casos: readonly (readonly [string, MotivoPrecoShopee])[] = [
      ['BANNED', M.anuncioBanido],
      ['REVIEWING', M.anuncioEmRevisao],
      ['SELLER_DELETE', M.anuncioRemovido],
      ['SHOPEE_DELETE', M.anuncioRemovido],
    ];
    for (const [itemStatus, motivo] of casos) {
      const d = decidirEnvioDePreco(
        itemComModelos([
          [MODELO_A, 20],
          [MODELO_B, 30],
        ]),
        leituraComModelos([lido(MODELO_A, 10), lido(MODELO_B, 10)], { itemStatus }),
        BR,
        GUARDA,
      );
      expect(d).toMatchObject({ tipo: 'pular', motivo });
      expect(resumo(d)).toEqual([
        [MODELO_A, 'pulado', motivo],
        [MODELO_B, 'pulado', motivo],
      ]);
    }
  });

  it('⚠️ (M29) — o status vem ANTES da igualdade: banido e com o preço igual ⇒ `anuncio-banido`, nunca `preco-igual`', () => {
    const d = decidirEnvioDePreco(
      itemSemModelos(10),
      leituraSemModelos(10, { itemStatus: 'BANNED' }),
      BR,
      GUARDA,
    );
    expect(d).toMatchObject({ tipo: 'pular', motivo: M.anuncioBanido });
  });

  it('⚠️ QUASE-IGUAL (M37) — um status DESCONHECIDO (`FOO`) ENVIA, com UM aviso no log; `banned` minúsculo também envia (código exato)', () => {
    for (const itemStatus of ['FOO', 'banned']) {
      warn.mockClear();
      const d = decidirEnvioDePreco(
        itemSemModelos(12),
        leituraSemModelos(10, { itemStatus }),
        BR,
        GUARDA,
      );
      expect(d.tipo).toBe('enviar');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[1]).toEqual({ itemId: ITEM, itemStatus });
    }
  });

  it('PAR — NORMAL, UNLIST e um status ausente (`null`) enviam SEM aviso nenhum', () => {
    for (const itemStatus of ['NORMAL', 'UNLIST', null]) {
      const d = decidirEnvioDePreco(
        itemSemModelos(12),
        leituraSemModelos(10, { itemStatus }),
        BR,
        GUARDA,
      );
      expect(d.tipo).toBe('enviar');
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('um status com nome de chave herdada (`constructor`) não é tabela: envia, com aviso', () => {
    const d = decidirEnvioDePreco(
      itemSemModelos(12),
      leituraSemModelos(10, { itemStatus: 'constructor' }),
      BR,
      GUARDA,
    );
    expect(d.tipo).toBe('enviar');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

/* -------------------------------------------------------------------------- */
/*                         G3 / G3b — the model structure                      */
/* -------------------------------------------------------------------------- */

describe('G3 — a forma dos modelos que o plano viu contra a que a Shopee tem AGORA', () => {
  it('PAR — item SEM modelos contra um anúncio que agora TEM modelos ⇒ `falhar forma-de-modelo-divergente`, com o código `erp:`', () => {
    const d = decidirEnvioDePreco(
      itemSemModelos(12),
      leituraComModelos([lido(MODELO_A, 10)]),
      BR,
      GUARDA,
    );
    expect(d).toEqual({
      tipo: 'falhar',
      motivo: M.formaDeModeloDivergente,
      codigoErp: 'erp:forma-de-modelo-divergente',
      linhas: [
        {
          modelId: SHOPEE_PRECO_MODEL_ID_SEM_MODELO,
          produtoId: 'p-ancora',
          varLinkDocId: null,
          precoAlvo: 12,
          precoAnterior: null,
          resultado: 'falha',
          motivo: M.formaDeModeloDivergente,
          codigo: null,
        },
      ],
    });
  });

  it('PAR (espelho) — item COM modelos contra um anúncio que perdeu os modelos ⇒ a mesma recusa, em TODAS as linhas', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 12],
        [MODELO_B, 13],
      ]),
      leituraSemModelos(10),
      BR,
      GUARDA,
    );
    expect(d).toMatchObject({ tipo: 'falhar', motivo: M.formaDeModeloDivergente });
    expect(resumo(d)).toEqual([
      [MODELO_A, 'falha', M.formaDeModeloDivergente],
      [MODELO_B, 'falha', M.formaDeModeloDivergente],
    ]);
  });

  it('QUASE-IGUAL — as formas batendo (sem × sem, com × com) passam e ENVIAM', () => {
    expect(decidirEnvioDePreco(itemSemModelos(12), leituraSemModelos(10), BR, GUARDA).tipo).toBe(
      'enviar',
    );
    expect(
      decidirEnvioDePreco(
        itemComModelos([[MODELO_A, 12]]),
        leituraComModelos([lido(MODELO_A, 10)]),
        BR,
        GUARDA,
      ).tipo,
    ).toBe('enviar');
  });
});

describe('G3b — um modelo vinculado que a leitura fresca não traz', () => {
  it('⚠️ (M39) — só a linha AUSENTE vira `pulado modelo-ausente`; a vizinha segue e só ela vai no corpo', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 12],
        [MODELO_B, 13],
      ]),
      leituraComModelos([lido(MODELO_B, 10)]),
      BR,
      GUARDA,
    );
    expect(d.tipo).toBe('enviar');
    expect(resumo(d)).toEqual([
      [MODELO_A, 'pulado', M.modeloAusente],
      [MODELO_B, 'enviado', null],
    ]);
    expect(d.tipo === 'enviar' && d.priceList).toEqual([
      { model_id: MODELO_B, original_price: 13 },
    ]);
    expect(d.linhas[0]?.precoAnterior).toBeNull();
  });

  it('todos os vinculados ausentes ⇒ o item PULA com `modelo-ausente`, sem corpo', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 12],
        [MODELO_B, 13],
      ]),
      leituraComModelos([lido(MODELO_SOLTO, 10)]),
      BR,
      GUARDA,
    );
    expect(d).toMatchObject({ tipo: 'pular', motivo: M.modeloAusente });
    expect(resumo(d)).toEqual([
      [MODELO_A, 'pulado', M.modeloAusente],
      [MODELO_B, 'pulado', M.modeloAusente],
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/*                               G4 — the currency                             */
/* -------------------------------------------------------------------------- */

describe('G4 — a moeda do anúncio contra a da conta', () => {
  it('⚠️ PAR (M38) — `SGD` fresco numa conta BR ⇒ `falhar moeda-divergente` com `erp:`; a linha AUSENTE continua `modelo-ausente`', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 12],
        [MODELO_B, 13],
      ]),
      leituraComModelos([lido(MODELO_A, 10, 'SGD')]),
      BR,
      GUARDA,
    );
    expect(d).toMatchObject({
      tipo: 'falhar',
      motivo: M.moedaDivergente,
      codigoErp: 'erp:moeda-divergente',
    });
    expect(resumo(d)).toEqual([
      [MODELO_A, 'falha', M.moedaDivergente],
      [MODELO_B, 'pulado', M.modeloAusente],
    ]);
  });

  it('⚠️ a moeda de um modelo SEM filho no ERP também recusa — é a moeda do ANÚNCIO que se julga', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([[MODELO_A, 12]]),
      leituraComModelos([lido(MODELO_A, 10, 'BRL'), lido(MODELO_SOLTO, 10, 'SGD')]),
      BR,
      GUARDA,
    );
    expect(d).toMatchObject({ tipo: 'falhar', motivo: M.moedaDivergente });
  });

  it('QUASE-IGUAL — uma moeda AUSENTE (`null`) não recusa e envia; `brl` minúsculo RECUSA (comparação exata)', () => {
    expect(
      decidirEnvioDePreco(itemSemModelos(12), leituraSemModelos(10, { moeda: null }), BR, GUARDA)
        .tipo,
    ).toBe('enviar');
    expect(
      decidirEnvioDePreco(itemSemModelos(12), leituraSemModelos(10, { moeda: 'brl' }), BR, GUARDA),
    ).toMatchObject({ tipo: 'falhar', motivo: M.moedaDivergente });
  });

  it('a moeda vem do CONTEXTO: o mesmo `SGD` passa numa conta SG', () => {
    expect(
      decidirEnvioDePreco(itemSemModelos(12), leituraSemModelos(10, { moeda: 'SGD' }), SG, GUARDA)
        .tipo,
    ).toBe('enviar');
  });
});

/* -------------------------------------------------------------------------- */
/*                         G5 — no price, or already equal                     */
/* -------------------------------------------------------------------------- */

describe('G5 — sem preço-alvo, ou o preço já é o mesmo (a dobra `mesmoPrecoEmReais`)', () => {
  it('⚠️ PAR — atual `10.004` e alvo `10` caem no MESMO centavo ⇒ `pulado preco-igual`, sem corpo', () => {
    const d = decidirEnvioDePreco(itemSemModelos(10), leituraSemModelos(10.004), BR, GUARDA);
    expect(d).toMatchObject({ tipo: 'pular', motivo: M.precoIgual });
    expect(resumo(d)).toEqual([[SHOPEE_PRECO_MODEL_ID_SEM_MODELO, 'pulado', M.precoIgual]]);
  });

  it('⚠️ QUASE-IGUAL — atual `49.99` e alvo `50` ficam a UM centavo ⇒ ENVIADO (uma dobra larga demais engoliria a edição)', () => {
    const d = decidirEnvioDePreco(itemSemModelos(50), leituraSemModelos(49.99), BR, GUARDA);
    expect(d).toMatchObject({
      tipo: 'enviar',
      priceList: [{ model_id: SHOPEE_PRECO_MODEL_ID_SEM_MODELO, original_price: 50 }],
    });
  });

  it('um alvo SEM preço ⇒ aquela linha `pulado preco-nao-encontrado`; a vizinha com preço segue', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, null],
        [MODELO_B, 13],
      ]),
      leituraComModelos([lido(MODELO_A, 10), lido(MODELO_B, 10)]),
      BR,
      GUARDA,
    );
    expect(resumo(d)).toEqual([
      [MODELO_A, 'pulado', M.precoNaoEncontrado],
      [MODELO_B, 'enviado', null],
    ]);
  });

  it('nada sobra: `preco-igual` domina `preco-nao-encontrado`; só sem-preço ⇒ `preco-nao-encontrado`', () => {
    const igualESemPreco = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, null],
        [MODELO_B, 10],
      ]),
      leituraComModelos([lido(MODELO_A, 10), lido(MODELO_B, 10)]),
      BR,
      GUARDA,
    );
    expect(igualESemPreco).toMatchObject({ tipo: 'pular', motivo: M.precoIgual });

    const soSemPreco = decidirEnvioDePreco(itemSemModelos(null), leituraSemModelos(10), BR, GUARDA);
    expect(soSemPreco).toMatchObject({ tipo: 'pular', motivo: M.precoNaoEncontrado });
  });

  it('`preco-nao-encontrado` domina `modelo-ausente` quando nada sobra', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 12],
        [MODELO_B, null],
      ]),
      leituraComModelos([lido(MODELO_B, 10)]),
      BR,
      GUARDA,
    );
    expect(d).toMatchObject({ tipo: 'pular', motivo: M.precoNaoEncontrado });
  });
});

/* -------------------------------------------------------------------------- */
/*                            G6 — the decrease guard                          */
/* -------------------------------------------------------------------------- */

describe('G6 — a guarda de redução (desligada por `baixarPreco`)', () => {
  it('⚠️ (M30) — preço atual ILEGÍVEL com a guarda ligada ⇒ `pulado preco-atual-ilegivel`, sem corpo', () => {
    const d = decidirEnvioDePreco(itemSemModelos(12), leituraSemModelos(null), BR, GUARDA);
    expect(d).toMatchObject({ tipo: 'pular', motivo: M.precoAtualIlegivel });
    expect(d).not.toHaveProperty('priceList');
  });

  it('⚠️ PAR — alvo `9.99` sob atual `10` ⇒ `pulado preco-menor-bloqueado`', () => {
    const d = decidirEnvioDePreco(itemSemModelos(9.99), leituraSemModelos(10), BR, GUARDA);
    expect(d).toMatchObject({ tipo: 'pular', motivo: M.precoMenorBloqueado });
  });

  it('⚠️ QUASE-IGUAL — alvo `10.01` sobre atual `10` (um centavo ACIMA) ⇒ enviado', () => {
    const d = decidirEnvioDePreco(itemSemModelos(10.01), leituraSemModelos(10), BR, GUARDA);
    expect(d.tipo).toBe('enviar');
  });

  it('⚠️ (M31) — com `baixarPreco` a redução É enviada, e o atual ilegível também', () => {
    expect(
      decidirEnvioDePreco(itemSemModelos(9.99), leituraSemModelos(10), BR, SEM_GUARDA),
    ).toMatchObject({
      tipo: 'enviar',
      priceList: [{ model_id: SHOPEE_PRECO_MODEL_ID_SEM_MODELO, original_price: 9.99 }],
    });
    expect(
      decidirEnvioDePreco(itemSemModelos(12), leituraSemModelos(null), BR, SEM_GUARDA),
    ).toMatchObject({
      tipo: 'enviar',
      priceList: [{ model_id: SHOPEE_PRECO_MODEL_ID_SEM_MODELO, original_price: 12 }],
    });
  });

  it('`baixarPreco` não fura a IGUALDADE: igual continua `preco-igual`', () => {
    const d = decidirEnvioDePreco(itemSemModelos(10), leituraSemModelos(10), BR, SEM_GUARDA);
    expect(d).toMatchObject({ tipo: 'pular', motivo: M.precoIgual });
  });

  it('nada sobra: `preco-menor-bloqueado` > `preco-atual-ilegivel` > `preco-igual`', () => {
    const tres = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 10],
        [MODELO_B, 12],
        [MODELO_C, 5],
      ]),
      leituraComModelos([lido(MODELO_A, 10), lido(MODELO_B, null), lido(MODELO_C, 10)]),
      BR,
      GUARDA,
    );
    expect(tres).toMatchObject({ tipo: 'pular', motivo: M.precoMenorBloqueado });
    expect(resumo(tres)).toEqual([
      [MODELO_A, 'pulado', M.precoIgual],
      [MODELO_B, 'pulado', M.precoAtualIlegivel],
      [MODELO_C, 'pulado', M.precoMenorBloqueado],
    ]);

    const dois = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 10],
        [MODELO_B, 12],
      ]),
      leituraComModelos([lido(MODELO_A, 10), lido(MODELO_B, null)]),
      BR,
      GUARDA,
    );
    expect(dois).toMatchObject({ tipo: 'pular', motivo: M.precoAtualIlegivel });
  });

  it('um modelo barrado e outro que sobe ⇒ ENVIA só o que sobe; o barrado fica `pulado` na linha', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 8],
        [MODELO_B, 12],
      ]),
      leituraComModelos([lido(MODELO_A, 10), lido(MODELO_B, 10)]),
      BR,
      GUARDA,
    );
    expect(d).toMatchObject({
      tipo: 'enviar',
      priceList: [{ model_id: MODELO_B, original_price: 12 }],
    });
    expect(resumo(d)).toEqual([
      [MODELO_A, 'pulado', M.precoMenorBloqueado],
      [MODELO_B, 'enviado', null],
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/*                      G6b — the change cap (the switch-on)                   */
/* -------------------------------------------------------------------------- */

describe('G6b — o teto de variação contra o preço ATUAL da Shopee', () => {
  const TETO = { maxAltaPct: 50, maxQuedaPct: 30 } as const;
  const COM_TETO = { baixarPreco: false, limites: TETO } as const;
  const COM_TETO_E_BAIXA = { baixarPreco: true, limites: TETO } as const;

  it('⚠️ PAR — exatamente +50 % passa; um centavo acima é `falhar variacao-suspeita`, sem corpo', () => {
    expect(decidirEnvioDePreco(itemSemModelos(15), leituraSemModelos(10), BR, COM_TETO).tipo).toBe(
      'enviar',
    );
    const d = decidirEnvioDePreco(itemSemModelos(15.01), leituraSemModelos(10), BR, COM_TETO);
    expect(d).toMatchObject({
      tipo: 'falhar',
      motivo: M.variacaoSuspeita,
      codigoErp: 'erp:variacao-suspeita',
    });
    expect(d).not.toHaveProperty('priceList');
    // Both prices stay on the row: the operator reads WHAT was held back.
    expect(d.linhas).toEqual([
      expect.objectContaining({ resultado: 'falha', precoAlvo: 15.01, precoAnterior: 10 }),
    ]);
  });

  it('⚠️ PAR — a QUEDA só chega aqui com `baixarPreco`: −30 % passa, um centavo abaixo é recusado', () => {
    expect(
      decidirEnvioDePreco(itemSemModelos(7), leituraSemModelos(10), BR, COM_TETO_E_BAIXA).tipo,
    ).toBe('enviar');
    expect(
      decidirEnvioDePreco(itemSemModelos(6.99), leituraSemModelos(10), BR, COM_TETO_E_BAIXA),
    ).toMatchObject({ tipo: 'falhar', motivo: M.variacaoSuspeita });
  });

  it('QUASE-IGUAL — sem `baixarPreco` a queda continua sendo a GUARDA de redução (G6 fala primeiro)', () => {
    expect(
      decidirEnvioDePreco(itemSemModelos(1), leituraSemModelos(10), BR, COM_TETO),
    ).toMatchObject({ tipo: 'pular', motivo: M.precoMenorBloqueado });
  });

  it('⚠️ a comparação é em CENTAVOS inteiros: um limite que cai numa FRAÇÃO de centavo (0,29 × 1,5 = 0,435)', () => {
    // 43 × 100 = 4300 ≤ 29 × 150 = 4350 passa; 44 × 100 = 4400 > 4350 é recusado.
    expect(
      decidirEnvioDePreco(itemSemModelos(0.43), leituraSemModelos(0.29), BR, COM_TETO).tipo,
    ).toBe('enviar');
    expect(
      decidirEnvioDePreco(itemSemModelos(0.44), leituraSemModelos(0.29), BR, COM_TETO),
    ).toMatchObject({ tipo: 'falhar', motivo: M.variacaoSuspeita });
  });

  it('o ITEM é a unidade: UM modelo suspeito recusa as linhas que iriam; o irmão IGUAL continua `preco-igual`', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 12],
        [MODELO_B, 40],
        [MODELO_C, 20],
      ]),
      leituraComModelos([lido(MODELO_A, 10), lido(MODELO_B, 20), lido(MODELO_C, 20)]),
      BR,
      COM_TETO,
    );
    expect(d.tipo).toBe('falhar');
    expect(resumo(d)).toEqual([
      [MODELO_A, 'falha', M.variacaoSuspeita],
      [MODELO_B, 'falha', M.variacaoSuspeita],
      [MODELO_C, 'pulado', M.precoIgual],
    ]);
  });

  it('um preço atual ILEGÍVEL não é julgado (nada a comparar) — só chega aqui com `baixarPreco`', () => {
    expect(
      decidirEnvioDePreco(itemSemModelos(1000), leituraSemModelos(null), BR, COM_TETO_E_BAIXA).tipo,
    ).toBe('enviar');
  });

  it('⛔ QUASE-IGUAL — sem `limites` (e com um sentido `null`) não há teto naquele sentido', () => {
    expect(decidirEnvioDePreco(itemSemModelos(100), leituraSemModelos(10), BR, GUARDA).tipo).toBe(
      'enviar',
    );
    const soQueda = { baixarPreco: false, limites: { maxAltaPct: null, maxQuedaPct: 30 } };
    expect(decidirEnvioDePreco(itemSemModelos(100), leituraSemModelos(10), BR, soQueda).tipo).toBe(
      'enviar',
    );
  });

  it('o teto vem ANTES da razão: um item que fere os dois lê `variacao-suspeita`', () => {
    // A 10 → 50 is +400 % (past the cap) AND leaves max/min at 50/10 = 5× (past BR's 4×).
    const d = decidirEnvioDePreco(
      itemComModelos([[MODELO_A, 50]]),
      leituraComModelos([lido(MODELO_A, 10), lido(MODELO_B, 10)]),
      BR,
      COM_TETO,
    );
    expect(d).toMatchObject({ tipo: 'falhar', motivo: M.variacaoSuspeita });
  });

  describe('os limites PADRÃO — só a QUEDA tem teto (`limitesDeVariacaoPreco()`, o ambiente ausente)', () => {
    beforeEach(() => {
      vi.stubEnv('SHOPEE_PRECO_MAX_ALTA_PCT', undefined);
      vi.stubEnv('SHOPEE_PRECO_MAX_QUEDA_PCT', undefined);
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    /** Um item simples, de `atual` para `alvo`, sob os limites que o ambiente dá. */
    const decidir = (alvo: number, atual: number, baixarPreco: boolean): DecisaoDePreco =>
      decidirEnvioDePreco(itemSemModelos(alvo), leituraSemModelos(atual), BR, {
        baixarPreco,
        limites: limitesDeVariacaoPreco(),
      });

    it('uma ALTA de qualquer tamanho é enviada — um centavo acima de +50 %, mais que o dobro, 100× —, com e sem `baixarPreco`', () => {
      for (const alvo of [15.01, 25, 1000]) {
        for (const baixarPreco of [false, true]) {
          expect(decidir(alvo, 10, baixarPreco), `${String(alvo)}/${String(baixarPreco)}`).toEqual(
            expect.objectContaining({
              tipo: 'enviar',
              priceList: [{ model_id: SHOPEE_PRECO_MODEL_ID_SEM_MODELO, original_price: alvo }],
            }),
          );
        }
      }
    });

    it('⚠️ PAR — a QUEDA continua com o teto de 50 %: exatamente −50 % passa, um centavo abaixo é `variacao-suspeita`', () => {
      expect(decidir(5, 10, true).tipo).toBe('enviar');
      expect(decidir(4.99, 10, true)).toMatchObject({
        tipo: 'falhar',
        motivo: M.variacaoSuspeita,
      });
    });

    it('QUASE-IGUAL — sem `baixarPreco` a mesma queda continua `preco-menor-bloqueado`: a guarda de redução fala antes do teto', () => {
      expect(decidir(4.99, 10, false)).toMatchObject({
        tipo: 'pular',
        motivo: M.precoMenorBloqueado,
      });
    });

    it('⚠️ PAR — `SHOPEE_PRECO_MAX_ALTA_PCT=50` traz o teto da alta de volta: +50 % passa, um centavo acima é recusado', () => {
      vi.stubEnv('SHOPEE_PRECO_MAX_ALTA_PCT', '50');
      expect(decidir(15, 10, false).tipo).toBe('enviar');
      expect(decidir(15.01, 10, false)).toMatchObject({
        tipo: 'falhar',
        motivo: M.variacaoSuspeita,
      });
    });

    it('sem teto de alta a RAZÃO continua julgando: um modelo que subiria além de 4× o irmão lê `razao-de-precos-excedida`', () => {
      const d = decidirEnvioDePreco(
        itemComModelos([[MODELO_A, 50]]),
        leituraComModelos([lido(MODELO_A, 10), lido(MODELO_B, 10)]),
        BR,
        { baixarPreco: false, limites: limitesDeVariacaoPreco() },
      );
      expect(d).toMatchObject({ tipo: 'falhar', motivo: M.razaoDePrecosExcedida });
    });
  });
});

/* -------------------------------------------------------------------------- */
/*                                 G7 — the ratio                              */
/* -------------------------------------------------------------------------- */

describe('G7 — a razão máx/mín entre as variações DEPOIS da escrita', () => {
  it('⚠️ PAR (M33) — BR, exatamente 4× (`40.00` / `10.00`) PASSA', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 40],
        [MODELO_B, 10],
      ]),
      leituraComModelos([lido(MODELO_A, 30), lido(MODELO_B, 9)]),
      BR,
      GUARDA,
    );
    expect(d.tipo).toBe('enviar');
  });

  it('⚠️ QUASE-IGUAL (M33) — BR, `40.01` / `10.00` RECUSA: só as linhas que iriam são `falha`, com `erp:`', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 40.01],
        [MODELO_B, 10],
        [MODELO_C, 20],
      ]),
      leituraComModelos([lido(MODELO_A, 30), lido(MODELO_B, 9), lido(MODELO_C, 20)]),
      BR,
      GUARDA,
    );
    expect(d).toMatchObject({
      tipo: 'falhar',
      motivo: M.razaoDePrecosExcedida,
      codigoErp: 'erp:razao-de-precos-excedida',
    });
    expect(resumo(d)).toEqual([
      [MODELO_A, 'falha', M.razaoDePrecosExcedida],
      [MODELO_B, 'falha', M.razaoDePrecosExcedida],
      [MODELO_C, 'pulado', M.precoIgual],
    ]);
  });

  it('⚠️ PAR (M34) — SG, exatamente 5× (`50.00` / `10.00`) PASSA; o MESMO par numa conta BR recusa', () => {
    const item = itemComModelos([
      [MODELO_A, 50],
      [MODELO_B, 10],
    ]);
    const leitura = leituraComModelos([lido(MODELO_A, 40, 'SGD'), lido(MODELO_B, 9, 'SGD')]);
    expect(decidirEnvioDePreco(item, leitura, SG, GUARDA).tipo).toBe('enviar');
    const br = leituraComModelos([lido(MODELO_A, 40), lido(MODELO_B, 9)]);
    expect(decidirEnvioDePreco(item, br, BR, GUARDA)).toMatchObject({
      tipo: 'falhar',
      motivo: M.razaoDePrecosExcedida,
    });
  });

  it('⚠️ QUASE-IGUAL (M34) — SG, `50.01` / `10.00` RECUSA', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 50.01],
        [MODELO_B, 10],
      ]),
      leituraComModelos([lido(MODELO_A, 40, 'SGD'), lido(MODELO_B, 9, 'SGD')]),
      SG,
      GUARDA,
    );
    expect(d).toMatchObject({ tipo: 'falhar', motivo: M.razaoDePrecosExcedida });
  });

  it('⚠️ a conta é em CENTAVOS inteiros: SG `1.80` / `0.36` (exatamente 5×) passa, onde `5 × 0.36` em ponto flutuante daria `1.7999999999999998`', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 1.8],
        [MODELO_B, 0.36],
      ]),
      leituraComModelos([lido(MODELO_A, 1, 'SGD'), lido(MODELO_B, 0.3, 'SGD')]),
      SG,
      SEM_GUARDA,
    );
    expect(d.tipo).toBe('enviar');
  });

  it('⚠️ PAR (M32, probe P11b) — um irmão NÃO enviado a `50` (igual) ao lado de um enviado a `10` RECUSA o item', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 50],
        [MODELO_B, 10],
      ]),
      leituraComModelos([lido(MODELO_A, 50), lido(MODELO_B, 12)]),
      BR,
      SEM_GUARDA,
    );
    expect(d).toMatchObject({ tipo: 'falhar', motivo: M.razaoDePrecosExcedida });
    expect(resumo(d)).toEqual([
      [MODELO_A, 'pulado', M.precoIgual],
      [MODELO_B, 'falha', M.razaoDePrecosExcedida],
    ]);
  });

  it('⚠️ QUASE-IGUAL (M32) — o mesmo irmão não enviado a `40` (dentro de 4×) deixa o enviado a `10` PASSAR', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 40],
        [MODELO_B, 10],
      ]),
      leituraComModelos([lido(MODELO_A, 40), lido(MODELO_B, 12)]),
      BR,
      SEM_GUARDA,
    );
    expect(d).toMatchObject({
      tipo: 'enviar',
      priceList: [{ model_id: MODELO_B, original_price: 10 }],
    });
  });

  it('⚠️ um modelo da Shopee SEM filho no ERP entra na razão pelo preço ATUAL', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([[MODELO_A, 10]]),
      leituraComModelos([lido(MODELO_A, 9), lido(MODELO_SOLTO, 45)]),
      BR,
      GUARDA,
    );
    expect(d).toMatchObject({ tipo: 'falhar', motivo: M.razaoDePrecosExcedida });
    expect(resumo(d)).toEqual([[MODELO_A, 'falha', M.razaoDePrecosExcedida]]);
  });

  it('um irmão BARRADO pela guarda de redução entra na razão pelo preço ATUAL, não pelo alvo', () => {
    // A: alvo 5 < atual 50 ⇒ barrado; entra a 50. B sobe para 12 ⇒ 50 / 12 > 4 ⇒ recusa.
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 5],
        [MODELO_B, 12],
      ]),
      leituraComModelos([lido(MODELO_A, 50), lido(MODELO_B, 11)]),
      BR,
      GUARDA,
    );
    expect(d).toMatchObject({ tipo: 'falhar', motivo: M.razaoDePrecosExcedida });
    expect(resumo(d)).toEqual([
      [MODELO_A, 'pulado', M.precoMenorBloqueado],
      [MODELO_B, 'falha', M.razaoDePrecosExcedida],
    ]);
  });

  it('um preço atual ILEGÍVEL fica FORA da razão, contado num aviso; os demais ainda são julgados', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([[MODELO_A, 12]]),
      leituraComModelos([lido(MODELO_A, 10), lido(MODELO_SOLTO, null), lido(MODELO_C, 20)]),
      BR,
      GUARDA,
    );
    expect(d.tipo).toBe('enviar');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toEqual({ itemId: ITEM, considerados: 2, ilegiveis: 1 });
  });

  it('um item SEM modelos tem um preço só e sempre passa a razão, sem aviso', () => {
    const d = decidirEnvioDePreco(itemSemModelos(999), leituraSemModelos(1), BR, SEM_GUARDA);
    expect(d.tipo).toBe('enviar');
    expect(warn).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */
/*                                 G8 — the body                               */
/* -------------------------------------------------------------------------- */

describe('G8 — o corpo do `update_price`', () => {
  it('⚠️ (M36) — item SEM modelos: exatamente `[{ model_id: 0, original_price }]`, com a chave `model_id` PRESENTE', () => {
    const d = decidirEnvioDePreco(itemSemModelos(12.34), leituraSemModelos(10), BR, GUARDA);
    expect(d.tipo).toBe('enviar');
    if (d.tipo !== 'enviar') return;
    expect(d.priceList).toEqual([{ model_id: 0, original_price: 12.34 }]);
    expect(Object.keys(d.priceList[0] ?? {})).toEqual(['model_id', 'original_price']);
  });

  it('⚠️ PAR (M35, probe P8) — com a constante LIGADA o corpo leva SÓ os modelos que mudam', () => {
    expect(PRICE_LIST_SO_A_DIFERENCA).toBe(true);
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 10],
        [MODELO_B, 13],
        [MODELO_C, 20],
      ]),
      leituraComModelos([lido(MODELO_A, 10), lido(MODELO_B, 12), lido(MODELO_C, 20)]),
      BR,
      GUARDA,
    );
    expect(d).toMatchObject({
      tipo: 'enviar',
      priceList: [{ model_id: MODELO_B, original_price: 13 }],
    });
    expect(resumo(d)).toEqual([
      [MODELO_A, 'pulado', M.precoIgual],
      [MODELO_B, 'enviado', null],
      [MODELO_C, 'pulado', M.precoIgual],
    ]);
  });

  it('⚠️ QUASE-IGUAL (constante VIRADA, pelo helper) — todo modelo vinculado VIVO vai; o que não muda vai pelo preço ATUAL', () => {
    // A igual, B sobe, C barrado (redução), D sem preço-alvo mas legível, E ausente, F atual ilegível.
    const MODELO_D = 2_000_458_805;
    const MODELO_E = 2_000_458_806;
    const MODELO_F = 2_000_458_807;
    const item = itemComModelos([
      [MODELO_A, 10],
      [MODELO_B, 13],
      [MODELO_C, 5],
      [MODELO_D, null],
      [MODELO_E, 11],
      [MODELO_F, 12],
    ]);
    const d = decidirEnvioDePreco(
      item,
      leituraComModelos([
        lido(MODELO_A, 10),
        lido(MODELO_B, 12),
        lido(MODELO_C, 9),
        lido(MODELO_D, 11),
        lido(MODELO_F, null),
      ]),
      BR,
      GUARDA,
    );
    expect(d.tipo).toBe('enviar');
    expect(montarCorpoDePreco(item, d.linhas, true)).toEqual([
      { model_id: MODELO_B, original_price: 13 },
    ]);
    expect(montarCorpoDePreco(item, d.linhas, false)).toEqual([
      { model_id: MODELO_A, original_price: 10 },
      { model_id: MODELO_B, original_price: 13 },
      // ⚠️ o barrado vai pelo ATUAL 9, NUNCA pelo alvo 5 que a guarda recusou
      { model_id: MODELO_C, original_price: 9 },
      { model_id: MODELO_D, original_price: 11 },
    ]);
  });

  it('a constante VIRADA não muda nada num item sem modelos (não há irmão a preservar)', () => {
    const item = itemSemModelos(12);
    const d = decidirEnvioDePreco(item, leituraSemModelos(10), BR, GUARDA);
    expect(montarCorpoDePreco(item, d.linhas, false)).toEqual([
      { model_id: SHOPEE_PRECO_MODEL_ID_SEM_MODELO, original_price: 12 },
    ]);
    // Uma linha `pulado` sem modelos nunca vira corpo, nem virada.
    const linhaPulada: LinhaModeloPreco = {
      modelId: SHOPEE_PRECO_MODEL_ID_SEM_MODELO,
      produtoId: 'p-ancora',
      varLinkDocId: null,
      precoAlvo: 10,
      precoAnterior: 10,
      resultado: 'pulado',
      motivo: M.precoIgual,
      codigo: null,
    };
    expect(montarCorpoDePreco(item, [linhaPulada], false)).toEqual([]);
  });

  it('virada, uma linha `modelo-ausente` nunca é preservada, mesmo trazendo um preço atual (não há o que preservar na Shopee)', () => {
    const ausente: LinhaModeloPreco = {
      modelId: MODELO_A,
      produtoId: 'p',
      varLinkDocId: 'v',
      precoAlvo: 12,
      precoAnterior: 10,
      resultado: 'pulado',
      motivo: M.modeloAusente,
      codigo: null,
    };
    expect(montarCorpoDePreco({ semModelos: false }, [ausente], false)).toEqual([]);
    expect(
      montarCorpoDePreco({ semModelos: false }, [{ ...ausente, motivo: M.precoIgual }], false),
    ).toEqual([{ model_id: MODELO_A, original_price: 10 }]);
  });

  it('uma linha `enviado` sem preço-alvo é uma decisão impossível: o helper LANÇA em vez de mandar um modelo sem preço', () => {
    const linha: LinhaModeloPreco = {
      modelId: MODELO_A,
      produtoId: 'p',
      varLinkDocId: 'v',
      precoAlvo: null,
      precoAnterior: 10,
      resultado: 'enviado',
      motivo: null,
      codigo: null,
    };
    expect(() => montarCorpoDePreco({ semModelos: false }, [linha], true)).toThrow(
      /sem preço-alvo/,
    );
  });
});

/* -------------------------------------------------------------------------- */
/*                          the row contract (S1 starts here)                  */
/* -------------------------------------------------------------------------- */

describe('as linhas: UMA por alvo, na MESMA ordem, qualquer que seja a decisão', () => {
  const item = itemComModelos([
    [MODELO_C, 20],
    [MODELO_A, 12],
    [MODELO_B, null],
  ]);
  // Leitura EMBARALHADA e com um modelo a mais: a ordem das linhas é a dos ALVOS.
  const base = [lido(MODELO_B, 10), lido(MODELO_SOLTO, 11), lido(MODELO_A, 10), lido(MODELO_C, 20)];
  const cenarios: readonly (readonly [string, LeituraDePreco, typeof BR, typeof GUARDA])[] = [
    ['pular (status)', leituraComModelos(base, { itemStatus: 'BANNED' }), BR, GUARDA],
    ['falhar (forma)', leituraComModelos(base, { temModelos: false }), BR, GUARDA],
    ['falhar (moeda)', leituraComModelos([...base, lido(MODELO_SOLTO, 1, 'USD')]), BR, GUARDA],
    ['pular (nada sobra)', leituraComModelos([lido(MODELO_A, 12), lido(MODELO_C, 20)]), BR, GUARDA],
    ['falhar (razão)', leituraComModelos([...base, lido(MODELO_SOLTO, 100)]), BR, GUARDA],
    ['enviar', leituraComModelos(base), BR, GUARDA],
  ];

  it.each(cenarios)('%s', (_nome, leitura, ctx, opts) => {
    const d = decidirEnvioDePreco(item, leitura, ctx, opts);
    expect(d.linhas.map((l) => [l.modelId, l.produtoId, l.varLinkDocId, l.precoAlvo])).toEqual(
      item.alvos.map((a) => [a.modelId, a.produtoId, a.varLinkDocId, a.precoAlvo]),
    );
    for (const l of d.linhas) {
      expect(l.codigo).toBeNull();
      expect(l.motivo === null).toBe(l.resultado === 'enviado');
    }
  });

  it('as seis decisões acima são mesmo seis tipos distintos (o cenário não é vácuo)', () => {
    const vistos = cenarios.map(([, leitura, ctx, opts]) => {
      const d = decidirEnvioDePreco(item, leitura, ctx, opts);
      return d.tipo === 'enviar' ? 'enviar' : `${d.tipo}:${d.motivo}`;
    });
    expect(vistos).toEqual([
      `pular:${M.anuncioBanido}`,
      `falhar:${M.formaDeModeloDivergente}`,
      `falhar:${M.moedaDivergente}`,
      `pular:${M.precoIgual}`,
      `falhar:${M.razaoDePrecosExcedida}`,
      'enviar',
    ]);
  });

  it('cada linha carrega o preço ATUAL do seu modelo, lido por `model_id` (o primeiro, se a leitura repetir)', () => {
    const d = decidirEnvioDePreco(
      itemComModelos([
        [MODELO_A, 12],
        [MODELO_B, 13],
      ]),
      leituraComModelos([lido(MODELO_B, 11), lido(MODELO_A, 10), lido(MODELO_A, 99)]),
      BR,
      GUARDA,
    );
    expect(d.linhas.map((l) => l.precoAnterior)).toEqual([10, 11]);
  });
});

/* -------------------------------------------------------------------------- */
/*              the PARTS — a body of more than one call's 50 models           */
/* -------------------------------------------------------------------------- */

describe('as PARTES — mais de 50 modelos vão em chamadas de até 50', () => {
  /** `n` modelos seguidos a partir de `inicio`, todos de `de` para `para`. */
  interface Faixa {
    readonly n: number;
    readonly de: number | null;
    readonly para: number | null;
  }
  const PRIMEIRO = 7_000_000_001;

  /** O item e a leitura de um anúncio montado por faixas de modelos iguais. */
  function anuncio(...faixas: readonly Faixa[]) {
    const linhas = faixas.flatMap((f) => Array.from({ length: f.n }, () => f));
    return {
      item: itemComModelos(linhas.map((f, i) => [PRIMEIRO + i, f.para] as const)),
      leitura: leituraComModelos(linhas.map((f, i) => lido(PRIMEIRO + i, f.de))),
    };
  }

  function decidir(a: ReturnType<typeof anuncio>, ctx: { moeda: string; multiplo: number } = BR) {
    return decidirEnvioDePreco(a.item, a.leitura, ctx, SEM_GUARDA);
  }

  function partesDe(d: DecisaoDePreco): number[][] {
    if (d.tipo !== 'enviar') throw new Error(`esperava enviar, veio ${d.tipo}`);
    return d.partes.map((p) => p.map((e) => e.model_id - PRIMEIRO));
  }

  /** O maior e o menor preço do anúncio depois de CADA parte, em ordem. */
  function razoesNoCaminho(a: ReturnType<typeof anuncio>, d: DecisaoDePreco): number[] {
    if (d.tipo !== 'enviar') throw new Error(`esperava enviar, veio ${d.tipo}`);
    const agora = new Map(a.leitura.modelos.map((m) => [m.modelId, m.precoAnterior]));
    return d.partes.map((parte) => {
      for (const e of parte) agora.set(e.model_id, e.original_price);
      const legiveis = [...agora.values()].filter((p): p is number => p !== null);
      return Math.max(...legiveis) / Math.min(...legiveis);
    });
  }

  it('⚠️ PAR — 50 modelos ⇒ UMA parte; QUASE-IGUAL — 51 ⇒ duas (50 + 1); 100 ⇒ duas de 50', () => {
    for (const [n, tamanhos] of [
      [50, [50]],
      [51, [50, 1]],
      [100, [50, 50]],
    ] as const) {
      const d = decidir(anuncio({ n, de: 10, para: 12 }));
      const partes = partesDe(d);
      expect(partes.map((p) => p.length)).toEqual(tamanhos);
      // Sem nada a proteger, o corte é o da fila: na ordem dos modelos, cada um UMA vez.
      expect(partes.flat()).toEqual(Array.from({ length: n }, (_, i) => i));
      expect(d.tipo === 'enviar' && d.priceList).toHaveLength(n);
    }
  });

  it('o que se divide é o CORPO, não o anúncio: 100 modelos com 50 mudando ⇒ UMA parte, só com os que mudam', () => {
    const d = decidir(anuncio({ n: 50, de: 10, para: 10 }, { n: 50, de: 10, para: 12 }));
    expect(partesDe(d)).toEqual([Array.from({ length: 50 }, (_, i) => 50 + i)]);
  });

  it('⚠️ a ORDEM protege a razão: subir 50 % uma família 1×–3× pelos CAROS primeiro passaria de 4× — os baratos vão antes', () => {
    const a = anuncio({ n: 50, de: 30, para: 45 }, { n: 50, de: 10, para: 15 });
    // O corte simples (os caros, que vêm primeiro) deixaria 45 ao lado de 10.
    expect(45 / 10).toBeGreaterThan(BR.multiplo);
    const d = decidir(a);
    expect(partesDe(d)[0]).toEqual(Array.from({ length: 50 }, (_, i) => 50 + i));
    expect(Math.max(...razoesNoCaminho(a, d))).toBeLessThanOrEqual(BR.multiplo);
  });

  it('⚠️ (espelho) baixar a mesma família: os CAROS vão antes', () => {
    const a = anuncio({ n: 50, de: 15, para: 10 }, { n: 50, de: 45, para: 30 });
    const d = decidir(a);
    expect(partesDe(d)[0]).toEqual(Array.from({ length: 50 }, (_, i) => 50 + i));
    expect(Math.max(...razoesNoCaminho(a, d))).toBeLessThanOrEqual(BR.multiplo);
  });

  it('⚠️ QUASE-IGUAL — tudo de 10 para 40 (exatamente 4×) tem ordem; para 40,01 NENHUMA serve ⇒ recusa ANTES da primeira chamada', () => {
    const cabe = anuncio({ n: 100, de: 10, para: 40 });
    const d = decidir(cabe);
    expect(partesDe(d).map((p) => p.length)).toEqual([50, 50]);
    expect(razoesNoCaminho(cabe, d)).toEqual([4, 1]);

    const naoCabe = decidir(anuncio({ n: 100, de: 10, para: 40.01 }));
    expect(naoCabe).toMatchObject({
      tipo: 'falhar',
      motivo: M.razaoDePrecosExcedida,
      codigoErp: 'erp:razao-de-precos-excedida',
    });
    expect(new Set(naoCabe.linhas.map((l) => `${l.resultado}/${String(l.motivo)}`))).toEqual(
      new Set([`falha/${M.razaoDePrecosExcedida}`]),
    );
  });

  it('PAR — o mesmo salto (10 → 40,01) em 50 modelos vai: numa chamada só não há meio do caminho', () => {
    expect(partesDe(decidir(anuncio({ n: 50, de: 10, para: 40.01 })))).toHaveLength(1);
  });

  it('⚠️ PAR/QUASE — o irmão que NÃO muda também conta no meio do caminho: 60 modelos de 5 para 10 vão ao lado de um parado a 20, e não ao lado de um a 20,01', () => {
    // O final (20,01 / 10) passa de longe; é a mistura (20,01 / 5) que não passa.
    const a = anuncio({ n: 1, de: 20, para: 20 }, { n: 60, de: 5, para: 10 });
    const d = decidir(a);
    expect(partesDe(d).map((p) => p.length)).toEqual([50, 10]);
    expect(Math.max(...razoesNoCaminho(a, d))).toBeLessThanOrEqual(BR.multiplo);
    expect(
      decidir(anuncio({ n: 1, de: 20.01, para: 20.01 }, { n: 60, de: 5, para: 10 })),
    ).toMatchObject({ tipo: 'falhar', motivo: M.razaoDePrecosExcedida });
  });

  it('o múltiplo é o da CONTA: 10 → 45 em 100 modelos não tem ordem no BR (4×) e tem em SG (5×)', () => {
    const emSg = anuncio({ n: 100, de: 10, para: 45 });
    const sgd = {
      ...emSg,
      leitura: {
        ...emSg.leitura,
        modelos: emSg.leitura.modelos.map((m) => ({ ...m, moeda: 'SGD' })),
      },
    };
    expect(decidir(emSg).tipo).toBe('falhar');
    expect(decidir(sgd, SG).tipo).toBe('enviar');
  });

  it('um preço atual ILEGÍVEL não prende a ordem (não há o que comparar), como na razão final', () => {
    const d = decidir(anuncio({ n: 60, de: null, para: 45 }, { n: 1, de: 45, para: 45 }));
    expect(partesDe(d).map((p) => p.length)).toEqual([50, 10]);
  });

  it('⛔ um KIT nativo nunca é dividido: `update_kit_item` leva o corpo inteiro', () => {
    const a = anuncio({ n: 60, de: 10, para: 12 });
    const d = decidirEnvioDePreco(a.item, { ...a.leitura, kit: true }, BR, GUARDA);
    expect(partesDe(d).map((p) => p.length)).toEqual([60]);
  });

  it('⚠️ os portões julgam o anúncio INTEIRO antes de dividir: UM modelo suspeito na segunda metade segura os 100', () => {
    const a = anuncio({ n: 99, de: 10, para: 12 }, { n: 1, de: 10, para: 4 });
    const d = decidirEnvioDePreco(a.item, a.leitura, BR, {
      baixarPreco: true,
      limites: { maxAltaPct: null, maxQuedaPct: 50 },
    });
    expect(d).toMatchObject({ tipo: 'falhar', motivo: M.variacaoSuspeita });
  });

  it('⚠️ EXATO — em anúncios pequenos sorteados, há ordem ⇔ a força bruta acha uma', () => {
    // Um gerador fixo: o mesmo sorteio em toda execução.
    let semente = 20_261_223;
    const sorteio = (n: number): number => {
      semente = (Math.imul(semente, 1_103_515_245) + 12_345) >>> 0;
      return (semente >>> 16) % n;
    };
    const PRECOS = [10, 15, 20, 30];
    const preco = (): number => PRECOS[sorteio(PRECOS.length)] ?? 10;
    // A família inteira muda de patamar junta: é isso que estreita o caminho.
    const ESCALAS = [0.25, 0.5, 1, 1.5, 2, 3];
    let comOrdem = 0;
    let semOrdem = 0;
    for (let caso = 0; caso < 400; caso += 1) {
      // Quatro blocos (25, 25, 25, 1..25) mudando juntos: a força bruta escolhe
      // quantos de cada bloco vão na primeira parte.
      const escala = ESCALAS[sorteio(ESCALAS.length)] ?? 1;
      const blocos = [25, 25, 25, 1 + sorteio(25)].map((n) => ({
        n,
        de: preco(),
        para: preco() * escala,
      }));
      const a = anuncio(...blocos);
      const corpo = a.item.alvos.map((alvo) => ({
        model_id: alvo.modelId,
        original_price: alvo.precoAlvo ?? 0,
      }));
      const total = corpo.length;
      const razao = (ps: readonly number[]) => Math.max(...ps) / Math.min(...ps);
      if (razao(blocos.map((b) => b.para)) > BR.multiplo) continue;

      // Para a razão só importa se o bloco fica TODO antes, TODO depois ou misto.
      let existe = false;
      const estados = ['antes', 'depois', 'misto'] as const;
      for (let k = 0; k < 81; k += 1) {
        const e = blocos.map((_, i) => estados[Math.floor(k / 3 ** i) % 3] ?? 'antes');
        // Um bloco de um modelo só não tem como ficar misto.
        if (blocos.some((b, i) => e[i] === 'misto' && b.n < 2)) continue;
        const vistos = blocos.flatMap((b, i) =>
          e[i] === 'antes' ? [b.de] : e[i] === 'depois' ? [b.para] : [b.de, b.para],
        );
        const minimo = blocos.reduce(
          (s, b, i) => s + (e[i] === 'depois' ? b.n : e[i] === 'misto' ? 1 : 0),
          0,
        );
        const maximo = blocos.reduce(
          (s, b, i) => s + (e[i] === 'depois' ? b.n : e[i] === 'misto' ? b.n - 1 : 0),
          0,
        );
        // A primeira parte leva entre `total − 50` e 50.
        if (Math.max(minimo, total - 50) > Math.min(maximo, 50)) continue;
        if (razao(vistos) <= BR.multiplo) existe = true;
      }

      const partes = repartirCorpoDePreco(corpo, a.leitura, BR.multiplo);
      expect(partes !== null, JSON.stringify(blocos)).toBe(existe);
      if (partes === null) {
        semOrdem += 1;
        continue;
      }
      comOrdem += 1;
      expect(partes.every((p) => p.length >= 1 && p.length <= 50)).toBe(true);
      expect(partes.flat().length).toBe(total);
      expect(new Set(partes.flat().map((p) => p.model_id)).size).toBe(total);
      const primeira = new Set((partes[0] ?? []).map((p) => p.model_id));
      const depoisDaPrimeira = a.item.alvos.map((alvo, i) =>
        primeira.has(alvo.modelId)
          ? (alvo.precoAlvo ?? 0)
          : (a.leitura.modelos[i]?.precoAnterior ?? 0),
      );
      expect(razao(depoisDaPrimeira), JSON.stringify(blocos)).toBeLessThanOrEqual(BR.multiplo);
    }
    // Os dois lados aconteceram muitas vezes: o teste não é vácuo.
    expect(comOrdem).toBeGreaterThan(30);
    expect(semOrdem).toBeGreaterThan(30);
  });

  describe('parteCabeNaRazao — a pergunta ENTRE duas chamadas', () => {
    const leitura = leituraComModelos([lido(1, 10), lido(2, 10), lido(3, 10)]);
    const parte = [{ model_id: 3, original_price: 41 }];

    it('⚠️ PAR/QUASE — o modelo 1 aceito a 20 e o 2 a 20 ⇒ cabe; o 2 RECUSADO (segue a 10) ⇒ 41 não cabe', () => {
      expect(
        parteCabeNaRazao(
          leitura,
          parte,
          new Map([
            [1, [20]],
            [2, [20]],
          ]),
          4,
        ),
      ).toBe(true);
      expect(
        parteCabeNaRazao(
          leitura,
          parte,
          new Map([
            [1, [20]],
            [2, [10]],
          ]),
          4,
        ),
      ).toBe(false);
    });

    it('⚠️ um modelo SEM RESPOSTA conta pelos DOIS preços que pode ter: o pior deles decide', () => {
      expect(
        parteCabeNaRazao(
          leitura,
          parte,
          new Map([
            [1, [20]],
            [2, [20, 10]],
          ]),
          4,
        ),
      ).toBe(false);
      expect(
        parteCabeNaRazao(
          leitura,
          parte,
          new Map([
            [1, [20]],
            [2, [20, null]],
          ]),
          4,
        ),
      ).toBe(true);
    });

    it('quem nenhuma parte levou conta pelo preço da LEITURA', () => {
      expect(parteCabeNaRazao(leitura, parte, new Map([[1, [20]]]), 4)).toBe(false);
    });
  });
});

/* -------------------------------------------------------------------------- */
/*                               the ERP code, purity                          */
/* -------------------------------------------------------------------------- */

describe('o código `erp:` e a pureza do módulo', () => {
  it('PAR — uma grafia só, `erp:<motivo>`', () => {
    expect(codigoDoErpDePreco(M.razaoDePrecosExcedida)).toBe('erp:razao-de-precos-excedida');
    expect(codigoDoErpDePreco(M.moedaDivergente)).toBe('erp:moeda-divergente');
  });

  it('⚠️ não importa a operação de escrita nem o escritor de vínculos — o dry run do CLI reusa esta decisão', () => {
    const imports = FONTE.split('\n').filter((l) => /^import\b/.test(l) || /from '/.test(l));
    expect(imports.join('\n')).not.toMatch(/linkPreco|enviarPreco|verificacaoPreco|leitorDeBase/);
    expect(FONTE).not.toMatch(/updatePrice|firebase|@delfrance\/data/);
    // Tipos da leitura e do plano entram só como TIPO (apagados na compilação).
    expect(FONTE).toMatch(/import type \{ LeituraDePreco, ModeloLido \} from '\.\/leituraPreco';/);
    expect(FONTE).toMatch(/import type \{ AlvoDeModelo, ItemDePreco \} from '\.\/planoPreco';/);
  });
});
