/**
 * The one-time cleanup of Amazon link docs whose listing no longer exists on
 * Amazon — a THIN shell over `lib/amazon/reparos/vinculosSemListing.ts` (pure)
 * and `lib/amazon/reparos/vinculosSemListingFirestore.ts` (I/O). The runbook is
 * `scripts/vinculos-apagar-sem-listing.README.md`: read it before running this.
 *
 *   pnpm --filter @delfrance/amazon-app vinculos:apagar-sem-listing --project <project-id> --conta <integracaoId> --familia <sku do pai>
 *   … --apply
 *
 * Without `--apply` it reads and prints the plan and deletes nothing. With it,
 * it plans again from what is stored and what Amazon shows now, then copies each
 * planned doc into the evidence file and deletes it, each under its own
 * precondition. Either way, the one other write it can cause is the context's
 * own access-token persist, on the channel's guarded token path.
 *
 * `--project` is REQUIRED and must be the service account's own project
 * (`getAdminFirestoreDoProjeto`). ⚠️ It calls the REAL Amazon API (reads only)
 * and, with `--apply`, deletes the target project's link docs: a person runs it,
 * never an agent.
 *
 * Exit codes: 0 the plan was read whole (and, with `--apply`, every planned doc
 * is gone) · 1 a usage error, a refused project or family, a conta that could not
 * be read, no control listing, or a planned doc not deleted · 70 an unexpected
 * error (only its class and code are printed: an Amazon error's message embeds
 * the request path).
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
  ContaSemVendedorReparoAsinError,
  abrirLeitorListingsReparoAsinAmazon,
  ReparoAsinInterrompidoError,
} from '../lib/amazon/reparos/reparoAsinFirestore';
import {
  ArgumentoVinculosSemListingInvalidoError,
  type ArgumentosVinculosSemListingAmazon,
  DECISAO_VINCULO_SEM_LISTING_AMAZON,
  USAGE_VINCULOS_SEM_LISTING_AMAZON,
  lerArgumentosVinculosSemListingAmazon,
} from '../lib/amazon/reparos/vinculosSemListing';
import {
  ControleSemListingError,
  DESFECHO_VINCULO_SEM_LISTING_AMAZON,
  FamiliaAmazonInvalidaError,
  type PlanoVinculosSemListingAmazon,
  apagarVinculosSemListingAmazon,
  planejarVinculosSemListingAmazon,
} from '../lib/amazon/reparos/vinculosSemListingFirestore';
import { getAdminFirestoreDoProjeto } from '../lib/firebase/admin';

const PREFIXO = '[vinculos:apagar-sem-listing]';

function escrever(linha: string): void {
  process.stdout.write(`${PREFIXO} ${linha}\n`);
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

/** A refusal the operator can act on, as one line; `null` for anything else (rethrown). */
function recusaConhecida(err: unknown): string | null {
  if (err instanceof FamiliaAmazonInvalidaError) {
    return `--familia ${err.sku} recusada: ${err.motivo}`;
  }
  if (err instanceof ControleSemListingError) {
    return (
      `a Amazon não mostrou NENHUM dos ${String(err.perguntados)} anúncios de controle: ` +
      'a leitura não é confiável (conta, vendedor ou credencial)'
    );
  }
  if (err instanceof ContaSemVendedorReparoAsinError) {
    return 'a conta não tem selling_partner_id: conecte a conta antes';
  }
  if (err instanceof ReparoAsinInterrompidoError) {
    return `a leitura parou antes do fim (${err.motivo}): rode de novo`;
  }
  const token = classificarFalhaDeLeituraAmazon(err);
  if (token === FALHA_LEITURA_AMAZON.relancar) return null;
  return `não lida — ${token} [${resumoDoErro(err)}]`;
}

/** The doc's identity, on every evidence line. */
function identidade(v: { produtoId: string; linkId: string; sku: string; familia: string }) {
  return { familia: v.familia, sku: v.sku, produtoId: v.produtoId, linkId: v.linkId };
}

