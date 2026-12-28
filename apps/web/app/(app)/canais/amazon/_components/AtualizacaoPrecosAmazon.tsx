'use client';

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Checkbox,
  CloseButton,
  Group,
  Loader,
  Modal,
  Stack,
  Text,
} from '@mantine/core';
import { FirebaseError } from 'firebase/app';
import { PERM } from '@delfrance/auth';
import {
  ESTADO_VEZ_FEED_AMAZON,
  FASE_EXECUCAO_PRECO_AMAZON,
  type FaseExecucaoPrecoAmazon,
  type ResumoExecucaoPrecoAmazon,
} from '@delfrance/schemas';

import { RetryAlert } from '@/components/feedback/RetryAlert';
import { useAmazonClient } from '@/lib/amazon/client';
import { AmazonBackendError, AmazonRedeError } from '@/lib/amazon/erros';
import {
  AVISO_EXECUCAO_PRECO_EXISTENTE_AMAZON,
  AVISO_EXECUCAO_PRECO_SUBSTITUIDA_AMAZON,
  JANELA_RETOMADA_PRECO_AMAZON_MS,
  MENSAGEM_CANCELAMENTO_FALHOU_PRECO_AMAZON,
  MENSAGEM_INICIO_FALHOU_PRECO_AMAZON,
  MENSAGEM_PRECOS_CHAMADAS_DESLIGADAS_AMAZON,
  ROTULO_DECISAO_EXECUCAO_PRECO_AMAZON,
  ROTULO_ESTADO_FEED_PRECO_AMAZON,
  ROTULO_ESTADO_LOTE_PRECO_AMAZON,
  ROTULO_FASE_EXECUCAO_PRECO_AMAZON,
  ROTULO_MOTIVO_FIM_EXECUCAO_PRECO_AMAZON,
  avisoDoCancelamentoPrecoAmazon,
  bloqueioDoInicioPrecoAmazon,
  descreverFalhaCancelamentoPrecoAmazon,
  descreverFalhaStatusPrecoAmazon,
  desfechoDaFalhaAoIniciarPrecoAmazon,
  ehChamadasDesligadasAmazon,
  faseVivaPrecoAmazon,
  intervaloStatusPrecoAmazon,
  lerAmostraReducaoPrecoAmazon,
  podeConfirmarReducaoEmMassa,
  podeOferecerCancelar,
} from '@/lib/amazon/execucaoPreco';
import { usePermission } from '@/lib/auth';
import { formatarInstanteJob } from '@/lib/marketplace/contaJobs/cadencia';
import type { ContaRef } from '@/lib/marketplace/contaJobs/types';
import { queryRetry } from '@/lib/query/queryRetry';

/**
 * The rail action's request to open a conta's start dialog. A NEW object per
 * click — the card compares identities — so the same conta clicked twice is two
 * requests, and each one opens a freshly re-armed dialog.
 */
export interface PedidoInicioPrecoAmazon {
  readonly contaId: string;
  /** Counts the clicks; only for reading a request in a debugger or a test. */
  readonly seq: number;
}

export interface AtualizacaoPrecosAmazonProps {
  readonly conta: ContaRef;
  /** The rail action's LATEST request, for whichever conta; `null` before any. */
  readonly pedidoInicio: PedidoInicioPrecoAmazon | null;
  /**
   * Why the rail's "Atualizar preços" must refuse this conta, or `null`. Called
   * whenever that changes, and with `null` when the card unmounts.
   */
  readonly onBloqueio: (contaId: string, motivo: string | null) => void;
  /** A start or a cancel was sent for this conta: the panel keeps its card. */
  readonly onAcompanhar: (conta: ContaRef) => void;
  /** Present only when the card may be closed (a remembered, unselected conta). */
  readonly onDispensar?: () => void;
}

