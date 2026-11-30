'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Pencil, Plus, Search } from 'lucide-react';
import { ACCOUNT_GROUPS, accountGroup, round2 } from '@kush/core';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, PageHeader } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, SelectField, TextAreaField, TextField } from '@/components/ui/field';
import { cn } from '@/lib/cn';
import { errorMessage, fieldErrors } from '@/lib/errors';
import { trpc, type RouterOutputs } from '@/lib/trpc';
import { useMe } from '@/lib/use-me';
import { BooksTabs, drcr, LEDGERS, REPORTS } from './common';

type Ledger = RouterOutputs['accounts']['ledgers']['list'][number];
type GroupKey = (typeof ACCOUNT_GROUPS)[number]['key'];
/** Groups with many party ledgers start folded. */
const FOLDED = ['SUNDRY_DEBTORS', 'SUNDRY_CREDITORS'];

/** Chart of accounts: Tally's groups with their sub-groups and ledgers, each with its closing balance; create and edit ledgers. */
export function ChartOfAccounts() {
  const { can } = useMe();
  const canEdit = can('MANAGE_ACCOUNTS');
  const canView = can('VIEW_ACCOUNTS');
  const [q, setQ] = useState('');
  const [inactive, setInactive] = useState(false);
  const [edit, setEdit] = useState<Ledger | 'new' | null>(null);
  const list = trpc.accounts.ledgers.list.useQuery({ includeInactive: true });
  const rows = useMemo(() => (list.data ?? []).filter((l) => (inactive || l.isActive) && (!q.trim() || l.name.toLowerCase().includes(q.trim().toLowerCase()))), [list.data, q, inactive]);

  const byGroup = useMemo(() => {
    const m = new Map<string, Ledger[]>();
    for (const l of rows) m.set(l.group, [...(m.get(l.group) ?? []), l]);
    return m;
  }, [rows]);
  const total = (key: string): number => round2((byGroup.get(key) ?? []).reduce((t, l) => t + (l.closing ?? 0), 0) + ACCOUNT_GROUPS.filter((g) => g.parent === key).reduce((t, g) => t + total(g.key), 0));
  const count = (key: string): number => (byGroup.get(key)?.length ?? 0) + ACCOUNT_GROUPS.filter((g) => g.parent === key).reduce((t, g) => t + count(g.key), 0);

  const ledgerRow = (l: Ledger, depth: number) => (
    <li key={l.id} className={cn('flex items-center justify-between gap-3 py-1.5 pr-3 hover:bg-aqua-50', !l.isActive && 'text-muted')} style={{ paddingLeft: `${1.25 + depth * 1.25}rem` }}>
      <span className="flex min-w-0 items-center gap-2">
        {canView ? <Link href={`${LEDGERS}/${l.id}`} className="truncate text-sm text-ink hover:text-teal-700 hover:underline">{l.name}</Link> : <span className="truncate text-sm">{l.name}</span>}
        {l.kind === 'SYSTEM' && <Badge>app</Badge>}
        {!l.isActive && <Badge tone="warn">inactive</Badge>}
      </span>
      <span className="flex items-center gap-2">
        {canView && <span className="num text-sm whitespace-nowrap">{drcr(l.closing)}</span>}
        {canEdit && <button type="button" aria-label={`Edit ${l.name}`} onClick={() => setEdit(l)} className="rounded p-1 text-muted hover:bg-white hover:text-ink"><Pencil className="size-4" /></button>}
      </span>
    </li>
  );
  const group = (key: GroupKey, depth: number): React.ReactNode => {
    const g = accountGroup(key)!;
    const n = count(key);
    if (q.trim() && n === 0) return null;
    const kids = ACCOUNT_GROUPS.filter((c) => c.parent === key);
    return (
      <li key={key}>
        <details open={!FOLDED.includes(key) || !!q.trim()} className="group">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-2 pr-3 hover:bg-aqua-50" style={{ paddingLeft: `${0.75 + depth * 1.25}rem` }}>
            <span className={cn('flex items-center gap-2', depth === 0 ? 'font-semibold text-navy' : 'font-medium text-ink')}>
              <span className="inline-block w-3 text-muted transition-transform group-open:rotate-90">›</span>{g.name}
              <span className="text-xs font-normal text-muted">{n} ledger{n === 1 ? '' : 's'}</span>
            </span>
            {canView && <span className="flex items-center gap-3"><Link href={`${REPORTS}/group-summary?group=${key}`} className="text-xs text-teal-700 hover:underline">Summary</Link><span className="num font-semibold whitespace-nowrap">{drcr(total(key))}</span></span>}
          </summary>
          <ul>
            {kids.map((c) => group(c.key, depth + 1))}
            {(byGroup.get(key) ?? []).map((l) => ledgerRow(l, depth + 1))}
          </ul>
        </details>
      </li>
    );
  };

  return (
    <>
      <PageHeader title="Chart of accounts" description="Tally's groups with their ledgers and closing balances (Dr / Cr). Customers and suppliers get their ledgers by themselves." actions={canEdit && <Button onClick={() => setEdit('new')}><Plus className="size-4" aria-hidden /> New ledger</Button>} />
      <BooksTabs />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <label className="relative">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted" aria-hidden />
          <input type="search" aria-label="Search ledgers" placeholder="Search ledgers" value={q} onChange={(e) => setQ(e.target.value)} className="h-9 w-72 rounded-lg border border-line bg-white pr-3 pl-8 text-sm" />
        </label>
        <label className="flex items-center gap-2 text-sm text-muted"><input type="checkbox" className="accent-teal-700" checked={inactive} onChange={(e) => setInactive(e.target.checked)} /> Show inactive</label>
      </div>
      {list.error && <Alert>{errorMessage(list.error)}</Alert>}
      {!list.data && !list.error && <p className="text-sm text-muted">Loading…</p>}
      {list.data && (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-line">{ACCOUNT_GROUPS.filter((g) => g.parent === null).map((g) => group(g.key, 0))}</ul>
        </Card>
      )}
      {edit && <LedgerDialog ledger={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </>
  );
}

/** Create or edit a ledger: name, group, opening balance Dr / Cr (as on the books start), bank details, active. */
export function LedgerDialog({ ledger, onClose, defaultGroup, onSaved }: { ledger: Ledger | null; onClose: () => void; defaultGroup?: string; onSaved?: (l: { id: string; name: string }) => void }) {
  const utils = trpc.useUtils();
  const [v, setV] = useState({
    name: ledger?.name ?? '', group: ledger?.group ?? defaultGroup ?? 'INDIRECT_EXPENSES',
    opening: ledger ? String(Math.abs(ledger.openingBalance) || '') : '', side: ledger && ledger.openingBalance < 0 ? 'Cr' : ledger ? 'Dr' : (accountGroup(defaultGroup ?? 'INDIRECT_EXPENSES')?.nature === 'LIABILITY' || accountGroup(defaultGroup ?? '')?.nature === 'INCOME' ? 'Cr' : 'Dr'),
    bankAccountNo: ledger?.bankAccountNo ?? '', bankIfsc: ledger?.bankIfsc ?? '', note: ledger?.note ?? '', isActive: ledger?.isActive ?? true,
  });
  const done = (l: { id: string; name: string }) => { void utils.accounts.ledgers.invalidate(); void utils.books.invalidate(); onSaved?.(l); onClose(); };
  const create = trpc.accounts.ledgers.create.useMutation({ onSuccess: done });
  const update = trpc.accounts.ledgers.update.useMutation({ onSuccess: done });
  const m = ledger ? update : create;
  const fe = fieldErrors(m.error);
  const amount = Number(v.opening || 0);
  const bank = v.group === 'BANK_ACCOUNTS';
  const nature = accountGroup(v.group)?.nature;

  function save() {
    const body = {
      name: v.name.trim(), group: v.group, openingBalance: (v.side === 'Cr' ? -1 : 1) * (Number.isFinite(amount) ? amount : 0),
      bankAccountNo: bank ? v.bankAccountNo.trim() || null : null, bankIfsc: bank ? v.bankIfsc.trim() || null : null, note: v.note.trim() || null,
    };
    if (ledger) update.mutate({ ...body, id: ledger.id, isActive: v.isActive });
    else create.mutate(body);
  }
  return (
    <Dialog open onClose={onClose} title={ledger ? `Edit ${ledger.name}` : 'New ledger'} description={ledger?.kind === 'PARTY' ? 'A customer or supplier ledger: its name follows the master.' : ledger?.kind === 'SYSTEM' ? 'Used by the app for postings: its group is fixed.' : 'Like Tally’s Ledger Creation: a name, the group it sits under, and its opening balance.'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={m.isPending} onClick={save} disabled={!v.name.trim()}>{ledger ? 'Save' : 'Create ledger'}</Button></>}>
      <div className="flex flex-col gap-4">
        {m.error && !Object.keys(fe).length && <Alert>{errorMessage(m.error)}</Alert>}
        <TextField label="Name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={fe.name} disabled={!!ledger && !ledger.canRename} autoFocus={!ledger} placeholder="e.g. Office Rent, HDFC Current A/c, Partner Capital" />
        <SelectField label="Under (group)" value={v.group} onChange={(e) => setV({ ...v, group: e.target.value })} error={fe.group} disabled={!!ledger && !ledger.canChangeGroup}>
          {ACCOUNT_GROUPS.map((g) => <option key={g.key} value={g.key}>{g.parent ? `    ${g.name}` : g.name}</option>)}
        </SelectField>
        <div className="grid grid-cols-[1fr_auto] items-end gap-2">
          <TextField label="Opening balance (as on the books start)" inputMode="decimal" value={v.opening} onChange={(e) => setV({ ...v, opening: e.target.value.replace(/[^\d.]/g, '') })} error={fe.openingBalance} placeholder="0.00"
            hint={nature === 'ASSET' || nature === 'EXPENSE' ? 'Usually Dr for this group' : 'Usually Cr for this group'} />
          <select aria-label="Debit or credit" className="mb-6 h-10 rounded-lg border border-line bg-white px-2 text-sm" value={v.side} onChange={(e) => setV({ ...v, side: e.target.value })}><option>Dr</option><option>Cr</option></select>
        </div>
        {bank && (
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label="Account number" value={v.bankAccountNo} onChange={(e) => setV({ ...v, bankAccountNo: e.target.value })} error={fe.bankAccountNo} />
            <TextField label="IFSC" value={v.bankIfsc} onChange={(e) => setV({ ...v, bankIfsc: e.target.value.toUpperCase() })} error={fe.bankIfsc} placeholder="HDFC0001234" />
          </div>
        )}
        <TextAreaField label="Note (optional)" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} error={fe.note} className="min-h-16" />
        {ledger && <Checkbox label="Active" description="Inactive ledgers can't be used in new vouchers; their history stays." checked={v.isActive} disabled={ledger.kind === 'SYSTEM'} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />}
      </div>
    </Dialog>
  );
}
