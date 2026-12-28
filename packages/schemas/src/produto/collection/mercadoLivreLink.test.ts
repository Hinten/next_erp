import { describe, expect, it } from 'vitest';
import {
  ESTADO_PUBLICACAO_ML,
  ML_CAUSA_CAMPO,
  ML_CAUSA_TIPO,
  campoAtributo,
  contaDoLinkMercadoLivre,
  mlCausaSchema,
  mlModeracaoSchema,
  produtoMercadoLivreLinkSchema,
  variacaoMercadoLivreLinkSchema,
  estadoPublicacaoMlSchema,
  linkHasLiveListing,
  moderacaoAguardaCorrecao,
  moderacaoRemoveuAnuncio,
  precisaConsultarModeracao,
  acaoStatusAnuncio,
} from './mercadoLivreLink';

describe('produtoMercadoLivreLinkSchema', () => {
  it('parses a legacy-shaped ProdutoMercadoLivre fixture doc', () => {
    const fixture = {
      contaOuterRef: 'documents/integracao/conta-ml-1',
      channels: ['marketplace'],
      estado: 'p',
      status: 'active',
      sub_status: null,
      id: 'MLB123456789',
      sku: 'SKU-001',
      descricao: 'Camiseta 100% algodão.',
      site_id: 'MLB',
      title: 'Camiseta Básica Azul',
      category_id: 'MLB1234',
      condition: 'new',
      listing_type_id: 'gold_special',
      crossdocking: null,
      freteGratis: true,
      precoPublicado: 49.9,
      tarifaFrete: 5.5,
      comissao: 4.99,
      isUserProductModel: true,
      video_id: null,
      attributes: [{ id: 'BRAND', value_name: 'Genérica' }],
      errors: null,
      ultimaModificacao: 1_700_000_000_000,
      dataCadastro: 1_690_000_000_000,
    };
    const parsed = produtoMercadoLivreLinkSchema.parse(fixture);
    expect(parsed).toMatchObject({
      contaOuterRef: 'documents/integracao/conta-ml-1',
      estado: 'p',
      id: 'MLB123456789',
      title: 'Camiseta Básica Azul',
      condition: 'new',
      isUserProductModel: true,
    });
  });

  it('leaves `causas` null on a Flutter-written doc, which never sets it', () => {
    // The whole reason it is additive+nullable: the migrated corpus is full of
    // docs whose legacy writer knew nothing about this field.
    const parsed = produtoMercadoLivreLinkSchema.parse({
      contaOuterRef: 'documents/integracao/conta-1',
      title: 'X',
      errors: null,
    });
    expect(parsed.causas).toBeNull();
  });

  it('round-trips the structured causes the publisher writes', () => {
    const parsed = produtoMercadoLivreLinkSchema.parse({
      contaOuterRef: 'documents/integracao/conta-1',
      title: 'X',
      errors: ['error · item.attributes.missing_required — falta BRAND [item.attributes]'],
      causas: [
        {
          code: 'item.attributes.missing_required',
          causaId: 147,
          tipo: ML_CAUSA_TIPO.erro,
          departamento: 'catalog',
          mensagem: 'The attributes [BRAND] are required for category MLB1234.',
          referencias: ['item.attributes'],
          campos: [campoAtributo('BRAND')],
        },
      ],
    });
    expect(parsed.causas).toEqual([
      expect.objectContaining({ causaId: 147, tipo: 'error', campos: ['attributes.BRAND'] }),
    ]);
  });

  it('requires contaOuterRef and a non-empty title', () => {
    expect(produtoMercadoLivreLinkSchema.safeParse({ title: 'X' }).success).toBe(false);
    expect(
      produtoMercadoLivreLinkSchema.safeParse({
        contaOuterRef: 'documents/integracao/conta-1',
        title: '',
      }).success,
    ).toBe(false);
  });

  it('applies the documented Flutter constructor defaults', () => {
    const parsed = produtoMercadoLivreLinkSchema.parse({
      contaOuterRef: 'documents/integracao/conta-1',
      title: 'X',
    });
    expect(parsed).toMatchObject({
      channels: ['marketplace'],
      estado: 'r',
      site_id: 'MLB',
      condition: 'new',
      freteGratis: false,
      isUserProductModel: false,
    });
    expect(parsed.id).toBeNull();
    expect(parsed.errors).toBeNull();
  });

  it('accepts every ESTADO_PUBLICACAO short code', () => {
    for (const code of ['r', 'a', 'ep', 'v', 'p', 'pa', 'c', 'E', 'am', 'rm']) {
      expect(estadoPublicacaoMlSchema.safeParse(code).success).toBe(true);
    }
    expect(estadoPublicacaoMlSchema.safeParse('x').success).toBe(false);
  });

  it('names every estado member on the as-const companion', () => {
    // `prefer-schema-enum` reads the companion, so a member added to the enum
    // and not to it is a member no call site can spell — and the rule then
    // silently STOPS policing that value's raw literals rather than erroring.
    // The loop above cannot catch that; only this can.
    expect(Object.values(ESTADO_PUBLICACAO_ML).sort()).toEqual(
      [...estadoPublicacaoMlSchema.options].sort(),
    );
  });

  it('preserves unknown top-level fields and unknown keys inside attribute entries', () => {
    const parsed = produtoMercadoLivreLinkSchema.parse({
      contaOuterRef: 'documents/integracao/conta-1',
      title: 'X',
      attributes: [{ id: 'BRAND', value_name: 'Genérica', extraKey: 'x' }],
      _futureMlField: 'whatever',
    });
    expect(parsed.attributes?.[0]).toMatchObject({ id: 'BRAND', extraKey: 'x' });
    expect((parsed as Record<string, unknown>)._futureMlField).toBe('whatever');
  });
});

