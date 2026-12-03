import {
  ESTADO_FRETE,
  MODALIDADE_FRETE,
  TIPO_RESOLUCAO,
  checkoutFretePedidoSchema,
  freteDoPedidoSchema,
  incidenteSchema,
} from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';
import {
  FONTES,
  acumular,
  blocosPresentes,
  classificarBloco,
  extrairBloco,
  montarLinhaDoAchado,
  novoResumo,
  pedidoIdDoCaminho,
  transporteNoBloco,
} from './predicate';

/** A minimal block `freteDoPedidoSchema` accepts — `estado` is its only required key. */
const bloco = (extra: Record<string, unknown> = {}) => ({
  estado: ESTADO_FRETE.postado,
  ...extra,
});

describe('classificarBloco — the two buckets of #1165', () => {
  it('a map with NO modalidade key is bucket 1', () => {
    expect(classificarBloco(bloco()).classe).toBe('modalidade-ausente');
  });

  it.each([
    ['null', null],
    ["''", ''],
    ['the number 0', 0],
    ['the number 1', 1],
    ["'5' (outside the enum)", '5'],
    ["'CIF' (a label, not the code)", 'CIF'],
    ['a boolean', true],
    ['a map', { codigo: '0' }],
  ])('a stored %s is bucket 2, never bucket 1', (_rotulo, valor) => {
    expect(classificarBloco(bloco({ modalidade: valor })).classe).toBe('modalidade-invalida');
  });

  it.each(Object.values(MODALIDADE_FRETE))('the enum string %s is valid, value kept', (m) => {
    expect(classificarBloco(bloco({ modalidade: m }))).toEqual({
      classe: 'modalidade-valida',
      modalidade: m,
    });
  });

  it('null / undefined are no block; a non-map is its own class', () => {
    expect(classificarBloco(null).classe).toBe('sem-bloco');
    expect(classificarBloco(undefined).classe).toBe('sem-bloco');
    expect(classificarBloco('frete').classe).toBe('bloco-nao-mapa');
    expect(classificarBloco([bloco()]).classe).toBe('bloco-nao-mapa');
    expect(classificarBloco(0).classe).toBe('bloco-nao-mapa');
  });

  // Near-miss: a key that is PRESENT with `undefined` is not "absent". Firestore
  // never yields it, but the fold must not reach for `=== undefined`.
  it('near-miss: an own key holding undefined is not bucket 1', () => {
    expect(classificarBloco(bloco({ modalidade: undefined })).classe).toBe('modalidade-invalida');
  });

  // Near-miss: an inherited `modalidade` is not the block's own key.
  it('near-miss: a prototype-inherited modalidade does not count as present', () => {
    const herdado = Object.create({ modalidade: '0' }) as Record<string, unknown>;
    herdado.estado = ESTADO_FRETE.postado;
    expect(classificarBloco(herdado).classe).toBe('modalidade-ausente');
  });
});

describe('the buckets predict the REAL schema (one source of truth)', () => {
  // Each claim the issue makes about `freteDoPedidoSchema` is checked against
  // the schema itself — if a future schema change moves a value between buckets,
  // this audit's labels would lie, and this test says so first.
  it("bucket 1 parses, and reads '1' (FOB) — #1164's default", () => {
    const lido = freteDoPedidoSchema.safeParse(bloco());
    expect(lido.success).toBe(true);
    expect(lido.data?.modalidade).toBe(MODALIDADE_FRETE.fob);
  });

  it.each([null, '', 0, '5'])('bucket 2 (%j) FAILS the whole block parse', (valor) => {
    expect(freteDoPedidoSchema.safeParse(bloco({ modalidade: valor })).success).toBe(false);
  });

  it.each(Object.values(MODALIDADE_FRETE))('a valid %s parses to itself', (m) => {
    expect(freteDoPedidoSchema.safeParse(bloco({ modalidade: m })).data?.modalidade).toBe(m);
  });
});

describe('FONTES — the three embedded uses, by the schemas, not by the issue text', () => {
  it('walks pedidos, checkout (SINGULAR) and incidentes', () => {
    expect(FONTES.map((f) => [f.colecao, f.fonte])).toEqual([
      ['pedidos', 'freteInicial'],
      ['checkout', 'freteNoMomentoDoCheckout'],
      ['incidentes', 'resolucao.frete'],
    ]);
  });

  it('only freteInicial feeds the NF-e', () => {
    expect(FONTES.filter((f) => f.alimentaNota).map((f) => f.fonte)).toEqual(['freteInicial']);
  });

  it("the checkout block IS freteDoPedidoSchema (a bucket-2 value fails the checkout's parse)", () => {
    const checkout = (modalidade: unknown) => ({
      freteNoMomentoDoCheckout: bloco({ modalidade }),
      usuarioCheckoutFretePedidoOuterRef: 'documents/usuarios/u1',
    });
    expect(checkoutFretePedidoSchema.safeParse(checkout(MODALIDADE_FRETE.fob)).success).toBe(true);
    expect(checkoutFretePedidoSchema.safeParse(checkout(null)).success).toBe(false);
  });

  it("the incidente block lives at resolucao.frete — a top-level 'frete' is not it", () => {
    const incidente = (frete: unknown) => ({
      resolucao: { tipo: TIPO_RESOLUCAO.outro, frete },
    });
    // The schema reads the block THERE: a bucket-2 value at resolucao.frete
    // fails the incidente, a valid one passes…
    expect(
      incidenteSchema.safeParse(incidente(bloco({ modalidade: MODALIDADE_FRETE.fob }))).success,
    ).toBe(true);
    expect(incidenteSchema.safeParse(incidente(bloco({ modalidade: null }))).success).toBe(false);
    // …and there is no top-level `frete` field to walk instead.
    expect(Object.keys(incidenteSchema.shape)).not.toContain('frete');
  });
});

