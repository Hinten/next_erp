import { describe, expect, it } from 'vitest';
import {
  CAMPO,
  Censo,
  CENSO_FIELDS,
  classificarFakePath,
  decidirEntrada,
  FORMA_ENTRADA,
  FORMA_FAKE_PATH,
  isNotFound,
  logRowsInInputOrder,
  MOTIVO_DOC,
  MOTIVO_ENTRADA,
  PLAN_FIELDS,
  planejarGrupos,
  WRITE_VERDICT,
  type WriteVerdict,
} from './transform';

describe('decidirEntrada', () => {
  it('rewrites every spelling of a ROOT group path to its id', () => {
    const casos: Array<[string, string]> = [
      ['grupoDeVariacoes/SIZE', FORMA_ENTRADA.nua],
      ['documents/grupoDeVariacoes/SIZE', FORMA_ENTRADA.canonica],
      ['/grupoDeVariacoes/SIZE', FORMA_ENTRADA.barraInicial],
      ['/documents/grupoDeVariacoes/SIZE', FORMA_ENTRADA.barraInicial],
      ['grupoDeVariacoes//SIZE', FORMA_ENTRADA.irregular],
      ['grupoDeVariacoes/SIZE/', FORMA_ENTRADA.irregular],
    ];
    for (const [raw, forma] of casos) {
      expect(decidirEntrada(raw), raw).toEqual({ acao: 'reescrever', forma, id: 'SIZE' });
    }
  });

  it('leaves a bare id byte-identical — whitespace and case included', () => {
    for (const raw of ['SIZE', 'size', ' SIZE ', 'Gx9kQ2mN0pLr4sTv8wYz']) {
      expect(decidirEntrada(raw)).toEqual({ acao: 'manter', forma: FORMA_ENTRADA.id, id: raw });
    }
  });

  it('keeps the id as stored: no case or space fold on a path either', () => {
    // Near-miss: `Size` and `SIZE` are two different group docs.
    expect(decidirEntrada('grupoDeVariacoes/Size')).toMatchObject({ id: 'Size' });
    expect(decidirEntrada('grupoDeVariacoes/ SIZE')).toMatchObject({ id: ' SIZE' });
  });

  it('skips what names no group id, with its reason', () => {
    const casos: Array<[unknown, string]> = [
      [null, MOTIVO_ENTRADA.naoTexto],
      [42, MOTIVO_ENTRADA.naoTexto],
      [{ id: 'SIZE' }, MOTIVO_ENTRADA.naoTexto],
      ['', MOTIVO_ENTRADA.semId],
      ['/', MOTIVO_ENTRADA.semId],
      ['grupoDeVariacoes/', MOTIVO_ENTRADA.semId],
      ['documents/SIZE', MOTIVO_ENTRADA.semId],
      ['grupoDeVariacoes/null', MOTIVO_ENTRADA.semId],
      ['/grupoDeVariacoes/undefined', MOTIVO_ENTRADA.semId],
      ['grupoDeVariacoes/g/variacoes', MOTIVO_ENTRADA.semId],
      ['grupoDeVariacoes/g/variacoes/v', MOTIVO_ENTRADA.outraColecao],
      ['produtos/SIZE', MOTIVO_ENTRADA.outraColecao],
      ['documents/categorias/SIZE', MOTIVO_ENTRADA.outraColecao],
      [' grupoDeVariacoes/SIZE', MOTIVO_ENTRADA.outraColecao],
      ['produtos/p1/grupoDeVariacoes/SIZE', MOTIVO_ENTRADA.subcolecao],
    ];
    for (const [raw, motivo] of casos) {
      expect(decidirEntrada(raw), JSON.stringify(raw)).toEqual({
        acao: 'pular',
        forma: motivo,
        motivo,
      });
    }
  });
});

