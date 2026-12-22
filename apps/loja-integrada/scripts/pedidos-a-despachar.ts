/**
 * One-time import of the Loja Integrada orders still waiting to ship — the thin
 * shell over `lib/lojaIntegrada/pedidos/pedidosADespachar{,Execucao}.ts`. The
 * runbook (what "a despachar" means, env, order of steps) is
 * `scripts/pedidos-a-despachar.README.md`.
 *
 *   pnpm --filter @delfrance/loja-integrada-app pedidos:a-despachar --project <project-id>
 *   pnpm --filter @delfrance/loja-integrada-app pedidos:a-despachar --project <project-id> --apply
 *
 * `--project` is REQUIRED, never inferred, and must be the project of the
 * service account (`getAdminFirestoreDoProjeto`). Nothing is written without
 * `--apply`; the dry run still READS Loja Integrada (paced), so it needs the
 * read switch `LOJA_INTEGRADA_CHAMADAS=on` set in this shell, exactly like the
 * apply. ⚠️ Agents never run this against a real project (root `CLAUDE.md`
 * rule 8).
 *
 * Output: the operator's summary on stdout; the context's per-call JSON lines
 * (`core/log.ts`, redacted) and the importer's own lines (ids and counts) on
 * stderr; the evidence JSONL in `out/`. Exit code 1 when the arguments are
 * refused, the read switch is off, a conta could not be read or an import
 * failed; 0 otherwise (and for `--help`).
 */
import { resolve } from 'node:path';
import { FieldValue } from 'firebase-admin/firestore';
import { createViaCepClient } from '@delfrance/core/cep';
import {
  ArgumentoDespachoInvalidoError,
  type ArgumentosDespacho,
  abrirEvidenciaJsonl,
  lerArgumentosDespacho,
} from '@delfrance/data/admin/cli';

import { getAdminFirestoreDoProjeto } from '../lib/firebase/admin';
import {
  type EscritorLogLi,
  linhaSerializadaLi,
  serializarValorLi,
} from '../lib/lojaIntegrada/core/log';
import { CHAMADAS_ENV_LI, lerChaveDeChamadas } from '../lib/lojaIntegrada/core/valvulas';
import {
  type DepsTarefaLi,
  importadorPedidoLi,
} from '../lib/lojaIntegrada/notificacoes/notificacao';
import { USO_PEDIDOS_A_DESPACHAR_LI } from '../lib/lojaIntegrada/pedidos/pedidosADespachar';
import {
  FLUXO_PEDIDOS_A_DESPACHAR_LI,
  type ResumoPedidosADespacharLi,
  executarPedidosADespacharLi,
  portasDaProducaoLi,
} from '../lib/lojaIntegrada/pedidos/pedidosADespacharExecucao';

const PREFIXO = '[pedidos:a-despachar]';

function linha(texto: string): void {
  process.stdout.write(`${texto}\n`);
}

/** The context's call lines, as `core/log.ts` renders them, but on stderr. */
const escreverChamada: EscritorLogLi = (severidade, mensagem, campos) => {
  process.stderr.write(`${linhaSerializadaLi(severidade, mensagem, campos)}\n`);
};

/** The importer's and the park's own lines (ids and counts only), on stderr. */
function linhaDoImportador(nivel: string, mensagem: string, meta?: Record<string, unknown>): void {
  const extra = meta === undefined ? '' : ` ${serializarValorLi(meta)}`;
  process.stderr.write(`${nivel} ${mensagem}${extra}\n`);
}

/** One read run's dependencies — the `functions/src/depsLeitura.ts` binding, for a laptop. */
function depsDoScript(): DepsTarefaLi {
  return {
    ambiente: process.env,
    importador: importadorPedidoLi(),
    increment: (by: number) => FieldValue.increment(by),
    arrayUnion: (...elementos: unknown[]) => FieldValue.arrayUnion(...elementos),
    viaCep: createViaCepClient(),
    agoraMs: () => Date.now(),
    esperar: (ms: number) =>
      new Promise<void>((pronto) => {
        setTimeout(pronto, ms);
      }),
    logger: {
      warn: (mensagem, meta) => linhaDoImportador('WARNING', mensagem, meta),
      info: (mensagem, meta) => linhaDoImportador('INFO', mensagem, meta),
      error: (mensagem, meta) => linhaDoImportador('ERROR', mensagem, meta),
    },
    registro: {
      fluxo: FLUXO_PEDIDOS_A_DESPACHAR_LI,
      tentativa: null,
      idTarefa: null,
      escrever: escreverChamada,
    },
  };
}

