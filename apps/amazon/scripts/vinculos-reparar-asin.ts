/**
 * The one-time repair of Amazon link docs whose stored ASIN Amazon no longer
 * shows for their SKU — a THIN shell over `lib/amazon/reparos/reparoAsin.ts`
 * (pure) and `lib/amazon/reparos/reparoAsinFirestore.ts` (I/O). The runbook is
 * `scripts/vinculos-reparar-asin.README.md`: read it before running this.
 *
 *   pnpm --filter @delfrance/amazon-app vinculos:reparar-asin --project <project-id> --conta <integracaoId>
 *   pnpm --filter @delfrance/amazon-app vinculos:reparar-asin --project <project-id> --conta <integracaoId> --sku <sku> --apply
 *
 * Without `--apply` it reads and prints the plan and writes no document. With
 * `--apply` it plans again from what is stored and what Amazon shows now, then
 * writes the planned docs' `asin`, each under its own precondition. Either way,
 * the one other write it can cause is the context's own access-token persist,
 * on the channel's guarded token path.
 *
 * `--project` is REQUIRED and must be the service account's own project
 * (`getAdminFirestoreDoProjeto`). ⚠️ It calls the REAL Amazon API (reads only:
 * the listings search and GET) and, with `--apply`, writes the target
 * project's link docs: a person runs it, never an agent.
 *
 * Exit codes: 0 the plan was read whole (and, with `--apply`, every planned
 * doc was repaired) · 1 a usage error, a refused project, a conta that could
 * not be read, or a planned doc not repaired · 70 an unexpected error (only its
 * class and code are printed: an Amazon error's message embeds the request
 * path).
 */
import { resolve } from 'node:path';
import type { Firestore } from 'firebase-admin/firestore';
import { ProjetoDaCredencialError, abrirEvidenciaJsonl } from '@delfrance/data/admin/cli';

import { LOGGER_STDOUT_AMAZON } from '../lib/amazon/core/log';
import { lerChaveDeChamadasAmazon } from '../lib/amazon/core/valvulas';
import { lerAplicacaoLwaAmazon } from '../lib/amazon/env';
import {
  FALHA_LEITURA_AMAZON,
  classificarFalhaDeLeituraAmazon,
} from '../lib/amazon/pedidos/falhaLeituraAmazon';
import {
  ArgumentoReparoAsinInvalidoError,
  type ArgumentosReparoAsinAmazon,
  USAGE_REPARO_ASIN_AMAZON,
  lerArgumentosReparoAsinAmazon,
} from '../lib/amazon/reparos/reparoAsin';
import {
  ContaSemVendedorReparoAsinError,
  DESFECHO_REPARO_ASIN_AMAZON,
  type LeitorListingsReparoAsinAmazon,
  type PlanoReparoAsinAmazon,
  ReparoAsinInterrompidoError,
  abrirLeitorListingsReparoAsinAmazon,
  aplicarReparoAsinAmazon,
  planejarReparoAsinAmazon,
} from '../lib/amazon/reparos/reparoAsinFirestore';
import { getAdminFirestoreDoProjeto } from '../lib/firebase/admin';

const PREFIXO = '[vinculos:reparar-asin]';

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

/** What each read failure means for the operator (the runbook has the long form). */
const DICA: Readonly<Record<string, string>> = {
  'chamadas-desligadas': 'AMAZON_CHAMADAS não é exatamente "on" neste shell',
  'conta-indisponivel':
    'sem credencial, credencial inválida, parada ou não conectada: veja a classe',
  'conta-inativa': 'a conta está inativa no ERP',
  pausa: 'a Amazon limitou a taxa (429): espere alguns minutos e rode de novo',
  'auth-lwa': 'o LWA recusou a troca do token: confira o par LWA ou reconecte a conta',
  'auth-sp-api': 'a Amazon recusou a leitura (401/403) mesmo após renovar o token',
  transitorio: 'falha transitória (rede, 5xx): rode de novo',
  'http-definitivo': 'a Amazon recusou a requisição',
  'nao-encontrado': 'a Amazon respondeu 404',
  esquema: 'a resposta da Amazon saiu do formato esperado',
};

