/**
 * One-time repair of the Mercado Livre UPtin links the legacy app left behind
 * (#2094) — the thin shell over `lib/marketplace/reparo-uptin/`. The runbook
 * (phases, order, indexes, recovery) is that folder's `README.md`.
 *
 *   # 1. census — read-only, always
 *   pnpm --filter @delfrance/mercado-livre-app reparo:uptin --project <id> --fase censo
 *   # 2. repair the reviewed `reparar` units — dry-run, then --apply, then dry-run again
 *   pnpm --filter @delfrance/mercado-livre-app reparo:uptin --project <id> --fase reparar --plano out/<censo>.jsonl
 *   pnpm --filter @delfrance/mercado-livre-app reparo:uptin --project <id> --fase reparar --plano out/<censo>.jsonl --apply
 *   # 3. resend CURRENT ERP stock for the repaired produtos, verified on ML
 *   pnpm --filter @delfrance/mercado-livre-app reparo:uptin --project <id> --fase reenviar --alvos out/<reparar>.jsonl --apply
 *   pnpm --filter @delfrance/mercado-livre-app reparo:uptin --project <id> --fase reenviar --alvos out/<reenviar>.jsonl --somente-falhas --apply
 *   # recovery — re-create what a repair deleted (create-only)
 *   pnpm --filter @delfrance/mercado-livre-app reparo:uptin --project <id> --fase restaurar --pre-imagens out/<reparar>-preimagens.jsonl --apply
 *
 * `--project` is REQUIRED, never inferred, and must be the project of the
 * service account (`getAdminFirestoreDoProjeto`). Nothing writes without
 * `--apply`. ⚠️ Agents never run this against production (root `CLAUDE.md`
 * rule 8) — it calls the REAL Mercado Livre API with the conta's token, and a
 * token refresh persists through the shared "one wins" store.
 */
import { resolve } from 'node:path';

import { getAdminFirestoreDoProjeto } from '../lib/firebase/admin';
import { abrirContaParaEnvioManual } from '../lib/marketplace/estoque/estoqueManualConta';
import { executarReparo } from '../lib/marketplace/reparo-uptin/aplicar';
import { lerArgumentos } from '../lib/marketplace/reparo-uptin/argumentos';
import { executarCenso, unidadesReparaveis } from '../lib/marketplace/reparo-uptin/censo';
import { abrirEvidencia, lerEvidencia } from '../lib/marketplace/reparo-uptin/jsonl';
import { registroDePreImagens } from '../lib/marketplace/reparo-uptin/preImagem';
import {
  alvosComFalha,
  alvosDoReparo,
  executarReenvio,
} from '../lib/marketplace/reparo-uptin/reenviar';
import {
  executarRestauracao,
  preImagensDoArquivo,
} from '../lib/marketplace/reparo-uptin/restaurar';

function log(message: string): void {
  // eslint-disable-next-line no-console -- CLI output
  console.log(message);
}

async function main(): Promise<void> {
  const args = lerArgumentos(process.argv.slice(2));
  const db = getAdminFirestoreDoProjeto(args.projeto);
  const outDir = resolve(process.cwd(), 'out');
  const agora = new Date();
  const now = (): number => Date.now();
  const filtrar = <T extends { integracaoId: string }>(itens: T[], contas: string[] | null): T[] =>
    contas ? itens.filter((i) => contas.includes(i.integracaoId)) : itens;

  log(
    `[reparo:uptin] project=${args.projeto} fase=${args.fase} ` +
      `mode=${args.apply ? 'APPLY' : 'DRY-RUN'}`,
  );
  const evidencia = abrirEvidencia({ outDir, fase: args.fase, apply: args.apply, agora });
  log(`[reparo:uptin] evidência: ${evidencia.caminho}`);

  let resumo: Record<string, unknown>;
  try {
    switch (args.fase) {
      case 'censo':
        resumo = {
          ...(await executarCenso({
            db,
            now,
            evidencia,
            catalogo: args.catalogo,
            ...(args.contas ? { contas: args.contas } : {}),
            abrirConta: async (id) => ({
              api: (await abrirContaParaEnvioManual(db, id, now())).api,
            }),
          })),
        };
        break;
      case 'reparar': {
        const unidades = unidadesReparaveis(lerEvidencia(args.plano)).filter(
          (u) => !args.contas || args.contas.includes(u.unidade.integracaoId),
        );
        const preImagens = args.apply
          ? abrirEvidencia({ outDir, fase: 'reparar', apply: true, agora, sufixo: 'preimagens' })
          : null;
        if (preImagens) log(`[reparo:uptin] pré-imagens: ${preImagens.caminho}`);
        try {
          resumo = {
            ...(await executarReparo(
              {
                db,
                now,
                apply: args.apply,
                evidencia,
                preImagens: registroDePreImagens(
                  preImagens ?? {
                    caminho: '(dry-run: nada é excluído)',
                    escrever: () => undefined,
                    concluir: () => undefined,
                    abortar: () => undefined,
                  },
                ),
                abrirConta: async (id) => ({
                  api: (await abrirContaParaEnvioManual(db, id, now())).api,
                }),
              },
              unidades,
            )),
          };
        } finally {
          preImagens?.concluir({});
        }
        break;
      }
      case 'reenviar': {
        const linhas = lerEvidencia(args.alvos);
        const alvos = filtrar(
          args.somenteFalhas ? alvosComFalha(linhas) : alvosDoReparo(linhas),
          args.contas,
        );
        resumo = {
          ...(await executarReenvio(
            {
              db,
              now,
              apply: args.apply,
              evidencia,
              abrirConta: (id) => abrirContaParaEnvioManual(db, id, now()),
            },
            alvos,
          )),
        };
        break;
      }
      case 'restaurar':
        resumo = {
          ...(await executarRestauracao(
            { db, apply: args.apply, evidencia },
            preImagensDoArquivo(lerEvidencia(args.preImagens), args.unidade ?? undefined),
          )),
        };
        break;
    }
  } catch (err) {
    evidencia.abortar(err, {});
    log(`[reparo:uptin] ABORTED — the run is re-runnable; see ${evidencia.caminho}`);
    throw err;
  }
  evidencia.concluir(resumo);
  log(`[reparo:uptin] done: ${JSON.stringify(resumo)}`);
}

await main();
