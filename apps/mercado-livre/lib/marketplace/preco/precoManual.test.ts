import type { Firestore } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MercadoLivreHttpError,
  MercadoLivreNetworkError,
  MercadoLivreValidationError,
} from '@delfrance/integrations-mercado-livre';

import type { PrecoFamilyRow } from './precoPlan';
import { type PrecoDraftOutcome, type PriceSyncApi, enviarPrecoDraft } from './precoDraftSend';
import { MODO_PRECO, type ValvulaPreco } from './precoValvula';
import {
  MANUAL_PRECO_MAX_PRODUTOS,
  ManualPrecoGuardError,
  enviarPrecoManual,
  manualPrecoConcurrency,
  mensagemDe,
} from './precoManual';

const CONTA = 'conta-1';
const TAB = 'tabNormal1';
const CONTA_DOC = { tabelaNormalOuterRef: `documents/tabelasDePrecos/${TAB}`, nome: 'Loja ML' };

/* --------------------------------- fixtures -------------------------------- */

/** Minimal fake Firestore: `resolverAnchors` only needs docRef + getAll. */
function fakeDb(docs: Record<string, Record<string, unknown> | null>): Firestore {
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ({ id, path: `${name}/${id}`, __id: id }),
    }),
    getAll: (...args: unknown[]) => {
      const refs = args.filter(
        (a): a is { __id: string } => a != null && typeof a === 'object' && '__id' in a,
      );
      return Promise.resolve(
        refs.map((ref) => {
          const data = docs[ref.__id];
          return { exists: data != null, data: () => data ?? undefined };
        }),
      );
    },
  };
  return db as unknown as Firestore;
}

function familyRow(over: Partial<PrecoFamilyRow> = {}): PrecoFamilyRow {
  return {
    produtoId: 'PROD',
    precos: { [TAB]: { valor: 50 } },
    propagatePriceToChildren: true,
    publicado: true,
    paiId: null,
    links: [
      {
        linkDocId: 'link1',
        id: 'MLB111',
        estado: 'p',
        status: 'active',
        sub_status: null,
        isUserProductModel: false,
      },
    ],
    children: [],
    ...over,
  };
}

const api = {} as unknown as PriceSyncApi;

/** Every send resolves to the same outcome unless a per-item map says otherwise. */
function fakeSend(
  outcome: PrecoDraftOutcome | ((itemId: string) => PrecoDraftOutcome),
): NonNullable<Parameters<typeof enviarPrecoManual>[2]['sendDraft']> {
  return vi.fn(async (_db, draft) =>
    typeof outcome === 'function' ? outcome(draft.itemId) : outcome,
  ) as never;
}

const ENVIADO: PrecoDraftOutcome = {
  kind: 'enviado',
  preco: 50,
  precoAtual: 40,
  variacoes: null,
};

function run(
  over: {
    docs?: Record<string, Record<string, unknown> | null>;
    produtoIds?: string[];
    baixarPreco?: boolean;
    incluirNaoPublicados?: boolean;
    rows?: PrecoFamilyRow[];
    conta?: Record<string, unknown>;
    sendDraft?: NonNullable<Parameters<typeof enviarPrecoManual>[2]['sendDraft']>;
    /** `null` = do not inject; the module reads the env itself. */
    valvula?: ValvulaPreco | null;
    api?: PriceSyncApi;
  } = {},
) {
  const docs = over.docs ?? { PROD: { paiId: null, nome: 'Camiseta' } };
  return enviarPrecoManual(
    fakeDb(docs),
    {
      integracaoId: CONTA,
      produtoIds: over.produtoIds ?? ['PROD'],
      baixarPreco: over.baixarPreco,
      // Passed through UNDEFINED unless a test says otherwise, so the default
      // path exercised here is the same one a caller omitting the field gets.
      incluirNaoPublicados: over.incluirNaoPublicados,
    },
    {
      nowMs: 1_700_000_000_000,
      conta: over.conta ?? CONTA_DOC,
      contaNome: 'Loja ML',
      api: over.api ?? api,
      fetchFamilias: vi.fn(async () => over.rows ?? [familyRow()]),
      sendDraft: over.sendDraft ?? fakeSend(ENVIADO),
      ...(over.valvula === null ? {} : { valvula: over.valvula ?? VALVULA_ABERTA }),
    },
  );
}

