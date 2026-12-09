import { strFromU8, strToU8, unzipSync, zipSync, type Unzipped } from 'fflate';

export const MAX_TIKTOK_STOCK_WORKBOOK_BYTES = 5_000_000;
export const MAX_TIKTOK_STOCK_WORKBOOK_ROWS = 5_000;

// The 5 MB upload limit applies to the ZIP, not to the XML allocated in the browser.
const MAX_EXPANDED_BYTES = 32 * 1024 * 1024;
const MAX_PARTS = 128;
const SHEET_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const OFFICE_RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const REFERENCE_HEADERS = [
  ['A', 'Nome do Produto'],
  ['B', 'ID do produto'],
  ['C', 'SKU'],
  ['D', 'SKU do vendedor'],
  ['E', 'ID do SKU'],
  ['F', 'Quantidade disponível'],
  ['G', 'Quantidade bloqueada'],
  ['H', 'Quantidade de reabastecimento sugerida'],
] as const;
const WAREHOUSE_PREFIX = 'Quantidade total em ';

export class TikTokStockWorkbookError extends Error {
  override name = 'TikTokStockWorkbookError';
}

export interface TikTokStockWorkbookRow {
  readonly rowNumber: number;
  readonly productName: string;
  readonly sellerSku: string;
  readonly tiktokSkuId: string;
  readonly lockedQuantity: number | null;
  readonly availableQuantity: number | null;
  readonly warehouseQuantity: number | null;
  readonly warehouseLinked: boolean;
}

export interface TikTokStockWorkbook {
  readonly warehouse: string;
  readonly rows: readonly TikTokStockWorkbookRow[];
  readonly parts: Readonly<Unzipped>;
  readonly worksheetPath: string;
}

function invalidTemplate(): never {
  throw new TikTokStockWorkbookError(
    'Selecione a planilha original de reposição de estoque em massa do TikTok Shop, com um único depósito.',
  );
}

function isFlateError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && typeof error.code === 'number';
}

function unzipWorkbook(bytes: Uint8Array): Unzipped {
  if (bytes.length > MAX_TIKTOK_STOCK_WORKBOOK_BYTES) {
    throw new TikTokStockWorkbookError('A planilha precisa ter até 5 MB.');
  }
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    return invalidTemplate();
  }

  const sizes = new Map<string, number>();
  let expandedSize = 0;
  let compressedSize = 0;
  try {
    const parts = unzipSync(bytes, {
      filter(part) {
        expandedSize += part.originalSize;
        compressedSize += part.size;
        if (
          sizes.size >= MAX_PARTS ||
          sizes.has(part.name) ||
          part.name === '__proto__' ||
          expandedSize > MAX_EXPANDED_BYTES ||
          compressedSize > bytes.length
        ) {
          return invalidTemplate();
        }
        sizes.set(part.name, part.originalSize);
        return true;
      },
    });
    for (const [name, size] of sizes) {
      if (parts[name]?.length !== size) return invalidTemplate();
    }
    return parts;
  } catch (error) {
    if (isFlateError(error)) return invalidTemplate();
    throw error;
  }
}

function parseXmlPart(parts: Readonly<Unzipped>, path: string, root: string, ns = SHEET_NS) {
  if (!Object.hasOwn(parts, path)) return invalidTemplate();
  try {
    const xml = strFromU8(parts[path]!);
    if (xml.includes('<!DOCTYPE')) return invalidTemplate();
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.documentElement.localName !== root || doc.documentElement.namespaceURI !== ns) {
      return invalidTemplate();
    }
    return { doc, xml };
  } catch (error) {
    if (isFlateError(error)) return invalidTemplate();
    throw error;
  }
}

function child(parent: Element | undefined, name: string): Element | undefined {
  return Array.from(parent?.children ?? []).find(
    (node) => node.localName === name && node.namespaceURI === SHEET_NS,
  );
}

