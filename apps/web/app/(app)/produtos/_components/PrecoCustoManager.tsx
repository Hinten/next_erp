'use client';

import { useMemo, useState } from 'react';
import { ActionIcon, Alert, Badge, Group, Stack, Text, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconArrowBackUp, IconCalculator, IconTrash } from '@tabler/icons-react';
import { FirebaseError } from 'firebase/app';
import type { Firestore } from 'firebase/firestore';
import { useFormContext } from 'react-hook-form';
import {
  type ListaDePrecos,
  type PrecosMap,
  calcularPreco,
  idFromRefOrNull,
  temComposicaoDeKit,
  temFormulas,
} from '@delfrance/schemas';
import { getDocsByIds } from '@/lib/data/getDocsByIds';
import { produtoCollection } from '@/lib/data/produtoCollection';
import {
  carregarDimensoesDoRascunho,
  descreverRecusaDimensoes,
  memoizarLeituraDeProdutos,
  rascunhoParaDimensoes,
} from '@/lib/produtos/dimensoesDoRascunho';
import { carregarCustoDoKit } from '@/lib/produtos/kitCusto';
import { stripKitForSave } from '@/lib/produtos/kitDraft';
import { CurrencyInput } from './CurrencyInput';
import type { PrecoDraft } from './precosDraft';
import { ProdutoHistoryButton } from './ProdutoHistoryButton';

export { stripPrecosForSave } from './precosDraft';

/** A `listaDePrecos` snapshot row, supplied by the page's bounded query. */
export interface ListaComId {
  id: string;
  data: ListaDePrecos;
}

/** RHF nested error for the `precos` record: `{ [listaId]: { valor: { message } } }`. */
type PrecosErrorTree = Record<string, { valor?: { message?: string } } | undefined> | undefined;

export interface PrecoCustoManagerProps {
  /** `null` in create mode — prices still editable, history buttons hidden. */
  produtoId: string | null;
  db: Firestore;
  listas: ListaComId[];
  /** Load error from the page's listas snapshot — surfaced, never swallowed. */
  listasError?: string;
  /** The form's `precos` value (map keyed by lista doc id; may carry drafts). */
  value: PrecosMap;
  onChange: (next: Record<string, PrecoDraft> | null) => void;
  /** RHF error node for `precos` (per-lista `valor` validation messages). */
  errorTree?: unknown;
  disabled?: boolean;
  aiMarks?: ReadonlySet<string>;
}

/**
 * Preço/Custo tab — port of the Flutter `PrecoCustoProdutoWidget`
 * (`produtoCadastro.dart:1075-1498`). One BRL-masked price input per
 * ListaDePrecos (active listas always; inactive ones only while the produto
 * still has a price on them), a per-row formula recalc (engine in
 * `@delfrance/schemas/precoCalculo`), a read-only price-history button and a
 * staged-deletion trash button (mark → undo → removed on save, per the
 * app-wide convention). Editing to 0/empty does NOT remove — it surfaces a
 * validation error. The `custo` input renders as its own field (`CustoField`);
 * this manager reads it (plus weight/categoria) live via `useFormContext` so a
 * custo typed but not yet saved feeds the recalc.
 *
 * For a KIT produto the `custo` field is only kept in sync by `KitManager`'s
 * effect, which lives in the Kit tab — and Mantine's `keepMountedMode:
 * 'activity'` never runs a tab's effects until it's been opened at least once,
 * so `custo` can be null/stale if the user recalcs without ever visiting the
 * Kit tab. The recalc handler resolves the kit cost itself on demand instead
 * (legacy parity: `custoProdutoContabilizandoKit` computes on demand rather
 * than trusting a cached field).
 *
 * The kit's WEIGHT is resolved on demand too (#2358): a kit's stored
 * `pesoLiquidoKg` is a copy nothing maintains, so the recalc computes the
 * líquido series from the components — the same reader the marketplace sends
 * use — over the recipe on screen.
 */
