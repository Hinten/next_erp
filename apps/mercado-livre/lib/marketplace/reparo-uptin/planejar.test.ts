import { describe, expect, it } from 'vitest';
import {
  idLocalMercadoLivre,
  UPTIN_DESTINATION_TAG,
  UPTIN_PENDING_TAG,
  UPTIN_SOURCE_TAG,
  type MlItem,
} from '@delfrance/integrations-mercado-livre';
import { toOuterRef } from '@delfrance/schemas';

import { idDocFamiliaUptin } from '../importacao/uptinVinculos';
import {
  assinaturaDoPlano,
  caminhoDoRecibo,
  MAX_OPS_POR_UNIDADE,
  planejarReparoUptin,
  type EntradaDoPlano,
} from './planejar';
import type { DocLido, EvidenciaLocal, EvidenciaProvedor, Raw } from './tipos';

const CONTA = 'conta';
const S = 'MLB100';
const FONTE = 'produtos/base/produtoMercadoLivre/old';
const FAMILY = '9000';
const FAM_EXISTENTE = 'produtos/base/produtoMercadoLivre/fam';
const FAM_NOVA = `produtos/base/produtoMercadoLivre/${idDocFamiliaUptin(FAMILY)}`;
const OLD_LEFT = 'produtos/left/variacaoMercadoLivre/old-left';
const OLD_RIGHT = 'produtos/right/variacaoMercadoLivre/old-right';
const NOW = 1_800_000_000_000;

function doc(path: string, data: Raw): DocLido {
  return { path, data };
}

function destino(id: string, extra: Partial<MlItem> = {}): MlItem {
  return {
    id,
    seller_id: 42,
    family_id: FAMILY,
    family_name: 'Família',
    user_product_id: `UP-${id}`,
    status: 'active',
    category_id: 'MLB1000',
    tags: [UPTIN_DESTINATION_TAG],
    ...extra,
  };
}

/** Provider evidence of a completed migration: 111 → MLB201, 222 → MLB202. */
function provedorOk(overrides: Partial<Extract<EvidenciaProvedor, { ok: true }>> = {}) {
  const provedor: Extract<EvidenciaProvedor, { ok: true }> = {
    ok: true,
    fonte: {
      id: S,
      seller_id: 42,
      status: 'closed',
      tags: [UPTIN_SOURCE_TAG],
      variations: [{ id: 111 }, { id: 222 }],
    },
    relatorio: {
      item_id: S,
      activation_completed: '2026-10-01T12:00:00Z',
      new_items: [
        { variation_id: 111, new_item_id: 'MLB201' },
        { variation_id: 222, new_item_id: 'MLB202' },
      ],
    },
    destinos: new Map([
      ['MLB201', destino('MLB201', { status: 'paused' })],
      ['MLB202', destino('MLB202')],
    ]),
    moderacoes: new Map([
      ['MLB201', []],
      ['MLB202', []],
    ]),
    ...overrides,
  };
  return provedor;
}

/** The legacy app's first run threw before linking anything: zombies + no members. */
function localSemMembros(): EvidenciaLocal {
  return {
    fonte: doc(FONTE, {
      id: S,
      contaOuterRef: 'integracao/conta',
      estado: 'am',
      descricao: 'Texto do operador',
    }),
    outrasFontes: [],
    variacoesDeOrigem: [
      doc(OLD_LEFT, { id: 111, sku: 'sku-left', produtoMercadoLivreOuterRef: FONTE }),
      doc(OLD_RIGHT, { id: 222, sku: 'sku-right', produtoMercadoLivreOuterRef: toOuterRef(FONTE) }),
    ],
    membrosPorItem: new Map(),
    familiasPorId: new Map([[FAMILY, []]]),
    variacoesPorProduto: new Map([
      ['left', [doc(OLD_LEFT, { id: 111, produtoMercadoLivreOuterRef: FONTE })]],
      ['right', [doc(OLD_RIGHT, { id: 222, produtoMercadoLivreOuterRef: FONTE })]],
    ]),
    linksDoProdutoFonte: [doc(FONTE, { id: S })],
    produtos: new Map([
      ['base', { existe: true, paiId: null, idsLegados: 1 }],
      ['left', { existe: true, paiId: 'base', idsLegados: 1 }],
      ['right', { existe: true, paiId: 'base', idsLegados: 1 }],
    ]),
    recibo: null,
  };
}

