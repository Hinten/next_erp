import { describe, expect, it } from 'vitest';

import {
  CAMPO,
  CAMPOS_LIDOS,
  lerMapa,
  MapaInvalidoError,
  modeloDoMapa,
  patchDe,
  planInicioAtividade,
  raizesSemFilial,
  VEREDITO,
  type Mapa,
} from './transform';

const HOJE = '2027-01-15';
const MATRIZ = '12345678000199';
const FILIAL_2 = '12.345.678/0002-70';
const OUTRA = '99999999000191';

function mapaDe(linhas: unknown[]): Mapa {
  return lerMapa(linhas, HOJE);
}

function problemasDe(json: unknown): readonly string[] {
  try {
    lerMapa(json, HOJE);
  } catch (err) {
    if (err instanceof MapaInvalidoError) return err.problemas;
    throw err;
  }
  throw new Error('lerMapa accepted a file it should have refused');
}

const MAPA = mapaDe([
  { raiz: '12345678', inicioAtividade: '2015-03-10', fonte: 'cartão CNPJ da matriz' },
]);

describe('lerMapa — the operator file', () => {
  it('reads a valid row, trimming the source', () => {
    const m = mapaDe([{ raiz: '12345678', inicioAtividade: '2015-03-10', fonte: '  contador  ' }]);
    expect(m.get('12345678')).toEqual({
      raiz: '12345678',
      inicioAtividade: '2015-03-10',
      fonte: 'contador',
    });
  });

  it('accepts an alphanumeric root', () => {
    expect(mapaDe([{ raiz: '12ABC345', inicioAtividade: '2026-03-10', fonte: 'x' }]).size).toBe(1);
  });

  it('reads a filled-in --report-only template back unchanged (the filiais list is allowed)', () => {
    const { modelo } = modeloDoMapa([
      { id: 'f1', razaoSocial: 'Matriz', cnpj: MATRIZ, inicioAtividade: null },
    ]);
    const preenchido = modelo.map((l) => ({
      ...l,
      inicioAtividade: '2015-03-10',
      fonte: 'cartão',
    }));
    expect(lerMapa(preenchido, HOJE).get('12345678')?.inicioAtividade).toBe('2015-03-10');
  });

  it('null means "not known yet" — kept, and needs no source', () => {
    expect(
      mapaDe([{ raiz: '12345678', inicioAtividade: null, fonte: '' }]).get('12345678'),
    ).toEqual({ raiz: '12345678', inicioAtividade: null, fonte: '' });
  });

  it('refuses an object keyed by root — a duplicate key would vanish in JSON.parse', () => {
    expect(problemasDe({ '12345678': '2015-03-10' })[0]).toMatch(/ARRAY/);
  });

  it('refuses a duplicate root instead of keeping either date', () => {
    expect(
      problemasDe([
        { raiz: '12345678', inicioAtividade: '2015-03-10', fonte: 'a' },
        { raiz: '12345678', inicioAtividade: '2016-01-01', fonte: 'b' },
      ]),
    ).toEqual(['linha 2 (raiz 12345678): raiz repetida']);
  });

  it.each([
    ['a full CNPJ', MATRIZ],
    ['a punctuated root', '12.345.678'],
    ['lowercase', '12abc345'],
    ['seven characters', '1234567'],
    ['a number', 12345678],
  ])('refuses %s as a root', (_, raiz) => {
    expect(problemasDe([{ raiz, inicioAtividade: '2015-03-10', fonte: 'x' }])[0]).toMatch(
      /raiz deve ter 8 caracteres/,
    );
  });

  it.each([
    ['a day that does not exist', '2026-02-30'],
    ['an ISO datetime', '2015-03-10T00:00:00.000Z'],
    ['a Brazilian-format date', '10/03/2015'],
    ['an epoch', 1426000000000],
  ])('refuses %s as the date', (_, inicioAtividade) => {
    expect(problemasDe([{ raiz: '12345678', inicioAtividade, fonte: 'x' }])[0]).toMatch(
      /não é uma data YYYY-MM-DD real/,
    );
  });

  it('refuses a date in the future, and accepts today', () => {
    expect(
      problemasDe([{ raiz: '12345678', inicioAtividade: '2027-01-16', fonte: 'x' }])[0],
    ).toMatch(/no futuro/);
    expect(mapaDe([{ raiz: '12345678', inicioAtividade: HOJE, fonte: 'x' }]).size).toBe(1);
  });

  it('a MISSING date is a typo, not "unknown"', () => {
    expect(problemasDe([{ raiz: '12345678', fonte: 'x' }])[0]).toMatch(/falta inicioAtividade/);
  });

  it('refuses an unknown key — a misspelt field would otherwise be skipped silently', () => {
    expect(
      problemasDe([{ raiz: '12345678', inicioAtividad: '2015-03-10', inicioAtividade: null }]),
    ).toEqual(['linha 1: chave desconhecida "inicioAtividad"']);
  });

  it('a date needs a source', () => {
    expect(
      problemasDe([{ raiz: '12345678', inicioAtividade: '2015-03-10', fonte: ' ' }])[0],
    ).toMatch(/fonte é obrigatória/);
  });

  it('reports EVERY problem at once, not the first', () => {
    expect(
      problemasDe([
        { raiz: 'x', inicioAtividade: '2015-03-10', fonte: 'a' },
        { raiz: '12345678', inicioAtividade: '2026-02-30', fonte: 'a' },
        'not a row',
      ]),
    ).toHaveLength(3);
  });
});

