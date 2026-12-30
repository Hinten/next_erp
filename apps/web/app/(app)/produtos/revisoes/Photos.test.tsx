import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { consoleApi } from '@/lib/erp-mcp/console';
import { AdminClientHttpError } from '@/lib/firebase/callable';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { Photos, Upload } from './Photos';

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { uid: 'u' } }) }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/components/photo-manager/FotoViewerModal', () => ({
  useFotoOriginal: () => ({ url: null, loading: false }),
}));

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

  it('refuses wrong types and more photos than one upload takes before sending any', () => {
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

describe('Photos', () => {
  const pause = () => new Promise((resolve) => setTimeout(resolve, 1));
  const ids = (prefix: string) => Array.from({ length: 54 }, (_, i) => prefix + i);
  const show = (list: string[], client = new QueryClient()) =>
    render(
      <QueryClientProvider client={client}>
        <MantineTestProvider>
          <Photos ids={list} />
        </MantineTestProvider>
      </QueryClientProvider>,
    );
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('loads a whole family three photos at a time, and one failure stops no other', async () => {
    let running = 0;
    let peak = 0;
    vi.spyOn(consoleApi, 'photo').mockImplementation(async (id) => {
      peak = Math.max(peak, ++running);
      await pause();
      running--;
      if (id === 'a1') throw new AdminClientHttpError('Foto ausente.', 409, 'MCP_REVIEW', null);
      return { base64: 'AAAA' };
    });
    show(ids('a'));
    // A role query over 54 cards is too slow to repeat inside the default second.
    await waitFor(() => expect(document.querySelectorAll('img')).toHaveLength(53), {
      timeout: 5000,
    });
    // The server's own reason: a photo refused for the call limit has not expired.
    expect(screen.getAllByText('Foto ausente.')).toHaveLength(1);
    expect(peak).toBe(3);
  });

  it('does not ask for the photos again when the proposal is reopened', async () => {
    const photo = vi.spyOn(consoleApi, 'photo').mockResolvedValue({ base64: 'AAAA' });
    const client = new QueryClient();
    const loaded = () => expect(document.querySelectorAll('img')).toHaveLength(3);
    const first = show(['d0', 'd1', 'd2'], client);
    await waitFor(loaded);
    first.unmount();
    // A photo dropped with its last reader is dropped in a timer, not in the unmount.
    await pause();
    show(['d0', 'd1', 'd2'], client);
    await waitFor(loaded);
    expect(photo).toHaveBeenCalledTimes(3);
  });

  it('asks for no more photos of a proposal that was closed', async () => {
    const open: (() => void)[] = [];
    const photo = vi.spyOn(consoleApi, 'photo').mockImplementation(
      (id) =>
        new Promise((resolve) => {
          if (id.startsWith('b')) open.push(() => resolve({ base64: 'AAAA' }));
          else resolve({ base64: 'AAAA' });
        }),
    );
    const { unmount } = show(ids('b'));
    await waitFor(() => expect(photo).toHaveBeenCalledTimes(3));
    unmount();
    open.forEach((finish) => finish());
    show(['c0', 'c1']);
    await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(2));
    expect(photo).toHaveBeenCalledTimes(5);
  });
});
