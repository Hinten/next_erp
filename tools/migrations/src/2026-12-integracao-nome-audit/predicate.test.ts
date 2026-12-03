import { describe, expect, it } from 'vitest';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';
import {
  BUCKETS_NOME,
  CAMPOS_LIDOS,
  classificarNome,
  contarPorTipo,
  linhasDoRelatorio,
  motivoDoBucket,
  semCampoNome,
} from './predicate';

const LI = INTEGRACAO_TIPO.lojaIntegrada;
const AMAZON = INTEGRACAO_TIPO.amazon;

describe('classificarNome — one case per bucket', () => {
  it('ok: a non-empty string', () => {
    expect(classificarNome({ tipo: LI, nome: 'Loja A' })).toEqual({ bucket: 'ok', tipo: LI });
  });

  it('ausente: no nome key at all', () => {
    expect(classificarNome({ tipo: LI })).toEqual({ bucket: 'ausente', tipo: LI });
  });

  it('nulo: nome is null', () => {
    expect(classificarNome({ tipo: LI, nome: null })).toEqual({ bucket: 'nulo', tipo: LI });
  });

  it('vazio: nome is the empty string', () => {
    expect(classificarNome({ tipo: LI, nome: '' })).toEqual({ bucket: 'vazio', tipo: LI });
  });

  it('nao-texto: nome holds another type', () => {
    expect(classificarNome({ tipo: LI, nome: 42 })).toEqual({ bucket: 'nao-texto', tipo: LI });
  });
});

describe('classificarNome — where the rule stops (near-misses)', () => {
  it('a blank-but-not-empty name is ok: the schema min(1) does not trim', () => {
    expect(classificarNome({ tipo: LI, nome: ' ' }).bucket).toBe('ok');
  });

  it('falsy non-strings are nao-texto, never vazio or ausente', () => {
    expect(classificarNome({ tipo: LI, nome: 0 }).bucket).toBe('nao-texto');
    expect(classificarNome({ tipo: LI, nome: false }).bucket).toBe('nao-texto');
  });

  it('presence, not truthiness: an empty string is vazio, never ausente', () => {
    expect(classificarNome({ tipo: LI, nome: '' }).bucket).not.toBe('ausente');
  });

  it('an own key holding undefined is nao-texto: only null is nulo', () => {
    expect(classificarNome({ tipo: LI, nome: undefined }).bucket).toBe('nao-texto');
  });

  it('a nome nested under another map is still ausente at the top level', () => {
    expect(classificarNome({ tipo: LI, x: { nome: 'Loja A' } }).bucket).toBe('ausente');
  });

  it('a nome inherited from the prototype does not count as present', () => {
    const doc = Object.create({ nome: 'herdado' }) as Record<string, unknown>;
    doc.tipo = LI;
    expect(classificarNome(doc).bucket).toBe('ausente');
  });

  it('a non-object document is ausente with tipo null', () => {
    for (const data of [null, undefined, 'nome', 3, ['nome']]) {
      expect(classificarNome(data)).toEqual({ bucket: 'ausente', tipo: null });
    }
  });

  it('tipo is null when absent, non-numeric or not finite', () => {
    expect(classificarNome({ nome: 'A' }).tipo).toBeNull();
    expect(classificarNome({ tipo: '3', nome: 'A' }).tipo).toBeNull();
    expect(classificarNome({ tipo: Number.NaN, nome: 'A' }).tipo).toBeNull();
  });
});

describe('motivoDoBucket', () => {
  it('only ausente hides the conta; the other non-ok buckets are invalid but visible', () => {
    expect(motivoDoBucket('ok')).toBeNull();
    expect(motivoDoBucket('ausente')).toBe('nome-ausente');
    expect(motivoDoBucket('nulo')).toBe('nome-invalido');
    expect(motivoDoBucket('vazio')).toBe('nome-invalido');
    expect(motivoDoBucket('nao-texto')).toBe('nome-invalido');
  });
});

describe('contarPorTipo / semCampoNome', () => {
  const contagem = contarPorTipo([
    classificarNome({ tipo: LI, nome: 'A' }),
    classificarNome({ tipo: LI }),
    classificarNome({ tipo: LI }),
    classificarNome({ tipo: LI, nome: '' }),
    classificarNome({ tipo: AMAZON, nome: null }),
    classificarNome({ nome: 'sem tipo' }),
  ]);

  it('counts per tipo and bucket, with a non-numeric tipo under desconhecido', () => {
    expect(contagem.get(LI)).toEqual({ ok: 1, ausente: 2, nulo: 0, vazio: 1, 'nao-texto': 0 });
    expect(contagem.get(AMAZON)).toEqual({ ok: 0, ausente: 0, nulo: 1, vazio: 0, 'nao-texto': 0 });
    expect(contagem.get('desconhecido')).toEqual({
      ok: 1,
      ausente: 0,
      nulo: 0,
      vazio: 0,
      'nao-texto': 0,
    });
  });

  it('semCampoNome reads the ausente bucket of that tipo only', () => {
    expect(semCampoNome(contagem, LI)).toBe(2);
    // Amazon has a null nome, which is visible: not counted by the gate.
    expect(semCampoNome(contagem, AMAZON)).toBe(0);
    expect(semCampoNome(contagem, INTEGRACAO_TIPO.shopee)).toBe(0);
  });
});

describe('linhasDoRelatorio', () => {
  it('prints the #1957 gate from the Loja Integrada ausente count, and the Amazon line', () => {
    const contagem = contarPorTipo([
      classificarNome({ tipo: LI }),
      classificarNome({ tipo: LI, nome: '' }),
      classificarNome({ tipo: AMAZON }),
      classificarNome({ tipo: AMAZON }),
      classificarNome({ tipo: AMAZON }),
    ]);
    const linhas = linhasDoRelatorio(contagem, 5);
    expect(linhas[0]).toContain('5 doc(s)');
    expect(linhas).toContain('GATE #1957 — tipo 3 (Loja Integrada) sem campo nome: 1 (deve ser 0)');
    expect(linhas).toContain('tipo 8 (Amazon) sem campo nome: 3 (deve ser 0)');
  });

  it('prints one table row per tipo, numeric tipos first and desconhecido last', () => {
    const contagem = contarPorTipo([
      classificarNome({ nome: 'x' }),
      classificarNome({ tipo: AMAZON, nome: 'x' }),
      classificarNome({ tipo: LI, nome: 'x' }),
    ]);
    const linhas = linhasDoRelatorio(contagem, 3);
    const linhasDaTabela = linhas.slice(2, 5);
    expect(linhasDaTabela[0]).toContain('3 Loja Integrada');
    expect(linhasDaTabela[1]).toContain('8 Amazon');
    expect(linhasDaTabela[2]).toContain('desconhecido');
  });

  it('reads 0 on both gate lines for an empty collection', () => {
    const linhas = linhasDoRelatorio(contarPorTipo([]), 0);
    expect(linhas).toContain('GATE #1957 — tipo 3 (Loja Integrada) sem campo nome: 0 (deve ser 0)');
    expect(linhas).toContain('tipo 8 (Amazon) sem campo nome: 0 (deve ser 0)');
  });
});

describe('CAMPOS_LIDOS', () => {
  it('projects exactly the two fields the decision reads, never token_id', () => {
    expect([...CAMPOS_LIDOS]).toEqual(['tipo', 'nome']);
  });

  it('BUCKETS_NOME lists every bucket once', () => {
    expect(new Set(BUCKETS_NOME).size).toBe(BUCKETS_NOME.length);
  });
});
