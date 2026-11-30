'use client';
import Link from 'next/link';
import { Boxes, PackageSearch } from 'lucide-react';
import { formatDate } from '@kush/core';
import { Card, CardBody, CardHeader, PageHeader } from '@/components/ui/card';
import { LinkButton } from '@/components/ui/link-button';
import { trpc } from '@/lib/trpc';
import { useMe } from '@/lib/use-me';
import { ExportHelp } from './export-help';
import { TemplateButton } from './template-button';

function Recent({ kind }: { kind: 'items' | 'stock' }) {
  const q = trpc.imports.recent.useQuery({ kind });
  if (!q.data?.length) return null;
  return (
    <ul className="mt-3 divide-y divide-line border-t border-line text-sm">
      {q.data.slice(0, 3).map((r) => (
        <li key={r.id} className="py-2">
          {r.grnId ? <Link href={`/app/stock/receipts/${r.grnId}`} className="text-teal-700 hover:underline">{r.summary}</Link> : r.summary}
          <span className="block text-xs text-muted">{formatDate(r.at)} · {r.by}</span>
        </li>
      ))}
    </ul>
  );
}

/** Start page for moving from Marg / Busy / Tally: item master first, then batch-wise opening stock. */
export function ImportHome() {
  const { can } = useMe();
  const items = can('MANAGE_PRODUCTS');
  const stock = can('MANAGE_STOCK');
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Import from Excel" description="Moving from Marg ERP, Busy or TallyPrime: bring the item master first, then the batch-wise opening stock. Every import shows a full preview before anything is saved, and importing the same file again updates instead of duplicating."
        actions={<TemplateButton kind="both" label="Template (both sheets)" />} />
      <div className="grid gap-5 md:grid-cols-2">
        <Card>
          <CardHeader title={<span className="flex items-center gap-2"><PackageSearch className="size-5 text-teal-700" aria-hidden /> 1. Item master</span>}
            description="Products with category, brand, HSN, GST %, unit, MRP, sale and purchase rates, barcode and reorder level. Lens rows with a power become powers of one lens." />
          <CardBody>
            <div className="flex flex-wrap gap-2">
              {items ? <LinkButton href="/app/stock/import/items">Import items</LinkButton> : <p className="text-sm text-muted">Needs the “Manage products” permission.</p>}
              <TemplateButton kind="items" label="Items template" />
            </div>
            {items && <Recent kind="items" />}
          </CardBody>
        </Card>
        <Card>
          <CardHeader title={<span className="flex items-center gap-2"><Boxes className="size-5 text-teal-700" aria-hidden /> 2. Opening stock (batch-wise)</span>}
            description="Stock on hand as on a date: batch, expiry, quantity, cost for valuation and lens serial numbers. Goes in as an opening-stock entry like stock received by hand." />
          <CardBody>
            <div className="flex flex-wrap gap-2">
              {stock ? <LinkButton href="/app/stock/import/stock">Import opening stock</LinkButton> : <p className="text-sm text-muted">Needs the “Manage stock” permission.</p>}
              <TemplateButton kind="stock" label="Opening stock template" />
            </div>
            {stock && <Recent kind="stock" />}
          </CardBody>
        </Card>
      </div>
      <div className="grid gap-5 md:grid-cols-2">
        <Card>
          <CardHeader title="Export the item list" />
          <CardBody><ExportHelp kind="items" /></CardBody>
        </Card>
        <Card>
          <CardHeader title="Export batch-wise stock" />
          <CardBody><ExportHelp kind="stock" /></CardBody>
        </Card>
      </div>
      <Card>
        <CardHeader title="Good to know" />
        <CardBody>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
            <li>Items are found by code first, then barcode, then exact name. Existing items change only in the columns your file has; empty cells never clear anything.</li>
            <li>GST % must be one of the rates in Settings, and units must be in Settings → Units (NOS / PCS are read as pcs).</li>
            <li>Expiry can be 08/27, 08/2027, 31-08-2027 or an Excel date; a month alone means the last day of that month.</li>
            <li>Serial-tracked lenses need one serial number per unit, separated by commas.</li>
            <li>Importing opening stock again for the same date replaces what the earlier import created for those items, unless some of it has already been sold or adjusted.</li>
            <li>A workbook with both an “Items” and an “Opening Stock” sheet works: import the items, then continue with the stock sheet of the same file.</li>
          </ul>
        </CardBody>
      </Card>
    </div>
  );
}
