'use client';

import { useCallback, useMemo } from 'react';
import { Badge, Button, Divider, Group, Modal, Stack, Text } from '@mantine/core';
import { IconPrinter, IconTruck } from '@tabler/icons-react';
import type { Firestore } from 'firebase/firestore';
import { MODALIDADE_FRETE } from '@delfrance/schemas';
import type { NFeHttpClient } from '@delfrance/integrations-nfe/http-provider';
import type { FreightHttpClient } from '@delfrance/integrations-freight-br/http-client';
import type { AmazonClient } from '@/lib/amazon/client';
import type { LojaIntegradaClient } from '@/lib/loja-integrada/client';
import type { MercadoLivreClient } from '@/lib/mercado-livre/client';
import type { ShopeeClient } from '@/lib/shopee/client';
import { useEscolherEnvio } from '@/components/etiqueta/EscolherEnvioDialog';
import {
  showCopyableNotification,
  showErrorNotification,
} from '@/lib/notifications/showErrorNotification';
import {
  reprintCheckoutDanfe,
  reprintCheckoutEtiqueta,
  type ReprintDanfeResult,
  type ReprintEtiquetaResult,
} from '@/lib/checkout/reprintCheckout';
import type { CheckoutDanfeFormat } from '@/lib/checkout/nfeFlow';
import type { EtiquetaProviderUi } from '@/lib/checkout/etiqueta/types';
import { tiktokSellerOrderUrl } from '@/lib/checkout/etiqueta/providers/tiktok';
import { NfeStatusTile } from './NfeStatusTile';
import { TikTokSellerLink } from './TikTokSellerLink';
import { usePrintInFlight } from './usePrintInFlight';
import { useConfirm } from './useConfirm';
import type { OutroCheckoutRow } from './useOutrosCheckouts';

/**
 * Compile-time exhaustiveness guard for the two report switches below.
 *
 * ⚠️ Both switches are pure side effect (they only fire a toast), so a missing
 * arm is invisible at runtime: just silence. Silence is precisely the failure
 * these reporters exist to remove: the stage times out, the mutex releases
 * correctly, and the operator still sees nothing. `@typescript-eslint/switch-
 * exhaustiveness-check` (enabled repo-wide since 1a553b84f) reds lint on a
 * missing arm, and this guard reds `tsc` as well, so the check does not hang on
 * the lint config alone.
 */
function assertNever(value: never): never {
  throw new Error(`Unhandled reprint result: ${JSON.stringify(value)}`);
}

function reportDanfe(r: ReprintDanfeResult): void {
  switch (r.status) {
    case 'printed':
      showCopyableNotification({
        title: 'DANFE',
        message: 'DANFE enviado para impressão.',
        color: 'green',
      });
      break;
    case 'downloaded':
      showCopyableNotification({
        title: 'DANFE',
        message: 'Impressora indisponível — DANFE baixado.',
        color: 'blue',
      });
      break;
    case 'pending':
      showCopyableNotification({
        title: 'NF-e',
        message: 'NF-e em processamento — reimprima quando aprovada.',
        color: 'yellow',
      });
      break;
    case 'no-nfe':
    case 'error':
      showErrorNotification(r.notification);
      break;
    case 'timeout':
      // Same wedge as the etiqueta twin: this button shares the print mutex, so
      // a stall here spun BOTH buttons with no toast.
      showErrorNotification({
        title: 'NF-e',
        message: `${r.message} Nada foi impresso. Verifique a conexão e tente novamente.`,
      });
      break;
    default:
      return assertNever(r);
  }
}