/**
 * A read failure the operator can act on, as one line; `null` for anything
 * else (the caller rethrows it).
 */
function falhaDeLeitura(err: unknown): string | null {
  if (err instanceof ContaSemVendedorReparoAsinError) {
    return 'a conta não tem selling_partner_id: conecte a conta antes';
  }
  if (err instanceof ReparoAsinInterrompidoError) {
    return `o plano parou antes do fim (${err.motivo}): rode de novo`;
  }
  const token = classificarFalhaDeLeituraAmazon(err);
  if (token === FALHA_LEITURA_AMAZON.relancar) return null;
  return `${token} [${resumoDoErro(err)}]: ${DICA[token] ?? ''}`;
}

function linhasDoPlano(plano: PlanoReparoAsinAmazon): string[] {
  const d = plano.porDesfecho;
  const linhas = [
    `vínculos lidos ${String(plano.vinculosLidos)} · fora de produto ou sem SKU ` +
      `${String(plano.foraDeProdutoOuSemSku)} · fora do --sku ${String(plano.foraDoFiltro)} · ` +
      `sem ASIN guardado ${String(plano.semAsin)}`,
    `A REPARAR ${String(d.reparar)} · confere ${String(d.confere)} · não listado ` +
      `${String(d['nao-listado'])} · pai ${String(d.pai)} · ASINs múltiplos ` +
      `${String(d['asins-multiplos'])} · status no ASIN antigo ` +
      `${String(d['status-no-asin-antigo'])} · não lido ${String(d['nao-lido'])}`,
  ];
  for (const r of plano.reparos) {
    linhas.push(
      `    reparar  ${r.sku}  ${r.asinAntigo} → ${r.decisao.asinNovo}  produtos/${r.produtoId}`,
    );
  }
  for (const m of plano.mantidos) {
    if (m.decisao.tipo === 'manter' && m.decisao.motivo !== 'nao-listado') {
      linhas.push(`    manter   ${m.sku}  ${m.asinAntigo}  (${m.decisao.motivo})`);
    }
  }
  return linhas;
}

