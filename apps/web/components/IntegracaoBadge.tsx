'use client';

import { Badge, Tooltip } from '@mantine/core';
import { INTEGRACAO_TIPO_LABELS, type IntegracaoTipo } from '@delfrance/schemas';
import { integracaoBadgeStyle } from '@/lib/integracoes/cor';

/**
 * One integração's name, painted in its registered `cor`, with `nome (tipo)` in
 * the tooltip. Shared by the /produtos and /pedidos columns and by the rows of
 * the /produtos push dialogs, so a conta looks the same wherever it is named.
 *
 * No registered `cor` → a neutral badge rather than an invented colour.
 *
 * ⚠️ It only names a conta. Whether an id resolved to one, or the lookup is
 * still loading or failed, is the caller's verdict and has its own rendering.
 */
export function IntegracaoBadge({
  nome,
  tipo,
  cor,
}: {
  nome: string;
  /** Null when the caller knows the name but not the conta's document. */
  tipo: IntegracaoTipo | null;
  cor: number | null | undefined;
}) {
  const style = integracaoBadgeStyle(cor);
  return (
    <Tooltip label={tipo === null ? nome : `${nome} (${INTEGRACAO_TIPO_LABELS[tipo]})`} withArrow>
      <Badge
        size="sm"
        variant={style ? 'filled' : 'light'}
        color={style ? undefined : 'gray'}
        style={style ?? undefined}
      >
        {nome}
      </Badge>
    </Tooltip>
  );
}