describe('variacaoMercadoLivreLinkSchema', () => {
  it('parses a legacy-shaped VariacoesML fixture doc', () => {
    const fixture = {
      id: 111222333,
      itemId: 'MLB999888777',
      produtoVariacaoOuterRef: 'documents/produtos/variacao-1',
      produtoMercadoLivreOuterRef: 'documents/produtos/produto-1/produtoMercadoLivre/link-1',
      sku: 'SKU-001-AZUL-M',
      attributes: [{ id: 'COLOR', value_name: 'Azul' }],
    };
    const parsed = variacaoMercadoLivreLinkSchema.parse(fixture);
    expect(parsed).toMatchObject({
      id: 111222333,
      itemId: 'MLB999888777',
      produtoVariacaoOuterRef: 'documents/produtos/variacao-1',
      sku: 'SKU-001-AZUL-M',
    });
  });

  it('requires both outer refs', () => {
    expect(
      variacaoMercadoLivreLinkSchema.safeParse({
        produtoMercadoLivreOuterRef: 'documents/produtos/produto-1/produtoMercadoLivre/link-1',
      }).success,
    ).toBe(false);
    expect(
      variacaoMercadoLivreLinkSchema.safeParse({
        produtoVariacaoOuterRef: 'documents/produtos/variacao-1',
      }).success,
    ).toBe(false);
  });

  it('defaults id, itemId, sku and attributes to null when absent', () => {
    const parsed = variacaoMercadoLivreLinkSchema.parse({
      produtoVariacaoOuterRef: 'documents/produtos/variacao-1',
      produtoMercadoLivreOuterRef: 'documents/produtos/produto-1/produtoMercadoLivre/link-1',
    });
    expect(parsed.id).toBeNull();
    expect(parsed.itemId).toBeNull();
    expect(parsed.sku).toBeNull();
    expect(parsed.attributes).toBeNull();
  });

  it('preserves unknown top-level fields (pass-through)', () => {
    const parsed = variacaoMercadoLivreLinkSchema.parse({
      produtoVariacaoOuterRef: 'documents/produtos/variacao-1',
      produtoMercadoLivreOuterRef: 'documents/produtos/produto-1/produtoMercadoLivre/link-1',
      _futureField: 'whatever',
    });
    expect((parsed as Record<string, unknown>)._futureField).toBe('whatever');
  });
});

