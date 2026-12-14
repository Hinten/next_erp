/**
 * A catalogue failure the check does not know and a retry would not change: thrown, never read as
 * "look again". The catalogue answers no such failure for a list today, so its read is replaced
 * here (its own file, since the replacement covers the whole file). Every value is invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FichaAnuncioLi, anuncioLojaIntegradaSchema } from '@delfrance/schemas';

import { FakeDb, asDb } from '../testing/fakeDb';
import { cadastroPendenteLi, conferirCadastroLi } from './cadastroAnuncio';
import type { DepsAnuncioLi, EntradaComMotorLi, MotorAbertoLi } from './despachoAnuncio';

vi.mock('../catalogo/catalogo', async (original) => {
  const real = await original<Record<string, unknown>>();
  return {
    ...real,
    lerCatalogoLi: () =>
      Promise.resolve({
        tipo: 'falha',
        falha: {
          tipo: 'loja',
          classe: 'configuracao',
          status: 502,
          code: 'codigo-novo',
          mensagem: 'Uma falha nova.',
        },
      }),
  };
});

const FICHA: FichaAnuncioLi = {
  categorias: [12],
  marca: 5,
  destaque: null,
  usado: null,
  descricao: null,
};

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('cadastroAnuncioFalha.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('conferirCadastroLi — a failure that is not transient', () => {
  it('a code the check does not know ⇒ thrown, never a look', async () => {
    const doc = anuncioLojaIntegradaSchema.parse({
      contaId: 'conta-1',
      produtoId: 'prod-pai',
      acao: 'enviar',
      estado: 'executando',
      ficha: FICHA,
      cadastro: null,
    });
    const deps = {
      esperar: () => Promise.resolve(),
      registro: { escrever: () => undefined },
    } as unknown as DepsAnuncioLi;
    const e = { db: asDb(new FakeDb()), doc, deps } as unknown as EntradaComMotorLi;
    const aberto = { contexto: { conta: { nome: 'Loja Teste' } } } as unknown as MotorAbertoLi;
    await expect(
      conferirCadastroLi(e, aberto, cadastroPendenteLi(FICHA, null, null)),
    ).rejects.toThrow('codigo-novo');
  });
});
