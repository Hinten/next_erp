'use client';

import { Text } from '@mantine/core';

/** What ONE sent/skipped/failed price stands for, per channel. */
type UnidadeDoPreco = 'variação' | 'anúncio';

type StatusDoEnvio = 'running' | 'completed' | 'failed' | 'cancelled';

/**
 * How far the planned count reaches. The jobs plan one catalogue page at a time,
 * so the number is the whole plan only on a run that COMPLETED; a run that
 * stopped short may have left pages unplanned.
 */
const ALCANCE_DO_PLANO: Readonly<Record<StatusDoEnvio, string>> = {
  running: ' até agora',
  completed: '',
  failed: ' até a interrupção',
  cancelled: ' até o cancelamento',
};

function contar(n: number, singular: string, plural: string): string {
  return `${String(n)} ${n === 1 ? singular : plural}`;
}

/**
 * The counters of an account-wide price run, for the live card and the history
 * row of every channel.
 *
 * ⚠️ `planejados` is never the "Y" of an "X / Y", which is how it used to read
 * ("180 / 60 enviados"): it counts LISTINGS and grows while the run plans, and
 * on Shopee the other counters are one per VARIATION. Even with equal units the
 * skips decided at plan time are outside it, so nothing adds up to it.
 */
export function ResumoEnvioPrecos({
  envio,
  umPrecoPor,
  dimmed = false,
}: {
  envio: {
    readonly status: StatusDoEnvio;
    readonly planejados: number;
    readonly enviados: number;
    readonly pulados: number;
    readonly falhas: number;
    readonly pausas: number;
    /** Daily-quota waits — Shopee only. */
    readonly parques?: number;
  };
  umPrecoPor: UnidadeDoPreco;
  dimmed?: boolean;
}) {
  const { pausas, parques = 0 } = envio;
  const resultados = [
    contar(envio.enviados, 'preço enviado', 'preços enviados'),
    contar(envio.pulados, 'pulado', 'pulados'),
    contar(envio.falhas, 'falha', 'falhas'),
    ...(pausas > 0 ? [contar(pausas, 'pausa', 'pausas')] : []),
    ...(parques > 0 ? [`${contar(parques, 'espera', 'esperas')} pela cota diária`] : []),
  ];
  const planejados = contar(envio.planejados, 'anúncio planejado', 'anúncios planejados');

  return (
    <>
      <Text size="xs" c={dimmed ? 'dimmed' : undefined}>
        {resultados.join(' · ')}
      </Text>
      <Text size="xs" c="dimmed">
        {`Um preço por ${umPrecoPor} · ${planejados}${ALCANCE_DO_PLANO[envio.status]}`}
      </Text>
    </>
  );
}
