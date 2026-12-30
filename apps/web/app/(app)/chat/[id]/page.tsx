'use client';

import { Suspense, useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import { Alert, Badge, Box, Button, Group, Skeleton, Stack, Text, Title } from '@mantine/core';
import { PERM } from '@delfrance/auth';
import { RecordUnansweredAlert, useRecordPresence } from '@delfrance/ui';
import { usePermission } from '@/lib/auth';
import { ORIGEM_CONVERSA, type Conversa } from '@delfrance/schemas';
import { WhatsappModelosModal } from '../_components/WhatsappModelosModal';
import { useDocSnapshot } from '@delfrance/data/hooks';
import { ESTADO_CONVERSA_LABELS, ORIGEM_LABELS } from '@delfrance/schemas';
import { conversaCollection } from '@/lib/data/conversaCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { ConversaAliasRedirect, ConversaContinuity } from '../_components/ConversaContinuity';
import { ChatInboxShell } from '../_components/ChatInboxShell';
import { ConversaSidePanel } from '../_components/ConversaSidePanel';
import { ConversaActionsMenu } from '../_components/actions/ConversaActionsMenu';
import { MensagemThread } from '../_components/MensagemThread';

export default function ConversaDetailPage() {
  const params = useParams<{ id: string }>();

  const docRef = useMemo(
    () => conversaCollection.docRef(getFirebaseFirestore(), {}, params.id),
    [params.id],
  );

  const docSnap = useDocSnapshot(docRef);
  const { data, loading, error } = docSnap;
  const presence = useRecordPresence(docSnap, params.id);
  const { allowed } = usePermission(PERM.chat.write);
  const [picker, setPicker] = useState<{ id: string; conversa: Conversa } | null>(null);
  const abrirModelos =
    allowed && data?.data.origem === ORIGEM_CONVERSA.whatsapp
      ? () => setPicker({ id: data.id, conversa: data.data })
      : undefined;

  return (
    <ChatInboxShell
      activeId={params.id}
      rightPane={
        !loading && data ? (
          <ConversaSidePanel conversa={data.data} conversaId={data.id} />
        ) : undefined
      }
      mobileRightPane={
        !loading && data ? (
          <ConversaSidePanel conversa={data.data} conversaId={data.id} variant="drawer" />
        ) : undefined
      }
    >
      <Stack style={{ flex: 1, minHeight: 0 }} gap={0}>
        {error && <Alert color="red">{error.message}</Alert>}
        {presence === 'loading' && <Skeleton height={64} m="md" />}
        {presence === 'unanswered' && <RecordUnansweredAlert />}
        {presence === 'missing' && (
          <Suspense fallback={<Skeleton height={40} />}>
            <ConversaAliasRedirect conversaId={params.id} />
          </Suspense>
        )}
        {!loading && data && (
          <>
            <Suspense fallback={null}>
              <ConversaContinuity />
            </Suspense>
            <Box
              p="md"
              style={{
                borderBottom: '1px solid var(--mantine-color-default-border)',
              }}
            >
              <Group justify="space-between" wrap="nowrap">
                <Stack gap={2} style={{ minWidth: 0 }}>
                  <Title order={4} style={{ overflowWrap: 'anywhere' }}>
                    {data.data.nome}
                  </Title>
                  <Group gap="xs">
                    <Badge variant="light">{ORIGEM_LABELS[data.data.origem]}</Badge>
                    {/* The estado now surfaces read-only here — every change goes
                        through the actions menu so it writes its lifecycle event
                        (parity with legacy), replacing the old free-form Select. */}
                    <Badge variant="light" color="gray">
                      {ESTADO_CONVERSA_LABELS[data.data.estadoConversa]}
                    </Badge>
                    {data.data.atendido && (
                      <Badge variant="light" color="green">
                        Atendido
                      </Badge>
                    )}
                    {data.data.prazo_resposta && (
                      <Text size="xs" c="dimmed">
                        Prazo: {new Date(data.data.prazo_resposta).toLocaleString('pt-BR')}
                      </Text>
                    )}
                  </Group>
                </Stack>
                <Group gap="xs" wrap="nowrap">
                  {abrirModelos && (
                    <Button size="compact-sm" variant="light" onClick={abrirModelos}>
                      Enviar modelo
                    </Button>
                  )}
                  <ConversaActionsMenu conversaId={data.id} conversa={data.data} />
                </Group>
              </Group>
            </Box>
            <Box style={{ flex: 1, minHeight: 0 }}>
              {/* key by conversa id: switching conversa remounts the thread so
                  its paged/optimistic window state resets cleanly. */}
              <MensagemThread
                key={data.id}
                conversaId={data.id}
                conversa={data.data}
                abrirModelos={abrirModelos}
              />
            </Box>
            {abrirModelos && picker?.id === data.id && (
              <WhatsappModelosModal
                conversaId={picker.id}
                conversa={picker.conversa}
                atual={data.data}
                onClose={() => setPicker(null)}
              />
            )}
          </>
        )}
      </Stack>
    </ChatInboxShell>
  );
}
