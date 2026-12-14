/**
 * The read-only "pedidos a despachar" report for Amazon — a THIN shell over
 * `lib/amazon/pedidos/pedidosADespacharRelatorio.ts` (I/O) and
 * `lib/amazon/pedidos/pedidosADespachar.ts` (pure). The runbook is
 * `scripts/pedidos-a-despachar.README.md`: read it before running this.
 *
 *   pnpm --filter @delfrance/amazon-app pedidos:a-despachar --project <project-id>
 *   pnpm --filter @delfrance/amazon-app pedidos:a-despachar --project <project-id> --conta <integracaoId> --dias 7
 *
 * ## REPORT ONLY — there is no `--apply`
 *
 * Amazon is held back at the cutover: its App Hosting backend and functions are
 * not deployed and `AMAZON_CHAMADAS` is off in production; the label, NF-e
 * upload and Easy Ship scheduling are not live, so an imported pedido could not
 * be moved forward by anything deployed. The LWA credential is this
 * integration's own (D10), written only by the (undeployed) OAuth callback, so
 * in production the report will most likely stop at "no credential" per conta.
 * Until the channel is live, ship from Seller Central's "Unshipped" view.
 *
 * The report writes no document. The one write it can cause is the context's
 * own access-token persist (and its best-effort aviso resolve), on the
 * channel's guarded token path — never a refresh of its own.
 *
 * `--project` is REQUIRED and must be the service account's own project
 * (`getAdminFirestoreDoProjeto`). ⚠️ Agents never run this against a real
 * project (root `CLAUDE.md` rule 8): it calls the REAL Amazon API.
 *
 * Exit codes: 0 every conta read whole (or skipped because its poll runs) ·
 * 1 usage error, a refused project, or a conta not read (or read only in part)
 * · 70 unexpected error (only its class and code are printed: an Amazon error's
 * message embeds the request path).
 */
import { resolve } from 'node:path';
import type { Firestore } from 'firebase-admin/firestore';
import {
  ArgumentoDespachoInvalidoError,
  type ArgumentosDespacho,
  ProjetoDaCredencialError,
  abrirEvidenciaJsonl,
  lerArgumentosDespacho,
  linhaDoPlano,
} from '@delfrance/data/admin/cli';

import { lerAplicacaoLwaAmazon } from '../lib/amazon/env';
import { LOGGER_STDOUT_AMAZON } from '../lib/amazon/core/log';
import { lerChaveDeChamadasAmazon } from '../lib/amazon/core/valvulas';
import {
  DEFINICAO_DESPACHO_AMAZON,
  USAGE_DESPACHO_AMAZON,
} from '../lib/amazon/pedidos/pedidosADespachar';
import {
  type RelatorioDespachoAmazon,
  type ResultadoContaDespachoAmazon,
  executarRelatorioDespachoAmazon,
  relatorioDespachoIncompleto,
} from '../lib/amazon/pedidos/pedidosADespacharRelatorio';
import { getAdminFirestoreDoProjeto } from '../lib/firebase/admin';

const PREFIXO = '[pedidos:a-despachar]';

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

/** What each refusal means for the operator (the runbook has the long form). */
const DICA: Readonly<Record<string, string>> = {
  'poll-ativo': 'o poll de 15 minutos já importa esta conta',
  'chamadas-desligadas': 'AMAZON_CHAMADAS não é exatamente "on" neste shell',
  'conta-indisponivel':
    'sem credencial, credencial inválida, parada ou não conectada: veja a classe',
  'conta-inativa': 'a conta está inativa no ERP',
  'conta-nao-listada': 'não há conta Amazon com esse id',
  'id-de-conta-invalido': 'o id da conta está fora da gramática',
  pausa: 'a Amazon limitou a taxa (429): espere ~30 min e rode de novo',
  'auth-lwa': 'o LWA recusou a troca do token: reconecte a conta ou confira o par LWA',
  'auth-sp-api': 'a Amazon recusou a leitura (401/403) mesmo após renovar o token: papel ausente?',
  transitorio: 'falha transitória (rede, 5xx): rode de novo',
  'http-definitivo': 'a Amazon recusou a requisição',
  'nao-encontrado': 'a Amazon respondeu 404',
  esquema: 'a resposta da Amazon saiu do formato esperado',
  ilegivel: 'pedido ilegível',
  'paginacao-repetida': 'a Amazon devolveu o mesmo token de página',
};

function linhaDaConta(c: ResultadoContaDespachoAmazon): string {
  const nome = c.nome === '' ? '' : ` (${c.nome})`;
  if (c.tipo === 'lida') {
    const extras = [
      c.linhasInvalidas > 0 ? `${String(c.linhasInvalidas)} linhas sem orderId` : '',
      c.truncada ? `TRUNCADA em ${String(c.paginas)} páginas: os números são um piso` : '',
    ].filter((x) => x !== '');
    return `${linhaDoPlano(c.integracaoId, c.plano)}${nome}${extras.length > 0 ? ` · ${extras.join(' · ')}` : ''}`;
  }
  const rotulo = c.tipo === 'pulada' ? 'PULADA' : 'NÃO LIDA';
  const classe = c.tipo === 'nao-lida' && c.classe !== null ? ` [${c.classe}]` : '';
  return `conta ${c.integracaoId}${nome}: ${rotulo} — ${c.motivo}${classe}: ${DICA[c.motivo] ?? ''}`;
}

