import { randomUUID } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { hostname } from 'node:os';
import type { ArquivoEstado, Passo, RegistroSub } from './tipos';

/**
 * The control file that makes the night resumable: `estado.json`, one record
 * per sub-run, rewritten ATOMICALLY (temp file + rename) after every change, so
 * a power cut leaves either the previous state or the new one — never half a
 * JSON document.
 *
 * Resume rules (applied by the orchestrator, documented in the README):
 *  - `ok` / `aviso`  → done, never run again (unless `--refazer`);
 *  - `rodando`       → the process died mid-run: run it again from the start
 *                      (every migration is idempotent; a gcloud wait re-polls
 *                      the stored operation instead of starting a new one);
 *  - `falhou`        → run again on the next start (a retry after the cause
 *                      is fixed);
 *  - `retido`        → held by a guard: stays held until `--refazer <passo>`,
 *                      because re-running the same census on the same data
 *                      would hold it again;
 *  - `pulado`        → recomputed on every start (it only ever means "a
 *                      dependency did not finish" or "the config skips it").
 */

export function chave(passo: string, sub: string): string {
  return `${passo}/${sub}`;
}

export function estadoInicial(projeto: string, agora: Date): ArquivoEstado {
  const iso = agora.toISOString();
  return { versao: 1, projeto, criadoEm: iso, atualizadoEm: iso, variaveis: {}, subs: {} };
}

export function registroDe(estado: ArquivoEstado, passo: string, sub: string): RegistroSub {
  return estado.subs[chave(passo, sub)] ?? { estado: 'pendente', tentativas: 0 };
}

/** Pure: a copy of `estado` with one sub-run's record replaced by `patch` over it. */
export function comRegistro(
  estado: ArquivoEstado,
  passo: string,
  sub: string,
  patch: Partial<RegistroSub>,
  agora: Date,
): ArquivoEstado {
  const atual = registroDe(estado, passo, sub);
  return {
    ...estado,
    atualizadoEm: agora.toISOString(),
    subs: { ...estado.subs, [chave(passo, sub)]: { ...atual, ...patch } },
  };
}

/** Pure: remember variables (operation names, the export prefix, a manifest path). */
export function comVariaveis(
  estado: ArquivoEstado,
  variaveis: Record<string, string>,
  agora: Date,
): ArquivoEstado {
  return {
    ...estado,
    atualizadoEm: agora.toISOString(),
    variaveis: { ...estado.variaveis, ...variaveis },
  };
}

/**
 * Pure: what a fresh start sees. `pulado` is derived state — a dependency that
 * failed last night may be fixed now — so it is cleared and re-evaluated.
 */
export function prepararRetomada(estado: ArquivoEstado): ArquivoEstado {
  const subs: Record<string, RegistroSub> = {};
  for (const [k, r] of Object.entries(estado.subs)) {
    subs[k] = r.estado === 'pulado' ? { estado: 'pendente', tentativas: r.tentativas } : r;
  }
  return { ...estado, subs };
}

export class RefazerRecusadoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RefazerRecusadoError';
  }
}

/**
 * Pure: reset one step so the next start runs it again — after a held item was
 * fixed by hand, or to re-run a check. A step with `naoRefazerAntesDe` keeps
 * the sub-runs BEFORE that one once it has been attempted: WhatsApp must never
 * generate a second manifest over copies already written (its README), so a
 * `--refazer whatsapp` after the apply started resets only the apply and the
 * verification, and keeps the manifest.
 */
export function refazerPasso(estado: ArquivoEstado, passo: Passo, agora: Date): ArquivoEstado {
  let inicio = 0;
  if (passo.naoRefazerAntesDe !== undefined) {
    const indice = passo.subs.findIndex((s) => s.id === passo.naoRefazerAntesDe);
    if (indice < 0) {
      throw new RefazerRecusadoError(
        `${passo.id}: naoRefazerAntesDe aponta para um sub inexistente (${passo.naoRefazerAntesDe})`,
      );
    }
    if (registroDe(estado, passo.id, passo.naoRefazerAntesDe).tentativas > 0) inicio = indice;
  }
  let novo = estado;
  for (const sub of passo.subs.slice(inicio)) {
    novo = comRegistro(
      novo,
      passo.id,
      sub.id,
      {
        estado: 'pendente',
        tentativas: 0,
        motivo: undefined,
        detalhes: undefined,
        reter: undefined,
      },
      agora,
    );
  }
  return novo;
}

export function lerEstado(caminho: string): ArquivoEstado | null {
  if (!existsSync(caminho)) return null;
  const bruto = JSON.parse(readFileSync(caminho, 'utf8')) as ArquivoEstado;
  if (bruto.versao !== 1) {
    throw new Error(`estado.json de outra versão (${String(bruto.versao)}): ${caminho}`);
  }
  return bruto;
}

export function salvarEstado(caminho: string, estado: ArquivoEstado): void {
  escreverAtomico(caminho, `${JSON.stringify(estado, null, 2)}\n`);
}

/**
 * The codes Windows answers a rename with while another program (antivirus,
 * search indexer, backup) holds the target open for a moment.
 */
