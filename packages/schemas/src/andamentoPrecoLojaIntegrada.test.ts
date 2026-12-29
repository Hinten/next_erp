/** The progress of a Loja Integrada "Atualizar preços" request: the defaults two writers rely on. */
import { describe, expect, it } from 'vitest';
import * as barrel from './index';
import {
  CAUSA_DESCARTE_PRECO_LI,
  DESFECHO_ENVIO_ATUALIZACAO_LI,
  SITUACAO_ATUALIZACAO_PRECO_LI,
  atualizacaoPrecoLiSchema,
  atualizacaoPrecoLiTerminou,
  causaDescartePrecoLiSchema,
  contagemEnvioPrecoLiSchema,
  desfechoEnvioAtualizacaoLiSchema,
  respostaAndamentoAtualizacaoPrecoLiSchema,
  situacaoAtualizacaoPrecoLiSchema,
} from './andamentoPrecoLojaIntegrada';
import { expiraEmApos } from './shared/ttl';

const expiraEm = expiraEmApos(1_800_000_000_000, 30);

it('is exported by the barrel, and the named members are the enums’', () => {
  expect(barrel.atualizacaoPrecoLiSchema).toBe(atualizacaoPrecoLiSchema);
  expect(Object.values(CAUSA_DESCARTE_PRECO_LI)).toEqual(causaDescartePrecoLiSchema.options);
  expect(Object.values(DESFECHO_ENVIO_ATUALIZACAO_LI)).toEqual(
    desfechoEnvioAtualizacaoLiSchema.options,
  );
  expect(Object.values(SITUACAO_ATUALIZACAO_PRECO_LI)).toEqual(
    situacaoAtualizacaoPrecoLiSchema.options,
  );
});

describe('the stored documents', () => {
  it('a request alone reads as not begun, not dropped, with no total', () => {
    expect(
      atualizacaoPrecoLiSchema.parse({ contaId: 'C1', pedidoEmMs: 1_800_000_000_000, expiraEm }),
    ).toMatchObject({
      iniciadaEmMs: null,
      descarteCausa: null,
      aEnviar: null,
      interrompida: false,
    });
  });

  it('every outcome has its field in the counter, 0 until one is counted', () => {
    const lida = contagemEnvioPrecoLiSchema.parse({
      contaId: 'C1',
      atualizadaEmMs: 1_800_000_000_000,
      expiraEm,
    });
    for (const desfecho of desfechoEnvioAtualizacaoLiSchema.options) expect(lida[desfecho]).toBe(0);
  });
});

it('only a finished or dropped request ends: a stopped one may come back', () => {
  expect(situacaoAtualizacaoPrecoLiSchema.options.filter(atualizacaoPrecoLiTerminou)).toEqual([
    'concluida',
    'descartada',
  ]);
});

it('the answer to "nothing recorded" is an explicit null', () => {
  expect(respostaAndamentoAtualizacaoPrecoLiSchema.parse({ atualizacao: null })).toEqual({
    atualizacao: null,
  });
  expect(respostaAndamentoAtualizacaoPrecoLiSchema.safeParse({}).success).toBe(false);
});