/**
 * "Atualização de preços na Amazon" — the conta's price RUN card in the action
 * rail of `/canais/amazon` (master plan step 13; moved there from the conta page
 * `/canais/amazon/[id]` to follow the Shopee and Mercado Livre lists): follow
 * the run, cancel it, and confirm a mass decrease — through the `apps/amazon`
 * routes `…/atualizar-precos`, its `status` and its `cancelar`. Self-contained:
 * it needs only the conta, so it adds no read of the conta document, and it
 * writes nothing to Firestore.
 *
 * The START button is the rail's "Atualizar preços" (`useAtualizarPrecosAmazonAction`):
 * its click arrives here as `pedidoInicio`, and opens THIS card's start dialog —
 * the start's outcome (its notices, the re-kick window, the re-read) needs the
 * run the card shows. The card reports back, through `onBloqueio`, the three
 * states in which the old button was disabled (`bloqueioDoInicioPrecoAmazon`),
 * and the rail disables its button with that reason.
 *
 * - **Permission.** It renders NOTHING without `PERM.integracao.write`, the bit
 *   all three routes require — so a read-only operator never fires a status GET
 *   the route would refuse with 403. (The page gates the rail action and the
 *   panel on the same bit.)
 * - **Status.** One `useQuery`, `retry: false` (a thrown error means the backend
 *   is unreachable or refused, which a silent retry only delays saying), its
 *   `signal` forwarded, polled by `intervaloStatusPrecoAmazon` over the last
 *   answer and never after a failure (the RetryAlert's button re-reads; the
 *   card's live spinner goes with the polling). The read switch's refusal gets
 *   the section's OWN copy and disables the start; `null` (the conta has no
 *   run) is an empty state.
 * - **Start.** "Permitir baixar preços" starts OFF and is re-armed on EVERY
 *   open: the open replaces the whole dialog state, so a run that lowered prices
 *   never leaks its consent into the next. The plain start never confirms a
 *   mass decrease. A run already in progress (409, or a 202 `retomada: true`)
 *   is not an error: the click attaches, and a one-shot notice says the run
 *   keeps the options it was started with — shown on the card as "Opções desta
 *   execução" — and that changing them means cancelling and starting again. A
 *   re-kick keeps the run followed for `JANELA_RETOMADA_PRECO_AMAZON_MS` while
 *   it still reads `parada`; a start over a stalled run that claimed a NEW one
 *   (past the backend's 2-h reclaim) says the stalled one was replaced.
 * - **Cancelar.** A visible button plus a confirm, offered by
 *   `podeOferecerCancelar` (a superset of what the backend cancels); the
 *   answer's `fase` and `execucaoId`, read against the run on the card, decide
 *   the copy (`avisoDoCancelamentoPrecoAmazon`).
 * - **Mass decrease.** Offered only on a run that ended on the mass-decrease
 *   stop: its sample and counts, then a confirm, then a NEW start with
 *   `{ baixarPreco: true, confirmarReducaoEmMassa: true }`.
 *
 * Every call re-reads the status afterwards, whatever it answered, with a NEW
 * request (a read already in flight left before the call): the status is what
 * says whether a run was claimed, attached to, closed as failed or cancelled.
 *
 * ⚠️ No caps gate: the conta run does not depend on the channel's `/produtos`
 * rollout. No history, export, browser storage or ledger either — the status
 * route answers the conta's LAST run, and that is all this shows.
 */
export function AtualizacaoPrecosAmazon(props: AtualizacaoPrecosAmazonProps) {
  // `usePermission` answers `false` while the claims load, so the section
  // appears a beat after mount — and its status query mounts with it.
  const { allowed } = usePermission(PERM.integracao.write);
  if (!allowed) return null;
  return <SecaoAtualizacaoPrecos {...props} />;
}

/** The start dialog's state — replaced WHOLE on every open (the re-arm). */
interface DialogoInicio {
  readonly aberto: boolean;
  readonly baixarPreco: boolean;
}

const INICIO_FECHADO: DialogoInicio = { aberto: false, baixarPreco: false };

/** The cancel confirm's state; its error belongs to ONE attempt. */
interface DialogoCancelamento {
  readonly aberto: boolean;
  readonly erro: string | null;
}

const CANCELAMENTO_FECHADO: DialogoCancelamento = { aberto: false, erro: null };

/** A one-shot note above the card, until the next action or its close button. */
interface Aviso {
  readonly cor: 'blue' | 'green' | 'yellow' | 'red';
  readonly texto: string;
}

/** What the section describes; also its accessible region name. */
const TITULO = 'Atualização de preços na Amazon';

const TEXTO_DESCRICAO =
  'Envia à Amazon o preço da tabela de preços normal de todos os anúncios vinculados a esta ' +
  'conta. Preços iguais são pulados; reduções só são enviadas com a opção "Permitir baixar ' +
  'preços".';

