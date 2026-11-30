import { addDays, istDateString } from '@kush/core';
import { Prisma, prisma } from '@kush/db';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildReportWorkbook } from '../src/services/report-excel';
import { guessHeaderRow, guessMapping } from '../src/services/import/fields';
import { readSpreadsheet } from '../src/services/import/read';
import { excelSerialToDate, matchUnit, parseDate, parseNumber, parsePower, splitPowerFromName } from '../src/services/import/values';
import { callerFor, makeUser, tag } from './helpers';

/**
 * Item master + batch-wise opening stock import, with Marg-like fixture files (an .xlsx built with
 * the report helper, with a title row above the headers as Marg prints it) and a CSV.
 */

const today = istDateString();
const T = tag().toUpperCase();
let owner: Awaited<ReturnType<typeof makeUser>>;
let store: Awaited<ReturnType<typeof makeUser>>; // MANAGE_STOCK only
let catalog: Awaited<ReturnType<typeof makeUser>>; // MANAGE_PRODUCTS only
type Api = Awaited<ReturnType<typeof callerFor>>['api'];

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64');

/** A Marg-style workbook: company title on row 1, headers on row 2, then the rows. */
async function margXlsx(headers: string[], rows: (string | number | null)[][]) {
  return buildReportWorkbook('Kush Enterprise', [{
    name: 'Sheet1', title: 'KUSH ENTERPRISE — Item List',
    columns: headers.map((h, i) => ({ header: h, key: `c${i}` })),
    rows: rows.map((r) => Object.fromEntries(r.map((v, i) => [`c${i}`, v]))),
  }]);
}

/** Upload → take the guessed header row and columns → the grid the web page sends back. */
async function upload(api: Api, kind: 'items' | 'stock', file: Buffer | string, fileName: string, options: Record<string, boolean> = {}) {
  const p = await api.imports.parse({ kind, fileName, fileBase64: b64(file) });
  return {
    parsed: p,
    grid: { headers: p.rows[p.headerRow]!, rows: p.rows.slice(p.headerRow + 1), firstRowNo: p.headerRow + 2, mapping: p.mapping, fileName, options },
  };
}

beforeAll(async () => {
  owner = await makeUser('OWNER');
  store = await makeUser('EMPLOYEE', { permissions: ['MANAGE_STOCK'] });
  catalog = await makeUser('EMPLOYEE', { permissions: ['MANAGE_PRODUCTS'] });
  const { api } = await callerFor(owner.id);
  const s = await api.settings.get();
  // Other test files edit the shared settings; make sure what these fixtures use is offered.
  const rates = [...new Set([...s.gstRates.map(Number), 0, 5, 12, 18])].sort((a, b) => a - b);
  const units = [...new Set([...s.units, 'pcs', 'box'])];
  await prisma.companySettings.update({ where: { id: 'company' }, data: { gstRates: rates.map((r) => new Prisma.Decimal(r)), units } });
});

describe('cell readers', () => {
  it('reads expiry dates in pack, Indian and Excel forms', () => {
    expect(parseDate('08/27')).toBe('2027-08-31');
    expect(parseDate('08/2027')).toBe('2027-08-31');
    expect(parseDate('02-2028')).toBe('2028-02-29');
    expect(parseDate('31-08-2027')).toBe('2027-08-31');
    expect(parseDate('31/08/27')).toBe('2027-08-31');
    expect(parseDate('31.08.2027')).toBe('2027-08-31');
    expect(parseDate('Aug-2027')).toBe('2027-08-31');
    expect(parseDate('EXP 08/2027')).toBe('2027-08-31');
    expect(parseDate('15-Aug-2027')).toBe('2027-08-15');
    expect(parseDate('2027-08')).toBe('2027-08-31');
    expect(parseDate('2027-08-15')).toBe('2027-08-15');
    expect(parseDate('47000')).toBe(excelSerialToDate(47000));
    expect(parseDate('31-02-2027')).toBe('invalid');
    expect(parseDate('soon')).toBe('invalid');
    expect(parseDate('')).toBeNull();
  });

  it('reads numbers, powers and units the way other software writes them', () => {
    expect(parseNumber('1,50,000.00')).toBe(150000);
    expect(parseNumber('₹ 1,500')).toBe(1500);
    expect(parseNumber('10 Nos')).toBe(10);
    expect(parseNumber('1,500.00/Nos')).toBe(1500);
    expect(parseNumber('(25)')).toBe(-25);
    expect(parseNumber('abc')).toBe('invalid');
    expect(parsePower('+21.00 D')).toEqual({ powerSph: 21, cylinder: null, addPower: null });
    expect(parsePower('-2.5D')).toEqual({ powerSph: -2.5, cylinder: null, addPower: null });
    expect(parsePower('+20.50 D / Cyl +2.25 D (Add +3.50 D)')).toEqual({ powerSph: 20.5, cylinder: 2.25, addPower: 3.5 });
    expect(parsePower('big')).toBe('invalid');
    expect(splitPowerFromName('SN60WF +21.50 D')).toEqual({ name: 'SN60WF', power: { powerSph: 21.5, cylinder: null, addPower: null } });
    expect(splitPowerFromName('Lens HA 60')).toBeNull();
    expect(matchUnit('NOS', ['pcs', 'box'])).toEqual({ unit: 'pcs', known: true });
    expect(matchUnit('1 BOX', ['pcs', 'box'])).toEqual({ unit: 'box', known: true });
    expect(matchUnit('STRIP', ['pcs', 'box'])).toEqual({ unit: 'strip', known: false });
  });

  it('guesses Marg, Busy and Tally column names', () => {
    const marg = ['S.No', 'Item Name', 'Company', 'HSN Code', 'GST%', 'Unit', 'MRP', 'Rate', 'Pur. Rate', 'Barcode', 'Pack'];
    expect(guessMapping('items', marg).mapping).toEqual({ name: 1, brand: 2, hsn: 3, gst: 4, unit: 5, mrp: 6, saleRate: 7, purchaseRate: 8, barcode: 9 });
    const busy = ['Product Name', 'Mfg', 'Tax %', 'Sale Rate', 'Purchase Rate', 'Item Code'];
    expect(guessMapping('items', busy).mapping).toMatchObject({ name: 0, brand: 1, gst: 2, saleRate: 3, purchaseRate: 4, code: 5 });
    const stock = ['Item Name', 'Batch No.', 'Exp.', 'Qty', 'Rate', 'MRP', 'Serial Nos', 'Value'];
    expect(guessMapping('stock', stock).mapping).toMatchObject({ name: 0, batch: 1, expiry: 2, qty: 3, cost: 4, mrp: 5, serials: 6, value: 7 });
    expect(guessMapping('stock', ['Particulars', 'Quantity', 'Rate', 'Value']).mapping).toEqual({ name: 0, qty: 1, cost: 2, value: 3 });
    // A remembered header wins over the guess.
    expect(guessMapping('items', ['Desc', 'Item Name'], { name: 'Desc' }).mapping.name).toBe(0);
    expect(guessHeaderRow('stock', [['KUSH ENTERPRISE'], ['Batch wise stock as on 31-03-2026'], [], stock, ['x']])).toBe(3);
  });

  it('reads CSV, HTML-table .xls and refuses old binary .xls with a clear message', async () => {
    const csv = await readSpreadsheet(Buffer.from('﻿Item Name,Qty\r\n"Gel, 2 ml",5\r\n'));
    expect(csv[0]!.rows).toEqual([['Item Name', 'Qty'], ['Gel, 2 ml', '5']]);
    const html = await readSpreadsheet(Buffer.from('<html><table><tr><th>Item Name</th><th>Qty</th></tr><tr><td>Blade &amp; Knife</td><td>3</td></tr></table></html>'));
    expect(html[0]!.rows[1]).toEqual(['Blade & Knife', '3']);
    await expect(readSpreadsheet(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]))).rejects.toThrow(/97-2003/);
  });
});

