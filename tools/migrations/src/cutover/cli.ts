import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { uptime } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isMainModule, MigrationArgError } from '../runner';
import { manterAcordado } from './acordado';
import {
  carregarConfig,
  carregarParametrosHash,
  ConfigInvalidaError,
  type CutoverConfig,
} from './config';
import {
  adquirirTrava,
  comVariaveis,
  estadoInicial,
  lerEstado,
  RefazerRecusadoError,
  refazerPasso,
  salvarEstado,
  TravaError,
} from './estado';
import { encerrarFilhos, executorReal, observarFilhos, processoVivo } from './executar';
import { VAR } from './gcloud';
import { estadoDoPasso, formatarDuracao, rodarPassos, type ResultadoFase } from './orquestrador';
import { montarPlano } from './plano';
import { formatarPreflight, rodarPreflight } from './preflight';
import { escreverRelatorio, gerarRelatorio } from './relatorio';
import type { ArquivoEstado, Fase, Passo } from './tipos';

/**
 * The overnight cutover, one command:
 *
 *   pnpm --filter @delfrance/migrations cutover --config <cutover.config.json> --preflight
 *   pnpm --filter @delfrance/migrations cutover --config <…> --simular
 *   pnpm --filter @delfrance/migrations cutover --config <…> --fase noite --confirmo-congelado
 *   pnpm --filter @delfrance/migrations cutover --config <…> --status
 *   pnpm --filter @delfrance/migrations cutover --config <…> --refazer <passo> [--fase <fase>]
 *   pnpm --filter @delfrance/migrations cutover --config <…> --fase manha
 *
 * Resume after ANY interruption (crash, reboot, Ctrl-C): run the same `--fase`
 * command again. See `tools/migrations/cutover.README.md`.
 *
 * ⚠️ Never launched by agents (root CLAUDE.md rule 8): it moves and rewrites
 * the production data.
 */

const RAIZ_MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RAIZ_REPO = resolve(RAIZ_MIGRATIONS, '..', '..');

export interface ArgsCli {
  config: string;
  fase: Fase | null;
  preflight: boolean;
  status: boolean;
  simular: boolean;
  so: string | null;
  refazer: string | null;
  ate: string | null;
  confirmoCongelado: boolean;
}

const FASES: readonly Fase[] = ['noite', 'manha', 'depois'];

function imprimir(texto: string): void {
  process.stdout.write(`${texto}\n`);
}

export function lerArgs(argv: readonly string[]): ArgsCli {
  const args: ArgsCli = {
    config: '',
    fase: null,
    preflight: false,
    status: false,
    simular: false,
    so: null,
    refazer: null,
    ate: null,
    confirmoCongelado: false,
  };
  const valor = (flag: string, v: string | undefined): string => {
    if (v === undefined || v === '' || v.startsWith('--'))
      throw new MigrationArgError(`${flag} precisa de um valor`);
    return v;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--config') args.config = valor(arg, argv[++i]);
    else if (arg === '--fase') {
      const fase = valor(arg, argv[++i]);
      if (!FASES.includes(fase as Fase))
        throw new MigrationArgError(`--fase: ${FASES.join(' | ')}`);
      args.fase = fase as Fase;
    } else if (arg === '--so') args.so = valor(arg, argv[++i]);
    else if (arg === '--refazer') args.refazer = valor(arg, argv[++i]);
    else if (arg === '--ate') args.ate = valor(arg, argv[++i]);
    else if (arg === '--preflight') args.preflight = true;
    else if (arg === '--status') args.status = true;
    else if (arg === '--simular') args.simular = true;
    else if (arg === '--confirmo-congelado') args.confirmoCongelado = true;
    else throw new MigrationArgError(`flag desconhecida: ${arg}`);
  }
  if (args.config === '')
    throw new MigrationArgError('--config <cutover.config.json> é obrigatório');
  const modos = [
    args.preflight,
    args.status,
    args.simular,
    args.fase !== null || args.refazer !== null,
  ].filter(Boolean);
  if (modos.length !== 1) {
    throw new MigrationArgError(
      'escolha um modo: --preflight | --status | --simular | --fase <fase> | --refazer <passo>',
    );
  }
  if ((args.so !== null || args.ate !== null) && args.fase === null) {
    throw new MigrationArgError('--so e --ate só valem com --fase');
  }
  if (args.fase === 'noite' && !args.confirmoCongelado) {
    throw new MigrationArgError(
      '--fase noite exige --confirmo-congelado: o Flutter está só-leitura para os operadores e o export pode começar',
    );
  }
  return args;
}

