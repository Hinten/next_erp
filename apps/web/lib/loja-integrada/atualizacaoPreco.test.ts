import { FirebaseError } from 'firebase/app';
import { describe, expect, it, vi } from 'vitest';
import { CODIGO_ERRO_LI } from '@delfrance/schemas';

/**
 * The copy of "Atualizar preços na loja" (master plan step 13, PR 13-g): the failure
 * ladder in both subclass orders, and what the dialog may and may not claim.
 */

vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: null }) }));

const {
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
  LojaIntegradaClientRespostaInvalidaError,
  LojaIntegradaClientTempoEsgotadoError,
  mensagemHttpLojaIntegrada,
} = await import('./client');
const { MENSAGEM_SESSAO_NAO_CONFIRMADA_LI, MENSAGEM_SESSAO_RECUSADA_LI } = await import('./erros');
const {
  AVISO_PEDIDO_PODE_BAIXAR_LI,
  DESCRICAO_PERMITIR_BAIXAR_LI,
  MENSAGEM_BACKEND_SEM_ATUALIZACAO_PRECO_LI,
  MENSAGEM_PEDIDO_INCERTO_PRECO_LI,
  PARAGRAFOS_ATUALIZACAO_PRECO_LI,
  descreverFalhaAtualizacaoPrecoLi,
} = await import('./atualizacaoPreco');

/** Written out, never imported: the copy must not go back to a bare "repeating is safe". */
const INCERTA =
  'Não foi possível confirmar a atualização: ela pode ter entrado na fila. Repetir com a mesma ' +
  'opção é seguro; se você trocar a opção, a primeira atualização ainda pode valer.';

const http = (status: number, code: string | null, mensagem = 'Frase do backend.') =>
  new LojaIntegradaClientHttpError(mensagem, status, code);

describe('descreverFalhaAtualizacaoPrecoLi — an outcome nobody can confirm', () => {
  it.each([
    [
      'a 2xx this build cannot read, narrowed BEFORE its HTTP parent',
      new LojaIntegradaClientRespostaInvalidaError('formato', 202, ['mensagem']),
    ],
    ['a codeless 500', http(500, null)],
    ['a codeless 503 (the platform, not the route)', http(503, null)],
    ['a 503 with a code this build does not know', http(503, 'LI_CODIGO_FUTURO')],
    ['the deadline', new LojaIntegradaClientTempoEsgotadoError()],
    ['the network', new LojaIntegradaClientNetworkError(new TypeError('Failed to fetch'))],
  ])('⭐ %s is the uncertain copy, whole', (_caso, erro) => {
    expect(descreverFalhaAtualizacaoPrecoLi(erro)).toBe(INCERTA);
  });
});

describe('descreverFalhaAtualizacaoPrecoLi — the backend said nothing was queued', () => {
  it.each([
    [503, CODIGO_ERRO_LI.precoDesligado],
    [503, CODIGO_ERRO_LI.tarefasDesligadas],
    [503, CODIGO_ERRO_LI.chamadasDesligadas],
    [409, CODIGO_ERRO_LI.reconcileEmAndamento],
    [409, CODIGO_ERRO_LI.precoDrenando],
    [409, CODIGO_ERRO_LI.contaSemTabelaNormal],
    [409, CODIGO_ERRO_LI.contaSemDeposito],
    [404, CODIGO_ERRO_LI.contaNaoEncontrada],
    [409, 'LI_CODIGO_FUTURO'],
  ])('a %i %s shows the backend’s own sentence', (status, code) => {
    expect(descreverFalhaAtualizacaoPrecoLi(http(status, code))).toBe('Frase do backend.');
  });
});

describe('descreverFalhaAtualizacaoPrecoLi — no code, no request, not ours', () => {
  it('a codeless 404 is a backend older than the route', () => {
    expect(descreverFalhaAtualizacaoPrecoLi(http(404, null))).toBe(
      MENSAGEM_BACKEND_SEM_ATUALIZACAO_PRECO_LI,
    );
  });

  it('a codeless 401 is the session, a codeless 403 the permission: two different sentences', () => {
    const semSessao = descreverFalhaAtualizacaoPrecoLi(
      http(401, null, mensagemHttpLojaIntegrada(401)),
    );
    const semPermissao = descreverFalhaAtualizacaoPrecoLi(
      http(403, null, mensagemHttpLojaIntegrada(403)),
    );
    expect(semSessao).toBe(MENSAGEM_SESSAO_RECUSADA_LI);
    expect(semPermissao).toBe('Sem permissão para esta operação no backend da Loja Integrada.');
  });

  it('a session token that cannot be read is the session copy: no request left', () => {
    expect(
      descreverFalhaAtualizacaoPrecoLi(new FirebaseError('auth/network-request-failed', 'x')),
    ).toBe(MENSAGEM_SESSAO_NAO_CONFIRMADA_LI);
  });

  it.each([new TypeError('boom'), new DOMException('x', 'AbortError'), 'texto', null])(
    'anything else (%s) is null: not a failure of the call',
    (erro) => {
      expect(descreverFalhaAtualizacaoPrecoLi(erro)).toBeNull();
    },
  );
});

describe('the dialog’s paragraphs', () => {
  const texto = PARAGRAFOS_ATUALIZACAO_PRECO_LI.join(' ');

  it.each([
    ['the SAVED tabelas are used', 'pelas tabelas de preço já salvas na conta.'],
    ['a re-point already starts a run', 'Trocar a tabela já inicia uma conferência: espere ela'],
    [
      'a price or promotion set by hand may be replaced',
      'Preços e promoções alterados no painel da Loja Integrada podem ser substituídos pelos do ERP.',
    ],
    ['the store’s custo stays', 'O custo que está na loja é mantido.'],
    [
      'the run is global, stock included',
      'passa também pelas outras contas ativas e pelo estoque, quando ele está ligado.',
    ],
    ['the sends are slow', 'Os envios saem um de cada vez e podem levar horas;'],
    [
      'a repeat may be refused meanwhile',
      'até terminarem, uma nova atualização pode ser recusada.',
    ],
  ])('say that %s', (_fato, frase) => {
    expect(texto).toContain(frase);
  });

  it('⭐ the FIRST one says this request alone makes nothing cheaper without the option', () => {
    expect(PARAGRAFOS_ATUALIZACAO_PRECO_LI[0]).toBe(
      'Sem a opção abaixo, esta atualização não deixa nenhum produto mais barato na loja.',
    );
  });

  it('the option’s own line names both things it allows, promotions included, for this request alone', () => {
    expect(DESCRICAO_PERMITIR_BAIXAR_LI).toBe(
      'Vale só para esta atualização: preços menores e promoções novas ou menores do ERP também ' +
        'podem ser enviados.',
    );
  });

  it('never call the request a "pedido": on this channel that is a sales order', () => {
    const copia = [
      texto,
      DESCRICAO_PERMITIR_BAIXAR_LI,
      AVISO_PEDIDO_PODE_BAIXAR_LI,
      MENSAGEM_PEDIDO_INCERTO_PRECO_LI,
    ].join(' ');
    expect(copia).not.toMatch(/\bpedidos?\b/i);
  });

  it('promise no outcome and name no number', () => {
    expect(texto).not.toMatch(/ser(á|ão) (baixad|enviad|substituíd)/);
    expect(texto).not.toMatch(/\d/);
  });
});
