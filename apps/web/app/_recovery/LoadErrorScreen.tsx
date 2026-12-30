'use client';

import { RecoveryLink } from './RecoveryLink';
import { recoveryStyles } from './recovery-styles';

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
          <RecoveryLink />
        </div>
      </div>
    </main>
  );
}