function loadRelatedParts(parts: Unzipped) {
  const { doc: workbook } = parseXmlPart(parts, 'xl/workbook.xml', 'workbook');
  const sheets = workbook.getElementsByTagNameNS(SHEET_NS, 'sheet');
  if (sheets.length !== 1) return invalidTemplate();
  const sheetId = sheets[0]?.getAttributeNS(OFFICE_RELS, 'id');
  if (!sheetId) return invalidTemplate();

  const { doc: rels } = parseXmlPart(
    parts,
    'xl/_rels/workbook.xml.rels',
    'Relationships',
    PACKAGE_RELS,
  );
  const relationships = Array.from(rels.getElementsByTagNameNS(PACKAGE_RELS, 'Relationship'));
  const worksheet = relationships.find(
    (ref) =>
      ref.getAttribute('Id') === sheetId && ref.getAttribute('Type') === `${OFFICE_RELS}/worksheet`,
  );
  const sharedStrings = relationships.find(
    (ref) => ref.getAttribute('Type') === `${OFFICE_RELS}/sharedStrings`,
  );
  if (!worksheet) return invalidTemplate();
  return {
    worksheetPath: relatedPartPath(worksheet),
    sharedStringsPath: sharedStrings ? relatedPartPath(sharedStrings) : null,
  };
}

function relatedPartPath(relationship: Element): string {
  const target = relationship.getAttribute('Target');
  if (!target || relationship.getAttribute('TargetMode') === 'External') return invalidTemplate();
  const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  if (!/^xl\/(?:[\w-]+\/)*[\w-]+\.xml$/.test(path)) return invalidTemplate();
  return path;
}

function textRuns(node: Element | undefined): string {
  // Rich-text runs can also include phonetic annotations. Only t and r/t carry cell text.
  return Array.from(node?.children ?? [])
    .map((el) => (el.localName === 't' ? el : el.localName === 'r' ? child(el, 't') : null))
    .map((el) => el?.textContent ?? '')
    .join('');
}

function cellText(cell: Element | undefined, strings: readonly string[]): string | null {
  if (!cell || child(cell, 'f')) return null;
  const type = cell.getAttribute('t');
  if (type === 'inlineStr') return textRuns(child(cell, 'is'));
  const value = child(cell, 'v')?.textContent ?? '';
  if (type === 's' && /^\d+$/.test(value)) return strings[Number(value)] ?? null;
  if (type === 'str') return value;
  return null;
}

function cellQuantity(cell: Element | undefined): number | null {
  if (!cell || child(cell, 'f')) return null;
  const type = cell.getAttribute('t');
  const value = child(cell, 'v')?.textContent ?? '';
  if ((type !== null && type !== 'n') || !/^\d+$/.test(value)) return null;
  const quantity = Number(value);
  return Number.isSafeInteger(quantity) ? quantity : null;
}

function worksheetRows(doc: Document): Element[] {
  const sheetData = child(doc.documentElement, 'sheetData');
  if (!sheetData) return invalidTemplate();
  const rows = Array.from(sheetData.getElementsByTagNameNS(SHEET_NS, 'row'));
  if (rows.length > MAX_TIKTOK_STOCK_WORKBOOK_ROWS + 3) {
    throw new TikTokStockWorkbookError('Cada planilha pode conter até 5.000 SKUs.');
  }
  return rows;
}

function rowCells(row: Element, rowNumber: number): Map<string, Element> {
  const cells = new Map<string, Element>();
  for (const cell of Array.from(row.getElementsByTagNameNS(SHEET_NS, 'c'))) {
    const ref = cell.getAttribute('r');
    const match = /^([A-I])([1-9]\d*)$/.exec(ref ?? '');
    if (!match?.[1] || Number(match[2]) !== rowNumber || cells.has(match[1]))
      return invalidTemplate();
    cells.set(match[1], cell);
  }
  return cells;
}

