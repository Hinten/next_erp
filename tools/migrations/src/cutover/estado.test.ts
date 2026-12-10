import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  adquirirTrava,
  comRegistro,
  estadoInicial,
  lerEstado,
  prepararRetomada,
  refazerPasso,
  registroDe,
  salvarEstado,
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
    expect(existsSync(`${caminho}.tmp`)).toBe(false);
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
    const liberar = adquirirTrava(caminho);
    const trava = JSON.parse(readFileSync(caminho, 'utf8')) as { pid: number; host: string };
    expect(trava).toMatchObject({ pid: process.pid, host: hostname() });
    expect(() => adquirirTrava(caminho)).toThrow(TravaOcupadaError);
    liberar();
    expect(existsSync(caminho)).toBe(false);
    adquirirTrava(caminho)();
  });
  it('a dead holder (stale heartbeat) is taken over', () => {
    const caminho = join(tmp, 'velha.lock');
    writeFileSync(
      caminho,
      JSON.stringify({
        pid: 99999,
        host: 'outro',
        batimentoMs: Date.now() - TRAVA_VENCIDA_MS - 60_000,
        batimento: '',
      }),
    );
    const liberar = adquirirTrava(caminho);
    expect(JSON.parse(readFileSync(caminho, 'utf8'))).toMatchObject({ pid: process.pid });
    liberar();
  });
});