describe('mlCausaSchema', () => {
  it('needs only a message — every other field defaults', () => {
    expect(mlCausaSchema.parse({ mensagem: 'algo deu errado' })).toEqual({
      code: null,
      causaId: null,
      tipo: null,
      departamento: null,
      mensagem: 'algo deu errado',
      referencias: [],
      campos: [],
    });
  });

  it('rejects a tipo outside the two ML documents', () => {
    expect(mlCausaSchema.safeParse({ mensagem: 'x', tipo: 'critical' }).success).toBe(false);
  });

  it('names the four fixed listing-form controls', () => {
    expect(Object.values(ML_CAUSA_CAMPO)).toEqual([
      'title',
      'descricao',
      'category_id',
      'listing_type_id',
    ]);
    expect(campoAtributo('GTIN')).toBe('attributes.GTIN');
  });
});

describe('mlModeracaoSchema', () => {
  it('every field defaults — the mapper, not the schema, decides what is worth storing', () => {
    expect(mlModeracaoSchema.parse({ motivo: 'infringe as políticas' })).toEqual({
      nome: null,
      dataCriacao: null,
      motivo: 'infringe as políticas',
      remedio: null,
      secoes: [],
      evidencias: [],
    });
  });

  /**
   * ⚠️ Two DIFFERENT nulls, and a reader must not collapse them. `remedio: null`
   * says a fix does not exist (a removed listing); `motivo: null` says ML
   * moderated the listing and supplied no text, with `nome` still naming the
   * filter that fired. Only the second leaves something to render from `nome`.
   */
  it('separates "no fix exists" from "no text supplied"', () => {
    const semTexto = mlModeracaoSchema.parse({ nome: 'POOR_QUALITY_THUMBNAIL' });
    expect(semTexto.motivo).toBeNull();
    expect(semTexto.nome).toBe('POOR_QUALITY_THUMBNAIL');

    const semConserto = mlModeracaoSchema.parse({ motivo: 'cancelado', nome: 'DENYLIST' });
    expect(semConserto.remedio).toBeNull();
    expect(semConserto.motivo).toBe('cancelado');
  });

  /**
   * ⚠️ The load-bearing default. ML returns a REASON and NO REMEDY for a listing
   * it removed, "pois a moderação não tem um REMEDY" — the seller cannot modify
   * or recover it. A reader must be able to tell that apart from "we did not
   * store the remedy", which is why the field is nullable rather than
   * `.default('')`.
   */
  it('defaults remedio to NULL — the removed-listing case, never an empty string', () => {
    const removido = mlModeracaoSchema.parse({ motivo: 'cancelado por falsificação' });
    expect(removido.remedio).toBeNull();
    expect(removido.remedio).not.toBe('');
  });

  it('does NOT reject a moderação with no motivo — dropping it would read as healthy', () => {
    // `moderacoes: []` is byte-identical to "not moderated" on disk. Storing the
    // filter name is the only way to tell those apart; `mapModeracoes` is the
    // gate that refuses an entry carrying neither text nor name.
    expect(mlModeracaoSchema.safeParse({ nome: 'DENYLIST' }).success).toBe(true);
  });

  /**
   * ⚠️ A STRING, deliberately. ML sends `2021-04-14T10:47:05.270-0400` on one
   * doc page and `2022-10-25 15:57:46.0` on another; the second carries no zone,
   * so parsing it answers differently on each of this repo's three server
   * timezones. Both must round-trip untouched.
   */
  it('keeps either date_created format verbatim', () => {
    for (const raw of ['2021-04-14T10:47:05.270-0400', '2022-10-25 15:57:46.0']) {
      expect(mlModeracaoSchema.parse({ motivo: 'x', dataCriacao: raw }).dataCriacao).toBe(raw);
    }
  });
});

