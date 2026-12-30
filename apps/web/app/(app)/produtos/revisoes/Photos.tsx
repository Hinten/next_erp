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
  UnstyledButton,
} from '@mantine/core';
import { useMutation, useQuery } from '@tanstack/react-query';
import { IconPhoto } from '@tabler/icons-react';
import { z } from 'zod';
import { fotoSchema, type Foto } from '@delfrance/schemas';
import { useFotoOriginal } from '@/components/photo-manager/FotoViewerModal';
import { ImageViewerModal } from '@/components/photo-manager/ImageViewerModal';
import { useAuth } from '@/lib/auth';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { fotoArquivoIdCandidates, useProdutoFotoUrl } from '@/lib/produtos/fotoCapa';
import { consoleApi, errorMessage } from '@/lib/erp-mcp/console';
import { AdminClientHttpError, AdminClientNetworkError } from '@/lib/firebase/callable';
import { optionName, useGrupos } from './variationNames';

/** One per instance of `erpMcpConsole`, which decodes one photo at a time (`mcp/http.ts`). */
const MAX_PHOTO_CALLS = 3;
let running = 0;
const waiting: (() => void)[] = [];
/**
 * Runs `call` when one of the slots is free. A proposal may show 60 photos, and asking
 * for all of them at once makes the server refuse the ones it cannot start in time. A photo
 * nobody waits for any more (`signal`) is never asked for.
 */
