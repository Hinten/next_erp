import { describe, expect, it } from 'vitest';
import { FirebaseError } from 'firebase/app';
import { CODIGO_ERRO_LI } from '@delfrance/schemas';

import {
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
  LojaIntegradaClientRespostaInvalidaError,
  LojaIntegradaClientTempoEsgotadoError,
} from './client';
import {
  classificarFalhaLi,
  codigoDaFalhaLi,
  descreverFalhaCredencialLi,
  descreverFalhaStatusLi,
  MENSAGEM_SESSAO_NAO_CONFIRMADA_LI,
  MENSAGEM_SESSAO_RECUSADA_LI,
} from './erros';

/**
 * The copy and the token-field policy, keyed on the backend's `code`.
 *
 * The plan's table (section 7) is the spec, and every row is asserted as a
 * PAIR where it matters: the status a code shares with another code must not
 * decide the outcome. Two 422s — refused and malformed — clear the token; a
 * third 422 — a refused date — keeps it. Two 409s — another conta's token and a
 * changed credential — do the opposite of each other.
 */

function http(
  status: number,
  code: string | null,
  extras: { statusLi?: number | null; campos?: readonly string[] } = {},
): InstanceType<typeof LojaIntegradaClientHttpError> {
  return new LojaIntegradaClientHttpError(
    `mensagem do backend ${String(status)}`,
    status,
    code,
    extras,
  );
}

function descrever(err: unknown) {
  const f = descreverFalhaCredencialLi(err);
  if (f === null) throw new Error('esperava uma falha descrita');
  return f;
}

describe('descreverFalhaCredencialLi — the token field policy (plan section 7)', () => {
  it.each([
    ['LI_TOKEN_RECUSADO', 422, CODIGO_ERRO_LI.tokenRecusado],
    ['LI_TOKEN_INVALIDO', 422, CODIGO_ERRO_LI.tokenInvalido],
    ['LI_TOKEN_DE_OUTRA_CONTA', 409, CODIGO_ERRO_LI.tokenDeOutraConta],
    ['LI_CHAMADAS_DESLIGADAS', 503, CODIGO_ERRO_LI.chamadasDesligadas],
  ])('%s CLEARS the token', (_nome, status, code) => {
    expect(descrever(http(status, code)).manterToken).toBe(false);
  });

  it.each([
    ['LI_VALIDACAO_INCONCLUSIVA', 502, CODIGO_ERRO_LI.validacaoInconclusiva],
    ['LI_VALIDADE_INVALIDA', 422, CODIGO_ERRO_LI.validadeInvalida],
    ['LI_VALIDADE_PASSADA', 422, CODIGO_ERRO_LI.validadePassada],
    ['LI_VALIDADE_DISTANTE', 422, CODIGO_ERRO_LI.validadeDistante],
    ['LI_CREDENCIAL_ALTERADA', 409, CODIGO_ERRO_LI.credencialAlterada],
    ['LI_CREDENCIAL_INVALIDA', 409, CODIGO_ERRO_LI.credencialInvalida],
    ['LI_ESTACIONAMENTO_EM_CONFLITO', 503, CODIGO_ERRO_LI.estacionamentoEmConflito],
  ])('%s KEEPS the token', (_nome, status, code) => {
    expect(descrever(http(status, code)).manterToken).toBe(true);
  });

  it('⭐ a network failure KEEPS it — resending the same token is the point', () => {
    expect(descrever(new LojaIntegradaClientNetworkError(new TypeError('x'))).manterToken).toBe(
      true,
    );
  });

  it('⭐ near miss on the SAME status: 422 recusado clears, 422 validade keeps', () => {
    // A status-keyed implementation gives these the same answer.
    expect(descrever(http(422, CODIGO_ERRO_LI.tokenRecusado)).manterToken).toBe(false);
    expect(descrever(http(422, CODIGO_ERRO_LI.validadePassada)).manterToken).toBe(true);
  });

  it('⭐ near miss on 409: another conta clears, a changed credential keeps', () => {
    expect(descrever(http(409, CODIGO_ERRO_LI.tokenDeOutraConta)).manterToken).toBe(false);
    expect(descrever(http(409, CODIGO_ERRO_LI.credencialAlterada)).manterToken).toBe(true);
  });

  it('⭐ near miss on 503: the read switch off clears and stays put; a park conflict keeps and re-reads', () => {
    const desligadas = descrever(http(503, CODIGO_ERRO_LI.chamadasDesligadas));
    expect(desligadas).toMatchObject({
      manterToken: false,
      recarregarStatus: false,
      cor: 'orange',
    });
    const conflito = descrever(http(503, CODIGO_ERRO_LI.estacionamentoEmConflito));
    expect(conflito).toMatchObject({ manterToken: true, recarregarStatus: true, cor: 'yellow' });
    // And neither is the uncoded 5xx, which cannot know whether the write landed.
    expect(descrever(http(503, null)).mensagem).toContain('pode ou não ter sido salvo');
    expect(desligadas.mensagem).not.toContain('pode ou não ter sido salvo');
  });

  it('a 499 (the request was interrupted) keeps the token — nothing was saved', () => {
    expect(descrever(http(499, null)).manterToken).toBe(true);
  });

  it('a 2xx this build cannot read CLEARS it — the write most likely landed', () => {
    const f = descrever(new LojaIntegradaClientRespostaInvalidaError('formato', 200, ['x']));
    expect(f.manterToken).toBe(false);
    expect(f.recarregarStatus).toBe(true);
  });

  it('an unrecognised code and status clears it (the hygiene default)', () => {
    expect(descrever(http(418, 'LI_ALGO_NOVO')).manterToken).toBe(false);
  });
});

