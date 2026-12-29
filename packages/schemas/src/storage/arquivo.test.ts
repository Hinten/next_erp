import { nowMicros } from '@delfrance/core/datetime';
import { describe, expect, it } from 'vitest';
import { arquivoMeta, arquivoSchema, filetypeFromMime, normalizeContentType } from './arquivo';
import { ARQUIVO_ACESSO, ARQUIVO_ACESSO_FIELD } from './arquivoAcesso';

describe('normalizeContentType', () => {
  it('strips params, trims and lowercases', () => {
    expect(normalizeContentType('text/plain; charset=utf-8')).toBe('text/plain');
    expect(normalizeContentType('Image/PNG')).toBe('image/png');
    expect(normalizeContentType('image/jpeg ; charset=binary')).toBe('image/jpeg');
  });
});

describe('filetypeFromMime', () => {
  it('buckets common MIME types like the Flutter FILETYPE.fromMime', () => {
    expect(filetypeFromMime('image/png')).toBe('image');
    expect(filetypeFromMime('image/webp')).toBe('image');
    expect(filetypeFromMime('video/mp4')).toBe('video');
    expect(filetypeFromMime('audio/mpeg')).toBe('audio');
    expect(filetypeFromMime('text/plain')).toBe('txt');
    expect(filetypeFromMime('text/html')).toBe('html');
    expect(filetypeFromMime('application/pdf')).toBe('document');
    expect(filetypeFromMime('application/zip')).toBe('application');
    expect(filetypeFromMime('font/woff2')).toBe('fallback');
  });

  it('tolerates full Content-Type headers (params + casing)', () => {
    expect(filetypeFromMime('text/plain; charset=utf-8')).toBe('txt');
    expect(filetypeFromMime('application/pdf; qs=0.9')).toBe('document');
    expect(filetypeFromMime('Image/PNG; charset=binary')).toBe('image');
  });
});

describe('arquivoSchema', () => {
  it('parses a minimal doc and applies defaults', () => {
    const out = arquivoSchema.parse({ filetype: 'image', filename: 'abc.jpeg' });
    expect(out.filepath).toBeNull();
    expect(out.originalFilename).toBeNull();
    expect(out.contentType).toBeNull();
    expect(out.url).toBeNull();
    expect(out.externalIds).toEqual([]);
    // resizeState defaults null — only product-image originals set 'pending'.
    expect(out.resizeState).toBeNull();
    // uploadState defaults null — create-first uploads set 'pending'.
    expect(out.uploadState).toBeNull();
  });

  it('accepts the uploadState marker', () => {
    expect(
      arquivoSchema.parse({ filetype: 'image', filename: 'a.png', uploadState: 'pending' })
        .uploadState,
    ).toBe('pending');
    expect(
      arquivoSchema.parse({ filetype: 'image', filename: 'a.png', uploadState: 'finalized' })
        .uploadState,
    ).toBe('finalized');
    expect(
      arquivoSchema.safeParse({ filetype: 'image', filename: 'a.png', uploadState: 'nope' })
        .success,
    ).toBe(false);
  });

  it('accepts the resizeState marker', () => {
    expect(
      arquivoSchema.parse({ filetype: 'image', filename: 'a.png', resizeState: 'pending' })
        .resizeState,
    ).toBe('pending');
    expect(
      arquivoSchema.parse({ filetype: 'image', filename: 'a.png', resizeState: 'done' })
        .resizeState,
    ).toBe('done');
    // An original sharp cannot decode leaves the sweep's queue as 'failed'.
    expect(
      arquivoSchema.parse({ filetype: 'image', filename: 'a.heic', resizeState: 'failed' })
        .resizeState,
    ).toBe('failed');
    expect(
      arquivoSchema.safeParse({ filetype: 'image', filename: 'a.png', resizeState: 'nope' })
        .success,
    ).toBe(false);
  });

  it('rejects an unknown filetype and an empty filename', () => {
    expect(arquivoSchema.safeParse({ filetype: 'nope', filename: 'a' }).success).toBe(false);
    expect(arquivoSchema.safeParse({ filetype: 'image', filename: '' }).success).toBe(false);
  });

  // `createTime` is one of the keys the migrated corpus carries and this repo
  // does not model. The writer that stamped it is gone (there is no dual run —
  // root `CLAUDE.md` rule 8); the DATA arrives anyway, so `.passthrough()` has
  // to keep it or a round-trip through the schema would drop it on the next save.
  it('passes through fields the migrated corpus carries that we do not model', () => {
    const out = arquivoSchema.parse({
      filetype: 'image',
      filename: 'abc.jpeg',
      createTime: '2026-06-08T00:00:00.000Z',
    }) as Record<string, unknown>;
    expect(out.createTime).toBe('2026-06-08T00:00:00.000Z');
  });

  it('accepts externalIds and criadoEm (microseconds, tolerant of legacy ISO)', () => {
    const out = arquivoSchema.parse({
      filetype: 'image',
      filename: 'abc.jpeg',
      criadoEm: 1_700_000_000_000_000, // µs since epoch
      externalIds: [{ externalId: 'X1', integracaoPath: 'integracoes/abc' }],
    });
    expect(out.criadoEm).toBe(1_700_000_000_000_000);
    expect(out.externalIds[0]?.externalId).toBe('X1');

    // Legacy ISO-string criadoEm is coerced to microseconds on read.
    const legacy = arquivoSchema.parse({
      filetype: 'image',
      filename: 'abc.jpeg',
      criadoEm: '2026-06-08T00:00:00.000Z',
    });
    expect(legacy.criadoEm).toBe(Date.parse('2026-06-08T00:00:00.000Z') * 1000);
  });

  it('defaults criadoEm to nowMicros() when omitted (required, not nullable)', () => {
    const before = nowMicros();
    const out = arquivoSchema.parse({ filetype: 'image', filename: 'abc.jpeg' });
    expect(typeof out.criadoEm).toBe('number');
    expect(out.criadoEm).toBeGreaterThanOrEqual(before);
  });

  it('keeps a derivative pixel size, and accepts null', () => {
    const out = arquivoSchema.parse({
      filetype: 'image',
      filename: 'abc_jpeg.jpeg',
      larguraPx: 1200,
      alturaPx: 800,
    });
    expect(out.larguraPx).toBe(1200);
    expect(out.alturaPx).toBe(800);

    const nulls = arquivoSchema.parse({
      filetype: 'image',
      filename: 'abc_jpeg.jpeg',
      larguraPx: null,
      alturaPx: null,
    });
    expect(nulls.larguraPx).toBeNull();
    expect(nulls.alturaPx).toBeNull();
  });

  // Every other writer (browser upload, marketplace imports) full-parses its doc
  // without these keys. `.optional()` keeps them ABSENT there; a `.default(null)`
  // would make each of those writers start storing two null keys.
  it('leaves the pixel size keys absent when the doc has none', () => {
    const out = arquivoSchema.parse({ filetype: 'image', filename: 'abc.jpeg' });
    expect('larguraPx' in out).toBe(false);
    expect('alturaPx' in out).toBe(false);
  });

  it.each([
    ['zero', 0],
    ['negative', -1],
    ['fractional', 1200.5],
    ['a numeric string', '1200'],
    ['above the safe integer range', 2 ** 53],
  ])('refuses a pixel size that is %s', (_label, value) => {
    for (const key of ['larguraPx', 'alturaPx']) {
      const doc = { filetype: 'image', filename: 'abc_jpeg.jpeg', [key]: value };
      expect(arquivoSchema.safeParse(doc).success, key).toBe(false);
    }
  });

  // Near-misses of the refusals above: the smallest and the largest valid size, on each key.
  it.each([
    ['1', 1],
    ['the largest safe integer', 2 ** 53 - 1],
  ])('accepts a pixel size of %s on either key', (_label, value) => {
    for (const key of ['larguraPx', 'alturaPx'] as const) {
      const out = arquivoSchema.parse({
        filetype: 'image',
        filename: 'abc_jpeg.jpeg',
        [key]: value,
      });
      expect(out[key], key).toBe(value);
    }
  });
});

