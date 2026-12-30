/**
 * The command line of `pnpm notificacoes:assinar` (`scripts/notificacoes-assinar.ts`,
 * W5: the SQS destination and the order-notification subscription of ONE
 * conta). Pure and total: no clock, no I/O, no environment.
 *
 * `--fila` is the relay stack's `QueueArn` output, pasted as printed. Only its
 * GRAMMAR is checked here (`arnFilaSqsAmazonValido`: a standard queue, the
 * `aws` partition, a 12-digit account); whether it names the relay's SOURCE
 * queue, and not its DLQ, is the W5 module's decision
 * (`assinaturaNotificacoes.ts`), so it is tested where it is made.
 *
 * An unknown, repeated, valueless or positional argument refuses the run
 * before anything is read; `--help` anywhere wins.
 */
import {
  TIPO_NOTIFICACAO_AMAZON,
  type TipoNotificacaoAmazon,
  arnFilaSqsAmazonValido,
} from '@delfrance/integrations-amazon-sp-api';

import { idDeContaValido } from '../core/idConta';

export class ArgumentoAssinaturaInvalidoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArgumentoAssinaturaInvalidoError';
  }
}

export type ArgumentosAssinatura =
  | { readonly ajuda: true }
  | {
      readonly ajuda: false;
      /** `--project <id>`, REQUIRED and never inferred. */
      readonly projeto: string;
      /** `--conta <integracaoId>`, REQUIRED: one conta per run. */
      readonly integracaoId: string;
      /** `--fila <QueueArn>`, REQUIRED: the relay stack's output, exactly as printed. */
      readonly arnFila: string;
      /**
       * The notification types to subscribe: always `ORDER_CHANGE`; with
       * `--com-feeds`, also `FEED_PROCESSING_FINISHED` (the feed wake-up).
       */
      readonly tipos: readonly TipoNotificacaoAmazon[];
      /** `--apply`: create what is missing. Absent ⇒ dry run (read and print the plan). */
      readonly apply: boolean;
    };

const COM_VALOR = new Set(['--project', '--conta', '--fila']);
const SEM_VALOR = new Set(['--apply', '--com-feeds']);
const AJUDA = new Set(['--help', '-h']);

export function lerArgumentosAssinatura(argv: readonly string[]): ArgumentosAssinatura {
  if (argv.some((a) => AJUDA.has(a))) return { ajuda: true };

  const valores = new Map<string, string>();
  const chaves = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const igual = arg.indexOf('=');
    const flag = arg.startsWith('--') && igual > 0 ? arg.slice(0, igual) : arg;
    if (SEM_VALOR.has(flag)) {
      if (igual > 0) throw new ArgumentoAssinaturaInvalidoError(`${flag} não recebe valor.`);
      if (chaves.has(flag)) {
        throw new ArgumentoAssinaturaInvalidoError(`${flag} informado mais de uma vez.`);
      }
      chaves.add(flag);
      continue;
    }
    if (!COM_VALOR.has(flag)) {
      throw new ArgumentoAssinaturaInvalidoError(
        arg.startsWith('-')
          ? `Argumento desconhecido: ${arg}`
          : 'Argumento posicional não aceito. Use --project, --conta e --fila.',
      );
    }
    let valor: string | undefined;
    if (igual > 0) valor = arg.slice(igual + 1);
    else {
      valor = argv[i + 1];
      i += 1;
    }
    if (valor === undefined || valor === '' || valor.startsWith('--')) {
      throw new ArgumentoAssinaturaInvalidoError(`${flag} exige um valor.`);
    }
    if (valores.has(flag)) {
      throw new ArgumentoAssinaturaInvalidoError(`${flag} informado mais de uma vez.`);
    }
    valores.set(flag, valor);
  }

  const projeto = valores.get('--project');
  if (projeto === undefined) {
    throw new ArgumentoAssinaturaInvalidoError(
      '--project <id> é obrigatório. Este script nunca adivinha o projeto de destino.',
    );
  }
  const integracaoId = valores.get('--conta');
  if (integracaoId === undefined) {
    throw new ArgumentoAssinaturaInvalidoError('--conta <integracaoId> é obrigatório.');
  }
  if (!idDeContaValido(integracaoId)) {
    throw new ArgumentoAssinaturaInvalidoError(
      '--conta está fora da gramática de um id de integração.',
    );
  }
  const arnFila = valores.get('--fila');
  if (arnFila === undefined) {
    throw new ArgumentoAssinaturaInvalidoError(
      '--fila <QueueArn> é obrigatório: a saída QueueArn da stack do relay.',
    );
  }
  // Exactly as pasted: a stray space or a `.fifo` queue is refused, never fixed.
  if (!arnFilaSqsAmazonValido(arnFila)) {
    throw new ArgumentoAssinaturaInvalidoError(
      '--fila precisa ser o ARN de uma fila SQS padrão (arn:aws:sqs:<região>:<conta>:<nome>), ' +
        'exatamente como a saída QueueArn da stack mostra.',
    );
  }
  const tipos: TipoNotificacaoAmazon[] = [TIPO_NOTIFICACAO_AMAZON.pedido];
  if (chaves.has('--com-feeds')) tipos.push(TIPO_NOTIFICACAO_AMAZON.resultadoFeed);
  return { ajuda: false, projeto, integracaoId, arnFila, tipos, apply: chaves.has('--apply') };
}

export const USAGE_ASSINATURA_NOTIFICACOES_AMAZON = [
  'W5: cria o destino SQS da Amazon (a fila do relay) e a assinatura ORDER_CHANGE de UMA conta.',
  'Sem --apply, só lê o que existe na Amazon e mostra o que criaria. Nada é criado.',
  '',
  'Uso (a partir da raiz do repositório):',
  '  pnpm --filter @delfrance/amazon-app notificacoes:assinar --project <project-id> --conta <integracaoId> --fila <QueueArn> [--com-feeds] [--apply]',
  '',
  '  --project <project-id>    obrigatório; precisa ser o projeto da service account',
  '  --conta <integracaoId>    obrigatório; a conta Amazon do ERP, já conectada',
  '  --fila <QueueArn>         obrigatório; a saída QueueArn da stack AmazonRelay (a fila de origem, nunca a DLQ)',
  '  --com-feeds               também assina FEED_PROCESSING_FINISHED (o aviso de feed processado)',
  '  --apply                   cria o que falta e confere; sem ele, só lê',
  '  --help, -h                esta ajuda',
  '',
  'Precisa, só no shell: AMAZON_CHAMADAS=on, AMAZON_LWA_CLIENT_ID e AMAZON_LWA_CLIENT_SECRET.',
  'Leia scripts/notificacoes-assinar.README.md antes de rodar.',
].join('\n');
