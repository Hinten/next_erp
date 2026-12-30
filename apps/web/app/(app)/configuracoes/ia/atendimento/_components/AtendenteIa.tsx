'use client';

import { useState } from 'react';
import { Alert, Badge, Button, Group, Loader, Stack, Tabs, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getDoc } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';
import {
  CAMPOS_EDITAVEIS_CONFIG_IA,
  CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID as DOC_ID,
  configAtendimentoIaParaEditar,
  type ConfigAtendimentoIa,
  type ConfigAtendimentoIaEditavel,
} from '@delfrance/schemas';
import { useUnsavedChangesGuard } from '@delfrance/ui';
import { RetryAlert } from '@/components/feedback/RetryAlert';
import { usePermission } from '@/lib/auth';
import { configAtendimentoIaCollection } from '@/lib/data/configAtendimentoIaCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { useWhatsappClient, WhatsappClientHttpError } from '@/lib/whatsapp/client';
import { queryRetry } from '@/lib/query/queryRetry';
import { ehErroDoWhatsapp } from './campos';
import { ConferirTab } from './ConferirTab';
import { GeralTab } from './GeralTab';
import { InstrucoesTab } from './InstrucoesTab';
import { LimitesTab } from './LimitesTab';
import { PoliticasTab } from './PoliticasTab';
import { TestarTab } from './TestarTab';

const editaveis = (config: ConfigAtendimentoIa) =>
  Object.fromEntries(
    CAMPOS_EDITAVEIS_CONFIG_IA.map((c) => [c, config[c]]),
  ) as ConfigAtendimentoIaEditavel;

/**
 * The attendant's settings: one form over its tabs, saved by the `apps/whatsapp` backend.
 *
 * ⚠️ `edicao` keeps the revision the first change was made over. A refetch in the middle of
 * an edit must not refresh it, or saving would silently undo someone else's change.
 */