describe('the moderacoes field on both link schemas', () => {
  /**
   * Additive and nullable, exactly like `status`/`sub_status`/`causas`: a
   * migrated Flutter row has no such key and must parse, not fail.
   */
  it('defaults to null on a link doc that predates it', () => {
    const parsed = produtoMercadoLivreLinkSchema.parse({
      contaOuterRef: 'documents/integracao/c1',
      title: 'Camiseta',
    });
    expect(parsed.moderacoes).toBeNull();
  });

  it('is carried by the MEMBER link too — moderation is per ML item', () => {
    // A User-Products family folds the winner's up to the parent, so every member
    // has to be able to hold its own.
    const parsed = variacaoMercadoLivreLinkSchema.parse({
      produtoVariacaoOuterRef: 'documents/produtos/child1',
      produtoMercadoLivreOuterRef: 'documents/produtos/p1/produtoMercadoLivre/link1',
      moderacoes: [{ motivo: 'foto de baixa qualidade' }],
    });
    expect(parsed.moderacoes?.[0]?.motivo).toBe('foto de baixa qualidade');
    expect(parsed.moderacoes?.[0]?.remedio).toBeNull();
  });
});

/**
 * The gate the whole `moderacoes` three-value contract rests on. It moved here
 * from `apps/mercado-livre` when apps/web needed the same decision (#1239) —
 * being PURE is what lets both sides share it, so these tests must stay pure
 * too: no clock, no network, no Firestore.
 */
describe('precisaConsultarModeracao', () => {
  /**
   * The gate is the cost model. `items` fires for every change to every listing
   * the seller owns, so a healthy one must keep costing the single
   * `GET /items/{id}` it costs today.
   */
  it('never fires for a plainly healthy listing', () => {
    expect(precisaConsultarModeracao('active', null)).toBe(false);
    expect(precisaConsultarModeracao('active', [])).toBe(false);
    expect(precisaConsultarModeracao('paused', ['out_of_stock'])).toBe(false);
    expect(precisaConsultarModeracao('closed', ['deleted'])).toBe(false);
    expect(precisaConsultarModeracao(null, null)).toBe(false);
  });

  it('fires on under_review whatever the sub_status — every one is a moderation', () => {
    // Including one we have not catalogued: a listing under review with an
    // unfamiliar sub_status is exactly where the reason matters most.
    for (const sub of [null, [], ['waiting_for_patch'], ['algo_novo_do_ml']]) {
      expect(precisaConsultarModeracao('under_review', sub)).toBe(true);
    }
  });

  /**
   * ⚠️ The case that made `moderacoes` a separate field rather than a reuse of
   * `errors`: the listing is LIVE and sendable, so the #781 stock re-arm gate
   * would have wiped the diagnosis on the very write that produced it.
   */
  it('fires for an ACTIVE listing carrying an image moderation', () => {
    expect(precisaConsultarModeracao('active', ['poor_quality_thumbnail'])).toBe(true);
    expect(precisaConsultarModeracao('active', ['moderation_penalty'])).toBe(true);
  });

  it('fires for the preventive pause and the closed penalty', () => {
    expect(precisaConsultarModeracao('paused', ['moderation_penalty'])).toBe(true);
    expect(precisaConsultarModeracao('closed', ['moderation_penalty'])).toBe(true);
  });

  it('fires for BOTH of ML picture-pending spellings', () => {
    // Not a typo of one another — ML uses one per page, and normalising to a
    // single spelling would miss whichever page turns out to be right.
    expect(precisaConsultarModeracao('paused', ['picture_download_pending'])).toBe(true);
    expect(precisaConsultarModeracao('under_review', ['picture_downloading_pending'])).toBe(true);
  });

  it('fires when a moderation sub_status sits alongside ordinary ones', () => {
    expect(precisaConsultarModeracao('paused', ['out_of_stock', 'moderation_penalty'])).toBe(true);
  });
});

