'use client';
import { istDateString } from '@kush/core';
import { Badge, Card, CardBody, CardHeader } from '@/components/ui/card';
import { Checkbox, SelectField, TextField } from '@/components/ui/field';
import { cn } from '@/lib/cn';
import type { RouterOutputs } from '@/lib/trpc';
import { colLetter, isAutoColumn, type ImportKind } from './shared';

export type Parsed = RouterOutputs['imports']['parse'];
export type Mapping = Parsed['mapping'];
export type FieldKey = keyof Mapping;
export interface Options { powerInName?: boolean; fillDown?: boolean; batchUnderItem?: boolean }
export interface StockSettings { asOn: string; locationId: string; createMissing: boolean }

const clip = (s: string, n = 22) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Step 2: which row holds the column names, and which column is which field. */
export function ColumnsStep({ kind, parsed, headerRow, mapping, source, options, stock, locations, canCreateItems, busy, onSheet, onHeaderRow, onMapping, onOptions, onStock }: {
  kind: ImportKind;
  parsed: Parsed;
  headerRow: number;
  mapping: Mapping;
  source: Parsed['source'];
  options: Options;
  stock: StockSettings;
  locations: { id: string; name: string; isDefault: boolean }[];
  canCreateItems: boolean;
  busy: boolean;
  onSheet: (name: string) => void;
  onHeaderRow: (row: number) => void;
  onMapping: (m: Mapping) => void;
  onOptions: (o: Options) => void;
  onStock: (s: StockSettings) => void;
}) {
  const headers = parsed.rows[headerRow] ?? [];
  const data = parsed.rows.slice(headerRow + 1).filter((r) => r.some((c) => c));
  const width = Math.max(headers.length, ...parsed.rows.slice(0, 15).map((r) => r.length));
  const samples = (col: number) => [...new Set(data.map((r) => r[col] ?? '').filter(Boolean))].slice(0, 3);
  const setField = (key: FieldKey, col: number | null) => {
    const next: Mapping = { ...mapping };
    // A column can feed one field only: taking it moves it away from the field that had it.
    if (col != null) for (const k of Object.keys(next) as FieldKey[]) if (next[k] === col) delete next[k];
    if (col == null) delete next[key]; else next[key] = col;
    onMapping(next);
  };
  const main = parsed.fields.filter((f) => !f.forNewItems);
  const forNew = parsed.fields.filter((f) => f.forNewItems);
  const missing = parsed.fields.filter((f) => f.required && mapping[f.key as FieldKey] == null && !(kind === 'stock' && f.key === 'name' && (mapping.code != null || mapping.barcode != null)));

  const fieldRow = (f: Parsed['fields'][number]) => {
    const key = f.key as FieldKey;
    const col = mapping[key];
    return (
      <tr key={f.key} className="border-t border-line align-top">
        <td className="py-2.5 pl-5 pr-3">
          <span className="font-medium text-ink">{f.label}</span>{f.required && <span className="text-danger" aria-label="required"> *</span>}
          {f.hint && <p className="mt-0.5 max-w-xs text-xs text-muted">{f.hint}</p>}
        </td>
        <td className="px-3 py-2.5">
          <select aria-label={`Column for ${f.label}`} value={col ?? ''} onChange={(e) => setField(key, e.target.value === '' ? null : Number(e.target.value))}
            className={cn('h-9 w-full min-w-48 rounded-lg border bg-white px-2 text-sm', f.required && col == null ? 'border-danger' : 'border-line')}>
            <option value="">— not in this file —</option>
            {headers.map((h, i) => (
              <option key={i} value={i} disabled={isAutoColumn(h)}>{colLetter(i)} · {h || '(no header)'}{isAutoColumn(h) ? ' (worked out by Excel, never imported)' : ''}</option>
            ))}
          </select>
        </td>
        <td className="px-3 py-2.5 text-xs text-muted">{col != null ? samples(col).map((s) => clip(s, 28)).join(' · ') || '(empty)' : ''}</td>
        <td className="py-2.5 pl-3 pr-5">{col != null && source[key] && <Badge tone={source[key] === 'remembered' ? 'teal' : 'neutral'}>{source[key] === 'remembered' ? 'as last time' : 'guessed'}</Badge>}</td>
      </tr>
    );
  };

  return (
    <div className="flex flex-col gap-5">
      <Card>
        <CardHeader title="Which row has the column names?" description={`Pick the row with the headings; everything below it is read as data. ${parsed.sheets.length > 1 ? 'This file has several sheets: choose the one to import.' : ''}`}
          actions={parsed.sheets.length > 1 ? (
            <select aria-label="Sheet" value={parsed.sheet} disabled={busy} onChange={(e) => onSheet(e.target.value)} className="h-9 rounded-lg border border-line bg-white px-2 text-sm">
              {parsed.sheets.map((s) => <option key={s.name} value={s.name}>{s.name} ({s.rows} rows)</option>)}
            </select>
          ) : undefined} />
        <div className="max-h-80 overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-canvas text-muted">
              <tr><th className="w-24 px-3 py-1.5 text-left font-medium">Row</th>{Array.from({ length: Math.min(width, 30) }, (_, i) => <th key={i} className="px-2 py-1.5 text-left font-medium">{colLetter(i)}</th>)}</tr>
            </thead>
            <tbody>
              {parsed.rows.slice(0, 15).map((r, i) => (
                <tr key={i} onClick={() => onHeaderRow(i)} className={cn('cursor-pointer border-t border-line', i === headerRow ? 'bg-aqua-100 font-semibold text-navy' : i < headerRow ? 'text-muted/60' : 'hover:bg-aqua-50')}>
                  <td className="px-3 py-1.5">
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input type="radio" name="headerRow" className="accent-teal-700" checked={i === headerRow} onChange={() => onHeaderRow(i)} /> {i + 1}
                    </label>
                  </td>
                  {Array.from({ length: Math.min(width, 30) }, (_, c) => <td key={c} className="whitespace-nowrap px-2 py-1.5">{clip(r[c] ?? '')}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="border-t border-line px-5 py-2 text-xs text-muted">{data.length.toLocaleString('en-IN')} data row(s) below the heading row{parsed.rows.length > 15 ? ' (first 15 rows of the sheet shown)' : ''}.</p>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader title="Match the columns" description={parsed.remembered ? 'Columns with the same headings as your last import are matched the same way. Check every match before going on.' : 'We matched the columns by their headings. Check every match before going on.'} />
        <div className="overflow-x-auto">
          <table className="w-full text-sm" style={{ minWidth: 720 }}>
            <thead className="bg-canvas text-left text-xs uppercase tracking-wide text-muted">
              <tr><th className="py-2 pl-5 pr-3 font-medium">Field</th><th className="px-3 py-2 font-medium">Column in your file</th><th className="px-3 py-2 font-medium">Sample values</th><th className="py-2 pl-3 pr-5 font-medium" /></tr>
            </thead>
            <tbody>
              {main.map(fieldRow)}
              {forNew.length > 0 && (
                <tr className="border-t border-line bg-canvas"><td colSpan={4} className="px-5 py-2 text-xs font-medium uppercase tracking-wide text-muted">Only used to create items that are not in the system yet</td></tr>
              )}
              {forNew.map(fieldRow)}
            </tbody>
          </table>
        </div>
        {missing.length > 0 && <p role="alert" className="border-t border-line px-5 py-2 text-sm text-danger">Choose a column for: {missing.map((f) => f.label).join(', ')}</p>}
      </Card>

      <Card>
        <CardHeader title="How the file is laid out" />
        <CardBody className="grid gap-1 sm:grid-cols-2">
          <Checkbox label="Item names include the lens power" description='Marg keeps one item per power ("SN60WF +21.50 D"): the power is split off so the rows become powers of one lens. Only when there is no Power column.'
            checked={!!options.powerInName} onChange={(e) => onOptions({ ...options, powerInName: e.target.checked })} />
          <Checkbox label="Item name only on the first row" description="Rows below an item with an empty name belong to that item (grouped reports). A heading row without a batch is left out."
            checked={!!options.fillDown} onChange={(e) => onOptions({ ...options, fillDown: e.target.checked, batchUnderItem: e.target.checked ? false : options.batchUnderItem })} />
          {kind === 'stock' && (
            <Checkbox label="Batches are listed under each item (TallyPrime)" description="The item column holds the item, then its batches below it. Items must already be in the system."
              checked={!!options.batchUnderItem} onChange={(e) => onOptions({ ...options, batchUnderItem: e.target.checked, fillDown: e.target.checked ? false : options.fillDown })} />
          )}
        </CardBody>
      </Card>

      {kind === 'stock' && (
        <Card>
          <CardHeader title="Opening stock details" description="The stock in this file is what you had on this date. Importing again for the same date replaces what the earlier import of that date created for the same items." />
          <CardBody className="grid gap-4 sm:grid-cols-3">
            <TextField label="Stock as on" type="date" value={stock.asOn} max={istDateString()} onChange={(e) => onStock({ ...stock, asOn: e.target.value })} />
            <SelectField label="Location" hint="Used for rows without a location column value" value={stock.locationId} onChange={(e) => onStock({ ...stock, locationId: e.target.value })}>
              {locations.length === 0 && <option value="">Main store (default)</option>}
              {locations.map((l) => <option key={l.id} value={l.isDefault ? '' : l.id}>{l.name}{l.isDefault ? ' (default)' : ''}</option>)}
            </SelectField>
            {canCreateItems && (
              <Checkbox className="self-end" label="Create these items too" description="Items not in the system are created from the item columns of this file. (Missing powers of a lens you already have are always added.)"
                checked={stock.createMissing} onChange={(e) => onStock({ ...stock, createMissing: e.target.checked })} />
            )}
          </CardBody>
        </Card>
      )}
    </div>
  );
}
