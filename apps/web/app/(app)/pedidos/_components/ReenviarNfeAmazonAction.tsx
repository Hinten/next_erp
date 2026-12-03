'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Group, Modal, Stack, Text, Tooltip } from '@mantine/core';
import { FirebaseError } from 'firebase/app';
import { PERM } from '@delfrance/auth';
import { useSnapshot } from '@delfrance/data/hooks';
import type { Pedido } from '@delfrance/schemas';

import { useAmazonClient } from '@/lib/amazon/client';
import { MENSAGEM_SEM_CLIENTE_AMAZON } from '@/lib/amazon/envioManual';
import { AmazonBackendError, AmazonRedeError } from '@/lib/amazon/erros';
import {
  MENSAGEM_REENVIO_NFE_CARREGANDO,
  MENSAGEM_REENVIO_NFE_EMISSAO_BLOQUEADA,
  MENSAGEM_REENVIO_NFE_ENFILEIRADO,
  MENSAGEM_REENVIO_NFE_FALHOU,
  PARAGRAFOS_MODAL_REENVIO_NFE_AMAZON,
  ROTULO_CONFIRMAR_REENVIO_NFE_AMAZON,
  ROTULO_REENVIO_NFE_AMAZON,
  TITULO_NOTIFICACAO_REENVIO_NFE_AMAZON,
  consultaNfeMaisRecenteDoPedido,
  desfechoDaFalhaDoReenvioNfeAmazon,
  autorizacaoDaNfeAmazon,
  desmarcarReenvioNfeAmazon,
  esperaReenvioNfeAmazon,
  lerReenvioNfeAmazon,
  marcarReenvioNfeAmazon,
  podeOferecerReenvioNfeAmazon,
  textoEsperaReenvioNfeAmazon,
  type PedidoParaReenvioNfeAmazon,
} from '@/lib/amazon/reenvioNfe';
import { usePermission } from '@/lib/auth/usePermission';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import {
  showCopyableNotification,
  showErrorNotification,
} from '@/lib/notifications/showErrorNotification';

/**
 * What the action reads of the live pedido the edit screen already holds; as
 * in the gate's own shape, a key may be absent from a raw (soft-read) document.
 */
export type PedidoReenviarNfeAmazonAction = PedidoParaReenvioNfeAmazon &
  Partial<Pick<Pedido, 'bloquearEmissaoNFe'>>;

/**
 * "Reenviar NF-e à Amazon" in the pedido edit screen's header (master plan
 * step 21): the operator's re-drive of the NF-e upload, through the `apps/amazon`
 * route `POST /api/marketplace/amazon/enviar-nfe` (`AmazonClient.enviarNfe`).
 * The route only ENQUEUES the upload task; the rules, the holds and the copy
 * live in `lib/amazon/reenvioNfe.ts`, whose header states the rule this button
 * enforces: one re-drive, then wait.
 *
 * - **Offered** only to a user with `PERM.pedido.write` (the route's bit) on a
 *   pedido `podeOferecerReenvioNfeAmazon` accepts. Otherwise it renders NOTHING
 *   and mounts nothing: no client, no NF-e listener, no storage read, no timer
 *   (the inner component owns all of them). `usePermission` answers `false`
 *   while the claims load, so the button appears a beat after the page.
 * - **Disabled** while the pedido's NF-e emission is blocked (the route's 409),
 *   without a client, while the latest-NF-e snapshot loads (default-deny, as
 *   the form's Fiscal tab; a cache-first emission still counts as loading, since
 *   it may predate the approval), while a call is in flight, and while either
 *   hold lasts. The tooltip names the first reason; for a hold, when the
 *   button comes back.
 * - **Confirmed** in a modal that states the rule; it closes at confirm, so a
 *   long wait is a spinner on this button, never a blocking dialog.
 * - **The click** re-checks both holds (another tab, or a note approved while
 *   the modal was open), writes its mark BEFORE the request, and releases it
 *   only on an answer that proves nothing was enqueued. Nothing escapes the
 *   async handler: what it cannot classify is logged and treated as unknown.
 *
 * Writes nothing to Firestore and adds no read: the NF-e query is the one the
 * pedido form already keeps live on this page, which the SDK serves from that
 * listener. After an unmount the request still settles: its notification is
 * global and the mark is still written or released; the state setters are
 * no-ops by then.
 */
