import { TRPCError } from '@trpc/server';
import { can, type Principal } from '@kush/core';
import { z } from 'zod';
import {
  applyItems, buildTemplate, guessMapping, importStock, isAutoColumn, itemsPreviewView, parseUpload, planItemsImport, planStock, recentImports, rememberedMapping, stockPreviewView,
  MAX_COLS, MAX_ROWS, type FieldKey, type GridInput,
} from '../services/import';
import { anyPermissionProcedure, permissionProcedure, router } from '../trpc';

/**
 * Moving from Marg ERP / Busy / Tally: item master and batch-wise opening stock from Excel or CSV.
 * Upload → pick the header row → match columns → preview → import (one transaction).
 * Items need "Manage products"; stock needs "Manage stock" (the owner always may).
 */

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const FIELD_KEYS = [
  'name', 'code', 'model', 'category', 'brand', 'hsn', 'gst', 'unit', 'mrp', 'saleRate', 'purchaseRate', 'barcode', 'reorder', 'power', 'cylinder', 'lensType',
  'trackSerial', 'trackExpiry', 'trackBatch', 'batch', 'expiry', 'mfgDate', 'qty', 'cost', 'value', 'serials', 'location',
] as const satisfies readonly FieldKey[];

const kindInput = z.enum(['items', 'stock']);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date');

const gridInput = z.object({
  headers: z.array(z.string().max(500)).max(MAX_COLS),
  rows: z.array(z.array(z.string().max(5000)).max(MAX_COLS)).min(1, 'The sheet has no rows below the header').max(MAX_ROWS),
  firstRowNo: z.number().int().min(1),
  mapping: z.partialRecord(z.enum(FIELD_KEYS), z.number().int().min(0).max(MAX_COLS).nullable()),
  fileName: z.string().trim().max(200).nullable().optional(),
  options: z.object({ powerInName: z.boolean().optional(), fillDown: z.boolean().optional(), batchUnderItem: z.boolean().optional() }).default({}),
});

const stockInput = z.object({
  grid: gridInput,
  asOn: isoDate,
  locationId: z.string().min(1).nullable().optional(),
  createMissing: z.boolean().default(false),
});

const seeCost = (u: Principal) => can(u, 'VIEW_PRICES_MARGINS');
const bad = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message });
const LONG_TX = { timeout: 600_000, maxWait: 20_000 };

function checkMapping(kind: 'items' | 'stock', g: GridInput) {
  // Columns Excel works out ("Value at cost (auto)") are never read.
  for (const [k, i] of Object.entries(g.mapping)) if (i != null && isAutoColumn(g.headers[i])) delete g.mapping[k as FieldKey];
  const used = Object.entries(g.mapping).filter(([, i]) => i != null) as [FieldKey, number][];
  const cols = used.map(([, i]) => i);
  if (new Set(cols).size !== cols.length) throw bad('One column is matched to two fields; each column can be used once');
  if (kind === 'items' && g.mapping.name == null) throw bad('Choose the column that holds the item name');
  if (kind === 'stock') {
    if (g.mapping.name == null && g.mapping.code == null && g.mapping.barcode == null) throw bad('Choose the column with the item name or code');
    if (g.mapping.qty == null) throw bad('Choose the column that holds the quantity');
  }
}

function checkKind(user: Principal, kind: 'items' | 'stock') {
  const p = kind === 'items' ? 'MANAGE_PRODUCTS' : 'MANAGE_STOCK';
  if (!can(user, p)) throw new TRPCError({ code: 'FORBIDDEN', message: `Missing permission: ${p}` });
}

const anyImport = anyPermissionProcedure('MANAGE_PRODUCTS', 'MANAGE_STOCK');