describe('planInicioAtividade — one filial', () => {
  it('no date stored → write the company date (the main population)', () => {
    expect(planInicioAtividade({ cnpj: MATRIZ }, MAPA)).toEqual({
      acao: 'gravar',
      veredito: VEREDITO.ausente,
      raiz: '12345678',
      para: '2015-03-10',
    });
    expect(planInicioAtividade({ cnpj: MATRIZ, [CAMPO]: null }, MAPA).acao).toBe('gravar');
  });

  it('every filial of the root gets the SAME date — the company’s, not the branch’s', () => {
    const p = planInicioAtividade({ cnpj: FILIAL_2 }, MAPA);
    expect(p).toMatchObject({ acao: 'gravar', raiz: '12345678', para: '2015-03-10' });
  });

  it('already the file date → skip (the idempotence)', () => {
    expect(planInicioAtividade({ cnpj: MATRIZ, [CAMPO]: '2015-03-10' }, MAPA)).toMatchObject({
      acao: 'pular',
      veredito: VEREDITO.jaIgual,
    });
  });

  it('a different stored date is NEVER overwritten', () => {
    expect(planInicioAtividade({ cnpj: MATRIZ, [CAMPO]: '2016-01-01' }, MAPA)).toEqual({
      acao: 'pular',
      veredito: VEREDITO.divergente,
      raiz: '12345678',
      valor: '2016-01-01',
    });
  });

  it('near-miss: a different day of the SAME month is still divergente, not igual', () => {
    expect(planInicioAtividade({ cnpj: MATRIZ, [CAMPO]: '2015-03-01' }, MAPA).veredito).toBe(
      VEREDITO.divergente,
    );
  });

  it('a stored non-string is somebody’s data — divergente, not "absent"', () => {
    expect(planInicioAtividade({ cnpj: MATRIZ, [CAMPO]: 1426000000000 }, MAPA).veredito).toBe(
      VEREDITO.divergente,
    );
  });

  it('a root the file does not list → sem-data, left alone', () => {
    expect(planInicioAtividade({ cnpj: OUTRA }, MAPA)).toEqual({
      acao: 'pular',
      veredito: VEREDITO.semData,
      raiz: '99999999',
      valor: null,
    });
  });

  it('a root the file marks null → sem-data, left alone', () => {
    const m = mapaDe([{ raiz: '12345678', inicioAtividade: null, fonte: '' }]);
    expect(planInicioAtividade({ cnpj: MATRIZ }, m).veredito).toBe(VEREDITO.semData);
  });

  it.each([[''], ['123'], [null], [undefined]])('an unreadable CNPJ %s → sem-raiz', (cnpj) => {
    expect(planInicioAtividade({ cnpj }, MAPA)).toMatchObject({
      acao: 'pular',
      veredito: VEREDITO.semRaiz,
      raiz: null,
    });
  });

  it('idempotence: apply the plan, re-plan, and nothing is left to write', () => {
    const doc: Record<string, unknown> = { cnpj: MATRIZ };
    const p = planInicioAtividade(doc, MAPA);
    if (p.acao !== 'gravar') throw new Error('expected a write');
    Object.assign(doc, patchDe(p.para));
    expect(planInicioAtividade(doc, MAPA).veredito).toBe(VEREDITO.jaIgual);
  });

  it('reads nothing outside CAMPOS_LIDOS — the projection is the plan’s whole input', () => {
    const lidos = new Set<string>();
    const espiao = new Proxy({ cnpj: MATRIZ } as Record<string, unknown>, {
      get(alvo, chave) {
        if (typeof chave === 'string') lidos.add(chave);
        return alvo[chave as string];
      },
    });
    planInicioAtividade(espiao, MAPA);
    for (const campo of lidos) expect(CAMPOS_LIDOS).toContain(campo);
    // And the field it decides on IS projected — without it every filial
    // would read as "absent" and be overwritten.
    expect(CAMPOS_LIDOS).toContain(CAMPO);
  });
});

describe('patchDe', () => {
  it('touches exactly one field', () => {
    expect(patchDe('2015-03-10')).toEqual({ inicioAtividade: '2015-03-10' });
  });
});

describe('raizesSemFilial — the typo detector', () => {
  it('lists a dated root no filial carries', () => {
    const m = mapaDe([
      { raiz: '12345678', inicioAtividade: '2015-03-10', fonte: 'a' },
      { raiz: '12345679', inicioAtividade: '2015-03-10', fonte: 'a' },
    ]);
    expect(raizesSemFilial(m, new Set(['12345678']))).toEqual(['12345679']);
  });

  it('ignores a null row — it asks for nothing', () => {
    const m = mapaDe([{ raiz: '12345679', inicioAtividade: null, fonte: '' }]);
    expect(raizesSemFilial(m, new Set())).toEqual([]);
  });
});

describe('modeloDoMapa — the --report-only template', () => {
  it('groups filiais by root, sorted, with an empty date and source', () => {
    const { modelo, semRaiz } = modeloDoMapa([
      { id: 'b', razaoSocial: 'Outra', cnpj: OUTRA, inicioAtividade: null },
      { id: 'a2', razaoSocial: 'Filial 2', cnpj: FILIAL_2, inicioAtividade: null },
      { id: 'a1', razaoSocial: 'Matriz', cnpj: MATRIZ, inicioAtividade: '2015-03-10' },
      { id: 'z', razaoSocial: 'Sem CNPJ', cnpj: '', inicioAtividade: null },
    ]);
    expect(modelo.map((l) => [l.raiz, l.filiais.map((f) => f.id)])).toEqual([
      ['12345678', ['a2', 'a1']],
      ['99999999', ['b']],
    ]);
    expect(modelo[0]).toMatchObject({ inicioAtividade: null, fonte: '' });
    expect(modelo[0]!.filiais[1]!.inicioAtividadeAtual).toBe('2015-03-10');
    expect(semRaiz.map((f) => f.id)).toEqual(['z']);
  });
});
