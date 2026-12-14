/**
 * Lists the Mercado Livre orders that still need to be dispatched and imports
 * them (or updates the pedidos that already exist) — the thin shell over
 * `lib/marketplace/pedidos-a-despachar/`. The runbook is that folder's
 * `README.md`.
 *
 *   pnpm --filter @delfrance/mercado-livre-app pedidos:a-despachar --project <project-id>
 *   pnpm --filter @delfrance/mercado-livre-app pedidos:a-despachar --project <project-id> --apply
 *
 * `--project` is REQUIRED, never inferred, and must be the project of the
 * service account (`getAdminFirestoreDoProjeto`). Nothing writes without
 * `--apply`. ⚠️ Agents never run this against a real project (root
 * `CLAUDE.md` rule 8): it calls the REAL Mercado Livre API with each conta's
 * token, and a token refresh persists through the shared "one wins" store.
 */
import { resolve } from 'node:path';

import {
  ArgumentoDespachoInvalidoError,
  abrirEvidenciaJsonl,
  lerArgumentosDespacho,
} from '@delfrance/data/admin/cli';

import { getAdminFirestoreDoProjeto } from '../lib/firebase/admin';
import { USO_PEDIDOS_A_DESPACHAR_ML } from '../lib/marketplace/pedidos-a-despachar/classificar';
import { executarPedidosADespacharMl } from '../lib/marketplace/pedidos-a-despachar/executar';

function log(message: string): void {
  // eslint-disable-next-line no-console -- CLI output
  console.log(message);
}

async function main(): Promise<void> {
  let args;
  try {
    args = lerArgumentosDespacho(process.argv.slice(2), { somenteLeitura: false });
  } catch (err) {
    if (!(err instanceof ArgumentoDespachoInvalidoError)) throw err;
    log(`${err.message}\n\n${USO_PEDIDOS_A_DESPACHAR_ML}`);
    process.exitCode = 1;
    return;
  }
  if (args.ajuda) {
    log(USO_PEDIDOS_A_DESPACHAR_ML);
    return;
  }

  const db = getAdminFirestoreDoProjeto(args.projeto);
  const agora = new Date();
  log(
    `[pedidos:a-despachar ML] project=${args.projeto} mode=${args.apply ? 'APPLY' : 'DRY-RUN'} ` +
      `dias=${String(args.dias)} contas=${args.contas ? args.contas.join(',') : 'todas as ativas'}`,
  );
  const evidencia = abrirEvidenciaJsonl({
    outDir: resolve(process.cwd(), 'out'),
    nome: 'pedidos-a-despachar-mercado-livre',
    apply: args.apply,
    agora,
  });
  log(`[pedidos:a-despachar ML] evidência: ${evidencia.caminho}`);

  let resumo;
  try {
    resumo = await executarPedidosADespacharMl({
      db,
      apply: args.apply,
      contas: args.contas,
      dias: args.dias,
      agoraMs: agora.getTime(),
      evidencia,
      log,
    });
  } catch (err) {
    evidencia.abortar(err, {});
    log(`[pedidos:a-despachar ML] ABORTED — the run is re-runnable; see ${evidencia.caminho}`);
    throw err;
  }
  evidencia.concluir({ ...resumo });

  log(
    `[pedidos:a-despachar ML] ${String(resumo.contas)} contas · ${String(resumo.encontrados)} ` +
      `pedidos pagos · ${String(resumo.aDespachar)} a despachar · criaria ${String(resumo.criar)} · ` +
      `atualizaria ${String(resumo.atualizar)}` +
      (resumo.aplicacao
        ? ` · aplicado: criados ${String(resumo.aplicacao.criado)}, atualizados ${String(
            resumo.aplicacao.atualizado,
          )}, ignorados ${String(resumo.aplicacao.ignorado)}, falhas ${String(resumo.aplicacao.falha)}`
        : ''),
  );
  if (resumo.contasComErro > 0 || (resumo.aplicacao?.falha ?? 0) > 0) {
    log(
      `[pedidos:a-despachar ML] ⚠️ ${String(resumo.contasComErro)} conta(s) com erro — ` +
        'veja as linhas "!" acima e a evidência; rodar de novo é seguro.',
    );
    process.exitCode = 1;
  }
}

await main();
