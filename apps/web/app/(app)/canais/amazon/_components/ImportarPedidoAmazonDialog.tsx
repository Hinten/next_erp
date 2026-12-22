'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { Alert, Anchor, Button, Group, Modal, Stack, TextInput } from '@mantine/core';
import { useMutation, useQuery } from '@tanstack/react-query';
import { PERM } from '@delfrance/auth';
import {
  pedidoAmazonSchema,
  STATUS_IMPORTACAO_MANUAL_AMAZON as STATUS,
  type StatusImportacaoManualAmazon,
} from '@delfrance/schemas';

import { ContasSelecionadas } from '@/components/contaJobs/ContasSelecionadas';
import { useAmazonClient } from '@/lib/amazon/client';
import { AmazonBackendError, AmazonRedeError } from '@/lib/amazon/erros';
import { usePermission } from '@/lib/auth';
import type { ContaRef } from '@/lib/marketplace/contaJobs/types';

const DURACAO_CONSULTAS_MS = 120_000;
const INTERVALO_CONSULTAS_MS = 5_000;

const TITULOS: Readonly<Record<StatusImportacaoManualAmazon, string>> = {
  [STATUS.pendente]: 'Aguardando a importação',
  [STATUS.criado]: 'Pedido importado',
  [STATUS.atualizado]: 'Pedido atualizado',
  [STATUS.semMudanca]: 'O pedido já estava atualizado',
  [STATUS.ignorado]: 'Pedido não importado',
  [STATUS.falhou]: 'Não foi possível importar o pedido',
};

const MOTIVOS: Readonly<Record<string, string>> = {
  'cancelado-nao-importado': 'Este pedido já estava cancelado na Amazon.',
  'reversao-nao-importada': 'A Amazon já havia revertido este pedido.',
  'marketplace-estrangeiro': 'O pedido não pertence à Amazon Brasil.',
  'pedido-inexistente': 'Confira o número do pedido e a conta selecionada.',
  'conta-inexistente': 'A conta Amazon não foi encontrada.',
  'conta-inativa': 'A conta Amazon está inativa.',
  'vendedor-mudou': 'O vendedor da conta mudou. Comece uma nova importação.',
  'conta-nao-conectada': 'Conecte a conta à Amazon e tente novamente.',
  'credencial-ausente': 'Conecte a conta à Amazon e tente novamente.',
  'credencial-invalida': 'Reautentique a conta Amazon e tente novamente.',
  'conta-parada': 'Reautentique a conta Amazon e tente novamente.',
  'chamadas-desligadas': 'As chamadas à Amazon estão desligadas.',
  'sem-permissao': 'A Amazon não autorizou o acesso a este pedido.',
  'segredo-lwa-recusado': 'A Amazon recusou a credencial da integração.',
  'recusa-deterministica': 'O ERP não conseguiu usar os dados que a Amazon devolveu.',
  'cancelamento-recente': 'A Amazon cancelou o pedido há pouco. Tente novamente mais tarde.',
  'tentativas-esgotadas': 'O ERP esgotou as tentativas de importação. Tente novamente mais tarde.',
  'pos-processamento': 'O pedido foi salvo. O ERP não confirmou a conclusão das etapas seguintes.',
};

function mensagemErro(erro: unknown) {
  if (erro instanceof AmazonBackendError || erro instanceof AmazonRedeError) return erro.message;
  return 'Não foi possível falar com a integração Amazon. Tente novamente.';
}

