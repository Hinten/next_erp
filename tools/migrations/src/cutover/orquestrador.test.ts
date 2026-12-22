import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { estadoInicial, refazerPasso, registroDe } from './estado';
import type { Executor } from './executar';
import {
  estadoDoPasso,
  motivoDeBloqueio,
  rodarPassos,
  type DependenciasLoop,
} from './orquestrador';
import {
  FalhaDoPassoError,
  type ArquivoEstado,
  type Comando,
  type Passo,
  type Saida,
  type SubComando,
  type Veredito,
} from './tipos';

const tmp = mkdtempSync(join(tmpdir(), 'cutover-loop-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Thrown by the fake executor to stand in for a power cut mid-command. */
class QuedaSimulada extends Error {}

function saida(texto: string, codigo = 0): Saida {
  return { codigo, texto, logJsonl: null, duracaoMs: 5, estourouTempo: false };
}

/**
 * A fake executor: the command's first arg names the "script"; `respostas`
 * maps it to the outputs of successive calls (the last one repeats).
 */
function executorFalso(
  respostas: Record<string, Array<Saida | 'queda'>>,
): Executor & { chamadas: string[] } {
  const chamadas: string[] = [];
  const contagem = new Map<string, number>();
  return {
    chamadas,
    rodar(comando: Comando): Promise<Saida> {
      const nome = String(comando.args[0]);
      chamadas.push(nome);
      const n = contagem.get(nome) ?? 0;
      contagem.set(nome, n + 1);
      const lista = respostas[nome] ?? [saida('ok')];
      const resposta = lista[Math.min(n, lista.length - 1)]!;
      if (resposta === 'queda') return Promise.reject(new QuedaSimulada(nome));
      return Promise.resolve(resposta);
    },
  };
}

const avaliarPorCodigo = (s: Saida): Veredito =>
  s.codigo === 0
    ? { estado: 'ok', motivo: 'ok' }
    : { estado: 'falhou', motivo: `código ${String(s.codigo)}` };

function sub(
  id: string,
  script: string,
  avaliar: SubComando['avaliar'] = avaliarPorCodigo,
): SubComando {
  return {
    tipo: 'comando',
    id,
    rotulo: script,
    comando: () => ({ programa: 'pnpm', cwd: 'repo', args: [script] }),
    avaliar,
    limiteMin: 1,
  };
}

function passo(id: string, subs: Passo['subs'], extra: Partial<Passo> = {}): Passo {
  return { id, fase: 'noite', titulo: id, referencia: '', estimativaMin: 1, subs, ...extra };
}

function deps(executor: Executor, persistidos: ArquivoEstado[] = []): DependenciasLoop {
  return {
    executor,
    dirSaidas: join(tmp, 'logs'),
    persistir: (e) => persistidos.push(e),
    log: () => undefined,
    dormir: () => Promise.resolve(),
    agora: () => new Date('2026-12-11T03:00:00Z'),
    esperaRetentativaMs: 0,
  };
}

const novo = (): ArquivoEstado => estadoInicial('novo', new Date('2026-12-11T01:00:00Z'));

describe('rodarPassos', () => {
  it('runs every sub-run once, in order', async () => {
    const ex = executorFalso({});
    const passos = [
      passo('a', [sub('aplicar', 'a1'), sub('conferir', 'a2')]),
      passo('b', [sub('aplicar', 'b1')]),
    ];
    const { estado, paradoEm } = await rodarPassos(passos, passos, novo(), deps(ex));
    expect(ex.chamadas).toEqual(['a1', 'a2', 'b1']);
    expect(paradoEm).toBeNull();
    expect(passos.map((p) => estadoDoPasso(estado, p))).toEqual(['ok', 'ok']);
  });

  it('a crash mid-sub-run leaves it "rodando" on disk, and a re-run resumes THERE', async () => {
    const passos = [
      passo('a', [sub('aplicar', 'a1')]),
      passo('b', [sub('aplicar', 'b1'), sub('conferir', 'b2')]),
      passo('c', [sub('aplicar', 'c1')]),
    ];
    const persistidos: ArquivoEstado[] = [];
    const primeiro = executorFalso({ b2: ['queda'] });
    await expect(
      rodarPassos(passos, passos, novo(), deps(primeiro, persistidos)),
    ).rejects.toBeInstanceOf(QuedaSimulada);
    const noDisco = persistidos.at(-1)!;
    expect(registroDe(noDisco, 'b', 'conferir').estado).toBe('rodando');
    expect(registroDe(noDisco, 'b', 'aplicar').estado).toBe('ok');

    const segundo = executorFalso({});
    const { estado } = await rodarPassos(passos, passos, noDisco, deps(segundo));
    // a1 and b1 are NOT re-run; the interrupted b2 is; c runs.
    expect(segundo.chamadas).toEqual(['b2', 'c1']);
    expect(registroDe(estado, 'b', 'conferir').tentativas).toBe(2);
    expect(passos.every((p) => estadoDoPasso(estado, p) === 'ok')).toBe(true);
  });

  it('a failed sub-run skips the rest of its step; a re-run retries it', async () => {
    const passos = [
      passo('a', [sub('aplicar', 'a1'), sub('conferir', 'a2')]),
      passo('b', [sub('aplicar', 'b1')]),
    ];
    const primeiro = executorFalso({ a1: [saida('x', 1)] });
    const r1 = await rodarPassos(passos, passos, novo(), deps(primeiro));
    expect(primeiro.chamadas).toEqual(['a1', 'b1']);
    expect(registroDe(r1.estado, 'a', 'conferir').estado).toBe('pulado');
    const segundo = executorFalso({});
    const r2 = await rodarPassos(passos, passos, r1.estado, deps(segundo));
    expect(segundo.chamadas).toEqual(['a1', 'a2']);
    expect(estadoDoPasso(r2.estado, passos[0]!)).toBe('ok');
  });

  it('a hold (retido) skips its dependants but not independent steps, and survives a re-run', async () => {
    const reter = (): Veredito => ({ estado: 'retido', motivo: 'STOP' });
    const passos = [
      passo('censo', [sub('ler', 'censo', reter)]),
      passo('aplica', [sub('aplicar', 'aplica')], { dependeDe: ['censo'] }),
      passo('outro', [sub('aplicar', 'outro')]),
    ];
    const ex = executorFalso({});
    const r1 = await rodarPassos(passos, passos, novo(), deps(ex));
    expect(ex.chamadas).toEqual(['censo', 'outro']);
    expect(estadoDoPasso(r1.estado, passos[1]!)).toBe('pulado');
    expect(motivoDeBloqueio(r1.estado, passos[1]!, passos)).toContain('depende de censo');

    // A plain re-run does NOT re-run a hold: a person must --refazer it.
    const ex2 = executorFalso({});
    await rodarPassos(passos, passos, r1.estado, deps(ex2));
    expect(ex2.chamadas).toEqual([]);

    // After --refazer, the census runs again and, passing, releases the apply.
    const liberado = refazerPasso(r1.estado, passos[0]!, new Date());
    const ok = executorFalso({});
    const passosOk = [passo('censo', [sub('ler', 'censo')]), passos[1]!, passos[2]!];
    const r3 = await rodarPassos(passosOk, passosOk, liberado, deps(ok));
    expect(ok.chamadas).toEqual(['censo', 'aplica']);
    expect(estadoDoPasso(r3.estado, passos[1]!)).toBe('ok');
  });

  it('`reter` holds exactly the named step, and only while its record stands', async () => {
    const audit = (): Veredito => ({ estado: 'aviso', motivo: 'LI sem nome', reter: ['li'] });
    const passos = [
      passo('audit', [sub('ler', 'audit', audit)]),
      passo('li', [sub('aplicar', 'li')]),
      passo('amazon', [sub('aplicar', 'amazon')]),
    ];
    const ex = executorFalso({});
    const r1 = await rodarPassos(passos, passos, novo(), deps(ex));
    expect(ex.chamadas).toEqual(['audit', 'amazon']);
    expect(motivoDeBloqueio(r1.estado, passos[1]!, passos)).toContain('retido por audit');
    // --refazer audit clears the hold; a clean re-read releases li.
    const passosLimpo = [passo('audit', [sub('ler', 'audit')]), passos[1]!, passos[2]!];
    const r2 = await rodarPassos(
      passosLimpo,
      passosLimpo,
      refazerPasso(r1.estado, passos[0]!, new Date()),
      deps(executorFalso({})),
    );
    expect(estadoDoPasso(r2.estado, passos[1]!)).toBe('ok');
  });

  it('a critical step that does not finish stops the phase', async () => {
    const passos = [
      passo('import', [sub('esperar', 'imp')], { critico: true }),
      passo('depois', [sub('aplicar', 'd')]),
    ];
    const ex = executorFalso({ imp: [saida('x', 1)] });
    const { paradoEm } = await rodarPassos(passos, passos, novo(), deps(ex));
    expect(paradoEm).toBe('import');
    expect(ex.chamadas).toEqual(['imp']);
  });

  it('"nothing to do" marks the rest of the step done without running it', async () => {
    const nada = (): Veredito => ({ estado: 'ok', motivo: 'zero', nadaAFazer: true });
    const passos = [
      passo('a', [sub('guarda', 'g', nada), sub('aplicar', 'ap'), sub('conferir', 'cf')]),
    ];
    const ex = executorFalso({});
    const { estado } = await rodarPassos(passos, passos, novo(), deps(ex));
    expect(ex.chamadas).toEqual(['g']);
    expect(estadoDoPasso(estado, passos[0]!)).toBe('ok');
  });

  it('retries a transient failure, and not a deterministic one', async () => {
    const passos = [passo('a', [sub('aplicar', 'a1')]), passo('b', [sub('aplicar', 'b1')])];
    const ex = executorFalso({
      a1: [saida('14 UNAVAILABLE', 1), saida('ok')],
      b1: [saida('FAILED_PRECONDITION', 1)],
    });
    const { estado } = await rodarPassos(passos, passos, novo(), deps(ex));
    expect(ex.chamadas).toEqual(['a1', 'a1', 'b1']);
    expect(estadoDoPasso(estado, passos[0]!)).toBe('ok');
    expect(estadoDoPasso(estado, passos[1]!)).toBe('falhou');
  });

  it('a config-skipped step is skipped, and so are its dependants', async () => {
    const passos = [
      passo('sts', [sub('x', 'sts')], { pularPorque: 'sts: null' }),
      passo('urls', [sub('aplicar', 'urls')], { dependeDe: ['sts'] }),
    ];
    const ex = executorFalso({});
    const { estado } = await rodarPassos(passos, passos, novo(), deps(ex));
    expect(ex.chamadas).toEqual([]);
    expect(estadoDoPasso(estado, passos[1]!)).toBe('pulado');
  });

  it('an anticipated failure inside a sub-run is a verdict, not a crash', async () => {
    const quebrado: SubComando = {
      ...sub('aplicar', 'w'),
      comando: () => {
        throw new FalhaDoPassoError('sem manifesto');
      },
    };
    const passos = [passo('w', [quebrado]), passo('b', [sub('aplicar', 'b1')])];
    const ex = executorFalso({});
    const { estado } = await rodarPassos(passos, passos, novo(), deps(ex));
    expect(registroDe(estado, 'w', 'aplicar')).toMatchObject({
      estado: 'falhou',
      motivo: 'FalhaDoPassoError: sem manifesto',
    });
    expect(ex.chamadas).toEqual(['b1']);
  });

  it('a wait re-polls the operation the start step stored, and never starts it twice', async () => {
    let polls = 0;
    const passos: Passo[] = [
      passo('iniciar', [
        {
          tipo: 'interno',
          id: 'iniciar',
          rotulo: 'start',
          executar: () =>
            Promise.resolve({ estado: 'ok', motivo: 'started', variaveis: { op: 'ops/1' } }),
        },
      ]),
      passo('esperar', [
        {
          tipo: 'espera',
          id: 'esperar',
          rotulo: 'wait',
          variavelOperacao: 'op',
          consultar: (op) => ({ programa: 'gcloud', cwd: 'repo', args: [op] }),
          ler: () =>
            ++polls < 3
              ? { fim: false, progresso: `${polls}` }
              : { fim: true, veredito: { estado: 'ok', motivo: 'done' } },
          intervaloS: 1,
          limiteMin: 60,
        },
      ]),
    ];
    const ex = executorFalso({});
    const { estado } = await rodarPassos(passos, passos, novo(), deps(ex));
    expect(ex.chamadas).toEqual(['ops/1', 'ops/1', 'ops/1']);
    expect(estado.variaveis.op).toBe('ops/1');
    expect(estadoDoPasso(estado, passos[1]!)).toBe('ok');
  });

  it('a wait with no stored operation fails instead of polling nothing', async () => {
    const passos: Passo[] = [
      passo('esperar', [
        {
          tipo: 'espera',
          id: 'esperar',
          rotulo: 'wait',
          variavelOperacao: 'op',
          consultar: (op) => ({ programa: 'gcloud', cwd: 'repo', args: [op] }),
          ler: () => ({ fim: true, veredito: { estado: 'ok', motivo: 'x' } }),
          intervaloS: 1,
          limiteMin: 1,
        },
      ]),
    ];
    const { estado } = await rodarPassos(passos, passos, novo(), deps(executorFalso({})));
    expect(registroDe(estado, 'esperar', 'esperar').estado).toBe('falhou');
  });
});
