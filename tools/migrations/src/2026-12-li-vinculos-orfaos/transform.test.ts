import { describe, expect, it } from 'vitest';

import {
  decidirNaTransacao,
  FLAG_SOMENTE_COBERTOS,
  linhasDoResumo,
  localDoVinculo,
  planejar,
  produtosDosVinculos,
  recusaDoTeto,
  SEM_CONTA,
  selecionar,
  separarOpcoes,
  TETO_DE_ORFAOS,
  VEREDICTO,
  type VinculoLido,
} from './transform';

/** Mock data only: made-up ids, never a real store's. */
const CONTA_A = 'contaA';
const CONTA_B = 'contaB';

function link(
  produtoId: string,
  linkId: string,
  dados: Record<string, unknown>,
  raiz = 'produtos',
): VinculoLido {
  return { caminho: `${raiz}/${produtoId}/produtolojaintegrada/${linkId}`, dados };
}

const daConta = (conta: string, id: unknown, extra: Record<string, unknown> = {}) => ({
  contaLojaIntegrada: `documents/integracao/${conta}`,
  id,
  ...extra,
});

describe('localDoVinculo', () => {
  it('reads produtos/{produtoId}/produtolojaintegrada/{linkId}', () => {
    expect(localDoVinculo('produtos/p1/produtolojaintegrada/l1')).toEqual({
      produtoId: 'p1',
      linkId: 'l1',
    });
  });

  it.each([
    'outra/p1/produtolojaintegrada/l1',
    'produtos/p1/produtoshopee/l1',
    'a/b/produtos/p1/produtolojaintegrada/l1',
    'produtos/p1/produtolojaintegrada',
    'produtos//produtolojaintegrada/l1',
  ])('⚠️ NEAR-MISS: %s is not a produto link ⇒ null', (caminho) => {
    expect(localDoVinculo(caminho)).toBeNull();
  });
});

describe('produtosDosVinculos', () => {
  it('lists each well-formed parent once, sorted', () => {
    expect(
      produtosDosVinculos([
        link('p2', 'l1', {}),
        link('p1', 'l1', {}),
        link('p2', 'l2', {}),
        link('p9', 'l1', {}, 'outra'),
      ]),
    ).toEqual(['p1', 'p2']);
  });
});

describe('planejar', () => {
  it('an orphan is a link whose produto is missing; a link under a live produto never is', () => {
    const plano = planejar(
      [link('vivo', 'l1', daConta(CONTA_A, 101)), link('morto', 'l1', daConta(CONTA_A, 102))],
      new Set(['vivo']),
    );
    expect(plano.orfaos.map((o) => o.caminho)).toEqual(['produtos/morto/produtolojaintegrada/l1']);
    expect(plano.orfaos[0]).toMatchObject({
      produtoId: 'morto',
      linkId: 'l1',
      contaId: CONTA_A,
      idLi: 102,
      coberto: false,
    });
  });

  it('EQUAL: a live link of the same conta and store id covers the orphan, in either stored conta form', () => {
    const plano = planejar(
      [
        link('vivo', 'l1', { contaLojaIntegrada: `integracao/${CONTA_A}`, id: 101 }),
        link('morto', 'l1', daConta(CONTA_A, 101)),
      ],
      new Set(['vivo']),
    );
    expect(plano.orfaos).toHaveLength(1);
    expect(plano.orfaos[0]?.coberto).toBe(true);
  });

  it.each([
    ['another store id', daConta(CONTA_A, 999)],
    ['another conta', daConta(CONTA_B, 101)],
    ['the live link is in the trash', daConta(CONTA_A, 101, { removido: true })],
    ['the live link keeps the id as TEXT', daConta(CONTA_A, '101')],
    ['the live link has no conta', { id: 101 }],
  ])('⚠️ NEAR-MISS: %s ⇒ the orphan is NOT covered', (_caso, vivo) => {
    const plano = planejar(
      [link('vivo', 'l1', vivo), link('morto', 'l1', daConta(CONTA_A, 101))],
      new Set(['vivo']),
    );
    expect(plano.orfaos[0]?.coberto).toBe(false);
  });

  it('⚠️ NEAR-MISS: another ORPHAN of the same store id never covers it', () => {
    const plano = planejar(
      [link('morto1', 'l1', daConta(CONTA_A, 101)), link('morto2', 'l1', daConta(CONTA_A, 101))],
      new Set(),
    );
    expect(plano.orfaos.map((o) => o.coberto)).toEqual([false, false]);
  });

  it('⚠️ NEAR-MISS: an orphan whose own id is text or absent is never covered', () => {
    const plano = planejar(
      [
        link('vivo', 'l1', daConta(CONTA_A, 101)),
        link('morto1', 'l1', daConta(CONTA_A, '101')),
        link('morto2', 'l1', { contaLojaIntegrada: `documents/integracao/${CONTA_A}` }),
      ],
      new Set(['vivo']),
    );
    expect(plano.orfaos.map((o) => [o.idLi, o.coberto])).toEqual([
      [null, false],
      [null, false],
    ]);
  });

  it('an orphan in the trash is still an orphan (its produto is gone all the same)', () => {
    const plano = planejar(
      [link('morto', 'l1', daConta(CONTA_A, 101, { removido: true }))],
      new Set(),
    );
    expect(plano.orfaos).toHaveLength(1);
  });

  it('a path outside produtos/{id}/produtolojaintegrada is reported and never an orphan', () => {
    const plano = planejar([link('x', 'l1', daConta(CONTA_A, 101), 'outra')], new Set());
    expect(plano.foraDoFormato).toEqual(['outra/x/produtolojaintegrada/l1']);
    expect(plano.orfaos).toEqual([]);
  });

  it('counts per conta, sorted, with a label for a link whose conta does not read', () => {
    const plano = planejar(
      [
        link('v1', 'l1', daConta(CONTA_B, 1)),
        link('m1', 'l1', daConta(CONTA_B, 1)),
        link('m2', 'l1', daConta(CONTA_B, 2)),
        link('v2', 'l1', daConta(CONTA_A, 3)),
        link('m3', 'l1', { id: 4 }),
      ],
      new Set(['v1', 'v2']),
    );
    expect(plano.porConta).toEqual([
      { conta: SEM_CONTA, vinculos: 1, orfaos: 1, cobertos: 0, descobertos: 1 },
      { conta: CONTA_A, vinculos: 1, orfaos: 0, cobertos: 0, descobertos: 0 },
      { conta: CONTA_B, vinculos: 3, orfaos: 2, cobertos: 1, descobertos: 1 },
    ]);
    expect(plano.lidos).toBe(5);
  });
});

