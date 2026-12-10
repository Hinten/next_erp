'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from './useAuth';

export function useRequireAuth(redirectTo = '/login') {
  const { user, loading } = useAuth();
  const router = useRouter();
  const wasAuthenticated = useRef(false);

  useEffect(() => {
    if (loading) return;
    if (user) {
      wasAuthenticated.current = true;
      return;
    }
    if (wasAuthenticated.current || redirectTo !== '/login') {
      router.replace(redirectTo);
      return;
    }

    const { pathname, search, hash } = window.location;
    const params = new URLSearchParams({ next: `${pathname}${search}${hash}` });
    router.replace(`/login?${params}`);
  }, [loading, user, router, redirectTo]);

  return { user, loading };
}
