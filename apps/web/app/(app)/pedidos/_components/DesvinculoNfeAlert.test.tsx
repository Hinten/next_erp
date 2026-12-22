import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ESTADO_NFE, type NfeDesvinculada } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';

import { DesvinculoNfeAlert, type DesvinculoNfeAlertPedido } from './DesvinculoNfeAlert';

function montar(pedido: Partial<DesvinculoNfeAlertPedido> | undefined) {
  render(
    <MantineTestProvider>
      <DesvinculoNfeAlert
        pedido={
          pedido && {
            ehSaida: true,
            nfeDesvinculadaDe: null,
            nfesDesvinculadas: null,
            ...pedido,
          }
        }
      />
    </MantineTestProvider>,
  );
}

function movida(over: Partial<NfeDesvinculada> = {}): NfeDesvinculada {
  return {
    pedidoOuterRef: 'pedidos/desvinc-CHAVE-1',
    nfeId: 's1',
    chave: 'CHAVE-1',
    numeracao: 1234,
    serie: 1,
    estadoNfe: ESTADO_NFE.cancelada,
    em: Date.UTC(2026, 11, 16, 15, 0) * 1000,
    usuarioOuterRef: null,
    ...over,
  };
}

describe('DesvinculoNfeAlert', () => {
  it('on the COPY: explains it and links back to the origin pedido', () => {
    montar({ nfeDesvinculadaDe: 'pedidos/PED-0' });
    expect(screen.getByText('Pedido cópia de NF-e desvinculada')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Abrir pedido de origem' }).getAttribute('href')).toBe(
      '/pedidos/PED-0/editar',
    );
  });

  it('an entrada copy links to the entradas editor', () => {
    montar({ ehSaida: false, nfeDesvinculadaDe: 'pedidos/PED-0' });
    expect(screen.getByRole('link', { name: 'Abrir pedido de origem' }).getAttribute('href')).toBe(
      '/pedidos/entradas/PED-0/editar',
    );
  });

  it('on the ORIGINAL: lists each moved note with its copy', () => {
    montar({
      nfesDesvinculadas: [
        movida(),
        movida({
          chave: 'CHAVE-2',
          numeracao: 1300,
          estadoNfe: ESTADO_NFE.aprovada,
          pedidoOuterRef: 'pedidos/desvinc-CHAVE-2',
        }),
      ],
    });
    expect(screen.getByText('NF-es desvinculadas')).toBeTruthy();
    expect(screen.getByText(/NF-e nº 1234/).textContent).toMatch(/Cancelada/);
    expect(screen.getByText(/NF-e nº 1300/).textContent).toMatch(/Aprovada/);
    expect(
      screen
        .getAllByRole('link', { name: 'abrir pedido cópia' })
        .map((a) => a.getAttribute('href')),
    ).toEqual(['/pedidos/desvinc-CHAVE-1/editar', '/pedidos/desvinc-CHAVE-2/editar']);
  });

  it('one moved note reads singular', () => {
    montar({ nfesDesvinculadas: [movida()] });
    expect(screen.getByText('NF-e desvinculada')).toBeTruthy();
  });

  it.each<[string, Partial<DesvinculoNfeAlertPedido> | undefined]>([
    ['no pedido', undefined],
    ['neither field set', {}],
    ['an empty list', { nfesDesvinculadas: [] }],
  ])('renders nothing for %s', (_rotulo, pedido) => {
    montar(pedido);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/desvinculada/i)).toBeNull();
  });
});
