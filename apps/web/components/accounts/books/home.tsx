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

function Tile({ href, icon: Icon, title, hint }: { href: string; icon: LucideIcon; title: string; hint: string }) {
  return (
    <Link href={href} className="flex items-start gap-3 rounded-[var(--radius-card)] border border-line bg-white px-4 py-3 hover:border-teal hover:bg-aqua-50">
      <Icon className="mt-0.5 size-5 shrink-0 text-teal-700" aria-hidden />
      <span><span className="block font-semibold text-ink">{title}</span><span className="block text-xs text-muted">{hint}</span></span>
    </Link>
  );
}

/** "Up ₹1,200.00 vs the same days last month". */
function versus(now: number, before: number, goodWhenUp = true) {
  const d = Math.round((now - before) * 100) / 100;
  if (d === 0) return <span>Same as the same days last month</span>;
  const good = d > 0 === goodWhenUp;
  return <span className={good ? 'text-ok' : 'text-danger'}>{d > 0 ? 'Up' : 'Down'} {rupees(Math.abs(d))} vs the same days last month</span>;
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
      <PageHeader title="Accounts" description={d ? <>Books from {tallyDate(d.booksFrom)}{d.lockedUntil && <> · <Lock className="inline size-3.5" aria-hidden /> locked up to {tallyDate(d.lockedUntil)}</>}</> : 'Tally-style books: vouchers, ledgers, day book and final accounts.'} />
      <BooksTabs />
      {canView && q.error && <div className="mb-4"><Alert>{errorMessage(q.error)}</Alert></div>}
      {canView && (
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Cash in hand" value={d ? rupees(d.cashTotal) : '…'} href={`${REPORTS}/cash-bank?kind=CASH`} />
            <Stat label="In the bank" value={d ? rupees(d.bankTotal) : '…'} href={`${REPORTS}/cash-bank?kind=BANK`} sub={d && d.bank.length > 1 ? `${d.bank.length} bank accounts` : undefined} />
            <Stat label="Customers owe us (receivables)" value={d ? rupees(d.receivables) : '…'} href={`${REPORTS}/group-summary?group=SUNDRY_DEBTORS`} sub="Sundry Debtors" />
            <Stat label="We owe suppliers (payables)" value={d ? rupees(d.payables) : '…'} href="/app/accounts/payables" sub="Sundry Creditors" />
          </div>
          <Card>
            <CardHeader title={d ? `This month (${tallyDate(d.month.from)} to ${tallyDate(d.month.to)})` : 'This month'} description="From the books: sales and purchases before GST, net of returns; profit after the change in stock." actions={<Link href={`${REPORTS}/profit-loss`} className="text-sm font-semibold text-teal-700 hover:underline">Profit & Loss →</Link>} />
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
              <CardHeader title="Cash and bank" description="Closing balance today. Open a ledger to see every entry." />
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
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted">Enter</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Tile href={`${VOUCHERS}/new?type=PAYMENT`} icon={ArrowUpRight} title="Payment (expense)" hint="Rent, salary, courier… paid from cash or bank, with GST if any" />
            <Tile href={`${VOUCHERS}/new?type=RECEIPT`} icon={ArrowDownLeft} title="Receipt" hint="Other income, capital brought in, loan received" />
            <Tile href={`${VOUCHERS}/new?type=CONTRA`} icon={ArrowLeftRight} title="Contra" hint="Cash deposited, cash withdrawn, bank to bank" />
            <Tile href={`${VOUCHERS}/new?type=JOURNAL`} icon={NotebookPen} title="Journal" hint="Adjustments: debits and credits that must match" />
            <Tile href="/app/accounts/purchases" icon={ShoppingBag} title="Purchase bills" hint="Suppliers' bills" />
            <Tile href="/app/accounts/supplier-payments" icon={Wallet} title="Supplier payments" hint="Pay suppliers against their bills" />
            <Tile href="/app/payments" icon={Receipt} title="Customer receipts" hint="Money received against invoices" />
          </div>
        </section>
      )}
      {canView && (
        <section className="mt-6">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted">Books and reports</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Tile href={DAYBOOK} icon={BookOpen} title="Day Book" hint="Every voucher, day by day" />
            <Tile href={LEDGERS} icon={FileText} title="Chart of accounts" hint="Groups, ledgers and their balances" />
            <Tile href={`${REPORTS}/trial-balance`} icon={Scale} title="Trial Balance" hint="Group-wise closing balances" />
            <Tile href={`${REPORTS}/profit-loss`} icon={FileText} title="Profit & Loss A/c" hint="Gross and net profit for a period" />
            <Tile href={`${REPORTS}/balance-sheet`} icon={Scale} title="Balance Sheet" hint="Liabilities and assets as on a date" />
            <Tile href={`${REPORTS}/cash-bank`} icon={Landmark} title="Cash / Bank Book" hint="Receipts and payments by account" />
            <Tile href={`${REPORTS}/sales-register`} icon={Receipt} title="Sales / Purchase Register" hint="Month-wise, then voucher-wise" />
            <Tile href={`${REPORTS}/gstr-3b`} icon={FileText} title="GSTR-3B" hint="Output tax, input tax credit, net payable" />
          </div>
        </section>
      )}
    </>
  );
}