describe('item master import', () => {
  const lensName = `Hydrophobic IOL ${T}`;
  const knife = `Slit Knife ${T}`;
  const gel = `Visco Gel ${T}`;
  let ean: string;

  beforeAll(() => {
    // A valid EAN-13 for the gel (check digit computed).
    const d = `89${String(Date.now()).slice(-10)}`;
    const sum = [...d].reduce((t, c, i) => t + Number(c) * (i % 2 ? 3 : 1), 0);
    ean = d + ((10 - (sum % 10)) % 10);
  });

  const headers = ['S.No', 'Item Name', 'Category', 'Company', 'HSN Code', 'GST%', 'Unit', 'MRP', 'Rate', 'Pur. Rate', 'Barcode', 'Power', 'Track Expiry'];
  const rows = () => [
    [1, lensName, `IOL ${T}`, `LumaVue ${T}`, '90213900', '5%', 'NOS', 12000, 9000, 6000, null, '+21.00 D', null],
    [2, lensName, `IOL ${T}`, `LumaVue ${T}`, '90213900', '5%', 'NOS', 12000, 9000, 6000, null, '+21.50 D', null],
    [3, lensName, `IOL ${T}`, `LumaVue ${T}`, '90213900', '5%', 'NOS', 12500, 9000, 6200, null, '+22.00 D', null],
    [4, knife, `Instruments ${T}`, `SharpCo ${T}`, '90189099', 12, 'PCS', 450, 300, 120, null, null, 'No'],
    [5, gel, `Consumables ${T}`, null, '30049099', 12, 'pcs', 900, 700, 400, ean, null, null],
    [6, `Bad Unit ${T}`, `Consumables ${T}`, null, '30049099', 12, 'STRIP', 100, 80, 40, null, null, null],
    [7, `Bad GST ${T}`, `Consumables ${T}`, null, '30049099', 28, 'pcs', 100, 80, 40, null, null, null],
    [null, 'Total', null, null, null, null, null, null, null, null, null, null, null],
  ];

  it('previews: guesses the header row and columns, flags problems, imports in one go and is idempotent', async () => {
    const { api } = await callerFor(owner.id);
    const file = await margXlsx(headers, rows());
    const { parsed, grid } = await upload(api, 'items', file, 'marg-items.xlsx');
    expect(parsed.headerRow).toBe(1);
    expect(parsed.mapping).toMatchObject({ name: 1, category: 2, brand: 3, hsn: 4, gst: 5, unit: 6, mrp: 7, saleRate: 8, purchaseRate: 9, barcode: 10, power: 11, trackExpiry: 12 });

    const pv = await api.imports.previewItems(grid);
    expect(pv.totals).toMatchObject({ productsNew: 3, errorRows: 2, skippedRows: 1 });
    expect(pv.rows.find((r) => r.name === `Bad Unit ${T}`)!.issues.map((i) => i.message).join()).toMatch(/Unit "STRIP" is not in Settings/);
    expect(pv.rows.find((r) => r.name === `Bad GST ${T}`)!.issues.map((i) => i.message).join()).toMatch(/GST 28% is not in Settings/);
    expect(pv.newCategories).toEqual(expect.arrayContaining([`IOL ${T}`, `Instruments ${T}`, `Consumables ${T}`]));
    expect(pv.rows.filter((r) => r.variant).map((r) => r.variant)).toEqual(['+21.00 D', '+21.50 D', '+22.00 D']);

    await expect(api.imports.importItems({ ...grid, skipErrors: false })).rejects.toThrow(/2 row\(s\) have problems/);
    const r = await api.imports.importItems({ ...grid, skipErrors: true });
    expect(r).toMatchObject({ created: 3, updated: 0, variantsCreated: 3, skippedRows: 2 });

    const lens = await prisma.product.findFirstOrThrow({ where: { name: lensName }, include: { variants: { orderBy: { powerSph: 'asc' } }, category: true, brand: true } });
    expect(lens).toMatchObject({ isLens: true, lensType: 'MONOFOCAL', trackSerial: true, trackExpiry: true, unit: 'pcs', hsnCode: '90213900' });
    expect(Number(lens.gstRate)).toBe(5);
    expect(Number(lens.mrp)).toBe(12000);
    expect(lens.category.name).toBe(`IOL ${T}`);
    expect(lens.brand?.name).toBe(`LumaVue ${T}`);
    expect(lens.variants.map((v) => v.label)).toEqual(['+21.00 D', '+21.50 D', '+22.00 D']);
    // +22.00 D carries its own MRP and cost; the others use the product's.
    expect(lens.variants.map((v) => (v.mrp == null ? null : Number(v.mrp)))).toEqual([null, null, 12500]);
    expect(Number(lens.variants[2]!.purchaseCost)).toBe(6200);
    const k = await prisma.product.findFirstOrThrow({ where: { name: knife }, include: { variants: true } });
    expect(k).toMatchObject({ isLens: false, trackExpiry: false, trackSerial: false });
    expect(k.variants).toHaveLength(1);
    expect(k.variants[0]!.sku).toBe(k.code);
    const g = await prisma.product.findFirstOrThrow({ where: { name: gel }, include: { variants: true } });
    expect(g.variants[0]!.gtin).toBe(ean.padStart(14, '0'));
    expect(await prisma.product.count({ where: { name: { in: [`Bad Unit ${T}`, `Bad GST ${T}`] } } })).toBe(0);

    // Same file again: everything is found again; nothing changes, nothing is duplicated.
    const again = await api.imports.previewItems((await upload(api, 'items', file, 'marg-items.xlsx')).grid);
    expect(again.totals).toMatchObject({ productsNew: 0, productsUpdated: 0, productsSame: 3 });
    expect(again.rows.find((r) => r.name === gel)!.matchedBy).toBe('barcode');
    expect(again.rows.find((r) => r.name === knife)!.matchedBy).toBe('name');
    const r2 = await api.imports.importItems({ ...(await upload(api, 'items', file, 'marg-items.xlsx')).grid, skipErrors: true });
    expect(r2).toMatchObject({ created: 0, updated: 0, unchanged: 3, variantsCreated: 0 });
    expect(await prisma.product.count({ where: { name: { in: [lensName, knife, gel] } } })).toBe(3);
    expect(await prisma.productVariant.count({ where: { productId: lens.id } })).toBe(3);

    // The columns are remembered for next time.
    const p2 = await api.imports.parse({ kind: 'items', fileName: 'x.xlsx', fileBase64: b64(file) });
    expect(p2.remembered).toBe(true);
    expect(p2.source.name).toBe('remembered');
  });

  it('updates existing items only in the columns given, adds new powers, and logs price changes', async () => {
    const { api } = await callerFor(owner.id);
    const lens = await prisma.product.findFirstOrThrow({ where: { name: lensName } });
    const k = await prisma.product.findFirstOrThrow({ where: { name: knife } });
    // Only name + MRP + power: matched by name; MRP changes, nothing else is touched; a blank MRP clears nothing.
    const csv = `Item Name,MRP,Power\n${knife},480,\n${lensName},,+21.00 D\n${lensName},,+23.00 D\n`;
    const { grid } = await upload(api, 'items', csv, 'mrp.csv');
    expect(grid.mapping).toEqual({ name: 0, mrp: 1, power: 2 });
    const pv = await api.imports.previewItems(grid);
    expect(pv.rows.find((r) => r.name === knife)).toMatchObject({ status: 'update', matchedBy: 'name' });
    expect(pv.rows.find((r) => r.variant === '+23.00 D')!.status).toBe('create');
    const r = await api.imports.importItems({ ...grid, skipErrors: false });
    expect(r).toMatchObject({ created: 0, updated: 2, variantsCreated: 1 });
    const k2 = await prisma.product.findUniqueOrThrow({ where: { id: k.id } });
    expect(Number(k2.mrp)).toBe(480);
    expect(Number(k2.defaultRate)).toBe(300);
    expect(k2.hsnCode).toBe(k.hsnCode);
    expect(await prisma.priceChangeLog.count({ where: { productId: k.id, scope: 'MRP', source: 'excel-import' } })).toBe(1);
    expect(Number((await prisma.product.findUniqueOrThrow({ where: { id: lens.id } })).mrp)).toBe(12000);
    expect(await prisma.productVariant.count({ where: { productId: lens.id } })).toBe(4);
  });

  it('splits powers out of Marg item names (one item per power) into one lens', async () => {
    const { api } = await callerFor(catalog.id);
    const csv = `Item Name,Category,GST %,HSN,MRP\nSN60 ${T} +21.0D,IOL ${T},5,90213900,9000\nSN60 ${T} +21.5D,IOL ${T},5,90213900,9000\n`;
    const { grid } = await upload(api, 'items', csv, 'marg-lens.csv', { powerInName: true });
    const r = await api.imports.importItems({ ...grid, skipErrors: false });
    expect(r).toMatchObject({ created: 1, variantsCreated: 2 });
    const p = await prisma.product.findFirstOrThrow({ where: { name: `SN60 ${T}` }, include: { variants: { orderBy: { powerSph: 'asc' } } } });
    expect(p.variants.map((v) => v.label)).toEqual(['+21.00 D', '+21.50 D']);
    // Catalogue staff without "View prices" never set a cost.
    expect(Number(p.purchaseCost)).toBe(0);
  });

  it('keeps items and stock to their permissions', async () => {
    const s = (await callerFor(store.id)).api;
    const c = (await callerFor(catalog.id)).api;
    const grid = { headers: ['Item Name', 'Qty'], rows: [['x', '1']], firstRowNo: 2, mapping: { name: 0, qty: 1 }, options: {} };
    await expect(s.imports.previewItems(grid)).rejects.toThrow(/MANAGE_PRODUCTS/);
    await expect(s.imports.parse({ kind: 'items', fileBase64: b64('Item Name\nx\n') })).rejects.toThrow(/MANAGE_PRODUCTS/);
    await expect(c.imports.previewStock({ grid, asOn: today, createMissing: false })).rejects.toThrow(/MANAGE_STOCK/);
    await expect(s.imports.importStock({ grid, asOn: today, createMissing: true, skipErrors: true })).rejects.toThrow(/Manage products/);
  });

  it('gives blank templates (Items / Opening Stock sheets) whose columns map themselves', async () => {
    const { api } = await callerFor(owner.id);
    for (const [kind, sheet] of [['items', 'Items'], ['stock', 'Opening Stock']] as const) {
      for (const tk of [kind, 'both'] as const) {
        const t = await api.imports.template({ kind: tk });
        expect(t.fileName).toMatch(/\.xlsx$/);
        const p = await api.imports.parse({ kind, fileName: t.fileName, fileBase64: t.base64 });
        expect(p.sheet).toBe(sheet);
        expect(p.sheets.map((s) => s.name)).toEqual(tk === 'both' ? ['How to fill', 'Items', 'Opening Stock'] : ['How to fill', sheet]);
        expect(p.headerRow).toBe(0);
        const unmapped = p.rows[0]!.filter((_, i) => !Object.values(p.mapping).includes(i));
        expect(unmapped).toEqual(kind === 'stock' ? ['Value at cost (auto)'] : []);
      }
    }
  });
});

