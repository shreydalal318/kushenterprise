import { TRPCError } from '@trpc/server';
import { Prisma, type Db, type Tx } from '@kush/db';
import { dayToDate, isoDay } from '../num';

/**
 * Re-importing opening stock for the same date replaces what an earlier import of that date
 * created for the same items, and only that: stock entered by hand, other dates and items that are
 * not in the new file (e.g. a second file of the same date) are left alone. It is refused, with the
 * reason, once any of that stock has been used (sold, returned, adjusted or reserved).
 */

export const STOCK_IMPORT_ACTION = 'import.stock';

export interface PreviousImport {
  /** Earlier import GRNs of the date that hold stock of these items (units/lines: only those items). */
  grns: { id: string; number: string; date: string; createdAt: Date; units: number; lines: number; whole: boolean }[];
  lines: { grnId: string; variantId: string; batchId: string | null; locationId: string; qty: number; serialNos: string[] }[];
  variantIds: string[];
  /** Why the earlier import cannot be replaced (empty when it can). */
  blockers: string[];
  /** Batches that only those lines touched: they disappear with them. */
  ownedBatchIds: Set<string>;
  /** "batchId|serial" of the serial units those lines put in stock. */
  serialKeys: Set<string>;
}

const WHAT: Record<string, string> = { SALE: 'sold', PURCHASE_RETURN: 'returned to the supplier', ADJUSTMENT: 'adjusted out', TRANSFER_OUT: 'transferred out' };
const EMPTY = (): PreviousImport => ({ grns: [], lines: [], variantIds: [], blockers: [], ownedBatchIds: new Set(), serialKeys: new Set() });

export async function findPreviousImport(db: Db, asOn: string, productIds: string[]): Promise<PreviousImport> {
  if (!productIds.length) return EMPTY();
  const logs = await db.activityLog.findMany({ where: { action: STOCK_IMPORT_ACTION, entityType: 'Grn' }, select: { entityId: true } });
  if (!logs.length) return EMPTY();
  const grns = await db.grn.findMany({
    where: { id: { in: [...new Set(logs.map((l) => l.entityId))] }, isOpening: true, date: dayToDate(asOn)! },
    orderBy: { createdAt: 'asc' },
    include: {
      lines: { select: { grnId: true, variantId: true, batchId: true, locationId: true, qty: true, serialNos: true, variant: { select: { productId: true } } } },
      _count: { select: { purchaseBills: true } },
    },
  });
  const wanted = new Set(productIds);
  const hit = grns.map((g) => ({ g, lines: g.lines.filter((l) => wanted.has(l.variant.productId)) })).filter((x) => x.lines.length);
  if (!hit.length) return EMPTY();
  const grnIds = new Set(hit.map((x) => x.g.id));
  const lines = hit.flatMap((x) => x.lines.map(({ variant: _v, ...l }) => l));
  const variantIds = [...new Set(lines.map((l) => l.variantId))];
  const batchIds = [...new Set(lines.map((l) => l.batchId).filter((b): b is string => !!b))];
  const since = hit[0]!.g.createdAt;
  const blockers: string[] = [];
  for (const { g } of hit) if (g._count.purchaseBills) blockers.push(`${g.number} has a purchase bill linked to it`);

  const moves = await db.stockMovement.findMany({
    where: { batchId: { in: batchIds } },
    select: { batchId: true, qty: true, type: true, refType: true, refId: true, reason: true, createdAt: true, batch: { select: { batchNo: true } }, variant: { select: { label: true, product: { select: { name: true } } } } },
    orderBy: { createdAt: 'asc' },
  });
  // A sale whose invoice was cancelled put the stock back; it does not count as used.
  const cancelled = new Set(moves.filter((m) => m.type === 'INVOICE_CANCEL').map((m) => `${m.refId}|${m.batchId}`));
  const outs = moves.filter((m) => m.qty < 0 && m.createdAt >= since && !(m.type === 'SALE' && cancelled.has(`${m.refId}|${m.batchId}`)));
  if (outs.length) {
    const invoiceIds = outs.filter((m) => m.refType === 'Invoice' && m.refId).map((m) => m.refId!);
    const returnIds = outs.filter((m) => m.refType && /return/i.test(m.refType) && m.refId).map((m) => m.refId!);
    const [invoices, returns] = await Promise.all([
      invoiceIds.length ? db.invoice.findMany({ where: { id: { in: invoiceIds } }, select: { id: true, number: true } }) : [],
      returnIds.length ? db.supplierReturn.findMany({ where: { id: { in: returnIds } }, select: { id: true, number: true } }) : [],
    ]);
    const docNo = new Map([...invoices, ...returns].map((d) => [d.id, d.number]));
    for (const m of outs.slice(0, 15)) {
      const ref = m.refId && docNo.get(m.refId) ? ` on ${docNo.get(m.refId)}` : m.reason ? ` (${m.reason.toLowerCase()})` : '';
      blockers.push(`${m.variant.product.name}${m.variant.label ? ` ${m.variant.label}` : ''}, batch ${m.batch.batchNo}: ${-m.qty} ${WHAT[m.type] ?? m.type.toLowerCase()}${ref} on ${isoDay(m.createdAt)}`);
    }
    if (outs.length > 15) blockers.push(`…and ${outs.length - 15} more`);
  }
  const reserved = await db.stockBalance.findMany({ where: { batchId: { in: batchIds }, reserved: { gt: 0 } }, select: { reserved: true, batch: { select: { batchNo: true } }, variant: { select: { label: true, product: { select: { name: true } } } } } });
  for (const r of reserved) blockers.push(`${r.variant.product.name}${r.variant.label ? ` ${r.variant.label}` : ''}, batch ${r.batch.batchNo}: ${r.reserved} reserved for orders`);

  const shared = new Set(moves.filter((m) => !(m.refType === 'Grn' && m.refId && grnIds.has(m.refId))).map((m) => m.batchId));
  const otherLines = await db.grnLine.findMany({ where: { batchId: { in: batchIds }, grnId: { notIn: [...grnIds] } }, select: { batchId: true } });
  for (const l of otherLines) if (l.batchId) shared.add(l.batchId);
  return {
    grns: hit.map(({ g, lines: ls }) => ({ id: g.id, number: g.number, date: isoDay(g.date)!, createdAt: g.createdAt, units: ls.reduce((t, l) => t + l.qty, 0), lines: ls.length, whole: ls.length === g.lines.length })),
    lines,
    variantIds,
    blockers,
    ownedBatchIds: new Set(batchIds.filter((b) => !shared.has(b))),
    serialKeys: new Set(lines.flatMap((l) => l.serialNos.map((s) => `${l.batchId}|${s}`))),
  };
}

