/**
 * What the operator reads about a price send that ran: one situation and one sentence per outcome.
 * The switch is exhaustive by type; what is pinned here is what a person would act on — sent, not
 * sent and why, or may have been sent. Every price is invented.
 */
import { describe, expect, it } from 'vitest';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import { SITUACAO_RESULTADO_PRECO_LI, type SituacaoResultadoPrecoLi } from '@delfrance/schemas';

import type { PrecosComparadosLi } from './planoPrecoLi';
import type { ResultadoPrecoLi } from './processarPreco';
import {
  RESSALVA_TENTATIVA_ANTERIOR_LI,
  mudancaDePrecoLi,
  textoDaFalhaPrecoLi,
  textoDoResultadoPrecoLi,
} from './textoResultadoPrecoLi';

const { enviado, pulado, falha, tentando } = SITUACAO_RESULTADO_PRECO_LI;

const comparados = (
  antes: readonly [number | null, number | null],
  alvo: readonly [number | null, number | null],
): PrecosComparadosLi => ({
  antes: { cheioCentavos: antes[0], promocionalCentavos: antes[1] },
  alvo: { cheioCentavos: alvo[0], promocionalCentavos: alvo[1] },
});
/** 10,00 → 12,00, no promotion on either side. */
const SUBIDA = comparados([1000, null], [1200, null]);
/** `Intl` puts a no-break space after `R$`. */
const semNbsp = (texto: string) => texto.replaceAll('\u00a0', ' ');
const texto = (r: ResultadoPrecoLi, precos: PrecosComparadosLi | null, tentativa = 0) => {
  const t = textoDoResultadoPrecoLi(r, precos, tentativa);
  return [t.situacao, semNbsp(t.mensagem)];
};

describe('mudancaDePrecoLi', () => {
  it.each<[string, PrecosComparadosLi, string]>([
    ['a new full price', SUBIDA, 'preço de R$ 10,00 para R$ 12,00'],
    [
      'an empty store price',
      comparados([null, null], [1200, null]),
      'preço R$ 12,00 (a loja estava sem preço)',
    ],
    [
      'only the promotion moves',
      comparados([1200, 1100], [1200, 1050]),
      'preço R$ 12,00, promoção de R$ 11,00 para R$ 10,50',
    ],
    [
      'a promotion appears',
      comparados([1200, null], [1200, 1050]),
      'preço R$ 12,00, promoção nova de R$ 10,50',
    ],
    [
      'a promotion is cleared',
      comparados([1000, 900], [1200, null]),
      'preço de R$ 10,00 para R$ 12,00, promoção de R$ 9,00 removida',
    ],
    [
      'an unmoved promotion is not named',
      comparados([1000, 900], [1200, 900]),
      'preço de R$ 10,00 para R$ 12,00',
    ],
  ])('%s', (_caso, precos, esperado) => {
    expect(semNbsp(mudancaDePrecoLi(precos))).toBe(esperado);
  });
});