/* ------------------------ moderacaoRemoveuAnuncio ------------------------- */

/**
 * ⚠️ The near-misses are the point of this block, not the hit. A `true` here is
 * expensive in both directions — it drops the produto out of both ML sweeps via
 * `linkHasLiveListing`, and it tells the operator to throw the anúncio away — so
 * every other `under_review` sub_status has to be pinned as NOT terminal, one
 * assertion each. Asserting only that `forbidden` fires would leave a widened
 * predicate green.
 */
describe('moderacaoRemoveuAnuncio', () => {
  it('fires for under_review + forbidden, the one state ML calls unrecoverable', () => {
    expect(moderacaoRemoveuAnuncio('under_review', ['forbidden'])).toBe(true);
    // Alongside others, in any position — ML sends `sub_status` as an array.
    expect(moderacaoRemoveuAnuncio('under_review', ['held', 'forbidden'])).toBe(true);
  });

  it('does NOT fire for any other under_review sub_status — each is still savable', () => {
    // `waiting_for_patch`: ML names the fix and editing reactivates the listing.
    expect(moderacaoRemoveuAnuncio('under_review', ['waiting_for_patch'])).toBe(false);
    // `held`: "Inativo. Em revisão pelo Mercado Livre" — ML has not decided yet.
    expect(moderacaoRemoveuAnuncio('under_review', ['held'])).toBe(false);
    // `pending_documentation`: a brand-protection report, answered with documents.
    expect(moderacaoRemoveuAnuncio('under_review', ['pending_documentation'])).toBe(false);
    // A fraud-risk suspension, not a removal.
    expect(moderacaoRemoveuAnuncio('under_review', ['suspended'])).toBe(false);
    expect(moderacaoRemoveuAnuncio('under_review', ['suspended_for_prevention'])).toBe(false);
    // Transient; it resolves itself.
    expect(moderacaoRemoveuAnuncio('under_review', ['picture_downloading_pending'])).toBe(false);
    // Under review with no sub_status at all says nothing about removal.
    expect(moderacaoRemoveuAnuncio('under_review', null)).toBe(false);
    expect(moderacaoRemoveuAnuncio('under_review', [])).toBe(false);
  });

  /**
   * ⚠️ The STATUS is half the predicate. `forbidden` under any other status is
   * not the state ML documents as a removal, and reading the sub_status alone
   * would mark listings terminal on a status ML has not settled.
   */
  it('does NOT fire for forbidden under another status, or for a healthy listing', () => {
    expect(moderacaoRemoveuAnuncio('paused', ['forbidden'])).toBe(false);
    expect(moderacaoRemoveuAnuncio('active', ['forbidden'])).toBe(false);
    expect(moderacaoRemoveuAnuncio('active', null)).toBe(false);
    expect(moderacaoRemoveuAnuncio('closed', ['deleted'])).toBe(false);
    expect(moderacaoRemoveuAnuncio(null, null)).toBe(false);
    expect(moderacaoRemoveuAnuncio(undefined, undefined)).toBe(false);
  });

  it('agrees with precisaConsultarModeracao — a removal is always worth a reason', () => {
    // Not a tautology: the two predicates are independent, and a removal whose
    // REASON never gets fetched leaves the operator a red badge and no text.
    expect(precisaConsultarModeracao('under_review', ['forbidden'])).toBe(true);
  });
});

/* ---------------------------- linkHasLiveListing --------------------------- */

