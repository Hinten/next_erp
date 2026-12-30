'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useForm, type FieldErrors, type Resolver } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { FirebaseError } from 'firebase/app';
import { Alert, Badge, Tabs, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconExclamationCircle, IconLock } from '@tabler/icons-react';
import { PERM } from '@delfrance/auth';
import {
  ESTADO_PEDIDO,
  derivePedidoTotals,
  ESTADO_NFE,
  ESTADO_NFE_LABELS,
  ESTADO_PEDIDO_LABELS,
  MARKETPLACE_PEDIDO_TIPO,
  nfeFiscalEncerrada,
  pagamentosTravadosPorNFe,
  permiteIncluirClienteTardio,
  pedidoPageIssues,
  travarInclusaoProduto,
  type EstadoPedido,
  type Pedido,
  pedidoSchema,
  idFromRef,
} from '@delfrance/schemas';
import { buildQuery, limit, orderByField } from '@delfrance/data';
import { aplicarPlanoDeCopiaDeEndereco, type PedidoEnderecoCopyPlan } from '@delfrance/data/pedido';
import { useSnapshot } from '@delfrance/data/hooks';
import { useServerTruthSeed, useUnsavedChangesGuard } from '@delfrance/ui';
import { nfeCollection } from '@/lib/data/nfeCollection';
import { usePermission } from '@/lib/auth';
import { useAuth } from '@/lib/auth/useAuth';
import { linhasSemProdutoAmazon } from '@/lib/amazon/vinculo';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import {
  CheckoutTab,
  DevolucaoTab,
  EstadoHistoricoTab,
  EstoqueSyncTab,
  FiscalTab,
  FreteTab,
  ModificacoesTab,
  PrincipalTab,
} from './tabs';
import { LazyIncidentesTab } from './tabs/LazyIncidentesTab';
import { LazyLinkPagamentoTab } from './tabs/LazyLinkPagamentoTab';
import type { IncidenteFlush } from './tabs/IncidentesTab';
import { BloqueioMarketplaceAlert } from './BloqueioMarketplaceAlert';
import { DesvinculoNfeAlert } from './DesvinculoNfeAlert';
import { PagamentosSection } from './PagamentosSection';
import { PedidoFooter } from './PedidoFooter';
import { linhaViraItem, regroupItens } from './regroupItens';
import { flattenItens } from './flattenItens';
import type { NovoPedidoDefaults } from './novoPedidoDefaults';
import { normalizeFreteInicial } from './freteDerivation';
import { pedidoTabs, summarizePedidoErrors, TAB_OF_FIELD } from './pedidoErrorTabs';
import type { CepCotado } from './tabs/frete/cepCotado';
import type { FlatItem, PedidoFormState } from './types';

export interface PedidoSubmitPreparation {
  enderecoCopyPlan: PedidoEnderecoCopyPlan | null;
}

interface ConfirmedPedidoSubmitPreparation {
  prepareSubmit: NonNullable<PedidoFormProps['prepareSubmit']>;
  selection: {
    clientePedidoOuterRef: Pedido['clientePedidoOuterRef'];
    enderecoFiscalOuterRef: Pedido['enderecoFiscalOuterRef'];
    enderecoFreteOuterReference:
      | NonNullable<Pedido['freteInicial']>['enderecoFreteOuterReference']
      | null;
  };
  preparation: PedidoSubmitPreparation;
}

export interface PedidoFormProps {
  novoDefaults?: NovoPedidoDefaults;
  defaultValues?: Pedido;
  trocaDefaults?: Pick<
    Pedido,
    | 'clientePedidoOuterRef'
    | 'enderecoFiscalOuterRef'
    | 'itensDevolvidos'
    | 'listaDePrecosOuterRef'
    | 'integracaoPedidoOuterRef'
    | 'operacaoPedidoOuterRef'
  >;
  /**
   * Firestore id of the pedido being edited. Absent in create mode.
   * When present, the Pagamento tab renders the real `PagamentosSection` and the
   * Link Pgto tab renders the payment-link editor; in create mode both show a
   * "save the pedido first" hint (their data lives in subcollections keyed by
   * this id).
   */
  pedidoId?: string;
  submitLabel?: string;
  /**
   * The pedido's live `estado` from the page snapshot. When it changes
   * externally (e.g. the pagamento auto-reconcile flips it to `pago`), the form
   * syncs its own estado field so the Estado/Histórico tab stays in step —
   * unless the user is editing estado manually.
   */
  liveEstado?: EstadoPedido;
  /** A full return of a cancelled sale must be created cancelled. */
  estadoFixo?: boolean;
  /**
   * Direction seed, consumed ONLY in create mode (`buildDefaults` starts the
   * form at `{ ...EMPTY_DEFAULTS, ehSaida }`). In edit mode the loaded doc's
   * spread always wins and this prop is ignored. Defaults to true (saída).
   */
  ehSaida?: boolean;
  /**
   * `fromCache` of the page snapshot these `defaultValues` came from. Supply it
   * in edit mode so the form repaints once the AUTHORITATIVE copy arrives: with
   * the IndexedDB cache the first emission can be stale, and `useForm` reads
   * `defaultValues` only at mount, so without this the operator edits — and
   * saves — a document version that is no longer current.
   */
  fromCache?: boolean;
  /**
   * Called whenever the form (re)seeds from `defaultValues`, with `true` when
   * the values are server truth.
   *
   * ⚠️ This is how anything DERIVED from the same snapshot stays in step — the
   * edit page re-seeds its concurrency baseline here. Deriving it in a separate
   * effect would let the form correct to server truth while the baseline still
   * held the cached copy, and that mismatch reads as a phantom conflict (#972).
   */
  onSeeded?: (serverTruth: boolean) => void;
  /** Runs before incidentes or any pedido/address write. `false` cancels all. */
  prepareSubmit?: (values: Pedido) => Promise<PedidoSubmitPreparation | false>;
  /**
   * Receives the resolved (validate-what-you-save) doc values plus RHF's
   * `dirtyFields` so the edit page can build a partial patch (`buildPedidoPatch`)
   * and write only the touched fields. Create-mode callers ignore `dirtyFields`.
   *
   * Return `false` when the save did NOT commit (e.g. a concurrency conflict or
   * nothing-changed) so "Salvar e continuar editando" keeps the edits dirty
   * instead of marking the form pristine.
   */
  onSubmit: (
    values: Pedido,
    dirtyFields: Readonly<Record<string, unknown>>,
    opts: {
      continueEditing: boolean;
      incidenteSaved: boolean;
      preparation: PedidoSubmitPreparation;
    },
  ) => Promise<void | boolean>;
}

