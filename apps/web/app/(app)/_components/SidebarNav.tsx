'use client';

import { useMemo, useState } from 'react';
import { Center, Group, NavLink, Skeleton, Stack, Text, TextInput, Tooltip } from '@mantine/core';
import Link from 'next/link';
import type { Route } from 'next';
import { usePathname } from 'next/navigation';
import { PERM, hasPerm } from '@delfrance/auth';
import { useTenant } from '@/lib/auth';
import { ERP_MCP_ENABLED } from '@/lib/erp-mcp/enabled';
import { useErpMcp } from '@/lib/erp-mcp/useErpMcp';
import { REPORT_LINKS } from '@/lib/reports/access';
import { ContagemProblemas } from './ContagemProblemas';

interface NavLeaf {
  href: Route;
  label: string;
  perm?: bigint;
  /** Shown only to whoever may use the catalog MCP (`useErpMcp`). */
  mcp?: true;
  /** Shows the number of open listing problems beside the label. */
  contagemProblemas?: true;
}

interface NavGroup {
  label: string;
  perm?: bigint;
  children: readonly NavLeaf[];
  hideInaccessibleChildren?: boolean;
}

type NavEntry = NavLeaf | NavGroup;

const isGroup = (e: NavEntry): e is NavGroup => 'children' in e;

// ─── Edit this array to add, remove, or reorder navigation entries ───────────
// Mirrors the Flutter drawer in lib/menuLateral/homeMenu.dart so the rewrite
// stays at parity. Leaves that don't have a page yet point to placeholders.
const NAV: NavEntry[] = [
  { href: '/inicio', label: 'Início' },
  { href: '/chat', label: 'Atendimento', perm: PERM.chat.read },
  { href: '/clientes', label: 'Clientes', perm: PERM.cliente.read },
  {
    label: 'Movimento',
    perm: PERM.pedido.read,
    children: [
      { href: '/pedidos', label: 'Pedidos', perm: PERM.pedido.read },
      { href: '/pedidos/entradas', label: 'Entradas', perm: PERM.pedido.read },
      { href: '/operacoes', label: 'Operações' },
      {
        href: '/motivos-incidente',
        label: 'Motivos de incidente',
        perm: PERM.pedido.read,
      },
      {
        href: '/bandeiras-cartao',
        label: 'Bandeira cartão',
        perm: PERM.pagamento.read,
      },
      { href: '/nfe/exportar', label: 'Exportar NF-e', perm: PERM.nfe.read },
      { href: '/nfe/comunicacoes', label: 'Comunicações NF-e', perm: PERM.fiscal.read },
    ],
  },
  {
    label: 'Inventário',
    perm: PERM.produto.read,
    children: [
      { href: '/produtos', label: 'Produtos', perm: PERM.produto.read },
      ...(ERP_MCP_ENABLED
        ? [
            {
              href: '/produtos/revisoes',
              label: 'Revisões do catálogo',
              perm: PERM.produto.write,
              mcp: true,
            } as const,
          ]
        : []),
      {
        href: '/produtos/problemas',
        label: 'Problemas de anúncios',
        perm: PERM.produto.read,
        contagemProblemas: true,
      },
      { href: '/variacoes', label: 'Variações', perm: PERM.produto.read },
      { href: '/categorias', label: 'Categorias', perm: PERM.categoria.read },
      { href: '/medidas', label: 'Medidas', perm: PERM.produto.read },
      { href: '/listas-de-precos', label: 'Lista de Precos', perm: PERM.produto.read },
      {
        href: '/produtos/recalcular-precos',
        label: 'Recalcular Preços',
        perm: PERM.produto.write,
      },
      {
        href: '/produtos/alterar-precos',
        label: 'Alterar Preço em Massa',
        perm: PERM.produto.write,
      },
      { href: '/depositos', label: 'Depositos de Estoque', perm: PERM.estoque.read },
      { href: '/etiquetas', label: 'Etiquetas', perm: PERM.produto.read },
      // Balanço reads and writes estoque, not produtos — same bit as
      // /depositos above. It was on `produto.read`, which let a produto-only
      // user open a screen every query inside it would then be denied.
      { href: '/balanco', label: 'Balanço', perm: PERM.estoque.read },
    ],
  },
  {
    label: 'Canais de venda',
    perm: PERM.configuracoes.read,
    children: [
      { href: '/canais/amazon', label: 'Amazon' },
      { href: '/canais/balcao', label: 'Balcão' },
      { href: '/canais/facebook', label: 'Facebook' },
      { href: '/canais/loja-integrada', label: 'Loja Integrada' },
      { href: '/canais/magalu', label: 'Magalu' },
      { href: '/canais/mercado-livre', label: 'Mercado Livre' },
      { href: '/canais/shopee', label: 'Shopee' },
      { href: '/canais/tiktok', label: 'TikTok Shop', perm: PERM.integracao.read },
      { href: '/canais/whatsapp', label: 'WhatsApp' },
      // The WhatsApp chat INBOX moved into the unified `/chat` inbox (PR-C2,
      // supersedes #528's separate `/whatsapp` entry); `/canais/whatsapp` above
      // stays as the account-config screen.
    ],
  },
  {
    label: 'Logística',
    perm: PERM.frete.read,
    children: [
      { href: '/logistica/melhor-envios', label: 'Melhor Envios', perm: PERM.frete.read },
      { href: '/logistica/motoboy', label: 'Motoboy', perm: PERM.frete.read },
      { href: '/logistica/fob', label: 'Por conta do destinatário (FOB)', perm: PERM.frete.read },
      { href: '/logistica/retirada', label: 'Retirada', perm: PERM.frete.read },
    ],
  },
  {
    label: 'Despacho',
    perm: PERM.pedido.write,
    children: [{ href: '/despacho/checkout', label: 'Checkout', perm: PERM.pedido.write }],
  },
  {
    label: 'Meios de Pagamento',
    perm: PERM.pagamento.read,
    children: [
      { href: '/pagamentos/mercado-pago', label: 'Mercado Pago', perm: PERM.pagamento.read },
    ],
  },
  {
    label: 'Relatórios',
    children: REPORT_LINKS,
    hideInaccessibleChildren: true,
  },
  {
    label: 'Configurações',
    perm: PERM.configuracoes.read,
    children: [
      { href: '/configuracoes/filiais', label: 'Filiais' },
      { href: '/configuracoes/cargos', label: 'Cargos' },
      { href: '/configuracoes/usuarios', label: 'Usuários' },
      { href: '/configuracoes/ia', label: 'Inteligência artificial' },
    ],
  },
];
// ─────────────────────────────────────────────────────────────────────────────

