/**
 * The columns each import understands, the header names other software uses for them, and the
 * automatic guess (always shown to the user for confirmation before anything is read).
 */

export type ImportKind = 'items' | 'stock';

export type FieldKey =
  | 'name' | 'code' | 'model' | 'category' | 'brand' | 'hsn' | 'gst' | 'unit' | 'mrp' | 'saleRate' | 'purchaseRate'
  | 'barcode' | 'reorder' | 'power' | 'cylinder' | 'lensType' | 'trackSerial' | 'trackExpiry' | 'trackBatch'
  | 'batch' | 'expiry' | 'mfgDate' | 'qty' | 'cost' | 'value' | 'serials' | 'location';

export interface FieldDef {
  key: FieldKey;
  label: string;
  hint?: string;
  required?: boolean;
  /** Only used when creating items that are not in the system yet (stock import). */
  forNewItems?: boolean;
  /** Header names, best first. Compared ignoring case, spaces and punctuation. */
  aliases: string[];
}

const NAME: FieldDef = { key: 'name', label: 'Item name', required: true, hint: 'Product / item name. Lens rows of one model share the same name.', aliases: ['item name', 'product name', 'item', 'product', 'name of item', 'item description', 'particulars', 'stock item', 'name', 'description', 'product description'] };
const CODE: FieldDef = { key: 'code', label: 'Code / SKU', hint: 'Item code. Used first to find items that already exist.', aliases: ['item code', 'item code / sku', 'code / sku', 'product code', 'code', 'sku', 'part no', 'part number', 'cat no', 'catalogue no', 'catalog no', 'ref no', 'alias', 'item id'] };
const BARCODE: FieldDef = { key: 'barcode', label: 'Barcode', hint: 'Manufacturer EAN / GTIN or any barcode printed on the pack.', aliases: ['barcode', 'bar code', 'ean', 'ean code', 'gtin', 'upc', 'barcode no'] };
const POWER: FieldDef = { key: 'power', label: 'Power / variant', hint: 'Lens power, e.g. +21.00 D. Rows with a power become variants of one product.', aliases: ['power', 'lens power', 'iol power', 'variant', 'diopter', 'dioptre', 'sph', 'spherical power', 'size'] };
const CYL: FieldDef = { key: 'cylinder', label: 'Cylinder (toric)', hint: 'Toric lenses only, e.g. 1.50. Added to the power of the same row.', aliases: ['cylinder (toric)', 'cylinder (toric only)', 'cylinder', 'cyl', 'toric cylinder', 'cyl power', 'cylinder power'] };
const MODEL: FieldDef = { key: 'model', label: 'Model', aliases: ['model', 'model no', 'model number'] };
const CATEGORY: FieldDef = { key: 'category', label: 'Category', hint: 'Created if it does not exist.', aliases: ['category', 'item category', 'product category', 'group', 'stock group', 'item group', 'product group', 'under', 'department'] };
const BRAND: FieldDef = { key: 'brand', label: 'Brand / company', hint: 'Brand, company or manufacturer. Created if it does not exist.', aliases: ['brand', 'brand / company', 'company / brand', 'company', 'manufacturer', 'mfg', 'mfr', 'make', 'company name', 'mfg company', 'mfg name', 'marketed by', 'brand name'] };
const HSN: FieldDef = { key: 'hsn', label: 'HSN code', aliases: ['hsn code', 'hsn', 'hsn/sac', 'hsn sac', 'hsn no', 'hsn/sac code', 'hsn code no'] };
const GST: FieldDef = { key: 'gst', label: 'GST %', hint: 'Must be one of the rates in Settings → GST rates.', aliases: ['gst%', 'gst %', 'gst', 'gst rate', 'tax %', 'tax%', 'tax rate', 'igst%', 'igst', 'igst rate', 'tax', 'rate of tax'] };
const UNIT: FieldDef = { key: 'unit', label: 'Unit / pack', hint: 'Matched to Settings → Units (NOS → pcs).', aliases: ['unit', 'uom', 'units', 'unit of measure', 'primary unit', 'base unit', 'pack', 'packing', 'pack size'] };
const MRP: FieldDef = { key: 'mrp', label: 'MRP', aliases: ['mrp', 'm.r.p.', 'max retail price', 'mrp rate', 'mrp/unit'] };
const SALE: FieldDef = { key: 'saleRate', label: 'Sale rate', aliases: ['sale rate', 'rate', 'selling rate', 'sales rate', 's.rate', 'srate', 'selling price', 'sale price', 'price', 'trade rate', 'ptr', 'rate a'] };
const PURCHASE: FieldDef = { key: 'purchaseRate', label: 'Purchase rate', hint: 'Only saved for users who may see costs.', aliases: ['pur. rate', 'purchase rate', 'pur rate', 'p.rate', 'prate', 'purchase price', 'cost', 'cost rate', 'cost price', 'landing cost', 'pur. price', 'std cost', 'standard cost'] };
const REORDER: FieldDef = { key: 'reorder', label: 'Reorder level', aliases: ['reorder level', 're-order level', 're order level', 'reorder', 'rol', 'min qty', 'minimum qty', 'min stock', 'minimum stock', 'minimum level', 'reorder qty'] };
const LENS_TYPE: FieldDef = { key: 'lensType', label: 'Lens type', hint: 'Monofocal, Toric, Multifocal or EDOF.', aliases: ['lens type', 'iol type', 'lens category'] };
const T_SERIAL: FieldDef = { key: 'trackSerial', label: 'Track serial no. (Y/N)', aliases: ['track serial', 'serial tracked', 'serialised', 'serialized', 'serial no required', 'track serial no'] };
const T_EXPIRY: FieldDef = { key: 'trackExpiry', label: 'Track expiry (Y/N)', aliases: ['track expiry', 'expiry tracked', 'has expiry', 'maintain expiry'] };
const T_BATCH: FieldDef = { key: 'trackBatch', label: 'Track batch (Y/N)', aliases: ['track batch', 'batch tracked', 'maintain batch', 'batch wise', 'batchwise'] };

