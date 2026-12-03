import type { Metadata } from 'next';
import { LegalDocument } from '../_components/LegalDocument';
import { readLegalConfig } from '@/lib/legal/config';
import { privacyPolicy } from '@/lib/legal/documents';

export const metadata: Metadata = { title: 'Política de Privacidade' };

/**
 * Prerendered at `next build`: the `LEGAL_*` identity is read from the BUILD
 * environment and frozen into the HTML. Any dynamic API (`cookies()`,
 * `headers()`, `connection()`, …) fails the build instead of silently turning
 * the page per-request — see `../README.md`.
 */
export const dynamic = 'error';

export default function PrivacyPage() {
  return <LegalDocument document={privacyPolicy} config={readLegalConfig(process.env)} />;
}
