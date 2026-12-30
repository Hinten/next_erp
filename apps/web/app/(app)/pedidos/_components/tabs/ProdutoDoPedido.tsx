'use client';

import { useMemo, type ReactNode } from 'react';
import Link from 'next/link';
import { Anchor, Badge, Group, Stack, Text, Tooltip } from '@mantine/core';
import type { Firestore } from 'firebase/firestore';
import {
  INTEGRACAO_TIPO,
  ehMarketplace,
  nomeDoItem,
  type Produto,
  type ItemDoPedido,
} from '@delfrance/schemas';
import { useDocSnapshot } from '@delfrance/data/hooks';
import { useRecordPresence } from '@delfrance/ui';
import { integracaoCollection } from '@/lib/data/integracaoCollection';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { dereferenceOuterRef } from '@/lib/data/dereferenceOuterRef';
import { ProdutoThumbnail } from '@/components/ProdutoThumbnail';
import { ProdutoVariacaoLabel } from '../ProdutoVariacaoLabel';
import { useEstoqueDisponivel } from '../useEstoqueDisponivel';

export function useIntegracaoPedido(db: Firestore, integracaoOuterRef: unknown) {
  // The pedido's fulfillment depósito, resolved ONCE (integração →
  // `depositoOuterRef`) and shared by every item's stock badge (#427). Null
  // until an integração with a depósito is picked — the badge then falls back
  // to the all-depósito own sum. Same deref chain as the pedido-print assembler.
  const integracaoRef = useMemo(
    () => dereferenceOuterRef(db, integracaoOuterRef),
    [db, integracaoOuterRef],
  );
  const integracaoRefTyped = useMemo(
    () => (integracaoRef ? integracaoCollection.docRef(db, {}, integracaoRef.id) : null),
    [db, integracaoRef],
  );
  const { data: integracaoDoc } = useDocSnapshot(integracaoRefTyped);
  const ehAmazon = integracaoDoc?.data.tipo === INTEGRACAO_TIPO.amazon;
  const depositoId = useMemo(
    () => dereferenceOuterRef(db, integracaoDoc?.data.depositoOuterRef)?.id ?? null,
    [db, integracaoDoc],
  );
  // `null` = not known: the ref is malformed, or its doc is loading or missing.
  // A caller that unlocks something for a non-marketplace pedido must treat it
  // as a refusal. No integração at all is a plain "no".
  const canalMarketplace: boolean | null =
    integracaoOuterRef == null
      ? false
      : integracaoDoc
        ? ehMarketplace(integracaoDoc.data.tipo)
        : null;
  return { ehAmazon, depositoId, canalMarketplace };
}

export function useProdutoDoPedido(db: Firestore, produtoUid: string | null) {
  // Live produto doc (for the preview thumbnail / variation label / stock).
  const produtoRef = useMemo(
    () => (produtoUid ? produtoCollection.docRef(db, {}, produtoUid) : null),
    [db, produtoUid],
  );
  const produtoSnap = useDocSnapshot(produtoRef);
  const presence = useRecordPresence(produtoSnap, produtoRef);
  const produto: Produto | null = produtoSnap.data?.data ?? null;
  // ⚠️ Only `missing` may paint the badge below: the server was asked directly. An empty
  // snapshot alone is not proof, with `fromCache: false` either — a damaged local cache
  // reports a live produto that way. The question costs one read, and only for a line whose
  // produto looks missing. Until it is answered the line keeps its link: the produto page
  // says what is wrong with this browser.
  const produtoAusente = produtoRef !== null && presence === 'missing';
  return { produto, produtoAusente };
}

type Identidade = Partial<
  Pick<ItemDoPedido, 'produtoUid' | 'nomeDeVenda' | 'sku' | 'gtin' | 'mktplaceId'>
>;

