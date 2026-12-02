import { describe, expect, it } from 'vitest';
import {
  CODIGO_ERRO_AMAZON,
  RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON,
  type EnvioEstoqueManualAmazon,
} from '@delfrance/schemas';

import {
  type CamposLinhaEnvioManualAmazon,
  MENSAGEM_SEM_CLIENTE_AMAZON,
  OUTCOME_DO_RESULTADO_AMAZON,
  type OpcoesFalhaDoEnvioManualAmazon,
  classificarFalhaDoEnvioManualAmazon,
  linhasDoEnvioManualAmazon,
  mensagemHttpEnvioManualAmazon,
} from './envioManual';
import {
  AmazonBackendError,
  AmazonRedeError,
  AmazonRespostaInvalidaError,
  AmazonTempoEsgotadoError,
  MENSAGENS_CODIGO_ERRO_AMAZON,
  mensagemErroAmazon,
  mensagemHttpAmazon,
} from './erros';

/**
 * The ladder and the row mapping the Amazon manual push providers share.
 *
 * Pinned, each with its near miss: `enviado` is `enfileirado`; the flow's code
 * table decides a coded refusal and keeps the BACKEND's sentence; the read
 * switch is `nao-tentado` with the ROUTE's sentence (never the conta panel's);
 * the suffix is appended exactly when the outcome is unknown, and nothing in
 * such a row invites a re-send (a codeless 5xx drops the conta panel's "tente
 * novamente"); a cancel needs
 * BOTH the aborted signal and the abort-shaped error; anything else is `null`;
 * an anchor reached through a child never borrows the child's name.
 *
 * The parameters are a test table, NOT the stock provider's: the ladder must
 * read whatever table it is handed (the price provider hands its own).
 */

const CODIGO_NAO_TENTADO = 'AMAZON_TESTE_NAO_TENTADO';
const CODIGO_FALHA = 'AMAZON_TESTE_FALHA';
const SUFIXO = ' [sufixo-incerto]';

const OPCOES: OpcoesFalhaDoEnvioManualAmazon = {
  desfechoDoCodigo: { [CODIGO_NAO_TENTADO]: 'nao-tentado', [CODIGO_FALHA]: 'falha' },
  sufixoIncerto: SUFIXO,
};

const FRASE_DO_BACKEND = 'Frase do backend; nada foi enfileirado.';

const FRASE_DESLIGADA =
  'As chamadas à Amazon estão desligadas neste backend (até a migração, ou por configuração); ' +
  'nada foi enfileirado.';

function backend(status: number, codigo: string | null, message = FRASE_DO_BACKEND) {
  return new AmazonBackendError(message, status, codigo);
}

const semSinal = undefined;

function abortado(): AbortSignal {
  const c = new AbortController();
  c.abort();
  return c.signal;
}

const ABORTO = () => new DOMException('The operation was aborted.', 'AbortError');

describe('OUTCOME_DO_RESULTADO_AMAZON', () => {
  it('⭐ enviado is ENFILEIRADO — NEVER enviado: the route only queued the task', () => {
    expect(OUTCOME_DO_RESULTADO_AMAZON[RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.enviado]).toBe(
      'enfileirado',
    );
    expect(Object.values(OUTCOME_DO_RESULTADO_AMAZON)).not.toContain('enviado');
  });

  it('the other three stay themselves — transcribed, never derived', () => {
    expect(OUTCOME_DO_RESULTADO_AMAZON).toStrictEqual({
      enviado: 'enfileirado',
      pulado: 'pulado',
      falha: 'falha',
      'nao-tentado': 'nao-tentado',
    });
  });
});

describe('MENSAGEM_SEM_CLIENTE_AMAZON', () => {
  it('says the backend is not available in this session — NEAR MISS: never "Você não está logado."', () => {
    expect(MENSAGEM_SEM_CLIENTE_AMAZON).toBe(
      'O backend da Amazon não está disponível nesta sessão (faça login de novo ou avise o suporte).',
    );
    expect(MENSAGEM_SEM_CLIENTE_AMAZON).not.toContain('não está logado');
  });
});