async function main(): Promise<number> {
  let args: ArgumentosVinculosSemListingAmazon;
  try {
    args = lerArgumentosVinculosSemListingAmazon(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof ArgumentoVinculosSemListingInvalidoError)) throw err;
    escrever(`${err.message}\n\n${USAGE_VINCULOS_SEM_LISTING_AMAZON}`);
    return 1;
  }

  const ambiente = process.env;
  const chamadas = lerChaveDeChamadasAmazon(ambiente);
  const lwa = lerAplicacaoLwaAmazon(ambiente);
  escrever(
    `project=${args.projeto} · conta=${args.integracaoId} · ` +
      (args.apply ? 'APAGAR (--apply)' : 'SIMULAÇÃO (nada é apagado)') +
      ` · famílias ${args.familias.join(', ')} · chamadas=${chamadas ? 'on' : 'off'} · ` +
      `lwa=${lwa.completa ? 'ok' : `faltando ${lwa.faltando.join(', ')}`}`,
  );
  if (!chamadas || !lwa.completa) {
    escrever(
      'defina AMAZON_CHAMADAS=on, AMAZON_LWA_CLIENT_ID e AMAZON_LWA_CLIENT_SECRET neste shell ' +
        'antes de ler a Amazon. Nada foi lido.',
    );
    return 1;
  }

  let db: Firestore;
  try {
    db = getAdminFirestoreDoProjeto(args.projeto);
  } catch (err) {
    if (!(err instanceof ProjetoDaCredencialError)) throw err;
    escrever(err.message);
    return 1;
  }

  const evidencia = abrirEvidenciaJsonl({
    outDir: resolve(process.cwd(), 'out'),
    nome: 'vinculos-apagar-sem-listing-amazon',
    apply: args.apply,
    agora: new Date(),
  });
  escrever(`evidência: ${evidencia.caminho}`);
  evidencia.escrever({ kind: 'inicio', ...args });

  const agora = () => Date.now();
  let plano: PlanoVinculosSemListingAmazon;
  try {
    const lerListings = await abrirLeitorListingsReparoAsinAmazon(db, args.integracaoId, {
      ambiente,
      agora,
      logger: LOGGER_STDOUT_AMAZON,
      esperar: (ms) => new Promise((r) => setTimeout(r, ms)),
    });
    plano = await planejarVinculosSemListingAmazon(
      db,
      { contaId: args.integracaoId, familias: args.familias },
      { agora, lerListings },
    );
  } catch (err) {
    const linha = recusaConhecida(err);
    evidencia.abortar(resumoDoErro(err), {});
    if (linha === null) throw err;
    escrever(`INTERROMPIDO — ${linha}. Nada foi apagado.`);
    return 1;
  }

  const resumo: Record<string, number> = {};
  for (const { vinculo, decisao } of plano.decididos) {
    resumo[decisao] = (resumo[decisao] ?? 0) + 1;
    evidencia.escrever({ kind: 'plano', ...identidade(vinculo), decisao });
    escrever(`    ${decisao}  ${vinculo.sku}${vinculo.daRaiz ? '  (pai)' : ''}`);
  }
  const aApagar = resumo[DECISAO_VINCULO_SEM_LISTING_AMAZON.apagar] ?? 0;
  escrever(
    `controle: a Amazon mostrou ${String(plano.controle.listados)} de ` +
      `${String(plano.controle.perguntados)} outros anúncios da conta`,
  );
  escrever(
    `A APAGAR ${String(aApagar)} de ${String(plano.decididos.length)} vínculos · ` +
      `${JSON.stringify(resumo)}`,
  );
  if (!args.apply) {
    evidencia.concluir({ controle: plano.controle, plano: resumo });
    escrever('SIMULAÇÃO: nada foi apagado. Confira o plano e rode de novo com --apply.');
    return 0;
  }

  const aplicacao: Record<string, number> = {};
  try {
    await apagarVinculosSemListingAmazon(db, plano, {
      aoCopiar: (v, dados) => evidencia.escrever({ kind: 'copia', ...identidade(v), dados }),
      aoDesfecho: (v, desfecho) => {
        aplicacao[desfecho] = (aplicacao[desfecho] ?? 0) + 1;
        evidencia.escrever({ kind: 'aplicacao', ...identidade(v), desfecho });
        if (desfecho !== DESFECHO_VINCULO_SEM_LISTING_AMAZON.apagado) {
          escrever(`    NÃO apagado  ${v.sku}  (${desfecho})`);
        }
      },
    });
  } catch (err) {
    evidencia.abortar(resumoDoErro(err), { plano: resumo, aplicacao });
    escrever(`INTERROMPIDO ao apagar — veja ${evidencia.caminho} e rode de novo.`);
    throw err;
  }
  evidencia.concluir({ controle: plano.controle, plano: resumo, aplicacao });
  const fora =
    (aplicacao[DESFECHO_VINCULO_SEM_LISTING_AMAZON.apagado] ?? 0) +
    (aplicacao[DESFECHO_VINCULO_SEM_LISTING_AMAZON.sumido] ?? 0);
  escrever(`apagados ${String(fora)} de ${String(aApagar)}. Cópia em ${evidencia.caminho}`);
  return fora === aApagar ? 0 : 1;
}

process.exitCode = await main();
