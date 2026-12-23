'use client';

import { useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Center,
  Group,
  Image,
  Loader,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  UnstyledButton,
} from '@mantine/core';
import { IconChevronDown, IconChevronRight } from '@tabler/icons-react';
import type { Firestore } from 'firebase/firestore';
import { useFormContext } from 'react-hook-form';
import { PERM } from '@delfrance/auth';
import { buildQuery, limit, orderByField } from '@delfrance/data';
import { type SnapshotRow, useSnapshot } from '@delfrance/data/hooks';
import {
  type Foto,
  type FotoReferencia,
  FOTOS_REFERENCIA_POR_PAGINA,
  type GrupoComId,
  ORIGEM_FOTO_REFERENCIA,
  parseFakePath,
} from '@delfrance/schemas';
import { useObjectViewTransactionDocuments } from '@delfrance/ui';
import { FotoViewerModal } from '@/components/photo-manager/FotoViewerModal';
import { usePermission } from '@/lib/auth';
import { fotoReferenciaCollection } from '@/lib/data/fotoReferenciaCollection';
import { fotoArquivoIdCandidates, useProdutoFotoUrl } from '@/lib/produtos/fotoCapa';
import {
  estaNaGaleria,
  type FotoEditavel,
  restaurarNaGaleria,
} from '@/lib/produtos/fotosReferencia';

type Linha = SnapshotRow<FotoReferencia>;

const dataFmt = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const VAZIO: never[] = [];

export interface FotosReferenciaPanelProps {
  db: Firestore;
  produtoId: string;
  grupos: GrupoComId[];
  /** Ids staged for permanent deletion, applied when the produto is saved. */
  value: string[] | null;
  onChange: (next: string[] | null) => void;
  disabled?: boolean;
}

/**
 * "Fotos de referência" — the photos that left the gallery and are kept.
 *
 * Reads NOTHING until someone opens it: no query, no thumbnail and no count (a
 * count would cost a read). The full-size file is fetched only by the viewer.
 */
