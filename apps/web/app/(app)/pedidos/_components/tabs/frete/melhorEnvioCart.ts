/**
 * Pure mapper: a resolved pedido + frete + filial + endereços → the Melhor
 * Envio `POST /api/v2/me/cart` request. Port of the legacy
 * `inserirFreteCarrinho` (`.old/.../melhor_envio/lib/src/api/api.dart:485-590`).
 *
 * The wire quirks (39-char address cap, 50-char product name, insurance floor
 * of 1, `non_commercial` ↔ NF-e key, reverse from/to swap) live in
 * `buildCartItem`; this file only resolves the primitives, exactly as the
 * `apps/melhor-envio` comprar route expects them (it takes a client-built
 * `cartPayload`, mirroring the F4 `calculate` request).
 *
 * When the pedido has an authorized NF-e, the resolved `invoiceKey` is sent as
 * `invoice.key` and flips `non_commercial` off (#209); without one it sends
 * `non_commercial: true` (declaração de conteúdo).
 */
import {
  partesFrete,
  type ClienteDestinoLike,
  type Endereco,
  type Filial,
  type ItemDoPedido,
} from '@delfrance/schemas';
export type { ClienteDestinoLike } from '@delfrance/schemas';
import {
  type CartInsertRequest,
  type VolumeInput,
  buildCartItem,
  toVolumeInput,
} from '@delfrance/integrations-freight-br/http-client';

import type { FreteInicialFormState } from '../../types';

export interface BuildPedidoCartInput {
  readonly frete: FreteInicialFormState;
  /** The integração's "Endereço de origem" (`integracao.enderecoDeOrigem`). */
  readonly enderecoOrigem: Endereco | null;
  /** The filial behind the integração — supplies razão social + CNPJ/IE/CNAE. */
  readonly filial: Filial | null;
  /** The frete's "Quem recebe" address (`enderecoFreteOuterReference`). */
  readonly enderecoDestino: Endereco | null;
  /** The pedido's cliente — name/document/phone/email fallback. */
  readonly clienteDestino: ClienteDestinoLike | null;
  readonly itens: ReadonlyArray<ItemDoPedido>;
  readonly pedidoNumero: string | number | null;
  /**
   * The pedido's authorized NF-e access key (modelo 55). When present it's sent
   * as `invoice.key` and flips `non_commercial` off — most carriers (Jadlog,
   * etc.) reject a commercial shipment without it. Null → `non_commercial: true`
   * (declaração de conteúdo), only accepted for non-commercial shipments.
   */
  readonly invoiceKey?: string | null;
}

export function buildPedidoCartPayload(input: BuildPedidoCartInput): CartInsertRequest {
  const {
    frete,
    enderecoOrigem,
    filial,
    enderecoDestino,
    clienteDestino,
    itens,
    pedidoNumero,
    invoiceKey,
  } = input;

  // `Number(null)`/`Number('')` are both 0 (finite), so guard the raw value
  // first — an unselected option must throw, not silently become service 0.
  const optionId = frete.externalOptionId?.trim();
  const service = optionId ? Number(optionId) : Number.NaN;
  if (!Number.isFinite(service)) {
    throw new Error('Selecione uma opção de frete antes de comprar a etiqueta.');
  }
  const agencyRaw = frete.externalOptionData?.agency;
  const agency = typeof agencyRaw === 'number' ? agencyRaw : null;

  const { from, to } = partesFrete({ enderecoOrigem, filial, enderecoDestino, clienteDestino });
  const products = itens.map((it) => ({
    name: it.nomeDeVenda ?? it.sku ?? 'Item',
    quantity: it.quantidade,
    unitaryValue: it.precoDeVenda - (it.descontoUnitario ?? 0),
  }));

  const volumes: VolumeInput[] = (frete.volumes ?? []).map(toVolumeInput);

  return buildCartItem({
    service,
    agency,
    reverse: frete.ehReverso,
    from,
    to,
    products,
    volumes,
    options: {
      insuranceValue: frete.valor_assegurado,
      receipt: frete.avisoRecebimento ?? false,
      ownHand: frete.maoPropria ?? false,
      // The pedido's authorized NF-e chave (when emitted) → `invoice.key` +
      // `non_commercial: false`; absent → non_commercial (buildCartItem handles
      // a blank/null key).
      invoiceKey: invoiceKey ?? null,
      pedidoNumero,
    },
  });
}
