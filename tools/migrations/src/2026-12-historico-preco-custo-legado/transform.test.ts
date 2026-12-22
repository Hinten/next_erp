import { describe, expect, it } from 'vitest';
import { diffPrecos, historicoModificacaoSchema, type PrecosMap } from '@delfrance/schemas';

import {
  alvoIdDe,
  decidir,
  type EntradaLegada,
  ehListaFantasma,
  listaIdDe,
  planLinha,
  type PlanoLinha,
  resolverModo,
} from './transform';

const ID = 'a3f1c0de'.repeat(8); // the legacy 64-char SHA-256 hex id
const P = 'produtos/P1';
const PRECO = `${P}/historicoDePrecos/${ID}`;
const CUSTO = `${P}/historicoDeCusto/${ID}`;
const MS = Date.UTC(2024, 4, 17, 13, 45, 12, 345);

const linhaPreco = (over: Record<string, unknown> = {}) => ({
  listaDePrecoHistoricoOuterRef: 'documents/listaDePrecos/L1',
  valorOriginal: 10,
  valorFinal: 12.5,
  timestamp: MS,
  ...over,
});

function converter(plano: PlanoLinha): Extract<PlanoLinha, { tipo: 'converter' }> {
  if (plano.tipo !== 'converter') throw new Error(`expected converter, got ${plano.motivo}`);
  return plano;
}

function motivo(plano: PlanoLinha): string {
  if (plano.tipo !== 'pular') throw new Error('expected a skip');
  return plano.motivo;
}

describe('planLinha — historicoDePrecos', () => {
  it('a changed price becomes one update entry holding only that lista, at the µs timestamp', () => {
    const plano = converter(planLinha('historicoDePrecos', PRECO, linhaPreco()));
    expect(plano.produtoId).toBe('P1');
    expect(plano.alvoId).toBe(`legado-historicoDePrecos-${ID}`);
    expect(plano.entrada).toEqual({
      path: PRECO,
      subcolecao: 'historicoDePrecos',
      docId: ID,
      kind: 'update',
      campos: ['precos'],
      changes: { precos: { old: { L1: { valor: 10 } }, new: { L1: { valor: 12.5 } } } },
      timestamp: MS * 1000,
      eventId: `legado-historicoDePrecos-${ID}`,
    } satisfies EntradaLegada);
  });

  it('an ADDED price has an empty old side; a REMOVED one an empty new side', () => {
    const add = converter(
      planLinha('historicoDePrecos', PRECO, linhaPreco({ valorOriginal: null })),
    );
    expect(add.entrada.changes.precos).toEqual({ old: {}, new: { L1: { valor: 12.5 } } });

    // Flutter wrote the missing side as an EXPLICIT null; an absent key reads the same.
    const rem = converter(
      planLinha('historicoDePrecos', PRECO, {
        listaDePrecoHistoricoOuterRef: 'documents/listaDePrecos/L1',
        valorOriginal: 10,
        timestamp: MS,
      }),
    );
    expect(rem.entrada.changes.precos).toEqual({ old: { L1: { valor: 10 } }, new: {} });
  });

  it('the bare lista ref is accepted (Flutter parsed both with fromPathPrependDocuments)', () => {
    const plano = converter(
      planLinha(
        'historicoDePrecos',
        PRECO,
        linhaPreco({ listaDePrecoHistoricoOuterRef: 'listaDePrecos/L9' }),
      ),
    );
    expect(plano.entrada.changes.precos).toEqual({
      old: { L9: { valor: 10 } },
      new: { L9: { valor: 12.5 } },
    });
  });

  it('the button reads exactly one row for that lista — and none for another lista', () => {
    // `buildPrecoHistoryRows` (apps/web) is `diffPrecos(old, new)` filtered by lista.
    for (const [over, esperado] of [
      [{}, { listaId: 'L1', valorOriginal: 10, valorFinal: 12.5 }],
      [{ valorOriginal: null }, { listaId: 'L1', valorOriginal: null, valorFinal: 12.5 }],
      [{ valorFinal: null }, { listaId: 'L1', valorOriginal: 10, valorFinal: null }],
    ] as const) {
      const { precos } = converter(planLinha('historicoDePrecos', PRECO, linhaPreco(over))).entrada
        .changes;
      const linhas = diffPrecos(precos!.old as PrecosMap, precos!.new as PrecosMap);
      expect(linhas).toEqual([esperado]);
      expect(linhas.filter((l) => l.listaId === 'L2')).toEqual([]);
    }
  });

  it('⚠️ NEAR-MISS: equal sides are no change, but 10 → 10.5 is one', () => {
    expect(motivo(planLinha('historicoDePrecos', PRECO, linhaPreco({ valorFinal: 10 })))).toBe(
      'sem-mudanca',
    );
    expect(planLinha('historicoDePrecos', PRECO, linhaPreco({ valorFinal: 10.5 })).tipo).toBe(
      'converter',
    );
  });

  it('skips a row with no lista, a non-number value, or no value at all', () => {
    for (const ref of [undefined, null, 42, 'documents/produtos/L1', 'listaDePrecos/L1/x', '']) {
      expect(
        motivo(
          planLinha('historicoDePrecos', PRECO, linhaPreco({ listaDePrecoHistoricoOuterRef: ref })),
        ),
      ).toBe('lista-invalida');
    }
    for (const v of ['12', Number.NaN, Number.POSITIVE_INFINITY, { valor: 1 }]) {
      expect(motivo(planLinha('historicoDePrecos', PRECO, linhaPreco({ valorFinal: v })))).toBe(
        'valor-invalido',
      );
    }
    expect(
      motivo(
        planLinha(
          'historicoDePrecos',
          PRECO,
          linhaPreco({ valorOriginal: null, valorFinal: null }),
        ),
      ),
    ).toBe('sem-valores');
  });
});

