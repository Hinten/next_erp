import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Firestore } from 'firebase/firestore';
import type { FirebaseStorage } from 'firebase/storage';
import { notifications } from '@mantine/notifications';
import { videoSchema } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';

const { docRef, uploadProductAnexo } = vi.hoisted(() => ({
  docRef: vi.fn((_db: unknown, _ctx: unknown, id: string) => ({ id })),
  uploadProductAnexo: vi.fn(),
}));

vi.mock('@delfrance/storage', () => ({
  arquivoCollection: { docRef },
  StorageUploadError: class StorageUploadError extends Error {},
  uploadProductAnexo,
  uploadProductVideo: vi.fn(),
}));

vi.mock('@delfrance/data/hooks', () => ({
  useDocSnapshot: (ref: { id: string } | null) => ({
    data:
      ref?.id === 'media'
        ? {
            data: {
              url: 'https://cdn.example/media',
              originalFilename: 'manual.pdf',
              contentType: 'application/pdf',
              uploadState: 'finalized',
            },
          }
        : null,
    loading: false,
    error: undefined,
  }),
}));

import { AnexoManager } from './AnexoManager';
import { VideoManager } from './VideoManager';

const db = {} as Firestore;
const storage = {} as FirebaseStorage;

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('product media document refs', () => {
  it.each(['arquivos/media', 'documents/arquivos/media'])(
    'resolves attachment %s to the bare arquivo id and a download link',
    (arquivoOuterRef) => {
      render(
        <MantineTestProvider>
          <AnexoManager
            produtoId="produto"
            db={db}
            storage={storage}
            value={[{ arquivoOuterRef }]}
            onChange={() => {}}
            disabled
          />
        </MantineTestProvider>,
      );
      expect(docRef).toHaveBeenCalledWith(db, {}, 'media');
      expect(screen.getByRole('link', { name: 'Baixar anexo' }).getAttribute('href')).toBe(
        'https://cdn.example/media',
      );
      expect(screen.getByText('manual.pdf')).toBeTruthy();
    },
  );

  it.each(['arquivos/media', 'documents/arquivos/media'])(
    'resolves video %s to the bare arquivo id and playable media',
    (arquivoOuterRef) => {
      render(
        <MantineTestProvider>
          <VideoManager
            produtoId="produto"
            db={db}
            storage={storage}
            value={[
              {
                ...videoSchema.parse({ arquivoOuterRef: 'documents/arquivos/media' }),
                arquivoOuterRef,
              },
            ]}
            onChange={() => {}}
            disabled
          />
        </MantineTestProvider>,
      );
      expect(docRef).toHaveBeenCalledWith(db, {}, 'media');
      expect(screen.getByLabelText('Vídeo do produto').getAttribute('src')).toBe(
        'https://cdn.example/media',
      );
    },
  );
});

describe('product media refs compare by ARQUIVO, never by the raw string', () => {
  function dropAnexo(container: HTMLElement) {
    const input = container.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    fireEvent.change(input!, {
      target: { files: [new File(['pdf'], 'manual.pdf', { type: 'application/pdf' })] },
    });
  }

  function renderAnexos(arquivoOuterRef: string, onChange: (next: unknown) => void) {
    return render(
      <MantineTestProvider>
        <AnexoManager
          produtoId="produto"
          db={db}
          storage={storage}
          value={[{ arquivoOuterRef }]}
          onChange={onChange}
        />
      </MantineTestProvider>,
    );
  }

  // PAR: the stored ref is the canonical spelling of the arquivo the upload
  // returns — the same file, so nothing is appended.
  it('an upload of an arquivo already attached under `documents/arquivos/<id>` is a duplicate', async () => {
    uploadProductAnexo.mockResolvedValue({ id: 'media' });
    const avisos = vi.spyOn(notifications, 'show');
    const onChange = vi.fn();
    const { container } = renderAnexos('documents/arquivos/media', onChange);

    dropAnexo(container);

    // The drop ran to its end — the dedup verdict, not a drop that never fired.
    await waitFor(() =>
      expect(avisos).toHaveBeenCalledWith({
        color: 'gray',
        message: 'Anexo(s) já adicionado(s).',
      }),
    );
    expect(uploadProductAnexo).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  // QUASE-PAR: an id differing only in case is a different arquivo — appended.
  it('an upload whose id differs only in case is a NEW attachment', async () => {
    uploadProductAnexo.mockResolvedValue({ id: 'MEDIA' });
    const onChange = vi.fn();
    const { container } = renderAnexos('documents/arquivos/media', onChange);

    dropAnexo(container);

    await waitFor(() =>
      expect(onChange).toHaveBeenCalledExactlyOnceWith([
        { arquivoOuterRef: 'documents/arquivos/media' },
        { arquivoOuterRef: 'documents/arquivos/MEDIA' },
      ]),
    );
  });

  // Both spellings of one video share a dnd base; the ordinal keeps their React
  // keys apart, so both cards render and React reports no duplicate key.
  it('renders both stored spellings of one video as two cards without a key collision', () => {
    const erros = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const base = videoSchema.parse({ arquivoOuterRef: 'documents/arquivos/media' });
    render(
      <MantineTestProvider>
        <VideoManager
          produtoId="produto"
          db={db}
          storage={storage}
          value={[base, { ...base, arquivoOuterRef: 'documents/arquivos/media' }]}
          onChange={() => {}}
        />
      </MantineTestProvider>,
    );

    expect(screen.getAllByLabelText('Vídeo do produto')).toHaveLength(2);
    expect(erros.mock.calls.some((c) => String(c[0]).includes('same key'))).toBe(false);
    erros.mockRestore();
  });
});
