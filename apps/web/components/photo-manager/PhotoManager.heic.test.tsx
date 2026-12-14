import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Firestore } from 'firebase/firestore';
import { fotoSchema } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { PhotoManager } from './PhotoManager';

// The decoder chunk, replaced by a recorder: its factory runs on the FIRST
// `import('libheif-js/wasm-bundle')`, so `carregado` counts real chunk loads.
// That is the property under test — the ~2 MB wasm must not be fetched for a
// photo that is not HEIC.
const decoder = vi.hoisted(() => ({ carregado: 0, falhar: false }));
vi.mock('libheif-js/wasm-bundle', () => {
  decoder.carregado += 1;
  class HeifDecoder {
    decode() {
      if (decoder.falhar) throw new Error('arquivo corrompido');
      return [
        {
          get_width: () => 2,
          get_height: () => 2,
          display: (alvo: unknown, pronto: (r: unknown) => void) => pronto(alvo),
          free: () => {},
        },
      ];
    }
  }
  return { default: { HeifDecoder } };
});

// jsdom has no canvas; the encoder is the browser's job, tested by hand.
vi.mock('./jpegCanvas', () => ({
  codificarJpeg: async () =>
    new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }),
}));

vi.mock('@delfrance/data/hooks', () => ({
  useDocSnapshot: () => ({ data: null, loading: false, error: undefined }),
}));
vi.mock('@delfrance/storage', () => ({
  arquivoCollection: { docRef: vi.fn() },
  StorageUploadError: class StorageUploadError extends Error {},
}));

// `fileURLToPath(import.meta.url)`, the form the other web tests use: under jsdom a
// bare `new URL('./x', import.meta.url)` resolves against the wrong root.
const aqui = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => readFileSync(join(aqui, 'testdata', name));
const db = {} as Firestore;

function renderManager() {
  const uploadFoto = vi.fn(async (file: File) =>
    fotoSchema.parse({ arquivoOuterRef: `documents/arquivos/${file.name}` }),
  );
  const view = render(
    <MantineTestProvider>
      <PhotoManager db={db} uploadFoto={uploadFoto} value={[]} onChange={() => {}} />
    </MantineTestProvider>,
  );
  const input = view.container.querySelector('input[type="file"]');
  if (!(input instanceof HTMLInputElement)) throw new Error('dropzone input not found');
  return { uploadFoto, input };
}

function drop(input: HTMLInputElement, files: File[]) {
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  fireEvent.change(input);
}

afterEach(() => {
  cleanup();
  decoder.falhar = false;
});

describe('PhotoManager — HEIC is converted in the browser, the decoder loaded on demand', () => {
  it('uploads an AVIF untouched without loading the decoder, then converts a type-less .heic', async () => {
    const { uploadFoto, input } = renderManager();

    // Near-miss first: AVIF shares HEIC's container. It must pass straight
    // through, and the decoder chunk must not be requested.
    const avif = new File([fixture('amostra.avif')], 'foto.avif', { type: 'image/avif' });
    drop(input, [avif]);
    await waitFor(() => expect(uploadFoto).toHaveBeenCalledTimes(1));
    expect(uploadFoto.mock.calls[0]![0]).toBe(avif);
    expect(decoder.carregado).toBe(0);

    // Windows hands `.heic` over with an EMPTY type: accepted by extension,
    // sniffed by content, converted to JPG before the upload adapter sees it.
    const heic = new File([fixture('amostra.heic')], 'IMG_0001.heic', { type: '' });
    drop(input, [heic]);
    await waitFor(() => expect(uploadFoto).toHaveBeenCalledTimes(2));
    const enviado = uploadFoto.mock.calls[1]![0];
    expect(enviado.name).toBe('IMG_0001.jpg');
    expect(enviado.type).toBe('image/jpeg');
    expect(decoder.carregado).toBe(1);
  });

  it('a HEIC that fails to convert aborts the WHOLE drop before any upload', async () => {
    decoder.falhar = true;
    const { uploadFoto, input } = renderManager();
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'a.png', {
      type: 'image/png',
    });
    const heic = new File([fixture('amostra.heic')], 'b.heic', { type: 'image/heic' });
    drop(input, [png, heic]);

    expect(
      await screen.findByText(/Não foi possível converter "b.heic" de HEIC para JPG/),
    ).toBeTruthy();
    expect(uploadFoto).not.toHaveBeenCalled();
  });
});