describe('classificarFalhaDoEnvioManualAmazon — cancel', () => {
  it('an aborted signal + the DOMException AbortError ⇒ cancelado (no rows)', () => {
    expect(classificarFalhaDoEnvioManualAmazon(ABORTO(), abortado(), OPCOES)).toEqual({
      tipo: 'cancelado',
    });
  });

  it('an aborted signal + an AmazonRedeError ⇒ cancelado', () => {
    expect(
      classificarFalhaDoEnvioManualAmazon(new AmazonRedeError(ABORTO()), abortado(), OPCOES),
    ).toEqual({ tipo: 'cancelado' });
  });

  it('NEAR MISS — the same DOMException with the signal NOT aborted is not ours ⇒ null (rethrown)', () => {
    expect(
      classificarFalhaDoEnvioManualAmazon(ABORTO(), new AbortController().signal, OPCOES),
    ).toBe(null);
    expect(classificarFalhaDoEnvioManualAmazon(ABORTO(), semSinal, OPCOES)).toBeNull();
  });

  it('NEAR MISS — a DOMException that is NOT an AbortError, even with the signal aborted ⇒ null', () => {
    const outra = new DOMException('quota', 'QuotaExceededError');
    expect(classificarFalhaDoEnvioManualAmazon(outra, abortado(), OPCOES)).toBeNull();
  });

  it('NEAR MISS — an AmazonRedeError while nobody cancelled stays a network falha', () => {
    expect(
      classificarFalhaDoEnvioManualAmazon(
        new AmazonRedeError(new TypeError('x')),
        semSinal,
        OPCOES,
      ),
    ).toMatchObject({ tipo: 'conta', outcome: 'falha', motivo: 'rede' });
  });

  it('NEAR MISS — a bare TypeError is never ours, aborted or not ⇒ null', () => {
    expect(classificarFalhaDoEnvioManualAmazon(new TypeError('x'), semSinal, OPCOES)).toBeNull();
    expect(classificarFalhaDoEnvioManualAmazon(new TypeError('x'), abortado(), OPCOES)).toBeNull();
  });

  it('NEAR MISS — an aborted signal does not swallow a BACKEND answer (it is no abort)', () => {
    expect(
      classificarFalhaDoEnvioManualAmazon(backend(400, CODIGO_FALHA), abortado(), OPCOES),
    ).toMatchObject({ tipo: 'conta', outcome: 'falha', motivo: CODIGO_FALHA });
  });
});

