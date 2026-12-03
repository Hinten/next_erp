import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FirebaseError, initializeApp } from 'firebase/app';
import { getFirestore, queryEqual } from 'firebase/firestore';
import { buildQuery, limit, orderByField } from '@delfrance/data';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_NFE_AMAZON,
  ESTADO_FRETE,
  ESTADO_NFE,
  INTEGRACAO_FRETE,
  freteDoPedidoSchema,
  type EstadoFrete,
  type IntegracaoFrete,
} from '@delfrance/schemas';

import { nfeCollection } from '@/lib/data/nfeCollection';
import { formatarInstanteJob } from '@/lib/marketplace/contaJobs/cadencia';

import {
  AmazonBackendError,
  AmazonRedeError,
  AmazonRespostaInvalidaError,
  AmazonTempoEsgotadoError,
  MENSAGEM_REENVIO_NFE_AMAZON_AGUARDE,
} from './erros';
import {
  CHAVE_REENVIO_NFE_AMAZON,
  ESPERA_REENVIO_NFE_AMAZON_MS,
  ESTADOS_SEM_REENVIO_NFE_AMAZON,
  JANELA_REENVIO_NFE_AMAZON_MS,
  MENSAGEM_REENVIO_NFE_ENFILEIRADO,
  MENSAGEM_REENVIO_NFE_FALHOU,
  PARAGRAFOS_MODAL_REENVIO_NFE_AMAZON,
  __resetReenvioNfeAmazonMemoria,
  consultaNfeMaisRecenteDoPedido,
  desfechoDaFalhaDoReenvioNfeAmazon,
  autorizacaoDaNfeAmazon,
  desmarcarReenvioNfeAmazon,
  esperaReenvioNfeAmazon,
  lerReenvioNfeAmazon,
  marcarReenvioNfeAmazon,
  podeOferecerReenvioNfeAmazon,
  textoEsperaReenvioNfeAmazon,
  type PedidoParaReenvioNfeAmazon,
} from './reenvioNfe';

/**
 * The pedido screen's NF-e re-drive: where it is offered, both holds, what a
 * failed click turns into, the copy, and the latest-NF-e query it shares with
 * the pedido form.
 *
 * Every guard is pinned with its NEAR MISS, and the literal tables (the deny
 * list, the hold lengths, the sentences) are TRANSCRIBED rather than read off
 * the module under test.
 */

/** "Try again" in any spelling the copy could use — never after an unknown outcome. */
const TENTE_DE_NOVO = /tente|novamente|de novo/i;

/** The wait every unknown outcome appends — transcribed. */
const AGUARDE =
  'Não reenvie agora: o reenvio pode ter sido enfileirado. Aguarde o botão de reenvio voltar ' +
  '(o horário aparece nele) e confira o aviso de envio de NF-e do pedido; se nada mudar, ' +
  'reenvie uma vez.';

const T0 = Date.UTC(2026, 11, 3, 13, 0, 0);

