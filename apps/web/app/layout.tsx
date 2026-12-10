import type { ReactNode } from 'react';
import { ColorSchemeScript, mantineHtmlProps } from '@mantine/core';
import { COLOR_SCHEME_STORAGE_KEY } from '@/lib/theme/colorScheme';

export const metadata = {
  title: 'Delfrance',
  description: 'ERP — Delfrance',
};

/**
 * THIN shared root (#2264) — a Server Component only because Next requires
 * `export const metadata` here (root `CLAUDE.md` rule 5).
 *
 * It serves two worlds: the ERP route groups `(auth)` and `(app)`, which mount
 * `ErpProviders` (Mantine CSS + theme, notifications, Query, auth) in their own
 * layouts, and the public static `(legal)` group, which must never initialize
 * the ERP's authentication service. So NOTHING else goes here: no providers, no
 * stylesheet, no client component beyond `ColorSchemeScript`.
 *
 * `ColorSchemeScript` must stay inline in `<head>` here: it sets
 * `data-mantine-color-scheme` before the first paint, which
 * `e2e/login.smoke.spec.ts` asserts with every app script blocked. It only
 * READS the saved scheme from `localStorage`; on the legal pages, with no
 * Mantine CSS, the attribute it sets styles nothing.
 */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR" {...mantineHtmlProps}>
      <head>
        <ColorSchemeScript defaultColorScheme="auto" localStorageKey={COLOR_SCHEME_STORAGE_KEY} />
      </head>
      <body>{children}</body>
    </html>
  );
}
