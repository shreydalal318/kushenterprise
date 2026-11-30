/**
 * Printable books (HTML for the in-app preview, PDF for sharing): any ledger's Ledger Account, a voucher,
 * the Trial Balance, the Profit & Loss A/c and the Balance Sheet, in Tally's layouts (@kush/pdf books.ts).
 */
import { TRPCError } from '@trpc/server';
import { isCashBankGroup, stateByCode, VOUCHER_TYPE_LABEL } from '@kush/core';
import type { Db } from '@kush/db';
import {
  buildBalanceSheetHtml, buildLedgerAccountHtml, buildProfitLossHtml, buildTrialBalanceHtml, buildVoucherHtml, renderHtmlPdf,
  type BooksCompany, type TLine, type VoucherPrintModel,
} from '@kush/pdf';
import { isoDay, num } from '../num';
import { supplierSnapshot } from '../sales/common';
import { getSettings } from '../settings';
import { balanceSheet, booksTrialBalance, profitAndLoss, type BsLine, type TSideLine, type TreeGroup } from './financials';
import { ledgerReport } from './reports';

export const BOOKS_REPORTS = ['trial-balance', 'profit-loss', 'balance-sheet'] as const;
export type BooksReport = (typeof BOOKS_REPORTS)[number];

const fileSafe = (s: string) => s.replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');

async function company(db: Db): Promise<BooksCompany> {
  const co = supplierSnapshot(await getSettings(db));
  return { name: co.name, addressLines: co.addressLines, gstin: co.gstin, phone: co.phone, email: co.email };
}

/** Any ledger's account for a period (default: books start to today). `detailed` lists every other ledger of a voucher. */
export async function ledgerAccountHtml(db: Db, ledgerId: string, opts: { from?: string; to?: string; detailed?: boolean } = {}) {
  const [rep, co, l] = await Promise.all([
    ledgerReport(db, ledgerId, opts),
    company(db),
    db.ledger.findUnique({
      where: { id: ledgerId },
      include: {
        customer: { select: { gstin: true, addresses: { where: { kind: 'BILLING' }, orderBy: { isDefault: 'desc' }, take: 1 } } },
        supplier: { select: { gstin: true, addressLine1: true, addressLine2: true, city: true, pincode: true, stateCode: true } },
      },
    }),
  ]);
  if (!l) throw new TRPCError({ code: 'NOT_FOUND', message: 'Ledger not found' });
  const lines: string[] = [];
  const a = l.customer?.addresses[0];
  if (a) lines.push(...([a.line1, a.line2, `${a.city} - ${a.pincode}`, stateByCode(a.stateCode)?.name].filter(Boolean) as string[]));
  if (l.supplier) lines.push(...([l.supplier.addressLine1, l.supplier.addressLine2, [l.supplier.city, l.supplier.pincode].filter(Boolean).join(' - '), stateByCode(l.supplier.stateCode)?.name].filter(Boolean) as string[]));
  const gstin = l.customer?.gstin ?? l.supplier?.gstin;
  if (gstin) lines.push(`GSTIN/UIN: ${gstin}`);
  if (isCashBankGroup(l.group) && (l.bankAccountNo || l.bankIfsc)) lines.push([l.bankAccountNo && `A/c No. ${l.bankAccountNo}`, l.bankIfsc && `IFSC ${l.bankIfsc}`].filter(Boolean).join(' · '));
  const html = buildLedgerAccountHtml({
    company: co, ledger: { name: rep.ledger.name, groupName: rep.ledger.groupName, lines }, from: rep.from, to: rep.to, opening: rep.opening, closing: rep.closing,
    rows: rep.rows.map((r) => ({
      date: r.date, particulars: r.particulars, vchType: r.vchType, vchNo: r.vchNo, narration: r.narration, debit: r.debit, credit: r.credit,
      details: opts.detailed ? r.details.map((d) => ({ ledger: d.ledger, amount: d.amount })) : [],
    })),
  });
  return { html, filename: `Ledger-${fileSafe(rep.ledger.name)}-${rep.to}.pdf` };
}

