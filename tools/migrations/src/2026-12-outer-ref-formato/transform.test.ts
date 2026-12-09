import { outerRefSchema } from '@delfrance/schemas';
import { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import {
  camposLidos,
  classificarRef,
  lerCaminho,
  paraLog,
  planejarDocumento,
  rotulo,
  type Veredito,
} from './transform';

/**
 * The decision, value by value. Every fold here is tested from BOTH sides (root
 * `CLAUDE.md`, "test the fold's SCOPE"): pairs that must land on the same
 * canonical value, and near-misses that must stay distinct or stay untouched.
 */

// Offline: constructing a client opens no connection; `.doc()` only builds a path.
const db = new Firestore({ projectId: 'demo-outer-ref-formato', databaseId: 'default' });

const REF = {} as const;
const ID_PRODUTO = { idDe: 'produtos' } as const;

const para = (v: Veredito): string | undefined => (v.tipo === 'normalizavel' ? v.para : undefined);
const motivo = (v: Veredito): string | undefined =>
  v.tipo === 'desconhecido' ? v.motivo : undefined;

describe('classificarRef — a REF field', () => {
  it('absent is ausente, never desconhecido', () => {
    expect(classificarRef(undefined, REF)).toEqual({ tipo: 'ausente' });
    expect(classificarRef(null, REF)).toEqual({ tipo: 'ausente' });
  });

  it('the canonical form is left alone and its collection chain is reported', () => {
    expect(classificarRef('documents/clientes/A', REF)).toEqual({
      tipo: 'canonico',
      cadeia: 'clientes',
    });
    expect(classificarRef('documents/clientes/C1/enderecos/E1', REF)).toEqual({
      tipo: 'canonico',
      cadeia: 'clientes/enderecos',
    });
    // Format only: a legacy users ref is a valid ref, wherever it points.
    expect(classificarRef('documents/user/U1', REF)).toEqual({ tipo: 'canonico', cadeia: 'user' });
  });

  it('every recognised wire form of one path folds to the SAME canonical value', () => {
    const formas = {
      bare: 'clientes/A',
      'barra-inicial': '/documents/clientes/A',
      'nome-de-recurso': 'projects/legado/databases/(default)/documents/clientes/A',
      nativa: db.doc('clientes/A'),
    };
    for (const [forma, valor] of Object.entries(formas)) {
      expect(classificarRef(valor, REF), forma).toEqual({
        tipo: 'normalizavel',
        forma,
        para: 'documents/clientes/A',
        cadeia: 'clientes',
      });
    }
    expect(classificarRef('/clientes/A', REF)).toMatchObject({
      forma: 'barra-inicial',
      para: 'documents/clientes/A',
    });
    expect(para(classificarRef('clientes/C1/enderecos/E1', REF))).toBe(
      'documents/clientes/C1/enderecos/E1',
    );
  });

  it('near-miss: the id is copied byte for byte — never re-cased, trimmed or re-split', () => {
    expect(para(classificarRef('clientes/a', REF))).toBe('documents/clientes/a');
    expect(para(classificarRef('clientes/A', REF))).not.toBe(
      para(classificarRef('clientes/a', REF)),
    );
    expect(para(classificarRef('clientes/ A ', REF))).toBe('documents/clientes/ A ');
    expect(para(classificarRef('Clientes/A', REF))).toBe('documents/Clientes/A');
  });

  it('near-miss: anything that is not a document path is desconhecido, never guessed', () => {
    const casos: Array<[unknown, string]> = [
      ['', 'vazio'],
      [42, 'nao-string'],
      [{ path: 'clientes/A' }, 'nao-string'],
      [['clientes/A'], 'nao-string'],
      ['A', 'sem-colecao'], // a bare id: which collection? not this pass's call
      ['documents', 'sem-colecao'],
      ['documents/A', 'sem-colecao'],
      ['documents/clientes/A/enderecos', 'segmentos-impares'],
      ['clientes/A/enderecos', 'segmentos-impares'],
      ['clientes//A', 'segmento-vazio'],
      ['clientes/A/', 'segmento-vazio'],
      ['documents/', 'segmento-vazio'],
      ['projects/p/databases/d/documents/', 'segmento-vazio'],
    ];
    for (const [valor, esperado] of casos) {
      expect(motivo(classificarRef(valor, REF)), JSON.stringify(valor)).toBe(esperado);
    }
  });

  it('agrees with outerRefSchema: canonico exactly when the schema accepts the string', () => {
    const strings = [
      'documents/clientes/A',
      'documents/clientes/C1/enderecos/E1',
      'documents/clientes/ A ',
      'clientes/A',
      '/documents/clientes/A',
      'documents/A',
      'documents/clientes/A/enderecos',
      'documents/clientes//A',
      'A',
      '',
    ];
    for (const s of strings) {
      const v = classificarRef(s, REF);
      expect(v.tipo === 'canonico', s).toBe(outerRefSchema.safeParse(s).success);
      if (v.tipo === 'normalizavel') expect(outerRefSchema.safeParse(v.para).success, s).toBe(true);
    }
  });
});

describe('classificarRef — an ID field (regras)', () => {
  it('a bare id is canonical', () => {
    expect(classificarRef('P1', ID_PRODUTO)).toEqual({ tipo: 'canonico', cadeia: 'produtos' });
  });

  it('every path form of a root produto folds to its id', () => {
    for (const valor of [
      'produtos/P1',
      'documents/produtos/P1',
      '/produtos/P1',
      '/documents/produtos/P1',
      'projects/p/databases/d/documents/produtos/P1',
      db.doc('produtos/P1'),
    ]) {
      expect(para(classificarRef(valor, ID_PRODUTO)), String(valor)).toBe('P1');
    }
    expect(para(classificarRef('produtos/p1', ID_PRODUTO))).toBe('p1');
  });

  it('near-miss: a path that does not name a ROOT document of idDe is never folded', () => {
    const casos: Array<[unknown, string]> = [
      ['categorias/P1', 'colecao-inesperada'],
      ['documents/categorias/P1', 'colecao-inesperada'],
      ['produtos/P1/imposto/I1', 'caminho-aninhado'],
      ['produtos/P1/imposto', 'segmentos-impares'],
      ['documents/P1', 'sem-colecao'],
      ['/P1', 'sem-colecao'],
      ['.', 'id-invalido'],
      ['..', 'id-invalido'],
      ['produtos/..', 'id-invalido'],
      ['', 'vazio'],
      [7, 'nao-string'],
    ];
    for (const [valor, esperado] of casos) {
      expect(motivo(classificarRef(valor, ID_PRODUTO)), JSON.stringify(valor)).toBe(esperado);
    }
  });
});

describe('lerCaminho / camposLidos', () => {
  it('splits a path at its one []', () => {
    expect(lerCaminho('a')).toEqual({ ate: ['a'], depois: null });
    expect(lerCaminho('a.b')).toEqual({ ate: ['a', 'b'], depois: null });
    expect(lerCaminho('a[]')).toEqual({ ate: ['a'], depois: [] });
    expect(lerCaminho('a.b[].c.d')).toEqual({ ate: ['a', 'b'], depois: ['c', 'd'] });
  });

  it('refuses a path the grammar does not cover', () => {
    expect(() => lerCaminho('a[].b[].c')).toThrow(/mais de um/);
    expect(() => lerCaminho('a[]b')).toThrow(/encerrar/);
  });

  it('projects the TOP-LEVEL field of every path, once', () => {
    expect(
      camposLidos([
        { caminho: 'x' },
        { caminho: 'f.y' },
        { caminho: 'f.z.w' },
        { caminho: 'fotos[].a' },
        { caminho: 'fotos[].b' },
        { caminho: 'ids[]' },
      ]),
    ).toEqual(['x', 'f', 'fotos', 'ids']);
  });
});

/** Apply an `update()` patch the way Firestore does: a dotted key is a nested path. */
function aplicar(data: Record<string, unknown>, patch: Record<string, unknown>) {
  const out = structuredClone(data);
  for (const [chave, valor] of Object.entries(patch)) {
    const segs = chave.split('.');
    let alvo: Record<string, unknown> = out;
    for (const s of segs.slice(0, -1)) alvo = alvo[s] as Record<string, unknown>;
    alvo[segs[segs.length - 1] as string] = valor;
  }
  return out;
}

describe('planejarDocumento', () => {
  const PEDIDO = [
    { caminho: 'vendedorPedidoOuterRef' },
    { caminho: 'clientePedidoOuterRef' },
    { caminho: 'freteInicial.integracaoFreteOuterRef' },
    { caminho: 'freteInicial.enderecoFreteOuterReference' },
  ];

  it('patches only the values that change, nested ones by dotted path', () => {
    const data = {
      vendedorPedidoOuterRef: 'usuarios/U1',
      clientePedidoOuterRef: 'documents/clientes/C1',
      freteInicial: { integracaoFreteOuterRef: 'int_frete/F1', valor: 10 },
      outro: 'clientes/NAO-E-CAMPO',
    };
    const plano = planejarDocumento(PEDIDO, data);
    expect(plano.patch).toEqual({
      vendedorPedidoOuterRef: 'documents/usuarios/U1',
      'freteInicial.integracaoFreteOuterRef': 'documents/int_frete/F1',
    });
    expect(plano.observacoes.map((o) => [o.campo, o.veredito.tipo])).toEqual([
      ['vendedorPedidoOuterRef', 'normalizavel'],
      ['clientePedidoOuterRef', 'canonico'],
      ['freteInicial.integracaoFreteOuterRef', 'normalizavel'],
      ['freteInicial.enderecoFreteOuterReference', 'ausente'],
    ]);
  });

  const FOTOS = [
    { caminho: 'fotos[].arquivoOuterRef' },
    { caminho: 'fotos[].arquivo200pxOuterRef' },
  ];

  it('rewrites an array WHOLE, every other key and element kept verbatim', () => {
    const intacta = { arquivoOuterRef: 'documents/arquivos/B1', ordem: 2 };
    const data = {
      fotos: [
        { arquivoOuterRef: 'arquivos/A1', arquivo200pxOuterRef: 'arquivos/A2', principal: true },
        intacta,
      ],
    };
    const plano = planejarDocumento(FOTOS, data);
    expect(plano.patch).toEqual({
      fotos: [
        {
          arquivoOuterRef: 'documents/arquivos/A1',
          arquivo200pxOuterRef: 'documents/arquivos/A2',
          principal: true,
        },
        intacta,
      ],
    });
    expect((plano.patch.fotos as unknown[])[1]).toBe(intacta);
    expect(plano.observacoes.map((o) => rotulo(o.campo, o.indice))).toEqual([
      'fotos[0].arquivoOuterRef',
      'fotos[0].arquivo200pxOuterRef',
      'fotos[1].arquivoOuterRef',
      'fotos[1].arquivo200pxOuterRef',
    ]);
  });

  it('never mutates the snapshot data it was given', () => {
    const data = {
      vendedorPedidoOuterRef: 'usuarios/U1',
      fotos: [{ arquivoOuterRef: 'arquivos/A1' }],
    };
    const antes = structuredClone(data);
    planejarDocumento([...PEDIDO, ...FOTOS], data);
    expect(data).toEqual(antes);
  });

  it('an array of refs: each element folds, a desconhecido one stays as it was', () => {
    const plano = planejarDocumento([{ caminho: 'produtos[]', idDe: 'produtos' }], {
      produtos: ['produtos/P1', 'P2', 'categorias/X'],
    });
    expect(plano.patch).toEqual({ produtos: ['P1', 'P2', 'categorias/X'] });
    expect(plano.observacoes[2]?.veredito).toEqual({
      tipo: 'desconhecido',
      motivo: 'colecao-inesperada',
    });
  });

  it('a blocked field is observed but never patched', () => {
    const data = {
      fotos: [{ arquivoOuterRef: 'arquivos/A1', arquivo200pxOuterRef: 'arquivos/A2' }],
    };
    const plano = planejarDocumento(FOTOS, data, new Set(['fotos[].arquivoOuterRef']));
    expect(plano.patch).toEqual({
      fotos: [{ arquivoOuterRef: 'arquivos/A1', arquivo200pxOuterRef: 'documents/arquivos/A2' }],
    });
    expect(plano.observacoes[0]?.veredito.tipo).toBe('normalizavel');

    const soBloqueado = planejarDocumento(
      FOTOS,
      data,
      new Set(['fotos[].arquivoOuterRef', 'fotos[].arquivo200pxOuterRef']),
    );
    expect(soBloqueado.patch).toEqual({});
  });

  it('a holder of the wrong shape is reported, not rewritten', () => {
    expect(planejarDocumento(FOTOS, { fotos: 'arquivos/A1' }).observacoes).toEqual([
      expect.objectContaining({ veredito: { tipo: 'desconhecido', motivo: 'nao-lista' } }),
      expect.objectContaining({ veredito: { tipo: 'desconhecido', motivo: 'nao-lista' } }),
    ]);
    const elemento = planejarDocumento(FOTOS, { fotos: ['arquivos/A1'] });
    expect(elemento.patch).toEqual({});
    expect(elemento.observacoes[0]?.veredito).toEqual({
      tipo: 'desconhecido',
      motivo: 'elemento-nao-mapa',
    });
    expect(planejarDocumento(FOTOS, {}).observacoes.map((o) => o.veredito.tipo)).toEqual([
      'ausente',
      'ausente',
    ]);
  });

  it('a parent that is not a map is reported, not read as absent', () => {
    const campos = [{ caminho: 'audio.audio' }, { caminho: 'resolucao.frete.ref' }];
    const errado = planejarDocumento(campos, {
      audio: 'arquivos/A1',
      resolucao: { frete: ['int_frete/F1'] },
    });
    expect(errado.patch).toEqual({});
    expect(errado.observacoes).toEqual([
      {
        campo: 'audio.audio',
        indice: null,
        valor: 'arquivos/A1',
        veredito: { tipo: 'desconhecido', motivo: 'pai-nao-mapa' },
      },
      {
        campo: 'resolucao.frete.ref',
        indice: null,
        valor: ['int_frete/F1'],
        veredito: { tipo: 'desconhecido', motivo: 'pai-nao-mapa' },
      },
    ]);
    // Near-miss: a null or missing parent is still just absent.
    for (const data of [{}, { audio: null, resolucao: { frete: null } }, { resolucao: null }]) {
      expect(planejarDocumento(campos, data).observacoes.map((o) => o.veredito.tipo)).toEqual([
        'ausente',
        'ausente',
      ]);
    }
  });

  it('a native reference inside an array element is normalised too', () => {
    const plano = planejarDocumento(FOTOS, { fotos: [{ arquivoOuterRef: db.doc('arquivos/A1') }] });
    expect(plano.patch).toEqual({ fotos: [{ arquivoOuterRef: 'documents/arquivos/A1' }] });
  });

  it('idempotent: re-planning the written result changes nothing', () => {
    const data = {
      vendedorPedidoOuterRef: '/usuarios/U1',
      freteInicial: { integracaoFreteOuterRef: 'int_frete/F1' },
      fotos: [{ arquivoOuterRef: 'arquivos/A1', arquivo200pxOuterRef: 'x' }],
    };
    const campos = [...PEDIDO, ...FOTOS];
    const primeiro = planejarDocumento(campos, data);
    expect(Object.keys(primeiro.patch)).toHaveLength(3);
    expect(planejarDocumento(campos, aplicar(data, primeiro.patch)).patch).toEqual({});
  });
});

describe('paraLog / rotulo', () => {
  it('turns a native reference into its path, wherever it sits', () => {
    const ref = db.doc('clientes/A');
    expect(paraLog(ref)).toEqual({ referenciaNativa: 'clientes/A' });
    expect(paraLog([{ a: ref, b: 1 }, 'x'])).toEqual([
      { a: { referenciaNativa: 'clientes/A' }, b: 1 },
      'x',
    ]);
    expect(() => JSON.stringify(paraLog({ r: ref }))).not.toThrow();
  });

  it('labels an array element by its index', () => {
    expect(rotulo('fotos[].arquivoOuterRef', 3)).toBe('fotos[3].arquivoOuterRef');
    expect(rotulo('produtos[]', 0)).toBe('produtos[0]');
    expect(rotulo('a.b', null)).toBe('a.b');
  });
});
