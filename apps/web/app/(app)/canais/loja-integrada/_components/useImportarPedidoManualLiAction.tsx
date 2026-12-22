'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert, Button, Group, Modal, Stack, Text, TextInput } from '@mantine/core';
import { skipToken, useQuery } from '@tanstack/react-query';
import { FirebaseError } from 'firebase/app';
import {
  CODIGO_ERRO_LI,
  STATUS_PEDIDO_MANUAL_LI,
  numeroPedidoLiSchema,
  type CorpoPedidoManualLi,
  type Integracao,
  type StatusPedidoManualLi,
} from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';

import {
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
  useBackendLojaIntegrada,
} from '@/lib/loja-integrada/client';
import { mensagemBackendIndisponivel } from '@/lib/loja-integrada/erros';
import { contaRefFromRow, type ContaRef } from '@/lib/marketplace/contaJobs/types';

const ROTULO = 'Importar pedido manualmente';
const PRAZO_ACOMPANHAMENTO_MS = 60 * 60 * 1000;
const INTERVALO_STATUS_MS = 5_000;
const STATUS = STATUS_PEDIDO_MANUAL_LI;
const RESULTADOS: Record<StatusPedidoManualLi, { mensagem: string; cor: string }> = {
  [STATUS.pendente]: { mensagem: 'Em andamento', cor: 'blue' },
  [STATUS.sincronizado]: { mensagem: 'Pedido sincronizado com o ERP.', cor: 'green' },
  [STATUS.semMudanca]: { mensagem: 'O pedido já está atualizado no ERP.', cor: 'green' },
  [STATUS.obsoleto]: { mensagem: 'O ERP já tem uma versão mais recente do pedido.', cor: 'blue' },
  [STATUS.hub]: { mensagem: 'O pedido é gerenciado por um hub de integração.', cor: 'yellow' },
  [STATUS.situacaoDesconhecida]: {
    mensagem: 'Pedido disponível no ERP. Confira o aviso sobre a situação recebida da loja.',
    cor: 'yellow',
  },
  [STATUS.pedidoInexistente]: {
    mensagem: 'Pedido não encontrado nesta conta da Loja Integrada.',
    cor: 'red',
  },
  [STATUS.contaInexistente]: {
    mensagem: 'A conta da Loja Integrada não foi encontrada.',
    cor: 'red',
  },
  [STATUS.contaInativa]: { mensagem: 'A conta da Loja Integrada está inativa.', cor: 'red' },
  [STATUS.credencialAusente]: { mensagem: 'Cadastre o Personal Token da conta.', cor: 'red' },
  [STATUS.credencialInvalida]: { mensagem: 'Confira o Personal Token da conta.', cor: 'red' },
  [STATUS.contaParada]: { mensagem: 'Reconecte a conta da Loja Integrada.', cor: 'red' },
  [STATUS.chamadasDesligadas]: {
    mensagem: 'As chamadas à Loja Integrada estão desligadas.',
    cor: 'red',
  },
  [STATUS.recusado]: { mensagem: 'Não foi possível importar os dados do pedido.', cor: 'red' },
  [STATUS.tentativasEsgotadas]: {
    mensagem:
      'Não foi possível confirmar a importação. A sincronização automática pode tentar novamente.',
    cor: 'red',
  },
};

interface Solicitacao {
  readonly conta: ContaRef;
  readonly corpo: CorpoPedidoManualLi;
  readonly confirmada: boolean;
}

function erroDeLeituraPermanente(erro: unknown): boolean {
  return (
    erro instanceof LojaIntegradaClientHttpError &&
    erro.status < 500 &&
    erro.status !== 408 &&
    erro.status !== 429
  );
}

