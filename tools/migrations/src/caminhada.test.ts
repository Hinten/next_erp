import { describe, expect, it } from 'vitest';

import {
  AgendaVirtual,
  embaralhado,
  maisCedo,
  type Politica,
  ultimoPrimeiro,
} from './agendaVirtual';
import { caminharComEscritas, PiscinaContinua, type Resultado } from './caminhada';

/**
 * Every RPC below PARKS on an {@link AgendaVirtual} and is released one at a time
 * when the program is idle — no timers, so no assertion here depends on how fast
 * the machine is (memory: #2266's staggered-setTimeout flake).
 */

/* -------------------------------------------------------------------------- */
/*                                  Fixtures                                  */
/* -------------------------------------------------------------------------- */

/** A page source whose every read parks as `leitura:<k>`. */
function fonte(
  agenda: AgendaVirtual,
  paginas: number[][],
  opts: { r?: number; falhaNaLeitura?: { pagina: number; erro: unknown } } = {},
) {
  const estado = { lidas: 0, fechada: false, esgotada: false };
  async function* gerar(): AsyncGenerator<number[]> {
    try {
      for (let k = 0; k < paginas.length; k += 1) {
        const pagina = await agenda.estacionar(`leitura:${k}`, opts.r ?? 1, () => {
          if (opts.falhaNaLeitura?.pagina === k) throw opts.falhaNaLeitura.erro;
          return paginas[k]!;
        });
        estado.lidas += 1;
        yield pagina;
      }
      estado.esgotada = true;
    } finally {
      estado.fechada = true;
    }
  }
  return { paginas: gerar(), estado };
}

/** A writer whose every write parks as `escrita:<item>` and resolves `v<item>`. */
function escritor(agenda: AgendaVirtual, L: number, falhas = new Map<number, unknown>()) {
  const eventos: string[] = [];
  const iniciadas: number[] = [];
  const escrever = (item: number): Promise<string> => {
    iniciadas.push(item);
    eventos.push(`inicio:${item}`);
    return agenda.estacionar(`escrita:${item}`, L, () => {
      const falha = falhas.get(item);
      if (falha !== undefined) {
        eventos.push(`falha:${item}`);
        throw falha;
      }
      return `v${item}`;
    });
  };
  return { escrever, iniciadas, eventos };
}

interface Log {
  pagina: number[];
  resultados: ReadonlyArray<Resultado<string>>;
}

function planejador() {
  const logs: Log[] = [];
  let planejadas = 0;
  const planejar = (pagina: number[]) => {
    planejadas += 1;
    return {
      escritas: pagina,
      emitir: (resultados: ReadonlyArray<Resultado<string>>) => {
        logs.push({ pagina, resultados });
      },
    };
  };
  return { planejar, logs, planejadas: () => planejadas };
}

const ok = (i: number) => ({ status: 'fulfilled', value: `v${i}` }) as const;
const paginasDe = (quantas: number, tamanho: number) =>
  Array.from({ length: quantas }, (_, k) =>
    Array.from({ length: tamanho }, (_, j) => k * tamanho + j),
  );

/* -------------------------------------------------------------------------- */
/*                               PiscinaContinua                              */
/* -------------------------------------------------------------------------- */

