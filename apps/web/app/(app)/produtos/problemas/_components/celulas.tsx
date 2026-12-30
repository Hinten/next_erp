'use client';

import Link from 'next/link';
import { Anchor, Badge, Group, Stack, Text } from '@mantine/core';
import {
  CANAL_PROBLEMA_ANUNCIO,
  EFEITO_PROBLEMA_ANUNCIO,
  EFEITO_PROBLEMA_ANUNCIO_LABELS,
  type EfeitoProblemaAnuncio,
  type Integracao,
  type ProblemaAnuncio,
} from '@delfrance/schemas';
import type { UseIntegracoesResult } from '@/lib/data/useIntegracoes';
import { secoesLabel } from '@/lib/mercado-livre/listingModeracoes';
import { urlDoProblema } from '@/lib/problemasAnuncio/visao';

const COR_DO_EFEITO = {
  parado: 'red',
  penalizado: 'orange',
  removido: 'gray',
  erro: 'yellow',
} as const satisfies Record<EfeitoProblemaAnuncio, string>;

export function CelulaProduto({
  dados,
}: {
  dados: Pick<ProblemaAnuncio, 'produtoId' | 'produtoNome' | 'sku'>;
}) {
  return (
    <Stack gap={2}>
      <Anchor component={Link} href={`/produtos/${dados.produtoId}/editar`} size="sm">
        {dados.produtoNome ?? 'Produto sem nome'}
      </Anchor>
      {dados.sku && (
        <Text size="xs" c="dimmed">
          SKU {dados.sku}
        </Text>
      )}
    </Stack>
  );
}

export function CelulaAnuncio({
  dados,
  conta,
}: {
  dados: Pick<ProblemaAnuncio, 'canal' | 'anuncioId'>;
  conta: Integracao | undefined;
}) {
  const url = urlDoProblema(dados, conta?.shop_id);
  if (url === null) return <Text size="sm">{dados.anuncioId}</Text>;
  return (
    <Anchor href={url} target="_blank" rel="noopener noreferrer" size="sm">
      {dados.anuncioId}
    </Anchor>
  );
}

export function CelulaConta({
  contaId,
  integracoes,
}: {
  contaId: string;
  integracoes: Pick<UseIntegracoesResult, 'byId' | 'status'>;
}) {
  if (integracoes.status === 'pending') {
    return (
      <Text size="sm" c="dimmed">
        Carregando…
      </Text>
    );
  }
  return <Text size="sm">{integracoes.byId.get(contaId)?.nome ?? contaId}</Text>;
}

export function CelulaEfeito({ dados }: { dados: Pick<ProblemaAnuncio, 'efeito' | 'emAnalise'> }) {
  return (
    <Group gap={4}>
      <Badge color={COR_DO_EFEITO[dados.efeito]} variant="light">
        {EFEITO_PROBLEMA_ANUNCIO_LABELS[dados.efeito]}
      </Badge>
      {dados.emAnalise && (
        <Badge color="blue" variant="light">
          Em análise
        </Badge>
      )}
    </Group>
  );
}

/** What the marketplace says, and what to do about it. */
export function CelulaMotivo({
  dados,
}: {
  dados: Pick<ProblemaAnuncio, 'canal' | 'efeito' | 'problemas' | 'motivoLido' | 'ignorado'>;
}) {
  return (
    <Stack gap={6} maw={460}>
      {!dados.motivoLido && (
        <Text size="sm" c="dimmed">
          {dados.efeito === EFEITO_PROBLEMA_ANUNCIO.removido
            ? 'Motivo não lido.'
            : 'Motivo não lido. Use “Reverificar” para buscar o motivo.'}
        </Text>
      )}
      {dados.problemas.map((p, i) => {
        // Only Mercado Livre names sections in a vocabulary we translate.
        const secoes =
          dados.canal === CANAL_PROBLEMA_ANUNCIO.mercadoLivre
            ? secoesLabel(p.secoes)
            : p.secoes.join(', ');
        return (
          <Stack key={`${p.codigo ?? ''}-${String(i)}`} gap={2}>
            {p.motivo && <Text size="sm">{p.motivo}</Text>}
            {p.remedio && (
              <Text size="sm" c="dimmed">
                O que fazer: {p.remedio}
              </Text>
            )}
            {secoes !== '' && (
              <Text size="xs" c="dimmed">
                Onde: {secoes}
              </Text>
            )}
            {p.codigo && (
              <Text size="xs" c="dimmed" ff="monospace">
                {p.codigo}
              </Text>
            )}
          </Stack>
        );
      })}
      {dados.ignorado && (
        <Text size="sm" fs="italic">
          Ignorado: {dados.ignorado.motivo}
        </Text>
      )}
    </Stack>
  );
}
