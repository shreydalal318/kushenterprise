import type { Db } from '@kush/db';
import { fieldsFor, guessHeaderRow, guessMapping, type FieldKey, type ImportKind } from './fields';
import { readSpreadsheet } from './read';
import { STOCK_IMPORT_ACTION } from './replace';

export { fieldsFor, guessMapping, isAutoColumn, type FieldKey, type ImportKind, type Mapping } from './fields';
export { readSpreadsheet, MAX_COLS, MAX_ROWS } from './read';
export { applyItems, itemsPreviewView, planItemsImport } from './items';
export { importStock, planStock, stockPreviewView } from './stock';
export { buildTemplate } from './templates';
export type { GridInput, ImportOptions } from './rows';

export const ITEMS_IMPORT_ACTION = 'import.items';
const actionFor = (kind: ImportKind) => (kind === 'items' ? ITEMS_IMPORT_ACTION : STOCK_IMPORT_ACTION);

/** The column headers used by the last import of this kind (kept in its audit entry). */
export async function rememberedMapping(db: Db, kind: ImportKind): Promise<Partial<Record<FieldKey, string>> | null> {
  const logs = await db.activityLog.findMany({ where: { action: actionFor(kind) }, orderBy: { createdAt: 'desc' }, take: 5, select: { after: true } });
  for (const l of logs) {
    const m = (l.after as { mapping?: unknown } | null)?.mapping;
    if (m && typeof m === 'object' && Object.keys(m).length) return m as Partial<Record<FieldKey, string>>;
  }
  return null;
}

export const fieldsView = (kind: ImportKind) => fieldsFor(kind).map(({ aliases: _a, ...f }) => f);

const HELP_SHEET = /^(how to|instructions?|read ?me|help|notes?|start here)\b/i;
const KIND_SHEET: Record<ImportKind, RegExp> = { items: /\b(items?|item master|products?|masters?)\b/i, stock: /\b(opening stock|stock|batch(es)?|inventory)\b/i };

/**
 * Read an uploaded file: its sheets, the chosen sheet's cells, and a first guess at header row and
 * columns. In a workbook with both an "Items" and an "Opening Stock" sheet the one for this import
 * is chosen; instruction sheets ("How to fill") are never chosen by themselves.
 */
export async function parseUpload(db: Db, kind: ImportKind, file: Buffer, sheetName?: string | null) {
  const sheets = await readSpreadsheet(file);
  const own = new Set(fieldsFor(kind).filter((f) => !f.forNewItems).map((f) => f.key));
  const scored = sheets.map((s) => {
    const h = guessHeaderRow(kind, s.rows);
    const mapped = Object.keys(guessMapping(kind, s.rows[h] ?? []).mapping) as FieldKey[];
    const score = HELP_SHEET.test(s.name) ? -1 : (KIND_SHEET[kind].test(s.name) ? 1000 : 0) + mapped.filter((k) => own.has(k)).length;
    return { s, h, score };
  });
  const chosen = scored.find((x) => x.s.name === sheetName) ?? [...scored].sort((a, b) => b.score - a.score)[0]!;
  const remembered = await rememberedMapping(db, kind);
  const { mapping, source } = guessMapping(kind, chosen.s.rows[chosen.h] ?? [], remembered);
  return {
    sheets: sheets.map((s) => ({ name: s.name, rows: s.rows.length })),
    sheet: chosen.s.name,
    rows: chosen.s.rows,
    headerRow: chosen.h,
    mapping,
    source,
    remembered: !!remembered,
    fields: fieldsView(kind),
  };
}

/** Recent imports of this kind, from the audit trail. */
export async function recentImports(db: Db, kind: ImportKind) {
  const logs = await db.activityLog.findMany({
    where: { action: actionFor(kind) }, orderBy: { createdAt: 'desc' }, take: 10,
    select: { id: true, entityId: true, summary: true, createdAt: true, actor: { select: { name: true } } },
  });
  return logs.map((l) => ({ id: l.id, grnId: kind === 'stock' ? l.entityId : null, summary: l.summary, at: l.createdAt, by: l.actor?.name ?? '' }));
}
