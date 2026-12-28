'use client';

import Link from 'next/link';
import { Alert, Button, Stack, Text } from '@mantine/core';
import { CANAL_AUDITORIA_DEVOLUCAO_LABELS, type ConsultaDevolucao } from '@delfrance/schemas';
import type { AlvoConsultaDevolucao } from '@delfrance/data/pedido';
import { rotuloMotivoConsulta } from '@/lib/devolucao/auditoriaMarketplace';
import {
  CartoesDaAuditoria,
  formatarMicrosAuditoria,
  fraseRetencao,
} from './AuditoriaDevolucaoResumo';

/**
 * What the marketplace says about a return nobody created a devolução for yet.
 *
 * ⚠️ Nothing here is stored and nothing re-checks it, so the notice comes FIRST and no
 * wording may promise either. The saved audit starts with the devolução.
 *
 * ⚠️ `temDevolucao: null` means no return was CONFIRMED: nothing may then speak of
 * "this return", nor offer to create a devolução for it.
 */
export function ConsultaDevolucaoResumo({
  alvo,
  consulta,
}: {
  alvo: AlvoConsultaDevolucao;
  /** `null`: the marketplace answered, and shows no return nor claim for this sale. */
  consulta: ConsultaDevolucao | null;
}) {
  const canal = CANAL_AUDITORIA_DEVOLUCAO_LABELS[alvo.canal];
  if (consulta === null) {
    return (
      <Alert color="blue" title="Nenhuma devolução encontrada">
        {canal} não mostra devolução nem reclamação para esta venda.
      </Alert>
    );
  }
  const indisponivel = consulta.motivoIndisponivel !== null;
  const naoConfirmada = consulta.temDevolucao !== true;
  const retidoCentavos = consulta.tarifas.previa?.retidoCentavos ?? 0;
  return (
    <Stack gap="sm">
      {naoConfirmada && !indisponivel && (
        <Alert color="yellow" title="Devolução não confirmada">
          <Stack gap="xs">
            <Text size="sm">
              Não foi possível confirmar se existe devolução ou reclamação desta venda no
              marketplace ({canal}). Confira no painel do vendedor.
            </Text>
            {retidoCentavos > 0 && (
              <Text size="sm">{fraseRetencao(consulta.canal, retidoCentavos)}</Text>
            )}
          </Stack>
        </Alert>
      )}
      <Alert color="blue" title="Resultado não salvo">
        <Stack gap="xs" align="flex-start">
          <Text size="sm">
            Esta venda não tem devolução criada no sistema. Isto é só uma consulta: o resultado não
            fica salvo e não é reconferido automaticamente.
          </Text>
          {alvo.podeCriarDevolucao && !naoConfirmada && (
            <Button
              component={Link}
              href={`/pedidos/entradas/novo?devolucaoDe=${alvo.pedidoOrigemId}`}
              size="xs"
              variant="light"
            >
              Criar devolução integral
            </Button>
          )}
        </Stack>
      </Alert>
      {consulta.motivoIndisponivel === null ? (
        <CartoesDaAuditoria
          canal={consulta.canal}
          tarifas={consulta.tarifas}
          reputacao={consulta.reputacao}
          encerrada={false}
          ocultarPendentes={naoConfirmada}
          rotuloMotivo={rotuloMotivoConsulta}
        />
      ) : (
        <Alert color="gray" title="Auditoria indisponível">
          {rotuloMotivoConsulta(consulta.motivoIndisponivel)}
        </Alert>
      )}
      <Text size="xs" c="dimmed">
        {canal} · consultado em {formatarMicrosAuditoria(consulta.conferidoEmUs)}
      </Text>
    </Stack>
  );
}
