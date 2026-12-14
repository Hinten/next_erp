/**
 * The Shopee orders still waiting to be SHIPPED, imported (or refreshed) into
 * the ERP — the one-time catch-up of the 2026-12-14 cutover.
 *
 *   pnpm --filter @delfrance/shopee-app pedidos:a-despachar --project <project-id>
 *   pnpm --filter @delfrance/shopee-app pedidos:a-despachar --project <project-id> --apply
 *
 * Runbook (environment, the egress tunnel, what to read): `pedidos-a-despachar.README.md`.
 *
 * ⚠️ **Never run by an agent** (root CLAUDE.md rule 8). A human runs it against
 * the project `--project` names, which must be the service account's own.
 *
 * DRY-RUN by default: it lists at Shopee and reads which `pedidos` exist, and
 * writes nothing anywhere but its own evidence file. `--apply` imports each
 * order through `importarPedidoShopee` — the same writer the `importar-pedido`
 * route and the code-3 push arm use — so a re-run is harmless.
 *
 * This file is the I/O shell only; the tested halves are
 * `lib/shopee/pedidos/pedidosADespachar.ts` (pure) and
 * `lib/shopee/pedidos/pedidosADespacharExecucao.ts` (the run), because
 * `scripts/` is outside this app's vitest `include`.
 *
 * Output: per conta, how many orders were found, how many are to ship, how many
 * it would create and how many it would update — on stdout; the preamble and the
 * warnings on stderr; one JSONL evidence file under `out/` (gitignored) with
 * `order_sn`s, pedido ids, counts and error CLASSES only — never a buyer field,
 * a token or the shop id.
 *
 * Exit code 1 when a conta could not be listed, a `--conta` is not an active
 * Shopee conta, or an import failed; 0 otherwise.
 */
import { resolve } from 'node:path';
import {
  ArgumentoDespachoInvalidoError,
  abrirEvidenciaJsonl,
  lerArgumentosDespacho,
  linhaDaAplicacao,
  linhaDoPlano,
  type ArgumentosDespacho,
} from '@delfrance/data/admin/cli';

import { USO_PEDIDOS_A_DESPACHAR_SHOPEE } from '../lib/shopee/pedidos/pedidosADespachar';

const NOME = 'pedidos-a-despachar-shopee';

/** stdout — the report. */
function log(message: string): void {
  // eslint-disable-next-line no-console -- CLI output
  console.log(message);
}

/** stderr — the preamble and the warnings. */
function aviso(message: string): void {
  console.error(message);
}

const DICA_EGRESS = [
  '⚠️ Com a PII Necessity Declaration LIGADA, a Shopee recusa toda chamada de um IP não declarado.',
  '   Rode pelo proxy de egresso: abra o túnel IAP e defina SHOPEE_EGRESS_PROXY_URL=http://localhost:3128',
  '   (apps/shopee/EGRESS.md § "Laptop CLIs"; o comando está no runbook deste script).',
];

function lerArgs(): Extract<ArgumentosDespacho, { ajuda: false }> | null {
  let args: ArgumentosDespacho;
  try {
    args = lerArgumentosDespacho(process.argv.slice(2), { somenteLeitura: false });
  } catch (err) {
    if (!(err instanceof ArgumentoDespachoInvalidoError)) throw err;
    aviso(`❌ ${err.message}`);
    aviso('');
    aviso(USO_PEDIDOS_A_DESPACHAR_SHOPEE);
    process.exitCode = 1;
    return null;
  }
  if (args.ajuda) {
    log(USO_PEDIDOS_A_DESPACHAR_SHOPEE);
    return null;
  }
  return args;
}

