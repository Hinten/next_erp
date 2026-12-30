/**
 * The turn of the live read: one at a time, in the order of arrival, a bounded line and a bounded
 * wait, and every place given back. The sleep is released by hand, so no test waits.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ESPERA_DA_VEZ_AO_VIVO_MS,
  MAX_PEDIDOS_AO_VIVO,
  VEZ_AO_VIVO_OCUPADA,
  comVezAoVivo,
  pedidosAoVivoEmCurso,
} from './vezAoVivo';

/** A sleep that ends when the test says so. */
interface Espera {
  readonly ms: number;
  readonly acabar: () => void;
}

let esperas: Espera[];
/** What ran, in order: `+a` started, `-a` ended. */
let diario: string[];

const esperar = (ms: number) =>
  new Promise<void>((acabar) => {
    esperas.push({ ms, acabar });
  });

/** The signal of a client that stays. */
const FICA = new AbortController().signal;

/** Lets every pending promise run. */
const assentar = () => new Promise<void>((r) => setImmediate(r));

/** A request whose read ends when the test says so. */
function pedir(nome: string, cliente = new AbortController()) {
  let terminar: () => void = () => undefined;
  let quebrar: (err: Error) => void = () => undefined;
  const leitura = new Promise<string>((resolver, rejeitar) => {
    terminar = () => resolver(nome);
    quebrar = rejeitar;
  });
  const resposta = comVezAoVivo(esperar, cliente.signal, async () => {
    diario.push(`+${nome}`);
    try {
      return await leitura;
    } finally {
      diario.push(`-${nome}`);
    }
  });
  return { resposta, terminar, quebrar };
}

beforeEach(() => {
  esperas = [];
  diario = [];
});

afterEach(async () => {
  await assentar();
  expect(pedidosAoVivoEmCurso()).toBe(0);
  // The turn is free: a new request runs at once, with no wait.
  const antes = esperas.length;
  expect(await comVezAoVivo(esperar, FICA, () => Promise.resolve('livre'))).toBe('livre');
  expect(esperas).toHaveLength(antes);
});

describe('★ one at a time', () => {
  it('the first runs at once, with no wait', async () => {
    const a = pedir('a');
    await assentar();
    expect(diario).toEqual(['+a']);
    expect(esperas).toEqual([]);
    a.terminar();
    expect(await a.resposta).toBe('a');
  });

  it('★ the others start in the order of arrival, each after the one before ended', async () => {
    const a = pedir('a');
    const b = pedir('b');
    const c = pedir('c');
    await assentar();
    expect(diario).toEqual(['+a']);
    a.terminar();
    await assentar();
    expect(diario).toEqual(['+a', '-a', '+b']);
    b.terminar();
    await assentar();
    expect(diario).toEqual(['+a', '-a', '+b', '-b', '+c']);
    c.terminar();
    expect(await Promise.all([a.resposta, b.resposta, c.resposta])).toEqual(['a', 'b', 'c']);
  });

  it('★ a request that arrives while a former WAITER reads still waits: the turn passed on is not free', async () => {
    const a = pedir('a');
    const b = pedir('b');
    await assentar();
    a.terminar();
    await assentar();
    const c = pedir('c');
    await assentar();
    expect(diario).toEqual(['+a', '-a', '+b']);
    b.terminar();
    await assentar();
    expect(diario).toEqual(['+a', '-a', '+b', '-b', '+c']);
    c.terminar();
    expect(await c.resposta).toBe('c');
  });

  it('★ a read that THROWS gives the turn and the place back, and its error is its own', async () => {
    const a = pedir('a');
    const b = pedir('b');
    await assentar();
    const erro = new Error('leitura quebrou');
    a.quebrar(erro);
    await expect(a.resposta).rejects.toBe(erro);
    await assentar();
    expect(diario).toEqual(['+a', '-a', '+b']);
    expect(pedidosAoVivoEmCurso()).toBe(1);
    b.terminar();
    expect(await b.resposta).toBe('b');
  });
});

describe('★ the wait', () => {
  it('each waiting one asks for exactly the limit, 20 s', async () => {
    expect(ESPERA_DA_VEZ_AO_VIVO_MS).toBe(20_000);
    const a = pedir('a');
    const b = pedir('b');
    await assentar();
    expect(esperas.map((e) => e.ms)).toEqual([ESPERA_DA_VEZ_AO_VIVO_MS]);
    a.terminar();
    b.terminar();
    await Promise.all([a.resposta, b.resposta]);
  });

  it('★ past it the request is refused with nothing run, and the turn skips it', async () => {
    const a = pedir('a');
    const b = pedir('b');
    const c = pedir('c');
    await assentar();
    esperas[0]?.acabar();
    expect(await b.resposta).toBe(VEZ_AO_VIVO_OCUPADA);
    expect(pedidosAoVivoEmCurso()).toBe(2);
    a.terminar();
    await assentar();
    expect(diario).toEqual(['+a', '-a', '+c']);
    c.terminar();
    expect(await c.resposta).toBe('c');
  });

  it('a wait that ends after the turn came changes nothing', async () => {
    const a = pedir('a');
    const b = pedir('b');
    await assentar();
    a.terminar();
    await assentar();
    esperas[0]?.acabar();
    await assentar();
    expect(diario).toEqual(['+a', '-a', '+b']);
    b.terminar();
    expect(await b.resposta).toBe('b');
  });

  it('★ whichever comes first when both come together, the turn is never lost', async () => {
    const fins = new Set<string>();
    // The two events a few promise steps apart, each way round: the ties are among them.
    for (let passos = -8; passos <= 8; passos += 1) {
      esperas = [];
      const a = pedir('a');
      const b = pedir('b');
      await assentar();
      const eventos = [() => esperas[0]?.acabar(), () => a.terminar()];
      if (passos < 0) eventos.reverse();
      eventos[0]?.();
      for (let i = 0; i < Math.abs(passos); i += 1) await Promise.resolve();
      eventos[1]?.();
      b.terminar();
      const fim = await b.resposta;
      fins.add(fim === VEZ_AO_VIVO_OCUPADA ? 'ocupada' : 'leu');
      await a.resposta;
      await assentar();
      expect(pedidosAoVivoEmCurso(), String(passos)).toBe(0);
      // Someone holding a lost turn would make this one wait.
      let correu = false;
      void comVezAoVivo(esperar, FICA, () => {
        correu = true;
        return Promise.resolve();
      });
      await assentar();
      expect(correu, String(passos)).toBe(true);
    }
    // Anti-vacuity: both ends were met.
    expect([...fins].sort()).toEqual(['leu', 'ocupada']);
  });
});