describe('extrairBloco', () => {
  it('reads the top-level field for pedidos and checkout', () => {
    expect(extrairBloco('freteInicial', { freteInicial: { a: 1 } })).toEqual({ a: 1 });
    expect(extrairBloco('freteNoMomentoDoCheckout', { freteNoMomentoDoCheckout: 1 })).toBe(1);
  });

  it('reads resolucao.frete, and nothing when resolucao is not a map', () => {
    expect(extrairBloco('resolucao.frete', { resolucao: { frete: { b: 2 } } })).toEqual({ b: 2 });
    expect(extrairBloco('resolucao.frete', { resolucao: null })).toBeUndefined();
    expect(extrairBloco('resolucao.frete', {})).toBeUndefined();
    // Near-miss: a top-level `frete` on an incidente is not the block.
    expect(extrairBloco('resolucao.frete', { frete: bloco() })).toBeUndefined();
  });
});

describe('pedidoIdDoCaminho', () => {
  it('accepts exactly the walked shapes', () => {
    expect(pedidoIdDoCaminho('pedidos', 'pedidos/P1')).toBe('P1');
    expect(pedidoIdDoCaminho('checkout', 'pedidos/P1/checkout/C1')).toBe('P1');
    expect(pedidoIdDoCaminho('incidentes', 'pedidos/P1/incidentes/I1')).toBe('P1');
  });

  it('refuses a same-named group under another parent, or a deeper path', () => {
    expect(pedidoIdDoCaminho('checkout', 'outra/X/checkout/C1')).toBeNull();
    expect(pedidoIdDoCaminho('checkout', 'pedidos/P1/incidentes/I1')).toBeNull();
    expect(pedidoIdDoCaminho('incidentes', 'pedidos/P1/x/Y/incidentes/I1')).toBeNull();
    expect(pedidoIdDoCaminho('pedidos', 'pedidos/P1/checkout/C1')).toBeNull();
  });
});

describe('montarLinhaDoAchado — the row tells null from absent', () => {
  it('bucket 1: absent key', () => {
    expect(montarLinhaDoAchado('freteInicial', 'modalidade-ausente', 'P1', bloco())).toEqual({
      fonte: 'freteInicial',
      classe: 'modalidade-ausente',
      pedidoId: 'P1',
      valorArmazenado: null,
      tipoDoValor: 'ausente',
      estado: ESTADO_FRETE.postado,
      transporteNoBloco: [],
    });
  });

  it('bucket 2: a stored null and a stored 0 read differently', () => {
    const nulo = montarLinhaDoAchado(
      'freteInicial',
      'modalidade-invalida',
      'P1',
      bloco({ modalidade: null }),
    );
    const zero = montarLinhaDoAchado(
      'freteInicial',
      'modalidade-invalida',
      'P1',
      bloco({ modalidade: 0 }),
    );
    expect([nulo.valorArmazenado, nulo.tipoDoValor]).toEqual([null, 'null']);
    expect([zero.valorArmazenado, zero.tipoDoValor]).toEqual([0, 'number']);
  });

  it('a non-map block reports its own type', () => {
    const linha = montarLinhaDoAchado('freteInicial', 'bloco-nao-mapa', 'P1', 'texto');
    expect([linha.tipoDoValor, linha.estado]).toEqual(['string', null]);
  });

  it('lists the transport sub-blocks the nota would drop', () => {
    const b = bloco({
      modalidade: null,
      transportadora: { nome: 'X' },
      veiculo: null,
      volumes: [],
      reboques: [{ placa: 'A' }],
      codRastreio: 'BR123',
    });
    expect(transporteNoBloco(b)).toEqual(['transportadora', 'reboques', 'codRastreio']);
  });
});

describe('acumular / blocosPresentes', () => {
  it('counts each class once, valid ones by value', () => {
    const r = novoResumo();
    for (const b of [
      null,
      bloco(),
      bloco({ modalidade: null }),
      bloco({ modalidade: MODALIDADE_FRETE.cif }),
      bloco({ modalidade: MODALIDADE_FRETE.fob }),
      bloco({ modalidade: MODALIDADE_FRETE.fob }),
      'x',
    ]) {
      acumular(r, classificarBloco(b));
    }
    expect(r).toMatchObject({
      semBloco: 1,
      blocoNaoMapa: 1,
      modalidadeAusente: 1,
      modalidadeInvalida: 1,
      porModalidade: { '0': 1, '1': 2 },
    });
    expect(blocosPresentes(r)).toBe(6);
  });
});