export function ImportarPedidoAmazonDialog({
  conta,
  onClose,
}: {
  conta: ContaRef;
  onClose: () => void;
}) {
  const cliente = useAmazonClient();
  const { allowed: podeLerPedido } = usePermission(PERM.pedido.read);
  const [numero, setNumero] = useState('');
  const [erroNumero, setErroNumero] = useState<string | null>(null);
  const [solicitacaoId, setSolicitacaoId] = useState(() => crypto.randomUUID());
  const [inicioConsultas, setInicioConsultas] = useState<number | null>(null);

  const envio = useMutation({
    mutationFn: (amazonOrderId: string) => {
      if (cliente === null) throw new Error('Cliente Amazon indisponível');
      return cliente.importarPedidoManual({ integracaoId: conta.id, amazonOrderId, solicitacaoId });
    },
    onSuccess: () => setInicioConsultas(Date.now()),
  });

  const consulta = useQuery({
    queryKey: ['amazon-importacao-pedido', solicitacaoId],
    queryFn: ({ signal }) => {
      if (cliente === null) throw new Error('Cliente Amazon indisponível');
      return cliente.statusImportacaoPedidoManual(solicitacaoId, signal);
    },
    enabled: cliente !== null && inicioConsultas !== null,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: ({ state }) =>
      inicioConsultas !== null &&
      state.error === null &&
      state.data?.status === STATUS.pendente &&
      state.dataUpdatedAt - inicioConsultas < DURACAO_CONSULTAS_MS
        ? INTERVALO_CONSULTAS_MS
        : false,
  });

  const resultado = consulta.data;
  const final = resultado !== undefined && resultado.status !== STATUS.pendente;
  const pausada =
    inicioConsultas !== null &&
    (cliente === null ||
      consulta.isError ||
      consulta.dataUpdatedAt - inicioConsultas >= DURACAO_CONSULTAS_MS);
  const aguardando = inicioConsultas !== null && !final && !pausada;
  const ocupado = envio.isPending || aguardando;

  function importar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (cliente === null || ocupado || inicioConsultas !== null) return;
    const id = pedidoAmazonSchema.safeParse(numero.trim());
    if (!id.success) {
      setErroNumero('Digite o número no formato 123-1234567-1234567.');
      return;
    }
    envio.mutate(id.data);
  }

  function verificarNovamente() {
    setInicioConsultas(Date.now());
    void consulta.refetch();
  }

  return (
    <Modal
      opened
      centered
      title="Importar pedido manualmente"
      onClose={() => {
        if (!ocupado) onClose();
      }}
      withCloseButton={!ocupado}
      closeOnClickOutside={!ocupado}
      closeOnEscape={!ocupado}
    >
      <form noValidate onSubmit={importar}>
        <Stack>
          <ContasSelecionadas contas={[conta]} />
          <TextInput
            label="Número do pedido Amazon"
            placeholder="123-1234567-1234567"
            data-autofocus
            autoComplete="off"
            value={numero}
            disabled={envio.isPending || inicioConsultas !== null}
            error={erroNumero}
            onChange={(event) => {
              setNumero(event.currentTarget.value);
              setErroNumero(null);
              if (envio.isError) {
                setSolicitacaoId(crypto.randomUUID());
                envio.reset();
              }
            }}
          />
          {envio.isError && (
            <Alert color="red" role="alert">
              {mensagemErro(envio.error)}
            </Alert>
          )}
          {cliente === null && <Alert color="red">A integração Amazon está indisponível.</Alert>}
          {aguardando && <Alert role="status">Aguardando a importação…</Alert>}
          {pausada && !final && (
            <Alert color="yellow" role="status">
              {consulta.isError
                ? mensagemErro(consulta.error)
                : 'Ainda não há um resultado confirmado.'}
            </Alert>
          )}
          {final && (
            <Alert
              color={
                resultado.status === STATUS.falhou ? 'red' : resultado.motivo ? 'yellow' : 'blue'
              }
              title={TITULOS[resultado.status]}
              role="status"
            >
              {resultado.motivo === null
                ? null
                : (MOTIVOS[resultado.motivo] ?? 'A importação não foi concluída.')}
              {resultado.pedidoId !== null && podeLerPedido && (
                <Anchor
                  component={Link}
                  href={`/pedidos/${resultado.pedidoId}/editar`}
                  display="block"
                >
                  Abrir pedido
                </Anchor>
              )}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" disabled={ocupado} onClick={onClose}>
              {inicioConsultas === null ? 'Cancelar' : 'Fechar'}
            </Button>
            {inicioConsultas === null && (
              <Button type="submit" loading={envio.isPending} disabled={cliente === null}>
                Importar pedido
              </Button>
            )}
            {pausada && !final && (
              <Button
                onClick={verificarNovamente}
                loading={consulta.isFetching}
                disabled={cliente === null}
              >
                Verificar novamente
              </Button>
            )}
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
