'use client';

import { useSavedDeletion } from '@/lib/auth/savedDeletion';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Alert, Anchor, Stack } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { z } from 'zod';
import {
  AfterSaveBlockedError,
  type FieldConfig,
  ObjectView,
  stripMarkedForDeletion,
} from '@delfrance/ui';
import { PERM } from '@delfrance/auth';
import {
  type Anexo,
  type ComponentesKit,
  type Foto,
  type ImpostoProduto,
  type PrecosMap,
  type ProdutoExtraData,
  type Video,
  buildFotoRefs,
  camposDeKitDoPatch,
  deriveFotosArquivosIds,
  ehKitVirtualEfetivo,
  ehMembroUnicoImplicito,
  idFromRefOrNull,
  normalizeVariacoesUid,
  parseFakePath,
  produtoPageIssues,
  sortGrupoUids,
} from '@delfrance/schemas';
import { buildQuery, limit, orderByField, whereArrayContains, whereEqual } from '@delfrance/data';
import {
  ProdutoReferencedError,
  deleteProdutoCascade,
  kitStatusChangeDoSave,
  propagateKitStatusToChildren,
  type KitStatusChange,
} from '@delfrance/data/produto';
import { useDocSnapshot, useSnapshot } from '@delfrance/data/hooks';
import { uploadProductImage } from '@delfrance/storage';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { grupoDeVariacoesCollection } from '@/lib/data/grupoDeVariacoesCollection';
import { listaDePrecosCollection } from '@/lib/data/listaDePrecosCollection';
import { buildProdutoTransactionWrites, createClientProdutoPort } from '@/lib/produtos/clientPort';
import {
  CAMPO_MUDANCAS_REFERENCIAS,
  CAMPO_REFERENCIAS,
  escritasDeReferencias,
  type FotoEditavel,
  type MudancasReferencias,
  separarFotosArquivadas,
} from '@/lib/produtos/fotosReferencia';
import { MENSAGEM_FICHA_LI_PENDENTE } from '@/lib/loja-integrada/fichaAnuncio';
import { exigirComposicaoDasVariacoes } from '@/lib/produtos/kitChildren';
import { exigirRascunhosShopeeSalvos } from '@/lib/produtos/rascunhoShopeePendente';
import { getFirebaseFirestore, getFirebaseStorage } from '@/lib/firebase/client';
import { useAuth, usePermission } from '@/lib/auth';
import { ContextPanel } from '@/components/erp-mcp/ContextPanel';
import { ERP_MCP_ENABLED } from '@/lib/erp-mcp/enabled';
import { useErpMcp } from '@/lib/erp-mcp/useErpMcp';
import { useKitNativoShopee } from '@/lib/shopee/kitNativo';
import { AmazonVinculosTab } from '../../_components/amazon/AmazonVinculosTab';
import { AnexoManager } from '../../_components/AnexoManager';
import { PhotoManager } from '@/components/photo-manager/PhotoManager';
import { CustoField } from '../../_components/CustoField';
import { EditarProdutoHeader, isProdutoPending } from '../../_components/EditarProdutoHeader';
import { LojaIntegradaTab } from '../../_components/loja-integrada/LojaIntegradaTab';
import { MercadoLivreTab } from '../../_components/mercado-livre/MercadoLivreTab';
import { ShopeeTab } from '../../_components/shopee/ShopeeTab';
import { EhKitField } from '../../_components/EhKitField';
import { EstoqueManager } from '../../_components/EstoqueManager';
import { ExtraDataManager } from '../../_components/ExtraDataManager';
import { FotosReferenciaPanel } from '../../_components/FotosReferenciaPanel';
import { ImpostoManager } from '../../_components/ImpostoManager';
import { KitManager, stripKitForSave } from '../../_components/KitManager';
import {
  KitVariacoesManager,
  type ComposicaoDasVariacoes,
  type KitVariacoesFlush,
} from '../../_components/KitVariacoesManager';
import { ModificacoesManager } from '../../_components/ModificacoesManager';
import { PrecoCustoManager, stripPrecosForSave } from '../../_components/PrecoCustoManager';
import { ProductAssistantFormHost } from '../../_components/ProductAssistantFormHost';
import {
  assistantObjectViewFields,
  type StageAssistantKit,
  type StageAssistantVariations,
} from '../../_components/productAssistantFormBridge';
import { VariationPricesField } from '../../_components/VariationPricesEditor';
import { VideoManager } from '../../_components/VideoManager';
import {
  VariationManager,
  type ChildrenFlush,
  type VariationPriceEdits,
  type VariationConversion,
  type VariationRow,
} from '../../_components/VariationManager';
import {
  PRODUTO_EXCLUDED_FIELDS,
  PRODUTO_PERSISTENT_SECTIONS,
  PRODUTO_SECTIONS_EDITAR,
  PRODUTO_TRANSIENT_FIELDS,
  SECTION_AMAZON,
  SECTION_CONTEXT,
  SECTION_HISTORICO,
  SECTION_KIT,
  SECTION_LOJA_INTEGRADA,
  SECTION_MERCADO_LIVRE,
  SECTION_SHOPEE,
  SECTION_VARIACOES,
  produtoFieldOverrides,
  produtoFieldOverridesEditar,
  produtoObjectViewSchema,
} from '../../_components/produtoFields';

/** Max referencing kits listed in the #246 promotion warning (a capped preview). */
const REFERENCED_BY_DISPLAY = 5;
const EMPTY_ASSISTANT_MARKS: ReadonlySet<string> = new Set();

/**
 * Edit-only page schema: the shared produto page model (which already carries
 * the `mercadoLivre` and `shopee` tab anchors) plus edit-only UI-anchor keys
 * whose only job is giving each tab a field
 * descriptor — the tabs are self-contained; nothing is read from or written to
 * the form value. Edit-only because a modification history, an Amazon link and a
 * Loja Integrada listing all need a SAVED produto, and there is nothing useful to
 * show for one that does not exist yet.
 */
const produtoEditarSchema = produtoObjectViewSchema.extend({
  modificacoes: z.null().default(null),
  amazon: z.null().default(null),
  lojaIntegrada: z.null().default(null),
  // The reference photos staged for deletion (ids): `FotosReferenciaPanel`.
  [CAMPO_REFERENCIAS]: z.array(z.string()).nullable().default(null),
  ...(ERP_MCP_ENABLED ? { contextoMcp: z.null().default(null) } : {}),
});

