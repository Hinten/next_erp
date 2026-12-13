'use client';

import { Button, Modal, Stack, Text } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { IconRefresh } from '@tabler/icons-react';
import { recoveryHref } from '../../_recovery/recovery-url';

export function ClearCacheButton() {
  const [opened, { open, close }] = useDisclosure(false);

  return (
    <>
      <Button
        fullWidth
        variant="subtle"
        color="gray"
        leftSection={<IconRefresh size={16} />}
        onClick={open}
      >
        Limpar cache
      </Button>
      <Modal
        opened={opened}
        onClose={close}
        title="Limpar cache"
        centered
        closeButtonProps={{ 'aria-label': 'Fechar' }}
      >
        <form
          method="post"
          onSubmit={(event) => {
            const { pathname, search, hash } = window.location;
            const { submitter } = event.nativeEvent as SubmitEvent;
            const full = submitter instanceof HTMLButtonElement && submitter.value === 'completo';
            event.currentTarget.action = recoveryHref(
              `${pathname}${search}${hash}`,
              full ? 'completo' : 'cache',
            );
          }}
        >
          <Stack>
            <Text size="sm">
              Salve suas alterações antes de recarregar. A limpeza do cache do navegador mantém seu
              login, suas preferências e os dados locais do ERP.
            </Text>
            <Button type="submit" data-autofocus>
              Limpar cache e recarregar
            </Button>
            <Text size="sm" c="red" id="aviso-limpeza">
              A limpeza completa encerra sua sessão e apaga os dados locais deste ERP no navegador,
              incluindo preferências, rascunhos e alterações ainda não sincronizadas.
            </Text>
            <Button
              type="submit"
              value="completo"
              color="red"
              variant="light"
              aria-describedby="aviso-limpeza"
            >
              Limpeza completa
            </Button>
            <Button type="button" variant="subtle" color="gray" onClick={close}>
              Cancelar
            </Button>
          </Stack>
        </form>
      </Modal>
    </>
  );
}
