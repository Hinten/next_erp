'use client';

import { useState } from 'react';
import {
  Badge,
  Button,
  Card,
  Group,
  List,
  Loader,
  Modal,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
} from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { getDocs } from 'firebase/firestore';
import { buildQuery, limit, orderByField } from '@delfrance/data';
import {
  CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID as DOC_ID,
  PROMPT_PADRAO_ATENDIMENTO_IA,
  promptAtendimentoIaSchema,
  REGRAS_FIXAS_ATENDIMENTO_IA,
  type PromptAtendimentoIa,
  type VersaoPromptIa,
} from '@delfrance/schemas';
import { RetryAlert } from '@/components/feedback/RetryAlert';
import { UsuarioNome, useUsuarioNomes } from '@/components/UsuarioNome';
import { versaoPromptIaCollection } from '@/lib/data/configAtendimentoIaCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { queryRetry } from '@/lib/query/queryRetry';
import type { AbaProps } from './campos';

const CAIXAS: { campo: keyof PromptAtendimentoIa; ajuda: string; max: number }[] = [
  { campo: 'identidade', ajuda: 'Quem é o atendente e como ele fala.', max: 4_000 },
  { campo: 'atendimento', ajuda: 'O passo a passo de um bom atendimento.', max: 12_000 },
  { campo: 'antesDoPedido', ajuda: 'O que confirmar antes de montar o pedido.', max: 4_000 },
  { campo: 'exemplos', ajuda: 'Perguntas comuns e boas respostas. Sem preços.', max: 12_000 },
  {
    campo: 'apresentacao',
    ajuda:
      'Primeira frase da conversa. O sistema acrescenta que é um assistente virtual e como falar com uma pessoa.',
    max: 500,
  },
];
const rotulo = (campo: keyof PromptAtendimentoIa) =>
  promptAtendimentoIaSchema.shape[campo].description ?? campo;

type Versao = Pick<VersaoPromptIa, 'numero' | 'prompt'> & Partial<VersaoPromptIa>;
const PADRAO: Versao = { numero: 0, prompt: PROMPT_PADRAO_ATENDIMENTO_IA };
const nome = (v: Versao) => (v.numero === 0 ? 'Texto do sistema' : `Versão ${v.numero}`);

