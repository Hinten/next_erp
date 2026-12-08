import { describe, expect, it } from 'vitest';
import {
  buildFotoRefs,
  buildOriginalFotoRef,
  deriveFotosArquivosIds,
  fotoSchema,
  type Foto,
} from './foto';

describe('buildFotoRefs', () => {
  it('builds the optimistic refs in the canonical documents/arquivos/<id> form', () => {
    expect(buildFotoRefs('p1', 'h')).toEqual({
      arquivoOuterRef: 'documents/arquivos/p1_h',
      arquivo200pxOuterRef: 'documents/arquivos/p1_h_200',
      arquivo400pxOuterRef: 'documents/arquivos/p1_h_400',
      arquivoJpegOuterRef: 'documents/arquivos/p1_h_jpeg',
    });
  });
});

describe('buildOriginalFotoRef', () => {
  it('builds an original-only ref with null derivatives (a no-resize owner)', () => {
    expect(buildOriginalFotoRef('tm1_h')).toEqual({
      arquivoOuterRef: 'documents/arquivos/tm1_h',
      arquivo200pxOuterRef: null,
      arquivo400pxOuterRef: null,
      arquivoJpegOuterRef: null,
    });
  });

  it('parses as a valid Foto and derives only the original id', () => {
    const foto = fotoSchema.parse(buildOriginalFotoRef('tm1_h'));
    expect(foto.arquivoOuterRef).toBe('documents/arquivos/tm1_h');
    expect(deriveFotosArquivosIds([foto])).toEqual(['tm1_h']);
  });
});

describe('fotoSchema', () => {
  it('parses a minimal photo (only the original ref) and defaults the rest to null', () => {
    const out = fotoSchema.parse({ arquivoOuterRef: 'documents/arquivos/p1_h' });
    expect(out.arquivo200pxOuterRef).toBeNull();
    expect(out.arquivo400pxOuterRef).toBeNull();
    expect(out.arquivoJpegOuterRef).toBeNull();
    expect(out.grupoDeVariacoesOuterRef).toBeNull();
    expect(out.variantePath).toBeNull();
  });

  it('accepts the full buildFotoRefs output as a valid Foto', () => {
    expect(fotoSchema.safeParse(buildFotoRefs('p1', 'h')).success).toBe(true);
  });

  it('NEAR-MISS: refuses a bare `arquivos/<id>` in each of the four refs — one stored form', () => {
    const canonica = buildFotoRefs('p1', 'h');
    for (const campo of Object.keys(canonica)) {
      expect(fotoSchema.safeParse({ ...canonica, [campo]: 'arquivos/p1_h' }).success, campo).toBe(
        false,
      );
    }
  });

  it('requires a non-empty arquivoOuterRef', () => {
    expect(fotoSchema.safeParse({}).success).toBe(false);
    expect(fotoSchema.safeParse({ arquivoOuterRef: '' }).success).toBe(false);
  });

  it('passes through extra fields the migrated corpus may carry', () => {
    const out = fotoSchema.parse({
      arquivoOuterRef: 'documents/arquivos/p1_h',
      variantePath: 'grupos/g1/variacoes/v1',
      legado: 123,
    }) as Record<string, unknown>;
    expect(out.variantePath).toBe('grupos/g1/variacoes/v1');
    expect(out.legado).toBe(123);
  });
});

describe('deriveFotosArquivosIds', () => {
  it('collects the bare original + 200px + 400px ids (Flutter wire shape), deduped', () => {
    const ids = deriveFotosArquivosIds([
      fotoSchema.parse(buildFotoRefs('p1', 'h1')),
      fotoSchema.parse(buildFotoRefs('p1', 'h2')),
    ]);
    // jpeg is intentionally excluded; each ref is reduced to its bare id.
    expect(ids).toEqual(['p1_h1', 'p1_h1_200', 'p1_h1_400', 'p1_h2', 'p1_h2_200', 'p1_h2_400']);
  });

  it('skips missing derivative refs (resize not finished) and an empty list', () => {
    expect(
      deriveFotosArquivosIds([fotoSchema.parse({ arquivoOuterRef: 'documents/arquivos/p1_h' })]),
    ).toEqual(['p1_h']);
    expect(deriveFotosArquivosIds([])).toEqual([]);
    expect(deriveFotosArquivosIds(null)).toEqual([]);
  });

  it('rejects a derivative ref that strips to an empty id (strict outerRefSchema)', () => {
    expect(
      fotoSchema.safeParse({
        arquivoOuterRef: 'documents/arquivos/p1_h',
        arquivo200pxOuterRef: 'documents/arquivos/',
      }).success,
    ).toBe(false);
  });

  it('skips a malformed derivative ref at runtime (defensive, non-schema data)', () => {
    const foto = {
      arquivoOuterRef: 'arquivos/p1_h',
      arquivo200pxOuterRef: 'arquivos/',
    } as unknown as Foto;
    expect(deriveFotosArquivosIds([foto])).toEqual(['p1_h']);
  });

  it('EQUAL pair: a canonical `documents/arquivos/<id>` ref yields the bare id and dedupes with the bare form', () => {
    const canonica = {
      arquivoOuterRef: 'documents/arquivos/p1_h',
      arquivo200pxOuterRef: 'documents/arquivos/p1_h_200',
      arquivo400pxOuterRef: 'documents/arquivos/p1_h_400',
    } as unknown as Foto;
    expect(deriveFotosArquivosIds([canonica])).toEqual(['p1_h', 'p1_h_200', 'p1_h_400']);
    expect(
      deriveFotosArquivosIds([
        fotoSchema.parse({ arquivoOuterRef: 'documents/arquivos/p1_h' }),
        { arquivoOuterRef: 'arquivos/p1_h' } as unknown as Foto,
      ]),
    ).toEqual(['p1_h']);
  });

  it('⚠️ NEAR-MISS: another id stays distinct, and a ref naming no single arquivo contributes nothing', () => {
    const fotos = [
      { arquivoOuterRef: 'documents/arquivos/p1_h' },
      { arquivoOuterRef: 'arquivos/p1_H' },
      { arquivoOuterRef: 'documents/outra/p1_x' },
      { arquivoOuterRef: 'arquivos/p1_y/sub/z' },
    ] as unknown as Foto[];
    expect(deriveFotosArquivosIds(fotos)).toEqual(['p1_h', 'p1_H']);
  });
});
