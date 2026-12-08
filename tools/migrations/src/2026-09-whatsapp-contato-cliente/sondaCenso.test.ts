import { describe, expect, it } from 'vitest';
import { MigrationArgError } from '../runner';
import {
  escolherForma,
  espacados,
  lerArgsCenso,
  medirDegrau,
  montarAmostra,
  motivoDeParada,
  rodarSonda,
  type Degrau,
  type Medida,
  type Relogio,
} from './sondaCenso';

/** Virtual clock: the earliest timer fires once every microtask has drained. */
function relogioFalso(): Relogio {
  let t = 0;
  let agendado = false;
  const fila: Array<{ em: number; ok: () => void }> = [];
  const girar = (): void => {
    agendado = false;
    fila.sort((a, b) => a.em - b.em);
    const x = fila.shift();
    if (x === undefined) return;
    t = x.em;
    x.ok();
    agendar();
  };
  const agendar = (): void => {
    if (agendado) return;
    agendado = true;
    setImmediate(girar);
  };
  return {
    agora: () => t,
    esperar: (ms) =>
      new Promise((ok) => {
        fila.push({ em: t + ms, ok });
        agendar();
      }),
  };
}

const DEGRAU: Degrau = {
  forma: 'simples',
  largura: 4,
  canais: 1,
  ordem: 'por-chave',
  rampaMs: 1000,
  janelaMs: 10_000,
};
class ErroGrpc extends Error {
  constructor(readonly code: number) {
    super(`codigo ${code}`);
  }
}
const codigoDe = (err: unknown) =>
  err instanceof ErroGrpc ? { code: err.code, message: err.message } : null;
function documentos(n: number) {
  const usados: string[] = [];
  return {
    usados,
    proximo: () => {
      if (usados.length >= n) return undefined;
      usados.push(`d${usados.length}`);
      return usados.at(-1);
    },
  };
}

describe('lerArgsCenso', () => {
  it('requires --project and refuses write modes, unknown flags and bad widths', () => {
    expect(lerArgsCenso(['--project', 'p'])).toMatchObject({
      projectId: 'p',
      larguras: [64, 128, 256, 512],
      janelaMs: 20_000,
    });
    for (const argv of [
      [],
      ['--project'],
      ['--project', 'p', '--apply', 'x'],
      ['--project', 'p', '--project', 'q'],
      ['--project', 'p', '--larguras', '64,64'],
      ['--project', 'p', '--larguras', '64,'],
      ['--project', 'p', '--segundos', '1'],
    ])
      expect(() => lerArgsCenso(argv), argv.join(' ')).toThrow(MigrationArgError);
  });
});

describe('sample', () => {
  it('takes evenly spaced starts, and all of a short list', () => {
    expect(espacados([0, 1, 2, 3, 4, 5, 6, 7], 4)).toEqual([0, 2, 4, 6]);
    expect(espacados([1, 2], 4)).toEqual([1, 2]);
  });
  it('gives every path once across both orders, even when pages overlap', () => {
    const { porChave, espalhada } = montarAmostra([
      ['a1', 'a2', 'a3', 'a4'],
      ['a4', 'b1', 'b2', 'b3', 'b4'],
    ]);
    expect(porChave).toEqual(['a1', 'a2', 'a3', 'b1', 'b2', 'b3']);
    expect(espalhada).toEqual(['a4', 'b4']);
  });
});

