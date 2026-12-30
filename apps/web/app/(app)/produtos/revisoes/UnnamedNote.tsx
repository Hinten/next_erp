import { Text } from '@mantine/core';

/** Says why some attributes of a review still read as Mercado Livre codes. */
export function UnnamedNote() {
  return (
    <Text size="xs" c="dimmed">
      O nome de alguns atributos não está disponível. O código do Mercado Livre aparece no lugar.
    </Text>
  );
}
