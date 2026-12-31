import { expect, it } from 'vitest';
import { ArgumentoError, escolherCasos, lerArgumentos, montarVariantes } from './argumentos';
import { CASOS } from './casos';

const CREDENCIAL = ['--project', 'p', '--service-account', 'sa.json'];

it('needs no credential to show the plan', () => {
  expect(lerArgumentos([])).toMatchObject({
    credencial: null,
    prompt: 'padrao',
    repetir: 3,
    enviar: false,
  });
});

it.each([
  [['--enviar']],
  [['--project', 'p']],
  [['--service-account', 'sa.json']],
  [['--prompt', 'rascunho']],
  [['--prompt', 'meu']],
  [['--raciocinio', 'enorme']],
  [['--repetir', '0']],
  [['--repetir', '1.5']],
  [['--nao-existe']],
  [[...CREDENCIAL, '--conversas', 'x.jsonl']],
  [[...CREDENCIAL, '--conta', 'c1']],
])('refuses %j', (argv) => {
  expect(() => lerArgumentos(argv)).toThrow(ArgumentoError);
});

it('crosses models and thinking levels, once each', () => {
  const base = { config: { modelo: 'x', raciocinio: null, temperatura: 1 }, prompt: 'P' };
  expect(montarVariantes(lerArgumentos([]), base)).toMatchObject([
    { modelo: 'x', config: { raciocinio: null, temperatura: 1 }, prompt: 'P' },
  ]);
  const args = lerArgumentos(
    '--modelo a --modelo b --modelo a --raciocinio baixo --raciocinio do-modelo'.split(' '),
  );
  expect(montarVariantes(args, base).map((v) => [v.modelo, v.config.raciocinio])).toEqual([
    ['a', 'baixo'],
    ['a', null],
    ['b', 'baixo'],
    ['b', null],
  ]);
});

it('picks cases by id', () => {
  expect(escolherCasos(CASOS, ['procon', 'total']).map((c) => c.id)).toEqual(['procon', 'total']);
  expect(escolherCasos(CASOS, null)).toBe(CASOS);
  expect(() => escolherCasos(CASOS, ['x'])).toThrow(ArgumentoError);
});
