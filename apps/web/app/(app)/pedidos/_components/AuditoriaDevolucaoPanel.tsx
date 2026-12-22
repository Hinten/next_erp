'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Alert, Anchor, Badge, Button, Group, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCheck, IconRefresh } from '@tabler/icons-react';
import { PERM } from '@delfrance/auth';
import { useDocSnapshot } from '@delfrance/data/hooks';
import {
  CHAVE_AUDITORIA_DEVOLUCAO,
  lerAuditoriaDevolucao,
  linhasDevolvidas,
} from '@delfrance/schemas';
import { usePermission } from '@/lib/auth';
import { pedidoCollection } from '@/lib/data/pedidoCollection';
import {
  mensagemDeFalhaDaAuditoria,
  useAuditoriaMarketplace,
  type AlvoAuditoriaDevolucao,
} from '@/lib/devolucao/auditoriaMarketplace';
import type { DevolucoesAuditadas } from '@/lib/devolucao/useDevolucoesDaVenda';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { AuditoriaDevolucaoResumo, formatarMicrosAuditoria } from './AuditoriaDevolucaoResumo';
import { DIRECAO } from './direcao';
import { ItensDaDevolucao } from './ItensDaDevolucao';

export interface AuditoriaDevolucaoPanelProps {
  /** The ORIGIN pedido — the one whose Incidentes tab holds the audit. */
  pedidoId: string;
  /** The audit incidente as stored (`subtipo: 'auditoria-devolucao'`). */
  incidente: Readonly<Record<string, unknown>>;
  /** What this audit's amounts may repeat on, by its `entradaId`. */
  compararCom: (entradaId: string) => DevolucoesAuditadas;
}

/**
 * Which items the audited devolução returns — one listener on one document, by id. A
 * label only: while it loads, or when it cannot be read, nothing is shown and the
 * verdict stands on its own.
 */
function ItensDaEntrada({ entradaId }: { entradaId: string }) {
  const ref = useMemo(
    () => pedidoCollection.docRef(getFirebaseFirestore(), {}, entradaId),
    [entradaId],
  );
  const { data } = useDocSnapshot(ref);
  return data ? <ItensDaDevolucao itens={linhasDevolvidas(data.data.itens)} /> : null;
}

/**
 * "Auditar devolução no marketplace" on the origin pedido's audit incidente: the
 * stored verdict (with the day the sweep looks again), when it was last checked, plus
 * "Reconferir" (one check now, on the channel backend) and "Ciente" (the
 * operator saw it; resolves the aviso).
 *
 * ⚠️ Reads the block from the incidente snapshot the tab already holds and writes
 * nothing itself: the backend writes the block, and the card refreshes through that
 * same snapshot. The one extra read is the devolução, to name its items.
 *
 * ⚠️ Not gated on the pedido form's `disabled`: both buttons act on the audit,
 * never on this pedido document (the ML / Shopee claim panels' rule).
 */
export function AuditoriaDevolucaoPanel({
  pedidoId,
  incidente,
  compararCom,
}: AuditoriaDevolucaoPanelProps) {
  const auditoria = lerAuditoriaDevolucao(incidente[CHAVE_AUDITORIA_DEVOLUCAO]);
  const { conferir, ciente } = useAuditoriaMarketplace();
  const { allowed: podeAgir } = usePermission(PERM.pedido.write);
  const [executando, setExecutando] = useState<'reconferir' | 'ciente' | null>(null);

  if (auditoria === null) {
    return (
      <Alert color="gray" mt="sm">
        Os dados da auditoria desta devolução não puderam ser lidos.
      </Alert>
    );
  }

  const daVenda = compararCom(auditoria.entradaId);
  const alvo: AlvoAuditoriaDevolucao = {
    canal: auditoria.canal,
    integracaoId: auditoria.integracaoId,
    pedidoOrigemId: pedidoId,
    entradaId: auditoria.entradaId,
  };

  async function executar(acao: 'reconferir' | 'ciente') {
    setExecutando(acao);
    try {
      if (acao === 'reconferir') await conferir(alvo);
      else await ciente(alvo);
    } catch (err) {
      const mensagem = mensagemDeFalhaDaAuditoria(err);
      if (mensagem === null) throw err;
      notifications.show({
        color: 'red',
        title:
          acao === 'reconferir'
            ? 'Não foi possível reconferir agora'
            : 'Não foi possível registrar a ciência',
        message: mensagem,
      });
    } finally {
      setExecutando(null);
    }
  }

  return (
    <Stack gap="sm" mt="sm" data-testid="auditoria-devolucao-panel">
      <ItensDaEntrada entradaId={auditoria.entradaId} />
      <AuditoriaDevolucaoResumo
        auditoria={auditoria}
        devolucoesDaVenda={daVenda.devolucoes}
        auditoriasDaVenda={daVenda.auditorias}
      />
      <Group gap="lg" wrap="wrap">
        <Text size="xs" c="dimmed">
          Última conferência: {formatarMicrosAuditoria(auditoria.conferidoEmUs)}
        </Text>
        <Anchor component={Link} href={DIRECAO.entrada.editarPath(auditoria.entradaId)} size="xs">
          Abrir devolução
        </Anchor>
      </Group>
      <Group gap="xs">
        <Button
          type="button"
          size="xs"
          variant="light"
          leftSection={<IconRefresh size={14} />}
          loading={executando === 'reconferir'}
          disabled={!podeAgir || executando !== null}
          onClick={() => void executar('reconferir')}
        >
          Reconferir
        </Button>
        {auditoria.cienteEm === null ? (
          <Button
            type="button"
            size="xs"
            variant="default"
            leftSection={<IconCheck size={14} />}
            loading={executando === 'ciente'}
            disabled={!podeAgir || executando !== null}
            onClick={() => void executar('ciente')}
          >
            Ciente
          </Button>
        ) : (
          <Badge color="gray" variant="light">
            Ciente em {formatarMicrosAuditoria(auditoria.cienteEm)}
          </Badge>
        )}
      </Group>
    </Stack>
  );
}
