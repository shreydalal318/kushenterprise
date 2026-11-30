import { randomUUID } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { normalizeGtin, variantLabel, variantSku, type LensType } from '@kush/core';
import { Prisma, type Db, type Tx } from '@kush/db';
import { logActivity } from '../activity';
import { nextBarcode } from '../counters';
import { getSettings } from '../settings';
import {
  barcodeOwner, findVariantByPower, loadCatalog, loadVariants, matchProduct, productLabel,
  type Catalog, type MatchedBy, type ProductLite, type VariantLite,
} from './catalog';
import { mappingHeaders } from './fields';
import { isBlankRow, isTotalLine, readItemRow, type GridInput, type Issue, type ItemRow } from './rows';
import { codeFromName, normName, powerKey, type Power } from './values';

/**
 * Item master import. One plan is worked out from the sheet and the catalogue; the preview shows it
 * and the import carries out exactly that plan inside one transaction. Re-importing the same sheet
 * finds every item again (code → barcode → name) and changes nothing.
 */

export type RowStatus = 'create' | 'update' | 'same' | 'skip' | 'error';

export interface ItemRowResult {
  rowNo: number;
  status: RowStatus;
  name: string;
  code: string | null;
  variant: string | null;
  product: string | null;
  matchedBy: MatchedBy | null;
  detail: string[];
  issues: Issue[];
}

interface Ref { id?: string; name: string }

interface NewProduct {
  code: string; name: string; model: string | null; category: Ref; brand: Ref | null;
  hsnCode: string; gstRate: number; unit: string; mrp: number; defaultRate: number; purchaseCost: number; reorderLevel: number | null;
  trackBatch: boolean; trackExpiry: boolean; trackSerial: boolean; isLens: boolean; lensType: LensType | null;
}

interface ProductPatch {
  name?: string; model?: string; category?: Ref; brand?: Ref; hsnCode?: string; gstRate?: number; unit?: string;
  mrp?: number; defaultRate?: number; purchaseCost?: number; reorderLevel?: number; lensType?: LensType;
  trackBatch?: boolean; trackExpiry?: boolean; trackSerial?: boolean;
}

interface VariantOp {
  rowNo: number;
  power: Power | null;
  /** null → a new variant is created */
  variantId: string | null;
  patch: { mrp?: number | null; purchaseCost?: number | null; reorderLevel?: number | null };
  gtin: string | null;
  alias: string | null;
  detail: string[];
}

export interface GroupPlan {
  key: string;
  rows: ItemRow[];
  existing: ProductLite | null;
  matchedBy: MatchedBy | null;
  isLens: boolean;
  create: NewProduct | null;
  patch: ProductPatch;
  productDetail: string[];
  variants: VariantOp[];
  /** A new lens listed without powers (item master): its powers are added when its stock comes in. */
  lensNoPowers: boolean;
  hasError: boolean;
}

export interface ItemPlan {
  groups: GroupPlan[];
  rows: ItemRowResult[];
  newCategories: string[];
  newBrands: string[];
  catalog: Catalog;
  totals: { rows: number; productsNew: number; productsUpdated: number; productsSame: number; variantsNew: number; errorRows: number; warningRows: number; skippedRows: number };
}

/** Rows of a lens model (rows with a power) belong together by name / model; other rows by code, else name. */
export const groupKey = (r: { name: string; code: string | null; model: string | null; power: Power | null }) =>
  r.power ? `N:${normName(r.model || r.name)}` : r.code ? `C:${r.code}` : `N:${normName(r.name)}`;

/** Category names that mean intraocular lenses ("IOL / Lens", "Intraocular Lens", "IOLs", "Lens"). */
const LENS_CATEGORY = /\biols?\b|intra-?ocular|^\s*lens(es)?\s*$/i;
const lensTypeFromName = (name: string): LensType | null =>
  /toric/i.test(name) ? 'TORIC' : /multi-?focal|tri-?focal|bi-?focal/i.test(name) ? 'MULTIFOCAL' : /\bedof\b|extended depth/i.test(name) ? 'EDOF' : null;

