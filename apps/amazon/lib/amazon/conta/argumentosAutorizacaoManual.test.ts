import { describe, expect, it } from 'vitest';

import { SPID_A } from '../testing/fixtures';
import {
  ArgumentoAutorizacaoManualInvalidoError,
  MENSAGEM_TOKEN_NA_LINHA_DE_COMANDO,
  lerArgumentosAutorizacaoManual,
  pareceRefreshToken,
} from './argumentosAutorizacaoManual';

const BASE = ['--project', 'proj-teste', '--conta', 'conta-1', '--vendedor', SPID_A];

/*
 * The LWA refresh-token prefix, assembled at run time: no source line carries an
 * Amazon-shaped secret, so neither a reader nor a secret scanner mistakes a test
 * value for a credential (the package's `mockFetch.ts` convention).
 */
const PREFIXO = ['At', 'zr', '|'].join('');

function recusa(argv: readonly string[]): string {
  try {
    lerArgumentosAutorizacaoManual(argv);
  } catch (err) {
    if (err instanceof ArgumentoAutorizacaoManualInvalidoError) return err.message;
    throw err;
  }
  throw new Error('esperava uma recusa');
}

describe('lerArgumentosAutorizacaoManual', () => {
  it('reads the three required flags; a dry run without --sku by default', () => {
    expect(lerArgumentosAutorizacaoManual(BASE)).toEqual({
      ajuda: false,
      projeto: 'proj-teste',
      integracaoId: 'conta-1',
      sellingPartnerId: SPID_A,
      sku: null,
      apply: false,
    });
  });

  it('accepts the `--flag=value` form, --sku and --apply, in any order', () => {
    expect(
      lerArgumentosAutorizacaoManual([
        '--apply',
        `--vendedor=${SPID_A}`,
        '--sku=SKU-TESTE-1',
        '--conta=conta-1',
        '--project=proj-teste',
      ]),
    ).toMatchObject({ sku: 'SKU-TESTE-1', apply: true, sellingPartnerId: SPID_A });
  });

  it('--help anywhere wins', () => {
    expect(lerArgumentosAutorizacaoManual(['--conta', 'x', '-h'])).toEqual({ ajuda: true });
    expect(lerArgumentosAutorizacaoManual(['--help'])).toEqual({ ajuda: true });
  });

  it.each([
    [['--conta', 'conta-1', '--vendedor', SPID_A], '--project'],
    [['--project', 'p', '--vendedor', SPID_A], '--conta'],
    [['--project', 'p', '--conta', 'conta-1'], '--vendedor'],
  ])('a missing required flag is refused: %j', (argv, flag) => {
    expect(recusa(argv)).toContain(flag);
  });

  it('refuses an unknown flag, a positional, a repeated flag and a valueless one', () => {
    expect(recusa([...BASE, '--token', 'x'])).toContain('desconhecido');
    expect(recusa([...BASE, 'extra'])).toContain('posicional');
    expect(recusa([...BASE, '--conta', 'conta-2'])).toContain('mais de uma vez');
    expect(recusa([...BASE, '--apply', '--apply'])).toContain('mais de uma vez');
    expect(recusa([...BASE, '--sku'])).toContain('exige um valor');
    expect(recusa([...BASE, '--sku', '--apply'])).toContain('exige um valor');
    expect(recusa([...BASE, '--sku='])).toContain('exige um valor');
    expect(recusa([...BASE, '--apply=sim'])).toContain('não recebe valor');
  });

  it('refuses a conta id outside the grammar', () => {
    expect(recusa(['--project', 'p', '--conta', 'a/b', '--vendedor', SPID_A])).toContain('--conta');
  });

  it('takes the seller id EXACTLY as typed: an edge space is refused, never trimmed', () => {
    expect(recusa(['--project', 'p', '--conta', 'conta-1', '--vendedor', ` ${SPID_A}`])).toContain(
      '--vendedor',
    );
    expect(
      lerArgumentosAutorizacaoManual(['--project', 'p', '--conta', 'conta-1', '--vendedor', 'ax1'])
        .ajuda,
    ).toBe(false);
  });

  it('refuses a SKU the listings search cannot carry (a comma, a space)', () => {
    expect(recusa([...BASE, '--sku', 'A,B'])).toContain('--sku');
    expect(recusa([...BASE, '--sku', 'A B'])).toContain('--sku');
  });

  it('a value that LOOKS like a refresh token refuses the run, even beside --help, and says to revoke it', () => {
    expect(recusa([...BASE, '--sku', `${PREFIXO}TESTE-sintetico`])).toBe(
      MENSAGEM_TOKEN_NA_LINHA_DE_COMANDO,
    );
    expect(recusa(['--help', `${PREFIXO.toLowerCase()}x`])).toBe(
      MENSAGEM_TOKEN_NA_LINHA_DE_COMANDO,
    );
    expect(MENSAGEM_TOKEN_NA_LINHA_DE_COMANDO).toContain('revogue');
  });

  it('the refusal message never echoes the token itself', () => {
    expect(recusa([...BASE, '--sku', `${PREFIXO}TESTE-SEGREDO`])).not.toContain('SEGREDO');
  });
});

describe('pareceRefreshToken', () => {
  it('matches the LWA prefix in any case, and near-misses do not', () => {
    expect(pareceRefreshToken(`${PREFIXO}abc`)).toBe(true);
    expect(pareceRefreshToken(`--sku=${PREFIXO.toUpperCase()}abc`)).toBe(true);
    expect(pareceRefreshToken(`${PREFIXO.replace('|', '-')}abc`)).toBe(false);
    expect(pareceRefreshToken(`${PREFIXO.replace('r', '')}abc`)).toBe(false);
  });
});
