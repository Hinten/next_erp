import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  espelhoArmazenadoDoMembro,
  espelhoDoMembroUnico,
  planejarSincronizacaoDoMembroUnico,
  type ParentParaMembroUnico,
} from '@delfrance/schemas';

import { resumirEstoques, type EstoqueBruto } from './predicate';
import {
  idDoPaiNovo,
  montarPaiDoMembroUnico,
  planejarConversao,
  planejarPonteiro,
  type EntradaConversao,
  type PlanoDeConversao,
} from './transform';

const PRODUTO = 'prod-1';

function linha(over: Partial<EstoqueBruto> = {}): EstoqueBruto {
  return {
    docId: 'linha-1',
    depositoOuterRef: 'documents/depositos/dep-1',
    quantidade: 10,
    quantidadeReservada: 0,
    ...over,
  };
}

/** A legacy Produto Simples as it sits in the corpus: a root, childless, full. */
const SIMPLES: Record<string, unknown> = {
  nome: 'Bandeja',
  sku: ' BAN-1 ',
  paiId: null,
  ehKit: false,
  componentesKit: null,
  componentesKitKeys: null,
  ehKitVirtual: false,
  categoriaProdutoOuterRef: 'documents/categoriaProduto/c1',
  pesoLiquidoKg: 1.5,
  pesoBrutoKg: 1.7,
  alturaCm: 10,
  larguraCm: 20,
  profundidadeCm: 30,
  precos: { 'listaDePrecos/normal': { preco: 12.5, custo: 4 } },
  custo: 4,
  propagatePriceToChildren: true,
  fotos: [{ arquivoOuterRef: 'documents/arquivos/a1' }],
  fotosArquivosIds: ['a1'],
  videos: null,
  anexos: null,
  integracoesComProduto: ['documents/integracao/amazon-1'],
  codFornecedor: 'F-9',
  ofereceFreteGratis: true,
  permiteVendaSemEstoque: false,
  crossdocking: 3,
  timestamp: 1_600_000_000_000,
  ultimaModificacao: 1_700_000_000_000,
};

function entrada(over: Partial<EntradaConversao> = {}): EntradaConversao {
  return {
    produtoId: PRODUTO,
    produto: SIMPLES,
    temFilhos: false,
    temVinculoMercadoLivre: false,
    temVinculoShopee: false,
    temVinculoLojaIntegrada: false,
    ...over,
  };
}

function converter(
  over: Partial<EntradaConversao> = {},
): Extract<PlanoDeConversao, { tipo: 'converter' }> {
  const plano = planejarConversao(entrada(over));
  if (plano.tipo !== 'converter') throw new Error(`expected a conversion, got ${plano.motivo}`);
  return plano;
}

describe('idDoPaiNovo', () => {
  // ⚠️ Pinned against the literal formula, not against another call of itself:
  // a re-run finds the parent by recomputing this id, so a changed formula would
  // mint a SECOND parent around every produto converted before the change.
  it('is sha256(`<produtoId>|familia-de-um-pai`), byte for byte', () => {
    expect(idDoPaiNovo('prod-1')).toBe(
      createHash('sha256').update('prod-1|familia-de-um-pai').digest('hex'),
    );
  });

  it('never collides with the id publish minted for a sole MEMBER', () => {
    expect(idDoPaiNovo('prod-1')).not.toBe(
      createHash('sha256').update('prod-1|up-sole-member').digest('hex'),
    );
  });

  it('is stable and produto-specific', () => {
    expect(idDoPaiNovo('a')).toBe(idDoPaiNovo('a'));
    expect(idDoPaiNovo('a')).not.toBe(idDoPaiNovo('b'));
  });
});