describe('linkHasLiveListing', () => {
  it('counts a removed-by-moderation listing as NOT live', () => {
    // The `integracoesComProduto` half of #1226: without this the produto stays
    // in the anchor pre-filter both sweeps open with, for a listing ML deleted.
    expect(
      linkHasLiveListing({ id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.removidoPorModeracao }),
    ).toBe(false);
    expect(linkHasLiveListing({ id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.cancelado })).toBe(false);
  });

  /**
   * ⚠️ The other direction, and the more expensive one to get wrong: a false
   * negative here is a SILENT stock + price outage. Only the two ML-terminal
   * estados may answer `false`; merely-unsendable ones must stay live.
   */
  it('keeps every merely-unsendable estado live', () => {
    for (const estado of [
      ESTADO_PUBLICACAO_ML.erro,
      ESTADO_PUBLICACAO_ML.aguardandoMigracao,
      ESTADO_PUBLICACAO_ML.pausado,
      ESTADO_PUBLICACAO_ML.emRevisao,
      ESTADO_PUBLICACAO_ML.publicado,
    ]) {
      expect(linkHasLiveListing({ id: 'MLB1', estado })).toBe(true);
    }
  });
});

/* ------------------------- contaDoLinkMercadoLivre ------------------------ */

describe('contaDoLinkMercadoLivre — the anchor’s conta reader (contaOuterRef, nothing else)', () => {
  it.each([
    ['the canonical form', 'documents/integracao/C1'],
    ['the bare form', 'integracao/C1'],
    ['a leading slash', '/documents/integracao/C1'],
  ])('EQUAL: %s reads as the same conta, C1', (_r, ref) => {
    expect(contaDoLinkMercadoLivre({ contaOuterRef: ref, id: 'MLB1' })).toBe('C1');
  });

  it('⚠️ NEAR-MISS: another conta’s ref reads as THAT conta — never C1, and never case-folded', () => {
    expect(contaDoLinkMercadoLivre({ contaOuterRef: 'documents/integracao/C2' })).toBe('C2');
    expect(contaDoLinkMercadoLivre({ contaOuterRef: 'documents/integracao/c1' })).toBe('c1');
  });

  it.each([
    ['another collection’s ref', 'documents/produtos/C1'],
    ['a bare id (not a ref)', 'C1'],
    ['the collection alone', 'integracao'],
    ['an empty string', ''],
    ['null', null],
    ['a number', 42],
    // A reader that stringified before it parsed would read this as C1: `String([ref])` is the ref.
    ['the ref inside an array', ['documents/integracao/C1']],
  ])('⚠️ NEAR-MISS: %s reads null — never C1', (_r, ref) => {
    expect(contaDoLinkMercadoLivre({ contaOuterRef: ref, id: 'MLB1' })).toBeNull();
  });

  it.each([['contaProdutoShopeeOuterRef'], ['contaLojaIntegrada'], ['contaAmazonOuterRef']])(
    '⚠️ NEAR-MISS: a doc carrying ONLY %s (another channel’s conta field) reads null',
    (campo) => {
      // The copy-paste trap: one identifier apart, it compiles, and the trigger goes silent.
      expect(
        contaDoLinkMercadoLivre({ [campo]: 'documents/integracao/C1', id: 'MLB1' }),
      ).toBeNull();
      // ÂNCORA: the same body under the right field does read C1.
      expect(
        contaDoLinkMercadoLivre({ contaOuterRef: 'documents/integracao/C1', id: 'MLB1' }),
      ).toBe('C1');
    },
  );

  it.each([
    ['a parent-link path', 'documents/produtos/P1/produtoMercadoLivre/L1'],
    // The discriminating row: a conta ref, so a reader falling back to the parent-ref FIELD
    // would read C1 here. A pure reader cannot dereference the parent link, so reading that
    // field is the only hop it could make, and the path above folds to null either way.
    ['a conta-shaped value', 'documents/integracao/C1'],
  ])(
    '⚠️ NEAR-MISS, no parent hop: a variation link with no own contaOuterRef reads null, its parent ref being %s',
    (_r, pai) => {
      // Following the parent link is the app's resolver's job; this reader never reads elsewhere.
      expect(contaDoLinkMercadoLivre({ id: 123, produtoMercadoLivreOuterRef: pai })).toBeNull();
    },
  );

  it('reads the conta whatever the link’s state — liveness is the predicates’ job', () => {
    expect(
      contaDoLinkMercadoLivre({
        contaOuterRef: 'documents/integracao/C1',
        id: 'MLB1',
        estado: ESTADO_PUBLICACAO_ML.cancelado,
      }),
    ).toBe('C1');
  });

  it('⛔ a raw document never makes it throw', () => {
    for (const bruto of [
      {},
      { contaOuterRef: undefined },
      { contaOuterRef: { caminho: 'integracao/C1' } },
      { contaOuterRef: 'documents/integracao/C1', id: { valor: 1 } },
    ]) {
      expect(() => contaDoLinkMercadoLivre(bruto)).not.toThrow();
    }
  });
});

