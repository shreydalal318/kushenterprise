'use client';
import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/cn';

type Kind = 'items' | 'stock';

const SOURCES: { id: string; name: string; items: string[]; stock: string[]; note?: string }[] = [
  {
    id: 'marg',
    name: 'Marg ERP',
    items: ['Masters → Item (or Reports → Item List)', 'Export → Excel'],
    stock: ['Stock reports → Batch-wise Stock', 'Export → Excel'],
    note: 'Tick “Item names include the lens power”.',
  },
  {
    id: 'busy',
    name: 'Busy',
    items: ['Display → Masters List → Item', 'Export → Excel'],
    stock: ['Display → Stock Status → Batch-wise', 'Export → Excel'],
  },
  {
    id: 'tally',
    name: 'TallyPrime',
    items: ['Gateway → List of Accounts → Stock Items', 'Alt+E → Excel'],
    stock: ['Gateway → Stock Summary (F12: batch-wise)', 'Alt+E → Excel', 'Tick “Batches are listed under each item”'],
  },
  {
    id: 'other',
    name: 'Any other sheet',
    items: ['One row per item, or use the template'],
    stock: ['One row per batch, or use the template'],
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
            {s.name}
            <ChevronDown className={cn('size-4 text-muted transition-transform', open === s.id && 'rotate-180')} aria-hidden />
          </button>
          {open === s.id && (
            <div className="px-4 pb-3 text-sm text-muted">
              <ol className="list-decimal space-y-1 pl-5">{s[kind].map((t) => <li key={t}>{t}</li>)}</ol>
              {s.note && <p className="mt-2 text-xs">{s.note}</p>}
              <p className="mt-2 text-xs">Old .xls: save as .xlsx first.</p>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
