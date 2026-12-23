import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { FormProvider, useForm } from 'react-hook-form';
import type { Firestore } from 'firebase/firestore';
import {
  buildFotoRefsFromArquivoId,
  type Foto,
  grupoDeVariacoesSchema,
  grupoOuterRef,
  varianteFakePath,
} from '@delfrance/schemas';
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

const azul = varianteFakePath('cores', 'az');
const verde = varianteFakePath('cores', 'vd');
const grupos = [
  {
    id: 'cores',
    data: grupoDeVariacoesSchema.parse({
      nome: 'Cores',
      permiteFotos: true,
      variacoes: [
        { id: 'az', nome: 'Azul' },
        { id: 'vd', nome: 'Verde' },
      ],
    }),
  },
];
const foto = (id: string, variantePath: string | null = null): Foto => ({
  ...buildFotoRefsFromArquivoId(id),
  grupoDeVariacoesOuterRef: variantePath ? grupoOuterRef('cores') : null,
  variantePath,
});
const onChange = vi.fn<(next: Foto[]) => void>();
beforeEach(() => onChange.mockClear());

function moverTudo(value: Foto[]) {
  function Host() {
    const form = useForm({ defaultValues: { variacoesUid: [azul, verde] } });
    return (
      <FormProvider {...form}>
        <PhotoManager
          db={{} as Firestore}
          uploadFoto={async () => foto('z')}
          grupos={grupos}
          value={value}
          onChange={onChange}
          canArchive
        />
      </FormProvider>
    );
  }
  render(<Host />, { wrapper: MantineTestProvider });
  fireEvent.click(screen.getByRole('button', { name: 'Mover fotos para o produto pai' }));
  return onChange.mock.lastCall?.[0];
}

describe('PhotoManager — "Mover fotos para o produto pai"', () => {
  it('moves the variation photos and merges a copy the main gallery keeps', () => {
    expect(moverTudo([foto('a'), foto('a', azul), foto('b', azul), foto('b', verde)])).toEqual([
      foto('a'),
      foto('b'),
    ]);
  });

  it.each([ARCHIVE_MARK, DELETE_MARK])(
    'replaces a main copy that is leaving on save, so no undo can duplicate it (%s)',
    (marca) => {
      const saindo = { ...foto('a'), [marca]: true };
      const outra = { ...foto('b'), [marca]: true };
      // `b` has no copy moving in: it stays, still marked.
      expect(moverTudo([saindo, outra, foto('a', azul)])).toEqual([outra, foto('a')]);
    },
  );

  it.each([ARCHIVE_MARK, DELETE_MARK])(
    'leaves a marked variation photo in place and moves the unmarked copy (%s)',
    (marca) => {
      const saindo = { ...foto('a', azul), [marca]: true };
      expect(moverTudo([saindo, foto('a', verde)])).toEqual([saindo, foto('a')]);
    },
  );

  it('changes nothing when every variation photo is leaving on save', () => {
    expect(moverTudo([foto('a'), { ...foto('b', azul), [ARCHIVE_MARK]: true }])).toBeUndefined();
  });
});
