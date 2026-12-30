'use client';

import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  Alert,
  Badge,
  Button,
  Group,
  Image,
  Loader,
  Modal,
  Paper,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { IconDownload, IconExternalLink, IconEye } from '@tabler/icons-react';
import { useDocSnapshot } from '@delfrance/data/hooks';
import { arquivoCollection } from '@delfrance/storage';
import { useAuth } from '@/lib/auth';
import { saveBlob } from '@/lib/download/saveBlob';
import { consoleApi, errorMessage, type Proposal } from '@/lib/erp-mcp/console';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { isHttpUrl } from '@/lib/http/httpUrl';
import {
  fileDetail,
  mediaChanges,
  mediaSummary,
  phaseOf,
  type MediaKind,
  type MediaPreview,
  type MediaRow,
  type Phase,
} from './mediaDiff';

const TITLE: Record<MediaKind, string> = { videos: 'Vídeos', anexos: 'Anexos' };
const ONE: Record<MediaKind, string> = { videos: 'Vídeo', anexos: 'Anexo' };
const CHANGE = {
  sai: { label: 'Sai', color: 'red' },
  entra: { label: 'Entra', color: 'teal' },
  fica: { label: 'Fica', color: 'gray' },
} satisfies Record<MediaRow['change'], { label: string; color: string }>;

const DELETION: Record<Phase, string> = {
  open: 'O arquivo será excluído definitivamente.',
  applied: 'Arquivo enviado para exclusão definitiva.',
  closed: 'O arquivo seria excluído definitivamente.',
};

type RowProps = { row: MediaRow; kind: MediaKind; phase: Phase };

function FileRow({
  row,
  name,
  detail,
  phase,
  children,
}: Omit<RowProps, 'kind'> & { name: string; detail: string; children: ReactNode }) {
  const { label, color } = CHANGE[row.change];
  return (
    <Paper p="sm" withBorder component="li" style={{ listStyle: 'none' }}>
      <Group justify="space-between" wrap="nowrap" align="flex-start" gap="sm">
        <Group gap="sm" wrap="nowrap" align="flex-start" style={{ minWidth: 0 }}>
          <Badge variant="light" color={color} w={64} style={{ flexShrink: 0 }}>
            {label}
          </Badge>
          <div style={{ minWidth: 0 }}>
            <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>
              {name}
            </Text>
            {detail && (
              <Text size="xs" c="dimmed">
                {detail}
              </Text>
            )}
            {row.movedFrom !== null && (
              <Text size="xs" c="dimmed">
                {phase === 'closed' ? 'Iria' : 'Vai'} para a posição {row.position}. Antes na
                posição {row.movedFrom}.
              </Text>
            )}
            {row.change === 'sai' && (
              <Text size="sm" c={row.deleted && phase !== 'closed' ? 'red' : 'dimmed'}>
                {row.deleted ? DELETION[phase] : 'O mesmo arquivo continua em outra posição.'}
              </Text>
            )}
          </div>
        </Group>
        <div style={{ flexShrink: 0 }}>{children}</div>
      </Group>
    </Paper>
  );
}

/** A file already in the product. Its record holds the name it was sent with, when known. */
function CatalogFile({ row, kind, phase }: RowProps) {
  const ref = useMemo(
    () =>
      row.arquivoId ? arquivoCollection.docRef(getFirebaseFirestore(), {}, row.arquivoId) : null,
    [row.arquivoId],
  );
  const { data, loading } = useDocSnapshot(ref);
  const arquivo = data?.data;
  const name = arquivo?.originalFilename ?? row.nome ?? ONE[kind] + ' ' + row.position;
  return (
    <FileRow
      row={row}
      phase={phase}
      name={name}
      detail={fileDetail(arquivo?.contentType ?? row.tipo, row.tamanho, arquivo?.filename)}
    >
      {arquivo?.url && isHttpUrl(arquivo.url) ? (
        <Button
          component="a"
          href={arquivo.url}
          target="_blank"
          rel="noopener noreferrer"
          size="compact-sm"
          variant="light"
          leftSection={<IconExternalLink size={14} />}
          aria-label={'Abrir ' + name}
        >
          Abrir
        </Button>
      ) : loading ? (
        <Loader size="xs" />
      ) : (
        <Text size="xs" c="dimmed">
          Arquivo indisponível
        </Text>
      )}
    </FileRow>
  );
}

