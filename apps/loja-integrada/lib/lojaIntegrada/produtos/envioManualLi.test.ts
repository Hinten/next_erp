/**
 * `envioManualLi.ts` (master plan steps 12 and 13), the part neither push's own suite states: the
 * three motivos the engine itself gives are members of BOTH answers' vocabularies, with the same
 * wire strings, and a key a document only inherits is not stored data. The engine's reads, order,
 * bound and failure rule are proven through its two callers (`estoque/envioManualEstoqueLi.test.ts`,
 * `preco/envioManualPrecoLi.test.ts`).
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type MotivoEnvioEstoqueLi,
  type MotivoEnvioPrecoLi,
  motivoEnvioEstoqueLiSchema,
  motivoEnvioPrecoLiSchema,
} from '@delfrance/schemas';

import { type MotivoComumLi, campoProprioLi } from './envioManualLi';

const COMUNS = [
  'produto-ausente',
  'sem-vinculo',
  'fila-indisponivel',
] as const satisfies readonly MotivoComumLi[];

describe('the motivos the engine gives itself', () => {
  it('are members of both vocabularies, and the list above is the whole type', () => {
    expectTypeOf<MotivoComumLi>().toExtend<MotivoEnvioEstoqueLi>();
    expectTypeOf<MotivoComumLi>().toExtend<MotivoEnvioPrecoLi>();
    expectTypeOf<(typeof COMUNS)[number]>().toEqualTypeOf<MotivoComumLi>();
    for (const motivo of COMUNS) {
      expect(motivoEnvioEstoqueLiSchema.options).toContain(motivo);
      expect(motivoEnvioPrecoLiSchema.options).toContain(motivo);
    }
  });
});

describe('campoProprioLi', () => {
  it('an own key as stored; an inherited one and an absent one ⇒ undefined', () => {
    const dados = Object.create({ herdada: 1 }) as Record<string, unknown>;
    dados.propria = 2;
    expect(campoProprioLi(dados, 'propria')).toBe(2);
    expect(campoProprioLi(dados, 'herdada')).toBeUndefined();
    expect(campoProprioLi(dados, 'ausente')).toBeUndefined();
  });
});
