'use client';

import { RECOVERY_PATH, recoveryHref } from './recovery-url';

/** Link to the recovery page that comes back to the current page afterwards. */
export function RecoveryLink() {
  return (
    <a
      href={RECOVERY_PATH}
      ref={(link) => {
        if (link) {
          const { pathname, search, hash } = window.location;
          link.href = recoveryHref(`${pathname}${search}${hash}`);
        }
      }}
    >
      Limpar o cache e recarregar
    </a>
  );
}
