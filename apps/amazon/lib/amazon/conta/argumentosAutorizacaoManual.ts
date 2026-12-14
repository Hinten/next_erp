/**
 * The command line of `pnpm conta:autorizacao-manual` (`scripts/conta-autorizacao-manual.ts`,
 * the self-authorization of a PRIVATE app's conta). Pure and total: no clock,
 * no I/O, no environment.
 *
 * ⚠️ The REFRESH TOKEN is never an argument. It is read from a hidden prompt
 * (`segredoOculto.ts`), so it never lands in the shell history, a process
 * listing or a CI log. A value that LOOKS like an LWA refresh token anywhere in
 * argv refuses the run with a message saying so ({@link pareceRefreshToken}):
 * by then it already sits in the history, and the operator must know to revoke
 * that authorization.
 *
 * An unknown, repeated, valueless or positional argument refuses the run
 * before any credential is read; `--help` anywhere wins.
 */
import { skuBuscavelAmazon } from '@delfrance/integrations-amazon-sp-api';
import { sellingPartnerIdValido } from '@delfrance/schemas';

import { idDeContaValido } from '../core/idConta';

export class ArgumentoAutorizacaoManualInvalidoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArgumentoAutorizacaoManualInvalidoError';
  }
}

export type ArgumentosAutorizacaoManual =
  | { readonly ajuda: true }
  | {
      readonly ajuda: false;
      /** `--project <id>`, REQUIRED and never inferred. */
      readonly projeto: string;
      /** `--conta <integracaoId>`, REQUIRED: one conta per run. */
      readonly integracaoId: string;
      /**
       * `--vendedor <merchantToken>`, REQUIRED: Seller Central → Settings →
       * Account Info → Your Merchant Token. Exactly as typed — never trimmed
       * or folded (the guard compares exactly).
       */
      readonly sellingPartnerId: string;
      /**
       * `--sku <sku>`, optional: one SKU the seller HAS on Amazon.com.br. When
       * given, one listings search under `--vendedor` must find it, or nothing
       * is written — the only read that can corroborate the seller id.
       */
      readonly sku: string | null;
      /** `--apply`: write. Absent ⇒ dry run (validate and print the plan). */
      readonly apply: boolean;
    };

const COM_VALOR = new Set(['--project', '--conta', '--vendedor', '--sku']);
const SEM_VALOR = new Set(['--apply']);
const AJUDA = new Set(['--help', '-h']);

/**
 * Whether an argument looks like an LWA refresh token (`Atzr|…`). A heuristic
 * on purpose: it only decides which refusal message is shown, never what is
 * accepted (any `|` is outside every grammar below anyway).
 */
export function pareceRefreshToken(arg: string): boolean {
  return /atzr\|/i.test(arg);
}

export const MENSAGEM_TOKEN_NA_LINHA_DE_COMANDO =
  'Parece que um refresh token foi passado na linha de comando. Ele NUNCA é um argumento: ' +
  'o script o pede num prompt oculto. Esse token agora está no histórico do shell — revogue ' +
  'essa autoautorização no Seller Central (Apps e serviços → Desenvolver apps → Gerenciar ' +
  'autorizações) e gere outra.';