beforeEach(() => {
  window.localStorage.clear();
  __resetReenvioNfeAmazonMemoria();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/* -------------------------------------------------------------------------- */
/*                                   The gate                                 */
/* -------------------------------------------------------------------------- */

function pedido(
  estado: EstadoFrete,
  opts: { ehSaida?: boolean | null; integracao?: IntegracaoFrete | null } = {},
): PedidoParaReenvioNfeAmazon {
  const frete = freteDoPedidoSchema.parse({
    estado: ESTADO_FRETE.iniciado,
    externalOptionIntegracao:
      opts.integracao === undefined ? INTEGRACAO_FRETE.amazon : opts.integracao,
  });
  // The estado is set AFTER the parse: a raw document may carry one the enum
  // does not know, which the gate must still read.
  return {
    ehSaida: opts.ehSaida === undefined ? true : opts.ehSaida,
    freteInicial: { ...frete, estado },
  } as PedidoParaReenvioNfeAmazon;
}

describe('podeOferecerReenvioNfeAmazon — a deny-list on the live freight estado', () => {
  it('the deny-list is exactly these estados — transcribed', () => {
    expect([...ESTADOS_SEM_REENVIO_NFE_AMAZON].sort()).toEqual(
      [
        'fulfillment',
        'aguardandoAgendamento',
        'aguardandoPostagem',
        'despachoNegado',
        // The goods-out set.
        'postado',
        'recebidoPelaTransportadora',
        'aCaminho',
        'tentandoRealizarEntrega',
        'entregue',
        'falhaNaEntrega',
        'suspenso',
        'enderecoNaoEncontrado',
        'aCaminhoDoRemetente',
        'devolvido',
        'objetoExtraviado',
        'aguardandoRetirada',
      ].sort(),
    );
  });

  it.each([
    ESTADO_FRETE.aguardandoNFe,
    ESTADO_FRETE.error,
    ESTADO_FRETE.iniciado,
    ESTADO_FRETE.cancelado,
  ])('a saída with the Amazon block at %s is offered', (estado) => {
    expect(podeOferecerReenvioNfeAmazon(pedido(estado))).toBe(true);
  });

  it('a legacy document with no `ehSaida` (null) counts as a saída', () => {
    expect(
      podeOferecerReenvioNfeAmazon(pedido(ESTADO_FRETE.aguardandoNFe, { ehSaida: null })),
    ).toBe(true);
  });

  it('an estado this build does not know stays offered (the route answers it)', () => {
    const desconhecido = 'estadoNovoDoImportador' as unknown as EstadoFrete;
    expect(podeOferecerReenvioNfeAmazon(pedido(desconhecido))).toBe(true);
  });

  it.each([
    ESTADO_FRETE.fulfillment,
    ESTADO_FRETE.aguardandoAgendamento,
    ESTADO_FRETE.aguardandoPostagem,
    ESTADO_FRETE.despachoNegado,
    ESTADO_FRETE.postado,
    ESTADO_FRETE.entregue,
    ESTADO_FRETE.devolvido,
  ])('NEAR MISS — the same pedido at %s is NOT offered', (estado) => {
    expect(podeOferecerReenvioNfeAmazon(pedido(estado))).toBe(false);
  });

  it('NEAR MISS — an entrada is not offered', () => {
    expect(
      podeOferecerReenvioNfeAmazon(pedido(ESTADO_FRETE.aguardandoNFe, { ehSaida: false })),
    ).toBe(false);
  });

  it('NEAR MISS — another freight integration (or none) is not offered', () => {
    expect(
      podeOferecerReenvioNfeAmazon(
        pedido(ESTADO_FRETE.aguardandoNFe, { integracao: INTEGRACAO_FRETE.mercadoLivre }),
      ),
    ).toBe(false);
    expect(
      podeOferecerReenvioNfeAmazon(pedido(ESTADO_FRETE.aguardandoNFe, { integracao: null })),
    ).toBe(false);
  });

  it('NEAR MISS — no freight block is not offered', () => {
    expect(podeOferecerReenvioNfeAmazon({ ehSaida: true, freteInicial: null })).toBe(false);
  });

  it('a RAW document (the soft read) with NO freight key is not offered, and does not throw', () => {
    // A pedido the schema cannot parse reaches the screen as stored: the
    // `.default(null)` never ran, so the key is ABSENT rather than null.
    expect(podeOferecerReenvioNfeAmazon({ ehSaida: true })).toBe(false);
    expect(podeOferecerReenvioNfeAmazon({})).toBe(false);
    // Near miss: the same raw shape WITH the Amazon block is offered.
    const { freteInicial } = pedido(ESTADO_FRETE.aguardandoNFe);
    expect(podeOferecerReenvioNfeAmazon({ freteInicial })).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/*                              The authorization hold                        */
/* -------------------------------------------------------------------------- */

describe('autorizacaoDaNfeAmazon', () => {
  it('an aprovada note written at its authorization ends its hold JANELA after it', () => {
    expect(
      autorizacaoDaNfeAmazon({
        estado: ESTADO_NFE.aprovada,
        data_autorizacao: T0,
        ultima_modificacao: T0,
      }),
    ).toEqual({ autorizadaEm: T0, fim: T0 + 300_000 });
  });

  it('⭐ an approval WRITTEN minutes after SEFAZ authorized it holds from the write', () => {
    // An asynchronous consult or a duplicidade recovery: the write that turns
    // the note `aprovada` (and enqueues its upload) lands after `data_autorizacao`.
    expect(
      autorizacaoDaNfeAmazon({
        estado: ESTADO_NFE.aprovada,
        data_autorizacao: T0,
        ultima_modificacao: T0 + 240_000,
      }),
    ).toEqual({ autorizadaEm: T0, fim: T0 + 540_000 });
  });

  it('NEAR MISS — a write stamped BEFORE the authorization (clock skew) keeps the authorization', () => {
    expect(
      autorizacaoDaNfeAmazon({
        estado: ESTADO_NFE.aprovada,
        data_autorizacao: T0,
        ultima_modificacao: T0 - 60_000,
      }),
    ).toEqual({ autorizadaEm: T0, fim: T0 + 300_000 });
  });

  it('a RAW note (the soft read) is read in ms: a µs or ISO write lands on the same instant', () => {
    const cru = (ultima: unknown) =>
      autorizacaoDaNfeAmazon({
        estado: ESTADO_NFE.aprovada,
        data_autorizacao: T0,
        ultima_modificacao: ultima as number,
      });
    expect(cru((T0 + 240_000) * 1000)).toEqual({ autorizadaEm: T0, fim: T0 + 540_000 });
    expect(cru(new Date(T0 + 240_000).toISOString())).toEqual({
      autorizadaEm: T0,
      fim: T0 + 540_000,
    });
    // Near miss: an absent or unreadable write falls back to the authorization.
    expect(cru(undefined)).toEqual({ autorizadaEm: T0, fim: T0 + 300_000 });
    expect(cru('ontem')).toEqual({ autorizadaEm: T0, fim: T0 + 300_000 });
  });

  it('⭐ a RAW authorization instant (µs or ISO) is read in ms too: a µs taken for ms would hold for millennia', () => {
    const cru = (autorizada: unknown) =>
      autorizacaoDaNfeAmazon({
        estado: ESTADO_NFE.aprovada,
        data_autorizacao: autorizada as number,
        ultima_modificacao: T0,
      });
    expect(cru(T0 * 1000)).toEqual({ autorizadaEm: T0, fim: T0 + 300_000 });
    expect(cru(new Date(T0).toISOString())).toEqual({ autorizadaEm: T0, fim: T0 + 300_000 });
    // Near miss: an unreadable authorization instant is no hold at all.
    expect(cru('ontem')).toBeNull();
  });

  it('NEAR MISS — a cancelada note with a recent authorization holds nothing', () => {
    expect(
      autorizacaoDaNfeAmazon({
        estado: ESTADO_NFE.cancelada,
        data_autorizacao: T0,
        ultima_modificacao: T0,
      }),
    ).toBeNull();
  });

  it('NEAR MISS — an aprovada note with no authorization instant holds nothing', () => {
    expect(
      autorizacaoDaNfeAmazon({
        estado: ESTADO_NFE.aprovada,
        data_autorizacao: null,
        ultima_modificacao: T0,
      }),
    ).toBeNull();
  });

  it('no note at all holds nothing', () => {
    expect(autorizacaoDaNfeAmazon(undefined)).toBeNull();
    expect(autorizacaoDaNfeAmazon(null)).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/*                         The hold lengths and the store                     */
/* -------------------------------------------------------------------------- */

describe('the hold lengths', () => {
  it('JANELA is 5 minutes; the click hold is the 360-s deadline plus it: 11 minutes', () => {
    expect(JANELA_REENVIO_NFE_AMAZON_MS).toBe(300_000);
    expect(ESPERA_REENVIO_NFE_AMAZON_MS).toBe(660_000);
  });
});

describe('the click-hold store', () => {
  it('a mark holds until ESPERA after the click, and not a millisecond longer', () => {
    marcarReenvioNfeAmazon('p1', T0);

    expect(lerReenvioNfeAmazon('p1', T0)).toBe(T0);
    expect(lerReenvioNfeAmazon('p1', T0 + 660_000 - 1)).toBe(T0);
    expect(lerReenvioNfeAmazon('p1', T0 + 660_000)).toBeNull();
  });

  it('NEAR MISS — a mark holds well past JANELA (the deadline is part of the hold)', () => {
    marcarReenvioNfeAmazon('p1', T0);
    expect(lerReenvioNfeAmazon('p1', T0 + 300_000)).toBe(T0);
  });

  it('marks are per pedido', () => {
    marcarReenvioNfeAmazon('p1', T0);
    expect(lerReenvioNfeAmazon('p2', T0)).toBeNull();
  });

  it('the mark reaches localStorage (another tab, a reload)', () => {
    marcarReenvioNfeAmazon('p1', T0);
    __resetReenvioNfeAmazonMemoria();

    expect(JSON.parse(window.localStorage.getItem(CHAVE_REENVIO_NFE_AMAZON) ?? 'null')).toEqual({
      p1: T0,
    });
    expect(lerReenvioNfeAmazon('p1', T0 + 1)).toBe(T0);
  });

  it('⭐ compare-and-delete: releasing an OLDER click leaves the newer mark', () => {
    marcarReenvioNfeAmazon('p1', T0);
    marcarReenvioNfeAmazon('p1', T0 + 5_000);

    desmarcarReenvioNfeAmazon('p1', T0);

    expect(lerReenvioNfeAmazon('p1', T0 + 6_000)).toBe(T0 + 5_000);
  });

  it('releasing the SAME click removes it from memory and storage', () => {
    marcarReenvioNfeAmazon('p1', T0);

    desmarcarReenvioNfeAmazon('p1', T0);

    expect(lerReenvioNfeAmazon('p1', T0 + 1)).toBeNull();
    expect(window.localStorage.getItem(CHAVE_REENVIO_NFE_AMAZON)).toBeNull();
  });

  it('expired marks are pruned on write', () => {
    marcarReenvioNfeAmazon('velho', T0);
    marcarReenvioNfeAmazon('novo', T0 + 660_000);

    expect(JSON.parse(window.localStorage.getItem(CHAVE_REENVIO_NFE_AMAZON) ?? 'null')).toEqual({
      novo: T0 + 660_000,
    });
  });

  it('NEAR MISS — a mark still live at the write survives the prune', () => {
    marcarReenvioNfeAmazon('vivo', T0);
    marcarReenvioNfeAmazon('novo', T0 + 660_000 - 1);

    expect(
      Object.keys(JSON.parse(window.localStorage.getItem(CHAVE_REENVIO_NFE_AMAZON) ?? '{}')).sort(),
    ).toEqual(['novo', 'vivo']);
  });

  it('a corrupted stored text is no mark (never an error)', () => {
    window.localStorage.setItem(CHAVE_REENVIO_NFE_AMAZON, '{não é json');

    expect(lerReenvioNfeAmazon('p', T0)).toBeNull();
    // And the next write replaces it.
    marcarReenvioNfeAmazon('p', T0);
    expect(lerReenvioNfeAmazon('p', T0 + 1)).toBe(T0);
  });

  it('a value off the shape is ignored; NEAR MISS: a valid sibling still holds', () => {
    window.localStorage.setItem(CHAVE_REENVIO_NFE_AMAZON, JSON.stringify({ p: 'x', q: T0 }));

    expect(lerReenvioNfeAmazon('p', T0)).toBeNull();
    expect(lerReenvioNfeAmazon('q', T0 + 1)).toBe(T0);
  });

  it('a stored array is no map', () => {
    window.localStorage.setItem(CHAVE_REENVIO_NFE_AMAZON, JSON.stringify([T0]));
    expect(lerReenvioNfeAmazon('0', T0)).toBeNull();
  });

  it('a stored number that parses to Infinity is no mark (never a hold forever); NEAR MISS: a finite sibling holds', () => {
    window.localStorage.setItem(CHAVE_REENVIO_NFE_AMAZON, `{"p":1e999,"q":${String(T0)}}`);

    expect(lerReenvioNfeAmazon('p', T0)).toBeNull();
    expect(lerReenvioNfeAmazon('q', T0 + 1)).toBe(T0);
  });

  it('⭐ a full storage (setItem throws QuotaExceededError) still holds this tab, from memory', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('cheio', 'QuotaExceededError');
    });

    marcarReenvioNfeAmazon('p1', T0);

    expect(window.localStorage.getItem(CHAVE_REENVIO_NFE_AMAZON)).toBeNull();
    expect(lerReenvioNfeAmazon('p1', T0 + 1)).toBe(T0);
  });

  it("⭐ compare-and-delete: ANOTHER tab's newer stored mark survives this tab's release", () => {
    marcarReenvioNfeAmazon('p1', T0);
    // Another tab of this browser clicked later and wrote its own mark.
    window.localStorage.setItem(CHAVE_REENVIO_NFE_AMAZON, JSON.stringify({ p1: T0 + 5_000 }));

    desmarcarReenvioNfeAmazon('p1', T0);

    expect(JSON.parse(window.localStorage.getItem(CHAVE_REENVIO_NFE_AMAZON) ?? 'null')).toEqual({
      p1: T0 + 5_000,
    });
    expect(lerReenvioNfeAmazon('p1', T0 + 6_000)).toBe(T0 + 5_000);
  });

  it("⭐ the LATER of this tab's mark and the stored one holds (another tab clicked after this one)", () => {
    marcarReenvioNfeAmazon('p1', T0);
    window.localStorage.setItem(CHAVE_REENVIO_NFE_AMAZON, JSON.stringify({ p1: T0 + 5_000 }));

    expect(lerReenvioNfeAmazon('p1', T0 + 6_000)).toBe(T0 + 5_000);

    // NEAR MISS — the other order: this tab's mark is the later one.
    window.localStorage.setItem(CHAVE_REENVIO_NFE_AMAZON, JSON.stringify({ p1: T0 - 5_000 }));
    expect(lerReenvioNfeAmazon('p1', T0 + 6_000)).toBe(T0);
  });

  it('NEAR MISS — compare-and-delete holds in memory alone too (a full storage)', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('cheio', 'QuotaExceededError');
    });
    marcarReenvioNfeAmazon('p1', T0);
    marcarReenvioNfeAmazon('p1', T0 + 5_000);

    desmarcarReenvioNfeAmazon('p1', T0);

    expect(lerReenvioNfeAmazon('p1', T0 + 6_000)).toBe(T0 + 5_000);
  });

  it('a blocked read (getItem throws a DOMException) still answers from memory', () => {
    marcarReenvioNfeAmazon('p1', T0);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('bloqueado', 'SecurityError');
    });

    expect(lerReenvioNfeAmazon('p1', T0 + 1)).toBe(T0);
  });

  it('NEAR MISS — a getItem that throws a TypeError is a bug, and is rethrown', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new TypeError('bug');
    });

    expect(() => lerReenvioNfeAmazon('p1', T0)).toThrow(TypeError);
  });

  it('a refused storage PROPERTY (reading `localStorage` throws a SecurityError) still holds from memory', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('bloqueado', 'SecurityError');
    });

    marcarReenvioNfeAmazon('p1', T0);

    expect(lerReenvioNfeAmazon('p1', T0 + 1)).toBe(T0);
  });

  it('NEAR MISS — a storage property that throws a TypeError is a bug, and is rethrown', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new TypeError('bug');
    });

    expect(() => lerReenvioNfeAmazon('p1', T0)).toThrow(TypeError);
  });

  it('on the server (no window) it answers from memory alone', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    vi.stubGlobal('window', undefined);

    marcarReenvioNfeAmazon('p1', T0);

    expect(lerReenvioNfeAmazon('p1', T0 + 1)).toBe(T0);
    expect(setItem).not.toHaveBeenCalled();
  });
});

