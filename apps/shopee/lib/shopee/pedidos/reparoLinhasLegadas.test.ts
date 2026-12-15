import { describe, expect, it } from 'vitest';

import { idIncidenteLinhaSemProduto } from './incidentesProduto';
import { makeItemEnsureUniqueId } from './orderIds';
import {
  ArgumentoReparoInvalidoError,
  DESDE_PADRAO_REPARO,
  lerArgumentosReparo,
  planejarReparoLinhasLegadas,
} from './reparoLinhasLegadas';

const ORDER_SN = '261210GA8ANCCQ';

type Linha = Record<string, unknown>;

/** A line as the Flutter importer stored it. */
function legada(ordem: number, patch: Linha = {}): Linha {
  return {
    produtoUid: `prod-${ordem}`,
    ordem,
    ensureUniqueId: null,
    mktplaceId: `9000${ordem}`,
    quantidade: 1,
    precoDeVenda: 50,
    descontoUnitario: 0,
    nomeDeVenda: 'nome legado',
    sku: 'SKU-LEGADO',
    custo: 7,
    timestamp: 1_765_000_000_000,
    imposto: { origem: '0' },
    ...patch,
  };
}

/** The COPY the post-cutover importer appended at the same `ordem`. */
function copia(ordem: number, patch: Linha = {}): Linha {
  const mktplaceId = String(patch.mktplaceId ?? `12984${ordem}`);
  return {
    produtoUid: `prod-${ordem}`,
    ordem,
    ensureUniqueId: makeItemEnsureUniqueId(ORDER_SN, mktplaceId, ordem),
    mktplaceId,
    quantidade: 1,
    precoDeVenda: 45,
    descontoUnitario: 2,
    nomeDeVenda: 'nome Shopee',
    sku: 'SKU-SHOPEE',
    custo: null,
    timestamp: 1_789_000_000_000_000,
    imposto: null,
    ...patch,
  };
}

describe('planejarReparoLinhasLegadas — o que é reparado', () => {
  it('⚠️ um par: mantém a legada E o dinheiro dela, com a identidade e os campos não monetários da cópia', () => {
    const plano = planejarReparoLinhasLegadas(ORDER_SN, {
      itens: { 'prod-0': [legada(0), copia(0)] },
      itensIds: ['prod-0'],
    });

    expect(plano.acao).toBe('reparar');
    if (plano.acao !== 'reparar') return;
    expect(plano.itens).toEqual({
      'prod-0': [
        {
          ...legada(0),
          ensureUniqueId: copia(0).ensureUniqueId,
          mktplaceId: '129840',
          // the non-money Shopee fields come from the copy…
          quantidade: 1,
          nomeDeVenda: 'nome Shopee',
          sku: 'SKU-SHOPEE',
          // …and produto, custo, imposto, timestamp AND the money stay the
          // legacy ones: ⚠️ the copy's 45 / 2 may be provisional (no escrow),
          // and nothing stored says so.
          precoDeVenda: 50,
          descontoUnitario: 0,
        },
      ],
    });
    expect(plano.itensIds).toEqual(['prod-0']);
    expect(plano.pares).toEqual([{ ordem: 0, grupoDaCopia: 'prod-0', quantidade: 1 }]);
  });

  it('a cópia em OUTRO grupo (NONE): o grupo esvaziado sai do mapa e do itensIds', () => {
    const plano = planejarReparoLinhasLegadas(ORDER_SN, {
      itens: { 'prod-0': [legada(0)], NONE: [copia(0, { produtoUid: null })] },
      itensIds: ['prod-0', 'NONE'],
    });

    expect(plano.acao).toBe('reparar');
    if (plano.acao !== 'reparar') return;
    expect(Object.keys(plano.itens)).toEqual(['prod-0']);
    expect(plano.itensIds).toEqual(['prod-0']);
    expect(plano.pares).toEqual([{ ordem: 0, grupoDaCopia: 'NONE', quantidade: 1 }]);
  });

  it('várias linhas: cada ordem com o seu par; uma linha que não foi duplicada fica intacta', () => {
    const intacta = copia(2); // a post-cutover line with no legacy twin
    const plano = planejarReparoLinhasLegadas(ORDER_SN, {
      itens: {
        'prod-0': [legada(0), copia(0)],
        'prod-1': [legada(1, { quantidade: 3 }), copia(1, { quantidade: 3 })],
        'prod-2': [intacta],
      },
    });

    expect(plano.acao).toBe('reparar');
    if (plano.acao !== 'reparar') return;
    expect(plano.pares.map((p) => [p.ordem, p.quantidade])).toEqual([
      [0, 1],
      [1, 3],
    ]);
    expect(plano.itens['prod-2']).toEqual([intacta]);
    expect((plano.itens['prod-1'] as Linha[])[0]!.ensureUniqueId).toBe(copia(1).ensureUniqueId);
    // without a stored itensIds, the groups themselves
    expect(plano.itensIds).toEqual(['prod-0', 'prod-1', 'prod-2']);
  });

  it('uma linha de operador (sem mktplaceId) em OUTRA ordem não impede o reparo e fica intacta', () => {
    const doOperador = { ...legada(5), mktplaceId: null, produtoUid: 'prod-op' };
    const plano = planejarReparoLinhasLegadas(ORDER_SN, {
      itens: { 'prod-0': [legada(0), copia(0)], 'prod-op': [doOperador] },
    });
    expect(plano.acao).toBe('reparar');
    if (plano.acao !== 'reparar') return;
    expect(plano.itens['prod-op']).toEqual([doOperador]);
    expect(plano.ordensARevisar).toEqual([]);
  });

  it('é idempotente: o resultado de um reparo não pede outro', () => {
    const plano = planejarReparoLinhasLegadas(ORDER_SN, {
      itens: { 'prod-0': [legada(0), copia(0)] },
    });
    if (plano.acao !== 'reparar') throw new Error('esperava reparar');
    expect(planejarReparoLinhasLegadas(ORDER_SN, { itens: plano.itens })).toEqual({
      acao: 'nada',
      motivo: 'sem-duplicata',
      ordens: [],
    });
  });
});

