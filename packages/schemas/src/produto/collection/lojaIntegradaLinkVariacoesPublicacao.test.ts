import { describe, expect, it } from 'vitest';

import {
  TIPO_RESOLUCAO_OPCAO_LI,
  chaveDeOpcoesLi,
  gruposEmConflitoLi,
  opcoesDoFilhoErpLi,
  opcoesResolvidasLi,
  resolverOpcoesDoFilhoLi,
  varianteFakePath,
  type GrupoComLinksLi,
} from '../../index';

/** The publish's use of the variation links (step 11): from an ERP variante to the store's option. */

type Opcoes = readonly (readonly [number, readonly string[]])[];

const entrada = (conta: string, gradeId: number, opcoes: Opcoes) => ({
  name: null,
  grade_id: gradeId,
  integracaoLiId: conta,
  variationOptions: opcoes.map(([li_option_id, arakene_variation_id]) => ({
    li_option_id,
    li_option_name: null,
    arakene_variation_id: [...arakene_variation_id],
  })),
});

const grupo = (
  id: string,
  variantesIds: readonly string[],
  linksVariacoesli: unknown,
): GrupoComLinksLi => ({ id, variantesIds, linksVariacoesli });

const COR = grupo(
  'cor',
  ['azul', 'verde'],
  [
    entrada('conta-1', 10, [
      [101, ['azul']],
      [102, ['verde']],
    ]),
    entrada('conta-2', 70, [[701, ['azul']]]),
  ],
);
const TAMANHO = grupo('tamanho', ['p', 'm'], [entrada('conta-1', 9, [[91, ['p']]])]);

const opcoes = (
  variacoesUid: readonly string[],
  grupos: readonly GrupoComLinksLi[] = [COR, TAMANHO],
  contaId = 'conta-1',
) => opcoesDoFilhoErpLi({ contaId, variacoesUid, grupos });

describe('opcoesDoFilhoErpLi: the store options of an ERP child', () => {
  it('one answer per variante, in order, for this conta only', () => {
    expect(
      opcoes([
        varianteFakePath('cor', 'azul'),
        varianteFakePath('tamanho', 'p'),
        'grupoDeVariacoes/cor/variacoes/azul',
      ]),
    ).toEqual([
      { grupoId: 'cor', varianteId: 'azul', tipo: 'resolvida', gradeId: 10, opcaoId: 101 },
      { grupoId: 'tamanho', varianteId: 'p', tipo: 'resolvida', gradeId: 9, opcaoId: 91 },
    ]);
    expect(opcoes([varianteFakePath('cor', 'azul')], [COR], 'conta-2')).toEqual([
      { grupoId: 'cor', varianteId: 'azul', tipo: 'resolvida', gradeId: 70, opcaoId: 701 },
    ]);
  });

  it('NEAR-MISS: no link, or a link of another conta only', () => {
    expect(opcoes([varianteFakePath('tamanho', 'm')])).toEqual([
      { grupoId: 'tamanho', varianteId: 'm', tipo: 'sem-opcao' },
    ]);
    expect(opcoes([varianteFakePath('cor', 'verde')], [COR], 'conta-2')).toEqual([
      { grupoId: 'cor', varianteId: 'verde', tipo: 'sem-opcao' },
    ]);
  });

  it('NEAR-MISS: an entry that does not read, or that names the conta as a path, links nothing', () => {
    const errado = { ...entrada('conta-1', 10, [[101, ['azul']]]), grade_id: '10' };
    const caminho = entrada('documents/integracao/conta-1', 10, [[101, ['azul']]]);
    expect(
      opcoes([varianteFakePath('cor', 'azul')], [grupo('cor', ['azul'], [errado, caminho])]),
    ).toEqual([{ grupoId: 'cor', varianteId: 'azul', tipo: 'sem-opcao' }]);
  });

  it('two different options are two; the same option twice is one', () => {
    const duas = grupo(
      'cor',
      ['azul'],
      [
        entrada('conta-1', 10, [
          [101, ['azul']],
          [102, ['azul']],
        ]),
      ],
    );
    const igual = grupo(
      'cor',
      ['azul'],
      [
        entrada('conta-1', 10, [
          [101, ['azul']],
          [101, ['azul']],
        ]),
      ],
    );
    expect(opcoes([varianteFakePath('cor', 'azul')], [duas])[0]?.tipo).toBe('em-duas-opcoes');
    expect(opcoes([varianteFakePath('cor', 'azul')], [igual])[0]?.tipo).toBe('resolvida');
  });

  it('one option for two variantes resolves for both; one option id in two grades is two options', () => {
    const cor = (...links: unknown[]) => grupo('cor', ['azul', 'verde'], links);
    const juntas = cor(entrada('conta-1', 10, [[101, ['azul', 'verde']]]));
    for (const v of ['azul', 'verde'])
      expect(opcoes([varianteFakePath('cor', v)], [juntas])[0]?.tipo).toBe('resolvida');
    const duasGrades = cor(
      entrada('conta-1', 10, [[101, ['azul']]]),
      entrada('conta-1', 20, [[101, ['azul']]]),
    );
    expect(opcoes([varianteFakePath('cor', 'azul')], [duasGrades])[0]?.tipo).toBe('em-duas-opcoes');
  });

  it('a variante the grupo lost does not exist, even while a link still names it', () => {
    const semAzul = grupo('cor', ['verde'], COR.linksVariacoesli);
    expect(opcoes([varianteFakePath('cor', 'azul')], [semAzul])).toEqual([
      { grupoId: 'cor', varianteId: 'azul', tipo: 'variante-inexistente' },
    ]);
  });

  it('an unknown grupo and a uid that does not read do not exist either', () => {
    expect(opcoes([varianteFakePath('material', 'lona'), 'azul', ''])).toEqual([
      { grupoId: 'material', varianteId: 'lona', tipo: 'variante-inexistente' },
      { grupoId: null, varianteId: 'azul', tipo: 'variante-inexistente' },
      { grupoId: null, varianteId: '', tipo: 'variante-inexistente' },
    ]);
  });

  it('ROUND TRIP: the resolved option leads back to the same variante', () => {
    const [ida] = opcoes([varianteFakePath('cor', 'verde')]);
    if (ida?.tipo !== 'resolvida') throw new Error('not resolved');
    const uri = `/api/v1/grade/${String(ida.gradeId)}/variacao/${String(ida.opcaoId)}`;
    expect(
      resolverOpcoesDoFilhoLi({ contaId: 'conta-1', opcoesUris: [uri], grupos: [COR, TAMANHO] }),
    ).toMatchObject([
      { tipo: TIPO_RESOLUCAO_OPCAO_LI.resolvida, grupoIds: ['cor'], varianteIds: ['verde'] },
    ]);
  });
});

