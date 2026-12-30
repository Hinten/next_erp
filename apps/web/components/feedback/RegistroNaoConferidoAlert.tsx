'use client';

import type { ReactNode } from 'react';
import { Alert, Button, Stack, Text } from '@mantine/core';
import { RecordAbsenceAlert } from '@delfrance/ui';
import type { RegistroNaoConferidoError } from '@/lib/data/lerDocConferido';

/**
 * In place of a screen whose record a one-shot read did not find, when the server did not
 * confirm that it is gone. The live-listener twin is `RecordAbsenceAlert`.
 */
export function RegistroNaoConferidoAlert({
  erro,
  titulo,
  children,
  tentando,
  onTentarDeNovo,
}: {
  erro: RegistroNaoConferidoError;
  /** Shown when the server did not answer. */
  titulo: string;
  /** Shown under `titulo`: what the operator must not conclude from it. */
  children: ReactNode;
  tentando: boolean;
  onTentarDeNovo: () => void;
}) {
  if (erro.motivo === 'cache-danificado') return <RecordAbsenceAlert presence="outdated" />;
  return (
    <Alert color="yellow" title={titulo}>
      <Stack gap="xs" align="flex-start">
        <Text size="sm">{children}</Text>
        <Button
          type="button"
          size="xs"
          variant="default"
          loading={tentando}
          onClick={onTentarDeNovo}
        >
          Tentar de novo
        </Button>
      </Stack>
    </Alert>
  );
}
