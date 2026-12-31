'use client';

import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Alert, Button, List, Stack } from '@mantine/core';
import { type FieldConfig, ObjectView, PageHeader, stripMarkedForDeletion } from '@delfrance/ui';
import { PERM } from '@delfrance/auth';
import {
  type Anexo,
  type ComponentesKit,
  type Foto,
  type ImpostoProduto,
  type PrecosMap,
  type ProdutoExtraData,
  type Video,
  PRODUTO_CREATE_DEFAULTS,
  deriveFotosArquivosIds,
  ehKitVirtualEfetivo,
  produtoPageIssues,
} from '@delfrance/schemas';
import { buildQuery, limit, orderByField } from '@delfrance/data';
import { useSnapshot } from '@delfrance/data/hooks';
import { grupoDeVariacoesCollection } from '@/lib/data/grupoDeVariacoesCollection';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { listaDePrecosCollection } from '@/lib/data/listaDePrecosCollection';
import { buildProdutoTransactionWrites } from '@/lib/produtos/clientPort';
import { getFirebaseFirestore, getFirebaseStorage } from '@/lib/firebase/client';
import { useAuth, usePermission } from '@/lib/auth';
import { AnexoManager } from '../_components/AnexoManager';
import { PhotoManager } from '@/components/photo-manager/PhotoManager';
import { CustoField } from '../_components/CustoField';
import { EstoqueManager } from '../_components/EstoqueManager';
import { ExtraDataManager } from '../_components/ExtraDataManager';
import { ImpostoManager } from '../_components/ImpostoManager';
import { KitManager, stripKitForSave } from '../_components/KitManager';
import { PrecoCustoManager, stripPrecosForSave } from '../_components/PrecoCustoManager';
import { ProductAssistantFormHost } from '../_components/ProductAssistantFormHost';
import {
  assistantObjectViewFields,
  handOffAssistantVariations,
  resolveAssistantVariationOptions,
  type ProductAssistantVariationOption,
  type StageAssistantKit,
  type StageAssistantVariations,
} from '../_components/productAssistantFormBridge';
import { VideoManager } from '../_components/VideoManager';
import { VariationManager } from '../_components/VariationManager';
import { MercadoLivreTab } from '../_components/mercado-livre/MercadoLivreTab';
import { ShopeeTab } from '../_components/shopee/ShopeeTab';
import {
  PRODUTO_EXCLUDED_FIELDS,
  PRODUTO_PERSISTENT_SECTIONS,
  PRODUTO_SECTIONS,
  PRODUTO_TRANSIENT_FIELDS,
  SECTION_KIT,
  SECTION_MERCADO_LIVRE,
  SECTION_SHOPEE,
  SECTION_VARIACOES,
  produtoFieldOverrides,
  produtoObjectViewSchema,
} from '../_components/produtoFields';