describe('planejarReparoLinhasLegadas — os incidentes a fechar', () => {
  const semProduto = { produtoUid: null };

  it('a cópia SEM produto e a legada vinculada ⇒ o incidente da cópia está na lista', () => {
    const plano = planejarReparoLinhasLegadas(ORDER_SN, {
      itens: { 'prod-0': [legada(0)], NONE: [copia(0, semProduto)] },
      itensIds: ['prod-0', 'NONE'],
    });

    expect(plano.acao === 'reparar' && plano.incidentes).toEqual([
      idIncidenteLinhaSemProduto(copia(0).ensureUniqueId as string),
    ]);
  });

  it('vários pares: um id por par cuja linha fica vinculada, na ordem dos pares', () => {
    const plano = planejarReparoLinhasLegadas(ORDER_SN, {
      itens: {
        'prod-1': [legada(1)],
        'prod-0': [legada(0)],
        NONE: [copia(1, semProduto), copia(0, semProduto)],
      },
    });

    expect(plano.acao === 'reparar' && plano.incidentes).toEqual([
      idIncidenteLinhaSemProduto(copia(0).ensureUniqueId as string),
      idIncidenteLinhaSemProduto(copia(1).ensureUniqueId as string),
    ]);
  });

  it('⚠️ NEAR-MISS: a legada TAMBÉM sem produto ⇒ a linha segue sem produto, nada a fechar', () => {
    const plano = planejarReparoLinhasLegadas(ORDER_SN, {
      itens: { NONE: [legada(0, semProduto), copia(0, semProduto)] },
    });

    expect(plano.acao).toBe('reparar');
    expect(plano.acao === 'reparar' && plano.incidentes).toEqual([]);
  });
});

