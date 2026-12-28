/**
 * The step decision of a listing job (master plan step 11): pure, every row with its neighbour.
 * Every value is invented.
 */
import { describe, expect, it } from 'vitest';
import {
  ACAO_ANUNCIO_LI,
  type AcaoAnuncioLi,
  type AnuncioLojaIntegrada,
  ETAPA_ANUNCIO_LI,
  type EtapaAnuncioLi,
  anuncioLojaIntegradaSchema,
} from '@delfrance/schemas';

import {
  type CrencasAnuncioLi,
  ETAPAS_FOTOS_LI,
  type PassoTerminadoLi,
  crencasDoAnuncioLi,
  decidirPassoLi,
  pularNoMembroLi,
} from './decidirPasso';

const E = ETAPA_ANUNCIO_LI;
const RAIZ = 'prod-pai';
type Membro = AnuncioLojaIntegrada['membros'][number];

function doc(acao: AcaoAnuncioLi, over: Partial<AnuncioLojaIntegrada> = {}): AnuncioLojaIntegrada {
  return {
    ...anuncioLojaIntegradaSchema.parse({
      contaId: 'conta-1',
      produtoId: RAIZ,
      acao,
      estado: 'executando',
    }),
    ...over,
  };
}

const membro = (produtoId: string, idLi: number | null, over: Partial<Membro> = {}): Membro => ({
  produtoId,
  idLi,
  feito: false,
  pular: [],
  ...over,
});

const nada: CrencasAnuncioLi = { raizOculta: false, ocultosCridos: new Set() };
const fim = (etapa: EtapaAnuncioLi, produtoId = RAIZ): PassoTerminadoLi => ({
  etapa,
  produtoId,
  estagioTerminado: true,
});
const meio = (etapa: EtapaAnuncioLi, produtoId = RAIZ): PassoTerminadoLi => ({
  etapa,
  produtoId,
  estagioTerminado: false,
});
const nome = (r: ReturnType<typeof decidirPassoLi>) =>
  r.kind === 'fim' ? 'fim' : `${r.passo.produtoId}/${r.passo.etapa}`;

/** Every step of a run, each reported finished; members marked done as the decider says. */
function percorrer(d: AnuncioLojaIntegrada, crencas: CrencasAnuncioLi): string[] {
  let atual = d;
  const passos: string[] = [];
  let r = decidirPassoLi(atual, null, crencas);
  for (let i = 0; i < 60 && r.kind === 'passo'; i++) {
    passos.push(nome(r));
    const feitos = new Set(r.concluidos);
    atual = {
      ...atual,
      membros: atual.membros.map((m) => (feitos.has(m.produtoId) ? { ...m, feito: true } : m)),
    };
    r = decidirPassoLi(atual, fim(r.passo.etapa, r.passo.produtoId), crencas);
    const depois = new Set(r.concluidos);
    atual = {
      ...atual,
      membros: atual.membros.map((m) => (depois.has(m.produtoId) ? { ...m, feito: true } : m)),
    };
  }
  return passos;
}

describe('Pausar', () => {
  it('names `pausar` first, again while its stage is open, then ends', () => {
    expect(nome(decidirPassoLi(doc(ACAO_ANUNCIO_LI.pausar), null, nada))).toBe(`${RAIZ}/pausar`);
    expect(nome(decidirPassoLi(doc(ACAO_ANUNCIO_LI.pausar), meio(E.pausar), nada))).toBe(
      `${RAIZ}/pausar`,
    );
    expect(nome(decidirPassoLi(doc(ACAO_ANUNCIO_LI.pausar), fim(E.pausar), nada))).toBe('fim');
  });

  it('⚠️ an etapa outside its column is a programming error', () => {
    expect(() => decidirPassoLi(doc(ACAO_ANUNCIO_LI.pausar), fim(E.gate), nada)).toThrow(TypeError);
    expect(() => decidirPassoLi(doc(ACAO_ANUNCIO_LI.reativar), fim(E.pausar), nada)).toThrow(
      TypeError,
    );
    expect(() => decidirPassoLi(doc(ACAO_ANUNCIO_LI.enviar), fim(E.pausar), nada)).toThrow(
      TypeError,
    );
  });
});

