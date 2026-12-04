import { ALL_DOMAINS } from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';

import { ALVOS, COLECOES_NAO_CAMINHADAS, FORA_DE_ESCOPO } from './campos';
import { camposBloqueados, folhaDoCaminho, folhasDeRef } from './esquema';
import { camposLidos } from './transform';

/**
 * Pins the table to the schemas, both ways, so it cannot drift silently:
 * a row naming a field no schema has is dead (it reads `ausente` forever and
 * reports a clean bill of health); a ref field missing from the table is never
 * checked, and the hardening that follows this pass would reject its data.
 */

const ultimoSegmento = (caminho: string): string => caminho.split('/').at(-1) ?? '';

describe('outer-ref-formato — campos.ts ↔ the schemas', () => {
  it('target names are unique — they are the --target names', () => {
    const nomes = ALVOS.map((a) => a.colecao);
    expect(new Set(nomes).size).toBe(nomes.length);
  });

  it('every table path exists in at least one schema of its target', () => {
    const mortos = ALVOS.flatMap((a) =>
      a.campos
        .filter((c) => a.esquemas.every((e) => folhaDoCaminho(e, c.caminho) === null))
        .map((c) => `${a.colecao}: ${c.caminho}`),
    );
    expect(mortos).toEqual([]);
  });

  it('every ref leaf of a walked schema is in the table or in FORA_DE_ESCOPO', () => {
    const faltando = ALVOS.flatMap((a) => {
      const listados = new Set([
        ...a.campos.map((c) => c.caminho),
        ...FORA_DE_ESCOPO.filter((f) => f.colecao === a.colecao).map((f) => f.caminho),
      ]);
      return a.esquemas
        .flatMap((e) => folhasDeRef(e))
        .filter((f) => !listados.has(f.caminho))
        .map((f) => `${a.colecao}: ${f.caminho} (${f.tipo})`);
    });
    expect(faltando).toEqual([]);
  });

  it('every FORA_DE_ESCOPO entry still names a ref leaf of a walked target, outside the table', () => {
    for (const f of FORA_DE_ESCOPO) {
      const alvo = ALVOS.find((a) => a.colecao === f.colecao);
      expect(alvo, f.colecao).toBeDefined();
      const folhas = alvo!.esquemas.flatMap((e) => folhasDeRef(e)).map((l) => l.caminho);
      expect(folhas, `${f.colecao}: ${f.caminho}`).toContain(f.caminho);
      expect(alvo!.campos.map((c) => c.caminho)).not.toContain(f.caminho);
    }
  });

  it('every registered collection holding a ref is walked or listed as not walked', () => {
    const caminhadas = new Set(ALVOS.map((a) => a.colecao));
    const semDono = ALL_DOMAINS.filter((d) => folhasDeRef(d.schema).length > 0)
      .map((d) => d.meta.collectionPath)
      .filter((p) => !caminhadas.has(ultimoSegmento(p)) && !(p in COLECOES_NAO_CAMINHADAS));
    expect(semDono).toEqual([]);
  });

  it('COLECOES_NAO_CAMINHADAS names only registered, unwalked collections that hold a ref', () => {
    const caminhadas = new Set(ALVOS.map((a) => a.colecao));
    for (const caminho of Object.keys(COLECOES_NAO_CAMINHADAS)) {
      const dominio = ALL_DOMAINS.find((d) => d.meta.collectionPath === caminho);
      expect(dominio, caminho).toBeDefined();
      expect(folhasDeRef(dominio!.schema).length, caminho).toBeGreaterThan(0);
      expect(caminhadas.has(ultimoSegmento(caminho)), caminho).toBe(false);
    }
  });

  it('no two write keys of a target overlap — Firestore refuses conflicting update paths', () => {
    for (const a of ALVOS) {
      const chaves = camposLidos(a.campos);
      for (const x of chaves) {
        for (const y of chaves) {
          if (x !== y) expect(y.startsWith(`${x}.`), `${a.colecao}: ${x} / ${y}`).toBe(false);
        }
      }
    }
  });

  it('an ID field names a root collection, and only regras has one', () => {
    const idCampos = ALVOS.flatMap((a) =>
      a.campos.filter((c) => c.idDe !== undefined).map((c) => [a.colecao, c.caminho, c.idDe]),
    );
    expect(idCampos).toEqual([
      ['regras', 'produtos[]', 'produtos'],
      ['regras', 'categorias[]', 'categorias'],
    ]);
  });

  it('the write gate blocks exactly the fields still typed idRefSchema', () => {
    const bloqueados = ALVOS.flatMap((a) =>
      [...camposBloqueados(a)].map((c) => `${a.colecao}: ${c}`),
    ).sort();
    const aindaBare = ALVOS.flatMap((a) =>
      a.esquemas
        .flatMap((e) => folhasDeRef(e))
        .filter((f) => f.tipo === 'idRefSchema')
        .map((f) => `${a.colecao}: ${f.caminho}`),
    ).sort();
    expect(bloqueados).toEqual(aindaBare);
    // ⚠️ Today: the produto/tabMedi media refs and the two imposto refs. When
    // those schemas move to outerRefSchema (after the media readers compare by
    // id), this list empties ON ITS OWN and the pass starts writing them —
    // update the expectation in that same change.
    expect(bloqueados).toEqual([
      'imposto: impostoCategoriaOperacaoOuterRef',
      'imposto: impostoOpercaoOuterRef',
      'produtos: anexos[].arquivoOuterRef',
      'produtos: fotos[].arquivo200pxOuterRef',
      'produtos: fotos[].arquivo400pxOuterRef',
      'produtos: fotos[].arquivoJpegOuterRef',
      'produtos: fotos[].arquivoOuterRef',
      'produtos: videos[].arquivoOuterRef',
      'tabMedi: fotos[].arquivo200pxOuterRef',
      'tabMedi: fotos[].arquivo400pxOuterRef',
      'tabMedi: fotos[].arquivoJpegOuterRef',
      'tabMedi: fotos[].arquivoOuterRef',
    ]);
  });

  it('near-miss: the gate reads the LEAF, so a canonical-typed field beside a blocked one stays open', () => {
    const produtos = ALVOS.find((a) => a.colecao === 'produtos')!;
    const bloqueados = camposBloqueados(produtos);
    expect(bloqueados.has('fotos[].grupoDeVariacoesOuterRef')).toBe(false);
    expect(bloqueados.has('categoriaProdutoOuterRef')).toBe(false);
  });
});