describe('textoDoResultadoPrecoLi', () => {
  it.each<[string, ResultadoPrecoLi, PrecosComparadosLi | null, SituacaoResultadoPrecoLi, string]>([
    [
      'written and read back',
      { kind: 'escrito', seguimento: 'nenhum' },
      SUBIDA,
      enviado,
      'Enviado e conferido na loja: preço de R$ 10,00 para R$ 12,00.',
    ],
    [
      'written, the store shows another value',
      { kind: 'escrito', seguimento: 'enfileirado' },
      SUBIDA,
      enviado,
      'Enviado: preço de R$ 10,00 para R$ 12,00. A loja ainda não confirmou o valor: uma nova conferência foi enfileirada.',
    ],
    [
      'written, not confirmed and no follow-up',
      { kind: 'escrito', seguimento: 'tarefas-desligadas' },
      SUBIDA,
      enviado,
      'Enviado: preço de R$ 10,00 para R$ 12,00. A loja ainda não confirmou o valor: confira na loja.',
    ],
    [
      'already equal',
      { kind: 'refletido' },
      comparados([1200, null], [1200, null]),
      pulado,
      'A loja já está com o preço do ERP: nada a enviar.',
    ],
    [
      'a lowering not allowed',
      { kind: 'nao-baixado', folhas: ['cheio'] },
      comparados([1200, null], [1000, null]),
      pulado,
      'Este envio não permite baixar preço: preço de R$ 12,00 para R$ 10,00. Nada foi enviado.',
    ],
    [
      'past the change limit',
      { kind: 'variacao-suspeita', folhas: ['cheio'], pct: 45 },
      comparados([1000, null], [550, null]),
      pulado,
      'Queda de 45 %, acima do limite de segurança: preço de R$ 10,00 para R$ 5,50. Nada foi enviado.',
    ],
    [
      'the test mode',
      { kind: 'nao-enviado', motivo: 'valvula' },
      SUBIDA,
      pulado,
      'Modo de teste, nada foi enviado. Enviaria preço de R$ 10,00 para R$ 12,00.',
    ],
    [
      'outside the test list',
      { kind: 'nao-enviado', motivo: 'fora-do-canario' },
      SUBIDA,
      pulado,
      'Fora da lista de teste, nada foi enviado. Enviaria preço de R$ 10,00 para R$ 12,00.',
    ],
    [
      'no ERP price',
      { kind: 'pulado', motivo: 'retido' },
      null,
      pulado,
      'O produto não tem um preço válido no ERP para esta conta: a loja mantém o preço dela.',
    ],
    [
      'the store product is gone',
      { kind: 'descartado', motivo: 'ausente' },
      null,
      falha,
      'O produto vinculado não existe mais na loja.',
    ],
    [
      'refused by the store',
      { kind: 'recusado', status: 422 },
      SUBIDA,
      falha,
      'A loja recusou o preço (status 422): nada foi enviado.',
    ],
    [
      'the valve off in the functions',
      { kind: 'desligado' },
      null,
      falha,
      'O envio de preço da Loja Integrada está desligado: nada foi enviado.',
    ],
  ])('%s', (_caso, r, precos, situacao, mensagem) => {
    expect(texto(r, precos)).toEqual([situacao, mensagem]);
  });

  it('only a landed write is `enviado`', () => {
    const naoEscritos: ResultadoPrecoLi[] = [
      { kind: 'payload-invalido' },
      { kind: 'desligado' },
      { kind: 'forma-invalida' },
      { kind: 'variacao-invalida' },
      { kind: 'pulado', motivo: 'sem-tabela' },
      { kind: 'descartado', motivo: 'conta-parada' },
      { kind: 'refletido' },
      { kind: 'nao-baixado', folhas: ['efetivo'] },
      { kind: 'variacao-suspeita', folhas: ['efetivo'], pct: null },
      { kind: 'nao-enviado', motivo: 'sem-canario' },
      { kind: 'recusado', status: 400 },
    ];
    for (const r of naoEscritos) {
      expect(textoDoResultadoPrecoLi(r, SUBIDA, 0).situacao, r.kind).not.toBe(enviado);
    }
    expect(textoDoResultadoPrecoLi({ kind: 'escrito-lote' }, SUBIDA, 0).situacao).toBe(enviado);
  });

  it('⚠️ a retry that stopped before comparing prices says an earlier attempt may have sent it', () => {
    const parada: ResultadoPrecoLi = { kind: 'descartado', motivo: 'conta-parada' };
    expect(texto(parada, null, 1)[1]).toContain(RESSALVA_TENTATIVA_ANTERIOR_LI);
    // NEAR-MISS: the first attempt, and a retry that read the store and found another price there.
    expect(texto(parada, null, 0)[1]).not.toContain(RESSALVA_TENTATIVA_ANTERIOR_LI);
    expect(texto({ kind: 'recusado', status: 422 }, SUBIDA, 2)[1]).not.toContain(
      RESSALVA_TENTATIVA_ANTERIOR_LI,
    );
  });

  it('⚠️ a retry that finds the price already there never says nothing was sent', () => {
    expect(texto({ kind: 'refletido' }, SUBIDA, 1)).toEqual([
      pulado,
      'A loja já mostra o preço do ERP: uma tentativa anterior pode ter enviado.',
    ]);
  });
});

it('a thrown attempt is `tentando` while the queue will run it again, and `falha` on its last', () => {
  const ultima = TASK_MAX_ATTEMPTS - 1;
  expect(textoDaFalhaPrecoLi(0).situacao).toBe(tentando);
  expect(textoDaFalhaPrecoLi(ultima - 1).situacao).toBe(tentando);
  expect(textoDaFalhaPrecoLi(ultima)).toEqual({
    situacao: falha,
    mensagem: `Não foi possível concluir o envio em ${String(TASK_MAX_ATTEMPTS)} tentativas: confira o preço na loja antes de enviar de novo.`,
  });
});
