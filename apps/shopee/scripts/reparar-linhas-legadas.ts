/**
 * Repairs the Shopee pedidos whose lines the importer DOUBLED after the
 * cutover — the one-time cleanup behind `lib/shopee/pedidos/linhasLegadas.ts`.
 *
 *   pnpm --filter @delfrance/shopee-app reparar:linhas-legadas --project <project-id>
 *   pnpm --filter @delfrance/shopee-app reparar:linhas-legadas --project <project-id> --apply
 *
 * ⚠️ **Never run by an agent** (root CLAUDE.md rule 8). A human runs it against
 * the project `--project` names, which must be the service account's own.
 *
 * DRY-RUN by default: it reads the pedidos modified since `--desde`, plans each
 * one, and writes nothing anywhere but its own evidence file. `--apply` writes
 * the plans: per pedido, `itens` + `itensIds` + `ultimaModificacao`, and closes
 * the false "produto não vinculado" incidentes the bug raised on its copies —
 * all in ONE batch, each write guarded by its own snapshot's `updateTime` (a
 * concurrent write fails the whole batch, reported `conflito`, never
 * overwritten). It moves NO stock: `onPedidoEstoqueSync` reacts to the new
 * `itens` and gives back what it had deducted twice (`devolveEstoque` in the
 * evidence). Calls nothing at Shopee.
 *
 * This file is the I/O shell only; the tested halves are
 * `lib/shopee/pedidos/reparoLinhasLegadas.ts` (the plan + the arguments) and
 * `lib/shopee/pedidos/reparoLinhasLegadasExecucao.ts` (the run), because
 * `scripts/` is outside this app's vitest `include`.
 *
 * Output: one line per pedido repaired or refused on stdout, the preamble on
 * stderr, and one JSONL evidence file under `out/` (gitignored) — pedido ids,
 * `order_sn`s, `ordem`s, quantities and outcomes only, never a buyer field.
 *
 * Exit code 1 when any write lost to a concurrent writer (re-run it); 0
 * otherwise.
 */
import { resolve } from 'node:path';
import { millisToMicros } from '@delfrance/core/datetime';
import { abrirEvidenciaJsonl } from '@delfrance/data/admin/cli';

import {
  ArgumentoReparoInvalidoError,
  USO_REPARAR_LINHAS_LEGADAS,
  lerArgumentosReparo,
  type ArgumentosReparo,
} from '../lib/shopee/pedidos/reparoLinhasLegadas';

const NOME = 'reparar-linhas-legadas-shopee';

/** stdout — the report. */
function log(message: string): void {
  // eslint-disable-next-line no-console -- CLI output
  console.log(message);
}

/** stderr — the preamble and the warnings. */
function aviso(message: string): void {
  console.error(message);
}

function lerArgs(): Extract<ArgumentosReparo, { ajuda: false }> | null {
  let args: ArgumentosReparo;
  try {
    args = lerArgumentosReparo(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof ArgumentoReparoInvalidoError)) throw err;
    aviso(`❌ ${err.message}`);
    aviso('');
    aviso(USO_REPARAR_LINHAS_LEGADAS);
    process.exitCode = 1;
    return null;
  }
  if (args.ajuda) {
    log(USO_REPARAR_LINHAS_LEGADAS);
    return null;
  }
  return args;
}

