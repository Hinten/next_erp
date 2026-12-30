'use client';

import { Suspense, useMemo } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Alert, Anchor, Button, Skeleton, Stack } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { FirebaseError } from 'firebase/app';
import { useQuery } from '@tanstack/react-query';
import { PageHeader } from '@delfrance/ui';
import { ESTADO_PEDIDO, type Pedido } from '@delfrance/schemas';
import {
  aplicarQuitacaoNaCriacao,
  buildDevolucaoIntegralSeed,
  buildDuplicarPedidoSeed,
  criarEntradaDevolucaoIntegral,
  criarSaidaComDevolucao,
  DevolucaoInvalidaError,
  PedidoConflictError,
  PedidoEnderecoOrigemAusenteError,
  prepareDevolucaoSave,
  referenciasPendentes,
  registrarIncidenteDeDevolucaoIntegral,
  type AuditoriaDaDevolucao,
  type DevolucaoSavePrepared,
  type PedidoDevolucaoDataPort,
} from '@delfrance/data/pedido';
import { PedidoForm, type PedidoSubmitPreparation } from './PedidoForm';
import { DIRECAO, direcaoIncompativelDaCopia, type Direcao } from './direcao';
import { DirecaoSurface } from './DirecaoSurface';
import { useConfirmDialog } from './ConfirmDialog';
import { podeEmitirDevolucao, runDevolucaoDialogs } from './devolucaoSaveFlow';
import { useEmitirEntradaPrompt } from './useEmitirEntradaPrompt';
import { useAuditoriaDevolucaoPrompt } from './AuditoriaDevolucaoDialog';
import { emitirNFeComNotificacao } from './emitirNFeComNotificacao';
import { registrarIncidentesDeTrocaBestEffort } from './trocaIncidentesBestEffort';
import { createPedidoWithNumero, resolveOperacaoNome } from '@/lib/pedidos/createPedido';
import { createClientPedidoPort } from '@/lib/pedidos/clientPort';
import { RegistroNaoConferidoError, retryConferido } from '@/lib/data/lerDocConferido';
import { RegistroNaoConferidoAlert } from '@/components/feedback/RegistroNaoConferidoAlert';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { useAuth } from '@/lib/auth/useAuth';
import { useNFeClient } from '@/lib/nfe/client';
import { showErrorNotification } from '@/lib/notifications/showErrorNotification';
import { usePedidoEnderecoCopyPreparation } from './usePedidoEnderecoCopyPreparation';
import { useIntegracoes } from '@/lib/data/useIntegracoes';
import { useOperacoesPedido } from '@/components/pickers/OperacaoPicker';
import { novoPedidoDefaults, type NovoPedidoDefaults } from './novoPedidoDefaults';
import { carregarTroca, trocaAlterada, type NovaTrocaSeed } from './novaTroca';

// Fills the AppShell main area so the form's flex layout can pin the sticky
// footer to the bottom regardless of how short a tab's content is.
const PAGE_MIN_HEIGHT =
  'calc(100dvh - var(--app-shell-header-height, 56px) - var(--app-shell-padding, 1rem) * 2)';

/**
 * The create-pedido page, parametrized by direction: `/pedidos/novo` (saída)
 * and `/pedidos/entradas/novo` (entrada) share this view. The entrada route
 * additionally accepts `?devolucaoDe=<pedidoId>` (#551) to pre-seed a full
 * return of a saída; both routes accept `?copiarDe=<pedidoId>` (#370) to
 * pre-seed a duplicate of an existing pedido — hence the `useSearchParams` +
 * Suspense split.
 */
export function NovoPedidoView({ direcao }: { direcao: Direcao }) {
  return (
    <Suspense
      fallback={
        <Stack>
          <Skeleton height={32} width={240} />
          <Skeleton height={400} />
        </Stack>
      }
    >
      <NovoPedidoInner direcao={direcao} />
    </Suspense>
  );
}

function NovoPedidoInner({ direcao }: { direcao: Direcao }) {
  const searchParams = useSearchParams();
  const devolucaoDe = searchParams.get('devolucaoDe');
  const copiarDe = searchParams.get('copiarDe');
  const trocaDe = searchParams.getAll('trocaDe');
  if (direcao === 'saida' && trocaDe.length) {
    return <NovaTroca key={JSON.stringify(trocaDe)} ids={trocaDe} />;
  }
  if (direcao === 'entrada' && devolucaoDe) {
    return <NovaEntradaDevolucaoIntegral key={devolucaoDe} originId={devolucaoDe} />;
  }
  if (copiarDe) {
    return <NovoPedidoCopia direcao={direcao} originId={copiarDe} />;
  }
  return <NovoPedidoSimples key={direcao} direcao={direcao} />;
}