async function main(): Promise<number> {
  let args: ArgumentosReparoAsinAmazon;
  try {
    args = lerArgumentosReparoAsinAmazon(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof ArgumentoReparoAsinInvalidoError)) throw err;
    escrever(`${PREFIXO} ${err.message}\n`);
    escrever(USAGE_REPARO_ASIN_AMAZON);
    return 1;
  }
  if (args.ajuda) {
    escrever(USAGE_REPARO_ASIN_AMAZON);
    return 1;
  }

  const ambiente = process.env;
  const chamadas = lerChaveDeChamadasAmazon(ambiente);
  const lwa = lerAplicacaoLwaAmazon(ambiente);
  escrever(
    `${PREFIXO} project=${args.projeto} · conta=${args.integracaoId} · ` +
      (args.apply ? 'GRAVAÇÃO (--apply)' : 'SIMULAÇÃO (nada é gravado)') +
      ` · --sku ${args.skus === null ? 'todos' : String(args.skus.length)} · ` +
      `chamadas=${chamadas ? 'on' : 'off'} · ` +
      `lwa=${lwa.completa ? 'ok' : `faltando ${lwa.faltando.join(', ')}`}`,
  );
  if (!chamadas || !lwa.completa) {
    escrever(
      `${PREFIXO} defina AMAZON_CHAMADAS=on, AMAZON_LWA_CLIENT_ID e AMAZON_LWA_CLIENT_SECRET ` +
        'neste shell antes de ler a Amazon. Nada foi lido.',
    );
    return 1;
  }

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
    nome: 'vinculos-reparar-asin-amazon',
    apply: args.apply,
    agora: new Date(),
  });
  escrever(`${PREFIXO} evidência: ${evidencia.caminho}`);
  evidencia.escrever({
    kind: 'inicio',
    projeto: args.projeto,
    integracaoId: args.integracaoId,
    skus: args.skus,
    apply: args.apply,
  });

  const agora = () => Date.now();
  let plano: PlanoReparoAsinAmazon;
  try {
    const lerListings: LeitorListingsReparoAsinAmazon = await abrirLeitorListingsReparoAsinAmazon(
      db,
      args.integracaoId,
      {
        ambiente,
        agora,
        logger: LOGGER_STDOUT_AMAZON,
        esperar: (ms) => new Promise((r) => setTimeout(r, ms)),
      },
    );
    plano = await planejarReparoAsinAmazon(
      db,
      { contaId: args.integracaoId, skus: args.skus },
      { agora, lerListings },
    );
  } catch (err) {
    const linha = falhaDeLeitura(err);
    evidencia.abortar(resumoDoErro(err), {});
    if (linha === null) {
      escrever(`${PREFIXO} INTERROMPIDO — nada foi gravado; veja ${evidencia.caminho}`);
      throw err;
    }
    escrever(`${PREFIXO} NÃO LIDA — ${linha}. Nada foi gravado.`);
    return 1;
  }

  for (const linha of linhasDoPlano(plano)) escrever(`${PREFIXO} ${linha}`);
  for (const r of plano.reparos) {
    evidencia.escrever({
      kind: 'plano',
      produtoId: r.produtoId,
      linkId: r.linkId,
      sku: r.sku,
      asinAntigo: r.asinAntigo,
      acao: 'reparar',
      asinNovo: r.decisao.asinNovo,
    });
  }
  for (const m of plano.mantidos) {
    evidencia.escrever({
      kind: 'plano',
      produtoId: m.produtoId,
      linkId: m.linkId,
      sku: m.sku,
      asinAntigo: m.asinAntigo,
      acao: 'manter',
      motivo: m.decisao.tipo === 'manter' ? m.decisao.motivo : null,
    });
  }
  const resumoDoPlano = {
    vinculosLidos: plano.vinculosLidos,
    foraDeProdutoOuSemSku: plano.foraDeProdutoOuSemSku,
    foraDoFiltro: plano.foraDoFiltro,
    semAsin: plano.semAsin,
    ...plano.porDesfecho,
  };

  if (!args.apply) {
    evidencia.concluir(resumoDoPlano);
    escrever(`${PREFIXO} SIMULAÇÃO: nada foi gravado. Confira o plano e rode de novo com --apply.`);
    return 0;
  }

  // Each outcome is written (and fsynced) as it settles, before the next doc
  // is touched: a failure mid-run leaves every committed repair on record.
  const contagem: Record<string, number> = {};
  try {
    await aplicarReparoAsinAmazon(db, plano.reparos, {
      aoDesfecho: ({ reparo, desfecho }) => {
        contagem[desfecho] = (contagem[desfecho] ?? 0) + 1;
        evidencia.escrever({
          kind: 'aplicacao',
          produtoId: reparo.produtoId,
          linkId: reparo.linkId,
          sku: reparo.sku,
          asinAntigo: reparo.asinAntigo,
          asinNovo: reparo.decisao.asinNovo,
          desfecho,
        });
        if (desfecho !== DESFECHO_REPARO_ASIN_AMAZON.reparado) {
          escrever(`${PREFIXO}     NÃO reparado  ${reparo.sku}  (${desfecho})`);
        }
      },
    });
  } catch (err) {
    evidencia.abortar(resumoDoErro(err), { ...resumoDoPlano, aplicacao: contagem });
    escrever(
      `${PREFIXO} INTERROMPIDO durante a gravação — cada linha 'aplicacao' de ` +
        `${evidencia.caminho} foi gravada; rode de novo para replanejar o resto.`,
    );
    throw err;
  }
  evidencia.concluir({ ...resumoDoPlano, aplicacao: contagem });
  const reparados = contagem[DESFECHO_REPARO_ASIN_AMAZON.reparado] ?? 0;
  escrever(
    `${PREFIXO} reparados ${String(reparados)} de ${String(plano.reparos.length)}` +
      (reparados === plano.reparos.length ? '.' : ' — rode de novo para replanejar o resto.'),
  );
  return reparados === plano.reparos.length ? 0 : 1;
}

process.exitCode = await main();
