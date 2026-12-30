'use client';

/**
 * "Certificado Digital" tab content for one Filial — uploads the filial's A1
 * certificate (.pfx/.p12) so its NF-e are signed with the right CNPJ.
 *
 * The PFX bytes + password go straight to the apps/nfe upload endpoint over
 * HTTPS (never to Firestore from the client); the server encrypts the private
 * key at rest and returns only public metadata. This panel reads that metadata
 * back from the filial doc (`filial.certificado`) to show the status badge.
 *
 * Every NF-e server instance caches the certificate it resolved for up to
 * `CERTIFICADO_CACHE_TTL_MS` (#1680), so an upload, replacement or removal takes
 * up to that long to reach ALL emissions. The panel says so wherever the
 * operator changes the certificate — a certificate changes about once a year,
 * so an honest warning is the chosen trade, not cross-instance invalidation.
 */
import { useSavedDeletion } from '@/lib/auth/savedDeletion';
import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  FileInput,
  Group,
  Loader,
  PasswordInput,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { PERM } from '@delfrance/auth';
import {
  NFeHttpError,
  NFeNetworkError,
  NFeTimeoutError,
} from '@delfrance/integrations-nfe/http-provider';
import { CERTIFICADO_CACHE_TTL_MS, type CertificadoFilialInfo } from '@delfrance/schemas';

import { useConfirmDialog } from '@/app/(app)/pedidos/_components/ConfirmDialog';
import { usePermission } from '@/lib/auth';
import { filialCollection } from '@/lib/data/filialCollection';
import {
  RegistroNaoConferidoError,
  lerDocConferido,
  retryConferido,
} from '@/lib/data/lerDocConferido';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { useNFeClient } from '@/lib/nfe/client';
import {
  showCopyableNotification,
  showErrorNotification,
} from '@/lib/notifications/showErrorNotification';
import { ConfigNaoConferida } from './ConfigNaoConferida';

/**
 * Read a File's bytes as base64 (browser-safe). Uses `FileReader.readAsDataURL`
 * — linear time — instead of per-byte `String.fromCharCode` concatenation,
 * which is quadratic and could jank the UI on larger files.
 */
async function fileToBase64(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error('Falha ao ler o arquivo.'));
    reader.readAsDataURL(file);
  });
  // dataUrl is "data:<mime>;base64,<b64>" — strip the prefix.
  return dataUrl.slice(dataUrl.indexOf(',') + 1);
}

/** The propagation warning, from the same number the server's certificate cache uses. */
const AVISO_PROPAGACAO =
  `A alteração pode levar até ${CERTIFICADO_CACHE_TTL_MS / 60_000} minutos para valer em ` +
  'todas as emissões de NF-e.';

/** Badge color + label from a cert's notAfter (ms epoch): válido / vence em N dias / expirado. */
function certStatus(notAfter: number): { color: string; label: string } {
  const daysLeft = Math.floor((notAfter - Date.now()) / 86_400_000);
  if (daysLeft < 0) return { color: 'red', label: 'Expirado' };
  if (daysLeft <= 30) return { color: 'yellow', label: `Vence em ${daysLeft} dia(s)` };
  return { color: 'green', label: 'Válido' };
}