function NovoPedidoSimples({ direcao }: { direcao: Direcao }) {
  const db = getFirebaseFirestore();
  const ehSaida = DIRECAO[direcao].ehSaida;
  const integracoes = useIntegracoes(db);
  const operacoes = useOperacoesPedido(db, ehSaida);
  if (integracoes.status === 'pending' || operacoes.isPending) return <Skeleton height={400} />;
  return (
    <NovoPedidoCreate
      direcao={direcao}
      novoDefaults={novoPedidoDefaults(integracoes.rows, ehSaida, operacoes.data ?? [])}
    />
  );
}

/**
 * Create-flow submit orchestration shared by the plain create ({@link
 * NovoPedidoCreate}) and the #370 "Duplicar pedido" pre-filled create
 * ({@link NovoPedidoCopia}) — both save through the exact same path (the
 * #488 troca-com-devolução branch included; a duplicate's `itensDevolvidos`
 * is always stripped by {@link buildDuplicarPedidoSeed}, so
 * `prepareDevolucaoSave` naturally falls through to the plain create for it).
 */
function useCreatePedidoSubmit(direcao: Direcao, troca?: NovaTrocaSeed) {
  const cfg = DIRECAO[direcao];
  const router = useRouter();
  const nfeClient = useNFeClient();
  const { confirm, element: confirmElement } = useConfirmDialog();
  const { promptEmitirEntrada, element: emitirPromptElement } = useEmitirEntradaPrompt();
  const { mostrarAuditoria, element: auditoriaElement } = useAuditoriaDevolucaoPrompt();
  const { prepareSubmit: prepareEnderecoCopy, element: enderecoCopyPromptElement } =
    usePedidoEnderecoCopyPreparation();

  // #488 — a saída with itens devolvidos: dialog chain, then either the atomic
  // saída+devolução create or the plain create; troca incidentes + optional
  // NF-e emission after the commit (both best-effort: the pedidos are already
  // committed, so their failure must never block the flow or the navigation).
  async function handleSaidaComDevolucao(
    port: PedidoDevolucaoDataPort,
    values: Pedido,
    prepared: DevolucaoSavePrepared,
    preparation: PedidoSubmitPreparation,
  ): Promise<boolean | void> {
    const answers = await runDevolucaoDialogs(prepared, confirm, (msg) =>
      notifications.show({ color: 'yellow', message: msg, autoClose: 8000 }),
    );

    if (!answers.prosseguir) return false;

    // #367 OD2 — an even swap (the returned credit covers the whole total) is
    // created already `pago` with the freight authorized (legacy parity); a
    // partial credit leaves the created estado untouched, and so does the
    // reconcile of every later save until a real payment exists (OD4). Done in
    // the create itself: no pagamento can exist yet, and the operator keeps the
    // attribution.
    const valoresSaida = aplicarQuitacaoNaCriacao(values);

    let saidaId: string;
    let saidaNumero: string;
    let devolucoes: { id: string; numero: string; auditoria: AuditoriaDaDevolucao }[] = [];

    if (answers.criarDevolucao) {
      // Mirror the plain create's numero-prefix derivation for the saída.
      const saidaOperacaoNome = await resolveOperacaoNome(
        getFirebaseFirestore(),
        values.operacaoPedidoOuterRef,
      );
      try {
        const result = await criarSaidaComDevolucao(port, {
          values: valoresSaida,
          prepared,
          saidaOperacaoNome,
          enderecoCopyPlan: preparation.enderecoCopyPlan,
        });
        saidaId = result.saidaId;
        saidaNumero = result.saidaNumero;
        devolucoes = result.devolucoes;
      } catch (err) {
        if (err instanceof DevolucaoInvalidaError) {
          showErrorNotification({ title: 'Confira a devolução', message: err.message });
          return false;
        }
        if (err instanceof PedidoConflictError) {
          showErrorNotification({
            title: 'Pedido alterado',
            message: 'Confira os pedidos de origem e inicie a troca novamente.',
          });
          return false; // nothing committed — keep the form dirty
        }
        if (err instanceof PedidoEnderecoOrigemAusenteError) {
          showErrorNotification({ title: 'Endereço não encontrado', message: err.message });
          return false;
        }
        throw err;
      }
    } else {
      try {
        const created = await createPedidoWithNumero(
          getFirebaseFirestore(),
          valoresSaida,
          preparation.enderecoCopyPlan,
        );
        saidaId = created.id;
        saidaNumero = created.numero;
      } catch (err) {
        if (err instanceof PedidoEnderecoOrigemAusenteError) {
          showErrorNotification({ title: 'Endereço não encontrado', message: err.message });
          return false;
        }
        throw err;
      }
    }

    await registrarIncidentesDeTrocaBestEffort(port, {
      saidaPedidoId: saidaId,
      saidaNumero,
      originIds: prepared.originIds,
    });

    for (const [index, devolucao] of devolucoes.entries()) {
      notifications.show({
        color: 'green',
        message: (
          <Anchor component={Link} href={DIRECAO.entrada.editarPath(devolucao.id)}>
            Abrir devolução {devolucao.numero}
          </Anchor>
        ),
      });
      // "Auditar devolução no marketplace": the stub is already committed with
      // the entrada; this asks for the answer now (best-effort, never throws
      // for a channel failure — the sweep re-checks).
      await mostrarAuditoria(devolucao.auditoria);
      if (answers.emitirNfe && podeEmitirDevolucao(prepared.entradas[index]!)) {
        await emitirNFeComNotificacao(nfeClient, devolucao.id);
      }
    }
    router.replace(DIRECAO.saida.editarPath(saidaId));
  }

  async function handleSubmit(
    values: Pedido,
    _dirtyFields: Readonly<Record<string, unknown>>,
    opts: { preparation: PedidoSubmitPreparation },
  ): Promise<boolean | void> {
    const db = getFirebaseFirestore();
    // Devolução (#488): prepare returns null whenever the flow doesn't apply
    // (not a saída, or no itens devolvidos) — the plain create below stays the
    // single untouched path in that case.
    const port = createClientPedidoPort(db);
    const prepared = await prepareDevolucaoSave(port, { values });
    if (prepared !== null) {
      if (troca && trocaAlterada(troca, prepared)) {
        showErrorNotification({
          title: 'Pedido de origem alterado',
          message: 'Confira os pedidos de origem e inicie a troca novamente.',
        });
        return false;
      }
      return handleSaidaComDevolucao(port, values, prepared, opts.preparation);
    }
    // Allocate a human-readable, unique `numero` atomically with the create.
    let id: string;
    try {
      ({ id } = await createPedidoWithNumero(db, values, opts.preparation.enderecoCopyPlan));
    } catch (err) {
      if (err instanceof PedidoEnderecoOrigemAusenteError) {
        showErrorNotification({ title: 'Endereço não encontrado', message: err.message });
        return false;
      }
      throw err;
    }
    // #551 parity with the edit page and the integral path: a paid entrada
    // offers to emit its NF-e right after the create.
    if (!cfg.ehSaida) {
      await promptEmitirEntrada({
        pedidoId: id,
        estado: values.estado,
        operacaoOuterRef: values.operacaoPedidoOuterRef,
        // A manual devolução (finNFe 4) is asked for its item references too.
        referenciasPendentes: referenciasPendentes(Object.values(values.itens ?? {}).flat()),
      });
    }
    router.replace(cfg.editarPath(id));
  }

  return {
    handleSubmit,
    confirmElement,
    emitirPromptElement,
    auditoriaElement,
    prepareEnderecoCopy,
    enderecoCopyPromptElement,
  };
}

