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
      <PageHeader title="Import"
        actions={<TemplateButton kind="both" label="Template (both sheets)" />} />
      <div className="grid gap-5 md:grid-cols-2">
        <Card>
          <CardHeader title={<span className="flex items-center gap-2"><PackageSearch className="size-5 text-teal-700" aria-hidden /> 1. Items</span>} />
          <CardBody>
            <div className="flex flex-wrap gap-2">
              {items ? <LinkButton href="/app/stock/import/items">Import items</LinkButton> : <p className="text-sm text-muted">No permission</p>}
              <TemplateButton kind="items" label="Items template" />
            </div>
            {items && <Recent kind="items" />}
          </CardBody>
        </Card>
        <Card>
          <CardHeader title={<span className="flex items-center gap-2"><Boxes className="size-5 text-teal-700" aria-hidden /> 2. Opening stock</span>} />
          <CardBody>
            <div className="flex flex-wrap gap-2">
              {stock ? <LinkButton href="/app/stock/import/stock">Import opening stock</LinkButton> : <p className="text-sm text-muted">No permission</p>}
              <TemplateButton kind="stock" label="Opening stock template" />
            </div>
            {stock && <Recent kind="stock" />}
          </CardBody>
        </Card>
      </div>
      <div className="grid gap-5 md:grid-cols-2">
        <Card>
          <CardHeader title="Item export" />
          <CardBody><ExportHelp kind="items" /></CardBody>
        </Card>
        <Card>
          <CardHeader title="Stock export" />
          <CardBody><ExportHelp kind="stock" /></CardBody>
        </Card>
      </div>
      <Card>
        <CardHeader title="Formats" />
        <CardBody>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
            <li>Expiry: 08/27, 08/2027 or 31-08-2027</li>
            <li>Serials: one per unit, comma-separated</li>
            <li>GST % and units: as in Settings</li>
          </ul>
        </CardBody>
      </Card>
    </div>
  );
}
