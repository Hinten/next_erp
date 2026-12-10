'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { Alert, Button, Group, Modal, Stack, TextInput } from '@mantine/core';
import { zodResolver } from '@hookform/resolvers/zod';
import { Controller, useForm } from 'react-hook-form';
import { PERM } from '@delfrance/auth';
import {
  mercadoLivreImportarPedidoInputSchema,
  type MercadoLivreImportarPedidoInput,
  type MercadoLivreImportarPedidoResult,
} from '@delfrance/schemas';

import { ContasSelecionadas } from '@/components/contaJobs/ContasSelecionadas';
import { usePermission } from '@/lib/auth';
import type { ContaRef } from '@/lib/marketplace/contaJobs/types';
import {
  MercadoLivreClientHttpError,
  MercadoLivreClientNetworkError,
  useMercadoLivreClient,
} from '@/lib/mercado-livre/client';
import { mercadoLivreErrorMessage } from '@/lib/mercado-livre/errors';

const formSchema = mercadoLivreImportarPedidoInputSchema.pick({ orderId: true });
type FormValues = Pick<MercadoLivreImportarPedidoInput, 'orderId'>;

export function ImportarPedidoDialog({ conta, onClose }: { conta: ContaRef; onClose: () => void }) {
  const client = useMercadoLivreClient();
  const { allowed: canReadOrder } = usePermission(PERM.pedido.read);
  const { control, handleSubmit } = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { orderId: '' },
  });
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MercadoLivreImportarPedidoResult | null>(null);

  async function submit({ orderId }: FormValues) {
    if (inFlight.current) return;
    if (!client) {
      setError('Faça login novamente para importar o pedido.');
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      setResult(await client.importarPedido({ integracaoId: conta.id, orderId }));
    } catch (err) {
      if (
        err instanceof MercadoLivreClientHttpError ||
        err instanceof MercadoLivreClientNetworkError
      ) {
        setError(
          mercadoLivreErrorMessage(err, {
            unknown: 'Não foi possível importar o pedido.',
            network:
              'Não foi possível confirmar o resultado. Tente importar o mesmo pedido novamente.',
          }),
        );
      } else {
        throw err;
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal
      opened
      onClose={() => {
        if (!inFlight.current) onClose();
      }}
      title="Importar pedido manualmente"
      centered
      withCloseButton={!busy}
      closeOnEscape={!busy}
      closeOnClickOutside={!busy}
    >
      <Stack>
        <ContasSelecionadas contas={[conta]} />
        {result ? (
          <>
            <Alert color="green" role="status">
              {result.created ? 'Pedido importado' : 'Pedido conferido com o Mercado Livre'}
            </Alert>
            <Group justify="flex-end">
              <Button variant="default" onClick={onClose}>
                Fechar
              </Button>
              {canReadOrder && (
                <Button
                  component={Link}
                  href={`/pedidos/${encodeURIComponent(result.pedidoId)}/editar`}
                >
                  Ver pedido
                </Button>
              )}
            </Group>
          </>
        ) : (
          <form onSubmit={(event) => void handleSubmit(submit)(event)}>
            <Stack>
              <Controller
                name="orderId"
                control={control}
                render={({ field, fieldState }) => (
                  <TextInput
                    {...field}
                    label="Número do pedido"
                    inputMode="numeric"
                    data-autofocus
                    disabled={busy}
                    error={fieldState.error?.message}
                  />
                )}
              />
              {error && <Alert color="red">{error}</Alert>}
              <Group justify="flex-end">
                <Button variant="default" disabled={busy} onClick={onClose}>
                  Cancelar
                </Button>
                <Button type="submit" loading={busy}>
                  Importar pedido
                </Button>
              </Group>
            </Stack>
          </form>
        )}
      </Stack>
    </Modal>
  );
}