/**
 * The two conta avisos about a price Amazon refused or an inverted price range
 * close only on a WHOLE-conta update — the aviso copy says the same.
 */
const TEXTO_AVISOS_SO_PELA_CONTA =
  'Os avisos de preço recusado pela Amazon e de preço promocional acima do normal só se ' +
  'encerram com uma atualização de preços de toda a conta, feita aqui; reenviar o preço de ' +
  'produtos pela lista de produtos não os encerra.';

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

function SecaoAtualizacaoPrecos({
  conta,
  pedidoInicio,
  onBloqueio,
  onAcompanhar,
  onDispensar,
}: AtualizacaoPrecosAmazonProps) {
  const integracaoId = conta.id;
  const client = useAmazonClient();
  const [inicio, setInicio] = useState<DialogoInicio>(INICIO_FECHADO);
  const [reducaoAberta, setReducaoAberta] = useState(false);
  const [cancelamento, setCancelamento] = useState<DialogoCancelamento>(CANCELAMENTO_FECHADO);
  const [iniciando, setIniciando] = useState(false);
  const [cancelando, setCancelando] = useState(false);
  const [aviso, setAviso] = useState<Aviso | null>(null);
  // Until when (epoch ms) a re-kicked run is followed while it still reads
  // `parada`; `null` outside that window.
  const [retomadaAteMs, setRetomadaAteMs] = useState<number | null>(null);

  const queryClient = useQueryClient();
  const chaveStatus = ['amazon', 'atualizacao-precos', integracaoId] as const;
  const status = useQuery({
    queryKey: chaveStatus,
    queryFn: ({ signal }) => {
      if (!client) throw new Error('not ready');
      return client.statusAtualizacaoPrecos({ integracaoId, signal });
    },
    enabled: client !== null,
    retry: false,
    // Never after a failure: polling an error is the silent retry `retry: false`
    // refuses. The default `refetchIntervalInBackground: false` pauses it in a
    // hidden tab.
    refetchInterval: (query) =>
      query.state.status === 'error'
        ? false
        : intervaloStatusPrecoAmazon(
            query.state.data ?? null,
            retomadaAteMs !== null && Date.now() < retomadaAteMs,
          ),
  });

  const desligada = ehChamadasDesligadasAmazon(status.error);
  const falha =
    status.error != null && !desligada ? descreverFalhaStatusPrecoAmazon(status.error) : null;
  const statusRetry = queryRetry(status);
  const resumo = status.data;
  const ocupado = iniciando || cancelando;
  const bloqueio = bloqueioDoInicioPrecoAmazon({
    clientePronto: client !== null,
    desligada,
    ocupado,
  });

  // The rail's click, read during render — React's "adjust state when an input
  // changes" shape, as `MercadoLivreJobsPanel` does with its lookup. Starts at
  // the request the card MOUNTED with, so a remount never re-opens the dialog of
  // an old click. A request for another conta only moves the bookmark.
  const [pedidoVisto, setPedidoVisto] = useState(pedidoInicio);
  if (pedidoInicio !== pedidoVisto) {
    setPedidoVisto(pedidoInicio);
    // The bloqueio check is the old button's `disabled`: the rail is told of it
    // one commit later, and a click in that gap must still open nothing.
    if (pedidoInicio !== null && pedidoInicio.contaId === integracaoId && bloqueio === null) {
      // A fresh object, never a patch — this is the re-arm.
      setInicio({ aberto: true, baixarPreco: false });
    }
  }

  // Tell the rail when its button must refuse this conta; and that it no longer
  // must once the card is gone.
  useEffect(() => {
    onBloqueio(integracaoId, bloqueio);
    return () => onBloqueio(integracaoId, null);
  }, [onBloqueio, integracaoId, bloqueio]);

  function reler(): void {
    // ⚠️ A NEW read, never the one already in flight. `refetch` cancels an
    // in-flight read only when the query already HAS data; with none (the first
    // read, or one re-tried after a failure) it hands back the read that left
    // BEFORE the click, and a `null` or an ended run from it would switch the
    // polling off over the run the start just claimed. Cancelling first (which
    // aborts that read's request) makes `refetch` send a fresh one. Neither call
    // rejects: `cancelQueries` swallows, and the observer keeps a failure in
    // `error`.
    void queryClient
      .cancelQueries({ queryKey: chaveStatus, exact: true })
      .then(() => status.refetch());
  }

  async function iniciar(opcoes: {
    readonly baixarPreco: boolean;
    readonly confirmarReducaoEmMassa: boolean;
  }): Promise<void> {
    if (!client) return;
    // Whatever it answers, this conta now has a run worth keeping on screen.
    onAcompanhar(conta);
    // The run on the card when the operator clicked.
    const mostrada = resumo ?? null;
    setIniciando(true);
    setAviso(null);
    setRetomadaAteMs(null);
    try {
      const r = await client.atualizarPrecos({ integracaoId, ...opcoes });
      if (r.retomada) {
        setAviso({ cor: 'blue', texto: AVISO_EXECUCAO_PRECO_EXISTENTE_AMAZON });
        setRetomadaAteMs(Date.now() + JANELA_RETOMADA_PRECO_AMAZON_MS);
      } else if (
        mostrada !== null &&
        mostrada.parada &&
        faseVivaPrecoAmazon(mostrada.fase) &&
        r.execucaoId !== mostrada.execucaoId
      ) {
        setAviso({ cor: 'blue', texto: AVISO_EXECUCAO_PRECO_SUBSTITUIDA_AMAZON });
      }
    } catch (err) {
      // ⚠️ Nothing may rethrow out of here (the `JobCardShell` cancel-handler
      // shape): this is an ASYNC click handler, so a throw becomes an unhandled
      // rejection no error boundary sees, and the operator would be told nothing.
      if (
        err instanceof AmazonBackendError ||
        err instanceof AmazonRedeError ||
        err instanceof FirebaseError
      ) {
        const desfecho = desfechoDaFalhaAoIniciarPrecoAmazon(err);
        setAviso(
          desfecho.tipo === 'anexada'
            ? { cor: 'blue', texto: AVISO_EXECUCAO_PRECO_EXISTENTE_AMAZON }
            : { cor: 'red', texto: desfecho.mensagem },
        );
      } else {
        // Not a failure of the call at all — keep the original where it can be read.
        console.error('[amazon] início da atualização de preços falhou', err);
        setAviso({ cor: 'red', texto: MENSAGEM_INICIO_FALHOU_PRECO_AMAZON });
      }
    } finally {
      setIniciando(false);
      setInicio(INICIO_FECHADO);
      setReducaoAberta(false);
      reler();
    }
  }

  /** `execucaoIdMostrada`: the run on the card when the operator confirmed. */
  async function cancelar(execucaoIdMostrada: string | null): Promise<void> {
    if (!client) return;
    onAcompanhar(conta);
    setCancelando(true);
    setCancelamento({ aberto: true, erro: null });
    try {
      // The body names only the conta: the answer says WHICH run it acted on.
      const r = await client.cancelarAtualizacaoPrecos({ integracaoId });
      setCancelamento(CANCELAMENTO_FECHADO);
      setAviso(avisoDoCancelamentoPrecoAmazon(r, execucaoIdMostrada));
    } catch (err) {
      // ⚠️ Never rethrown, as above: the failure is shown IN the confirm.
      if (
        err instanceof AmazonBackendError ||
        err instanceof AmazonRedeError ||
        err instanceof FirebaseError
      ) {
        setCancelamento({ aberto: true, erro: descreverFalhaCancelamentoPrecoAmazon(err) });
      } else {
        console.error('[amazon] cancelamento da atualização de preços falhou', err);
        setCancelamento({ aberto: true, erro: MENSAGEM_CANCELAMENTO_FALHOU_PRECO_AMAZON });
      }
    } finally {
      setCancelando(false);
      reler();
    }
  }

  return (
    // A named `region` (not a heading): the page title stays the only heading.
    // The conta is part of the NAME — one card per conta in the rail, and N
    // identical names would be indistinguishable to a reader.
    <Box component="section" aria-label={`${TITULO} — ${conta.nome}`}>
      <Card withBorder padding="sm">
        <Stack gap="sm">
          <Group justify="space-between" wrap="nowrap" align="flex-start">
            <Stack gap={0}>
              <Text fw={600}>{TITULO}</Text>
              <Text size="xs" c="dimmed">
                {conta.nome}
              </Text>
            </Stack>
            <Group gap="xs" wrap="nowrap">
              {status.isLoading && <Loader size="sm" />}
              {onDispensar !== undefined && (
                // Forgets the CARD only: the run itself is the backend's, and
                // goes on; selecting the conta again shows it.
                <CloseButton
                  size="sm"
                  aria-label={`Dispensar atualização de preços de ${conta.nome}`}
                  onClick={onDispensar}
                  disabled={ocupado}
                />
              )}
            </Group>
          </Group>
          <Text size="sm" c="dimmed">
            {TEXTO_DESCRICAO}
          </Text>
          <Text size="xs" c="dimmed">
            {TEXTO_AVISOS_SO_PELA_CONTA}
          </Text>

          {aviso !== null && (
            <Alert
              color={aviso.cor}
              variant="light"
              withCloseButton
              closeButtonLabel="Fechar aviso"
              onClose={() => setAviso(null)}
            >
              {aviso.texto}
            </Alert>
          )}

          {desligada && (
            <Alert color="blue" variant="light" title="Atualização de preços indisponível">
              {MENSAGEM_PRECOS_CHAMADAS_DESLIGADAS_AMAZON}
            </Alert>
          )}

          {falha !== null && (
            <RetryAlert
              color="yellow"
              message={falha.mensagem}
              onRetry={falha.repetivel ? statusRetry.retry : undefined}
              retrying={statusRetry.retrying}
            />
          )}

          {!desligada && resumo === null && (
            <Text size="sm">Nenhuma atualização de preços registrada para esta conta.</Text>
          )}

          {!desligada && resumo != null && (
            <CartaoExecucao
              resumo={resumo}
              ocupado={ocupado}
              seguindo={!status.isError}
              relendo={status.isFetching}
              onReler={reler}
              onCancelar={() => setCancelamento({ aberto: true, erro: null })}
              onConfirmarReducao={() => setReducaoAberta(true)}
            />
          )}
        </Stack>
      </Card>

      <Modal
        opened={inicio.aberto}
        onClose={() => setInicio(INICIO_FECHADO)}
        title="Atualizar preços da conta"
        centered
      >
        <Stack>
          <Text size="sm" c="dimmed">
            {TEXTO_DESCRICAO}
          </Text>
          <Checkbox
            label="Permitir baixar preços"
            description="Sem esta opção, reduções de preço não são enviadas à Amazon."
            checked={inicio.baixarPreco}
            onChange={(e) => {
              const marcado = e.currentTarget.checked;
              setInicio((atual) => ({ ...atual, baixarPreco: marcado }));
            }}
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setInicio(INICIO_FECHADO)}>
              Voltar
            </Button>
            <Button
              loading={iniciando}
              onClick={() => {
                void iniciar({ baixarPreco: inicio.baixarPreco, confirmarReducaoEmMassa: false });
              }}
            >
              Iniciar atualização
            </Button>
          </Group>
        </Stack>
      </Modal>

      <Modal
        opened={reducaoAberta}
        onClose={() => setReducaoAberta(false)}
        title="Confirmar redução em massa"
        centered
      >
        <Stack>
          <Text size="sm">
            Uma nova atualização de preços vai ler de novo as tabelas de preço da conta e enviar à
            Amazon todos os preços que estiverem diferentes, inclusive as reduções, sem a trava de
            redução em massa. Os preços enviados são os das tabelas no momento da nova atualização,
            não necessariamente os mostrados acima. Confirme somente se a redução for de propósito.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setReducaoAberta(false)}>
              Voltar
            </Button>
            <Button
              color="red"
              loading={iniciando}
              onClick={() => {
                void iniciar({ baixarPreco: true, confirmarReducaoEmMassa: true });
              }}
            >
              Confirmar e atualizar preços
            </Button>
          </Group>
        </Stack>
      </Modal>

      <Modal
        opened={cancelamento.aberto}
        onClose={() => setCancelamento(CANCELAMENTO_FECHADO)}
        title="Cancelar atualização de preços"
        centered
      >
        <Stack gap="sm">
          <Text size="sm">
            Os envios que ainda não começaram são interrompidos. Um envio em lote (feed) que já está
            na Amazon não é interrompido: ele termina sozinho.
          </Text>
          {cancelamento.erro !== null && (
            <Alert color="red" variant="light" p="xs">
              <Text size="xs">{cancelamento.erro}</Text>
            </Alert>
          )}
          <Group justify="flex-end" gap="xs">
            <Button variant="default" onClick={() => setCancelamento(CANCELAMENTO_FECHADO)}>
              Voltar
            </Button>
            <Button
              color="red"
              loading={cancelando}
              onClick={() => {
                void cancelar(resumo?.execucaoId ?? null);
              }}
            >
              Confirmar cancelamento
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Box>
  );
}

