/**
 * Books printed the way Tally prints them: any ledger's Ledger Account, a Payment / Receipt / Contra /
 * Journal voucher, the Trial Balance, the Profit & Loss A/c and the Balance Sheet (two-column T-format).
 * Every page has the company centred at the top, then the report name and its period, as in Tally.
 */
import { amountInWords, formatINR, tallyDate } from '@kush/core';
import { fontCss } from './template';

export interface BooksCompany { name: string; addressLines: string[]; gstin?: string | null; phone?: string | null; email?: string | null }

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const r2 = (n: number) => Math.round(n * 100) / 100;
/** Blank for zero; a minus in Tally's "(-)" style for amounts on the wrong side. */
const amt = (n: number | null | undefined) => (n == null || r2(n) === 0 ? '' : n < 0 ? `(-)${formatINR(-n)}` : formatINR(n));
const amt0 = (n: number) => (r2(n) === 0 ? '0.00' : n < 0 ? `(-)${formatINR(-n)}` : formatINR(n));

const baseCss = `${fontCss}
@page { size: A4; margin: 12mm 12mm 14mm; }
@media screen { body { padding: 10mm 12mm; max-width: 186mm; margin: 0 auto; background: #fff; } }
body { font-family: Inter, Arial, sans-serif; font-size: 8.2pt; color: #000; margin: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.head { text-align: center; line-height: 1.4; margin-bottom: 3mm; }
.co { font-size: 12pt; font-weight: 700; }
.ttl { font-size: 10.5pt; font-weight: 700; margin-top: 3mm; }
.sub { font-size: 8.4pt; margin-top: .6mm; }
.period { margin-top: 1.5mm; font-weight: 600; }
table { width: 100%; border-collapse: collapse; }
th { font-weight: 600; text-align: left; padding: 1.2mm 1.4mm; border-top: .8pt solid #000; border-bottom: .8pt solid #000; }
td { padding: .8mm 1.4mm; vertical-align: top; }
th.r, td.r { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
.nar { font-style: italic; font-size: 7.4pt; color: #333; }
.muted { color: #555; }
tr.grand td { border-top: .6pt solid #000; border-bottom: 1.6pt double #000; font-weight: 700; padding: 1.2mm 1.4mm; }
.foot { margin-top: 5mm; font-size: 7.2pt; color: #333; }
.stamp { display: inline-block; border: 1.2pt solid #b42318; color: #b42318; font-weight: 700; padding: .6mm 3mm; letter-spacing: .06em; margin-top: 2mm; }
`;

function companyHead(c: BooksCompany, title: string, sub?: string | null, period?: string | null) {
  return `<div class="head">
  <div class="co">${esc(c.name)}</div>
  ${c.addressLines.map((l) => `<div>${esc(l)}</div>`).join('')}
  ${c.gstin ? `<div>GSTIN/UIN: ${esc(c.gstin)}</div>` : ''}
  ${c.phone || c.email ? `<div>${[c.phone && `Contact: ${esc(c.phone)}`, c.email && `E-Mail: ${esc(c.email)}`].filter(Boolean).join(' · ')}</div>` : ''}
  <div class="ttl">${esc(title)}</div>
  ${sub ? `<div class="sub">${sub}</div>` : ''}
  ${period ? `<div class="period">${esc(period)}</div>` : ''}
</div>`;
}

