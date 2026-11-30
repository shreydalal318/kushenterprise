import ExcelJS from 'exceljs';

/**
 * Blank .xlsx templates, laid out like the owner's "Stock import template": a "How to fill" sheet,
 * then "Items" and/or "Opening Stock" with the headers on row 1 (" *" marks a required column).
 * Every header is one the importer recognises, so the columns match themselves.
 */

interface TemplateCol { header: string; help: string; example: string; width?: number; kind?: 'text' | 'money' | 'int' | 'auto' }

export const ITEMS_SHEET = 'Items';
export const STOCK_SHEET = 'Opening Stock';

export const ITEM_TEMPLATE_COLS: TemplateCol[] = [
  { header: 'Item Name *', help: 'Product name. For lenses write the model name on each power row (the same name on every row).', example: 'OptiClear Hydrophobic IOL', width: 36 },
  { header: 'Item Code / SKU', help: 'Your item code. Used first to find items already in the system; made from the name if left empty.', example: 'OC-IOL', width: 16, kind: 'text' },
  { header: 'Category *', help: 'Created if it does not exist (e.g. Intraocular Lens, Consumable, Instrument).', example: 'Intraocular Lens', width: 18 },
  { header: 'Brand / Company', help: 'Brand, company or manufacturer. Created if it does not exist.', example: 'OptiClear', width: 16 },
  { header: 'HSN Code *', help: '4, 6 or 8 digits.', example: '90213900', width: 12, kind: 'text' },
  { header: 'GST % *', help: 'One of the rates in Settings → GST rates.', example: '5', width: 9 },
  { header: 'Unit *', help: 'One of Settings → Units (NOS / PCS are read as pcs).', example: 'pcs', width: 8 },
  { header: 'MRP', help: 'Per unit.', example: '18000', width: 11, kind: 'money' },
  { header: 'Sale Rate *', help: 'Default selling rate before GST; not above MRP.', example: '11875', width: 11, kind: 'money' },
  { header: 'Purchase Rate', help: 'Cost per unit (saved only for users who may see costs).', example: '7400', width: 13, kind: 'money' },
  { header: 'Barcode', help: 'Manufacturer EAN / GTIN or any barcode on the pack, so the item can be scanned.', example: '8901234567890', width: 16, kind: 'text' },
  { header: 'Power (lenses)', help: 'Lenses only: one row per power, e.g. +21.00 D. Leave empty for other items.', example: '+21.00 D', width: 13, kind: 'text' },
  { header: 'Reorder Level', help: 'Low-stock alert at this quantity.', example: '3', width: 12, kind: 'int' },
];

export const STOCK_TEMPLATE_COLS: TemplateCol[] = [
  { header: 'Item Name *', help: 'Must match an item in the system (or tick "create these items too").', example: 'OptiClear Hydrophobic IOL', width: 36 },
  { header: 'Item Code / SKU', help: 'Used first to find the item.', example: 'OC-IOL', width: 16, kind: 'text' },
  { header: 'Power (lenses)', help: 'Lenses only, e.g. +21.00 D.', example: '+21.00 D', width: 13, kind: 'text' },
  { header: 'Batch No. *', help: 'One row per batch. The same item can have many rows.', example: 'OC22407B', width: 14, kind: 'text' },
  { header: 'Expiry Date *', help: 'dd-mm-yyyy (06-11-2028), mm/yyyy (11/2028) or an Excel date. A month alone means its last day.', example: '06-11-2028', width: 14, kind: 'text' },
  { header: 'Quantity *', help: 'Whole units on hand on the opening date. Rows with 0 are left out.', example: '2', width: 10, kind: 'int' },
  { header: 'Cost Rate *', help: 'Cost per unit for stock valuation (saved only for users who may see costs).', example: '7400', width: 11, kind: 'money' },
  { header: 'MRP', help: 'Used when the item is created by this import; MRP is kept per item.', example: '18000', width: 11, kind: 'money' },
  { header: 'Serial Numbers (lenses)', help: 'Serial-tracked lenses: one serial per unit, separated by commas. The count must equal Quantity.', example: 'OCT22407B01155, OCT22407B01156', width: 34, kind: 'text' },
  { header: 'Location', help: 'Optional. Must match a location under Stock; empty means the one chosen on screen.', example: 'Main store', width: 14 },
  { header: 'Value at cost (auto)', help: 'Worked out by Excel (Quantity × Cost Rate). Never imported.', example: '14800', width: 16, kind: 'auto' },
];

