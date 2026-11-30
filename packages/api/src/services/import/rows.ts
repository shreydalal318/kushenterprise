import { LENS_TYPES, type LensType } from '@kush/core';
import type { FieldKey, Mapping } from './fields';
import {
  clean, cleanCode, cleanHsn, isTotalRow, matchUnit, parseDate, parseGst, parseNumber, parsePower, parseYesNo, round2, splitPowerFromName, splitSerials,
  type Power,
} from './values';

export interface Issue { level: 'error' | 'warning'; message: string; field?: FieldKey }

export interface ImportOptions {
  /** Item names end with the lens power ("SN60WF +21.50 D"), as when every power is its own item. */
  powerInName?: boolean;
  /** The item name is only on the first row of each item; the rows below belong to it. */
  fillDown?: boolean;
  /** TallyPrime: batch rows are listed under their item, in the same column as the item name. */
  batchUnderItem?: boolean;
}

/** The sheet as the browser sends it back: header texts, data rows, and the chosen columns. */
export interface GridInput {
  headers: string[];
  rows: string[][];
  /** Spreadsheet row number of rows[0], so problems point at the row the user sees in Excel. */
  firstRowNo: number;
  mapping: Mapping;
  fileName?: string | null;
  options: ImportOptions;
}

/** Item fields read from one row (item master rows, and the item part of stock rows). */
export interface ItemRow {
  rowNo: number;
  name: string;
  code: string | null;
  codeRaw: string | null;
  model: string | null;
  category: string | null;
  brand: string | null;
  hsn: string | null;
  gst: number | null;
  unit: { unit: string; known: boolean } | null;
  mrp: number | null;
  saleRate: number | null;
  purchaseRate: number | null;
  barcode: string | null;
  reorder: number | null;
  power: Power | null;
  lensType: LensType | null;
  trackSerial: boolean | null;
  trackExpiry: boolean | null;
  trackBatch: boolean | null;
  issues: Issue[];
}

export const cellOf = (cells: string[], mapping: Mapping, key: FieldKey) => {
  const i = mapping[key];
  return i == null ? '' : clean(cells[i] ?? '');
};

const LENS_WORDS: Record<string, LensType> = { mono: 'MONOFOCAL', toric: 'TORIC', multi: 'MULTIFOCAL', tri: 'MULTIFOCAL', bifocal: 'MULTIFOCAL', edof: 'EDOF', extended: 'EDOF' };
function parseLensType(t: string): LensType | null | 'invalid' {
  if (!t) return null;
  const u = t.toUpperCase();
  if ((LENS_TYPES as readonly string[]).includes(u)) return u as LensType;
  const k = Object.keys(LENS_WORDS).find((w) => t.toLowerCase().startsWith(w));
  return k ? LENS_WORDS[k]! : 'invalid';
}

/** True when every mapped cell of the row is blank. */
export const isBlankRow = (cells: string[], mapping: Mapping) => Object.values(mapping).every((i) => i == null || !clean(cells[i] ?? ''));

