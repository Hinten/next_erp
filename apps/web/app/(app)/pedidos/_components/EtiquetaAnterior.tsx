'use client';

/**
 * The old label's half of the buy window: what Melhor Envio says about the label
 * the pedido already holds, and so what this window may do about it.
 *
 * ⚠️ Display and confirmation only. The server re-reads the label before it
 * replaces anything (`comprar`), so nothing here is a guard; it exists so the
 * operator decides from the real situation instead of the pedido's stored one.
 */
import { Alert, Button, Checkbox, Group, Loader, Text } from '@mantine/core';
import {
  SITUACOES_RETOMAVEIS,
  SITUACOES_SUBSTITUIVEIS,
  type FreightSituacaoEtiquetaResult,
  type SituacaoEtiqueta,
} from '@delfrance/integrations-freight-br/http-client';

export type DecisaoEtiquetaAnterior =
  /** The pedido holds no label: an ordinary first buy. */
  | { readonly tipo: 'livre' }
  /** Dead at Melhor Envio: a new label may be bought once the operator confirms. */
  | { readonly tipo: 'substituir'; readonly printLabelId: string; readonly expirada: boolean }
  /** Unfinished: buying continues THIS label. */
  | { readonly tipo: 'retomar'; readonly printLabelId: string; readonly paga: boolean }
  | { readonly tipo: 'bloquear'; readonly mensagem: string };

const MENSAGEM_BLOQUEIO: Partial<Record<SituacaoEtiqueta, string>> = {
  ativa:
    'A etiqueta atual continua válida no Melhor Envio. Para comprar outra, cancele-a primeiro no Melhor Envio.',
  postada: 'O Melhor Envio informa que a etiqueta atual já foi postada.',
  suspensa:
    'A etiqueta atual está suspensa no Melhor Envio. Para comprar outra, cancele-a primeiro no Melhor Envio.',
};
const MENSAGEM_INDEFINIDA =
  'O Melhor Envio não informou a situação da etiqueta atual. Confira no painel do Melhor Envio antes de comprar outra.';

/** Pure. Anything not known to be safe blocks. */
export function decidirEtiquetaAnterior(
  leitura: FreightSituacaoEtiquetaResult,
): DecisaoEtiquetaAnterior {
  const { printLabelId, situacao, impedimento } = leitura;
  if (impedimento !== null) return { tipo: 'bloquear', mensagem: impedimento };
  if (printLabelId === null) return { tipo: 'livre' };
  if (situacao !== null && SITUACOES_SUBSTITUIVEIS.has(situacao)) {
    return { tipo: 'substituir', printLabelId, expirada: situacao === 'expirada' };
  }
  if (situacao !== null && SITUACOES_RETOMAVEIS.has(situacao)) {
    return { tipo: 'retomar', printLabelId, paga: situacao === 'nao-gerada' };
  }
  return {
    tipo: 'bloquear',
    mensagem: (situacao !== null ? MENSAGEM_BLOQUEIO[situacao] : undefined) ?? MENSAGEM_INDEFINIDA,
  };
}

export function EtiquetaAnteriorAviso({
  consultando,
  erro,
  decisao,
  tracking,
  confirmada,
  onConfirmar,
  onTentarDeNovo,
  disabled,
}: {
  consultando: boolean;
  /** Why the label could not be read; `null` when it could. */
  erro: string | null;
  decisao: DecisaoEtiquetaAnterior | null;
  tracking: string | null;
  confirmada: boolean;
  onConfirmar: (sim: boolean) => void;
  onTentarDeNovo: () => void;
  disabled: boolean;
}) {
  if (consultando) {
    return (
      <Group gap="xs">
        <Loader size="xs" />
        <Text size="sm">Consultando a etiqueta atual no Melhor Envio…</Text>
      </Group>
    );
  }
  if (erro !== null) {
    return (
      <Alert color="red" variant="light" title="Não foi possível conferir a etiqueta atual">
        {erro} Sem essa confirmação, nenhuma etiqueta nova é comprada.
        <Group justify="flex-end" mt="sm">
          <Button size="xs" variant="light" onClick={onTentarDeNovo}>
            Consultar de novo
          </Button>
        </Group>
      </Alert>
    );
  }
  if (decisao === null || decisao.tipo === 'livre') return null;
  if (decisao.tipo === 'bloquear') {
    return (
      <Alert color="yellow" variant="light" title="Não é possível comprar outra etiqueta">
        {decisao.mensagem}
      </Alert>
    );
  }
  if (decisao.tipo === 'retomar') {
    return (
      <Alert color="blue" variant="light" title="Compra não concluída">
        {decisao.paga
          ? 'A etiqueta deste pedido já foi paga, mas ainda não foi gerada. Continuar gera a mesma etiqueta, sem pagar de novo.'
          : 'A etiqueta deste pedido foi criada, mas não foi paga. Continuar paga essa mesma etiqueta, com o serviço e a agência escolhidos quando ela foi criada.'}
      </Alert>
    );
  }
  return (
    <Alert
      color="orange"
      variant="light"
      title={decisao.expirada ? 'Etiqueta atual expirada' : 'Etiqueta atual cancelada'}
    >
      {/* The tracking code is what is printed on the old label, so it is what the
          operator can match by eye; the id is the fallback. */}
      {`A etiqueta ${tracking ?? decisao.printLabelId} está ${
        decisao.expirada ? 'expirada' : 'cancelada'
      } no Melhor Envio. A nova etiqueta será cobrada e substitui esta no pedido. Descarte a etiqueta antiga impressa.`}
      <Checkbox
        mt="sm"
        label="Confirmo a compra de uma nova etiqueta"
        checked={confirmada}
        onChange={(e) => onConfirmar(e.currentTarget.checked)}
        disabled={disabled}
      />
    </Alert>
  );
}
