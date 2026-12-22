'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import {
  Alert,
  Anchor,
  Badge,
  Box,
  Button,
  Group,
  Paper,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { skipToken, useMutation, useQuery } from '@tanstack/react-query';
import { getDoc } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';
import { formatReais } from '@delfrance/core/money';
import { useSnapshot } from '@delfrance/data/hooks';
import {
  ESTADO_FRETE,
  INTEGRACAO_FRETE,
  ORIGEM_INCIDENTE_LABELS,
  STAGE_CLAIM_LABELS,
  STATUS_CLAIM,
  STATUS_CLAIM_LABELS,
  TIPO_INCIDENTE_LABELS,
  TIPO_RESOLUCAO,
  TIPO_RESOLUCAO_LABELS,
  flattenPedidoItens,
  itemSubtotal,
  nomeDoItem,
  normalizeProdutoId,
  parseRef,
  toOuterRefOrNull,
  type Incidente,
  type ItemDoPedido,
  type Pedido,
} from '@delfrance/schemas';
import { ProdutoFotoCell } from '@/components/ProdutoFotoCell';
import { usePermission } from '@/lib/auth/usePermission';
import { incidenteCollection } from '@/lib/data/incidenteCollection';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { useFreightClient } from '@/lib/freight/client';
import { freightErrorMessage } from '@/lib/freight/errorMessage';
import { formatDateTime, formatQuantidade } from '@/lib/pedido-print/format';

