'use client';

import { Anchor, Group } from '@mantine/core';

/**
 * The public legal documents, served by this same app's `(legal)` route group
 * (#2264), so the links are same-origin and always shown. They open in a new
 * tab, which keeps whatever is typed into the login form.
 */
export function LegalLinks() {
  return (
    <Group component="nav" aria-label="Governança" justify="center" gap="md" mt="lg">
      <Anchor href="/termos-de-uso" size="sm" target="_blank" rel="noopener noreferrer">
        Termos de Uso
      </Anchor>
      <Anchor href="/politica-privacidade" size="sm" target="_blank" rel="noopener noreferrer">
        Política de Privacidade
      </Anchor>
    </Group>
  );
}
