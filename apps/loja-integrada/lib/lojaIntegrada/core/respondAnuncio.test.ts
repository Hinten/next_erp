/**
 * The listing routes' own answers in `respond.ts` (master plan step 11): status, code, sentence and
 * keys, whole, read as the web reads them (the shared envelope drops an unknown key, so the raw keys
 * are asserted too).
 */
import { describe, expect, it } from 'vitest';
import {
  CODIGO_ERRO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  MENSAGEM_INICIO_ANUNCIO_LI,
  type RecusaAnuncioLi,
  erroContaLojaIntegradaSchema,
} from '@delfrance/schemas';

import {
  respostaAlvoInvalido,
  respostaAnuncioDeVariacao,
  respostaAnuncioDesligado,
  respostaAnuncioEmAndamento,
  respostaAnuncioEmConflito,
  respostaAnuncioIlegivel,
  respostaAnuncioNaoIniciado,
  respostaAnuncioRecusado,
  respostaDesvinculoParcial,
  respostaFichaDesatualizada,
  respostaIdDeProdutoInvalido,
  respostaProdutoNaoEncontrado,
} from './respond';

const FICHA_EM = 1_800_025_200_000;

/** The raw body, which must also parse whole as the shared envelope. */
async function lida(res: Response) {
  const corpo: unknown = await res.json();
  expect(erroContaLojaIntegradaSchema.parse(corpo)).toEqual(corpo);
  return { status: res.status, corpo };
}

const SEM_NOME: RecusaAnuncioLi = {
  codigo: CODIGO_RECUSA_ANUNCIO_LI.nomeVazio,
  produtoId: 'prod-pai',
  params: { rotulo: 'SKU-A' },
  mensagem: 'SKU-A está sem nome.',
};
const SEM_SKU: RecusaAnuncioLi = {
  codigo: CODIGO_RECUSA_ANUNCIO_LI.skuVazio,
  produtoId: 'prod-filho-1',
  params: { rotulo: 'Variação A' },
  mensagem: 'Variação A está sem SKU.',
};

describe('the listing routes’ answers', () => {
  it.each([
    [
      'the listing valve off',
      respostaAnuncioDesligado(),
      503,
      CODIGO_ERRO_LI.anuncioDesligado,
      'O envio de anúncios da Loja Integrada está desligado neste backend (até a migração, ou por configuração). Nada foi enviado nem salvo.',
    ],
    [
      'a running job',
      respostaAnuncioEmAndamento(),
      409,
      CODIGO_ERRO_LI.anuncioEmAndamento,
      MENSAGEM_INICIO_ANUNCIO_LI.emAndamento,
    ],
    [
      'a write that kept losing',
      respostaAnuncioEmConflito(),
      503,
      CODIGO_ERRO_LI.anuncioEmConflito,
      MENSAGEM_INICIO_ANUNCIO_LI.emConflito,
    ],
    [
      'an unlink that stopped halfway: the same code, its own sentence',
      respostaDesvinculoParcial(),
      503,
      CODIGO_ERRO_LI.anuncioEmConflito,
      MENSAGEM_INICIO_ANUNCIO_LI.desvinculoParcial,
    ],
    [
      'a document that does not read',
      respostaAnuncioIlegivel(),
      500,
      CODIGO_ERRO_LI.anuncioIlegivel,
      MENSAGEM_INICIO_ANUNCIO_LI.documentoIlegivel,
    ],
    [
      'a malformed produto id',
      respostaIdDeProdutoInvalido(),
      400,
      CODIGO_ERRO_LI.idInvalido,
      'Id de produto inválido.',
    ],
    [
      'a produto that is not there',
      respostaProdutoNaoEncontrado(),
      404,
      CODIGO_ERRO_LI.produtoNaoEncontrado,
      'Produto não encontrado. Ele pode ter sido excluído: atualize a página.',
    ],
  ])(
    '%s: its status, its code, its sentence and nothing else',
    async (_caso, res, status, code, error) => {
      expect(await lida(res)).toEqual({ status, corpo: { error, code } });
    },
  );

  it('an unlink that names a variation of another produto: told in words, and the field by its path', async () => {
    expect(await lida(respostaAlvoInvalido())).toEqual({
      status: 400,
      corpo: {
        error:
          'Uma das variações escolhidas não é deste produto. Nada foi desvinculado: recarregue a página e escolha de novo.',
        code: CODIGO_ERRO_LI.corpoInvalido,
        issues: ['alvo'],
      },
    });
  });

  it('a job that could not be queued: the sentence the document stores, with the saved card’s stamp', async () => {
    expect(await lida(respostaAnuncioNaoIniciado(FICHA_EM))).toEqual({
      status: 503,
      corpo: {
        error: 'Não foi possível começar. Tente de novo.',
        code: CODIGO_ERRO_LI.anuncioNaoIniciado,
        fichaEm: FICHA_EM,
      },
    });
  });

  it.each([FICHA_EM, null])(
    'a stale card: the stored stamp is sent, %s included',
    async (fichaEm) => {
      expect(await lida(respostaFichaDesatualizada(fichaEm))).toEqual({
        status: 409,
        corpo: {
          error: MENSAGEM_INICIO_ANUNCIO_LI.fichaDesatualizada,
          code: CODIGO_ERRO_LI.fichaDesatualizada,
          fichaEm,
        },
      });
    },
  );
});

