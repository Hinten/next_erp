/**
 * Tries the attendant before customers do: made-up cases with a right answer, or the
 * openings of old chats for a person to read. Runbook: `README.md` in this folder.
 *
 * ⚠️ Run by a person, never by an agent. It only reads Firestore, and it calls Google (paid)
 * only with `--enviar`.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Firestore } from 'firebase-admin/firestore';
import { createVertexConversarFn } from '@delfrance/ai/admin';
import { ProjetoDaCredencialError } from '@delfrance/data/admin/cli';
import { configAtendimentoIaCollection } from '@delfrance/data/admin/collections';
import {
  CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID,
  configAtendimentoIaSchema,
  lerConfigAtendimentoIa,
  PROMPT_PADRAO_ATENDIMENTO_IA,
  type ConfigAtendimentoIa,
  type PromptAtendimentoIa,
} from '@delfrance/schemas';
import { getAdminFirestoreDoProjeto } from '../lib/firebase/admin';
import { ConfigIaRecusadaError, IaIndisponivelError } from '../lib/ia/config';
import { lerPrompt } from '../lib/ia/processarTurno';
import { testarIa } from '../lib/ia/testar';
import {
  ArgumentoError,
  escolherCasos,
  lerArgumentos,
  montarVariantes,
  type QualPrompt,
} from './avaliacao/argumentos';
import { CASOS } from './avaliacao/casos';
import { lerAberturas, relatorioDeConversas, type Comparada } from './avaliacao/conversas';
import { relatorio, resumir, tabela } from './avaliacao/relatorio';
import { custoPrevistoUsd, rodarVariante, type ResultadoDaVariante } from './avaliacao/rodar';

// eslint-disable-next-line no-console -- a script a person runs in a terminal
const dizer = (texto: string) => console.log(texto);

/** From where the command was typed, or from the root of the repository. */
function caminho(digitado: string): string {
  const achado = [resolve(digitado), resolve('..', '..', digitado)].find((c) => existsSync(c));
  if (achado === undefined) throw new ArgumentoError(`Arquivo não encontrado: ${digitado}`);
  return achado;
}

/** The flags win over the environment, which could name another project, host or region. */
function abrir({ projeto, contaDeServico }: { projeto: string; contaDeServico: string }) {
  const arquivo = caminho(contaDeServico);
  for (const v of [
    'FIREBASE_SERVICE_ACCOUNT',
    'FIREBASE_CONFIG',
    // The project of both clients is the one that is checked and set below.
    'GOOGLE_CLOUD_PROJECT',
    'FIRESTORE_EMULATOR_HOST',
    'FIREBASE_DATABASE_ID',
    'GOOGLE_VERTEX_BASE_URL',
    'GOOGLE_GEMINI_BASE_URL',
    'GOOGLE_API_KEY',
    'GEMINI_API_KEY',
  ])
    delete process.env[v];
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH = arquivo;
  process.env.GOOGLE_APPLICATION_CREDENTIALS = arquivo;
  process.env.GOOGLE_CLOUD_LOCATION = 'global';
  return getAdminFirestoreDoProjeto(projeto);
}

async function lerAjustes(
  db: Firestore | null,
  qual: QualPrompt,
): Promise<{ config: ConfigAtendimentoIa; prompt: PromptAtendimentoIa }> {
  if (db === null)
    return { config: configAtendimentoIaSchema.parse({}), prompt: PROMPT_PADRAO_ATENDIMENTO_IA };
  const snap = await configAtendimentoIaCollection
    .docRef(db, {}, CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID)
    .get();
  const config = snap.exists
    ? lerConfigAtendimentoIa(snap.data())
    : configAtendimentoIaSchema.parse({});
  if (!snap.exists) dizer('⚠️ A tela do atendente nunca foi salva: valem os ajustes padrão.');
  if (!config)
    throw new ArgumentoError('As configurações do atendente estão ilegíveis. Abra e salve a tela.');
  let prompt: PromptAtendimentoIa | null = PROMPT_PADRAO_ATENDIMENTO_IA;
  if (qual === 'rascunho') prompt = config.rascunho;
  else if (qual === 'publicado') prompt = await lerPrompt(db, config.versaoPublicada ?? 0);
  if (!prompt) throw new ArgumentoError(`Não há prompt ${qual} nas configurações.`);
  return { config, prompt };
}

