/**
 * `pnpm conta:autorizacao-manual` — connect ONE Amazon conta with a
 * SELF-AUTHORIZED refresh token (a private SP-API app has no OAuth redirect, so
 * the panel's "Conectar" cannot finish: Amazon answers MD9100).
 *
 * Thin by design: argv, the project check, the hidden prompt, the printing and
 * the evidence file. Every decision lives in
 * `lib/amazon/conta/autorizacaoManual.ts` (read its header), and the write is
 * the OAuth callback's own (`lib/amazon/conta/gravarAutorizacao.ts`).
 *
 * A dry run by default: the token is validated at Amazon and the plan printed,
 * nothing written. `--apply` writes. Re-running is safe: the same token, already
 * stored, writes nothing.
 *
 * The runbook, with the commands: `scripts/conta-autorizacao-manual.README.md`.
 *
 * ⚠️ The refresh token is read from a hidden prompt — never argv, never the
 * environment — and is never printed, logged or kept anywhere but the
 * credential document. Errors print their class and code, never a message.
 */
import { resolve } from 'node:path';
import type { Firestore } from 'firebase-admin/firestore';
import { ProjetoDaCredencialError, abrirEvidenciaJsonl } from '@delfrance/data/admin/cli';

import {
  ArgumentoAutorizacaoManualInvalidoError,
  type ArgumentosAutorizacaoManual,
  USAGE_AUTORIZACAO_MANUAL_AMAZON,
  lerArgumentosAutorizacaoManual,
} from '../lib/amazon/conta/argumentosAutorizacaoManual';
import { executarAutorizacaoManualAmazon } from '../lib/amazon/conta/autorizacaoManual';
import {
  evidenciaDoResultado,
  linhasDoEstado,
  linhasDoResultado,
  resultadoOk,
} from '../lib/amazon/conta/relatorioAutorizacaoManual';
import { SegredoNaoLidoError, lerSegredoOculto } from '../lib/amazon/conta/segredoOculto';
import { LOGGER_STDOUT_AMAZON } from '../lib/amazon/core/log';
import { getAdminFirestoreDoProjeto } from '../lib/firebase/admin';

const PREFIXO = '[conta:autorizacao-manual]';

function escrever(linha: string): void {
  process.stdout.write(`${linha}\n`);
}

/** An error as it may be printed: its class name and gRPC/Node code, never its message. */
function resumoDoErro(err: unknown): string {
  if (typeof err !== 'object' || err === null) return typeof err;
  const { name, code } = err as { name?: unknown; code?: unknown };
  const classe = typeof name === 'string' ? name : 'objeto';
  return typeof code === 'string' || typeof code === 'number'
    ? `${classe} (code ${String(code)})`
    : classe;
}

process.setUncaughtExceptionCaptureCallback((err) => {
  process.stderr.write(`${PREFIXO} erro inesperado: ${resumoDoErro(err)}\n`);
  process.exit(70);
});

const MOTIVO_PROMPT: Readonly<Record<SegredoNaoLidoError['motivo'], string>> = {
  'sem-terminal':
    'rode num terminal interativo: o token só é lido de um prompt oculto, nunca de um pipe.',
  cancelado: 'cancelado.',
  vazio: 'nada foi colado.',
  'fim-da-entrada': 'a entrada terminou antes do Enter.',
};

async function main(): Promise<number> {
  let args: ArgumentosAutorizacaoManual;
  try {
    args = lerArgumentosAutorizacaoManual(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof ArgumentoAutorizacaoManualInvalidoError)) throw err;
    escrever(`${PREFIXO} ${err.message}\n`);
    escrever(USAGE_AUTORIZACAO_MANUAL_AMAZON);
    return 1;
  }
  if (args.ajuda) {
    escrever(USAGE_AUTORIZACAO_MANUAL_AMAZON);
    return 1;
  }

  escrever(
    `${PREFIXO} project=${args.projeto} · conta=${args.integracaoId} · ` +
      (args.apply ? 'GRAVAÇÃO (--apply)' : 'SIMULAÇÃO (nada é gravado)') +
      ` · --sku ${args.sku === null ? 'não informado' : 'informado'}`,
  );

  let db: Firestore;
  try {
    db = getAdminFirestoreDoProjeto(args.projeto);
  } catch (err) {
    if (!(err instanceof ProjetoDaCredencialError)) throw err;
    escrever(`${PREFIXO} ${err.message}`);
    return 1;
  }

  const evidencia = abrirEvidenciaJsonl({
    outDir: resolve(process.cwd(), 'out'),
    nome: 'conta-autorizacao-manual-amazon',
    apply: args.apply,
    agora: new Date(),
  });
  escrever(`${PREFIXO} evidência: ${evidencia.caminho}`);
  evidencia.escrever({
    kind: 'inicio',
    projeto: args.projeto,
    integracaoId: args.integracaoId,
    apply: args.apply,
    sku: args.sku !== null,
  });

  let resultado;
  try {
    resultado = await executarAutorizacaoManualAmazon(
      db,
      {
        integracaoId: args.integracaoId,
        sellingPartnerId: args.sellingPartnerId,
        sku: args.sku,
        apply: args.apply,
      },
      {
        ambiente: process.env,
        agora: () => Date.now(),
        logger: LOGGER_STDOUT_AMAZON,
        lerRefreshToken: (estado) => {
          for (const linha of linhasDoEstado(estado)) escrever(`${PREFIXO} ${linha}`);
          return lerSegredoOculto(
            process.stdin,
            process.stdout,
            `${PREFIXO} cole o refresh token (Atzr|…) e tecle Enter — nada aparece na tela: `,
          );
        },
      },
    );
  } catch (err) {
    if (err instanceof SegredoNaoLidoError) {
      evidencia.concluir({ resultado: 'token-nao-lido', motivo: err.motivo });
      escrever(`${PREFIXO} token não lido: ${MOTIVO_PROMPT[err.motivo]} Nada foi gravado.`);
      return 1;
    }
    evidencia.abortar(resumoDoErro(err), {});
    escrever(
      `${PREFIXO} INTERROMPIDO (${resumoDoErro(err)}). ` +
        (args.apply ? 'Rode a simulação de novo para ver o estado.' : 'Nada foi gravado.') +
        ` Veja ${evidencia.caminho}`,
    );
    return 1;
  }

  // A refusal before the prompt never showed the state: show it now.
  if (resultado.tipo === 'recusada') {
    for (const linha of linhasDoEstado(resultado.estado)) escrever(`${PREFIXO} ${linha}`);
  }
  for (const linha of linhasDoResultado(resultado)) escrever(`${PREFIXO} ${linha}`);
  const ok = resultadoOk(resultado);
  evidencia.escrever(evidenciaDoResultado(resultado));
  evidencia.concluir({ resultado: resultado.tipo, ok });
  if (ok && resultado.tipo === 'aplicada') {
    escrever(
      `${PREFIXO} próximo passo: confira o poll (pollamazonorders) nos logs — ` +
        'scripts/conta-autorizacao-manual.README.md, passo 6.',
    );
  }
  return ok ? 0 : 1;
}

process.exitCode = await main();
