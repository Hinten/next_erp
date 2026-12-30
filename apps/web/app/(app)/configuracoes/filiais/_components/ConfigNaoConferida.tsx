'use client';

import { Alert, Button, Stack, Text } from '@mantine/core';
import { RecordAbsenceAlert } from '@delfrance/ui';
import type { RegistroNaoConferidoError } from '@/lib/data/lerDocConferido';

/** In place of a settings panel whose document was not found, and not confirmed as missing. */
export function ConfigNaoConferida({
  erro,
  tentando,
  onTentarDeNovo,
}: {
  erro: RegistroNaoConferidoError;
  tentando: boolean;
  onTentarDeNovo: () => void;
}) {
  if (erro.motivo === 'cache-danificado') return <RecordAbsenceAlert presence="outdated" />;
  return (
    <Alert color="yellow" title="Não foi possível conferir esta configuração no servidor">
      <Stack gap="xs" align="flex-start">
        <Text size="sm">
          Isso não significa que ela não existe: não a configure de novo. Verifique a conexão.
        </Text>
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
