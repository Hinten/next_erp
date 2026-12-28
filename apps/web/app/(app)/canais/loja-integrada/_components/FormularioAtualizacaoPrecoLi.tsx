'use client';

/**
 * The confirm step of "Atualizar preços na loja", shared by its two surfaces —
 * the conta page (`AtualizarPrecosLi.tsx`) and the `/canais/loja-integrada` rail
 * (`AtualizarPrecosLiDialog.tsx`): what the request does, the lowering opt-in,
 * why it cannot be confirmed, the last failure, and the two buttons. Pure: every
 * decision (the re-arm, one request per confirm, no close in flight) is the
 * caller's state.
 */
import type { ReactNode } from 'react';
import { Alert, Button, Checkbox, Group, Stack, Text } from '@mantine/core';

import {
  AVISO_PEDIDO_PODE_BAIXAR_LI,
  DESCRICAO_PERMITIR_BAIXAR_LI,
  PARAGRAFOS_ATUALIZACAO_PRECO_LI,
  ROTULO_PERMITIR_BAIXAR_LI,
} from '@/lib/loja-integrada/atualizacaoPreco';
import type { MotivoBackendLiIndisponivel } from '@/lib/loja-integrada/client';
import { mensagemBackendIndisponivel } from '@/lib/loja-integrada/erros';

/** The confirm button's label, on both surfaces. */
export const ROTULO_CONFIRMAR_ATUALIZACAO_PRECO_LI = 'Atualizar preços';

export interface FormularioAtualizacaoPrecoLiProps {
  /** Shown above the paragraphs (the rail names the conta here). */
  readonly cabecalho?: ReactNode;
  readonly permitirBaixar: boolean;
  readonly enviando: boolean;
  /** The last failure of THIS opening, or `null`. */
  readonly falha: string | null;
  /** Why this build cannot reach the backend, or `null`. */
  readonly indisponivel: MotivoBackendLiIndisponivel | null;
  /** A client exists: the request can be sent. */
  readonly podeConfirmar: boolean;
  readonly onPermitirBaixar: (marcado: boolean) => void;
  readonly onVoltar: () => void;
  readonly onConfirmar: () => void;
}

export function FormularioAtualizacaoPrecoLi({
  cabecalho,
  permitirBaixar,
  enviando,
  falha,
  indisponivel,
  podeConfirmar,
  onPermitirBaixar,
  onVoltar,
  onConfirmar,
}: FormularioAtualizacaoPrecoLiProps) {
  return (
    <Stack>
      {cabecalho}
      {PARAGRAFOS_ATUALIZACAO_PRECO_LI.map((paragrafo) => (
        <Text key={paragrafo} size="sm">
          {paragrafo}
        </Text>
      ))}
      <Checkbox
        label={ROTULO_PERMITIR_BAIXAR_LI}
        description={DESCRICAO_PERMITIR_BAIXAR_LI}
        checked={permitirBaixar}
        disabled={enviando}
        onChange={(e) => onPermitirBaixar(e.currentTarget.checked)}
      />
      {permitirBaixar && (
        <Alert color="orange" variant="light">
          {AVISO_PEDIDO_PODE_BAIXAR_LI}
        </Alert>
      )}
      {indisponivel !== null && (
        <Alert color="yellow" variant="light">
          {mensagemBackendIndisponivel(indisponivel)}
        </Alert>
      )}
      {falha !== null && (
        <Alert color="red" variant="light" role="alert">
          {falha}
        </Alert>
      )}
      <Group justify="flex-end">
        <Button variant="default" onClick={onVoltar} disabled={enviando}>
          Voltar
        </Button>
        <Button onClick={onConfirmar} loading={enviando} disabled={!podeConfirmar}>
          {ROTULO_CONFIRMAR_ATUALIZACAO_PRECO_LI}
        </Button>
      </Group>
    </Stack>
  );
}
