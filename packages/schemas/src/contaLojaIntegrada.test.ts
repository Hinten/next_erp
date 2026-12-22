import { describe, expect, it } from 'vitest';
import {
  CODIGO_ERRO_LI,
  LIMIAR_AVISO_TOKEN_LI_DIAS,
  MAX_TOKEN_LI,
  SITUACAO_VALIDADE_TOKEN_LI,
  VALIDADE_TOKEN_LI_MAX_DIAS,
  corpoRenovarValidadeLiSchema,
  corpoSalvarCredencialLiSchema,
  diasParaExpirarLi,
  erroContaLojaIntegradaSchema,
  janelaDeValidadeTokenLi,
  respostaCredencialLojaIntegradaSchema,
  respostaRemocaoCredencialLiSchema,
  situacaoValidadeTokenLi,
  statusContaLojaIntegradaSchema,
} from './contaLojaIntegrada';
import * as barrel from './index';

const HORA_MS = 60 * 60 * 1000;
const DIA_MS = 24 * HORA_MS;

/** 2026-10-08T15:00:00Z — noon in São Paulo (UTC−3). */
const MEIO_DIA_SP = Date.UTC(2026, 9, 8, 15, 0, 0);
/** 23:59:59 São Paulo on the SAME civil day. */
const FIM_DO_DIA_SP = Date.UTC(2026, 9, 9, 2, 59, 59);

describe('diasParaExpirarLi', () => {
  it('floors: 23:59:59 at noon on the same day is 0 days, never 1', () => {
    expect(diasParaExpirarLi(FIM_DO_DIA_SP, MEIO_DIA_SP)).toBe(0);
  });

  it('counts whole days, and goes negative past the expiry', () => {
    expect(diasParaExpirarLi(FIM_DO_DIA_SP + 30 * DIA_MS, MEIO_DIA_SP)).toBe(30);
    expect(diasParaExpirarLi(FIM_DO_DIA_SP + 31 * DIA_MS, MEIO_DIA_SP)).toBe(31);
    // One second past the expiry is already the first negative day.
    expect(diasParaExpirarLi(FIM_DO_DIA_SP, FIM_DO_DIA_SP + 1000)).toBe(-1);
  });

  it('near-miss: Math.round would read 12h left as 1 day', () => {
    expect(diasParaExpirarLi(MEIO_DIA_SP + 12 * HORA_MS, MEIO_DIA_SP)).toBe(0);
    expect(diasParaExpirarLi(MEIO_DIA_SP + 23 * HORA_MS, MEIO_DIA_SP)).toBe(0);
  });
});

describe('situacaoValidadeTokenLi', () => {
  it('31 → ok, 30 → expirando, 0 → expirando, −1 → vencido', () => {
    expect(situacaoValidadeTokenLi(31)).toBe(SITUACAO_VALIDADE_TOKEN_LI.ok);
    expect(situacaoValidadeTokenLi(30)).toBe(SITUACAO_VALIDADE_TOKEN_LI.expirando);
    expect(situacaoValidadeTokenLi(0)).toBe(SITUACAO_VALIDADE_TOKEN_LI.expirando);
    expect(situacaoValidadeTokenLi(-1)).toBe(SITUACAO_VALIDADE_TOKEN_LI.vencido);
  });

  it('pins the two constants the routes and the panel share', () => {
    expect(LIMIAR_AVISO_TOKEN_LI_DIAS).toBe(30);
    expect(VALIDADE_TOKEN_LI_MAX_DIAS).toBe(120);
  });

  it('never answers nao-expira from a day count — only a stored null means it', () => {
    expect(SITUACAO_VALIDADE_TOKEN_LI.naoExpira).toBe('nao-expira');
    for (const dias of [Number.MAX_SAFE_INTEGER, 10_000, 31, 0, -10_000]) {
      expect(situacaoValidadeTokenLi(dias), String(dias)).not.toBe(
        SITUACAO_VALIDADE_TOKEN_LI.naoExpira,
      );
    }
  });
});

