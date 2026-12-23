import { Stack, Text } from '@mantine/core';
import type { LinhaDevolvida } from '@delfrance/schemas';

function rotuloDaLinha({ nome, sku, quantidade }: LinhaDevolvida): string {
  const base = `${quantidade.toLocaleString('pt-BR')}× ${nome ?? sku ?? 'Item sem nome'}`;
  return nome !== null && sku !== null ? `${base} (SKU ${sku})` : base;
}

/** The items a devolução returns — how the operator tells one devolução from another. */
export function ItensDaDevolucao({ itens }: { itens: readonly LinhaDevolvida[] }) {
  if (itens.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        Itens da devolução não informados.
      </Text>
    );
  }
  return (
    <Stack gap={2}>
      {itens.map((linha, i) => (
        <Text key={String(i)} size="sm" style={{ overflowWrap: 'anywhere' }}>
          {rotuloDaLinha(linha)}
        </Text>
      ))}
    </Stack>
  );
}
