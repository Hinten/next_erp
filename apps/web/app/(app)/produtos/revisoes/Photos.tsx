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
import { AdminClientHttpError, AdminClientNetworkError } from '@/lib/firebase/callable';
import { optionName, useGrupos } from './variationNames';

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
  /** The removed positions whose photo is kept in the product's reference photos. */
  arquivadas: z.array(z.number().int().nonnegative()).default([]),
  restauradas: z
    .array(z.object({ arquivoOuterRef: z.string(), variantePath: z.string().nullable() }))
    .default([]),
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

function LeavingPhotos({
  title,
  label,
  color,
  photos,
}: {
  title: string;
  label: string;
  color: 'red' | 'gray';
  photos: { i: number; foto: Foto }[];
}) {
  if (!photos.length) return null;
  return (
    <>
      <Text fw={600} c={color === 'red' ? 'red' : undefined}>
        {title}
      </Text>
      <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="xs">
        {photos.map(({ i, foto }) => (
          <Paper key={i} p="sm" withBorder bg={`var(--mantine-color-${color}-light)`}>
            <Stack gap="xs">
              <Text size="sm" fw={600}>
                {label} {i + 1}
              </Text>
              <ExistingPhoto foto={foto} />
            </Stack>
          </Paper>
        ))}
      </SimpleGrid>
    </>
  );
}

export function PhotoOrder({ order }: { order: z.infer<typeof photoOrderSchema> }) {
  const { grupos } = useGrupos(order.after.some((foto) => foto.variantePath));
  const removed = order.removidas.flatMap((i) => {
    const foto = order.before[i];
    return foto ? [{ i, foto }] : [];
  });
  return (
    <Stack gap="sm">
      <LeavingPhotos
        title="Vão para as referências"
        label="Sai da posição"
        color="gray"
        photos={removed.filter(({ i }) => order.arquivadas.includes(i))}
      />
      <LeavingPhotos
        title="Fotos removidas"
        label="Removida da posição"
        color="red"
        photos={removed.filter(({ i }) => !order.arquivadas.includes(i))}
      />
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
          const origin = order.restauradas.some(matches)
            ? 'Restaurada das referências'
            : index < 0
              ? 'Foto nova'
              : 'Antes na posição ' + (index + 1);
          return (
            <Paper key={i} p="sm" withBorder>
              <Stack gap="xs">
                <Text size="sm" fw={600}>
                  {i + 1} · {origin}
                </Text>
                {upload ? <Thumbnail id={upload.uploadId} /> : <ExistingPhoto foto={foto} />}
                <Text size="xs" c="dimmed">
                  {foto.variantePath ? optionName(grupos, foto.variantePath) : 'Todas as variações'}
                </Text>
              </Stack>
            </Paper>
          );
        })}
      </SimpleGrid>
    </Stack>
  );
}

const MAX_FILES = 20;
const readBase64 = (source: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(source);
  });
const invalidPhoto = (file: File) =>
  file.size > 5 * 1024 * 1024 ||
  !file.size ||
  !['image/jpeg', 'image/png', 'image/webp'].includes(file.type);

type Sent = { file: File; uploadId?: string; error?: string };

/**
 * Sends photos the agent cannot send itself. One request per photo, in order, so
 * one refused photo does not cost the others: it keeps its reason and can be
 * retried alone. The copied text pairs each code with its file name, which is how
 * the agent knows which photo belongs to which variation.
 */