describe('PiscinaContinua — a bounded pool items join over time', () => {
  it('never runs more than `limite`, does reach it, and starts in SUBMISSION order', async () => {
    const agenda = new AgendaVirtual();
    const piscina = new PiscinaContinua<string>(3);
    const iniciados: number[] = [];
    const saidas = Array.from({ length: 10 }, (_, i) =>
      piscina.submeter(() => {
        iniciados.push(i);
        return agenda.estacionar(`escrita:${i}`, 1, () => `v${i}`);
      }),
    );
    let pico = 0;
    // Release the NEWEST first, so completion order is nothing like start order.
    const tudo = Promise.all(saidas);
    const resultados = await agenda.conduzir(tudo, ultimoPrimeiro, (a) => {
      expect(piscina.emAndamento).toBeLessThanOrEqual(3);
      pico = Math.max(pico, a.contar('escrita:'));
    });

    expect(pico).toBe(3);
    expect(iniciados).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(resultados).toEqual(Array.from({ length: 10 }, (_, i) => ok(i)));
    expect(piscina.primeiraFalha).toBeUndefined();
  });

  it('after a rejection starts NOTHING: queued and later items resolve undefined, started ones settle', async () => {
    const agenda = new AgendaVirtual();
    const piscina = new PiscinaContinua<string>(2);
    const erro = new Error('UNAVAILABLE');
    const iniciados: number[] = [];
    const submeter = (i: number) =>
      piscina.submeter(() => {
        iniciados.push(i);
        return agenda.estacionar(`escrita:${i}`, 1, () => {
          if (i === 1) throw erro;
          return `v${i}`;
        });
      });
    const saidas = [0, 1, 2, 3].map(submeter);
    // Item 1 fails while item 0 is still on the wire.
    const primeiroO1: Politica = (p) => p.find((x) => x.rotulo === 'escrita:1') ?? p[0]!;
    const resultados = await agenda.conduzir(Promise.all(saidas), primeiroO1);

    expect(iniciados).toEqual([0, 1]);
    expect(resultados).toEqual([ok(0), { status: 'rejected', reason: erro }, undefined, undefined]);
    expect(piscina.primeiraFalha).toEqual({ reason: erro });
    await expect(submeter(4)).resolves.toBeUndefined();
    expect(iniciados).toEqual([0, 1]);
  });

  it('abortar() from outside stops it the same way, and the FIRST failure wins', async () => {
    const agenda = new AgendaVirtual();
    const piscina = new PiscinaContinua<string>(1);
    const a = piscina.submeter(() => agenda.estacionar('escrita:0', 1, () => 'v0'));
    const b = piscina.submeter(() => agenda.estacionar('escrita:1', 1, () => 'v1'));
    await agenda.quieto();
    piscina.abortar('leitura falhou');
    piscina.abortar('segunda falha');

    const resultados = await agenda.conduzir(Promise.all([a, b]));
    expect(resultados).toEqual([ok(0), undefined]);
    expect(piscina.primeiraFalha).toEqual({ reason: 'leitura falhou' });
  });

  it('records a SYNCHRONOUS throw from fn as a rejection instead of escaping', async () => {
    const piscina = new PiscinaContinua<string>(1);
    const erro = new Error('sync');
    await expect(
      piscina.submeter(() => {
        throw erro;
      }),
    ).resolves.toEqual({ status: 'rejected', reason: erro });
    expect(piscina.primeiraFalha?.reason).toBe(erro);
  });

  it('refuses a limite that is not an integer >= 1', () => {
    for (const limite of [0, -1, 1.5, Number.NaN]) {
      expect(() => new PiscinaContinua(limite)).toThrow(RangeError);
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                             caminharComEscritas                            */
/* -------------------------------------------------------------------------- */

describe('caminharComEscritas — reads overlap writes, one pool, pages logged in order', () => {
  it('reads page N+1 while page N’s writes are still in flight', async () => {
    const agenda = new AgendaVirtual();
    const f = fonte(agenda, paginasDe(4, 3), { r: 1 });
    const w = escritor(agenda, 50);
    const p = planejador();
    let sobreposicoes = 0;
    await agenda.conduzir(
      caminharComEscritas(f.paginas, p.planejar, w.escrever, {
        escritasEmVoo: 8,
        paginasAbertas: 3,
      }),
      maisCedo,
      (a) => {
        if (a.contar('leitura:') > 0 && a.contar('escrita:') > 0) sobreposicoes += 1;
      },
    );
    // A per-page loop never has a read and a write parked at the same time.
    expect(sobreposicoes).toBeGreaterThan(0);
    expect(p.logs.map((l) => l.pagina)).toEqual(paginasDe(4, 3));
  });

  it('keeps the pool FULL across page boundaries — no per-page drain', async () => {
    const agenda = new AgendaVirtual();
    // 5 writes per page, 4 slots: a per-page loop would run 4, then 1 alone.
    const paginas = paginasDe(6, 5);
    const f = fonte(agenda, paginas, { r: 1 });
    const w = escritor(agenda, 100);
    const p = planejador();
    let verificados = 0;
    await agenda.conduzir(
      caminharComEscritas(f.paginas, p.planejar, w.escrever, {
        escritasEmVoo: 4,
        paginasAbertas: 3,
      }),
      maisCedo,
      (a) => {
        const emVoo = a.contar('escrita:');
        if (emVoo > 0 && w.iniciadas.length < 30) {
          verificados += 1;
          expect(emVoo).toBe(4);
        }
      },
    );
    expect(verificados).toBeGreaterThan(20); // not vacuous
    expect(w.iniciadas).toEqual(paginas.flat());
  });

  it.each([
    ['earliest first', maisCedo],
    ['newest first', ultimoPrimeiro],
    ['shuffled (seed 1)', embaralhado(1)],
    ['shuffled (seed 7)', embaralhado(7)],
    ['shuffled (seed 42)', embaralhado(42)],
  ])(
    'logs every page in page order with aligned results — completion order: %s',
    async (_n, politica) => {
      const agenda = new AgendaVirtual();
      const paginas = [[0, 1, 2], [3], [], [4, 5, 6, 7, 8], [9, 10]];
      const f = fonte(agenda, paginas);
      const w = escritor(agenda, 10);
      const p = planejador();
      const saida = await agenda.conduzir(
        caminharComEscritas(f.paginas, p.planejar, w.escrever, {
          escritasEmVoo: 3,
          paginasAbertas: 2,
        }),
        politica,
      );

      expect(saida.primeiraFalha).toBeUndefined();
      expect(p.logs).toEqual(paginas.map((pagina) => ({ pagina, resultados: pagina.map(ok) })));
      expect(f.estado.esgotada).toBe(true);
    },
  );

  it('logs a page as soon as ITS writes settle, while later pages’ writes are still parked', async () => {
    const agenda = new AgendaVirtual();
    const f = fonte(agenda, [
      [0, 1],
      [2, 3],
    ]);
    const w = escritor(agenda, 10);
    const p = planejador();
    // Reads first, then page 0's writes, then the rest.
    const politica: Politica = (pend) =>
      pend.find((x) => x.rotulo.startsWith('leitura:')) ??
      pend.find((x) => x.rotulo === 'escrita:0' || x.rotulo === 'escrita:1') ??
      pend[0]!;
    let ansioso = false;
    await agenda.conduzir(
      caminharComEscritas(f.paginas, p.planejar, w.escrever, {
        escritasEmVoo: 4,
        paginasAbertas: 3,
      }),
      politica,
      (a) => {
        if (p.logs.length === 1 && a.contar('escrita:2') + a.contar('escrita:3') === 2)
          ansioso = true;
      },
    );
    expect(ansioso).toBe(true);
  });

  it('never holds more than `paginasAbertas` pages planned but unlogged — and does reach it', async () => {
    const agenda = new AgendaVirtual();
    const f = fonte(agenda, paginasDe(8, 2), { r: 1 });
    const w = escritor(agenda, 100);
    const p = planejador();
    let pico = 0;
    await agenda.conduzir(
      caminharComEscritas(f.paginas, p.planejar, w.escrever, {
        escritasEmVoo: 2,
        paginasAbertas: 3,
      }),
      maisCedo,
      () => {
        const abertas = p.planejadas() - p.logs.length;
        expect(abertas).toBeLessThanOrEqual(3);
        pico = Math.max(pico, abertas);
      },
    );
    expect(pico).toBe(3);
  });

  it('a write FAULT: nothing starts after it, started writes settle, planned pages are logged in order, the source is closed', async () => {
    const agenda = new AgendaVirtual();
    const erro = Object.assign(new Error('UNAVAILABLE'), { code: 14 });
    const paginas = paginasDe(5, 4);
    const f = fonte(agenda, paginas, { r: 1 });
    const w = escritor(agenda, 10, new Map([[5, erro]]));
    const p = planejador();

    const saida = await agenda.conduzir(
      caminharComEscritas(f.paginas, p.planejar, w.escrever, {
        escritasEmVoo: 3,
        paginasAbertas: 2,
      }),
    );

    expect(saida.primeiraFalha).toEqual({ reason: erro });
    // No write STARTED after the failure was recorded.
    const iFalha = w.eventos.indexOf('falha:5');
    expect(w.eventos.slice(iFalha + 1).filter((e) => e.startsWith('inicio:'))).toEqual([]);
    expect(w.iniciadas).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    // Every planned page is logged, in order; every started write has its verdict.
    expect(p.logs).toEqual([
      { pagina: [0, 1, 2, 3], resultados: [ok(0), ok(1), ok(2), ok(3)] },
      {
        pagina: [4, 5, 6, 7],
        resultados: [ok(4), { status: 'rejected', reason: erro }, ok(6), ok(7)],
      },
      { pagina: [8, 9, 10, 11], resultados: [undefined, undefined, undefined, undefined] },
    ]);
    // Page 3 was read ahead but never planned; the source was closed early.
    expect(f.estado.lidas).toBe(4);
    expect(f.estado.esgotada).toBe(false);
    expect(f.estado.fechada).toBe(true);
    expect(agenda.pendentes).toEqual([]);
  });

  it('a READ failure while earlier writes are in flight: they settle and are logged, then the read error comes back', async () => {
    const agenda = new AgendaVirtual();
    const erro = new Error('DEADLINE_EXCEEDED');
    const f = fonte(agenda, paginasDe(4, 3), { r: 1, falhaNaLeitura: { pagina: 2, erro } });
    const w = escritor(agenda, 10);
    const p = planejador();

    const saida = await agenda.conduzir(
      caminharComEscritas(f.paginas, p.planejar, w.escrever, {
        escritasEmVoo: 2,
        paginasAbertas: 3,
      }),
    );

    expect(saida.primeiraFalha).toEqual({ reason: erro });
    expect(w.iniciadas).toEqual([0, 1]);
    expect(p.logs).toEqual([
      { pagina: [0, 1, 2], resultados: [ok(0), ok(1), undefined] },
      { pagina: [3, 4, 5], resultados: [undefined, undefined, undefined] },
    ]);
    expect(agenda.pendentes).toEqual([]);
  });

  it('a planejar that THROWS stops the walk the same way', async () => {
    const agenda = new AgendaVirtual();
    const erro = new TypeError('bug in the plan');
    const f = fonte(agenda, paginasDe(4, 2), { r: 1 });
    const w = escritor(agenda, 10);
    const p = planejador();
    const planejar = (pagina: number[]) => {
      if (pagina[0] === 4) throw erro;
      return p.planejar(pagina);
    };

    const saida = await agenda.conduzir(
      caminharComEscritas(f.paginas, planejar, w.escrever, { escritasEmVoo: 4, paginasAbertas: 3 }),
    );

    expect(saida.primeiraFalha).toEqual({ reason: erro });
    expect(p.logs.map((l) => l.pagina)).toEqual([
      [0, 1],
      [2, 3],
    ]);
    expect(p.logs.flatMap((l) => l.resultados)).toEqual([ok(0), ok(1), ok(2), ok(3)]);
    expect(f.estado.fechada).toBe(true);
    expect(f.estado.esgotada).toBe(false);
  });

  it('an emitir that THROWS stops new writes but still logs the pages after it', async () => {
    const agenda = new AgendaVirtual();
    const erro = new Error('disk full');
    const f = fonte(agenda, paginasDe(5, 2), { r: 1 });
    const w = escritor(agenda, 10);
    const p = planejador();
    const planejar = (pagina: number[]) => {
      const plano = p.planejar(pagina);
      if (pagina[0] !== 2) return plano;
      return {
        ...plano,
        emitir: () => {
          throw erro;
        },
      };
    };

    const saida = await agenda.conduzir(
      caminharComEscritas(f.paginas, planejar, w.escrever, { escritasEmVoo: 2, paginasAbertas: 2 }),
    );

    expect(saida.primeiraFalha).toEqual({ reason: erro });
    // Page 1 ([2, 3]) is the one that failed to log; the pages around it log.
    expect(p.logs.map((l) => l.pagina)).toEqual([
      [0, 1],
      [4, 5],
    ]);
    expect(p.logs[1]!.resultados).toEqual([ok(4), ok(5)]);
    // Nothing started after the failure; the walk stopped before page 3.
    expect(w.iniciadas).toEqual([0, 1, 2, 3, 4, 5]);
    expect(f.estado.fechada).toBe(true);
    expect(f.estado.esgotada).toBe(false);
  });

  // An observer that throws (a progress sink that failed) is a failure like any
  // other: it stops the walk, and every write that started still settles and is
  // logged before the walk returns. With 1 open page the walk is awaiting the
  // failing page's log; with 3 it is not, and the page after it must still wait
  // for its own writes instead of riding the rejection past them.
  it.each<[paginasAbertas: number, paginasLogadas: number]>([
    [1, 1],
    [3, 3],
  ])(
    'an observar that THROWS stops the walk, and every started write settles and is logged (paginasAbertas %i)',
    async (paginasAbertas, paginasLogadas) => {
      const agenda = new AgendaVirtual();
      const erro = new Error('progress sink closed');
      const f = fonte(agenda, paginasDe(3, 2), { r: 1 });
      const w = escritor(agenda, 10);
      const p = planejador();
      let chamadas = 0;
      const observar = () => {
        chamadas += 1;
        if (chamadas === 1) throw erro;
      };

      const saida = await agenda.conduzir(
        caminharComEscritas(
          f.paginas,
          p.planejar,
          w.escrever,
          { escritasEmVoo: 2, paginasAbertas },
          observar,
        ),
      );

      expect(saida.primeiraFalha).toEqual({ reason: erro });
      expect(p.logs.map((l) => l.pagina)).toEqual(paginasDe(paginasLogadas, 2));
      // No write is still in flight when the walk returns…
      expect(agenda.contar('escrita:')).toBe(0);
      // …and every write that started is logged as landed, in walk order.
      const logadasOk = p.logs.flatMap((l) =>
        l.resultados.flatMap((r, j) => (r?.status === 'fulfilled' ? [l.pagina[j]] : [])),
      );
      expect(logadasOk).toEqual(w.iniciadas);
      expect(f.estado.fechada).toBe(true);
    },
  );

  it('an observar that throws on the LAST page still RESOLVES with it, after every page logged', async () => {
    const agenda = new AgendaVirtual();
    const erro = new Error('progress sink closed');
    const f = fonte(agenda, paginasDe(2, 2), { r: 1 });
    const w = escritor(agenda, 10);
    const p = planejador();
    const observar = (estado: { paginasEmitidas: number }) => {
      if (estado.paginasEmitidas === 2) throw erro;
    };

    const saida = await agenda.conduzir(
      caminharComEscritas(
        f.paginas,
        p.planejar,
        w.escrever,
        { escritasEmVoo: 2, paginasAbertas: 2 },
        observar,
      ),
    );

    expect(saida.primeiraFalha).toEqual({ reason: erro });
    expect(p.logs.map((l) => l.resultados)).toEqual([
      [ok(0), ok(1)],
      [ok(2), ok(3)],
    ]);
    expect(f.estado.esgotada).toBe(true);
  });

  it('refuses bad options before reading anything', async () => {
    for (const opcoes of [
      { escritasEmVoo: 0, paginasAbertas: 3 },
      { escritasEmVoo: 4, paginasAbertas: 0 },
      { escritasEmVoo: 4, paginasAbertas: 1.5 },
    ]) {
      const agenda = new AgendaVirtual();
      const f = fonte(agenda, paginasDe(2, 2));
      const w = escritor(agenda, 1);
      await expect(
        caminharComEscritas(f.paginas, planejador().planejar, w.escrever, opcoes),
      ).rejects.toThrow(RangeError);
      await agenda.quieto();
      expect(agenda.pendentes).toEqual([]);
    }
  });
});