describe("the owner's two-sheet workbook (Items, then Opening Stock)", () => {
  const ITEM_HEADERS = ['Item Name *', 'Item Code / SKU', 'Category *', 'Brand / Company', 'HSN Code *', 'GST % *', 'Unit *', 'MRP', 'Sale Rate *', 'Purchase Rate', 'Barcode', 'Power (lenses)', 'Reorder Level'];
  const STOCK_HEADERS = ['Item Name *', 'Item Code / SKU', 'Power (lenses)', 'Batch No. *', 'Expiry Date * (dd-mm-yyyy, mm/yyyy or Excel date)', 'Quantity *', 'Cost Rate *', 'MRP', 'Serial Numbers (lenses) (comma-separated)', 'Location', 'Value at cost (auto)'];
  const lens = `OptiClear Hydrophobic IOL ${T}`;
  const bss = `Balanced Salt Solution (BSS), 500 ml ${T}`;
  const serials = [`OCT${T}01155`, `OCT${T}01156`, `OCT${T}00412`];
  let file: Buffer;

  beforeAll(async () => {
    await prisma.location.upsert({ where: { name: 'Main store' }, create: { name: 'Main store', isDefault: (await prisma.location.count()) === 0 }, update: {} });
    const d = `89${String(Date.now() + 7).slice(-10)}`;
    const ean = d + ((10 - ([...d].reduce((t, c, i) => t + Number(c) * (i % 2 ? 3 : 1), 0) % 10)) % 10);
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    const help = wb.addWorksheet('How to fill');
    help.addRow([]);
    help.addRow(['', 'Kush Enterprise — Stock import template']);
    help.addRow(['', 'Step 1 — Items tab', 'One row per product (for lenses: one row per power).']);
    const items = wb.addWorksheet('Items');
    items.addRow(ITEM_HEADERS);
    items.addRow([lens, `OC-IOL-${T}`, 'Intraocular Lens', 'OptiClear', '90213900', 5, 'pcs', 18000, 11875, 7400, '', '+21.00 D', 3]);
    items.addRow([lens, `OC-IOL-${T}`, 'Intraocular Lens', 'OptiClear', '90213900', 5, 'pcs', 18000, 11875, 7400, '', '+21.50 D', 3]);
    items.addRow([bss, `VG-BSS500-${T}`, 'Consumable', 'ViscoGel', '30049099', 12, 'pcs', 260, 190, 95, ean, '', 10]);
    items.addRow(['', '', '', '', '', 5, 'pcs']); // a template row the owner left with defaults: ignored
    const stock = wb.addWorksheet('Opening Stock');
    stock.addRow(STOCK_HEADERS);
    stock.addRow([lens, `OC-IOL-${T}`, '+21.00 D', `OC${T}07B`, '06-11-2028', 2, 7400, 18000, `${serials[0]}, ${serials[1]}`, 'Main store']);
    stock.addRow([lens, `OC-IOL-${T}`, '+21.50 D', `OC${T}11A`, '11/2028', 1, 7400, 18000, serials[2], 'Main store']);
    stock.addRow([bss, `VG-BSS500-${T}`, '', `VGBS${T}`, '11-09-2028', 15, 95, 260, '', 'Main store']);
    stock.addRow(['', '', '', '', '', null, null, null, '', 'Main store']); // no item name: ignored
    for (let r = 2; r <= 40; r++) stock.getCell(r, 11).value = { formula: `IF(AND(ISNUMBER(F${r}),ISNUMBER(G${r})),F${r}*G${r},"")` };
    file = Buffer.from(await wb.xlsx.writeBuffer());
  });

  it('reads the same cells with the built-in reader as with exceljs (used when exceljs cannot open a file)', async () => {
    const { readXlsxLite } = await import('../src/services/import/read');
    expect(readXlsxLite(file)).toEqual(await readSpreadsheet(file));
  });

  it('imports the Items sheet, then the Opening Stock sheet of the same file, without remapping', async () => {
    const { api } = await callerFor(owner.id);
    const it1 = await upload(api, 'items', file, 'KushEnterprise-Stock-Import-Template.xlsx');
    expect(it1.parsed.sheet).toBe('Items');
    expect(it1.parsed.headerRow).toBe(0);
    expect(it1.parsed.mapping).toEqual({ name: 0, code: 1, category: 2, brand: 3, hsn: 4, gst: 5, unit: 6, mrp: 7, saleRate: 8, purchaseRate: 9, barcode: 10, power: 11, reorder: 12 });
    const pv = await api.imports.previewItems(it1.grid);
    expect(pv.totals).toMatchObject({ rows: 3, productsNew: 2, errorRows: 0 });
    expect(await api.imports.importItems({ ...it1.grid, skipErrors: false })).toMatchObject({ created: 2, variantsCreated: 2 });

    const st = await upload(api, 'stock', file, 'KushEnterprise-Stock-Import-Template.xlsx');
    expect(st.parsed.sheet).toBe('Opening Stock');
    expect(st.parsed.mapping).toEqual({ name: 0, code: 1, power: 2, batch: 3, expiry: 4, qty: 5, cost: 6, mrp: 7, serials: 8, location: 9 });
    // Even if someone maps the formula column, it is never read.
    const grid = { ...st.grid, mapping: { ...st.grid.mapping, value: 10 } };
    const pvs = await api.imports.previewStock({ grid, asOn: addDays(today, -1), createMissing: false });
    expect(pvs.totals).toMatchObject({ rows: 3, lines: 3, units: 18, value: 2 * 7400 + 7400 + 15 * 95, errorRows: 0 });
    expect(pvs.rows.map((r) => r.expiry)).toEqual(['2028-11-06', '2028-11-30', '2028-09-11']);
    const r = await api.imports.importStock({ grid, asOn: addDays(today, -1), createMissing: false, skipErrors: false });
    expect(r).toMatchObject({ lines: 3, units: 18 });
    expect(await prisma.serialUnit.count({ where: { serialNo: { in: serials }, status: 'IN_STOCK' } })).toBe(3);
  });
});

