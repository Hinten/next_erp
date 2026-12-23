'use client';

import type { ReactNode } from 'react';
import { useFormContext, useFormState } from 'react-hook-form';

/**
 * `isDirty` of the SURROUNDING produto form, for a channel tab's editor, or
 * `false` when the editor is rendered outside one (component tests).
 *
 * Two components because hooks cannot be called conditionally and
 * `useFormState` needs a control: `useFormContext` is TYPED non-null but
 * actually returns `null` outside a provider (its context default).
 * Subscribing through `useFormState` — not reading `form.formState` — is what
 * makes this re-render when the produto form turns dirty or clean; the proxy
 * only tracks reads in the component that created it. Inside the page the
 * provider is always there, so the tree under it never changes shape (an
 * editor's state is never remounted).
 */
export function OuterFormDirty({ children }: { children: (dirty: boolean) => ReactNode }) {
  const form = useFormContext();
  const control = form?.control;
  if (!control) return <>{children(false)}</>;
  return <SubscribedDirty control={control}>{children}</SubscribedDirty>;
}

function SubscribedDirty({
  control,
  children,
}: {
  control: NonNullable<ReturnType<typeof useFormContext>>['control'];
  children: (dirty: boolean) => ReactNode;
}) {
  const { isDirty } = useFormState({ control });
  return <>{children(isDirty)}</>;
}