describe('Reativar: the gate rows', () => {
  const gate = (ids: number[], aConferir: number[]) => ({ ids, aConferir, voltas: 0 });

  it.each([
    ['no gate yet', 'gate', null],
    ['a gate with no ids', 'gate', gate([], [])],
    ['ids still to check', 'conferir-filho', gate([1, 2], [2])],
    ['ids all checked', 'mostrar-pai', gate([1, 2], [])],
  ] as const)('first step, %s ⇒ %s', (_caso, etapa, g) => {
    expect(nome(decidirPassoLi(doc(ACAO_ANUNCIO_LI.reativar, { gate: g }), null, nada))).toBe(
      `${RAIZ}/${etapa}`,
    );
  });

  it('after `gate` and `conferir-filho`: a child left ⇒ check it, none ⇒ show the parent', () => {
    const comFilho = doc(ACAO_ANUNCIO_LI.reativar, { gate: gate([1], [1]) });
    const semFilho = doc(ACAO_ANUNCIO_LI.reativar, { gate: gate([1], []) });
    for (const etapa of [E.gate, E.conferirFilho]) {
      expect(nome(decidirPassoLi(comFilho, fim(etapa), nada))).toBe(`${RAIZ}/conferir-filho`);
      expect(nome(decidirPassoLi(semFilho, fim(etapa), nada))).toBe(`${RAIZ}/mostrar-pai`);
      expect(nome(decidirPassoLi(semFilho, meio(etapa), nada))).toBe(`${RAIZ}/${etapa}`);
    }
  });

  it('`mostrar-pai`: done ⇒ end; sent back (no ids) ⇒ gate; open ⇒ again', () => {
    const comIds = doc(ACAO_ANUNCIO_LI.reativar, { gate: gate([1], []) });
    expect(nome(decidirPassoLi(comIds, fim(E.mostrarPai), nada))).toBe('fim');
    expect(nome(decidirPassoLi(comIds, meio(E.mostrarPai), nada))).toBe(`${RAIZ}/mostrar-pai`);
    const devolvido = doc(ACAO_ANUNCIO_LI.reativar, { gate: gate([], []) });
    expect(nome(decidirPassoLi(devolvido, fim(E.mostrarPai), nada))).toBe(`${RAIZ}/gate`);
  });
});

