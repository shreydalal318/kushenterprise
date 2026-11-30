/**
 * Bank reconciliation, the way Tally does it: for a bank ledger, each entry gets the date it appeared
 * on the bank statement (VoucherEntry.reconciledOn). The statement as on a date:
 *   Balance as per books
 *   − deposits not yet in the bank, + payments not yet out of it ("Amounts not reflected in bank")
 *   = Balance as per bank.
 * Balances are signed like the books: + Dr = money in the bank (an overdraft is Cr).
 */
import { TRPCError } from '@trpc/server';
import { istDateString, round2, tallyDate, toPaise, VOUCHER_TYPE_LABEL } from '@kush/core';
import type { Db, Tx } from '@kush/db';
import { logActivity } from '../activity';
import { dayToDate, isoDay, num } from '../num';

const bad = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message });
const BANK = 'BANK_ACCOUNTS';

/** Bank ledgers with their balance in the books today and how many entries wait for a bank date. */
export async function bankLedgers(db: Db) {
  const today = dayToDate(istDateString())!;
  const ledgers = await db.ledger.findMany({ where: { group: BANK }, orderBy: [{ isActive: 'desc' }, { name: 'asc' }], select: { id: true, name: true, bankAccountNo: true, bankIfsc: true, openingBalance: true, isActive: true } });
  const ids = ledgers.map((l) => l.id);
  const [sums, open, last] = await Promise.all([
    db.voucherEntry.groupBy({ by: ['ledgerId'], where: { ledgerId: { in: ids }, voucher: { cancelled: false, date: { lte: today } } }, _sum: { amount: true } }),
    db.voucherEntry.groupBy({ by: ['ledgerId'], where: { ledgerId: { in: ids }, reconciledOn: null, voucher: { cancelled: false } }, _count: true }),
    db.voucherEntry.groupBy({ by: ['ledgerId'], where: { ledgerId: { in: ids }, reconciledOn: { not: null }, voucher: { cancelled: false } }, _max: { reconciledOn: true } }),
  ]);
  const sum = new Map(sums.map((s) => [s.ledgerId, num(s._sum.amount)]));
  const pending = new Map(open.map((s) => [s.ledgerId, s._count]));
  const lastOn = new Map(last.map((s) => [s.ledgerId, isoDay(s._max.reconciledOn)]));
  return ledgers.map((l) => ({
    id: l.id, name: l.name, bankAccountNo: l.bankAccountNo, bankIfsc: l.bankIfsc, isActive: l.isActive,
    booksBalance: round2(num(l.openingBalance) + (sum.get(l.id) ?? 0)), unreconciled: pending.get(l.id) ?? 0, lastReconciled: lastOn.get(l.id) ?? null,
  }));
}

export interface BankStatementInput {
  ledgerId: string;
  asOf?: string | null;
  /** Which entries to list: waiting for a bank date (default), all, or only those with one. */
  show?: 'UNRECONCILED' | 'ALL' | 'RECONCILED';
  from?: string | null;
}