const STATUS = {
  configurado: true,
  expiraEm: '2026-12-31',
  diasParaExpirar: 84,
  situacaoValidade: 'ok',
  atualizadoEmMs: 1_790_000_000_000,
  versaoCredencialUs: 1_790_000_000_123_456,
  reconexaoPendente: null,
};

describe('statusContaLojaIntegradaSchema', () => {
  it('parses the configured shape and the all-null "não configurado" shape', () => {
    expect(statusContaLojaIntegradaSchema.parse(STATUS)).toEqual(STATUS);
    const vazio = {
      configurado: false,
      expiraEm: null,
      diasParaExpirar: null,
      situacaoValidade: null,
      atualizadoEmMs: null,
      versaoCredencialUs: null,
      reconexaoPendente: null,
    };
    expect(statusContaLojaIntegradaSchema.parse(vazio)).toEqual(vazio);
  });

  it('parses a configured token that does not expire: no date, no count, nao-expira', () => {
    const semValidade = {
      ...STATUS,
      expiraEm: null,
      diasParaExpirar: null,
      situacaoValidade: 'nao-expira',
    };
    expect(statusContaLojaIntegradaSchema.parse(semValidade)).toEqual(semValidade);
  });

  it('tolerates an unknown key (a later field is additive) and strips it', () => {
    const r = statusContaLojaIntegradaSchema.safeParse({ ...STATUS, campoFuturo: 1 });
    expect(r.success).toBe(true);
    expect(r.success && 'campoFuturo' in r.data).toBe(false);
  });

  it('refuses a non-civil date and a status other than 401/403', () => {
    expect(
      statusContaLojaIntegradaSchema.safeParse({ ...STATUS, expiraEm: '31/12/2026' }).success,
    ).toBe(false);
    expect(
      statusContaLojaIntegradaSchema.safeParse({
        ...STATUS,
        reconexaoPendente: { desdeMs: 1, status: 400 },
      }).success,
    ).toBe(false);
  });

  it('never carries the ref of a parked credential: the field is stripped', () => {
    const r = statusContaLojaIntegradaSchema.parse({
      ...STATUS,
      reconexaoPendente: { desdeMs: 1, status: 401, refCredencial: 'x' },
    });
    expect(r.reconexaoPendente).toEqual({ desdeMs: 1, status: 401 });
  });

  it('the write answer adds reconexaoResolvida and requires it', () => {
    expect(
      respostaCredencialLojaIntegradaSchema.parse({ ...STATUS, reconexaoResolvida: true })
        .reconexaoResolvida,
    ).toBe(true);
    expect(respostaCredencialLojaIntegradaSchema.safeParse(STATUS).success).toBe(false);
  });
});

describe('janelaDeValidadeTokenLi', () => {
  it('today (São Paulo) to today + 120 days, both civil dates', () => {
    expect(janelaDeValidadeTokenLi(MEIO_DIA_SP)).toEqual({
      desde: '2026-10-08',
      ate: '2027-02-05',
    });
  });

  it('near-miss: 23:30 in São Paulo is already tomorrow in UTC, and today is still São Paulo’s', () => {
    // 2026-10-09T02:30Z — the 9th in UTC, still the 8th in São Paulo.
    const tardeSp = Date.UTC(2026, 9, 9, 2, 30, 0);
    expect(new Date(tardeSp).toISOString().slice(0, 10)).toBe('2026-10-09');
    expect(janelaDeValidadeTokenLi(tardeSp).desde).toBe('2026-10-08');
    // One hour later São Paulo reaches midnight, and the window moves.
    expect(janelaDeValidadeTokenLi(tardeSp + 60 * 60 * 1000).desde).toBe('2026-10-09');
  });

  it('crosses a leap day by the calendar', () => {
    // 2027-11-01 + 120 days = 2028-02-29.
    const r = janelaDeValidadeTokenLi(Date.UTC(2027, 10, 1, 15, 0, 0));
    expect(r).toEqual({ desde: '2027-11-01', ate: '2028-02-29' });
  });
});

