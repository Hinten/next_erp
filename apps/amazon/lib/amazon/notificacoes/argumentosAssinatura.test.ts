import { describe, expect, it } from 'vitest';
import { TIPO_NOTIFICACAO_AMAZON } from '@delfrance/integrations-amazon-sp-api';

import { ArgumentoAssinaturaInvalidoError, lerArgumentosAssinatura } from './argumentosAssinatura';

/** A synthetic ARN: a made-up account, never a real one. */
const ARN = 'arn:aws:sqs:us-east-1:000000000000:amazon-relay-notificacoes';
const BASE = ['--project', 'proj-teste', '--conta', 'conta-1', '--fila', ARN];

function recusa(argv: readonly string[]): string {
  try {
    lerArgumentosAssinatura(argv);
  } catch (err) {
    if (err instanceof ArgumentoAssinaturaInvalidoError) return err.message;
    throw err;
  }
  throw new Error('esperava uma recusa');
}

describe('lerArgumentosAssinatura', () => {
  it('reads the three required flags; a dry run of ORDER_CHANGE alone by default', () => {
    expect(lerArgumentosAssinatura(BASE)).toEqual({
      ajuda: false,
      projeto: 'proj-teste',
      integracaoId: 'conta-1',
      arnFila: ARN,
      tipos: [TIPO_NOTIFICACAO_AMAZON.pedido],
      apply: false,
    });
  });

  it('--apply and --com-feeds, in any order and the = form for values', () => {
    expect(
      lerArgumentosAssinatura([
        '--com-feeds',
        '--project=proj-teste',
        '--apply',
        '--conta=conta-1',
        `--fila=${ARN}`,
      ]),
    ).toMatchObject({
      apply: true,
      tipos: [TIPO_NOTIFICACAO_AMAZON.pedido, TIPO_NOTIFICACAO_AMAZON.resultadoFeed],
    });
  });

  it('--help anywhere wins, even beside a bad argument', () => {
    expect(lerArgumentosAssinatura(['--nada', '-h'])).toEqual({ ajuda: true });
  });

  it.each([
    ['no --project', ['--conta', 'conta-1', '--fila', ARN], /--project/],
    ['no --conta', ['--project', 'p', '--fila', ARN], /--conta/],
    ['no --fila', ['--project', 'p', '--conta', 'conta-1'], /--fila/],
    ['a repeated flag', [...BASE, '--apply', '--apply'], /mais de uma vez/],
    ['a repeated value', [...BASE, '--conta', 'conta-2'], /mais de uma vez/],
    ['a value on --apply', [...BASE, '--apply=1'], /não recebe valor/],
    ['an unknown flag', [...BASE, '--vendedor', 'x'], /desconhecido/],
    ['a positional', [...BASE, 'solto'], /posicional/],
    ['a valueless flag', ['--project', '--conta', 'conta-1', '--fila', ARN], /exige um valor/],
    [
      'a conta id outside the grammar',
      ['--project', 'p', '--conta', 'a/b', '--fila', ARN],
      /gramática/,
    ],
  ])('refuses %s', (_c, argv, mensagem) => {
    expect(recusa(argv)).toMatch(mensagem);
  });

  it.each([
    ['a FIFO queue', `${ARN}.fifo`],
    ['a trailing space', `${ARN} `],
    [
      'the queue URL instead of the ARN',
      'https://sqs.us-east-1.amazonaws.com/000000000000/amazon-relay-notificacoes',
    ],
    ['an 11-digit account', 'arn:aws:sqs:us-east-1:00000000000:amazon-relay-notificacoes'],
  ])('NEAR-MISS: refuses %s as --fila, never "fixes" it', (_c, arn) => {
    expect(recusa(['--project', 'p', '--conta', 'conta-1', '--fila', arn])).toMatch(/--fila/);
  });

  it('the DLQ ARN passes the GRAMMAR here: the queue-name decision is the W5 module’s', () => {
    const dlq = `${ARN}-dlq`;
    expect(
      lerArgumentosAssinatura(['--project', 'p', '--conta', 'conta-1', '--fila', dlq]),
    ).toMatchObject({
      arnFila: dlq,
    });
  });
});
