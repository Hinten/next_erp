import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { Firestore } from 'firebase/firestore';
import { buildFotoRefsFromArquivoId, type Foto } from '@delfrance/schemas';
import { DELETE_MARK } from '@delfrance/ui';
import { ARCHIVE_MARK } from '@/lib/produtos/fotosReferencia';
import { MantineTestProvider } from '@/lib/testing/mantine';

vi.mock('@delfrance/data/hooks', async (actual) => ({
  ...(await actual<typeof import('@delfrance/data/hooks')>()),
  useDocSnapshot: () => ({ data: undefined, loading: false, error: undefined }),
}));
vi.mock('@delfrance/storage', () => ({
  arquivoCollection: { docRef: () => ({}) },
  StorageUploadError: class StorageUploadError extends Error {},
}));

import { PhotoManager } from './PhotoManager';

const foto = (id: string): Foto => ({
  ...buildFotoRefsFromArquivoId(id),
  grupoDeVariacoesOuterRef: null,
  variantePath: null,
});

function montar(props: { canArchive?: boolean; disabled?: boolean } = {}) {
  const onChange = vi.fn<(next: Foto[]) => void>();
  function Host() {
    const [value, setValue] = useState<Foto[]>([foto('a'), foto('b')]);
    return (
      <PhotoManager
        db={{} as Firestore}
        uploadFoto={async () => foto('z')}
        value={value}
        onChange={(next) => {
          onChange(next);
          setValue(next);
        }}
        {...props}
      />
    );
  }
  render(
    <MantineTestProvider>
      <Host />
    </MantineTestProvider>,
  );
  return () => onChange.mock.lastCall?.[0];
}
const mover = () => screen.queryAllByRole('button', { name: 'Mover para referências' });

describe('PhotoManager — moving a photo to the references', () => {
  it('stages the move, keeps the photo visible and undoes it without a trace', () => {
    const fotos = montar({ canArchive: true });
    fireEvent.click(mover()[1]!);
    expect(fotos()).toEqual([foto('a'), { ...foto('b'), [ARCHIVE_MARK]: true }]);
    expect(screen.getByText('Vai para referências')).toBeTruthy();
    expect(screen.queryByText('Será excluída')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Desfazer envio para referências' }));
    // Back to the original value, so the form reads as unchanged.
    expect(fotos()).toEqual([foto('a'), foto('b')]);
  });

  it('never carries the delete mark, so the save cannot drop the photo unarchived', () => {
    const fotos = montar({ canArchive: true });
    fireEvent.click(screen.getAllByRole('button', { name: 'Remover foto' })[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Desfazer exclusão' }));
    fireEvent.click(mover()[0]!);
    expect(fotos()![0]).toEqual({ ...foto('a'), [ARCHIVE_MARK]: true });
    expect(fotos()![0]).not.toHaveProperty(DELETE_MARK);
  });

  it('is offered only where the owner supports it, and never on a read-only screen', () => {
    montar();
    expect(mover()).toHaveLength(0);
  });

  it('is hidden when the screen is read-only', () => {
    montar({ canArchive: true, disabled: true });
    expect(mover()).toHaveLength(0);
  });
});
