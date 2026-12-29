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

vi.mock('@delfrance/data/hooks', async () => {
  const { FirebaseError } = await import('firebase/app');
  return {
    useDocSnapshot: (ref: { id: string } | null) => {
      // A listener that ended in an error: no data, not loading, the error set.
      if (ref?.id === 'refused') {
        return {
          data: undefined,
          loading: false,
          error: new FirebaseError('permission-denied', 'Missing or insufficient permissions.'),
        };
      }
      // The same terminal state, reached through a failed read.
      if (ref?.id === 'offline') {
        return {
          data: undefined,
          loading: false,
          error: new FirebaseError('unavailable', 'Backend unavailable'),
        };
      }
      // Created-first: the record exists before its bytes land.
      if (ref?.id === 'uploading') {
        return {
          data: {
            data: {
              url: null,
              originalFilename: 'novo.pdf',
              contentType: 'application/pdf',
              uploadState: 'pending',
            },
          },
          loading: false,
          error: undefined,
        };
      }
      return {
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
      };
    },
  };
});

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

/**
 * A listener that ended in an error delivers nothing more, so a card that waits
 * on it would show its loader for ever. It says the attachment is unavailable
 * instead — and only then: a record that is still uploading keeps its loader.
 */
describe('an attachment whose record cannot be read', () => {
  function renderAnexo(id: string, disabled: boolean) {
    return render(
      <MantineTestProvider>
        <AnexoManager
          produtoId="produto"
          db={db}
          storage={storage}
          value={[{ arquivoOuterRef: `arquivos/${id}` }]}
          onChange={() => {}}
          disabled={disabled}
        />
      </MantineTestProvider>,
    );
  }
  const loader = (container: HTMLElement) => container.querySelector('.mantine-Loader-root');

  it('shows as unavailable instead of loading for ever', () => {
    const { container } = renderAnexo('refused', true);

    expect(screen.getByText('Anexo indisponível')).toBeTruthy();
    expect(loader(container)).toBeNull();
    // Nothing to download: the link has no target and is marked disabled.
    const download = screen.getByLabelText('Baixar anexo');
    expect(download.getAttribute('href')).toBeNull();
    expect(download.getAttribute('data-disabled')).toBe('true');
  });

  it('can still be removed from the produto', () => {
    renderAnexo('refused', false);

    expect(screen.getByText('Anexo indisponível')).toBeTruthy();
    expect(screen.getByLabelText('Remover anexo')).toBeTruthy();
  });

  it('says the same for any listener error, and names the cause in the title', () => {
    const refused = renderAnexo('refused', true);
    expect(screen.getByText('Anexo indisponível').getAttribute('title')).toBe('permission-denied');
    refused.unmount();

    const { container } = renderAnexo('offline', true);
    expect(screen.getByText('Anexo indisponível').getAttribute('title')).toBe('unavailable');
    expect(loader(container)).toBeNull();
  });

  // The near-miss: waiting on an upload is not an error, and keeps the loader.
  it('keeps the loader while the record is still uploading', () => {
    const { container } = renderAnexo('uploading', true);

    expect(loader(container)).not.toBeNull();
    expect(screen.queryByText('Anexo indisponível')).toBeNull();
    expect(screen.getByText('novo.pdf')).toBeTruthy();
  });

  it('shows a readable record as before, with neither loader nor notice', () => {
    const { container } = renderAnexo('media', true);

    expect(loader(container)).toBeNull();
    expect(screen.queryByText('Anexo indisponível')).toBeNull();
    expect(screen.getByText('application/pdf')).toBeTruthy();
  });
});

/** The same terminal state on a video card, which waited on its listener too. */
describe('a video whose record cannot be read', () => {
  function renderVideo(id: string, disabled: boolean) {
    return render(
      <MantineTestProvider>
        <VideoManager
          produtoId="produto"
          db={db}
          storage={storage}
          value={[videoSchema.parse({ arquivoOuterRef: `documents/arquivos/${id}` })]}
          onChange={() => {}}
          disabled={disabled}
        />
      </MantineTestProvider>,
    );
  }
  const loader = (container: HTMLElement) => container.querySelector('.mantine-Loader-root');
  const notice = () => screen.queryByRole('img', { name: 'Vídeo indisponível' });

  it('shows as unavailable instead of loading for ever', () => {
    const { container } = renderVideo('refused', true);

    expect(notice()).not.toBeNull();
    expect(screen.getByText('Vídeo indisponível')).toBeTruthy();
    expect(loader(container)).toBeNull();
    expect(screen.queryByLabelText('Vídeo do produto')).toBeNull();
  });

  it('can still be removed from the produto and reordered', () => {
    renderVideo('refused', false);

    expect(notice()).not.toBeNull();
    expect(screen.getByLabelText('Remover vídeo')).toBeTruthy();
    expect(screen.getByLabelText('Reordenar')).toBeTruthy();
  });

  it('says the same for any listener error, and names the cause in the title', () => {
    const refused = renderVideo('refused', true);
    expect(notice()?.getAttribute('title')).toBe('permission-denied');
    refused.unmount();

    const { container } = renderVideo('offline', true);
    expect(notice()?.getAttribute('title')).toBe('unavailable');
    expect(loader(container)).toBeNull();
  });

  // The near-miss: waiting on an upload is not an error, and keeps the loader.
  it('keeps the loader while the record is still uploading', () => {
    const { container } = renderVideo('uploading', true);

    expect(loader(container)).not.toBeNull();
    expect(notice()).toBeNull();
  });

  it('plays a readable record as before, with neither loader nor notice', () => {
    const { container } = renderVideo('media', true);

    expect(screen.getByLabelText('Vídeo do produto').getAttribute('src')).toBe(
      'https://cdn.example/media',
    );
    expect(loader(container)).toBeNull();
    expect(notice()).toBeNull();
  });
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
