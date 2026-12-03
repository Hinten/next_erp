import { describe, expect, it } from 'vitest';
import { ESTADO_PEDIDO } from '@delfrance/schemas';
import { MigrationArgError } from '../runner';
import {
  CANDIDATOS_PADRAO,
  DOCS_PADRAO,
  FATIAS_SEQUENCIAIS,
  LIMITE_DE_MEMORIA_DA_CONSULTA,
  SECOES,
  baldesDaProposta,
  censoDoPago,
  chaveDeBalde,
  classificarGrafia,
  classificarId,
  compararBaldes,
  contemChave,
  faixasDaFatiaParalela,
  faixasEntre,
  faixasHex,
  julgarConsultaDoPago,
  julgarConsultaIndexada,
  julgarLeituraPorPai,
  lerArgsMedicao,
  percentil,
  resumirCaminhada,
  tempoDaCaminhada,
  rotuloFaixa,
  tamanhoAproximado,
  tamanhoDoDocumento,
  tipoEhSaida,
  type FaixaDeChave,
  type ResumoDoPlano,
} from './medicao';

const HEX64 = 'a'.repeat(63) + '0';
const AUTO_ID = 'Ab3dEfGh1jKlMn0pQrSt';

/** Ids across every format and every edge of the hex split. */
const AMOSTRA = [
  '0'.repeat(64),
  '0',
  '1',
  '1' + 'f'.repeat(63),
  '9zz',
  'A',
  AUTO_ID,
  'Zzzz',
  'a',
  HEX64,
  'f',
  'f'.repeat(64),
  'g',
  'zzzz',
  '__id123__',
  '-',
  '~~',
];

function quantasFaixasContem(faixas: readonly FaixaDeChave[], id: string): number {
  return faixas.filter((f) => contemChave(f, id)).length;
}

describe('lerArgsMedicao', () => {
  it('requires --project and defaults the rest', () => {
    expect(() => lerArgsMedicao([])).toThrow(MigrationArgError);
    const o = lerArgsMedicao(['--project', 'migracacao-teste']);
    expect(o).toEqual({
      projectId: 'migracacao-teste',
      serviceAccountPath: null,
      docs: DOCS_PADRAO,
      candidatos: CANDIDATOS_PADRAO,
      secoes: new Set(SECOES),
      imprimirPlanos: false,
    });
  });

  it('reads every flag', () => {
    const o = lerArgsMedicao([
      '--project',
      'p',
      '--service-account',
      'sa.json',
      '--docs',
      '5000',
      '--candidates',
      '40',
      '--sections',
      'walk, ranges',
      '--plans',
    ]);
    expect(o.serviceAccountPath).toBe('sa.json');
    expect(o.docs).toBe(5000);
    expect(o.candidatos).toBe(40);
    expect([...o.secoes].sort()).toEqual(['ranges', 'walk']);
    expect(o.imprimirPlanos).toBe(true);
  });

  it('refuses the write flags: the probe has no write mode', () => {
    expect(() => lerArgsMedicao(['--project', 'p', '--apply'])).toThrow(/only reads/);
    expect(() => lerArgsMedicao(['--project', 'p', '--report-only'])).toThrow(/only reads/);
  });

  it.each([
    [['--project', 'p', '--doc', '5']],
    [['--project=p']],
    [['--project', 'p', '--docs']],
    [['--project', '--plans']],
    [['--project', 'p', '--project', 'q']],
    [['--project', 'p', '--docs', '0']],
    [['--project', 'p', '--docs', '1.5']],
    [['--project', 'p', '--sections', 'walk,pagos']],
    [['--project', 'p', 'stray']],
  ])('refuses %j', (argv) => {
    expect(() => lerArgsMedicao(argv)).toThrow(MigrationArgError);
  });
});

