export const RECOVERY_PATH = '/recuperar-carregamento';

const RETURN_PARAM = 'retorno';
const BASE_URL = 'https://erp.invalid';

export function recoveryHref(returnTo: string, mode?: 'cache' | 'completo'): string {
  const params = new URLSearchParams({ [RETURN_PARAM]: returnTo });
  if (mode) params.set('modo', mode);
  return `${RECOVERY_PATH}?${params}`;
}

export function readRecoveryTarget(requestUrl: string): string {
  const raw = new URL(requestUrl).searchParams.get(RETURN_PARAM);
  if (!raw?.startsWith('/') || raw.startsWith('//')) return '/';

  const target = URL.parse(raw, BASE_URL);
  if (
    !target ||
    target.origin !== BASE_URL ||
    target.pathname.startsWith('//') ||
    target.pathname.replace(/\/+$/, '') === RECOVERY_PATH
  ) {
    return '/';
  }

  return `${target.pathname}${target.search}${target.hash}`;
}