type IncidenteFlushResult = 'none' | 'saved' | 'blocked';

const EMPTY_DEFAULTS: PedidoFormState = {
  id: null,
  ehSaidaOriginal: null,
  ehSaida: true,
  hasUserInteraction: null,
  estado: ESTADO_PEDIDO.iniciado,
  numero: null,
  vendedorPedidoOuterRef: null,
  // null (not undefined): Firestore's addDoc rejects `undefined` field values
  // (CLAUDE.md — prefer null). Required in the UI (IntegracaoPicker), but a
  // null keeps a stray submit from crashing with "Unsupported field value".
  integracaoPedidoOuterRef: null,
  operacaoPedidoOuterRef: null,
  clientePedidoOuterRef: null,
  enderecoFiscalOuterRef: null,
  listaDePrecosOuterRef: null,
  entradasRelacionadas: null,
  saidasRelacionadas: null,
  chNFeReferenciadas: null,
  chNFePagamentoAntecipado: null,
  itens: {},
  itensIds: [],
  itensDevolvidos: null,
  freteInicial: null,
  valorCobrado: null,
  descontoTotal: 0,
  timestamp: null,
  ultimaModificacao: null,
  dataFinalExpedicao: null,
  dataIndisponivelEstoque: null,
  dataRemocaoEstoque: null,
  lastMarketplaceUpdate: null,
  foiImpresso: false,
  dtImpressao: null,
  bloquearEmissaoNFe: null,
  observacoesInternas: null,
  infCpl: null,
  error: null,
  _itensFlat: [],
};

type AnyResolver = (values: unknown, ctx: unknown, opts: unknown) => unknown;
const baseResolver = zodResolver(pedidoSchema) as unknown as AnyResolver;

/**
 * Custom resolver. Regroups the flat `_itensFlat` array back into
 * `itens: Record<produtoUid, ItemDoPedido[]>` (stripping the synthetic
 * `_rowId` keys), normalizes `freteInicial` and derives `valorCobrado` before
 * delegating to zodResolver — validation and the saved doc see the same value
 * (validate-what-you-save):
 *
 *   - `valorCobrado` = legacy `Pedido.total` (subtotal − desconto + frete).
 *     It is the ONLY money cache still persisted; the other five Flutter wrote
 *     were removed (#796) because each was a pure function of `itens` or
 *     `freteInicial` on the same document. `PedidoFooter` still shows them —
 *     derived live from watched form state, never from the doc.
 *
 * The synthetic `_itensFlat` field is dropped so it never reaches
 * Firestore.
 */
const pedidoResolver: Resolver<PedidoFormState, unknown, Pedido> = async (
  values,
  context,
  options,
) => {
  const { _itensFlat, ...rest } = values;
  // Drop staged deletions and blank rows before regrouping. Strip the synthetic
  // fields (`_rowId`, `_delete`) before parsing the stored items.
  const cleanItens = (_itensFlat ?? [])
    .filter((row) => linhaViraItem(row as FlatItem))
    .map((row) => {
      const { _rowId, _delete, ...item } = row as FlatItem;
      return item;
    });
  const freteInicial = normalizeFreteInicial(rest.freteInicial);
  const itens = regroupItens(cleanItens);
  // `itensIds` mirrors the legacy denormalized produtoUid list (the `itens` map
  // keys), recomputed here so it never drifts from the items.
  const itensIds = Object.keys(itens);
  // Full factory port — derives every money cache the doc stores, so the saved
  // doc and the dirty patch (buildPedidoPatch) see consistent values.
  const totals = derivePedidoTotals({
    itens: cleanItens,
    descontoTotal: rest.descontoTotal ?? 0,
    freteInicial,
    itensDevolvidos: rest.itensDevolvidos,
  });
  const merged = {
    ...rest,
    itens,
    itensIds,
    freteInicial,
    valorCobrado: totals.valorCobrado,
  };
  type ResolverResult = Awaited<ReturnType<Resolver<PedidoFormState, unknown, Pedido>>>;
  const result = (await baseResolver(merged, context, options)) as ResolverResult;

  // Cross-document / UI-required rules live in the page model (single source);
  // the resolver runs the subset that applies to the doc form and routes each
  // issue to its tab. Keeping these out of the plain `pedidoSchema` avoids
  // breaking parse/read-back of legacy docs. ('itens' is held by the form as the
  // synthetic `_itensFlat` field.) Payment-coverage is intentionally omitted —
  // the page model only enforces it for an integrated save (pagamentos supplied).
  const extraErrors: Record<string, { type: string; message: string }> = {};
  for (const issue of pedidoPageIssues({
    id: merged.id,
    ehSaida: merged.ehSaida,
    ehSaidaOriginal: merged.ehSaidaOriginal,
    itens: merged.itens,
    integracaoPedidoOuterRef: merged.integracaoPedidoOuterRef,
    chNFeReferenciadas: merged.chNFeReferenciadas,
    chNFePagamentoAntecipado: merged.chNFePagamentoAntecipado,
  })) {
    const field = issue.path === 'itens' ? '_itensFlat' : issue.path;
    extraErrors[field] = { type: 'pageModel', message: issue.message };
  }
  // Item-level cross-field rule (legacy `descontoUnitario` validator): a per-item
  // discount may not exceed its unit price. Block the save and route it to the
  // Principal tab — the offending row also shows an inline error on its desconto
  // input. Don't clobber an existing `_itensFlat` issue (e.g. "no items").
  if (
    !extraErrors._itensFlat &&
    cleanItens.some((it) => (it.descontoUnitario ?? 0) > it.precoDeVenda)
  ) {
    extraErrors._itensFlat = {
      type: 'descontoMaiorQuePreco',
      message: 'Há itens com desconto maior que o preço.',
    };
  }
  if (Object.keys(extraErrors).length === 0) return result;
  return { values: {}, errors: { ...result.errors, ...extraErrors } } as unknown as ResolverResult;
};