describe('arquivoSchema — the server-only acesso marker', () => {
  const base = { filetype: 'image', filename: 'abc.jpeg' };

  it('keeps the marker a stored record carries, and accepts null', () => {
    const stamped = arquivoSchema.parse({ ...base, [ARQUIVO_ACESSO_FIELD]: 'mensagem' });
    expect(stamped.acesso).toBe(ARQUIVO_ACESSO.mensagem);
    // A read-then-save round trip writes back what it read: the key survives a
    // second parse, so a full overwrite of a stamped record does not remove it.
    expect(arquivoSchema.parse(stamped).acesso).toBe(ARQUIVO_ACESSO.mensagem);
    expect(arquivoSchema.parse({ ...base, acesso: null }).acesso).toBeNull();
  });

  // Every client writer full-parses its document without this key. `.optional()`
  // keeps it ABSENT there; a `.default(null)` would make each of them store it.
  it('leaves the key absent when the doc has none', () => {
    expect(ARQUIVO_ACESSO_FIELD in arquivoSchema.parse(base)).toBe(false);
  });

  // Near-misses of the one accepted value: nothing is folded.
  it.each([
    ['another case', 'Mensagem'],
    ['padded', 'mensagem '],
    ['empty', ''],
    ['a value the classifier does not know', 'publico'],
    ['a boolean', true],
    ['a number', 1],
  ])('refuses a marker that is %s', (_label, value) => {
    expect(arquivoSchema.safeParse({ ...base, [ARQUIVO_ACESSO_FIELD]: value }).success).toBe(false);
  });
});

describe('arquivoMeta', () => {
  it('targets the arquivos collection with the new byte-80 perms', () => {
    expect(arquivoMeta.collectionPath).toBe('arquivos');
    expect(arquivoMeta.permissions.read).toBe(1n << 80n);
    expect(arquivoMeta.permissions.write).toBe(1n << 81n);
    expect(arquivoMeta.permissions.delete).toBe(1n << 82n);
  });

  // The generated read rule of `arquivos` depends on the marker, so the rules
  // must refuse every client write of it. Pinned by name AND by value: a rename
  // of the constant that forgets the meta would otherwise guard a dead key.
  it('declares the acesso marker as the only server-owned field', () => {
    expect(arquivoMeta.serverOwnedFields).toEqual([ARQUIVO_ACESSO_FIELD]);
    expect(arquivoMeta.serverOwnedFields).toEqual(['acesso']);
    // Near-miss: the fields a client does write stay out of the list.
    for (const campo of ['filepath', 'filename', 'url', 'resizeState', 'uploadState']) {
      expect(arquivoMeta.serverOwnedFields).not.toContain(campo);
    }
  });

  it('the schema models every server-owned field', () => {
    for (const campo of arquivoMeta.serverOwnedFields ?? []) {
      expect(Object.keys(arquivoSchema.shape)).toContain(campo);
    }
  });
});
