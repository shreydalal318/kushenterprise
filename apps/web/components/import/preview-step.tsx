'use client';
import { useMemo, useState } from 'react';
import { AlertTriangle, CircleAlert } from 'lucide-react';
import { formatDate } from '@kush/core';
import { Alert, Badge, Card } from '@/components/ui/card';
import { EmptyRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { rupees } from '@/lib/format';
import type { RouterOutputs } from '@/lib/trpc';

export type ItemsPreview = RouterOutputs['imports']['previewItems'];
export type StockPreview = RouterOutputs['imports']['previewStock'];
type Issue = { level: 'error' | 'warning'; message: string };

const SHOW = 300;
const STATUS: Record<string, { label: string; tone: 'ok' | 'teal' | 'neutral' | 'warn' | 'danger' }> = {
  create: { label: 'New', tone: 'ok' }, update: { label: 'Update', tone: 'teal' }, same: { label: 'No change', tone: 'neutral' },
  ok: { label: 'Import', tone: 'ok' }, 'new-item': { label: 'New item', tone: 'teal' }, skip: { label: 'Left out', tone: 'neutral' }, error: { label: 'Problem', tone: 'danger' },
};

function Tile({ label, value, tone }: { label: string; value: string | number; tone?: 'danger' | 'warn' | 'ok' }) {
  return (
    <Card className="px-4 py-3">
      <p className="text-xs text-muted">{label}</p>
      <p className={cn('text-xl font-semibold', tone === 'danger' && 'text-danger', tone === 'warn' && 'text-warn', tone === 'ok' && 'text-ok')}>{value}</p>
    </Card>
  );
}

function Issues({ issues }: { issues: Issue[] }) {
  if (!issues.length) return null;
  return (
    <ul className="flex flex-col gap-0.5">
      {issues.map((i, n) => (
        <li key={n} className={cn('flex items-start gap-1 text-xs', i.level === 'error' ? 'text-danger' : 'text-warn')}>
          {i.level === 'error' ? <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden /> : <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden />}
          <span><span className="sr-only">{i.level === 'error' ? 'Problem: ' : 'Note: '}</span>{i.message}</span>
        </li>
      ))}
    </ul>
  );
}

type Filter = 'all' | 'problems' | 'changes';
function Filters({ value, onChange, counts }: { value: Filter; onChange: (f: Filter) => void; counts: Record<Filter, number> }) {
  const labels: Record<Filter, string> = { all: 'All rows', problems: 'Problems and notes', changes: 'What will change' };
  return (
    <div role="tablist" aria-label="Show rows" className="flex flex-wrap gap-1">
      {(Object.keys(labels) as Filter[]).map((f) => (
        <button key={f} role="tab" aria-selected={value === f} type="button" onClick={() => onChange(f)}
          className={cn('rounded-full border px-3 py-1 text-sm', value === f ? 'border-teal bg-aqua-100 font-semibold text-navy' : 'border-line bg-white text-muted hover:text-ink')}>
          {labels[f]} <span className="text-xs">({counts[f]})</span>
        </button>
      ))}
    </div>
  );
}

const rowClass = (status: string, issues: Issue[]) =>
  status === 'error' ? 'bg-danger-50' : issues.some((i) => i.level === 'warning') && status !== 'skip' ? 'bg-warn-50' : status === 'skip' || status === 'same' ? 'text-muted' : '';

export function ItemsPreviewView({ p }: { p: ItemsPreview }) {
  const [filter, setFilter] = useState<Filter>(p.totals.errorRows ? 'problems' : 'all');
  const counts = {
    all: p.rows.length,
    problems: p.rows.filter((r) => r.issues.length).length,
    changes: p.rows.filter((r) => r.status === 'create' || r.status === 'update').length,
  };
  const rows = useMemo(() => p.rows.filter((r) => filter === 'all' || (filter === 'problems' ? r.issues.length > 0 : r.status === 'create' || r.status === 'update')), [p.rows, filter]);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Tile label="New items" value={p.totals.productsNew} tone="ok" />
        <Tile label="Items updated" value={p.totals.productsUpdated} />
        <Tile label="No change" value={p.totals.productsSame} />
        <Tile label="New lens powers" value={p.totals.variantsNew} />
        <Tile label="Rows with problems" value={p.totals.errorRows} tone={p.totals.errorRows ? 'danger' : undefined} />
        <Tile label="Rows left out" value={p.totals.skippedRows} />
      </div>
      {(p.newCategories.length > 0 || p.newBrands.length > 0) && (
        <Alert tone="info">
          {p.newCategories.length > 0 && <p>New categories: {p.newCategories.join(', ')}</p>}
          {p.newBrands.length > 0 && <p>New brands: {p.newBrands.join(', ')}</p>}
        </Alert>
      )}
      {p.costHidden && <Alert tone="warn">The purchase rate column is left out: your account cannot see or set costs.</Alert>}
      <Filters value={filter} onChange={setFilter} counts={counts} />
      <Card className="overflow-hidden">
        <Table minWidth={900}>
          <THead><tr><Th className="w-16">Row</Th><Th>Status</Th><Th>Item</Th><Th>Power</Th><Th>Found as</Th><Th>What happens</Th></tr></THead>
          <tbody>
            {rows.length === 0 && <EmptyRow cols={6}>Nothing to show here.</EmptyRow>}
            {rows.slice(0, SHOW).map((r) => (
              <Tr key={r.rowNo} className={cn('align-top', rowClass(r.status, r.issues))}>
                <Td className="num text-xs">{r.rowNo}</Td>
                <Td><Badge tone={STATUS[r.status]!.tone}>{STATUS[r.status]!.label}</Badge></Td>
                <Td><p className="font-medium">{r.name || '—'}</p>{r.code && <p className="font-mono text-xs text-muted">{r.code}</p>}</Td>
                <Td className="whitespace-nowrap">{r.variant ?? ''}</Td>
                <Td className="text-xs">{r.product ?? ''}{r.matchedBy && <span className="block text-muted">matched by {r.matchedBy}</span>}</Td>
                <Td className="text-xs">
                  {r.detail.length > 0 && <ul className="mb-1 list-disc pl-4">{r.detail.map((d) => <li key={d}>{d}</li>)}</ul>}
                  <Issues issues={r.issues} />
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
        {rows.length > SHOW && <p className="border-t border-line px-5 py-2 text-xs text-muted">Showing the first {SHOW} of {rows.length} rows.</p>}
      </Card>
    </div>
  );
}

export function StockPreviewView({ p }: { p: StockPreview }) {
  const [filter, setFilter] = useState<Filter>(p.totals.errorRows ? 'problems' : 'all');
  const counts = {
    all: p.rows.length,
    problems: p.rows.filter((r) => r.issues.length).length,
    changes: p.rows.filter((r) => r.status === 'ok' || r.status === 'new-item').length,
  };
  const rows = useMemo(() => p.rows.filter((r) => filter === 'all' || (filter === 'problems' ? r.issues.length > 0 : r.status === 'ok' || r.status === 'new-item')), [p.rows, filter]);
  const showValue = p.totals.value != null;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Tile label="Stock lines" value={p.totals.lines} tone="ok" />
        <Tile label="Units" value={p.totals.units.toLocaleString('en-IN')} />
        {showValue ? <Tile label="Value at cost" value={rupees(p.totals.value)} /> : <Tile label="Items" value={p.totals.items} />}
        <Tile label="New items to create" value={p.totals.newItems} />
        <Tile label="Rows with problems" value={p.totals.errorRows} tone={p.totals.errorRows ? 'danger' : undefined} />
        <Tile label="Rows left out" value={p.totals.skippedRows} />
      </div>
      {p.totals.byLocation.length > 1 && (
        <Alert tone="info">One opening entry is made per location: {p.totals.byLocation.map((l) => `${l.location} (${l.units} units${l.value != null ? `, ${rupees(l.value)}` : ''})`).join('; ')}.</Alert>
      )}
      {p.replaces && p.replaces.blockers.length === 0 && (
        <Alert tone="warn">
          Opening stock of these items for this date was imported before ({p.replaces.grns.map((g) => `${g.number}: ${g.units} units`).join('; ')}). Importing again <strong>replaces</strong> that stock with this file. Stock entered by hand and other items are not touched.
        </Alert>
      )}
      {p.replaces && p.replaces.blockers.length > 0 && (
        <Alert>
          <p className="font-medium">This file cannot replace the earlier import ({p.replaces.grns.map((g) => g.number).join(', ')}): some of that stock has already been used.</p>
          <ul className="mt-1 list-disc pl-5">{p.replaces.blockers.map((b) => <li key={b}>{b}</li>)}</ul>
          <p className="mt-1">Record the differences as stock adjustments instead, or import these items for a different date.</p>
        </Alert>
      )}
      {p.unmatched.length > 0 && (
        <Alert tone="warn">
          <p className="font-medium">{p.unmatched.length} item(s) are not in the system yet:</p>
          <p className="mt-0.5">{p.unmatched.slice(0, 12).map((u) => u.code ? `${u.name} (${u.code})` : u.name).join(', ')}{p.unmatched.length > 12 ? ` and ${p.unmatched.length - 12} more` : ''}.</p>
          <p className="mt-1">{p.canCreateItems ? 'Go back and tick "Create these items too", or import the item master first.' : 'Import the item master first (or ask someone with "Manage products").'}</p>
        </Alert>
      )}
      {p.newItems.length > 0 && <Alert tone="info">Items to create: {p.newItems.slice(0, 15).map((n) => `${n.product ?? ''}${n.variant ? ` ${n.variant}` : ''}`).join(', ')}{p.newItems.length > 15 ? ` and ${p.newItems.length - 15} more` : ''}.</Alert>}
      {p.costHidden && <Alert tone="warn">Cost and value columns are left out: your account cannot see or set costs. Stock is valued at each item’s purchase rate.</Alert>}
      <Filters value={filter} onChange={setFilter} counts={counts} />
      <Card className="overflow-hidden">
        <Table minWidth={1000}>
          <THead><tr>
            <Th className="w-16">Row</Th><Th>Status</Th><Th>Item</Th><Th>Batch</Th><Th>Expiry</Th><Th className="text-right">Qty</Th>
            {showValue && <><Th className="text-right">Cost</Th><Th className="text-right">Value</Th></>}<Th>Serials</Th><Th>Location</Th><Th>Notes</Th>
          </tr></THead>
          <tbody>
            {rows.length === 0 && <EmptyRow cols={showValue ? 11 : 9}>Nothing to show here.</EmptyRow>}
            {rows.slice(0, SHOW).map((r) => (
              <Tr key={r.rowNo} className={cn('align-top', rowClass(r.status, r.issues))}>
                <Td className="num text-xs">{r.rowNo}</Td>
                <Td><Badge tone={STATUS[r.status]!.tone}>{STATUS[r.status]!.label}</Badge></Td>
                <Td><p className="font-medium">{r.item}{r.variant ? ` ${r.variant}` : ''}</p>{r.product && <p className="text-xs text-muted">{r.product}</p>}</Td>
                <Td className="font-mono text-xs">{r.batchNo ?? ''}</Td>
                <Td className="whitespace-nowrap text-xs">{r.expiry ? formatDate(r.expiry) : ''}</Td>
                <Td className="num">{r.qty ?? ''}</Td>
                {showValue && <><Td className="num text-xs">{r.rate != null ? rupees(r.rate) : ''}</Td><Td className="num text-xs">{r.value != null ? rupees(r.value) : ''}</Td></>}
                <Td className="text-xs">{r.serialCount || ''}</Td>
                <Td className="text-xs">{r.location ?? ''}</Td>
                <Td className="max-w-sm"><Issues issues={r.issues} /></Td>
              </Tr>
            ))}
          </tbody>
        </Table>
        {rows.length > SHOW && <p className="border-t border-line px-5 py-2 text-xs text-muted">Showing the first {SHOW} of {rows.length} rows.</p>}
      </Card>
    </div>
  );
}