describe("the client's stock workbook (Read me, Stock, Products)", () => {
  const STOCK_HEADERS = ['Item Name', 'Item Code / SKU', 'Power (lenses)', 'Batch No.', 'Expiry Date', 'Quantity', 'Purchase Rate (per unit)', 'Serial Numbers (lenses)'];
  const PRODUCT_HEADERS = ['Item Name', 'Item Code / SKU', 'Category', 'Brand / Company', 'HSN Code', 'GST %', 'Unit', 'MRP', 'Sale Rate', 'Purchase Rate', 'Barcode', 'Reorder Level', 'Total in stock (auto)'];
  const evpl = `Aurovue EV PL - Hydrophobic aspheric preloaded ${T}`;
  const toric = `Aurovue Toric - Hydrophobic Toric ${T}`;
  const visc = `AUROVISC - 5 ML ${T}`;
  const suture = `Suture A0101 (10 - 0 absorbable) ${T}`;
  const sn = [`AV${T}S1`, `AV${T}S2`, `AV${T}S3`, `AV${T}S4`];
  let file: Buffer;

  beforeAll(async () => {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    const readMe = wb.addWorksheet('Read me');
    readMe.addRow([]);
    readMe.addRow(['', 'Kush Enterprise - Stock']);
    readMe.addRow(['', '1. Stock tab: one row for each item and batch you have. Lenses: one row for each power and batch.']);
    const stock = wb.addWorksheet('Stock');
    stock.addRow(STOCK_HEADERS);
    stock.addRow([evpl, `HP${T}`, 21.5, `L1${T}`, new Date(Date.UTC(2028, 10, 30)), 2, 1300, `${sn[0]}, ${sn[1]}`]);
    stock.addRow([evpl, `HP${T}`, '+21.50', `L2${T}`, '30-06-2029', 1, 1300, sn[2]]);
    stock.addRow([evpl, `HP${T}`, -10, `L3${T}`, '31-12-2028', 1, 1250, '']);
    stock.addRow([toric, `TOR${T}`, 21, `T1${T}`, '11/2028', 1, 4700, sn[3]]);
    stock.addRow([visc, '', null, `AV1${T}`, '03/2028', 17, 47.32, '']);
    stock.addRow([suture, `SU${T}`, null, `SU1${T}`, '01/2029', 0, 3250.6, '']);
    stock.addRow([visc, '', null, `AV2${T}`, '05/2028', null, 47.32, '']);
    stock.getColumn(5).numFmt = 'dd-mm-yyyy';
    stock.getColumn(3).numFmt = '+0.00;-0.00;0.00';
    const products = wb.addWorksheet('Products');
    products.addRow(PRODUCT_HEADERS);
    products.addRow([evpl, `HP${T}`, 'Intraocular Lens', 'Aurolab', '90213900', 5, 'pcs', 9250, 1651, 1300, '', '']);
    products.addRow([toric, `TOR${T}`, 'Intraocular Lens', 'Aurolab', '90213900', 5, 'pcs', 20350, 6000, 4700, '', '']);
    products.addRow([visc, '', 'Surgical Pharma', 'Aurolab', '30067000', 5, 'pcs', 107, 53.57, 47.32, '', '']);
    products.addRow([suture, `SU${T}`, 'Sutures', 'Aurolab', '30061010', 5, 'box', 7308, 3920, 3250.6, '', '']);
    for (let r = 2; r <= 30; r++) products.getCell(r, 13).value = { formula: `SUMIF(Stock!A:A,A${r},Stock!F:F)` };
    file = Buffer.from(await wb.xlsx.writeBuffer());
  });

  it('imports Products as the item master (lens categories become lenses, powers come with the stock)', async () => {
    const { api } = await callerFor(owner.id);
    const { parsed, grid } = await upload(api, 'items', file, 'KushEnterprise-Stock.xlsx');
    expect(parsed.sheet).toBe('Products');
    expect(parsed.mapping).toEqual({ name: 0, code: 1, category: 2, brand: 3, hsn: 4, gst: 5, unit: 6, mrp: 7, saleRate: 8, purchaseRate: 9, barcode: 10, reorder: 11 });
    const pv = await api.imports.previewItems(grid);
    expect(pv.totals).toMatchObject({ rows: 4, productsNew: 4, errorRows: 0, variantsNew: 0 });
    expect(await api.imports.importItems({ ...grid, skipErrors: false })).toMatchObject({ created: 4 });
    const lens = await prisma.product.findUniqueOrThrow({ where: { code: `HP${T}` }, include: { variants: true } });
    expect(lens).toMatchObject({ isLens: true, lensType: 'MONOFOCAL', trackSerial: true });
    expect(lens.variants).toHaveLength(0);
    expect((await prisma.product.findUniqueOrThrow({ where: { code: `TOR${T}` } })).lensType).toBe('TORIC');
    expect(await prisma.product.findFirstOrThrow({ where: { name: visc } })).toMatchObject({ isLens: false, unit: 'pcs' });
  });

  it('picks the Stock sheet, reads number powers, uses "Purchase Rate (per unit)" as cost, and skips empty quantities', async () => {
    // Store staff cannot add lens powers: they are told who can.
    const staff = (await callerFor(store.id)).api;
    const st = await upload(staff, 'stock', file, 'KushEnterprise-Stock.xlsx');
    expect(st.parsed.sheet).toBe('Stock');
    expect(st.parsed.mapping).toEqual({ name: 0, code: 1, power: 2, batch: 3, expiry: 4, qty: 5, cost: 6, serials: 7 });
    const blocked = await staff.imports.previewStock({ grid: st.grid, asOn: addDays(today, -3), createMissing: false });
    expect(blocked.rows[0]!.issues.map((i) => i.message).join()).toMatch(/Manage products/);

    const { api } = await callerFor(owner.id);
    const { grid } = await upload(api, 'stock', file, 'KushEnterprise-Stock.xlsx');
    const pv = await api.imports.previewStock({ grid, asOn: addDays(today, -3), createMissing: false });
    const row = (n: number) => pv.rows.find((r) => r.rowNo === n)!;
    expect(row(2)).toMatchObject({ status: 'new-item', variant: '+21.50 D', expiry: '2028-11-30', qty: 2, rate: 1300 });
    expect(row(3)).toMatchObject({ status: 'new-item', variant: '+21.50 D', expiry: '2029-06-30' });
    expect(row(4)).toMatchObject({ status: 'error', variant: '-10.00 D' });
    expect(row(4).issues.map((i) => i.message).join()).toMatch(/Serial numbers are missing: this lens is tracked by serial number/);
    expect(row(5)).toMatchObject({ status: 'new-item', variant: '+21.00 D', expiry: '2028-11-30' });
    expect(row(6)).toMatchObject({ status: 'ok', expiry: '2028-03-31', qty: 17, rate: 47.32 });
    expect(row(7).status).toBe('skip');
    expect(row(8).status).toBe('skip');
    expect(pv.totals).toMatchObject({ lines: 4, units: 21, value: 2600 + 1300 + 4700 + 804.44, errorRows: 1, skippedRows: 2 });

    const r = await api.imports.importStock({ grid, asOn: addDays(today, -3), createMissing: false, skipErrors: true });
    expect(r).toMatchObject({ lines: 4, units: 21, value: 9404.44 });
    const lens = await prisma.product.findUniqueOrThrow({ where: { code: `HP${T}` } });
    const ps = await api.inventory.productStock({ productId: lens.id });
    expect(ps.variants.find((v) => v.label === '+21.50 D')!.qty).toBe(3);
    expect(await prisma.serialUnit.count({ where: { serialNo: { in: sn }, status: 'IN_STOCK' } })).toBe(4);
    const viscId = (await prisma.product.findFirstOrThrow({ where: { name: visc } })).id;
    expect((await api.inventory.productStock({ productId: viscId })).variants[0]!.batches[0]).toMatchObject({ batchNo: `AV1${T}`, qty: 17, expiryDate: '2028-03-31' });
  });
});

