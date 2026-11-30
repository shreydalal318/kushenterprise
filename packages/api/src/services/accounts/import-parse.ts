/**
 * Reading what other accounting software exports, with no database access (pure, unit-tested):
 *  - TallyPrime XML: masters (GROUP / LEDGER with opening balances and bill-wise openings) and the
 *    Trial Balance report export.
 *  - Excel (.xlsx) and CSV from Tally, Marg ERP, Busy and the like, read through a column mapping
 *    (header names differ by software and version), for ledgers with openings, pending bills and
 *    trial balances.
 * Sign convention out of here is the app's: + Debit, − Credit. Tally XML writes debits as negative
 * numbers and credits as positive (see integrations/tally.ts), so its amounts are flipped on the way in.
 */
import { ACCOUNT_GROUPS, addDays, INDIAN_STATES, round2, stateByCode, type AccountGroupKey } from '@kush/core';
import { readSpreadsheet } from '../import/read';

// ------------------------------------------------------------------ bytes → text

/** UTF-16 (Tally's usual XML export, with a byte-order mark) or UTF-8. */
export function decodeText(buf: Buffer): string {
  let s: string;
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) s = buf.subarray(2).toString('utf16le');
  else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2));
    swapped.swap16();
    s = swapped.toString('utf16le');
  } else if (buf.length >= 4 && buf[0] === 0x3c && buf[1] === 0x00 && buf[2] !== 0x00) s = buf.toString('utf16le'); // UTF-16LE without BOM
  else s = buf.toString('utf8').replace(/^﻿/, '');
  return s;
}

export type FileKind = 'xml' | 'xlsx' | 'xls' | 'csv';
export function sniffFile(buf: Buffer, fileName = ''): FileKind {
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return 'xlsx';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return 'xls';
  const head = decodeText(buf.subarray(0, 4000)).trimStart();
  if (/<ENVELOPE|<TALLYMESSAGE/i.test(head)) return 'xml';
  if (/\.xml$/i.test(fileName) && !/urn:schemas-microsoft-com:office:spreadsheet/i.test(head)) return 'xml';
  return 'csv';
}

// ------------------------------------------------------------------ a small XML reader

export interface XNode { name: string; attrs: Record<string, string>; children: XNode[]; text: string }

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITY[e.toLowerCase()] ?? m;
  });
}
/** Tally puts control characters in names ("&#4; Primary") and CR/LF in addresses. */
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/\s+/g, ' ').trim();

/**
 * Lenient XML → tree. Handles declarations, comments, CDATA, DOCTYPE, quoted attributes, self-closing
 * tags and unbalanced end tags (Tally's exports are well-formed, but hand-edited files may not be).
 */
export function parseXml(src: string): XNode {
  const root: XNode = { name: '#root', attrs: {}, children: [], text: '' };
  const stack: XNode[] = [root];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { stack.at(-1)!.text += decodeEntities(src.slice(i)); break; }
    if (lt > i) stack.at(-1)!.text += decodeEntities(src.slice(i, lt));
    if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; continue; }
    if (src.startsWith('<![CDATA[', lt)) { const e = src.indexOf(']]>', lt + 9); stack.at(-1)!.text += src.slice(lt + 9, e < 0 ? n : e); i = e < 0 ? n : e + 3; continue; }
    if (src[lt + 1] === '?' || src[lt + 1] === '!') { const e = src.indexOf('>', lt); i = e < 0 ? n : e + 1; continue; }
    // Find the end of the tag, skipping '>' inside quoted attribute values.
    let j = lt + 1;
    let quote = '';
    for (; j < n; j++) {
      const c = src[j]!;
      if (quote) { if (c === quote) quote = ''; } else if (c === '"' || c === "'") quote = c; else if (c === '>') break;
    }
    const raw = src.slice(lt + 1, j);
    i = j + 1;
    if (raw.startsWith('/')) {
      const name = raw.slice(1).trim().toUpperCase();
      const at = stack.map((s) => s.name).lastIndexOf(name);
      if (at > 0) stack.length = at;
      continue;
    }
    const selfClosing = raw.endsWith('/');
    const body = selfClosing ? raw.slice(0, -1) : raw;
    const m = /^([^\s/]+)/.exec(body);
    if (!m) continue;
    const node: XNode = { name: m[1]!.toUpperCase(), attrs: {}, children: [], text: '' };
    const attrRe = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let a: RegExpExecArray | null;
    const rest = body.slice(m[1]!.length);
    while ((a = attrRe.exec(rest))) node.attrs[a[1]!.toUpperCase()] = decodeEntities(a[3] ?? a[4] ?? '');
    stack.at(-1)!.children.push(node);
    if (!selfClosing) stack.push(node);
  }
  return root;
}

export const kids = (n: XNode | undefined, name: string) => (n ? n.children.filter((c) => c.name === name) : []);
export const kid = (n: XNode | undefined, name: string) => n?.children.find((c) => c.name === name);
/** Text of a direct child (cleaned), or ''. */
export const kidText = (n: XNode | undefined, name: string) => clean(kid(n, name)?.text ?? '');
/** All nodes with this name anywhere below, not descending into a match. */
export function findAll(n: XNode, name: string, out: XNode[] = []): XNode[] {
  for (const c of n.children) {
    if (c.name === name) out.push(c);
    else findAll(c, name, out);
  }
  return out;
}
const firstDeep = (n: XNode | undefined, name: string): XNode | undefined => (n ? findAll(n, name)[0] : undefined);

