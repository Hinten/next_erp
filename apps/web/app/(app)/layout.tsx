'use client';

import type { ReactNode } from 'react';
import { ErpProviders } from '../ErpProviders';
import Link from 'next/link';
import { AppShell, Burger, Center, Group, Loader, ScrollArea, Title } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { useRequireAuth } from '@/lib/auth';
import { SavedDeletionProvider } from '@/lib/auth/SavedDeletionProvider';
import { SidebarNav } from './_components/SidebarNav';
import { ClearCacheButton } from './_components/ClearCacheButton';
import { RecordRecoveryProvider } from './_components/RecordRecoveryProvider';
import { DebugBadge } from './_components/DebugBadge';
import { TenantBadge } from './_components/TenantBadge';
import { ColorSchemeToggle } from './_components/ColorSchemeToggle';
import { AlertaFilaIa } from './_components/AlertaFilaIa';
import { AvisosBell } from './_components/AvisosBell';
import { UserMenu } from './_components/UserMenu';

/**
 * Mounts the ERP providers for every authenticated screen (#2264: they left the
 * root layout so the public `(legal)` pages never load them). `ErpProviders`
 * stays the first runtime import — it carries the Mantine CSS — and the shell
 * is a separate component because `useRequireAuth()` must run INSIDE it.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <ErpProviders>
      <AuthenticatedShell>{children}</AuthenticatedShell>
    </ErpProviders>
  );
}

function AuthenticatedShell({ children }: { children: ReactNode }) {
  const { user, loading } = useRequireAuth();
  const [opened, { toggle }] = useDisclosure(false);

  if (loading || !user) {
    return (
      <Center h="100vh">
        <Loader />
      </Center>
    );
  }

  return (
    <AppShell
      header={{ height: 56 }}
      navbar={{ width: 240, breakpoint: 'sm', collapsed: { mobile: !opened, desktop: !opened } }}
      padding="md"
    >
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between">
          <Group>
            <Burger opened={opened} onClick={toggle} size="sm" aria-label="Alternar menu" />
            <Link href="/inicio" style={{ color: 'inherit', textDecoration: 'none' }}>
              <Title order={4}>Delfrance</Title>
            </Link>
            <DebugBadge />
            <TenantBadge />
          </Group>
          <Group gap="xs">
            <ColorSchemeToggle />
            <AvisosBell />
            <UserMenu />
          </Group>
        </Group>
      </AppShell.Header>
      <AppShell.Navbar p="xs">
        <AppShell.Section grow component={ScrollArea}>
          <SidebarNav />
        </AppShell.Section>
        <AppShell.Section
          pt="xs"
          style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}
        >
          <ClearCacheButton />
        </AppShell.Section>
      </AppShell.Navbar>
      <AppShell.Main>
        <AlertaFilaIa key={`fila-ia-${user.uid}`} />
        <SavedDeletionProvider key={user.uid}>
          <RecordRecoveryProvider>{children}</RecordRecoveryProvider>
        </SavedDeletionProvider>
      </AppShell.Main>
    </AppShell>
  );
}
