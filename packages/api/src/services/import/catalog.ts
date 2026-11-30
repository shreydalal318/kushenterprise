import { normalizeGtin, type LensType } from '@kush/core';
import type { Db } from '@kush/db';
import { num, numOrNull } from '../num';
import { getSettings } from '../settings';
import { normName, powerKey, type Power } from './values';

/** What the importers need to know about the existing catalogue, loaded once per preview/import. */

export interface ProductLite {
  id: string; code: string; name: string; model: string | null; isLens: boolean; lensType: LensType | null;
  categoryId: string; brandId: string | null; hsnCode: string; gstRate: number; unit: string;
  mrp: number; defaultRate: number; purchaseCost: number; reorderLevel: number | null;
  trackBatch: boolean; trackExpiry: boolean; trackSerial: boolean; isActive: boolean;
}

export interface VariantLite {
  id: string; productId: string; sku: string; label: string | null; powerSph: number | null; cylinder: number | null; addPower: number | null;
  gtin: string | null; barcode: string; mrp: number | null; purchaseCost: number | null; reorderLevel: number | null; isActive: boolean; aliases: string[];
}

export type MatchedBy = 'code' | 'barcode' | 'name';
export type Match = { productId: string; by: MatchedBy; variantId?: string } | { ambiguous: string } | null;

export interface Catalog {
  products: Map<string, ProductLite>;
  byCode: Map<string, string>;
  byName: Map<string, string[]>;
  byModel: Map<string, string[]>;
  variants: Map<string, VariantLite[]>;
  /** Any code in the file that already identifies a variant: our barcode, its GTIN or a linked code. */
  codeOwner: Map<string, { productId: string; variantId: string }>;
  categories: Map<string, { id: string; name: string }>;
  brands: Map<string, { id: string; name: string }>;
  locations: Map<string, { id: string; name: string }>;
  /** Codes of deleted products: still unique in the database, so a new item cannot take them. */
  takenCodes: Set<string>;
  gstRates: number[];
  units: string[];
  defaultReorderLevel: number;
}

const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };

export async function loadCatalog(db: Db, barcodes: string[]): Promise<Catalog> {
  const [settings, products, categories, brands, locations] = await Promise.all([
    getSettings(db),
    db.product.findMany({
      select: {
        id: true, code: true, name: true, model: true, isLens: true, lensType: true, categoryId: true, brandId: true, hsnCode: true, gstRate: true, unit: true,
        mrp: true, defaultRate: true, purchaseCost: true, reorderLevel: true, trackBatch: true, trackExpiry: true, trackSerial: true, isActive: true, deletedAt: true,
      },
    }),
    db.category.findMany({ select: { id: true, name: true } }),
    db.brand.findMany({ select: { id: true, name: true } }),
    db.location.findMany({ select: { id: true, name: true } }),
  ]);
  const cat: Catalog = {
    products: new Map(), byCode: new Map(), byName: new Map(), byModel: new Map(), variants: new Map(), codeOwner: new Map(),
    categories: new Map(categories.map((c) => [normName(c.name), c])),
    brands: new Map(brands.map((b) => [normName(b.name), b])),
    locations: new Map(locations.map((l) => [normName(l.name), l])),
    takenCodes: new Set(),
    gstRates: settings.gstRates.map(Number),
    units: settings.units,
    defaultReorderLevel: settings.defaultReorderLevel,
  };
  for (const { deletedAt, ...p } of products) {
    if (deletedAt) { cat.takenCodes.add(p.code.toUpperCase()); continue; }
    const lite: ProductLite = { ...p, gstRate: num(p.gstRate), mrp: num(p.mrp), defaultRate: num(p.defaultRate), purchaseCost: num(p.purchaseCost), lensType: p.lensType as LensType | null };
    cat.products.set(p.id, lite);
    cat.byCode.set(p.code.toUpperCase(), p.id);
    push(cat.byName, normName(p.name), p.id);
    if (p.model) push(cat.byModel, normName(p.model), p.id);
  }
  await lookupCodes(db, cat, barcodes);
  return cat;
}

