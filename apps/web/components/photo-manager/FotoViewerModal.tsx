'use client';

import { useMemo } from 'react';
import type { Firestore } from 'firebase/firestore';
import type { Foto } from '@delfrance/schemas';
import { arquivoCollection } from '@delfrance/storage';
import { useDocSnapshot } from '@delfrance/data/hooks';
import { idFromRef } from './arquivoRef';
import { ImageViewerModal } from './ImageViewerModal';

export interface FotoViewerModalProps {
  db: Firestore;
  /**
   * The foto being viewed, or `null` when the viewer is closed — passing `null`
   * is what releases the arquivo listener, so a closed viewer costs nothing.
   */
  foto: Foto | null;
  /** 0-based position of `foto` within its gallery. */
  pos: number;
  /** Size of the gallery being paged through; `<= 1` hides the arrows. */
  total: number;
  /** Move `delta` photos within the gallery (already clamped by the caller). */
  onNavigate: (delta: -1 | 1) => void;
  onClose: () => void;
  onRestoreFocus?: () => void;
}

/**
 * The **original** (`arquivoOuterRef`) of a catalog photo, which is the whole
 * point of opening it fullscreen — gallery cards show the 200px derivative.
 * There is deliberately no derivative fallback: a blurry "fullscreen" photo is
 * worse than an explicit placeholder. `null` holds no listener.
 */
export function useFotoOriginal(
  db: Firestore,
  foto: Foto | null,
): { url: string | null; loading: boolean } {
  const originalRef = useMemo(() => {
    const id = idFromRef(foto?.arquivoOuterRef);
    return id ? arquivoCollection.docRef(db, {}, id) : null;
  }, [db, foto?.arquivoOuterRef]);
  const original = useDocSnapshot(originalRef);
  return { url: original.data?.data?.url ?? null, loading: original.loading };
}

/**
 * Fullscreen viewer for one gallery of catalog photos (`PhotoManager`, the
 * checkout): `ImageViewerModal` fed with each photo's original.
 *
 * ⚠️ Mount it from the owner's top level, never inside another `<Modal>` — see
 * `ImageViewerModal`.
 */
export function FotoViewerModal({ db, foto, ...viewer }: FotoViewerModalProps) {
  const { url, loading } = useFotoOriginal(db, foto);
  return <ImageViewerModal {...viewer} opened={foto !== null} url={url} loading={loading} />;
}
