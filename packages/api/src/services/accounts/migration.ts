/**
 * Moving in from Tally: where the setup stands, the books start date, and the migration check (the
 * app's opening trial balance against Tally's, ledger by ledger, and each party's opening against its
 * opening bills). Owner only; the check reads and never writes.
 */
import { TRPCError } from '@trpc/server';
import { accountGroup, addDays, formatINR, istDateString, round2, tallyDate, toPaise } from '@kush/core';
import type { Db, Tx } from '@kush/db';
import { logActivity } from '../activity';
import { dayToDate, isoDay, num } from '../num';
import { getSettings } from '../settings';
import { decodeText, normName, parseTallyTrialBalance, readSheets, reservedGroup, sniffFile, tbFromSheet, type LedgerSheetMapping, type TbRow } from './import-parse';
import { assertOpeningsOpen } from './lock';
import { stockValueAsOf } from './stock-value';
import { systemKeyFor } from './tally-import';

const bad = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message });
const drcr = (n: number) => `₹${formatINR(Math.abs(n))} ${n < 0 ? 'Cr' : 'Dr'}`;

/** Each ledger's balance as on the books start: its opening plus anything dated before that day. */
async function openingBalances(db: Db, booksFrom: string) {
  const [ledgers, before] = await Promise.all([
    db.ledger.findMany({ select: { id: true, name: true, group: true, systemKey: true, customerId: true, supplierId: true, openingBalance: true, customer: { select: { name: true, code: true } }, supplier: { select: { name: true, code: true } } }, orderBy: { name: 'asc' } }),
    db.voucherEntry.groupBy({ by: ['ledgerId'], where: { voucher: { cancelled: false, date: { lt: dayToDate(booksFrom)! } } }, _sum: { amount: true } }),
  ]);
  const early = new Map(before.map((b) => [b.ledgerId, num(b._sum.amount)]));
  return ledgers.map((l) => ({ ...l, opening: round2(num(l.openingBalance) + (early.get(l.id) ?? 0)) }));
}

/** The checklist on the setup page. */
export async function setupStatus(db: Db) {
  const s = await getSettings(db);
  const booksFrom = isoDay(s.booksFrom);
  const lockedUntil = isoDay(s.booksLockedUntil);
  const [firstVoucher, ledgers, withOpening, openInv, openBills, lastImport, sum, parties] = await Promise.all([
    db.voucher.findFirst({ where: { cancelled: false }, orderBy: { date: 'asc' }, select: { date: true } }),
    db.ledger.count(),
    db.ledger.count({ where: { openingBalance: { not: 0 } } }),
    db.invoice.aggregate({ where: { isOpening: true, status: 'ISSUED' }, _count: true, _sum: { grandTotal: true } }),
    db.purchaseBill.aggregate({ where: { isOpening: true, status: 'ISSUED' }, _count: true, _sum: { grandTotal: true } }),
    db.activityLog.findFirst({ where: { action: 'accounts.import' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true, summary: true, actor: { select: { name: true } } } }),
    db.ledger.aggregate({ _sum: { openingBalance: true } }),
    db.ledger.count({ where: { OR: [{ customerId: { not: null } }, { supplierId: { not: null } }], openingBalance: { not: 0 } } }),
  ]);
  const openingStock = booksFrom ? (await stockValueAsOf(db, addDays(booksFrom, -1), { booksFrom })).value : 0;
  const openingTotal = round2(num(sum._sum.openingBalance));
  return {
    booksFrom, lockedUntil, firstVoucherDate: isoDay(firstVoucher?.date ?? null), today: istDateString(),
    ledgers, ledgersWithOpening: withOpening, partiesWithOpening: parties,
    openingBills: { invoices: openInv._count, invoiceTotal: round2(num(openInv._sum.grandTotal)), supplierBills: openBills._count, supplierBillTotal: round2(num(openBills._sum.grandTotal)) },
    openingTotal, openingStock, openingDifference: round2(openingTotal + openingStock),
    lastImport: lastImport ? { at: lastImport.createdAt, summary: lastImport.summary, by: lastImport.actor?.name ?? null } : null,
    openingsLocked: !!(lockedUntil && booksFrom && booksFrom <= lockedUntil),
  };
}

/**
 * Books start date (owner): the day opening balances are as on. It can always move earlier; it can't
 * move later than the first voucher already in the books, nor into a locked period.
 */
