/**
 * A HIDDEN prompt for one secret (the self-authorization script's refresh
 * token): read from an interactive terminal in raw mode, ECHOING NOTHING — not
 * the characters, not a mask, not the length.
 *
 * Why this shape, and never a flag, an environment variable or a pipe:
 *
 *  - argv lands in the shell history and in every process listing;
 *  - an environment variable is inherited by every child (`pnpm` → `dotenv` →
 *    `tsx` → node) and easy to leave behind in the shell;
 *  - a pipe (`echo … |`) puts the token in the history again, or in a file.
 *
 * So a non-terminal stdin is REFUSED ({@link SegredoNaoLidoError} `sem-terminal`).
 *
 * The streams are PARAMETERS (the script hands `process.stdin` and
 * `process.stdout` over), so the reader is tested without a terminal; it reads
 * no environment and imports nothing.
 *
 * Keys: Enter (`\r` or `\n`) ends the read; Backspace (`\x7f` or `\b`) drops the
 * last character; Ctrl+C (`\x03`) or Ctrl+D (`\x04`) on an empty line cancels;
 * any other control character and any escape sequence (an arrow key) is
 * ignored; bracketed-paste markers are dropped and the paste they wrap kept.
 * Raw mode is ALWAYS switched back off, whatever ends the read.
 */

/** The terminal input the reader needs: `process.stdin`'s shape, nothing more. */
export interface EntradaDeTerminal {
  readonly isTTY?: boolean;
  setRawMode?(modo: boolean): unknown;
  setEncoding(codificacao: 'utf8'): unknown;
  on(evento: 'data', ouvinte: (pedaco: string) => void): unknown;
  on(evento: 'end', ouvinte: () => void): unknown;
  removeListener(evento: 'data', ouvinte: (pedaco: string) => void): unknown;
  removeListener(evento: 'end', ouvinte: () => void): unknown;
  resume(): unknown;
  pause(): unknown;
}

/** Where the question goes. Only the question and one line break are ever written. */
export interface SaidaDeTerminal {
  write(texto: string): unknown;
}

export type MotivoSegredoNaoLido = 'sem-terminal' | 'cancelado' | 'vazio' | 'fim-da-entrada';

/** The secret could not be read. Its message names the reason, never anything typed. */
export class SegredoNaoLidoError extends Error {
  constructor(readonly motivo: MotivoSegredoNaoLido) {
    super(`segredo não lido: ${motivo}`);
    this.name = 'SegredoNaoLidoError';
  }
}

const ENTER = new Set(['\r', '\n']);
const APAGAR = new Set(['\x7f', '\b']);
const CANCELAR = '\x03';
const FIM = '\x04';
const ESCAPE = '\x1b';
/** Bracketed-paste markers (`ESC [200~` … `ESC [201~`). */
const COLAGEM_INICIO = '\x1b[200~';
const COLAGEM_FIM = '\x1b[201~';

/**
 * Ask `pergunta` on `saida` and read one line from `entrada` with nothing
 * echoed (module header). Resolves to the line exactly as typed — never
 * trimmed: the caller's validator decides what is usable.
 */
export function lerSegredoOculto(
  entrada: EntradaDeTerminal,
  saida: SaidaDeTerminal,
  pergunta: string,
): Promise<string> {
  if (entrada.isTTY !== true || typeof entrada.setRawMode !== 'function') {
    return Promise.reject(new SegredoNaoLidoError('sem-terminal'));
  }
  const setRawMode = entrada.setRawMode.bind(entrada);

  return new Promise<string>((resolve, reject) => {
    let valor = '';
    let terminado = false;

    const terminar = (resultado: { ok: true } | { ok: false; motivo: MotivoSegredoNaoLido }) => {
      if (terminado) return;
      terminado = true;
      entrada.removeListener('data', aoLer);
      entrada.removeListener('end', aoFim);
      setRawMode(false);
      entrada.pause();
      saida.write('\n');
      if (resultado.ok) resolve(valor);
      else reject(new SegredoNaoLidoError(resultado.motivo));
      valor = '';
    };

    const aoLer = (bruto: string): void => {
      // A terminal in bracketed-paste mode wraps a paste in markers: drop them,
      // keep what they wrap (otherwise the paste would read as an escape sequence).
      const pedaco = bruto.split(COLAGEM_INICIO).join('').split(COLAGEM_FIM).join('');
      // An escape sequence (an arrow key, a function key) arrives as one chunk:
      // none of it is ever part of the secret.
      if (pedaco.startsWith(ESCAPE)) return;
      for (const c of pedaco) {
        if (terminado) return;
        if (ENTER.has(c)) {
          terminar(valor === '' ? { ok: false, motivo: 'vazio' } : { ok: true });
          return;
        }
        if (c === CANCELAR || (c === FIM && valor === '')) {
          terminar({ ok: false, motivo: 'cancelado' });
          return;
        }
        if (APAGAR.has(c)) {
          valor = valor.slice(0, -1);
          continue;
        }
        if (c < ' ') continue;
        valor += c;
      }
    };

    const aoFim = (): void => {
      terminar({ ok: false, motivo: 'fim-da-entrada' });
    };

    saida.write(pergunta);
    entrada.setEncoding('utf8');
    setRawMode(true);
    entrada.on('data', aoLer);
    entrada.on('end', aoFim);
    entrada.resume();
  });
}
