'use client';

/**
 * Buy-etiqueta confirm + progress modal for the `/pedidos` row action. Ports the
 * legacy `emitirOuImprimirFrete` posted-state risk confirmation (condensed to a
 * single "Estou ciente do risco" checkbox), then resolves the cart from the
 * pedido doc and buys via `client.comprar`, showing the print link on success.
 *
 * The cart is resolved on open (not on the buy click) so config errors surface
 * immediately and the resolved sender location can feed the **agency picker**
 * (#377): for drop-off carriers (Jadlog) the operator sees the carrier's
 * agencies, prefilled with the integração's default (`agenciasPadrao`), and the
 * choice is sent on the cart insert. Without a default the first one of the list
 * is prefilled under a warning: Melhor Envio documents no order, so it is an
 * arbitrary agency, not the nearest. When the carrier has no agencies (Correios)
 * no picker shows; when the lookup fails and there is no default, the
 * server-side `ensureCartAgency` fallback applies, and the modal says so.
 *
 * ⚠️ A pedido that already holds a label only RESUMES it, unless the operator
 * replaces a dead one (below), and a resumed label keeps the agency it was
 * created with: no picker, and no agency is sent. The list this
 * opens from may not know of the label yet, so the server has the last word
 * (`retomada`).
 *
 * **The Loja Integrada paid re-check (master plan step 15, a hard gate).** For
 * an order imported from Loja Integrada, every Comprar click first asks the
 * `apps/loja-integrada` backend for the order's CURRENT payment
 * (`conferirAntesDeDespacharLi`), right before any money is spent — unless the
 * checkout chain hands over a `pago` received under 120 s ago
 * (`conferenciaLi`). A verdict that does not authorise dispatch BLOCKS, with an
 * Alert; one that cannot be verified asks the same "continuar?" the checkout
 * asks, here inline (a confirm dialog must never be nested in this Modal), and
 * only "Continuar mesmo assim" buys. Any other pedido is never checked.
 * Closing the modal while the check runs CANCELS the buy: the read is aborted,
 * and an answer that arrives anyway buys nothing — no label is paid behind a
 * modal the operator closed. The agency and the posted-label acknowledgement
 * are locked while it runs, so the buy goes out exactly as shown.
 *
 * **Buying over the label the pedido already holds (`recompra`).** The window
 * first asks what Melhor Envio says about that label (`EtiquetaAnterior.tsx`):
 * cancelled or expired → the operator ticks a confirmation naming it, and the
 * buy carries its id for the server to compare; unfinished → the buy resumes it;
 * live, suspended, posted or UNREADABLE → there is no buy button. A buy that
 * fails here is followed by a fresh question, because it may have already put a
 * new, unpaid label on the pedido.
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Checkbox, Group, Modal, Stack, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { formatReais } from '@delfrance/core/money';
import type { AgenciaPadrao, Pedido } from '@delfrance/schemas';
import {
  FreightCompraEmAndamentoError,
  FreightEtiquetaDesvinculadaError,
  FreightHttpError,
  FreightLabelTerminalError,
  FreightSubstituicaoRecusadaError,
  FreightTimeoutError,
  withCartAgency,
} from '@delfrance/integrations-freight-br/http-client';

import { AgenciaPostagemField } from '@/components/etiqueta/AgenciaPostagemField';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { useFreightClient } from '@/lib/freight/client';
import { useLojaIntegradaClient } from '@/lib/loja-integrada/client';
import { conferirAntesDeDespacharLi } from '@/lib/loja-integrada/conferenciaDespacho';
import type { ConferenciaLiCarregada } from '@/lib/loja-integrada/conferenciaPagamento';
import { freightErrorMessage } from '@/lib/freight/errorMessage';
import { freightQueryRetry } from '@/lib/freight/queryRetry';
import { useAgenciasPostagem } from '@/lib/freight/useAgenciasPostagem';
import {
  showCopyableNotification,
  showErrorNotification,
} from '@/lib/notifications/showErrorNotification';
import { decidirEtiquetaAnterior, EtiquetaAnteriorAviso } from './EtiquetaAnterior';
import { resolveEtiquetaCartInput } from './etiquetaActions';

const SEM_LOCAL = { estado: null, cidade: null } as const;
const SEM_PADRAO: readonly AgenciaPadrao[] = [];
const AGENCIA_DA_ETIQUETA_EXISTENTE =
  'Este pedido já tinha uma etiqueta criada no Melhor Envio. Se ela usa agência de postagem, vale a escolhida quando foi criada: confira no painel do Melhor Envio antes de postar.';

interface BuyResult {
  readonly printUrl: string;
  readonly tracking: string | null;
  /** The label already existed, so it was not bought for the agency shown here. */
  readonly retomada: boolean;
  /** Where to take the package; `null` for a carrier without agencies. */
  readonly agencia: string | null;
}