describe('planejarReparoLinhasLegadas — NEAR-MISSES que nunca são escritos', () => {
  it('⚠️ um pedido sem cópia (legado puro, nunca reimportado) não é tocado', () => {
    expect(planejarReparoLinhasLegadas(ORDER_SN, { itens: { 'prod-0': [legada(0)] } })).toEqual({
      acao: 'nada',
      motivo: 'sem-duplicata',
      ordens: [],
    });
  });

  it('⚠️ uma linha com ensureUniqueId que NÃO é a derivação do importador não é cópia', () => {
    const outra = { ...copia(0), ensureUniqueId: 'id-de-outro-canal' };
    expect(
      planejarReparoLinhasLegadas(ORDER_SN, { itens: { 'prod-0': [legada(0), outra] } }).acao,
    ).toBe('nada');
  });

  it('⚠️ a cópia de OUTRO order_sn não é cópia deste pedido', () => {
    const plano = planejarReparoLinhasLegadas('OUTRO_ORDER_SN', {
      itens: { 'prod-0': [legada(0), copia(0)] },
    });
    expect(plano).toEqual({ acao: 'nada', motivo: 'sem-duplicata', ordens: [] });
  });

  it('⚠️ ordem diferente: a legada da ordem 1 não forma par com a cópia da ordem 0', () => {
    expect(planejarReparoLinhasLegadas(ORDER_SN, { itens: { x: [legada(1), copia(0)] } })).toEqual({
      acao: 'nada',
      motivo: 'sem-duplicata',
      ordens: [],
    });
  });

  it('⚠️ quantidade diferente ⇒ quantidade-divergente, nada é escrito', () => {
    expect(
      planejarReparoLinhasLegadas(ORDER_SN, {
        itens: { 'prod-0': [legada(0, { quantidade: 2 }), copia(0)] },
      }),
    ).toEqual({ acao: 'nada', motivo: 'quantidade-divergente', ordens: [0] });
  });

  it('⚠️ duas legadas na mesma ordem ⇒ ambiguo, nada é escrito', () => {
    expect(
      planejarReparoLinhasLegadas(ORDER_SN, {
        itens: { 'prod-0': [legada(0), legada(0, { mktplaceId: '777' }), copia(0)] },
      }),
    ).toEqual({ acao: 'nada', motivo: 'ambiguo', ordens: [0] });
  });

  it('⚠️ duas cópias na mesma ordem ⇒ ambiguo', () => {
    expect(
      planejarReparoLinhasLegadas(ORDER_SN, {
        itens: { 'prod-0': [legada(0), copia(0), copia(0, { mktplaceId: '555' })] },
      }),
    ).toEqual({ acao: 'nada', motivo: 'ambiguo', ordens: [0] });
  });

  it('⚠️ uma linha sem id E sem mktplaceId ao lado de uma cópia ⇒ revisar (pode ser do operador)', () => {
    expect(
      planejarReparoLinhasLegadas(ORDER_SN, {
        itens: { 'prod-0': [legada(0, { mktplaceId: null }), copia(0)] },
      }),
    ).toEqual({ acao: 'nada', motivo: 'revisar', ordens: [0] });
  });

  it('⚠️ hasUserInteraction ⇒ interacao-humana, nada é escrito', () => {
    expect(
      planejarReparoLinhasLegadas(ORDER_SN, {
        itens: { 'prod-0': [legada(0), copia(0)] },
        hasUserInteraction: true,
      }),
    ).toEqual({ acao: 'nada', motivo: 'interacao-humana', ordens: [0] });
  });

  it('um mapa de itens ausente ou corrompido é sem-duplicata, nunca uma exceção', () => {
    for (const itens of [undefined, null, 'x', [], { 'prod-0': 'x' }, { 'prod-0': [null, 3] }]) {
      expect(planejarReparoLinhasLegadas(ORDER_SN, { itens }).acao).toBe('nada');
    }
  });
});

describe('lerArgumentosReparo', () => {
  it('dry-run por padrão, desde o dia do cutover, varrendo', () => {
    const args = lerArgumentosReparo(['--project', 'p1']);
    expect(args).toEqual({
      ajuda: false,
      projeto: 'p1',
      apply: false,
      desde: DESDE_PADRAO_REPARO,
      desdeMs: Date.parse('2026-12-12T03:00:00Z'),
      pedidos: null,
    });
  });

  it('--apply, --desde e --pedido (deduplicado)', () => {
    const args = lerArgumentosReparo([
      '--project',
      'p1',
      '--apply',
      '--desde',
      '2026-12-14',
      '--pedido',
      'a',
      '--pedido',
      'b',
      '--pedido',
      'a',
    ]);
    expect(args).toMatchObject({
      apply: true,
      desde: '2026-12-14',
      desdeMs: Date.parse('2026-12-14T03:00:00Z'),
      pedidos: ['a', 'b'],
    });
  });

  it('--help vence tudo', () => {
    expect(lerArgumentosReparo(['--apply', '--help'])).toEqual({ ajuda: true });
  });

  it.each([
    [[], '--project é obrigatório'],
    [['--project'], '--project precisa de um valor'],
    [['--project', '--apply'], '--project precisa de um valor'],
    [['--project', 'p', '--desde', '2026-02-30'], '--desde precisa ser uma data'],
    [['--project', 'p', '--desde', '12/12/2026'], '--desde precisa ser uma data'],
    [['--project', 'p', '--pedido', 'pedidos/x'], 'sem "/"'],
    [['--project', 'p', '--'], 'Argumento desconhecido: --'],
  ])('recusa %j', (argv, mensagem) => {
    expect(() => lerArgumentosReparo(argv)).toThrow(ArgumentoReparoInvalidoError);
    expect(() => lerArgumentosReparo(argv)).toThrow(mensagem);
  });

  it('recusa mais de 50 pedidos', () => {
    const argv = ['--project', 'p'];
    for (let i = 0; i < 51; i++) argv.push('--pedido', `id-${i}`);
    expect(() => lerArgumentosReparo(argv)).toThrow('até 50');
  });
});
