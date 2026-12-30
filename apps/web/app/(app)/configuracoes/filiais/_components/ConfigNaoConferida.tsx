'use client';

import { RegistroNaoConferidoAlert } from '@/components/feedback/RegistroNaoConferidoAlert';
import type { RegistroNaoConferidoError } from '@/lib/data/lerDocConferido';

/** In place of a settings panel whose document was not found, and not confirmed as missing. */
export function ConfigNaoConferida(props: {
  erro: RegistroNaoConferidoError;
  tentando: boolean;
  onTentarDeNovo: () => void;
}) {
  return (
    <RegistroNaoConferidoAlert
      {...props}
      titulo="Não foi possível conferir esta configuração no servidor"
    >
      Isso não significa que ela não existe: não a configure de novo. Verifique a conexão.
    </RegistroNaoConferidoAlert>
  );
}
