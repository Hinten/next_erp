import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chamarCallable } from '@/lib/firebase/callable';
import { checkedCallback, consoleApi } from './console';

vi.mock('@/lib/firebase/callable', async (original) => ({
  ...(await original<typeof import('@/lib/firebase/callable')>()),
  chamarCallable: vi.fn(),
}));

describe('a staged file', () => {
  const call = vi.mocked(chamarCallable);
  const answer = (partes: string[], contentType = 'application/pdf') =>
    call.mockImplementation((_name, data, schema) =>
      Promise.resolve(
        schema.parse({
          base64: btoa(partes[(data as { parte: number }).parte]!),
          contentType,
          partes: partes.length,
        }),
      ),
    );
  // Returned from the hook, the mock would be run as its cleanup.
  beforeEach(() => {
    call.mockReset();
  });
  /** jsdom's Blob has no `arrayBuffer`, and `Response` does not read it. */
  const bytesOf = (blob: Blob) =>
    new Promise<number[]>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve([...new Uint8Array(reader.result as ArrayBuffer)]);
      reader.onerror = () => reject(reader.error ?? new Error('unreadable'));
      reader.readAsArrayBuffer(blob);
    });

  it('joins every part, in order, with the type the server found', async () => {
    answer(['%PDF-', '1.4', '\xff']);
    const blob = await consoleApi.file('envio');
    expect(blob.type).toBe('application/pdf');
    expect(await bytesOf(blob)).toEqual([...'%PDF-1.4\xff'].map((c) => c.charCodeAt(0)));
    expect(call.mock.calls.map(([, data]) => data)).toEqual(
      [0, 1, 2].map((parte) => ({ action: 'arquivo', uploadId: 'envio', parte })),
    );
  });
  it('refuses a type that could run in the page', async () => {
    answer(['<script>'], 'text/html');
    await expect(consoleApi.file('envio')).rejects.toThrow();
  });
});

describe('OAuth confirmation redirect', () => {
  it('preserves the reviewed origin, port, path and registered query, including the consent refusal', () => {
    for (const base of [
      'https://chatgpt.com/auth',
      'http://localhost:9234/auth',
      'http://127.0.0.1:1289/auth',
    ]) {
      const configured = base + '?action=login';
      const redirect = configured + '&error=access_denied&state=state';
      expect(checkedCallback(configured, redirect)).toBe(redirect);
    }
  });
  it.each([
    'https://chatgpt.com.evil.test/callback',
    'javascript:alert(1)',
    'blob:https://chatgpt.com/callback',
    '//chatgpt.com/auth',
    'https://user@chatgpt.com/auth',
    'http://localhost.evil.test:3200/auth',
    'https://chatgpt.com:8080/auth',
  ])('refuses an untrusted registered destination %s', (target) => {
    expect(checkedCallback(target, target)).toBeNull();
  });
  it('refuses substitutions, fragments and duplicate response parameters', () => {
    const configured = 'http://localhost:3412/auth';
    for (const url of [
      'http://localhost:1234/auth',
      configured + '/other',
      configured + '?code=x&code=y',
      configured + '#code=y',
      configured + '?next=https://example.com',
    ]) {
      expect(checkedCallback(configured, url)).toBeNull();
    }
  });
});