/**
 * The port a create page reads its origin pedido through: an origin that was not found, and that
 * the server did not confirm as gone, rejects instead of reading as "não existe mais".
 */
const portDaOrigem = () =>
  createClientPedidoPort(getFirebaseFirestore(), { conferirAusencia: true });

/** In place of the form: the origin pedido was not found, and not confirmed as gone. */
function PedidoNaoConferido(props: {
  erro: RegistroNaoConferidoError;
  tentando: boolean;
  onTentarDeNovo: () => void;
}) {
  return (
    <RegistroNaoConferidoAlert
      {...props}
      titulo="Não foi possível conferir o pedido de origem no servidor"
    >
      Isso não significa que ele foi excluído. Verifique a conexão.
    </RegistroNaoConferidoAlert>
  );
}

function NovaTroca({ ids }: { ids: string[] }) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['nova-troca', ids],
    queryFn: () => carregarTroca(portDaOrigem(), ids),
    networkMode: 'always',
    // Keep the origin baseline fixed for the lifetime of this draft.
    staleTime: 'static',
    gcTime: 0,
    retry: false,
  });
  if (error instanceof RegistroNaoConferidoError)
    return (
      <PedidoNaoConferido
        erro={error}
        tentando={isFetching}
        onTentarDeNovo={() => void refetch()}
      />
    );
  if (error)
    return (
      <Alert color="red" title="Não foi possível iniciar a troca">
        {error.message}{' '}
        <Anchor component={Link} href="/pedidos">
          Voltar para pedidos
        </Anchor>
      </Alert>
    );
  if (!data) return <Skeleton height={400} />;
  return <NovoPedidoCreate direcao="saida" troca={data} />;
}