function membro(produtoId: string, itemId: string, familia = FAM_EXISTENTE): DocLido {
  return doc(`produtos/${produtoId}/variacaoMercadoLivre/m-${itemId}`, {
    itemId,
    contaOuterRef: toOuterRef('integracao/conta'),
    produtoMercadoLivreOuterRef: toOuterRef(familia),
    status: 'active',
  });
}

/**
 * The legacy app's RETRY left this: every member linked under the family link,
 * the source parent link and its old variation links surviving beside them.
 */
function localZumbi(): EvidenciaLocal {
  const local = localSemMembros();
  const familia = doc(FAM_EXISTENTE, {
    id: FAMILY,
    isUserProductModel: true,
    contaOuterRef: toOuterRef('integracao/conta'),
    estado: 'p',
  });
  local.familiasPorId = new Map([[FAMILY, [familia]]]);
  local.membrosPorItem = new Map([
    ['MLB201', [membro('left', 'MLB201')]],
    ['MLB202', [membro('right', 'MLB202')]],
  ]);
  local.variacoesPorProduto = new Map([
    ['left', [...local.variacoesPorProduto.get('left')!, membro('left', 'MLB201')]],
    ['right', [...local.variacoesPorProduto.get('right')!, membro('right', 'MLB202')]],
  ]);
  local.linksDoProdutoFonte = [...local.linksDoProdutoFonte, familia];
  return local;
}

function entrada(
  local: EvidenciaLocal,
  provedor: EvidenciaProvedor = provedorOk(),
): EntradaDoPlano {
  return {
    unidade: { integracaoId: CONTA, sellerUserId: 42, itemId: S, fontePath: FONTE },
    local,
    provedor,
    contaCompartilhaVendedor: false,
    now: NOW,
  };
}

const plan = (local: EvidenciaLocal, provedor?: EvidenciaProvedor) =>
  planejarReparoUptin(entrada(local, provedor));

const resumo = (p: ReturnType<typeof plan>) =>
  p.ops.map((op) => `${op.op}${op.op === 'criar' ? `:${op.colecao}` : ''} ${op.path}`);