export function useImportarPedidoManualLiAction() {
  const { client, indisponivel } = useBackendLojaIntegrada();
  const [aberto, setAberto] = useState(false);
  const [conta, setConta] = useState<ContaRef | null>(null);
  const [numero, setNumero] = useState('');
  const [solicitacao, setSolicitacao] = useState<Solicitacao | null>(null);
  const [envio, setEnvio] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [prazoEncerrado, setPrazoEncerrado] = useState(false);
  const enviando = useRef(false);
  const consultaAtiva = solicitacao?.confirmada === true && client !== null;

  const consulta = useQuery({
    queryKey: [
      'loja-integrada',
      'pedido-manual',
      solicitacao?.conta.id,
      solicitacao?.corpo.solicitacaoId,
    ],
    queryFn: consultaAtiva
      ? ({ signal }) =>
          client.pedidoManual(solicitacao.conta.id, solicitacao.corpo.solicitacaoId, {
            sinal: signal,
          })
      : skipToken,
    enabled: aberto && consultaAtiva && !prazoEncerrado,
    refetchInterval: ({ state }) =>
      !prazoEncerrado &&
      !erroDeLeituraPermanente(state.error) &&
      (state.data === undefined || state.data.status === STATUS.pendente)
        ? INTERVALO_STATUS_MS
        : false,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const acompanhando = solicitacao?.confirmada === true;
  const status = consulta.data?.status ?? STATUS.pendente;
  const terminou = status !== STATUS.pendente || erroDeLeituraPermanente(consulta.error);

  useEffect(() => {
    if (!acompanhando || terminou) return;
    const timer = window.setTimeout(() => setPrazoEncerrado(true), PRAZO_ACOMPANHAMENTO_MS);
    return () => window.clearTimeout(timer);
  }, [acompanhando, terminou]);

  async function importar(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (client === null || conta === null || enviando.current || acompanhando) return;
    const lido = numeroPedidoLiSchema.safeParse(numero.trim());
    if (!lido.success) {
      setErro('Informe um número de pedido válido da Loja Integrada.');
      return;
    }
    const corpo =
      solicitacao?.conta.id === conta.id && solicitacao.corpo.numero === lido.data
        ? solicitacao.corpo
        : { numero: lido.data, solicitacaoId: crypto.randomUUID() };
    enviando.current = true;
    setEnvio(true);
    setErro(null);
    setSolicitacao({ conta, corpo, confirmada: false });
    try {
      await client.importarPedidoManual(conta.id, corpo);
      setSolicitacao({ conta, corpo, confirmada: true });
    } catch (err) {
      if (
        err instanceof LojaIntegradaClientHttpError &&
        (erroDeLeituraPermanente(err) ||
          err.code === CODIGO_ERRO_LI.chamadasDesligadas ||
          err.code === CODIGO_ERRO_LI.tarefasDesligadas)
      ) {
        setErro(err.message);
      } else {
        if (
          !(err instanceof LojaIntegradaClientHttpError) &&
          !(err instanceof LojaIntegradaClientNetworkError) &&
          !(err instanceof FirebaseError)
        ) {
          console.error('[loja-integrada] falha ao solicitar a importação de pedido', err);
        }
        setErro(
          'Não foi possível confirmar o envio. Tente novamente com o mesmo número de pedido.',
        );
      }
    } finally {
      enviando.current = false;
      setEnvio(false);
    }
  }

  const action: ActionConfig<Integracao> = {
    id: 'loja-integrada-importar-pedido-manual',
    label: ROTULO,
    requiresSelection: true,
    maxSelection: 1,
    run: (rows) => {
      const selecionada = rows[0];
      if (!selecionada || rows.length !== 1) return;
      if (
        solicitacao === null ||
        terminou ||
        (!acompanhando && solicitacao.conta.id !== selecionada.id)
      ) {
        setConta(contaRefFromRow(selecionada));
        setSolicitacao(null);
        setNumero('');
        setErro(null);
        setPrazoEncerrado(false);
      }
      setAberto(true);
    },
  };

  const resultado = RESULTADOS[status];
  const dialogo = (
    <Modal
      opened={aberto}
      onClose={() => {
        if (!enviando.current) setAberto(false);
      }}
      title={ROTULO}
      centered
      closeOnEscape={!envio}
      closeOnClickOutside={!envio}
      withCloseButton={!envio}
    >
      {acompanhando ? (
        <Stack>
          <Text size="sm">{`${solicitacao.conta.nome} · Pedido ${solicitacao.corpo.numero}`}</Text>
          {consulta.isError ? (
            <Alert color="red" role="alert">
              {erroDeLeituraPermanente(consulta.error) &&
              consulta.error instanceof LojaIntegradaClientHttpError
                ? consulta.error.message
                : 'Não foi possível consultar o resultado agora.'}
            </Alert>
          ) : (
            <Alert color={resultado.cor} role="status">
              {prazoEncerrado && !terminou
                ? 'O resultado ainda não foi confirmado.'
                : resultado.mensagem}
            </Alert>
          )}
          <Group justify="flex-end">
            {prazoEncerrado && !terminou && (
              <Button
                loading={consulta.isFetching}
                disabled={client === null}
                onClick={() => void consulta.refetch()}
              >
                Verificar resultado
              </Button>
            )}
            <Button variant="default" onClick={() => setAberto(false)}>
              Fechar
            </Button>
          </Group>
        </Stack>
      ) : (
        <form onSubmit={importar} noValidate>
          <Stack>
            <Text size="sm">{conta?.nome}</Text>
            <TextInput
              label="Número do pedido"
              inputMode="numeric"
              required
              data-autofocus
              value={numero}
              disabled={envio}
              onChange={(event) => {
                setNumero(event.currentTarget.value);
                setErro(null);
              }}
            />
            {indisponivel !== null && (
              <Alert color="yellow" role="alert">
                {mensagemBackendIndisponivel(indisponivel)}
              </Alert>
            )}
            {erro !== null && (
              <Alert color="red" role="alert">
                {erro}
              </Alert>
            )}
            <Group justify="flex-end">
              <Button variant="default" disabled={envio} onClick={() => setAberto(false)}>
                Cancelar
              </Button>
              <Button type="submit" disabled={client === null} loading={envio}>
                Importar
              </Button>
            </Group>
          </Stack>
        </form>
      )}
    </Modal>
  );
  return { action, dialogo };
}