describe('key ranges', () => {
  it('faixasHex: sixteen contiguous ranges, open at both ends', () => {
    const f = faixasHex();
    expect(f).toHaveLength(16);
    expect(f[0]).toEqual({ de: null, ate: '1' });
    expect(f[15]).toEqual({ de: 'f', ate: null });
    for (let i = 1; i < f.length; i += 1) expect(f[i]?.de).toBe(f[i - 1]?.ate);
  });

  it('every id, of ANY format, lies in exactly one hex range', () => {
    const f = faixasHex();
    for (const id of AMOSTRA) expect(quantasFaixasContem(f, id), id).toBe(1);
  });

  it('near-miss: a boundary id belongs to the range it opens, not the one it closes', () => {
    const f = faixasHex();
    expect(contemChave({ de: null, ate: '1' }, '1')).toBe(false);
    expect(contemChave({ de: '1', ate: '2' }, '1')).toBe(true);
    expect(f.findIndex((x) => contemChave(x, '1' + 'f'.repeat(63)))).toBe(1);
    // Uppercase sorts between '9' and 'a': a base62 id starting 'A' lands in ["9", "a").
    expect(f.findIndex((x) => contemChave(x, 'A'))).toBe(9);
  });

  it('refuses boundaries that would overlap, leave a gap, or are not ids', () => {
    expect(() => faixasEntre(null, null, ['2', '1'])).toThrow(RangeError);
    expect(() => faixasEntre(null, null, ['1', '1'])).toThrow(RangeError);
    expect(() => faixasEntre('c', 'f', ['b'])).toThrow(RangeError);
    expect(() => faixasEntre('c', 'f', ['f'])).toThrow(RangeError);
    expect(() => faixasEntre(null, null, [''])).toThrow(RangeError);
    expect(() => faixasEntre(null, null, ['a/b'])).toThrow(RangeError);
  });

  it('the walk variants read disjoint slices (no variant warms the cache for another)', () => {
    const fatias = [...FATIAS_SEQUENCIAIS, ...faixasDaFatiaParalela()];
    expect(FATIAS_SEQUENCIAIS).toHaveLength(4);
    expect(faixasDaFatiaParalela()).toHaveLength(16);
    const ids = [
      ...AMOSTRA,
      ...'0123456789abcdef'.split('').flatMap((a) => [`${a}0`, `${a}5`, `${a}f`]),
    ];
    for (const id of ids) expect(quantasFaixasContem(fatias, id), id).toBeLessThanOrEqual(1);
    // ...and the parallel slice is exactly ["c", "f").
    for (const id of ['c', 'c0', 'cf', 'd', 'e', 'ef', 'ezzz']) {
      expect(quantasFaixasContem(faixasDaFatiaParalela(), id), id).toBe(1);
    }
    for (const id of ['bz', 'f', 'f0'])
      expect(quantasFaixasContem(faixasDaFatiaParalela(), id), id).toBe(0);
  });

  it('labels ranges with their open ends', () => {
    expect(rotuloFaixa({ de: null, ate: '1' })).toBe('[−∞, "1")');
    expect(rotuloFaixa({ de: 'f', ate: null })).toBe('["f", +∞)');
  });
});