export const importsRouter = router({
  /** Read an uploaded .xlsx / .csv (base64) and guess the header row and columns. Nothing is saved. */
  parse: anyImport
    .input(z.object({ kind: kindInput, fileName: z.string().trim().max(200).optional(), fileBase64: z.string().min(4).max(Math.ceil((MAX_FILE_BYTES * 4) / 3) + 16), sheet: z.string().max(200).nullable().optional() }))
    .mutation(async ({ ctx, input }) => {
      checkKind(ctx.user, input.kind);
      const buf = Buffer.from(input.fileBase64.replace(/^data:[^,]*,/, ''), 'base64');
      if (buf.length > MAX_FILE_BYTES) throw bad('The file must be under 5 MB');
      return parseUpload(ctx.db, input.kind, buf, input.sheet);
    }),

  /** Guess the columns again for another header row (the remembered mapping wins where it fits). */
  guess: anyImport.input(z.object({ kind: kindInput, headers: z.array(z.string().max(500)).max(MAX_COLS) })).mutation(async ({ ctx, input }) => {
    checkKind(ctx.user, input.kind);
    return guessMapping(input.kind, input.headers, await rememberedMapping(ctx.db, input.kind));
  }),

  /** Blank template (Items and/or Opening Stock sheets plus "How to fill"), as base64 .xlsx. */
  template: anyImport.input(z.object({ kind: z.enum(['items', 'stock', 'both']) })).query(async ({ input }) => {
    const t = await buildTemplate(input.kind);
    return { fileName: t.fileName, base64: t.body.toString('base64') };
  }),

  recent: anyImport.input(z.object({ kind: kindInput })).query(({ ctx, input }) => {
    checkKind(ctx.user, input.kind);
    return recentImports(ctx.db, input.kind);
  }),

  // ---------------- item master ----------------
  previewItems: permissionProcedure('MANAGE_PRODUCTS').input(gridInput).mutation(async ({ ctx, input }) => {
    checkMapping('items', input);
    return { ...itemsPreviewView(await planItemsImport(ctx.db, input, { canSeeCost: seeCost(ctx.user) })), costHidden: !seeCost(ctx.user) && input.mapping.purchaseRate != null };
  }),

  importItems: permissionProcedure('MANAGE_PRODUCTS').input(gridInput.extend({ skipErrors: z.boolean().default(false) })).mutation(async ({ ctx, input }) => {
    const { skipErrors, ...grid } = input;
    checkMapping('items', grid);
    return ctx.db.$transaction(async (tx) => {
      const plan = await planItemsImport(tx, grid, { canSeeCost: seeCost(ctx.user) });
      const r = await applyItems(tx, plan, { actorId: ctx.user.id, ip: ctx.ip, skipErrors, log: { fileName: grid.fileName, grid } });
      const { createdIds: _i, createdCodes: _c, ...rest } = r;
      return rest;
    }, LONG_TX);
  }),

  // ---------------- batch-wise opening stock ----------------
  previewStock: permissionProcedure('MANAGE_STOCK').input(stockInput).mutation(async ({ ctx, input }) => {
    checkMapping('stock', input.grid);
    const plan = await planStock(ctx.db, { ...input, locationId: input.locationId ?? null }, { canSeeCost: seeCost(ctx.user), canCreateItems: can(ctx.user, 'MANAGE_PRODUCTS') });
    return stockPreviewView(plan);
  }),

  importStock: permissionProcedure('MANAGE_STOCK').input(stockInput.extend({ skipErrors: z.boolean().default(false) })).mutation(async ({ ctx, input }) => {
    const { skipErrors, ...rest } = input;
    checkMapping('stock', rest.grid);
    if (rest.createMissing && !can(ctx.user, 'MANAGE_PRODUCTS')) throw new TRPCError({ code: 'FORBIDDEN', message: 'Creating items needs the "Manage products" permission' });
    return ctx.db.$transaction((tx) => importStock(tx, { ...rest, locationId: rest.locationId ?? null }, {
      actorId: ctx.user.id, ip: ctx.ip, canSeeCost: seeCost(ctx.user), canCreateItems: can(ctx.user, 'MANAGE_PRODUCTS'), skipErrors,
    }), LONG_TX);
  }),
});
