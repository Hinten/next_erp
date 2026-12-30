'use client';

/**
 * Etiqueta actions inside the `/pedidos` FreteCell HoverCard — buy-or-reprint
 * (Melhor Envio), fetch-and-print (Mercado Livre, Shopee, Amazon) or the carrier-less
 * generic label (motoboy/outros, PDF or ZPL2), dispatched by carrier `tipo`.
 *
 * The tipo is the DISPATCH tipo (`tipoDeDespacho`, #1523): a marketplace-owned
 * frete block names it outright, and otherwise the int_frete doc does (cached,
 * shared across rows on the same integração). A Shopee pedido the importer
 * created since 2026-11-18 for a conta with an active `int_frete` doc carries
 * that doc's ref (create-only); one created while its conta had none (or, on
 * staging only, one imported earlier) carries none; a migrated legacy one
 * carries the legacy FreteShopee doc's ref. Its block names
 * the tipo in all three, so the row reads no doc to learn it; the click's
 * `resolverIntFrete` answers `'doc'` whenever that doc's tipo is `shopee` and
 * `'bloco'` otherwise — the provider reads neither shape. The buy's heavier cart
 * resolution stays lazy in
 * `EtiquetaComprarModal`, and the fetch-label + generic-label paths both reuse
 * the shared checkout etiqueta registry (gates + provider).
 *
 * ⚠️ The dialogs and the in-flight flag live in the PAGE host
 * (`EtiquetaAcaoHost`), not here: this component is unmounted by the HoverCard
 * on the first mouse move, and a flow it owned would die with it. So does the
 * freight a Loja Integrada routing call wrote (master plan step 15): the row
 * reads `freteComRotaConhecida(pedido.freteInicial, host.rotaConhecida(pedidoId))`,
 * so a routed pedido shows its target's action on the next hover whatever the
 * list transport delivered — and the list's own copy again once it catches up.
 *
 * The Loja Integrada paid re-check's SOFT gate runs before every print this row
 * makes: inside the registry for the generic label, and here, before the Melhor
 * Envio reprint (`onImprimir`), which calls the freight client directly.
 * Rastrear and the buy never run it here — the buy modal owns its own check.
 *
 * A pedido still on its conta's Loja Integrada doc (a ROUTER tipo) gets the
 * `'rotear'` action instead of a label: "Definir transportadora" routes it by
 * the stored override or the conta's `mapa`, "Escolher transportadora…" by the
 * operator's pick (the host's picker). Both call the `apps/loja-integrada`
 * backend's `rota-etiqueta` route through `host.executar` and register its
 * answer with the host — and stop there: the label is a separate, deliberate
 * click on the next hover (a Melhor Envio buy shows its saldo first). They
 * print nothing, so no paid re-check runs on them.
 *
 * A bought Melhor Envio label also gets "Comprar nova etiqueta…" while the goods
 * are here (`podeComprarNovaEtiqueta`): the main button once the freight is
 * `cancelado`, a discreet one otherwise. It opens the buy window in `recompra`
 * mode, which asks Melhor Envio about the old label before offering anything.
 */
import { useMemo } from 'react';
import Link from 'next/link';
import { Anchor, Button, Stack, Text } from '@mantine/core';
import {
  IconListDetails,
  IconPrinter,
  IconRoute,
  IconShoppingCart,
  IconTruckDelivery,
} from '@tabler/icons-react';
import { FirebaseError } from 'firebase/app';
import { type DocumentReference, getDoc } from 'firebase/firestore';
import { useQuery } from '@tanstack/react-query';
import {
  ESTADO_FRETE,
  INTEGRACAO_FRETE,
  freightCapsFor,
  isFreteMarketplaceOwned,
  type IntegracaoFrete,
  type Pedido,
} from '@delfrance/schemas';