const isDev = process.env.NODE_ENV === 'development';

const matches = (haystack: string, needle: string) => haystack.toLocaleLowerCase().includes(needle);

/** Every leaf href in NAV (groups flattened) — the candidates for active matching. */
const ALL_LEAF_HREFS: string[] = NAV.flatMap((entry) =>
  isGroup(entry) ? entry.children.map((c) => c.href) : [entry.href],
);

/**
 * The single active nav href for a pathname: the LONGEST leaf href the pathname
 * matches exactly or as a `${href}/` prefix. Returning only the most-specific
 * match stops a parent route (`/pedidos`) from lighting up alongside a nested
 * sibling whose href is a sub-path of it (`/pedidos/entradas`) — a plain
 * `startsWith` test lights both. Detail routes with no sibling nav entry
 * (`/pedidos/123/editar`) still resolve to their parent (`/pedidos`).
 */
export function activeHrefFor(pathname: string | null): string | null {
  if (!pathname) return null;
  let best: string | null = null;
  for (const href of ALL_LEAF_HREFS) {
    if (pathname === href || pathname.startsWith(`${href}/`)) {
      if (best === null || href.length > best.length) best = href;
    }
  }
  return best;
}

export function SidebarNav() {
  const { claims, loading } = useTenant();
  const { allowed: showMcp } = useErpMcp();
  const pathname = usePathname();
  const activeHref = activeHrefFor(pathname);
  const [search, setSearch] = useState('');

  const permitted = useMemo(() => {
    const grant = claims?.permissions ?? undefined;
    return (perm?: bigint) => !perm || hasPerm(grant, perm);
  }, [claims?.permissions]);

  const filtered = useMemo(() => {
    const available = NAV.flatMap<NavEntry>((entry) => {
      if (!isGroup(entry)) return [entry];
      const visible = entry.children.filter((child) => !child.mcp || showMcp);
      if (!entry.hideInaccessibleChildren) return [{ ...entry, children: visible }];
      const children = visible.filter((child) => permitted(child.perm));
      return children.length > 0 ? [{ ...entry, children }] : [];
    });
    const needle = search.trim().toLocaleLowerCase();
    if (!needle) return available.map((entry) => ({ entry, expand: false }));

    const out: { entry: NavEntry; expand: boolean }[] = [];
    for (const entry of available) {
      if (isGroup(entry)) {
        const titleHit = matches(entry.label, needle);
        const childHits = entry.children.filter((c) => matches(c.label, needle));
        if (titleHit || childHits.length > 0) {
          out.push({
            entry: titleHit ? entry : { ...entry, children: childHits },
            expand: true,
          });
        }
      } else if (matches(entry.label, needle)) {
        out.push({ entry, expand: false });
      }
    }
    return out;
  }, [permitted, search, showMcp]);

  if (loading) {
    return (
      <Stack gap={4}>
        {Array.from({ length: 6 }).map((_, i) => (
          <Skeleton key={i} height={32} />
        ))}
      </Stack>
    );
  }

  return (
    <Stack gap="xs">
      <TextInput
        placeholder="Pesquisar"
        value={search}
        onChange={(e) => setSearch(e.currentTarget.value)}
        onBlur={() => setSearch((draft) => draft.trim())}
        size="sm"
      />
      <Stack gap={2}>
        {filtered.length === 0 && (
          <Center py="md">
            <Text size="sm" c="dimmed">
              Nenhum item encontrado
            </Text>
          </Center>
        )}
        {filtered.map(({ entry, expand }) =>
          isGroup(entry) ? (
            <GroupNode
              key={entry.label}
              group={entry}
              defaultOpened={expand}
              permitted={permitted}
              activeHref={activeHref}
            />
          ) : (
            <LeafNode key={entry.href} leaf={entry} permitted={permitted} activeHref={activeHref} />
          ),
        )}
      </Stack>
    </Stack>
  );
}

