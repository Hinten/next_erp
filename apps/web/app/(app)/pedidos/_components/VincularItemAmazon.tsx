'use client';

import { useState, type FormEvent, type KeyboardEvent, type SyntheticEvent } from 'react';
import { Button, Modal, Stack, Text, Tooltip } from '@mantine/core';
import type { Firestore } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';
import { PEDIDO_ID_VINCULO_AMAZON_REGEX } from '@delfrance/schemas';

import {
  PainelVinculoAmazon,
  useSugestoesProdutoAmazon,
  useVinculoAmazon,
  type VinculoAmazonEmCurso,
} from '@/components/amazon/VinculoProdutoAmazon';
import { MENSAGEM_SEM_CLIENTE_AMAZON } from '@/lib/amazon/envioManual';
import {
  MENSAGEM_NAO_SALVE_PEDIDO_AMAZON,
  mensagemVinculoItemPedidoAmazon,
} from '@/lib/amazon/vinculo';
import { usePermission } from '@/lib/auth/usePermission';

const ROTULO = 'Vincular anúncio Amazon';

export interface VincularItemAmazonProps {
  /** The pedido DOCUMENT id. */
  readonly pedidoId: string;
  /** The stored line's `mktplaceId`. */
  readonly orderItemId: string;
  /** The stored line's SKU, exact bytes: for the suggestions only, the route reads its own. */
  readonly sku: string;
  readonly db: Firestore;
}

/**
 * "Vincular anúncio Amazon" on an Amazon order line with no produto (master plan
 * step 9), mounted on the pedido's item row and on that line's incidente card:
 * links the line's SKU to a produto and has the order imported again.
 *
 * It writes nothing to the pedido, so it does not follow the form's `disabled`:
 * an approved pedido locks its items, and its SKU may still need a link.
 *
 * Renders nothing without BOTH of the route's bits, nor on a pedido whose id the
 * route refuses: a duplicated Amazon pedido keeps its lines' `mktplaceId` and
 * SKU under a new id, and no Amazon order stands behind it.
 */
export function VincularItemAmazon(props: VincularItemAmazonProps) {
  const { allowed } = usePermission(PERM.produto.write | PERM.pedido.write);
  if (!allowed || !PEDIDO_ID_VINCULO_AMAZON_REGEX.test(props.pedidoId)) return null;
  return <BotaoVincularItem {...props} />;
}

/* --------------------------------- the barrier -------------------------------- */

const parar = (e: SyntheticEvent) => e.stopPropagation();

function pararSubmit(e: FormEvent) {
  e.preventDefault();
  e.stopPropagation();
}

function pararTecla(e: KeyboardEvent) {
  // A field's Enter submits the form that owns the field. A button's Enter is its click.
  if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
  // Tab goes on: the modal's focus trap listens for it on the document.
  if (e.key !== 'Tab') e.stopPropagation();
}

/* ---------------------------------- the button --------------------------------- */

function BotaoVincularItem({ pedidoId, orderItemId, sku, db }: VincularItemAmazonProps) {
  const [aberto, setAberto] = useState(false);
  const vinculo = useVinculoAmazon({
    titulo: `Vínculo na Amazon: SKU ${sku}`,
    visivel: aberto,
    postar: (client, pedido) => client.vincularItemPedido({ pedidoId, orderItemId, ...pedido }),
    mensagem: mensagemVinculoItemPedidoAmazon,
    // The re-import can bind the line and unmount this button seconds later.
    aoVincular: () => setAberto(false),
  });

  function fechar() {
    setAberto(false);
    // A request in flight keeps its choice: its outcome is notified, and shown
    // here again if the modal is reopened.
    if (!vinculo.enviando) vinculo.limpar();
  }

  return (
    <>
      <Tooltip
        label={MENSAGEM_SEM_CLIENTE_AMAZON}
        disabled={!vinculo.semCliente}
        withArrow
        multiline
        w={320}
      >
        {/* ⚠️ The span is load-bearing: a disabled Button has no pointer events. */}
        <span style={{ display: 'inline-block', alignSelf: 'flex-start' }}>
          <Button
            type="button"
            size="compact-xs"
            variant="light"
            onClick={() => setAberto(true)}
            disabled={vinculo.semCliente}
            loading={vinculo.enviando}
          >
            {ROTULO}
          </Button>
        </span>
      </Tooltip>

      {/* ⚠️ The modal is inside the pedido's <form> and a table row in the REACT
          tree, and React events cross the portal. This wraps the whole Modal, so
          its header and overlay are covered too. */}
      <div
        style={{ display: 'contents' }}
        onSubmit={pararSubmit}
        onKeyDown={pararTecla}
        onClick={parar}
      >
        <Modal opened={aberto} onClose={fechar} title={ROTULO} size="lg" centered>
          <CorpoVincularItem db={db} sku={sku} vinculo={vinculo} onFechar={fechar} />
        </Modal>
      </div>
    </>
  );
}

/** Mounted only while the modal is open, so each open runs the suggestion query once. */
function CorpoVincularItem({
  db,
  sku,
  vinculo,
  onFechar,
}: {
  readonly db: Firestore;
  readonly sku: string;
  readonly vinculo: VinculoAmazonEmCurso;
  readonly onFechar: () => void;
}) {
  const sugestoes = useSugestoesProdutoAmazon(db, sku);
  return (
    <Stack gap="sm">
      <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
        O SKU &quot;{sku}&quot; desta conta da Amazon será vinculado ao produto escolhido. Se este
        pedido ainda não foi editado no ERP, ele será reimportado da Amazon, e o item só recebe o
        produto se o pedido ainda aceitar a mudança.
      </Text>
      <Text size="sm" fw={600}>
        {MENSAGEM_NAO_SALVE_PEDIDO_AMAZON}
      </Text>
      <PainelVinculoAmazon
        db={db}
        sku={sku}
        sugestoes={sugestoes}
        vinculo={vinculo}
        oferecerDono
        onFechar={onFechar}
      />
    </Stack>
  );
}
