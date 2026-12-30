import { Text } from '@mantine/core';

/** Says why part of a review still reads as Mercado Livre codes. */
export function UnnamedNote() {
  return (
    <Text size="xs" c="dimmed">
      Alguns nomes não estão disponíveis. O código do Mercado Livre aparece no lugar.
    </Text>
  );
}
