'use client';

import { useAuth, useTenant } from '@/lib/auth';
import { getFirebaseApp, isUsingFirebaseEmulator } from '@/lib/firebase/client';
import type { ReportCacheScope } from './reportCache';

/** The report and the catalog must address the exact same persisted snapshot. */
export function useTopProductsScope(): ReportCacheScope | null {
  const { user, loading } = useAuth();
  const { claims, loading: claimsLoading } = useTenant();
  if (loading || claimsLoading || !user) return null;
  return {
    version: 'best-selling-products:2',
    project: getFirebaseApp().options.projectId ?? '',
    database: process.env.NEXT_PUBLIC_FIREBASE_DATABASE_ID ?? 'default',
    transport: isUsingFirebaseEmulator()
      ? 'emulator:' + (process.env.NEXT_PUBLIC_FIREBASE_EMULATOR_HOST ?? '127.0.0.1') + ':8080'
      : 'remote',
    userId: user.uid,
    permissions: claims?.permissions ?? '',
  };
}
