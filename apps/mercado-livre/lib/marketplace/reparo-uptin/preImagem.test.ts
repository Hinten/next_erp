import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DocumentReference, Firestore, GeoPoint, Timestamp } from 'firebase-admin/firestore';
import { integracaoCollection } from '@delfrance/data/admin/collections';

import { abrirEvidencia, lerEvidencia, nomeDaEvidencia } from './jsonl';
import { codificar, decodificar } from './preImagem';

/** An offline client: `doc()` builds real references and never touches the network. */
const db = new Firestore({ projectId: 'demo-reparo-uptin', databaseId: 'default' });

describe('the pre-image codec', () => {
  it('round-trips the types plain JSON loses', () => {
    const ref = integracaoCollection.docRef(db, {}, 'conta');
    const original = {
      ultimaModificacao: 1_800_000_000_000,
      criado: new Timestamp(1_700_000_000, 123_000_000),
      conta: ref,
      lugar: new GeoPoint(-23.5, -46.6),
      bytes: Buffer.from([1, 2, 3]),
      lista: [new Timestamp(1, 2), { aninhado: ref }],
      nulo: null,
      infinito: Number.POSITIVE_INFINITY,
    };
    const json = JSON.parse(JSON.stringify(codificar(original))) as unknown;
    const volta = decodificar(json, db) as Record<string, unknown>;
    expect(volta.ultimaModificacao).toBe(1_800_000_000_000);
    expect((volta.criado as Timestamp).isEqual(original.criado)).toBe(true);
    expect(volta.conta).toBeInstanceOf(DocumentReference);
    expect((volta.conta as DocumentReference).path).toBe('integracao/conta');
    expect((volta.lugar as GeoPoint).isEqual(original.lugar)).toBe(true);
    expect(Buffer.from(volta.bytes as Uint8Array)).toEqual(original.bytes);
    expect(((volta.lista as unknown[])[0] as Timestamp).isEqual(new Timestamp(1, 2))).toBe(true);
    expect(volta.nulo).toBeNull();
    expect(volta.infinito).toBe(Number.POSITIVE_INFINITY);
  });

  it('a stored map that has its own __tipo key comes back as that map, not a tag', () => {
    const original = { campo: { __tipo: 'ref', path: 'x/y' } };
    const volta = decodificar(JSON.parse(JSON.stringify(codificar(original))), db);
    expect(volta).toEqual(original);
  });
});

describe('the evidence file', () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it('is named per phase, marks a dry-run, and never reuses a file', () => {
    const agora = new Date('2026-12-02T12:00:00.000Z');
    expect(nomeDaEvidencia({ fase: 'censo', apply: false, agora })).toBe(
      '2026-12-02T12-00-00-000Z-reparo-uptin-censo-dryrun.jsonl',
    );
    expect(nomeDaEvidencia({ fase: 'reparar', apply: true, agora, sufixo: 'preimagens' })).toBe(
      '2026-12-02T12-00-00-000Z-reparo-uptin-reparar-preimagens.jsonl',
    );
    dir = mkdtempSync(join(tmpdir(), 'reparo-uptin-'));
    abrirEvidencia({ outDir: dir, fase: 'censo', apply: false, agora }).concluir({});
    expect(() => abrirEvidencia({ outDir: dir!, fase: 'censo', apply: false, agora })).toThrow();
  });

  it('ends with concluido or aborted, and reads back line by line', () => {
    dir = mkdtempSync(join(tmpdir(), 'reparo-uptin-'));
    const ok = abrirEvidencia({ outDir: dir, fase: 'censo', apply: false, agora: new Date(1) });
    ok.escrever({ kind: 'unidade', n: 1 });
    ok.concluir({ unidades: 1 });
    expect(lerEvidencia(ok.caminho)).toEqual([
      { kind: 'unidade', n: 1 },
      { kind: 'concluido', unidades: 1 },
    ]);
    const falhou = abrirEvidencia({
      outDir: dir,
      fase: 'reparar',
      apply: true,
      agora: new Date(2),
    });
    falhou.abortar(new RangeError('x'), { reparados: 0 });
    expect(readFileSync(falhou.caminho, 'utf-8')).toContain('"kind":"aborted"');
    expect(() => falhou.escrever({})).toThrow();
  });
});
