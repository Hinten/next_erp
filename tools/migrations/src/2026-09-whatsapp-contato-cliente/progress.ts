import { duracao } from '../caminhada';

/**
 * Per-phase progress lines (console only, never the JSONL). On 2026-12-08 a
 * `--report-only` was stopped by hand after ~80 silent minutes, with no way to
 * tell which step it was in. Lines are driven by a TIMER, not by completions, so
 * a phase stuck on one slow call still says so.
 */
export interface Progress {
  /** Run `fn` as a named phase; `advance(n)` counts documents. `total` null = unknown. */
  phase<T>(
    name: string,
    total: number | null,
    fn: (advance: (n: number) => void) => Promise<T>,
  ): Promise<T>;
}

/** No lines: the default for tests and library callers. */
export const SILENT: Progress = { phase: (_name, _total, fn) => fn(() => {}) };

export const PROGRESS_INTERVAL_MS = 15_000;

/** `chat: 3000 docs · 0m12s · 250/s`, with `3000/18000 docs` when the total is known. */
export function progressLine(
  name: string,
  done: number,
  total: number | null,
  elapsedMs: number,
): string {
  const rate = elapsedMs > 0 ? done / (elapsedMs / 1000) : 0;
  const count = total === null ? `${done}` : `${done}/${total}`;
  return `${name}: ${count} docs · ${duracao(elapsedMs)} · ${rate.toFixed(rate < 10 ? 1 : 0)}/s`;
}

// eslint-disable-next-line no-console -- operator-facing progress lines
const toConsole = (line: string): void => console.log(line);

export function consoleProgress(write: (line: string) => void = toConsole): Progress {
  const emit = (line: string): void => write(`[whatsapp-contato-cliente] ${line}`);
  return {
    phase: async (name, total, fn) => {
      const start = performance.now();
      let done = 0;
      let finished = false;
      const line = (): string => progressLine(name, done, total, performance.now() - start);
      emit(`${name}: início${total === null ? '' : ` (${total} docs)`}`);
      const timer = setInterval(() => emit(line()), PROGRESS_INTERVAL_MS);
      timer.unref();
      try {
        const result = await fn((n) => {
          done += n;
        });
        finished = true;
        return result;
      } finally {
        clearInterval(timer);
        emit(`${line()} · ${finished ? 'concluída' : 'INTERROMPIDA'}`);
      }
    },
  };
}