describe('planejarGrupos', () => {
  it('rewrites the paths, keeps the ids, preserves order and length', () => {
    const plano = planejarGrupos({
      [CAMPO]: ['grupoDeVariacoes/SIZE', 'COR', '/documents/grupoDeVariacoes/TAM'],
    });
    expect(plano).toMatchObject({
      acao: 'reescrever',
      motivo: null,
      para: ['SIZE', 'COR', 'TAM'],
      formas: [FORMA_ENTRADA.nua, FORMA_ENTRADA.id, FORMA_ENTRADA.barraInicial],
      pulas: [],
      removidas: [],
    });
  });

  it('keeps an unresolvable entry IN PLACE and reports it — nothing dropped', () => {
    const de = ['grupoDeVariacoes/SIZE', 'produtos/p1', null, '/grupoDeVariacoes/COR'];
    const plano = planejarGrupos({ [CAMPO]: de });
    expect(plano.acao).toBe('reescrever');
    expect(plano.para).toEqual(['SIZE', 'produtos/p1', null, 'COR']);
    expect(plano.pulas).toEqual([
      { indice: 1, valor: 'produtos/p1', motivo: MOTIVO_ENTRADA.outraColecao },
      { indice: 2, valor: null, motivo: MOTIVO_ENTRADA.naoTexto },
    ]);
    expect(plano.de).toBe(de);
  });

  it('removes a repeat the rewrite creates — first occurrence keeps its place, the repeat is reported', () => {
    const plano = planejarGrupos({
      [CAMPO]: [
        'COR',
        'grupoDeVariacoes/SIZE',
        '/grupoDeVariacoes/SIZE',
        'documents/grupoDeVariacoes/COR',
      ],
    });
    expect(plano.acao).toBe('reescrever');
    expect(plano.para).toEqual(['COR', 'SIZE']);
    expect(plano.removidas).toEqual([
      { indice: 2, valor: '/grupoDeVariacoes/SIZE', id: 'SIZE' },
      { indice: 3, valor: 'documents/grupoDeVariacoes/COR', id: 'COR' },
    ]);
  });

  it('a repeated bare id alone is enough to write (the shape the editor saves)', () => {
    expect(planejarGrupos({ [CAMPO]: ['SIZE', 'SIZE'] })).toMatchObject({
      acao: 'reescrever',
      para: ['SIZE'],
      removidas: [{ indice: 1, valor: 'SIZE', id: 'SIZE' }],
    });
  });

  it('NEAR-MISS: ids differing in case or space are different groups and all stay', () => {
    const plano = planejarGrupos({ [CAMPO]: ['grupoDeVariacoes/SIZE', 'Size', ' SIZE'] });
    expect(plano.para).toEqual(['SIZE', 'Size', ' SIZE']);
    expect(plano.removidas).toEqual([]);
  });

  it('never removes an entry left as stored, even a repeated one', () => {
    const plano = planejarGrupos({
      [CAMPO]: ['grupoDeVariacoes/SIZE', 'produtos/p1', 'produtos/p1', null, null],
    });
    expect(plano.para).toEqual(['SIZE', 'produtos/p1', 'produtos/p1', null, null]);
    expect(plano.removidas).toEqual([]);
  });

  it('plans no write when nothing is a path — and still reports the skipped entries', () => {
    expect(planejarGrupos({ [CAMPO]: ['SIZE', 'COR'] })).toMatchObject({
      acao: 'pular',
      motivo: MOTIVO_DOC.semCaminho,
      para: null,
      pulas: [],
    });
    expect(planejarGrupos({ [CAMPO]: ['SIZE', 'produtos/p1'] })).toMatchObject({
      acao: 'pular',
      motivo: MOTIVO_DOC.semCaminho,
      pulas: [{ indice: 1, valor: 'produtos/p1', motivo: MOTIVO_ENTRADA.outraColecao }],
    });
    expect(planejarGrupos({ [CAMPO]: [] })).toMatchObject({ motivo: MOTIVO_DOC.semCaminho });
  });

  it('tells an ABSENT key from a stored null from a non-array', () => {
    expect(planejarGrupos({ nome: 'x' }).motivo).toBe(MOTIVO_DOC.ausente);
    expect(planejarGrupos({ [CAMPO]: null }).motivo).toBe(MOTIVO_DOC.nulo);
    expect(planejarGrupos({ [CAMPO]: 'grupoDeVariacoes/SIZE' }).motivo).toBe(MOTIVO_DOC.naoLista);
    expect(planejarGrupos({ [CAMPO]: { a: 'SIZE' } }).motivo).toBe(MOTIVO_DOC.naoLista);
  });

  it('is IDEMPOTENT — a second plan over the written array changes nothing', () => {
    const primeiro = planejarGrupos({
      [CAMPO]: ['grupoDeVariacoes/SIZE', 'produtos/p1', '/grupoDeVariacoes/COR', 'COR'],
    });
    expect(primeiro.acao).toBe('reescrever');
    expect(primeiro.removidas).toHaveLength(1);
    const segundo = planejarGrupos({ [CAMPO]: primeiro.para });
    expect(segundo.acao).toBe('pular');
    expect(segundo.motivo).toBe(MOTIVO_DOC.semCaminho);
  });

  it('reads ONLY PLAN_FIELDS (the walk projection)', () => {
    const lidos = new Set<string | symbol>();
    const alvo: Record<string, unknown> = {
      [CAMPO]: ['grupoDeVariacoes/SIZE'],
      variacoesUid: ['x'],
      nome: 'n',
    };
    const espiao = new Proxy(alvo, {
      get: (t, k) => {
        lidos.add(k);
        return Reflect.get(t, k);
      },
      has: (t, k) => {
        lidos.add(k);
        return Reflect.has(t, k);
      },
    });
    planejarGrupos(espiao);
    expect([...lidos].filter((k) => typeof k === 'string')).toEqual([...PLAN_FIELDS]);
  });
});