describe('planLinha — the doubled #803 ghost-key ref (lista-fantasma)', () => {
  const comRef = (ref: unknown) =>
    planLinha('historicoDePrecos', PRECO, linhaPreco({ listaDePrecoHistoricoOuterRef: ref }));

  it('the exact doubled shape is skipped as lista-fantasma, never converted', () => {
    expect(motivo(comRef('documents/listaDePrecos/documents/listaDePrecos/L1'))).toBe(
      'lista-fantasma',
    );
    expect(ehListaFantasma('documents/listaDePrecos/documents/listaDePrecos/L1')).toBe(true);
  });

  it('wins over every value check: a ghost row is never reported as something else', () => {
    const ref = 'documents/listaDePrecos/documents/listaDePrecos/L1';
    for (const over of [{ valorFinal: 10 }, { valorFinal: '12' }, { timestamp: null }]) {
      expect(
        motivo(
          planLinha(
            'historicoDePrecos',
            PRECO,
            linhaPreco({ ...over, listaDePrecoHistoricoOuterRef: ref }),
          ),
        ),
      ).toBe('lista-fantasma');
    }
  });

  it('⚠️ NEAR-MISS: only the exact doubled shape is a ghost — the rest stay lista-invalida', () => {
    for (const ref of [
      'documents/listaDePrecos/documents/listaDePrecos/documents/listaDePrecos/L1', // tripled
      'documents/listaDePrecos/documents/produtos/L1', // another collection in between
      'documents/listaDePrecos/documents/listaDePrecos/', // empty id
      'documents/listaDePrecos/documents/listaDePrecos/L1/x', // a deeper path
      'listaDePrecos/documents/listaDePrecos/L1', // no leading documents/
      'documents/listaDePrecos/listaDePrecos/L1', // the inner documents/ missing
      'listaDePrecos/L1/listaDePrecos/L2/x',
    ]) {
      expect(ehListaFantasma(ref)).toBe(false);
      expect(motivo(comRef(ref))).toBe('lista-invalida');
    }
  });

  it('⚠️ NEAR-MISS: the single-prefix refs still convert, keyed by the lista id', () => {
    for (const ref of ['documents/listaDePrecos/L1', 'listaDePrecos/L1']) {
      expect(ehListaFantasma(ref)).toBe(false);
      expect(converter(comRef(ref)).entrada.changes.precos).toEqual({
        old: { L1: { valor: 10 } },
        new: { L1: { valor: 12.5 } },
      });
    }
  });

  it('a non-string ref is no ghost', () => {
    for (const ref of [undefined, null, 42, { path: 'x' }])
      expect(ehListaFantasma(ref)).toBe(false);
  });
});

