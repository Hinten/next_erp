'use client';

import { useState } from 'react';
import {
  Alert,
  Button,
  CopyButton,
  FileInput,
  Group,
  Image,
  Loader,
  Modal,
  Paper,
  SimpleGrid,
  Stack,
  Text,
} from '@mantine/core';
import { useMutation, useQuery } from '@tanstack/react-query';
import { IconPhoto } from '@tabler/icons-react';
import { z } from 'zod';
import { fotoSchema, type Foto } from '@delfrance/schemas';
import { useAuth } from '@/lib/auth';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { fotoArquivoIdCandidates, useProdutoFotoUrl } from '@/lib/produtos/fotoCapa';
import { consoleApi, errorMessage } from '@/lib/erp-mcp/console';

function Thumbnail({ id }: { id: string }) {
  const { user } = useAuth();
  const { data, isError } = useQuery({
    queryKey: ['erpMcp', user?.uid, 'photo', id],
    queryFn: () => consoleApi.photo(id),
    enabled: Boolean(user),
    retry: false,
    gcTime: 0,
  });
  return (
    <Stack gap={4}>
      {isError ? (
        <Text size="sm" c="red">
          Foto indisponível ou expirada.
        </Text>
      ) : data ? (
        <Image
          src={'data:image/jpeg;base64,' + data.base64}
          alt="Foto privada para conferência"
          radius="sm"
          mah={375}
          fit="contain"
        />
      ) : (
        <Loader size="xs" />
      )}
      <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
        {id}
      </Text>
    </Stack>
  );
}

export function Photos({ ids }: { ids: string[] }) {
  return (
    <SimpleGrid cols={{ base: 1, sm: Math.min(2, ids.length) }}>
      {ids.map((id) => (
        <Thumbnail key={id} id={id} />
      ))}
    </SimpleGrid>
  );
}

export const photoOrderSchema = z.object({
  before: z.array(fotoSchema),
  after: z.array(fotoSchema),
  fotosNovas: z.array(
    z.object({
      uploadId: z.string(),
      arquivoOuterRef: z.string(),
      variantePath: z.string().nullable(),
    }),
  ),
  removidas: z.array(z.number().int().nonnegative()).default([]),
});

function ExistingPhoto({ foto }: { foto: Foto }) {
  const { photo, resolved } = useProdutoFotoUrl(
    getFirebaseFirestore(),
    fotoArquivoIdCandidates(foto),
  );
  if (!resolved) return <Loader size="xs" />;
  if (!photo)
    return (
      <Text size="sm" c="dimmed">
        Foto indisponível
      </Text>
    );
  return (
    <Image src={photo.url} alt="Foto atual do cadastro" fit="contain" mah={220} loading="lazy" />
  );
}

export function PhotoOrder({ order }: { order: z.infer<typeof photoOrderSchema> }) {
  const removed = order.removidas.flatMap((i) => {
    const foto = order.before[i];
    return foto ? [{ i, foto }] : [];
  });
  return (
    <Stack gap="sm">
      {removed.length > 0 && (
        <>
          <Text fw={600} c="red">
            Fotos removidas
          </Text>
          <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="xs">
            {removed.map(({ i, foto }) => (
              <Paper key={i} p="sm" withBorder bg="var(--mantine-color-red-light)">
                <Stack gap="xs">
                  <Text size="sm" fw={600}>
                    Removida da posição {i + 1}
                  </Text>
                  <ExistingPhoto foto={foto} />
                </Stack>
              </Paper>
            ))}
          </SimpleGrid>
        </>
      )}
      <Text fw={600}>Ordem proposta das fotos</Text>
      {order.after.length === 0 && (
        <Text size="sm" c="dimmed">
          O cadastro ficará sem fotos.
        </Text>
      )}
      <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="xs">
        {order.after.map((foto, i) => {
          const matches = (item: {
            arquivoOuterRef?: string | null;
            variantePath?: string | null;
          }) =>
            item.arquivoOuterRef === foto.arquivoOuterRef &&
            item.variantePath === foto.variantePath;
          const index = order.before.findIndex(matches);
          const upload = order.fotosNovas.find(matches);
          return (
            <Paper key={i} p="sm" withBorder>
              <Stack gap="xs">
                <Text size="sm" fw={600}>
                  {i + 1} · {index < 0 ? 'Foto nova' : 'Antes na posição ' + (index + 1)}
                </Text>
                {upload ? <Thumbnail id={upload.uploadId} /> : <ExistingPhoto foto={foto} />}
                <Text size="xs" c="dimmed">
                  {foto.variantePath || 'Todas as variações'}
                </Text>
              </Stack>
            </Paper>
          );
        })}
      </SimpleGrid>
    </Stack>
  );
}

export function Upload({ onClose }: { onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const upload = useMutation({
    retry: false,
    gcTime: 0,
    mutationFn: async (source: File) => {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(source);
      });
      return consoleApi.upload(base64);
    },
  });
  const invalid =
    file &&
    (file.size > 5 * 1024 * 1024 ||
      !file.size ||
      !['image/jpeg', 'image/png', 'image/webp'].includes(file.type));
  return (
    <Modal opened onClose={onClose} title="Enviar foto privada" centered>
      <Stack>
        <Text size="sm">
          Esta foto fica disponível para a revisão. O envio aqui não altera o produto nem publica a
          imagem.
        </Text>
        {upload.data ? (
          <>
            <Photos ids={[upload.data.uploadId]} />
            <Text size="sm">Copie o código da foto e envie ao assistente na conversa.</Text>
            <Group justify="flex-end">
              <Button
                variant="default"
                onClick={() => {
                  upload.reset();
                  setFile(null);
                }}
              >
                Outra foto
              </Button>
              <CopyButton value={upload.data.uploadId}>
                {({ copied, copy }) => (
                  <Button onClick={copy}>{copied ? 'Copiado' : 'Copiar código'}</Button>
                )}
              </CopyButton>
            </Group>
          </>
        ) : (
          <>
            <FileInput
              label="Foto"
              accept="image/jpeg,image/png,image/webp"
              clearable
              value={file}
              disabled={upload.isPending}
              description="JPEG, PNG ou WebP de até 5 MB"
              leftSection={<IconPhoto size={18} />}
              error={invalid ? 'Selecione uma foto válida de até 5 MB.' : null}
              onChange={(file) => {
                upload.reset();
                setFile(file);
              }}
            />
            {upload.isError && <Alert color="red">{errorMessage(upload.error)}</Alert>}
            <Button
              disabled={!file || Boolean(invalid)}
              loading={upload.isPending}
              onClick={() => {
                if (file) upload.mutate(file);
              }}
            >
              Enviar foto
            </Button>
          </>
        )}
      </Stack>
    </Modal>
  );
}
