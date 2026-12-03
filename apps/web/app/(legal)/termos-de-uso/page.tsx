import type { Metadata } from 'next';
import { LegalDocument } from '../_components/LegalDocument';
import { readLegalConfig } from '@/lib/legal/config';
import { termsOfUse } from '@/lib/legal/documents';

export const metadata: Metadata = { title: 'Termos de Uso' };

/**
 * Prerendered at `next build`: the `LEGAL_*` identity is read from the BUILD
 * environment and frozen into the HTML. Any dynamic API (`cookies()`,
 * `headers()`, `connection()`, …) fails the build instead of silently turning
 * the page per-request — see `../README.md`.
 */
export const dynamic = 'error';

export default function TermsPage() {
  return <LegalDocument document={termsOfUse} config={readLegalConfig(process.env)} />;
}