const VALVULA_ABERTA: ValvulaPreco = {
  modo: MODO_PRECO.on,
  canario: { todos: true },
  variacaoMaxPct: 30,
};

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.MERCADO_LIVRE_PRECO_MANUAL_CONCURRENCY;
});

/* -------------------------------------------------------------------------- */

describe('conta guards', () => {
  it('refuses a conta with no tabela normal — the run has no price source at all', async () => {
    await expect(run({ conta: { nome: 'Loja ML' } })).rejects.toBeInstanceOf(ManualPrecoGuardError);
    await expect(run({ conta: { tabelaNormalOuterRef: '' } })).rejects.toMatchObject({
      code: 'ML_CONTA_SEM_TABELA_NORMAL',
      status: 400,
    });
  });
});

describe('#804 S6/S7 — the classes the account-wide query drops silently', () => {
  /**
   * ⚠️ This used to assert a `NAO_PUBLICADO` SKIP unconditionally. That was the
   * wrong verdict for the same reason #1087 gave on the stock side: `publicado`
   * is an ERP CATALOGUE flag and says nothing about whether the anúncio is
   * live, so refusing on it left ML advertising a stale price on a selling
   * listing. The skip survives as an OPT-OUT; the default is to send.
   *
   * Both directions are pinned below, and they must stay that way: a test that
   * only proves the produto is now sent cannot show the opt-out still refuses,
   * and one that only proves the refusal cannot show the default changed.
   */
  it('an UNPUBLISHED produto with a live link is SENT by default, and says why', async () => {
    const res = await run({ rows: [familyRow({ publicado: false })] });

    expect(res.listings).toHaveLength(1);
    expect(res.listings[0]).toMatchObject({
      produtoId: 'PROD',
      outcome: 'enviado',
      // ⚠️ Stays null. The note is appended to `mensagem` only — an `enviado`
      // row carrying a motivo reads as a skip to every consumer of the envelope.
      motivo: null,
    });
    expect(res.listings[0]!.mensagem).toContain('Preço atualizado de 40 para 50.');
    expect(res.listings[0]!.mensagem).toContain('oculto (não publicado) no ERP');
    expect(res.resumo).toMatchObject({ enviados: 1, pulados: 0 });
  });

  it('a PUBLISHED produto is sent without the oculto note', async () => {
    // The near-miss control: without it the assertion above passes against a
    // note appended to every row unconditionally, which is exactly what a
    // dropped `publicado` fieldMask entry would produce (see `precoPlan.ts`).
    const res = await run({ rows: [familyRow({ publicado: true })] });

    expect(res.listings[0]).toMatchObject({ outcome: 'enviado', motivo: null });
    expect(res.listings[0]!.mensagem).not.toContain('oculto');
  });

  it('incluirNaoPublicados: false restores the skip, with its reason', async () => {
    const res = await run({
      rows: [familyRow({ publicado: false })],
      incluirNaoPublicados: false,
    });

    expect(res.listings).toHaveLength(1);
    expect(res.listings[0]).toMatchObject({
      produtoId: 'PROD',
      outcome: 'pulado',
      motivo: 'NAO_PUBLICADO',
      mensagem: 'O produto está oculto (não publicado) no ERP.',
    });
    expect(res.resumo).toMatchObject({ enviados: 0, pulados: 1 });
  });

  it('incluirNaoPublicados: false leaves a PUBLISHED produto alone', async () => {
    // The opt-out must gate on `publicado`, not simply refuse everything.
    const res = await run({ rows: [familyRow({ publicado: true })], incluirNaoPublicados: false });

    expect(res.listings[0]).toMatchObject({ outcome: 'enviado', motivo: null });
  });

  it('a produto whose link is missing for this conta reports SEM_LINK rather than vanishing', async () => {
    const res = await run({ rows: [familyRow({ links: [] })] });

    expect(res.listings).toHaveLength(1);
    expect(res.listings[0]).toMatchObject({
      outcome: 'pulado',
      motivo: 'SEM_LINK',
      mensagem: 'Este produto não tem anúncio nesta conta.',
    });
  });

  it('a selected VARIATION CHILD is priced through its anchor', async () => {
    const send = fakeSend(ENVIADO);
    const res = await enviarPrecoManual(
      fakeDb({ CHILD: { paiId: 'PROD', nome: 'Camiseta P' } }),
      { integracaoId: CONTA, produtoIds: ['CHILD'] },
      {
        nowMs: 1,
        conta: CONTA_DOC,
        contaNome: 'Loja ML',
        api,
        // The family read is asked for the ANCHOR, never the selected child.
        fetchFamilias: vi.fn(async (_db, args) => {
          expect(args.anchorIds).toEqual(['PROD']);
          return [familyRow()];
        }),
        sendDraft: send,
      },
    );

    expect(res.listings.map((l) => l.outcome)).toEqual(['enviado']);
    expect(res.familias).toBe(1);
  });

  it('a 2-deep paiId chain is reported, never priced as a family', async () => {
    const res = await run({ rows: [familyRow({ paiId: 'TOP' })] });

    expect(res.listings).toEqual([]);
    expect(res.produtosSemEnvio).toEqual([
      {
        produtoId: 'PROD',
        produtoNome: 'Camiseta',
        motivo: 'FAMILIA_NAO_ENCONTRADA',
        mensagem: 'Produto não encontrado ou não é um produto pai.',
      },
    ]);
  });

  it('a produto document that does not exist is reported PRODUTO_NAO_ENCONTRADO', async () => {
    const res = await run({ docs: { PROD: null }, rows: [] });

    expect(res.produtosSemEnvio).toEqual([
      {
        produtoId: 'PROD',
        produtoNome: null,
        motivo: 'PRODUTO_NAO_ENCONTRADO',
        mensagem: 'Produto não encontrado.',
      },
    ]);
    expect(res.familias).toBe(0);
  });

  it('an anchor the family read did not return is reported FAMILIA_NAO_ENCONTRADA', async () => {
    const res = await run({ rows: [] });

    expect(res.produtosSemEnvio.map((p) => p.motivo)).toEqual(['FAMILIA_NAO_ENCONTRADA']);
  });
});

