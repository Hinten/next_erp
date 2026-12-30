'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { Alert, Button, Stack, Text } from '@mantine/core';
import type { RecordPresence } from './recordPresence';

/**
 * The host app's own way out of a broken local cache (a link to its recovery page),
 * offered by {@link RecordAbsenceAlert}. This package cannot know that route.
 */
export const RecordRecoveryContext = createContext<ReactNode>(null);

export interface RecordAbsenceAlertProps {
  presence: RecordPresence;
  /** What to say when the server confirmed that there is no such record. */
  missing?: string;
}

/**
 * What to show in place of a record that `useRecordPresence` could not open. Renders
 * nothing for `loading` and `resolved`, which belong to the screen itself.
 */
export function RecordAbsenceAlert({
  presence,
  missing = 'Registro não encontrado.',
}: RecordAbsenceAlertProps) {
  const link = useContext(RecordRecoveryContext);
  const recovery = (when: string) =>
    link && (
      <Text size="sm" component="div">
        {when} {link}
      </Text>
    );

  switch (presence) {
    case 'unanswered':
      return (
        <Alert color="yellow" title="Não foi possível conferir este registro no servidor">
          <Stack gap="xs" align="flex-start">
            <Text size="sm">
              Isso não significa que ele foi excluído: não crie o registro de novo. Verifique a
              conexão. Esta página continua tentando e abre o registro assim que o servidor
              responder.
            </Text>
            <Button
              type="button"
              size="xs"
              variant="default"
              onClick={() => window.location.reload()}
            >
              Recarregar a página
            </Button>
            {recovery('Se a conexão estiver funcionando e este aviso continuar:')}
          </Stack>
        </Alert>
      );
    case 'outdated':
      return (
        <Alert color="orange" title="Este registro existe, mas este navegador não consegue abri-lo">
          <Stack gap="xs" align="flex-start">
            <Text size="sm">
              O registro está no servidor. O cache deste navegador está desatualizado e o mostra
              como excluído, inclusive nas listas. Não crie o registro de novo.
            </Text>
            {recovery('Para abrir o registro:')}
          </Stack>
        </Alert>
      );
    case 'missing':
      return (
        <Alert color="yellow">
          <Stack gap="xs" align="flex-start">
            <Text size="sm">{missing}</Text>
            {recovery('Se ele deveria existir:')}
          </Stack>
        </Alert>
      );
    case 'loading':
    case 'resolved':
      return null;
  }
}
