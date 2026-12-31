/* eslint-disable no-console -- a CLI: stdout is the report the operator reads */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as esperar } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import type { AiPromptRequest } from '@delfrance/ai';
import {
  AiUnparseableAnswerError,
  CONFIG_IA_MODELO_PADRAO,
  VertexApiError,
  createVertexGenerateFn,
  type GenerateFn,
} from '@delfrance/ai/admin';
import { migrationCredentials, resolveCredentialPath } from '../admin';
import { MigrationArgError, emPiscinaOrdenada, isMainModule } from '../runner';
import {
  MINIMO_DE_PESSOAS,
  amostrarFrases,
  contarIntencoes,
  emMarkdown,
  escolherModelos,
  frasesDe,
  lerFaceta,
  lerGrupos,
  lerPlaybook,
  limpar,
  pedidoDeFaceta,
  pedidoDeGrupos,
  pedidoDePlaybook,
  type Analise,
  type FacetaDaSessao,
  type Intencao,
  type Playbook,
  type Secao,
} from './analise';
import { codigoDeConferencia, linhas } from './coletar';
import { amostrar, estimarCustoUsd, transcrever, type SessaoExportada } from './sessoes';

/**
 * `analisar:chats` — sends the MASKED visits to Vertex and writes a draft for a
 * person to correct (runbook: `mineracao-chats.README.md`). It never opens
 * Firestore. Without `--enviar` it only prints what it would send and cost.
 *
 *   pnpm --filter @delfrance/migrations analisar:chats --project <id> \
 *        --service-account <path> --pasta out/mineracao-chats/<run> \
 *        --conferido <code from the end of amostra-conferencia.md> [--enviar]
 *        [--limite <visits>] [--modelo <id>]
 */

const CHAMADAS_EM_VOO = 8;
/** Seven, so that the waits add up to more than a one-minute quota window. */
const TENTATIVAS = 7;
const ESPERA_MS = 2_000;

/**
 * Quota, overload and a dropped connection pass; anything else is a real problem
 * and stops the run. Node's `fetch` reports a drop as a bare `TypeError`.
 */
const transitorio = (err: unknown): boolean =>
  (err instanceof VertexApiError && (err.status === 429 || err.status >= 500)) ||
  (err instanceof TypeError && (err.message === 'fetch failed' || err.message === 'terminated'));

/**
 * One call. `null` when the model answered something that is not JSON, twice —
 * one bad answer must not stop thousands of good ones.
 */
export async function perguntar(
  gerar: GenerateFn,
  model: string,
  request: AiPromptRequest,
  esperaMs = ESPERA_MS,
): Promise<unknown> {
  let ilegiveis = 0;
  for (let tentativa = 1; ; tentativa += 1) {
    try {
      return await gerar({ model, request });
    } catch (err) {
      if (err instanceof AiUnparseableAnswerError) {
        ilegiveis += 1;
        if (ilegiveis === 2) return null;
        // `>=`: an unreadable answer on the last try would step over the ceiling.
      } else if (!transitorio(err) || tentativa >= TENTATIVAS) throw err;
      else {
        // Spread out, or the calls in flight would all come back together.
        await esperar(esperaMs * 2 ** (tentativa - 1) * (1 + Math.random() / 2));
      }
    }
  }
}

export interface EntradaDaAnalise {
  sessoes: readonly SessaoExportada[];
  /** Read by an earlier run of the same export; not asked again. */
  prontas: readonly FacetaDaSessao[];
  modelo: string;
  gerar: GenerateFn;
  /** Called as each visit is read, so an interrupted run keeps what it paid for. */
  aoLer: (f: FacetaDaSessao) => void;
  geradoEm: string;
}

export async function analisar(e: EntradaDaAnalise): Promise<Analise> {
  const porId = new Map(e.sessoes.map((s) => [s.sessao, s]));
  const facetas = e.prontas.filter((f) => porId.has(f.sessao));
  const lidas = new Set(facetas.map((f) => f.sessao));
  let falhas = 0;

  const leitura = await emPiscinaOrdenada(
    e.sessoes.filter((s) => !lidas.has(s.sessao)),
    CHAMADAS_EM_VOO,
    async (s) => {
      const f = lerFaceta(await perguntar(e.gerar, e.modelo, pedidoDeFaceta(s)), s);
      if (f === null) falhas += 1;
      else {
        facetas.push(f);
        e.aoLer(f);
      }
    },
  );
  if (leitura.primeiraFalha) throw leitura.primeiraFalha.reason;

  const agrupar = async (assunto: string, ler: Parameters<typeof frasesDe>[1]): Promise<Secao> => {
    const todas = frasesDe(facetas, ler);
    const itens = amostrarFrases(todas);
    const secao = { grupos: [], frases: itens.length, total: todas.length, falhou: false };
    if (new Set(itens.map((i) => i.pessoa)).size < MINIMO_DE_PESSOAS) return secao;
    const resposta = await perguntar(e.gerar, e.modelo, pedidoDeGrupos(assunto, itens));
    const grupos = lerGrupos(resposta, itens);
    return grupos === null ? { ...secao, falhou: true } : { ...secao, grupos };
  };

  const intencoes = contarIntencoes(facetas);
  const playbooks: Playbook[] = [];
  const playbooksQueFalharam: Intencao[] = [];
  for (const { intencao } of intencoes) {
    const modelos = escolherModelos(intencao, facetas, porId);
    if (intencao === 'outro' || modelos.length < MINIMO_DE_PESSOAS) continue;
    const p = lerPlaybook(
      await perguntar(e.gerar, e.modelo, pedidoDePlaybook(intencao, modelos)),
      intencao,
    );
    if (p === null) playbooksQueFalharam.push(intencao);
    else playbooks.push(p);
  }

  const conteudo = limpar({
    playbooks,
    perguntas: await agrupar('perguntas de clientes', (f) => f.perguntas),
    objecoes: await agrupar('objeções de clientes', (f) => f.objecoes),
    politicas: await agrupar('regras da loja ditas por atendentes', (f) => f.politicas),
    motivosDevolucao: await agrupar(
      'motivos de troca ou devolução de roupas',
      (f) => f.motivoDevolucao,
    ),
    motivosTransferencia: await agrupar(
      'motivos para passar a conversa a outra pessoa',
      (f) => f.motivoTransferencia,
    ),
  });
  return {
    versao: 1,
    geradoEm: e.geradoEm,
    modelo: e.modelo,
    sessoes: facetas.length,
    falhas,
    intencoes,
    playbooksQueFalharam,
    ...conteudo,
  };
}