describe('opcoesResolvidasLi: every option, or nothing', () => {
  it('gives the pairs the store is told, whatever the order of the variantes', () => {
    const ida = opcoesResolvidasLi(
      opcoes([varianteFakePath('cor', 'azul'), varianteFakePath('tamanho', 'p')]),
    );
    const volta = opcoesResolvidasLi(
      opcoes([varianteFakePath('tamanho', 'p'), varianteFakePath('cor', 'azul')]),
    );
    expect(ida).toEqual([
      { gradeId: 10, opcaoId: 101 },
      { gradeId: 9, opcaoId: 91 },
    ]);
    expect(chaveDeOpcoesLi(ida ?? [])).toBe(chaveDeOpcoesLi(volta ?? []));
  });

  it('NEAR-MISS: one option missing, or no variante at all, gives null', () => {
    expect(
      opcoesResolvidasLi(
        opcoes([varianteFakePath('cor', 'azul'), varianteFakePath('tamanho', 'm')]),
      ),
    ).toBeNull();
    expect(opcoesResolvidasLi([])).toBeNull();
  });
});

describe('gruposEmConflitoLi: only the links this family uses', () => {
  const azul = [varianteFakePath('cor', 'azul')];
  const emConflito = (
    grupos: readonly GrupoComLinksLi[],
    variacoesUid: readonly string[] = azul,
    contaId = 'conta-1',
  ) =>
    gruposEmConflitoLi({
      contaId,
      grupos,
      opcoes: opcoesDoFilhoErpLi({ contaId, variacoesUid, grupos }),
    });
  const cor = (...links: unknown[]) => grupo('cor', ['azul', 'verde'], links);

  it('healthy links: none', () => {
    expect(emConflito([COR, TAMANHO], [...azul, varianteFakePath('tamanho', 'p')])).toEqual([]);
  });

  it('a variante in two options', () => {
    const duas = cor(
      entrada('conta-1', 10, [
        [101, ['azul']],
        [102, ['azul']],
      ]),
    );
    expect(emConflito([duas])).toEqual([['cor']]);
    expect(emConflito([duas], [varianteFakePath('cor', 'verde')])).toEqual([]);
  });

  it('a grade linked twice counts through an entry with one of the family’s variantes', () => {
    const repetida = cor(
      entrada('conta-1', 10, [[101, ['azul']]]),
      entrada('conta-1', 10, [[101, ['azul']]]),
      entrada('conta-1', 20, [[201, ['verde']]]),
    );
    expect(emConflito([repetida])).toEqual([['cor']]);
    expect(emConflito([repetida], [varianteFakePath('cor', 'verde')])).toEqual([]);
    // One entry with a variante of the family is enough.
    const metade = cor(
      entrada('conta-1', 10, [[101, ['azul']]]),
      entrada('conta-1', 10, [[102, ['verde']]]),
    );
    expect(emConflito([metade])).toEqual([['cor']]);
  });

  it('a repeated option counts only when the family uses it', () => {
    const repetida = cor(
      entrada('conta-1', 10, [
        [101, ['azul']],
        [101, ['azul']],
        [102, ['verde']],
      ]),
    );
    expect(emConflito([repetida])).toEqual([['cor']]);
    expect(emConflito([repetida], [varianteFakePath('cor', 'verde')])).toEqual([]);
  });

  it('a grade, or an option, of two grupos counts only when the family uses it', () => {
    const outraGrade = grupo('material', ['lona'], [entrada('conta-1', 10, [[501, ['lona']]])]);
    const outraOpcao = grupo('material', ['lona'], [entrada('conta-1', 50, [[101, ['lona']]])]);
    const limpo = cor(entrada('conta-1', 10, [[101, ['azul']]]));
    // Both grupos are named, in order, also the one the family does not use.
    expect(emConflito([limpo, outraGrade])).toEqual([['cor', 'material']]);
    expect(emConflito([outraOpcao, limpo])).toEqual([['material', 'cor']]);
    // One conflict, also when the family uses both.
    expect(
      emConflito([outraOpcao, limpo], [...azul, varianteFakePath('material', 'lona')]),
    ).toEqual([['material', 'cor']]);
    // A conflict inside one grupo does not hide the one between two.
    const ambos = cor(
      entrada('conta-1', 10, [
        [101, ['azul']],
        [101, ['azul']],
      ]),
    );
    expect(emConflito([ambos, outraGrade])).toEqual([['cor'], ['cor', 'material']]);
    // A family of another grupo.
    expect(emConflito([limpo, outraGrade, TAMANHO], [varianteFakePath('tamanho', 'p')])).toEqual(
      [],
    );
    // The same grupo, and a conflict over a grade or an option the family does not use.
    const outraDoVerde = grupo('material', ['lona'], [entrada('conta-1', 50, [[102, ['lona']]])]);
    expect(emConflito([COR, outraDoVerde])).toEqual([]);
    expect(emConflito([COR, outraDoVerde], [varianteFakePath('cor', 'verde')])).toEqual([
      ['cor', 'material'],
    ]);
    const outra = cor(
      entrada('conta-1', 10, [[101, ['azul']]]),
      entrada('conta-1', 20, [[201, []]]),
    );
    const lona = grupo('material', ['lona'], [entrada('conta-1', 20, [[501, ['lona']]])]);
    expect(emConflito([outra, lona])).toEqual([]);
  });

  it('NEAR-MISS: the same conflict in another conta', () => {
    const deOutra = cor(
      entrada('conta-1', 10, [[101, ['azul']]]),
      entrada('conta-2', 70, [[701, ['azul']]]),
      entrada('conta-2', 70, [[701, ['azul']]]),
    );
    expect(emConflito([deOutra])).toEqual([]);
    expect(emConflito([deOutra], azul, 'conta-2')).toEqual([['cor']]);
  });

  it('what is no conflict here: a broken entry, a lost variante, one option for two variantes', () => {
    const tolerado = cor(
      { grade_id: 'x', integracaoLiId: 'conta-1' },
      entrada('conta-1', 10, [
        [101, ['azul', 'verde']],
        [102, ['apagada']],
      ]),
    );
    expect(emConflito([tolerado])).toEqual([]);
  });

  it('a variante with no option or that does not exist names no conflict', () => {
    expect(emConflito([cor()])).toEqual([]);
    expect(emConflito([COR], ['x'])).toEqual([]);
  });
});