describe('classificarFalhaDoEnvioManualAmazon — coded refusals', () => {
  it("a code the table says nao-tentado ⇒ nao-tentado, the BACKEND's sentence, no suffix", () => {
    expect(
      classificarFalhaDoEnvioManualAmazon(backend(400, CODIGO_NAO_TENTADO), semSinal, OPCOES),
    ).toEqual({
      tipo: 'conta',
      outcome: 'nao-tentado',
      motivo: CODIGO_NAO_TENTADO,
      mensagem: FRASE_DO_BACKEND,
    });
  });

  it('NEAR MISS — a code the table says falha ⇒ falha, same sentence', () => {
    expect(
      classificarFalhaDoEnvioManualAmazon(backend(400, CODIGO_FALHA), semSinal, OPCOES),
    ).toEqual({
      tipo: 'conta',
      outcome: 'falha',
      motivo: CODIGO_FALHA,
      mensagem: FRASE_DO_BACKEND,
    });
  });

  it('the table decides even under a 5xx status: a coded answer is a verdict, never uncertain', () => {
    const r = classificarFalhaDoEnvioManualAmazon(
      backend(503, CODIGO_NAO_TENTADO),
      semSinal,
      OPCOES,
    );
    expect(r).toMatchObject({ outcome: 'nao-tentado', mensagem: FRASE_DO_BACKEND });
  });

  it("⭐ the read switch's reused code ⇒ nao-tentado with the ROUTE's sentence", () => {
    expect(
      classificarFalhaDoEnvioManualAmazon(
        backend(503, CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS, FRASE_DESLIGADA),
        semSinal,
        OPCOES,
      ),
    ).toEqual({
      tipo: 'conta',
      outcome: 'nao-tentado',
      motivo: CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS,
      mensagem: FRASE_DESLIGADA,
    });
  });

  it('NEAR MISS — never the conta panel\'s switch-off copy ("nem salvo")', () => {
    const r = classificarFalhaDoEnvioManualAmazon(
      backend(503, CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS, FRASE_DESLIGADA),
      semSinal,
      OPCOES,
    );
    expect(r).not.toMatchObject({
      mensagem: MENSAGENS_CODIGO_ERRO_AMAZON[CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS],
    });
    expect(r && r.tipo === 'conta' ? r.mensagem : '').not.toContain('nem salvo');
  });

  it.each([
    [401, 'auth/id-token-expired'],
    [500, 'app/invalid-credential'],
  ])("verifyCaller's %i %s ⇒ falha with the session / deploy copy, no suffix", (status, codigo) => {
    const err = backend(status, codigo);
    expect(classificarFalhaDoEnvioManualAmazon(err, semSinal, OPCOES)).toEqual({
      tipo: 'conta',
      outcome: 'falha',
      motivo: codigo,
      mensagem: mensagemErroAmazon(err),
    });
    expect(mensagemErroAmazon(err)).not.toBe(FRASE_DO_BACKEND);
  });

  it("a code this build does not know ⇒ falha with the backend's own text, no suffix", () => {
    expect(
      classificarFalhaDoEnvioManualAmazon(backend(409, 'AMAZON_CODIGO_NOVO'), semSinal, OPCOES),
    ).toEqual({
      tipo: 'conta',
      outcome: 'falha',
      motivo: 'AMAZON_CODIGO_NOVO',
      mensagem: FRASE_DO_BACKEND,
    });
  });

  it("NEAR MISS — a conta-route code is not in the flow's table: the backend's text, not the panel copy", () => {
    const r = classificarFalhaDoEnvioManualAmazon(
      backend(404, CODIGO_ERRO_AMAZON.CONTA_NAO_ENCONTRADA),
      semSinal,
      OPCOES,
    );
    expect(r).toMatchObject({ outcome: 'falha', mensagem: FRASE_DO_BACKEND });
  });

  it('NEAR MISS — inherited keys of the table are not codes', () => {
    for (const codigo of ['constructor', 'toString', '__proto__']) {
      expect(
        classificarFalhaDoEnvioManualAmazon(backend(400, codigo), semSinal, OPCOES),
      ).toMatchObject({ outcome: 'falha', motivo: codigo, mensagem: FRASE_DO_BACKEND });
    }
  });
});