export default function NovoProdutoPage() {
  const router = useRouter();
  const { user } = useAuth();
  const { allowed: canWrite } = usePermission(PERM.produto.write);
  const db = getFirebaseFirestore();
  const storage = getFirebaseStorage();

  // Listas de preços (live, bounded) — the Preço e custo tab is editable
  // before the first save (precos is a doc field, unlike fotos).
  const listasQuery = useMemo(
    () => buildQuery(listaDePrecosCollection.ref(db, {}), [orderByField('nome'), limit(200)]),
    [db],
  );
  const listasSnap = useSnapshot(listasQuery);
  const listas = useMemo(() => listasSnap.data ?? [], [listasSnap.data]);
  const gruposQuery = useMemo(
    () => buildQuery(grupoDeVariacoesCollection.ref(db, {}), [orderByField('ordem'), limit(200)]),
    [db],
  );
  const gruposSnap = useSnapshot(canWrite ? gruposQuery : null);
  const grupos = useMemo(() => gruposSnap.data ?? [], [gruposSnap.data]);
  const [assistantMarks, setAssistantMarks] = useState<ReadonlySet<string>>(new Set());
  const assistantFields = useMemo(
    () => assistantObjectViewFields(assistantMarks),
    [assistantMarks],
  );
  const assistantKitStageRef = useRef<StageAssistantKit | null>(null);
  const assistantVariationRef = useRef<readonly ProductAssistantVariationOption[]>([]);
  const [assistantOptions, setAssistantOptions] = useState<
    readonly ProductAssistantVariationOption[]
  >([]);
  const stageAssistantVariations: StageAssistantVariations = (options) => {
    const selection = resolveAssistantVariationOptions(options, grupos);
    if (!selection) return null;
    const previous = assistantVariationRef.current;
    const current = resolveAssistantVariationOptions(previous, grupos);
    if (
      current?.uids.length === selection.uids.length &&
      selection.uids.every((id) => current.uids.includes(id))
    ) {
      return null;
    }
    assistantVariationRef.current = options;
    setAssistantOptions(options);
    return {
      undo() {
        if (assistantVariationRef.current !== options) return false;
        assistantVariationRef.current = previous;
        setAssistantOptions(previous);
        return true;
      },
    };
  };

  // The Fotos/Vídeos tabs show even before the product is saved — the managers
  // render a "save first" message when produtoId is null (uploads need a saved
  // product).
  const fields = useMemo<Record<string, FieldConfig>>(
    () => ({
      ...produtoFieldOverrides,
      fotos: {
        label: 'Fotos',
        section: 'Fotos',
        prepareForSave: stripMarkedForDeletion,
        renderInput: (p) => (
          <PhotoManager
            db={db}
            emptyOwnerMessage="Salve o produto para poder enviar fotos."
            value={(p.value as Foto[] | null) ?? null}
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
            produtoId={null}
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
            produtoId={null}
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
        // produtoId null → "save first" guard; children need a saved parent.
        renderInput: (p) =>
          assistantOptions.length > 0 ? (
            <Alert color="violet" title="Opções de variação alteradas pela IA">
              <List size="sm" mb="xs">
                {assistantOptions.map(({ grupoId, varianteId }) => {
                  const group = grupos.find((candidate) => candidate.id === grupoId);
                  const option = group?.data.variacoes?.find(
                    (candidate) => candidate.id === varianteId,
                  );
                  return (
                    <List.Item key={`${grupoId}/${varianteId}`}>
                      {group?.data.nome ?? grupoId} · {option?.nome ?? varianteId}
                    </List.Item>
                  );
                })}
              </List>
              Depois de criar o produto, revise e salve as variações na edição.
            </Alert>
          ) : (
            <VariationManager
              produtoId={null}
              db={db}
              grupos={[]}
              value={(p.value as string[] | null) ?? null}
              onChange={p.onChange}
              onGroupsChange={() => undefined}
              flushRef={{ current: null }}
              disabled={p.disabled}
            />
          ),
      },
      custo: {
        ...produtoFieldOverrides.custo,
        renderInput: (p) => (
          <CustoField
            produtoId={null}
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
            produtoId={null}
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
            produtoId={null}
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
        // Self-contained tab (decoupled from the parent save): in create mode it
        // shows "Salve o produto antes de editar o estoque".
        renderInput: (p) => <EstoqueManager produtoId={null} db={db} disabled={p.disabled} />,
      },
      impostos: {
        label: 'Impostos',
        section: 'Impostos',
        renderInput: (p) => (
          <ImpostoManager
            produtoId={null}
            db={db}
            value={(p.value as ImpostoProduto[] | null) ?? null}
            onChange={p.onChange}
            errorTree={p.errorTree}
            disabled={p.disabled}
          />
        ),
      },
      componentesKit: {
        label: 'Componentes do kit',
        section: SECTION_KIT,
        prepareForSave: stripKitForSave,
        renderInput: (p) => (
          <Stack gap="md">
            {/* Why the save was refused: an overridden field draws its own error. */}
            {p.error && <Alert color="red">{p.error}</Alert>}
            <KitManager
              produtoId={null}
              db={db}
              value={(p.value as ComponentesKit | null) ?? null}
              onChange={p.onChange}
              disabled={p.disabled}
              assistantStageRef={assistantKitStageRef}
              assistantCanPromote
              aiMarks={assistantMarks}
            />
          </Stack>
        ),
      },
      shopee: {
        label: 'Shopee',
        section: SECTION_SHOPEE,
        // Shown with "Salve o produto para continuar", like Mercado Livre below:
        // every Shopee link is keyed on a produto that exists, and the tab keeps
        // its place when the produto is saved.
        renderInput: () => <ShopeeTab produtoId={null} db={db} />,
      },
      mercadoLivre: {
        label: 'Mercado Livre',
        section: SECTION_MERCADO_LIVRE,
        // Shows the tab with "Salve o produto para continuar" rather than
        // hiding it: every listing action is keyed on a produto that exists, and
        // a tab that simply is not there reads as a missing feature.
        renderInput: () => <MercadoLivreTab produtoId={null} db={db} />,
      },
    }),
    [db, storage, listas, listasSnap.error?.message, assistantOptions, grupos, assistantMarks],
  );

  return (
    <Stack>
      <PageHeader
        title="Novo produto"
        actions={
          <Button component={Link} href="/produtos" variant="subtle">
            Voltar
          </Button>
        }
      />
      <ObjectView
        schema={produtoObjectViewSchema}
        collection={produtoCollection}
        db={db}
        currentUserUid={user?.uid ?? ''}
        headerActions={
          canWrite && (
            <ProductAssistantFormHost
              produtoId={null}
              db={db}
              canWrite={canWrite}
              listas={listas}
              bridge={{
                grupos,
                resetRevision: 0,
                stageKitComponents: async (changes) =>
                  (await assistantKitStageRef.current?.(changes)) ?? null,
                stageVariations: stageAssistantVariations,
              }}
              onMarksChange={setAssistantMarks}
            />
          )
        }
        assistantFields={assistantFields}
        extraDirty={assistantOptions.length > 0}
        defaultValues={PRODUTO_CREATE_DEFAULTS}
        sections={PRODUTO_SECTIONS}
        // Holds `SECTION_MERCADO_LIVRE`, which both pages' section lists end
        // with, so the two can never disagree. Free here: the create-mode tab is
        // a single <Alert> with no effects, since there is no produto to load
        // anything for yet.
        persistentSections={PRODUTO_PERSISTENT_SECTIONS}
        fields={fields}
        excludedFields={PRODUTO_EXCLUDED_FIELDS}
        transientFields={PRODUTO_TRANSIENT_FIELDS}
        // `'criar'` also mints the sole member, so the produto is born as a
        // family of one in this same transaction (#1398).
        transactionWrites={(id, values) => buildProdutoTransactionWrites(db, id, values, 'criar')}
        saveLabel="Criar"
        showSaveAndContinue={false}
        deriveOnSave={(values) => {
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
          // (the schema default) when there are no fotos. (Create starts with no
          // fotos — uploads need a saved produtoId — so this is null at create.)
          const fotoIds = deriveFotosArquivosIds(values.fotos as Foto[] | null);
          return {
            componentesKit,
            // Sorted so the denorm is order-stable — the keys feed an
            // `array-contains` query (order-insensitive), and Firestore arrays
            // are order-sensitive, so an unsorted list churns dirty detection.
            componentesKitKeys: componentesKit ? Object.keys(componentesKit).sort() : null,
            // «É kit virtual» means nothing without «É kit» (`ehKitVirtualEfetivo`,
            // the shared predicate): a produto created with the kit off is
            // created with the flag off, never with the mismatch the Shopee
            // publisher refuses (`kit-virtual-sem-kit`). The sole member minted
            // in this transaction mirrors this derived value.
            ehKitVirtual: ehKitVirtualEfetivo({
              ehKit: values.ehKit,
              ehKitVirtual: values.ehKitVirtual,
            }),
            fotosArquivosIds: fotoIds.length > 0 ? fotoIds : null,
          };
        }}
        validate={(values) =>
          produtoPageIssues({
            ehKit: values.ehKit as boolean | null,
            componentesKit: values.componentesKit as Record<string, { quantidade: number }> | null,
            impostos: (values.impostos as ImpostoProduto[] | null) ?? null,
          })
        }
        // No onAfterSave here anymore: precos/custo history (this produto's
        // first-save "oldPrecos: null" records) is now recorded server-side by
        // the `onProdutoPrecoCustoChanged` Cloud Function trigger (since
        // 2026-07-21), and the extraData singleton is written atomically with
        // the produto doc via `transactionWrites`.
        onSaved={(id) => {
          if (assistantVariationRef.current.length > 0) {
            handOffAssistantVariations(id, assistantVariationRef.current);
          }
          router.replace(`/produtos/${id}/editar`);
        }}
      />
    </Stack>
  );
}