describe('classificarFakePath', () => {
  it('names each spelling a reader meets', () => {
    const casos: Array<[unknown, string]> = [
      ['documents/grupoDeVariacoes/g/variacoes/v', FORMA_FAKE_PATH.canonica],
      ['grupoDeVariacoes/g/variacoes/v', FORMA_FAKE_PATH.semDocuments],
      ['/grupoDeVariacoes/g/variacoes/v', FORMA_FAKE_PATH.barraInicial],
      ['/documents/grupoDeVariacoes/g/variacoes/v', FORMA_FAKE_PATH.barraInicial],
      ['documents/outra/g/variacoes/v', FORMA_FAKE_PATH.outraResolvivel],
      ['g/x/v', FORMA_FAKE_PATH.outraResolvivel],
      ['v', FORMA_FAKE_PATH.irresolvivel],
      ['g/v', FORMA_FAKE_PATH.irresolvivel],
      ['', FORMA_FAKE_PATH.vazia],
      [7, FORMA_FAKE_PATH.naoTexto],
      [null, FORMA_FAKE_PATH.naoTexto],
    ];
    for (const [raw, forma] of casos) {
      expect(classificarFakePath(raw), JSON.stringify(raw)).toBe(forma);
    }
  });
});

describe('Censo', () => {
  it('counts the three fields and returns every non-canonical sibling value', () => {
    const c = new Censo();
    const achados = c.somar({
      [CAMPO]: ['grupoDeVariacoes/SIZE', '/grupoDeVariacoes/SIZE', 'COR'],
      variacoesUid: [
        'documents/grupoDeVariacoes/SIZE/variacoes/P',
        'grupoDeVariacoes/SIZE/variacoes/M',
        'G',
      ],
      fotos: [
        { variantePath: 'documents/grupoDeVariacoes/COR/variacoes/azul' },
        { variantePath: '/grupoDeVariacoes/COR/variacoes/azul' },
        { variantePath: null },
        { arquivoOuterRef: 'documents/arquivos/a' },
        'not-a-map',
      ],
    });
    c.somar({ nome: 'sem nada' });

    expect(c.docs).toBe(2);
    expect(Object.fromEntries(c.grupos)).toEqual({ nua: 1, 'barra-inicial': 1, id: 1 });
    expect(Object.fromEntries(c.gruposDocs)).toEqual({ reescrever: 1, 'pular:ausente': 1 });
    expect(c.gruposComDuplicata).toBe(1);
    expect(Object.fromEntries(c.variacoesUid)).toEqual({
      canonica: 1,
      'sem-documents': 1,
      irresolvivel: 1,
    });
    expect(Object.fromEntries(c.variantePath)).toEqual({ canonica: 1, 'barra-inicial': 1 });
    expect(c.fotosSemVariante).toBe(3);
    expect(c.variacoesComRepeticao).toBe(0);
    expect(achados).toEqual([
      {
        campo: 'variacoesUid[1]',
        valor: 'grupoDeVariacoes/SIZE/variacoes/M',
        forma: 'sem-documents',
      },
      { campo: 'variacoesUid[2]', valor: 'G', forma: 'irresolvivel' },
      {
        campo: 'fotos[1].variantePath',
        valor: '/grupoDeVariacoes/COR/variacoes/azul',
        forma: 'barra-inicial',
      },
    ]);
  });

  it('counts a variant named twice across spellings, never two different variants', () => {
    const c = new Censo();
    c.somar({
      variacoesUid: ['documents/grupoDeVariacoes/S/variacoes/P', '/grupoDeVariacoes/S/variacoes/P'],
    });
    // Near-misses: another variant of the same group, the same variant id in
    // another group, and a case-different id all stay distinct.
    c.somar({
      variacoesUid: [
        'documents/grupoDeVariacoes/S/variacoes/P',
        'documents/grupoDeVariacoes/S/variacoes/M',
        'documents/grupoDeVariacoes/T/variacoes/P',
        'documents/grupoDeVariacoes/S/variacoes/p',
      ],
    });
    c.somar({ variacoesUid: ['X', 'X'] });
    expect(c.variacoesComRepeticao).toBe(2);
  });

  it('prints counts only — never a stored value', () => {
    const c = new Censo();
    c.somar({ [CAMPO]: ['grupoDeVariacoes/SEGREDO'], variacoesUid: ['SEGREDO2'] });
    const texto = c.linhas().join('\n');
    expect(texto).not.toContain('SEGREDO');
    expect(texto).toContain('nua=1');
  });

  it('reads only CENSO_FIELDS', () => {
    const lidos = new Set<string>();
    const espiao = new Proxy<Record<string, unknown>>(
      { [CAMPO]: [], variacoesUid: [], fotos: [], nome: 'n', precos: {} },
      {
        get: (t, k) => {
          if (typeof k === 'string') lidos.add(k);
          return Reflect.get(t, k);
        },
        has: (t, k) => {
          if (typeof k === 'string') lidos.add(k);
          return Reflect.has(t, k);
        },
      },
    );
    new Censo().somar(espiao);
    expect([...lidos].sort()).toEqual([...CENSO_FIELDS].sort());
  });
});

