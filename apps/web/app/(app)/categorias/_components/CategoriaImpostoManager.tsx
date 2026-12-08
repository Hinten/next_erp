'use client';

import { useEffect, useMemo, useState } from 'react';
import { Select, Stack, Text } from '@mantine/core';
import type { Firestore } from 'firebase/firestore';
import {
  impostoCategoriaSchema,
  operacaoIdFromImpostoRef,
  problemasDeEmissaoDoImposto,
  type ImpostoCategoria,
  refDaOperacaoDoImposto,
} from '@delfrance/schemas';
import { buildQuery, limit, orderByField } from '@delfrance/data';
import { useSnapshot } from '@delfrance/data/hooks';
import {
  useObjectViewTransactionDocuments,
  useObjectViewTransactionDocumentSeed,
} from '@delfrance/ui';
import { operacaoCollection } from '@/lib/data/operacaoCollection';
import { impostoCategoriaCollection } from '@/lib/data/impostoCategoriaCollection';
import {
  ImpostoConfigEditor,
  OperacoesComProblemas,
  type ImpostoConfigValue,
  type LinhaDeOperacao,
} from '@/components/imposto';

const OPERACAO_LIMIT = 200;
const IMPOSTO_LIMIT = 200;

interface OperacaoRow {
  id: string;
  nome: string;
  padrao: boolean;
}

/** A blank imposto entry scoped to one operação (correct-spelling wire key). */
function emptyImposto(operacaoId: string): ImpostoCategoria {
  return impostoCategoriaSchema.parse({
    impostoCategoriaOperacaoOuterRef: refDaOperacaoDoImposto(operacaoId),
  });
}

export interface CategoriaImpostoManagerProps {
  categoriaId: string | null;
  db: Firestore;
  /** Transient `impostos` form value (null until seeded). */
  value: ImpostoCategoria[] | null;
  onChange: (next: ImpostoCategoria[]) => void;
  errorTree?: unknown;
  disabled?: boolean;
}

/**
 * Categoria impostos tab (#318) — one imposto override per active operação,
 * scoped by `impostoCategoriaOperacaoOuterRef` and saved at
 * `categorias/<id>/imposto/<operacaoId>` ATOMICALLY with the categoria
 * doc (the page's `transactionWrites`). Mirrors the produto `ImpostoManager`,
 * reusing the shared {@link ImpostoConfigEditor} for the deep tax config.
 */
