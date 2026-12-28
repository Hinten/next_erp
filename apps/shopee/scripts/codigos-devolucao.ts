/**
 * Saves the searchable codes of Shopee returns imported before the importer did
 * it, so a return label finds its sale in the pedidos search — the thin shell over
 * `lib/shopee/devolucoes/codigosDevolucaoRetroativo.ts`. The runbook is that
 * folder's `README.md` (§20).
 *
 *   pnpm --filter @delfrance/shopee-app devolucoes:codigos --project <project-id> --dias 60
 *   pnpm --filter @delfrance/shopee-app devolucoes:codigos --project <project-id> --dias 60 --apply
 *
 * `--project` is REQUIRED, never inferred, and must be the project of the service
 * account (`getAdminFirestoreDoProjeto`). No incidente changes without `--apply`.
 * ⚠️ Agents never run this against a real project (root `CLAUDE.md` rule 8): it
 * calls the REAL Shopee API with each conta's token, and a token refresh persists,
 * dry run included.
 */
import { resolve } from 'node:path';

import {
  ArgumentoDespachoInvalidoError,
  abrirEvidenciaJsonl,
  lerArgumentosDespacho,
} from '@delfrance/data/admin/cli';

import { getAdminFirestoreDoProjeto } from '../lib/firebase/admin';
import {
  USO_CODIGOS_DEVOLUCAO_SHOPEE,
  executarCodigosDevolucaoShopee,
} from '../lib/shopee/devolucoes/codigosDevolucaoRetroativo';
import { shopeeEgressProxyUrl, shopeeSandbox } from '../lib/shopee/env';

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
    log(`${err.message}\n\n${USO_CODIGOS_DEVOLUCAO_SHOPEE}`);
    process.exitCode = 1;
    return;
  }
  if (args.ajuda) {
    log(USO_CODIGOS_DEVOLUCAO_SHOPEE);
    return;
  }

  const db = getAdminFirestoreDoProjeto(args.projeto);
  const agora = new Date();
  log(
    `[devolucoes:codigos Shopee] project=${args.projeto} mode=${args.apply ? 'APPLY' : 'DRY-RUN'} ` +
      `dias=${String(args.dias)} shopee=${shopeeSandbox() ? 'SANDBOX' : 'PRODUÇÃO'} ` +
      `proxy=${shopeeEgressProxyUrl() === null ? 'NÃO definido' : 'definido'}`,
  );
  const evidencia = abrirEvidenciaJsonl({
    outDir: resolve(process.cwd(), 'out'),
    nome: 'codigos-devolucao-shopee',
    apply: args.apply,
    agora,
  });
  log(`[devolucoes:codigos Shopee] evidência: ${evidencia.caminho}`);

  let resumo;
  try {
    resumo = await executarCodigosDevolucaoShopee(db, {
      apply: args.apply,
      contas: args.contas,
      dias: args.dias,
      agoraMs: agora.getTime(),
      evidencia,
      log,
    });
  } catch (err) {
    evidencia.abortar(err, {});
    log(`[devolucoes:codigos Shopee] ABORTADO — é seguro repetir; veja ${evidencia.caminho}`);
    throw err;
  }
  evidencia.concluir({ ...resumo });

  log(
    `[devolucoes:codigos Shopee] ${String(resumo.contas)} contas · ${String(resumo.devolucoes)} devoluções · ` +
      `sem rastreio=${String(resumo.semRastreio)} · linhas ilegíveis=${String(resumo.linhasIlegiveis)} · ` +
      Object.entries(resumo.desfechos)
        .map(([desfecho, n]) => `${desfecho}=${String(n)}`)
        .join(' · '),
  );
  if (resumo.contasComErro > 0 || resumo.desfechos.falha > 0) {
    log('[devolucoes:codigos Shopee] ⚠️ houve falhas — veja acima; rodar de novo é seguro.');
    process.exitCode = 1;
  }
}

await main();
