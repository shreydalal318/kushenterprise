import { inflateRawSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import { TRPCError } from '@trpc/server';

/**
 * Read an uploaded spreadsheet into plain text cells, whatever produced it:
 * .xlsx (Excel, TallyPrime, Busy, Marg), CSV / tab-separated text (any encoding Excel writes),
 * HTML tables saved as .xls (older Marg / Busy exports) and Excel 2003 XML spreadsheets.
 * Dates become YYYY-MM-DD (a month-only date format becomes YYYY-MM).
 */

export const MAX_ROWS = 20_000;
export const MAX_COLS = 100;

export interface SheetGrid { name: string; rows: string[][] }

const bad = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message });

function cellText(v: ExcelJS.CellValue, numFmt?: string): string {
  if (v == null) return '';
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return '';
    const iso = v.toISOString().slice(0, 10);
    // A date shown as "08/27" or "Aug-2027" is a month: keep it as one so expiries mean month end.
    return numFmt && /m/i.test(numFmt) && !/d/i.test(numFmt.replace(/\[[^\]]*\]/g, '')) && /y/i.test(numFmt) ? iso.slice(0, 7) : iso;
  }
  if (typeof v === 'object') {
    if ('result' in v) return cellText((v as { result?: ExcelJS.CellValue }).result ?? null, numFmt);
    if ('richText' in v) return v.richText.map((t) => t.text).join('').trim();
    if ('text' in v) return String((v as { text: unknown }).text).trim();
    if ('error' in v) return '';
    return '';
  }
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e6) / 1e6);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v).replace(/\xa0/g, ' ').trim();
}

function trimGrid(rows: string[][]): string[][] {
  let last = rows.length;
  while (last > 0 && !rows[last - 1]!.some((c) => c)) last--;
  const out = rows.slice(0, last);
  let width = 0;
  for (const r of out) for (let i = r.length - 1; i >= 0; i--) if (r[i]) { width = Math.max(width, i + 1); break; }
  return out.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ''));
}

function checkSize(rows: string[][]) {
  if (rows.length > MAX_ROWS) throw bad(`The sheet has ${rows.length.toLocaleString('en-IN')} rows; the most one import can take is ${MAX_ROWS.toLocaleString('en-IN')}. Split the file and import it in parts.`);
}

async function readXlsx(buf: Buffer): Promise<SheetGrid[]> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
  } catch {
    // exceljs gives up on some valid files (e.g. notes/comments written by other tools): read the cells directly.
    try {
      return readXlsxLite(buf);
    } catch {
      throw bad('This file could not be read as an Excel workbook. Save it from Excel as .xlsx (or CSV) and upload it again.');
    }
  }
  const sheets: SheetGrid[] = [];
  for (const ws of wb.worksheets) {
    if (ws.state && ws.state !== 'visible') continue;
    // Only rows that hold values (formatting can make Excel report a million rows).
    const rows: string[][] = [];
    let count = 0;
    ws.eachRow({ includeEmpty: false }, (row, r) => {
      if (++count > MAX_ROWS + 50) return;
      const cells: string[] = [];
      for (let c = 1; c <= Math.min(row.cellCount, MAX_COLS); c++) {
        const cell = row.getCell(c);
        cells.push(cellText(cell.value, cell.numFmt));
      }
      rows[r - 1] = cells;
    });
    if (count > MAX_ROWS + 50) checkSize(new Array(count));
    for (let i = 0; i < rows.length; i++) rows[i] ??= [];
    sheets.push({ name: ws.name, rows: trimGrid(rows) });
  }
  return sheets;
}

/** The files inside a .zip (stored or deflated entries: enough for .xlsx). */
function unzip(buf: Buffer): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip directory');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    if (method === 0) out.set(name, data);
    else if (method === 8) out.set(name, inflateRawSync(data, { maxOutputLength: 200 * 1024 * 1024 }));
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

const attrOf = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
const BUILTIN_DATE_FMTS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

/**
 * Minimal .xlsx reader for files exceljs refuses: cached cell values (formula results), shared and
 * inline strings, and dates recognised from the cell's number format.
 */