function reportEtiqueta(r: ReprintEtiquetaResult): void {
  switch (r.status) {
    case 'printed':
      showCopyableNotification({
        title: 'Etiqueta',
        message: 'Etiqueta enviada para impressão.',
        color: 'green',
      });
      break;
    case 'opened':
      // The label URL opened in a new tab (Melhor Envio) — it did NOT go to the
      // local print agent; say so, or an operator chasing a missing print is misled.
      showCopyableNotification({
        title: 'Etiqueta',
        message: 'Etiqueta aberta em nova aba.',
        color: 'green',
      });
      break;
    case 'skipped':
      // semFrete, the operator declined the posted-reprint risk, or cancelled
      // the Shopee pickup/drop-off question — all the operator's own choice, silent
      break;
    case 'needs-quote':
      showCopyableNotification({
        title: 'Etiqueta',
        message: 'Selecione um serviço de frete no pedido antes de gerar a etiqueta.',
        color: 'yellow',
      });
      break;
    case 'unsupported':
      showCopyableNotification({ title: 'Etiqueta', message: r.reason, color: 'yellow' });
      break;
    case 'error':
      showErrorNotification({ title: 'Etiqueta', message: r.message });
      break;
    case 'timeout':
      // Names the stage that hung. Before this, the same condition produced NO
      // toast at all — both buttons simply spun forever on the shared print
      // mutex, which is indistinguishable from a slow printer.
      showErrorNotification({
        title: 'Etiqueta',
        message: `${r.message} Nada foi impresso. Verifique a conexão e tente novamente.`,
      });
      break;
    default:
      // ⚠️ Exhaustiveness backstop. A missing arm here is SILENT — no toast, and
      // the operator sees exactly the "it froze" symptom this module exists to
      // remove. `@typescript-eslint/switch-exhaustiveness-check` is not enabled
      // in this repo, so nothing else catches it; this makes a new
      // `ReprintEtiquetaResult` member a typecheck error instead.
      return assertNever(r);
    case 'no-pedido':
      showErrorNotification({ title: 'Etiqueta', message: 'Pedido não encontrado.' });
      break;
    case 'no-frete':
      showCopyableNotification({
        title: 'Etiqueta',
        message: 'Este pedido não possui frete.',
        color: 'yellow',
      });
      break;
    case 'no-integration':
      showCopyableNotification({
        title: 'Etiqueta',
        // An imported Loja Integrada order carries WHY (no endereço, no freight
        // integration on its conta); every other pedido keeps the generic line.
        message: r.mensagem ?? 'Este frete não possui integração com transportadora.',
        color: 'yellow',
      });
      break;
  }
}

export interface OutroCheckoutModalProps {
  /** The FROZEN row to reprint; `null` closes the modal. */
  row: OutroCheckoutRow | null;
  onClose: () => void;
  db: Firestore;
  nfeClient: NFeHttpClient | null;
  freightClient: FreightHttpClient | null;
  mercadoLivreClient: MercadoLivreClient | null;
  shopeeClient: ShopeeClient | null;
  lojaIntegradaClient: LojaIntegradaClient | null;
  amazonClient: AmazonClient | null;
  formatoDanfe: CheckoutDanfeFormat;
  formatoEtiqueta: 'pdf' | 'zpl2';
}

/**
 * Reprint dialog for one past checkout (the "Outros Checkouts" row action).
 *
 * The wrong-label-bug armor lives here: the modal renders a FROZEN `row`
 * captured by the parent at click time (never an index into a live-reordering
 * list), and every reprint action derives its target from `row.pedidoId` — the
 * row's own id parsed from its doc path — passed straight into the reprint
 * helpers, which re-fetch THAT pedido's live frete. No shared "current pedido"
 * ref is ever read. A `usePrintInFlight` mutex drops a double-click so the local
 * print agent can't be POSTed twice.
 */
