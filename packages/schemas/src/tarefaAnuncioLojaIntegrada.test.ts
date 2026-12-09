import { describe, expect, it } from 'vitest';
import { TIPO_TAREFA_IMPORTACAO_LI } from './importacaoLojaIntegrada';
import { tipoTarefaEscritaLiSchema } from './notificacaoEscritaLojaIntegrada';
import { TIPO_TAREFA_LI } from './notificacaoLojaIntegrada';
import {
  TIPO_TAREFA_ANUNCIO_LI,
  idTarefaAnuncioLi,
  tarefaAnuncioLiSchema,
} from './tarefaAnuncioLojaIntegrada';
import {
  TIPO_TAREFA_ESTOQUE_LI,
  TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
} from './tarefaEstoqueLojaIntegrada';
import { TIPO_TAREFA_PRECO_LI } from './tarefaPrecoLojaIntegrada';

const TAREFA = {
  tipo: TIPO_TAREFA_ANUNCIO_LI,
  contaId: 'conta-1',
  produtoId: 'prod-pai',
  execucao: 'exec-1',
  seq: 0,
};

describe('tarefaAnuncioLiSchema', () => {
  it('parses a step: ids only', () => {
    expect(tarefaAnuncioLiSchema.parse(TAREFA)).toEqual(TAREFA);
  });

  it.each([
    ['an extra key', { ...TAREFA, ficha: {} }],
    ['another tipo', { ...TAREFA, tipo: 'rastreio' }],
    ['a run id with a space', { ...TAREFA, execucao: 'exec 1' }],
    ['a negative step', { ...TAREFA, seq: -1 }],
    ['half a step', { ...TAREFA, seq: 1.5 }],
    ['no produto', { ...TAREFA, produtoId: '' }],
    ['a produto path', { ...TAREFA, produtoId: 'produtos/prod-pai' }],
  ])('refuses %s', (_r, tarefa) => {
    expect(tarefaAnuncioLiSchema.safeParse(tarefa).success).toBe(false);
  });

  it('its tipo is nobody else’s: the writes queue tells its tasks apart by it', () => {
    const outros: string[] = [
      ...tipoTarefaEscritaLiSchema.options,
      // The writes queue's own sweep task, which lives in the app.
      'varredura',
      ...Object.values(TIPO_TAREFA_LI),
      ...Object.values(TIPO_TAREFA_ESTOQUE_LI),
      TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
      TIPO_TAREFA_PRECO_LI,
      TIPO_TAREFA_IMPORTACAO_LI,
    ];
    expect(outros).not.toContain(TIPO_TAREFA_ANUNCIO_LI);
  });
});

describe('idTarefaAnuncioLi', () => {
  it('names one step of one run', () => {
    expect(idTarefaAnuncioLi('exec-1', 12)).toBe('li-anuncio-exec-1-12');
  });

  it.each([
    ['', 0],
    ['exec/1', 0],
    ['exec-1', -1],
    ['exec-1', 1.5],
    ['exec-1', 2 ** 53],
  ])('refuses run %j, step %s', (execucao, seq) => {
    expect(() => idTarefaAnuncioLi(execucao, seq)).toThrow(RangeError);
  });
});
