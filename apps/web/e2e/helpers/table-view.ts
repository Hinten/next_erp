import { type Locator, type Page, expect } from '@playwright/test';

export type ListMode = 'live' | 'static';

export type ListModeReason =
  | 'override'
  | 'no-declared-query'
  | 'filter'
  | 'search'
  | 'ids'
  | 'sort';

export interface ListModeExpectation {
  mode: ListMode;
  policy: ListMode;
  reason: ListModeReason | null;
}

type ListModeScope = Page | Locator;

/** The TableView indicator exposes the transport without coupling specs to its visible copy. */
function listModeIndicator(scope: ListModeScope) {
  return scope.locator('[data-list-mode]');
}

/** Assert the TableView transport, plus its policy state when supplied. */
export async function expectListMode(
  scope: ListModeScope,
  mode: ListMode,
  reason?: ListModeReason | null,
  policy?: ListMode,
): Promise<void> {
  const indicator = listModeIndicator(scope);
  await expect(indicator).toHaveAttribute('data-list-mode', mode, { timeout: 15_000 });
  if (reason !== undefined) {
    await expect(indicator).toHaveAttribute('data-list-reason', reason ?? '');
  }
  if (policy !== undefined) {
    await expect(indicator).toHaveAttribute('data-list-policy', policy);
  }
}

/** Verify both sides of a list-mode transition around one completed gesture. */
export async function transitionListMode(
  scope: ListModeScope,
  before: ListModeExpectation,
  after: ListModeExpectation,
  gesture: () => Promise<unknown>,
): Promise<void> {
  await expectListMode(scope, before.mode, before.reason, before.policy);
  await gesture();
  await expectListMode(scope, after.mode, after.reason, after.policy);
}

/**
 * Helpers for driving the generic `TableView` (`@delfrance/ui`): per-column
 * filters, header sorting, row selection and ActionBar actions.
 */

/** Assert a data row containing `text` is visible. */
export async function expectRowVisible(page: Page, text: string): Promise<void> {
  await expect(page.getByRole('row', { name: new RegExp(text) })).toBeVisible({ timeout: 10_000 });
}

/** Assert no data row contains `text`. */
export async function expectRowHidden(page: Page, text: string): Promise<void> {
  await expect(page.getByRole('row', { name: new RegExp(text) })).toHaveCount(0, {
    timeout: 10_000,
  });
}

/**
 * The TableView search box (the opt-in `search` prop's input).
 *
 * ⚠️ Located by its stable `aria-label`, never by its placeholder. The
 * placeholder is presentational and tracks what the search can DO — /produtos'
 * went from "Buscar por nome…" to naming SKU and marketplace ids the day it
 * learned to resolve them — which silently breaks every `getByPlaceholder`
 * call site at once, across specs that have nothing to do with the change.
 * `exact` because other screens carry `Buscar por …` labels of their own.
 */
export function tableViewSearchBox(page: Page) {
  return page.getByLabel('Buscar', { exact: true });
}

/** Type a term into the TableView search box. */
export async function searchTableView(page: Page, term: string): Promise<void> {
  await tableViewSearchBox(page).fill(term);
}

/** Assert the TableView's "no results" empty state is shown. */
export async function expectEmptyState(page: Page): Promise<void> {
  await expect(page.getByText('Nenhum resultado.')).toBeVisible({ timeout: 10_000 });
}

/** Text content of the first body row (header row excluded). */
export async function firstRowText(page: Page): Promise<string> {
  // role=row includes the <thead> row at index 0; data rows start at 1.
  return (await page.getByRole('row').nth(1).textContent()) ?? '';
}