/** Owner-only, and `out/` is not in git: old chats are masked, not anonymous. */
function gravar(nome: string, conteudo: string, agora: string): void {
  const pasta = resolve('out');
  mkdirSync(pasta, { recursive: true });
  const arquivo = resolve(pasta, `${agora.replace(/[:.]/g, '-')}-${nome}.md`);
  writeFileSync(arquivo, conteudo, { mode: 0o600, flag: 'wx' });
  dizer(`Relatório: ${arquivo}`);
}

const custo = (valores: (number | null)[]) =>
  valores.includes(null)
    ? 'desconhecido para um dos modelos: confira o preço antes de enviar'
    : `até cerca de US$ ${Math.ceil(valores.reduce<number>((a, v) => a + v!, 0))}`;
const NADA_ENVIADO = 'Nada foi enviado. Acrescente --enviar para chamar o Google.';

async function main(argv: string[]): Promise<boolean> {
  const args = lerArgumentos(argv);
  const db = args.credencial ? abrir(args.credencial) : null;
  const ajustes = await lerAjustes(db, args.prompt);
  const variantes = montarVariantes(args, ajustes);
  const agora = new Date().toISOString();

  if (args.conversas && db) {
    const [variante, outra] = variantes;
    if (!variante || outra)
      throw new ArgumentoError('Com --conversas, escolha um só modelo e um só raciocínio.');
    const { arquivo, contaId, limite } = args.conversas;
    const aberturas = lerAberturas(caminho(arquivo), limite);
    dizer(
      `${aberturas.length} conversas antigas, ${variante.modelo}, prompt ${args.prompt}. ` +
        `Custo ${custo([custoPrevistoUsd(variante, aberturas.length)])}.`,
    );
    if (!args.enviar) return (dizer(NADA_ENVIADO), true);
    const comparadas: Comparada[] = [];
    // What was paid for is written down, whatever stops the rest.
    try {
      for (const [i, a] of aberturas.entries()) {
        try {
          const ia = await testarIa(
            db,
            {
              contaId,
              config: variante.config,
              prompt: variante.prompt,
              mensagens: a.mensagens,
              cliente: { confirmado: false, falhas: 0 },
            },
            { modelo: async () => ({ modelo: variante.modelo }) },
          );
          comparadas.push({ ...a, ia });
        } catch (err) {
          if (!(err instanceof IaIndisponivelError)) throw err;
          comparadas.push({ ...a, ia: { erro: err.message } });
        }
        if ((i + 1) % 10 === 0) dizer(`  ${i + 1} de ${aberturas.length}`);
      }
    } finally {
      if (comparadas.length > 0)
        gravar(
          'conversas-antigas',
          relatorioDeConversas(comparadas, {
            geradoEm: agora,
            prompt: args.prompt,
            previstas: aberturas.length,
          }),
          agora,
        );
    }
    return true;
  }

  const casos = escolherCasos(CASOS, args.casos);
  const turnos = casos.reduce((n, c) => n + c.passos.length, 0) * args.repetir;
  dizer(
    `${casos.length} casos, ${args.repetir} vez(es) cada, ${variantes.length} variante(s) ` +
      `(${[...new Set(variantes.map((v) => v.modelo))].join(', ')}), ` +
      `prompt ${args.prompt}. Custo ${custo(variantes.map((v) => custoPrevistoUsd(v, turnos)))}.`,
  );
  if (!args.enviar) return (dizer(NADA_ENVIADO), true);

  const conversar = createVertexConversarFn();
  const resultados: ResultadoDaVariante[] = [];
  // One at a time: together they would compete for the same quota, and the times would lie.
  for (const v of variantes) {
    dizer(`  ${v.modelo}, raciocínio ${v.config.raciocinio ?? 'do modelo'}…`);
    resultados.push(await rodarVariante(v, casos, args.repetir, { conversar }));
    if (resultados.at(-1)!.erro) break;
  }
  dizer(`\n${tabela(resultados)}\n`);
  gravar(
    'avaliacao',
    relatorio(resultados, { geradoEm: agora, prompt: args.prompt, repetir: args.repetir }),
    agora,
  );
  const erro = resultados.at(-1)?.erro;
  if (erro) throw erro.causa;
  return resultados.every((r) => resumir(r).veredito === 'aprovada');
}

try {
  if (!(await main(process.argv.slice(2)))) process.exitCode = 1;
} catch (err) {
  const esperado =
    err instanceof ArgumentoError ||
    err instanceof ProjetoDaCredencialError ||
    err instanceof ConfigIaRecusadaError;
  if (!esperado) throw err;
  console.error(err.message);
  process.exitCode = 1;
}