describe('planejarReparoUptin — the repairs', () => {
  it('prunes the zombie source when every replacement is already linked', () => {
    const p = plan(localZumbi());
    expect(p.resultado).toBe('reparar');
    expect(resumo(p)).toEqual([
      `excluir ${OLD_LEFT}`,
      `excluir ${OLD_RIGHT}`,
      `excluir ${FONTE}`,
      `criar:recibo ${caminhoDoRecibo(CONTA, S)}`,
    ]);
    expect(p.membros.map((m) => m.cobertura)).toEqual(['membro-existente', 'membro-existente']);
    expect(p.familias).toEqual([{ produtoId: 'base', linkDocId: 'fam', familyId: FAMILY }]);
    expect(p.ancora).toBe('base');
  });

  it('links never-linked replacements on the exact children, then prunes', () => {
    const p = plan(localSemMembros());
    expect(p.resultado).toBe('reparar');
    const memberLeft = `produtos/left/variacaoMercadoLivre/${idLocalMercadoLivre(idDocFamiliaUptin(FAMILY), 'MLB201')}`;
    expect(resumo(p)).toEqual([
      `criar:familia ${FAM_NOVA}`,
      `criar:membro ${memberLeft}`,
      `criar:membro produtos/right/variacaoMercadoLivre/${idLocalMercadoLivre(idDocFamiliaUptin(FAMILY), 'MLB202')}`,
      `excluir ${OLD_LEFT}`,
      `excluir ${OLD_RIGHT}`,
      `excluir ${FONTE}`,
      `criar:recibo ${caminhoDoRecibo(CONTA, S)}`,
    ]);
    const familia = p.ops[0]!;
    expect(familia.op === 'criar' && familia.data).toMatchObject({
      id: FAMILY,
      isUserProductModel: true,
      descricao: 'Texto do operador',
      status: 'active',
      ultimaModificacao: NOW,
    });
    expect(familia.op === 'criar' && familia.data).not.toHaveProperty('uptinSomenteMembros');
    const left = p.ops[1]!;
    expect(left.op === 'criar' && left.data).toMatchObject({
      itemId: 'MLB201',
      id: null,
      sku: 'sku-left',
      status: 'paused',
      produtoMercadoLivreOuterRef: toOuterRef(FAM_NOVA),
    });
    const recibo = p.ops.at(-1)!;
    expect(recibo.op === 'criar' && recibo.data).toMatchObject({
      produtoId: 'base',
      linkDocId: 'old',
      completed: true,
      sellerUserId: 42,
    });
  });

  it('finishes a PARTIAL migration: links the missing member under the existing family', () => {
    const local = localZumbi();
    local.membrosPorItem.delete('MLB202');
    local.variacoesPorProduto.set('right', [doc(OLD_RIGHT, { id: 222 })]);
    const p = plan(local);
    expect(p.resultado).toBe('reparar');
    expect(resumo(p)[0]).toBe(
      `criar:membro produtos/right/variacaoMercadoLivre/${idLocalMercadoLivre('fam', 'MLB202')}`,
    );
    expect(p.membros.map((m) => m.cobertura)).toEqual(['membro-existente', 'criar']);
    // Provider data never lands on the existing family link.
    expect(p.ops.some((op) => op.path === FAM_EXISTENTE)).toBe(false);
  });

  it('keeps provider families apart and flags every family link of a split', () => {
    const local = localZumbi();
    local.membrosPorItem.delete('MLB202');
    local.variacoesPorProduto.set('right', [doc(OLD_RIGHT, { id: 222 })]);
    local.familiasPorId.set('9001', []);
    const provedor = provedorOk();
    provedor.destinos.set('MLB202', destino('MLB202', { family_id: '9001' }));
    const p = plan(local, provedor);
    expect(p.resultado).toBe('reparar');
    expect(p.ops[0]).toEqual({
      op: 'atualizar',
      path: FAM_EXISTENTE,
      campos: { uptinSomenteMembros: true },
    });
    const nova = p.ops.find((op) => op.op === 'criar' && op.colecao === 'familia');
    expect(nova?.op === 'criar' && nova.data).toMatchObject({
      id: '9001',
      uptinSomenteMembros: true,
    });
    expect(p.familias.map((f) => f.familyId)).toEqual([FAMILY, '9001']);
  });

  it('normalises a third stored form of the conta on the surviving family link', () => {
    const local = localZumbi();
    local.familiasPorId.get(FAMILY)![0]!.data.contaOuterRef = '/integracao/conta';
    const p = plan(local);
    expect(p.ops[0]).toEqual({
      op: 'atualizar',
      path: FAM_EXISTENTE,
      campos: { contaOuterRef: toOuterRef('integracao/conta') },
    });
  });

  it('accepts a member link as the proof when the old link is already gone (the legacy retry)', () => {
    const local = localZumbi();
    local.variacoesDeOrigem = local.variacoesDeOrigem.filter((l) => l.path !== OLD_RIGHT);
    const p = plan(local);
    expect(p.resultado).toBe('reparar');
    expect(resumo(p)).toEqual([
      `excluir ${OLD_LEFT}`,
      `excluir ${FONTE}`,
      `criar:recibo ${caminhoDoRecibo(CONTA, S)}`,
    ]);
  });

  it('deletes an old variation the closed source no longer lists (a phantom)', () => {
    const local = localZumbi();
    local.variacoesDeOrigem.push(doc('produtos/ghost/variacaoMercadoLivre/g', { id: 333 }));
    local.produtos.set('ghost', { existe: true, paiId: 'base', idsLegados: 0 });
    const p = plan(local);
    expect(p.resultado).toBe('reparar');
    expect(resumo(p)).toContain('excluir produtos/ghost/variacaoMercadoLivre/g');
  });
});

