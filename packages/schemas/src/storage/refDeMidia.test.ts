import { describe, expect, it } from 'vitest';
import { buildFotoRefs, buildFotoRefsFromArquivoId, buildOriginalFotoRef } from './foto';
import { arquivoIdDaRefDeMidia } from './refDeMidia';

describe('arquivoIdDaRefDeMidia', () => {
  it('EQUAL pair: `arquivos/<id>` ≡ `documents/arquivos/<id>` name the SAME arquivo', () => {
    expect(arquivoIdDaRefDeMidia('arquivos/p1_h')).toBe('p1_h');
    expect(arquivoIdDaRefDeMidia('documents/arquivos/p1_h')).toBe('p1_h');
    expect(arquivoIdDaRefDeMidia('arquivos/p1_h')).toBe(
      arquivoIdDaRefDeMidia('documents/arquivos/p1_h'),
    );
  });

  it('EQUAL pair: the separators `toOuterRefOrNull` tolerates name the same arquivo', () => {
    expect(arquivoIdDaRefDeMidia('/arquivos/p1_h')).toBe('p1_h');
    expect(arquivoIdDaRefDeMidia('/documents/arquivos/p1_h/')).toBe('p1_h');
  });

  it('EQUAL pair: every builder ref, canonical or bare, reads back to the id it was built from', () => {
    const refs = [
      ...Object.values(buildFotoRefs('p1', 'h')),
      ...Object.values(buildFotoRefsFromArquivoId('tm1_h')),
      buildOriginalFotoRef('tm1_h').arquivoOuterRef,
    ].filter((r): r is string => typeof r === 'string');
    for (const ref of refs) {
      expect(ref).toMatch(/^documents\/arquivos\/[^/]+$/);
      const id = ref.slice('documents/arquivos/'.length);
      expect(arquivoIdDaRefDeMidia(ref)).toBe(id);
      expect(arquivoIdDaRefDeMidia(`arquivos/${id}`)).toBe(id);
    }
  });

  it('⚠️ NEAR-MISS: the id is never folded — case, padding and a longer id stay DISTINCT', () => {
    expect(arquivoIdDaRefDeMidia('arquivos/x')).toBe('x');
    expect(arquivoIdDaRefDeMidia('arquivos/x')).not.toBe(arquivoIdDaRefDeMidia('arquivos/X'));
    expect(arquivoIdDaRefDeMidia('documents/arquivos/X ')).toBe('X ');
    expect(arquivoIdDaRefDeMidia('arquivos/XY')).not.toBe(arquivoIdDaRefDeMidia('arquivos/X'));
  });

  it.each([
    ['another collection (canonical)', 'documents/outra/X'],
    ['another collection (bare)', 'outra/X'],
    ['a lookalike collection', 'arquivos_x/X'],
    ['a nested doc under the arquivo', 'arquivos/X/sub/Y'],
    ['a nested doc under the arquivo (canonical)', 'documents/arquivos/X/sub/Y'],
    ['an arquivos subcollection of another doc', 'produtos/p/arquivos/X'],
    ['the bare collection', 'arquivos'],
    ['the bare collection with a slash', 'arquivos/'],
    ['a naked id', 'X'],
    ['the relative name `.`', 'arquivos/.'],
    ['the relative name `..`', 'documents/arquivos/..'],
    ['an empty string', ''],
  ])('⚠️ NEAR-MISS: %s names NO arquivo ⇒ null', (_caso, ref) => {
    expect(arquivoIdDaRefDeMidia(ref)).toBeNull();
  });

  it.each([null, undefined, 42, {}, ['arquivos/X']])(
    '⚠️ NEAR-MISS: a non-string (%j) names NO arquivo ⇒ null',
    (ref) => {
      expect(arquivoIdDaRefDeMidia(ref)).toBeNull();
    },
  );
});
