import { describe, expect, it } from 'vitest';

import { ArgumentoInvalidoError, lerArgumentos } from './argumentos';

const base = ['--project', 'p1'];

describe('lerArgumentos', () => {
  it('parses each phase, dry-run by default', () => {
    expect(lerArgumentos([...base, '--fase', 'censo'])).toEqual({
      fase: 'censo',
      projeto: 'p1',
      apply: false,
      contas: null,
      catalogo: true,
    });
    expect(
      lerArgumentos([
        ...base,
        '--fase=reparar',
        '--plano',
        'out/c.jsonl',
        '--conta',
        'a',
        '--conta=b',
      ]),
    ).toEqual({
      fase: 'reparar',
      projeto: 'p1',
      apply: false,
      contas: ['a', 'b'],
      plano: 'out/c.jsonl',
    });
    expect(
      lerArgumentos([
        ...base,
        '--fase',
        'reenviar',
        '--alvos',
        'r.jsonl',
        '--somente-falhas',
        '--apply',
      ]),
    ).toMatchObject({ fase: 'reenviar', apply: true, alvos: 'r.jsonl', somenteFalhas: true });
    expect(
      lerArgumentos([
        ...base,
        '--fase',
        'restaurar',
        '--pre-imagens',
        'p.jsonl',
        '--unidade',
        'c|MLB1',
      ]),
    ).toMatchObject({ fase: 'restaurar', apply: false, preImagens: 'p.jsonl', unidade: 'c|MLB1' });
    expect(lerArgumentos([...base, '--fase', 'censo', '--sem-catalogo'])).toMatchObject({
      catalogo: false,
    });
  });

  it.each([
    ['no --project', ['--fase', 'censo']],
    ['an empty --project', ['--project', '', '--fase', 'censo']],
    ['--project followed by a flag', ['--project', '--fase', 'censo']],
    ['no --fase', [...base]],
    ['an unknown phase', [...base, '--fase', 'tudo']],
    ['--apply on the census', [...base, '--fase', 'censo', '--apply']],
    ['reparar without its plan', [...base, '--fase', 'reparar', '--apply']],
    ['reenviar without its targets', [...base, '--fase', 'reenviar']],
    ['restaurar without its pre-images', [...base, '--fase', 'restaurar']],
    ['a flag of another phase', [...base, '--fase', 'censo', '--plano', 'x']],
    ['an unknown flag', [...base, '--fase', 'censo', '--force']],
    ['a value on a boolean flag', [...base, '--fase', 'reparar', '--plano', 'x', '--apply=yes']],
    ['a repeated single-value flag', [...base, '--project', 'p2', '--fase', 'censo']],
  ])('refuses %s before reading any credential', (_name, argv) => {
    expect(() => lerArgumentos(argv)).toThrow(ArgumentoInvalidoError);
  });
});
