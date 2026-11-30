'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { FileSpreadsheet, PackageCheck, Plus, Search } from 'lucide-react';
import { istDateString, tallyDate } from '@kush/core';
import { Card, PageHeader } from '@/components/ui/card';
import { LinkButton } from '@/components/ui/link-button';
import { EmptyRow, LoadingRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { rupees } from '@/lib/format';
import { trpc } from '@/lib/trpc';
import { useMe } from '@/lib/use-me';
import { BillBadges, BILLS, sel, SupplierFilter } from './common';

const TABS = [['DUE', 'To pay'], ['OVERDUE', 'Overdue'], ['PAID', 'Paid'], ['CANCELLED', 'Cancelled'], ['ALL', 'All'], ['GRN', 'Not billed yet']] as const;
type Tab = (typeof TABS)[number][0];

/** Supplier bills (Tally purchase vouchers), with what is still to pay, and the GRNs that have no bill yet. */
export function PurchaseBillsScreen() {
  const { can } = useMe();
  const params = useSearchParams();
  const [tab, setTab] = useState<Tab>((params.get('tab') as Tab) || 'DUE');
  const [q, setQ] = useState('');
  const [supplierId, setSupplierId] = useState(params.get('supplier') ?? '');
  const today = istDateString();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const filters = { supplierId: supplierId || undefined, q: q.trim() || undefined, from: from || undefined, to: to || undefined };
  const list = trpc.accounts.purchaseBills.list.useQuery(
    { ...filters, ...(tab === 'CANCELLED' ? { status: 'CANCELLED' as const } : tab === 'ALL' || tab === 'GRN' ? {} : { payment: tab }) },
    { enabled: tab !== 'GRN' },
  );
  const grns = trpc.accounts.purchaseBills.unbilledGrns.useQuery({ supplierId: supplierId || undefined, q: q.trim() || undefined });
  const rows = list.data ?? [];
  const totals = rows.reduce((t, b) => ({ total: t.total + (b.status === 'CANCELLED' ? 0 : b.total), paid: t.paid + b.paid, due: t.due + b.due }), { total: 0, paid: 0, due: 0 });
  // The register covers the dates chosen, else this month so far.
  const regFrom = from || `${(to || today).slice(0, 8)}01`;
  const regTo = to || today;
  return (
    <>
      <PageHeader title="Purchase bills" description="Bills from suppliers (Tally purchase vouchers): goods received on a GRN, or expenses like courier, rent and repairs. Opening bills brought over from Tally are marked Opening."
        actions={<div className="flex flex-wrap gap-2">
          {can('VIEW_ACCOUNTS') && <a href={`/api/reports/purchase-register.xlsx?from=${regFrom}&to=${regTo}`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-white px-4 text-sm font-semibold hover:bg-aqua-50"><FileSpreadsheet className="size-4" aria-hidden /> Purchase register</a>}
          {can('MANAGE_ACCOUNTS') && <LinkButton href={`${BILLS}/new`}><Plus className="size-4" aria-hidden /> New bill</LinkButton>}
        </div>} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div role="tablist" className="flex flex-wrap rounded-lg bg-white p-0.5 ring-1 ring-line">
          {TABS.map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cn('h-9 rounded-md px-3 text-sm', tab === k ? 'bg-aqua-100 font-semibold text-navy' : 'text-muted')}>
              {l}{k === 'GRN' && grns.data && grns.data.length > 0 && <span className="ml-1.5 rounded-full bg-warn-50 px-1.5 text-xs font-semibold text-warn">{grns.data.length}</span>}
            </button>
          ))}
        </div>
        <label className="relative"><span className="sr-only">Search</span><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tab === 'GRN' ? 'GRN, invoice no. or supplier' : 'Bill no., voucher or supplier'} className={`${sel} w-60 pl-9`} /></label>
        <SupplierFilter value={supplierId} onChange={setSupplierId} />
        {tab !== 'GRN' && <>
          <input aria-label="Bill date from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={sel} />
          <span className="text-sm text-muted">to</span>
          <input aria-label="Bill date to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className={sel} />
        </>}
      </div>

      {tab === 'GRN' ? (
        <Card className="overflow-hidden">
          <Table minWidth={820}>
            <THead><tr><Th>GRN</Th><Th>Supplier</Th><Th>Supplier invoice</Th><Th className="text-right">Items</Th><Th className="text-right">Value (before GST)</Th><Th className="text-right">Waiting</Th><Th /></tr></THead>
            <tbody>
              {!grns.data && <LoadingRow cols={7} error={grns.error} />}
              {grns.data?.length === 0 && <EmptyRow cols={7}>Every GRN has its bill.</EmptyRow>}
              {grns.data?.map((g) => (
                <Tr key={g.id}>
                  <Td><span className="font-mono text-sm font-medium text-navy">{g.number}</span><div className="text-xs text-muted">{tallyDate(g.date)}{g.po ? ` · ${g.po.number}` : ''}</div></Td>
                  <Td>{g.supplier.name}</Td>
                  <Td className="text-sm">{g.supplierInvoiceNo ?? <span className="text-muted">not noted</span>}{g.supplierInvoiceDate && <div className="text-xs text-muted">{tallyDate(g.supplierInvoiceDate)}</div>}</Td>
                  <Td className="num">{g.units}<div className="text-xs text-muted">{g.lines} line(s)</div></Td>
                  <Td className="num">{rupees(g.value)}</Td>
                  <Td className={cn('num', g.daysWaiting > 15 && 'text-warn')}>{g.daysWaiting} d</Td>
                  <Td className="text-right">{can('MANAGE_ACCOUNTS') && <LinkButton variant="secondary" className="h-8 px-3" href={`${BILLS}/new?grn=${g.id}`}><PackageCheck className="size-4" aria-hidden /> Make bill</LinkButton>}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <Table minWidth={960}>
            <THead><tr><Th>Voucher</Th><Th>Supplier</Th><Th>Supplier bill</Th><Th>Due on</Th><Th className="text-right">Bill amount</Th><Th className="text-right">Paid</Th><Th className="text-right">Pending</Th><Th>Status</Th></tr></THead>
            <tbody>
              {!list.data && <LoadingRow cols={8} error={list.error} />}
              {list.data?.length === 0 && <EmptyRow cols={8}>{tab === 'DUE' ? 'Nothing to pay. Every bill is settled.' : 'No bills here.'}</EmptyRow>}
              {rows.map((b) => (
                <Tr key={b.id} className={cn('hover:bg-aqua-50/60', b.status === 'CANCELLED' && 'text-muted')}>
                  <Td><Link href={`${BILLS}/${b.id}`} className="font-mono text-sm font-medium text-navy hover:underline">{b.number}</Link><div className="text-xs text-muted">{tallyDate(b.billDate)}</div></Td>
                  <Td>{b.supplier.name}{b.grn && <div className="text-xs text-muted">{b.grn.number}</div>}</Td>
                  <Td className="text-sm">{b.billNo}</Td>
                  <Td className={cn('whitespace-nowrap text-sm', b.overdueDays > 0 && 'font-medium text-danger')}>{tallyDate(b.dueDate)}{b.overdueDays > 0 && <div className="text-xs">{b.overdueDays} days overdue</div>}</Td>
                  <Td className={cn('num', b.status === 'CANCELLED' && 'line-through')}>{rupees(b.total)}</Td>
                  <Td className="num text-muted">{b.paid ? rupees(b.paid) : '—'}</Td>
                  <Td className={cn('num font-semibold', b.overdueDays > 0 && 'text-danger')}>{b.due ? rupees(b.due) : '—'}</Td>
                  <Td><BillBadges payStatus={b.payStatus} isOpening={b.isOpening} /></Td>
                </Tr>
              ))}
              {rows.length > 1 && (
                <Tr className="bg-canvas font-semibold"><Td colSpan={4}>Total ({rows.length} bills)</Td><Td className="num">{rupees(totals.total)}</Td><Td className="num">{rupees(totals.paid)}</Td><Td className="num">{rupees(totals.due)}</Td><Td /></Tr>
              )}
            </tbody>
          </Table>
        </Card>
      )}
    </>
  );
}
