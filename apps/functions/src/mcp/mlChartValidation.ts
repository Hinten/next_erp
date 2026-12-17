import { valuesEqual } from '@delfrance/core/equality';
import {
  type MlSizeChart,
  type MlAttributeWire,
  type MlSizeChartRow,
  parseFakePath,
} from '@delfrance/schemas';
import {
  mlChartCell,
  validateChartName,
  type MlPreflightResult,
} from '@delfrance/schemas/mercado-livre';
import { McpError } from './types';

type Grid = NonNullable<MlPreflightResult['grade']>;
const attr = (row: MlSizeChartRow, id: string) => row.attributes?.find((v) => v.id === id);
const filled = (a: MlAttributeWire) =>
  !!(a.value_id || a.value_name?.trim() || (Array.isArray(a.valueList) && a.valueList.length));
const key = (a?: MlAttributeWire) => a?.value_id ?? a?.value_name ?? null;

/** A saved id always means editing this row in place. A cleared cell is not expressible in a row PUT. */
export function checkSent(before: MlSizeChart, next: MlSizeChart, remote = false) {
  const invariant = (a: MlSizeChart) => [
    a.id,
    a.tipo ?? null,
    a.domain_id,
    a.main_attribute_id,
    ...(remote ? [] : [a.grupoDeVariacoesUid, a.main_attribute ?? []]),
    (a.attributes ?? []).map((v) => [v.id, key(v)]).sort(),
  ];
  const fail = () => {
    throw new McpError(
      'A definição, os tamanhos e as linhas enviadas são protegidos. Duplique a guia para fazer essa mudança.',
    );
  };
  if (!valuesEqual(invariant(before), invariant(next))) fail();
  const main = before.main_attribute_id ?? 'SIZE';
  for (const row of before.rows ?? []) {
    if (!row.id) continue;
    const proposed = next.rows?.find((r) => r.id === row.id);
    if (!proposed) throw new McpError('Não é possível remover linhas já enviadas.');
    if (!remote && proposed.varianteUid !== row.varianteUid) fail();
    if (key(attr(proposed, main)) !== key(attr(row, main))) fail();
    for (const cell of row.attributes ?? []) {
      if (filled(cell) && !proposed.attributes?.some((a) => a.id === cell.id && filled(a))) fail();
    }
  }
  if (remote && next.rows?.some((r) => r.id && !before.rows?.some((a) => a.id === r.id))) fail();
}

