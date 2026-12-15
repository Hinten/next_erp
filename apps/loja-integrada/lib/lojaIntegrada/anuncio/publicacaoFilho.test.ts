import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import type { MotivoDryRunLi } from '../core/valvulas';
import type {
  MotivoDescarteEstoqueLi,
  MotivoPuloEstoqueLi,
  ResultadoEstoqueLi,
} from '../estoque/processarEstoque';
import type {
  MotivoDescartePrecoLi,
  MotivoPuloPrecoLi,
  ResultadoPrecoLi,
} from '../preco/processarPreco';
import {
  type DesfechoDaPublicacaoLi,
  desfechoDoEstoqueLi,
  desfechoDoPrecoLi,
} from './publicacaoFilho';

// Per file: nothing here may reach the global `fetch` (the maps are pure).
beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('publicacaoFilho.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** A step result as one word: `feito`, `olhar`, or `nao-chegou <the message motive>`. */
const ler = (d: DesfechoDaPublicacaoLi): string =>
  d.kind === 'nao-chegou' ? `nao-chegou ${d.motivo}` : d.kind;

/** Every entry of a table whose keys the `satisfies` below makes exhaustive. */
const linhas = <K extends string>(t: Readonly<Record<K, string>>) =>
  Object.entries(t) as [K, string][];

const NAO_ENVIADO = {
  valvula: 'nao-chegou desligado',
  'sem-canario': 'nao-chegou desligado',
  'fora-do-canario': 'nao-chegou desligado',
  'alvo-invalido': 'nao-chegou vinculo',
} satisfies Record<MotivoDryRunLi, string>;

const PRECO_PULADO = {
  'conta-inexistente': 'nao-chegou conta',
  'conta-inativa': 'nao-chegou conta',
  'sem-tabela': 'nao-chegou sem-tabela',
  'tabela-mudou': 'nao-chegou conta-mudou',
  'produto-inexistente': 'nao-chegou vinculo',
  'sem-vinculo': 'nao-chegou vinculo',
  pai: 'nao-chegou vinculo',
  'nao-suportado': 'nao-chegou vinculo',
  'vinculo-ambiguo': 'nao-chegou vinculo',
  retido: 'nao-chegou sem-preco-no-erp',
  'vinculo-duplicado': 'nao-chegou vinculo',
  'alvo-invalido': 'nao-chegou vinculo',
} satisfies Record<MotivoPuloPrecoLi, string>;

const PRECO_DESCARTADO = {
  'chamadas-desligadas': 'nao-chegou chamadas-desligadas',
  'conta-inexistente': 'nao-chegou conta',
  'conta-inativa': 'nao-chegou conta',
  'credencial-ausente': 'nao-chegou credencial',
  'credencial-invalida': 'nao-chegou credencial',
  'conta-parada': 'nao-chegou credencial',
  ausente: 'olhar',
  'linha-divergente': 'nao-chegou vinculo',
  'nao-e-variacao': 'nao-chegou vinculo',
  removido: 'nao-chegou removido-ou-bloqueado',
  bloqueado: 'nao-chegou removido-ou-bloqueado',
  'guarda-ilegivel': 'nao-chegou leitura',
  'sob-consulta-ilegivel': 'nao-chegou leitura',
  'atual-ilegivel': 'nao-chegou leitura',
  'leitura-ilegivel': 'nao-chegou leitura',
  'leitura-recusada': 'nao-chegou leitura',
  'sem-restauracao': 'nao-chegou sem-copia',
} satisfies Record<MotivoDescartePrecoLi, string>;

const ESTOQUE_PULADO = {
  'conta-inexistente': 'nao-chegou conta',
  'conta-inativa': 'nao-chegou conta',
  'conta-sem-deposito': 'nao-chegou sem-deposito',
  'deposito-mudou': 'nao-chegou conta-mudou',
  'produto-inexistente': 'nao-chegou vinculo',
  'sem-vinculo': 'nao-chegou vinculo',
  pai: 'nao-chegou vinculo',
  'nao-suportado': 'nao-chegou vinculo',
  'vinculo-ambiguo': 'nao-chegou vinculo',
  paridade: 'nao-chegou estoque-indeciso',
  retido: 'nao-chegou estoque-indeciso',
  'estoque-ambiguo': 'nao-chegou estoque-indeciso',
  'vinculo-duplicado': 'nao-chegou vinculo',
  'alvo-invalido': 'nao-chegou vinculo',
} satisfies Record<MotivoPuloEstoqueLi, string>;

const ESTOQUE_DESCARTADO = {
  'chamadas-desligadas': 'nao-chegou chamadas-desligadas',
  'conta-inexistente': 'nao-chegou conta',
  'conta-inativa': 'nao-chegou conta',
  'credencial-ausente': 'nao-chegou credencial',
  'credencial-invalida': 'nao-chegou credencial',
  'conta-parada': 'nao-chegou credencial',
  ausente: 'olhar',
  'linha-divergente': 'nao-chegou vinculo',
  'leitura-ilegivel': 'nao-chegou leitura',
  'leitura-recusada': 'nao-chegou leitura',
  'reserva-ilegivel': 'nao-chegou leitura',
  'sem-restauracao': 'nao-chegou sem-copia',
} satisfies Record<MotivoDescarteEstoqueLi, string>;

/** Every price answer whose kind carries no motive, with what the step makes of it. */
const PRECO_SEM_MOTIVO = [
  [{ kind: 'refletido' }, 'feito'],
  [{ kind: 'escrito', seguimento: 'nenhum' }, 'feito'],
  [{ kind: 'escrito', seguimento: 'enfileirado' }, 'feito'],
  [{ kind: 'escrito', seguimento: 'tarefas-desligadas' }, 'feito'],
  [{ kind: 'desligado' }, 'nao-chegou desligado'],
  [{ kind: 'forma-invalida' }, 'nao-chegou configuracao'],
  [{ kind: 'recusado', status: 400 }, 'nao-chegou recusado'],
] as const satisfies readonly (readonly [ResultadoPrecoLi, string])[];

/** The price answers no publish's run can give. */
const PRECO_IMPOSSIVEL = [
  { kind: 'escrito', seguimento: 'sem-seguimento' },
  { kind: 'escrito-lote' },
  { kind: 'payload-invalido' },
  { kind: 'nao-baixado', folhas: [] },
] as const satisfies readonly ResultadoPrecoLi[];

const ESTOQUE_SEM_MOTIVO = [
  [{ kind: 'refletido' }, 'feito'],
  [{ kind: 'escrito', seguimento: 'nenhum' }, 'feito'],
  [{ kind: 'escrito', seguimento: 'enfileirado' }, 'olhar'],
  [{ kind: 'escrito', seguimento: 'tarefas-desligadas' }, 'olhar'],
  [{ kind: 'desligado' }, 'nao-chegou desligado'],
  [{ kind: 'teto-invalido' }, 'nao-chegou configuracao'],
  [{ kind: 'recusado', status: 400 }, 'nao-chegou recusado'],
] as const satisfies readonly (readonly [ResultadoEstoqueLi, string])[];

const ESTOQUE_IMPOSSIVEL = [
  { kind: 'escrito', seguimento: 'sem-seguimento' },
  { kind: 'escrito-lote' },
  { kind: 'payload-invalido' },
] as const satisfies readonly ResultadoEstoqueLi[];

describe('the lists below name every answer a run can give', () => {
  it('every price kind is in a list (checked at compile time)', () => {
    type Listados =
      | (typeof PRECO_SEM_MOTIVO)[number][0]['kind']
      | (typeof PRECO_IMPOSSIVEL)[number]['kind']
      | 'nao-enviado'
      | 'pulado'
      | 'descartado';
    expectTypeOf<Exclude<ResultadoPrecoLi['kind'], Listados>>().toBeNever();
  });

  it('every stock kind is in a list (checked at compile time)', () => {
    type Listados =
      | (typeof ESTOQUE_SEM_MOTIVO)[number][0]['kind']
      | (typeof ESTOQUE_IMPOSSIVEL)[number]['kind']
      | 'nao-enviado'
      | 'pulado'
      | 'descartado';
    expectTypeOf<Exclude<ResultadoEstoqueLi['kind'], Listados>>().toBeNever();
  });
});

describe('desfechoDoPrecoLi: the price run’s answer, as the step reads it', () => {
  it.each(PRECO_SEM_MOTIVO)('%o ⇒ %s', (r, esperado) => {
    expect(ler(desfechoDoPrecoLi(r))).toBe(esperado);
  });

  it.each(linhas(NAO_ENVIADO))('nao-enviado %s ⇒ %s', (motivo, esperado) => {
    expect(ler(desfechoDoPrecoLi({ kind: 'nao-enviado', motivo }))).toBe(esperado);
  });

  it.each(linhas(PRECO_PULADO))('pulado %s ⇒ %s', (motivo, esperado) => {
    expect(ler(desfechoDoPrecoLi({ kind: 'pulado', motivo }))).toBe(esperado);
  });

  it.each(linhas(PRECO_DESCARTADO))('descartado %s ⇒ %s', (motivo, esperado) => {
    expect(ler(desfechoDoPrecoLi({ kind: 'descartado', motivo }))).toBe(esperado);
  });

  it.each(PRECO_IMPOSSIVEL)('%o ⇒ TypeError', (r) => {
    expect(() => desfechoDoPrecoLi(r)).toThrow(TypeError);
  });
});

describe('desfechoDoEstoqueLi: the stock run’s answer, as the step reads it', () => {
  it.each(ESTOQUE_SEM_MOTIVO)('%o ⇒ %s', (r, esperado) => {
    expect(ler(desfechoDoEstoqueLi(r))).toBe(esperado);
  });

  it.each(linhas(NAO_ENVIADO))('nao-enviado %s ⇒ %s', (motivo, esperado) => {
    expect(ler(desfechoDoEstoqueLi({ kind: 'nao-enviado', motivo }))).toBe(esperado);
  });

  it.each(linhas(ESTOQUE_PULADO))('pulado %s ⇒ %s', (motivo, esperado) => {
    expect(ler(desfechoDoEstoqueLi({ kind: 'pulado', motivo }))).toBe(esperado);
  });

  it.each(linhas(ESTOQUE_DESCARTADO))('descartado %s ⇒ %s', (motivo, esperado) => {
    expect(ler(desfechoDoEstoqueLi({ kind: 'descartado', motivo }))).toBe(esperado);
  });

  it.each(ESTOQUE_IMPOSSIVEL)('%o ⇒ TypeError', (r) => {
    expect(() => desfechoDoEstoqueLi(r)).toThrow(TypeError);
  });
});

describe('near-misses between the two maps and within each', () => {
  it('a price read back differently is done; a stock one is a look; read back as written, both are done', () => {
    const enfileirado = { kind: 'escrito', seguimento: 'enfileirado' } as const;
    const nenhum = { kind: 'escrito', seguimento: 'nenhum' } as const;
    expect(ler(desfechoDoPrecoLi(enfileirado))).toBe('feito');
    expect(ler(desfechoDoEstoqueLi(enfileirado))).toBe('olhar');
    expect(ler(desfechoDoEstoqueLi(nenhum))).toBe('feito');
  });

  it('outside the canary is "desligado"; a target the decision cannot read is "vinculo"', () => {
    const fora = { kind: 'nao-enviado', motivo: 'fora-do-canario' } as const;
    const alvo = { kind: 'nao-enviado', motivo: 'alvo-invalido' } as const;
    expect(ler(desfechoDoPrecoLi(fora))).toBe('nao-chegou desligado');
    expect(ler(desfechoDoPrecoLi(alvo))).toBe('nao-chegou vinculo');
  });

  it('a row not found is a look; a product removed in the store ends the job', () => {
    expect(ler(desfechoDoPrecoLi({ kind: 'descartado', motivo: 'ausente' }))).toBe('olhar');
    expect(ler(desfechoDoPrecoLi({ kind: 'descartado', motivo: 'removido' }))).toBe(
      'nao-chegou removido-ou-bloqueado',
    );
  });

  it('a held price is "no price in the ERP"; a held stock is "stock undecided"', () => {
    expect(ler(desfechoDoPrecoLi({ kind: 'pulado', motivo: 'retido' }))).toBe(
      'nao-chegou sem-preco-no-erp',
    );
    expect(ler(desfechoDoEstoqueLi({ kind: 'pulado', motivo: 'retido' }))).toBe(
      'nao-chegou estoque-indeciso',
    );
  });

  it('no restore copy is its own motive, never a read the store refused', () => {
    const semCopia = { kind: 'descartado', motivo: 'sem-restauracao' } as const;
    const ilegivel = { kind: 'descartado', motivo: 'leitura-ilegivel' } as const;
    expect(ler(desfechoDoPrecoLi(semCopia))).toBe('nao-chegou sem-copia');
    expect(ler(desfechoDoEstoqueLi(semCopia))).toBe('nao-chegou sem-copia');
    expect(ler(desfechoDoPrecoLi(ilegivel))).toBe('nao-chegou leitura');
  });
});
