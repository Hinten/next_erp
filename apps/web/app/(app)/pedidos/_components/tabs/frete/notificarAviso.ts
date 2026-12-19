'use client';

import { notifications } from '@mantine/notifications';
import {
  PROFUNDIDADE_MAX_KIT,
  type AvisoDimensoes,
  type MotivoRecusaDimensoes,
} from '@delfrance/schemas';

/**
 * Tell the operator when the estimated box is not shippable as-is (#371).
 *
 * Shared by BOTH paths that build a Volume — the activation seed
 * (`seedVolumePadrao`, via `FreteTab`) and `VolumesEditor`'s "+ Novo volume"
 * button. They produce the same box, so they must explain it the same way;
 * having only one of them warn meant an operator who added the volume by hand
 * got a clamped, possibly-unshippable box with no indication.
 *
 * `semDimensoes` is deliberately silent: no produto in the pedido carries
 * dimensions, which is the common case today and not something the operator can
 * act on from the Frete tab. A KIT without a computable box is the exception and
 * is named by {@link notificarKitsSemCaixa} — that one is actionable.
 */
export function notificarAvisoDimensoes(aviso: AvisoDimensoes | null | undefined): void {
  if (aviso === 'excedeu60') {
    notifications.show({
      color: 'yellow',
      title: 'Volume acima de 60cm',
      message:
        'O volume estimado passa de 60cm em algum lado — a maioria das transportadoras cobra adicional. Considere dividir o pedido.',
    });
    return;
  }
  if (aviso === 'excedeuLimiteLegal') {
    notifications.show({
      color: 'orange',
      title: 'Volume acima do limite dos Correios',
      message:
        'O pedido não cabe em um único volume dentro do limite dos Correios (100cm por lado, 200cm somados). As medidas foram limitadas — divida o pedido em mais volumes.',
    });
  }
}

/**
 * Kit lines whose box could not be computed from their components (#2358, owner
 * decision 1): the kit contributes no box to the estimate — never its stored
 * one — so the Volume may be the standard 10×10×11 package or too small. Named,
 * because the fix (measuring the components) is the operator's.
 *
 * Shared by both Volume builders, like {@link notificarAvisoDimensoes}.
 */
export function notificarKitsSemCaixa(rotulos: readonly string[]): void {
  if (rotulos.length === 0) return;
  notifications.show({
    color: 'yellow',
    title: rotulos.length === 1 ? 'Kit sem dimensões' : 'Kits sem dimensões',
    message: `Nenhum componente de ${rotulos.join(', ')} tem altura, largura e profundidade cadastradas, então o kit não entrou nas medidas do volume. Cadastre as medidas dos componentes ou confira o volume.`,
  });
}

const MOTIVO_RECUSA: Record<MotivoRecusaDimensoes, string> = {
  ciclo: 'a composição do kit é circular (o kit contém a si mesmo)',
  profundidade: `há kits dentro de kits além de ${PROFUNDIDADE_MAX_KIT} níveis`,
  naoCarregado: 'componentes do kit não puderam ser lidos',
  semCaixa: 'nenhum componente tem altura, largura e profundidade',
};

/** A pedido line whose weight could not be computed, for {@link notificarKitsRecusados}. */
export interface LinhaRecusada {
  rotulo: string;
  motivo: MotivoRecusaDimensoes;
}

/**
 * A kit line whose weight could not be computed at all (#2358: a cycle, nesting
 * deeper than {@link PROFUNDIDADE_MAX_KIT}, …). The reader refuses rather than
 * fabricate a number, so the operator is told which kit and why. `consequencia`
 * says what the caller did instead (no Volume seeded / a placeholder added).
 */
export function notificarKitsRecusados(
  linhas: readonly LinhaRecusada[],
  consequencia: string,
): void {
  if (linhas.length === 0) return;
  notifications.show({
    color: 'red',
    title: 'Peso do kit não calculado',
    message: `${linhas.map((l) => `${l.rotulo}: ${MOTIVO_RECUSA[l.motivo]}`).join('; ')}. ${consequencia}`,
  });
}
