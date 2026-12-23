'use client';

import { Badge, Skeleton } from '@mantine/core';
import { useGrupoEconomico } from '@/lib/data/useGrupoEconomico';
import { DEBUG_MODE } from '@/lib/debug-mode';

/** A phone header has no room for this badge next to `DebugBadge`. */
const visibleFrom = DEBUG_MODE ? 'sm' : undefined;

export function TenantBadge() {
  const { data, loading } = useGrupoEconomico();
  if (loading) return <Skeleton height={20} width={120} visibleFrom={visibleFrom} />;
  if (!data) return null;
  return (
    <Badge variant="light" color="blue" size="lg" radius="sm" visibleFrom={visibleFrom}>
      {data.data.nome}
    </Badge>
  );
}