export function PrecoCustoManager({
  produtoId,
  db,
  listas,
  listasError,
  value,
  onChange,
  errorTree,
  disabled,
  aiMarks,
}: PrecoCustoManagerProps) {
  const precos = useMemo(() => (value ?? {}) as Record<string, PrecoDraft>, [value]);
  const precosErrors = (errorTree ?? {}) as NonNullable<PrecosErrorTree>;

  // RHF context is typed non-null but IS null outside a provider — see
  // VariationManager for the precedent and rationale.
  const form = useFormContext();

  // Lista id currently resolving a kit's on-demand cost (drives the row's
  // recalc-button loading state) — `null` when nothing is in flight.
  const [recalculandoId, setRecalculandoId] = useState<string | null>(null);

  // Active listas first (stable input order); inactive ones appended only
  // while a price exists on them, so legacy entries stay visible/removable.
  const rows = useMemo(() => {
    const ativos = listas.filter((l) => l.data.ativo);
    const inativosComPreco = listas.filter((l) => !l.data.ativo && precos[l.id] !== undefined);
    return [...ativos, ...inativosComPreco];
  }, [listas, precos]);

  // Editing only sets the value — a price is never removed by clearing the
  // input (a cleared/`0` value stays so validation can flag it); use the trash
  // button to stage a removal.
  function setPreco(listaId: string, valor: number | null) {
    const next = { ...precos };
    next[listaId] = { ...next[listaId], valor: valor ?? undefined };
    onChange(next);
  }

  function toggleDelete(listaId: string) {
    const entry = precos[listaId];
    if (!entry) return;
    const next = { ...precos };
    if (entry._delete) {
      const { _delete, ...rest } = entry;
      void _delete;
      next[listaId] = rest;
    } else {
      next[listaId] = { ...entry, _delete: true };
    }
    onChange(next);
  }

  /** Live form values feeding the recalc (mirrors `produtoCadastro.dart:1397-1474`). */
  function recalcInputs() {
    const custo = form?.getValues('custo') as number | null | undefined;
    const pesoKg = (form?.getValues('pesoLiquidoKg') as number | null | undefined) ?? 0.25;
    const categoriaRef = form?.getValues('categoriaProdutoOuterRef') as unknown;
    const idCategoria = idFromRefOrNull(categoriaRef);
    return { custo: custo ?? null, pesoKg, idCategoria };
  }

  async function recalcular(lista: ListaComId) {
    const { custo: custoDoForm, pesoKg: pesoDoForm, idCategoria } = recalcInputs();
    const ehKit = form?.getValues('ehKit') === true;
    const componentesKit = ehKit ? stripKitForSave(form?.getValues('componentesKit')) : null;
    // Weight: a produto with a composition (a kit, or a kit-variation child)
    // never uses its own stored weight — see the docblock.
    const rascunho = rascunhoParaDimensoes({
      id: produtoId,
      ehKit: form?.getValues('ehKit'),
      componentesKit: form?.getValues('componentesKit'),
      paiId: form?.getValues('paiId'),
    });
    const pesoDoKit = temComposicaoDeKit(rascunho.produto);

    let custo: number | null = custoDoForm;
    let pesoKg = pesoDoForm;
    if (componentesKit || pesoDoKit) {
      setRecalculandoId(lista.id);
      try {
        // One server read per produto for both halves. `source: 'server'`: an
        // id the cache never saw would otherwise read as "does not exist" and
        // take the 0.3/0.25 kg fallback — a plausible wrong weight.
        const ler = memoizarLeituraDeProdutos((ids: string[]) =>
          getDocsByIds(db, produtoCollection, ids, {}, { source: 'server' }),
        );
        if (componentesKit) {
          const {
            custo: custoKit,
            faltando,
            produtos,
          } = await carregarCustoDoKit(componentesKit, ler);
          if (faltando.length > 0) {
            const nomes = faltando.map((id) => {
              const c = produtos.get(id);
              return c ? `${c.sku ?? 'Sem SKU'} - ${c.nome} (${id})` : id;
            });
            notifications.show({
              color: 'red',
              message: `Componentes do kit sem custo: ${nomes.join(', ')}`,
            });
            return;
          }
          custo = custoKit;
        }
        if (pesoDoKit) {
          const dimensoes = await carregarDimensoesDoRascunho(rascunho, ler);
          if (dimensoes.origem === 'recusado') {
            notifications.show({
              color: 'red',
              message: `Não foi possível calcular o peso do kit: ${descreverRecusaDimensoes(dimensoes)}`,
            });
            return;
          }
          // A kit result always carries a líquido weight (per-component
          // fallback); the `??` only serves the type of a `proprio` result.
          pesoKg = dimensoes.dimensoes.pesoLiquidoKg ?? pesoDoForm;
        }
      } catch (err) {
        if (err instanceof FirebaseError) {
          notifications.show({
            color: 'red',
            message: `Falha ao ler os componentes do kit: ${err.message}`,
          });
          return;
        }
        throw err;
      } finally {
        setRecalculandoId(null);
      }
    }

    if (custo === null || custo <= 0) {
      notifications.show({
        color: 'yellow',
        message: 'Informe um custo maior que zero para recalcular.',
      });
      return;
    }
    const preco = calcularPreco(lista.data, custo, { idCategoria, pesoKg });
    if (preco === null) {
      notifications.show({
        color: 'yellow',
        message: 'Não foi possível calcular o preço (nenhuma fórmula aplicável).',
      });
      return;
    }
    setPreco(lista.id, preco.valor);
  }

  return (
    <Stack gap="xs">
      {listasError && (
        <Alert color="red">Falha ao carregar as listas de preços: {listasError}</Alert>
      )}

      {rows.length === 0 && !listasError && (
        <Text size="sm" c="dimmed">
          Nenhuma lista de preços cadastrada.
        </Text>
      )}

      {rows.map((lista) => {
        const { idCategoria } = recalcInputs();
        const entry = precos[lista.id];
        const marked = !!entry?._delete;
        const zodError = precosErrors[lista.id]?.valor?.message;
        const emptyError =
          entry !== undefined && entry.valor == null
            ? 'Informe um preço (ou remova a lista)'
            : undefined;
        // A cleared price shows the localized guidance, not Zod's generic
        // "required" — `emptyError` wins when the value is missing; the Zod
        // message (e.g. the R$ 0,01 minimum) shows for a present-but-invalid one.
        const rowError = marked ? undefined : (emptyError ?? zodError);
        return (
          <Group key={lista.id} wrap="nowrap" align="flex-end" gap="xs" opacity={marked ? 0.55 : 1}>
            <CurrencyInput
              label={lista.data.nome}
              value={entry?.valor ?? null}
              onChange={(v) => setPreco(lista.id, v)}
              disabled={disabled || marked}
              error={rowError}
              style={{ flex: 1, maxWidth: 320 }}
            />
            {aiMarks?.has(`precos.${lista.id}`) && (
              <Badge mb={8} variant="light">
                Alterado pela IA
              </Badge>
            )}
            {marked && (
              <Badge color="red" variant="light" mb={8}>
                Será removida
              </Badge>
            )}
            {!marked && !lista.data.ativo && (
              <Badge color="gray" variant="light" mb={8}>
                inativa
              </Badge>
            )}
            {!marked && lista.data.padrao && (
              <Badge color="blue" variant="light" mb={8}>
                padrão
              </Badge>
            )}
            {!disabled && !marked && (
              <Tooltip label="Recalcular pelo custo (fórmulas da lista)">
                <ActionIcon
                  variant="subtle"
                  mb={4}
                  onClick={() => void recalcular(lista)}
                  disabled={!temFormulas(lista.data, idCategoria) || recalculandoId !== null}
                  loading={recalculandoId === lista.id}
                  aria-label={`Recalcular ${lista.data.nome}`}
                >
                  <IconCalculator size={16} />
                </ActionIcon>
              </Tooltip>
            )}
            {produtoId && !marked && (
              <ProdutoHistoryButton
                kind="preco"
                db={db}
                produtoId={produtoId}
                listaId={lista.id}
                label={lista.data.nome}
              />
            )}
            {!disabled && entry !== undefined && (
              <Tooltip label={marked ? 'Desfazer remoção' : 'Remover preço desta lista'}>
                <ActionIcon
                  variant="subtle"
                  color={marked ? 'blue' : 'red'}
                  mb={4}
                  onClick={() => toggleDelete(lista.id)}
                  aria-label={
                    marked
                      ? `Desfazer remoção ${lista.data.nome}`
                      : `Remover preço ${lista.data.nome}`
                  }
                >
                  {marked ? <IconArrowBackUp size={16} /> : <IconTrash size={16} />}
                </ActionIcon>
              </Tooltip>
            )}
          </Group>
        );
      })}
    </Stack>
  );
}