describe('Enviar: the order contract', () => {
  const ocultos = (ids: string[]): CrencasAnuncioLi => ({
    raizOculta: false,
    ocultosCridos: new Set(ids),
  });

  it('a linked parent with one child of each class, in member order', () => {
    const d = doc(ACAO_ANUNCIO_LI.enviar, {
      membros: [
        membro(RAIZ, 500),
        membro('f-vinc', 501),
        membro('f-oculto', 502),
        membro('f-novo', null),
      ],
    });
    expect(percorrer(d, ocultos(['f-oculto']))).toEqual([
      `${RAIZ}/conferir-cadastro`,
      `${RAIZ}/corpo`,
      'f-vinc/corpo',
      'f-oculto/corpo',
      'f-oculto/preco',
      'f-oculto/estoque',
      'f-oculto/mostrar',
      'f-novo/criar',
      'f-novo/preco',
      'f-novo/estoque',
      'f-novo/mostrar',
      `${RAIZ}/foto`,
      `${RAIZ}/conferir-fotos`,
      `${RAIZ}/apagar-foto`,
    ]);
  });

  it('a new parent is created; with no children the photos follow', () => {
    expect(percorrer(doc(ACAO_ANUNCIO_LI.enviar, { membros: [membro(RAIZ, null)] }), nada)).toEqual(
      [
        `${RAIZ}/conferir-cadastro`,
        `${RAIZ}/criar`,
        `${RAIZ}/foto`,
        `${RAIZ}/conferir-fotos`,
        `${RAIZ}/apagar-foto`,
      ],
    );
  });

  it('three children of one class keep their stored order; `pular` and `feito` skip', () => {
    const d = doc(ACAO_ANUNCIO_LI.enviar, {
      membros: [
        membro(RAIZ, 500, { feito: true }),
        membro('prod-filho-1', null, { pular: [E.preco, E.estoque] }),
        membro('prod-filho-2', null, { feito: true }),
        membro('prod-filho-3', null),
      ],
    });
    expect(percorrer(d, nada).slice(0, 7)).toEqual([
      `${RAIZ}/conferir-cadastro`,
      'prod-filho-1/criar',
      'prod-filho-1/mostrar',
      'prod-filho-3/criar',
      'prod-filho-3/preco',
      'prod-filho-3/estoque',
      'prod-filho-3/mostrar',
    ]);
  });

  it('a hidden member with `pular: [estoque]` ⇒ `corpo`, `preco`, `mostrar`', () => {
    const d = doc(ACAO_ANUNCIO_LI.enviar, {
      membros: [membro(RAIZ, 500), membro('f-oculto', 502, { pular: [E.estoque] })],
    });
    expect(percorrer(d, ocultos(['f-oculto'])).slice(2, 5)).toEqual([
      'f-oculto/corpo',
      'f-oculto/preco',
      'f-oculto/mostrar',
    ]);
  });

  it('`mostrar-pai` sent back by a changed list goes through the gate rows; every other open step runs again', () => {
    const d = (ids: number[], mostrar = true) =>
      doc(ACAO_ANUNCIO_LI.enviar, {
        membros: [membro(RAIZ, 500, { feito: true })],
        opcoes: { mostrar, baixarPreco: false },
        gate: { ids, aConferir: [], voltas: 1 },
      });
    const oculta: CrencasAnuncioLi = { raizOculta: true, ocultosCridos: new Set() };
    expect(nome(decidirPassoLi(d([]), meio(E.mostrarPai), oculta))).toBe(`${RAIZ}/gate`);
    expect(nome(decidirPassoLi(d([1]), meio(E.mostrarPai), oculta))).toBe(`${RAIZ}/mostrar-pai`);
    expect(nome(decidirPassoLi(d([]), meio(E.gate), oculta))).toBe(`${RAIZ}/gate`);
    expect(nome(decidirPassoLi(d([]), meio(E.corpo), oculta))).toBe(`${RAIZ}/corpo`);
    expect(nome(decidirPassoLi(d([], false), meio(E.mostrarPai), oculta))).toBe('fim');
  });

  it('a `criar` whose stage is open is named again, never passed over', () => {
    const d = doc(ACAO_ANUNCIO_LI.enviar, {
      membros: [
        membro(RAIZ, 500, { feito: true }),
        membro('prod-filho-1', null),
        membro('prod-filho-2', null),
      ],
    });
    expect(nome(decidirPassoLi(d, meio(E.criar, 'prod-filho-1'), nada))).toBe('prod-filho-1/criar');
    // NEAR-MISS: finished, it moves on within the same member.
    expect(nome(decidirPassoLi(d, fim(E.criar, 'prod-filho-1'), nada))).toBe('prod-filho-1/preco');
  });

  it('a member not done is never passed over, whatever step reported', () => {
    const d = doc(ACAO_ANUNCIO_LI.enviar, {
      membros: [membro(RAIZ, 500, { feito: true }), membro('prod-filho-1', 501)],
    });
    expect(nome(decidirPassoLi(d, fim(E.foto), nada))).toBe('prod-filho-1/corpo');
  });

  it('the decider names the members it finished, for the caller to mark', () => {
    const d = doc(ACAO_ANUNCIO_LI.enviar, {
      membros: [membro(RAIZ, 500), membro('prod-filho-1', 501)],
    });
    const r = decidirPassoLi(d, fim(E.corpo, RAIZ), nada);
    expect(r.concluidos).toEqual([RAIZ]);
    expect(nome(r)).toBe('prod-filho-1/corpo');
  });

  it('⚠️ a step on a produto that is not a member is a programming error', () => {
    const d = doc(ACAO_ANUNCIO_LI.enviar, { membros: [membro(RAIZ, 500)] });
    expect(() => decidirPassoLi(d, fim(E.corpo, 'prod-outro'), nada)).toThrow(TypeError);
  });
});