import { intFreteTipoQueryKey } from './rowReadPrefetch';
import { useAmazonClient } from '@/lib/amazon/client';
import { dereferenceOuterRef } from '@/lib/data/dereferenceOuterRef';
import { RegistroNaoConferidoError } from '@/lib/data/lerDocConferido';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { useFreightClient } from '@/lib/freight/client';
import { freightErrorMessage } from '@/lib/freight/errorMessage';
import { useLojaIntegradaClient } from '@/lib/loja-integrada/client';
import { conferirAntesDeImprimirLi } from '@/lib/loja-integrada/conferenciaPagamento';
import { preverRotaEtiquetaLi, rotearEtiquetaLi } from '@/lib/loja-integrada/rotaEtiqueta';
import { useAlvosMapaFreteLi } from '@/lib/loja-integrada/useAlvosMapaFreteLi';
import { useMercadoLivreClient } from '@/lib/mercado-livre/client';
import {
  showCopyableNotification,
  showErrorNotification,
} from '@/lib/notifications/showErrorNotification';
import { resolverIntFrete, tipoDeDespacho } from '@/lib/checkout/etiqueta/intFrete';
import { emitirOuImprimirEtiqueta } from '@/lib/checkout/etiqueta/registry';
import type { EtiquetaProviderUi } from '@/lib/checkout/etiqueta/types';
import { printJob } from '@/lib/print-agent/printJob';
import { useShopeeClient } from '@/lib/shopee/client';
import { etiquetaMismatch, etiquetaRowState, podeComprarNovaEtiqueta } from './etiquetaActions';
import { MercadoLivreRastrearAction } from './MercadoLivreRastrearAction';
import {
  freteComRotaConhecida,
  useEtiquetaAcao,
  useEtiquetaAcaoValor,
  type EtiquetaAcaoChave,
} from './EtiquetaAcaoHost';

