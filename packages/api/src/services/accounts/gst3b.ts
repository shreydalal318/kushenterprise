/**
 * GSTR-3B summary for a month, from the GST documents and the input tax ledgers:
 *  3.1(a) Outward taxable supplies: taxable value of tax invoices (lines with GST) less credit notes, and the
 *         IGST / CGST / SGST charged on them (the Output tax ledgers).
 *  3.1(c) Nil rated / exempted supplies: taxable value of 0% lines, less 0% lines returned.
 *  4(A)(5) All other ITC: what the Input CGST / SGST / IGST ledgers took in the month: supplier bills, less debit notes
 *         (goods returned to suppliers), plus GST on expenses paid by Payment voucher or journal. A voucher that also
 *         touches an Output tax ledger is a set-off entry, not a purchase, and is left out.
 *  Net payable per head = output tax − ITC; a negative figure is credit carried forward.
 * Cancelled invoices and bills, and opening bills brought over from Tally (isOpening), never count.
 */
import { round2, toPaise } from '@kush/core';
import type { Db } from '@kush/db';
import { dayToDate, num } from '../num';

const add = (...xs: number[]) => xs.reduce((t, x) => t + toPaise(x), 0) / 100;
const sub = (a: number, b: number) => (toPaise(a) - toPaise(b)) / 100;

export function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

interface Tax { taxable: number; igst: number; cgst: number; sgst: number }
const tax = (t: Partial<Tax> = {}): Tax => ({ taxable: round2(t.taxable ?? 0), igst: round2(t.igst ?? 0), cgst: round2(t.cgst ?? 0), sgst: round2(t.sgst ?? 0) });
const minus = (a: Tax, b: Tax): Tax => ({ taxable: sub(a.taxable, b.taxable), igst: sub(a.igst, b.igst), cgst: sub(a.cgst, b.cgst), sgst: sub(a.sgst, b.sgst) });

/** Net debit to the system Input tax ledgers in [from, to], set-off vouchers (that also touch Output tax) left out. */
async function inputTaxTaken(db: Db, from: string, to: string) {
  const rows = await db.$queryRawUnsafe<{ key: string; amount: string }[]>(
    `SELECT l."systemKey" AS key, COALESCE(SUM(e."amount"), 0)::text AS amount
       FROM "VoucherEntry" e
       JOIN "Voucher" v ON v."id" = e."voucherId"
       JOIN "Ledger" l ON l."id" = e."ledgerId"
      WHERE v."cancelled" = false AND v."date" >= $1::date AND v."date" <= $2::date
        AND l."systemKey" IN ('INPUT_CGST', 'INPUT_SGST', 'INPUT_IGST')
        AND NOT EXISTS (SELECT 1 FROM "VoucherEntry" o JOIN "Ledger" ol ON ol."id" = o."ledgerId"
                         WHERE o."voucherId" = v."id" AND ol."systemKey" IN ('OUTPUT_CGST', 'OUTPUT_SGST', 'OUTPUT_IGST'))
      GROUP BY l."systemKey"`,
    from, to,
  );
  const m = new Map(rows.map((r) => [r.key, round2(Number(r.amount))]));
  return { INPUT_CGST: m.get('INPUT_CGST') ?? 0, INPUT_SGST: m.get('INPUT_SGST') ?? 0, INPUT_IGST: m.get('INPUT_IGST') ?? 0 };
}

