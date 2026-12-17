'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Alert, Anchor, Badge, Button, Group, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCheck, IconRefresh } from '@tabler/icons-react';
import { PERM } from '@delfrance/auth';
import { CHAVE_AUDITORIA_DEVOLUCAO, lerAuditoriaDevolucao } from '@delfrance/schemas';
import { usePermission } from '@/lib/auth';
import {
  mensagemDeFalhaDaAuditoria,
  useAuditoriaMarketplace,
  type AlvoAuditoriaDevolucao,
} from '@/lib/devolucao/auditoriaMarketplace';
import { AuditoriaDevolucaoResumo, formatarMicrosAuditoria } from './AuditoriaDevolucaoResumo';
import { DIRECAO } from './direcao';

export interface AuditoriaDevolucaoPanelProps {
  /** The ORIGIN pedido — the one whose Incidentes tab holds the audit. */
  pedidoId: string;
  /** The audit incidente as stored (`subtipo: 'auditoria-devolucao'`). */
  incidente: Readonly<Record<string, unknown>>;
}

/**
 * "Auditar devolução no marketplace" on the origin pedido's audit incidente: the
 * stored verdict, when it was last checked and when the sweep looks again, plus
 * "Reconferir" (one check now, on the channel backend) and "Ciente" (the
 * operator saw it; resolves the aviso).
 *
 * ⚠️ Reads the block from the incidente snapshot the tab already holds — no
 * extra read — and writes nothing itself: the backend writes the block, and the
 * card refreshes through that same snapshot.
 *
 * ⚠️ Not gated on the pedido form's `disabled`: both buttons act on the audit,
 * never on this pedido document (the ML / Shopee claim panels' rule).
 */
export function AuditoriaDevolucaoPanel({ pedidoId, incidente }: AuditoriaDevolucaoPanelProps) {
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
      <AuditoriaDevolucaoResumo auditoria={auditoria} />
      <Group gap="lg" wrap="wrap">
        <Text size="xs" c="dimmed">
          Última conferência: {formatarMicrosAuditoria(auditoria.conferidoEmUs)}
        </Text>
        <Text size="xs" c="dimmed">
          Próxima conferência: {formatarMicrosAuditoria(auditoria.proximaConferenciaEm)}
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