const newItem = (f: FieldDef): FieldDef => ({ ...f, forNewItems: true });

export const ITEM_FIELDS: FieldDef[] = [NAME, CODE, CATEGORY, BRAND, HSN, GST, UNIT, MRP, SALE, PURCHASE, BARCODE, REORDER, POWER, CYL, MODEL, LENS_TYPE, T_SERIAL, T_EXPIRY, T_BATCH];

export const STOCK_FIELDS: FieldDef[] = [
  { ...NAME, hint: 'Matched to your items by code, then barcode, then exact name.' },
  { ...CODE, hint: 'Item code. Used first to find the item.' },
  { ...BARCODE, hint: 'Used to find the item when there is no code.' },
  { ...POWER, hint: 'Lens power, e.g. +21.00 D (needed for lenses).' },
  CYL,
  { key: 'batch', label: 'Batch no.', aliases: ['batch no', 'batch no.', 'batch', 'batch number', 'lot', 'lot no', 'lot number', 'batch/lot', 'batch/lot no', 'batch name'] },
  { key: 'expiry', label: 'Expiry', hint: '08/27, 08/2027, 31-08-2027 or an Excel date. A month alone means its last day.', aliases: ['expiry', 'expiry date', 'exp', 'exp date', 'exp. date', 'exp dt', 'expiry dt', 'exp.dt', 'expiry (mm/yy)', 'use before', 'best before', 'expiry month'] },
  { key: 'mfgDate', label: 'Mfg date', aliases: ['mfg date', 'mfg. date', 'mfg dt', 'mfd', 'manufacturing date', 'date of mfg', 'mfg month'] },
  { key: 'qty', label: 'Quantity', required: true, aliases: ['qty', 'quantity', 'closing qty', 'closing stock', 'closing quantity', 'cl. stock', 'cl stock', 'cl. qty', 'stock', 'stock qty', 'current stock', 'balance', 'bal qty', 'balance qty', 'closing', 'closing balance', 'qty.', 'on hand'] },
  { key: 'cost', label: 'Cost rate', hint: 'Per unit, for stock valuation. Only saved for users who may see costs.', aliases: ['cost rate', 'cost', 'rate', 'pur. rate', 'purchase rate', 'pur rate', 'p.rate', 'landing cost', 'closing rate', 'unit cost', 'cost price', 'valuation rate'] },
  { key: 'value', label: 'Stock value', hint: 'Used to work out the cost rate (value ÷ quantity) when there is no cost column.', aliases: ['value', 'closing value', 'stock value', 'amount', 'cl. value', 'total value', 'value at cost'] },
  { ...MRP, hint: 'Used for new items; MRP is kept per item, not per batch.' },
  { key: 'serials', label: 'Serial numbers', hint: 'For serial-tracked lenses: one per unit, separated by commas.', aliases: ['serial numbers', 'serial nos', 'serial no', 'serial no.', 'serial number', 'serials', 'serial', 'lens serial no', 'lens serial', 'sr. nos', 'udi'] },
  { key: 'location', label: 'Location', hint: 'Optional. Must match a location under Stock.', aliases: ['location', 'godown', 'store', 'rack', 'warehouse', 'bin'] },
  // In a stock report a bare "Rate" is the cost rate, so the sale rate only takes explicit names.
  newItem(CATEGORY), newItem(BRAND), newItem(HSN), newItem(GST), newItem(UNIT), newItem({ ...SALE, aliases: SALE.aliases.filter((a) => !['rate', 'price', 'rate a'].includes(a)) }),
  newItem(MODEL), newItem(LENS_TYPE), newItem(REORDER),
];