describe('corpoSalvarCredencialLiSchema', () => {
  const corpo = { token: 'abc', expiraEm: '2026-12-31', versaoEsperada: null };

  it('trims the token at both ends — and only there', () => {
    expect(corpoSalvarCredencialLiSchema.parse({ ...corpo, token: '  abc\n' }).token).toBe('abc');
    // Near-miss: an inner space is kept; the package refuses it as malformed.
    expect(corpoSalvarCredencialLiSchema.parse({ ...corpo, token: 'a bc' }).token).toBe('a bc');
  });

  it('refuses an empty or blank token, and one past MAX_TOKEN_LI', () => {
    expect(corpoSalvarCredencialLiSchema.safeParse({ ...corpo, token: '' }).success).toBe(false);
    expect(corpoSalvarCredencialLiSchema.safeParse({ ...corpo, token: ' \n\t' }).success).toBe(
      false,
    );
    expect(
      corpoSalvarCredencialLiSchema.safeParse({ ...corpo, token: 'x'.repeat(MAX_TOKEN_LI) })
        .success,
    ).toBe(true);
    expect(
      corpoSalvarCredencialLiSchema.safeParse({ ...corpo, token: 'x'.repeat(MAX_TOKEN_LI + 1) })
        .success,
    ).toBe(false);
  });

  it('versaoEsperada: null or a non-negative integer; never negative, fractional or absent', () => {
    expect(corpoSalvarCredencialLiSchema.safeParse(corpo).success).toBe(true);
    expect(
      corpoSalvarCredencialLiSchema.safeParse({ ...corpo, versaoEsperada: 1_790_000_000_123_456 })
        .success,
    ).toBe(true);
    for (const v of [-1, 1.5, '1', undefined]) {
      expect(
        corpoSalvarCredencialLiSchema.safeParse({ ...corpo, versaoEsperada: v }).success,
        String(v),
      ).toBe(false);
    }
  });

  it('is strict, and leaves the date to the route (any string passes here)', () => {
    expect(corpoSalvarCredencialLiSchema.safeParse({ ...corpo, extra: 1 }).success).toBe(false);
    expect(corpoSalvarCredencialLiSchema.safeParse({ ...corpo, expiraEm: '31/12' }).success).toBe(
      true,
    );
  });

  it('expiraEm null is "o token não expira", kept as null', () => {
    expect(corpoSalvarCredencialLiSchema.parse({ ...corpo, expiraEm: null }).expiraEm).toBeNull();
  });

  it('⚠️ NEAR-MISS: a body that FORGETS expiraEm is refused, never read as "não expira"', () => {
    const { expiraEm: _omitida, ...semData } = corpo;
    expect(corpoSalvarCredencialLiSchema.safeParse(semData).success).toBe(false);
    expect(corpoSalvarCredencialLiSchema.safeParse({ ...corpo, expiraEm: undefined }).success).toBe(
      false,
    );
  });
});

describe('corpoRenovarValidadeLiSchema', () => {
  it('requires a version — there is always a stored token to renew', () => {
    expect(
      corpoRenovarValidadeLiSchema.safeParse({ expiraEm: '2026-12-31', versaoEsperada: 7 }).success,
    ).toBe(true);
    expect(
      corpoRenovarValidadeLiSchema.safeParse({ expiraEm: '2026-12-31', versaoEsperada: null })
        .success,
    ).toBe(false);
  });

  it('expiraEm null switches the stored token to "não expira"; a forgotten one is refused', () => {
    expect(
      corpoRenovarValidadeLiSchema.parse({ expiraEm: null, versaoEsperada: 7 }).expiraEm,
    ).toBeNull();
    expect(corpoRenovarValidadeLiSchema.safeParse({ versaoEsperada: 7 }).success).toBe(false);
  });

  it('is strict: a token in a renewal body is refused, never ignored', () => {
    expect(
      corpoRenovarValidadeLiSchema.safeParse({
        expiraEm: '2026-12-31',
        versaoEsperada: 7,
        token: 'abc',
      }).success,
    ).toBe(false);
  });
});

