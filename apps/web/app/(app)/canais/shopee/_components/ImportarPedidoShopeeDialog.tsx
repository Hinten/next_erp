'use client';

import { useRef, useState, type FormEvent } from 'react';
import { Alert, Button, Group, Modal, Stack, TextInput } from '@mantine/core';
import { useMutation } from '@tanstack/react-query';
import {
  orderSnImportacaoShopeeSchema,
  STATUS_IMPORTACAO_PEDIDO_SHOPEE,
  type RespostaImportarPedidoShopee,
} from '@delfrance/schemas';

import { ContasSelecionadas } from '@/components/contaJobs/ContasSelecionadas';
import type { ContaRef } from '@/lib/marketplace/contaJobs/types';
import {
  ShopeeClientHttpError,
  ShopeeClientNetworkError,
  useShopeeClient,
} from '@/lib/shopee/client';
import { descreverFalhaShopee } from '@/lib/shopee/erros';

const MENSAGEM_POR_STATUS = {
  [STATUS_IMPORTACAO_PEDIDO_SHOPEE.criado]: 'Pedido importado com sucesso.',
  [STATUS_IMPORTACAO_PEDIDO_SHOPEE.atualizado]: 'Pedido atualizado com sucesso.',
  [STATUS_IMPORTACAO_PEDIDO_SHOPEE.semAlteracoes]: 'O pedido já estava atualizado.',
} satisfies Record<RespostaImportarPedidoShopee['status'], string>;

const RESULTADO_INCERTO =
  'Não foi possível confirmar o resultado da importação. Tente o mesmo número novamente.';

function mensagemDeFalha(err: unknown): string {
  if (
    err instanceof ShopeeClientNetworkError ||
    (err instanceof ShopeeClientHttpError &&
      (err.status === 408 || err.status === 504 || (err.status >= 500 && err.code === null)))
  ) {
    return RESULTADO_INCERTO;
  }
  return descreverFalhaShopee(err, { desconhecido: RESULTADO_INCERTO }).mensagem;
}

export function ImportarPedidoShopeeDialog({
  conta,
  onClose,
}: {
  conta: ContaRef;
  onClose: () => void;
}) {
  const client = useShopeeClient();
  const [orderSn, setOrderSn] = useState('');
  const enviando = useRef(false);
  const numero = orderSnImportacaoShopeeSchema.safeParse(orderSn);
  const importacao = useMutation({
    mutationFn: (numeroPedido: string) => {
      if (client === null) throw new Error('Faça login novamente para importar o pedido.');
      return client.importarPedido({ integracaoId: conta.id, orderSn: numeroPedido });
    },
    retry: false,
    onSettled: () => {
      enviando.current = false;
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (client === null || !numero.success || enviando.current || importacao.isPending) return;
    enviando.current = true;
    importacao.mutate(numero.data);
  }

  return (
    <Modal
      opened
      centered
      title="Importar pedido manualmente"
      onClose={onClose}
      closeOnClickOutside={!importacao.isPending}
      closeOnEscape={!importacao.isPending}
      withCloseButton={!importacao.isPending}
    >
      <form onSubmit={submit} aria-busy={importacao.isPending}>
        <Stack>
          <ContasSelecionadas contas={[conta]} />
          <TextInput
            label="Número do pedido"
            value={orderSn}
            onChange={(event) => {
              setOrderSn(event.currentTarget.value);
              importacao.reset();
            }}
            error={orderSn.trim() !== '' && !numero.success ? 'Informe um único número.' : null}
            disabled={importacao.isPending}
            data-autofocus
          />
          {client === null && (
            <Alert color="red">Faça login novamente para importar o pedido.</Alert>
          )}
          {importacao.isError && <Alert color="red">{mensagemDeFalha(importacao.error)}</Alert>}
          {importacao.data && (
            <Alert color="green" role="status">
              {MENSAGEM_POR_STATUS[importacao.data.status]}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button
              type="button"
              variant="default"
              onClick={onClose}
              disabled={importacao.isPending}
            >
              {importacao.isSuccess ? 'Fechar' : 'Cancelar'}
            </Button>
            <Button
              type="submit"
              loading={importacao.isPending}
              disabled={client === null || !numero.success}
            >
              Importar pedido
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
