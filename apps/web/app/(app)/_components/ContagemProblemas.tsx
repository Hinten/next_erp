'use client';

import { Badge } from '@mantine/core';
import { useContagemProblemas } from '@/lib/problemasAnuncio/useContagemProblemas';

/** The listings to fix, beside the menu entry. Nothing at zero. */
export function ContagemProblemas() {
  const total = useContagemProblemas();
  if (total === null || total === 0) return null;
  return (
    <Badge
      component="span"
      size="sm"
      color="orange"
      variant="light"
      aria-label={`${String(total)} parados ou com menos exposição`}
      data-testid="contagem-problemas-anuncio"
    >
      {total > 99 ? '99+' : total}
    </Badge>
  );
}
