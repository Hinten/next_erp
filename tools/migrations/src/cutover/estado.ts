import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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

/** Atomic write: a crash mid-write leaves the previous file intact. */
export function salvarEstado(caminho: string, estado: ArquivoEstado): void {
  mkdirSync(dirname(caminho), { recursive: true });
  const temporario = `${caminho}.tmp`;
  writeFileSync(temporario, `${JSON.stringify(estado, null, 2)}\n`, 'utf8');
  renameSync(temporario, caminho);
}

/* -------------------------------------------------------------------------- */
/*                                    Lock                                    */
/* -------------------------------------------------------------------------- */

/**
 * One orchestrator per project at a time: two would run the same `--apply`
 * twice and break the "never two produtos writers at once" rule. The lock
 * carries a heartbeat the running process refreshes; a heartbeat older than
 * {@link TRAVA_VENCIDA_MS} means the holder died (crash, reboot), and the next
 * start takes it over. No pid probing — that differs per OS and needs a catch.
 */
export const TRAVA_VENCIDA_MS = 3 * 60_000;
export const TRAVA_BATIMENTO_MS = 30_000;

export interface Trava {
  pid: number;
  host: string;
  /** Last heartbeat, epoch ms (`batimento` is the same instant, for humans). */
  batimentoMs: number;
  batimento: string;
}

export class TravaOcupadaError extends Error {
  constructor(public readonly trava: Trava) {
    super(
      `Outro orquestrador está rodando (pid ${trava.pid} em ${trava.host}, último sinal ` +
        `${trava.batimento}). Se ele morreu, espere ${TRAVA_VENCIDA_MS / 60_000} min ou apague o ` +
        'arquivo .lock.',
    );
    this.name = 'TravaOcupadaError';
  }
}

/** Pure: may a start take this lock? */
export function travaLivre(trava: Trava | null, agora: Date): boolean {
  if (trava === null) return true;
  if (typeof trava.batimentoMs !== 'number' || !Number.isFinite(trava.batimentoMs)) return true;
  return agora.getTime() - trava.batimentoMs > TRAVA_VENCIDA_MS;
}

function escreverTrava(caminho: string, agora: Date): void {
  const trava: Trava = {
    pid: process.pid,
    host: hostname(),
    batimentoMs: agora.getTime(),
    batimento: agora.toISOString(),
  };
  mkdirSync(dirname(caminho), { recursive: true });
  const temporario = `${caminho}.tmp`;
  writeFileSync(temporario, JSON.stringify(trava), 'utf8');
  renameSync(temporario, caminho);
}

/** Take the lock and keep it fresh; returns the function that releases it. */
export function adquirirTrava(caminho: string): () => void {
  const atual = existsSync(caminho) ? (JSON.parse(readFileSync(caminho, 'utf8')) as Trava) : null;
  if (!travaLivre(atual, new Date()) && atual !== null) throw new TravaOcupadaError(atual);
  escreverTrava(caminho, new Date());
  const timer = setInterval(() => escreverTrava(caminho, new Date()), TRAVA_BATIMENTO_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    rmSync(caminho, { force: true });
  };
}