describe('medirDegrau', () => {
  it('counts only the window, never repeats a document, and bills the rest', async () => {
    const relogio = relogioFalso();
    const docs = documentos(1000);
    const m = await medirDegrau(
      DEGRAU,
      docs.proximo,
      async (_c, i) => {
        await relogio.esperar(500);
        return i === 0;
      },
      codigoDe,
      relogio,
    );
    // 4 in flight at 500 ms each = 8/s.
    expect(m.porSegundo).toBeCloseTo(8, 0);
    expect(m.p50).toBe(500);
    expect(m.primeiraMs).toBe(500);
    expect(m.comFilhos).toBe(1);
    expect(m.chamadas).toBe(docs.usados.length);
    expect(m.chamadas).toBeGreaterThan(m.naJanela);
    expect(motivoDeParada(m)).toBeNull();
  });
  it('starts nothing new after RESOURCE_EXHAUSTED', async () => {
    const relogio = relogioFalso();
    const docs = documentos(1000);
    const m = await medirDegrau(
      DEGRAU,
      docs.proximo,
      async (_c, i) => {
        await relogio.esperar(500);
        if (i >= 10) throw new ErroGrpc(8);
        return false;
      },
      codigoDe,
      relogio,
    );
    expect(m.chamadas).toBeLessThanOrEqual(10 + DEGRAU.largura);
    expect(motivoDeParada(m)).toBe('RESOURCE_EXHAUSTED');
  });
  it('tolerates rare transient errors, stops on many, and records a refusal', async () => {
    const rodar = async (falha: (i: number) => number | null) => {
      const relogio = relogioFalso();
      return medirDegrau(
        { ...DEGRAU, largura: 10 },
        documentos(10_000).proximo,
        async (_c, i) => {
          await relogio.esperar(100);
          const code = falha(i);
          if (code !== null) throw new ErroGrpc(code);
          return false;
        },
        codigoDe,
        relogio,
      );
    };
    expect(motivoDeParada(await rodar((i) => (i % 100 === 99 ? 14 : null)))).toBeNull();
    expect(motivoDeParada(await rodar((i) => (i % 10 === 9 ? 14 : null)))).toContain('failed');
    expect((await rodar(() => 3)).recusa).toBe('3 codigo 3');
  });
  it('rethrows an error it does not recognise and reports an exhausted sample', async () => {
    const relogio = relogioFalso();
    await expect(
      medirDegrau(
        DEGRAU,
        documentos(10).proximo,
        async () => {
          throw new TypeError('bug');
        },
        codigoDe,
        relogio,
      ),
    ).rejects.toThrow(TypeError);
    const curto = relogioFalso();
    const m = await medirDegrau(
      DEGRAU,
      documentos(5).proximo,
      async () => {
        await curto.esperar(100);
        return false;
      },
      codigoDe,
      curto,
    );
    expect(m.chamadas).toBe(5);
    expect(motivoDeParada(m)).toBe('sample exhausted');
  });
});

const medida = (degrau: Degrau, porSegundo: number, extra: Partial<Medida> = {}): Medida => ({
  degrau,
  chamadas: 1000,
  naJanela: 1000,
  janelaMs: 1000,
  porSegundo,
  p50: 1,
  p95: 1,
  primeiraMs: 1,
  erros: new Map(),
  comFilhos: 0,
  recusa: null,
  acabouAmostra: false,
  ...extra,
});

describe('rodarSonda', () => {
  const opcoes = { larguras: [64, 128], janelaMs: 1000 };
  it('ladders the clearly faster shape, then repeats the best width with more channels', async () => {
    const vistos: string[] = [];
    const r = await rodarSonda(opcoes, async (d) => {
      vistos.push(`${d.forma}/${d.largura}/${d.canais}/${d.ordem}`);
      return medida(d, d.forma === 'pagina-1' ? d.largura : 12);
    });
    expect(r.parada).toBeNull();
    expect(vistos).toEqual([
      'sdk/32/1/por-chave',
      'simples/32/1/por-chave',
      'pagina-1/32/1/por-chave',
      'leitura-passada/32/1/por-chave',
      'pagina-1/64/1/por-chave',
      'pagina-1/128/2/por-chave',
      'pagina-1/128/8/por-chave',
      'pagina-1/128/8/espalhada',
    ]);
  });
  it('skips a refused optional shape but stops on quota or a refused baseline', async () => {
    const recusada = await rodarSonda(opcoes, async (d) =>
      medida(d, 12, d.forma === 'leitura-passada' ? { recusa: '3 x' } : {}),
    );
    expect(recusada.parada).toBeNull();
    const base = await rodarSonda(opcoes, async (d) => medida(d, 0, { recusa: '7 x' }));
    expect(base).toMatchObject({ parada: 'refused: 7 x' });
    expect(base.medidas).toHaveLength(1);
    const cota = await rodarSonda(opcoes, async (d) =>
      medida(d, 12, d.largura === 64 ? { erros: new Map([[8, 1]]) } : {}),
    );
    expect(cota.parada).toBe('RESOURCE_EXHAUSTED');
    expect(cota.medidas).toHaveLength(5);
    const ambas = await rodarSonda(opcoes, async (d) =>
      medida(
        d,
        12,
        d.forma === 'leitura-passada' ? { recusa: '3 x', erros: new Map([[8, 1]]) } : {},
      ),
    );
    expect(ambas.parada).toBe('RESOURCE_EXHAUSTED');
    expect(ambas.medidas).toHaveLength(4);
  });
  it('keeps the plain shape when another is only slightly faster', () => {
    const d = (forma: Degrau['forma']): Degrau => ({ ...DEGRAU, forma });
    expect(escolherForma([medida(d('simples'), 10), medida(d('pagina-1'), 14)])).toBe('simples');
    expect(escolherForma([medida(d('simples'), 10), medida(d('pagina-1'), 15)])).toBe('pagina-1');
  });
});
