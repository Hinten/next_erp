'use client';

/**
 * Batch NF-e emission dialog. Opens when the user selects >1 pedidos
 * and triggers "Emitir NF-e" on the `/pedidos` TableView. Fires one
 * POST to `/api/nfe/emitir-lote` and renders the per-pedido outcomes
 * grouped into three buckets (Sucesso / Falhas / Não emitidas),
 * mirroring Flutter's `.old/lib/nfe/widgets.dart:91-141:EmitirNFeDialog`.
 *
 * Single POST, render-on-result — no streaming. SEFAZ-SP HOM resolves
 * batches in ~5-15 s; SSE on Firebase App Hosting would add complexity
 * without reaching a different terminal state.
 *
 * After the response, the rows that came back IN FLIGHT (an async lote's
 * cStat 103) follow their nfev4 docs live (`useResultadosAoVivo`), so the
 * counters move from "Em processamento" as the reconcile authorizes them.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import {
  Anchor,
  Badge,
  Button,
  Group,
  Loader,
  Modal,
  ScrollArea,
  Stack,
  Text,
} from '@mantine/core';
import {
  isNFeEmitError,
  NFeAuthError,
  NFeBadRequestError,
  type NFeBatchEmitResult,
  type NFeEmitError,
  type NFeEmitResult,
} from '@delfrance/integrations-nfe/http-provider';
import { ESTADO_NFE } from '@delfrance/schemas';

import { getFirebaseFirestore } from '@/lib/firebase/client';
import { useNFeClient } from '@/lib/nfe/client';
import { carregadorContextoRejeicao } from '@/lib/nfe/contextoRejeicao';
import {
  orientacaoRejeicaoNFe,
  rejeicaoPrecisaContexto,
  tituloErroEmissao,
} from '@/lib/nfe/errors';
import { isRuntimeNotReadyBeforeSend } from '@/lib/nfe/withNFeRetry';

import {
  aplicarEstadoAoVivo,
  BUCKET_META,
  BUCKET_ORDER,
  chaveAoVivo,
  classifyEmitResult,
} from './emitirLoteBuckets';
import { useResultadosAoVivo } from './useResultadosAoVivo';

export interface EmitirLoteDialogProps {
  readonly opened: boolean;
  readonly pedidoIds: ReadonlyArray<string>;
  readonly onClose: () => void;
}

type DialogState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'done'; readonly result: NFeBatchEmitResult }
  | {
      readonly kind: 'error';
      readonly message: string;
      /** The lote may have reached SEFAZ — see {@link recusadoAntesDoEnvio}. */
      readonly desfechoDesconhecido: boolean;
    };

/**
 * `POST /emitir-lote` provably stopped before any SEFAZ contact: it refused the
 * caller (401/403), the body or its size (400 — only its top-level checks
 * answer 400; a member's failure is that member's report), or answered its own
 * runtime-not-ready 503. Anything else — a 5xx, a network failure, a 503 the
 * platform answered, a malformed 2xx — may come after some chunk already sent
 * its lote (#1654 §3), and `withNFeRetry` no longer re-POSTs it.
 */
function recusadoAntesDoEnvio(e: unknown): boolean {
  return (
    e instanceof NFeAuthError || e instanceof NFeBadRequestError || isRuntimeNotReadyBeforeSend(e)
  );
}

/** Stable empty list — `useResultadosAoVivo` resubscribes on a new identity. */
const SEM_RESULTADOS: NFeBatchEmitResult['results'] = [];