describe('★ a client that goes away', () => {
  it('★ while it waits: refused at once, its place free, nothing run, and the turn skips it', async () => {
    const cliente = new AbortController();
    const a = pedir('a');
    const b = pedir('b', cliente);
    const c = pedir('c');
    await assentar();
    expect(pedidosAoVivoEmCurso()).toBe(3);
    cliente.abort();
    expect(await b.resposta).toBe(VEZ_AO_VIVO_OCUPADA);
    expect(pedidosAoVivoEmCurso()).toBe(2);
    a.terminar();
    await assentar();
    expect(diario).toEqual(['+a', '-a', '+c']);
    c.terminar();
    expect(await c.resposta).toBe('c');
  });

  it('★ before it asks: refused with no place taken, whether the turn is free or not', async () => {
    const foi = new AbortController();
    foi.abort();
    expect(await pedir('livre', foi).resposta).toBe(VEZ_AO_VIVO_OCUPADA);
    const a = pedir('a');
    await assentar();
    expect(await pedir('ocupado', foi).resposta).toBe(VEZ_AO_VIVO_OCUPADA);
    expect(esperas).toEqual([]);
    expect(diario).toEqual(['+a']);
    a.terminar();
    await a.resposta;
  });

  it('★ at the instant its turn comes: it does not run, and hands the turn on', async () => {
    const cliente = new AbortController();
    const a = pedir('a');
    const b = pedir('b', cliente);
    const c = pedir('c');
    await assentar();
    a.terminar();
    // `a` hands the turn to `b` a few promise steps later; the client leaves just after.
    await a.resposta;
    cliente.abort();
    expect(await b.resposta).toBe(VEZ_AO_VIVO_OCUPADA);
    await assentar();
    expect(diario).toEqual(['+a', '-a', '+c']);
    c.terminar();
    expect(await c.resposta).toBe('c');
  });

  it('NEAR-MISS: a read already started runs to its end, and its answer stands', async () => {
    const cliente = new AbortController();
    const a = pedir('a', cliente);
    await assentar();
    cliente.abort();
    await assentar();
    expect(diario).toEqual(['+a']);
    expect(pedidosAoVivoEmCurso()).toBe(1);
    a.terminar();
    expect(await a.resposta).toBe('a');
  });
});

describe('★ the places', () => {
  it('★ the request past the last place is refused at once, with no wait, and gives no place back', async () => {
    const dentro = Array.from({ length: MAX_PEDIDOS_AO_VIVO }, (_v, i) => pedir(`p${i}`));
    await assentar();
    expect(pedidosAoVivoEmCurso()).toBe(MAX_PEDIDOS_AO_VIVO);
    for (const nome of ['fora-1', 'fora-2']) {
      expect(await pedir(nome).resposta).toBe(VEZ_AO_VIVO_OCUPADA);
      expect(pedidosAoVivoEmCurso()).toBe(MAX_PEDIDOS_AO_VIVO);
    }
    expect(esperas).toHaveLength(MAX_PEDIDOS_AO_VIVO - 1);
    for (const p of dentro) p.terminar();
    expect(await Promise.all(dentro.map((p) => p.resposta))).toEqual(['p0', 'p1', 'p2', 'p3']);
    expect(diario.filter((d) => d.includes('fora'))).toEqual([]);
  });

  it('NEAR-MISS: a place given back is taken by the next request', async () => {
    const dentro = Array.from({ length: MAX_PEDIDOS_AO_VIVO }, (_v, i) => pedir(`p${i}`));
    await assentar();
    dentro[0]?.terminar();
    await dentro[0]?.resposta;
    const novo = pedir('novo');
    await assentar();
    expect(pedidosAoVivoEmCurso()).toBe(MAX_PEDIDOS_AO_VIVO);
    // Last in line.
    expect(diario).toEqual(['+p0', '-p0', '+p1']);
    for (const p of [...dentro, novo]) p.terminar();
    expect(await novo.resposta).toBe('novo');
    await Promise.all(dentro.map((p) => p.resposta));
  });
});