export function OutroCheckoutModal({
  row,
  onClose,
  db,
  nfeClient,
  freightClient,
  mercadoLivreClient,
  shopeeClient,
  lojaIntegradaClient,
  amazonClient,
  formatoDanfe,
  formatoEtiqueta,
}: OutroCheckoutModalProps) {
  const printInFlight = usePrintInFlight();
  const confirm = useConfirm();
  const envio = useEscolherEnvio();

  const ui = useMemo<EtiquetaProviderUi>(
    () => ({
      confirmRisk: (msg) =>
        confirm.confirm({
          title: 'Atenção',
          message: msg,
          confirmLabel: 'Continuar',
          danger: true,
        }),
      notify: (n) =>
        showCopyableNotification({
          title: n.title,
          message: n.message,
          color: n.color ?? 'blue',
        }),
      openUrl: (url) => window.open(url, '_blank', 'noopener,noreferrer'),
      // A reprint surface doesn't buy: if the pedido never bought a label, send
      // the operator to the pedido rather than opening the buy flow here.
      comprarEtiqueta: async () => {
        showCopyableNotification({
          title: 'Etiqueta',
          message: 'Este pedido ainda não comprou etiqueta. Compre na tela do pedido.',
          color: 'yellow',
        });
        return { status: 'cancelled' };
      },
      // …but a reprint DOES answer the Shopee pickup/drop-off question (#1523).
      // Arranging a Shopee shipment is not a purchase: the server never arranges
      // the same package twice, and a pedido whose first print stopped at this
      // question can only be finished by asking it again — here or on the row.
      escolherEnvio: envio.escolherEnvio,
      // The Loja Integrada soft gate's acknowledged risk — a reprint is exactly
      // where it asks.
      confirmarCiente: ({ titulo, mensagem }) =>
        confirm.confirm({
          title: titulo,
          message: mensagem,
          confirmLabel: 'Continuar',
          cancelLabel: 'Cancelar',
          danger: true,
          ciencia: true,
        }),
    }),
    [confirm, envio.escolherEnvio],
  );

  const handleReimprimirNfe = useCallback(async () => {
    if (row === null) return;
    const { pedidoId } = row; // the row's OWN pedido — never a shared ref
    await printInFlight.run(async () => {
      const r = await reprintCheckoutDanfe({ db, nfeClient, pedidoId, formato: formatoDanfe });
      reportDanfe(r);
    });
  }, [row, db, nfeClient, formatoDanfe, printInFlight]);

  const handleReimprimirFrete = useCallback(async () => {
    if (row === null) return;
    const { pedidoId } = row; // the row's OWN pedido — never a shared ref
    await printInFlight.run(async () => {
      const r = await reprintCheckoutEtiqueta({
        db,
        pedidoId,
        freightClient,
        nfeClient,
        mercadoLivreClient,
        shopeeClient,
        lojaIntegradaClient,
        amazonClient,
        formato: formatoEtiqueta,
        ui,
      });
      reportEtiqueta(r);
    });
  }, [
    row,
    db,
    freightClient,
    nfeClient,
    mercadoLivreClient,
    shopeeClient,
    lojaIntegradaClient,
    amazonClient,
    formatoEtiqueta,
    ui,
    printInFlight,
  ]);

  const total = row?.itens.length ?? 0;
  const comErro = row?.itens.filter((i) => i.error != null).length ?? 0;
  const excluidos = row?.itens.filter((i) => i.dataExclusao != null).length ?? 0;
  // `row.frete` is typed `FreteDoPedido`, but it arrives through
  // `parseSoftRead`, which returns the RAW document on a schema mismatch
  // (`zodParse.ts`) — so a checkout doc stored without
  // `freteNoMomentoDoCheckout` hands us `undefined` at runtime. `apps/web` has
  // no `error.tsx`, so an unguarded deref takes down the whole despacho page;
  // `CheckoutTab.tsx`'s `FreteSnapshotCard` guards the same hazard. `?.` rather
  // than an early return on purpose: the snapshot is display + sem-frete gate
  // only, and a reprint re-fetches the pedido's LIVE frete
  // (`useOutrosCheckouts.ts`), so an unreadable snapshot must not silently
  // disable the button.
  const canReprintFrete = row !== null && row.frete?.modalidade !== MODALIDADE_FRETE.semTransporte;
  const tiktokUrl = tiktokSellerOrderUrl(row?.frete ?? null);

  return (
    <>
      <Modal
        opened={row !== null}
        onClose={onClose}
        centered
        title={row !== null ? `Reimpressão — Pedido ${row.numero ?? row.pedidoId}` : ''}
      >
        {row !== null && (
          <Stack gap="sm">
            {row.timestampMs != null && (
              <Text size="xs" c="dimmed">
                Conferido em {new Date(row.timestampMs).toLocaleString('pt-BR')}
              </Text>
            )}
            {row.obs != null && row.obs.length > 0 && (
              <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
                {row.obs}
              </Text>
            )}

            <Group gap="xs">
              <Badge variant="light" color="gray">
                {total} {total === 1 ? 'lançamento' : 'lançamentos'}
              </Badge>
              {comErro > 0 && (
                <Badge variant="light" color="red">
                  {comErro} com erro
                </Badge>
              )}
              {excluidos > 0 && (
                <Badge variant="light" color="yellow">
                  {excluidos} excluído{excluidos === 1 ? '' : 's'}
                </Badge>
              )}
            </Group>

            <Divider />

            <Group gap="sm" grow>
              <Button
                variant="light"
                leftSection={<IconPrinter size={16} />}
                loading={printInFlight.inFlight}
                onClick={handleReimprimirNfe}
              >
                Reimprimir NF-e
              </Button>
              {tiktokUrl !== null ? (
                <TikTokSellerLink href={tiktokUrl} />
              ) : (
                canReprintFrete && (
                  <Button
                    variant="light"
                    color="teal"
                    leftSection={<IconTruck size={16} />}
                    loading={printInFlight.inFlight}
                    onClick={handleReimprimirFrete}
                  >
                    Reimprimir Frete
                  </Button>
                )
              )}
            </Group>
            {tiktokUrl !== null && <NfeStatusTile db={db} pedidoId={row.pedidoId} mostrarXml />}
          </Stack>
        )}
      </Modal>
      {confirm.element}
      {/* ⚠️ Beside the confirm, OUTSIDE the <Modal>, for the same #1096 reason:
          closing the reprint modal while the question is open must not strand
          its promise, or `printInFlight.run`'s `finally` never runs and both
          reprint buttons spin for the life of the pane. */}
      {envio.element}
    </>
  );
}