describe('esperaReenvioNfeAmazon — the hold that ends later', () => {
  it('neither ⇒ null', () => {
    expect(esperaReenvioNfeAmazon(null, null)).toBeNull();
  });

  it('a click alone ⇒ the click hold, ending ESPERA after it', () => {
    expect(esperaReenvioNfeAmazon(T0, null)).toEqual({
      motivo: 'clique',
      em: T0,
      fim: T0 + 660_000,
    });
  });

  it('an authorization alone ⇒ that hold, naming the authorization instant', () => {
    expect(esperaReenvioNfeAmazon(null, { autorizadaEm: T0, fim: T0 + 540_000 })).toEqual({
      motivo: 'autorizacao',
      autorizadaEm: T0,
      fim: T0 + 540_000,
    });
  });

  it('both ⇒ whichever ends later; NEAR MISS: the other order picks the other', () => {
    expect(esperaReenvioNfeAmazon(T0, { autorizadaEm: T0, fim: T0 + 700_000 })?.motivo).toBe(
      'autorizacao',
    );
    expect(esperaReenvioNfeAmazon(T0, { autorizadaEm: T0, fim: T0 + 600_000 })?.motivo).toBe(
      'clique',
    );
  });

  it('a TIE goes to the click; NEAR MISS: an authorization ending 1 ms later wins', () => {
    expect(esperaReenvioNfeAmazon(T0, { autorizadaEm: T0, fim: T0 + 660_000 })).toEqual({
      motivo: 'clique',
      em: T0,
      fim: T0 + 660_000,
    });
    expect(esperaReenvioNfeAmazon(T0, { autorizadaEm: T0, fim: T0 + 660_001 })?.motivo).toBe(
      'autorizacao',
    );
  });
});

