import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { FirebaseError } from 'firebase/app';
import type { Firestore } from 'firebase/firestore';
import type { Foto } from '@delfrance/schemas';
import type { SnapshotState } from '@delfrance/data/hooks';
import { MantineTestProvider } from '@/lib/testing/mantine';

type Snap = SnapshotState<{ id: string; data: { url: string | null } } | null>;

// Keyed by doc id (the mocked `arquivoCollection.docRef` returns `{ id }`), so a
// state belongs to a record and not to the order the listeners were opened in.
// A `null` ref — a listener the card released, or never had — yields the empty
// default, exactly as the real hook does.
const { snapById } = vi.hoisted(() => ({
  snapById: { current: {} as Record<string, Snap> },
}));

vi.mock('@delfrance/data/hooks', async (actual) => ({
  ...(await actual<typeof import('@delfrance/data/hooks')>()),
  useDocSnapshot: (ref: { id: string } | null) => {
    const empty: Snap = { data: undefined, loading: false, error: undefined };
    if (!ref) return empty;
    return snapById.current[ref.id] ?? empty;
  },
}));

vi.mock('@delfrance/storage', () => ({
  arquivoCollection: {
    docRef: (_db: unknown, _scope: unknown, id: string) => ({ id }),
  },
  StorageUploadError: class StorageUploadError extends Error {},
}));

import { PhotoManager } from './PhotoManager';

const loaded = (url: string | null): Snap => ({
  data: { id: 'x', data: { url } },
  loading: false,
  error: undefined,
});
/** The record does not exist (the 200px derivative before the resize ran). */
const MISSING: Snap = { data: null, loading: false, error: undefined };
/** The listener is open and has not answered yet. */
const LOADING: Snap = { data: undefined, loading: true, error: undefined };
/** A listener that ended in an error: no data, not loading, the error set. */
const failed = (code: string): Snap =>
  ({
    data: undefined,
    loading: false,
    error: new FirebaseError(code, 'listener ended'),
  }) as unknown as Snap;
const REFUSED = failed('permission-denied');

const FOTO: Foto = {
  arquivoOuterRef: 'documents/arquivos/orig',
  arquivo200pxOuterRef: 'documents/arquivos/deriv',
  arquivo400pxOuterRef: null,
  arquivoJpegOuterRef: null,
  grupoDeVariacoesOuterRef: null,
  variantePath: null,
};

function renderCard(snaps: Record<string, Snap>, foto: Foto = FOTO) {
  snapById.current = snaps;
  return render(
    <MantineTestProvider>
      <PhotoManager
        db={{} as Firestore}
        uploadFoto={async () => FOTO}
        value={[foto]}
        onChange={() => {}}
      />
    </MantineTestProvider>,
  );
}

const loader = (container: HTMLElement) => container.querySelector('.mantine-Loader-root');
const notice = () => screen.queryByRole('img', { name: 'Foto indisponível' });
const zoom = () => screen.queryByRole('button', { name: 'Ampliar foto 1' });

afterEach(() => {
  snapById.current = {};
});

/**
 * A listener that ended in an error delivers nothing more, so a card that waits
 * on it would show its loader for ever. It says the photo is unavailable instead
 * — and only then: a card that still has a listener to hear from keeps waiting.
 */
describe('a photo card whose record cannot be read', () => {
  it('shows as unavailable instead of loading for ever', () => {
    const { container } = renderCard({ deriv: REFUSED, orig: REFUSED });

    expect(notice()).not.toBeNull();
    expect(screen.getByText('Foto indisponível')).toBeTruthy();
    expect(loader(container)).toBeNull();
    // Nothing to enlarge: the zoom control only exists over a photo.
    expect(zoom()).toBeNull();
  });

  it('can still be removed from the produto and reordered', () => {
    renderCard({ deriv: REFUSED, orig: REFUSED });

    expect(notice()).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Remover foto' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reordenar' })).toBeTruthy();
  });

  it('says the same for any listener error, and names the cause in the title', () => {
    const refused = renderCard({ deriv: MISSING, orig: REFUSED });
    expect(notice()?.getAttribute('title')).toBe('permission-denied');
    refused.unmount();

    const { container } = renderCard({ deriv: MISSING, orig: failed('unavailable') });
    expect(notice()?.getAttribute('title')).toBe('unavailable');
    expect(loader(container)).toBeNull();
  });

  it('is unavailable on the 200px error alone when the photo names no original', () => {
    // No original ref means no second listener: the derivative's error is final.
    const { container } = renderCard({ deriv: REFUSED }, { ...FOTO, arquivoOuterRef: '' });

    expect(notice()?.getAttribute('title')).toBe('permission-denied');
    expect(loader(container)).toBeNull();
  });

  // The near-misses: each of these still has something to wait for, or a photo
  // to show, so none of them may read as unavailable.
  it('keeps the loader while the record is still uploading', () => {
    // Created-first: the record exists before its bytes land, so it has no url
    // yet — and no error either.
    const { container } = renderCard({ deriv: MISSING, orig: loaded(null) });

    expect(loader(container)).not.toBeNull();
    expect(notice()).toBeNull();
  });

  it('keeps the loader while the original has not answered, whatever the 200px said', () => {
    const { container } = renderCard({ deriv: REFUSED, orig: LOADING });

    expect(loader(container)).not.toBeNull();
    expect(notice()).toBeNull();
  });

  it('keeps the loader while the 200px has not answered, whatever the original said', () => {
    // The derivative is the preferred source and may still deliver a photo.
    const { container } = renderCard({ deriv: LOADING, orig: REFUSED });

    expect(loader(container)).not.toBeNull();
    expect(notice()).toBeNull();
  });

  it('shows the original when only the 200px record cannot be read', () => {
    const { container } = renderCard({ deriv: REFUSED, orig: loaded('https://cdn/orig.jpg') });

    expect(screen.getByRole('img').getAttribute('src')).toBe('https://cdn/orig.jpg');
    expect(zoom()).not.toBeNull();
    expect(notice()).toBeNull();
    expect(loader(container)).toBeNull();
  });

  it('shows a readable record as before, with neither loader nor notice', () => {
    const { container } = renderCard({ deriv: loaded('https://cdn/deriv.jpg') });

    expect(screen.getByRole('img').getAttribute('src')).toBe('https://cdn/deriv.jpg');
    expect(notice()).toBeNull();
    expect(loader(container)).toBeNull();
  });
});