async function inTurn<T>(call: () => Promise<T>, signal: AbortSignal): Promise<T> {
  if (running < MAX_PHOTO_CALLS) running++;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    signal.throwIfAborted();
    return await call();
  } finally {
    // The slot passes straight to the next in line.
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

/** A staged photo's bytes, shared by its thumbnail and the viewer. `null` reads nothing. */
function usePrivatePhoto(id: string | null) {
  const { user } = useAuth();
  const { data, isError, error } = useQuery({
    queryKey: ['erpMcp', user?.uid, 'photo', id],
    queryFn: ({ signal }) => inTurn(() => consoleApi.photo(id!), signal),
    enabled: Boolean(user) && id !== null,
    retry: false,
    // The bytes behind an uploadId never change: zooming must not fetch them again.
    staleTime: Infinity,
    // Nor must reopening the proposal: each photo costs one of the operator's 120 calls
    // per minute, and approving needs one too.
    gcTime: 5 * 60_000,
  });
  return { url: data ? 'data:image/jpeg;base64,' + data.base64 : null, isError, error };
}

/** Opens the viewer on a photo. `label` names the button, unique on the screen. */
type Zoom = { label: string; open: () => void };

function Zoomable({ zoom, children }: { zoom: Zoom | undefined; children: React.ReactNode }) {
  if (!zoom) return children;
  return (
    <UnstyledButton
      type="button"
      onClick={zoom.open}
      aria-label={zoom.label}
      aria-haspopup="dialog"
      style={{ display: 'block', width: '100%', cursor: 'zoom-in' }}
    >
      {children}
    </UnstyledButton>
  );
}

function Thumbnail({ id, zoom }: { id: string; zoom?: Zoom }) {
  const { url, isError, error } = usePrivatePhoto(id);
  return (
    <Stack gap={4}>
      {isError ? (
        <Text size="sm" c="red">
          {errorMessage(error)}
        </Text>
      ) : url ? (
        <Zoomable zoom={zoom}>
          <Image
            src={url}
            alt="Foto privada para conferência"
            radius="sm"
            mah={375}
            fit="contain"
          />
        </Zoomable>
      ) : (
        <Loader size="xs" />
      )}
      <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
        {id}
      </Text>
    </Stack>
  );
}

/** A photo in a review gallery: staged by the agent, or already in the catalog. */
type Shown = { uploadId: string } | { foto: Foto };

/** One gallery's fullscreen viewer. Closed (`pos` null), it reads nothing. */
function Viewer({
  photos,
  pos,
  onChange,
}: {
  photos: Shown[];
  pos: number | null;
  onChange: (pos: number | null) => void;
}) {
  const shown = pos === null ? null : (photos[pos] ?? null);
  const staged = usePrivatePhoto(shown && 'uploadId' in shown ? shown.uploadId : null);
  const original = useFotoOriginal(
    getFirebaseFirestore(),
    shown && 'foto' in shown ? shown.foto : null,
  );
  const { url, loading } =
    shown && 'uploadId' in shown
      ? { url: staged.url, loading: !staged.url && !staged.isError }
      : original;
  return (
    <ImageViewerModal
      opened={shown !== null}
      url={url}
      loading={loading}
      pos={pos ?? 0}
      total={shown ? photos.length : 0}
      onNavigate={(delta) => pos !== null && onChange(pos + delta)}
      onClose={() => onChange(null)}
    />
  );
}

export function Photos({ ids }: { ids: string[] }) {
  const [pos, setPos] = useState<number | null>(null);
  return (
    <>
      <SimpleGrid cols={{ base: 1, sm: Math.min(2, ids.length) }}>
        {ids.map((id, i) => (
          <Thumbnail
            key={id}
            id={id}
            zoom={{ label: `Ampliar foto ${i + 1}`, open: () => setPos(i) }}
          />
        ))}
      </SimpleGrid>
      <Viewer photos={ids.map((uploadId) => ({ uploadId }))} pos={pos} onChange={setPos} />
    </>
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

function ExistingPhoto({ foto, zoom }: { foto: Foto; zoom: Zoom }) {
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
    <Zoomable zoom={zoom}>
      <Image src={photo.url} alt="Foto atual do cadastro" fit="contain" mah={220} loading="lazy" />
    </Zoomable>
  );
}

/** One group of photos that leave the gallery. It has its own viewer: the arrows never cross groups. */
function LeavingPhotos({
  title,
  label,
  zoomLabel,
  color,
  photos,
}: {
  title: string;
  label: string;
  zoomLabel: string;
  color: 'red' | 'gray';
  photos: { i: number; foto: Foto }[];
}) {
  const [pos, setPos] = useState<number | null>(null);
  if (!photos.length) return null;
  return (
    <>
      <Text fw={600} c={color === 'red' ? 'red' : undefined}>
        {title}
      </Text>
      <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="xs">
        {photos.map(({ i, foto }, at) => (
          <Paper key={i} p="sm" withBorder bg={`var(--mantine-color-${color}-light)`}>
            <Stack gap="xs">
              <Text size="sm" fw={600}>
                {label} {i + 1}
              </Text>
              <ExistingPhoto
                foto={foto}
                zoom={{ label: `${zoomLabel} ${at + 1}`, open: () => setPos(at) }}
              />
            </Stack>
          </Paper>
        ))}
      </SimpleGrid>
      <Viewer photos={photos} pos={pos} onChange={setPos} />
    </>
  );
}

export function PhotoOrder({ order }: { order: z.infer<typeof photoOrderSchema> }) {
  const { grupos } = useGrupos(order.after.some((foto) => foto.variantePath));
  const removed = order.removidas.flatMap((i) => {
    const foto = order.before[i];
    return foto ? [{ i, foto }] : [];
  });
  const proposed = order.after.map((foto) => {
    const matches = (item: { arquivoOuterRef?: string | null; variantePath?: string | null }) =>
      item.arquivoOuterRef === foto.arquivoOuterRef && item.variantePath === foto.variantePath;
    const index = order.before.findIndex(matches);
    return {
      foto,
      upload: order.fotosNovas.find(matches),
      origin: order.restauradas.some(matches)
        ? 'Restaurada das referências'
        : index < 0
          ? 'Foto nova'
          : 'Antes na posição ' + (index + 1),
    };
  });
  const [pos, setPos] = useState<number | null>(null);
  return (
    <Stack gap="sm">
      <LeavingPhotos
        title="Vão para as referências"
        label="Sai da posição"
        zoomLabel="Ampliar foto arquivada"
        color="gray"
        photos={removed.filter(({ i }) => order.arquivadas.includes(i))}
      />
      <LeavingPhotos
        title="Fotos removidas"
        label="Removida da posição"
        zoomLabel="Ampliar foto removida"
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
        {proposed.map(({ foto, origin, upload }, i) => {
          const zoom = { label: `Ampliar foto ${i + 1}`, open: () => setPos(i) };
          return (
            <Paper key={i} p="sm" withBorder>
              <Stack gap="xs">
                <Text size="sm" fw={600}>
                  {i + 1} · {origin}
                </Text>
                {upload ? (
                  <Thumbnail id={upload.uploadId} zoom={zoom} />
                ) : (
                  <ExistingPhoto foto={foto} zoom={zoom} />
                )}
                <Text size="xs" c="dimmed">
                  {foto.variantePath ? optionName(grupos, foto.variantePath) : 'Todas as variações'}
                </Text>
              </Stack>
            </Paper>
          );
        })}
      </SimpleGrid>
      <Viewer
        photos={proposed.map(({ foto, upload }) => upload ?? { foto })}
        pos={pos}
        onChange={setPos}
      />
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
