'use client';

import { Badge } from '@mantine/core';
import { DEBUG_MODE } from '@/lib/debug-mode';

/** Tells a test environment apart from production, which sets `NEXT_PUBLIC_DEBUG_MODE=false`. */
export function DebugBadge() {
  if (!DEBUG_MODE) return null;
  return (
    <Badge
      variant="filled"
      color="orange"
      size="lg"
      radius="sm"
      // Compact on phones: at full size the 56px header wraps onto a second line.
      px={{ base: 6, sm: 12 }}
      fz={{ base: 10, sm: 13 }}
      title="Ambiente de testes"
      style={{ flexShrink: 0 }}
    >
      Testes
    </Badge>
  );
}
