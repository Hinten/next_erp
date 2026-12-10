'use client';

import type { ReactNode } from 'react';
import { ErpProviders } from '../ErpProviders';

/**
 * The signed-out ERP surface — `/` (the auth redirect), `/login`, `/recuperar` —
 * gets the same providers as `(app)`. They are mounted per group, not in the
 * root layout, because the root also serves the public `(legal)` pages (#2264).
 * `ErpProviders` stays the first runtime import: it carries the Mantine CSS.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return <ErpProviders>{children}</ErpProviders>;
}
