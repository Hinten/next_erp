'use client';

import { useEffect, useMemo, useState } from 'react';
import { Stack, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useFormContext } from 'react-hook-form';
import {
  DecimalInput,
  useSectionActive,
  type FieldConfig,
  type FieldRenderProps,
} from '@delfrance/ui';
import {
  chaveComposicao,
  componentesValidosDoKit,
  temComposicaoDeKit,
  type DimensoesEfetivas,
} from '@delfrance/schemas';
import { getDocsByIds } from '@/lib/data/getDocsByIds';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import {
  carregarDimensoesDoRascunho,
  descreverRecusaDimensoes,
  rascunhoParaDimensoes,
  type RascunhoParaDimensoes,
} from '@/lib/produtos/dimensoesDoRascunho';

/**
 * The one field of the five that carries the kit's read-only line — the first
 * of them on the "Dimensões e peso" tab (schema order). The other four render
 * nothing on a kit, so the line appears exactly once.
 */
export const CAMPO_DA_LINHA_DO_KIT = 'pesoLiquidoKg';

const fmtKg = (n: number | null) =>
  n === null
    ? '—'
    : `${n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} kg`;
const fmtCm = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 2 });

/** The computed values as one sentence — exported for the tests' exact-text assertions. */
export function textoDasDimensoesCalculadas(d: DimensoesEfetivas): string {
  if (d.origem === 'recusado') {
    return `Não foi possível calcular o peso e as dimensões do kit: ${descreverRecusaDimensoes(d)}`;
  }
  const { pesoBrutoKg, pesoLiquidoKg, alturaCm, larguraCm, profundidadeCm } = d.dimensoes;
  const peso = `${fmtKg(pesoBrutoKg)} bruto · ${fmtKg(pesoLiquidoKg)} líq.`;
  if (alturaCm === null || larguraCm === null || profundidadeCm === null) {
    return `Calculado pelos componentes: ${peso} · sem dimensões`;
  }
  return `Calculado pelos componentes: ${peso} · ${fmtCm(alturaCm)} × ${fmtCm(larguraCm)} × ${fmtCm(profundidadeCm)} cm`;
}

/** Why a kit has no box, and what happens downstream (#2358 owner decision 1). */
export const AVISO_KIT_SEM_DIMENSOES =
  'Nenhum componente tem altura, largura e profundidade cadastradas: o envio aos canais é recusado e o frete usa o pacote padrão. Cadastre as medidas nos componentes (aba Kit).';

/**
 * The read-only "Calculado pelos componentes" line of a kit (#2358): its weight
 * and box computed from the components on screen, by the same reader every
 * marketplace send and the freight quote call.
 *
 * Reads the components (+ the parents they fall back to, + any sub-kit) with
 * the DRAFT as the loader's root (`carregarDimensoesDoRascunho`, the loop
 * PrecoCustoManager and the assistant use), so the READER's own parent rule
 * decides what is read. ⚠️ Never the components as roots: a non-kit root's
 * parent is loaded under the PEDIDO rule only, while the reader asks for a
 * component's parent under the kit-component rule (EITHER weight `null`) — a
 * variation with a gross weight, no net weight and a full box would then never
 * get its parent read, and the line would refuse `naoCarregado`.
 *
 * Only once this tab has been opened: every tab mounts at page load, and a
 * speculative read on mount is billed (Enterprise bills data scanned). Same
 * one-way latch as `KitManager`'s; `undefined` (no `SectionTabs` ancestor)
 * counts as opened. Keyed on the recipe, so editing the Kit tab re-reads.
 */
function DimensoesCalculadasDoKit({ rascunho }: { rascunho: RascunhoParaDimensoes }) {
  const sectionActive = useSectionActive();
  const [aberto, setAberto] = useState(false);
  useEffect(() => {
    // The set IS the latch, and `sectionActive` is a context value.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (sectionActive !== false) setAberto(true);
  }, [sectionActive]);

  const receita = chaveComposicao(
    Object.fromEntries(componentesValidosDoKit(rascunho.produto.componentesKit)),
  );
  const query = useQuery({
    queryKey: ['produto-dimensoes-rascunho', rascunho.raizId, receita] as const,
    // `source: 'server'`: an id the local cache never saw would read as "does
    // not exist" and take the 0.3/0.25 kg fallback — a plausible WRONG weight.
    queryFn: () =>
      carregarDimensoesDoRascunho(rascunho, (ids) =>
        getDocsByIds(getFirebaseFirestore(), produtoCollection, ids, {}, { source: 'server' }),
      ),
    enabled: aberto,
  });
  const efetivas = query.data ?? null;

  const semCaixa =
    efetivas?.origem === 'kit' &&
    (efetivas.dimensoes.alturaCm === null ||
      efetivas.dimensoes.larguraCm === null ||
      efetivas.dimensoes.profundidadeCm === null);

  return (
    <Stack gap={4} data-testid="kit-dimensoes-calculadas">
      <Text size="sm" fw={500}>
        Peso e dimensões do kit
      </Text>
      {query.isError ? (
        <Text size="sm" c="red">
          Falha ao ler os componentes do kit:{' '}
          {query.error instanceof Error ? query.error.message : String(query.error)}
        </Text>
      ) : efetivas ? (
        <Text size="sm" c={efetivas.origem === 'recusado' ? 'red' : undefined}>
          {textoDasDimensoesCalculadas(efetivas)}
        </Text>
      ) : (
        <Text size="sm" c="dimmed">
          Calculando a partir dos componentes…
        </Text>
      )}
      {semCaixa && (
        <Text size="sm" c="orange">
          {AVISO_KIT_SEM_DIMENSOES}
        </Text>
      )}
      <Text size="xs" c="dimmed">
        Num kit, o peso e as dimensões são sempre calculados a partir dos componentes (aba Kit), no
        envio aos canais e na cotação de frete — os valores gravados no próprio kit não são usados.
      </Text>
    </Stack>
  );
}

