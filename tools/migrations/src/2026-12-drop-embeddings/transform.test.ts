import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import { MigrationArgError } from '../runner';
import {
  CAMPOS_POR_COLECAO,
  COLECOES,
  descreverValor,
  planejarRemocao,
  resolverColecoes,
  WRITE_VERDICT,
} from './transform';

const VETOR = FieldValue.vector(Array.from({ length: 768 }, (_, i) => i / 768));

describe('CAMPOS_POR_COLECAO', () => {
  it('is exactly what #1558 dropped — one key on produtos, two on clientes', () => {
    expect(CAMPOS_POR_COLECAO).toEqual({
      produtos: ['nome_embedding'],
      clientes: ['nome_embedding', 'telefone_embedding'],
    });
    expect(COLECOES).toEqual(['produtos', 'clientes']);
  });
});

describe('planejarRemocao — keys that must go', () => {
  it('removes a stored vector', () => {
    expect(planejarRemocao({ nome: 'x', nome_embedding: VETOR }, ['nome_embedding'])).toEqual([
      'nome_embedding',
    ]);
  });

  it('removes a stored null — the KEY is what costs, and earlier writes stored null', () => {
    expect(planejarRemocao({ nome_embedding: null }, ['nome_embedding'])).toEqual([
      'nome_embedding',
    ]);
  });

  it('removes a plain array, an empty one included', () => {
    for (const valor of [[0.1, 0.2], []]) {
      expect(planejarRemocao({ nome_embedding: valor }, ['nome_embedding'])).toEqual([
        'nome_embedding',
      ]);
    }
  });

  it('keys on PRESENCE, not truthiness — 0, false and "" go too', () => {
    for (const valor of [0, false, '']) {
      expect(planejarRemocao({ telefone_embedding: valor }, ['telefone_embedding'])).toEqual([
        'telefone_embedding',
      ]);
    }
  });

  it('returns both cliente keys, in declaration order, whatever order they were stored in', () => {
    const data = { telefone_embedding: VETOR, nome: 'Maria', nome_embedding: VETOR };
    expect(planejarRemocao(data, CAMPOS_POR_COLECAO.clientes)).toEqual([
      'nome_embedding',
      'telefone_embedding',
    ]);
  });
});

describe('planejarRemocao — near-misses that must stay', () => {
  it('leaves a document without the keys alone', () => {
    expect(planejarRemocao({ nome: 'x', telefone: '+5511999999999' }, ['nome_embedding'])).toEqual(
      [],
    );
  });

  it('leaves look-alike names alone — only the exact dropped keys go', () => {
    const data = {
      nomeEmbedding: VETOR,
      nome_embedding_v2: VETOR,
      embedding: VETOR,
      NOME_EMBEDDING: VETOR,
      ' nome_embedding': VETOR,
    };
    expect(planejarRemocao(data, CAMPOS_POR_COLECAO.clientes)).toEqual([]);
  });

  it('leaves a NESTED nome_embedding alone — only top-level keys were dropped', () => {
    const data = { extra: { nome_embedding: VETOR }, lista: [{ nome_embedding: VETOR }] };
    expect(planejarRemocao(data, CAMPOS_POR_COLECAO.clientes)).toEqual([]);
  });

  it('leaves a telefone_embedding on a PRODUTO alone — the history ignore list does not cover it', () => {
    // `PRODUTO_HISTORY_IGNORE_FIELDS` lists `nome_embedding` only. Removing
    // this key with the functions live would write a history row.
    const data = { nome_embedding: VETOR, telefone_embedding: VETOR };
    expect(planejarRemocao(data, CAMPOS_POR_COLECAO.produtos)).toEqual(['nome_embedding']);
  });

  it('ignores inherited properties — only own keys count', () => {
    const data = Object.create({ nome_embedding: VETOR }) as Record<string, unknown>;
    expect(planejarRemocao(data, ['nome_embedding'])).toEqual([]);
  });
});

describe('planejarRemocao — idempotence', () => {
  it('a second pass over the swept document plans nothing', () => {
    const data: Record<string, unknown> = {
      nome: 'Maria',
      nome_embedding: VETOR,
      telefone_embedding: null,
    };
    const primeira = planejarRemocao(data, CAMPOS_POR_COLECAO.clientes);
    expect(primeira).toEqual(['nome_embedding', 'telefone_embedding']);

    for (const campo of primeira) delete data[campo];
    expect(planejarRemocao(data, CAMPOS_POR_COLECAO.clientes)).toEqual([]);
    expect(data).toEqual({ nome: 'Maria' });
  });
});

describe('descreverValor — the log never copies the vector', () => {
  it('describes a Firestore vector by its dimension count', () => {
    expect(descreverValor(VETOR)).toEqual({ tipo: 'vetor', dimensoes: 768 });
    expect(descreverValor(FieldValue.vector([]))).toEqual({ tipo: 'vetor', dimensoes: 0 });
  });

  it('keeps null as null', () => {
    expect(descreverValor(null)).toBeNull();
  });

  it('describes a plain array by its length, not its contents', () => {
    expect(descreverValor([0.1, 0.2, 0.3])).toEqual({ tipo: 'array', tamanho: 3 });
    expect(descreverValor([])).toEqual({ tipo: 'array', tamanho: 0 });
  });

  it('describes anything else by typeof only', () => {
    expect(descreverValor('texto')).toEqual({ tipo: 'string' });
    expect(descreverValor(42)).toEqual({ tipo: 'number' });
    expect(descreverValor(false)).toEqual({ tipo: 'boolean' });
    expect(descreverValor({ value: [1, 2] })).toEqual({ tipo: 'object' });
    expect(descreverValor(Timestamp.fromMillis(0))).toEqual({ tipo: 'object' });
  });

  it('is JSON-safe and small — what the out/ log actually stores', () => {
    expect(JSON.stringify(descreverValor(VETOR))).toBe('{"tipo":"vetor","dimensoes":768}');
  });
});

describe('resolverColecoes', () => {
  it('defaults to every collection, in COLECOES order', () => {
    expect(resolverColecoes([])).toEqual(['produtos', 'clientes']);
  });

  it('selects one collection', () => {
    expect(resolverColecoes(['clientes'])).toEqual(['clientes']);
  });

  it('collapses duplicates and always walks in COLECOES order', () => {
    expect(resolverColecoes(['clientes', 'produtos', 'clientes'])).toEqual([
      'produtos',
      'clientes',
    ]);
  });

  it('refuses an unknown name — a typo must not sweep nothing', () => {
    expect(() => resolverColecoes(['cliente'])).toThrow(MigrationArgError);
    expect(() => resolverColecoes(['produtos', 'pedidos'])).toThrow(/pedidos/);
  });

  it('refuses a prototype key — only the names in COLECOES are collections', () => {
    expect(() => resolverColecoes(['toString'])).toThrow(MigrationArgError);
  });
});

describe('WRITE_VERDICT', () => {
  it('has exactly the two outcomes the log distinguishes', () => {
    expect(WRITE_VERDICT).toEqual({ landed: 'landed', deleted: 'deleted' });
  });
});