describe('sending', () => {
  it('reports the old and the new price on a successful send', async () => {
    const res = await run();

    expect(res.listings[0]).toMatchObject({
      outcome: 'enviado',
      motivo: null,
      preco: 50,
      precoAnterior: 40,
      anuncioId: 'MLB111',
      linkDocId: 'link1',
      mensagem: 'Preço atualizado de 40 para 50.',
    });
    expect(res.resumo).toMatchObject({ enviados: 1, pulados: 0, falhas: 0, naoTentados: 0 });
  });

  it('forwards baixarPreco to the sender — the produtos table opts IN', async () => {
    const send = fakeSend(ENVIADO);
    await run({ baixarPreco: true, sendDraft: send });

    expect(send).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      api,
      expect.objectContaining({ baixarPreco: true }),
    );
  });

  it('defaults baixarPreco to false when the caller omits it', async () => {
    const send = fakeSend(ENVIADO);
    await run({ sendDraft: send });

    expect(send).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      api,
      expect.objectContaining({ baixarPreco: false }),
    );
  });

  it('a skipped listing carries the SENDER code and this module`s pt-BR wording', async () => {
    const res = await run({
      sendDraft: fakeSend({ kind: 'pulado', code: 'PRECO_ANTIGO_MAIOR', precoAtual: 60 }),
    });

    expect(res.listings[0]).toMatchObject({
      outcome: 'pulado',
      motivo: 'PRECO_ANTIGO_MAIOR',
      precoAnterior: 60,
    });
    expect(res.listings[0]!.mensagem).toContain('Permitir baixar preços');
  });

  it('a failure prefers the channel`s own message over the generic table entry', async () => {
    const res = await run({
      sendDraft: fakeSend({
        kind: 'falha',
        code: 'UPDATE_PRECO_ERROR',
        error: 'price must be greater than 0',
        precoAtual: 40,
      }),
    });

    expect(res.listings[0]).toMatchObject({
      outcome: 'falha',
      motivo: 'UPDATE_PRECO_ERROR',
      mensagem: 'price must be greater than 0',
    });
    expect(res.resumo.falhas).toBe(1);
  });
});