describe('descreverFalhaCredencialLi — where the copy goes', () => {
  it.each([
    CODIGO_ERRO_LI.validadeInvalida,
    CODIGO_ERRO_LI.validadePassada,
    CODIGO_ERRO_LI.validadeDistante,
  ])('%s goes on the date field', (code) => {
    expect(descrever(http(422, code)).campo).toBe('expiraEm');
  });

  it('a token verdict goes in the panel, not on the date field', () => {
    expect(descrever(http(422, CODIGO_ERRO_LI.tokenRecusado)).campo).toBeNull();
  });
});

describe('descreverFalhaCredencialLi — re-reading the status', () => {
  it.each([
    CODIGO_ERRO_LI.credencialAlterada,
    CODIGO_ERRO_LI.credencialAusente,
    CODIGO_ERRO_LI.credencialInvalida,
  ])('%s re-reads it — the stored credential differs from the screen', (code) => {
    expect(descrever(http(409, code)).recarregarStatus).toBe(true);
  });

  it('⭐ a refused or malformed token does NOT — a re-read would swallow a concurrent save', () => {
    // Re-reading after a failure that wrote nothing would quietly adopt a
    // version another operator wrote, and the next save would overwrite their
    // token with no 409. Only failures that SAY the state differs re-read.
    expect(descrever(http(422, CODIGO_ERRO_LI.tokenRecusado)).recarregarStatus).toBe(false);
    expect(descrever(http(422, CODIGO_ERRO_LI.tokenInvalido)).recarregarStatus).toBe(false);
    expect(descrever(http(502, CODIGO_ERRO_LI.validacaoInconclusiva)).recarregarStatus).toBe(false);
    expect(descrever(new LojaIntegradaClientNetworkError()).recarregarStatus).toBe(false);
  });

  it('an uncoded 5xx re-reads it — the write may have landed before the failure', () => {
    expect(descrever(http(500, null)).recarregarStatus).toBe(true);
  });
});

