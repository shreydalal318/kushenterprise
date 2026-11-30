/**
 * Cell readers for spreadsheets exported by Marg ERP, Busy, TallyPrime and hand-made sheets.
 * Every reader takes the cell as text and returns a value, null (blank) or 'invalid'.
 */

/** Cell text with non-breaking spaces and runs of whitespace collapsed. */
export const clean = (s: string | null | undefined) => (s ?? '').replace(/\xa0/g, ' ').replace(/\s+/g, ' ').trim();

/** Case- and space-insensitive form of a name, for matching items, categories and brands. */
export const normName = (s: string | null | undefined) => clean(s).toLowerCase();

/** Money / quantity: "1,50,000.00", "₹ 1500", "Rs.1500", "10 Nos", "1,500.00/Nos", "(25)", "1500 Dr". */
export function parseNumber(raw: string | null | undefined): number | null | 'invalid' {
  let t = clean(raw);
  if (!t || /^[-–—]+$/.test(t)) return null;
  let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  t = t.replace(/^(rs\.?|inr|₹)\s*/i, '').replace(/[₹,\s]/g, '');
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(?:\/?[a-z][a-z.]*|%)?$/i.exec(t);
  if (!m) return 'invalid';
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return 'invalid';
  return neg ? -n : n;
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

const pad = (n: number) => String(n).padStart(2, '0');
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthNo = (s: string) => { const i = MONTHS.indexOf(s.slice(0, 3).toLowerCase()); return i < 0 ? 0 : i + 1; };
const year4 = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

function ymd(y: number, m: number, d: number | 'end'): string | 'invalid' {
  if (!Number.isInteger(y) || y < 1990 || y > 2100 || m < 1 || m > 12) return 'invalid';
  const day = d === 'end' ? lastDay(y, m) : d;
  if (day < 1 || day > lastDay(y, m)) return 'invalid';
  return `${y}-${pad(m)}-${pad(day)}`;
}

/** Excel's day number (1900 date system) → YYYY-MM-DD. */
export const excelSerialToDate = (n: number) => new Date(Math.round((n - 25569) * 86400000)).toISOString().slice(0, 10);

/**
 * Dates, including the short expiry forms used on packs. A month without a day (08/27, 08/2027,
 * Aug-2027, 2027-08) means the LAST day of that month, as printed expiries do.
 * Accepts dd-mm-yyyy, dd/mm/yy, dd.mm.yyyy, dd-Mon-yyyy, yyyy-mm-dd, yyyymmdd and Excel day numbers.
 */
export function parseDate(raw: string | null | undefined): string | null | 'invalid' {
  const t = clean(raw).replace(/^(exp(iry)?|best before|use before)[.:\s]*/i, '');
  if (!t) return null;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(t))) return ymd(+m[1]!, +m[2]!, +m[3]!);
  if ((m = /^(\d{4})[-/.](\d{1,2})$/.exec(t))) return ymd(+m[1]!, +m[2]!, 'end');
  if ((m = /^\d+(\.\d+)?$/.exec(t))) {
    const n = Number(t);
    if (/^\d{8}$/.test(t)) return ymd(+t.slice(0, 4), +t.slice(4, 6), +t.slice(6, 8));
    if (n >= 20000 && n <= 80000) return excelSerialToDate(n);
    return 'invalid';
  }
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(t))) {
    let [d, mo] = [+m[1]!, +m[2]!];
    if (mo > 12 && d <= 12) [d, mo] = [mo, d]; // mm-dd-yyyy, only when unambiguous
    return ymd(year4(m[3]!), mo, d);
  }
  if ((m = /^(\d{1,2})[-/.\s](\d{4}|\d{2})$/.exec(t))) return ymd(year4(m[2]!), +m[1]!, 'end');
  if ((m = /^(\d{1,2})[-/.\s]+([a-z]{3,9})[-/.,\s]+(\d{2}|\d{4})$/i.exec(t)) && monthNo(m[2]!)) return ymd(year4(m[3]!), monthNo(m[2]!), +m[1]!);
  if ((m = /^([a-z]{3,9})[-/.,\s]+(\d{1,2})[-/.,\s]+(\d{4})$/i.exec(t)) && monthNo(m[1]!)) return ymd(+m[3]!, monthNo(m[1]!), +m[2]!);
  if ((m = /^([a-z]{3,9})[-/.,'\s]*(\d{2}|\d{4})$/i.exec(t)) && monthNo(m[1]!)) return ymd(year4(m[2]!), monthNo(m[1]!), 'end');
  return 'invalid';
}

export interface Power { powerSph: number | null; cylinder: number | null; addPower: number | null }
/** Same key for the same power combination ("21.50||" ); no power at all is "||". */
export const powerKey = (p: { powerSph: unknown; cylinder: unknown; addPower: unknown } | null) =>
  [p?.powerSph, p?.cylinder, p?.addPower].map((x) => (x == null ? '' : Number(x).toFixed(2))).join('|');

const toPower = (s: string, min: number, max: number): number | 'invalid' => {
  const n = Number(s.replace(/\s/g, ''));
  if (!Number.isFinite(n) || n < min || n > max) return 'invalid';
  return round2(n);
};

/** Lens power: "+21.00 D", "21.5", "-2.50D", "SPH +21.00", "+20.50 D / Cyl +2.25 D (Add +3.50 D)", "+21.0 C1.5". */
export function parsePower(raw: string | null | undefined): Power | null | 'invalid' {
  let t = clean(raw).toLowerCase();
  if (!t) return null;
  let cylinder: number | null = null;
  let addPower: number | null = null;
  const num = '([+-]?\\s?\\d{1,2}(?:\\.\\d{1,2})?)';
  const add = new RegExp(`\\(?\\s*add\\s*:?\\s*${num}\\s*(?:d|dpt)?\\s*\\)?`).exec(t);
  if (add) { const a = toPower(add[1]!, -6, 6); if (a === 'invalid') return 'invalid'; addPower = Math.abs(a); t = t.replace(add[0], ' '); }
  const cyl = new RegExp(`(?:cyl(?:inder)?|\\bc)\\s*:?\\s*${num}\\s*(?:d|dpt)?`).exec(t);
  if (cyl) { const c = toPower(cyl[1]!, -12, 12); if (c === 'invalid') return 'invalid'; cylinder = Math.abs(c); t = t.replace(cyl[0], ' '); }
  t = t.replace(/\b(sph(?:ere|erical)?|power|pwr)\b\s*:?/g, ' ').replace(/[/,]/g, ' ').trim();
  const sph = new RegExp(`^${num}\\s*(?:d|dpt|dioptres?|diopters?)?\\.?$`).exec(t);
  if (!sph) return t ? 'invalid' : cylinder != null || addPower != null ? { powerSph: null, cylinder, addPower } : 'invalid';
  const s = toPower(sph[1]!, -60, 60);
  if (s === 'invalid') return 'invalid';
  return { powerSph: s, cylinder, addPower };
}

/**
 * Split a lens power off the end of an item name, as Marg keeps one item per power:
 * "SN60WF +21.50 D" → { name: "SN60WF", power: +21.5 }. Needs a sign, a decimal point or "D" so
 * model numbers ("HA 60") are left alone.
 */
export function splitPowerFromName(name: string): { name: string; power: Power } | null {
  const m = /^(.*?\S)[\s\-/(]+([+-]\s?\d{1,2}(?:\.\d{1,2})?|\d{1,2}\.\d{1,2}|\d{1,2}(?=\s*d))\s*(?:d|dpt|dioptres?|diopters?)?\.?\)?$/i.exec(clean(name));
  if (!m) return null;
  const p = parsePower(m[2]!);
  if (!p || p === 'invalid' || p.powerSph == null) return null;
  return { name: m[1]!.replace(/[\s\-/(]+$/, ''), power: p };
}

/** GST %: "12", "12%", "12.00", "GST @ 12%", "IGST 12", "Exempt"/"Nil" → 0, "0.12" → 12 when 12 is allowed. */
export function parseGst(raw: string | null | undefined, allowed: number[]): number | null | 'invalid' {
  const t = clean(raw).toLowerCase();
  if (!t) return null;
  if (/^(exempt(ed)?|nil( rated)?|non[- ]?gst|zero)$/.test(t)) return 0;
  const m = /(\d+(?:\.\d+)?)/.exec(t.replace(/^(i|c|s)?gst\s*@?\s*/, ''));
  if (!m) return 'invalid';
  let n = Number(m[1]);
  if (n > 0 && n < 1 && allowed.includes(round2(n * 100))) n = round2(n * 100);
  return round2(n);
}

/** Yes / No columns. */
export function parseYesNo(raw: string | null | undefined): boolean | null | 'invalid' {
  const t = clean(raw).toLowerCase();
  if (!t) return null;
  if (['y', 'yes', 'true', '1', 'on', '✓', 'x'].includes(t)) return true;
  if (['n', 'no', 'false', '0', 'off', '-'].includes(t)) return false;
  return 'invalid';
}

/** Serial numbers in one cell: separated by commas, semicolons, spaces or new lines. */
export const splitSerials = (raw: string | null | undefined) =>
  (raw ?? '').split(/[\s,;|]+/).map((s) => s.trim().toUpperCase()).filter(Boolean);

/** Product code as this system stores it: upper case, letters/digits and - / _ only. */
export function cleanCode(raw: string | null | undefined): string | null {
  const t = clean(raw).toUpperCase().replace(/[\s.]+/g, '-').replace(/[^A-Z0-9/_-]/g, '').replace(/-{2,}/g, '-').replace(/^[^A-Z0-9]+/, '').replace(/[-/_]+$/, '');
  return t || null;
}

/** A code made from the item name when the file has no code: "Acrysof IQ SN60WF" → "ACRYSOF-IQ-SN60WF". */
export function codeFromName(name: string): string {
  const words = clean(name).toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').split(' ').filter(Boolean);
  let s = '';
  for (const w of words) {
    if ((s ? s.length + 1 : 0) + w.length > 24) { if (!s) s = w.slice(0, 24); break; }
    s = s ? `${s}-${w}` : w;
  }
  return s.length >= 2 ? s : `ITEM-${s || 'X'}`;
}

/** HSN as digits: "9021 39 00" / "9021.39.00" → "90213900". */
export const cleanHsn = (raw: string | null | undefined) => clean(raw).replace(/[\s.-]/g, '');

const UNIT_SYNONYMS: Record<string, string[]> = {
  pcs: ['pc', 'pcs', 'piece', 'pieces', 'nos', 'no', 'number', 'numbers', 'each', 'ea', 'unit', 'units', 'qty', 'lens', 'lenses'],
  box: ['box', 'boxes', 'bx', 'bxs', 'carton', 'ctn'],
  set: ['set', 'sets', 'kit', 'kits'],
  pack: ['pack', 'packs', 'packet', 'packets', 'pkt', 'pkts', 'pk'],
};

/**
 * Match a unit from the file to Settings → Units: exact (any case), then common synonyms (NOS → pcs).
 * A pack size in front ("1 PCS", "10 X 1 BOX") is ignored. Returns the unit to save, or the cleaned
 * text with known=false so the preview can flag it.
 */
export function matchUnit(raw: string | null | undefined, units: string[]): { unit: string; known: boolean } | null {
  let t = clean(raw).toLowerCase();
  if (!t) return null;
  const exact = units.find((u) => u.toLowerCase() === t);
  if (exact) return { unit: exact, known: true };
  t = t.replace(/^[\d.]+\s*(x\s*[\d.]+\s*)?/, '').replace(/['’]s$/, '').replace(/[.()]/g, '').trim();
  if (!t) return null;
  const again = units.find((u) => u.toLowerCase() === t);
  if (again) return { unit: again, known: true };
  for (const [canon, syn] of Object.entries(UNIT_SYNONYMS)) {
    if (!syn.includes(t)) continue;
    const u = units.find((x) => x.toLowerCase() === canon || syn.includes(x.toLowerCase()));
    if (u) return { unit: u, known: true };
  }
  return { unit: t, known: false };
}

/** "Total", "Grand Total", "Sub Total" rows at the end of report exports. */
export const isTotalRow = (name: string) => /^(grand\s*|sub\s*-?\s*)?total\b/i.test(clean(name));