/** Remove those lines of the earlier import: movements, balances, serial units, GRN lines, and batches only they used. */
export async function undoPreviousImport(tx: Tx, prev: PreviousImport) {
  if (!prev.grns.length) return;
  if (prev.blockers.length) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: `Opening stock of these items for this date was already imported (${prev.grns.map((g) => g.number).join(', ')}) and some of it has been used, so it cannot be replaced: ${prev.blockers.join('; ')}. Record the difference as a stock adjustment instead.` });
  }
  const grnIds = prev.grns.map((g) => g.id);
  await tx.$queryRaw`SELECT "id" FROM "Grn" WHERE "id" IN (${Prisma.join(grnIds)}) FOR UPDATE`;
  const agg = new Map<string, { variantId: string; batchId: string; locationId: string; qty: number }>();
  for (const l of prev.lines) {
    if (!l.batchId) continue;
    const k = `${l.variantId}|${l.batchId}|${l.locationId}`;
    const cur = agg.get(k) ?? { variantId: l.variantId, batchId: l.batchId, locationId: l.locationId, qty: 0 };
    cur.qty += l.qty;
    agg.set(k, cur);
  }
  for (const a of agg.values()) {
    const rows = await tx.$queryRaw<{ qty: number; reserved: number }[]>`
      UPDATE "StockBalance" SET "qty" = "qty" - ${a.qty}, "updatedAt" = now()
      WHERE "variantId" = ${a.variantId} AND "batchId" = ${a.batchId} AND "locationId" = ${a.locationId}
      RETURNING "qty", "reserved"`;
    const r = rows[0];
    if (!r || r.qty < 0 || r.qty < r.reserved) throw new TRPCError({ code: 'CONFLICT', message: 'Stock from the earlier import has changed since the preview; open the preview again' });
  }
  await tx.stockMovement.deleteMany({ where: { refType: 'Grn', refId: { in: grnIds }, variantId: { in: prev.variantIds } } });
  for (const l of prev.lines) {
    if (l.batchId && l.serialNos.length) await tx.serialUnit.deleteMany({ where: { batchId: l.batchId, serialNo: { in: l.serialNos }, status: 'IN_STOCK' } });
  }
  await tx.grnLine.deleteMany({ where: { grnId: { in: grnIds }, variantId: { in: prev.variantIds } } });
  await tx.grn.deleteMany({ where: { id: { in: grnIds }, lines: { none: {} } } });
  for (const batchId of prev.ownedBatchIds) {
    const [m, g, s, r, inv, cn] = await Promise.all([
      tx.stockMovement.count({ where: { batchId } }), tx.grnLine.count({ where: { batchId } }), tx.serialUnit.count({ where: { batchId } }),
      tx.supplierReturnLine.count({ where: { batchId } }), tx.invoiceLine.count({ where: { batchId } }), tx.creditNoteLine.count({ where: { batchId } }),
    ]);
    if (m + g + s + r + inv + cn) continue;
    await tx.stockBalance.deleteMany({ where: { batchId, qty: 0, reserved: 0 } });
    if (!(await tx.stockBalance.count({ where: { batchId } }))) await tx.batch.delete({ where: { id: batchId } });
  }
}
