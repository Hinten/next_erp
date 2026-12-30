'use client';

import { SimpleGrid, Stack, TagsInput, Text } from '@mantine/core';
import type { LimitesAtendimentoIa } from '@delfrance/schemas';
import { CampoDecimal, CampoInteiro, type AbaProps } from './campos';

const INTEIROS: {
  campo: Exclude<keyof LimitesAtendimentoIa, 'gastoDiarioUsd' | 'palavrasParaHumano'>;
  label: string;
  description: string;
  min: number;
  max: number;
}[] = [
  {
    campo: 'turnosPorHora',
    label: 'Respostas por hora',
    description: 'Por cliente.',
    min: 1,
    max: 200,
  },
  {
    campo: 'turnosPorDia',
    label: 'Respostas por dia',
    description: 'Por cliente.',
    min: 1,
    max: 500,
  },
  {
    campo: 'turnosPorSessao',
    label: 'Respostas por atendimento',
    description: 'Do primeiro contato até "Finalizar".',
    min: 1,
    max: 200,
  },
  {
    campo: 'segundosAudioPorDia',
    label: 'Segundos de áudio por dia',
    description: 'Por cliente. Zero = a IA não ouve áudios.',
    min: 0,
    max: 3_600,
  },
  {
    campo: 'minutosParaAviso',
    label: 'Minutos até o aviso',
    description: 'Quanto uma conversa espera por uma pessoa antes de tocar o sino.',
    min: 1,
    max: 1_440,
  },
];

export function LimitesTab({ form, mudar, podeEditar }: AbaProps) {
  const { limites } = form;
  const alterar = (patch: Partial<LimitesAtendimentoIa>) =>
    mudar({ limites: { ...limites, ...patch } });
  return (
    <Stack>
      <Text size="sm" c="dimmed">
        Ao atingir um limite, a IA passa a conversa para uma pessoa.
      </Text>
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        {INTEIROS.map(({ campo, ...props }) => (
          <CampoInteiro
            key={campo}
            {...props}
            value={limites[campo]}
            onChange={(v) => alterar({ [campo]: v })}
            disabled={!podeEditar}
          />
        ))}
        <CampoDecimal
          label="Gasto por dia (US$)"
          description="Todas as contas juntas. O Google cobra o modelo em dólares."
          value={limites.gastoDiarioUsd}
          onChange={(gastoDiarioUsd) => alterar({ gastoDiarioUsd })}
          min={0}
          max={1_000}
          decimalScale={2}
          disabled={!podeEditar}
        />
      </SimpleGrid>
      <TagsInput
        label="Palavras que chamam uma pessoa"
        description='Além das que o sistema já reconhece, como "atendente" e "Procon". Escreva e aperte Enter.'
        value={limites.palavrasParaHumano}
        onChange={(palavras) =>
          alterar({
            palavrasParaHumano: palavras.map((p) => p.trim().slice(0, 60)).filter((p) => p !== ''),
          })
        }
        maxTags={100}
        disabled={!podeEditar}
      />
    </Stack>
  );
}
