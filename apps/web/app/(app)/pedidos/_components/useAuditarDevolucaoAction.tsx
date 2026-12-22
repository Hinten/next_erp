'use client';

/**
 * "Auditar devolução" for a devolução that already exists — the one flow behind
 * the row action of both pedidos lists and the button in the sale's Incidentes
 * tab. (A NEW devolução is audited by its creation flow, `NovoPedidoView`.)
 *
 * It finds the (origin sale, devolução) pairs of the pedido, asks which one when
 * there are several, and opens the audit dialog, which calls the channel
 * backend. That backend re-validates everything and creates the audit when there
 * is none; an audit that already exists is simply checked again.
 *
 * Runs on fresh docs, never the list row: a hidden column strips fields from the
 * Pipeline-projected `row.data` (see `useDevolucaoIntegralAction`).
 */
import { useRef, type ReactNode } from 'react';
import { List, Stack, Text } from '@mantine/core';
import { IconReportSearch } from '@tabler/icons-react';
import { FirebaseError } from 'firebase/app';
import { PERM } from '@delfrance/auth';
import {
  localizarAuditoriasDevolucao,
  type AuditoriasLocalizadas,
  type ParAuditoria,
  type RecusaAuditoria,
} from '@delfrance/data/pedido';
import type { Pedido } from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';

import { usePermission } from '@/lib/auth/usePermission';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { showErrorNotification } from '@/lib/notifications/showErrorNotification';
import { createClientPedidoPort } from '@/lib/pedidos/clientPort';

import { AVISO_AUDITORIA_AMAZON, useAuditoriaDevolucaoPrompt } from './AuditoriaDevolucaoDialog';
import { useEscolhaDialog } from './ConfirmDialog';

export const ROTULO_AUDITAR_DEVOLUCAO = 'Auditar devolução';

/**
 * Everything the flow needs: the channel route requires pedido write, and the
 * browser reads the pedidos, the origin's `integracao` and the devolução's
 * `operacao` (fiscal) under the caller's own Firestore rules. Missing any of
 * them, the button could only ever fail.
 */
const PERMISSOES = PERM.pedido.read | PERM.pedido.write | PERM.integracao.read | PERM.fiscal.read;

/** The "do nothing" answer of the question — not a valid pair index. */
const VOLTAR = 'voltar';

export function mensagemDaRecusa(recusa: RecusaAuditoria): string {
  switch (recusa.motivo) {
    case 'pedidoNaoEncontrado':
      return 'Pedido não encontrado.';
    case 'semDevolucao':
      return 'Este pedido não tem devolução vinculada.';
    case 'pedidoDeTroca':
      return 'Este é o pedido de troca. Audite pela venda original.';
    case 'semOrigem':
      return 'Esta devolução não está vinculada a uma venda.';
    case 'amazon':
      return AVISO_AUDITORIA_AMAZON;
    case 'canalNaoAuditado':
      return 'Auditoria disponível apenas para Mercado Livre e Shopee.';
    case 'operacaoSemAuditoria':
      return recusa.operacaoNome === null
        ? 'A devolução precisa de uma operação com “Auditar devolução no marketplace” ativado.'
        : `Ative “Auditar devolução no marketplace” na operação “${recusa.operacaoNome}” e tente de novo.`;
  }
}

function rotuloDoPar(par: ParAuditoria): string {
  const devolucao = par.entradaNumero ?? par.entradaId;
  const venda = par.origemNumero ?? par.pedidoOrigemId;
  return `Devolução ${devolucao} · Venda ${venda}`;
}

export interface UseAuditarDevolucaoResult {
  /** Pedido write plus the reads the flow makes — see `PERMISSOES`. */
  readonly permitido: boolean;
  /** Resolves when the operator closes the result (or there was nothing to audit). */
  readonly auditar: (pedidoId: string) => Promise<void>;
  /** Render once in the view that owns the hook. */
  readonly element: ReactNode;
}

export function useAuditarDevolucao(): UseAuditarDevolucaoResult {
  const { allowed: permitido } = usePermission(PERMISSOES);
  const { mostrarAuditoria, element: resultado } = useAuditoriaDevolucaoPrompt();
  const { escolher, element: pergunta } = useEscolhaDialog<string>();
  // A second click while the first is still reading would open two checks.
  const emAndamento = useRef(false);

  async function escolherPar({ candidatas, recusadas }: AuditoriasLocalizadas) {
    if (candidatas.length === 1 && recusadas.length === 0) return candidatas[0];
    const resposta = await escolher({
      title: 'Qual devolução auditar?',
      message: (
        <Stack gap="xs">
          <Text size="sm">Este pedido tem mais de uma devolução ou venda vinculada.</Text>
          {recusadas.length > 0 && (
            <List size="sm" c="dimmed">
              {recusadas.map((r) => (
                <List.Item key={`${r.entradaId}/${r.pedidoOrigemId}`}>
                  {rotuloDoPar(r)}: {mensagemDaRecusa(r.recusa)}
                </List.Item>
              ))}
            </List>
          )}
        </Stack>
      ),
      opcoes: [
        ...candidatas.map((c, i) => ({
          value: String(i),
          label: rotuloDoPar(c),
          variant: 'light' as const,
        })),
        { value: VOLTAR, label: 'Voltar', variant: 'subtle' as const },
      ],
    });
    return resposta === VOLTAR ? undefined : candidatas[Number(resposta)];
  }

  async function executar(pedidoId: string) {
    let localizadas: AuditoriasLocalizadas;
    try {
      localizadas = await localizarAuditoriasDevolucao(
        createClientPedidoPort(getFirebaseFirestore()),
        pedidoId,
      );
    } catch (err) {
      if (!(err instanceof FirebaseError)) throw err;
      showErrorNotification({ title: ROTULO_AUDITAR_DEVOLUCAO, message: err.message });
      return;
    }

    if (localizadas.candidatas.length === 0) {
      const recusas = localizadas.recusa
        ? [localizadas.recusa]
        : localizadas.recusadas.map((r) => r.recusa);
      showErrorNotification({
        title: ROTULO_AUDITAR_DEVOLUCAO,
        message: [...new Set(recusas.map(mensagemDaRecusa))].join(' '),
        color: 'yellow',
      });
      return;
    }

    const par = await escolherPar(localizadas);
    if (par) await mostrarAuditoria(par.alvo, { devolucaoExistente: true });
  }

  async function auditar(pedidoId: string) {
    if (emAndamento.current) return;
    emAndamento.current = true;
    try {
      await executar(pedidoId);
    } finally {
      emAndamento.current = false;
    }
  }

  return {
    permitido,
    auditar,
    element: (
      <>
        {pergunta}
        {resultado}
      </>
    ),
  };
}

/** The row action; absent (not disabled) without the permissions the flow needs. */
export function useAuditarDevolucaoAction(): {
  readonly action: ActionConfig<Pedido> | null;
  readonly element: ReactNode;
} {
  const { permitido, auditar, element } = useAuditarDevolucao();
  if (!permitido) return { action: null, element };
  return {
    action: {
      id: 'auditar-devolucao',
      label: ROTULO_AUDITAR_DEVOLUCAO,
      icon: <IconReportSearch size={16} />,
      requiresSelection: true,
      maxSelection: 1,
      run: async (rows) => {
        const row = rows[0];
        if (row) await auditar(row.id);
      },
    },
    element,
  };
}