export function ReenviarNfeAmazonAction({
  pedidoId,
  pedido,
}: {
  /** The pedido DOCUMENT id — the route's `pedidoId`. */
  pedidoId: string;
  pedido: PedidoReenviarNfeAmazonAction;
}) {
  const { allowed } = usePermission(PERM.pedido.write);
  if (!allowed || !podeOferecerReenvioNfeAmazon(pedido)) return null;
  return (
    <BotaoReenvioNfeAmazon pedidoId={pedidoId} bloqueada={pedido.bloquearEmissaoNFe === true} />
  );
}

/** Why the button is held, in tooltip priority order; `null` = not held by a reason it can name. */
function motivoDoBloqueio(estado: {
  readonly bloqueada: boolean;
  readonly semClient: boolean;
  readonly carregandoNfe: boolean;
  readonly textoEspera: string | null;
}): string | null {
  if (estado.bloqueada) return MENSAGEM_REENVIO_NFE_EMISSAO_BLOQUEADA;
  if (estado.semClient) return MENSAGEM_SEM_CLIENTE_AMAZON;
  if (estado.carregandoNfe) return MENSAGEM_REENVIO_NFE_CARREGANDO;
  return estado.textoEspera;
}

function BotaoReenvioNfeAmazon({ pedidoId, bloqueada }: { pedidoId: string; bloqueada: boolean }) {
  const client = useAmazonClient();
  // ⚠️ A copy of the pedido form's latest-NF-e query (pinned EQUAL by a unit
  // test): an equal query joins the listener already open on this page (no read).
  const nfeQuery = useMemo(
    () => consultaNfeMaisRecenteDoPedido(getFirebaseFirestore(), pedidoId),
    [pedidoId],
  );
  const nfe = useSnapshot(nfeQuery);

  const [confirmando, setConfirmando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  // The live click mark (this tab's, another tab's, or one from before a reload).
  const [marcaEm, setMarcaEm] = useState<number | null>(() =>
    lerReenvioNfeAmazon(pedidoId, Date.now()),
  );
  // The clock the holds are compared with. Render never reads `Date.now()`
  // (`react-hooks/purity`): only the initializer, the timer and the click do.
  const [relogio, setRelogio] = useState(() => Date.now());
  // Read only in the click handler (`react-hooks/refs`).
  const emVoo = useRef(false);

  // A snapshot error skips the authorization hold (the form fails open there
  // too); the click hold, the modal and the route still apply.
  const autorizacao = nfe.error === undefined ? autorizacaoDaNfeAmazon(nfe.data?.[0]?.data) : null;
  const espera = esperaReenvioNfeAmazon(marcaEm, autorizacao);
  const fim = espera?.fim ?? null;
  const emEspera = espera !== null && espera.fim > relogio;

  // ONE timer brings the button back when the later hold ends. The effect only
  // schedules (`react-hooks/set-state-in-effect`); the callback sets the clock.
  // ⚠️ The clock it stores is never before `fim`: a timer may fire a millisecond
  // early against the wall clock, and nothing would schedule another one.
  useEffect(() => {
    if (fim === null) return;
    const t = setTimeout(
      () => setRelogio(Math.max(Date.now(), fim)),
      Math.max(0, fim - Date.now()),
    );
    return () => clearTimeout(t);
  }, [fim]);

  const motivo = motivoDoBloqueio({
    bloqueada,
    semClient: client === null,
    // ⚠️ A cache-first emission (`fromCache: true`, the persistent cache) is
    // still loading here: it may predate an approval that landed while no
    // listener was open, and would release the authorization hold early.
    // `undefined` (no Firestore metadata) does not hold.
    carregandoNfe: nfe.loading || nfe.fromCache === true,
    textoEspera: emEspera ? textoEsperaReenvioNfeAmazon(espera) : null,
  });

  async function reenviar(): Promise<void> {
    // A second invocation before the first one's re-render (two clicks in one
    // frame) must neither send nor read the first one's mark as a hold.
    if (!client || emVoo.current) return;
    emVoo.current = true;
    const agora = Date.now();
    // ⚠️ Everything below, the store included, runs inside the `try`: a throw
    // before it would escape this async handler AND skip the `finally`, leaving
    // `emVoo` set — a confirm that silently does nothing until a remount.
    try {
      // AGAIN at click time: another tab may have re-driven since the render,
      // and a note may have been approved while the modal was open.
      const viva = lerReenvioNfeAmazon(pedidoId, agora);
      const esperaAgora = esperaReenvioNfeAmazon(viva, autorizacao);
      if (esperaAgora !== null && esperaAgora.fim > agora) {
        setMarcaEm(viva);
        setRelogio(agora);
        setConfirmando(false);
        showCopyableNotification({
          title: TITULO_NOTIFICACAO_REENVIO_NFE_AMAZON,
          message: textoEsperaReenvioNfeAmazon(esperaAgora),
          color: 'blue',
        });
        return;
      }

      // This mount holds the button first, so a store write that fails below
      // still leaves it held.
      setMarcaEm(agora);
      setRelogio(agora);
      setEnviando(true);
      setConfirmando(false);
      // BEFORE the request: a reload, a closed tab or a dropped connection
      // mid-flight must still find the hold.
      marcarReenvioNfeAmazon(pedidoId, agora);
      await client.enviarNfe({ pedidoId });
      showCopyableNotification({
        title: TITULO_NOTIFICACAO_REENVIO_NFE_AMAZON,
        message: MENSAGEM_REENVIO_NFE_ENFILEIRADO,
        color: 'blue',
      });
    } catch (err) {
      // ⚠️ Nothing may rethrow out of here: this is an ASYNC click handler, so
      // a throw becomes an unhandled rejection no error boundary sees, and the
      // operator would be told nothing.
      if (
        err instanceof AmazonBackendError ||
        err instanceof AmazonRedeError ||
        err instanceof FirebaseError
      ) {
        const desfecho = desfechoDaFalhaDoReenvioNfeAmazon(err);
        if (desfecho.incerto) {
          // The request may have enqueued: the hold stays, and the copy asks
          // for the wait.
          showCopyableNotification({
            title: TITULO_NOTIFICACAO_REENVIO_NFE_AMAZON,
            message: desfecho.mensagem,
            color: 'yellow',
            autoClose: false,
          });
        } else {
          // A proven refusal: release THIS click's mark only (compare-and-
          // delete), then show whatever mark is still live (another tab's).
          desmarcarReenvioNfeAmazon(pedidoId, agora);
          setMarcaEm(lerReenvioNfeAmazon(pedidoId, Date.now()));
          showErrorNotification({
            title: TITULO_NOTIFICACAO_REENVIO_NFE_AMAZON,
            message: desfecho.mensagem,
          });
        }
      } else {
        // Not a failure of the call itself (a store failure included): keep the
        // original where it can be read, and treat the outcome as unknown (the
        // hold stays).
        console.error('[amazon] reenvio da NF-e falhou', err);
        showCopyableNotification({
          title: TITULO_NOTIFICACAO_REENVIO_NFE_AMAZON,
          message: MENSAGEM_REENVIO_NFE_FALHOU,
          color: 'yellow',
          autoClose: false,
        });
      }
    } finally {
      emVoo.current = false;
      setEnviando(false);
    }
  }

  return (
    <>
      <Tooltip label={motivo} disabled={motivo === null} withArrow multiline w={320}>
        {/* ⚠️ The span is load-bearing: Mantine turns pointer events off on a
            disabled Button, so a Tooltip wrapping one directly never opens. */}
        <span style={{ display: 'inline-block' }}>
          <Button
            variant="light"
            onClick={() => setConfirmando(true)}
            disabled={motivo !== null || enviando}
            loading={enviando}
          >
            {ROTULO_REENVIO_NFE_AMAZON}
          </Button>
        </span>
      </Tooltip>

      <Modal
        opened={confirmando}
        onClose={() => setConfirmando(false)}
        title={ROTULO_REENVIO_NFE_AMAZON}
        centered
      >
        <Stack>
          {PARAGRAFOS_MODAL_REENVIO_NFE_AMAZON.map((paragrafo) => (
            <Text key={paragrafo} size="sm">
              {paragrafo}
            </Text>
          ))}
          <Group justify="flex-end">
            <Button variant="subtle" onClick={() => setConfirmando(false)}>
              Cancelar
            </Button>
            <Button onClick={() => void reenviar()}>{ROTULO_CONFIRMAR_REENVIO_NFE_AMAZON}</Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