/** Where the paid re-check stopped the buy: a refusal, or a "continuar?" question. */
type ConferenciaPendente =
  | { readonly tipo: 'bloqueada'; readonly mensagem: string }
  | { readonly tipo: 'confirmar'; readonly mensagem: string };

export function EtiquetaComprarModal({
  opened,
  onClose,
  pedido,
  pedidoId,
  intFreteId,
  needsPostedConfirm,
  recompra = false,
  conferenciaLi,
  gateConferenciaLi = 'comprar',
}: {
  opened: boolean;
  onClose: () => void;
  pedido: Pedido;
  pedidoId: string;
  intFreteId: string | null;
  needsPostedConfirm: boolean;
  /** Opened to buy over the label the pedido already holds: ask about it first. */
  recompra?: boolean;
  /**
   * A Loja Integrada paid verdict carried from the checkout's own gate (the
   * checkout bridge); a `pago` under 120 s old spares this buy's check.
   */
  conferenciaLi?: ConferenciaLiCarregada;
  /**
   * Where this buy sits: on its own (`comprar`, `/pedidos`), or inside the
   * checkout chain (`cadeia`), where a block must also say the checkout and
   * the NF-e were already saved.
   */
  gateConferenciaLi?: 'comprar' | 'cadeia';
}) {
  const db = getFirebaseFirestore();
  const client = useFreightClient();
  const lojaIntegradaClient = useLojaIntegradaClient();
  const [ack, setAck] = useState(false);
  const [buying, setBuying] = useState(false);
  const [result, setResult] = useState<BuyResult | null>(null);
  /** The operator's picker choice; null → the suggestion (`escolherAgencia`). */
  const [agencyChoice, setAgencyChoice] = useState<string | null>(null);
  /** The Loja Integrada paid re-check is running (Comprar says so). */
  const [conferindo, setConferindo] = useState(false);
  const [conferencia, setConferencia] = useState<ConferenciaPendente | null>(null);
  /**
   * The click in flight — the paid re-check and the buy it leads to — or
   * `null`. It is the one-at-a-time guard (a second click lands before the
   * re-render that disables the buttons: one check per click, never two in
   * flight) AND the cancel: closing the modal aborts it.
   */
  const cliqueRef = useRef<AbortController | null>(null);
  /**
   * A buy already went out in this opening. It may have anchored a label, and a
   * second click RESUMES that label with the agency it was created with — so
   * the picker no longer says where the package goes.
   */
  const jaTentouRef = useRef(false);
  /**
   * The label already on the pedido must be asked about before buying: from the
   * start on a re-buy, or once an ordinary buy found a dead label the list did
   * not know about.
   */
  const [verificar, setVerificar] = useState(recompra);
  /** The old label the operator ticked — by ID, so a tick never carries to another one. */
  const [confirmada, setConfirmada] = useState<string | null>(null);

  // A modal that goes away mid-check without being closed (unmounted) gives
  // the click up too: a label is never bought behind a screen that is gone.
  useEffect(
    () => () => {
      cliqueRef.current?.abort();
      cliqueRef.current = null;
    },
    [],
  );

  // Show the ME account saldo before confirming (the legacy showed it in the
  // buy dialog). Fresh each open (staleTime 0) — a prior buy changes it.
  const conta = useQuery({
    queryKey: ['freightConta', intFreteId],
    enabled: opened && client != null && intFreteId != null,
    staleTime: 0,
    // Never re-sent after a timeout (#1094) — the default single retry otherwise.
    retry: freightQueryRetry,
    queryFn: () => client!.conta(intFreteId!),
  });
  // Fresh on every opening, and a cached answer never counts: while a read is in
  // flight, or after one failed, there is no situation (so no buy).
  const situacao = useQuery({
    queryKey: ['etiquetaSituacao', pedidoId],
    enabled: opened && client != null && verificar,
    staleTime: 0,
    gcTime: 0,
    retry: freightQueryRetry,
    queryFn: () => client!.situacaoEtiqueta(pedidoId),
  });
  const situacaoLida = situacao.isFetching || situacao.isError ? null : (situacao.data ?? null);
  const decisao = situacaoLida === null ? null : decidirEtiquetaAnterior(situacaoLida);
  const substituindo = verificar && decisao?.tipo === 'substituir' ? decisao.printLabelId : null;
  const retomando = verificar && decisao?.tipo === 'retomar';
  /** The old label's situation lets this window buy; always true when it was not asked. */
  const etiquetaAnteriorLibera =
    !verificar ||
    decisao?.tipo === 'livre' ||
    retomando ||
    (substituindo !== null && confirmada === substituindo);
  /** There is nothing to buy here, so no button either. */
  const semCompra = verificar && (decisao === null || decisao.tipo === 'bloquear');
  // The replacement has its own confirmation, which names the label at stake.
  const pedirCienciaPostado = needsPostedConfirm && substituindo === null && !retomando;
  const saldo = conta.data?.balance?.balance ?? null;
  const saldoLabel = conta.isLoading
    ? 'Carregando…'
    : saldo != null
      ? formatReais(saldo)
      : 'Desconhecido';
  const custoFrete = pedido.freteInicial?.custoFinal ?? pedido.freteInicial?.custoCalculado ?? null;
  const saldoInsuficiente = saldo != null && custoFrete != null && saldo < custoFrete;

  // Resolve the cart from the pedido doc on open (reads several docs). Errors
  // surface here as an Alert instead of only after the buy click.
  const cartInput = useQuery({
    queryKey: ['etiquetaCartInput', pedidoId],
    enabled: opened,
    staleTime: 0,
    queryFn: () => resolveEtiquetaCartInput(db, pedido, pedidoId),
  });
  const resolved = cartInput.data?.ok ? cartInput.data : null;
  const resolveError = cartInput.data && !cartInput.data.ok ? cartInput.data.error : null;

  /**
   * This buy only FINISHES a label that already exists, so its agency is settled.
   * Once Melhor Envio was asked about the label, its answer decides: a
   * replacement buys a NEW label, and that one does need an agency.
   */
  const etiquetaExistente = verificar ? retomando : pedido.freteInicial?.printLabelId != null;

  // The drop-off agencies of the selected service's carrier, and the one to open
  // with. Comprar waits for the lookup (`assentando`): buying mid-flight could
  // send the payload without an `agency`, and the cart insert of a drop-off
  // carrier then dies with ME's opaque 500. A FAILED lookup releases the buy.
  const agencias = useAgenciasPostagem({
    intFreteId: resolved?.intFreteId ?? null,
    service: resolved?.payload.service ?? null,
    remetente: resolved?.remetente ?? SEM_LOCAL,
    padroes: resolved?.agenciasPadrao ?? SEM_PADRAO,
    persistida: pedido.freteInicial?.externalOptionData?.agency,
    habilitado: opened && resolved != null && !etiquetaExistente && !semCompra,
  });
  const agencyId = etiquetaExistente
    ? null
    : agencyChoice !== null
      ? Number(agencyChoice)
      : agencias.sugestao.id;

  /**
   * What every buy needs, whichever button starts it — Comprar or "Continuar
   * mesmo assim": a client and a resolved cart, the label already on the pedido
   * out of the way, the posted-label acknowledgement when the frete is already
   * posted, and no cart or agency lookup in flight.
   */
  const podeComprar =
    client != null &&
    resolved != null &&
    etiquetaAnteriorLibera &&
    !(pedirCienciaPostado && !ack) &&
    !cartInput.isFetching &&
    !agencias.assentando;

  function handleClose() {
    // Closing gives the click in flight up: a paid re-check still running is
    // aborted, and an answer that arrives anyway buys nothing.
    cliqueRef.current?.abort();
    cliqueRef.current = null;
    jaTentouRef.current = false;
    setAck(false);
    setBuying(false);
    setResult(null);
    setAgencyChoice(null);
    setConferencia(null);
    setConferindo(false);
    setVerificar(recompra);
    setConfirmada(null);
    onClose();
  }

  /**
   * The Comprar click: the paid re-check, then the buy. ONE check per click —
   * a block or a question is never remembered as a verdict, so the next click
   * asks again (the store's painel is where a block is released).
   */
  async function handleBuy() {
    if (!podeComprar || cliqueRef.current !== null) return;
    const clique = new AbortController();
    cliqueRef.current = clique;
    try {
      setConferencia(null);
      setConferindo(true);
      let decisao: Awaited<ReturnType<typeof conferirAntesDeDespacharLi>>;
      try {
        decisao = await conferirAntesDeDespacharLi({
          client: lojaIntegradaClient,
          pedidoId,
          pedido,
          gate: gateConferenciaLi,
          conferenciaLi: conferenciaLi ?? null,
          sinal: clique.signal,
        });
      } catch (err) {
        // The operator closed the modal and the read was aborted: nothing to
        // show and nothing to buy. Anything else is not ours (rule 6).
        if (clique.signal.aborted && err === clique.signal.reason) return;
        throw err;
      } finally {
        // A closed modal already reset this — and may be running a new click.
        if (!clique.signal.aborted) setConferindo(false);
      }
      // Closed while the check ran, and it answered anyway: the operator gave
      // up, so the answer is dropped — above all a `pago`, which would buy.
      if (clique.signal.aborted) return;
      if (decisao.acao !== 'prosseguir') {
        setConferencia(
          decisao.acao === 'bloquear'
            ? { tipo: 'bloqueada', mensagem: decisao.mensagem }
            : { tipo: 'confirmar', mensagem: decisao.mensagem },
        );
        return;
      }
      await comprar();
    } finally {
      if (cliqueRef.current === clique) cliqueRef.current = null;
    }
  }

  /** "Continuar mesmo assim" on a check that could not be verified: buy, with no second check. */
  async function handleContinuarSemConferencia() {
    if (!podeComprar || cliqueRef.current !== null) return;
    const clique = new AbortController();
    cliqueRef.current = clique;
    try {
      setConferencia(null);
      await comprar();
    } finally {
      if (cliqueRef.current === clique) cliqueRef.current = null;
    }
  }

  async function comprar() {
    if (!podeComprar) return;
    setBuying(true);
    const talvezRetomada = etiquetaExistente || (jaTentouRef.current && substituindo === null);
    jaTentouRef.current = true;
    try {
      const r = await client.comprar(
        resolved.intFreteId,
        pedidoId,
        // The payload starts with the agency stored on the pedido. On a replacement
        // that is the OLD label's, so only what this window shows is sent.
        withCartAgency(
          substituindo === null ? resolved.payload : { ...resolved.payload, agency: undefined },
          agencyId,
        ),
        pedido.freteInicial?.printLabelId ?? null,
        ...(substituindo === null ? [] : [{ substituirEtiqueta: substituindo }]),
      );
      setResult({
        printUrl: r.printUrl,
        tracking: r.tracking,
        retomada: r.retomada ?? talvezRetomada,
        agencia: agencias.opcoes.find((o) => o.id === agencyId)?.label ?? null,
      });
    } catch (err) {
      // ⚠️ These outcomes are NOT a red "Falha" with Comprar re-armed — the
      // modal closes, so there is no button left to re-click. Reopening it
      // re-resolves the cart from the pedido; the cart query cached for THIS
      // opening (and, in the checkout, the frozen `pedido`) may be stale:
      //  - a timeout — our 360 s deadline, the platform's 504, or the route
      //    saying Melhor Envio stopped answering a paid step (#1094/#1679): the
      //    outcome is unknown, check first;
      //  - another buy of this pedido holds the server's claim (#1677, a 423):
      //    re-clicking only gets the same answer until it ends;
      //  - the label was PAID but the pedido no longer points at it (#1677,
      //    `ME_ETIQUETA_DESVINCULADA`): the next buy would start fresh and pay
      //    AGAIN, so this one is red, stays until dismissed, and names the label;
      //  - any other 412 — the frete changed before checkout (`ME_FRETE_ALTERADO`,
      //    nothing paid): this opening's cart was built from the OLD frete, and
      //    re-clicking would fresh-buy the old service. Only the claim answers
      //    412 on `comprar`.
      if (err instanceof FreightTimeoutError || err instanceof FreightCompraEmAndamentoError) {
        showCopyableNotification({
          title:
            err instanceof FreightCompraEmAndamentoError
              ? 'Compra de etiqueta em andamento'
              : 'Tempo esgotado ao comprar etiqueta',
          message: err.message,
          color: 'yellow',
        });
        handleClose();
        return;
      }
      if (err instanceof FreightEtiquetaDesvinculadaError) {
        showCopyableNotification({
          title: 'Etiqueta paga, mas não vinculada ao pedido',
          message: err.message,
          color: 'red',
          autoClose: false,
        });
        handleClose();
        return;
      }
      // The confirmed replacement was refused and nothing was paid: what this
      // window showed is out of date, so it closes like the other 412s.
      if (err instanceof FreightSubstituicaoRecusadaError) {
        showCopyableNotification({
          title: 'Etiqueta não substituída',
          message: err.message,
          color: 'yellow',
        });
        handleClose();
        return;
      }
      if (err instanceof FreightHttpError && err.status === 412) {
        showCopyableNotification({
          title: 'O frete do pedido mudou',
          message: err.message,
          color: 'yellow',
        });
        handleClose();
        return;
      }
      const msg = freightErrorMessage(err);
      if (msg === null) throw err;
      // The label the pedido holds may not be what this window started from: a
      // refused payment leaves the NEW label there, unpaid. Ask again.
      const etiquetaMorta = err instanceof FreightLabelTerminalError;
      if (verificar) void situacao.refetch();
      else if (etiquetaMorta) setVerificar(true);
      // The question that follows says it better than "estado terminal".
      if (etiquetaMorta) return;
      showErrorNotification({ title: 'Falha ao comprar etiqueta', message: msg });
    } finally {
      setBuying(false);
    }
  }

  return (
    <Modal
      opened={opened}
      onClose={handleClose}
      title={recompra ? 'Comprar nova etiqueta' : 'Comprar etiqueta'}
      centered
    >
      {result ? (
        <Stack>
          <Alert color="green" variant="light">
            Etiqueta comprada com sucesso.
            {result.tracking ? ` Rastreio: ${result.tracking}` : ''}
          </Alert>
          {result.retomada ? (
            <Text size="sm">{AGENCIA_DA_ETIQUETA_EXISTENTE}</Text>
          ) : (
            result.agencia && (
              <Text size="sm">
                Poste em: <strong>{result.agencia}</strong>
              </Text>
            )
          )}
          <Group justify="flex-end">
            <Button
              variant="light"
              onClick={() => window.open(result.printUrl, '_blank', 'noopener,noreferrer')}
            >
              Abrir etiqueta
            </Button>
            <Button onClick={handleClose}>Fechar</Button>
          </Group>
        </Stack>
      ) : (
        <Stack>
          <Text size="sm">
            Pedido {pedido.numero ?? pedidoId}. A compra debita o saldo da conta Melhor Envio e gera
            a etiqueta.
          </Text>
          <Group justify="space-between">
            <Text size="sm" c="dimmed">
              Saldo Atual
            </Text>
            <Text size="sm" fw={500}>
              {saldoLabel}
            </Text>
          </Group>
          {verificar && (
            <EtiquetaAnteriorAviso
              consultando={situacao.isFetching}
              erro={
                situacao.isError
                  ? (freightErrorMessage(situacao.error) ?? 'Erro inesperado na consulta.')
                  : null
              }
              decisao={decisao}
              tracking={situacaoLida?.tracking ?? null}
              confirmada={substituindo !== null && confirmada === substituindo}
              onConfirmar={(sim) => setConfirmada(sim ? substituindo : null)}
              onTentarDeNovo={() => void situacao.refetch()}
              disabled={buying || conferindo}
            />
          )}
          {semCompra ? null : etiquetaExistente ? (
            <Alert color="blue" variant="light">
              {AGENCIA_DA_ETIQUETA_EXISTENTE}
            </Alert>
          ) : (
            <AgenciaPostagemField
              agencias={agencias}
              escolha={agencyChoice}
              onChange={setAgencyChoice}
              reverso={resolved?.reverso}
              // Locked while the paid re-check runs too: the buy that follows
              // it goes out with the agency shown when Comprar was clicked.
              disabled={buying || conferindo}
            />
          )}
          {resolveError && (
            <Alert color="red" variant="light">
              {resolveError}
            </Alert>
          )}
          {cartInput.isError && (
            <Alert color="red" variant="light">
              Não foi possível carregar os dados do pedido para a compra.
            </Alert>
          )}
          {saldoInsuficiente && (
            <Alert color="orange" variant="light">
              Saldo insuficiente para o frete
              {custoFrete != null ? ` (${formatReais(custoFrete)})` : ''}. A compra pode ser
              recusada pelo Melhor Envio.
            </Alert>
          )}
          {pedirCienciaPostado && !semCompra && (
            <Alert color="orange" title="Atenção" variant="light">
              Este frete já tem uma etiqueta emitida — reemitir pode gerar etiquetas duplicadas e
              problemas operacionais.
              <Checkbox
                mt="sm"
                label="Estou ciente do risco"
                checked={ack}
                onChange={(e) => setAck(e.currentTarget.checked)}
                disabled={buying || conferindo}
              />
            </Alert>
          )}
          {conferencia?.tipo === 'bloqueada' && (
            <Alert color="red" title="Pagamento não confirmado na Loja Integrada" variant="light">
              {conferencia.mensagem}
            </Alert>
          )}
          {conferencia?.tipo === 'confirmar' && (
            <Alert color="yellow" title="Atenção" variant="light">
              {conferencia.mensagem}
              <Group justify="flex-end" mt="sm">
                <Button
                  size="xs"
                  color="orange"
                  onClick={handleContinuarSemConferencia}
                  // The same predicate as Comprar: answering the question
                  // waives the paid re-check, never the posted-label
                  // acknowledgement or a lookup still in flight.
                  disabled={buying || conferindo || !podeComprar}
                >
                  Continuar mesmo assim
                </Button>
              </Group>
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={handleClose} disabled={buying}>
              Cancelar
            </Button>
            {!semCompra && (
              <Button
                onClick={handleBuy}
                // `isFetching` (not `isLoading`) also spins through a cached
                // reopen's refetch — the resolved payload must be fresh at buy.
                loading={buying || cartInput.isFetching || agencias.assentando}
                // NOT `loading` while the paid re-check runs: a loader hides the
                // label, and the label is what says why the buy is waiting.
                disabled={
                  !client ||
                  !resolved ||
                  !etiquetaAnteriorLibera ||
                  (pedirCienciaPostado && !ack) ||
                  conferindo
                }
                color={pedirCienciaPostado || substituindo !== null ? 'orange' : undefined}
              >
                {conferindo
                  ? 'Conferindo pagamento…'
                  : retomando
                    ? 'Continuar compra'
                    : substituindo !== null
                      ? 'Comprar nova etiqueta'
                      : 'Comprar etiqueta'}
              </Button>
            )}
          </Group>
        </Stack>
      )}
    </Modal>
  );
}