describe('batch-wise opening stock import', () => {
  const lensName = `Stock IOL ${T}`;
  const tool = `Stock Forceps ${T}`;
  const asOn = addDays(today, -2);
  let lensId: string;
  let toolId: string;
  const sn = (n: number) => Array.from({ length: n }, (_, i) => `S${T}${i}${tag()}`.toUpperCase());
  let serialsA: string[];
  let serialsB: string[];
  let stockCsv: string;

  beforeAll(async () => {
    const { api } = await callerFor(owner.id);
    const items = `Item Code,Item Name,Category,GST %,HSN,MRP,Sale Rate,Purchase Rate,Power,Track Expiry\n`
      + `SI${T},${lensName},IOL ${T},5,90213900,10000,8000,5000,+21.00 D,\nSI${T},${lensName},IOL ${T},5,90213900,10000,8000,5000,+21.50 D,\n`
      + `SF${T},${tool},Instruments ${T},12,90189099,800,600,250,,No\n`;
    const r = await api.imports.importItems({ ...(await upload(api, 'items', items, 'items.csv')).grid, skipErrors: false });
    expect(r.created).toBe(2);
    lensId = (await prisma.product.findUniqueOrThrow({ where: { code: `SI${T}` } })).id;
    toolId = (await prisma.product.findUniqueOrThrow({ where: { code: `SF${T}` } })).id;
    serialsA = sn(2);
    serialsB = sn(1);
    stockCsv = [
      'Item Code,Item Name,Power,Batch No,Expiry,Qty,Cost Rate,MRP,Serial Nos',
      `SI${T},${lensName},+21.00 D,LB1${T},08/2028,2,5200,10000,"${serialsA.join(', ')}"`,
      `SI${T},${lensName},+21.50 D,LB2${T},12/28,1,,10000,${serialsB[0]}`,
      `,${tool},,FB1${T},,10,240,800,`,
      `,${tool},,FB2${T},31-07-2029,4,260,800,`,
      `SI${T},${lensName},+21.50 D,LB3${T},12/2028,2,5000,10000,ONLYONE${T}`,
      `SI${T},${lensName},+21.00 D,LB4${T},01/2020,1,5000,10000,OLD${T}`,
      `,${tool},,FB3${T},,0,240,800,`,
      `,Unknown Thing ${T},,X1,08/2028,3,100,200,`,
    ].join('\n');
  });

  it('previews with totals and problems, imports one opening GRN through the normal receipt path, and the valuation agrees', async () => {
    const { api } = await callerFor(owner.id);
    const { grid } = await upload(api, 'stock', stockCsv, 'marg-stock.csv');
    expect(grid.mapping).toMatchObject({ code: 0, name: 1, power: 2, batch: 3, expiry: 4, qty: 5, cost: 6, mrp: 7, serials: 8 });
    const pv = await api.imports.previewStock({ grid, asOn, createMissing: false });
    const byRow = new Map(pv.rows.map((r) => [r.rowNo, r]));
    expect(byRow.get(2)).toMatchObject({ status: 'ok', expiry: '2028-08-31', qty: 2, rate: 5200, value: 10400, matchedBy: 'code' });
    expect(byRow.get(3)).toMatchObject({ status: 'ok', expiry: '2028-12-31', rate: 5000 }); // no cost: the item's purchase rate
    expect(byRow.get(4)).toMatchObject({ status: 'ok', expiry: null, matchedBy: 'name' }); // forceps do not track expiry
    expect(byRow.get(5)).toMatchObject({ status: 'ok', expiry: '2029-07-31' });
    expect(byRow.get(6)!.issues.map((i) => i.message).join()).toMatch(/2 unit\(s\) but 1 serial/);
    expect(byRow.get(7)!.issues.map((i) => i.message).join()).toMatch(/Expired on/);
    expect(byRow.get(8)!.status).toBe('skip');
    expect(byRow.get(9)!.issues.map((i) => i.message).join()).toMatch(/No item matches/);
    expect(pv.unmatched).toEqual([{ rowNo: 9, name: `Unknown Thing ${T}`, code: null }]);
    expect(pv.totals).toMatchObject({ lines: 4, units: 17, value: 10400 + 5000 + 2400 + 1040, errorRows: 3, skippedRows: 1 });
    expect(pv.replaces).toBeNull();

    await expect(api.imports.importStock({ grid, asOn, createMissing: false, skipErrors: false })).rejects.toThrow(/3 row\(s\) have problems/);
    const r = await api.imports.importStock({ grid, asOn, createMissing: false, skipErrors: true });
    expect(r).toMatchObject({ lines: 4, units: 17, value: 18840, replaced: [], skippedRows: 4 });
    expect(r.grns).toHaveLength(1);
    const grn = await prisma.grn.findUniqueOrThrow({ where: { id: r.grns[0]!.id }, include: { lines: true } });
    expect(grn).toMatchObject({ isOpening: true, supplierId: null });
    expect(grn.date.toISOString().slice(0, 10)).toBe(asOn);
    expect(grn.lines).toHaveLength(4);

    // Stock, batches, serials exactly as a hand-entered receipt would leave them.
    const ps = await api.inventory.productStock({ productId: lensId });
    const v21 = ps.variants.find((v) => v.label === '+21.00 D')!;
    expect(v21.qty).toBe(2);
    expect(v21.batches[0]).toMatchObject({ batchNo: `LB1${T}`, expiryDate: '2028-08-31', unitCost: 5200 });
    expect(v21.batches[0]!.serials.sort()).toEqual([...serialsA].sort());
    expect(await prisma.serialUnit.count({ where: { serialNo: { in: [...serialsA, ...serialsB] }, status: 'IN_STOCK' } })).toBe(3);
    expect((await api.inventory.productStock({ productId: toolId })).variants[0]!.qty).toBe(14);
    const moves = await prisma.stockMovement.findMany({ where: { refType: 'Grn', refId: grn.id } });
    expect(moves.every((m) => m.type === 'OPENING')).toBe(true);

    // The stock valuation report shows the same value for these items as the preview did.
    const val = await api.inventory.valuation();
    const mine = val.products.filter((p) => [lensId, toolId].includes(p.productId)).reduce((t, p) => t + p.value, 0);
    expect(Math.round(mine * 100) / 100).toBe(pv.totals.value);
  });

  it('re-import for the same date replaces only what that import created, and refuses once stock from it was used', async () => {
    const { api } = await callerFor(owner.id);
    const { grid } = await upload(api, 'stock', stockCsv, 'marg-stock.csv');
    const first = await prisma.grn.findMany({ where: { isOpening: true, date: new Date(`${asOn}T00:00:00Z`), lines: { some: { variant: { productId: lensId } } } } });
    expect(first).toHaveLength(1);

    // A hand-entered opening stock on the same date is not touched by the replacement.
    const toolVariant = (await prisma.productVariant.findFirstOrThrow({ where: { productId: toolId } })).id;
    const manual = await api.inventory.createOpening({ date: asOn, lines: [{ variantId: toolVariant, batchNo: `MAN${T}`, serialNos: [], qty: 3 }] });

    const pv = await api.imports.previewStock({ grid, asOn, createMissing: false });
    expect(pv.replaces).toMatchObject({ grns: [{ number: first[0]!.number, units: 17 }], blockers: [] });
    expect(pv.rows.find((r) => r.rowNo === 2)!.status).toBe('ok'); // its serials belong to the import being replaced
    const r = await api.imports.importStock({ grid, asOn, createMissing: false, skipErrors: true });
    expect(r.replaced).toEqual([first[0]!.number]);
    expect(await prisma.grn.count({ where: { id: first[0]!.id } })).toBe(0);
    expect(await prisma.grn.count({ where: { id: manual.id } })).toBe(1);
    // Not doubled: the same stock as after the first import, plus the 3 entered by hand.
    expect((await api.inventory.productStock({ productId: lensId })).variants.reduce((t, v) => t + v.qty, 0)).toBe(3);
    expect((await api.inventory.productStock({ productId: toolId })).variants[0]!.qty).toBe(14 + 3);
    expect(await prisma.serialUnit.count({ where: { serialNo: { in: serialsA } } })).toBe(2);

    // A different date is a separate import.
    const other = await api.imports.previewStock({ grid, asOn: addDays(asOn, -1), createMissing: false });
    expect(other.replaces).toBeNull();

    // Use one unit (written off as damaged): now a replacement is refused, saying which stock was used.
    const batch = await prisma.batch.findFirstOrThrow({ where: { batchNo: `FB1${T}` } });
    await api.inventory.adjust({ variantId: toolVariant, batchId: batch.id, qty: -1, reason: 'DAMAGED' });
    const blocked = await api.imports.previewStock({ grid, asOn, createMissing: false });
    expect(blocked.canImport).toBe(false);
    expect(blocked.replaces!.blockers.join()).toMatch(new RegExp(`${tool}, batch FB1${T}: 1 adjusted out \\(damaged\\)`));
    await expect(api.imports.importStock({ grid, asOn, createMissing: false, skipErrors: true })).rejects.toThrow(/cannot be replaced/);
    expect((await api.inventory.productStock({ productId: toolId })).variants[0]!.qty).toBe(16);
  });

  it('creates missing items from the item columns when asked (serial and expiry tracking from the data)', async () => {
    const { api } = await callerFor(owner.id);
    const name = `New Lens ${T}`;
    const snA = sn(2);
    const csv = `Item Name,Category,GST %,HSN Code,MRP,Sale Rate,Power,Batch No,Expiry,Qty,Cost Rate,Serial Nos\n`
      + `${name},IOL ${T},5,90213900,7000,6000,+20.00 D,NB1${T},06/2029,2,3000,"${snA.join(',')}"\n`
      + `${name},IOL ${T},5,90213900,7000,6000,+20.50 D,NB2${T},06/2029,0,3000,\n`
      + `Cotton ${T},Consumables ${T},12,30051090,50,40,,,,30,20,\n`;
    const { grid } = await upload(api, 'stock', csv, 'new-items.csv');
    const day = addDays(today, -5);
    const pv = await api.imports.previewStock({ grid, asOn: day, createMissing: false });
    expect(pv.unmatched.map((u) => u.name)).toEqual([name, `Cotton ${T}`]);
    expect(pv.canCreateItems).toBe(true);
    const pv2 = await api.imports.previewStock({ grid, asOn: day, createMissing: true });
    expect(pv2.totals).toMatchObject({ errorRows: 0, newItems: 2, lines: 2, units: 32, value: 6000 + 600 });
    expect(pv2.rows[0]!.status).toBe('new-item');
    const r = await api.imports.importStock({ grid, asOn: day, createMissing: true, skipErrors: false });
    expect(r).toMatchObject({ itemsCreated: 2, units: 32 });
    const lens = await prisma.product.findFirstOrThrow({ where: { name }, include: { variants: true } });
    expect(lens).toMatchObject({ isLens: true, trackSerial: true, trackExpiry: true });
    expect(Number(lens.purchaseCost)).toBe(3000);
    const cotton = await prisma.product.findFirstOrThrow({ where: { name: `Cotton ${T}` } });
    expect(cotton).toMatchObject({ trackSerial: false, trackExpiry: false, trackBatch: false });
    expect((await api.inventory.productStock({ productId: cotton.id })).variants[0]!.batches[0]).toMatchObject({ batchNo: 'NA', qty: 30 });
  });

  it('reads TallyPrime stock summaries with batches listed under their item', async () => {
    const { api } = await callerFor(store.id);
    const file = await buildReportWorkbook('Stock Summary', [{
      name: 'Stock Summary', title: 'Kush Enterprise — Stock Summary',
      columns: [{ header: 'Particulars', key: 'a' }, { header: 'Quantity', key: 'b' }, { header: 'Rate', key: 'c' }, { header: 'Value', key: 'd' }],
      rows: [
        { a: 'Instruments', b: '20 Nos', c: '', d: '' },
        { a: tool, b: '10 Nos', c: '250.00/Nos', d: '2,500.00' },
        { a: `TB1${T}`, b: '6 Nos', c: '250.00/Nos', d: '1,500.00' },
        { a: `TB2${T}`, b: '4 Nos', c: '250.00/Nos', d: '1,000.00' },
        { a: 'Grand Total', b: '', c: '', d: '2,500.00' },
      ],
    }]);
    const { grid } = await upload(api, 'stock', file, 'tally-stock.xlsx', { batchUnderItem: true });
    expect(grid.mapping).toEqual({ name: 0, qty: 1, cost: 2, value: 3 });
    const pv = await api.imports.previewStock({ grid, asOn: addDays(today, -9), createMissing: false });
    const ok = pv.rows.filter((r) => r.status === 'ok');
    expect(ok.map((r) => [r.batchNo, r.qty])).toEqual([[`TB1${T}`, 6], [`TB2${T}`, 4]]);
    expect(pv.rows.find((r) => r.item === tool && r.batchNo == null)?.status).toBe('skip');
    // Store staff without "View prices" see no values, and costs from the file are not used.
    expect(pv.totals.value).toBeNull();
    expect(pv.costHidden).toBe(true);
  });
});