/** The same screen for whoever may not use the MCP: its tab is left out. */
const SECTIONS_SEM_MCP = PRODUTO_SECTIONS_EDITAR.filter((s) => s !== SECTION_CONTEXT);
const EXCLUDED_SEM_MCP = [...PRODUTO_EXCLUDED_FIELDS, 'contextoMcp'];

/** The shared transient keys plus the edit-only tab anchors. */
const PRODUTO_TRANSIENT_FIELDS_EDITAR = [
  ...PRODUTO_TRANSIENT_FIELDS,
  'modificacoes',
  'amazon',
  'lojaIntegrada',
  'contextoMcp',
  CAMPO_REFERENCIAS,
  CAMPO_MUDANCAS_REFERENCIAS,
];

/** A doc that fails its schema reaches this page raw, so its name may be anything at all. */
function textoOuNulo(valor: unknown): string | null {
  return typeof valor === 'string' ? valor : null;
}

/**
 * KNOWN #9 (#1911 P11 review, round 2): does a SAVED variation child, as the
 * VariationManager publishes it (its staged patch merged over the stored doc),
 * differ from the stored child (`gravado`, the page's own snapshot of the same
 * `paiId` query) in a field this page's save writes onto it — `nome`, `sku`,
 * `variacoesUid`? The Shopee publish reads the STORED child (`model_sku` from
 * `sku`, the tier options from `variacoesUid`); `nome` it does not send, but it
 * is an unsaved produto edit all the same, as any field the form's `isDirty`
 * counts. EXACT comparison, no fold: a SKU `'CAM-P '` against `'CAM-P'` is an
 * edit the flush writes verbatim, so it stays distinct; the same options in
 * another order also read as diverging (the flush re-sorts them through
 * `normalizeVariacoesUid`, which this does not re-derive — erring closed until
 * the save). Both sides already read an absent stored `sku` as `''` and an
 * absent `variacoesUid` as `[]`, so those compare equal. `gravado === undefined`
 * (that id is not in the page's snapshot yet: one listener ahead of the other)
 * reads as diverging — a lag only CLOSES the «Publicar» gate, for as long as it
 * lasts.
 */
function filhoSalvoDivergeDoGravado(row: VariationRow, gravado: VariationRow | undefined): boolean {
  if (gravado === undefined) return true;
  return (
    row.nome !== gravado.nome ||
    row.sku !== gravado.sku ||
    row.variacoesUid.length !== gravado.variacoesUid.length ||
    row.variacoesUid.some((uid, i) => uid !== gravado.variacoesUid[i])
  );
}