describe('logRowsInInputOrder', () => {
  const pending = [
    { path: 'produtos/a', de: ['grupoDeVariacoes/A'], para: ['A'] },
    { path: 'produtos/b', de: ['grupoDeVariacoes/B'], para: ['B'] },
    { path: 'produtos/c', de: ['grupoDeVariacoes/C'], para: ['C'] },
    { path: 'produtos/d', de: ['grupoDeVariacoes/D'], para: ['D'] },
  ];
  const ok = (v: WriteVerdict): PromiseFulfilledResult<WriteVerdict> => ({
    status: 'fulfilled',
    value: v,
  });

  it('a change only for a landed write; a skip for a lost race or a delete; nothing for a fault', () => {
    expect(
      logRowsInInputOrder(pending, [
        ok(WRITE_VERDICT.landed),
        ok(WRITE_VERDICT.changedSinceRead),
        { status: 'rejected', reason: new Error('boom') },
        ok(WRITE_VERDICT.deleted),
      ]),
    ).toEqual([
      { kind: 'change', path: 'produtos/a', from: ['grupoDeVariacoes/A'], to: ['A'] },
      { kind: 'skip', path: 'produtos/b', value: ['B'], reason: 'changed-since-read' },
      { kind: 'skip', path: 'produtos/d', value: ['D'], reason: 'deleted' },
    ]);
  });

  it('logs nothing for a write that never started', () => {
    expect(logRowsInInputOrder(pending, [ok(WRITE_VERDICT.landed)])).toHaveLength(1);
  });
});

describe('isNotFound', () => {
  it('is a numeric gRPC 5 only', () => {
    expect(isNotFound({ code: 5 })).toBe(true);
    expect(isNotFound({ code: '5' })).toBe(false);
    expect(isNotFound({ code: 9 })).toBe(false);
    expect(isNotFound(null)).toBe(false);
  });
});