async function main(): Promise<void> {
  const args = lerArgs();
  if (args === null) return;

  // Loaded only past `--help`, so the help path touches no environment, no
  // credential and no Firestore.
  const { getAdminFirestoreDoProjeto } = await import('../lib/firebase/admin');
  const { shopeeEgressProxyUrl, shopeeSandbox } = await import('../lib/shopee/env');
  const { executarPedidosADespacharShopee, textoDoErroShopee } =
    await import('../lib/shopee/pedidos/pedidosADespacharExecucao');

  // Refuses a service account of another project BEFORE anything is read.
  const db = getAdminFirestoreDoProjeto(args.projeto);
  // Throws `ShopeeConfigError` on a malformed value; it never echoes the value.
  const comProxy = shopeeEgressProxyUrl() !== null;
  const sandbox = shopeeSandbox();

  aviso(
    args.apply
      ? '[shopee/pedidos:a-despachar] modo: APPLY — grava pelo importador do canal'
      : '[shopee/pedidos:a-despachar] modo: DRY-RUN — não grava nada',
  );
  aviso(`  projeto ......... ${args.projeto}`);
  aviso(`  database ........ ${process.env.FIREBASE_DATABASE_ID ?? 'default'}`);
  aviso(`  ambiente Shopee . ${sandbox ? 'SANDBOX (SHOPEE_SANDBOX=1)' : 'PRODUÇÃO'}`);
  aviso(`  egress proxy .... ${comProxy ? 'definido' : 'NÃO definido (chamada direta)'}`);
  aviso(`  dias ............ ${String(args.dias)} (pela data de criação do pedido)`);
  aviso(
    `  contas .......... ${args.contas === null ? 'todas as Shopee ativas' : args.contas.join(', ')}`,
  );
  if (!comProxy) for (const linha of DICA_EGRESS) aviso(linha);

  const agora = new Date();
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
    dias: args.dias,
    contas: args.contas,
    sandbox,
    proxy: comProxy,
    em: agora.toISOString(),
  });

  let resumo: Awaited<ReturnType<typeof executarPedidosADespacharShopee>>;
  try {
    resumo = await executarPedidosADespacharShopee(db, {
      apply: args.apply,
      dias: args.dias,
      contas: args.contas,
      agoraMs: () => Date.now(),
      aoEvento: (evento) => {
        switch (evento.kind) {
          case 'conta-pulada':
            evidencia.escrever({ ...evento });
            aviso(`conta ${evento.integracaoId}: pulada (${evento.motivo})`);
            break;
          case 'conta-erro':
            evidencia.escrever({ ...evento });
            aviso(
              `conta ${evento.integracaoId}: ERRO na listagem — ${textoDoErroShopee(evento.erro)}. Nada planejado para esta conta.`,
            );
            break;
          case 'plano': {
            const { plano } = evento;
            evidencia.escrever({
              kind: 'plano',
              integracaoId: evento.integracaoId,
              janelas: evento.janelas,
              paginas: evento.paginas,
              encontrados: plano.encontrados,
              aDespachar: plano.aDespachar,
              pedidos: plano.pedidos,
              criar: plano.criar,
              atualizar: plano.atualizar,
              ignoradosPorMotivo: plano.ignoradosPorMotivo,
              alvos: plano.alvos.map((a) => ({
                orderSn: a.chave,
                pedidoId: a.pedidoId,
                acao: a.acao,
              })),
            });
            log(linhaDoPlano(evento.integracaoId, plano));
            break;
          }
          case 'resultado': {
            const r = evento.resultado;
            evidencia.escrever({
              kind: 'resultado',
              integracaoId: evento.integracaoId,
              orderSn: r.chave,
              pedidoId: r.pedidoId,
              desfecho: r.desfecho,
              detalhe: r.detalhe,
            });
            if (r.desfecho === 'falha') aviso(`  ❌ ${r.chave}: ${r.detalhe}`);
            break;
          }
          case 'aplicacao':
            evidencia.escrever({ ...evento });
            log(linhaDaAplicacao(evento.integracaoId, evento.contagem));
            break;
        }
      },
    });
  } catch (err) {
    evidencia.abortar(err, {});
    aviso('');
    aviso(`[shopee/pedidos:a-despachar] ABORTADO — é seguro repetir; veja ${evidencia.caminho}`);
    throw err;
  }

  const totais = {
    contas: resumo.contas.length,
    contasComErro: resumo.contasComErro,
    aCriar: resumo.contas.reduce((n, c) => n + (c.plano?.criar ?? 0), 0),
    aAtualizar: resumo.contas.reduce((n, c) => n + (c.plano?.atualizar ?? 0), 0),
    falhas: resumo.falhas,
  };
  evidencia.concluir(totais);

  log('');
  log(
    `total: ${String(totais.contas)} contas · criaria ${String(totais.aCriar)} · atualizaria ${String(totais.aAtualizar)}` +
      (args.apply ? ` · falhas ${String(totais.falhas)}` : ''),
  );
  if (resumo.recusaDaShopeeNaListagem) for (const linha of DICA_EGRESS) aviso(linha);
  log(
    args.apply
      ? 'Rode de novo SEM --apply: o esperado é "criaria 0" em toda conta.'
      : 'Nada foi gravado. Revise e repita com --apply para importar.',
  );
  if (totais.contasComErro > 0 || totais.falhas > 0) process.exitCode = 1;
}

await main();