function NovoPedidoCreate({
  direcao,
  novoDefaults,
  troca,
}: {
  direcao: Direcao;
  novoDefaults?: NovoPedidoDefaults;
  troca?: NovaTrocaSeed;
}) {
  const cfg = DIRECAO[direcao];
  const {
    handleSubmit,
    confirmElement,
    emitirPromptElement,
    auditoriaElement,
    prepareEnderecoCopy,
    enderecoCopyPromptElement,
  } = useCreatePedidoSubmit(direcao, troca);

  return (
    <DirecaoSurface direcao={direcao}>
      <Stack mih={PAGE_MIN_HEIGHT}>
        <PageHeader
          title={troca?.title ?? cfg.novoTitle}
          actions={
            <Button component={Link} href={cfg.listPath} variant="subtle">
              Voltar
            </Button>
          }
        />
        {confirmElement}
        {emitirPromptElement}
        {auditoriaElement}
        {enderecoCopyPromptElement}
        <PedidoForm
          novoDefaults={novoDefaults}
          trocaDefaults={troca?.defaults}
          ehSaida={cfg.ehSaida}
          submitLabel="Criar"
          prepareSubmit={prepareEnderecoCopy}
          onSubmit={handleSubmit}
        />
      </Stack>
    </DirecaoSurface>
  );
}

/**
 * `/pedidos/novo?copiarDe=<id>` and `/pedidos/entradas/novo?copiarDe=<id>`
 * (#370): the create form pre-filled by cloning an existing pedido — cliente,
 * operação, itens and frete carry through; state/print/marketplace metadata
 * and the origin's relational links are stripped so the duplicate starts as
 * an independent, unpaid draft (see {@link buildDuplicarPedidoSeed} for the
 * exact field-by-field rules). Saves through the same
 * {@link useCreatePedidoSubmit} path as the plain create.
 *
 * A seed whose direction disagrees with the route is refused rather than
 * rendered — see {@link direcaoIncompativelDaCopia} for why the two halves of
 * the page would otherwise contradict each other.
 */