async function main(): Promise<void> {
  const args = lerArgs();
  if (args === null) return;

  // Loaded only past `--help`, so the help path touches no credential and no Firestore.
  const { getAdminFirestoreDoProjeto } = await import('../lib/firebase/admin');
  const { executarReparoLinhasLegadas } =
    await import('../lib/shopee/pedidos/reparoLinhasLegadasExecucao');

  // Refuses a service account of another project BEFORE anything is read.
  const db = getAdminFirestoreDoProjeto(args.projeto);

  aviso(
    args.apply
      ? '[shopee/reparar:linhas-legadas] modo: APPLY — grava itens, itensIds e ultimaModificacao'
      : '[shopee/reparar:linhas-legadas] modo: DRY-RUN — não grava nada',
  );
  aviso(`  projeto ......... ${args.projeto}`);
  aviso(`  database ........ ${process.env.FIREBASE_DATABASE_ID ?? 'default'}`);
  aviso(
    args.pedidos === null
      ? `  alcance ......... pedidos modificados desde ${args.desde} 00:00 (São Paulo)`
      : `  alcance ......... ${String(args.pedidos.length)} pedido(s) por id`,
  );

  // The ONE clock read and the ONE ms → µs conversion of this path.
  const agora = new Date();
  const nowUs = millisToMicros(agora.getTime());
  const desdeUs = millisToMicros(args.desdeMs);

  const evidencia = abrirEvidenciaJsonl({
    outDir: resolve(process.cwd(), 'out'),
    nome: NOME,
    apply: args.apply,
    agora,
  });
  aviso(`  evidência ....... ${evidencia.caminho}`);
  aviso('');
  evidencia.escrever({
    kind: 'inicio',
    projeto: args.projeto,
    apply: args.apply,
    desde: args.desde,
    pedidos: args.pedidos,
    em: agora.toISOString(),
  });

  let resumo: Awaited<ReturnType<typeof executarReparoLinhasLegadas>>;
  try {
    resumo = await executarReparoLinhasLegadas(db, {
      apply: args.apply,
      desdeUs,
      nowUs,
      pedidoIds: args.pedidos,
      aoEvento: (evento) => {
        evidencia.escrever({ ...evento });
        switch (evento.kind) {
          case 'pagina':
            aviso(`  página ${String(evento.numero)}: ${String(evento.lidos)} pedido(s)`);
            break;
          case 'inexistente':
            aviso(`  ⚠️ ${evento.pedidoId}: não existe`);
            break;
          case 'sem-reparo':
            log(
              `  ⏸ ${evento.orderSn} (${evento.pedidoId}): ${evento.motivo} — ordem ${evento.ordens.join(', ')}. Revisar à mão.`,
            );
            break;
          case 'reparo': {
            const unidades = evento.pares.reduce((n, p) => n + p.quantidade, 0);
            const marca = {
              reparado: '✅',
              conflito: '❌',
              invalido: '⚠️',
              'dry-run': '•',
            }[evento.desfecho];
            log(
              `  ${marca} ${evento.orderSn} [${evento.statusShopee ?? 'status?'}] (${evento.pedidoId}): ${String(evento.pares.length)} linha(s) duplicada(s), ` +
                `${String(unidades)} unidade(s) — ${evento.devolveEstoque ? 'o estoque volta' : 'sem estoque a devolver'}` +
                (evento.incidentes.length > 0
                  ? ` · fecha ${String(evento.incidentes.length)} incidente(s) "não vinculado"`
                  : '') +
                (evento.ordensARevisar.length > 0
                  ? ` · revisar ordem ${evento.ordensARevisar.join(', ')}`
                  : '') +
                (evento.desfecho === 'conflito' ? ' · CONFLITO: outra escrita; rode de novo' : '') +
                (evento.desfecho === 'invalido'
                  ? ' · INVÁLIDO: o schema recusou as linhas; nada gravado, revisar à mão'
                  : ''),
            );
            break;
          }
        }
      },
    });
  } catch (err) {
    evidencia.abortar(err, {});
    aviso('');
    aviso(`[shopee/reparar:linhas-legadas] ABORTADO — é seguro repetir; veja ${evidencia.caminho}`);
    throw err;
  }

  evidencia.concluir({ ...resumo });
  const recusados = Object.entries(resumo.porMotivo)
    .filter(([motivo, n]) => motivo !== 'sem-duplicata' && n > 0)
    .map(([motivo, n]) => `${motivo} ${String(n)}`);

  log('');
  log(
    `lidos ${String(resumo.lidos)} · da Shopee ${String(resumo.shopee)} · ` +
      `${args.apply ? 'reparados' : 'a reparar'} ${String(resumo.reparados)} (${String(resumo.pares)} linha(s))` +
      ` · incidentes ${args.apply ? 'fechados' : 'a fechar'} ${String(resumo.incidentes)}` +
      (args.apply ? ` · conflitos ${String(resumo.conflitos)}` : '') +
      (resumo.invalidos > 0 ? ` · inválidos ${String(resumo.invalidos)}` : '') +
      (recusados.length > 0 ? ` · para revisar: ${recusados.join(', ')}` : ''),
  );
  log(
    args.apply
      ? 'Rode de novo SEM --apply: o esperado é "a reparar 0".'
      : 'Nada foi gravado. Revise e repita com --apply.',
  );
  if (resumo.conflitos > 0) process.exitCode = 1;
}

await main();