export async function setBooksFrom(tx: Tx, date: string, actor: { id: string }, ip?: string | null) {
  const s = await getSettings(tx);
  const current = isoDay(s.booksFrom);
  if (current === date) return { booksFrom: date };
  if (current) await assertOpeningsOpen(tx, 'The books start date');
  const lock = isoDay(s.booksLockedUntil);
  if (lock && date <= lock) throw bad(`The books are locked up to ${tallyDate(lock)}; the books can't start inside the locked period.`);
  if (!current || date > current) {
    const where = { cancelled: false, date: { lt: dayToDate(date)! } };
    const [n, first] = await Promise.all([tx.voucher.count({ where }), tx.voucher.findFirst({ where, orderBy: { date: 'asc' }, select: { date: true, number: true } })]);
    if (n) throw bad(`${n} entr${n === 1 ? 'y is' : 'ies are'} already dated before ${tallyDate(date)} (the first: ${first!.number} on ${tallyDate(isoDay(first!.date))}). The books can't start after entries that are already in them.`);
  }
  await tx.companySettings.update({ where: { id: 'company' }, data: { booksFrom: dayToDate(date) } });
  await logActivity(tx, {
    actorId: actor.id, action: 'books.start', entityType: 'CompanySettings', entityId: 'company', ip,
    summary: current ? `Books start date changed from ${tallyDate(current)} to ${tallyDate(date)}` : `Books start date set to ${tallyDate(date)}`,
    before: { booksFrom: current }, after: { booksFrom: date },
  });
  return { booksFrom: date };
}

// ------------------------------------------------------------------ migration check

export interface CheckInput {
  file?: Buffer | null;
  fileName?: string | null;
  /** XML (Tally trial balance or masters) or SHEET (Excel / CSV with a column mapping). */
  format?: 'XML' | 'SHEET' | null;
  mapping?: LedgerSheetMapping | null;
}

async function readTb(input: CheckInput): Promise<TbRow[] | null> {
  if (!input.file) return null;
  const kind = sniffFile(input.file, input.fileName ?? '');
  if (input.format === 'XML' || kind === 'xml') {
    if (kind !== 'xml') throw bad('That is not an XML file');
    return parseTallyTrialBalance(decodeText(input.file));
  }
  if (!input.mapping) throw bad('Choose which column holds what');
  try {
    return tbFromSheet(await readSheets(input.file, input.fileName ?? ''), input.mapping);
  } catch (e) {
    throw bad(e instanceof Error ? e.message : String(e));
  }
}

const isStockRow = (name: string) => /^(opening stock|stock in hand|closing stock|stock)$/.test(normName(name));

/**
 * The app's trial balance as on the books start (openings) next to Tally's: per ledger the two amounts
 * and the difference, ledgers only one side has, totals; plus every party's opening against the total
 * of its opening bills (what is left is "on account").
 */