export async function gstr3b(db: Db, opts: { month: string }) {
  const { from, to } = monthRange(opts.month);
  const range = { gte: dayToDate(from)!, lte: dayToDate(to)! };
  const salesWhere = { isOpening: false, status: { not: 'CANCELLED' as const }, date: range };
  const billWhere = { isOpening: false, status: { not: 'CANCELLED' as const }, billDate: range };
  const [inv, invTaxed, invNil, cn, cnTaxed, cnNil, bills, returns] = await Promise.all([
    db.invoice.aggregate({ where: salesWhere, _sum: { igstTotal: true, cgstTotal: true, sgstTotal: true }, _count: true }),
    db.invoiceLine.aggregate({ where: { invoice: salesWhere, gstRate: { gt: 0 } }, _sum: { amount: true } }),
    db.invoiceLine.aggregate({ where: { invoice: salesWhere, gstRate: 0 }, _sum: { amount: true } }),
    db.creditNote.aggregate({ where: { date: range }, _sum: { igstTotal: true, cgstTotal: true, sgstTotal: true }, _count: true }),
    db.creditNoteLine.aggregate({ where: { creditNote: { date: range }, gstRate: { gt: 0 } }, _sum: { amount: true } }),
    db.creditNoteLine.aggregate({ where: { creditNote: { date: range }, gstRate: 0 }, _sum: { amount: true } }),
    db.purchaseBill.aggregate({ where: billWhere, _sum: { taxableTotal: true, igstTotal: true, cgstTotal: true, sgstTotal: true }, _count: true }),
    db.supplierReturn.aggregate({ where: { date: range, grandTotal: { not: 0 } }, _sum: { taxableTotal: true, igstTotal: true, cgstTotal: true, sgstTotal: true }, _count: true }),
  ]);
  const sales = tax({ taxable: num(invTaxed._sum.amount), igst: num(inv._sum.igstTotal), cgst: num(inv._sum.cgstTotal), sgst: num(inv._sum.sgstTotal) });
  const creditNotes = tax({ taxable: num(cnTaxed._sum.amount), igst: num(cn._sum.igstTotal), cgst: num(cn._sum.cgstTotal), sgst: num(cn._sum.sgstTotal) });
  const purchases = tax({ taxable: num(bills._sum.taxableTotal), igst: num(bills._sum.igstTotal), cgst: num(bills._sum.cgstTotal), sgst: num(bills._sum.sgstTotal) });
  const debitNotes = tax({ taxable: num(returns._sum.taxableTotal), igst: num(returns._sum.igstTotal), cgst: num(returns._sum.cgstTotal), sgst: num(returns._sum.sgstTotal) });
  const outward = minus(sales, creditNotes);
  const fromBills = minus(purchases, debitNotes);
  const ledgerItc = await inputTaxTaken(db, from, to);
  const itc: Tax = { taxable: fromBills.taxable, igst: ledgerItc.INPUT_IGST, cgst: ledgerItc.INPUT_CGST, sgst: ledgerItc.INPUT_SGST };
  const otherItc = { igst: sub(itc.igst, fromBills.igst), cgst: sub(itc.cgst, fromBills.cgst), sgst: sub(itc.sgst, fromBills.sgst) };
  const netTax = { igst: sub(outward.igst, itc.igst), cgst: sub(outward.cgst, itc.cgst), sgst: sub(outward.sgst, itc.sgst) };
  const pos = (n: number) => (n > 0 ? n : 0);
  const neg = (n: number) => (n < 0 ? round2(-n) : 0);
  return {
    month: opts.month, from, to,
    outward: { ...outward, totalTax: add(outward.igst, outward.cgst, outward.sgst), sales, creditNotes },
    nilExempt: { taxable: sub(num(invNil._sum.amount), num(cnNil._sum.amount)) },
    itc: { ...itc, totalTax: add(itc.igst, itc.cgst, itc.sgst), purchases, debitNotes, other: otherItc },
    net: { ...netTax, total: add(netTax.igst, netTax.cgst, netTax.sgst) },
    payable: { igst: pos(netTax.igst), cgst: pos(netTax.cgst), sgst: pos(netTax.sgst), total: add(pos(netTax.igst), pos(netTax.cgst), pos(netTax.sgst)) },
    creditCarried: { igst: neg(netTax.igst), cgst: neg(netTax.cgst), sgst: neg(netTax.sgst), total: add(neg(netTax.igst), neg(netTax.cgst), neg(netTax.sgst)) },
    counts: { invoices: inv._count, creditNotes: cn._count, bills: bills._count, debitNotes: returns._count },
  };
}
