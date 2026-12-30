'use client';

import { useEffect, useMemo } from 'react';
import { useFormContext } from 'react-hook-form';
import {
  Badge,
  Fieldset,
  Group,
  Loader,
  NumberInput,
  Select,
  Stack,
  Switch,
  TagsInput,
  Textarea,
  TextInput,
  Text,
  Tooltip,
} from '@mantine/core';
import type { Firestore } from 'firebase/firestore';
import {
  CONDICAO_PRODUTO_LABELS,
  GOOGLE_AGE_GROUP_LABELS,
  GOOGLE_GENDER_LABELS,
  PRODUTO_EXTRA_DATA_DOC_ID,
  googleMerchantDataSchema,
  produtoExtraDataSchema,
  type CondicaoProduto,
  type GoogleAgeGroup,
  type GoogleGender,
  type GoogleMerchantData,
  type ProdutoExtraData,
} from '@delfrance/schemas';
import { GOOGLE_MERCHANT_LABELS } from '@/lib/produtos/googleMerchantLabels';
import { useDocSnapshot } from '@delfrance/data/hooks';
import { useObjectViewTransactionDocuments } from '@delfrance/ui';
import { produtoExtraDataCollection } from '@/lib/data/produtoExtraDataCollection';

/** All-defaults extra data — the rendering fallback before the field is seeded. */
const EMPTY_EXTRA_DATA: ProdutoExtraData = produtoExtraDataSchema.parse({});
/** All-null Google Merchant block — the base a first GMD edit builds onto. */
const EMPTY_GOOGLE_MERCHANT: GoogleMerchantData = googleMerchantDataSchema.parse({});

/** Options derived once from the label maps (Select wants string values). */
const CONDICAO_OPTIONS = Object.entries(CONDICAO_PRODUTO_LABELS).map(([value, label]) => ({
  value,
  label,
}));
const AGE_GROUP_OPTIONS = Object.entries(GOOGLE_AGE_GROUP_LABELS).map(([value, label]) => ({
  value,
  label,
}));
const GENDER_OPTIONS = Object.entries(GOOGLE_GENDER_LABELS).map(([value, label]) => ({
  value,
  label,
}));

/** Raw RHF error node for the `extraData` object field. */
interface ExtraDataErrorTree {
  descricao?: { message?: string };
  marca?: { message?: string };
  metaDescricao?: { message?: string };
  youtube?: { message?: string };
  googleMerchantData?: Record<string, { message?: string } | undefined>;
}

export interface ExtraDataManagerProps {
  /** `null` in create mode — nothing to load yet; persisted on first save. */
  produtoId: string | null;
  db: Firestore;
  /** The transient `extraData` form value (null until seeded / edited). */
  value: ProdutoExtraData | null;
  onChange: (next: ProdutoExtraData) => void;
  errorTree?: unknown;
  disabled?: boolean;
  aiMarks?: ReadonlySet<string>;
  /** Tooltip per marked `extraData.<path>`, e.g. the value before the change. */
  aiHints?: ReadonlyMap<string, string>;
}

/**
 * Descrição + Google Merchant tab — editor for the produto's `extraData`
 * singleton (`produtos/<id>/extraData/singleton`). It is a TRANSIENT field on
 * the aggregate page model: validated + rendered here, stripped from the produto
 * doc write, and persisted to its subcollection ATOMICALLY with the produto doc
 * (the page's `transactionWrites` hook).
 *
 * It seeds the form and concurrency baseline together from the first server
 * snapshot. Later listener emissions cannot replace that version. Editing is
 * disabled until this authoritative snapshot confirms the document or absence.
 */
