'use client';

import { memo, useState } from 'react';
import { Center, Image, Skeleton, UnstyledButton } from '@mantine/core';
import { IconPhotoOff } from '@tabler/icons-react';
import type { Firestore } from 'firebase/firestore';
import type { Foto, Produto } from '@delfrance/schemas';
import { useProdutoCover } from '@/lib/produtos/useProdutoCover';
import { useProdutoFotoUrl } from '@/lib/produtos/fotoCapa';
import { fotoArquivoIdCandidates } from '@/lib/produtos/fotoRefs';

interface ProdutoFotoCellProps {
  db: Firestore;
  produto: (Pick<Produto, 'fotos'> & Partial<Pick<Produto, 'paiId' | 'variacoesUid'>>) | null;
  size?: number;
  alt?: string;
  onPreview?: (foto: Foto) => void;
}

/** The product table and checkout share the same thumbnail, at different sizes. */
export const ProdutoFotoCell = memo(function ProdutoFotoCell({
  db,
  produto,
  size = 40,
  alt = '',
  onPreview,
}: ProdutoFotoCellProps) {
  const { cover, pending } = useProdutoCover(db, produto);
  const arquivoIds = fotoArquivoIdCandidates(cover);
  if (pending) {
    return <Skeleton w={size} h={size} radius="sm" style={{ flexShrink: 0 }} />;
  }

  return (
    <CoverImage
      key={JSON.stringify(arquivoIds)}
      db={db}
      arquivoIds={arquivoIds}
      size={size}
      alt={alt}
      onPreview={cover && onPreview ? () => onPreview(cover) : undefined}
    />
  );
});

function CoverImage({
  db,
  arquivoIds,
  size,
  alt,
  onPreview,
}: {
  db: Firestore;
  arquivoIds: readonly string[];
  size: number;
  alt: string;
  onPreview: (() => void) | undefined;
}) {
  const [startAt, setStartAt] = useState(0);
  const { photo, resolved } = useProdutoFotoUrl(db, arquivoIds.slice(startAt));

  if (photo === null && !resolved) {
    return <Skeleton w={size} h={size} radius="sm" style={{ flexShrink: 0 }} />;
  }

  if (photo === null) {
    return (
      <Center
        w={size}
        h={size}
        bg="var(--mantine-color-default-hover)"
        role="img"
        aria-label="Sem foto"
        style={{ borderRadius: 'var(--mantine-radius-sm)', flexShrink: 0 }}
      >
        <IconPhotoOff
          size={Math.round(size * 0.5)}
          color="var(--mantine-color-dimmed)"
          aria-hidden
        />
      </Center>
    );
  }

  const image = (
    <Image
      key={photo.id}
      w={size}
      h={size}
      fit="cover"
      radius="sm"
      src={photo.url}
      alt={alt}
      style={{ flexShrink: 0 }}
      onError={() => {
        const next = arquivoIds.indexOf(photo.id) + 1;
        setStartAt((current) => Math.max(current, next));
      }}
    />
  );

  if (!onPreview) return image;
  return (
    <UnstyledButton
      type="button"
      aria-label={alt ? `Ampliar foto de ${alt}` : 'Ampliar foto'}
      aria-haspopup="dialog"
      style={{ flexShrink: 0, cursor: 'zoom-in' }}
      onClick={onPreview}
    >
      {image}
    </UnstyledButton>
  );
}
