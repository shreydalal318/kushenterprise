import { TRPCError } from '@trpc/server';
import { istDateString } from '@kush/core';
import type { Db, Tx } from '@kush/db';
import { logActivity } from '../activity';
import { num } from '../num';
import { createReceipt, type ReceiptLine } from '../receipts';
import { getSettings } from '../settings';
import { NO_BATCH } from '../stock';
import { findVariantByPower, loadCatalog, loadVariants, matchProduct, productLabel, type Catalog, type MatchedBy } from './catalog';
import { mappingHeaders } from './fields';
import { applyItems, groupKey, planItems, powerText, type ItemPlan } from './items';
import { findPreviousImport, STOCK_IMPORT_ACTION, undoPreviousImport, type PreviousImport } from './replace';
import { isBlankRow, isTotalLine, readStockRow, type GridInput, type Issue, type ItemRow, type StockRow } from './rows';
import { normName, powerKey, round2 } from './values';

/**
 * Batch-wise opening stock as on a date. Every line goes through the normal opening-stock receipt
 * (createReceipt → ensureBatch → postMovement), so batches, serial units, balances and valuation
 * behave exactly like stock entered by hand. One opening GRN is made per location.
 */

export interface StockImportInput {
  grid: GridInput;
  asOn: string;
  locationId?: string | null;
  /** Create items (and lens powers) that are not in the system yet, from the item columns. */
  createMissing: boolean;
}

export interface StockRowResult {
  rowNo: number;
  status: 'ok' | 'new-item' | 'skip' | 'error';
  item: string;
  product: string | null;
  variant: string | null;
  matchedBy: MatchedBy | null;
  batchNo: string | null;
  expiry: string | null;
  qty: number | null;
  rate: number | null;
  value: number | null;
  serialCount: number;
  location: string | null;
  issues: Issue[];
}

interface Flags { trackBatch: boolean; trackExpiry: boolean; trackSerial: boolean; isActive: boolean; cost: number; mrp: number | null }

interface PlannedLine extends ReceiptLine { rowNo: number; locationId: string | null; locationName: string }

export interface StockPlan {
  rows: StockRowResult[];
  lines: PlannedLine[];
  itemPlan: ItemPlan | null;
  previous: PreviousImport;
  catalog: Catalog;
  totals: { rows: number; lines: number; units: number; value: number | null; items: number; newItems: number; errorRows: number; warningRows: number; skippedRows: number; byLocation: { location: string; lines: number; units: number; value: number | null }[] };
  unmatched: { rowNo: number; name: string; code: string | null }[];
  canCreateItems: boolean;
  costHidden: boolean;
}