const money = (n: number | null | undefined) => (n == null ? '—' : `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
const err = (message: string, field?: Issue['field']): Issue => ({ level: 'error', message, field });
const warn = (message: string, field?: Issue['field']): Issue => ({ level: 'warning', message, field });
export const powerText = (p: Power | null) => (p ? variantLabel(p) || null : null);

/** Read the sheet rows into item rows; blank and "Total" lines are left out. */
export function readItemRows(grid: GridInput, cat: { gstRates: number[]; units: string[] }) {
  const rows: ItemRow[] = [];
  const skipped: ItemRowResult[] = [];
  let lastName = '';
  grid.rows.forEach((cells, i) => {
    const rowNo = grid.firstRowNo + i;
    if (isBlankRow(cells, grid.mapping)) return;
    const r = readItemRow(cells, rowNo, grid.mapping, { gstRates: cat.gstRates, units: cat.units, options: grid.options });
    if (grid.options.fillDown && !r.name && !r.code && lastName) r.name = lastName;
    if (r.name) lastName = r.name;
    if (isTotalLine(r)) { skipped.push({ rowNo, status: 'skip', name: r.name, code: null, variant: null, product: null, matchedBy: null, detail: ['Total line: left out'], issues: [] }); return; }
    // Rows without an item name are ignored (template rows, notes); say so when the row had a code.
    if (!r.name) {
      if (r.code || r.barcode) skipped.push({ rowNo, status: 'skip', name: '', code: r.code, variant: null, product: null, matchedBy: null, detail: [], issues: [warn('No item name: row left out', 'name')] });
      return;
    }
    rows.push(r);
  });
  return { rows, skipped };
}

/** First non-blank value of a field across the rows of one item; warns when rows disagree. */
function pick<K extends keyof ItemRow>(rows: ItemRow[], k: K, label: string, warnOn = true): NonNullable<ItemRow[K]> | null {
  const vals = rows.filter((r) => r[k] != null && r[k] !== '');
  if (!vals.length) return null;
  const v = vals[0]![k];
  if (warnOn) {
    const other = vals.find((r) => JSON.stringify(r[k]) !== JSON.stringify(v));
    if (other) other.issues.push(warn(`Rows of this item give a different ${label}; the value on row ${vals[0]!.rowNo} is used`));
  }
  return v as NonNullable<ItemRow[K]>;
}

export async function planItems(db: Db, rows: ItemRow[], opts: { canSeeCost: boolean; catalog?: Catalog; skipped?: ItemRowResult[] }): Promise<ItemPlan> {
  const cat = opts.catalog ?? (await loadCatalog(db, rows.map((r) => r.barcode ?? '').filter(Boolean)));
  const groups = new Map<string, ItemRow[]>();
  const orphans: ItemRow[] = [];
  for (const r of rows) {
    if (!r.name) { r.issues.push(err('Item name is missing', 'name')); orphans.push(r); continue; }
    const k = groupKey(r);
    const g = groups.get(k);
    if (g) g.push(r); else groups.set(k, [r]);
  }

  // Match each item to the catalogue.
  const matched = new Map<string, { m: ReturnType<typeof matchProduct> }>();
  for (const [k, g] of groups) {
    const uniq = <T,>(a: (T | null)[]) => [...new Set(a.filter((x): x is T => x != null && x !== ''))];
    matched.set(k, { m: matchProduct(cat, { codes: uniq(g.map((r) => r.code)), barcodes: uniq(g.map((r) => r.barcode)), name: g[0]!.name, model: g[0]!.model }) });
  }
  await loadVariants(db, cat, [...matched.values()].flatMap(({ m }) => (m && 'productId' in m ? [m.productId] : [])));

  const claimed = new Map<string, number>();
  const plannedCodes = new Map<string, number>();
  const plannedBarcodes = new Map<string, number>();
  const newCategories = new Map<string, string>();
  const newBrands = new Map<string, string>();
  const stockedCache = new Map<string, boolean>();
  const isStocked = async (productId: string) => {
    if (!stockedCache.has(productId)) stockedCache.set(productId, !!(await db.stockMovement.findFirst({ where: { variant: { productId } }, select: { id: true } })));
    return stockedCache.get(productId)!;
  };

  const resolveRef = (kind: 'category' | 'brand', name: string | null): Ref | null => {
    if (!name) return null;
    const map = kind === 'category' ? cat.categories : cat.brands;
    const found = map.get(normName(name));
    if (found) return { id: found.id, name: found.name };
    (kind === 'category' ? newCategories : newBrands).set(normName(name), name);
    return { name };
  };

  const plans: GroupPlan[] = [];
  for (const [key, g] of groups) {
    const first = g[0]!;
    const m = matched.get(key)!.m;
    const plan: GroupPlan = { key, rows: g, existing: null, matchedBy: null, isLens: g.some((r) => r.power), create: null, patch: {}, productDetail: [], variants: [], lensNoPowers: false, hasError: false };
    plans.push(plan);
    if (plan.isLens && g.some((r) => !r.power)) for (const r of g.filter((x) => !x.power)) r.issues.push(err('Other rows of this item have a power; give the power here too', 'power'));

    if (m && 'ambiguous' in m) { first.issues.push(err(m.ambiguous)); continue; }
    if (m) {
      const p = cat.products.get(m.productId)!;
      const was = claimed.get(p.id);
      if (was != null) { first.issues.push(err(`Same item as row ${was} (${productLabel(p)})`)); continue; }
      claimed.set(p.id, first.rowNo);
      plan.existing = p;
      plan.matchedBy = m.by;
    }

    const brandName = pick(g, 'brand', 'brand');
    const categoryName = pick(g, 'category', 'category');
    if (brandName && brandName.length < 2) first.issues.push(warn(`Brand "${brandName}" is too short and is left out`, 'brand'));
    if (categoryName && categoryName.length < 2) first.issues.push(err(`Category "${categoryName}" is too short`, 'category'));
    const brand = brandName && brandName.length >= 2 ? resolveRef('brand', brandName) : null;
    const hsn = pick(g, 'hsn', 'HSN code');
    const gst = pick(g, 'gst', 'GST %');
    const unit = pick(g, 'unit', 'unit');
    const sale = pick(g, 'saleRate', 'sale rate');
    const model = pick(g, 'model', 'model');
    const lensType = pick(g, 'lensType', 'lens type');
    const tSerial = pick(g, 'trackSerial', 'track serial');
    const tExpiry = pick(g, 'trackExpiry', 'track expiry');
    const tBatch = pick(g, 'trackBatch', 'track batch');
    // Lens rows may carry their own MRP / cost (kept as a per-power price when it differs).
    const mrpIn = pick(g, 'mrp', 'MRP', !plan.isLens);
    const costIn = pick(g, 'purchaseRate', 'purchase rate', !plan.isLens);
    const reorderIn = plan.isLens ? null : pick(g, 'reorder', 'reorder level');
    if (!opts.canSeeCost && g.some((r) => r.purchaseRate != null)) first.issues.push(warn('Purchase rate is left out: you cannot see or set costs', 'purchaseRate'));
    // A new item in a lens category (or with a lens type) is a lens even when the sheet lists no powers.
    plan.lensNoPowers = !plan.existing && !plan.isLens && (LENS_CATEGORY.test(categoryName ?? '') || !!lensType);
    const isLens = plan.isLens || plan.lensNoPowers;
    const lensTypeFinal: LensType | null = isLens
      ? lensType ?? (g.some((r) => r.power?.cylinder != null) ? 'TORIC' : g.some((r) => r.power?.addPower != null) ? 'MULTIFOCAL' : lensTypeFromName(first.name) ?? 'MONOFOCAL')
      : null;

    let productMrp: number;
    let productCost: number;
    if (!plan.existing) {
      // ---------------- new item ----------------
      let code = first.code ?? g.find((r) => r.code)?.code ?? null;
      if (plan.isLens && new Set(g.map((r) => r.code).filter(Boolean)).size > 1) first.issues.push(warn(`Powers of this lens have different codes; the product code is ${code} (the others are not kept)`, 'code'));
      if (code && (plannedCodes.has(code) || cat.takenCodes.has(code))) {
        first.issues.push(err(plannedCodes.has(code) ? `Code ${code} is also used on row ${plannedCodes.get(code)}` : `Code ${code} belonged to a deleted item and cannot be reused`, 'code'));
      }
      if (!code) {
        const base = codeFromName(first.name);
        code = base;
        for (let n = 2; cat.byCode.has(code) || cat.takenCodes.has(code) || plannedCodes.has(code); n++) code = `${base.slice(0, 26)}-${n}`;
        plan.productDetail.push(`Code ${code} (made from the name)`);
      }
      plannedCodes.set(code, first.rowNo);
      let category = categoryName && categoryName.length >= 2 ? resolveRef('category', categoryName) : null;
      if (!category) {
        const lensCat = isLens ? [...cat.categories.values()].find((c) => /iol|lens/i.test(c.name)) : undefined;
        category = lensCat ? { id: lensCat.id, name: lensCat.name } : resolveRef('category', 'General')!;
        first.issues.push(warn(`No category: put under "${category.name}"`, 'category'));
      }
      if (gst == null && !first.issues.some((i) => i.field === 'gst')) first.issues.push(err('GST % is missing (needed for a new item)', 'gst'));
      if (!hsn) first.issues.push(warn('No HSN code: add it before invoicing this item', 'hsn'));
      let mrp = mrpIn;
      let rate = sale;
      if (mrp == null && rate == null) { mrp = 0; rate = 0; first.issues.push(warn('No MRP or sale rate: both saved as 0; set them before selling', 'mrp')); }
      else if (mrp == null) { mrp = rate; first.issues.push(warn('No MRP: MRP set to the sale rate', 'mrp')); }
      else if (rate == null) { rate = mrp; first.issues.push(warn('No sale rate: sale rate set to the MRP', 'saleRate')); }
      if (rate! > mrp!) first.issues.push(err(`Sale rate ${money(rate)} is above MRP ${money(mrp)}`, 'saleRate'));
      const defaultUnit = cat.units.find((u) => u.toLowerCase() === 'pcs') ?? cat.units[0] ?? 'pcs';
      productMrp = mrp!;
      productCost = opts.canSeeCost ? costIn ?? 0 : 0;
      plan.create = {
        code, name: first.name, model, category, brand, hsnCode: hsn ?? '', gstRate: gst ?? 0, unit: unit?.known ? unit.unit : defaultUnit,
        mrp: productMrp, defaultRate: rate!, purchaseCost: productCost, reorderLevel: reorderIn,
        trackBatch: tBatch ?? true, trackExpiry: tExpiry ?? true, trackSerial: tSerial ?? isLens, isLens, lensType: lensTypeFinal,
      };
      plan.productDetail.unshift(`New ${isLens ? 'lens' : 'item'} ${code}${isLens ? ` (${lensTypeFinal?.toLowerCase()})` : ''} in ${category.name}`);
      if (plan.lensNoPowers) plan.productDetail.push('No powers yet: each power is added when its stock is imported');
    } else {
      // ---------------- existing item: change only what the sheet gives ----------------
      const p = plan.existing;
      if (p.isLens && !plan.isLens) first.issues.push(err(`${productLabel(p)} is a lens: give the power of each row`, 'power'));
      if (!p.isLens && plan.isLens) first.issues.push(err(`${productLabel(p)} is saved as an item without powers; powers cannot be added to it here`, 'power'));
      if (!p.isActive) first.issues.push(warn(`${productLabel(p)} is inactive (it stays inactive)`));
      const fileCode = first.code ?? g.find((r) => r.code)?.code;
      if (fileCode && fileCode !== p.code.toUpperCase() && plan.matchedBy !== 'code') first.issues.push(warn(`The code in the file (${fileCode}) differs from the saved code ${p.code}; the saved code is kept`, 'code'));
      const patch = plan.patch;
      const d = plan.productDetail;
      const set = <K extends keyof ProductPatch>(k: K, v: ProductPatch[K] | null | undefined, old: unknown, label: string, show: (x: unknown) => string = (x) => String(x ?? '—')) => {
        if (v == null || JSON.stringify(v) === JSON.stringify(old)) return;
        patch[k] = v;
        d.push(`${label}: ${show(old)} → ${show(v)}`);
      };
      if (plan.matchedBy !== 'name') set('name', first.name, p.name, 'Name');
      set('model', model, p.model, 'Model');
      const category = categoryName && categoryName.length >= 2 ? resolveRef('category', categoryName) : null;
      if (category && category.id !== p.categoryId) { patch.category = category; d.push(`Category → ${category.name}${category.id ? '' : ' (new)'}`); }
      if (brand && brand.id !== p.brandId) { patch.brand = brand; d.push(`Brand → ${brand.name}${brand.id ? '' : ' (new)'}`); }
      set('hsnCode', hsn, p.hsnCode, 'HSN');
      set('gstRate', gst, p.gstRate, 'GST', (x) => `${x}%`);
      if (unit?.known) set('unit', unit.unit, p.unit, 'Unit');
      set('mrp', mrpIn, p.mrp, 'MRP', (x) => money(x as number));
      set('defaultRate', sale, p.defaultRate, 'Sale rate', (x) => money(x as number));
      if (opts.canSeeCost) set('purchaseCost', costIn, p.purchaseCost, 'Purchase rate', (x) => money(x as number));
      set('reorderLevel', reorderIn, p.reorderLevel, 'Reorder level');
      if (p.isLens && lensType) set('lensType', lensType, p.lensType, 'Lens type', (x) => String(x ?? '—').toLowerCase());
      for (const [k, v, label] of [['trackSerial', tSerial, 'Track serial'], ['trackExpiry', tExpiry, 'Track expiry'], ['trackBatch', tBatch, 'Track batch']] as const) {
        if (v == null || v === p[k]) continue;
        if (await isStocked(p.id)) first.issues.push(warn(`${label} is not changed: this item already has stock movements`, k));
        else set(k, v, p[k], label, (x) => (x ? 'yes' : 'no'));
      }
      productMrp = patch.mrp ?? p.mrp;
      productCost = patch.purchaseCost ?? p.purchaseCost;
      const finalRate = patch.defaultRate ?? p.defaultRate;
      if (finalRate > productMrp) first.issues.push(err(`Sale rate ${money(finalRate)} would be above MRP ${money(productMrp)}`, 'saleRate'));
    }

    // ---------------- variants ----------------
    const variants: VariantLite[] = plan.existing ? cat.variants.get(plan.existing.id) ?? [] : [];
    const barcodeOp = (r: ItemRow, target: VariantLite | null, op: VariantOp) => {
      if (!r.barcode) return;
      const b = r.barcode.trim();
      if (b.length > 100) { r.issues.push(err('Barcode is longer than 100 characters', 'barcode')); return; }
      const owner = barcodeOwner(cat, b);
      if (owner) {
        if (target && owner.variantId === target.id) return;
        const op2 = cat.products.get(owner.productId);
        r.issues.push(err(`Barcode ${b} already belongs to ${op2 ? productLabel(op2) : 'another item'}`, 'barcode'));
        return;
      }
      const k = normalizeGtin(b) ?? b;
      if (plannedBarcodes.has(k)) { r.issues.push(err(`Barcode ${b} is also on row ${plannedBarcodes.get(k)}`, 'barcode')); return; }
      plannedBarcodes.set(k, r.rowNo);
      const gtin = normalizeGtin(b);
      if (gtin && !target?.gtin) { op.gtin = gtin; op.detail.push(`GTIN ${gtin}`); } else { op.alias = b; op.detail.push(`Barcode ${b} linked`); }
    };

    if (plan.isLens) {
      const seen = new Map<string, number>();
      for (const r of g) {
        if (!r.power) continue;
        const pk = powerKey(r.power);
        if (seen.has(pk)) { r.issues.push(err(`Power ${powerText(r.power)} is also on row ${seen.get(pk)}`, 'power')); continue; }
        seen.set(pk, r.rowNo);
        const v = plan.existing ? findVariantByPower(variants, r.power) ?? null : null;
        const op: VariantOp = { rowNo: r.rowNo, power: r.power, variantId: v?.id ?? null, patch: {}, gtin: null, alias: null, detail: [] };
        if (!v) op.detail.push(`New power ${powerText(r.power)}`);
        else if (!v.isActive) r.issues.push(warn(`Power ${powerText(r.power)} is inactive (it stays inactive)`));
        if (r.mrp != null) {
          const want = r.mrp === productMrp ? null : r.mrp;
          if (want !== (v?.mrp ?? null)) { op.patch.mrp = want; op.detail.push(want == null ? 'Uses the product MRP' : `MRP for this power ${money(want)}`); }
        }
        if (opts.canSeeCost && r.purchaseRate != null) {
          const want = r.purchaseRate === productCost ? null : r.purchaseRate;
          if (want !== (v?.purchaseCost ?? null)) { op.patch.purchaseCost = want; op.detail.push(want == null ? 'Uses the product purchase rate' : `Purchase rate for this power ${money(want)}`); }
        }
        if (r.reorder != null && r.reorder !== (v?.reorderLevel ?? null)) { op.patch.reorderLevel = r.reorder; op.detail.push(`Reorder level ${r.reorder}`); }
        barcodeOp(r, v, op);
        plan.variants.push(op);
      }
    } else if (plan.lensNoPowers) {
      for (const r of g.slice(1)) r.issues.push(err(`Same item as row ${first.rowNo} (${first.code ?? first.name}); list each item once`));
      if (first.barcode) first.issues.push(warn('Barcode left out: a lens barcode belongs to one power; link it when the powers exist', 'barcode'));
    } else {
      for (const r of g.slice(1)) r.issues.push(err(`Same item as row ${first.rowNo} (${first.code ?? first.name}); list each item once`));
      const v = plan.existing ? variants.find((x) => x.powerSph == null && x.cylinder == null && x.addPower == null && x.isActive) ?? variants[0] ?? null : null;
      const op: VariantOp = { rowNo: first.rowNo, power: null, variantId: v?.id ?? null, patch: {}, gtin: null, alias: null, detail: [] };
      if (plan.existing && !v) op.detail.push('Adds its stock item (it had none)');
      barcodeOp(first, v, op);
      plan.variants.push(op);
    }
    plan.hasError = g.some((r) => r.issues.some((i) => i.level === 'error'));
  }

  // ---------------- per-row results ----------------
  const results: ItemRowResult[] = [...(opts.skipped ?? [])];
  for (const r of orphans) results.push({ rowNo: r.rowNo, status: 'error', name: r.name, code: r.code, variant: powerText(r.power), product: null, matchedBy: null, detail: [], issues: r.issues });
  const totals = { rows: rows.length + (opts.skipped?.length ?? 0), productsNew: 0, productsUpdated: 0, productsSame: 0, variantsNew: 0, errorRows: orphans.length, warningRows: 0, skippedRows: opts.skipped?.length ?? 0 };
  for (const plan of plans) {
    const productChanged = !!plan.create || Object.keys(plan.patch).length > 0;
    const anyVariantChange = plan.variants.some((v) => !v.variantId || Object.keys(v.patch).length || v.gtin || v.alias);
    if (!plan.hasError) {
      if (plan.create) totals.productsNew++;
      else if (productChanged || anyVariantChange) totals.productsUpdated++;
      else totals.productsSame++;
      totals.variantsNew += plan.variants.filter((v) => !v.variantId && (plan.isLens || !plan.create)).length;
    }
    const firstError = plan.rows.find((r) => r.issues.some((i) => i.level === 'error'));
    for (const [i, r] of plan.rows.entries()) {
      const op = plan.variants.find((v) => v.rowNo === r.rowNo);
      const detail = [...(i === 0 ? plan.productDetail : []), ...(op?.detail ?? [])];
      let status: RowStatus;
      if (plan.hasError) {
        status = 'error';
        if (!r.issues.some((x) => x.level === 'error')) r.issues.push(err(`Not imported: row ${firstError!.rowNo} of this item has a problem`));
      } else if (plan.create || (op && !op.variantId)) status = 'create';
      else if ((i === 0 && Object.keys(plan.patch).length) || (op && (Object.keys(op.patch).length || op.gtin || op.alias))) status = 'update';
      else status = 'same';
      if (status === 'error') totals.errorRows++;
      if (r.issues.some((x) => x.level === 'warning')) totals.warningRows++;
      const p = plan.existing ?? (plan.create ? { code: plan.create.code, name: plan.create.name } : null);
      results.push({ rowNo: r.rowNo, status, name: r.name, code: r.code, variant: powerText(r.power), product: p ? productLabel(p) : null, matchedBy: plan.matchedBy, detail, issues: r.issues });
    }
  }
  results.sort((a, b) => a.rowNo - b.rowNo);
  return { groups: plans, rows: results, newCategories: [...newCategories.values()], newBrands: [...newBrands.values()], catalog: cat, totals };
}

function conflictToError(e: unknown, rowNo: number): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
    const f = String((e.meta?.target as string[] | undefined)?.join(', ') ?? 'value');
    throw new TRPCError({ code: 'CONFLICT', message: `Row ${rowNo}: that ${f} is already used by another item` });
  }
  throw e;
}

async function ensureRef(tx: Tx, kind: 'category' | 'brand', ref: Ref, cache: Map<string, string>): Promise<string> {
  if (ref.id) return ref.id;
  const k = normName(ref.name);
  const hit = cache.get(k);
  if (hit) return hit;
  const found = kind === 'category'
    ? await tx.category.findFirst({ where: { name: { equals: ref.name, mode: 'insensitive' } } })
    : await tx.brand.findFirst({ where: { name: { equals: ref.name, mode: 'insensitive' } } });
  const id = found?.id ?? (kind === 'category' ? await tx.category.create({ data: { name: ref.name } }) : await tx.brand.create({ data: { name: ref.name } })).id;
  cache.set(k, id);
  return id;
}

async function writeVariantOp(tx: Tx, product: { id: string; code: string }, op: VariantOp, isLens: boolean, actorId: string): Promise<string> {
  let id = op.variantId;
  if (!id) {
    const sku = isLens && op.power ? variantSku(product.code, op.power) : product.code;
    const v = await tx.productVariant.create({
      data: {
        productId: product.id, sku, powerSph: op.power?.powerSph ?? null, cylinder: op.power?.cylinder ?? null, addPower: op.power?.addPower ?? null,
        label: op.power ? variantLabel(op.power) || null : null, barcode: await nextBarcode(tx), gtin: op.gtin,
        mrp: op.patch.mrp ?? null, purchaseCost: op.patch.purchaseCost ?? null, reorderLevel: op.patch.reorderLevel ?? null,
      },
    }).catch((e) => conflictToError(e, op.rowNo));
    id = v.id;
  } else if (Object.keys(op.patch).length || op.gtin) {
    await tx.productVariant.update({ where: { id }, data: { ...op.patch, ...(op.gtin ? { gtin: op.gtin } : {}) } }).catch((e) => conflictToError(e, op.rowNo));
  }
  if (op.alias) await tx.barcodeAlias.create({ data: { code: op.alias, variantId: id, createdById: actorId } }).catch((e) => conflictToError(e, op.rowNo));
  return id;
}

export interface ItemApplyResult { created: number; updated: number; unchanged: number; variantsCreated: number; categoriesCreated: number; brandsCreated: number; skippedRows: number }

/** Carry out an item plan. Groups with problems are left out only when `skipErrors` is set. */
export async function applyItems(tx: Tx, plan: ItemPlan, ctx: { actorId: string; ip?: string | null; skipErrors: boolean; log?: { fileName?: string | null; grid?: GridInput } }): Promise<ItemApplyResult & { createdIds: string[]; createdCodes: string[] }> {
  if (plan.totals.errorRows && !ctx.skipErrors) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: `${plan.totals.errorRows} row(s) have problems. Fix them in the file, or choose to import only the rows without problems.` });
  }
  const refCache = new Map<string, string>();
  const brandCache = new Map<string, string>();
  const createdCodes: string[] = [];
  const res = { created: 0, updated: 0, unchanged: 0, variantsCreated: 0, categoriesCreated: 0, brandsCreated: 0, skippedRows: 0, createdIds: [] as string[], createdCodes };
  const updatedCodes: string[] = [];
  const cats0 = await tx.category.count();
  const brands0 = await tx.brand.count();
  for (const g of plan.groups) {
    if (g.hasError) { res.skippedRows += g.rows.length; continue; }
    const rowNo = g.rows[0]!.rowNo;
    if (g.create) {
      const c = g.create;
      const categoryId = await ensureRef(tx, 'category', c.category, refCache);
      const brandId = c.brand ? await ensureRef(tx, 'brand', c.brand, brandCache) : null;
      const p = await tx.product.create({
        data: {
          code: c.code, name: c.name, model: c.model, categoryId, brandId, hsnCode: c.hsnCode, gstRate: c.gstRate, unit: c.unit,
          mrp: c.mrp, defaultRate: c.defaultRate, purchaseCost: c.purchaseCost, reorderLevel: c.reorderLevel,
          trackBatch: c.trackBatch, trackExpiry: c.trackExpiry, trackSerial: c.trackSerial, isLens: c.isLens, lensType: c.lensType,
        },
      }).catch((e) => conflictToError(e, rowNo));
      for (const op of g.variants) { await writeVariantOp(tx, p, op, g.isLens, ctx.actorId); res.variantsCreated += g.isLens ? 1 : 0; }
      await tx.priceChangeLog.create({ data: { productId: p.id, scope: 'DEFAULT', newRate: c.defaultRate, changedById: ctx.actorId, source: 'excel-import' } });
      res.created++;
      res.createdIds.push(p.id);
      createdCodes.push(p.code);
      continue;
    }
    const p = g.existing!;
    const changedVariants = g.variants.filter((v) => !v.variantId || Object.keys(v.patch).length || v.gtin || v.alias);
    if (!Object.keys(g.patch).length && !changedVariants.length) { res.unchanged++; continue; }
    if (Object.keys(g.patch).length) {
      const { category, brand, ...rest } = g.patch;
      const data: Prisma.ProductUncheckedUpdateInput = { ...rest };
      if (category) data.categoryId = await ensureRef(tx, 'category', category, refCache);
      if (brand) data.brandId = await ensureRef(tx, 'brand', brand, brandCache);
      await tx.product.update({ where: { id: p.id }, data }).catch((e) => conflictToError(e, rowNo));
      for (const [scope, old, neu] of [['DEFAULT', p.defaultRate, g.patch.defaultRate], ['MRP', p.mrp, g.patch.mrp], ['COST', p.purchaseCost, g.patch.purchaseCost]] as const) {
        if (neu != null && neu !== old) await tx.priceChangeLog.create({ data: { productId: p.id, scope, oldRate: old, newRate: neu, changedById: ctx.actorId, source: 'excel-import' } });
      }
    }
    for (const op of changedVariants) { if (!op.variantId) res.variantsCreated++; await writeVariantOp(tx, p, op, g.isLens, ctx.actorId); }
    res.updated++;
    updatedCodes.push(p.code);
  }
  res.categoriesCreated = (await tx.category.count()) - cats0;
  res.brandsCreated = (await tx.brand.count()) - brands0;
  if (ctx.log) {
    const grid = ctx.log.grid;
    await logActivity(tx, {
      actorId: ctx.actorId, action: 'import.items', entityType: 'Import', entityId: randomUUID(), ip: ctx.ip,
      summary: `Item master imported${ctx.log.fileName ? ` from ${ctx.log.fileName}` : ''}: ${res.created} new, ${res.updated} updated, ${res.variantsCreated} new power(s)${res.skippedRows ? `, ${res.skippedRows} row(s) left out` : ''}`,
      after: { fileName: ctx.log.fileName ?? null, mapping: grid ? mappingHeaders(grid.mapping, grid.headers) : null, options: grid?.options ?? null, created: createdCodes.slice(0, 300), updated: updatedCodes.slice(0, 300) },
    });
  }
  return res;
}

/** Items import entry points used by the router. */
export async function planItemsImport(db: Db, grid: GridInput, opts: { canSeeCost: boolean }) {
  const s = await getSettings(db);
  const { rows, skipped } = readItemRows(grid, { gstRates: s.gstRates.map(Number), units: s.units });
  return planItems(db, rows, { canSeeCost: opts.canSeeCost, skipped });
}

export const itemsPreviewView = (p: ItemPlan) => ({
  rows: p.rows, totals: p.totals, newCategories: p.newCategories, newBrands: p.newBrands,
  canImport: p.groups.some((g) => !g.hasError),
});