export function ProdutoDoPedido({
  db,
  produtoUid,
  produto,
  produtoAusente,
  item,
  marked,
  depositoId,
  children,
}: {
  db: Firestore;
  produtoUid: string;
  produto: Produto | null;
  produtoAusente: boolean;
  item: Identidade | undefined;
  marked: boolean;
  depositoId: string | null;
  children?: ReactNode;
}) {
  // The live produto wins, but a line whose produto is gone still knows its own
  // SKU. Reading `produto?.sku` alone printed "Sem SKU" over a stored one.
  const skuDoItem = produto?.sku ?? item?.sku ?? null;
  const editId = produto?.paiId && !produto.paiId.includes('/') ? produto.paiId : produtoUid;
  // `id: produtoUid` immediately (own-badge starts before the doc lands); kit
  // fields fill in from the produto doc, so kits become kit-aware a beat later.
  const produtoParaEstoque = useMemo(
    () => ({
      id: produtoUid,
      ehKit: produto?.ehKit ?? false,
      componentesKit: produto?.componentesKit ?? null,
      // From the doc this component already subscribes to — no extra read.
      paiId: produto?.paiId ?? null,
      filhoUnicoId: produto?.filhoUnicoId ?? null,
    }),
    [produtoUid, produto?.ehKit, produto?.componentesKit, produto?.paiId, produto?.filhoUnicoId],
  );
  const estoque = useEstoqueDisponivel(db, produtoParaEstoque, depositoId);
  return (
    <Group gap="xs" wrap="nowrap" align="center">
      <ProdutoThumbnail db={db} produto={produto} />
      <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
        <Group gap={6} align="center">
          <Text size="sm" fw={500} td={marked ? 'line-through' : undefined} truncate>
            {nomeDoItem(item, produto)}
          </Text>
          {produtoAusente && (
            <Tooltip
              label="O produto vinculado não existe mais no cadastro. O nome e o SKU abaixo são os gravados no pedido."
              withArrow
            >
              <Badge size="xs" color="orange" variant="light">
                Produto removido
              </Badge>
            </Tooltip>
          )}
          {estoque !== null && (
            <Badge size="xs" color={estoque > 0 ? 'green' : 'red'}>
              {estoque} em estoque
            </Badge>
          )}
          {marked && (
            <Badge size="xs" color="gray" variant="light">
              Será excluída
            </Badge>
          )}
        </Group>
        <ProdutoVariacaoLabel db={db} produto={produto} />
        {/* A deleted produto has no page to open — render the SKU as plain
                  text rather than a link into a 404. */}
        {produtoAusente ? (
          <Text size="xs" c="dimmed">
            {skuDoItem ? `SKU: ${skuDoItem}` : 'Sem SKU'}
          </Text>
        ) : (
          <Anchor
            component={Link}
            href={`/produtos/${editId}/editar`}
            target="_blank"
            rel="noopener noreferrer"
            size="xs"
            c="dimmed"
          >
            {skuDoItem ? `SKU: ${skuDoItem}` : 'Sem SKU'}
          </Anchor>
        )}
      </Stack>
      {children}
    </Group>
  );
}

export function ProdutoSemVinculo({
  item,
  marked,
  children,
}: {
  item: Identidade | undefined;
  marked: boolean;
  children?: ReactNode;
}) {
  return (
    <Stack gap={4}>
      <Group gap={6} align="center" wrap="nowrap">
        {/* Same resolver as the bound row above — there is no produto doc
                  to read here, so it resolves from the item's own snapshot and
                  ends on the shared placeholder. */}
        <Text size="sm" fw={500} td={marked ? 'line-through' : undefined} truncate>
          {nomeDoItem(item, null)}
        </Text>
        <Tooltip
          label="Este item veio de um canal externo e não corresponde a nenhum produto cadastrado. Vincule um produto para movimentar estoque."
          withArrow
        >
          <Badge size="xs" color="yellow" variant="light">
            Não cadastrado
          </Badge>
        </Tooltip>
        {marked && (
          <Badge size="xs" color="gray" variant="light">
            Será excluída
          </Badge>
        )}
      </Group>
      {(item?.sku || item?.gtin || item?.mktplaceId) && (
        <Text size="xs" c="dimmed">
          {[
            item?.sku && `SKU: ${item.sku}`,
            item?.gtin && `GTIN: ${item.gtin}`,
            item?.mktplaceId && `Anúncio: ${item.mktplaceId}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      )}
      {children}
    </Stack>
  );
}