describe('the price valve (precoValvula)', () => {
  it('forwards the request`s valve and names the MANUAL surface to the sender', async () => {
    const send = fakeSend(ENVIADO);
    const valvula: ValvulaPreco = {
      modo: MODO_PRECO.on,
      canario: { todos: false, ids: new Set(['MLB1']) },
      variacaoMaxPct: 15,
    };

    await run({ sendDraft: send, valvula });

    expect(send).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      api,
      expect.objectContaining({ valvula, origem: { superficie: 'manual', jobId: null } }),
    );
  });

  it('without an injected valve it reads the App Hosting env, once for the request', async () => {
    vi.stubEnv('MERCADO_LIVRE_MODO_PRECO', 'dry-run');
    vi.stubEnv('MERCADO_LIVRE_CANARIO_PRECO', '');
    const send = fakeSend(ENVIADO);
    try {
      await run({ sendDraft: send, valvula: null });
    } finally {
      vi.unstubAllEnvs();
    }

    expect(send).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      api,
      expect.objectContaining({
        valvula: { modo: 'dry-run', canario: { todos: false, ids: new Set() }, variacaoMaxPct: 30 },
      }),
    );
  });

  it('a SIMULADO row carries the price it WOULD send and names both prices', async () => {
    const res = await run({
      sendDraft: fakeSend({ kind: 'pulado', code: 'SIMULADO', precoAtual: 40, preco: 50 }),
    });

    expect(res.listings[0]).toMatchObject({
      outcome: 'pulado',
      motivo: 'SIMULADO',
      preco: 50,
      precoAnterior: 40,
    });
    expect(res.listings[0]!.mensagem).toContain('Simulação');
    expect(res.listings[0]!.mensagem).toContain('De 40 para 50');
    expect(res.resumo).toMatchObject({ enviados: 0, pulados: 1 });
  });

  it('a VARIACAO_SUSPEITA row carries the refused price and the table`s wording', async () => {
    const res = await run({
      sendDraft: fakeSend({ kind: 'pulado', code: 'VARIACAO_SUSPEITA', precoAtual: 90, preco: 40 }),
    });

    expect(res.listings[0]).toMatchObject({
      motivo: 'VARIACAO_SUSPEITA',
      preco: 40,
      precoAnterior: 90,
    });
    expect(res.listings[0]!.mensagem).toContain('MERCADO_LIVRE_PRECO_VARIACAO_MAX_PCT');
    // The bound is about lowering a price; the text must not blame a rise.
    expect(res.listings[0]!.mensagem).toContain('REDUZ');
  });

  // The REAL sender, not a fake: the manual push must follow the same rule as the
  // job. A dry run judges every gate and touches neither ML nor Firestore.
  it.each([
    ['a rise past the bound would be sent', 20, 'SIMULADO'], // 20 → 50: +150 %
    ['a drop past the bound is refused', 80, 'VARIACAO_SUSPEITA'], // 80 → 50: -37.5 %
  ])('with the real sender, %s', async (_nome, precoNoMl, motivo) => {
    const getItem = vi.fn(async (id: string) => ({
      id,
      status: 'active',
      price: precoNoMl,
      base_price: precoNoMl,
    }));
    const updateItem = vi.fn();
    const res = await run({
      sendDraft: enviarPrecoDraft,
      api: { getItem, updateItem } as unknown as PriceSyncApi,
      baixarPreco: true,
      valvula: { ...VALVULA_ABERTA, modo: MODO_PRECO.dryRun },
    });

    expect(res.listings[0]).toMatchObject({ motivo, preco: 50, precoAnterior: precoNoMl });
    expect(updateItem).not.toHaveBeenCalled();
  });

  it('an ordinary skip still carries no price (near-miss: only the guard skips do)', async () => {
    const res = await run({
      sendDraft: fakeSend({ kind: 'pulado', code: 'PRECO_ANTIGO_IGUAL', precoAtual: 50 }),
    });
    expect(res.listings[0]).toMatchObject({ motivo: 'PRECO_ANTIGO_IGUAL', preco: null });
  });
});