/**
 * Notice atop the NF-e-gated tabs (Fiscal / Pagamento). While the NF-e snapshot
 * is still loading the tab is default-denied, so explain the temporary lock;
 * once resolved, show the state-specific lock reason (or nothing).
 */
function NfeLockNotice({ loading, lockText }: { loading: boolean; lockText: string | null }) {
  if (loading) {
    return (
      <Alert color="gray" mb="md">
        Carregando dados da NF-e…
      </Alert>
    );
  }
  if (lockText) {
    return (
      <Alert color="yellow" icon={<IconLock size={16} />} mb="md">
        {lockText}
      </Alert>
    );
  }
  return null;
}

/**
 * ⚠️ `usuarioRef` seeds the CREATE branch only. On edit the loaded doc's own
 * `vendedorPedidoOuterRef` is spread through untouched — re-stamping it would
 * reattribute someone else's pedido to whoever happened to open it, which is
 * the same lie the Vendedor field used to tell on screen.
 */
function buildDefaults(
  existing?: Pedido,
  pedidoId?: string,
  ehSaida = true,
  usuarioRef: string | null = null,
): PedidoFormState {
  // Create: the operator IS the vendedor. Nothing on the plain-create path wrote
  // this field — `createPedidoWithNumero` passes `values` through verbatim — so
  // every pedido made at /pedidos/novo landed with a null vendedor while the
  // screen displayed the operator's email for the whole session. Duplicar and
  // Devolução arrive here WITH an `existing` seed that already carries its own
  // vendedor (`packages/data/src/pedido/{duplicar,devolucao}.ts`), and it wins.
  if (!existing) return { ...EMPTY_DEFAULTS, ehSaida, vendedorPedidoOuterRef: usuarioRef };
  return {
    ...EMPTY_DEFAULTS,
    ...existing,
    // Transient page-model context (edit mode): the doc id + the loaded `ehSaida`
    // so the resolver can enforce the direction-flag immutability rule.
    id: pedidoId ?? null,
    ehSaidaOriginal: existing.ehSaida ?? null,
    // `freteDoPedidoSchema` is `.passthrough()`, so its inferred type has an
    // index signature `PedidoFormState` deliberately avoids (RHF path
    // inference) — structurally the same wire shape.
    freteInicial: (existing.freteInicial ?? null) as PedidoFormState['freteInicial'],
    _itensFlat: flattenItens(existing.itens ?? {}),
  };
}