describe('census of the pago set', () => {
  const ML = new Set(['C1', 'C2']);
  const linha = (id: string, dados: Record<string, unknown>) => ({ id, dados });
  const pago = (dados: Record<string, unknown>) => ({ estado: ESTADO_PEDIDO.pago, ...dados });

  it('classifies ids, spellings and ehSaida', () => {
    expect(classificarId(HEX64)).toBe('hex64');
    expect(classificarId(AUTO_ID)).toBe('base62x20');
    // Near-misses: uppercase hex, 63 chars, 21 chars.
    expect(classificarId(HEX64.toUpperCase())).not.toBe('hex64');
    expect(classificarId(HEX64.slice(1))).toBe('outro');
    expect(classificarId(AUTO_ID + 'x')).toBe('outro');

    expect(classificarGrafia('documents/integracao/C1', 'C1')).toBe('canonica');
    expect(classificarGrafia('integracao/C1', 'C1')).toBe('nua');
    expect(classificarGrafia('/documents/integracao/C1', 'C1')).toBe('tolerada');
    expect(classificarGrafia('documents/integracao/C1/', 'C1')).toBe('tolerada');

    expect(tipoEhSaida(true)).toBe('true');
    expect(tipoEhSaida(false)).toBe('false');
    expect(tipoEhSaida(undefined)).toBe('ausente');
    expect(tipoEhSaida(null)).toBe('nulo');
    expect(tipoEhSaida('true')).toBe('outro');
    expect(tipoEhSaida(1)).toBe('outro');
  });

  it('counts candidates the way the audit takes them, and what the equality proposal misses', () => {
    const c = censoDoPago(
      [
        linha('a1', pago({ ehSaida: true, integracaoPedidoOuterRef: 'documents/integracao/C1' })),
        linha('a2', pago({ ehSaida: false, integracaoPedidoOuterRef: 'integracao/C1' })),
        linha('a3', pago({ integracaoPedidoOuterRef: 'documents/integracao/C2' })), // ehSaida absent
        linha('a4', pago({ ehSaida: true, integracaoPedidoOuterRef: '/documents/integracao/C2' })),
        linha('a5', pago({ ehSaida: true, integracaoPedidoOuterRef: 'documents/integracao/X9' })), // not ML
        linha('a6', pago({ ehSaida: true, integracaoPedidoOuterRef: null })),
      ],
      ML,
    );
    expect(c.total).toBe(6);
    expect(c.foraDoPago).toBe(0);
    expect(c.candidatos).toEqual(['a1', 'a2', 'a3', 'a4']);
    expect(c.ehSaida).toEqual({ true: 2, false: 1, ausente: 1, nulo: 0, outro: 0 });
    expect(c.grafia).toEqual({ canonica: 2, nua: 1, tolerada: 1 });
    expect(Object.fromEntries(c.porConta)).toEqual({ C1: 2, C2: 2 });
    expect(Object.fromEntries(c.baldes)).toEqual({
      [chaveDeBalde('C1', true, 'canonica')]: 1,
      [chaveDeBalde('C1', false, 'nua')]: 1,
    });
    // a3 (absent ehSaida) and a4 (tolerated spelling) no equality reaches; a2 too
    // when only the canonical spelling is queried.
    expect(c.inalcancaveis).toBe(2);
    expect(c.inalcancaveisSoCanonica).toBe(3);
  });

  it('flags a returned row the in-memory test would reject (query ≠ test)', () => {
    const c = censoDoPago(
      [
        linha('b1', {
          estado: ESTADO_PEDIDO.finalizado,
          ehSaida: true,
          integracaoPedidoOuterRef: 'documents/integracao/C1',
        }),
      ],
      ML,
    );
    expect(c.foraDoPago).toBe(1);
    expect(c.candidatos).toEqual([]);
  });

  it('baldesDaProposta: conta × {true,false} × {canonica,nua}', () => {
    expect(baldesDaProposta(['C2', 'C1'])).toEqual([
      'C1|true|canonica',
      'C1|true|nua',
      'C1|false|canonica',
      'C1|false|nua',
      'C2|true|canonica',
      'C2|true|nua',
      'C2|false|canonica',
      'C2|false|nua',
    ]);
  });

  it('compararBaldes reports a bucket either side lacks, and nothing when equal', () => {
    const esperado = new Map([
      ['C1|true|canonica', 3],
      ['C1|false|nua', 1],
    ]);
    expect(compararBaldes(esperado, new Map(esperado))).toEqual([]);
    expect(
      compararBaldes(
        esperado,
        new Map([
          ['C1|true|canonica', 3],
          ['C2|true|canonica', 0],
          ['C2|false|canonica', 2],
        ]),
      ),
    ).toEqual([
      { balde: 'C1|false|nua', esperado: 1, contado: 0 },
      { balde: 'C2|false|canonica', esperado: 0, contado: 2 },
    ]);
  });
});

