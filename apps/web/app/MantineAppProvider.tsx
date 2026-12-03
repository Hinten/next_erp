'use client';

import type { ReactNode } from 'react';
import { MantineProvider, localStorageColorSchemeManager } from '@mantine/core';
import { cssVariablesResolver, theme } from '@delfrance/ui';
import { COLOR_SCHEME_STORAGE_KEY } from '@/lib/theme/colorScheme';

const colorSchemeManager = localStorageColorSchemeManager({ key: COLOR_SCHEME_STORAGE_KEY });

/**
 * The ERP's MantineProvider: theme, CSS-variable resolver and the colour-scheme
 * manager keyed like the root layout's `ColorSchemeScript`. Mounted only through
 * `ErpProviders` (a client component, so `cssVariablesResolver` — a function —
 * never has to cross the RSC boundary), never by the root layout (#2264).
 */
export function MantineAppProvider({ children }: { children: ReactNode }) {
  return (
    <MantineProvider
      theme={theme}
      cssVariablesResolver={cssVariablesResolver}
      defaultColorScheme="auto"
      colorSchemeManager={colorSchemeManager}
    >
      {children}
    </MantineProvider>
  );
}