export function Upload({ onClose }: { onClose: () => void }) {
  const [files, setFiles] = useState<File[]>([]);
  const [rows, setRows] = useState<Sent[]>([]);
  const upload = useMutation({
    retry: false,
    gcTime: 0,
    mutationFn: async (queue: Sent[]) => {
      for (const { file, uploadId } of queue) {
        if (uploadId) continue;
        const result: Sent = await readBase64(file)
          .then(consoleApi.upload)
          .then(
            (done) => ({ file, uploadId: done.uploadId }),
            (err: unknown) => {
              if (
                err instanceof AdminClientHttpError ||
                err instanceof AdminClientNetworkError ||
                err instanceof DOMException // The browser could not read the file.
              )
                return { file, error: errorMessage(err) };
              throw err;
            },
          );
        setRows((now) => now.map((row) => (row.file === file ? result : row)));
      }
    },
  });
  const send = (queue: Sent[]) => {
    // A row being retried shows as waiting again, not with its old error.
    const next = queue.map(({ file, uploadId }) => ({ file, uploadId }));
    setRows(next);
    upload.mutate(next);
  };
  const error =
    files.length > MAX_FILES
      ? `Selecione até ${MAX_FILES} fotos por vez.`
      : files.some(invalidPhoto)
        ? 'Fotos inválidas ou acima de 5 MB: ' +
          files
            .filter(invalidPhoto)
            .map((f) => f.name)
            .join(', ')
        : null;
  const sent = rows.filter((row) => row.uploadId);
  const failed = rows.filter((row) => row.error);
  return (
    <Modal
      opened
      onClose={onClose}
      closeOnClickOutside={!upload.isPending}
      title="Enviar fotos privadas"
      size="lg"
      centered
    >
      <Stack>
        <Text size="sm">
          Estas fotos ficam disponíveis para a revisão. O envio aqui não altera o produto nem
          publica as imagens.
        </Text>
        {rows.length > 0 ? (
          <>
            <Text size="sm" fw={600} role="status">
              {sent.length} de {rows.length} fotos enviadas
            </Text>
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              {rows.map(({ file, uploadId, error }, i) => (
                <Paper key={i} p="sm" withBorder>
                  <Stack gap="xs">
                    <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>
                      {file.name}
                    </Text>
                    {uploadId ? (
                      <Thumbnail id={uploadId} />
                    ) : error ? (
                      <Text size="sm" c="red">
                        {error}
                      </Text>
                    ) : (
                      <Text size="sm" c="dimmed">
                        Aguardando envio
                      </Text>
                    )}
                  </Stack>
                </Paper>
              ))}
            </SimpleGrid>
            {upload.isError && <Alert color="red">{errorMessage(upload.error)}</Alert>}
            {!upload.isPending && sent.length > 0 && (
              <Text size="sm">Copie os códigos das fotos e envie ao assistente na conversa.</Text>
            )}
            <Group justify="flex-end">
              <Button
                variant="default"
                disabled={upload.isPending}
                onClick={() => {
                  upload.reset();
                  setRows([]);
                  setFiles([]);
                }}
              >
                Outras fotos
              </Button>
              {!upload.isPending && (failed.length > 0 || upload.isError) && (
                <Button variant="default" onClick={() => send(rows)}>
                  Tentar de novo
                </Button>
              )}
              <CopyButton value={sent.map((r) => `${r.file.name}: ${r.uploadId}`).join('\n')}>
                {({ copied, copy }) => (
                  <Button onClick={copy} loading={upload.isPending} disabled={!sent.length}>
                    {copied ? 'Copiado' : sent.length === 1 ? 'Copiar código' : 'Copiar códigos'}
                  </Button>
                )}
              </CopyButton>
            </Group>
          </>
        ) : (
          <>
            <FileInput
              label="Fotos"
              accept="image/jpeg,image/png,image/webp"
              multiple
              clearable
              value={files}
              description={`JPEG, PNG ou WebP de até 5 MB cada, até ${MAX_FILES} por vez`}
              leftSection={<IconPhoto size={18} />}
              error={error}
              onChange={setFiles}
            />
            <Button
              disabled={!files.length || Boolean(error)}
              onClick={() => send(files.map((file) => ({ file })))}
            >
              {files.length > 1 ? `Enviar ${files.length} fotos` : 'Enviar foto'}
            </Button>
          </>
        )}
      </Stack>
    </Modal>
  );
}