/** The steps one `--fase` run walks, after `--so` / `--ate`. */
export function selecionarPassos(
  plano: readonly Passo[],
  fase: Fase,
  so: string | null,
  ate: string | null,
): Passo[] {
  let passos = plano.filter((p) => p.fase === fase);
  if (so !== null) {
    passos = passos.filter((p) => p.id === so);
    if (passos.length === 0)
      throw new MigrationArgError(`--so ${so}: não há esse passo na fase ${fase}`);
  }
  if (ate !== null) {
    const indice = passos.findIndex((p) => p.id === ate);
    if (indice < 0) throw new MigrationArgError(`--ate ${ate}: não há esse passo na fase ${fase}`);
    passos = passos.slice(0, indice + 1);
  }
  return passos;
}

/** `--simular`: the ordered plan with estimates; runs nothing. */
export function simular(
  plano: readonly Passo[],
  estado: ArquivoEstado | null,
  config: CutoverConfig,
): string {
  const linhas: string[] = [];
  for (const fase of FASES) {
    const passos = plano.filter((p) => p.fase === fase);
    let acumulado = 0;
    linhas.push(`\n== ${fase} ==`);
    for (const passo of passos) {
      const pula = passo.pularPorque !== undefined;
      if (!pula) acumulado += passo.estimativaMin;
      const situacao = estado === null ? '' : ` [${estadoDoPasso(estado, passo)}]`;
      const subs = passo.subs.map((s) => s.id).join(' → ');
      linhas.push(
        `${pula ? '  –' : `  ${formatarDuracao(acumulado * 60_000).padStart(7)}`}  ${passo.id.padEnd(36)} ` +
          `${pula ? `(pulado: ${passo.pularPorque})` : `~${passo.estimativaMin} min  ${subs}`}${situacao}`,
      );
    }
    linhas.push(`  total estimado: ${formatarDuracao(acumulado * 60_000)}`);
  }
  if (config.pularConferencia.length > 0) {
    linhas.push(`\nconferências puladas (pularConferencia): ${config.pularConferencia.join(', ')}`);
  }
  return linhas.join('\n');
}

/**
 * The environment every child inherits. The new project's key is exported
 * BOTH ways (path and inline JSON) because the readers differ: `tools/migrations`
 * prefers the path, the mercado-livre app and the key-walk probe prefer the
 * inline JSON. `dotenv-cli` never overrides a variable that is already set, so
 * nothing in `.env.local` can point a pass at staging. `GOOGLE_APPLICATION_CREDENTIALS`
 * is dropped so the gcloud/firebase CLIs use the `--account` each call names.
 */
export function ambienteFilhos(
  config: CutoverConfig,
  base: NodeJS.ProcessEnv,
  chave: string,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...base,
    FIREBASE_SERVICE_ACCOUNT: JSON.stringify(JSON.parse(chave)),
    FIREBASE_SERVICE_ACCOUNT_PATH: config.novo.serviceAccount,
    FIREBASE_PROJECT_ID: config.novo.projeto,
    FIREBASE_DATABASE_ID: 'default',
  };
  delete env.GOOGLE_APPLICATION_CREDENTIALS;
  return env;
}

/** Every path the orchestrator keeps under one project's state folder. */
export function caminhosDoEstado(dirEstado: string) {
  return {
    caminhoEstado: join(dirEstado, 'estado.json'),
    caminhoRelatorio: join(dirEstado, 'RELATORIO.md'),
    dirLogs: join(dirEstado, 'logs'),
    arquivoUsuarios: join(dirEstado, 'auth', 'users.json'),
  };
}