/* ----------------------------------- CLI ---------------------------------- */

const lerLinhas = <T>(arquivo: string): T[] =>
  readFileSync(arquivo, 'utf8')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as T);

/**
 * The visits an earlier run already paid for. A run killed mid-write leaves a cut
 * last line; that one is dropped and the file rewritten, so the next append does
 * not glue a good line to it. A broken line anywhere else is not that, and throws.
 */
export function lerProntas(arquivo: string): FacetaDaSessao[] {
  if (!existsSync(arquivo)) return [];
  const conteudo = readFileSync(arquivo, 'utf8');
  const fim = conteudo.lastIndexOf('\n') + 1;
  if (fim < conteudo.length) writeFileSync(arquivo, conteudo.slice(0, fim), { mode: 0o600 });
  return lerLinhas<FacetaDaSessao>(arquivo);
}

async function main(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      project: { type: 'string' },
      'service-account': { type: 'string' },
      pasta: { type: 'string' },
      conferido: { type: 'string' },
      modelo: { type: 'string', default: CONFIG_IA_MODELO_PADRAO },
      limite: { type: 'string' },
      enviar: { type: 'boolean', default: false },
    },
  });
  const { project, pasta, conferido } = values;
  const conta = values['service-account'];
  if (!project || !pasta || !conta) {
    throw new MigrationArgError('--project, --service-account and --pasta are required.');
  }
  const limite = values.limite === undefined ? Number.POSITIVE_INFINITY : Number(values.limite);
  if (!(limite >= 1)) throw new MigrationArgError('--limite must be a positive number.');

  const arquivo = resolve(pasta, 'sessoes.jsonl');
  if (conferido !== codigoDeConferencia(readFileSync(arquivo, 'utf8'))) {
    throw new MigrationArgError(
      '--conferido does not match this export. Read amostra-conferencia.md to the end; the code is on its last line.',
    );
  }
  const sessoes = amostrar(lerLinhas<SessaoExportada>(arquivo), limite);
  const arquivoDeFacetas = resolve(
    pasta,
    `facetas-${values.modelo.replace(/[^\w.-]/g, '_')}.jsonl`,
  );
  const prontas = lerProntas(arquivoDeFacetas);
  const caracteres = sessoes.reduce((n, s) => n + transcrever(s.turnos).length, 0);
  console.log(
    `${sessoes.length} sessões (${prontas.length} já lidas), modelo ${values.modelo}, projeto ${project}. ` +
      `Custo estimado, se todas: US$ ${estimarCustoUsd(sessoes.length, caracteres)}`,
  );
  if (values.modelo !== CONFIG_IA_MODELO_PADRAO) {
    console.log(
      `⚠️ O custo usa o preço de ${CONFIG_IA_MODELO_PADRAO}. Confira o preço de ${values.modelo} antes de enviar.`,
    );
  }
  if (!values.enviar) {
    console.log('Nada foi enviado. Acrescente --enviar para mandar ao Vertex.');
    return;
  }

  // The model client reads all of this from the environment. The flags win, and
  // whatever could send the chats to another host, account or region is removed.
  migrationCredentials(project, conta);
  delete process.env.GOOGLE_VERTEX_BASE_URL;
  delete process.env.GOOGLE_GEMINI_BASE_URL;
  delete process.env.GOOGLE_API_KEY;
  delete process.env.GEMINI_API_KEY;
  process.env.GOOGLE_CLOUD_LOCATION = 'global';
  process.env.GOOGLE_CLOUD_PROJECT = project;
  process.env.GOOGLE_APPLICATION_CREDENTIALS = resolveCredentialPath(conta);

  const analise = await analisar({
    sessoes,
    prontas,
    modelo: values.modelo,
    gerar: createVertexGenerateFn(),
    aoLer: (f) => appendFileSync(arquivoDeFacetas, linhas([f]), { mode: 0o600 }),
    geradoEm: new Date().toISOString(),
  });
  writeFileSync(resolve(pasta, 'analise.json'), JSON.stringify(analise, null, 2), { mode: 0o600 });
  writeFileSync(resolve(pasta, 'analise.md'), emMarkdown(analise), { mode: 0o600 });
  console.log(`${analise.sessoes} sessões lidas, ${analise.falhas} falhas.`);
  console.log(`Rascunho em ${resolve(pasta, 'analise.md')}. Corrija antes de usar.`);
}

if (isMainModule(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof MigrationArgError)) throw err;
    console.error(err.message);
    process.exitCode = 1;
  }
}
