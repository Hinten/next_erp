'use client';

import { useRef, useState } from 'react';
import { Alert, Button, Group, Loader, Modal, Paper, Select, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery } from '@tanstack/react-query';
import { idFromRef, mesmoDestinoWhatsapp, type Conversa } from '@delfrance/schemas';
import {
  useWhatsappClient,
  WhatsappClientHttpError,
  WhatsappClientNetworkError,
} from '@/lib/whatsapp/client';

export function WhatsappModelosModal({
  conversaId,
  conversa,
  atual,
  onClose,
}: {
  conversaId: string;
  conversa: Conversa;
  atual: Conversa;
  onClose: () => void;
}) {
  const client = useWhatsappClient();
  const [selecao, selecionar] = useState<string | null>(null);
  const [erro, mostrarErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const pendente = useRef(false);
  const destino = conversa.whatsappDestino;
  const integracao = idFromRef(conversa.integracaoOuterRef ?? '');
  const valido =
    integracao &&
    destino &&
    mesmoDestinoWhatsapp(destino, atual.whatsappDestino) &&
    integracao === idFromRef(atual.integracaoOuterRef ?? '');
  const lista = useQuery({
    queryKey: ['whatsapp-modelos', conversaId, integracao],
    queryFn: () => client!.templates(conversaId),
    enabled: !!client && !!valido,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const modelos = lista.data?.modelos ?? [];
  const modelo = modelos.find((m) => m.versao === selecao);
  function atualizar() {
    selecionar(null);
    mostrarErro(null);
    void lista.refetch();
  }
  async function enviar() {
    if (
      !valido ||
      !client ||
      !modelo ||
      !destino ||
      !integracao ||
      pendente.current ||
      erro ||
      lista.isFetching ||
      lista.isError
    )
      return;
    pendente.current = true;
    setEnviando(true);
    try {
      const { id, nome, versao } = modelo;
      const result = await client.templateMessage(conversaId, {
        whatsappDestino: destino,
        whatsappIntegracaoId: integracao,
        modelo: { id, nome, versao },
      });
      notifications.show({
        color: 'teal',
        message: result.enviado
          ? 'Modelo enviado ao WhatsApp.'
          : 'Envio registrado. Acompanhe o status na conversa.',
      });
      onClose();
    } catch (err) {
      if (err instanceof WhatsappClientNetworkError)
        mostrarErro(
          'Não foi possível confirmar o envio. Confira a conversa antes de tentar novamente.',
        );
      else if (err instanceof WhatsappClientHttpError) mostrarErro(err.message);
      else throw err;
    } finally {
      pendente.current = false;
      setEnviando(false);
    }
  }
  return (
    <Modal
      opened
      onClose={() => {
        if (!pendente.current) onClose();
      }}
      title="Enviar modelo"
      centered
      size="lg"
      withCloseButton={!enviando}
    >
      <Stack>
        <Text size="sm">
          Destinatário: <strong>{conversa.nome}</strong>
        </Text>
        {!valido ? (
          <Alert color="red">
            Confira a integração e o vínculo do destinatário. Feche e abra os modelos novamente.
          </Alert>
        ) : !client ? (
          <Alert color="red">WhatsApp indisponível. Confira sua conexão.</Alert>
        ) : lista.isFetching ? (
          <Group>
            <Loader size="sm" />
            Carregando modelos…
          </Group>
        ) : lista.isError || erro ? (
          <Alert color="red">
            {erro ?? lista.error?.message}
            <Button display="block" mt="xs" variant="light" onClick={atualizar}>
              Atualizar lista
            </Button>
          </Alert>
        ) : !modelos.length ? (
          <Alert>
            Nenhum modelo aprovado sem campos para preencher está disponível.
            <Button display="block" mt="xs" variant="light" onClick={atualizar}>
              Atualizar lista
            </Button>
          </Alert>
        ) : (
          <>
            <Select
              label="Modelo aprovado"
              placeholder="Buscar por nome ou idioma"
              searchable
              nothingFoundMessage="Nenhum modelo encontrado"
              disabled={enviando}
              data={modelos.map((m) => ({ value: m.versao, label: m.nome + ' · ' + m.idioma }))}
              value={selecao}
              onChange={selecionar}
            />
            {modelo && (
              <Paper withBorder p="sm">
                <Text size="xs" c="dimmed" mb="xs">
                  Prévia da mensagem
                </Text>
                <Text style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {modelo.conteudo}
                </Text>
              </Paper>
            )}
          </>
        )}
        <Group justify="flex-end">
          <Button variant="default" disabled={enviando} onClick={onClose}>
            Cancelar
          </Button>
          <Button
            loading={enviando}
            disabled={!valido || !modelo || !!erro || lista.isFetching || lista.isError}
            onClick={() => void enviar()}
          >
            Enviar
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