const NAVY = 'FF1B3A5C';
const REQUIRED = 'FFFFF2CC';
const OPTIONAL = 'FFDCE3EE';
const FORMULA_ROWS = 1000;

function addDataSheet(wb: ExcelJS.Workbook, name: string, cols: TemplateCol[]) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = cols.map((c) => ({ header: c.header, width: c.width ?? 14, style: c.kind === 'text' ? { numFmt: '@' } : c.kind === 'money' || c.kind === 'auto' ? { numFmt: '#,##0.00' } : c.kind === 'int' ? { numFmt: '0' } : {} }));
  const head = ws.getRow(1);
  cols.forEach((c, i) => {
    const cell = head.getCell(i + 1);
    cell.font = { bold: true, color: { argb: NAVY } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: c.header.includes('*') ? REQUIRED : OPTIONAL } };
    cell.alignment = { vertical: 'middle', wrapText: true };
    cell.note = c.help;
  });
  head.height = 30;
  const auto = cols.findIndex((c) => c.kind === 'auto');
  if (auto >= 0) {
    const qty = cols.findIndex((c) => c.header.startsWith('Quantity')) + 1;
    const cost = cols.findIndex((c) => c.header.startsWith('Cost Rate')) + 1;
    const L = (n: number) => String.fromCharCode(64 + n);
    for (let r = 2; r <= FORMULA_ROWS + 1; r++) {
      ws.getCell(r, auto + 1).value = { formula: `IF(AND(ISNUMBER(${L(qty)}${r}),ISNUMBER(${L(cost)}${r})),${L(qty)}${r}*${L(cost)}${r},"")` };
    }
  }
}

export async function buildTemplate(kind: 'items' | 'stock' | 'both'): Promise<{ fileName: string; body: Buffer }> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Kush Enterprise';
  wb.created = new Date();
  const help = wb.addWorksheet('How to fill');
  help.getColumn(1).width = 26;
  help.getColumn(2).width = 100;
  help.getColumn(3).width = 34;
  const line = (a: string, b = '', c = '') => help.addRow([a, b, c]);
  help.addRow(['Kush Enterprise — import template']).font = { bold: true, size: 14, color: { argb: NAVY } };
  line('Fill the data sheet(s), save, then upload on the website: Stock → Import. Yellow headers are required, blue-grey ones optional.');
  line('Rows without an Item Name are ignored. Re-uploading the same file updates instead of duplicating.');
  line('');
  const section = (title: string, cols: TemplateCol[]) => {
    help.addRow([title, 'What to write', 'Example']).font = { bold: true, color: { argb: NAVY } };
    for (const c of cols) line(c.header, c.help, c.example);
    line('');
  };
  if (kind !== 'stock') section(`${ITEMS_SHEET} sheet (one row per product; lenses: one row per power)`, ITEM_TEMPLATE_COLS);
  if (kind !== 'items') section(`${STOCK_SHEET} sheet (one row per batch, as on the opening date)`, STOCK_TEMPLATE_COLS);
  help.getColumn(2).alignment = { wrapText: true, vertical: 'top' };
  if (kind !== 'stock') addDataSheet(wb, ITEMS_SHEET, ITEM_TEMPLATE_COLS);
  if (kind !== 'items') addDataSheet(wb, STOCK_SHEET, STOCK_TEMPLATE_COLS);
  wb.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 1, visibility: 'visible' }];
  const fileName = kind === 'items' ? 'kush-item-master-template.xlsx' : kind === 'stock' ? 'kush-opening-stock-template.xlsx' : 'kush-stock-import-template.xlsx';
  return { fileName, body: Buffer.from(await wb.xlsx.writeBuffer()) };
}