/**
 * The open filter popover for one column.
 *
 * ⚠️ Every control inside a filter popover MUST be located through this, never
 * through `page`. Mantine's `Popover.Dropdown` carries `role="dialog"` plus
 * `aria-labelledby` pointing at the `Filtrar <label>` trigger, so each open
 * popover is a dialog with a UNIQUE accessible name — that is the only thing
 * distinguishing its "Aplicar" / "Limpar" / `<label> contém` controls from
 * identically-named controls anywhere else on the page.
 *
 * Page-scoped locators worked only while the column header was the sole filter
 * surface. `ActiveFilters.tsx` already records the sibling rule for chips
 * ("Nothing here may render a bare column label"); this is the same invariant
 * one layer up, and it is what lets a screen grow a filter panel without
 * reopening every call site.
 *
 * Every input inside renders with `withinPortal: false` (ColumnFilter.tsx), so
 * Select listboxes and date pickers live inside this dialog too, not in a portal.
 */
function filterPopover(page: Page, columnLabel: string) {
  return page.getByRole('dialog', { name: `Filtrar ${columnLabel}`, exact: true });
}

/** Open a column's filter popover via its `Filtrar <label>` icon. */
async function openColumnFilter(page: Page, columnLabel: string) {
  await page.getByRole('button', { name: `Filtrar ${columnLabel}`, exact: true }).click();
  return filterPopover(page, columnLabel);
}

/**
 * Apply a text filter using the column default unless a mode is requested.
 */
export async function applyTextFilter(
  page: Page,
  columnLabel: string,
  value: string,
  mode?: 'Contém' | 'Termina com' | 'Igual a' | 'Inteligente',
): Promise<void> {
  const popover = await openColumnFilter(page, columnLabel);
  if (mode) {
    await popover.getByRole('combobox', { name: 'Modo de busca', exact: true }).click();
    // A column may append a warning to a mode's label (/pedidos' Número shows
    // "Contém (lento: …)"), so match the mode name with an optional "(…)" suffix.
    await popover.getByRole('option', { name: new RegExp(`^${mode}(?: \\(.*\\))?$`) }).click();
  }
  const input = mode
    ? popover.getByLabel(
        `${columnLabel} ${mode === 'Inteligente' ? 'busca inteligente' : mode.toLowerCase()}`,
        { exact: true },
      )
    : popover.getByRole('textbox');
  await input.fill(value);
  await popover.getByRole('button', { name: 'Aplicar', exact: true }).click();
}

/**
 * Open a column's filter popover and pick a `Select` option (enum / boolean
 * columns → `eq`). The Select applies on change; no Apply click needed.
 */
export async function applySelectFilter(
  page: Page,
  columnLabel: string,
  optionLabel: string,
): Promise<void> {
  const popover = await openColumnFilter(page, columnLabel);
  // `getByLabel` also matches the Select's `role="listbox"` popup (same
  // `aria-labelledby`); target the combobox input explicitly.
  await popover.getByRole('combobox', { name: columnLabel, exact: true }).click();
  await popover.getByRole('option', { name: optionLabel, exact: true }).click();
}

/**
 * Open a column's filter popover and pick one segment of a `SegmentedControl`
 * (the NF and Cliente popovers on /pedidos use one to switch input mode). The
 * segment applies on change; no Apply click needed.
 *
 * ⚠️ The radio input is NOT clickable. Mantine renders each segment as a
 * visually hidden `<input type="radio">` (0×0, `opacity: 0`) plus a real
 * `<label>` carrying the text. `getByRole('radio')` resolves the input — that
 * is where its accessible name comes from — but Playwright refuses to click
 * something that is not visible (`element is not visible`, then a 30s timeout).
 * The label is the clickable surface, so start from the role+name and hop to
 * the label bound to that input.
 *
 * ⚠️ A component test cannot catch this: jsdom has no visibility or
 * hit-testing model, so `fireEvent.click` on the same hidden input works there.
 * `ClienteColumnFilter.test.tsx` passes and always did.
 *
 * `label` cannot be located by its text instead — `hasText` is a substring
 * match and a popover routinely holds other labels (the Cliente popover has
 * `Filtrar por cliente`), so asking for `Cliente` would resolve two and fail
 * strict mode.
 *
 * ⚠️ Nothing inside the popover can be asserted AFTER the click, and that is
 * structural rather than a timing problem: a segment that applies a filter puts
 * the new query in flight, `showSkeleton` goes true, and `TableView` swaps the
 * whole `<Table>` — header, filter popovers and all — for skeletons
 * (`TableView.tsx`, the `showSkeleton` branch). `FilterPopover` keeps `opened`
 * in local state, so it remounts closed. The caller's row assertions are what
 * prove the filter landed; `applySelectFilter` above has always worked this way
 * for the same reason.
 */