describe('planejarReparoUptin — manual review (ambiguo), never a guess', () => {
  it.each<
    [
      string,
      (local: EvidenciaLocal, provedor: Extract<EvidenciaProvedor, { ok: true }>) => void,
      string,
    ]
  >([
    [
      'a replacement whose old link is gone and that no member link covers (decision 4)',
      (local) => {
        local.variacoesDeOrigem = local.variacoesDeOrigem.filter((l) => l.path !== OLD_RIGHT);
        local.membrosPorItem.delete('MLB202');
      },
      'variacao-sem-vinculo',
    ],
    [
      'a second source link on the conta',
      (local) => {
        local.outrasFontes = ['produtos/other/produtoMercadoLivre/dup'];
      },
      'origem-duplicada',
    ],
    [
      'two member links for one replacement',
      (local) => {
        local.membrosPorItem.set('MLB201', [membro('left', 'MLB201'), membro('x', 'MLB201')]);
      },
      'membro-duplicado',
    ],
    [
      'two old links for one variation',
      (local) => {
        local.variacoesDeOrigem.push(doc('produtos/x/variacaoMercadoLivre/dup', { id: 111 }));
      },
      'variacao-com-varios-vinculos',
    ],
    [
      'a member linked on a different child than the old variation',
      (local) => {
        local.membrosPorItem.set('MLB201', [membro('right', 'MLB201')]);
      },
      'membro-em-outro-filho',
    ],
    [
      'a member of another conta',
      (local) => {
        local.membrosPorItem.get('MLB201')![0]!.data.contaOuterRef = 'integracao/outra';
      },
      'membro-de-outra-conta',
    ],
    [
      'an old variation link of another conta',
      (local) => {
        local.variacoesDeOrigem[0]!.data.contaOuterRef = 'integracao/outra';
      },
      'variacao-de-outra-conta',
    ],
    [
      'a User-Products member pointing at the source',
      (local) => {
        local.variacoesDeOrigem[0]!.data.itemId = 'MLB999';
      },
      'membro-aponta-para-origem',
    ],
    [
      'a member under another family link',
      (local) => {
        local.membrosPorItem.set('MLB201', [
          membro('left', 'MLB201', 'produtos/base/produtoMercadoLivre/outra'),
        ]);
      },
      'membro-em-outra-familia',
    ],
    [
      'a child already holding another member of the family',
      (local) => {
        local.variacoesPorProduto.get('left')!.push(membro('left', 'MLB777'));
      },
      'filho-com-outro-membro',
    ],
    [
      'the family bound under another produto (the global-fallback shape)',
      (local) => {
        local.familiasPorId.set(FAMILY, [
          doc('produtos/dup/produtoMercadoLivre/fam', { id: FAMILY, isUserProductModel: true }),
        ]);
      },
      'familia-em-outro-produto',
    ],
    [
      'two family links of the conta',
      (local) => {
        local.familiasPorId
          .get(FAMILY)!
          .push(doc('produtos/base/produtoMercadoLivre/f2', { id: FAMILY }));
      },
      'familia-duplicada',
    ],
    [
      'a family link that is not User Products',
      (local) => {
        local.familiasPorId.get(FAMILY)![0]!.data.isUserProductModel = false;
      },
      'familia-nao-up',
    ],
    [
      'a child that moved to another parent',
      (local) => {
        local.produtos.set('right', { existe: true, paiId: 'elsewhere', idsLegados: 0 });
      },
      'filho-fora-da-familia',
    ],
    [
      'two variations on one child',
      (local) => {
        local.membrosPorItem.set('MLB202', [membro('left', 'MLB202')]);
        local.variacoesDeOrigem = local.variacoesDeOrigem.filter((l) => l.path !== OLD_RIGHT);
      },
      'variacoes-no-mesmo-produto',
    ],
    [
      'an old variation link sitting on the source produto itself',
      (local) => {
        local.variacoesDeOrigem.push(doc('produtos/base/variacaoMercadoLivre/raiz', { id: 444 }));
      },
      'variacao-na-raiz',
    ],
    [
      'an old variation the closed source still lists but ML did not migrate',
      (local, provedor) => {
        local.variacoesDeOrigem.push(doc('produtos/x/variacaoMercadoLivre/n', { id: 333 }));
        provedor.fonte = { ...provedor.fonte, variations: [{ id: 111 }, { id: 222 }, { id: 333 }] };
      },
      'variacao-nao-migrada',
    ],
    [
      'an unreported old variation when the source lists none',
      (local, provedor) => {
        local.variacoesDeOrigem.push(doc('produtos/x/variacaoMercadoLivre/n', { id: 333 }));
        provedor.fonte = { ...provedor.fonte, variations: [] };
      },
      'variacoes-da-origem-desconhecidas',
    ],
    [
      'the source link sitting on a variation child',
      (local) => {
        local.produtos.set('base', { existe: true, paiId: 'avo', idsLegados: 0 });
      },
      'fonte-em-variacao',
    ],
    [
      'a completed receipt next to a surviving source',
      (local) => {
        local.recibo = { completed: true, attempt: '', claimedAt: 1 };
      },
      'recibo-concluido-com-origem',
    ],
  ])('%s', (_name, mutate, motivo) => {
    const local = localZumbi();
    const provedor = provedorOk();
    mutate(local, provedor);
    const p = plan(local, provedor);
    expect(p).toMatchObject({ resultado: 'ambiguo', motivo, ops: [], assinatura: null });
  });

  it('a creation conflict at the family or member doc id', () => {
    const local = localSemMembros();
    local.linksDoProdutoFonte.push(doc(FAM_NOVA, { id: 'outra-coisa' }));
    expect(plan(local).motivo).toBe('conflito-familia');
    const local2 = localSemMembros();
    const memberLeft = `produtos/left/variacaoMercadoLivre/${idLocalMercadoLivre(idDocFamiliaUptin(FAMILY), 'MLB201')}`;
    local2.variacoesPorProduto.get('left')!.push(doc(memberLeft, { sku: 'x' }));
    expect(plan(local2).motivo).toBe('conflito-membro');
  });

  it('proposes the re-home of a family bound elsewhere instead of doing it', () => {
    const local = localZumbi();
    local.familiasPorId.set(FAMILY, [
      doc('produtos/dup/produtoMercadoLivre/fam', { id: FAMILY, isUserProductModel: true }),
    ]);
    expect(plan(local).detalhe).toMatchObject({
      de: 'produtos/dup/produtoMercadoLivre/fam',
      para: FAM_NOVA,
    });
  });
});