describe('a refused produto', () => {
  it('one refusal is told by its own sentence; its params stay in the backend', async () => {
    expect(await lida(respostaAnuncioRecusado([SEM_NOME], FICHA_EM))).toEqual({
      status: 422,
      corpo: {
        error: 'SKU-A está sem nome.',
        code: CODIGO_ERRO_LI.anuncioRecusado,
        recusas: [
          {
            codigo: CODIGO_RECUSA_ANUNCIO_LI.nomeVazio,
            produtoId: 'prod-pai',
            mensagem: 'SKU-A está sem nome.',
          },
        ],
        fichaEm: FICHA_EM,
      },
    });
  });

  it('two refusals ⇒ the general sentence, and both in the list, in order', async () => {
    expect(await lida(respostaAnuncioRecusado([SEM_NOME, SEM_SKU], FICHA_EM))).toEqual({
      status: 422,
      corpo: {
        error: 'O produto não foi enviado. Corrija os itens da lista e envie de novo.',
        code: CODIGO_ERRO_LI.anuncioRecusado,
        recusas: [
          {
            codigo: CODIGO_RECUSA_ANUNCIO_LI.nomeVazio,
            produtoId: 'prod-pai',
            mensagem: 'SKU-A está sem nome.',
          },
          {
            codigo: CODIGO_RECUSA_ANUNCIO_LI.skuVazio,
            produtoId: 'prod-filho-1',
            mensagem: 'Variação A está sem SKU.',
          },
        ],
        fichaEm: FICHA_EM,
      },
    });
  });

  it('a variation where the main product was meant: the refusal names it, and no stamp', async () => {
    const mensagem = 'Esta é uma variação. Abra o produto principal e faça isso por lá.';
    expect(await lida(respostaAnuncioDeVariacao('prod-filho-1'))).toEqual({
      status: 422,
      corpo: {
        error: mensagem,
        code: CODIGO_ERRO_LI.anuncioRecusado,
        recusas: [
          { codigo: CODIGO_RECUSA_ANUNCIO_LI.naoERaiz, produtoId: 'prod-filho-1', mensagem },
        ],
      },
    });
  });

  it('⚠️ NEAR-MISS: a refusal that saved nothing leaves `fichaEm` out, never a null', async () => {
    const { corpo } = await lida(respostaAnuncioRecusado([SEM_NOME], null));
    expect(Object.keys(corpo as object).sort()).toEqual(['code', 'error', 'recusas']);
  });
});
