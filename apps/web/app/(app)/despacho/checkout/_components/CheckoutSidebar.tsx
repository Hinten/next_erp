'use client';

import { Divider, Select, Stack } from '@mantine/core';
import type { Firestore } from 'firebase/firestore';
import type { NFeHttpClient } from '@delfrance/integrations-nfe/http-provider';
import type { FreightHttpClient } from '@delfrance/integrations-freight-br/http-client';
import type { Pedido } from '@delfrance/schemas';
import type { AmazonClient } from '@/lib/amazon/client';
import type { LojaIntegradaClient } from '@/lib/loja-integrada/client';
import type { MercadoLivreClient } from '@/lib/mercado-livre/client';
import type { ShopeeClient } from '@/lib/shopee/client';
import type { CheckoutDanfeFormat } from '@/lib/checkout/nfeFlow';
import { NfeStatusTile } from './NfeStatusTile';
import { FreteSummary } from './FreteSummary';
import { OutrosCheckoutsPane } from './OutrosCheckoutsPane';
import { tiktokSellerOrderUrl } from '@/lib/checkout/etiqueta/providers/tiktok';
import { TikTokSellerLink } from './TikTokSellerLink';

const DANFE_OPTIONS: { value: CheckoutDanfeFormat; label: string }[] = [
  { value: 'simplificadoPdf', label: 'Simplificado PDF' },
  { value: 'simplificadoZpl2', label: 'Simplificado ZPL2' },
  { value: 'retrato', label: 'Retrato PDF' },
  { value: 'paisagem', label: 'Paisagem PDF' },
];

const ETIQUETA_OPTIONS: { value: 'pdf' | 'zpl2'; label: string }[] = [
  { value: 'pdf', label: 'PDF' },
  { value: 'zpl2', label: 'ZPL2' },
];

export interface CheckoutSidebarProps {
  db: Firestore;
  /**
   * the loaded pedido, or `null` between pedidos — the rail is always mounted so
   * the "Outros Checkouts" history stays visible; with no pedido it shows only
   * the print formats (which drive the reprints) and that history.
   */
  pedido: Pedido | null;
  pedidoId: string | null;
  /** current operator uid for the Outros-Checkouts query; `null` while unresolved. */
  uid: string | null;
  nfeClient: NFeHttpClient | null;
  freightClient: FreightHttpClient | null;
  mercadoLivreClient: MercadoLivreClient | null;
  shopeeClient: ShopeeClient | null;
  lojaIntegradaClient: LojaIntegradaClient | null;
  amazonClient: AmazonClient | null;
  formatoDanfe: CheckoutDanfeFormat;
  onFormatoDanfe: (v: CheckoutDanfeFormat) => void;
  formatoEtiqueta: 'pdf' | 'zpl2';
  onFormatoEtiqueta: (v: 'pdf' | 'zpl2') => void;
  /** re-fetch the loaded pedido (after an external freight edit). */
  onReload: () => void;
}

/**
 * The checkout right-rail: live NF-e status, a read-only frete summary
 * (link-out + reload), the DANFE / etiqueta print-format selects that drive both
 * the Salvar post-save and the reprints, and the "Outros Checkouts" reprint
 * panel. The print-target reliability lives in `OutroCheckoutModal` — this shell
 * just wires the pieces for the loaded pedido (the pedido-specific tiles only
 * when one is loaded).
 */
export function CheckoutSidebar({
  db,
  pedido,
  pedidoId,
  uid,
  nfeClient,
  freightClient,
  mercadoLivreClient,
  shopeeClient,
  lojaIntegradaClient,
  amazonClient,
  formatoDanfe,
  onFormatoDanfe,
  formatoEtiqueta,
  onFormatoEtiqueta,
  onReload,
}: CheckoutSidebarProps) {
  const tiktokUrl = pedido ? tiktokSellerOrderUrl(pedido.freteInicial) : null;
  return (
    <Stack gap="sm" w={240}>
      {pedido && pedidoId && (
        <>
          <NfeStatusTile db={db} pedidoId={pedidoId} mostrarXml={tiktokUrl !== null} />
          <FreteSummary pedidoId={pedidoId} frete={pedido.freteInicial} onReload={onReload} />

          <Divider />
        </>
      )}

      <Select
        label="Formato do DANFE"
        data={DANFE_OPTIONS}
        value={formatoDanfe}
        allowDeselect={false}
        onChange={(v) => v && onFormatoDanfe(v as CheckoutDanfeFormat)}
      />
      {tiktokUrl !== null ? (
        <TikTokSellerLink href={tiktokUrl} />
      ) : (
        <Select
          label="Formato da etiqueta"
          data={ETIQUETA_OPTIONS}
          value={formatoEtiqueta}
          allowDeselect={false}
          onChange={(v) => v && onFormatoEtiqueta(v as 'pdf' | 'zpl2')}
        />
      )}

      <Divider label="Outros checkouts" labelPosition="center" />
      <OutrosCheckoutsPane
        db={db}
        uid={uid}
        nfeClient={nfeClient}
        freightClient={freightClient}
        mercadoLivreClient={mercadoLivreClient}
        shopeeClient={shopeeClient}
        lojaIntegradaClient={lojaIntegradaClient}
        amazonClient={amazonClient}
        formatoDanfe={formatoDanfe}
        formatoEtiqueta={formatoEtiqueta}
      />
    </Stack>
  );
}
