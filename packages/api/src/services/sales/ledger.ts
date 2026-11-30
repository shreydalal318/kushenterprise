import {
  ageingBucket, AGEING_BUCKETS, istDateString, PAYMENT_MODE_LABEL, paymentStatus, round2, toPaise, VOUCHER_TYPE_LABEL,
  type AgeingBucket, type LedgerEntryType, type LedgerOtherSide, type PaymentMode,
} from '@kush/core';
import type { Db } from '@kush/db';
import { booksStart, ledgerBalances } from '../accounts/reports';
import { isoDay, num } from '../num';

export interface LedgerEntry {
  date: string;
  type: LedgerEntryType;
  /** The invoice, receipt or credit note (what the screens link to); the voucher for journals. */
  id: string;
  number: string;
  narration: string;
  /** Receipts: how the money came (Tally shows "By Cash" or "By Bank"). */
  mode: string | null;
  debit: number;
  credit: number;
  balance: number;
  /** Journals and other vouchers: the other ledger, for "To / By <ledger>" (pass to tallyLedgerLine). */
  other: LedgerOtherSide | null;
  voucherId: string | null;
}

const byDateThenSales = (a: Omit<LedgerEntry, 'balance'>, b: Omit<LedgerEntry, 'balance'>) =>
  a.date !== b.date ? (a.date < b.date ? -1 : 1) : Number(b.type === 'INVOICE') - Number(a.type === 'INVOICE') || a.number.localeCompare(b.number, 'en', { numeric: true });

/**
 * Customer account statement and receivables position, read from the customer's ledger in the books:
 * the opening balance as on the books start (Tally's opening, bill-wise bills included) plus every
 * voucher on the ledger (sales, receipts, credit notes, journals). Cancelled invoices are listed with no
 * amount, as before. Balance: positive = the customer owes us.
 *
 * Pending bills are the issued invoices still due, opening bills from Tally included; ageing buckets
 * each by its date. Outstanding is the ledger balance itself, so nothing is counted twice: credits not
 * matched to a bill (receipts on account, Tally advances, journals) show as "on account"; debits not
 * in any bill (an opening without bill-wise details, a journal) are aged from the books start.
 */
