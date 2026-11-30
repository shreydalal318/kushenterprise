import 'server-only';
import type { SheetSpec } from '@kush/api/server';
import type { serverApi } from '@/lib/session';

/**
 * Excel versions of the books reports, served by /api/reports/<name>.xlsx (the same route and checks as the
 * other exports): books-trial-balance, books-profit-loss, books-balance-sheet, books-day-book,
 * books-sales-register, books-purchase-register, books-gstr3b. Balance-type reports are as on `to`.
 */
type Api = Awaited<ReturnType<typeof serverApi>>;
type Build = (api: Api, from: string, to: string) => Promise<{ title: string; sheets: SheetSpec[] }>;
const money = (header: string, key: string) => ({ header, key, type: 'money' as const });
const indent = (n: number) => '    '.repeat(n);

interface TLine { label: string; amount: number; items?: { label: string; amount: number }[] }
/** Tally's two-column layout in a sheet: left side | right side, items in the inner column, heads in the outer. */
function tRows(left: TLine[], right: TLine[]) {
  const flat = (ls: TLine[]) => ls.flatMap((l) => [{ p: l.label, i: null as number | null, o: l.amount as number | null }, ...(l.items ?? []).map((x) => ({ p: `${indent(1)}${x.label}`, i: x.amount, o: null }))]);
  const L = flat(left);
  const R = flat(right);
  return Array.from({ length: Math.max(L.length, R.length) }, (_, k) => ({ lp: L[k]?.p ?? '', li: L[k]?.i ?? null, lo: L[k]?.o ?? null, rp: R[k]?.p ?? '', ri: R[k]?.i ?? null, ro: R[k]?.o ?? null }));
}
const tCols = (l: string, r: string) => [
  { header: l, key: 'lp', width: 36 }, money('Amount', 'li'), money('Total', 'lo'),
  { header: r, key: 'rp', width: 36 }, money('Amount', 'ri'), money('Total', 'ro'),
];
const regCols = (party: string, ref?: string) => [
  { header: 'Date', key: 'date', type: 'date' as const }, { header: 'Vch No.', key: 'number', width: 20 }, { header: party, key: 'party', width: 32 }, { header: 'GSTIN', key: 'gstin', width: 18 },
  ...(ref ? [{ header: ref, key: 'ref', width: 18 }] : []),
  money('Taxable', 'taxable'), money('CGST', 'cgst'), money('SGST', 'sgst'), money('IGST', 'igst'), money('Round off', 'roundOff'), money('Total', 'total'), { header: 'Status', key: 'status', width: 12 },
];
const monthCols = [{ header: 'Month', key: 'label', width: 18 }, { header: 'Vouchers', key: 'count', type: 'int' as const }, money('Taxable', 'taxable'), money('CGST', 'cgst'), money('SGST', 'sgst'), money('IGST', 'igst'), money('Round off', 'roundOff'), money('Total', 'total')];

