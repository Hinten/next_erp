'use client';

import { useState } from 'react';
import { ActionIcon, Box, Center, Group, Image, Loader, Modal, Stack, Text } from '@mantine/core';
import { useHotkeys } from '@mantine/hooks';
import { IconChevronLeft, IconChevronRight, IconPhotoOff } from '@tabler/icons-react';

/**
 * Accessible label for the placeholder shown when the photo can't be displayed.
 * Shared with the gallery card (`PhotoManager`), so both say it the same way.
 */
export const UNAVAILABLE_LABEL = 'Foto indisponível';

export interface ImageViewerModalProps {
  opened: boolean;
  /** The image to show (any `<img>` source), or `null` while there is none. */
  url: string | null;
  /** Whether `url` is still being resolved: a loader instead of the placeholder. */
  loading: boolean;
  /** 0-based position of the image within its gallery. */
  pos: number;
  /** Size of the gallery being paged through; `<= 1` hides the arrows. */
  total: number;
  /** Move `delta` photos within the gallery (already clamped here at both ends). */
  onNavigate: (delta: -1 | 1) => void;
  onClose: () => void;
  onRestoreFocus?: (() => void) | undefined;
}

/**
 * The fullscreen image viewer itself, for whoever already has an image source.
 * For a catalog `foto`, use `FotoViewerModal`, which resolves its original.
 *
 * ⚠️ Mount it at the owner's top level, never inside another `<Modal>` —
 * `keepMounted` defaults to `false`, so a parent closing unmounts this one
 * mid-interaction (see `despacho/checkout/_components/useConfirm.tsx`, #1096).
 */
export function ImageViewerModal({
  opened,
  url,
  loading,
  pos,
  total,
  onNavigate,
  onClose,
  onRestoreFocus,
}: ImageViewerModalProps) {
  // Track failed loads BY url, not a single boolean: paging to another photo
  // must not inherit the previous one's broken state.
  const [erroredUrls, setErroredUrls] = useState<ReadonlySet<string>>(() => new Set());
  const markErrored = (u: string) => setErroredUrls((prev) => new Set(prev).add(u));

  // This component never unmounts — it is rendered unconditionally at its
  // owner's top level — so without a reset a single transient failure
  // (a signed-URL hiccup, a dropped request) would pin that photo to
  // "indisponível" for the life of the screen. Closing buys one fresh
  // attempt per open, while paging inside ONE open still remembers which urls
  // failed. Reset in the handler, not an effect: every user-initiated close
  // (Escape, the X, click-outside) funnels through Mantine's `onClose`.
  const handleClose = () => {
    setErroredUrls(new Set());
    onClose();
  };

  const hasPrev = pos > 0;
  const hasNext = pos < total - 1;

  // The hook stays mounted while the viewer is closed (so Mantine keeps its
  // open/close transition), hence the `opened` guard.
  // ⚠️ The guard has to sit on `preventDefault` TOO, not just inside the
  // handler: `useHotkeys` calls `event.preventDefault()` BEFORE invoking the
  // handler (`use-hotkeys.mjs`: `if (options.preventDefault) event.preventDefault();
  // handler(event);`), and it defaults to `true` when no options object is
  // passed. A handler-only guard therefore stops the navigation but still
  // swallows the DEFAULT ACTION of every arrow key on the page — document-wide,
  // for as long as the owner is mounted.
  useHotkeys([
    ['ArrowLeft', () => opened && hasPrev && onNavigate(-1), { preventDefault: opened }],
    ['ArrowRight', () => opened && hasNext && onNavigate(1), { preventDefault: opened }],
  ]);

  let content: React.ReactNode;
  if (!opened) {
    // Closing: the owner has already dropped its image, so `url` is null and
    // `loading` false — but Mantine keeps these children mounted for the whole
    // ~200ms exit transition (`Transition.mjs`: `isExited ? null : children(...)`),
    // so falling through would flash the grey "indisponível" placeholder over
    // the photo on EVERY close.
    // ⚠️ Unreachable under vitest: `MantineTestProvider` sets `env="test"`,
    // which makes `Transition` drop its children synchronously.
    content = null;
  } else if (url !== null && !erroredUrls.has(url)) {
    content = (
      <Image
        src={url}
        alt={`Foto ${pos + 1}`}
        fit="contain"
        mah="calc(100vh - 160px)"
        onError={() => markErrored(url)}
      />
    );
  } else if (loading) {
    content = (
      <Center h={240}>
        <Loader />
      </Center>
    );
  } else {
    content = (
      <Center h={240} role="img" aria-label={UNAVAILABLE_LABEL}>
        <Stack align="center" gap="xs">
          <IconPhotoOff size={64} color="var(--mantine-color-gray-5)" aria-hidden />
          <Text size="sm" c="dimmed">
            {UNAVAILABLE_LABEL}
          </Text>
        </Stack>
      </Center>
    );
  }

  return (
    <Modal
      opened={opened}
      onClose={handleClose}
      returnFocus={!onRestoreFocus}
      onExitTransitionEnd={onRestoreFocus}
      fullScreen
      title={total > 0 ? `Foto ${pos + 1} de ${total}` : ''}
    >
      {/*
        ⚠️ The test id lives HERE, not on `Modal`. Mantine forwards unknown props
        to Modal.Root, a zero-box wrapper around the overlay and the content —
        `getByTestId(...)` resolves it but `toBeVisible()` never passes.
      */}
      <Stack data-testid="foto-viewer">
        <Group justify="center" align="center" wrap="nowrap" gap="md">
          {total > 1 && (
            <ActionIcon
              variant="default"
              size="lg"
              radius="xl"
              onClick={() => onNavigate(-1)}
              disabled={!hasPrev}
              aria-label="Foto anterior"
            >
              <IconChevronLeft size={20} />
            </ActionIcon>
          )}
          <Box style={{ flex: 1, minWidth: 0 }}>{content}</Box>
          {total > 1 && (
            <ActionIcon
              variant="default"
              size="lg"
              radius="xl"
              onClick={() => onNavigate(1)}
              disabled={!hasNext}
              aria-label="Próxima foto"
            >
              <IconChevronRight size={20} />
            </ActionIcon>
          )}
        </Group>
      </Stack>
    </Modal>
  );
}