export async function customerLedger(db: Db, customerId: string, opts: { from?: string; to?: string } = {}) {
  const today = istDateString();
  const [ledger, invoices, start] = await Promise.all([
    db.ledger.findUnique({ where: { customerId }, select: { id: true, openingBalance: true } }),
    db.invoice.findMany({ where: { customerId }, orderBy: { date: 'asc' }, select: { id: true, number: true, date: true, dueDate: true, status: true, isOpening: true, cancelReason: true, grandTotal: true, amountPaid: true, creditNotes: { select: { grandTotal: true } } } }),
    booksStart(db),
  ]);
  const opening0 = num(ledger?.openingBalance);
  const entries = ledger
    ? await db.voucherEntry.findMany({
      where: { ledgerId: ledger.id },
      select: { amount: true, voucher: { select: { id: true, type: true, number: true, date: true, narration: true, sourceType: true, sourceId: true, cancelled: true, cancelReason: true, createdAt: true } } },
      orderBy: [{ voucher: { date: 'asc' } }, { voucher: { createdAt: 'asc' } }, { sl: 'asc' }],
    })
    : [];
  // One line per voucher (a manual voucher may name the ledger twice).
  const perVoucher = new Map<string, { v: (typeof entries)[number]['voucher']; amount: number }>();
  for (const e of entries) {
    const cur = perVoucher.get(e.voucher.id) ?? { v: e.voucher, amount: 0 };
    cur.amount = round2(cur.amount + num(e.amount));
    perVoucher.set(e.voucher.id, cur);
  }
  const vouchers = [...perVoucher.values()].filter((x) => !x.v.cancelled || x.v.sourceType === 'Invoice');
  const ids = (t: string) => vouchers.filter((x) => x.v.sourceType === t).map((x) => x.v.sourceId!);
  const journalIds = vouchers.filter((x) => !['Invoice', 'Payment', 'CreditNote'].includes(x.v.sourceType ?? '')).map((x) => x.v.id);
  const [payments, creditNotes, others] = await Promise.all([
    db.payment.findMany({ where: { id: { in: ids('Payment') } }, select: { id: true, mode: true, reference: true } }),
    db.creditNote.findMany({ where: { id: { in: ids('CreditNote') } }, select: { id: true, reason: true, invoice: { select: { number: true } } } }),
    journalIds.length && ledger
      ? db.voucherEntry.findMany({ where: { voucherId: { in: journalIds }, ledgerId: { not: ledger.id } }, select: { voucherId: true, amount: true, ledger: { select: { name: true } } } })
      : Promise.resolve([]),
  ]);
  const payById = new Map(payments.map((p) => [p.id, p]));
  const cnById = new Map(creditNotes.map((c) => [c.id, c]));

  const all: Omit<LedgerEntry, 'balance'>[] = vouchers.map(({ v, amount }) => {
    const base = { date: isoDay(v.date)!, number: v.number, mode: null as string | null, debit: Math.max(0, amount), credit: Math.max(0, -amount), other: null as LedgerOtherSide | null, voucherId: v.id };
    if (v.sourceType === 'Invoice') {
      return v.cancelled
        ? { ...base, type: 'CANCELLED_INVOICE' as const, id: v.sourceId!, narration: `Cancelled: ${v.cancelReason ?? ''}`, debit: 0, credit: 0 }
        : { ...base, type: 'INVOICE' as const, id: v.sourceId!, narration: 'Sales' };
    }
    if (v.sourceType === 'Payment') {
      const p = payById.get(v.sourceId!);
      return { ...base, type: 'PAYMENT' as const, id: v.sourceId!, mode: p?.mode ?? null, narration: p ? `Receipt (${PAYMENT_MODE_LABEL[p.mode as PaymentMode]})${p.reference ? ` ${p.reference}` : ''}` : v.narration ?? 'Receipt' };
    }
    if (v.sourceType === 'CreditNote') {
      const c = cnById.get(v.sourceId!);
      return { ...base, type: 'CREDIT_NOTE' as const, id: v.sourceId!, narration: c ? `Credit note${c.invoice ? ` against ${c.invoice.number}` : ''}: ${c.reason}` : v.narration ?? 'Credit note' };
    }
    const opposite = others.filter((o) => o.voucherId === v.id && Math.sign(num(o.amount)) === -Math.sign(amount)).sort((a, b) => Math.abs(num(b.amount)) - Math.abs(num(a.amount)));
    return {
      ...base, type: 'JOURNAL' as const, id: v.id, narration: v.narration ?? '',
      other: { ledger: opposite[0]?.ledger.name ?? '(this ledger)', debit: amount > 0, vchType: VOUCHER_TYPE_LABEL[v.type] },
    };
  }).sort(byDateThenSales);

  let opening = opening0;
  const rows: LedgerEntry[] = [];
  let bal = opening0;
  for (const e of all) {
    if (opts.from && e.date < opts.from) { opening = round2(opening + e.debit - e.credit); bal = opening; continue; }
    if (opts.to && e.date > opts.to) continue;
    bal = round2(bal + e.debit - e.credit);
    rows.push({ ...e, balance: bal });
  }
  // Outstanding = the ledger balance (every live voucher), whatever period the statement shows.
  const outstanding = round2((toPaise(opening0) + all.reduce((t, e) => t + toPaise(e.debit) - toPaise(e.credit), 0)) / 100);

  const openInvoices = invoices.filter((i) => i.status === 'ISSUED').map((i) => {
    const settled = round2(num(i.amountPaid) + i.creditNotes.reduce((t, c) => t + num(c.grandTotal), 0));
    const due = round2(num(i.grandTotal) - settled);
    const dueDate = isoDay(i.dueDate)!;
    return { id: i.id, number: i.number, date: isoDay(i.date)!, dueDate, total: num(i.grandTotal), settled, due, isOpening: i.isOpening, status: paymentStatus({ total: num(i.grandTotal), settled, dueDate }, today), bucket: ageingBucket(isoDay(i.date)!, today) };
  });
  const totalDue = round2(openInvoices.reduce((t, i) => t + Math.max(0, i.due), 0));
  const onAccount = round2(Math.max(0, totalDue - outstanding));
  const unbilled = round2(Math.max(0, outstanding - totalDue));
  const ageing = Object.fromEntries(AGEING_BUCKETS.map((b) => [b, 0])) as Record<AgeingBucket, number>;
  for (const i of openInvoices) if (i.due > 0) ageing[i.bucket] = round2(ageing[i.bucket] + i.due);
  if (unbilled > 0) { const b = ageingBucket(start, today); ageing[b] = round2(ageing[b] + unbilled); }
  return {
    today, opening, rows, closing: bal,
    outstanding, totalDue, onAccount, unbilled,
    overdue: round2(openInvoices.filter((i) => i.status === 'OVERDUE').reduce((t, i) => t + i.due, 0)),
    ageing, openInvoices: openInvoices.filter((i) => i.due > 0),
  };
}

/** Outstanding by customer with ageing (receivables list): everyone whose ledger isn't square or who has bills due. */
export async function receivables(db: Db) {
  const [ledgers, sums] = await Promise.all([
    db.ledger.findMany({ where: { customerId: { not: null } }, select: { id: true, customerId: true, openingBalance: true } }),
    ledgerBalances(db),
  ]);
  const withBalance = ledgers.filter((l) => toPaise(num(l.openingBalance) + (sums.get(l.id) ?? 0)) !== 0).map((l) => l.customerId!);
  const customers = await db.customer.findMany({
    where: { deletedAt: null, OR: [{ id: { in: withBalance } }, { invoices: { some: { status: 'ISSUED' } } }] },
    select: { id: true, code: true, name: true, type: true, creditLimit: true },
  });
  const out = [];
  for (const c of customers) {
    const l = await customerLedger(db, c.id);
    if (l.outstanding !== 0 || l.totalDue > 0) out.push({ customerId: c.id, code: c.code, name: c.name, type: c.type, creditLimit: c.creditLimit == null ? null : num(c.creditLimit), outstanding: l.outstanding, overdue: l.overdue, ageing: l.ageing, onAccount: l.onAccount });
  }
  return out.sort((a, b) => b.outstanding - a.outstanding);
}
