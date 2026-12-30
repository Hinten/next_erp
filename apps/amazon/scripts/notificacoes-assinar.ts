/**
 * `pnpm notificacoes:assinar` — W5: create the SP-API SQS destination (the
 * relay's source queue) and the `ORDER_CHANGE` subscription of ONE conta, then
 * read both back with `getSubscription`.
 *
 * Thin by design: argv, the project check, the printing and the evidence file.
 * Every decision lives in `lib/amazon/notificacoes/assinaturaNotificacoes.ts`
 * (read its header); the writes go through the write engine's manual entry.
 *
 * A dry run by default: Amazon's state is read and the plan printed, nothing
 * created. `--apply` creates what is missing. Re-running is safe: what exists
 * is reused, and a configured conta writes nothing.
 *
 * The runbook, with the commands: `scripts/notificacoes-assinar.README.md`.
 *
 * ⚠️ The queue ARN names the AWS account: it is never printed, logged or put
 * in the evidence file. Errors print their class and code, never a message.
 */
import { resolve } from 'node:path';
import type { Firestore } from 'firebase-admin/firestore';
import { ProjetoDaCredencialError, abrirEvidenciaJsonl } from '@delfrance/data/admin/cli';
import { AmazonError } from '@delfrance/integrations-amazon-sp-api';

import { LOGGER_STDOUT_AMAZON } from '../lib/amazon/core/log';
import {
  ArgumentoAssinaturaInvalidoError,
  type ArgumentosAssinatura,
  USAGE_ASSINATURA_NOTIFICACOES_AMAZON,
  lerArgumentosAssinatura,
} from '../lib/amazon/notificacoes/argumentosAssinatura';
import {
  evidenciaDaAssinatura,
  executarAssinaturaNotificacoesAmazon,
  linhasDoResultadoAssinatura,
  resultadoAssinaturaOk,
} from '../lib/amazon/notificacoes/assinaturaNotificacoes';
import { getAdminFirestoreDoProjeto } from '../lib/firebase/admin';

const PREFIXO = '[notificacoes:assinar]';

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

async function main(): Promise<number> {
  let args: ArgumentosAssinatura;
  try {
    args = lerArgumentosAssinatura(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof ArgumentoAssinaturaInvalidoError)) throw err;
    escrever(`${PREFIXO} ${err.message}\n`);
    escrever(USAGE_ASSINATURA_NOTIFICACOES_AMAZON);
    return 1;
  }
  if (args.ajuda) {
    escrever(USAGE_ASSINATURA_NOTIFICACOES_AMAZON);
    return 1;
  }

  escrever(
    `${PREFIXO} project=${args.projeto} · conta=${args.integracaoId} · tipos=${args.tipos.join(',')} · ` +
      (args.apply ? 'CRIAÇÃO (--apply)' : 'SIMULAÇÃO (nada é criado)'),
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
    nome: 'notificacoes-assinar-amazon',
    apply: args.apply,
    agora: new Date(),
  });
  escrever(`${PREFIXO} evidência: ${evidencia.caminho}`);
  evidencia.escrever({
    kind: 'inicio',
    projeto: args.projeto,
    integracaoId: args.integracaoId,
    tipos: args.tipos,
    apply: args.apply,
  });

  let resultado;
  try {
    resultado = await executarAssinaturaNotificacoesAmazon(
      db,
      {
        integracaoId: args.integracaoId,
        arnFila: args.arnFila,
        tipos: args.tipos,
        apply: args.apply,
      },
      { ambiente: process.env, agora: () => Date.now(), logger: LOGGER_STDOUT_AMAZON },
    );
  } catch (err) {
    // Any failure is told the same way first: under --apply a creation may
    // already have landed, whatever failed after it. Only an Amazon call's
    // failure ends here (exit 1); anything else (Firestore, a bug) is rethrown
    // to the capture callback above (exit 70).
    evidencia.abortar(resumoDoErro(err), {});
    escrever(
      `${PREFIXO} INTERROMPIDO (${resumoDoErro(err)}). ` +
        (args.apply
          ? 'Uma criação pode ter chegado à Amazon: rode a SIMULAÇÃO de novo para ver o estado, nunca repita o --apply às cegas.'
          : 'Nada foi criado.') +
        ` Veja ${evidencia.caminho}`,
    );
    if (!(err instanceof AmazonError)) throw err;
    return 1;
  }

  for (const linha of linhasDoResultadoAssinatura(resultado)) escrever(`${PREFIXO} ${linha}`);
  const ok = resultadoAssinaturaOk(resultado);
  evidencia.escrever(evidenciaDaAssinatura(resultado));
  evidencia.concluir({ resultado: resultado.tipo, ok });
  if (ok && (resultado.tipo === 'aplicada' || resultado.tipo === 'ja-configurada')) {
    escrever(
      `${PREFIXO} próximo passo: confirme um pedido chegando por push — ` +
        'scripts/notificacoes-assinar.README.md, "Confirm an order arrives by push".',
    );
  }
  return ok ? 0 : 1;
}

process.exitCode = await main();
