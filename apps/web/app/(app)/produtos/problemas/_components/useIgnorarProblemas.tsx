'use client';

import { useState, type ReactNode } from 'react';
import { Button, Group, Modal, Stack, Text, Textarea } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import {
  MAX_MOTIVO_IGNORAR_PROBLEMA,
  MAX_PROBLEMAS_POR_COMANDO,
  assinaturaDoProblema,
  type ComandoProblemasAnuncio,
  type ProblemaAnuncio,
} from '@delfrance/schemas';
import type { SnapshotRow } from '@delfrance/data/hooks';
import type { ActionConfig } from '@delfrance/ui';
import { AdminClientHttpError, AdminClientNetworkError } from '@/lib/firebase/callable';
import { comandarProblemasAnuncio, resumoDoComando } from '@/lib/problemasAnuncio/client';
import { CHAVE_PRODUTOS_COM_PROBLEMA } from '@/lib/problemasAnuncio/filtroProdutos';
import { CHAVE_CONTAGEM_PROBLEMAS } from '@/lib/problemasAnuncio/useContagemProblemas';

type Linha = SnapshotRow<ProblemaAnuncio>;

/**
 * "Ignorar" (asks for a reason) and "Reabrir" (undoes it). Each row travels with
 * the signature of the problem ON SCREEN, so one that changed meanwhile is
 * refused by the server instead of being hidden unseen.
 */
export function useIgnorarProblemas(): {
  ignorar: ActionConfig<ProblemaAnuncio>;
  reabrir: ActionConfig<ProblemaAnuncio>;
  element: ReactNode;
} {
  const queryClient = useQueryClient();
  const [pendente, setPendente] = useState<{ linhas: Linha[]; concluir: () => void } | null>(null);
  const [motivo, setMotivo] = useState('');
  const [enviando, setEnviando] = useState(false);

  /** `false` = the call failed and nothing is known to have changed. */
  async function enviar(comando: ComandoProblemasAnuncio): Promise<boolean> {
    try {
      const { completo, mensagem } = resumoDoComando(
        comando.acao,
        await comandarProblemasAnuncio(comando),
      );
      notifications.show({ color: completo ? 'green' : 'orange', message: mensagem });
      return true;
    } catch (err) {
      if (err instanceof AdminClientHttpError || err instanceof AdminClientNetworkError) {
        notifications.show({
          color: 'red',
          title: 'Não foi possível concluir',
          message: err.message,
        });
        return false;
      }
      throw err;
    } finally {
      // After a failure too: some rows may have been written before it.
      for (const queryKey of [CHAVE_CONTAGEM_PROBLEMAS, CHAVE_PRODUTOS_COM_PROBLEMA]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    }
  }

  function fechar() {
    pendente?.concluir();
    setPendente(null);
    setMotivo('');
  }

  async function confirmar() {
    if (!pendente) return;
    setEnviando(true);
    try {
      const enviado = await enviar({
        acao: 'ignorar',
        motivo: motivo.trim(),
        itens: pendente.linhas.map((l) => ({
          id: l.id,
          assinatura: assinaturaDoProblema(l.data),
        })),
      });
      // A failed call keeps the dialog open, with the reason still typed.
      if (enviado) fechar();
    } finally {
      setEnviando(false);
    }
  }

  const element = (
    <Modal
      opened={pendente !== null}
      onClose={() => {
        if (!enviando) fechar();
      }}
      title="Ignorar problemas"
    >
      <Stack>
        <Text size="sm">
          {pendente?.linhas.length ?? 0} problema(s) sairão da lista de abertos. Se o marketplace
          apontar um problema diferente no mesmo anúncio, ele volta para a lista.
        </Text>
        <Textarea
          label="Motivo"
          required
          autosize
          minRows={2}
          maxLength={MAX_MOTIVO_IGNORAR_PROBLEMA}
          value={motivo}
          onChange={(e) => setMotivo(e.currentTarget.value)}
          data-autofocus
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={fechar} disabled={enviando}>
            Cancelar
          </Button>
          <Button
            onClick={() => void confirmar()}
            loading={enviando}
            disabled={motivo.trim() === ''}
          >
            Ignorar
          </Button>
        </Group>
      </Stack>
    </Modal>
  );

  return {
    ignorar: {
      id: 'ignorar',
      label: 'Ignorar',
      requiresSelection: true,
      maxSelection: MAX_PROBLEMAS_POR_COMANDO,
      refreshOnComplete: true,
      // No row is ever refused: this declares what `run` reads, so hiding a
      // column cannot strip the signature's inputs from the projection.
      rowIneligibleReason: () => null,
      rowEligibilityFields: ['efeito', 'codigos'],
      run: (linhas) =>
        new Promise<void>((concluir) => {
          setPendente({ linhas: [...linhas], concluir });
        }),
    },
    reabrir: {
      id: 'reabrir',
      label: 'Reabrir',
      requiresSelection: true,
      maxSelection: MAX_PROBLEMAS_POR_COMANDO,
      refreshOnComplete: true,
      run: async (linhas) => {
        await enviar({ acao: 'reabrir', itens: linhas.map((l) => ({ id: l.id })) });
      },
    },
    element,
  };
}