export function EmitirLoteDialog({ opened, pedidoIds, onClose }: EmitirLoteDialogProps) {
  const client = useNFeClient();
  const [state, setState] = useState<DialogState>({ kind: 'idle' });

  // Fire one request when the dialog opens with a non-empty selection.
  // The effect re-runs if `pedidoIds` identity changes (e.g. the user
  // re-opens with a different selection), in which case we cancel
  // the in-flight request via the `cancelled` flag.
  useEffect(() => {
    // Synchronous reset on open/close — the open-a-modal effect pattern
    // (PrintComumDialog cites this one); the advisory set-state-in-effect rule
    // stays 'warn' in eslint.config and is disabled locally so the
    // --max-warnings 0 pre-commit lint passes.
    /* eslint-disable react-hooks/set-state-in-effect */
    if (!opened) {
      setState({ kind: 'idle' });
      return;
    }
    if (!client) {
      setState({ kind: 'error', message: 'Você não está logado.', desfechoDesconhecido: false });
      return;
    }
    if (pedidoIds.length === 0) {
      setState({ kind: 'idle' });
      return;
    }
    let cancelled = false;
    setState({ kind: 'pending' });
    /* eslint-enable react-hooks/set-state-in-effect */
    client.emitirLote(pedidoIds).then(
      (r) => {
        if (!cancelled) setState({ kind: 'done', result: r });
      },
      (e) => {
        if (cancelled) return;
        setState({
          kind: 'error',
          message: e instanceof Error ? e.message : String(e),
          desfechoDesconhecido: !recusadoAntesDoEnvio(e),
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [opened, pedidoIds, client]);

  const total = pedidoIds.length;
  const resposta = state.kind === 'done' ? state.result.results : SEM_RESULTADOS;
  const aoVivo = useResultadosAoVivo(resposta);
  const results = resposta.map((r) =>
    isNFeEmitError(r) ? r : aplicarEstadoAoVivo(r, aoVivo.porChave[chaveAoVivo(r)]),
  );
  // One counter per bucket, in display order — including the blue "Em
  // processamento" bucket for async-pending notes (cStat 103), which used to be
  // wrongly counted as Falhas (#259).
  const counts = BUCKET_ORDER.map((bucket) => ({
    bucket,
    label: BUCKET_META[bucket].label,
    color: BUCKET_META[bucket].color,
    count: results.filter((r) => classifyEmitResult(r) === bucket).length,
  }));
  const closable = state.kind !== 'pending';

  return (
    <Modal
      opened={opened}
      onClose={() => {
        if (closable) onClose();
      }}
      title={total === 1 ? 'Emitindo Nota Fiscal' : `Emitindo ${total} Notas Fiscais`}
      closeOnEscape={closable}
      closeOnClickOutside={closable}
      withCloseButton={closable}
      size="lg"
    >
      <Stack>
        {/* A failed request has no results: "0/N" would read as "none sent". */}
        {state.kind !== 'error' &&
          counts.map(({ bucket, label, color, count }) => (
            <Group justify="space-between" key={bucket}>
              <Text fw={600} c={color}>
                {label}:
              </Text>
              <Text fw={600} c={color}>
                {count}/{total}
              </Text>
            </Group>
          ))}

        {state.kind === 'pending' && (
          <Group justify="center" mt="md">
            <Loader />
          </Group>
        )}

        {state.kind === 'error' &&
          (state.desfechoDesconhecido ? (
            <Stack gap={4}>
              <Text c="red" fw={600} ta="center">
                O resultado do lote é desconhecido — algumas NF-e podem ter sido enviadas à SEFAZ.
                Confira a coluna NF antes de emitir novamente.
              </Text>
              <Text c="dimmed" size="xs" ta="center">
                {state.message}
              </Text>
            </Stack>
          ) : (
            <Text c="red" ta="center">
              {state.message}
            </Text>
          ))}

        {state.kind === 'done' && aoVivo.escutando > 0 && (
          <Group justify="center" gap="xs">
            <Loader size="xs" />
            <Text size="sm" c="dimmed">
              Atualizando automaticamente conforme a SEFAZ responde…
            </Text>
          </Group>
        )}

        {state.kind === 'done' && results.length > 0 && (
          <ScrollArea.Autosize mah={240} mt="md">
            <Stack gap="xs">
              {results.map((r, i) => (
                <ResultRow key={`${r.pedidoId}-${i}`} result={r} />
              ))}
            </Stack>
          </ScrollArea.Autosize>
        )}

        {closable && (
          <Group justify="flex-end" mt="md">
            <Button onClick={onClose}>Fechar</Button>
          </Group>
        )}
      </Stack>
    </Modal>
  );
}

function ResultRow({ result }: { readonly result: NFeEmitResult | NFeEmitError }) {
  const color = BUCKET_META[classifyEmitResult(result)].color;
  if (isNFeEmitError(result)) {
    const title = tituloErroEmissao(result.errorCode);
    if (title) {
      return (
        <Stack gap={2}>
          <Text size="sm" fw={500} c={color}>
            {title}
          </Text>
          <Text size="sm">{result.errorMessage}</Text>
        </Stack>
      );
    }
  }
  return (
    <Stack gap={2}>
      <Group justify="space-between" wrap="nowrap" gap="xs">
        <Text size="sm" fw={500} truncate maw={140}>
          {result.pedidoId}
        </Text>
        <Group
          gap="xs"
          wrap="nowrap"
          style={{ flexGrow: 1, minWidth: 0, justifyContent: 'flex-end' }}
        >
          <Badge size="sm" color={color} variant="light">
            {isNFeEmitError(result) ? result.errorCode : result.cStat}
          </Badge>
          <Text size="xs" c="dimmed" truncate maw={300}>
            {isNFeEmitError(result) ? result.errorMessage : result.xMotivo}
          </Text>
        </Group>
      </Group>
      {!isNFeEmitError(result) &&
        result.estado === ESTADO_NFE.rejeitada &&
        rejeicaoPrecisaContexto(result.cStat) && <OrientacaoRejeicaoLote result={result} />}
    </Stack>
  );
}

/**
 * The cStat 805 guidance under one lote row (#852) — the same loader and pure
 * mapping as the toasts and the NF column. Needed HERE because a lote spanning
 * filiais goes out as single-member sync chunks, so an 805 lands in this modal,
 * and the NF column's HoverCard sits unreachable behind it.
 *
 * Batch results are already Zod-parsed (`nfeBatchEmitResultSchema`) and carry
 * both ids, so nothing is re-validated. Renders NOTHING while loading and on a
 * query error — the raw cStat/xMotivo row above stays either way. (The loader
 * degrades a `FirebaseError` itself; anything it rethrows lands in the query's
 * error state, never out of the dialog.)
 */
function OrientacaoRejeicaoLote({ result }: { readonly result: NFeEmitResult }) {
  const { pedidoId, nfeId, cStat } = result;
  const { data, isError } = useQuery({
    queryKey: ['nfeContextoRejeicao', pedidoId, nfeId],
    queryFn: () => carregadorContextoRejeicao(getFirebaseFirestore())({ pedidoId, nfeId }),
    staleTime: 0,
    // ⚠️ 0: re-emitting a rejeitada nota REUSES its nfeId, so a context cached
    // from one run would describe the previous attempt on the next.
    gcTime: 0,
    retry: false,
  });

  const orientacao = orientacaoRejeicaoNFe(cStat, isError ? null : (data ?? null));
  if (orientacao == null) return null;
  return (
    <Stack gap={2} pl="xs">
      <Text size="xs" c={orientacao.cor}>
        {orientacao.texto}
      </Text>
      {orientacao.link && (
        <Anchor component={Link} href={orientacao.link.href} size="xs">
          {orientacao.link.label}
        </Anchor>
      )}
    </Stack>
  );
}