const err = (message: string, field?: Issue['field']): Issue => ({ level: 'error', message, field });
const warn = (message: string, field?: Issue['field']): Issue => ({ level: 'warning', message, field });
const ID_FIELDS = new Set(['name', 'code', 'power', 'barcode', undefined]);
const fmtDay = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
const rupee = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** Read the rows and apply the layout options (fill-down headings, Tally's batch-under-item rows). */
export function readStockRows(grid: GridInput, ctx: { gstRates: number[]; units: string[] }): StockRow[] {
  const rows: StockRow[] = [];
  let last: StockRow | null = null;
  grid.rows.forEach((cells, i) => {
    if (isBlankRow(cells, grid.mapping)) return;
    const r = readStockRow(cells, grid.firstRowNo + i, grid.mapping, { ...ctx, options: grid.options });
    if (isTotalLine(r.item, r.batchNo)) { r.skip = 'Total line: left out'; rows.push(r); return; }
    // Rows with no item name, code or barcode are ignored (unless the layout fills them from above).
    if (!r.item.name && !r.item.code && !r.item.barcode && !grid.options.fillDown && !grid.options.batchUnderItem) return;
    if (grid.options.fillDown && !grid.options.batchUnderItem) {
      if (!r.item.name && !r.item.code && !r.item.barcode && last) {
        const src = last.item;
        r.item = { ...src, rowNo: r.rowNo, power: r.item.power ?? src.power, issues: r.item.issues };
        // The row that only names the item (no batch of its own) is a heading with totals: leave it out.
        if (!last.batchNo && !last.serials.length && !last.skip && last.rowNo !== r.rowNo) last.skip = 'Item heading: its batches are on the rows below';
      } else if (r.item.name || r.item.code) last = r;
    }
    // Rows with no quantity or 0 are left out before items are looked up (nothing is created for them).
    if (!grid.options.batchUnderItem && !r.issues.some((x) => x.field === 'qty') && !r.qty) r.skip ??= r.qty === 0 ? 'Zero quantity: left out' : 'No quantity: left out';
    rows.push(r);
  });
  return rows;
}

/**
 * TallyPrime lists each item and then its batches in the same column. A row whose name is a known
 * item starts that item; the rows after it are its batches until their quantities add up to the
 * item's total. Rows that fit neither are reported, not guessed.
 */
function applyBatchUnderItem(rows: StockRow[], cat: Catalog) {
  let cur: { row: StockRow; total: number | null; sum: number; batches: number } | null = null;
  const close = () => {
    if (!cur) return;
    if (cur.batches) {
      cur.row.skip = 'Item total: its batches are on the rows below';
      if (cur.total != null && Math.abs(cur.sum - cur.total) > 0.0001) cur.row.issues.push(warn(`Batches add up to ${cur.sum}, the item total is ${cur.total}`));
    }
    cur = null;
  };
  for (const r of rows) {
    if (r.skip) continue;
    const m = matchProduct(cat, { codes: r.item.code ? [r.item.code] : [], barcodes: r.item.barcode ? [r.item.barcode] : [], name: r.item.name, model: r.item.model });
    if (m) { close(); cur = { row: r, total: r.qty, sum: 0, batches: 0 }; continue; }
    if (cur && r.qty != null && (cur.total == null || cur.sum + r.qty <= cur.total + 0.0001)) {
      const parent: StockRow = cur.row;
      r.batchNo = r.batchNo ?? (r.itemText.toUpperCase().slice(0, 40) || null);
      r.item = { ...parent.item, rowNo: r.rowNo, issues: r.item.issues.filter((x) => !ID_FIELDS.has(x.field)) };
      cur.sum += r.qty;
      cur.batches++;
      continue;
    }
    close();
    r.skip = `"${r.itemText}" is not an item in the system (import the item master first) and does not fit as a batch of the item above`;
  }
  close();
}

export async function planStock(db: Db, input: StockImportInput, ctx: { canSeeCost: boolean; canCreateItems: boolean; today?: string }): Promise<StockPlan> {
  const today = ctx.today ?? istDateString();
  const s = await getSettings(db);
  const rows = readStockRows(input.grid, { gstRates: s.gstRates.map(Number), units: s.units });
  const cat = await loadCatalog(db, rows.map((r) => r.item.barcode ?? '').filter(Boolean));
  if (input.grid.options.batchUnderItem) applyBatchUnderItem(rows, cat);

  // ---------------- find each row's item ----------------
  type Res = { productId: string; variantId: string | null; by: MatchedBy } | null;
  const resolved = new Map<StockRow, Res>();
  const matchedProducts = new Set<string>();
  for (const r of rows) {
    if (r.skip) continue;
    if (!r.item.name && !r.item.code && !r.item.barcode) { r.issues.push(err('No item name or code on this row', 'name')); continue; }
    const m = matchProduct(cat, { codes: r.item.code ? [r.item.code] : [], barcodes: r.item.barcode ? [r.item.barcode] : [], name: r.item.name, model: r.item.model });
    if (m && 'ambiguous' in m) { r.issues.push(err(m.ambiguous, 'name')); continue; }
    resolved.set(r, m ? { productId: m.productId, variantId: m.variantId ?? null, by: m.by } : null);
    if (m) matchedProducts.add(m.productId);
  }
  await loadVariants(db, cat, [...resolved.values()].flatMap((x) => (x ? [x.productId] : [])));

  const toCreate: StockRow[] = [];
  const unmatched: StockPlan['unmatched'] = [];
  for (const [r, res] of resolved) {
    if (!res) {
      r.item.issues = r.item.issues.filter((x) => ctx.canCreateItems && input.createMissing ? true : ID_FIELDS.has(x.field));
      if (input.createMissing && ctx.canCreateItems && r.item.name) toCreate.push(r);
      else {
        if (!unmatched.some((u) => u.code === r.item.code && normName(u.name) === normName(r.item.name))) unmatched.push({ rowNo: r.rowNo, name: r.item.name, code: r.item.code });
        r.issues.push(err(`No item matches ${r.item.code ? `code ${r.item.code} or ` : ''}"${r.item.name || r.item.barcode}". Import the item master first${ctx.canCreateItems ? ', or tick "create these items too"' : ''}`, 'name'));
      }
      continue;
    }
    // Existing item: the item columns are not used, so their problems do not matter here.
    r.item.issues = r.item.issues.filter((x) => ID_FIELDS.has(x.field));
    const p = cat.products.get(res.productId)!;
    const vs = cat.variants.get(p.id) ?? [];
    if (p.isLens) {
      if (!r.item.power) { r.issues.push(err(`${productLabel(p)} is a lens: give the power${input.grid.mapping.power == null ? ' (map the Power column)' : ''}`, 'power')); resolved.set(r, null); continue; }
      const v = res.variantId && powerKey(vs.find((x) => x.id === res.variantId) ?? null) === powerKey(r.item.power) ? vs.find((x) => x.id === res.variantId) : findVariantByPower(vs, r.item.power);
      if (v) res.variantId = v.id;
      // A power the lens does not have yet is added to it (as in Products), for users who may manage products.
      else if (ctx.canCreateItems) { res.variantId = null; toCreate.push(r); }
      else { r.issues.push(err(`${productLabel(p)} has no power ${powerText(r.item.power)} yet; someone with "Manage products" must add it first`, 'power')); resolved.set(r, null); }
    } else {
      if (r.item.power) { r.issues.push(err(`${productLabel(p)} has no powers; leave the power empty`, 'power')); resolved.set(r, null); continue; }
      const v = (res.variantId ? vs.find((x) => x.id === res.variantId) : null) ?? vs.find((x) => x.isActive && x.powerSph == null && x.cylinder == null && x.addPower == null) ?? (vs.length === 1 ? vs[0] : undefined);
      if (v) res.variantId = v.id;
      else { r.issues.push(err(`${productLabel(p)} has ${vs.length ? 'several stock items' : 'no stock item'}; check it in Products`)); resolved.set(r, null); }
    }
  }

  // ---------------- items to create (from the item columns of the stock rows) ----------------
  let itemPlan: ItemPlan | null = null;
  const itemRowOf = new Map<StockRow, ItemRow>();
  if (toCreate.length) {
    const byKey = new Map<string, StockRow[]>();
    for (const r of toCreate) {
      const existing = resolved.get(r);
      const p = existing ? cat.products.get(existing.productId)! : null;
      // A missing power of an existing lens: only the identity and the power are passed on.
      const ir: ItemRow = p
        ? { ...r.item, name: p.name, code: p.code, model: null, category: null, brand: null, hsn: null, gst: null, unit: null, mrp: null, saleRate: null, purchaseRate: null, barcode: null, reorder: null, lensType: null, trackSerial: null, trackExpiry: null, trackBatch: null, issues: [] }
        : r.item;
      itemRowOf.set(r, ir);
      const k = groupKey(ir);
      byKey.set(k, [...(byKey.get(k) ?? []), r]);
    }
    for (const [r, ir] of itemRowOf) {
      if (resolved.get(r)) continue;
      const group = byKey.get(groupKey(ir)) ?? [];
      ir.trackSerial ??= group.some((x) => x.serials.length > 0);
      ir.trackExpiry ??= group.some((x) => !!x.expiry);
      ir.trackBatch ??= group.some((x) => !!x.batchNo);
      ir.purchaseRate ??= r.cost ?? (r.value != null && r.qty ? round2(r.value / r.qty) : null);
    }
    // An item listed on several rows (one per batch) needs one item row per product / power.
    const seen = new Set<string>();
    const unique = [...itemRowOf.values()].filter((ir) => { const k = `${groupKey(ir)}#${powerKey(ir.power)}`; if (seen.has(k)) return false; seen.add(k); return true; });
    itemPlan = await planItems(db, unique, { canSeeCost: ctx.canSeeCost, catalog: cat });
  }
  const newItemOf = (r: StockRow) => {
    const ir = itemRowOf.get(r);
    return ir && itemPlan ? itemPlan.groups.find((g) => g.key === groupKey(ir)) ?? null : null;
  };

  // ---------------- what an earlier import of this date would replace ----------------
  const previous = await findPreviousImport(db, input.asOn, [...matchedProducts]);
  const defaultLoc = input.locationId
    ? await db.location.findUnique({ where: { id: input.locationId }, select: { id: true, name: true } })
    : (await db.location.findFirst({ where: { isDefault: true }, select: { id: true, name: true } })) ?? (await db.location.findFirst({ orderBy: { name: 'asc' }, select: { id: true, name: true } }));
  if (input.locationId && !defaultLoc) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Location not found' });

  // Existing batches and serials the file refers to.
  const variantIds = [...new Set([...resolved.values()].flatMap((x) => (x?.variantId ? [x.variantId] : [])))];
  const batches = variantIds.length ? await db.batch.findMany({ where: { variantId: { in: variantIds } }, select: { id: true, variantId: true, batchNo: true, expiryDate: true, unitCost: true } }) : [];
  const batchOf = new Map(batches.filter((b) => !previous.ownedBatchIds.has(b.id)).map((b) => [`${b.variantId}|${b.batchNo}`, b]));
  const allSerials = [...new Set(rows.flatMap((r) => r.serials))];
  const serialHits = allSerials.length && variantIds.length
    ? await db.serialUnit.findMany({ where: { serialNo: { in: allSerials }, status: { in: ['IN_STOCK', 'RESERVED'] }, batch: { variantId: { in: variantIds } } }, select: { serialNo: true, batchId: true, batch: { select: { variantId: true } } } })
    : [];
  const serialInStock = new Set(serialHits.filter((h) => !previous.serialKeys.has(`${h.batchId}|${h.serialNo}`)).map((h) => `${h.batch.variantId}|${h.serialNo}`));

  // ---------------- check every row ----------------
  const results: StockRowResult[] = [];
  const lines: PlannedLine[] = [];
  const dupKey = new Map<string, number>();
  const batchExpiry = new Map<string, { expiry: string | null; rowNo: number; cost: number }>();
  const serialRow = new Map<string, number>();
  const costHidden = !ctx.canSeeCost && rows.some((r) => r.cost != null || r.value != null);
  for (const r of rows) {
    const res = resolved.get(r) ?? null;
    const plan = !r.skip && (!res || !res.variantId) ? newItemOf(r) : null;
    const issues: Issue[] = [...r.item.issues, ...r.issues];
    let product: string | null = null;
    let flags: Flags | null = null;
    let variantKey: string | null = null;
    let variantId: string | null = null;
    let status: StockRowResult['status'] = 'ok';
    if (res?.variantId) {
      const p = cat.products.get(res.productId)!;
      const v = cat.variants.get(p.id)!.find((x) => x.id === res.variantId)!;
      product = productLabel(p);
      flags = { trackBatch: p.trackBatch, trackExpiry: p.trackExpiry, trackSerial: p.trackSerial, isActive: p.isActive && v.isActive, cost: num(v.purchaseCost ?? p.purchaseCost), mrp: v.mrp ?? p.mrp };
      variantKey = v.id;
      variantId = v.id;
    } else if (plan) {
      if (plan.hasError) {
        const why = plan.rows.flatMap((x) => x.issues).filter((x) => x.level === 'error').map((x) => x.message);
        issues.push(err(`The item cannot be created: ${[...new Set(why)].join('; ') || 'see the item columns'}`));
      }
      const base = plan.existing ?? plan.create;
      const p = plan.existing ?? (plan.create ? { trackBatch: plan.create.trackBatch, trackExpiry: plan.create.trackExpiry, trackSerial: plan.create.trackSerial, isActive: true, purchaseCost: plan.create.purchaseCost, mrp: plan.create.mrp } : null);
      if (base && p) {
        product = `${productLabel(base)} (${plan.existing ? 'new power' : 'new item'})`;
        const op = plan.variants.find((x) => powerKey(x.power) === powerKey(r.item.power));
        flags = { trackBatch: p.trackBatch, trackExpiry: p.trackExpiry, trackSerial: p.trackSerial, isActive: p.isActive, cost: op?.patch.purchaseCost ?? p.purchaseCost, mrp: op?.patch.mrp ?? p.mrp };
        variantKey = `new:${plan.key}#${powerKey(r.item.power)}`;
        status = 'new-item';
      }
    }

    const locName = r.location;
    let loc = defaultLoc ? { id: defaultLoc.id as string | null, name: defaultLoc.name } : { id: null as string | null, name: 'Main store' };
    if (locName) {
      const l = cat.locations.get(normName(locName));
      if (l) loc = { id: l.id, name: l.name };
      else if (!cat.locations.size && normName(locName) === 'main store') loc = { id: null, name: 'Main store' }; // made on first receipt
      else issues.push(err(`Location "${locName}" does not exist; add it under Stock → Locations or fix the file`, 'location'));
    }

    let qty: number | null = null;
    let rate: number | null = null;
    let effRate: number | null = null;
    const batchNo = (r.batchNo ?? '').trim().toUpperCase() || (flags && !flags.trackBatch ? NO_BATCH : '');
    if (!r.skip) {
      if (r.qty == null) r.skip = 'No quantity: left out';
      else if (r.qty < 0) issues.push(err(`Negative stock (${r.qty}): correct it in the old software or leave the row out`, 'qty'));
      else if (!Number.isInteger(r.qty)) issues.push(err(`Quantity ${r.qty} is not a whole number`, 'qty'));
      else if (r.qty === 0) r.skip = 'Zero quantity: left out';
      else qty = r.qty;
    }
    if (!r.skip && flags) {
      if (!flags.isActive) issues.push(err('This item (or power) is inactive; activate it in Products first'));
      if (!batchNo) issues.push(err('Batch no. is missing (this item tracks batches)', 'batch'));
      if (flags.trackExpiry && !r.expiry && !issues.some((x) => x.field === 'expiry')) issues.push(err('Expiry is missing (this item tracks expiry)', 'expiry'));
      if (r.expiry && r.expiry < today) issues.push(err(`Expired on ${fmtDay(r.expiry)}. Leave this row out; expired stock can be added later as a stock adjustment`, 'expiry'));
      if (flags.trackSerial) {
        if (qty != null && !r.serials.length) issues.push(err(`Serial numbers are missing: this lens is tracked by serial number, so list all ${qty} serial number(s), separated by commas`, 'serials'));
        else if (qty != null && r.serials.length !== qty) issues.push(err(`${qty} unit(s) but ${r.serials.length} serial number(s); give one serial per unit`, 'serials'));
      } else if (r.serials.length) issues.push(err('This item does not track serial numbers: remove them, or turn on serial tracking for the item first', 'serials'));
      if (new Set(r.serials).size !== r.serials.length) issues.push(err('The same serial number is listed twice', 'serials'));
      for (const sn of r.serials) {
        const k = `${variantKey}|${sn}`;
        if (serialRow.has(k)) issues.push(err(`Serial ${sn} is also on row ${serialRow.get(k)}`, 'serials'));
        else serialRow.set(k, r.rowNo);
        if (variantId && serialInStock.has(`${variantId}|${sn}`)) issues.push(err(`Serial ${sn} is already in stock`, 'serials'));
      }
      const dk = `${variantKey}|${batchNo}|${loc.id ?? ''}`;
      if (dupKey.has(dk)) issues.push(err(`Same item, batch and location as row ${dupKey.get(dk)}`));
      else dupKey.set(dk, r.rowNo);

      // Cost: the file's cost (or value ÷ qty) for users who may set costs, else the item's purchase rate.
      const fileRate = r.cost ?? (r.value != null && qty ? round2(r.value / qty) : null);
      rate = ctx.canSeeCost ? fileRate : null;
      effRate = rate ?? flags.cost;
      const bk = `${variantKey}|${batchNo}`;
      const dbBatch = variantId ? batchOf.get(`${variantId}|${batchNo}`) : undefined;
      const had = dbBatch?.expiryDate ? dbBatch.expiryDate.toISOString().slice(0, 10) : null;
      if (dbBatch && had && r.expiry && had !== r.expiry) issues.push(err(`Batch ${batchNo} is already recorded with expiry ${fmtDay(had)}`, 'expiry'));
      const seenBatch = batchExpiry.get(bk);
      if (seenBatch && r.expiry && seenBatch.expiry && seenBatch.expiry !== r.expiry) issues.push(err(`Batch ${batchNo} has expiry ${fmtDay(seenBatch.expiry)} on row ${seenBatch.rowNo}`, 'expiry'));
      // A batch keeps the cost it was first received at; valuation uses that.
      const keptCost = dbBatch?.unitCost != null ? num(dbBatch.unitCost) : seenBatch?.cost;
      if (keptCost != null && Math.abs(keptCost - effRate) > 0.004) {
        if (ctx.canSeeCost) issues.push(warn(`Batch ${batchNo} is already valued at ${rupee(keptCost)} per unit; that cost stays`, 'cost'));
        effRate = keptCost;
      }
      if (!seenBatch) batchExpiry.set(bk, { expiry: r.expiry ?? had, rowNo: r.rowNo, cost: effRate });
      if (ctx.canSeeCost && fileRate == null && input.grid.mapping.cost == null && input.grid.mapping.value == null && effRate === 0) issues.push(warn('No cost: valued at ₹0', 'cost'));
      const fileMrp = r.item.mrp;
      if (res?.variantId && fileMrp != null && flags.mrp != null && Math.abs(fileMrp - flags.mrp) > 0.004) issues.push(warn(`MRP in the file (${rupee(fileMrp)}) differs from the item's MRP (${rupee(flags.mrp)}); MRP is kept per item, change it in Products if needed`, 'mrp'));
    }

    const hasError = issues.some((x) => x.level === 'error');
    if (r.skip) status = 'skip';
    else if (hasError || !flags) status = 'error';
    if (!r.skip && !hasError && !flags) issues.push(err('Item not found'));
    const value = qty != null && effRate != null ? round2(qty * effRate) : null;
    results.push({
      rowNo: r.rowNo, status, item: r.item.name || r.item.code || r.itemText, product, variant: powerText(r.item.power), matchedBy: res?.by ?? null,
      batchNo: batchNo || null, expiry: r.expiry, qty: r.qty, rate: ctx.canSeeCost ? effRate : null, value: ctx.canSeeCost ? value : null, serialCount: r.serials.length,
      location: loc.name, issues: r.skip ? [...issues.filter((x) => x.level === 'warning'), warn(r.skip)] : issues,
    });
    if ((status === 'ok') && variantId && qty) {
      lines.push({ rowNo: r.rowNo, variantId, batchNo: batchNo === NO_BATCH ? null : batchNo, expiryDate: r.expiry, mfgDate: r.mfgDate, serialNos: r.serials, qty, rate, locationId: loc.id, locationName: loc.name });
    }
  }

  // ---------------- totals ----------------
  const counted = results.filter((x) => x.status === 'ok' || x.status === 'new-item');
  const byLoc = new Map<string, { location: string; lines: number; units: number; value: number | null }>();
  for (const x of counted) {
    const b = byLoc.get(x.location ?? '') ?? { location: x.location ?? '', lines: 0, units: 0, value: ctx.canSeeCost ? 0 : null };
    b.lines++; b.units += x.qty ?? 0; if (b.value != null) b.value = round2(b.value + (x.value ?? 0));
    byLoc.set(x.location ?? '', b);
  }
  const products = new Set(counted.map((x) => x.product));
  return {
    rows: results, lines, itemPlan, previous, catalog: cat, unmatched, costHidden,
    canCreateItems: ctx.canCreateItems && input.grid.mapping.name != null,
    totals: {
      rows: results.length, lines: counted.length, units: counted.reduce((t, x) => t + (x.qty ?? 0), 0),
      value: ctx.canSeeCost ? round2(counted.reduce((t, x) => t + (x.value ?? 0), 0)) : null,
      items: products.size, newItems: itemPlan?.groups.filter((g) => g.create && !g.hasError).length ?? 0,
      errorRows: results.filter((x) => x.status === 'error').length, warningRows: results.filter((x) => x.issues.some((i) => i.level === 'warning') && x.status !== 'skip').length,
      skippedRows: results.filter((x) => x.status === 'skip').length, byLocation: [...byLoc.values()],
    },
  };
}

export const stockPreviewView = (p: StockPlan) => ({
  rows: p.rows, totals: p.totals, unmatched: p.unmatched, canCreateItems: p.canCreateItems, costHidden: p.costHidden,
  newItems: p.itemPlan ? p.itemPlan.rows.filter((r) => r.status === 'create').map((r) => ({ rowNo: r.rowNo, product: r.product, variant: r.variant })) : [],
  replaces: p.previous.grns.length ? { grns: p.previous.grns.map(({ createdAt: _c, ...g }) => g), blockers: p.previous.blockers } : null,
  canImport: p.totals.lines > 0 && !p.previous.blockers.length,
});

/** Carry out the import in the caller's transaction. */
export async function importStock(tx: Tx, input: StockImportInput, ctx: { actorId: string; ip?: string | null; canSeeCost: boolean; canCreateItems: boolean; skipErrors: boolean }) {
  if (input.asOn > istDateString()) throw new TRPCError({ code: 'BAD_REQUEST', message: 'The "as on" date cannot be in the future' });
  const plan = await planStock(tx, input, ctx);
  if (plan.previous.blockers.length) await undoPreviousImport(tx, plan.previous); // refuses, naming what was used
  if (plan.totals.errorRows && !ctx.skipErrors) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: `${plan.totals.errorRows} row(s) have problems. Fix them in the file, or choose to import only the rows without problems.` });
  }
  if (!plan.totals.lines) throw new TRPCError({ code: 'BAD_REQUEST', message: 'There is no stock to import (every row is empty, zero or has a problem)' });

  const items = plan.itemPlan ? await applyItems(tx, plan.itemPlan, { actorId: ctx.actorId, ip: ctx.ip, skipErrors: true }) : null;
  await undoPreviousImport(tx, plan.previous);

  // Re-read now that new items exist and the earlier import is gone; only rows that were fine are taken.
  const okRows = new Set(plan.rows.filter((r) => r.status === 'ok' || r.status === 'new-item').map((r) => r.rowNo));
  const fresh = plan.itemPlan || plan.previous.grns.length ? await planStock(tx, { ...input, createMissing: false }, ctx) : plan;
  const lost = fresh.rows.filter((r) => okRows.has(r.rowNo) && r.status !== 'ok');
  if (lost.length) throw new TRPCError({ code: 'CONFLICT', message: `Row ${lost[0]!.rowNo}: ${lost[0]!.issues.find((i) => i.level === 'error')?.message ?? 'changed since the preview'}` });
  const lines = fresh.lines.filter((l) => okRows.has(l.rowNo));

  const byLoc = new Map<string, PlannedLine[]>();
  for (const l of lines) byLoc.set(l.locationId ?? '', [...(byLoc.get(l.locationId ?? '') ?? []), l]);
  const grns: { id: string; number: string; units: number; location: string }[] = [];
  const note = `Opening stock imported${input.grid.fileName ? ` from ${input.grid.fileName}`.slice(0, 200) : ''}`;
  for (const [locId, ls] of byLoc) {
    const r = await createReceipt(tx, {
      kind: 'OPENING', supplierId: null, date: input.asOn, locationId: locId || undefined, note,
      lines: ls.map(({ rowNo: _r, locationId: _l, locationName: _n, ...l }) => l), actorId: ctx.actorId, canSetCost: ctx.canSeeCost, ip: ctx.ip,
    });
    grns.push({ id: r.id, number: r.number, units: r.units, location: ls[0]!.locationName });
    await logActivity(tx, {
      actorId: ctx.actorId, action: STOCK_IMPORT_ACTION, entityType: 'Grn', entityId: r.id, ip: ctx.ip,
      summary: `Opening stock as on ${fmtDay(input.asOn)} imported${input.grid.fileName ? ` from ${input.grid.fileName}` : ''}: ${r.number}, ${ls.length} line(s), ${r.units} unit(s)${plan.previous.grns.length ? `; replaces ${plan.previous.grns.map((g) => g.number).join(', ')}` : ''}`,
      after: {
        asOn: input.asOn, fileName: input.grid.fileName ?? null, mapping: mappingHeaders(input.grid.mapping, input.grid.headers), options: input.grid.options,
        replaced: plan.previous.grns.map((g) => g.number), itemsCreated: items?.createdCodes.slice(0, 300) ?? [],
      },
    });
  }
  return {
    grns: grns.map((g) => ({ id: g.id, number: g.number, units: g.units, location: g.location })),
    lines: lines.length, units: lines.reduce((t, l) => t + l.qty, 0),
    value: ctx.canSeeCost ? round2(fresh.rows.filter((r) => okRows.has(r.rowNo)).reduce((t, r) => t + (r.value ?? 0), 0)) : null,
    replaced: plan.previous.grns.map((g) => g.number),
    itemsCreated: items?.created ?? 0, powersCreated: items?.variantsCreated ?? 0,
    skippedRows: plan.rows.length - okRows.size,
  };
}