export function PedidoForm({
  novoDefaults,
  defaultValues,
  trocaDefaults,
  pedidoId,
  submitLabel = 'Salvar',
  liveEstado,
  estadoFixo = false,
  ehSaida = true,
  fromCache,
  onSeeded,
  prepareSubmit,
  onSubmit,
}: PedidoFormProps) {
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<string | null>('principal');
  // Incidentes and Link Pgto are the persistent pedido tabs. Neither is even
  // imported until its first activation, then it remains mounted so its draft
  // and listeners survive navigation through the other tabs — Incidentes keeps
  // its editor, listener and flush callback; Link Pgto keeps a half-typed
  // vaquinha and the retry ids of a create that never got a response.
  const [incidentesOpened, setIncidentesOpened] = useState(false);
  const [linkPgtoOpened, setLinkPgtoOpened] = useState(false);
  const [incidenteDirty, setIncidenteDirty] = useState(false);
  // Held here, not in FreteTab: an ordinary tab unmounts on a switch, and the
  // "CEP changed after the quote" warning must survive one.
  const [cepCotado, setCepCotado] = useState<CepCotado | null>(null);
  const incidenteFlushRef = useRef<IncidenteFlush | null>(null);
  // An invalid pedido still runs the pre-write address confirmation so an
  // independent incidente can be flushed safely. Keep that confirmation for
  // the next valid submit, but only while the exact client/address selection
  // and the permission-aware preparation callback remain unchanged.
  const confirmedPreparationRef = useRef<ConfirmedPedidoSubmitPreparation | null>(null);
  const db = useMemo(() => getFirebaseFirestore(), []);
  const { user } = useAuth();
  const { allowed: canWrite } = usePermission(PERM.pedido.write);

  // The `(app)` layout renders a Loader until auth resolves (`layout.tsx`
  // returns early while `!user`), so `user` is already non-null when this form
  // mounts and the create seed below cannot miss it. Same ref string shape
  // NovoPedidoView builds for the Duplicar / Devolução seeds.
  const usuarioRef = user ? `documents/usuarios/${user.uid}` : null;

  const initial = useMemo(
    () => ({
      ...buildDefaults(defaultValues, pedidoId, ehSaida, usuarioRef),
      ...novoDefaults,
      ...trocaDefaults,
    }),
    [defaultValues, pedidoId, ehSaida, usuarioRef, novoDefaults, trocaDefaults],
  );

  // From the LIVE stored pedido, not the form: the link route acts on the stored
  // line, and a watch here would re-render the whole form on every keystroke.
  const itensSalvos = defaultValues?.itens;
  const linhasAmazon = useMemo(
    () => linhasSemProdutoAmazon(flattenItens(itensSalvos ?? {})),
    [itensSalvos],
  );

  // Direction is immutable (enforced by the page model via `ehSaidaOriginal`),
  // so the initial values — not a watch — are the source of truth.
  const isEntrada = initial.ehSaida === false;
  const visibleTabs = new Set(pedidoTabs(isEntrada));

  const form = useForm<PedidoFormState, unknown, Pedido>({
    resolver: pedidoResolver,
    defaultValues: initial,
    mode: 'onBlur',
  });

  // Warn before navigating away from an unsaved pedido. The schema-driven
  // screens get this from ObjectView; PedidoForm is a custom form, so wire the
  // shared guard directly.
  useUnsavedChangesGuard(form.formState.isDirty || incidenteDirty);

  const handleIncidenteDirtyChange = useCallback((dirty: boolean) => {
    setIncidenteDirty(dirty);
  }, []);

  function selectTab(next: string | null) {
    if (next === 'incidentes') setIncidentesOpened(true);
    if (next === 'link-pgto') setLinkPgtoOpened(true);
    setActiveTab(next);
  }

  // Paint the first emission, then correct to server truth once — the same
  // contract ObjectView follows, wired here because this form takes
  // `defaultValues` at mount only. A dirty form is never repainted.
  useServerTruthSeed({
    id: pedidoId,
    fromCache,
    isDirty: form.formState.isDirty,
    isDirtyNow: () => form.control._formState.isDirty,
    onSeed: (serverTruth) => {
      form.reset(buildDefaults(defaultValues, pedidoId, ehSaida, usuarioRef));
      onSeeded?.(serverTruth);
    },
  });

  // Keep the form's estado in step with an external change (the pagamento
  // auto-reconcile flips it to pago/aguardando in Firestore). Skip when the user
  // is editing estado manually so their unsaved change isn't clobbered.
  useEffect(() => {
    if (liveEstado === undefined) return;
    // Don't race an in-flight save or clobber a manual estado edit.
    if (form.formState.isSubmitting) return;
    if (form.getFieldState('estado').isDirty) return;
    if (form.getValues('estado') !== liveEstado) {
      form.setValue('estado', liveEstado, { shouldDirty: false });
    }
  }, [liveEstado, form]);

  async function flushIncidentesPendentes(): Promise<IncidenteFlushResult> {
    if (!incidenteDirty) return 'none';

    const flush = incidenteFlushRef.current;
    if (!flush) {
      selectTab('incidentes');
      setSubmitError(
        'A edição de incidente ainda está carregando. Revise a aba Incidentes e tente novamente.',
      );
      return 'blocked';
    }

    try {
      const flushed = await flush();
      if (!flushed) {
        selectTab('incidentes');
        notifications.show({
          color: 'red',
          title: 'Incidente não salvo',
          message: 'Revise o erro na aba Incidentes antes de salvar o pedido.',
        });
        return 'blocked';
      }
      return 'saved';
    } catch (err) {
      if (err instanceof FirebaseError) {
        selectTab('incidentes');
        setSubmitError(err.message);
        return 'blocked';
      }
      throw err;
    }
  }

  async function preparePedidoSubmit(values: Pedido): Promise<PedidoSubmitPreparation | false> {
    if (!prepareSubmit) return { enderecoCopyPlan: null };

    const selection: ConfirmedPedidoSubmitPreparation['selection'] = {
      clientePedidoOuterRef: values.clientePedidoOuterRef,
      enderecoFiscalOuterRef: values.enderecoFiscalOuterRef,
      enderecoFreteOuterReference: values.freteInicial?.enderecoFreteOuterReference ?? null,
    };
    const confirmed = confirmedPreparationRef.current;
    if (
      confirmed?.prepareSubmit === prepareSubmit &&
      confirmed.selection.clientePedidoOuterRef === selection.clientePedidoOuterRef &&
      confirmed.selection.enderecoFiscalOuterRef === selection.enderecoFiscalOuterRef &&
      confirmed.selection.enderecoFreteOuterReference === selection.enderecoFreteOuterReference
    ) {
      return confirmed.preparation;
    }

    confirmedPreparationRef.current = null;
    const preparation = await prepareSubmit(values);
    if (preparation !== false && preparation.enderecoCopyPlan !== null) {
      confirmedPreparationRef.current = { prepareSubmit, selection, preparation };
    }
    return preparation;
  }

  // Two save paths share one handler: the primary submit ("Salvar"/"Criar")
  // navigates away; "Salvar e continuar editando" reloads in place. The footer's
  // continue button runs the same RHF validation programmatically with the
  // explicit `continueEditing` intent.
  async function handleSubmit(values: Pedido, continueEditing: boolean) {
    setSubmitError(null);
    if (
      pedidoTikTok &&
      itensTravados &&
      form.formState.dirtyFields._itensFlat &&
      !podeVincularItemTikTok
    ) {
      setSubmitError('O pedido ou a NF-e mudou. Recarregue para conferir o vínculo do produto.');
      return;
    }
    let incidenteSaved = false;
    try {
      const preparation = await preparePedidoSubmit(values);
      if (preparation === false) return;

      const incidenteResult = await flushIncidentesPendentes();
      if (incidenteResult === 'blocked') return;
      incidenteSaved = incidenteResult === 'saved';

      const freteEditado = Boolean(form.formState.dirtyFields.freteInicial);
      const saved = await onSubmit(
        values,
        form.formState.dirtyFields as Readonly<Record<string, unknown>>,
        { continueEditing, incidenteSaved, preparation },
      );
      if (saved !== false) confirmedPreparationRef.current = null;
      if (saved === false && incidenteSaved) {
        notifications.show({
          color: 'yellow',
          title: 'Incidente salvo; pedido pendente',
          message: 'O incidente foi gravado, mas o pedido ainda precisa ser revisado e salvo.',
        });
      }
      // "Salvar e continuar editando" stays on the page; re-baseline the form to
      // the just-saved values so it's no longer dirty — otherwise the unsaved-
      // changes guard would prompt on the next navigation (and a hard reload here
      // would trip its `beforeunload` confirmation). Skip when the save did not
      // commit (`false`: conflict / nothing changed) so edits stay dirty.
      if (continueEditing && saved !== false) {
        const current = form.getValues();
        // An untouched freight block was saved as it is stored, not as this form
        // loaded it: a payment may have advanced it since. Keeping the old copy
        // here would let the next freight edit write it back.
        const freteInicial =
          pedidoId !== undefined && defaultValues !== undefined && !freteEditado
            ? (defaultValues.freteInicial ?? null)
            : values.freteInicial;
        const rewritten = aplicarPlanoDeCopiaDeEndereco(
          { ...values, freteInicial },
          preparation.enderecoCopyPlan,
        );
        form.reset({
          ...current,
          enderecoFiscalOuterRef: rewritten.enderecoFiscalOuterRef,
          freteInicial: rewritten.freteInicial as PedidoFormState['freteInicial'],
        });
      }
    } catch (err) {
      if (err instanceof FirebaseError) {
        setSubmitError(
          incidenteSaved
            ? `O incidente foi salvo, mas o pedido não pôde ser salvo: ${err.message}`
            : err.message,
        );
        return;
      }
      throw err;
    }
  }

  // Invalid pedido fields still block the pedido write, but they must not make
  // incidente operations unreachable: legacy pedidos may lack fields the
  // current editor requires, and operators still need to record or delete an
  // incidente on those documents. Flush the independent subcollection first,
  // then keep the pedido on screen and route to its validation errors.
  async function onInvalid(errors: FieldErrors<PedidoFormState>) {
    setSubmitError(null);
    // Incidentes can be flushed even when the pedido itself is invalid. Keep
    // the same pre-write gate here so choosing “Revisar” never persists that
    // independent subcollection behind the cancelled address-copy decision.
    const preparation = await preparePedidoSubmit(form.getValues() as unknown as Pedido);
    if (preparation === false) return;
    const incidenteResult = await flushIncidentesPendentes();
    if (incidenteResult === 'blocked') return;

    if (incidenteResult === 'saved') {
      notifications.show({
        color: 'yellow',
        title: 'Incidente salvo; pedido inválido',
        message: 'O incidente foi gravado, mas corrija os campos do pedido antes de salvá-lo.',
      });
    }

    const summary = summarizePedidoErrors(Object.keys(errors));
    if (summary.firstTab && (!activeTab || !summary.errorTabValues.has(activeTab))) {
      setActiveTab(summary.firstTab);
    }
    notifications.show({ color: 'red', message: summary.message });
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    void form.handleSubmit((values) => handleSubmit(values, false), onInvalid)(event);
  }

  function handleSaveAndContinue() {
    void form.handleSubmit((values) => handleSubmit(values, true), onInvalid)();
  }

  // Tabs containing invalid fields. Read the `formState.errors` proxy during
  // render (RHF mutates it in place, so it's not a usable memo dep) — this
  // subscribes the form to error changes, just like ObjectView.
  const errorTabs = new Set<string>();
  for (const key of Object.keys(form.formState.errors)) {
    const tab = TAB_OF_FIELD[key];
    if (tab) errorTabs.add(tab);
  }

  // Red text + error icon for a tab with invalid fields (mirrors SectionTabs).
  function tabErrorProps(value: string) {
    const hasError = errorTabs.has(value);
    return {
      // `c` (text color), not `color`: `color` only re-tints the active tab.
      c: hasError ? 'red' : undefined,
      'data-error': hasError || undefined,
      rightSection: hasError ? (
        <IconExclamationCircle size={14} role="img" aria-label="contém campos inválidos" />
      ) : undefined,
    };
  }

  const disabled = !canWrite;
  // The `cancelado` copy that holds a note moved by "Desvincular NF-e".
  const ehCopiaDesvinculo = defaultValues?.nfeDesvinculadaDe != null;

  // Edit-capability locking (port of legacy `travar_pedido` / `travar_fiscal`,
  // `cadastroPedidoProvider.dart:134-145` + `pedidoCadastro.dart:396-609`):
  //  - items + general data (Principal tab) lock once the estado leaves the
  //    cart/checkout phase (`travarInclusaoProduto`);
  //  - the Fiscal tab locks once any NF-e is aprovada.
  // The `canWrite` permission gate applies on top. The legacy read the NF-e once
  // (async, racy); the reactive `useSnapshot` here keeps the lock in step live.
  // `liveEstado` (the persisted snapshot estado) is the right source — matching
  // the legacy "loaded estado" — and avoids subscribing the whole form to a watch.
  const estadoNow: EstadoPedido = liveEstado ?? ESTADO_PEDIDO.iniciado;
  const nfeQuery = useMemo(
    () =>
      pedidoId
        ? buildQuery(nfeCollection.ref(db, { pedidoId }), [
            orderByField('ultima_modificacao', 'desc'),
            limit(1),
          ])
        : null,
    [db, pedidoId],
  );
  const { data: nfeData, loading: nfeLoading, fromCache: nfeFromCache } = useSnapshot(nfeQuery);
  const nfeEstado = nfeData?.[0]?.data?.estado ?? null;
  const nfeAprovada = nfeEstado === ESTADO_NFE.aprovada;
  // A cancelada / numeração-inutilizada NF-e also locks the Fiscal tab and
  // pagamentos — and hard, without the aprovada-only pedido-estado carve-outs.
  const nfeEncerrada = nfeEstado != null && nfeFiscalEncerrada(nfeEstado);
  const nfeBloqueiaFiscal = nfeAprovada || nfeEncerrada;
  // Default-deny both NF-e-gated tabs (Fiscal + Pagamento) while the snapshot is
  // still resolving (edit mode): an aprovada/cancelada/inutilizada NF-e must not
  // be editable in the load window before the subscription lands.
  const nfeCarregando = pedidoId != null && nfeLoading;
  const itensTravados = travarInclusaoProduto(estadoNow);
  const pedidoTikTok = defaultValues?.marketplace?.tipo === MARKETPLACE_PEDIDO_TIPO.tiktok;
  const podeVincularItemTikTok =
    pedidoTikTok &&
    canWrite &&
    estadoNow === ESTADO_PEDIDO.pago &&
    !nfeCarregando &&
    nfeFromCache === false &&
    nfeData?.length === 0;
  // Estado lock (legacy `travar_pedido`): items + general data, the Frete tab,
  // the Devolução tab and the footer desconto all lock once the pedido leaves the
  // cart/checkout phase. Observações internas is the sole exception — always
  // editable (legacy `pedidoCadastro.dart:532`), so it stays on the bare
  // write-permission `disabled`.
  const dadosGeraisDisabled = disabled || itensTravados;
  // The one general field that outlives that lock: a quote closed, or even paid,
  // without a cliente must still get its FIRST one (label and NF-e need it).
  // Read from the SAVED pedido, so it locks again as soon as one is stored.
  const podeIncluirClienteTardio =
    canWrite &&
    pedidoId != null &&
    defaultValues != null &&
    defaultValues.clientePedidoOuterRef == null &&
    permiteIncluirClienteTardio(estadoNow) &&
    !ehCopiaDesvinculo &&
    !nfeCarregando &&
    nfeFromCache === false &&
    !nfeBloqueiaFiscal;
  // Default-deny: while the NF-e snapshot is still resolving (edit mode), keep
  // Fiscal locked so an aprovada NF-e can't be bypassed in the load window.
  const fiscalDisabled = disabled || nfeBloqueiaFiscal || nfeCarregando;
  // Pagamento lock (legacy `canSavePagamentos`): an aprovada NF-e blocks payment
  // edits except in the carve-out estados (`travarPagamentoComNFe`); a cancelada /
  // inutilizada NF-e blocks them outright. No blocking NF-e → pagamentos stay
  // editable regardless of estado — a soft "unexpected payment" warning
  // (PagamentosSection) covers the already-paid case instead. The rule lives in
  // `pagamentosTravadosPorNFe` (schemas) so the Link Pgto tab and the server's
  // link gate read the SAME predicate instead of a second copy of it.
  const pagamentosBloqueadosPorNFe = pagamentosTravadosPorNFe(nfeEstado, estadoNow);
  const pagamentosTravados = nfeCarregando || pagamentosBloqueadosPorNFe;
  const dadosGeraisLockNotice = itensTravados
    ? `Edição bloqueada — pedido no estado "${ESTADO_PEDIDO_LABELS[estadoNow]}". Dados gerais, itens, frete e devolução só podem ser editados na fase de carrinho/checkout — exceto o endereço de entrega, liberado até a compra da etiqueta.`
    : null;
  const nfeEstadoLabel = nfeEstado ? ESTADO_NFE_LABELS[nfeEstado] : null;
  const fiscalLockNotice = nfeBloqueiaFiscal
    ? `Dados fiscais bloqueados — a NF-e deste pedido está "${nfeEstadoLabel}".`
    : null;
  const pagamentoLockNotice = pagamentosBloqueadosPorNFe
    ? `Pagamentos bloqueados — a NF-e deste pedido está "${nfeEstadoLabel}".`
    : null;

  return (
    // noValidate: Zod owns validation — native constraint validation would
    // silently block the submit when a `required` control is empty inside a
    // hidden tab (see ObjectView's form for the full story).
    <form
      noValidate
      onSubmit={handleFormSubmit}
      // Flex column that fills the page (the page Stack sets a viewport-tall
      // min-height): the tab area grows so the sticky footer is pushed to the
      // bottom even when a tab's content is short — it no longer floats up.
      style={{
        display: 'flex',
        flexDirection: 'column',
        flexGrow: 1,
        minHeight: 0,
        gap: 'var(--mantine-spacing-md)',
      }}
    >
      {/*
        The marketplace dispute overlay (#1322), ABOVE the tabs on purpose.
        Every other notice in this form is scoped to the tab it constrains, but
        this one exists because the pedido looks perfectly healthy: during a
        mediation ML keeps the order `paid`, so `estado` reads "Pago", the
        cliente is bound, the endereço is valid and the frete is fine. An
        operator who never opens the Incidentes tab has, until now, had nothing
        at all telling them the money is about to be refunded.
      */}
      <BloqueioMarketplaceAlert bloqueio={defaultValues ?? undefined} />
      {/* The two ends of a "Desvincular NF-e" move (server-owned fields). */}
      <DesvinculoNfeAlert pedido={defaultValues ?? undefined} />

      <div style={{ flex: '1 0 auto', minHeight: 0 }}>
        <Tabs
          value={activeTab}
          onChange={selectTab}
          keepMounted={false}
          // Inactive ordinary tabs still unmount. The Incidentes panel opts into
          // keepMounted below, and display-none keeps its effects alive as well
          // as its React state (Mantine's Activity mode suspends effects).
          keepMountedMode="display-none"
        >
          <Tabs.List>
            <Tabs.Tab value="principal" {...tabErrorProps('principal')}>
              Principal
            </Tabs.Tab>
            <Tabs.Tab value="fiscal" {...tabErrorProps('fiscal')}>
              Fiscal
            </Tabs.Tab>
            <Tabs.Tab value="frete" {...tabErrorProps('frete')}>
              Frete
            </Tabs.Tab>
            <Tabs.Tab value="pagamento" {...tabErrorProps('pagamento')}>
              Pagamento
            </Tabs.Tab>
            {visibleTabs.has('link-pgto') && (
              <Tabs.Tab value="link-pgto" {...tabErrorProps('link-pgto')}>
                Link Pgto
              </Tabs.Tab>
            )}
            {visibleTabs.has('incidentes') && (
              <Tabs.Tab value="incidentes" {...tabErrorProps('incidentes')}>
                <span>Incidentes</span>
                {incidenteDirty && (
                  <Badge
                    component="span"
                    size="xs"
                    color="orange"
                    variant="light"
                    ml="xs"
                    aria-label="alterações de incidente não salvas"
                  >
                    Pendente
                  </Badge>
                )}
              </Tabs.Tab>
            )}
            {visibleTabs.has('devolucao') && (
              <Tabs.Tab value="devolucao" {...tabErrorProps('devolucao')}>
                Devolução
              </Tabs.Tab>
            )}
            {visibleTabs.has('checkout') && (
              // Read-only (checkout is a dispatch audit log): no tabErrorProps —
              // nothing here validates.
              <Tabs.Tab value="checkout">Checkout</Tabs.Tab>
            )}
            <Tabs.Tab value="estado" {...tabErrorProps('estado')}>
              Estado/Histórico
            </Tabs.Tab>
            {/* Read-only (#408): no tabErrorProps — nothing here validates. */}
            <Tabs.Tab value="estoque">Estoque</Tabs.Tab>
            {/* Read-only audit feed: no tabErrorProps — it owns no form field. */}
            <Tabs.Tab value="modificacoes">Modificações</Tabs.Tab>
          </Tabs.List>

          <Tabs.Panel value="principal" pt="md">
            {dadosGeraisLockNotice && (
              <Alert color="yellow" icon={<IconLock size={16} />} mb="md">
                {dadosGeraisLockNotice}
              </Alert>
            )}
            {/* Vendedor is not passed in: the tab reads it off the form, so the
                value shown and the value saved are the same one. */}
            <PrincipalTab
              sugerirListaDaIntegracao={!!novoDefaults}
              form={form}
              db={db}
              disabled={dadosGeraisDisabled}
              observacoesDisabled={disabled}
              podeVincularItemTikTok={podeVincularItemTikTok}
              podeIncluirClienteTardio={podeIncluirClienteTardio}
              pedidoId={pedidoId}
            />
          </Tabs.Panel>

          <Tabs.Panel value="fiscal" pt="md">
            <NfeLockNotice loading={nfeCarregando} lockText={fiscalLockNotice} />
            <FiscalTab form={form} db={db} disabled={fiscalDisabled} />
          </Tabs.Panel>

          <Tabs.Panel value="frete" pt="md">
            {dadosGeraisLockNotice && (
              <Alert color="yellow" icon={<IconLock size={16} />} mb="md">
                {dadosGeraisLockNotice}
              </Alert>
            )}
            <FreteTab
              form={form}
              db={db}
              disabled={dadosGeraisDisabled}
              pedidoId={pedidoId}
              liberarEnderecoAteEtiqueta={!disabled}
              cepCotado={cepCotado}
              onCepCotadoChange={setCepCotado}
            />
          </Tabs.Panel>

          <Tabs.Panel value="pagamento" pt="md">
            {pedidoId ? (
              <>
                <NfeLockNotice loading={nfeCarregando} lockText={pagamentoLockNotice} />
                <PagamentosSection
                  pedidoId={pedidoId}
                  disabled={disabled || pagamentosTravados}
                  estado={estadoNow}
                  // The PERSISTED total + devolução (the live doc behind
                  // `defaultValues`), not the form's unsaved edits: the server
                  // reconcile compares payments against the STORED values, so the
                  // "valor restante" autofill must too. `getValues` is only the
                  // fallback for a form with no loaded doc.
                  pedidoCobertura={{
                    valorCobrado:
                      defaultValues?.valorCobrado ?? form.getValues('valorCobrado') ?? 0,
                    ehSaida: !isEntrada,
                    itensDevolvidos: defaultValues?.itensDevolvidos ?? null,
                  }}
                />
              </>
            ) : (
              // Payment is fully ported (PagamentosSection above); it's just
              // unavailable until the doc exists, since pagamentos are a
              // subcollection keyed by pedidoId. Match the sibling create-mode
              // empty states (Estoque / Estado / Incidentes): a dimmed hint, never
              // an "em breve, use o app antigo" placeholder.
              <Text c="dimmed" size="sm">
                Salve o pedido para registrar pagamentos.
              </Text>
            )}
          </Tabs.Panel>

          {visibleTabs.has('link-pgto') && (
            // keepMounted + a first-activation latch, exactly like Incidentes
            // (the Tabs above unmount every other inactive panel): a half-typed
            // vaquinha must survive a glance at the Pagamento tab. Create mode has
            // no draft to keep, so its panel unmounts like any ordinary one.
            <Tabs.Panel value="link-pgto" pt="md" keepMounted={Boolean(pedidoId && defaultValues)}>
              {pedidoId && defaultValues ? (
                linkPgtoOpened && (
                  <LazyLinkPagamentoTab
                    pedidoId={pedidoId}
                    // The live snapshot doc (EditarPedidoView re-passes it on every
                    // emission), NOT `form.getValues`: the links are sized against
                    // the PERSISTED total and devolução the server reconciles with,
                    // never the operator's unsaved edits.
                    pedido={defaultValues}
                    estado={estadoNow}
                    formDirty={form.formState.isDirty}
                    fromCache={fromCache ?? false}
                    nfeEstado={nfeEstado}
                    nfeCarregando={nfeCarregando}
                  />
                )
              ) : (
                <Text c="dimmed" size="sm">
                  Salve o pedido para gerar links de pagamento.
                </Text>
              )}
            </Tabs.Panel>
          )}

          {visibleTabs.has('incidentes') && (
            <Tabs.Panel value="incidentes" pt="md" keepMounted>
              {incidentesOpened && (
                <LazyIncidentesTab
                  pedidoDirty={form.formState.isDirty}
                  pedidoId={pedidoId}
                  disabled={disabled}
                  onDirtyChange={handleIncidenteDirtyChange}
                  flushRef={incidenteFlushRef}
                  // ⚠️ The ML claim lives on the account the pedido came through.
                  // Absent for a pedido with no integração, which is exactly when
                  // the panel must not render.
                  integracaoId={
                    defaultValues?.integracaoPedidoOuterRef
                      ? idFromRef(defaultValues.integracaoPedidoOuterRef)
                      : null
                  }
                  // Only a sale lists its devoluções here.
                  quantasDevolucoes={defaultValues?.entradasRelacionadas?.length ?? 0}
                  linhasSemProdutoAmazon={linhasAmazon}
                />
              )}
            </Tabs.Panel>
          )}

          {visibleTabs.has('devolucao') && (
            <Tabs.Panel value="devolucao" pt="md">
              {dadosGeraisLockNotice && (
                <Alert color="yellow" icon={<IconLock size={16} />} mb="md">
                  {dadosGeraisLockNotice}
                </Alert>
              )}
              <DevolucaoTab
                form={form}
                db={db}
                disabled={dadosGeraisDisabled}
                pedidoId={pedidoId}
              />
            </Tabs.Panel>
          )}

          {visibleTabs.has('checkout') && (
            <Tabs.Panel value="checkout" pt="md">
              <CheckoutTab pedidoId={pedidoId} />
            </Tabs.Panel>
          )}

          <Tabs.Panel value="estado" pt="md">
            <EstadoHistoricoTab
              form={form}
              // A desvinculo copy stays `cancelado`: moving it into a stock
              // estado would apply the original's stock a second time.
              disabled={disabled || estadoFixo || ehCopiaDesvinculo}
              pedidoId={pedidoId}
              bloqueio={defaultValues ?? undefined}
            />
          </Tabs.Panel>

          <Tabs.Panel value="estoque" pt="md">
            <EstoqueSyncTab pedidoId={pedidoId} />
          </Tabs.Panel>

          <Tabs.Panel value="modificacoes" pt="md">
            <ModificacoesTab pedidoId={pedidoId} />
          </Tabs.Panel>
        </Tabs>
      </div>

      <PedidoFooter
        form={form}
        db={db}
        pedidoId={pedidoId}
        canWrite={canWrite}
        disabled={disabled}
        descontoDisabled={dadosGeraisDisabled}
        submitLabel={submitLabel}
        isSubmitting={form.formState.isSubmitting}
        submitError={submitError}
        ehSaida={!isEntrada}
        onSaveAndContinue={pedidoId ? handleSaveAndContinue : undefined}
      />
    </form>
  );
}
