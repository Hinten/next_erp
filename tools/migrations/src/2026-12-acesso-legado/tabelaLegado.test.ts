import { describe, expect, it } from 'vitest';
import { PERM } from '@delfrance/auth';
import { ALL_DOMAINS } from '@delfrance/schemas';
import { LEGACY_PERM_CODES, legacyCode } from './tabelaLegado';

describe('LEGACY_PERM_CODES', () => {
  it('has one row per legacy code', () => {
    const codes = LEGACY_PERM_CODES.map((r) => r.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('names only real PERM domains', () => {
    for (const row of LEGACY_PERM_CODES) {
      if (row.domain !== null) expect(Object.keys(PERM), row.code).toContain(row.domain);
    }
  });

  it('justifies every row the registry cannot check', () => {
    for (const row of LEGACY_PERM_CODES) {
      if (row.registeredPath === undefined) expect(row.nota, row.code).toBeTruthy();
    }
  });

  // The table is only as good as its agreement with the generated ruleset: a
  // grant must land on the bits the rules demand for the SAME collection.
  it('matches the domain the registry gates each still-registered collection with', () => {
    const porCaminho = new Map(ALL_DOMAINS.map((d) => [d.meta.collectionPath, d.meta]));
    for (const row of LEGACY_PERM_CODES) {
      if (row.registeredPath === undefined) continue;
      const meta = porCaminho.get(row.registeredPath);
      expect(meta, `${row.code}: ${row.registeredPath} is no longer registered`).toBeDefined();
      expect(row.registeredPath.replace(/\{[^}]+\}/g, '*'), row.code).toBe(row.legacyPath);
      const bits: { read: bigint; write: bigint; delete?: bigint } = PERM[row.domain!];
      expect(meta!.permissions.read, row.code).toBe(bits.read);
      expect(meta!.permissions.write, row.code).toBe(bits.write);
      // `null` = nobody deletes (`filiais`); the grant then buys nothing there.
      if (meta!.permissions.delete != null) {
        expect(meta!.permissions.delete, row.code).toBe(bits.delete ?? bits.write);
      }
    }
  });

  it('never maps an incident code to incidenteResolucao (that is #1234)', () => {
    expect(LEGACY_PERM_CODES.some((r) => r.domain === 'incidenteResolucao')).toBe(false);
    expect(legacyCode('p4')?.domain).toBe('pedido');
  });

  it('looks codes up exactly', () => {
    expect(legacyCode('p8')?.domain).toBe('pedido');
    expect(legacyCode('P8')).toBeUndefined();
    expect(legacyCode('p8 ')).toBeUndefined();
  });
});