describe('descreverFalhaCredencialLi — the words', () => {
  it('a refusal names Loja Integrada’s own status, and says nothing was saved', () => {
    const f = descrever(http(422, CODIGO_ERRO_LI.tokenRecusado, { statusLi: 401 }));
    expect(f.mensagem).toContain('recusou este token (HTTP 401)');
    expect(f.mensagem).toContain('Nada foi salvo');
  });

  it('a malformed token says nothing was even SENT — the opposite advice to a refusal', () => {
    const f = descrever(http(422, CODIGO_ERRO_LI.tokenInvalido));
    expect(f.mensagem).toContain('Nada foi enviado à Loja Integrada');
    expect(f.mensagem).not.toContain('recusou');
  });

  it('an inconclusive validation says to try again', () => {
    const f = descrever(http(502, CODIGO_ERRO_LI.validacaoInconclusiva, { statusLi: 503 }));
    expect(f.mensagem).toContain('(HTTP 503)');
    expect(f.mensagem).toContain('Tente de novo');
    expect(f.cor).toBe('yellow');
  });

  it('a changed credential says the screen was reloaded', () => {
    expect(descrever(http(409, CODIGO_ERRO_LI.credencialAlterada)).mensagem).toContain(
      'foi recarregada',
    );
  });

  it('an unreadable credential names the paths and the remedy', () => {
    const f = descrever(
      http(409, CODIGO_ERRO_LI.credencialInvalida, { campos: ['reconexaoPendente.status'] }),
    );
    expect(f.mensagem).toContain('reconexaoPendente.status');
    expect(f.mensagem).toContain('Remova o token');
  });

  it('the read switch off: copy true before AND after the cutover, and nothing was sent', () => {
    const f = descrever(http(503, CODIGO_ERRO_LI.chamadasDesligadas));
    // After the window the same code answers a mis-set switch (`ON`, ` on`,
    // `true`), so the copy may not name the migration as the only reason.
    expect(f.mensagem).toContain(
      'estão desligadas neste backend: até a migração para este sistema, ou por configuração',
    );
    expect(f.mensagem).toContain('Se a migração já ocorreu, avise o suporte');
    expect(f.mensagem).not.toMatch(/desligadas? até a migração/);
    expect(f.mensagem).toContain('Nada foi enviado à Loja Integrada nem salvo');
    expect(f.mensagem).not.toContain('Tente de novo');
    expect(f.campo).toBeNull();
  });

  it('a missing credential on a renewal asks for a save', () => {
    expect(descrever(http(409, CODIGO_ERRO_LI.credencialAusente)).mensagem).toContain(
      'Salve um Personal Token',
    );
  });

  it('a 403 says permission, never the backend’s auth wording about "token"', () => {
    // verifyCaller's 401 text says "Token inválido ou expirado" about the
    // FIREBASE token — read next to a Personal Token field it would send the
    // operator after the wrong token.
    const f = descrever(http(403, null));
    expect(f.mensagem).toContain('permissão');
    expect(descrever(http(401, null)).mensagem).toContain('sessão');
  });

  it('a FirebaseError (the ID token could not be read) is described, not rethrown', () => {
    const f = descrever(new FirebaseError('auth/network-request-failed', 'x'));
    expect(f.mensagem).toContain('sessão');
  });
});