describe('planejarConversao — what is skipped, and why it must be', () => {
  // ⛔ Each of these would strand a live listing's link on a child that the
  // channel only ever looks for on a ROOT. See `transform.ts`'s header.
  it('skips a produto that carries a Mercado Livre link', () => {
    expect(planejarConversao(entrada({ temVinculoMercadoLivre: true }))).toEqual({
      tipo: 'pular',
      motivo: 'tem-vinculo-mercado-livre',
    });
  });

  it('skips a produto that carries a Shopee link', () => {
    expect(planejarConversao(entrada({ temVinculoShopee: true }))).toEqual({
      tipo: 'pular',
      motivo: 'tem-vinculo-shopee',
    });
  });

  it('skips a produto that carries a Loja Integrada link', () => {
    expect(planejarConversao(entrada({ temVinculoLojaIntegrada: true }))).toEqual({
      tipo: 'pular',
      motivo: 'tem-vinculo-loja-integrada',
    });
  });

  // ⛔ Once it carries a `paiId`, the despacho checkout's `buildScanIndex` strips
  // the `-UN` suffix from its sku as if it were DERIVED, registering `PARAFUSO`
  // for a produto really called `PARAFUSO-UN` — whose new parent is also
  // `PARAFUSO-UN`. A scan of another produto's `PARAFUSO` would check it off.
  it.each(['PARAFUSO-UN', '  PARAFUSO-UN  '])(
    'skips a root whose own sku %j ends in the sole-member suffix',
    (sku) => {
      expect(planejarConversao(entrada({ produto: { ...SIMPLES, sku } }))).toEqual({
        tipo: 'pular',
        motivo: 'sku-com-sufixo-de-membro',
      });
    },
  );

  // Near-misses: the skip must stop exactly where the checkout's strip stops,
  // or it strands produtos that convert safely.
  it.each(['PARAFUSO-UNI', 'PARAFUSOUN', 'parafuso-un', '-UN', 'UN', null])(
    'still converts a root whose sku %j the checkout would not strip',
    (sku) => {
      expect(planejarConversao(entrada({ produto: { ...SIMPLES, sku } })).tipo).toBe('converter');
    },
  );

  it('reports a channel skip before the sku-suffix skip', () => {
    expect(
      planejarConversao(
        entrada({ produto: { ...SIMPLES, sku: 'PARAFUSO-UN' }, temVinculoShopee: true }),
      ),
    ).toEqual({ tipo: 'pular', motivo: 'tem-vinculo-shopee' });
  });

  it('reports the Mercado Livre skip first when several channels link it', () => {
    expect(
      planejarConversao(
        entrada({
          temVinculoMercadoLivre: true,
          temVinculoShopee: true,
          temVinculoLojaIntegrada: true,
        }),
      ),
    ).toEqual({ tipo: 'pular', motivo: 'tem-vinculo-mercado-livre' });
  });

  it('skips a produto that already has a child', () => {
    expect(planejarConversao(entrada({ temFilhos: true }))).toEqual({
      tipo: 'pular',
      motivo: 'ja-tem-filho',
    });
  });

  /**
   * ⚠️ The re-run guard. After a conversion the existing document carries
   * `paiId`, so a second pass meets it as a child and writes nothing.
   */
  it('skips an already-converted produto — it is a child now', () => {
    const convertido = { ...SIMPLES, paiId: idDoPaiNovo(PRODUTO) };
    expect(planejarConversao(entrada({ produto: convertido }))).toEqual({
      tipo: 'pular',
      motivo: 'nao-e-raiz',
    });
  });

  it('reports nao-e-raiz first, whatever else is true', () => {
    expect(
      planejarConversao(
        entrada({
          produto: { ...SIMPLES, paiId: 'outro' },
          temFilhos: true,
          temVinculoMercadoLivre: true,
          temVinculoShopee: true,
        }),
      ),
    ).toEqual({ tipo: 'pular', motivo: 'nao-e-raiz' });
  });
});

describe('planejarConversao — the existing document becomes the child', () => {
  it('mints the parent at idDoPaiNovo of the existing document', () => {
    expect(converter().paiId).toBe(idDoPaiNovo(PRODUTO));
  });

  /**
   * ⚠️ The whole point of the inversion: the existing document keeps its id, its
   * estoque rows, its ledger, its sku and every reference — it gains `paiId` and
   * nothing else. A patch that touched `sku`, media or the kit map would change
   * what channels, pedidos and kits already read.
   */
  it('patches the existing document with paiId and NOTHING else', () => {
    expect(converter().filhoPatch).toEqual({ paiId: idDoPaiNovo(PRODUTO) });
  });

  it('clears a stale filhoUnicoId on the existing document — a child points at no child', () => {
    expect(converter({ produto: { ...SIMPLES, filhoUnicoId: 'fantasma' } }).filhoPatch).toEqual({
      paiId: idDoPaiNovo(PRODUTO),
      filhoUnicoId: null,
    });
  });

  it('plans no stock movement at all', () => {
    const plano = converter() as Record<string, unknown>;
    expect(Object.keys(plano).sort()).toEqual(['filhoPatch', 'paiDoc', 'paiId', 'tipo']);
  });
});

