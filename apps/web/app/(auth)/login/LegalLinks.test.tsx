import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { LegalLinks } from './LegalLinks';

function renderLinks() {
  return render(
    <MantineTestProvider>
      <LegalLinks />
    </MantineTestProvider>,
  );
}

describe('login legal links', () => {
  it('links to both documents on this origin, in a new tab, without a submit control', () => {
    renderLinks();
    expect(screen.getByRole('navigation', { name: 'Governança' })).toBeTruthy();
    for (const [name, href] of [
      ['Termos de Uso', '/termos-de-uso'],
      ['Política de Privacidade', '/politica-privacidade'],
    ] as const) {
      const link = screen.getByRole('link', { name });
      expect(link.getAttribute('href')).toBe(href);
      // A new tab keeps whatever is typed into the login form.
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    }
    expect(screen.queryByRole('button')).toBeNull();
  });
});
