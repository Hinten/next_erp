import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The listing dispatch's deps carry the price and stock queues' producers, each built by its own
 * root factory once per binding. The three factories are replaced by sentinels: nothing reaches
 * Cloud Tasks or reads the environment's region.
 */
const h = vi.hoisted(() => ({
  anuncio: { enfileirar: () => Promise.resolve() },
  preco: { enfileirar: () => Promise.resolve() },
  estoque: { enfileirar: () => Promise.resolve() },
}));
vi.mock('./agendadorEscrita', () => ({
  criarAgendadorAnuncioLiDoAmbiente: vi.fn(() => h.anuncio),
}));
vi.mock('./agendadorPreco', () => ({ criarAgendadorPrecoLiDoAmbiente: vi.fn(() => h.preco) }));
vi.mock('./agendadorEstoque', () => ({
  criarAgendadorEstoqueLiDoAmbiente: vi.fn(() => h.estoque),
}));

const { depsDeAnuncioLi } = await import('./depsEscrita');
const { criarAgendadorPrecoLiDoAmbiente } = await import('./agendadorPreco');
const { criarAgendadorEstoqueLiDoAmbiente } = await import('./agendadorEstoque');

beforeEach(() => {
  vi.mocked(criarAgendadorPrecoLiDoAmbiente).mockClear();
  vi.mocked(criarAgendadorEstoqueLiDoAmbiente).mockClear();
});

describe('depsDeAnuncioLi', () => {
  it('binds the price and the stock producer, each from its own factory, once per binding', () => {
    const deps = depsDeAnuncioLi({ tentativa: 0, idTarefa: 'tarefa-1' }, 1_000);
    expect(deps.agendadorPreco).toBe(h.preco);
    expect(deps.agendadorEstoque).toBe(h.estoque);
    expect(deps.agendador).toBe(h.anuncio);
    expect(criarAgendadorPrecoLiDoAmbiente).toHaveBeenCalledTimes(1);
    expect(criarAgendadorEstoqueLiDoAmbiente).toHaveBeenCalledTimes(1);
  });

  it('neighbour: the price producer is not the stock one', () => {
    const deps = depsDeAnuncioLi({ tentativa: 1, idTarefa: null }, 2_000);
    expect(deps.agendadorPreco).not.toBe(deps.agendadorEstoque);
  });

  it('the send runs a publish makes take the same producers, with no factory called again', () => {
    const deps = depsDeAnuncioLi({ tentativa: 0, idTarefa: 'tarefa-1' }, 1_000);
    expect(deps.publicacao.preco.agendador).toBe(h.preco);
    expect(deps.publicacao.estoque.agendador).toBe(h.estoque);
    expect(criarAgendadorPrecoLiDoAmbiente).toHaveBeenCalledTimes(1);
    expect(criarAgendadorEstoqueLiDoAmbiente).toHaveBeenCalledTimes(1);
  });

  it('the send runs a publish makes carry this task’s registro and start', () => {
    const registro = { tentativa: 2, idTarefa: 'tarefa-2' };
    const deps = depsDeAnuncioLi(registro, 3_000);
    for (const run of [deps.publicacao.preco, deps.publicacao.estoque]) {
      expect(run.registro).toBe(registro);
      expect(run.inicioDaTarefaMs).toBe(3_000);
      expect(run.tentativa).toBe(2);
      expect(run.ambiente).toBe(deps.ambiente);
    }
  });

  it('the binding sets neither the last attempt nor the stock zero option: the publish does', () => {
    const deps = depsDeAnuncioLi({ tentativa: 0, idTarefa: 'tarefa-1' }, 1_000);
    expect('zeroSeNuncaTeveEstoque' in deps.publicacao.estoque).toBe(false);
    expect('zeroSeNuncaTeveEstoque' in deps.publicacao.preco).toBe(false);
    expect(deps.publicacao.preco.tentativa).toBe(0);
    expect(deps.publicacao.estoque.tentativa).toBe(0);
  });
});
