'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Alert, Anchor, Button, Group, Modal, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { idFromRef } from '@delfrance/schemas';
import { ClientePicker } from '@/components/pickers/ClientePicker';
import {
  useWhatsappClient,
  WhatsappClientHttpError,
  WhatsappClientNetworkError,
} from '@/lib/whatsapp/client';

/**
 * "Trocar cliente" for a WhatsApp conversation linked to the wrong cliente —
 * typically one created automatically from an unknown number. The backend moves
 * the conversation and the contact's identities together; the old cliente stays.
 */
export function TrocarClienteModal({
  opened,
  onClose,
  conversaId,
  clienteAtualId,
  clienteAtualNome,
}: {
  opened: boolean;
  onClose: () => void;
  conversaId: string;
  clienteAtualId: string;
  clienteAtualNome: string;
}) {
  const client = useWhatsappClient();
  const [selected, setSelected] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<WhatsappClientHttpError | WhatsappClientNetworkError | null>(
    null,
  );
  const novoId = typeof selected === 'string' ? idFromRef(selected) || null : null;
  const mesmoCliente = novoId === clienteAtualId;
  const conflito =
    error instanceof WhatsappClientHttpError && error.status === 409 ? error.vinculo : undefined;

  function fechar() {
    if (saving) return;
    setSelected(null);
    setError(null);
    onClose();
  }

  async function trocar() {
    if (!client || !novoId || mesmoCliente || saving) return;
    setSaving(true);
    setError(null);
    try {
      await client.trocarCliente(conversaId, { clienteAtualId, novoClienteId: novoId });
      notifications.show({ color: 'teal', message: 'Cliente da conversa alterado.' });
      setSelected(null);
      onClose();
    } catch (err) {
      if (err instanceof WhatsappClientHttpError || err instanceof WhatsappClientNetworkError)
        setError(err);
      else throw err;
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal opened={opened} onClose={fechar} title="Trocar cliente da conversa">
      <Stack>
        <Text size="sm">
          Cliente atual: <b>{clienteAtualNome}</b>
        </Text>
        <ClientePicker
          fieldName="trocarClienteConversa"
          value={selected}
          onChange={(next) => {
            setSelected(next);
            setError(null);
          }}
          disabled={saving}
          label="Novo cliente"
        />
        {mesmoCliente && (
          <Text size="sm" c="dimmed">
            Este já é o cliente da conversa.
          </Text>
        )}
        <Text size="sm" c="dimmed">
          As próximas mensagens deste contato irão para o novo cliente. As mensagens anteriores
          continuam nesta conversa, e o cliente atual não é excluído.
        </Text>
        {error && (
          <Alert color="red" title="Não foi possível trocar o cliente">
            {error.message}
            {conflito?.conversaId && conflito.conversaId !== conversaId && (
              <Anchor
                component={Link}
                href={`/chat/${encodeURIComponent(conflito.conversaId)}`}
                display="block"
                mt="xs"
              >
                Abrir a outra conversa
              </Anchor>
            )}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={fechar} disabled={saving}>
            Cancelar
          </Button>
          <Button
            loading={saving}
            disabled={!client || !novoId || mesmoCliente}
            onClick={() => void trocar()}
          >
            Trocar cliente
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
