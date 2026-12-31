'use client';

import { Anchor, Badge, Card, Group, Select, SimpleGrid, Stack, Switch, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import {
  CONFIG_IA_MODELO_PADRAO,
  contaAtendimentoIaSchema,
  faltaParaLigarIa,
  INTEGRACAO_TIPO,
  MODO_ATENDIMENTO_IA,
  modoAtendimentoIaSchema,
  MODOS_DISPONIVEIS_IA,
  RACIOCINIO_IA,
  type ContaAtendimentoIa,
} from '@delfrance/schemas';
import { RetryAlert } from '@/components/feedback/RetryAlert';
import { useIntegracoes } from '@/lib/data/useIntegracoes';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { queryRetry } from '@/lib/query/queryRetry';
import { useWhatsappClient } from '@/lib/whatsapp/client';
import { buildOptions, EfetivoAlert } from '../../_components/ConfigIaPanel';
import { CampoDecimal, CampoInteiro, type AbaProps } from './campos';
import { FreteDaIa } from './FreteDaIa';

const MODOS = [
  { value: MODO_ATENDIMENTO_IA.desligada, label: 'Desligada', faz: 'A IA não faz nada.' },
  {
    value: MODO_ATENDIMENTO_IA.sombra,
    label: 'Sombra',
    faz: 'A IA lê as mensagens e escreve respostas só para a aba Conferir. O cliente não recebe nada.',
  },
  {
    value: MODO_ATENDIMENTO_IA.sugestao,
    label: 'Sugestão',
    faz: 'A IA sugere a resposta dentro da conversa. O cliente só recebe o que uma pessoa enviar.',
  },
  {
    value: MODO_ATENDIMENTO_IA.automatica,
    label: 'Automática',
    faz: 'A IA responde o cliente sozinha.',
  },
];

const RACIOCINIOS = [
  { value: RACIOCINIO_IA.minimo, label: 'Mínimo' },
  { value: RACIOCINIO_IA.baixo, label: 'Baixo' },
  { value: RACIOCINIO_IA.medio, label: 'Médio' },
  { value: RACIOCINIO_IA.alto, label: 'Alto' },
];

export function GeralTab({ form, mudar, podeEditar }: AbaProps) {
  const client = useWhatsappClient();
  // Always fresh: a person fixes the account on its own page and comes back here.
  const integracoes = useIntegracoes(getFirebaseFirestore(), { staleTime: 0 });
  const modelos = useQuery({
    queryKey: ['ia', 'modelos', 'atendimento'],
    enabled: client !== null,
    staleTime: 30 * 60 * 1000,
    retry: false,
    queryFn: () => client!.iaModelos(),
  });
  const contas = integracoes.rows.filter((r) => r.data.tipo === INTEGRACAO_TIPO.whatsapp);

  return (
    <Stack gap="lg">
      <Switch
        label="Atendente ligado"
        description="Chave geral. Desligada, a IA não atua em nenhuma conta."
        checked={form.ativo}
        onChange={(e) => mudar({ ativo: e.currentTarget.checked })}
        disabled={!podeEditar}
      />

      <Stack gap="xs">
        <Text fw={600}>Contas de WhatsApp</Text>
        {integracoes.status === 'error' && (
          <RetryAlert
            title="Não foi possível carregar as contas"
            message="Verifique sua conexão e sua permissão de leitura em integrações."
            onRetry={queryRetry(integracoes.query).retry}
          />
        )}
        {integracoes.status === 'success' && contas.length === 0 && (
          <Text size="sm" c="dimmed">
            Nenhuma conta cadastrada.{' '}
            <Anchor component={Link} href="/canais/whatsapp" size="sm">
              Cadastrar conta
            </Anchor>
          </Text>
        )}
        {contas.map(({ id, data }) => {
          const conta = form.contas[id] ?? contaAtendimentoIaSchema.parse({});
          const falta = faltaParaLigarIa(data);
          const mudarConta = (patch: Partial<ContaAtendimentoIa>) =>
            mudar({ contas: { ...form.contas, [id]: { ...conta, ...patch } } });
          return (
            <Card key={id} withBorder padding="sm">
              <Stack gap="xs">
                <Group justify="space-between">
                  <Text fw={500}>{data.nome}</Text>
                  <Anchor component={Link} href={`/canais/whatsapp/${id}`} size="sm">
                    {data.horario_funcionamento?.length
                      ? 'Ver conta e horário de atendimento'
                      : 'Definir horário de atendimento'}
                  </Anchor>
                </Group>
                {falta.length > 0 && (
                  <Group gap="xs">
                    <Text size="sm">Antes de ligar:</Text>
                    {falta.map((f) => (
                      <Badge key={f} color="orange" variant="light">
                        {f}
                      </Badge>
                    ))}
                  </Group>
                )}
                <SimpleGrid cols={{ base: 1, sm: 2 }}>
                  <Select
                    label="Modo"
                    description={MODOS.find((m) => m.value === conta.modo)?.faz}
                    data={MODOS.map(({ value, label }) => {
                      const pronto = MODOS_DISPONIVEIS_IA.includes(value);
                      const conferido = value === MODO_ATENDIMENTO_IA.desligada || !falta.length;
                      return {
                        value,
                        label: pronto ? label : `${label} (em breve)`,
                        disabled: !pronto || !conferido,
                      };
                    })}
                    value={conta.modo}
                    onChange={(v) => {
                      const modo = modoAtendimentoIaSchema.safeParse(v);
                      if (modo.success) mudarConta({ modo: modo.data });
                    }}
                    allowDeselect={false}
                    disabled={!podeEditar}
                  />
                  <CampoInteiro
                    label="Parte das conversas"
                    description="Quantas conversas novas começam com a IA. As outras começam com uma pessoa."
                    suffix="%"
                    value={conta.percentual}
                    onChange={(percentual) => mudarConta({ percentual })}
                    min={0}
                    max={100}
                    disabled={!podeEditar}
                  />
                </SimpleGrid>
              </Stack>
            </Card>
          );
        })}
      </Stack>

      <FreteDaIa form={form} mudar={mudar} podeEditar={podeEditar} />

      <Stack gap="xs">
        <Text fw={600}>Modelo</Text>
        <EfetivoAlert
          lista={modelos.data}
          loading={modelos.isPending && client !== null}
          onRetry={queryRetry(modelos).retry}
          retrying={modelos.isFetching}
          servico="do WhatsApp"
          salvaSemBackend={false}
        />
        <Select
          label="Modelo de IA"
          description={`Vazio = usar o padrão do sistema (${CONFIG_IA_MODELO_PADRAO}).`}
          placeholder="Padrão do sistema"
          data={buildOptions(modelos.data?.modelos ?? [], form.modelo ?? '')}
          value={form.modelo}
          onChange={(modelo) => mudar({ modelo })}
          clearable
          searchable
          disabled={!podeEditar}
        />
        <SimpleGrid cols={{ base: 1, sm: 3 }}>
          <Select
            label="Raciocínio"
            description="Quanto o modelo pensa antes de responder. Mais raciocínio custa mais e demora mais."
            placeholder="Padrão do modelo"
            data={RACIOCINIOS}
            value={form.raciocinio}
            onChange={(v) =>
              mudar({ raciocinio: RACIOCINIOS.find((r) => r.value === v)?.value ?? null })
            }
            clearable
            disabled={!podeEditar}
          />
          <CampoInteiro
            label="Tamanho máximo da resposta"
            description="Em tokens, incluindo o raciocínio. Se for pouco, a resposta é cortada e a conversa vai para uma pessoa."
            value={form.maxOutputTokens}
            onChange={(maxOutputTokens) => mudar({ maxOutputTokens })}
            min={256}
            max={8192}
            step={256}
            disabled={!podeEditar}
          />
          <CampoDecimal
            label="Temperatura"
            description="Valores menores dão respostas mais parecidas entre si."
            value={form.temperatura}
            onChange={(temperatura) => mudar({ temperatura })}
            min={0}
            max={2}
            step={0.1}
            decimalScale={1}
            disabled={!podeEditar}
          />
        </SimpleGrid>
      </Stack>
    </Stack>
  );
}
