'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { Alert, Button, Stack, Text } from '@mantine/core';

/**
 * The host app's own way out of a broken local cache (a link to its recovery page),
 * shown under {@link RecordUnansweredAlert}. This package cannot know that route.
 */
export const RecordRecoveryContext = createContext<ReactNode>(null);

/** Shown when the server did not confirm whether a record exists (`unanswered`). */
export function RecordUnansweredAlert() {
  const recovery = useContext(RecordRecoveryContext);
  return (
    <Alert color="yellow" title="Não foi possível conferir este registro no servidor">
      <Stack gap="xs" align="flex-start">
        <Text size="sm">
          Isso não significa que ele foi excluído: não crie o registro de novo. Verifique a conexão.
          Esta página continua tentando e abre o registro assim que o servidor responder.
        </Text>
        <Button type="button" size="xs" variant="default" onClick={() => window.location.reload()}>
          Recarregar a página
        </Button>
        {recovery}
      </Stack>
    </Alert>
  );
}
