'use client';

/**
 * Awaitable confirmation dialog — the imperative `confirm()` bridge the
 * devolução save-time flows need (the legacy Flutter dialogs were awaited
 * mid-save). `useConfirmDialog` returns a promise-returning `confirm(opts)`
 * plus the `element` to render once per view; the Modal is closable ONLY via
 * the Sim/Não buttons (the legacy dialogs were `barrierDismissible: false`).
 *
 * `ciencia: true` turns a question into an acknowledged risk: the dialog shows
 * a "Estou ciente do risco" checkbox and its confirm button stays DISABLED
 * until the operator ticks it. The tick belongs to ONE question — every new
 * question opens unticked, so an answer given to the previous one can never
 * carry over.
 */
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Button, Checkbox, Group, Modal, Stack, Text } from '@mantine/core';

export interface ConfirmDialogOptions {
  title: string;
  message: ReactNode;
  /** Defaults to "Sim". */
  confirmLabel?: string;
  /** Defaults to "Não". */
  cancelLabel?: string;
  /** Require the "Estou ciente do risco" tick before the confirm button enables. */
  ciencia?: true;
}

/** The checkbox label of every acknowledged-risk question (the buy modal's own). */
export const ROTULO_CIENCIA_RISCO = 'Estou ciente do risco';

export interface UseConfirmDialogResult {
  /** Open the dialog and resolve with the user's answer. */
  confirm: (opts: ConfirmDialogOptions) => Promise<boolean>;
  /** Render once in the view that owns the hook. */
  element: ReactNode;
}

export function useConfirmDialog(): UseConfirmDialogResult {
  const [opts, setOpts] = useState<ConfirmDialogOptions | null>(null);
  // The "Estou ciente do risco" tick of the question on screen — reset by every
  // new question and every answer.
  const [ciente, setCiente] = useState(false);
  // The pending promise's resolver — a ref, not state: it never affects
  // rendering and must be settled synchronously from the button handlers.
  const resolveRef = useRef<((answer: boolean) => void) | null>(null);

  const confirm = useCallback(
    (next: ConfirmDialogOptions) =>
      new Promise<boolean>((resolve) => {
        // A dangling previous promise (should not happen — dialogs are awaited
        // sequentially) resolves as "Não" so no caller hangs forever.
        resolveRef.current?.(false);
        resolveRef.current = resolve;
        setCiente(false);
        setOpts(next);
      }),
    [],
  );

  function settle(answer: boolean) {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    setCiente(false);
    setOpts(null);
    resolve?.(answer);
  }

  const exigeCiencia = opts?.ciencia === true;

  const element = (
    <Modal
      opened={opts !== null}
      onClose={() => settle(false)}
      title={opts?.title}
      centered
      withCloseButton={false}
      closeOnClickOutside={false}
      closeOnEscape={false}
    >
      <Stack>
        {typeof opts?.message === 'string' ? <Text>{opts.message}</Text> : opts?.message}
        {exigeCiencia && (
          <Checkbox
            label={ROTULO_CIENCIA_RISCO}
            checked={ciente}
            onChange={(e) => setCiente(e.currentTarget.checked)}
          />
        )}
        <Group justify="flex-end">
          <Button variant="subtle" onClick={() => settle(false)}>
            {opts?.cancelLabel ?? 'Não'}
          </Button>
          <Button
            onClick={() => settle(true)}
            disabled={exigeCiencia && !ciente}
            color={exigeCiencia ? 'orange' : undefined}
          >
            {opts?.confirmLabel ?? 'Sim'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );

  return { confirm, element };
}

export interface EscolhaOpcao<T extends string> {
  readonly value: T;
  readonly label: string;
  /** `filled` (default) for the recommended answer, `subtle` for "do nothing". */
  readonly variant?: 'filled' | 'light' | 'subtle';
}

export interface EscolhaDialogOptions<T extends string> {
  readonly title: string;
  readonly message: ReactNode;
  /** Rendered stacked, in this order — the first is the recommended answer. */
  readonly opcoes: ReadonlyArray<EscolhaOpcao<T>>;
}

export interface UseEscolhaDialogResult<T extends string> {
  /** Open the dialog and resolve with the chosen option's `value`. */
  readonly escolher: (opts: EscolhaDialogOptions<T>) => Promise<T>;
  /** Render once in the view that owns the hook. */
  readonly element: ReactNode;
}

/**
 * The same awaitable bridge as `useConfirmDialog`, for a question with more
 * than two answers (the post-cancelamento "what now?" prompt). Closable ONLY
 * through its buttons, like the confirm, so every promise settles with one of
 * the offered values — the caller always has an answer to act on.
 */
export function useEscolhaDialog<T extends string>(): UseEscolhaDialogResult<T> {
  const [opts, setOpts] = useState<EscolhaDialogOptions<T> | null>(null);
  // The pending promise's resolver plus the answer it gets if a newer question
  // replaces it — refs, not state: they never affect rendering.
  const pendenteRef = useRef<{ resolve: (answer: T) => void; seSubstituida: T } | null>(null);

  const escolher = useCallback(
    (next: EscolhaDialogOptions<T>) =>
      new Promise<T>((resolve) => {
        // A dangling previous question (should not happen — prompts are awaited
        // one at a time) resolves with ITS last option, the "do nothing" answer
        // by convention, so no caller hangs forever.
        const anterior = pendenteRef.current;
        if (anterior) anterior.resolve(anterior.seSubstituida);
        const ultima = next.opcoes.at(-1);
        pendenteRef.current = ultima ? { resolve, seSubstituida: ultima.value } : null;
        if (!ultima) throw new RangeError('useEscolhaDialog: a question needs at least one option');
        setOpts(next);
      }),
    [],
  );

  function settle(answer: T) {
    const pendente = pendenteRef.current;
    pendenteRef.current = null;
    setOpts(null);
    pendente?.resolve(answer);
  }

  const element = (
    <Modal
      opened={opts !== null}
      onClose={() => undefined}
      title={opts?.title}
      centered
      withCloseButton={false}
      closeOnClickOutside={false}
      closeOnEscape={false}
    >
      <Stack>
        {typeof opts?.message === 'string' ? <Text>{opts.message}</Text> : opts?.message}
        <Stack gap="xs">
          {opts?.opcoes.map((o) => (
            <Button key={o.value} variant={o.variant ?? 'filled'} onClick={() => settle(o.value)}>
              {o.label}
            </Button>
          ))}
        </Stack>
      </Stack>
    </Modal>
  );

  return { escolher, element };
}
