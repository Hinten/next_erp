'use client';

import { useEditorDeletion } from '@/lib/auth/savedDeletion';
import { useMemo, useState } from 'react';
import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Divider,
  Group,
  Image,
  Loader,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  UnstyledButton,
} from '@mantine/core';
import {
  Dropzone,
  IMAGE_MIME_TYPE,
  MIME_TYPES,
  type FileRejection,
  type FileWithPath,
} from '@mantine/dropzone';
import { notifications } from '@mantine/notifications';
import {
  IconArchive,
  IconArrowBackUp,
  IconFolderUp,
  IconGripVertical,
  IconMaximize,
  IconPhotoOff,
  IconPhotoPlus,
  IconStar,
  IconStarFilled,
  IconTrash,
} from '@tabler/icons-react';
import {
  type CollisionDetection,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { arrayMove, rectSortingStrategy, SortableContext, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { FirebaseError } from 'firebase/app';
import type { Firestore } from 'firebase/firestore';
import { useFormContext } from 'react-hook-form';
import { arquivoCollection, StorageUploadError } from '@delfrance/storage';
import {
  type Foto,
  type FotoRefs,
  type FotoVariantSection,
  type GrupoComId,
  grupoOuterRef,
  remakeFakePath,
  splitFotoSections,
} from '@delfrance/schemas';
import { useDocSnapshot } from '@delfrance/data/hooks';
import { DELETE_MARK } from '@delfrance/ui';
import { ARCHIVE_MARK, type FotoEditavel, semMarca } from '@/lib/produtos/fotosReferencia';
import { chaveDeMidia, idFromRef } from './arquivoRef';
import { FotoViewerModal } from './FotoViewerModal';
import { UNAVAILABLE_LABEL } from './ImageViewerModal';
import { ConversaoHeicError, prepararFotoParaEnvio } from './heic';
import classes from './PhotoManager.module.css';

/** The identity-bearing fields of a foto's sortable id (no editor-only markers). */
type FotoIdParts = Pick<Foto, 'arquivoOuterRef' | 'variantePath'>;

/**
 * Build the dnd/React sortable id for every foto, indexed by global array
 * position. The id is `chaveDeMidia(arquivoOuterRef)|variantePath` plus an
 * occurrence ordinal that is **0 for a unique (arquivo, gallery) pair** — so the
 * common case yields an
 * id that stays STABLE across reorders: it tracks the item's identity, not its
 * position, so a drag doesn't change ids for the cards it passes (no
 * unmount/remount, no thumbnail snapshot re-subscribe). The ordinal only climbs
 * for a duplicated arquivo within the same gallery (legacy Flutter data, #139) —
 * index is thus a last-resort disambiguator for true duplicates, not the primary
 * key. ⚠️ Keyed by ARQUIVO, not by the raw ref: `arquivos/<id>` and
 * `documents/arquivos/<id>` are the same photo, so they share a base and the
 * ordinal tells them apart.
 */
export function buildSortableIds(fotos: readonly FotoIdParts[]): string[] {
  const seen = new Map<string, number>();
  return fotos.map((f) => {
    const base = `${chaveDeMidia(f.arquivoOuterRef)}|${f.variantePath ?? ''}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}#${n}`;
  });
}

/**
 * Raster images only — `storage.rules` refuses SVG (it can carry script and is
 * served from a public tokened URL), so the picker must not offer it.
 */
export const PHOTO_MIME = IMAGE_MIME_TYPE.filter((t) => t !== MIME_TYPES.svg);

/**
 * The dropzone's `accept`: every {@link PHOTO_MIME} type, plus HEIC/HEIF by
 * EXTENSION — Windows often hands a `.heic` over with an empty MIME type, and a
 * type-only list would refuse it. A HEIC is converted to JPG in the browser
 * before upload (`prepararFotoParaEnvio`), because the resize function cannot
 * decode it.
 */
export const PHOTO_ACCEPT: Record<string, string[]> = {
  ...Object.fromEntries(PHOTO_MIME.map((t) => [t, [] as string[]])),
  [MIME_TYPES.heic]: ['.heic'],
  [MIME_TYPES.heif]: ['.heif'],
};

/** Mirrors the 20 MiB photo cap in `storage.rules`. */
export const MAX_PHOTO_BYTES = 20 * 1024 * 1024;

function notifyRejected(rejections: FileRejection[]) {
  if (rejections.length === 0) return;
  notifications.show({
    color: 'red',
    message: `${rejections.length} arquivo(s) recusado(s): use JPG, PNG, GIF, WEBP, AVIF ou HEIC de até 20 MB.`,
  });
}

/** Droppable id prefix for a whole gallery section (drop target when empty). */
const CONTAINER_PREFIX = 'section::';

/** One gallery in display order; `null` grupo/uid = the parent-level gallery. */
interface SectionList {
  key: string;
  grupoId: string | null;
  uid: string | null;
  indexes: number[];
}

/** Whether the gallery already holds this ARQUIVO, in either stored ref spelling. */
function galleryHasPhoto(fotos: Foto[], indexes: number[], arquivoOuterRef: string): boolean {
  const chave = chaveDeMidia(arquivoOuterRef);
  return indexes.some((index) => {
    const foto = fotos[index];
    return foto !== undefined && chaveDeMidia(foto.arquivoOuterRef) === chave;
  });
}

/**
 * Multi-container collision detection. `closestCenter` made empty galleries
 * undroppable: their tiny body always lost the center-distance contest to a
 * photo card or a large gallery. Instead: prefer the foto card the pointer is
 * actually over (precise within-section sorting); else the section body the
 * pointer is inside (the empty-gallery drop); else fall back to rectangle
 * intersection.
 */
const galleryCollision: CollisionDetection = (args) => {
  const within = pointerWithin(args);
  const itemHits = within.filter((c) => !String(c.id).startsWith(CONTAINER_PREFIX));
  if (itemHits.length > 0) return itemHits;
  if (within.length > 0) return within;
  return rectIntersection(args);
};

/**
 * Alternating section background ("zebra striping") so each gallery reads as
 * its own block. `--mantine-color-default-hover` adapts to light/dark schemes.
 */
function stripeBg(index: number): string | undefined {
  return index % 2 === 1 ? 'var(--mantine-color-default-hover)' : undefined;
}

export interface PhotoManagerProps {
  /**
   * Upload adapter: takes the dropped file's bytes and resolves to the new
   * foto's refs (`arquivoOuterRef` + nullable derivative refs). The owner, the
   * storage path and resize behaviour all live INSIDE the adapter, so this
   * gallery is owner-agnostic (produto, tabela de medidas, …). `undefined` in
   * create mode (nothing saved yet) → the manager renders `emptyOwnerMessage`
   * instead of a dead dropzone.
   */
  uploadFoto?: (file: File) => Promise<FotoRefs>;
  /** Save-first message shown when `uploadFoto` is absent. */
  emptyOwnerMessage?: string;
  db: Firestore;
  /**
   * Variation groups (live), for the per-variant gallery sections. Optional —
   * without it every foto renders in the single parent-level gallery.
   */
  grupos?: GrupoComId[];
  /** Current `Produto.fotos` value from the form. */
  value: Foto[] | null;
  /** Push a new `fotos` array back into the form (RHF tracks it as dirty). */
  onChange: (next: Foto[]) => void;
  disabled?: boolean;
  /**
   * Offer "Mover para referências" on each photo (stages `ARCHIVE_MARK`). Only
   * for an owner whose save turns the mark into a `fotosReferencia` doc
   * (`separarFotosArquivadas`): anywhere else the photo would just be saved.
   */
  canArchive?: boolean;
}

/**
 * Owner-agnostic photo gallery for an ObjectView "Fotos" tab (produto, tabela de
 * medidas, …).
 *
 * Uploads go through the injected `uploadFoto` adapter — the owner, the Storage
 * path and resize behaviour all live inside it (e.g. a produto adapter wraps
 * `uploadProductImage`; a tabela-de-medidas adapter `uploadTabMediImage`). The
 * resulting `Foto` ref strings are appended to the form's `fotos` array and
 * persisted on save. Order is the array position (first = capa) — reorder with
 * drag-and-drop. Each thumbnail prefers the 200px derivative and falls back to
 * the original. ⚠️ Both owners are resized now, so the fallback covers only
 * fotos stored **before** that was true (tabela-de-medidas photos written with
 * null derivative refs) and the window between upload and the trigger landing —
 * it is not a permanent mode for any owner.
 *
 * Per-variant galleries (port of the Flutter `Fotos2ProdutoWidget`): when
 * `grupos` is supplied, the selected variants whose group has `permiteFotos` each
 * get their own section — uploads there tag the foto with
 * `grupoDeVariacoesOuterRef` + `variantePath`; untagged/orphaned fotos stay in the
 * parent-level section. Without `grupos` it's a single gallery.
 */
export function PhotoManager({
  uploadFoto,
  emptyOwnerMessage,
  db,
  grupos = [],
  value,
  onChange,
  disabled,
  canArchive = false,
}: PhotoManagerProps) {
  const { canRemove, mayRemove, newRow } = useEditorDeletion();
  const fotos = useMemo<FotoEditavel[]>(() => value ?? [], [value]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The fullscreen viewer, held as {which gallery, position within it} rather
  // than a global `fotos` index: sections are separate galleries, so paging stays
  // inside the one that was clicked. The gallery itself is DERIVED from
  // `sectionLists` on every render, so a foto disappearing underneath the viewer
  // (staged delete, a group change) closes it instead of showing the wrong photo.
  const [viewer, setViewer] = useState<{ sectionKey: string; pos: number } | null>(null);

  // Live sibling field via the ObjectView FormProvider: the variant sections
  // follow the parent's CURRENT `variacoesUid` (even unsaved edits from the
  // Variações tab). NOTE: react-hook-form's `useFormContext` is TYPED non-null
  // but actually returns `null` outside a provider (its context default —
  // verified against v7.75 dist), so the optional chaining is load-bearing:
  // without a form context the manager just renders no variant sections.
  const formCtx = useFormContext();
  const watchedUids = formCtx?.watch('variacoesUid') as string[] | null | undefined;

  const sections = useMemo(
    () => splitFotoSections({ fotos, parentUids: watchedUids ?? [], grupos }),
    [fotos, watchedUids, grupos],
  );

  const taggedIndexes = useMemo(
    () => fotos.map((f, i) => (f.variantePath ? i : -1)).filter((i) => i >= 0),
    [fotos],
  );

  // Galleries in display order — the shared structure for rendering and for
  // the cross-section drag handler (sections partition the fotos array).
  const sectionLists = useMemo<SectionList[]>(
    () => [
      { key: 'general', grupoId: null, uid: null, indexes: sections.general },
      ...sections.variants.map((s) => ({
        key: s.uid,
        grupoId: s.grupoId,
        uid: s.uid,
        indexes: s.fotoIndexes,
      })),
    ],
    [sections],
  );

  // dnd/React ids for every foto, by global array index — computed once over
  // the whole array so `locate` and each SectionGrid agree on the same ids.
  const sortableIds = useMemo(() => buildSortableIds(fotos), [fotos]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  if (!uploadFoto) {
    return (
      <Alert color="blue" variant="light">
        {emptyOwnerMessage ?? 'Salve o registro para enviar fotos.'}
      </Alert>
    );
  }

  // uploadFoto is non-null past the guard; capture it so the upload closure below
  // keeps the narrowing (TS doesn't carry it into nested fns).
  const upload = uploadFoto;

  /** Upload dropped files; `section` tags them to a variant gallery. */
  async function handleDrop(files: FileWithPath[], section?: FotoVariantSection) {
    setError(null);
    setUploading(true);
    try {
      // Dedup per section: the same image may legitimately appear in both the
      // parent gallery and a variant gallery, but not twice in the same one.
      // Refs compare by arquivo and tags are canonicalized, so both stored ref
      // spellings and Flutter-legacy path forms still dedup.
      const dedupKey = (ref: string, variantePath: string | null | undefined) =>
        `${chaveDeMidia(ref)}|${variantePath ? (remakeFakePath(variantePath) ?? variantePath) : ''}`;
      const seen = new Set(fotos.map((f) => dedupKey(f.arquivoOuterRef, f.variantePath)));
      // HEIC → JPG first, for EVERY file before ANY upload: a photo that cannot
      // be converted aborts the whole drop with nothing written to Storage.
      // Non-HEIC files come back untouched, and the decoder chunk is only
      // fetched when one of them really is HEIC.
      const ready: File[] = [];
      for (const file of files) ready.push(await prepararFotoParaEnvio(file, MAX_PHOTO_BYTES));
      const added: Foto[] = [];
      for (const file of ready) {
        const refs = await upload(file);
        const key = dedupKey(refs.arquivoOuterRef, section?.uid ?? null);
        if (seen.has(key)) continue; // dedup identical uploads in the same gallery
        seen.add(key);
        added.push({
          ...refs,
          grupoDeVariacoesOuterRef: section ? grupoOuterRef(section.grupoId) : null,
          variantePath: section?.uid ?? null,
        });
      }
      if (added.length > 0) {
        onChange([...fotos, ...added.map(newRow)]);
        notifications.show({ color: 'green', message: `${added.length} foto(s) enviada(s).` });
      } else {
        notifications.show({ color: 'gray', message: 'Foto(s) já adicionada(s).' });
      }
    } catch (err) {
      // Always log so a failed upload is traceable — the dropzone otherwise just
      // drops its spinner with no trace. Surface a message for the known cases.
      console.error('[PhotoManager] upload failed', err);
      if (err instanceof FirebaseError) {
        setError(`Falha ao enviar a foto (${err.code}). ${err.message}`);
      } else if (err instanceof StorageUploadError || err instanceof ConversaoHeicError) {
        setError(err.message);
      } else {
        // Unexpected (non-Firebase) error: already logged above; rethrow so it
        // isn't silently swallowed.
        throw err;
      }
    } finally {
      setUploading(false);
    }
  }

  function makeCover(index: number) {
    if (index > 0) onChange(arrayMove(fotos, index, 0));
  }

  // Staged deletion: mark the foto (kept in the array, shown struck-through with
  // an undo) instead of removing it. ObjectView strips marked items on save via
  // the `prepareForSave: stripMarkedForDeletion` wired on the `fotos` field.
  function toggleDelete(index: number) {
    const row = fotos[index];
    if (!row || (!row[DELETE_MARK] && !mayRemove(row))) return;
    onChange(fotos.map((f, i) => (i === index ? { ...f, [DELETE_MARK]: !f[DELETE_MARK] } : f)));
  }

  /** Staged archive: the photo leaves the gallery on save and is kept as a reference. */
  function toggleArchive(index: number) {
    onChange(
      fotos.map((f, i) =>
        i !== index
          ? f
          : f[ARCHIVE_MARK]
            ? semMarca(f, ARCHIVE_MARK)
            : { ...semMarca(f, DELETE_MARK), [ARCHIVE_MARK]: true },
      ),
    );
  }

  /**
   * Flutter's per-section deleteAll: any marked → unmark all, else mark all. A
   * photo going to the references is left alone here and in the bulk delete below.
   */
  function toggleDeleteSection(indexes: number[]) {
    const set = new Set(indexes);
    const anyMarked = indexes.some((i) => fotos[i]?.[DELETE_MARK]);
    onChange(
      fotos.map((f, i) =>
        set.has(i) && !f[ARCHIVE_MARK] && (anyMarked || mayRemove(f))
          ? { ...f, [DELETE_MARK]: !anyMarked }
          : f,
      ),
    );
  }

  /**
   * Move every variant-tagged foto to the parent gallery (staged on save).
   * Merging, not duplicating: a tagged copy whose image already exists in the
   * parent gallery (or in an earlier-stripped copy) is dropped — compared by
   * arquivo, so a copy whose ref is the other stored spelling merges too.
   * A photo already leaving on save (deleted or archived) stays where it is and
   * never counts as the copy to merge into: that would lose the one being moved.
   * The copy moving in replaces a parent copy that was leaving, or undoing the
   * mark would leave the photo twice in the gallery.
   */
  function moveAllToParent() {
    const saindo = (f: FotoEditavel) => f[ARCHIVE_MARK] || f[DELETE_MARK];
    if (!fotos.some((f) => f.variantePath && !saindo(f))) {
      notifications.show({ color: 'gray', message: 'As variações não possuem fotos para mover.' });
      return;
    }
    const inParent = new Set(
      fotos
        .filter((f) => !f.variantePath && !saindo(f))
        .map((f) => chaveDeMidia(f.arquivoOuterRef)),
    );
    const movendo = new Set(
      fotos.filter((f) => f.variantePath && !saindo(f)).map((f) => chaveDeMidia(f.arquivoOuterRef)),
    );
    const next: Foto[] = [];
    for (const f of fotos) {
      if (!f.variantePath && saindo(f) && movendo.has(chaveDeMidia(f.arquivoOuterRef))) continue;
      if (!f.variantePath || saindo(f)) {
        next.push(f);
        continue;
      }
      const chave = chaveDeMidia(f.arquivoOuterRef);
      if (inParent.has(chave)) continue; // already in the parent → merge
      inParent.add(chave);
      next.push({ ...f, grupoDeVariacoesOuterRef: null, variantePath: null });
    }
    onChange(next);
    notifications.show({
      color: 'green',
      message: 'Fotos movidas para o produto pai — salve para gravar.',
    });
  }

  /** Stage-delete every variant-tagged foto (undo per item or save to apply). */
  function deleteAllVariantFotos() {
    if (taggedIndexes.length === 0) {
      notifications.show({
        color: 'gray',
        message: 'As variações não possuem fotos para excluir.',
      });
      return;
    }
    const set = new Set(taggedIndexes);
    onChange(
      fotos.map((f, i) =>
        set.has(i) && !f[ARCHIVE_MARK] && mayRemove(f) ? { ...f, [DELETE_MARK]: true } : f,
      ),
    );
    notifications.show({
      color: 'yellow',
      message: 'Fotos das variações marcadas para exclusão — salve para aplicar.',
    });
  }

  /** Find a dragged foto by its sortable id: which gallery + position inside it. */
  function locate(id: string): { list: number; pos: number } | null {
    for (let li = 0; li < sectionLists.length; li += 1) {
      const pos = sectionLists[li]!.indexes.findIndex((i) => sortableIds[i] === id);
      if (pos >= 0) return { list: li, pos };
    }
    return null;
  }

  /**
   * One drag handler for every gallery: reorder inside a section, or — like
   * the old app's single reorderable list — drop a foto onto ANOTHER section
   * to move it there (retagging `grupoDeVariacoesOuterRef`/`variantePath`,
   * staged like any other edit). The global array is rebuilt section-major;
   * sections partition it, so the rebuild is exact and capa stays the first
   * parent-gallery foto.
   */
  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const src = locate(String(active.id));
    if (!src) return;

    const overId = String(over.id);
    let dstList: number;
    let dstPos: number;
    if (overId.startsWith(CONTAINER_PREFIX)) {
      // Dropped on a section body (e.g. an empty gallery) → append at the end.
      dstList = sectionLists.findIndex((l) => `${CONTAINER_PREFIX}${l.key}` === overId);
      if (dstList < 0) return;
      dstPos = sectionLists[dstList]!.indexes.length;
    } else {
      const dst = locate(overId);
      if (!dst) return;
      dstList = dst.list;
      dstPos = dst.pos;
    }

    const listsFotos = sectionLists.map((l) => l.indexes.map((i) => fotos[i]!));
    if (dstList === src.list) {
      listsFotos[src.list] = arrayMove(listsFotos[src.list]!, src.pos, dstPos);
    } else {
      const target = sectionLists[dstList]!;
      const moving = listsFotos[src.list]![src.pos]!;
      if (galleryHasPhoto(fotos, target.indexes, moving.arquivoOuterRef)) {
        notifications.show({
          color: 'gray',
          message: 'Esta foto já existe na galeria de destino.',
        });
        return;
      }
      listsFotos[src.list]!.splice(src.pos, 1);
      listsFotos[dstList]!.splice(dstPos, 0, {
        ...moving,
        grupoDeVariacoesOuterRef: target.grupoId ? grupoOuterRef(target.grupoId) : null,
        variantePath: target.uid,
      });
    }
    onChange(listsFotos.flat());
  }

  function renderGrid(
    sectionKey: string,
    indexes: number[],
    withCover: boolean,
    galleryLabel: string | null,
  ) {
    return (
      <SectionGrid
        sectionKey={sectionKey}
        indexes={indexes}
        fotos={fotos}
        sortableIds={sortableIds}
        db={db}
        withCover={withCover}
        galleryLabel={galleryLabel}
        disabled={disabled}
        onCover={makeCover}
        onToggleDelete={toggleDelete}
        onToggleArchive={canArchive ? toggleArchive : undefined}
        onOpen={(pos) => setViewer({ sectionKey, pos })}
      />
    );
  }

  /** The gallery the viewer is paging through, re-derived on every render. */
  const viewerIndexes = viewer
    ? (sectionLists.find((s) => s.key === viewer.sectionKey)?.indexes ?? [])
    : [];
  const viewerFoto = viewer ? (fotos[viewerIndexes[viewer.pos] ?? -1] ?? null) : null;

  /** Step within the viewer's gallery; a step past either end is a no-op. */
  function navigateViewer(delta: -1 | 1) {
    setViewer((prev) => {
      if (!prev) return prev;
      const indexes = sectionLists.find((s) => s.key === prev.sectionKey)?.indexes ?? [];
      const next = prev.pos + delta;
      return next >= 0 && next < indexes.length ? { ...prev, pos: next } : prev;
    });
  }

  function sectionDeleteLabel(indexes: number[]) {
    return indexes.some((i) => fotos[i]?.[DELETE_MARK]) ? 'Desfazer exclusões' : 'Excluir todas';
  }

  return (
    <Stack>
      {!disabled && (
        <Dropzone
          onDrop={(files) => handleDrop(files)}
          onReject={notifyRejected}
          accept={PHOTO_ACCEPT}
          maxSize={MAX_PHOTO_BYTES}
          loading={uploading}
          multiple
        >
          <Group justify="center" gap="sm" mih={100} style={{ pointerEvents: 'none' }}>
            <IconPhotoPlus size={32} />
            <div>
              <Text size="sm">Arraste imagens aqui ou clique para selecionar</Text>
              <Text size="xs" c="dimmed">
                JPG, PNG, GIF, WEBP, AVIF ou HEIC (convertido para JPG) · até 20 MB
              </Text>
            </div>
          </Group>
        </Dropzone>
      )}

      {error && <Alert color="red">{error}</Alert>}

      {!disabled && sections.variants.length > 0 && taggedIndexes.length > 0 && (
        <Group justify="flex-end" gap="xs">
          <Button
            variant="default"
            size="xs"
            leftSection={<IconFolderUp size={14} />}
            onClick={moveAllToParent}
          >
            Mover fotos para o produto pai
          </Button>
          {taggedIndexes.some((i) => canRemove(fotos[i])) && (
            <Button variant="subtle" color="red" size="xs" onClick={deleteAllVariantFotos}>
              Excluir fotos das variações
            </Button>
          )}
        </Group>
      )}

      <DndContext sensors={sensors} collisionDetection={galleryCollision} onDragEnd={handleDragEnd}>
        {/* Zebra-striped sections (alternating background) so each gallery
            reads as its own block — the parent gallery is stripe 0. */}
        <Paper p="sm" radius="md" bg={stripeBg(0)}>
          {renderGrid('general', sections.general, true, null)}
        </Paper>

        {sections.variants.map((section, idx) => (
          <Paper key={section.uid} p="sm" radius="md" bg={stripeBg(idx + 1)}>
            <Stack gap="xs">
              <Divider
                label={
                  <Group gap="xs">
                    <Text size="sm" fw={600}>
                      {section.grupoNome}: {section.varianteNome}
                    </Text>
                    {!disabled &&
                      section.fotoIndexes.some(
                        (i) => fotos[i]?.[DELETE_MARK] || canRemove(fotos[i]),
                      ) && (
                        <Button
                          variant="subtle"
                          color="red"
                          size="compact-xs"
                          onClick={() => toggleDeleteSection(section.fotoIndexes)}
                        >
                          {sectionDeleteLabel(section.fotoIndexes)}
                        </Button>
                      )}
                  </Group>
                }
                labelPosition="left"
              />
              {renderGrid(
                section.uid,
                section.fotoIndexes,
                false,
                `${section.grupoNome}: ${section.varianteNome}`,
              )}
              {!disabled && (
                <Dropzone
                  onDrop={(files) => handleDrop(files, section)}
                  onReject={notifyRejected}
                  accept={PHOTO_ACCEPT}
                  maxSize={MAX_PHOTO_BYTES}
                  loading={uploading}
                  multiple
                >
                  <Group justify="center" gap="xs" mih={48} style={{ pointerEvents: 'none' }}>
                    <IconPhotoPlus size={20} />
                    <Text size="xs" c="dimmed">
                      Adicionar fotos para {section.varianteNome}
                    </Text>
                  </Group>
                </Dropzone>
              )}
            </Stack>
          </Paper>
        ))}
      </DndContext>

      {/* Top level on purpose — never nested inside another <Modal>. */}
      <FotoViewerModal
        db={db}
        foto={viewerFoto}
        pos={viewer?.pos ?? 0}
        total={viewerFoto ? viewerIndexes.length : 0}
        onNavigate={navigateViewer}
        onClose={() => setViewer(null)}
      />
    </Stack>
  );
}

interface SectionGridProps {
  sectionKey: string;
  /** Global indexes of this gallery's fotos, in display order. */
  indexes: number[];
  fotos: FotoEditavel[];
  /** dnd/React ids by global array index — see `buildSortableIds`. */
  sortableIds: string[];
  db: Firestore;
  withCover: boolean;
  /**
   * Human name of this gallery ("Cores: Azul"), or `null` for the parent-level
   * one — disambiguates the per-card "Ampliar foto N" label across sections.
   */
  galleryLabel: string | null;
  disabled?: boolean;
  onCover: (index: number) => void;
  onToggleDelete: (index: number) => void;
  onToggleArchive?: (index: number) => void;
  /** Open the fullscreen viewer at `pos` — the position WITHIN this gallery. */
  onOpen: (pos: number) => void;
}

/**
 * One gallery's sortable grid. The whole body is a droppable container so a
 * foto can be dragged INTO this section even when it's empty (the drop retags
 * it — see `handleDragEnd`).
 */
function SectionGrid({
  sectionKey,
  indexes,
  fotos,
  sortableIds,
  db,
  withCover,
  galleryLabel,
  disabled,
  onCover,
  onToggleDelete,
  onToggleArchive,
  onOpen,
}: SectionGridProps) {
  const { active, over, isOver, setNodeRef } = useDroppable({
    id: `${CONTAINER_PREFIX}${sectionKey}`,
    data: { sectionKey },
    disabled,
  });
  const draggedRef: unknown = active?.data.current?.arquivoOuterRef;
  const isSource = active?.data.current?.sectionKey === sectionKey;
  const acceptsPhoto =
    !disabled &&
    !isSource &&
    typeof draggedRef === 'string' &&
    !galleryHasPhoto(fotos, indexes, draggedRef);
  let dropState: 'available' | 'target' | 'reorder' | undefined;
  if (acceptsPhoto) {
    // The collision target can be the grid itself or a sortable photo inside it.
    dropState = over?.data.current?.sectionKey === sectionKey ? 'target' : 'available';
  } else if (isSource && isOver) {
    dropState = 'reorder';
  }

  return (
    <SortableContext items={indexes.map((i) => sortableIds[i]!)} strategy={rectSortingStrategy}>
      <Box
        ref={setNodeRef}
        p={2}
        role="group"
        aria-label={galleryLabel ?? 'Galeria principal'}
        className={classes.grid}
        data-photo-drop-state={dropState}
      >
        {indexes.length === 0 ? (
          // A real drop target even when empty — fotos can be dragged INTO
          // this gallery from any other section.
          <Group
            justify="center"
            mih={56}
            style={{
              border: '1px dashed var(--mantine-color-gray-4)',
              borderRadius: 4,
            }}
          >
            <Text size="sm" c="dimmed">
              Nenhuma foto — arraste uma foto para cá.
            </Text>
          </Group>
        ) : (
          <SimpleGrid cols={{ base: 2, sm: 3, md: 4 }}>
            {indexes.map((index, pos) => {
              const foto = fotos[index]!;
              return (
                <SortableFoto
                  key={sortableIds[index]!}
                  sortableId={sortableIds[index]!}
                  sectionKey={sectionKey}
                  foto={foto}
                  db={db}
                  pos={pos}
                  galleryLabel={galleryLabel}
                  isCover={withCover && index === 0}
                  showCover={withCover}
                  marked={!!foto[DELETE_MARK]}
                  disabled={disabled}
                  onCover={() => onCover(index)}
                  archived={!!foto[ARCHIVE_MARK]}
                  onToggleDelete={() => onToggleDelete(index)}
                  onToggleArchive={onToggleArchive && (() => onToggleArchive(index))}
                  onOpen={() => onOpen(pos)}
                />
              );
            })}
          </SimpleGrid>
        )}
      </Box>
    </SortableContext>
  );
}

interface SortableFotoProps {
  /** Unique dnd id (`ref|variantePath#occurrence`) — see `buildSortableIds`. */
  sortableId: string;
  sectionKey: string;
  foto: Foto;
  db: Firestore;
  /** 0-based position within its gallery, for the "ampliar" label. */
  pos: number;
  /** Gallery name for that label, or `null` for the parent-level gallery. */
  galleryLabel: string | null;
  isCover: boolean;
  /** Cover actions only exist in the parent-level gallery. */
  showCover: boolean;
  /** Marked for deletion — rendered dimmed with an undo button. */
  marked: boolean;
  /** Marked to move to the reference photos — dimmed, with an undo button. */
  archived: boolean;
  disabled?: boolean;
  onCover: () => void;
  onToggleDelete: () => void;
  onToggleArchive?: () => void;
  /** Open this foto in the fullscreen viewer. */
  onOpen: () => void;
}

function SortableFoto({
  sortableId,
  sectionKey,
  foto,
  db,
  pos,
  galleryLabel,
  isCover,
  showCover,
  marked,
  archived,
  disabled,
  onCover,
  onToggleDelete,
  onToggleArchive,
  onOpen,
}: SortableFotoProps) {
  const { canRemove } = useEditorDeletion();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: sortableId,
    disabled,
    data: { sectionKey, arquivoOuterRef: foto.arquivoOuterRef },
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : marked || archived ? 0.55 : 1,
    borderColor: marked ? 'var(--mantine-color-red-6)' : undefined,
  };

  // Prefer the 200px derivative; fall back to the original while the resize
  // Cloud Function is still generating it (or not yet deployed).
  const derivRef = useMemo(() => {
    const id = idFromRef(foto.arquivo200pxOuterRef);
    return id ? arquivoCollection.docRef(db, {}, id) : null;
  }, [db, foto.arquivo200pxOuterRef]);
  const originalRef = useMemo(() => {
    const id = idFromRef(foto.arquivoOuterRef);
    return id ? arquivoCollection.docRef(db, {}, id) : null;
  }, [db, foto.arquivoOuterRef]);
  const deriv = useDocSnapshot(derivRef);
  // Prefer the 200px derivative when it exists; otherwise show the original.
  // Once the derivative is available the original listener is redundant, so we
  // pass `null` to release it (one live listener per thumbnail, not two). The
  // live snapshot still upgrades the thumbnail automatically when the resize
  // function later produces the derivative.
  const original = useDocSnapshot(deriv.data ? null : originalRef);
  const url = deriv.data?.data?.url ?? original.data?.data?.url ?? null;
  // A listener that ended in an error (the record may not be read, or the read
  // failed) delivers nothing more, so waiting on it would spin for ever: say the
  // photo is unavailable instead. Only the listener the card is still waiting on
  // decides — the original's, or the derivative's when the photo names no
  // original — and only once the derivative has answered, since it is the
  // preferred source and may still deliver. A derivative error alone is not
  // final: the original is then read as the fallback. Every error code reads the
  // same on the card; the code itself goes in the placeholder's `title`, so a
  // refusal and an outage can still be told apart.
  const finalError = originalRef ? original.error : deriv.error;
  const unavailable = !deriv.loading && finalError !== undefined;

  return (
    <Paper ref={setNodeRef} style={style} withBorder p={4} pos="relative">
      <Box pos="relative">
        {url ? (
          // ⚠️ This gallery renders inside ObjectView's <form>, so this control
          // must never become a SUBMIT button — clicking a photo would save the
          // record. `UnstyledButton` already defaults to `type="button"`; the
          // explicit prop keeps that guarantee visible if the element changes.
          // Deliberately outside the `!disabled` guards — viewing a photo is
          // exactly what a read-only screen is for. The dnd listeners live on the
          // grip alone, so this click is unclaimed.
          <UnstyledButton
            type="button"
            onClick={onOpen}
            // Scoped to the gallery: `pos` restarts at 0 in every section, so
            // without this a produto with variações carries several buttons
            // named exactly "Ampliar foto 1" — a Playwright strict-mode
            // violation for the first spec that reaches for one.
            aria-label={
              galleryLabel ? `Ampliar foto ${pos + 1} (${galleryLabel})` : `Ampliar foto ${pos + 1}`
            }
            style={{ display: 'block', width: '100%', cursor: 'zoom-in' }}
          >
            <Image src={url} alt="Foto do produto" h={140} fit="cover" radius="sm" />
            {/* Affordance cue only — the button owns the click. */}
            <IconMaximize
              size={16}
              aria-hidden
              style={{
                position: 'absolute',
                bottom: 4,
                right: 4,
                color: 'var(--mantine-color-white)',
                filter: 'drop-shadow(0 0 2px rgba(0, 0, 0, 0.8))',
                pointerEvents: 'none',
              }}
            />
          </UnstyledButton>
        ) : unavailable ? (
          // The card keeps its reorder, cover and remove controls below: a photo
          // that cannot be shown can still be taken off the produto.
          <Stack
            align="center"
            justify="center"
            gap={4}
            h={140}
            role="img"
            aria-label={UNAVAILABLE_LABEL}
            title={finalError?.code}
          >
            <IconPhotoOff size={32} color="var(--mantine-color-gray-5)" aria-hidden />
            <Text size="xs" c="dimmed">
              {UNAVAILABLE_LABEL}
            </Text>
          </Stack>
        ) : (
          <Group justify="center" h={140}>
            <Loader size="sm" />
          </Group>
        )}
        {isCover && !marked && !archived && (
          <Badge color="blue" size="xs" pos="absolute" top={4} left={4}>
            Capa
          </Badge>
        )}
        {marked && (
          <Badge color="red" size="xs" pos="absolute" top={4} left={4}>
            Será excluída
          </Badge>
        )}
        {archived && (
          <Badge color="gray" size="xs" pos="absolute" top={4} left={4}>
            Vai para referências
          </Badge>
        )}
        {!disabled && (
          <ActionIcon
            variant="default"
            size="sm"
            pos="absolute"
            top={4}
            right={4}
            style={{ cursor: 'grab' }}
            aria-label="Reordenar"
            {...attributes}
            {...listeners}
          >
            <IconGripVertical size={14} />
          </ActionIcon>
        )}
      </Box>
      {!disabled && (
        <Group justify="space-between" mt={4} gap={4}>
          {showCover ? (
            <ActionIcon
              variant="subtle"
              size="sm"
              onClick={onCover}
              disabled={isCover || marked || archived}
              aria-label="Definir como capa"
            >
              {isCover ? <IconStarFilled size={14} /> : <IconStar size={14} />}
            </ActionIcon>
          ) : (
            <span />
          )}
          {marked ? (
            <ActionIcon
              variant="subtle"
              color="blue"
              size="sm"
              onClick={onToggleDelete}
              aria-label="Desfazer exclusão"
            >
              <IconArrowBackUp size={14} />
            </ActionIcon>
          ) : archived ? (
            <ActionIcon
              variant="subtle"
              color="blue"
              size="sm"
              onClick={onToggleArchive}
              aria-label="Desfazer envio para referências"
            >
              <IconArrowBackUp size={14} />
            </ActionIcon>
          ) : (
            <Group gap={4}>
              {onToggleArchive && (
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size="sm"
                  onClick={onToggleArchive}
                  aria-label="Mover para referências"
                  title="Mover para referências"
                >
                  <IconArchive size={14} />
                </ActionIcon>
              )}
              {canRemove(foto) && (
                <ActionIcon
                  variant="subtle"
                  color="red"
                  size="sm"
                  onClick={onToggleDelete}
                  aria-label="Remover foto"
                >
                  <IconTrash size={14} />
                </ActionIcon>
              )}
            </Group>
          )}
        </Group>
      )}
    </Paper>
  );
}
