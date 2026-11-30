'use client';
import { useId } from 'react';
import { cn } from '@/lib/cn';
import { colLetter, Segmented, sel, type GroupChoice, type ImportInput, type SheetData, type SheetInfo } from './common';

type LedgerMappingInput = NonNullable<ImportInput['ledgerMapping']>;
type BillMappingInput = NonNullable<ImportInput['billMapping']>;
export type LedgerColumns = LedgerMappingInput['columns'];
export type BillColumns = BillMappingInput['columns'];
export type LedgerField = keyof LedgerColumns & string;
export type BillField = keyof BillColumns & string;
type PlainAmount = 'AUTO' | 'DR' | 'CR';

export interface LedgerMap { sheet: string; headerRow: number; columns: LedgerColumns; defaultGroup: string | null; plainAmount: PlainAmount }
export interface BillMap { sheet: string; headerRow: number; columns: BillColumns; side: 'RECEIVABLE' | 'PAYABLE' }

/** What each column means, in an accountant's words. Typed as a full record so a new field in the API shows up here. */
const LEDGER_LABELS: Record<LedgerField, { label: string; short: string; hint?: string; required?: boolean }> = {
  name: { label: 'Ledger / party name', short: 'Name', required: true },
  group: { label: 'Group (Under)', short: 'Group', hint: 'Sundry Debtors, Bank Accounts…' },
  debit: { label: 'Debit (Dr) amount', short: 'Dr', hint: 'Opening Debit column' },
  credit: { label: 'Credit (Cr) amount', short: 'Cr', hint: 'Opening Credit column' },
  amount: { label: 'Balance (one column)', short: 'Balance', hint: 'Use this when there is one balance column instead of Debit / Credit' },
  drCr: { label: 'Dr / Cr column', short: 'Dr/Cr', hint: 'The column that says Dr or Cr next to the balance' },
  gstin: { label: 'GSTIN', short: 'GSTIN' },
  address: { label: 'Address line 1', short: 'Address 1' },
  address2: { label: 'Address line 2', short: 'Address 2' },
  city: { label: 'City / station', short: 'City' },
  state: { label: 'State', short: 'State' },
  pincode: { label: 'PIN code', short: 'PIN' },
  mobile: { label: 'Mobile / phone', short: 'Mobile' },
  email: { label: 'Email', short: 'Email' },
  creditDays: { label: 'Credit days', short: 'Days' },
};
const LEDGER_MAIN: LedgerField[] = ['name', 'group', 'debit', 'credit', 'amount', 'drCr'];
const LEDGER_PARTY: LedgerField[] = ['gstin', 'address', 'address2', 'city', 'state', 'pincode', 'mobile', 'email', 'creditDays'];
const TB_FIELDS: LedgerField[] = ['name', 'debit', 'credit', 'amount', 'drCr'];

const BILL_LABELS: Record<BillField, { label: string; short: string; hint?: string; required?: boolean }> = {
  party: { label: 'Party name', short: 'Party', required: true, hint: 'Reports that print the party once above its bills work too' },
  ref: { label: 'Bill / ref. no.', short: 'Ref', required: true },
  date: { label: 'Bill date', short: 'Date' },
  dueDate: { label: 'Due date', short: 'Due' },
  creditDays: { label: 'Credit days', short: 'Days', hint: 'Used for the due date when there is no due date column' },
  billAmount: { label: 'Bill amount (original)', short: 'Bill amt', hint: 'Used as the pending amount when there is no pending column' },
  pending: { label: 'Pending amount', short: 'Pending', hint: 'Or choose the bill amount when the report has only that' },
  drCr: { label: 'Dr / Cr column', short: 'Dr/Cr' },
};
const BILL_ORDER: BillField[] = ['party', 'ref', 'date', 'dueDate', 'creditDays', 'pending', 'billAmount', 'drCr'];

const pick = <T extends Record<string, unknown>>(o: T, keys: string[]): T => Object.fromEntries(Object.entries(o).filter(([k]) => keys.includes(k))) as T;
const sheetOf = (data: SheetData, name?: string | null) => data.sheets.find((s) => s.name === name) ?? data.sheets[0]!;