/** The phase badge's colour: live blue, ended green, cancelled gray, the two failures red/orange. */
const COR_DA_FASE: Readonly<Record<FaseExecucaoPrecoAmazon, string>> = {
  [FASE_EXECUCAO_PRECO_AMAZON.paginando]: 'blue',
  [FASE_EXECUCAO_PRECO_AMAZON.decidindo]: 'blue',
  [FASE_EXECUCAO_PRECO_AMAZON.concluida]: 'green',
  [FASE_EXECUCAO_PRECO_AMAZON.cancelada]: 'gray',
  [FASE_EXECUCAO_PRECO_AMAZON.truncada]: 'orange',
  [FASE_EXECUCAO_PRECO_AMAZON.falhou]: 'red',
};

function simNao(valor: boolean): string {
  return valor ? 'sim' : 'não';
}

/** The counts worth a line, in reading order; the secondary ones only when non-zero. */
function linhasDasContagens(c: ResumoExecucaoPrecoAmazon['contagens']): string[] {
  const linhas = [
    `Anúncios lidos: ${String(c.lidos)}`,
    `Já com o preço certo: ${String(c.iguais)}`,
    `A enviar: ${String(c.enviaveis)} (sobem ${String(c.sobe)}, descem ${String(c.desce)})`,
  ];
  const secundarias: readonly (readonly [number, string])[] = [
    [c.reducaoSemConsentimento, 'Reduções retidas sem a permissão de baixar preços'],
    [c.quedaExcessiva, 'Quedas de mais da metade do preço'],
    [c.direcaoDesconhecida, 'Sem o preço atual na Amazon (contados como possível redução)'],
    [c.faixaInvertida, 'Preço promocional acima do normal (não enviados)'],
    [c.semPreco, 'Sem preço na tabela (não enviados)'],
    [c.problemasDePreco, 'Anúncios com problema de preço na Amazon'],
  ];
  for (const [valor, rotulo] of secundarias) {
    if (valor > 0) linhas.push(`${rotulo}: ${String(valor)}`);
  }
  return linhas;
}