export const BOOKS_EXCEL: Record<string, Build> = {
  'books-trial-balance': async (api, _from, to) => {
    const tb = await api.books.trialBalance({ asOf: to });
    const rows = tb.rows.map((r) => ({ name: `${indent(r.level)}${r.name}`, kind: r.kind === 'group' ? 'Group' : 'Ledger', debit: r.debit || null, credit: r.credit || null }));
    if (tb.openingDifference) rows.push({ name: 'Difference in opening balances', kind: '', debit: tb.openingDifference.debit || null, credit: tb.openingDifference.credit || null });
    return { title: `Trial Balance as on ${to}`, sheets: [{ name: 'Trial Balance', title: `Trial Balance ${tb.booksFrom} to ${tb.asOf} (closing balances)`, columns: [{ header: 'Particulars', key: 'name', width: 44 }, { header: 'Group / ledger', key: 'kind', width: 12 }, money('Debit', 'debit'), money('Credit', 'credit')], rows, totals: { name: 'Grand Total', ...tb.totals } }] };
  },
  'books-profit-loss': async (api, from, to) => {
    const pl = await api.books.profitLoss({ from, to });
    const side = (ls: typeof pl.trading.debit) => ls.map((l) => ({ label: l.label, amount: l.amount, items: (l.ledgers ?? []).map((x) => ({ label: x.name, amount: x.amount })) }));
    const rows = [...tRows(side(pl.trading.debit), side(pl.trading.credit)), { lp: 'Total', li: null, lo: pl.trading.total, rp: 'Total', ri: null, ro: pl.trading.total },
      { lp: '', li: null, lo: null, rp: '', ri: null, ro: null },
      ...tRows(side(pl.profitLoss.debit), side(pl.profitLoss.credit))];
    return { title: `Profit & Loss A/c ${pl.from} to ${pl.to}`, sheets: [{ name: 'Profit & Loss', title: `Profit & Loss A/c ${pl.from} to ${pl.to}`, columns: tCols('Particulars (Dr)', 'Particulars (Cr)'), rows, totals: { lp: 'Total', lo: pl.profitLoss.total, rp: 'Total', ro: pl.profitLoss.total } }] };
  },
  'books-balance-sheet': async (api, _from, to) => {
    const bs = await api.books.balanceSheet({ asOf: to });
    const side = (ls: typeof bs.assets) => ls.map((l) => ({
      label: l.label, amount: l.amount,
      items: l.kind === 'pl' ? (l.detail ?? []) : [...(l.groups ?? []).map((g) => ({ label: g.name, amount: g.amount })), ...(l.ledgers ?? []).map((x) => ({ label: x.name, amount: x.amount }))],
    }));
    return { title: `Balance Sheet as at ${bs.asOf}`, sheets: [{ name: 'Balance Sheet', title: `Balance Sheet as at ${bs.asOf}`, columns: tCols('Liabilities', 'Assets'), rows: tRows(side(bs.liabilities), side(bs.assets)), totals: { lp: 'Total', lo: bs.totals.liabilities, rp: 'Total', ro: bs.totals.assets } }] };
  },
  'books-day-book': async (api, from, to) => {
    const b = await api.books.dayBook({ from, to, limit: 5000 });
    return { title: `Day Book ${from} to ${to}`, sheets: [{ name: 'Day Book', columns: [
      { header: 'Date', key: 'date', type: 'date' }, { header: 'Particulars', key: 'particulars', width: 34 }, { header: 'Vch Type', key: 'vchType', width: 14 }, { header: 'Vch No.', key: 'number', width: 20 },
      money('Debit', 'debit'), money('Credit', 'credit'), { header: 'Narration', key: 'narration', width: 44 }, { header: 'Status', key: 'status', width: 12 },
    ], rows: b.rows.map((r) => ({ ...r, debit: r.debit || null, credit: r.credit || null, status: r.cancelled ? 'Cancelled' : '' })), totals: { particulars: `${b.totals.count} voucher(s)`, debit: b.totals.debit, credit: b.totals.credit } }] };
  },
  'books-sales-register': async (api, from, to) => {
    const r = await api.books.salesRegister({ from, to });
    return { title: `Sales Register ${r.from} to ${r.to}`, sheets: [
      { name: 'Months', columns: monthCols, rows: r.months, totals: { label: 'Total', ...r.totals } },
      { name: 'Vouchers', columns: regCols('Party'), rows: r.rows.map((x) => ({ ...x, status: x.cancelled ? 'Cancelled' : '' })), totals: { party: 'Total', ...r.totals } },
    ] };
  },
  'books-purchase-register': async (api, from, to) => {
    const r = await api.books.purchaseRegister({ from, to });
    return { title: `Purchase Register ${r.from} to ${r.to}`, sheets: [
      { name: 'Months', columns: monthCols, rows: r.months, totals: { label: 'Total', ...r.totals } },
      { name: 'Vouchers', columns: regCols('Supplier', 'Supplier bill no.'), rows: r.rows.map((x) => ({ ...x, status: x.cancelled ? 'Cancelled' : '' })), totals: { party: 'Total', ...r.totals } },
    ] };
  },
  'books-gstr3b': async (api, _from, to) => {
    const g = await api.books.gstr3b({ month: to.slice(0, 7) });
    const row = (section: string, description: string, t: { taxable?: number; igst?: number; cgst?: number; sgst?: number }) => ({ section, description, taxable: t.taxable ?? null, igst: t.igst ?? null, cgst: t.cgst ?? null, sgst: t.sgst ?? null });
    return { title: `GSTR-3B ${g.month}`, sheets: [{ name: 'GSTR-3B', title: `GSTR-3B summary for ${g.month} (${g.from} to ${g.to})`, columns: [
      { header: 'Table', key: 'section', width: 10 }, { header: 'Description', key: 'description', width: 52 }, money('Taxable value', 'taxable'), money('IGST', 'igst'), money('CGST', 'cgst'), money('SGST', 'sgst'),
    ], rows: [
      row('3.1(a)', 'Outward taxable supplies (other than zero rated, nil rated and exempted)', g.outward),
      row('', '   Tax invoices', g.outward.sales),
      row('', '   Less: credit notes', g.outward.creditNotes),
      row('3.1(c)', 'Other outward supplies (nil rated, exempted)', { taxable: g.nilExempt.taxable }),
      row('4(A)(5)', 'All other ITC', { igst: g.itc.igst, cgst: g.itc.cgst, sgst: g.itc.sgst }),
      row('', '   Supplier bills', g.itc.purchases),
      row('', '   Less: debit notes (returns to suppliers)', g.itc.debitNotes),
      row('', '   GST on expenses (payments, journals)', g.itc.other),
      row('', 'Net tax (output − ITC)', g.net),
      row('', 'Tax payable', g.payable),
      row('', 'ITC carried forward', g.creditCarried),
    ] }] };
  },
};
