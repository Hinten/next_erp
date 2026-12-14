/**
 * The JSONL evidence file of an app-hosted one-time script — the
 * `tools/migrations/README.md` contract: one timestamped `.jsonl` in the app's
 * `out/` (gitignored), suffixed `-dryrun` when nothing was written, closed by a
 * `concluido` line on success or an `aborted` line when the run throws.
 *
 * Generalised from `apps/mercado-livre/lib/marketplace/reparo-uptin/jsonl.ts`,
 * whose file name is fixed to that repair. Every line is written and fsynced
 * before the call returns, so a crash mid-run still leaves every settled line
 * on disk.
 *
 * ⚠️ What goes in a line is the caller's responsibility: ids, counts, provider
 * statuses and error CLASSES — never a buyer's name, document, address or a
 * token. The file stays on the operator's machine, but transcripts of it get
 * pasted into issues.
 */
import { closeSync, fsyncSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { resolve } from 'node:path';

export interface EvidenciaJsonl {
  readonly caminho: string;
  escrever(linha: Record<string, unknown>): void;
  concluir(resumo: Record<string, unknown>): void;
  abortar(err: unknown, resumo: Record<string, unknown>): void;
}

export interface OpcoesDaEvidenciaJsonl {
  readonly outDir: string;
  /** The script's name, e.g. `pedidos-a-despachar-shopee`. */
  readonly nome: string;
  /** False marks the file `-dryrun`: nothing was written to Firestore or the provider. */
  readonly apply: boolean;
  readonly agora: Date;
}

/** The file name, pure: `<ISO stamp>-<nome>[-dryrun].jsonl`. */
export function nomeDaEvidenciaJsonl(opcoes: Omit<OpcoesDaEvidenciaJsonl, 'outDir'>): string {
  const stamp = opcoes.agora.toISOString().replace(/[:.]/g, '-');
  return `${stamp}-${opcoes.nome}${opcoes.apply ? '' : '-dryrun'}.jsonl`;
}

export function abrirEvidenciaJsonl(opcoes: OpcoesDaEvidenciaJsonl): EvidenciaJsonl {
  mkdirSync(opcoes.outDir, { recursive: true });
  const caminho = resolve(opcoes.outDir, nomeDaEvidenciaJsonl(opcoes));
  // 'wx': a second run in the same millisecond must never append to (or
  // truncate) another run's evidence.
  const fd = openSync(caminho, 'wx');
  let aberto = true;
  const escrever = (linha: Record<string, unknown>): void => {
    if (!aberto) throw new Error(`Evidência já fechada: ${caminho}`);
    writeSync(fd, `${JSON.stringify(linha)}\n`);
    fsyncSync(fd);
  };
  const fechar = (): void => {
    aberto = false;
    closeSync(fd);
  };
  return {
    caminho,
    escrever,
    concluir(resumo) {
      escrever({ kind: 'concluido', ...resumo });
      fechar();
    },
    abortar(err, resumo) {
      escrever({
        kind: 'aborted',
        erro: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
        ...resumo,
      });
      fechar();
    },
  };
}