/** Validate the same concrete columns the ERP grid renders. Never invent or offset supplier values. */
export function validateGuide(
  chart: MlSizeChart,
  grid: Grid,
  variants: ReadonlySet<string>,
  grupoId: string,
) {
  const problems: string[] = [];
  const name = validateChartName(chart.nome ?? '');
  if (name) problems.push(name);
  const rows = chart.rows ?? [];
  if (!rows.length || rows.length > 100 || (grid.maximo != null && rows.length > grid.maximo))
    problems.push('Quantidade de linhas fora do limite da guia.');
  if (
    chart.domain_id !== grid.dominio ||
    (grid.tipos.length ? !chart.tipo || !grid.tipos.includes(chart.tipo) : chart.tipo != null)
  )
    problems.push('Domínio ou tipo de medida incompatível.');
  if (
    !grid.colunas.length ||
    !chart.main_attribute_id ||
    !grid.principais.includes(chart.main_attribute_id)
  )
    problems.push('Atributo principal ou grade indisponível.');
  const filters = chart.attributes ?? [];
  const seen = new Set<string>();
  for (const a of filters) {
    const spec = grid.filtros.find((f) => f.id === a.id);
    if (
      seen.has(a.id) ||
      !spec ||
      !filled(a) ||
      (spec.kind === 'select' &&
        !spec.values.some((v) => v.id === a.value_id && (!a.value_name || a.value_name === v.name)))
    )
      problems.push('Filtro inválido: ' + a.id);
    seen.add(a.id);
  }
  for (const spec of grid.filtros)
    if (spec.required && !seen.has(spec.id)) problems.push('Filtro obrigatório: ' + spec.id);
  const used = new Set<string>();
  const mainKeys = new Set<string>();
  const previous = new Map<string, { number: number; unit: string | null }>();
  const warnings: string[] = [];
  const confirmations: string[] = [];
  const duplicates = new Map<string, number>();
  const equivalences = new Map<string, number>();
  const tuples = new Map<string, number>();
  const rowIds = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const line = 'Linha ' + String(index + 1) + ' · ';
    if (row.id) {
      if (
        !chart.id ||
        !row.id.startsWith(chart.id + ':') ||
        !/^\d+:\d+$/.test(row.id) ||
        rowIds.has(row.id)
      )
        problems.push(line + 'identificador de linha repetido ou de outra guia.');
      rowIds.add(row.id);
    }
    const tuple: string[] = [];
    const progress: string[] = [];
    const path = row.varianteUid ? parseFakePath(row.varianteUid) : null;
    if (
      !path ||
      path.grupoId !== grupoId ||
      !variants.has(path.varianteId) ||
      used.has(path.varianteId)
    )
      problems.push(line + 'vínculo com tamanho inválido ou repetido.');
    if (path) used.add(path.varianteId);
    const main = key(attr(row, chart.main_attribute_id ?? ''));
    if (!main || mainKeys.has(main)) problems.push(line + 'tamanho principal ausente ou repetido.');
    if (main) mainKeys.add(main);
    const ids = new Set<string>();
    const numeric = new Map<string, number>();
    for (const a of row.attributes ?? []) {
      const col = grid.colunas.find((c) => c.parts.some((p) => p.attributeId === a.id));
      const part = col?.parts.find((p) => p.attributeId === a.id);
      if (!part || !col || ids.has(a.id) || !filled(a)) {
        problems.push(line + 'coluna inválida: ' + a.id);
        continue;
      }
      ids.add(a.id);
      const cell = mlChartCell.parse({
        id: a.id,
        value_id: a.value_id ?? null,
        value_name: a.value_name ?? null,
        unit_id: a.unit_id ?? null,
        valueList: a.valueList ?? null,
      });
      if (cell.valueList?.length && part.kind !== 'multiselect')
        problems.push(line + 'lista não permitida: ' + a.id);
      if (part.kind !== 'number' && cell.unit_id)
        problems.push(line + 'unidade não permitida em ' + a.id);
      if (part.kind === 'select' || part.kind === 'multiselect') {
        for (const v of cell.valueList?.length ? cell.valueList : [cell]) {
          if (
            !part.values.some(
              (option) =>
                option.id === v.value_id && (!v.value_name || v.value_name === option.name),
            )
          )
            problems.push(line + 'opção inválida em ' + a.id);
          if (col.sizeEquivalence || part.kind === 'multiselect') {
            const option = JSON.stringify([a.id, v.value_id]);
            const previousRow = equivalences.get(option);
            if (previousRow != null)
              problems.push(
                line +
                  'equivalência de tamanho repetida em ' +
                  a.id +
                  ' com a linha ' +
                  previousRow +
                  '.',
              );
            else equivalences.set(option, index + 1);
          }
        }
      }
      if (part.kind === 'number') {
        const raw = a.value_name ?? '';
        const number = Number(raw.replace(',', '.'));
        if (!/^\d+(?:[.,]\d+)?$/.test(raw) || !Number.isFinite(number) || number <= 0)
          problems.push(line + 'medida inválida em ' + a.id);
        const unit = a.unit_id ?? null;
        const allowed = new Set(
          [col.unit.default, ...col.unit.options.map((o) => o.id)].filter(Boolean),
        );
        if (allowed.size ? !unit || !allowed.has(unit) : unit != null)
          problems.push(line + 'unidade não permitida em ' + a.id);
        if (!col.sizeEquivalence && a.id !== chart.main_attribute_id && a.id !== 'SIZE') {
          // Compare physical measurements only. Never use this fold for the persisted wire diff.
          const value = JSON.stringify([a.id, unit, number]);
          const duplicate = duplicates.get(value);
          if (duplicate != null)
            problems.push(
              line +
                'medida repetida em ' +
                a.id +
                ' com a linha ' +
                duplicate +
                '. Consulte a fonte.',
            );
          else duplicates.set(value, index + 1);
          tuple.push(value);
        }
        const prev = previous.get(a.id);
        if (prev && (prev.unit !== unit || number < prev.number)) progress.push(a.id);
        previous.set(a.id, { number, unit });
        numeric.set(a.id, number);
      }
    }
    if (tuple.length) {
      const signature = JSON.stringify(tuple.sort());
      const duplicate = tuples.get(signature);
      if (duplicate != null)
        problems.push(
          line +
            'conjunto de medidas idêntico ao da linha ' +
            duplicate +
            '. Não ajuste os valores sem comprovação.',
        );
      else tuples.set(signature, index + 1);
    }
    if (progress.length) {
      warnings.push(line + 'confira a progressão e as unidades de ' + progress.join(', ') + '.');
      confirmations.push(line + 'conferi cada mudança de progressão e unidade com a fonte.');
    }
    for (const c of grid.colunas) {
      if (c.required && c.parts.some((p) => !ids.has(p.attributeId)))
        problems.push(line + 'preencha ' + c.key + '.');
      const [a, b] = c.parts.map((p) => numeric.get(p.attributeId));
      if (a != null && b != null && a > b)
        problems.push(line + 'intervalo invertido em ' + c.key + '.');
    }
  }
  return { blocked: problems, warnings, confirmations };
}
