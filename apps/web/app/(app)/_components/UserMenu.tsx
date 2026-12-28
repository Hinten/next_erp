'use client';

import { useState } from 'react';
import { Avatar, Button, Group, Menu, Modal, Text, UnstyledButton } from '@mantine/core';
import { useAuth } from '@/lib/auth';
import { signOutAndClearLocalData } from '@/lib/auth/signOut';

function initials(email: string | null | undefined): string {
  if (!email) return '?';
  const local = email.split('@')[0] ?? '';
  return local.slice(0, 2).toUpperCase();
}

export function UserMenu() {
  const { user } = useAuth();
  // A sign-out is in flight: it can take a moment, and a second one must not start.
  const [busy, setBusy] = useState(false);
  // The sign-out stopped because changes made here have not reached the server.
  const [unsentChanges, setUnsentChanges] = useState(false);

  if (!user) return null;

  // Ends in a full page load, not a client navigation — see the helper. When it
  // answers `unsent-changes` it did nothing, and the choice goes to the operator.
  async function handleSignOut(discardUnsentChanges: boolean) {
    setBusy(true);
    try {
      const outcome = await signOutAndClearLocalData({ discardUnsentChanges });
      setUnsentChanges(outcome === 'unsent-changes');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Menu shadow="md" width={220} position="bottom-end">
        <Menu.Target>
          <UnstyledButton>
            <Group gap="xs">
              <Avatar size="sm" color="blue" radius="xl">
                {initials(user.email)}
              </Avatar>
              <Text size="sm" visibleFrom="sm">
                {user.email}
              </Text>
            </Group>
          </UnstyledButton>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Label>{user.email ?? 'Conta'}</Menu.Label>
          <Menu.Item onClick={() => handleSignOut(false)} color="red" disabled={busy}>
            Sair
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
      <Modal
        opened={unsentChanges}
        onClose={() => setUnsentChanges(false)}
        title="Há alterações que ainda não foram enviadas"
        centered
      >
        <Text size="sm">
          Algumas alterações feitas neste computador ainda não chegaram ao servidor, provavelmente
          por falta de conexão. Se você sair agora, elas serão perdidas, junto com os rascunhos de
          mensagens do chat.
        </Text>
        <Group justify="flex-end" mt="md">
          <Button variant="default" onClick={() => setUnsentChanges(false)} disabled={busy}>
            Continuar conectado
          </Button>
          <Button color="red" onClick={() => handleSignOut(true)} loading={busy}>
            Sair e descartar
          </Button>
        </Group>
      </Modal>
    </>
  );
}