/** Mapping for ledgers with openings (or a trial balance), from the sheet's guess or the last import's choices. */
export function ledgerMapFor(data: SheetData, sheetName: string | null | undefined, mode: 'ledgers' | 'tb', keep?: Pick<LedgerMap, 'defaultGroup' | 'plainAmount'>): LedgerMap {
  const s = sheetOf(data, sheetName);
  const last = data.last.ledgers;
  const lastPlain: PlainAmount = last?.plainAmount === 'DR' || last?.plainAmount === 'CR' ? last.plainAmount : 'AUTO';
  const columns: LedgerColumns = { ...s.ledgers.columns };
  return {
    sheet: s.name, headerRow: s.ledgers.headerRow,
    columns: mode === 'tb' ? pick(columns, TB_FIELDS) : columns,
    defaultGroup: keep ? keep.defaultGroup : mode === 'ledgers' ? last?.defaultGroup ?? null : null,
    plainAmount: keep ? keep.plainAmount : mode === 'tb' ? 'DR' : lastPlain,
  };
}
export function billMapFor(data: SheetData, sheetName: string | null | undefined, keepSide?: BillMap['side']): BillMap {
  const s = sheetOf(data, sheetName);
  const lastSide = data.last.bills?.side === 'PAYABLE' ? 'PAYABLE' : 'RECEIVABLE';
  return { sheet: s.name, headerRow: s.bills.headerRow, columns: { ...s.bills.columns }, side: keepSide ?? lastSide };
}

export const ledgerMapProblem = (m: LedgerMap) => (m.columns.name == null ? 'Choose the column with the ledger / party name.' : null);
export const billMapProblem = (m: BillMap) =>
  m.columns.party == null || m.columns.ref == null ? 'Choose the party name and bill number columns.'
  : m.columns.pending == null && m.columns.billAmount == null ? 'Choose the pending amount column.' : null;

/** "C · Debit (Opening Balance)": Tally's two-row headers put Opening / Closing above Debit / Credit. */
function columnLabels(sheet: SheetInfo, headerRow: number): string[] {
  const header = sheet.rows[headerRow - 1] ?? [];
  const above = sheet.rows[headerRow - 2] ?? [];
  return Array.from({ length: sheet.width }, (_, i) => {
    const h = (header[i] ?? '').trim();
    let parent = '';
    if (/^(debit|credit|dr|cr|amount|balance|dr\.|cr\.)$/i.test(h)) {
      for (let k = i; k >= 0; k--) {
        const v = (above[k] ?? '').trim();
        if (v) { parent = v; break; }
      }
    }
    return `${colLetter(i)} · ${h || '(blank)'}${parent && parent !== h ? ` (${parent})` : ''}`;
  });
}

/** Sets one field's column; a column holds one field, so whichever field had it before lets go. */
function setColumn<C extends Record<string, number | null | undefined>>(columns: C, field: string, col: number | null): C {
  const next: Record<string, number | null | undefined> = { ...columns };
  if (col != null) for (const k of Object.keys(next)) if (next[k] === col) next[k] = null;
  next[field] = col;
  return next as C;
}