/** Find which variants already own the barcodes listed in the file. */
async function lookupCodes(db: Db, cat: Catalog, codes: string[]) {
  const raw = [...new Set(codes.map((c) => c.trim()).filter(Boolean))];
  if (!raw.length) return;
  const gtins = [...new Set(raw.map((c) => normalizeGtin(c)).filter((g): g is string => !!g))];
  const [variants, aliases] = await Promise.all([
    db.productVariant.findMany({ where: { deletedAt: null, OR: [{ barcode: { in: raw.map((c) => c.toUpperCase()) } }, ...(gtins.length ? [{ gtin: { in: gtins } }] : [])] }, select: { id: true, productId: true, barcode: true, gtin: true } }),
    db.barcodeAlias.findMany({ where: { code: { in: raw } }, select: { code: true, variant: { select: { id: true, productId: true } } } }),
  ]);
  for (const v of variants) {
    cat.codeOwner.set(v.barcode, { productId: v.productId, variantId: v.id });
    if (v.gtin) cat.codeOwner.set(v.gtin, { productId: v.productId, variantId: v.id });
  }
  for (const a of aliases) cat.codeOwner.set(a.code, { productId: a.variant.productId, variantId: a.variant.id });
}

/** The variant (if any) a barcode from the file already belongs to. */
export function barcodeOwner(cat: Catalog, code: string) {
  const t = code.trim();
  return cat.codeOwner.get(t) ?? cat.codeOwner.get(t.toUpperCase()) ?? (normalizeGtin(t) ? cat.codeOwner.get(normalizeGtin(t)!) : undefined);
}

export async function loadVariants(db: Db, cat: Catalog, productIds: string[]) {
  const ids = [...new Set(productIds)].filter((id) => !cat.variants.has(id));
  if (!ids.length) return;
  const rows = await db.productVariant.findMany({
    where: { productId: { in: ids }, deletedAt: null },
    orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }],
    select: { id: true, productId: true, sku: true, label: true, powerSph: true, cylinder: true, addPower: true, gtin: true, barcode: true, mrp: true, purchaseCost: true, reorderLevel: true, isActive: true, aliases: { select: { code: true } } },
  });
  for (const id of ids) cat.variants.set(id, []);
  for (const v of rows) {
    cat.variants.get(v.productId)!.push({
      ...v, powerSph: numOrNull(v.powerSph), cylinder: numOrNull(v.cylinder), addPower: numOrNull(v.addPower),
      mrp: numOrNull(v.mrp), purchaseCost: numOrNull(v.purchaseCost), aliases: v.aliases.map((a) => a.code),
    });
  }
}

/** Match an item: by code, then barcode, then exact name (then exact model). */
export function matchProduct(cat: Catalog, q: { codes: string[]; barcodes: string[]; name: string; model?: string | null }): Match {
  for (const c of q.codes) {
    const id = cat.byCode.get(c.toUpperCase());
    if (id) return { productId: id, by: 'code' };
  }
  for (const b of q.barcodes) {
    const o = barcodeOwner(cat, b);
    if (o) return { productId: o.productId, by: 'barcode', variantId: o.variantId };
  }
  for (const [map, what] of [[cat.byName, 'name'], [cat.byModel, 'model']] as const) {
    for (const n of [q.name, q.model]) {
      if (!n) continue;
      const ids = map.get(normName(n));
      if (ids?.length === 1) return { productId: ids[0]!, by: 'name' };
      if (ids && ids.length > 1) return { ambiguous: `${ids.length} items have the ${what} "${n}"; add the item code column so the right one is used` };
    }
  }
  return null;
}

export const findVariantByPower = (vs: VariantLite[], p: Power | null) => {
  const k = powerKey(p);
  return vs.find((v) => v.isActive && powerKey(v) === k) ?? vs.find((v) => powerKey(v) === k);
};

export const productLabel = (p: { code: string; name: string }) => `${p.code} · ${p.name}`;