describe('montarPaiDoMembroUnico — the new parent document', () => {
  const pai = montarPaiDoMembroUnico(PRODUTO, SIMPLES);

  it('is a ROOT pointing at the existing document', () => {
    // `paiId: null` EXPLICIT: `/produtos` lists `where paiId == null`, which
    // matches no document lacking the key.
    expect(pai).toHaveProperty('paiId', null);
    expect(pai.filhoUnicoId).toBe(PRODUTO);
  });

  /**
   * ⚠️ Both documents keep the SAME bare sku — the legacy verbatim-mirror shape
   * every reader folds. The member's sku is the channel identity and is never
   * re-derived to `<sku>-UN`.
   */
  it('carries the existing document’s trimmed sku, never a derived -UN', () => {
    expect(pai.sku).toBe('BAN-1');
  });

  /**
   * ⚠️ An EXACT copy, not a re-derivation: P's create fires `onProdutoChanged`'s
   * price propagation, which writes the child only when `samePrecos` differs.
   */
  it('copies precos, custo and the propagation flag exactly', () => {
    expect(pai.precos).toEqual(SIMPLES.precos);
    expect(pai.custo).toBe(4);
    expect(pai.propagatePriceToChildren).toBe(true);
  });

  it('defaults an absent propagation flag to the schema default (true)', () => {
    const semFlag = { ...SIMPLES };
    delete semFlag.propagatePriceToChildren;
    expect(montarPaiDoMembroUnico(PRODUTO, semFlag).propagatePriceToChildren).toBe(true);
    expect(
      montarPaiDoMembroUnico(PRODUTO, { ...SIMPLES, propagatePriceToChildren: false })
        .propagatePriceToChildren,
    ).toBe(false);
  });

  /**
   * The media references are COPIED, never moved: the `arquivos` stay owned by
   * the existing document's storage path, and the orphan sweeps re-verify
   * against that owner only — so the child keeping its references is what
   * protects the bytes.
   */
  it('copies the media references and leaves the originals in place', () => {
    expect(pai.fotos).toEqual(SIMPLES.fotos);
    expect(pai.fotosArquivosIds).toEqual(['a1']);
    expect(pai.fotos).not.toBe(SIMPLES.fotos);
  });

  it('copies the per-conta anchor so root-enumerated sweeps still find the family', () => {
    expect(pai.integracoesComProduto).toEqual(['documents/integracao/amazon-1']);
    expect(
      montarPaiDoMembroUnico(PRODUTO, { ...SIMPLES, integracoesComProduto: undefined })
        .integracoesComProduto,
    ).toEqual([]);
  });

  it('copies the catalogue fields an operator sees on the edited produto', () => {
    expect(pai).toMatchObject({
      nome: 'Bandeja',
      codFornecedor: 'F-9',
      ofereceFreteGratis: true,
      permiteVendaSemEstoque: false,
      crossdocking: 3,
      pesoLiquidoKg: 1.5,
      pesoBrutoKg: 1.7,
      alturaCm: 10,
      larguraCm: 20,
      profundidadeCm: 30,
      categoriaProdutoOuterRef: 'documents/categoriaProduto/c1',
    });
  });

  it('starts with no variation taxonomy', () => {
    expect(pai).toMatchObject({ grupoDeVariacoesUid: null, variacoesUid: null, ordem: null });
  });

  it('copies a kit’s composition verbatim — phase 2 folds both maps the same way', () => {
    const kit = {
      ...SIMPLES,
      ehKit: true,
      componentesKit: { compA: { quantidade: 2 } },
      componentesKitKeys: ['compA'],
    };
    const paiKit = montarPaiDoMembroUnico(PRODUTO, kit);
    expect(paiKit.ehKit).toBe(true);
    expect(paiKit.componentesKit).toEqual({ compA: { quantidade: 2 } });
    expect(paiKit.componentesKitKeys).toEqual(['compA']);
  });
});

/**
 * The mirror must start IN SYNC. `onProdutoChanged.sincronizarMembroUnico` moves
 * a field to the member only while the member still holds what the parent's
 * mirror said before the edit — so a parent whose mirror disagreed with the
 * member from birth would freeze every field it disagreed on, for good.
 */