export function readXlsxLite(buf: Buffer): SheetGrid[] {
  const files = unzip(buf);
  const get = (path: string) => files.get(path.replace(/^\//, ''))?.toString('utf8');
  const wbXml = get('xl/workbook.xml');
  if (!wbXml) throw new Error('no workbook');
  const rels = new Map<string, string>();
  for (const m of (get('xl/_rels/workbook.xml.rels') ?? '').matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attrOf(m[0], 'Id');
    const target = attrOf(m[0], 'Target');
    if (id && target) rels.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target}`);
  }
  const shared = [...(get('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    [...m[1]!.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decodeEntities(t[1]!)).join(''));
  // Which cell styles hold dates, and whether they show a day.
  const stylesXml = get('xl/styles.xml') ?? '';
  const fmtCodes = new Map<number, string>();
  for (const m of stylesXml.matchAll(/<numFmt\b[^>]*>/g)) fmtCodes.set(Number(attrOf(m[0], 'numFmtId')), decodeEntities(attrOf(m[0], 'formatCode') ?? ''));
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] ?? '';
  const styleDate = [...xfs.matchAll(/<xf\b[^>]*>/g)].map((m) => {
    const id = Number(attrOf(m[0], 'numFmtId') ?? 0);
    if (BUILTIN_DATE_FMTS.has(id)) return { date: true, monthOnly: id === 17 };
    const code = (fmtCodes.get(id) ?? '').replace(/\[[^\]]*\]|"[^"]*"/g, '');
    const date = /[dmy]/i.test(code) && !/^[#0.,%\s]*$/.test(code);
    return { date, monthOnly: date && /m/i.test(code) && /y/i.test(code) && !/d/i.test(code) };
  });
  const colIndex = (ref: string) => [...(/^[A-Z]+/.exec(ref)?.[0] ?? 'A')].reduce((t, ch) => t * 26 + ch.charCodeAt(0) - 64, 0) - 1;

  const sheets: SheetGrid[] = [];
  for (const m of wbXml.matchAll(/<sheet\b[^>]*>/g)) {
    const state = attrOf(m[0], 'state');
    if (state && state !== 'visible') continue;
    const name = decodeEntities(attrOf(m[0], 'name') ?? `Sheet${sheets.length + 1}`);
    const xml = get(rels.get(attrOf(m[0], 'r:id') ?? '') ?? '');
    if (!xml) continue;
    const rows: string[][] = [];
    let count = 0;
    for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      if (++count > MAX_ROWS + 50) checkSize(new Array(count));
      const r = Number(attrOf(rm[1]!, 'r') ?? rows.length + 1) - 1;
      const cells: string[] = [];
      let next = 0;
      for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attrOf(cm[1]!, 'r');
        const c = ref ? colIndex(ref) : next;
        next = c + 1;
        if (c >= MAX_COLS) continue;
        const t = attrOf(cm[1]!, 't');
        const body = cm[2] ?? '';
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let text = '';
        if (t === 's') text = shared[Number(v)] ?? '';
        else if (t === 'inlineStr') text = stripTags(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '');
        else if (t === 'str') text = v != null ? decodeEntities(v) : '';
        else if (t === 'b') text = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : '';
        else if (t !== 'e' && v != null && v !== '') {
          const n = Number(v);
          const st = styleDate[Number(attrOf(cm[1]!, 's') ?? 0)];
          if (st?.date && Number.isFinite(n) && n > 0) {
            const iso = new Date(Math.round((n - 25569) * 86400000)).toISOString().slice(0, 10);
            text = st.monthOnly ? iso.slice(0, 7) : iso;
          } else text = Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : String(Math.round(n * 1e6) / 1e6)) : v;
        }
        cells[c] = text.replace(/\xa0/g, ' ').trim();
      }
      rows[r] = Array.from({ length: cells.length }, (_, i) => cells[i] ?? '');
    }
    for (let i = 0; i < rows.length; i++) rows[i] ??= [];
    sheets.push({ name, rows: trimGrid(rows) });
  }
  return sheets;
}

function decodeText(buf: Buffer): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return new TextDecoder('utf-8').decode(buf.subarray(3));
  // UTF-16 without a BOM: every other byte is zero in plain ASCII text.
  if (buf.length > 4 && buf[1] === 0 && buf[3] === 0) return new TextDecoder('utf-16le').decode(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('latin1').decode(buf); // ANSI exports from older Windows software
  }
}

/** RFC 4180 CSV (quotes, doubled quotes, line breaks inside quotes) with any single-character delimiter. */
export function parseDelimited(text: string, delimiter?: string): string[][] {
  if (!delimiter) {
    const sample = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 10);
    const counts = ['\t', ',', ';', '|'].map((d) => ({ d, n: sample.reduce((t, l) => t + l.split(d).length - 1, 0) }));
    delimiter = counts.sort((a, b) => b.n - a.n)[0]!.n > 0 ? counts[0]!.d : ',';
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell.trim() === '') { quoted = true; cell = ''; }
    else if (ch === delimiter) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell.trim()); rows.push(row); row = []; cell = '';
      if (rows.length > MAX_ROWS + 50) break;
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell.trim()); rows.push(row); }
  return rows.map((r) => r.map((c) => c.replace(/\xa0/g, ' ').replace(/^="(.*)"$/, '$1')));
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#8377': '₹' };
const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (ENTITIES[k] != null) return ENTITIES[k]!;
    if (k.startsWith('#x')) return String.fromCodePoint(parseInt(k.slice(2), 16));
    if (k.startsWith('#')) return String.fromCodePoint(Number(k.slice(1)));
    return m;
  });
const stripTags = (s: string) => decodeEntities(s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

/** HTML tables (what many "Export to Excel" buttons really write into a .xls file). */
function readHtml(text: string): SheetGrid[] {
  const sheets: SheetGrid[] = [];
  const tables = text.match(/<table[\s\S]*?<\/table>/gi) ?? [];
  tables.forEach((t, ti) => {
    const rows: string[][] = [];
    for (const tr of t.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
      const cells: string[] = [];
      for (const m of tr.matchAll(/<t([dh])([^>]*)>([\s\S]*?)<\/t\1>/gi)) {
        cells.push(stripTags(m[3]!));
        const span = Number(/colspan\s*=\s*["']?(\d+)/i.exec(m[2]!)?.[1] ?? 1);
        for (let i = 1; i < Math.min(span, MAX_COLS); i++) cells.push('');
      }
      rows.push(cells.slice(0, MAX_COLS));
    }
    const grid = trimGrid(rows);
    if (grid.length) sheets.push({ name: tables.length > 1 ? `Table ${ti + 1}` : 'Sheet1', rows: grid });
  });
  return sheets;
}

/** Excel 2003 XML spreadsheet (older Tally / Busy "Excel" exports). */
function readXmlSpreadsheet(text: string): SheetGrid[] {
  const sheets: SheetGrid[] = [];
  for (const ws of text.matchAll(/<(?:ss:)?Worksheet\b([^>]*)>([\s\S]*?)<\/(?:ss:)?Worksheet>/gi)) {
    const name = decodeEntities(/(?:ss:)?Name="([^"]*)"/i.exec(ws[1]!)?.[1] ?? `Sheet${sheets.length + 1}`);
    const rows: string[][] = [];
    for (const rm of ws[2]!.matchAll(/<(?:ss:)?Row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:ss:)?Row>)/gi)) {
      const at = Number(/(?:ss:)?Index="(\d+)"/i.exec(rm[1]!)?.[1] ?? 0);
      while (at && rows.length < at - 1) rows.push([]);
      const cells: string[] = [];
      for (const cm of (rm[2] ?? '').matchAll(/<(?:ss:)?Cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:ss:)?Cell>)/gi)) {
        const idx = Number(/(?:ss:)?Index="(\d+)"/i.exec(cm[1]!)?.[1] ?? 0);
        while (idx && cells.length < idx - 1) cells.push('');
        const data = /<(?:ss:)?Data\b([^>]*)>([\s\S]*?)<\/(?:ss:)?Data>/i.exec(cm[2] ?? '');
        let v = data ? stripTags(data[2]!) : '';
        if (data && /Type="DateTime"/i.test(data[1]!)) v = v.slice(0, 10);
        cells.push(v);
      }
      rows.push(cells.slice(0, MAX_COLS));
    }
    sheets.push({ name, rows: trimGrid(rows) });
  }
  return sheets;
}

export async function readSpreadsheet(buf: Buffer): Promise<SheetGrid[]> {
  if (!buf.length) throw bad('The file is empty');
  let sheets: SheetGrid[];
  if (buf[0] === 0x50 && buf[1] === 0x4b) sheets = await readXlsx(buf); // zip → .xlsx
  else if (buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) {
    throw bad('This is an old Excel 97-2003 (.xls) file. Open it in Excel, choose File → Save As → "Excel Workbook (.xlsx)" or "CSV", and upload that file.');
  } else {
    const text = decodeText(buf);
    if (/<(ss:)?Workbook\b[\s\S]{0,400}urn:schemas-microsoft-com:office:spreadsheet/i.test(text.slice(0, 4000))) sheets = readXmlSpreadsheet(text);
    else if (/<table\b/i.test(text.slice(0, 200_000))) sheets = readHtml(text);
    else if (text.includes('\u0000')) throw bad('This file type is not supported. Upload an Excel (.xlsx) or CSV file.');
    else sheets = [{ name: 'Sheet1', rows: trimGrid(parseDelimited(text).map((r) => r.slice(0, MAX_COLS))) }];
  }
  sheets = sheets.filter((s) => s.rows.length);
  if (!sheets.length) throw bad('No rows found in the file');
  for (const s of sheets) checkSize(s.rows);
  return sheets;
}