describe('toric lenses', () => {
  it('reads a separate Cylinder column and puts the stock on the sphere × cylinder power', async () => {
    const { api } = await callerFor(owner.id);
    const name = `Toric IOL ${T}`;
    const items = `Item Code,Item Name,Category,GST %,HSN,MRP,Sale Rate,Purchase Rate,Power,Lens Type\n`
      + `TR${T},${name},IOL ${T},5,90213900,20000,15000,9000,+21.00 D / Cyl +1.50 D,Toric\n`
      + `TR${T},${name},IOL ${T},5,90213900,20000,15000,9000,+21.00 D / Cyl +2.25 D,Toric\n`;
    await api.imports.importItems({ ...(await upload(api, 'items', items, 'toric-items.csv')).grid, skipErrors: false });
    const sn = `TS${T}${tag()}`.toUpperCase();
    const stock = `Item Name,Power (lenses),Cylinder (toric),Batch No.,Expiry Date,Quantity,Serial Numbers (lenses)\n${name},21,1.5,TB${T},12/2028,1,${sn}\n`;
    const up = await upload(api, 'stock', stock, 'toric-stock.csv');
    expect(up.parsed.mapping).toMatchObject({ power: 1, cylinder: 2 });
    const pv = await api.imports.previewStock({ grid: up.grid, asOn: addDays(today, -1), createMissing: false });
    expect(pv.rows[0]).toMatchObject({ status: 'ok', variant: '+21.00 D / Cyl +1.50 D' });
    await api.imports.importStock({ grid: up.grid, asOn: addDays(today, -1), createMissing: false, skipErrors: false });
    const id = (await prisma.product.findUniqueOrThrow({ where: { code: `TR${T}` } })).id;
    const grid = await api.inventory.productStock({ productId: id });
    expect(grid.variants.map((v) => [v.cylinder, v.qty])).toEqual([[1.5, 1], [2.25, 0]]);
  });
});