describe('montarPaiDoMembroUnico — the mirror starts in sync', () => {
  const pai = montarPaiDoMembroUnico(PRODUTO, SIMPLES);
  const filho = { ...SIMPLES, paiId: idDoPaiNovo(PRODUTO) };

  it('matches the member’s stored projection on every mirrored field but sku', () => {
    const espelho = espelhoDoMembroUnico(pai as ParentParaMembroUnico);
    const armazenado = espelhoArmazenadoDoMembro(filho as ParentParaMembroUnico);
    const { sku: skuEspelho, ...restoEspelho } = espelho;
    const { sku: skuArmazenado, ...restoArmazenado } = armazenado;
    expect(restoEspelho).toEqual(restoArmazenado);
    // The stated cost: the mirror derives `<sku>-UN`, the member keeps the bare code.
    expect(skuEspelho).toBe('BAN-1-UN');
    expect(skuArmazenado).toBe('BAN-1');
  });

  it('propagates the first nome edit on the parent to the member', () => {
    const depois = { ...pai, nome: 'Bandeja grande' };
    expect(
      planejarSincronizacaoDoMembroUnico(
        pai as ParentParaMembroUnico,
        depois as ParentParaMembroUnico,
        filho as ParentParaMembroUnico,
      ),
    ).toEqual({ nome: 'Bandeja grande' });
  });

  it('propagates a dimension edit too', () => {
    const depois = { ...pai, pesoBrutoKg: 2 };
    expect(
      planejarSincronizacaoDoMembroUnico(
        pai as ParentParaMembroUnico,
        depois as ParentParaMembroUnico,
        filho as ParentParaMembroUnico,
      ),
    ).toEqual({ pesoBrutoKg: 2 });
  });

  it('does NOT propagate a parent sku edit — the member’s sku is the channel identity', () => {
    const depois = { ...pai, sku: 'BAN-2' };
    expect(
      planejarSincronizacaoDoMembroUnico(
        pai as ParentParaMembroUnico,
        depois as ParentParaMembroUnico,
        filho as ParentParaMembroUnico,
      ),
    ).toBeNull();
  });
});

/**
 * `planejarPonteiro` — the arm that stops a family which ALREADY exists from
 * surviving its own migration.
 *
 * Nothing else backfills `filhoUnicoId`: its four writers (ML publish, the ML
 * importer, `VariationManager`, produto creation) all fire on a WRITE, and
 * `apps/functions` only reads it. So a family publish created before #1398 keeps
 * a null pointer for ever, `unidadeVendavel` resolves it to the PARENT whose
 * available stock publish already moved to the child, and every kit naming it
 * reads 0 — #1398's opening symptom.
 */
describe('planejarPonteiro', () => {
  const planejar = (
    filhos: string[],
    armazenado: string | null = null,
    residuo: { nomeadoPorKit: boolean; disponivelNoPai: number | null } = {
      nomeadoPorKit: false,
      disponivelNoPai: null,
    },
  ) =>
    planejarPonteiro({
      produtoId: PRODUTO,
      filhoUnicoIdArmazenado: armazenado,
      filhos: filhos.map((id) => ({ id })),
      ...residuo,
    });

  it('stamps the pointer on a family of one that has none', () => {
    expect(planejar(['unico'])).toEqual({
      tipo: 'estampar',
      filhoUnicoId: 'unico',
      substituiu: null,
    });
  });

  // A stored pointer that disagrees with the LIVE child set is drift, and the
  // live set wins — `derivarFilhoUnico` is the only producer of this value.
  it('replaces a pointer that disagrees with the live child set, and says so', () => {
    expect(planejar(['unico'], 'fantasma')).toEqual({
      tipo: 'estampar',
      filhoUnicoId: 'unico',
      substituiu: 'fantasma',
    });
  });

  // ⚠️ The re-run case, and the one that must not cost a write: this runs over
  // every family in the corpus and most of them are already correct.
  it('writes nothing when the pointer already matches', () => {
    expect(planejar(['unico'], 'unico')).toEqual({ tipo: 'nada', motivo: 'ja-correto' });
  });

  // ⚠️ The near-miss that bounds the whole arm. A family of MANY has no single
  // sellable unit, and stamping one anyway would send every stock reader to an
  // arbitrary variation — the exact drift the pointer exists to prevent.
  it('refuses a family of many, whatever is stored', () => {
    expect(planejar(['a', 'b'])).toEqual({ tipo: 'nada', motivo: 'muitos-filhos' });
    expect(planejar(['a', 'b'], 'a')).toEqual({ tipo: 'nada', motivo: 'muitos-filhos' });
  });

  it('refuses when the fresh re-read found no child after all', () => {
    expect(planejar([])).toEqual({ tipo: 'nada', motivo: 'sem-filhos' });
  });

  /**
   * ⛔ A produto whose only child names IT as its own parent. `derivarFilhoUnico`
   * cannot catch this — it takes a child set and has no parent to compare against
   * — and a pointer to self makes every stock read resolve in a circle.
   */
  it('refuses a produto whose only child is itself', () => {
    expect(planejar([PRODUTO])).toEqual({ tipo: 'nada', motivo: 'filho-e-o-proprio-pai' });
  });
});