export function CategoriaImpostoManager({
  categoriaId,
  db,
  value,
  onChange,
  errorTree,
  disabled,
}: CategoriaImpostoManagerProps) {
  const operacoesQuery = useMemo(
    () => buildQuery(operacaoCollection.ref(db, {}), [orderByField('nome'), limit(OPERACAO_LIMIT)]),
    [db],
  );
  const operacoesSnap = useSnapshot(operacoesQuery);
  const operacoes: OperacaoRow[] = useMemo(
    () =>
      (operacoesSnap.data ?? [])
        .filter((o) => o.data.ativo !== false)
        .map((o) => ({ id: o.id, nome: o.data.nome, padrao: o.data.padrao === true })),
    [operacoesSnap.data],
  );

  const impostosQuery = useMemo(
    () =>
      categoriaId
        ? buildQuery(impostoCategoriaCollection.ref(db, { categoriaId }), [limit(IMPOSTO_LIMIT)])
        : null,
    [db, categoriaId],
  );
  const impostosSnap = useSnapshot(impostosQuery);
  const documents = useObjectViewTransactionDocuments();

  useEffect(() => {
    if (value != null) return;
    if (operacoesSnap.loading) return;
    if (categoriaId && impostosSnap.loading) return;
    if (
      documents &&
      (operacoesSnap.fromCache !== false ||
        operacoesSnap.hasPendingWrites ||
        (categoriaId && (impostosSnap.fromCache !== false || impostosSnap.hasPendingWrites)))
    )
      return;
    if (operacoes.length === 0) return;
    const byOperacao = new Map<string, ImpostoCategoria>();
    for (const d of impostosSnap.data ?? []) {
      const opId = operacaoIdFromImpostoRef(d.data.impostoCategoriaOperacaoOuterRef);
      if (!opId) continue;
      byOperacao.set(opId, {
        ...d.data,
        id: d.id,
        impostoCategoriaOperacaoOuterRef: refDaOperacaoDoImposto(opId),
      });
    }
    const initial = operacoes.map((op) => byOperacao.get(op.id) ?? emptyImposto(op.id));
    if (documents && categoriaId)
      for (const row of impostosSnap.data ?? [])
        documents.seedBaseline(
          impostoCategoriaCollection.docRef(db, { categoriaId }, row.id).path,
          row.data,
        );
    documents?.seedFormField('impostos', initial);
    onChange(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    categoriaId,
    operacoesSnap.loading,
    impostosSnap.loading,
    operacoesSnap.fromCache,
    impostosSnap.fromCache,
    operacoesSnap.hasPendingWrites,
    impostosSnap.hasPendingWrites,
    operacoes.length,
    value,
  ]);

  const defaultOperacaoId = useMemo(
    () => operacoes.find((o) => o.padrao)?.id ?? operacoes[0]?.id ?? null,
    [operacoes],
  );
  const [pickedId, setPickedId] = useState<string | null>(null);
  const activeId = pickedId ?? defaultOperacaoId;

  const rows = value ?? [];
  const hasRows = value !== null;
  const activeRef = useMemo(
    () =>
      categoriaId && activeId && hasRows
        ? impostoCategoriaCollection.docRef(db, { categoriaId }, activeId)
        : null,
    [db, categoriaId, activeId, hasRows],
  );
  const activeSeed = useObjectViewTransactionDocumentSeed(activeRef, (data) => {
    if (!activeId) return;
    const next = data
      ? {
          ...data,
          id: activeId,
          impostoCategoriaOperacaoOuterRef: refDaOperacaoDoImposto(activeId),
        }
      : emptyImposto(activeId);
    const replace = (list: ImpostoCategoria[]) =>
      list.map((row) =>
        operacaoIdFromImpostoRef(row.impostoCategoriaOperacaoOuterRef) === activeId ? next : row,
      );
    documents?.rebaseFormField(
      'impostos',
      replace((documents.getFormBaseline('impostos') as ImpostoCategoria[] | undefined) ?? rows),
    );
    onChange(replace(rows));
  });
  disabled = disabled || Boolean(documents && (value === null || !activeSeed.ready));

  // What the NF-e engine would refuse in EACH row (#1655): the page's save
  // (`validarImpostosDaCategoria`) checks every seeded row, not just the one
  // on screen.
  const problemasPorLinha = useMemo(
    () => (value ?? []).map((linha) => problemasDeEmissaoDoImposto(linha)),
    [value],
  );

  if (activeSeed.error)
    return (
      <Text c="red" size="sm">
        Falha ao carregar imposto: {activeSeed.error.message}
      </Text>
    );

  if (operacoesSnap.error) {
    return (
      <Text c="red" size="sm">
        Falha ao carregar operações: {operacoesSnap.error.message}
      </Text>
    );
  }
  if (operacoes.length === 0) {
    return (
      <Text c="dimmed" size="sm">
        {operacoesSnap.loading
          ? 'Carregando operações…'
          : 'Cadastre ao menos uma operação para configurar os impostos da categoria.'}
      </Text>
    );
  }

  const activeIndex = rows.findIndex(
    (r) => operacaoIdFromImpostoRef(r.impostoCategoriaOperacaoOuterRef) === activeId,
  );
  const active = activeIndex >= 0 ? rows[activeIndex] : null;
  const errNode = Array.isArray(errorTree) ? errorTree[activeIndex] : undefined;

  const v = (active ?? emptyImposto(activeId ?? '')) as ImpostoConfigValue;

  const nomeDaOperacao = new Map(operacoes.map((o) => [o.id, o.nome]));
  const linhas: LinhaDeOperacao[] = rows.flatMap((r, i) => {
    const operacaoId = operacaoIdFromImpostoRef(r.impostoCategoriaOperacaoOuterRef);
    if (!operacaoId) return [];
    const nome = nomeDaOperacao.get(operacaoId) ?? operacaoId;
    return [{ operacaoId, nome, problemas: problemasPorLinha[i] ?? [] }];
  });

  const handleChange = (next: ImpostoConfigValue) => {
    if (!activeId) return;
    const nextRows = [...rows];
    if (activeIndex >= 0 && active) {
      nextRows[activeIndex] = { ...active, ...next } as ImpostoCategoria;
    } else {
      nextRows.push({ ...emptyImposto(activeId), ...next } as ImpostoCategoria);
    }
    onChange(nextRows);
  };

  return (
    <Stack>
      {!activeSeed.ready && (
        <Text c="dimmed" size="sm">
          Carregando imposto do servidor…
        </Text>
      )}
      <Select
        label="Operação"
        description="Cada operação fiscal pode ter um imposto específico para esta categoria."
        data={operacoes.map((o) => ({ value: o.id, label: o.nome }))}
        value={activeId}
        onChange={setPickedId}
        allowDeselect={false}
        disabled={disabled}
      />
      <OperacoesComProblemas linhas={linhas} ativa={activeId} onSelecionar={setPickedId} />
      <ImpostoConfigEditor
        value={v}
        onChange={handleChange}
        disabled={disabled}
        errorTree={errNode}
        problemas={activeIndex >= 0 ? problemasPorLinha[activeIndex] : undefined}
      />
    </Stack>
  );
}
