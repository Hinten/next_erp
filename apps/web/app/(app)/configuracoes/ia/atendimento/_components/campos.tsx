'use client';

import { useState } from 'react';
import { NumberInput } from '@mantine/core';
import {
  motivoTransferenciaIaSchema,
  type ConfigAtendimentoIaEditavel,
  type MotivoTransferenciaIa,
} from '@delfrance/schemas';
import { DecimalInput } from '@delfrance/ui';
import { WhatsappClientHttpError, WhatsappClientNetworkError } from '@/lib/whatsapp/client';

/** The backend said no, or did not answer. Its message is for the person on the page. */
export const ehErroDoWhatsapp = (
  err: unknown,
): err is WhatsappClientHttpError | WhatsappClientNetworkError =>
  err instanceof WhatsappClientHttpError || err instanceof WhatsappClientNetworkError;

export const rotuloDoMotivo = (m: MotivoTransferenciaIa) =>
  (motivoTransferenciaIaSchema.meta()?.labels as Record<string, string> | undefined)?.[m] ?? m;

export const emDolar = (usd: number | null) =>
  usd === null
    ? 'custo desconhecido para este modelo'
    : usd.toLocaleString('pt-BR', {
        style: 'currency',
        currency: 'USD',
        minimumFractionDigits: 4,
      });

/** What each tab receives. `mudar` replaces whole fields of the form. */
export interface AbaProps {
  form: ConfigAtendimentoIaEditavel;
  mudar: (patch: Partial<ConfigAtendimentoIaEditavel>) => void;
  podeEditar: boolean;
}

interface CampoNumeroProps {
  label: string;
  description?: string;
  suffix?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled: boolean;
  onChange: (valor: number) => void;
}

/**
 * Every number here is required, so an emptied field keeps its last value and shows it
 * again on leaving. Without this the field stays blank while the form holds a number.
 */
function useVazio(value: number, onChange: (valor: number) => void) {
  const [vazio, setVazio] = useState(false);
  return {
    vazio,
    onBlur: () => setVazio(false),
    aoMudar: (v: unknown) => {
      setVazio(v === '' || v === null);
      if (typeof v === 'number' && v !== value) onChange(v);
    },
  };
}

export function CampoInteiro({ value, onChange, ...props }: CampoNumeroProps) {
  const { vazio, onBlur, aoMudar } = useVazio(value, onChange);
  return (
    <NumberInput
      {...props}
      allowDecimal={false}
      allowNegative={false}
      allowLeadingZeros={false}
      value={vazio ? '' : value}
      onChange={aoMudar}
      onBlur={onBlur}
    />
  );
}

export function CampoDecimal({
  value,
  onChange,
  ...props
}: CampoNumeroProps & { decimalScale: number }) {
  const { vazio, onBlur, aoMudar } = useVazio(value, onChange);
  return (
    <DecimalInput {...props} value={vazio ? null : value} onChange={aoMudar} onBlur={onBlur} />
  );
}