describe('planLinha — historicoDeCusto', () => {
  it('a cost row keeps only the NEW value; old stays null (nothing inferred)', () => {
    const plano = converter(planLinha('historicoDeCusto', CUSTO, { valor: 7.9, timestamp: MS }));
    expect(plano.alvoId).toBe(`legado-historicoDeCusto-${ID}`);
    expect(plano.entrada).toEqual({
      path: CUSTO,
      subcolecao: 'historicoDeCusto',
      docId: ID,
      kind: 'update',
      campos: ['custo'],
      changes: { custo: { old: null, new: 7.9 } },
      timestamp: MS * 1000,
      eventId: `legado-historicoDeCusto-${ID}`,
    } satisfies EntradaLegada);
  });

  it('a zero cost is a value, a missing or non-number one is not', () => {
    expect(planLinha('historicoDeCusto', CUSTO, { valor: 0, timestamp: MS }).tipo).toBe(
      'converter',
    );
    expect(motivo(planLinha('historicoDeCusto', CUSTO, { timestamp: MS }))).toBe('sem-valores');
    expect(motivo(planLinha('historicoDeCusto', CUSTO, { valor: '7,90', timestamp: MS }))).toBe(
      'valor-invalido',
    );
  });
});

describe('planLinha — shared guards', () => {
  it('the entry is a valid historicoDeModificacoes row, with actor and expiry ABSENT', () => {
    const entradas = [
      converter(planLinha('historicoDePrecos', PRECO, linhaPreco())).entrada,
      converter(planLinha('historicoDeCusto', CUSTO, { valor: 3, timestamp: MS })).entrada,
    ];
    for (const entrada of entradas) {
      const parsed = historicoModificacaoSchema.safeParse(entrada);
      expect(parsed.success).toBe(true);
      // Absent = "predates the field" (unknown actor) / "kept forever" — never null.
      expect('usuarioOuterRef' in entrada).toBe(false);
      expect('expiraEm' in entrada).toBe(false);
      expect(Object.values(entrada).includes(undefined)).toBe(false);
    }
  });

  it('⚠️ subcolecao names the legacy collection, never null (it is what blocks Restaurar)', () => {
    const { entrada } = converter(planLinha('historicoDePrecos', PRECO, linhaPreco()));
    expect(entrada.subcolecao).not.toBeNull();
    expect(['extraData', 'imposto']).not.toContain(entrada.subcolecao);
  });

  it('⚠️ NEAR-MISS: only an integer ms epoch converts — seconds, µs and fractions do not', () => {
    expect(planLinha('historicoDePrecos', PRECO, linhaPreco({ timestamp: MS })).tipo).toBe(
      'converter',
    );
    for (const ts of [
      Math.trunc(MS / 1000), // seconds
      MS * 1000, // already µs
      MS + 0.5,
      null,
      undefined,
      String(MS),
    ]) {
      expect(motivo(planLinha('historicoDePrecos', PRECO, linhaPreco({ timestamp: ts })))).toBe(
        'sem-timestamp',
      );
    }
  });

  it('skips paths outside produtos/<id>/<colecao>/<id>, with no produto to name', () => {
    for (const path of [
      `clientes/C1/historicoDePrecos/${ID}`,
      `produtos/P1/estoques/E1/historicoDePrecos/${ID}`,
      `${P}/historicoDeCusto/${ID}`, // the OTHER collection
    ]) {
      expect(planLinha('historicoDePrecos', path, linhaPreco())).toEqual({
        tipo: 'pular',
        produtoId: null,
        motivo: 'fora-de-produtos',
      });
    }
  });

  it('a non-object row is sem-dados, under its produto', () => {
    for (const data of [42, null, 'x', [linhaPreco()]]) {
      expect(planLinha('historicoDePrecos', PRECO, data)).toEqual({
        tipo: 'pular',
        produtoId: 'P1',
        motivo: 'sem-dados',
      });
    }
  });

  it('the target id is deterministic and never collides across the two collections', () => {
    expect(alvoIdDe('historicoDePrecos', ID)).toBe(alvoIdDe('historicoDePrecos', ID));
    expect(alvoIdDe('historicoDePrecos', ID)).not.toBe(alvoIdDe('historicoDeCusto', ID));
  });

  it('listaIdDe reads both ref forms and nothing else', () => {
    expect(listaIdDe('documents/listaDePrecos/L1')).toBe('L1');
    expect(listaIdDe('listaDePrecos/L1')).toBe('L1');
    expect(listaIdDe('documents/listaDePrecos/')).toBeNull();
    expect(listaIdDe('documents/listaDePrecosX/L1')).toBeNull();
    // The doubled ghost shape names no lista here — `ehListaFantasma` owns it.
    expect(listaIdDe('documents/listaDePrecos/documents/listaDePrecos/L1')).toBeNull();
  });
});