describe('classificarFalhaDoEnvioManualAmazon — the outcome nobody can confirm', () => {
  it('⭐ an unreadable 2xx ⇒ falha + suffix (narrowed BEFORE its parent class)', () => {
    const err = new AmazonRespostaInvalidaError('Frase do cliente.', 200, ['listings']);
    expect(classificarFalhaDoEnvioManualAmazon(err, semSinal, OPCOES)).toEqual({
      tipo: 'conta',
      outcome: 'falha',
      motivo: 'resposta-invalida',
      mensagem: `Frase do cliente.${SUFIXO}`,
    });
  });

  it('⭐ a codeless 500 ⇒ falha, the status copy + suffix', () => {
    expect(classificarFalhaDoEnvioManualAmazon(backend(500, null), semSinal, OPCOES)).toEqual({
      tipo: 'conta',
      outcome: 'falha',
      motivo: 'erro-http',
      mensagem: `O backend da Amazon falhou (HTTP 500).${SUFIXO}`,
    });
  });

  it.each([502, 503, 504])('a codeless %i ⇒ suffix too', (status) => {
    const r = classificarFalhaDoEnvioManualAmazon(backend(status, null), semSinal, OPCOES);
    expect(r).toMatchObject({
      outcome: 'falha',
      mensagem: mensagemHttpEnvioManualAmazon(status) + SUFIXO,
    });
  });

  it.each([400, 401, 403, 404, 501])(
    'NEAR MISS — a codeless %i ⇒ falha with the status copy and NO suffix (not uncertain)',
    (status) => {
      expect(classificarFalhaDoEnvioManualAmazon(backend(status, null), semSinal, OPCOES)).toEqual({
        tipo: 'conta',
        outcome: 'falha',
        motivo: 'erro-http',
        mensagem: mensagemHttpEnvioManualAmazon(status),
      });
    },
  );

  it.each([
    ['an unreadable 2xx', new AmazonRespostaInvalidaError('Frase do cliente.', 200, ['listings'])],
    ['a codeless 500', backend(500, null, mensagemHttpAmazon(500))],
    ['a codeless 502', backend(502, null, mensagemHttpAmazon(502))],
    ['a codeless 503', backend(503, null, mensagemHttpAmazon(503))],
    ['a codeless 504', backend(504, null, mensagemHttpAmazon(504))],
    ['our deadline', new AmazonTempoEsgotadoError(ABORTO())],
    ['the network', new AmazonRedeError(new TypeError('Failed to fetch'))],
  ])('⭐ %s: the WHOLE uncertain row never invites a re-send', (_n, err) => {
    const r = classificarFalhaDoEnvioManualAmazon(err, semSinal, OPCOES);
    expect(r).toMatchObject({ tipo: 'conta', outcome: 'falha' });
    const mensagem = r && r.tipo === 'conta' ? r.mensagem : '';
    expect(mensagem.endsWith(SUFIXO)).toBe(true);
    expect(mensagem).not.toMatch(/tente novamente|tente de novo|seguro|repita/i);
  });
});

describe('mensagemHttpEnvioManualAmazon', () => {
  it.each([500, 501, 502, 503, 504])(
    'a codeless %i says the backend failed — and NOTHING about trying again',
    (status) => {
      expect(mensagemHttpEnvioManualAmazon(status)).toBe(
        `O backend da Amazon falhou (HTTP ${String(status)}).`,
      );
    },
  );

  it("NEAR MISS — the conta panel's 5xx copy DOES invite a retry, which is why it is not used", () => {
    expect(mensagemHttpAmazon(500)).toMatch(/tente novamente/i);
    expect(mensagemHttpEnvioManualAmazon(500)).not.toBe(mensagemHttpAmazon(500));
  });

  it.each([400, 401, 403, 404])("a codeless %i keeps the conta routes' status copy", (status) => {
    expect(mensagemHttpEnvioManualAmazon(status)).toBe(mensagemHttpAmazon(status));
  });

  it('⭐ our deadline ⇒ falha tempo-esgotado + suffix (narrowed BEFORE the network class)', () => {
    const err = new AmazonTempoEsgotadoError(ABORTO());
    expect(classificarFalhaDoEnvioManualAmazon(err, semSinal, OPCOES)).toEqual({
      tipo: 'conta',
      outcome: 'falha',
      motivo: 'tempo-esgotado',
      mensagem: `O backend da Amazon não respondeu a tempo.${SUFIXO}`,
    });
  });

  it('the network ⇒ falha rede + suffix', () => {
    const err = new AmazonRedeError(new TypeError('Failed to fetch'));
    expect(classificarFalhaDoEnvioManualAmazon(err, semSinal, OPCOES)).toEqual({
      tipo: 'conta',
      outcome: 'falha',
      motivo: 'rede',
      mensagem: `Falha de rede ao contatar o backend da Amazon.${SUFIXO}`,
    });
  });

  it("the suffix is the CALLER's: another flow's suffix lands verbatim", () => {
    const r = classificarFalhaDoEnvioManualAmazon(new AmazonRedeError(), semSinal, {
      ...OPCOES,
      sufixoIncerto: ' outro',
    });
    expect(r).toMatchObject({ mensagem: 'Falha de rede ao contatar o backend da Amazon. outro' });
  });
});

describe('classificarFalhaDoEnvioManualAmazon — not ours', () => {
  it.each([
    ['a plain Error', new Error('bug')],
    ['a RangeError', new RangeError('x')],
    ['a string', 'boom'],
    ['undefined', undefined],
  ])('%s ⇒ null: the caller rethrows it (rule 6)', (_n, err) => {
    expect(classificarFalhaDoEnvioManualAmazon(err, semSinal, OPCOES)).toBeNull();
  });
});

