'use client';

/**
 * "Desvincular NF-e" — the one flow behind the `/pedidos` row action, the NF-e
 * screen's per-note button and the post-cancelamento prompt.
 *
 * It moves a pedido's NF-e (and its CC-e records) onto a NEW `cancelado` copy
 * pedido, so this pedido gets an empty slot and can emit a new NF-e with a new
 * número. A cancelled note otherwise holds the slot forever (a re-emit answers
 * `reused`). The move is ONE transaction in apps/nfe (`POST /desvincular`);
 * here we only pick the note, explain what happens, and call it.
 *
 * Reads run on a FRESH doc, never the list row: a hidden column strips fields
 * from the Pipeline-projected `row.data` (see `useDevolucaoIntegralAction`).
 */
import type { ReactNode } from 'react';
import { Stack, Text } from '@mantine/core';
import { FirebaseError } from 'firebase/app';
import { getDoc, getDocs } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';
import {
  NFeDesvinculoRecusadoError,
  NFeHttpError,
  NFeNetworkError,
  NFeTimeoutError,
} from '@delfrance/integrations-nfe/http-provider';
import { ESTADO_PEDIDO, motivoNaoDesvincularNfe, type Pedido } from '@delfrance/schemas';

import { usePermission } from '@/lib/auth/usePermission';
import { nfeCollection } from '@/lib/data/nfeCollection';
import { pedidoCollection } from '@/lib/data/pedidoCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { useNFeClient } from '@/lib/nfe/client';
import {
  confirmacaoDesvinculo,
  escolherNotaParaDesvincular,
  type NotaDoPedido,
} from '@/lib/nfe/desvincular';
import {
  showCopyableNotification,
  showErrorNotification,
} from '@/lib/notifications/showErrorNotification';

import { useConfirmDialog } from './ConfirmDialog';
import { DIRECAO } from './direcao';

const TITULO_ERRO = 'Desvincular NF-e';

export interface DesvincularNfeOpcoes {
  /** The note to move; omitted → the pedido's most recently modified one. */
  readonly nfeId?: string;
  /**
   * Skip the state-specific confirmation — ONLY for a caller whose own
   * question already said what happens (the post-cancelamento prompt's
   * "Desvincular para emitir nova NF-e" choice).
   */
  readonly semConfirmacao?: boolean;
}

export interface UseDesvincularNfeResult {
  /** Fiscal write AND pedido write — the route requires both. */
  readonly permitido: boolean;
  /** Resolves `true` once the note is on the copy (moved now or before). */
  readonly desvincular: (pedidoId: string, opcoes?: DesvincularNfeOpcoes) => Promise<boolean>;
  /** Render once in the view that owns the hook (the confirm dialog). */
  readonly element: ReactNode;
}

export function useDesvincularNfe(): UseDesvincularNfeResult {
  const { allowed: permitido } = usePermission(PERM.fiscal.write | PERM.pedido.write);
  const client = useNFeClient();
  const { confirm, element } = useConfirmDialog();

  async function desvincular(pedidoId: string, opcoes: DesvincularNfeOpcoes = {}) {
    if (!client) {
      showErrorNotification({ title: 'Não autenticado', message: 'Você não está logado.' });
      return false;
    }
    const db = getFirebaseFirestore();

    let alvo: NotaDoPedido | null;
    let pedido: Pedido | null;
    try {
      const [pedidoSnap, snap] = await Promise.all([
        getDoc(pedidoCollection.docRef(db, {}, pedidoId)),
        getDocs(nfeCollection.ref(db, { pedidoId })),
      ]);
      pedido = pedidoSnap.exists() ? pedidoSnap.data() : null;
      alvo = escolherNotaParaDesvincular(
        snap.docs.map((d) => ({ id: d.id, data: d.data() })),
        opcoes.nfeId,
      );
    } catch (err) {
      if (!(err instanceof FirebaseError)) throw err;
      showErrorNotification({ title: TITULO_ERRO, message: err.message });
      return false;
    }

    if (pedido === null) {
      showErrorNotification({ title: TITULO_ERRO, message: 'Pedido não encontrado.' });
      return false;
    }
    if (pedido.nfeDesvinculadaDe != null) {
      showErrorNotification({
        title: TITULO_ERRO,
        message:
          'Este pedido já é a cópia que guarda uma NF-e desvinculada. Cancele a NF-e ou faça ' +
          'a devolução a partir dele.',
      });
      return false;
    }
    if (alvo === null) {
      showErrorNotification({ title: TITULO_ERRO, message: 'Este pedido não tem NF-e.' });
      return false;
    }
    const motivo = motivoNaoDesvincularNfe(alvo.data);
    const chave = alvo.data.chave;
    if (motivo !== null || chave === null) {
      showErrorNotification({
        title: TITULO_ERRO,
        message: motivo ?? 'Esta NF-e não tem chave de acesso.',
      });
      return false;
    }

    if (!opcoes.semConfirmacao) {
      const texto = confirmacaoDesvinculo({
        nota: alvo.data,
        pedidoCancelado: pedido.estado === ESTADO_PEDIDO.cancelado,
        agoraMs: Date.now(),
      });
      const ok = await confirm({
        title: texto.title,
        message: (
          <Stack gap="xs">
            {texto.paragrafos.map((p) => (
              <Text key={p} size="sm">
                {p}
              </Text>
            ))}
          </Stack>
        ),
        confirmLabel: 'Desvincular',
        cancelLabel: 'Voltar',
        ...(texto.ciencia ? { ciencia: true as const } : {}),
      });
      if (!ok) return false;
    }

    try {
      const res = await client.desvincular(pedidoId, alvo.id, chave);
      const copia = res.numeroCopia ? `pedido ${res.numeroCopia}` : 'pedido cópia';
      const direcao = pedido.ehSaida === false ? 'entrada' : 'saida';
      showCopyableNotification({
        title: 'NF-e desvinculada',
        message: res.reused
          ? `A NF-e nº ${alvo.data.numeracao} já estava no ${copia}. Este pedido pode emitir uma nova NF-e.`
          : `A NF-e nº ${alvo.data.numeracao} foi movida para o ${copia}, no estado Cancelado. ` +
            'Este pedido pode emitir uma nova NF-e.',
        color: 'green',
        link: { href: DIRECAO[direcao].editarPath(res.pedidoCopiaId), label: 'Abrir pedido cópia' },
      });
      return true;
    } catch (err) {
      // ⚠️ Before the generic arm — a timeout IS an NFeNetworkError. The move is
      // one transaction and the copy id is deterministic, so repeating is safe:
      // a move that did land answers `reused`.
      if (err instanceof NFeTimeoutError) {
        showCopyableNotification({
          title: 'Tempo esgotado',
          message:
            'A resposta não chegou — a NF-e pode ter sido desvinculada. Confira o pedido; ' +
            'repetir é seguro.',
          color: 'yellow',
        });
        return false;
      }
      if (err instanceof NFeDesvinculoRecusadoError) {
        showErrorNotification({ title: 'NF-e não desvinculada', message: err.message });
        return false;
      }
      if (!(err instanceof NFeHttpError) && !(err instanceof NFeNetworkError)) throw err;
      showErrorNotification({ title: 'Falha ao desvincular a NF-e', message: err.message });
      return false;
    }
  }

  return { permitido, desvincular, element };
}