describe('Enviar: the photo steps the root skips', () => {
  const comFotos = (raiz: EtapaAnuncioLi[], filho: EtapaAnuncioLi[] = []) =>
    doc(ACAO_ANUNCIO_LI.enviar, {
      membros: [membro(RAIZ, 500, { pular: raiz }), membro('f-vinc', 501, { pular: filho })],
    });
  const antes = [`${RAIZ}/conferir-cadastro`, `${RAIZ}/corpo`, 'f-vinc/corpo'];

  it.each<[EtapaAnuncioLi[], string[]]>([
    [[], ['foto', 'conferir-fotos', 'apagar-foto']],
    [[E.foto], ['conferir-fotos', 'apagar-foto']],
    [[E.conferirFotos], ['foto', 'apagar-foto']],
    [[E.apagarFoto], ['foto', 'conferir-fotos']],
    [[E.foto, E.conferirFotos], ['apagar-foto']],
    [[E.foto, E.apagarFoto], ['conferir-fotos']],
    [[E.conferirFotos, E.apagarFoto], ['foto']],
    [[E.foto, E.conferirFotos, E.apagarFoto], []],
  ])('skipping %j ⇒ %j after the members', (pular, fotos) => {
    expect(percorrer(comFotos(pular), nada)).toEqual([
      ...antes,
      ...fotos.map((f) => `${RAIZ}/${f}`),
    ]);
  });

  it('every photo step skipped and "Mostrar" marked on a hidden root ⇒ the gate follows the members', () => {
    const { membros, ...resto } = comFotos([...ETAPAS_FOTOS_LI]);
    const d = {
      ...resto,
      membros: membros.map((m) => ({ ...m, feito: m.produtoId === RAIZ })),
      opcoes: { mostrar: true, baixarPreco: false },
    };
    const oculta = { raizOculta: true, ocultosCridos: new Set<string>() };
    expect(nome(decidirPassoLi(d, fim(E.corpo, 'f-vinc'), oculta))).toBe(`${RAIZ}/gate`);
    expect(nome(decidirPassoLi(d, fim(E.corpo, 'f-vinc'), nada))).toBe('fim');
  });

  it('⚠️ NEAR-MISS: a variation’s `pular` never skips the root’s photos', () => {
    expect(percorrer(comFotos([], [...ETAPAS_FOTOS_LI]), nada)).toEqual([
      ...antes,
      `${RAIZ}/foto`,
      `${RAIZ}/conferir-fotos`,
      `${RAIZ}/apagar-foto`,
    ]);
  });

  it('an open photo step is named again even when the root skips the later ones', () => {
    const d = comFotos([E.conferirFotos, E.apagarFoto]);
    expect(nome(decidirPassoLi(d, meio(E.foto), nada))).toBe(`${RAIZ}/foto`);
  });
});

describe('an Enviar after a Pausar never shows the parent unless its own click marked "Mostrar"', () => {
  const casos = [false, true].flatMap((pausado) =>
    [false, true].flatMap((mostrar) =>
      [false, true].map((raizOculta) => ({ pausado, mostrar, raizOculta })),
    ),
  );

  it.each(casos)('pausado $pausado, mostrar $mostrar, believed hidden $raizOculta', (c) => {
    const d = doc(ACAO_ANUNCIO_LI.enviar, {
      pausado: c.pausado,
      opcoes: { mostrar: c.mostrar, baixarPreco: false },
      gate: { ids: [1], aConferir: [], voltas: 0 },
      membros: [membro(RAIZ, 500)],
    });
    const passos = percorrer(d, { raizOculta: c.raizOculta, ocultosCridos: new Set() });
    const mostra = passos.some((p) => p.endsWith('/mostrar-pai') || p.endsWith('/gate'));
    expect(mostra).toBe(c.mostrar && c.raizOculta);
  });

  const crida: CrencasAnuncioLi = { raizOculta: true, ocultosCridos: new Set() };
  const comMostrar = (mostrar: boolean) =>
    doc(ACAO_ANUNCIO_LI.enviar, {
      gate: { ids: [1], aConferir: [], voltas: 0 },
      opcoes: { mostrar, baixarPreco: false },
    });

  it.each([
    ['the root no longer believed hidden', 'fim', true, nada],
    ['Mostrar no longer asked', 'fim', false, crida],
    ['NEAR-MISS: both still hold', `${RAIZ}/mostrar-pai`, true, crida],
  ] as const)('after a gate step, %s ⇒ %s', (_caso, esperado, mostrar, crencas) => {
    for (const etapa of [E.gate, E.conferirFilho]) {
      expect(nome(decidirPassoLi(comMostrar(mostrar), fim(etapa), crencas))).toBe(esperado);
    }
  });
});

