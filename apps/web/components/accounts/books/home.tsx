'use client';
import Link from 'next/link';
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, BookOpen, FileText, Landmark, Lock, NotebookPen, Receipt, Scale, ShoppingBag, Wallet, type LucideIcon } from 'lucide-react';
import { tallyDate } from '@kush/core';
import { Alert, Card, CardHeader, PageHeader } from '@/components/ui/card';
import { errorMessage } from '@/lib/errors';
import { rupees } from '@/lib/format';
import { trpc } from '@/lib/trpc';
import { useMe } from '@/lib/use-me';
import { cn } from '@/lib/cn';
import { BooksTabs, DAYBOOK, drcr, LEDGERS, REPORTS, Stat, VOUCHERS } from './common';

function Tile({ href, icon: Icon, title }: { href: string; icon: LucideIcon; title: string }) {
  return (
    <Link href={href} className="flex items-center gap-3 rounded-[var(--radius-card)] border border-line bg-white px-4 py-3 hover:border-teal hover:bg-aqua-50">
      <Icon className="size-5 shrink-0 text-teal-700" aria-hidden />
      <span className="font-semibold text-ink">{title}</span>
    </Link>
  );
}

/** "Up ₹1,200.00 vs the same days last month". */
function versus(now: number, before: number, goodWhenUp = true) {
  const d = Math.round((now - before) * 100) / 100;
  if (d === 0) return <span>Same as last month</span>;
  const good = d > 0 === goodWhenUp;
  return <span className={good ? 'text-ok' : 'text-danger'}>{d > 0 ? 'Up' : 'Down'} {rupees(Math.abs(d))} vs last month</span>;
}

/** Accounts home: money in hand and in the bank, who owes us, whom we owe, this month at a glance, and the way in to every book. */
export function AccountsHome() {
  const { can } = useMe();
  const canView = can('VIEW_ACCOUNTS');
  const canEnter = can('MANAGE_ACCOUNTS');
  const q = trpc.books.overview.useQuery(undefined, { enabled: canView });
  const d = q.data;
  return (
    <>
      <PageHeader title="Accounts" description={d ? <>Books from {tallyDate(d.booksFrom)}{d.lockedUntil && <> · <Lock className="inline size-3.5" aria-hidden /> locked up to {tallyDate(d.lockedUntil)}</>}</> : undefined} />
      <BooksTabs />
      {canView && q.error && <div className="mb-4"><Alert>{errorMessage(q.error)}</Alert></div>}
      {canView && (
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Cash in hand" value={d ? rupees(d.cashTotal) : '…'} href={`${REPORTS}/cash-bank?kind=CASH`} />
            <Stat label="Bank balance" value={d ? rupees(d.bankTotal) : '…'} href={`${REPORTS}/cash-bank?kind=BANK`} sub={d && d.bank.length > 1 ? `${d.bank.length} bank accounts` : undefined} />
            <Stat label="Receivables" value={d ? rupees(d.receivables) : '…'} href={`${REPORTS}/group-summary?group=SUNDRY_DEBTORS`} />
            <Stat label="Payables" value={d ? rupees(d.payables) : '…'} href="/app/accounts/payables" />
          </div>
          <Card>
            <CardHeader title="This month" actions={<Link href={`${REPORTS}/profit-loss`} className="text-sm font-semibold text-teal-700 hover:underline">Profit & Loss →</Link>} />
            <div className="grid grid-cols-2 gap-px bg-line lg:grid-cols-4">
              {[
                ['Sales', d?.month.sales, d?.prevMonth.sales, true],
                ['Purchases', d?.month.purchases, d?.prevMonth.purchases, false],
                ['Expenses', d?.month.expenses, d?.prevMonth.expenses, false],
                ['Net profit', d?.month.netProfit, d?.prevMonth.netProfit, true],
              ].map(([label, now, before, up]) => (
                <div key={label as string} className="bg-white px-5 py-4">
                  <p className="text-xs text-muted">{label as string}</p>
                  <p className={cn('text-xl font-semibold tabular-nums', label === 'Net profit' && (now as number) < 0 ? 'text-danger' : 'text-navy')}>{now == null ? '…' : rupees(now as number)}</p>
                  {now != null && before != null && <p className="mt-0.5 text-xs">{versus(now as number, before as number, up as boolean)}</p>}
                </div>
              ))}
            </div>
          </Card>
          {d && (
            <Card className="overflow-hidden">
              <CardHeader title="Cash and bank" />
              <ul className="divide-y divide-line">
                {[...d.cash, ...d.bank].map((l) => (
                  <li key={l.id}><Link href={`${LEDGERS}/${l.id}`} className="flex items-center justify-between px-5 py-3 hover:bg-aqua-50"><span className="flex items-center gap-2"><Landmark className="size-4 text-muted" aria-hidden />{l.name}</span><span className="num font-semibold">{drcr(l.closing) || '0.00'}</span></Link></li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
      {canEnter && (
        <section className="mt-6">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted">New entry</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Tile href={`${VOUCHERS}/new?type=PAYMENT`} icon={ArrowUpRight} title="Payment (expense)" />
            <Tile href={`${VOUCHERS}/new?type=RECEIPT`} icon={ArrowDownLeft} title="Receipt" />
            <Tile href={`${VOUCHERS}/new?type=CONTRA`} icon={ArrowLeftRight} title="Contra" />
            <Tile href={`${VOUCHERS}/new?type=JOURNAL`} icon={NotebookPen} title="Journal" />
            <Tile href="/app/accounts/purchases" icon={ShoppingBag} title="Purchase bills" />
            <Tile href="/app/accounts/supplier-payments" icon={Wallet} title="Supplier payments" />
            <Tile href="/app/payments" icon={Receipt} title="Customer receipts" />
          </div>
        </section>
      )}
      {canView && (
        <section className="mt-6">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted">Books and reports</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Tile href={DAYBOOK} icon={BookOpen} title="Day Book" />
            <Tile href={LEDGERS} icon={FileText} title="Chart of accounts" />
            <Tile href={`${REPORTS}/trial-balance`} icon={Scale} title="Trial Balance" />
            <Tile href={`${REPORTS}/profit-loss`} icon={FileText} title="Profit & Loss" />
            <Tile href={`${REPORTS}/balance-sheet`} icon={Scale} title="Balance Sheet" />
            <Tile href={`${REPORTS}/cash-bank`} icon={Landmark} title="Cash / Bank Book" />
            <Tile href={`${REPORTS}/sales-register`} icon={Receipt} title="Sales / Purchase Register" />
            <Tile href={`${REPORTS}/gstr-3b`} icon={FileText} title="GSTR-3B" />
          </div>
        </section>
      )}
    </>
  );
}