// ------------------------------------------------------------------ amounts, dates, names

export interface ParsedAmount { value: number; side: 'Dr' | 'Cr' | null; negative: boolean }
/** "1,25,000.00 Dr", "(500)", "-1200.50", "₹ 300 Cr", "Rs.45" → magnitude, any Dr/Cr word, and its sign. */
export function parseAmount(raw: unknown): ParsedAmount | null {
  if (raw == null) return null;
  let t = String(raw).trim();
  if (!t) return null;
  let side: 'Dr' | 'Cr' | null = null;
  const sm = /(?<![a-z])(dr|cr)\.?\s*$/i.exec(t) ?? /^\s*(dr|cr)\.?(?![a-z])/i.exec(t);
  if (sm) { side = sm[1]!.toLowerCase() === 'dr' ? 'Dr' : 'Cr'; t = t.replace(sm[0], ''); }
  t = t.replace(/₹|rs\.?|inr/gi, '').replace(/[,\s]/g, '');
  let negative = false;
  if (/^\(.*\)$/.test(t)) { negative = true; t = t.slice(1, -1); }
  if (t.startsWith('-')) { negative = !negative; t = t.slice(1); } else if (t.endsWith('-')) { negative = !negative; t = t.slice(0, -1); }
  if (t.startsWith('+')) t = t.slice(1);
  if (!t) return side ? { value: 0, side, negative } : null;
  if (!/^\d*\.?\d+$/.test(t)) return null;
  return { value: round2(Number(t)), side, negative };
}
/** Tally XML: a Dr/Cr word wins; otherwise negative = Debit. Returned as the app's +Dr / −Cr. */
export function tallyAmount(raw: string): number {
  const a = parseAmount(raw);
  if (!a || a.value === 0) return 0;
  if (a.side) return a.side === 'Dr' ? a.value : -a.value;
  return a.negative ? a.value : -a.value;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const monthOf = (s: string) => MONTHS[s.toLowerCase().slice(0, 4)] ?? MONTHS[s.toLowerCase().slice(0, 3)] ?? null;
const pad = (n: number) => String(n).padStart(2, '0');
function validDay(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : null;
}
const year4 = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));
/**
 * Dates as these programs write them: YYYY-MM-DD, YYYYMMDD (Tally XML), DD-MM-YYYY, DD/MM/YY, DD.MM.YYYY,
 * 1-Apr-25, 1 Apr 2025, Apr 1, 2025 and Excel serial numbers. Day-first, as everywhere in India.
 */
