'use client';
import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/cn';

type Kind = 'items' | 'stock';

const SOURCES: { id: string; name: string; items: string[]; stock: string[]; note?: string }[] = [
  {
    id: 'marg',
    name: 'Marg ERP',
    items: [
      'Open Masters → Item (the item list), or Reports → Item List / Rate List.',
      'Choose the columns you need: Item Name, Company, HSN Code, GST %, Unit / Pack, MRP, Sale Rate, Purchase Rate, Barcode.',
      'Use the Excel button (or Print → Export → Excel) and save the file.',
    ],
    stock: [
      'Open Stock reports → Batch-wise Stock (stock with batch, expiry) as on your opening date.',
      'Keep Item Name, Batch No., Expiry, Closing Qty, Cost / Purchase Rate, MRP columns. Add Serial No. if you keep lens serials.',
      'Export to Excel and save. If each batch row has no item name, tick "item name only on the first row" on the next step.',
    ],
    note: 'Marg often keeps each lens power as its own item ("SN60WF +21.50D"). Tick "item names include the lens power" so they become powers of one lens.',
  },
  {
    id: 'busy',
    name: 'Busy',
    items: [
      'Display → Masters List → Item (or Item Master List), add the columns Alias / Code, Group, HSN, Tax Category / GST %, Unit, MRP, Sale Price, Purchase Price.',
      'Press the Excel / Export button and save as .xlsx.',
    ],
    stock: [
      'Display → Stock Status → Batch-wise (or Item-wise Batch Stock) as on your opening date.',
      'Export to Excel with Batch No., Expiry, Quantity and Rate / Value columns.',
    ],
  },
  {
    id: 'tally',
    name: 'TallyPrime',
    items: [
      'Gateway → Display More Reports → List of Accounts → choose Stock Items (or Inventory masters).',
      'Press Alt+E (Export) → Excel (Spreadsheet) and save.',
    ],
    stock: [
      'Gateway → Stock Summary. Press F12 (Configure) and turn on batch-wise details; set the period to end on your opening date.',
      'Press Alt+E (Export) → Excel (Spreadsheet). Quantity, Rate and Value columns are read as they are ("10 Nos", "250.00/Nos").',
      'Tally lists batches under their item in the same column: tick "batches are listed under each item (TallyPrime)" on the next step. Import the item master first so items are recognised.',
    ],
  },
  {
    id: 'other',
    name: 'Any other sheet',
    items: ['Any Excel or CSV file with one row per item works; you match the columns on the next step. Or download the template and fill it.'],
    stock: ['One row per batch: item, batch, expiry, quantity, cost. Download the template if you are typing it fresh.'],
  },
];

/** Short "how to export" notes for the software the owner is moving from. */
export function ExportHelp({ kind }: { kind: Kind }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="flex flex-col divide-y divide-line rounded-lg border border-line">
      {SOURCES.map((s) => (
        <div key={s.id}>
          <button type="button" onClick={() => setOpen(open === s.id ? null : s.id)} aria-expanded={open === s.id}
            className="flex w-full items-center justify-between px-4 py-2.5 text-left text-sm font-medium hover:bg-aqua-50">
            {s.name}: export {kind === 'items' ? 'the item list' : 'batch-wise stock'} to Excel
            <ChevronDown className={cn('size-4 text-muted transition-transform', open === s.id && 'rotate-180')} aria-hidden />
          </button>
          {open === s.id && (
            <div className="px-4 pb-3 text-sm text-muted">
              <ol className="list-decimal space-y-1 pl-5">{s[kind].map((t) => <li key={t}>{t}</li>)}</ol>
              {s.note && <p className="mt-2 text-xs">{s.note}</p>}
              <p className="mt-2 text-xs">Old .xls files: open in Excel and Save As .xlsx or CSV first.</p>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
