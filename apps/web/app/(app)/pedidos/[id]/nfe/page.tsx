'use client';

/**
 * Per-pedido NF-e screen: lists every NF-e of the pedido (a pedido can hold
 * more than one — e.g. a contingency NF-e), each with its SEFAZ communication
 * history and, when aprovada, an inline cancelamento form. The pedidos table's
 * "Cancelar NF-e" action redirects here. Replaces the old inline dialog
 * (matching the old Flutter dedicated screen).
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  Anchor,
  Badge,
  Button,
  Card,
  Group,
  type MantineColor,
  Skeleton,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { IconLinkOff } from '@tabler/icons-react';
import { PERM } from '@delfrance/auth';
import { useDocSnapshot, useSnapshot } from '@delfrance/data/hooks';
import {
  envioSemResposta,
  ESTADO_NFE,
  type EstadoNFe,
  type Integracao,
  motivoNaoDesvincularNfe,
  nfeImprimivel,
  type Pedido,
} from '@delfrance/schemas';

import { RequirePerm } from '@/lib/auth';
import { DanfeMenu } from '@/components/DanfeMenu';
import { pedidoCollection } from '@/lib/data/pedidoCollection';
import { integracaoCollection } from '@/lib/data/integracaoCollection';
import { nfeCollection } from '@/lib/data/nfeCollection';
import { dereferenceOuterRef } from '@/lib/data/dereferenceOuterRef';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import {
  COR_ENVIO_SEM_RESPOSTA,
  ORIENTACAO_ENVIO_SEM_RESPOSTA,
  rotuloEstadoNfe,
} from '@/lib/nfe/envioSemResposta';

import { NfeHistory } from './_components/NfeHistory';
import { CancelarNFeForm } from './_components/CancelarNFeForm';
import { useCancelarPedidoPrompt } from './_components/useCancelarPedidoPrompt';
import { useDesvincularNfe } from '../../_components/useDesvincularNfe';

function estadoColor(estado: EstadoNFe): MantineColor {
  switch (estado) {
    case ESTADO_NFE.aprovada:
    case ESTADO_NFE.epecAprovado:
      return 'green';
    case ESTADO_NFE.rejeitada:
    case ESTADO_NFE.error:
      return 'red';
    case ESTADO_NFE.cancelada:
    case ESTADO_NFE.numeracaoInutilizada:
      return 'gray';
    case ESTADO_NFE.gerado:
    case ESTADO_NFE.enviando:
    case ESTADO_NFE.aguardandoResposta:
    case ESTADO_NFE.processamentoCompleto:
    case ESTADO_NFE.processamentoCancelado:
    default:
      return 'yellow';
  }
}

function PedidoNfeContent() {
  const params = useParams<{ id: string }>();
  const pedidoId = params.id;
  const db = getFirebaseFirestore();

  const pedidoRef = useMemo(() => pedidoCollection.docRef(db, {}, pedidoId), [db, pedidoId]);
  const { data: pedidoDoc } = useDocSnapshot(pedidoRef);
  // The issuing filial lives on the pedido's integração, not the pedido itself.
  const integracaoRef = useMemo(() => {
    const ref = pedidoDoc
      ? dereferenceOuterRef(db, (pedidoDoc.data as Pedido).integracaoPedidoOuterRef)
      : null;
    return ref ? integracaoCollection.docRef(db, {}, ref.id) : null;
  }, [db, pedidoDoc]);
  const { data: integracaoDoc } = useDocSnapshot(integracaoRef);
  const filialId = useMemo(() => {
    const ref = integracaoDoc
      ? dereferenceOuterRef(db, (integracaoDoc.data as Integracao).filialIntegracaoPedidoOuterRef)
      : null;
    return ref?.id ?? null;
  }, [db, integracaoDoc]);

  const nfeQuery = useMemo(() => nfeCollection.ref(db, { pedidoId }), [db, pedidoId]);
  const { data: nfes, loading } = useSnapshot(nfeQuery);

  // Owned here, not by CancelarNFeForm: a homologated cancelamento flips the
  // NF-e to `cancelada` through the snapshot above, which unmounts the form. A
  // dialog living inside it would vanish before the operator could answer.
  // ONE instance for the per-note button AND the post-cancel prompt's
  // "Desvincular" answer, so its confirm dialog renders once.
  const desvinculo = useDesvincularNfe();
  const { promptCancelarPedido, element: cancelarPedidoDialog } =
    useCancelarPedidoPrompt(desvinculo);
  const [desvinculando, setDesvinculando] = useState<string | null>(null);
  // The copy pedido that already holds a moved note: nothing further to move.
  const ehCopiaDesvinculo = (pedidoDoc?.data as Pedido | undefined)?.nfeDesvinculadaDe != null;

  async function desvincularNota(nfeId: string) {
    setDesvinculando(nfeId);
    try {
      await desvinculo.desvincular(pedidoId, { nfeId });
    } finally {
      setDesvinculando(null);
    }
  }

  return (
    <Stack p="md" gap="lg">
      {cancelarPedidoDialog}
      {desvinculo.element}
      <Group justify="space-between" align="center">
        <Title order={2}>Notas Fiscais do pedido</Title>
        <Anchor component={Link} href={`/pedidos/${pedidoId}/editar`}>
          Voltar ao pedido
        </Anchor>
      </Group>

      {loading && <Skeleton height={140} />}
      {!loading && (nfes ?? []).length === 0 && (
        <Text c="dimmed">Nenhuma NF-e emitida para este pedido.</Text>
      )}

      {(nfes ?? []).map((row) => {
        const nfe = row.data;
        const estado = nfe.estado as EstadoNFe;
        // A send SEFAZ never answered waits for the operator, not for SEFAZ.
        const semResposta = envioSemResposta(nfe);
        return (
          <Card key={row.id} withBorder>
            <Stack gap="sm">
              <Group justify="space-between" align="center" wrap="nowrap">
                <Group gap="sm" wrap="nowrap">
                  <Badge color={semResposta ? COR_ENVIO_SEM_RESPOSTA : estadoColor(estado)}>
                    {rotuloEstadoNfe(nfe)}
                  </Badge>
                  <Text fw={500}>
                    NF-e nº {nfe.numeracao} · série {nfe.serie}
                  </Text>
                </Group>
                {nfe.chave && (
                  <Text size="xs" ff="monospace" c="dimmed" truncate maw={360}>
                    {nfe.chave}
                  </Text>
                )}
              </Group>

              {filialId && nfe.chave ? (
                <NfeHistory filialId={filialId} chave={nfe.chave} />
              ) : (
                <Text size="sm" c="dimmed">
                  Sem chave — histórico de comunicações indisponível.
                </Text>
              )}

              {semResposta && (
                <Text size="sm" c="orange">
                  {ORIENTACAO_ENVIO_SEM_RESPOSTA}
                </Text>
              )}

              {estado === ESTADO_NFE.epecAprovado && (
                <Text size="sm" c="orange">
                  EPEC aprovado — aguardando a transmissão da NF-e completa à SEFAZ (automática
                  quando a contingência for desligada). Cancelamento e carta de correção ficam
                  disponíveis após a autorização.
                  {nfe.xml_epec_proc == null &&
                    ' O EPEC foi registrado por um envio anterior desta mesma NF-e, mas o ' +
                      'protocolo não foi recuperado: a DANFE sai após a transmissão da NF-e ' +
                      'completa.'}
                </Text>
              )}

              {(nfeImprimivel(nfe) || estado === ESTADO_NFE.cancelada) && (
                <Group gap="xs">
                  <DanfeMenu pedidoId={pedidoId} nfeId={row.id} />
                </Group>
              )}

              {estado === ESTADO_NFE.aprovada && (
                <CancelarNFeForm
                  pedidoId={pedidoId}
                  nfeId={row.id}
                  numero={nfe.numeracao}
                  // The copy is already `cancelado` and cannot be unlinked again:
                  // nothing left to ask once its note is cancelled.
                  onCancelamentoConcluido={
                    ehCopiaDesvinculo ? undefined : () => promptCancelarPedido(pedidoId, row.id)
                  }
                />
              )}

              {desvinculo.permitido &&
                !ehCopiaDesvinculo &&
                motivoNaoDesvincularNfe(nfe) === null && (
                  <Group gap="xs">
                    <Button
                      variant="light"
                      color="orange"
                      size="xs"
                      leftSection={<IconLinkOff size={14} />}
                      loading={desvinculando === row.id}
                      disabled={desvinculando !== null && desvinculando !== row.id}
                      onClick={() => void desvincularNota(row.id)}
                    >
                      Desvincular NF-e
                    </Button>
                    <Text size="xs" c="dimmed">
                      Move esta NF-e para um pedido cópia, para emitir uma nova neste pedido.
                    </Text>
                  </Group>
                )}
            </Stack>
          </Card>
        );
      })}
    </Stack>
  );
}

export default function PedidoNfePage() {
  return (
    <RequirePerm bit={PERM.nfe.read} redirectTo="/inicio">
      <PedidoNfeContent />
    </RequirePerm>
  );
}