export function AtendenteIa() {
  const queryClient = useQueryClient();
  const client = useWhatsappClient();
  const { allowed: podeEditar } = usePermission(PERM.integracao.write);
  const [edicao, setEdicao] = useState<{
    revisao: number;
    config: ConfigAtendimentoIaEditavel;
  } | null>(null);
  useUnsavedChangesGuard(edicao !== null);

  const query = useQuery({
    queryKey: ['configAtendimentoIa', DOC_ID],
    queryFn: async () => {
      const snap = await getDoc(
        configAtendimentoIaCollection.docRef(getFirebaseFirestore(), {}, DOC_ID),
      );
      return configAtendimentoIaParaEditar(snap.data());
    },
  });

  const recarregar = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['configAtendimentoIa'] }),
      queryClient.invalidateQueries({ queryKey: ['ia', 'modelos', 'atendimento'] }),
    ]);

  const acao = useMutation({
    mutationFn: async ({ fazer }: { fazer: () => Promise<unknown>; feito: string }) => fazer(),
    onSuccess: async (_, { feito }) => {
      notifications.show({ color: 'green', message: feito });
      await recarregar();
      setEdicao(null);
    },
    onError: (err) => {
      const conflito = err instanceof WhatsappClientHttpError && err.code === 'IA_CONFIG_CONFLITO';
      if (!ehErroDoWhatsapp(err)) throw err;
      notifications.show({
        color: conflito ? 'yellow' : 'red',
        title: conflito ? 'Configuração alterada' : 'Não foi possível salvar',
        message: !conflito
          ? err.message
          : edicao === null
            ? 'Outra pessoa alterou estas configurações. Confira os valores atuais e tente de novo.'
            : 'Outra pessoa alterou estas configurações. Descarte suas alterações para ver os valores atuais.',
      });
      if (conflito) void recarregar();
    },
  });

  if (query.isLoading) return <Loader size="sm" />;
  if (!query.data) {
    const { retry, retrying } = queryRetry(query);
    return (
      <RetryAlert
        title="Falha ao carregar as configurações"
        message="Verifique sua conexão e sua permissão de leitura em integrações."
        onRetry={retry}
        retrying={retrying}
      />
    );
  }

  const { config: atual, quebrada } = query.data;
  const form = edicao?.config ?? editaveis(atual);
  const revisao = edicao?.revisao ?? atual.revisao;
  const mudar = (patch: Partial<ConfigAtendimentoIaEditavel>) =>
    setEdicao((e) => ({
      revisao: e?.revisao ?? atual.revisao,
      config: { ...(e?.config ?? editaveis(atual)), ...patch },
    }));
  const semTitulo = form.politicas.some((p) => p.titulo.trim() === '');
  const aba = { form, mudar, podeEditar: podeEditar && !acao.isPending };

  return (
    <Stack gap="lg" maw={900}>
      {quebrada && (
        <Alert color="red" title="Há um erro nas configurações salvas">
          A IA fica desligada até você conferir os valores abaixo e salvar.
        </Alert>
      )}
      {!podeEditar && (
        <Alert color="yellow" title="Somente leitura">
          Para alterar, é preciso a permissão de escrita em integrações.
        </Alert>
      )}

      <Tabs defaultValue="geral" keepMounted={false}>
        <Tabs.List>
          <Tabs.Tab value="geral">Geral</Tabs.Tab>
          <Tabs.Tab
            value="instrucoes"
            rightSection={
              form.rascunho !== null && (
                <Badge size="xs" variant="light">
                  rascunho
                </Badge>
              )
            }
          >
            Instruções
          </Tabs.Tab>
          <Tabs.Tab value="politicas">Políticas</Tabs.Tab>
          <Tabs.Tab value="limites">Limites</Tabs.Tab>
          <Tabs.Tab value="testar">Testar</Tabs.Tab>
          <Tabs.Tab value="conferir">Conferir</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="geral" pt="md">
          <GeralTab {...aba} />
        </Tabs.Panel>
        <Tabs.Panel value="instrucoes" pt="md">
          <InstrucoesTab
            {...aba}
            versaoPublicada={atual.versaoPublicada}
            alterado={edicao !== null}
            publicar={(pedido) => {
              if (client === null) return;
              acao.mutate({
                fazer: () => client.iaPublicar({ revisao, ...pedido }),
                feito: 'Instruções publicadas. Valem a partir da próxima conversa.',
              });
            }}
          />
        </Tabs.Panel>
        <Tabs.Panel value="politicas" pt="md">
          <PoliticasTab {...aba} />
        </Tabs.Panel>
        <Tabs.Panel value="limites" pt="md">
          <LimitesTab {...aba} />
        </Tabs.Panel>
        {/* Kept, so the chat is still there after a change in another tab. */}
        <Tabs.Panel value="testar" pt="md" keepMounted>
          <TestarTab
            form={form}
            versaoPublicada={atual.versaoPublicada}
            podeTestar={podeEditar && client !== null && !semTitulo}
          />
        </Tabs.Panel>
        <Tabs.Panel value="conferir" pt="md">
          <ConferirTab />
        </Tabs.Panel>
      </Tabs>

      {semTitulo && (
        <Text size="sm" c="red">
          Há uma política sem assunto. Preencha ou remova na aba Políticas.
        </Text>
      )}
      <Group justify="space-between">
        <Text size="xs" c="dimmed">
          Desligar, reduzir um modo ou mudar um limite vale na hora. Um modelo novo vale a partir da
          próxima conversa.
        </Text>
        <Group gap="xs">
          {edicao !== null && (
            <Button variant="default" onClick={() => setEdicao(null)} disabled={acao.isPending}>
              Descartar alterações
            </Button>
          )}
          <Button
            loading={acao.isPending}
            disabled={!podeEditar || (edicao === null && !quebrada) || client === null || semTitulo}
            onClick={() => {
              if (client === null) return;
              acao.mutate({
                fazer: () => client.iaSalvar({ revisao, config: form }),
                feito: 'Configurações salvas.',
              });
            }}
          >
            Salvar
          </Button>
        </Group>
      </Group>
    </Stack>
  );
}