export const fieldsFor = (kind: ImportKind) => (kind === 'items' ? ITEM_FIELDS : STOCK_FIELDS);

/** Lower case, single spaces, no trailing ":" or ".". */
/**
 * Lower case, single spaces, no "*" (required marks), no "(hints)" and no trailing ":" or ".":
 * "Expiry Date * (dd-mm-yyyy)" → "expiry date", "Batch No. *" → "batch no".
 */
export const normHeader = (h: string) =>
  h.replace(/\xa0/g, ' ').replace(/\([^)]*\)/g, ' ').replace(/\*/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().replace(/[:.\s]+$/, '');

/** Columns Excel works out itself ("Value at cost (auto)") are never imported. */
export const isAutoColumn = (h: string | undefined) => !!h && /\(\s*auto\s*\)/i.test(h);
const squash = (h: string) => normHeader(h).replace(/[^a-z0-9]/g, '');
const words = (h: string) => normHeader(h).split(/[^a-z0-9%]+/).filter(Boolean);

function score(header: string, f: FieldDef): number {
  const n = normHeader(header);
  if (!n) return 0;
  const sq = squash(header);
  let best = 0;
  f.aliases.forEach((a, i) => {
    const an = normHeader(a);
    if (n === an) best = Math.max(best, 1000 - i);
    else if (sq && sq === squash(a)) best = Math.max(best, 900 - i);
    else {
      // "Closing Stock Qty" contains "qty"; only whole words, and only aliases of 3+ letters.
      const aw = words(a);
      const hw = words(header);
      if (aw.join('').length >= 3 && aw.every((w) => hw.includes(w))) best = Math.max(best, 400 - i - (hw.length - aw.length) * 10);
    }
  });
  return best;
}

export type Mapping = Partial<Record<FieldKey, number | null>>;
export type MappingSource = Partial<Record<FieldKey, 'remembered' | 'guessed'>>;

/**
 * Guess which column holds which field. A remembered mapping (header text per field from the last
 * import of this kind) wins where the same header is present; the rest is guessed by name.
 */
export function guessMapping(kind: ImportKind, headers: string[], remembered?: Partial<Record<FieldKey, string>> | null): { mapping: Mapping; source: MappingSource } {
  const fields = fieldsFor(kind);
  const mapping: Mapping = {};
  const source: MappingSource = {};
  const used = new Set<number>();
  for (const f of fields) {
    const h = remembered?.[f.key];
    if (!h) continue;
    const i = headers.findIndex((x, j) => !used.has(j) && !isAutoColumn(x) && normHeader(x) === normHeader(h));
    if (i >= 0) { mapping[f.key] = i; source[f.key] = 'remembered'; used.add(i); }
  }
  const pairs: { f: FieldDef; col: number; s: number }[] = [];
  for (const f of fields) {
    if (mapping[f.key] != null) continue;
    headers.forEach((h, col) => { const s = isAutoColumn(h) ? 0 : score(h, f); if (s > 0) pairs.push({ f, col, s }); });
  }
  pairs.sort((a, b) => b.s - a.s);
  for (const p of pairs) {
    if (mapping[p.f.key] != null || used.has(p.col)) continue;
    mapping[p.f.key] = p.col;
    source[p.f.key] = 'guessed';
    used.add(p.col);
  }
  return { mapping, source };
}

/** The header row is the row (among the first 30) whose cells look most like known column names. */
export function guessHeaderRow(kind: ImportKind, rows: string[][]): number {
  const fields = fieldsFor(kind);
  let best = -1;
  let bestScore = 0;
  rows.slice(0, 30).forEach((r, i) => {
    const s = r.reduce((t, cell) => t + (fields.some((f) => score(cell, f) >= 900) ? 1 : 0), 0);
    if (s > bestScore) { best = i; bestScore = s; }
  });
  if (best >= 0) return best;
  const first = rows.findIndex((r) => r.some((c) => c.trim()));
  return first < 0 ? 0 : first;
}

/** Header names actually used, to remember for next time. */
export function mappingHeaders(mapping: Mapping, headers: string[]): Partial<Record<FieldKey, string>> {
  const out: Partial<Record<FieldKey, string>> = {};
  for (const [k, i] of Object.entries(mapping)) if (i != null && headers[i]?.trim()) out[k as FieldKey] = headers[i]!.trim();
  return out;
}