describe('aborts', () => {
  const twoLinkRow = familyRow({
    links: [
      {
        linkDocId: 'link1',
        id: 'MLB111',
        estado: 'p',
        status: 'active',
        sub_status: null,
        isUserProductModel: false,
      },
      {
        linkDocId: 'link2',
        id: 'MLB222',
        estado: 'p',
        status: 'active',
        sub_status: null,
        isUserProductModel: false,
      },
    ],
  });

  beforeEach(() => {
    // Serialize the pool so "the first send aborts the rest" is deterministic
    // rather than a race between two concurrent workers.
    process.env.MERCADO_LIVRE_PRECO_MANUAL_CONCURRENCY = '1';
  });

  it('a 429 aborts the run, stamps pausadoAte and reports the rest nao-tentado', async () => {
    const res = await run({
      rows: [twoLinkRow],
      sendDraft: fakeSend((itemId) =>
        itemId === 'MLB111'
          ? { kind: 'pausa', err: new MercadoLivreHttpError('rate limited', 429, null) }
          : ENVIADO,
      ),
    });

    expect(res.listings.map((l) => [l.anuncioId, l.outcome, l.motivo])).toEqual([
      ['MLB111', 'nao-tentado', 'CONTA_PAUSADA'],
      ['MLB222', 'nao-tentado', 'CONTA_PAUSADA'],
    ]);
    expect(typeof res.pausadoAte).toBe('string');
    expect(res.resumo.naoTentados).toBe(2);
  });

  it('a dead credential aborts with REAUTH — reconnecting is a human action', async () => {
    const res = await run({
      rows: [twoLinkRow],
      sendDraft: fakeSend((itemId) =>
        itemId === 'MLB111' ? { kind: 'fatal', erro: 'credencial expirada' } : ENVIADO,
      ),
    });

    expect(res.listings.map((l) => l.motivo)).toEqual(['REAUTH', 'REAUTH']);
    expect(res.listings[0]!.mensagem).toBe('credencial expirada');
    expect(res.pausadoAte).toBeNull();
  });

  it('a 5xx the sender rethrows becomes ONE failed listing, not a dead request', async () => {
    const send = vi.fn(async (_db: unknown, draft: { itemId: string }) => {
      if (draft.itemId === 'MLB111') {
        throw new MercadoLivreHttpError('bad gateway', 502, null);
      }
      return ENVIADO;
    }) as never;
    const res = await run({ rows: [twoLinkRow], sendDraft: send });

    expect(res.listings.map((l) => [l.anuncioId, l.outcome, l.motivo])).toEqual([
      ['MLB111', 'falha', 'ERRO_CANAL'],
      ['MLB222', 'enviado', null],
    ]);
  });

  /**
   * `enviarPrecoDraft` rethrows every ML error it does not classify, not just
   * the 5xx one: a `fetch` that never connected and a response ML changed the
   * shape of both come out as siblings of `MercadoLivreHttpError`. Catching only
   * the HTTP subclass let those escape `runPool`'s `Promise.all` and answer the
   * REQUEST with an error, throwing away every listing's outcome — including the
   * ones already sent, whose link writebacks had already happened.
   */
  it.each([
    ['network', new MercadoLivreNetworkError('fetch failed')],
    ['validation', new MercadoLivreValidationError('resposta inesperada', [])],
  ])('a %s error is ONE failed listing, never a dead request', async (_nome, erro) => {
    const send = vi.fn(async (_db: unknown, draft: { itemId: string }) => {
      if (draft.itemId === 'MLB111') throw erro;
      return ENVIADO;
    }) as never;

    const res = await run({ rows: [twoLinkRow], sendDraft: send });

    expect(res.listings.map((l) => [l.anuncioId, l.outcome, l.motivo])).toEqual([
      ['MLB111', 'falha', 'ERRO_CANAL'],
      ['MLB222', 'enviado', null],
    ]);
    expect(res.resumo).toMatchObject({ enviados: 1, falhas: 1 });
  });

  it('a non-ML error is never swallowed (repo rule 6)', async () => {
    const send = vi.fn(async () => {
      throw new TypeError('coding bug');
    }) as never;

    await expect(run({ sendDraft: send })).rejects.toBeInstanceOf(TypeError);
  });
});

describe('tunables + wording', () => {
  it('caps the selection at the legacy 50 and floors concurrency at 1', () => {
    expect(MANUAL_PRECO_MAX_PRODUTOS).toBe(50);

    process.env.MERCADO_LIVRE_PRECO_MANUAL_CONCURRENCY = '0';
    expect(manualPrecoConcurrency()).toBe(1);
    process.env.MERCADO_LIVRE_PRECO_MANUAL_CONCURRENCY = '8';
    expect(manualPrecoConcurrency()).toBe(8);
  });

  it('names the status back to the operator for the dynamic STATUS_<x> codes', () => {
    expect(mensagemDe('STATUS_payment_required')).toContain('payment_required');
    expect(mensagemDe('PRECO_NAO_MODIFICAVEL')).toContain('automação de preços');
    // An unknown code still renders something safe rather than `undefined`.
    expect(mensagemDe('QUALQUER_COISA')).toBe('Não enviado.');
  });
});