export function InstrucoesTab({
  form,
  mudar,
  podeEditar,
  versaoPublicada,
  alterado,
  publicar,
}: AbaProps & {
  versaoPublicada: number | null;
  /** There are changes not saved yet, so there is nothing to publish. */
  alterado: boolean;
  publicar: (pedido: { nota: string; restaurar?: number }) => void;
}) {
  const [publicando, setPublicando] = useState(false);
  const [nota, setNota] = useState('');
  const [comparada, setComparada] = useState<Versao | null>(null);

  const query = useQuery({
    // The published number in the key: a new version is a new list.
    queryKey: ['configAtendimentoIa', DOC_ID, 'versoes', versaoPublicada],
    queryFn: async (): Promise<Versao[]> => {
      const ref = versaoPromptIaCollection.ref(getFirebaseFirestore(), { agenteId: DOC_ID });
      const snap = await getDocs(buildQuery(ref, [orderByField('numero', 'desc'), limit(50)]));
      return [...snap.docs.map((d) => d.data()), PADRAO];
    },
  });
  const versoes = query.data ?? [];
  const nomes = useUsuarioNomes(versoes.flatMap((v) => v.publicadoPor ?? []));

  if (query.isLoading) return <Loader size="sm" />;
  const emUso = versoes.find((v) => v.numero === (versaoPublicada ?? 0));
  if (emUso === undefined) {
    const { retry, retrying } = queryRetry(query);
    return (
      <RetryAlert
        title="Falha ao carregar as instruções"
        message="A versão em uso não pôde ser lida."
        onRetry={retry}
        retrying={retrying}
      />
    );
  }
  const texto = form.rascunho ?? emUso.prompt;

  return (
    <Stack gap="lg">
      <Group justify="space-between">
        <Text size="sm">
          {form.rascunho === null
            ? `Em uso: ${nome(emUso)}. Edite para criar um rascunho.`
            : `Você está vendo um rascunho. A IA usa ${nome(emUso)} até você publicar.`}
        </Text>
        <Group gap="xs">
          {form.rascunho !== null && (
            <Button
              variant="default"
              disabled={!podeEditar}
              onClick={() => mudar({ rascunho: null })}
            >
              Descartar rascunho
            </Button>
          )}
          <Button
            disabled={!podeEditar || alterado || form.rascunho === null}
            onClick={() => setPublicando(true)}
          >
            Publicar
          </Button>
        </Group>
      </Group>
      {alterado && form.rascunho !== null && (
        <Text size="sm" c="dimmed">
          Salve o rascunho antes de publicar.
        </Text>
      )}

      {CAIXAS.map(({ campo, ajuda, max }) => (
        <Textarea
          key={campo}
          label={rotulo(campo)}
          description={ajuda}
          value={texto[campo]}
          onChange={(e) => mudar({ rascunho: { ...texto, [campo]: e.currentTarget.value } })}
          maxLength={max}
          autosize
          minRows={2}
          maxRows={16}
          disabled={!podeEditar}
        />
      ))}

      <Card withBorder>
        <Text fw={600}>Regras fixas</Text>
        <Text size="sm" c="dimmed" mb="xs">
          Valem sempre, antes das suas instruções, e não podem ser alteradas aqui.
        </Text>
        <List size="sm" spacing={4}>
          {REGRAS_FIXAS_ATENDIMENTO_IA.map((r) => (
            <List.Item key={r}>{r}</List.Item>
          ))}
        </List>
      </Card>

      <Stack gap="xs">
        <Text fw={600}>Versões publicadas</Text>
        {versoes.map((v) => (
          <Card key={v.numero} withBorder padding="xs">
            <Group justify="space-between">
              <Stack gap={0}>
                <Group gap="xs">
                  <Text fw={500}>{nome(v)}</Text>
                  {v === emUso && (
                    <Badge size="sm" color="green" variant="light">
                      em uso
                    </Badge>
                  )}
                  {v.restauradaDe != null && (
                    <Text size="xs" c="dimmed">
                      cópia de {nome({ ...v, numero: v.restauradaDe })}
                    </Text>
                  )}
                </Group>
                {v.publicadoEm !== undefined && (
                  <Text size="xs" c="dimmed" component="span">
                    {new Date(v.publicadoEm).toLocaleString('pt-BR')} ·{' '}
                    <UsuarioNome outerRef={`documents/usuarios/${v.publicadoPor}`} nomes={nomes} />
                  </Text>
                )}
                {v.nota && <Text size="sm">{v.nota}</Text>}
              </Stack>
              {v !== emUso && (
                <Button variant="subtle" size="xs" onClick={() => setComparada(v)}>
                  Comparar
                </Button>
              )}
            </Group>
          </Card>
        ))}
      </Stack>

      <Modal opened={publicando} onClose={() => setPublicando(false)} title="Publicar instruções">
        <Stack>
          <Textarea
            label="O que mudou?"
            placeholder="Opcional"
            value={nota}
            onChange={(e) => setNota(e.currentTarget.value)}
            maxLength={300}
            data-autofocus
          />
          <Button
            onClick={() => {
              publicar({ nota });
              setNota('');
              setPublicando(false);
            }}
          >
            Publicar
          </Button>
        </Stack>
      </Modal>

      <Modal
        opened={comparada !== null}
        onClose={() => setComparada(null)}
        title={comparada && `${nome(comparada)} e a que está em uso`}
        size="xl"
      >
        {comparada && (
          <Stack>
            {CAIXAS.filter(({ campo }) => comparada.prompt[campo] !== emUso.prompt[campo]).map(
              ({ campo }) => (
                <Stack key={campo} gap={4}>
                  <Text fw={600}>{rotulo(campo)}</Text>
                  <SimpleGrid cols={{ base: 1, sm: 2 }}>
                    {[comparada, emUso].map((v) => (
                      <Card key={v.numero} withBorder padding="xs">
                        <Text size="xs" c="dimmed">
                          {nome(v)}
                        </Text>
                        <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
                          {v.prompt[campo] || '(vazio)'}
                        </Text>
                      </Card>
                    ))}
                  </SimpleGrid>
                </Stack>
              ),
            )}
            {CAIXAS.every(({ campo }) => comparada.prompt[campo] === emUso.prompt[campo]) && (
              <Text size="sm">Os textos são iguais.</Text>
            )}
            {alterado && (
              <Text size="sm" c="dimmed">
                Salve ou descarte suas alterações antes de restaurar.
              </Text>
            )}
            <Button
              disabled={!podeEditar || alterado}
              onClick={() => {
                publicar({ nota: '', restaurar: comparada.numero });
                setComparada(null);
              }}
            >
              Restaurar {nome(comparada)}
            </Button>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