export async function applySegmentedFilter(
  page: Page,
  columnLabel: string,
  segmentLabel: string,
): Promise<void> {
  const popover = await openColumnFilter(page, columnLabel);
  const radio = popover.getByRole('radio', { name: segmentLabel, exact: true });
  const id = await radio.getAttribute('id');
  expect(
    id,
    `SegmentedControl segment "${segmentLabel}" has no id to bind a label to`,
  ).toBeTruthy();
  await popover.locator(`label[for="${id}"]`).click();
}

/**
 * Dismiss whatever filter popover is open.
 *
 * Belt-and-braces for the filters that apply on CHANGE (a Select, a segmented
 * control), which have no "Aplicar" to dismiss themselves — unlike the text and
 * numeric bodies, whose Apply button closes the popover.
 *
 * Usually there is nothing left to close: applying a filter puts the query in
 * flight, and `TableView` swaps the whole table away for skeletons while it
 * loads, taking every popover with it. This covers the case where it does not —
 * a result served straight from cache, where `loading` never flips — so the
 * next `Filtrar <label>` click is unambiguously a trigger rather than also a
 * click-outside for a popover that is still open.
 *
 * Two presses: the first closes an inline Select listbox if one is still
 * expanded, the second the popover. Both are no-ops when nothing is open.
 */
export async function closeColumnFilter(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
}

/**
 * The active-filter chip row's text for one chip, asserted by its phrase.
 *
 * ⚠️ Scoped to the chip row, never `page`: a chip's phrase carries its column
 * label, which also appears in the table header and inside the filter popover.
 */
export function activeFilterChip(page: Page, text: string) {
  return page.getByLabel('Filtros ativos').getByText(text, { exact: true });
}

/** Open a column's filter popover and click "Limpar". */
export async function clearColumnFilter(page: Page, columnLabel: string): Promise<void> {
  const popover = await openColumnFilter(page, columnLabel);
  await popover.getByRole('button', { name: 'Limpar', exact: true }).click();
}

/**
 * Click a column header to cycle its sort (different col → asc; same → flip).
 * Targets the header's label span by exact text — the sort `onClick` lives on
 * the wrapping group, so the click bubbles up to it.
 *
 * ⚠️ Scoped to `thead`. The label text is not unique on the page: a filter
 * surface listing the same column names would make a page-scoped
 * `getByText(label, { exact: true })` resolve to several nodes and fail
 * Playwright strict mode on every sort call site at once.
 */
export async function clickColumnSort(page: Page, columnLabel: string): Promise<void> {
  await page.locator('thead').getByText(columnLabel, { exact: true }).click();
}

/** Check the selection checkbox of the row containing `text`. */
export async function selectRowByText(page: Page, text: string): Promise<void> {
  const row = page.getByRole('row', { name: new RegExp(text) });
  await row.getByRole('checkbox').check();
}

/** Uncheck the selection checkbox of the row containing `text`. */
export async function deselectRowByText(page: Page, text: string): Promise<void> {
  const row = page.getByRole('row', { name: new RegExp(text) });
  await row.getByRole('checkbox').uncheck();
}

/**
 * Click an ActionBar button and confirm the resulting Mantine modal. The
 * modal confirm label is "Confirmar" (`packages/ui/src/table/ActionBar.tsx`).
 */
export async function clickAction(
  page: Page,
  label: string,
  { confirm = true }: { confirm?: boolean } = {},
): Promise<void> {
  await page.getByRole('button', { name: label, exact: true }).click();
  if (confirm) {
    // `exact: true` — without it Playwright's substring match makes
    // 'Confirmar' match both the modal's own button AND an ActionBar action
    // whose label starts with "Confirmar" (e.g. "Confirmar entrega", #549),
    // a strict-mode violation the moment such an action exists.
    await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  }
}