function ItemResumo({ item }: { item: ItemDoPedido }) {
  const db = getFirebaseFirestore();
  const id = normalizeProdutoId(item.produtoUid);
  const produto = useQuery({
    queryKey: ['pedido-item-produto', id],
    queryFn: id
      ? async () => (await getDoc(produtoCollection.docRef(db, {}, id))).data() ?? null
      : skipToken,
    staleTime: 60_000,
  });
  const nome = nomeDoItem(item, produto.data);
  const sku = produto.data?.sku || item.sku;
  const unitario = item.precoDeVenda - (item.descontoUnitario ?? 0);
  return (
    <Paper withBorder p="sm" component="article">
      <Group gap="md">
        <Group wrap="nowrap" style={{ flex: '1 1 18rem', minWidth: 0 }}>
          {id && produto.isPending ? (
            <Skeleton w={88} h={88} style={{ flexShrink: 0 }} />
          ) : (
            <ProdutoFotoCell db={db} produto={produto.data ?? null} size={88} alt={nome} />
          )}
          <Box>
            {id && produto.data ? (
              <Anchor
                component={Link}
                href={`/produtos/${encodeURIComponent(id)}/editar`}
                prefetch={false}
                fw={600}
              >
                {nome}
              </Anchor>
            ) : (
              <Text fw={600}>{nome}</Text>
            )}
            <Text size="sm" c="dimmed">
              {sku ? `SKU ${sku}` : 'Sem SKU'}
            </Text>
            {produto.isError && (
              <Text size="xs" c="orange">
                Não foi possível carregar o produto.
              </Text>
            )}
          </Box>
        </Group>
        <SimpleGrid
          cols={3}
          spacing="xs"
          style={{ flex: '1 1 20rem', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}
        >
          <Box>
            <Text size="xs" c="dimmed">
              Quantidade
            </Text>
            <Text size="sm">{formatQuantidade(item.quantidade)}</Text>
          </Box>
          <Box>
            <Text size="xs" c="dimmed">
              Preço unitário
            </Text>
            <Text size="sm">{formatReais(unitario)}</Text>
          </Box>
          <Box>
            <Text size="xs" c="dimmed">
              Total do item
            </Text>
            <Text size="sm" fw={600}>
              {formatReais(itemSubtotal(item))}
            </Text>
          </Box>
        </SimpleGrid>
      </Group>
    </Paper>
  );
}

function etiquetaDevolucaoId(resolucao: Incidente['resolucao']): string | null {
  const frete = resolucao?.frete;
  const id = frete?.printLabelId;
  if (
    !frete ||
    typeof id !== 'string' ||
    !id.trim() ||
    id.includes('/') ||
    frete.compraPendente ||
    frete.codigoDevolucao ||
    frete.validadeCodigo ||
    frete.estado === ESTADO_FRETE.cancelado ||
    frete.estado === ESTADO_FRETE.suspenso ||
    (frete.externalOptionIntegracao != null &&
      frete.externalOptionIntegracao !== INTEGRACAO_FRETE.melhorEnvios)
  ) {
    return null;
  }
  const conta = toOuterRefOrNull(frete.integracaoFreteOuterRef);
  if (!conta || parseRef(conta).collection !== 'int_frete') return null;

  const devolucao =
    frete.operacaoIncidente == null
      ? frete.ehReverso === true || resolucao?.tipo === TIPO_RESOLUCAO.etiquetaDeDevolucao
      : frete.operacaoIncidente === 'devolucao';
  return devolucao ? id : null;
}

function ReimprimirEtiquetaDevolucao({
  pedidoId,
  incidenteId,
}: {
  pedidoId: string;
  incidenteId: string;
}) {
  const { allowed } = usePermission(PERM.pedido.read | PERM.frete.read);
  const client = useFreightClient();
  const falha = 'Não foi possível abrir a etiqueta de devolução.';
  const etiqueta = useMutation({
    retry: false,
    mutationFn: async () => {
      if (!client) throw new Error(falha);
      const resultado = await client.incidente({ pedidoId, incidenteId, acao: 'imprimir' });
      if (resultado.tipo !== 'documento') throw new Error(falha);
      return resultado.url;
    },
  });
  if (!allowed || !client) return null;

  return (
    <Stack gap={4} mt={4}>
      <Group gap="xs">
        <Button
          type="button"
          size="compact-sm"
          variant="light"
          loading={etiqueta.isPending}
          onClick={() =>
            etiqueta.mutate(undefined, {
              onSuccess: (url) => {
                window.open(url, '_blank', 'noopener,noreferrer');
              },
            })
          }
        >
          Reimprimir etiqueta de devolução
        </Button>
        {etiqueta.data && (
          <Anchor href={etiqueta.data} target="_blank" rel="noopener noreferrer" size="sm">
            Abrir etiqueta
          </Anchor>
        )}
      </Group>
      {etiqueta.isError && (
        <Alert color="red">{freightErrorMessage(etiqueta.error) ?? falha}</Alert>
      )}
    </Stack>
  );
}

function IncidenteResumo({
  incidente,
  pedidoId,
  incidenteId,
}: {
  incidente: Incidente;
  pedidoId: string;
  incidenteId: string;
}) {
  const {
    origem,
    timestamp,
    tipo,
    motivoDoIncidente,
    comentarios,
    claimStatus,
    claimStage,
    resolucao,
  } = incidente;
  // A local resolution does not close a marketplace claim.
  const aberto = claimStatus != null ? claimStatus === STATUS_CLAIM.aberta : !resolucao;
  const etiquetaId = etiquetaDevolucaoId(resolucao);
  return (
    <Paper component="article" withBorder p="sm">
      <Stack gap={4}>
        <Group gap="xs">
          <Text fw={600} size="sm">
            {TIPO_INCIDENTE_LABELS[tipo]}
          </Text>
          <Badge variant="light" color={aberto ? 'orange' : 'teal'}>
            {claimStatus != null
              ? STATUS_CLAIM_LABELS[claimStatus]
              : aberto
                ? 'Em aberto'
                : 'Resolvido'}
          </Badge>
          {claimStage != null && <Text size="sm">{STAGE_CLAIM_LABELS[claimStage]}</Text>}
        </Group>
        <Text size="xs" c="dimmed">
          {timestamp != null ? formatDateTime(timestamp) : 'Sem data'} ·{' '}
          {origem != null ? ORIGEM_INCIDENTE_LABELS[origem] : 'Sem origem'}
        </Text>
        {motivoDoIncidente && <Text size="sm">Motivo: {motivoDoIncidente}</Text>}
        {comentarios && (
          <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
            {comentarios}
          </Text>
        )}
        {resolucao && (
          <Text size="sm">
            Resolução: {TIPO_RESOLUCAO_LABELS[resolucao.tipo]}
            {resolucao.data != null && ` · ${formatDateTime(resolucao.data)}`} · Despesa:{' '}
            {formatReais(resolucao.valor)}
          </Text>
        )}
        {etiquetaId && (
          <ReimprimirEtiquetaDevolucao
            key={`${pedidoId}/${etiquetaId}`}
            pedidoId={pedidoId}
            incidenteId={incidenteId}
          />
        )}
      </Stack>
    </Paper>
  );
}

function IncidentesResumo({ pedidoId }: { pedidoId: string }) {
  // Read just this subcollection. Sorting locally keeps undated legacy incidents.
  const ref = useMemo(
    () => incidenteCollection.ref(getFirebaseFirestore(), { pedidoId }),
    [pedidoId],
  );
  const { data, loading, error } = useSnapshot<Incidente>(ref);
  if (error)
    return <Alert color="orange">Não foi possível carregar os incidentes deste pedido.</Alert>;
  if (loading) return <Skeleton h={32} />;
  if (!data?.length) return null;
  const ordenados = [...data].sort(
    (a, b) => (a.data.timestamp ?? Infinity) - (b.data.timestamp ?? Infinity),
  );
  return (
    <Stack gap="xs">
      <Title order={3} size="h5">
        Incidentes e reclamações
      </Title>
      {ordenados.map(({ id, data }) => (
        <IncidenteResumo key={id} incidente={data} pedidoId={pedidoId} incidenteId={id} />
      ))}
    </Stack>
  );
}

export function PedidoSingleRowDetails({
  pedidoId,
  pedido,
}: {
  pedidoId: string;
  pedido: Pick<Pedido, 'itens' | 'observacoesInternas'>;
}) {
  const itens = flattenPedidoItens(pedido.itens ?? {});
  return (
    <Stack
      component="section"
      aria-label="Detalhes do pedido"
      gap="md"
      style={{ overflowWrap: 'anywhere' }}
    >
      {itens.length > 0 && (
        <Stack gap="xs">
          <Title order={3} size="h5">
            Itens do pedido
          </Title>
          {itens.map((item, index) => (
            <ItemResumo key={item.ensureUniqueId ?? index} item={item} />
          ))}
        </Stack>
      )}
      {pedido.observacoesInternas?.trim() && (
        <Paper withBorder p="sm" bg="var(--mantine-color-yellow-light)">
          <Title order={3} size="h5" mb={4}>
            Observações internas
          </Title>
          <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
            {pedido.observacoesInternas}
          </Text>
        </Paper>
      )}
      <IncidentesResumo pedidoId={pedidoId} />
    </Stack>
  );
}