function GroupNode({
  group,
  defaultOpened,
  permitted,
  activeHref,
}: {
  group: NavGroup;
  defaultOpened: boolean;
  permitted: (perm?: bigint) => boolean;
  activeHref: string | null;
}) {
  const groupAllowed = permitted(group.perm);
  if (!groupAllowed && !isDev) return null;

  const childActive = group.children.some((c) => c.href === activeHref);
  // On the group too: closed, it would hide the only place the count shows.
  const comContagem = group.children.some((c) => c.contagemProblemas && permitted(c.perm));

  return (
    <NavLink
      label={comContagem ? <RotuloComContagem label={group.label} /> : group.label}
      defaultOpened={defaultOpened || childActive}
      style={groupAllowed ? undefined : { opacity: 0.5 }}
      childrenOffset={28}
    >
      {group.children.map((leaf) => (
        <LeafNode key={leaf.href} leaf={leaf} permitted={permitted} activeHref={activeHref} />
      ))}
    </NavLink>
  );
}

function LeafNode({
  leaf,
  permitted,
  activeHref,
}: {
  leaf: NavLeaf;
  permitted: (perm?: bigint) => boolean;
  activeHref: string | null;
}) {
  const allowed = permitted(leaf.perm);
  const active = leaf.href === activeHref;

  if (!allowed) {
    if (!isDev) return null;
    return (
      <Tooltip label="Sem permissão" position="right" withArrow>
        <NavLink
          label={leaf.label}
          active={active ?? false}
          style={{ opacity: 0.4, cursor: 'default' }}
          onClick={(e) => e.preventDefault()}
        />
      </Tooltip>
    );
  }

  return (
    <NavLink
      component={Link}
      href={leaf.href}
      label={leaf.contagemProblemas ? <RotuloComContagem label={leaf.label} /> : leaf.label}
      active={active ?? false}
    />
  );
}

function RotuloComContagem({ label }: { label: string }) {
  return (
    <Group component="span" justify="space-between" gap="xs" wrap="nowrap">
      <span>{label}</span>
      <ContagemProblemas />
    </Group>
  );
}