describe('planejarReparoUptin — not ready (nao-resolvido): uncertain answers are never evidence', () => {
  it.each<[string, (local: EvidenciaLocal) => EvidenciaProvedor, string]>([
    [
      'a failed ML read',
      () => ({ ok: false, detalhe: 'MercadoLivreHttpError 503' }),
      'leitura-do-provedor',
    ],
    ['a missing migration report', () => provedorOk({ relatorio: null }), 'relatorio-ausente'],
    [
      'an activation ML has not confirmed',
      () => {
        const p = provedorOk();
        return { ...p, relatorio: { ...p.relatorio!, activation_completed: null } };
      },
      'ativacao-pendente',
    ],
    [
      'a report about another item',
      () => {
        const p = provedorOk();
        return { ...p, relatorio: { ...p.relatorio!, item_id: 'MLB9' } };
      },
      'relatorio-de-outro-anuncio',
    ],
    [
      'a destination ML did not return',
      () => {
        const p = provedorOk();
        p.destinos.delete('MLB202');
        return p;
      },
      'destino-ilegivel',
    ],
    [
      'a destination still pending',
      () => {
        const p = provedorOk();
        p.destinos.set(
          'MLB202',
          destino('MLB202', { tags: [UPTIN_DESTINATION_TAG, UPTIN_PENDING_TAG] }),
        );
        return p;
      },
      'destino-nao-confirmado',
    ],
    [
      'a source that is still open with a migration tag',
      () => {
        const p = provedorOk();
        return { ...p, fonte: { ...p.fonte, status: 'active', tags: [UPTIN_PENDING_TAG] } };
      },
      'migracao-em-andamento',
    ],
    [
      'a paused source with no migration at all',
      () => {
        const p = provedorOk();
        return { ...p, fonte: { ...p.fonte, status: 'paused', tags: [] } };
      },
      'fonte-nao-encerrada',
    ],
    [
      'a source of another seller',
      () => {
        const p = provedorOk();
        return { ...p, fonte: { ...p.fonte, seller_id: 7 } };
      },
      'vendedor-diferente',
    ],
    [
      'a malformed replacement list',
      () => {
        const p = provedorOk();
        return {
          ...p,
          relatorio: { ...p.relatorio!, new_items: [{ variation_id: 1, new_item_id: 'X' }] },
        };
      },
      'substituicoes-invalidas',
    ],
  ])('%s', (_name, provedor, motivo) => {
    const local = localZumbi();
    expect(plan(local, provedor(local))).toMatchObject({
      resultado: 'nao-resolvido',
      motivo,
      ops: [],
    });
  });

  it('leaves an open claim of the live takeover to the takeover', () => {
    const local = localZumbi();
    local.recibo = { completed: false, attempt: 'a', claimedAt: 1 };
    expect(plan(local).motivo).toBe('migracao-do-app-em-andamento');
  });

  it('refuses a conta that shares its ML seller with another conta', () => {
    expect(
      planejarReparoUptin({ ...entrada(localZumbi()), contaCompartilhaVendedor: true }).motivo,
    ).toBe('conta-compartilha-vendedor');
  });

  it('reports a closed listing that never migrated, and writes nothing', () => {
    const p = provedorOk();
    const fonte = { ...p.fonte, tags: [] };
    expect(plan(localZumbi(), { ...p, fonte })).toMatchObject({
      resultado: 'encerrado-sem-uptin',
      ops: [],
    });
  });

  it('a source link already gone or changed is not this unit any more', () => {
    const gone = localZumbi();
    gone.fonte = null;
    expect(plan(gone)).toMatchObject({ resultado: 'inalterado', motivo: 'fonte-ausente' });
    const changed = localZumbi();
    changed.fonte!.data.isUserProductModel = true;
    expect(plan(changed)).toMatchObject({ resultado: 'inalterado', motivo: 'fonte-mudou' });
  });

  it('never splits a unit above one commit', () => {
    const local = localSemMembros();
    const provedor = provedorOk();
    const novos: Array<{ variation_id: number; new_item_id: string }> = [];
    for (let i = 0; i < MAX_OPS_POR_UNIDADE / 2; i += 1) {
      const variacao = 1000 + i;
      const filho = `f${String(i)}`;
      const itemId = `MLB${String(5000 + i)}`;
      novos.push({ variation_id: variacao, new_item_id: itemId });
      local.variacoesDeOrigem.push(
        doc(`produtos/${filho}/variacaoMercadoLivre/o${String(i)}`, { id: variacao }),
      );
      local.produtos.set(filho, { existe: true, paiId: 'base', idsLegados: 0 });
      provedor.destinos.set(itemId, destino(itemId));
    }
    provedor.relatorio = {
      ...provedor.relatorio!,
      new_items: [...provedor.relatorio!.new_items, ...novos],
    };
    provedor.fonte = {
      ...provedor.fonte,
      variations: [{ id: 111 }, { id: 222 }, ...novos.map((n) => ({ id: n.variation_id }))],
    };
    expect(plan(local, provedor)).toMatchObject({ resultado: 'excede-lote', ops: [] });
  });
});

