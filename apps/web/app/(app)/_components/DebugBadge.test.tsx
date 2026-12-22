import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';

/** `DEBUG_MODE` is read once at module load, so each case needs a fresh import. */
async function renderWith(value: string | undefined) {
  vi.stubEnv('NEXT_PUBLIC_DEBUG_MODE', value);
  vi.resetModules();
  const { DebugBadge } = await import('./DebugBadge');
  render(<DebugBadge />, { wrapper: MantineTestProvider });
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('DebugBadge', () => {
  it.each(['false', ' False '])('is hidden when the variable is %j', async (value) => {
    await renderWith(value);
    expect(screen.queryByText('Testes')).toBeNull();
  });

  it.each([undefined, '', 'true', '0'])('is shown when the variable is %j', async (value) => {
    await renderWith(value);
    expect(screen.getByText('Testes')).toBeTruthy();
  });
});
