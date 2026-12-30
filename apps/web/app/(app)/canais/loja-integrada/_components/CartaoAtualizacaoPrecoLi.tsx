'use client';

/**
 * One "Atualizar preços na loja" request as a card in `/canais/loja-integrada`'s action rail: what
 * its run is doing now, and how it ended. Every sentence and number is
 * `lib/loja-integrada/andamentoPreco.ts`'s; this file only lays them out.
 *
 * With a receipt (this tab asked for it, or did before a reload) it follows THAT run by its id, and
 * shows the receipt until the first answer, when nothing is recorded yet, or for good on a backend
 * older than the status route. Without one it follows the conta's newest request, and shows nothing
 * when there is none.
 */
import { Alert, Badge, Card, Group, Progress, Stack, Text } from '@mantine/core';
import { SITUACAO_ATUALIZACAO_PRECO_LI } from '@delfrance/schemas';

import { JobCardShell } from '@/components/contaJobs/JobCardShell';
import { RetryAlert } from '@/components/feedback/RetryAlert';
import {
  SELO_ANDAMENTO_PRECO_LI,
  descreverFalhaAndamentoPrecoLi,
  textosAndamentoPrecoLi,
  useAndamentoPrecoLi,
} from '@/lib/loja-integrada/andamentoPreco';
import { ROTULO_ATUALIZAR_PRECOS_LI } from '@/lib/loja-integrada/atualizacaoPreco';
import { formatarInstanteJob } from '@/lib/marketplace/contaJobs/cadencia';
import type { ContaRef } from '@/lib/marketplace/contaJobs/types';
import { queryRetry } from '@/lib/query/queryRetry';
import type { ReciboAtualizacaoPrecoLi } from './useAtualizarPrecosLiAction';

/** Under a receipt whose backend cannot say how the run is going. */
export const NOTA_RESULTADO_ATUALIZACAO_PRECO_LI =
  'O andamento não aparece aqui: este servidor é anterior a esta tela. Para conferir, procure a ' +
  'execução abaixo nos registros do backend.';

function SeloBaixar({ permitirBaixar }: { permitirBaixar: boolean }) {
  return (
    <Badge size="sm" color={permitirBaixar ? 'orange' : 'gray'} variant="light">
      {permitirBaixar ? 'Pode baixar preços' : 'Não baixa preços'}
    </Badge>
  );
}

export function CartaoAtualizacaoPrecoLi({
  conta,
  recibo,
  dispensados,
  onDispensar,
}: {
  conta: ContaRef;
  recibo: ReciboAtualizacaoPrecoLi | null;
  /** The requests hidden this session, by run id. */
  dispensados: ReadonlySet<string>;
  onDispensar: (execucaoId: string) => void;
}) {
  const consulta = useAndamentoPrecoLi(conta.id, recibo?.resposta.execucaoId ?? null);
  const andamento = consulta.data?.atualizacao ?? null;
  const falha = consulta.error == null ? null : descreverFalhaAndamentoPrecoLi(consulta.error);
  const retry = queryRetry(consulta);

  const alerta =
    falha === null || falha.semRota ? null : (
      <RetryAlert
        variant="compact"
        color="yellow"
        message={falha.mensagem}
        onRetry={falha.repetivel ? retry.retry : undefined}
        retrying={retry.retrying}
      />
    );

  if (andamento === null) {
    if (recibo !== null) {
      const { resposta } = recibo;
      return (
        <JobCardShell
          conta={conta}
          flowLabel={ROTULO_ATUALIZAR_PRECOS_LI}
          running={false}
          encerrado
          onDismiss={() => onDispensar(resposta.execucaoId)}
        >
          <Stack gap={6}>
            <Group gap={4}>
              <Badge size="sm" color="blue" variant="light">
                Na fila
              </Badge>
              <SeloBaixar permitirBaixar={resposta.permitirBaixar} />
            </Group>
            {alerta}
            <Text size="xs" c="dimmed">
              Pedida em {formatarInstanteJob(recibo.recebidoEmMs)}
            </Text>
            <Text size="xs">{resposta.mensagem}</Text>
            {falha?.semRota === true && (
              <>
                <Text size="xs" c="dimmed">
                  {NOTA_RESULTADO_ATUALIZACAO_PRECO_LI}
                </Text>
                <Text size="xs" ff="monospace" style={{ wordBreak: 'break-all' }}>
                  {resposta.execucaoId}
                </Text>
              </>
            )}
          </Stack>
        </JobCardShell>
      );
    }
    if (alerta === null) return null;
    // No X: the card belongs to the selection, and leaves with it.
    return (
      <Card withBorder padding="xs">
        <Stack gap={4}>
          <Text size="sm" fw={600} lineClamp={1} title={conta.nome}>
            {conta.nome}
          </Text>
          <Text size="xs" c="dimmed">
            {ROTULO_ATUALIZAR_PRECOS_LI}
          </Text>
          {alerta}
        </Stack>
      </Card>
    );
  }
  if (recibo === null && dispensados.has(andamento.execucaoId)) return null;

  const { situacao } = andamento;
  const selo = SELO_ANDAMENTO_PRECO_LI[situacao];
  const { barra, linhas, aviso } = textosAndamentoPrecoLi(andamento);
  const emCurso =
    situacao === SITUACAO_ATUALIZACAO_PRECO_LI.aguardando ||
    situacao === SITUACAO_ATUALIZACAO_PRECO_LI.lendo ||
    situacao === SITUACAO_ATUALIZACAO_PRECO_LI.enviando;
  return (
    <JobCardShell
      conta={conta}
      flowLabel={ROTULO_ATUALIZAR_PRECOS_LI}
      running={emCurso}
      // Nothing here can be cancelled: the X only hides the card.
      encerrado
      onDismiss={() => onDispensar(andamento.execucaoId)}
    >
      <Stack gap={6}>
        <Group gap={4}>
          <Badge size="sm" color={selo.cor} variant="light">
            {selo.texto}
          </Badge>
          <SeloBaixar permitirBaixar={andamento.permitirBaixar} />
        </Group>
        {alerta}
        <Text size="xs" c="dimmed">
          Pedida em {formatarInstanteJob(andamento.pedidoEmMs)}
          {andamento.atualizadaEmMs !== null &&
            ` · último sinal em ${formatarInstanteJob(andamento.atualizadaEmMs)}`}
        </Text>
        {barra !== null && (
          <>
            <Text size="xs">{barra.rotulo}</Text>
            <Progress
              value={(barra.feitos / barra.total) * 100}
              size="sm"
              color={selo.cor}
              aria-label={barra.rotulo}
            />
          </>
        )}
        {linhas.map((linha) => (
          <Text key={linha} size="xs">
            {linha}
          </Text>
        ))}
        {aviso !== null && (
          <Alert color={aviso.cor} variant="light" p="xs">
            <Text size="xs">{aviso.texto}</Text>
          </Alert>
        )}
        {situacao === SITUACAO_ATUALIZACAO_PRECO_LI.aguardando && recibo !== null && (
          <Text size="xs" c="dimmed">
            {recibo.resposta.mensagem}
          </Text>
        )}
      </Stack>
    </JobCardShell>
  );
}
