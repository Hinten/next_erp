'use client';

import { Anchor, MultiSelect, Stack, Text } from '@mantine/core';
import Link from 'next/link';
import {
  faltaParaCotarFrete,
  INTEGRACAO_FRETE_LABELS,
  TIPOS_DE_FRETE_DA_IA,
} from '@delfrance/schemas';
import { RetryAlert } from '@/components/feedback/RetryAlert';
import { useIntFreteAtivos } from '@/lib/data/useIntFreteAtivos';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { queryRetry } from '@/lib/query/queryRetry';
import type { AbaProps } from './campos';

/** Which freight integrations the attendant may quote, in every account. */
export function FreteDaIa({ form, mudar, podeEditar }: AbaProps) {
  const query = useIntFreteAtivos(getFirebaseFirestore());
  const escolhidas = form.integracoesFrete;
  const opcoes = (query.data ?? [])
    .filter(({ data }) => TIPOS_DE_FRETE_DA_IA.includes(data.tipo))
    .map(({ id, data }) => {
      const falta = faltaParaCotarFrete(data);
      return {
        value: id,
        label: `${data.nome} (${falta ?? INTEGRACAO_FRETE_LABELS[data.tipo]})`,
        // One already chosen can still be taken out.
        disabled: falta !== null && !escolhidas.includes(id),
      };
    });
  const semOpcao = query.isSuccess
    ? escolhidas.filter((id) => !opcoes.some((o) => o.value === id))
    : [];

  return (
    <Stack gap="xs">
      <Text fw={600}>Frete</Text>
      {query.isError && (
        <RetryAlert
          title="Não foi possível carregar as integrações de frete"
          message="Verifique sua conexão e sua permissão de leitura em frete."
          onRetry={queryRetry(query).retry}
        />
      )}
      {query.isSuccess && opcoes.length === 0 && semOpcao.length === 0 ? (
        <Text size="sm" c="dimmed">
          Nenhuma integração ativa que a IA possa usar. Cadastre em{' '}
          <Anchor component={Link} href="/logistica/melhor-envios" size="sm">
            Melhor Envio
          </Anchor>
          ,{' '}
          <Anchor component={Link} href="/logistica/motoboy" size="sm">
            Motoboy
          </Anchor>{' '}
          ou{' '}
          <Anchor component={Link} href="/logistica/retirada" size="sm">
            Retirada
          </Anchor>
          .
        </Text>
      ) : (
        <MultiSelect
          label="Fretes que a IA pode informar"
          description="Vazio = a IA não calcula frete. A retirada aparece sem custo, e a transportadora com o valor da cotação. Para cotar uma transportadora, o produto precisa ter peso e medidas."
          placeholder={escolhidas.length === 0 ? 'Nenhum' : undefined}
          data={[
            ...opcoes,
            ...semOpcao.map((id) => ({ value: id, label: 'Integração inativa ou removida' })),
          ]}
          value={query.isSuccess ? escolhidas : []}
          onChange={(integracoesFrete) => mudar({ integracoesFrete })}
          maxValues={10}
          searchable
          clearable
          disabled={!podeEditar || !query.isSuccess}
        />
      )}
    </Stack>
  );
}