const RENOMEAR_TRANSITORIO = new Set(['EPERM', 'EACCES', 'EBUSY']);

/**
 * Retry a rename that failed for one of those reasons, ~2.6 s in all (the
 * graceful-fs approach). A night run renames the state, the report and the
 * lock thousands of times; one scanner holding a file must not crash it.
 */
export function renomearComRetentativa(
  renomear: () => void,
  esperar: (ms: number) => void,
  windows: boolean,
): void {
  for (let tentativa = 0; ; tentativa += 1) {
    try {
      renomear();
      return;
    } catch (err) {
      const codigo = codigoErrno(err);
      const transitorio = windows && codigo !== undefined && RENOMEAR_TRANSITORIO.has(codigo);
      if (!transitorio || tentativa >= 9) throw err;
      esperar(Math.min(400, 20 * 2 ** tentativa));
    }
  }
}

function esperaSincrona(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Atomic write: temp file + rename, so a crash mid-write leaves the previous file intact. */
export function escreverAtomico(caminho: string, conteudo: string): void {
  mkdirSync(dirname(caminho), { recursive: true });
  const temporario = `${caminho}.${process.pid}.tmp`;
  writeFileSync(temporario, conteudo, 'utf8');
  renomearComRetentativa(
    () => renameSync(temporario, caminho),
    esperaSincrona,
    process.platform === 'win32',
  );
}

/* -------------------------------------------------------------------------- */
/*                                    Lock                                    */
/* -------------------------------------------------------------------------- */

/**
 * One orchestrator per project at a time: two would run the same `--apply`
 * twice and break the "never two produtos writers at once" rule.
 *
 * - **Acquiring is atomic.** The lock is written to a temp file and hard-linked
 *   into place; a link fails with `EEXIST` when the lock exists, so of two
 *   simultaneous starts exactly one wins (a check-then-write would let both).
 * - **A dead holder is taken over under a second exclusive file**
 *   (`.lock.tomada`): only its creator may delete the stale lock, and it
 *   re-reads the lock first, so it can never delete a lock someone else just
 *   made fresh.
 * - **The heartbeat** ({@link TRAVA_BATIMENTO_MS}) only rewrites a lock that
 *   still carries this acquisition's token. A heartbeat older than
 *   {@link TRAVA_VENCIDA_MS} means the holder died (crash, reboot, killed).
 * - **The lock records the commands running now.** A holder killed outright
 *   (Task Manager, `kill -9`) cannot stop its child; the next start refuses
 *   while that child is alive, instead of applying the same pass beside it.
 *   A heartbeat older than the machine's boot means every child died with the
 *   reboot.
 */
export const TRAVA_VENCIDA_MS = 3 * 60_000;
export const TRAVA_BATIMENTO_MS = 30_000;

export interface Trava {
  pid: number;
  host: string;
  /** Last heartbeat, epoch ms (`batimento` is the same instant, for humans). */
  batimentoMs: number;
  batimento: string;
  /** This acquisition; a heartbeat never rewrites a lock with another token. */
  token?: string;
  /** Pids of the commands running right now (the direct child of each). */
  filhos?: number[];
}

export class TravaError extends Error {}

export class TravaOcupadaError extends TravaError {
  constructor(public readonly trava: Trava) {
    super(
      `Outro orquestrador está rodando (pid ${trava.pid} em ${trava.host}, último sinal ` +
        `${trava.batimento}). Se ele morreu, espere ${TRAVA_VENCIDA_MS / 60_000} min.`,
    );
    this.name = 'TravaOcupadaError';
  }
}

export class FilhoAindaVivoError extends TravaError {
  constructor(public readonly pids: readonly number[]) {
    super(
      `A execução anterior morreu, mas o comando que ela iniciou ainda roda (pid ${pids.join(', ')}). ` +
        'Rodar agora aplicaria o mesmo passo duas vezes ao mesmo tempo: espere ele terminar ' +
        '(Windows: Get-Process -Id <pid>) ou encerre-o (taskkill /PID <pid> /T /F) e rode de novo.',
    );
    this.name = 'FilhoAindaVivoError';
  }
}

export class TomadaPendenteError extends TravaError {
  constructor(caminho: string) {
    super(
      `Outro início está assumindo a trava agora (${caminho}). Se nenhum outro orquestrador ` +
        'está começando, um início anterior morreu no meio da tomada: apague esse arquivo e rode de novo.',
    );
    this.name = 'TomadaPendenteError';
  }
}

/** Pure: may a start take this lock? */
export function travaLivre(trava: Trava | null, agora: Date): boolean {
  if (trava === null) return true;
  if (typeof trava.batimentoMs !== 'number' || !Number.isFinite(trava.batimentoMs)) return true;
  return agora.getTime() - trava.batimentoMs > TRAVA_VENCIDA_MS;
}

/**
 * Pure: the children a dead holder left running. None when the machine
 * rebooted after its last heartbeat, or when the lock is from another host
 * (its pids mean nothing here).
 */
export function filhosSobreviventes(
  trava: Trava,
  host: string,
  inicioDoSistemaMs: number,
  processoVivo: (pid: number) => boolean,
): number[] {
  if (trava.host !== host || trava.batimentoMs < inicioDoSistemaMs) return [];
  return (trava.filhos ?? []).filter((pid) => processoVivo(pid));
}

/** The errno code of a Node system error (the repo's narrowing convention). */
function codigoErrno(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string'
    ? err.code
    : undefined;
}

/** The lock as stored; `'ilegivel'` when it exists but does not parse. */
function lerTrava(caminho: string): Trava | 'ilegivel' | null {
  let texto: string;
  try {
    texto = readFileSync(caminho, 'utf8');
  } catch (err) {
    if (codigoErrno(err) === 'ENOENT') return null;
    throw err;
  }
  try {
    return JSON.parse(texto) as Trava;
  } catch (err) {
    if (err instanceof SyntaxError) return 'ilegivel';
    throw err;
  }
}

/** Create `caminho` with `conteudo` only if it does not exist — atomically. */
function criarExclusivo(caminho: string, conteudo: string): boolean {
  const temporario = `${caminho}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporario, conteudo, 'utf8');
  try {
    linkSync(temporario, caminho);
    return true;
  } catch (err) {
    if (codigoErrno(err) === 'EEXIST') return false;
    throw err;
  } finally {
    rmSync(temporario, { force: true });
  }
}

export interface OpcoesTrava {
  /** Is this pid alive? (`processoVivo` in `executar.ts`.) */
  processoVivo: (pid: number) => boolean;
  /** Epoch ms when the machine booted. */
  inicioDoSistemaMs: number;
  /** Another process took the lock over: this one must stop. */
  aoPerder?: () => void;
  agora?: () => Date;
}

export interface ControleTrava {
  /** Record the commands running now: written at once, and with every heartbeat. */
  registrarFilhos(pids: readonly number[]): void;
  /** Stop the heartbeat and delete the lock, if it is still this one. */
  liberar(): void;
}

/** Take the lock and keep it fresh. */
export function adquirirTrava(caminho: string, opcoes: OpcoesTrava): ControleTrava {
  const agora = opcoes.agora ?? ((): Date => new Date());
  const token = randomUUID();
  const host = hostname();
  let filhos: number[] = [];
  const conteudo = (): string => {
    const instante = agora();
    const trava: Trava = {
      pid: process.pid,
      host,
      batimentoMs: instante.getTime(),
      batimento: instante.toISOString(),
      token,
      filhos,
    };
    return JSON.stringify(trava);
  };
  mkdirSync(dirname(caminho), { recursive: true });

  let adquirida = false;
  for (let volta = 0; volta < 3 && !adquirida; volta += 1) {
    if (criarExclusivo(caminho, conteudo())) {
      adquirida = true;
      break;
    }
    const atual = lerTrava(caminho);
    if (atual === null) continue; // released between the two calls
    if (atual !== 'ilegivel' && !travaLivre(atual, agora())) throw new TravaOcupadaError(atual);
    tomarTravaVencida(caminho, host, opcoes, agora);
  }
  if (!adquirida) {
    const atual = lerTrava(caminho);
    if (atual !== null && atual !== 'ilegivel') throw new TravaOcupadaError(atual);
    throw new TomadaPendenteError(caminho);
  }

  let ativa = true;
  const bater = (): void => {
    if (!ativa) return;
    const atual = lerTrava(caminho);
    if (atual === null || atual === 'ilegivel' || atual.token !== token) {
      ativa = false;
      clearInterval(timer);
      opcoes.aoPerder?.();
      return;
    }
    escreverAtomico(caminho, conteudo());
  };
  const timer = setInterval(bater, TRAVA_BATIMENTO_MS);
  timer.unref();
  return {
    registrarFilhos(pids) {
      filhos = [...pids];
      bater();
    },
    liberar() {
      if (!ativa) return;
      ativa = false;
      clearInterval(timer);
      const atual = lerTrava(caminho);
      if (atual !== null && atual !== 'ilegivel' && atual.token === token) {
        rmSync(caminho, { force: true });
      }
    },
  };
}

/** Delete a stale lock — only under `.lock.tomada`, and only if still stale. */
function tomarTravaVencida(
  caminho: string,
  host: string,
  opcoes: OpcoesTrava,
  agora: () => Date,
): void {
  const caminhoTomada = `${caminho}.tomada`;
  const marca = JSON.stringify({ pid: process.pid, host, desde: agora().toISOString() });
  if (!criarExclusivo(caminhoTomada, marca)) throw new TomadaPendenteError(caminhoTomada);
  try {
    const atual = lerTrava(caminho);
    if (atual === null) return;
    if (atual !== 'ilegivel') {
      if (!travaLivre(atual, agora())) throw new TravaOcupadaError(atual);
      const vivos = filhosSobreviventes(atual, host, opcoes.inicioDoSistemaMs, opcoes.processoVivo);
      if (vivos.length > 0) throw new FilhoAindaVivoError(vivos);
    }
    rmSync(caminho, { force: true });
  } finally {
    rmSync(caminhoTomada, { force: true });
  }
}