/**
 * Create the folders a run writes into. `firebase auth:export` never creates
 * its own: on the first real night it failed with ENOENT, which the CLI reports
 * only as "An unexpected error has occurred".
 */
export function criarPastasDoEstado(caminhos: ReturnType<typeof caminhosDoEstado>): void {
  mkdirSync(caminhos.dirLogs, { recursive: true });
  mkdirSync(dirname(caminhos.arquivoUsuarios), { recursive: true });
}

function carimbo(agora: Date): string {
  return agora.toISOString().slice(0, 16).replace(/[-:T]/g, '');
}

async function main(argv: readonly string[]): Promise<void> {
  const args = lerArgs(argv);
  const config = carregarConfig(args.config);
  const dirEstado = join(RAIZ_MIGRATIONS, 'out', 'cutover', config.novo.projeto);
  const caminhos = caminhosDoEstado(dirEstado);
  const { caminhoEstado, caminhoRelatorio, dirLogs, arquivoUsuarios } = caminhos;
  const comandoBase = `pnpm --filter @delfrance/migrations cutover --config ${resolve(args.config)}`;
  const plano = montarPlano({
    config,
    arquivoUsuarios,
    parametrosHash: () => carregarParametrosHash(config.auth.parametrosHash),
  });

  if (args.simular) {
    imprimir(simular(plano, lerEstado(caminhoEstado), config));
    return;
  }
  if (args.status) {
    const estado = lerEstado(caminhoEstado);
    if (estado === null) {
      imprimir(`Nenhum estado ainda em ${caminhoEstado}.`);
      return;
    }
    imprimir(gerarRelatorio(estado, plano, { comandoBase, agora: new Date() }));
    return;
  }

  criarPastasDoEstado(caminhos);
  const arquivoLog = join(dirLogs, 'orquestrador.log');
  const log = (linha: string): void => {
    const carimbada = `[${new Date().toLocaleTimeString('pt-BR')}] ${linha}`;
    imprimir(carimbada);
    appendFileSync(arquivoLog, `${carimbada}\n`, 'utf8');
  };
  const env = ambienteFilhos(config, process.env, readFileSync(config.novo.serviceAccount, 'utf8'));
  const executor = executorReal({
    raizRepo: RAIZ_REPO,
    raizMigrations: RAIZ_MIGRATIONS,
    env,
    eco: (texto) => process.stdout.write(texto),
  });
  const executorQuieto = executorReal({
    raizRepo: RAIZ_REPO,
    raizMigrations: RAIZ_MIGRATIONS,
    env,
    eco: () => undefined,
  });
  const preflight = async (): Promise<boolean> => {
    log('preflight…');
    const resultados = await rodarPreflight({
      executor: executorQuieto,
      dirSaidas: dirLogs,
      raizRepo: RAIZ_REPO,
      raizMigrations: RAIZ_MIGRATIONS,
      config,
      env,
    });
    imprimir(formatarPreflight(resultados));
    const falhas = resultados.filter((r) => r.nivel === 'falha');
    if (falhas.length > 0) log(`✗ preflight: ${falhas.length} falha(s) — nada foi executado`);
    return falhas.length === 0;
  };

  if (args.preflight) {
    if (!(await preflight())) process.exitCode = 1;
    return;
  }

  let pararAcordado = (): void => undefined;
  const escreverRelatorioFinal = (paradoEm: string | null): void => {
    const final = lerEstado(caminhoEstado);
    if (final === null) return;
    escreverRelatorio(
      caminhoRelatorio,
      gerarRelatorio(final, plano, { comandoBase, agora: new Date(), paradoEm }),
    );
  };
  /**
   * Ctrl-C, a closed window, a lost lock: kill the running command's tree
   * BEFORE exiting, so no apply keeps writing behind a resume. Its record
   * stays `rodando`, which the next run re-runs from the start.
   */
  let encerrando = false;
  const encerrar = (motivo: string, codigo: number): void => {
    if (encerrando) return;
    encerrando = true;
    const mortos = encerrarFilhos();
    log(
      `■ ${motivo}${mortos.length > 0 ? ` — comando em andamento encerrado (pid ${mortos.join(', ')})` : ''}. ` +
        'Rode o mesmo comando para retomar.',
    );
    pararAcordado();
    escreverRelatorioFinal(null);
    trava.liberar();
    process.exit(codigo);
  };
  const trava = adquirirTrava(join(dirEstado, '.lock'), {
    processoVivo,
    inicioDoSistemaMs: Date.now() - uptime() * 1000,
    aoPerder: () => encerrar('outro orquestrador assumiu a trava', 1),
  });
  observarFilhos((pids) => trava.registrarFilhos(pids));
  for (const sinal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) {
    process.on(sinal, () => encerrar(`interrompido (${sinal})`, 130));
  }
  // A crash (an exception nobody narrows) must not orphan a command either.
  process.on('exit', () => {
    encerrarFilhos();
  });
  let resultado: ResultadoFase | null = null;
  try {
    const agora = new Date();
    let estado =
      lerEstado(caminhoEstado) ??
      comVariaveis(
        estadoInicial(config.novo.projeto, agora),
        { [VAR.carimbo]: carimbo(agora) },
        agora,
      );
    if (estado.projeto !== config.novo.projeto) {
      throw new ConfigInvalidaError([
        `estado.json é do projeto ${estado.projeto}, a config aponta ${config.novo.projeto}`,
      ]);
    }
    salvarEstado(caminhoEstado, estado);

    if (args.refazer !== null) {
      const passo = plano.find((p) => p.id === args.refazer);
      if (passo === undefined)
        throw new MigrationArgError(`--refazer ${args.refazer}: passo desconhecido`);
      estado = refazerPasso(estado, passo, new Date());
      salvarEstado(caminhoEstado, estado);
      log(`↺ ${passo.id}: marcado para refazer`);
    }
    if (args.fase === null) return;

    const passos = selecionarPassos(plano, args.fase, args.so, args.ate);
    if (!(await preflight())) {
      process.exitCode = 1;
      return;
    }
    pararAcordado = manterAcordado(log);
    log(`fase ${args.fase}: ${passos.length} passo(s) · estado ${caminhoEstado}`);
    log(`relatório: ${caminhoRelatorio}`);
    resultado = await rodarPassos(passos, plano, estado, {
      executor,
      dirSaidas: dirLogs,
      persistir: (novo) => {
        salvarEstado(caminhoEstado, novo);
        escreverRelatorio(
          caminhoRelatorio,
          gerarRelatorio(novo, plano, { comandoBase, agora: new Date(), emAndamento: true }),
        );
      },
      log,
      dormir: (ms) => new Promise((ok) => setTimeout(ok, ms)),
      agora: () => new Date(),
    });
    const ruins = passos.filter((p) =>
      ['falhou', 'retido'].includes(estadoDoPasso(resultado!.estado, p)),
    );
    if (resultado.paradoEm !== null || ruins.length > 0) process.exitCode = 1;
    log(
      resultado.paradoEm !== null
        ? `■ fase ${args.fase} parada no passo crítico ${resultado.paradoEm}`
        : `fase ${args.fase} terminou${ruins.length > 0 ? ` com ${ruins.length} passo(s) retido(s)/falho(s)` : ''}`,
    );
  } finally {
    pararAcordado();
    escreverRelatorioFinal(resultado?.paradoEm ?? null);
    observarFilhos(null);
    trava.liberar();
  }
}

if (isMainModule(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (err) {
    if (
      !(err instanceof MigrationArgError) &&
      !(err instanceof ConfigInvalidaError) &&
      !(err instanceof TravaError) &&
      !(err instanceof RefazerRecusadoError)
    ) {
      throw err;
    }
    console.error(err.message);
    process.exitCode = 1;
  }
}