export default function EditarProdutoPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const { allowed: canWrite } = usePermission(PERM.produto.write);
  const { allowed: showMcp } = useErpMcp();
  const { allowed: canDelete, canDeleteNow } = useSavedDeletion();
  const db = getFirebaseFirestore();
  const storage = getFirebaseStorage();
  // Client adapter for the framework-agnostic produto use-cases (kit-status
  // propagation, reference guard + cascade delete).
  const port = useMemo(() => createClientProdutoPort(db), [db]);

  // Variation groups (live) — shared between the Variações tab and the
  // save-time normalization in `deriveOnSave`. Bounded query (orderBy +
  // limit), matching the /variacoes TableView shape: the staging rules are
  // Flutter-owned and may reject unbounded collection scans.
  const gruposQuery = useMemo(
    () => buildQuery(grupoDeVariacoesCollection.ref(db, {}), [orderByField('ordem'), limit(200)]),
    [db],
  );
  const gruposSnap = useSnapshot(gruposQuery);
  const grupos = useMemo(() => gruposSnap.data ?? [], [gruposSnap.data]);

  // Listas de preços (live, bounded) — feed the Preço e custo tab.
  const listasQuery = useMemo(
    () => buildQuery(listaDePrecosCollection.ref(db, {}), [orderByField('nome'), limit(200)]),
    [db],
  );
  const listasSnap = useSnapshot(listasQuery);
  const listas = useMemo(() => listasSnap.data ?? [], [listasSnap.data]);

  // Lifted from the VariationManager: the user's group selection (null until
  // touched) and the staged-children flush, committed after the parent saves.
  const groupsRef = useRef<string[] | null>(null);
  const flushChildrenRef = useRef<ChildrenFlush | null>(null);
  const conversionRef = useRef<VariationConversion | null>(null);
  const preparedConversionRef = useRef<ReturnType<VariationConversion['prepare']> | null>(null);
  const pendingKitReuse = useRef<Record<string, string>>({});
  const variationPriceEditsRef = useRef<VariationPriceEdits | null>(null);
  // Staged per-variation kit maps (the "Gerar Variações" grid), flushed AFTER
  // the variation-children flush so the child docs exist.
  const flushKitVariacoesRef = useRef<KitVariacoesFlush | null>(null);
  // The recipe each variation would have after the save, for `validate` below. The
  // Kit tab is a persistent section, so it is published from the page load on.
  const composicaoVariacoesRef = useRef<ComposicaoDasVariacoes | null>(null);
  const kitResetRevision = useRef(0);
  const assistantKitStageRef = useRef<StageAssistantKit | null>(null);
  const assistantVariationStageRef = useRef<StageAssistantVariations | null>(null);
  const [assistantResetRevision, setAssistantResetRevision] = useState(0);
  const [assistantMarkState, setAssistantMarkState] = useState<{
    produtoId: string;
    fields: ReadonlySet<string>;
  }>();
  const [assistantHandoffId, setAssistantHandoffId] = useState<string>();
  const assistantMarks = useMemo(() => {
    const fields =
      assistantMarkState?.produtoId === params.id
        ? assistantMarkState.fields
        : EMPTY_ASSISTANT_MARKS;
    return assistantHandoffId === params.id ? new Set([...fields, 'variacoes']) : fields;
  }, [assistantMarkState, assistantHandoffId, params.id]);
  const assistantFields = useMemo(
    () => assistantObjectViewFields(assistantMarks),
    [assistantMarks],
  );
  const markVariationsHandoff = useCallback(() => setAssistantHandoffId(params.id), [params.id]);
  // The Mercado Livre tab edits its OWN documents (the link subcollection), so
  // it is invisible to this form's `isDirty` — without both of these an operator
  // could edit an anúncio, hit "Salvar alterações", and lose the work with no
  // prompt at all. `mlDirty` arms the leave-guard through `extraDirty`; the
  // flush commits the edits as part of the produto save. Stays null while the
  // tab has never been opened (its editor chunk is not even loaded), which is
  // why the call below is optional.
  const flushMercadoLivreRef = useRef<(() => Promise<void>) | null>(null);
  const [mlDirty, setMlDirty] = useState(false);
  const handleMlDirtyChange = useCallback((dirty: boolean) => setMlDirty(dirty), []);
  // The Shopee tab's DRAFTS (#1911) are outside this form too, but unlike
  // Mercado Livre they are never flushed by this save: each is written only by
  // its own «Salvar rascunho» through apps/shopee's draft route, whose answer
  // can be a 409 that the tab resolves with the operator (D7). So the flag arms
  // the leave-guard (`extraDirty`) and, through the ref, stops the post-save
  // navigation in `onAfterSave` below. The ref is read when that check runs,
  // not when the save started: a draft saved meanwhile no longer blocks. The
  // editor reports with no effect cleanup, so while `<Activity>` hides the tab
  // (it is not a persistent section) its last report stays here, in a
  // component that is always mounted.
  const [shopeeDirty, setShopeeDirty] = useState(false);
  const shopeeDirtyRef = useRef(false);
  const handleShopeeDirtyChange = useCallback((dirty: boolean) => {
    shopeeDirtyRef.current = dirty;
    setShopeeDirty(dirty);
  }, []);
  // What was typed in the Loja Integrada tab follows the same rules, for the same reasons: only its
  // own «Enviar» takes it, so the flag arms the leave-guard and stops the post-save navigation.
  const [liDirty, setLiDirty] = useState(false);
  const liDirtyRef = useRef(false);
  const handleLiDirtyChange = useCallback((dirty: boolean) => {
    liDirtyRef.current = dirty;
    setLiDirty(dirty);
  }, []);
  // The variation set the Kit tab consumes (the per-variation grid + the
  // component-picker exclusion: a kit can't contain itself or its variations).
  // VariationManager publishes the LIVE set (saved + staged) once its tab has
  // mounted — but React `<Activity>` keeps an unvisited tab's effects unmounted,
  // so until something is published we fall back to a page-level snapshot of the
  // saved children (this page component is always mounted, unlike a hidden tab).
  // Only the variation children are kept live here — not every tab's effects.
  const [variationRows, setVariationRows] = useState<VariationRow[]>([]);
  const [divergentVariationCount, setDivergentVariationCount] = useState(0);
  const [variationPriceDirty, setVariationPriceDirty] = useState(false);
  const [variationDraftDirty, setVariationDraftDirty] = useState(false);
  // A per-variation kit composition staged in the Kit tab's grid
  // («Componentes por variação»), reported by `KitVariacoesManager` and written
  // onto the child only by `flushKitVariacoesRef` in `onAfterSave`. Outside
  // this form like the variation price above, so it arms the same two things:
  // the leave-guard (`extraDirty`) and a Shopee draft's «Publicar» gate
  // (`produtoSujoForaDoFormulario`, KNOWN #9 round 3).
  const [kitVariacoesDirty, setKitVariacoesDirty] = useState(false);
  const produtoDocRef = useMemo(() => produtoCollection.docRef(db, {}, params.id), [db, params.id]);
  const produtoSnap = useDocSnapshot(produtoDocRef);
  const produto = produtoSnap.data?.data;
  const childrenQuery = useMemo(
    () => buildQuery(produtoCollection.ref(db, {}), [whereEqual('paiId', params.id)]),
    [db, params.id],
  );
  const childrenSnap = useSnapshot(childrenQuery);
  // What the Amazon tab reads off the produto, `null` until the doc has loaded.
  // Memoised on the two fields so an unrelated produto write rebuilds nothing.
  const produtoCarregado = produto !== undefined;
  const familiaPaiId = produto?.paiId;
  const familiaFilhoUnicoId = produto?.filhoUnicoId;
  const familiaAmazon = useMemo(
    () => (produtoCarregado ? { paiId: familiaPaiId, filhoUnicoId: familiaFilhoUnicoId } : null),
    [produtoCarregado, familiaPaiId, familiaFilhoUnicoId],
  );
  // What the Loja Integrada tab reads off the produto and its live variations.
  // Pending too while another produto's doc loads: the last one's is still in hand.
  const produtoPendente = isProdutoPending(produtoSnap);
  const nomeGravado = produto?.nome;
  const skuGravado = produto?.sku;
  const produtoLi = useMemo(
    () =>
      produtoPendente
        ? undefined
        : {
            paiId: familiaPaiId ?? null,
            nome: textoOuNulo(nomeGravado),
            sku: textoOuNulo(skuGravado),
          },
    [produtoPendente, familiaPaiId, nomeGravado, skuGravado],
  );
  const filhosLi = useMemo(
    () =>
      (childrenSnap.data ?? []).map(({ id, data }) => ({
        id,
        nome: textoOuNulo(data.nome),
        sku: textoOuNulo(data.sku),
      })),
    [childrenSnap.data],
  );
  const savedVariationRows = useMemo<VariationRow[]>(
    () =>
      [...(childrenSnap.data ?? [])]
        .sort((a, b) => (a.data.ordem ?? Infinity) - (b.data.ordem ?? Infinity))
        .map((r) => ({
          key: r.id,
          id: r.id,
          nome: r.data.nome,
          sku: r.data.sku ?? '',
          variacoesUid: r.data.variacoesUid ?? [],
          precos: r.data.precos ?? null,
          implicitMember:
            !!produto &&
            ehMembroUnicoImplicito(
              { ...produto, id: params.id },
              { ...r.data, id: r.id },
              childrenSnap.data?.length ?? 0,
            ),
          deleteMark: false,
        })),
    [childrenSnap.data, produto, params.id],
  );
  const effectiveVariationRows = useMemo(
    () => (variationRows.length > 0 ? variationRows : savedVariationRows),
    [variationRows, savedVariationRows],
  );
  const kitExcludeIds = useMemo(
    () => [
      params.id,
      ...new Set(
        [...savedVariationRows, ...effectiveVariationRows]
          .map((r) => r.id)
          .filter((id): id is string => id !== null),
      ),
    ],
    [params.id, savedVariationRows, effectiveVariationRows],
  );
  const kitVariationRows = useMemo(
    () => effectiveVariationRows.filter((row) => !row.implicitMember),
    [effectiveVariationRows],
  );
  // KNOWN #9 (#1911 P11 review): unsaved produto edits OUTSIDE this form that a
  // Shopee draft's «Publicar» would silently miss — the publish reads the
  // STORED children (their prices, SKUs, the set itself), and the children are
  // written only by this page's save (`flushChildrenRef`). An independent
  // variation price (`variationPriceDirty`), a child staged as new (no doc
  // yet: `id === null`) or marked for deletion, and a staged nome/SKU/options
  // patch of a SAVED child — `VariationRow` carries no per-row dirty flag, so
  // that one is read by comparing the published row with the stored child
  // (`filhoSalvoDivergeDoGravado`). Read off the rows the VariationManager
  // publishes (empty until it mounts — nothing is staged before that). And a
  // staged per-variation kit composition (`kitVariacoesDirty`, round 3): the
  // publish derives each kit model's `seller_stock` from the STORED child
  // composition, so an unsaved one would publish the old composition's stock.
  // Mercado Livre's edits are not threaded: the Shopee publish reads none of
  // them.
  const savedVariationRowsById = useMemo(
    () => new Map(savedVariationRows.map((r) => [r.id, r])),
    [savedVariationRows],
  );
  const produtoSujoForaDoFormulario =
    variationPriceDirty ||
    variationDraftDirty ||
    kitVariacoesDirty ||
    variationRows.some(
      (r) =>
        r.id === null ||
        r.deleteMark ||
        filhoSalvoDivergeDoGravado(r, savedVariationRowsById.get(r.id)),
    );

  // Parent kit-status (#298): when this produto is a variation child (`paiId`
  // set), read its parent once so the page model can enforce "a kit parent ⟹
  // its children are kits" on the CHILD-edit direction. Null ref (a parent
  // produto) → no read.
  const paiId = produtoSnap.data?.data.paiId ?? null;
  const paiDocRef = useMemo(
    () => (paiId ? produtoCollection.docRef(db, {}, paiId) : null),
    [db, paiId],
  );
  const paiSnap = useDocSnapshot(paiDocRef);
  const parentIsKit = paiSnap.data?.data.ehKit === true;
  const possibleImplicitMember =
    !!produto &&
    !!paiSnap.data &&
    ehMembroUnicoImplicito(
      { ...paiSnap.data.data, id: paiSnap.data.id },
      { ...produto, id: params.id },
      null,
    );
  const parentChildrenQuery = useMemo(
    () =>
      possibleImplicitMember && paiId
        ? buildQuery(produtoCollection.ref(db, {}), [whereEqual('paiId', paiId), limit(2)])
        : null,
    [db, paiId, possibleImplicitMember],
  );
  const parentChildrenSnap = useSnapshot(parentChildrenQuery);
  const childFamilyUnverified =
    !!paiId &&
    (produtoSnap.fromCache === true ||
      paiSnap.loading ||
      paiSnap.fromCache === true ||
      !!paiSnap.error ||
      (possibleImplicitMember &&
        (parentChildrenSnap.loading ||
          parentChildrenSnap.fromCache === true ||
          !!parentChildrenSnap.error)));
  const redirectToParent =
    !!paiId &&
    possibleImplicitMember &&
    !childFamilyUnverified &&
    parentChildrenSnap.data?.length === 1 &&
    parentChildrenSnap.data[0]?.id === params.id;
  useEffect(() => {
    if (redirectToParent) router.replace(`/produtos/${paiId}/editar`);
  }, [redirectToParent, paiId, router]);

  // Shopee native kit (step 19, #1527, L4(1)): whether the kit ROOT (`paiId ??
  // id` — a family child's recipe is one model of its parent's listing) has an
  // ACTIVE native-kit link. Drives the NON-BLOCKING notice in the «É kit»
  // field. `null` until this produto's doc has loaded, so a child never reads
  // its own (empty) links first.
  const kitNativoShopee = useKitNativoShopee(
    db,
    produtoSnap.data ? (paiId ?? params.id) : null,
  ).temKitNativo;

  // Kits that use THIS produto as a component (#246). Promoting this produto into
  // a kit while it's still a component creates a kit-of-kit (can corrupt stock),
  // so the "É kit" toggle warns + confirms when this list is non-empty. Same
  // denorm the delete guard queries (`componentesKitKeys` array-contains).
  const referencedByQuery = useMemo(
    () =>
      buildQuery(produtoCollection.ref(db, {}), [
        whereArrayContains('componentesKitKeys', params.id),
        // Fetch one past the display cap so we can flag "+ outros" without an
        // unbounded read — this is a best-effort warning, not an exhaustive list.
        limit(REFERENCED_BY_DISPLAY + 1),
      ]),
    [db, params.id],
  );
  const referencedBySnap = useSnapshot(referencedByQuery);
  const referencedByAll = useMemo(
    () =>
      (referencedBySnap.data ?? [])
        .filter((r) => r.id !== params.id)
        .map((r) => ({ id: r.id, nome: r.data.nome ?? r.id })),
    [referencedBySnap.data, params.id],
  );
  const referencedByKits = useMemo(
    () => referencedByAll.slice(0, REFERENCED_BY_DISPLAY),
    [referencedByAll],
  );
  // True when more kits reference this produto than we display (capped query).
  const referencedByMore = referencedByAll.length > REFERENCED_BY_DISPLAY;
  const assistantCanPromote =
    referencedBySnap.fromCache === false &&
    !referencedBySnap.hasPendingWrites &&
    !referencedBySnap.error &&
    referencedByKits.length === 0;
  // Kit-status bookkeeping (Flutter parity, `produtoTableProvider.dart:556-589`):
  // when `ehKit`/`ehKitVirtual` flips, the existing variation children are
  // synced on save. The flip is read from the SAVE TRANSACTION
  // (`kitStatusChangeDoSave` over `onAfterSave`'s `committed`), never from the
  // form or a pinned snapshot: a form painted from a stale cache diffed against
  // server truth used to propagate a flip the parent never made. This ref holds
  // a propagation that FAILED, so the next save — even a "nothing changed" one —
  // retries it: the children still reflect its `old` side.
  const kitPendente = useRef<KitStatusChange | null>(null);
  const membroUnicoId = produto?.filhoUnicoId ?? null;
  const propagaPreco = produto?.propagatePriceToChildren !== false;

  // The product exists here (edit mode), so the Fotos/Vídeos managers are scoped
  // to this product and uploads are enabled.
  const fields = useMemo<Record<string, FieldConfig>>(
    () => ({
      ...produtoFieldOverridesEditar,
      // Only the parent's counts, so on a variation the switch would do nothing.
      ocultarDaIa: { ...produtoFieldOverridesEditar.ocultarDaIa, hidden: !!paiId },
      propagatePriceToChildren: {
        ...produtoFieldOverrides.propagatePriceToChildren,
        renderInput: (p) => (
          <VariationPricesField
            value={p.value !== false}
            onChange={p.onChange}
            disabled={p.disabled}
            divergentChildren={divergentVariationCount}
            rows={effectiveVariationRows}
            listas={listas}
            listasError={listasSnap.error?.message}
            onPriceChange={(rowKey, listaId, valor) =>
              variationPriceEditsRef.current?.setPrice(rowKey, listaId, valor)
            }
          />
        ),
      },
      // "É kit" with the kit-of-kit promotion warning (#246) and the Shopee
      // native-kit notice (step 19) — editar-only, since both need a SAVED
      // produto (a new one can be neither referenced nor linked).
      ehKit: {
        ...produtoFieldOverrides.ehKit,
        renderInput: (p) => (
          <EhKitField
            label={p.label}
            value={p.value === true}
            onChange={p.onChange}
            disabled={p.disabled}
            referencedByKits={referencedByKits}
            hasMore={referencedByMore}
            loading={referencedBySnap.loading}
            kitNativoShopee={kitNativoShopee}
          />
        ),
      },
      fotos: {
        label: 'Fotos',
        section: 'Fotos',
        prepareForSave: stripMarkedForDeletion,
        renderInput: (p) => (
          <PhotoManager
            db={db}
            grupos={grupos}
            uploadFoto={(file) =>
              uploadProductImage({
                storage,
                db,
                produtoId: params.id,
                bytes: file,
                contentType: file.type,
                originalFilename: file.name,
              }).then(({ id }) =>
                // Defensive: uploadProductImage returns `<produtoId>_<hash>`;
                // recover the hash, falling back to the raw id if the contract ever changes.
                buildFotoRefs(
                  params.id,
                  id.startsWith(`${params.id}_`) ? id.slice(params.id.length + 1) : id,
                ),
              )
            }
            value={(p.value as Foto[] | null) ?? null}
            onChange={p.onChange}
            disabled={p.disabled}
            canArchive
          />
        ),
      },
      [CAMPO_REFERENCIAS]: {
        label: 'Fotos de referência',
        section: 'Fotos',
        renderInput: (p) => (
          <FotosReferenciaPanel
            key={params.id}
            db={db}
            produtoId={params.id}
            grupos={grupos}
            value={(p.value as string[] | null) ?? null}
            onChange={p.onChange}
            disabled={p.disabled}
          />
        ),
      },
      videos: {
        label: 'Vídeos',
        section: 'Vídeos',
        prepareForSave: stripMarkedForDeletion,
        renderInput: (p) => (
          <VideoManager
            produtoId={params.id}
            db={db}
            storage={storage}
            value={(p.value as Video[] | null) ?? null}
            onChange={p.onChange}
            disabled={p.disabled}
          />
        ),
      },
      anexos: {
        label: 'Anexos',
        section: 'Anexos',
        prepareForSave: stripMarkedForDeletion,
        renderInput: (p) => (
          <AnexoManager
            produtoId={params.id}
            db={db}
            storage={storage}
            value={(p.value as Anexo[] | null) ?? null}
            onChange={p.onChange}
            disabled={p.disabled}
          />
        ),
      },
      variacoesUid: {
        label: 'Variações',
        section: SECTION_VARIACOES,
        renderInput: (p) => (
          <VariationManager
            produtoId={params.id}
            // The parent's sole member, so a real variation absorbs it (#1398).
            membroUnicoId={membroUnicoId}
            db={db}
            grupos={grupos}
            gruposError={gruposSnap.error?.message}
            propagatePriceToChildren={propagaPreco}
            value={(p.value as string[] | null) ?? null}
            onChange={p.onChange}
            onGroupsChange={(ids) => {
              groupsRef.current = ids;
            }}
            onRowsChange={setVariationRows}
            onDivergentPriceCountChange={setDivergentVariationCount}
            onPriceDirtyChange={setVariationPriceDirty}
            onDraftDirtyChange={setVariationDraftDirty}
            priceEditsRef={variationPriceEditsRef}
            assistantStageRef={assistantVariationStageRef}
            onAssistantHandoff={markVariationsHandoff}
            flushRef={flushChildrenRef}
            conversionRef={conversionRef}
            disabled={p.disabled}
          />
        ),
      },
      custo: {
        ...produtoFieldOverrides.custo,
        renderInput: (p) => (
          <CustoField
            produtoId={params.id}
            db={db}
            value={(p.value as number | null) ?? null}
            onChange={p.onChange}
            label={p.label}
            hint={p.hint}
            disabled={p.disabled}
            error={p.error}
          />
        ),
      },
      precos: {
        label: 'Preços',
        section: 'Preço e custo',
        prepareForSave: stripPrecosForSave,
        renderInput: (p) => (
          <PrecoCustoManager
            produtoId={params.id}
            db={db}
            listas={listas}
            listasError={listasSnap.error?.message}
            value={(p.value as PrecosMap) ?? null}
            aiMarks={assistantMarks}
            onChange={p.onChange}
            errorTree={p.errorTree}
            disabled={p.disabled}
          />
        ),
      },
      extraData: {
        label: 'Descrição',
        section: 'Descrição',
        renderInput: (p) => (
          <ExtraDataManager
            produtoId={params.id}
            db={db}
            value={(p.value as ProdutoExtraData | null) ?? null}
            onChange={p.onChange}
            errorTree={p.errorTree}
            disabled={p.disabled}
            aiMarks={assistantMarks}
          />
        ),
      },
      estoques: {
        label: 'Estoque',
        section: 'Estoque',
        // Self-contained tab: lists the produto + each variation child, each
        // edited directly (decoupled from this form's save).
        renderInput: (p) => <EstoqueManager produtoId={params.id} db={db} disabled={p.disabled} />,
      },
      impostos: {
        label: 'Impostos',
        section: 'Impostos',
        renderInput: (p) => (
          <ImpostoManager
            produtoId={params.id}
            db={db}
            value={(p.value as ImpostoProduto[] | null) ?? null}
            onChange={p.onChange}
            errorTree={p.errorTree}
            disabled={p.disabled}
          />
        ),
      },
      amazon: {
        label: SECTION_AMAZON,
        section: SECTION_AMAZON,
        // Self-contained tab (step 9): the produto's linked Amazon SKUs and the
        // unlink, gated on the delete permission alone, not on this form's
        // `disabled`. The live children are this page's own query.
        renderInput: () => (
          <AmazonVinculosTab
            produtoId={params.id}
            db={db}
            produto={familiaAmazon}
            filhos={childrenSnap}
          />
        ),
      },
      lojaIntegrada: {
        label: SECTION_LOJA_INTEGRADA,
        section: SECTION_LOJA_INTEGRADA,
        // Self-contained tab (step 11): each click goes through apps/loja-integrada
        // under its own permission, not under this form's `disabled`. No flush: text
        // typed there reaches this page through `onDirtyChange` alone (`liDirty` above).
        renderInput: () => (
          <LojaIntegradaTab
            produtoId={params.id}
            db={db}
            produto={produtoLi}
            filhos={filhosLi}
            produtoSujoForaDoFormulario={produtoSujoForaDoFormulario}
            onDirtyChange={handleLiDirtyChange}
          />
        ),
      },
      shopee: {
        label: 'Shopee',
        section: SECTION_SHOPEE,
        // Self-contained tab (#1529, drafts #1911): the live state of every
        // Shopee listing of this produto, from its link docs, plus the draft
        // editor. It reads only — every write, drafts included, goes through
        // apps/shopee — so it registers NO flush and stays out of
        // `PRODUTO_PERSISTENT_SECTIONS`. Unsaved draft work reaches this page
        // through `onDirtyChange` alone (`shopeeDirty` above); the other way,
        // the staged variation edits (the Kit tab's per-variation
        // compositions included) reach a draft's «Publicar» gate
        // (`produtoSujoForaDoFormulario`, KNOWN #9). Behind
        // `ShopeeTab`, which defers the editor chunk until the tab is opened.
        renderInput: (p) => (
          <ShopeeTab
            produtoId={params.id}
            db={db}
            disabled={p.disabled}
            onDirtyChange={handleShopeeDirtyChange}
            produtoSujoForaDoFormulario={produtoSujoForaDoFormulario}
          />
        ),
      },
      mercadoLivre: {
        label: 'Mercado Livre',
        section: SECTION_MERCADO_LIVRE,
        // Self-contained tab (like Estoque): live link-doc status + the publish
        // action against the apps/mercado-livre backend, decoupled from this
        // form's save.
        //
        // Behind `MercadoLivreTab`, which defers loading the editor chunk until
        // the tab is actually opened — this panel is in
        // `PRODUTO_PERSISTENT_SECTIONS`, so it renders (effects and all) from
        // page load, and without the gate the import would start on every
        // produto edit.
        renderInput: (p) => (
          <MercadoLivreTab
            produtoId={params.id}
            db={db}
            disabled={p.disabled}
            onDirtyChange={handleMlDirtyChange}
            flushRef={flushMercadoLivreRef}
          />
        ),
      },
      contextoMcp: {
        label: SECTION_CONTEXT,
        section: SECTION_CONTEXT,
        renderInput: () => <ContextPanel target={{ scope: 'product', id: params.id }} />,
      },
      modificacoes: {
        label: SECTION_HISTORICO,
        section: SECTION_HISTORICO,
        // Self-contained tab (like Estoque/Mercado Livre): a feed of the
        // produto's unified `historicoDeModificacoes` entries. "Restaurar"
        // STAGES the old value into THIS form (#660) — hence `disabled`, which
        // hides an action a read-only viewer could never commit.
        renderInput: (p) => (
          <ModificacoesManager produtoId={params.id} db={db} disabled={p.disabled} />
        ),
      },
      componentesKit: {
        label: 'Componentes do kit',
        section: SECTION_KIT,
        prepareForSave: stripKitForSave,
        renderInput: (p) => (
          <Stack gap="md">
            <KitManager
              produtoId={params.id}
              db={db}
              value={(p.value as ComponentesKit | null) ?? null}
              onChange={p.onChange}
              disabled={p.disabled}
              excludeIds={kitExcludeIds}
              resetRevisionRef={kitResetRevision}
              assistantStageRef={assistantKitStageRef}
              assistantCanPromote={assistantCanPromote}
              aiMarks={assistantMarks}
            />
            <KitVariacoesManager
              produtoId={params.id}
              db={db}
              grupos={grupos}
              rows={kitVariationRows}
              disabled={p.disabled}
              resetRevisionRef={kitResetRevision}
              flushRef={flushKitVariacoesRef}
              composicaoRef={composicaoVariacoesRef}
              onDirtyChange={setKitVariacoesDirty}
            />
          </Stack>
        ),
      },
    }),
    [
      params.id,
      paiId,
      db,
      storage,
      grupos,
      gruposSnap.error?.message,
      listas,
      listasSnap.error?.message,
      effectiveVariationRows,
      kitVariationRows,
      divergentVariationCount,
      membroUnicoId,
      propagaPreco,
      kitExcludeIds,
      referencedByKits,
      referencedByMore,
      referencedBySnap.loading,
      assistantCanPromote,
      assistantMarks,
      markVariationsHandoff,
      kitNativoShopee,
      familiaAmazon,
      childrenSnap,
      produtoLi,
      filhosLi,
      handleMlDirtyChange,
      handleShopeeDirtyChange,
      handleLiDirtyChange,
      produtoSujoForaDoFormulario,
    ],
  );

  // The editor is the product screen now (the intermediate detail view was
  // removed) — it owns deletion too, behind ObjectView's typed-confirm modal.
  // The reference guard + variation cascade live in the domain use-case
  // (`deleteProdutoCascade`); a still-referenced target throws
  // `ProdutoReferencedError`, which we surface as a notification (any other
  // error — e.g. a FirebaseError from the batch — propagates to ObjectView's
  // alert). Subcollection orphans are swept server-side (#136).
  async function handleDelete(id: string) {
    if (!canDeleteNow()) return;
    if (paiId) return;
    try {
      await deleteProdutoCascade(port, id);
    } catch (err) {
      if (err instanceof ProdutoReferencedError) {
        notifications.show({
          color: 'red',
          title: 'Não é possível excluir',
          message: err.message,
          autoClose: 12_000,
        });
        return;
      }
      throw err;
    }
    router.replace('/produtos');
  }

  if (redirectToParent && paiId) {
    return (
      <Alert color="blue">
        Edite este produto no{' '}
        <Anchor component={Link} href={`/produtos/${paiId}/editar`}>
          cadastro principal
        </Anchor>
        .
      </Alert>
    );
  }

  return (
    <ObjectView
      title={
        <Stack gap="xs">
          <EditarProdutoHeader pending={produtoPendente} />
          {paiId && (
            <Anchor component={Link} href={`/produtos/${paiId}/editar`} size="sm">
              Abrir produto pai
            </Anchor>
          )}
          {childFamilyUnverified && (paiSnap.error || parentChildrenSnap.error) && (
            <Alert color="red">Não foi possível confirmar a família deste produto.</Alert>
          )}
        </Stack>
      }
      schema={produtoEditarSchema}
      collection={produtoCollection}
      db={db}
      currentUserUid={user?.uid ?? ''}
      recordId={params.id}
      headerActions={
        canWrite &&
        !childFamilyUnverified &&
        produtoSnap.loading !== true && (
          <ProductAssistantFormHost
            key={params.id}
            produtoId={params.id}
            db={db}
            canWrite={canWrite}
            listas={listas}
            bridge={{
              grupos,
              resetRevision: assistantResetRevision,
              stageKitComponents: async (changes) =>
                (await assistantKitStageRef.current?.(changes)) ?? null,
              stageVariations: (options) => assistantVariationStageRef.current?.(options) ?? null,
            }}
            onMarksChange={(marks) =>
              setAssistantMarkState({ produtoId: params.id, fields: marks })
            }
          />
        )
      }
      assistantFields={assistantFields}
      sections={showMcp ? PRODUTO_SECTIONS_EDITAR : SECTIONS_SEM_MCP}
      persistentSections={PRODUTO_PERSISTENT_SECTIONS}
      fields={fields}
      excludedFields={showMcp ? PRODUTO_EXCLUDED_FIELDS : EXCLUDED_SEM_MCP}
      transientFields={PRODUTO_TRANSIENT_FIELDS_EDITAR}
      // Pending Mercado Livre, independent-variation-price, per-variation kit
      // composition, Shopee draft and Loja Integrada listing edits live outside
      // this RHF form, so each of them must arm the shared leave guard.
      extraDirty={
        mlDirty ||
        variationPriceDirty ||
        variationDraftDirty ||
        kitVariacoesDirty ||
        shopeeDirty ||
        liDirty
      }
      transactionWrites={(id, values, context) => {
        preparedConversionRef.current = null;
        const writes = [
          ...buildProdutoTransactionWrites(db, id, values, 'editar', context),
          ...escritasDeReferencias(
            db,
            id,
            values[CAMPO_MUDANCAS_REFERENCIAS] as MudancasReferencias,
            context,
          ),
        ];
        const conversion = conversionRef.current?.prepare(values);
        preparedConversionRef.current = conversion ?? null;
        return conversion ? [...writes, ...conversion.writes] : writes;
      }}
      // The kit invariant re-derived INSIDE the save transaction, over the doc
      // it read: `deriveOnSave` below compares against the FORM, so a form
      // painted from a stale cache copy and edited before server truth arrives
      // omits the switch-off and the stored «É kit virtual»/map survive
      // (`camposDeKitDoPatch`'s docblock; root `CLAUDE.md` rule 7).
      deriveTransactionPatch={camposDeKitDoPatch}
      deriveOnSave={(values) => {
        // Keep the Flutter wire shapes on every save: bare group ids sorted
        // by ordem, canonical group-major fake paths for the variants. The
        // group selection falls back to what the doc + variants imply when
        // the user never touched the selector.
        const uids = (values.variacoesUid as string[] | null) ?? [];
        const implied = [
          ...new Set([
            ...((values.grupoDeVariacoesUid as string[] | null) ?? [])
              .map(idFromRefOrNull)
              .filter((id): id is string => id !== null),
            ...uids
              .map((u) => parseFakePath(u)?.grupoId)
              .filter((g): g is string => g !== undefined),
          ]),
        ];
        // Kit denormalization: `componentesKitKeys` mirrors the component ids
        // (the delete-guard queries it); a non-kit clears both.
        const ehKit = values.ehKit === true;
        const componentesKit = ehKit
          ? ((values.componentesKit as ComponentesKit | null) ?? null)
          : null;
        // ⚠️ Denorm written on EVERY save for the legacy Flutter deletion
        // guard — the bare arquivo ids of the produto's photos
        // (`models.dart:2022-2026`). That guard never runs against this
        // database (no dual run; root `CLAUDE.md` rule 8), so the reason is
        // VOID; the field is kept because the migrated corpus carries it and
        // dropping it is a real decision, not a drive-by edit. `null`
        // (the schema default) when there are no fotos, so an untouched produto
        // isn't churned from `null` to `[]` on an unrelated save.
        const { fotos, arquivar } = separarFotosArquivadas(values.fotos as FotoEditavel[] | null);
        const mudancas: MudancasReferencias = {
          arquivar,
          excluir: (values[CAMPO_REFERENCIAS] as string[] | null) ?? [],
        };
        const fotoIds = deriveFotosArquivosIds(fotos);
        const gruposDerived = sortGrupoUids(groupsRef.current ?? implied, grupos);
        const variacoesDerived = normalizeVariacoesUid(uids, grupos);
        return {
          ...(conversionRef.current ? { filhoUnicoId: conversionRef.current.filhoUnicoId } : {}),
          grupoDeVariacoesUid: gruposDerived.length > 0 ? gruposDerived : null,
          variacoesUid: variacoesDerived.length > 0 ? variacoesDerived : null,
          componentesKit,
          // Sorted so the denorm is order-stable — the keys feed an
          // `array-contains` query (order-insensitive), and Firestore arrays
          // are order-sensitive, so an unsorted list churns dirty detection.
          componentesKitKeys: componentesKit ? Object.keys(componentesKit).sort() : null,
          // «É kit virtual» means nothing without «É kit» (`ehKitVirtualEfetivo`,
          // the shared predicate): turning the kit off switches it off too, the
          // mismatch the Shopee publisher refuses (`kit-virtual-sem-kit`). This
          // derivation only covers a form that matches the stored doc; the
          // guarantee that the produto never stores the mismatch is
          // `deriveTransactionPatch` above, which also heals a stored legacy one.
          ehKitVirtual: ehKitVirtualEfetivo({
            ehKit: values.ehKit,
            ehKitVirtual: values.ehKitVirtual,
          }),
          fotos,
          fotosArquivosIds: fotoIds.length > 0 ? fotoIds : null,
          // Transient: `transactionWrites` commits these with the gallery, and the
          // form comes back from the save with nothing staged.
          [CAMPO_MUDANCAS_REFERENCIAS]: mudancas,
          [CAMPO_REFERENCIAS]: null,
        };
      }}
      validate={(values) => {
        const composicao = composicaoVariacoesRef.current;
        // Cross-document rules, concentrated in the page model
        // (`produtoPageIssues`). Estoque is edited directly in its tab (not on
        // this save), so it's not part of the form value here.
        const issues = [
          ...produtoPageIssues({
            id: params.id,
            ehKit: values.ehKit as boolean | null,
            // #298: a kit parent's variation children must also be kits.
            parentIsKit,
            componentesKit: values.componentesKit as Record<string, { quantidade: number }> | null,
            impostos: (values.impostos as ImpostoProduto[] | null) ?? null,
            // Every variation of a kit needs its own components, on every save.
            variacoesDoKit: composicao?.estado === 'pronto' ? composicao.variacoes : null,
          }),
        ];
        // Not read yet is not the same as complete: a save now could leave a
        // variation without components, so it waits.
        if (values.ehKit === true && composicao?.estado !== 'pronto') {
          issues.push({
            path: 'componentesKit',
            message:
              composicao?.estado === 'falhou'
                ? 'Não foi possível ler os componentes das variações. Recarregue a página.'
                : 'Aguarde o carregamento dos componentes das variações.',
          });
        }
        // Guard the #298 race: a child whose parent doc hasn't loaded yet would
        // see `parentIsKit = false` and slip past the child-edit guard. Block
        // the save until the parent snapshot resolves.
        if (paiId && paiSnap.loading) {
          issues.push({
            path: 'ehKit',
            message: 'Aguarde o carregamento do produto pai para validar o kit.',
          });
        }
        return issues;
      }}
      onAfterSave={async (id, values, committed) => {
        kitResetRevision.current += 1;
        const conversion = committed ? preparedConversionRef.current?.complete() : undefined;
        preparedConversionRef.current = null;
        if (conversion) pendingKitReuse.current = conversion.reusedByKey;
        // Precos/custo history + child-precos propagation used to be recorded
        // here (client-side, diffed against `lastSavedPrecos`/`lastSavedCusto`).
        // Both are now server-owned: the `onProdutoPrecoCustoChanged` Cloud
        // Function trigger (since 2026-07-21) fires on the produto write this
        // save just made, diffs precos/custo against the previous doc itself,
        // records the history and propagates to the variation children — this
        // page no longer needs to (and skips entirely for a child produto,
        // `paiId != null`, and when `propagatePriceToChildren` is false).

        // Kit-status propagation (Flutter parity,
        // `produtoTableProvider.dart:556-589`): when the parent's
        // `ehKit`/`ehKitVirtual` flips, sync the EXISTING variation children —
        // a child of a non-kit can't stay a kit, so its `componentesKit` is
        // cleared. Old and new both come from the save TRANSACTION (the doc it
        // read and the patch it wrote — `kitStatusChangeDoSave`), so a stale
        // form can neither invent a flip nor hide one. The sole member's map
        // and pointer come from there too (⛔ both, or a sole member is left
        // `ehKit: true` with a null map and a sale moves NO stock).
        //
        // No transaction ran (`committed` absent: the "nothing changed" path)
        // ⇒ this save moved no kit status, so only a FAILED earlier
        // propagation is retried. One that failed keeps its `old` side: its
        // write never landed, so the children still reflect it.
        const desteSave = committed?.before
          ? kitStatusChangeDoSave(committed.before, committed.patch)
          : null;
        const pendente = kitPendente.current;
        const mudanca =
          desteSave && pendente
            ? {
                ...desteSave,
                oldEhKit: pendente.oldEhKit,
                oldEhKitVirtual: pendente.oldEhKitVirtual,
              }
            : (desteSave ?? pendente);
        const deixouDeSerKit = mudanca?.oldEhKit === true && !mudanca.ehKit;
        const salvouComoNaoKit = desteSave?.ehKit === false && values.ehKit === false;
        if (mudanca) kitPendente.current = mudanca;

        // (The extraData singleton is now written atomically with the produto
        // doc via `transactionWrites`, not here — so a flaky connection can't
        // leave the produto saved without its Descrição.)

        // The children flush runs before the kit-variation flush: it creates
        // any new children already carrying the parent's precos (plus their
        // initial history records).
        const children = conversion ?? (await flushChildrenRef.current?.(id));

        // Include the final family after any staged creates or reuses.
        if (mudanca) {
          await propagateKitStatusToChildren(port, id, mudanca);
          kitPendente.current = null;
        }

        // Then persist each kit-variation child's generated `componentesKit`
        // (from "Gerar Variações") — the child docs exist by now. The pairing is
        // handed over directly because it CANNOT travel through React state:
        // both awaits run in one microtask, so nothing re-renders in between.
        // A reverted kit draft can leave the parent unchanged. Confirm its
        // status before discarding the drafts behind an unchecked switch.
        const recipeAction =
          deixouDeSerKit || salvouComoNaoKit
            ? 'discard'
            : values.ehKit === false
              ? 'confirm-non-kit'
              : 'save';
        await flushKitVariacoesRef.current?.(
          id,
          { ...pendingKitReuse.current, ...children?.reusedByKey },
          recipeAction,
        );
        pendingKitReuse.current = {};

        // Mercado Livre is the last WRITE: its link docs have six writers, so a
        // save here can lose a race and raise `AfterSaveBlockedError` (tier 3).
        // Running it after the child flushes means that pause never costs the
        // produto its own sibling writes — they are already committed.
        await flushMercadoLivreRef.current?.();

        // Another operator may have added a variation without components since
        // this form loaded. Only a read, so it goes after every write: blocking
        // earlier would skip the Mercado Livre one.
        if (values.ehKit === true) await exigirComposicaoDasVariacoes(db, id);

        // Then the Shopee drafts (#1911, DC §2.8) — never flushed, only checked,
        // so after every write: the produto and each sibling above are
        // committed by now. Unsaved draft work stops the navigation with
        // `AfterSaveBlockedError` (ObjectView shows it and skips `onSaved`),
        // because the leave-guard does not see `onSaved`'s programmatic
        // `router.replace`. An ML block above wins with its own message.
        exigirRascunhosShopeeSalvos(shopeeDirtyRef.current);
        // The same stop for the Loja Integrada tab.
        if (liDirtyRef.current) throw new AfterSaveBlockedError(MENSAGEM_FICHA_LI_PENDENTE);
        setAssistantResetRevision((previous) => previous + 1);
        setAssistantMarkState(undefined);
        setAssistantHandoffId(undefined);
      }}
      saveLabel="Salvar alterações"
      canEdit={canWrite && !childFamilyUnverified && produtoSnap.loading !== true}
      readOnly={!canWrite || childFamilyUnverified || produtoSnap.loading === true}
      canDelete={canDelete && !paiId && produtoSnap.loading !== true}
      protectSavedItems={false}
      onDelete={handleDelete}
      deleteConfirmMessage="O produto e suas variações serão excluídos permanentemente. Esta ação não pode ser desfeita."
      onSaved={() => router.replace('/produtos')}
    />
  );
}