export function readTikTokStockWorkbook(bytes: Uint8Array): TikTokStockWorkbook {
  const parts = unzipWorkbook(bytes);
  const { worksheetPath, sharedStringsPath } = loadRelatedParts(parts);
  const strings = sharedStringsPath
    ? Array.from(
        parseXmlPart(parts, sharedStringsPath, 'sst').doc.getElementsByTagNameNS(SHEET_NS, 'si'),
        textRuns,
      )
    : [];
  const { doc } = parseXmlPart(parts, worksheetPath, 'worksheet');
  const [header, ...data] = worksheetRows(doc);
  if (!header || header.getAttribute('r') !== '1') return invalidTemplate();
  const headers = rowCells(header, 1);
  for (const [column, name] of REFERENCE_HEADERS) {
    if (cellText(headers.get(column), strings) !== name) return invalidTemplate();
  }
  const warehouseHeader = cellText(headers.get('I'), strings);
  if (!warehouseHeader?.startsWith(WAREHOUSE_PREFIX)) return invalidTemplate();
  const warehouse = warehouseHeader.slice(WAREHOUSE_PREFIX.length).trim();
  if (!warehouse) return invalidTemplate();

  const rows: TikTokStockWorkbookRow[] = [];
  let previousRow = 1;
  for (const row of data) {
    const rowNumber = Number(row.getAttribute('r'));
    if (!Number.isSafeInteger(rowNumber) || rowNumber <= previousRow) return invalidTemplate();
    previousRow = rowNumber;
    // TikTok reserves rows 2 and 3 for instructions.
    if (rowNumber < 4) continue;
    const cells = rowCells(row, rowNumber);
    if (cells.size === 0) continue;
    const tiktokSkuId = cellText(cells.get('E'), strings);
    if (!tiktokSkuId || !/^\d+$/.test(tiktokSkuId)) return invalidTemplate();
    const warehouseCell = cells.get('I');
    rows.push({
      rowNumber,
      productName: cellText(cells.get('A'), strings) ?? '',
      sellerSku: cellText(cells.get('D'), strings) ?? '',
      tiktokSkuId,
      availableQuantity: cellQuantity(cells.get('F')),
      lockedQuantity: cellQuantity(cells.get('G')),
      warehouseQuantity: cellQuantity(warehouseCell),
      warehouseLinked: cellText(warehouseCell, strings)?.trim() !== '/',
    });
  }
  if (rows.length === 0) {
    throw new TikTokStockWorkbookError('A planilha do TikTok Shop está sem SKUs.');
  }
  if (rows.length > MAX_TIKTOK_STOCK_WORKBOOK_ROWS) {
    throw new TikTokStockWorkbookError('Cada planilha pode conter até 5.000 SKUs.');
  }
  return { warehouse, rows, parts, worksheetPath };
}

export function writeTikTokStockWorkbook(
  workbook: TikTokStockWorkbook,
  quantities: ReadonlyMap<number, number>,
): Uint8Array {
  const blocked = (): never => {
    throw new TikTokStockWorkbookError(
      'Revise todos os SKUs antes de baixar a planilha para o TikTok.',
    );
  };
  if (quantities.size !== workbook.rows.length) return blocked();

  const sheet = parseXmlPart(workbook.parts, workbook.worksheetPath, 'worksheet');
  const rowElements = new Map(
    worksheetRows(sheet.doc).map((row) => [Number(row.getAttribute('r')), row]),
  );
  const seenIds = new Set<string>();
  const seenSkus = new Set<string>();
  for (const row of workbook.rows) {
    const quantity = quantities.get(row.rowNumber);
    if (
      quantity === undefined ||
      !Number.isSafeInteger(quantity) ||
      quantity < 0 ||
      !row.sellerSku.trim() ||
      seenSkus.has(row.sellerSku) ||
      seenIds.has(row.tiktokSkuId) ||
      row.lockedQuantity !== 0 ||
      row.warehouseQuantity === null ||
      !row.warehouseLinked
    ) {
      return blocked();
    }
    seenSkus.add(row.sellerSku);
    seenIds.add(row.tiktokSkuId);
    const element = rowElements.get(row.rowNumber);
    const cell = element ? rowCells(element, row.rowNumber).get('I') : undefined;
    const value = child(cell, 'v');
    if (!value) return blocked();
    if (quantity !== row.warehouseQuantity) value.textContent = String(quantity);
  }

  // Keep the Seller Center workbook and replace only the editable sheet values.
  const declaration = /^<\?xml[^?]+\?>\s*/.exec(sheet.xml)?.[0] ?? '';
  const xml = declaration + new XMLSerializer().serializeToString(sheet.doc);
  const bytes = zipSync(
    { ...workbook.parts, [workbook.worksheetPath]: strToU8(xml) },
    { level: 6 },
  );
  if (bytes.length > MAX_TIKTOK_STOCK_WORKBOOK_BYTES) {
    throw new TikTokStockWorkbookError(
      'A planilha preenchida passou de 5 MB. Selecione menos SKUs.',
    );
  }
  return bytes;
}
