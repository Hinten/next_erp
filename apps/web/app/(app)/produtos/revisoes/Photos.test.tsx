import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { consoleApi } from '@/lib/erp-mcp/console';
import { AdminClientHttpError } from '@/lib/firebase/callable';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { Upload } from './Photos';

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { uid: 'u' } }) }));

const photo = (name: string, type = 'image/png') => new File([name], name, { type });
const code = (name: string) => 'code-' + name;

function mount() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineTestProvider>
        <Upload onClose={() => {}} />
      </MantineTestProvider>
    </QueryClientProvider>,
  );
  const choose = (...files: File[]) =>
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } });
  return { choose };
}

describe('Upload', () => {
  const writeText = vi.fn(async () => {});
  beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    vi.spyOn(consoleApi, 'photo').mockResolvedValue({ base64: 'AAAA' });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('keeps the photos that arrived when one fails, retries only that one and copies all codes', async () => {
    let refuse = true;
    const upload = vi.spyOn(consoleApi, 'upload').mockImplementation(async (base64) => {
      const name = atob(base64);
      if (name === 'b.png' && refuse)
        throw new AdminClientHttpError('Envie JPEG, PNG ou WebP.', 409, 'MCP_REVIEW', null);
      return { uploadId: code(name) };
    });
    const { choose } = mount();
    choose(photo('a.png'), photo('b.png'), photo('c.png'));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar 3 fotos' }));
    await screen.findByText('2 de 3 fotos enviadas');
    expect(screen.getByText('Envie JPEG, PNG ou WebP.')).toBeTruthy();
    refuse = false;
    fireEvent.click(await screen.findByRole('button', { name: 'Tentar de novo' }));
    await screen.findByText('3 de 3 fotos enviadas');
    expect(upload.mock.calls.map(([base64]) => atob(base64))).toEqual([
      'a.png',
      'b.png',
      'c.png',
      'b.png',
    ]);
    fireEvent.click(await screen.findByRole('button', { name: 'Copiar códigos' }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        ['a.png', 'b.png', 'c.png'].map((n) => n + ': ' + code(n)).join('\n'),
      ),
    );
  });

  it('refuses wrong types and more photos than one proposal takes before sending any', () => {
    const upload = vi.spyOn(consoleApi, 'upload');
    const { choose } = mount();
    choose(photo('a.png'), photo('nota.gif', 'image/gif'));
    expect(screen.getByText(/acima de 5 MB: nota.gif/)).toBeTruthy();
    choose(...Array.from({ length: 21 }, (_, i) => photo(i + '.png')));
    expect(screen.getByText('Selecione até 20 fotos por vez.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Enviar 21 fotos' }));
    expect(upload).not.toHaveBeenCalled();
  });
});
