import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  adquirirTrava,
  comRegistro,
  FilhoAindaVivoError,
  estadoInicial,
  lerEstado,
  prepararRetomada,
  refazerPasso,
  registroDe,
  renomearComRetentativa,
  salvarEstado,
  TomadaPendenteError,
  TRAVA_VENCIDA_MS,
  TravaOcupadaError,
  travaLivre,
} from './estado';
import type { Passo, SubComando } from './tipos';

const tmp = mkdtempSync(join(tmpdir(), 'cutover-estado-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const agora = new Date('2026-12-11T03:00:00Z');
const sub = (id: string): SubComando => ({
  tipo: 'comando',
  id,
  rotulo: id,
  comando: () => ({ programa: 'pnpm', cwd: 'repo', args: [] }),
  avaliar: () => ({ estado: 'ok', motivo: '' }),
  limiteMin: 1,
});

describe('state file', () => {
  it('round-trips atomically and leaves no temp file', () => {
    const caminho = join(tmp, 'a', 'estado.json');
    const estado = comRegistro(
      estadoInicial('p', agora),
      'x',
      'aplicar',
      { estado: 'ok', tentativas: 1 },
      agora,
    );
    salvarEstado(caminho, estado);
    expect(lerEstado(caminho)).toEqual(estado);
    expect(readdirSync(join(tmp, 'a'))).toEqual(['estado.json']);
  });
  it('retries a rename Windows refuses for a moment, and nothing else', () => {
    const erro = (code: string): Error => Object.assign(new Error(code), { code });
    let falhas = 2;
    const esperas: number[] = [];
    renomearComRetentativa(
      () => {
        if (falhas-- > 0) throw erro('EPERM');
      },
      (ms) => esperas.push(ms),
      true,
    );
    expect(esperas).toEqual([20, 40]);
    // Not on Windows, or not a transient code: the first error is the answer.
    expect(() =>
      renomearComRetentativa(
        () => {
          throw erro('EPERM');
        },
        () => undefined,
        false,
      ),
    ).toThrow('EPERM');
    expect(() =>
      renomearComRetentativa(
        () => {
          throw erro('ENOENT');
        },
        () => undefined,
        true,
      ),
    ).toThrow('ENOENT');
    // It gives up after ten tries.
    let tentativas = 0;
    expect(() =>
      renomearComRetentativa(
        () => {
          tentativas += 1;
          throw erro('EBUSY');
        },
        () => undefined,
        true,
      ),
    ).toThrow('EBUSY');
    expect(tentativas).toBe(10);
  });
  it('refuses a state file of another version', () => {
    const caminho = join(tmp, 'v2.json');
    writeFileSync(caminho, JSON.stringify({ versao: 2 }), 'utf8');
    expect(() => lerEstado(caminho)).toThrow(/outra versão/);
  });
  it('resume turns skipped sub-runs back into pending, and nothing else', () => {
    let e = estadoInicial('p', agora);
    e = comRegistro(e, 'a', 's', { estado: 'pulado', tentativas: 0 }, agora);
    e = comRegistro(e, 'b', 's', { estado: 'retido', tentativas: 1 }, agora);
    const r = prepararRetomada(e);
    expect(registroDe(r, 'a', 's').estado).toBe('pendente');
    expect(registroDe(r, 'b', 's').estado).toBe('retido');
  });
});

describe('refazerPasso', () => {
  const passo: Passo = {
    id: 'w',
    fase: 'noite',
    titulo: 'w',
    referencia: '',
    estimativaMin: 1,
    naoRefazerAntesDe: 'aplicar',
    subs: [sub('inventario'), sub('aplicar'), sub('verificar')],
  };
  it('resets every sub-run and clears its verdict and holds', () => {
    let e = estadoInicial('p', agora);
    e = comRegistro(
      e,
      'w',
      'inventario',
      { estado: 'retido', tentativas: 1, motivo: 'pending=2', reter: ['x'] },
      agora,
    );
    const r = refazerPasso(e, passo, agora);
    expect(registroDe(r, 'w', 'inventario')).toMatchObject({ estado: 'pendente', tentativas: 0 });
    expect(registroDe(r, 'w', 'inventario').motivo).toBeUndefined();
    expect(registroDe(r, 'w', 'inventario').reter).toBeUndefined();
  });
  it('keeps the sub-runs before `naoRefazerAntesDe` once it was attempted (never a second manifest)', () => {
    let e = estadoInicial('p', agora);
    e = comRegistro(e, 'w', 'inventario', { estado: 'ok', tentativas: 1 }, agora);
    e = comRegistro(e, 'w', 'aplicar', { estado: 'falhou', tentativas: 1 }, agora);
    const r = refazerPasso(e, passo, agora);
    expect(registroDe(r, 'w', 'inventario').estado).toBe('ok');
    expect(registroDe(r, 'w', 'aplicar').estado).toBe('pendente');
  });
});

describe('lock', () => {
  const opcoes = { processoVivo: (): boolean => false, inicioDoSistemaMs: 0 };
  const velha = (extra: Record<string, unknown> = {}): string =>
    JSON.stringify({
      pid: 99999,
      host: hostname(),
      batimentoMs: Date.now() - TRAVA_VENCIDA_MS - 60_000,
      batimento: '',
      ...extra,
    });

  it('free when absent, stale, or unreadable; busy when fresh', () => {
    expect(travaLivre(null, agora)).toBe(true);
    const fresca = { pid: 1, host: 'h', batimentoMs: agora.getTime() - 1000, batimento: '' };
    expect(travaLivre(fresca, agora)).toBe(false);
    expect(
      travaLivre({ ...fresca, batimentoMs: agora.getTime() - TRAVA_VENCIDA_MS - 1 }, agora),
    ).toBe(true);
    expect(travaLivre({ ...fresca, batimentoMs: Number.NaN }, agora)).toBe(true);
  });

  it('a second start is refused while the first holds it; release frees it', () => {
    const caminho = join(tmp, 'trava', '.lock');
    const trava = adquirirTrava(caminho, opcoes);
    expect(JSON.parse(readFileSync(caminho, 'utf8'))).toMatchObject({
      pid: process.pid,
      host: hostname(),
    });
    expect(() => adquirirTrava(caminho, opcoes)).toThrow(TravaOcupadaError);
    trava.liberar();
    expect(existsSync(caminho)).toBe(false);
    adquirirTrava(caminho, opcoes).liberar();
  });

  it('a dead holder (stale heartbeat) is taken over, unreadable too', () => {
    const caminho = join(tmp, 'velha.lock');
    writeFileSync(caminho, velha());
    const trava = adquirirTrava(caminho, opcoes);
    expect(JSON.parse(readFileSync(caminho, 'utf8'))).toMatchObject({ pid: process.pid });
    trava.liberar();
    writeFileSync(caminho, '{"pid": 1, "host"');
    adquirirTrava(caminho, opcoes).liberar();
    expect(existsSync(`${caminho}.tomada`)).toBe(false);
  });

  it('a dead holder whose command still runs is NOT taken over — unless the machine rebooted', () => {
    const caminho = join(tmp, 'filho.lock');
    writeFileSync(caminho, velha({ filhos: [4242] }));
    const vivo = { processoVivo: (pid: number): boolean => pid === 4242, inicioDoSistemaMs: 0 };
    expect(() => adquirirTrava(caminho, vivo)).toThrow(FilhoAindaVivoError);
    expect(existsSync(caminho)).toBe(true);
    expect(existsSync(`${caminho}.tomada`)).toBe(false);
    // Booted after the last heartbeat: that pid is someone else now.
    adquirirTrava(caminho, { ...vivo, inicioDoSistemaMs: Date.now() - 1000 }).liberar();
  });

  it('records the running commands at once, for the next start to check', () => {
    const caminho = join(tmp, 'registro.lock');
    const trava = adquirirTrava(caminho, opcoes);
    trava.registrarFilhos([111, 222]);
    expect(JSON.parse(readFileSync(caminho, 'utf8'))).toMatchObject({ filhos: [111, 222] });
    trava.liberar();
  });

  it('a takeover left behind by a dead start is refused, not guessed', () => {
    const caminho = join(tmp, 'tomada.lock');
    writeFileSync(caminho, velha());
    writeFileSync(`${caminho}.tomada`, '{}');
    expect(() => adquirirTrava(caminho, opcoes)).toThrow(TomadaPendenteError);
  });

  it("a holder that lost the lock stops, and never deletes the new holder's lock", () => {
    const caminho = join(tmp, 'perdida.lock');
    let perdeu = 0;
    const trava = adquirirTrava(caminho, { ...opcoes, aoPerder: () => (perdeu += 1) });
    const outra = JSON.stringify({
      pid: 7,
      host: 'h',
      batimentoMs: Date.now(),
      batimento: '',
      token: 'x',
    });
    writeFileSync(caminho, outra);
    trava.registrarFilhos([1]); // a heartbeat
    expect(perdeu).toBe(1);
    expect(readFileSync(caminho, 'utf8')).toBe(outra);
    trava.liberar();
    expect(readFileSync(caminho, 'utf8')).toBe(outra);
  });

  /**
   * The real race: separate processes released at the same instant. A
   * check-then-write lock lets several through (#2380 review); exactly one
   * must win, on a free lock and on a stale one.
   */
  it.each([
    ['a free lock', null],
    ['a stale lock', 'velha'],
  ])(
    'exactly one of six simultaneous processes takes %s',
    async (_rotulo, inicial) => {
      const dir = mkdtempSync(join(tmp, 'corrida-'));
      const caminho = join(dir, '.lock');
      if (inicial === 'velha') writeFileSync(caminho, velha());
      const script = join(dir, 'disputar.mts');
      writeFileSync(
        script,
        [
          'const [url, caminho, inicio] = process.argv.slice(2);',
          'const { adquirirTrava, TravaError } = await import(url);',
          'while (Date.now() < Number(inicio)) {}',
          'try {',
          '  const t = adquirirTrava(caminho, { processoVivo: () => false, inicioDoSistemaMs: 0 });',
          "  process.stdout.write('ok');",
          '  setTimeout(() => t.liberar(), 2500);',
          '} catch (err) {',
          '  if (!(err instanceof TravaError)) throw err;',
          '  process.stdout.write(err.name);',
          '}',
        ].join('\n'),
      );
      const url = pathToFileURL(fileURLToPath(new URL('./estado.ts', import.meta.url))).href;
      const inicio = String(Date.now() + 5000);
      const resultados = await Promise.all(
        Array.from(
          { length: 6 },
          () =>
            new Promise<string>((resolver, rejeitar) => {
              const filho = spawn(
                process.execPath,
                ['--import', 'tsx', script, url, caminho, inicio],
                { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] },
              );
              let saida = '';
              let erro = '';
              filho.stdout.on('data', (b: Buffer) => (saida += b.toString()));
              filho.stderr.on('data', (b: Buffer) => (erro += b.toString()));
              filho.on('error', rejeitar);
              filho.on('close', (codigo) =>
                codigo === 0 ? resolver(saida) : rejeitar(new Error(`código ${codigo}: ${erro}`)),
              );
            }),
        ),
      );
      expect(resultados.filter((r) => r === 'ok')).toHaveLength(1);
      for (const r of resultados.filter((x) => x !== 'ok')) {
        expect(['TravaOcupadaError', 'TomadaPendenteError']).toContain(r);
      }
    },
    60_000,
  );
});
