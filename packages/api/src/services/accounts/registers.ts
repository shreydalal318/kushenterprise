/**
 * Tally's Sales Register and Purchase Register (month-wise totals, then the vouchers), and the Day Book
 * with its filters. Opening bills brought over from Tally (Invoice.isOpening / PurchaseBill.isOpening)
 * are not sales or purchases of this period: they have no voucher, their amounts sit inside the party's
 * opening balance, so they never appear here.
 */
import { financialYear, financialYearRange, istDateString, round2, toPaise, type VoucherType } from '@kush/core';
import type { Db } from '@kush/db';
import { dayToDate, isoDay, num } from '../num';
import { dayBook } from './reports';

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthLabel = (ym: string) => `${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const add = (a: number, b: number) => (toPaise(a) + toPaise(b)) / 100;

/** Every month from `from` to `to` (YYYY-MM), so empty months still show, as in Tally. */
function monthsBetween(from: string, to: string) {
  const out: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const end = to.slice(0, 7);
  for (let i = 0; i < 240; i++) {
    const ym = `${y}-${String(m).padStart(2, '0')}`;
    out.push(ym);
    if (ym >= end) break;
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return out;
}

/** Default register period: this financial year up to today. */
export function registerRange(opts: { from?: string | null; to?: string | null }) {
  const to = opts.to || istDateString();
  const from = opts.from || financialYearRange(financialYear(to)).start;
  return { from, to };
}

interface RegRow { id: string; date: string; number: string; party: string; partyId: string; gstin: string | null; ref: string | null; taxable: number; cgst: number; sgst: number; igst: number; roundOff: number; total: number; cancelled: boolean }
interface Totals { count: number; taxable: number; cgst: number; sgst: number; igst: number; roundOff: number; total: number }
const zero = (): Totals => ({ count: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, roundOff: 0, total: 0 });
function addTo(t: Totals, r: RegRow) {
  if (r.cancelled) return t;
  t.count++;
  t.taxable = add(t.taxable, r.taxable); t.cgst = add(t.cgst, r.cgst); t.sgst = add(t.sgst, r.sgst); t.igst = add(t.igst, r.igst);
  t.roundOff = add(t.roundOff, r.roundOff); t.total = add(t.total, r.total);
  return t;
}

function shape(rows: RegRow[], from: string, to: string, month?: string | null) {
  const months = new Map(monthsBetween(from, to).map((ym) => [ym, zero()]));
  for (const r of rows) addTo(months.get(r.date.slice(0, 7)) ?? zero(), r);
  const totals = rows.reduce(addTo, zero());
  return {
    from, to, month: month ?? null,
    months: [...months.entries()].map(([ym, t]) => ({ month: ym, label: monthLabel(ym), ...t })),
    rows: month ? rows.filter((r) => r.date.startsWith(month)) : rows,
    totals,
  };
}

/** Sales Register: tax invoices (cancelled ones listed, with no amount, as in Tally), month-wise totals first. */
export async function salesRegister(db: Db, opts: { from?: string | null; to?: string | null; month?: string | null } = {}) {
  const { from, to } = registerRange(opts);
  const inv = await db.invoice.findMany({
    where: { isOpening: false, date: { gte: dayToDate(from)!, lte: dayToDate(to)! } },
    orderBy: [{ date: 'asc' }, { number: 'asc' }],
    select: { id: true, date: true, number: true, status: true, buyerSnapshot: true, taxableTotal: true, cgstTotal: true, sgstTotal: true, igstTotal: true, roundOff: true, grandTotal: true, customer: { select: { id: true, name: true, gstin: true } } },
  });
  const rows: RegRow[] = inv.map((i) => {
    const cancelled = i.status === 'CANCELLED';
    const g = (i.buyerSnapshot as { gstin?: string | null } | null)?.gstin ?? i.customer.gstin ?? null;
    return {
      id: i.id, date: isoDay(i.date)!, number: i.number, party: i.customer.name, partyId: i.customer.id, gstin: g, ref: null, cancelled,
      taxable: num(i.taxableTotal), cgst: num(i.cgstTotal), sgst: num(i.sgstTotal), igst: num(i.igstTotal), roundOff: num(i.roundOff), total: num(i.grandTotal),
    };
  });
  return shape(rows, from, to, opts.month);
}

/** Purchase Register: supplier bills entered in the books (by bill date), month-wise totals first. */
export async function purchaseRegister(db: Db, opts: { from?: string | null; to?: string | null; month?: string | null } = {}) {
  const { from, to } = registerRange(opts);
  const bills = await db.purchaseBill.findMany({
    where: { isOpening: false, billDate: { gte: dayToDate(from)!, lte: dayToDate(to)! } },
    orderBy: [{ billDate: 'asc' }, { number: 'asc' }],
    select: { id: true, billDate: true, number: true, billNo: true, status: true, taxableTotal: true, cgstTotal: true, sgstTotal: true, igstTotal: true, roundOff: true, grandTotal: true, supplier: { select: { id: true, name: true, gstin: true } } },
  });
  const rows: RegRow[] = bills.map((b) => ({
    id: b.id, date: isoDay(b.billDate)!, number: b.number, party: b.supplier.name, partyId: b.supplier.id, gstin: b.supplier.gstin ?? null, ref: b.billNo, cancelled: b.status === 'CANCELLED',
    taxable: num(b.taxableTotal), cgst: num(b.cgstTotal), sgst: num(b.sgstTotal), igst: num(b.igstTotal), roundOff: num(b.roundOff), total: num(b.grandTotal),
  }));
  return shape(rows, from, to, opts.month);
}

/** Day Book with Tally's filters (dates, voucher type, ledger) and totals of what is listed. */
export async function booksDayBook(db: Db, opts: { from?: string | null; to?: string | null; type?: VoucherType | null; ledgerId?: string | null; limit?: number } = {}) {
  const book = await dayBook(db, opts);
  const live = book.rows.filter((r) => !r.cancelled);
  return {
    ...book,
    type: opts.type ?? null, ledgerId: opts.ledgerId ?? null,
    totals: {
      count: live.length, cancelled: book.rows.length - live.length,
      amount: round2(live.reduce((t, r) => t + r.amount, 0)), debit: round2(live.reduce((t, r) => t + r.debit, 0)), credit: round2(live.reduce((t, r) => t + r.credit, 0)),
    },
    truncated: book.rows.length >= (opts.limit ?? 500),
  };
}