export function parseDate(raw: unknown): string | null {
  if (raw == null) return null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.toISOString().slice(0, 10);
  const t = String(raw).trim();
  if (!t) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) return validDay(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(t);
  if (m) return validDay(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(t);
  if (m) return validDay(year4(m[3]!), +m[2]!, +m[1]!);
  m = /^(\d{1,2})[-/.\s]+([a-z]{3,9})[-/.,\s]+(\d{2}|\d{4})$/i.exec(t);
  if (m) {
    const mon = monthOf(m[2]!);
    return mon ? validDay(year4(m[3]!), mon, +m[1]!) : null;
  }
  m = /^([a-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$/i.exec(t);
  if (m) {
    const mon = monthOf(m[1]!);
    return mon ? validDay(+m[3]!, mon, +m[2]!) : null;
  }
  if (/^\d{5}(\.\d+)?$/.test(t)) {
    const serial = Number(t);
    if (serial > 20000 && serial < 80000) return new Date(Math.round((serial - 25569) * 86400000)).toISOString().slice(0, 10);
  }
  return null;
}

/** "30 Days", "45", "30 days" → 30; a date (Tally allows a due date instead) → that date. */
export function parseCreditPeriod(raw: string): { days: number | null; dueDate: string | null } {
  const t = clean(raw);
  if (!t) return { days: null, dueDate: null };
  const d = /^(\d{1,4})\s*(days?)?$/i.exec(t);
  if (d) return { days: Number(d[1]), dueDate: null };
  const date = parseDate(t);
  return { days: null, dueDate: date };
}

/** For matching names: lower case, punctuation as spaces ("A/c" ≈ "A C"), single spaces. */
export const normName = (s: string) => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

// ------------------------------------------------------------------ Tally groups → the app's groups

const G = (k: AccountGroupKey) => k;
/** Tally's predefined (reserved) groups, and the names Marg / Busy use for the same heads. */
const RESERVED: Record<string, AccountGroupKey> = Object.fromEntries(Object.entries({
  'capital account': G('CAPITAL'), 'capital accounts': G('CAPITAL'), 'reserves and surplus': G('CAPITAL'), 'retained earnings': G('CAPITAL'), 'profit and loss a c': G('CAPITAL'),
  'loans liability': G('LOANS_LIABILITY'), 'secured loans': G('LOANS_LIABILITY'), 'unsecured loans': G('LOANS_LIABILITY'),
  'bank od a c': G('LOANS_LIABILITY'), 'bank od accounts': G('LOANS_LIABILITY'), 'bank occ a c': G('LOANS_LIABILITY'), 'bank o d account': G('LOANS_LIABILITY'), 'bank od account': G('LOANS_LIABILITY'),
  'current liabilities': G('CURRENT_LIABILITIES'), 'branch divisions': G('CURRENT_LIABILITIES'),
  'duties and taxes': G('DUTIES_TAXES'), 'provisions': G('PROVISIONS'), 'provisions expenses payable': G('PROVISIONS'),
  'sundry creditors': G('SUNDRY_CREDITORS'),
  'fixed assets': G('FIXED_ASSETS'), 'investments': G('INVESTMENTS'),
  'current assets': G('CURRENT_ASSETS'), 'misc expenses asset': G('CURRENT_ASSETS'),
  'bank accounts': G('BANK_ACCOUNTS'), 'cash in hand': G('CASH_IN_HAND'),
  'deposits asset': G('DEPOSITS'), 'loans and advances asset': G('LOANS_ADVANCES'),
  'stock in hand': G('STOCK_IN_HAND'), 'sundry debtors': G('SUNDRY_DEBTORS'),
  'suspense a c': G('SUSPENSE'), 'suspense account': G('SUSPENSE'),
  'sales accounts': G('SALES'), 'sales account': G('SALES'), 'sale': G('SALES'),
  'purchase accounts': G('PURCHASE'), 'purchase account': G('PURCHASE'), 'purchase': G('PURCHASE'),
  'direct incomes': G('DIRECT_INCOMES'), 'income direct': G('DIRECT_INCOMES'), 'income direct opr': G('DIRECT_INCOMES'),
  'indirect incomes': G('INDIRECT_INCOMES'), 'income indirect': G('INDIRECT_INCOMES'),
  'direct expenses': G('DIRECT_EXPENSES'), 'expenses direct': G('DIRECT_EXPENSES'), 'expenses direct mfg': G('DIRECT_EXPENSES'),
  'indirect expenses': G('INDIRECT_EXPENSES'), 'expenses indirect': G('INDIRECT_EXPENSES'), 'expenses indirect admn': G('INDIRECT_EXPENSES'),
})) as Record<string, AccountGroupKey>;
for (const g of ACCOUNT_GROUPS) RESERVED[normName(g.name)] ??= g.key;
for (const g of ACCOUNT_GROUPS) RESERVED[normName(g.key)] ??= g.key; // "SUNDRY_DEBTORS" typed as a group works too

/** One of Tally's / the app's own group names, exactly (ignoring case and punctuation). */
export const reservedGroup = (name: string | null | undefined): AccountGroupKey | null => (name ? RESERVED[normName(name)] ?? null : null);

/** Keyword rules for group names typed in a spreadsheet ("Debtors - Surat", "Bank O/D"). */
export function guessGroup(name: string | null | undefined): AccountGroupKey | null {
  if (!name) return null;
  const exact = reservedGroup(name);
  if (exact) return exact;
  const t = ` ${normName(name)} `;
  const has = (...w: string[]) => w.some((x) => t.includes(` ${x} `) || t.includes(` ${x}`));
  if (has('debtor', 'debtors', 'receivable', 'receivables', 'customers')) return 'SUNDRY_DEBTORS';
  if (has('creditor', 'creditors', 'payable', 'payables', 'suppliers')) return 'SUNDRY_CREDITORS';
  if (has('bank') && has('od', 'o d', 'occ', 'overdraft', 'cc', 'cash credit')) return 'LOANS_LIABILITY';
  if (has('bank')) return 'BANK_ACCOUNTS';
  if (has('cash')) return 'CASH_IN_HAND';
  if (has('duties', 'gst', 'tds', 'tcs', 'tax', 'taxes')) return 'DUTIES_TAXES';
  if (has('capital', 'reserve', 'reserves', 'drawings', 'partner', 'partners', 'proprietor')) return 'CAPITAL';
  if (has('secured', 'unsecured') || (has('loan', 'loans') && has('liability', 'liabilities'))) return 'LOANS_LIABILITY';
  if (has('advance', 'advances') || (has('loan', 'loans') && has('asset'))) return 'LOANS_ADVANCES';
  if (has('deposit', 'deposits')) return 'DEPOSITS';
  if (has('fixed', 'furniture', 'machinery', 'vehicle', 'vehicles', 'equipment')) return 'FIXED_ASSETS';
  if (has('investment', 'investments')) return 'INVESTMENTS';
  if (has('stock', 'inventory')) return 'STOCK_IN_HAND';
  if (has('provision', 'provisions', 'outstanding')) return 'PROVISIONS';
  if (has('suspense')) return 'SUSPENSE';
  const income = has('income', 'incomes', 'revenue');
  const expense = has('expense', 'expenses');
  const indirect = has('indirect', 'admn', 'admin', 'administrative', 'other');
  if (income) return indirect ? 'INDIRECT_INCOMES' : 'DIRECT_INCOMES';
  if (expense) return indirect ? 'INDIRECT_EXPENSES' : has('direct', 'mfg', 'manufacturing') ? 'DIRECT_EXPENSES' : 'INDIRECT_EXPENSES';
  if (has('sale', 'sales')) return 'SALES';
  if (has('purchase', 'purchases')) return 'PURCHASE';
  if (has('current') && has('asset', 'assets')) return 'CURRENT_ASSETS';
  if (has('current') && has('liability', 'liabilities')) return 'CURRENT_LIABILITIES';
  return null;
}

/** Which side a plain (unsigned) balance normally sits on in this group: assets and expenses Dr, the rest Cr. */
export function naturalSide(group: string | null | undefined): 'Dr' | 'Cr' {
  const g = ACCOUNT_GROUPS.find((x) => x.key === group);
  return !g || g.nature === 'ASSET' || g.nature === 'EXPENSE' ? 'Dr' : 'Cr';
}

// ------------------------------------------------------------------ the parsed book

export interface BookBill {
  ref: string;
  date: string | null;
  dueDate: string | null;
  creditDays: number | null;
  /** Pending amount, + Dr / − Cr. */
  amount: number;
  row?: number;
}
export interface BookLedger {
  name: string;
  /** The group as the file names it (Tally's own parent group, or a spreadsheet's Group column). */
  groupName: string | null;
  /** Tally's chain of groups from the parent upwards, for display. */
  groupPath: string[];
  /** The app's group, when the chain reaches a known head; otherwise null and `askGroup` names what to ask about. */
  groupKey: AccountGroupKey | null;
  askGroup: string | null;
  /** + Dr / − Cr. */
  opening: number;
  /** The file gave a bare number (no Dr/Cr): `opening` assumes positive = Dr, to be flipped for groups that normally sit on the Cr side. */
  plainOpening?: boolean;
  /** Tally's "Maintain balances bill-by-bill"; null when the file doesn't say. */
  billWise: boolean | null;
  bills: BookBill[];
  gstin: string | null;
  addressLines: string[];
  city: string | null;
  state: string | null;
  pincode: string | null;
  mobile: string | null;
  email: string | null;
  contact: string | null;
  creditDays: number | null;
  bankAccountNo: string | null;
  bankIfsc: string | null;
  row?: number;
}
export interface ParsedBook {
  source: 'TALLY_XML' | 'SHEET';
  ledgers: BookLedger[];
  warnings: string[];
}
export const emptyLedger = (name: string): BookLedger => ({
  name, groupName: null, groupPath: [], groupKey: null, askGroup: null, opening: 0, billWise: null, bills: [], gstin: null, addressLines: [], city: null, state: null,
  pincode: null, mobile: null, email: null, contact: null, creditDays: null, bankAccountNo: null, bankIfsc: null,
});

const nodeName = (n: XNode) => clean(n.attrs.NAME ?? '') || clean(kid(kid(n, 'NAME.LIST'), 'NAME')?.text ?? '') || kidText(n, 'NAME');
const isPrimary = (s: string) => !s || /^primary$/i.test(s);

/** City from the last address line: "Navrangpura, Ahmedabad - 380009" → "Ahmedabad". */
export function cityFromAddress(lines: string[]): string | null {
  for (const l of [...lines].reverse()) {
    const t = l.replace(/\b\d{6}\b/g, '').replace(/[-–,.\s]+$/g, '').trim();
    if (!t) continue;
    const parts = t.split(/,|-|–/).map((x) => x.trim()).filter(Boolean);
    const last = parts.at(-1);
    if (last && /[a-z]/i.test(last) && last.length <= 40) return last;
  }
  return null;
}
export const pincodeFrom = (lines: string[]) => lines.join(' ').match(/\b([1-9]\d{5})\b/)?.[1] ?? null;
export function stateCodeFor(name: string | null | undefined): string | null {
  if (!name) return null;
  const t = normName(name);
  const hit = INDIAN_STATES.find((s) => normName(s.name) === t || s.shortCode.toLowerCase() === t || s.code === name.trim());
  if (hit) return hit.code;
  const loose = INDIAN_STATES.find((s) => t.includes(normName(s.name)));
  return loose?.code ?? null;
}
export const stateNameFor = (code: string | null) => (code ? stateByCode(code)?.name ?? null : null);

/**
 * TallyPrime masters XML (Gateway of Tally → Export → Masters, or Display More Reports → List of Accounts → Export, format XML).
 * GROUP elements give the chain from user groups up to Tally's reserved groups; LEDGER elements give
 * the opening balance and, for bill-wise parties, BILLALLOCATIONS.LIST with each pending bill.
 */
export function parseTallyMasters(xml: string): ParsedBook {
  const root = parseXml(xml);
  const warnings: string[] = [];
  const groupNodes = findAll(root, 'GROUP');
  const ledgerNodes = findAll(root, 'LEDGER');
  const groups = new Map<string, { name: string; parent: string; reserved: string }>();
  for (const g of groupNodes) {
    const name = nodeName(g);
    if (!name) continue;
    groups.set(name.toLowerCase(), { name, parent: kidText(g, 'PARENT'), reserved: clean(g.attrs.RESERVEDNAME ?? '') });
  }
  /** Walk PARENT up until a known head; stop on loops. */
  const resolve = (parent: string): { key: AccountGroupKey | null; path: string[]; ask: string | null } => {
    const path: string[] = [];
    let cur = parent;
    const seen = new Set<string>();
    while (cur && !isPrimary(cur) && !seen.has(cur.toLowerCase())) {
      seen.add(cur.toLowerCase());
      path.push(cur);
      const g = groups.get(cur.toLowerCase());
      const known = reservedGroup(g?.reserved) ?? reservedGroup(cur);
      if (known) return { key: known, path, ask: null };
      if (!g) break;
      cur = g.parent;
    }
    // Not reached a head: ask about the top-most group (the screen suggests one from its name).
    return { key: null, path, ask: path.at(-1) ?? parent };
  };

  const ledgers: BookLedger[] = [];
  for (const n of ledgerNodes) {
    const name = nodeName(n);
    if (!name) { warnings.push('A ledger without a name was skipped'); continue; }
    const l = emptyLedger(name);
    const parent = kidText(n, 'PARENT');
    l.groupName = isPrimary(parent) ? null : parent;
    if (isPrimary(parent)) {
      // Tally's own "Profit & Loss A/c" sits at Primary; anything else at Primary is asked about.
      l.groupKey = /profit\s*&?\s*(and)?\s*loss/i.test(name) ? 'CAPITAL' : reservedGroup(n.attrs.RESERVEDNAME) ?? null;
      l.askGroup = l.groupKey ? null : name;
      l.groupName = l.groupKey ? null : 'Primary';
    } else {
      const r = resolve(parent);
      l.groupKey = r.key;
      l.groupPath = r.path;
      l.askGroup = r.ask;
    }
    l.opening = tallyAmount(kidText(n, 'OPENINGBALANCE'));
    const bw = kidText(n, 'ISBILLWISEON');
    l.billWise = bw ? /^yes$/i.test(bw) : null;
    // Address: older releases keep ADDRESS.LIST on the ledger; TallyPrime 3+ under LEDMAILINGDETAILS.LIST.
    const mailing = kids(n, 'LEDMAILINGDETAILS.LIST').at(-1);
    const addrList = kid(n, 'ADDRESS.LIST') ?? kid(mailing, 'ADDRESS.LIST');
    l.addressLines = kids(addrList, 'ADDRESS').map((a) => clean(a.text)).filter(Boolean);
    l.state = kidText(n, 'LEDSTATENAME') || kidText(n, 'STATENAME') || kidText(mailing, 'STATE') || kidText(n, 'PRIORSTATENAME') || null;
    l.pincode = kidText(n, 'PINCODE') || kidText(mailing, 'PINCODE') || pincodeFrom(l.addressLines);
    const gstReg = kids(n, 'LEDGSTREGDETAILS.LIST').at(-1);
    l.gstin = (kidText(n, 'PARTYGSTIN') || kidText(gstReg, 'GSTIN') || clean(firstDeep(n, 'GSTIN')?.text ?? '')).toUpperCase() || null;
    if (!l.state) l.state = kidText(gstReg, 'PLACEOFSUPPLY') || kidText(gstReg, 'STATE') || null;
    l.mobile = kidText(n, 'LEDGERMOBILE') || kidText(n, 'LEDGERPHONE') || null;
    l.email = kidText(n, 'EMAIL') || null;
    l.contact = kidText(n, 'LEDGERCONTACT') || null;
    l.city = cityFromAddress(l.addressLines);
    const cp = parseCreditPeriod(kidText(n, 'BILLCREDITPERIOD'));
    l.creditDays = cp.days;
    l.bankAccountNo = kidText(n, 'BANKDETAILS') || kidText(n, 'BANKACCOUNTNUMBER') || null;
    l.bankIfsc = (kidText(n, 'IFSCODE') || kidText(n, 'IFSCCODE')).toUpperCase() || null;
    for (const b of kids(n, 'BILLALLOCATIONS.LIST')) {
      const ref = kidText(b, 'NAME');
      const amount = tallyAmount(kidText(b, 'OPENINGBALANCE') || kidText(b, 'AMOUNT'));
      if (!ref && !amount) continue;
      const bcp = parseCreditPeriod(kidText(b, 'BILLCREDITPERIOD'));
      l.bills.push({ ref: ref || 'On Account', date: parseDate(kidText(b, 'BILLDATE')), dueDate: bcp.dueDate, creditDays: bcp.days, amount });
    }
    ledgers.push(l);
  }
  if (!ledgerNodes.length) warnings.push('No ledgers found. Export Masters (All Masters or Accounts Masters) from TallyPrime in XML format.');
  return { source: 'TALLY_XML', ledgers, warnings };
}

export interface TbRow { name: string; amount: number; row?: number }
/**
 * TallyPrime Trial Balance exported as XML (Display → Trial Balance → Export, XML): pairs of DSPACCNAME
 * (the name) and DSPACCINFO (closing debit / credit, debits negative). A masters export works too: its
 * opening balances are compared instead.
 */
export function parseTallyTrialBalance(xml: string): TbRow[] {
  const root = parseXml(xml);
  const rows: TbRow[] = [];
  const walk = (n: XNode) => {
    let name: string | null = null;
    for (const c of n.children) {
      if (c.name === 'DSPACCNAME') name = clean(firstDeep(c, 'DSPDISPNAME')?.text ?? c.text);
      else if (c.name === 'DSPACCINFO' && name) {
        const dr = parseAmount(clean(firstDeep(c, 'DSPCLDRAMTA')?.text ?? ''))?.value ?? 0;
        const cr = parseAmount(clean(firstDeep(c, 'DSPCLCRAMTA')?.text ?? ''))?.value ?? 0;
        rows.push({ name, amount: round2(dr - cr) });
        name = null;
      } else if (c.children.length) walk(c);
    }
  };
  walk(root);
  if (rows.length) return rows;
  return parseTallyMasters(xml).ledgers.map((l) => ({ name: l.name, amount: l.opening }));
}

// ------------------------------------------------------------------ spreadsheets

export interface Sheet { name: string; rows: string[][] }

/**
 * Every sheet of a spreadsheet as rows of text (dates as YYYY-MM-DD): .xlsx, CSV / tab-separated text,
 * HTML tables saved as .xls (older Marg / Busy exports) and Excel 2003 XML, via the shared reader.
 */
export async function readSheets(buf: Buffer, _fileName = ''): Promise<Sheet[]> {
  if (/<ENVELOPE|<TALLYMESSAGE/i.test(decodeText(buf.subarray(0, 4000)))) throw new Error('This is a Tally XML file; choose the TallyPrime (XML) option for it.');
  return (await readSpreadsheet(buf)).map((s) => ({ name: s.name, rows: s.rows }));
}

// ------------------------------------------------------------------ column mapping

export const LEDGER_FIELDS = ['name', 'group', 'debit', 'credit', 'amount', 'drCr', 'gstin', 'address', 'address2', 'city', 'state', 'pincode', 'mobile', 'email', 'creditDays'] as const;
export type LedgerField = (typeof LEDGER_FIELDS)[number];
export const BILL_FIELDS = ['party', 'ref', 'date', 'dueDate', 'creditDays', 'billAmount', 'pending', 'drCr'] as const;
export type BillField = (typeof BILL_FIELDS)[number];

/** Header names Tally, Marg and Busy use, best first. Matched after normName(). */
const LEDGER_HEADERS: Record<LedgerField, string[]> = {
  name: ['particulars', 'ledger name', 'party name', 'account name', 'name of ledger', 'name of party', 'ledger', 'party', 'account', 'name', 'customer name', 'supplier name'],
  group: ['group', 'group name', 'under', 'parent', 'parent group', 'account group', 'a c group', 'head', 'ledger group'],
  debit: ['debit', 'dr', 'opening debit', 'op debit', 'debit amount', 'dr amount', 'debit balance', 'opening balance debit', 'closing balance debit', 'dr balance', 'op bal dr', 'opening dr'],
  credit: ['credit', 'cr', 'opening credit', 'op credit', 'credit amount', 'cr amount', 'credit balance', 'opening balance credit', 'closing balance credit', 'cr balance', 'op bal cr', 'opening cr'],
  amount: ['opening balance', 'op balance', 'op bal', 'opening bal', 'opening', 'balance', 'closing balance', 'amount', 'opening amount', 'op amt', 'balance amount'],
  drCr: ['dr cr', 'drcr', 'cr dr', 'd c', 'dr or cr', 'type', 'balance type', 'side'],
  gstin: ['gstin', 'gst no', 'gstin no', 'gst number', 'gstin uin', 'gst in', 'gst', 'party gstin', 'gstin number', 'gst reg no'],
  address: ['address', 'address 1', 'address1', 'add1', 'add 1', 'address line 1', 'addr1', 'address line1'],
  address2: ['address 2', 'address2', 'add2', 'add 2', 'address line 2', 'addr2', 'address line2'],
  city: ['city', 'station', 'town', 'place', 'area', 'city name'],
  state: ['state', 'state name', 'state code'],
  pincode: ['pincode', 'pin code', 'pin', 'zip', 'postal code'],
  mobile: ['mobile', 'mobile no', 'mobile number', 'phone', 'phone no', 'contact no', 'contact number', 'telephone', 'tel', 'whatsapp'],
  email: ['email', 'e mail', 'email id', 'e mail id', 'mail id', 'mail'],
  creditDays: ['credit days', 'credit period', 'cr days', 'due days', 'payment terms'],
};
const BILL_HEADERS: Record<BillField, string[]> = {
  party: ['party s name', 'party name', 'party', 'customer name', 'supplier name', 'customer', 'supplier', 'ledger name', 'account name', 'name', 'particulars'],
  ref: ['ref no', 'ref', 'bill no', 'bill number', 'invoice no', 'inv no', 'invoice number', 'voucher no', 'vch no', 'bill ref', 'reference', 'reference no', 'document no', 'doc no', 'bill', 'invoice'],
  date: ['date', 'bill date', 'invoice date', 'inv date', 'vch date', 'voucher date', 'doc date', 'bill dt'],
  dueDate: ['due on', 'due date', 'due', 'due dt'],
  creditDays: ['credit days', 'credit period', 'cr days', 'due days'],
  billAmount: ['bill amount', 'opening amount', 'invoice amount', 'bill amt', 'original amount', 'inv amount', 'inv amt', 'amount', 'total', 'bill value', 'invoice value'],
  pending: ['pending amount', 'pending', 'balance', 'balance amount', 'outstanding', 'outstanding amount', 'pending amt', 'bal amount', 'balance amt', 'due amount', 'net balance', 'closing balance', 'bal amt', 'os amount', 'o s amount'],
  drCr: ['dr cr', 'drcr', 'cr dr', 'd c', 'type'],
};

export type ColumnMap<F extends string> = Partial<Record<F, number | null>>;

function guessColumns<F extends string>(headers: string[], table: Record<F, string[]>, avoid: (field: F, h: string) => boolean = () => false): ColumnMap<F> {
  const norm = headers.map((h) => normName(h ?? ''));
  const used = new Set<number>();
  const out: ColumnMap<F> = {};
  const fields = Object.keys(table) as F[];
  // Pass 1: exact names, best synonym first, field by field.
  for (const f of fields) {
    for (const syn of table[f]) {
      const i = norm.findIndex((h, k) => !used.has(k) && h === syn && !avoid(f, h));
      if (i >= 0) { out[f] = i; used.add(i); break; }
    }
  }
  // Pass 2: headers that contain a synonym ("Closing Balance (Dr)", "Party's Name").
  for (const f of fields) {
    if (out[f] != null) continue;
    for (const syn of table[f]) {
      if (syn.length < 3) continue;
      const i = norm.findIndex((h, k) => !used.has(k) && h && ` ${h} `.includes(` ${syn} `) && !avoid(f, h));
      if (i >= 0) { out[f] = i; used.add(i); break; }
    }
  }
  return out;
}
const avoidLedger = (f: LedgerField, h: string) => (f === 'creditDays' && !/day|period|term/.test(h)) || (f === 'credit' && /day|period/.test(h)) || (f === 'name' && /group|gst|mobile|email|code/.test(h));
const avoidBill = (f: BillField, h: string) => /overdue/.test(h) || (f === 'party' && /code|group/.test(h)) || (f === 'date' && /due/.test(h));

export const guessLedgerColumns = (headers: string[]) => guessColumns(headers, LEDGER_HEADERS, avoidLedger);
export const guessBillColumns = (headers: string[]) => guessColumns(headers, BILL_HEADERS, avoidBill);

/** The row (1-based) that looks most like a header: the most cells that are known column names. */
export function guessHeaderRow(rows: string[][], kind: 'ledgers' | 'bills'): number {
  const table: Record<string, string[]> = kind === 'ledgers' ? LEDGER_HEADERS : BILL_HEADERS;
  const all = new Set(Object.values(table).flat());
  let best = 0;
  let bestScore = 0;
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const score = (rows[i] ?? []).filter((c) => c && (all.has(normName(c)) || [...all].some((s) => s.length > 3 && ` ${normName(c)} `.includes(` ${s} `)))).length;
    if (score > bestScore) { best = i; bestScore = score; }
  }
  return best + 1;
}

const SKIP_ROW = /^(grand total|total|totals|sub total|subtotal|difference in opening balances|opening balance|closing balance|net total|carried over|brought forward)$/i;

export interface LedgerSheetMapping {
  headerRow: number;
  sheet?: string | null;
  columns: ColumnMap<LedgerField>;
  /** Group for rows with no group column / an empty group cell (an app group key or a group name). */
  defaultGroup?: string | null;
  /** An amount with no Dr/Cr: AUTO = the usual side of its group (debtors Dr, creditors Cr), DR = positive is Dr, CR = positive is Cr. */
  plainAmount?: 'AUTO' | 'DR' | 'CR';
}
export interface BillSheetMapping {
  headerRow: number;
  sheet?: string | null;
  columns: ColumnMap<BillField>;
  /** Receivable (customers' bills) or payable (suppliers' bills). */
  side: 'RECEIVABLE' | 'PAYABLE';
}

const at = (row: string[], i: number | null | undefined) => (i == null || i < 0 ? '' : (row[i] ?? '').trim());
export const pickSheet = (sheets: Sheet[], name?: string | null) => (name ? sheets.find((s) => s.name === name) : undefined) ?? sheets[0];

/**
 * Signed (+Dr/−Cr) amount from Debit/Credit columns, or one Amount column with a Dr/Cr word or column.
 * A bare number has no side: `plain` is set and the amount is as if positive meant `plainSide`
 * (a minus sign or brackets mean the other side).
 */
function signedFrom(row: string[], c: { debit?: number | null; credit?: number | null; amount?: number | null; drCr?: number | null }, plainSide: 'Dr' | 'Cr'): { amount: number; plain: boolean } | null {
  if (c.debit != null || c.credit != null) {
    const d = parseAmount(at(row, c.debit));
    const cr = parseAmount(at(row, c.credit));
    if (!d && !cr) return c.amount != null ? signedFrom(row, { amount: c.amount, drCr: c.drCr }, plainSide) : null;
    const dv = d ? (d.side === 'Cr' || d.negative ? -d.value : d.value) : 0;
    const cv = cr ? (cr.side === 'Dr' || cr.negative ? -cr.value : cr.value) : 0;
    return { amount: round2(dv - cv), plain: false };
  }
  if (c.amount == null) return null;
  const a = parseAmount(at(row, c.amount));
  if (!a) return null;
  const word = at(row, c.drCr).toLowerCase();
  const side = a.side ?? (/^(dr|d|debit|db)\.?$/.test(word) ? 'Dr' : /^(cr|c|credit)\.?$/.test(word) ? 'Cr' : null);
  if (side) return { amount: side === 'Dr' ? a.value : -a.value, plain: false };
  const base = plainSide === 'Dr' ? a.value : -a.value;
  return { amount: a.negative ? -base : base, plain: true };
}

/** Ledgers with opening balances from a sheet (Tally trial balance, Marg / Busy party or ledger list). */
export function ledgersFromSheet(sheets: Sheet[], m: LedgerSheetMapping): ParsedBook {
  const sheet = pickSheet(sheets, m.sheet);
  const warnings: string[] = [];
  const c = m.columns;
  if (!sheet) return { source: 'SHEET', ledgers: [], warnings: ['The file has no rows'] };
  if (c.name == null) return { source: 'SHEET', ledgers: [], warnings: ['Choose the column with the ledger / party name'] };
  if (c.debit == null && c.credit == null && c.amount == null) warnings.push('No balance column chosen: ledgers will be created with no opening balance');
  const ledgers: BookLedger[] = [];
  const seen = new Map<string, BookLedger>();
  for (let i = m.headerRow; i < sheet.rows.length; i++) {
    const row = sheet.rows[i] ?? [];
    const name = at(row, c.name).replace(/\s+/g, ' ');
    if (!name || SKIP_ROW.test(name)) continue;
    const groupCell = at(row, c.group) || m.defaultGroup || '';
    const key = reservedGroup(groupCell);
    // AUTO: a bare number is read as if positive were Dr; the import flips it once the group is final.
    const amount = signedFrom(row, c, m.plainAmount === 'CR' ? 'Cr' : 'Dr');
    const l = emptyLedger(name);
    l.row = i + 1;
    l.groupName = groupCell || null;
    l.groupKey = key;
    l.askGroup = key ? null : groupCell || '(no group)';
    l.opening = amount?.amount ?? 0;
    l.plainOpening = !!amount?.plain && (m.plainAmount ?? 'AUTO') === 'AUTO';
    l.gstin = at(row, c.gstin).toUpperCase().replace(/\s/g, '') || null;
    l.addressLines = [at(row, c.address), at(row, c.address2)].filter(Boolean);
    l.city = at(row, c.city) || cityFromAddress(l.addressLines);
    l.state = at(row, c.state) || null;
    l.pincode = at(row, c.pincode).replace(/\s/g, '') || pincodeFrom(l.addressLines);
    l.mobile = at(row, c.mobile) || null;
    l.email = at(row, c.email) || null;
    const days = Number.parseInt(at(row, c.creditDays), 10);
    l.creditDays = Number.isFinite(days) && days >= 0 && days < 3650 ? days : null;
    const dup = seen.get(normName(name));
    if (dup) {
      dup.opening = round2(dup.opening + l.opening);
      warnings.push(`Row ${i + 1}: ${name} appears more than once; the balances are added together`);
      continue;
    }
    seen.set(normName(name), l);
    ledgers.push(l);
  }
  if (!ledgers.length) warnings.push('No rows with a name under the header row');
  return { source: 'SHEET', ledgers, warnings };
}

export interface SheetBill extends BookBill { party: string; billAmount: number | null }
/** Pending bills from a sheet (Tally Bills Receivable / Payable, Marg outstanding report, Busy bill-wise). */
export function billsFromSheet(sheets: Sheet[], m: BillSheetMapping): { bills: SheetBill[]; warnings: string[] } {
  const sheet = pickSheet(sheets, m.sheet);
  const warnings: string[] = [];
  const c = m.columns;
  if (!sheet) return { bills: [], warnings: ['The file has no rows'] };
  if (c.party == null || c.ref == null || (c.pending == null && c.billAmount == null)) return { bills: [], warnings: ['Choose the party, bill number and pending amount columns'] };
  const natural: 'Dr' | 'Cr' = m.side === 'RECEIVABLE' ? 'Dr' : 'Cr';
  const bills: SheetBill[] = [];
  let party = '';
  for (let i = m.headerRow; i < sheet.rows.length; i++) {
    const row = sheet.rows[i] ?? [];
    // Reports grouped by party print the name once above its bills: carry it down.
    const p = at(row, c.party).replace(/\s+/g, ' ');
    const ref = at(row, c.ref);
    if (p && SKIP_ROW.test(p)) continue;
    if (p) party = p;
    if (!ref) continue;
    if (!party) { warnings.push(`Row ${i + 1}: bill ${ref} has no party`); continue; }
    const amount = signedFrom(row, { amount: c.pending ?? c.billAmount, drCr: c.drCr }, natural)?.amount;
    if (amount == null) { warnings.push(`Row ${i + 1}: bill ${ref} of ${party} has no amount`); continue; }
    const billAmount = c.billAmount != null && c.pending != null ? parseAmount(at(row, c.billAmount))?.value ?? null : null;
    const date = parseDate(at(row, c.date));
    if (at(row, c.date) && !date) warnings.push(`Row ${i + 1}: can't read the date "${at(row, c.date)}"`);
    const dueRaw = at(row, c.dueDate);
    const days = Number.parseInt(at(row, c.creditDays), 10);
    bills.push({
      party, ref, date, dueDate: parseDate(dueRaw), creditDays: Number.isFinite(days) && days >= 0 && days < 3650 ? days : null,
      amount, billAmount, row: i + 1,
    });
  }
  if (!bills.length) warnings.push('No bills found under the header row');
  return { bills, warnings };
}

/** Trial balance rows from a sheet: name and Debit / Credit (or one signed amount). */
export function tbFromSheet(sheets: Sheet[], m: LedgerSheetMapping): TbRow[] {
  return ledgersFromSheet(sheets, { ...m, plainAmount: !m.plainAmount || m.plainAmount === 'AUTO' ? 'DR' : m.plainAmount }).ledgers.map((l) => ({ name: l.name, amount: l.opening, row: l.row }));
}

/** A ledger's final opening once its group is known: bare numbers sit on the group's usual side. */
export const finalOpening = (l: BookLedger, group: string | null) => (l.plainOpening && naturalSide(group) === 'Cr' ? -l.opening : l.opening);

/** Due date for an opening bill: its own due date, else date + credit days (bill, then party), else the date. */
export function billDueDate(b: BookBill, fallbackDate: string, partyDays: number | null) {
  const date = b.date ?? fallbackDate;
  if (b.dueDate) return b.dueDate;
  const days = b.creditDays ?? partyDays ?? 0;
  return addDays(date, Math.max(0, days));
}