const page = (title: string, css: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${baseCss}${css}</style></head><body>${body}</body></html>`;

// ------------------------------------------------------------------ ledger account

export interface LedgerAccountModel {
  company: BooksCompany;
  ledger: { name: string; groupName: string; lines?: string[] };
  from: string;
  to: string;
  opening: number;
  closing: number;
  rows: { date: string; particulars: string; vchType: string; vchNo: string; narration?: string | null; debit: number; credit: number; details?: { ledger: string; amount: number }[] }[];
}

/** Tally's Ledger Account: Date / Particulars (To … debit, By … credit) / Vch Type / Vch No. / Debit / Credit, closing balance on the short side. */
export function buildLedgerAccountHtml(m: LedgerAccountModel) {
  const openDr = m.opening > 0 ? m.opening : 0;
  const openCr = m.opening < 0 ? -m.opening : 0;
  const totalDr = r2(openDr + m.rows.reduce((t, r) => t + r.debit, 0));
  const totalCr = r2(openCr + m.rows.reduce((t, r) => t + r.credit, 0));
  const closeDr = m.closing < 0 ? -m.closing : 0;
  const closeCr = m.closing > 0 ? m.closing : 0;
  const grand = r2(Math.max(totalDr + closeDr, totalCr + closeCr));
  const line = (date: string, particulars: string, vchType: string, vchNo: string, debit: number, credit: number, extra = '', cls = '') =>
    `<tr class="${cls}"><td class="dt">${esc(date)}</td><td>${particulars}${extra}</td><td class="nw">${esc(vchType)}</td><td class="nw">${esc(vchNo)}</td><td class="r">${amt(debit)}</td><td class="r">${amt(credit)}</td></tr>`;
  const body = [
    m.opening ? line(tallyDate(m.from), '<b>Opening Balance</b>', '', '', openDr, openCr) : '',
    ...m.rows.map((r) => line(tallyDate(r.date), esc(r.particulars), r.vchType, r.vchNo, r.debit, r.credit,
      `${r.details?.length ? `<div class="det">${r.details.map((d) => `<div>${esc(d.ledger)} <span class="r">${formatINR(Math.abs(d.amount))} ${d.amount < 0 ? 'Cr' : 'Dr'}</span></div>`).join('')}</div>` : ''}${r.narration ? `<div class="nar">${esc(r.narration)}</div>` : ''}`)),
  ].join('');
  const css = `td.dt { white-space: nowrap; width: 17mm; } td.r { width: 25mm; } td.nw { white-space: nowrap; } .det { font-size: 7.2pt; color: #333; padding-left: 3mm; } .det .r { margin-left: 2mm; }
tr.sub td { border-top: .6pt solid #000; font-weight: 600; padding-top: 1.2mm; } tr.close td { font-weight: 600; }`;
  return page(`Ledger Account ${m.ledger.name}`, css, `
${companyHead(m.company, m.ledger.name, `Ledger Account${m.ledger.groupName ? ` · ${esc(m.ledger.groupName)}` : ''}${(m.ledger.lines ?? []).map((l) => `<div>${esc(l)}</div>`).join('')}`, `${tallyDate(m.from)} to ${tallyDate(m.to)}`)}
<table>
  <thead><tr><th>Date</th><th>Particulars</th><th>Vch Type</th><th>Vch No.</th><th class="r">Debit</th><th class="r">Credit</th></tr></thead>
  <tbody>
    ${body || '<tr><td colspan="6" style="text-align:center;padding:6mm">No entries in this period.</td></tr>'}
    <tr class="sub"><td></td><td></td><td></td><td></td><td class="r">${formatINR(totalDr)}</td><td class="r">${formatINR(totalCr)}</td></tr>
    ${m.closing ? line('', `<b>${m.closing > 0 ? 'By' : 'To'} Closing Balance</b>`, '', '', closeDr, closeCr, '', 'close') : ''}
    <tr class="grand"><td></td><td></td><td></td><td></td><td class="r">${formatINR(grand)}</td><td class="r">${formatINR(grand)}</td></tr>
  </tbody>
</table>
<p class="foot">Closing balance as on ${esc(tallyDate(m.to))}: <b>${formatINR(Math.abs(m.closing))} ${m.closing < 0 ? 'Cr' : 'Dr'}</b>. This is a computer generated ledger.</p>`);
}

// ------------------------------------------------------------------ voucher

export interface VoucherPrintModel {
  company: BooksCompany;
  /** "Payment Voucher", "Receipt Voucher", "Contra Voucher", "Journal Voucher"… */
  title: string;
  number: string;
  date: string;
  /** Payment, Receipt and Contra print as Account / Through with one Amount column; everything else as a journal. */
  layout: 'cash' | 'journal';
  account: { prefix: 'By' | 'To'; ledger: string; amount: number; ref?: string | null }[];
  through: { prefix: 'By' | 'To'; ledger: string; amount: number }[];
  lines: { prefix: 'By' | 'To'; ledger: string; debit: number; credit: number; ref?: string | null }[];
  narration?: string | null;
  amount: number;
  cancelled?: { reason: string | null } | null;
  receiverSignature: boolean;
  enteredBy?: string | null;
}

/** A Tally voucher print: company, "Payment Voucher No. … Dated …", Particulars with By (Dr) / To (Cr), amount in words, signatures. */
export function buildVoucherHtml(m: VoucherPrintModel) {
  const css = `
.meta { display: flex; justify-content: space-between; margin: 2mm 0 1mm; font-size: 8.6pt; }
.meta b { font-weight: 700; }
table.v td.p { padding-left: 4mm; }
table.v td.lbl { font-weight: 600; padding-top: 2mm; }
table.v td.r { width: 32mm; }
.words { margin-top: 1mm; }
.sigs { display: flex; justify-content: space-between; margin-top: 16mm; font-size: 8.4pt; }
.sigs div { border-top: .6pt solid #000; padding-top: 1mm; min-width: 50mm; text-align: center; }
.sigs .only { margin-left: auto; }
`;
  const head = `${companyHead(m.company, m.title)}
<div class="meta"><span>No. : <b>${esc(m.number)}</b></span><span>Dated : <b>${esc(tallyDate(m.date))}</b></span></div>`;
  const ref = (r?: string | null) => (r ? `<div class="nar">Bill ref: ${esc(r)}</div>` : '');
  const tail = `
${m.narration ? `<tr><td class="lbl" colspan="3">On Account of :</td></tr><tr><td class="p nar" colspan="3">${esc(m.narration)}</td></tr>` : ''}
<tr><td class="lbl" colspan="3">Amount (in words) :</td></tr>
<tr><td class="p words" colspan="3"><b>${esc(amountInWords(m.amount))}</b></td></tr>`;
  let table: string;
  if (m.layout === 'cash') {
    table = `<table class="v">
  <thead><tr><th>Particulars</th><th class="r">Amount</th></tr></thead>
  <tbody>
    <tr><td class="lbl" colspan="2">Account :</td></tr>
    ${m.account.map((a) => `<tr><td class="p">${a.prefix} ${esc(a.ledger)}${ref(a.ref)}</td><td class="r">${formatINR(a.amount)}</td></tr>`).join('')}
    <tr><td class="lbl" colspan="2">Through :</td></tr>
    ${m.through.map((a) => `<tr><td class="p">${a.prefix} ${esc(a.ledger)}</td><td class="r">${m.through.length > 1 ? formatINR(a.amount) : ''}</td></tr>`).join('')}
    ${m.narration ? `<tr><td class="lbl" colspan="2">On Account of :</td></tr><tr><td class="p nar" colspan="2">${esc(m.narration)}</td></tr>` : ''}
    <tr><td class="lbl" colspan="2">Amount (in words) :</td></tr>
    <tr class="grand"><td class="p"><b>${esc(amountInWords(m.amount))}</b></td><td class="r">₹ ${formatINR(m.amount)}</td></tr>
  </tbody>
</table>`;
  } else {
    const dr = r2(m.lines.reduce((t, l) => t + l.debit, 0));
    const cr = r2(m.lines.reduce((t, l) => t + l.credit, 0));
    table = `<table class="v">
  <thead><tr><th>Particulars</th><th class="r">Debit</th><th class="r">Credit</th></tr></thead>
  <tbody>
    ${m.lines.map((l) => `<tr><td class="${l.prefix === 'To' ? 'p' : ''}">${l.prefix} ${esc(l.ledger)}${ref(l.ref)}</td><td class="r">${amt(l.debit)}</td><td class="r">${amt(l.credit)}</td></tr>`).join('')}
    ${tail}
    <tr class="grand"><td></td><td class="r">₹ ${formatINR(dr)}</td><td class="r">₹ ${formatINR(cr)}</td></tr>
  </tbody>
</table>`;
  }
  return page(`${m.title} ${m.number}`, css, `${head}${table}
${m.cancelled ? `<div><span class="stamp">CANCELLED</span>${m.cancelled.reason ? ` <span class="muted">${esc(m.cancelled.reason)}</span>` : ''}</div>` : ''}
<div class="sigs">${m.receiverSignature ? "<div>Receiver's Signature</div>" : ''}<div class="${m.receiverSignature ? '' : 'only'}">Authorised Signatory</div></div>
${m.enteredBy ? `<p class="foot">Entered by ${esc(m.enteredBy)}. This is a computer generated voucher.</p>` : ''}`);
}

// ------------------------------------------------------------------ trial balance

export interface TbPrintModel {
  company: BooksCompany;
  from: string;
  asOf: string;
  rows: { name: string; level: number; kind: 'group' | 'ledger'; debit: number; credit: number }[];
  openingDifference: { debit: number; credit: number } | null;
  totals: { debit: number; credit: number };
}

/** Tally's Trial Balance: Particulars with groups (bold) and their ledgers indented, Closing Balance Debit / Credit. */
export function buildTrialBalanceHtml(m: TbPrintModel) {
  const css = `td.r { width: 30mm; } tr.g0 td { font-weight: 700; padding-top: 1.4mm; } tr.g1 td.n { padding-left: 5mm; font-weight: 600; } tr.l td.n { font-style: italic; } tr.l td { font-size: 7.6pt; color: #222; } tr.diff td { font-style: italic; padding-top: 1.6mm; }
th.c { text-align: center; border-bottom: 0; }`;
  const rows = m.rows.map((r) => {
    const pad = r.kind === 'ledger' ? 5 + r.level * 4 : r.level * 5;
    const cls = r.kind === 'group' ? `g${Math.min(r.level, 1)}` : 'l';
    return `<tr class="${cls}"><td class="n" style="padding-left:${1.4 + pad}mm">${esc(r.name)}</td><td class="r">${amt(r.debit)}</td><td class="r">${amt(r.credit)}</td></tr>`;
  }).join('');
  return page('Trial Balance', css, `
${companyHead(m.company, 'Trial Balance', null, `${tallyDate(m.from)} to ${tallyDate(m.asOf)}`)}
<table>
  <thead><tr><th rowspan="2">Particulars</th><th class="r c" colspan="2">Closing Balance</th></tr><tr><th class="r">Debit</th><th class="r">Credit</th></tr></thead>
  <tbody>
    ${rows || '<tr><td colspan="3" style="text-align:center;padding:6mm">No balances.</td></tr>'}
    ${m.openingDifference ? `<tr class="diff"><td class="n">Difference in opening balances</td><td class="r">${amt(m.openingDifference.debit)}</td><td class="r">${amt(m.openingDifference.credit)}</td></tr>` : ''}
    <tr class="grand"><td>Grand Total</td><td class="r">${formatINR(m.totals.debit)}</td><td class="r">${formatINR(m.totals.credit)}</td></tr>
  </tbody>
</table>`);
}

// ------------------------------------------------------------------ T-format (P&L, Balance Sheet)

/** One entry on a side: a heading with its total in the outer column, and its items in the inner column. */
export interface TLine { label: string; amount: number; items?: { label: string; amount: number; level?: number }[]; strong?: boolean; italic?: boolean }
export interface TSection { left: TLine[]; right: TLine[]; total: number }

type Cell = { label: string; inner: string; outer: string; cls: string; pad: number };
function flatten(lines: TLine[]): Cell[] {
  const out: Cell[] = [];
  for (const l of lines) {
    out.push({ label: l.label, inner: '', outer: amt0(l.amount), cls: l.italic ? 'it' : 'hd', pad: 0 });
    for (const i of l.items ?? []) out.push({ label: i.label, inner: amt(i.amount) || '0.00', outer: '', cls: 'item', pad: 3 + (i.level ?? 0) * 3 });
  }
  return out;
}

function tSection(s: TSection) {
  const L = flatten(s.left);
  const R = flatten(s.right);
  const n = Math.max(L.length, R.length);
  const cell = (c: Cell | undefined) => (c
    ? `<td class="lb ${c.cls}" style="padding-left:${1.4 + c.pad}mm">${esc(c.label)}</td><td class="r in ${c.cls}">${c.inner}</td><td class="r out ${c.cls}">${c.outer}</td>`
    : '<td class="lb"></td><td class="r in"></td><td class="r out"></td>');
  const rows = Array.from({ length: n }, (_, i) => `<tr>${cell(L[i])}${cell(R[i]).replace('class="lb', 'class="sep lb')}</tr>`).join('');
  return `${rows}<tr class="grand"><td class="lb">Total</td><td></td><td class="r out">${formatINR(s.total)}</td><td class="sep lb">Total</td><td></td><td class="r out">${formatINR(s.total)}</td></tr>`;
}

const tCss = `
table.t { table-layout: fixed; }
table.t td, table.t th { padding: .7mm 1.2mm; }
table.t col.lb { width: auto; } table.t col.n { width: 19mm; }
table.t td.sep, table.t th.sep { border-left: .8pt solid #000; }
td.hd { font-weight: 700; padding-top: 1.2mm; } td.it { font-style: italic; font-weight: 600; padding-top: 1.2mm; }
td.item { font-size: 7.4pt; font-style: italic; color: #222; }
td.r.in { color: #222; }
tr.gap td { height: 3mm; }
`;
const tHead = (left: string, right: string, sub?: [string, string]) => `<colgroup><col class="lb"><col class="n"><col class="n"><col class="lb"><col class="n"><col class="n"></colgroup>
<thead><tr><th colspan="3">${esc(left)}${sub ? `<div class="muted" style="font-weight:400">${esc(sub[0])}</div>` : ''}</th><th class="sep" colspan="3">${esc(right)}${sub ? `<div class="muted" style="font-weight:400">${esc(sub[1])}</div>` : ''}</th></tr></thead>`;

export interface PlPrintModel { company: BooksCompany; from: string; to: string; trading: TSection; profitLoss: TSection; grossProfit: number; netProfit: number }

/** Tally's Profit & Loss A/c: trading part (to Gross Profit) and then the profit & loss part (to Nett Profit), side by side. */
export function buildProfitLossHtml(m: PlPrintModel) {
  return page('Profit & Loss A/c', tCss, `
${companyHead(m.company, 'Profit & Loss A/c', null, `${tallyDate(m.from)} to ${tallyDate(m.to)}`)}
<table class="t">
  ${tHead('Particulars', 'Particulars')}
  <tbody>
    ${tSection(m.trading)}
    <tr class="gap"><td colspan="3"></td><td class="sep" colspan="3"></td></tr>
    ${tSection(m.profitLoss)}
  </tbody>
</table>
<p class="foot">Gross ${m.grossProfit >= 0 ? 'Profit' : 'Loss'}: <b>${formatINR(Math.abs(m.grossProfit))}</b> · Nett ${m.netProfit >= 0 ? 'Profit' : 'Loss'}: <b>${formatINR(Math.abs(m.netProfit))}</b>. Opening and closing stock are valued at cost from the stock register.</p>`);
}

export interface BsPrintModel { company: BooksCompany; asOf: string; from: string; liabilities: TLine[]; assets: TLine[]; total: { liabilities: number; assets: number } }

/** Tally's Balance Sheet: Liabilities on the left, Assets on the right, as on a date. */
export function buildBalanceSheetHtml(m: BsPrintModel) {
  const total = Math.max(m.total.liabilities, m.total.assets);
  return page('Balance Sheet', tCss, `
${companyHead(m.company, 'Balance Sheet', null, `as at ${tallyDate(m.asOf)}`)}
<table class="t">
  ${tHead('Liabilities', 'Assets', [`as at ${tallyDate(m.asOf)}`, `as at ${tallyDate(m.asOf)}`])}
  <tbody>${tSection({ left: m.liabilities, right: m.assets, total })}</tbody>
</table>
${r2(m.total.liabilities) !== r2(m.total.assets) ? `<p class="foot"><b>The two sides differ by ${formatINR(Math.abs(m.total.liabilities - m.total.assets))}.</b></p>` : ''}`);
}