function lerArgumentos(): ArgumentosDespacho | null {
  try {
    return lerArgumentosDespacho(process.argv.slice(2), { somenteLeitura: false });
  } catch (err) {
    if (!(err instanceof ArgumentoDespachoInvalidoError)) throw err;
    linha(`${PREFIXO} ${err.message}\n\n${USO_PEDIDOS_A_DESPACHAR_LI}`);
    return null;
  }
}

function linhaFinal(resumo: ResumoPedidosADespacharLi): string {
  const base =
    `${PREFIXO} total: ${String(resumo.contas)} conta(s), ${String(resumo.contasComErro)} não lida(s) · ` +
    `${String(resumo.encontrados)} encontrados · ${String(resumo.aDespachar)} a despachar ` +
    `(${String(resumo.pedidos)} pedidos) · criaria ${String(resumo.criar)} · atualizaria ${String(resumo.atualizar)}`;
  const a = resumo.aplicacao;
  if (a === null) return `${base}\n${PREFIXO} DRY-RUN: nada foi gravado. Rode de novo com --apply.`;
  return (
    `${base}\n${PREFIXO} aplicado: criados ${String(a.criado)} · atualizados ${String(a.atualizado)} · ` +
    `sem mudança ${String(a['sem-mudanca'])} · ignorados ${String(a.ignorado)} · falhas ${String(a.falha)}`
  );
}

async function main(): Promise<void> {
  const args = lerArgumentos();
  if (args === null) {
    process.exitCode = 1;
    return;
  }
  if (args.ajuda) {
    linha(USO_PEDIDOS_A_DESPACHAR_LI);
    return;
  }
  // The context loader refuses the same way per conta; refusing here first
  // means a run with the switch off touches nothing, Firestore included.
  if (!lerChaveDeChamadas(process.env)) {
    linha(
      `${PREFIXO} ${CHAMADAS_ENV_LI} não é exatamente "on" neste shell: nada foi lido nem gravado. ` +
        'Defina-o só para esta execução (o README mostra como).',
    );
    process.exitCode = 1;
    return;
  }

  const db = getAdminFirestoreDoProjeto(args.projeto);
  const agora = new Date();
  linha(
    `${PREFIXO} project=${args.projeto} mode=${args.apply ? 'APPLY' : 'DRY-RUN'} ` +
      `dias=${String(args.dias)} contas=${args.contas === null ? 'todas as ativas' : args.contas.join(',')}`,
  );
  const evidencia = abrirEvidenciaJsonl({
    outDir: resolve(process.cwd(), 'out'),
    nome: 'pedidos-a-despachar-loja-integrada',
    apply: args.apply,
    agora,
  });
  linha(`${PREFIXO} evidência: ${evidencia.caminho}`);

  let resumo: ResumoPedidosADespacharLi;
  try {
    resumo = await executarPedidosADespacharLi(
      { apply: args.apply, contas: args.contas, dias: args.dias, agoraMs: agora.getTime() },
      portasDaProducaoLi(db, depsDoScript()),
      { linha, evidencia: (registro) => evidencia.escrever(registro) },
    );
  } catch (err) {
    evidencia.abortar(err, { projeto: args.projeto, apply: args.apply });
    linha(`${PREFIXO} ABORTED — a execução pode ser repetida; veja ${evidencia.caminho}`);
    throw err;
  }
  evidencia.concluir({ projeto: args.projeto, apply: args.apply, dias: args.dias, ...resumo });
  linha(linhaFinal(resumo));
  if (resumo.contasComErro > 0 || (resumo.aplicacao?.falha ?? 0) > 0) process.exitCode = 1;
}

await main();