/* -------------------------------------------------------------------------- */
/*                            What a failed click becomes                     */
/* -------------------------------------------------------------------------- */

describe('desfechoDaFalhaDoReenvioNfeAmazon', () => {
  it('⭐ our deadline ⇒ unknown, with the deadline sentence', () => {
    expect(desfechoDaFalhaDoReenvioNfeAmazon(new AmazonTempoEsgotadoError())).toEqual({
      incerto: true,
      mensagem: `O backend da Amazon não respondeu a tempo. ${AGUARDE}`,
    });
  });

  it('NEAR MISS — a plain network failure ⇒ unknown, with the NETWORK sentence', () => {
    expect(
      desfechoDaFalhaDoReenvioNfeAmazon(new AmazonRedeError(new TypeError('Failed to fetch'))),
    ).toEqual({
      incerto: true,
      mensagem: `A conexão com o backend da Amazon caiu antes da resposta. ${AGUARDE}`,
    });
  });

  it('an unreadable 2xx ⇒ unknown, with the fixed re-drive sentence', () => {
    expect(
      desfechoDaFalhaDoReenvioNfeAmazon(new AmazonRespostaInvalidaError('frase', 202, [])),
    ).toEqual({
      incerto: true,
      mensagem: `O backend da Amazon respondeu ao reenvio num formato inesperado. ${AGUARDE}`,
    });
  });

  it('a token FirebaseError ⇒ a refusal: nothing was sent', () => {
    const d = desfechoDaFalhaDoReenvioNfeAmazon(
      new FirebaseError('auth/network-request-failed', 'token'),
    );
    expect(d).toEqual({
      incerto: false,
      mensagem:
        'Não foi possível confirmar sua sessão para falar com o backend da Amazon; nada foi ' +
        'enviado. Recarregue a página.',
    });
  });

  it("a 409 with a motivo ⇒ a refusal, with the backend's sentence", () => {
    const frase = 'O pedido não tem NF-e aprovada; nada foi enfileirado.';
    expect(
      desfechoDaFalhaDoReenvioNfeAmazon(
        new AmazonBackendError(
          frase,
          409,
          CODIGO_ERRO_NFE_AMAZON.NFE_NAO_ELEGIVEL,
          [],
          'sem-nfe-aprovada',
        ),
      ),
    ).toEqual({ incerto: false, mensagem: frase });
  });

  it("the read switch's 503 ⇒ a refusal, with the Seller Central exit", () => {
    const d = desfechoDaFalhaDoReenvioNfeAmazon(
      new AmazonBackendError('x', 503, CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS),
    );
    expect(d.incerto).toBe(false);
    expect(d.mensagem).toContain('a NF-e pode ser enviada pela Seller Central');
  });

  it('a coded 503 this build does not know ⇒ unknown', () => {
    expect(
      desfechoDaFalhaDoReenvioNfeAmazon(new AmazonBackendError('x', 503, 'AMAZON_X_NOVO')).incerto,
    ).toBe(true);
  });

  it('every unknown sentence asks for the wait and never says "tente"', () => {
    for (const err of [
      new AmazonTempoEsgotadoError(),
      new AmazonRedeError(),
      new AmazonRespostaInvalidaError('x', 202, []),
      new AmazonBackendError('x', 502, null),
      new AmazonBackendError('x', 503, 'AMAZON_X_NOVO'),
    ]) {
      const d = desfechoDaFalhaDoReenvioNfeAmazon(err);
      expect(d.incerto).toBe(true);
      expect(d.mensagem).toContain(AGUARDE);
      expect(d.mensagem).not.toMatch(TENTE_DE_NOVO);
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                                   The copy                                 */
/* -------------------------------------------------------------------------- */

describe('the copy', () => {
  it('a 202 says QUEUED, not sent, and how long the button stays held', () => {
    expect(MENSAGEM_REENVIO_NFE_ENFILEIRADO).toBe(
      'Reenvio enfileirado — a NF-e ainda não foi enviada. O ERP consulta a Amazon e envia a ' +
        'nota se ela ainda não tiver sido aceita. Em alguns minutos o aviso de envio de NF-e do ' +
        'pedido é atualizado, ou resolvido se a Amazon aceitar a nota; se nada mudar, confira o ' +
        'pedido na Seller Central. O reenvio fica bloqueado neste navegador por cerca de 11 minutos.',
    );
    expect(MENSAGEM_REENVIO_NFE_ENFILEIRADO).toContain('ainda não foi enviada');
    expect(MENSAGEM_REENVIO_NFE_ENFILEIRADO).toContain('cerca de 11 minutos');
    expect(MENSAGEM_REENVIO_NFE_ENFILEIRADO).not.toContain('enviada à Amazon com sucesso');
  });

  it("the modal's paragraphs: the upload is automatic; then the rule, 5 and 11 minutes", () => {
    expect(PARAGRAFOS_MODAL_REENVIO_NFE_AMAZON).toEqual([
      'O ERP envia a NF-e autorizada à Amazon automaticamente. Use o reenvio quando o aviso de ' +
        'envio de NF-e deste pedido pedir, ou depois de corrigir o que impediu o envio.',
      'Reenvie uma vez e aguarde. Nos 5 minutos seguintes à autorização da NF-e o ERP já está ' +
        'enviando a nota, e depois de um reenvio o botão fica bloqueado neste navegador por ' +
        'cerca de 11 minutos: um segundo envio nesses intervalos pode mandar a mesma NF-e duas ' +
        'vezes à Amazon.',
    ]);
    expect(PARAGRAFOS_MODAL_REENVIO_NFE_AMAZON[1]).toContain('5 minutos');
    expect(PARAGRAFOS_MODAL_REENVIO_NFE_AMAZON[1]).toContain('11 minutos');
  });

  it('an unrecognised failure waits too', () => {
    expect(MENSAGEM_REENVIO_NFE_FALHOU).toBe(
      `Não foi possível confirmar o reenvio da NF-e. ${AGUARDE}`,
    );
    expect(MENSAGEM_REENVIO_NFE_FALHOU).toContain(MENSAGEM_REENVIO_NFE_AMAZON_AGUARDE);
    expect(MENSAGEM_REENVIO_NFE_FALHOU).not.toMatch(TENTE_DE_NOVO);
  });

  it('the click-hold text names the click and when the button comes back', () => {
    expect(textoEsperaReenvioNfeAmazon({ motivo: 'clique', em: T0, fim: T0 + 660_000 })).toBe(
      `Reenvio pedido em ${formatarInstanteJob(T0)}. O botão volta em ` +
        `${formatarInstanteJob(T0 + 660_000)}: um segundo reenvio antes disso pode enviar a ` +
        'mesma NF-e duas vezes à Amazon.',
    );
  });

  it('the authorization-hold text names the authorization and when the re-drive comes back', () => {
    expect(
      textoEsperaReenvioNfeAmazon({ motivo: 'autorizacao', autorizadaEm: T0, fim: T0 + 300_000 }),
    ).toBe(
      `NF-e autorizada em ${formatarInstanteJob(T0)}: o ERP já está enviando a nota à Amazon. ` +
        `O reenvio volta em ${formatarInstanteJob(T0 + 300_000)}.`,
    );
    // São Paulo time, explicit: 13:00 UTC is 10:00 there.
    expect(formatarInstanteJob(T0)).toBe('03/12 10:00');
  });
});

/* -------------------------------------------------------------------------- */
/*                   The latest-NF-e query, shared with the form              */
/* -------------------------------------------------------------------------- */

describe('consultaNfeMaisRecenteDoPedido', () => {
  const db = getFirestore(
    initializeApp({ projectId: 'demo-reenvio-nfe' }, 'reenvio-nfe'),
    'default',
  );

  /** The pedido form's own query, transcribed. */
  const daPedidoForm = (pedidoId: string, n = 1, direcao: 'asc' | 'desc' = 'desc') =>
    buildQuery(nfeCollection.ref(db, { pedidoId }), [
      orderByField('ultima_modificacao', direcao),
      limit(n),
    ]);

  it("⭐ is EQUAL to the pedido form's latest-NF-e query (the SDK shares one listener)", () => {
    expect(queryEqual(consultaNfeMaisRecenteDoPedido(db, 'p1'), daPedidoForm('p1'))).toBe(true);
  });

  it('NEAR MISS — limit(2), ascending, or another pedido are not equal', () => {
    const q = consultaNfeMaisRecenteDoPedido(db, 'p1');
    expect(queryEqual(q, daPedidoForm('p1', 2))).toBe(false);
    expect(queryEqual(q, daPedidoForm('p1', 1, 'asc'))).toBe(false);
    expect(queryEqual(q, daPedidoForm('p2'))).toBe(false);
  });
});
