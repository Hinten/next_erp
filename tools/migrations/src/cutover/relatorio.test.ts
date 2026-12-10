import { describe, expect, it } from 'vitest';
import { comRegistro, estadoInicial } from './estado';
import { gerarRelatorio, proximaAcao } from './relatorio';
import type { ArquivoEstado, Passo, SubComando } from './tipos';

const agora = new Date('2026-12-11T07:00:00Z');
const sub = (id: string): SubComando => ({
  tipo: 'comando',
  id,
  rotulo: id,
  comando: () => ({ programa: 'pnpm', cwd: 'repo', args: [] }),
  avaliar: () => ({ estado: 'ok', motivo: '' }),
  limiteMin: 1,
});
const passo = (id: string, fase: Passo['fase'] = 'noite'): Passo => ({
  id,
  fase,
  titulo: `título ${id}`,
  referencia: '#1',
  estimativaMin: 5,
  subs: [sub('aplicar')],
});
const passos = [passo('a'), passo('b'), passo('m', 'manha'), passo('d', 'depois')];
const BASE = 'pnpm --filter @delfrance/migrations cutover --config C:\\c.json';

function com(estados: Record<string, 'ok' | 'retido' | 'falhou' | 'rodando'>): ArquivoEstado {
  let e = estadoInicial('novo', agora);
  for (const [id, estado] of Object.entries(estados)) {
    e = comRegistro(
      e,
      id,
      'aplicar',
      { estado, tentativas: 1, motivo: `motivo ${id}`, duracaoMs: 60_000 },
      agora,
    );
  }
  return e;
}

describe('proximaAcao', () => {
  it('a sub-run left "rodando" by a dead process says: run the same command again', () => {
    expect(proximaAcao(com({ a: 'rodando' }), passos, { comandoBase: BASE, agora })).toContain(
      'parou no meio de **a**',
    );
  });
  it('while running it names the current step', () => {
    expect(
      proximaAcao(com({ a: 'rodando' }), passos, { comandoBase: BASE, agora, emAndamento: true }),
    ).toContain('Rodando: **a**');
  });
  it('a critical stop wins', () => {
    expect(
      proximaAcao(com({ a: 'falhou' }), passos, { comandoBase: BASE, agora, paradoEm: 'a' }),
    ).toContain('passo crítico **a**');
  });
  it('held items come before "next phase"', () => {
    expect(
      proximaAcao(com({ a: 'ok', b: 'retido' }), passos, { comandoBase: BASE, agora }),
    ).toContain('Resolva **b**');
  });
  it('a clean night points at the functions deploy, a clean morning at the rollout', () => {
    expect(proximaAcao(com({ a: 'ok', b: 'ok' }), passos, { comandoBase: BASE, agora })).toContain(
      'deploy das functions',
    );
    expect(
      proximaAcao(com({ a: 'ok', b: 'ok', m: 'ok' }), passos, { comandoBase: BASE, agora }),
    ).toContain('Manhã concluída');
  });
});

describe('gerarRelatorio', () => {
  it('lists a held step with the exact command that redoes it', () => {
    const texto = gerarRelatorio(com({ a: 'ok', b: 'retido' }), passos, {
      comandoBase: BASE,
      agora,
    });
    expect(texto).toContain('## ⛔ Retidos');
    expect(texto).toContain(`\`${BASE} --refazer b --fase noite\``);
    expect(texto).toContain('motivo b');
    expect(texto).toMatch(/\| ✅ \| `a` título a \| 1m00s \| 5 min \|/);
  });
  it('escapes a pipe inside a reason so the table survives', () => {
    const e = comRegistro(
      estadoInicial('novo', agora),
      'a',
      'aplicar',
      { estado: 'falhou', tentativas: 1, motivo: 'x | y' },
      agora,
    );
    expect(gerarRelatorio(e, passos, { comandoBase: BASE, agora })).toContain('x \\| y');
  });
});