export function FotosReferenciaPanel({
  db,
  produtoId,
  grupos,
  value,
  onChange,
  disabled,
}: FotosReferenciaPanelProps) {
  const [aberto, setAberto] = useState(false);
  const [maximo, setMaximo] = useState(FOTOS_REFERENCIA_POR_PAGINA);
  const [vendo, setVendo] = useState<string | null>(null);
  const { allowed: podeExcluir } = usePermission(PERM.produto.delete);
  const documentos = useObjectViewTransactionDocuments();
  const form = useFormContext();
  const fotos = (form?.watch('fotos') as FotoEditavel[] | null | undefined) ?? VAZIO;
  const variacoesUid = (form?.watch('variacoesUid') as string[] | null | undefined) ?? VAZIO;

  const query = useMemo(
    () =>
      aberto
        ? buildQuery(fotoReferenciaCollection.ref(db, { produtoId }), [
            orderByField('arquivadaEm', 'desc'),
            // One more than shown, to know whether there is another page.
            limit(maximo + 1),
          ])
        : null,
    [aberto, db, produtoId, maximo],
  );
  const snap = useSnapshot(query);
  const linhas = snap.data?.slice(0, maximo) ?? VAZIO;
  const temMais = (snap.data?.length ?? 0) > maximo;
  const excluindo = value ?? VAZIO;
  const posVendo = linhas.findIndex((l) => l.id === vendo);

  function restaurar(linha: Linha) {
    form?.setValue('fotos', restaurarNaGaleria([...fotos], linha.data, variacoesUid), {
      shouldDirty: true,
    });
  }

  function alternarExclusao(linha: Linha) {
    if (excluindo.includes(linha.id)) {
      const resto = excluindo.filter((id) => id !== linha.id);
      onChange(resto.length > 0 ? resto : null);
      return;
    }
    // The version the operator is looking at: the save refuses to delete another.
    // `rebase`, not `seedBaseline`: the photo may have been staged (or deleted and
    // archived again) before in this editor, and that older baseline must go.
    documentos?.rebase(linha.path, linha.data);
    onChange([...excluindo, linha.id]);
  }

  return (
    <Paper withBorder p="sm" radius="md">
      <Stack gap="sm">
        <UnstyledButton type="button" aria-expanded={aberto} onClick={() => setAberto((v) => !v)}>
          <Group gap="xs">
            {aberto ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
            <Text fw={600} size="sm">
              Fotos de referência
            </Text>
            {excluindo.length > 0 && (
              <Badge color="red" size="xs">
                {excluindo.length} para excluir
              </Badge>
            )}
          </Group>
          <Text size="xs" c="dimmed">
            Fotos que saíram da galeria e continuam guardadas. Não vão para os canais.
          </Text>
        </UnstyledButton>

        {aberto && snap.error && (
          <Alert color="red">Não foi possível carregar as fotos de referência.</Alert>
        )}
        {aberto && !snap.error && snap.data === undefined && (
          <Center h={80}>
            <Loader size="sm" aria-label="Carregando fotos de referência" />
          </Center>
        )}
        {aberto && snap.data?.length === 0 && (
          <Text size="sm" c="dimmed">
            {snap.fromCache ? 'Procurando fotos…' : 'Nenhuma foto de referência.'}
          </Text>
        )}
        {aberto && linhas.length > 0 && (
          <SimpleGrid cols={{ base: 2, sm: 3, md: 4 }}>
            {linhas.map((linha, i) => (
              <Referencia
                key={linha.id}
                db={db}
                linha={linha}
                posicao={i + 1}
                opcao={nomeDaOpcao(grupos, linha.data.variantePath)}
                naGaleria={estaNaGaleria(fotos, linha.data, variacoesUid)}
                excluindo={excluindo.includes(linha.id)}
                onAbrir={() => setVendo(linha.id)}
                onRestaurar={disabled ? undefined : () => restaurar(linha)}
                onExcluir={disabled || !podeExcluir ? undefined : () => alternarExclusao(linha)}
                // Staging a deletion records the row as its baseline: server truth only.
                confirmada={snap.fromCache === false && !snap.hasPendingWrites}
              />
            ))}
          </SimpleGrid>
        )}
        {aberto && temMais && (
          <Group justify="center">
            <Button
              variant="default"
              size="xs"
              loading={snap.loading}
              onClick={() => setMaximo((n) => n + FOTOS_REFERENCIA_POR_PAGINA)}
            >
              Carregar mais
            </Button>
          </Group>
        )}
      </Stack>
      <FotoViewerModal
        db={db}
        foto={linhas[posVendo]?.data ?? null}
        pos={Math.max(posVendo, 0)}
        total={linhas.length}
        onNavigate={(delta) => setVendo(linhas[posVendo + delta]?.id ?? vendo)}
        onClose={() => setVendo(null)}
      />
    </Paper>
  );
}

function nomeDaOpcao(grupos: GrupoComId[], path: string | null): string | null {
  const opcao = path ? parseFakePath(path) : null;
  if (!opcao) return null;
  const grupo = grupos.find((g) => g.id === opcao.grupoId);
  const nome = grupo?.data.variacoes?.find((v) => v.id === opcao.varianteId)?.nome;
  return grupo && nome ? `${grupo.data.nome}: ${nome}` : null;
}

function Referencia({
  db,
  linha,
  posicao,
  opcao,
  naGaleria,
  excluindo,
  confirmada,
  onAbrir,
  onRestaurar,
  onExcluir,
}: {
  db: Firestore;
  linha: Linha;
  posicao: number;
  opcao: string | null;
  naGaleria: boolean;
  excluindo: boolean;
  confirmada: boolean;
  onAbrir: () => void;
  onRestaurar?: () => void;
  onExcluir?: () => void;
}) {
  const foto: Foto = linha.data;
  const ids = useMemo(() => fotoArquivoIdCandidates(foto), [foto]);
  const { photo, resolved } = useProdutoFotoUrl(db, ids);
  return (
    <Paper
      withBorder
      p={4}
      role="group"
      aria-label={`Foto de referência ${posicao}`}
      style={{
        opacity: excluindo ? 0.55 : 1,
        borderColor: excluindo ? 'var(--mantine-color-red-6)' : undefined,
      }}
    >
      <Stack gap={4}>
        {photo ? (
          <UnstyledButton
            type="button"
            onClick={onAbrir}
            aria-label={`Ampliar foto de referência ${posicao}`}
            style={{ cursor: 'zoom-in' }}
          >
            <Image
              src={photo.url}
              alt="Foto de referência"
              h={140}
              fit="cover"
              radius="sm"
              loading="lazy"
            />
          </UnstyledButton>
        ) : (
          <Center h={140}>
            {resolved ? (
              <Text size="xs" c="dimmed">
                Foto indisponível
              </Text>
            ) : (
              <Loader size="sm" />
            )}
          </Center>
        )}
        <Text size="xs" c="dimmed">
          {linha.data.origem === ORIGEM_FOTO_REFERENCIA.mcp ? 'Assistente' : 'Operador'} ·{' '}
          {dataFmt.format(new Date(linha.data.arquivadaEm / 1000))}
        </Text>
        {opcao && (
          <Text size="xs" c="dimmed">
            {opcao}
          </Text>
        )}
        {excluindo && (
          <Badge color="red" size="xs">
            Será excluída
          </Badge>
        )}
        <Group gap={4}>
          {onRestaurar &&
            !excluindo &&
            (naGaleria ? (
              <Badge color="blue" size="xs" variant="light">
                Na galeria
              </Badge>
            ) : (
              <Button
                size="compact-xs"
                variant="light"
                // A photo whose file is gone would come back broken.
                disabled={!photo}
                onClick={onRestaurar}
              >
                Restaurar
              </Button>
            ))}
          {onExcluir && (
            <Button
              size="compact-xs"
              variant="subtle"
              color={excluindo ? 'blue' : 'red'}
              disabled={!excluindo && !confirmada}
              onClick={onExcluir}
            >
              {excluindo ? 'Desfazer exclusão' : 'Excluir'}
            </Button>
          )}
        </Group>
      </Stack>
    </Paper>
  );
}
