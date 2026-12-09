import { describe, expect, it } from 'vitest';
import { chaveDeMidia } from './arquivoRef';

describe('chaveDeMidia — the key the media editors compare refs by', () => {
  // PAR: both stored spellings of ONE arquivo are one key.
  it.each(['arquivos/p1_h', 'documents/arquivos/p1_h', '/arquivos/p1_h'])(
    'PAR: %s is the key of arquivo p1_h',
    (ref) => {
      expect(chaveDeMidia(ref)).toBe('arquivos/p1_h');
    },
  );

  // QUASE-PAR: the id is compared verbatim, and another collection or a nested
  // document is never folded onto an arquivo.
  it('QUASE-PAR: an id differing only in case stays a different key', () => {
    expect(chaveDeMidia('documents/arquivos/p1_H')).not.toBe(chaveDeMidia('arquivos/p1_h'));
  });

  it.each(['documents/outra/p1_h', 'arquivos/p1_h/sub/x', 'p1_h', ''])(
    'QUASE-PAR: %s names no arquivo, so it keeps its raw string as the key',
    (ref) => {
      expect(chaveDeMidia(ref)).toBe(ref);
      expect(chaveDeMidia(ref)).not.toBe(chaveDeMidia('arquivos/p1_h'));
    },
  );
});
