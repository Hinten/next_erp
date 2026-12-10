'use client';

import '@mantine/core/styles.css';
import '@mantine/dates/styles.css';
import '@mantine/notifications/styles.css';
import '@mantine/charts/styles.css';
import '@delfrance/ui/src/theme.css';

import type { ReactNode } from 'react';
import { Notifications } from '@mantine/notifications';
import { AuthProvider } from '@/lib/auth';
import { QueryProvider } from '@/lib/query/QueryProvider';
import { MantineAppProvider } from './MantineAppProvider';

/**
 * Everything the ERP needs around a page: the Mantine stylesheets and theme,
 * notifications, TanStack Query and the Firebase auth context.
 *
 * It is NOT in the root `app/layout.tsx` because the root also serves the
 * public `(legal)` pages, which must never initialize the ERP's authentication
 * service (the Privacy Policy says so, section 7) and must not load Mantine's
 * global CSS, which restyles `body`. So the root stays a thin `<html>`/`<body>`
 * shell and each ERP route group mounts this instead: `(app)/layout.tsx` and
 * `(auth)/layout.tsx`.
 *
 * Cost accepted (#2264): the two groups mount their own copy, so crossing from
 * `(auth)` into `(app)` (login → /inicio) remounts the providers. Auth state
 * survives it — Firebase keeps the session in IndexedDB and `AuthProvider`
 * re-subscribes — but in-memory Query cache does not.
 *
 * ⚠️ Keep these CSS imports FIRST and this module the FIRST import of each
 * layout that uses it: Next orders stylesheets by import order, and component
 * CSS modules must load after `@mantine/core/styles.css` to override it.
 */
export function ErpProviders({ children }: { children: ReactNode }) {
  return (
    <MantineAppProvider>
      <Notifications position="top-right" containerWidth={480} />
      <QueryProvider>
        <AuthProvider>{children}</AuthProvider>
      </QueryProvider>
    </MantineAppProvider>
  );
}