describe('selecionar', () => {
  const plano = planejar(
    [
      link('vivo', 'l1', daConta(CONTA_A, 101)),
      link('morto1', 'l1', daConta(CONTA_A, 101)),
      link('morto2', 'l1', daConta(CONTA_A, 202)),
    ],
    new Set(['vivo']),
  );

  it('by default every orphan goes', () => {
    expect(selecionar(plano, false).map((o) => o.produtoId)).toEqual(['morto1', 'morto2']);
  });

  it('--somente-cobertos keeps the orphan no live link covers', () => {
    expect(selecionar(plano, true).map((o) => o.produtoId)).toEqual(['morto1']);
  });
});

describe('decidirNaTransacao', () => {
  it('deletes only while the produto is missing and the link exists', () => {
    expect(decidirNaTransacao({ produtoExiste: false, vinculoExiste: true })).toBe(
      VEREDICTO.apagar,
    );
  });

  it('⚠️ NEAR-MISS: a produto re-created since the walk keeps its link', () => {
    expect(decidirNaTransacao({ produtoExiste: true, vinculoExiste: true })).toBe(
      VEREDICTO.produtoExiste,
    );
  });

  it.each([true, false])('a link already gone is never deleted again (produto exists: %s)', (p) => {
    expect(decidirNaTransacao({ produtoExiste: p, vinculoExiste: false })).toBe(
      VEREDICTO.vinculoJaApagado,
    );
  });
});

describe('recusaDoTeto', () => {
  it('lets the ceiling itself through and refuses one more', () => {
    expect(recusaDoTeto(TETO_DE_ORFAOS)).toBeNull();
    expect(recusaDoTeto(TETO_DE_ORFAOS + 1)).toMatch(/teto/);
  });
});

describe('separarOpcoes', () => {
  it('takes its own flag off and leaves the rest for the shared parser', () => {
    expect(separarOpcoes(['--project', 'p', FLAG_SOMENTE_COBERTOS, '--apply'])).toEqual({
      somenteCobertos: true,
      resto: ['--project', 'p', '--apply'],
    });
    expect(separarOpcoes(['--project', 'p'])).toEqual({
      somenteCobertos: false,
      resto: ['--project', 'p'],
    });
  });
});

describe('linhasDoResumo', () => {
  it('prints one line per conta, the totals and how many go', () => {
    const plano = planejar(
      [link('vivo', 'l1', daConta(CONTA_A, 101)), link('morto', 'l1', daConta(CONTA_A, 101))],
      new Set(['vivo']),
    );
    const linhas = linhasDoResumo(plano, false);
    expect(linhas[0]).toContain(`conta ${CONTA_A}: 2 vínculo(s), 1 órfão(s) (1 coberto(s)`);
    expect(linhas.at(-1)).toContain('a apagar: 1.');
  });
});
