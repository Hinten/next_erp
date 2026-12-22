import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { conversaSchema, ORIGEM_CONVERSA } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { ConversaSidePanel } from './ConversaSidePanel';

vi.mock('../_hooks/useAutorNome', () => ({ useAutorNome: () => 'Atendente' }));
const { clienteLink } = vi.hoisted(() => ({
  clienteLink: {
    current: { status: 'found', clienteId: 'c1', nome: 'Cliente' } as
      | { status: 'found'; clienteId: string; nome: string }
      | { status: 'not-found' },
  },
}));
vi.mock('../_hooks/useClienteLink', () => ({
  useClienteLink: () => clienteLink.current,
}));
const { access } = vi.hoisted(() => ({ access: { trocar: true } }));
vi.mock('@/lib/auth', () => ({
  usePermission: () => ({ allowed: access.trocar, loading: false }),
}));
vi.mock('./TrocarClienteModal', () => ({
  TrocarClienteModal: (props: {
    opened: boolean;
    conversaId: string;
    clienteAtualId: string;
    clienteAtualNome: string;
  }) =>
    props.opened ? (
      <p>{`Trocando ${props.clienteAtualNome} (${props.clienteAtualId}) em ${props.conversaId}`}</p>
    ) : null,
}));
afterEach(() => {
  cleanup();
  clienteLink.current = { status: 'found', clienteId: 'c1', nome: 'Cliente' };
  access.trocar = true;
});
const base = conversaSchema.parse({
  origem: ORIGEM_CONVERSA.whatsapp,
  externalLink: 'https://wa.me/5511999998888',
});
const destination = {
  tipo: 'telefone',
  valor: '5511999998888',
  identidadeId: 'i1',
  revision: 1,
  ultimaMensagemEm: 1,
} as const;
function panel(conversa: ReturnType<typeof conversaSchema.parse>) {
  return (
    <MantineTestProvider>
      <ConversaSidePanel conversa={conversa} />
    </MantineTestProvider>
  );
}

describe('WhatsApp external profile follows the resolved destination', () => {
  it('changes the link when the destination changes even if externalLink is stale', () => {
    const { rerender } = render(panel({ ...base, whatsappDestino: destination }));
    expect(screen.getByText('WhatsApp: +55 (11) 99999-8888')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Abrir perfil externo' }).getAttribute('href')).toBe(
      'https://wa.me/5511999998888',
    );
    rerender(
      panel({
        ...base,
        whatsappDestino: { ...destination, valor: '14155552671', identidadeId: 'i2', revision: 2 },
      }),
    );
    expect(screen.getByRole('link', { name: 'Abrir perfil externo' }).getAttribute('href')).toBe(
      'https://wa.me/14155552671',
    );
    expect(screen.getByText('WhatsApp: +14155552671')).toBeTruthy();
  });
  it('removes the phone link after a BSUID-only identity takes over', () => {
    const { rerender } = render(panel({ ...base, whatsappDestino: destination }));
    rerender(
      panel({
        ...base,
        whatsappDestino: {
          ...destination,
          tipo: 'bsuid',
          valor: 'business-scope-id',
          identidadeId: 'i2',
          revision: 2,
        },
      }),
    );
    expect(screen.queryByRole('link', { name: 'Abrir perfil externo' })).toBeNull();
    expect(screen.getByText('WhatsApp com telefone não informado')).toBeTruthy();
  });
  it('does not fall back to a stale legacy link when the destination is absent', () => {
    render(panel(base));
    expect(screen.queryByRole('link', { name: 'Abrir perfil externo' })).toBeNull();
  });
  it('preserves valid external profile links on other channels', () => {
    render(
      panel({
        ...base,
        origem: ORIGEM_CONVERSA.site,
        externalLink: 'https://example.com/customer',
      }),
    );
    expect(screen.getByRole('link', { name: 'Abrir perfil externo' }).getAttribute('href')).toBe(
      'https://example.com/customer',
    );
  });
});

describe('"Criar cliente" prefills the CANONICAL usuario ref (#1173)', () => {
  function prefill(usarioOuterRef: string | null): string | null {
    clienteLink.current = { status: 'not-found' };
    render(
      panel({
        ...base,
        origem: ORIGEM_CONVERSA.site,
        nome: 'Ana',
        usarioOuterRef,
      }),
    );
    const href = screen.getByRole('link', { name: 'Criar cliente' }).getAttribute('href') ?? '';
    return new URLSearchParams(href.split('?')[1]).get('userCliente');
  }

  it.each(['documents/user/U1', 'user/U1', 'documents/usuarios/U1', 'usuarios/U1'])(
    'EQUAL: %s prefills `documents/usuarios/U1`, the spelling every lookup finds',
    (ref) => {
      expect(prefill(ref)).toBe('documents/usuarios/U1');
    },
  );

  it('⚠️ NEAR-MISS: the uid is copied verbatim — another case stays another uid', () => {
    expect(prefill('documents/user/u1')).toBe('documents/usuarios/u1');
  });

  it.each(['documents/clientes/U1', 'documents/clientes/c1/user/U1'])(
    '⚠️ NEAR-MISS: %s names no usuario — nothing is prefilled',
    (ref) => {
      expect(prefill(ref)).toBeNull();
    },
  );
});

describe('Trocar cliente in the side panel', () => {
  const whatsapp = { ...base, whatsappDestino: destination };
  const withId = (conversa: ReturnType<typeof conversaSchema.parse>, conversaId?: string) => (
    <MantineTestProvider>
      <ConversaSidePanel conversa={conversa} conversaId={conversaId} />
    </MantineTestProvider>
  );

  it('opens the switch for the linked cliente of a WhatsApp conversation', () => {
    render(withId(whatsapp, 'conversa-1'));
    fireEvent.click(screen.getByRole('button', { name: 'Trocar cliente' }));
    expect(screen.getByText('Trocando Cliente (c1) em conversa-1')).toBeTruthy();
  });

  it.each([
    ['without the permission', whatsapp, 'conversa-1', false],
    ['without the conversation id', whatsapp, undefined, true],
    ['for another channel', { ...whatsapp, origem: ORIGEM_CONVERSA.site }, 'conversa-1', true],
  ] as const)('is not offered %s', (_label, conversa, conversaId, allowed) => {
    access.trocar = allowed;
    render(withId(conversa, conversaId));
    expect(screen.getByText('Abrir cliente')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Trocar cliente' })).toBeNull();
  });
});
