'use client';

import { Alert, Anchor, Button, Card, Group, Loader, SimpleGrid, Stack, Text } from '@mantine/core';
import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { ESTADO_TURNO_IA, type EstadoTurnoIa, type ItemRevisaoIa } from '@delfrance/schemas';
import { RetryAlert } from '@/components/feedback/RetryAlert';
import { queryRetry } from '@/lib/query/queryRetry';
import { useWhatsappClient } from '@/lib/whatsapp/client';
import { rotuloDoMotivo } from '@/lib/chat/atendimentoIa';
import { ehErroDoWhatsapp, emDolar } from './campos';

function Coluna({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <Stack gap={4}>
      <Text size="xs" fw={600} c="dimmed">
        {titulo}
      </Text>
      {children}
    </Stack>
  );
}
const Texto = ({ children }: { children: React.ReactNode }) => (
  <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
    {children}
  </Text>
);

/** What became of a suggestion. In shadow mode there is nothing to say. */
const DESTINO: Partial<Record<EstadoTurnoIa, string>> = {
  [ESTADO_TURNO_IA.sugerido]: 'IA (ninguém usou ainda)',
  [ESTADO_TURNO_IA.publicado]: 'IA (uma pessoa enviou)',
  [ESTADO_TURNO_IA.recusado]: 'IA (não foi usada)',
};

function Item({ item }: { item: ItemRevisaoIa }) {
  const usadas = [...new Set(item.ferramentas.map((f) => f.nome))];
  return (
    <Card withBorder padding="sm">
      <Stack gap="xs">
        <Group justify="space-between">
          <Text size="xs" c="dimmed">
            {new Date(item.criadoEm).toLocaleString('pt-BR')}
          </Text>
          <Anchor component={Link} href={`/chat/${item.conversaId}`} size="sm">
            {item.nome ? `Conversa com ${item.nome}` : 'Abrir conversa'}
          </Anchor>
        </Group>
        <Coluna titulo="Cliente">
          <Texto>{item.entrada || '(sem texto)'}</Texto>
        </Coluna>
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <Coluna titulo={DESTINO[item.estado] ?? 'IA'}>
            {item.resposta !== null ? (
              <Texto>{item.resposta}</Texto>
            ) : (
              <Texto>
                Passaria para uma pessoa
                {item.motivo && `. Motivo: ${rotuloDoMotivo(item.motivo)}`}
              </Texto>
            )}
          </Coluna>
          <Coluna titulo="Pessoa">
            {item.respostaDaPessoa.length === 0 ? (
              <Text size="sm" c="dimmed">
                Ninguém respondeu ainda.
              </Text>
            ) : (
              item.respostaDaPessoa.map((r, i) => <Texto key={i}>{r}</Texto>)
            )}
          </Coluna>
        </SimpleGrid>
        <Text size="xs" c="dimmed">
          {[
            item.versaoPrompt === 0
              ? 'instruções do sistema'
              : `versão ${item.versaoPrompt} das instruções`,
            item.modelo,
            usadas.length > 0 && `usou ${usadas.join(', ')}`,
            emDolar(item.custoUsd),
          ]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      </Stack>
    </Card>
  );
}

/** What the AI would have said beside what a person said, to decide whether it is ready. */
export function ConferirTab() {
  const client = useWhatsappClient();
  const query = useInfiniteQuery({
    queryKey: ['ia', 'revisao', 'atendimento'],
    enabled: client !== null,
    retry: false,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => client!.iaRevisao(pageParam),
    getNextPageParam: (pagina) => pagina.proximo,
  });
  const itens = query.data?.pages.flatMap((p) => p.itens) ?? [];

  if (client === null)
    return <Alert color="yellow">O serviço do WhatsApp não está configurado.</Alert>;
  return (
    <Stack>
      <Group justify="space-between" align="flex-start">
        <Text size="sm" c="dimmed" flex={1}>
          O que a IA responderia, ao lado do que uma pessoa respondeu. As respostas ficam aqui por
          30 dias.
        </Text>
        <Button
          variant="default"
          size="xs"
          onClick={() => void query.refetch()}
          loading={query.isRefetching}
        >
          Atualizar
        </Button>
      </Group>
      {query.isPending && <Loader size="sm" />}
      {query.isError && (
        <RetryAlert
          title="Não foi possível carregar as respostas"
          message={
            ehErroDoWhatsapp(query.error)
              ? query.error.message
              : 'O serviço do WhatsApp respondeu algo inesperado.'
          }
          onRetry={queryRetry(query).retry}
          retrying={query.isFetching}
        />
      )}
      {query.isSuccess && itens.length === 0 && !query.hasNextPage && (
        <Text size="sm" c="dimmed">
          Nenhuma resposta ainda. Ligue o atendente e ponha uma conta no modo Sombra ou Sugestão, na
          aba Geral.
        </Text>
      )}
      {itens.map((item) => (
        <Item key={item.turnoId} item={item} />
      ))}
      {query.hasNextPage && (
        <Button
          variant="default"
          onClick={() => void query.fetchNextPage()}
          loading={query.isFetchingNextPage}
          style={{ alignSelf: 'center' }}
        >
          Carregar mais
        </Button>
      )}
    </Stack>
  );
}
