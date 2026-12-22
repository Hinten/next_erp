'use client';

import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Button, Group, Loader, Modal, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { AuditoriaDevolucao } from '@delfrance/schemas';
import type { AuditoriaDaDevolucao } from '@delfrance/data/pedido';
import {
  mensagemDeFalhaDaAuditoria,
  useAuditoriaMarketplace,
} from '@/lib/devolucao/auditoriaMarketplace';
import { AuditoriaDevolucaoResumo } from './AuditoriaDevolucaoResumo';

/** The notice for an Amazon origin under an audited operação (Amazon is phase 2). */
export const AVISO_AUDITORIA_AMAZON = 'Auditoria ainda não disponível para Amazon';

/** Said when the immediate check failed; the stub is already due for the sweep. */
export const AVISO_AUDITORIA_AGENDADA = 'Auditoria agendada — o sistema vai reconferir';

/**
 * The failure title for a devolução that already existed: there may be no stub,
 * so nothing is scheduled and the operator has to try again.
 */
export const AVISO_AUDITORIA_NAO_FEITA = 'Não foi possível auditar a devolução';

export interface MostrarAuditoriaOpcoes {
  /** Asked by hand for an existing devolução, not right after a creation commit. */
  readonly devolucaoExistente?: boolean;
}

export interface AuditoriaDevolucaoDialogProps {
  opened: boolean;
  /** The check is still running on the channel backend. */
  carregando: boolean;
  auditoria: AuditoriaDevolucao | null;
  onClose: () => void;
}

/** The verdict right after a devolução is saved: the Tarifas and Reputação cards. */
export function AuditoriaDevolucaoDialog({
  opened,
  carregando,
  auditoria,
  onClose,
}: AuditoriaDevolucaoDialogProps) {
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title="Auditoria da devolução no marketplace"
      size="lg"
      centered
    >
      <Stack gap="md">
        {carregando || auditoria === null ? (
          <Group gap="sm">
            <Loader size="sm" />
            <Text size="sm">Consultando o marketplace…</Text>
          </Group>
        ) : (
          <AuditoriaDevolucaoResumo auditoria={auditoria} />
        )}
        <Group justify="flex-end">
          <Button type="button" onClick={onClose}>
            {carregando ? 'Continuar sem esperar' : 'Fechar'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

export interface UseAuditoriaDevolucaoPromptResult {
  /**
   * After a devolução commit: nothing for `null`, the Amazon notice for
   * `amazonIndisponivel`, and for `agendada` the dialog — opened at once with a
   * loader, filled by the channel backend's answer. Resolves when the operator
   * closes it, so the caller's next step (the NF-e prompt, the navigation) waits.
   *
   * Best-effort: a failed check closes the dialog and says the audit is
   * scheduled — the stub the creation transaction wrote is due right away, so
   * the daily sweep answers it. With `devolucaoExistente` it says the audit was
   * NOT done instead: no stub may exist. Never throws for an expected channel
   * failure.
   */
  mostrarAuditoria: (
    auditoria: AuditoriaDaDevolucao,
    opcoes?: MostrarAuditoriaOpcoes,
  ) => Promise<void>;
  /** Render once in the view that owns the hook. */
  element: ReactNode;
}

export function useAuditoriaDevolucaoPrompt(): UseAuditoriaDevolucaoPromptResult {
  const { conferir } = useAuditoriaMarketplace();
  const [estado, setEstado] = useState<{
    carregando: boolean;
    auditoria: AuditoriaDevolucao | null;
  } | null>(null);
  // The pending promise's resolver — a ref: settled from the close handler.
  const resolveRef = useRef<(() => void) | null>(null);
  // Which opening is current, so a late answer never fills a closed dialog.
  const aberturaRef = useRef(0);

  const fechar = useCallback(() => {
    aberturaRef.current += 1;
    setEstado(null);
    const resolve = resolveRef.current;
    resolveRef.current = null;
    resolve?.();
  }, []);

  const mostrarAuditoria = useCallback(
    async (
      auditoria: AuditoriaDaDevolucao,
      { devolucaoExistente = false }: MostrarAuditoriaOpcoes = {},
    ): Promise<void> => {
      if (auditoria === null) return;
      if (auditoria.situacao === 'amazonIndisponivel') {
        notifications.show({
          // One notice even when a troca returns several Amazon sales.
          id: 'auditoria-devolucao-amazon',
          color: 'blue',
          message: AVISO_AUDITORIA_AMAZON,
        });
        return;
      }

      resolveRef.current?.();
      const abertura = ++aberturaRef.current;
      const fechada = new Promise<void>((resolve) => {
        resolveRef.current = resolve;
      });
      setEstado({ carregando: true, auditoria: null });

      // The caller waits for the DIALOG, not for the check: "Continuar sem
      // esperar" closes it while the backend is still reading the marketplace,
      // and the answer then lands in Firestore (the Incidentes panel) only.
      const inesperados: unknown[] = [];
      void conferir(auditoria).then(
        (lida) => {
          if (aberturaRef.current === abertura) setEstado({ carregando: false, auditoria: lida });
        },
        (err: unknown) => {
          const mensagem = mensagemDeFalhaDaAuditoria(err);
          const atual = aberturaRef.current === abertura;
          if (mensagem === null) {
            // Not a channel failure: surface it to the caller while it still
            // waits; once it moved on, let it surface as an unhandled rejection
            // rather than vanish.
            if (!atual) throw err;
            inesperados.push(err);
            fechar();
            return;
          }
          if (atual) fechar();
          notifications.show({
            color: 'yellow',
            title: devolucaoExistente ? AVISO_AUDITORIA_NAO_FEITA : AVISO_AUDITORIA_AGENDADA,
            message: mensagem,
            autoClose: 10000,
          });
        },
      );
      await fechada;
      if (inesperados.length > 0) throw inesperados[0];
    },
    [conferir, fechar],
  );

  const element = (
    <AuditoriaDevolucaoDialog
      opened={estado !== null}
      carregando={estado?.carregando ?? false}
      auditoria={estado?.auditoria ?? null}
      onClose={fechar}
    />
  );

  return { mostrarAuditoria, element };
}
