/**
 * Saves the return codes of Mercado Livre claims imported before the importer did
 * it, so a return label finds its sale in the pedidos search — the thin shell over
 * `lib/marketplace/claims/codigosDevolucaoRetroativo.ts`. The runbook is that
 * folder's `README.md`.
 *
 *   pnpm --filter @delfrance/mercado-livre-app devolucoes:codigos --project <project-id> --dias 60
 *   pnpm --filter @delfrance/mercado-livre-app devolucoes:codigos --project <project-id> --dias 60 --apply
 *
 * `--project` is REQUIRED, never inferred, and must be the project of the service
 * account (`getAdminFirestoreDoProjeto`). No incidente changes without `--apply`.
 * ⚠️ Agents never run this against a real project (root `CLAUDE.md` rule 8): it
 * calls the REAL Mercado Livre API with each conta's token, and a token refresh
 * persists through the shared "one wins" store, dry run included.
 */
import { resolve } from 'node:path';

import {
  ArgumentoDespachoInvalidoError,
  abrirEvidenciaJsonl,
  lerArgumentosDespacho,
} from '@delfrance/data/admin/cli';

import { getAdminFirestoreDoProjeto } from '../lib/firebase/admin';
import {
  USO_CODIGOS_DEVOLUCAO_ML,
  executarCodigosDevolucao,
} from '../lib/marketplace/claims/codigosDevolucaoRetroativo';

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
    log(`${err.message}\n\n${USO_CODIGOS_DEVOLUCAO_ML}`);
    process.exitCode = 1;
    return;
  }
  if (args.ajuda) {
    log(USO_CODIGOS_DEVOLUCAO_ML);
    return;
  }

  const db = getAdminFirestoreDoProjeto(args.projeto);
  const agora = new Date();
  log(
    `[devolucoes:codigos ML] project=${args.projeto} mode=${args.apply ? 'APPLY' : 'DRY-RUN'} ` +
      `dias=${String(args.dias)}`,
  );
  const evidencia = abrirEvidenciaJsonl({
    outDir: resolve(process.cwd(), 'out'),
    nome: 'codigos-devolucao-mercado-livre',
    apply: args.apply,
    agora,
  });
  log(`[devolucoes:codigos ML] evidência: ${evidencia.caminho}`);

  let resumo;
  try {
    resumo = await executarCodigosDevolucao({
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
    log(`[devolucoes:codigos ML] ABORTED — the run is re-runnable; see ${evidencia.caminho}`);
    throw err;
  }
  evidencia.concluir({ ...resumo });

  log(
    `[devolucoes:codigos ML] ${String(resumo.contas)} contas · ${String(resumo.claims)} reclamações · ` +
      Object.entries(resumo.desfechos)
        .map(([desfecho, n]) => `${desfecho}=${String(n)}`)
        .join(' · '),
  );
  if (resumo.contasComErro > 0 || resumo.desfechos.falha > 0) {
    log('[devolucoes:codigos ML] ⚠️ houve falhas — veja acima; rodar de novo é seguro.');
    process.exitCode = 1;
  }
}

await main();