function CartaoExecucao({
  resumo,
  ocupado,
  seguindo,
  relendo,
  onReler,
  onCancelar,
  onConfirmarReducao,
}: {
  readonly resumo: ResumoExecucaoPrecoAmazon;
  readonly ocupado: boolean;
  /** Whether the status is still being read: a failed read stops the polling. */
  readonly seguindo: boolean;
  readonly relendo: boolean;
  readonly onReler: () => void;
  readonly onCancelar: () => void;
  readonly onConfirmarReducao: () => void;
}) {
  const viva = faseVivaPrecoAmazon(resumo.fase);
  return (
    <Card withBorder padding="sm">
      <Stack gap="xs">
        <Group justify="space-between" wrap="nowrap">
          <Group gap="xs">
            <Badge color={COR_DA_FASE[resumo.fase]} variant="light">
              {ROTULO_FASE_EXECUCAO_PRECO_AMAZON[resumo.fase]}
            </Badge>
            {viva && !resumo.parada && seguindo && (
              <Loader size="xs" aria-label="Acompanhando a atualização" />
            )}
          </Group>
          {podeOferecerCancelar(resumo) && (
            <Button size="xs" variant="light" color="red" onClick={onCancelar} disabled={ocupado}>
              Cancelar atualização
            </Button>
          )}
        </Group>

        <Text size="xs" c="dimmed">
          Iniciada em {formatarInstanteJob(resumo.iniciadaEmMs, { comAno: true })}
          {resumo.progressoEmMs === null
            ? ''
            : ` · último progresso em ${formatarInstanteJob(resumo.progressoEmMs, { comAno: true })}`}
        </Text>

        {resumo.motivo !== null && (
          <Text size="sm">Motivo: {ROTULO_MOTIVO_FIM_EXECUCAO_PRECO_AMAZON[resumo.motivo]}.</Text>
        )}

        <Text size="sm">
          Decisão:{' '}
          {resumo.decisao === null
            ? 'ainda não tomada'
            : ROTULO_DECISAO_EXECUCAO_PRECO_AMAZON[resumo.decisao]}
        </Text>

        <Stack gap={2}>
          {linhasDasContagens(resumo.contagens).map((linha) => (
            <Text key={linha} size="xs">
              {linha}
            </Text>
          ))}
        </Stack>

        <Text size="xs">
          Opções desta execução: permitir baixar preços — {simNao(resumo.baixarPreco)}; redução em
          massa confirmada — {simNao(resumo.confirmarReducaoEmMassa)}.
        </Text>

        {resumo.lotes.length > 0 && (
          <Stack gap={2}>
            <Text size="xs" fw={600}>
              Lotes de envio (feed)
              {resumo.esperaLotesAteMs === null
                ? ''
                : ` — aguardados até ${formatarInstanteJob(resumo.esperaLotesAteMs, { comAno: true })}`}
            </Text>
            {resumo.lotes.map((lote) => (
              <Text key={lote.execucaoIdLote} size="xs">
                Lote {String(lote.indice + 1)} ({String(lote.itens)} anúncio(s)):{' '}
                {ROTULO_ESTADO_LOTE_PRECO_AMAZON[lote.estado]}
              </Text>
            ))}
          </Stack>
        )}

        {resumo.feedEmCurso !== null && (
          <Text size="xs" c="blue">
            Um envio de preços em lote (feed) desta conta está{' '}
            {ROTULO_ESTADO_FEED_PRECO_AMAZON[resumo.feedEmCurso.estado]}.
            {/* Only a SUBMITTED feed is promised to outlive a cancel. */}
            {resumo.feedEmCurso.estado === ESTADO_VEZ_FEED_AMAZON.enviado &&
              ' Cancelar não o interrompe: o lote já enviado termina sozinho.'}
          </Text>
        )}

        {resumo.parada && (
          <Alert color="yellow" variant="light" title="Atualização parada">
            <Stack gap="xs">
              <Text size="sm">
                Esta atualização está há mais de 15 minutos sem progresso. Clique em &quot;Atualizar
                preços&quot; para retomá-la com as opções desta execução; se ela estiver parada há
                mais de 2 horas, uma nova atualização é iniciada no lugar dela, com as opções
                escolhidas no diálogo. Ou clique em &quot;Atualizar&quot; para consultar a situação
                de novo.
              </Text>
              <Group>
                <Button size="xs" variant="light" onClick={onReler} loading={relendo}>
                  Atualizar
                </Button>
              </Group>
            </Stack>
          </Alert>
        )}

        {podeConfirmarReducaoEmMassa(resumo) && (
          <Alert color="orange" variant="light" title="Redução em massa: nada foi enviado">
            <Stack gap="xs">
              <Text size="sm">
                Esta atualização não enviou nada à Amazon porque baixaria o preço de{' '}
                {String(resumo.contagens.desce)} de {String(resumo.contagens.enviaveis)} anúncio(s)
                a enviar ({String(resumo.contagens.quedaExcessiva)} com queda de mais da metade)
                {/* The stop counts an unknown current price as a possible decrease. */}
                {resumo.contagens.direcaoDesconhecida > 0 &&
                  `, e outros ${String(resumo.contagens.direcaoDesconhecida)} estão sem o preço atual na Amazon (contados como possível redução)`}
                . Isso costuma ser um erro de tabela ou de digitação: confira as tabelas de preço da
                conta.
              </Text>
              {resumo.amostraReducoes.length > 0 && (
                <Stack gap={2}>
                  <Text size="xs" fw={600}>
                    Maiores reduções
                  </Text>
                  {resumo.amostraReducoes.map((entrada) => {
                    const amostra = lerAmostraReducaoPrecoAmazon(entrada);
                    return (
                      <Text key={entrada} size="xs">
                        {amostra === null
                          ? entrada
                          : `${amostra.sku}: ${BRL.format(amostra.antes)} → ${BRL.format(amostra.depois)}`}
                      </Text>
                    );
                  })}
                </Stack>
              )}
              <Group>
                <Button size="xs" color="orange" onClick={onConfirmarReducao} disabled={ocupado}>
                  Confirmar redução em massa
                </Button>
              </Group>
            </Stack>
          </Alert>
        )}
      </Stack>
    </Card>
  );
}