describe('the other answers', () => {
  it('the removal answer is exactly { ok: true }', () => {
    expect(respostaRemocaoCredencialLiSchema.parse({ ok: true })).toEqual({ ok: true });
    expect(respostaRemocaoCredencialLiSchema.safeParse({ ok: false }).success).toBe(false);
  });

  it('the error envelope parses the bare and the validation shapes, and an unknown code', () => {
    expect(erroContaLojaIntegradaSchema.parse({ error: 'x', code: 'LI_X' })).toEqual({
      error: 'x',
      code: 'LI_X',
    });
    expect(
      erroContaLojaIntegradaSchema.parse({
        error: 'recusado',
        code: CODIGO_ERRO_LI.tokenRecusado,
        status: 401,
        correlationId: 'c-1',
      }),
    ).toMatchObject({ status: 401, correlationId: 'c-1' });
    expect(
      erroContaLojaIntegradaSchema.parse({
        error: 'x',
        code: CODIGO_ERRO_LI.corpoInvalido,
        issues: ['token'],
      }).issues,
    ).toEqual(['token']);
    expect(erroContaLojaIntegradaSchema.safeParse({ error: 'x' }).success).toBe(false);
  });
});

describe('CODIGO_ERRO_LI', () => {
  it('every code is unique and LI_-prefixed', () => {
    const codigos = Object.values(CODIGO_ERRO_LI);
    expect(new Set(codigos).size).toBe(codigos.length);
    for (const c of codigos) expect(c).toMatch(/^LI_[A-Z_]+$/);
  });

  it('the read switch has its own wire code: the panel keys its copy on it, and an older browser on the status', () => {
    // Two 503s with opposite advice: a park conflict clears on a retry, the
    // read switch only at the cutover. The wire string is the contract.
    expect(CODIGO_ERRO_LI.chamadasDesligadas).toBe('LI_CHAMADAS_DESLIGADAS');
    expect(CODIGO_ERRO_LI.chamadasDesligadas).not.toBe(CODIGO_ERRO_LI.estacionamentoEmConflito);
  });

  it('the pedidos routes’ codes are pinned to their wire strings (step 15, #1825)', () => {
    // The web's two decision tables key on these strings — a block, a confirm or a
    // retry each — so a rename here changes what an operator is allowed to do.
    expect({
      pedidoNaoEncontrado: CODIGO_ERRO_LI.pedidoNaoEncontrado,
      pedidoAusenteNaLoja: CODIGO_ERRO_LI.pedidoAusenteNaLoja,
      pedidoDivergente: CODIGO_ERRO_LI.pedidoDivergente,
      limiteDeChamadas: CODIGO_ERRO_LI.limiteDeChamadas,
      tempoEsgotadoLoja: CODIGO_ERRO_LI.tempoEsgotadoLoja,
      lojaIndisponivel: CODIGO_ERRO_LI.lojaIndisponivel,
      rotaEmConflito: CODIGO_ERRO_LI.rotaEmConflito,
    }).toEqual({
      pedidoNaoEncontrado: 'LI_PEDIDO_NAO_ENCONTRADO',
      pedidoAusenteNaLoja: 'LI_PEDIDO_AUSENTE_NA_LOJA',
      pedidoDivergente: 'LI_PEDIDO_DIVERGENTE',
      limiteDeChamadas: 'LI_LIMITE_DE_CHAMADAS',
      tempoEsgotadoLoja: 'LI_TEMPO_ESGOTADO_LOJA',
      lojaIndisponivel: 'LI_LOJA_INDISPONIVEL',
      rotaEmConflito: 'LI_ROTA_EM_CONFLITO',
    });
  });

  it('the catalogue routes’ codes are pinned to their wire strings (step 10, #1821)', () => {
    // The web keys its tables and the linker's copy on these strings; a rename
    // here changes what an operator is told.
    expect({
      gradeAusenteNaLoja: CODIGO_ERRO_LI.gradeAusenteNaLoja,
      catalogoExcedeLimite: CODIGO_ERRO_LI.catalogoExcedeLimite,
      recursoNaoPermitido: CODIGO_ERRO_LI.recursoNaoPermitido,
    }).toEqual({
      gradeAusenteNaLoja: 'LI_GRADE_AUSENTE_NA_LOJA',
      catalogoExcedeLimite: 'LI_CATALOGO_EXCEDE_LIMITE',
      recursoNaoPermitido: 'LI_RECURSO_NAO_PERMITIDO',
    });
  });

  it('the product import routes’ codes are pinned to their wire strings (step 9, #1820)', () => {
    expect({
      importacaoEmAndamento: CODIGO_ERRO_LI.importacaoEmAndamento,
      importacaoNaoEncontrada: CODIGO_ERRO_LI.importacaoNaoEncontrada,
      importacaoEncerrada: CODIGO_ERRO_LI.importacaoEncerrada,
      importacaoEmConflito: CODIGO_ERRO_LI.importacaoEmConflito,
    }).toEqual({
      importacaoEmAndamento: 'LI_IMPORTACAO_EM_ANDAMENTO',
      importacaoNaoEncontrada: 'LI_IMPORTACAO_NAO_ENCONTRADA',
      importacaoEncerrada: 'LI_IMPORTACAO_ENCERRADA',
      importacaoEmConflito: 'LI_IMPORTACAO_EM_CONFLITO',
    });
  });

  it('⚠️ NEAR-MISS: a cancel that lost its write (retry the cancel) is not a colliding START (attach to the running job)', () => {
    expect(CODIGO_ERRO_LI.importacaoEmConflito).not.toBe(CODIGO_ERRO_LI.importacaoEmAndamento);
    expect(CODIGO_ERRO_LI.importacaoEmConflito).not.toBe(CODIGO_ERRO_LI.rotaEmConflito);
  });

  it('⚠️ NEAR-MISS: a running import (attach to it) is not a finished one (nothing to cancel)', () => {
    // Both are 409s from the import routes; the web attaches on the first and only reloads on
    // the second.
    expect(CODIGO_ERRO_LI.importacaoEmAndamento).not.toBe(CODIGO_ERRO_LI.importacaoEncerrada);
  });

  it('the envelope carries the running jobId, and an envelope without it still parses', () => {
    expect(
      erroContaLojaIntegradaSchema.parse({
        error: 'x',
        code: CODIGO_ERRO_LI.importacaoEmAndamento,
        jobId: 'job1',
      }).jobId,
    ).toBe('job1');
    expect(
      erroContaLojaIntegradaSchema.parse({ error: 'x', code: CODIGO_ERRO_LI.corpoInvalido }).jobId,
    ).toBeUndefined();
  });

  it('⚠️ NEAR-MISS: a grade missing from the store is not an order missing from it', () => {
    // Both are 409s that point at the conta's credential, but the advice differs:
    // an order cannot vanish, a grade can be deleted in the painel.
    expect(CODIGO_ERRO_LI.gradeAusenteNaLoja).not.toBe(CODIGO_ERRO_LI.pedidoAusenteNaLoja);
    // A refused list parks nothing; a refused token does.
    expect(CODIGO_ERRO_LI.recursoNaoPermitido).not.toBe(CODIGO_ERRO_LI.reconexaoPendente);
    // A list longer than the ceiling is never "the store is down".
    expect(CODIGO_ERRO_LI.catalogoExcedeLimite).not.toBe(CODIGO_ERRO_LI.lojaIndisponivel);
  });

  it('⚠️ NEAR-MISS: the three 503s stay distinct — a retry, a retry, and "off until the cutover"', () => {
    const tresCodigos = [
      CODIGO_ERRO_LI.rotaEmConflito,
      CODIGO_ERRO_LI.limiteDeChamadas,
      CODIGO_ERRO_LI.chamadasDesligadas,
    ];
    expect(new Set(tresCodigos).size).toBe(3);
    expect(CODIGO_ERRO_LI.rotaEmConflito).not.toBe(CODIGO_ERRO_LI.estacionamentoEmConflito);
  });

  it('the stock routes’ codes are pinned to their wire strings (step 12, PR 12-h)', () => {
    // The web's stock provider keys its rows on these strings: a whole-request "not attempted"
    // for the valves, a conta-level limit row for the cap.
    expect({
      estoqueDesligado: CODIGO_ERRO_LI.estoqueDesligado,
      tarefasDesligadas: CODIGO_ERRO_LI.tarefasDesligadas,
      reconcileEmAndamento: CODIGO_ERRO_LI.reconcileEmAndamento,
      contaSemDeposito: CODIGO_ERRO_LI.contaSemDeposito,
      selecaoExcedeLimite: CODIGO_ERRO_LI.selecaoExcedeLimite,
    }).toEqual({
      estoqueDesligado: 'LI_ESTOQUE_DESLIGADO',
      tarefasDesligadas: 'LI_TAREFAS_DESLIGADAS',
      reconcileEmAndamento: 'LI_RECONCILE_EM_ANDAMENTO',
      contaSemDeposito: 'LI_CONTA_SEM_DEPOSITO',
      selecaoExcedeLimite: 'LI_SELECAO_EXCEDE_LIMITE',
    });
  });

  it('⚠️ NEAR-MISS: the stock valve, the Cloud Tasks valve and the read switch are three 503s with three causes', () => {
    const tres = [
      CODIGO_ERRO_LI.estoqueDesligado,
      CODIGO_ERRO_LI.tarefasDesligadas,
      CODIGO_ERRO_LI.chamadasDesligadas,
    ];
    expect(new Set(tres).size).toBe(3);
    // A running reconcile (wait for it) is not a running import (attach to it).
    expect(CODIGO_ERRO_LI.reconcileEmAndamento).not.toBe(CODIGO_ERRO_LI.importacaoEmAndamento);
    // A selection over the push's cap is not a catalogue list over the read's.
    expect(CODIGO_ERRO_LI.selecaoExcedeLimite).not.toBe(CODIGO_ERRO_LI.catalogoExcedeLimite);
  });

  it('the price routes’ codes are pinned to their wire strings (step 13, PR 13-g), each its own cause', () => {
    // The web's price provider and the "Atualizar preços" action key on these strings.
    expect({
      precoDesligado: CODIGO_ERRO_LI.precoDesligado,
      contaSemTabelaNormal: CODIGO_ERRO_LI.contaSemTabelaNormal,
      precoDrenando: CODIGO_ERRO_LI.precoDrenando,
    }).toEqual({
      precoDesligado: 'LI_PRECO_DESLIGADO',
      contaSemTabelaNormal: 'LI_CONTA_SEM_TABELA_NORMAL',
      precoDrenando: 'LI_PRECO_DRENANDO',
    });
    // ⚠️ NEAR-MISSES: the price valve is not the stock one; queued price sends (wait for them) are
    // not a running reconcile.
    expect(CODIGO_ERRO_LI.precoDesligado).not.toBe(CODIGO_ERRO_LI.estoqueDesligado);
    expect(CODIGO_ERRO_LI.precoDrenando).not.toBe(CODIGO_ERRO_LI.reconcileEmAndamento);
  });

  it('the listing route’s codes are pinned to their wire strings (step 11), each its own cause', () => {
    expect({
      anuncioDesligado: CODIGO_ERRO_LI.anuncioDesligado,
      anuncioEmAndamento: CODIGO_ERRO_LI.anuncioEmAndamento,
      fichaDesatualizada: CODIGO_ERRO_LI.fichaDesatualizada,
      anuncioRecusado: CODIGO_ERRO_LI.anuncioRecusado,
      anuncioNaoIniciado: CODIGO_ERRO_LI.anuncioNaoIniciado,
      anuncioEmConflito: CODIGO_ERRO_LI.anuncioEmConflito,
      anuncioIlegivel: CODIGO_ERRO_LI.anuncioIlegivel,
    }).toEqual({
      anuncioDesligado: 'LI_ANUNCIO_DESLIGADO',
      anuncioEmAndamento: 'LI_ANUNCIO_EM_ANDAMENTO',
      fichaDesatualizada: 'LI_FICHA_DESATUALIZADA',
      anuncioRecusado: 'LI_ANUNCIO_RECUSADO',
      anuncioNaoIniciado: 'LI_ANUNCIO_NAO_INICIADO',
      anuncioEmConflito: 'LI_ANUNCIO_EM_CONFLITO',
      anuncioIlegivel: 'LI_ANUNCIO_ILEGIVEL',
    });
    // ⚠️ NEAR-MISS: wait for the running job, reload a stale card, repeat a lost write — three
    // advices, so three codes.
    const tres = [
      CODIGO_ERRO_LI.anuncioEmAndamento,
      CODIGO_ERRO_LI.fichaDesatualizada,
      CODIGO_ERRO_LI.anuncioEmConflito,
    ];
    expect(new Set(tres).size).toBe(3);
  });

  it('every code of the table is one wire string of its own', () => {
    const codigos = Object.values(CODIGO_ERRO_LI);
    expect(new Set(codigos).size).toBe(codigos.length);
  });

  it('the envelope carries the running execucaoId and the push’s limit, and parses without them', () => {
    expect(
      erroContaLojaIntegradaSchema.parse({
        error: 'x',
        code: CODIGO_ERRO_LI.reconcileEmAndamento,
        execucaoId: 'estoque-reconcile-20261119',
      }).execucaoId,
    ).toBe('estoque-reconcile-20261119');
    expect(
      erroContaLojaIntegradaSchema.parse({
        error: 'x',
        code: CODIGO_ERRO_LI.selecaoExcedeLimite,
        limite: 30,
        encontrados: 31,
      }),
    ).toMatchObject({ limite: 30, encontrados: 31 });
    const sem = erroContaLojaIntegradaSchema.parse({ error: 'x', code: 'LI_X' });
    expect([sem.execucaoId, sem.limite, sem.encontrados]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(
      erroContaLojaIntegradaSchema.safeParse({ error: 'x', code: 'LI_X', limite: 1.5 }).success,
    ).toBe(false);
  });
});

describe('barrel', () => {
  it('exports the contract, and no collection meta for it', () => {
    expect(barrel.statusContaLojaIntegradaSchema).toBe(statusContaLojaIntegradaSchema);
    expect(barrel.diasParaExpirarLi).toBe(diasParaExpirarLi);
    expect(barrel.janelaDeValidadeTokenLi).toBe(janelaDeValidadeTokenLi);
    expect(barrel.corpoSalvarCredencialLiSchema).toBe(corpoSalvarCredencialLiSchema);
    expect(barrel.corpoRenovarValidadeLiSchema).toBe(corpoRenovarValidadeLiSchema);
    expect(barrel.erroContaLojaIntegradaSchema).toBe(erroContaLojaIntegradaSchema);
    expect(barrel.respostaRemocaoCredencialLiSchema).toBe(respostaRemocaoCredencialLiSchema);
    expect(Object.keys(barrel).some((k) => /^contaLojaIntegrada(Meta)?$/.test(k))).toBe(false);
  });
});