describe('linhasDoEnvioManualAmazon', () => {
  const RESPOSTA: EnvioEstoqueManualAmazon = {
    listings: [
      {
        produtoId: 'ancora-1',
        produtoNome: 'Camiseta (nome do backend)',
        sku: 'SKU-1',
        resultado: RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.enviado,
        mensagem: 'Na fila.',
      },
      {
        produtoId: 'ancora-1',
        produtoNome: 'Camiseta (nome do backend)',
        sku: 'SKU-2',
        resultado: RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.pulado,
        mensagem: 'Sem caminho de anúncio.',
      },
      {
        produtoId: 'ancora-2',
        produtoNome: null,
        sku: 'SKU-3',
        resultado: RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.naoTentado,
        mensagem: 'Fila fechada; envie de novo.',
      },
    ],
    produtosSemEnvio: [
      { produtoId: 'sem-1', produtoNome: null, mensagem: 'Sem anúncio da Amazon vinculado.' },
    ],
    pausadoAte: null,
  };

  const identidade = (c: CamposLinhaEnvioManualAmazon) => c;

  it('one row per (anchor, SKU), then one per produto without a send; anuncioId = SKU', () => {
    const rows = linhasDoEnvioManualAmazon(RESPOSTA, new Map(), identidade);
    expect(rows.map((r) => [r.produtoId, r.anuncioId, r.outcome, r.motivo, r.mensagem])).toEqual([
      ['ancora-1', 'SKU-1', 'enfileirado', null, 'Na fila.'],
      ['ancora-1', 'SKU-2', 'pulado', null, 'Sem caminho de anúncio.'],
      ['ancora-2', 'SKU-3', 'nao-tentado', null, 'Fila fechada; envie de novo.'],
      ['sem-1', null, 'pulado', null, 'Sem anúncio da Amazon vinculado.'],
    ]);
    expect(rows.every((r) => r.outcome !== 'enviado')).toBe(true);
  });

  it("the backend's name wins over the selection's", () => {
    const rows = linhasDoEnvioManualAmazon(
      RESPOSTA,
      new Map([['ancora-1', 'Nome da seleção']]),
      identidade,
    );
    expect(rows[0]!.produtoNome).toBe('Camiseta (nome do backend)');
  });

  it("a SELECTED anchor with no backend name gets the selection's name for that same id", () => {
    const rows = linhasDoEnvioManualAmazon(RESPOSTA, new Map([['ancora-2', 'Calça']]), identidade);
    expect(rows[2]!.produtoNome).toBe('Calça');
  });

  it("⭐ NEAR MISS — an anchor reached through a selected CHILD stays null, never the child's name", () => {
    const rows = linhasDoEnvioManualAmazon(
      RESPOSTA,
      new Map([['filho-de-ancora-2', 'Calça Azul 42']]),
      identidade,
    );
    expect(rows[2]!.produtoId).toBe('ancora-2');
    expect(rows[2]!.produtoNome).toBeNull();
  });

  it("a produto without a send is named by the backend, else by the selection's own entry", () => {
    expect(
      linhasDoEnvioManualAmazon(RESPOSTA, new Map([['sem-1', 'Boné']]), identidade)[3]!.produtoNome,
    ).toBe('Boné');
    expect(linhasDoEnvioManualAmazon(RESPOSTA, new Map(), identidade)[3]!.produtoNome).toBeNull();
  });

  it("hands each row to the caller's builder, in order", () => {
    const vistos: string[] = [];
    const rows = linhasDoEnvioManualAmazon(RESPOSTA, new Map(), (c) => {
      vistos.push(`${c.produtoId}:${c.anuncioId ?? '-'}`);
      return vistos.length;
    });
    expect(rows).toEqual([1, 2, 3, 4]);
    expect(vistos).toEqual(['ancora-1:SKU-1', 'ancora-1:SKU-2', 'ancora-2:SKU-3', 'sem-1:-']);
  });
});