/**
 * A number field of the "Dimensões e peso" tab whose value is DERIVED for a kit.
 *
 * A kit's weight and box are computed from its components at the moment they
 * are used — every marketplace send and the pedido freight quote (#2358) — and
 * the kit's own stored values are never read. So on a produto that HAS a
 * composition (`temComposicaoDeKit`, watched live off the form: `ehKit`,
 * `componentesKit`, `paiId`) none of the five renders an input; the first of
 * them ({@link CAMPO_DA_LINHA_DO_KIT}) shows the computed values read-only, the
 * other four render nothing. `crossdocking`, in the same tab, is untouched.
 *
 * A kit with NO components (`ehKit` set, empty recipe — e.g. imported from
 * ML's IS_KIT) is a normal produto (#2358 owner decision 4): editable inputs,
 * its stored values used.
 *
 * The five fields stay in the form (only this renderInput hides them), so a
 * staged Histórico revert still has a field to land in (`produtoFields.test.ts`).
 *
 * `useFormContext` is null outside a provider — guard with `?.`.
 *
 * ⚠️ The input is `DecimalInput`, never a bare `<NumberInput>`. This field is
 * where the "the form keeps clearing itself" report came from: Mantine emits a
 * STRING for every in-progress decimal, and the old
 * `typeof val === 'number' ? val : null` answered `5,` with `null`, so the
 * controlled value re-rendered empty and no decimal could ever be typed.
 */
function DimensaoKitField({ decimalScale, step, ...props }: DimensaoKitFieldProps) {
  const form = useFormContext();
  const id: unknown = form?.watch('id');
  const ehKit: unknown = form?.watch('ehKit');
  const componentesKit: unknown = form?.watch('componentesKit');
  const paiId: unknown = form?.watch('paiId');
  const rascunho = useMemo(
    () => rascunhoParaDimensoes({ id, ehKit, componentesKit, paiId }),
    [id, ehKit, componentesKit, paiId],
  );

  if (temComposicaoDeKit(rascunho.produto)) {
    return props.name === CAMPO_DA_LINHA_DO_KIT ? (
      <DimensoesCalculadasDoKit rascunho={rascunho} />
    ) : null;
  }

  return (
    <DecimalInput
      label={props.label}
      description={props.hint}
      value={(props.value as number | null | undefined) ?? null}
      onChange={props.onChange}
      onBlur={props.onBlur}
      disabled={props.disabled}
      error={props.error}
      min={0}
      step={step}
      decimalScale={decimalScale}
      style={{ maxWidth: 320 }}
    />
  );
}

type DimensaoKitFieldProps = FieldRenderProps & { decimalScale: number; step: number };

/**
 * `renderInput` for the weight fields (`pesoBrutoKg`/`pesoLiquidoKg`) — hidden
 * on a kit with components (see `DimensaoKitField`). Static (the `db` comes from
 * the app singleton), so it's wired directly in `produtoFields.ts`. Three
 * decimals: the stored unit is kg and the operator weighs in grams.
 */
export const pesoRenderInput: FieldConfig['renderInput'] = (props) => (
  <DimensaoKitField {...props} decimalScale={3} step={0.1} />
);

/**
 * `renderInput` for the box fields (`alturaCm`/`larguraCm`/`profundidadeCm`).
 * Same rule as the weight — both are computed on a kit. Two decimals: publish
 * rounds these UP to whole centimetres anyway (`dimensoesDoPacote`), so more
 * precision would be recorded and then discarded.
 */
export const dimensaoRenderInput: FieldConfig['renderInput'] = (props) => (
  <DimensaoKitField {...props} decimalScale={2} step={1} />
);