/** The first rows of the sheet, header row highlighted; click a row number to make it the header. */
function SheetGrid({ sheet, headerRow, mapped, onHeaderRow }: { sheet: SheetInfo; headerRow: number; mapped: Map<number, string[]>; onHeaderRow: (n: number) => void }) {
  const cols = Array.from({ length: sheet.width }, (_, i) => i);
  return (
    <div className="max-h-80 overflow-auto rounded-lg border border-line">
      <table className="min-w-full border-collapse text-xs">
        <thead className="sticky top-0 z-10 bg-canvas">
          <tr>
            <th className="w-10 border-b border-r border-line px-2 py-1 text-muted" scope="col"><span className="sr-only">Row</span></th>
            {cols.map((c) => (
              <th key={c} scope="col" className="border-b border-r border-line px-2 py-1 text-left font-medium text-muted">
                <span>{colLetter(c)}</span>
                {mapped.get(c)?.map((f) => <span key={f} className="ml-1 rounded bg-teal-700 px-1 py-px text-[10px] font-semibold text-white">{f}</span>)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sheet.rows.map((r, i) => {
            const n = i + 1;
            const isHeader = n === headerRow;
            return (
              <tr key={i} className={cn(isHeader ? 'bg-aqua-100 font-semibold text-navy' : n < headerRow ? 'text-muted/70' : 'text-ink')}>
                <th scope="row" className="border-b border-r border-line px-1 py-0.5 text-right font-normal">
                  <button type="button" onClick={() => onHeaderRow(n)} title="Make this the header row" className={cn('w-full rounded px-1 text-right hover:bg-aqua-50', isHeader && 'font-semibold text-teal-800')}>{n}</button>
                </th>
                {cols.map((c) => <td key={c} title={r[c] ?? ''} className={cn('max-w-[14rem] truncate whitespace-nowrap border-b border-r border-line px-2 py-0.5', mapped.has(c) && !isHeader && 'bg-aqua-50/60')}>{r[c] ?? ''}</td>)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ColumnSelect({ label, hint, required, value, labels, onChange }: { label: string; hint?: string; required?: boolean; value: number | null | undefined; labels: string[]; onChange: (v: number | null) => void }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-ink">{label}{required && <span className="text-danger"> *</span>}</label>
      <select id={id} className={cn(sel, 'w-full', required && value == null && 'border-warn')} value={value == null ? '' : String(value)} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}>
        <option value="">— not in the file —</option>
        {labels.map((l, i) => <option key={i} value={i}>{l}</option>)}
      </select>
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </div>
  );
}

function SheetAndHeader({ data, sheet, headerRow, onSheet, onHeaderRow, remembered }: { data: SheetData; sheet: SheetInfo; headerRow: number; onSheet: (name: string) => void; onHeaderRow: (n: number) => void; remembered: boolean }) {
  const sid = useId();
  const hid = useId();
  return (
    <div className="flex flex-wrap items-end gap-4">
      {data.sheets.length > 1 && (
        <div className="flex flex-col gap-1">
          <label htmlFor={sid} className="text-sm font-medium text-ink">Sheet</label>
          <select id={sid} className={sel} value={sheet.name} onChange={(e) => onSheet(e.target.value)}>
            {data.sheets.map((s) => <option key={s.name} value={s.name}>{s.name} ({s.rowCount} rows)</option>)}
          </select>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <label htmlFor={hid} className="text-sm font-medium text-ink">Header row</label>
        <input id={hid} type="number" min={1} max={Math.max(1, sheet.rowCount)} className={cn(sel, 'w-24')} value={headerRow}
          onChange={(e) => { const n = Math.trunc(Number(e.target.value)); if (n >= 1) onHeaderRow(n); }} />
      </div>
      <p className="pb-2 text-xs text-muted">
        {data.fileName}: {sheet.rowCount} rows. The row with the column names is highlighted; click a row number to change it.
        {remembered && ' Columns are matched to the choices of your last import.'}
      </p>
    </div>
  );
}

/** Column mapping for ledgers with opening balances (mode "ledgers") or a trial balance (mode "tb"). */
export function LedgerMappingForm({ data, value, onChange, mode, groups }: { data: SheetData; value: LedgerMap; onChange: (m: LedgerMap) => void; mode: 'ledgers' | 'tb'; groups?: GroupChoice[] }) {
  const sheet = sheetOf(data, value.sheet);
  const labels = columnLabels(sheet, value.headerRow);
  const fields = mode === 'tb' ? TB_FIELDS : LEDGER_MAIN;
  const mapped = new Map<number, string[]>();
  for (const [f, c] of Object.entries(value.columns)) if (c != null) mapped.set(c, [...(mapped.get(c) ?? []), LEDGER_LABELS[f as LedgerField]?.short ?? f]);
  const gid = useId();
  const select = (f: LedgerField) => (
    <ColumnSelect key={f} label={LEDGER_LABELS[f].label} hint={LEDGER_LABELS[f].hint} required={LEDGER_LABELS[f].required} value={value.columns[f]} labels={labels}
      onChange={(c) => onChange({ ...value, columns: setColumn(value.columns, f, c) })} />
  );
  return (
    <div className="flex flex-col gap-4">
      <SheetAndHeader data={data} sheet={sheet} headerRow={value.headerRow} remembered={mode === 'ledgers' && sheet.ledgers.remembered}
        onSheet={(name) => onChange(ledgerMapFor(data, name, mode, { defaultGroup: value.defaultGroup, plainAmount: value.plainAmount }))}
        onHeaderRow={(n) => onChange({ ...value, headerRow: n })} />
      <SheetGrid sheet={sheet} headerRow={value.headerRow} mapped={mapped} onHeaderRow={(n) => onChange({ ...value, headerRow: n })} />
      <div>
        <h3 className="mb-2 text-sm font-semibold text-navy">Which column holds what</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{fields.map(select)}</div>
      </div>
      {mode === 'ledgers' && (
        <details className="rounded-lg border border-line px-3 py-2">
          <summary className="cursor-pointer text-sm font-semibold text-navy">Party details (optional): GSTIN, address, mobile…</summary>
          <p className="mt-1 text-xs text-muted">Used when a new customer or supplier is created from a row.</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{LEDGER_PARTY.map(select)}</div>
        </details>
      )}
      <div className="flex flex-wrap items-start gap-6">
        {mode === 'ledgers' && (
          <div className="flex flex-col gap-1">
            <label htmlFor={gid} className="text-sm font-medium text-ink">Group for rows with no group</label>
            <select id={gid} className={cn(sel, 'w-64')} value={value.defaultGroup ?? ''} onChange={(e) => onChange({ ...value, defaultGroup: e.target.value || null })}>
              <option value="">Ask me in the preview</option>
              {groups?.map((g) => <option key={g.key} value={g.key}>{g.name}</option>)}
            </select>
            <p className="text-xs text-muted">A party list from Marg or Busy usually has no group column: choose Sundry Debtors for customers.</p>
          </div>
        )}
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium text-ink">A balance with no Dr / Cr means</span>
          <Segmented label="A balance with no Dr / Cr means" value={value.plainAmount} onChange={(v) => onChange({ ...value, plainAmount: v })}
            options={mode === 'tb' ? [['DR', 'Debit'], ['CR', 'Credit']] : [['AUTO', 'The group’s usual side'], ['DR', 'Debit'], ['CR', 'Credit']]} />
          <p className="max-w-md text-xs text-muted">
            {mode === 'tb' ? 'Only for a single balance column without Dr / Cr; a minus sign means the other side.' : 'The usual side: customers and assets Dr, suppliers, capital and loans Cr. A minus sign means the other side.'}
          </p>
        </div>
      </div>
    </div>
  );
}

/** Column mapping for pending bills (bill-wise outstanding). */
export function BillMappingForm({ data, value, onChange }: { data: SheetData; value: BillMap; onChange: (m: BillMap) => void }) {
  const sheet = sheetOf(data, value.sheet);
  const labels = columnLabels(sheet, value.headerRow);
  const mapped = new Map<number, string[]>();
  for (const [f, c] of Object.entries(value.columns)) if (c != null) mapped.set(c, [...(mapped.get(c) ?? []), BILL_LABELS[f as BillField]?.short ?? f]);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium text-ink">These bills are</span>
        <Segmented label="These bills are" value={value.side} onChange={(side) => onChange({ ...value, side })}
          options={[['RECEIVABLE', 'Receivable: customers owe us'], ['PAYABLE', 'Payable: we owe suppliers']]} />
      </div>
      <SheetAndHeader data={data} sheet={sheet} headerRow={value.headerRow} remembered={sheet.bills.remembered}
        onSheet={(name) => onChange(billMapFor(data, name, value.side))} onHeaderRow={(n) => onChange({ ...value, headerRow: n })} />
      <SheetGrid sheet={sheet} headerRow={value.headerRow} mapped={mapped} onHeaderRow={(n) => onChange({ ...value, headerRow: n })} />
      <div>
        <h3 className="mb-2 text-sm font-semibold text-navy">Which column holds what</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {BILL_ORDER.map((f) => (
            <ColumnSelect key={f} label={BILL_LABELS[f].label} hint={BILL_LABELS[f].hint} required={BILL_LABELS[f].required} value={value.columns[f]} labels={labels}
              onChange={(c) => onChange({ ...value, columns: setColumn(value.columns, f, c) })} />
          ))}
        </div>
      </div>
    </div>
  );
}