function NovoPedidoCopia({ direcao, originId }: { direcao: Direcao; originId: string }) {
  const cfg = DIRECAO[direcao];
  const { user } = useAuth();
  const usuarioRef = user ? `documents/usuarios/${user.uid}` : null;
  const {
    handleSubmit,
    confirmElement,
    emitirPromptElement,
    auditoriaElement,
    prepareEnderecoCopy,
    enderecoCopyPromptElement,
  } = useCreatePedidoSubmit(direcao);

  const {
    data: seed,
    error,
    isPending,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ['pedidos', 'duplicarSeed', originId, usuarioRef],
    networkMode: 'always',
    // A missing origin is definitive — don't retry it.
    retry: (failureCount, err) =>
      !(err instanceof PedidoConflictError) && retryConferido(2)(failureCount, err),
    queryFn: () => buildDuplicarPedidoSeed(portDaOrigem(), { originId, usuarioRef }),
  });

  const direcaoDoOriginal = seed
    ? direcaoIncompativelDaCopia(seed.values.ehSaida as boolean | null | undefined, direcao)
    : null;

  return (
    <DirecaoSurface direcao={direcao}>
      <Stack mih={PAGE_MIN_HEIGHT}>
        <PageHeader
          title={cfg.novoTitle}
          description={
            seed ? `Cópia do pedido ${seed.originNumero ?? originId}` : 'Duplicar pedido'
          }
          actions={
            <Button component={Link} href={cfg.listPath} variant="subtle">
              Voltar
            </Button>
          }
        />
        {confirmElement}
        {emitirPromptElement}
        {auditoriaElement}
        {enderecoCopyPromptElement}
        {isPending ? (
          <Stack>
            <Skeleton height={32} width={240} />
            <Skeleton height={400} />
          </Stack>
        ) : error instanceof RegistroNaoConferidoError ? (
          <PedidoNaoConferido
            erro={error}
            tentando={isFetching}
            onTentarDeNovo={() => void refetch()}
          />
        ) : error instanceof PedidoConflictError ? (
          <Alert color="yellow" title="Pedido não encontrado">
            O pedido a ser duplicado não existe mais.{' '}
            <Anchor component={Link} href={cfg.listPath}>
              Voltar para {cfg.listTitle}
            </Anchor>
          </Alert>
        ) : error ? (
          <Alert color="red">{error.message}</Alert>
        ) : direcaoDoOriginal ? (
          <Alert color="yellow" title="Direção incompatível">
            O original é do tipo “{DIRECAO[direcaoDoOriginal].docLabel}” e a cópia mantém a direção
            do original, que não pode ser alterada. Esta página cria do tipo “{cfg.docLabel}”.{' '}
            <Anchor
              component={Link}
              href={`${DIRECAO[direcaoDoOriginal].novoPath}?copiarDe=${encodeURIComponent(originId)}`}
            >
              Duplicar em {DIRECAO[direcaoDoOriginal].listTitle}
            </Anchor>
          </Alert>
        ) : (
          <PedidoForm
            defaultValues={seed.values as Pedido}
            ehSaida={cfg.ehSaida}
            submitLabel="Criar"
            prepareSubmit={prepareEnderecoCopy}
            onSubmit={handleSubmit}
          />
        )}
      </Stack>
    </DirecaoSurface>
  );
}

/**
 * `/pedidos/entradas/novo?devolucaoDe=<id>` (#551): the entrada create
 * pre-seeded as a FULL return of the origin saída. The seed clones the origin
 * (devolução operação, all approved chaves referenced, current user as
 * vendedor); the save links both pedidos atomically, writes the devolução
 * incidente on the origin and may prompt to emit the entrada NF-e.
 */
