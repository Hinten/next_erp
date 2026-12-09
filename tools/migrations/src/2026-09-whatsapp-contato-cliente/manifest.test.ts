import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';
import { ManifestReader, manifestLines } from './manifest';
import { readManifest, writeManifest } from './migrate';
import {
  fingerprint,
  fingerprintStreamed,
  planWhatsappMigration,
  type SourceDocument,
} from './transform';

const docs: SourceDocument[] = [
  { path: 'integracao/i', data: { tipo: INTEGRACAO_TIPO.whatsapp } },
  { path: 'clientes/c', data: { nome: 'Ç', unknown: { keep: '01' } } },
  ...['a', 'z'].map((id) => ({
    path: `chat/${id}`,
    data: {
      origem: 'whatsapp',
      sender_id: '5511888888888_5511999998888',
      clienteOuterRef: 'clientes/c',
      integracaoOuterRef: 'integracao/i',
      t: { $whatsappMigrationValue: 'timestamp', seconds: 1, nanoseconds: 2 },
    },
  })),
  { path: 'chat/z/mensagem/x', data: { estadoEnvio: 7, tipo: 'c', conteudo: 'oi', mid: 'wa.1' } },
  { path: 'chat/z/unknown/x/nested/y', data: { untouched: { a: [1, '01', null] } } },
];
const plan = planWhatsappMigration('p', docs);
const roundTrip = (lines: Iterable<string>) => {
  const reader = new ManifestReader();
  for (const line of lines) reader.add(line);
  return reader.finish();
};

const dir = mkdtempSync(join(tmpdir(), 'wa-manifest-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('JSONL manifest (finding #36)', () => {
  it('round-trips to an identical plan with the same streamed fingerprint', () => {
    const fp = fingerprintStreamed(plan);
    expect(fp).toBe(fingerprint(plan));
    const back = roundTrip(manifestLines(plan, fp));
    expect(back.fingerprint).toBe(fp);
    expect(back.plan).toEqual(plan);
    expect(fingerprintStreamed(back.plan)).toBe(fp);
  });
  it('keeps what each rule decided, and refuses a rule it does not know', () => {
    const orphan = { path: 'chat/n', data: { ...docs[2]!.data, clienteOuterRef: null } };
    const ruled = planWhatsappMigration('p', [...docs, orphan], {}, { maxSemCliente: 1 });
    expect(ruled.rules).toHaveLength(1);
    const lines = [...manifestLines(ruled, 'f')];
    expect(roundTrip(lines).plan).toEqual(ruled);
    const foreign = JSON.stringify({ kind: 'rule', rule: 'outra', path: 'chat/n', detail: 'x' });
    expect(() => roundTrip([...lines, foreign])).toThrow('linha');
  });
  it('carries no inventoried document data, only its fingerprint', () => {
    const text = [...manifestLines(plan, 'f')].join('\n');
    // clientes/c is rewritten (telefoneGerenciado) so its AFTER is in the file;
    // the untouched integracao root is only a hash.
    expect(text).toContain(`"path":"integracao/i","fingerprint":"${fingerprint(docs[0]!.data)}"`);
    expect(text).not.toContain('"tipo":6');
  });
  it('refuses a v1 (indented JSON) manifest, a missing header and a foreign record', () => {
    const v1 = JSON.stringify({ fingerprint: 'x', plan: { ...plan, version: 1 } }, null, 2);
    expect(() => roundTrip(v1.split('\n'))).toThrow('formato antigo');
    expect(() => roundTrip([JSON.stringify({ fingerprint: 'x', plan })])).toThrow(
      'outra versão/formato',
    );
    expect(() => roundTrip([])).toThrow('sem cabeçalho');
    const lines = [...manifestLines(plan, 'f')];
    expect(() => roundTrip([...lines, '{"kind":"surprise"}'])).toThrow('linha');
    const header = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(() => roundTrip([JSON.stringify({ ...header, version: 1 }), ...lines.slice(1)])).toThrow(
      'outra versão/formato',
    );
  });
  it('writes through a stream, refuses to overwrite, and reads back verified', async () => {
    const path = join(dir, 'm.jsonl');
    const fp = fingerprintStreamed(plan);
    await writeManifest(path, plan, fp);
    await expect(writeManifest(path, plan, fp)).rejects.toMatchObject({ code: 'EEXIST' });
    const back = await readManifest(path, 'p');
    expect(back.fingerprint).toBe(fp);
    expect(back.plan).toEqual(plan);
    await expect(readManifest(path, 'other-project')).rejects.toThrow('outra versão/projeto');
  });
  it('a one-field edit to a written manifest fails the fingerprint check', async () => {
    const path = join(dir, 'edited.jsonl');
    await writeManifest(path, plan, fingerprintStreamed(plan));
    const edited = readFileSync(path, 'utf8').replace('"conteudo":"oi"', '"conteudo":"0i"');
    expect(edited).not.toBe(readFileSync(path, 'utf8'));
    const tampered = join(dir, 'tampered.jsonl');
    writeFileSync(tampered, edited);
    await expect(readManifest(tampered, 'p')).rejects.toThrow('Fingerprint do manifesto');
  });
});
