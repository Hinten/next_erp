import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Registro } from './registro';

const dir = mkdtempSync(join(tmpdir(), 'wa-registro-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('buffered JSONL log', () => {
  it('holds lines until a flush, then writes them whole and in order', () => {
    const path = join(dir, 'a.jsonl');
    const registro = new Registro(path);
    registro.add({ path: 'ção', n: 1 });
    expect(readFileSync(path, 'utf8')).toBe('');
    registro.flush();
    expect(readFileSync(path, 'utf8')).toBe('{"path":"ção","n":1}\n');
    registro.add({ n: 2 });
    registro.close();
    expect(readFileSync(path, 'utf8')).toBe('{"path":"ção","n":1}\n{"n":2}\n');
  });
  it('writes on its own once the buffer is full', () => {
    const path = join(dir, 'b.jsonl');
    const registro = new Registro(path);
    const full = { text: 'x'.repeat(64 * 1024) };
    registro.add(full);
    expect(readFileSync(path, 'utf8')).toBe(`${JSON.stringify(full)}\n`);
    registro.close();
  });
});