/* --------------------------- acaoStatusAnuncio ---------------------------- */

describe('acaoStatusAnuncio', () => {
  const PUBLICADO = { id: 'MLB1', estado: 'p', status: 'active' };

  it('offers Pausar on a live listing and Reativar on a paused one', () => {
    expect(acaoStatusAnuncio(PUBLICADO)).toBe('pausar');
    expect(acaoStatusAnuncio({ id: 'MLB1', estado: 'pa', status: 'paused' })).toBe('reativar');
  });

  it('offers nothing on a listing that was never published', () => {
    expect(acaoStatusAnuncio({ id: null, estado: 'r', status: null })).toBeNull();
    // `''` is the migrated-corpus shape the backend also treats as unpublished.
    expect(acaoStatusAnuncio({ id: '', estado: 'r', status: null })).toBeNull();
    expect(acaoStatusAnuncio(null)).toBeNull();
    expect(acaoStatusAnuncio(undefined)).toBeNull();
  });

  it('offers nothing once the listing is cancelled — closed is terminal on ML', () => {
    expect(acaoStatusAnuncio({ id: 'MLB1', estado: 'c', status: 'closed' })).toBeNull();
    // `estado` lagging behind the raw status must not reopen the control either.
    expect(acaoStatusAnuncio({ id: 'MLB1', estado: 'p', status: 'closed' })).toBeNull();
    // ⚠️ The case that makes the `estado` rung load-bearing rather than
    // redundant with the raw-status one: a LEGACY cancelled row carries `estado
    // 'c'` and NO `status`, so without it the absent-status fallback below would
    // offer to pause a listing ML closed long ago. Deleting that rung passes
    // every other assertion in this block.
    expect(acaoStatusAnuncio({ id: 'MLB1', estado: 'c' })).toBeNull();
    expect(acaoStatusAnuncio({ id: 'MLB1', estado: 'c', status: null })).toBeNull();
  });

  it('offers nothing while ML is mid-decision', () => {
    expect(acaoStatusAnuncio({ id: 'MLB1', estado: 'v', status: 'under_review' })).toBeNull();
    expect(acaoStatusAnuncio({ id: 'MLB1', estado: 'a', status: 'payment_required' })).toBeNull();
  });

  it('offers nothing once ML has REMOVED the listing (#1226)', () => {
    expect(
      acaoStatusAnuncio({
        id: 'MLB1',
        estado: 'rm',
        status: 'under_review',
        sub_status: ['forbidden'],
      }),
    ).toBeNull();
    // ⚠️ Same shape as the cancelado rung, and load-bearing for the same reason:
    // a stale `status: 'active'` sitting beside `estado 'rm'` must not reopen
    // the control. The `estado` rung runs ABOVE the raw-status arm.
    expect(acaoStatusAnuncio({ id: 'MLB1', estado: 'rm', status: 'active' })).toBeNull();
    expect(acaoStatusAnuncio({ id: 'MLB1', estado: 'rm' })).toBeNull();
  });

  it('offers NOTHING while ML is mid-UPtin-migration, even with a live status', () => {
    // ⚠️ THE rung the raw-status arm would otherwise override.
    // `stampAguardandoMigracao` writes `estado` + `ultimaModificacao` ALONE and
    // its three call sites return immediately, so `status` is left at its
    // previous value — `'active'` for a listing ML has just begun migrating.
    // ML 404s any change to a migrating source item, and `anuncioStatus.ts`'s
    // 404 branch records `closed`: the produto would leave BOTH ML sweeps for a
    // listing that was only migrating.
    expect(acaoStatusAnuncio({ id: 'MLB1', estado: 'am', status: 'active' })).toBeNull();
    expect(acaoStatusAnuncio({ id: 'MLB1', estado: 'am', status: 'paused' })).toBeNull();
    expect(acaoStatusAnuncio({ id: 'MLB1', estado: 'am' })).toBeNull();
  });

  it('offers NOTHING for any estado ML has not settled — an allow-list, not a fallthrough', () => {
    // The near-miss for the corpus rung below: a DENY-list read every estado
    // other than `pausado` as live, so five more states answered `pausar`.
    for (const estado of ['r', 'a', 'ep', 'v', 'E']) {
      expect(acaoStatusAnuncio({ id: 'MLB1', estado })).toBeNull();
    }
  });

  it('treats a published link with NO status as live — the legacy corpus (#780)', () => {
    // The near-miss that keeps this rung honest: absent status reads as live,
    // but an absent status with `estado 'pa'` must still read as PAUSED, or the
    // button would offer to pause something already paused.
    expect(acaoStatusAnuncio({ id: 'MLB1', estado: 'p' })).toBe('pausar');
    expect(acaoStatusAnuncio({ id: 'MLB1', estado: 'pa' })).toBe('reativar');
    // ⚠️ `estado` ABSENT is not the corpus — the schema defaults it to `'r'` and
    // Flutter always wrote it, so a link with no estado at all is a shape nobody
    // produces. It answers null rather than guessing the listing is live.
    expect(acaoStatusAnuncio({ id: 'MLB1' })).toBeNull();
    // ...and an empty-string status is "absent", not an unknown ML value.
    expect(acaoStatusAnuncio({ id: 'MLB1', estado: 'pa', status: '' })).toBe('reativar');
  });
});

