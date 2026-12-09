import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  MAX_TIKTOK_STOCK_WORKBOOK_BYTES,
  readTikTokStockWorkbook,
  TikTokStockWorkbookError,
  writeTikTokStockWorkbook,
} from './workbook';

const SHEET = 'xl/worksheets/sheet1.xml';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const OFFICE_RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CONTENT_TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types';
const SHEET_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

// Entirely synthetic OOXML. The PT-BR columns and row layout match the documented template.
function syntheticWorkbook(): Uint8Array {
  const rows = [
    [
      'Nome do Produto',
      'ID do produto',
      'SKU',
      'SKU do vendedor',
      'ID do SKU',
      'Quantidade disponível',
      'Quantidade bloqueada',
      'Quantidade de reabastecimento sugerida',
      'Quantidade total em Armazém Fictício',
    ],
    ['', '', '', '', '', 'Disponível', 'Bloqueado', 'Sugestão', 'Total do armazém'],
    [
      'Referência',
      'Referência',
      'Referência',
      'Referência',
      'Referência',
      'Referência',
      'Referência',
      'Referência',
      'Editável',
    ],
    [
      'Produto fictício Á & B',
      '8000000000000000400',
      'P',
      '00041',
      '8000000000000000041',
      5,
      0,
      1,
      6,
    ],
    [
      'Produto fictício Á & B',
      '8000000000000000400',
      'M',
      '00042',
      '8000000000000000042',
      2,
      0,
      0,
      2,
    ],
  ];
  const sharedStrings: string[] = [];
  const sheetRows = rows.map((row, index) => {
    const rowNumber = index + 1;
    const cells = row.map((value, column) => {
      const ref = 'ABCDEFGHI'[column] + String(rowNumber);
      if (typeof value === 'number') return `<c r="${ref}"><v>${value}</v></c>`;
      const sharedIndex = sharedStrings.push(value) - 1;
      return `<c r="${ref}" t="s"><v>${sharedIndex}</v></c>`;
    });
    return `<row r="${rowNumber}">${cells.join('')}</row>`;
  });
  const strings = sharedStrings.map((value) => `<si><t>${value.replaceAll('&', '&amp;')}</t></si>`);
  return zipSync({
    '[Content_Types].xml': strToU8(`<Types xmlns="${CONTENT_TYPES}">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${SHEET_TYPE}.sheet.main+xml"/>
      <Override PartName="/${SHEET}" ContentType="${SHEET_TYPE}.worksheet+xml"/>
      <Override PartName="/xl/sharedStrings.xml" ContentType="${SHEET_TYPE}.sharedStrings+xml"/>
    </Types>`),
    '_rels/.rels': strToU8(`<Relationships xmlns="${PACKAGE_RELS}">
      <Relationship Id="rId1" Type="${OFFICE_RELS}/officeDocument" Target="xl/workbook.xml"/>
    </Relationships>`),
    'xl/workbook.xml': strToU8(`<workbook xmlns="${NS}" xmlns:r="${OFFICE_RELS}">
      <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
    </workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<Relationships xmlns="${PACKAGE_RELS}">
      <Relationship Id="rId1" Type="${OFFICE_RELS}/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="${OFFICE_RELS}/sharedStrings" Target="/xl/sharedStrings.xml"/>
    </Relationships>`),
    'xl/sharedStrings.xml': strToU8(`<sst xmlns="${NS}">${strings.join('')}</sst>`),
    [SHEET]: strToU8(
      `<worksheet xmlns="${NS}"><sheetData>${sheetRows.join('')}</sheetData></worksheet>`,
    ),
  });
}

const fixture = syntheticWorkbook();

function parseSheet(data: Uint8Array): Document {
  return new DOMParser().parseFromString(strFromU8(data), 'application/xml');
}

function cell(doc: Document, ref: string): Element {
  return Array.from(doc.getElementsByTagNameNS(NS, 'c')).find((c) => c.getAttribute('r') === ref)!;
}

function value(doc: Document, ref: string): Element {
  return cell(doc, ref).getElementsByTagNameNS(NS, 'v')[0]!;
}

function changeFixture(change: (doc: Document) => void): Uint8Array {
  const parts = unzipSync(fixture);
  const doc = parseSheet(parts[SHEET]!);
  change(doc);
  parts[SHEET] = strToU8(new XMLSerializer().serializeToString(doc));
  return zipSync(parts);
}