describe('assinaturaDoPlano — the apply guard', () => {
  it('ignores the values the live system moves on its own', () => {
    const local = localSemMembros();
    const base = plan(local);
    const provedor = provedorOk();
    provedor.destinos.set('MLB201', destino('MLB201', { status: 'active' }));
    provedor.moderacoes.set('MLB202', [{ nome: 'X' }]);
    const moved = planejarReparoUptin({
      ...entrada(localSemMembros(), provedor),
      now: NOW + 60_000,
    });
    expect(moved.assinatura).toBe(base.assinatura);
  });

  it('changes when a concurrent ERP write changes what would be created or deleted', () => {
    const base = plan(localZumbi()).assinatura;
    // An operator deleted a member link between census and apply: the repair
    // would now CREATE it — a different plan, so the reviewed one is not applied.
    const local = localZumbi();
    local.membrosPorItem.delete('MLB202');
    local.variacoesPorProduto.set('right', [doc(OLD_RIGHT, { id: 222 })]);
    expect(plan(local).assinatura).not.toBe(base);
    // A sibling old variation appeared: one more delete.
    const local2 = localZumbi();
    local2.variacoesDeOrigem.push(doc('produtos/ghost/variacaoMercadoLivre/g', { id: 333 }));
    local2.produtos.set('ghost', { existe: true, paiId: 'base', idsLegados: 0 });
    expect(plan(local2).assinatura).not.toBe(base);
  });

  it('is order-independent and distinguishes near-miss paths', () => {
    const a = { op: 'excluir' as const, path: 'produtos/a/x/1' };
    const b = { op: 'excluir' as const, path: 'produtos/a/x/10' };
    expect(assinaturaDoPlano([a, b])).toBe(assinaturaDoPlano([b, a]));
    expect(assinaturaDoPlano([a])).not.toBe(assinaturaDoPlano([b]));
    expect(
      assinaturaDoPlano([{ op: 'atualizar', path: 'p/a', campos: { uptinSomenteMembros: true } }]),
    ).not.toBe(
      assinaturaDoPlano([{ op: 'atualizar', path: 'p/a', campos: { contaOuterRef: 'x' } }]),
    );
  });
});
