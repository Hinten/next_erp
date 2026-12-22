import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import './legal.css';

export const metadata: Metadata = {
  title: { default: 'Governança | Delfrance', template: '%s | Delfrance' },
  description: 'Termos de Uso e Política de Privacidade do Delfrance ERP e CRM.',
};

/**
 * The public Governança pages (#560), folded into web from the retired
 * `apps/legal` (#2264). A GROUP layout, not a root one: `<html lang="pt-BR">`
 * and `<body>` come from the thin `app/layout.tsx`, so this renders a wrapper
 * whose class scopes every rule in `legal.css` — nothing here may style the
 * ERP's pages, and nothing of the ERP's (providers, Mantine, Firebase, auth)
 * may reach these. See `README.md` in this folder.
 */
export default function LegalLayout({ children }: { children: ReactNode }) {
  return (
    <div className="legal-root">
      <a className="skip-link" href="#conteudo">
        Ir para o conteúdo
      </a>
      <header className="site-header">
        <Link
          className="brand"
          href="/governanca"
          prefetch={false}
          aria-label="Delfrance — Governança"
        >
          Delfrance
        </Link>
        <nav aria-label="Governança">
          <Link href="/termos-de-uso" prefetch={false}>
            Termos de Uso
          </Link>
          <Link href="/politica-privacidade" prefetch={false}>
            Privacidade
          </Link>
        </nav>
      </header>
      <main id="conteudo" tabIndex={-1}>
        {children}
      </main>
      <footer className="site-footer">Delfrance ERP e CRM</footer>
    </div>
  );
}
