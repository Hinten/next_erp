'use client';

/**
 * Per-cell components for the Pedidos TableView's virtual columns.
 *
 * The NF column stays realtime — it reflects async state transitions (SEFAZ
 * replies authoring `estado` from the orchestrator) without a page refresh —
 * but its listener is GATED on the row being on screen and torn down once the
 * row scrolls away, so the list's page size is no longer its concurrent-
 * listener count. `useLatestNfe` owns that mechanism and documents why (#1216).
 *
 * The other cells read from the row or use one-shot cached reads. `FreteCell`
 * reads the checkout only when its HoverCard opens.
 */
import { type ReactNode, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { getDoc, getDocs, type DocumentReference, type Firestore } from 'firebase/firestore';
import { useQuery } from '@tanstack/react-query';
import {
  ESTADO_FRETE_LABELS,
  ESTADO_NFE,
  envioSemResposta,
  type EstadoNFe,
  type IntegracaoFrete,
  type IntegracaoTipo,
  type Pedido,
  TIPO_CLIENTE_LABELS,
  type TipoCliente,
  bloqueioDespachoAtivo,
  bloqueioFinalizarAtivo,
  ehFreteRoteado,
  freightCapsFor,
  nfeImprimivel,
  pedidoTotal,
} from '@delfrance/schemas';
import { coerceToMillis, microsToMillis } from '@delfrance/core/datetime';
import { formatReais } from '@delfrance/core/money';
import { formatCpfCnpj, normalizeDocumento } from '@delfrance/core/documents';
import {
  Alert,
  Anchor,
  Badge,
  Box,
  Button,
  Group,
  HoverCard,
  Loader,
  type MantineColor,
  Skeleton,
  Stack,
  Text,
  Tooltip,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconArrowBackUp,
  IconBan,
  IconCheck,
  IconClockCheck,
  IconExternalLink,
  IconFileDownload,
  IconFileText,
  IconPencil,
} from '@tabler/icons-react';

import { CopyIconButton } from '@/components/CopyIconButton';
import { latestCheckoutQuery } from '@/lib/checkout/queries';
import { dereferenceOuterRef } from '@/lib/data/dereferenceOuterRef';
import { refDeClienteOuNull } from '@/lib/data/readClienteByRef';
import { resolveClienteDisplay } from '@/lib/clientes/clienteDisplay';
import { pedidosDoClienteHref } from '@/lib/clientes/pedidosDoCliente';
import type { IntegracaoLookup } from './integracaoLookup';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { cadastroClienteRejeicao } from '@/lib/nfe/contextoRejeicao';
import type { DestinatarioNFe } from '@/lib/nfe/destinatarioNFe';
import { downloadNfeXml, selectNfeXml } from '@/lib/nfe/downloadXml';
import { COR_ENVIO_SEM_RESPOSTA, rotuloEstadoNfe } from '@/lib/nfe/envioSemResposta';
import { orientacaoRejeicaoNFe, rejeicaoPrecisaContexto } from '@/lib/nfe/errors';
import { DanfeMenu } from '@/components/DanfeMenu';
import { IntegracaoBadge } from '@/components/IntegracaoBadge';
import { DIRECAO, type Direcao } from './direcao';
import { EtiquetaRowAction } from './EtiquetaRowAction';
import { useLatestNfe } from './useLatestNfe';
import {
  clienteQueryKey,
  intFreteTipoQueryKey,
  readClienteByRef,
  usePedidoRowReads,
} from './rowReadPrefetch';

const DASH = '—';

/**
 * Pretty-print a microsecond-since-epoch value as a Brazilian date+time.
 * Returns `DASH` when null/undefined.
 */
function formatMicros(us: number | null | undefined): string {
  if (us == null) return DASH;
  return new Date(microsToMillis(us)).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/* -------------------------------------------------------------------------- */
/*                                  NFCell                                    */
/*                                                                            */
/*  Renders a colored badge for the latest doc in `pedidos/{pedidoId}/nfev4`  */
/*  (ordered by `ultima_modificacao` desc, limit 1 — see `useLatestNfe`, which */
/*  owns the query and its viewport gate). Hovering the badge opens a          */
/*  HoverCard with the Estado, cStat, xMotivo, Número, Chave and Erro fields — */
/*  each copyable via an icon button when present. A cStat that needs context */
/*  (805, #852) adds the operator guidance right under Estado.                */
/* -------------------------------------------------------------------------- */

const NFE_STATE_COLOR: Record<EstadoNFe, MantineColor> = {
  [ESTADO_NFE.gerado]: 'gray',
  [ESTADO_NFE.enviando]: 'yellow',
  [ESTADO_NFE.aguardandoResposta]: 'yellow',
  [ESTADO_NFE.processamentoCompleto]: 'blue',
  [ESTADO_NFE.processamentoCancelado]: 'gray',
  [ESTADO_NFE.aprovada]: 'green',
  [ESTADO_NFE.epecAprovado]: 'green',
  [ESTADO_NFE.rejeitada]: 'red',
  [ESTADO_NFE.cancelada]: 'gray',
  [ESTADO_NFE.numeracaoInutilizada]: 'gray',
  [ESTADO_NFE.error]: 'red',
};

export function NFCell({
  pedidoId,
  clientePedidoOuterRef,
}: {
  pedidoId: string;
  /**
   * The pedido's cliente — only the cStat 805 guidance reads it, to name the
   * cliente and link its cadastro. OPTIONAL: without it the guidance still
   * renders, as "o cliente deste pedido" with no link. `PedidosListView`
   * passes it (pinned by `PedidosListView.columns.test.ts`).
   */
  clientePedidoOuterRef?: Pedido['clientePedidoOuterRef'] | null;
}) {
  const { ref, status, badge: latest, doc, latestId } = useLatestNfe(pedidoId);
  const router = useRouter();

  // EVERY branch renders through this wrapper. The IntersectionObserver needs a
  // non-zero box BEFORE any data exists, so an unresolved cell must still hold
  // the badge's space instead of collapsing — a zero-height target never
  // intersects, and the row would stay unsubscribed forever.
  const wrap = (children: ReactNode) => (
    <Box ref={ref} display="inline-block" mih={20} miw={70}>
      {children}
    </Box>
  );

  // `idle` (not subscribed, nothing remembered) and `loading` are both "we do
  // not know yet" — never the dash below, which asserts the pedido HAS no NF-e.
  if (status !== 'ready') return wrap(<Skeleton height={20} width={70} />);
  if (!latest) return wrap(<Text c="dimmed">{DASH}</Text>);
  // Only an authorized NF-e can be cancelled (110111) or corrected (CC-e, 110110).
  const isAprovada = latest.estado === ESTADO_NFE.aprovada;
  // A DANFE can be printed for an authorized NF-e, a cancelada one (it
  // retains its procNFe and prints with a CANCELADO overlay) and an
  // EPEC-approved one that holds its EPEC protocol (plain-paper DANFE with the
  // EPEC protocolo box) — same set the per-NF-e screen + the
  // danfeArtifactService allow. An EPEC registered by an earlier send whose
  // protocol was never recovered (#1675) has none, and apps/nfe refuses its
  // DANFE until the pós-EPEC transmission; the menu only renders with the live
  // `doc` anyway.
  const canPrintDanfe =
    isAprovada || latest.estado === ESTADO_NFE.cancelada || (doc != null && nfeImprimivel(doc));
  // The XML download reads straight from the nfev4 doc (no HTTP round-trip),
  // so it's available whenever any XML has been persisted — authorized,
  // EPEC, or the signed pre-transmission anchor.
  //
  // ⚠️ `doc` is the LIVE document and is undefined for a memo-backed render
  // (`useLatestNfe`). Every action below hangs off it rather than off the badge:
  // handing the operator a remembered `procNFe` would serve a stale fiscal
  // document, and `xml_assinado` is nulled by the same write that persists
  // `xml_nfe_proc`, so a remembered copy can disagree about which XML exists.
  const hasXml = doc != null && selectNfeXml(doc) != null;
  // A send SEFAZ never answered reads "Sem resposta da SEFAZ" in orange, not
  // "Enviando" in yellow: nothing is in progress, it waits for the operator to
  // re-send (`envioSemResposta`). Its `error` row below carries the guidance.
  const semResposta = envioSemResposta(latest);
  const color = semResposta ? COR_ENVIO_SEM_RESPOSTA : (NFE_STATE_COLOR[latest.estado] ?? 'gray');
  const label = rotuloEstadoNfe(latest);
  // tpEmis === 1 is the normal (SEFAZ síncrono) path. Anything else
  // (4 EPEC, 6 SVC-AN, 7 SVC-RS, 2/5 FS) is a contingência variant — use
  // the outline variant so the operator can tell at a glance.
  const variant = latest.tpEmis !== 1 ? 'outline' : 'light';
  const hasCStatMsg = latest.cStat != null && latest.xMotivo != null;
  const messageCopyValue =
    latest.error ?? (hasCStatMsg ? `${latest.cStat} - ${latest.xMotivo}` : null);
  return wrap(
    <HoverCard
      withinPortal
      shadow="md"
      openDelay={150}
      closeDelay={600}
      position="bottom-start"
      width={360}
    >
      <HoverCard.Target>
        <Badge variant={variant} color={color} style={{ cursor: 'help' }} tabIndex={0}>
          {label}
        </Badge>
      </HoverCard.Target>
      <HoverCard.Dropdown>
        {/* Dropdown content is portaled but React-bubbles to the row's
            onClick — stop it so the copy/cancelar controls don't navigate. */}
        <Stack gap="xs" onClick={(e) => e.stopPropagation()}>
          <Group gap="xs" wrap="nowrap">
            <Text size="sm" fw={500}>
              Estado:
            </Text>
            <Text size="sm">{label}</Text>
          </Group>

          {/* Guidance ABOVE the raw cStat/xMotivo rows, which stay: SEFAZ's own
              words remain on screen and copyable. */}
          {rejeicaoPrecisaContexto(latest.cStat) && (
            <OrientacaoRejeicaoCliente
              cStat={latest.cStat}
              destinatario={latest.destinatario}
              clientePedidoOuterRef={clientePedidoOuterRef ?? null}
            />
          )}

          {latest.cStat != null && (
            <Group gap="xs" wrap="nowrap">
              <Text size="sm" fw={500}>
                cStat:
              </Text>
              <Text size="sm">{latest.cStat}</Text>
            </Group>
          )}

          {latest.xMotivo != null && (
            <Group gap="xs" wrap="nowrap" align="flex-start">
              <Text size="sm" fw={500} style={{ flexShrink: 0 }}>
                xMotivo:
              </Text>
              <Text size="sm" style={{ wordBreak: 'break-word' }}>
                {latest.xMotivo}
              </Text>
            </Group>
          )}

          <Group gap="xs" wrap="nowrap" justify="space-between">
            <Group gap="xs" wrap="nowrap">
              <Text size="sm" fw={500}>
                Número:
              </Text>
              <Text size="sm">{latest.numeracao}</Text>
            </Group>
            <CopyIconButton value={String(latest.numeracao)} label="Copiar número" />
          </Group>

          {latest.chave != null && (
            <Group gap="xs" wrap="nowrap" justify="space-between" align="center">
              <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
                <Text size="sm" fw={500} style={{ flexShrink: 0 }}>
                  Chave:
                </Text>
                <Text ff="monospace" size="xs" truncate style={{ minWidth: 0 }}>
                  {latest.chave}
                </Text>
              </Group>
              <CopyIconButton value={latest.chave} label="Copiar chave" />
            </Group>
          )}

          {messageCopyValue != null && (
            <Group gap="xs" wrap="nowrap" justify="space-between" align="flex-start">
              <Group gap="xs" wrap="nowrap" align="flex-start" style={{ minWidth: 0 }}>
                <Text size="sm" fw={500} style={{ flexShrink: 0 }}>
                  {latest.error != null ? 'Erro:' : 'Mensagem:'}
                </Text>
                <Text size="sm" style={{ wordBreak: 'break-word' }}>
                  {messageCopyValue}
                </Text>
              </Group>
              <CopyIconButton value={messageCopyValue} label="Copiar mensagem" />
            </Group>
          )}

          {doc != null && latestId && (canPrintDanfe || hasXml) && (
            <Group gap="xs" mt="xs">
              {/* Keep the format list inside the card so hovering it keeps the card open. */}
              {canPrintDanfe && (
                <DanfeMenu pedidoId={pedidoId} nfeId={latestId} withinPortal={false} />
              )}
              {hasXml && (
                <Button
                  color="gray"
                  variant="light"
                  size="xs"
                  leftSection={<IconFileDownload size={14} />}
                  onClick={(e) => {
                    // Stop the row's navigate-onClick; download the XML
                    // straight from the doc already in hand.
                    e.stopPropagation();
                    downloadNfeXml(doc);
                  }}
                >
                  Baixar XML
                </Button>
              )}
              {isAprovada && (
                <>
                  <Button
                    color="blue"
                    variant="light"
                    size="xs"
                    leftSection={<IconFileText size={14} />}
                    onClick={(e) => {
                      // Stop the row's navigate-onClick; go straight to this NF-e's
                      // carta de correção screen (form + history of CC-e).
                      e.stopPropagation();
                      router.push(`/pedidos/${pedidoId}/nfe/${latestId}/carta-correcao`);
                    }}
                  >
                    Carta de correção
                  </Button>
                  <Button
                    color="red"
                    variant="light"
                    size="xs"
                    leftSection={<IconBan size={14} />}
                    onClick={(e) => {
                      // Stop the row's navigate-onClick; go to the per-NF-e screen
                      // (communication history + cancelamento form).
                      e.stopPropagation();
                      router.push(`/pedidos/${pedidoId}/nfe`);
                    }}
                  >
                    Cancelar NF-e
                  </Button>
                </>
              )}
            </Group>
          )}
        </Stack>
      </HoverCard.Dropdown>
    </HoverCard>,
  );
}

/**
 * The cStat 805 guidance inside NFCell's HoverCard (#852): the same pure
 * `orientacaoRejeicaoNFe` the toasts and the lote dialog call, fed by the
 * badge's `destinatario` (what was SENT, from the signed XML) and the cliente
 * cadastro (what it says NOW). Renders nothing when the mapping has no guidance
 * — e.g. an 805 whose XML did not carry `indIEDest=2`.
 *
 * Mounts only while an 805 badge's dropdown is open (Mantine mounts dropdown
 * children on open), so the cliente read below costs one `getDoc` per
 * hover-open of an 805 row, and nothing on any other row.
 */
function OrientacaoRejeicaoCliente({
  cStat,
  destinatario,
  clientePedidoOuterRef,
}: {
  readonly cStat: string | null;
  readonly destinatario: DestinatarioNFe | null;
  readonly clientePedidoOuterRef: Pedido['clientePedidoOuterRef'] | null;
}) {
  const db = getFirebaseFirestore();
  const rowReads = usePedidoRowReads();
  // Only a ref INTO `clientes` names the cadastro `/clientes/{id}` opens — the
  // same id under another collection is a different document. Anything else
  // (absent, malformed, foreign) is "o cliente deste pedido" with no link, and
  // reads nothing. Total: the dereference never throws in render (#1656).
  const ref = useMemo(
    () => refDeClienteOuNull(db, clientePedidoOuterRef),
    [db, clientePedidoOuterRef],
  ) as DocumentReference<ClienteDoc> | null;
  const path = ref?.path ?? null;

  const { data, isError } = useQuery<ClienteDoc | null>({
    // ⚠️ The SAME key and reader as `ClienteCell` — one provenance (#1303).
    queryKey: clienteQueryKey(path ?? ''),
    queryFn: async () => (ref ? readClienteByRef<ClienteDoc>(db, ref) : null),
    enabled: !!ref && rowReads === 'settled',
    // ⚠️ 0, not ClienteCell's 5 min: the guidance switches to "Cadastro do
    // cliente já alterado" once the cadastro stops declaring ISENTO, and a
    // cadastro fixed a minute ago must show it. Each hover-open of an 805 badge
    // re-reads the cliente, which also refreshes ClienteCell's shared entry.
    staleTime: 0,
  });

  // Unknown while loading or on error — the mapping then keeps the fix-it text,
  // which is true either way. Re-checked field by field: the shared key can hold
  // a RAW soft-read document, and a non-string `ie` would throw in `normalizarIe`.
  const cadastro = !isError && data ? cadastroClienteRejeicao(data) : null;
  const orientacao = orientacaoRejeicaoNFe(cStat, {
    destinatario,
    cliente: ref ? { id: ref.id, cadastro } : null,
  });
  if (orientacao == null) return null;
  return (
    <Alert color={orientacao.cor} title={orientacao.titulo} p="xs">
      <Stack gap={4}>
        <Text size="xs">{orientacao.texto}</Text>
        {/* No stopPropagation of its own: the dropdown's Stack already stops the
            row click for everything inside it. */}
        {orientacao.link && (
          <Anchor component={Link} href={orientacao.link.href} size="xs">
            {orientacao.link.label}
          </Anchor>
        )}
      </Stack>
    </Alert>
  );
}

/* -------------------------------------------------------------------------- */
/*                                ClienteCell                                 */
/*                                                                            */
/*  Dereferences pedido.clientePedidoOuterRef and reads the cliente doc once  */
/*  (one-shot `getDoc`, cached by TanStack Query and Firestore's in-memory    */
/*  cache). Cliente data rarely changes within a pedido row's lifecycle, so   */
/*  no live listener is justified — multiple rows referencing the same       */
/*  cliente share the cached fetch.                                           */
/*                                                                            */
/*  Hovering the name opens a HoverCard with the CPF/CNPJ (copyable) and      */
/*  links to the cadastro and to the cliente's orders. It shows only what the */
/*  cell has already read, so opening it costs no Firestore read.             */
/* -------------------------------------------------------------------------- */

/**
 * The cliente fields read under `clienteQueryKey` — by `ClienteCell` and by
 * NFCell's `OrientacaoRejeicaoCliente` (which also needs `ie`, #852).
 */
interface ClienteDoc {
  readonly nome?: string | null;
  readonly cpf_cnpj?: string | null;
  readonly tipo?: TipoCliente | null;
  readonly ie?: string | null;
}

export function ClienteCell({ pedido, direcao }: { pedido: Pedido; direcao: Direcao }) {
  const db = getFirebaseFirestore();
  const rowReads = usePedidoRowReads();
  // ⚠️ Through the cliente gate, not the bare dereference: a ref into ANOTHER
  // collection would link `/clientes/{id}` to a different cadastro and read a
  // foreign doc under the shared key (#1656). Null here = no read, no link.
  const ref = useMemo(
    () => refDeClienteOuNull(db, pedido.clientePedidoOuterRef),
    [db, pedido.clientePedidoOuterRef],
  ) as DocumentReference<ClienteDoc> | null;
  const path = ref?.path ?? null;

  const { data, isLoading, isError } = useQuery<ClienteDoc | null>({
    queryKey: clienteQueryKey(path ?? ''),
    // ⚠️ The SHARED reader, matching how `rowReadPrefetch` batch-reads the same
    // documents. Every consumer of `clienteQueryKey` must fill it with the same
    // provenance: a converter-parsed document and a raw `snap.data()` differ
    // wherever the schema has a `.default()`, and seeding one into a key the
    // other reads is how #1303 broke `pedidos-etiqueta-ml` on the int_frete side.
    queryFn: async () => (ref ? readClienteByRef<ClienteDoc>(db, ref) : null),
    // Wait for the page-level batch to seed this key, then read whatever it
    // did not cover. `rowReads` is `'settled'` outside the provider and after
    // PREFETCH_MAX_WAIT_MS regardless, so this can only ever DELAY the read
    // briefly — never withhold it.
    enabled: !!ref && rowReads === 'settled',
    staleTime: 5 * 60 * 1000,
  });

  const display = resolveClienteDisplay({
    hasReference: pedido.clientePedidoOuterRef != null,
    recognized: ref != null,
    data,
    isLoading,
    isError,
  });
  if (display.status === 'loading') return <Skeleton height={20} width={120} />;
  if (display.status === 'unrecognized') {
    return (
      <Tooltip
        label="A referência de cliente deste pedido não aponta para um cadastro de cliente."
        withinPortal
      >
        <Text c="dimmed">{display.label}</Text>
      </Tooltip>
    );
  }
  if (display.status !== 'found' || !ref) return <Text c="dimmed">{display.label}</Text>;
  const nome = display.label;
  const cpfCnpj = data?.cpf_cnpj ? formatCpfCnpj(data.cpf_cnpj) : null;
  const tipoLabel = data?.tipo ? TIPO_CLIENTE_LABELS[data.tipo] : null;
  const { listPath, verPedidosClienteLabel } = DIRECAO[direcao];
  return (
    <HoverCard
      withinPortal
      withArrow
      radius="md"
      shadow="md"
      openDelay={150}
      // NFCell's delay, not FreteCell's 100: a long nome wraps, so the way from it to the
      // card's buttons crosses the empty side of the cell and the card closed first.
      closeDelay={600}
      position="bottom-start"
    >
      <HoverCard.Target>
        <Anchor
          component={Link}
          href={`/clientes/${ref.id}`}
          // Stop the row's onClick (which navigates to the pedido detail page)
          // from firing when the user clicks the cliente link.
          onClick={(e) => e.stopPropagation()}
          underline="hover"
          c="inherit"
        >
          {nome}
        </Anchor>
      </HoverCard.Target>
      <HoverCard.Dropdown>
        {/* Portaled but React-bubbles to the row onClick — stop it so the
            controls don't navigate to the pedido detail. */}
        <Stack gap="xs" onClick={(e) => e.stopPropagation()}>
          <Text size="sm" fw={500}>
            {nome}
          </Text>
          {data?.cpf_cnpj && cpfCnpj ? (
            <Group gap="xs" wrap="nowrap" justify="space-between">
              <Text size="sm">
                <Text span fw={500}>
                  {tipoLabel ?? 'CPF/CNPJ'}:
                </Text>{' '}
                {cpfCnpj}
              </Text>
              {/* Without punctuation, but never digits-only: a CNPJ may hold letters. */}
              <CopyIconButton value={normalizeDocumento(data.cpf_cnpj)} label="Copiar CPF/CNPJ" />
            </Group>
          ) : (
            tipoLabel && <Text size="sm">{tipoLabel}</Text>
          )}
          <Group gap="xs" wrap="nowrap">
            <Button
              component={Link}
              href={`/clientes/${ref.id}`}
              prefetch={false}
              variant="light"
              size="xs"
              leftSection={<IconPencil size={14} />}
            >
              Editar cliente
            </Button>
            {/* A new tab keeps the current list, and is what makes the filter
                apply at all — see `pedidosDoClienteHref`. */}
            <Button
              component={Link}
              href={pedidosDoClienteHref(listPath, ref.id)}
              prefetch={false}
              target="_blank"
              rel="noopener noreferrer"
              variant="light"
              color="gray"
              size="xs"
              leftSection={<IconExternalLink size={14} />}
            >
              {verPedidosClienteLabel}
            </Button>
          </Group>
        </Stack>
      </HoverCard.Dropdown>
    </HoverCard>
  );
}

/* -------------------------------------------------------------------------- */
/*                               IntegracaoCell                               */
/*                                                                            */
/*  The pedido's canal de venda. Takes the lookup as a PROP rather than       */
/*  calling `useIntegracoes` itself: the list resolves it once for the whole  */
/*  page and hands the same map to every row, so the column costs one extra   */
/*  projected scalar and ZERO extra Firestore reads. Mirrors                  */
/*  `ProdutoIntegracoesCell` on /produtos.                                    */
/* -------------------------------------------------------------------------- */

export function IntegracaoCell({ pedido, lookup }: { pedido: Pedido; lookup: IntegracaoLookup }) {
  const db = getFirebaseFirestore();
  const id = useMemo(
    // ⚠️ Through the deref helper, never `split('/').pop()` — that is what
    // tolerates the legacy ref shapes the imported corpus carries.
    () => dereferenceOuterRef(db, pedido.integracaoPedidoOuterRef)?.id ?? null,
    [db, pedido.integracaoPedidoOuterRef],
  );

  if (id === null) return <Text c="dimmed">{DASH}</Text>;

  // ⚠️ An empty `byId` means three different things — still loading, the read
  // was denied, or the collection really is empty — and a renderer that cannot
  // tell them apart reports a system problem as a data problem. Branch on the
  // status first (`useIntegracoes`' own docstring says so).
  if (lookup.status === 'pending') {
    // Badge-sized, so the column does not reflow when the lookup lands.
    return <Skeleton h={20} w={72} radius="xl" />;
  }
  if (lookup.status === 'error') {
    return (
      <Tooltip label="Não foi possível carregar os canais de venda." withArrow>
        <Badge size="sm" variant="light" color="gray">
          indisponível
        </Badge>
      </Tooltip>
    );
  }

  const integracao = lookup.byId.get(id);
  if (!integracao) {
    return (
      <Tooltip label={`Integração não encontrada (${id})`} withArrow>
        <Badge size="sm" variant="light" color="gray">
          desconhecida
        </Badge>
      </Tooltip>
    );
  }

  return (
    <IntegracaoBadge
      nome={integracao.nome}
      tipo={integracao.tipo as IntegracaoTipo}
      cor={integracao.cor}
    />
  );
}

/* -------------------------------------------------------------------------- */
/*                                  VlrCell                                   */
/*                                                                            */
/*  Uses the cached `valorCobrado` if set; falls back to a fresh              */
/*  `pedidoTotal(pedido)` over the itens record.                              */
/* -------------------------------------------------------------------------- */

export function VlrCell({ pedido }: { pedido: Pedido }) {
  const value = pedido.valorCobrado ?? pedidoTotal(pedido);
  if (value === 0 && pedido.valorCobrado == null) {
    return <Text c="dimmed">{DASH}</Text>;
  }
  return <Text fw={500}>{formatReais(value)}</Text>;
}

/* -------------------------------------------------------------------------- */
/*                               ExpedicaoCell                                */
/*                                                                            */
/*  Reads pedido.freteInicial?.prazoDespacho (ms since epoch).                */
/* -------------------------------------------------------------------------- */

export function ExpedicaoCell({ pedido }: { pedido: Pedido }) {
  return <Text>{formatMicros(pedido.freteInicial?.prazoDespacho)}</Text>;
}

/* -------------------------------------------------------------------------- */
/*                                 FreteCell                                  */
/*                                                                            */
/*  The status opens a HoverCard with tracking, deadline, checkout date and    */
/*  label actions as available.                                               */
/* -------------------------------------------------------------------------- */

export function FreteCell({ pedido, pedidoId }: { pedido: Pedido; pedidoId: string }) {
  const db = getFirebaseFirestore();
  const frete = pedido.freteInicial;

  // A generic-label tipo (motoboy/outros) has no denormalized marker on
  // `freteInicial` the way `externalOptionIntegracao` marks a fetch-label
  // marketplace frete — its tipo lives only on the `int_frete` doc. Resolve
  // it the same way `EtiquetaRowAction` does; the query is cached and keyed
  // by the int_frete path, so rows sharing an integração (and this cell's
  // own later mount of `EtiquetaRowAction`) share one read.
  const intRef = useMemo(
    () => dereferenceOuterRef(db, frete?.integracaoFreteOuterRef) as DocumentReference | null,
    [db, frete?.integracaoFreteOuterRef],
  );
  // A bought label, a selected quote or a fetch-label marketplace frete
  // already answers `hasEtiquetaAction` without knowing the tipo — skip the
  // int_frete read entirely for those rows (most of a page of already-bought
  // ME/ML pedidos never needs it).
  const canFetchLabel =
    frete?.externalOptionIntegracao != null &&
    freightCapsFor(frete.externalOptionIntegracao).canFetchLabel;
  const knownEtiquetaAction =
    frete?.printLabelId != null || frete?.externalOptionId != null || canFetchLabel;
  const { data: intTipo } = useQuery<IntegracaoFrete | null>({
    queryKey: intFreteTipoQueryKey(intRef?.path ?? ''),
    // NOT batch-gated: `int_frete` is deliberately left out of the page-level
    // prefetch (see `intFreteTipoQueryKey`), so there is nothing to wait for.
    enabled: intRef != null && !knownEtiquetaAction,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const snap = await getDoc(intRef!);
      return snap.exists() ? ((snap.data() as { tipo?: IntegracaoFrete }).tipo ?? null) : null;
    },
  });

  if (!frete?.estado) return <Text c="dimmed">{DASH}</Text>;
  const { estado } = frete;
  const label = ESTADO_FRETE_LABELS[estado] ?? estado;

  // Show the label actions when there's something to act on — a bought
  // label (reprint/track), a selected quote (buy), a fetch-label marketplace
  // frete (real ML pedidos carry NEITHER printLabelId nor externalOptionId —
  // only externalOptionIntegracao identifies them), a generic-label tipo
  // (its on-demand PDF needs no prior state), or a ROUTER doc (a Loja
  // Integrada pedido not routed to a carrier yet: its routing action needs no
  // prior state either).
  const isGenericLabel = intTipo != null && freightCapsFor(intTipo).labelMode === 'generic';
  const hasEtiquetaAction = knownEtiquetaAction || isGenericLabel || ehFreteRoteado(intTipo);
  const hasFreteDetails = !!frete.codRastreio || frete.prazoDespacho != null || hasEtiquetaAction;

  return (
    <HoverCard
      withinPortal
      withArrow
      radius="md"
      shadow="md"
      openDelay={150}
      closeDelay={100}
      position="bottom-start"
    >
      <HoverCard.Target>
        <Box component="span" display="inline-flex" style={{ cursor: 'help' }} tabIndex={0}>
          {hasEtiquetaAction ? (
            <Badge component="span" variant="light" color="gray">
              {label}
            </Badge>
          ) : (
            <Text component="span">{label}</Text>
          )}
        </Box>
      </HoverCard.Target>
      <HoverCard.Dropdown>
        {/* Portaled but React-bubbles to the row onClick — stop it so the
            controls don't navigate to the pedido detail. */}
        <Stack gap="xs" onClick={(e) => e.stopPropagation()}>
          {frete.codRastreio && (
            <Group gap="xs" wrap="nowrap" justify="space-between">
              <Text size="sm">
                <Text span fw={500}>
                  Rastreio:
                </Text>{' '}
                {frete.codRastreio}
              </Text>
              <CopyIconButton value={frete.codRastreio} label="Copiar rastreio" />
            </Group>
          )}
          {frete.prazoDespacho != null && (
            <Text size="sm">
              <Text span fw={500}>
                Prazo:
              </Text>{' '}
              {formatMicros(frete.prazoDespacho)}
            </Text>
          )}
          <FreteCheckoutRow db={db} pedidoId={pedidoId} showEmpty={!hasFreteDetails} />
          {hasEtiquetaAction && <EtiquetaRowAction pedido={pedido} pedidoId={pedidoId} />}
        </Stack>
      </HoverCard.Dropdown>
    </HoverCard>
  );
}

function FreteCheckoutRow({
  db,
  pedidoId,
  showEmpty,
}: {
  db: Firestore;
  pedidoId: string;
  showEmpty: boolean;
}) {
  // The dropdown mounts on open, so table renders never start a checkout read.
  const {
    data: timestamp,
    isFetching,
    isError,
  } = useQuery({
    queryKey: ['pedido-frete-checkout', pedidoId],
    staleTime: (query) => (query.state.data == null ? 0 : 30_000),
    queryFn: async () => {
      const snapshot = await getDocs(latestCheckoutQuery(db, pedidoId));
      // Soft reads can return a raw legacy document when another field fails validation.
      const millis = coerceToMillis(snapshot.docs[0]?.data().timestamp);
      return millis != null && Number.isFinite(new Date(millis).getTime()) ? millis : null;
    },
  });

  if (timestamp == null && !isFetching && !isError && !showEmpty) return null;

  const checkoutDate = timestamp != null ? new Date(timestamp) : null;
  return (
    <Group gap="xs" wrap="nowrap" mih={36}>
      <IconClockCheck size={16} aria-hidden color="var(--mantine-color-dimmed)" />
      <Stack gap={2}>
        <Text size="xs" fw={500} c="dimmed">
          Checkout
        </Text>
        {checkoutDate ? (
          <Text component="time" dateTime={checkoutDate.toISOString()} size="sm">
            {checkoutDate.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
          </Text>
        ) : isFetching ? (
          <Loader size="xs" role="status" aria-label="Carregando data do checkout" />
        ) : (
          <Text size="xs" c="dimmed">
            {isError ? 'Não foi possível carregar o checkout.' : 'Nenhum checkout registrado.'}
          </Text>
        )}
      </Stack>
    </Group>
  );
}

/* -------------------------------------------------------------------------- */
/*                                CriacaoCell                                 */
/* -------------------------------------------------------------------------- */

export function CriacaoCell({ pedido }: { pedido: Pedido }) {
  return <Text>{formatMicros(pedido.timestamp)}</Text>;
}

/* -------------------------------------------------------------------------- */
/*                                  ImpCell                                   */
/*                                                                            */
/*  "Printed yes/no" indicator. Shows a check icon with the print             */
/*  timestamp in a Tooltip when `pedido.dtImpressao` is set; empty otherwise. */
/* -------------------------------------------------------------------------- */

export function ImpCell({ pedido }: { pedido: Pedido }) {
  if (pedido.dtImpressao == null) return null;
  return (
    <Tooltip label={formatMicros(pedido.dtImpressao)} withinPortal>
      <IconCheck size={18} color="var(--mantine-color-teal-6)" aria-label="Impresso" />
    </Tooltip>
  );
}

/* -------------------------------------------------------------------------- */
/*                                DisputaCell                                 */
/*                                                                            */
/*  Marketplace dispute / devolução marker (#1322).                           */
/*                                                                            */
/*  ⚠️ This column exists because every OTHER cell in the row looks healthy.  */
/*  ML keeps the order `paid` for the whole mediation, so "Pagamento" reads    */
/*  Pago, the cliente resolves, the frete is fine — and an operator picking    */
/*  orders to ship from this list has no signal at all that the money is       */
/*  about to be refunded. Reads two scalars already on the pedido doc: no      */
/*  extra read, no index.                                                     */
/* -------------------------------------------------------------------------- */

export function DisputaCell({ pedido }: { pedido: Pedido }) {
  const { disputaAbertaEm, devolucaoAbertaEm } = pedido;
  if (disputaAbertaEm == null && devolucaoAbertaEm == null) return null;

  // Both open → the dispute wins the icon, since it is the one that blocks
  // dispatch, which is the decision being made on this screen.
  const devolucaoApenas = disputaAbertaEm == null;
  const desde = formatMicros(disputaAbertaEm ?? devolucaoAbertaEm);
  const label = devolucaoApenas
    ? `Devolução em andamento desde ${desde}`
    : `Reclamação aberta desde ${desde}`;
  // A released block is still worth showing — the claim is open, an operator
  // just decided to proceed — but it must not read as "stop", so it goes grey.
  const liberado = !bloqueioDespachoAtivo(pedido) && !bloqueioFinalizarAtivo(pedido);

  return (
    <Tooltip label={liberado ? `${label} (bloqueios liberados)` : label} withinPortal>
      {devolucaoApenas ? (
        <IconArrowBackUp
          size={18}
          color={liberado ? 'var(--mantine-color-gray-5)' : 'var(--mantine-color-orange-6)'}
          aria-label={label}
        />
      ) : (
        <IconAlertTriangle
          size={18}
          color={liberado ? 'var(--mantine-color-gray-5)' : 'var(--mantine-color-orange-6)'}
          aria-label={label}
        />
      )}
    </Tooltip>
  );
}
