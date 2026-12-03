/**
 * The repair's evidence files — the `tools/migrations/README.md` contract for an
 * app-hosted script: one timestamped JSONL per phase in `out/` (gitignored),
 * suffixed `-dryrun` when nothing was written, closed by a `concluido` line on
 * success or an `aborted` line when the run throws.
 *
 * Every line is written and FSYNCED before the call returns. The pre-image file
 * depends on it: an intent line must be on disk before the transaction that
 * deletes the document can commit, or a crash in between would lose the only
 * copy of what was deleted.
 */
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { resolve } from 'node:path';

export interface Evidencia {
  readonly caminho: string;
  escrever(linha: Record<string, unknown>): void;
  concluir(resumo: Record<string, unknown>): void;
  abortar(err: unknown, resumo: Record<string, unknown>): void;
}

export interface OpcoesDaEvidencia {
  outDir: string;
  fase: string;
  /** False marks the file `-dryrun`: nothing was written to Firestore or ML. */
  apply: boolean;
  agora: Date;
  /** A second file of the same run (`preimagens`). */
  sufixo?: string;
}

export function nomeDaEvidencia(opcoes: Omit<OpcoesDaEvidencia, 'outDir'>): string {
  const stamp = opcoes.agora.toISOString().replace(/[:.]/g, '-');
  const sufixo = opcoes.sufixo ? `-${opcoes.sufixo}` : '';
  return `${stamp}-reparo-uptin-${opcoes.fase}${sufixo}${opcoes.apply ? '' : '-dryrun'}.jsonl`;
}

export function abrirEvidencia(opcoes: OpcoesDaEvidencia): Evidencia {
  mkdirSync(opcoes.outDir, { recursive: true });
  const caminho = resolve(opcoes.outDir, nomeDaEvidencia(opcoes));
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

/** Read a previous phase's evidence back, line by line. A malformed line refuses the file. */
export function lerEvidencia(caminho: string): Record<string, unknown>[] {
  const linhas: Record<string, unknown>[] = [];
  const texto = readFileSync(caminho, 'utf-8');
  texto.split(/\r?\n/).forEach((linha, i) => {
    if (linha.trim() === '') return;
    let valor: unknown;
    try {
      valor = JSON.parse(linha);
    } catch (err) {
      if (err instanceof SyntaxError) {
        throw new SyntaxError(`${caminho}:${String(i + 1)}: linha JSON inválida.`);
      }
      throw err;
    }
    if (valor === null || typeof valor !== 'object' || Array.isArray(valor)) {
      throw new SyntaxError(`${caminho}:${String(i + 1)}: esperado um objeto.`);
    }
    linhas.push(valor as Record<string, unknown>);
  });
  return linhas;
}
