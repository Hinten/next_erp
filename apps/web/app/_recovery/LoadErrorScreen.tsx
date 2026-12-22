'use client';

import { recoveryStyles } from './recovery-styles';
import { RECOVERY_PATH, recoveryHref } from './recovery-url';

export function LoadErrorScreen() {
  return (
    <main className="erp-recovery">
      <style>{recoveryStyles}</style>
      <div className="erp-recovery__content">
        <h1>Não foi possível carregar a página</h1>
        <p>Recarregue a página. Se o erro continuar, tente limpar o cache e os dados locais.</p>
        <div className="erp-recovery__actions">
          <button
            className="erp-recovery__primary"
            type="button"
            onClick={() => window.location.reload()}
          >
            Recarregar
          </button>
          <button
            className="erp-recovery__back"
            type="button"
            onClick={() => window.history.back()}
          >
            Voltar
          </button>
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
        </div>
      </div>
    </main>
  );
}
