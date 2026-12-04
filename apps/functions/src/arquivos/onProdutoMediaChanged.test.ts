import { describe, expect, it } from 'vitest';

import { collectMediaArquivoIds } from './mediaMarks';

// Pure unit suite — the arquivo-id collection the trigger diffs. The mark/unmark
// I/O lives in onProdutoMediaChanged.storage.test.ts (emulator).
describe('collectMediaArquivoIds', () => {
  it('collects the arquivo ids of fotos + videos + anexos arquivoOuterRefs', () => {
    const ids = collectMediaArquivoIds({
      fotos: [{ arquivoOuterRef: 'arquivos/p_a' }, { arquivoOuterRef: 'arquivos/p_b' }],
      videos: [{ arquivoOuterRef: 'arquivos/p_v' }],
      // anexos are now product-scoped (produtos/<id>/anexos) → eagerly reaped too.
      anexos: [{ arquivoOuterRef: 'arquivos/anx1' }],
    });
    expect(ids).toEqual(new Set(['p_a', 'p_b', 'p_v', 'anx1']));
  });

  it('EQUAL pair: the canonical `documents/arquivos/<id>` form yields the same id as the bare form', () => {
    expect(
      collectMediaArquivoIds({
        fotos: [{ arquivoOuterRef: 'documents/arquivos/p_a' }],
        videos: [{ arquivoOuterRef: 'documents/arquivos/p_v' }],
        anexos: [{ arquivoOuterRef: 'documents/arquivos/anx1' }],
      }),
    ).toEqual(new Set(['p_a', 'p_v', 'anx1']));
    // Both forms of one arquivo in one owner are ONE id.
    expect(
      collectMediaArquivoIds({
        fotos: [{ arquivoOuterRef: 'arquivos/x' }, { arquivoOuterRef: 'documents/arquivos/x' }],
      }),
    ).toEqual(new Set(['x']));
  });

  it('⚠️ NEAR-MISS: another id stays distinct; another collection or a nested path names no arquivo', () => {
    expect(
      collectMediaArquivoIds({
        fotos: [
          { arquivoOuterRef: 'documents/arquivos/x' },
          { arquivoOuterRef: 'arquivos/X' },
          { arquivoOuterRef: 'documents/outra/y' },
          { arquivoOuterRef: 'arquivos/z/sub/w' },
        ],
      }),
    ).toEqual(new Set(['x', 'X']));
  });

  it('tolerates undefined data, missing/null arrays and malformed elements', () => {
    expect(collectMediaArquivoIds(undefined)).toEqual(new Set());
    expect(collectMediaArquivoIds({})).toEqual(new Set());
    expect(collectMediaArquivoIds({ fotos: null, videos: null })).toEqual(new Set());
    expect(
      collectMediaArquivoIds({
        fotos: [
          null,
          {},
          { arquivoOuterRef: '' },
          { arquivoOuterRef: 42 },
          { arquivoOuterRef: 'arquivos/ok' },
        ],
      }),
    ).toEqual(new Set(['ok']));
  });

  it('de-dups an id repeated across elements', () => {
    expect(
      collectMediaArquivoIds({
        fotos: [{ arquivoOuterRef: 'arquivos/x' }, { arquivoOuterRef: 'arquivos/x' }],
        videos: [{ arquivoOuterRef: 'arquivos/x' }],
      }),
    ).toEqual(new Set(['x']));
  });
});
