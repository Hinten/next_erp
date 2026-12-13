'use client';

import { useEffect, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useTenant } from '@/lib/auth';
import { accessibleReports, REPORTS_INDEX } from '@/lib/reports/access';

export default function RelatoriosLayout({ children }: { children: ReactNode }) {
  const { claims, loading } = useTenant();
  const pathname = usePathname();
  const router = useRouter();
  const reports = accessibleReports(claims?.permissions ?? undefined);
  const allowed =
    pathname === REPORTS_INDEX ? reports.length > 0 : reports.some(({ href }) => href === pathname);

  useEffect(() => {
    if (!loading && pathname && !allowed) router.replace('/inicio');
  }, [allowed, loading, pathname, router]);

  return !loading && allowed ? children : null;
}
