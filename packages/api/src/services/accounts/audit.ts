/**
 * Controls: the period lock (owner) and the accounting audit trail — every change to the books with
 * who, when and the values before → after, read from the activity log.
 */
import { TRPCError } from '@trpc/server';
import { istDateString, tallyDate } from '@kush/core';
import type { Db, Prisma, Tx } from '@kush/db';
import { logActivity } from '../activity';
import { dayToDate, isoDay } from '../num';
import { getSettings } from '../settings';

/** Lock the books up to a date (nothing on or before it can be entered, changed or cancelled), or clear the lock. */
export async function setBooksLock(tx: Tx, date: string | null, actor: { id: string }, ip?: string | null) {
  const s = await getSettings(tx);
  const current = isoDay(s.booksLockedUntil);
  if (date && date > istDateString()) throw new TRPCError({ code: 'BAD_REQUEST', message: "The books can't be locked beyond today" });
  if (current === date) return { lockedUntil: date };
  await tx.companySettings.update({ where: { id: 'company' }, data: { booksLockedUntil: dayToDate(date) } });
  const summary = !date ? `Books unlocked (were locked up to ${tallyDate(current)})`
    : !current ? `Books locked up to ${tallyDate(date)}`
    : date > current ? `Books lock moved forward from ${tallyDate(current)} to ${tallyDate(date)}`
    : `Books lock moved back from ${tallyDate(current)} to ${tallyDate(date)} (reopened ${tallyDate(date)} onwards)`;
  await logActivity(tx, { actorId: actor.id, action: 'books.lock', entityType: 'CompanySettings', entityId: 'company', ip, summary, before: { booksLockedUntil: current }, after: { booksLockedUntil: date } });
  return { lockedUntil: date };
}

/** Accounting events, by area. */
export const AUDIT_AREAS = {
  CONTROLS: { label: 'Books start, lock & imports', prefixes: ['books.', 'accounts.'] },
  LEDGERS: { label: 'Ledgers & opening balances', prefixes: ['ledger.'] },
  VOUCHERS: { label: 'Vouchers', prefixes: ['voucher.'] },
  SALES: { label: 'Invoices, credit notes, receipts', prefixes: ['invoice.', 'credit_note.', 'payment.'] },
  PURCHASES: { label: 'Purchase bills, payments, returns', prefixes: ['purchase_bill.', 'supplier_payment.', 'stock.supplier_return', 'debit_note.'] },
  BANK: { label: 'Bank reconciliation', prefixes: ['bank.'] },
} as const;
export type AuditArea = keyof typeof AUDIT_AREAS;
const ALL_PREFIXES = Object.values(AUDIT_AREAS).flatMap((a) => [...a.prefixes]);

/** Before / after as rows of changed fields; nested objects are spread one level ("openings.Cash"). */
export function changeRows(before: unknown, after: unknown): { field: string; before: unknown; after: unknown }[] {
  const flat = (v: unknown): Record<string, unknown> => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v === undefined || v === null ? {} : { value: v };
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length <= 400) {
        for (const [k2, y] of Object.entries(x as Record<string, unknown>)) out[`${k}.${k2}`] = y;
        if (!Object.keys(x).length) out[k] = '';
      } else out[k] = x;
    }
    return out;
  };
  const b = flat(before);
  const a = flat(after);
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => !/^(mapping|headers)\b/.test(k));
  return keys.filter((k) => JSON.stringify(b[k] ?? null) !== JSON.stringify(a[k] ?? null)).map((k) => ({ field: k, before: b[k] ?? null, after: a[k] ?? null }));
}

export interface AuditListInput { area?: AuditArea | null; actorId?: string | null; from?: string | null; to?: string | null; q?: string | null; cursor?: string | null; limit?: number }

export async function auditList(db: Db, input: AuditListInput) {
  const limit = input.limit ?? 50;
  const prefixes = input.area ? [...AUDIT_AREAS[input.area].prefixes] : ALL_PREFIXES;
  const where: Prisma.ActivityLogWhereInput = {
    OR: prefixes.map((p) => ({ action: { startsWith: p } })),
    ...(input.actorId ? { actorId: input.actorId } : {}),
    ...(input.from || input.to ? { createdAt: { ...(input.from ? { gte: new Date(`${input.from}T00:00:00+05:30`) } : {}), ...(input.to ? { lte: new Date(`${input.to}T23:59:59.999+05:30`) } : {}) } } : {}),
    ...(input.q ? { summary: { contains: input.q, mode: 'insensitive' } } : {}),
  };
  const rows = await db.activityLog.findMany({
    where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    include: { actor: { select: { id: true, name: true } } },
  });
  const more = rows.length > limit;
  const items = (more ? rows.slice(0, limit) : rows).map((r) => ({
    id: r.id, at: r.createdAt, action: r.action, entityType: r.entityType, entityId: r.entityId, summary: r.summary, ip: r.ip,
    actor: r.actor, area: (Object.entries(AUDIT_AREAS).find(([, a]) => a.prefixes.some((p) => r.action.startsWith(p)))?.[0] ?? null) as AuditArea | null,
    changes: changeRows(r.before, r.after),
  }));
  return { items, nextCursor: more ? items.at(-1)!.id : null };
}