export async function bankStatement(db: Db, input: BankStatementInput) {
  const ledger = await db.ledger.findUnique({ where: { id: input.ledgerId } });
  if (!ledger) throw new TRPCError({ code: 'NOT_FOUND', message: 'Ledger not found' });
  if (ledger.group !== BANK) throw bad(`${ledger.name} is not a bank account`);
  const asOf = input.asOf || istDateString();
  const asOfDate = dayToDate(asOf)!;
  const entries = await db.voucherEntry.findMany({
    where: { ledgerId: ledger.id, voucher: { cancelled: false, date: { lte: asOfDate } } },
    select: { id: true, amount: true, reconciledOn: true, voucher: { select: { id: true, type: true, number: true, date: true, narration: true, sourceType: true, sourceId: true } } },
    orderBy: [{ voucher: { date: 'asc' } }, { voucher: { createdAt: 'asc' } }, { sl: 'asc' }],
  });
  // Reconciled as on the date = has a bank date on or before it.
  const cleared = (e: (typeof entries)[number]) => !!e.reconciledOn && isoDay(e.reconciledOn)! <= asOf;
  const books = round2(num(ledger.openingBalance) + entries.reduce((t, e) => t + num(e.amount), 0));
  const pending = entries.filter((e) => !cleared(e));
  const deposits = round2(pending.reduce((t, e) => t + Math.max(0, num(e.amount)), 0));
  const withdrawals = round2(pending.reduce((t, e) => t + Math.max(0, -num(e.amount)), 0));

  const show = input.show ?? 'UNRECONCILED';
  const listed = entries.filter((e) => (show === 'ALL' ? true : show === 'RECONCILED' ? cleared(e) : !cleared(e)))
    .filter((e) => !input.from || isoDay(e.voucher.date)! >= input.from);
  const vids = [...new Set(listed.map((e) => e.voucher.id))];
  const [others, payments, supplierPayments] = await Promise.all([
    db.voucherEntry.findMany({ where: { voucherId: { in: vids }, ledgerId: { not: ledger.id } }, select: { voucherId: true, amount: true, ledger: { select: { name: true } } } }),
    db.payment.findMany({ where: { id: { in: listed.filter((e) => e.voucher.sourceType === 'Payment').map((e) => e.voucher.sourceId!) } }, select: { id: true, reference: true, mode: true } }),
    db.supplierPayment.findMany({ where: { id: { in: listed.filter((e) => e.voucher.sourceType === 'SupplierPayment').map((e) => e.voucher.sourceId!) } }, select: { id: true, reference: true, mode: true } }),
  ]);
  const refOf = new Map([...payments, ...supplierPayments].map((p) => [p.id, p.reference]));
  const rows = listed.map((e) => {
    const amount = num(e.amount);
    const other = others.filter((o) => o.voucherId === e.voucher.id && Math.sign(num(o.amount)) === -Math.sign(amount)).sort((a, b) => Math.abs(num(b.amount)) - Math.abs(num(a.amount)))[0];
    return {
      entryId: e.id, voucherId: e.voucher.id, date: isoDay(e.voucher.date)!, vchType: VOUCHER_TYPE_LABEL[e.voucher.type], number: e.voucher.number,
      particulars: other?.ledger.name ?? '', narration: e.voucher.narration, reference: e.voucher.sourceId ? refOf.get(e.voucher.sourceId) ?? null : null,
      deposit: Math.max(0, amount), withdrawal: Math.max(0, -amount), bankDate: isoDay(e.reconciledOn),
    };
  });
  return {
    ledger: { id: ledger.id, name: ledger.name, bankAccountNo: ledger.bankAccountNo },
    asOf, show, rows,
    summary: {
      booksBalance: books,
      notReflected: { deposits, withdrawals, count: pending.length },
      bankBalance: round2(books - deposits + withdrawals),
    },
  };
}

/**
 * Set or clear bank dates (MANAGE_ACCOUNTS). A bank date can't be before the voucher's own date or in
 * the future; it doesn't change any balance, so the period lock doesn't apply.
 */
export async function setBankDates(tx: Tx, items: { entryId: string; bankDate: string | null }[], actor: { id: string }, ip?: string | null) {
  if (!items.length) return { set: 0, cleared: 0 };
  const today = istDateString();
  const entries = await tx.voucherEntry.findMany({
    where: { id: { in: items.map((i) => i.entryId) } },
    select: { id: true, reconciledOn: true, amount: true, ledger: { select: { id: true, name: true, group: true } }, voucher: { select: { number: true, date: true, cancelled: true } } },
  });
  const byId = new Map(entries.map((e) => [e.id, e]));
  const before: Record<string, string | null> = {};
  const after: Record<string, string | null> = {};
  let set = 0;
  let cleared = 0;
  const ledgers = new Set<string>();
  for (const it of items) {
    const e = byId.get(it.entryId);
    if (!e) throw new TRPCError({ code: 'NOT_FOUND', message: 'Entry not found' });
    if (e.ledger.group !== BANK) throw bad(`${e.ledger.name} is not a bank account`);
    if (e.voucher.cancelled) throw bad(`${e.voucher.number} is cancelled`);
    const vdate = isoDay(e.voucher.date)!;
    if (it.bankDate && it.bankDate < vdate) throw bad(`${e.voucher.number}: the bank date ${tallyDate(it.bankDate)} is before the entry's date ${tallyDate(vdate)}`);
    if (it.bankDate && it.bankDate > today) throw bad(`${e.voucher.number}: the bank date can't be in the future`);
    const cur = isoDay(e.reconciledOn);
    if (cur === it.bankDate) continue;
    await tx.voucherEntry.update({ where: { id: e.id }, data: { reconciledOn: dayToDate(it.bankDate) } });
    const key = `${e.voucher.number} (${toPaise(num(e.amount)) > 0 ? 'deposit' : 'withdrawal'} ₹${Math.abs(num(e.amount))})`;
    before[key] = cur;
    after[key] = it.bankDate;
    ledgers.add(e.ledger.name);
    if (it.bankDate) set++; else cleared++;
  }
  if (set || cleared) {
    await logActivity(tx, {
      actorId: actor.id, action: 'bank.reconcile', entityType: 'Ledger', entityId: entries[0]!.ledger.id, ip,
      summary: `Bank reconciliation, ${[...ledgers].join(', ')}: ${set ? `${set} entr${set === 1 ? 'y' : 'ies'} given a bank date` : ''}${set && cleared ? ', ' : ''}${cleared ? `${cleared} bank date(s) cleared` : ''}`,
      before, after,
    });
  }
  return { set, cleared };
}