/**
 * ⛔ The residue decision, taken BEFORE the stamp (#28 of the scan audit).
 *
 * A pointer move fires `onProdutoChanged.reapontarKitsQueReferenciam`, which
 * repoints every kit naming the parent at the child with no stock check. On a
 * family whose parent still holds AVAILABLE units, that breaks a working kit —
 * and phase 2's guard runs too late to stop it. So the planner refuses the stamp
 * itself, and a dry run reports what `--apply` will actually do.
 */
describe('planejarPonteiro — a kit-named family whose parent still holds units', () => {
  const planejar = (
    over: {
      filhos?: string[];
      armazenado?: string | null;
      nomeadoPorKit?: boolean;
      disponivelNoPai?: number | null;
    } = {},
  ) =>
    planejarPonteiro({
      produtoId: PRODUTO,
      filhoUnicoIdArmazenado: over.armazenado ?? null,
      filhos: (over.filhos ?? ['unico']).map((id) => ({ id })),
      nomeadoPorKit: over.nomeadoPorKit ?? true,
      disponivelNoPai: over.disponivelNoPai === undefined ? 5 : over.disponivelNoPai,
    });

  it('stamps nothing on exactly-one-child + named by a kit + available units', () => {
    expect(planejar()).toEqual({ tipo: 'nada', motivo: 'residuo-disponivel-no-pai' });
  });

  // ...and it refuses a WRONG stored pointer too: replacing it is a pointer move,
  // and a move is what fires the trigger.
  it('refuses to replace a drifted pointer on the same family', () => {
    expect(planejar({ armazenado: 'fantasma' })).toEqual({
      tipo: 'nada',
      motivo: 'residuo-disponivel-no-pai',
    });
  });

  // The near-misses that bound it, one input at a time.
  it('stamps the same family once the parent holds no available units', () => {
    expect(planejar({ disponivelNoPai: 0 })).toEqual({
      tipo: 'estampar',
      filhoUnicoId: 'unico',
      substituiu: null,
    });
  });

  it('stamps a family with a residue that NO kit names — the trigger has nothing to repoint', () => {
    expect(planejar({ nomeadoPorKit: false })).toEqual({
      tipo: 'estampar',
      filhoUnicoId: 'unico',
      substituiu: null,
    });
  });

  /**
   * ⚠️ AVAILABLE, not "any stock". A parent holding only a RESERVED remainder
   * has `moveriaTotal` 0 — the census's own arithmetic, so this pins the planner
   * to the quantity rather than to a raw `quantidade`.
   */
  it('stamps when the parent holds only RESERVED units', () => {
    const soReservado = resumirEstoques(PRODUTO, [
      linha({ quantidade: 3, quantidadeReservada: 3 }),
    ]);
    expect(soReservado.moveriaTotal).toBe(0);
    expect(planejar({ disponivelNoPai: soReservado.moveriaTotal })).toMatchObject({
      tipo: 'estampar',
    });
  });

  it('asks for the estoque read rather than guessing when it has not been read', () => {
    expect(planejar({ disponivelNoPai: null })).toEqual({ tipo: 'provar-residuo' });
  });

  // ⚠️ The read is paid only when a stamp is really due. `ja-correto` moves no
  // pointer and fires nothing — and it is the common case on a re-run.
  it('leaves an already-correct family alone without asking for a read', () => {
    expect(planejar({ armazenado: 'unico', disponivelNoPai: null })).toEqual({
      tipo: 'nada',
      motivo: 'ja-correto',
    });
    expect(planejar({ armazenado: 'unico', disponivelNoPai: 9 })).toEqual({
      tipo: 'nada',
      motivo: 'ja-correto',
    });
  });

  it('never asks for a read on a family of many or a childless one', () => {
    expect(planejar({ filhos: ['a', 'b'], disponivelNoPai: null })).toEqual({
      tipo: 'nada',
      motivo: 'muitos-filhos',
    });
    expect(planejar({ filhos: [], disponivelNoPai: null })).toEqual({
      tipo: 'nada',
      motivo: 'sem-filhos',
    });
  });
});