function NovaEntradaDevolucaoIntegral({ originId }: { originId: string }) {
  const cfg = DIRECAO.entrada;
  const router = useRouter();
  const { user } = useAuth();
  const { promptEmitirEntrada, element: emitirPromptElement } = useEmitirEntradaPrompt();
  const { mostrarAuditoria, element: auditoriaElement } = useAuditoriaDevolucaoPrompt();
  const { prepareSubmit: prepareEnderecoCopy, element: enderecoCopyPromptElement } =
    usePedidoEnderecoCopyPreparation();
  const usuarioRef = user ? `documents/usuarios/${user.uid}` : null;

  const port = useMemo(() => createClientPedidoPort(getFirebaseFirestore()), []);

  const {
    data: seed,
    error,
    isPending,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ['pedidos', 'devolucaoIntegralSeed', originId, usuarioRef],
    networkMode: 'always',
    // Keep the cancellation baseline paired with the mounted form's defaults.
    // A new visit gets a fresh seed. The transaction catches changes in between.
    staleTime: 'static',
    gcTime: 0,
    retry: (failureCount, err) =>
      !(err instanceof PedidoConflictError) && retryConferido(2)(failureCount, err),
    queryFn: () => buildDevolucaoIntegralSeed(portDaOrigem(), { originId, usuarioRef }),
  });
  const origemCancelada = seed?.values.estado === ESTADO_PEDIDO.cancelado;

  async function handleSubmit(
    values: Pedido,
    _dirtyFields: Readonly<Record<string, unknown>>,
    opts: { preparation: PedidoSubmitPreparation },
  ): Promise<boolean | void> {
    if (!seed) return false; // unreachable — the form only renders with a seed

    let created: Awaited<ReturnType<typeof criarEntradaDevolucaoIntegral>>;
    try {
      created = await criarEntradaDevolucaoIntegral(port, {
        values,
        originId,
        originBaseline: seed.originBaseline,
        enderecoCopyPlan: opts.preparation.enderecoCopyPlan,
      });
    } catch (err) {
      if (err instanceof DevolucaoInvalidaError) {
        showErrorNotification({ title: 'Confira a devolução', message: err.message });
        return false;
      }
      if (err instanceof PedidoConflictError) {
        showErrorNotification({
          title: 'Pedido alterado',
          message: err.message,
        });
        return false;
      }
      if (err instanceof PedidoEnderecoOrigemAusenteError) {
        showErrorNotification({ title: 'Endereço não encontrado', message: err.message });
        return false;
      }
      throw err;
    }

    // Best-effort: the entrada is committed; a failed incidente write must
    // not block the flow or the navigation.
    try {
      await registrarIncidenteDeDevolucaoIntegral(port, {
        originId,
        entradaId: created.entradaId,
        entradaNumero: created.numero,
      });
    } catch (err) {
      if (err instanceof FirebaseError) {
        notifications.show({
          color: 'yellow',
          message:
            'Entrada salva, mas o incidente de devolução não pôde ser registrado no pedido de origem.',
        });
      } else {
        throw err;
      }
    }

    if (!created.operacao.fiscalCapable) {
      notifications.show({
        color: 'yellow',
        message: 'Entrada salva. A operação selecionada não permite emitir NF-e de devolução.',
      });
    }
    // "Auditar devolução no marketplace": the stub is already committed with
    // the entrada; this asks for the answer now, before the NF-e prompt
    // (best-effort, never throws for a channel failure — the sweep re-checks).
    await mostrarAuditoria(created.auditoria);
    await promptEmitirEntrada({
      pedidoId: created.entradaId,
      estado: origemCancelada ? ESTADO_PEDIDO.cancelado : values.estado,
      operacaoOuterRef: values.operacaoPedidoOuterRef,
      operacao: created.operacao,
      origemCancelada,
      semBaixaNaOrigem: seed.values.estado === ESTADO_PEDIDO.iniciado,
      // The SAVED items — the operator may have filled or cleared references.
      referenciasPendentes: referenciasPendentes(Object.values(values.itens ?? {}).flat()),
    });
    router.replace(cfg.editarPath(created.entradaId));
  }

  return (
    <DirecaoSurface direcao="entrada">
      <Stack mih={PAGE_MIN_HEIGHT}>
        <PageHeader
          title={cfg.novoTitle}
          description={
            seed
              ? `Devolução integral do pedido ${seed.originNumero ?? originId}`
              : 'Devolução integral'
          }
          actions={
            <Button component={Link} href={cfg.listPath} variant="subtle">
              Voltar
            </Button>
          }
        />
        {emitirPromptElement}
        {auditoriaElement}
        {enderecoCopyPromptElement}
        {seed?.values.estado === ESTADO_PEDIDO.iniciado && (
          <Alert color="blue">
            Não há baixa física registrada no pedido original. A entrada começa em “Iniciado” e não
            repõe estoque. Você poderá emitir a NF-e de devolução após salvar.
          </Alert>
        )}
        {seed?.values.estado === ESTADO_PEDIDO.pago && (
          <Alert color="blue">
            Houve baixa de estoque no pedido original. Salvar como “Pago” repõe os itens. Se ainda
            não os recebeu, selecione “Iniciado” na aba Estado/Histórico.
          </Alert>
        )}
        {origemCancelada && (
          <Alert color="blue">
            O pedido de origem foi cancelado. A devolução também será criada no estado Cancelado.
          </Alert>
        )}
        {isPending ? (
          <Stack>
            <Skeleton height={32} width={240} />
            <Skeleton height={400} />
          </Stack>
        ) : error instanceof RegistroNaoConferidoError ? (
          <PedidoNaoConferido
            erro={error}
            tentando={isFetching}
            onTentarDeNovo={() => void refetch()}
          />
        ) : error instanceof PedidoConflictError ? (
          <Alert color="yellow" title="Pedido de origem indisponível">
            {error.current === null
              ? 'O pedido de origem desta devolução não existe mais.'
              : 'O pedido de origem não permite devolução integral.'}{' '}
            <Anchor component={Link} href={cfg.listPath}>
              Voltar para as entradas
            </Anchor>
          </Alert>
        ) : error ? (
          <Alert color="red">{error.message}</Alert>
        ) : (
          <PedidoForm
            defaultValues={seed.values as Pedido}
            ehSaida={false}
            estadoFixo={origemCancelada}
            submitLabel="Criar"
            prepareSubmit={prepareEnderecoCopy}
            onSubmit={handleSubmit}
          />
        )}
      </Stack>
    </DirecaoSurface>
  );
}
