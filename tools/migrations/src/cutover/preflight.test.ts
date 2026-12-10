import { describe, expect, it } from 'vitest';
import {
  checarBancoLegado,
  checarBancoNovo,
  checarContasFirebase,
  checarContasGcloud,
  checarEmulador,
  checarEspaco,
  checarGit,
  checarIndices,
  checarNode,
  checarPnpm,
  checarServiceAccount,
} from './preflight';

describe('preflight evaluators', () => {
  it('node and pnpm', () => {
    expect(checarNode('24.11.0').nivel).toBe('ok');
    expect(checarNode('22.3.0').nivel).toBe('falha');
    expect(checarPnpm('11.29.0\n', 'pnpm@11.29.0').nivel).toBe('ok');
    expect(checarPnpm('11.28.0', 'pnpm@11.29.0+sha512.abc').nivel).toBe('falha');
  });
  it('git: off main or dirty is a warning, never silent', () => {
    expect(checarGit('abc\n', 'abc\n', '').map((r) => r.nivel)).toEqual(['ok', 'ok']);
    expect(checarGit('abc', 'def', ' M x.ts\n').map((r) => r.nivel)).toEqual(['aviso', 'aviso']);
  });
  it('accounts in gcloud and firebase', () => {
    expect(checarContasGcloud([{ account: 'a@x' }, { account: 'b@x' }], ['a@x', 'b@x']).nivel).toBe(
      'ok',
    );
    expect(checarContasGcloud([{ account: 'a@x' }], ['a@x', 'b@x']).detalhe).toContain('b@x');
    expect(checarContasGcloud(null, ['a@x']).nivel).toBe('falha');
    expect(checarContasFirebase('Logged in as a@x\nb@x', ['a@x', 'b@x']).nivel).toBe('ok');
    expect(checarContasFirebase('Logged in as a@x', ['a@x', 'b@x']).nivel).toBe('falha');
  });
  it('the service account must belong to the NEW project', () => {
    expect(checarServiceAccount('{"project_id":"novo","client_email":"x"}', 'novo').nivel).toBe(
      'ok',
    );
    expect(
      checarServiceAccount('{"project_id":"staging","client_email":"x"}', 'novo').detalhe,
    ).toContain('staging');
    expect(checarServiceAccount('não json', 'novo').nivel).toBe('falha');
  });
  it('the new database must be Enterprise', () => {
    expect(
      checarBancoNovo({
        name: 'p/d/default',
        type: 'FIRESTORE_NATIVE',
        databaseEdition: 'ENTERPRISE',
      }).nivel,
    ).toBe('ok');
    expect(checarBancoNovo({ type: 'FIRESTORE_NATIVE', databaseEdition: 'STANDARD' }).nivel).toBe(
      'falha',
    );
    expect(checarBancoNovo({ type: 'FIRESTORE_NATIVE' }).nivel).toBe('aviso');
    expect(checarBancoNovo(null).nivel).toBe('falha');
  });
  it('indexes: fewer than declared or not READY fails; more warns', () => {
    const prontos = (n: number): Array<{ state: string }> =>
      Array.from({ length: n }, () => ({ state: 'READY' }));
    expect(checarIndices(prontos(3), 3).nivel).toBe('ok');
    expect(checarIndices(prontos(2), 3).nivel).toBe('falha');
    expect(checarIndices([...prontos(2), { state: 'CREATING' }], 3).nivel).toBe('falha');
    expect(checarIndices(prontos(4), 3).nivel).toBe('aviso');
  });
  it('the legacy database id must exist (the guide exported "(default)", ADR 0013 says "default")', () => {
    const lista = [{ name: 'projects/l/databases/(default)' }];
    expect(checarBancoLegado(lista, '(default)').nivel).toBe('ok');
    expect(checarBancoLegado(lista, 'default').nivel).toBe('falha');
  });
  it('disk and emulator variables', () => {
    expect(checarEspaco(50 * 1024 ** 3).nivel).toBe('ok');
    expect(checarEspaco(5 * 1024 ** 3).nivel).toBe('aviso');
    expect(checarEmulador({}).nivel).toBe('ok');
    expect(checarEmulador({ FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }).nivel).toBe('falha');
    expect(checarEmulador({ FIRESTORE_EMULATOR_HOST: '' }).nivel).toBe('ok');
  });
});
