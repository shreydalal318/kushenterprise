'use client';
import { useState } from 'react';
import Link from 'next/link';
import { BookOpen, FileText, Landmark, Receipt, Scale, ShoppingBag } from 'lucide-react';
import { ACCOUNT_GROUPS, financialYear, formatINR, istDateString, tallyDate } from '@kush/core';
import { Alert, Card, CardHeader, PageHeader } from '@/components/ui/card';
import { EmptyRow, LoadingRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { trpc, type RouterOutputs } from '@/lib/trpc';
import { amt, AsOnBar, BooksTabs, DAYBOOK, drcr, excelUrl, LEDGERS, PrintExcel, qs, RangeBar, REPORTS, sel, TFormat, type Range, type TEntry } from './common';

const Detailed = ({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) => (
  <div role="group" aria-label="Detail" className="flex rounded-lg bg-white p-0.5 ring-1 ring-line">
    {([[false, 'Condensed'], [true, 'Detailed']] as const).map(([v, l]) => <button key={l} type="button" aria-pressed={value === v} onClick={() => onChange(v)} className={cn('h-8 rounded-md px-3 text-sm', value === v ? 'bg-aqua-100 font-semibold text-navy' : 'text-muted')}>{l}</button>)}
  </div>
);
const fyStart = (today = istDateString()) => `${financialYear(today).slice(0, 4)}-04-01`;

/** Reports index: the final accounts and the books, as in Tally's Display menu. */
export function ReportsIndex() {
  const tiles: [string, typeof Scale, string, string][] = [
    ['trial-balance', Scale, 'Trial Balance', 'Group-wise closing balances, Dr and Cr'],
    ['profit-loss', FileText, 'Profit & Loss A/c', 'Trading account to gross profit, then net profit'],
    ['balance-sheet', Scale, 'Balance Sheet', 'Liabilities and assets as on a date'],
    ['group-summary', BookOpen, 'Group Summary', 'A group’s ledgers with opening, debit, credit, closing'],
    ['cash-bank', Landmark, 'Cash / Bank Book', 'Each cash and bank account: receipts, payments, balance'],
    ['sales-register', Receipt, 'Sales Register', 'Month-wise sales, then each invoice'],
    ['purchase-register', ShoppingBag, 'Purchase Register', 'Month-wise purchases, then each bill'],
    ['gstr-3b', FileText, 'GSTR-3B', 'Outward tax, input tax credit and net payable for a month'],
  ];
  return (
    <>
      <PageHeader title="Reports" description="Every report prints in Tally’s layout and downloads to Excel." />
      <BooksTabs />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {tiles.map(([slug, Icon, title, hint]) => (
          <Link key={slug} href={`${REPORTS}/${slug}`} className="flex items-start gap-3 rounded-[var(--radius-card)] border border-line bg-white px-4 py-4 hover:border-teal hover:bg-aqua-50">
            <Icon className="mt-0.5 size-5 text-teal-700" aria-hidden /><span><span className="block font-semibold">{title}</span><span className="block text-sm text-muted">{hint}</span></span>
          </Link>
        ))}
        <Link href={DAYBOOK} className="flex items-start gap-3 rounded-[var(--radius-card)] border border-line bg-white px-4 py-4 hover:border-teal hover:bg-aqua-50"><BookOpen className="mt-0.5 size-5 text-teal-700" aria-hidden /><span><span className="block font-semibold">Day Book</span><span className="block text-sm text-muted">Every voucher, by date, type or ledger</span></span></Link>
        <Link href={LEDGERS} className="flex items-start gap-3 rounded-[var(--radius-card)] border border-line bg-white px-4 py-4 hover:border-teal hover:bg-aqua-50"><FileText className="mt-0.5 size-5 text-teal-700" aria-hidden /><span><span className="block font-semibold">Ledger</span><span className="block text-sm text-muted">Open any ledger from the chart of accounts</span></span></Link>
      </div>
    </>
  );
}

/** Trial Balance as on a date, Tally's group-wise layout. */
export function TrialBalance({ asOf: start }: { asOf?: string }) {
  const [asOf, setAsOf] = useState(start ?? istDateString());
  const [detailed, setDetailed] = useState(false);
  const q = trpc.books.trialBalance.useQuery({ asOf });
  const d = q.data;
  const rows = (d?.rows ?? []).filter((r) => detailed || r.kind === 'group');
  return (
    <>
      <PageHeader title="Trial Balance" description={d ? `${tallyDate(d.booksFrom)} to ${tallyDate(d.asOf)} · closing balances` : undefined}
        actions={<PrintExcel pdf={`/api/books/report/trial-balance${qs({ asOf, detailed: detailed ? '1' : '0' })}`} excel={excelUrl('books-trial-balance', { to: asOf })} />} />
      <BooksTabs />
      <AsOnBar value={asOf} onChange={setAsOf}><Detailed value={detailed} onChange={setDetailed} /></AsOnBar>
      {q.error && <Alert>{errorMessage(q.error)}</Alert>}
      <Card className="overflow-hidden">
        <Table minWidth={640}>
          <THead><tr><Th>Particulars</Th><Th className="text-right">Debit</Th><Th className="text-right">Credit</Th></tr></THead>
          <tbody>
            {!d && <LoadingRow cols={3} error={q.error} />}
            {d && rows.length === 0 && <EmptyRow cols={3}>No balances yet.</EmptyRow>}
            {rows.map((r) => (
              <Tr key={r.key} className={r.kind === 'group' && r.level === 0 ? 'bg-canvas/60' : ''}>
                <Td style={{ paddingLeft: `${1.25 + r.level * 1.25}rem` }} className={cn(r.kind === 'group' ? (r.level === 0 ? 'font-semibold text-navy' : 'font-medium') : 'text-sm italic text-muted')}>
                  {r.kind === 'group' ? <Link href={`${REPORTS}/group-summary${qs({ group: r.key, to: asOf })}`} className="hover:underline">{r.name}</Link>
                    : r.ledgerId ? <Link href={`${LEDGERS}/${r.ledgerId}${qs({ to: asOf })}`} className="hover:text-teal-700 hover:underline">{r.name}</Link> : r.name}
                </Td>
                <Td className={cn('num', r.kind === 'group' && 'font-semibold')}>{amt(r.debit)}</Td>
                <Td className={cn('num', r.kind === 'group' && 'font-semibold')}>{amt(r.credit)}</Td>
              </Tr>
            ))}
            {d?.openingDifference && <Tr><Td className="italic">Difference in opening balances</Td><Td className="num italic">{amt(d.openingDifference.debit)}</Td><Td className="num italic">{amt(d.openingDifference.credit)}</Td></Tr>}
            {d && <Tr className="border-t-2 border-ink/60 font-bold"><Td>Grand Total</Td><Td className="num">{formatINR(d.totals.debit)}</Td><Td className="num">{formatINR(d.totals.credit)}</Td></Tr>}
          </tbody>
        </Table>
      </Card>
      {d?.openingDifference && <p className="mt-3 text-sm text-muted">The opening balances (ledgers ₹{formatINR(Math.abs(d.openingLedgerTotal))} {d.openingLedgerTotal < 0 ? 'Cr' : 'Dr'}, plus opening stock ₹{formatINR(d.openingStock)}) don’t net to zero; Tally shows the gap as “Difference in opening balances”. Correct the openings in the ledgers to clear it.</p>}
    </>
  );
}

type Pl = RouterOutputs['books']['profitLoss'];
/** Profit & Loss A/c for a period, in Tally's T-format. */
export function ProfitLoss({ from, to }: { from?: string; to?: string }) {
  const today = istDateString();
  const [range, setRange] = useState<Range>({ from: from ?? fyStart(today), to: to ?? today });
  const [detailed, setDetailed] = useState(true);
  const q = trpc.books.profitLoss.useQuery(range);
  const d = q.data;
  const entry = (l: Pl['trading']['debit'][number]): TEntry => ({
    key: l.key, label: l.label, amount: l.amount, tone: l.kind === 'profit' ? 'profit' : l.kind === 'loss' ? 'loss' : undefined,
    href: l.kind === 'group' ? `${REPORTS}/group-summary${qs({ group: l.key, from: range.from, to: range.to })}` : l.kind === 'stock' ? '/app/stock' : undefined,
    items: (l.ledgers ?? []).map((x) => ({ label: x.name, amount: x.amount, href: x.id ? `${LEDGERS}/${x.id}${qs({ from: range.from, to: range.to })}` : undefined })),
  });
  return (
    <>
      <PageHeader title="Profit & Loss A/c" description={d ? `${tallyDate(d.from)} to ${tallyDate(d.to)} · opening and closing stock at cost from the stock register` : undefined}
        actions={<PrintExcel pdf={`/api/books/report/profit-loss${qs({ ...range, detailed: detailed ? '1' : '0' })}`} excel={excelUrl('books-profit-loss', range)} />} />
      <BooksTabs />
      <RangeBar value={range} onChange={setRange}><Detailed value={detailed} onChange={setDetailed} /></RangeBar>
      {q.error && <Alert>{errorMessage(q.error)}</Alert>}
      {!d && !q.error && <p className="text-sm text-muted">Loading…</p>}
      {d && (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[['Sales (net)', d.totals.sales], ['Cost of goods sold', d.totals.costOfGoodsSold], [d.grossProfit >= 0 ? 'Gross profit' : 'Gross loss', d.grossProfit], [d.netProfit >= 0 ? 'Net profit' : 'Net loss', d.netProfit]].map(([l, v]) => (
              <Card key={l as string} className="px-4 py-3"><p className="text-xs text-muted">{l as string}</p><p className={cn('text-xl font-semibold tabular-nums', (v as number) < 0 ? 'text-danger' : 'text-navy')}>₹{formatINR(Math.abs(v as number))}</p></Card>
            ))}
          </div>
          <Card className="overflow-hidden">
            <CardHeader title="Trading account" />
            <TFormat left={d.trading.debit.map(entry)} right={d.trading.credit.map(entry)} total={d.trading.total} leftTitle="Particulars" rightTitle="Particulars" detailed={detailed} />
          </Card>
          <Card className="overflow-hidden">
            <CardHeader title="Profit & Loss account" />
            <TFormat left={d.profitLoss.debit.map(entry)} right={d.profitLoss.credit.map(entry)} total={d.profitLoss.total} leftTitle="Particulars" rightTitle="Particulars" detailed={detailed} />
          </Card>
        </div>
      )}
    </>
  );
}

type Bs = RouterOutputs['books']['balanceSheet'];
/** Balance Sheet as on a date: Liabilities | Assets, always balanced. */
export function BalanceSheet({ asOf: start }: { asOf?: string }) {
  const [asOf, setAsOf] = useState(start ?? istDateString());
  const [detailed, setDetailed] = useState(true);
  const q = trpc.books.balanceSheet.useQuery({ asOf });
  const d = q.data;
  const entry = (l: Bs['assets'][number]): TEntry => ({
    key: l.key, label: l.label, amount: l.amount, tone: l.kind === 'difference' ? 'note' : undefined,
    href: l.kind === 'group' ? `${REPORTS}/group-summary${qs({ group: l.key, to: asOf })}` : l.kind === 'pl' ? `${REPORTS}/profit-loss${qs({ from: d?.periodStart, to: asOf })}` : undefined,
    items: l.kind === 'pl' ? (l.detail ?? []).map((x) => ({ label: x.label, amount: x.amount }))
      : [...(l.groups ?? []).map((g) => ({ label: g.name, amount: g.amount, href: `${REPORTS}/group-summary${qs({ group: g.key, to: asOf })}` })), ...(l.ledgers ?? []).map((x) => ({ label: x.name, amount: x.amount, href: x.id ? `${LEDGERS}/${x.id}${qs({ to: asOf })}` : '/app/stock' }))],
  });
  return (
    <>
      <PageHeader title="Balance Sheet" description={d ? `as at ${tallyDate(d.asOf)} · current period from ${tallyDate(d.periodStart)}` : undefined}
        actions={<PrintExcel pdf={`/api/books/report/balance-sheet${qs({ asOf, detailed: detailed ? '1' : '0' })}`} excel={excelUrl('books-balance-sheet', { to: asOf })} />} />
      <BooksTabs />
      <AsOnBar value={asOf} onChange={setAsOf}><Detailed value={detailed} onChange={setDetailed} /></AsOnBar>
      {q.error && <Alert>{errorMessage(q.error)}</Alert>}
      {!d && !q.error && <p className="text-sm text-muted">Loading…</p>}
      {d && (
        <div className="flex flex-col gap-4">
          {d.totals.liabilities !== d.totals.assets && <Alert>The two sides differ by ₹{formatINR(Math.abs(d.totals.liabilities - d.totals.assets))}.</Alert>}
          {d.openingDifference && <Alert tone="warn">There is a difference in the opening balances of ₹{formatINR(d.openingDifference.debit || d.openingDifference.credit)}. Correct the ledger openings (or the capital) to clear it.</Alert>}
          <Card className="overflow-hidden">
            <TFormat left={d.liabilities.map(entry)} right={d.assets.map(entry)} total={Math.max(d.totals.liabilities, d.totals.assets)} leftTitle="Liabilities" rightTitle="Assets" detailed={detailed} />
          </Card>
        </div>
      )}
    </>
  );
}

/** Group Summary: a group's sub-groups and ledgers with opening, debit, credit and closing for a period. */
export function GroupSummary({ group: startGroup, from, to }: { group?: string; from?: string; to?: string }) {
  const today = istDateString();
  const [group, setGroup] = useState(ACCOUNT_GROUPS.some((g) => g.key === startGroup) ? startGroup! : 'CURRENT_ASSETS');
  const [range, setRange] = useState<Partial<Range>>({ from, to: to ?? today });
  const q = trpc.books.groupSummary.useQuery({ group, from: range.from, to: range.to });
  const d = q.data;
  return (
    <>
      <PageHeader title={d ? `Group Summary: ${d.group.name}` : 'Group Summary'} description={d ? `${tallyDate(d.from)} to ${tallyDate(d.to)}` : undefined} />
      <BooksTabs />
      {d && <RangeBar value={{ from: d.from, to: d.to }} onChange={setRange}>
        <select aria-label="Group" className={sel} value={group} onChange={(e) => setGroup(e.target.value)}>{ACCOUNT_GROUPS.map((g) => <option key={g.key} value={g.key}>{g.parent ? `  ${g.name}` : g.name}</option>)}</select>
        {d.group.parent && <button type="button" onClick={() => setGroup(d.group.parent!)} className="text-sm text-teal-700 hover:underline">Up to {ACCOUNT_GROUPS.find((g) => g.key === d.group.parent)?.name}</button>}
      </RangeBar>}
      {q.error && <Alert>{errorMessage(q.error)}</Alert>}
      <Card className="overflow-hidden">
        <Table minWidth={760}>
          <THead><tr><Th>Particulars</Th><Th className="text-right">Opening Balance</Th><Th className="text-right">Debit</Th><Th className="text-right">Credit</Th><Th className="text-right">Closing Balance</Th></tr></THead>
          <tbody>
            {!d && <LoadingRow cols={5} error={q.error} />}
            {d && d.rows.length === 0 && <EmptyRow cols={5}>Nothing in this group for the period.</EmptyRow>}
            {d?.rows.map((r) => (
              <Tr key={r.key}>
                <Td className={r.kind === 'group' ? 'font-semibold' : r.kind === 'stock' ? 'italic' : ''}>
                  {r.kind === 'group' ? <button type="button" onClick={() => setGroup(r.key)} className="font-semibold text-navy hover:underline">{r.name}</button>
                    : r.ledgerId ? <Link href={`${LEDGERS}/${r.ledgerId}${qs({ from: d.from, to: d.to })}`} className="hover:text-teal-700 hover:underline">{r.name}</Link> : r.name}
                </Td>
                <Td className="num">{drcr(r.opening)}</Td>
                <Td className="num">{amt(r.debit)}</Td>
                <Td className="num">{amt(r.credit)}</Td>
                <Td className="num font-semibold">{drcr(r.closing)}</Td>
              </Tr>
            ))}
            {d && d.rows.length > 0 && <Tr className="bg-canvas font-bold"><Td>Grand Total</Td><Td className="num">{drcr(d.totals.opening)}</Td><Td className="num">{amt(d.totals.debit)}</Td><Td className="num">{amt(d.totals.credit)}</Td><Td className="num">{drcr(d.totals.closing)}</Td></Tr>}
          </tbody>
        </Table>
      </Card>
    </>
  );
}
