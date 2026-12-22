import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';

import { type EntradaDeTerminal, SegredoNaoLidoError, lerSegredoOculto } from './segredoOculto';

const SEGREDO = 'tok|TESTE-segredo-oculto-sintetico';
const PERGUNTA = 'cole: ';

class TerminalFalso extends EventEmitter implements EntradaDeTerminal {
  readonly modos: boolean[] = [];
  codificacao: string | null = null;
  pausado = true;
  constructor(readonly isTTY = true) {
    super();
  }
  setRawMode(modo: boolean): this {
    this.modos.push(modo);
    return this;
  }
  setEncoding(codificacao: 'utf8'): this {
    this.codificacao = codificacao;
    return this;
  }
  resume(): this {
    this.pausado = false;
    return this;
  }
  pause(): this {
    this.pausado = true;
    return this;
  }
  digitar(...pedacos: string[]): void {
    for (const p of pedacos) this.emit('data', p);
  }
}

function montar(entrada = new TerminalFalso()) {
  const escrito: string[] = [];
  const promessa = lerSegredoOculto(entrada, { write: (t: string) => escrito.push(t) }, PERGUNTA);
  return { entrada, escrito, promessa };
}

async function motivo(promessa: Promise<string>): Promise<string> {
  try {
    await promessa;
  } catch (err) {
    if (err instanceof SegredoNaoLidoError) return err.motivo;
    throw err;
  }
  throw new Error('esperava uma recusa');
}

describe('lerSegredoOculto', () => {
  it('reads one line in raw mode and ECHOES NOTHING: only the question and one line break', async () => {
    const { entrada, escrito, promessa } = montar();
    entrada.digitar(SEGREDO.slice(0, 10), SEGREDO.slice(10), '\r');
    expect(await promessa).toBe(SEGREDO);
    expect(escrito).toEqual([PERGUNTA, '\n']);
    expect(entrada.modos).toEqual([true, false]);
    expect(entrada.codificacao).toBe('utf8');
    expect(entrada.pausado).toBe(true);
    expect(entrada.listenerCount('data')).toBe(0);
    expect(entrada.listenerCount('end')).toBe(0);
  });

  it('a pasted line ending in \\n ends the read too; what follows is ignored', async () => {
    const { entrada, promessa } = montar();
    entrada.digitar(`${SEGREDO}\nresto`);
    expect(await promessa).toBe(SEGREDO);
  });

  it('never trims: the caller decides (spaces kept)', async () => {
    const { entrada, promessa } = montar();
    entrada.digitar(` ${SEGREDO} `, '\r');
    expect(await promessa).toBe(` ${SEGREDO} `);
  });

  it('Backspace drops the last character (both codes)', async () => {
    const { entrada, promessa } = montar();
    entrada.digitar(`${SEGREDO}xy`, '\x7f', '\b', '\r');
    expect(await promessa).toBe(SEGREDO);
  });

  it('an arrow key and other control characters are ignored', async () => {
    const { entrada, promessa } = montar();
    entrada.digitar('\x1b[A', SEGREDO, '\x01\t', '\r');
    expect(await promessa).toBe(SEGREDO);
  });

  it('a bracketed paste is kept: the markers are dropped, not the paste', async () => {
    const { entrada, promessa } = montar();
    entrada.digitar(`\x1b[200~${SEGREDO}\x1b[201~`, '\r');
    expect(await promessa).toBe(SEGREDO);
  });

  it('Ctrl+C cancels, raw mode switched back off', async () => {
    const { entrada, escrito, promessa } = montar();
    entrada.digitar('abc\x03');
    expect(await motivo(promessa)).toBe('cancelado');
    expect(entrada.modos).toEqual([true, false]);
    expect(escrito).toEqual([PERGUNTA, '\n']);
  });

  it('Ctrl+D cancels on an empty line only; mid-line it is ignored', async () => {
    const vazio = montar();
    vazio.entrada.digitar('\x04');
    expect(await motivo(vazio.promessa)).toBe('cancelado');

    const meio = montar();
    meio.entrada.digitar('ab\x04c', '\r');
    expect(await meio.promessa).toBe('abc');
  });

  it('Enter on an empty line → vazio', async () => {
    const { entrada, promessa } = montar();
    entrada.digitar('\r');
    expect(await motivo(promessa)).toBe('vazio');
  });

  it('the input ending before Enter → fim-da-entrada, raw mode off', async () => {
    const { entrada, promessa } = montar();
    entrada.digitar('abc');
    entrada.emit('end');
    expect(await motivo(promessa)).toBe('fim-da-entrada');
    expect(entrada.modos).toEqual([true, false]);
  });

  it('no terminal (a pipe) → sem-terminal: nothing asked, raw mode never touched', async () => {
    const entrada = new TerminalFalso(false);
    const { escrito, promessa } = montar(entrada);
    expect(await motivo(promessa)).toBe('sem-terminal');
    expect(escrito).toEqual([]);
    expect(entrada.modos).toEqual([]);
  });

  it('the error never carries what was typed', async () => {
    const { entrada, promessa } = montar();
    entrada.digitar(SEGREDO, '\x03');
    const erro = await promessa.then(
      () => null,
      (err: unknown) => err,
    );
    expect(erro).toBeInstanceOf(SegredoNaoLidoError);
    expect(JSON.stringify(erro) + String((erro as Error).message)).not.toContain(SEGREDO);
  });
});