export function lerArgumentosAutorizacaoManual(
  argv: readonly string[],
): ArgumentosAutorizacaoManual {
  if (argv.some(pareceRefreshToken)) {
    throw new ArgumentoAutorizacaoManualInvalidoError(MENSAGEM_TOKEN_NA_LINHA_DE_COMANDO);
  }
  if (argv.some((a) => AJUDA.has(a))) return { ajuda: true };

  const valores = new Map<string, string>();
  let apply = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const igual = arg.indexOf('=');
    const flag = arg.startsWith('--') && igual > 0 ? arg.slice(0, igual) : arg;
    if (SEM_VALOR.has(flag)) {
      if (igual > 0) throw new ArgumentoAutorizacaoManualInvalidoError(`${flag} não recebe valor.`);
      if (apply)
        throw new ArgumentoAutorizacaoManualInvalidoError(`${flag} informado mais de uma vez.`);
      apply = true;
      continue;
    }
    if (!COM_VALOR.has(flag)) {
      throw new ArgumentoAutorizacaoManualInvalidoError(
        arg.startsWith('-')
          ? `Argumento desconhecido: ${arg}`
          : 'Argumento posicional não aceito. Use --project, --conta, --vendedor e, se quiser, --sku.',
      );
    }
    let valor: string | undefined;
    if (igual > 0) valor = arg.slice(igual + 1);
    else {
      valor = argv[i + 1];
      i += 1;
    }
    if (valor === undefined || valor === '' || valor.startsWith('--')) {
      throw new ArgumentoAutorizacaoManualInvalidoError(`${flag} exige um valor.`);
    }
    if (valores.has(flag)) {
      throw new ArgumentoAutorizacaoManualInvalidoError(`${flag} informado mais de uma vez.`);
    }
    valores.set(flag, valor);
  }

  const projeto = valores.get('--project');
  if (projeto === undefined) {
    throw new ArgumentoAutorizacaoManualInvalidoError(
      '--project <id> é obrigatório. Este script nunca adivinha o projeto de destino.',
    );
  }
  const integracaoId = valores.get('--conta');
  if (integracaoId === undefined) {
    throw new ArgumentoAutorizacaoManualInvalidoError('--conta <integracaoId> é obrigatório.');
  }
  if (!idDeContaValido(integracaoId)) {
    throw new ArgumentoAutorizacaoManualInvalidoError(
      '--conta está fora da gramática de um id de integração.',
    );
  }
  const sellingPartnerId = valores.get('--vendedor');
  if (sellingPartnerId === undefined) {
    throw new ArgumentoAutorizacaoManualInvalidoError(
      '--vendedor <merchantToken> é obrigatório (Seller Central → Configurações → ' +
        'Informações da conta → Seu token de comerciante).',
    );
  }
  // Exactly as typed: a stray space is a different seller, never trimmed away.
  if (!sellingPartnerIdValido(sellingPartnerId)) {
    throw new ArgumentoAutorizacaoManualInvalidoError(
      '--vendedor precisa ser ASCII visível, sem espaços, com até o tamanho de um seller id.',
    );
  }
  const sku = valores.get('--sku') ?? null;
  if (sku !== null && !skuBuscavelAmazon(sku)) {
    throw new ArgumentoAutorizacaoManualInvalidoError(
      '--sku não é um SKU que a busca de anúncios da Amazon aceite.',
    );
  }
  return { ajuda: false, projeto, integracaoId, sellingPartnerId, sku, apply };
}

export const USAGE_AUTORIZACAO_MANUAL_AMAZON = [
  'Conecta uma conta Amazon com um refresh token AUTOAUTORIZADO (app privado: sem OAuth).',
  'Sem --apply, só valida o token na Amazon e mostra o que gravaria. Nada é gravado.',
  '',
  'Uso (a partir da raiz do repositório, num terminal interativo):',
  '  pnpm --filter @delfrance/amazon-app conta:autorizacao-manual --project <project-id> --conta <integracaoId> --vendedor <merchantToken> [--sku <sku>] [--apply]',
  '',
  '  --project <project-id>    obrigatório; precisa ser o projeto da service account',
  '  --conta <integracaoId>    obrigatório; a conta Amazon do ERP',
  '  --vendedor <token>        obrigatório; Seller Central → Configurações → Informações da conta → Seu token de comerciante',
  '  --sku <sku>               opcional; um SKU que a conta TEM na Amazon: confirma o --vendedor numa busca de anúncios',
  '  --apply                   grava; sem ele, só valida',
  '  --help, -h                esta ajuda',
  '',
  'O refresh token NUNCA vai na linha de comando: o script pede num prompt oculto.',
  'Precisa, só no shell: AMAZON_CHAMADAS=on, AMAZON_LWA_CLIENT_ID e AMAZON_LWA_CLIENT_SECRET.',
  'Leia scripts/conta-autorizacao-manual.README.md antes de rodar.',
].join('\n');