export function EtiquetaRowAction({
  pedido: pedidoDaLista,
  pedidoId,
}: {
  pedido: Pedido;
  pedidoId: string;
}) {
  const db = getFirebaseFirestore();
  const client = useFreightClient();
  const mlClient = useMercadoLivreClient();
  const shopeeClient = useShopeeClient();
  const lojaIntegradaClient = useLojaIntegradaClient();
  const amazonClient = useAmazonClient();

  // The page host when there is one; otherwise this row's own instance, whose
  // dialogs it then renders itself (hooks stay unconditional).
  const host = useEtiquetaAcao();
  const local = useEtiquetaAcaoValor();
  const acao = host ?? local.valor;
  const dialogosLocais = host === null ? local.elementos : null;

  // A route a routing call registered stands in for the list's copy while that
  // copy is still stale — the route's write may never reach it (see
  // `EtiquetaAcaoHost`) — and the list wins again the moment it catches up.
  // Every action below reads THIS pedido, so the buy modal and the providers
  // see the same freight.
  const rotaConhecida = acao.rotaConhecida(pedidoId);
  const pedido = useMemo(() => {
    const frete = freteComRotaConhecida(pedidoDaLista.freteInicial, rotaConhecida);
    return frete === pedidoDaLista.freteInicial
      ? pedidoDaLista
      : { ...pedidoDaLista, freteInicial: frete };
  }, [pedidoDaLista, rotaConhecida]);
  const frete = pedido.freteInicial;
  const blocoTipo = frete?.externalOptionIntegracao ?? null;

  const intRef = useMemo(
    () => dereferenceOuterRef(db, frete?.integracaoFreteOuterRef) as DocumentReference | null,
    [db, frete?.integracaoFreteOuterRef],
  );
  const intFreteId = intRef?.id ?? null;
  const { data: docTipo } = useQuery<IntegracaoFrete | null>({
    // The shared key builder, not a hand-rolled copy — this and `FreteCell`
    // must agree exactly, and they had already drifted in the absent-ref case
    // (`null` here vs `''` there), which is two cache entries for one document.
    queryKey: intFreteTipoQueryKey(intRef?.path ?? ''),
    // A marketplace-owned block already names the dispatch tipo — the document
    // could not change it (`tipoDeDespacho`), so it is not read at all.
    enabled: intRef != null && !isFreteMarketplaceOwned(blocoTipo),
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const snap = await getDoc(intRef!);
      return snap.exists() ? ((snap.data() as { tipo?: IntegracaoFrete }).tipo ?? null) : null;
    },
  });
  const tipo = tipoDeDespacho(docTipo, blocoTipo);

  const emAndamento = acao.emAndamento(pedidoId);

  const printLabelId = frete?.printLabelId ?? null;
  // The generic-label tipos (motoboy/outros) share the 'imprimir' action with
  // Melhor Envio's reprint, but render the label on demand instead of calling the
  // ME HTTP client — see the render branch below.
  const isGenericLabel = tipo != null && freightCapsFor(tipo).labelMode === 'generic';

  const { action, needsPostedConfirm } = etiquetaRowState({
    tipo,
    printLabelId,
    externalOptionId: frete?.externalOptionId ?? null,
    externalId: frete?.externalId ?? null,
    estado: frete?.estado,
  });

  // The carrier picker's targets: the ONE shared query the conta screen's
  // "Mapeamento do Frete" tab reads too (page-cached under one key), enabled
  // only on a row that can route.
  const {
    alvos: alvosLi,
    carregando: carregandoAlvosLi,
    erro: erroAlvosLi,
  } = useAlvosMapaFreteLi(db, [], action === 'rotear');

  // A fetch-label button is live when the client of THE provider it reaches is
  // — never another marketplace's (#1523 W15: a Shopee row used to be disabled
  // on the Mercado Livre client).
  // ⚠️ FAIL CLOSED (#1523 review 2, Q4-3): a fetch tipo with no branch here is
  // DISABLED, never live. Flipping a marketplace's `canFetchLabel` does not
  // thread its client to this row — a new fetch provider adds its branch here
  // (with its `use<Canal>Client()` above) in the same change, or its buttons
  // stay off. Only read on the 'fetch-label' action below.
  let clienteDoFetchPresente = false;
  if (tipo === INTEGRACAO_FRETE.mercadoLivre) clienteDoFetchPresente = mlClient !== null;
  else if (tipo === INTEGRACAO_FRETE.shopee) clienteDoFetchPresente = shopeeClient !== null;
  else if (tipo === INTEGRACAO_FRETE.amazon) clienteDoFetchPresente = amazonClient !== null;

  // Legacy pre-print confirm: a reverse label on a saída (or a non-reverse one
  // on an entrada) is usually a mistake — ask before printing.
  const mismatch = etiquetaMismatch(frete?.ehReverso, pedido.ehSaida);

  /**
   * The two risk questions every print path asks through the host: the A1
   * "Continuar?" confirm, and the acknowledged-risk warning with its required
   * "Estou ciente do risco" tick.
   */
  const perguntasDeRisco: Pick<EtiquetaProviderUi, 'confirmRisk' | 'confirmarCiente'> = {
    confirmRisk: (msg) =>
      acao.confirm({
        title: 'Atenção',
        message: msg,
        confirmLabel: 'Continuar',
        cancelLabel: 'Cancelar',
      }),
    confirmarCiente: ({ titulo, mensagem }) =>
      acao.confirm({
        title: titulo,
        message: mensagem,
        confirmLabel: 'Continuar',
        cancelLabel: 'Cancelar',
        ciencia: true,
      }),
  };

  /** Run the direction-mismatch confirm; true = proceed (or no mismatch). */
  async function confirmMismatch(): Promise<boolean> {
    if (!mismatch) return true;
    return acao.confirm({
      title: 'Confirmação',
      message:
        mismatch === 'saida-reversa'
          ? 'Este pedido é uma Saída, porém o frete prestes a ser impresso é de devolução. Deseja imprimir mesmo assim?'
          : 'Isto é uma Entrada, porém o frete prestes a ser impresso é de saída. Deseja imprimir mesmo assim?',
      confirmLabel: 'Confirmar',
      cancelLabel: 'Cancelar',
    });
  }

  async function run(kind: 'imprimir' | 'rastrear') {
    if (!client || !intFreteId || !printLabelId) return;
    try {
      if (kind === 'imprimir') {
        const { url } = await client.imprimir(intFreteId, printLabelId);
        window.open(url, '_blank', 'noopener,noreferrer');
      } else {
        const { tracking } = await client.rastrear(intFreteId, printLabelId);
        showCopyableNotification({
          color: 'blue',
          title: 'Rastreio Melhor Envio',
          message: JSON.stringify(tracking, null, 2),
        });
      }
    } catch (err) {
      const msg = freightErrorMessage(err);
      if (msg === null) throw err;
      showErrorNotification({
        title: kind === 'imprimir' ? 'Falha ao imprimir etiqueta' : 'Falha ao rastrear',
        message: msg,
      });
    }
  }

  // Run an etiqueta action through the shared checkout etiqueta registry —
  // the same gates (sem-frete skip, posted-risk confirm) and provider
  // dispatch the checkout post-save uses. Serves the marketplace fetch-label
  // (Mercado Livre, Shopee, Amazon) and the carrier-less generic label (no client
  // needed — `genericLabelProvider` only uses `deps.printJob`); a provider that
  // does need a client reports its own 'error' outcome when it is null (see
  // `mercadoLivreProvider`), so this stays a single guard.
  async function runEmitirOuImprimir(formato: 'pdf' | 'zpl2') {
    if (!frete) return;
    if (!(await confirmMismatch())) return;
    try {
      // The row caches only the tipo — resolve the integration lazily, with
      // the SAME rule the checkout uses: a Shopee block needs no document.
      const intFrete = await resolverIntFrete(db, frete);
      if (intFrete === null) {
        showErrorNotification({
          title: 'Etiqueta',
          message: 'Integração de frete não encontrada.',
        });
        return;
      }
      const ui: EtiquetaProviderUi = {
        ...perguntasDeRisco,
        notify: (n) =>
          showCopyableNotification({
            title: n.title,
            message: n.message,
            color: n.color ?? 'blue',
          }),
        openUrl: (url) => window.open(url, '_blank', 'noopener,noreferrer'),
        // Neither the marketplace fetch nor the generic label ever buys a label
        // — mirror the reprint modal for a provider that calls this anyway.
        comprarEtiqueta: async () => {
          showCopyableNotification({
            title: 'Etiqueta',
            message: 'Compra de etiqueta não se aplica a este frete.',
            color: 'yellow',
          });
          return { status: 'cancelled' };
        },
        escolherEnvio: acao.escolherEnvio,
      };
      const outcome = await emitirOuImprimirEtiqueta({
        db,
        pedido,
        pedidoId,
        frete,
        intFrete,
        formato,
        deps: {
          freightClient: client,
          nfeClient: null,
          mercadoLivreClient: mlClient,
          shopeeClient,
          lojaIntegradaClient,
          amazonClient,
          printJob,
        },
        ui,
      });
      if (outcome.status === 'error') {
        showErrorNotification({ title: 'Etiqueta', message: outcome.message });
      } else if (outcome.status === 'unsupported') {
        showCopyableNotification({ title: 'Etiqueta', message: outcome.reason, color: 'yellow' });
      } else if (outcome.status === 'needs-quote') {
        showCopyableNotification({
          title: 'Etiqueta',
          message: 'Selecione um serviço de frete no pedido antes de gerar a etiqueta.',
          color: 'yellow',
        });
      }
      // printed / opened / skipped — silent, like the checkout post-save.
    } catch (err) {
      if (err instanceof FirebaseError) {
        showErrorNotification({ title: 'Falha ao imprimir etiqueta', message: err.message });
      } else if (err instanceof RegistroNaoConferidoError) {
        showErrorNotification({ title: 'Etiqueta', message: err.message });
      } else {
        throw err;
      }
    }
  }

  /** Start `fn` as this pedido's `chave` action through the host (refused while one runs). */
  function iniciar(chave: EtiquetaAcaoChave, fn: () => Promise<void>) {
    void acao.executar(pedidoId, chave, fn);
  }

  /**
   * The carrier the picker opens on: the one "Definir transportadora" would
   * route to (the read-only preview of the same route — the stored override,
   * else the conta's `mapa` row), or none when the route would refuse or the
   * preview cannot read. A suggestion only: the dialog offers it only when it
   * is among the routable targets, and the route re-decides everything.
   */
  async function transportadoraPreSelecionada(): Promise<string | null> {
    try {
      const previsao = await preverRotaEtiquetaLi(db, pedido);
      return previsao.tipo === 'rota' ? previsao.alvoId : null;
    } catch (err) {
      if (err instanceof FirebaseError) return null;
      throw err;
    }
  }

  /**
   * Route this pedido (master plan step 15): `escolher` first asks the host's
   * picker, and a cancel routes nothing. The answer is toasted with its copy;
   * a route the backend wrote or found is registered with the host, so the next
   * hover shows the target's action whatever the list transport delivers.
   */
  async function rotear(escolher: boolean) {
    if (!frete) return;
    let escolha: string | null = null;
    if (escolher) {
      const preselecionado = await transportadoraPreSelecionada();
      escolha = await acao.escolherTransportadora({
        pedidoRotulo: pedido.numero?.trim() ? pedido.numero : null,
        alvos: alvosLi,
        preselecionado,
      });
      if (escolha === null) return;
    }
    const resultado = await rotearEtiquetaLi(lojaIntegradaClient, pedidoId, escolha);
    if (resultado.tipo === 'erro') {
      showErrorNotification({ title: 'Transportadora', message: resultado.mensagem });
      return;
    }
    if (resultado.tipo === 'recusado') {
      showCopyableNotification({
        title: 'Transportadora',
        message: resultado.mensagem,
        color: 'yellow',
      });
      return;
    }
    // The routing fields exactly as answered — a `null` option included: this
    // freight still names the Loja Integrada doc, so its option belongs to
    // that ref and never to the target (`aplicarRotaLi`).
    acao.registrarRota(pedidoId, {
      refAnterior: frete.integracaoFreteOuterRef,
      rota: resultado.rota,
    });
    showCopyableNotification({
      title: 'Transportadora',
      message: resultado.mensagem,
      color: 'green',
    });
  }

  if (action === 'none') return null;
  if (action === 'unsupported') {
    if (tipo != null && freightCapsFor(tipo).labelMode === 'externo') {
      return (
        <Anchor
          component={Link}
          href={'/despacho/checkout?pedido=' + encodeURIComponent(pedidoId)}
          size="xs"
        >
          Abrir checkout para NF-e e etiqueta
        </Anchor>
      );
    }
    // A pickup or recipient-paid carrier (`labelMode 'none'`) is not unsupported:
    // its label is the checkout's generic one. A row that shows it at all — a
    // pedido routed here from the Loja Integrada doc while the list copy still
    // names that doc — says so, instead of contradicting the routing toast.
    return (
      <Text size="xs" c="dimmed">
        {tipo != null && freightCapsFor(tipo).labelMode === 'none'
          ? 'A etiqueta deste frete é impressa no checkout.'
          : 'Emissão de etiqueta para esta transportadora ainda não suportada.'}
      </Text>
    );
  }
  if (action === 'quote-first') {
    return (
      <Text size="xs" c="dimmed">
        Cote e selecione um frete no pedido para comprar a etiqueta.
      </Text>
    );
  }

  if (action === 'rotear') {
    // FAIL CLOSED, like the fetch buttons: without the backend client there is
    // no route to ask, so neither button is live. The picker also waits for
    // its targets, and stays off when they could not be read — an empty list
    // would otherwise read as "no carrier exists".
    const semCliente = lojaIntegradaClient === null;
    return (
      <Stack gap="xs">
        {dialogosLocais}
        <Text size="xs" c="dimmed">
          Pedido da Loja Integrada sem transportadora definida.
        </Text>
        <Button
          size="xs"
          leftSection={<IconRoute size={14} />}
          onClick={() => iniciar('rotear', () => rotear(false))}
          loading={emAndamento === 'rotear'}
          disabled={semCliente || emAndamento !== null}
        >
          Definir transportadora
        </Button>
        <Button
          size="xs"
          variant="light"
          leftSection={<IconListDetails size={14} />}
          onClick={() => iniciar('escolher-transportadora', () => rotear(true))}
          loading={emAndamento === 'escolher-transportadora'}
          disabled={semCliente || carregandoAlvosLi || erroAlvosLi !== null || emAndamento !== null}
        >
          Escolher transportadora…
        </Button>
        {erroAlvosLi !== null && (
          <Text size="xs" c="red">
            Não foi possível carregar as transportadoras. Recarregue a página para escolher uma.
          </Text>
        )}
      </Stack>
    );
  }

  if (action === 'fetch-label') {
    // Legacy parity (`pedidoTableView.dart:1569-1602`): ZPL2 is the primary
    // entry, PDF the sub-action. The posted-risk confirm runs inside the
    // registry gates (via `ui.confirmRisk`), not here. The button text is
    // carrier-neutral on purpose — the ML e2e pins it.
    return (
      <Stack gap="xs">
        {dialogosLocais}
        <Button
          size="xs"
          leftSection={<IconPrinter size={14} />}
          onClick={() => iniciar('fetch-zpl2', () => runEmitirOuImprimir('zpl2'))}
          loading={emAndamento === 'fetch-zpl2'}
          disabled={!clienteDoFetchPresente || emAndamento !== null}
        >
          Imprimir Etiqueta Transporte (ZPL2)
        </Button>
        <Button
          size="xs"
          variant="light"
          leftSection={<IconPrinter size={14} />}
          onClick={() => iniciar('fetch-pdf', () => runEmitirOuImprimir('pdf'))}
          loading={emAndamento === 'fetch-pdf'}
          disabled={!clienteDoFetchPresente || emAndamento !== null}
        >
          Imprimir Etiqueta Transporte (PDF)
        </Button>
        {blocoTipo === INTEGRACAO_FRETE.mercadoLivre && (
          <MercadoLivreRastrearAction
            pedidoId={pedidoId}
            shipmentId={frete?.externalId}
            acoes={acao}
            size="xs"
          />
        )}
      </Stack>
    );
  }

  // The carrier-less generic label (motoboy/outros) — no buy step, no tracking,
  // rendered on demand from the pedido data via the shared registry (the same
  // path the checkout post-save uses). Both formats are offered, ZPL2 first, the
  // way the legacy row action ordered them (`pedidoTableView.dart:1582-1602`
  // registers zpl2 as the default and pdf as the sub-action) — except that in
  // legacy the ZPL2 entry never produced ZPL at all.
  if (action === 'imprimir' && isGenericLabel) {
    return (
      <Stack gap="xs">
        {needsPostedConfirm && (
          <Text size="xs" c="orange">
            Etiqueta já emitida — reimprimir pode duplicar a etiqueta.
          </Text>
        )}
        {dialogosLocais}
        <Button
          size="xs"
          leftSection={<IconPrinter size={14} />}
          onClick={() => iniciar('generico-zpl2', () => runEmitirOuImprimir('zpl2'))}
          loading={emAndamento === 'generico-zpl2'}
          disabled={emAndamento !== null}
        >
          Imprimir etiqueta (ZPL2)
        </Button>
        <Button
          size="xs"
          variant="light"
          leftSection={<IconPrinter size={14} />}
          onClick={() => iniciar('generico-pdf', () => runEmitirOuImprimir('pdf'))}
          loading={emAndamento === 'generico-pdf'}
          disabled={emAndamento !== null}
        >
          Imprimir etiqueta (PDF)
        </Button>
      </Stack>
    );
  }

  if (action === 'comprar') {
    return (
      <>
        {dialogosLocais}
        <Button
          size="xs"
          leftSection={<IconShoppingCart size={14} />}
          onClick={() =>
            iniciar('comprar', () =>
              acao.abrirCompra({ pedido, pedidoId, intFreteId, needsPostedConfirm }),
            )
          }
          loading={emAndamento === 'comprar'}
          disabled={!client || emAndamento !== null}
        >
          Comprar etiqueta
        </Button>
      </>
    );
  }

  // Gate the print behind the direction-mismatch confirm when needed, then the
  // Loja Integrada soft gate: this reprint calls the freight client directly,
  // so it never passes through the provider that would otherwise ask.
  async function onImprimir() {
    if (!(await confirmMismatch())) return;
    const conferencia = await conferirAntesDeImprimirLi({
      client: lojaIntegradaClient,
      pedidoId,
      pedido,
      ui: perguntasDeRisco,
      ato: 'reimpressao',
    });
    if (conferencia === 'cancelado') return;
    await run('imprimir');
  }

  const freteCancelado = frete?.estado === ESTADO_FRETE.cancelado;
  const botaoNovaEtiqueta = podeComprarNovaEtiqueta(tipo, pedido) ? (
    <Button
      size="xs"
      variant={freteCancelado ? 'filled' : 'subtle'}
      leftSection={<IconShoppingCart size={14} />}
      onClick={() =>
        iniciar('comprar-nova', () =>
          acao.abrirCompra({ pedido, pedidoId, intFreteId, needsPostedConfirm, recompra: true }),
        )
      }
      loading={emAndamento === 'comprar-nova'}
      disabled={!client || emAndamento !== null}
    >
      Comprar nova etiqueta…
    </Button>
  ) : null;

  // action === 'imprimir' && !isGenericLabel — a bought Melhor Envio label:
  // reprint + track, and buying another one while the goods are here.
  return (
    <Stack gap="xs">
      {freteCancelado && botaoNovaEtiqueta}
      {needsPostedConfirm && (
        <Text size="xs" c="orange">
          Etiqueta já emitida — reimprimir pode duplicar a etiqueta.
        </Text>
      )}
      {dialogosLocais}
      <Button
        size="xs"
        variant="light"
        leftSection={<IconPrinter size={14} />}
        onClick={() => iniciar('imprimir', onImprimir)}
        loading={emAndamento === 'imprimir'}
        disabled={!client || emAndamento !== null}
      >
        Imprimir etiqueta
      </Button>
      <Button
        size="xs"
        variant="light"
        leftSection={<IconTruckDelivery size={14} />}
        onClick={() => iniciar('rastrear', () => run('rastrear'))}
        loading={emAndamento === 'rastrear'}
        disabled={!client || emAndamento !== null}
      >
        Rastrear
      </Button>
      {!freteCancelado && botaoNovaEtiqueta}
    </Stack>
  );
}