/* ------------------------ moderacaoAguardaCorrecao ------------------------ */

describe('moderacaoAguardaCorrecao', () => {
  it('is true where only the seller can unblock the listing', () => {
    expect(moderacaoAguardaCorrecao('under_review', ['waiting_for_patch'])).toBe(true);
    expect(moderacaoAguardaCorrecao('under_review', ['pending_documentation'])).toBe(true);
    // An uncatalogued sibling substatus does not hide it.
    expect(moderacaoAguardaCorrecao('under_review', ['novo', 'waiting_for_patch'])).toBe(true);
  });

  it('is false where the wait is on ML, or nothing says what to do', () => {
    for (const s of [
      'held',
      'suspended',
      'suspended_for_prevention',
      'picture_downloading_pending',
    ]) {
      expect(moderacaoAguardaCorrecao('under_review', [s])).toBe(false);
    }
    expect(moderacaoAguardaCorrecao('under_review', null)).toBe(false);
    expect(moderacaoAguardaCorrecao('under_review', [])).toBe(false);
  });

  it('is false for a listing ML removed for good, whatever else it lists', () => {
    expect(moderacaoAguardaCorrecao('under_review', ['forbidden'])).toBe(false);
    expect(moderacaoAguardaCorrecao('under_review', ['waiting_for_patch', 'forbidden'])).toBe(
      false,
    );
  });

  it('is false on any other status, a penalised live listing included', () => {
    expect(moderacaoAguardaCorrecao('active', ['poor_quality_thumbnail'])).toBe(false);
    expect(moderacaoAguardaCorrecao('paused', ['moderation_penalty'])).toBe(false);
    expect(moderacaoAguardaCorrecao('closed', ['waiting_for_patch'])).toBe(false);
    expect(moderacaoAguardaCorrecao(null, ['waiting_for_patch'])).toBe(false);
  });
});