/** What a voucher prints as. Payment / Receipt / Contra: Account (what it was for) and Through (cash / bank); the rest as a journal. */
export async function voucherPrintModel(db: Db, id: string): Promise<VoucherPrintModel> {
  const v = await db.voucher.findUnique({ where: { id }, include: { entries: { orderBy: { sl: 'asc' }, include: { ledger: { select: { name: true, group: true } } } } } });
  if (!v) throw new TRPCError({ code: 'NOT_FOUND', message: 'Voucher not found' });
  const by = v.createdById ? (await db.user.findUnique({ where: { id: v.createdById }, select: { name: true } }))?.name ?? null : null;
  const label = VOUCHER_TYPE_LABEL[v.type];
  const entries = v.entries.map((e) => ({ ledger: e.ledger.name, amount: num(e.amount), cash: isCashBankGroup(e.ledger.group), ref: e.billRef }));
  const dr = entries.filter((e) => e.amount > 0);
  const crs = entries.filter((e) => e.amount < 0);
  const cashLayout = v.type === 'PAYMENT' || v.type === 'RECEIPT' || v.type === 'CONTRA';
  // Account: the non-cash side (for a contra, the ledger money went into); Through: the cash / bank side.
  const accountSide = v.type === 'RECEIPT' ? crs : dr;
  const throughSide = v.type === 'RECEIPT' ? dr : crs;
  const prefix = (amount: number) => (amount > 0 ? ('By' as const) : ('To' as const));
  return {
    company: await company(db),
    title: v.type === 'CREDIT_NOTE' || v.type === 'DEBIT_NOTE' ? label : `${label} Voucher`,
    number: v.number, date: isoDay(v.date)!, layout: cashLayout ? 'cash' : 'journal',
    account: accountSide.map((e) => ({ prefix: prefix(e.amount), ledger: e.ledger, amount: Math.abs(e.amount), ref: e.ref })),
    through: throughSide.map((e) => ({ prefix: prefix(e.amount), ledger: e.ledger, amount: Math.abs(e.amount) })),
    lines: [...dr, ...crs].map((e) => ({ prefix: prefix(e.amount), ledger: e.ledger, debit: e.amount > 0 ? e.amount : 0, credit: e.amount < 0 ? -e.amount : 0, ref: e.ref })),
    narration: v.narration, amount: num(v.amount), cancelled: v.cancelled ? { reason: v.cancelReason } : null,
    receiverSignature: v.type === 'PAYMENT' || v.type === 'CONTRA', enteredBy: by,
  };
}

export async function voucherHtml(db: Db, id: string) {
  const m = await voucherPrintModel(db, id);
  return { html: buildVoucherHtml(m), filename: `${fileSafe(`${m.title}-${m.number}`)}.pdf` };
}

const items = (g: { groups?: TreeGroup[]; ledgers?: { name: string; amount: number }[] }, detailed: boolean) =>
  detailed ? [...(g.groups ?? []).map((s) => ({ label: s.name, amount: s.amount })), ...(g.ledgers ?? []).map((l) => ({ label: l.name, amount: l.amount }))] : [];
const plLine = (l: TSideLine, detailed: boolean): TLine => ({ label: l.label, amount: l.amount, items: detailed ? (l.ledgers ?? []).map((x) => ({ label: x.name, amount: x.amount })) : [], italic: l.kind === 'profit' || l.kind === 'loss' });
const bsLine = (l: BsLine, detailed: boolean): TLine => ({
  label: l.label, amount: l.amount, italic: l.kind === 'difference',
  items: l.kind === 'pl' ? (l.detail ?? []) : items(l, detailed),
});

/** Trial Balance (as on `asOf`), Profit & Loss (`from`–`to`) or Balance Sheet (as on `asOf`). Detailed lists ledgers under groups. */
export async function booksReportHtml(db: Db, report: BooksReport, opts: { from?: string; to?: string; asOf?: string; detailed?: boolean } = {}) {
  const co = await company(db);
  const detailed = opts.detailed ?? true;
  if (report === 'trial-balance') {
    const tb = await booksTrialBalance(db, { asOf: opts.asOf ?? opts.to });
    return {
      html: buildTrialBalanceHtml({ company: co, from: tb.booksFrom, asOf: tb.asOf, rows: tb.rows.filter((r) => detailed || r.kind === 'group'), openingDifference: tb.openingDifference, totals: tb.totals }),
      filename: `Trial-Balance-${tb.asOf}.pdf`,
    };
  }
  if (report === 'profit-loss') {
    const pl = await profitAndLoss(db, { from: opts.from, to: opts.to });
    return {
      html: buildProfitLossHtml({
        company: co, from: pl.from, to: pl.to, grossProfit: pl.grossProfit, netProfit: pl.netProfit,
        trading: { left: pl.trading.debit.map((l) => plLine(l, detailed)), right: pl.trading.credit.map((l) => plLine(l, detailed)), total: pl.trading.total },
        profitLoss: { left: pl.profitLoss.debit.map((l) => plLine(l, detailed)), right: pl.profitLoss.credit.map((l) => plLine(l, detailed)), total: pl.profitLoss.total },
      }),
      filename: `Profit-and-Loss-${pl.from}-to-${pl.to}.pdf`,
    };
  }
  const bs = await balanceSheet(db, { asOf: opts.asOf ?? opts.to });
  return {
    html: buildBalanceSheetHtml({ company: co, asOf: bs.asOf, from: bs.booksFrom, liabilities: bs.liabilities.map((l) => bsLine(l, detailed)), assets: bs.assets.map((l) => bsLine(l, detailed)), total: bs.totals }),
    filename: `Balance-Sheet-${bs.asOf}.pdf`,
  };
}

/** The same page as a PDF. */
export async function htmlToPdf(page: { html: string; filename: string }) {
  return { pdf: await renderHtmlPdf(page.html), filename: page.filename };
}

export const isBooksReport = (s: string): s is BooksReport => (BOOKS_REPORTS as readonly string[]).includes(s);