async function main(): Promise<number> {
  let args: ArgumentosDespacho;
  try {
    args = lerArgumentosDespacho(process.argv.slice(2), { somenteLeitura: true });
  } catch (err) {
    if (!(err instanceof ArgumentoDespachoInvalidoError)) throw err;
    escrever(`${PREFIXO} ${err.message}\n`);
    escrever(USAGE_DESPACHO_AMAZON);
    return 1;
  }
  if (args.ajuda) {
    escrever(USAGE_DESPACHO_AMAZON);
    return 1;
  }

  const ambiente = process.env;
  const chamadas = lerChaveDeChamadasAmazon(ambiente);
  const lwa = lerAplicacaoLwaAmazon(ambiente);
  escrever(
    `${PREFIXO} project=${args.projeto} · SOMENTE LEITURA (nada é gravado) · ` +
      `dias=${String(args.dias)} · chamadas=${chamadas ? 'on' : 'off'} · ` +
      `lwa=${lwa.completa ? 'ok' : `faltando ${lwa.faltando.join(', ')}`}`,
  );
  escrever(`${PREFIXO} ${DEFINICAO_DESPACHO_AMAZON}`);
  if (chamadas && !lwa.completa) {
    escrever(
      `${PREFIXO} defina ${lwa.faltando.join(' e ')} neste shell antes de ler a Amazon. Nada foi lido.`,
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

  const agora = new Date();
  const evidencia = abrirEvidenciaJsonl({
    outDir: resolve(process.cwd(), 'out'),
    nome: 'pedidos-a-despachar-amazon',
    apply: false,
    agora,
  });
  escrever(`${PREFIXO} evidência: ${evidencia.caminho}`);
  evidencia.escrever({
    kind: 'inicio',
    projeto: args.projeto,
    dias: args.dias,
    contas: args.contas,
    chamadas: chamadas ? 'on' : 'off',
  });

  let relatorio: RelatorioDespachoAmazon;
  try {
    relatorio = await executarRelatorioDespachoAmazon(
      db,
      { contas: args.contas, dias: args.dias },
      { ambiente, agora: () => Date.now(), logger: LOGGER_STDOUT_AMAZON },
    );
  } catch (err) {
    evidencia.abortar(resumoDoErro(err), {});
    escrever(`${PREFIXO} INTERROMPIDO — nada foi gravado; veja ${evidencia.caminho}`);
    throw err;
  }

  escrever(`${PREFIXO} pedidos criados desde ${relatorio.criadosDesde}`);
  if (relatorio.contas.length === 0) escrever(`${PREFIXO} nenhuma conta Amazon ativa.`);
  for (const c of relatorio.contas) {
    if (c.tipo === 'lida') {
      const { alvos, ...contagens } = c.plano;
      evidencia.escrever({
        kind: 'plano',
        integracaoId: c.integracaoId,
        nome: c.nome,
        resultado: 'lida',
        ...contagens,
        linhasInvalidas: c.linhasInvalidas,
        paginas: c.paginas,
        truncada: c.truncada,
      });
      escrever(linhaDaConta(c));
      // The FIRST occurrence of an order wins, as in the planner (a Map keeps the last set).
      const porChave = new Map(c.pedidos.map((p) => [p.chave, p] as const).reverse());
      for (const alvo of alvos) {
        const pedido = porChave.get(alvo.chave);
        const enviarAte = pedido?.enviarAte ?? null;
        evidencia.escrever({
          kind: 'pedido',
          integracaoId: c.integracaoId,
          orderId: alvo.chave,
          pedidoId: alvo.pedidoId,
          acao: alvo.acao,
          fulfillmentStatus: pedido?.fulfillmentStatus ?? null,
          ...(enviarAte !== null ? { enviarAte } : {}),
        });
        escrever(
          `    ${alvo.chave}  ${alvo.acao.padEnd(9)} ${(pedido?.fulfillmentStatus ?? '?').padEnd(17)}` +
            (enviarAte !== null ? ` enviar até ${enviarAte}` : ''),
        );
      }
    } else {
      evidencia.escrever({
        kind: 'plano',
        integracaoId: c.integracaoId,
        nome: c.nome,
        resultado: c.tipo,
        motivo: c.motivo,
        ...(c.tipo === 'nao-lida' ? { classe: c.classe, paginasLidas: c.paginasLidas } : {}),
      });
      escrever(linhaDaConta(c));
    }
  }

  const lidas = relatorio.contas.filter((c) => c.tipo === 'lida');
  const incompleto = relatorioDespachoIncompleto(relatorio);
  evidencia.concluir({
    criadosDesde: relatorio.criadosDesde,
    contas: relatorio.contas.length,
    lidas: lidas.length,
    aDespachar: lidas.reduce((n, c) => n + c.plano.aDespachar, 0),
    criaria: lidas.reduce((n, c) => n + c.plano.criar, 0),
    atualizaria: lidas.reduce((n, c) => n + c.plano.atualizar, 0),
    incompleto,
  });
  if (incompleto) {
    escrever(`${PREFIXO} alguma conta não foi lida (ou foi lida só em parte): saída 1.`);
    return 1;
  }
  return 0;
}

process.exitCode = await main();