/** The staged file itself. Nothing is read until it mounts, and closing it frees the bytes. */
function StagedViewer({ uploadId, name }: { uploadId: string; name: string }) {
  const { user } = useAuth();
  const { data: blob, error } = useQuery({
    queryKey: ['erpMcp', user?.uid, 'arquivo', uploadId],
    queryFn: () => consoleApi.file(uploadId),
    enabled: Boolean(user),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  // The address lives as long as the element that shows it.
  const show = useCallback(
    (element: HTMLImageElement | HTMLVideoElement | HTMLIFrameElement | null) => {
      if (!element || !blob) return;
      const url = URL.createObjectURL(blob);
      element.src = url;
      return () => URL.revokeObjectURL(url);
    },
    [blob],
  );
  if (error) return <Alert color="red">{errorMessage(error)}</Alert>;
  if (!blob)
    return (
      <Group gap="sm" role="status">
        <Loader size="sm" />
        <Text size="sm">Carregando o arquivo…</Text>
      </Group>
    );
  return (
    <Stack gap="sm">
      {blob.type.startsWith('image/') ? (
        <Image ref={show} alt={name} fit="contain" mah="70vh" />
      ) : blob.type.startsWith('video/') ? (
        <video ref={show} controls aria-label={name} style={{ width: '100%', maxHeight: '70vh' }} />
      ) : (
        <iframe ref={show} title={name} style={{ width: '100%', height: '70vh', border: 0 }} />
      )}
      <Group justify="flex-end">
        <Button
          variant="default"
          leftSection={<IconDownload size={16} />}
          onClick={() => saveBlob(blob, name)}
        >
          Baixar
        </Button>
      </Group>
    </Stack>
  );
}

/**
 * A file the proposal adds. Until approval only its owner can read it, through the console. A new
 * product's preview never learns the file's catalogue id, so its applied row stays here without
 * "Abrir": the staged copy expires in 7 days, and the file itself is in the product.
 */
function StagedFile({ row, kind, phase }: RowProps) {
  const [opened, setOpened] = useState(false);
  const uploadId = phase === 'applied' ? null : row.uploadId;
  const name = row.nome ?? ONE[kind] + ' novo sem nome';
  return (
    <FileRow row={row} phase={phase} name={name} detail={fileDetail(row.tipo, row.tamanho)}>
      {uploadId && (
        <>
          <Button
            size="compact-sm"
            variant="light"
            leftSection={<IconEye size={14} />}
            aria-label={'Abrir ' + name}
            onClick={() => setOpened(true)}
          >
            Abrir
          </Button>
          <Modal opened={opened} onClose={() => setOpened(false)} title={name} size="xl" centered>
            <StagedViewer uploadId={uploadId} name={name} />
          </Modal>
        </>
      )}
    </FileRow>
  );
}

/** What a proposal does to a product's videos or attachments, in words, each file openable. */
export function MediaChanges({
  kind,
  media,
  order,
  status,
}: {
  kind: MediaKind;
  media: MediaPreview;
  /** `order` of the proposal's input: it tells which new file is which. */
  order?: unknown;
  status: Proposal['status'];
}) {
  const phase = phaseOf(status);
  const changes = mediaChanges(media, order);
  return (
    <Stack gap="xs">
      <Title order={5}>{TITLE[kind]}</Title>
      <Text size="sm">{mediaSummary(kind, changes, phase)}</Text>
      <Stack gap="xs" component="ul" m={0} p={0} aria-label={TITLE[kind]}>
        {changes.map((row) => {
          const File =
            row.change === 'entra' && !(phase === 'applied' && row.arquivoId)
              ? StagedFile
              : CatalogFile;
          return <File key={row.change + row.position} row={row} kind={kind} phase={phase} />;
        })}
      </Stack>
    </Stack>
  );
}