export async function migrationCheck(db: Db, input: CheckInput) {
  const s = await getSettings(db);
  const booksFrom = isoDay(s.booksFrom);
  if (!booksFrom) throw bad('Set the books start date first (step 1)');
  const [ours, tb, openingStock, openInv, openBills] = await Promise.all([
    openingBalances(db, booksFrom),
    readTb(input),
    stockValueAsOf(db, addDays(booksFrom, -1), { booksFrom }).then((x) => x.value),
    db.invoice.groupBy({ by: ['customerId'], where: { isOpening: true, status: 'ISSUED' }, _sum: { grandTotal: true }, _count: true }),
    db.purchaseBill.groupBy({ by: ['supplierId'], where: { isOpening: true, status: 'ISSUED' }, _sum: { grandTotal: true }, _count: true }),
  ]);

  // ----- ledger by ledger against Tally
  type Row = { name: string; tally: number | null; ours: number | null; difference: number; ledgerId: string | null; ledgerName: string | null; group: string | null; status: 'OK' | 'DIFFERENT' | 'NOT_IN_BOOKS' | 'NOT_IN_TALLY' };
  let rows: Row[] = [];
  let groupRows = 0;
  let stockRow: { tally: number; ours: number; difference: number } | null = null;
  if (tb) {
    const byName = new Map(ours.map((l) => [normName(l.name), l]));
    const byParty = new Map(ours.flatMap((l) => [l.customer?.name, l.supplier?.name].filter((n): n is string => !!n).map((n) => [normName(n), l] as const)));
    const bySystem = new Map(ours.filter((l) => l.systemKey).map((l) => [l.systemKey!, l]));
    const used = new Set<string>();
    const merged = new Map<string, TbRow>();
    for (const r of tb) {
      const k = normName(r.name);
      if (!k || /^(grand )?total$|^difference in opening balances$/.test(k)) continue;
      const m = merged.get(k);
      if (m) m.amount = round2(m.amount + r.amount); else merged.set(k, { ...r });
    }
    for (const r of merged.values()) {
      if (isStockRow(r.name)) { stockRow = { tally: r.amount, ours: openingStock, difference: round2(r.amount - openingStock) }; continue; }
      const k = normName(r.name);
      let l = byName.get(k) ?? byParty.get(k);
      if (!l) { const sys = systemKeyFor(r.name, null) ?? systemKeyFor(r.name, 'SALES') ?? systemKeyFor(r.name, 'PURCHASE'); l = sys ? bySystem.get(sys) : undefined; }
      if (l && used.has(l.id)) l = undefined;
      if (!l && reservedGroup(r.name)) { groupRows++; continue; } // a group subtotal (trial balance not ledger-wise)
      if (l) used.add(l.id);
      const oursAmt = l ? l.opening : null;
      const diff = round2(r.amount - (oursAmt ?? 0));
      rows.push({ name: r.name, tally: r.amount, ours: oursAmt, difference: diff, ledgerId: l?.id ?? null, ledgerName: l?.name ?? null, group: l ? accountGroup(l.group)?.name ?? l.group : null, status: !l ? (r.amount === 0 ? 'OK' : 'NOT_IN_BOOKS') : toPaise(diff) === 0 ? 'OK' : 'DIFFERENT' });
    }
    for (const l of ours) {
      if (used.has(l.id) || toPaise(l.opening) === 0) continue;
      rows.push({ name: l.name, tally: null, ours: l.opening, difference: round2(-l.opening), ledgerId: l.id, ledgerName: l.name, group: accountGroup(l.group)?.name ?? l.group, status: 'NOT_IN_TALLY' });
    }
    const rank = { DIFFERENT: 0, NOT_IN_BOOKS: 1, NOT_IN_TALLY: 2, OK: 3 } as const;
    rows = rows.sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name));
  }
  const side = (xs: number[]) => ({ debit: round2(xs.filter((x) => x > 0).reduce((t, x) => t + x, 0)), credit: round2(-xs.filter((x) => x < 0).reduce((t, x) => t + x, 0)) });
  const oursAll = [...ours.map((l) => l.opening), openingStock];
  const totals = {
    ours: side(oursAll),
    tally: tb ? side([...rows.map((r) => r.tally ?? 0), stockRow?.tally ?? 0]) : null,
    differences: rows.filter((r) => r.status !== 'OK').length + (stockRow && toPaise(stockRow.difference) !== 0 ? 1 : 0),
    differenceAmount: round2(rows.reduce((t, r) => t + Math.abs(r.difference), 0) + Math.abs(stockRow?.difference ?? 0)),
    openingDifference: round2(oursAll.reduce((t, x) => t + x, 0)),
  };

  // ----- each party: opening vs its opening bills
  const billsC = new Map(openInv.map((g) => [g.customerId, { total: num(g._sum.grandTotal), count: g._count }]));
  const billsS = new Map(openBills.map((g) => [g.supplierId, { total: -num(g._sum.grandTotal), count: g._count }]));
  const parties = ours.filter((l) => l.customerId || l.supplierId).map((l) => {
    const b = l.customerId ? billsC.get(l.customerId) : billsS.get(l.supplierId!);
    const bills = round2(b?.total ?? 0);
    const onAccount = round2(l.opening - bills);
    // Pending bills are stored on the party's usual side (customers Dr, suppliers Cr). What is left the other way is an
    // advance on account (normal); part of the opening that no bill covers is worth a look (CHECK).
    const natural = l.customerId ? 1 : -1;
    const status = !b ? 'NO_BILLS' as const : toPaise(onAccount) === 0 ? 'OK' as const : onAccount * natural > 0 ? 'CHECK' as const : 'ON_ACCOUNT' as const;
    return { ledgerId: l.id, name: l.name, code: l.customer?.code ?? l.supplier?.code ?? null, kind: l.customerId ? 'CUSTOMER' as const : 'SUPPLIER' as const, opening: l.opening, bills, billCount: b?.count ?? 0, onAccount, status };
  }).filter((p) => toPaise(p.opening) !== 0 || p.billCount > 0);
  const prank = { CHECK: 0, ON_ACCOUNT: 1, NO_BILLS: 2, OK: 3 } as const;
  parties.sort((a, b) => prank[a.status] - prank[b.status] || a.name.localeCompare(b.name));

  return {
    booksFrom, openingDay: addDays(booksFrom, -1), compared: !!tb, rows, groupRowsSkipped: groupRows, stock: stockRow ?? { tally: null, ours: openingStock, difference: null },
    totals, parties,
    summary: !tb ? null : totals.differences === 0
      ? `Every ledger agrees with Tally as on ${tallyDate(booksFrom)}.`
      : `${totals.differences} difference(s) with Tally. Total of the differences ${drcr(totals.differenceAmount).replace(/ (Dr|Cr)$/, '')}.`,
  };
}
