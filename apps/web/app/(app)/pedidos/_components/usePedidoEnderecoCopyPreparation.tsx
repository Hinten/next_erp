'use client';

import { useCallback, type ReactNode } from 'react';
import { Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { PERM } from '@delfrance/auth';
import {
  detectarEnderecosDeOutroCliente,
  ehEnderecoSemCliente,
  planejarCopiasDeEndereco,
} from '@delfrance/data/pedido';
import type { Pedido } from '@delfrance/schemas';
import { usePermission } from '@/lib/auth';
import { newDocId } from '@/lib/data/newDocId';
import { useConfirmDialog } from './ConfirmDialog';
import type { PedidoSubmitPreparation } from './PedidoForm';

export function usePedidoEnderecoCopyPreparation(): {
  prepareSubmit: (values: Pedido) => Promise<PedidoSubmitPreparation | false>;
  element: ReactNode;
} {
  const { allowed: canRead, loading: readLoading } = usePermission(PERM.endereco.read);
  const { allowed: canWrite, loading: writeLoading } = usePermission(PERM.endereco.write);
  const { confirm, element } = useConfirmDialog();

  const prepareSubmit = useCallback(
    async (values: Pedido): Promise<PedidoSubmitPreparation | false> => {
      const mismatches = detectarEnderecosDeOutroCliente(values);
      if (mismatches.length === 0) return { enderecoCopyPlan: null };

      if (readLoading || writeLoading) {
        notifications.show({
          color: 'yellow',
          message: 'As permissões de endereço ainda estão carregando. Tente salvar novamente.',
        });
        return false;
      }
      if (!canRead || !canWrite) {
        notifications.show({
          color: 'red',
          title: 'Sem permissão para copiar endereço',
          message:
            'Você precisa das permissões de leitura e escrita de endereço para salvar este pedido.',
        });
        return false;
      }

      const usos = new Set(mismatches.map((mismatch) => mismatch.uso));
      const semCliente = mismatches.filter((m) => ehEnderecoSemCliente(m.sourceOuterRef)).length;
      const plural = usos.size === 2;
      const sujeito = plural
        ? 'Os endereços fiscal e de entrega selecionados'
        : usos.has('fiscal')
          ? 'O endereço fiscal selecionado'
          : 'O endereço de entrega selecionado';
      // Every address was registered while the pedido had no cliente: nothing is
      // taken from another customer, the address just gets its owner.
      const confirmed = await confirm(
        semCliente === mismatches.length
          ? {
              title: 'Incluir endereço no cadastro do cliente?',
              message: (
                <Text>
                  {sujeito} {plural ? 'foram cadastrados' : 'foi cadastrado'} sem cliente e{' '}
                  {plural ? 'serão incluídos' : 'será incluído'} no cadastro do cliente deste
                  pedido. Se o cliente já tem esse endereço, clique em Revisar e selecione o
                  existente.
                </Text>
              ),
              confirmLabel: 'Incluir e salvar',
              cancelLabel: 'Revisar',
            }
          : {
              title: 'Copiar endereço para o cliente selecionado?',
              message: (
                <Text>
                  {sujeito}{' '}
                  {semCliente > 0
                    ? 'não pertencem ao cliente deste pedido.'
                    : `${plural ? 'pertencem' : 'pertence'} a outro cliente.`}{' '}
                  Uma cópia será criada para o cliente atual e o endereço original será mantido.
                </Text>
              ),
              confirmLabel: 'Copiar e salvar',
              cancelLabel: 'Revisar',
            },
      );
      if (!confirmed) return false;

      return { enderecoCopyPlan: planejarCopiasDeEndereco(values, newDocId) };
    },
    [canRead, canWrite, confirm, readLoading, writeLoading],
  );

  return { prepareSubmit, element };
}