export function CertificadoPanel({ filialId }: { filialId: string }) {
  const { allowed: canDelete, canDeleteNow } = useSavedDeletion();
  const db = getFirebaseFirestore();
  const queryClient = useQueryClient();
  const client = useNFeClient();
  const { allowed: canWrite } = usePermission(PERM.configuracoes.write);
  const { confirm, element: confirmElement } = useConfirmDialog();

  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');

  const filialQuery = useQuery({
    queryKey: ['filial', filialId],
    // A filial this browser cannot find is not a filial without a certificate.
    queryFn: () => lerDocConferido(filialCollection.docRef(db, {}, filialId)),
    // A paused offline query has no data either, which would read as "sem certificado".
    networkMode: 'always',
    retry: retryConferido(1),
  });

  const certificado: CertificadoFilialInfo | null = filialQuery.data?.certificado ?? null;

  const upload = useMutation({
    mutationFn: async () => {
      if (!client || !file) return;
      const pfxBase64 = await fileToBase64(file);
      await client.uploadCertificado(filialId, pfxBase64, password, file.name);
    },
    onSuccess: () => {
      notifications.show({
        color: 'green',
        message: `Certificado enviado com sucesso. ${AVISO_PROPAGACAO}`,
      });
      setFile(null);
      setPassword('');
      void queryClient.invalidateQueries({ queryKey: ['filial', filialId] });
    },
    onError: (err) => {
      // A wrong password / invalid PFX / CNPJ mismatch comes back as an
      // NFeCertificateError (a NFeHttpError subclass) with a pt-BR message;
      // network errors likewise. The copyable toast keeps it open on hover and
      // gives a copy button (the message can be long).
      // #1094: the outcome is unknown — the route's single batch may or may not
      // have committed — so yellow, and the message says to check the
      // certificate before repeating.
      if (err instanceof NFeTimeoutError) {
        showCopyableNotification({
          title: 'Tempo esgotado',
          message: err.message,
          color: 'yellow',
        });
        return;
      }
      if (err instanceof NFeHttpError || err instanceof NFeNetworkError) {
        showErrorNotification({ title: 'Falha no envio do certificado', message: err.message });
        return;
      }
      throw err;
    },
  });

  const remove = useMutation({
    mutationFn: async () => {
      if (!client || !canDeleteNow()) return false;
      await client.deleteCertificado(filialId);
      return true;
    },
    onSuccess: (removed) => {
      if (!removed) return;
      notifications.show({ color: 'green', message: `Certificado removido. ${AVISO_PROPAGACAO}` });
      void queryClient.invalidateQueries({ queryKey: ['filial', filialId] });
    },
    onError: (err) => {
      // #1094: the outcome is unknown — the route's single batch may or may not
      // have committed — so yellow, and the message says to check the
      // certificate before repeating.
      if (err instanceof NFeTimeoutError) {
        showCopyableNotification({
          title: 'Tempo esgotado',
          message: err.message,
          color: 'yellow',
        });
        return;
      }
      if (err instanceof NFeHttpError || err instanceof NFeNetworkError) {
        showErrorNotification({ title: 'Falha ao remover o certificado', message: err.message });
        return;
      }
      throw err;
    },
  });

  /**
   * ⚠️ Removal hard-deletes the filial's encrypted A1 key — there is no undo,
   * and NF-e emission for this filial stops until a .pfx is uploaded again,
   * within the cache bound above (the copy says so). It was unconfirmed while
   * the DELETE never reached the backend (the CORS preflight refused it until
   * #1680); now that it does, it asks first.
   */
  async function confirmarRemocao(): Promise<void> {
    if (!canDeleteNow()) return;
    const sim = await confirm({
      title: 'Remover certificado',
      message:
        'Novas emissões de NF-e desta filial ficam bloqueadas até um novo envio do arquivo ' +
        `.pfx/.p12, e o certificado removido não pode ser recuperado. ${AVISO_PROPAGACAO}`,
      confirmLabel: 'Remover',
      cancelLabel: 'Cancelar',
    });
    if (sim && canDeleteNow()) remove.mutate();
  }

  if (filialQuery.isLoading) return <Loader size="sm" />;
  if (filialQuery.error instanceof RegistroNaoConferidoError) {
    return (
      <ConfigNaoConferida
        erro={filialQuery.error}
        tentando={filialQuery.isFetching}
        onTentarDeNovo={() => void filialQuery.refetch()}
      />
    );
  }
  if (filialQuery.isError) {
    return (
      <Alert color="red" title="Falha ao carregar a filial">
        {filialQuery.error instanceof Error ? filialQuery.error.message : 'Erro desconhecido'}
      </Alert>
    );
  }

  return (
    <Stack gap="lg" maw={640}>
      {canDelete && confirmElement}
      {certificado ? (
        <Card withBorder padding="md">
          <Group justify="space-between" align="flex-start">
            <Stack gap={4}>
              <Group gap="sm">
                <Text fw={500}>{certificado.subjectCommonName}</Text>
                <Badge color={certStatus(certificado.notAfter).color} variant="light">
                  {certStatus(certificado.notAfter).label}
                </Badge>
              </Group>
              <Text size="sm" c="dimmed">
                CNPJ: {certificado.cnpj}
              </Text>
              <Text size="sm" c="dimmed">
                Válido até {new Date(certificado.notAfter).toLocaleString('pt-BR')}
              </Text>
              <Text size="xs" c="dimmed">
                Arquivo: {certificado.filename} — enviado em{' '}
                {new Date(certificado.uploadedAt).toLocaleString('pt-BR')}
              </Text>
            </Stack>
            {canDelete && (
              <Button
                color="red"
                variant="light"
                size="compact-sm"
                onClick={() => void confirmarRemocao()}
                loading={remove.isPending}
                disabled={!canWrite || !client}
              >
                Remover
              </Button>
            )}
          </Group>
        </Card>
      ) : (
        <Alert color="gray" title="Sem certificado">
          Esta filial ainda não tem um certificado digital A1. Envie o arquivo .pfx/.p12 abaixo para
          habilitar a emissão de NF-e com o CNPJ desta filial.
        </Alert>
      )}

      <Stack gap="xs">
        <Title order={5}>{certificado ? 'Substituir certificado' : 'Enviar certificado'}</Title>
        <FileInput
          label="Arquivo do certificado (A1)"
          description="Formato .pfx ou .p12 emitido pela sua AC (ICP-Brasil)."
          placeholder="Selecione o arquivo…"
          accept=".pfx,.p12"
          value={file}
          onChange={setFile}
          disabled={!canWrite}
          clearable
        />
        <PasswordInput
          label="Senha do certificado"
          description="Usada apenas para abrir o arquivo no envio — não é armazenada."
          value={password}
          onChange={(e) => setPassword(e.currentTarget.value)}
          disabled={!canWrite}
        />
        <Group>
          <Button
            onClick={() => upload.mutate()}
            loading={upload.isPending}
            disabled={!canWrite || !client || !file}
          >
            Enviar certificado
          </Button>
        </Group>
        <Text size="xs" c="dimmed">
          Envios, substituições e remoções de certificado podem levar até{' '}
          {CERTIFICADO_CACHE_TTL_MS / 60_000} minutos para valer em todas as emissões de NF-e.
        </Text>
      </Stack>
    </Stack>
  );
}
