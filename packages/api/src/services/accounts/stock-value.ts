/**
 * Stock value as on a date: Tally's "integrated accounts and inventory", where Opening Stock and Closing
 * Stock in the Profit & Loss and the Balance Sheet come from the stock register, not from a ledger.
 *
 * Method (kept identical to the stock screens' value at cost, so "as on today" equals the dashboard figure):
 *  1. Quantity of each batch as on the date = the sum of its stock movements dated on or before it.
 *     A movement takes its document's date (GRN / opening stock entry, tax invoice, credit note, return to
 *     supplier); adjustments and transfers take the day (IST) they were entered. The reversal posted when an
 *     invoice is cancelled carries the invoice's date, so a cancelled invoice never moved stock in any period,
 *     just as its voucher drops out of every balance. Opening stock (OPENING movements) counts from the books
 *     start date even when it was keyed in later, because it was there when the books began.
 *  2. Value = quantity × unit cost, the same cost the stock screens use (costOf): the batch's landed cost
 *     (the GRN rate, which is also the cost on the receipt's movement), else the variant's purchase cost,
 *     else the product's purchase cost.
 *  3. A batch whose movements net below zero on that date (a back-dated sale entered before its receipt)
 *     counts as nothing rather than a negative value.
 */
import { addDays, round2 } from '@kush/core';
import type { Db } from '@kush/db';
import { isoDay } from '../num';
import { getSettings } from '../settings';
import { costOf } from '../stock';

export interface StockValueAsOf {
  asOf: string;
  value: number;
  units: number;
  /** Per variant: units and value (for drill-down and tests). */
  items: { variantId: string; units: number; value: number }[];
}

/** The day before the books start: opening stock is valued as on this day. */
export async function openingStockDay(db: Db, booksFrom?: string | null) {
  const from = booksFrom ?? isoDay((await getSettings(db)).booksFrom);
  return from ? addDays(from, -1) : null;
}

export async function stockValueAsOf(db: Db, asOf: string, opts: { variantIds?: string[]; booksFrom?: string | null } = {}): Promise<StockValueAsOf> {
  const booksFrom = opts.booksFrom !== undefined ? opts.booksFrom : isoDay((await getSettings(db)).booksFrom);
  const openingDay = booksFrom ? addDays(booksFrom, -1) : '9999-12-31';
  const onlyVariants = opts.variantIds?.length ? opts.variantIds : null;
  const rows = await db.$queryRawUnsafe<{ variantId: string; batchId: string; qty: number }[]>(
    `SELECT m."variantId", m."batchId", SUM(m."qty")::int AS qty
       FROM "StockMovement" m
       LEFT JOIN "Grn" g ON m."refType" = 'Grn' AND g."id" = m."refId"
       LEFT JOIN "Invoice" i ON m."refType" = 'Invoice' AND i."id" = m."refId"
       LEFT JOIN "CreditNote" c ON m."refType" = 'CreditNote' AND c."id" = m."refId"
       LEFT JOIN "SupplierReturn" r ON m."refType" = 'SupplierReturn' AND r."id" = m."refId"
      WHERE (CASE
               WHEN m."type" = 'OPENING' THEN LEAST(COALESCE(g."date", (m."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date), $2::date)
               ELSE COALESCE(g."date", i."date", c."date", r."date", (m."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date)
             END) <= $1::date
        ${onlyVariants ? `AND m."variantId" = ANY($3::text[])` : ''}
      GROUP BY m."variantId", m."batchId"`,
    asOf, openingDay, ...(onlyVariants ? [onlyVariants] : []),
  );
  const held = rows.filter((r) => r.qty > 0);
  const batches = held.length
    ? await db.batch.findMany({
      where: { id: { in: held.map((r) => r.batchId) } },
      select: { id: true, unitCost: true, variant: { select: { purchaseCost: true, product: { select: { purchaseCost: true } } } } },
    })
    : [];
  const byId = new Map(batches.map((b) => [b.id, b]));
  const items = new Map<string, { variantId: string; units: number; value: number }>();
  let value = 0;
  let units = 0;
  for (const r of held) {
    const b = byId.get(r.batchId);
    if (!b) continue;
    const v = r.qty * costOf(b, b.variant);
    value += v;
    units += r.qty;
    const cur = items.get(r.variantId) ?? { variantId: r.variantId, units: 0, value: 0 };
    cur.units += r.qty;
    cur.value += v;
    items.set(r.variantId, cur);
  }
  return { asOf, value: round2(value), units, items: [...items.values()].map((i) => ({ ...i, value: round2(i.value) })) };
}