describe('descreverFalhaCredencialLi — every code the credential routes answer has its own copy', () => {
  /**
   * The two codes only the step-3 flows answer (the context loader refuses an
   * inactive or parked conta; the credential routes deliberately do not). A
   * NEW code fails this test until it gets copy here or a line in this set.
   */
  const SO_DOS_FLUXOS = new Set<string>([
    CODIGO_ERRO_LI.contaInativa,
    CODIGO_ERRO_LI.reconexaoPendente,
  ]);

  /**
   * The codes only the pedidos routes answer (step 15: the label routing and
   * the paid re-check). The credential panel never receives them; their copy
   * belongs to the gates that call those routes, keyed on the same codes.
   */
  const SO_DAS_ROTAS_DE_PEDIDO = new Set<string>([
    CODIGO_ERRO_LI.pedidoNaoEncontrado,
    CODIGO_ERRO_LI.pedidoAusenteNaLoja,
    CODIGO_ERRO_LI.pedidoDivergente,
    CODIGO_ERRO_LI.limiteDeChamadas,
    CODIGO_ERRO_LI.tempoEsgotadoLoja,
    CODIGO_ERRO_LI.lojaIndisponivel,
    CODIGO_ERRO_LI.rotaEmConflito,
  ]);

  /**
   * The codes only the catalogue routes answer (step 10: the category, brand
   * and grade reads). The credential panel never calls those routes; their copy
   * belongs to the variation linker's own describer, keyed on the same codes.
   */
  const SO_DAS_ROTAS_DO_CATALOGO = new Set<string>([
    CODIGO_ERRO_LI.gradeAusenteNaLoja,
    CODIGO_ERRO_LI.catalogoExcedeLimite,
    CODIGO_ERRO_LI.recursoNaoPermitido,
  ]);

  /**
   * The codes only the product import routes answer (step 9: start, status,
   * cancel). The credential panel never calls those routes; their copy belongs
   * to the import screen's own describer, keyed on the same codes.
   */
  const SO_DAS_ROTAS_DA_IMPORTACAO = new Set<string>([
    CODIGO_ERRO_LI.importacaoEmAndamento,
    CODIGO_ERRO_LI.importacaoNaoEncontrada,
    CODIGO_ERRO_LI.importacaoEncerrada,
    CODIGO_ERRO_LI.importacaoEmConflito,
  ]);

  /**
   * The codes the stock routes answer (step 12: the manual push and the
   * operator's reconcile). Since step 13 the price routes answer all but
   * `estoqueDesligado` too. The credential panel calls neither family; the copy
   * belongs to each push's provider and to the price dialog, keyed on the same
   * codes or showing the backend's own sentence.
   */
  const SO_DAS_ROTAS_DE_ESTOQUE = new Set<string>([
    CODIGO_ERRO_LI.estoqueDesligado,
    CODIGO_ERRO_LI.tarefasDesligadas,
    CODIGO_ERRO_LI.reconcileEmAndamento,
    CODIGO_ERRO_LI.contaSemDeposito,
    CODIGO_ERRO_LI.selecaoExcedeLimite,
  ]);

  /**
   * The codes only the price routes answer (step 13: the manual push and
   * "Atualizar preços"). The credential panel never calls those routes; their
   * refusals always carry the backend's own sentence, which the price screens
   * show as it is.
   */
  const SO_DAS_ROTAS_DE_PRECO = new Set<string>([
    CODIGO_ERRO_LI.precoDesligado,
    CODIGO_ERRO_LI.contaSemTabelaNormal,
    CODIGO_ERRO_LI.precoDrenando,
  ]);

  /**
   * The codes only the listing routes answer (step 11: publish, pause and resume,
   * the card's read and the unlink). The credential panel never calls them; their refusals
   * always carry the backend's own sentence.
   */
  const SO_DAS_ROTAS_DO_ANUNCIO = new Set<string>([
    CODIGO_ERRO_LI.anuncioDesligado,
    CODIGO_ERRO_LI.anuncioEmAndamento,
    CODIGO_ERRO_LI.fichaDesatualizada,
    CODIGO_ERRO_LI.anuncioRecusado,
    CODIGO_ERRO_LI.anuncioNaoIniciado,
    CODIGO_ERRO_LI.anuncioEmConflito,
    CODIGO_ERRO_LI.anuncioIlegivel,
    CODIGO_ERRO_LI.produtoNaoEncontrado,
  ]);

  it.each(
    Object.values(CODIGO_ERRO_LI).filter(
      (c) =>
        !SO_DOS_FLUXOS.has(c) &&
        !SO_DAS_ROTAS_DE_PEDIDO.has(c) &&
        !SO_DAS_ROTAS_DO_CATALOGO.has(c) &&
        !SO_DAS_ROTAS_DA_IMPORTACAO.has(c) &&
        !SO_DAS_ROTAS_DE_ESTOQUE.has(c) &&
        !SO_DAS_ROTAS_DE_PRECO.has(c) &&
        !SO_DAS_ROTAS_DO_ANUNCIO.has(c),
    ),
  )('%s is described by its code, never by the backend sentence', (code) => {
    // The status is one no branch keys on, so only the code can pick the copy.
    expect(descrever(http(418, code)).mensagem).not.toBe('mensagem do backend 418');
  });

  it('near-miss: a code without copy falls back to the backend sentence', () => {
    expect(descrever(http(418, CODIGO_ERRO_LI.contaInativa)).mensagem).toBe(
      'mensagem do backend 418',
    );
  });
});

describe('descreverFalhaCredencialLi — rule 6', () => {
  it('⭐ returns null for an error it does not know, so the panel RETHROWS it', () => {
    expect(descreverFalhaCredencialLi(new Error('qualquer'))).toBeNull();
    expect(descreverFalhaCredencialLi(new TypeError('bug'))).toBeNull();
    expect(descreverFalhaCredencialLi('texto')).toBeNull();
  });

  it('narrows RESPOSTA_INVALIDA before its base class — it is not an ordinary failure', () => {
    // Base-first would read code 'RESPOSTA_INVALIDA' through the switch's
    // default and fall to the status branch: a 200 would get the generic
    // message and NO re-read.
    const f = descrever(new LojaIntegradaClientRespostaInvalidaError('formato x', 200, ['x']));
    expect(f.mensagem).toBe('formato x');
    expect(f.recarregarStatus).toBe(true);
  });
});

describe('descreverFalhaStatusLi — the status read', () => {
  it('a network failure is repeatable', () => {
    expect(descreverFalhaStatusLi(new LojaIntegradaClientNetworkError())).toEqual({
      mensagem: 'Não foi possível contatar o backend da Loja Integrada.',
      repetivel: true,
    });
  });

  it('an unreadable stored credential is NOT repeatable, and points at "Remover token"', () => {
    const f = descreverFalhaStatusLi(
      http(409, CODIGO_ERRO_LI.credencialInvalida, { campos: ['(raiz)'] }),
    );
    expect(f.repetivel).toBe(false);
    expect(f.mensagem).toContain('Remova o token');
  });

  it('a 5xx is repeatable; a 4xx and a 501 are not', () => {
    expect(descreverFalhaStatusLi(http(503, null)).repetivel).toBe(true);
    expect(descreverFalhaStatusLi(http(404, CODIGO_ERRO_LI.contaNaoEncontrada)).repetivel).toBe(
      false,
    );
    expect(descreverFalhaStatusLi(http(501, null)).repetivel).toBe(false);
  });

  it('a 2xx this build cannot read is not repeatable', () => {
    expect(
      descreverFalhaStatusLi(new LojaIntegradaClientRespostaInvalidaError('m', 200, [])).repetivel,
    ).toBe(false);
  });

  it('is TOTAL — an unknown error still gets copy', () => {
    expect(descreverFalhaStatusLi(new Error('x'))).toEqual({
      mensagem: 'Não foi possível consultar a credencial desta conta.',
      repetivel: false,
    });
  });
});

