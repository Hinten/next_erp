import { ALL_DOMAINS } from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';

import { ALVOS, COLECOES_NAO_CAMINHADAS, FORA_DE_ESCOPO, SO_NO_LEGADO } from './campos';
import { camposBloqueados, folhaDoCaminho, folhasDeRef } from './esquema';
import { lerCaminho } from './transform';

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

  it('every table path exists in at least one schema of its target, or is SO_NO_LEGADO', () => {
    const mortos = ALVOS.flatMap((a) =>
      a.campos
        .filter((c) => a.esquemas.every((e) => folhaDoCaminho(e, c.caminho) === null))
        .map((c) => `${a.colecao}: ${c.caminho}`),
    );
    expect(mortos).toEqual(SO_NO_LEGADO);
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
      const chaves = [...new Set(a.campos.map((c) => lerCaminho(c.caminho).ate.join('.')))];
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

  it('the write gate blocks no field: every schema accepts the canonical form', () => {
    const bloqueados = ALVOS.flatMap((a) =>
      [...camposBloqueados(a)].map((c) => `${a.colecao}: ${c}`),
    );
    expect(bloqueados).toEqual([]);
  });

  it('near-miss: the gate still closes on a leaf that refuses the canonical sample, and only on it', () => {
    // As an ID field its sample is a bare id, which `outerRefSchema` refuses.
    const produtos = ALVOS.find((a) => a.colecao === 'produtos')!;
    const bloqueados = camposBloqueados({
      esquemas: produtos.esquemas,
      campos: [
        { caminho: 'fotos[].arquivoOuterRef', idDe: 'arquivos' },
        { caminho: 'fotos[].grupoDeVariacoesOuterRef' },
        { caminho: 'categoriaProdutoOuterRef' },
      ],
    });
    expect([...bloqueados]).toEqual(['fotos[].arquivoOuterRef']);
  });
});