describe('crencasDoAnuncioLi: an `ocultos` entry counts only while it names the linked id', () => {
  const link = (id: unknown) => ({ contaLojaIntegrada: 'documents/integracao/conta-1', id });
  const d = (ocultos: Record<string, number>, membros: Membro[] = [membro(RAIZ, 500)]) =>
    doc(ACAO_ANUNCIO_LI.enviar, { ocultos, membros });

  it('EQUAL: this conta’s link naming the stored id ⇒ the root is believed hidden', () => {
    expect(crencasDoAnuncioLi('conta-1', d({ [RAIZ]: 500 }), [link(500)]).raizOculta).toBe(true);
  });

  it.each([
    ['the link names another id', [link(501)]],
    ['two ids', [link(500), link(501)]],
    ['an unreadable id', [link('quinhentos')]],
    ['no link at all', []],
  ])('⚠️ NEAR-MISS: %s ⇒ not believed, whatever `ocultos` holds', (_caso, links) => {
    expect(crencasDoAnuncioLi('conta-1', d({ [RAIZ]: 500 }), links).raizOculta).toBe(false);
  });

  it('a child is believed only when its member’s id is the stored one', () => {
    const membros = [
      membro(RAIZ, 500),
      membro('prod-filho-1', 501),
      membro('prod-filho-2', 502),
      membro('prod-filho-3', null),
    ];
    const c = crencasDoAnuncioLi(
      'conta-1',
      d({ 'prod-filho-1': 501, 'prod-filho-2': 999, 'prod-filho-3': 503 }, membros),
      [],
    );
    expect([...c.ocultosCridos]).toEqual(['prod-filho-1']);
  });
});

describe('purity', () => {
  it('no input is mutated', () => {
    const congelar = <T>(v: T): T => {
      if (typeof v === 'object' && v !== null) {
        for (const x of Object.values(v)) congelar(x);
        Object.freeze(v);
      }
      return v;
    };
    const d = congelar(
      doc(ACAO_ANUNCIO_LI.enviar, {
        membros: [membro(RAIZ, 500), membro('prod-filho-1', null)],
        opcoes: { mostrar: true, baixarPreco: false },
        gate: { ids: [1], aConferir: [1], voltas: 0 },
      }),
    );
    const crencas = { raizOculta: true, ocultosCridos: new Set<string>() };
    expect(() => percorrer(d, crencas)).not.toThrow();
    expect(() => decidirPassoLi(d, congelar(fim(E.conferirFilho)), crencas)).not.toThrow();
  });
});

describe('pularNoMembroLi', () => {
  const membros = [
    membro(RAIZ, 500),
    membro('f-1', 501, { pular: [E.mostrar] }),
    membro('f-2', 502),
  ];

  it('adds to that member, in the order the steps run, each once; every other member is the same object', () => {
    const r = pularNoMembroLi(membros, 'f-1', [E.estoque, E.preco, E.estoque]);
    expect(r.map((m) => m.pular)).toEqual([[], [E.preco, E.estoque, E.mostrar], []]);
    expect(r[0]).toBe(membros[0]);
    expect(r[2]).toBe(membros[2]);
    expect(membros[1]?.pular).toEqual([E.mostrar]);
    expect(pularNoMembroLi(r, 'f-1', [E.estoque])[1]?.pular).toEqual([
      E.preco,
      E.estoque,
      E.mostrar,
    ]);
  });

  it('the photo steps go after the member’s own, in their order', () => {
    const r = pularNoMembroLi(membros, RAIZ, [E.apagarFoto, E.foto]);
    expect(r[0]?.pular).toEqual([E.foto, E.apagarFoto]);
    expect(pularNoMembroLi(r, RAIZ, [E.conferirFotos, E.preco])[0]?.pular).toEqual([
      E.preco,
      E.foto,
      E.conferirFotos,
      E.apagarFoto,
    ]);
  });

  it('a produto no member names ⇒ `TypeError`', () => {
    expect(() => pularNoMembroLi(membros, 'f-9', [E.preco])).toThrow(TypeError);
  });
});