describe('decidir', () => {
  const plano = planLinha('historicoDePrecos', PRECO, linhaPreco());
  const { entrada } = converter(plano);
  const pulado = planLinha('historicoDePrecos', PRECO, linhaPreco({ timestamp: null }));
  const fora = planLinha('historicoDePrecos', `clientes/C1/historicoDePrecos/${ID}`, linhaPreco());

  it('converter: writes an absent or different target, leaves an identical one', () => {
    expect(decidir('converter', plano, true, undefined)).toEqual({
      veredito: 'convertido',
      acao: 'gravar',
    });
    expect(decidir('converter', plano, true, { ...entrada, timestamp: 1 })).toEqual({
      veredito: 'convertido',
      acao: 'gravar',
    });
    expect(decidir('converter', plano, true, structuredClone(entrada))).toEqual({
      veredito: 'ja-convertido',
      acao: 'manter',
    });
  });

  it('purgar: deletes only when the stored target IS the planned entry', () => {
    expect(decidir('purgar', plano, true, structuredClone(entrada))).toEqual({
      veredito: 'purgar',
      acao: 'apagar',
    });
    expect(decidir('purgar', plano, true, undefined)).toEqual({
      veredito: 'nao-convertido',
      acao: 'manter',
    });
  });

  it('⚠️ NEAR-MISS purgar: any differing leaf keeps the legacy row', () => {
    const precos = entrada.changes.precos!;
    const quase: unknown[] = [
      { ...entrada, changes: { precos: { ...precos, old: null } } }, // {} vs null
      { ...entrada, changes: { precos: { ...precos, new: { L1: { valor: 12.4 } } } } },
      { ...entrada, changes: { precos: { old: { L2: { valor: 10 } }, new: precos.new } } },
      { ...entrada, timestamp: entrada.timestamp / 1000 }, // ms where µs belongs
      { ...entrada, usuarioOuterRef: null }, // an actor claim the plan never makes
      { ...entrada, subcolecao: null },
    ];
    for (const alvo of quase) {
      expect(decidir('purgar', plano, true, alvo)).toEqual({
        veredito: 'divergente',
        acao: 'manter',
      });
    }
  });

  it('an orphan (produto gone) is left by the converter and deleted by the purge — whatever its shape', () => {
    for (const p of [plano, pulado]) {
      expect(decidir('converter', p, false, undefined)).toEqual({
        veredito: 'orfao',
        acao: 'manter',
      });
      expect(decidir('purgar', p, false, undefined)).toEqual({
        veredito: 'orfao',
        acao: 'apagar',
      });
    }
  });

  it('an unconvertible row under a live produto is kept in both modes', () => {
    for (const modo of ['converter', 'purgar'] as const) {
      expect(decidir(modo, pulado, true, undefined)).toEqual({
        veredito: 'pulado',
        acao: 'manter',
      });
    }
  });

  it('a row outside produtos/ is never deleted, not even as an orphan', () => {
    expect(decidir('purgar', fora, false, undefined)).toEqual({
      veredito: 'pulado',
      acao: 'manter',
    });
  });
});

describe('resolverModo', () => {
  it('defaults to converter; takes one known mode; refuses unknown or both', () => {
    expect(resolverModo([])).toBe('converter');
    expect(resolverModo(['converter'])).toBe('converter');
    expect(resolverModo(['purgar'])).toBe('purgar');
    expect(resolverModo(['purge'])).toEqual({ erro: expect.stringContaining('purge') });
    expect(resolverModo(['converter', 'purgar'])).toEqual({
      erro: expect.stringContaining('UM modo'),
    });
  });
});