export function readItemRow(cells: string[], rowNo: number, mapping: Mapping, ctx: { gstRates: number[]; units: string[]; options: ImportOptions }): ItemRow {
  const issues: Issue[] = [];
  const get = (k: FieldKey) => cellOf(cells, mapping, k);
  const money = (k: FieldKey, label: string): number | null => {
    const v = parseNumber(get(k));
    if (v === 'invalid') { issues.push({ level: 'error', field: k, message: `${label} "${get(k)}" is not a number` }); return null; }
    if (v != null && v < 0) { issues.push({ level: 'error', field: k, message: `${label} cannot be negative` }); return null; }
    return v == null ? null : round2(v);
  };
  const yesNo = (k: FieldKey, label: string) => {
    const v = parseYesNo(get(k));
    if (v === 'invalid') { issues.push({ level: 'error', field: k, message: `${label}: write Yes or No (got "${get(k)}")` }); return null; }
    return v;
  };

  let name = get('name');
  let power: Power | null = null;
  const rawPower = get('power');
  if (rawPower) {
    const p = parsePower(rawPower);
    if (p === 'invalid') issues.push({ level: 'error', field: 'power', message: `Cannot read the power "${rawPower}" (write it like +21.00 D)` });
    else power = p;
  } else if (ctx.options.powerInName && name) {
    const s = splitPowerFromName(name);
    if (s) { name = s.name; power = s.power; }
  }
  const rawCyl = get('cylinder');
  if (rawCyl) {
    const c = Number(rawCyl.replace(/^(cyl(inder)?|c)\s*:?\s*/i, '').replace(/\s*(d|dpt)$/i, ''));
    if (!Number.isFinite(c) || Math.abs(c) > 12) issues.push({ level: 'error', field: 'cylinder', message: `Cannot read the cylinder "${rawCyl}" (write it like 1.50)` });
    else if (c !== 0) power = { powerSph: power?.powerSph ?? null, addPower: power?.addPower ?? null, cylinder: Math.round(Math.abs(c) * 100) / 100 };
  }
  if (name.length > 160) issues.push({ level: 'error', field: 'name', message: 'Item name is longer than 160 characters' });

  const codeRaw = get('code') || null;
  const code = cleanCode(codeRaw);
  if (codeRaw && code && code.length > 30) issues.push({ level: 'error', field: 'code', message: `Code "${codeRaw}" is longer than 30 characters` });
  if (codeRaw && code && code.length < 2) issues.push({ level: 'error', field: 'code', message: `Code "${codeRaw}" is too short (at least 2 characters)` });

  const hsn = cleanHsn(get('hsn')) || null;
  if (hsn && !/^(\d{4}|\d{6}|\d{8})$/.test(hsn)) issues.push({ level: 'error', field: 'hsn', message: `HSN "${get('hsn')}" must be 4, 6 or 8 digits` });

  let gst: number | null = null;
  const g = parseGst(get('gst'), ctx.gstRates);
  if (g === 'invalid') issues.push({ level: 'error', field: 'gst', message: `GST "${get('gst')}" is not a number` });
  else if (g != null && !ctx.gstRates.includes(g)) issues.push({ level: 'error', field: 'gst', message: `GST ${g}% is not in Settings → GST rates (${ctx.gstRates.join(', ')})` });
  else gst = g;

  const unit = matchUnit(get('unit'), ctx.units);
  if (unit && !unit.known) issues.push({ level: 'error', field: 'unit', message: `Unit "${get('unit')}" is not in Settings → Units (${ctx.units.join(', ')}); add it there or change the file` });

  let reorder: number | null = null;
  const r = parseNumber(get('reorder'));
  if (r === 'invalid' || (r != null && (r < 0 || !Number.isInteger(r)))) issues.push({ level: 'error', field: 'reorder', message: `Reorder level "${get('reorder')}" must be a whole number` });
  else reorder = r;

  const lt = parseLensType(get('lensType'));
  if (lt === 'invalid') issues.push({ level: 'error', field: 'lensType', message: `Lens type "${get('lensType')}" should be Monofocal, Toric, Multifocal or EDOF` });

  const brand = get('brand') || null;
  const category = get('category') || null;
  if (category && category.length > 80) issues.push({ level: 'error', field: 'category', message: 'Category name is longer than 80 characters' });

  return {
    rowNo, name, code, codeRaw, model: get('model') || null, category, brand: brand && brand.length > 80 ? brand.slice(0, 80) : brand,
    hsn, gst, unit: unit?.known ? unit : unit ? { unit: unit.unit, known: false } : null,
    mrp: money('mrp', 'MRP'), saleRate: money('saleRate', 'Sale rate'), purchaseRate: money('purchaseRate', 'Purchase rate'),
    barcode: get('barcode') || null, reorder, power, lensType: lt === 'invalid' ? null : lt,
    trackSerial: yesNo('trackSerial', 'Track serial'), trackExpiry: yesNo('trackExpiry', 'Track expiry'), trackBatch: yesNo('trackBatch', 'Track batch'),
    issues,
  };
}

/** Stock fields of one row of a batch-wise stock sheet. */
export interface StockRow {
  rowNo: number;
  item: ItemRow;
  /** The text in the item column, kept for TallyPrime's batch-under-item layout. */
  itemText: string;
  batchNo: string | null;
  expiry: string | null;
  mfgDate: string | null;
  qty: number | null;
  cost: number | null;
  value: number | null;
  serials: string[];
  location: string | null;
  issues: Issue[];
  skip?: string;
}

export function readStockRow(cells: string[], rowNo: number, mapping: Mapping, ctx: { gstRates: number[]; units: string[]; options: ImportOptions }): StockRow {
  const item = readItemRow(cells, rowNo, mapping, ctx);
  const issues: Issue[] = [];
  const get = (k: FieldKey) => cellOf(cells, mapping, k);
  const date = (k: FieldKey, label: string) => {
    const v = parseDate(get(k));
    if (v === 'invalid') { issues.push({ level: 'error', field: k, message: `${label} "${get(k)}" is not a date we can read (use 08/27, 08/2027 or 31-08-2027)` }); return null; }
    return v;
  };
  const number = (k: FieldKey, label: string) => {
    const v = parseNumber(get(k));
    if (v === 'invalid') { issues.push({ level: 'error', field: k, message: `${label} "${get(k)}" is not a number` }); return null; }
    return v;
  };
  const qty = number('qty', 'Quantity');
  const cost = number('cost', 'Cost rate');
  const value = number('value', 'Stock value');
  if (cost != null && cost < 0) issues.push({ level: 'error', field: 'cost', message: 'Cost rate cannot be negative' });
  const batch = get('batch').toUpperCase();
  if (batch.length > 40) issues.push({ level: 'error', field: 'batch', message: 'Batch number is longer than 40 characters' });
  return {
    rowNo, item, itemText: get('name'), batchNo: batch || null, expiry: date('expiry', 'Expiry'), mfgDate: date('mfgDate', 'Mfg date'),
    qty, cost: cost != null && cost >= 0 ? round2(cost) : null, value, serials: splitSerials(get('serials')), location: get('location') || null, issues,
  };
}

/** A "Total" / "Grand Total" line at the end of a report (it has no code or batch of its own). */
export const isTotalLine = (r: { name: string; code: string | null; barcode: string | null }, batchNo?: string | null) =>
  isTotalRow(r.name) && !r.code && !r.barcode && !batchNo;
