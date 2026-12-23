import {
  PERM,
  PERMISSOES_RELATORIO_MAIS_VENDIDOS,
  PERMISSOES_RELATORIOS_VENDAS,
  hasPerm,
} from '@delfrance/auth';
import type { Route } from 'next';

export const REPORTS_INDEX = '/relatorios';
export const SALES_OVERVIEW_PERMISSION = PERMISSOES_RELATORIOS_VENDAS;
export const TOP_PRODUCTS_PERMISSION = PERMISSOES_RELATORIO_MAIS_VENDIDOS;

export const REPORT_LINKS = [
  {
    href: '/relatorios/checkouts',
    label: 'Checkouts',
    perm: PERM.relatoriosCheckouts.read | PERM.pedido.read,
  },
  {
    href: '/relatorios/localizacao-produtos',
    label: 'Localização de produtos',
    perm: PERM.relatoriosLocalizacao.read | PERM.estoque.read | PERM.produto.read,
  },
  {
    href: '/relatorios/produtos',
    label: 'Vendas por produto',
    perm: SALES_OVERVIEW_PERMISSION,
  },
  {
    href: '/relatorios/vendas',
    label: 'Vendas por período',
    perm: SALES_OVERVIEW_PERMISSION,
  },
  {
    href: '/relatorios/mais-vendidos',
    label: 'Produtos Mais Vendidos',
    perm: TOP_PRODUCTS_PERMISSION,
  },
  {
    href: '/relatorios/vendas-estampas',
    label: 'Vendas por estampa',
    perm: SALES_OVERVIEW_PERMISSION | PERM.produto.read,
  },
] as const satisfies readonly { href: Route; label: string; perm: bigint }[];

export function accessibleReports(permissions: string | undefined) {
  return REPORT_LINKS.filter(({ perm }) => hasPerm(permissions, perm));
}