describe('TikTok Stock workbook', () => {
  it('round-trips the PT-BR template layout and changes only the warehouse values', () => {
    const workbook = readTikTokStockWorkbook(fixture);
    expect(workbook.warehouse).toBe('Armazém Fictício');
    expect(workbook.rows).toEqual([
      {
        rowNumber: 4,
        productName: 'Produto fictício Á & B',
        sellerSku: '00041',
        tiktokSkuId: '8000000000000000041',
        lockedQuantity: 0,
        availableQuantity: 5,
        warehouseQuantity: 6,
        warehouseLinked: true,
      },
      {
        rowNumber: 5,
        productName: 'Produto fictício Á & B',
        sellerSku: '00042',
        tiktokSkuId: '8000000000000000042',
        lockedQuantity: 0,
        availableQuantity: 2,
        warehouseQuantity: 2,
        warehouseLinked: true,
      },
    ]);

    const roundTrip = writeTikTokStockWorkbook(
      workbook,
      new Map([
        [4, 19],
        [5, 0],
      ]),
    );
    expect(readTikTokStockWorkbook(roundTrip).rows).toEqual([
      { ...workbook.rows[0], warehouseQuantity: 19 },
      { ...workbook.rows[1], warehouseQuantity: 0 },
    ]);
    const original = unzipSync(fixture);
    const written = unzipSync(roundTrip);
    expect(Object.keys(written).sort()).toEqual(Object.keys(original).sort());
    for (const name of Object.keys(original)) {
      if (name !== SHEET) expect(written[name]).toEqual(original[name]);
    }
    const before = parseSheet(original[SHEET]!);
    const after = parseSheet(written[SHEET]!);
    value(after, 'I4').textContent = value(before, 'I4').textContent;
    value(after, 'I5').textContent = value(before, 'I5').textContent;
    const serializer = new XMLSerializer();
    expect(serializer.serializeToString(after)).toBe(serializer.serializeToString(before));
  });

  it('reports a locked row and an unlinked warehouse cell, and rejects both for upload', () => {
    const blocked = readTikTokStockWorkbook(
      changeFixture((doc) => {
        value(doc, 'G4').textContent = '2';
        cell(doc, 'I5').setAttribute('t', 'str');
        value(doc, 'I5').textContent = '/';
      }),
    );
    expect(blocked.rows[0]).toMatchObject({ lockedQuantity: 2, warehouseLinked: true });
    expect(blocked.rows[1]).toMatchObject({ warehouseQuantity: null, warehouseLinked: false });
    expect(() =>
      writeTikTokStockWorkbook(
        blocked,
        new Map([
          [4, 4],
          [5, 5],
        ]),
      ),
    ).toThrow('Revise');
  });

  it('keeps missing and repeated seller SKUs visible in the parsed rows', () => {
    const blank = readTikTokStockWorkbook(
      changeFixture((doc) => {
        value(doc, 'D4').textContent = value(doc, 'A2').textContent;
      }),
    );
    const duplicate = readTikTokStockWorkbook(
      changeFixture((doc) => {
        value(doc, 'D5').textContent = value(doc, 'D4').textContent;
      }),
    );
    expect(blank.rows.map((row) => row.sellerSku)).toEqual(['', '00042']);
    expect(duplicate.rows.map((row) => row.sellerSku)).toEqual(['00041', '00041']);
    expect(() =>
      writeTikTokStockWorkbook(
        duplicate,
        new Map([
          [4, 1],
          [5, 2],
        ]),
      ),
    ).toThrow('Revise');
  });

  it('rejects partial output and quantities that are decimal, negative, or assigned to another row', () => {
    const workbook = readTikTokStockWorkbook(fixture);
    const incomplete = new Map([[4, 1]]);
    const invalid = [
      incomplete,
      new Map([
        [4, 0.5],
        [5, 0],
      ]),
      new Map([
        [4, -1],
        [5, 0],
      ]),
      new Map([
        [4, 1],
        [6, 0],
      ]),
    ];
    for (const quantities of invalid) {
      expect(() => writeTikTokStockWorkbook(workbook, quantities)).toThrow('Revise');
    }
  });

  it('rejects multiple warehouses, lossy numeric IDs and non-workbook inputs', () => {
    const multiWarehouse = changeFixture((doc) => {
      const otherWarehouse = cell(doc, 'I1').cloneNode(true) as Element;
      otherWarehouse.setAttribute('r', 'J1');
      cell(doc, 'I1').after(otherWarehouse);
    });
    const numericId = changeFixture((doc) => {
      cell(doc, 'E4').removeAttribute('t');
      value(doc, 'E4').textContent = '8000000000000000041';
    });
    for (const input of [multiWarehouse, numericId, strToU8('SKU,Estoque\nABC,2')]) {
      expect(() => readTikTokStockWorkbook(input)).toThrow(TikTokStockWorkbookError);
    }
    expect(() =>
      readTikTokStockWorkbook(new Uint8Array(MAX_TIKTOK_STOCK_WORKBOOK_BYTES + 1)),
    ).toThrow('5 MB');
  });
});