export function ExtraDataManager({
  produtoId,
  db,
  value,
  onChange,
  errorTree,
  disabled,
  aiMarks,
  aiHints,
}: ExtraDataManagerProps) {
  const docRef = useMemo(
    () =>
      produtoId
        ? produtoExtraDataCollection.docRef(db, { produtoId }, PRODUTO_EXTRA_DATA_DOC_ID)
        : null,
    [db, produtoId],
  );
  const snap = useDocSnapshot(docRef);
  const documents = useObjectViewTransactionDocuments();
  const resetField = useFormContext()?.resetField;

  // Seed once from server truth; subsequent snapshots cannot rebase pending
  // edits or undo a reload/restore. Absence stays null until an operator edits.
  useEffect(() => {
    if (!produtoId) return;
    if (snap.loading) return;
    if (
      documents &&
      (snap.fromCache !== false ||
        snap.hasPendingWrites ||
        snap.data === undefined ||
        snap.documentPath !== docRef?.path)
    )
      return;
    if (documents && docRef && documents.getBaseline(docRef.path) !== undefined) return;
    if (documents && docRef) documents.seedBaseline(docRef.path, snap.data?.data ?? null);
    if (value != null) return;
    const initial = snap.data ? produtoExtraDataSchema.parse(snap.data.data) : null;
    documents?.seedFormField('extraData', initial);
    // Set the saved data as this field's default so loading keeps the form pristine.
    if (resetField) resetField('extraData', { defaultValue: initial });
    else if (initial) onChange(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    produtoId,
    docRef?.path,
    snap.loading,
    snap.data?.id,
    snap.documentPath,
    snap.fromCache,
    snap.hasPendingWrites,
    value,
  ]);

  if (snap.error)
    return (
      <Text c="red" size="sm">
        Falha ao carregar descrição: {snap.error.message}
      </Text>
    );
  if (documents && docRef && documents.getBaseline(docRef.path) === undefined)
    return (
      <Group justify="center" py="md" role="status">
        <Loader size="sm" aria-hidden="true" />
        <Text c="dimmed" size="sm">
          Carregando descrição…
        </Text>
      </Group>
    );

  const v = value ?? EMPTY_EXTRA_DATA;
  const gmd = v.googleMerchantData ?? EMPTY_GOOGLE_MERCHANT;
  const tree = (errorTree ?? {}) as ExtraDataErrorTree;
  const gErr = (key: string) => tree.googleMerchantData?.[key]?.message;

  const setField = (patch: Partial<ProdutoExtraData>) => onChange({ ...v, ...patch });
  const setGmd = (patch: Partial<GoogleMerchantData>) =>
    onChange({ ...v, googleMerchantData: { ...gmd, ...patch } });
  const label = (path: string, text: string) => {
    if (!aiMarks?.has(`extraData.${path}`)) return text;
    const hint = aiHints?.get(`extraData.${path}`);
    const badge = (
      <Badge
        component="span"
        size="xs"
        color="violet"
        variant="light"
        tabIndex={hint ? 0 : undefined}
        style={hint ? { cursor: 'help' } : undefined}
      >
        Alterado pela IA
      </Badge>
    );
    return (
      <Group component="span" gap={6}>
        {text}
        {hint ? (
          <Tooltip
            label={hint}
            multiline
            maw={360}
            events={{ hover: true, focus: true, touch: true }}
            style={{ whiteSpace: 'pre-wrap' }}
          >
            {badge}
          </Tooltip>
        ) : (
          badge
        )}
      </Group>
    );
  };

  return (
    <Stack>
      <Textarea
        label={label('descricao', 'Descrição')}
        description="Descrição do produto (aceita HTML). Até 3000 caracteres."
        autosize
        minRows={4}
        maxRows={12}
        value={v.descricao ?? ''}
        onChange={(e) => setField({ descricao: e.currentTarget.value || null })}
        disabled={disabled}
        error={tree.descricao?.message}
      />
      <TextInput
        label={label('marca', 'Marca')}
        value={v.marca ?? ''}
        onChange={(e) => setField({ marca: e.currentTarget.value || null })}
        disabled={disabled}
        error={tree.marca?.message}
      />
      <Textarea
        label={label('metaDescricao', 'Meta descrição')}
        description="Resumo para SEO. Até 255 caracteres."
        autosize
        minRows={2}
        maxRows={4}
        value={v.metaDescricao ?? ''}
        onChange={(e) => setField({ metaDescricao: e.currentTarget.value || null })}
        disabled={disabled}
        error={tree.metaDescricao?.message}
      />
      <TagsInput
        label={label('keyWords', 'Palavras-chave')}
        description="Pressione Enter para adicionar."
        value={v.keyWords ?? []}
        onChange={(keyWords) => setField({ keyWords: keyWords.length > 0 ? keyWords : null })}
        disabled={disabled}
      />
      <TextInput
        label={label('youtube', 'YouTube')}
        description="URL de um vídeo do produto."
        value={v.youtube ?? ''}
        onChange={(e) => setField({ youtube: e.currentTarget.value || null })}
        disabled={disabled}
        error={tree.youtube?.message}
      />
      <Select
        label={label('condicao', 'Condição')}
        data={CONDICAO_OPTIONS}
        value={String(v.condicao)}
        onChange={(val) => val && setField({ condicao: Number(val) as CondicaoProduto })}
        disabled={disabled}
        allowDeselect={false}
      />
      <Switch
        label={label('coteudoAdulto', 'Conteúdo adulto')}
        checked={v.coteudoAdulto}
        onChange={(e) => setField({ coteudoAdulto: e.currentTarget.checked })}
        disabled={disabled}
      />
      <Fieldset legend="Google Merchant">
        <Stack>
          <TextInput
            label={label('googleMerchantData.id', GOOGLE_MERCHANT_LABELS.id)}
            description="Identificador do produto no Google Merchant Center."
            value={(gmd.id as string | null) ?? ''}
            onChange={(e) => setGmd({ id: e.currentTarget.value || null })}
            disabled={disabled}
            error={gErr('id')}
          />
          <TextInput
            label={label('googleMerchantData.title', GOOGLE_MERCHANT_LABELS.title)}
            value={(gmd.title as string | null) ?? ''}
            onChange={(e) => setGmd({ title: e.currentTarget.value || null })}
            disabled={disabled}
            error={gErr('title')}
          />
          <TextInput
            label={label(
              'googleMerchantData.google_product_category',
              GOOGLE_MERCHANT_LABELS.google_product_category,
            )}
            description="ID ou caminho da taxonomia do Google Shopping."
            value={(gmd.google_product_category as string | null) ?? ''}
            onChange={(e) => setGmd({ google_product_category: e.currentTarget.value || null })}
            disabled={disabled}
          />
          <TextInput
            label={label('googleMerchantData.product_type', GOOGLE_MERCHANT_LABELS.product_type)}
            description="Categorização própria (ex.: Página inicial > Mulheres > Vestidos)."
            value={(gmd.product_type as string | null) ?? ''}
            onChange={(e) => setGmd({ product_type: e.currentTarget.value || null })}
            disabled={disabled}
          />
          <Select
            label={label('googleMerchantData.age_group', GOOGLE_MERCHANT_LABELS.age_group)}
            data={AGE_GROUP_OPTIONS}
            value={(gmd.age_group as GoogleAgeGroup | null) ?? null}
            onChange={(val) => setGmd({ age_group: (val as GoogleAgeGroup | null) ?? null })}
            disabled={disabled}
            clearable
          />
          <Select
            label={label('googleMerchantData.gender', GOOGLE_MERCHANT_LABELS.gender)}
            data={GENDER_OPTIONS}
            value={(gmd.gender as GoogleGender | null) ?? null}
            onChange={(val) => setGmd({ gender: (val as GoogleGender | null) ?? null })}
            disabled={disabled}
            clearable
          />
          <TextInput
            label={label('googleMerchantData.material', GOOGLE_MERCHANT_LABELS.material)}
            value={(gmd.material as string | null) ?? ''}
            onChange={(e) => setGmd({ material: e.currentTarget.value || null })}
            disabled={disabled}
          />
          <TextInput
            label={label('googleMerchantData.pattern', GOOGLE_MERCHANT_LABELS.pattern)}
            description="Ex.: bolinhas, listrado, xadrez."
            value={(gmd.pattern as string | null) ?? ''}
            onChange={(e) => setGmd({ pattern: e.currentTarget.value || null })}
            disabled={disabled}
          />
          {/* `itensNoKit` is a top-level extraData field (not inside
              googleMerchantData), but it's Google Merchant feed metadata — the
              multipack item count — so it's grouped here. Filled manually for
              now; auto-fill + feed wiring land with the Google Merchant
              integration. */}
          <NumberInput
            label={label('itensNoKit', 'Itens no kit (multipack)')}
            description="Metadado do Google Merchant: quantidade de itens idênticos que compõem o kit/multipack. Preencha manualmente — o preenchimento automático virá com a integração do Google Merchant."
            min={0}
            step={1}
            allowDecimal={false}
            value={v.itensNoKit ?? ''}
            onChange={(val) => setField({ itensNoKit: typeof val === 'number' ? val : null })}
            disabled={disabled}
          />
        </Stack>
      </Fieldset>
    </Stack>
  );
}