describe('plan verdicts', () => {
  const base: ResumoDoPlano = {
    indices: ['/pedidos (estado ASC)'],
    scansCheios: 0,
    scansPorParticao: 0,
    resultados: 500,
    linhasDeIndice: 500,
    linhasDeEntidade: 500,
    bytesLidos: 1_000_000,
    unidadesDeLeitura: 250,
    picoDeMemoria: 4 * 1024 * 1024,
  };
  const ESTADO = /^(?:\/[^\s/*()]+)*\/pedidos \(estado ASC(?:, [^)]*)?\)/;

  it('passes an estado read confined to its result', () => {
    expect(julgarConsultaDoPago(base, ESTADO)).toEqual({ motivos: [], avisos: [] });
    expect(julgarConsultaDoPago({ ...base, linhasDeIndice: 501 }, ESTADO).motivos).toEqual([]);
  });

  it('fails the wrong index, a full scan, an over-read, or missing counters', () => {
    expect(
      julgarConsultaDoPago({ ...base, indices: ['/pedidos (__key__ ASC)'] }, ESTADO).motivos,
    ).toHaveLength(1);
    expect(julgarConsultaDoPago({ ...base, scansCheios: 1 }, ESTADO).motivos).toHaveLength(1);
    expect(julgarConsultaDoPago({ ...base, linhasDeIndice: 502 }, ESTADO).motivos).toHaveLength(1);
    expect(julgarConsultaDoPago({ ...base, linhasDeIndice: null }, ESTADO).motivos).toHaveLength(1);
  });

  it('warns past half of the 128 MiB cap, not at it', () => {
    const metade = LIMITE_DE_MEMORIA_DA_CONSULTA / 2;
    expect(julgarConsultaDoPago({ ...base, picoDeMemoria: metade }, ESTADO).avisos).toEqual([]);
    expect(
      julgarConsultaDoPago({ ...base, picoDeMemoria: metade + 1 }, ESTADO).avisos,
    ).toHaveLength(1);
    expect(julgarConsultaDoPago({ ...base, picoDeMemoria: null }, ESTADO).avisos).toHaveLength(1);
  });

  it('julgarConsultaIndexada names what it rode', () => {
    const v = julgarConsultaIndexada({ ...base, indices: [] }, ESTADO, 'X');
    expect(v.motivos[0]).toMatch(/does not ride X; rides no index/);
  });

  it('julgarLeituraPorPai: contained, scanning beyond, unproven', () => {
    const porPai: ResumoDoPlano = {
      ...base,
      indices: [],
      scansPorParticao: 1,
      resultados: 2,
      linhasDeIndice: null,
      linhasDeEntidade: 2,
    };
    expect(julgarLeituraPorPai(porPai).veredicto).toBe('contida');
    expect(julgarLeituraPorPai({ ...porPai, linhasDeEntidade: 3 }).veredicto).toBe('contida');
    expect(julgarLeituraPorPai({ ...porPai, linhasDeEntidade: 4 }).veredicto).toBe('varre-alem');
    expect(julgarLeituraPorPai({ ...porPai, linhasDeIndice: 40_000 }).veredicto).toBe('varre-alem');
    expect(julgarLeituraPorPai({ ...porPai, scansCheios: 1 }).veredicto).toBe('varre-alem');
    expect(julgarLeituraPorPai({ ...porPai, linhasDeEntidade: null }).veredicto).toBe(
      'nao-provada',
    );
    expect(julgarLeituraPorPai({ ...porPai, resultados: null }).veredicto).toBe('nao-provada');
  });
});

describe('timing and size', () => {
  it('percentil is nearest-rank', () => {
    expect(percentil([], 50)).toBeNull();
    expect(percentil([5], 95)).toBe(5);
    expect(percentil([4, 1, 3, 2], 50)).toBe(2);
    expect(percentil([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentil([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9);
    expect(() => percentil([1], 0)).toThrow(RangeError);
  });

  it('tempoDaCaminhada subtracts sizing CPU only from a sequential walk', () => {
    expect(tempoDaCaminhada(1000, 80, 1)).toBe(920);
    // Concurrent: sized after the timer, so nothing to subtract and wall time stands.
    expect(tempoDaCaminhada(240, 0, 8)).toBe(240);
    // Near-miss: overlapping CPU must never be subtracted (240 − 80 = 160 < the 200 ms read).
    expect(() => tempoDaCaminhada(240, 80, 8)).toThrow(RangeError);
  });

  it('resumirCaminhada extrapolates the whole collection at the measured rate', () => {
    const r = resumirCaminhada(
      { variante: 'v', docs: 30_000, paginas: 100, ms: 60_000, msPorPagina: [500, 700], bytes: 0 },
      171_976,
    );
    expect(r.docsPorSegundo).toBe(500);
    expect(r.estimativaMs).toBe(343_952);
    expect(
      resumirCaminhada({ variante: 'v', docs: 0, paginas: 0, ms: 0, msPorPagina: [], bytes: 0 }, 10)
        .estimativaMs,
    ).toBeNull();
  });

  it('sizes values by the storage-size rules', () => {
    expect(tamanhoAproximado('ab')).toBe(3);
    expect(tamanhoAproximado('ç')).toBe(3);
    expect(tamanhoAproximado(1.5)).toBe(8);
    expect(tamanhoAproximado(true)).toBe(1);
    expect(tamanhoAproximado(null)).toBe(1);
    expect(tamanhoAproximado(undefined)).toBe(0);
    expect(tamanhoAproximado({ a: 'x' })).toBe(2 + 2);
    expect(tamanhoAproximado([1, 'x'])).toBe(8 + 2);
    expect(tamanhoAproximado({ seconds: 1, nanoseconds: 0, toMillis: () => 1000 })).toBe(8);
    expect(tamanhoAproximado({ latitude: 1, longitude: 2 })).toBe(16);
    expect(tamanhoAproximado({ path: 'integracao/C1', firestore: {} })).toBe(14);
    expect(tamanhoAproximado(new Uint8Array(7))).toBe(7);
    const ciclo: Record<string, unknown> = { a: 1 };
    ciclo.self = ciclo;
    expect(tamanhoAproximado(ciclo)).toBe(2 + 8 + 5);
    expect(tamanhoDoDocumento('pedidos/abc', { a: true })).toBe(8 + 4 + 16 + 3 + 32);
  });
});
