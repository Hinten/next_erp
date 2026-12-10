import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { lerCaminhoJsonl } from './guardas';
import type { Argumento, Comando, Saida } from './tipos';

/**
 * Runs one command for the orchestrator: tee to a log file and to the
 * console, kill it on its timeout, and hand back everything the evaluators
 * read.
 *
 * Windows: `pnpm`, `gcloud` and `firebase` are `.cmd` shims, and Node refuses
 * to spawn a `.cmd` without a shell (CVE-2024-27980), so on win32 the command
 * line goes through `cmd.exe` and every argument is quoted by
 * {@link citarParaCmd}. Elsewhere there is no shell at all.
 */

const EH_WINDOWS = process.platform === 'win32';

/**
 * Quote one argument for `cmd.exe` (only when it needs it).
 *
 * Two parsers read the result: `cmd.exe`, which toggles its quote state on
 * every `"` (so an embedded quote is written `""` — two toggles, never an
 * unquoted `&` exposed), and the child's C runtime, where a run of
 * backslashes right before a `"` is an ESCAPE: `C:\out\` quoted naively as
 * `"C:\out\"` reaches the child as `C:\out"`. So any run of backslashes that
 * precedes a `"` — embedded or the closing one — is doubled.
 */
export function citarParaCmd(arg: string): string {
  if (arg !== '' && !/[\s"&|<>^()%!,;=]/.test(arg)) return arg;
  const corpo = arg.replace(/(\\*)"/g, '$1$1""').replace(/(\\+)$/, '$1$1');
  return `"${corpo}"`;
}

export function valorDoArgumento(arg: Argumento): string {
  return typeof arg === 'string' ? arg : arg.segredo;
}

/** The command as it may be logged: secrets masked. */
export function comandoLegivel(comando: Comando): string {
  const args = comando.args.map((a) => (typeof a === 'string' ? citarParaCmd(a) : '***'));
  return [comando.programa, ...args].join(' ');
}

export interface Ambiente {
  raizRepo: string;
  raizMigrations: string;
  /** Environment for every child (credentials pinned by the orchestrator). */
  env: NodeJS.ProcessEnv;
  /** Mirror child output on the console. */
  eco: (texto: string) => void;
}

export interface Executor {
  rodar(comando: Comando, arquivoSaida: string, limiteMin: number): Promise<Saida>;
}

function executavel(programa: Comando['programa']): string {
  if (programa === 'node') return process.execPath;
  return programa;
}

/** Kill the whole process tree (cmd.exe → pnpm → tsx → node on Windows). */
function matarArvore(pid: number): void {
  if (EH_WINDOWS) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    process.kill(-pid, 'SIGKILL');
  }
}

export function executorReal(ambiente: Ambiente): Executor {
  return {
    rodar(comando, arquivoSaida, limiteMin) {
      mkdirSync(dirname(arquivoSaida), { recursive: true });
      const arquivo = createWriteStream(arquivoSaida, { flags: 'a' });
      const cwd = comando.cwd === 'repo' ? ambiente.raizRepo : ambiente.raizMigrations;
      const env = { ...ambiente.env, ...comando.env };
      const valores = comando.args.map(valorDoArgumento);
      const inicio = Date.now();
      arquivo.write(
        `$ ${comandoLegivel(comando)}\n# cwd=${cwd} início=${new Date(inicio).toISOString()}\n`,
      );

      const filho = EH_WINDOWS
        ? spawn([executavel(comando.programa), ...valores].map(citarParaCmd).join(' '), {
            cwd,
            env,
            shell: true,
            windowsHide: true,
          })
        : spawn(executavel(comando.programa), valores, { cwd, env, detached: true });

      let texto = '';
      const receber = (pedaco: Buffer): void => {
        const s = pedaco.toString('utf8');
        texto += s;
        arquivo.write(s);
        ambiente.eco(s);
      };
      filho.stdout?.on('data', receber);
      filho.stderr?.on('data', receber);

      let estourouTempo = false;
      const timer = setTimeout(() => {
        estourouTempo = true;
        if (filho.pid !== undefined) matarArvore(filho.pid);
      }, limiteMin * 60_000);

      return new Promise<Saida>((resolver) => {
        let terminado = false;
        const terminar = (codigo: number | null): void => {
          // `error` and `close` can both fire for one child.
          if (terminado) return;
          terminado = true;
          clearTimeout(timer);
          const duracaoMs = Date.now() - inicio;
          arquivo.write(
            `\n# fim código=${String(codigo)} duração=${Math.round(duracaoMs / 1000)}s\n`,
          );
          arquivo.end(() =>
            resolver({
              codigo,
              texto,
              logJsonl: lerCaminhoJsonl(texto),
              duracaoMs,
              estourouTempo,
            }),
          );
        };
        filho.on('error', (erro) => {
          receber(Buffer.from(`\n[orquestrador] não iniciou: ${erro.message}\n`));
          terminar(-1);
        });
        filho.on('close', (codigo) => terminar(codigo));
      });
    },
  };
}