describe('classificarFalhaLi', () => {
  const ANTIGO = 'este backend não tem a rota';
  const doClique = { codigosCertos: new Set(['LI_CERTO']), backendAntigo: ANTIGO };
  const daLeitura = { codigosCertos: 'todos', backendAntigo: ANTIGO } as const;
  const certo = (mensagem: string) => ({ tipo: 'certo', mensagem });
  const INCERTO = { tipo: 'incerto' };

  it.each<[string, unknown, object, object]>([
    // [case, error, of a click that knows `LI_CERTO`, of a read]
    [
      'a 2xx nobody could read, although it is an HTTP error',
      new LojaIntegradaClientRespostaInvalidaError('formato', 200, ['x']),
      INCERTO,
      INCERTO,
    ],
    [
      'a 5xx with a known code',
      http(503, 'LI_CERTO'),
      certo('mensagem do backend 503'),
      certo('mensagem do backend 503'),
    ],
    ['a 5xx with another code', http(503, 'LI_OUTRO'), INCERTO, certo('mensagem do backend 503')],
    ['a 500 with no code', http(500, null), INCERTO, INCERTO],
    [
      'a 499 with no code: below the 5xx line',
      http(499, null),
      certo('mensagem do backend 499'),
      certo('mensagem do backend 499'),
    ],
    ['a 404 with no code', http(404, null), certo(ANTIGO), certo(ANTIGO)],
    [
      'a 404 with a code',
      http(404, 'LI_OUTRO'),
      certo('mensagem do backend 404'),
      certo('mensagem do backend 404'),
    ],
    [
      'a 401 with no code',
      http(401, null),
      certo(MENSAGEM_SESSAO_RECUSADA_LI),
      certo(MENSAGEM_SESSAO_RECUSADA_LI),
    ],
    [
      'a 401 with a code',
      http(401, 'LI_OUTRO'),
      certo('mensagem do backend 401'),
      certo('mensagem do backend 401'),
    ],
    [
      'a 403 with no code',
      http(403, null),
      certo('mensagem do backend 403'),
      certo('mensagem do backend 403'),
    ],
    [
      'a 409 whose code nobody listed',
      http(409, 'LI_OUTRO'),
      certo('mensagem do backend 409'),
      certo('mensagem do backend 409'),
    ],
    ['the network', new LojaIntegradaClientNetworkError(new TypeError('x')), INCERTO, INCERTO],
    ['our own deadline', new LojaIntegradaClientTempoEsgotadoError(), INCERTO, INCERTO],
    [
      'the session, before any request',
      new FirebaseError('auth/network-request-failed', 'x'),
      certo(MENSAGEM_SESSAO_NAO_CONFIRMADA_LI),
      certo(MENSAGEM_SESSAO_NAO_CONFIRMADA_LI),
    ],
  ])('%s', (_caso, err, noClique, naLeitura) => {
    expect(classificarFalhaLi(err, doClique)).toEqual(noClique);
    expect(classificarFalhaLi(err, daLeitura)).toEqual(naLeitura);
  });

  it.each([new Error('bug'), new TypeError('bug'), 'texto', null])(
    'not a failure of the call (%s) ⇒ null, for the caller to rethrow',
    (err) => {
      expect(classificarFalhaLi(err, doClique)).toBeNull();
      expect(classificarFalhaLi(err, daLeitura)).toBeNull();
    },
  );
});

describe('codigoDaFalhaLi', () => {
  it('reads the code of an HTTP error, null for anything else', () => {
    expect(codigoDaFalhaLi(http(409, CODIGO_ERRO_LI.credencialInvalida))).toBe(
      'LI_CREDENCIAL_INVALIDA',
    );
    expect(codigoDaFalhaLi(new LojaIntegradaClientNetworkError())).toBeNull();
    expect(codigoDaFalhaLi(null)).toBeNull();
  });
});
